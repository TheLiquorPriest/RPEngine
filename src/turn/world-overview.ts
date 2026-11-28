// The world state (plan §6.9) compiled for a reader that is not a turn's briefing: the views an agent is given by name
// (`world:scene(full)`, `world:due`, `events.ts`), and the World page's Overview (`world-routes.ts`). The briefing compiles its own in
// the turn lane (`turns.ts`); this is the same compile, on the same layout file in force for the chat and the chat's settings, at the
// scope's turn, or at the chat's head where the scope names none. The views take it as they always have, at the newest turn on the
// chat's path. The page takes it as the briefing has it, with each place's own lines and the holds the tidy-up finds, and at the head
// with his edits since that turn (`UserStore.afterHead`), so what he changed since shows before the next turn begins. Nothing is written:
// the page's read keeps no rendered values and gives no drawn layer to any session.

import type { Guidance } from "../app/guidance";
import type { FilesPort, Log, Scope } from "rp-harness/contract";
import { mapView, mapWording } from "../iface";
import { placeLinesAt } from "../places";
import { tidyHolds } from "../play/path-events";
import { type DueSource, type HeadRead, type Part, readPart, type Store, worldState, type WorldStateBlock, worldStateFolds } from "../store";
import { turnSettings } from "./settings";
import { guidanceTexts } from "./texts";
import { PARTS } from "./turns";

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
  // The states it reads are folded first where a long fold of one runs on a worker thread, so the world state finds them held.
  const head = atHead ? await deps.store.afar(() => store.afterHead(scope.chat)) : null;
  const turn = scope.turn ?? (head !== null ? head.turn : (store.path(scope.chat).findLast((e) => e.turn !== null)?.turn ?? null));
  const statePart = await guidance.part(PARTS.worldState);
  if (turn === null || statePart === undefined) return null;
  const layout = await deps.files.read(scope, statePart.source.path);
  if (layout.status !== "read") return null;
  const part = readPart(layout.text, "world-state");
  const settings = await turnSettings(deps.files, scope, deps.log);
  const map = maps ? mapView(await mapWording(guidanceTexts(deps.files, scope, deps.log)), settings.map) : undefined;
  await deps.store.afar(() => {
    worldStateFolds(store, turn);
    if (head !== null) store.startOf(turn);
  });
  const given = head?.state.state;
  const briefing =
    options.asBriefing === true
      ? { placeLines: placeLinesAt(store, deps.store.env, scope.chat, turn, settings.places, settings.map, given), holds: tidyHolds(deps.store, scope.user, turn, settings.taps.tidy, given) }
      : {};
  const tokens = options.tokens ?? settings.worldState.budget;
  const worldSettings = options.tokens === undefined ? settings.worldState : { ...settings.worldState, budget: options.tokens };
  const state = await deps.store.offThread(() => worldState(store, { chat: scope.chat, turn, layout: part, ...(map !== undefined ? { map } : {}), ...briefing, ...(head !== null ? { head } : {}), due: deps.due, settings: worldSettings, charsPerToken: settings.charsPerToken }));
  return { part, ahead: settings.worldState.dueAhead, state, turn, head, budget: tokens };
}
