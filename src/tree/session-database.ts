// Where RPH keeps each root session's database (RPH build 2, which runs its agents on pi durable: the
// contract's `DurablePort`): `rph.sqlite`, with its `-wal` and `-shm` beside it, in that session's own
// folder (plan §5 `sessions/<session-id>/`), so the Storage page counts it with its session and a prune
// of a closed session's folder takes it whole. A scene's session, a talk thread and a job each have
// their own: in the chat's folder, or for a job of no chat under the jobs folder (C-23), whose
// `sessions/` is that job's chat level. RPH makes the folder when it opens the database; the port only
// answers where it is, and places nothing: RPH also asks it of sessions it merely lists or looks for,
// whose folders a prune may have taken, and of chats RPE has never taken on, whose reads make nothing.
// A turn and a job place their chat before RPH opens its database. The same layout read backwards
// names the root session a store of the tree is the database of, for a backup that copies it through RPH.

import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { DurablePort } from "../shared/host-contracts";
import { isMissing } from "../app/disk";
import type { ChatFolders } from "./chats";
import { CHATS_FOLDER, id8, JOBS_FOLDER, SESSIONS_FOLDER } from "./layout";
import { safeId } from "./view";

/** A chat's or root session's database, by its name in its folder. */
export const SESSION_DATABASE = "rph.sqlite";

/** The backup copy Pi 1.8.0 leaves beside a session database before changing its schema (4.55). */
export const SCHEMA_2_COPY = "rph.schema-2.sqlite";

/** Where the database of a chat RPE has not taken on would be: no chat's folder, so nothing is ever there. */
const NOT_PLACED = ".not-placed";

/** Whether a file of a chat or session folder is its database, or the log or shared memory SQLite keeps beside it. */
export function isSessionDatabase(name: string): boolean {
  return name === SESSION_DATABASE || name === `${SESSION_DATABASE}-wal` || name === `${SESSION_DATABASE}-shm`;
}

/** Whether a file is the schema-2 backup copy Pi leaves beside a session's database before migrating it. */
export function isSchema2Copy(name: string): boolean {
  return name === SCHEMA_2_COPY || name === `${SCHEMA_2_COPY}-wal` || name === `${SCHEMA_2_COPY}-shm`;
}

export interface SessionDatabaseDeps {
  /** The tree's folder: the global level. */
  files: string;
  /** A chat's folders, where RPE has taken it on. */
  folders(user: string, chat: string): ChatFolders | null | Promise<ChatFolders | null>;
}

/** The port RPH is given (4.113 (a)): each chat's database beside `sessions/`, each root session of no chat under `jobs/sessions/`, and where earlier builds kept per-session databases. */
export function sessionDatabases(deps: SessionDatabaseDeps): DurablePort {
  return {
    async file(owner) {
      if (owner.chat !== undefined) {
        const folders = await deps.folders(owner.user, owner.chat);
        if (folders === null) return join(deps.files, CHATS_FOLDER, NOT_PLACED, id8(owner.chat), SESSION_DATABASE);
        return join(deps.files, CHATS_FOLDER, folders.character, folders.chat, SESSION_DATABASE);
      }
      if (!owner.session) throw new Error("Missing session id");
      const session = safeId("session", owner.session);
      return join(deps.files, JOBS_FOLDER, SESSIONS_FOLDER, session, SESSION_DATABASE);
    },

    async earlier(owner) {
      if (!owner.session) throw new Error("Missing session id");
      const session = safeId("session", owner.session);
      if (owner.chat === undefined) return join(deps.files, JOBS_FOLDER, SESSIONS_FOLDER, session, SESSION_DATABASE);
      const folders = await deps.folders(owner.user, owner.chat);
      if (folders === null) return join(deps.files, CHATS_FOLDER, NOT_PLACED, SESSIONS_FOLDER, session, SESSION_DATABASE);
      return join(deps.files, CHATS_FOLDER, folders.character, folders.chat, SESSIONS_FOLDER, session, SESSION_DATABASE);
    },

    async earlierSessions(owner) {
      const folders = await deps.folders(owner.user, owner.chat);
      if (folders === null) return [];
      const root = join(deps.files, CHATS_FOLDER, folders.character, folders.chat, SESSIONS_FOLDER);
      let entries;
      try {
        entries = await readdir(root, { withFileTypes: true });
      } catch (error) {
        if (isMissing(error)) return [];
        throw error;
      }
      const found: string[] = [];
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        if (await stat(join(root, entry.name, SESSION_DATABASE)).then((s) => s.isFile(), () => false)) found.push(entry.name);
      }
      return found.sort();
    },
  };
}

/** The chat, root session of no chat, or earlier root session a store of the tree is RPH's database of, by its path below the tree's folder; null for any other file, or a chat's folder RPE does not know. */
export function storeOwner(
  path: string,
  user: string,
  placed: readonly { chat: string; character: string; folder: string }[],
): { user: string; chat: string } | { user: string; session: string } | { user: string; chat?: string; session: string; earlier: true } | null {
  const parts = path.split("/");
  if (parts.at(-1) !== SESSION_DATABASE) return null;
  if (parts.length === 4 && parts[0] === JOBS_FOLDER && parts[1] === SESSIONS_FOLDER) return { user, session: parts[2] as string };
  if (parts.length === 4 && parts[0] === CHATS_FOLDER) {
    const chat = placed.find((c) => c.character === parts[1] && c.folder === parts[2]);
    return chat === undefined ? null : { user, chat: chat.chat };
  }
  if (parts.length === 6 && parts[0] === CHATS_FOLDER && parts[3] === SESSIONS_FOLDER) {
    const chat = placed.find((c) => c.character === parts[1] && c.folder === parts[2]);
    return chat === undefined ? null : { user, chat: chat.chat, session: parts[4] as string, earlier: true };
  }
  return null;
}
