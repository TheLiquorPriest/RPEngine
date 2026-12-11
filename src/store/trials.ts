// Named trials stored beside what a turn staged (`4.01-means.md` §4.1, task 4.65): a working copy
// of a turn's staged state taken when opened, kept in SQLite so it survives an RPE restart with its
// deterministic seed, ordered call log, staged-state snapshot, changes, and recorded draws. Scoped
// to `(user, turn)` so a swipe leaves a turn's trials off the path with it and a continue's join
// carries them along.

import type { Database } from "bun:sqlite";
import type { JsonObject } from "../shared/json";
import type { ChangeInput, RealityId, StoreState } from "./types";

/** Lifecycle status of a named trial. */
export type TrialStatus = "open" | "kept" | "dropped";

/** One draw/roll recorded inside a trial, exposed on the turn's ledger whether kept or dropped. */
export interface TrialDraw {
  op: string;
  what: string;
  result: string;
  at?: string;
}

/** Agent metadata stored with each trial call so `keep` with `until` can re-run calls after a restart. */
export interface TrialAgentRef {
  id: string;
  definition: string;
  parent?: string;
  job?: string;
  plays?: string;
  key?: string;
}

/** One writing tool call recorded inside a named trial, in call order. */
export interface TrialCallRecord {
  index: number;
  tool: string;
  args: JsonObject;
  reality?: RealityId;
  agent: TrialAgentRef;
  clockBefore: number;
  clockAfter: number;
}

/** One persisted trial row. */
export interface TrialRow {
  id: number;
  user: string;
  turn: string;
  chat: string;
  name: string;
  owner: string;
  who: string;
  status: TrialStatus;
  seed: string;
  baseUpto: number;
  openState: StoreState;
  baseState: StoreState;
  atClock: number | null;
  atLabel: string | null;
  beat: string | null;
  purpose: string | null;
  isTable: boolean;
  calls: TrialCallRecord[];
  changes: ChangeInput[];
  draws: TrialDraw[];
  keptUntil: number | null;
  created: number;
  updated: number;
}

/** Input for opening a new named trial. */
export interface OpenTrialInput {
  turn: string;
  chat: string;
  name: string;
  owner: string;
  who: string;
  seed: string;
  baseUpto: number;
  openState: StoreState;
  baseState: StoreState;
  atClock: number | null;
  atLabel: string | null;
  beat: string | null;
  purpose: string | null;
  isTable: boolean;
  now: number;
}

interface RawTrialRow {
  id: number;
  user: string;
  turn: string;
  chat: string;
  name: string;
  owner: string;
  who: string;
  status: string;
  seed: string;
  base_upto: number;
  open_state: string;
  base_state: string;
  at_clock: number | null;
  at_label: string | null;
  beat: string | null;
  purpose: string | null;
  is_table: number;
  calls: string;
  changes: string;
  draws: string;
  kept_until: number | null;
  created: number;
  updated: number;
}

function hydrate(r: RawTrialRow): TrialRow {
  return {
    id: r.id,
    user: r.user,
    turn: r.turn,
    chat: r.chat,
    name: r.name,
    owner: r.owner,
    who: r.who,
    status: r.status as TrialStatus,
    seed: r.seed,
    baseUpto: r.base_upto,
    openState: JSON.parse(r.open_state) as StoreState,
    baseState: JSON.parse(r.base_state) as StoreState,
    atClock: r.at_clock,
    atLabel: r.at_label,
    beat: r.beat,
    purpose: r.purpose,
    isTable: r.is_table === 1,
    calls: JSON.parse(r.calls) as TrialCallRecord[],
    changes: JSON.parse(r.changes) as ChangeInput[],
    draws: JSON.parse(r.draws) as TrialDraw[],
    keptUntil: r.kept_until,
    created: r.created,
    updated: r.updated,
  };
}

/** User-scoped persistence for named trials in the store's `trial` table. */
export class TrialStore {
  constructor(
    private readonly db: Database,
    private readonly user: string,
  ) {}

  /** Opens and persists a new trial; caller must run inside the write queue. */
  open(input: OpenTrialInput): TrialRow {
    const row = this.db
      .query<RawTrialRow, [string, string, string, string, string, string, string, number, string, string, number | null, string | null, string | null, string | null, number, number, number]>(
        `INSERT INTO trial (user, turn, chat, name, owner, who, status, seed, base_upto, open_state, base_state, at_clock, at_label, beat, purpose, is_table, calls, changes, draws, kept_until, created, updated)
         VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', '[]', NULL, ?, ?)
         RETURNING *`,
      )
      .get(
        this.user,
        input.turn,
        input.chat,
        input.name,
        input.owner,
        input.who,
        input.seed,
        input.baseUpto,
        JSON.stringify(input.openState),
        JSON.stringify(input.baseState),
        input.atClock,
        input.atLabel,
        input.beat,
        input.purpose,
        input.isTable ? 1 : 0,
        input.now,
        input.now,
      );
    if (row === null) throw new Error("failed to insert trial row");
    return hydrate(row);
  }

  /** Returns the open trial named `name` on `turn`, or null. */
  openByName(turn: string, name: string): TrialRow | null {
    const row = this.db
      .query<RawTrialRow, [string, string, string]>("SELECT * FROM trial WHERE user = ? AND turn = ? AND name = ? AND status = 'open' ORDER BY id DESC LIMIT 1")
      .get(this.user, turn, name);
    return row ? hydrate(row) : null;
  }

  /** Returns all open trials owned by `owner` on `turn`, oldest first. */
  openOfOwner(turn: string, owner: string): TrialRow[] {
    return this.db
      .query<RawTrialRow, [string, string, string]>("SELECT * FROM trial WHERE user = ? AND turn = ? AND owner = ? AND status = 'open' ORDER BY id")
      .all(this.user, turn, owner)
      .map(hydrate);
  }

  /** Returns all open trials on `turn`, oldest first. */
  openOfTurn(turn: string): TrialRow[] {
    return this.db
      .query<RawTrialRow, [string, string]>("SELECT * FROM trial WHERE user = ? AND turn = ? AND status = 'open' ORDER BY id")
      .all(this.user, turn)
      .map(hydrate);
  }

  /** Returns every trial (open, kept, or dropped) recorded on `turn`, oldest first. */
  allOfTurn(turn: string): TrialRow[] {
    return this.db
      .query<RawTrialRow, [string, string]>("SELECT * FROM trial WHERE user = ? AND turn = ? ORDER BY id")
      .all(this.user, turn)
      .map(hydrate);
  }

  /** Returns every trial recorded on any turn in `turns`, oldest first (for the turn ledger across joined turns). */
  allOfTurns(turns: readonly string[]): TrialRow[] {
    if (turns.length === 0) return [];
    return this.db
      .query<RawTrialRow, [string, string]>("SELECT * FROM trial WHERE user = ? AND turn IN (SELECT value FROM json_each(?)) ORDER BY id")
      .all(this.user, JSON.stringify(turns))
      .map(hydrate);
  }

  /** Appends a call, its changes, and any draws to an open trial. */
  appendCall(id: number, call: TrialCallRecord, addedChanges: readonly ChangeInput[], addedDraws: readonly TrialDraw[], now: number): TrialRow {
    const existing = this.db.query<RawTrialRow, [string, number]>("SELECT * FROM trial WHERE user = ? AND id = ?").get(this.user, id);
    if (existing === null) throw new Error(`trial ${id} not found`);
    const cur = hydrate(existing);
    const calls = [...cur.calls, call];
    const changes = [...cur.changes, ...addedChanges];
    const draws = [...cur.draws, ...addedDraws];
    this.db.run("UPDATE trial SET calls = ?, changes = ?, draws = ?, updated = ? WHERE user = ? AND id = ?", [JSON.stringify(calls), JSON.stringify(changes), JSON.stringify(draws), now, this.user, id]);
    return { ...cur, calls, changes, draws, updated: now };
  }

  /** Updates a trial after a partial `keep` with `until`, keeping the remaining span open for the next `keep`. */
  updateRemainder(
    id: number,
    patch: { openState: StoreState; baseState: StoreState; baseUpto: number; calls: TrialCallRecord[]; changes: ChangeInput[]; draws: TrialDraw[]; keptUntil: number; now: number },
  ): void {
    this.db.run(
      "UPDATE trial SET open_state = ?, base_state = ?, base_upto = ?, calls = ?, changes = ?, draws = ?, kept_until = ?, updated = ? WHERE user = ? AND id = ?",
      [JSON.stringify(patch.openState), JSON.stringify(patch.baseState), patch.baseUpto, JSON.stringify(patch.calls), JSON.stringify(patch.changes), JSON.stringify(patch.draws), patch.keptUntil, patch.now, this.user, id],
    );
  }

  /** Marks a trial `kept` or `dropped`, optionally updating its recorded draws. */
  setStatus(id: number, status: Exclude<TrialStatus, "open">, now: number, draws?: readonly TrialDraw[]): void {
    if (draws !== undefined) {
      this.db.run("UPDATE trial SET status = ?, draws = ?, updated = ? WHERE user = ? AND id = ?", [status, JSON.stringify(draws), now, this.user, id]);
    } else {
      this.db.run("UPDATE trial SET status = ?, updated = ? WHERE user = ? AND id = ?", [status, now, this.user, id]);
    }
  }

  /** Drops every still-open trial on `turn` (called when the turn's reply is released). Returns how many dropped. */
  dropOpenForTurn(turn: string, now: number): number {
    const res = this.db.run("UPDATE trial SET status = 'dropped', updated = ? WHERE user = ? AND turn = ? AND status = 'open'", [now, this.user, turn]);
    return res.changes;
  }
}
