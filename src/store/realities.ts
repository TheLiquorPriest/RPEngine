// A chat's realities as the state holds them (plan §6.6). The scene's reality is where the world's state has always been, at the top of
// the state; every other reality open on the path stands beside it in `others`, each with its own world, notes, touched, marks, facts
// and values. A chat that never opened a second reality holds neither `reality` nor `others`, so its state is the state an earlier
// build folded. The areas (the story's record, the cast) are one across realities and stay at the top.

import type { WorldDoc } from "../shared/world";
import type { EntityId, RevisionId } from "../shared/ids";
import { own } from "../engine/pack-kit";
import { awayAs, awayTo } from "../engine/scope";
import type { EntityState } from "../engine/state";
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

/**
 * Whether an id was one and the same person or thing in realities `a` and `b` when they parted (the lead's ruling on a traveller's own
 * self): each one's making is followed back, a copy to the reality it was copied from, as far as the reality both came from, or, where
 * they came from none in common, to the world each began as. The id is theirs in common where every copy on the way took it (`took`:
 * the ids a copy held at its making) and, without a reality in common, each world's own document holds it. One made in play in either
 * since is someone else, even under the same id. Gathered once, at the first question.
 */
export function inCommon(state: StoreState, a: RealityId, b: RealityId, worlds: (revision: RevisionId) => WorldDoc | undefined, took: ((reality: RealityId) => ReadonlySet<string> | undefined) | undefined): (id: string) => boolean {
  const made = (r: RealityId): RealityId | undefined => inReality(state, r)?.reality?.opened?.from?.reality;
  const line = (start: RealityId): RealityId[] => {
    const out = [start];
    for (let r = made(start); r !== undefined && !out.includes(r); r = made(r)) out.push(r);
    return out;
  };
  let shared: Set<string> | undefined;
  const gather = (): Set<string> => {
    const la = line(a);
    const lb = line(b);
    const meet = la.find((r) => lb.includes(r));
    const copies = (l: RealityId[]): RealityId[] => (meet === undefined ? l.slice(0, -1) : l.slice(0, l.indexOf(meet)));
    const sets: ReadonlySet<string>[] = [...copies(la), ...copies(lb)].map((r) => took?.(r) ?? new Set<string>());
    if (meet === undefined) for (const root of [la.at(-1), lb.at(-1)]) sets.push(new Set(Object.keys(worlds(inReality(state, root)?.world.revision ?? "")?.entities ?? {})));
    const [first, ...rest] = [...sets].sort((x, y) => x.size - y.size);
    return new Set([...(first ?? [])].filter((id) => rest.every((s) => s.has(id))));
  };
  return (id) => (shared ??= gather()).has(id);
}

/**
 * The self, left away in reality `to`, of whoever is now `id` in reality `from` (the lead's ruling: one who comes back is the person they
 * were there): each self left away in `to` is followed along the marks travel leaves, to the reality it went to under the id it went by
 * there (`awayTo`, `awayAs`), and on from each self left away there, to where it stands now. Its id in `to` where exactly one trail ends
 * at `id` in `from`; undefined where none does; null where that cannot be told: two do, or none does and a trail breaks off (a reality
 * not open here, an id it does not hold, a trail that runs round). Followed once, at the first question.
 */
export function selfIn(state: StoreState, from: RealityId, to: RealityId): (id: EntityId) => EntityId | null | undefined {
  let ends: { at: Map<EntityId, EntityId[]>; broken: boolean } | undefined;
  const follow = (): { at: Map<EntityId, EntityId[]>; broken: boolean } => {
    const held = new Map<RealityId, Record<EntityId, EntityState>>();
    const entities = (r: RealityId): Record<EntityId, EntityState> => {
      let e = held.get(r);
      if (e === undefined) held.set(r, (e = inReality(state, r)?.world.entities ?? {}));
      return e;
    };
    const at = new Map<EntityId, EntityId[]>();
    let broken = false;
    for (const [left, self] of Object.entries(entities(to))) {
      if (awayTo(self) === null) continue;
      let reality = to;
      let id = left;
      let now: EntityState | undefined = self;
      const seen = new Set<string>();
      for (let went = awayTo(now); went !== null && now !== undefined; went = awayTo(now)) {
        if (seen.has(`${reality}\u0000${id}`)) now = undefined;
        else {
          seen.add(`${reality}\u0000${id}`);
          id = awayAs(id, now) ?? id;
          reality = went;
          now = own(entities(reality), id);
        }
      }
      if (now === undefined) broken = true;
      else if (reality === from) at.set(id, [...(at.get(id) ?? []), left]);
    }
    return { at, broken };
  };
  return (id) => {
    ends ??= follow();
    const found = ends.at.get(id) ?? [];
    if (found.length === 1) return found[0];
    return found.length > 1 || ends.broken ? null : undefined;
  };
}
