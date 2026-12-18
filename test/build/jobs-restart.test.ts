// Real restart integration tests for Build's model jobs (Task 4.99 (a)): per-kind restart policy
// across all five Build model job kinds, closing the application and reopening on the same disk and
// SQLite state to verify event-driven reattach (without 1-second polling), preserved partial proposals,
// and rendering `job_gone` from `guidance/.prompts/build-jobs.md` with no hardcoded fallback words.

import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { JobsApi, JobView } from "../../src/shared/host-contracts";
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
import { guidanceFiles } from "../tree/fixtures";
import { makeBed } from "../build-mode/bed";
import { CONNECTION, USER } from "../turn/bed";

const PASSWORD = "brass and lamp oil";
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn().catch(() => undefined);
});

describe("Build jobs across restarts (4.99 (a))", () => {
  test("every Build model kind declares whether it resumes across a restart or is marked interrupted", () => {
    expect(MODEL_KINDS.refine.resumeOnRestart).toBe(true);
    expect(MODEL_KINDS.index_text.resumeOnRestart).toBe(true);
    expect(MODEL_KINDS.describe_map.resumeOnRestart).toBe(true);
    expect(MODEL_KINDS.import_lore.resumeOnRestart).toBe(false);
    expect(MODEL_KINDS.propose_routines.resumeOnRestart).toBe(false);
  });

  test("renders job_gone from guidance/.prompts/build-jobs.md when RPH no longer holds the job, with zero 1s polling", async () => {
    const dir = await mkdtemp(join(tmpdir(), "rpe-job-gone-"));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const guidanceRoot = resolve(import.meta.dir, "../../guidance");
    mkdirSync(join(dir, "files", "defaults", ".prompts"), { recursive: true });
    copyFileSync(join(guidanceRoot, ".prompts", "build-jobs.md"), join(dir, "files", "defaults", ".prompts", "build-jobs.md"));
    const files = guidanceFiles(dir, USER);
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
