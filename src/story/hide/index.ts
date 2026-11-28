// Old messages hidden in Lumiverse by RPE (plan 3.2.1 item 11), as a chat's work: after a turn's reply has landed, never during a run,
// the plan of what to hide (`plan.ts`) is made from the chat's path as Lumiverse holds it now, RPE's own record (`record.ts`) and his
// settings, and carried out through the door's `bulk-hide` in paced batches, each batch's rows written before Lumiverse is asked and
// taken back where it refused. A failure is logged and told to the chat's pages as its activity line, and the next turn tries again:
// nothing is kept waiting, and nothing runs on a timer. With `history.hide.by` off (as shipped) nothing is read or written; turning it
// off shows nothing again by itself. On his word alone, Unhide all shows again every message RPE hid and still holds as its own, and its
// rows go; a message he showed again himself stays released, so it is never hidden again.
//
// What Lumiverse tells of the chat keeps the record true between turns: a message RPE hid shown again (he unhid it) is released, a
// message deleted drops its row, a chat deleted drops its rows, and a fork copies them. Those events are never needed for RPE's own
// marks: each turn's plan reads the path afresh and releases what it finds shown that RPE holds as hidden.

import type { Database } from "bun:sqlite";
import type { Log } from "rp-harness/contract";
import { type LiveHub, liveKind, shape } from "../../app";
import type { Writes } from "../../iface/kit";
import { type HideSettings, hidePlan } from "./plan";
import { dropChatHidden, dropHidden, forkHidden, hiddenRows, hiddenSets, keepHidden, releaseHidden } from "./record";

/** How RPE's hide of a chat last ended, told to its pages: `failed` with the words of why, or `done` with how many messages it hid or showed again. */
export const HIDE_KIND = liveKind("history_hide", {
  data: shape.object({ state: shape.oneOf("done", "failed"), words: shape.optional(shape.text()), hidden: shape.optional(shape.whole({ least: 0 })), shown: shape.optional(shape.whole({ least: 0 })) }),
  does: "RPE's hide of old messages in Lumiverse for the chat ended: `done` with how many it hid (`hidden`) or showed again (`shown`), or `failed` with the words of why (the next turn tries again). The chat's activity line shows a failure.",
});

/** What the hide asks of the door to Lumiverse. */
export interface HideDoor {
  /** The chat's path as Lumiverse holds it, oldest first (`fresh`: what the door held of it let go of first, so it is read anew); null for no such chat. */
  path(chat: string, fresh: boolean): Promise<readonly { id: string; hidden: boolean }[] | null>;
  /** The chat's history anchor (`context_history_anchor_message_id`); null where it has none. */
  anchor(chat: string): Promise<string | null>;
  /** The text of each message of the path, in order, `count` of them from the first. */
  texts(chat: string, count: number): Promise<readonly string[]>;
  setHidden(
    user: string,
    chat: string,
    ids: readonly string[],
    hidden: boolean,
    pace: { batch: number; pauseMs: number },
    steps: { before?(ids: readonly string[]): Promise<void>; landed?(ids: readonly string[]): Promise<void>; refused?(ids: readonly string[]): Promise<void> },
  ): Promise<{ calls: number; sent: number; updated: number }>;
}

export interface HistoryHideDeps {
  /** RPE's database, which holds the record; read directly, written through the write queue. */
  db: Database;
  writes: Writes;
  now(): number;
  log: Log;
  live: LiveHub;
  /** The door to Lumiverse; null while RPE is not set up for one. */
  door(): HideDoor | null;
  /** The chat's settings in force: the hide's, and the characters a token is counted at. */
  settings(user: string, chat: string): Promise<{ hide: HideSettings; charsPerToken: number }>;
  /** The messages the story record covers at the chat's head. */
  covered(user: string, chat: string): ReadonlySet<string>;
  /** Whether a run of the chat goes on now: a hide stops at the next batch's edge when one begins, and the next turn's hide takes the rest. */
  running(user: string, chat: string): boolean;
}

/** What Lumiverse told of a chat that the record follows (the door's changes; others pass by). */
export interface HideHeard {
  kind: string;
  chat: string;
  message?: string;
  hidden?: boolean;
  from?: string;
  ids?: Readonly<Record<string, string>>;
}

/** A message RPE hid, by its place on the chat's path now (null where the path does not hold it). */
export interface HiddenAt {
  id: string;
  index: number | null;
}

/** The hide of a chat as it stands, for the Story page. */
export interface HideStatus {
  /** Messages RPE hid and holds as its own. */
  count: number;
  /** The first and the last of them along the path. */
  first: HiddenAt | null;
  last: HiddenAt | null;
  /** Messages RPE hid that he showed again himself: never hidden again. */
  released: number;
  /** Whether the setting is on for the chat, and what it is. */
  on: boolean;
  by: HideSettings["by"];
  keep: number;
  keepTokens: number;
  coveredOnly: boolean;
  /** A hide or an unhide of the chat goes on now. */
  running: boolean;
  /** How the last one that failed failed, while no later one ended well: when, and why. */
  failed: { at: number; words: string } | null;
}

const words = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A run of the chat began while its hide went on: the hide stops before its next call, and is no failure. */
class RunBegan extends Error {}

/** RPE is not set up for a Lumiverse: nothing can be hidden or shown again. */
export class HideUnavailable extends Error {}

export class HistoryHide {
  readonly #d: HistoryHideDeps;
  /** The work going on for each chat (a hide or an unhide), so two never overlap: by user and chat. */
  readonly #going = new Map<string, Promise<unknown>>();
  /** The last failure of each chat's hide, while no later one ended well. */
  readonly #failed = new Map<string, { at: number; words: string }>();

  constructor(deps: HistoryHideDeps) {
    this.#d = deps;
  }

  /** The messages of the chat RPE hid and holds as its own: their text is the story's, readable to agents whatever the chat's setting on hidden messages. */
  rpeHidden(user: string, chat: string): Set<string> {
    return hiddenSets(this.#d.db, user, chat).held;
  }

  /** Lumiverse's change, as the record follows it. */
  async heard(user: string, change: HideHeard): Promise<void> {
    const { db } = this.#d;
    if (change.kind === "message-edited" && change.hidden === false && change.message !== undefined) {
      const message = change.message;
      if (!hiddenSets(db, user, change.chat).held.has(message)) return;
      await this.#d.writes.run((w) => releaseHidden(w, user, change.chat, [message], this.#d.now()), "releasing a message he showed again");
    } else if (change.kind === "message-deleted" && change.message !== undefined) {
      const message = change.message;
      await this.#d.writes.run((w) => dropHidden(w, user, change.chat, [message]), "dropping a deleted message's hidden row");
    } else if (change.kind === "chat-forked" && change.from !== undefined && change.ids !== undefined) {
      const { from, ids } = change;
      if (hiddenRows(db, user, from).length === 0) return;
      await this.#d.writes.run((w) => forkHidden(w, user, from, change.chat, ids), "copying a fork's hidden rows");
    } else if (change.kind === "chat-deleted") {
      await this.#d.writes.run((w) => dropChatHidden(w, user, change.chat), "dropping a deleted chat's hidden rows");
    }
  }

  /** One piece of work of a chat after any going on for it. */
  #after<T>(user: string, chat: string, work: () => Promise<T>): Promise<T> {
    const key = `${user}\n${chat}`;
    const before = this.#going.get(key) ?? Promise.resolve();
    const mine = before.catch(() => undefined).then(work);
    this.#going.set(key, mine);
    void mine
      .catch(() => undefined)
      .finally(() => {
        if (this.#going.get(key) === mine) this.#going.delete(key);
      });
    return mine;
  }

  #fail(user: string, chat: string, what: string, error: unknown): void {
    const said = `${what}: ${words(error)}`;
    this.#failed.set(`${user}\n${chat}`, { at: this.#d.now(), words: said });
    this.#d.log.warn(`${said} The next turn tries again.`, { chat });
    this.#tell(chat, { state: "failed", words: `${said} The next turn tries again.` });
  }

  /** Tells the chat's pages how a hide or an unhide ended; a page that cannot be told is no failure of the hide. */
  #tell(chat: string, data: { state: "done" | "failed"; words?: string; hidden?: number; shown?: number }): void {
    try {
      HIDE_KIND.publish(this.#d.live, chat, data);
    } catch (error) {
      this.#d.log.warn(`The chat's pages could not be told how RPE's hide of its old messages ended: ${words(error)}`, { chat });
    }
  }

  /**
   * After a turn's reply has landed (`turn`: the turn it ended): the chat's old messages hidden as his settings say, what he showed again
   * released. A failure is logged and told; it never throws. Off, nothing is read.
   */
  async afterTurn(user: string, chat: string, turn: string | null): Promise<void> {
    let read: { hide: HideSettings; charsPerToken: number };
    try {
      read = await this.#d.settings(user, chat);
    } catch (error) {
      this.#fail(user, chat, "RPE could not read the chat's settings for hiding its old messages in Lumiverse", error);
      return;
    }
    const { hide, charsPerToken } = read;
    if (hide.by === "off") return;
    const door = this.#d.door();
    if (door === null) return;
    // A hide of the chat still going on (its pauses can be long) is left to finish: the next turn's plan takes what it left.
    if (this.#going.has(`${user}\n${chat}`)) return;
    await this.#after(user, chat, async () => {
      try {
        const path = await door.path(chat, true);
        if (path === null) return;
        const { held, released } = hiddenSets(this.#d.db, user, chat);
        const texts = hide.by === "tokens" ? await door.texts(chat, path.length) : [];
        const plan = hidePlan({
          path,
          settings: hide,
          anchor: await door.anchor(chat),
          covered: this.#d.covered(user, chat),
          held,
          released,
          tokens: (place) => Math.ceil((texts[place] ?? "").length / charsPerToken),
        });
        if (plan.release.length > 0 || plan.gone.length > 0) {
          await this.#d.writes.run((w) => {
            releaseHidden(w, user, chat, plan.release, this.#d.now());
            dropHidden(w, user, chat, plan.gone);
          }, "keeping what he showed again of the messages RPE hid");
        }
        if (plan.hide.length === 0) {
          this.#failed.delete(`${user}\n${chat}`);
          return;
        }
        const done = await door.setHidden(user, chat, plan.hide, true, hide, {
          before: async (ids) => {
            if (this.#d.running(user, chat)) throw new RunBegan("a turn of the chat began");
            await this.#d.writes.run((w) => keepHidden(w, user, chat, ids, this.#d.now(), turn), "keeping the messages RPE hides");
          },
          refused: (ids) => this.#d.writes.run((w) => dropHidden(w, user, chat, ids), "taking back the messages Lumiverse did not hide"),
        });
        this.#failed.delete(`${user}\n${chat}`);
        this.#d.log.info(`RPE hid ${done.sent} old message${done.sent === 1 ? "" : "s"} of the chat in Lumiverse, in ${done.calls} call${done.calls === 1 ? "" : "s"}.`, { chat, turn });
        this.#tell(chat, { state: "done", hidden: done.sent });
      } catch (error) {
        if (error instanceof RunBegan) {
          this.#d.log.info("RPE stopped hiding the chat's old messages in Lumiverse as a turn of it began; the next turn's end hides the rest.", { chat });
          return;
        }
        this.#fail(user, chat, "RPE could not hide the chat's old messages in Lumiverse", error);
      }
    });
  }

  /**
   * Every message RPE hid and holds as its own shown again in Lumiverse, on his word; each batch's rows go once Lumiverse answered it. One
   * the path shows already (he showed it again himself) is released first, and stays so. What was shown again; throws where a call failed,
   * the rows of what it had shown gone.
   */
  async unhideAll(user: string, chat: string): Promise<{ shown: number; calls: number }> {
    return await this.#after(user, chat, async () => {
      const door = this.#d.door();
      if (door === null) throw new HideUnavailable("RPE is not set up for a Lumiverse, so it cannot show the messages it hid.");
      const { hide } = await this.#d.settings(user, chat);
      const path = await door.path(chat, true);
      const { held } = hiddenSets(this.#d.db, user, chat);
      const shownAlready = path === null ? [] : path.flatMap((m) => (held.has(m.id) && !m.hidden ? [m.id] : []));
      if (shownAlready.length > 0) await this.#d.writes.run((w) => releaseHidden(w, user, chat, shownAlready, this.#d.now()), "keeping what he showed again of the messages RPE hid");
      const ids = [...held].filter((id) => !shownAlready.includes(id));
      try {
        const done = await door.setHidden(user, chat, ids, false, hide, {
          landed: (batch) => this.#d.writes.run((w) => dropHidden(w, user, chat, batch), "dropping the rows of the messages RPE showed again"),
        });
        this.#failed.delete(`${user}\n${chat}`);
        if (done.sent > 0) this.#tell(chat, { state: "done", shown: done.sent });
        return { shown: done.sent, calls: done.calls };
      } catch (error) {
        this.#fail(user, chat, "RPE could not show again the messages it hid in Lumiverse", error);
        throw error;
      }
    });
  }

  /** The hide of the chat as it stands: what RPE holds as hidden, along the path where it is set up for a Lumiverse, and the setting. */
  async status(user: string, chat: string): Promise<HideStatus> {
    const { hide } = await this.#d.settings(user, chat);
    const rows = hiddenRows(this.#d.db, user, chat);
    const held = rows.filter((r) => r.releasedAt === null).map((r) => r.message);
    const path = held.length === 0 ? null : await this.#d.door()?.path(chat, false);
    const places = new Map((path ?? []).map((m, i) => [m.id, i] as const));
    const along = [...held].sort((a, b) => (places.get(a) ?? Number.MAX_SAFE_INTEGER) - (places.get(b) ?? Number.MAX_SAFE_INTEGER));
    const at = (id: string | undefined): HiddenAt | null => (id === undefined ? null : { id, index: places.get(id) ?? null });
    return {
      count: held.length,
      first: at(along[0]),
      last: at(along.at(-1)),
      released: rows.length - held.length,
      on: hide.by !== "off",
      by: hide.by,
      keep: hide.keep,
      keepTokens: hide.keepTokens,
      coveredOnly: hide.coveredOnly,
      running: this.#going.has(`${user}\n${chat}`),
      failed: this.#failed.get(`${user}\n${chat}`) ?? null,
    };
  }
}
