// What RPE cleans out of its own database and files when RPH forgets a chat's sessions and jobs
// (`TurnEvents.forgotten`, task 4.113 (c)): the runs, told items, marks, halts, prompts, requests,
// approvals, talks, and own jobs belonging to those sessions and jobs, and the tree folders and
// files RPH named. Spend records (`usage`, `call`, `agent_sent`) and story turns/changes stay intact
// so spend reports and branched chats reading those turns continue working.

import type { PgDb, WriteQueue } from "../app";
import { duringCleanup, expiryFilter, retainedLink, retainedSources } from "../app/retained";
import { rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { pgTextArray } from "../store/pg-sql";
import { CHATS_FOLDER, SESSIONS_FOLDER, type ChatFolders } from "../tree";

export interface ClearForgottenDeps {
  db: PgDb;
  writes: WriteQueue;
  files: string;
  chats: { folders(user: string, chat: string): Promise<ChatFolders | null> | ChatFolders | null };
}

export interface ForgottenPayload {
  sessions: readonly string[];
  jobs: readonly string[];
  folders: readonly string[];
  files: readonly string[];
}

/** Removes RPE's host records and tree folders/files named by RPH's `TurnEvents.forgotten`. */
export async function clearForgotten(deps: ClearForgottenDeps, scope: { user: string; chat: string }, taken: ForgottenPayload): Promise<void> {
  return duringCleanup(deps.db, scope.user, () => clearUnpinned(deps, scope, taken));
}

async function clearUnpinned(deps: ClearForgottenDeps, scope: { user: string; chat: string }, payload: ForgottenPayload): Promise<void> {
  const { user, chat } = scope;
  if (await retainedSources(deps.db, user, chat, "scope")) return;
  const sessions: string[] = [];
  for (const id of payload.sessions) {
    if (!(await retainedLink(deps.db, user, "session", id))) sessions.push(id);
  }
  const jobs: string[] = [];
  for (const id of payload.jobs) {
    if (!(await retainedLink(deps.db, user, "job", id))) jobs.push(id);
  }
  const taken = { ...payload, sessions, jobs };
  if (taken.sessions.length > 0 || taken.jobs.length > 0) {
    const sessionsJson = JSON.stringify([...taken.sessions]);
    const jobsJson = JSON.stringify([...taken.jobs]);
    await deps.writes.run(async (into) => {
      if (await retainedSources(into, user, chat, "scope")) throw new Error("unresolved");
      for (const id of sessions) {
        if (await retainedLink(into, user, "session", id)) throw new Error("unresolved");
      }
      for (const id of jobs) {
        if (await retainedLink(into, user, "job", id)) throw new Error("unresolved");
      }
      const unlinked = await expiryFilter(into, user, "own_job");
      const turnRows =
        taken.sessions.length === 0
          ? []
          : await into.all<{ turn: string }>(
              `SELECT DISTINCT turn FROM turn_run WHERE "user" = $1 AND chat = $2 AND session = ANY(${pgTextArray("$3")})`,
              [user, chat, sessionsJson],
            );

      for (const row of turnRows) {
        if (await retainedSources(into, user, chat, "turn", row.turn)) throw new Error("unresolved");
      }
      if (taken.sessions.length > 0) {
        await into.run(`DELETE FROM turn_run WHERE "user" = $1 AND chat = $2 AND session = ANY(${pgTextArray("$3")})`, [user, chat, sessionsJson]);
        await into.run(`DELETE FROM turn_halted WHERE "user" = $1 AND chat = $2 AND session = ANY(${pgTextArray("$3")})`, [user, chat, sessionsJson]);
        await into.run(`DELETE FROM own_job WHERE "user" = $1 AND session = ANY(${pgTextArray("$2")})` + unlinked, [user, sessionsJson]);
        await into.run(`DELETE FROM talk_change WHERE "user" = $1 AND talk = ANY(${pgTextArray("$2")})`, [user, sessionsJson]);
        await into.run(`DELETE FROM talk WHERE "user" = $1 AND id = ANY(${pgTextArray("$2")})`, [user, sessionsJson]);
      }

      if (taken.jobs.length > 0) {
        await into.run(`DELETE FROM own_job WHERE "user" = $1 AND job = ANY(${pgTextArray("$2")})` + unlinked, [user, jobsJson]);
        await into.run(`DELETE FROM consent WHERE "user" = $1 AND chat = $2 AND job = ANY(${pgTextArray("$3")})`, [user, chat, jobsJson]);
        await into.run(`DELETE FROM gap_check WHERE "user" = $1 AND chat = $2 AND job = ANY(${pgTextArray("$3")})`, [user, chat, jobsJson]);
        await into.run(`DELETE FROM rule_firing WHERE "user" = $1 AND chat = $2 AND job = ANY(${pgTextArray("$3")})`, [user, chat, jobsJson]);
        await into.run(`DELETE FROM approval WHERE "user" = $1 AND chat = $2 AND job = ANY(${pgTextArray("$3")})`, [user, chat, jobsJson]);
      }

      const orphaned: string[] = [];
      for (const { turn } of turnRows) {
        const stays = await into.get<{ n: number }>('SELECT 1 AS n FROM turn_run WHERE "user" = $1 AND turn = $2 LIMIT 1', [user, turn]);
        if (stays === null) orphaned.push(turn);
      }

      if (orphaned.length > 0) {
        const turnsJson = JSON.stringify(orphaned);
        await into.run(`DELETE FROM turn_told WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")})`, [user, turnsJson]);
        await into.run(`DELETE FROM consent WHERE "user" = $1 AND chat = $2 AND turn = ANY(${pgTextArray("$3")})`, [user, chat, turnsJson]);
        await into.run(`DELETE FROM gap_check WHERE "user" = $1 AND chat = $2 AND turn = ANY(${pgTextArray("$3")})`, [user, chat, turnsJson]);
        await into.run(`DELETE FROM rule_firing WHERE "user" = $1 AND chat = $2 AND turn = ANY(${pgTextArray("$3")})`, [user, chat, turnsJson]);
        await into.run(`DELETE FROM turn_mark WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")})`, [user, turnsJson]);
        await into.run(`DELETE FROM approval WHERE "user" = $1 AND chat = $2 AND turn = ANY(${pgTextArray("$3")})`, [user, chat, turnsJson]);
        await into.run(`DELETE FROM chip WHERE "user" = $1 AND chat = $2 AND turn = ANY(${pgTextArray("$3")})`, [user, chat, turnsJson]);
        await into.run(`DELETE FROM turn_halted WHERE "user" = $1 AND chat = $2 AND turn = ANY(${pgTextArray("$3")})`, [user, chat, turnsJson]);
        await into.run(`DELETE FROM turn_prompt WHERE "user" = $1 AND chat = $2 AND turn = ANY(${pgTextArray("$3")})`, [user, chat, turnsJson]);
        await into.run(`DELETE FROM prompt_located WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")})`, [user, turnsJson]);
        await into.run(`DELETE FROM turn_revision WHERE "user" = $1 AND chat = $2 AND turn = ANY(${pgTextArray("$3")})`, [user, chat, turnsJson]);
        await into.run(`DELETE FROM since_told WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")})`, [user, turnsJson]);
        await into.run(`DELETE FROM request_told WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")})`, [user, turnsJson]);
        await into.run(`UPDATE request SET turn = NULL WHERE "user" = $1 AND chat = $2 AND turn = ANY(${pgTextArray("$3")})`, [user, chat, turnsJson]);
      }
    }, "clearing forgotten sessions from RPE's records");
  }

  if (await retainedSources(deps.db, user, chat, "files")) return;
  // A mixed batch can prove the ownership of a named session folder, but
  // not of an arbitrary shared path. Keep ambiguous files in that case.
  const limited = jobs.length !== payload.jobs.length || sessions.length !== payload.sessions.length
    || await retainedSources(deps.db, user, chat, "session");
  const allowed = new Set(sessions);
  const folders = await deps.chats.folders(user, chat);
  if (folders === null) return;
  const base = join(deps.files, CHATS_FOLDER, folders.character, folders.chat);
  const inside = (path: string): string | undefined => {
    const full = resolve(base, path);
    if (!full.startsWith(`${base}${sep}`)) return;
    if (limited) {
      const [area, id] = full.slice(base.length + 1).split(sep);
      if (area !== SESSIONS_FOLDER || !id || !allowed.has(id)) return;
    }
    return full;
  };
  for (const folder of taken.folders) {
    const full = inside(folder);
    if (full !== undefined) await rm(full, { recursive: true, force: true });
  }
  for (const file of taken.files) {
    const full = inside(file);
    if (full !== undefined) await rm(full, { force: true });
  }
}
