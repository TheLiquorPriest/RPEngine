// Real restart integration tests for Build's model jobs (Task 4.99 (a)): per-kind restart policy
// across all five Build model job kinds, closing the application and reopening on the same disk and
// SQLite state to verify event-driven reattach (without 1-second polling), preserved partial proposals,
// and rendering `job_gone` from `guidance/.prompts/build-jobs.md` with no hardcoded fallback words.

import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { CreateHarnessOptions } from "rp-harness";
import type { JobsApi, JobView } from "rp-harness/contract";
import { createFolderHost } from "rp-harness/hosts/folder";
import { type Answer, gate, rigModels, scriptedModel } from "rp-harness/testing/rig";
import { EXTENSION_IDENTIFIER, readRegistration, REGISTRATION_FILE } from "../../src/adapter/lumiverse/pipe-wire";
import { LumiverseSession } from "../../src/adapter/lumiverse/session";
import { dataPaths, openApp, SecretsFile } from "../../src/app";
import { compose } from "../../src/app/compose";
import { configOf, prepareDataFolder } from "../../src/app/config";
import { MODEL_KINDS } from "../../src/build/jobs/kinds";
import { JOB_LIMIT_DEFAULTS } from "../../src/build/jobs/limits";
import { ModelJobs, WORLD_PROPOSE } from "../../src/build/jobs/model";
import { JOBS_PATH } from "../../src/build/jobs/routes";
import { WORLDS_PATH } from "../../src/build/worlds-routes";
import { startExtension } from "../../src/ext/start";
import type { JobSummary } from "../../src/shared/jobs";
import { REAL_CLOCK } from "../ext/rig";
import { StandInDb } from "../standin/db";
import { LumiverseServer } from "../standin/http";
import { ADMIN, installRpe } from "../standin/install";
import { StandIn } from "../standin/lumiverse";
import { makeBed } from "../build-mode/bed";
import { CONNECTION, USER } from "../turn/bed";

const PASSWORD = "brass and lamp oil";
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn().catch(() => undefined);
});

async function openBuildHarness(answers: Answer[]) {
  const root = await mkdtemp(join(tmpdir(), "rpe-build-restart-"));
  const paths = dataPaths(join(root, "rpe"));
  await prepareDataFolder(paths);
  await writeFile(paths.globalConfig, "stack: { off: [] }\n", "utf8");

  const db = new StandInDb();
  db.write({ user: [{ id: USER, name: "Marlow", email: "marlow@example.invalid", username: "marlow" }], characters: [], chats: [], messages: [], world_books: [], world_book_entries: [], personas: [], presets: [], settings: [], message_breakdowns: [] });
  const host = new StandIn();
  host.db = db;
  const server = new LumiverseServer({ clock: REAL_CLOCK, db, host, accounts: [{ id: USER, username: "marlow", password: PASSWORD }] });
  const { id: extId } = await installRpe(host, { code: (api) => startExtension(api) });
  const signIn = await new LumiverseSession({ base: server.base, fetch: server.fetch, signIn: null, save: async () => undefined, owner: () => USER, clock: REAL_CLOCK, log: () => undefined }).signIn("marlow", PASSWORD);
  await new SecretsFile(paths.secrets).write("lumiverse", { ...signIn });

  cleanups.push(async () => {
    await host.spindle.disable(ADMIN, extId);
    await server.stop();
    await db.close();
    await rm(root, { recursive: true, force: true });
  });

  const model = scriptedModel(answers, { contextWindow: 64_000, maxTokens: 4_000 });
  const config = configOf({ port: 0, lumiverse: { url: server.base, user: USER, database: db.path, connection: CONNECTION } }, {}, "build restart test");

  const until = async <T>(what: string, check: () => T | null | undefined | false | Promise<T | null | undefined | false>): Promise<T> => {
    const end = Date.now() + 8_000;
    for (;;) {
      const v = await check();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await Bun.sleep(5);
    }
  };

  const startApp = async () => {
    const listed = rigModels([model]);
    const scripted: Pick<CreateHarnessOptions, "models"> = {
      models: {
        models: () => listed,
        agentModel: async (choice) => model.agentModel(choice.effort === undefined || choice.effort === "inherit" || choice.effort === "auto" ? "off" : choice.effort),
      },
    };
    const composition = compose({ fetch: server.fetch, open: server.open, harness: scripted });
    const app = await openApp({ paths, config, version: "build-test", areas: [...composition.areas], ui: null });
    const token = (await app.auth.mintPageToken(USER, "extension")).token;
    const listening = await app.start();
    const origins = new Set([new URL(listening.url).origin, new URL(listening.loopback).origin]);
    for (const origin of origins) host.servers.set(origin, (request) => fetch(request));
    await until("extension registration", () => {
      const registered = readRegistration(JSON.parse(host.readFile(`users/${USER}/extensions/${EXTENSION_IDENTIFIER}/${REGISTRATION_FILE}`) ?? "null"));
      return registered !== null && origins.has(new URL(registered.base).origin) ? registered : null;
    });
    const page = async <T>(method: "GET" | "POST", path: string, body?: unknown) => {
      const res = await fetch(`${listening.url}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: (await res.json()) as T };
    };
    return { app, composition, page, close: () => app.close() };
  };

  let current = await startApp();
  cleanups.push(() => current.close());

  return {
    get current() {
      return current;
    },
    model,
    until,
    restart: async () => {
      await current.close();
      current = await startApp();
      cleanups.push(() => current.close());
    },
  };
}

describe("Build jobs across restarts (4.99 (a))", () => {
  test("every Build model kind declares whether it resumes across a restart or is marked interrupted", () => {
    expect(MODEL_KINDS.refine.resumeOnRestart).toBe(true);
    expect(MODEL_KINDS.index_text.resumeOnRestart).toBe(true);
    expect(MODEL_KINDS.describe_map.resumeOnRestart).toBe(true);
    expect(MODEL_KINDS.import_lore.resumeOnRestart).toBe(false);
    expect(MODEL_KINDS.propose_routines.resumeOnRestart).toBe(false);
  });

  test("a Refine job paused at its second model call reattaches on the same disk/SQLite state, waits by event (not 1s polling), and ends done with proposals from both runs", async () => {
    const beforeGate = gate();
    const afterGate = gate();
    const h = await openBuildHarness([
      { pieces: [{ call: WORLD_PROPOSE, args: { proposals: [{ collection: "places", key: "old_mill", value: { name: "Old mill" }, confidence: 0.8 }] } }] },
      { pieces: [{ hold: beforeGate }, { text: "Should be interrupted before sending." }] },
      { pieces: [{ hold: afterGate }, { call: WORLD_PROPOSE, args: { proposals: [{ collection: "places", key: "riverside_inn", value: { name: "Riverside inn" }, confidence: 0.9 }] } }] },
      { pieces: [{ text: "Added both places." }] },
    ]);

    const created = await h.current.page<{ world: { id: string } }>("POST", WORLDS_PATH, { name: "Fernwick", template: null });
    expect(created.status).toBe(200);
    const world = created.body.world.id;

    const started = await h.current.page<{ job: string }>("POST", JOBS_PATH, { world, kind: "refine", input: { instructions: "Add the old mill and the inn." } });
    expect(started.status).toBe(200);
    const jobId = started.body.job;

    // Wait until proposal 1 landed in build_job.result AND model call 2 is parked on beforeGate.
    await h.until("first proposal kept and second model call in flight", async () => {
      const listed = await h.current.page<{ jobs: JobSummary[] }>("GET", `${JOBS_PATH}?world=${world}`);
      const job = listed.body.jobs.find((j) => j.jobId === jobId);
      const proposals = job?.result && "proposals" in job.result ? job.result.proposals.length : 0;
      return proposals === 1 && h.model.requests.length >= 2;
    });

    // Gracefully close app (stopping build & harness) and reopen on the exact same disk & SQLite files.
    await h.restart();

    const afterRestart = await h.current.page<{ jobs: JobSummary[] }>("GET", `${JOBS_PATH}?world=${world}`);
    const reattached = afterRestart.body.jobs.find((j) => j.jobId === jobId);
    expect(reattached?.status).toBe("running");

    await h.until("recovered RPH job to reach its post-restart model call", () => h.model.requests.length >= 3);

    // Open afterGate after restart and confirm direct event-driven completion (well below a 1000ms poll).
    const openedAt = Date.now();
    afterGate.open();
    const finished = await h.until("reattached refine job to end done", async () => {
      const listed = await h.current.page<{ jobs: JobSummary[] }>("GET", `${JOBS_PATH}?world=${world}`);
      const job = listed.body.jobs.find((j) => j.jobId === jobId);
      return job?.status === "done" ? job : null;
    });
    const elapsedAfterGateMs = Date.now() - openedAt;
    expect(elapsedAfterGateMs).toBeLessThan(900);

    const keys = finished.result && "proposals" in finished.result ? finished.result.proposals.map((p) => p.key).sort() : [];
    expect(keys).toEqual(["old_mill", "riverside_inn"]);
  });

  test("renders job_gone from guidance/.prompts/build-jobs.md when RPH no longer holds the job, with zero 1s polling", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rpe-job-gone-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const guidanceRoot = resolve(import.meta.dir, "../../guidance");
    mkdirSync(join(dir, "files", "defaults", ".prompts"), { recursive: true });
    copyFileSync(join(guidanceRoot, ".prompts", "build-jobs.md"), join(dir, "files", "defaults", ".prompts", "build-jobs.md"));
    const { files } = await createFolderHost({ dir, user: USER });
    const bed = makeBed();
    cleanups.push(() => {
      bed.db.close();
      return Promise.resolve();
    });
    const { WorldService } = await import("../../src/worlds/service");
    const { JobHome } = await import("../../src/build/jobs/home");
    const worlds = new WorldService({ store: bed.store, writes: bed.writes, log: bed.log });
    const made = await worlds.create(USER, "Fernwick", "fantasy_town");

    const jobsApi = {
      start: async () => ({ id: "rph-missing", agent: "build-refine", brief: "b", state: "running", scope: { user: USER, session: "s1" }, startedBy: "user", started: 0, usage: { calls: 0, input: 0, output: 0 } }) as unknown as JobView,
      get: async () => undefined,
      cancel: async () => undefined,
    } as unknown as JobsApi;
    const models = new ModelJobs({
      rph: { jobs: jobsApi, files, onJob: () => () => undefined },
      worlds,
      books: { entries: async () => [], entry: async () => null },
      log: bed.log,
      limits: async () => JOB_LIMIT_DEFAULTS,
      reaches: async () => false,
    });
    const home = new JobHome({ db: bed.db, writes: bed.writes, log: bed.log, limits: async () => JOB_LIMIT_DEFAULTS, runners: models.runners(), told: () => undefined });
    const beganAt = Date.now();
    await home.start(USER, "refine", made.world.id, { instructions: "Add the old mill." });
    await home.idle();
    expect(Date.now() - beganAt).toBeLessThan(800);
    const [summary] = home.list(USER, made.world.id);
    expect(summary?.status).toBe("failed");
    // Exact wording from guidance/.prompts/build-jobs.md (`job_gone`).
    expect(summary?.message).toBe("RPH no longer has the job.");
  });
});
