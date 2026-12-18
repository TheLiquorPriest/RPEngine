// A model call that failed, as the Turn page and Live draw a run (RPH's `call_failed` record): what broke
// it, where in the call, whether it was made again, after what wait and as which try of how many; and a
// turn that failed when its tries ran out says how many were made and what broke the last. A call the
// provider refused under its own policy says so, with its category, the file its request was kept in,
// and the connection it went on on (`call_fallback`), or why it could not.

import { describe, expect, test } from "bun:test";
import { h } from "preact";
import type { TraceEvent, TraceRecord } from "../../src/shared/api";
import { applyRecord, EMPTY_HISTORY, runOf } from "../../src/ui/live/types";
import { callFailedWords, callFallbackWords, replyErrorWords } from "../../src/ui/live/turn-words";
import { AgentTree } from "../../src/ui/pages/turns/history";
import { expand, textOf } from "./vnodes";

const scope = { user: "u1", chat: "c1", session: "s1", turn: "t1" };
const record = (seq: number, event: TraceEvent): TraceRecord => ({ seq, run: "r1", at: seq * 10, agent: { id: "a1", definition: "author" }, scope, event });
const usage = { calls: 1, input: 100, cacheRead: 0, cacheWrite: 0, output: 20 };
const RESET = "The connection was closed or reset: The socket connection was closed unexpectedly.";
const REFUSED = "This request was blocked under the provider's usage policy.";

describe("a failed model call", () => {
  test("each try is said in plain words: what broke it, where, the wait and which try of how many, or why it was not made again", () => {
    expect(callFailedWords({ kind: "call_failed", call: 2, failure: "connection", words: RESET, at: "shown", tries: 1, retries: 2, retried: true, wait: 1_000 })).toBe(
      "Call 2 failed after some of the reply was shown: the connection broke. Tried again after 1.0 s: try 2 of 3.",
    );
    expect(callFailedWords({ kind: "call_failed", call: 1, failure: "overloaded", words: "429: Slow down", at: "before", tries: 1, retries: 2, retried: true, wait: 6_500, asked: 6_500 })).toBe(
      "Call 1 failed before any answer came: the provider was busy or asked to slow down. Tried again after 6.5 s (the provider asked for 6.5 s): try 2 of 3.",
    );
    expect(callFailedWords({ kind: "call_failed", call: 4, failure: "server", words: "500: Internal", at: "thinking", tries: 3, retries: 2, retried: false })).toBe(
      "Call 4 failed while it was thinking: the provider's server failed. Not tried again: all 3 tries were made.",
    );
    expect(callFailedWords({ kind: "call_failed", call: 1, failure: "key", words: "401: invalid x-api-key", at: "before", tries: 1, retries: 2, retried: false })).toBe(
      "Call 1 failed before any answer came: the provider refused the key. Not tried again: another try cannot help.",
    );
    expect(callFailedWords({ kind: "call_failed", call: 1, failure: "timeout", words: "504: Gateway Timeout", at: "tool-call", tries: 1, retries: 2, retried: false })).toBe(
      "Call 1 failed while it was writing a tool call: it timed out, or its answer went silent too long. Not tried again: trying again after this kind of failure is switched off in Settings.",
    );
  });

  test("a turn whose tries ran out says how many were made and what broke the last", () => {
    expect(replyErrorWords({ code: "provider", detail: "529: Overloaded (overloaded_error)", broke: { failure: "overloaded", tries: 3 } }, "failed")).toBe(
      "The model's provider failed after 3 tries; the last time, the provider was busy or asked to slow down. 529: Overloaded (overloaded_error)",
    );
    expect(replyErrorWords({ code: "provider", detail: "401: invalid x-api-key" }, "failed")).toBe("The model's provider failed. 401: invalid x-api-key");
  });

  test("a refused call says so, with its category, how many tries were made as it was, and the connection it went on on", () => {
    expect(callFailedWords({ kind: "call_failed", call: 7, failure: "refused", words: REFUSED, at: "before", tries: 1, retries: 1, retried: true, wait: 0, category: "policy" })).toBe(
      "Call 7 failed before any answer came: the provider refused the request under its own policy (its category: policy). Tried again after 0 ms: try 2 of 2.",
    );
    expect(callFailedWords({ kind: "call_failed", call: 7, failure: "refused", words: REFUSED, at: "thinking", tries: 2, retries: 1, retried: false })).toBe(
      "Call 7 failed while it was thinking: the provider refused the request under its own policy. Not tried again as it was: all 2 tries were made.",
    );
    expect(callFallbackWords({ kind: "call_fallback", call: 7, failure: "refused", from: { connection: "Main", model: "m1" }, to: { connection: "Spare", model: "m2" } })).toBe(
      "Call 7 went on on the connection for refused calls, Spare · m2, in place of Main · m1; the rest of this agent's work runs there.",
    );
    expect(callFallbackWords({ kind: "call_fallback", call: 7, failure: "refused", from: { connection: "Main", model: "m1" }, error: "no connection is named Spare" })).toBe(
      "Call 7 could not go on on the connection for refused calls: no connection is named Spare. The work ended on the refusal.",
    );
    expect(replyErrorWords({ code: "provider", detail: REFUSED, broke: { failure: "refused", tries: 3, category: "policy", connection: "Spare" } }, "failed")).toBe(
      `The model's provider failed after 3 tries; the last time, the provider refused the request under its own policy (its category: policy), on Spare. In the provider's words: “${REFUSED}”`,
    );
  });

  test("the run's tree draws a refused call with the file its request was kept in, and its change of connection", () => {
    const events: TraceEvent[] = [
      { kind: "run_started", run: "turn", turn: "new", lead: "author" },
      { kind: "agent_started", definition: "author", connection: "Main", model: "m1", session: "s1", given: [] },
      { kind: "call_started", call: 1, connection: "Main", model: "m1", messages: 2, tools: 0 },
      { kind: "call_ended", call: 1, model: "m1", text: "", toolCalls: [], stop: "error", usage, ms: 900, error: REFUSED },
      { kind: "call_failed", call: 1, failure: "refused", words: REFUSED, at: "before", tries: 2, retries: 1, retried: false, kept: "requests/author-1.refused.json" },
      { kind: "call_fallback", call: 1, failure: "refused", from: { connection: "Main", model: "m1" }, to: { connection: "Spare", model: "m2" } },
      { kind: "call_started", call: 2, connection: "Spare", model: "m2", messages: 2, tools: 0 },
      { kind: "call_ended", call: 2, model: "m2", text: "The hall is dark.", toolCalls: [], stop: "stop", usage, ms: 700 },
    ];
    const model = events.reduce((live, event, i) => applyRecord(live, record(i + 1, event)), EMPTY_HISTORY);
    const run = runOf(model, "r1");
    if (run === undefined) throw new Error("no run");
    const shown = textOf(expand(h(AgentTree, { run, now: 1_000 })));
    expect(shown).toContain(`In the provider's words: ${REFUSED}`);
    expect(shown).toContain("The refused request is kept whole in the turn's folder: requests/author-1.refused.json");
    expect(shown).toContain("Call 1 went on on the connection for refused calls, Spare · m2, in place of Main · m1");
  });

  test("the run's tree draws the failed try between the call that broke and the one made again, with the provider's words", () => {
    const events: TraceEvent[] = [
      { kind: "run_started", run: "turn", turn: "new", lead: "author" },
      { kind: "agent_started", definition: "author", connection: "Main", model: "m1", session: "s1", given: [] },
      { kind: "call_started", call: 1, connection: "Main", model: "m1", messages: 2, tools: 0 },
      { kind: "call_ended", call: 1, model: "m1", text: "The hall is dark.", toolCalls: [], stop: "error", usage, ms: 900, error: RESET },
      { kind: "call_failed", call: 1, failure: "connection", words: RESET, at: "shown", tries: 1, retries: 2, retried: true, wait: 1_000 },
      { kind: "call_started", call: 2, connection: "Main", model: "m1", messages: 3, tools: 0 },
      { kind: "call_ended", call: 2, model: "m1", text: "Something moves.", toolCalls: [], stop: "stop", usage, ms: 700 },
    ];
    const model = events.reduce((live, event, i) => applyRecord(live, record(i + 1, event)), EMPTY_HISTORY);
    const run = runOf(model, "r1");
    if (run === undefined) throw new Error("no run");
    const shown = textOf(expand(h(AgentTree, { run, now: 1_000 })));
    expect(shown).toContain("Call 1 failed after some of the reply was shown: the connection broke. Tried again after 1.0 s: try 2 of 3.");
    expect(shown).toContain(`In the provider's words: ${RESET}`);
  });

  test("a call sent that has had nothing of its answer yet is drawn as sent and waiting, with how long", () => {
    const events: TraceEvent[] = [
      { kind: "run_started", run: "turn", turn: "new", lead: "author" },
      { kind: "agent_started", definition: "author", connection: "Main", model: "m1", session: "s1", given: [] },
      { kind: "call_started", call: 1, connection: "Main", model: "m1", messages: 2, tools: 0 },
    ];
    const model = events.reduce((live, event, i) => applyRecord(live, record(i + 1, event)), EMPTY_HISTORY);
    const run = runOf(model, "r1");
    if (run === undefined) throw new Error("no run");
    // Its record came at 30 ms; four minutes on, nothing of its answer has come.
    expect(textOf(expand(h(AgentTree, { run, now: 30 + 4 * 60_000 })))).toContain("sent, no answer yet for 4 min 00 s");
  });
});
