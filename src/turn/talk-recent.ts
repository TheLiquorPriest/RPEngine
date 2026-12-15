// Unconfigured Harness has no indexed history API. Keep only recent storage
// receipts and the lead's delivered text. This is a partial display, never
// evidence for a command, a tool result, Undo, or recovery.
import type { RunScope } from "rp-harness/contract";
import { type App, type CallAuth, RouteError } from "../app";
import type { TalkEntryShown } from "../shared/api";
import { authenticated } from "./authority/owner";
import type { TalkShown } from "./talk";

type Entry = Extract<TalkEntryShown, { kind: "user" | "agent" }>;
interface Recent {
  user: string;
  chat: string | null;
  opened: number;
  talk?: TalkShown;
  entries: Entry[];
  bytes: number;
}
type Page = { user: string; auth: CallAuth; signal: AbortSignal };
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

export class RecentTalks {
  readonly #threads = new Map<string, Recent>();
  readonly #rows: number;
  readonly #bytes: number;
  #used = 0;
  #count = 0;

  constructor(private readonly app: App) {
    this.#rows = app.config.live.boardReadRows;
    this.#bytes = app.config.live.boardReadBytes;
  }

  #remove(id: string) {
    const old = this.#threads.get(id);
    if (!old) return;
    this.#threads.delete(id);
    this.#used -= old.bytes;
    this.#count -= old.entries.length;
  }

  #keep(id: string, thread: Recent) {
    this.#remove(id);
    thread.bytes = size([id, thread.user, thread.talk, thread.entries]);
    if (thread.bytes > this.#bytes || thread.entries.length > this.#rows) return;
    while (this.#used + thread.bytes > this.#bytes || this.#count + thread.entries.length > this.#rows) {
      const first = this.#threads.keys().next();
      if (first.done) return;
      this.#remove(first.value);
    }
    this.#threads.set(id, thread);
    this.#used += thread.bytes;
    this.#count += thread.entries.length;
  }

  // Capture the exact owner before queuing its display. Eviction or deletion
  // never causes another session to inherit the remainder of a reply.
  delivery(scope: RunScope, agent: string, message: string, now: () => number) {
    const { user, session } = scope;
    const chat = scope.chat ?? null;
    let current: Recent | undefined;
    let text = "";
    let bytes = 0;
    const live = () => current && this.#threads.get(session) === current ? current : undefined;
    return {
      stored: () => {
        const row = this.app.db.query<{ opened: number }, [string, string, string | null]>(
          "SELECT opened FROM talk WHERE user=? AND id=? AND chat IS ?").get(user, session, chat);
        if (!row || Buffer.byteLength(message) > this.#bytes) return this.#remove(session);
        const old = this.#threads.get(session);
        current = old && old.user === user && old.chat === chat && old.opened === row.opened
          ? old : { user, chat, opened: row.opened, entries: [], bytes: 0 };
        this.#remove(session);
        current.entries.push({ kind: "user", id: crypto.randomUUID(), at: now(), text: message });
        this.#keep(session, current);
      },
      head: (talk: TalkShown) => {
        const thread = live();
        if (!thread || talk.id !== session || talk.chat !== chat) return;
        thread.talk = talk;
        this.#keep(session, thread);
      },
      content: (delta: string) => {
        if (!live()) return;
        bytes += Buffer.byteLength(delta);
        if (bytes > this.#bytes) {
          text = "";
          this.#remove(session);
        } else text += delta;
      },
      end: (failed: boolean) => {
        const thread = live();
        if (!thread) return;
        this.#remove(session);
        if (thread.talk) thread.talk = { ...thread.talk, run: null, last: now() };
        if (text) thread.entries.push({ kind: "agent", id: crypto.randomUUID(), at: now(),
          agent: { id: agent, definition: agent }, text, ...(failed && { error: true }) });
        else if (failed) {
          for (let i = thread.entries.length - 1; i >= 0; i--) {
            const entry = thread.entries[i];
            if (entry?.kind !== "user") break;
            entry.unanswered = true;
          }
        }
        text = "";
        bytes = 0;
        this.#keep(session, thread);
      },
    };
  }

  check(call: Page, chat: string | null) {
    call.signal.throwIfAborted();
    if (call.user !== call.auth.user || !authenticated(this.app, call.auth) ||
        chat !== null && !this.app.db.query("SELECT 1 FROM chat WHERE user=? AND id=? AND deleted IS NULL").get(call.user, chat))
      throw new RouteError(404, "forbidden");
  }

  closed(user: string, talk: TalkShown) {
    const row = this.#threads.get(talk.id);
    if (row && row.user === user && row.chat === talk.chat) {
      row.talk = talk;
      this.#keep(talk.id, row);
    }
  }

  // There is no legacy per-chat index. Prove that the bounded projection
  // covers this owner's catalog before exposing it as a complete page.
  list(call: Page, chat: string | null, limit: number, after?: string) {
    this.check(call, chat);
    const known = [...this.#threads].filter(([, row]) => row.user === call.user);
    const count = this.app.db.query<{ n: number }, [string, number]>(
      "SELECT count(*) AS n FROM (SELECT 1 FROM talk WHERE user=? LIMIT ?)").get(call.user, known.length + 1);
    if (count?.n !== known.length) throw new RouteError(503, "unavailable");
    const heads: TalkShown[] = [];
    for (const [id, row] of known) {
      if (!row.talk || !this.#owned(id, row)) throw new RouteError(503, "unavailable");
      if (row.chat === chat) heads.push(row.talk);
    }
    heads.sort((a, b) => b.opened - a.opened || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const start = after === undefined ? 0 : heads.findIndex(head => head.id === after) + 1;
    if (after !== undefined && start === 0) throw new RouteError(409, "stale");
    const items = heads.slice(start, start + Math.min(limit, this.#rows));
    const result = { items, next: start + items.length < heads.length ? items.at(-1)!.id : null };
    if (size(result) > this.#bytes) throw new RouteError(503, "overloaded");
    return result;
  }

  #owned(id: string, row: Recent) {
    return this.app.db.query("SELECT 1 FROM talk WHERE user=? AND id=? AND chat IS ? AND opened=?")
      .get(row.user, id, row.chat, row.opened);
  }

  detail(call: Page, scope: RunScope, limit: number, before?: string) {
    this.check(call, scope.chat ?? null);
    const row = this.#threads.get(scope.session);
    if (!row?.talk || row.user !== call.user || row.chat !== (scope.chat ?? null) || !this.#owned(scope.session, row))
      throw new RouteError(503, "unavailable");
    const end = before === undefined ? row.entries.length : row.entries.findIndex(e => e.id === before);
    if (end < 0) throw new RouteError(409, "stale");
    const start = Math.max(0, end - Math.min(limit, this.#rows));
    const result = { talk: row.talk, entries: row.entries.slice(start, end),
      before: start ? row.entries[start]!.id : null, unavailable: "unknown" };
    if (size(result) > this.#bytes) throw new RouteError(503, "overloaded");
    return result;
  }
}
