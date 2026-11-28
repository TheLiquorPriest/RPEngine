// The chat's activity line (`src/ui/kept/play/activity.ts`) for RPE's hide of old messages in Lumiverse: a failure is the line while no
// run goes on, a hide that ends well clears it, and the next run's start takes its place. Every id and line is invented.

import { expect, test } from "bun:test";
import type { LiveEvent } from "../../src/shared/api";
import { foldRun, NO_RUN } from "../../src/ui/kept/play/activity";

const CHAT = "chat-quay";
const hideEvent = (data: { state: "done" | "failed"; words?: string; hidden?: number }, at: number): LiveEvent => ({ chat: CHAT, seq: at, kind: "history_hide", at, data });

test("a failed hide is the chat's activity line until a hide ends well; one that ends well leaves another line as it is", () => {
  const failed = foldRun(CHAT, NO_RUN, [hideEvent({ state: "failed", words: "RPE could not hide the chat's old messages in Lumiverse: it did not answer. The next turn tries again." }, 10)]);
  expect(failed.activity).toEqual({ chatId: CHAT, turn: null, state: "failed", label: "RPE could not hide the chat's old messages in Lumiverse: it did not answer. The next turn tries again.", since: 10 });
  expect(foldRun(CHAT, failed, [hideEvent({ state: "done", hidden: 40 }, 20)])).toEqual(NO_RUN);
  // A run's own failure line is not cleared by a hide that ended well.
  const runFailed = { held: false, activity: { chatId: CHAT, turn: "turn-1", state: "failed" as const, label: "The turn failed.", since: 5 } };
  expect(foldRun(CHAT, runFailed, [hideEvent({ state: "done", hidden: 40 }, 20)])).toBe(runFailed);
  // While a run goes on, its line stays.
  const running = { held: false, activity: { chatId: CHAT, turn: "turn-2", state: "running" as const, label: "The Author is at work", since: 5 } };
  expect(foldRun(CHAT, running, [hideEvent({ state: "failed", words: "It failed." }, 30)])).toBe(running);
});
