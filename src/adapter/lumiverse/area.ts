// The door to Lumiverse's registration with the application (plan §4.1, §4.2): its area, whose lanes
// are filled by the areas that know the answers. The turn lane fills the tagged reply it plays, the
// changes it hears, the history window, the stretches a chat names, the messages Lumiverse's memory
// stands in for, and the model layer's pass; the lore fills the secrecy of its entries. A lane no area
// fills is what the door answers by itself, below, so the door mounts whatever areas are composed; the
// secrecy of lore alone is not answered by the door, and where no area fills it the question's answer says it is not known.
//
// The door's reads of Lumiverse are taken by the areas that need them (the turn lane's), from the
// handle this returns.

import type { DoorFills } from "../../app/hooks";
import { type AdapterDeps, type AdapterLanes, type LumiverseDoor, lumiverseDoor } from "./mount";
import { LUMIVERSE_SETTINGS } from "./settings";

// An area adds a lane by naming it here: the app's hooks carry no type of the door's.
declare module "../../app/hooks" {
  interface DoorFills extends Partial<AdapterLanes> {}
}

/** The lanes the door has an answer for while no area fills them; the secrecy of lore, at the question and on receipt, has none, and says so. */
type UnfilledLanes = Omit<AdapterLanes, "secrecy" | "receiptSecrecy">;

const none = (lane: string): Error => new Error(`RPE has no area that fills the door's ${lane} lane.`);

/**
 * What the door answers while no area fills a lane: a reply to play and a pass to make are refused in words, and each of the
 * others reads as nothing there (no change heard, no cut, no hidden message read, no stretch named, no message summarised,
 * the default connection).
 */
const UNFILLED: UnfilledLanes = {
  turns: {
    play: async () => {
      throw none("turns");
    },
  },
  changes: { changed: () => undefined, reopened: () => undefined },
  window: async () => null,
  // No state to answer from: the question's cut is not known, and RPE makes it on receipt.
  start: async () => {
    throw none("start");
  },
  // No model known: nothing is trimmed past the window.
  room: async () => ({ room: null, count: async () => 0, covered: async () => false }),
  hiddenReadable: async () => false,
  // No record of what RPE hid known to the door: none is told apart.
  rpeHidden: async () => new Set(),
  // No chat setting known: the story is as Lumiverse has it, its Sovereign Hand read by the chat reads.
  storyFrom: async () => "lumiverse",
  ranges: async () => ({}),
  summarized: async () => new Set(),
  models: {
    pass: async () => {
      throw none("models");
    },
  },
  passConnection: () => null,
  passWords: async (key) => key,
  storeLine: async (store) => store,
  // No prompt of RPE's own kept to compare with: nothing is separated, and the turn says where feedback stands if he typed any.
  replaced: async () => null,
  // No embedding connection known to the door: a search is by words alone, and nothing is embedded or sent.
  meaning: async () => null,
  // No window known to the door: the marker reads it off.
  windowView: async () => ({ on: false, first: null, covered: new Set() }),
};

/** The door, its lanes read from the app's hooks each time one is used. Mounting it reads what the areas filled. */
export function doorArea(deps: AdapterDeps): LumiverseDoor {
  let filled: Readonly<DoorFills> = {};
  /** The lane as the areas filled it, or the door's own answer. */
  const lane = <K extends keyof UnfilledLanes>(name: K): UnfilledLanes[K] => (filled[name] as UnfilledLanes[K] | undefined) ?? UNFILLED[name];
  const lanes: AdapterLanes = {
    turns: { play: (turn, out, signal) => lane("turns").play(turn, out, signal) },
    changes: { changed: (change) => lane("changes").changed(change), reopened: () => lane("changes").reopened() },
    window: (ask, signal) => lane("window")(ask, signal),
    start: (ask, signal) => lane("start")(ask, signal),
    room: (chat, reply, signal) => lane("room")(chat, reply, signal),
    // No area fills it: the answer is not known, and the extension keeps every marked secret out by its own fail-closed verdict. The
    // secrets are read at the state the question's start worked out (the start lane waits while RPE makes the chat ready and folds a long
    // path on a worker), so they are asked once it is: the lane reading that state again folds nothing on RPE's thread.
    secrecy: async (ask, signal) => {
      const secrecy = filled.secrecy;
      if (secrecy === undefined) throw none("secrecy");
      await ask.start.catch(() => undefined);
      return secrecy(ask, signal);
    },
    // No area fills it: the check on receipt cannot work the secrets out, and the turn's record says so. As at the question, the start is
    // worked out by the start lane first, so the check reads a state held and folds nothing on RPE's thread.
    receiptSecrecy: async (ask, signal) => {
      const receiptSecrecy = filled.receiptSecrecy;
      if (receiptSecrecy === undefined) throw none("receiptSecrecy");
      await lane("start")({ user: ask.user, chat: ask.chat, path: ask.path, point: ask.point }, signal).catch(() => undefined);
      return receiptSecrecy(ask, signal);
    },
    hiddenReadable: (chat) => lane("hiddenReadable")(chat),
    rpeHidden: (chat) => lane("rpeHidden")(chat),
    storyFrom: (chat) => lane("storyFrom")(chat),
    ranges: (chat, turn) => lane("ranges")(chat, turn),
    summarized: (chat) => lane("summarized")(chat),
    models: { pass: (request, sink, signal) => lane("models").pass(request, sink, signal) },
    passConnection: () => lane("passConnection")(),
    passWords: (key, fields) => lane("passWords")(key, fields),
    storeLine: (store) => lane("storeLine")(store),
    replaced: (tag) => lane("replaced")(tag),
    meaning: (chat, text, limit, docs) => lane("meaning")(chat, text, limit, docs),
    windowView: (chat, path) => lane("windowView")(chat, path),
  };
  const door = lumiverseDoor(lanes, deps);
  return {
    ...door,
    area: {
      ...door.area,
      settings: LUMIVERSE_SETTINGS,
      mount: async (at) => {
        filled = at.hooks.door;
        await door.area.mount?.(at);
      },
    },
  };
}
