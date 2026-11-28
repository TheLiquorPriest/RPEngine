// Messages hidden in Lumiverse, or shown again, by RPE (plan 3.2.1 item 11; one of the writes `writes.ts` lists): Lumiverse's own
// route `POST /api/v1/chats/:chatId/messages/bulk-hide` `{message_ids, hidden}` (`routes/chats.routes.ts:837-858`) asked as the
// signed-in user, so Lumiverse's own checks and events go with it. Its service (`bulkSetHidden`, `services/chats.service.ts:3089`)
// takes at most 500 ids a call, sets `extra.hidden` (or takes it out) on each message of the chat it finds, every swipe alike, in one
// transaction; hiding the chat's `context_history_anchor_message_id` clears that mark (`:3119-3125`), which is the caller's to keep off
// (the plan never names the anchor or anything after it). Nothing else of a message or a chat is written.
//
// Paced: Lumiverse tells each message it changed as one `MESSAGE_EDITED`, the whole message in it (its swipes and `extra`), all of a
// call's at once on every socket of the user (`ws/bus.ts:502-529`), and closes a socket whose unsent frames pass 8 MiB with 1013
// "WebSocket subscriber too slow" (`ws/transport.ts:4`, `ws/bus.ts:85-97`). So the ids go in batches (`HidePace.batch`, at most 500:
// Lumiverse refuses more, so a larger value means nothing), with a pause between calls (`HidePace.pauseMs`) in which the user's sockets
// (RPE's event socket, his own pages) read what the call told. After every call, whatever its outcome, what the door's reads held of
// the chat is let go of, so what RPE reads next is Lumiverse as it stands, never what its events said or failed to say.

import { isRecord } from "../../shared/json";
import type { LumiverseReads } from "./reads";
import { LumiverseError, type LumiverseSession } from "./session";

/** The most ids Lumiverse takes in one call (`bulkSetHidden`: "Maximum 500 messages per batch"). */
export const BULK_HIDE_MOST = 500;

/** How the ids go: how many a call (whole, from 1; past `BULK_HIDE_MOST` it is `BULK_HIDE_MOST`), and the milliseconds between two calls. */
export interface HidePace {
  batch: number;
  pauseMs: number;
}

/** What the caller does around each call: its own record of the marks is written before Lumiverse is asked, and taken back where Lumiverse refused. */
export interface HideSteps {
  /**
   * Before a call, the ids it would name. It may give back the ids the call is to name instead (fewer of them: the caller learned
   * since the plan that some must not go, as a history anchor he set meanwhile); none left, no call is made.
   */
  before?(ids: readonly string[]): Promise<readonly string[] | void>;
  /** Lumiverse answered the call and changed those of its messages it found: the ids it named. */
  landed?(ids: readonly string[]): Promise<void>;
  /** Lumiverse refused the call and changed nothing (it answered 4xx, or RPE's session refused it before it was asked): the ids it named. */
  refused?(ids: readonly string[]): Promise<void>;
}

/** What the calls did: how many were made, how many ids went, and how many messages Lumiverse said it changed. */
export interface HideDone {
  calls: number;
  sent: number;
  updated: number;
}

/** A call that failed, with what had landed before it: the calls made, and the ids that went in calls Lumiverse answered. */
export class HideFailed extends Error {
  constructor(
    message: string,
    readonly done: HideDone,
    /** Whether Lumiverse refused the failed call, so it changed nothing; false where what it did is not known (no answer came, or it failed answering). */
    readonly refused: boolean,
  ) {
    super(message);
    this.name = "HideFailed";
  }
}

export interface HideDeps {
  session: LumiverseSession;
  /** The door's reads: what they hold of the chat is let go of after each call. */
  reads: Pick<LumiverseReads, "dropChat">;
  /** The user RPE belongs to: the only one it writes for. */
  user: string;
  sleep(ms: number): Promise<void>;
}

export interface Hide {
  /**
   * The messages `ids` of the chat hidden (`hidden` true) or shown again, `pace.batch` a call, `pace.pauseMs` between calls, in the order
   * given. Throws `HideFailed` at the first call that fails, naming what landed before it; the calls after it are not made.
   */
  setHidden(user: string, chat: string, ids: readonly string[], hidden: boolean, pace: HidePace, steps?: HideSteps): Promise<HideDone>;
}

const enc = encodeURIComponent;

/** The words Lumiverse's answer carries, after a colon. */
function said(text: string): string {
  try {
    const body: unknown = JSON.parse(text);
    return isRecord(body) && typeof body.error === "string" ? `: ${body.error}` : "";
  } catch {
    return "";
  }
}

/** The batch a pace names: a whole number from 1 to `BULK_HIDE_MOST`. */
export function batchOf(pace: HidePace): number {
  return Math.min(BULK_HIDE_MOST, Math.max(1, Math.floor(Number.isFinite(pace.batch) ? pace.batch : BULK_HIDE_MOST)));
}

export function createHide(deps: HideDeps): Hide {
  return {
    async setHidden(user, chat, ids, hidden, pace, steps = {}) {
      if (user !== deps.user) throw new Error("RPE writes to Lumiverse for the user it belongs to alone.");
      const size = batchOf(pace);
      const pause = Math.max(0, Number.isFinite(pace.pauseMs) ? pace.pauseMs : 0);
      const path = `/api/v1/chats/${enc(chat)}/messages/bulk-hide`;
      const done: HideDone = { calls: 0, sent: 0, updated: 0 };
      const what = hidden ? "hide" : "show again";
      for (let at = 0; at < ids.length; at += size) {
        if (at > 0 && pause > 0) await deps.sleep(pause);
        const planned = ids.slice(at, at + size);
        const batch = (await steps.before?.(planned)) ?? planned;
        if (batch.length === 0) continue;
        let status: number;
        let text: string;
        try {
          done.calls++;
          const res = await deps.session.request("POST", path, { message_ids: batch, hidden });
          status = res.status;
          text = await res.text();
        } catch (error) {
          deps.reads.dropChat(chat);
          // RPE's session refused it before Lumiverse was asked, or Lumiverse refused it (403): nothing changed. Else no answer came, and what Lumiverse did is not known.
          const refused = error instanceof LumiverseError && (error.problem === "lost" || error.problem === "signed-out" || error.problem === "refused" || error.problem === "locked");
          if (refused) await steps.refused?.(batch);
          throw new HideFailed(`RPE could not ${what} ${batch.length} message${batch.length === 1 ? "" : "s"} of the chat in Lumiverse: ${error instanceof Error ? error.message : String(error)}`, { ...done }, refused);
        }
        deps.reads.dropChat(chat);
        if (status !== 200) {
          // A 4xx is Lumiverse refusing the call before its transaction (a bad body, no such chat, past 500); a 5xx may come after it.
          const refused = status >= 400 && status < 500;
          if (refused) await steps.refused?.(batch);
          throw new HideFailed(`Lumiverse answered ${status} when RPE asked it to ${what} ${batch.length} message${batch.length === 1 ? "" : "s"} of the chat${said(text)}.`, { ...done }, refused);
        }
        let updated = 0;
        try {
          const body: unknown = JSON.parse(text);
          if (isRecord(body) && typeof body.updated === "number") updated = body.updated;
        } catch {
          // Lumiverse answered 200: the call landed, whatever its body says.
        }
        done.sent += batch.length;
        done.updated += updated;
        await steps.landed?.(batch);
      }
      return done;
    },
  };
}
