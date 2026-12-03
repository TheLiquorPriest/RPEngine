// The routes of a character's sheet and its session (build 4: the cast record's new parts and the sheet's settings, 4.3; the sheet's
// session on the server, 4.8), with the shapes their plan gives them, for the Cast page and its session panel. The typed client is made
// from the routes; until these are in it, the pages call them through `sheetCall`, the one place the client is asked untyped. Once the
// routes are in the generated client, each type here becomes the generated one of the same meaning and `sheetCall` becomes `client.call`.

import type { BaseAsk, BaseDocument, CastEditedReply, CastingAsk, CastingRow, CastMemberRow, CastReply, CastRole, CharacterReply, EntryRow, JoinedAnswer } from "../../shared/api";
import type { RpeClient } from "../client";

/** How a character is played off-screen: by its own session in a scene, told in a few lines, by the engine's step alone, or not at all. */
export type OffscreenMode = "played" | "told" | "engine" | "off";
export const OFFSCREEN_MODES: readonly OffscreenMode[] = ["played", "told", "engine", "off"];

/** Where a session stands: the five states of a standing session, a parked character's (resting), and none opened yet. */
export type SessionState = "idle" | "working" | "waiting" | "listening" | "paused" | "resting" | "not opened";

/** How a stretch of a session ended, or that it is at work. */
export type StretchStatus = "working" | "done" | "asked" | "limit" | "stopped" | "failed" | "cut";

/** The sheet's own settings of a character, outside turns: trusted to answer as the reply (`line`), and how it is played off-screen (null: as its casting's dial). */
export interface SheetSettings {
  line: boolean;
  offscreen: OffscreenMode | null;
}

/** A character's session as the sheet shows it: the session that plays it, where it stands, its window, what waits for it, its last work, its settings, and the profiles it may run on. */
export interface SessionReply {
  /** `character:<id>`, or `ensemble:<slug>` for a supporting character's group. */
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

/** A casting in force, with its group (a supporting character's ensemble) and whether it is parked. */
export type SheetCastingRow = CastingRow & { group?: string | null; parked?: boolean };
export type SheetMemberRow = Omit<CastMemberRow, "casting"> & { casting: SheetCastingRow | null };
export type SheetCastReply = Omit<CastReply, "characters"> & { characters: SheetMemberRow[] };

/** The base's documents: the four of today, how they look, and lines of their own. */
export type SheetBaseDocument = BaseDocument | "appearance" | "lines";
export type SheetBaseAsk = BaseAsk & { appearance?: string; lines?: string };

/** A note kept on a character: an entry of its record of the part `note`, its fields `text` and `about`. */
export type NoteRow = EntryRow;

/** A character's whole record with the sheet's parts: the base's two new documents and the notes kept on it. */
export type SheetCharacterReply = Omit<CharacterReply, "character" | "base" | "now"> & {
  character: SheetMemberRow;
  base: (Omit<CharacterReply["base"][number], "part"> & { part: SheetBaseDocument })[];
  now: Omit<CharacterReply["now"], "parts"> & { parts: { part: SheetBaseDocument; version: number; text: string }[] };
  notes: NoteRow[];
};

/** The owner's casting, with the group and parked a casting now takes (a group null clears it). */
export type SheetCastingAsk = CastingAsk & { group?: string | null; parked?: boolean };

/** A note written, changed (by its id) or taken away (`drop`). */
export interface NoteAsk {
  text?: string;
  about?: string | null;
  id?: string;
  drop?: boolean;
}

/** One sheet setting written; null takes it back. */
export type SheetSettingsAsk = { line: boolean | null } | { offscreen: OffscreenMode | null };

interface Shape<P, B, R> {
  params: P;
  body: B;
  reply: R;
}
type Character = { chat: string; character: string };

/** The routes as their plan gives them; the two reads of today are here with the parts they gain. */
export interface SheetRoutes {
  "GET /api/v1/chats/:chat/cast": Shape<{ chat: string }, undefined, SheetCastReply | JoinedAnswer>;
  "GET /api/v1/chats/:chat/cast/:character": Shape<Character, undefined, SheetCharacterReply | JoinedAnswer>;
  "POST /api/v1/chats/:chat/cast/:character/base": Shape<Character, SheetBaseAsk, CastEditedReply>;
  "POST /api/v1/chats/:chat/cast/:character/casting": Shape<Character, SheetCastingAsk, CastEditedReply>;
  "POST /api/v1/chats/:chat/cast/:character/notes": Shape<Character, NoteAsk, CastEditedReply>;
  "GET /api/v1/chats/:chat/cast/:character/settings": Shape<Character, undefined, SheetSettings>;
  "PUT /api/v1/chats/:chat/cast/:character/settings": Shape<Character, SheetSettingsAsk, SheetSettings>;
  "GET /api/v1/chats/:chat/cast/:character/session": Shape<Character, undefined, SessionReply>;
  "PUT /api/v1/chats/:chat/cast/:character/session/profile": Shape<Character, { profile: string | null }, SessionReply>;
}

type Untyped = (key: string, params: Readonly<Record<string, string>>, options?: { query?: unknown; body?: unknown }) => Promise<unknown>;

/** Calls a route of the sheet through the client's own request, by the shapes above. */
export function sheetCall<K extends keyof SheetRoutes>(client: Pick<RpeClient, "call">, key: K, params: SheetRoutes[K]["params"], options: { query?: Readonly<Record<string, string | number>>; body?: SheetRoutes[K]["body"] } = {}): Promise<SheetRoutes[K]["reply"]> {
  return (client.call as unknown as Untyped)(key, params, options) as Promise<SheetRoutes[K]["reply"]>;
}

/** The session key of a group's ensemble: its name in lower case, anything outside `[a-z0-9-]` as `-` (the cast's `groupKey`). */
export function groupKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9-]/g, "-");
}

/** The casting dials a character's off-screen play follows where its sheet sets none. */
export function offscreenDials(casting: CastRole): string[] {
  return casting === "principal" ? ["offscreen.principals.together", "offscreen.principals.alone"] : casting === "supporting" ? ["offscreen.supporting"] : ["offscreen.extras"];
}
