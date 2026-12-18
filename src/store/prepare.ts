// A chat's states made ready for the store that runs (plan §18.1 row 0.5, 4.1.1.3 W2).
// Under async PostgreSQL, reads simply await the batched loader and optional CPU `offloadFold`;
// standalone callers may still prepare missing periodic snapshots in stretches, most recently played first.

import type { JsonValue } from "../shared/json";
import type { ChatPreparing } from "../shared/preparing";
import type { Store } from "./store";

/** How long a reading over many turns works before it yields the event loop (`inStretches`). */
export const STRETCH_MS = 50;

/** Yields the event loop so pending I/O and requests run between stretches. */
export function letGo(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
}

/**
 * Runs `work` over each of `items` in order, yielding every `STRETCH_MS` (`letGo`).
 * Supports both synchronous and async `work` callbacks.
 */
export async function inStretches<I, T>(
  items: readonly I[],
  work: (item: I) => T | Promise<T>,
  around?: (stretch: () => void) => void,
): Promise<T[]> {
  const out: T[] = [];
  let at = 0;
  while (at < items.length) {
    const began = performance.now();
    const startAt = at;
    if (around) {
      const pending: Array<T | Promise<T>> = [];
      around(() => {
        for (; at < items.length && (at === startAt || performance.now() - began < STRETCH_MS); at++) {
          pending.push(work(items[at] as I));
        }
      });
      for (const item of pending) out.push(await item);
    } else {
      for (; at < items.length && (at === startAt || performance.now() - began < STRETCH_MS); at++) {
        out.push(await work(items[at] as I));
      }
    }
    if (at < items.length) await letGo();
  }
  return out;
}

export interface PreparerDeps {
  store: Store;
  /** The user this RPE belongs to: the one whose chats are made ready. */
  user: () => string;
  /** Runs a write in RPE's write queue (or directly on PostgreSQL). */
  write: (write: () => Promise<void> | void, label: string) => Promise<unknown>;
  log: {
    info(message: string, data: Record<string, JsonValue>): void;
    warn(message: string, data: Record<string, JsonValue>): void;
  };
}

/** The pass over chats whose states this build cannot use yet, and the reads that wait for it. */
export class Preparer {
  private user = "";
  private queue: string[] = [];
  private loaded: Promise<void> | null = null;
  private queueReady = false;
  private current: string | null = null;
  private readonly waiting = new Map<string, PromiseWithResolvers<void>>();
  private stopped = false;
  private running: Promise<void> | null = null;
  private begun = false;
  private progress: { done: number; of: number | null } = { done: 0, of: null };

  constructor(private readonly deps: PreparerDeps) {}

  /** Attach the writer before the first cold read and start background preparation when queued. */
  start(): void {
    if (this.begun || this.stopped) return;
    this.user = this.deps.user();
    if (this.user === "") return;
    this.begun = true;
    this.deps.store.projections.enqueue = this.deps.write;
    this.running = this.run();
  }

  /** Resolves once `chat` is ready for this build. */
  async ready(user: string, chat: string): Promise<void> {
    this.start();
    if (user !== this.user) return;
    if (!this.queueReady && this.loaded !== null) await this.loaded;
    if (this.current !== chat && !this.queue.includes(chat)) return;
    if (this.current !== chat) this.queue = [chat, ...this.queue.filter((c) => c !== chat)];
    let waits = this.waiting.get(chat);
    if (waits === undefined) {
      waits = Promise.withResolvers<void>();
      this.waiting.set(chat, waits);
    }
    await waits.promise;
  }

  /** How far the pass is with `chat`, or null when it does not hold it. */
  preparing(user: string, chat: string): ChatPreparing | null {
    this.start();
    if (user !== this.user) return null;
    if (this.current === chat) return { ahead: 0, ...this.progress };
    const at = this.queue.indexOf(chat);
    return at < 0 ? null : { ahead: at + (this.current === null ? 0 : 1), done: 0, of: null };
  }

  /** Ends the pass after the stretch that runs; every read that waits goes on. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.deps.store.projections.enqueue = undefined;
    await this.deps.store.projections.settled();
    this.queue = [];
    for (const waits of this.waiting.values()) waits.resolve();
    this.waiting.clear();
    await this.running;
  }

  private async run(): Promise<void> {
    let markLoaded!: () => void;
    this.loaded = new Promise<void>((resolve) => {
      markLoaded = resolve;
    });
    try {
      this.queue = await this.deps.store.user(this.user).unprepared();
    } catch (error) {
      this.queueReady = true;
      markLoaded();
      this.deps.log.warn("Could not list chats waiting for snapshot preparation.", { error: error instanceof Error ? error.message : String(error) });
      return;
    }
    this.queueReady = true;
    markLoaded();
    if (this.queue.length) {
      this.deps.log.info("RPE makes ready the states of chats this build cannot use yet, one chat at a time; a read of one waits for it.", { chats: this.queue.length });
    }
    for (let chat = this.queue.shift(); chat !== undefined && !this.stopped; chat = this.queue.shift()) {
      this.current = chat;
      try {
        await this.prepare(chat);
      } catch (error) {
        this.deps.log.warn("A chat's states could not be made ready for this build: each of its reads folds what it needs as it goes.", { chat, error: error instanceof Error ? error.message : String(error) });
      } finally {
        this.current = null;
        this.waiting.get(chat)?.resolve();
        this.waiting.delete(chat);
      }
    }
  }

  private async prepare(chat: string): Promise<void> {
    const s = this.deps.store.user(this.user);
    const began = performance.now();
    let stretches = 0;
    let changes = 0;
    let longest = 0;
    let after: string | null = null;
    let left = Number.POSITIVE_INFINITY;
    this.progress = { done: 0, of: null };
    while (!this.stopped) {
      const at = performance.now();
      const step = await s.prepareNext(chat, after, STRETCH_MS);
      longest = Math.max(longest, performance.now() - at);
      if (step.at === null) break;
      if (step.at === after && step.left >= left) throw new Error("a stretch's snapshot could not be stored");
      stretches++;
      changes += step.changes;
      if (step.left < left) await this.deps.write(() => s.storeHeld(), "snapshots of a chat made ready for this build");
      const of = this.progress.of ?? step.wanted;
      this.progress = { done: Math.max(0, of - step.left), of };
      if (step.left === 0) break;
      after = step.at;
      left = step.left;
      await letGo();
    }
    this.deps.log.info("A chat's states were made ready for this build.", { chat, stretches, changes, ms: Math.round(performance.now() - began), longestStretchMs: Math.round(longest) });
  }
}
