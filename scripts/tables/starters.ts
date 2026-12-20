// Overhaul §10.3. Verify source templates and the cross-references used
// when the kernel instantiates a first-party starter world.
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { ALL_FIRST_PARTY_BLUEPRINTS, defineBlueprint, FIRST_PARTY_BLUEPRINT_MAP,
  STARTER_WORLD_MANIFESTS, topologicalRanks } from "../../src/blueprints";
import { validateComponent } from "../../src/blueprints/sdk/store";
import { kernelValidators } from "../../src/kernel/types";
import { isRecord, type JsonObject } from "./types";

function unique(what: string, keys: string[]) {
  const seen = new Set<string>();
  for (const key of keys) {
    if (typeof key !== "string" || !key.trim() || seen.has(key)) throw new Error(what + " has an invalid or duplicate ID " + key);
    seen.add(key);
  }
  return seen;
}

export function checkTemplates(dir: string, files: string[]) {
  if (!files.length) throw new Error("No source templates found");
  for (const file of files) {
    const source: unknown = JSON.parse(readFileSync(join(dir, file), "utf8"));
    if (!isRecord(source) || source.schema !== "lre-template/v1" || source.id !== basename(file, ".json")
      || typeof source.name !== "string" || !source.name.trim() || !Number.isInteger(source.version)) {
      throw new Error("Invalid template header in " + file);
    }
    const records = (field: string) => {
      const group = source[field];
      if (!Array.isArray(group) || !group.length || !group.every(isRecord)) throw new Error(file + " needs " + field);
      const rows: JsonObject[] = group;
      const ids = unique(file + " " + field, rows.map(r => typeof r.id === "string" ? r.id : ""));
      return { ids, rows };
    };
    const places = records("places").ids;
    records("characters");
    records("items");
    if (!isRecord(source.start) || typeof source.start.place !== "string" || !places.has(source.start.place)) {
      throw new Error(file + " has an unknown starting place");
    }
    for (const route of records("routes").rows) {
      if (typeof route.from !== "string" || !places.has(route.from) || typeof route.to !== "string" || !places.has(route.to)) {
        throw new Error(file + " has an unknown route endpoint on " + route.id);
      }
    }
  }
}

export function checkStarters() {
  const starters = STARTER_WORLD_MANIFESTS;
  if (!starters.length) throw new Error("No starter worlds found");
  unique("Starters", starters.map(m => m.starterId));
  topologicalRanks(ALL_FIRST_PARTY_BLUEPRINTS.map(b => defineBlueprint(b)));
  for (const m of starters) {
    const id = m.starterId;
    const mounted = new Map(m.blueprintIds.map(key => {
      const bundle = FIRST_PARTY_BLUEPRINT_MAP.get(key);
      if (!bundle) throw new Error(id + " needs unavailable Blueprint " + key);
      return [key, bundle];
    }));
    if (mounted.size !== m.blueprintIds.length) throw new Error(id + " repeats a Blueprint");
    topologicalRanks([...mounted.values()]);
    const places = unique(id, m.initialPlaces.map(p => p.entity.entityId));
    const entities = unique(id, [...places, ...m.initialEntities.map(e => e.entityId)]);
    const people = new Set(m.initialEntities.filter(e => e.kind === "person").map(e => e.entityId));
    if (!m.title.trim() || !people.has(m.povEntityId) || !m.openings.length || !places.size ||
      !kernelValidators.worldSurfaceVoice.check(m.surfaceVoice) || !kernelValidators.sovereigntyProfile.check(m.defaultSovereignty)) {
      throw new Error(id + " has an invalid title, viewpoint, opening, voice or sovereignty profile");
    }
    unique(id, m.originLenses.map(l => JSON.stringify([l.entityId, l.lensId])));
    for (const lens of m.originLenses) if (!people.has(lens.entityId)) throw new Error(id + " has an invalid origin " + lens.lensId);
    unique(id, m.openings.map(o => o.openingId));
    for (const o of m.openings) {
      if (o.initialPlaceId && !places.has(o.initialPlaceId)) throw new Error(id + " has an invalid opening " + o.openingId);
    }
    unique(id, m.portals.map(p => p.portalId));
    for (const p of m.portals) {
      if (!places.has(p.fromPlaceId) || !places.has(p.toPlaceId) || !kernelValidators.portalPermeability.check(p.permeability)) {
        throw new Error(id + " has an invalid portal " + p.portalId);
      }
    }
    unique(id, m.initialComponents.map(c => JSON.stringify([c.blueprintId, c.entityId, c.componentId])));
    for (const c of m.initialComponents) {
      const bundle = mounted.get(c.blueprintId);
      if (!bundle || !entities.has(c.entityId)) throw new Error(id + " has an invalid component target " + c.componentId);
      validateComponent(bundle, c.componentId, c.data);
    }
  }
  return starters.length;
}
