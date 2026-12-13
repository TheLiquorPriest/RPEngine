// The GM view of a chat, read from RPE's store at its head (plan §14: the World page's pieces,
// PlanChatUI-P6, -P7, -P4 item 4): one part of today's GM view at a time (`lre.gm.part`'s answer), built by the kept engine's own
// builders over the played world and the head's state; the Things reads with what the GM's add (where the player character is and
// why each thing is had; a thing's rest, history and findings, over the events on the chat's path); Tidy up's run of what does not add
// up (R-173: listed, never fixed here; a fix is his own edit on the taps route) and Leave it, which writes the chat's leave list;
// what the chat made in play beside the world's draft, and Keep in the world's draft patch, which the page sends to Build's draft
// route; and a person's usual day. Reads only, but for Leave it's one setting. Everything secret included: these are the GM's.

import { route, RouteError, shape } from "../app";
import { buildGmRoster, buildGmWorldPart, type GmPick, type GmWorldPart, gmWorldPartCount } from "../engine/gm-view";
import { authorLines, markerLines } from "../engine/player-events";
import { historyLines } from "../iface/history-lines";
import { readPass } from "../engine/read-pass";
import type { ReadContext } from "../engine/registry";
import { gmThingExtras, gmThingsList, keepPlaces, keepThings, madePlaceViews, madeThings, type PathEvent } from "../engine/thing-gm";
import { tidyFindings, tidyRun } from "../engine/thing-tidy";
import { personThings, thingPage, thingPicks, thingsList } from "../engine/thing-view";
import { routineChanges, routineGmView, routinePlayerView } from "../packs/castlife/core/view";
import { GM_IDS_MAX, GM_IDS_PARTS, GM_KEYED_PARTS, GM_KIND_PARTS, GM_OUTLINE, GM_PARTS, GM_ROSTER, type GmOutline, type GmPartAnswer, type GmReadPart, keyedItem } from "../shared/gm-parts";
import { isRecord, type JsonValue } from "../shared/json";
import type { LedgerEvent, MarkerBody } from "../shared/ledger";
import { withLines } from "../shared/lines";
import type { GmView } from "../shared/state-view";
import type { WorldDoc } from "../shared/world";
import type { Store, UserStore } from "../store";
import { eventOf } from "../store/fold";
import { STORE_OPS } from "../store/types";
import { pathEventsBefore } from "./path-events";
import { elsewhere, realitiesShown } from "./realities";
import { sceneOf } from "../store/realities";
import type { PlayDeps } from "./service";
import { chatContext } from "./things";
import { headTurn } from "./view";

/** How many of his edits the GM view lists, newest first (today's `GM_EDITS`). */
const GM_EDITS = 40;
/** How many entries a thing's History strip shows, newest first (today's `HISTORY`). */
const HISTORY = 12;
/** The parts RPE's store gives no source for: the characters' minds are the cast record's, on the Cast page. */
const NOT_HERE: readonly GmReadPart[] = ["minds"];

/** The events on the chat's path to its head: every turn's applied changes and what was placed before each, then his changes since the head turn began. */
export function pathEventsAtHead(s: UserStore, chat: string, missedCache?: Map<string, Set<number>>): PathEvent[] {
  const head = headTurn(s, chat);
  const out: PathEvent[] = head === null ? [] : pathEventsBefore(s, head, missedCache);
  const seen = new Set(out.map((e) => e.unit));
  const turn = out.reduce((n, e) => Math.max(n, e.turn), 0) + 1;
  let missed = missedCache?.get("");
  if (missed === undefined) {
    missed = new Set(s.headState(chat).notApplied.map((n) => n.change));
    missedCache?.set("", missed);
  }
  const put = (origin: PathEvent["origin"], id: number, op: string, value: JsonValue, applied: boolean): void => {
    const event = applied && !missed.has(id) && !seen.has(`change:${id}`) ? eventOf(op, value) : null;
    if (event !== null) out.push({ turn, origin, unit: `change:${id}`, event });
  };
  const row = head === null ? null : s.turn(head);
  if (head !== null) for (const c of s.changes(head)) put(c.job !== null ? "agent" : "turn", c.id, c.op, c.value, c.applied);
  for (const c of s.ownerChanges(chat)) if (row === null || c.created >= row.created) put("fix", c.id, c.op, c.value, c.applied);
  return out;
}

/**
 * Guarded version of `pathEventsAtHead` that checks `stateKey(chat, null)` against `expectedMark` and memoizes per-turn
 * `notApplied` sets across `Store.afar` retries so long histories never thrash past small held-state caches.
 */
async function pathEventsAtHeadAfar(store: Store, user: string, chat: string, expectedMark: string): Promise<{ stale: true } | { stale: false; path: PathEvent[] }> {
  const s = store.user(user);
  const missedCache = new Map<string, Set<number>>();
  return await store.afar((): { stale: true } | { stale: false; path: PathEvent[] } => {
    if (s.stateKey(chat, null) !== expectedMark) return { stale: true };
    return { stale: false, path: pathEventsAtHead(s, chat, missedCache) };
  });
}

/**
 * His edits on the chat, newest first, as GM → This chat lists them: each edit's events and markers worded, with the id that undoes it. An
 * undone one is left out: an Undo records the reversal of one change of each unit of the edit (the store takes the rest of the unit with
 * it), citing it, so one change of the edit cited by an Undo is the edit undone, by whichever road the Undo came.
 */
function editsOf(s: UserStore, chat: string, ctx: ReadContext): GmView["edits"] {
  const undone = new Set<number>();
  const edits = new Map<string, { message: string; events: LedgerEvent[]; markers: MarkerBody[]; ids: number[] }>();
  const path = s.path(chat);
  const last = path.at(-1)?.message ?? "";
  for (const c of s.ownerChanges(chat)) {
    if (isRecord(c.cite) && typeof c.cite.undoes === "number") undone.add(c.cite.undoes);
    const tap = isRecord(c.cite) && typeof c.cite.tap === "string" ? c.cite.tap : null;
    if (tap === null) continue;
    const edit = edits.get(tap) ?? { message: last, events: [], markers: [], ids: [] };
    // A time control, a realism level, what an addition becomes and how checks are decided are markers the store applies itself.
    if (c.op === STORE_OPS.marker && isRecord(c.value)) edit.markers.push(c.value as unknown as MarkerBody);
    const event = eventOf(c.op, c.value);
    if (event !== null) edit.events.push(event);
    edit.ids.push(c.id);
    edits.set(tap, edit);
  }
  return [...edits.entries()]
    .filter(([, e]) => !e.ids.some((id) => undone.has(id)) && (e.events.length > 0 || e.markers.length > 0))
    .reverse()
    .slice(0, GM_EDITS)
    .map(([tap, e], i) => ({ messageId: e.message, seq: i, lines: [...markerLines(ctx.state, e.markers), ...authorLines(ctx.registry, ctx.world, ctx.state, e.events, 12)], undo: tap }));
}

/**
 * Each of `ids` in its own words, by the road GM → Edits words an edit (`editsOf`): a marker of his by its `mark_*` line, an event by its
 * author line, read on the head of the chat it was made in. A change of no chat, of a chat that plays no world, or one no line words, is
 * left out.
 */
export function changeWords(store: Store, user: string, ids: readonly number[]): Map<number, string> {
  const out = new Map<number, string>();
  const s = store.user(user);
  const contexts = new Map<string, ReadContext | null>();
  const contextOf = (chat: string): ReadContext | null => {
    if (!contexts.has(chat)) {
      let ctx: ReadContext | null = null;
      try {
        ctx = chatContext(store, user, chat);
      } catch (error) {
        if (!(error instanceof RouteError)) throw error;
        // A chat that plays no world, or whose world is not kept: its changes keep their kind alone.
      }
      contexts.set(chat, ctx);
    }
    return contexts.get(chat) ?? null;
  };
  readPass(() => {
    for (const id of ids) {
      const c = s.change(id);
      const ctx = c === null || c.chat === null ? null : contextOf(c.chat);
      if (c === null || ctx === null) continue;
      if (c.op === STORE_OPS.marker && isRecord(c.value)) {
        const marker = c.value as unknown as MarkerBody;
        const words = markerLines(ctx.state, [marker])[0];
        if (words !== undefined) out.set(id, words);
        continue;
      }
      const event = eventOf(c.op, c.value);
      const words = event === null ? undefined : authorLines(ctx.registry, ctx.world, ctx.state, [event], 1)[0];
      if (words !== undefined) out.set(id, words);
    }
  });
  return out;
}

/**
 * Guarded version of `changeWords`: groups changes by chat and folds each chat's head in its own `Store.afar` call so cold or
 * over-bar folds run off-thread without evicting earlier chats.
 */
export async function changeWordsAfar(store: Store, user: string, ids: readonly number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (ids.length === 0) return out;
  const s = store.user(user);
  const byChat = new Map<string, { id: number; op: string; value: JsonValue }[]>();
  for (const id of ids) {
    const c = s.change(id);
    if (c === null || c.chat === null) continue;
    const list = byChat.get(c.chat) ?? [];
    list.push({ id, op: c.op, value: c.value });
    byChat.set(c.chat, list);
  }
  for (const [chat, changes] of byChat) {
    const words = await store.afar(() => {
      let ctx: ReadContext | null = null;
      try {
        ctx = chatContext(store, user, chat);
      } catch (error) {
        if (!(error instanceof RouteError)) throw error;
        // A chat that plays no world, or whose world is not kept: its changes keep their kind alone.
      }
      if (ctx === null) return [] as [number, string][];
      const built: [number, string][] = [];
      readPass(() => {
        for (const c of changes) {
          if (c.op === STORE_OPS.marker && isRecord(c.value)) {
            const marker = c.value as unknown as MarkerBody;
            const line = markerLines(ctx.state, [marker])[0];
            if (line !== undefined) built.push([c.id, line]);
            continue;
          }
          const event = eventOf(c.op, c.value);
          const line = event === null ? undefined : authorLines(ctx.registry, ctx.world, ctx.state, [event], 1)[0];
          if (line !== undefined) built.push([c.id, line]);
        }
      });
      return built;
    });
    for (const [id, line] of words) out.set(id, line);
  }
  return out;
}

/** What a page asks of one part, as `lre.gm.part` asks it. */
export interface GmPartQuery {
  part: string;
  id?: string;
  ids?: readonly string[];
  kind?: string;
  bytes?: boolean;
}

/** Why a part cannot be read as asked; null when it can. */
function problemOf(ask: GmPartQuery, part: GmReadPart | typeof GM_OUTLINE | undefined): string | null {
  if (part === undefined) return `A part is one of ${[...GM_PARTS, GM_ROSTER].join(", ")} or ${GM_OUTLINE}, not ${JSON.stringify(ask.part)}.`;
  if (part === GM_OUTLINE) return ask.id !== undefined || ask.ids !== undefined || ask.kind !== undefined ? "The outline is read whole." : null;
  if (NOT_HERE.includes(part)) return "RPE keeps the characters' minds in the cast record: the Cast page shows them.";
  if (ask.bytes !== undefined) return "Only the outline tells each part's bytes.";
  if (ask.id !== undefined && !GM_KEYED_PARTS.some((p) => p === part)) return `Only ${GM_KEYED_PARTS.join(", ")} take an id; ${part} is read whole.`;
  if (ask.id !== undefined && (ask.ids !== undefined || ask.kind !== undefined)) return "Name one by its id, or several by ids, not both.";
  if (ask.ids !== undefined && !GM_IDS_PARTS.includes(part)) return `Only ${GM_IDS_PARTS.join(", ")} take ids; ${part} is read whole.`;
  if (ask.ids !== undefined && ask.ids.length > GM_IDS_MAX) return `At most ${GM_IDS_MAX} ids at once.`;
  if (ask.kind !== undefined && !GM_KIND_PARTS.includes(part)) return `Only ${GM_KIND_PARTS.join(", ")} take a kind; ${part} is read whole.`;
  return null;
}

/** The key of the chat's head as the GM view reads it: its path's node, its revision, his newest change, and the reality looked into. */
function keyOf(s: UserStore, chat: string, reality: string | null): string {
  const row = s.chat(chat);
  return `${row?.head ?? "~"}\u0000${row?.revision ?? ""}\u0000${s.ownerChanges(chat).at(-1)?.id ?? 0}${reality === null ? "" : `\u0000${reality}`}`;
}

/**
 * One part of the GM view at the chat's head, as `lre.gm.part` answers it; `same` where `since` is the head's key still. With `reality`,
 * the world's parts as they are in that reality, which the page only looks at; his edits are the chat's, worded as the scene reads them.
 */
export function gmPart(store: Store, user: string, chat: string, ask: GmPartQuery, since: string | null, reality: string | null = null): (GmPartAnswer & { key: string }) | { part: string; id: string | null; key: string; same: true } {
  const s = store.user(user);
  const part = ask.part === GM_OUTLINE ? GM_OUTLINE : ask.part === GM_ROSTER ? GM_ROSTER : GM_PARTS.find((p) => p === ask.part);
  const problem = problemOf(ask, part);
  if (problem !== null || part === undefined) throw new RouteError(400, problem ?? "");
  const key = keyOf(s, chat, reality);
  if (since === key) return { part: ask.part, id: ask.id ?? null, key, same: true };
  const ctx = chatContext(store, user, chat, reality);
  const { registry, world, state } = ctx;
  const chatParts: Partial<Record<GmReadPart, () => unknown>> = { edits: () => editsOf(s, chat, reality === null ? ctx : chatContext(store, user, chat)), refused: () => [], held: () => [] };
  const whole = (p: GmReadPart): unknown => chatParts[p]?.() ?? (p === GM_ROSTER ? buildGmRoster(registry, world, state) : buildGmWorldPart(registry, world, state, p as GmWorldPart));
  const answer = readPass((): GmPartAnswer => {
    if (part === GM_OUTLINE) {
      const outline: GmOutline = [GM_PARTS[0], GM_ROSTER, ...GM_PARTS.slice(1)]
        .filter((p) => !NOT_HERE.includes(p))
        .map((p) => {
          const value = p === GM_ROSTER || p === "entities" || chatParts[p] !== undefined ? null : gmWorldPartCount(registry, world, state, p as GmWorldPart);
          const count = value ?? (p === GM_ROSTER || p === "entities" ? Object.keys(state.entities).length : (whole(p) as unknown[]).length);
          return { part: p, count, ...(ask.bytes === true ? { bytes: Buffer.byteLength(JSON.stringify(whole(p)), "utf8") } : {}) };
        });
      return { part: GM_OUTLINE, id: null, value: outline };
    }
    const pick: GmPick = { ...(ask.ids !== undefined ? { ids: ask.ids } : {}), ...(ask.kind !== undefined ? { kind: ask.kind } : {}) };
    if (ask.id === undefined) {
      if (pick.ids === undefined && pick.kind === undefined) return { part, id: null, value: whole(part) } as GmPartAnswer;
      return { part, id: null, value: part === GM_ROSTER ? buildGmRoster(registry, world, state, pick) : buildGmWorldPart(registry, world, state, part as GmWorldPart, pick) } as GmPartAnswer;
    }
    const keyed = GM_KEYED_PARTS.find((p) => p === part);
    if (keyed === undefined) throw new RouteError(400, `Only ${GM_KEYED_PARTS.join(", ")} take an id.`);
    const id = ask.id;
    if (keyed === "orgs") {
      const all = buildGmWorldPart(registry, world, state, "orgs");
      const named = keyedItem(all, id, (o) => o.page.id, (o) => o.page.name);
      if (named !== null && "ambiguous" in named) throw new RouteError(400, `${named.ambiguous.length} have the name ${JSON.stringify(id)}: ${named.ambiguous.join(", ")}; name one by its id.`);
      return named === null ? { part: keyed, id, value: [] } : { part: keyed, id: named.item.page.id, value: [named.item] };
    }
    const named = keyedItem(
      Object.entries(state.entities).map(([e, def]) => ({ id: e, name: def.name })),
      id,
      (e) => e.id,
      (e) => e.name,
    );
    if (named !== null && "ambiguous" in named) throw new RouteError(400, `${named.ambiguous.length} have the name ${JSON.stringify(id)}: ${named.ambiguous.join(", ")}; name one by its id.`);
    if (named === null) return { part: keyed, id, value: [] } as GmPartAnswer;
    return { part: keyed, id: named.item.id, value: buildGmWorldPart(registry, world, state, keyed, { ids: [named.item.id] }) } as GmPartAnswer;
  });
  return { ...answer, key };
}

/** What the GM reads take from the play area: the store, the chat's settings and guidance files (the history lines his edits are worded in), and the writer of a chat's setting (Leave it). */
export type GmReadDeps = Pick<PlayDeps, "store" | "settings" | "texts" | "writeChatSetting">;

/** The leave list's key, as `things.tidyLeft` is written. */
const TIDY_LEFT = "things.tidyLeft";

const T = shape.text();
const answer = shape.json();
const draftParts = shape.field(shape.json(), "The world's draft as Build holds it now: its `entities` and `places`.");
const looked = shape.optional(T, "A reality the chat holds, by its id: the world as it is there, which the page only looks at. Left out, the scene's.");

/** The world's draft parts a page sent, as the readers take them. */
function draftOf(raw: JsonValue): Pick<WorldDoc, "entities" | "places"> {
  if (!isRecord(raw) || !isRecord(raw.entities) || !isRecord(raw.places)) throw new RouteError(400, "Send the world's draft with its entities and places.");
  return raw as unknown as Pick<WorldDoc, "entities" | "places">;
}

/**
 * The GM page's reads as functions (the GM routes and the Assistant's tools of the GM desk call these): one part of the GM view at the
 * chat's head, a person's usual day, and whose routines the chat changed. Everything as it stands, secrets included.
 */
export function gmReads(deps: GmReadDeps) {
  const { store } = deps;
  const read = async <T>(user: string, chat: string, run: (ctx: ReadContext) => T, reality: string | null = null): Promise<JsonValue> =>
    (await store.afar(() => readPass(() => run(chatContext(store, user, chat, reality))))) as unknown as JsonValue;
  return {
    read,

    /** One part of the GM view of the chat at its head (the outline, the roster, one of the view's parts, one entity, party or organization of them), his edits worded in the chat's own history lines; in the reality looked into, where one is named. */
    async part(user: string, chat: string, ask: GmPartQuery, since: string | null, reality: string | null = null) {
      const lines = await historyLines(deps.texts(user, chat));
      return await store.afar(() => withLines(lines, () => gmPart(store, user, chat, ask, since, reality)));
    },

    /** A person's usual day at the chat's head: as far as the player character may know them (`player`), or the GM's, with why each block is there, at `day` where given; in the reality looked into, where one is named. */
    async day(user: string, chat: string, entity: string, view: "player" | "gm", day?: number, reality: string | null = null): Promise<JsonValue> {
      return await read(
        user,
        chat,
        (ctx) => {
          if (view === "gm") {
            if (!Object.hasOwn(ctx.state.entities, entity)) throw new RouteError(404, `Chat ${chat} has no one ${entity}.`);
            return { gm: routineGmView(ctx, entity, day) };
          }
          const player = routinePlayerView(ctx, entity);
          if (player === null) throw new RouteError(404, `Chat ${chat} has no one ${entity} your character knows.`);
          return { player };
        },
        reality,
      );
    },

    /** Whose routines or schedules the chat changed, by him or by the story; in the reality looked into, where one is named. */
    async changed(user: string, chat: string, reality: string | null = null): Promise<JsonValue> {
      return await read(user, chat, (ctx) => ({ changed: routineChanges(ctx) }), reality);
    },
  };
}

export type GmReads = ReturnType<typeof gmReads>;

export function gmRoutes(deps: GmReadDeps, desk: GmReads = gmReads(deps)) {
  const { read } = desk;
  const things = gmThingsOps(deps);
  return [
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/gm/parts/:part",
      access: "page",
      group: "state",
      does: "One part of the GM view of the chat at its head (everything, secrets included): one of the view's parts, the roster, or the outline of them all; with `id`, of the entities, money or organizations that one (by id or name), with `ids` those, with `kind` those of the kind. With `since` the key of an answer held: `same` while the head is still there.",
      query: {
        id: shape.optional(T, "One entity, party or organization, by its id or name."),
        ids: shape.optional(T, "Several, by their ids, joined by commas."),
        kind: shape.optional(T, "Only those of this kind or one extending it."),
        since: shape.optional(T, "The key of the answer held."),
        bytes: shape.optional(T, "`true`: the outline tells each part's bytes."),
        reality: looked,
      },
      reply: answer,
      handle: async ({ user, params, query }) => {
        const ask: GmPartQuery = { part: params.part, ...(query.id ? { id: query.id } : {}), ...(query.ids ? { ids: query.ids.split(",") } : {}), ...(query.kind ? { kind: query.kind } : {}), ...(query.bytes === "true" ? { bytes: true } : {}) };
        return (await desk.part(user, params.chat, ask, query.since || null, query.reality ?? null)) as unknown as JsonValue;
      },
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/gm/things",
      access: "page",
      group: "state",
      does: "GM → Things' list of the chat at its head: each thing with who has it and where, where the player character is, and why each thing someone has is theirs.",
      query: { reality: looked },
      reply: answer,
      handle: ({ user, params, query }) => things.list(user, params.chat, query.reality ?? null),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/gm/things/:entity",
      access: "page",
      group: "state",
      does: "A thing's page as the GM reads it: the page, the pickers, and what the GM's adds (its rest, why it is had, its history in this chat over the path's events, its findings).",
      query: { reality: looked },
      reply: answer,
      handle: ({ user, params, query }) => things.thing(user, params.chat, params.entity, query.reality ?? null),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/gm/people/:entity/things",
      access: "page",
      group: "state",
      does: "A person's things as the GM reads them, with the pickers.",
      query: { reality: looked },
      reply: answer,
      handle: ({ user, params, query }) =>
        read(
          user,
          params.chat,
          (ctx) => {
            const person = personThings(ctx, params.entity);
            if (person === null) throw new RouteError(404, `Chat ${params.chat} has no person ${params.entity}.`);
            return { person, pick: thingPicks(ctx) };
          },
          query.reality ?? null,
        ),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/tidy",
      access: "page",
      group: "state",
      does: "Tidy up: what does not add up among the chat's things at its head, every kind, each with its fix or fixes, less those he left as they are, at most `things.maxTidyFindings`; with the switch on or off; in the scene's reality, or one the page looks into. Nothing is changed.",
      query: { reality: looked },
      reply: answer,
      handle: ({ user, params, query }) => things.tidy(user, params.chat, query.reality ?? null),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/tidy/left",
      access: "page",
      group: "state",
      does: "Leave it, or bring it back: the finding's key put in the chat's `things.tidyLeft` (newest last, the oldest gone past `things.maxTidyLeft`), or taken out; then Tidy up's run as it stands.",
      body: shape.object({ key: shape.text({ blank: false }), left: shape.yesNo() }),
      reply: answer,
      handle: ({ user, params, body }) => things.leave(user, params.chat, body),
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/made",
      access: "page",
      group: "state",
      does: "What the chat made in play (things, places, the grids laid or changed) that the world's draft sent does not have, or has already.",
      body: shape.object({ draft: draftParts }),
      reply: answer,
      // It only reads the chat against the draft sent: a chat RPE does not hold is not taken on.
      takesChat: false,
      handle: ({ user, params, body }) => {
        const draft = draftOf(body.draft);
        return read(user, params.chat, (ctx) => ({ made: { things: madeThings(ctx, draft), places: madePlaceViews(ctx, draft) } }));
      },
    }),
    route({
      method: "POST",
      path: "/api/v1/chats/:chat/made/keep",
      access: "page",
      group: "state",
      does: "Keep in the world: the draft patch that copies the picked places, then things, into the world's draft sent, each under its own id, with what would be kept, what skipped and why. The page sends the patch to Build's draft route. Refused, with nothing answered, for a page that showed another reality than the one the scene is in: what is kept is the scene's.",
      body: shape.object({ draft: draftParts, things: shape.list(T), places: shape.list(T), reality: shape.optional(T, "The reality the page showed when he pressed Keep, by its id: refused unless the scene is in it. Left out where the page names none.") }),
      reply: answer,
      // It answers a patch for the page to send to Build, and keeps nothing of the chat.
      takesChat: false,
      handle: async ({ user, params, body }) => {
        const draft = draftOf(body.draft);
        return (await deps.store.afar(() => {
          const s = deps.store.user(user);
          if (s.chat(params.chat)?.world != null) {
            const head = s.headState(params.chat).state;
            const away = elsewhere(head, body.reality);
            if (away !== null) {
              const named = new Map(realitiesShown(head, deps.store.env.worlds).map((r) => [r.id, r.name]));
              throw new RouteError(409, `This page showed ${named.get(away) ?? away}, but the scene is in ${named.get(sceneOf(head)) ?? sceneOf(head)}: what this chat made is kept in the world only from where the scene is. Nothing was kept.`);
            }
          }
          return readPass(() => {
            const ctx = chatContext(deps.store, user, params.chat);
            const placed = keepPlaces(ctx, body.places, draft);
            const kept = keepThings(ctx, body.things, draft, new Set(placed.result.places));
            return { ops: [...placed.ops, ...kept.ops], kept: { things: kept.result.things, places: placed.result.places, skipped: [...placed.result.skipped, ...kept.result.skipped], notes: kept.result.notes } };
          });
        })) as unknown as JsonValue;
      },
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/people/:entity/day",
      access: "page",
      group: "state",
      does: "A person's usual day at the chat's head: as far as the player character may know them (`view=player`; one he does not know reads as no one), or the GM's, with why each block is there (`view=gm`, at `day` where given).",
      query: { view: shape.oneOf("player", "gm"), day: shape.optional(T, "The day's index, for the GM's view; today's where left out."), reality: looked },
      reply: answer,
      handle: ({ user, params, query }) => desk.day(user, params.chat, params.entity, query.view, query.day ? Number(query.day) : undefined, query.reality ?? null),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/routines/changed",
      access: "page",
      group: "state",
      does: "Whose routines or schedules this chat changed, by him or by the story.",
      query: { reality: looked },
      reply: answer,
      handle: ({ user, params, query }) => desk.changed(user, params.chat, query.reality ?? null),
    }),
  ] as const;
}

/**
 * What GM → Things and Tidy up read, as functions, for the parts of RPE that read a chat's things as the GM page does (the Assistant's tools):
 * each does what its route did, and the routes call them. Everything secret included: these are the GM's.
 */
export function gmThingsOps(deps: GmReadDeps) {
  const { store } = deps;
  const read = async <T>(user: string, chat: string, run: (ctx: ReadContext) => T, reality: string | null = null): Promise<JsonValue> =>
    (await store.afar(() => readPass(() => run(chatContext(store, user, chat, reality))))) as unknown as JsonValue;
  /**
   * Reads the chat's head context and, when looking at the scene's reality, its path events across two guarded `Store.afar` steps
   * checked by `stateKey(chat, null)`, so a small held-state cache never thrashes between the head state and historical turns.
   */
  const headWithPath = async (user: string, chat: string, reality: string | null): Promise<{ ctx: ReadContext; away: string | null; path: PathEvent[] }> => {
    const s = store.user(user);
    for (;;) {
      const first = await store.afar(() => {
        const ctx = chatContext(store, user, chat, reality);
        const mark = s.stateKey(chat, null);
        const away = elsewhere(s.headState(chat).state, reality);
        return { ctx, mark, away };
      });
      if (first.away !== null) return { ctx: first.ctx, away: first.away, path: [] };
      const events = await pathEventsAtHeadAfar(store, user, chat, first.mark);
      if (!events.stale) return { ctx: first.ctx, away: first.away, path: events.path };
    }
  };
  /**
   * Tidy up's run at the chat's head: every finding of the kept finder, less those he left, at most `things.maxTidyFindings`; in a
   * reality looked into, what does not add up there as it stands, the path's events being the scene's.
   */
  const tidy = async (user: string, chat: string, reality: string | null = null): Promise<JsonValue> => {
    const { taps } = await deps.settings(user, chat);
    const { ctx, path } = await headWithPath(user, chat, reality);
    return readPass(() => ({ tidy: tidyRun(tidyFindings(ctx, path), new Set(taps.tidy.left), taps.tidyRunMost) })) as unknown as JsonValue;
  };
  return {
    tidy,
    /** GM → Things' list of the chat at its head: each thing with who has it and where, where the player character is, and why each thing someone has is theirs; in the reality looked into, where one is named. */
    list: async (user: string, chat: string, reality: string | null = null): Promise<JsonValue> => await read(user, chat, (ctx) => ({ list: thingsList(ctx), here: gmThingsList(ctx) }), reality),
    /**
     * A thing's page as the GM reads it: the page, the pickers, and what the GM's adds (its rest, why it is had, its history in this chat
     * over the path's events, its findings). In a reality looked into, the thing as it is there, with no history and no findings: the
     * path's events are the scene's.
     */
    thing: async (user: string, chat: string, entity: string, reality: string | null = null): Promise<JsonValue> => {
      const { ctx, away, path } = await headWithPath(user, chat, reality);
      return readPass(() => {
        const thing = thingPage(ctx, entity);
        if (thing === null) throw new RouteError(404, `Chat ${chat} has no thing ${entity}.`);
        return { thing, pick: thingPicks(ctx), gm: gmThingExtras(ctx.registry, ctx, path, entity, away === null ? tidyFindings(ctx, path) : [], HISTORY) };
      }) as unknown as JsonValue;
    },
    /** Leave it, or bring it back: the finding's key put in the chat's `things.tidyLeft` (newest last, the oldest gone past `things.maxTidyLeft`), or taken out; then Tidy up's run as it stands. */
    leave: async (user: string, chat: string, ask: { key: string; left: boolean }): Promise<JsonValue> => {
      const { taps } = await deps.settings(user, chat);
      const rest = taps.tidy.left.filter((k) => k !== ask.key);
      await deps.writeChatSetting(chat, TIDY_LEFT, (ask.left ? [...rest, ask.key] : rest).slice(-taps.tidy.leftMost));
      return await tidy(user, chat);
    },
  };
}

/** What GM → Things and Tidy up read (`gmThingsOps`). */
export type GmThingsOps = ReturnType<typeof gmThingsOps>;
