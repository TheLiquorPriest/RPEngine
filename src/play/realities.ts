// A chat's realities as the pages look into them (plan §6.6; the World, GM and Map pages): the realities open in a state, the scene's
// first, each with its name and its world's; and the state as it is in one of them, for a page that reads it. A page only looks: what
// it changes is changed in the scene's reality, and an edit says which reality the page showed when it was made (`owner-edits.ts`),
// so one made on a page that showed another than the scene's is not recorded. A chat of one reality reads exactly as it always did.

import { RouteError, shape } from "../app";
import type { RevisionId } from "../shared/ids";
import type { RealitiesHeld } from "../shared/state-view";
import type { WorldDoc } from "../shared/world";
import { inReality, realitiesOf, sceneOf } from "../store/realities";
import type { RealityId, StoreState } from "../store/types";

/** How the answers that carry it declare `RealitiesHeld`. */
export const realitiesHeldShape = shape.optional(
  shape.named("RealitiesHeld", "A chat's realities where it holds more than one: how many, and the scene's, by its id.", shape.object({ count: shape.whole(), scene: shape.text() })),
  "Where the chat holds more than one reality: how many, and the scene's; what a page asks the list of realities on, and again only when either changes. Left out for a chat of one reality.",
);

/** How many realities `state` holds and the scene's, where it holds more than one; undefined for one alone. */
export function realitiesHeld(state: StoreState): RealitiesHeld | undefined {
  const others = Object.keys(state.others ?? {}).length;
  return others === 0 ? undefined : { count: others + 1, scene: sceneOf(state) };
}

/** A reality as a page lists it: its id and name, the name of its world, and whether the scene is in it. */
export interface RealityShown {
  id: RealityId;
  name: string;
  world: string;
  scene: boolean;
}

/** Every reality open in `state`, the scene's first, as the pages list them; one alone for a chat that never opened another. */
export function realitiesShown(state: StoreState, worlds: (revision: RevisionId) => WorldDoc | undefined): RealityShown[] {
  return realitiesOf(state, worlds).map((r) => {
    const world = worlds(r.revision)?.name ?? worlds(r.world.revision)?.name ?? r.world.id;
    return { id: r.id, name: r.name === "" ? world : r.name, world, scene: r.scene };
  });
}

/** The reality `id` names where it is another than the scene's in `state`; null where it names none, or the scene's. */
export function elsewhere(state: StoreState, id: RealityId | null | undefined): RealityId | null {
  return id === undefined || id === null || id === "" || id === sceneOf(state) ? null : id;
}

/**
 * The state as it is in each reality asked of it, by the state it was read from: the same object for the same ask, so what is kept over
 * a state (a tree, a state view's parts) is kept over it too, and let go with the state.
 */
const looked = new WeakMap<StoreState, Map<RealityId, StoreState>>();

/**
 * The state as it is in reality `id` (none, or the scene's: the state itself), for a page that looks into it; refused, naming the
 * realities there are, for one not open in it.
 */
export function stateIn(state: StoreState, chat: string, id: RealityId | null | undefined, worlds: (revision: RevisionId) => WorldDoc | undefined): StoreState {
  const other = elsewhere(state, id);
  if (other === null) return state;
  let kept = looked.get(state);
  const held = kept?.get(other);
  if (held !== undefined) return held;
  const there = inReality(state, other);
  if (there === undefined) {
    const open = realitiesShown(state, worlds).map((r) => `${r.id} (${r.name})`);
    throw new RouteError(404, `Chat ${chat} holds no reality ${other} here; it holds ${open.join(", ")}.`);
  }
  if (kept === undefined) looked.set(state, (kept = new Map()));
  kept.set(other, there);
  return there;
}
