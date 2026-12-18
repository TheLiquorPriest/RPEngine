// 4.1.1 §4. Keep domain documents intact. Only indexed fields and the engine's own
// search, tree and clock readings are derived here. Areas stay shared across realities.
import { chatSchedulesIn } from "../../engine/schedules";
import { clockRecorded } from "../blank";
import { awayTo, placeOfEntity } from "../../engine/scope";
import { isRecord, type JsonObject } from "../../shared/json";
import { otherDue, timeDue } from "../due";
import { inReality, sceneOf } from "../realities";
import { readingOf, refsOf, thingOf, wordsOf, type Thing } from "../search";
import type { Store } from "../store";
import type { Folded, StoreState } from "../types";
import { openScenePlaceOf, WORLD_STATE_DEFAULTS } from "../world-state";
import type { ProjectionData, TurnSpan, Word } from "./types";

export interface Member { id: string; name: string; person: string | null }
const object = (v: unknown): JsonObject => isRecord(v) ? v as JsonObject : {};
const text = (v: unknown) => typeof v === "string" ? v : null;

function postings(t: Thing): Word[] {
  if (t.gone) return [];
  const hits = new Map<string, Word>();
  function add(s: string, matched: string, name: boolean) {
    const words = wordsOf(s);
    const score = name ? words.length === 1 ? 4 : 3 : 1;
    for (const w of words) if ((hits.get(w)?.[1] ?? 0) < score) hits.set(w, [w, score, matched]);
  }
  t.names.forEach((s, i) => add(s, i ? "other name" : "name", true));
  for (const [kind, s] of t.said) add(s, kind, false);
  return [...hits.values()];
}

export function extract(store: Store, folded: Folded, members: Member[]): ProjectionData[] {
  const head = folded.state;
  return [sceneOf(head), ...Object.keys(head.others ?? {})].map(reality => {
    const state = inReality(head, reality)!;
    const { world, areas, others, marks, facts, touched, ...rest } = state;
    const residual = { marks: { ...marks }, facts: { ...facts }, touched: { ...touched } };
    const roots = ["world", "groups", "elsewhere"];
    const rootData = Object.fromEntries(Object.entries(residual).map(([kind, bucket]) => {
      const entries = roots.flatMap(ref => ref in bucket ? [[ref, bucket[ref]]] : []);
      for (const ref of roots) delete bucket[ref];
      return [kind, Object.fromEntries(entries)];
    }));
    const r = readingOf(state, store.env);
    if (!r) throw new Error(`Missing world revision ${world.revision}`);
    const view = store.viewOf(state);
    // Browse follows the sorted tree. Places follows declaration order with
    // each parent's children immediately after it (places/read.ts).
    const walk = new Map<string, { walk: number; end: number; place: string | null }>();
    function visit(ref: string, place: string | null = null) {
      const position = { walk: walk.size, end: 0, place };
      walk.set(ref, position);
      for (const child of view.projectionLevel(ref)?.children ?? []) visit(child, ref.startsWith("place:") ? ref : place);
      position.end = walk.size;
    }
    visit("world");
    const children = new Map<string | undefined, string[]>();
    for (const [id, def] of Object.entries(r.world.places)) {
      const parent = def.parent !== undefined && Object.hasOwn(r.world.places, def.parent) ? def.parent : undefined;
      let list = children.get(parent);
      if (!list) children.set(parent, list = []);
      list.push(id);
    }
    const order = new Map<string, number>();
    function places(parent?: string) {
      for (const id of children.get(parent) ?? []) {
        order.set(id, order.size);
        places(id);
      }
    }
    places();
    const fragments = { ...areas };
    for (const area of ["cast", "story"]) {
      const part = fragments[area];
      if (part && isRecord(part.items)) fragments[area] = { ...part, items: {} };
    }
    const from = world.clock, to = from + WORLD_STATE_DEFAULTS.dueAhead;
    const data: ProjectionData = {
      reality, scene: state === head, revision: world.revision, clock: from,
      otherRefs: "", context: JSON.stringify({ ...rest, ...rootData, world: { ...world, entities: {} }, ...(areas && { areas: fragments }) }),
      tree: JSON.stringify({ notable: store.viewOptions.notable, scene: openScenePlaceOf(view), threads: view.threads(), roots: ["world", "groups", "elsewhere"].map(ref => view.projectionLevel(ref)).filter(Boolean) }),
      missed: JSON.stringify(folded.notApplied.map(n => n.change)), span: null,
      entities: [], relations: [], story: [], cast: [], elapsed: [],
      due: otherDue(store, view.context, state, view, from, to, true),
      slots: timeDue(store, true).due(state, { from, to }, null, Infinity).items,
    };
    for (const ref of refsOf(r)) {
      const t = thingOf(r, ref)!;
      const id = ref.slice(ref.indexOf(":") + 1);
      const entity = ref.startsWith("entity:") ? world.entities[id] : undefined;
      const doc = entity ?? r.world.places[id]!;
      const holder = entity?.relations.find(rel => rel.type === "in" || rel.type === "on")?.to ?? null;
      const place = entity ? placeOfEntity(world, id) : r.world.places[id]?.parent ?? null;
      const standing = text(doc.fields.standing) ?? state.facts[ref]?.findLast(f => !f.replacedBy)?.standing ?? null;
      const provenance = JSON.stringify({ marks: marks[ref], facts: facts[ref], touched: touched[ref] });
      for (const bucket of Object.values(residual)) delete bucket[ref];
      const level = view.projectionLevel(ref);
      const above = walk.get(ref)?.place;
      data.entities.push({
        id, ref, provenance, kind: entity?.kind ?? "place", name: doc.name, holder, place, standing,
        summary: text(doc.fields.description) ?? "", doc, search: t, words: postings(t), ord: data.entities.length,
        category: t.kind, level: level ? JSON.stringify({ ...level, ...walk.get(ref),
          sort: level.kind === "place" ? "place" : level.category, placeOrder: entity ? undefined : order.get(id),
          browse: { place: above ?? null, placeName: above ? view.nameOf(above) : null,
            whereName: level.parent ? view.nameOf(level.parent) : null, away: awayTo(entity), tier: entity?.tier ?? null },
          tier: entity?.tier }) : null
      });
      entity?.relations.forEach((rel, i) => data.relations.push({
        id: JSON.stringify([id, i]), kind: rel.type, from: id, to: rel.to, label: text(rel.fields?.label) ?? rel.type, doc: rel,
      }));
    }
    data.otherRefs = JSON.stringify(residual);
    const quest = object(areas?.quest);
    for (const [id, q] of Object.entries({ ...r.world.tracks, ...object(quest.quests) })) {
      const doc = object(q);
      const name = text(doc.name) ?? text(doc.label) ?? id;
      const summary = text(doc.objective) ?? "";
      const ref = "quest:" + id;
      const search: Thing = { ref, name, what: "quest", kind: "thing", names: [name], said: [["objective", summary]], gone: false };
      data.entities.push({
        id, ref, doc: { ...doc, mark: object(quest.marks)[id] ?? null, stage: world.tracks[id]?.stage ?? null },
        kind: "quest", name, holder: text(doc.owner), place: null, standing: text(doc.status), summary, category: "quest",
        ord: data.entities.length, words: postings(search), search, level: null
      });
    }
    for (const [itemId, raw] of Object.entries(object(areas?.story?.items))) {
      const doc = object(raw), fields = object(doc.fields);
      const kind = text(doc.part) ?? "";
      data.story.push({
        itemId, kind, sceneId: kind === "scene" ? itemId : text(fields.scene),
        status: doc.dropped ? "dropped" : doc.closedBy != null ? "closed" : text(fields.status) ?? "open",
        ord: data.story.length, doc
      });
    }
    const items = object(areas?.cast?.items);
    const byId = new Map(members.map(m => [m.id, m]));
    for (const id of Object.keys(items)) if (!byId.has(id)) byId.set(id, { id, name: world.entities[id]?.name ?? id, person: world.entities[id] ? id : null });
    for (const { id, name, person } of byId.values()) {
      const e = person ? world.entities[person] : undefined;
      data.cast.push({
        characterId: id, name, personId: person, location: person ? placeOfEntity(world, person) : null,
        standing: text(e?.fields.standing), doc: object(items[id])
      });
    }
    return data;
  });
}

// A turn's elapsed span belongs to the start of its original path. Keep the
// bounded first page and exactly the start metadata needed to render it. A
// larger custom page or a rebased turn is read by the original turn reader.
export function elapsed(store: Store, turn: string, start: StoreState, end: StoreState, data: ProjectionData) {
  const from = start.world.clock, to = end.world.clock;
  const doc = store.env.worlds(start.world.revision);
  if (!doc) return;
  const limit = 50;
  const listing = timeDue(store).due(start, { from, to }, null, limit);
  const names: Record<string, string> = Object.create(null);
  for (const { who, what } of listing.items) {
    const ids = [...(who ?? [])];
    if (isRecord(what) && typeof what.to === "string") ids.push(what.to);
    for (const id of ids) {
      const name = start.world.entities[id]?.name;
      if (name !== undefined) names[id] = name;
    }
  }
  const schedules = listing.items.length ? chatSchedulesIn(store.env.registry.context(doc, start.world)).map(s => s.id) : [];
  const span: TurnSpan = {
    turn, from, to, names, schedules, limit, more: listing.more, revision: start.world.revision,
    recorded: clockRecorded(start), place: placeOfEntity(start.world, doc.pov)
  };
  data.span = JSON.stringify(span);
  data.elapsed = listing.items;
}
