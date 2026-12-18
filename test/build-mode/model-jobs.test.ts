// Build's model jobs as RPH jobs (PlanChatUI-B5): a Refine runs as a job of no chat under a scope naming only the user, its agent is given
// its input by name and proposes through `world_propose`, each call checked against the draft and kept with the job. RPH's jobs are a fake
// whose "agent" makes the calls a model would, and the pieces it starts with `task` run in the same job.

import { afterEach, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentRef, JobsApi, JobView, ToolResult } from "../../src/shared/host-contracts";
import type { JobStart, Scope } from "../../src/shared/host-contracts";
import type { UserScope } from "rp-harness/contracts";
import { guidanceFiles } from "../tree/fixtures";
import { JobHome } from "../../src/build/jobs/home";
import { JOB_LIMIT_DEFAULTS } from "../../src/build/jobs/limits";
import { BUILD_GIVEN, ModelJobs, WORLD_PROPOSE } from "../../src/build/jobs/model";
import { WorldService } from "../../src/worlds/service";
import { makeBed, USER } from "./bed";

const GUIDANCE = resolve(import.meta.dir, "../../guidance");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A Refine of an invented world, whose RPH job is a fake: `play` makes the calls its agents would, each as the agent it names. */
async function refine(play: (propose: (agent: AgentRef, args: Record<string, unknown>) => Promise<ToolResult | undefined>) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "rpe-model-jobs-"));
  dirs.push(dir);
  for (const [kind, name] of [["prompts", "build-jobs"], ["prompts", "engine-answers"], ["tools", WORLD_PROPOSE]] as const) {
    mkdirSync(join(dir, "files", "defaults", `.${kind}`), { recursive: true });
    copyFileSync(join(GUIDANCE, `.${kind}`, `${name}.md`), join(dir, "files", "defaults", `.${kind}`, `${name}.md`));
  }
  const files = guidanceFiles(dir, USER);
  const bed = await makeBed();
  try {
    const worlds = new WorldService({ store: bed.store, writes: bed.writes, log: bed.log });
  const made = await worlds.create(USER, "Fernwick", "fantasy_town");
  let state: JobView["state"] = "running";
  let current: JobView | undefined = { id: "rph-1", state } as unknown as JobView;
  const started: { scope: Scope | UserScope; start: JobStart }[] = [];
  const given: { request?: string }[] = [];
  const jobListeners = new Set<(job: JobView) => void>();
  let models: ModelJobs | null = null;
  const jobs = {
    async start(scope: Scope | UserScope, start: JobStart) {
      started.push({ scope, start });
      // As RPH's start does, it gives the agent its input by name while it makes the agent, before it answers.
      given.push(JSON.parse((await models?.views({ user: USER, session: "s1" }, { id: "a1", definition: start.agent, job: "rph-1" }, start.attach?.[0] ?? "")) ?? "{}") as { request?: string });
      // The agents' run: what a model would do with the tool.
      void (async () => {
        const tool = (await models?.tools({ user: USER, session: "s1" }))?.find((t) => t.name === WORLD_PROPOSE);
        await play(async (agent, args) => tool?.run(args as never, { scope: { user: USER, session: "s1" }, agent, run: "r1", callId: "c1", signal: new AbortController().signal, onUpdate: () => undefined } as never));
        state = "done";
        current = { id: "rph-1", state } as unknown as JobView;
        for (const listener of jobListeners) listener(current);
      })();
      return { id: "rph-1", agent: start.agent, brief: start.brief, state: "running", scope: { user: USER, session: "s1" }, startedBy: "user", started: 0, usage: { calls: 0, input: 0, output: 0 } } as unknown as JobView;
    },
    get: async () => current,
    cancel: async () => undefined,
  } as unknown as JobsApi;
  models = new ModelJobs({
    rph: {
      jobs,
      files,
      onJob: (listener) => {
        jobListeners.add(listener);
        return () => jobListeners.delete(listener);
      },
    },
    worlds,
    books: { entries: async () => [], entry: async () => null },
    log: bed.log,
    limits: async () => JOB_LIMIT_DEFAULTS,
    reaches: async () => false,
  });
  const home = new JobHome({ db: bed.db, writes: bed.writes, log: bed.log, limits: async () => JOB_LIMIT_DEFAULTS, runners: models.runners(), told: () => undefined });
    await home.start(USER, "refine", made.world.id, { instructions: "Add the old mill by the river." });
    await home.idle();
    const [job] = await home.list(USER, made.world.id);
    return { started, given, job };
  } finally {
    await bed.close();
  }
}

const LEAD: AgentRef = { id: "build-refine-1", definition: "build-refine", job: "rph-1" };

test("a Refine runs as an RPH job of no chat: its agent is given the request by name, an unknown kind is dropped with why, and what stands is the job's result", async () => {
  const answers: unknown[] = [];
  const { started, given, job } = await refine(async (propose) => {
    answers.push(await propose(LEAD, { proposals: [{ collection: "places", key: "old_mill", value: { name: "Old mill" }, confidence: 0.8 }, { collection: "entities", key: "ghost", value: { kind: "no_such_kind", name: "Ghost" }, confidence: 0.5 }] }));
  });
  // A scope naming the user and no chat or turn; the agent is the kind's definition, given its input by name.
  expect(started.map((s) => [s.scope, s.start.agent, s.start.attach])).toEqual([[{ user: USER }, "build-refine", [expect.stringMatching(new RegExp(`^${BUILD_GIVEN}:job`))]]]);
  expect(given[0]?.request).toBe("Add the old mill by the river.");
  expect(JSON.stringify(answers[0])).toContain("used a kind this world doesn't have (no_such_kind)");
  expect(job).toMatchObject({ kind: "refine", status: "done" });
  expect(job?.result && "proposals" in job.result ? job.result.proposals.map((p) => [p.collection, p.key]) : []).toEqual([["places", "old_mill"]]);
});

test("two agents of one job proposing one id: the later stands, and its answer names the agent that made the earlier, which its own fix does not", async () => {
  const piece: AgentRef = { id: "build-refine-2", definition: "build-refine", parent: LEAD.id, job: "rph-1" };
  const texts: string[] = [];
  const said = (result: ToolResult | undefined): string => result?.content.map((c) => ("text" in c ? c.text : "")).join("\n") ?? "";
  const { job } = await refine(async (propose) => {
    await propose(LEAD, { proposals: [{ collection: "places", key: "old_mill", value: { name: "Old mill" } }] });
    texts.push(said(await propose(piece, { proposals: [{ collection: "places", key: "old_mill", value: { name: "Mill by the river" } }] })));
    texts.push(said(await propose(piece, { proposals: [{ collection: "places", key: "old_mill", value: { name: "The river mill" } }] })));
  });
  expect(texts[0]).toContain("old_mill was proposed already by build-refine-1");
  expect(texts[1]).not.toContain("was proposed already");
  expect(job?.result && "proposals" in job.result ? job.result.proposals.map((p) => [p.key, (p.value as { name?: string }).name]) : []).toEqual([["old_mill", "The river mill"]]);
});
