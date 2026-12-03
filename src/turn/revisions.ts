// The revisions of past turns he asked for (plan §7.8), as RPE keeps them (`turn_revision`, harness step 30): one row by revision, kept
// from its start. It names the chat, the attempt begun for it (`UserStore.reviseTurn`, a turn of kind `revise`), the turn it revises and
// what he asked; where it stands (`running` while its run goes on, then `applied` once its swipe stands, `paste` where the text waits for
// him to paste it, `failed`, or `discarded`); the text the attempt wrote; and its report. The store keeps the attempt and its changes;
// this keeps what a revision is beside them. A row is the user's alone, and is never removed: a discarded revision stays, so what he
// asked and what came of it can still be read.

import type { Database } from "bun:sqlite";
import type { NotApplied, PathReport } from "../store";

export const REVISION_STATUSES = ["running", "applied", "paste", "failed", "discarded"] as const;
export type RevisionStatus = (typeof REVISION_STATUSES)[number];

/** What came of a revision, kept as one JSON text. */
export interface RevisionReport {
  /** What of the turns after the revised one no longer applies on top of the attempt. */
  notApplied: NotApplied[];
  /** The turns applied again on top of the attempt: the stretch to look over; null where none was. */
  rebased: PathReport["rebased"];
  /** The sessions the run told what the turn was and what it is now, by key. */
  told: string[];
  /**
   * The swipe the attempt stands as, recorded the moment Lumiverse answered its addition: its message, its place among the message's
   * swipes and its date as Lumiverse gave them, and the hash of the text Lumiverse stored; null where none was added. A revision that
   * holds one is never given another.
   */
  swipe: { message: string; index: number; date: number | null; hash: string } | null;
  /**
   * A swipe asked of Lumiverse whose answer is not on the row yet, kept before it was asked: the message, the hash of each swipe's stored
   * text it held then, in order (`hashes`), how many that was, and when (milliseconds). The swipe it added is one the message holds later
   * that those kept do not account for, each kept hash accounting for one swipe of that hash wherever it now stands; no date and no text
   * of the revision's is compared. A row kept before `hashes` was is read by its count alone. Null or absent where no such try stands.
   */
  tried?: { message: string; count: number; at: number; hashes?: string[] } | null;
  /** Why it failed, or the refusal of its swipe, whole; null where nothing failed. */
  error: string | null;
}

export interface RevisionRow {
  id: string;
  chat: string;
  /** The attempt begun for it: a turn of kind `revise`. */
  turn: string;
  /** The turn it revises. */
  revises: string;
  /** What he asked changed, in his words. */
  asked: string;
  status: RevisionStatus;
  /** The text the attempt wrote; null until it wrote one. */
  text: string | null;
  report: RevisionReport | null;
  created: number;
  /** When it last came to an end; null while it runs. */
  ended: number | null;
}

interface RevisionDb {
  id: string;
  chat: string;
  turn: string;
  revises: string;
  asked: string;
  status: string;
  text: string | null;
  report: string | null;
  created: number;
  ended: number | null;
}

const COLUMNS = "id, chat, turn, revises, asked, status, text, report, created, ended";

const rowOf = (r: RevisionDb): RevisionRow => ({ ...r, status: r.status as RevisionStatus, report: r.report === null ? null : (JSON.parse(r.report) as RevisionReport) });

/** Keeps a revision as it starts, `running`, inside a queued write. */
export function keepRevision(into: Database, user: string, row: { id: string; chat: string; turn: string; revises: string; asked: string; created: number }): void {
  into.run("INSERT INTO turn_revision (user, chat, id, turn, revises, asked, status, created) VALUES (?, ?, ?, ?, ?, ?, 'running', ?)", [user, row.chat, row.id, row.turn, row.revises, row.asked, row.created]);
}

/** One revision; null where the user has none by that id. */
export function revisionOf(db: Database, user: string, id: string): RevisionRow | null {
  const r = db.query<RevisionDb, [string, string]>(`SELECT ${COLUMNS} FROM turn_revision WHERE user = ? AND id = ?`).get(user, id);
  return r === null ? null : rowOf(r);
}

/** A chat's revisions, the newest first. */
export function revisionsOf(db: Database, user: string, chat: string): RevisionRow[] {
  return db.query<RevisionDb, [string, string]>(`SELECT ${COLUMNS} FROM turn_revision WHERE user = ? AND chat = ? ORDER BY created DESC, id`).all(user, chat).map(rowOf);
}

/** The revision an attempt was begun for, by the attempt's turn; null where the turn is no revision's attempt. */
export function revisionFor(db: Database, user: string, turn: string): RevisionRow | null {
  const r = db.query<RevisionDb, [string, string]>(`SELECT ${COLUMNS} FROM turn_revision WHERE user = ? AND turn = ?`).get(user, turn);
  return r === null ? null : rowOf(r);
}

/** Every revision kept as running, whoever's, the oldest first: at a start, those RPE stopped during. */
export function runningRevisions(db: Database): (RevisionRow & { user: string })[] {
  return db.query<RevisionDb & { user: string }, []>(`SELECT user, ${COLUMNS} FROM turn_revision WHERE status = 'running' ORDER BY created, id`).all().map((r) => ({ ...rowOf(r), user: r.user }));
}

/**
 * The user's revisions that did not come to be applied (nor were discarded) and hold a swipe Lumiverse added, or a try of one whose answer
 * never reached RPE, the oldest first: what is left of each is finished.
 */
export function revisionsToFinish(db: Database, user: string): RevisionRow[] {
  return db
    .query<RevisionDb, [string]>(
      `SELECT ${COLUMNS} FROM turn_revision WHERE user = ? AND status IN ('running', 'paste', 'failed') AND (json_extract(report, '$.swipe') IS NOT NULL OR json_extract(report, '$.tried') IS NOT NULL) ORDER BY created, id`,
    )
    .all(user)
    .map(rowOf);
}

/**
 * Where a revision now stands, inside a queued write: its status, and the text and the report where given (each left as it was where
 * not), with when it came to an end (none while it runs again, as its swipe is tried again). A discarded revision stays discarded:
 * nothing but a discard is written over it. The row as it now stands; null where the user has no revision by that id.
 */
export function endRevision(into: Database, user: string, id: string, end: { status: RevisionStatus; text?: string | null; report?: RevisionReport | null }, now: number): RevisionRow | null {
  const sets = ["status = ?", "ended = ?"];
  const values: (string | number | null)[] = [end.status, end.status === "running" ? null : now];
  if (end.text !== undefined) {
    sets.push("text = ?");
    values.push(end.text);
  }
  if (end.report !== undefined) {
    sets.push("report = ?");
    values.push(end.report === null ? null : JSON.stringify(end.report));
  }
  into.run(`UPDATE turn_revision SET ${sets.join(", ")} WHERE user = ? AND id = ? AND (status <> 'discarded' OR ? = 'discarded')`, [...values, user, id, end.status]);
  return revisionOf(into, user, id);
}
