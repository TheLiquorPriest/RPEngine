// RPE's record of the messages it hid in Lumiverse (plan 3.2.1 item 11), the story area's table `story_hidden`: one row a message, by
// the user and the chat, with when RPE hid it and the turn after which it did, when Lumiverse answered that it had hidden it
// (`landed_at`, null until then), and when he showed it again himself (`released_at`, null while it stays RPE's). It is the truth of
// RPE's own marks: Lumiverse's `extra.hidden` reads the same whoever set it, and its events may be missed, so RPE reads its record,
// never those events, to know what it hid.
//
// A row is written before Lumiverse is asked, unlanded; it is landed once Lumiverse answers, and taken back where Lumiverse refused.
// Where no answer came (or RPE stopped before it asked), the row stays unlanded, and the next plan settles it from the path: a message
// shown is no message RPE hid (its row goes, and it is planned again), one hidden is RPE's (its row is landed). Only a landed row whose
// message the path shows again is his unhide, released; a released row stays, so RPE never hides that message again. Before Unhide all
// asks Lumiverse to show a batch, its rows are unlanded, so a lost answer is settled the same way and never read as his unhide. A row goes
// when its message is deleted, its chat is deleted, or RPE showed the message again on his word. A fork copies the rows of the messages it
// copied, under their new ids (Lumiverse copies `extra` on a fork, the hidden mark with it).

import type { Database } from "bun:sqlite";

/** One row of `story_hidden`, the table the story area's second migration makes (`schema.ts`): a message RPE hid. */
export interface HiddenRow {
  message: string;
  hiddenAt: number;
  turn: string | null;
  /** When Lumiverse answered that it hid it; null while that is not known. */
  landedAt: number | null;
  /** When he showed it again himself; null while it stays RPE's. */
  releasedAt: number | null;
}

interface Row {
  message: string;
  hidden_at: number;
  turn: string | null;
  landed_at: number | null;
  released_at: number | null;
}

/** Every row of the chat, oldest first. */
export function hiddenRows(db: Database, user: string, chat: string): HiddenRow[] {
  return db
    .query<Row, [string, string]>("SELECT message, hidden_at, turn, landed_at, released_at FROM story_hidden WHERE user = ? AND chat = ? ORDER BY hidden_at, rowid")
    .all(user, chat)
    .map((r) => ({ message: r.message, hiddenAt: r.hidden_at, turn: r.turn, landedAt: r.landed_at, releasedAt: r.released_at }));
}

/** The chat's rows by what they say: RPE's own and landed, RPE's own with Lumiverse's answer not known, and those he showed again himself. */
export interface HiddenSets {
  landed: Set<string>;
  unlanded: Set<string>;
  released: Set<string>;
}

export function hiddenSets(db: Database, user: string, chat: string): HiddenSets {
  const out: HiddenSets = { landed: new Set(), unlanded: new Set(), released: new Set() };
  for (const r of hiddenRows(db, user, chat)) (r.releasedAt !== null ? out.released : r.landedAt !== null ? out.landed : out.unlanded).add(r.message);
  return out;
}

/** Rows for messages RPE is about to hide, unlanded; a row it holds already stays as it is. */
export function keepHidden(db: Database, user: string, chat: string, messages: readonly string[], at: number, turn: string | null): void {
  const insert = db.query("INSERT OR IGNORE INTO story_hidden (user, chat, message, hidden_at, turn, landed_at, released_at) VALUES (?, ?, ?, ?, ?, NULL, NULL)");
  db.transaction(() => {
    for (const message of messages) insert.run(user, chat, message, at, turn);
  })();
}

/** Lumiverse answered that these messages are hidden (or the path shows them hidden): their rows, not released, are landed. */
export function landHidden(db: Database, user: string, chat: string, messages: readonly string[], at: number): void {
  const update = db.query("UPDATE story_hidden SET landed_at = ? WHERE user = ? AND chat = ? AND message = ? AND released_at IS NULL");
  db.transaction(() => {
    for (const message of messages) update.run(at, user, chat, message);
  })();
}

/** RPE is about to ask Lumiverse to show these messages again: until it answers, their rows say nothing of what Lumiverse holds. */
export function unlandHidden(db: Database, user: string, chat: string, messages: readonly string[]): void {
  const update = db.query("UPDATE story_hidden SET landed_at = NULL WHERE user = ? AND chat = ? AND message = ? AND released_at IS NULL");
  db.transaction(() => {
    for (const message of messages) update.run(user, chat, message);
  })();
}

/** He showed these messages again himself: their landed rows are released, and RPE never hides them again. An unlanded row is left. */
export function releaseHidden(db: Database, user: string, chat: string, messages: readonly string[], at: number): number {
  const update = db.query("UPDATE story_hidden SET released_at = ? WHERE user = ? AND chat = ? AND message = ? AND released_at IS NULL AND landed_at IS NOT NULL");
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
  const insert = db.query("INSERT OR IGNORE INTO story_hidden (user, chat, message, hidden_at, turn, landed_at, released_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
  db.transaction(() => {
    for (const r of rows) {
      const copy = ids[r.message];
      if (copy !== undefined) insert.run(user, to, copy, r.hiddenAt, r.turn, r.landedAt, r.releasedAt);
    }
  })();
}
