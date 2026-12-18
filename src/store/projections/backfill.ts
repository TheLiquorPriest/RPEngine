// 4.1.1 §4. A reader worker prepares rows in a single WAL snapshot. Only the
// writer installs them, after checking the source again inside its savepoint.
import { FoldAway, unasked, type StoreAway } from "../away";
import type { Store } from "../store";
import { StoreInputError } from "../types";
import { current, headOf, install, prepare } from "./maintain";

type Write = (write: () => void, label: string) => Promise<unknown>;

export class Backfill {
  enqueue?: Write;

  schedule(user: string, chat: string) {
    const write = this.enqueue;
    if (write) queueMicrotask(() => {
      if (write === this.enqueue) void this.backfillChat(user, chat, write).catch(e => this.store.log?.("Projection deferred", { error: String(e) }));
    });
  }

  private readonly pending = new Map<string, Promise<void>>();
  constructor(protected readonly store: Store, private readonly away: StoreAway | null) { }

  protected readOnly() {
    return this.store.thread === "worker" || this.store.db.query<{ query_only: number }, []>("PRAGMA query_only").get()?.query_only === 1;
  }

  mark(user: string, chat: string, node?: string | null, reality?: string | null) {
    const head = headOf(this.store.db, user, chat);
    if (!head || (node !== undefined && (node ?? "~") !== head.node)) return null;
    return current(this.store, user, chat, head, reality);
  }

  isCurrent(user: string, chat: string, node?: string | null, reality?: string | null) {
    return this.mark(user, chat, node, reality) !== null;
  }

  ensureProjected(user: string, chat: string, node?: string | null, reality?: string | null) {
    const prior = this.mark(user, chat, node, reality);
    if (prior) return prior;
    const head = headOf(this.store.db, user, chat);
    if (!head || (node !== undefined && (node ?? "~") !== head.node)) throw new StoreInputError("No such chat head");
    // Synchronous readers run inside Store.afar, awayAgain or a rollbackable
    // write. Resume that exact read once the committed generation is indexed.
    if (this.away) throw new FoldAway({ user, head: chat, node: head.node === "~" ? null : head.node, jobs: false, project: true }, null, this.store);
    if (this.readOnly()) throw new StoreInputError("Head projection unavailable on reader");
    return this.store.db.transaction(() => {
      install(this.store, user, chat, this.store.forProjection(() => prepare(this.store, user, chat)));
      const mark = this.mark(user, chat, node, reality);
      if (!mark) throw new StoreInputError("No such reality");
      return mark;
    })();
  }

  async ensureReady(user: string, chat: string): Promise<boolean> {
    if (this.isCurrent(user, chat)) return true;
    if (!headOf(this.store.db, user, chat)) return false;
    await this.backfillChat(user, chat);
    if (this.isCurrent(user, chat)) return true;
    if (!headOf(this.store.db, user, chat)) return false;
    throw new StoreInputError("Head projection unavailable");
  }

  async settled() {
    await Promise.allSettled(this.pending.values());
  }

  async backfillChat(user: string, chat: string, write?: Write): Promise<void> {
    const key = JSON.stringify([user, chat]);
    if (this.isCurrent(user, chat) || this.store.thread === "worker") return;
    // The application keeps query_only on between writes. The worker reads
    // now and the queue supplies the writable transaction for publication.
    if (!write && !this.enqueue && this.readOnly()) return;
    const pending = this.pending.get(key);
    if (pending) return pending;
    const task = unasked(() => this.fill(user, chat, write ?? this.enqueue));
    this.pending.set(key, task);
    try { await task; } finally { this.pending.delete(key); }
  }

  private async fill(user: string, chat: string, write?: Write) {
    const head = headOf(this.store.db, user, chat);
    if (!head) return;
    let result;
    if (this.away) {
      const done = await this.away.run(this.store.workerBrief(), { user, head: chat, node: head.node === "~" ? null : head.node, jobs: false, project: true });
      if (!done.rows || done.failures.length) throw new StoreInputError(done.refused?.kind === "input" ? done.refused.message : "Projection backfill failed");
      result = done.rows;
    } else result = await this.store.afar(() => this.store.forProjection(() => prepare(this.store, user, chat)));
    const commit = this.store.db.transaction(() => {
      if (!this.isCurrent(user, chat) && !install(this.store, user, chat, result) && headOf(this.store.db, user, chat)) {
        throw new StoreInputError("Chat changed during projection backfill");
      }
    });
    if (write) await write(commit, "index the chat head");
    else commit();
  }

  async backfillUser(user: string, write?: Write, stopped = () => false) {
    let after = "";
    while (!stopped()) {
      const next: { id: string } | null = this.store.db.query<{ id: string }, [string, string]>(
        "SELECT id FROM chat WHERE user=? AND id>? AND deleted IS NULL ORDER BY id LIMIT 1").get(user, after);
      if (!next) return;
      try {
        await this.backfillChat(user, next.id, write);
      } catch (error) {
        if (!write) throw error;
        this.store.log?.("Chat projection backfill failed", { error: String(error) });
      }
      after = next.id;
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
  }
}
