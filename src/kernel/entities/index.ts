// CORE §3.3 and §7.2. Identity, known aliases, bounded competence, canon checks and provisional triage.
import { compile, type Schema } from "@earendil-works/pi-schema";
import type { TransactionSql } from "postgres";
import { blueprintRows, captureBlueprintDeltas, type BlueprintDelta } from "../cow/projections";
import { kernelValidators, matchesAuthorityGrant, type CompetenceEnvelope, type EraAlias, type KernelEntity } from "../types";
import { effective, entityPage, json, lineage, readState, readCut,
  type Database, type Scope, type EntityState, type Cut } from "../cow/read";
import { mutate, revision, type WriteRequest } from "../cow/write";
import { checkProtectedUnknowns, ProtectedUnknownLockedError } from "./locks";
import { relationsAt, listAuthorityGrantsForActor } from "./relations";
import { checkFootprint } from "../spatial";

export * from "./locks";
export { upsertRelation, queryRelations, listAuthorityGrantsForActor, hasCollectiveAuthority } from "./relations";
export { entityPage as listEntitiesHead };

export async function getEntityHead(sql: Database, q: Scope & { entityId: string }) {
  return (await entityPage(sql, { ...q, limit: 1 })).items[0];
}

function inEra(a: EraAlias, clockMs: number) {
  return (a.validFromClockMs == null || a.validFromClockMs <= clockMs) &&
    (a.validUntilClockMs == null || a.validUntilClockMs > clockMs);
}
export function resolveKnownName(entity: KernelEntity, viewerSeatId: string, clockMs: number, viewerCollectiveIds: readonly string[] = []) {
  const valid = entity.aliases.filter(a => inEra(a, clockMs));
  return valid.find(a => a.knownByScope !== "collective" && a.knownBySeatIds?.includes(viewerSeatId))?.alias ??
    valid.find(a => a.knownByScope === "collective" && a.knownByCollectiveIds?.some(id => viewerCollectiveIds.includes(id)))?.alias ??
    valid.find(a => a.knownByScope === "public")?.alias ?? entity.canonicalName;
}

export async function resolveAliasAtClock(sql: Database, q: Scope & {
  alias: string; clockMs: number; viewerSeatId?: string; viewerCollectiveIds?: readonly string[];
}) {
  const c = await readCut(sql, q);
  const rows = await sql`SELECT e.entity_id FROM (${effective(sql, c)}) e WHERE NOT deleted AND standing<>'retired' AND (
    lower(e.canonical_name)=lower(${q.alias}) OR lower(e.human_handle)=lower(${q.alias}) OR EXISTS (
      SELECT FROM jsonb_array_elements(e.state_json->'aliases') a WHERE lower(a->>'alias')=lower(${q.alias})
      AND coalesce((a->>'validFromClockMs')::float8,'-Infinity')<=${q.clockMs}
      AND coalesce((a->>'validUntilClockMs')::float8,'Infinity')>${q.clockMs}
      AND (${q.viewerSeatId == null && q.viewerCollectiveIds == null} OR a->>'knownByScope'='public'
        OR (a->>'knownByScope'<>'collective' AND a->'knownBySeatIds' ? ${q.viewerSeatId ?? ""})
        OR (a->>'knownByScope'='collective' AND a->'knownByCollectiveIds' ?| ${q.viewerCollectiveIds ?? []}::text[]))
    )) LIMIT 2`;
  if (rows.length > 1) throw new Error("Ambiguous alias");
  return rows[0]?.entity_id as string | undefined;
}

async function checkIdentity(sql: Database, c: Cut, e: EntityState) {
  const keys = [e.canonicalName, e.humanHandle, ...e.aliases.map(a => a.alias)].filter(x => !!x).map(x => x!.trim().toLowerCase());
  const [match] = await sql`SELECT entity_id FROM (${effective(sql, c)}) v WHERE NOT deleted AND standing<>'retired'
    AND entity_id<>${e.entityId} AND (lower(human_handle)=ANY(${keys}::text[]) OR
      (kind=${e.kind} AND (lower(canonical_name)=ANY(${keys}::text[]) OR EXISTS (
        SELECT FROM jsonb_array_elements(state_json->'aliases') a WHERE lower(a->>'alias')=ANY(${keys}::text[])))))
      LIMIT 1`;
  if (match) throw new Error("Identity already established");
}

// CORE §9.1. The branch lock held by mutate also fences record writers. Follow
// the current revision, including in a fork where the parent has since changed.
type RecordEdit = BlueprintDelta<"record">;
type RecordId = { blueprintId: string; tableId: string; recordId: string };
type Link = RecordId & { fieldName: string; onDelete: "restrict" | "cascade" | "set_null" };
type Target = { ns: string; id: string };
const recordKey = (row: RecordId) => JSON.stringify([row.blueprintId, row.tableId, row.recordId]);

async function incoming(tx: TransactionSql, c: Cut, targets: Target[]) {
  // Parent edges are head-only. Include the keys edited after each fork cut,
  // then seek just the winning revision of each candidate through the lineage.
  const inherited = !c.parentBranchId ? tx`` : tx`UNION ALL
    SELECT v.blueprint_id, v.table_id, v.record_id, coalesce(f->>'fieldName',f->>'field_name'),
      coalesce(f->>'onDelete',f->>'on_delete')
    FROM (
      SELECT e.from_bp, e.from_table, e.from_id FROM ancestors a
      JOIN rpe_v5.rpe_blueprint_ref_edge e USING(branch_id) JOIN targets t ON (e.to_ns,e.to_id)=(t.ns,t.id)
      WHERE e.world_id=${c.worldId} AND e.reality_id=${c.realityId} AND NOT e.deleted AND e.state_seq<=a.max_seq
      UNION
      SELECT r.blueprint_id, r.table_id, r.record_id FROM ancestors a JOIN rpe_v5.rpe_blueprint_record_rev r USING(branch_id)
      WHERE r.world_id=${c.worldId} AND r.reality_id=${c.realityId} AND r.state_seq>a.max_seq
    ) k
    CROSS JOIN LATERAL (
      SELECT r.* FROM ancestors a JOIN rpe_v5.rpe_blueprint_record_rev r USING(branch_id)
      WHERE r.world_id=${c.worldId} AND r.reality_id=${c.realityId} AND r.state_seq<=a.max_seq
        AND (r.blueprint_id,r.table_id,r.record_id)=(k.from_bp,k.from_table,k.from_id)
      ORDER BY a.ord DESC,r.state_seq DESC LIMIT 1
    ) v
    CROSS JOIN LATERAL jsonb_array_elements(v.refs_jsonb) f JOIN targets t
      ON (coalesce(f->>'toNs',f->>'to_ns'),coalesce(f->>'toId',f->>'to_id'))=(t.ns,t.id)
    WHERE NOT v.deleted AND NOT EXISTS (
      SELECT FROM rpe_v5.rpe_blueprint_head_ptr h WHERE h.branch_id=${c.branchId} AND h.reality_id=${c.realityId}
        AND (h.blueprint_id,h.table_id,h.record_id)=(k.from_bp,k.from_table,k.from_id))`;
  return tx<Link[]>`WITH targets AS (SELECT * FROM jsonb_to_recordset(${json(tx, targets)}) AS t(ns text,id text)),
    ancestors AS (SELECT * FROM (${lineage(tx,c)}) l WHERE l.branch_id<>${c.branchId}),
    links AS (
      SELECT e.from_bp, e.from_table, e.from_id, e.field_name, e.on_delete
      FROM targets t JOIN rpe_v5.rpe_blueprint_ref_edge e ON (e.to_ns,e.to_id)=(t.ns,t.id)
      JOIN rpe_v5.rpe_blueprint_head_ptr h ON h.branch_id=e.branch_id AND h.reality_id=e.reality_id
        AND (h.blueprint_id,h.table_id,h.record_id,h.rev_id)=(e.from_bp,e.from_table,e.from_id,e.rev_id)
      WHERE e.world_id=${c.worldId} AND e.branch_id=${c.branchId} AND e.reality_id=${c.realityId}
        AND NOT e.deleted AND NOT h.deleted
      ${inherited}
    ) SELECT from_bp AS "blueprintId",from_table AS "tableId",from_id AS "recordId",field_name AS "fieldName",
        on_delete AS "onDelete" FROM links
      ORDER BY (on_delete='restrict') DESC,from_bp,from_table,from_id,field_name LIMIT 257`;
}

type TableProjection = {
  tableId: string; indexMap?: Record<string, string>; uniqueBy?: string | string[];
  omnibarIndex?: { label: string }; schema: Schema;
};
function clearFields(prior: NonNullable<RecordEdit["value"]>, fields: Set<string>, table?: TableProjection) {
  const next = structuredClone(prior);
  for (const path of fields) {
    const keys = path.split(".");
    const field = keys.pop()!;
    let parent = next.data_jsonb;
    for (const key of keys) {
      if (!parent || typeof parent !== "object" || !Object.hasOwn(parent, key)) throw new Error("Missing linked field");
      parent = Reflect.get(parent, key);
    }
    if (!parent || typeof parent !== "object" || !Object.hasOwn(parent, field)) throw new Error("Missing linked field");
    Reflect.set(parent, field, null);
  }
  next.refs_jsonb = prior.refs_jsonb?.filter(ref => {
    const edge = ref as { fieldName?: string; field_name?: string };
    return !fields.has(edge.fieldName ?? edge.field_name!);
  });
  if (table && !compile(table.schema).check(next.data_jsonb)) throw new TypeError("Invalid nullable field");
  // Revoke only indexes sourced from the cleared paths. Two different fields
  // can legitimately name the same entity.
  const m = table?.indexMap;
  const changed = (path?: string) => path !== undefined && fields.has(path);
  if (changed(m?.ownerEntityId ?? "ownerEntityId")) delete next.owner_entity_id;
  if (changed(m?.targetEntityId ?? "targetEntityId")) delete next.target_entity_id;
  if (changed(m?.parentRecordId ?? "parentRecordId")) delete next.parent_record_id;
  if (changed(m?.placeId ?? "placeId")) delete next.place_id;
  if (changed(m?.statusKey)) delete next.status_key;
  if (changed(m?.sortText ?? m?.textA ?? table?.omnibarIndex?.label)) delete next.text_a;
  if ([table?.uniqueBy ?? []].flat().some(changed)) delete next.unique_key;
  return next;
}

async function entityTombstone(tx: TransactionSql, c: Cut, entityId: string) {
  // Collapse overlapping cascades and multiple field changes into one revision
  // per key. Mark before descending so cycles never re-enter a deleted row.
  const edits = new Map<string, RecordEdit>(), fields = new Map<string, Set<string>>();
  let targets: Target[] = [{ ns: "kernel_entity", id: entityId }];
  while (targets.length) {
    const rows = await incoming(tx, c, targets);
    const linkedRecords = rows.filter(r => r.onDelete === "restrict" && !edits.get(recordKey(r))?.value?.deleted)
      .map(({ blueprintId, tableId, recordId, fieldName }) => ({ blueprintId, tableId, recordId, fieldName }));
    if (linkedRecords.length) {
      const { tableId, fieldName } = linkedRecords[0];
      const words = (id: string) => id.replace(/(?:Entity)?Id$/, "").replace(/([A-Z])/g, " $1").replace(/[._-]/g, " ").trim().toLowerCase();
      throw Object.assign(new Error("Change the " + words(fieldName) + " in the linked " + words(tableId) + " before deleting this entity."), {
        name: "ApiFault", code: "ref_restrict_conflict", status: 409, linkedRecords, details: { linkedRecords: structuredClone(linkedRecords) }, rollbackConfirmed: true,
      });
    }
    if (rows.length > 256) throw new RangeError("Too many linked records to change together");
    targets = [];
    for (const row of rows) {
      const key = recordKey(row);
      if (edits.get(key)?.value?.deleted) continue;
      const { blueprintId, tableId, recordId } = row;
      const edit: RecordEdit = { kind: "record", key: { blueprint_id: blueprintId, table_id: tableId,
        record_id: recordId, reality_id: c.realityId }, value: null };
      if (row.onDelete === "cascade") {
        edit.value = { deleted: true, data_jsonb: null, refs_jsonb: [] };
        fields.delete(key);
        targets.push({ ns: blueprintId + ":" + tableId, id: recordId });
      } else {
        const paths = fields.get(key) ?? new Set<string>();
        fields.set(key, paths.add(row.fieldName));
      }
      edits.set(key, edit);
    }
    if (edits.size > 128) throw new RangeError("Too many related changes in one operation");
  }
  const after = [...edits.values()];
  const { local } = await captureBlueprintDeltas(tx, c, after);
  if (fields.size) {
    const ids = [...new Set(after.filter(d => !d.value).map(d => d.key.blueprint_id))];
    const mounts = await tx`SELECT blueprint_id,bundle_jsonb->'tables' AS tables
      FROM (${blueprintRows(tx,c,"mount")}) m WHERE blueprint_id=ANY(${ids}::text[]) LIMIT ${ids.length}`;
    const tables = new Map(mounts.map(m => [m.blueprint_id, m.tables as TableProjection[] | null]));
    for (const [i, edit] of after.entries()) {
      if (edit.value) continue;
      const { blueprint_id: bp, table_id: table, record_id: record } = edit.key;
      const old = local[i];
      if (old.kind !== "record" || !old.value) throw new Error("Missing linked record");
      edit.value = clearFields(old.value, fields.get(JSON.stringify([bp, table, record]))!,
        tables.get(bp)?.find(t => t.tableId === table));
    }
  }
  return { before: { blueprints: local }, after: { blueprints: after } };
}

export function deleteEntity(sql: Database, q: WriteRequest & { entityId: string }) {
  return mutate(sql, q, "entity.delete", async (tx, c) => {
    const entity = await readState(tx, c, q.entityId);
    if (!entity) throw new Error("Entity not found");
    const links = await entityTombstone(tx, c, entity.entityId);
    const relations = await attachedRelations(tx, c, entity.entityId);
    return { before: { ...links.before, relations }, after: { ...links.after,
      revisions: [revision(c, { ...entity, deleted: true })],
      relations: relations.map(edge => ({ ...edge, deleted: true })) } };
  });
}

async function attachedRelations(tx: TransactionSql, c: Cut, entityId: string) {
  const selection = { rootEntityIds: [entityId] };
  const edges = await relationsAt(tx, c, { ...selection, limit: 200 }, true);
  if (edges.length === 200 && (await relationsAt(tx, c, { ...selection, cursor: edges[199].relationId, limit: 1 }, true)).length)
    throw new Error("Triage exceeds one revision batch");
  return edges;
}

export function upsertEntity(sql: Database, q: WriteRequest & { entity: EntityState }) {
  if (q.entity.gender !== undefined && (q.entity.kind !== "person" || !kernelValidators.characterGender.check(q.entity.gender)))
    throw new TypeError("Invalid character gender");
  if (q.entity.deleted) return deleteEntity(sql, { ...q, entityId: q.entity.entityId });
  return mutate(sql, q, "entity.upsert", async (tx, c) => {
    const old = await readState(tx, c, q.entity.entityId);
    const e = { ...old, ...q.entity, createdAtTurnSeq: old?.createdAtTurnSeq ?? c.headTurnSeq };
    await checkIdentity(tx, c, e);
    return { after: { revisions: [revision(c, e)] } };
  });
}

export function triageProvisionalEntity(sql: Database, q: WriteRequest & {
  entityId: string; action: "establish" | "canon" | "merge" | "retract"; mergeIntoEntityId?: string;
}) {
  return mutate(sql, q, "entity.triage", async (tx, c) => {
    const e = await readState(tx, c, q.entityId);
    if (!e || e.standing === "retired" || e.standing === "canon") throw new Error("Not a provisional or established entity");
    const rev = (s: EntityState) => revision(c, s);
    const removing = q.action === "merge" || q.action === "retract";
    const links = removing ? await entityTombstone(tx, c, e.entityId) : undefined;
    const edges = removing ? await attachedRelations(tx, c, e.entityId) : [];
    if (q.action === "merge") {
      const target = q.mergeIntoEntityId && await readState(tx, c, q.mergeIntoEntityId);
      if (!target || target.entityId === e.entityId || target.kind !== e.kind) throw new Error("Invalid merge target");
      const aliases: EraAlias[] = [...target.aliases, ...e.aliases, { alias: e.canonicalName, kind: "nickname", knownByScope: "public" }];
      if (e.humanHandle) aliases.push({ alias: e.humanHandle, kind: "handle", knownByScope: "public" });
      const replace = (id: string) => id === e.entityId ? target.entityId : id;
      const children = await tx`SELECT state_json FROM (${effective(tx, c)}) v
        WHERE parent_entity_id=${e.entityId} AND NOT deleted LIMIT 201`;
      if (children.length > 200) throw new Error("Merge exceeds one revision batch");
      const moved = children.map(({ state_json: child }) => {
        const p = child.physicalParent;
        return rev({ ...child, physicalParent: { ...p,
          [p.mode === "inside" ? "parentEntityId" : p.mode === "upon" ? "surfaceEntityId" : "hostEntityId"]: target.entityId } });
      });
      return { before: { ...links?.before, relations: edges }, after: { ...links?.after,
        relations: edges.map(x => ({ ...x, fromEntityId: replace(x.fromEntityId), toEntityId: replace(x.toEntityId) })),
        revisions: [rev({ ...target, aliases }), rev({ ...e, deleted: true, mergedIntoEntityId: target.entityId }), ...moved],
      } };
    }
    if (q.action === "canon" && e.standing !== "established") throw new Error("Establish first");
    const next: EntityState = q.action === "retract" ? { ...e, deleted: true }
      : { ...e, standing: q.action === "canon" ? "canon" : "established" };
    return { before: { ...links?.before, relations: edges }, after: { ...links?.after, revisions: [rev(next)],
      relations: edges.map(edge => ({ ...edge, deleted: true })) } };
  });
}

export async function getCompetenceEnvelope(sql: Database, q: Scope & { entityId: string }) {
  const cut = await readCut(sql, q);
  const entity = await readState(sql, cut, q.entityId);
  return entity && competenceAt(sql, cut, entity);
}
async function competenceAt(sql: Database, cut: Cut, entity: EntityState): Promise<CompetenceEnvelope | undefined> {
  const [seat] = await sql`WITH l AS (${lineage(sql, cut)}) SELECT competence_envelope,deleted
    FROM rpe_v5.rpe_cast_seat_config s JOIN l USING(branch_id)
    WHERE world_id=${cut.worldId} AND actor_id=${entity.entityId} AND state_seq<=l.max_seq
    ORDER BY l.ord DESC,state_seq DESC LIMIT 1`;
  const base = seat && !seat.deleted && kernelValidators.competenceEnvelope.check(seat.competence_envelope)
    ? seat.competence_envelope as CompetenceEnvelope : entity.competence;
  const grants = await listAuthorityGrantsForActor(sql, cut, entity.entityId);
  if (!grants.length) return base;
  return { entityId: entity.entityId, backgroundLensIds: [], domains: {}, hardLimitations: [], ...base,
    authorityGrants: [...base?.authorityGrants ?? [], ...grants] };
}
type Tier = CompetenceEnvelope["domains"][string]["tier"];
export interface Affordance {
  domain: string; minimumTier: Tier; authority?: string; scopeEntityId?: string; activeBlueprintIds?: readonly string[];
}
export function evaluateCompetenceAffordance(envelope: CompetenceEnvelope | undefined, ask: Affordance) {
  const levels: Tier[] = ["untrained", "novice", "competent", "practitioner", "expert", "master"];
  const domain = envelope?.domains[ask.domain];
  const supported = domain?.basis.trim() && (domain.source === "tier0_bio" ||
    domain.blueprintId && ask.activeBlueprintIds?.includes(domain.blueprintId));
  const tier: Tier = supported && domain ? domain.tier : "untrained";
  const allowed = levels.includes(ask.minimumTier) && levels.indexOf(tier) >= levels.indexOf(ask.minimumTier) &&
    !envelope?.hardLimitations.includes(ask.domain) && (!ask.authority || matchesAuthorityGrant(envelope, ask.authority, ask.scopeEntityId));
  return { allowed, tier };
}

export function fencedImproviseEntity(sql: Database, q: WriteRequest & {
  entity: EntityState; claimSummary: string; userReference?: boolean; dramaticHinge?: boolean; requires?: Affordance;
}) {
  return mutate(sql, q, "entity.improvise", async (tx, c) => {
    const e = q.entity;
    if (e.deleted) throw new Error("Cannot improvise a deleted entity");
    const hit = await checkProtectedUnknowns(tx, { ...q, proposedName: e.canonicalName });
    if (hit.verdict === "LOCKED_UNKNOWN") throw new ProtectedUnknownLockedError(hit.lockId);
    const old = await readState(tx, c, e.entityId);
    if (old && (old.kind !== e.kind || old.canonicalName !== e.canonicalName || old.standing === "retired" || old.standing === "canon")) {
      throw new Error("Contradicts existing identity");
    }
    await checkIdentity(tx, c, e);
    const [conflict] = await tx`WITH l AS (${lineage(tx, c)})
      SELECT slug FROM (SELECT DISTINCT ON (slug) w.* FROM rpe_v5.rpe_wiki_article w JOIN l USING(branch_id)
        WHERE world_id=${c.worldId} AND state_seq<=max_seq ORDER BY slug,l.ord DESC,state_seq DESC) latest
        WHERE NOT deleted AND (lower(title)=lower(${e.canonicalName}) OR human_handle=${e.humanHandle ?? null})
        AND entity_id IS DISTINCT FROM ${e.entityId} LIMIT 1`;
    if (conflict) throw new Error("Already in canon");
    if (e.originBlueprintId) {
      const [active] = await tx`SELECT 1 FROM (${blueprintRows(tx,c,"archetype",{blueprintId:e.originBlueprintId})}) a
        WHERE entity_kind=${e.kind} LIMIT 1`;
      if (!active) throw new Error("Unknown blueprint archetype");
    }
    const state = old ?? e;
    if (q.requires && !evaluateCompetenceAffordance(await competenceAt(tx, c, state), q.requires).allowed) throw new Error("Insufficient competence");
    if (state.competence && !kernelValidators.competenceEnvelope.check(state.competence)) throw new Error("Invalid competence");
    await checkFootprint(tx, c, state);
    const appearances = (old?.appearances ?? 0) + 1;
    const established = old?.standing === "established" || appearances >= 2 || q.userReference || q.dramaticHinge;
    const proposal = established && old?.standing !== "established"
      ? { proposalId: crypto.randomUUID(), entityId: state.entityId } : undefined;
    return { before: { ...(proposal && { proposal: { ...proposal, remove: true } }) },
      after: { proposal, revisions: [revision(c, { ...state, appearances, createdAtTurnSeq: old?.createdAtTurnSeq ?? c.headTurnSeq,
        standing: established ? "established" : "provisional" })] } };
  });
}
