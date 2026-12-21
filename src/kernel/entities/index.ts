// CORE §3.3 and §7.2. Identity, known aliases, bounded competence, canon checks and provisional triage.
import { blueprintRows } from "../cow/projections";
import { kernelValidators, matchesAuthorityGrant, type CompetenceEnvelope, type EraAlias, type KernelEntity } from "../types";
import { effective, entityPage, lineage, readState, readCut,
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
export function resolveKnownName(entity: KernelEntity, viewerSeatId: string, clockMs: number) {
  const valid = entity.aliases.filter(a => inEra(a, clockMs));
  return valid.find(a => a.knownBySeatIds?.includes(viewerSeatId))?.alias ??
    valid.find(a => a.knownByScope === "public")?.alias ?? entity.canonicalName;
}

export async function resolveAliasAtClock(sql: Database, q: Scope & {
  alias: string; clockMs: number; viewerSeatId?: string;
}) {
  const c = await readCut(sql, q);
  const rows = await sql`SELECT e.entity_id FROM (${effective(sql, c)}) e WHERE NOT deleted AND (
    lower(e.canonical_name)=lower(${q.alias}) OR lower(e.human_handle)=lower(${q.alias}) OR EXISTS (
      SELECT FROM jsonb_array_elements(e.state_json->'aliases') a WHERE lower(a->>'alias')=lower(${q.alias})
      AND coalesce((a->>'validFromClockMs')::float8,'-Infinity')<=${q.clockMs}
      AND coalesce((a->>'validUntilClockMs')::float8,'Infinity')>${q.clockMs}
      AND (${q.viewerSeatId == null} OR a->>'knownByScope'='public' OR a->'knownBySeatIds' ? ${q.viewerSeatId ?? ""})
    )) LIMIT 2`;
  if (rows.length > 1) throw new Error("Ambiguous alias");
  return rows[0]?.entity_id as string | undefined;
}

async function checkIdentity(sql: Database, c: Cut, e: EntityState) {
  const keys = [e.canonicalName, e.humanHandle, ...e.aliases.map(a => a.alias)].filter(x => !!x).map(x => x!.trim().toLowerCase());
  const [match] = await sql`SELECT entity_id FROM (${effective(sql, c)}) v WHERE NOT deleted
    AND entity_id<>${e.entityId} AND (lower(human_handle)=ANY(${keys}::text[]) OR
      (kind=${e.kind} AND (lower(canonical_name)=ANY(${keys}::text[]) OR EXISTS (
        SELECT FROM jsonb_array_elements(state_json->'aliases') a WHERE lower(a->>'alias')=ANY(${keys}::text[])))))
      LIMIT 1`;
  if (match) throw new Error("Identity already established");
}

export function upsertEntity(sql: Database, q: WriteRequest & { entity: EntityState }) {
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
    if (!e || e.standing === "canon") throw new Error("Not a provisional or established entity");
    const rev = (s: EntityState) => revision(c, s);
    const edges = q.action === "merge" || q.action === "retract"
      ? await relationsAt(tx, c, { rootEntityIds: [e.entityId], limit: 200 }, true) : [];
    if (edges.length === 200 && (await relationsAt(tx, c, { rootEntityIds: [e.entityId],
      cursor: edges[199].relationId, limit: 1 }, true)).length) throw new Error("Triage exceeds one revision batch");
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
      return { before: { relations: edges }, after: {
        relations: edges.map(x => ({ ...x, fromEntityId: replace(x.fromEntityId), toEntityId: replace(x.toEntityId) })),
        revisions: [rev({ ...target, aliases }), rev({ ...e, deleted: true, mergedIntoEntityId: target.entityId }), ...moved],
      } };
    }
    if (q.action === "canon" && e.standing !== "established") throw new Error("Establish first");
    const next: EntityState = q.action === "retract" ? { ...e, deleted: true }
      : { ...e, standing: q.action === "canon" ? "canon" : "established" };
    return { before: { relations: edges }, after: { revisions: [rev(next)],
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
    const hit = await checkProtectedUnknowns(tx, { ...q, proposedName: e.canonicalName });
    if (hit.verdict === "LOCKED_UNKNOWN") throw new ProtectedUnknownLockedError(hit.lockId);
    const old = await readState(tx, c, e.entityId);
    if (old && (old.kind !== e.kind || old.canonicalName !== e.canonicalName || old.standing === "canon")) {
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
