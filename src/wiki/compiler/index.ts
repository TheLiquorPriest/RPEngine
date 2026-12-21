// CORE §§3.1, 8.2 and UX §7.4. Read the selected editorial revision and the entity's
// projected receipt timeline independently, so settlement never edits an author's text.
import { blueprintRows } from "../../kernel/cow/projections";
import { readCut } from "../../kernel/cow/read";
import { kernelValidators, type ProtectedUnknownLock } from "../../kernel/types";
import {
  allowed, atomic, invalid, lineage, missing, requireOwner, viewer,
  type Db, type MembraneAcl, type Viewer, type WikiScope
} from "../search/scope";
import { indexSearchChunksBatch } from "../search";
import { revisions, visibleDoc, visibleText } from "./articles";
import { linksOf, literal, renderer, type MacroEvaluator, type WikiLink } from "./markup";

export { upsertWikiArticle, deleteWikiArticle, manualRule, type Article } from "./articles";
export type { WikiLink, MacroEvaluator } from "./markup";

export interface CompileAsk {
  slugOrHandle: string;
  lens?: "omniscient" | "spoiler_safe" | "character";
  characterSeatId?: string;
  asOfTurnSeq?: number;
  compareTurnSeq?: number;
  macroEvaluator?: MacroEvaluator;
}

async function read(sql: Db, s: WikiScope, v: Viewer, ask: CompileAsk, seq?: number) {
  const key = ask.slugOrHandle, cut = await readCut(sql,{...s,asOfTurnSeq:seq});
  const [row] = await sql`with ${lineage(sql, s, v, seq)},
    candidates as (${revisions(sql, s, sql`(a.slug=${key} or a.human_handle=${key} or a.turn_seq>l.cap
      or exists (select 1 from lineage y join rpe_v5.rpe_wiki_article w on w.branch_id=y.branch_id
        where w.world_id=a.world_id and w.slug=a.slug and w.human_handle=${key}))`)}),
    target as materialized (
      select slug,doc->>'title' title,doc->>'entityId' entity_id,doc->>'humanHandle' handle,
        ${v.omniscient ? sql`doc->'activationRule' rule,doc->>'markdownTemplate' template,doc->>'collectionId' collection,branch_id,` : sql``}
        ${visibleText(sql, v)} body,turn_seq
      from candidates where (slug=${key} or doc->>'humanHandle'=${key}) and ${visibleDoc(sql, v)}
      order by (slug=${key}) desc,hop desc,slug limit 1
    ), refs as (
      select b.from_slug slug from lineage l join rpe_v5.rpe_wiki_backlink b on b.branch_id=l.branch_id
      join target t on b.to_slug in (t.slug,t.title,t.handle) where b.world_id=${s.worldId}
      union
      select a.slug from lineage l join rpe_v5.rpe_wiki_article a on a.branch_id=l.branch_id
        where a.world_id=${s.worldId} and a.turn_seq>l.cap
    ), linked as (${revisions(sql, s, sql`a.slug in (select slug from refs)`)}),
    mentions as (
      select slug,doc->>'title' title,${visibleText(sql, v)} body from linked
      where ${visibleDoc(sql, v)}
    ), timeline as (
      select c.turn_seq::float8 as "turnSeq",c.source_id as "receiptId",left(c.body_text,512) summary,
        c.world_clock_ms as "worldClockMs",c.entity_ids as "entityIds"
      from lineage l join rpe_v5.rpe_search_chunk c on c.branch_id=l.branch_id and c.turn_seq<=l.cap
      join target t on c.entity_ids @> array[t.entity_id]
      where c.world_id=${s.worldId} and c.reality_id=${s.realityId} and c.source_kind='receipt'
        and c.layer=2 and ${allowed(sql, sql`c.membrane_acl`, v)}
        and exists(select 1 from rpe_v5.rpe_kernel_receipt k where k.receipt_id=c.chunk_id
          and k.superseded_by_receipt_id is null)
      order by c.turn_seq desc,c.chunk_id limit 50
    ), component_versions as (
      select blueprint_id,component_id,data_jsonb,semver,c.turn_seq,ord as hop
      from (${blueprintRows(sql,cut,"component")}) c
      join target t on t.entity_id=c.entity_id
      where c.world_id=${s.worldId} and c.reality_id=${s.realityId}
      union all
      select item->>'blueprint_id',item->>'component_id',item->'data_jsonb',item->>'semver',
        (item->>'turn_seq')::bigint,hop
      from lineage l join rpe_v5.rpe_kernel_receipt p on p.branch_id=l.branch_id and p.turn_seq<=l.cap
      join target t on p.target_entity_ids @> array[t.entity_id]
      cross join lateral jsonb_array_elements(p.after_slice->'components') item
      where p.world_id=${s.worldId} and p.reality_id=${s.realityId} and p.op_kind='wiki.projection'
        and p.superseded_by_receipt_id is null
    ), components as (
      select distinct on (blueprint_id,component_id) * from component_versions
      order by blueprint_id,component_id,hop desc,turn_seq desc
    ), locks as (
      select u.lock_id,u.subject,
        case when u.released_at_turn_seq>coalesce(l.cap,(select cut from branches)) then 'locked' else u.status end status
      from rpe_v5.rpe_protected_unknown u left join lineage l on l.branch_id=u.branch_id
      join target t on (u.subject in (t.slug,t.title,t.entity_id) or u.scope_tags && array[t.slug,t.entity_id])
      where u.world_id=${s.worldId} and (u.branch_id is null or l.branch_id is not null)
        and not exists (
          select 1 from rpe_v5.rpe_kernel_receipt k where k.world_id=u.world_id and k.branch_id=u.branch_id
            and k.op_kind='wiki.lock' and k.after_slice->>'lockId'=u.lock_id
            and k.after_slice->>'status'='locked' and k.turn_seq>l.cap
        )
      order by u.lock_id limit 50
    ), relations as (
      select distinct on (relation_id) relation_id,type,from_entity_id,to_entity_id,visibility,deleted
      from lineage l join rpe_v5.rpe_entity_relation r on r.branch_id=l.branch_id and r.turn_seq<=l.cap
      join target t on t.entity_id in (r.from_entity_id,r.to_entity_id)
      where r.world_id=${s.worldId} and r.reality_id=${s.realityId}
      order by relation_id,hop desc,r.turn_seq desc
    )
    select t.*,(select cut::float8 from branches) cut,
      array(select json_build_object('slug',m.slug,'title',m.title,'sectionAnchor',a.anchor)
        from mentions m cross join lateral (
          select distinct coalesce(trim(z[2]),'') anchor
          from regexp_matches(m.body,'\\[\\[([^]#|]+)(?:#([^]|]*))?','g') z
          where trim(z[1]) in (t.slug,t.title,t.handle)
        ) a order by m.slug,a.anchor limit 100) backlinks,
      array(select row_to_json(tl) from timeline tl) timeline,
      array(select distinct c.source_id from lineage l join rpe_v5.rpe_wiki_backlink b on b.branch_id=l.branch_id
        join rpe_v5.rpe_search_chunk c on c.chunk_id=case when b.from_slug like 'receipt:%'
          then substring(b.from_slug from 9)::uuid end and c.world_id=b.world_id and c.branch_id=b.branch_id
        join rpe_v5.rpe_kernel_receipt r on r.receipt_id=c.chunk_id and r.superseded_by_receipt_id is null
        where b.world_id=${s.worldId} and b.to_slug in (t.slug,t.title,t.handle) and c.reality_id=${s.realityId}
          and c.turn_seq<=l.cap and c.source_kind='receipt' and ${allowed(sql, sql`c.membrane_acl`, v)}
        order by c.source_id limit 50) receipt_mentions,
      array(select json_build_object('lockId',lock_id,'subject',subject,'status',status) from locks) locks,
      array(select json_build_object('blueprintId',blueprint_id,'componentId',component_id,
        'semver',semver,'state',data_jsonb-'membraneAcl','turnSeq',turn_seq) from components
        where ${allowed(sql, sql`(data_jsonb->'membraneAcl')`, v)} limit 50) bindings,
      array(select json_build_object('type',type,'from',from_entity_id,'to',to_entity_id) from relations
        where not deleted and (${v.omniscient} or visibility='public') limit 100) relations
    from target t limit 1`;
  if (!row) return null;
  const render = await renderer(sql, s, v, row.cut, [row.body], ask.macroEvaluator);
  const result = render(row.slug, row.body), markdown = result.resolvedText;
  const timeline: { turnSeq: number; receiptId: string; summary: string; worldClockMs: number; entityIds: string[] }[] = row.timeline;
  const backlinkDetails = row.backlinks as { slug: string; title: string; sectionAnchor: string }[];
  return {
    ...result, turnSeq: Number(row.turn_seq),
    ...(v.omniscient && { worldId: s.worldId, branchId: row.branch_id, collectionId: row.collection,
      markdownTemplate: row.template, activationRule: row.rule }),
    slug: row.slug as string, title: row.title as string, humanHandle: row.handle as string | null,
    entityId: row.entity_id as string | null, asOfTurnSeq: row.cut as number, markdown,
    links: linksOf(markdown), backlinkDetails, backlinks: [...new Set(backlinkDetails.map(link => link.slug))], timeline,
    receiptMentions: row.receipt_mentions as string[],
    protectedUnknowns: (v.omniscient ? row.locks : []) as Pick<ProtectedUnknownLock, "lockId" | "subject" | "status">[],
    relationships: row.relations as { type: string; from: string; to: string }[],
    infobox: {
      slot: "wiki.entity.infobox" as const, entityId: row.entity_id as string | null,
      bindings: row.bindings as { blueprintId: string; componentId: string; semver: string; state: unknown; turnSeq: number }[]
    },
  };
}

export async function compileWikiArticle(sql: Db, s: WikiScope, ask: CompileAsk) {
  const v = viewer(s, ask.lens ?? "spoiler_safe", ask.characterSeatId);
  const current = await read(sql, s, v, ask, ask.asOfTurnSeq);
  if (!current) missing();
  if (ask.compareTurnSeq == null) return { ...current, comparison: undefined, turnDiff: undefined };
  const other = await read(sql, s, v, { ...ask, slugOrHandle: current.slug }, ask.compareTurnSeq);
  return {
    ...current, comparison: other, turnDiff: {
      fromTurnSeq: ask.compareTurnSeq, toTurnSeq: current.asOfTurnSeq,
      before: other?.markdown ?? null, after: current.markdown,
      changed: other?.markdown !== current.markdown,
      addedLinks: current.links.filter(l => !other?.links.some(o => o.target === l.target && o.section === l.section)),
      removedLinks: other?.links.filter(l => !current.links.some(o => o.target === l.target && o.section === l.section)) ?? [],
      priorInfobox: other?.infobox, priorTimeline: other?.timeline
    }
  };
}

export interface TurnProjection {
  turnSeq: number;
  stateSeq?: number;
  changedEntityIds: readonly string[];
  takeId?: string;
  locks?: readonly ProtectedUnknownLock[];
  receiptAcl?: Readonly<Record<string, MembraneAcl>>;
}

// The caller can supply the B1 transaction. No separate head increment on derived projections.
export async function projectTurnToWikiPhaseB1(sql: Db, s: WikiScope, change: TurnProjection) {
  requireOwner(s);
  return atomic(sql, async tx => {
    const ids = [...new Set(change.changedEntityIds)];
    // B1 projects both the committed take and any later hook revision
    // against the same literary turn. Never treat a turn number as a cut.
    const cut = await readCut(tx, { ...s, ...(change.stateSeq == null
      ? {asOfTurnSeq:change.turnSeq} : {asOfStateSeq:change.stateSeq}) });
    // A component table is a head projection. Preserve only this turn's changed bindings for
    // slider reads after subsequent overwrites. Retries identify the same entity/take projection.
    await tx`insert into rpe_v5.rpe_kernel_receipt (receipt_id,world_id,branch_id,reality_id,state_seq,literary_turn_seq,take_id,
        world_clock_ms,actor_seat,op_kind,target_entity_ids,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
      select left(encode(sha256(convert_to(jsonb_build_array('wiki.projection',k.receipt_id,c.entity_id)::text,
          'UTF8')),'hex'),32)::uuid,k.world_id,k.branch_id,k.reality_id,k.state_seq,${change.turnSeq},k.take_id,k.world_clock_ms,
        k.actor_seat,'wiki.projection',array[c.entity_id],'{}',jsonb_build_object('components',c.components),
        'wiki.projection',k.sovereignty_snapshot,k.created_at
      from (
        select entity_id,jsonb_agg(to_jsonb(b) order by blueprint_id,component_id) components
        from (${blueprintRows(tx,cut,"component",{entityIds:ids})}) b where branch_id=${s.branchId}
          and reality_id=${s.realityId} and entity_id=any(${ids}::text[]) and state_seq=${cut.seq}
        group by entity_id limit ${ids.length}
      ) c cross join lateral (
        select * from rpe_v5.rpe_kernel_receipt r where world_id=${s.worldId} and branch_id=${s.branchId}
          and reality_id=${s.realityId} and state_seq=${cut.seq} and target_entity_ids @> array[c.entity_id]
          and superseded_by_receipt_id is null and op_kind not like 'wiki.%'
          ${change.takeId ? tx`and take_id=${change.takeId}` : tx``}
        order by beat_index desc,receipt_id limit 1
      ) k limit ${ids.length} on conflict(receipt_id) do nothing`;
    const receiptIds: string[] = [], backlinks: WikiLink[] = [];
    const pageSize = 200;
    let cursor: { beat: number; id: string } | undefined;
    while (ids.length) {
      const rows = await tx`select receipt_id,beat_index,world_clock_ms,target_place_id,target_entity_ids,blueprint_id,
          after_slice->'membraneAcl' acl,worded_summary from rpe_v5.rpe_kernel_receipt r
        where world_id=${s.worldId} and branch_id=${s.branchId} and reality_id=${s.realityId}
          and state_seq=${cut.seq} and target_entity_ids && ${ids}::text[]
          and superseded_by_receipt_id is null and op_kind not like 'wiki.%'
          ${change.takeId ? tx`and take_id=${change.takeId}` : tx``}
          ${cursor ? tx`and (beat_index,receipt_id)>(${cursor.beat},${cursor.id}::uuid)` : tx``}
        order by beat_index,receipt_id limit ${pageSize}`;
      if (!rows.length) break;
      const links: (WikiLink & { source: string })[] = [];
      const chunks = rows.map(r => {
        const bodyText = literal(r.worded_summary);
        receiptIds.push(r.receipt_id);
        for (const link of linksOf(bodyText)) {
          backlinks.push(link);
          links.push({ ...link, source: "receipt:" + r.receipt_id });
        }
        return {
          chunkId: r.receipt_id, worldId: s.worldId, branchId: s.branchId, realityId: s.realityId,
          stateSeq: cut.seq, literaryTurnSeq: change.turnSeq, worldClockMs: r.world_clock_ms, layer: 2, sourceKind: "receipt", sourceId: r.receipt_id,
          placeId: r.target_place_id, entityIds: r.target_entity_ids, blueprintId: r.blueprint_id,
          membraneAcl: change.receiptAcl?.[r.receipt_id] ?? r.acl ?? { visibility: "secret" }, bodyText,
        } as const;
      });
      await indexSearchChunksBatch(tx, chunks);
      await tx`delete from rpe_v5.rpe_wiki_backlink where world_id=${s.worldId} and branch_id=${s.branchId}
        and state_seq=${cut.seq} and from_slug=any(${rows.map(r => "receipt:" + r.receipt_id)}::text[])`;
      if (links.length) await tx`insert into rpe_v5.rpe_wiki_backlink
        (world_id,branch_id,from_slug,to_slug,section_anchor,state_seq)
        select distinct ${s.worldId}::text,${s.branchId}::text,source,target,section,${cut.seq}
        from jsonb_to_recordset(${JSON.stringify(links)}::text::jsonb) x(source text,target text,section text)
        limit ${links.length}`;
      if (rows.length < pageSize) break;
      const last = rows.at(-1)!;
      cursor = { beat: last.beat_index, id: last.receipt_id };
    }
    for (const lock of change.locks ?? []) {
      if (!kernelValidators.protectedUnknownLock.check(lock) || lock.worldId !== s.worldId ||
        lock.branchId !== s.branchId || (lock.status === "released" && lock.releasedAtTurnSeq !== change.turnSeq)) {
        invalid("Invalid mystery lock.");
      }
      const [previous] = await tx`select * from rpe_v5.rpe_protected_unknown where lock_id=${lock.lockId}
        and world_id=${s.worldId} and branch_id=${s.branchId} and state_seq<=${cut.seq} order by state_seq desc limit 1 for update`;
      if (!previous && lock.status === "released") invalid("Unknown mystery.");
      const result = await tx`insert into rpe_v5.rpe_protected_unknown (lock_id,world_id,branch_id,subject,scope_tags,
        forbidden_resolution_claims,locked_by,status,released_at_turn_seq,state_seq,released_at_state_seq,created_at)
        values (${lock.lockId},${s.worldId},${s.branchId},${lock.subject},${lock.scopeTags}::text[],
          ${lock.forbiddenResolutionClaims}::text[],${lock.lockedBy},${lock.status},${lock.releasedAtTurnSeq ?? null},${cut.seq},${lock.status==="released" ? cut.seq : null},${Date.now()})
        on conflict(world_id,branch_id,lock_id,state_seq) do update set status=excluded.status,released_at_state_seq=excluded.released_at_state_seq,released_at_turn_seq=excluded.released_at_turn_seq,
          subject=excluded.subject,scope_tags=excluded.scope_tags,forbidden_resolution_claims=excluded.forbidden_resolution_claims
        where rpe_protected_unknown.world_id=excluded.world_id and rpe_protected_unknown.branch_id=excluded.branch_id`;
      if (!result.count) invalid("Mystery belongs to a different branch.");
      if (previous?.status !== lock.status) {
        await tx`insert into rpe_v5.rpe_kernel_receipt (receipt_id,world_id,branch_id,reality_id,state_seq,literary_turn_seq,take_id,
          world_clock_ms,actor_seat,op_kind,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
          select gen_random_uuid(),b.world_id,b.branch_id,${s.realityId},${cut.seq},${change.turnSeq},${change.takeId ?? "wiki"},
            coalesce((select world_clock_ms from rpe_v5.rpe_kernel_receipt k where k.world_id=b.world_id
              and k.branch_id=b.branch_id and k.reality_id=${s.realityId} and k.state_seq=${cut.seq}
              order by beat_index desc limit 1),0),
            ${s.principal.seatId ?? "owner"},'wiki.lock',${JSON.stringify(previous ?? null)}::text::jsonb,
            ${JSON.stringify(lock)}::text::jsonb,'wiki.lock',b.sovereignty_profile,${Date.now()}
          from rpe_v5.rpe_branch b where b.world_id=${s.worldId} and b.branch_id=${s.branchId} limit 1`;
      }
    }
    return { entityIds: ids, receiptIds, backlinks };
  });
}
