// A call's reality (plan §6.6): which of a chat's realities a call of an engine tool reads and writes, as its `reality` argument
// names it, and which realities a call may reach at all. Every engine tool takes the argument (`withReality`, `tools.ts`); left out, a
// call reads and writes the scene's reality, as every call did before realities.
//
// What a character may know holds across realities as it holds within one: an agent that plays a character reaches only the realities
// that character stands in, present or left there marked away. Of any other it is told nothing, not even that it is there.

import type { AgentRef } from "rp-harness/contract";
import type { RevisionId } from "../shared/ids";
import type { WorldDoc } from "../shared/world";
import { own } from "../engine/pack-kit";
import { inReality, type RealityListed, realitiesOf } from "../store/realities";
import type { RealityId, StoreState } from "../store/types";

/** Each state's other realities as `realityState` made them, so the same state read in the same reality is the same object. */
const made = new WeakMap<StoreState, Map<RealityId, StoreState>>();

/**
 * The state as reality `id` reads it (`inReality`): the scene's is the state itself; another's is made once for each state, so the tree
 * the store holds for it (`UserStore.viewIn`) is found again by a later read. Undefined for a reality not open in the state.
 */
export function realityState(state: StoreState, id: RealityId): StoreState | undefined {
  const known = made.get(state)?.get(id);
  if (known !== undefined) return known;
  const there = inReality(state, id);
  if (there === undefined || there === state) return there;
  const mine = made.get(state) ?? new Map<RealityId, StoreState>();
  mine.set(id, there);
  made.set(state, mine);
  return there;
}

/** Whether a reality's state holds the character an agent plays (`AgentRef.plays`): by its id, or by its name, as the cast names either. */
function holds(state: StoreState, plays: string): boolean {
  const entities = state.world.entities;
  if (own(entities, plays) !== undefined) return true;
  const want = plays.trim().toLowerCase();
  return Object.values(entities).some((e) => e.name.trim().toLowerCase() === want);
}

/**
 * The realities a call may reach, the scene's first, as `realitiesOf` lists them: every one open, or, for an agent that plays a
 * character, those the character stands in alone.
 */
export function reachable(state: StoreState, agent: Pick<AgentRef, "plays">, worlds?: (revision: RevisionId) => WorldDoc | undefined): RealityListed[] {
  const all = realitiesOf(state, worlds);
  const plays = agent.plays;
  if (plays === undefined || plays.trim() === "") return all;
  return all.filter((r) => {
    const there = realityState(state, r.id);
    return there !== undefined && holds(there, plays);
  });
}

/** The reality words name among `list`: by its id, then by its name, in any case; else every one of that name, none or several. */
export function realityNamed(list: readonly RealityListed[], said: string): RealityListed | RealityListed[] {
  const text = said.trim();
  const lower = text.toLowerCase();
  const byId = list.find((r) => r.id === text) ?? list.find((r) => r.id.toLowerCase() === lower);
  if (byId !== undefined) return byId;
  const byName = list.filter((r) => r.name.trim().toLowerCase() === lower);
  return byName.length === 1 ? (byName[0] as RealityListed) : byName;
}

/** A reality as an answer names it: its name and its id. */
export function realityText(r: Pick<RealityListed, "id" | "name">): string {
  return r.name.trim() === "" ? `[${r.id}]` : `${r.name} [${r.id}]`;
}
