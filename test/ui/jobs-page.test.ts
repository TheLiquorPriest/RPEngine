// The Jobs page: which jobs it lists, what he may do with a job where it stands, and the limits he types for one.

import { describe, expect, test } from "bun:test";
import type { JobView } from "../../src/shared/api";
import { jobOutcome, jobPress } from "../../src/ui/pages/jobs/actions";
import { catalogRevision } from "../../src/ui/rph/use-rpe-daemon";
import type { CatalogClient } from "rp-harness/client";
import { controlsOf } from "../../src/ui/pages/jobs/open";
import { listedJobs } from "../../src/ui/pages/jobs/page";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { openPage, PageEvent } from "./kept/dom";
import { CHATS } from "./recorded";
import { askingClient, settle } from "./asking";
import { AppContext, type UiApp } from "../../src/ui/app";
import { jobTitle } from "../../src/ui/pages/jobs/bootstrap-mark";
import { JOB_STATE_WORDS } from "../../src/ui/pages/jobs/words";
import { StartSection, limitsOf } from "../../src/ui/pages/jobs/start";

const job = (id: string, state: JobView["state"], chat: string | null = "c1", over: Partial<JobView> = {}): JobView =>
  ({ id, agent: "historian", brief: "Read the past.", state, scope: chat === null ? { user: "u", session: "s" } : { user: "u", chat, session: "s" }, startedBy: "user", started: 1, usage: { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, ...over });

describe("the jobs listed", () => {
  test("a chat's, in a state, or all of them; a job of no chat is every chat's only", () => {
    const all = [job("a", "done"), job("b", "running", "c2"), job("c", "done", null)];
    expect(listedJobs(all, null, null).map((j) => j.id)).toEqual(["a", "b", "c"]);
    expect(listedJobs(all, "c1", null).map((j) => j.id)).toEqual(["a"]);
    expect(listedJobs(all, null, "done").map((j) => j.id)).toEqual(["a", "c"]);
  });
});

describe("the job open follows its end", () => {
  test("only job changes and subscription gaps invalidate the record", () => {
    const row = { kind: "job", id: "pi", scope: { chat: "c1", job: "job-1" }, updatedAt: 1 };
    const other = { ...row, id: "pi-2", scope: { chat: "c1", job: "job-2" } };
    const snapshot = { sessions: [row, other], status: "live", workers: {} };
    const read = () => catalogRevision({ getSnapshot: () => snapshot } as unknown as CatalogClient, "job", "c1", "job-1");
    const before = read();
    other.updatedAt++;
    expect(read()).toBe(before);
    row.updatedAt++;
    expect(read()).not.toBe(before);
    const after = read();
    snapshot.status = "disconnected";
    expect(read()).not.toBe(after);
  });
});

describe("what he may do with a job where it stands", () => {
  test("a waiting job is held or cancelled, a running one paused or cancelled, one that asks answered, a failed or cancelled one started again or resumed, one stopped at a limit carried on", () => {
    expect(controlsOf(job("a", "queued"))).toMatchObject({ cancel: true, hold: true, pause: false });
    expect(controlsOf(job("a", "running"))).toMatchObject({ cancel: true, pause: true, hold: false });
    expect(controlsOf(job("a", "asking"))).toMatchObject({ answer: true });
    expect(controlsOf(job("a", "held"))).toMatchObject({ release: true });
    expect(controlsOf(job("a", "failed"))).toMatchObject({ restart: true, resume: true, cancel: false, carryOn: false });
    expect(controlsOf(job("a", "cancelled"))).toMatchObject({ restart: true, resume: true });
    expect(controlsOf(job("a", "done"))).toMatchObject({ resume: false });
    expect(controlsOf(job("a", "failed", "c1", { limit: { limit: "calls", per: "job", value: 3, max: 3 } as never }))).toMatchObject({ carryOn: true, restart: true });
    expect(controlsOf(job("a", "interrupted"))).toMatchObject({ resume: true, restart: true });
  });

  test("a job its start kept from going on after a restart (Build's model jobs) is started again where it was started: no Start again, Carry on or Resume here, though it may still be cancelled", () => {
    const build = { afterRestart: "interrupted" as const, attach: ["build:job:job1"] };
    expect(controlsOf(job("a", "interrupted", null, build))).toMatchObject({ resume: false, restart: false });
    expect(controlsOf(job("a", "done", null, { ...build, limit: { limit: "calls", per: "job", value: 3, max: 3 } as never }))).toMatchObject({ carryOn: false });
    expect(controlsOf(job("a", "running", null, build))).toMatchObject({ cancel: true, pause: true });
    // Resumable Build model jobs omit afterRestart yet remain owned by Build (`build:job:`).
    expect(controlsOf(job("b", "interrupted", null, { attach: ["build:job:job2"] }))).toMatchObject({ resume: false, restart: false });
  });
});

describe("the limits he types", () => {
  test("an empty field sets none, a whole number of at least one is kept, anything else is named", () => {
    expect(limitsOf({ calls: "3", tokens: "", time: "90" })).toEqual({ limits: { calls: 3, time: 90 }, bad: [] });
    expect(limitsOf({ calls: "0", tokensIn: "2.5", tokensOut: "x" }).bad).toEqual(["Calls at most", "Tokens in at most", "Tokens out at most"]);
  });
});

describe("guarded job replies", () => {
  const current = job("one", "running", null);
  const observed = { chat: null, run: current.id, epoch: "branch", attempt: "attempt", generation: "g", rev: "r" };

  test("neither a visible job nor an effective receipt alone proves the press applied to this job", () => {
    const pending = jobPress(current, "cancel", observed);
    if (!pending) throw Error("missing press");
    const receipt = { op: pending.press.op, requested: "cancelJob", generation: "g", target: current.id,
      observed: "r", argsDigest: "d", state: "effective" };
    const ok = { job: { ...current, state: "cancelled" }, done: true, receipt };
    expect(jobOutcome(pending, null)).toBe("uncertain");
    expect(jobOutcome(pending, { job: current })).toBe("uncertain");
    expect(jobOutcome(pending, { receipt, done: true })).toBe("uncertain");
    expect(jobOutcome(pending, { ...ok, done: false })).toBe("uncertain");
    for (const change of [{ op: "other" }, { requested: "pauseJob" }, { observed: "v2" }, { target: "two" },
      { generation: "g2" }, { argsDigest: "" }, { argsDigest: "changed" }]) {
      expect(jobOutcome(pending, { ...ok, receipt: { ...receipt, ...change } })).toBe("uncertain");
    }
    for (const next of [job("two", "cancelled", null), job("one", "cancelled"), { ...current, started: 2 },
      { ...current, target: { generation: "g2", run: current.id, job: current.id } }]) {
      expect(jobOutcome(pending, { ...ok, job: next })).toBe("uncertain");
    }
    expect(jobOutcome(pending, { ...ok, receipt: { ...receipt, state: "pending" } })).toBe("pending");
    expect(jobOutcome(pending, { ...ok, receipt: { ...receipt, state: "refused" } })).toBe("refused");
    expect(jobOutcome(pending, ok)).toBeNull();
  });

  test("unproved, queued and threshold targets cannot borrow the current job id", () => {
    expect(jobPress(current, "cancel")).toBeUndefined();
    expect(jobPress(current, "pause", { ...observed, run: "two" })).toBeUndefined();
    expect(jobPress(job("one", "queued", null), "hold", observed)).toBeUndefined();
    const asking = job("one", "asking", null);
    expect(jobPress(asking, "on", observed)).toBeUndefined();
    const target = { job: current.id, run: current.id, generation: "g", rev: "r" };
    const pinned = { ...asking, target, asks: { at: 4, tokens: 5, target: { ...target, question: "q", questionRev: "q-r" } } };
    expect(jobPress(pinned, "end", observed)?.press).toMatchObject(observed);
    expect(jobPress(pinned, "on", { ...observed, generation: "g2" })).toBeUndefined();
    expect(jobPress(pinned, "on", { ...observed, rev: "other" })).toBeUndefined();
  });
});

test("job headings use purpose or brief and a local timestamp, with separate state badges", () => {
  const row = job("technical-id", "done", "c1", { started: new Date(2026, 0, 3, 17, 6).getTime() });
  expect(jobTitle(row, 80)).toBe("historian · Read the past. · 01/03/2026, 5:06 PM");
  expect(jobTitle({ ...row, for: "Review" }, 80)).toBe("historian · Review · 01/03/2026, 5:06 PM");
  const id = "6a27b83e-cdee-4807-b515-5dc0b19d9b64";
  expect(jobTitle({ ...row, agent: id, brief: "job-" + id }, 80)).toBe("Agent · Background work · 01/03/2026, 5:06 PM");
  expect([JOB_STATE_WORDS.running, JOB_STATE_WORDS.held, JOB_STATE_WORDS.done, JOB_STATE_WORDS.failed].map(s => s.words)).toEqual(["Active", "Paused", "Completed", "Failed"]);
});

test("the launch dialog filters chat context and loads only the selected chat with optional limits closed", async () => {
  const page = openPage();
  const root = page.document.body;
  const mount = root as unknown as HTMLElement;
  const { client, asked } = askingClient();
  const create = page.document.createElementNS.bind(page.document);
  page.document.createElementNS = (ns, name) => {
    const node = create(ns, name);
    if (name === "dialog") Object.assign(node, { showModal() { node.setAttribute("open", ""); }, close() { node.removeAttribute("open"); } });
    return node;
  };
  try {
    const app = { client, timers: { setTimeout, clearTimeout } } as unknown as UiApp;
    await act(() => render(h(AppContext.Provider, { value: app }, h(StartSection, { chat: null, chats: CHATS, problem: null, onClose() {}, onStarted() {} })), mount));
    expect(root.querySelector("dialog")?.hasAttribute("open")).toBe(true);
    expect(root.querySelector("details")?.hasAttribute("open")).toBe(false);
    expect(root.querySelector("summary")?.textContent).toBe("Optional Limits");
    expect(asked).toHaveLength(0);
    const search = root.querySelector("input")!;
    search.value = "orchard";
    await act(() => void search.dispatchEvent(new PageEvent("input")));
    const chats = root.querySelector("select")!;
    expect(chats.textContent).toContain("orchard");
    expect(chats.textContent).not.toContain(CHATS.chats[0]!.name);
    chats.value = "chat-orchard";
    await act(() => void chats.dispatchEvent(new PageEvent("change")));
    await act(settle);
    expect(asked.map(a => a.key)).toEqual(["GET /api/v1/agents", "GET /api/v1/chats/:chat/given"]);
    expect(asked[1]?.params).toEqual({ chat: "chat-orchard" });
  } finally {
    await act(() => render(null, mount));
    page.close();
  }
});
