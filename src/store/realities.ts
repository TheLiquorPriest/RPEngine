// A chat's realities as the state holds them (plan §6.6). The scene's reality is where the world's state has always been, at the top of
// the state; every other reality open on the path stands beside it in `others`, each with its own world, notes, touched, marks, facts
// and values. A chat that never opened a second reality holds neither `reality` nor `others`, so its state is the state an earlier
// build folded. The areas (the story's record, the cast) are one across realities and stay at the top.

import type { WorldDoc } from "../shared/world";
import type { RevisionId } from "../shared/ids";
import { FIRST_REALITY, type RealityId, type RealityMeta, type RealityState, type StoreState } from "./types";

/** The id of the scene's reality. */
export function sceneOf(state: Pick<StoreState, "reality">): RealityId {
  return state.reality?.id ?? FIRST_REALITY;
}

/** The first reality's meta where the state holds none: the chat's own world, read from the revision its state is in. */
export function firstMeta(state: Pick<StoreState, "world">, worlds?: (revision: RevisionId) => WorldDoc | undefined): RealityMeta {
  const doc = worlds?.(state.world.revision);
  return { id: FIRST_REALITY, name: doc?.name ?? "", world: { id: doc?.id ?? "", revision: state.world.revision } };
}

/** The scene's reality as a slice of its own, to stand beside another scene: its parts are the state's, not copies. */
export function sliceOf(state: StoreState): RealityState {
  const slice: RealityState = { reality: state.reality ?? firstMeta(state), world: state.world, notes: state.notes, touched: state.touched, marks: state.marks, facts: state.facts };
  if (state.values !== undefined) slice.values = state.values;
  return slice;
}

/**
 * The state as it would be were the scene in reality `id` (none: the scene's): that reality's slice at the top, the scene's beside the
 * rest, the areas the same. Its parts are the state's own, not copies: read it, or change it only through a draft. Undefined for a
 * reality not open in this state.
 */
export function inReality(state: StoreState, id?: RealityId | null): StoreState | undefined {
  const scene = sceneOf(state);
  if (id === undefined || id === null || id === scene) return state;
  const slice = state.others?.[id];
  if (slice === undefined) return undefined;
  const others: Record<RealityId, RealityState> = { ...state.others, [scene]: sliceOf(state) };
  delete others[id];
  const { values: _top, reality: _meta, others: _others, ...rest } = state;
  const out: StoreState = { ...rest, reality: slice.reality, world: slice.world, notes: slice.notes, touched: slice.touched, marks: slice.marks, facts: slice.facts, others };
  if (slice.values !== undefined) out.values = slice.values;
  return out;
}

/** A reality as `realitiesOf` lists it: its meta, the revision its world is in now, and whether the scene is in it. */
export interface RealityListed extends RealityMeta {
  revision: RevisionId;
  scene: boolean;
}

/** Every reality open in the state, the scene's first, then the others by id. `worlds` names the first reality where the state holds no meta for it. */
export function realitiesOf(state: StoreState, worlds?: (revision: RevisionId) => WorldDoc | undefined): RealityListed[] {
  const top: RealityListed = { ...(state.reality ?? firstMeta(state, worlds)), revision: state.world.revision, scene: true };
  const rest = Object.keys(state.others ?? {})
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .map((id): RealityListed => {
      const o = (state.others as Record<RealityId, RealityState>)[id] as RealityState;
      return { ...o.reality, revision: o.world.revision, scene: false };
    });
  return [top, ...rest];
}
