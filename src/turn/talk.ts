// The Assistant's threads (DESIGN-agents item 3): the user talks with his own agent outside the story, in threads that persist, of a
// chat or of no chat. RPH keeps each thread (`harness.talk`, `harness.talks`: its conversation, its record, its run); RPE mints its
// id (`TALK_SESSION`, so the turn lane offers it the Assistant's families), keeps which chat each id is of, tells the page what the
// agent writes as it writes it, tells the agent by the view `talk:gate` whether it runs in a thread or a job, and keeps the ids of the store's
// changes each tool call in it made, so the thread's Undo undoes those and nothing else.
//
// The agent talked with is the user's `assistant.agent` at the thread's levels. A message's sink publishes to the live socket of the
// thread's chat (of a thread of no chat, `LIVE_JOBS`, where its run's trace goes too): the agent's progress, thinking and words as
// they come, and its end. A talk's writes land as the owner's own changes, no turn being named (`store.writeTarget`). A job he
// starts himself reaches the same families (`own-jobs.ts`), and what its tools change is kept by its session here as a thread's is,
// for its page. Words a model reads are in `.prompts/talk-gate.md` alone; code adds none.

import type { Database } from "bun:sqlite";
import type { AgentRef, FilesPort, Harness, JsonObject, JsonValue, Log, ReplyError, ReplySink, RunScope, TalkView, ToolResult, Usage } from "rp-harness/contract";
import { DeskEffects, deskTool, type DeskSource } from "./desk-effects";
import { changeUnits, type ChangeLimits, type ChangeUnit } from "../store/change-units";
import type { TalkAsk } from "../shared/api";
import { harnessSettings } from "../app/setting-list";
import { type CallAuth, RouteError, shape } from "../app";
import { AsyncLocalStorage } from "node:async_hooks";
import type { RecentTalks } from "./talk-recent";
import type { CorrectionSelection, LaneAuthority, TalkRead } from "./authority";
import { portTexts, readConfig, type ConfigRead } from "../app/config-read";
import { LIVE_JOBS, type LiveHub, liveKind } from "../app/live";
import { TALK_SESSION } from "../assistant";
import { ASSISTANT_AGENT, CHANGE_SETTINGS } from "../assistant/settings";
import { Lines } from "../iface";
import type { Report, Store } from "../store";
import type { Writes } from "./kv";
import { guidanceTexts } from "./texts";

const T = shape.text();
const talkSettings = harnessSettings().filter((s) => s.key === "talk.page" || s.key === "talk.entriesPage");
const threadPage = talkSettings.find((s) => s.key === "talk.page")!;
const entriesPage = talkSettings.find((s) => s.key === "talk.entriesPage")!;
const defaultLimits = { members: CHANGE_SETTINGS.members.default, bytes: CHANGE_SETTINGS.bytes.default };

/** The view that tells an agent whether it runs in a thread or in a job of his (its name kept: his own copies of the guidance name it). */
export const TALK_GATE = "talk:gate";

/** The part `talk:gate`, and a chat's view asked for in a run of no chat, are worded by. */
export const TALK_GATE_PART = "talk-gate";

/** What a thread's agent writes, as the page is told it while it writes: a progress line, a piece of its thinking or of its words, its end, or its failure. */
export const TALK_KIND = liveKind("talk", {
  data: shape.object({
    talk: T,
    say: shape.oneOf("progress", "thinking", "content", "finish", "error"),
    text: shape.optional(T),
    agent: shape.optional(T),
    error: shape.optional(shape.json()),
  }),
  does: "What the agent of one of his Assistant's threads writes, as it writes it: a progress line, a piece of its thinking (with whose it is) or of its words, the end of its answer, or how it failed. The thread's run's trace comes beside it.",
});

/** The names of a chat's own views (the world, the story, the cast, a turn's, the lore index's, the ruleset): in a thread of no chat each is answered by the part's line that says there is no chat. */
const CHAT_VIEWS = /^(world|story|cast|turn|index|ruleset)(:|$)/;

export interface TalksDeps {
  recent?: RecentTalks;
  authority(): LaneAuthority | undefined;
  db: Database;
  writes: Writes;
  store: Store;
  files: FilesPort;
  live: LiveHub;
  log: Log;
  now(): number;
  /** The harness, once made: a thread is sent to only after it is. */
  harness(): Harness;
  /**
   * Takes a chat on with its folders (`chatTaker`), as whatever names a chat first does: a thread's database lives in its chat's
   * folder, which must stand before the thread's first message opens it. A chat Lumiverse does not have is refused in words.
   */
  place(user: string, chat: string): Promise<unknown>;
}

/** A thread as a page is given it: its id, its chat (null: of no chat), its agent, when it opened and was last at work, open or closed, its run while one goes on, its first line. */
export interface TalkShown {
  id: string;
  chat: string | null;
  agent: string;
  opened: number;
  last: number;
  state: "open" | "closed";
  run: string | null;
  first: string;
}

interface PostingPage {
  auth: CallAuth;
  signal: AbortSignal;
  correction?: CorrectionSelection;
  checkSelection?(): Promise<boolean>;
  view?(id: string): Promise<TalkShown>;
}

/** A thread's view as the page is given it. */
export function talkShown(view: TalkView): TalkShown {
  return { id: view.session, chat: view.chat ?? null, agent: view.agent, opened: view.opened, last: view.last, state: view.state, run: view.run ?? null, first: view.first };
}


/** A provider call id never identifies a durable invocation on its own. */
export interface DisplayedCall {
  id: string;
  call: string;
  tool: string;
  invocation?: string;
}

const linkBytes = `octet_length(user) + octet_length(talk) + octet_length(tool) + octet_length(call)
  + coalesce(octet_length(invocation), 0) + coalesce(octet_length(target), 0)`;

interface ChangeLink {
  change: number;
  tool: string;
  call: string;
  invocation: string | null;
  target: string | null;
  at: number;
}

export interface CallPage {
  ids: number[];
  changeNext?: number;
  changeState?: "uncertain" | "malformed" | "oversize" | "pending";
}

interface Opening {
  rowid: number | bigint;
  opened: number;
  stored: boolean;
}

export class Talks {
  readonly #d: TalksDeps;
  readonly desk: DeskEffects;
  readonly #opening = new WeakMap<AbortSignal, Opening>();
  /** Per thread, only until the last message is stored, not until its answer comes. */
  // A selection is private to this send. It must never enter the prompt,
  // the durable message or a different run on the same Assistant thread.
  readonly #selected = new AsyncLocalStorage<{ page: PostingPage; scope: RunScope; used: boolean }>();

  selected(scope: RunScope) {
    const grant = this.#selected.getStore();
    if (!grant || grant.used || grant.scope.user !== scope.user || grant.scope.chat !== scope.chat
      || grant.scope.session !== scope.session || scope.turn !== undefined) return;
    grant.used = true;
    return grant.page;
  }

  readonly #sending = new Map<string, Promise<unknown>>();

  constructor(deps: TalksDeps) {
    this.#d = deps;
    this.desk = new DeskEffects(deps.store, {
      current: scope => this.#authority(scope),
      keep: (db, origin, chat, ids, signal) => this.#keep(db, origin.scope, origin.tool, origin.call, origin.admission.invocation, ids, undefined, signal, chat),
      unit: (user, id, limits, effects) => this.#units({ user }, [id], limits, effects).units.get(id),
      limits: scope => this.limits(scope),
    });
    deps.store.ownerUnit = (user, id, limits = defaultLimits) => {
      const { rows, units } = this.#units({ user }, [id], limits);
      // The synchronous legacy writer cannot settle a journaled group.
      return rows.get(id)?.tap?.startsWith("desk:") ? undefined : units.get(id);
    };
  }

  get recent() {
    return this.#d.authority() ? undefined : this.#d.recent;
  }

  /** The thread of that id of the user's, as RPH keeps it; null where he has none. */
  scopeOf(user: string, id: string): RunScope | null {
    const row = this.#d.db.query<{ chat: string | null }, [string, string]>("SELECT chat FROM talk WHERE user = ? AND id = ?").get(user, id);
    if (row === null) return null;
    return row.chat === null ? { user, session: id } : { user, chat: row.chat, session: id };
  }

  /** Only the local owner's interrupted run index supplies candidates. Stock
   * verifies each placement and claims it on the original seat. */
  async recover(user: string, limits: { boardReadRows: number; boardReadBytes: number },
    active: () => boolean, track: (work: Promise<void>) => void) {
    const { db, harness, authority, store } = this.#d;
    const talks = harness().talks;
    if (authority() || !talks?.recover || !user) return;
    const next = db.query<{ key: string; value: string | null }, [number, string, string]>(
      "SELECT key, CASE WHEN octet_length(value)<=? THEN value END AS value FROM kv " +
      "WHERE user=? AND key>? AND key<'durable/runs0' ORDER BY key LIMIT 1");
    let after = "durable/runs/";
    while (active()) {
      const row = next.get(limits.boardReadBytes, user, after);
      if (!row) return;
      after = row.key;
      let entries: unknown;
      try { entries = row.value && JSON.parse(row.value); } catch { entries = undefined; }
      // A duplicate entry in the same retained run index is one recovery
      // candidate. Stock checks its Pi placement and counts the attempt once.
      const seen = new Set<string>();
      if (Array.isArray(entries) && entries.length <= limits.boardReadRows) for (const entry of entries) {
        if (entry?.what !== "talk" || entry.scope?.user !== user || entry.scope.turn !== undefined ||
            typeof entry.scope.session !== "string" || typeof entry.run !== "string" ||
            typeof entry.agent?.definition !== "string" || entry.wait && entry.wait.on !== "taken-up") continue;
        const scope = this.scopeOf(user, entry.scope.session);
        if (!scope || scope.chat !== entry.scope.chat) continue;
        const current = () => {
          if (!active() || authority() || harness().talks !== talks) return false;
          const selected = this.scopeOf(user, scope.session);
          return !!selected && selected.chat === scope.chat &&
            (scope.chat === undefined || store.user(user).chat(scope.chat)?.deleted === null);
        };
        const key = JSON.stringify([scope.session, entry.run, entry.agent.definition]);
        if (!entry.run || !current() || seen.has(key)) continue;
        seen.add(key);
        track(this.agent(scope).then(agent => {
          if (agent === entry.agent.definition && current()) return talks.recover!(scope, entry.run, agent, this.#sink(scope), current);
        }));
      }
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  }

  // The lane checks its grant again before delivering the stored callback.
  // Observe the original storage boundary even if that delivery is lost.
  observeStorage(post: NonNullable<Harness["talk"]>): NonNullable<Harness["talk"]> {
    return (scope, agent, message, sink, signal, options) => {
      const opening = signal && this.#opening.get(signal);
      if (!opening) return post(scope, agent, message, sink, signal, options);
      return post(scope, agent, message, sink, signal, { ...options, stored() {
        opening.stored = true;
        options?.stored?.();
      } });
    };
  }

  /** A new thread of the chat (null: of no chat), opened by its first message; answered once RPH has the thread. */
  async open(user: string, chat: string | null, message: string, page?: PostingPage): Promise<TalkShown> {
    page?.signal.throwIfAborted();
    if (page?.correction !== undefined) throw new RouteError(404, "correction_unavailable");
    const authority = this.#d.authority();
    if (authority && page?.auth.user !== user) throw new RouteError(404, "forbidden");
    if (authority?.openThread && page) {
      // Creator publication already owns the row and its physical pins.
      // Losing a page response must never delete this signed membership.
      const made = await authority.openThread(page.auth, chat, page.signal);
      page.signal.throwIfAborted();
      const scope = this.scopeOf(user, made.session);
      if (!scope || (scope.chat ?? null) !== chat || this.#d.authority() !== authority)
        throw new RouteError(404, "forbidden");
      return this.#queue(scope, message, page);
    }
    if (chat !== null) await this.#d.place(user, chat);
    const id = `${TALK_SESSION}${crypto.randomUUID()}`;
    const opened = this.#d.now();
    const rowid = await this.#d.writes.run((db) => {
      page?.signal.throwIfAborted();
      return db.run("INSERT INTO talk (user, id, chat, opened) VALUES (?, ?, ?, ?)", [user, id, chat, opened]).lastInsertRowid;
    }, "opening a thread of the Assistant");
    const scope: RunScope = chat === null ? { user, session: id } : { user, chat, session: id };
    return this.#queue(scope, message, page, { rowid, opened, stored: false });
  }

  /**
   * A message to the thread: RPH runs it, or, where the agent is at work, gives it to that work as
   * `talk.whileBusy` says. Order the messages before looking up the agent, even when two are the same.
   */
  send(scope: RunScope, message: string, page?: PostingPage): Promise<TalkShown> {
    return this.#queue(scope, message, page);
  }

  #queue(scope: RunScope, message: string, page?: PostingPage, opening?: Opening) {
    const key = JSON.stringify([scope.user, scope.session]);
    const sent = (this.#sending.get(key) ?? Promise.resolve()).then(async () => {
      if (!opening) {
        if (page) {
          const own = this.scopeOf(scope.user, scope.session);
          if (!own || own.chat !== scope.chat) throw new RouteError(404, "removed");
        }
        return this.#send(scope, message, page);
      }
      try {
        return await this.#send(scope, message, page, opening);
      } catch (error) {
        if (!opening.stored) await this.#d.writes.run(db => {
          db.run("DELETE FROM talk WHERE rowid=? AND user=? AND id=? AND chat IS ? AND opened=?",
            [opening.rowid, scope.user, scope.session, scope.chat ?? null, opening.opened]);
        });
        throw error;
      }
    });
    const settled = sent.catch(() => undefined);
    this.#sending.set(key, settled);
    void settled.then(() => {
      if (this.#sending.get(key) === settled) this.#sending.delete(key);
    });
    return sent;
  }

  /** The thread record predates storage of the message. Only RPH's receipt for this send lets the page proceed. */
  async #send(scope: RunScope, message: string, page?: PostingPage, opening?: Opening): Promise<TalkShown> {
    page?.signal.throwIfAborted();
    const { harness, log } = this.#d;
    const { talk, talks } = harness();
    if (talk === undefined || talks === undefined) throw new Error("RPH gives no talks: the Assistant needs RPH's build 3.");
    const authority = this.#d.authority();
    let read: TalkRead | undefined;
    if (page?.correction !== undefined) {
      if (!scope.chat || authority && !authority.correction || !authority && (page.auth.user !== scope.user || page.correction.continuation)) throw new RouteError(404, "correction_unavailable");
      read = { kind: "correction", chat: scope.chat, selection: page.correction };
    }
    const receipt = Promise.withResolvers<void>();
    let stored = false;
    const accept = () => {
      stored = true;
      if (opening) opening.stored = true;
      receipt.resolve();
    };
    let delivery: ReturnType<RecentTalks["delivery"]> | undefined;
    let going: Promise<void>;
    if (authority) {
      const current = this.scopeOf(scope.user, scope.session);
      if (!page?.view || page.auth.user !== scope.user || !current || current.chat !== scope.chat) throw new RouteError(404, "forbidden");
      // Cancellation applies to admission. After storage only the owner can
      // interrupt the run. The page socket no longer owns the producer signal.
      const admission = new AbortController();
      if (opening) this.#opening.set(admission.signal, opening);
      const abort = () => admission.abort(page.signal.reason);
      page.signal.addEventListener("abort", abort, { once: true });
      const detach = () => {
        this.#opening.delete(admission.signal);
        page.signal.removeEventListener("abort", abort);
      };
      // The paired trace and stream already publish with a delivery grant.
      const sink: ReplySink = {
        progress() {}, content() {}, finish() {},
        error(error) {
          if (error.code === "failed" || error.code === "provider")
            log.error("A message to one of the Assistant's threads failed in RPH.", { talk: scope.session, error: error.code });
        },
      };
      going = authority.post(page.auth, scope.session, message, sink, admission.signal, () => {
        detach();
        accept();
      }, read).finally(detach);
    } else {
      // Prepare an existing conversation inside its send queue, before
      // admitting another message. A new opening has no history to read.
      if (!opening && page?.view) await page.view(scope.session);
      const agent = await this.agent(scope, await this.#config(scope));
      page?.signal.throwIfAborted();
      delivery = this.recent?.delivery(scope, agent, message, this.#d.now);
      const post = () => talk(scope, agent, message, this.#sink(scope, delivery), undefined, {
        stored: () => {
          accept();
          delivery?.stored();
        },
      });
      if (page?.correction) {
        if (!await page.checkSelection?.()) throw new RouteError(404, "correction_unavailable");
        page.signal.throwIfAborted();
        if (harness().live.running(scope.user).some(v => v.scope.session === scope.session)) throw new RouteError(409, "busy");
        const grant = { page, scope, used: false };
        going = this.#selected.run(grant, post).finally(() => { grant.used = true; });
      } else going = post();
    }
    void going.then(
      () => {
        if (!stored) receipt.reject(new Error(`RPH ended the talk without storing the message for ${scope.session}.`));
      },
      (error: unknown) => {
        if (!stored) receipt.reject(error);
        else log.error("A message to one of the Assistant's threads failed in RPH.", { talk: scope.session, error: error instanceof Error ? error.message : String(error) });
      },
    );
    await receipt.promise;
    if (authority && page?.view) return page.view(scope.session);
    // The unconfigured host still uses the original single-key write receipt.
    const view = await talks.get(scope);
    if (view === undefined) throw new Error(`RPH kept no thread ${scope.session} for the message it was given.`);
    const shown = talkShown(view);
    delivery?.head(shown);
    return shown;
  }

  /** The definition the thread's agent is (`assistant.agent`), as the thread's levels set it. */
  async agent(scope: RunScope, config?: ConfigRead): Promise<string> {
    return String((config ?? await this.#config(scope)).value(ASSISTANT_AGENT));
  }

  async #config(scope: RunScope) {
    const at = scope.chat === undefined ? { user: scope.user } : scope;
    return readConfig(await portTexts(this.#d.files, at), this.#d.log, [ASSISTANT_AGENT, ...talkSettings, ...Object.values(CHANGE_SETTINGS)]);
  }

  async threadLimit(scope: RunScope) {
    return Number((await this.#config(scope)).value(threadPage));
  }

  /** One exact waiting question. Do not decode unrelated approvals or their arguments. */
  waiting(scope: RunScope, ask: TalkAsk, bytes: number): boolean {
    if (!ask.question) return false;
    const row = this.#d.db.query<{ agent: string | null }, (string | number)[]>(`SELECT
      CASE WHEN octet_length(agent) <= ? THEN agent END AS agent FROM approval
      WHERE user = ? AND id = ? AND chat = ? AND turn IS NULL AND job IS NULL
        AND state = 'waiting' AND call = ? AND tool = ? AND lane = ?`)
      .get(bytes, scope.user, ask.question, scope.chat ?? "", ask.callId, ask.tool, ask.lane);
    if (!row?.agent) return false;
    try { return JSON.parse(row.agent)?.id === ask.agent; } catch { return false; }
  }

  async limits(scope: RunScope) {
    const config = await this.#config(scope);
    return { ...config.numbers(CHANGE_SETTINGS), entries: Number(config.value(entriesPage)) };
  }

  /** What the agent writes, told to the page on the live socket as it comes. */
  #sink(scope: RunScope, delivery?: ReturnType<RecentTalks["delivery"]>): ReplySink {
    const to = scope.chat ?? LIVE_JOBS;
    const tell = (data: { say: "progress" | "thinking" | "content" | "finish" | "error"; text?: string; agent?: string; error?: JsonValue }): void => void TALK_KIND.publish(this.#d.live, to, { talk: scope.session, ...data });
    return {
      progress: (line: string) => tell({ say: "progress", text: line }),
      thinking: (piece: { agent: AgentRef; text: string }) => tell({ say: "thinking", text: piece.text, agent: piece.agent.id }),
      content: (delta: string) => { delivery?.content(delta); tell({ say: "content", text: delta }); },
      finish: (_usage: Usage) => { delivery?.end(false); tell({ say: "finish" }); },
      error: (e: ReplyError) => { delivery?.end(true); tell({ say: "error", error: e as unknown as JsonValue }); },
    };
  }

  /**
   * A view given by name (the turn lane's views hook): `talk:gate` to any run that is given it, in a thread's words or in a job's, so the
   * agent can tell which kind of run it is in; and to a run of no chat, a thread's or a job's, a chat's own view, said to have no chat.
   * Null for any other name.
   */
  async view(scope: RunScope, ref: string): Promise<string | null> {
    const gate = ref === TALK_GATE;
    if (!gate && !(scope.chat === undefined && CHAT_VIEWS.test(ref))) return null;
    const text = await guidanceTexts(this.#d.files, scope.chat === undefined ? { user: scope.user } : scope, this.#d.log).read("prompts", TALK_GATE_PART);
    const lines = text === undefined ? Lines.none() : Lines.parse(text, `.prompts/${TALK_GATE_PART}.md`);
    if (!gate) return lines.line("no_chat", { view: ref }) ?? null;
    return lines.line(scope.session.startsWith(TALK_SESSION) ? "thread" : "job") ?? null;
  }

  /** Check the persisted owner inside the write, including a job which has
   * already outlived the in-memory claim made while it was starting. */
  #authority(scope: RunScope): { job: string | null } | null {
    const db = this.#d.db;
    if (scope.turn !== undefined || (scope.chat !== undefined &&
        !db.query("SELECT 1 FROM chat WHERE user = ? AND id = ? AND deleted IS NULL").get(scope.user, scope.chat))) return null;
    const thread = this.scopeOf(scope.user, scope.session);
    const owned = db.query<{ job: string; live: number }, [string, string, string]>(`SELECT o.job,
      j.chat = ?3 AND j.turn IS NULL AND j.ended IS NULL AND j.state IN ('running', 'asking') AND j.value IS NOT NULL AS live
      FROM own_job o LEFT JOIN job j ON j.user = o.user AND j.id = o.job WHERE o.user = ?1 AND o.session = ?2`
    ).get(scope.user, scope.session, scope.chat ?? "");
    if (thread) return !owned && thread.chat === scope.chat ? { job: null } : null;
    return owned?.live ? { job: owned.job } : null;
  }

  /** The writer calls this in its existing transaction. A change cannot silently
   * move to a new call on a duplicate id. Keep the target of an explicitly named
   * chat even for a thread of no chat. The receipt callback must be synchronous. */
  keepChanges(db: Database, scope: RunScope, tool: string, call: string, invocation: string, ids: readonly number[], receipt?: (db: Database) => undefined, signal?: AbortSignal): void {
    if (deskTool(tool)) throw new Error("talk_change.scope");
    this.#keep(db, scope, tool, call, invocation, ids, receipt, signal, scope.chat);
  }

  #keep(db: Database, scope: RunScope, tool: string, call: string, invocation: string, ids: readonly number[], receipt: ((db: Database) => undefined) | undefined, signal: AbortSignal | undefined, destination: string | undefined): void {
    signal?.throwIfAborted();
    if (!db.inTransaction || db !== this.#d.db || !invocation || !tool || !call) throw new Error("talk_change");
    const authority = this.#authority(scope);
    if (!authority) throw new Error("talk_change.scope");
    const at = this.#d.now();
    for (const id of new Set(ids)) {
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error("talk_change.id");
      const target = db.query<{ chat: string }, [string, number, string | null]>(`SELECT h.id AS chat FROM change c
        LEFT JOIN turn t ON t.user = c.user AND t.id = c.turn
        JOIN chat h ON h.user = c.user AND h.id = coalesce(c.chat, t.chat) AND h.deleted IS NULL
        WHERE c.user = ? AND c.id = ? AND (c.chat IS NULL) = (c.turn <> '') AND (c.job IS NULL OR c.job = ?)`).get(scope.user, id, authority.job);
      if (!target?.chat || (destination !== undefined && target.chat !== destination)) throw new Error("talk_change.target");
      if (db.query(`SELECT 1 FROM talk_change WHERE user = ? AND talk = ? AND change = ?
        AND tool = ? AND call = ? AND invocation = ? AND target = ?`).get(scope.user, scope.session, id, tool, call, invocation, target.chat)) continue;
      if (db.query("SELECT 1 FROM talk_change WHERE user = ? AND change = ? LIMIT 1").get(scope.user, id)) throw new Error("talk_change.origin");
      db.run("INSERT INTO talk_change (user, talk, change, tool, call, at, invocation, target) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [scope.user, scope.session, id, tool, call, at, invocation, target.chat]);
    }
    signal?.throwIfAborted();
    const result: unknown = receipt?.(db);
    if (result instanceof Promise) {
      void result.catch(() => undefined);
      throw new Error("talk_change.receipt");
    }
    signal?.throwIfAborted();
  }

  #link(scope: RunScope, change: number, bytes: number) {
    return this.#d.db.query<ChangeLink & { bytes: number }, [string, string, number, number]>(
      `SELECT change, tool, call, invocation, target, at, ${linkBytes} AS bytes
       FROM talk_change WHERE user = ? AND talk = ? AND change = ? AND ${linkBytes} <= ?`
    ).get(scope.user, scope.session, change, bytes);
  }

  /** Links are writer evidence. An answer alone can never create one. */
  async made(scope: RunScope, tool: string, call: string, run: (keep: (db: Database, ids: readonly number[]) => void) => Promise<ToolResult>, invocation: string = crypto.randomUUID(), signal?: AbortSignal): Promise<ToolResult> {
    signal?.throwIfAborted();
    let linked: number[] = [];
    const keep = (db: Database, ids: readonly number[]): void => {
      this.keepChanges(db, scope, tool, call, invocation, ids, undefined, signal);
      linked = [...ids];
    };
    const result = await run(keep);
    if (!linked.length) return result;
    const ids = linked;
    // An engine write's answer (whole, or its own receipt of where the whole is kept) gains the receipt the Assistant's tools give.
    const details = typeof result.details === "object" && result.details !== null && !Array.isArray(result.details) ? result.details : {};
    const kept = typeof details.receipt === "object" && details.receipt !== null && !Array.isArray(details.receipt) ? details.receipt : {};
    if (Array.isArray(kept.changes)) return result;
    const receipt: JsonObject = { changed: [], changes: ids };
    const parts = Array.isArray(details.parts) ? [...details.parts, "data"] : undefined;
    return { ...result, content: [...result.content, { type: "text", text: JSON.stringify({ receipt }) }], details: { ...details, receipt: { ...kept, ...receipt }, ...(parts !== undefined ? { parts } : {}) } };
  }

  /** The changes each tool call of the thread made, by its call, in the order they were kept. */
  changes(user: string, talk: string): Map<string, number[]> {
    const out = new Map<string, number[]>();
    for (const r of this.#d.db.query<{ call: string; change: number }, [string, string]>("SELECT call, change FROM talk_change WHERE user = ? AND talk = ? ORDER BY at, change").all(user, talk)) {
      const list = out.get(r.call) ?? [];
      list.push(r.change);
      out.set(r.call, list);
    }
    return out;
  }

  /** The tool whose call made each change of the thread (or of a job's session, which keeps its tools' changes as a thread does), by the change. */
  madeBy(user: string, talk: string): Map<number, string> {
    return new Map(this.#d.db.query<{ change: number; tool: string }, [string, string]>("SELECT change, tool FROM talk_change WHERE user = ? AND talk = ?").all(user, talk).map((r) => [r.change, r.tool]));
  }

  /** The kind of each of `ids` (the store's op: `store.marker`, `engine.pause`…), by the change. */
  ops(user: string, ids: readonly number[]): Map<number, string> {
    if (ids.length === 0) return new Map();
    return new Map(this.#d.db.query<{ id: number; op: string }, [string, string]>("SELECT id, op FROM change NOT INDEXED WHERE user = ? AND id IN (SELECT value FROM json_each(?))").all(user, JSON.stringify(ids)).map((r) => [r.id, r.op]));
  }

  /** Whether a tool call of the thread made the change. */
  madeIn(user: string, talk: string, change: number): boolean {
    return this.#d.db.query<{ n: number }, [string, string, number]>("SELECT count(*) AS n FROM talk_change WHERE user = ? AND talk = ? AND change = ?").get(user, talk, change)?.n === 1;
  }

  /**
   * Each of `ids` with the changes that go with it, itself among them: the edit of his it was made in (his own changes of the chat that
   * cite the same edit, which an Undo takes back whole, as GM → Edits does), else its unit (the changes of its turn that share its
   * group, which the store takes back with it), else itself alone.
   */
  unitsFor(user: string, ids: readonly number[], limits: ChangeLimits = defaultLimits) {
    const units = new Map<number, ChangeUnit>();
    for (const id of ids) {
      if (units.has(id)) continue;
      const unit = this.#units({ user }, [id], limits).units.get(id);
      if (!unit) continue;
      units.set(id, unit);
      for (const member of unit.members) units.set(member, unit);
    }
    return units;
  }

  jobUnits(user: string, ids: number[], limits: ChangeLimits) {
    return this.#units({ user }, ids, limits);
  }

  together(user: string, ids: readonly number[]): Map<number, number[]> {
    const units = this.unitsFor(user, ids);
    return new Map([...units].map(([id, unit]) => [id, unit.members]));
  }

  undone(user: string, ids: readonly number[]): Set<number> {
    const units = this.unitsFor(user, ids);
    return new Set(ids.filter((id) => units.get(id)?.undone));
  }

  /** A content-derived group can recur. Partition it by the recorded invocation,
   * never by adjacency. Only an explicit owner tap can join calls of this thread. */
  #units(scope: RunScope | { user: string; session?: undefined; chat?: undefined }, ids: number[], limits: ChangeLimits, effects?: import("./effects").EffectService) {
    const db = this.#d.db;
    const origins: ChangeLink[] = [];
    const selected = new Set(ids);
    let room = limits.bytes;
    const seek = `FROM json_each(?2) AS selected CROSS JOIN talk_change AS origin INDEXED BY talk_change_origin
      WHERE user = ?1 AND change = selected.value LIMIT ?3`;
    const result = changeUnits(db, scope.user, ids, limits, (row, members) => {
      const stored = this.#d.store.user(scope.user).checkedMembers(members);
      if (!stored) return "malformed";
      const params: [string, string, number] = [scope.user, JSON.stringify(members), members.length + 1];
      const sizes = db.query<{ bytes: number }, typeof params>(`SELECT ${linkBytes} AS bytes ${seek}`).all(...params);
      if (!sizes.length && scope.session === undefined) {
        if (row.tap?.startsWith("desk:")) return null;
        // Native edits have an explicit tap. A turn group is atomic in the fold.
        // A recurring unlinked owner hash alone cannot prove an operation.
        if (row.chat !== null && row.tap === null && members.length > 1) return null;
        if (stored.some((c) => c.job !== stored[0]!.job || c.reality !== stored[0]!.reality)) return null;
        return [members];
      }
      if (sizes.length !== members.length) return null;
      room -= sizes.reduce((total, r) => total + r.bytes, 0);
      if (room < 0) return "oversize";
      const links = db.query<ChangeLink & { talk: string }, typeof params>(
        `SELECT talk, change, tool, call, invocation, target, at ${seek}`).all(...params);
      const target = links[0]?.target;
      const journal = row.tap?.startsWith("desk:");
      if (!target || (!journal && scope.chat !== undefined && target !== scope.chat) ||
          (row.chat !== null ? row.chat !== target : !db.query("SELECT 1 FROM turn WHERE user = ? AND id = ? AND chat = ?").get(scope.user, row.turn, target)) ||
          !db.query("SELECT 1 FROM chat WHERE user = ? AND id = ? AND deleted IS NULL").get(scope.user, target) ||
          new Set(links.map((r) => r.change)).size !== members.length ||
          links.some((r) => !r.invocation || !r.tool || !r.call || r.target !== target)) return null;
      if (journal ? !this.desk.proves(scope.user, target, row.tap!, stored, links, effects) : links.some(l => deskTool(l.tool))) return null;
      const byId = new Map(stored.map((c) => [c.id, c]));
      const calls = Map.groupBy(links, (link) => JSON.stringify([link.talk, link.invocation]));
      for (const call of calls.values()) {
        const first = byId.get(call[0]!.change)!;
        if (call.some((link) => link.call !== call[0]!.call || link.tool !== call[0]!.tool ||
            byId.get(link.change)?.job !== first.job || byId.get(link.change)?.reality !== first.reality)) return null;
      }
      if (scope.session !== undefined && links.some((link) => selected.has(link.change) && link.talk !== scope.session)) return null;
      origins.push(...links);
      if (row.chat !== null && row.tap !== null) {
        if (links.some((link) => link.talk !== links[0]!.talk) ||
            stored.some((c) => c.job !== stored[0]!.job || c.reality !== stored[0]!.reality)) return null;
        return [members];
      }
      // A turn group is also the fold's atomic unit. It cannot be subdivided.
      if (row.chat === null && calls.size !== 1) return null;
      return [...calls.values()].map((group) => group.map((link) => link.change));
    });
    return { ...result, origins };
  }

  /** Seek only calls the harness displayed. The cursor is the last linked change,
   * checked against this invocation before it supplies the next (at, change) key. */
  changePage(scope: RunScope, calls: readonly DisplayedCall[], limit: number, after?: number, limits: ChangeLimits = defaultLimits) {
    const { db } = this.#d;
    const pages = new Map<string, CallPage>();
    const ids: number[] = [];
    const targets = new Map<number, string | null>();
    const current = this.scopeOf(scope.user, scope.session);
    if (!current || current.chat !== scope.chat) return { pages, targets, ...changeUnits(db, scope.user, [], limits) };
    let room = limits.bytes;
    let keyRoom = limits.bytes;
    const tools = new Map<string, string>();
    for (const entry of calls.slice(0, limit)) {
      const page: CallPage = { ids: [] };
      pages.set(entry.id, page);
      tools.set(entry.id, entry.tool);
      if (ids.length >= limit) {
        page.changeState = "pending";
        continue;
      }
      const length = entry.id.length + entry.call.length + entry.tool.length + (entry.invocation?.length ?? 0);
      const bytes = length > room ? length : Buffer.byteLength(entry.id) + Buffer.byteLength(entry.call) +
        Buffer.byteLength(entry.tool) + Buffer.byteLength(entry.invocation ?? "");
      if (bytes > room) {
        page.changeState = bytes > limits.bytes ? "oversize" : "pending";
        continue;
      }
      room -= bytes;
      const invocation = entry.invocation;
      if (!invocation) {
        page.changeState = "uncertain";
        continue;
      }
      const cursor = after === undefined ? null : this.#link(scope, after, room);
      room -= cursor?.bytes ?? 0;
      if (after !== undefined && (cursor?.invocation !== invocation || cursor.call !== entry.call || cursor.tool !== entry.tool)) {
        page.changeState = "uncertain";
        continue;
      }
      const key = Buffer.byteLength(scope.session) + Buffer.byteLength(entry.call) + Buffer.byteLength(invocation);
      const remaining = Math.min(limit - ids.length, Math.floor(keyRoom / Math.max(1, key)));
      if (remaining <= 0) {
        page.changeState = key > limits.bytes ? "oversize" : "pending";
        continue;
      }
      const links = db.query<{ change: number }, [string, string, string, string, number, number, number]>(`SELECT change FROM talk_change
        WHERE user = ? AND talk = ? AND call = ? AND invocation = ? AND (at, change) > (?, ?) ORDER BY at, change LIMIT ?`
      ).all(scope.user, scope.session, entry.call, invocation, cursor?.at ?? Number.MIN_SAFE_INTEGER, cursor?.change ?? 0, remaining + 1);
      if (!links.length && after === undefined && (deskTool(entry.tool) ||
          db.query("SELECT 1 FROM talk_change WHERE user=? AND talk=? AND call=? LIMIT 1").get(scope.user, scope.session, entry.call))) {
        page.changeState = "uncertain";
      }
      keyRoom -= key * links.length;
      if (links.length > remaining) {
        links.pop();
        page.changeNext = links.at(-1)!.change;
      }
      for (const link of links) {
        ids.push(link.change);
        page.ids.push(link.change);
      }
    }
    const { rows, units, origins, deferred } = this.#units(scope, ids, limits);
    const byId = new Map(origins.map(link => [link.change, link]));
    for (const [entry, page] of pages) {
      const split = page.ids.findIndex((id) => deferred.has(id));
      if (split >= 0) {
        page.ids.length = split;
        if (split) page.changeNext = page.ids[split - 1]!;
        else {
          delete page.changeNext;
          page.changeState = "pending";
        }
      }
      page.ids = page.ids.filter((id) => {
        const unit = units.get(id);
        const link = byId.get(id);
        if (!link || link.tool !== tools.get(entry) || !unit || unit.issue) {
          page.changeState = unit?.issue ?? "uncertain";
          if (page.changeState === "uncertain") delete page.changeNext;
          return false;
        }
        targets.set(id, link.target);
        return true;
      });
    }
    return { pages, rows, units, targets };
  }

  /** Membership, scope, prior reversal and head are checked again under the writer
   * lock. The worker's plan includes no state or unrequested history. */
  async undoThread(scope: RunScope, change: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.#authority(scope)?.job !== null || !this.madeIn(scope.user, scope.session, change)) {
      return { changes: [], left: [{ code: "not_reversible" }] };
    }
    const limits = await this.limits(scope);
    signal?.throwIfAborted();
    const { store, writes } = this.#d;
    const check = () => {
      const link = this.#link(scope, change, limits.bytes);
      if (this.#authority(scope)?.job !== null || !link?.invocation || !link.target) return null;
      const { rows, units, origins } = this.#units(scope, [change], limits);
      const unit = units.get(change);
      const row = rows.get(change);
      if (!row || !unit || unit.issue || (row.chat !== null && row.chat !== link.target)) return null;
      return { link, unit, origins, tap: row.tap, stamp: store.user(scope.user).undoStamp(link.target) };
    };
    const stale = { changes: [], left: [{ code: "changed_since" }] };
    const initial = check();
    if (!initial) return { changes: [], left: [{ code: "not_reversible" }] };
    if (initial.unit.undone) return { changes: [], left: [] };
    signal?.throwIfAborted();
    if (initial.tap?.startsWith("desk:")) {
      try {
        return await this.desk.reverse(scope.user, initial.link.target!, initial.tap, { kind: "thread", scope }, limits, signal,
          id => this.#authority(scope)?.job === null && this.madeIn(scope.user, scope.session, id));
      } catch {
        signal?.throwIfAborted();
        return stale;
      }
    }
    const result = await store.readChanges(scope.user, { kind: "undo", chat: initial.link.target!, members: initial.unit.members, limits }).catch(() => null);
    signal?.throwIfAborted();
    if (!result) return { changes: [], left: [{ code: "not_reversible" }] };
    if (result.kind !== "undo" || initial.stamp !== result.plan.stamp) return stale;
    return await writes.run(() => {
      signal?.throwIfAborted();
      const locked = check();
      if (!locked || JSON.stringify(locked) !== JSON.stringify(initial)) return stale;
      signal?.throwIfAborted();
      const committed = store.user(scope.user).commitUndo(result.plan);
      signal?.throwIfAborted();
      return committed;
    }, "undoing changes an agent of his made");
  }

  /**
   * Undoes a change a job made, as the user's own (the store's `undo`: the changes reversing it are recorded at the chat's head,
   * citing it). A change made in an edit of his (a tool that edits as he does, a time control among them) is taken back with the whole
   * edit, each unit of it once, the last first, as GM → Edits takes an edit back; one taken back already records nothing.
   */
  async undo(user: string, change: number): Promise<{ changes: readonly { id: number }[]; left: readonly Report[] }> {
    return await this.undoAll(user, [change]);
  }

  /**
   * Journaled groups have their own atomic reversal. Native changes share the original write. A change taken back
   * already, by an earlier one of these or before, records nothing. A job's Undo and Undo all take this road.
   */
  async undoAll(user: string, changes: readonly number[], authorize?: (id: number) => boolean, limits: ChangeLimits = defaultLimits, signal?: AbortSignal, source?: DeskSource): Promise<{ changes: readonly { id: number }[]; left: readonly Report[] }> {
    const s = this.#d.store.user(user);
    signal?.throwIfAborted();
    if (changes.length > limits.members) return { changes: [], left: [{ code: "not_reversible" }] };
    const visited = new Set<number>();
    const recorded: { id: number }[] = [];
    const left: Report[] = [];
    const { rows, units, deferred } = this.#units({ user }, [...changes], limits);
    const refuse = { changes: [], left: [{ code: "not_reversible" }] };
    if (deferred.size || changes.some(id => !rows.has(id) || !units.has(id))) return refuse;
    const selected = new Set(units.values());
    for (const unit of selected) {
      if (unit.issue || (authorize && !unit.members.every(authorize))) return refuse;
    }
    // A small edit can restore a much larger value. Check the generated inverses
    // for a multi-edit job before settling even the first journal group.
    if (source?.kind === "job" && selected.size > 1) {
      let { bytes, members } = limits;
      const stamps = new Map<string, string>();
      for (const unit of selected) {
        const first = unit.members[0]!;
        const chat = rows.get(first)?.chat;
        if (!chat || unit.undone || s.change(first)?.job !== null) continue;
        signal?.throwIfAborted();
        const stamp = stamps.get(chat) ?? s.undoStamp(chat);
        stamps.set(chat, stamp);
        const preview = await this.#d.store.readChanges(user, { kind: "undo", chat, members: unit.members, limits }).catch(() => null);
        signal?.throwIfAborted();
        if (preview?.kind !== "undo" || preview.plan.stamp !== stamp ||
            preview.plan.left.some(r => r.values?.reason === "oversize")) return refuse;
        members -= preview.plan.inputs.length;
        bytes -= Buffer.byteLength(JSON.stringify({ inputs: preview.plan.inputs, outcomes: preview.plan.outcomes }));
        if (members < 0 || bytes < 0) return refuse;
      }
      for (const [chat, stamp] of stamps) if (s.undoStamp(chat) !== stamp) return refuse;
    }
    for (const id of changes) {
      if (visited.has(id)) continue;
      const row = rows.get(id);
      if (!row?.tap?.startsWith("desk:")) continue;
      const unit = units.get(id);
      visited.add(id);
      if (!row.chat || !unit || unit.issue || (authorize && !unit.members.every(authorize))) {
        left.push({ code: "not_reversible" });
        continue;
      }
      for (const member of unit.members) visited.add(member);
      if (unit.undone) continue;
      try {
        const result = await this.desk.reverse(user, row.chat, row.tap, source ?? { kind: "change", change: id }, limits, signal, authorize);
        recorded.push(...result.changes);
      } catch {
        signal?.throwIfAborted();
        left.push({ code: "changed_since" });
      }
    }
    if (changes.every(id => visited.has(id))) return { changes: recorded, left };
    return await this.#d.writes.run(() => {
      signal?.throwIfAborted();
      for (const change of changes) {
        if (visited.has(change)) continue;
        const { rows, units } = this.#units({ user }, [change], limits);
        const unit = units.get(change);
        if (rows.get(change)?.tap?.startsWith("desk:") || !unit || unit.issue || (authorize && !unit.members.every(authorize))) {
          left.push({ code: "not_reversible" });
          continue;
        }
        for (const id of unit.members) visited.add(id);
        if (unit.undone) continue;
        const done = s.undo(change, "player", limits);
        recorded.push(...done.changes);
        left.push(...done.left);
      }
      signal?.throwIfAborted();
      return { changes: recorded, left };
    }, "undoing changes an agent of his made");
  }
}
