// Where RPH keeps each root session's database (RPH build 2, which runs its agents on pi durable: the
// contract's `DurablePort`): `rph.sqlite`, with its `-wal` and `-shm` beside it, in that session's own
// folder (plan §5 `sessions/<session-id>/`), so the Storage page counts it with its session and a prune
// of a closed session's folder takes it whole. A scene's session, a talk thread and a job each have
// their own: in the chat's folder, or for a job of no chat under the jobs folder (C-23), whose
// `sessions/` is that job's chat level. RPH makes the folder when it opens the database; the port only
// answers where it is, since RPH also asks it of sessions it merely lists, whose folders a prune may
// have taken.

import { join } from "node:path";
import type { DurablePort } from "rp-harness/contract";
import type { ChatFolders } from "./chats";
import { CHATS_FOLDER, JOBS_FOLDER, SESSIONS_FOLDER } from "./layout";
import { safeId } from "./view";

/** A root session's database, by its name in the session's folder. */
const SESSION_DATABASE = "rph.sqlite";

/** Whether a file of a session's own folder is its database, or the log or shared memory SQLite keeps beside it. */
export function isSessionDatabase(name: string): boolean {
  return name === SESSION_DATABASE || name === `${SESSION_DATABASE}-wal` || name === `${SESSION_DATABASE}-shm`;
}

export interface SessionDatabaseDeps {
  /** The tree's folder: the global level. */
  files: string;
  /** The chat taken on and its folders, laid again should one have gone: the one way a chat gets them. */
  place(user: string, chat: string): Promise<ChatFolders>;
}

/** The port RPH is given: each root session's database in that session's folder. */
export function sessionDatabases(deps: SessionDatabaseDeps): DurablePort {
  return {
    async file(owner) {
      const session = safeId("session", owner.session);
      if (owner.chat === undefined) return join(deps.files, JOBS_FOLDER, SESSIONS_FOLDER, session, SESSION_DATABASE);
      const folders = await deps.place(owner.user, owner.chat);
      return join(deps.files, CHATS_FOLDER, folders.character, folders.chat, SESSIONS_FOLDER, session, SESSION_DATABASE);
    },
  };
}
