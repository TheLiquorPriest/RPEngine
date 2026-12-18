// Who was on stage at a turn, and where (plan §7.3, §8.1, R-56): whoever the Author recorded in the open scene and whoever the state
// places in the scene's place; with no scene recorded, those the state places where the owner's character is; with neither, nobody,
// and the stage says it was not recorded. The first horizon entry's place is never used. The cast's facts count by it, the views an
// agent is given of the character it plays take its people, its place and its things as what is present, and what comes to mind is
// cued by them. Nothing is guessed from words but the scene's place, which is found the way the space pack finds a place named in
// play (`findPlaces`). The same scene names the stretch of the chat an agent can ask for as `scene` (`chat:history[scene]`). The cast's
// facts of what waits for a character's own agent read which scene each turn was played in and which scenes are closed at a reading.
// A character's outline of what it perceived, and its own reading of it by scene (plan 3.2 §6.4), take the scene each turn lies in from
// one reading of the record (`scenesAcross`), since the cast may not read the story: by the scene's id alone, for a title is the story
// record's words, which are the omniscient side's and never reach the character.

import type { HistoryRange } from "../app/host-contracts";
import { isGone, kindIs } from "../engine/scope";
import { entitiesAt } from "../engine/whereabouts";
import { calendarOf, formatClock } from "../engine/calendar";
import { openScenePlaceOf, ownerPlaceOf, type Store, type StoreState, type UserStore } from "../store";
import { clockRecorded } from "../store/blank";
import { storyAt, type StoryAt } from "../story/path";
import { nameKey, openSceneOf, storySliceOf } from "../story/fold";
import type { ClosedScene } from "../cast/facts";
import { StoryRecord, type StoryItem } from "../story/record";
import { sliceOf as castSlice } from "../cast/fold";
import { charactersOf, chatLine } from "../cast/record";
import { personNamed } from "../cast/secrets";
import { findPlaces, PLACE_EVENT } from "../engine/places-in-play";
import { AWAY_FIELD, GONE_FIELD, placeOfEntity } from "../engine/scope";
import { canSeeField, canSeePlace, eventVisible } from "../engine/visibility";

import { isRecord } from "../shared/json";
import { sceneOf as realitySceneOf, STORE_OPS, type ChangeRow, type Folded } from "../store";
import { applyUnchecked, eventOf } from "../store/fold";
import { draft } from "../store/working";
import { STORY_OPS } from "../story/fold";
import { namesOf } from "../story/kit";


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
    const reality = realitySceneOf(state);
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
    if (visible && reality === realitySceneOf(state)) {
      for (const [id, name] of here) if (!next.has(id)) add(name, id);
      for (const [id, name] of next) if (!here.has(id)) add(name, id);
    }
    here = next;
  }
  if (!authored || scene?.closedBy === null) for (const name of endpoint) add(name);
  return [...seen.values()];
}

/** How a stage was read: from the open scene, from where the owner's character stands (no scene recorded), or not at all (neither). */
export const STAGE_READINGS = ["scene", "owner", "none"] as const;
export type StageHow = (typeof STAGE_READINGS)[number];

/** The stage at one reading: who is there by name, the place in words, the things there, and how it was read. */
export interface Stage {
  who: string[];
  /** In first participation order, including those who left. Absent for a head read. */
  participants?: readonly string[];
  /** Who the open scene's record names, the Author's own list (§7.3's "who was on stage"); none with no scene recorded. */
  named: string[];
  place: string | null;
  /** The names of what the state places at the place and on those present; none the state does not hold. */
  things: string[];
  how: StageHow;
  /** The story's date and time as the state left it there, as the world's calendar writes it; null where nobody set the clock. */
  time: string | null;
}

/**
 * Who a stage counts as on it for the cast's counts and the Turn page (plan §7.3): with a scene recorded, the Author's own list of who
 * is in it, never everyone the state places in its place (a place holds those through a wall); with none, who the state places where
 * the owner's character stands, for there is no list; with neither, nobody. Settlement also gets the turn's participants.
 */
export function countedOn(stage: Stage): Pick<Stage, "who" | "participants" | "how" | "place" | "time"> {
  return { who: stage.how === "scene" ? stage.named : stage.who, ...(stage.participants && { participants: stage.participants }), how: stage.how, place: stage.place, time: stage.time };
}

function sceneOf(record: StoryRecord): StoryItem | null {
  const scene = record.current("scene");
  return scene?.closedBy === null ? scene : null;
}

/** The stage from the open scene (if any) and the state the turn left: R-56. */
function stageOf(store: Store, state: StoreState, scene: StoryItem | null, people: ReturnType<typeof stagePeople>): Stage {
  const doc = store.env.worlds(state.world.revision);
  const time = doc !== undefined && clockRecorded(state) ? formatClock(calendarOf(doc), state.world.clock) : null;
  const words = scene?.fields.place;
  const recorded = typeof words === "string" && words.trim() !== "" ? words : null;
  const reg = store.env.registry;
  // The scene's place is the one the store finds for its record (an id the tree holds); the Author's words for a place the tree has no id for are found the way the
  // space pack finds a place named in play, nearest where the owner's character stands. With no scene, that place is where he stands.
  const view = doc && store.viewOf(state);
  // The store's place-only reading cannot place a scene by message. Do not borrow the location
  // of a different scene, or override the exact place reference the writer resolved.
  const same = scene && openSceneOf(storySliceOf(state))?.id === scene.id && !scene.fields.place_ref;
  const ref = view && (scene === null ? ownerPlaceOf(view) : same ? openScenePlaceOf(view) : null);
  const at = ref?.slice("place:".length) ?? stagePlace(store, state, scene);
  const roster = scene === null ? [] : presentNames(state, scene, at, people);
  const who = [...roster];
  if (at === null || !doc) return { who, named: roster, place: recorded, things: [], how: scene === null ? "none" : "scene", time };
  const named = new Set(who.map(nameKey));
  for (const [id, said] of company(store, state, at)) {
    const { name } = people(said, id);
    if (named.has(nameKey(name))) continue;
    named.add(nameKey(name));
    who.push(name);
  }
  const things: string[] = [];
  for (const id of entitiesAt(state.world, at)) {
    const e = state.world.entities[id];
    if (e === undefined || isGone(state.world, id)) continue;
    if (!kindIs(reg, doc, e.kind, "person")) things.push(e.name);
  }
  const place = recorded ?? doc.places[at]?.name ?? null;
  return { who, named: roster, place, things, how: scene !== null ? "scene" : who.length > 0 ? "owner" : "none", time };
}

/** Maximum per-store cached `scenesOf` / `stagesAt` entries before evicting the least recently used. */
const STAGE_CACHE_LIMIT = 4096;

interface StageMemo {
  epoch: number;
  scenes: Map<string, SceneRef | null>;
  stages: Map<string, Stage>;
}

const stageMemos = new WeakMap<Store, StageMemo>();

function stageMemo(store: Store): StageMemo {
  const existing = stageMemos.get(store);
  if (existing !== undefined && existing.epoch === store.cacheEpoch) return existing;
  const fresh: StageMemo = { epoch: store.cacheEpoch, scenes: new Map(), stages: new Map() };
  stageMemos.set(store, fresh);
  return fresh;
}

function getBounded<V>(map: Map<string, V>, key: string): V | undefined {
  if (!map.has(key)) return undefined;
  const value = map.get(key) as V;
  map.delete(key);
  map.set(key, value);
  return value;
}

function putBounded<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > STAGE_CACHE_LIMIT) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

function cloneStage(stage: Stage): Stage {
  return { ...stage, who: [...stage.who], named: [...stage.named], things: [...stage.things], ...(stage.participants && { participants: [...stage.participants] }) };
}

function cloneSceneRef(ref: SceneRef | null): SceneRef | null {
  return ref === null ? null : { ...ref };
}

function playedStage(store: Store, u: UserStore, line: StoryAt, turn: string): Stage | null {
  const row = u.turn(turn);
  const reply = line.replyOf(turn);
  if (!row || (row.chat !== line.chat && reply === null)) return null;
  // The shared line can extend beyond this reading. A scene tied to a later first message
  // must not become current just because that message has since been saved.
  const at: StoryAt = {
    ...line,
    turn,
    number(message) {
      const index = line.number(message);
      return index !== null && reply !== null && index > reply ? null : index;
    },
  };
  const shown = reply === null ? null : at.messages[reply];
  // Both cuts follow the same swipe. The start includes changes placed before this reply.
  const node = shown?.turn === turn && shown.own === false ? shown.node ?? undefined : undefined;
  const end = u.stateAt(turn, node);
  const start = () => u.startOf(turn, node).state;
  const people = stagePeople(store, u, at.chat, end.state);
  const stage = stageOf(store, end.state, sceneOf(new StoryRecord(at, storySliceOf(end.state))), people);
  stage.participants = participantsIn(store, u, at, turn, end, start, people, countedOn(stage).who);
  return stage;
}

/** The stage at one reading of the chat: at `turn`, or at its head when null; a chat the store does not hold has none. */
export function stageAt(store: Store, user: string, chat: string, turn: string | null): Stage | null {
  const u = store.user(user);
  if (u.chat(chat) === null) return null;
  if (turn !== null) {
    const memo = stageMemo(store);
    const key = `${u.stateKey(chat, turn)}\u0000${u.pathStamp(chat)}`;
    const hit = getBounded(memo.stages, key);
    if (hit !== undefined) return cloneStage(hit);
    const stage = playedStage(store, u, storyAt(u, chat, turn), turn);
    if (!stage) return null;
    putBounded(memo.stages, key, cloneStage(stage));
    return stage;
  }
  const state = u.projectedHead(chat).state;
  return stageOf(store, state, sceneOf(new StoryRecord(storyAt(u, chat, null), storySliceOf(state))), stagePeople(store, u, chat, state));
}

/** The name of the stretch that is the part of the open scene the prompt's window holds (`chat:history[scene-window]`, plan 3.2 §6.6). */
export const SCENE_WINDOW = "scene-window";

/**
 * The stretches of a chat RPE names for agents (`ChatInfo.ranges`): `scene`, from the first message of the scene the story record
 * holds open at `turn`'s own reading (the chat's head for null) to the end of that line's messages, so a swipe's scene is the one its
 * parent left and never one the replaced attempt opened; and `scene-window`, the part of it the prompt held: from `kept`, the first
 * message that prompt's window kept, where that lies inside the scene, and the whole scene where the window cut nothing (null) or
 * cut before it; and always from the first message the prompt holds, so past the messages he hid at that start (a hidden message is
 * never in the prompt, and an agent is not handed one it may not read). None while no scene is open, or for a scene whose start the
 * record cannot place.
 */
export function namedStretches(store: Store, user: string, chat: string, turn: string | null, kept: string | null = null): Record<string, HistoryRange> {
  if (store.user(user).chat(chat) === null) return {};
  const record = StoryRecord.read(store, user, storyAt(store.user(user), chat, turn));
  const scene = record.current("scene");
  const from = scene === null || scene.closedBy !== null ? null : record.startOf(scene);
  if (from === null) return {};
  const to = record.at.messages.length;
  const keptAt = kept === null ? null : record.numberOf(kept);
  let held = keptAt === null ? from : Math.min(Math.max(from, keptAt), to);
  while (held < to && record.at.messages[held]?.hidden === true) held++;
  return { scene: { from, to }, [SCENE_WINDOW]: { from: held, to } };
}

/**
 * The stage at each of `turns`, each read from the state the store folded at that turn, laid over the line of the deepest one so the
 * line's messages are worked out once. A turn asked for that its own reading does not hold (one the store has no line to) is left out.
 * `out` holds what an earlier attempt at the same read found, and gains each turn as it is read: a read made again after a fold was
 * refused (`Store.afar`) goes on from the turn it stopped at, what it read before not folded again.
 */
export function stagesAt(store: Store, user: string, chat: string, turns: readonly string[], out = new Map<string, Stage>()): Map<string, Stage> {
  const u = store.user(user);
  if (u.chat(chat) === null) return out;
  const memo = stageMemo(store);
  const stamp = u.pathStamp(chat);
  const left = new Set(turns.filter((t) => !out.has(t)));
  for (const deepest of [...turns].reverse()) {
    if (!left.has(deepest)) continue;
    const at = storyAt(u, chat, deepest);
    for (const turn of at.turns) {
      if (!left.delete(turn)) continue;
      const key = `${u.stateKey(chat, turn)}\u0000${stamp}`;
      const hit = getBounded(memo.stages, key);
      if (hit !== undefined) {
        out.set(turn, cloneStage(hit));
        continue;
      }
      const stage = playedStage(store, u, at, turn);
      if (!stage) continue;
      putBounded(memo.stages, key, cloneStage(stage));
      out.set(turn, stage);
    }
    left.delete(deepest);
  }
  return out;
}

/** Async off-thread version of `stagesAt`: lifts progress across `store.afar` retries and reuses the per-store stage memo cache. */
export async function stagesAtOffThread(store: Store, user: string, chat: string, turns: readonly string[]): Promise<Map<string, Stage>> {
  const out = new Map<string, Stage>();
  await store.afar(() => stagesAt(store, user, chat, turns, out));
  return out;
}

/** A scene as the cast's facts name it: its id, and its title as the Author wrote it (null: none). */
export interface SceneRef {
  id: string;
  title: string | null;
}

function sceneRef(scene: { id: string; fields: Readonly<Record<string, unknown>> }): SceneRef {
  const title = scene.fields.title;
  return { id: scene.id, title: typeof title === "string" && title.trim() !== "" ? title : null };
}

/**
 * The scene each of `turns` was played in, read from the state the store folded at that turn as `stagesAt` reads it: the scene the record
 * holds open there, or the one that turn closed; null for a turn played in none. A turn its own reading does not hold is left out.
 * `out`, as `stagesAt`'s: what an earlier attempt at the same read found, its turns not read again.
 */
export function scenesOf(store: Store, user: string, chat: string, turns: readonly string[], out = new Map<string, SceneRef | null>()): Map<string, SceneRef | null> {
  const u = store.user(user);
  if (u.chat(chat) === null) return out;
  const memo = stageMemo(store);
  const stamp = u.pathStamp(chat);
  const left = new Set(turns.filter((t) => !out.has(t)));
  for (const deepest of [...turns].reverse()) {
    if (!left.has(deepest)) continue;
    const at = storyAt(u, chat, deepest);
    for (const turn of at.turns) {
      if (!left.delete(turn)) continue;
      const key = `${u.foldKey(turn)}\u0000${chat}\u0000${stamp}`;
      if (memo.scenes.has(key)) {
        out.set(turn, cloneSceneRef(getBounded(memo.scenes, key) ?? null));
        continue;
      }
      const scene = new StoryRecord(at, storySliceOf(u.stateAt(turn).state)).current("scene");
      const ref = scene === null || (scene.closedBy !== null && scene.closedBy !== turn) ? null : sceneRef(scene);
      putBounded(memo.scenes, key, cloneSceneRef(ref));
      out.set(turn, ref);
    }
    left.delete(deepest);
  }
  return out;
}

/** Async off-thread version of `scenesOf`: lifts progress across `store.afar` retries and reuses the per-store scene memo cache. */
export async function scenesOfOffThread(store: Store, user: string, chat: string, turns: readonly string[]): Promise<Map<string, SceneRef | null>> {
  const out = new Map<string, SceneRef | null>();
  await store.afar(() => scenesOf(store, user, chat, turns, out));
  return out;
}

/** The scenes the story record holds closed at a reading of the chat (at `turn`, with what it has recorded; at the head for null), by id. */
export function closedScenesAt(store: Store, user: string, chat: string, turn: string | null): Map<string, SceneRef> {
  const u = store.user(user);
  if (u.chat(chat) === null) return new Map();
  const record = StoryRecord.read(store, user, storyAt(u, chat, turn));
  return new Map(record.of("scene").flatMap((scene) => (scene.closedBy === null ? [] : [[scene.id, sceneRef(scene)] as const])));
}

/**
 * The scenes `turn`'s own writes closed, as the story record stands at that turn: each with its title, who was in it as its `who`
 * names them, and the ids of the beats lying in it (a beat's message within the scene's span of messages). A turn whose reply is not
 * saved yet counts as after the last message, as the story's query places it: a scene it opened starts there, and one it closed and
 * that ran to the last message reaches there, so the beats it wrote lie in it. None for a chat the store does not hold.
 */
export function scenesClosedIn(store: Store, user: string, chat: string, turn: string): ClosedScene[] {
  const u = store.user(user);
  if (u.chat(chat) === null) return [];
  const record = StoryRecord.read(store, user, storyAt(u, chat, turn));
  const after = record.at.messages.length;
  const unsaved = record.at.replyOf(turn) === null;
  const spans = record.spans("scene");
  const beats = record.of("beat");
  return record.of("scene").flatMap((scene) => {
    if (scene.closedBy !== turn) return [];
    const span = spans.get(scene.id);
    const from = span?.from ?? after;
    const to = span?.to === null || span?.to === undefined || (unsaved && span.to === after - 1) ? after : span.to;
    const who = Array.isArray(scene.fields.who) ? scene.fields.who.filter((w): w is string => typeof w === "string") : [];
    const lying = beats.filter((b) => {
      const at = record.beatAt(b) ?? after;
      return at >= from && at <= to;
    });
    return [{ ...sceneRef(scene), who, beats: lying.map((b) => b.id) }];
  });
}

/**
 * The scene each of `turns` lies in as the story record stands at one reading of the chat (at `at`, with what it has recorded; at the
 * head for null), by its id: the scene whose messages hold the turn's reply, the one that starts later where two do; for a turn whose
 * reply is not saved yet, the scene the record holds open. Null for a turn in none. It reads the record once, where `scenesOf` reads each
 * turn's own state: what a long list is laid out and read by (a character's outline of what it perceived, `self_read` by scene), never
 * what a rule counts by. It gives no title: what it is read for is the character's own, and a scene's title is the story record's words
 * (the Author's account of what happened in it), which the character's reads never hold.
 */
export function scenesAcross(store: Store, user: string, chat: string, at: string | null, turns: readonly string[]): Map<string, string | null> {
  const out = new Map<string, string | null>();
  const u = store.user(user);
  if (u.chat(chat) === null) return out;
  const record = StoryRecord.read(store, user, storyAt(u, chat, at));
  const spans = [...record.spans("scene")].flatMap(([id, span]) => {
    const scene = record.items.get(id);
    return scene === undefined || span.from === null ? [] : [{ scene, from: span.from, to: span.to ?? span.from }];
  });
  const open = record.current("scene");
  for (const turn of turns) {
    const reply = record.at.replyOf(turn);
    const scene = reply === null ? (open !== null && open.closedBy === null ? open : null) : (spans.filter((s) => s.from <= reply && reply <= s.to).sort((a, b) => b.from - a.from)[0]?.scene ?? null);
    out.set(turn, scene === null ? null : scene.id);
  }
  return out;
}

/** What a stage puts in mind for what comes to a character's mind: its place and the things there, by name. */
export function stageCues(stage: Stage): string[] {
  return [...(stage.place === null ? [] : [stage.place]), ...stage.things];
}

const wordsOf = (text: string): string => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

/**
 * The people, places and things of the world that `texts` name (R-144), by their ids and by their words as whole words: the moment an
 * agent was handed, its task and the message that continues it. Code matches names and ids; it never reads what the text means.
 */
export function namedIn(store: Store, user: string, chat: string, turn: string | null, texts: readonly string[]): string[] {
  const u = store.user(user);
  if (u.chat(chat) === null) return [];
  const world = (turn === null ? u.projectedHead(chat) : u.stateAt(turn)).state.world;
  const doc = store.env.worlds(world.revision);
  const said = wordsOf(texts.join(" "));
  if (doc === undefined || said.trim() === "") return [];
  const names = (id: string, name: string): boolean => [name, id].some((w) => wordsOf(w).trim() !== "" && said.includes(wordsOf(w)));
  const out = new Set<string>();
  for (const [id, e] of Object.entries(world.entities)) if (!isGone(world, id) && names(id, e.name)) out.add(e.name);
  for (const [id, p] of Object.entries(doc.places)) if (names(id, p.name)) out.add(p.name);
  return [...out];
}
