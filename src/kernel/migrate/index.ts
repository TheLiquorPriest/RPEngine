// CORE §§2 and 13.1, API ch. 11 #10. One transaction publishes a verified
// candidate and its pointer. Rollback to the savepoint leaves only a failure report.
import { bool, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { createPostgresPool } from "rp-harness";
import type { Sql } from "postgres";
import { dirname } from "node:path";
import { AsyncDisposableHandle, defineAsyncOp } from "../../supervisor";
import { configureFlightLog, createFlightLogger, flushFlightLog } from "../log";
import { hydrateCampaign } from "./campaign-hydrator";
import { isV50, preUpgradeBackup } from "./legacy-compiler/backup";
import { preserveV50, restoreV50, restoreSystemTables } from "./legacy-compiler/upgrade";
import { finishCandidate, wayfinding } from "./legacy-compiler/finish";
import { verifyTableLifecycleRegistry, ensureRpeV5Schema, RPE_SCHEMA_VERSION } from "../ddl";
import { indexInput, publish, setupInput, setup, type TableDigest, type Doc, type Tx } from "./staging";
import { fileHash, readSqlite } from "./sqlite-reader";
import { configuredLumiverse, LumiverseReader, SourceUnavailable } from "./lumiverse-reader";
import { readPostgres } from "./pg-reader";
import { MigrationMedia } from "./media";
import { mapV4, repairBranches } from "./mappers";
import { preparePacks, checkMoney, projectRecords } from "./packs";

export { importLorebooksToWiki } from "./lorebooks";
export { crystallizeLegacyMinds } from "./crystallize";
export type { TableDigest } from "./staging";

// CORE §13.1. A role-specific live binding outranks the active default.
// Never implicitly opt a seat into ACP. If there is no replacement, release
// the deleted selector so the seat can inherit a future connection.
export async function repairSeatConnections(tx:Tx, choices:readonly {role:string;id:string;model:string|null}[]) {
  const repaired=await tx`with preferred as (
      select p.role,c.id,coalesce(nullif(p.model,''),c.profile->>'modelId') model
      from jsonb_to_recordset(${JSON.stringify(choices)}::text::jsonb) p(role text,id text,model text)
      join rpe_v5.rpe_connection c on c.id=p.id where c.profile->>'kind' is distinct from 'antigravity_acp'
    ), fallback as (
      select id,profile->>'modelId' model from rpe_v5.rpe_connection
        where profile->>'kind' is distinct from 'antigravity_acp' order by id limit 1
    ), replacements as (
      select a.role,coalesce(p.id,f.id) id,coalesce(p.model,case when p.id is null then f.model end) model
      from rpe_v5.rpe_seat_model_override a
      left join lateral (select id,model from preferred
        order by (role=a.role) desc,(role='default') desc,role limit 1) p on true
      left join fallback f on true
      where a.config ? 'connectionId' and not exists (
        select 1 from rpe_v5.rpe_connection c where c.id=a.config->>'connectionId')
    ) update rpe_v5.rpe_seat_model_override a set config=(a.config-'connectionId') ||
      jsonb_strip_nulls(jsonb_build_object('connectionId',r.id,'modelId',r.model))
      from replacements r where a.role=r.role`;
  return repaired.count;
}

export interface MigrationReport {
  migrationId: string; sourceKind: "pg_v4" | "sqlite_v4" | "combined";
  status: "running" | "verified" | "completed" | "aborted";
  schemaPointerFlipped: boolean; peakRssBytes: number; tableDigests: TableDigest[];
  summary: {
    schemaVersion: number; backupVerified: boolean; backupId?: string; backupSha256?: string;
    worldId?: string; branchId?: string; headSeq?: number; counts?: Record<string,number>;
    worlds: number; branches: number; turns: number; entities: number; floorPlans: number; castMinds: number;
    economyAccounts: number; totalCentsSource: number|string; totalCentsTarget: number|string;
    centDrift: number; sourceUntouched: boolean; sqliteSha256?: string;
  };
  startedAt: number; completedAt: number|null; errorMessage: string|null;
}
function report(r: Doc): MigrationReport {
  return { migrationId:r.migration_id,sourceKind:r.source_kind,status:r.status,
    schemaPointerFlipped:r.schema_pointer_flipped,peakRssBytes:Number(r.peak_rss_bytes),
    tableDigests:r.table_digests_jsonb,summary:r.summary_jsonb,errorMessage:r.error_message,
    startedAt:Number(r.started_at),completedAt:r.completed_at==null ? null : Number(r.completed_at) };
}
export const runOfflineV4Migration = defineAsyncOp({
  name:"runOfflineV4Migration",plane:"worker-terminal",moduleUrl:import.meta.url,
  timeoutMs:3_600_000,memoryBudgetMiB:512,maxInputBytes:4*1024*1024,
  inputSchema:obj({connectionUrl:str(),sourceKind:opt(oneOf(["pg_v4","sqlite_v4","combined"])),
    upgradeFromV50:opt(bool()),skipBackup:opt(bool()),backupOnly:opt(bool()),backupId:opt(str()),backupSha256:opt(str()),
    blueprintCatalog:opt(str()),sqlitePath:opt(str()),lumiverseSqlitePath:opt(str()),sourceSchema:opt(str()),dataDir:opt(str()),simulateChecksumMismatch:opt(bool())}),
  async fn(ctx,q): Promise<MigrationReport> {
    const kind = q.sourceKind ?? (q.sqlitePath ? "sqlite_v4":"pg_v4");
    const migrationId = crypto.randomUUID(), start = Date.now();
    const log = q.dataDir ? configureFlightLog(q.dataDir) : createFlightLogger();
    // The archive ID crosses both terminal leases, while migrationId belongs
    // to the individual dispatch and its database report.
    const jobId = q.backupId ?? (q.dataDir && !q.skipBackup ? start+"-"+migrationId : migrationId);
    const base = {area:"migration",jobId} as const;
    let stage = "start";
    function step(name:string,message:string) {
      stage = name;
      log.info({...base,event:"migration.step",message,data:{stage,backupId:q.backupId}});
    }
    // Boot dispatches a separate archive lease before compilation. A verified
    // archive is progress, never a completed cutover.
    if (q.backupOnly || !q.backupId) log.info({...base,event:"migration.start",message:"Starting the legacy upgrade.",
      data:{sourceKind:kind,upgradeFromV50:q.upgradeFromV50}});
    try {
      const result = await run();
      const fields = {...base,durationMs:Date.now()-start,status:result.status,
        data:{stage,migrationId:result.migrationId,backupId:result.summary.backupId,worlds:result.summary.worlds,turns:result.summary.turns}};
      if (result.status==="verified") {
        log.info({...fields,event:"migration.step",message:"Verified the pre-upgrade backup."});
      } else if (result.status==="completed" && result.schemaPointerFlipped) {
        log.info({...fields,event:"migration.done",message:"The legacy upgrade is complete."});
      } else {
        log.error({...fields,event:"migration.fault",message:"The upgrade stopped. Check the migration report."});
      }
      return result;
    } catch (error) {
      // Source errors may contain private record values or connection URLs.
      const code = (error as {code?:unknown} | null)?.code;
      log.error({...base,event:"migration.fault",message:"The legacy upgrade failed.",durationMs:Date.now()-start,
        status:typeof code==="string" && /^[A-Z0-9_]{3,32}$/.test(code) ? code : "failed",data:{stage}});
      throw error;
    } finally { await flushFlightLog(); }

    async function run(): Promise<MigrationReport> {
      const tableDigests: TableDigest[] = [];
      const summary: MigrationReport["summary"] = {schemaVersion:RPE_SCHEMA_VERSION,backupVerified:false,worlds:0,branches:0,turns:0,entities:0,floorPlans:0,castMinds:0,
        economyAccounts:0,totalCentsSource:0,totalCentsTarget:0,centDrift:0,sourceUntouched:true};
      let peak = 0;
      const sample = () => {
        ctx.signal.throwIfAborted();
        let rss=process.memoryUsage.rss();
        if (rss>384*1024*1024) {
          globalThis.Bun?.gc?.(true);
          rss=process.memoryUsage.rss();
        }
        peak = Math.max(peak,rss);
        if (peak>512*1024*1024) throw new Error("Migration exceeded 512 MiB RSS");
      };
      let upgrade: boolean;
      {
        await using pool = new AsyncDisposableHandle(createPostgresPool(q.connectionUrl,{max:1}),s => s.end({timeout:1}));
        const sql = pool.value;
        sql.options.idle_timeout = 0;
        step("catalog","Checking the source schema.");
        upgrade=await isV50(sql);
        if (q.upgradeFromV50 && !upgrade) throw Error("The v50 upgrade source changed");
        if (!upgrade && !q.backupOnly) {
          await ensureRpeV5Schema(sql);
          const [previous]=await sql`select * from rpe_v5.rpe_migration_report where schema_pointer_flipped
            order by started_at desc,migration_id desc limit 1`;
          if (previous) return report(previous);
        }
        if (q.dataDir && !q.skipBackup) {
          step("backup",q.backupId ? "Verifying the pre-upgrade backup." : "Writing the pre-upgrade backup.");
          Object.assign(summary,await preUpgradeBackup(sql,{...q,upgradeFromV50:upgrade,dataDir:q.dataDir},ctx.signal,jobId));
        }
      }
      sample();
      if (q.backupOnly) {
        if (!summary.backupVerified) throw Error("Missing verified pre-upgrade archive");
        return {migrationId,sourceKind:kind,status:"verified",summary,schemaPointerFlipped:false,peakRssBytes:peak,
          tableDigests,startedAt:start,completedAt:Date.now(),errorMessage:null};
      }
      // Archive verification can outlast the idle connection used for preflight.
      await using pool = new AsyncDisposableHandle(createPostgresPool(q.connectionUrl,{max:1}),s => s.end({timeout:1}));
      const sql = pool.value;
      sql.options.idle_timeout = 0;
      return await sql.begin("isolation level repeatable read",async tx => {
        const [lock] = await tx`SELECT pg_try_advisory_xact_lock(7245013) AS acquired LIMIT 1`;
        if (!lock.acquired) throw new Error("Another migration is already running");
        if (upgrade!==await isV50(tx)) throw Error("Migration target changed");
        if (!upgrade) {
          const [previous] = await tx`SELECT * FROM rpe_v5.rpe_migration_report WHERE schema_pointer_flipped
            ORDER BY started_at DESC,migration_id DESC LIMIT 1`;
          if (previous) return report(previous);
          if ((await tx`SELECT 1 FROM rpe_v5.rpe_world LIMIT 1`).length) throw Error("Migration requires a fresh v5 schema");
        }
        let error:string|null=null;
        try {
          step("sources","Reading legacy records and media.");
          await setupInput(tx);
          const path=q.lumiverseSqlitePath ?? await configuredLumiverse(q.dataDir);
          using lumi=await LumiverseReader.open(path);
          if (path && !lumi) throw new SourceUnavailable();
          // Keep the source snapshot pinned across media and candidate compilation.
          // Only spool metadata is written before the publication savepoint.
          {
            await using media = new MigrationMedia(q.dataDir ?? (q.sqlitePath && dirname(q.sqlitePath)),sample);
            if (kind!=="sqlite_v4") await readPostgres(tx,q.sourceSchema ?? "public",tableDigests,sample,media,upgrade);
            if (kind!=="pg_v4") {
              if (!q.sqlitePath) throw Error("Missing SQLite source path");
              summary.sqliteSha256=await readSqlite(tx,q.sqlitePath,tableDigests,sample,media,
                kind==="combined" && (q.sourceSchema ?? "public")==="public");
            }
            await tx`create temp table v4_images(filename text primary key,digest text not null) on commit drop`;
            if (lumi && path) await lumi.images(tx,path,media,sample);
            await media.install(tx);
          }
          await tx.savepoint(async work=>{
            step("compile","Compiling legacy records.");
            const old=upgrade ? await preserveV50(work) : new Set<string>();
            await setup(work);
            await work`insert into pg_temp.rpe_media_asset(media_sha256,mime_type,width,height,byte_size,storage_rel_path,created_at,thumb_sha256)
              select * from v4_assets`;
            await indexInput(work);
            await preparePacks(work,q.blueprintCatalog);
            const baseline=!!(await work`select from v4_input where t in ('chat','branch','world','world_part','world_file') limit 1`).length;
            if (baseline || !upgrade) await mapV4(work,sample,lumi);
            if (baseline) Object.assign(summary,await checkMoney(work));
            if (upgrade) Object.assign(summary,await restoreV50(work,old,baseline,sample));
            if (!baseline) Object.assign(summary,await checkMoney(work));
            Object.assign(summary,await finishCandidate(work,sample,lumi));
            // Finalization resolves owners and can add offices. Project the complete
            // revision set once, before publication copies it with its heads and edges.
            step("publish","Verifying and publishing the compiled records.");
            await projectRecords(work,sample);
            await lumi?.verify();
            await publish(work,!!q.simulateChecksumMismatch,tableDigests,sample);
            if (upgrade) {
              step("roster","Restoring company profiles and role settings.");
              const preferred=await restoreSystemTables(work,old);
              const repaired=await repairSeatConnections(work,preferred);
              log.info({...base,event:"migration.step",message:"Checked role connections.",data:{repaired}});
            }
            if (q.dataDir && (await work`select to_regclass('rpe_v5.rpe_system_setting') is not null as ready limit 1`)[0].ready) {
              step("campaign","Restoring guidance, campaign files and windows.");
              const campaign=await hydrateCampaign(work,q.dataDir,sample);
              if (campaign) Object.assign(summary,{campaign});
            }
            if (lumi && (await work`select to_regclass('rpe_v5.rpe_system_setting') is not null as ready limit 1`)[0].ready)
              await work`insert into rpe_v5.rpe_system_setting(scope,world_id,branch_id,key,value)
                values('global','','',${proseMarker},'true') on conflict do nothing`;
            await verifyTableLifecycleRegistry(work);
            const count = (t: string) => tableDigests.find(d => d.table==="rpe_"+t)!.targetCount;
            Object.assign(summary,{worlds:count("world"),branches:count("branch"),turns:count("chronicle_turn"),
              entities:count("entity_rev"),floorPlans:count("place_floor_plan"),castMinds:count("cast_seat_config")},
              await wayfinding(work));
            if (summary.sqliteSha256 && q.sqlitePath && summary.sqliteSha256!==await fileHash(q.sqlitePath,sample)) {
              summary.sourceUntouched = false;
              throw Error("SQLite source changed during migration");
            }
            sample();
          });
        } catch (cause) {
          error=(cause instanceof Error ? cause.message : String(cause)) || "Migration failed";
          if (upgrade) throw cause; // A v50 report table need not have any v51 columns.
        }
        const [result]=await tx`insert into rpe_v5.rpe_migration_report(migration_id,source_kind,status,started_at,
          from_schema_version,to_schema_version,pre_upgrade_backup_id,created_at,schema_pointer_flipped,peak_rss_bytes,
          summary_jsonb,table_digests_jsonb,error_message,completed_at)
          values(${migrationId},${kind},${error ? "aborted":"completed"},${start},${upgrade ? 50:4},${RPE_SCHEMA_VERSION},${summary.backupId ?? ""},
            ${start},${!error},${peak},${JSON.stringify(summary)}::text::jsonb,${JSON.stringify(tableDigests)}::text::jsonb,
            ${error},${Date.now()}) returning *`;
        return report(result);
      });
    }
  },
});

export const readMigrationReport = defineAsyncOp({
  name:"readMigrationReport",plane:"control-main",moduleUrl:import.meta.url,
  timeoutMs:5000,memoryBudgetMiB:32,maxInputBytes:64*1024,inputSchema:obj({connectionUrl:str()}),
  async fn(ctx,q) {
    await using pool = new AsyncDisposableHandle(createPostgresPool(q.connectionUrl,{max:1}),s => s.end({timeout:1}));
    const sql = pool.value;
    ctx.signal.throwIfAborted();
    const [present] = await sql`SELECT to_regclass('rpe_v5.rpe_migration_report') IS NOT NULL AS ready LIMIT 1`;
    if (!present.ready) return null;
    const [row] = await sql`SELECT * FROM rpe_v5.rpe_migration_report WHERE status<>'running'
      ORDER BY schema_pointer_flipped DESC,started_at DESC,migration_id DESC LIMIT 1`;
    return row ? report(row) : null;
  },
});

export const proseMarker = "migration.v4.lumiverse_prose_v1";
export async function repairV4Prose(sql: Sql, dataDir: string, path: string, signal?: AbortSignal) {
  using lumi = await LumiverseReader.open(path);
  if (!lumi) return false;
  try {
    return await sql.begin(async tx => {
      // Serialize simultaneous boots. An interruption or a changing SQLite
      // source rolls the marker back together with every branch and beat.
      const [first] = await tx`INSERT INTO rpe_v5.rpe_system_setting(scope,world_id,branch_id,key,value)
        VALUES ('global','','',${proseMarker},'true'::jsonb) ON CONFLICT DO NOTHING RETURNING key`;
      if (!first) return false;
      await repairBranches(tx,dataDir,lumi,() => {
        signal?.throwIfAborted();
        if (process.memoryUsage().rss>512*1024*1024) throw new Error("Migration exceeded 512 MiB RSS");
      });
      await lumi.verify();
      return true;
    });
  } catch (error) {
    if (!(error instanceof SourceUnavailable)) throw error;
    console.warn(error.message);
    return false;
  }
}

export const backfillV4Prose = defineAsyncOp({
  name:"backfillV4Prose",plane:"worker-terminal",moduleUrl:import.meta.url,
  timeoutMs:3_600_000,memoryBudgetMiB:512,maxInputBytes:64*1024,
  inputSchema:obj({connectionUrl:str(),dataDir:str(),lumiverseSqlitePath:str()}),
  async fn(ctx,q) {
    await using pool = new AsyncDisposableHandle(createPostgresPool(q.connectionUrl,{max:1}),s => s.end({timeout:1}));
    return await repairV4Prose(pool.value,q.dataDir,q.lumiverseSqlitePath,ctx.signal);
  },
});
