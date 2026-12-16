// The Jobs page: which jobs it lists, what he may do with a job where it stands, and the limits he types for one.

import { describe, expect, test } from "bun:test";
import type { JobView, LiveEvent } from "../../src/shared/api";
import { jobOutcome, jobPress } from "../../src/ui/pages/jobs/actions";
import { controlsOf, jobHeard } from "../../src/ui/pages/jobs/open";
import { listedJobs } from "../../src/ui/pages/jobs/page";
import { limitsOf } from "../../src/ui/pages/jobs/start";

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
  test("its run's end or a change of it on its chat's channel, RPE's word of it, or words dropped before a batch read it again; another run's records do not", () => {
    const traced = (run: string, kind: string): LiveEvent => ({ chat: "c1", seq: 5, kind: "trace", at: 0, data: { seq: 3, run, at: 0, scope: { user: "u", chat: "c1", session: "s" }, event: { kind } } }) as unknown as LiveEvent;
    expect(jobHeard([traced("job-1", "run_ended")], null, "job-1")).toBe(true);
    expect(jobHeard([traced("job-1", "job")], null, "job-1")).toBe(true);
    expect(jobHeard([{ chat: "~jobs", seq: 2, kind: "job", at: 0, data: { job: job("job-1", "done") } } as unknown as LiveEvent], null, "job-1")).toBe(true);
    expect(jobHeard([traced("job-1", "call_started"), traced("job-2", "run_ended")], null, "job-1")).toBe(false);
    expect(jobHeard([], { from: 4, to: 9 }, "job-1")).toBe(true);
  });
});

describe("what he may do with a job where it stands", () => {
  test("a waiting job is held or cancelled, a running one paused, spoken to or cancelled, one that asks answered, a failed or cancelled one started again or resumed, one stopped at a limit carried on", () => {
    expect(controlsOf(job("a", "queued"))).toMatchObject({ cancel: true, hold: true, pause: false });
    expect(controlsOf(job("a", "running"))).toMatchObject({ cancel: true, pause: true, word: true, hold: false });
    expect(controlsOf(job("a", "asking"))).toMatchObject({ answer: true, word: true });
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
