// What the player asks for beside his message's words (plan §10.10 "A panel action", App. B `request`,
// R-23): a panel's tap for his next message or one played now, and the composer's depth and swipe
// controls. Each is kept, as data, with the turn that answered it. Until then it waits: one of each kind
// at a time, a new one in its place; listed, and withdrawn while it waits. What waits goes with the next
// turn that answers a new message; a swipe or a regenerate of that turn is told what that turn was, and
// no turn after; a continue is not told it again. A request whose turn was dropped with nothing saved,
// or that the store no longer holds, waits again. Every row carries the user.

import type { PgDb, PgTx } from "../app";
import { liveKind, shape } from "../app";
import type { JsonObject } from "../shared/json";
import { pgTextArray } from "../store/pg-sql";
import type { Writes } from "./kv";

/** What a chat's followers are told when what waits in it changed: how many requests wait now; a page reads them again. */
export const REQUESTS_KIND = liveKind("requests", {
  data: shape.object({ waiting: shape.number() }),
  does: "What waits in the chat, asked for beside the player's words, changed: how many requests wait now; a page reads them again.",
});

/** A request's words as the bound `turn.maxRequestChars` counts them: what was pressed and on what, or the choice and the words typed with it. */
export function requestText(asked: PanelAsk | ComposerAsk): string {
  return "what" in asked ? `${asked.what}${asked.on ?? ""}` : `${asked.choice}${asked.words ?? ""}`;
}

/** A request's kind: a panel's tap, or one of the composer's two controls. */
export type RequestKind = "panel" | "depth" | "swipe";

/** Where a panel's tap was made: a command typed on the previous build's pages plays now, as a chip does. */
export type TapFrom = "palette" | "map" | "panel" | "chip" | "send-now" | "command";

/** What a panel's tap asked: its action and values where it has one, where it came from, and the words of what was pressed and on what. */
export interface PanelAsk {
  action: string | null;
  values: JsonObject;
  from: TapFrom;
  what: string;
  on: string | null;
}

/** What a composer control asked: the choice made, as its choices file names it, and any words typed with it. */
export interface ComposerAsk {
  choice: string;
  words: string | null;
}

/** One request as kept. */
export interface RequestRecord {
  id: string;
  chat: string;
  kind: RequestKind;
  asked: PanelAsk | ComposerAsk;
  /** Played now, as a message of its own, rather than with the next message. */
  played: boolean;
  /** The message it was sent as, where it was played now; null otherwise. */
  message: string | null;
  /** The turn it is kept with; null while it waits. */
  turn: string | null;
  at: number;
}

/**
 * Where the feedback typed in Lumiverse's regenerate dialog stands (R-198): told apart from the prompt at the turn's start, with no word of the
 * breakdown on it yet; confirmed by the breakdown; corrected by it where it disagreed; or completed from it where the start had no earlier
 * prompt to compare with.
 */
export type FeedbackSettled = "start" | "confirmed" | "corrected" | "completed";

/** The feedback a swipe or a regenerate was asked with, as a turn's asked lines give it: its words, when they were kept, and where they stand. */
export interface FeedbackAsked {
  feedback: { text: string; at: number; settled: FeedbackSettled };
}

/** What a turn's route lists as asked beside his words: each request kept with it, and the feedback typed in Lumiverse's regenerate dialog. */
export interface AskedLine extends Omit<RequestRecord, "kind" | "asked"> {
  kind: RequestKind | "feedback";
  asked: PanelAsk | ComposerAsk | FeedbackAsked;
}

interface RequestRow {
  id: string;
  chat: string;
  kind: string;
  asked: string;
  played: number;
  message: string | null;
  turn: string | null;
  at: number;
}

const recordOf = (r: RequestRow): RequestRecord => ({ id: r.id, chat: r.chat, kind: r.kind as RequestKind, asked: JSON.parse(r.asked) as PanelAsk | ComposerAsk, played: r.played === 1, message: r.message, turn: r.turn, at: r.at });

/** A request waits while it is kept with no turn, or with one dropped with nothing saved, or one the store no longer holds. */
const WAITS = '(r.turn IS NULL OR NOT EXISTS (SELECT 1 FROM turn t WHERE t."user" = r."user" AND t.id = r.turn AND t.status <> \'dropped\'))';

/** A request was told to a turn (`request_told`): one that waits, or a press only carried from the previous build, was not. */
const TOLD = 'EXISTS (SELECT 1 FROM request_told t WHERE t."user" = r."user" AND t.request = r.id)';

/** What withdrawing a request came to: withdrawn; kept with a turn already, which it names; or no such request of the chat's. */
export type Withdrawn = { withdrawn: true } | { kept: string } | null;

/** A request carried onto a given turn (the migration's writer, PlanCarry). */
export interface CarriedRequest {
  id: string;
  kind: RequestKind;
  asked: PanelAsk | ComposerAsk;
  played: boolean;
  message: string | null;
  at: number;
}

export class Requests {
  constructor(
    private readonly db: PgDb,
    private readonly writes: Writes,
    /** Told whenever what waits in a chat changed, with how many wait now: the chat's followers are told on the live hub. */
    private readonly told: (chat: string, waiting: number) => void,
  ) {}

  /** Tells the chat's followers that what waits in it changed. */
  async changed(user: string, chat: string): Promise<void> {
    this.told(chat, (await this.waiting(user, chat)).length);
  }

  /** What waits in the chat for the next message, oldest first: a tap played now as his message is not listed, though its turn is told it. */
  async waiting(user: string, chat: string): Promise<RequestRecord[]> {
    return (await this.#pending(user, chat)).filter((r) => !r.played);
  }

  /** What the chat's next turn that answers a new message is told, oldest first: what waits, and each tap played now as his message. */
  async #pending(user: string, chat: string): Promise<RequestRecord[]> {
    return (await this.db.all<RequestRow>(`SELECT r.* FROM request r WHERE r."user" = $1 AND r.chat = $2 AND ${WAITS} ORDER BY r.at, r.id`, [user, chat])).map(recordOf);
  }

  /**
   * Holds a request: it waits for the next turn that answers a new message, in place of one of its kind that waited. One played now
   * as his message (`played`, with the message it was sent as) replaces nothing, and is told to the turn that answers it.
   */
  async hold(user: string, chat: string, ask: { kind: RequestKind; asked: PanelAsk | ComposerAsk; played?: boolean; message?: string | null }, at: number): Promise<RequestRecord> {
    const request: RequestRecord = { id: crypto.randomUUID(), chat, kind: ask.kind, asked: ask.asked, played: ask.played === true, message: ask.message ?? null, turn: null, at };
    await this.writes.run(async (db) => await holdIn(db, user, request), "holding what you asked for");
    await this.changed(user, chat);
    return request;
  }

  /**
   * The panel's presses of an action that a turn of the chat's path was told and none of its turns there answered, and he did not drop,
   * oldest first: `path`, the turns the chat's path holds now (one whose run goes on left out, for it may still act). A swipe of the
   * turn shown in its place follows: a press is read by the attempt the path holds.
   */
  async notCarried(user: string, chat: string, path: readonly string[]): Promise<RequestRecord[]> {
    if (path.length === 0) return [];
    const arr = pgTextArray("$3");
    return (await this.db.all<RequestRow>(
      `SELECT r.* FROM request r WHERE r."user" = $1 AND r.chat = $2 AND r.kind = 'panel' AND (r.asked::jsonb)->>'action' IS NOT NULL AND r.dropped = 0 AND EXISTS (SELECT 1 FROM request_told t WHERE t."user" = r."user" AND t.request = r.id AND t.turn = ANY(${arr})) AND NOT EXISTS (SELECT 1 FROM request_told t WHERE t."user" = r."user" AND t.request = r.id AND t.answered = 1 AND t.turn = ANY(${arr})) ORDER BY r.at, r.id`,
      [user, chat, JSON.stringify(path)],
    )).map(recordOf);
  }

  /** Drops a panel's press told to a turn: it is shown no more as not carried out, nor owed by a run of a turn told it. False where the chat holds no such press. */
  async drop(user: string, chat: string, id: string): Promise<boolean> {
    const dropped = await this.writes.run(
      async (db) => (await db.run(`UPDATE request SET dropped = 1 WHERE "user" = $1 AND id IN (SELECT r.id FROM request r WHERE r."user" = $1 AND r.chat = $2 AND r.id = $3 AND r.kind = 'panel' AND r.dropped = 0 AND ${TOLD})`, [user, chat, id])).changes > 0,
      "dropping a press a turn did not carry out",
    );
    if (dropped) await this.changed(user, chat);
    return dropped;
  }

  /**
   * A panel's press told to a turn, held again for his next message: the press is dropped, and a new one asking the same waits in
   * place of any press that waited. Null where the chat holds no such press.
   */
  async again(user: string, chat: string, id: string, at: number): Promise<RequestRecord | null> {
    const request = await this.writes.run(async (db): Promise<RequestRecord | null> => {
      const row = await db.get<RequestRow>(`SELECT r.* FROM request r WHERE r."user" = $1 AND r.chat = $2 AND r.id = $3 AND r.kind = 'panel' AND r.dropped = 0 AND ${TOLD}`, [user, chat, id]);
      if (row === null) return null;
      await db.run('UPDATE request SET dropped = 1 WHERE "user" = $1 AND id = $2', [user, id]);
      const again: RequestRecord = { id: crypto.randomUUID(), chat, kind: "panel", asked: recordOf(row).asked, played: false, message: null, turn: null, at };
      await holdIn(db, user, again);
      return again;
    }, "holding a press again for your next message");
    if (request !== null) await this.changed(user, chat);
    return request;
  }

  /** A request that waits, sent now as his message (`message`): it waits no more, and is told to the turn that answers that message; null when none such waits. */
  async played(user: string, chat: string, id: string, message: string): Promise<RequestRecord | null> {
    const sent = await this.writes.run(async (db) => {
      await db.run(`UPDATE request SET played = 1, message = $1, turn = NULL WHERE "user" = $2 AND id IN (SELECT r.id FROM request r WHERE r."user" = $2 AND r.chat = $3 AND r.id = $4 AND r.played = 0 AND ${WAITS})`, [message, user, chat, id]);
      return await db.get<RequestRow>('SELECT r.* FROM request r WHERE r."user" = $1 AND r.chat = $2 AND r.id = $3 AND r.played = 1 AND r.message IS NOT DISTINCT FROM $4', [user, chat, id, message]);
    }, "sending what you asked for as your message");
    if (sent === null) return null;
    await this.changed(user, chat);
    return recordOf(sent);
  }

  /** Withdraws a request that waits; one kept with a turn stays, and the answer names the turn. */
  async withdraw(user: string, chat: string, id: string): Promise<Withdrawn> {
    const out = await this.writes.run(async (db): Promise<Withdrawn> => {
      const row = await db.get<RequestRow & { waits: boolean }>(`SELECT r.*, (${WAITS}) AS waits FROM request r WHERE r."user" = $1 AND r.chat = $2 AND r.id = $3`, [user, chat, id]);
      if (row === null) return null;
      if (!row.waits && row.turn !== null) return { kept: row.turn };
      await db.run('DELETE FROM request WHERE "user" = $1 AND id = $2', [user, id]);
      return { withdrawn: true };
    }, "withdrawing what you asked for");
    if (out !== null && "withdrawn" in out) await this.changed(user, chat);
    return out;
  }

  /** The requests kept with a turn, oldest first, and those played as its message. */
  async ofTurn(user: string, turn: string, message: string | null): Promise<RequestRecord[]> {
    return (await this.db.all<RequestRow>(
      'SELECT r.* FROM request r WHERE r."user" = $1 AND (r.turn = $2 OR (r.played = 1 AND $3::text IS NOT NULL AND r.message = $3)) ORDER BY r.at, r.id',
      [user, turn, message],
    )).map(recordOf);
  }

  /**
   * What a turn is told: one that answers a new message (`attempts` null), what waits in the chat but a swipe's mode, which waits for the
   * next swipe; a swipe or a regenerate, which answers the message its earlier attempts answered (`attempts`), what they were told but
   * the mode of an earlier swipe, and the swipe's mode that waits, asked for this attempt.
   */
  async forTurn(user: string, chat: string, attempts: readonly string[] | null): Promise<RequestRecord[]> {
    const waiting = await this.#pending(user, chat);
    if (attempts === null) return waiting.filter((r) => r.kind !== "swipe");
    const told = (await this.db.all<RequestRow>(
      `SELECT r.* FROM request r WHERE r."user" = $1 AND r.chat = $2 AND r.turn = ANY(${pgTextArray("$3")}) ORDER BY r.at, r.id`,
      [user, chat, JSON.stringify(attempts)],
    )).map(recordOf);
    return [...told.filter((r) => r.kind !== "swipe"), ...waiting.filter((r) => r.kind === "swipe")];
  }

  /**
   * Keeps what a turn was told with it, inside the caller's write: each request that waits, or whose turn no longer stands, is now its;
   * and each request told, one an earlier attempt of the same message holds included, is told to this turn (`request_told`), not yet
   * answered by it.
   */
  async tell(into: PgTx, user: string, ids: readonly string[], turn: string): Promise<void> {
    if (ids.length === 0) return;
    const json = JSON.stringify(ids);
    await into.run(`UPDATE request SET turn = $1 WHERE "user" = $2 AND id IN (SELECT r.id FROM request r WHERE r."user" = $2 AND r.id = ANY(${pgTextArray("$3")}) AND ${WAITS})`, [turn, user, json]);
    await into.run(`INSERT INTO request_told ("user", request, turn) SELECT $1, value, $2 FROM jsonb_array_elements_text(($3::text)::jsonb) AS t(value) ON CONFLICT ("user", request, turn) DO NOTHING`, [user, turn, json]);
  }

  /**
   * Keeps, inside the caller's write, that an `act` of one of `actions` (the world's action ids, as a call named them) reached the
   * engine in `turn`: each panel's press of one of them told to the turn is answered by it, carried out or refused with the world's
   * reason. Ids are compared as the world keeps them, without regard to case.
   */
  async answer(into: PgTx, user: string, turn: string, actions: readonly string[]): Promise<void> {
    if (actions.length === 0) return;
    await into.run(
      `UPDATE request_told SET answered = 1 WHERE "user" = $1 AND turn = $2 AND request IN (SELECT r.id FROM request r WHERE r."user" = $1 AND r.kind = 'panel' AND lower((r.asked::jsonb)->>'action') = ANY(ARRAY(SELECT lower(jsonb_array_elements_text(($3::text)::jsonb)))))`,
      [user, turn, JSON.stringify(actions)],
    );
  }

  /** The panel's presses of an action told to `turn` that no `act` of the turn answered and he did not drop, oldest first. */
  async unanswered(user: string, turn: string): Promise<RequestRecord[]> {
    return (await this.db.all<RequestRow>(
      'SELECT r.* FROM request_told t JOIN request r ON r."user" = t."user" AND r.id = t.request WHERE t."user" = $1 AND t.turn = $2 AND t.answered = 0 AND r.kind = \'panel\' AND (r.asked::jsonb)->>\'action\' IS NOT NULL AND r.dropped = 0 ORDER BY r.at, r.id',
      [user, turn],
    )).map(recordOf);
  }

  /** The panel's presses of an action told to `turn` that he did not drop, answered or not, oldest first: what `pass_time` reads a skip's press from. */
  async pressesTold(user: string, turn: string): Promise<RequestRecord[]> {
    return (await this.db.all<RequestRow>(
      'SELECT r.* FROM request_told t JOIN request r ON r."user" = t."user" AND r.id = t.request WHERE t."user" = $1 AND t.turn = $2 AND r.kind = \'panel\' AND (r.asked::jsonb)->>\'action\' IS NOT NULL AND r.dropped = 0 ORDER BY r.at, r.id',
      [user, turn],
    )).map(recordOf);
  }
}

/** A request held, inside the caller's write: one that waits replaces one of its kind that waited; one played now replaces nothing. */
async function holdIn(db: PgTx, user: string, request: RequestRecord): Promise<void> {
  if (!request.played) {
    await db.run(`DELETE FROM request WHERE "user" = $1 AND chat = $2 AND kind = $3 AND played = 0 AND id IN (SELECT r.id FROM request r WHERE r."user" = $1 AND r.chat = $2 AND ${WAITS})`, [user, request.chat, request.kind]);
  }
  await db.run('INSERT INTO request ("user", id, chat, kind, asked, played, message, turn, at) VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, $8)', [user, request.id, request.chat, request.kind, JSON.stringify(request.asked), request.played ? 1 : 0, request.message, request.at]);
}

/** The carrier's writer (PlanCarry): a request put onto a given turn, inside the carrier's own write; told to no turn after it. */
export async function carryRequest(into: PgTx, user: string, chat: string, turn: string, r: CarriedRequest): Promise<void> {
  await into.run('INSERT INTO request ("user", id, chat, kind, asked, played, message, turn, at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT ("user", id) DO UPDATE SET chat = EXCLUDED.chat, kind = EXCLUDED.kind, asked = EXCLUDED.asked, played = EXCLUDED.played, message = EXCLUDED.message, turn = EXCLUDED.turn, at = EXCLUDED.at', [user, r.id, chat, r.kind, JSON.stringify(r.asked), r.played ? 1 : 0, r.message, turn, r.at]);
}

/**
 * Drops, inside the caller's write, what the store's removals leave of the user's requests: one kept with a turn the store no longer
 * holds, and one in a chat the store no longer holds.
 */
export async function dropLeftoverRequests(into: PgTx, user: string): Promise<void> {
  await into.run('DELETE FROM request WHERE "user" = $1 AND turn IS NOT NULL AND NOT EXISTS (SELECT 1 FROM turn t WHERE t."user" = request."user" AND t.id = request.turn)', [user]);
  await into.run('DELETE FROM request WHERE "user" = $1 AND NOT EXISTS (SELECT 1 FROM chat c WHERE c."user" = request."user" AND c.id = request.chat)', [user]);
}
