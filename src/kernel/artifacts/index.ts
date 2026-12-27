// CORE 16.1, API 14. Artifacts have their own reality-scoped history. Resolve
// the winning revision before exposing a match, even on an inherited cut.
import { arr, bool, int, map, obj, oneOf, opt, str, unknown } from "@earendil-works/pi-schema";
import { defineAsyncOp } from "../../supervisor";
import type { Fragment, Row, TransactionSql } from "postgres";
import { effective, json, lineage, pageSize, readCut, realityAt, type Cut, type Database, type Scope } from "../cow/read";
import { mutate, type WriteRequest } from "../cow/write";
import type { Delta } from "../cow/projections";
import type { DiegeticArtifactRecord as Artifact } from "../types";

interface Visibility {
  povEntityId?: string; veilState?: "down" | "open" | "up";
}
export interface ArtifactQuery extends Scope, Visibility {
  placeId?: string; containerEntityId?: string; archetype?: string; q?: string; cursor?: string; limit?: number;
}
function artifact(r: Row): Artifact {
  return { worldId:r.world_id, branchId:r.branch_id, realityId:r.reality_id, artifactId:r.artifact_id,
    stateSeq:Number(r.state_seq), archetype:r.archetype, blueprintId:r.blueprint_id ?? undefined,
    artifactKind:r.artifact_kind ?? undefined, title:r.title, medium:r.medium, placeId:r.place_id ?? undefined,
    containerEntityId:r.container_entity_id ?? undefined, senderEntityId:r.sender_entity_id ?? undefined,
    visibleToEntityIds:r.visible_to_entity_ids, concealed:r.concealed, payload:r.payload_jsonb,
    tombstoned:r.tombstoned, createdAt:Number(r.created_at) };
}
function visible(sql:Database,c:Cut,q:Visibility) {
  if (q.veilState==="open" && !q.povEntityId) return sql`true`;
  const seat=q.povEntityId ?? "";
  // Match the entity membrane at this same CoW cut, before either search or
  // pagination. Both references must resolve, including on inherited takes.
  return sql`((not a.concealed and jsonb_array_length(a.visible_to_entity_ids)=0
      or (${!!seat} and a.visible_to_entity_ids ? ${seat}))
    and not exists (
      select from (values (a.place_id),(a.container_entity_id)) ref(id)
      where ref.id is not null and not exists (
        select from (${effective(sql,c)}) e
        left join (${effective(sql,c,false,seat)}) me on not me.deleted and me.kind='person' and me.state_seq<=${c.seq}
        where e.entity_id=ref.id and not e.deleted and e.standing<>'retired' and e.state_seq<=${c.seq}
          and (e.entity_id=${seat} or e.state_json#>'{attributes,visibleToEntityIds}' ? ${seat}
            or e.state_json#>'{attributes,knownBySeatIds}' ? ${seat}
            or (e.state_json#>>'{attributes,concealed}' is distinct from 'true'
              and (e.state_json#>>'{attributes,public}'='true' or (e.kind='place' and
                (me.place_id=e.entity_id or me.state_json#>'{attributes,cellsSeen}' ? e.entity_id
                  or e.state_json#>'{attributes,visitedBySeatIds}' ? ${seat})))))
          and (e.kind<>'place' or me.place_id=e.entity_id or e.state_json#>>'{attributes,cellId}' is null
            or me.state_json#>'{attributes,cellsSeen}' ? (e.state_json#>>'{attributes,cellId}'))
      )))`;
}
// Head pointers are derived and absent on import. The indexed revision seek
// works for imported and frozen slices as well as current local revisions.
function latest(sql:Database,c:Cut,reality:Fragment,id:Fragment) {
  return sql`select hit.* from slices s cross join lateral (
    select * from rpe_v5.rpe_diegetic_artifact d where d.world_id=${c.worldId} and d.branch_id=s.branch_id
      and d.reality_id=${reality} and d.artifact_id=${id} and d.state_seq<=s.max_seq
    order by d.state_seq desc limit 1
  ) hit order by s.ord desc limit 1`;
}
function candidates(sql:Database,c:Cut) {
  return sql`from slices l join rpe_v5.rpe_diegetic_artifact a on a.world_id=${c.worldId}
    and a.branch_id=l.branch_id and a.state_seq<=l.max_seq where not a.tombstoned and exists (
      select from (${latest(sql,c,sql`a.reality_id`,sql`a.artifact_id`)}) w
        where w.branch_id=a.branch_id and w.state_seq=a.state_seq)`;
}
export async function listDiegeticArtifacts(sql:Database,q:ArtifactQuery) {
  const c=await readCut(sql,q), limit=pageSize(q.limit);
  const rows=await sql`with slices as materialized (${lineage(sql,c)})
    select a.* ${candidates(sql,c)} and a.reality_id=${c.realityId} and ${visible(sql,c,q)}
      and a.artifact_id>${q.cursor ?? ""}
      ${q.placeId ? sql`and a.place_id=${q.placeId}` : sql``}
      ${q.containerEntityId ? sql`and a.container_entity_id=${q.containerEntityId}` : sql``}
      ${q.archetype ? sql`and a.archetype=${q.archetype}` : sql``}
      ${q.q ? sql`and strpos(lower(concat_ws(' ',a.title,a.medium,a.archetype,a.payload_jsonb::text)),lower(${q.q}))>0` : sql``}
    order by a.artifact_id limit ${limit+1}`;
  const items=rows.slice(0,limit).map(artifact);
  return { items,nextCursor:rows.length>limit ? items.at(-1)!.artifactId : null,
    asOfStateSeq:c.seq,asOfTurnSeq:c.asOfTurnSeq,realityId:c.realityId };
}
export async function artifactAt(sql:Database,c:Cut,artifactId:string,viewer:Visibility={veilState:"open"}) {
  const [r]=await sql`with slices as (${lineage(sql,c)}) select a.* from
    (${latest(sql,c,sql`${c.realityId}`,sql`${artifactId}`)}) a where not a.tombstoned and ${visible(sql,c,viewer)} limit 1`;
  return r ? artifact(r) : undefined;
}
export async function getDiegeticArtifact(sql:Database,q:Scope & Visibility & {artifactId:string}) {
  // Owner writes check existence against the unprojected preimage.
  const preimage=q.veilState===undefined && q.povEntityId===undefined && "callerRole" in q && q.callerRole==="owner";
  return artifactAt(sql,await readCut(sql,q),q.artifactId,preimage ? undefined : q);
}
export async function appendArtifact(tx:TransactionSql,c:Cut,a:Artifact):Promise<Artifact> {
  await tx`insert into rpe_v5.rpe_diegetic_artifact
    (world_id,branch_id,reality_id,artifact_id,state_seq,archetype,blueprint_id,artifact_kind,title,medium,
     place_id,container_entity_id,sender_entity_id,visible_to_entity_ids,concealed,payload_jsonb,tombstoned,created_at)
    values (${c.worldId},${c.branchId},${a.realityId},${a.artifactId},${c.seq},${a.archetype},${a.blueprintId ?? null},
      ${a.artifactKind ?? null},${a.title},${a.medium},${a.placeId ?? null},${a.containerEntityId ?? null},${a.senderEntityId ?? null},
      ${json(tx,a.visibleToEntityIds)},${a.concealed},${json(tx,a.payload)},${a.tombstoned},${a.createdAt})`;
  await tx`insert into rpe_v5.rpe_diegetic_artifact_head_ptr (world_id,branch_id,reality_id,artifact_id,head_state_seq)
    values (${c.worldId},${c.branchId},${a.realityId},${a.artifactId},${c.seq})
    on conflict (world_id,branch_id,reality_id,artifact_id) do update set head_state_seq=excluded.head_state_seq`;
  return {...a,worldId:c.worldId,branchId:c.branchId,stateSeq:c.seq};
}
function slice(...artifacts:Artifact[]):Delta & {artifacts:Artifact[]} { return {artifacts}; }
type Draft = Partial<Omit<Artifact,"worldId"|"branchId"|"realityId"|"stateSeq"|"createdAt"|"tombstoned">>;
export async function upsertDiegeticArtifact(sql:Database,q:WriteRequest & Draft) {
  const artifactId=q.artifactId ?? crypto.randomUUID();
  let saved!:Artifact;
  const result=await mutate(sql,q,"artifacts.upsert_artifact",async(tx,c)=>{
    const old=await artifactAt(tx,c,artifactId);
    const title=q.title ?? old?.title,medium=q.medium ?? old?.medium,archetype=q.archetype ?? old?.archetype;
    const visibleToEntityIds=[...new Set(q.visibleToEntityIds ?? old?.visibleToEntityIds ?? [])];
    const payload=q.payload ?? old?.payload ?? {};
    if (!artifactId.trim() || !title?.trim() || !medium?.trim() || !archetype?.trim() ||
        visibleToEntityIds.some(id=>!id.trim()) || typeof payload!=="object" || Array.isArray(payload))
      throw new TypeError("Invalid diegetic artifact");
    saved=await appendArtifact(tx,c,{worldId:c.worldId,branchId:c.branchId,realityId:c.realityId,artifactId,stateSeq:c.seq,
      title,medium,archetype,visibleToEntityIds,payload,concealed:q.concealed ?? old?.concealed ?? false,
      blueprintId:q.blueprintId ?? old?.blueprintId,artifactKind:q.artifactKind ?? old?.artifactKind,
      placeId:q.placeId ?? old?.placeId,containerEntityId:q.containerEntityId ?? old?.containerEntityId,
      senderEntityId:q.senderEntityId ?? old?.senderEntityId,tombstoned:false,createdAt:old?.createdAt ?? Date.now()});
    return {before:slice(old ?? {...saved,tombstoned:true}),after:slice(saved),wordedSummary:"Updated an artifact"};
  });
  return {...result,artifactId,artifact:saved};
}
export async function revealDiegeticArtifact(sql:Database,q:WriteRequest & {
  artifactId:string; witnessEntityIds:readonly string[]; concealed?:boolean;
}) {
  const ids=[...new Set(q.witnessEntityIds)];
  if ((!ids.length && q.concealed!==false) || ids.some(id=>!id.trim())) throw new TypeError("Choose witnesses");
  let saved!:Artifact;
  const result=await mutate(sql,q,"artifacts.reveal_artifact",async(tx,c,receiptId)=>{
    const old=await artifactAt(tx,c,q.artifactId);
    if (!old) throw Object.assign(new Error("Unknown artifact"),{code:"not_found"});
    const clock=(await realityAt(tx,c))!.clockEpochMs;
    const witnesses=await tx`insert into rpe_v5.rpe_cast_episode
      (episode_id,world_id,branch_id,reality_id,actor_id,state_seq,literary_turn_seq,undated,world_clock_ms,mode,
       source_receipt_ids,source_artifact_id,summary_md,emotional_charge,sensory_fidelity,retention,place_id)
      select gen_random_uuid(),${c.worldId},${c.branchId},${c.realityId},e.entity_id,${c.seq},${c.literaryTurnSeq},
        ${c.literaryTurnSeq==null},${clock},'witnessed',array[${receiptId}::uuid],${old.artifactId},${old.title},
        0,'vivid','standard',${old.placeId ?? null} from (${effective(tx,c,{kind:"person"})}) e
      where e.entity_id=any(${ids}::text[]) and not e.deleted and e.standing<>'retired' limit ${ids.length}`;
    if (witnesses.count!==ids.length) throw new TypeError("Invalid artifact witness");
    saved=await appendArtifact(tx,c,{...old,visibleToEntityIds:[...new Set([...old.visibleToEntityIds,...ids])],
      concealed:q.concealed ?? old.concealed});
    return {before:slice(old),after:slice(saved),targetEntityIds:ids,wordedSummary:"Revealed an artifact"};
  });
  return {...result,artifactId:q.artifactId,artifact:saved};
}

// API 14.2. Bind the host's own pool on the read plane and the actor's
// transaction on the write plane. Neither connection crosses IPC.
export function artifactOperations(sql:Database) {
  const id=str({minLength:1}),seq=int({minimum:0});
  const key={worldId:id,branchId:id,realityId:opt(id)};
  const view={...key,asOfStateSeq:opt(seq),asOfTurnSeq:opt(seq),povEntityId:opt(id),veilState:oneOf(["open","down"])};
  const edit={...key,actorSeat:id,expectedHeadSeq:seq,literaryTurnSeq:opt(seq),takeId:opt(id),beatIndex:opt(seq)};
  const budget={timeoutMs:30_000,memoryBudgetMiB:32,maxInputBytes:4194304};
  return {
    listDiegeticArtifacts:defineAsyncOp({...budget,name:"artifacts.list_artifacts",plane:"control-main",
      inputSchema:obj({...view,placeId:opt(id),containerEntityId:opt(id),archetype:opt(id),q:opt(str()),cursor:opt(str()),
        limit:opt(int({minimum:1,maximum:200}))}),
      fn:(_,q)=>listDiegeticArtifacts(sql,q)}),
    getDiegeticArtifact:defineAsyncOp({...budget,name:"artifacts.get_artifact",plane:"control-main",
      inputSchema:obj({...view,artifactId:id}),fn:(_,q)=>getDiegeticArtifact(sql,q)}),
    upsertDiegeticArtifact:defineAsyncOp({...budget,name:"artifacts.upsert_artifact",plane:"worker-actor",
      inputSchema:obj({...edit,artifactId:opt(id),archetype:opt(id),title:opt(id),medium:opt(id),placeId:opt(id),
        blueprintId:opt(id),artifactKind:opt(id),containerEntityId:opt(id),senderEntityId:opt(id),
        visibleToEntityIds:opt(arr(id)),concealed:opt(bool()),payload:opt(map(unknown()))}),
      fn:(ctx,q)=>upsertDiegeticArtifact(sql,{...q,signal:ctx.signal})}),
    revealDiegeticArtifact:defineAsyncOp({...budget,name:"artifacts.reveal_artifact",plane:"worker-actor",
      inputSchema:obj({...edit,artifactId:id,witnessEntityIds:arr(id),concealed:opt(bool())}),
      fn:(ctx,q)=>revealDiegeticArtifact(sql,{...q,signal:ctx.signal})}),
  };
}

// One CAS and one receipt for the complete merge, across all reality slices.
export async function redirectArtifacts(tx:TransactionSql,c:Cut,source:string,target:string,track:(v:unknown)=>void) {
  const before:Artifact[]=[],after:Artifact[]=[];
  const replace=(id:string)=>id===source ? target : id;
  for (;;) {
    const last=before.at(-1);
    const rows=await tx`with slices as materialized (${lineage(tx,c)})
      select a.* ${candidates(tx,c)}
        and (a.reality_id,a.artifact_id)>(${last?.realityId ?? ""},${last?.artifactId ?? ""})
        and (a.container_entity_id=${source} or a.sender_entity_id=${source} or a.visible_to_entity_ids ? ${source})
      order by a.reality_id,a.artifact_id limit 100`;
    for (const r of rows) {
      const a=artifact(r);
      before.push(a);
      track(a);
      after.push(await appendArtifact(tx,c,{...a,containerEntityId:a.containerEntityId && replace(a.containerEntityId),
        senderEntityId:a.senderEntityId && replace(a.senderEntityId),visibleToEntityIds:[...new Set(a.visibleToEntityIds.map(replace))]}));
    }
    if (rows.length<100) return {before,after};
  }
}
