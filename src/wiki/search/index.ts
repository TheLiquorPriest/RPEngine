// CORE §8.1, API ch. 6. Index committed literals, rank only eligible rows, then fuse independent lists.
import type { TransactionSql } from "postgres";
import { readCut } from "../../kernel/cow/read";
import { safeNames } from "../compiler/articles";
import { claimWords, fenceRows, retconAnnotation } from "../compiler/fences";
import { ensureHalfvecPartitionTable } from "../../kernel/ddl";
import type { OntologicalLayer } from "../../kernel/types";
import { visibleTier, seatKeys, stripInteriority, atomic, allowed, invalid, lineage, pageSize, viewer, VeilLockedError, type Db, type MembraneAcl, type WikiScope } from "./scope";
import { partition, type Embedding } from "./embed";
export { createPiEmbeddingDriver, type Embedding } from "./embed";

export interface SearchChunk {
  chunkId?: string;
  worldId: string;
  branchId: string;
  realityId: string;
  stateSeq: number;
  literaryTurnSeq?: number | null;
  worldClockMs: number;
  layer: OntologicalLayer;
  sourceKind: "prose" | "dialogue" | "beat" | "receipt" | "wiki" | "blueprint" | "memory" | "episode" | "interiority";
  sourceId: string;
  side?:"player"|"reply";
  placeId?: string;
  speakerId?: string;
  entityIds?: readonly string[];
  blueprintId?: string;
  membraneAcl: MembraneAcl;
  titleOrHandle?: string;
  publicTitle?: string;
  bodyText: string;
  embedding?: Embedding;
}

export interface SearchVector {
  worldId:string; branchId:string; stateSeq:number; chunkId:string; embedding:Embedding;
}

export async function upsertSearchVectors(sql:Db,input:readonly SearchVector[]) {
  if (!input.length) return 0;
  const groups=new Map<string,SearchVector[]>();
  for (const row of input) {
    const key=JSON.stringify([row.worldId,row.branchId,partition(row.embedding)]);
    const batch=groups.get(key) ?? [];
    batch.push(row);
    groups.set(key,batch);
  }
  return atomic(sql,async tx=>{
    let inserted=0;
    for (const key of [...groups.keys()].sort()) {
      const rows=groups.get(key)!;
      const {worldId,branchId,embedding}=rows[0];
      await tx`select pg_advisory_xact_lock(hashtext(${worldId+":"+branchId}))`;
      const [branch]=await tx`select head_seq from rpe_v5.rpe_branch where world_id=${worldId}
        and branch_id=${branchId} and disposition in ('live','rehearsal') limit 1`;
      if (!branch) continue;
      const batch=rows.filter(r=>r.stateSeq<=Number(branch.head_seq)).map(r=>({
        id:r.chunkId,seq:r.stateSeq,emb:JSON.stringify(r.embedding.values),
      }));
      if (!batch.length) continue;
      const table=await ensureHalfvecPartitionTable(tx,embedding.modelSlug,embedding.values.length);
      if (!table) continue;
      const result=await tx`insert into ${tx.identifier("rpe_v5",table)}(chunk_id,emb)
        select c.chunk_id,d.emb::halfvec from jsonb_to_recordset(${JSON.stringify(batch)}::text::jsonb) d(id uuid,seq bigint,emb text)
        join rpe_v5.rpe_search_chunk c on c.chunk_id=d.id and c.state_seq=d.seq
        where c.world_id=${worldId} and c.branch_id=${branchId} and c.state_seq<=${branch.head_seq}
        on conflict(chunk_id) do update set emb=excluded.emb`;
      inserted+=result.count;
    }
    return inserted;
  });
}
export function upsertSearchVector(sql:Db,input:SearchVector) {
  return upsertSearchVectors(sql,[input]);
}

export async function writeChunks(tx: TransactionSql, chunks: readonly SearchChunk[]) {
  const vectors:SearchVector[]=[];
  const rows = chunks.map(c => {
    const chunkId=c.chunkId ?? crypto.randomUUID();
    const {embedding,...fields}=c;
    const bodyText=c.sourceKind==="interiority" ? c.bodyText : stripInteriority(c.bodyText);
    if (embedding && bodyText===c.bodyText) vectors.push({worldId:c.worldId,branchId:c.branchId,stateSeq:c.stateSeq,chunkId,embedding});
    return {...fields,chunkId,bodyText,membraneAcl:c.side ? {...c.membraneAcl,side:c.side} : c.membraneAcl,titleOrHandle:c.publicTitle ?? c.titleOrHandle,
      sourceKind:c.sourceKind==="memory" ? "episode" : c.sourceKind};
  });
  const data = JSON.stringify(rows);
  if (Buffer.byteLength(data) > 4 * 1024 * 1024) invalid("Index batch is too large.");
  // A replacement also invalidates embeddings in other model partitions via ON DELETE CASCADE.
  if (chunks.some(c => c.chunkId)) {
    await tx`delete from rpe_v5.rpe_search_chunk c using jsonb_array_elements(${data}::text::jsonb) d
      where c.chunk_id=(d->>'chunkId')::uuid and c.world_id=d->>'worldId'
        and c.branch_id=d->>'branchId' and c.reality_id=d->>'realityId'`;
  }
  await tx`insert into rpe_v5.rpe_search_chunk (chunk_id,world_id,branch_id,reality_id,state_seq,literary_turn_seq,
      world_clock_ms,layer,source_kind,source_id,place_id,speaker_id,entity_ids,blueprint_id,
      membrane_acl,title_or_handle,body_text)
    select (d->>'chunkId')::uuid,d->>'worldId',d->>'branchId',d->>'realityId',(d->>'stateSeq')::bigint,(d->>'literaryTurnSeq')::bigint,
      (d->>'worldClockMs')::float8,(d->>'layer')::smallint,d->>'sourceKind',d->>'sourceId',
      d->>'placeId',d->>'speakerId',array(select jsonb_array_elements_text(d->'entityIds')),
      d->>'blueprintId',d->'membraneAcl',coalesce(d->>'titleOrHandle',''),d->>'bodyText'
    from jsonb_array_elements(${data}::text::jsonb) d limit ${rows.length}`;
  await upsertSearchVectors(tx,vectors);
  return rows.map(r => r.chunkId);
}

export async function indexSearchChunksBatch(sql: Db, chunks: readonly SearchChunk[]) {
  return atomic(sql, async tx => {
    const ids: string[] = [];
    let batch: SearchChunk[] = [], bytes = 0;
    for (const c of chunks) {
      const size = Buffer.byteLength(JSON.stringify(c)) + 72;
      if (size > 4 * 1024 * 1024) invalid("Chunk is too large.");
      if (bytes + size > 4 * 1024 * 1024) {
        ids.push(...await writeChunks(tx, batch));
        batch = [];
        bytes = 0;
      }
      batch.push(c);
      bytes += size;
    }
    if (batch.length) ids.push(...await writeChunks(tx, batch));
    return ids;
  });
}
export async function indexSearchChunk(sql: Db, chunk: SearchChunk) {
  return (await indexSearchChunksBatch(sql, [chunk]))[0];
}

export interface SearchAsk {
  query: string;
  layers?: readonly OntologicalLayer[];
  fromTurnSeq?: number;
  toTurnSeq?: number;
  asOfTurnSeq?: number;
  asOfStateSeq?: number;
  fromClockMs?: number;
  toClockMs?: number;
  placeSubtreeId?: string;
  speakerIds?: readonly string[];
  entityIds?: readonly string[];
  blueprintId?: string;
  branchScope?: "current" | "all";
  queryEmbedding?: Embedding;
  limit?: number;
  cursor?: string;
  lens?: "omniscient" | "spoiler_safe" | "character";
  characterSeatId?: string;
}
export interface SearchHit {
  chunkId: string;
  sourceKind: SearchChunk["sourceKind"];
  sourceId: string;
  titleOrHandle: string;
  bodyText: string;
  branchId: string;
  layer: OntologicalLayer;
  turnSeq: number | null;
  stateSeq: number;
  literaryTurnSeq: number | null;
  citationId: string;
  retconAnnotations?: string[];
  worldClockMs: number;
  score: number;
  ranks: Record<string, number>;
  receiptIds: string[];
  witnessIds: string[];
  receiptDiffs?: { receiptId: string; opKind: string; before: unknown; after: unknown }[];
}

function places(sql: Db, s: WikiScope, q: SearchAsk) {
  return sql`, current_places as (
    select distinct on (r.entity_id) r.entity_id,r.state_json,r.deleted,r.physical_parent
    from lineage l join rpe_v5.rpe_entity_rev r on r.branch_id=l.branch_id and r.state_seq<=l.cap
    where r.world_id=${s.worldId} and r.reality_id=${s.realityId} and r.kind='place'
    order by r.entity_id,l.hop desc,r.state_seq desc
  ), edges as (
    select entity_id,jsonb_array_elements_text(state_json#>'{place,parentPlaceIds}') parent from current_places where not deleted
    union select entity_id,coalesce(physical_parent->>'parentEntityId',physical_parent->>'hostEntityId',
      physical_parent->>'surfaceEntityId',physical_parent#>>'{pose,placeId}') from current_places where not deleted
  ), subtree(id) as (
    select ${q.placeSubtreeId!}::text union select e.entity_id from subtree t join edges e on e.parent=t.id
  )`;
}

// HNSW supplies candidates only. The bounded join removes hidden neighbors before assigning
// any rank. A zero LIMIT skips the fallback scan entirely on a full authorized page.
function dense(sql: Db, table: string, e: Embedding, k: number) {
  const query = JSON.stringify(e.values);
  return sql`ann as materialized (
      select v.chunk_id,v.emb <=> ${query}::halfvec distance from rpe_v5.${sql(table)} v
      -- Keep the HNSW walk on the outside. Check each neighbor by its
      -- unique chunk key before it can count toward the authorized limit.
      cross join lateral (select 1 from eligible e where e.chunk_id=v.chunk_id limit 1) visible
      -- Reuse the projected distance so generic plans see the same sort key.
      order by distance limit ${k * 4}
    ), candidates as materialized (
      select a.chunk_id,a.distance from ann a
      order by a.distance,a.chunk_id limit ${k}
    ), exact as materialized (
      select c.chunk_id,v.emb <=> ${query}::halfvec distance from eligible c cross join lateral (
        select emb from rpe_v5.${sql(table)} d where d.chunk_id=c.chunk_id limit 1
      ) v
      where c.chunk_id not in (select chunk_id from candidates)
      order by distance,c.chunk_id limit (select case when count(*)=${k} then 0 else ${k}::int end from candidates)
    ), nearest as (
      select * from candidates union all select * from exact
      order by distance,chunk_id limit ${k}
    ), semantic as (select chunk_id,row_number() over(order by distance,chunk_id) pos from nearest order by pos limit ${k}),`;
}

// Keeper keys interiority by take:beat:span and receipt projections by UUID.
// Older indexes can lack a side tag, including after a take inherited a prefix.
export function playerChunk(sql:Db) {
  return sql`(c.membrane_acl->>'side'='player' or exists (
    select from rpe_v5.rpe_chronicle_beat b where b.world_id=c.world_id and b.branch_id=c.branch_id
      and b.turn_seq=c.literary_turn_seq and (b.part_name like 'player-%' or b.membrane_acl->>'side'='player')
      and (c.source_id=b.take_id||':'||b.beat_index or starts_with(c.source_id,b.take_id||':'||b.beat_index||':')
        or c.chunk_id=any(b.receipt_ids))))`;
}

export async function hybridSearch(sql: Db, s: WikiScope, q: SearchAsk) {
  const v = viewer(s, q.lens, q.characterSeatId);
  if (q.layers?.includes(4) && !v.omniscient) {
    viewer(s, "omniscient");
    throw new VeilLockedError();
  }
  // The candidate pool and ranks must not change when the caller resizes a page.
  const limit = pageSize(q.limit, 50), k = 200;
  const cursor = q.cursor?.match(/^(\d+(?:\.\d+)?(?:e[-+]?\d+)?)\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/);
  if (q.cursor != null && (!cursor || !Number.isFinite(Number(cursor[1])))) invalid("Invalid search cursor.");
  const term = q.query.trim(), all = q.branchScope === "all";
  const seats=seatKeys(v.seat);
  const seq=q.asOfStateSeq ?? (q.asOfTurnSeq==null ? undefined :
    (await readCut(sql,{...s,asOfTurnSeq:q.asOfTurnSeq})).seq);
  const e = q.queryEmbedding;
  const table = e && partition(e);
  const fences = (db:Db) => db`select f.*,${claimWords(db,db`f.retcon_fence->>'supersededClaim'`)} words
    from (${fenceRows(db,s,all)}) f`;
  const matching = (db:Db) => db`(tsv_en @@ plainto_tsquery('english',${term})
    or tsv_simple @@ plainto_tsquery('simple',${term}) or title_or_handle %> ${term})`;
  const search = (sql: Db, vector: boolean) => sql<SearchHit[]>`with recursive ${lineage(sql, s, v, seq, all)}
    ${q.placeSubtreeId ? places(sql, s, q) : sql``},
    ${v.omniscient && !all ? sql`active_fences as materialized (${fences(sql)}),` : sql``}
    ${v.omniscient ? sql`` : sql`twin_access as materialized (
      -- Apply the combined grants once per digest. A hidden-only rule is
      -- neutral for other seats, while an empty rule blocks everyone.
      select norm_sha256,case
        when hidden_from_seat_ids && ${seats}::text[] then 'hidden'
        when known_seat_ids && ${seats}::text[] then 'known'
        when cardinality(known_seat_ids)>0 or cardinality(hidden_from_seat_ids)=0 then 'hidden'
      end as access from twins
    ),`}
    scoped as not materialized (
      select c.* from lineage l join rpe_v5.rpe_search_chunk c
        on c.branch_id=l.branch_id and c.state_seq<=l.cap
      where c.world_id=${s.worldId} and c.reality_id=${s.realityId}
        and (${allowed(sql,sql`c.membrane_acl`,v)} ${v.omniscient ? sql`` : sql`or
          (c.source_kind='wiki' and c.membrane_acl ? 'twinHash' and
           c.membrane_acl->>'twinHash' in (select norm_sha256 from twin_access where access='known'))`})
        and (c.literary_turn_seq is null or c.source_kind not in ('prose','dialogue','beat','interiority','receipt')
          or c.literary_turn_seq>=${s.currentTurnSeq ?? null}::bigint or not exists (
          select from (
            select t.exclude_player_input,t.exclude_ai_reply from lineage y
              join rpe_v5.rpe_chronicle_turn t on t.world_id=c.world_id and t.branch_id=y.branch_id
                and t.turn_seq=c.literary_turn_seq and t.committed_state_seq<=y.cap
            where (not ${all} or y.branch_id=c.branch_id) order by y.hop desc limit 1
          ) flags where (flags.exclude_player_input or flags.exclude_ai_reply) and case
            when ${playerChunk(sql)} then flags.exclude_player_input
            when c.source_kind in ('prose','dialogue','beat','interiority') then flags.exclude_ai_reply
            when c.source_kind='receipt' then flags.exclude_ai_reply and exists (
              select from rpe_v5.rpe_kernel_receipt k where k.receipt_id=c.chunk_id and k.op_kind in ('beat','v4.beat'))
            else false end))
        and (c.source_kind<>'interiority' or c.membrane_acl->'knownSeatIds' ?| ${seats}::text[])
        and c.layer=any(${[...(q.layers ?? (v.omniscient ? [1, 2, 3, 4] : [1, 2, 3]))]}::smallint[])
        ${v.omniscient ? sql`` : sql`and (c.layer<>3 or c.membrane_acl->'knownSeatIds' ?| ${seats}::text[])`}
        ${q.fromTurnSeq == null ? sql`` : sql`and c.literary_turn_seq>=${q.fromTurnSeq}`}
        ${q.toTurnSeq == null ? sql`` : sql`and c.literary_turn_seq<=${q.toTurnSeq}`}
        ${q.fromClockMs == null ? sql`` : sql`and c.world_clock_ms>=${q.fromClockMs}`}
        ${q.toClockMs == null ? sql`` : sql`and c.world_clock_ms<=${q.toClockMs}`}
        ${q.speakerIds ? sql`and c.speaker_id=any(${[...q.speakerIds]}::text[])` : sql``}
        ${q.entityIds ? sql`and c.entity_ids && ${[...q.entityIds]}::text[]` : sql``}
        ${q.blueprintId ? sql`and c.blueprint_id=${q.blueprintId}` : sql``}
        ${q.placeSubtreeId ? sql`and c.place_id in (select id from subtree)` : sql``}
        and (c.source_kind<>'receipt' or not exists (
          select 1 from rpe_v5.rpe_kernel_receipt r where r.receipt_id=c.chunk_id and r.superseded_by_receipt_id is not null))
        ${v.omniscient ? sql`` : sql`and case
          when not (c.membrane_acl ? 'digests') then true
          when jsonb_typeof(c.membrane_acl->'digests')='array' then not exists (
            select from jsonb_array_elements_text(c.membrane_acl->'digests') d(hash)
            where d.hash in (select norm_sha256 from twin_access where access='hidden'))
          else false end`}
    ), pool as ${term && !vector ? sql`materialized` : sql`not materialized`} (
      select chunk_id,branch_id,state_seq,world_clock_ms,source_kind,source_id,title_or_handle,tsv_en,tsv_simple
      from scoped ${term && !vector ? sql`where ${matching(sql)}` : sql``}
    ), article_heads as materialized (
      -- Resolve each matching slug once at the cut. A tombstone must win
      -- before any public-title or audience check on the selected revision.
      select distinct on (a.slug${all ? sql`,a.branch_id` : sql``}) a.slug,a.branch_id,a.state_seq,a.deleted,
        a.epistemic_tier,a.needs_public_review,a.tier2_subfacet
        ${v.omniscient ? sql`` : sql`,a.public_slug,a.public_title,a.title,a.native_activation`}
      from lineage x join rpe_v5.rpe_wiki_article a on a.branch_id=x.branch_id and a.state_seq<=x.cap
      where a.world_id=${s.worldId} ${term && !vector ? sql`and a.slug in (
        select source_id from pool where source_kind='wiki')` : sql``}
      order by a.slug${all ? sql`,a.branch_id` : sql``},x.hop desc,a.state_seq desc
    ), articles as materialized (
      select * from article_heads w where not w.deleted and ${visibleTier(sql,v)}
        ${v.omniscient ? sql`` : sql`and w.epistemic_tier in ('objective_truth','shared_belief') and not w.needs_public_review
        and w.native_activation->'audienceLayers' ? 'public_cast'
        and ((not exists(select from twins) and not exists(select from active_locks)) or
          ${safeNames(sql,sql`array[coalesce(w.public_slug,w.slug),coalesce(w.public_title,w.title)]`)})`}
    ), eligible as not materialized (
      -- Hash the winning article keys once. A generic prepared plan can
      -- otherwise rescan every article even for ordinary prose hits.
      select c.* from pool c where c.source_kind<>'wiki' or
        ${v.omniscient ? sql`(source_id,branch_id,state_seq) in (select slug,branch_id,state_seq from articles)`
          : sql`(source_id,branch_id,state_seq,title_or_handle) in (
            select slug,branch_id,state_seq,coalesce(public_title,title) from articles)
          or ((source_id,branch_id,state_seq) in (
            select slug,branch_id,state_seq from articles where public_title is null)
            and ((not exists(select from twins) and not exists(select from active_locks)) or
              ${safeNames(sql,sql`array[c.title_or_handle]`)}))`}
    ), best as (
      select chunk_id,ts_rank_cd(tsv_en,(select plainto_tsquery('english',${term}))) +
         ts_rank_cd(tsv_simple,(select plainto_tsquery('simple',${term}))) +
         word_similarity(${term},title_or_handle) as relevance
      from eligible where ${!term ? sql`false` : vector ? matching(sql) : sql`true`}
      order by relevance desc,chunk_id limit ${k}
    ), lexical as (
      select chunk_id,row_number() over(order by relevance desc,chunk_id) pos from best
    ), ${vector ? dense(sql, table!, e!, k) : sql``}
    seeds as (
      select chunk_id from lexical ${vector ? sql`union select chunk_id from semantic` : sql``}
    ), recent as (
      -- Seeds already passed the full membrane in this snapshot. Only an
      -- unfiltered timeline needs to rank coordinates across eligible rows.
      select chunk_id,state_seq,world_clock_ms
      from ${term || vector ? sql`seeds join rpe_v5.rpe_search_chunk using(chunk_id)` : sql`eligible`}
      order by state_seq desc,world_clock_ms desc,chunk_id limit ${k}
    ), coordinates as (
      select chunk_id,row_number() over(order by state_seq desc,world_clock_ms desc,chunk_id) pos from recent
    ), links as materialized (
      select c.chunk_id,r.receipt_id,i.actor_id from coordinates m join rpe_v5.rpe_search_chunk c using(chunk_id)
      join rpe_v5.rpe_kernel_receipt r on r.world_id=c.world_id and r.branch_id=c.branch_id
        and r.reality_id=c.reality_id and r.state_seq=c.state_seq and r.superseded_by_receipt_id is null
        and (r.target_entity_ids && c.entity_ids or r.receipt_id::text=c.source_id)
        and r.op_kind not like 'wiki.%'
        and (r.op_kind not in ('beat','v4.beat') or exists (
          select from scoped projection where projection.chunk_id=r.receipt_id))
      left join rpe_v5.rpe_cast_sensory_inbox i on i.source_receipt_id=r.receipt_id and i.branch_id=r.branch_id
        and i.reality_id=r.reality_id and i.world_id=r.world_id and i.state_seq<= (select cap from lineage where branch_id=r.branch_id) and (${v.omniscient} or i.actor_id=any(${seats}::text[]))
      ${v.omniscient ? sql`` : sql`left join rpe_v5.rpe_search_chunk projection on projection.chunk_id=r.receipt_id
      where i.actor_id=any(${seats}::text[])
        and (projection.chunk_id is null or (projection.layer in (1,2)
          and ${allowed(sql, sql`projection.membrane_acl`, v)}))
        and (not (r.after_slice ? 'membraneAcl') or ${allowed(sql, sql`(r.after_slice->'membraneAcl')`, v)})`}
    ), expanded as (
      select * from links
      union
      select c.chunk_id,l.receipt_id,l.actor_id from links l
      join scoped c on c.chunk_id=l.receipt_id and c.source_kind='receipt'
    ), graph as (
      select chunk_id,row_number() over(order by count(*) desc,chunk_id) pos,
        array_agg(distinct receipt_id::text) receipts,
        array_remove(array_agg(distinct actor_id),null) witnesses from expanded group by chunk_id
    ), votes as (
      select chunk_id,pos,'lexical_trgm' mode from lexical
      ${vector ? sql`union all select chunk_id,pos,'semantic' from semantic` : sql``}
      union all select chunk_id,pos,'coordinates' from coordinates
      union all select chunk_id,pos,'causal_graph' from graph
    ), fused as (
      select chunk_id,sum(1.0::float8/(60+pos) order by mode) score,jsonb_object_agg(mode,pos) ranks
      from votes group by chunk_id
    ), page as materialized (
      select * from fused f
      ${cursor ? sql`where f.score<${Number(cursor[1])}::float8 or
        (f.score=${Number(cursor[1])}::float8 and f.chunk_id>${cursor[2]}::uuid)` : sql``}
      order by f.score desc,chunk_id limit ${limit + 1}
    )
    select c.chunk_id as "chunkId",c.source_kind as "sourceKind",${v.omniscient ? sql`c.source_id` : sql`coalesce(a.public_slug,c.source_id)`} as "sourceId",
      c.chunk_id as "citationId",c.state_seq::float8 as "stateSeq",c.literary_turn_seq::float8 as "literaryTurnSeq",
      left(c.title_or_handle,128) as "titleOrHandle",left(c.body_text,640) as "bodyText",
      c.branch_id as "branchId",c.layer,c.literary_turn_seq::float8 as "turnSeq",c.world_clock_ms as "worldClockMs",
      ${v.omniscient ? sql`array(select json_build_object('receiptId',r.receipt_id,'opKind',r.op_kind,
          'before',r.before_slice,'after',r.after_slice) from rpe_v5.rpe_kernel_receipt r
        where r.receipt_id=any(g.receipts[1:2]::uuid[])
          and octet_length(r.before_slice::text)+octet_length(r.after_slice::text)<=512
        order by r.receipt_id limit 2) as "receiptDiffs",` : sql``}
      ${v.omniscient ? sql`array(with body as materialized (select ${claimWords(sql,sql`c.body_text`)} words)
        select retcon_fence from ${all ? sql`(${fences(sql)})` : sql`active_fences`} f
        where ((c.literary_turn_seq is not null and c.literary_turn_seq<(f.retcon_fence->>'effectiveTurnSeq')::bigint)
          or (c.literary_turn_seq is null and c.state_seq<=f.fence_state_seq))
        and ((f.retcon_fence->'entityRefs') ?| c.entity_ids or strpos((select words from body),f.words)>0)
        order by f.slug) as "fences",` : sql``}
      f.score,f.ranks,coalesce(g.receipts[1:16],'{}') as "receiptIds",coalesce(g.witnesses[1:16],'{}') as "witnessIds"
    from page f join rpe_v5.rpe_search_chunk c using(chunk_id) left join graph g using(chunk_id)
    ${v.omniscient ? sql`` : sql`left join articles a on c.source_kind='wiki'
      and a.branch_id=c.branch_id and a.slug=c.source_id and a.state_seq=c.state_seq`}
    order by f.score desc,c.chunk_id limit ${limit + 1}`;
  // A read never installs pgvector or creates a partition. Allow the index to continue
  // beyond its default 40 neighbors, without changing another request's session settings.
  const { items, vector } = table ? await atomic(sql, async tx => {
    const [probe] = await tx`select to_regclass(${'rpe_v5."' + table + '"'}) is not null
      and to_regtype('halfvec') is not null as ready, current_setting('hnsw.iterative_scan',true) as prior`;
    if (probe.ready) await tx`set local hnsw.iterative_scan = 'strict_order'`;
    const items = await search(tx, probe.ready);
    if (probe.ready && "savepoint" in sql) await tx`select set_config('hnsw.iterative_scan',${probe.prior},true)`;
    return { items, vector: !!probe.ready };
  }) : { items: await search(sql, false), vector: false };
  const modalitiesUsed = ["lexical_trgm", ...(vector ? ["semantic"] : []), "coordinates", "causal_graph"];
  const last = items[limit - 1];
  const nextCursor = items.length > limit ? last.score + "/" + last.chunkId : null;
  const hits=items.slice(0,limit).map(item=>{
    const { fences,...hit }=item as SearchHit & {fences?:import("../../kernel/types").RetconFence[]};
    if (!fences?.length) return hit;
    const retconAnnotations=fences.map(retconAnnotation);
    return {...hit,retconAnnotations,bodyText:[...retconAnnotations,hit.bodyText].join("\n")};
  });
  return {items:hits,modalitiesUsed,nextCursor,membraneExcludedSlugs:v.omniscient ? [] : null};
}
