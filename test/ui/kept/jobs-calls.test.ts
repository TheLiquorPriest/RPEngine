// Build's jobs on RPE's job routes through the kept App (PlanChatUI-B2 item 5): `lre.job` start, list, cancel and dismiss reach typed routes, a job
// ends with the result the Tools list and the job page read, no word of "unavailable" is said, a job told on RPE's live feed is today's
// `lre.job.update`, and Build's view of a job follows it to its end, reading the jobs again when the hub dropped words of them.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { jobStore, trackJobs } from "../../../src/frontend/build/jobs";
import type { LiveListener } from "../../../src/ui/client";
import { keptApp, type ToastSettings } from "../../../src/ui/kept/app";
import { calls as jobsFile } from "../../../src/ui/kept/calls/jobs";
import { webHost } from "../../../src/ui/kept/host";
import { createStore } from "../../../src/ui/store";
import { handTimers, routeClient } from "./bed";
import { openPage, type Page } from "./dom";

let page: Page;
beforeAll(() => {
  page = openPage();
});
afterAll(() => page.close());

const SETTINGS: ToastSettings = { toastsShown: 3, errorToastMs: 6000, toastMs: 3500 };
const quiet = { follow: () => () => undefined };

describe("Build's jobs through the kept App", () => {
  test("a job is started, read back as the Tools list shows it, cancelled where it has ended and dismissed; none of it is said as unavailable", async () => {
    const rpe = await routeClient();
    const kept = keptApp({ client: { ...rpe.client, ...quiet }, chat: createStore<string | null>(null), mode: "build", host: webHost({ revokeMs: () => 1000 }), timers: handTimers(), settings: () => SETTINGS });
    const created = await kept.app.request({ type: "lre.world", op: "create", name: "Fernwick", template: "fantasy_town" });
    const worldId = created?.world?.id ?? "";
    const started = await kept.app.request({ type: "lre.job", op: "start", kind: "playtest", worldId, input: { turns: ["look around"] } });
    expect(started?.jobId).toMatch(/^job/);
    let job = (await kept.app.request({ type: "lre.job", op: "list", worldId }))?.jobs?.[0];
    for (let i = 0; i < 200 && job?.status === "running"; i++) {
      await new Promise((done) => setTimeout(done, 5));
      job = (await kept.app.request({ type: "lre.job", op: "list", worldId }))?.jobs?.[0];
    }
    expect(job).toMatchObject({ jobId: started?.jobId, kind: "playtest", status: "done", progress: 1 });
    expect(job?.result && "turns" in job.result ? job.result.turns.map((t) => t.user) : []).toEqual(["look around"]);
    // An ended job cannot be cancelled: said on the page, in RPE's route's words.
    expect(await kept.app.request({ type: "lre.job", op: "cancel", jobId: started?.jobId ?? "" })).toBeNull();
    expect(await kept.app.request({ type: "lre.job", op: "dismiss", jobId: started?.jobId ?? "" })).toEqual({});
    expect((await kept.app.request({ type: "lre.job", op: "list", worldId }))?.jobs).toEqual([]);
    expect(kept.said.get().filter((word) => /unavailable|does not have yet/i.test(word))).toEqual([]);
    kept.stop();
  });

  test("a job told on RPE's live feed is today's lre.job.update; one read back as interrupted is told as a failure", () => {
    const data = { jobId: "job1", kind: "check_world", worldId: "w", progress: 0.5 };
    const event = (rest: Record<string, unknown>) => ({ chat: "", seq: 1, kind: "build_job", at: 0, data: { ...data, ...rest } }) as never;
    const ctx = {} as never;
    expect(jobsFile.live?.(event({ status: "running" }), ctx)).toEqual([{ lre: expect.any(Number), type: "lre.job.update", jobId: "job1", kind: "check_world", status: "running", progress: 0.5 }]);
    expect(jobsFile.live?.(event({ status: "interrupted", message: "Interrupted by a restart. Run it again." }), ctx)).toMatchObject([{ status: "failed", message: "Interrupted by a restart. Run it again." }]);
    expect(jobsFile.live?.({ chat: "", seq: 1, kind: "world", at: 0, data: {} } as never, ctx)).toEqual([]);
  });

  test("Build's job view follows its job to its end: a word of the job on the user's channel moves it, and words the hub dropped while the page fell behind have the jobs read again", async () => {
    const heard = new Map<string, LiveListener>();
    const follow = (channel: string, listener: LiveListener) => (heard.set(channel, listener), () => undefined);
    const kept: { status: string }[] = [{ status: "running" }];
    const file = { ...jobsFile, serve: async () => ({ jobs: kept.map((k) => ({ jobId: "job1", kind: "refine", worldId: "w", progress: 1, createdAt: 0, updatedAt: 0, ...k })) }) as never };
    const app = keptApp({ client: { call: () => Promise.reject(new Error("no route")), follow } as never, chat: createStore<string | null>(null), mode: "build", host: webHost({ revokeMs: () => 1000 }), timers: handTimers(), settings: () => SETTINGS, calls: [file], jobs: trackJobs });
    const status = (): string | undefined => jobStore.get()["w:refine"]?.status;
    jobStore.set({ "w:refine": { jobId: "job1", kind: "refine", worldId: "w", status: "running", progress: 0.2 } });
    const user = heard.get("~user");
    // Its end told on the user's channel: the view shows it ended.
    user?.events([{ chat: "~user", seq: 1, kind: "build_job", at: 0, data: { jobId: "job1", kind: "refine", worldId: "w", status: "done", progress: 1 } } as never], null);
    expect(status()).toBe("done");
    // Its end among the words the hub dropped: the jobs are read again, and it shows as RPE keeps it.
    jobStore.set({ "w:refine": { jobId: "job1", kind: "refine", worldId: "w", status: "running", progress: 0.2 } });
    kept[0] = { status: "done" };
    user?.events([], { from: 2, to: 40 });
    for (let i = 0; i < 50 && status() === "running"; i++) await new Promise((done) => setTimeout(done, 1));
    expect(status()).toBe("done");
    app.stop();
    jobStore.set({});
  });
});
