// CORE §§2.1, 3.2, 8.1 and API §§1.4, 6. Trusted principal, CoW cuts and branch commit boundary.
import type { Fragment, Sql, TransactionSql } from "postgres";
import type { ApiErrorCode, AuthPrincipal, SovereigntyProfile } from "../../kernel/types";

export type Db = Sql | TransactionSql;
export function atomic<T>(sql: Db, run: (tx: TransactionSql) => Promise<T>) {
  return "savepoint" in sql ? sql.savepoint(run) : sql.begin(run);
}
export interface WikiScope {
  worldId: string;
  branchId: string;
  realityId: string;
  principal: AuthPrincipal;
  veilState?: "down" | "open";
  viewerSeatId?: string;
}
export interface MembraneAcl {
  visibility: "public" | "restricted" | "secret";
  knownSeatIds?: readonly string[];
  hiddenFromSeatIds?: readonly string[];
}
export interface Viewer { seat: string; omniscient: boolean }
export class WikiError extends Error {
  constructor(readonly status: number, readonly code: ApiErrorCode, message: string) {
    super(message);
    this.name = new.target.name;
  }
}
export class VeilLockedError extends WikiError {
  constructor() { super(403, "veil_locked", "Lift the curtain to see full canon."); }
}
export class SeatForbiddenError extends WikiError {
  constructor() { super(403, "seat_forbidden", "This view is unavailable to your seat."); }
}
export class HeadSeqConflictError extends WikiError {
  constructor() { super(409, "head_seq_conflict", "The revision changed. Refresh and review the change."); }
}
export function missing(): never { throw new WikiError(404, "not_found", "No matching entry."); }
export function invalid(reason: string): never { throw new WikiError(422, "schema_invalid", reason); }

export function viewer(s: WikiScope, lens?: "omniscient" | "spoiler_safe" | "character", character?: string): Viewer {
  const p = s.principal;
  if (!p.authenticated) throw new WikiError(401, "auth_required", "Sign in to continue.");
  const owner = p.principalKind === "owner";
  const seat = s.viewerSeatId ?? p.seatId ?? "";
  if (!owner && (!seat || seat !== p.seatId || p.worldId !== s.worldId || p.branchId !== s.branchId ||
    lens === "omniscient" || (character && character !== seat))) throw new SeatForbiddenError();
  const open = owner && p.veilPolicy === "open" && s.veilState !== "down" && !s.viewerSeatId;
  if (lens === "omniscient" && !open) throw new VeilLockedError();
  if (lens === "character") {
    if (!character) invalid("Choose a character.");
    if (!open && character !== seat) throw new VeilLockedError();
    return { seat: character, omniscient: false };
  }
  if (character) invalid("Choose the character lens first.");
  return { seat, omniscient: open && lens !== "spoiler_safe" };
}
export function requireOwner(s: WikiScope, allowVeil = false) {
  if (s.principal.principalKind !== "owner") throw new SeatForbiddenError();
  return viewer(s, allowVeil ? undefined : "omniscient");
}

// Force the cut from the actual branch, even on a request with an optimistic future time.
export function lineage(sql: Db, s: WikiScope, v: Viewer, asOf?: number, all = false) {
  if (all && !v.omniscient) {
    viewer(s, "omniscient");
    throw new VeilLockedError();
  }
  // Resolve the winning person at each cut before testing placement. A newer
  // tombstone or removed ensemble membership must shadow the old grant.
  const actor = v.seat.replace(/^(character|ensemble|understudy):/, "");
  const placement = sql`placed as materialized (
    select reality_id from (
      select distinct on (p.reality_id,p.entity_id) p.reality_id,p.entity_id,r.state_json,r.physical_parent,r.deleted
      from slices x join rpe_v5.rpe_kernel_head_ptr p on p.world_id=${s.worldId} and p.branch_id=x.branch_id
      cross join lateral (
        select e.state_json,e.physical_parent,e.deleted from rpe_v5.rpe_entity_rev e
        where e.world_id=p.world_id and e.branch_id=p.branch_id and e.reality_id=p.reality_id
          and e.entity_id=p.entity_id and e.turn_seq<=x.cap
        order by e.turn_seq desc limit 1
      ) r where ${!!v.seat} and p.kind='person' order by p.reality_id,p.entity_id,x.hop desc
    ) person where not deleted
      and (entity_id=${actor} or state_json->'seatIds' ? ${v.seat})
      and (state_json->>'presence' in ('present','away') or physical_parent is not null)
  )`;
  // Checkpointing moves the frozen ancestry into the snapshot. Both placement
  // and search must keep using those slices after the live directory is trimmed.
  return sql`branches as (
    select b.*, least(b.head_seq, ${asOf ?? null}::bigint) cut,
      coalesce(base.payload_jsonb->'slices','[]'::jsonb) || b.ancestry as sources
    from rpe_v5.rpe_branch b left join rpe_v5.rpe_branch_snapshot base
      on not ${all} and base.world_id=b.world_id and base.snapshot_id=b.base_snapshot_id
    where b.world_id=${s.worldId} and b.disposition <> 'discarded'
      and (${all} or b.branch_id=${s.branchId})
  ), slices as (
    select b.branch_id, b.cut cap, (jsonb_array_length(b.sources)+1)::bigint hop from branches b
    union all
    select e->>'branchId', max(least((e->>'maxSeq')::bigint, b.cut)), max(n)
    from branches b, jsonb_array_elements(b.sources) with ordinality a(e,n)
    where not ${all} and coalesce((e->>'fromSeq')::bigint,0)<=b.cut and e->>'branchId'<>b.branch_id
    group by e->>'branchId'
  ), ${placement}, lineage as materialized (
    select * from slices where ${v.omniscient}
      or exists (select 1 from placed where reality_id=${s.realityId})
      or (not exists (select 1 from placed) and exists (select 1 from branches where active_reality_id=${s.realityId}))
      or exists (select 1 from slices x join rpe_v5.rpe_cast_sensory_inbox i
        on i.branch_id=x.branch_id and i.turn_seq<=x.cap
        join rpe_v5.rpe_kernel_receipt k on k.receipt_id=i.source_receipt_id and k.world_id=${s.worldId}
          and k.branch_id=i.branch_id and k.reality_id=i.reality_id and k.turn_seq<=x.cap
          and k.superseded_by_receipt_id is null
        where i.actor_id=${actor} and i.reality_id=${s.realityId})
  ), twins as materialized (
    select h.norm_sha256,h.known_seat_ids,h.hidden_from_seat_ids
    from lineage l join rpe_v5.rpe_secret_twin_hash h on h.branch_id=l.branch_id and h.world_id=${s.worldId}
    left join rpe_v5.rpe_wiki_article a on a.world_id=h.world_id and a.branch_id=l.branch_id
      and h.source_ref like 'wiki:%' and a.slug=substring(h.source_ref from 6)
    where a.turn_seq is null or a.turn_seq<=l.cap
    union all
    select mark->>'hash',array(select jsonb_array_elements_text(mark#>'{acl,knownSeatIds}')),
      case when mark#>>'{acl,visibility}'='public' or jsonb_array_length(mark#>'{acl,knownSeatIds}')>0
        then array(select jsonb_array_elements_text(mark#>'{acl,hiddenFromSeatIds}')) else '{}'::text[] end
    from lineage l join rpe_v5.rpe_wiki_article a on a.branch_id=l.branch_id and a.world_id=${s.worldId}
      and a.turn_seq>l.cap
    cross join lateral (
      select r.after_slice from rpe_v5.rpe_kernel_receipt r
      where r.world_id=a.world_id and r.branch_id=l.branch_id and r.reality_id=${s.realityId}
        and r.op_kind='wiki.article' and r.turn_seq<=l.cap and r.after_slice->>'slug'=a.slug
        and r.superseded_by_receipt_id is null order by r.turn_seq desc limit 1
    ) prior cross join lateral jsonb_array_elements(prior.after_slice->'secrets') mark
  )`;
}

export function allowed(sql: Db, acl: Fragment, v: Viewer) {
  if (v.omniscient) return sql`true`;
  return sql`((${acl}->>'visibility'='public' or
    (${v.seat}<>'' and ${acl}->>'visibility' in ('restricted','secret') and ${acl}->'knownSeatIds' ? ${v.seat}))
    and not coalesce(${acl}->'hiddenFromSeatIds' ? ${v.seat},false))`;
}

// Match normalized paragraph or whole-fragment twins inside the slice. A pure
// hidden_from gate has no positive grantees. Both lists empty is a fail-closed marker.
export function noHiddenTwin(sql: Db, hashes: Fragment, v: Viewer) {
  if (v.omniscient) return sql`true`;
  return sql`not exists (
    select 1 from twins h where ${hashes} ? h.norm_sha256
      and (${v.seat}=any(h.hidden_from_seat_ids)
        or (cardinality(h.known_seat_ids)=0 and cardinality(h.hidden_from_seat_ids)=0)
        or (cardinality(h.known_seat_ids)>0 and not (${v.seat}=any(h.known_seat_ids))))
  )`;
}

export interface Edit {
  expectedHeadSeq?: number;
  worldClockMs?: number;
  takeId?: string;
}
export interface Stamp {
  seq: number;
  clock: number;
  take: string;
  sovereignty: SovereigntyProfile;
  now: number;
}
export async function advance(tx: TransactionSql, s: WikiScope, edit: Edit, allowVeil = false): Promise<Stamp> {
  requireOwner(s, allowVeil);
  const now = Date.now();
  await tx`select pg_advisory_xact_lock(hashtext(${s.worldId + ":" + s.branchId}))`;
  const [row] = await tx`update rpe_v5.rpe_branch set head_seq=head_seq+1,updated_at=${now}
    where world_id=${s.worldId} and branch_id=${s.branchId} and disposition in ('live','rehearsal','promoted')
    and head_seq=coalesce(${edit.expectedHeadSeq ?? null}::bigint,head_seq)
    returning head_seq,sovereignty_profile`;
  if (!row) throw new HeadSeqConflictError();
  return {
    seq: Number(row.head_seq), now, clock: edit.worldClockMs ?? 0,
    take: edit.takeId ?? crypto.randomUUID(), sovereignty: row.sovereignty_profile
  };
}

export async function receipt(tx: TransactionSql, s: WikiScope, at: Stamp, op: string,
  before: unknown, after: unknown, targets: string[] = []) {
  const id = crypto.randomUUID();
  await tx`insert into rpe_v5.rpe_kernel_receipt (receipt_id,world_id,branch_id,reality_id,turn_seq,take_id,
      world_clock_ms,actor_seat,op_kind,target_entity_ids,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
    values (${id},${s.worldId},${s.branchId},${s.realityId},${at.seq},${at.take},${at.clock},
      ${s.principal.seatId ?? "owner"},${op},${targets}::text[],${JSON.stringify(before)}::text::jsonb,
      ${JSON.stringify(after)}::text::jsonb,${op},${JSON.stringify(at.sovereignty)}::text::jsonb,${at.now})`;
  return id;
}

export function pageSize(limit = 50, max = 200) {
  if (!Number.isInteger(limit) || limit < 1 || limit > max) invalid("Invalid page size.");
  return limit;
}
