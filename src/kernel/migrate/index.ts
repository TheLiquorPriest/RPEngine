// CORE §§2 and 13.1, API ch. 11 #10. One transaction publishes a verified
// candidate and its pointer. Rollback to the savepoint leaves only a failure report.
import { bool, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { createPostgresPool } from "rp-harness";
import type { Sql } from "postgres";
import { dirname } from "node:path";
import { AsyncDisposableHandle, defineAsyncOp } from "../../supervisor";
import { ensureRpeV5Schema } from "../ddl";
import { indexInput, publish, setup, type TableDigest, type Doc } from "./staging";
import { fileHash, readSqlite } from "./sqlite-reader";
import { configuredLumiverse, LumiverseReader, SourceUnavailable } from "./lumiverse-reader";
import { readPostgres } from "./pg-reader";
import { MigrationMedia } from "./media";
import { mapV4, repairBranches } from "./mappers";
import { checkMoney } from "./packs";

export { importLorebooksToWiki } from "./lorebooks";
export { crystallizeLegacyMinds } from "./crystallize";
export type { TableDigest } from "./staging";

export interface MigrationReport {
  migrationId: string; sourceKind: "pg_v4" | "sqlite_v4" | "combined";
  status: "running" | "verified" | "completed" | "aborted";
  schemaPointerFlipped: boolean; peakRssBytes: number; tableDigests: TableDigest[];
  summary: {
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
  timeoutMs:3_600_000,memoryBudgetMiB:512,maxInputBytes:64*1024,
  inputSchema:obj({connectionUrl:str(),sourceKind:opt(oneOf(["pg_v4","sqlite_v4","combined"])),
    sqlitePath:opt(str()),lumiverseSqlitePath:opt(str()),sourceSchema:opt(str()),dataDir:opt(str()),simulateChecksumMismatch:opt(bool())}),
  async fn(ctx,q): Promise<MigrationReport> {
    const kind = q.sourceKind ?? (q.sqlitePath ? "sqlite_v4":"pg_v4");
    const migrationId = crypto.randomUUID(), start = Date.now();
    const tableDigests: TableDigest[] = [];
    const summary: MigrationReport["summary"] = {worlds:0,branches:0,turns:0,entities:0,floorPlans:0,castMinds:0,
      economyAccounts:0,totalCentsSource:0,totalCentsTarget:0,centDrift:0,sourceUntouched:true};
    let peak = 0;
    const sample = () => {
      ctx.signal.throwIfAborted();
      peak = Math.max(peak,process.memoryUsage().rss);
      if (peak>512*1024*1024) throw new Error("Migration exceeded 512 MiB RSS");
    };
    await using pool = new AsyncDisposableHandle(createPostgresPool(q.connectionUrl,{max:1}),s => s.end({timeout:1}));
    const sql = pool.value;
    await ensureRpeV5Schema(sql);
    return await sql.begin("isolation level repeatable read",async tx => {
      const [lock] = await tx`SELECT pg_try_advisory_xact_lock(7245013) AS acquired LIMIT 1`;
      if (!lock.acquired) throw new Error("Another migration is already running");
      const [previous] = await tx`SELECT * FROM rpe_v5.rpe_migration_report WHERE schema_pointer_flipped
        ORDER BY started_at DESC,migration_id DESC LIMIT 1`;
      if (previous) return report(previous);
      await tx`INSERT INTO rpe_v5.rpe_migration_report(migration_id,source_kind,status,started_at)
        VALUES(${migrationId},${kind},'running',${start})`;
      let error: string|null = null;
      try {
        await tx.savepoint(async work => {
          sample();
          if ((await work`SELECT 1 FROM rpe_v5.rpe_world LIMIT 1`).length) throw new Error("Migration requires a fresh v5 schema");
          await setup(work);
          await using media = new MigrationMedia(q.dataDir ?? (q.sqlitePath && dirname(q.sqlitePath)),sample);
          if (kind!=="sqlite_v4") await readPostgres(work,q.sourceSchema ?? "public",tableDigests,sample,media);
          if (kind!=="pg_v4") {
            if (!q.sqlitePath) throw new Error("Missing SQLite source path");
            summary.sqliteSha256 = await readSqlite(work,q.sqlitePath,tableDigests,sample,media,
              kind==="combined" && (q.sourceSchema ?? "public")==="public");
          }
          await indexInput(work);
          using lumi = await LumiverseReader.open(q.lumiverseSqlitePath ?? await configuredLumiverse(q.dataDir));
          if (!lumi) await mapV4(work,sample);
          else try {
            await work.savepoint(async candidate => {
              await mapV4(candidate,sample,lumi);
              await lumi.verify();
            });
          } catch (error) {
            if (!(error instanceof SourceUnavailable)) throw error;
            console.warn(error.message);
            await mapV4(work,sample);
          }
          await publish(work,!!q.simulateChecksumMismatch,tableDigests,sample);
          const count = (t: string) => tableDigests.find(d => d.table==="rpe_"+t)!.targetCount;
          Object.assign(summary,{worlds:count("world"),branches:count("branch"),turns:count("chronicle_turn"),
            entities:count("entity_rev"),floorPlans:count("place_floor_plan"),castMinds:count("cast_tier3_self")},
            await checkMoney(work));
          if (summary.sqliteSha256 && q.sqlitePath && summary.sqliteSha256!==await fileHash(q.sqlitePath,sample)) {
            summary.sourceUntouched = false;
            throw new Error("SQLite source changed during migration");
          }
          await media.install(work);
          sample();
          await work`UPDATE rpe_v5.rpe_migration_report SET status='verified' WHERE migration_id=${migrationId}`;
        });
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause);
        if (!error) error = "Migration failed";
      }
      const [result] = await tx`UPDATE rpe_v5.rpe_migration_report SET
        status=${error ? "aborted":"completed"},schema_pointer_flipped=${!error},peak_rss_bytes=${peak},
        summary_jsonb=${JSON.stringify(summary)}::text::jsonb,table_digests_jsonb=${JSON.stringify(tableDigests)}::text::jsonb,
        error_message=${error},completed_at=${Date.now()} WHERE migration_id=${migrationId} RETURNING *`;
      return report(result);
    });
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
