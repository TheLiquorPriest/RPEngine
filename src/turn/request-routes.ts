// The routes of what the player asks for beside his words (`requests.ts`; plan §10.10, §14): what waits
// in a chat, listed; a composer control's ask held for the next message; one that waits, withdrawn; a
// press a turn was told and did not carry out, held again for the next message or dropped; and what a
// turn was told and keeps. A panel's tap is held by the panel's own route. An ask longer than
// `turn.maxRequestChars` is not kept, and each refusal is said in the words of `.prompts/request-answers.md`.

import { openingThread } from "../app/presses";
import { loadGuidance } from "../app/guidance";
import { route, RouteError } from "../app";
import { JoinedTurnError } from "../store";
import type { Turns } from "./lane";
import { requestText } from "./requests";
import { turnSettings } from "./settings";
import { requestAsk, requestDroppedReply, requestHeldReply, requestsReply, requestWithdrawnReply } from "./shapes";
import { NO_SESSION } from "./turns";

/** The prompt part the request routes answer in. */
export const REQUEST_ANSWERS = "request-answers";

/** A composer control's ask for the next message: its kind, the choice made, and the words typed with it (none: null). */
export interface ComposerAsk {
  kind: "depth" | "swipe";
  choice: string;
  words?: string | null | undefined;
}

/**
 * What the request routes do, as functions, for the parts of RPE that hold and let go what the player asks for beside his words as the
 * page does (the Assistant's tools): each does what its route did, in the words of the request answers in force for the chat, and the
 * routes call them.
 */
export function requestOps(turns: Turns) {
  /** A refusal in the words of the request answers in force for the chat; its name alone where the part has no such line. */
  const refused = async (user: string, chat: string, status: number, name: string, fields: Record<string, string | number>): Promise<never> => {
    const part = await loadGuidance(turns.files, { user, chat, session: NO_SESSION }).part(REQUEST_ANSWERS);
    throw new RouteError(status, (part?.format === "lines" ? part.line(name, fields) : undefined) ?? name);
  };
  return {
    /** What waits in a chat for the next message, asked for beside his words: each request with its kind, what was asked and when. */
    waiting: (user: string, chat: string) => ({ requests: turns.requests.waiting(user, chat) }),
    /** Holds a composer control's ask (depth or swipe) for the next message, in place of one of its kind that waited; one longer than turn.maxRequestChars is not kept (413). */
    hold: async (user: string, chat: string, body: ComposerAsk) => {
      const words = typeof body.words === "string" && body.words.trim() !== "" ? body.words : null;
      const asked = { choice: body.choice, words };
      const { requestsTextMost } = await turnSettings(turns.files, { user, chat, session: NO_SESSION }, turns.env.log);
      const length = requestText(asked).length;
      if (length > requestsTextMost) await refused(user, chat, 413, "too_long", { length, most: requestsTextMost });
      return { request: await turns.requests.hold(user, chat, { kind: body.kind, asked }, Date.now()) };
    },
    /** Withdraws a request that waits; one kept with a turn already stays, and the answer names the turn (409). */
    withdraw: async (user: string, chat: string, request: string) => {
      const out = await turns.requests.withdraw(user, chat, request);
      if (out === null) return await refused(user, chat, 404, "not_found", { request });
      if ("kept" in out) return await refused(user, chat, 409, "kept", { turn: out.kept });
      return out;
    },
    /** Holds a panel's press a turn was told and did not carry out again for the next message, in place of a press that waited; the press told is dropped. */
    again: async (user: string, chat: string, request: string) => {
      const held = await turns.requests.again(user, chat, request, Date.now());
      if (held === null) return await refused(user, chat, 404, "not_told", { request });
      return { request: held };
    },
    /** Drops a panel's press a turn was told and did not carry out: it is shown no more, nor owed by a run of a turn told it. */
    drop: async (user: string, chat: string, request: string) => {
      if (!(await turns.requests.drop(user, chat, request))) return await refused(user, chat, 404, "not_told", { request });
      return { dropped: true as const };
    },
  };
}

/** What the request routes do (`requestOps`). */
export type RequestOps = ReturnType<typeof requestOps>;

export function requestRoutes(turns: Turns) {
  const ops = requestOps(turns);
  const play = turns.playOwner;
  return [
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/requests",
      access: "page",
      group: "chats",
      does: "What waits in a chat for the next message, asked for beside his words: each request with its kind, what was asked and when.",
      reply: requestsReply,
      handle: ({ user, params }) => ops.waiting(user, params.chat),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/requests",
      access: "page",
      group: "chats",
      does: "Holds a composer control's ask (depth or swipe) for the next message, in place of one of its kind that waited; one longer than turn.maxRequestChars is not kept, and the answer says so.",
      body: requestAsk,
      reply: requestHeldReply,
      ...(play && { takesChat: false }),
      handle: call => {
        const { user, params, body } = call;
        const take = () => ops.hold(user, params.chat, body);
        return play ? openingThread(call, () => play.hold(call.auth, params.chat, call.signal, take)) : take();
      },
    }),
    route({
      method: "DELETE",
      path: "/api/v1/chats/:chat/requests/:request",
      access: "page",
      group: "chats",
      does: "Withdraws a request that waits; one kept with a turn already stays, and the answer names the turn.",
      reply: requestWithdrawnReply,
      handle: ({ user, params }) => ops.withdraw(user, params.chat, params.request),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/requests/:request/again",
      access: "page",
      group: "chats",
      does: "Holds a panel's press a turn was told and did not carry out again for the next message, in place of a press that waited; the press told is dropped.",
      reply: requestHeldReply,
      handle: ({ user, params }) => ops.again(user, params.chat, params.request),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/requests/:request/drop",
      access: "page",
      group: "chats",
      does: "Drops a panel's press a turn was told and did not carry out: it is shown no more, nor owed by a run of a turn told it.",
      reply: requestDroppedReply,
      handle: ({ user, params }) => ops.drop(user, params.chat, params.request),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/turns/:turn/requests",
      access: "page",
      group: "turns",
      does: "What a turn was told beside his words and keeps, and what was played as its message.",
      reply: requestsReply,
      joined: true,
      handle: ({ user, params }) => {
        const store = turns.store.user(user);
        const row = store.turn(params.turn);
        if (row === null || row.chat !== params.chat) throw new RouteError(404, `Chat ${params.chat} has no turn ${params.turn}.`);
        if (row.joined !== null) throw new JoinedTurnError(params.turn, row.joined);
        return { requests: turns.requests.ofTurn(user, row.id, row.message) };
      },
    }),
  ] as const;
}
