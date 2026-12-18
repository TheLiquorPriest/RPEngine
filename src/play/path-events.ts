// The events on a chat's path as the kept engine's readers take them (`PathEvent`: its turn, what made it, its unit, the event), read
// over RPE's store (PlanTurnKinds-23 item 4): before a turn, each change that applied on the path that turn was made on, in order, the
// changes placed before each turn (his own and his jobs') at their place. A change that did not apply there is left out, and so is one
// that carries no event of the engine's (a store operation, an area's own). The tidy-up's finder reads it (`tidyFindings`); nothing here
// decides anything.

import { playedWorld } from "../engine/places-in-play";
import type { PathEvent } from "../engine/thing-gm";
import { tidyFindings } from "../engine/thing-tidy";
import type { HistorySource, TidyFinding } from "../shared/thing-gm";
import { thingsConfigOf } from "../shared/things";
import type { ChangeRow, Store, StoreState, TurnRow, UserStore } from "../store";
import { eventOf } from "../store/fold";
import type { TidySettings } from "./settings";

/** What made a change, as the kept readers name it: his own edit, an agent's job, else the turn. */
function originOf(c: ChangeRow): HistorySource {
  if (c.chat !== null) return "fix";
  return c.job !== null ? "agent" : "turn";
}

/**
 * The events on the path `turn` was made on, before it: each turn before it, after what was placed before that turn, then what was
 * placed before `turn` itself. When `missedCache` is given, missed change ids are memoized under stale-safe `foldKey` marks across
 * `Store.afar` retries (in chronological order so each fold builds on the previous turn without evicting earlier work), retaining only
 * each ancestor's own placed missed ids rather than cumulative `notApplied` per turn.
 */
export async function pathEventsBefore(store: UserStore, turn: string, missedCache?: Map<string, Set<number>>): Promise<PathEvent[]> {
  const at = await store.turn(turn);
  if (at === null) return [];
  const chain: TurnRow[] = [];
  for (let t = at.parent === null ? null : await store.turn(at.parent); t !== null; t = t.parent === null ? null : await store.turn(t.parent)) if (t.joined === null) chain.unshift(t);
  const ids = [...chain.map((t) => t.id), turn];
  const placed = await store.placedAlong(ids);
  // Populate missed ids chronologically: for chain ancestors with placed changes, project onto their actual placed ids only (avoiding
  // quadratic cumulative `notApplied` retention), then read `turn`'s own `notApplied` set; key cache entries by `foldKey`.
  const placedMissed = new Map<string, Set<number>>();
  for (const t of chain) {
    const before = placed.get(t.id);
    if (before === undefined || before.length === 0) continue;
    const key = `placed:${await store.foldKey(t.id)}`;
    let m = missedCache?.get(key);
    if (m === undefined) {
      const placedIds = new Set(before.map((c) => c.id));
      m = new Set<number>();
      for (const n of (await store.stateAt(t.id)).notApplied) {
        if (placedIds.has(n.change)) m.add(n.change);
      }
      missedCache?.set(key, m);
    }
    placedMissed.set(t.id, m);
  }
  const turnKey = `turn:${await store.foldKey(turn)}`;
  let missed = missedCache?.get(turnKey);
  if (missed === undefined) {
    missed = new Set((await store.stateAt(turn)).notApplied.map((n) => n.change));
    missedCache?.set(turnKey, missed);
  }
  const out: PathEvent[] = [];
  const put = (n: number, c: ChangeRow, extraMissed?: Set<number>): void => {
    const event = c.applied && !missed!.has(c.id) && !(extraMissed?.has(c.id) ?? false) ? eventOf(c.op, c.value) : null;
    if (event !== null) out.push({ turn: n, origin: originOf(c), unit: `change:${c.id}`, event });
  };
  for (const [i, t] of chain.entries()) {
    const before = placed.get(t.id) ?? [];
    if (before.length > 0) {
      const m = placedMissed.get(t.id);
      for (const c of before) put(i, c, m);
    }
    for (const c of await store.changes(t.id)) put(i + 1, c);
  }
  for (const c of placed.get(turn) ?? []) put(chain.length, c);
  return out;
}

/** The two kinds a turn's start lists (R-173): a thing too big to carry on a person, and a thing worn but lying elsewhere. */
const TURN_KINDS = ["too_big", "worn_elsewhere"] as const;

/**
 * The holds that cannot be at the start of `turn` (or in `given`, a state read after it: the chat's head), for its world state: with
 * the chat's tidy-up on (its own switch, else the world's `tidy.auto`), the kept finder's findings of the turn's two kinds, less those he
 * left as they are. Each with the fix the tidy-up would make; none is applied. None where the switch is off, or the chat plays no world.
 * Which things the two kinds find is the state's alone; only a thing too big to carry reads the path's events, for who bought it (its
 * fix), so the path is read only where one is found.
 */
export async function tidyHolds(store: Store, user: string, turn: string, tidy: TidySettings, given?: StoreState, missedCache?: Map<string, Set<number>>): Promise<TidyFinding[]> {
  const s = store.user(user);
  const state = given ?? (await s.stateAt(turn)).state;
  const doc = store.env.worlds(state.world.revision);
  if (doc === undefined) return [];
  const world = playedWorld(doc, state.world);
  if (!(tidy.on ?? thingsConfigOf(world).tidy.auto)) return [];
  const left = new Set(tidy.left);
  const ctx = store.env.registry.context(world, state.world);
  const found = tidyFindings(ctx, [], { kinds: TURN_KINDS });
  const read = found.some((f) => f.kind === "too_big") ? tidyFindings(ctx, await pathEventsBefore(s, turn, missedCache), { kinds: TURN_KINDS }) : found;
  return read.filter((f) => !left.has(f.key));
}
