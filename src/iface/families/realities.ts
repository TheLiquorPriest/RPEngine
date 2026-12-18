// Realities (plan §6.6; the guide `.tools/realities.guide.md`), family `world`: `realities` lists the chat's realities, `reality_open`
// opens one from a stored world or as a copy of one as it stood at a turn, `reality_link` links one to another world or revision, and
// `travel` moves people from the reality the call is in to another, as one act. A reality opens, is linked and someone travels because
// a call says so; the store makes a reality's id as it records the opening, and keeps the act whole or not at all. What a caller may
// reach is `reachable`'s: an agent that plays a character is told only of the realities that character stands in.

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { readList } from "rp-harness/helpers";
import type { EntityId } from "../../shared/ids";
import { isRecord } from "../../shared/json";
import { tierBand } from "../../shared/tiers";
import { kindsNotDefined, travel as travelAct } from "../../engine/realities";
import { isGone } from "../../engine/scope";
import { inCommon, type RealityListed, selfIn } from "../../store/realities";
import { type ChangeRow, FIRST_REALITY, STORE_OPS } from "../../store/types";
import { readingOrOffThread, unreadable } from "../fixed";
import { type Call, OBJECT, type Reply, TEXT, TEXTS, type ToolSpec, YES_NO } from "../kit";
import { find, isUnread, missed, missedData, named, textArg, type OpContext, type Unread } from "../ops";
import { clockText } from "../ops-time";
import type { Reading } from "../reading";
import { reachable, realityNamed, realityText } from "../reality";
import { type Provenance, PROVENANCE_PROPERTIES, provenanceOf } from "../source";
import { textOf } from "../texts";
import { commit, Draft } from "../writing";
import { readTool, type WriteDef, writeTool } from "./run";

const FAMILY = "world";

/** The realities a call may reach, the scene's first, read from the whole state its reading holds. */
function reached(r: Reading, call: Pick<Call, "scope" | "agent" | "deps">): RealityListed[] {
  return reachable(r.whole, call);
}

/** The reality words name among those a call may reach; or the line that says none of them is that, or several are. */
function realityOf(open: readonly RealityListed[], field: string, said: string, at: { n?: number; op?: string } = {}): RealityListed | Unread {
  const found = realityNamed(open, said);
  if (!Array.isArray(found)) return found;
  if (found.length > 1) return { line: "several", fields: { ...at, field, name: said, several: textOf(found.map(realityText)) } };
  return { line: "no_reality", fields: { id: said, exist: textOf(open.map(realityText)) }, data: { field, choices: open.map((x) => x.id) } };
}

/** A reality as `realities` gives it: its id, name, world and revision, its clock as its calendar shows it, the people present, and how it was opened. */
function realityRow(r: Reading, listed: RealityListed): JsonObject {
  const there = r.in(listed.id) as Reading;
  // What its world does not define the kind of, where it was linked to another: there still, not applying.
  const outside = kindsNotDefined(there.registry, there.state.world, there.doc);
  const world = there.state.world;
  const cast: string[] = [];
  let people = 0;
  for (const [id, e] of Object.entries(world.entities)) {
    if (!there.isPerson(id) || isGone(world, id)) continue;
    people++;
    if (id === there.doc.pov || tierBand(there.doc, e.tier) === "principal") cast.push(named(there, id));
  }
  const opened = listed.opened;
  return {
    id: listed.id,
    name: listed.name,
    world: { id: listed.world.id, name: there.doc.name },
    revision: listed.revision,
    clock: clockText({ reading: there }, world.clock),
    cast: textOf(cast.sort()),
    people,
    ...(outside.things.length > 0 ? { not_applying: { kinds: textOf(outside.kinds), things: textOf(outside.things.map((id) => named(there, id))) } } : {}),
    ...(listed.scene ? { scene: true } : {}),
    ...(opened !== undefined ? { opened: { ...(opened.turn !== "" ? { turn: opened.turn } : {}), ...(opened.from !== undefined ? { from: { reality: opened.from.reality, turn: opened.from.turn } } : {}) } } : {}),
  };
}

const realities = readTool({
  name: "realities",
  family: FAMILY,
  replay: "safe",
  properties: {},
  required: [],
  example: {},
  read(r, _args, reply, call) {
    const open = reached(r, call);
    // Named, the one reality the call is in alone.
    const shown = call.reality === undefined ? open : open.filter((x) => x.id === r.reality);
    const scene = open.find((x) => x.scene);
    if (scene !== undefined && open.length > 1) reply.line("realities_scene", { reality: realityText(scene) });
    reply.data({ realities: shown.map((x) => realityRow(r, x)) as unknown as JsonValue });
    return undefined;
  },
});

// ---------------------------------------------------------------- reality_open

/** What a reality is opened from, as the store's change takes it: a stored world at its newest revision, or a reality as it stood at the end of a turn; or what could not be read. */
async function openingOf(call: Call, r: Reading, args: JsonObject, name: string): Promise<{ value: JsonObject; said: JsonObject } | Unread> {
  const world = textArg(args, "world");
  const from = args.from;
  const given = from !== undefined && from !== null;
  if ((world === undefined) === !given) return { line: "reality_open_one", fields: {} };
  if (world !== undefined) {
    const service = call.deps.worlds;
    if (service === undefined) return { line: "worlds_none", fields: { tool: call.tool } };
    const stored = await service.list(call.scope.user);
    const lower = world.toLowerCase();
    const found = stored.find((w) => w.id === world) ?? stored.find((w) => w.name.trim().toLowerCase() === lower);
    if (found === undefined) return { line: "reality_no_world", fields: { world, worlds: textOf(stored.map((w) => `${w.name} [${w.id}]`)) }, data: { field: "world", choices: stored.map((w) => w.id) } };
    return { value: { name, world: { id: found.id, revision: found.head } }, said: { world: `${found.name} [${found.id}]` } };
  }
  if (!isRecord(from)) return { line: "unreadable", fields: { field: "from", value: JSON.stringify(from), wants: "{reality, turn}" } };
  const open = reached(r, call);
  const realitySaid = textArg(from, "reality");
  const source = realitySaid === undefined ? open.find((x) => x.id === r.reality) : realityOf(open, "from.reality", realitySaid);
  if (source === undefined) return { line: "no_reality", fields: { id: r.reality, exist: textOf(open.map(realityText)) } };
  if (isUnread(source)) return source;
  // The turns of this line, oldest first; the call's own turn has not ended, so it is never the newest by default.
  const line = (await call.deps.store.line(call.scope.chat)).map((t) => t.turn);
  const turnSaid = textArg(from, "turn");
  if (turnSaid !== undefined && !line.includes(turnSaid)) return { line: "no_turn", fields: { id: turnSaid, exist: textOf(line.slice(-call.settings.nearMatches)) } };
  const turn = turnSaid ?? line.filter((t) => t !== call.scope.turn).at(-1);
  if (turn === undefined) return { line: "reality_no_turn", fields: { reality: realityText(source) } };
  return { value: { name, from: { reality: source.id, turn } }, said: { from: realityText(source), turn } };
}

/** A reality's opening, recorded through the write queue as a call of one operation: its row, or why it could not be recorded. */
async function recordOne(call: Call, base: Reading, prov: Provenance, change: { op: string; value: JsonObject }): Promise<ChangeRow | Reply> {
  const draft = new Draft(base, call);
  draft.recordStoreOp(1, call.tool, "engine", prov, change);
  const worked = await commit(call, () => ({ out: null, draft }));
  if (worked.gone !== undefined) return unreadable(call, worked.gone);
  const row = worked.done?.rows[0];
  if (row === undefined) throw new Error("a reality's change worked out is recorded");
  return row;
}

/** The store's reasons a reality's change did not apply, each by its line (`store_<code>`) where the answers' file has one. */
function storeReports(reply: Reply, reports: ChangeRow["reports"]): void {
  for (const rep of reports) if (reply.says(`store_${rep.code}`)) reply.report(`store_${rep.code}`, { ...(rep.values ?? {}) });
}

const realityOpen: ToolSpec = {
  name: "reality_open",
  family: FAMILY,
  tier: "write",
  lane: "engine",
  right: "records.world",
  properties: { name: TEXT, world: TEXT, from: { type: "object", properties: { reality: TEXT, turn: TEXT } }, scene: YES_NO, ...PROVENANCE_PROPERTIES },
  required: ["name"],
  example: { name: "The Mirror Vale", world: "The Mirror Vale", scene: false, source: { from: "prose", message: "m-0040" } },
  async run(args, call) {
    const reply = call.reply();
    const name = textArg(args, "name");
    if (name === undefined) return reply.line("needs_field", { field: "name" }).fail();
    const prov = provenanceOf(args, call.agent);
    if ("field" in prov) return reply.line("unreadable", { field: prov.field, value: JSON.stringify(prov.value), choices: textOf(prov.choices) }).fail();
    const r = await readingOrOffThread(call, reply);
    if (r === null) return reply;
    const opening = await openingOf(call, r, args, name);
    if ("line" in opening) {
      reply.line(opening.line, opening.fields);
      if (opening.data !== undefined) reply.refusedWith(opening.data);
      return reply.line("nothing_recorded", {}).fail();
    }
    // Opened and, where the call asks, the scene moved into it: one change, in one write.
    const scene = args.scene === true;
    const opened = await recordOne(call, r, prov, { op: STORE_OPS.realityOpen, value: { ...opening.value, ...(scene ? { scene: true } : {}) } });
    if (!("applied" in opened)) return opened;
    if (!opened.applied) {
      storeReports(reply, opened.reports);
      return reply.line("reality_not_opened", { name }).fail();
    }
    const id = isRecord(opened.value) && typeof opened.value.id === "string" ? opened.value.id : "";
    const changes = [opened.id];
    reply.line("reality_opened", { reality: realityText({ id, name }), ...opening.said, ...(scene ? { scene: true } : {}) });
    reply.data({ reality: { id, name, ...opening.value, ...(scene ? { scene: true } : {}) }, changes });
    reply.details = { ...reply.details, changes };
    return reply;
  },
};

// ---------------------------------------------------------------- reality_link

const realityLink: ToolSpec = {
  name: "reality_link",
  family: FAMILY,
  tier: "write",
  lane: "engine",
  right: "records.world",
  properties: { world: TEXT, revision: TEXT, ...PROVENANCE_PROPERTIES },
  required: ["reality", "world"],
  example: { reality: "As it was", world: "The Hollow Vale", source: { from: "prose", message: "m-0044" } },
  async run(args, call) {
    const reply = call.reply();
    // The reality linked is the one the call is in, which its `reality` names (`withReality`): never the scene's by default.
    if (call.reality === undefined) return reply.line("needs_field", { field: "reality" }).fail();
    const worldSaid = textArg(args, "world");
    if (worldSaid === undefined) return reply.line("needs_field", { field: "world" }).fail();
    const prov = provenanceOf(args, call.agent);
    if ("field" in prov) return reply.line("unreadable", { field: prov.field, value: JSON.stringify(prov.value), choices: textOf(prov.choices) }).fail();
    const r = await readingOrOffThread(call, reply);
    if (r === null) return reply;
    const listed = reached(r, call).find((x) => x.id === r.reality) as RealityListed;
    const reality = realityText(listed);
    // The chat's own reality follows the chat's world, which only its owner moves, in Build: it is never linked.
    if (listed.id === FIRST_REALITY) return reply.line("reality_link_own", { reality }).fail();
    const service = call.deps.worlds;
    if (service === undefined) return reply.line("worlds_none", { tool: call.tool }).fail();
    const stored = await service.list(call.scope.user);
    const lower = worldSaid.toLowerCase();
    const found = stored.find((w) => w.id === worldSaid) ?? stored.find((w) => w.name.trim().toLowerCase() === lower);
    if (found === undefined) {
      reply.line("reality_no_world", { world: worldSaid, worlds: textOf(stored.map((w) => `${w.name} [${w.id}]`)) });
      reply.refusedWith({ field: "world", choices: stored.map((w) => w.id) });
      return reply.line("nothing_recorded", {}).fail();
    }
    const world = `${found.name} [${found.id}]`;
    const revisionSaid = textArg(args, "revision");
    if (revisionSaid !== undefined && !found.revisions.includes(revisionSaid)) {
      reply.line("reality_no_revision", { world, revision: revisionSaid, revisions: textOf(found.revisions.slice(-call.settings.nearMatches)) });
      reply.refusedWith({ field: "revision", choices: found.revisions });
      return reply.line("nothing_recorded", {}).fail();
    }
    const revision = revisionSaid ?? found.head;
    const head = revision === found.head ? { head: true } : {};
    if (listed.world.id === found.id && r.state.world.revision === revision) return reply.line("reality_linked_already", { reality, world, revision, ...head });
    const linked = await recordOne(call, r, prov, { op: STORE_OPS.realityLink, value: { id: listed.id, world: { id: found.id, revision } } });
    if (!("applied" in linked)) return linked;
    if (!linked.applied) {
      storeReports(reply, linked.reports);
      return reply.line("reality_not_linked", { reality }).fail();
    }
    const changes = [linked.id];
    reply.line("reality_linked", { reality, world, revision, ...head });
    // What the world does not define the kind of stays there as it was, listed as not applying.
    const outside = linked.reports.find((x) => x.code === "kinds_not_defined")?.values;
    const things = Array.isArray(outside?.things) ? outside.things.filter((t): t is string => typeof t === "string") : [];
    if (things.length > 0) reply.line("reality_link_outside", { reality, kinds: textOf(outside?.kinds), things: textOf(things.map((id) => named(r, id))) });
    reply.data({ reality: { id: listed.id, name: listed.name, world: { id: found.id, name: found.name }, revision }, ...(things.length > 0 ? { not_applying: { kinds: outside?.kinds ?? [], things } } : {}), changes });
    reply.details = { ...reply.details, changes };
    return reply;
  },
};

// ---------------------------------------------------------------- travel

/** The names `who` gives: one, or a list (including a JSON list passed as text). */
function namesOf(said: JsonValue | undefined): string[] {
  const parsed = readList(said);
  if (parsed !== undefined) return parsed.filter((s): s is string => typeof s === "string" && s.trim() !== "");
  if (typeof said === "string") return said.trim() === "" ? [] : [said];
  return [];
}

/** The engine's refusal of an act of travel, as the answer says it: the line named `store_<code>`, the store's own for the same refusal. */
function travelRefused(o: OpContext, to: RealityListed, code: string, values: JsonObject | undefined): Unread {
  const at = { n: o.n, op: o.op };
  const v = values ?? {};
  const name = (id: JsonValue | undefined): string => (typeof id === "string" ? named(o.reading, id) : "");
  switch (code) {
    case "missing_kinds":
      return { line: "store_missing_kinds", fields: { ...at, kinds: textOf(v.kinds), reality: realityText(to) }, data: { kinds: v.kinds ?? [] } };
    case "missing_traveller":
      return { line: "store_missing_traveller", fields: { ...at, who: name(v.who), reality: realityText({ id: o.reading.reality, name: o.reading.whole.reality?.name ?? "" }) } };
    case "not_carried":
      return { line: "store_not_carried", fields: { ...at, thing: name(v.thing) } };
    case "id_taken":
      return { line: "store_id_taken", fields: { ...at, id: textOf(v.id), reality: realityText(to) } };
    case "self_unclear":
      return { line: "store_self_unclear", fields: { ...at, who: name(v.id), reality: realityText(to) } };
    default:
      return { line: "not_applicable", fields: { ...at, code } };
  }
}

const travelDef: WriteDef = {
  name: "travel",
  family: FAMILY,
  lane: "engine",
  properties: { who: { anyOf: [TEXT, TEXTS] }, to: TEXT, at: TEXT, carry: TEXTS, as: { anyOf: [TEXT, OBJECT] }, scene: YES_NO },
  required: ["who", "to", "at"],
  example: { who: ["wren", "bram"], to: "The Mirror Vale", at: "market_square", source: { from: "prose", message: "m-0042" } },
  run(o) {
    const r = o.reading;
    const from = r.reality;
    const open = reached(r, o.call);
    const to = realityOf(open, "to", textArg(o.args, "to") ?? "", { n: o.n, op: o.op });
    if (isUnread(to)) return to;
    if (to.id === from) return { line: "travel_same", fields: { n: o.n, op: o.op, reality: realityText(to) } };
    const who: EntityId[] = [];
    for (const said of namesOf(o.args.who)) {
      const found = find(o, "who", "entity", false, said);
      if (isUnread(found)) return found;
      if (!who.includes(found.id)) who.push(found.id);
    }
    if (who.length === 0) return { line: "needs", fields: { n: o.n, op: o.op, fields: ["who"] } };
    const there = r.in(to.id) as Reading;
    const atSaid = textArg(o.args, "at") ?? "";
    const place = there.find(atSaid, "place");
    if (!("ref" in place)) {
      if (place.several.length > 0) return { line: "several", fields: { n: o.n, op: o.op, field: "at", name: place.name, several: textOf(place.several.map((x) => `${x.name} [${x.id}]`)) } };
      return { line: "unknown", fields: { n: o.n, op: o.op, ...missed(there.lines, "at", place, "place") }, want: "place", data: missedData(place) };
    }
    let carry: EntityId[] | undefined;
    if (Array.isArray(o.args.carry)) {
      carry = [];
      for (const said of namesOf(o.args.carry)) {
        const found = find(o, "carry", "thing", false, said);
        if (isUnread(found)) return found;
        carry.push(found.id);
      }
    }
    // `as` by traveller: each named as `who` names them, by name or id.
    const asSaid = o.args.as;
    const as: Record<EntityId, EntityId> = {};
    if (typeof asSaid === "string" && asSaid.trim() !== "" && who.length === 1) as[who[0] as EntityId] = asSaid.trim();
    else if (isRecord(asSaid)) {
      for (const [said, id] of Object.entries(asSaid)) {
        if (typeof id !== "string" || id.trim() === "") continue;
        const found = find(o, "as", "entity", false, said);
        if (isUnread(found)) return found;
        as[found.id] = id.trim();
      }
    }
    // The act as the store will apply it, tried first on the state the call reads: refused here, nothing is recorded. One who goes back
    // to a self left there goes back to it, under whatever ids it went by between (`toSelves`); the change names every such id in `as`,
    // so the fold reads it so.
    const common = inCommon(r.whole, from, to.id, o.call.deps.env.worlds, o.call.deps.env.took);
    const act = travelAct(r.registry, { id: from, world: o.draft.w.state, doc: r.doc }, { id: to.id, world: there.state.world, doc: there.doc }, { who, at: place.id, ...(carry !== undefined ? { carry } : {}), as, selves: selfIn(r.whole, from, to.id), toSelves: true, common });
    if ("code" in act) return travelRefused(o, to, act.code, act.values);
    const scene = o.args.scene === true;
    const taken = Object.fromEntries(act.moved.filter((m) => m.as !== m.id).map((m) => [m.id, m.as]));
    o.draft.recordStoreOp(o.n, o.op, "engine", o.prov, { op: STORE_OPS.travel, value: { who, from, to: to.id, at: place.id, ...(carry !== undefined ? { carry } : {}), ...(Object.keys(taken).length > 0 ? { as: taken } : {}), ...(scene ? { scene: true } : {}) } });
    const went = act.moved.filter((m) => who.includes(m.id));
    const carried = act.moved.filter((m) => !who.includes(m.id));
    const fromText = realityText(open.find((x) => x.id === from) ?? { id: from, name: "" });
    o.reply.line("travelled", { n: o.n, op: o.op, who: textOf(went.map((m) => named(r, m.id))), from: fromText, to: realityText(to), at: `${place.name} [${place.id}]`, carried: textOf(carried.map((m) => named(r, m.id))), back: textOf(went.filter((m) => !m.made).map((m) => named(there, m.as))), ...(scene ? { scene: true } : {}) });
    o.after(() => ({ travelled: { from, to: to.id, at: place.id, moved: act.moved.map((m) => ({ id: m.id, ...(m.as !== m.id ? { as: m.as } : {}), made: m.made })), ...(scene ? { scene: true } : {}) } }));
    return undefined;
  },
};

/** The family's tools, as RPH's search finds them. */
export const REALITY_TOOLS: readonly ToolSpec[] = [realities, realityOpen, realityLink, writeTool(travelDef)];
