// The routes of a character's session on its sheet (build 4: the sheet's session on the server), as the generated client has them: the
// session as `GET /api/v1/chats/:chat/cast/:character/session` answers it, and the profile it runs on set through `PUT …/session/profile`.
// The pages name the session's shapes by these names and call its routes through `sheetCall`, which is the client's own typed call.

import type { CastSession, CastSessionState, StretchStatus as GeneratedStretchStatus } from "../../shared/api";
import type { Answer, CallOptions, RpeClient } from "../client";

/** Where a session stands: the five states of a standing session, a parked character's (resting), and none opened yet. */
export type SessionState = CastSessionState;

/** How a stretch of a session ended, or that it is at work. */
export type StretchStatus = GeneratedStretchStatus;

/** A character's session as the sheet shows it: the session that plays it, where it stands, its window, what waits for it, its last work, its settings, and the profiles it may run on. */
export type SessionReply = CastSession;

/** The session's routes. */
type SessionRoute = "GET /api/v1/chats/:chat/cast/:character/session" | "PUT /api/v1/chats/:chat/cast/:character/session/profile";

/** Calls a route of the session through the client. */
export function sheetCall<K extends SessionRoute>(client: Pick<RpeClient, "call">, key: K, params: { chat: string; character: string }, options: CallOptions<K> = {}): Promise<Answer<K>> {
  return client.call(key, params, options);
}
