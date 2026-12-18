// Named trials stored beside what a turn staged on PostgreSQL (`4.01-means.md` §4.1, task 4.65,
// 4.1.1.3 W2): a working copy of a turn's staged state taken when opened, kept in PostgreSQL so it
// survives an RPE restart with its deterministic seed, ordered call log, staged-state snapshot,
// changes, and recorded draws.

import type { JsonObject } from "../shared/json";
import { pgTextArray } from "./pg-sql";
import type { PgQueryable } from "./postgres/client";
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
  [key: string]: unknown;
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
    private readonly dbSource: PgQueryable | (() => PgQueryable),
    private readonly user: string,
  ) {}

  private get db(): PgQueryable {
    return typeof this.dbSource === "function" ? this.dbSource() : this.dbSource;
  }

  async open(input: OpenTrialInput): Promise<TrialRow> {
    const row = await this.db.get<RawTrialRow>(
      `INSERT INTO trial ("user", turn, chat, name, owner, who, status, seed, base_upto, open_state, base_state, at_clock, at_label, beat, purpose, is_table, calls, changes, draws, kept_until, created, updated)
       VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', '[]', NULL, ?, ?)
       RETURNING *`,
      [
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
      ],
    );
    if (row === null) throw new Error("failed to insert trial row");
    return hydrate(row);
  }

  async openByName(turn: string, name: string): Promise<TrialRow | null> {
    const row = await this.db.get<RawTrialRow>(
      'SELECT * FROM trial WHERE "user" = ? AND turn = ? AND name = ? AND status = \'open\' ORDER BY id DESC LIMIT 1',
      [this.user, turn, name],
    );
    return row ? hydrate(row) : null;
  }

  async openOfOwner(turn: string, owner: string): Promise<TrialRow[]> {
    const rows = await this.db.all<RawTrialRow>(
      'SELECT * FROM trial WHERE "user" = ? AND turn = ? AND owner = ? AND status = \'open\' ORDER BY id',
      [this.user, turn, owner],
    );
    return rows.map(hydrate);
  }

  async openOfTurn(turn: string): Promise<TrialRow[]> {
    const rows = await this.db.all<RawTrialRow>(
      'SELECT * FROM trial WHERE "user" = ? AND turn = ? AND status = \'open\' ORDER BY id',
      [this.user, turn],
    );
    return rows.map(hydrate);
  }

  async allOfTurn(turn: string): Promise<TrialRow[]> {
    const rows = await this.db.all<RawTrialRow>(
      'SELECT * FROM trial WHERE "user" = ? AND turn = ? ORDER BY id',
      [this.user, turn],
    );
    return rows.map(hydrate);
  }

  async allOfTurns(turns: readonly string[]): Promise<TrialRow[]> {
    if (turns.length === 0) return [];
    const rows = await this.db.all<RawTrialRow>(
      `SELECT * FROM trial WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")}) ORDER BY id`,
      [this.user, JSON.stringify(turns)],
    );
    return rows.map(hydrate);
  }

  async appendCall(
    id: number,
    call: TrialCallRecord,
    addedChanges: readonly ChangeInput[],
    addedDraws: readonly TrialDraw[],
    now: number,
  ): Promise<TrialRow> {
    const existing = await this.db.get<RawTrialRow>(
      'SELECT * FROM trial WHERE "user" = ? AND id = ?',
      [this.user, id],
    );
    if (existing === null) throw new Error(`trial ${id} not found`);
    const cur = hydrate(existing);
    const calls = [...cur.calls, call];
    const changes = [...cur.changes, ...addedChanges];
    const draws = [...cur.draws, ...addedDraws];
    await this.db.run(
      'UPDATE trial SET calls = ?, changes = ?, draws = ?, updated = ? WHERE "user" = ? AND id = ?',
      [JSON.stringify(calls), JSON.stringify(changes), JSON.stringify(draws), now, this.user, id],
    );
    return { ...cur, calls, changes, draws, updated: now };
  }

  async updateRemainder(
    id: number,
    patch: {
      openState: StoreState;
      baseState: StoreState;
      baseUpto: number;
      calls: TrialCallRecord[];
      changes: ChangeInput[];
      draws: TrialDraw[];
      keptUntil: number;
      now: number;
    },
  ): Promise<void> {
    await this.db.run(
      'UPDATE trial SET open_state = ?, base_state = ?, base_upto = ?, calls = ?, changes = ?, draws = ?, kept_until = ?, updated = ? WHERE "user" = ? AND id = ?',
      [
        JSON.stringify(patch.openState),
        JSON.stringify(patch.baseState),
        patch.baseUpto,
        JSON.stringify(patch.calls),
        JSON.stringify(patch.changes),
        JSON.stringify(patch.draws),
        patch.keptUntil,
        patch.now,
        this.user,
        id,
      ],
    );
  }

  async setStatus(id: number, status: Exclude<TrialStatus, "open">, now: number, draws?: readonly TrialDraw[]): Promise<void> {
    if (draws !== undefined) {
      await this.db.run(
        'UPDATE trial SET status = ?, draws = ?, updated = ? WHERE "user" = ? AND id = ?',
        [status, JSON.stringify(draws), now, this.user, id],
      );
    } else {
      await this.db.run(
        'UPDATE trial SET status = ?, updated = ? WHERE "user" = ? AND id = ?',
        [status, now, this.user, id],
      );
    }
  }

  async dropOpenForTurn(turn: string, now: number): Promise<number> {
    const res = await this.db.run(
      'UPDATE trial SET status = \'dropped\', updated = ? WHERE "user" = ? AND turn = ? AND status = \'open\'',
      [now, this.user, turn],
    );
    return res.changes;
  }
}
