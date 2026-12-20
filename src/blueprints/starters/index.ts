// CORE §§2.1, 3.3, 9.1–9.2 and API ch. 2. World creation runs on the
// terminal plane. Only the server's prevalidated first-party registry supplies
// executable bundles. Forge presets select IDs and data, never guest source.
import { branch, commitKernelMutation, createOpening, createWorld, type EntityState } from "../../kernel/cow";
import { atomic, readCut, type Database } from "../../kernel/cow/read";
import { savePlaceFloorPlan, upsertPortal } from "../../kernel/spatial";
import type { WorldSurfaceVoice } from "../../kernel/types";
import { archetypeDelta, componentDelta, mountDelta, persistDeltas } from "../sdk/store";
import { topologicalRanks } from "../sdk/runtime";
import { defineBlueprint, type BlueprintBundle } from "../sdk/schema";
import { STARTER_WORLD_MANIFESTS, type StarterWorldManifest } from "./manifests";
export * from "./manifests";

export interface StarterWorldRequest {
  worldId: string;
  starterId: string;
  title?: string;
  surfaceVoice?: WorldSurfaceVoice;
  rphSessionId: string;
  availableBlueprints: readonly BlueprintBundle[];
  customStarter?: StarterWorldManifest;
  signal?: AbortSignal;
}

function select(m: StarterWorldManifest, registry: readonly BlueprintBundle[]) {
  const byId = new Map(registry.map(b => [b.id, b]));
  if (byId.size !== registry.length) throw new Error("Duplicate registered Blueprint");
  const selected = m.blueprintIds.map(id => {
    const bundle = byId.get(id);
    if (!bundle) throw new Error("Unavailable starter Blueprint " + id);
    return defineBlueprint(bundle);
  });
  const rank = topologicalRanks(selected);
  const ids = new Set([...m.initialEntities, ...m.initialPlaces.map(p => p.entity)].map(e => e.entityId));
  if (!m.initialEntities.some(e => e.entityId === m.povEntityId && e.kind === "person")) throw new Error("Missing viewpoint");
  const keys = new Set<string>();
  for (const c of m.initialComponents) {
    const key = JSON.stringify([c.blueprintId, c.entityId, c.componentId]);
    if (!ids.has(c.entityId) || !rank.has(c.blueprintId) || keys.has(key)) throw new Error("Invalid starter component");
    keys.add(key);
  }
  return selected.sort((a,b) => rank.get(a.id)! - rank.get(b.id)!);
}

// Resolve origins at creation, after any Forge edits. A preset can supply
// additional training or limitations alongside the chosen backgrounds.
function founders(m: StarterWorldManifest) {
  const people = new Set(m.initialEntities.filter(e => e.kind === "person").map(e => e.entityId));
  // The initial standing and the competence envelope must agree before
  // the first seat runs. The mount validates these rows in this transaction.
  const standing = new Map(m.initialComponents.filter(c=>c.blueprintId==="orgs" && c.componentId==="memberStanding")
    .map(c=>[c.entityId, (c.data as { authorities: string[] }).authorities]));
  const byActor = new Map<string, StarterWorldManifest["originLenses"]>();
  for (const lens of m.originLenses) {
    const list = byActor.get(lens.entityId) ?? [];
    if (!people.has(lens.entityId) || list.some(l => l.lensId === lens.lensId)) throw new Error("Invalid origin lens");
    list.push(lens);
    byActor.set(lens.entityId, list);
  }
  return m.initialEntities.map((e): EntityState => {
    if (e.kind !== "person") return e;
    const { entityId, competence } = e, origins = byActor.get(entityId) ?? [];
    const domains = Object.fromEntries(origins.map(l => [l.title,
      { tier: "competent" as const, source: "tier0_bio" as const, basis: l.background }]));
    return { ...e, attributes: { ...e.attributes, originLenses: origins, pov: entityId === m.povEntityId },
      competence: { hardLimitations: [], ...competence, entityId,
        authorityGrants: [...new Set([...(competence?.authorityGrants ?? []), ...(standing.get(entityId) ?? [])])],
        backgroundLensIds: [...new Set([...(competence?.backgroundLensIds ?? []), ...origins.map(l => l.lensId)])],
        domains: { ...domains, ...competence?.domains } } };
  });
}

export async function instantiateStarterWorld(sql: Database, q: StarterWorldRequest) {
  const m = q.customStarter ?? STARTER_WORLD_MANIFESTS.find(m => m.starterId === q.starterId);
  if (!m || m.starterId !== q.starterId) throw new Error("Unknown starter");
  const title = q.title ?? m.title, surfaceVoice = q.surfaceVoice ?? m.surfaceVoice;
  if (!title.trim() || !q.worldId.trim()) throw new Error("Missing world identity");
  const bundles = select(m, q.availableBlueprints);
  const { worldId, rphSessionId, signal } = q;
  const scope = { worldId, branchId: worldId + ":main", realityId: "r1", actorSeat: "owner", signal };
  return atomic(sql, async tx => {
    signal?.throwIfAborted();
    const main = await createWorld(tx, { worldId, rphSessionId, title, surfaceVoice, branchId: scope.branchId,
      defaultSovereignty: m.defaultSovereignty, initialClockMs: m.openings[0]?.initialClockMs });
    let head = await commitKernelMutation(tx, { ...scope, expectedHeadSeq: main.headSeq, opKind: "opening",
      entities: [...m.initialPlaces.map(p => p.entity), ...founders(m)] });
    for (const { entity, floorPlan } of m.initialPlaces) {
      head = await savePlaceFloorPlan(tx, { ...scope, expectedHeadSeq: head.headSeq, placeId: entity.entityId, plan: floorPlan });
    }
    for (const portal of m.portals) {
      head = await upsertPortal(tx, { ...scope, expectedHeadSeq: head.headSeq, portal });
    }
    for (const opening of m.openings) {
      if (opening.initialPlaceId && !m.initialPlaces.some(p => p.entity.entityId === opening.initialPlaceId))
        throw new Error("Invalid opening location");
      await createOpening(tx, { ...opening, worldId });
    }

    // One reversible mount per pack, including its opening components. A terminal
    // worker cannot dispatch a second depth-two worker or evaluate guest code.
    for (const b of bundles) {
      const cut = await readCut(tx, scope), seq = cut.seq + 1;
      const mount = mountDelta({ blueprintId: b.id, semver: b.semver, turnSeq: seq, updatedAt: Date.now(), bundle: b,
        granularity: b.defaultGranularity, ruleBindingPolicy: b.defaultRuleBindingPolicy,
        verbApprovalPolicies: {}, pausedHooks: [], enabled: true }, seq);
      const components = m.initialComponents.filter(c => c.blueprintId === b.id);
      await persistDeltas(tx, cut, scope, b, "blueprint.mount", [mount, ...b.archetypes.map(a => archetypeDelta(b, a)),
        ...components.map(c => componentDelta(b, cut, c.entityId, c.componentId, c.data))]);
    }
    signal?.throwIfAborted();
    return { ...await branch(tx, scope), title, surfaceVoice, realityId: scope.realityId, starterId: m.starterId,
      povEntityId: m.povEntityId };
  });
}
