// What RPE cleans out of its own database and files when RPH forgets a chat's sessions and jobs
// (`TurnEvents.forgotten`, task 4.113 (c)): the runs, told items, marks, halts, prompts, requests,
// approvals, talks, and own jobs belonging to those sessions and jobs, and the tree folders and
// files RPH named. Spend records (`usage`, `call`, `agent_sent`) and story turns/changes stay intact
// so spend reports and branched chats reading those turns continue working.

import type { Database } from "bun:sqlite";
import { retainedSources } from "../app/retained";
import { rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { WriteQueue } from "../app";
import { CHATS_FOLDER, type ChatFolders } from "../tree";

export interface ClearForgottenDeps {
  db: Database;
  writes: WriteQueue;
  files: string;
  chats: { folders(user: string, chat: string): ChatFolders | null };
}

export interface ForgottenPayload {
  sessions: readonly string[];
  jobs: readonly string[];
  folders: readonly string[];
  files: readonly string[];
}

/** Removes RPE's host records and tree folders/files named by RPH's `TurnEvents.forgotten`. */
export async function clearForgotten(deps: ClearForgottenDeps, scope: { user: string; chat: string }, taken: ForgottenPayload): Promise<void> {
  const { user, chat } = scope;
  if (retainedSources(deps.db, user)) return;
  if (taken.sessions.length > 0 || taken.jobs.length > 0) {
    const sessionsJson = JSON.stringify([...taken.sessions]);
    const jobsJson = JSON.stringify([...taken.jobs]);
    await deps.writes.run((into) => {
      if (retainedSources(into, user)) return;
      const turnRows =
        taken.sessions.length === 0
          ? []
          : into
              .query<{ turn: string }, [string, string, string]>(
                "SELECT DISTINCT turn FROM turn_run WHERE user = ? AND chat = ? AND session IN (SELECT value FROM json_each(?))",
              )
              .all(user, chat, sessionsJson);

      if (taken.sessions.length > 0) {
        into.run("DELETE FROM turn_run WHERE user = ? AND chat = ? AND session IN (SELECT value FROM json_each(?))", [user, chat, sessionsJson]);
        into.run("DELETE FROM turn_halted WHERE user = ? AND chat = ? AND session IN (SELECT value FROM json_each(?))", [user, chat, sessionsJson]);
        into.run("DELETE FROM own_job WHERE user = ? AND session IN (SELECT value FROM json_each(?))", [user, sessionsJson]);
        into.run("DELETE FROM talk_change WHERE user = ? AND talk IN (SELECT value FROM json_each(?))", [user, sessionsJson]);
        into.run("DELETE FROM talk WHERE user = ? AND id IN (SELECT value FROM json_each(?))", [user, sessionsJson]);
      }

      if (taken.jobs.length > 0) {
        into.run("DELETE FROM own_job WHERE user = ? AND job IN (SELECT value FROM json_each(?))", [user, jobsJson]);
        into.run("DELETE FROM consent WHERE user = ? AND chat = ? AND job IN (SELECT value FROM json_each(?))", [user, chat, jobsJson]);
        into.run("DELETE FROM gap_check WHERE user = ? AND chat = ? AND job IN (SELECT value FROM json_each(?))", [user, chat, jobsJson]);
        into.run("DELETE FROM rule_firing WHERE user = ? AND chat = ? AND job IN (SELECT value FROM json_each(?))", [user, chat, jobsJson]);
        into.run("DELETE FROM approval WHERE user = ? AND chat = ? AND job IN (SELECT value FROM json_each(?))", [user, chat, jobsJson]);
      }

      const orphaned: string[] = [];
      for (const { turn } of turnRows) {
        const stays = into.query<{ n: number }, [string, string]>("SELECT 1 AS n FROM turn_run WHERE user = ? AND turn = ? LIMIT 1").get(user, turn);
        if (stays === null) orphaned.push(turn);
      }

      if (orphaned.length > 0) {
        const turnsJson = JSON.stringify(orphaned);
        into.run("DELETE FROM turn_told WHERE user = ? AND turn IN (SELECT value FROM json_each(?))", [user, turnsJson]);
        into.run("DELETE FROM consent WHERE user = ? AND chat = ? AND turn IN (SELECT value FROM json_each(?))", [user, chat, turnsJson]);
        into.run("DELETE FROM gap_check WHERE user = ? AND chat = ? AND turn IN (SELECT value FROM json_each(?))", [user, chat, turnsJson]);
        into.run("DELETE FROM rule_firing WHERE user = ? AND chat = ? AND turn IN (SELECT value FROM json_each(?))", [user, chat, turnsJson]);
        into.run("DELETE FROM turn_mark WHERE user = ? AND turn IN (SELECT value FROM json_each(?))", [user, turnsJson]);
        into.run("DELETE FROM approval WHERE user = ? AND chat = ? AND turn IN (SELECT value FROM json_each(?))", [user, chat, turnsJson]);
        into.run("DELETE FROM chip WHERE user = ? AND chat = ? AND turn IN (SELECT value FROM json_each(?))", [user, chat, turnsJson]);
        into.run("DELETE FROM turn_halted WHERE user = ? AND chat = ? AND turn IN (SELECT value FROM json_each(?))", [user, chat, turnsJson]);
        into.run("DELETE FROM turn_prompt WHERE user = ? AND chat = ? AND turn IN (SELECT value FROM json_each(?))", [user, chat, turnsJson]);
        into.run("DELETE FROM prompt_located WHERE user = ? AND turn IN (SELECT value FROM json_each(?))", [user, turnsJson]);
        into.run("DELETE FROM turn_revision WHERE user = ? AND chat = ? AND turn IN (SELECT value FROM json_each(?))", [user, chat, turnsJson]);
        into.run("DELETE FROM since_told WHERE user = ? AND turn IN (SELECT value FROM json_each(?))", [user, turnsJson]);
        into.run("DELETE FROM request_told WHERE user = ? AND turn IN (SELECT value FROM json_each(?))", [user, turnsJson]);
        into.run("UPDATE request SET turn = NULL WHERE user = ? AND chat = ? AND turn IN (SELECT value FROM json_each(?))", [user, chat, turnsJson]);
      }
    }, "clearing forgotten sessions from RPE's records");
  }

  const folders = deps.chats.folders(user, chat);
  if (folders === null) return;
  const base = join(deps.files, CHATS_FOLDER, folders.character, folders.chat);
  const inside = (path: string): string | undefined => {
    const full = resolve(base, path);
    return full.startsWith(`${base}${sep}`) ? full : undefined;
  };
  for (const folder of taken.folders) {
    if (retainedSources(deps.db, user)) return;
    const full = inside(folder);
    if (full !== undefined) await rm(full, { recursive: true, force: true });
  }
  for (const file of taken.files) {
    if (retainedSources(deps.db, user)) return;
    const full = inside(file);
    if (full !== undefined) await rm(full, { force: true });
  }
}
