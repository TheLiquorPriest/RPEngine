// The Assistant's `gm_desk` family: what the user does on the GM page, for a user who asks the Assistant to do it. The reads are the GM
// view of the chat (everything as it stands, secrets included, so behind the thread's spoiler gate: `call.gate`), a person's day and
// the edits he made; the writes are the page's own edits, each one edit of his with its Undo: the operations (a field, a spawn, a
// money correction, an organization, a track's stage, a character's mind, a routine), a time control, and what the chat plays by from
// now on. Each calls the service the GM routes call (`src/play/desk.ts`), which the play area gives once its routes are made. There is
// no tool that runs the minds: this build has no route that does (`src/ui/kept/calls/`: `lre.minds` is served by none). Words:
// `.tools/<tool>.md`, `.tools/gm_desk.md`, `.prompts/gm_desk-answers.md`.

import type { JsonObject, JsonValue } from "rp-harness/contract";
import { RouteError } from "../../app";
import { TIME_CONTROLS } from "../../engine/events";
import type { Reply } from "../../iface/kit";
import { OBJECT, oneOf, TEXT, WHOLE, YES_NO } from "../../iface/kit";
import type { GmDesk } from "../../play/desk";
import type { OwnChange } from "../../play/own";
import { CHECK_TIMINGS, RETRY_RULES } from "../../shared/adjudication";
import { CLAIM_MODES } from "../../shared/claims";
import { GM_OUTLINE, GM_PARTS, GM_ROSTER } from "../../shared/gm-parts";
import { BANDS, DOMAINS } from "../../shared/ids";
import { isRecord } from "../../shared/json";
import { parsePointer, pointerOf } from "../../shared/json-patch";
import { type AssistantCall, type AssistantFamily, type AssistantSpec, receipt } from "../kit";

declare module "../../app/hooks" {
  interface AssistantServices {
    /** The GM page's work as functions (`src/play/desk.ts`), which the play area gives once its routes are made; throws before then. */
    gmdesk: () => GmDesk;
  }
}

/** The parts of the GM view a read names, besides a person's day and whose routines the chat changed, and what the chat plays by now. */
const READS = ["day", "routines_changed", "own_values"] as const;

function textOf(args: JsonObject, name: string): string | undefined {
  const value = args[name];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function wholeOf(args: JsonObject, name: string): number | undefined {
  const value = args[name];
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

/** What a refusal of the service says, in RPE's words: nothing was changed. */
function refused(call: AssistantCall, error: RouteError): Reply {
  return call.reply().line("refused", { words: error.message, status: error.status }).fail();
}

/**
 * Runs a tool's work on the service the GM routes call. The service refuses in words (a `RouteError`: a part that cannot be read as asked, a
 * person who is not in the chat), and those are said to the model as the answer; any other throw is a fault, which the kit answers and logs.
 */
async function acting(call: AssistantCall, work: (desk: GmDesk, chat: string) => Promise<Reply>): Promise<Reply> {
  const desk = call.deps.services.gmdesk?.();
  if (desk === undefined || call.chat === null) return call.reply().line("unavailable").fail();
  try {
    return await work(desk, call.chat);
  } catch (error) {
    if (!(error instanceof RouteError)) throw error;
    return refused(call, error);
  }
}

/** The answer of a tool whose answer holds what the player is not meant to know, while the thread's gate is shut: nothing was read. */
function shut(call: AssistantCall): Reply {
  return call.reply().line("gate_shut", { tool: call.tool }).fail();
}

/** The keys or indexes a value holds, for the answer that finds nothing where a path points. */
function holdsOf(value: JsonValue): string {
  if (Array.isArray(value)) return value.length === 0 ? "it is an empty list" : `indexes 0 to ${value.length - 1}`;
  if (isRecord(value)) return `${Object.keys(value).slice(0, 60).join(", ")}`;
  return "it holds no more";
}

/** Where `tokens` lead in `root`: an index of a list, or an item of it by its id or name; a key of an object. The tokens as they resolved, and the value there, or the deepest value that exists. */
function resolve(root: JsonValue, tokens: readonly string[]): { at: string[]; value: JsonValue } | { at: string[]; holds: string } {
  let value = root;
  const at: string[] = [];
  for (const token of tokens) {
    let next: JsonValue | undefined;
    let named = token;
    if (Array.isArray(value)) {
      const index = /^(0|[1-9]\d*)$/.test(token) ? Number(token) : value.findIndex((item) => isRecord(item) && (item.id === token || item.name === token || (isRecord(item.page) && (item.page.id === token || item.page.name === token))));
      next = value[index];
      named = String(index);
    } else if (isRecord(value) && Object.hasOwn(value, token)) next = value[token];
    if (next === undefined) return { at, holds: holdsOf(value) };
    at.push(named);
    value = next;
  }
  return { at, value };
}

/** A page of a list's or object's entries from `from`, `limit` of them at most. */
function pageOf(value: JsonValue, from: number, limit: number | undefined): { value: JsonValue; from: number; to: number; count: number } | null {
  if (!Array.isArray(value) && !isRecord(value)) return null;
  const entries = Array.isArray(value) ? value : Object.entries(value);
  const start = Math.min(Math.max(0, from), entries.length);
  const end = limit === undefined ? entries.length : Math.min(entries.length, start + Math.max(1, limit));
  const page = Array.isArray(value) ? value.slice(start, end) : Object.fromEntries((entries as [string, JsonValue][]).slice(start, end));
  return { value: page, from: start, to: end, count: entries.length };
}

const gmRead: AssistantSpec = {
  name: "gm_read",
  tier: "read",
  at: "chat",
  properties: { part: oneOf([GM_OUTLINE, GM_ROSTER, ...GM_PARTS, ...READS]), id: TEXT, ids: TEXT, kind: TEXT, day: WHOLE, path: TEXT, from: WHOLE, limit: WHOLE },
  required: [],
  example: { part: "money", id: "danny_okafor", path: "/0/accounts" },
  async run(args, call) {
    const part = textOf(args, "part") ?? GM_OUTLINE;
    // What the chat plays by is the player's own setting, not a spoiler; every other read is the GM's, everything as it stands.
    if (part !== "own_values" && !call.gate) return shut(call);
    return await acting(call, async (desk, chat) => {
      const { user } = call.scope;
      const reply = call.reply();
      const id = textOf(args, "id");
      let answer: { part: string; id: string | null; value: JsonValue; key?: string };
      if (part === "own_values") answer = { part, id: null, value: (await desk.values(user, chat)) as unknown as JsonValue };
      else if (part === "routines_changed") answer = { part, id: null, value: desk.changed(user, chat) };
      else if (part === "day") {
        if (id === undefined) return reply.line("needs_person").fail();
        answer = { part, id, value: desk.day(user, chat, id, "gm", wholeOf(args, "day")) };
      } else {
        const ids = textOf(args, "ids");
        const kind = textOf(args, "kind");
        const read = await desk.part(user, chat, { part, ...(id === undefined ? {} : { id }), ...(ids === undefined ? {} : { ids: ids.split(",").map((i) => i.trim()) }), ...(kind === undefined ? {} : { kind }) }, null);
        if ("same" in read) return reply.line("needs_person").fail();
        answer = { part: read.part, id: read.id, value: read.value as unknown as JsonValue, key: read.key };
      }
      const path = textOf(args, "path");
      let tokens: string[] = [];
      try {
        tokens = path === undefined ? [] : parsePointer(path);
      } catch {
        return reply.line("gm_bad_path", { at: path ?? "" }).fail();
      }
      const found = resolve(answer.value, tokens);
      if ("holds" in found) return reply.line("gm_nothing_at", { part, at: path ?? "", holds: found.holds }).fail();
      const from = wholeOf(args, "from");
      const limit = wholeOf(args, "limit");
      const paged = from !== undefined || limit !== undefined ? pageOf(found.value, from ?? 0, limit) : null;
      const at = pointerOf(found.at);
      const data: JsonObject = { part: answer.part, id: answer.id, at, value: paged === null ? found.value : paged.value, ...(answer.key === undefined ? {} : { key: answer.key }), ...(paged === null ? {} : { from: paged.from, to: paged.to, count: paged.count }) };
      return reply.line("gm_read", { part: answer.part, has_at: at !== "", at, paged: paged !== null, from: paged?.from ?? 0, to: paged?.to ?? 0, count: paged?.count ?? 0, more: paged !== null && paged.to < paged.count }).data(data);
    });
  },
};

const gmEditsList: AssistantSpec = {
  name: "gm_edits_list",
  tier: "read",
  at: "chat",
  properties: {},
  required: [],
  example: {},
  async run(_args, call) {
    if (!call.gate) return shut(call);
    return await acting(call, async (desk, chat) => {
      const read = await desk.part(call.scope.user, chat, { part: "edits" }, null);
      if ("same" in read) return call.reply().line("edits_none").data({ edits: [] });
      const edits = read.value as unknown as JsonValue;
      const n = Array.isArray(edits) ? edits.length : 0;
      if (n === 0) return call.reply().line("edits_none").data({ edits: [] });
      return call.reply().line("edits_listed", { n, one: n === 1 }).data({ edits });
    });
  },
};

/** The operations a call names: a list of objects, each naming its `op`; none where it names none. */
function opsOf(args: JsonObject): JsonValue[] | null {
  const ops = args.ops;
  return Array.isArray(ops) && ops.length > 0 && ops.every((o) => isRecord(o) && typeof o.op === "string") ? ops : null;
}

/** What an edit of his came to, said in the family's lines, with the receipt that names its Undo. */
function edited(call: AssistantCall, done: { applied: boolean; undo: string | null; words: string; reports: string[]; units: number[] }, line: { done: string; not: string }, fields: Record<string, string | number | boolean>): Reply {
  const reply = call.reply();
  if (!done.applied || done.undo === null) return reply.line(line.not, { ...fields, words: done.words }).fail();
  return receipt(reply.line(line.done, { ...fields, undo: done.undo, words: done.words, has_words: done.words !== "", reports: done.reports.join(" "), has_reports: done.reports.length > 0 }).data({ undo: done.undo, reports: done.reports }), { changed: [`edit ${done.undo}`], changes: done.units });
}

/** The tools that edit by operations: the one call, which the three tools' own words tell apart. */
function editing(name: "gm_edit" | "gm_mind_edit" | "gm_routine_change", example: JsonObject): AssistantSpec {
  return {
    name,
    tier: "write",
    at: "chat",
    properties: { ops: { type: "array", items: OBJECT }, tell: YES_NO },
    required: ["ops"],
    example,
    async run(args, call) {
      const ops = opsOf(args);
      if (ops === null) return call.reply().line("needs_ops", { tool: name }).fail();
      return await acting(call, async (desk, chat) => {
        const tell = typeof args.tell === "boolean" ? args.tell : undefined;
        return edited(call, await desk.edit(call.scope.user, chat, ops, tell), { done: "edit_done", not: "edit_not_done" }, { n: ops.length, one: ops.length === 1 });
      });
    },
  };
}

const gmEditUndo: AssistantSpec = {
  name: "gm_edit_undo",
  tier: "write",
  at: "chat",
  properties: { edit: TEXT },
  required: ["edit"],
  example: { edit: "4f6c0f5e-4a0d-4d38-9a43-0c8a5d1d3c11" },
  async run(args, call) {
    const edit = textOf(args, "edit");
    if (edit === undefined) return call.reply().line("needs_edit").fail();
    return await acting(call, async (desk, chat) => {
      const undone = await desk.undo(call.scope.user, chat, edit);
      const reply = call.reply();
      if (!undone.applied) return reply.line("undo_not_done", { words: undone.words, has_words: undone.words !== "" }).fail();
      return receipt(reply.line("edit_undone", { edit, words: undone.words, has_words: undone.words !== "" }).data({ edit }), { changed: [`edit ${edit}`], changes: [] });
    });
  },
};

const gmTime: AssistantSpec = {
  name: "gm_time",
  tier: "write",
  at: "chat",
  properties: { control: oneOf(TIME_CONTROLS), scope: OBJECT, to: { anyOf: [TEXT, { type: "number" }, YES_NO, OBJECT] } },
  required: ["control", "to"],
  example: { control: "pause", scope: { all: true }, to: true },
  async run(args, call) {
    const control = textOf(args, "control");
    if (control === undefined || args.to === undefined) return call.reply().line("needs_control").fail();
    const scope = isRecord(args.scope) ? args.scope : { all: true };
    return await acting(call, async (desk, chat) => edited(call, await desk.time(call.scope.user, chat, { control, scope, to: args.to as JsonValue }), { done: "time_set", not: "time_not_set" }, { control }));
  },
};

/** A level a change names: a whole number from 0 to 4. */
function levelOf(args: JsonObject, name: string): number | undefined {
  const value = wholeOf(args, name);
  return value !== undefined && value >= 0 && value <= 4 ? value : undefined;
}

function oneOfOf<T extends string>(args: JsonObject, name: string, values: readonly T[]): T | undefined {
  return values.find((v) => v === args[name]);
}

function shareOf(args: JsonObject, name: string, nullable: boolean): number | null | undefined {
  const value = args[name];
  if (value === null) return nullable ? null : undefined;
  return typeof value === "number" && value >= 0 && value <= 1 ? value : undefined;
}

/** The change to what the chat plays by that a call names, or the names of the arguments it lacks or gives wrong. */
function changeOf(args: JsonObject): OwnChange | { wants: string } {
  const kind = textOf(args, "kind");
  const domain = oneOfOf(args, "domain", DOMAINS);
  const band = oneOfOf(args, "band", BANDS);
  const to = levelOf(args, "to");
  switch (kind) {
    case "level":
      return domain === undefined || to === undefined ? { wants: "domain, to" } : { kind, domain, to };
    case "cap":
      return band === undefined || domain === undefined || to === undefined ? { wants: "band, domain, to" } : { kind, band, domain, to };
    case "claims": {
      const mode = oneOfOf(args, "mode", CLAIM_MODES);
      const capped = typeof args.capped === "boolean" ? args.capped : undefined;
      if ((args.mode !== undefined && mode === undefined) || (args.capped !== undefined && capped === undefined)) return { wants: "mode, capped" };
      return { kind, ...(mode === undefined ? {} : { mode }), ...(capped === undefined ? {} : { capped }) };
    }
    case "claims-world":
    case "checks-world":
      return { kind };
    case "checks": {
      const when = oneOfOf(args, "when", CHECK_TIMINGS);
      const retry = oneOfOf(args, "retry", RETRY_RULES);
      const riskyAt = shareOf(args, "riskyAt", false);
      const trivialAt = shareOf(args, "trivialAt", true);
      const impossibleAt = shareOf(args, "impossibleAt", true);
      const retryAfter = wholeOf(args, "retryAfter");
      const wrong = [
        ["when", args.when !== undefined && when === undefined],
        ["retry", args.retry !== undefined && retry === undefined],
        ["riskyAt", args.riskyAt !== undefined && riskyAt === undefined],
        ["trivialAt", args.trivialAt !== undefined && trivialAt === undefined],
        ["impossibleAt", args.impossibleAt !== undefined && impossibleAt === undefined],
        ["retryAfter", args.retryAfter !== undefined && (retryAfter === undefined || retryAfter < 0 || retryAfter > 10_080)],
      ].flatMap(([name, bad]) => (bad ? [name as string] : []));
      if (wrong.length > 0) return { wants: wrong.join(", ") };
      return {
        kind,
        ...(when === undefined ? {} : { when }),
        ...(riskyAt === undefined || riskyAt === null ? {} : { riskyAt }),
        ...(trivialAt === undefined ? {} : { trivialAt }),
        ...(impossibleAt === undefined ? {} : { impossibleAt }),
        ...(retry === undefined ? {} : { retry }),
        ...(retryAfter === undefined ? {} : { retryAfter }),
      };
    }
    default:
      return { wants: "kind" };
  }
}

const gmMarker: AssistantSpec = {
  name: "gm_marker",
  tier: "write",
  at: "chat",
  properties: {
    kind: oneOf(["level", "cap", "claims", "claims-world", "checks", "checks-world"]),
    domain: oneOf(DOMAINS),
    band: oneOf(BANDS),
    to: WHOLE,
    mode: oneOf(CLAIM_MODES),
    capped: YES_NO,
    when: oneOf(CHECK_TIMINGS),
    riskyAt: { type: "number" },
    trivialAt: { anyOf: [{ type: "number" }, { type: "null" }] },
    impossibleAt: { anyOf: [{ type: "number" }, { type: "null" }] },
    retry: oneOf(RETRY_RULES),
    retryAfter: WHOLE,
  },
  required: ["kind"],
  example: { kind: "level", domain: DOMAINS[0] ?? "", to: 2 },
  async run(args, call) {
    const change = changeOf(args);
    if ("wants" in change) return call.reply().line("marker_needs", { kind: textOf(args, "kind") ?? "", wants: change.wants }).fail();
    return await acting(call, async (desk, chat) => edited(call, await desk.marker(call.scope.user, chat, change), { done: "marker_set", not: "marker_not_set" }, { kind: change.kind }));
  },
};

export const family: AssistantFamily = {
  name: "gm_desk",
  tools: [
    gmRead,
    gmEditsList,
    editing("gm_edit", { ops: [{ op: "set", entity: "danny_okafor", field: "mood", value: "calm" }] }),
    gmEditUndo,
    gmTime,
    editing("gm_mind_edit", { ops: [{ op: "mind_pin", entity: "danny_okafor", level: "live" }] }),
    editing("gm_routine_change", { ops: [{ op: "routine_follow", entity: "danny_okafor", mode: "no_invitations" }] }),
    gmMarker,
  ],
};
