// The jobs on the pages against the mounted routes in process, over a list of jobs kept in memory in place of RPH's: a chat's jobs on its Turns
// page and the user's of every chat on Chats, newest first, each by its row (no report: that is read with
// the job whole, on its page on Jobs); Cancel only where a job has not ended, and what it answered shown;
// RPE's refusal of a job that is not the user's shown in its words. Every name and number here is made up.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { h } from "preact";
import type { JobsApi, JobView } from "rp-harness/contract";
import { type App, dataPaths, lineLog, openApp } from "../../src/app";
import { readConfig } from "../../src/app/config-read";
import { configOf } from "../../src/app/config";
import { jobRoutes } from "../../src/turn/job-routes";
import { readQuery, shape } from "../../src/app/routes";
import { createStore } from "../../src/ui/store";
import { createUiSettings } from "../../src/ui/ui-settings";
import { createClient, type RpeClient } from "../../src/ui/client";
import type { JobControls } from "../../src/ui/pages/jobs/actions";
import type { SteerReply } from "../../src/shared/steer";
import { type JobsShown, JobBrief, JobsView, OpenOnJobs, readJobs } from "../../src/ui/pages/jobs";
import { briefLine } from "../../src/ui/pages/jobs/bootstrap-mark";
import { TurnsView } from "../../src/ui/pages/turns";
import { browserDeps } from "../../src/ui/roads";
import { CHAT, USER } from "./recorded";
import { elements, expand, press, type Stand, textOf } from "./vnodes";

const usage = { calls: 3, input: 9_000, output: 700, cacheRead: 0, cacheWrite: 0 };
const job = (id: string, state: JobView["state"], started: number, over: Partial<JobView> = {}): JobView => ({ id, agent: "historian", brief: "Summarize the chapter that closed.", state, scope: { user: USER, chat: CHAT, session: "s-1" }, startedBy: "user", started, usage, ...over });

/** The jobs RPH keeps, in memory, each found only under its own user, a page of them the latest started first as RPH gives it: a cancel ends one that has not ended, and gives one that ended as it ended. The owner's other controls are not reached by these pages. */
function keptJobs(): JobsApi & { all: JobView[] } {
  const all: JobView[] = [
    job("job-old", "done", 1_000, { ended: 2_000, report: "Chapter one, summarized.", startedBy: { id: "a1", definition: "author" } }),
    job("job-run", "running", 3_000, { agent: "keeper", brief: "Index the lore that changed." }),
    job("job-other", "queued", 4_000, { scope: { user: USER, chat: "chat-harbour", session: "s-2" } }),
    job("job-theirs", "running", 5_000, { scope: { user: "user-2", chat: CHAT, session: "s-3" } }),
  ];
  const unreached = async (): Promise<never> => {
    throw new Error("The jobs on these pages are started, switched, held, let go, started again and answered nowhere here.");
  };
  return {
    all,
    list: async (filter) => ({ jobs: all.filter((j) => j.scope.user === filter.user && (filter.chat === undefined || j.scope.chat === filter.chat)).toSorted((a, b) => b.started - a.started) }),
    get: async (user, id) => all.find((j) => j.id === id && j.scope.user === user),
    cancel: async (user, id) => {
      const at = all.findIndex((j) => j.id === id && j.scope.user === user);
      const found = all[at];
      if (found === undefined || !["queued", "held", "running", "asking"].includes(found.state)) return found;
      all[at] = { ...found, state: "cancelled", ended: 6_000 };
      return all[at];
    },
    start: unreached,
    owe: unreached,
    switches: unreached,
    dayCount: unreached,
    setSwitches: unreached,
    hold: unreached,
    letGo: unreached,
    again: unreached,
    answer: unreached,
    carryOn: unreached,
    resume: unreached,
    resumable: unreached,
    tagCheck: unreached,
    tagChecks: unreached,
  };
}

let root = "";
let app: App;
let token = "";
let jobs: (JobsApi & { all: JobView[] }) | undefined;
const clients: RpeClient[] = [];

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "rpe-ui-jobs-"));
  // The job routes take the harness's jobs once, as they are mounted, and reach only them: each test keeps its own list, which this hands the calls to.
  const harnessJobs = {
    list: (filter: Parameters<JobsApi["list"]>[0]) => jobs?.list(filter),
    get: (user: string, id: string) => jobs?.get(user, id),
    cancel: (user: string, id: string) => jobs?.cancel(user, id),
  };
  const turns = { harness: { jobs: harnessJobs } };
  app = await openApp({
    paths: dataPaths(join(root, "data")),
    config: configOf({ port: 0, lumiverse: { url: "http://127.0.0.1:7860", user: USER } }, {}, "the test's config"),
    version: "1.0.0",
    // The shared levels as shipped: the list's page and the characters of a brief a row keeps.
    areas: [{ name: "jobs", mount: (at) => at.routes.add("jobs", jobRoutes({ turns: turns as never, shared: () => readConfig([], null) })) }],
    log: lineLog(() => undefined),
  });
  token = (await app.auth.mintPageToken(USER, "extension")).token;
});

afterAll(async () => {
  for (const client of clients) client.close();
  await app.close();
  await rm(root, { recursive: true, force: true });
});

function client(): RpeClient {
  const routes = app.routes.fix();
  const made = createClient({
    timers: browserDeps().timers, missing: createStore(null), canSwitch: false, settings: createUiSettings(null), close() {},
    async connect() {
      return { state: { phase: "direct", address: "fixture" }, credential: { token: () => token, async renew() { return false; } },
        road: {
          kind: "direct", async follow() {}, async unfollow() {}, onLive: () => () => undefined, close() {},
          async request(method, path, _, given) {
            const auth = app.auth.answer("page", given, "tcp");
            const url = new URL(path, "https://fixture.invalid");
            const route = routes.get(url.pathname)?.get("GET")?.route;
            if (!auth || method !== "GET" || !route || "raw" in route) throw Error("unavailable");
            const query = readQuery({ ...route.query, limit: shape.whole({ least: 1 }) }, url.searchParams, path);
            if (!query.ok) throw Error(query.why);
            const result = await route.handle({ auth, user: auth.user, params: {}, query: query.value, body: undefined, signal: new AbortController().signal });
            return { status: 200, text: JSON.stringify(result) };
          },
        } };
    },
  });
  clients.push(made);
  return made;
}

/** Reads the jobs through the real routes until `done` says the page shows what is waited for. */
async function reading(chat: string | null, done: (shown: JobsShown) => boolean, controls?: JobControls) {
  let last: JobsShown | null = null;
  let heard = Promise.withResolvers<void>();
  const reader = readJobs(client(), chat, (shown) => {
    last = shown;
    if (done(shown)) heard.resolve();
  }, { controls });
  await heard.promise;
  return {
    reader,
    shown: () => last as unknown as JobsShown,
    /** Waits until the page shows what `until` says. */
    async next(until: (shown: JobsShown) => boolean) {
      heard = Promise.withResolvers<void>();
      done = until;
      if (last !== null && until(last)) return;
      await heard.promise;
    },
  };
}

/** The parts of a row that read the page's settings and its address: a brief cut at the shipped 90 characters, and the way to the job's page as a button. */
const STAND: Stand = new Map<unknown, (props: Record<string, unknown>) => unknown>([
  [JobBrief, (props) => h("p", { class: "rpe-line" }, briefLine(props.job as Parameters<typeof briefLine>[0], 90))],
  [OpenOnJobs, () => h("button", { type: "button" }, "Its page on Jobs")],
]);

const view = (shown: JobsShown, everyChat = false) => {
  const pressed: string[] = [];
  const tree = expand(h(JobsView, { shown, everyChat, onCancel: (id) => pressed.push(id) }), STAND);
  return { tree, pressed, row: (id: string) => elements(tree).find((e) => e.props["data-job"] === id) };
};
const buttons = (node: unknown): string[] => elements(node).filter((e) => e.type === "button").map((e) => textOf(e.props.children));

// The routes read the harness's jobs, kept in memory here, through the job routes the turn lane's area mounts (`jobRoutes`, as `turnRoutes` no longer carries them).
describe("the jobs, on RPE's own job routes", () => {
  test("a chat's jobs on its Turns page, newest started first, each by its row; Cancel only on one that has not ended, and its page on Jobs for the rest", async () => {
    jobs = keptJobs();
    const read = await reading(CHAT, (s) => s.jobs !== null);
    read.reader.stop();
    expect(read.shown().jobs?.map((j) => j.id)).toEqual(["job-run", "job-old"]);
    const { tree, row } = view(read.shown());
    expect(textOf(row("job-run")?.props.children)).toContain("keeperrunningIts page on JobsCancelIndex the lore that changed.");
    expect(buttons(row("job-run"))).toEqual(["Its page on Jobs", "Cancel"]);
    expect(buttons(row("job-old"))).toEqual(["Its page on Jobs"]);
    expect(textOf(row("job-old")?.props.children)).toContain("started by the author");
    // The row holds no report: it is read with the job whole, on its page.
    expect(read.shown().jobs?.find((j) => j.id === "job-old")).not.toHaveProperty("report");
    expect(textOf(row("job-old")?.props.children)).not.toContain("Chapter one, summarized.");
    expect(textOf(tree)).toContain("This chat's jobs");
    // On the Turns page, below its turns.
    const page = expand(h(TurnsView, { turns: [], more: false, loading: false, problem: null, jobs: { shown: read.shown(), onCancel: () => undefined }, onOpen: () => undefined, onMore: () => undefined }), STAND);
    expect(elements(page).some((e) => e.props["data-section"] === "jobs")).toBe(true);
  });

  test("an inventory row alone cannot authorize Cancel or update a different job", async () => {
    jobs = keptJobs();
    const read = await reading(CHAT, (s) => s.jobs !== null);
    const { pressed, row } = view(read.shown());
    press(row("job-run"), "Cancel");
    expect(pressed).toEqual(["job-run"]);
    read.reader.cancel("job-run");
    await read.next(s => s.cancelled?.job === "job-run");
    expect(read.shown().cancelled).toEqual({ job: "job-run", refused: "unavailable" });
    expect(jobs.all.find((j) => j.id === "job-run")?.state).toBe("running");
    expect(buttons(view(read.shown()).row("job-run"))).toEqual(["Its page on Jobs", "Cancel"]);

    read.reader.cancel("job-theirs");
    await read.next((s) => s.cancelled?.job === "job-theirs" && s.cancelled.refused !== null);
    expect(read.shown().cancelled).toEqual({ job: "job-theirs", refused: "unavailable" });
    expect(jobs.all.find((j) => j.id === "job-theirs")?.state).toBe("running");
    read.reader.stop();
  });

  test("a pending cancellation recovers by the same operation and never sends another command", async () => {
    jobs = keptJobs();
    const writes: string[] = [];
    const reads: string[] = [];
    const receipt: SteerReply["receipt"] = { op: "", generation: "g", observed: "r", target: "job-run",
      requested: "cancelJob", state: "pending", argsDigest: "original", affected: [], survivors: [] };
    const read = await reading(CHAT, shown => shown.jobs !== null, {
      observation: row => ({ job: row.id, scope: row.scope, press: { chat: CHAT, run: row.id, generation: "g", epoch: "e", rev: "r", attempt: "a" } }),
      async change(action, id, press, signal) {
        expect(signal.aborted).toBeFalse();
        expect([action, id]).toEqual(["cancel", "job-run"]);
        writes.push(press.op);
        receipt.op = press.op;
        return { receipt };
      },
      async receipt(op) {
        reads.push(op);
        return { receipt: { ...receipt, state: "effective" } };
      },
    });
    try {
      read.reader.cancel("job-run");
      await read.next(s => s.cancelled?.refused === "pending");
      read.reader.cancel("job-run");
      await read.next(s => s.cancelled?.refused === "uncertain");
      expect(writes).toHaveLength(1);
      expect(reads).toEqual(writes);
      expect(read.shown().jobs?.map(row => row.state)).toEqual(["running", "done"]);
    } finally {
      read.reader.stop();
    }
  });

  test("only an applied receipt with the original job refreshes the visible inventory", async () => {
    jobs = keptJobs();
    const local = jobs;
    const read = await reading(CHAT, shown => shown.jobs !== null, {
      observation: row => ({ job: row.id, scope: row.scope, press: { chat: CHAT, run: row.id, generation: "g", epoch: "e", rev: "r", attempt: "a" } }),
      async change(_, id, press) {
        const cancelled = await local.cancel(USER, id);
        if (!cancelled || "refused" in cancelled) throw Error("missing");
        return { job: cancelled, done: true, receipt: { op: press.op, generation: "g", observed: "r", target: id,
          requested: "cancelJob", state: "effective", argsDigest: "one", affected: [], survivors: [] } };
      },
      async receipt() { throw Error("unexpected lookup"); },
    });
    try {
      read.reader.cancel("job-run");
      await read.next(s => !!s.cancelled && !s.loading && s.jobs?.[0]?.state === "cancelled");
      expect(read.shown().cancelled).toEqual({ job: "job-run", refused: null });
      expect(buttons(view(read.shown()).row("job-run"))).toEqual(["Its page on Jobs"]);
    } finally {
      read.reader.stop();
    }
  });

  test("the user's jobs of every chat, each saying its chat", async () => {
    jobs = keptJobs();
    const all = await reading(null, (s) => s.jobs !== null);
    all.reader.stop();
    expect(all.shown().jobs?.map((j) => j.id)).toEqual(["job-other", "job-run", "job-old"]);
    const { tree, row } = view(all.shown(), true);
    expect(textOf(tree)).toContain("Your jobs");
    expect(textOf(row("job-other")?.props.children)).toContain("chat chat-harbour");
  });
});
