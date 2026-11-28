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

test("the job's page and the trace view say it in the shipped notices file's words", async () => {
  const notices = parseNoticeLines(await readFile(join(import.meta.dir, "..", "..", "guidance", ".prompts", "notices.md"), "utf8"));
  expect(resumedWords({ ...EVENT, agents: [...EVENT.agents] }, notices)).toBe("RPE started again, and this job went on from where its record kept it, with assistant-1. Nothing it had already done was done again.");
  // A file that holds no line for it leaves the event drawn as it came.
  expect(resumedWords({ ...EVENT, agents: [...EVENT.agents] }, new Map())).toBeUndefined();
});
