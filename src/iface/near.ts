// Look before making (`4.01.md` §7.2, `4.01-means.md` §4.2, task 4.66 (a)): shared contract,
// local world/story/cast fallback search, and answer-line formatter for `near: true` (and the
// post-make near list) across `world_apply` (`spawn`, `place`, `stage`, `promise`, `fact`, `quest`),
// `story_record` (`canon`, `thread`, `future`, `arc`), and `cast_update` (`cast`, `base`, `history`,
// `knowledge`). Runs inside the `iface` zone so `iface`, `cast`, `story`, and `turn` share one
// shape without violating zone boundaries.

import type { AgentRef } from "../shared/host-contracts";
import type { JsonObject, JsonValue, Scope } from "rp-harness/contracts";
import { placeAliases } from "../engine/place-names";
import { playerKnows } from "../engine/player-events";
import { isGone, kindDef, placeOfEntity } from "../engine/scope";
import { canSeePlace } from "../engine/visibility";
import { ENSEMBLE_DEFINITION } from "../shared/cast-group";
import { hasOwn, isRecord } from "../shared/json";
import type { FoldEnv } from "../store/fold";
import type { StoreState } from "../store/types";
import type { Reply } from "./kit";
import { nearestOf } from "./reading";
import type { Lines } from "./texts";

/** Operations of `world_apply` that accept `near: true` (and carry the near list on make). `stage` (4.68) and `promise` (4.69) plug straight in. */
export const NEAR_WORLD_OPS: ReadonlySet<string> = new Set(["spawn", "place", "stage", "promise", "fact", "quest"]);

/** Operations of `story_record` that add items and accept `near: true`. */
export const NEAR_STORY_OPS: ReadonlySet<string> = new Set(["canon", "thread", "future", "arc"]);

/** Operations of `cast_update` that add a person or something of their past and accept `near: true`. */
export const NEAR_CAST_OPS: ReadonlySet<string> = new Set(["cast", "base", "history", "knowledge"]);

/** Default maximum bearing lines shown before summarizing overflow with `near_more`. */
export const DEFAULT_NEAR_BEAR_LIMIT = 12;

/** Maximum story-slice bearing hits retained per `localNearSearch` call, keeping `story_record` / post-make near lists tight and relevant. */
export const MAX_STORY_NEAR_BEARS = 10;

/** Something that already stands near the name and kind being made (`near_stands` / `near_found`). */
export interface NearStanding {
  id: string;
  name: string;
  what: string;
  where?: string;
  /** Which source holds it. */
  in: "world" | "lore" | "story" | "cast" | "chat";
  /** Tool call hint that opens it. */
  open?: string;
}

/** Something that bears on the thing without necessarily naming it (`near_bears`). */
export type NearBearing =
  | { kind: "lore"; id: string; title: string; why?: string; line: string; open?: string }
  | { kind: "story"; part: string; id?: string; line: string; open?: string }
  | { kind: "chat"; message: string | number; words: string; open?: string }
  | { kind: "world"; id: string; name: string; where?: string; line: string; open?: string };

/** What a `near` look asks for across the world, caller-visible lore, story record, and chat history. */
export interface NearAsk {
  scope: Scope;
  agent: AgentRef;
  /** The subject name or key/phrase being made or added. */
  name: string;
  /** The kind of record being made (e.g. `person`, `item`, `place`, `room`, `fact`, `quest`, `canon`, `thread`, `future`, `arc`, `cast`, `base`, `history`, `knowledge`). */
  kind: string;
  /** Place id where it would lie, when known. */
  placeId?: string;
  /** Place name where it would lie, when known. */
  placeName?: string;
  /** Extra descriptive words (value, text, objective, description) to aid bearing search. */
  words?: string;
  /** People named in the operation (owner, who, beside, by), for person-bound lore lookups. */
  people?: readonly string[];
  /** Current folded state (e.g. pre-write state or draft state) to search world/story/cast records against. */
  state?: StoreState;
  /** Read tool to name in `near_more`. */
  readTool?: string;
  /** Max bearing lines to include before reporting `more`. */
  limit?: number;
}

/** Result of a `near` look across all four sources. */
export interface NearResult {
  name: string;
  stands: NearStanding[];
  bears: NearBearing[];
  more: number;
  read: string;
  /** True when the chat's lore has entries that are not yet indexed (semantic/binding coverage incomplete). */
  loreUnindexed?: boolean;
  /** Plain explanation when unindexed lexical fallback was used. */
  loreNote?: string;
}

/** Host port wired by `src/turn/lane.ts` into engine, story, and cast tools so `near` reaches all four sources. */
export type NearLookPort = (ask: NearAsk) => Promise<NearResult>;

/** Whether a `world_apply` operation is a making operation eligible for `near` (for `place`, only when `what` is absent). */
export function isWorldMakingOp(op: string, args: JsonObject): boolean {
  if (!NEAR_WORLD_OPS.has(op)) return false;
  if (op === "place" && args.what !== undefined && args.what !== null && args.what !== "") return false;
  return true;
}

/** Whether a `world_apply` operation is a `near: true` look-only call. */
export function isWorldNearLook(op: string, args: JsonObject): boolean {
  return args.near === true && isWorldMakingOp(op, args);
}

/** Whether a `story_record` operation is eligible for `near` (adds an item without `id`). */
export function isStoryMakingOp(op: string, args: JsonObject): boolean {
  if (!NEAR_STORY_OPS.has(op)) return false;
  return args.id === undefined || args.id === null || args.id === "";
}

/** Whether a `story_record` operation is a `near: true` look-only call. */
export function isStoryNearLook(op: string, args: JsonObject): boolean {
  return args.near === true && isStoryMakingOp(op, args);
}

/** Whether a `cast_update` operation is eligible for `near` (adds a person or past item without `id`). */
export function isCastMakingOp(op: string, args: JsonObject): boolean {
  if (!NEAR_CAST_OPS.has(op)) return false;
  return args.id === undefined || args.id === null || args.id === "";
}

/** Whether a `cast_update` operation is a `near: true` look-only call. */
export function isCastNearLook(op: string, args: JsonObject): boolean {
  return args.near === true && isCastMakingOp(op, args);
}

/** Structured JSON payload for `near` in tool answer data. */
export function nearData(result: NearResult): JsonObject {
  return {
    name: result.name,
    stands: result.stands.map((s): JsonObject => ({
      id: s.id,
      name: s.name,
      what: s.what,
      in: s.in,
      ...(s.where !== undefined ? { where: s.where } : {}),
      ...(s.open !== undefined ? { open: s.open } : {}),
    })),
    bears: result.bears.map((b): JsonObject => {
      if (b.kind === "lore") return { kind: b.kind, id: b.id, title: b.title, ...(b.why !== undefined ? { why: b.why } : {}), line: b.line, ...(b.open !== undefined ? { open: b.open } : {}) };
      if (b.kind === "story") return { kind: b.kind, part: b.part, ...(b.id !== undefined ? { id: b.id } : {}), line: b.line, ...(b.open !== undefined ? { open: b.open } : {}) };
      if (b.kind === "chat") return { kind: b.kind, message: b.message, words: b.words, ...(b.open !== undefined ? { open: b.open } : {}) };
      return { kind: b.kind, id: b.id, name: b.name, ...(b.where !== undefined ? { where: b.where } : {}), line: b.line, ...(b.open !== undefined ? { open: b.open } : {}) };
    }),
    more: result.more,
    ...(result.loreUnindexed === true ? { lore_unindexed: true, ...(result.loreNote !== undefined ? { lore_note: result.loreNote } : {}) } : {}),
  };
}

/**
 * Renders a `NearResult` onto `reply` using the answers file's `near_*` lines (`engine-answers.md`,
 * `story-answers.md`, `cast-answers.md`), and returns its structured JSON payload.
 * When `nearOnly` is true, always emits `near_only` and emits `near_none` if nothing stood near or bore on it.
 * When `nearOnly` is false (post-make answer), emits lines only when anything stood near or bore on it.
 */
export function renderNear(reply: Reply, lines: Lines, result: NearResult, opts: { n?: number; op: string; nearOnly: boolean }): JsonObject {
  const { n, op, nearOnly } = opts;
  if (nearOnly) {
    reply.line("near_only", { ...(n !== undefined ? { n } : {}), op, name: result.name });
  }
  const hasAny = result.stands.length > 0 || result.bears.length > 0;
  if (!hasAny) {
    if (nearOnly) reply.line("near_none", { name: result.name });
    return nearData(result);
  }
  if (result.stands.length > 0) {
    const found = result.stands
      .map((s) => lines.line("near_found", { name: s.name, id: s.id, what: s.what, ...(s.where !== undefined ? { where: s.where } : {}) }) ?? `${s.name} [${s.id}] (${s.what})`)
      .join("; ");
    reply.line("near_stands", { name: result.name, one: result.stands.length === 1, found, same: true });
  }
  if (result.bears.length > 0) {
    reply.line("near_bears", { name: result.name });
    for (const b of result.bears) {
      if (b.kind === "lore") reply.line("near_lore", { id: b.id, title: b.title, ...(b.why !== undefined ? { why: b.why } : {}), line: b.line });
      else if (b.kind === "story") reply.line("near_story", { part: b.part, ...(b.id !== undefined ? { id: b.id } : {}), line: b.line });
      else if (b.kind === "chat") reply.line("near_chat", { message: String(b.message), words: b.words });
      else reply.line("near_world", { name: b.name, id: b.id, ...(b.where !== undefined ? { where: b.where } : {}), line: b.line });
    }
  }
  if (result.more > 0) {
    reply.line("near_more", { more: result.more, read: result.read });
  }
  return nearData(result);
}

// ---------------------------------------------------------------- local world & slice search (pure/iface-safe)

/** Common English stopwords excluded from `nearTokens()` so lexical overlap never floods on articles, pronouns, prepositions, or helper verbs. */
export const NEAR_STOPWORDS: ReadonlySet<string> = new Set([
  "the", "and", "for", "that", "with", "from", "this", "have", "has", "had",
  "was", "were", "are", "been", "being", "will", "would", "could", "should",
  "into", "onto", "upon", "over", "under", "about", "after", "before", "between",
  "through", "during", "without", "within", "along", "around", "behind", "beside",
  "near", "here", "there", "where", "when", "what", "which", "while", "who",
  "whom", "whose", "why", "how", "not", "but", "nor", "yet", "then", "than",
  "also", "just", "only", "very", "more", "most", "some", "any", "each", "every",
  "both", "all", "other", "such", "same", "too", "now", "out", "off", "down",
  "back", "away", "again", "still", "even", "well", "much", "many", "one", "two",
  "first", "last", "his", "her", "hers", "him", "she", "they", "them", "their",
  "theirs", "its", "our", "ours", "your", "yours", "you", "we", "us", "me",
  "my", "mine", "myself", "himself", "herself", "itself", "themselves", "does",
  "did", "doing", "done", "can", "may", "might", "must", "shall", "get", "got",
  "getting", "make", "made", "making", "say", "said", "says", "see", "saw",
  "seen", "come", "came", "go", "went", "gone", "going", "take", "took", "taken",
  "give", "gave", "given", "know", "knew", "known", "think", "thought", "look",
  "looked", "looking", "want", "wanted", "use", "used", "find", "found", "tell",
  "told", "ask", "asked", "seem", "seemed", "feel", "felt", "leave", "left",
  "keep", "kept", "let", "put", "set", "turn", "turned", "move", "moved",
  "stand", "stood", "sit", "sat", "in", "on", "at", "to", "of", "by", "as",
  "is", "be", "it", "or", "an", "if", "no", "so", "up", "do", "he", "am",
  "re", "ve", "ll", "don", "doesn", "didn", "won", "wouldn", "couldn", "shouldn",
]);

/** Distinct normalized lowercase content tokens of a phrase (excluding common English stopwords). */
export function nearTokens(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of text.toLowerCase().replace(/['’]s\b/g, "").split(/[^\p{L}\p{N}]+/u)) {
    if (token.length < 2 || NEAR_STOPWORDS.has(token) || seen.has(token)) continue;
    seen.add(token);
    out.push(token);
  }
  return out;
}

/** Case/whitespace-folded key for exact or near-name comparison. */
export function foldText(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Trims a snippet cleanly to at most `max` characters. */
export function clipLine(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

/** Whether two names are exact/substring/spelling-near matches. */
export function namesNear(needle: string, candidate: string, nearDistance = 0.25): boolean {
  const a = foldText(needle);
  const b = foldText(candidate);
  if (a === "" || b === "") return false;
  if (a === b) return true;
  if (a.length >= 3 && (b.includes(a) || a.includes(b))) return true;
  const hits = nearestOf(a, [b], { nearDistance });
  // `nearestOf` always returns candidates sorted; check actual edit distance bound for short/close names.
  if (hits.length === 0) return false;
  const maxEdits = Math.max(1, Math.floor(Math.max(a.length, b.length) * nearDistance));
  return editDistance(a, b) <= maxEdits;
}

function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > Math.max(a.length, b.length)) return Math.max(a.length, b.length);
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  const curr = new Array<number>(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min((prev[j] ?? 0) + 1, (curr[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j] ?? 0;
  }
  return prev[b.length] ?? 0;
}

const LIVED_PARTS: ReadonlySet<string> = new Set(["beat", "scene", "chapter"]);

/**
 * Searches the folded world state (entities, places, facts, quests) and the story slice in `state`
 * for standing namesakes and contextual bearings. Strictly respects caller visibility when `agent.plays`
 * is set. Used both as the world/story foundation of `src/turn/near.ts` and as a standalone fallback
 * when a tool runs without a host `NearLookPort`.
 */
export function localNearSearch(
  state: StoreState | null,
  env: FoldEnv,
  ask: NearAsk,
  opts: { nearDistance?: number; viewerEntityId?: string | null } = {},
): NearResult {
  const limit = ask.limit ?? DEFAULT_NEAR_BEAR_LIMIT;
  const nearDistance = opts.nearDistance ?? 0.25;
  const stands: NearStanding[] = [];
  const bears: NearBearing[] = [];
  const seenStand = new Set<string>();
  const seenBear = new Set<string>();

  const addStand = (s: NearStanding): void => {
    const key = `${s.in}:${s.id}`;
    if (seenStand.has(key)) return;
    seenStand.add(key);
    stands.push(s);
  };
  const addBear = (b: NearBearing): void => {
    const key = b.kind === "chat" ? `chat:${b.message}` : b.kind === "story" ? `story:${b.id ?? b.part}:${b.line}` : `${b.kind}:${b.id}`;
    if (seenBear.has(key)) return;
    seenBear.add(key);
    bears.push(b);
  };

  if (state === null) {
    return { name: ask.name, stands, bears, more: 0, read: ask.readTool ?? "world_search" };
  }

  const plays = ask.agent.plays;
  const isEnsemble = ask.agent.definition === ENSEMBLE_DEFINITION;
  const doc = env.worlds(state.world.revision);
  const world = doc !== undefined ? env.registry.context(doc, state.world).world : undefined;

  const viewerId = plays === undefined ? null : (opts.viewerEntityId ?? null);
  const maySeeEntity = (id: string): boolean => {
    if (plays === undefined) return true;
    if (isEnsemble || viewerId === null || world === undefined) return false;
    return id === viewerId || playerKnows(env.registry, world, state.world, viewerId, id);
  };
  const maySeePlace = (id: string): boolean => {
    if (plays === undefined) return true;
    if (isEnsemble || viewerId === null || world === undefined) return false;
    return canSeePlace(env.registry, world, state.world, viewerId, id);
  };

  const nameTokens = nearTokens(ask.name);
  const wordTokens = nearTokens([ask.name, ask.words ?? ""].join(" "));

  if (doc !== undefined && world !== undefined) {
    // 1. Places matching name/aliases
    for (const [id, p] of Object.entries(world.places)) {
      if (!maySeePlace(id)) continue;
      const allNames = [p.name, ...placeAliases(p)];
      const match = allNames.some((n) => namesNear(ask.name, n, nearDistance));
      if (match) {
        const parentName = p.parent !== undefined ? world.places[p.parent]?.name : undefined;
        addStand({
          id,
          name: p.name,
          what: "place",
          ...(parentName !== undefined ? { where: `in ${parentName}` } : {}),
          in: "world",
          open: `world_query ${JSON.stringify({ at: `place:${id}` })}`,
        });
      }
    }

    // 2. Live entities (people, things, groups, vehicles) matching name/aliases
    for (const [id, e] of Object.entries(state.world.entities)) {
      if (isGone(state.world, id) || !maySeeEntity(id)) continue;
      const aliases = Array.isArray(e.fields.aliases) ? e.fields.aliases.filter((a): a is string => typeof a === "string") : [];
      const allNames = [e.name, ...aliases];
      const match = allNames.some((n) => namesNear(ask.name, n, nearDistance));
      const pid = placeOfEntity(state.world, id);
      const pName = pid !== null ? world.places[pid]?.name : undefined;
      const what = kindDef(env.registry, doc, e.kind)?.label ?? e.kind;
      if (match) {
        addStand({
          id,
          name: e.name,
          what,
          ...(pName !== undefined ? { where: `at ${pName}` } : {}),
          in: "world",
          open: `world_query ${JSON.stringify({ at: `entity:${id}` })}`,
        });
      }
    }

    // 3. Quests (world tracks + opened quests in quest slice)
    const questSlice = isRecord(state.areas?.quests) && isRecord(state.areas.quests.quests) ? state.areas.quests.quests : {};
    for (const [id, track] of Object.entries(world.tracks)) {
      if (namesNear(ask.name, track.label, nearDistance) || foldText(id) === foldText(ask.name)) {
        addStand({ id, name: track.label, what: "quest", in: "world", open: `world_query ${JSON.stringify({ at: `track:${id}` })}` });
      }
    }
    for (const [id, raw] of Object.entries(questSlice)) {
      if (!isRecord(raw) || typeof raw.name !== "string") continue;
      if (namesNear(ask.name, raw.name, nearDistance) || foldText(id) === foldText(ask.name)) {
        addStand({ id, name: raw.name, what: typeof raw.kind === "string" ? raw.kind : "quest", in: "world", open: `world_query ${JSON.stringify({ at: `quest:${id}` })}` });
      }
    }

    // 4. Facts matching key or words (especially for `fact` ops or matching subject)
    for (const [about, list] of Object.entries(state.facts)) {
      if (about.startsWith("entity:") && !maySeeEntity(about.slice("entity:".length))) continue;
      if (about.startsWith("place:") && !maySeePlace(about.slice("place:".length))) continue;
      for (const f of list) {
        if (f.replacedBy !== undefined || f.value === "") continue;
        const keyMatch = namesNear(ask.name, f.key, nearDistance);
        const valTokens = nearTokens(`${f.key} ${f.value}`);
        const textMatch = nameTokens.length > 0 && nameTokens.every((t) => valTokens.includes(t));
        const samePlace = (ask.kind === "place" || ask.kind === "fact") && ask.placeId !== undefined && about === `place:${ask.placeId}`;
        if (ask.kind === "fact" && keyMatch) {
          addStand({ id: f.id, name: f.key, what: "fact", where: about, in: "world", open: `world_query ${JSON.stringify({ at: about })}` });
        } else if (keyMatch || textMatch || samePlace) {
          const aboutName = about.startsWith("place:") ? (world.places[about.slice(6)]?.name ?? about) : about.startsWith("entity:") ? (state.world.entities[about.slice(7)]?.name ?? about) : "world";
          addBear({
            kind: "world",
            id: f.id,
            name: `${aboutName}: ${f.key}`,
            line: `${clipLine(f.value, 120)} (world_query ${JSON.stringify({ at: about })})`,
            open: `world_query ${JSON.stringify({ at: about })}`,
          });
        }
      }
    }
  }

  // 5. Story slice items (beats, canon, threads, futures, arcs, scenes, chapters)
  const storyArea = state.areas?.story;
  const storyItems = isRecord(storyArea) && isRecord(storyArea.items) ? storyArea.items : {};
  const placeRef = ask.placeId !== undefined ? `place:${ask.placeId}` : null;
  const foldedPlace = ask.placeName !== undefined ? foldText(ask.placeName) : null;
  interface StoryCand {
    id: string;
    part: string;
    fields: JsonObject;
    joined: string;
    tokenSet: Set<string>;
    seq: number;
  }
  const visibleStory: StoryCand[] = [];
  const docFreq = new Map<string, number>();
  const queryTokenSet = new Set(wordTokens);
  let storySeq = 0;
  for (const [id, raw] of Object.entries(storyItems)) {
    if (!isRecord(raw) || raw.dropped === true || !isRecord(raw.fields)) continue;
    const part = typeof raw.part === "string" ? raw.part : "story";
    const fields = raw.fields;
    if (plays !== undefined) {
      if (isEnsemble || !LIVED_PARTS.has(part)) continue;
      const whoList = typeof fields.who === "string" ? [fields.who] : Array.isArray(fields.who) ? fields.who.filter((w): w is string => typeof w === "string") : [];
      const whoKeys = new Set(whoList.map(foldText));
      const viewerName = viewerId !== null ? (state.world.entities[viewerId]?.name ?? "") : "";
      if (!whoKeys.has(foldText(plays)) && !(viewerId !== null && (whoKeys.has(foldText(viewerId)) || (viewerName !== "" && whoKeys.has(foldText(viewerName)))))) continue;
    }
    const texts: string[] = [];
    for (const v of Object.values(fields)) {
      if (typeof v === "string" && v.trim() !== "") texts.push(v);
      else if (Array.isArray(v)) for (const x of v) if (typeof x === "string" && x.trim() !== "") texts.push(x);
    }
    const joined = texts.join(" ");
    const tokenSet = new Set(nearTokens(joined));
    for (const qt of queryTokenSet) {
      if (tokenSet.has(qt)) docFreq.set(qt, (docFreq.get(qt) ?? 0) + 1);
    }
    visibleStory.push({ id, part, fields, joined, tokenSet, seq: storySeq++ });
  }
  const totalStory = visibleStory.length;
  const minWordOverlap = wordTokens.length < 2 ? Number.POSITIVE_INFINITY : Math.min(wordTokens.length, wordTokens.length >= 4 ? 3 : 2);
  const scoredStoryBears: { score: number; seq: number; bear: NearBearing }[] = [];
  for (const { id, part, fields, joined, tokenSet, seq } of visibleStory) {
    const title = typeof fields.title === "string" ? fields.title : typeof fields.who === "string" ? fields.who : typeof fields.text === "string" ? clipLine(fields.text, 80) : id;
    const namesHit =
      (typeof fields.title === "string" && namesNear(ask.name, fields.title, nearDistance)) ||
      (typeof fields.who === "string" && namesNear(ask.name, fields.who, nearDistance)) ||
      (Array.isArray(fields.who) && fields.who.some((w) => typeof w === "string" && namesNear(ask.name, w, nearDistance))) ||
      (typeof fields.by === "string" && namesNear(ask.name, fields.by, nearDistance));
    const textHit = nameTokens.length > 0 && nameTokens.every((t) => tokenSet.has(t));
    const matchedWords = wordTokens.filter((t) => tokenSet.has(t));
    let raritySum = 0;
    let hasSpecificToken = totalStory < 10;
    for (const t of matchedWords) {
      const df = docFreq.get(t) ?? 1;
      raritySum += Math.log((totalStory + 1) / (df + 1)) + 1;
      if (df <= Math.ceil(totalStory * 0.5)) hasSpecificToken = true;
    }
    const wordsHit = matchedWords.length >= minWordOverlap && hasSpecificToken;
    const placeHit =
      (placeRef !== null && fields.place_ref === placeRef) ||
      (foldedPlace !== null && foldedPlace !== "" && typeof fields.place === "string" && foldText(fields.place) === foldedPlace) ||
      (foldedPlace !== null && foldedPlace.length >= 3 && joined.toLowerCase().includes(foldedPlace));

    if (part === ask.kind && (namesHit || textHit)) {
      addStand({
        id,
        name: title,
        what: part,
        in: "story",
        open: `story_query ${JSON.stringify({ id })}`,
      });
    } else if (namesHit || textHit || placeHit || (NEAR_STORY_OPS.has(ask.kind) && wordsHit)) {
      const snippet = clipLine(typeof fields.text === "string" ? fields.text : typeof fields.summary === "string" ? fields.summary : joined, 120);
      const coverage = wordTokens.length > 0 ? matchedWords.length / wordTokens.length : 0;
      const partBoost = part === "beat" ? 0 : 4;
      const score = (namesHit ? 100 : 0) + (textHit ? 60 : 0) + (placeHit ? 25 : 0) + raritySum * 5 + coverage * 10 + partBoost;
      scoredStoryBears.push({
        score,
        seq,
        bear: {
          kind: "story",
          part,
          id,
          line: `${snippet} (story_query ${JSON.stringify({ id })})`,
          open: `story_query ${JSON.stringify({ id })}`,
        },
      });
    }
  }
  scoredStoryBears.sort((a, b) => b.score - a.score || b.seq - a.seq);
  const storyCap = Math.min(limit, MAX_STORY_NEAR_BEARS);
  for (const entry of scoredStoryBears.slice(0, storyCap)) {
    addBear(entry.bear);
  }

  const shownBears = bears.slice(0, limit);
  const more = Math.max(0, bears.length - shownBears.length);
  return { name: ask.name, stands, bears: shownBears, more, read: ask.readTool ?? "world_search" };
}
