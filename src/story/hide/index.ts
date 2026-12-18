// Old messages hidden in Lumiverse by RPE (plan 3.2.1 item 11), as a chat's work: after a turn's reply has landed, never while a turn of
// the chat goes on (a run, an intake, a generation Lumiverse told begun) and never while an edit RPE heard waits to be told to a turn,
// the plan of what to hide (`plan.ts`) is made from the chat's path as Lumiverse holds it now, RPE's own record (`record.ts`) and his
// settings, and carried out through the door's `bulk-hide` in paced batches. Each batch's rows are written before Lumiverse is asked,
// landed when it answers, and taken back where it refused; before each batch the chat's history anchor is read again, and what lies at
// or after it is left out, so his anchor is never hidden and never cleared. A failure is logged and told to the chat's pages as its
// activity line, and the next turn tries again: nothing is kept waiting, and nothing runs on a timer. With `history.hide.by` off (as
// shipped) nothing is read or written; turning it off shows nothing again by itself. On his word alone, Unhide all shows again every
// message RPE hid and still holds as its own, and its rows go; a message he showed again himself stays released, so it is never hidden
// again.
//
// What Lumiverse tells of the chat keeps the record true between turns: a message RPE hid that Lumiverse says is shown again is
// released, but only in the chat's own queue of hide work, after a fresh read of the path shows it shown, and only where its hide had
// landed; a message deleted drops its row, a chat deleted drops its rows, and a fork copies them. Those events are never needed for RPE's
// own marks: each turn's plan reads the path afresh, releases what it finds shown that Lumiverse had answered RPE hid, and settles a row
// whose call had no answer by what the path shows.

import type { PgQueryable } from "../../app";
import type { Log } from "rp-harness/contracts";
import { type LiveHub, liveKind, shape } from "../../app";
import type { Writes } from "../../iface/kit";
import { type HidePlan, type HideSettings, hidePlan } from "./plan";
import { dropChatHidden, dropHidden, forkHidden, hiddenRows, hiddenSets, keepHidden, landHidden, releaseHidden, unlandHidden } from "./record";

/** How RPE's hide of a chat last ended, told to its pages: `failed` with the words of why, or `done` with how many messages it hid or showed again. */
export const HIDE_KIND = liveKind("history_hide", {
  data: shape.object({ state: shape.oneOf("done", "failed"), words: shape.optional(shape.text()), hidden: shape.optional(shape.whole({ least: 0 })), shown: shape.optional(shape.whole({ least: 0 })) }),
  does: "RPE's hide of old messages in Lumiverse for the chat ended: `done` with how many it hid (`hidden`) or showed again (`shown`), or `failed` with the words of why (the next turn tries again). The chat's activity line shows a failure.",
});

/** What the hide asks of the door to Lumiverse. */
export interface HideDoor {
  /** The chat's path as Lumiverse holds it, oldest first (`fresh`: what the door held of it let go of first, so it is read anew); null for no such chat. */
  path(chat: string, fresh: boolean): Promise<readonly { id: string; hidden: boolean; user?: boolean }[] | null>;
  /** The chat's history anchor (`context_history_anchor_message_id`) as Lumiverse holds it now, read anew each time; null where it has none. */
  anchor(chat: string): Promise<string | null>;
  /** The text of each message of the path, in order, `count` of them from the first. */
  texts(chat: string, count: number): Promise<readonly string[]>;
  setHidden(
    user: string,
    chat: string,
    ids: readonly string[],
    hidden: boolean,
    pace: { batch: number; pauseMs: number },
    steps: { before?(ids: readonly string[]): Promise<readonly string[] | void>; landed?(ids: readonly string[]): Promise<void>; refused?(ids: readonly string[]): Promise<void> },
  ): Promise<{ calls: number; sent: number; updated: number }>;
}

export interface HistoryHideDeps {
  /** RPE's database, which holds the record; read directly, written through the write queue. */
  db: PgQueryable;
  writes: Writes;
  now(): number;
  log: Log;
  live: LiveHub;
  /** The door to Lumiverse; null while RPE is not set up for one. */
  door(): HideDoor | null;
  /** The chat's settings in force: the hide's, and the characters a token is counted at. */
  settings(user: string, chat: string): Promise<{ hide: HideSettings; charsPerToken: number }>;
  /** The messages the story record covers at the chat's head. */
  covered(user: string, chat: string): Promise<ReadonlySet<string>> | ReadonlySet<string>;
  /**
   * Whether a turn of the chat goes on now, as far as RPE can know it: a run held, an intake that has no run yet, or a generation Lumiverse
   * told begun and not ended that is no run's that ended. A hide stops at the next batch's edge when one begins; the next turn's takes the rest.
   */
  running(user: string, chat: string): Promise<boolean> | boolean;
  /** Whether the chat waits on something of his to be settled first (an edit RPE heard that no turn has been told yet): the hide does nothing until it is. */
  paused(user: string, chat: string): Promise<boolean> | boolean;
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
  /** How many hides or unhides of each chat go on or wait in its queue. */
  readonly #hiding = new Map<string, number>();
  /** The last failure of each chat's hide, while no later one ended well. */
  readonly #failed = new Map<string, { at: number; words: string }>();

  constructor(deps: HistoryHideDeps) {
    this.#d = deps;
  }

  /**
   * The messages of the chat RPE hid and holds as its own (landed, or with Lumiverse's answer not known): their text is the story's,
   * readable to agents whatever the chat's setting on hidden messages. The readers mark one as RPE's only where Lumiverse holds it hidden.
   */
  async rpeHidden(user: string, chat: string): Promise<Set<string>> {
    const { landed, unlanded } = await hiddenSets(this.#d.db, user, chat);
    return new Set([...landed, ...unlanded]);
  }

  /**
   * Lumiverse's change, as the record follows it. A message shown again is released only in the chat's queue of hide work, behind any
   * hide going on, once a fresh read of the path shows it shown and its hide had landed: an edit heard while a call is out never releases
   * a row whose message Lumiverse then hides.
   */
  async heard(user: string, change: HideHeard): Promise<void> {
    const { db } = this.#d;
    if (change.kind === "message-edited" && change.hidden === false && change.message !== undefined) {
      const message = change.message;
      const chat = change.chat;
      const sets = await hiddenSets(db, user, chat);
      if (!sets.landed.has(message) && !sets.unlanded.has(message)) return;
      const door = this.#d.door();
      if (door === null) return;
      await this.#after(user, chat, false, async () => {
        if (!(await hiddenSets(db, user, chat)).landed.has(message)) return;
        const now = (await door.path(chat, true))?.find((m) => m.id === message);
        if (now === undefined || now.hidden) return;
        await this.#d.writes.run((w) => releaseHidden(w, user, chat, [message], this.#d.now()), "releasing a message he showed again");
      });
    } else if (change.kind === "message-deleted" && change.message !== undefined) {
      const message = change.message;
      await this.#d.writes.run((w) => dropHidden(w, user, change.chat, [message]), "dropping a deleted message's hidden row");
    } else if (change.kind === "chat-forked" && change.from !== undefined && change.ids !== undefined) {
      const { from, ids } = change;
      if ((await hiddenRows(db, user, from)).length === 0) return;
      await this.#d.writes.run((w) => forkHidden(w, user, from, change.chat, ids), "copying a fork's hidden rows");
    } else if (change.kind === "chat-deleted") {
      await this.#d.writes.run((w) => dropChatHidden(w, user, change.chat), "dropping a deleted chat's hidden rows");
    }
  }

  /**
   * One piece of work of a chat after any going on for it. `hide`: a hide or an unhide, which the chat's next turn end leaves to finish and
   * the status names as going on; else a note of what Lumiverse told, kept in the same order.
   */
  #after<T>(user: string, chat: string, hide: boolean, work: () => Promise<T>): Promise<T> {
    const key = `${user}\n${chat}`;
    const before = this.#going.get(key) ?? Promise.resolve();
    if (hide) this.#hiding.set(key, (this.#hiding.get(key) ?? 0) + 1);
    const mine = before.catch(() => undefined).then(work);
    this.#going.set(key, mine);
    void mine
      .catch(() => undefined)
      .finally(() => {
        if (this.#going.get(key) === mine) this.#going.delete(key);
        if (!hide) return;
        const left = (this.#hiding.get(key) ?? 1) - 1;
        if (left > 0) this.#hiding.set(key, left);
        else this.#hiding.delete(key);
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

  /** The record's rows settled against the path: what he showed again released, what had no answer landed or dropped, what is gone dropped. */
  async #settle(user: string, chat: string, plan: Pick<HidePlan, "release" | "confirm" | "retry" | "gone">): Promise<void> {
    if (plan.release.length + plan.confirm.length + plan.retry.length + plan.gone.length === 0) return;
    await this.#d.writes.run(async (w) => {
      await releaseHidden(w, user, chat, plan.release, this.#d.now());
      await landHidden(w, user, chat, plan.confirm, this.#d.now());
      await dropHidden(w, user, chat, [...plan.retry, ...plan.gone]);
    }, "settling the messages RPE hid against the chat as Lumiverse holds it");
  }

  /**
   * After a turn's reply has landed (`turn`: the turn it ended): the chat's old messages hidden as his settings say, what he showed again
   * released. A failure is logged and told; it never throws. Off, nothing is read; while a turn of the chat goes on, or the chat waits on
   * an edit of his to be told, nothing is done.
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
    if (this.#hiding.has(`${user}\n${chat}`)) return;
    await this.#after(user, chat, true, async () => {
      try {
        if (await this.#d.paused(user, chat)) {
          this.#d.log.info("RPE hides none of the chat's old messages in Lumiverse while an edit of his waits to be told to a turn; the next turn's end hides them.", { chat });
          return;
        }
        if (await this.#d.running(user, chat)) throw new RunBegan("a turn of the chat began");
        const path = await door.path(chat, true);
        if (path === null) return;
        const { landed, unlanded, released } = await hiddenSets(this.#d.db, user, chat);
        const texts = hide.by === "tokens" ? await door.texts(chat, path.length) : [];
        const plan = hidePlan({
          path,
          settings: hide,
          anchor: await door.anchor(chat),
          covered: await this.#d.covered(user, chat),
          held: landed,
          unlanded,
          released,
          tokens: (place) => Math.ceil((texts[place] ?? "").length / charsPerToken),
        });
        await this.#settle(user, chat, plan);
        if (plan.hide.length === 0) {
          this.#failed.delete(`${user}\n${chat}`);
          return;
        }
        const places = new Map(path.map((m, i) => [m.id, i] as const));
        const done = await door.setHidden(user, chat, plan.hide, true, hide, {
          before: async (ids) => {
            if (await this.#d.running(user, chat)) throw new RunBegan("a turn of the chat began");
            // His anchor as Lumiverse holds it now: one he set since the plan keeps itself and everything after it shown.
            const anchor = await door.anchor(chat);
            const anchorAt = anchor === null ? undefined : places.get(anchor);
            const going = anchorAt === undefined ? ids : ids.filter((id) => (places.get(id) ?? Number.MAX_SAFE_INTEGER) < anchorAt);
            if (going.length > 0) await this.#d.writes.run((w) => keepHidden(w, user, chat, going, this.#d.now(), turn), "keeping the messages RPE hides");
            return going;
          },
          landed: (ids) => this.#d.writes.run((w) => landHidden(w, user, chat, ids, this.#d.now()), "keeping that Lumiverse hid the messages"),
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
   * Every message RPE hid and holds as its own shown again in Lumiverse, on his word. One the path shows already is settled first: released
   * where Lumiverse had answered RPE hid it (he showed it again himself, and it stays so), its row dropped where no answer had come. Each
   * batch's rows are unlanded before Lumiverse is asked, dropped once it answered, and landed again where it refused, so a lost answer is
   * settled by the next plan and never read as his unhide. What was shown again; throws where a call failed.
   */
  async unhideAll(user: string, chat: string): Promise<{ shown: number; calls: number }> {
    return await this.#after(user, chat, true, async () => {
      const door = this.#d.door();
      if (door === null) throw new HideUnavailable("RPE is not set up for a Lumiverse, so it cannot show the messages it hid.");
      const { hide } = await this.#d.settings(user, chat);
      const path = await door.path(chat, true);
      const { landed, unlanded } = await hiddenSets(this.#d.db, user, chat);
      const shown = new Set((path ?? []).flatMap((m) => (m.hidden ? [] : [m.id])));
      await this.#settle(user, chat, { release: [...landed].filter((id) => shown.has(id)), confirm: [], retry: [...unlanded].filter((id) => shown.has(id)), gone: [] });
      const ids = [...landed, ...unlanded].filter((id) => !shown.has(id));
      try {
        const done = await door.setHidden(user, chat, ids, false, hide, {
          before: (batch) => this.#d.writes.run((w) => unlandHidden(w, user, chat, batch), "keeping that RPE asks Lumiverse to show the messages again"),
          landed: (batch) => this.#d.writes.run((w) => dropHidden(w, user, chat, batch), "dropping the rows of the messages RPE showed again"),
          refused: (batch) => this.#d.writes.run((w) => landHidden(w, user, chat, batch, this.#d.now()), "keeping the messages Lumiverse did not show again"),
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

  /**
   * The hide of the chat as it stands: what RPE holds as hidden (only what Lumiverse answered it hid; a row whose answer never came is
   * neither hidden nor shown again until the next plan settles it), along the path where it is set up for a Lumiverse, and the setting.
   */
  async status(user: string, chat: string): Promise<HideStatus> {
    const { hide } = await this.#d.settings(user, chat);
    const { landed, released } = await hiddenSets(this.#d.db, user, chat);
    const held = [...landed];
    const path = held.length === 0 ? null : await this.#d.door()?.path(chat, false);
    const places = new Map((path ?? []).map((m, i) => [m.id, i] as const));
    const along = held.sort((a, b) => (places.get(a) ?? Number.MAX_SAFE_INTEGER) - (places.get(b) ?? Number.MAX_SAFE_INTEGER));
    const at = (id: string | undefined): HiddenAt | null => (id === undefined ? null : { id, index: places.get(id) ?? null });
    return {
      count: held.length,
      first: at(along[0]),
      last: at(along.at(-1)),
      released: released.size,
      on: hide.by !== "off",
      by: hide.by,
      keep: hide.keep,
      keepTokens: hide.keepTokens,
      coveredOnly: hide.coveredOnly,
      running: this.#hiding.has(`${user}\n${chat}`),
      failed: this.#failed.get(`${user}\n${chat}`) ?? null,
    };
  }
}
