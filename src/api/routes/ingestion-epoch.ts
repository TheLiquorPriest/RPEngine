// API §§1, 9 and CORE §§1.3, 10. The owner alone may open omniscient
// drafts. Provision the same durable CoW sessions as other Shower rehearsals.
import { arr, bool, int, nullable, obj, oneOf, opt, str, union, type Static } from "@earendil-works/pi-schema";
import { BACKGROUND_CONTEXT, CatalogContract, createPostgresPool } from "rp-harness";
import { resolveConnectionModel } from "../acp/models";
import { acpConfig, connection } from "../acp/connections";
import { consent } from "../acp/store";
import { executeBlueprintGuestOp } from "../../blueprints";
import { branch as readBranch, readCut, lineage, json, type Cut, type Database } from "../../kernel/cow/read";
import { compileLinearRegex, initLinearRegexWasm, replaceLinearRegex } from "rp-harness/helpers";
import { defineAsyncOp } from "../../supervisor";
import { advance, lockBranch, mutate } from "../../kernel/cow/write";
import { getEntityHead } from "../../kernel/entities";
import { lineage as mindLineage } from "../../minds/tiers/access";
import { episodes, upsertCastBelief, upsertSeatConfig } from "../../minds/tiers";
import type { MediaBinding } from "../../kernel/media";
import { bindings } from "../../ingestion/model";
import { IngestionJobs, ModelExtractor, domains, depths, IntakeError, EpochForge, epochConfig, epochOp, epochResponse,
  decision, ingestionOp, epochPreviewOp, type Bindings, undoIngestionCommit, Publication, rehearsalOp, Review, sourceSchema, spend } from "../../ingestion";
import { ApiFault, branch, branchKey, conflict, denied, invalid, missing, wire, write, slice, label, empty, id, key, page, ref, route, seq, world, type Context, type Route } from "../server/wire";

const jobs=world+"/import/jobs",job=jobs+"/:jobId",epoch=branch+"/epoch";
const intake=(c:Context)=>new IngestionJobs(c.sql,c.signal);
const review=(c:Context)=>new Review(c.w,c.params.jobId);
const forge=(c:Context)=>new EpochForge(ref(c));
const worker=(c:Context)=>({...ref(c),connectionUrl:c.connectionUrl});
const options=(c:Context)=>({actorKey:c.b,signal:c.signal});
const category=oneOf(domains);
const submission=union([
  obj({cardImportMode:opt(oneOf(["person_card","scenario_world_card"])),sources:arr(sourceSchema,{minItems:1}),branchId:opt(id),spendCapUsd:opt(spend),useDeterministicOnly:opt(bool())}),
  obj({upload:obj({uploadId:opt(id),part:seq,content:str({minLength:1})})}),
]);

// Only the owner process resolves the application's revision-fenced secrets.
async function resolveModels(c:Context,epochOnly=false):Promise<Bindings|undefined> {
  const {providers}=c.owner!;
  const rows=await c.sql`SELECT a.role,p.id,p.revision,coalesce(a.config->>'modelId',p.profile->>'modelId') AS model,
      coalesce(a.config->>'effort',a.config->>'thinkingLevel',p.profile->>'effort') AS effort
    FROM rpe_v5.rpe_seat_model_override a JOIN rpe_v5.rpe_connection p ON p.id=a.config->>'connectionId'
    WHERE a.role IN ('character','corpus-excavator','workshop-architect','assistant','default')
      AND a.config->>'enabled' IS DISTINCT FROM 'false'
      AND coalesce(a.config->>'modelId',p.profile->>'modelId') IS NOT NULL LIMIT 5`;
  const pick=(...roles:string[])=>roles.map(role=>rows.find(r=>r.role===role)).find(Boolean);
  const shared=pick("workshop-architect","assistant","default");
  const choice=pick("corpus-excavator") ?? shared ?? pick("character");
  const {workspace,model:target}=providers;
  const active=choice ?? (target && (await c.sql`SELECT id,revision,${target.modelId}::text AS model,profile->>'effort' AS effort
    FROM rpe_v5.rpe_connection WHERE id=${target.provider} LIMIT 1`)[0]);
  if (!active && target) {
    const resolved=await providers.hostModels.resolve({...target,sessionId:(await readBranch(c.sql,ref(c))).rphSessionId,
      scope:ref(c)},BACKGROUND_CONTEXT);
    if (resolved?.api==="faux") return;
    if (resolved) {
      const character={resolved,revision:target.provider};
      return {workspace,character,excavator:epochOnly ? undefined:character};
    }
  }
  const fallback=active ?? (await c.sql`SELECT id,revision,profile->>'modelId' AS model,profile->>'effort' AS effort
    FROM rpe_v5.rpe_connection WHERE profile->>'modelId' IS NOT NULL ORDER BY id LIMIT 1`)[0];
  if (!fallback) return;
  const person=pick("character") ?? shared ?? fallback;
  const bind=async (r:typeof fallback)=>{
    const resolved=await resolveConnectionModel(c,r.id,r.model);
    return {revision:r.revision,resolved:resolved.acp && r.effort ? {...resolved,thinkingLevel:r.effort} : resolved};
  };
  const character=await bind(person);
  const same=person.id===fallback.id && person.model===fallback.model && person.effort===fallback.effort;
  const excavator=epochOnly ? undefined:same ? character:await bind(fallback);
  return {workspace,character,excavator};
}
// Keep the owner's live grant through dispatch. Only its exact fingerprint
// crosses IPC, and a CLI revocation cancels even a detached cast job.
async function withModelConsent<T>(c:Context,models:Bindings|undefined,signal:AbortSignal|undefined,
  dispatch:(signal?:AbortSignal)=>Promise<T>) {
  using grants=new DisposableStack();
  const signals=signal ? [signal] : [];
  for (const seat of new Set([models?.character,models?.excavator])) {
    const acp=seat?.resolved.acp;
    if (!seat || !acp) continue;
    const profile=await connection(c,acp.connectionId),dir=c.owner!.dataDir;
    if (profile.revision!==seat.revision || acp.rootDir!==dir) conflict();
    const config=acpConfig(profile,dir);
    const grant=grants.use(await consent(dir,"acp-local-app",config));
    signals.push(grant.gate.require(config));
    seat.acpFingerprint=grant.fingerprint;
  }
  return await dispatch(signals.length ? AbortSignal.any(signals) : undefined);
}
async function bound(c:Context,jobId:string) {
  const j=await new Review(c.w,jobId).get(c.sql);
  if (j.preflight.fullCast) invalid("Use Crystallize Full Cast to resume this job.");
  return j.preflight.modelPlan ? resolveModels(c,!!j.preflight.epoch):undefined;
}
async function run(c:Context,request:Static<typeof ingestionOp.inputSchema>["request"]) {
  const models=request.action==="create" ? request.useDeterministicOnly ? undefined:await resolveModels(c):
    await bound(c,request.jobId);
  return withModelConsent(c,models,c.signal,signal=>
    c.supervisor.dispatch(ingestionOp,{...worker(c),models,request},{actorKey:c.b,signal}));
}
async function preview(c:Context,config:Static<typeof epochConfig>) {
  const models=config.useDeterministicOnly ? undefined:await resolveModels(c,true);
  return c.supervisor.dispatch(epochPreviewOp,{...worker(c),models,config},options(c));
}
async function advanceEpoch(c:Context,input:Omit<Static<typeof epochOp.inputSchema>,keyof ReturnType<typeof worker>>) {
  const r=await c.supervisor.dispatch(epochOp,{...worker(c),...input},options(c));
  return r.status==="running" ? run(c,{action:"settle",jobId:r.runId}):r;
}

type Fork={branchId:string;sessionId:string};
async function rehearsal(c:Context,label:string,run:(child:Fork)=>Promise<unknown>) {
  const parent=await readBranch(c.sql,ref(c));
  const daemon=c.owner!.daemon;
  const branchId=branchKey(c.w,key());
  const catalog=await daemon.hostInstance.get(CatalogContract,{},BACKGROUND_CONTEXT);
  try {
    const {id:sessionId}=await catalog.createSession({parentSessionId:parent.rphSessionId,
      fork:{mode:"cow",disposition:"rehearsal",label}},BACKGROUND_CONTEXT);
    try {
      await daemon.catalog.updateSession(sessionId,{scope:{worldId:c.w,branchId}});
      return await run({branchId,sessionId});
    } catch (error) {
      // A lost reply after commit must not delete a live rehearsal's session.
      const persisted=await readBranch(c.sql,{worldId:c.w,branchId}).catch(e=>{
        if (e.message==="Branch not found") return undefined;
        throw e;
      });
      if (!persisted) await daemon.catalog.deleteSession(sessionId);
      throw error;
    }
  } finally { catalog.release(); }
}

// API §§10–11. Resolve tombstones before filtering the visible slice. A preview
// never enters the write transaction and never changes the stored story.
const styles = branch + "/display-styles";
const depth = nullable(int({ minimum: 0 }));
const placements = arr(str({ minLength: 1 }), { minItems: 1 });
const fields = { flags: opt(str()), replacementTemplate: opt(str()), placement: opt(placements),
  minDepth: opt(depth), maxDepth: opt(depth), trimStrings: opt(arr(str({ minLength: 1 }))),
  enabled: opt(bool()), promptOnly: opt(bool()), expectedHeadSeq: opt(seq) };
const newStyle = obj({ ...fields, label, pattern: str({ minLength: 1 }) });
const previewStyle = obj({ ...fields, pattern: str(), previewOnly: oneOf([true]), input: str(),
  atPlacement: str(), atDepth: seq, maxOutputBytes: opt(int({ minimum: 1, maximum: 240000 })) });
const changeStyle = obj({ ...fields, label: opt(label), pattern: opt(str({ minLength: 1 })) });
type Style = Required<Pick<Static<typeof newStyle>, "pattern"|"label">> & {
  flags: string; replacementTemplate: string; placement: string[]; minDepth: number | null;
  maxDepth: number | null; enabled: boolean; trimStrings: string[]; engineStatus: string;
};
function versions(db: Database, cut: Cut, ruleId?: string) {
  return db`SELECT DISTINCT ON (r.rule_id) r.* FROM rpe_v5.rpe_display_style_rule r
    LEFT JOIN (${lineage(db, cut)}) l USING(branch_id)
    WHERE r.world_id=${cut.worldId} AND (r.branch_id='' OR r.state_seq<=l.max_seq)
    ${ruleId ? db`AND r.rule_id=${ruleId}` : db``}
    ORDER BY r.rule_id,l.ord DESC NULLS LAST,r.state_seq DESC`;
}
async function saveStyle(c: Context, patch: Static<typeof changeStyle>, deleted = false) {
  const request = await write(c, patch);
  const ruleId = c.params.ruleId ?? key();
  await initLinearRegexWasm();
  return c.sql.begin(async tx => {
    const cut = await advance(tx, request);
    const [row] = await tx`SELECT * FROM (${versions(tx, cut, ruleId)}) r WHERE NOT deleted LIMIT 1`;
    if (c.params.ruleId && !row) missing();
    const prior = row && wire(row) as Style | undefined;
    const next = { flags: "g", replacementTemplate: "", placement: ["prose"], minDepth: null, maxDepth: null,
      trimStrings: [], enabled: true, ...prior, ...patch };
    if (!next.label || !next.pattern || next.minDepth != null && next.maxDepth != null && next.minDepth > next.maxDepth)
      invalid("Check the style name, pattern and depth range.");
    const check = compileLinearRegex(next.pattern, next.flags, next.replacementTemplate);
    const craft = patch.promptOnly ?? prior?.engineStatus === "needs_craft_migration";
    const status = craft ? "needs_craft_migration" : check.ok ? "active_re2" : "needs_re2_rewrite";
    const [saved] = await tx`INSERT INTO rpe_v5.rpe_display_style_rule
      (world_id,branch_id,rule_id,state_seq,label,pattern,flags,replacement_template,placement,min_depth,
       max_depth,trim_strings,enabled,engine_status,deleted)
      VALUES (${c.w},${c.b},${ruleId},${cut.seq},${next.label},${next.pattern},${next.flags},
        ${next.replacementTemplate},${next.placement}::text[],${next.minDepth},${next.maxDepth},
        ${next.trimStrings}::text[],${status === "active_re2" && next.enabled && !deleted},${status},${deleted})
      RETURNING *`;
    c.signal.throwIfAborted();
    return wire(saved);
  });
}

async function renderStyle(q: Static<typeof previewStyle>) {
  await initLinearRegexWasm();
  const result = compileLinearRegex(q.pattern, q.flags ?? "g", q.replacementTemplate);
  const unchanged = { output: q.input, truncatedByCap: false, matchCount: 0 };
  if (q.promptOnly) return { ...unchanged, engineStatus: "needs_craft_migration" };
  if (!result.ok) return { ...unchanged, engineStatus: "needs_re2_rewrite", reason: result.message };
  if (!q.pattern || !(q.placement ?? ["prose"]).includes(q.atPlacement) ||
      q.atDepth < (q.minDepth ?? 0) || q.atDepth > (q.maxDepth ?? Infinity)) return unchanged;
  const rendered = replaceLinearRegex(q.input, result.compiled, q.replacementTemplate ?? "",
    { maxOutputBytes: q.maxOutputBytes ?? Math.min(4 * Buffer.byteLength(q.input) + 65536, 240000) });
  if (rendered.truncatedByCap) return rendered;
  let output = rendered.output;
  for (const part of q.trimStrings ?? []) output = output.replaceAll(part, "");
  return { ...rendered, output };
}

const presentation: Route[] = [
  route("GET", styles, "play", obj({ cursor: page.cursor, limit: page.limit, q: opt(str()),
    enabled:opt(oneOf(["true"])), inactive:opt(oneOf(["true","false"])),
    asOfStateSeq:page.asOfStateSeq, asOfTurnSeq:page.asOfTurnSeq }), async (c,q) => {
    const play=q.enabled==="true";
    if (!play && (c.viewer.principalKind!=="owner" || c.viewer.veilPolicy!=="open")) denied();
    const db = c.sql, limit = q.limit ?? 30;
    const cut = await readCut(db, { ...ref(c), asOfStateSeq:q.asOfStateSeq, asOfTurnSeq:q.asOfTurnSeq });
    const current = versions(db, cut);
    if (play) {
      // A reader receives only the active prose transforms, without editorial labels or disabled patterns.
      const rules=await db`select rule_id,pattern,flags,replacement_template,placement,min_depth,max_depth,
          trim_strings,enabled,engine_status from (${current}) r
        where not deleted and enabled and engine_status='active_re2' and rule_id>${q.cursor ?? ""}
          and placement && array['prose','assistant_output']::text[] order by rule_id limit ${limit+1}`;
      return slice(rules.map(wire),limit,row=>row.ruleId,cut.seq,cut.realityId,cut.asOfTurnSeq);
    }
    const rows = await db`SELECT * FROM (${current}) r WHERE NOT deleted AND rule_id>${q.cursor ?? ""}
      AND (NOT enabled AND engine_status='needs_re2_rewrite')=${q.inactive === "true"}
      AND strpos(lower(label),lower(${q.q ?? ""}))>0 ORDER BY rule_id LIMIT ${limit + 1}`;
    const [summary] = await db`SELECT count(*)::int AS n FROM (${current}) r
      WHERE NOT deleted AND NOT enabled AND engine_status='needs_re2_rewrite'`;
    return { ...slice(rows.map(wire), limit, row => row.ruleId, cut.seq, cut.realityId, cut.asOfTurnSeq),
      inactiveCount: summary.n };
  }),
  route("GET", styles + "/:ruleId","owner",obj({asOfStateSeq:page.asOfStateSeq}),async (c,q) => {
    const cut = await readCut(c.sql,{ ...ref(c),asOfStateSeq:q.asOfStateSeq });
    const [row] = await c.sql`SELECT * FROM (${versions(c.sql,cut,c.params.ruleId)}) r WHERE NOT deleted LIMIT 1`;
    return wire(row ?? missing());
  }),
  route("POST", styles, "owner", union([previewStyle,newStyle]), async (c,q) =>
    "previewOnly" in q ? renderStyle(q) : saveStyle(c,q), "terminal"),
  route("PATCH", styles + "/:ruleId", "owner", changeStyle, (c,q) => saveStyle(c,q)),
  route("DELETE", styles + "/:ruleId", "owner", obj({ expectedHeadSeq: opt(seq) }), (c,q) => saveStyle(c,q,true)),
  ...(["PATCH","DELETE"] as const).map(method => route(method, branch + "/media/:bindingId","owner",
    obj({expectedHeadSeq:opt(seq),expressionTag:opt(nullable(id)),targetId:opt(id),
      targetKind:opt(oneOf(["entity_portrait","entity_expression","place_map"]))}),async (c,q) =>
    mutate(c.sql,await write(c,q),method === "DELETE" ? "media.unbind" : "media.bind",async (tx,cut) => {
      const [row] = await tx`SELECT b.* FROM (${lineage(tx,cut)}) l JOIN rpe_v5.rpe_media_binding b USING(branch_id)
        WHERE b.world_id=${c.w} AND b.state_seq<=l.max_seq AND b.binding_id=${c.params.bindingId}::uuid
        ORDER BY l.ord DESC,b.state_seq DESC LIMIT 1`;
      if (!row || row.deleted) missing();
      const binding: MediaBinding = { bindingId: row.binding_id, targetKind: row.target_kind, targetId: row.target_id,
        expressionTag: row.expression_tag, pictureLedgerState: row.picture_ledger_state,
        mediaSha256: row.media_sha256, membraneVisibility: row.membrane_visibility };
      if (q.targetId) {
        const target = await getEntityHead(tx,{ ...ref(c),realityId:cut.realityId,entityId:q.targetId });
        if (!target || (q.targetKind === "place_map" && target.kind !== "place")) invalid();
      }
      const after = method === "DELETE" ? { ...binding,deleted:true } : { ...binding,
        targetId:q.targetId ?? binding.targetId,targetKind:q.targetKind ?? binding.targetKind,
        expressionTag:q.expressionTag === undefined ? binding.expressionTag : q.expressionTag ?? undefined };
      return { before:{ binding },after:{ binding:after },targetEntityIds:[...new Set([binding.targetId,after.targetId])] };
    }))),
];

// CORE §10.1. The same durable job and charge ledger as Import retains a
// result across interruption. Only the character's surviving memories cross
// the model boundary. Historical prose and dates are never rewritten.
const crystalAsk = obj({ previewOnly: opt(bool()), expectedHeadSeq: opt(seq) });
type CrystalAsk = Static<typeof crystalAsk>;
type Scope = ReturnType<typeof ref>;
function pendingCast(db: Database, scope: Scope & { asOfStateSeq: number }) {
  return db`WITH ${mindLineage(db,scope)}, candidates AS (
    SELECT actor_id,max(state_seq) AS latest FROM (${episodes(db,scope)}) e
      WHERE mode='ingested' GROUP BY actor_id
  ) SELECT a.actor_id,a.latest FROM candidates a LEFT JOIN LATERAL (
    SELECT p.deleted,p.crystallized_at_state_seq FROM lineage l JOIN rpe_v5.rpe_cast_seat_config p
      ON p.world_id=l.wid AND p.branch_id=l.bid AND p.actor_id=a.actor_id AND p.state_seq<=l.cap
    ORDER BY l.hop DESC,p.state_seq DESC LIMIT 1
  ) s ON true WHERE NOT coalesce(s.deleted,false) AND coalesce(s.crystallized_at_state_seq,-1)<a.latest`;
}

// Capture the work list once per admitted quote. Each following operation
// advances by indexed actor key instead of rescanning the world's memories.
async function queueCast(db: Database,scope: Scope,at: number,jobId: string) {
  await db`INSERT INTO rpe_v5.rpe_ingestion_actor(job_id,actor_id,name,citation)
    SELECT ${jobId},a.actor_id,a.actor_id,jsonb_build_object('stateSeq',a.latest)
    FROM (${pendingCast(db,{...scope,asOfStateSeq:at})}) a`;
}

export const crystallizeCastOp = defineAsyncOp({
  name: "ingestion.crystallizeCast", plane: "worker-terminal", moduleUrl: import.meta.url,
  memoryBudgetMiB: 128, maxInputBytes: 256 * 1024, timeoutMs: 300000,
  inputSchema: obj({ connectionUrl: str(), worldId: id, branchId: str(), models: opt(bindings),
    ask: crystalAsk, jobId: opt(id), generation: opt(seq) }),
  async fn(ctx, input) {
    const { worldId, branchId, models, jobId, generation, ask } = input;
    const scope = { worldId, branchId };
    await using db = createPostgresPool(input.connectionUrl,{ max: 1 });
    const model = await ModelExtractor.load(db,models);
    if (!jobId) {
      const cut = await readCut(db,scope);
      if (ask.expectedHeadSeq != null && cut.seq !== ask.expectedHeadSeq) conflict();
      const [row] = await db`SELECT count(*)::int AS n FROM (${pendingCast(db,{ ...scope, asOfStateSeq: cut.seq })}) p`;
      const pendingActors = Number(row.n);
      const estimate = ModelExtractor.estimate(model,0,pendingActors,20 * 512 * pendingActors,true);
      const quote = { previewOnly: !!ask.previewOnly, pendingActors, estimatedCalls: pendingActors,
        estimatedCostBand: model || !pendingActors ? estimate.estimatedCostUsdBand : null, headSeq: cut.seq };
      if (ask.previewOnly || !pendingActors) return { quote };
      if (!model) invalid("Choose a character model in Connections before starting this job.");
      return db.begin(async tx => {
        await lockBranch(tx,scope);
        if ((await readBranch(tx,scope)).headSeq !== cut.seq) conflict();
        const [previous] = await tx`SELECT * FROM rpe_v5.rpe_ingestion_job WHERE world_id=${worldId}
          AND branch_id=${branchId} AND preflight ? 'fullCast' AND status IN ('running','paused')
          ORDER BY created_at DESC LIMIT 1 FOR UPDATE`;
        const now = Date.now();
        if (previous) {
          if (previous.status === "running" && now - Number(previous.updated_at) < 300000)
            throw new ApiFault("branch_job_active","A cast job is already running.");
          ModelExtractor.bind(model,previous);
          const [resumed] = await tx`UPDATE rpe_v5.rpe_ingestion_job SET generation=generation+1,
            status='running',pause_reason=NULL,updated_at=${now},base_seq=${cut.seq},actor_cursor='',
            preflight=jsonb_set(preflight,'{detectedPrincipals}',to_jsonb(checkpoint+${pendingActors}::int))
            WHERE job_id=${previous.job_id} RETURNING job_id,generation`;
          await tx`DELETE FROM rpe_v5.rpe_ingestion_actor WHERE job_id=${resumed.job_id}`;
          await queueCast(tx,scope,cut.seq,resumed.job_id);
          return { quote, jobId: String(resumed.job_id), generation: Number(resumed.generation) };
        }
        const next = key();
        await tx`INSERT INTO rpe_v5.rpe_ingestion_job
          (job_id,world_id,branch_id,reality_id,base_seq,status,stage,preflight,created_at,updated_at)
          VALUES (${next},${worldId},${branchId},${cut.realityId},${cut.seq},'running',4,
          ${json(tx,{ ...estimate, fullCast:true, detectedPrincipals:pendingActors })},${now},${now})`;
        await queueCast(tx,scope,cut.seq,next);
        return { quote, jobId: next, generation: 0 };
      });
    }
    const job = await new Review(worldId,jobId).get(db);
    if (job.branch_id !== branchId || !job.preflight.fullCast || job.status !== "running" ||
        job.generation !== generation) return { more: false };
    const extractor = ModelExtractor.bind(model,job) ?? invalid("Reconnect the character model to resume.");
    const cut = await readCut(db,scope);
    if (cut.seq !== Number(job.base_seq) || job.reality_id !== cut.realityId) conflict();
    const pinned = { ...scope, asOfStateSeq: cut.seq };
    const [actor] = await db`SELECT actor_id FROM rpe_v5.rpe_ingestion_actor
      WHERE job_id=${jobId} AND actor_id>${job.actor_cursor} ORDER BY actor_id LIMIT 1`;
    if (!actor) {
      await db`UPDATE rpe_v5.rpe_ingestion_job SET status='committed',stage=5,updated_at=${Date.now()}
        WHERE job_id=${jobId} AND generation=${job.generation} AND status='running'`;
      return { more: false };
    }
    const actorId = String(actor.actor_id);
    const rows = await db`WITH ${mindLineage(db,pinned)}
      SELECT episode_id,left(summary_md,1200) AS text,world_clock_ms,left(agenda_lens,240) AS spin
      FROM (${episodes(db,pinned,actorId)}) e WHERE mode='ingested'
      ORDER BY emotional_charge DESC,state_seq DESC,episode_id LIMIT 20`;
    if (!rows.length) conflict();
    const evidence = rows.map(r => ({
      sceneId: String(r.episode_id), text: String(r.text), spin: String(r.spin), mode: "firsthand" as const,
      sourceActorId: actorId, hops: 0, clockMs: Number(r.world_clock_ms),
      citation: { sourceId: String(r.episode_id), chapterOrMsg: "memory", byteRange: [0,Buffer.byteLength(r.text)] as [number,number] },
    }));
    const mind = await extractor.crystallize(actorId,evidence,undefined,jobId + ":" + actorId,ctx.signal);
    if (mind.actorId !== actorId || !mind.tier2.length || mind.tier2.some(m =>
      !evidence.some(e => e.sceneId === m.sceneId) || !m.subjectiveText.trim() || m.subjectiveText.includes("{{")))
      invalid("The character’s reply needs a source for each memory.");
    await db.begin(async tx => {
      await lockBranch(tx,scope);
      const latest = await new Review(worldId,jobId).get(tx,true);
      if (latest.generation !== generation || latest.status !== "running") conflict();
      const next = await advance(tx,{ ...scope, expectedHeadSeq: cut.seq, actorSeat: "Keeper" });
      const target = { ...scope, actorId, callerRole: "Keeper" as const, literaryTurnSeq: null, stateSeq: next.seq };
      for (const memory of mind.tier2) {
        await upsertCastBelief(tx,{ ...target, subjectKind: "person", subjectId: actorId,
          claimFacet: "memory:" + memory.sceneId, claimMd: memory.subjectiveText,
          epistemicMode: "inferred", stance: "suspects", supportingEpisodeIds: [memory.sceneId] });
      }
      await upsertSeatConfig(tx,{ ...target, crystallizedAtStateSeq: next.seq });
      ctx.signal.throwIfAborted();
      await tx`UPDATE rpe_v5.rpe_ingestion_job SET checkpoint=checkpoint+1,actor_cursor=${actorId},
        base_seq=${next.seq},updated_at=${Date.now()} WHERE job_id=${jobId}`;
    });
    return { more: true };
  },
});

async function crystallizeAll(c: Context, ask: CrystalAsk) {
  const args = { ...worker(c), models: await resolveModels(c,true), ask };
  const plan = await c.supervisor.dispatch(crystallizeCastOp,args,options(c));
  if (!("quote" in plan)) conflict();
  if (!("jobId" in plan)) return plan.quote;
  const { jobId, generation } = plan;
  if (jobId && generation != null) {
    // The request may close immediately after admission. Continue under the
    // supervisor, checking the persisted generation between paid calls.
    async function processCast(signal?:AbortSignal) {
      for (;;) {
        const step = await c.supervisor.dispatch(crystallizeCastOp,{ ...args, jobId, generation },{actorKey:c.b,signal});
        if (!("more" in step) || !step.more) return;
      }
    }
    void withModelConsent(c,args.models,c.owner!.lifetimeSignal,processCast).catch(async () => {
      await c.sql`UPDATE rpe_v5.rpe_ingestion_job SET status='paused',pause_reason='interrupted',updated_at=${Date.now()}
        WHERE job_id=${jobId} AND generation=${generation} AND status='running'`;
    }).catch(() => console.error("Could not record the interrupted cast job."));
  }
  return { ...plan.quote, jobId };
}

async function submitImport(c:Context,q:Static<typeof submission>) {
  if ("upload" in q) return intake(c).upload(c.w,q.upload.part,q.upload.content,q.upload.uploadId);
  const sources = q.sources.map(source => source.kind === "character_card_v2_v3" && q.cardImportMode ?
    { ...source,format:q.cardImportMode } : source);
  return run(c,{action:"create",sources,spendCapUsd:q.spendCapUsd,
    useDeterministicOnly:q.useDeterministicOnly});
}

export const ingestionEpochRoutes:Route[]=[
  route("POST",branch+"/cast/crystallize-all","owner",crystalAsk,crystallizeAll,"main"),
  ...presentation,
  route("POST",jobs,"owner",submission,submitImport,"main"),
  route("GET",jobs,"owner",obj({cursor:opt(id),limit:page.limit}),async(c,q)=>intake(c).list(c.w,q.cursor,q.limit)),
  route("GET",job,"owner",empty,async c=>intake(c).status(c.w,c.params.jobId)),
  ...(["start","resume"] as const).map(action=>route("POST",job+"/"+action,"owner",obj({spendCapUsd:opt(spend)}),
    async(c,q)=>run(c,{action,jobId:c.params.jobId,...q}),"main")),
  ...(["pause","cancel"] as const).map(action=>route("POST",job+"/"+action,"owner",empty,
    async c=>intake(c).control(c.w,c.params.jobId,action),"terminal")),
  route("GET",job+"/trays","owner",obj({reviewDepth:opt(oneOf(depths)),category:opt(category),
    cursor:opt(str({pattern:"^[0-9]{1,19}\\.[0-9]{1,19}$"})),limit:page.limit}),
    async(c,q)=>review(c).trays(c.sql,q)),
  route("POST",job+"/candidates/:candidateId/adjudicate","owner",decision,
    async(c,q)=>run(c,{action:"adjudicate",jobId:c.params.jobId,candidateId:c.params.candidateId,decision:q}),"main"),
  route("POST",job+"/approve-category","owner",obj({category}),async(c,q)=>review(c).approve(c.sql,q.category)),
  route("POST",job+"/relive-scene","owner",obj({actorId:id,sceneId:id,requestId:opt(id)}),
    async(c,q)=>run(c,{action:"relive",jobId:c.params.jobId,...q}),"main"),
  route("POST",job+"/rehearse-first-beat","owner",obj({branchId:opt(id)}),async c=>
    rehearsal(c,"First beat",child=>c.supervisor.dispatch(rehearsalOp,{connectionUrl:c.connectionUrl,worldId:c.w,
      parentBranchId:c.b,jobId:c.params.jobId,...child},options(c))),"main"),
  route("POST",job+"/commit","owner",obj({expectedHeadSeq:opt(seq)}),async(c,q)=>
    new Publication(c.w,c.params.jobId).commit(c.sql,c.viewer,
      {execute:(call,opts)=>c.supervisor.dispatch(executeBlueprintGuestOp,call,{...opts,signal:c.signal})},c.signal,q.expectedHeadSeq)),
  route("POST",job+"/undo","owner",obj({expectedHeadSeq:opt(seq)}),async(c,q)=>
    undoIngestionCommit(c.sql,c.w,c.params.jobId,c.viewer,c.signal,q.expectedHeadSeq)),
  route("POST",epoch+"/preflight","owner",epochConfig,async(c,q)=>preview(c,q),"main"),
  route("POST",epoch+"/start","owner",epochConfig,async(c,config)=>{
    const {baseSeq,estimatedCalls,estimatedTokens,estimatedCostUsdBand,modelPlan,excavation,crystallization}=await preview(c,config);
    return advanceEpoch(c,{config:{...config,expectedHeadSeq:baseSeq},
      estimate:{estimatedCalls,estimatedTokens,estimatedCostUsdBand,modelPlan,excavation,crystallization}});
  },"blueprint"),
  route("POST",epoch+"/pause","owner",obj({runId:id}),async(c,q)=>forge(c).pause(c.sql,q.runId),"terminal"),
  route("POST",epoch+"/resume","owner",obj({runId:id,spendCapUsd:opt(spend)}),async(c,q)=>advanceEpoch(c,q),"blueprint"),
  route("POST",epoch+"/:epochRunId/cancel","owner",empty,async c=>forge(c).pause(c.sql,c.params.epochRunId,"cancelled"),"terminal"),
  route("GET",epoch+"/:runId","owner",empty,async c=>forge(c).status(c.sql,c.params.runId)),
  route("POST",epoch+"/:runId/interrupt","owner",epochResponse,async(c,answer)=>{
    const respond=(fork?:Fork)=>advanceEpoch(c,{runId:c.params.runId,answer,fork});
    return answer.action==="zoom_in_rehearse" ? await rehearsal(c,"Epoch",respond):await respond();
  },"blueprint"),
].flatMap(r=>r.path.startsWith(jobs) ? [r,{...r,path:r.path.replace(jobs,world+"/ingestion/jobs")}] : [r])
.map(r=>({...r,async run(c:Context,q:unknown) {
  try { return await r.run(c,q); }
  catch (e) {
    if (e instanceof IntakeError) throw new ApiFault(e.code,e.message);
    throw e;
  }
}}));
