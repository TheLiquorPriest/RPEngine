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

import type { PgQueryable } from "../../app";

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
export async function hiddenRows(db: PgQueryable, user: string, chat: string): Promise<HiddenRow[]> {
  const rows = await db.all<Row>(
    'SELECT message, hidden_at, turn, landed_at, released_at FROM story_hidden WHERE "user" = $1 AND chat = $2 ORDER BY hidden_at, message',
    [user, chat],
  );
  return rows.map((r) => ({ message: r.message, hiddenAt: r.hidden_at, turn: r.turn, landedAt: r.landed_at, releasedAt: r.released_at }));
}

/** The chat's rows by what they say: RPE's own and landed, RPE's own with Lumiverse's answer not known, and those he showed again himself. */
export interface HiddenSets {
  landed: Set<string>;
  unlanded: Set<string>;
  released: Set<string>;
}

export async function hiddenSets(db: PgQueryable, user: string, chat: string): Promise<HiddenSets> {
  const out: HiddenSets = { landed: new Set(), unlanded: new Set(), released: new Set() };
  for (const r of await hiddenRows(db, user, chat)) (r.releasedAt !== null ? out.released : r.landedAt !== null ? out.landed : out.unlanded).add(r.message);
  return out;
}

/** Rows for messages RPE is about to hide, unlanded; a row it holds already stays as it is. */
export async function keepHidden(db: PgQueryable, user: string, chat: string, messages: readonly string[], at: number, turn: string | null): Promise<void> {
  await db.tx(async (tx) => {
    for (const message of messages) {
      await tx.run(
        'INSERT INTO story_hidden ("user", chat, message, hidden_at, turn, landed_at, released_at) VALUES ($1, $2, $3, $4, $5, NULL, NULL) ON CONFLICT ("user", chat, message) DO NOTHING',
        [user, chat, message, at, turn],
      );
    }
  });
}

/** Lumiverse answered that these messages are hidden (or the path shows them hidden): their rows, not released, are landed. */
export async function landHidden(db: PgQueryable, user: string, chat: string, messages: readonly string[], at: number): Promise<void> {
  await db.tx(async (tx) => {
    for (const message of messages) {
      await tx.run(
        'UPDATE story_hidden SET landed_at = $1 WHERE "user" = $2 AND chat = $3 AND message = $4 AND released_at IS NULL',
        [at, user, chat, message],
      );
    }
  });
}

/** RPE is about to ask Lumiverse to show these messages again: until it answers, their rows say nothing of what Lumiverse holds. */
export async function unlandHidden(db: PgQueryable, user: string, chat: string, messages: readonly string[]): Promise<void> {
  await db.tx(async (tx) => {
    for (const message of messages) {
      await tx.run(
        'UPDATE story_hidden SET landed_at = NULL WHERE "user" = $1 AND chat = $2 AND message = $3 AND released_at IS NULL',
        [user, chat, message],
      );
    }
  });
}

/** He showed these messages again himself: their landed rows are released, and RPE never hides them again. An unlanded row is left. */
export async function releaseHidden(db: PgQueryable, user: string, chat: string, messages: readonly string[], at: number): Promise<number> {
  let changed = 0;
  await db.tx(async (tx) => {
    for (const message of messages) {
      changed += (
        await tx.run(
          'UPDATE story_hidden SET released_at = $1 WHERE "user" = $2 AND chat = $3 AND message = $4 AND released_at IS NULL AND landed_at IS NOT NULL',
          [at, user, chat, message],
        )
      ).changes;
    }
  });
  return changed;
}

/** The rows of these messages gone, released or not. */
export async function dropHidden(db: PgQueryable, user: string, chat: string, messages: readonly string[]): Promise<void> {
  await db.tx(async (tx) => {
    for (const message of messages) {
      await tx.run('DELETE FROM story_hidden WHERE "user" = $1 AND chat = $2 AND message = $3', [user, chat, message]);
    }
  });
}

/** Every row of a chat gone (the chat was deleted). */
export async function dropChatHidden(db: PgQueryable, user: string, chat: string): Promise<void> {
  await db.run('DELETE FROM story_hidden WHERE "user" = $1 AND chat = $2', [user, chat]);
}

/** A fork's copy: each row of `from` whose message the fork copied, under the copy's id in `to`, as it stood. */
export async function forkHidden(db: PgQueryable, user: string, from: string, to: string, ids: Readonly<Record<string, string>>): Promise<void> {
  const rows = await hiddenRows(db, user, from);
  await db.tx(async (tx) => {
    for (const r of rows) {
      const copy = ids[r.message];
      if (copy !== undefined) {
        await tx.run(
          'INSERT INTO story_hidden ("user", chat, message, hidden_at, turn, landed_at, released_at) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT ("user", chat, message) DO NOTHING',
          [user, to, copy, r.hiddenAt, r.turn, r.landedAt, r.releasedAt],
        );
      }
    }
  });
}
