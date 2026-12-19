// The world state (plan §6.9) compiled for a reader that is not a turn's briefing: the views an agent is given by name
// (`world:scene(full)`, `world:due`, `events.ts`), and the World page's Overview (`world-routes.ts`). The briefing compiles its own in
// the turn lane (`turns.ts`); this is the same compile, on the same layout file in force for the chat and the chat's settings, at the
// scope's turn, or at the chat's head where the scope names none. An off-turn view includes edits after the newest turn.
// The page takes it as the briefing has it, with each place's own lines and the holds the tidy-up finds, and at the head
// with his edits since that turn (`UserStore.afterHead`), so what he changed since shows before the next turn begins. Nothing is written:
// the page retains one rendered block per store and gives no drawn layer to any session.

import { linesGiven } from "../shared/lines";
import type { Guidance } from "../app/guidance";
import type { FilesPort, Log } from "rp-harness/contracts";
import type { Scope } from "../app/host-contracts";
import { foldInputsOnto, mapView, mapWording } from "../iface";
import { type DueSource, type HeadRead, type Part, projected, readPart, scenePlaceOf, type SpotTarget, type Store, type TreeView, worldSpot, type WorldSpotBlock, worldState, type WorldStateBlock } from "../store";
import { own } from "../engine/pack-kit";
import { kindIs } from "../engine/scope";
import { deliverCallFor, livePromises, placeLinesAt, standsInOrOn } from "../places";
import { turnSettings } from "./settings";
import { guidanceTexts } from "./texts";
import { PARTS, worldStateBeside } from "./turns";

// Keep only the last page result. Compare the effective text and settings on
// every read so edits and layer changes take effect even between turns.
const overview = new WeakMap<Store, { key: string; due: DueSource; state: WorldStateBlock }>();

/** What the compile reads: the store, the agents' files (the layout and the chat's settings), what time brings due, and the log. */
export interface WorldCompileDeps {
  store: Store;
  files: FilesPort;
  due: DueSource;
  log: Log;
}

/** The world state as the briefing compiles it, and the layout it is laid out by. */
export interface Compiled {
  part: Part;
  state: WorldStateBlock;
  /** The minutes of story time ahead that the due section lists, as the chat's settings have them. */
  ahead: number;
  /** The turn it was read at: the scope's, else the newest on the chat's path. */
  turn: string;
  /** The chat's head as it was read, where it was read there (`head`); null at a turn. */
  head: HeadRead | null;
  /** The tokens of everything but the horizon it was given. */
  budget: number;
}

/** How a reader other than the views wants the compile. */
export interface CompileOptions {
  /** With each place's own lines and the holds the tidy-up finds, as the turn's briefing gives them. */
  asBriefing?: true;
  /** For a scope of no turn: at the chat's head with his edits and the ended jobs since the newest turn, as the next turn will start from it. */
  head?: true;
  /** Tokens of everything but the horizon; absent, the chat's own `worldState.tokens`. */
  tokens?: number;
}

/**
 * The world state (plan §6.9) at the scope's turn, or at the chat's head for a scope of no turn, compiled as the briefing's is on the
 * chat's settings, with each place's map where `maps`; null where the chat has no turn or its layout is switched off.
 */
export async function compiledWorld(deps: WorldCompileDeps, scope: Scope, guidance: Guidance, maps: boolean, options: CompileOptions = {}): Promise<Compiled | null> {
  const store = deps.store.user(scope.user);
  const atHead = scope.turn === undefined && options.head === true;
  const statePart = await guidance.part(PARTS.worldState);
  if (statePart === undefined) return null;
  if (scope.turn === undefined) {
    if (atHead) {
      if (((await store.chat(scope.chat))?.head ?? null) === null) return null;
    } else if ((await store.path(scope.chat)).findLast((e) => e.turn !== null) === undefined) {
      return null;
    }
  }
  const layout = await deps.files.read(scope, statePart.source.path);
  if (layout.status !== "read") return null;
  const part = readPart(layout.text, "world-state");
  const settings = await turnSettings(deps.files, scope, deps.log);
  const wording = maps ? await mapWording(guidanceTexts(deps.files, scope, deps.log)) : undefined;
  const map = wording ? mapView(wording, settings.map) : undefined;
  const tokens = options.tokens ?? settings.worldState.budget;
  const worldSettings = options.tokens === undefined ? settings.worldState : { ...settings.worldState, budget: options.tokens };
  // Read-local `times` / `missedCache` projections keep head/turn and earlier placed
  // changes consistent across retries without thrashing under small caches.
  const times = new Map<string, string | null>();
  const missedCache = new Map<string, Set<number>>();
  let timesMark: string | null = null;
  const head = atHead ? await store.projectedAfterHead(scope.chat) : null;
  const turn = scope.turn ?? (head !== null ? head.turn : ((await store.path(scope.chat)).findLast((e) => e.turn !== null)?.turn ?? null));
  let compiled: { state: WorldStateBlock; turn: string; head: HeadRead | null } | null = null;
  if (turn !== null) {
    const mark = await store.stateKey(scope.chat, atHead ? null : turn);
    if (mark !== timesMark) {
      times.clear();
      timesMark = mark;
    }
    const given = head !== null ? head.state.state : options.asBriefing === true ? (await store.stateAt(turn)).state : undefined;
    const key = head && options.asBriefing && options.tokens !== undefined && projected.has(head.state.state)
      ? JSON.stringify([mark, (await deps.store.projections.mark(scope.user, scope.chat))?.updated_at, linesGiven(),
        layout.text, wording?.layout.source, [...(wording?.lines.source ?? [])], settings.map, settings.places,
        settings.taps.tidy, worldSettings, settings.charsPerToken]) : undefined;
    const prior = overview.get(deps.store);
    if (key && prior?.key === key && prior.due === deps.due) {
      compiled = { state: prior.state, turn, head };
    } else {
      const briefing = options.asBriefing === true ? await worldStateBeside(deps.store, scope.user, scope.chat, turn, settings, given, times, missedCache) : {};
      const state = await worldState(store, {
        chat: scope.chat,
        turn,
        layout: part,
        ...(map !== undefined ? { map } : {}),
        ...briefing,
        ...(head !== null ? { head } : {}),
        due: deps.due,
        settings: worldSettings,
        charsPerToken: settings.charsPerToken,
      });
      if (key) overview.set(deps.store, { key, due: deps.due, state });
      compiled = { state, turn, head };
    }
  }
  if (compiled === null) return null;
  return { part, ahead: settings.worldState.dueAhead, state: compiled.state, turn: compiled.turn, head: compiled.head, budget: tokens };
}

/** Options for compiling `world:spot(...)`. */
export interface CompileSpotOptions extends Pick<CompileOptions, "head"> {
  /** Resolves a beat or table name to its staged spot tree ref (`place:<id>` or `entity:<id>`). */
  spotOf?: (user: string, turn: string, key: string) => Promise<string | null> | string | null;
  /** Optional trial / table window name whose open trial state should be read. */
  trial?: string;
}

/** Resolves a direct place or vehicle name/id/ref against a `TreeView` when no ledger spot was recorded for `key`. */
function resolveDirectSpot(view: TreeView, key: string): string | null {
  const trimmed = key.trim();
  if (trimmed === "") return null;
  const direct = view.resolve(trimmed);
  if (direct !== null) {
    if (direct.startsWith("place:")) return direct;
    if (direct.startsWith("entity:")) {
      const id = direct.slice("entity:".length);
      const e = own(view.state.world.entities, id);
      if (e !== undefined && kindIs(view.env.registry, view.world, e.kind, "vehicle")) return direct;
    }
  }
  const lower = trimmed.toLowerCase();
  for (const [id, p] of Object.entries(view.world.places)) {
    if (id.toLowerCase() === lower || p.name.toLowerCase() === lower) return `place:${id}`;
  }
  for (const [id, e] of Object.entries(view.state.world.entities)) {
    if (!kindIs(view.env.registry, view.world, e.kind, "vehicle")) continue;
    if (id.toLowerCase() === lower || e.name.toLowerCase() === lower) return `entity:${id}`;
  }
  return null;
}

/**
 * Compiles `world:spot(<table or beat>)` (`4.01-means.md` §4.3, task 4.68 (a)) at the scope's turn
 * (or the open table trial if `options.trial` or a target names an open trial), laid out by
 * `.prompts/world-state.md`. Returns null only when the chat has no turn or the layout is off.
 */
export async function compiledSpot(
  deps: WorldCompileDeps,
  scope: Scope,
  guidance: Guidance,
  rawTargets: readonly string[],
  options: CompileSpotOptions = {},
): Promise<WorldSpotBlock | null> {
  const store = deps.store.user(scope.user);
  const turn = scope.turn ?? ((await store.path(scope.chat)).findLast((e) => e.turn !== null)?.turn ?? null);
  const statePart = await guidance.part(PARTS.worldState);
  if (statePart === undefined) return null;
  const layout = await deps.files.read(scope, statePart.source.path);
  if (layout.status !== "read") return null;
  const part = readPart(layout.text, "world-state");
  const settings = await turnSettings(deps.files, scope, deps.log);
  const map = mapView(await mapWording(guidanceTexts(deps.files, scope, deps.log)), settings.map);

  // If a target or explicit `options.trial` names an open trial on this turn, read that trial's state and clock.
  const trialCandidate =
    turn === null
      ? null
      : options.trial !== undefined
        ? await store.trials.openByName(turn, options.trial)
        : rawTargets.length === 1
          ? await store.trials.openByName(turn, rawTargets[0] ?? "")
          : null;

  const env = deps.store.envOf(scope.user);
  // The newest turn still supplies staged names and place history. A named trial owns its snapshot.
  const atHead = options.head && scope.turn === undefined && trialCandidate === null;
  const state =
    turn === null || atHead
      ? (await store.projectedHead(scope.chat)).state
      : trialCandidate !== null
        ? foldInputsOnto(env, trialCandidate.baseState, trialCandidate.changes, turn)
        : (await store.stateFor(turn, null)).state;
  await store.loadWorld(state.world.revision);
  const view = atHead || turn === null || trialCandidate !== null ? store.viewIn(state) : await store.viewFor(turn, null);

  const targets: SpotTarget[] =
    rawTargets.length === 0
      ? [{ ref: scenePlaceOf(view), for: "scene" }]
      : await Promise.all(
          rawTargets.map(async (raw) => {
            const key = raw.trim();
            // 1. Ledger spot recorded by `stage` for this table or beat (or via trial's beat).
            let ref = turn !== null && options.spotOf !== undefined ? await options.spotOf(scope.user, turn, key) : null;
            if (ref === null && turn !== null && trialCandidate !== null && trialCandidate.beat !== null && options.spotOf !== undefined) {
              ref = await options.spotOf(scope.user, turn, trialCandidate.beat);
            }
            // 2. Direct place or vehicle id/name fallback.
            if (ref === null) ref = resolveDirectSpot(view, key);
            return { ref, for: key };
          }),
        );

  const times = new Map<string, string | null>();
  let timesMark: string | null = null;
  const mark = await store.stateKey(scope.chat, atHead ? null : turn);
  if (mark !== timesMark) {
    times.clear();
    timesMark = mark;
  }
  const placeLines = turn !== null ? await placeLinesAt(store, deps.store.env, scope.chat, turn, settings.places, settings.map, state, times) : undefined;
  return worldSpot(view, {
    targets,
    layout: part,
    map,
    due: deps.due,
    settings: settings.worldState,
    charsPerToken: settings.charsPerToken,
    ...(placeLines !== undefined ? { placeLines } : {}),
  });
}

/**
 * Compiles `world:promises` or `world:promises(<where>)` (`4.01-means.md` §4.10, task 4.69 (f)),
 * laid out by `guidance/.prompts/world-promises.md`. Returns null only when the chat has no turn
 * or the `world-promises` prompt part is switched off.
 */
export async function compiledPromises(
  deps: WorldCompileDeps,
  scope: Scope,
  guidance: Guidance,
  rawWhere: readonly string[] = [],
  options: Pick<CompileSpotOptions, "spotOf" | "head"> = {},
): Promise<string | null> {
  const layout = await guidance.part(PARTS.worldPromises);
  if (layout?.format !== "template") return null;
  const store = deps.store.user(scope.user);
  const turn = scope.turn ?? ((await store.path(scope.chat)).findLast((e) => e.turn !== null)?.turn ?? null);
  if (turn === null) return layout.render({ none: true }).text.trim();
  const env = deps.store.envOf(scope.user);
  const atHead = options.head && scope.turn === undefined;
  const foldedState = atHead ? (await store.projectedHead(scope.chat)).state : (await store.stateFor(turn, null)).state;
  const doc = await store.loadWorld(foldedState.world.revision);
  const read = doc === undefined
    ? null
    : {
        state: foldedState,
        ctx: env.registry.context(doc, foldedState.world),
        view: atHead ? store.viewIn(foldedState) : await store.viewFor(turn, null),
        all: livePromises(foldedState, env.registry.context(doc, foldedState.world)),
      };
  if (read === null) return layout.render({ none: true }).text.trim();
  const { state, ctx, view, all } = read;

  let shown = all;
  const cleaned = rawWhere.map((s) => s.trim()).filter((s) => s !== "");
  if (cleaned.length > 0) {
    const scopeRefs = new Set<string>();
    const forLabels = new Set<string>();
    for (const key of cleaned) {
      forLabels.add(key.toLowerCase());
      const spot = options.spotOf !== undefined ? await options.spotOf(scope.user, turn, key) : null;
      if (spot !== null) {
        const res = view.resolve(spot);
        if (res !== null) scopeRefs.add(res);
      }
      const direct = resolveDirectSpot(view, key);
      if (direct !== null) scopeRefs.add(direct);
    }
    const matchesScope = (ref: string, forVal?: string): boolean => {
      if (forVal !== undefined && forLabels.has(forVal.toLowerCase())) return true;
      if (scopeRefs.has(ref)) return true;
      for (let up = view.parentOf(ref); up !== null; up = view.parentOf(up)) {
        if (scopeRefs.has(up)) return true;
      }
      return false;
    };
    shown = all.filter((m) => matchesScope(m.ref, m.for));
  }

  const more = Math.max(0, all.length - shown.length);
  if (shown.length === 0 && more === 0) {
    return layout.render({ none: true }).text.trim();
  }

  const items = shown.map((m) => {
    const parentRef = view.parentOf(m.ref);
    const where = parentRef !== null && parentRef !== "world" ? (view.nameOf(parentRef) ?? undefined) : undefined;
    const settled = m.settled.join("; ");
    const stands = standsInOrOn(state, ctx, m.ref).slice(0, 10).join(", ");
    return {
      name: m.name,
      id: m.id,
      what: m.what,
      ...(where !== undefined ? { where } : {}),
      ...(m.for !== undefined ? { for: m.for } : {}),
      ...(m.n > 0 ? { turn: m.n } : {}),
      ...(settled !== "" ? { settled } : {}),
      owed: m.owed.join(", "),
      ...(stands !== "" ? { stands } : {}),
      call: deliverCallFor(m),
    };
  });

  return layout
    .render({
      ...(items.length === 0 ? { none: true } : { promises: items }),
      ...(more > 0 ? { more } : {}),
    })
    .text.trim();
}
