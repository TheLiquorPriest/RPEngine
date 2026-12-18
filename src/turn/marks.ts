// The marks a turn carries, each a mark of its own apart from its run's status (plan §6.3, §10.8, §10.10, R-25):
// interrupted (RPE restarted while a run of it went on), saved otherwise (what Lumiverse saved is not
// what was released, beyond the prefill in front and a continue's join), its own reply edited in the chat
// after it was saved (with that message and when it was found), and standing on a message of the player's
// he edited, or inserted before it, since the turn was played (with which message and when). Kept by turn
// in the harness database (`turn_mark`), every row carrying the user; given with the turn in the chat's list
// and in its detail.

import type { PgDb, PgTx } from "../app";
import type { Writes } from "./kv";
import { pgTextArray } from "../store/pg-sql";

/** What a mark says of its turn. */
export type MarkKind = "interrupted" | "saved-otherwise" | "edited-reply" | "edited-message" | "inserted-message";

/** One mark of a turn: its kind, the message it names (the edited reply, or the player's edited or inserted one; null for the rest), and when it was set. */
export interface TurnMark {
  kind: MarkKind;
  message: string | null;
  at: number;
}

interface MarkRow {
  turn: string;
  kind: MarkKind;
  message: string;
  at: number;
}

export class TurnMarks {
  constructor(
    private readonly db: PgDb,
    private readonly writes: Writes,
  ) {}

  /** Sets a mark on each of `turns`, inside a write; one already set (the same kind, and message) keeps the time it was first set. */
  async set(db: PgTx, user: string, turns: readonly string[], kind: MarkKind, at: number, message: string | null = null): Promise<void> {
    const msg = message ?? "";
    for (const turn of turns) {
      await db.run(
        'INSERT INTO turn_mark ("user", turn, kind, message, at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT ("user", turn, kind, message) DO NOTHING',
        [user, turn, kind, msg, at],
      );
    }
  }

  /** Sets marks in a write of its own. */
  async mark(user: string, turns: readonly string[], kind: MarkKind, at: number, message: string | null = null): Promise<void> {
    if (turns.length === 0) return;
    await this.writes.run(async (db) => await this.set(db, user, turns, kind, at, message), `marking turns ${kind}`);
  }

  /** A continue's held turn joining the turn it extended, inside the write: its marks become that turn's. */
  async join(db: PgTx, user: string, held: string, into: string): Promise<void> {
    await db.run(
      'INSERT INTO turn_mark ("user", turn, kind, message, at) SELECT "user", $1, kind, message, at FROM turn_mark WHERE "user" = $2 AND turn = $3 ON CONFLICT ("user", turn, kind, message) DO NOTHING',
      [into, user, held],
    );
    await db.run('DELETE FROM turn_mark WHERE "user" = $1 AND turn = $2', [user, held]);
  }

  /** The marks of each of `turns`, in the order they were set; a turn with none is left out. */
  async of(user: string, turns: readonly string[]): Promise<Map<string, TurnMark[]>> {
    const out = new Map<string, TurnMark[]>();
    if (turns.length === 0) return out;
    const rows = await this.db.all<MarkRow>(
      `SELECT turn, kind, message, at FROM turn_mark WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")}) ORDER BY at, kind, message`,
      [user, JSON.stringify(turns)],
    );
    for (const r of rows) {
      const mark: TurnMark = { kind: r.kind, message: r.message === "" ? null : r.message, at: r.at };
      const list = out.get(r.turn);
      if (list === undefined) out.set(r.turn, [mark]);
      else list.push(mark);
    }
    return out;
  }

  /** The marks of one turn. */
  async ofTurn(user: string, turn: string): Promise<TurnMark[]> {
    return (await this.of(user, [turn])).get(turn) ?? [];
  }
}
