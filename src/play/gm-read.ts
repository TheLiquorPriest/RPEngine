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
import type { Workers } from "../app/workers/pool";
import type { StoreBrief } from "../store/away";
import { TAP, UNDOES } from "../store/change-units";
import { orgTypeOf } from "../engine/org";
import { isGone, kindIs } from "../engine/scope";
import { objOf, optionalQuery, sliceOf } from "../engine/pack-kit";
import { ownersIn } from "../shared/finance";
import { ledgerHolders } from "../packs/economy/core/model";
import { isParty } from "../packs/economy/core/pay";
import { gmOrgIds } from "../packs/orgs/core/gm";
import { partyIdOf } from "../packs/orgs/core/view";
import { chatFollow } from "../packs/castlife/core/routines";
import { historyTexts, type HistoryTexts, linesOf } from "../iface/history-lines";
import { passMemo, readPass } from "../engine/read-pass";
import type { ReadContext } from "../engine/registry";
import { gmThingExtras, gmThingsList, keepPlaces, keepThings, madePlaceViews, madeThings, type PathEvent } from "../engine/thing-gm";
import { tidyFindings, tidyRun } from "../engine/thing-tidy";
import { personThings, thingPage, thingPicks, thingsList, thingsListLean } from "../engine/thing-view";
import { routineChanges, routineGmView, routinePlayerView } from "../packs/castlife/core/view";
import { GM_IDS_MAX, GM_IDS_PARTS, GM_KEYED_PARTS, GM_KIND_PARTS, GM_OUTLINE, GM_PARTS, GM_ROSTER, type GmHeldWrite, type GmOutline, type GmPartAnswer, type GmReadPart, keyedItem } from "../shared/gm-parts";
import { isRecord, type JsonValue } from "../shared/json";
import type { LedgerEvent, MarkerBody } from "../shared/ledger";
import { linesGiven, withLines } from "../shared/lines";
import type { GmView } from "../shared/state-view";
import type { WorldDoc } from "../shared/world";
import type { Store, StoreState, UserStore } from "../store";
import { eventOf } from "../store/fold";
import { STORE_OPS } from "../store/types";
import { pathEventsBefore } from "./path-events";
import { elsewhere, realitiesShown } from "./realities";
import { sceneOf } from "../store/realities";
import type { PlayDeps } from "./service";
import { chatContext } from "./things";
import { headTurn } from "./view";

const GM_EDITS = 40;
const GM_ENTITIES_DEFAULT_LIMIT = 50;
const GM_ENTITIES_MAX_LIMIT = 200;
const HISTORY = 12;
const NOT_HERE: readonly GmReadPart[] = ["minds"];
const tablesOfDb = new WeakMap<object, Set<string>>();
function hasTable(store: Store, name: string): boolean {
  let set = tablesOfDb.get(store.db);
  if (!set) tablesOfDb.set(store.db, (set = new Set(store.db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name))));
  return set.has(name);
}
const parseJson = (raw: string | null): unknown => { if (!raw) return null; try { return JSON.parse(raw); } catch { return null; } };
const reasonText = (op: string, codes: readonly string[]) => (codes.length ? `${op}: ${codes.join(", ")}` : op);
function refusedWrites(store: Store, user: string, chat: string): GmView["refused"] {
  const out = new Map<string, string>();
  for (const n of store.user(user).projectedHead(chat).notApplied) out.set(String(n.change), reasonText(n.op, n.reports.map((r) => r.code)));
  for (const r of store.db.query<{ id: number; op: string; reports: string | null }, [string, string, number]>(
    "SELECT id, op, reports FROM change INDEXED BY change_owner_ord WHERE user=?1 AND chat=?2 AND applied=0 ORDER BY ord DESC LIMIT ?3",
  ).all(user, chat, GM_EDITS)) {
    const id = String(r.id);
    if (out.has(id)) continue;
    const raw = parseJson(r.reports);
    out.set(id, reasonText(r.op, Array.isArray(raw) ? raw.flatMap((x) => (isRecord(x) && typeof x.code === "string" ? [x.code] : [])) : []));
  }
  return [...out].slice(0, GM_EDITS).map(([id, reason]) => ({ id, reason }));
}
function heldWrites(store: Store, user: string, chat: string): GmHeldWrite[] {
  const out: GmHeldWrite[] = [];
  if (hasTable(store, "approval")) {
    for (const r of store.db.query<{ id: string; tool: string; lane: string }, [string, string, number]>(
      "SELECT id, tool, lane FROM approval WHERE user=?1 AND chat=?2 AND state='waiting' ORDER BY asked ASC, id ASC LIMIT ?3",
    ).all(user, chat, GM_EDITS)) out.push({ id: r.id, kind: "approval", lines: [`${r.tool} (${r.lane})`], waitsOn: "page" });
  }
  if (hasTable(store, "request") && out.length < GM_EDITS) {
    for (const r of store.db.query<{ id: string; kind: string; asked: string }, [string, string, number]>(
      "SELECT id, kind, asked FROM request WHERE user=?1 AND chat=?2 AND turn IS NULL AND played=0 ORDER BY at ASC, id ASC LIMIT ?3",
    ).all(user, chat, GM_EDITS - out.length)) {
      const p = parseJson(r.asked);
      const label = isRecord(p) && typeof p.action === "string" && p.action ? p.action : isRecord(p) && typeof p.what === "string" && p.what ? p.what : r.kind;
      out.push({ id: r.id, kind: r.kind, lines: [label], waitsOn: "engine" });
    }
  }
  return out;
}

/** Bounded retries when concurrent writes move the chat's head between reading head context and path events. */
const HEAD_PATH_RETRIES = 4;

/** The events on the chat's path to its head: every turn's applied changes and what was placed before each, then his changes since the head turn began. */
export function pathEventsAtHead(s: UserStore, chat: string, missedCache?: Map<string, Set<number>>): PathEvent[] {
  const head = headTurn(s, chat);
  if (head && s.projections.native(chat, head)) {
    const cached = s.projections.missed(chat);
    if (cached) (missedCache ??= new Map()).set(`turn:${s.foldKey(head)}`, cached);
  }
  const out: PathEvent[] = head === null ? [] : pathEventsBefore(s, head, missedCache);
  const seen = new Set(out.map((e) => e.unit));
  const turn = out.reduce((n, e) => Math.max(n, e.turn), 0) + 1;
  const headKey = `head:${s.stateKey(chat, null)}`;
  let missed = missedCache?.get(headKey);
  if (missed === undefined) {
    missed = s.projections.missed(chat) ?? new Set(s.projectedHead(chat).notApplied.map((n) => n.change));
    missedCache?.set(headKey, missed);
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
 * His edits on the chat, newest first, as GM → This chat lists them: each edit's events and markers worded, with the id that undoes it. An
 * undone one is left out: an Undo records the reversal of one change of each unit of the edit (the store takes the rest of the unit with
 * it), citing it, so one change of the edit cited by an Undo is the edit undone, by whichever road the Undo came.
 */
function editTaps(store: Store, user: string, chat: string) {
  // Seek backwards by first occurrence, the insertion order of the old tap map.
  // Only a tap with a marker/event and no reversed member reaches the limit.
  const tap = TAP.replaceAll("cite", "c.cite");
  return store.db.query<{ tap: string }, [string, string, string, number]>(`
    SELECT ${tap} AS tap FROM change c INDEXED BY change_owner_ord
    WHERE c.user=?1 AND c.chat=?2 AND json_type(c.cite,'$.tap')='text'
      AND c.ord=(SELECT min(ord) FROM change INDEXED BY change_tap
        WHERE user=?1 AND chat=?2 AND ${TAP} IS NOT NULL AND ${TAP}=${tap})
      AND EXISTS (SELECT 1 FROM change INDEXED BY change_tap
        WHERE user=?1 AND chat=?2 AND ${TAP} IS NOT NULL AND ${TAP}=${tap}
        AND json_type(value)='object' AND (op=?3 OR (substr(op,1,6)<>'store.' AND json_extract(value,'$.type')=op)))
      AND NOT EXISTS (SELECT 1 FROM change m INDEXED BY change_tap
        WHERE m.user=?1 AND m.chat=?2 AND ${TAP} IS NOT NULL AND ${TAP}=${tap}
        AND EXISTS (SELECT 1 FROM change INDEXED BY change_undo
          WHERE user=?1 AND chat=?2 AND ${UNDOES} IS NOT NULL AND ${UNDOES}=m.id AND json_type(cite,'$.undoes') IN ('integer','real')))
    ORDER BY c.ord DESC LIMIT ?4`).all(user, chat, STORE_OPS.marker, GM_EDITS);
}

function editsOf(store: Store, user: string, chat: string, ctx: ReadContext, taps: { tap: string }[]): GmView["edits"] {
  if (!taps.length) return [];
  const messageId = store.db.query<{ last: string | null }, [string, string]>(
    "SELECT json_extract(path,'$[#-1].message') AS last FROM chat WHERE user=? AND id=?").get(user, chat)?.last ?? "";
  const members = store.db.query<{ op: string; value: string }, [string, string, string]>(
    `SELECT op,value FROM change INDEXED BY change_tap WHERE user=? AND chat=? AND ${TAP} IS NOT NULL AND ${TAP}=? ORDER BY ord`);
  return taps.map(({ tap }, seq) => {
    const markers: MarkerBody[] = [];
    const events: LedgerEvent[] = [];
    for (const c of members.all(user, chat, tap)) {
      const value = JSON.parse(c.value) as JsonValue;
      if (c.op === STORE_OPS.marker && isRecord(value)) markers.push(value as unknown as MarkerBody);
      const event = eventOf(c.op, value);
      if (event !== null) events.push(event);
    }
    return { messageId, seq, lines: [...markerLines(ctx.state, markers), ...authorLines(ctx.registry, ctx.world, ctx.state, events, 12)], undo: tap };
  });
}

/** Count the pack selectors without building finances, powers or routine pages.
 * Match buildPeopleMoney's party-kind precedence and buildOrgsGm's implicit party. */
function countWorld(ctx: ReadContext, part: GmWorldPart): number {
  const { registry, world, state } = ctx;
  if (part === "routineRoles") {
    if (!optionalQuery(ctx, "castlife.chat_roles")) return 0;
    let count = 0;
    for (const id of Object.keys(objOf(sliceOf(state, "castlife").follow))) if (chatFollow(state, id)?.role != null) count++;
    return count;
  }
  if (part === "orgs") {
    if (!optionalQuery(ctx, "orgs.gm")) return 0;
    let count = partyIdOf(ctx).exists ? 0 : 1;
    for (const id of Object.keys(state.entities)) if (!isGone(state, id) && orgTypeOf(ctx, id) !== null) count++;
    return count;
  }
  if (part === "money") {
    if (!optionalQuery(ctx, "economy.people_money")) return 0;
    const holders = ledgerHolders(ctx);
    let count = Number(Object.hasOwn(state.entities, world.pov));
    for (const [id, e] of Object.entries(state.entities)) {
      if (id === world.pov || !isParty(ctx, id) || ctx.levelOf(id, "money") === 0) continue;
      const kind = ["business", "trust", "household", "group"].find(k => kindIs(registry, world, e.kind, k));
      if (!kind || kind === "household" || holders.has(id) || ownersIn(e.fields).length) count++;
    }
    return count;
  }
  return gmWorldPartCount(registry, world, state, part);
}

/**
 * Each of `ids` in its own words, by the road GM → Edits words an edit (`editsOf`): a marker of his by its `mark_*` line, an event by its
 * author line, read on the head of the chat it was made in. One coherent worker snapshot for the batch.
 */
export async function changeWords(store: Store, user: string, ids: readonly number[]): Promise<Map<number, string>> {
  return (await changeDescriptions(store, user, ids)).words;
}

export async function changeDescriptions(store: Store, user: string, ids: readonly number[], bytes?: number) {
  if (!ids.length) return { words: new Map<number, string>(), oversized: new Set<number>() };
  const result = await store.readChanges(user, { kind: "words", ids, bytes });
  if (result.kind !== "words") throw new Error("change projection");
  return { words: new Map(result.lines), oversized: new Set(result.oversized) };
}

export interface GmPartQuery { part: string; id?: string; ids?: readonly string[]; kind?: string; bytes?: boolean; limit?: number; after?: string; includeGone?: boolean; q?: string; }
const clampEntityLimit = (limit?: number) => (limit === undefined || !Number.isFinite(limit) ? GM_ENTITIES_DEFAULT_LIMIT : Math.max(1, Math.min(GM_ENTITIES_MAX_LIMIT, Math.trunc(limit))));
function entityIdsForList(ctx: ReadContext, ask: Pick<GmPartQuery, "kind" | "includeGone" | "q">): string[] {
  const q = ask.q?.trim().toLowerCase() ?? "";
  return Object.keys(ctx.state.entities).sort().filter((id) => {
    const e = ctx.state.entities[id];
    if (!e || (ask.includeGone !== true && isGone(ctx.state, id))) return false;
    return (ask.kind === undefined || kindIs(ctx.registry, ctx.world, e.kind, ask.kind)) && (q === "" || id.toLowerCase().includes(q) || e.name.toLowerCase().includes(q));
  });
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
function keyOf(store: Store, user: string, chat: string, reality: string | null): string {
  const row = store.db.query<{ head: string | null; revision: string | null; last: number | null }, [string, string]>(
    `SELECT head, revision, (SELECT id FROM change INDEXED BY change_owner_ord WHERE user=?1 AND chat=?2 ORDER BY ord DESC LIMIT 1) AS last
      FROM chat WHERE user=?1 AND id=?2`).get(user, chat);
  const approval = hasTable(store, "approval") ? store.db.query<{ n: number; last: string | null }, [string, string]>("SELECT count(*) AS n, max(id) AS last FROM approval WHERE user=?1 AND chat=?2 AND state='waiting'").get(user, chat) : null;
  const req = hasTable(store, "request") ? store.db.query<{ n: number; last: string | null }, [string, string]>("SELECT count(*) AS n, max(id) AS last FROM request WHERE user=?1 AND chat=?2 AND turn IS NULL AND played=0").get(user, chat) : null;
  const heldKey = approval?.n || req?.n ? `\u0000h${approval?.n ?? 0}:${approval?.last ?? ""}:${req?.n ?? 0}:${req?.last ?? ""}` : "";
  return `${row?.head ?? "~"}\u0000${row?.revision ?? ""}\u0000${row?.last ?? 0}${heldKey}${reality === null ? "" : `\u0000${reality}`}`;
}

function checkedPart(ask: GmPartQuery) {
  const part = ask.part === GM_OUTLINE ? GM_OUTLINE : ask.part === GM_ROSTER ? GM_ROSTER : GM_PARTS.find((p) => p === ask.part);
  const problem = problemOf(ask, part);
  if (problem !== null || part === undefined) throw new RouteError(400, problem ?? "");
  return part;
}

/**
 * One part of the GM view at the chat's head, as `lre.gm.part` answers it; `same` where `since` is the head's key still. With `reality`,
 * the world's parts as they are in that reality, which the page only looks at; his edits are the chat's, worded as the scene reads them.
 */
export function gmPart(store: Store, user: string, chat: string, ask: GmPartQuery, since: string | null, reality: string | null = null, head?: () => StoreState): (GmPartAnswer & { key: string }) | { part: string; id: string | null; key: string; same: true } {
  const part = checkedPart(ask);
  // The worker gives one head reader to one user, chat and reality in this pass.
  const cached = <T>(name: string, read: () => T) => head ? passMemo([head], name, read) : read();
  const key = cached("key", () => keyOf(store, user, chat, reality));
  if (since === key) return { part: ask.part, id: ask.id ?? null, key, same: true };
  const ctx = cached("context", () => chatContext(store, user, chat, reality, head));
  const { registry, world, state } = ctx;
  const active = () => cached("taps", () => editTaps(store, user, chat));
  const refused = () => cached("refused", () => refusedWrites(store, user, chat));
  const heldList = () => cached("held", () => heldWrites(store, user, chat));
  const slimEntities = (opts: Pick<GmPartQuery, "kind" | "includeGone" | "q" | "limit" | "after">) => {
    const matched = entityIdsForList(ctx, opts);
    const start = opts.after !== undefined ? matched.filter((id) => id > opts.after!) : matched;
    const limit = clampEntityLimit(opts.limit);
    const pageIds = start.slice(0, limit);
    return {
      value: buildGmRoster(registry, world, state, { ids: pageIds }),
      next: start.length > limit ? (pageIds.at(-1) ?? null) : null,
      total: matched.length,
    };
  };
  const chatParts: Partial<Record<GmReadPart, () => unknown>> = {
    edits: () => editsOf(store, user, chat, reality === null ? ctx : chatContext(store, user, chat, null, head), active()),
    refused,
    held: heldList,
  };
  const whole = (p: GmReadPart): unknown => chatParts[p]?.() ?? (p === "entities" ? slimEntities({}).value : p === GM_ROSTER ? buildGmRoster(registry, world, state) : buildGmWorldPart(registry, world, state, p as GmWorldPart));
  const answer = readPass((): GmPartAnswer & { next?: string | null; total?: number } => {
    if (part === GM_OUTLINE) {
      const outline: GmOutline = [GM_PARTS[0], GM_ROSTER, ...GM_PARTS.slice(1)]
        .filter((p) => !NOT_HERE.includes(p))
        .map((p) => {
          const count = p === "edits" ? active().length : p === "refused" ? refused().length : p === "held" ? heldList().length
            : p === "entities" ? Math.min(entityIdsForList(ctx, {}).length, GM_ENTITIES_DEFAULT_LIMIT)
            : countWorld(ctx, p === GM_ROSTER ? "entities" : p as GmWorldPart);
          return { part: p, count, ...(ask.bytes === true ? { bytes: Buffer.byteLength(JSON.stringify(whole(p)), "utf8") } : {}) };
        });
      return { part: GM_OUTLINE, id: null, value: outline };
    }
    const pick: GmPick = { ...(ask.ids !== undefined ? { ids: ask.ids } : {}), ...(ask.kind !== undefined ? { kind: ask.kind } : {}) };
    if (ask.id === undefined) {
      if (part === "entities" && pick.ids === undefined) {
        const page = slimEntities(ask);
        return { part, id: null, value: page.value, next: page.next, total: page.total } as unknown as GmPartAnswer & { next: string | null; total: number };
      }
      if (part === GM_ROSTER && pick.ids === undefined && (ask.limit !== undefined || ask.after !== undefined || ask.includeGone !== undefined || ask.q !== undefined)) {
        const page = slimEntities(ask);
        return { part, id: null, value: page.value, next: page.next, total: page.total } as unknown as GmPartAnswer & { next: string | null; total: number };
      }
      if (pick.ids === undefined && pick.kind === undefined) return { part, id: null, value: whole(part) } as GmPartAnswer;
      return { part, id: null, value: part === GM_ROSTER ? buildGmRoster(registry, world, state, pick) : buildGmWorldPart(registry, world, state, part as GmWorldPart, pick) } as GmPartAnswer;
    }
    const keyed = GM_KEYED_PARTS.find((p) => p === part);
    if (keyed === undefined) throw new RouteError(400, `Only ${GM_KEYED_PARTS.join(", ")} take an id.`);
    const id = ask.id;
    if (keyed === "orgs") {
      const ids = optionalQuery(ctx, "orgs.gm") ? gmOrgIds(ctx) : [];
      const named = keyedItem(ids, id, key => key, key => state.entities[key]?.name ?? "Your party");
      if (named !== null && "ambiguous" in named) throw new RouteError(400, `${named.ambiguous.length} have the name ${JSON.stringify(id)}: ${named.ambiguous.join(", ")}; name one by its id.`);
      return named === null ? { part: keyed, id, value: [] } : { part: keyed, id: named.item, value: buildGmWorldPart(registry, world, state, "orgs", { ids: [named.item] }) };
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
export type GmReadDeps = Pick<PlayDeps, "store" | "settings" | "texts" | "writeChatSetting"> & { workers?: Workers };

type GmRequest = { ask: GmPartQuery; since: string | null };
export interface GmBatch {
  brief: StoreBrief;
  user: string;
  chat: string;
  reality: string | null;
  texts: HistoryTexts;
  requests: GmRequest[];
}

export type GmThingsRequest = Omit<GmBatch, "requests"> & ThingsAsk;
type ThingsAsk = (
  { kind: "tidy"; left: readonly string[]; most: number } | { kind: "thing"; entity: string } | { kind: "list"; includePicks?: boolean } | { kind: "picks" }
);

export function projectThings(store: Store, head: () => StoreState, request: GmThingsRequest) {
  try {
    return { answer: readThings(store, head, request) as unknown as JsonValue };
  } catch (error) {
    if (!(error instanceof RouteError)) throw error;
    return { status: error.status, message: error.message, fields: error.fields };
  }
}

function readThings(store: Store, head: () => StoreState, request: GmThingsRequest) {
  const { user, chat, reality } = request;
  return withLines(partLines(request.texts), () => {
    const ctx = chatContext(store, user, chat, reality, head);
    if (request.kind === "list") return readPass(() => ({ list: request.includePicks ? thingsList(ctx) : thingsListLean(ctx), here: gmThingsList(ctx) }));
    if (request.kind === "picks") return readPass(() => ({ pick: thingPicks(ctx) }));
    const away = elsewhere(head(), reality);
    const path = away === null ? pathEventsAtHead(store.user(user), chat) : [];
    if (request.kind === "tidy") return readPass(() => ({ tidy: tidyRun(tidyFindings(ctx, path), new Set(request.left), request.most) }));
    return thingDetail(ctx, request.entity, away, path);
  });
}

function thingDetail(ctx: ReadContext, entity: string, away: string | null, path: PathEvent[]) {
  return readPass(() => {
    const thing = thingPage(ctx, entity);
    return thing && { thing, pick: thingPicks(ctx), gm: gmThingExtras(ctx.registry, ctx, path, entity, away === null ? tidyFindings(ctx, path) : [], HISTORY) };
  });
}

// Worker-local. Reuse only parsed guidance, never a user's head across
// transactions. A changed, removed or newly enabled part replaces the set.
let wording: { texts: GmBatch["texts"]; lines: ReturnType<typeof linesOf> } | undefined;
function partLines(texts: GmBatch["texts"]) {
  const held = wording;
  if (held && Object.keys(held.texts).length === Object.keys(texts).length &&
      Object.entries(texts).every(([k, v]) => held.texts[k] === v)) return held.lines;
  wording = { texts, lines: linesOf(texts) };
  return wording.lines;
}

export function projectParts(store: Store, head: () => StoreState, batch: GmBatch) {
  const { user, chat, reality, requests } = batch;
  const lines = partLines(batch.texts);
  const answers = new Map<string, ReturnType<typeof gmPart>>();
  return withLines(lines, () => readPass(() => requests.map(({ ask, since }) => {
    try {
      const key = JSON.stringify([ask, since]);
      let answer = answers.get(key);
      if (!answer) {
        answer = gmPart(store, user, chat, ask, since, reality, head);
        answers.set(key, answer);
      }
      return { answer };
    } catch (error) {
      if (!(error instanceof RouteError)) throw error;
      return { status: error.status, message: error.message };
    }
  })));
}

/** World opens several parts together. Share the guidance read, head and pass.
 * A cancelled request releases just its own interest in that snapshot. */
function partReader({ store, texts, workers }: GmReadDeps) {
  type Pending = GmRequest & PromiseWithResolvers<ReturnType<typeof gmPart>> & { signal?: AbortSignal };
  const batches = new Map<string, Pending[]>();
  // One answer per world part for the last authenticated page. As for
  // chatView, a saved history file advances linesGiven. The chat's own
  // edit log always reads its current effective wording.
  let last: { stamp: string; answers: Map<string, { ask: string; value: ReturnType<typeof gmPart> }> } | undefined;
  function pageStamp(user: string, chat: string, reality: string | null) {
    const m = store.projections.mark(user, chat);
    return m && JSON.stringify([user, chat, reality, m.node, m.revision, m.source_mark, m.updated_at,
      keyOf(store, user, chat, reality), linesGiven()]);
  }
  async function send(key: string, group: Pending[], user: string, chat: string, reality: string | null) {
    const controller = new AbortController();
    const release = () => {
      for (const p of group) if (p.signal?.aborted) p.reject(p.signal.reason);
      if (group.every(p => p.signal?.aborted)) controller.abort();
    };
    try {
      const version = linesGiven();
      const [wording] = await Promise.all([historyTexts(texts(user, chat)), store.projections.ensureReady(user, chat)]);
      batches.delete(key);
      for (const p of group) p.signal?.addEventListener("abort", release, { once: true });
      release();
      const active = group.filter(p => !p.signal?.aborted);
      if (!active.length) return;
      const stamp = version === linesGiven() ? pageStamp(user, chat, reality) : null;
      const requests = active.map(({ ask, since }) => ({ ask, since }));
      const results = await workers!.run("gmParts", {
        brief: store.workerBrief(), user, chat, reality, requests, texts: wording,
      }, [], { signal: controller.signal });
      const keep = stamp && pageStamp(user, chat, reality) === stamp;
      if (keep && last?.stamp !== stamp) last = { stamp, answers: new Map() };
      for (const [i, p] of active.entries()) {
        const result = results[i]!;
        if (p.signal?.aborted) p.reject(p.signal.reason);
        else if (result.answer) {
          if (keep && last && p.since === null && p.ask.part !== "edits" && !p.ask.id && !p.ask.ids &&
              result.answer.key === keyOf(store, user, chat, reality)) {
            last.answers.set(p.ask.part, { ask: JSON.stringify(p.ask), value: result.answer });
          }
          p.resolve(result.answer);
        } else p.reject(new RouteError(result.status, result.message));
      }
    } catch (error) {
      if (batches.get(key) === group) batches.delete(key);
      for (const p of group) p.reject(error);
    } finally {
      for (const p of group) p.signal?.removeEventListener("abort", release);
    }
  }
  return async (user: string, chat: string, ask: GmPartQuery, since: string | null, reality: string | null = null, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (since !== null) {
      checkedPart(ask);
      if (since === keyOf(store, user, chat, reality)) return { part: ask.part, id: ask.id ?? null, key: since, same: true as const };
    }
    if (!workers) {
      const lines = linesOf(await historyTexts(texts(user, chat)));
      return store.afar(() => withLines(lines, () => gmPart(store, user, chat, ask, since, reality)));
    }
    const found = last?.answers.get(ask.part);
    if (found && since === null && found.ask === JSON.stringify(ask) && last?.stamp === pageStamp(user, chat, reality)) return found.value;
    const key = JSON.stringify([user, chat, reality]);
    const pending = { ...Promise.withResolvers<ReturnType<typeof gmPart>>(), ask, since, signal };
    const group = batches.get(key);
    if (group) group.push(pending);
    else {
      const first = [pending];
      batches.set(key, first);
      void send(key, first, user, chat, reality);
    }
    return pending.promise;
  };
}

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
    part: partReader(deps),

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
        limit: shape.optional(T, "Maximum entities/roster entries (default 50, max 200)."),
        after: shape.optional(T, "Cursor entity id to continue after (exclusive)."),
        cursor: shape.optional(T, "Alias for after."),
        includeGone: shape.optional(T, "`true` to include gone entities; excluded by default."),
        q: shape.optional(T, "Case-insensitive substring filter over entity id and name."),
        since: shape.optional(T, "The key of the answer held."),
        bytes: shape.optional(T, "`true`: the outline tells each part's bytes."),
        reality: looked,
      },
      reply: answer,
      handle: async ({ user, params, query, signal }) => {
        const after = query.after ?? query.cursor;
        const limit = query.limit !== undefined && query.limit !== "" ? Number(query.limit) : undefined;
        const ask: GmPartQuery = { part: params.part, ...(query.id ? { id: query.id } : {}), ...(query.ids ? { ids: query.ids.split(",") } : {}), ...(query.kind ? { kind: query.kind } : {}), ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}), ...(after ? { after } : {}), ...(query.includeGone === "true" ? { includeGone: true } : query.includeGone === "false" ? { includeGone: false } : {}), ...(query.q ? { q: query.q } : {}), ...(query.bytes === "true" ? { bytes: true } : {}) };
        return (await desk.part(user, params.chat, ask, query.since || null, query.reality ?? null, signal)) as unknown as JsonValue;
      },
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/gm/things",
      access: "page",
      group: "state",
      does: "GM → Things' lean list of the chat at its head (omitting `pick` unless `includePicks=true`; fetch pickers from `/gm/things/picks`).",
      query: { reality: looked, includePicks: shape.optional(T, "`true` to include the full `pick` map.") },
      reply: answer,
      handle: ({ user, params, query }) => things.list(user, params.chat, query.reality ?? null, query.includePicks === "true"),
    }),
    route({
      method: "GET",
      path: "/api/v1/chats/:chat/gm/things/picks",
      access: "page",
      group: "state",
      does: "GM → Things' transfer and holder pickers at the chat's head: places, people, containers and parties.",
      query: { reality: looked },
      reply: answer,
      handle: ({ user, params, query }) => things.picks(user, params.chat, query.reality ?? null),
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
            const head = s.projectedHead(params.chat).state;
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
  const awayRead = async (user: string, chat: string, reality: string | null, ask: ThingsAsk) => {
    await store.projections.ensureReady(user, chat);
    const result = await deps.workers!.run("gmThings", { brief: store.workerBrief(), user, chat, reality, ...ask,
      texts: await historyTexts(deps.texts(user, chat)) });
    if (result.status !== undefined) throw new RouteError(result.status, result.message, result.fields);
    return result.answer;
  };
  const read = async <T>(user: string, chat: string, run: (ctx: ReadContext) => T, reality: string | null = null): Promise<JsonValue> =>
    {
      await store.projections.ensureReady(user, chat);
      return store.afar(() => readPass(() => run(chatContext(store, user, chat, reality,
        () => store.user(user).projectedHead(chat).state))) as unknown as JsonValue);
    };
  /**
   * Reads the chat's head context and, when looking at the scene's reality, its path events across two guarded `Store.afar` steps
   * checked by `stateKey(chat, null)` with bounded stale retries so continuous writes cannot spin indefinitely.
   */
  const headWithPath = async (user: string, chat: string, reality: string | null): Promise<{ ctx: ReadContext; away: string | null; path: PathEvent[] }> => {
    const s = store.user(user);
    await s.projections.ensureReady(chat);
    for (let attempt = 0; attempt < HEAD_PATH_RETRIES; attempt++) {
      const first = await store.afar(() => {
        const state = s.projectedHead(chat).state;
        const ctx = chatContext(store, user, chat, reality, () => state);
        const mark = s.stateKey(chat, null);
        const away = elsewhere(state, reality);
        return { ctx, mark, away };
      });
      if (first.away !== null) return { ctx: first.ctx, away: first.away, path: [] };
      const missedCache = new Map<string, Set<number>>();
      const events = await store.afar((): { stale: true } | { stale: false; path: PathEvent[] } => {
        if (s.stateKey(chat, null) !== first.mark) return { stale: true };
        return { stale: false, path: pathEventsAtHead(s, chat, missedCache) };
      });
      if (!events.stale) return { ctx: first.ctx, away: first.away, path: events.path };
    }
    throw new RouteError(409, "The chat's state changed repeatedly while reading its history; read it again.");
  };
  /**
   * Tidy up's run at the chat's head: every finding of the kept finder, less those he left, at most `things.maxTidyFindings`; in a
   * reality looked into, what does not add up there as it stands, the path's events being the scene's.
   */
  const tidy = async (user: string, chat: string, reality: string | null = null): Promise<JsonValue> => {
    const { taps } = await deps.settings(user, chat);
    if (deps.workers) return awayRead(user, chat, reality, { kind: "tidy", left: taps.tidy.left, most: taps.tidyRunMost });
    const { ctx, path } = await headWithPath(user, chat, reality);
    return readPass(() => ({ tidy: tidyRun(tidyFindings(ctx, path), new Set(taps.tidy.left), taps.tidyRunMost) })) as unknown as JsonValue;
  };
  return {
    tidy,
    /** GM → Things' list of the chat at its head; omits `pick` unless `includePicks` is true. */
    list: async (user: string, chat: string, reality: string | null = null, includePicks = false): Promise<JsonValue> =>
      deps.workers ? awayRead(user, chat, reality, { kind: "list", includePicks }) : read(user, chat, (ctx) => ({ list: includePicks ? thingsList(ctx) : thingsListLean(ctx), here: gmThingsList(ctx) }), reality),
    /** GM → Things' transfer and holder pickers at the chat's head. */
    picks: async (user: string, chat: string, reality: string | null = null): Promise<JsonValue> =>
      deps.workers ? awayRead(user, chat, reality, { kind: "picks" }) : read(user, chat, (ctx) => ({ pick: thingPicks(ctx) }), reality),
    /**
     * A thing's page as the GM reads it: the page, the pickers, and what the GM's adds (its rest, why it is had, its history in this chat
     * over the path's events, its findings). In a reality looked into, the thing as it is there, with no history and no findings: the
     * path's events are the scene's.
     */
    thing: async (user: string, chat: string, entity: string, reality: string | null = null): Promise<JsonValue> => {
      const result = deps.workers ? await awayRead(user, chat, reality, { kind: "thing", entity })
        : await headWithPath(user, chat, reality).then(({ ctx, away, path }) => thingDetail(ctx, entity, away, path));
      if (!result) throw new RouteError(404, `Chat ${chat} has no thing ${entity}.`);
      return result as unknown as JsonValue;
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
