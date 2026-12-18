// The state route group's reads of a value's history and of what stopped applying (plan §4.4 l.309, §14 l.1551): the World page asks
// for the history of any value by turn (a field, a relation, a balance, a quest's stage, a fact's key, a world value, an area item's
// part), every change along the chat's path that wrote it, newest first, a page at a time; and for the changes that no longer apply on
// the swipes now showing. The command line's sandbox asks for a chat's head as one document (the export). All are read from the store
// alone. Every route is a page's: it answers only for the user this RPE belongs to.

import { type Infer, route, RouteError, shape } from "../app";
import { isRecord, type JsonValue } from "../shared/json";
import { ENGINE_VERSION } from "../shared/world";
import { JoinedTurnError, type UserStore } from "../store";
import { valueHistories } from "../store/history";
import type { Turns } from "./lane";

const T = shape.text();
const N = shape.number();
const opt = shape.optional;
const nullable = shape.nullable;

const valueChange = shape.named(
  "ValueChangeShown",
  "One change that wrote a value, as the World page lists a value's history: its id, the turn it is of or stands just before and that turn's number, when it was recorded, its lane and the area holding what it wrote, its operation and values, who made it, how exact, how sure and from where, its report codes, what it left there, whether it wrote the typed value or a fact beside it, and for a fact the turn of the later exact record that settled it.",
  shape.object({
    id: T,
    turn: T,
    n: N,
    at: N,
    lane: shape.oneOf("story", "engine"),
    area: T,
    op: T,
    words: T,
    values: shape.record(shape.json()),
    by: nullable(T),
    precision: nullable(shape.oneOf("exact", "approximate", "vague", "unknown")),
    standing: nullable(shape.oneOf("established", "proposed", "assumed")),
    source: nullable(shape.oneOf("prose", "lore", "author", "gm", "character", "player", "import", "default", "improvised")),
    reports: shape.list(T),
    value: nullable(T),
    kind: shape.oneOf("value", "fact"),
    settledBy: nullable(T),
  }),
);

const valueHistoryReply = shape.named(
  "ValueHistoryReply",
  "The history of one value: the level and part asked for, a page of the changes that wrote it, newest first, and where the next page starts (null at the end).",
  { ...shape.object({ at: T, part: T, items: shape.list(valueChange), next: nullable(T) }), page: true as const },
);

const notAppliedShown = shape.named(
  "NotAppliedShown",
  "A change that no longer applies on the swipes now showing: its id, its turn and that turn's number, its operation, and the codes of why.",
  shape.object({ change: T, turn: T, n: N, op: T, words: T, reason: T }),
);

const notAppliedReply = shape.named(
  "NotAppliedReply",
  "What no longer applies at the chat's head: the earlier reply that shows another swipe than its later turns were made on (null where none does), and each change that stopped applying.",
  shape.object({ reply: nullable(shape.object({ turn: T, n: N })), items: shape.list(notAppliedShown) }),
);

const chatExportReply = shape.named(
  "ChatExportReply",
  "A chat's head as one document: the chat and the world it plays (null where it plays none), the revision in force, the engine that folded it, the run's seed, the clock in minutes since the world's epoch, the world as played (its document) and the engine's state as plain JSON.",
  shape.object({ chat: T, world: nullable(T), revision: T, engine: T, seed: T, clock: N, worldDoc: shape.json(), state: shape.json() }),
);

/** A value of the history as one line of text: a word as it is, anything else as JSON; null where the change took the value off. */
function said(v: unknown): string | null {
  return v === null || v === undefined ? null : typeof v === "string" ? v : JSON.stringify(v);
}

/** A turn asked for in a chat's store: the chat's store (a chat RPE does not hold reads as an untouched one); a turn asked for is one of the chat's, and a joined one is answered as a fact. */
function heldBy(turns: Turns, user: string, chat: string, turn?: string): UserStore {
  const s = turns.store.user(user);
  if (turn !== undefined) {
    const row = s.turn(turn);
    if (row === null || row.chat !== chat) throw new RouteError(404, `Chat ${chat} has no turn ${turn}.`);
    if (row.joined !== null) throw new JoinedTurnError(turn, row.joined);
  }
  return s;
}

/**
 * What the state routes read of a value's history and of what stopped applying, as functions, for the parts of RPE that read them as the World
 * page does (the Assistant's tools): each does what its route did, and the routes call them.
 */
export function stateOps(turns: Turns) {
  return {
    /** The history of one value by turn: every change along the chat's path, at its head or up to a turn, that wrote the part asked for of the level asked for, newest first, a page at a time. */
    async history(user: string, chat: string, ask: { at: string; part: string; turn?: string | undefined; limit?: number | undefined; cursor?: string | undefined }): Promise<Infer<typeof valueHistoryReply>> {
      const env = turns.store.env;
      if (ask.turn === undefined && turns.store.user(user).chat(chat) !== null) {
        await turns.store.projections.ensureReady(user, chat);
      }
      const missed = new Map<string, Set<number>>();
      const all = await turns.store.afar(() => {
        const s = heldBy(turns, user, chat, ask.turn);
        return (valueHistories(s, env, chat, [{ ref: ask.at, part: ask.part }], ask.turn, missed)[0] ?? []).reverse();
      });
      const from = ask.cursor === undefined ? 0 : all.findIndex((w) => String(w.change.id) === ask.cursor) + 1;
      if (ask.cursor !== undefined && from === 0) throw new RouteError(400, "This change is not in the history. Read it again from the start.");
      const items = (ask.limit === undefined ? all.slice(from) : all.slice(from, from + ask.limit)).map((w) => {
        const c = w.change;
        const area = env.areas?.of(c.op)?.area.id ?? "engine";
        return {
          id: String(c.id),
          turn: w.turn ?? "",
          n: w.n,
          at: c.created,
          lane: c.lane,
          area,
          op: c.op,
          words: c.op,
          values: isRecord(c.value) ? c.value : { value: c.value },
          by: c.by,
          precision: c.precision,
          standing: c.standing,
          source: c.source,
          reports: c.reports.map((r) => r.code),
          value: said(w.value),
          kind: w.kind,
          settledBy: w.settledBy,
        };
      });
      const last = from + items.length;
      return { at: ask.at, part: ask.part, items, next: last < all.length ? (items[items.length - 1]?.id ?? null) : null };
    },
    /** What no longer applies at the chat's head on the swipes now showing: each change that stopped applying, and the earlier reply whose swipe the later turns were not made on. */
    async notApplied(user: string, chat: string): Promise<Infer<typeof notAppliedReply>> {
      if (turns.store.user(user).chat(chat) !== null) {
        await turns.store.projections.ensureReady(user, chat);
      }
      return await turns.store.afar(() => {
        const s = heldBy(turns, user, chat);
        const folded = s.projectedHead(chat);
        if (!folded.rebased.length && !folded.notApplied.length) return { reply: null, items: [] };
        const positions = s.projections.placements(chat, folded);
        if (!positions) throw new RouteError(409, "The chat changed while reading its path.");
        const items = folded.notApplied.map(x => ({
          change: String(x.change), turn: x.turn, n: positions.number(x.turn), op: x.op,
          words: x.op, reason: x.reports.map(r => r.code).join(", "),
        }));
        return { reply: positions.reply, items };
      });
    },
  };
}

/** What the state routes read (`stateOps`). */
export type StateOps = ReturnType<typeof stateOps>;

export function stateRoutes(turns: Turns) {
  const ops = stateOps(turns);
  /** The chat's store, as the export reads it. */
  const held = (user: string, chat: string, turn?: string): UserStore => heldBy(turns, user, chat, turn);

  return [
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/state/history",
      access: "page",
      group: "state",
      does: "The history of one value by turn: every change along the chat's path, at its head or up to a turn, that wrote the part asked for of the level asked for (a field, a relation, a balance as `posted`, a quest's stage as `stage` of `track:<id>`, a fact's key, a world value, an area item's part), newest first, a page at a time; each with its turn, lane, who made it, its marks and reports, and for a fact the later exact record that settled it.",
      query: {
        at: shape.field(T, "The level, by its tree ref (`entity:<id>`, `place:<id>`, `world`, `track:<id>`, an area's own ref)."),
        part: shape.field(T, "The part of it: a field's or relation's name, `posted`, `stage`, a fact's key, a world value's key, an area item's part."),
        turn: opt(shape.turnId(), "Read the path up to this turn; the chat's head when left out."),
      },
      paged: { filtered: true },
      reply: valueHistoryReply,
      joined: true,
      handle: ({ user, params, query }) => ops.history(user, params.chat, { ...query, cursor: query.after }),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/state/not-applied",
      access: "page",
      group: "state",
      does: "What no longer applies at the chat's head on the swipes now showing: each change that stopped applying, with its turn and the codes of why, and the earlier reply whose swipe the later turns were not made on.",
      reply: notAppliedReply,
      handle: ({ user, params }) => ops.notApplied(user, params.chat),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/state/export",
      access: "page",
      group: "state",
      does: "A chat's head as one document, for the command line's sandbox to open a scratch copy of the chat from: the world as played, the engine's state as plain JSON, the revision in force, the engine that folded it, the run's seed and the clock. Read from the store alone, nothing is written. It holds everything the engine knows of the chat, secrets included, so it answers the owner's page alone.",
      reply: chatExportReply,
      handle: async ({ user, params }) => {
        if (turns.store.user(user).chat(params.chat) !== null) {
          await turns.store.projections.ensureReady(user, params.chat);
        }
        return await turns.store.afar(() => {
          const s = held(user, params.chat);
          const chat = s.chatOrUntouched(params.chat);
          const { state } = s.projectedHead(params.chat);
          const doc = turns.store.env.worlds(state.world.revision);
          if (doc === undefined) throw new RouteError(404, `The world revision ${state.world.revision} of chat ${params.chat} is not held.`);
          return { chat: chat.id, world: chat.world, revision: state.world.revision, engine: ENGINE_VERSION, seed: chat.seed, clock: state.world.clock, worldDoc: doc as unknown as JsonValue, state: state.world as unknown as JsonValue };
        });
      },
    }),
  ] as const;
}
