// The routes of a character's session on its sheet (build 4: the sheet's session on the server, 4.8), with the shapes their plan gives
// them, for the Cast page and its session panel. The typed client is made from the routes; until these two are in it, the pages call them
// through `sheetCall`, the one place the client is asked untyped. Once they are in the generated client, `SessionReply` becomes the
// generated one of the same meaning, `sheetCall` becomes `client.call`, and this file goes.

import type { OffscreenMode } from "../../shared/api";
import type { RpeClient } from "../client";

/** Where a session stands: the five states of a standing session, a parked character's (resting), and none opened yet. */
export type SessionState = "idle" | "working" | "waiting" | "listening" | "paused" | "resting" | "not opened";

/** How a stretch of a session ended, or that it is at work. */
export type StretchStatus = "working" | "done" | "asked" | "limit" | "stopped" | "failed" | "cut";

/** A character's session as the sheet shows it: the session that plays it, where it stands, its window, what waits for it, its last work, its settings, and the profiles it may run on. */
export interface SessionReply {
  /** `character:<id>`, or `ensemble:<key>` for a supporting character's group. */
  key: string;
  definition: string;
  tier: string | null;
  lane: string | null;
  state: SessionState;
  window: { tokens: number; of: number | null } | null;
  inbox: { words: number; payloads: number };
  last: { stretch: string; turn: string; job: string | null; status: StretchStatus; began: number; ended: number | null; calls: number; tokensIn: number; tokensOut: number; text: string } | null;
  settings: { profile: string | null; line: boolean; offscreen: OffscreenMode | null; group: string | null; parked: boolean };
  profiles: string[];
}

interface Shape<B, R> {
  body: B;
  reply: R;
}

/** The session's routes as their plan gives them. */
export interface SessionRoutes {
  "GET /api/v1/chats/:chat/cast/:character/session": Shape<undefined, SessionReply>;
  "PUT /api/v1/chats/:chat/cast/:character/session/profile": Shape<{ profile: string | null }, SessionReply>;
}

type Untyped = (key: string, params: Readonly<Record<string, string>>, options?: { body?: unknown }) => Promise<unknown>;

/** Calls a route of the session through the client's own request, by the shapes above. */
export function sheetCall<K extends keyof SessionRoutes>(client: Pick<RpeClient, "call">, key: K, params: { chat: string; character: string }, options: { body?: SessionRoutes[K]["body"] } = {}): Promise<SessionRoutes[K]["reply"]> {
  return (client.call as unknown as Untyped)(key, params, options) as Promise<SessionRoutes[K]["reply"]>;
}
