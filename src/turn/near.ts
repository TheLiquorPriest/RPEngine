// Four-source `near` look (`4.01.md` §7.2, `4.01-means.md` §4.2, task 4.66 (a)):
// searches across (1) world & cast records, (2) caller-visible lore (title/key matches, entries
// bound to the place and its ancestors via `placesAbove`, entries bound to people at the place or
// named, semantic + lexical lore search, and lexical/key/content fallback with a clear notice when
// the lore index has not been built yet), (3) story record, and (4) chat history. Wired by
// `src/turn/lane.ts` into `engineTools`, `storyTools`, and `castTools` via `NearLookPort`.

import type { ChatHit, ChatQuery, LoreEntry, LorePort, Scope } from "../app/host-contracts";
import { CastRecord, charactersOf, chatLine } from "../cast/record";
import { castAt } from "../cast/path";
import { isGone, kindIs, placeOfEntity } from "../engine/scope";
import {
  clipLine,
  DEFAULT_NEAR_BEAR_LIMIT,
  foldText,
  localNearSearch,
  namesNear,
  NEAR_CAST_OPS,
  type NearAsk,
  type NearBearing,
  type NearLookPort,
  type NearResult,
  type NearStanding,
  nearTokens,
} from "../iface/near";
import { placesAbove } from "../lore/bindings";
import type { IndexedEntry, LoreIndex } from "../lore/indexing";
import type { WorldAt } from "../lore/sources";
import type { Store } from "../store";
import type { StoreState } from "../store/types";

export interface NearLookDeps {
  store: Store;
  loreIndex: Pick<LoreIndex, "entries">;
  lorePorts: Pick<LorePort, "read" | "search">;
  chatSearch?: (scope: Scope, query: ChatQuery) => Promise<ChatHit[]>;
  personPlayed?: (at: { user: string; chat: string; turn?: string }, plays: string) => { id: string; name: string } | null | Promise<{ id: string; name: string } | null>;
  nearDistance?: number;
}

const UNINDEXED_NOTE = "The lore is not indexed yet (semantic search unavailable); lexical search was used. Ask Story for more.";

/** Hard top-K cap for local bearings and unindexed lore fallback so common words never flood a look result. */
const MAX_NEAR_BEAR_CAP = 12;

/** High-frequency English stopwords excluded when scoring lexical overlap across historical beats and unindexed lore. */
const NEAR_STOPWORDS: ReadonlySet<string> = new Set([
  "a", "an", "the", "and", "or", "but", "for", "nor", "so", "yet",
  "of", "in", "on", "at", "to", "from", "by", "with", "about", "into",
  "onto", "over", "under", "through", "between", "after", "before", "during", "without", "within",
  "along", "around", "across", "near", "is", "am", "are", "was", "were", "be",
  "been", "being", "have", "has", "had", "do", "does", "did", "will", "would",
  "shall", "should", "can", "could", "may", "might", "must", "that", "this", "these",
  "those", "it", "its", "he", "him", "his", "she", "her", "hers", "they",
  "them", "their", "theirs", "we", "us", "our", "ours", "you", "your", "yours",
  "me", "my", "mine", "who", "whom", "whose", "which", "what", "where", "when",
  "why", "how", "not", "no", "if", "then", "than", "as", "up", "out",
  "off", "down", "all", "any", "both", "each", "few", "more", "most", "other",
  "some", "such", "only", "own", "same", "too", "very", "just", "also", "here",
  "there", "now", "back", "well", "still", "even", "one", "two", "said", "says",
  "say", "told", "tell", "asked", "ask", "made", "make", "went", "go", "came",
  "come", "saw", "see", "knew", "know", "took", "take", "got", "get", "like",
  "time", "turn", "beat", "scene", "chapter",
]);

/** Distinct content-bearing tokens for lexical near-matching, filtering common English stopwords. */
function significantTokens(text: string): string[] {
  const raw = nearTokens(text);
  const filtered = [...new Set(raw.filter((t) => t.length >= 3 && !NEAR_STOPWORDS.has(t)))];
  if (filtered.length > 0) return filtered;
  return [...new Set(raw.filter((t) => !NEAR_STOPWORDS.has(t)))];
}

/** Scores one bearing's lexical relevance against `ask`, dropping pure-stopword noise from story beats. */
function rankLocalBearings(bears: readonly NearBearing[], ask: NearAsk, cap: number): NearBearing[] {
  const nameFold = foldText(ask.name);
  const nameSig = significantTokens(ask.name);
  const querySig = significantTokens([ask.name, ask.words ?? ""].join(" "));
  const scored: { bear: NearBearing; score: number; idx: number }[] = [];
  for (let idx = 0; idx < bears.length; idx += 1) {
    const bear = bears[idx]!;
    const text = bear.kind === "world" ? `${bear.name} ${bear.line}` : bear.kind === "story" ? bear.line : bear.kind === "lore" ? `${bear.title} ${bear.line}` : bear.words;
    const textFold = foldText(text);
    const haySet = new Set(significantTokens(text));
    const exactName = nameFold.length >= 3 && textFold.includes(nameFold);
    let nameHits = 0;
    for (const t of nameSig) if (haySet.has(t)) nameHits += 1;
    let queryHits = 0;
    for (const t of querySig) if (haySet.has(t)) queryHits += 1;
    // Story beats from `localNearSearch` can match purely on stopwords: require a real content hit.
    if (bear.kind === "story" && querySig.length > 0) {
      const needed = nameSig.length === 1 ? 1 : Math.min(2, querySig.length);
      if (!exactName && nameHits === 0 && queryHits < needed) continue;
    }
    const score = (exactName ? 12 : 0) + nameHits * 5 + queryHits * 2 + (bear.kind === "world" ? 1 : 0);
    scored.push({ bear, score, idx });
  }
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.slice(0, cap).map((s) => s.bear);
}

async function foldedStateOf(store: Store, ask: NearAsk): Promise<StoreState | null> {
  if (ask.state !== undefined) return ask.state;
  const u = store.user(ask.scope.user);
  if ((await u.chat(ask.scope.chat)) === null) return null;
  const turn = ask.scope.turn;
  const job = (ask.agent as import("../shared/api").AgentRef).job ?? null;
  if (turn !== undefined && (await u.turn(turn))?.chat === ask.scope.chat) {
    return (await u.stateFor(turn, job)).state;
  }
  return (await u.headFor(ask.scope.chat, job)).state;
}

function worldAtOf(store: Store, user: string, state: StoreState | null): WorldAt | null {
  if (state === null) return null;
  const env = store.envOf(user);
  const world = env.worlds(state.world.revision);
  if (world === undefined) return null;
  return { world, state: state.world, registry: env.registry };
}

/** Builds a four-source `NearLookPort` backed by the store, lore index/port, cast, story, and chat history. */
export function createNearLook(deps: NearLookDeps): NearLookPort {
  const nearDistance = deps.nearDistance ?? 0.25;

  return async (ask: NearAsk): Promise<NearResult> => {
    const limit = Math.min(ask.limit ?? DEFAULT_NEAR_BEAR_LIMIT, MAX_NEAR_BEAR_CAP);
    const { scope, agent } = ask;
    const state = ask.state !== undefined ? ask.state : await foldedStateOf(deps.store, ask);
    const env = deps.store.envOf(scope.user);
    const viewer = agent.plays === undefined ? null : ((await deps.personPlayed?.({ user: scope.user, chat: scope.chat, ...(scope.turn !== undefined ? { turn: scope.turn } : {}) }, agent.plays)) ?? null);

    // 1. World records + story slice (strictly respecting caller visibility, stopword-filtered & ranked)
    const base = localNearSearch(state, env, { ...ask, limit: Number.MAX_SAFE_INTEGER }, { nearDistance, viewerEntityId: viewer?.id ?? null });
    const stands: NearStanding[] = [...base.stands];
    const bears: NearBearing[] = rankLocalBearings(base.bears, ask, MAX_NEAR_BEAR_CAP);
    const seenStand = new Set<string>(stands.map((s) => `${s.in}:${s.id}`));
    const seenBear = new Set<string>(bears.map((b) => (b.kind === "chat" ? `chat:${b.message}` : b.kind === "story" ? `story:${b.id ?? b.part}:${b.line}` : `${b.kind}:${b.id}`)));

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

    // 1b. Cast records (characters + existing history/knowledge for cast_update or person spawns; omniscient callers only)
    const castPersonByRef = new Map<string, string>();
    const u = deps.store.user(scope.user);
    if ((await u.chat(scope.chat)) !== null) {
      const chats = await chatLine(u, scope.chat);
      const chars = await charactersOf(deps.store.db, scope.user, chats);
      for (const c of chars) {
        if (c.person !== null) castPersonByRef.set(`cast:${c.id}`, `entity:${c.person}`);
      }
      if (agent.plays === undefined) {
        for (const c of chars) {
          if (namesNear(ask.name, c.name, nearDistance)) {
            addStand({
              id: c.id,
              name: c.name,
              what: "cast",
              in: "cast",
              open: `cast_query ${JSON.stringify({ who: c.name })}`,
            });
          }
        }
        if (NEAR_CAST_OPS.has(ask.kind)) {
          const castRec = await CastRecord.read(deps.store, scope.user, await castAt(u, scope.chat, scope.turn ?? null), (agent as import("../shared/api").AgentRef).job ?? null);
          const queryTokens = nearTokens([ask.name, ask.words ?? ""].join(" "));
          for (const c of chars) {
            if (!namesNear(ask.name, c.name, nearDistance)) continue;
            for (const part of ["history", "knowledge"] as const) {
              for (const item of castRec.of(c.id, part)) {
                const text = typeof item.fields.text === "string" ? item.fields.text : "";
                if (text === "") continue;
                const itemTokens = nearTokens(text);
                if (queryTokens.length === 0 || queryTokens.some((t) => itemTokens.includes(t))) {
                  if (part === ask.kind) {
                    addStand({ id: item.id, name: clipLine(text, 70), what: `cast ${part}`, where: c.name, in: "cast", open: `cast_query ${JSON.stringify({ who: c.name, part })}` });
                  } else {
                    addBear({
                      kind: "world",
                      id: item.id,
                      name: `${c.name} (${part})`,
                      line: `${clipLine(text, 120)} (cast_query ${JSON.stringify({ who: c.name, part })})`,
                      open: `cast_query ${JSON.stringify({ who: c.name, part })}`,
                    });
                  }
                }
              }
            }
          }
        }
      }
    }

    // 2. Caller-visible Lore (bindings to place + ancestors + people, direct title/key match, semantic+lexical search, unindexed fallback)
    let loreUnindexed = false;
    let loreNote: string | undefined;
    try {
      const loreAt = { user: scope.user, chat: scope.chat, ...(scope.turn !== undefined ? { turn: scope.turn } : {}) };
      const catalog: IndexedEntry[] = await deps.loreIndex.entries(loreAt);
      const hasLore = catalog.length > 0;
      const indexedCount = catalog.filter((e) => e.indexed).length;
      if (hasLore && indexedCount === 0) {
        loreUnindexed = true;
        loreNote = UNINDEXED_NOTE;
      }

      const worldAt = worldAtOf(deps.store, scope.user, state);
      const playedPlaces = worldAt !== null ? worldAt.registry.context(worldAt.world, worldAt.state).world.places : {};

      // Resolve placeId and ancestors (`placesAbove`)
      let placeId = ask.placeId;
      let placeName = ask.placeName;
      if (placeId === undefined && placeName !== undefined && worldAt !== null) {
        const folded = foldText(placeName);
        const found = Object.entries(playedPlaces).find(([id, p]) => id === placeName || foldText(p.name) === folded);
        if (found !== undefined) {
          placeId = found[0];
          placeName = found[1].name;
        }
      } else if (placeId !== undefined && placeName === undefined) {
        placeName = playedPlaces[placeId]?.name;
      }

      const ancestorRefs: string[] = placeId !== undefined && worldAt !== null ? placesAbove(worldAt, placeId) : [];

      // Resolve people standing at `placeId` plus any people named in `ask.people`
      const personRefs = new Map<string, string>(); // ref -> reason label
      if (state !== null && worldAt !== null) {
        if (placeId !== undefined) {
          for (const [id, e] of Object.entries(state.world.entities)) {
            if (isGone(state.world, id)) continue;
            if (kindIs(worldAt.registry, worldAt.world, e.kind, "person") && placeOfEntity(state.world, id) === placeId) {
              personRefs.set(`entity:${id}`, `bound to ${e.name} here`);
            }
          }
        }
        for (const said of ask.people ?? []) {
          const folded = foldText(said);
          if (folded === "") continue;
          for (const [id, e] of Object.entries(state.world.entities)) {
            if (isGone(state.world, id)) continue;
            if (id === said || foldText(e.name) === folded) {
              if (!personRefs.has(`entity:${id}`)) personRefs.set(`entity:${id}`, `bound to ${e.name}`);
            }
          }
        }
      }
      // Also map cast:<id> -> personRefs when bound via cast ref
      for (const [castRef, entityRef] of castPersonByRef) {
        const label = personRefs.get(entityRef);
        if (label !== undefined) personRefs.set(castRef, label);
      }

      // Collect candidate lore entries from catalog (title/key match, place/ancestor bindings, person bindings, unindexed lexical scan)
      const catalogCandidates = new Map<string, { entry: IndexedEntry; direct: boolean; why: string }>();
      const addCandidate = (entry: IndexedEntry, direct: boolean, why: string): void => {
        const prev = catalogCandidates.get(entry.id);
        if (prev === undefined) catalogCandidates.set(entry.id, { entry, direct, why });
        else if (direct && !prev.direct) catalogCandidates.set(entry.id, { entry, direct: true, why });
      };

      const scanTokens = significantTokens([ask.name, ask.kind, placeName ?? "", ask.words ?? ""].join(" "));
      const nameToks = significantTokens(ask.name);
      const unindexedMatches: { entry: IndexedEntry; score: number }[] = [];

      for (const entry of catalog) {
        // Direct title or key match on `ask.name`
        const titleHit = namesNear(ask.name, entry.title, nearDistance);
        const keyHit = entry.keys.some((k) => namesNear(ask.name, k, nearDistance));
        if (titleHit || keyHit) {
          addCandidate(entry, true, loreUnindexed ? "title/key match; lore not indexed yet (lexical scan)" : "title/key match");
        }
        // Bound to place or an ancestor place (`placesAbove`)
        for (const link of entry.links) {
          if (!link.linked) continue;
          if (placeId !== undefined && link.record === `place:${placeId}`) {
            addCandidate(entry, false, `bound to ${placeName ?? placeId}`);
          } else if (ancestorRefs.includes(link.record)) {
            const ancId = link.record.slice("place:".length);
            const ancName = playedPlaces[ancId]?.name ?? ancId;
            addCandidate(entry, false, `bound to ${ancName}, above ${placeName ?? placeId}`);
          } else if (personRefs.has(link.record)) {
            addCandidate(entry, false, personRefs.get(link.record) ?? "bound to person");
          }
        }
        // Unindexed lexical/key/content fallback scan (stopword-filtered, scored, and capped)
        if (loreUnindexed && !catalogCandidates.has(entry.id) && scanTokens.length > 0) {
          const titleKeySet = new Set(significantTokens([entry.title, ...entry.keys].join(" ")));
          const haySet = new Set(significantTokens([entry.title, ...entry.keys, entry.text].join(" ")));
          const hitName = nameToks.length > 0 && nameToks.every((t) => haySet.has(t));
          const overlap = scanTokens.filter((t) => haySet.has(t)).length;
          const titleOverlap = scanTokens.filter((t) => titleKeySet.has(t)).length;
          const hitOverlap = overlap >= Math.min(2, scanTokens.length);
          if (hitName || hitOverlap) {
            const score = (hitName ? 10 : 0) + titleOverlap * 4 + overlap * 2;
            unindexedMatches.push({ entry, score });
          }
        }
      }
      if (unindexedMatches.length > 0) {
        unindexedMatches.sort((a, b) => b.score - a.score);
        for (const match of unindexedMatches.slice(0, MAX_NEAR_BEAR_CAP)) {
          addCandidate(match.entry, false, "lore not indexed yet (lexical scan); ask Story for more");
        }
      }

      // Strictly filter catalog candidates through `lorePorts.read(scope, ids, agent)` so hidden lore NEVER leaks!
      if (catalogCandidates.size > 0) {
        const ids = [...catalogCandidates.keys()];
        const readable: LoreEntry[] = await deps.lorePorts.read(scope, ids, agent);
        const readableById = new Map(readable.map((e) => [e.id, e]));
        for (const [id, cand] of catalogCandidates) {
          const allowed = readableById.get(id);
          if (allowed === undefined) continue; // Hidden from caller -> never leak!
          const open = `lore_read ${JSON.stringify({ ids: [id] })}`;
          const lineBase = agent.plays === undefined && cand.entry.line !== null && cand.entry.line.trim() !== "" ? cand.entry.line.trim() : clipLine(allowed.text, 140);
          if (cand.direct) {
            addStand({ id, name: allowed.title, what: "lore", in: "lore", open });
          }
          addBear({
            kind: "lore",
            id,
            title: allowed.title,
            why: cand.why,
            line: `${lineBase} (${open})`,
            open,
          });
        }
      }

      // Also run `lorePorts.search` (semantic + lexical, already caller-visibility filtered!) for name and kind+place
      const queries = [ask.name, [ask.kind, placeName ?? "", ask.words ?? ""].filter((s) => s.trim() !== "").join(" ")].filter((q, i, arr) => q.trim() !== "" && arr.indexOf(q) === i);
      for (const text of queries) {
        const hits = await deps.lorePorts.search(scope, { text, limit: Math.max(6, limit) }, agent);
        for (const h of hits) {
          const open = `lore_read ${JSON.stringify({ ids: [h.id] })}`;
          const why = loreUnindexed ? "lore not indexed yet (lexical search); ask Story for more" : h.how === "meaning" ? "by meaning" : "lore search";
          addBear({
            kind: "lore",
            id: h.id,
            title: h.title,
            why,
            line: `${clipLine(h.snippet, 140)} (${open})`,
            open,
          });
        }
      }
    } catch {
      // Lore source temporarily unavailable: return what world/story/chat found without failing the call.
    }

    // 4. Chat history (messages matching name/subject; omniscient callers only)
    if (deps.chatSearch !== undefined && agent.plays === undefined && ask.name.trim() !== "") {
      try {
        const chatHits = await deps.chatSearch(scope, { text: ask.name, limit: 6 });
        for (const hit of chatHits) {
          const open = `chat_read ${JSON.stringify({ from: hit.index, to: hit.index })}`;
          addBear({
            kind: "chat",
            message: hit.id || hit.index,
            words: clipLine(hit.snippet, 140),
            open,
          });
        }
      } catch {
        // Chat history unavailable (e.g. standalone test without Lumiverse reads): skip cleanly.
      }
    }

    const shownBears = bears.slice(0, limit);
    const more = Math.max(0, bears.length - shownBears.length);
    const readTool = ask.readTool ?? (loreUnindexed ? "lore_search (lore is not indexed yet; ask Story for more)" : "lore_search");
    return {
      name: ask.name,
      stands,
      bears: shownBears,
      more,
      read: readTool,
      ...(loreUnindexed ? { loreUnindexed: true, ...(loreNote !== undefined ? { loreNote } : {}) } : {}),
    };
  };
}
