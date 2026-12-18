// Whether he is at a chat, for off-screen life (plan 3.2.2 build 4, §2.1.8 and §7 point 9, task 4.9): RPE knows his presence only as a
// page following the chat on the live hub (the Play view follows its chat; a Lumiverse page follows through the relay, whose lease runs
// out when the page stops asking). Ruled by the lead: away is no page following the chat, and with his setting `offscreen.whileAway`
// off, his leaving holds the chat's off-screen scenes and his return lets them go. This is the one thing the company does by itself, and
// it acts on his own leaving alone: it starts nothing, ends nothing, and lets go only what it held.
//
// What is held, by what it is: a scene that waits for a place is held by the Jobs page's own hold (`JobsApi.hold`), which keeps its
// place and starts it only once it is let go (`letGo`); a scene at work is held as his pause of its run holds it (`LiveApi.pause`),
// every agent of it at its next call, and let go the same way. While no page follows the chat, a scene that comes to wait or to work
// (started by the gm's settle after he left, or waiting again after RPE started) is held as it does. A scene someone else let go
// meanwhile is left to go on. Each hold and each let-go is logged. What is held lives in memory: after a restart a run's pause is gone
// with the run, and a scene that waited waits again unheld, to be held again if nobody follows its chat.

import type { Log } from "rp-harness/contracts";
import type { JobRefusal, JobsApi, JobView, LiveApi } from "../app/host-contracts";
import { offscreenUnderWay } from "./offscreen";

/** What presence works through: whose chats these are, the harness's jobs and runs, and his setting for a chat. */
export interface PresenceDeps {
  /** The user whose chats the pages follow. */
  owner(): string;
  jobs: Pick<JobsApi, "list" | "get" | "hold" | "letGo">;
  runs: Pick<LiveApi, "pause" | "letGo">;
  /** `offscreen.whileAway` at the chat's levels. */
  whileAway(user: string, chat: string): Promise<boolean>;
  log: Log;
}

/** How presence held a scene: waiting, by the job's hold; at work, by a pause of its run. */
type HeldAs = "waiting" | "working";

const refused = (r: JobView | JobRefusal): r is JobRefusal => "refused" in r;

export class Presence {
  /** The chats a page follows now. */
  readonly #followed = new Set<string>();
  /** What presence held, by chat, then by job: its user and how. */
  readonly #held = new Map<string, Map<string, { user: string; as: HeldAs }>>();
  /** Every change in the order it came, so a leaving and a return never cross. */
  #queue: Promise<void> = Promise.resolve();

  constructor(private readonly deps: PresenceDeps) {}

  /** The live hub's word: a page began to follow `chat` where none did (`present`), or the last one following it stopped. A name that is no chat (`~jobs` and the like) is no chat to be at. */
  followed(chat: string, present: boolean): void {
    if (chat.startsWith("~")) return;
    if (present) this.#followed.add(chat);
    else this.#followed.delete(chat);
    this.#then(() => (present ? this.#back(chat) : this.#left(chat)));
  }

  /** A job changed, as the Jobs list is told it: one of a chat nobody follows that comes to wait or to work is held, where his setting says so. */
  told(job: Pick<JobView, "id" | "state" | "scope">): void {
    const chat = job.scope.chat;
    if (chat === undefined || (job.state !== "queued" && job.state !== "running")) return;
    this.#then(async () => {
      const mine = this.#held.get(chat)?.get(job.id);
      // Held as waiting and now waiting or at work again: someone let it go, and it goes on.
      if (mine?.as === "waiting") {
        this.#held.get(chat)?.delete(job.id);
        return;
      }
      if (mine !== undefined || this.#followed.has(chat)) return;
      const view = await this.deps.jobs.get(job.scope.user, job.id);
      if (view === undefined || !offscreenUnderWay(view) || (await this.deps.whileAway(view.scope.user, chat))) return;
      const held = await this.#hold(view);
      if (held !== null) this.deps.log.info("An off-screen scene of a chat no page follows was held where it stood, as offscreen.whileAway (off) says; it goes on when a page follows the chat again.", { chat, job: view.id, as: held });
    });
  }

  /** Settles once every change told so far has been acted on. */
  settled(): Promise<void> {
    return this.#queue;
  }

  #then(step: () => Promise<void>): void {
    this.#queue = this.#queue.then(step).catch((error: unknown) => this.deps.log.error("Off-screen scenes could not be held or let go as the chat's followers changed.", { error: error instanceof Error ? error.message : String(error) }));
  }

  /** Holds one scene as it stands, and keeps that it did; null where it was neither waiting nor at work, or the harness refused. */
  async #hold(view: JobView): Promise<HeldAs | null> {
    const user = view.scope.user;
    const chat = view.scope.chat ?? "";
    let as: HeldAs | null = null;
    if (view.state === "queued") as = refused(await this.deps.jobs.hold(user, view.id)) ? null : "waiting";
    else if (view.state === "running" || view.state === "asking") as = (await this.deps.runs.pause(user, view.id)) ? "working" : null;
    if (as === null) return null;
    const mine = this.#held.get(chat) ?? new Map<string, { user: string; as: HeldAs }>();
    mine.set(view.id, { user, as });
    this.#held.set(chat, mine);
    return as;
  }

  /** The last page following the chat stopped: its off-screen scenes under way are held, where his setting says so. */
  async #left(chat: string): Promise<void> {
    const user = this.deps.owner();
    if (user === "" || this.#followed.has(chat) || (await this.deps.whileAway(user, chat))) return;
    const page = await this.deps.jobs.list({ user, chat, states: ["queued", "running", "asking"] });
    const held: string[] = [];
    for (const view of page.jobs.filter(offscreenUnderWay)) {
      if (this.#followed.has(chat)) break;
      if ((await this.#hold(view)) !== null) held.push(view.id);
    }
    if (held.length > 0) this.deps.log.info("No page follows the chat now, and offscreen.whileAway is off: its off-screen scenes are held where they stand until a page follows it again.", { chat, jobs: held });
  }

  /** A page follows the chat again: what presence held of it is let go; what someone else let go or ended meanwhile is passed over. */
  async #back(chat: string): Promise<void> {
    const mine = this.#held.get(chat);
    if (mine === undefined) return;
    this.#held.delete(chat);
    const gone: string[] = [];
    for (const [id, { user, as }] of mine) {
      const done = as === "waiting" ? !refused(await this.deps.jobs.letGo(user, id)) : await this.deps.runs.letGo(user, id);
      if (done) gone.push(id);
    }
    if (gone.length > 0) this.deps.log.info("A page follows the chat again: its off-screen scenes held while nobody followed it go on.", { chat, jobs: gone });
  }
}
