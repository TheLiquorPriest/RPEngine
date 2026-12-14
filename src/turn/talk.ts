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
import { shape } from "../app";
import { portTexts, readConfig } from "../app/config-read";
import { LIVE_JOBS, type LiveHub, liveKind } from "../app/live";
import { TALK_SESSION } from "../assistant";
import { ASSISTANT_AGENT } from "../assistant/settings";
import { Lines } from "../iface";
import type { Report, Store } from "../store";
import type { Writes } from "./kv";
import { guidanceTexts } from "./texts";

const T = shape.text();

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

/** A thread's view as the page is given it. */
export function talkShown(view: TalkView): TalkShown {
  return { id: view.session, chat: view.chat ?? null, agent: view.agent, opened: view.opened, last: view.last, state: view.state, run: view.run ?? null, first: view.first };
}

/** The ids of the store's changes a tool's answer names: the Assistant kit's receipt's, or an engine write's own (`details.changes`). */
function changesOf(result: ToolResult): { ids: number[]; receipted: boolean } {
  const details = result.details;
  if (typeof details !== "object" || details === null || Array.isArray(details)) return { ids: [], receipted: false };
  const receipt = details.receipt;
  const kit = typeof receipt === "object" && receipt !== null && !Array.isArray(receipt) && Array.isArray(receipt.changes) ? receipt.changes : null;
  const named = kit ?? details.changes;
  return { ids: Array.isArray(named) ? named.filter((id): id is number => typeof id === "number" && Number.isInteger(id)) : [], receipted: kit !== null };
}

export class Talks {
  readonly #d: TalksDeps;
  /** Per thread, only until the last message is stored, not until its answer comes. */
  readonly #sending = new Map<string, Promise<unknown>>();

  constructor(deps: TalksDeps) {
    this.#d = deps;
  }

  /** The thread of that id of the user's, as RPH keeps it; null where he has none. */
  scopeOf(user: string, id: string): RunScope | null {
    const row = this.#d.db.query<{ chat: string | null }, [string, string]>("SELECT chat FROM talk WHERE user = ? AND id = ?").get(user, id);
    if (row === null) return null;
    return row.chat === null ? { user, session: id } : { user, chat: row.chat, session: id };
  }

  /** A new thread of the chat (null: of no chat), opened by its first message; answered once RPH has the thread. */
  async open(user: string, chat: string | null, message: string): Promise<TalkShown> {
    if (chat !== null) await this.#d.place(user, chat);
    const id = `${TALK_SESSION}${crypto.randomUUID()}`;
    await this.#d.writes.run((db) => db.run("INSERT INTO talk (user, id, chat, opened) VALUES (?, ?, ?, ?)", [user, id, chat, this.#d.now()]), "opening a thread of the Assistant");
    const scope: RunScope = chat === null ? { user, session: id } : { user, chat, session: id };
    return await this.send(scope, message);
  }

  /**
   * A message to the thread: RPH runs it, or, where the agent is at work, gives it to that work as
   * `talk.whileBusy` says. Order the messages before looking up the agent, even when two are the same.
   */
  send(scope: RunScope, message: string): Promise<TalkShown> {
    const key = `${scope.user}\u0000${scope.session}`;
    const sent = (this.#sending.get(key) ?? Promise.resolve()).then(() => this.#send(scope, message));
    const settled = sent.catch(() => undefined);
    this.#sending.set(key, settled);
    void settled.then(() => {
      if (this.#sending.get(key) === settled) this.#sending.delete(key);
    });
    return sent;
  }

  /** The thread record predates storage of the message. Only RPH's receipt for this send lets the page proceed. */
  async #send(scope: RunScope, message: string): Promise<TalkShown> {
    const { harness, log } = this.#d;
    const { talk, talks } = harness();
    if (talk === undefined || talks === undefined) throw new Error("RPH gives no talks: the Assistant needs RPH's build 3.");
    const agent = await this.agent(scope);
    const receipt = Promise.withResolvers<void>();
    let stored = false;
    const going = talk(scope, agent, message, this.#sink(scope), undefined, {
      stored() {
        stored = true;
        receipt.resolve();
      },
    });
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
    const view = await talks.get(scope);
    if (view === undefined) throw new Error(`RPH kept no thread ${scope.session} for the message it was given.`);
    return talkShown(view);
  }

  /** The definition the thread's agent is (`assistant.agent`), as the thread's levels set it. */
  async agent(scope: RunScope): Promise<string> {
    const at = scope.chat === undefined ? { user: scope.user } : scope;
    return String(readConfig(await portTexts(this.#d.files, at), this.#d.log, [ASSISTANT_AGENT]).value(ASSISTANT_AGENT));
  }

  /** What the agent writes, told to the page on the live socket as it comes. */
  #sink(scope: RunScope): ReplySink {
    const to = scope.chat ?? LIVE_JOBS;
    const tell = (data: { say: "progress" | "thinking" | "content" | "finish" | "error"; text?: string; agent?: string; error?: JsonValue }): void => void TALK_KIND.publish(this.#d.live, to, { talk: scope.session, ...data });
    return {
      progress: (line: string) => tell({ say: "progress", text: line }),
      thinking: (piece: { agent: AgentRef; text: string }) => tell({ say: "thinking", text: piece.text, agent: piece.agent.id }),
      content: (delta: string) => tell({ say: "content", text: delta }),
      finish: (_usage: Usage) => tell({ say: "finish" }),
      error: (e: ReplyError) => tell({ say: "error", error: e as unknown as JsonValue }),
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

  /**
   * What a tool call in a thread, or in a job of his, changed: the ids its answer names are kept with the run's session, and an answer
   * that names them in its details alone (an engine write) carries them as its receipt too, which the agent reads, as the Assistant's own
   * tools' answers do. A thread's Undo and a job's page read them back.
   */
  async made(scope: RunScope, tool: string, call: string, run: (keep: (db: Database, ids: readonly number[]) => void) => Promise<ToolResult>): Promise<ToolResult> {
    // Area writes keep the link before COMMIT. A failed transaction rolls back both; losing
    // the tool answer after COMMIT cannot lose the link. Desk tools name ids in their receipt.
    let linked = false;
    const keep = (db: Database, ids: readonly number[]): void => {
      for (const id of ids) db.run("INSERT OR IGNORE INTO talk_change (user, talk, change, tool, call, at) VALUES (?, ?, ?, ?, ?, ?)", [scope.user, scope.session, id, tool, call, this.#d.now()]);
      linked = true;
    };
    const result = await run(keep);
    const { ids, receipted } = changesOf(result);
    if (ids.length === 0) return result;
    if (!linked) await this.#d.writes.run((db) => keep(db, ids), "keeping what a tool of the Assistant changed");
    if (receipted) return result;
    // An engine write's answer (whole, or its own receipt of where the whole is kept) gains the receipt the Assistant's tools give.
    const details = typeof result.details === "object" && result.details !== null && !Array.isArray(result.details) ? result.details : {};
    const kept = typeof details.receipt === "object" && details.receipt !== null && !Array.isArray(details.receipt) ? details.receipt : {};
    const receipt: JsonObject = { changed: [], changes: ids };
    const parts = Array.isArray(details.parts) ? [...details.parts, "data"] : undefined;
    return { ...result, content: [...result.content, { type: "text", text: JSON.stringify({ receipt }) }], details: { ...details, receipt: { ...kept, ...receipt }, ...(parts !== undefined ? { parts } : {}) } };
  }

  /** The changes each tool call of the thread made, by its call, in the order they were kept. */
  changes(user: string, talk: string): Map<string, number[]> {
    const out = new Map<string, number[]>();
    for (const r of this.#d.db.query<{ call: string; change: number }, [string, string]>("SELECT call, change FROM talk_change WHERE user = ? AND talk = ? ORDER BY at, change").all(user, talk)) out.set(r.call, [...(out.get(r.call) ?? []), r.change]);
    return out;
  }

  /** The tool whose call made each change of the thread (or of a job's session, which keeps its tools' changes as a thread does), by the change. */
  madeBy(user: string, talk: string): Map<number, string> {
    return new Map(this.#d.db.query<{ change: number; tool: string }, [string, string]>("SELECT change, tool FROM talk_change WHERE user = ? AND talk = ?").all(user, talk).map((r) => [r.change, r.tool]));
  }

  /** The kind of each of `ids` (the store's op: `store.marker`, `engine.pause`…), by the change. */
  ops(user: string, ids: readonly number[]): Map<number, string> {
    if (ids.length === 0) return new Map();
    return new Map(this.#d.db.query<{ id: number; op: string }, [string, string]>("SELECT id, op FROM change WHERE user = ? AND id IN (SELECT value FROM json_each(?))").all(user, JSON.stringify(ids)).map((r) => [r.id, r.op]));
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
  together(user: string, ids: readonly number[]): Map<number, number[]> {
    const withIt = new Map<number, number[]>();
    if (ids.length === 0) return withIt;
    const { db } = this.#d;
    const rows = db
      .query<{ id: number; edit: string | null; grp: string | null; turn: string; chat: string | null }, [string, string]>(
        "SELECT id, json_extract(cite, '$.tap') AS edit, json_extract(value, '$.group') AS grp, turn, chat FROM change WHERE user = ? AND id IN (SELECT value FROM json_each(?))",
      )
      .all(user, JSON.stringify(ids));
    for (const r of rows) {
      const members =
        typeof r.edit === "string" && r.chat !== null
          ? db.query<{ id: number }, [string, string, string]>("SELECT id FROM change WHERE user = ? AND chat = ? AND json_extract(cite, '$.tap') = ?").all(user, r.chat, r.edit)
          : typeof r.grp === "string"
            ? db.query<{ id: number }, [string, string, string]>("SELECT id FROM change WHERE user = ? AND turn = ? AND json_extract(value, '$.group') = ?").all(user, r.turn, r.grp)
            : [{ id: r.id }];
      withIt.set(
        r.id,
        members.map((m) => m.id),
      );
    }
    return withIt;
  }

  /** Of `ids`, those taken back already: an Undo cited it, or any change that goes with it (`together`). */
  undone(user: string, ids: readonly number[]): Set<number> {
    if (ids.length === 0) return new Set();
    const withIt = this.together(user, ids);
    const all = [...new Set([...withIt.values()].flat())];
    const cited = new Set(
      this.#d.db
        .query<{ u: number }, [string, string]>("SELECT DISTINCT json_extract(cite, '$.undoes') AS u FROM change WHERE user = ? AND json_extract(cite, '$.undoes') IN (SELECT value FROM json_each(?))")
        .all(user, JSON.stringify(all))
        .map((r) => r.u),
    );
    return new Set(ids.filter((id) => (withIt.get(id) ?? [id]).some((m) => cited.has(m))));
  }

  /**
   * Undoes a change the thread made, as the user's own (the store's `undo`: the changes reversing it are recorded at the chat's head,
   * citing it). A change made in an edit of his (a tool that edits as he does, a time control among them) is taken back with the whole
   * edit, each unit of it once, the last first, as GM → Edits takes an edit back; one taken back already records nothing.
   */
  async undo(user: string, change: number): Promise<{ changes: readonly { id: number }[]; left: readonly Report[] }> {
    return await this.undoAll(user, [change]);
  }

  /**
   * Undoes changes in the order given, in one write, each as `undo` does: a change of an edit with the whole edit, and one taken back
   * already, by an earlier one of these or before, records nothing. A job's Undo and Undo all take this one road, as a thread's does.
   */
  async undoAll(user: string, changes: readonly number[]): Promise<{ changes: readonly { id: number }[]; left: readonly Report[] }> {
    const s = this.#d.store.user(user);
    return await this.#d.writes.run(() => {
      const recorded: { id: number }[] = [];
      const left: Report[] = [];
      for (const change of changes) {
        if (this.undone(user, [change]).size > 0) continue;
        const made = s.change(change);
        const cite = made?.cite;
        const edit = typeof cite === "object" && cite !== null && !Array.isArray(cite) && typeof cite.tap === "string" ? cite.tap : null;
        let ids = [change];
        if (made !== null && edit !== null && made.chat !== null) {
          const all = s.ownerChanges(made.chat).filter((c) => typeof c.cite === "object" && c.cite !== null && !Array.isArray(c.cite) && c.cite.tap === edit);
          // The store takes a change back with the rest of its unit: one change of each unit is enough.
          const units = new Map<string, number>();
          for (const c of all) {
            const group = typeof c.value === "object" && c.value !== null && !Array.isArray(c.value) && typeof c.value.group === "string" ? `group:${c.value.group}` : `change:${c.id}`;
            if (!units.has(group)) units.set(group, c.id);
          }
          ids = [...units.values()].reverse();
        }
        const done = s.undo(ids);
        recorded.push(...done.changes);
        left.push(...done.left);
      }
      return { changes: recorded, left };
    }, "undoing changes an agent of his made");
  }
}
