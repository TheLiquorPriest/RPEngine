// A call's reality (plan §6.6): which of a chat's realities a call of an engine tool reads and writes, as its `reality` argument
// names it, and which realities a call may reach at all. Every engine tool takes the argument (`withReality`, `tools.ts`); left out, a
// call reads and writes the scene's reality, as every call did before realities.
//
// What a character may know holds across realities as it holds within one: an agent that plays a character reaches only the realities
// that character stands in, present or left there marked away. Of any other it is told nothing, not even that it is there. Who it plays
// is the world's person the cast binds the character to, by that person's id: another of the same name elsewhere is someone else.

import type { AgentRef, Scope } from "rp-harness/contract";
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

/** The world's person the cast binds the character an agent plays to (`AgentRef.plays`, its id or name), by its id; null where the cast binds none. */
export type BoundPerson = (scope: Scope, plays: string) => string | null;

/** What `reachable` reads of a call: its scope, whom its agent plays, the cast's binding of that character, and the worlds. */
export interface Reacher {
  scope: Scope;
  agent: Pick<AgentRef, "plays">;
  deps: { person?: BoundPerson; env: { worlds: (revision: RevisionId) => WorldDoc | undefined } };
}

/**
 * The realities a call may reach, the scene's first, as `realitiesOf` lists them. An agent that plays nobody reaches every one open. One
 * that plays a character reaches those that hold the person the cast binds it to (`deps.person`), by its id: present there, or left there
 * marked away by travel, which is that same person. Where the cast binds no person, the character is found by its name in the scene's
 * reality alone, since a name names nobody across realities.
 */
export function reachable(state: StoreState, call: Reacher): RealityListed[] {
  const all = realitiesOf(state, call.deps.env.worlds);
  const plays = call.agent.plays;
  if (plays === undefined || plays.trim() === "") return all;
  const person = call.deps.person?.(call.scope, plays) ?? null;
  if (person !== null) return all.filter((r) => own(realityState(state, r.id)?.world.entities ?? {}, person) !== undefined);
  const want = plays.trim().toLowerCase();
  return all.filter((r) => r.scene && Object.values(state.world.entities).some((e) => e.name.trim().toLowerCase() === want));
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
