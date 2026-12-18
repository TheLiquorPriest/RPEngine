// Projection backfill and freshness checks on PostgreSQL (plan 4.1.1 §4, 4.1.1.3 W2).

import type { Store } from "../store";
import { StoreInputError } from "../types";
import { current, headOf, install, prepare } from "./maintain";
import type { ProjectionMark } from "./types";

type Write = (write: () => Promise<void> | void, label: string) => Promise<unknown>;

export class Backfill {
  enqueue?: Write;
  private readonly pending = new Map<string, Promise<void>>();

  constructor(protected readonly store: Store) {}

  schedule(user: string, chat: string): void {
    const write = this.enqueue;
    if (write) {
      queueMicrotask(() => {
        if (write === this.enqueue) {
          void this.backfillChat(user, chat, write).catch((e) => this.store.log?.("Projection deferred", { error: String(e) }));
        }
      });
    }
  }

  async mark(user: string, chat: string, node?: string | null, reality?: string | null): Promise<ProjectionMark | null> {
    const head = await headOf(this.store.db, user, chat);
    if (!head || (node !== undefined && (node ?? "~") !== head.node)) return null;
    return await current(this.store, user, chat, head, reality);
  }

  async isCurrent(user: string, chat: string, node?: string | null, reality?: string | null): Promise<boolean> {
    return (await this.mark(user, chat, node, reality)) !== null;
  }

  async ensureProjected(user: string, chat: string, node?: string | null, reality?: string | null): Promise<ProjectionMark> {
    const prior = await this.mark(user, chat, node, reality);
    if (prior) return prior;
    const head = await headOf(this.store.db, user, chat);
    if (!head || (node !== undefined && (node ?? "~") !== head.node)) {
      throw new StoreInputError("No such chat head");
    }
    return await this.store.withTx(async () => {
      const prepared = await this.store.forProjection(() => prepare(this.store, user, chat));
      await install(this.store, user, chat, prepared);
      const mark = await this.mark(user, chat, node, reality);
      if (!mark) throw new StoreInputError("No such reality");
      return mark;
    }, { lockKey: `rpe:user:${user}` });
  }

  async ensureReady(user: string, chat: string): Promise<boolean> {
    if (await this.isCurrent(user, chat)) return true;
    if (!(await headOf(this.store.db, user, chat))) return false;
    await this.backfillChat(user, chat);
    if (await this.isCurrent(user, chat)) return true;
    if (!(await headOf(this.store.db, user, chat))) return false;
    throw new StoreInputError("Head projection unavailable");
  }

  async settled(): Promise<void> {
    await Promise.allSettled(this.pending.values());
  }

  async backfillChat(user: string, chat: string, write?: Write): Promise<void> {
    const key = JSON.stringify([user, chat]);
    if (await this.isCurrent(user, chat)) return;
    const pending = this.pending.get(key);
    if (pending) return await pending;
    const task = this.fill(user, chat, write ?? this.enqueue);
    this.pending.set(key, task);
    try {
      await task;
    } finally {
      this.pending.delete(key);
    }
  }

  private async fill(user: string, chat: string, write?: Write): Promise<void> {
    const head = await headOf(this.store.db, user, chat);
    if (!head) return;
    const result = await this.store.forProjection(() => prepare(this.store, user, chat));
    const commit = async (): Promise<void> => {
      await this.store.withTx(async () => {
        if (!(await this.isCurrent(user, chat)) && !(await install(this.store, user, chat, result)) && (await headOf(this.store.db, user, chat))) {
          throw new StoreInputError("Chat changed during projection backfill");
        }
      }, { lockKey: `rpe:user:${user}` });
    };
    if (write) await write(commit, "index the chat head");
    else await commit();
  }

  async backfillUser(user: string, write?: Write, stopped = () => false): Promise<void> {
    let after = "";
    while (!stopped()) {
      const next = await this.store.db.get<{ id: string }>(
        'SELECT id FROM chat WHERE "user" = ? AND id > ? AND deleted IS NULL ORDER BY id LIMIT 1',
        [user, after],
      );
      if (!next) return;
      try {
        await this.backfillChat(user, next.id, write);
      } catch (error) {
        if (!write) throw error;
        this.store.log?.("Chat projection backfill failed", { error: String(error) });
      }
      after = next.id;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
}
