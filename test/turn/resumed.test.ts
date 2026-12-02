// A run RPH takes up again after RPE starts (build 2's seat): its `resumed` record is told once in RPE's log, naming the job, its chat
// and its agent, and the job's page and the trace view say it in the notices file's words, `run_resumed`. Every name is invented.

import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { JsonValue, Log, TraceRecord } from "rp-harness/contract";
import { turnTrace, type TraceDeps } from "../../src/turn/trace";
import { parseNoticeLines } from "../../src/ui/notice-words";
import { resumedWords } from "../../src/ui/trace-view";

/** The record RPH writes for a job it took up again after a restart. */
const EVENT = { kind: "resumed", run: "job", agents: ["assistant-1"], after: "restart" } as const;
const RESUMED: TraceRecord = {
  seq: 7,
  run: "job-tide-1",
  scope: { user: "user-wren", chat: "chat-gannet", session: "session-tide" },
  at: Date.UTC(2026, 10, 28, 23, 1, 58),
  agent: { id: "assistant-1", definition: "assistant" },
  event: { ...EVENT, agents: [...EVENT.agents] },
};

test("a job RPH takes up after a restart is told once in RPE's log at info, with the job, its chat and its agent", async () => {
  const said: { level: string; message: string; fields?: Record<string, JsonValue> }[] = [];
  const line = (level: string) => (message: string, fields?: Record<string, JsonValue>) => void said.push({ level, message, ...(fields !== undefined ? { fields } : {}) });
  const log: Log = { debug: line("debug"), info: line("info"), warn: line("warn"), error: line("error") };
  // A trace with nowhere to keep its records: the line is what is asked of it.
  const deps = { live: { publish: () => undefined }, files: { sessionDisk: async () => null, turnDisk: async () => null }, runs: { record: () => undefined, delta: () => undefined }, calls: { record: () => undefined }, log } as unknown as TraceDeps;
  const trace = turnTrace(deps);
  trace.event(RESUMED);
  await trace.flush();
  expect(said).toEqual([
    {
      level: "info",
      message: "A job goes on after a restart, from where its record kept it; nothing it had already done is done again.",
      fields: { job: "job-tide-1", chat: "chat-gannet", turn: null, agent: "assistant", agents: ["assistant-1"] },
    },
  ]);
});

test("a Resume pressed by hand is told as one, with why the turn had stopped and the call it went back to; a job RPH took up as a restart", async () => {
  const said: string[] = [];
  const line = (message: string) => void said.push(message);
  const log: Log = { debug: line, info: line, warn: line, error: line };
  const deps = { live: { publish: () => undefined }, files: { sessionDisk: async () => null, turnDisk: async () => null }, runs: { record: () => undefined, delta: () => undefined }, calls: { record: () => undefined }, log } as unknown as TraceDeps;
  const trace = turnTrace(deps);
  const scope = { user: "user-wren", chat: "chat-gannet", session: "session-tide", turn: "turn-9" };
  const agent = { id: "author-1", definition: "author" };
  // The harness's `run_started` of a resumed turn says so; it is read as a field a harness before it does not give.
  const started = { kind: "run_started", run: "turn", turn: "new", lead: "author", resumes: { after: "restart", from: 3 } } as unknown as TraceRecord["event"];
  trace.event({ seq: 1, run: "run-2", scope, at: 1, agent, event: started });
  trace.event({ seq: 2, run: "run-2", scope, at: 2, agent, event: { kind: "resumed", run: "turn", agents: ["author-1"], after: "restart", back: { call: 3, writes: 2 } } });
  // A harness of today gives no `resumes`: a turn still goes on only by a press.
  trace.event({ seq: 3, run: "run-3", scope, at: 3, agent, event: { kind: "resumed", run: "turn", agents: ["author-1"], after: "stopped" } });
  trace.event(RESUMED);
  await trace.flush();
  expect(said).toEqual([
    "A turn was gone on with by hand (Resume), after it had been cut off by a restart, from its call 3.",
    "A turn was gone on with by hand (Resume), after it had been stopped.",
    "A job goes on after a restart, from where its record kept it; nothing it had already done is done again.",
  ]);
});

test("the job's page and the trace view say it in the shipped notices file's words", async () => {
  const notices = parseNoticeLines(await readFile(join(import.meta.dir, "..", "..", "guidance", ".prompts", "notices.md"), "utf8"));
  expect(resumedWords({ ...EVENT, agents: [...EVENT.agents] }, notices)).toBe("RPE started again, and this job went on from where its record kept it, with assistant-1. Nothing it had already done was done again.");
  // A file that holds no line for it leaves the event drawn as it came.
  expect(resumedWords({ ...EVENT, agents: [...EVENT.agents] }, new Map())).toBeUndefined();
});
