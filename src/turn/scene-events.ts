// §5.5. The stage reads attendance from the fold. The spectator feed indexes
// only independently attested scene evidence and never feeds the stage.
export { appendScene, type SceneAdmission, type SceneCut, type SceneMark } from "./scene-events/record";
export type { SceneContext, SceneSource } from "./scene-events/sources";
import { sliceOf as castSlice } from "../cast/fold";
import { charactersOf, chatLine } from "../cast/record";
import { personNamed } from "../cast/secrets";
import { findPlaces, PLACE_EVENT } from "../engine/places-in-play";
import { AWAY_FIELD, GONE_FIELD, isGone, kindIs, placeOfEntity } from "../engine/scope";
import { canSeeField, canSeePlace, eventVisible } from "../engine/visibility";
import { entitiesAt } from "../engine/whereabouts";
import { isRecord } from "../shared/json";
import { sceneOf, STORE_OPS, type ChangeRow, type Folded, type Store, type StoreState, type UserStore } from "../store";
import { applyUnchecked, eventOf } from "../store/fold";
import { draft } from "../store/working";
import { nameKey, STORY_OPS, storySliceOf } from "../story/fold";
import { namesOf } from "../story/kit";
import type { StoryAt } from "../story/path";
import { StoryRecord, type StoryItem } from "../story/record";

/** Only bindings present in this fold can join a scene name or cast id to a moving person. */
export function stagePeople(store: Store, u: UserStore, chat: string, state: StoreState) {
  const items = castSlice(state.areas).items;
  const chats = Object.keys(items).length === 0 ? [] : chatLine(u, chat);
  const cast = chats.length === 0 ? [] : charactersOf(store.db, u.id, chats).filter((c) => Object.hasOwn(items, c.id));
  const doc = store.env.worlds(state.world.revision);
  const ctx = doc && store.env.registry.context(doc, state.world);
  const byPerson = new Map(cast.flatMap((c) => c.person === null ? [] : [[c.person, c] as const]));
  const byName = new Map(cast.map((c) => [nameKey(c.name), c]));
  const byId = new Map(cast.map((c) => [c.id, c]));
  const resolved = new Map<string, string | null>();
  function resolve(said: string, entity?: string) {
    const named = byId.get(said.trim()) ?? byName.get(nameKey(said));
    const lookup = named?.name ?? said.trim();
    if (ctx && entity === undefined && !named?.person && !resolved.has(lookup)) {
      const found = personNamed(ctx, lookup);
      resolved.set(lookup, "id" in found ? found.id : null);
    }
    const id = entity ?? named?.person ?? resolved.get(lookup) ?? null;
    const character = (id === null ? undefined : byPerson.get(id)) ?? named;
    const name = character?.name ?? (id === null ? undefined : state.world.entities[id]?.name) ?? lookup;
    return { id, name, key: character?.id ?? (id === null ? "name:" + nameKey(name) : "entity:" + id) };
  }
  return resolve;
}

type People = ReturnType<typeof stagePeople>;

/** A named observer may be elsewhere. A subsequent move out takes them off the current roster. */
export function presentNames(state: StoreState, scene: StoryItem, place: string | null, people: People): string[] {
  const written = scene.rows.findLast((row) => row.value.who !== undefined)?.n;
  const present = new Map<string, string>();
  for (const said of namesOf(scene)) {
    const { id, key, name } = people(said);
    if (id !== null) {
      if (isGone(state.world, id)) continue;
      const marks = state.marks[`entity:${id}`];
      const moved = Math.max(marks?.place?.n ?? -1, marks?.in?.n ?? -1, marks?.on?.n ?? -1);
      if (place !== null && written !== undefined && moved >= written && placeOfEntity(state.world, id) !== place) continue;
    }
    if (name !== "") present.set(key, name);
  }
  return [...present.values()];
}

function relevant(c: ChangeRow): boolean {
  if (!c.applied || !isRecord(c.value)) return false;
  if (c.op === STORY_OPS.write || c.op === STORY_OPS.restore) return c.value.part === "scene";
  if (c.op === STORE_OPS.travel || c.op === STORE_OPS.realityOpen || c.op === STORE_OPS.realityScene || c.op === STORE_OPS.realityLink) return true;
  if (c.op === PLACE_EVENT) return true;
  const e = eventOf(c.op, c.value);
  if (e?.type === "set") return e.field === "place" || e.field === GONE_FIELD || e.field === AWAY_FIELD;
  if (e?.type === "link" || e?.type === "unlink") return e.rel === "in" || e.rel === "on";
  return e?.type === "spawn";
}

export function stagePlace(store: Store, state: StoreState, scene: Pick<StoryItem, "fields"> | null): string | null {
  const doc = store.env.worlds(state.world.revision);
  if (!doc) return null;
  const owner = placeOfEntity(state.world, doc.pov);
  if (scene === null) return owner;
  const ctx = store.env.registry.context(doc, state.world);
  const ref = scene.fields.place_ref;
  if (typeof ref === "string" && ref.startsWith("place:") && Object.hasOwn(ctx.world.places, ref.slice(6))) return ref.slice(6);
  const place = scene.fields.place;
  if (typeof place !== "string") return null;
  return findPlaces(ctx, place.replace(/^place:/, ""), owner === null ? {} : { near: owner })[0]?.id ?? null;
}

/** World evidence is restricted to visible people at this exact place, including people moving with a holder. */
export function company(store: Store, state: StoreState, place: string | null): Map<string, string> {
  const out = new Map<string, string>();
  const reg = store.env.registry;
  const base = store.env.worlds(state.world.revision);
  if (place === null || !base) return out;
  const doc = reg.context(base, state.world).world;
  if (!canSeePlace(reg, doc, state.world, doc.pov, place)) return out;
  for (const id of entitiesAt(state.world, place)) {
    const e = state.world.entities[id];
    if (id !== doc.pov && e && kindIs(reg, doc, e.kind, "person") && canSeeField(reg, doc, state.world, doc.pov, id, "place")) out.set(id, e.name);
  }
  return out;
}

/** Preserve first participation. With an authored roster, only actual transitions add unnamed people. */
export function participantsIn(store: Store, u: UserStore, at: StoryAt, turn: string, end: Folded, start: () => StoreState, people: People, endpoint: readonly string[]): string[] {
  const seen = new Map<string, string>();
  function add(said: string, id?: string): void {
    const p = people(said, id);
    if (p.name !== "" && !seen.has(p.key)) seen.set(p.key, p.name);
  }
  const missed = new Set(end.notApplied.map((m) => m.change));
  const changes = u.ownChanges([turn]).get(turn)?.filter((c) => !missed.has(c.id) && relevant(c)) ?? [];
  if (changes.length === 0) {
    for (const said of endpoint) add(said);
    return [...seen.values()];
  }
  const state = draft(start());
  const env = store.envOf(u.id);
  const n = (at.order.get(turn) ?? 0) + 1;
  const current = () => new StoryRecord(at, storySliceOf(state)).current("scene");
  const initial = current();
  let scene = initial?.closedBy === null ? initial : null;
  // The first scene may be recorded after the action. Use its location for those moves, never its later roster.
  const final = storySliceOf(end.state);
  const record = new StoryRecord(at, final);
  const first = record.of("scene").find((s) => s.opened === turn && s.fields.last === undefined && (s.fields.first === undefined || record.startOf(s) !== null));
  const authored = scene !== null || first !== undefined;
  const opened = first?.rows.find((row) => row.turn === turn && typeof row.value.place === "string");
  let place = stagePlace(store, state, scene ?? (first ? { fields: opened?.value ?? {} } : null));
  let here = company(store, state, place);
  if (scene) for (const name of presentNames(state, scene, place, people)) add(name);
  if (!authored) here.forEach(add);
  for (const c of changes) {
    const doc = env.worlds(state.world.revision);
    const event = eventOf(c.op, c.value);
    const reality = sceneOf(state);
    const visible = event === null || (doc && c.reality === reality && eventVisible(env.registry, doc, state.world, doc.pov, event));
    // This is a disposable draft of the accepted path. Reuse its reducers and skip every
    // refusal, including changes accepted on the original path that failed here.
    if (!applyUnchecked(env, state, [{ ...c, change: c.id, n }])[0]?.applied) continue;
    if (c.op === STORY_OPS.write || c.op === STORY_OPS.restore) {
      const active = current();
      if (!active || final.items[active.id]?.dropped || (active.closedBy !== null && active.closedBy !== turn)) continue;
      scene = active;
      place = stagePlace(store, state, scene);
      const listed = scene.rows.at(-1);
      const roster = listed?.turn === turn && listed.value.who !== undefined ? namesOf(scene) : presentNames(state, scene, place, people);
      for (const name of roster) add(name);
      if (scene.closedBy !== null) place = null;
      here = company(store, state, place);
      continue;
    }
    if (!authored) place = stagePlace(store, state, null);
    const next = company(store, state, place);
    if (visible && reality === sceneOf(state)) {
      for (const [id, name] of here) if (!next.has(id)) add(name, id);
      for (const [id, name] of next) if (!here.has(id)) add(name, id);
    }
    here = next;
  }
  if (!authored || scene?.closedBy === null) for (const name of endpoint) add(name);
  return [...seen.values()];
}
