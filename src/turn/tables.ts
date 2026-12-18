// The turn lane's versioned migration metadata (plan Appendix B, 4.1.1.3 W2).
// Canonical PostgreSQL tables, indexes, and triggers for the `prompt` and `harness` areas are
// created idempotently by `ensureRpePostgresSchema` (`src/store/postgres/ddl-world.ts` and
// `src/store/postgres/ddl-harness.ts`).

import type { Migration } from "../app/migrations";
import { DEPENDENCY_STEP } from "./dependency-tables";
import { EVIDENCE_STEP } from "./evidence-tables";
import { TRACE_STEP } from "./trace-tables";

export type TableStep = Migration;

export const PROMPT_MIGRATIONS: readonly Migration[] = [
  { version: 1, name: "turn prompts, prompt maps and located slices" },
  { version: 2, name: "the speaker and the persona each turn's generation named" },
  { version: 3, name: "your message each turn answered, as it was sent it" },
  { version: 4, name: "the prompt each turn's request carried, as RPE passed it on" },
  { version: 5, name: "the lore each scene's prompts have held, as each turn found it" },
];

export const HARNESS_MIGRATIONS: readonly Migration[] = [
  { version: 1, name: "harness state, turn runs and what RPH told" },
  { version: 2, name: "a run of its own for each continue of a turn" },
  { version: 3, name: "the swipe each run's generation writes, when its end was recorded, and where a continue's changes begin" },
  { version: 4, name: "where a continue's cast and story rows begin" },
  { version: 5, name: "your messages as RPE read them, and what you asked for through a panel" },
  { version: 6, name: "what a comparison of a chat's path found, which turn was told what, and panel requests told by who was told them" },
  { version: 7, name: "each job as RPH last told of it" },
  { version: 8, name: "each run's intake by step, its waits for the turn before, and how its turn's folder was written" },
  { version: 9, name: "RPH's own id for each run" },
  { version: 10, name: "the intent record's own time and the thinking of each run, and whether its reply went out before its record" },
  { version: 11, name: "what stopped each run where it stood, and whether its reply was the Author's last plain text" },
  { version: 12, name: "when each run's reply went out whole" },
  { version: 13, name: "RPH's job records in a table of their own" },
  { version: 14, name: "what each run's lead was not given of its prompt and its briefing" },
  { version: 15, name: "the turn a continue's run held what it changed on" },
  { version: 16, name: "what each run spent as a row of its own, and the consents, gap checks and rules fired in tables of their own" },
  { version: 17, name: "what you ask for beside your words, kept with the turn that answered it" },
  { version: 18, name: "the marks a turn carries apart from its run's status" },
  { version: 19, name: "no copy of your messages" },
  { version: 20, name: "a job's whole record in one table" },
  { version: 21, name: "the questions you are asked before a write goes ahead, and the cards of the turns carried in" },
  { version: 22, name: "the session measurement's reports" },
  { version: 23, name: "a continue's own intent record" },
  { version: 24, name: "whether a press a turn was told was carried out, and whether you dropped it" },
  { version: 25, name: "each turn a request was told, and whether that turn answered it" },
  { version: 26, name: "each model call as a row of its own, and what each agent was handed" },
  { version: 27, name: "the Assistant's threads and what their tools changed" },
  { version: 28, name: "the spoiler gate of each job of his own" },
  { version: 29, name: "the turns that stopped before they finished and can be gone on with" },
  { version: 30, name: "the revisions of past turns he asked for" },
  { version: 31, name: "each turn's ledger: its message, pieces, calls, speech, reply parts, hours, spots and work owed" },
  { version: 32, name: "call-and-usage-money" },
  { version: 33, name: "places built further, left, or held for an active turn" },
  { version: 34, name: "Assistant change invocation links" },
  EVIDENCE_STEP,
  { version: 36, name: "Retired migration" },
  DEPENDENCY_STEP,
  { version: 38, name: "job_by_state" },
  TRACE_STEP,
  { version: 40, name: "Retired migration" },
  { version: 41, name: "job_by_chat" },
  { version: 42, name: "approval_by_job" },
  { version: 43, name: "Retired migration" },
  { version: 44, name: "talk_by_opening" },
];
