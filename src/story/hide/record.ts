// RPE's record of the messages it hid in Lumiverse (plan 3.2.1 item 11), the story area's table `story_hidden`: one row a message, by
// the user and the chat, with when RPE hid it and the turn after which it did, and when he showed it again himself (`released_at`, null
// while it stays RPE's). It is the truth of RPE's own marks: Lumiverse's `extra.hidden` reads the same whoever set it, and its events
// may be missed, so RPE reads its record, never those events, to know what it hid. A row is written before Lumiverse is asked and taken
// back where Lumiverse refused; a released row stays, so RPE never hides that message again; a row goes when its message is deleted,
// its chat is deleted, or RPE showed the message again on his word. A fork copies the rows of the messages it copied, under their new
// ids (Lumiverse copies `extra` on a fork, the hidden mark with it).

import type { Database } from "bun:sqlite";

/** One row of `story_hidden`, the table the story area's second migration makes (`schema.ts`): a message RPE hid. */
export interface HiddenRow {
  message: string;
  hiddenAt: number;
  turn: string | null;
  /** When he showed it again himself; null while it stays RPE's. */
  releasedAt: number | null;
}

interface Row {
  message: string;
  hidden_at: number;
  turn: string | null;
  released_at: number | null;
}

/** Every row of the chat, oldest first. */
export function hiddenRows(db: Database, user: string, chat: string): HiddenRow[] {
  return db
    .query<Row, [string, string]>("SELECT message, hidden_at, turn, released_at FROM story_hidden WHERE user = ? AND chat = ? ORDER BY hidden_at, rowid")
    .all(user, chat)
    .map((r) => ({ message: r.message, hiddenAt: r.hidden_at, turn: r.turn, releasedAt: r.released_at }));
}

/** The messages of the chat RPE hid and holds as its own (not released), and those he showed again himself. */
export function hiddenSets(db: Database, user: string, chat: string): { held: Set<string>; released: Set<string> } {
  const held = new Set<string>();
  const released = new Set<string>();
  for (const r of hiddenRows(db, user, chat)) (r.releasedAt === null ? held : released).add(r.message);
  return { held, released };
}

/** Rows for messages RPE is about to hide; a row it holds already stays as it is. */
export function keepHidden(db: Database, user: string, chat: string, messages: readonly string[], at: number, turn: string | null): void {
  const insert = db.query("INSERT OR IGNORE INTO story_hidden (user, chat, message, hidden_at, turn, released_at) VALUES (?, ?, ?, ?, ?, NULL)");
  db.transaction(() => {
    for (const message of messages) insert.run(user, chat, message, at, turn);
  })();
}

/** He showed these messages again himself: their rows are released, and RPE never hides them again. */
export function releaseHidden(db: Database, user: string, chat: string, messages: readonly string[], at: number): number {
  const update = db.query("UPDATE story_hidden SET released_at = ? WHERE user = ? AND chat = ? AND message = ? AND released_at IS NULL");
  let changed = 0;
  db.transaction(() => {
    for (const message of messages) changed += update.run(at, user, chat, message).changes;
  })();
  return changed;
}

/** The rows of these messages gone, released or not. */
export function dropHidden(db: Database, user: string, chat: string, messages: readonly string[]): void {
  const remove = db.query("DELETE FROM story_hidden WHERE user = ? AND chat = ? AND message = ?");
  db.transaction(() => {
    for (const message of messages) remove.run(user, chat, message);
  })();
}

/** Every row of a chat gone (the chat was deleted). */
export function dropChatHidden(db: Database, user: string, chat: string): void {
  db.query("DELETE FROM story_hidden WHERE user = ? AND chat = ?").run(user, chat);
}

/** A fork's copy: each row of `from` whose message the fork copied, under the copy's id in `to`, as it stood. */
export function forkHidden(db: Database, user: string, from: string, to: string, ids: Readonly<Record<string, string>>): void {
  const rows = hiddenRows(db, user, from);
  const insert = db.query("INSERT OR IGNORE INTO story_hidden (user, chat, message, hidden_at, turn, released_at) VALUES (?, ?, ?, ?, ?, ?)");
  db.transaction(() => {
    for (const r of rows) {
      const copy = ids[r.message];
      if (copy !== undefined) insert.run(user, to, copy, r.hiddenAt, r.turn, r.releasedAt);
    }
  })();
}
