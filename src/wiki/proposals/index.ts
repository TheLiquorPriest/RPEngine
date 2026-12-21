// CORE §§2.1 and 8.4.3, API ch. 6. Proposals capture both slices at staging time.
// A decision uses those exact bytes, never a newer edit on the proposing branch.
import type { TransactionSql } from "postgres";
import { currentArticle, revisions, visibleDoc, writeArticle, type Article } from "../compiler/articles";
import {
  advance, allowed, atomic, HeadSeqConflictError, invalid, lineage, missing, pageSize, receipt,
  requireOwner, type Db, type Edit, type Stamp, type WikiScope
} from "../search/scope";

type Entity = {
  entity_id: string; canonical_name: string; human_handle?: string; kind: string; speaker_color?: string;
  standing: string; state_json: Record<string, unknown>; physical_parent?: Record<string, unknown>;
};
interface Slice { article?: Article; entity?: Entity }
async function trunk(sql: Db, s: WikiScope) {
  const [row] = await sql`select branch_id from rpe_v5.rpe_branch where world_id=${s.worldId}
    and branch_id in (${s.worldId + ":main"},'main') and parent_branch_id is null
    order by branch_id=${s.worldId + ":main"} desc limit 1`;
  if (!row) missing();
  // A proposal can promote an established fact on the main branch itself.
  // Only the world upgrade diff needs two distinct branches.
  return { ...s, branchId: String(row.branch_id) };
}
async function world(sql: Db, s: WikiScope, expected?: number) {
  const [row] = await sql`select canon_rev from rpe_v5.rpe_world where world_id=${s.worldId} limit 1
    ${expected != null ? sql`for update` : sql``}`;
  if (!row) missing();
  const rev = Number(row.canon_rev);
  if (expected != null && expected !== rev) throw new HeadSeqConflictError();
  return rev;
}

function entities(sql: Db, s: WikiScope, id?: string) {
  return sql`select distinct on (entity_id) entity_id,kind,canonical_name,human_handle,speaker_color,
      standing,state_json,physical_parent,deleted,r.branch_id,r.state_seq
    from lineage x join rpe_v5.rpe_entity_rev r on r.branch_id=x.branch_id and r.state_seq<=x.cap
    where r.world_id=${s.worldId} and r.reality_id=${s.realityId}
      ${id ? sql`and r.entity_id=${id}` : sql``}
    order by entity_id,hop desc,r.state_seq desc`;
}
async function entity(sql: Db, s: WikiScope, id: string): Promise<Entity | undefined> {
  const [row] = await sql<Entity[]>`with ${lineage(sql, s, requireOwner(s, true))}, e as (${entities(sql, s, id)})
    select entity_id,kind,canonical_name,human_handle,speaker_color,standing,state_json,physical_parent
    from e where not deleted limit 1`;
  return row;
}
async function promoteEntity(tx: TransactionSql, s: WikiScope, at: Stamp, e: Entity) {
  const before = await entity(tx, s, e.entity_id);
  const state = { ...e.state_json, standing: "canon" };
  const id = await receipt(tx, s, at, "wiki.canon.entity", before ?? null,
    { ...e, standing: "canon", state_json: state }, [e.entity_id]);
  const edge = e.physical_parent;
  const parent = edge?.parentEntityId ?? edge?.surfaceEntityId ?? edge?.hostEntityId;
  const place = (edge?.pose as { placeId?: string } | undefined)?.placeId;
  await tx`insert into rpe_v5.rpe_entity_rev (world_id,branch_id,reality_id,entity_id,state_seq,literary_turn_seq,receipt_id,kind,
    canonical_name,human_handle,standing,speaker_color,state_json,physical_parent)
    values (${s.worldId},${s.branchId},${s.realityId},${e.entity_id},${at.seq},${at.literaryTurnSeq ?? null},${id},${e.kind},${e.canonical_name},
      ${e.human_handle ?? null},'canon',${e.speaker_color ?? null},${JSON.stringify(state)}::text::jsonb,
      ${edge ? JSON.stringify(edge) : null}::text::jsonb)`;
  const pointer = await tx`insert into rpe_v5.rpe_kernel_head_ptr (world_id,branch_id,reality_id,entity_id,state_seq,literary_turn_seq,receipt_id,
    kind,canonical_name,human_handle,standing,place_id,parent_entity_id,parent_mode)
    values (${s.worldId},${s.branchId},${s.realityId},${e.entity_id},${at.seq},${at.literaryTurnSeq ?? null},${id},${e.kind},${e.canonical_name},
      ${e.human_handle ?? null},'canon',${place ?? null},${parent as string ?? null},${edge?.mode as string ?? null})
    on conflict (branch_id,reality_id,entity_id) do update set state_seq=excluded.state_seq,literary_turn_seq=excluded.literary_turn_seq,receipt_id=excluded.receipt_id,
      kind=excluded.kind,canonical_name=excluded.canonical_name,human_handle=excluded.human_handle,standing='canon',
      place_id=excluded.place_id,parent_entity_id=excluded.parent_entity_id,parent_mode=excluded.parent_mode,deleted=false
    where rpe_kernel_head_ptr.world_id=excluded.world_id`;
  if (pointer.count !== 1) throw new HeadSeqConflictError();
}

export async function createCanonProposal(sql: Db, s: WikiScope, input: { slug?: string; entityId?: string; expectedCanonRev: number }) {
  requireOwner(s);
  return atomic(sql, async tx => {
    const main = await trunk(tx, s);
    const at = await advance(tx,s,{});
    const expected = await world(tx, s, input.expectedCanonRev);
    const after: Slice = {}, before: Slice = {};
    if (input.slug) {
      after.article = await currentArticle(tx, s, input.slug) ?? missing();
      before.article = await currentArticle(tx, main, input.slug);
    }
    if (input.entityId) {
      after.entity = await entity(tx, s, input.entityId) ?? missing();
      before.entity = await entity(tx, main, input.entityId);
    }
    if (!after.article && !after.entity) invalid("Choose a source for this proposal.");
    const proposalId = crypto.randomUUID();
    await tx`insert into rpe_v5.rpe_canon_proposal (world_id,branch_id,proposal_id,state_seq,literary_turn_seq,expected_canon_rev,
        before_slice,after_slice,created_at)
      values (${s.worldId},${s.branchId},${proposalId},${at.seq},${at.literaryTurnSeq ?? null},${expected},
        ${JSON.stringify(before)}::text::jsonb,${JSON.stringify({ ...after, realityId: s.realityId })}::text::jsonb,${Date.now()})`;
    return { proposalId, expectedCanonRev: expected };
  });
}
export async function listCanonProposals(sql: Db, s: WikiScope, status: "pending" | "approved" | "rejected" = "pending", limit = 50) {
  requireOwner(s);
  return sql`select proposal_id "proposalId",state_seq::float8 "stateSeq",literary_turn_seq::float8 "turnSeq",expected_canon_rev::float8 "expectedCanonRev",
      before_slice "before",after_slice "after",status from rpe_v5.rpe_canon_proposal
    where world_id=${s.worldId} and branch_id=${s.branchId} and after_slice->>'realityId'=${s.realityId}
      and status=${status} order by created_at,proposal_id limit ${pageSize(limit)}`;
}
export function resolveCanonProposal(sql: Db, s: WikiScope, input: { proposalId: string; decision: "approve" | "reject"; expectedCanonRev: number }) {
  requireOwner(s);
  return atomic(sql, async tx => {
    const main = await trunk(tx, s);
    const approve = input.decision === "approve";
    if (!approve && input.decision !== "reject") invalid("Invalid decision.");
    const at = approve ? await advance(tx, main, {}) : undefined;
    const rev = await world(tx, s, input.expectedCanonRev);
    const [proposal] = await tx`update rpe_v5.rpe_canon_proposal
      set status=${approve ? "approved" : "rejected"},resolved_at=${Date.now()}
      where world_id=${s.worldId} and branch_id=${s.branchId} and proposal_id=${input.proposalId}
        and after_slice->>'realityId'=${s.realityId} and status='pending' and expected_canon_rev=${rev}
      returning after_slice,status`;
    if (!proposal) throw new HeadSeqConflictError();
    if (at) {
      const { article, entity } = proposal.after_slice as Slice;
      if (article) await writeArticle(tx, main, at, { ...article, layer: 1 },false,false,"promote");
      if (entity) await promoteEntity(tx, main, at, entity);
      const updated = await tx`update rpe_v5.rpe_world set canon_rev=canon_rev+1,updated_at=${at.now}
        where world_id=${s.worldId} and canon_rev=${rev}`;
      if (updated.count !== 1) throw new HeadSeqConflictError();
    }
    return { status: proposal.status as "approved" | "rejected", canonRev: at ? rev + 1 : rev };
  });
}

export interface UpgradeChoice { kind: "article" | "entity"; id: string; choice: "keep_played" | "pull_world_edit" }
interface Difference {
  kind: UpgradeChoice["kind"];
  id: string;
  worldTitle: string;
  playedTitle: string | null;
  overridden: boolean;
}

async function differences(sql: Db, s: WikiScope, after: string, limit: number) {
  const v = requireOwner(s, true), main = await trunk(sql, s);
  if (s.branchId === main.branchId) invalid("Choose a story branch.");
  // Do not expose even a slug, count, or comparison status for a masked side of the diff.
  return sql<Difference[]>`with ${lineage(sql, s, v)},
    played as (select *,(${visibleDoc(sql,v)}) as permitted from (${revisions(sql,s)}) articles), people as (${entities(sql, s)}),
    canon as (with ${lineage(sql,main,v)}
      select *,(${visibleDoc(sql,v)}) as permitted from (${revisions(sql,main)}) articles),
    founders as (with ${lineage(sql, main, v)} ${entities(sql, main)}),
    changes as (
      select 'article' kind,w.slug id,w.doc->>'title' as "worldTitle",p.doc->>'title' as "playedTitle",
        coalesce(p.branch_id=${s.branchId},false) overridden
      from canon w left join played p using(slug)
      where w.doc->>'layer'='1' and not (w.doc->>'deleted')::boolean and
        (w.doc-'layer'-'parts') is distinct from (p.doc-'layer'-'parts')
        and ${allowed(sql, sql`(w.doc->'membraneAcl')`, v)}
        and (p.doc is null or ${allowed(sql, sql`(p.doc->'membraneAcl')`, v)})
        and (${v.omniscient} or (w.permitted and (p.doc is null or p.permitted)
          and w.public_slug is null and p.public_slug is null and w.public_title is null and p.public_title is null
          and w.retcon_fence is null and p.retcon_fence is null and w.doc#>>'{membraneAcl,visibility}'='public'
          and (p.doc is null or p.doc#>>'{membraneAcl,visibility}'='public')
          and not (w.doc->>'markdownTemplate' ilike '%{{#secret%')
          and not coalesce(p.doc->>'markdownTemplate' ilike '%{{#secret%',false)
          and not exists (select 1 from founders f where f.entity_id=w.doc->>'entityId'
            and coalesce(f.state_json#>>'{membraneAcl,visibility}','secret')<>'public')))
      union all
      select 'entity',w.entity_id,w.canonical_name,p.canonical_name,coalesce(p.branch_id=${s.branchId},false)
      from founders w left join people p using(entity_id)
      where w.standing='canon' and not w.deleted
        and (w.state_json,w.physical_parent,w.canonical_name) is distinct from (p.state_json,p.physical_parent,p.canonical_name)
        and ${allowed(sql, sql`(w.state_json->'membraneAcl')`, v)}
        and (p.entity_id is null or ${allowed(sql, sql`(p.state_json->'membraneAcl')`, v)})
        and (${v.omniscient} or (w.state_json#>>'{membraneAcl,visibility}'='public' and
          (p.entity_id is null or p.state_json#>>'{membraneAcl,visibility}'='public')))
    ) select * from changes where kind||':'||id>${after} order by kind||':'||id limit ${pageSize(limit)}`;
}
export function previewWorldUpgrade(sql: Db, s: WikiScope, after = "", limit = 50) {
  requireOwner(s, true);
  return atomic(sql, async tx => {
    const canonRev = await world(tx, s);
    const [b] = await tx`select head_seq from rpe_v5.rpe_branch where world_id=${s.worldId} and branch_id=${s.branchId} limit 1`;
    if (!b) missing();
    const changes = await differences(tx, s, after, limit);
    return { canonRev, headSeq: Number(b.head_seq), changes };
  });
}
export function applyWorldUpgrade(sql: Db, s: WikiScope, input: Edit & {
  expectedHeadSeq: number; expectedCanonRev: number; choices: readonly UpgradeChoice[]; after?: string;
}) {
  return atomic(sql, async tx => {
    const main = await trunk(tx, s);
    const at = await advance(tx, s, input, true);
    const rev = await world(tx, s, input.expectedCanonRev);
    const changes = await differences(tx, s, input.after ?? "", 200);
    const available = new Set(changes.map(c => c.kind + ":" + c.id));
    for (const item of input.choices) {
      if (!available.delete(item.kind + ":" + item.id)) throw new HeadSeqConflictError();
      if (item.choice === "keep_played") continue;
      if (item.choice !== "pull_world_edit") invalid("Invalid upgrade choice.");
      if (item.kind === "article") {
        const article = await currentArticle(tx, main, item.id) ?? missing();
        await writeArticle(tx, s, at, { ...article, layer: 1 },false,false,"promote");
      } else await promoteEntity(tx, s, at, await entity(tx, main, item.id) ?? missing());
    }
    await receipt(tx, s, at, "wiki.upgrade", { canonRev: rev }, { choices: input.choices });
    return { canonRev: rev, headSeq: at.seq };
  });
}
