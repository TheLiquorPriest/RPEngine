// `world_apply` (plan §6.8): a list of everyday operations applied in order, each with its lane and
// its provenance. The call is read whole first, on a copy of the state: anything it cannot read (a
// name that is not there, a value that is none of the choices) answers the whole call, and nothing
// is recorded. Then the user's setting for each lane is asked through the contract's approvals and
// never decided here: an operation whose lane is Never, or that the user declines, is left out, and
// the rest are worked out again without it. What is left is recorded in one write, and the answer
// says what changed, how it now stands, and what did not add up. A searchable tool that writes is
// run the same way, as a call of one operation (`readOperation`, `runOperations`); it names its
// lane, so RPH's gate asks the user's setting for it before it runs, and it is not asked again here.

import type { CallLane } from "../shared/host-contracts";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { placeOfEntity } from "../engine/scope";
import type { PathEvent } from "../engine/thing-gm";
import { exactThingName, itemAdviceFits, tidyFindings } from "../engine/thing-tidy";
import { isThing } from "../engine/things";
import { PLACE_EVENT } from "../engine/places-in-play";
import type { Rejection } from "../engine/registry";
import { DRAFT_EVENT } from "../engine/world-draft";
import { isRecord } from "../shared/json";
import { normalizePositionalArg } from "../shared/moves";
import { sessionDisplayName } from "../shared/session-name";
import { prepareBases } from "../places/prepare";
import { aboutOf, eventOf } from "../store/fold";
import { type ChangeRow, type Lane, PRECISIONS, STANDINGS, STORE_OPS, type StoreState } from "../store/types";
import { classifyWorldOp, improviseBoxFlags, type ImprovisedTarget, summarizeNear } from "./improvise";
import { type Call, NUMBER, OBJECT, oneOf, Reply, TEXT, TEXTS, type ToolSpec, TRIAL_WRITE_ARG, WHOLE, YES_NO } from "./kit";
import { isWorldMakingOp, isWorldNearLook, localNearSearch, type NearAsk, type NearResult, renderNear } from "./near";
import { type OpContext, type OpDef, tellUnread, type Unread, WRITE_OPS_BY_NAME } from "./ops";
import { ACT_OPS } from "./ops-act";
import { DELIVER_OP, prepareDeliveries, PROMISE_OP } from "./ops-promise";
import { prepareStage, STAGE_OP } from "./ops-stage";
import { isItemReviewer, reviewHead, reviewItemPairs, THING_OPS, visibleEntity } from "./ops-things";
import { TIME_OPS } from "./ops-time";
import { VALUE_OPS } from "./ops-values";
import { readingOr, readingOrOffThread, unreadable } from "./fixed";
import { nearestOf, type Reading } from "./reading";
import { emitImprovisedLine, PROVENANCE_PROPERTIES, type Provenance, provenanceOf } from "./source";
import { type Fields, textOf } from "./texts";
import { isOffstageCall, recordedHourText, runInTrial } from "./trials";
import { findWorldOverwrites, laterPathContext, type OverwriteHit, reportOverwrites } from "./replaced-later";
import { answerDraftOffThread, commit, Draft } from "./writing";

/** The everyday operations, in the order the plan names them, plus `stage` (4.68), `promise` & `deliver` (4.69), and `act`, which carries out one of the world's own actions (plan §6.5). */
export const OPERATION_NAMES = ["move", "place", "give", "wear", "store", "pay", "pass_time", "set", "fact", "quest", "relate", "spawn", "stage", "promise", "deliver", "horizon", "act", "merge"] as const;

const BY_NAME: ReadonlyMap<string, OpDef> = new Map([...THING_OPS, ...TIME_OPS, ...VALUE_OPS, ...ACT_OPS, STAGE_OP, PROMISE_OP, DELIVER_OP].map((d) => [d.name, d]));

/** Every operation, in the plan's order. */
export const OPERATIONS: readonly OpDef[] = OPERATION_NAMES.map((name) => {
  const def = BY_NAME.get(name);
  if (def === undefined) throw new Error(`no operation ${name}`);
  return def;
});

/** Searchable write operations that engine answers (`paid_from`, `order_kept`) also point `world_apply` at. */
const EXTRA_APPLY_OPS = ["money_move", "order"] as const;

/** The arguments an operation may carry, each once, whichever operations read it: the file says what each is. The operation's name, the lane, and a fact's precision, standing and source are choices. */
export const OPERATION_PROPERTIES: Record<string, JsonObject> = {
  op: oneOf([...OPERATION_NAMES, ...EXTRA_APPLY_OPS]),
  who: TEXT,
  what: TEXT,
  keep: TEXT,
  drop: TEXT,
  expected: TEXT,
  to: TEXT,
  from: TEXT,
  at: TEXT,
  on: TEXT,
  by: TEXT,
  in: TEXT,
  with: TEXTS,
  how: TEXT,
  until: TEXT,
  off: YES_NO,
  slot: TEXT,
  away: YES_NO,
  driving: YES_NO,
  amount: NUMBER,
  for: TEXT,
  goods: TEXT,
  qty: WHOLE,
  reason: TEXT,
  method: TEXT,
  posting: TEXT,
  due: TEXT,
  paid: YES_NO,
  receive: TEXT,
  minutes: NUMBER,
  seconds: NUMBER,
  rounds: WHOLE,
  world_terms: YES_NO,
  about: TEXT,
  key: TEXT,
  value: {},
  replaces: TEXT,
  part: TEXT,
  beat: TEXT,
  table: TEXT,
  way: TEXT,
  along: { anyOf: [NUMBER, TEXT] },
  vehicle: TEXT,
  size: { anyOf: [TEXT, { type: "array", items: { type: "integer", minimum: 1 }, minItems: 2, maxItems: 2 }] },
  ways: { type: "array", items: { type: "object", properties: { to: TEXT, minutes: NUMBER, km: NUMBER, mode: TEXT, one_way: YES_NO } } },
  features: {
    type: "array",
    items: {
      anyOf: [
        TEXT,
        {
          type: "object",
          properties: {
            name: TEXT,
            square: { type: "array", items: { type: "integer", minimum: 1 } },
            zone: TEXT,
            size: { anyOf: [WHOLE, { type: "array", items: { type: "integer", minimum: 1 } }] },
            blocks: YES_NO,
          },
        },
      ],
    },
  },
  present: {
    type: "array",
    items: {
      anyOf: [
        TEXT,
        {
          type: "object",
          properties: {
            who: TEXT,
            what: TEXT,
            square: { type: "array", items: { type: "integer", minimum: 1 } },
            beside: TEXT,
            near: TEXT,
            zone: TEXT,
            on: TEXT,
          },
        },
      ],
    },
  },
  base: TEXT,
  sources: { type: "array", items: { anyOf: [TEXT, { type: "object", properties: { entry: TEXT, aspect: TEXT } }] } },
  things: {
    type: "array",
    items: {
      type: "object",
      properties: {
        name: TEXT,
        kind: TEXT,
        in: TEXT,
        at: TEXT,
        way: TEXT,
        along: { anyOf: [NUMBER, TEXT] },
        settled: { anyOf: [TEXT, TEXTS] },
        for: TEXT,
        sources: { type: "array", items: { anyOf: [TEXT, { type: "object", properties: { entry: TEXT, aspect: TEXT } }] } },
      },
    },
  },
  settled: { anyOf: [TEXT, TEXTS] },
  organization: TEXT,
  group: TEXT,
  business: TEXT,
  hour: TEXT,
  add: NUMBER,
  quest: TEXT,
  stage: TEXT,
  outcome: TEXT,
  reveal: YES_NO,
  axis: TEXT,
  change: NUMBER,
  // The horizon's entries: a name or words, or one with how deep the world state shows it (a whole number from 0, or "full").
  list: { type: "array", items: { anyOf: [TEXT, { type: "object", required: ["at"], properties: { at: TEXT, depth: { anyOf: [WHOLE, { const: "full" }] } } }] } },
  name: TEXT,
  kind: TEXT,
  tier: TEXT,
  fields: OBJECT,
  bestiary: TEXT,
  type: TEXT,
  class: TEXT,
  owner: TEXT,
  description: TEXT,
  square: { type: "array", items: { type: "integer" } },
  beside: TEXT,
  near: { anyOf: [YES_NO, TEXT] },
  zone: TEXT,
  why: TEXT,
  action: TEXT,
  params: OBJECT,
  target: OBJECT,
  routine: YES_NO,
  interrupts: OBJECT,
  step: oneOf(["books", "world"]),
  lane: oneOf([...new Set(OPERATIONS.flatMap((d) => d.lanes ?? []))]),
  ...PROVENANCE_PROPERTIES,
  precision: oneOf(PRECISIONS),
  standing: oneOf(STANDINGS),
};

/** What each kind of operation needs, as schema branches: kinds that need the same arguments share one (`place` and `store` both need `what`). `fact` with `near: true` needs only `about` and `key`. */
function needed(): JsonObject[] {
  const by = new Map<string, string[]>();
  for (const d of OPERATIONS) if (d.needs.length > 0) by.set(d.needs.join(","), [...(by.get(d.needs.join(",")) ?? []), d.name]);
  return [...by].map(([needs, ops]): JsonObject => {
    const req = needs.split(",");
    if (ops.length === 1 && ops[0] === "fact") {
      return {
        if: { properties: { op: { const: "fact" } } },
        then: { anyOf: [{ required: req }, { required: ["about", "key", "near"], properties: { about: OPERATION_PROPERTIES.about!, key: OPERATION_PROPERTIES.key!, near: { const: true } } }] },
      };
    }
    return { if: { properties: { op: ops.length === 1 ? { const: ops[0] ?? "" } : { enum: ops } } }, then: { required: req } };
  });
}

/**
 * One operation of a call as the schema holds it: its name is one of the operations and, once it has one, what its kind needs is there, so
 * the check that runs before the tool does names the field and what it takes. An argument the operation does not read is not refused: the
 * answer says it.
 */
const OPERATION_ITEM: JsonObject = {
  type: "object",
  required: ["op"],
  properties: OPERATION_PROPERTIES,
  dependentSchemas: { op: { allOf: needed() } },
};

/** A scene set from nothing in one call (an island, a kitchen on it, two people there, a lamp): the operation reference shows it, which the tool's own words no longer do. */
export const SCENE_FROM_NOTHING: JsonObject = {
  operations: (
    [
      { op: "place", kind: "place", name: "Gull Skerry" },
      { op: "place", kind: "place", name: "Keeper's kitchen", at: "Gull Skerry" },
      { op: "spawn", kind: "person", name: "Ada Lorne", at: "Keeper's kitchen" },
      { op: "spawn", kind: "person", name: "Tobin Lorne", at: "Keeper's kitchen" },
      { op: "spawn", name: "Oil lamp", at: "Keeper's kitchen" },
    ] as JsonObject[]
  ).map((operation) => ({ ...operation, source: { from: "prose", message: "m-1" } })),
};

/** One operation a call asks for, read for its shape: its place in the call, what works it out, the lane it records in, its arguments and its provenance. */
export interface Asked {
  n: number;
  def: OpDef;
  lane: Lane;
  args: JsonObject;
  prov: Provenance;
}

/** What an operation adds to its entry of the answer once its changes are recorded, and what a receipt holds in its place where it names that. */
interface After {
  add(state: StoreState): JsonObject;
  receipt?(state: StoreState): JsonObject;
}

/** One attempt at the call's operations on a copy of the state: the draft, or what one of them could not read. */
export interface Attempt {
  reply: Reply;
  draft: Draft;
  afters: Map<number, After>;
  unread?: Unread;
}

/**
 * What a refusal of the engine's says, given with its code: its reason, the list the value was one of (nearest first and no more than
 * the near matches when the call's words are known), and the operation that records what was meant whatever the story says (`fact`).
 */
function refusalFields(call: Call, r: Rejection): { fields: Fields; data: JsonObject } {
  const choices = r.choices === undefined ? [] : r.said === undefined ? [...r.choices] : nearestOf(r.said, r.choices, call.settings).slice(0, call.settings.nearMatches);
  return {
    fields: { reason: r.reason, choices: textOf(choices), ...(choices.length > 0 ? { records: "fact" } : {}) },
    data: { code: r.code, ...(choices.length > 0 ? { choices } : {}) },
  };
}

/** An operation that could not be read, as the call's answer gives it: the engine's own refusal with its reason and choices; a handler that threw as a fault. */
function unreadAs(call: Call, draft: Draft, unread: Unread): Unread {
  if (unread.line !== "not_applicable" || typeof unread.fields.code !== "string") return unread;
  if (unread.fields.code === "failed" && draft.fault !== null) return { line: "engine_fault", fields: { tool: call.tool, ...(unread.fields.n !== undefined ? { n: unread.fields.n } : {}), ...(unread.fields.op !== undefined ? { op: unread.fields.op } : {}) } };
  const refused = draft.refusedBy(unread.fields.code);
  if (refused === undefined) return unread;
  const said = refusalFields(call, refused);
  return { ...unread, fields: { ...unread.fields, ...said.fields }, data: { ...(unread.data ?? {}), ...said.data } };
}

/** Works the operations out in order on a fresh copy of the state, those in `skip` left out. */
export function attempt(call: Call, base: Reading, asked: readonly Asked[], skip: ReadonlySet<number>, trialSeed?: { seed: string; callIndex: number }): Attempt {
  const reply = call.reply();
  const draft = new Draft(base, call, trialSeed);
  draft.reply = reply;
  const afters = new Map<number, After>();
  for (const a of asked) {
    if (skip.has(a.n)) continue;
    const later = asked.filter((x) => x.n > a.n).map((x) => x.args);
    const o: OpContext = { n: a.n, op: a.def.name, lane: a.lane, args: a.args, prov: a.prov, draft, reply, call, reading: draft.reading(), later, after: (add, receipt) => afters.set(a.n, receipt === undefined ? { add } : { add, receipt }) };
    const unread = a.def.run(o);
    if (unread) return { reply, draft, afters, unread: unreadAs(call, draft, unread) };
  }
  draft.keepReports(reply);
  return { reply, draft, afters };
}

/** Why the player's setting or answer held an operation back: its lane is Never, or they said no (with their reason, when they gave one). */
type Held = "never" | { declined: string | undefined };

/** Which operations the harness's gate held back for this call (`ToolCtx.permissions`), and why. */
function heldOf(call: Call, asked: readonly Asked[]): Map<number, Held> {
  const out = new Map<number, Held>();
  const permissions = call.permissions;
  if (permissions === undefined) return out;
  for (const a of asked) {
    const got = permissions[a.lane];
    if (got === undefined) continue;
    if (got.setting === "never") out.set(a.n, "never");
    else if (got.setting === "confirm" && got.answer !== undefined && !got.answer.go) out.set(a.n, { declined: got.answer.reason });
  }
  return out;
}

/** The provenance of an operation that takes none: nothing cited, nothing marked. */
const NO_PROVENANCE: Provenance = { source: null, precision: null, standing: null, marks: [] };

/** The lane an operation records in: the one the call names where the operation allows several, else its own; or what could not be read. */
function laneOf(n: number, def: OpDef, args: JsonObject): Lane | Unread {
  const named = args.lane;
  if (def.lanes === undefined || named === undefined || named === null) return def.lane;
  if (typeof named === "string" && def.lanes.includes(named as Lane)) return named as Lane;
  return { line: "unreadable_op", fields: { n, op: def.name, field: "lane", value: JSON.stringify(named), choices: textOf(def.lanes) } };
}

/** An operation read for its shape: what it needs is there and its provenance reads; or what is wrong with it. */
export function readOperation(n: number, def: OpDef, rawArgs: JsonObject, call: Call): Asked | Unread {
  const args = normalizePositionalArg("world_apply", def.name, rawArgs);
  const nearLook = isWorldNearLook(def.name, args);
  const requiredFields = nearLook && def.name === "fact" ? ["about", "key"] : def.needs;
  const missing = requiredFields.filter((f) => args[f] === undefined || args[f] === null || args[f] === "");
  if (missing.length > 0) return { line: "needs", fields: { n, op: def.name, fields: missing } };
  const lane = laneOf(n, def, args);
  if (typeof lane !== "string") return lane;
  const prov = def.provenance === false || nearLook ? NO_PROVENANCE : provenanceOf(args, call.agent);
  if ("field" in prov) return { line: "unreadable_op", fields: { n, op: def.name, field: prov.field, value: JSON.stringify(prov.value), choices: textOf(prov.choices) } };
  return { n, def, lane, args, prov };
}

/** What a kind of operation needs and takes, and which of the arguments it was sent it does not read: said after anything about it that could not be read. */
function takesLine(reply: Reply, def: OpDef, args: JsonObject): void {
  const read = new Set(["op", ...def.needs, ...def.takes, ...(def.lanes !== undefined ? ["lane"] : []), ...(def.provenance === false ? [] : Object.keys(PROVENANCE_PROPERTIES))]);
  reply.line("op_takes", { op: def.name, needs: textOf(def.needs), takes: textOf(def.takes.filter((f) => !def.needs.includes(f))), ignored: textOf(Object.keys(args).filter((k) => !read.has(k))) });
}

/** The call's operations read for their shape: each a known operation with what it needs and readable provenance; or what is wrong with each that is not, with what that kind of operation takes. */
export function readCall(args: JsonObject, call: Call, reply: Reply): Asked[] | null {
  const list = args.operations;
  if (!Array.isArray(list) || list.length === 0) {
    reply.line("no_operations", { ...(list !== undefined ? { value: JSON.stringify(list) } : {}), ops: textOf(OPERATION_NAMES) }).fail();
    return null;
  }
  const asked: Asked[] = [];
  let bad = false;
  for (const [i, raw] of list.entries()) {
    const n = i + 1;
    const op = isRecord(raw) ? raw.op : undefined;
    const def = typeof op === "string" ? (BY_NAME.get(op) ?? ((EXTRA_APPLY_OPS as readonly string[]).includes(op) ? WRITE_OPS_BY_NAME.get(op) : undefined)) : undefined;
    if (!isRecord(raw) || def === undefined) {
      reply.line("unreadable_op", { n, field: "op", value: JSON.stringify(op ?? null), choices: textOf(OPERATION_NAMES) });
      bad = true;
      continue;
    }
    const read = readOperation(n, def, raw as JsonObject, call);
    if ("line" in read) {
      reply.line(read.line, read.fields);
      takesLine(reply, def, raw as JsonObject);
      bad = true;
      continue;
    }
    asked.push(read);
  }
  if (bad) {
    reply.line("nothing_recorded", {}).fail();
    return null;
  }
  return asked;
}

/** The lines an operation's provenance carries into the answer: emits `improvised` (with `raised`/`asked` flags from the chat's box) when recorded as improvised. */
function provenanceLines(reply: Reply, call: Call, a: Asked, by?: string): { kind: ReturnType<typeof classifyWorldOp>; box: ReturnType<typeof improviseBoxFlags>["box"] } {
  const kind = classifyWorldOp(a.def.name, a.args);
  const flags = improviseBoxFlags(call.deps.improvise?.boxes, kind);
  emitImprovisedLine(reply, a.n, a.def.name, a.prov, by, { raised: flags.raised, asked: flags.asked });
  return { kind, box: flags.box };
}

/** Derives target descriptor and display label for a recorded world improvised operation. */
function worldImprovisedTarget(a: Asked, made: string | undefined, rows: readonly ChangeRow[]): { what: string; target: ImprovisedTarget } {
  const str = (key: string): string | undefined => (typeof a.args[key] === "string" && a.args[key].trim() !== "" ? a.args[key].trim() : undefined);
  for (const r of rows) {
    const val = isRecord(r.value) ? (r.value as JsonObject) : null;
    if (r.op === PLACE_EVENT && val !== null) {
      const data = isRecord(val.data) ? (val.data as JsonObject) : val;
      const pid = typeof data.place === "string" ? data.place : "";
      const def = isRecord(data.def) ? (data.def as JsonObject) : null;
      if (pid !== "") return { what: str("name") ?? (typeof def?.name === "string" ? def.name : pid), target: { kind: "place", place: pid } };
    }
    if (r.op === DRAFT_EVENT && val !== null) {
      const data = isRecord(val.data) ? (val.data as JsonObject) : val;
      const col = typeof data.collection === "string" ? data.collection : "";
      const id = typeof data.id === "string" ? data.id : "";
      const v = isRecord(data.value) ? (data.value as JsonObject) : null;
      if (col === "places" && id !== "") return { what: str("name") ?? (typeof v?.name === "string" ? v.name : id), target: { kind: "place", place: id } };
      if (col === "routes" && id !== "") {
        const label = str("from") && str("to") ? `way from ${str("from")} to ${str("to")}` : id;
        return { what: label, target: { kind: "route", route: id } };
      }
    }
    if (r.op === "spawn" && val !== null) {
      const ent = isRecord(val.entity) ? (val.entity as JsonObject) : val;
      const eid = typeof ent.id === "string" ? ent.id : "";
      if (eid !== "") return { what: str("name") ?? (typeof ent.name === "string" ? ent.name : eid), target: { kind: "entity", entity: eid } };
    }
    if (r.op === STORE_OPS.fact && val !== null) {
      const factId = typeof val.id === "string" ? val.id : "";
      const about = typeof val.about === "string" ? val.about : "";
      const key = typeof val.key === "string" ? val.key : "";
      const value = typeof val.value === "string" ? val.value : "";
      if (factId !== "" && about !== "" && key !== "") {
        return { what: `${key}: ${value}`, target: { kind: "fact", factId, about, key, value } };
      }
    }
    if (r.op === "quest.open" && val !== null) {
      const quest = typeof val.quest === "string" ? val.quest : "";
      if (quest !== "") return { what: str("title") ?? (typeof val.name === "string" ? val.name : quest), target: { kind: "quest", quest } };
    }
  }
  if (made !== undefined) {
    if (a.def.name === "place" || a.def.name === "stage") {
      return { what: str("name") ?? made, target: { kind: "place", place: made } };
    }
    return { what: str("name") ?? made, target: { kind: "entity", entity: made } };
  }
  if (a.def.name === "set_price") {
    const asset = str("asset") ?? "price";
    const price = typeof a.args.price === "number" ? a.args.price : undefined;
    return { what: price !== undefined ? `${asset} (${price})` : asset, target: { kind: "price", asset, ...(price !== undefined ? { price } : {}) } };
  }
  return { what: str("name") ?? str("quest") ?? str("key") ?? a.def.name, target: { kind: "generic" } };
}

/**
 * A call refused: only what could not be read, and what `explain` adds; what the operations before it reported never stands, since
 * nothing is recorded. What the refusal carries as data (the choices a value was one of, the near names a name was drawn from) is
 * given whole beside its words. A handler of the engine's that threw is a fault, said so and kept in the call's details, never the
 * agent's call refused.
 */
export function refusal(call: Call, run: Attempt, explain?: (reply: Reply, unread: Unread, reading: Reading) => void): Reply {
  const unread = run.unread as Unread;
  const refused = tellUnread(call.reply(), unread);
  if (unread.line === "engine_fault" && run.draft.fault !== null) {
    const { error } = run.draft.fault;
    refused.details = { fault: { tool: call.tool, error: error instanceof Error ? error.message : String(error) } };
  } else explain?.(refused, unread, run.draft.reading());
  return refused.line("nothing_recorded", {}).fail();
}

/** Says why an operation the player held back was not applied; its entry for the answer's data. */
function heldBack(reply: Reply, a: Asked, why: Held): JsonObject {
  const lane = a.lane;
  if (why === "never") reply.line("never", { n: a.n, op: a.def.name, lane });
  else reply.line("declined", { n: a.n, op: a.def.name, ...(why.declined !== undefined ? { reason: why.declined } : {}) });
  return { n: a.n, op: a.def.name, lane, applied: false, held: why === "never" ? "never" : "declined" };
}

/**
 * A call refused because a later operation needs what one the player held back would have done:
 * what could not be read, each held operation with why it was held, and that the call cannot go
 * ahead as it is (sent again, it would be held again). Nothing is recorded.
 */
function heldRefusal(call: Call, unread: Unread, asked: readonly Asked[], held: ReadonlyMap<number, Held>): Reply {
  const refused = call.reply().line(unread.line, unread.fields);
  for (const a of asked) {
    const why = held.get(a.n);
    if (why !== undefined) heldBack(refused, a, why);
  }
  return refused.line("needs_held", { n: unread.fields.n ?? null, op: unread.fields.op ?? null }).fail();
}

/**
 * Runs a call's operations, read for their shape: worked out in order on a copy of the state (one
 * that cannot read its names refuses the whole call, and nothing is recorded; `explain` adds to what
 * the refusal says); each lane's setting asked, an approval showing what `askArgs` gives (none for a
 * tool that names its lane: RPH's gate asked by it before the tool ran, and the player is asked
 * once); then what may go ahead worked out again inside its write, on the state as it stands when
 * the write runs, and recorded there; and answered with what changed, how it now stands, and the
 * reports. Its receipt is each operation with the ids it wrote under and what the engine made of it,
 * and every thing that changed, without the texts the call itself sent (`answerDraft`).
 */
/** Builds a four-source `NearAsk` for a world-making operation (`spawn`, `place`, `stage`, `promise`, `fact`, `quest`). */
function worldNearAsk(call: Call, reading: Reading, a: Asked): NearAsk {
  const firstThing = a.def.name === "promise" && Array.isArray(a.args.things) && isRecord(a.args.things[0]) ? (a.args.things[0] as JsonObject) : null;
  const srcObj = firstThing ?? a.args;
  const str = (key: string): string | undefined => {
    const v = srcObj[key] ?? a.args[key];
    return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
  };
  const strList = (key: string): string[] => {
    const v = srcObj[key] ?? a.args[key];
    if (typeof v === "string" && v.trim() !== "") return [v.trim()];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim()) : [];
  };
  const name = str("name") ?? str("quest") ?? str("key") ?? str("vehicle") ?? str("way") ?? str("about") ?? a.def.name;
  const kind = str("kind") ?? str("open") ?? (a.def.name === "spawn" ? "item" : a.def.name === "stage" || a.def.name === "promise" ? "place" : a.def.name);
  const placeCandidate = str("at") ?? str("in") ?? str("where") ?? str("way") ?? str("vehicle") ?? (a.def.name === "fact" ? str("about") : undefined);
  let placeId: string | undefined;
  let placeName: string | undefined;
  if (placeCandidate !== undefined) {
    const found = reading.find(placeCandidate, "point");
    if ("id" in found) {
      if (found.ref.startsWith("place:")) {
        placeId = found.id;
        placeName = found.name;
      } else if (found.ref.startsWith("entity:")) {
        const pid = placeOfEntity(reading.state.world, found.id);
        if (pid !== null) {
          placeId = pid;
          placeName = reading.nameOf(pid);
        }
      }
    } else {
      placeName = placeCandidate;
    }
  }
  const presentPeople = Array.isArray(a.args.present)
    ? a.args.present.flatMap((p) => (typeof p === "string" && p.trim() !== "" ? [p.trim()] : isRecord(p) ? [typeof p.who === "string" ? p.who.trim() : typeof p.what === "string" ? p.what.trim() : ""].filter(Boolean) : []))
    : [];
  const people = [
    ...strList("who"),
    ...strList("owner"),
    ...strList("beside"),
    ...presentPeople,
    ...(a.def.name === "fact" && str("about") !== undefined ? [str("about")!] : []),
  ];
  const words = [str("description"), str("base"), str("settled"), str("value"), str("objective"), str("stakes")].filter((s): s is string => s !== undefined).join(" ");
  return {
    scope: call.scope,
    agent: call.agent,
    name,
    kind,
    ...(placeId !== undefined ? { placeId } : {}),
    ...(placeName !== undefined ? { placeName } : {}),
    ...(words !== "" ? { words } : {}),
    ...(people.length > 0 ? { people } : {}),
    state: reading.state,
    readTool: "world_search",
  };
}

/** Runs the four-source look via `deps.nearLook` when wired, else falls back to local world/story search. */
async function runWorldNear(call: Call, reading: Reading, a: Asked): Promise<NearResult> {
  const ask = worldNearAsk(call, reading, a);
  // Filter before either search ranks matches or counts overflow, including facts on hidden records.
  if (isItemReviewer(call)) {
    const { world, facts } = reading.state;
    const entities = Object.fromEntries(Object.entries(world.entities).filter(([id]) => visibleEntity(reading, id)));
    const visibleFacts = Object.entries(facts).filter(([ref]) => !ref.startsWith("entity:") || Object.hasOwn(entities, ref.slice(7)));
    ask.state = { ...reading.state, world: { ...world, entities }, facts: Object.fromEntries(visibleFacts) };
  }
  if (call.deps.nearLook !== undefined) return await call.deps.nearLook(ask);
  return localNearSearch(ask.state ?? reading.state, call.deps.env, ask, { nearDistance: call.settings.nearDistance });
}

/** The worker supplies either the exact committed rows or a bounded window of this served turn. */
export async function itemAdvice(call: Call, reading: Reading, rows: readonly ChangeRow[]) {
  const head = await reviewHead(call, reading.turn);
  if (!isItemReviewer(call) || reading.fromTrial || head === undefined) return;
  const { ctx, turn } = reading;
  const { worldListed, searchHits, nearMatches, worldChars } = call.settings;
  const limit = Math.min(worldListed, searchHits);
  const things = new Set<string>();
  const path: PathEvent[] = [];
  for (const row of rows) {
    if (!row.applied || row.reality !== reading.reality || row.turn !== turn?.id || row.job !== null || row.lane !== "engine") continue;
    if (call.tool === "world_apply" && row.handle !== call.agent.id) continue;
    for (const ref of aboutOf(call.deps.env, row.op, row.value)) {
      if (!ref.startsWith("entity:")) continue;
      const id = ref.slice(7);
      if (isThing(ctx, id) && visibleEntity(reading, id)) things.add(id);
      if (things.size > limit) return;
    }
    const event = eventOf(row.op, row.value);
    if (event?.type === "spawn" && things.has(event.entity.id)) path.push({ turn: turn?.depth ?? 0, origin: "agent", unit: String(row.id), event });
  }
  if (things.size === 0 || call.signal.aborted || !itemAdviceFits(ctx.state, call.settings)) return;
  const findings = tidyFindings(ctx, path, { things, viewer: ctx.world.pov, groupLimit: call.settings.itemAdviceGroup, pairLimit: Math.min(limit, nearMatches), kinds: ["duplicate", "too_big", "two_places", "worn_elsewhere", "size_unknown"] });
  const tidy: JsonObject[] = [];
  const lines: string[] = [];
  let room = worldChars - JSON.stringify({ tidy }).length;
  const add = (item: JsonObject, key: string, fields: Fields): void => {
    const line = call.lines.line(key, fields) ?? "";
    const cost = JSON.stringify(item).length + (tidy.length ? 1 : 0) + line.length;
    if (cost > room) return;
    room -= cost;
    tidy.push(item);
    if (line.trim()) lines.push(line);
  };
  let review: ReturnType<typeof reviewItemPairs> | undefined;
  for (const finding of findings) {
    if (call.signal.aborted) return;
    if (tidy.length >= limit || room <= 0) break;
    if (finding.kind === "duplicate") {
      const fix = finding.fix?.ops[0];
      if (fix?.op !== "item" || fix.change.do !== "merge") continue;
      const { keep, drop } = fix.change;
      review ??= reviewItemPairs(call, reading, head);
      const basis = review(keep, drop);
      if ("code" in basis) continue;
      const keep_name = reading.nameOf(keep);
      const drop_name = reading.nameOf(drop);
      const merge = { op: "merge", keep, drop, ...basis };
      const fields = { keep, drop, keep_name, drop_name, exact: exactThingName(keep_name) === exactThingName(drop_name) };
      add({ kind: finding.kind, ...fields, merge }, "tidy_duplicate", { ...fields, merge: JSON.stringify(merge) });
    } else {
      const item = finding.things[0];
      if (!item) continue;
      const fields = { kind: finding.kind, item, name: reading.nameOf(item) };
      add(fields, "tidy_item", fields);
    }
  }
  if (tidy.length === 0 || call.signal.aborted) return;
  return { tidy, lines };
}

export function attachItemAdvice(reply: Reply, { tidy, lines }: NonNullable<Awaited<ReturnType<typeof itemAdvice>>>): void {
  for (const text of lines) {
    reply.parts.push({ type: "text", text });
    reply.kinds.push("line");
  }
  reply.data({ tidy }, { pretty: false });
  if (reply.wrote) reply.receipt({ ...reply.wrote.lists, tidy }, reply.wrote.rest);
}

/** Check the entire batch before lookups, preparation or lane probes. */
async function mergeRestriction(call: Call, asked: readonly Asked[]): Promise<Unread | undefined> {
  call.signal.throwIfAborted();
  const narrow = call.right === "merge";
  const first = asked.find((a) => a.def.name === "merge") ?? asked[0]!;
  const refuse = (a: Asked, code = "not_held"): Unread => ({ line: "not_applicable", fields: { n: a.n, op: a.def.name, code }, data: { code } });
  if (call.tool !== "world_apply" || !isItemReviewer(call) || typeof call.trial === "string") return refuse(first);
  if (!narrow && call.right !== "yes") return refuse(first);
  if (call.scope.turn === undefined || call.deps.store.id !== call.scope.user) return refuse(first);
  if (narrow) {
    const other = asked.find((a) => a.def.name !== "merge" || a.args.near !== undefined || (a.args.lane !== undefined && a.args.lane !== "engine"));
    if (other) return refuse(other);
  }
  const gate = call.permissions?.engine;
  const confirmed = gate?.setting === "confirm" && gate.answer?.go === true;
  const needsProof = call.trial !== true && (narrow || confirmed);
  for (const a of asked) {
    if (a.def.name !== "merge") continue;
    const { keep, drop, expected } = a.args;
    // Only a complete hashJson fingerprint can match. Staging still verifies its value against the records.
    if ((needsProof || expected !== undefined) && (typeof expected !== "string" || !/^[0-9a-f]{32}$/.test(expected))) return refuse(a, "stale");
    if (typeof keep !== "string" || typeof drop !== "string" || !keep.trim() || !drop.trim()) return refuse(a, "missing_entity");
    if (keep === drop) return refuse(a, confirmed ? "stale" : "self");
  }
  if ((await call.deps.files.read("tools", "world_apply")) === undefined) return refuse(first);
  if ((await call.deps.files.read("tools", "item_merge")) === undefined) return refuse(first);
}

/** Check the full request before even resolving a named reality. Recheck when the tool executes. */
export async function beforeWorldApply(args: JsonObject, call: Call): Promise<Reply | undefined> {
  const list = args.operations;
  if (call.right === "yes" && !(Array.isArray(list) && list.some((op) => isRecord(op) && op.op === "merge"))) return;
  const reply = call.reply();
  const asked = readCall(args, call, reply);
  if (!asked) return reply;
  const trial = args.trial;
  const denied = await mergeRestriction(typeof trial === "string" || trial === true ? { ...call, trial } : call, asked);
  if (denied) return tellUnread(reply, denied).line("nothing_recorded", {}).fail();
}

export async function runOperations(call: Call, asked: readonly Asked[], explain?: (reply: Reply, unread: Unread, reading: Reading) => void): Promise<Reply> {
  const nearOps = asked.filter((a) => isWorldNearLook(a.def.name, a.args));
  const writeOps = asked.filter((a) => !isWorldNearLook(a.def.name, a.args));
  const merge = writeOps.find((a) => a.def.name === "merge");
  if (call.tool === "world_apply" && call.right !== "yes" && call.right !== "merge") return call.reply().line("nothing_recorded", {}).fail();
  if (merge || call.right === "merge") {
    const denied = await mergeRestriction(call, asked);
    if (denied) return tellUnread(call.reply(), denied).line("nothing_recorded", {}).fail();
  }
  const reviewer = call.tool === "world_apply" && isItemReviewer(call) && (call.right === "yes" || call.right === "merge");

  // Pure look-before-making call (`near: true`): writes nothing, declares no lanes, searches all four sources (`4.01-means.md` §4.2, task 4.66 (a)).
  if (nearOps.length > 0 && writeOps.length === 0) {
    const reply = call.reply();
    const base = await readingOrOffThread(call, reply);
    if (base === null) return reply;
    const operations: JsonObject[] = [];
    for (const a of nearOps) {
      const res = await runWorldNear(call, base, a);
      const near = renderNear(reply, call.lines, res, { n: a.n, op: a.def.name, nearOnly: true });
      operations.push({ n: a.n, op: a.def.name, near });
    }
    return reply.data({ operations });
  }

  // Off-stage tables (`purpose === "offscreen"` / `"offstage"`) never pass the clock (`4.01-means.md` §4.8, task 4.65 (g)).
  if (writeOps.some((a) => a.def.name === "pass_time" || (a.def.name === "act" && a.args.action === "timelapse")) && (await isOffstageCall(call))) {
    return call.reply().line("not_applicable", { n: 1, op: "pass_time", code: "offstage", reason: "An off-stage table opens no trial and never passes the clock." }).line("nothing_recorded", {}).fail();
  }
  // Dry-run (`trial: true`) or named trial (`trial: "<name>"`): never stages onto the turn's changes (`4.01-means.md` §4.1).
  if (call.trial === true || typeof call.trial === "string") {
    return runInTrial(call, writeOps, call.tool, call.rawArgs ?? {}, explain);
  }
  // Non-trial writes always target the turn's staged state (never implicitly a table's trial via `wakingWindow`).
  let stagedCall = call.wakingWindow !== undefined ? { ...call, wakingWindow: undefined } : call;
  if (merge) {
    // The existing change receipt is the last step inside the same SQLite transaction.
    stagedCall = { ...stagedCall, async keepChanges(db, ids) {
      call.signal.throwIfAborted();
      await call.keepChanges?.(db, ids);
      call.signal.throwIfAborted();
    } };
  }
  const first = stagedCall.reply();
  const base = await readingOrOffThread(stagedCall, first);
  if (base === null) return first;
  // (S17Story, places) The entries bound to a place a call writes a base of, as Lumiverse holds them now: what the base is drawn against.
  await prepareBases(stagedCall, writeOps);
  const beatHours = await prepareStage(stagedCall, writeOps);
  if (beatHours !== undefined) stagedCall = { ...stagedCall, beatHours };
  const begunDeliveries = await prepareDeliveries(stagedCall, writeOps);
  if (begunDeliveries !== undefined) stagedCall = { ...stagedCall, begunDeliveries };
  // Enforce build-further add-only and `placeCap` exemption for Clerk `for: "build-further"` jobs (task 4.70 (b)).
  const isBuildFurther =
    stagedCall.buildFurther === true ||
    (stagedCall.deps.isBuildFurther !== undefined &&
      (await stagedCall.deps.isBuildFurther({
        user: stagedCall.scope.user,
        chat: stagedCall.scope.chat,
        ...(stagedCall.scope.turn !== undefined ? { turn: stagedCall.scope.turn } : {}),
        ...(stagedCall.agent.job !== undefined ? { job: stagedCall.agent.job } : {}),
        agent: stagedCall.agent,
      })));
  if (isBuildFurther) {
    let preJobEntities = stagedCall.preJobEntities;
    if (preJobEntities === undefined) {
      try {
        const readPreHead = async () => (await stagedCall.deps.store.headFor(stagedCall.scope.chat, null)).state;
        const preState = await readPreHead();
        preJobEntities = new Set(Object.keys(preState.world.entities));
      } catch {
        preJobEntities = new Set(Object.keys(base.state.world.entities));
      }
    }
    stagedCall = { ...stagedCall, buildFurther: true, preJobEntities };
  }
  // Read first on the state as it stands, so the player is asked nothing about a call that cannot be read.
  if (merge) base.reviewHeadValue = await reviewHead(stagedCall, base.turn);
  const tried = attempt(stagedCall, base, writeOps, new Set());
  if (tried.unread) return refusal(stagedCall, tried, explain);
  // A failed lane probe may have yielded no permissions. Never apply a merge that became readable since then.
  if (merge) {
    const gate = call.permissions?.engine;
    if (gate?.lane !== "engine" || (gate.setting !== "auto" && gate.setting !== "never" && !(gate.setting === "confirm" && typeof gate.answer?.go === "boolean"))) {
      return call.reply().line("not_applicable", { n: merge.n, op: "merge", code: "not_held" }).line("nothing_recorded", {}).fail();
    }
  }
  const held = heldOf(stagedCall, writeOps);
  const skip = new Set(held.keys());
  // Pin even a direct pair of ids to what was just checked. Queue contention must not silently change a review.
  const reviewed = merge ? writeOps.map((a) => {
    if (a.def.name !== "merge" || a.args.expected !== undefined) return a;
    const expected = tried.afters.get(a.n)!.add(base.state).expected;
    return { ...a, args: { ...a.args, expected } };
  }) : writeOps;
  // Check if this write is tagged to an earlier turn than the chat's active path head (`4.01-means.md` §5.6, task 4.72 (d)).
  const laterCtx = await laterPathContext(stagedCall.deps.store, stagedCall.scope.chat, stagedCall.scope.turn ?? null);
  let worldOverwrites: OverwriteHit[] = [];
  // Another call of the turn may be recorded while the player is asked, or at the same moment: the call is worked out again on what it left.
  const worked = await commit<{ run: Attempt; needsHeld: boolean } | Reply>(stagedCall, async () => {
    const missing = stagedCall.reply();
    const now = await readingOr(stagedCall, missing);
    if (now === null) return { out: missing, draft: null };
    if (merge) now.reviewHeadValue = await reviewHead(stagedCall, now.turn);
    const run = attempt(stagedCall, now, reviewed, skip);
    // If the whole call reads on this same state, what could not be read is what the player held back.
    const needsHeld = run.unread !== undefined && skip.size > 0 && attempt(stagedCall, now, reviewed, new Set()).unread === undefined;
    if (run.unread === undefined && laterCtx !== null) {
      const headWhole = (await stagedCall.deps.store.headState(stagedCall.scope.chat)).state;
      worldOverwrites = findWorldOverwrites(stagedCall.deps.env, headWhole, run.draft, laterCtx);
    }
    if (merge) stagedCall.signal.throwIfAborted();
    return { out: { run, needsHeld }, draft: run.unread ? null : run.draft };
  });
  if (worked.gone) return unreadable(stagedCall, worked.gone);
  if (worked.out instanceof Reply) return worked.out;
  const { run, needsHeld } = worked.out;
  if (run.unread) return needsHeld ? heldRefusal(stagedCall, run.unread, writeOps, held) : refusal(stagedCall, run, explain);
  const done = worked.done;
  if (done === null) throw new Error("a call worked out in full is recorded");
  // Record each beat's hour on the turn ledger when `pass_time` names `beat` (`4.01-means.md` §4.8, task 4.65 (e)).
  if (run.draft.beats.length > 0 && run.draft.base.turn !== null && stagedCall.deps.recordBeatHour !== undefined) {
    for (const b of run.draft.beats) {
      await stagedCall.deps.recordBeatHour(stagedCall.scope.user, run.draft.base.turn.id, b.beat, recordedHourText(run.draft.base, b.clock, done.state));
    }
  }
  // Record each staged beat/table spot on the turn ledger (`4.01-means.md` §4.9, task 4.68 (b)).
  if (run.draft.stagedSpots.length > 0 && run.draft.base.turn !== null && stagedCall.deps.recordSpot !== undefined) {
    for (const s of run.draft.stagedSpots) {
      await stagedCall.deps.recordSpot(stagedCall.scope.user, run.draft.base.turn.id, s.kind, s.key, s.spot, s.beat ?? null);
    }
  }
  // Clear `begun` delivery markers on the turn ledger once `deliver` completes them (task 4.69 (g)).
  if (run.draft.finishedDeliveries.length > 0 && stagedCall.deps.finishBegunDelivery !== undefined) {
    for (const ref of new Set(run.draft.finishedDeliveries)) {
      await stagedCall.deps.finishBegunDelivery(stagedCall.scope.user, stagedCall.scope.chat, ref);
    }
  }
  const reply = run.reply;
  if (laterCtx !== null && worldOverwrites.length > 0) {
    await reportOverwrites(reply, worldOverwrites, {
      user: stagedCall.scope.user,
      writerTurn: laterCtx.writerTurn,
      who: stagedCall.agent.key ?? stagedCall.agent.definition,
      record: stagedCall.deps.recordOverwrittenLater,
    });
  }
  const left: JsonObject[] = [];
  const added = new Map<number, JsonObject>();
  const short = new Map<number, JsonObject>();
  for (const [n, after] of run.afters) {
    added.set(n, after.add(done.state));
    if (after.receipt !== undefined) short.set(n, after.receipt(done.state));
  }
  for (const a of asked) {
    if (isWorldNearLook(a.def.name, a.args)) {
      const res = await runWorldNear(stagedCall, run.draft.base, a);
      const near = renderNear(reply, stagedCall.lines, res, { n: a.n, op: a.def.name, nearOnly: true });
      left.push({ n: a.n, op: a.def.name, applied: false, near });
      continue;
    }
    const why = held.get(a.n);
    if (why === undefined) {
      const { kind: impKind, box: impBox } = provenanceLines(reply, stagedCall, a, stagedCall.agent.definition);
      let nearRes: NearResult | undefined;
      if (isWorldMakingOp(a.def.name, a.args)) {
        nearRes = await runWorldNear(stagedCall, run.draft.base, a);
        const near = renderNear(reply, stagedCall.lines, nearRes, { n: a.n, op: a.def.name, nearOnly: false });
        if (nearRes.stands.length > 0 || nearRes.bears.length > 0 || nearRes.loreUnindexed === true) {
          added.set(a.n, { ...(added.get(a.n) ?? {}), near });
        }
      }
      if (a.prov.source?.from === "improvised" && stagedCall.deps.improvise !== undefined) {
        const rec = run.draft.recorded.find((r) => r.n === a.n);
        const rows = rec === undefined ? [] : rec.inputs.map((i) => done.rows[i]).filter((r): r is ChangeRow => r !== undefined && r.applied);
        const primary = rows[0];
        if (primary !== undefined) {
          const { what, target } = worldImprovisedTarget(a, rec?.made, rows);
          const byKey = stagedCall.agent.plays !== undefined ? `character:${stagedCall.agent.plays}` : stagedCall.agent.definition;
          await stagedCall.deps.improvise.record({
            user: stagedCall.scope.user,
            chat: stagedCall.scope.chat,
            turn: stagedCall.scope.turn ?? "",
            id: primary.id,
            changeIds: rows.map((r) => r.id),
            op: a.def.name,
            lane: a.lane,
            kind: impKind,
            box: impBox,
            what,
            who: sessionDisplayName({ key: byKey, definition: stagedCall.agent.definition, plays: stagedCall.agent.plays ?? null }),
            byKey,
            near: summarizeNear(nearRes),
            target,
          });
        }
      }
    } else {
      left.push(heldBack(reply, a, why));
    }
  }
  await answerDraftOffThread(run.draft, done, reply, { operations: left, added, short, sent: writeOps.map((a) => a.args) });
  if (reviewer && call.deps.reads && !isBuildFurther && !call.signal.aborted && done.rows.length <= call.settings.itemAdviceChanges && done.rows.some((row) => row.applied)) {
    // Optional reads must never replace a committed result with a fault or interrupt its receipt.
    try {
      if (!merge && (await call.deps.files.read("tools", "item_merge")) === undefined) return reply;
      if (call.signal.aborted) return reply;
      const { queryAway } = await import("./world-query");
      await queryAway(call.deps.reads, {}, stagedCall, { ids: done.rows.map((row) => row.id), reality: run.draft.base.reality, reply });
    } catch (error) {
      if (call.signal.aborted) return reply;
      try {
        call.deps.env.failed?.({ op: "thing-tidy", error, turn: call.scope.turn ?? "", change: null });
      } catch {
        // Even a reporting failure cannot revoke the committed receipt.
        return reply;
      }
    }
  }
  return reply;
}

async function applyLanes(args: JsonObject, call: Call): Promise<readonly CallLane[]> {
  if (args.trial === true || (typeof args.trial === "string" && args.trial.trim() !== "")) return [];
  let stagedCall = call.wakingWindow !== undefined ? { ...call, wakingWindow: undefined } : call;
  const first = stagedCall.reply();
  const asked = readCall(args, stagedCall, first);
  if (asked === null) return [];
  if (call.right !== "yes" && call.right !== "merge") return [];
  if ((call.right === "merge" || asked.some((a) => a.def.name === "merge")) && await mergeRestriction(stagedCall, asked)) return [];
  const writing = asked.filter((a) => !isWorldNearLook(a.def.name, a.args));
  if (writing.length === 0) return [];
  const base = await readingOrOffThread(stagedCall, first);
  if (base === null) return [];
  await prepareBases(stagedCall, writing);
  const beatHours = await prepareStage(stagedCall, writing);
  if (beatHours !== undefined) stagedCall = { ...stagedCall, beatHours };
  const begunDeliveries = await prepareDeliveries(stagedCall, writing);
  if (begunDeliveries !== undefined) stagedCall = { ...stagedCall, begunDeliveries };
  if (writing.some((a) => a.def.name === "merge")) base.reviewHeadValue = await reviewHead(stagedCall, base.turn);
  const tried = attempt(stagedCall, base, writing, new Set());
  if (tried.unread) return [];
  const lanes = [...new Set(writing.map((a) => a.lane))];
  return lanes.map((lane) => ({ lane, args: { operations: writing.filter((a) => a.lane === lane).map((a) => a.args) as JsonValue[] } }));
}

async function applyOperations(args: JsonObject, call: Call): Promise<Reply> {
  const { trial: rawTrial, ...rest } = args;
  const trial = rawTrial === true || (typeof rawTrial === "string" && rawTrial.trim() !== "") ? (typeof rawTrial === "string" ? rawTrial.trim() : true) : undefined;
  const first = call.reply();
  const asked = readCall(rest, call, first);
  if (asked === null) return first;
  // A name not there may be made by an operation earlier in this same call; the operation that could not read it takes what it takes,
  // and says what more its own `explain` gives.
  const explain = (reply: Reply, unread: Unread, reading: Reading): void => {
    if (unread.want !== undefined) reply.line(`make_${unread.want}`, {});
    const a = asked.find((x) => x.n === unread.fields.n);
    if (a === undefined) return;
    takesLine(reply, a.def, a.args);
    a.def.explain?.(reply, a.n, a.args, reading);
  };
  return runOperations({ ...call, ...(trial !== undefined ? { trial } : {}), rawArgs: rest }, asked, explain);
}

export const WORLD_APPLY: ToolSpec = {
  name: "world_apply",
  family: "state",
  tier: "write",
  right: "records.world",
  rightStates: ["merge"],
  // The schema holds what the check before the tool can fail on: the list, each operation's name and what its kind needs, and the choices of precision, standing and source. An argument an operation does not read is said in the answer, never refused.
  properties: { operations: { type: "array", minItems: 1, items: OPERATION_ITEM }, trial: TRIAL_WRITE_ARG },
  required: ["operations"],
  example: { operations: [OPERATIONS[2]?.example ?? {}, OPERATIONS[5]?.example ?? {}] },
  lanes: applyLanes,
  run: applyOperations,
};
