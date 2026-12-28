// CORE §§1.3, 2.1, 3.2, 6.2, 8.4 and API §§1.3–4, 3. Read selected takes directly on the read plane.
import type { Sql } from "postgres";
import { bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import { defineAsyncOp, type KernelSupervisor } from "../../supervisor";
import type { TurnWorkflowKind } from "../../kernel/types";
import { listRealitiesForSeat } from "../../kernel/realities";
import { lineage } from "../../minds/tiers/access";
import { stewardWindows, type StewardEdits } from "./steward";
import { projectProse, type SpeakerSpan } from "../prose";
import { storedBeats, problem, promiseSuccessor, turnAt, visibleTurn, type BranchRef, type TurnRef } from "../phase-a/store";

interface WindowAsk extends BranchRef {
  realityId?: string;
  asOfStateSeq?: number;
  beforeTurnSeq?: number;
  afterTurnSeq?: number;
  limit?: number;
  viewerSeatId?: string;
  veilOpen?: boolean;
  /** Only the human Chronicle includes muted halves. Never accepted from a tool. */
  includeExcluded?: boolean;
  /** Bound by the HTTP handler. Internal attribution is removed before serialization. */
  reader?: "owner" | "seat_player";
}
export interface ChronicleItem extends Partial<StewardEdits> {
  attribution?: {seatId?:string;channels?:Record<string,unknown>;raw?:string;table?:boolean};
  excludePlayerInput?:boolean; excludeAiReply?:boolean; sendTimeLeaveOut?:boolean;
  turnSeq: number; createdAt: number; workflow: TurnWorkflowKind; activeTakeId: string; takeCount: number; starred: boolean;
  phaseB1Status: string; phaseB2Status: string; bookmarked: boolean; rulingAnswer: string | null;
  beats: { playerChannel?:"speech"|"action"; playerSeatId?:string; sceneFocalizerActorId?:string; playedBy?:string; beatIndex: number; proseLiteral: string; speakerSpans: SpeakerSpan[]; placeId: string | null;
    artifacts: import("../prose").DiegeticArtifact[]; realityId: string; worldClockMs: number }[];
  takes?: readonly {takeId:string;starred:boolean}[];
  turnPictures: { mediaSha256: string; state: string }[];
}

export async function readChronicleWindow(sql: Sql, ask: WindowAsk) {
  const { worldId, branchId, beforeTurnSeq, afterTurnSeq, limit = 50 } = ask;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw problem("schema_invalid");
  const singleTurnBytes = 2_097_152;
  const order = afterTurnSeq === undefined ? sql`DESC` : sql`ASC`;
  const seat = ask.viewerSeatId ?? "";
  // Internal Company spans have no viewer. HTTP always supplies a veil
  // decision, including for a down-veil owner without a POV seat.
  const company = ask.veilOpen===undefined && ask.viewerSeatId===undefined;
  const open = !!ask.veilOpen && ask.viewerSeatId === undefined;
  const owner=ask.reader==="owner";
  // A historical Host POV is not evidence of authorship by a later seat holder.
  const player=sql`coalesce(c.player_channels->>'authorKind','owner')='seat_player'`;
  const author=sql`CASE WHEN ${player} THEN coalesce(c.player_channels->>'authorSeatId',a.provenance->>'playerSeatId') END`;
  const own=sql`(${owner} OR (${!!seat} AND NOT c.exclude_player_input AND ${author}=${seat}))`;
  const seen = !open && seat ? await listRealitiesForSeat(sql,{ worldId,branchId,viewerSeatId:seat,asOfStateSeq:ask.asOfStateSeq,limit:200 }) : [];
  const visibleIds = seen.map(r => r.realityId);
  if (visibleIds.length && ask.realityId != null && !visibleIds.includes(ask.realityId)) throw problem("not_found",404);
  const realityVisible = !seat ? sql`true` : visibleIds.length
    ? sql`b.reality_id=ANY(${ask.realityId == null ? visibleIds : [ask.realityId]}::text[])`
    : sql`b.reality_id=(SELECT active_reality_id FROM cut JOIN rpe_v5.rpe_branch USING(world_id,branch_id) LIMIT 1)`;
  // Both the durable grant and an actual witness are required. A legacy
  // default-public row with no evidence must never confer access.
  const beatVisible=open || company ? sql`true` : sql`(${realityVisible} AND b.place_id IS NOT NULL AND
    (b.membrane_acl->>'visibility'='public' OR b.membrane_acl->>'visibility'='restricted'
      AND b.membrane_acl->'knownSeatIds' ? ${seat}) AND EXISTS (
      SELECT FROM lineage s JOIN rpe_v5.rpe_cast_sensory_inbox i ON i.world_id=s.wid AND i.branch_id=s.bid
        AND i.state_seq<=s.cap AND i.reality_id=b.reality_id AND i.source_receipt_id=b.receipt_ids[1]
      WHERE i.literary_turn_seq=b.turn_seq AND (b.membrane_acl->>'visibility'='public'
        OR i.actor_id=${seat} AND i.clarity IN ('clear','visual_only')) LIMIT 1))`;
  // Filter before the page limit, latest-turn seek and byte budget. A hidden child
  // take still shadows its ancestor. Sparse prefixes count, and beatless rulings stay.
  // Keep the take check correlated to one indexed turn. Before the first
  // ANALYZE a flattened semi-join can rescan the branch for each candidate.
  const visible = sql`c.world_id=l.wid AND c.branch_id=l.bid AND (SELECT ${visibleTurn(sql)})`;
  const eligible = (open || company) && ask.includeExcluded ? visible : sql`${visible}
    AND NOT EXISTS (
      SELECT 1 FROM (SELECT c.turn_seq,l.hop FROM lineage l JOIN rpe_v5.rpe_chronicle_turn c
        ON ${visibleTurn(sql)}) newer WHERE newer.hop>l.hop AND newer.turn_seq=c.turn_seq)
    ${ask.includeExcluded ? sql`` : sql`AND NOT (c.exclude_player_input AND c.exclude_ai_reply)`}
    ${open || company ? sql`` : sql`AND (c.workflow_kind='ruling' AND ${!!ask.includeExcluded} OR (SELECT coalesce(bool_or(${beatVisible} ${ask.includeExcluded ? sql`` : sql`AND NOT CASE
      WHEN b.part_name LIKE 'player-%' OR b.membrane_acl->>'side'='player' THEN c.exclude_player_input
      ELSE c.exclude_ai_reply END`}),false) FROM (
      ${storedBeats(sql,{ worldId,branchId:sql`c.branch_id` },sql`c.turn_seq`,sql`c.active_take_id`)}
    ) b))`}`;
  // The newest page already contains the last visible turn. For a cursor
  // page, seek it separately using the same nonnegative key range.
  const latest = beforeTurnSeq == null && afterTurnSeq == null
    ? sql`SELECT max(turn_seq) FROM selected`
    : sql`SELECT max(last.turn_seq) FROM lineage l CROSS JOIN LATERAL (
        SELECT c.turn_seq FROM rpe_v5.rpe_chronicle_turn c WHERE ${eligible} AND c.turn_seq > -1
        ORDER BY c.turn_seq DESC LIMIT 1) last`;
  const rows = await sql<{ head: number; latest: number; reality: string; horizon: number; item: ChronicleItem | null; size: number }[]>`
    WITH ${lineage(sql,{worldId,branchId,asOfStateSeq:ask.asOfStateSeq})}, candidates AS (
      SELECT page.*,l.hop,l.cap FROM lineage l CROSS JOIN LATERAL (
        SELECT c.turn_seq,c.branch_id,c.committed_state_seq,c.active_take_id,c.workflow_kind,c.phase_b1_status,c.phase_b2_status,c.bookmarked,
          c.exclude_player_input,c.exclude_ai_reply,c.send_time_leave_out
        FROM rpe_v5.rpe_chronicle_turn c WHERE ${eligible}
          AND c.turn_seq<coalesce(${beforeTurnSeq ?? null}::bigint,9223372036854775807)
          AND c.turn_seq>${afterTurnSeq ?? -1}
        ORDER BY c.turn_seq ${order} LIMIT ${limit + 1}
      ) page
    ), selected AS (
      SELECT DISTINCT ON (turn_seq) * FROM candidates ORDER BY turn_seq ${order},hop DESC LIMIT ${limit + 1}
    ), ${open ? sql`steward as materialized (${stewardWindows(sql,sql`select turn_seq from selected limit ${limit+1}`)}),` : sql``} view AS MATERIALIZED (
      SELECT t.turn_seq,jsonb_build_object('turnSeq',t.turn_seq,'workflow',t.workflow_kind,'activeTakeId',t.active_take_id,
        ${open ? sql`'hasPostTurnStewardEdits',steward.edits>0,'postTurnStewardEditCount',steward.edits,` : sql``}
        'phaseB1Status',t.phase_b1_status,'phaseB2Status',t.phase_b2_status,'bookmarked',t.bookmarked,
        'createdAt',a.created_at,'takeCount',siblings.total,'takes',siblings.takes,
        ${ask.reader ? sql`'attribution',jsonb_strip_nulls(jsonb_build_object(
          'seatId',CASE WHEN ${owner} OR NOT c.exclude_player_input THEN ${author} END,
          'table',jsonb_typeof(a.provenance->'tableSeats')='array',
          'channels',CASE WHEN mine.move IS NOT NULL THEN mine.move->'channels' WHEN ${own} THEN c.player_channels END,
          'raw',CASE WHEN ${own} AND coalesce(nullif(c.player_channels,'null'::jsonb),'{}'::jsonb)='{}'::jsonb
            THEN c.player_input_raw END)),` : sql``}
        'starred',a.starred,'rulingAnswer',case when ${!!ask.includeExcluded} or not t.exclude_ai_reply then a.provenance->>'rulingAnswer' end,
        ${ask.includeExcluded ? sql`'excludePlayerInput',t.exclude_player_input,'excludeAiReply',t.exclude_ai_reply,
          'sendTimeLeaveOut',t.send_time_leave_out,` : sql``}
        'beats',coalesce((SELECT jsonb_agg(jsonb_build_object('beatIndex',b.beat_index,'proseLiteral',b.prose_literal,
          'speakerSpans',b.speaker_spans,'artifacts',b.artifacts_jsonb,'placeId',b.place_id,'worldClockMs',b.world_clock_ms,
          'sceneFocalizerActorId',b.scene_focalizer_actor_id,
          ${ask.reader ? sql`'playerSeatId',CASE WHEN ${player} OR jsonb_typeof(a.provenance->'tableSeats')='array'
            THEN substring(b.part_name from '^player-(?:action|speech)-(.+)$')
            WHEN b.part_name LIKE 'player-%' THEN 'owner' END,` : sql``}
          'playerChannel',CASE WHEN b.part_name LIKE 'player-action%' THEN 'action'
            WHEN b.part_name LIKE 'player-speech%' THEN 'speech' ELSE NULL END,
          'playedBy',(SELECT r.after_slice->>'playedBy' FROM rpe_v5.rpe_kernel_receipt r WHERE r.receipt_id=b.receipt_ids[1]),
          'realityId',b.reality_id) ORDER BY b.beat_index)
          FROM (${storedBeats(sql, { worldId, branchId: sql`t.branch_id` },sql`t.turn_seq`,sql`t.active_take_id`)}) b
          WHERE ${beatVisible} ${ask.includeExcluded ? sql`` : sql`AND NOT CASE
            WHEN b.part_name LIKE 'player-%' OR b.membrane_acl->>'side'='player' THEN t.exclude_player_input
            ELSE t.exclude_ai_reply END`}),'[]'),
        'turnPictures',coalesce((SELECT jsonb_agg(jsonb_build_object('mediaSha256',p.media_sha256,
          'state',p.picture_ledger_state) ORDER BY p.binding_id) FROM (
          SELECT m.binding_id,m.media_sha256,m.picture_ledger_state FROM (
            SELECT DISTINCT ON (m.binding_id) m.* FROM lineage s JOIN rpe_v5.rpe_media_binding m
              ON m.world_id=s.wid AND m.branch_id=s.bid AND m.state_seq<=s.cap
            WHERE m.target_kind='turn_picture' AND m.target_id=t.active_take_id
            ORDER BY m.binding_id,s.hop DESC,m.state_seq DESC
          ) m WHERE NOT m.deleted
            AND (${open} OR (NOT coalesce(m.membrane_visibility->'denySeatIds' ? ${seat},false)
              AND (m.membrane_visibility->'public'='true'::jsonb OR
                (${!!seat} AND m.membrane_visibility->'allowSeatIds' ? ${seat}))))
          ORDER BY m.binding_id LIMIT 200) p),'[]')) AS payload
      FROM selected t JOIN rpe_v5.rpe_chronicle_take a ON a.world_id=${worldId} AND a.branch_id=t.branch_id
        AND a.turn_seq=t.turn_seq AND a.take_id=t.active_take_id
      ${open ? sql`JOIN steward ON steward.turn_seq=t.turn_seq` : sql``}
      ${ask.reader ? sql`JOIN rpe_v5.rpe_chronicle_turn c ON c.world_id=a.world_id AND c.branch_id=t.branch_id
        AND c.turn_seq=t.turn_seq AND c.active_take_id=t.active_take_id
        LEFT JOIN LATERAL (SELECT move FROM jsonb_array_elements(nullif(a.provenance->'tableSeats','null'::jsonb)) move
          WHERE ${!!seat} AND move->>'seatId'=${seat} AND NOT c.exclude_player_input LIMIT 1) mine ON true` : sql``}
      CROSS JOIN LATERAL (
        SELECT max(k.total) AS total,jsonb_agg(jsonb_build_object('takeId',k.take_id,'starred',k.starred)
          ORDER BY k.created_at,k.take_id) AS takes FROM (
          SELECT take_id,starred,created_at,count(*) OVER () AS total FROM rpe_v5.rpe_chronicle_take
          WHERE world_id=${worldId} AND branch_id=t.branch_id AND turn_seq=t.turn_seq
            AND coalesce(nullif(post_turn_state_seq,0),t.committed_state_seq)<=t.cap
          ORDER BY created_at DESC,take_id DESC LIMIT 100
        ) k
      ) siblings
    ), sized AS (
      SELECT *,sum(octet_length(payload::text)+1) OVER (ORDER BY turn_seq ${order}) AS bytes,
        row_number() OVER (ORDER BY turn_seq ${order}) AS rn FROM view
    )
    SELECT cut.at_seq::float8 AS head,active_reality_id AS reality,
      coalesce((${latest}),0)::float8 AS latest,context_horizon_turn_seq::float8 AS horizon,
      CASE WHEN bytes<260000 OR (rn=1 AND bytes<${singleTurnBytes}) THEN payload END AS item, bytes::float8 AS size
    FROM cut JOIN rpe_v5.rpe_branch branch USING(world_id,branch_id)
    LEFT JOIN sized ON true ORDER BY turn_seq ${order} LIMIT ${limit + 1}`;
  if (!rows.length) throw problem("not_found",404);
  const active = rows[0].reality;
  if (seat && !visibleIds.length && ask.realityId != null && ask.realityId !== active) throw problem("not_found",404);
  const realityId = ask.realityId ?? (visibleIds.length && !visibleIds.includes(active) ? visibleIds[0] : active);
  if (rows[0].size >= singleTurnBytes) throw problem("page_too_large",413);
  const items = rows.slice(0, limit).flatMap(r => r.item ? [r.item] : []);
  for (const turn of items) {
    if (!open && !(ask.includeExcluded && turn.workflow === "ruling")) turn.rulingAnswer=null;
    for (const beat of turn.beats)
      Object.assign(beat,projectProse(beat.proseLiteral,beat.speakerSpans,seat,open,beat.artifacts,ask.viewerSeatId));
  }
  const nextCursor = rows.length > items.length && items.length ? String(items.at(-1)!.turnSeq) : null;
  return { items, nextCursor, asOfTurnSeq: rows[0].latest, headSeq: rows[0].head, realityId, contextHorizonTurnSeq: rows[0].horizon };
}

export async function readCallZone(sql:Sql,ref:TurnRef,callId:string,zone:string) {
  if (!/^z?[0-3]$/.test(zone)) throw problem("schema_invalid");
  const key="z"+zone.at(-1);
  const [row]=await sql`WITH ${turnAt(sql,ref)} SELECT k.provenance->'callPayloads'->${callId}::text->${key}::text payload
    FROM chosen c JOIN rpe_v5.rpe_chronicle_take k USING(world_id,branch_id,turn_seq)
    WHERE k.take_id=c.active_take_id LIMIT 1`;
  if (!row?.payload) throw problem("not_found",404);
  return {callId,zone:key,...row.payload};
}

type ForensicCall = {
  callId:string; seatId?:string; seatRole:string; beatIndex:number;
  weightedTokens?:number; cacheHitRatio?:number; cacheBreakCause?:string; modelId?:string; transport?:string;
};
const activeBuckets = ["rememberedSlugs","enteredOrUpdatedSlugs","availableOpenedSlugs"] as const;
const otherBuckets = ["availableUnopenedSlugs","withheldItems"] as const;
type BucketKey = typeof activeBuckets[number] | typeof otherBuckets[number];
type TraceItem = string | {slug:string; reason:string};
type TraceSeat = {
  seatId?:string; seatRole:string; beatIndex:number; zoneTokens:Record<string,number>;
  cacheHitRatio:number; cacheBreakCause?:string|null;
};
type TraceRow = TraceSeat & {
  rememberedSlugs:string[]; enteredOrUpdatedSlugs:string[]; availableOpenedSlugs:string[];
  availableUnopenedSlugs:string[]; withheldItems:TraceItem[]|number;
};
type ReportRow = TraceSeat & Record<BucketKey,TraceItem[]|{count:number}|number> & {
  seatDisplayName:string; rememberedBeliefCount:number; enteredBeliefCount:number; withheldCount:number;
};

export async function readTurnForensics(sql: Sql, ref: TurnRef & { limit?: number; beforeReceiptId?: string; includeReceipts?:boolean }) {
  const {worldId,turnSeq}=ref;
  if (ref.includeReceipts ?? ref.limit!=null) return receiptReport(sql,ref);
  const [take]=await sql`WITH ${turnAt(sql,ref)} SELECT t.branch_id,t.active_take_id,k.prng_seed::text,
    k.provenance->'calls' calls,k.pre_turn_state_seq,k.post_turn_state_seq,t.phase_b1_status,t.phase_b2_status,
    k.provenance->>'realityId' reality_id,coalesce(nullif(k.post_turn_state_seq,0),t.committed_state_seq) label_seq,
    ARRAY(SELECT left(r.worded_summary,160) FROM lineage l JOIN rpe_v5.rpe_kernel_receipt r
      ON r.world_id=l.wid AND r.branch_id=l.bid AND r.state_seq<=l.cap
      WHERE r.literary_turn_seq=t.turn_seq AND r.op_kind NOT IN ('beat','mind.sensory','turn:lived')
      AND r.superseded_by_receipt_id IS NULL ORDER BY r.state_seq DESC,r.receipt_id LIMIT 6) changes
    FROM chosen t JOIN rpe_v5.rpe_chronicle_take k USING(world_id,branch_id,turn_seq)
    WHERE k.take_id=t.active_take_id LIMIT 1`;
  if (!take) throw problem("not_found",404);
  const storedCalls:ForensicCall[]=take.calls ?? [];
  const matrix=await sql<TraceRow[]>`SELECT seat_id AS "seatId",seat_role AS "seatRole",beat_index AS "beatIndex",
    zone_tokens AS "zoneTokens",cache_hit_ratio AS "cacheHitRatio",cache_break_cause AS "cacheBreakCause",
    remembered_slugs AS "rememberedSlugs",entered_or_updated_slugs AS "enteredOrUpdatedSlugs",
    available_opened_slugs AS "availableOpenedSlugs",available_unopened_slugs AS "availableUnopenedSlugs",
    withheld_items AS "withheldItems" FROM rpe_v5.rpe_turn_seat_context_trace
    WHERE world_id=${worldId} AND branch_id=${take.branch_id} AND literary_turn_seq=${turnSeq} AND take_id=${take.active_take_id}
    ORDER BY beat_index,seat_id LIMIT 24`;
  // Pin both label lookups to this take. Later renames and sibling branches
  // must not rewrite an earlier trace. Resolve tombstones before filtering.
  const atTurn={...ref,asOfStateSeq:Number(take.label_seq),realityId:take.reality_id};
  const entityId=(seatId?:string)=>typeof seatId==="string" ? seatId.trim().replace(/^(character|ensemble|understudy):/,"") : "";
  const entityIds=[...new Set([...matrix,...storedCalls].map(row=>entityId(row.seatId)).filter(Boolean))];
  const names=new Map<string,string>();
  if (entityIds.length) {
    const rows=await sql`WITH ${turnAt(sql,atTurn)}
      SELECT entity_id,canonical_name FROM (
        SELECT DISTINCT ON (e.entity_id) e.entity_id,e.canonical_name,e.deleted
        FROM lineage l JOIN rpe_v5.rpe_entity_rev e ON e.world_id=l.wid AND e.branch_id=l.bid AND e.state_seq<=l.cap
        WHERE e.reality_id=(SELECT rid FROM cut) AND e.entity_id=ANY(${entityIds}::text[])
        ORDER BY e.entity_id,l.hop DESC,e.state_seq DESC
      ) latest WHERE NOT deleted LIMIT ${entityIds.length}`;
    for (const row of rows) if (row.canonical_name.trim()) names.set(row.entity_id,row.canonical_name.trim());
  }
  function displaySeat(seatId:string|undefined, seatRole:string) {
    const name=names.get(entityId(seatId));
    if (name) return name;
    const role=seatRole?.trim().toLowerCase().replace(/[-_\s]+/g," ") || "unspecified";
    if (role==="gm") return "GM";
    if (role==="co gm") return "Co-GM";
    return role.replace(/\b[a-z]/g,letter=>letter.toUpperCase());
  }
  const calls:(ForensicCall & {seatDisplayName:string})[]=storedCalls.map(c=>({
    callId:c.callId,seatId:c.seatId,seatRole:c.seatRole,seatDisplayName:displaySeat(c.seatId,c.seatRole),beatIndex:c.beatIndex,
    weightedTokens:Number(c.weightedTokens ?? 0),cacheHitRatio:Number(c.cacheHitRatio ?? 0),
    cacheBreakCause:c.cacheBreakCause,modelId:c.modelId,transport:c.transport}));
  let tokens=0,hits=0;
  for (const c of calls) {tokens+=c.weightedTokens ?? 0;hits+=c.cacheHitRatio ?? 0;}
  const cacheHitRatio=calls.length ? hits/calls.length:0;
  const cause=matrix.find(t=>t.cacheBreakCause)?.cacheBreakCause ?? calls.find(c=>c.cacheBreakCause)?.cacheBreakCause;
  const summary={totalCalls:calls.length,weightedTokens:Math.round(tokens),cacheHitRatio,
    ...(cacheHitRatio<0.8 && {cacheBreakCause:String(cause ?? "Cold prefix").replace(/[\r\n]/g," ").slice(0,160)}),
    keyStateChanges:take.changes};
  const seatContextTrace:ReportRow[]=matrix.map(m=>{
    const rememberedSlugs=m.rememberedSlugs.filter(slug=>!slug.startsWith("belief:"));
    const enteredOrUpdatedSlugs=m.enteredOrUpdatedSlugs.filter(slug=>!slug.startsWith("belief:"));
    return {...m,seatDisplayName:displaySeat(m.seatId,m.seatRole),rememberedSlugs,enteredOrUpdatedSlugs,
      rememberedBeliefCount:m.rememberedSlugs.length-rememberedSlugs.length,
      enteredBeliefCount:m.enteredOrUpdatedSlugs.length-enteredOrUpdatedSlugs.length,
      withheldCount:Array.isArray(m.withheldItems) ? m.withheldItems.length : Number(m.withheldItems)};
  });
  const report={turnSeq,takeId:take.active_take_id,seed:take.prng_seed,preTurnStateSeq:Number(take.pre_turn_state_seq),
    postTurnStateSeq:Number(take.post_turn_state_seq),phaseB1Status:take.phase_b1_status,phaseB2Status:take.phase_b2_status,
    summary,calls,seatContextTrace,slugTitles:{} as Record<string,string>};
  const limit=23*1024;
  const reportBytes=()=>Buffer.byteLength(JSON.stringify(report));
  // Keep active canon searchable when the unopened or withheld lists alone
  // push the initial report over budget. The stored trace stays intact.
  function countBuckets(keys: readonly BucketKey[]) {
    for (const row of seatContextTrace) for (const key of keys) {
      const value=row[key];
      if (Array.isArray(value) && value.length) row[key]={count:value.length};
    }
  }
  if (reportBytes()>=limit) {
    countBuckets(otherBuckets);
    if (reportBytes()>=limit) {
      countBuckets(activeBuckets);
      for (const c of calls) {delete c.modelId; delete c.cacheBreakCause;}
    }
    if (reportBytes()>=limit) {
      for (const row of seatContextTrace) delete row.cacheBreakCause;
      report.calls=calls.map(({callId,seatId,seatRole,seatDisplayName,beatIndex})=>({callId,seatId,seatRole,seatDisplayName,beatIndex}));
    }
    if (reportBytes()>=limit) {
      for (const row of seatContextTrace) delete row.seatId;
      for (const c of report.calls) delete c.seatId;
    }
  }
  function visibleSlugs() {
    const slugs=new Set<string>();
    for (const key of [...activeBuckets,...otherBuckets]) for (const row of seatContextTrace) {
      const items=row[key];
      if (!Array.isArray(items)) continue;
      for (const item of items) {
        const slug=typeof item==="string" ? item : item.slug;
        if (slug && !slug.startsWith("belief:")) slugs.add(slug);
      }
    }
    return [...slugs];
  }
  const slugs=visibleSlugs();
  if (slugs.length) {
    const titles=new Map<string,string>();
    for (let i=0;i<slugs.length;i+=200) {
      const rows=await sql`WITH ${turnAt(sql,atTurn)}
        SELECT slug,title FROM (
          SELECT DISTINCT ON (a.slug) a.slug,a.title,a.deleted
          FROM lineage l JOIN rpe_v5.rpe_wiki_article a ON a.world_id=l.wid AND a.branch_id=l.bid AND a.state_seq<=l.cap
          WHERE a.slug=ANY(${slugs.slice(i,i+200)}::text[])
          ORDER BY a.slug,l.hop DESC,a.state_seq DESC
        ) latest WHERE NOT deleted LIMIT 200`;
      for (const row of rows) if (row.title.trim()) titles.set(row.slug,row.title.trim());
    }
    report.slugTitles=Object.fromEntries(titles);
    if (reportBytes()>=limit) {
      countBuckets(otherBuckets);
      // Spend the remaining bytes on titles still in view, in bucket order.
      // Count the colon and comma for each pair, minus the first comma.
      report.slugTitles=Object.create(null);
      let bytes=reportBytes()-1;
      for (const slug of visibleSlugs()) {
        const title=titles.get(slug);
        if (!title) continue;
        const cost=Buffer.byteLength(JSON.stringify(slug))+Buffer.byteLength(JSON.stringify(title))+2;
        if (bytes+cost>=limit) continue;
        report.slugTitles[slug]=title;
        bytes+=cost;
      }
    }
  }
  if (reportBytes()>=limit) throw problem("page_too_large",413);
  return report;
}
async function receiptReport(sql: Sql, ref: TurnRef & { limit?: number; beforeReceiptId?: string }) {
  const { turnSeq, limit = 100 } = ref;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw problem("schema_invalid");
  const [row] = await sql`WITH ${turnAt(sql,ref)}, report AS (
    SELECT jsonb_build_object('takeId',k.take_id,'seed',k.prng_seed::text,'preTurnStateSeq',k.pre_turn_state_seq,
      'postTurnStateSeq',coalesce(nullif(k.post_turn_state_seq,0),t.committed_state_seq),
       'turnFaults',coalesce(k.provenance->'turnFaults','[]'),'calls',coalesce(k.provenance->'calls','[]'),'outcomes',k.provenance->'outcomes',
      'phaseB1Status',t.phase_b1_status,'phaseB2Status',t.phase_b2_status,
      'receipts',coalesce((SELECT jsonb_agg(page) FROM (
        SELECT receipt_id,state_seq,literary_turn_seq,op_kind,actor_seat,blueprint_id,before_slice,after_slice,
          CASE WHEN op_kind='promise' THEN ${promiseSuccessor(sql,ref)} ELSE superseded_by_receipt_id END AS superseded_by_receipt_id
        FROM lineage l JOIN rpe_v5.rpe_kernel_receipt r ON r.world_id=l.wid AND r.branch_id=l.bid
        WHERE r.literary_turn_seq=${turnSeq} AND r.state_seq<=l.cap
          AND (${ref.beforeReceiptId ?? null}::uuid IS NULL OR receipt_id<${ref.beforeReceiptId ?? null}::uuid)
        ORDER BY receipt_id DESC LIMIT ${limit}) page),'[]'),
      'friction',coalesce((SELECT jsonb_agg(f) FROM (SELECT actor_seat,summary,details_jsonb
        FROM lineage l JOIN rpe_v5.rpe_engine_friction e ON e.world_id=l.wid AND e.branch_id=l.bid
        WHERE e.literary_turn_seq=${turnSeq} AND e.state_seq<=l.cap
        ORDER BY created_at,friction_id LIMIT ${limit}) f),'[]')) AS payload
    FROM chosen t JOIN rpe_v5.rpe_chronicle_take k USING(world_id,branch_id,turn_seq)
    WHERE k.take_id=t.active_take_id LIMIT 1)
    SELECT CASE WHEN octet_length(payload::text)<262144 THEN payload END AS report FROM report LIMIT 1`;
  if (!row) throw problem("not_found",404);
  if (!row.report) throw problem("page_too_large",413);
  return row.report;
}

export async function compareTakes(sql: Sql, ref: TurnRef & { left: string; right: string }) {
  const { left, right } = ref;
  const source = { worldId: ref.worldId, branchId: sql`(SELECT branch_id FROM chosen LIMIT 1)` };
  const [row] = await sql`WITH ${turnAt(sql,ref)},
    l AS (${storedBeats(sql,source,ref.turnSeq,left)}),r AS (${storedBeats(sql,source,ref.turnSeq,right)}),
    delta AS (SELECT beat_index,l.prose_literal AS "left",r.prose_literal AS "right"
      FROM l FULL JOIN r USING(beat_index) WHERE l.prose_literal IS DISTINCT FROM r.prose_literal
      ORDER BY beat_index LIMIT 200)
    SELECT a.provenance->'outcomes' AS "left",b.provenance->'outcomes' AS "right",
      (SELECT coalesce(jsonb_agg(delta),'[]') FROM delta) AS changes
    FROM chosen t JOIN rpe_v5.rpe_chronicle_take a USING(world_id,branch_id,turn_seq)
      JOIN rpe_v5.rpe_chronicle_take b USING(world_id,branch_id,turn_seq)
    WHERE a.take_id=${left} AND b.take_id=${right}
      AND coalesce(nullif(a.post_turn_state_seq,0),t.committed_state_seq)<=t.cap
      AND coalesce(nullif(b.post_turn_state_seq,0),t.committed_state_seq)<=t.cap LIMIT 1`;
  if (!row) throw problem("not_found",404);
  return { proseChanges: row.changes, stateDeltas: { left: row.left, right: row.right } };
}

/** The API owner supplies the authenticated perspective and its existing read pool.
 * No Session worker, actor lease or user-supplied database URL participates. */
export function pipelineReads(sql: Sql,
  budgets: { timeoutMs: number; maxInputBytes: number; memoryBudgetMiB: number }) {
  const seq = int({ minimum: 0 });
  const branch = { worldId: str(), branchId: str() };
  const turn = { ...branch, turnSeq: seq };
  return {
    chronicle: defineAsyncOp({
      ...budgets, name: "pipeline.chronicle", plane: "control-main", inputSchema: obj({
        ...branch, beforeTurnSeq: opt(seq), afterTurnSeq: opt(seq), limit: opt(int({ minimum:1, maximum:100 })),
        viewerSeatId: opt(str()), veilOpen: opt(bool()), realityId: opt(str()), asOfStateSeq: opt(seq),
      }),
      fn: async (_,ask) => readChronicleWindow(sql,ask),
    }),
    forensics: defineAsyncOp({
      ...budgets, name: "pipeline.forensics", plane: "control-main", inputSchema: obj({
        ...turn, beforeReceiptId: opt(str()), limit: opt(int({ minimum:1, maximum:200 })),
      }),
      fn: async (_,ask) => readTurnForensics(sql,ask),
    }),
    compare: defineAsyncOp({
      ...budgets, name: "pipeline.compare", plane: "control-main", inputSchema: obj({ ...turn, left: str(), right: str() }),
      fn: async (_,ask) => compareTakes(sql,ask),
    }),
  };
}

export function registerPipelineReads(supervisor: KernelSupervisor, sql: Sql, budgets: Parameters<typeof pipelineReads>[1]) {
  const ops = pipelineReads(sql,budgets);
  return {
    chronicle: supervisor.registerAsyncOp(ops.chronicle),
    forensics: supervisor.registerAsyncOp(ops.forensics),
    compare: supervisor.registerAsyncOp(ops.compare),
  };
}
