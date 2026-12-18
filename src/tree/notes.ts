// Notes follow the turn (plan §5.1). Every note an agent writes in a turn is recorded against it, with
// what the file held before and after (`files.ts`), and which of those writes stand in each chat's notes
// folder is kept (`tree_applied`). Putting a chat's notes at a turn's start takes back, newest first,
// each standing write of a turn that does not stand there, and puts back, oldest first, each write of a
// turn that does. So a swipe or a delete takes a turn's notes away, flipping back to it puts them back,
// and a branch, started from its source's notes, keeps those of the turns up to its branch point.
//
// The user's own edits are kept through all of it: a write is taken back only while its file holds what
// it wrote, and put back only where its file holds what it was written over. A file the user changed in
// between stays as they left it, and is named. The lead dropping a sub-agent's writes takes them back
// the same way, and they are never put back. Notes no agent wrote in a turn (the user's own, those a
// migration carried) are never touched.
//
// Which turns stand at a turn's start is the turn lane's to say: the tree knows no turn tree.

import type { PgDb } from "../app";
import { retainedSources } from "../app/retained";
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isMissing, oneFileAtATime, writeWhole } from "../app/disk";
import type { TreeChats, TreeWrites } from "./chats";
import { sha256, walk } from "./files";
import { NOTES_FOLDER } from "./layout";
import { versionsKeptOf } from "./settings";
import { type ChatLocation, locate } from "./view";

export interface NotesDeps {
  /** The tree's folder: the global level. */
  files: string;
  /** RPE's database, read at any time. */
  db: PgDb;
  writes: TreeWrites;
  chats: TreeChats;
}

/** Where a chat's notes are put: at the start of the turn at hand. */
export interface NotesAt {
  /** The turns whose notes stand at the turn's start, oldest first: each turn before it on its path, then the turn itself, whose own notes a continue keeps. */
  turns: readonly string[];
  /** The chat this one was branched from, whose notes it starts with the first time its notes are put at a turn; null for a chat that is no branch. */
  branchOf: string | null;
}

/** What putting the notes somewhere did. */
export interface NotesMoved {
  /** Writes taken back. */
  undone: number;
  /** Writes put back. */
  redone: number;
  /** Note files the user changed since a write that was to be taken back or put back: left as they are. */
  kept: string[];
  /** Files a branch started with from its source's notes. */
  started: number;
}

/** A recorded write, without its texts: they are read only for the writes taken back or put back. */
interface WriteRow {
  id: number;
  turn: string;
  path: string;
  /** The hash of what it left; null for a delete. */
  after: string | null;
  /** Its text after was kept (or it was a delete): it can be put back. */
  whole: boolean;
  dropped: number;
  /** Stands in the chat's notes folder now. */
  stands: number;
}

const COLUMNS = "w.id, w.turn, w.path, w.after, (w.text IS NOT NULL OR w.after IS NULL) AS whole, w.dropped";

/** What a file holds, by its hash; null for no file. */
function hashOf(data: string | Uint8Array | null): string | null {
  return data === null ? null : sha256(data);
}

/** Decodes a stored `before` or `text` column into raw bytes (UTF-8 when `b64 === 0`, base64 when `b64 === 1`). */
function decodeStored(value: string | null, b64: number): Uint8Array | null {
  if (value === null) return null;
  return b64 === 1 ? Buffer.from(value, "base64") : Buffer.from(value, "utf8");
}

function sameBytes(a: Uint8Array | null, b: Uint8Array | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

async function readDiskBytes(disk: string): Promise<Uint8Array | null> {
  try {
    return await readFile(disk);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

export class TreeNotes {
  readonly #d: NotesDeps;

  constructor(deps: NotesDeps) {
    this.#d = deps;
  }

  async #location(user: string, chat: string): Promise<(ChatLocation & { character: string; chat: string }) | null> {
    const folders = await this.#d.chats.folders(user, chat);
    return folders === null ? null : { files: this.#d.files, character: folders.character, chat: folders.chat };
  }

  /**
   * Puts the chat's notes as they stood at the start of a turn: the writes of `at.turns` stand, no
   * other turn's do. Run before the turn's agents begin; a chat RPE has not placed has no notes to put.
   */
  async follow(user: string, chat: string, at: NotesAt): Promise<NotesMoved> {
    const moved: NotesMoved = { undone: 0, redone: 0, kept: [], started: 0 };
    const loc = await this.#location(user, chat);
    if (loc === null) return moved;
    const first = ((await this.#d.db.get<{ n: number }>('SELECT count(*)::bigint AS n FROM tree_notes WHERE "user" = $1 AND chat = $2', [user, chat]))?.n ?? 0) === 0;
    if (first && at.branchOf !== null) moved.started = await this.#start(user, loc, at.branchOf, chat);
    const standing = new Set(at.turns);
    const turnIn = at.turns.length === 0 ? "FALSE" : `w.turn IN (${at.turns.map((_, i) => `$${i + 3}`).join(", ")})`;
    const rows = await this.#d.db.all<WriteRow>(
      `SELECT ${COLUMNS}, 1 AS stands FROM tree_applied a JOIN note_version w ON w.id = a.write_id WHERE a."user" = $1 AND a.chat = $2
       UNION ALL
       SELECT ${COLUMNS}, 0 AS stands FROM note_version w WHERE w."user" = $1 AND w.dropped = 0 AND ${turnIn}
         AND NOT EXISTS (SELECT 1 FROM tree_applied a WHERE a."user" = $1 AND a.chat = $2 AND a.write_id = w.id)`,
      [user, chat, ...at.turns],
    );
    await this.#move(user, chat, loc, rows, (w) => w.dropped === 0 && standing.has(w.turn), moved);
    await this.#d.writes.run(
      async (db) => {
        await db.run(
          'INSERT INTO tree_notes ("user", chat, turn) VALUES ($1, $2, $3) ON CONFLICT ("user", chat) DO UPDATE SET turn = EXCLUDED.turn',
          [user, chat, at.turns.at(-1) ?? null],
        );
      },
      "keeping the turn a chat's notes stand at",
    );
    // Versions of turns further back than the setting says, on every path that reaches them, are folded into the notes as they stand.
    const kept = await versionsKeptOf(loc);
    if (kept !== null) await this.fold(user, chat, kept);
    return moved;
  }

  /** Takes back every note an agent (by its handle) wrote in a turn, and keeps them from being put back: the lead dropping a sub-agent's writes. */
  async drop(user: string, chat: string, turn: string, agent: string): Promise<NotesMoved> {
    const moved: NotesMoved = { undone: 0, redone: 0, kept: [], started: 0 };
    const marked = await this.#d.writes.run(
      async (db) => (await db.all<{ id: number }>(
        'UPDATE note_version SET dropped = 1 WHERE "user" = $1 AND turn = $2 AND dropped = 0 AND (agent::jsonb)->>\'id\' = $3 RETURNING id',
        [user, turn, agent],
      )).length,
      "dropping an agent's notes",
    );
    const loc = await this.#location(user, chat);
    if (marked === 0 || loc === null) return moved;
    const rows = await this.#d.db.all<WriteRow>(
      `SELECT ${COLUMNS}, 1 AS stands FROM tree_applied a JOIN note_version w ON w.id = a.write_id WHERE a."user" = $1 AND a.chat = $2`,
      [user, chat],
    );
    await this.#move(user, chat, loc, rows, (w) => w.dropped === 0, moved);
    return moved;
  }

  /**
   * What letting go of the versions of notes written in turns further back than `kept` would take, for the chat: those of a turn that
   * far back on every path that reaches it (the newest end of a path is a node no other node follows), whatever the path, which is
   * the store's `path_node`. Each is folded into the notes as they stand: the notes are not changed, the version goes, and a swipe or a
   * branch that reaches back that far leaves the notes as they stand.
   */
  async foldable(user: string, chat: string, kept: number): Promise<{ ids: number[]; bytes: number }> {
    const stored = async (name: string): Promise<boolean> =>
      (await this.#d.db.get<{ ok: number }>(
        "SELECT 1 AS ok FROM information_schema.tables WHERE table_schema = 'public' AND table_name = $1",
        [name],
      )) !== null;
    if ((await retainedSources(this.#d.db, user, chat, "notes")) || !(await stored("path_node")) || !(await stored("turn"))) return { ids: [], bytes: 0 };
    const nodes = await this.#d.db.all<{ key: string; prev: string | null; turn: string; depth: number }>(
      'SELECT n.key, n.prev, n.turn, n.depth FROM path_node n JOIN turn t ON t."user" = n."user" AND t.id = n.turn WHERE n."user" = $1 AND t.chat = $2',
      [user, chat],
    );
    const children = new Map<string, string[]>();
    for (const n of nodes) if (n.prev !== null) children.set(n.prev, [...(children.get(n.prev) ?? []), n.key]);
    // How far each node is from the newest end of the nearest path below it: the deepest first, so its followers are known.
    const back = new Map<string, number>();
    for (const n of [...nodes].sort((a, b) => b.depth - a.depth)) {
      const after = children.get(n.key) ?? [];
      back.set(n.key, after.length === 0 ? 0 : 1 + Math.min(...after.map((k) => back.get(k) ?? 0)));
    }
    const near = new Set<string>();
    const far = new Set<string>();
    for (const n of nodes) ((back.get(n.key) ?? 0) > kept ? far : near).add(n.turn);
    const turns = [...far].filter((t) => !near.has(t));
    if (turns.length === 0) return { ids: [], bytes: 0 };
    const turnIn = turns.map((_, i) => `$${i + 3}`).join(", ");
    const rows = await this.#d.db.all<{ id: number; bytes: number }>(
      `SELECT id, (COALESCE(length(before), 0) + COALESCE(length(text), 0))::bigint AS bytes FROM note_version WHERE "user" = $1 AND chat = $2 AND turn IN (${turnIn})`,
      [user, chat, ...turns],
    );
    return { ids: rows.map((r) => r.id), bytes: rows.reduce((sum, r) => sum + r.bytes, 0) };
  }

  /** Lets go of the versions `foldable` names, and of which of them stood in the notes folder: how many went. */
  async fold(user: string, chat: string, kept: number): Promise<number> {
    const { ids } = await this.foldable(user, chat, kept);
    if (ids.length === 0) return 0;
    const idIn = ids.map((_, i) => `$${i + 3}`).join(", ");
    return await this.#d.writes.run(async (db) => {
      if (await retainedSources(db, user, chat, "notes")) return 0;
      await db.run(
        `DELETE FROM tree_applied WHERE "user" = $1 AND chat = $2 AND write_id IN (${idIn})`,
        [user, chat, ...ids],
      );
      await db.run(
        `DELETE FROM note_version WHERE "user" = $1 AND chat = $2 AND id IN (${idIn})`,
        [user, chat, ...ids],
      );
      return ids.length;
    }, "folding old note versions into the notes");
  }

  /**
   * Records a note's text as the version a turn the migration carried wrote (the old engine its writer): what the file held before, and
   * what it left. It stands in the chat's notes folder exactly when `stands` (that turn stands on the chat's path), so that showing an
   * earlier carried reply again puts its notes back as for RPE's own.
   */
  async recordVersion(user: string, chat: string, turn: string, path: string, before: string | null, after: string | null, by: { id: string; definition: string }, at: number, stands: boolean): Promise<void> {
    await this.#d.writes.run(async (db) => {
      const row = await db.get<{ id: number }>(
        'INSERT INTO note_version ("user", chat, turn, agent, path, before, after, text, at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id',
        [user, chat, turn, JSON.stringify(by), path, before, hashOf(after), after, at],
      );
      if (stands && row !== null) {
        await db.run('INSERT INTO tree_applied ("user", chat, write_id) VALUES ($1, $2, $3)', [user, chat, row.id]);
      }
    }, "recording a carried note's version");
  }

  /**
   * Forgets the versions the migration recorded for a chat (`recordVersion`, whose writer's id is `carried`) and the standing it gave
   * them, so a later run that replaces the chat's imported turns leaves no version of a turn that is gone. RPE's own writes stay.
   */
  async forgetCarried(user: string, chat: string): Promise<void> {
    await this.#d.writes.run(async (db) => {
      const carried = 'SELECT id FROM note_version WHERE "user" = $1 AND chat = $2 AND (agent::jsonb)->>\'id\' = \'carried\'';
      await db.run(`DELETE FROM tree_applied WHERE "user" = $1 AND chat = $2 AND write_id IN (${carried})`, [user, chat]);
      await db.run('DELETE FROM note_version WHERE "user" = $1 AND chat = $2 AND (agent::jsonb)->>\'id\' = \'carried\'', [user, chat]);
    }, "forgetting the note versions a migration carried");
  }

  /** What a write found and what it left, as raw bytes (supporting both UTF-8 text and binary writes). */
  async #texts(id: number): Promise<{ before: Uint8Array | null; text: Uint8Array | null }> {
    const row = await this.#d.db.get<{ before: string | null; text: string | null; before_b64: number; text_b64: number }>(
      "SELECT before, text, before_b64, text_b64 FROM note_version WHERE id = $1",
      [id],
    );
    return row === null ? { before: null, text: null } : { before: decodeStored(row.before, row.before_b64), text: decodeStored(row.text, row.text_b64) };
  }

  /** Puts each file the rows name as the writes `stays` keeps would leave it, the user's changes kept, and records which writes stand. */
  async #move(user: string, chat: string, loc: ChatLocation, rows: readonly WriteRow[], stays: (w: WriteRow) => boolean, moved: NotesMoved): Promise<void> {
    const byPath = new Map<string, WriteRow[]>();
    for (const row of rows) byPath.set(row.path, [...(byPath.get(row.path) ?? []), row]);
    for (const [path, writes] of byPath) {
      const standing = writes.filter((r) => r.stands === 1).sort((a, b) => b.id - a.id);
      const missing = writes.filter((r) => r.stands === 0 && stays(r)).sort((a, b) => a.id - b.id);
      // A file whose newest standing write stays, with nothing to put back, is where it should be.
      if (missing.length === 0 && (standing[0] === undefined || stays(standing[0]))) continue;
      const lookup = await locate(loc, path);
      // Agents write in `notes` (notes & workspace) and `generated` (turn folders); never touch user (`yours`) files.
      if (!lookup.ok || lookup.at.level !== "chat" || lookup.at.kind === "yours" || lookup.at.disk === null || lookup.at.is === "folder") continue;
      const disk = lookup.at.disk;
      await oneFileAtATime(disk, async () => {
        const held = await readDiskBytes(disk);
        let data = held;
        let kept = false;
        // Taken back, newest first, down to the first write that stays or that the file no longer holds.
        const undone: WriteRow[] = [];
        for (const w of standing) {
          if (stays(w)) break;
          if (hashOf(data) !== w.after) {
            kept = true;
            break;
          }
          data = (await this.#texts(w.id)).before;
          undone.push(w);
        }
        // Put back, oldest first, each that the file holds what it was written over. A write recorded before its text was kept cannot be.
        const redone: WriteRow[] = [];
        for (const w of missing) {
          if (!w.whole) continue;
          const texts = await this.#texts(w.id);
          if (hashOf(data) !== hashOf(texts.before)) {
            kept = true;
            continue;
          }
          data = texts.text;
          redone.push(w);
        }
        if (!sameBytes(data, held)) {
          if (data === null) await rm(disk, { force: true });
          else {
            await mkdir(dirname(disk), { recursive: true });
            await writeWhole(disk, data);
          }
        }
        if (undone.length + redone.length > 0) {
          await this.#d.writes.run(async (db) => {
            for (const w of undone) await db.run('DELETE FROM tree_applied WHERE "user" = $1 AND chat = $2 AND write_id = $3', [user, chat, w.id]);
            for (const w of redone) await db.run('INSERT INTO tree_applied ("user", chat, write_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [user, chat, w.id]);
          }, "keeping which notes stand");
        }
        moved.undone += undone.length;
        moved.redone += redone.length;
        if (kept) moved.kept.push(path);
      });
    }
  }

  /**
   * A branch's notes folder, the first time its notes are put at a turn: its source's notes as they
   * stand, with which writes stand in them, so putting them at the branch's turn leaves the notes of its
   * branch point. A branch whose folder holds notes already (a migration carried them) keeps its own.
   */
  async #start(user: string, loc: ChatLocation & { character: string; chat: string }, from: string, chat: string): Promise<number> {
    const source = await this.#location(user, from);
    const own = await locate(loc, NOTES_FOLDER);
    if (source === null || !own.ok || own.at.disk === null) return 0;
    if (own.at.is === "folder") for await (const e of walk(loc, "chat", [NOTES_FOLDER], own.at.disk, Number.POSITIVE_INFINITY)) if (!e.folder) return 0;
    const theirs = await locate(source, NOTES_FOLDER);
    if (!theirs.ok || theirs.at.is !== "folder" || theirs.at.disk === null) return 0;
    let started = 0;
    for await (const e of walk(source, "chat", [NOTES_FOLDER], theirs.at.disk, Number.POSITIVE_INFINITY)) {
      if (e.folder) continue;
      const to = join(own.at.disk, ...e.rest.slice(1));
      const data = await readFile(e.disk);
      await mkdir(dirname(to), { recursive: true });
      await writeWhole(to, data);
      started++;
    }
    await this.#d.writes.run(
      async (db) => {
        await db.run(
          'INSERT INTO tree_applied ("user", chat, write_id) SELECT "user", $3, write_id FROM tree_applied WHERE "user" = $1 AND chat = $2 ON CONFLICT DO NOTHING',
          [user, from, chat],
        );
      },
      "starting a branch's notes",
    );
    return started;
  }
}
