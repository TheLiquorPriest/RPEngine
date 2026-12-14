// What the World page reads and sends: the tree at a level, a value's history, a level's typed systems,
// what a turn's time brought due, what no longer applies on another swipe, the world state as the Author is
// given it, what the world's search finds, what the chat plays by on its own, and the owner's own edit.

import type { ApiRoutes, BuildFurtherListReply, ChatUpgradeUndone, CheckBooksReply, DeliverPromisesReply, DueReply, EditOpAsk, FileReply, LeaveBuildFurtherReply, NotAppliedReply, OwnAnswer, OwnAsk, OwnValues, RulesAnswer, RulesAsk, StartBuildFurtherReply, SystemsReply, TapReply, TurnId, ValueChangeShown, WorldBetweenReply, WorldKindsReply, WorldOverviewReply, WorldPromisesReply, WorldReply, WorldSearchReply } from "../../../shared/api";
import type { RealityOffered } from "../../../frontend/realities";
import { replyOf, type RpeClient } from "../../client";
import type { PageOf } from "../../reading";
import { errorWords } from "../../words";

/** Which values each level carries: none, its own (with what game systems keep), or all (with what it inherits). */
export type ValuesShown = NonNullable<ApiRoutes["GET /api/v1/chats/:chat/world"]["query"]["values"]>;

/** Where the page looks: a level by its ref, how many levels below it, which values each carries, and the turn the world stood at (null: the chat's head). */
export interface WorldQuery {
  at: string;
  depth: number;
  values: ValuesShown;
  turn: string | null;
}

/** Where the page starts: the whole world, one level in, each level with what it inherits too. */
export const WORLD_START: WorldQuery = { at: "world", depth: 1, values: "all", turn: null };

/** A read of the tree: RPE's answer, or its refusal in its own words. */
export type WorldResult = { answer: WorldReply; problem: null } | { answer: null; problem: string };

/**
 * Reads the tree as `query` asks, in the reality looked into where one is named (none: the scene's); what comes back after the returned
 * function is called (the page asked again, or left) is let go.
 */
export function readWorld(client: Pick<RpeClient, "call">, chat: string, query: WorldQuery, onResult: (result: WorldResult) => void, reality: string | null = null): () => void {
  let alive = true;
  const asked = { at: query.at, depth: query.depth, values: query.values, ...(query.turn === null ? {} : { turn: query.turn }), ...(reality === null ? {} : { reality }) };
  client.call("GET /api/v1/chats/:chat/world", { chat }, { query: asked }).then(replyOf).then(
    (answer) => {
      if (alive) onResult({ answer, problem: null });
    },
    (error: unknown) => {
      if (alive) onResult({ answer: null, problem: errorWords(error) });
    },
  );
  return () => {
    alive = false;
  };
}

/** One page of a value's history, newest first, from `cursor` on. */
export async function readHistory(client: Pick<RpeClient, "call">, chat: string, at: string, part: string, turn: TurnId | null, limit: number, cursor: string | undefined): Promise<PageOf<ValueChangeShown>> {
  const page = await client.call("GET /api/v1/chats/:chat/state/history", { chat }, { query: { at, part, limit, ...(turn === null ? {} : { turn }), ...(cursor === undefined ? {} : { cursor }) } }).then(replyOf);
  return { items: page.items, next: page.next };
}

/** A level's typed systems, as they stand at the head or at a turn. */
export function readSystems(client: Pick<RpeClient, "call">, chat: string, at: string, turn: TurnId | null): Promise<SystemsReply> {
  return client.call("GET /api/v1/chats/:chat/state/systems", { chat }, { query: { at, ...(turn === null ? {} : { turn }) } }).then(replyOf);
}

/** What a turn's time brought due (the chat's newest turn when none is named). */
export function readDue(client: Pick<RpeClient, "call">, chat: string, turn: TurnId | null): Promise<DueReply> {
  return client.call("GET /api/v1/chats/:chat/state/due", { chat }, { query: turn === null ? {} : { turn } }).then(replyOf);
}

/** What no longer applies on the swipe an earlier reply now shows. */
export function readNotApplied(client: Pick<RpeClient, "call">, chat: string): Promise<NotAppliedReply> {
  return client.call("GET /api/v1/chats/:chat/state/not-applied", { chat }).then(replyOf);
}

/** The world state of the chat as data (what the Author is given, its sections as lines), at a turn or, with none, at the chat's head with the edits of his since. */
export function readOverview(client: Pick<RpeClient, "call">, chat: string, turn: TurnId | null): Promise<WorldOverviewReply> {
  return client.call("GET /api/v1/chats/:chat/state/overview", { chat }, { query: turn === null ? {} : { turn } }).then(replyOf);
}

/** The turn's `world-state.md`, as the Author was given it. */
export function readGiven(client: Pick<RpeClient, "call">, chat: string, turn: TurnId): Promise<FileReply> {
  return client.call("GET /api/v1/chats/:chat/turns/:turn/files/*", { chat, turn, "*": "world-state.md" }).then(replyOf);
}

/** The changes along the chat's path from one turn to another (the chat's head, with his edits since, when `to` is null). */
export function readBetween(client: Pick<RpeClient, "call">, chat: string, from: TurnId, to: TurnId | null): Promise<WorldBetweenReply> {
  return client.call("GET /api/v1/chats/:chat/state/between", { chat }, { query: { from, ...(to === null ? {} : { to }) } }).then(replyOf);
}

/** The sorts of thing the world's search finds. */
export type SearchKind = NonNullable<ApiRoutes["GET /api/v1/chats/:chat/world/search"]["query"]["kind"]>;

/** What the world's search finds for words, best first: of one sort when `kind` is given, at most `limit` (the chat's own count when none), as it stood at a turn or at the head. */
export function readSearch(client: Pick<RpeClient, "call">, chat: string, words: string, kind: SearchKind | undefined, limit: number | undefined, turn: TurnId | null): Promise<WorldSearchReply> {
  return client.call("GET /api/v1/chats/:chat/world/search", { chat }, { query: { words, ...(kind === undefined ? {} : { kind }), ...(limit === undefined ? {} : { limit }), ...(turn === null ? {} : { turn }) } }).then(replyOf);
}

/** The sorts of thing Browse lists. */
export type KindTab = WorldKindsReply["kind"];

/** Which of Browse's sorts a thing the search found is of. */
export const KIND_OF_FOUND: Readonly<Record<SearchKind, KindTab>> = { person: "people", place: "places", thing: "things", group: "groups", quest: "quests" };

/** What Browse leaves out of a sort's list: what is gone (not listed, only that, or listed with the rest). */
export type GoneShown = NonNullable<ApiRoutes["GET /api/v1/chats/:chat/world/kinds/:kind"]["query"]["gone"]>;

/** What Browse narrows a sort's list by, as typed: within a level, held straight by one, in the scene's place, of a tier, and by whether it is gone. Blank is no narrowing. */
export interface KindsFilter {
  at: string;
  held: string;
  here: boolean;
  tier: string;
  gone: GoneShown;
}

export const NO_FILTER: KindsFilter = { at: "", held: "", here: false, tier: "", gone: "no" };

/** One page of a sort of the world: `limit` rows from `cursor` on, narrowed by `filter`, as it stood at a turn or at the head, in the reality looked into where one is named. */
export function readKinds(client: Pick<RpeClient, "call">, chat: string, kind: KindTab, filter: KindsFilter, turn: TurnId | null, limit: number, cursor: string | undefined, reality: string | null = null): Promise<WorldKindsReply> {
  const at = filter.at.trim();
  const held = filter.held.trim();
  const tier = filter.tier.trim();
  const query = { limit, ...(turn === null ? {} : { turn }), ...(at === "" ? {} : { at }), ...(held === "" ? {} : { held }), ...(filter.here ? { here: true } : {}), ...(tier === "" ? {} : { tier }), ...(filter.gone === "no" ? {} : { gone: filter.gone }), ...(cursor === undefined ? {} : { cursor }), ...(reality === null ? {} : { reality }) };
  return client.call("GET /api/v1/chats/:chat/world/kinds/:kind", { chat, kind }, { query }).then(replyOf);
}

/**
 * The owner's own edit of a value or a fact: recorded as his change (source `player`), told to the Author at the next turn when `tell`.
 * `reality` is the one the page showed, where the chat holds more than one: RPE refuses the edit unless the scene is in it still.
 */
export function sendEdit(client: Pick<RpeClient, "call">, chat: string, op: EditOpAsk, tell: boolean, reality: string | null = null): Promise<TapReply> {
  return client.call("POST /api/v1/chats/:chat/taps", { chat }, { body: { kind: "edit", ops: [op], tell, ...(reality === null ? {} : { reality }) } }).then(replyOf);
}

/** The realities the chat holds at its head, or as it stood at a turn, the scene's first: one alone for a chat that never opened another. */
export function readRealities(client: Pick<RpeClient, "call">, chat: string, turn: TurnId | null): Promise<RealityOffered[]> {
  return client.call("GET /api/v1/chats/:chat/realities", { chat }, { query: turn === null ? {} : { turn } }).then(replyOf).then((r) => r.realities);
}

/** Takes an edit back, by the id its answer gave. */
export function sendUndo(client: Pick<RpeClient, "call">, chat: string, undo: string): Promise<TapReply> {
  return client.call("POST /api/v1/chats/:chat/edits/:edit/undo", { chat, edit: undo }).then(replyOf);
}

/** What this chat plays by on its own now: its realism, what you add that the world doesn't have, and when checks roll. */
export function readOwn(client: Pick<RpeClient, "call">, chat: string): Promise<OwnValues> {
  return client.call("GET /api/v1/chats/:chat/own-values", { chat }).then(replyOf);
}

/** One change to what this chat plays by on its own: recorded as the owner's own edit, from now on, with the Undo its answer names. */
export function sendOwn(client: Pick<RpeClient, "call">, chat: string, ask: OwnAsk): Promise<OwnAnswer> {
  return client.call("POST /api/v1/chats/:chat/own-values", { chat }, { body: ask }).then(replyOf);
}

/** Puts a rule set on this chat's world (or, with `preview`, says what it would add): the world's next revision, which this chat moves to from its next turn. */
export function sendRules(client: Pick<RpeClient, "call">, chat: string, ask: RulesAsk): Promise<RulesAnswer> {
  return client.call("POST /api/v1/chats/:chat/rule-set", { chat }, { body: ask }).then(replyOf);
}

/** Takes an Upgrade of this chat back, whole, by the id its answer gave: the chat goes to the revision it came from, and what came with it. */
export function sendUpgradeUndo(client: Pick<RpeClient, "call">, chat: string, edit: string): Promise<ChatUpgradeUndone> {
  return client.call("POST /api/v1/chats/:chat/upgrade/undo", { chat }, { body: { edit } }).then(replyOf);
}

/** Starts the Clerk job for the World page's Check the books (`for: "books"`, tied to no turn, 4.74). */
export function startCheckBooks(client: Pick<RpeClient, "call">, chat: string, ask: { who?: string[]; all?: boolean } = { all: true }): Promise<CheckBooksReply> {
  return client.call("POST /api/v1/chats/:chat/world/check-books", { chat }, { body: ask }).then(replyOf);
}

/** Reads the chat's outstanding Promises for the World page's "Promised, and not yet built" section (4.70). */
export function readWorldPromises(client: Pick<RpeClient, "call">, chat: string): Promise<WorldPromisesReply> {
  return client.call("GET /api/v1/chats/:chat/world/promises", { chat }).then(replyOf);
}

/** Starts Clerk `for: "deliver"` job(s) for one named Promise or all outstanding Promises oldest first (4.70). */
export function startDeliverPromises(client: Pick<RpeClient, "call">, chat: string, ask: { name?: string; all?: boolean }): Promise<DeliverPromisesReply> {
  return client.call("POST /api/v1/chats/:chat/world/promises/deliver", { chat }, { body: ask }).then(replyOf);
}

/** Reads places that "Could be built further" and the chat's `worldState.buildFurther` mode (4.70). */
export function readBuildFurther(client: Pick<RpeClient, "call">, chat: string): Promise<BuildFurtherListReply> {
  return client.call("GET /api/v1/chats/:chat/world/build-further", { chat }).then(replyOf);
}

/** Starts (or holds during an active turn) a Clerk `for: "build-further"` job for a place (4.70). */
export function startPlaceBuildFurther(client: Pick<RpeClient, "call">, chat: string, place: string): Promise<StartBuildFurtherReply> {
  return client.call("POST /api/v1/chats/:chat/world/build-further", { chat }, { body: { place } }).then(replyOf);
}

/** Dismisses a place from "Could be built further" ("Leave it", 4.70). */
export function leavePlaceBuildFurther(client: Pick<RpeClient, "call">, chat: string, place: string): Promise<LeaveBuildFurtherReply> {
  return client.call("POST /api/v1/chats/:chat/world/build-further/leave", { chat }, { body: { place } }).then(replyOf);
}
