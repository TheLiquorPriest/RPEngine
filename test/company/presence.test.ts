// His presence at a chat, for off-screen life (task 4.9): with offscreen.whileAway off, when the last page following a chat stops, its
// off-screen scenes are held (one waiting by the job's hold, one at work by a pause of its run) and let go at its next follow; RPE's own
// readers make nobody present; a scene that comes to wait while nobody follows is held as it does; nothing else is touched. The
// harness's jobs and runs are invented here, as the contract names them. Every name here is invented.

import { describe, expect, test } from "bun:test";
import type { JobRefusal, JobView } from "../../src/shared/host-contracts";
import { gatherLiveKinds, LIVE_JOBS, LiveHub } from "../../src/app/live";
import { Presence, type PresenceDeps } from "../../src/company/presence";
import { isRecord } from "../../src/shared/json";
import { JOB_KIND } from "../../src/turn/jobs";

const USER = "user-a";
const CHAT = "chat-harbour";

interface Rig {
  hub: LiveHub;
  jobs: Map<string, JobView>;
  /** Every call made of the harness, in order. */
  calls: string[];
  /** Every line logged at info. */
  said: string[];
  whileAway: boolean;
  /** Settles once presence has acted on every change told so far. */
  settle(): Promise<void>;
}

function job(id: string, state: JobView["state"], purpose = "offscreen", chat = CHAT): JobView {
  return { id, agent: "gm-assistant", for: purpose, brief: "Two at the quay.", state, scope: { user: USER, chat, session: id }, startedBy: { id: "gm-1", definition: "gm" }, started: 1, usage: { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } } as JobView;
}

function rig(listed: JobView[]): Rig {
  const r: Rig = { hub: new LiveHub({ queueEvents: 10, now: () => 1, kinds: gatherLiveKinds([{ name: "turn", liveKinds: [JOB_KIND] }]) }), jobs: new Map(listed.map((j) => [j.id, j])), calls: [], said: [], whileAway: false, settle: () => presence.settled() };
  const state = (id: string, from: JobView["state"], to: JobView["state"]): JobView | JobRefusal => {
    const j = r.jobs.get(id);
    if (j === undefined || j.state !== from) return { refused: "state", id, state: j?.state ?? "done", applies: [from] };
    const now = { ...j, state: to };
    r.jobs.set(id, now);
    return now;
  };
  const deps: PresenceDeps = {
    owner: () => USER,
    jobs: {
      list: async (filter) => ({ jobs: [...r.jobs.values()].filter((j) => j.scope.chat === filter.chat && (filter.states === undefined || filter.states.includes(j.state))) }),
      get: async (_user, id) => r.jobs.get(id),
      hold: async (_user, id) => (r.calls.push(`hold ${id}`), state(id, "queued", "held")),
      letGo: async (_user, id) => (r.calls.push(`letGo ${id}`), state(id, "held", "queued")),
    },
    runs: {
      pause: async (_user, run) => (r.calls.push(`pause ${run}`), true),
      letGo: async (_user, run) => (r.calls.push(`resume ${run}`), true),
    },
    whileAway: async () => r.whileAway,
    log: { debug: () => undefined, info: (message) => void r.said.push(message), warn: () => undefined, error: () => undefined },
  };
  const presence = new Presence(deps);
  r.hub.presence((chat, present) => presence.followed(chat, present));
  r.hub.follow(LIVE_JOBS, {
    own: true,
    take: (batch) => {
      for (const e of batch.events) if (isRecord(e.data) && isRecord(e.data.job)) presence.told(e.data.job as unknown as JobView);
      return true;
    },
  });
  return r;
}

const page = { take: () => true };

describe("presence", () => {
  test("the last page gone holds the chat's off-screen scenes, waiting and at work, and nothing else; the next follow lets go of them", async () => {
    const r = rig([job("j-wait", "queued"), job("j-work", "running"), job("j-index", "running", "index"), job("j-other", "running", "offscreen", "chat-other")]);
    // RPE's own reader of the chat makes nobody present, and its stop is nobody's leaving.
    r.hub.follow(CHAT, { own: true, take: () => true }).stop();
    await r.settle();
    expect(r.calls).toEqual([]);
    const one = r.hub.follow(CHAT, page);
    const two = r.hub.follow(CHAT, page);
    one.stop();
    await r.settle();
    expect(r.calls).toEqual([]);
    two.stop();
    await r.settle();
    expect(r.calls.sort()).toEqual(["hold j-wait", "pause j-work"]);
    expect(r.said).toHaveLength(1);
    r.calls.length = 0;
    r.hub.follow(CHAT, page);
    await r.settle();
    expect(r.calls.sort()).toEqual(["letGo j-wait", "resume j-work"]);
    expect(r.jobs.get("j-wait")?.state).toBe("queued");
    expect(r.said).toHaveLength(2);
  });

  test("with offscreen.whileAway on, his leaving holds nothing", async () => {
    const r = rig([job("j-wait", "queued"), job("j-work", "running")]);
    r.whileAway = true;
    r.hub.follow(CHAT, page).stop();
    await r.settle();
    expect(r.calls).toEqual([]);
  });

  test("a scene that comes to wait while nobody follows its chat is held; one of a followed chat is not; one someone let go goes on", async () => {
    const r = rig([]);
    const told = (j: JobView): void => {
      r.jobs.set(j.id, j);
      // The Jobs list is told a job's row; presence reads its id, state and scope.
      JOB_KIND.publish(r.hub, LIVE_JOBS, { job: j } as never);
    };
    // Nobody has followed the chat since RPE started: he is away from it.
    told(job("j-late", "queued"));
    await r.settle();
    expect(r.calls).toEqual(["hold j-late"]);
    // Someone let it go meanwhile, and it went to work: it goes on.
    r.jobs.set("j-late", job("j-late", "running"));
    told(job("j-late", "running"));
    await r.settle();
    expect(r.calls).toEqual(["hold j-late"]);
    r.hub.follow(CHAT, page);
    told(job("j-here", "queued"));
    await r.settle();
    expect(r.calls).toEqual(["hold j-late"]);
  });
});
