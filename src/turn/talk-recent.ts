// Unconfigured Harness has no indexed history API. Keep only recent storage
// receipts and the lead's delivered text. This is a partial display, never
// evidence for a command, a tool result, Undo, or recovery.
import { createHmac, randomBytes } from "node:crypto";
import { earlierReader } from "./earlier";
import type { DurablePort, RunScope } from "rp-harness/contract";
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
  latest?: string;
  entries: Entry[];
  bytes: number;
}
type Page = { user: string; auth: CallAuth; signal: AbortSignal };
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

type Opening = { id: string; opened: number };
type Earlier = Opening & { kind: "earlier"; chat: string | null; selection: string | null };

const catalog = "SELECT id,opened FROM talk INDEXED BY talk_by_opening WHERE user=? AND chat IS ?";
const order = " ORDER BY opened DESC,id LIMIT ?";
export const talkPages = {
  first: catalog + order,
  ties: catalog + " AND opened=? AND id>?" + order,
  older: catalog + " AND opened<?" + order,
};

export class RecentTalks {
  readonly #key = randomBytes(32);
  readonly #threads = new Map<string, Recent>();
  readonly #rows: number;
  readonly #bytes: number;
  #used = 0;
  #count = 0;

  constructor(private readonly app: App, private readonly durable: DurablePort) {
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
        if (talk.run) thread.latest = talk.run;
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

  latest(call: Page, scope: RunScope, run?: string) {
    this.check(call, scope.chat ?? null);
    const row = this.#threads.get(scope.session);
    if (row && row.user === call.user && row.chat === (scope.chat ?? null) && this.#owned(scope.session, row)) {
      if (run) {
        row.latest = run;
        if (row.talk) row.talk.run = run;
      }
      return row.latest;
    }
  }

  closed(user: string, talk: TalkShown, stopped = false) {
    const row = this.#threads.get(talk.id);
    if (row && row.user === user && row.chat === talk.chat) {
      row.talk = talk;
      if (stopped) {
        for (let i = row.entries.length - 1; i >= 0; i--) {
          const entry = row.entries[i];
          if (entry.kind !== "user") break;
          entry.unanswered = true;
        }
      }
      this.#keep(talk.id, row);
    }
  }

  #seal(purpose: string, user: string, chat: string | null, row: Opening, credential?: string) {
    return createHmac("sha256", this.#key).update(JSON.stringify([purpose, user, chat, row.id, row.opened, credential])).digest("base64url");
  }

  list(call: Page, chat: string | null, limit: number, after?: string) {
    this.check(call, chat);
    const { user } = call;
    const { db } = this.app;
    for (const [id, row] of this.#threads) {
      if (row.user === user && row.chat === chat && !this.#owned(id, row)) throw new RouteError(503, "unavailable");
    }
    const count = Math.min(limit, this.#rows) + 1;
    type Scope = [string, string | null];
    let rows: Opening[];
    if (after === undefined) {
      rows = db.query<Opening, [...Scope, number]>(talkPages.first).all(user, chat, count);
    } else {
      const id = after.slice(after.indexOf("/") + 1);
      const anchor = db.query<Opening, [string, string, string | null]>(
        "SELECT id,opened FROM talk WHERE user=? AND id=? AND chat IS ?").get(user, id, chat);
      if (!anchor || after !== this.#seal("cursor", user, chat, anchor) + "/" + id) throw new RouteError(409, "stale");
      // Two seeks keep even a large equal-clock opening group off the skipped prefix.
      rows = db.query<Opening, [...Scope, number, string, number]>(talkPages.ties).all(user, chat, anchor.opened, id, count);
      if (rows.length < count) rows.push(...db.query<Opening, [...Scope, number, number]>(talkPages.older)
        .all(user, chat, anchor.opened, count - rows.length));
    }
    const fresh = earlierReader(this.app)?.fresh(call.auth);
    const items: (TalkShown | Earlier)[] = [];
    let next: string | null = null;
    let bytes = 0;
    for (const row of rows.slice(0, count - 1)) {
      if (!row.id || !Number.isSafeInteger(row.opened)) throw new RouteError(503, "unavailable");
      const resident = this.#threads.get(row.id);
      if (resident && (!resident.talk || resident.user !== user || resident.chat !== chat || resident.opened !== row.opened))
        throw new RouteError(503, "unavailable");
      const item: TalkShown | Earlier = resident?.talk ?? {
        kind: "earlier", id: row.id, chat, opened: row.opened,
        selection: fresh ? this.#seal("view", user, chat, row, call.auth.credential?.hash) : null,
      };
      const cursor = items.length + 1 < rows.length ? this.#seal("cursor", user, chat, row) + "/" + row.id : null;
      bytes += size(item) + (items.length ? 1 : 0);
      if (bytes + size({ items: [], next: cursor }) > this.#bytes) {
        if (!items.length) throw new RouteError(503, "overloaded");
        break;
      }
      items.push(item);
      next = cursor;
    }
    return { items, next };
  }

  async inspect(call: Page, id: string, chat: string | null, selection: string) {
    this.check(call, chat);
    const row = this.app.db.query<Opening, [string, string, string | null]>(
      "SELECT id,opened FROM talk WHERE user=? AND id=? AND chat IS ?").get(call.user, id, chat);
    const reader = earlierReader(this.app);
    if (!row || !reader || selection !== this.#seal("view", call.user, chat, row, call.auth.credential?.hash))
      return { kind: "unavailable" as const };
    const cold = () => !this.#threads.has(id) && !!this.#owned(id, { ...row, user: call.user, chat });
    return reader.inspect(call, id, chat, cold, this.durable);
  }

  #owned(id: string, row: Pick<Recent, "user" | "chat" | "opened">) {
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
      before: start ? row.entries[start]!.id : null, source: "recent" as const, unavailable: "unknown" };
    if (size(result) > this.#bytes) throw new RouteError(503, "overloaded");
    return result;
  }
}
