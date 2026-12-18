// What a page reads of a turn, worked out from the state at the turn's end and stored with the
// turn's node on PostgreSQL (plan 4.1.1.3 W2).

import { hashJson } from "../shared/hash";
import { pgTextArray } from "./pg-sql";
import type { PgQueryable } from "./postgres/client";
import { STORE_DEFAULTS, type Store, type UserStore } from "./store";

/** What a row holds of its turn: the Journal's notes or the line under its reply. */
export type TurnReadKind = "notes" | "line";

/** What names the state at a turn's end in this store now (UTF-8 safe for PostgreSQL TEXT columns). */
export async function turnMark(s: UserStore, turn: string): Promise<string> {
  return hashJson([await s.foldKey(turn)]);
}

/** A node's read as stored: the reader's key for it, and what it gave (JSON). */
export interface TurnRead {
  key: string;
  value: string;
}

/** A read worked out from the state at a turn's end, to be stored with the turn's node. */
export interface TurnReadMade extends TurnRead {
  node: string;
  mark: string;
}

/** The rows of `kind` stored for `nodes` under the store's fingerprint, by node. */
export async function storedTurnReads(
  store: Store,
  user: string,
  kind: TurnReadKind,
  nodes: readonly string[],
): Promise<Map<string, TurnRead>> {
  if (nodes.length === 0) return new Map();
  const rows = await store.db.all<{ node: string; key: string; value: string }>(
    `SELECT node, key, value FROM turn_read
     WHERE "user" = $1 AND kind = $2 AND fingerprint = $3 AND node = ANY(${pgTextArray("$4")})`,
    [user, kind, store.fingerprint, JSON.stringify(nodes)],
  );
  return new Map(rows.map((r) => [r.node, { key: r.key, value: r.value }]));
}

/**
 * Stores each turn's read of `kind` with its node, replacing the row the node had.
 * A read whose turn's state moved or whose turn is no longer done/cut is skipped.
 */
export async function storeTurnReads(
  store: Store,
  user: string,
  kind: TurnReadKind,
  rows: ReadonlyMap<string, TurnReadMade>,
): Promise<void> {
  const s = store.user(user);
  for (const [turn, read] of rows) {
    const row = await s.turn(turn);
    if (row === null || row.node !== read.node || (row.status !== "done" && row.status !== "cut")) continue;
    if ((await turnMark(s, turn)) !== read.mark) continue;
    await store.db.run(
      `INSERT INTO turn_read ("user", node, kind, fingerprint, key, value) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT ("user", node, kind) DO UPDATE SET fingerprint = excluded.fingerprint, key = excluded.key, value = excluded.value`,
      [user, read.node, kind, store.fingerprint, read.key, read.value],
    );
  }
}

/** The application's write queue, as a reader stores its rows through it. */
export interface TurnReadWrites {
  run<T>(write: (db: PgQueryable) => Promise<T> | T, label?: string): Promise<T>;
}

/** Stores reads a reader worked out, in a write of their own that the read does not wait for. */
export type KeepTurnReads = (store: Store, user: string, kind: TurnReadKind, rows: ReadonlyMap<string, TurnReadMade>) => void;

/** A keeper that stores through `writes`; `failed` is told why a write did not land. */
export function turnReadKeeper(writes: TurnReadWrites, failed: (error: unknown) => void): KeepTurnReads {
  return (store, user, kind, rows) => {
    if (rows.size === 0) return;
    void writes
      .run(() => storeTurnReads(store, user, kind, rows), kind === "notes" ? "the Journal's notes worked out" : "the lines under replies worked out")
      .catch(failed);
  };
}

/** The most of a chat's newest turns a turn's end works out what they show for (`afterTurns`). */
export const ENDED_MOST = STORE_DEFAULTS.statesPerChat;

/** How long after a chat's last write a turn's end is taken as done (`afterTurns`). */
export const SETTLED_MS = 500;

/** Calls `ended` for each chat a write changed once writes settle and no run goes on. */
export function afterTurns(
  store: Store,
  running: (user: string, chat: string) => boolean,
  ended: (user: string, chat: string) => Promise<void>,
  failed: (error: unknown) => void,
  settledMs = SETTLED_MS,
): () => void {
  const pending = new Map<string, { user: string; chat: string }>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let passing = false;
  const arm = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => void settle(), settledMs);
    timer.unref();
  };
  const settle = async (): Promise<void> => {
    timer = undefined;
    if (passing) return arm();
    passing = true;
    try {
      const due = [...pending];
      pending.clear();
      for (const [key, at] of due) {
        if (running(at.user, at.chat)) {
          pending.set(key, at);
          continue;
        }
        await ended(at.user, at.chat).catch(failed);
      }
    } finally {
      passing = false;
    }
    if (pending.size > 0 && timer === undefined) arm();
  };
  const stop = store.onWrite((user, chats) => {
    for (const chat of chats ?? []) pending.set(`${user}\u0000${chat}`, { user, chat });
    if (pending.size > 0) arm();
  });
  return () => {
    stop();
    clearTimeout(timer);
  };
}

/** The newest of `turns` whose node holds no row of `kind` under that key, back to the first that does. */
export async function endedRowless(
  store: Store,
  user: string,
  kind: TurnReadKind,
  turns: readonly { turn: string; key: string | null }[],
): Promise<string[]> {
  const s = store.user(user);
  const newest: { turn: string; node: string; key: string }[] = [];
  for (const t of turns.slice(-ENDED_MOST)) {
    const row = await s.turn(t.turn);
    if (t.key === null || row === null || (row.status !== "done" && row.status !== "cut")) continue;
    newest.push({ turn: t.turn, node: row.node, key: t.key });
  }
  const rows = await storedTurnReads(store, user, kind, newest.map((t) => t.node));
  const out: string[] = [];
  for (const t of [...newest].reverse()) {
    if (rows.get(t.node)?.key === t.key) break;
    out.unshift(t.turn);
  }
  return out;
}
