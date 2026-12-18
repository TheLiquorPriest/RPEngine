// The everyday operations on people and things (the skills `items-and-wardrobe`, `vehicles`,
// `places-and-maps`): `move`, `place`, `give`, `wear`, `store` and `spawn`. Each runs through
// today's things model and moves (`engine/thing-ops`, `engine/relocate`), which keep a thing's four
// facts apart, asked for advice: where its rules would refuse a change for what it means (a thing too
// big for what it goes into, a return to someone who is not its owner, a giver who does not hold it,
// a loan ending before now, a second thing of a name), the change is applied as given and the answer
// reports it. A name that is not recorded is answered as not there, with its near matches: only
// `spawn` makes anything, and a name an operation names that no recorded thing goes by is never made for it.

import { makePlace, PLACE_MAKE_KINDS } from "../places/make";
import { PLACE_OPS, type PromiseValue } from "../places/fold";
import { evaluateStandard } from "../places/promises";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { readList } from "rp-harness/helpers";
import { ownersIn } from "../shared/finance";
import { hashJson } from "../shared/hash";
import type { EntityId } from "../shared/ids";
import { isRecord } from "../shared/json";
import { normalizePositionalArg } from "../shared/moves";
import type { LedgerEvent } from "../shared/ledger";
import { type HandoverBasis, type ItemOp, PLACE_KINDS, type PlaceKind, type Spot, type Support } from "../shared/things";
import { reachOf } from "../engine/access";
import { applyEffects } from "../engine/effects";
import { own } from "../engine/pack-kit";
import { baseWorld, findPlaces, placeOp } from "../engine/places-in-play";
import { relocate, relocateInto, relocateOnto } from "../engine/relocate";
import { createRng } from "../engine/rng";
import { isGone, kindIs, placeOfEntity } from "../engine/scope";
import { putAwaySpot } from "../engine/thing-gm";
import { applyItemOp, type ItemOpApplied } from "../engine/thing-ops";
import { holdersOf, isThing, possessorOf, restOf, spotOf, supportOf } from "../engine/things";
import { canSeeEntity } from "../engine/visibility";
import { thingTypes } from "../engine/thing-view";
import { chatDraftOf, draftEvent } from "../engine/world-draft";
import { bestiaryOf, bestiaryRow } from "./bestiary";
import { find, findOptional, isUnread, itemOptions, named, notAs, notOneOf, type OpContext, type OpDef, protectedByBuildFurther, refusedAs, textArg, type Unread, unknownFields, WRITE_OPS_BY_NAME } from "./ops";
import { hasWhere, whereEvent } from "./map/record";
import { nearestOf, type Found, type Reading, type Want } from "./reading";
import { PROVENANCE_PROPERTIES } from "./source";
import { textOf } from "./texts";
import { timeArg } from "./ops-time";
import { say } from "../shared/lines";

/** How a thing passed from one person to another, as the skill says it, to today's handover bases. */
export const HOW_GIVEN: Readonly<Record<string, HandoverBasis>> = { handed: "hold", lent: "loan", returned: "return", given: "gift", sold: "sale", traded: "trade", stolen: "theft" };

/** Where a spot is, for an answer: a place's, a holder's or a support's name with its id. */
function spotName(o: OpContext, spot: Spot | Support): string {
  return named(o.reading, "place" in spot ? spot.place : "in" in spot ? spot.in : spot.on);
}

/** What an applied item op says beyond its events: what the engine advised is a report on the operation, and what it filled in from the world is recorded as filled in. */
function reportItem(o: OpContext, out: ItemOpApplied, where?: string): void {
  if (out.filled !== undefined) o.draft.markFilled(out.filled);
  for (const advice of out.advice ?? []) {
    if (advice.code === "same_name" && out.made !== undefined) {
      // The engine's combined string can include secret matches. Reviewers receive scoped pairs after staging.
      if (o.call.tool === "world_apply" && isItemReviewer(o.call)) continue;
      const existing = typeof advice.values?.existing === "string" ? advice.values.existing : undefined;
      if (!existing || !visibleEntity(o.reading, existing)) continue;
      const merge = JSON.stringify({ tool: "item_merge", keep: existing, drop: out.made });
      const remove = JSON.stringify({ tool: "item_remove", item: out.made, why: "duplicate" });
      o.draft.adviseOp(o.n, {
        code: "same_name",
        values: {
          ...(advice.values ?? {}),
          same: named(o.reading, existing),
          ...(where !== undefined ? { where } : {}),
          merge,
          remove,
        },
      });
    } else {
      o.draft.adviseOp(o.n, advice);
    }
  }
}

/**
 * Puts a thing at a spot through today's one location writer, asked for advice: what its size rules, a part or a built-in, a cycle or
 * an owner would refuse is applied as given and comes back as a report on the operation. A thing already there changes nothing, and
 * the answer says so.
 */
export function putThing(o: OpContext, thing: EntityId, to: Spot | Support, why: string): Unread | undefined {
  const out = applyItemOp(o.draft.w, { do: "move", item: thing, to, why }, { ...itemOptions(o), advise: true });
  if ("code" in out) {
    if (out.code !== "no_change") return refusedAs(o, out, "place" in to ? "at" : "on" in to ? "on" : "in", "place" in to ? "place" : "on" in to ? "thing" : "holder");
    o.reply.line("already_so", { n: o.n, op: o.op, what: named(o.reading, thing) });
    return undefined;
  }
  reportItem(o, out);
  return undefined;
}

/** Moves a person (or a group, or anything that is not a thing) to a place, out of whatever holds them, through today's one move path. */
function movePerson(o: OpContext, who: EntityId, to: string, along: boolean): Unread | undefined {
  const events = relocate(o.draft.w.ctx, who, to, along ? { along: true } : {});
  if ("code" in events) return refusedAs(o, events, "to", "place");
  const bad = o.draft.applyAll(events);
  return bad ? refusedAs(o, bad, "to", "place") : undefined;
}

/** Puts someone on a support (seated on a table, riding on a cart) through the engine's support path (`relocateOnto`): they stand where it stands and go where it goes; nothing of a holder's rules applies. */
export function putOnSupport(o: OpContext, who: EntityId, support: EntityId): Unread | undefined {
  if (own(o.draft.w.state.entities, who)?.relations.some((r) => r.type === "on" && r.to === support)) {
    o.reply.line("already_so", { n: o.n, op: o.op, what: named(o.reading, who) });
    return undefined;
  }
  const events = relocateOnto(o.draft.w.ctx, who, support);
  if ("code" in events) return refusedAs(o, events, "on", "thing");
  const bad = o.draft.applyAll(events);
  return bad ? refusedAs(o, bad, "on", "thing") : undefined;
}

/** Moves someone or something to a place: a thing through the things model, anyone else through the move path. */
export function moveTo(o: OpContext, who: EntityId, place: string): Unread | undefined {
  return isThing(o.draft.w.ctx, who) ? putThing(o, who, { place }, textArg(o.args, "why") ?? "") : movePerson(o, who, place, false);
}

/** A square on a map, as `[column, row]` counted from 1 at the top left, as the map prints it; undefined when none is given. */
function squareArg(o: OpContext, args: JsonObject = o.args): [number, number] | Unread | undefined {
  const v = args.square;
  if (v === undefined || v === null) return undefined;
  if (Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number" && Number.isInteger(x) && x >= 1)) return [v[0] as number, v[1] as number];
  return notAs(o, "square", v, "square");
}

/** Words given for where something goes that name nothing there is, nor anything of another kind, with what says so. */
interface SaidWhere {
  field: string;
  words: string;
  unread: Unread;
}

/**
 * What a call says of where someone or something is within its place besides a square, gathered as the
 * call goes: words that name nothing (`said`), a zone the map has no square for, words already worded
 * (beside someone with no square to stand on), and whether it was put on a square, which leaves no
 * old words behind.
 */
export interface Soft {
  said: SaidWhere[];
  words: string[];
  zone?: string;
  squared: boolean;
}

export const noSoft = (): Soft => ({ said: [], words: [], squared: false });

/**
 * Puts someone or something at a square, beside someone, or in a zone of the place's map, through
 * the grid's own placing, as `args` say (the call's own, or a companion's entry of `with`). What the
 * grid says of it (the way taken and its time) is said in the answer, as the map's part words it;
 * what does not add up where it now stands (a square in a wall, a full room, no way there) is a
 * report kept with the change; and a square code chose is recorded as an assumption. Where there is
 * no square to give (no map, no such zone, no one to stand beside, or words that name nothing) the
 * zone or the words are kept as its position (`soft`), never refused; only a square that does not
 * exist is, answered with what does.
 */
function placeOnMap(o: OpContext, who: EntityId, place: string | null, args: JsonObject, soft: Soft): Unread | undefined {
  const square = squareArg(o, args);
  if (isUnread(square)) return square;
  const saidBeside = args.beside ?? (typeof args.near === "string" ? args.near : undefined);
  let near: Found | undefined;
  if (saidBeside !== undefined && saidBeside !== null) {
    const r = find(o, "beside", "entity", false, saidBeside);
    if (!isUnread(r)) near = r;
    else if (r.line === "unknown" && r.fields.other === "" && typeof saidBeside === "string") soft.said.push({ field: "beside", words: saidBeside.trim(), unread: r });
    else return r;
  }
  const zone = textArg(args, "zone");
  if (square === undefined && near === undefined && zone === undefined) return undefined;
  // With no place there is no map: a zone or someone to stand beside stay as words until it is given a place.
  if (place === null) {
    if (square !== undefined) return { line: "needs", fields: { n: o.n, op: o.op, fields: ["at"] } };
    if (zone !== undefined) soft.zone = zone;
    if (near !== undefined) soft.words.push(say("eng_near_id", { id: o.reading.nameOf(near.id) }));
    return undefined;
  }
  const grid = o.call.deps.grid;
  const placed = grid.place({ state: { ...o.reading.state, world: o.draft.w.state }, env: o.call.deps.env, who, place, nearMatches: o.call.settings.nearMatches, ...(square ? { square } : {}), ...(near ? { near: near.id } : {}), ...(zone !== undefined ? { zone } : {}) });
  if ("problem" in placed) return { line: placed.problem, fields: { n: o.n, op: o.op, ...placed.fields } };
  if ("kept" in placed) {
    if (placed.kept.zone !== undefined) soft.zone = placed.kept.zone;
    if (placed.kept.words !== undefined) soft.words.push(placed.kept.words);
  } else {
    const events = placed.events as unknown as LedgerEvent[];
    const bad = placed.filled === true ? o.draft.fillWith(events) : o.draft.applyAll(events);
    if (bad) return { line: "not_applicable", fields: { n: o.n, op: o.op, code: bad.code } };
    soft.squared = true;
    for (const said of placed.said ?? []) o.reply.line("on_map", { n: o.n, op: o.op, said });
  }
  for (const r of placed.reports ?? []) o.reply.reported(r.line, { n: o.n, op: o.op, ...r.fields }, r.words);
  return undefined;
}

/**
 * A name argument for where something goes (a support, a holder, a place), found as wanted on the
 * draft as it stands; or, for words that name nothing there is nor anything of another kind,
 * undefined, the words added to `said` to be kept on what goes there.
 */
function whereNamed(o: OpContext, field: string, want: Want, said: SaidWhere[]): Found | Unread | undefined {
  const r = findOptional(o, field, want);
  const words = o.args[field];
  if (!isUnread(r) || r.line !== "unknown" || r.fields.other !== "" || typeof words !== "string") return r;
  said.push({ field, words: words.trim(), unread: r });
  return undefined;
}

/**
 * What a call said of where `id` is within its place besides a square, kept as its position
 * (`space.where`, written whole): words that name nothing, a zone, and words already worded. Put on a
 * square with nothing else said, it leaves the words it had behind. Said once in the answer.
 */
export function keepWhere(o: OpContext, id: EntityId, soft: Soft): Unread | undefined {
  const words = [...soft.said.map((s) => `${s.field} ${s.words}`), ...soft.words];
  if (words.length === 0 && soft.zone === undefined && !(soft.squared && hasWhere(o.draft.w.state, id))) return undefined;
  const bad = o.draft.applyAll([whereEvent(id, { ...(soft.zone !== undefined ? { zone: soft.zone } : {}), ...(words.length > 0 ? { words: words.join(", ") } : {}) }) as unknown as LedgerEvent]);
  if (bad) return { line: "not_applicable", fields: { n: o.n, op: o.op, code: bad.code } };
  if (soft.said.length > 0) o.reply.line("said_where", { n: o.n, op: o.op, what: named(o.reading, id), said: textOf(soft.said.map((s) => s.words)) });
  return undefined;
}

/** A place where code chooses one, kept only when the world as the chat plays it has that place: nothing is ever put somewhere that does not exist. */
function placeThere(o: OpContext, place: string | null): string | null {
  return place !== null && own(o.draft.w.world.places, place) !== undefined ? place : null;
}

/** Where someone acts when an operation names no one: the scene's place, else where the player character is. */
function actingPlace(o: OpContext): string | null {
  return scenePlace(o) ?? placeThere(o, placeOfEntity(o.draft.w.state, o.draft.w.world.pov));
}

/**
 * `in` named something that is not a place or something that holds things (the world, the groups, elsewhere): the answer says what
 * `in` takes and lists the near holders and the near places.
 */
function wrongIn(o: OpContext, said: string): Unread {
  const holders = o.reading.find(said, "holder");
  const places = o.reading.find(said, "place");
  const near = [...("near" in holders ? holders.near : []), ...("near" in places ? places.near : [])].map((x) => `${x.name} [${x.id}]`);
  return { line: "unknown", fields: { n: o.n, op: o.op, ...unknownFields(o.call.lines, "in", "in", said, near) } };
}

const move: OpDef = {
  name: "move",
  lane: "engine",
  needs: ["who", "to"],
  takes: ["who", "to", "with", "square", "beside", "zone", "why"],
  example: { op: "move", who: "bram", to: "market_square", with: ["odile"], source: { from: "prose", message: "m-0012" }, standing: "established" },
  run(o) {
    const from = o.draft.w.events.length;
    const who = find(o, "who", "entity");
    if (isUnread(who)) return who;
    const to = find(o, "to", "place");
    if (isUnread(to)) return to;
    const company: { found: Found; where: JsonObject }[] = [];
    const given = o.args.with;
    const companions = readList(given) ?? (typeof given === "string" || (typeof given === "object" && given !== null) ? [given] : []);
    for (const said of companions) {
      // A companion is a name, or an entry with its name as `who` and, as `who` has, a square, a zone or someone to be beside. An entry that is neither is not skipped: it is refused naming `with` and what it takes.
      const entry = typeof said === "object" && said !== null && !Array.isArray(said) ? normalizePositionalArg("world_apply", "move", said as JsonObject) : null;
      const name = entry !== null ? entry.who : said;
      if (typeof name !== "string") return notAs(o, "with", said, "names");
      const r = find(o, "with", "entity", false, name);
      if (isUnread(r)) return r;
      company.push({ found: r, where: entry ?? {} });
    }
    for (const [i, one] of [{ found: who, where: o.args }, ...company].entries()) {
      const guarded = protectedByBuildFurther(o, one.found.id);
      if (guarded) return guarded;
      const failed = isThing(o.draft.w.ctx, one.found.id) ? putThing(o, one.found.id, { place: to.id }, textArg(o.args, "why") ?? "") : movePerson(o, one.found.id, to.id, i > 0);
      if (failed) return failed;
    }
    // Where each stands there, as the call says: a square, a zone, beside someone, or words; with none given, no square and no old words.
    for (const one of [{ found: who, where: o.args }, ...company]) {
      const soft = noSoft();
      const failed = placeOnMap(o, one.found.id, to.id, one.where, soft) ?? keepWhere(o, one.found.id, soft);
      if (failed) return failed;
    }
    o.draft.record(o.n, o.op, "engine", o.prov, from);
    return undefined;
  },
};

const place: OpDef = {
  name: "place",
  lane: "engine",
  // (S17Story, places) `place` also makes a place: with a `name` and a `kind` of place, and no `what` to set down.
  needs: [],
  takes: ["what", "at", "on", "by", "square", "beside", "zone", "why", "name", "kind", "in", "way", "along", "sources", "description", "base", "fields", "owner", "near"],
  example: { op: "place", what: "lantern", on: "table", source: { from: "prose", message: "m-0013" } },
  run(o) {
    if (o.args.what === undefined || o.args.what === null || o.args.what === "") {
      const hasWay = textArg(o.args, "way") !== undefined;
      const name = textArg(o.args, "name");
      if (name === undefined && !hasWay) return { line: "needs_any", fields: { n: o.n, op: o.op, fields: ["what", "name"] } };
      const kind = textArg(o.args, "kind") ?? (hasWay ? "spot" : undefined);
      if (kind === undefined) return { line: "needs", fields: { n: o.n, op: o.op, fields: ["kind"] } };
      if (!PLACE_MAKE_KINDS.includes(kind)) return notOneOf(o, "kind", kind, PLACE_MAKE_KINDS);
      return makePlace(o, name, kind);
    }
    const w = o.draft.w;
    const from = w.events.length;
    const soft = noSoft();
    const said = soft.said;
    const at = findOptional(o, "at", "place");
    if (isUnread(at)) return at;
    const on = whereNamed(o, "on", "thing", said);
    if (isUnread(on)) return on;
    const by = whereNamed(o, "by", "person", said);
    if (isUnread(by)) return by;
    // Where it is set down, the most exact first: on a thing, in someone's hands, at a place.
    const asked: Spot | Support | null = on ? { on: on.id } : by ? { in: by.id } : at ? { place: at.id } : null;
    const what = find(o, "what", "entity");
    if (isUnread(what)) return what;
    const guarded = protectedByBuildFurther(o, what.id);
    if (guarded) return guarded;
    const here = placeOfEntity(w.state, what.id);
    if (!isThing(w.ctx, what.id) && on) {
      // Someone on something: where it is, as it goes.
      const failed = putOnSupport(o, what.id, on.id);
      if (failed) return failed;
    } else if (!isThing(w.ctx, what.id)) {
      // Someone set down somewhere: out of what holds them (a vehicle), at the place, as the move path puts them.
      const to = at?.id ?? here;
      if (to === null) return { line: "needs", fields: { n: o.n, op: o.op, fields: ["at"] } };
      const failed = movePerson(o, what.id, to, false) ?? placeOnMap(o, what.id, to, o.args, soft);
      if (failed) return failed;
    } else {
      const spot: Spot | Support | null = asked ?? (here !== null ? { place: here } : null);
      if (spot === null) {
        // With no place to put it at, words or a zone for where it is stay as its position until a call gives it a place.
        const unplaced = placeOnMap(o, what.id, null, o.args, soft);
        if (unplaced) return unplaced;
        if (soft.said.length === 0 && soft.words.length === 0 && soft.zone === undefined) return { line: "needs", fields: { n: o.n, op: o.op, fields: ["at"] } };
      } else {
        // Said to be on or with something that names nothing, and lying where it is set down already: only the words are new.
        const now = spotOf(w.state, what.id);
        const still = said.length > 0 && ("on" in spot ? supportOf(w.state, what.id) === spot.on : now !== null && ("place" in now ? "place" in spot && now.place === spot.place : "in" in spot && now.in === spot.in));
        const failed = still ? undefined : putThing(o, what.id, spot, textArg(o.args, "why") ?? "");
        if (failed) return failed;
        if ("place" in spot) {
          const mapped = placeOnMap(o, what.id, spot.place, o.args, soft);
          if (mapped) return mapped;
        }
      }
    }
    const kept = keepWhere(o, what.id, soft);
    if (kept) return kept;
    o.draft.record(o.n, o.op, "engine", o.prov, from);
    return undefined;
  },
};

const give: OpDef = {
  name: "give",
  lane: "engine",
  needs: ["what", "to", "how"],
  takes: ["what", "to", "from", "how", "until", "why"],
  example: { op: "give", what: "knife", from: "wren", to: "bram", how: "lent", until: "2031-03-02 08:00", source: { from: "prose", message: "m-0014" } },
  run(o) {
    const w = o.draft.w;
    const from = w.events.length;
    const what = find(o, "what", "thing");
    if (isUnread(what)) return what;
    const guarded = protectedByBuildFurther(o, what.id);
    if (guarded) return guarded;
    const to = find(o, "to", "person");
    // Something that is no person is not given to: the answer names the operation that puts a thing in a holder.
    if (isUnread(to)) return to.line === "unknown" && to.fields.other !== "" ? { ...to, line: "use_store" } : to;
    const giver = findOptional(o, "from", "entity");
    if (isUnread(giver)) return giver;
    const how = textArg(o.args, "how");
    if (how === undefined || !Object.hasOwn(HOW_GIVEN, how)) return notOneOf(o, "how", o.args.how ?? null, Object.keys(HOW_GIVEN));
    const basis = HOW_GIVEN[how] as HandoverBasis;
    const until = timeArg(o, "until");
    if (isUnread(until)) return until;
    const holder = possessorOf(w.ctx, what.id);
    if (giver !== undefined && holder !== giver.id) o.reply.report("not_holding", { n: o.n, op: o.op, from: named(o.reading, giver.id), what: named(o.reading, what.id), holder: holder === null ? "" : named(o.reading, holder) });
    // A loan ending before now, a return to someone who is not an owner, a thing too big to carry, a vehicle taken by hand: each is recorded as given and comes back as a report.
    const out = applyItemOp(w, { do: "hand", item: what.id, to: to.id, basis, why: textArg(o.args, "why") ?? "", ...(until !== undefined ? { until } : {}) }, { ...itemOptions(o), advise: true });
    if ("code" in out) {
      if (out.code !== "no_change") return refusedAs(o, out, "to", "person");
      o.reply.line("already_so", { n: o.n, op: o.op, what: named(o.reading, what.id) });
    } else reportItem(o, out);
    o.draft.record(o.n, o.op, "engine", o.prov, from);
    return undefined;
  },
};

/** A slot as the call says it: "ready" (in hand), or a slot of the world's gear, as a key. */
function slotOf(said: string | undefined): string | undefined {
  if (said === undefined) return undefined;
  const key = said.toLowerCase().replace(/[\s-]+/g, "_");
  return key === "ready" || key === "hand" || key === "in_hand" ? "hand_held" : key;
}

const wear: OpDef = {
  name: "wear",
  lane: "engine",
  needs: ["what", "who"],
  takes: ["what", "who", "off", "slot"],
  example: { op: "wear", what: "cloak", who: "wren", off: true, source: { from: "prose", message: "m-0015" } },
  run(o) {
    const w = o.draft.w;
    const from = w.events.length;
    const what = find(o, "what", "thing");
    if (isUnread(what)) return what;
    const guarded = protectedByBuildFurther(o, what.id);
    if (guarded) return guarded;
    const who = find(o, "who", "person");
    if (isUnread(who)) return who;
    const slot = slotOf(textArg(o.args, "slot"));
    // Put on from out of reach (someone else has it, or it is beyond a short walk): on them all the same, and reported, as a change of clothes reports a piece not to hand.
    const holder = possessorOf(w.ctx, what.id);
    const away = o.args.off !== true && holder !== who.id && (holder !== null || reachOf(w.ctx, who.id, what.id).reach === "away");
    const out = applyItemOp(w, { do: "wear", item: what.id, who: who.id, ...(o.args.off === true ? { off: true } : {}), ...(slot !== undefined ? { slot } : {}) }, { ...itemOptions(o), advise: true });
    if ("code" in out) {
      if (out.code === "no_change" || out.code === "not_worn") o.reply.line("already_so", { n: o.n, op: o.op, what: named(o.reading, what.id) });
      else if (out.code === "bad_slot") return notOneOf(o, "slot", o.args.slot ?? null, Object.keys(w.ctx.tables.get("gear.slots")?.rows ?? {}).concat("ready"));
      else if (out.code === "no_slot") {
        // Not worn in any slot of its own: it is on them all the same, carried.
        const failed = putThing(o, what.id, { in: who.id }, "");
        if (failed) return failed;
        o.reply.report("not_wearable", { n: o.n, op: o.op, what: named(o.reading, what.id), who: named(o.reading, who.id), code: out.code });
      } else return refusedAs(o, out, "what", "thing");
    } else reportItem(o, out);
    if (away) o.reply.report("not_to_hand", { n: o.n, op: o.op, what: named(o.reading, what.id), who: named(o.reading, who.id), brought: true });
    o.draft.record(o.n, o.op, "engine", o.prov, from);
    return undefined;
  },
};

/** Puts someone into a holder (a vehicle, a cart, a room built as a thing) through the engine's holder path (`relocateInto`): out of what holds them now, no place of their own, inside it, off their square, and as its driver when asked. */
export function putPerson(o: OpContext, who: EntityId, into: EntityId, driver: boolean): Unread | undefined {
  const e = own(o.draft.w.state.entities, who);
  if (e?.relations.some((r) => r.type === "in" && r.to === into) && !driver) {
    o.reply.line("already_so", { n: o.n, op: o.op, what: named(o.reading, who) });
    return undefined;
  }
  const boarded = relocateInto(o.draft.w.ctx, who, into, { driver });
  if ("code" in boarded) return refusedAs(o, boarded, "in", "holder");
  const bad = o.draft.applyAll(boarded.events);
  if (bad) return refusedAs(o, bad, "in", "holder");
  for (const advice of boarded.advice) o.draft.adviseOp(o.n, advice);
  return undefined;
}

const store: OpDef = {
  name: "store",
  lane: "engine",
  needs: ["what"],
  takes: ["what", "in", "away", "driving", "why"],
  example: { op: "store", what: "knife", in: "satchel", source: { from: "prose", message: "m-0016" } },
  run(o) {
    const w = o.draft.w;
    const from = w.events.length;
    const away = o.args.away === true;
    const said: SaidWhere[] = [];
    const into = away ? undefined : o.args.in === undefined || o.args.in === null ? find(o, "in", "point") : whereNamed(o, "in", "point", said);
    if (isUnread(into)) return into;
    if (into !== undefined && !into.ref.startsWith("place:") && !into.ref.startsWith("entity:")) return wrongIn(o, String(o.args.in));
    const isPlace = into?.ref.startsWith("place:") === true;
    const target: Spot | null = into === undefined ? null : isPlace ? { place: into.id } : { in: into.id };
    const what = find(o, "what", "entity");
    if (isUnread(what)) return what;
    const guarded = protectedByBuildFurther(o, what.id);
    if (guarded) return guarded;
    const why = textArg(o.args, "why") ?? "";
    if (away) {
      const to = putAwaySpot(w.ctx, what.id);
      if (to === null) {
        // Where it is kept already, nothing needed changing; with nowhere it is kept, it could not be put away.
        const rest = restOf(w.ctx, what.id).rest;
        const here = spotOf(w.state, what.id);
        const owners = ownersIn(own(w.state.entities, what.id)?.fields ?? {}).map((x) => x.party);
        const there = rest !== null && here !== null && (rest === "owner" ? "in" in here && owners.includes(here.in) : "place" in rest ? "place" in here && here.place === rest.place : "in" in here && here.in === rest.in);
        if (there) o.reply.line("already_so", { n: o.n, op: o.op, what: named(o.reading, what.id) });
        else o.reply.report("kept_nowhere", { n: o.n, op: o.op, what: named(o.reading, what.id) });
      } else {
        const failed = putThing(o, what.id, to, why);
        if (failed) return failed;
      }
    } else if (into !== undefined) {
      const thing = isThing(w.ctx, what.id);
      const failed = isPlace ? (thing ? putThing(o, what.id, { place: into.id }, why) : movePerson(o, what.id, into.id, false)) : thing ? putThing(o, what.id, { in: into.id }, why) : putPerson(o, what.id, into.id, o.args.driving === true);
      if (failed) return failed;
    }
    const kept = keepWhere(o, what.id, { ...noSoft(), said });
    if (kept) return kept;
    o.draft.record(o.n, o.op, "engine", o.prov, from);
    return undefined;
  },
};

/** A fresh id for something made, from its name: never one the state has for someone, something or a place. */
function freshId(o: OpContext, base: string): string {
  const slug = base
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40) || "made";
  const taken = (id: string): boolean => own(o.draft.w.state.entities, id) !== undefined || own(o.draft.w.ctx.world.places, id) !== undefined;
  if (!taken(slug)) return slug;
  for (let i = 2; ; i++) if (!taken(`${slug}_${i}`)) return `${slug}_${i}`;
}

/** Where something is made, as the call says it, and the words of each way of saying where that named nothing there is, with what says so. */
interface SpawnSpot {
  spot: Spot | null;
  /** The thing it is made on, when the call says `on`: it is put on it once made. */
  on?: EntityId;
  said: SaidWhere[];
}

/**
 * Where something is made, as the call says it: `on` a thing (made where that stands, then put on it), `in` someone, something or a
 * place, else `at` a place; null when it says nowhere. Each is read on the draft as it stands, so it may name what an earlier
 * operation of the call made. Words that name nothing there is, nor anything of another kind, are kept, and the next way of saying
 * where is read.
 */
function spawnSpot(o: OpContext): SpawnSpot | Unread {
  const said: SaidWhere[] = [];
  const on = whereNamed(o, "on", "thing", said);
  if (isUnread(on)) return on;
  if (on) {
    const there = placeOfEntity(o.draft.w.state, on.id);
    return { spot: there === null ? null : { place: there }, on: on.id, said };
  }
  const into = whereNamed(o, "in", "point", said);
  if (isUnread(into)) return into;
  if (into?.ref.startsWith("entity:")) return { spot: { in: into.id }, said };
  if (into?.ref.startsWith("place:")) return { spot: { place: into.id }, said };
  if (into) return wrongIn(o, String(o.args.in));
  const at = whereNamed(o, "at", "place", said);
  if (isUnread(at)) return at;
  return { spot: at ? { place: at.id } : null, said };
}

/** The scene's place, as the horizon stands when the operation runs: where its first entry that names a place, someone or something is. */
function scenePlace(o: OpContext): string | null {
  for (const ref of o.draft.storeState.horizon) {
    const place = placeThere(o, ref.startsWith("place:") ? ref.slice("place:".length) : ref.startsWith("entity:") ? placeOfEntity(o.draft.w.state, ref.slice("entity:".length)) : null);
    if (place !== null) return place;
  }
  return null;
}

/**
 * A thing made at a spot, or at none, by today's things model asked for advice: the ones of its name already there, a holder that holds
 * nothing or a rule bent are reports on the operation, and what the catalog's row gives it comes back apart, to be recorded as filled in.
 */
export function makeThing(o: OpContext, op: Extract<ItemOp, { do: "make" }>): EntityId | undefined | Unread {
  const out = applyItemOp(o.draft.w, op, { ...itemOptions(o), advise: true });
  if ("code" in out) {
    if (out.code === "missing_type") return unknownType(o, op.type ?? "");
    return refusedAs(o, out, op.at !== undefined && "in" in op.at ? "in" : "at", op.at !== undefined && "in" in op.at ? "holder" : "place");
  }
  const where = op.at === undefined ? undefined : "place" in op.at ? `at ${named(o.reading, op.at.place)}` : `with ${named(o.reading, op.at.in)}`;
  reportItem(o, out, where);
  return out.made;
}

/** A type no catalog has, answered as not there with the nearest types, by their names and ids. */
function unknownType(o: OpContext, said: string): Unread {
  const types = thingTypes(o.draft.w.ctx);
  const names = new Map(types.map((t) => [t.id, t.name]));
  const near = nearestOf(said, [...names.keys()], o.call.settings).slice(0, o.call.settings.nearMatches);
  return { line: "unknown", fields: { n: o.n, op: o.op, ...unknownFields(o.call.lines, "type", "type", said, near.map((id) => `${names.get(id) ?? id} [${id}]`), [], types.length === 0) }, want: "entity", data: { near: near.map((id) => ({ id, name: names.get(id) ?? id })) } };
}

const spawn: OpDef = {
  name: "spawn",
  lane: "engine",
  needs: ["name"],
  takes: ["name", "kind", "at", "in", "on", "beside", "tier", "fields", "bestiary", "type", "class", "qty", "owner", "description", "why", "near"],
  example: { op: "spawn", name: "Gate guard", bestiary: "town_guard", at: "market_square", source: { from: "default" }, standing: "assumed" },
  run(o) {
    const name = textArg(o.args, "name");
    if (name === undefined) return { line: "needs", fields: { n: o.n, op: o.op, fields: ["name"] } };
    // How many to make is a whole number of at least 1, never taken as 1 for what is not.
    const many = o.args.qty;
    if (many !== undefined && many !== null && !(typeof many === "number" && Number.isInteger(many) && many >= 1)) return notAs(o, "qty", many, "qty");
    const said = textArg(o.args, "kind");
    // (S17Story, places) One operation makes a place, `place`: a kind of place named to spawn is answered with what spawn makes.
    if (said !== undefined && PLACE_MAKE_KINDS.includes(said) && !(own(o.reading.doc.kinds, said) ?? o.reading.registry.kinds.get(said))) return { line: "spawn_not_place", fields: { n: o.n, op: o.op, kind: said, choices: textOf(kindChoices(o)) } };
    const w = o.draft.w;
    const where = spawnSpot(o);
    if (isUnread(where)) return where;
    const owner = findOptional(o, "owner", "entity");
    if (isUnread(owner)) return owner;
    // Said to be somewhere in words that name nothing there is: made where its owner is, else at the scene's place; with no place either, made at none.
    let spot = where.spot;
    const [first] = where.said;
    // Where code puts it, no call said: the spawn is recorded as assumed, the call's own words kept as its position.
    const chosen = spot === null && first !== undefined;
    if (chosen) {
      const place = placeThere(o, owner ? placeOfEntity(w.state, owner.id) : null) ?? scenePlace(o);
      spot = place === null ? null : { place };
    }
    const asked = textArg(o.args, "bestiary");
    const row = asked === undefined ? undefined : bestiaryRow(o.reading.doc, asked);
    if (asked !== undefined && row === undefined) return { line: "unknown", fields: { n: o.n, op: o.op, ...unknownFields(o.call.lines, "bestiary", "bestiary", asked, bestiaryOf(o.reading.doc).map((r) => `${r.name} [${r.id}]`)) } };
    const kind = said ?? row?.kind ?? "item";
    if (!(own(o.reading.doc.kinds, kind) ?? o.reading.registry.kinds.get(kind))) return notOneOf(o, "kind", kind, kindChoices(o));
    const fields = o.args.fields;
    if (fields !== undefined && (typeof fields !== "object" || fields === null || Array.isArray(fields))) return notAs(o, "fields", fields, "fields");
    const from = w.events.length;
    const why = textArg(o.args, "why") ?? "";
    let made: string | undefined;
    const isMadeThing = kindIs(o.reading.registry, o.reading.doc, kind, "item") && row === undefined;
    if (isMadeThing) {
      const qty = typeof o.args.qty === "number" ? o.args.qty : undefined;
      const type = textArg(o.args, "type");
      const vclass = textArg(o.args, "class");
      const description = textArg(o.args, "description");
      const thing = makeThing(o, { do: "make", name, why, ...(spot !== null ? { at: spot } : {}), ...(type !== undefined ? { type } : {}), ...(vclass !== undefined ? { class: vclass } : {}), ...(owner ? { owner: owner.id } : {}), ...(qty !== undefined ? { qty } : {}), ...(description !== undefined ? { description } : {}) });
      if (isUnread(thing)) return thing;
      made = thing;
      if (thing !== undefined) {
        // Said to be on a thing, it is made where that stands and put on it.
        const onto = where.on === undefined ? undefined : putThing(o, thing, { on: where.on }, why);
        if (onto) return onto;
        const set = (fields as JsonObject | undefined) ?? {};
        const bad = Object.keys(set).length === 0 ? null : o.draft.applyAll(Object.entries(set).map(([field, value]): LedgerEvent => ({ type: "set", entity: thing, field, value })));
        if (bad) return refusedAs(o, bad, "fields", "thing");
      }
    } else {
      // A person, a group or anything else that is not a thing: check for duplicate names across live entities first (task 4.66 (a)), then spawn via core `spawn` effect.
      const folded = name.trim().toLowerCase().replace(/\s+/g, " ");
      const twins = Object.entries(w.state.entities)
        .filter(([eid, e]) => {
          if (isGone(w.state, eid) || !visibleEntity(o.reading, eid)) return false;
          if (e.name.trim().toLowerCase().replace(/\s+/g, " ") === folded) return true;
          const aliases = Array.isArray(e.fields.aliases) ? e.fields.aliases.filter((a): a is string => typeof a === "string") : [];
          return aliases.some((a) => a.trim().toLowerCase().replace(/\s+/g, " ") === folded);
        })
        .map(([eid, e]) => ({ id: eid, name: e.name, place: placeOfEntity(w.state, eid) }));
      const id = freshId(o, name);
      made = id;
      const holder = spot !== null && "in" in spot ? spot.in : null;
      const at = spot === null ? null : "place" in spot ? spot.place : placeOfEntity(w.state, spot.in);
      const args: Record<string, JsonValue> = { id, kind, name, fields: { ...((fields as JsonObject | undefined) ?? {}) }, ...(holder !== null ? { relations: [{ type: "in", to: holder }] } : {}) };
      const tier = textArg(o.args, "tier") ?? row?.tier;
      if (tier !== undefined) args.tier = tier;
      if (at !== null && holder === null) args.place = at;
      const description = textArg(o.args, "description") ?? row?.description;
      if (description !== undefined) (args.fields as JsonObject).description = description;
      const out = applyEffects(o.reading.registry, w, [{ type: "spawn", args }], { bindings: {}, rng: createRng(o.draft.seed(o.n)), literal: true, asGiven: true });
      const failed = out.rejected[0];
      if (failed) return refusedAs(o, failed.rejection, "kind", "entity");
      if (out.filled !== undefined) o.draft.markFilled(out.filled);
      // A bestiary row's sheet values are the world's own table's, not the call's: each is a change of its own, filled in from the table.
      const drawn = Object.entries(row?.fields ?? {}).filter(([k]) => !Object.hasOwn((fields as JsonObject | undefined) ?? {}, k)).map(([field, value]): LedgerEvent => ({ type: "set", entity: id, field, value }));
      if (drawn.length > 0) {
        const bad = o.draft.fillWith(drawn);
        if (bad) return refusedAs(o, bad, "bestiary", "entity");
      }
      if (twins.length > 0) {
        const firstTwin = twins[0]!;
        const where = firstTwin.place !== null ? `at ${named(o.reading, firstTwin.place)}` : undefined;
        o.draft.adviseOp(o.n, {
          code: "same_name",
          values: {
            name,
            same: twins.map((t) => `${t.name} [${t.id}]`).join(", "),
            ...(where !== undefined ? { where } : {}),
            merge: JSON.stringify({ tool: "gm_set_entity", entity: firstTwin.id, despawn: id }),
            remove: JSON.stringify({ tool: "gm_despawn", entity: id }),
          },
        });
      }
      for (const advice of out.advice ?? []) o.draft.adviseOp(o.n, advice);
    }
    // Words that name nothing are kept as its position's words, never as a field; and said as what they are.
    if (made !== undefined) {
      const soft: Soft = { ...noSoft(), said: [...where.said] };
      const spotPlace = spot === null ? null : "place" in spot ? spot.place : placeOfEntity(w.state, spot.in);
      const mapped = placeOnMap(o, made, spotPlace, o.args, soft);
      if (mapped) return mapped;
      const kept = keepWhere(o, made, soft);
      if (kept) return kept;
    }
    const saidWords = textOf(where.said.map((s) => s.words));
    // A thing is made nowhere when nothing recorded says where; a person with no place yet is the horizon's to place, and needs no word.
    if (spot === null) {
      if (isMadeThing) o.draft.adviseOp(o.n, { code: "made_nowhere", values: { what: name, said: saidWords } });
    } else if (first !== undefined) o.draft.adviseOp(o.n, { code: "made_where_said", values: { what: name, where: spotName(o, spot), said: saidWords, assumed: chosen } });
    o.draft.record(o.n, o.op, "engine", chosen ? { ...o.prov, standing: "assumed" } : o.prov, from, made !== undefined ? { made } : {});
    // (4.69 (b)) Mark whatever of the engine's standard was not given as promised.
    if (made !== undefined && o.call.deps.env.areas?.of(PLACE_OPS.promise) !== undefined) {
      const ref = `entity:${made}`;
      const desc = textArg(o.args, "description") ?? row?.description;
      const settled = [
        `${name} (${kind})`,
        ...(spot !== null ? [`at ${spotName(o, spot)}`] : []),
        ...(owner !== undefined ? [`owned by ${owner.name}`] : []),
        ...(desc !== undefined ? [desc] : []),
      ];
      const owed = evaluateStandard({ ...o.reading.state, world: w.state }, w.ctx, ref, {
        ...(o.call.deps.mapSettings !== undefined ? { config: o.call.deps.mapSettings } : {}),
        settled,
      });
      if (owed.length > 0) {
        const val: PromiseValue = { ref, id: made, name, what: kind, settled, owed, at: w.state.clock, merge: true };
        o.draft.recordStoreOp(o.n, o.op, "engine", chosen ? { ...o.prov, standing: "assumed" } : o.prov, { op: PLACE_OPS.promise, value: val as unknown as JsonValue });
        o.draft.setPromiseMark(ref, {
          ref,
          id: made,
          name,
          what: kind,
          settled,
          owed,
          turn: o.draft.base.turn?.id ?? "",
          n: o.draft.base.turn !== null ? o.draft.base.turn.depth + 1 : 0,
          by: o.call.agent.definition,
          at: w.state.clock,
        });
      }
    }
    return undefined;
  },
};


/** Every kind spawn makes, the world's own first, then the packs', then a place's; each with its label where the label says more than its name (region: Weather region). */
function kindChoices(o: OpContext): string[] {
  const { doc, registry } = o.reading;
  const kinds = [...new Set([...Object.keys(doc.kinds), ...registry.kinds.keys()])].map((k) => {
    const label = (own(doc.kinds, k) ?? registry.kinds.get(k))?.label;
    return label !== undefined && label.toLowerCase() !== k.replace(/_/g, " ").toLowerCase() ? `${k} (${label})` : k;
  });
  return kinds;
}

export function isItemReviewer({ agent }: OpContext["call"]): boolean {
  return agent.job === undefined && agent.parent === undefined && agent.plays === undefined && agent.key === agent.definition && (agent.definition === "author" || agent.definition === "keeper");
}

export function visibleEntity({ ctx }: Reading, id: string): boolean {
  return canSeeEntity(ctx.registry, ctx.world, ctx.state, ctx.world.pov, id);
}

/** A review cannot be moved to a sibling reply or a session other than the one being served. */
export async function reviewHead(call: OpContext["call"], turn: Reading["turn"]): Promise<string | null | undefined> {
  const { scope, deps } = call;
  const served = await deps.reads?.scope?.();
  if (scope.user !== deps.store.id || !turn || scope.turn !== turn.id || scope.chat !== turn.chat || turn.joined || turn.status === "dropped") return;
  if (served && (served.user !== scope.user || served.chat !== scope.chat || served.session !== scope.session || served.turn !== scope.turn)) return;
  const chat = await deps.store.chat(scope.chat);
  if (!chat || chat.deleted !== null) return;
  const head = chat.head;
  // An open swipe can intentionally start before the head. A new turn cannot follow an abandoned parent.
  if (turn.status === "open") {
    if (turn.kind === "new" && (turn.parent === null ? null : (await deps.store.turn(turn.parent))?.node) !== head) return;
  } else if (turn.node !== head) return;
  return head;
}

/** Bind a review to the selected state and the records the item writer would redirect. */
export function reviewItemPairs(call: OpContext["call"], reading: Reading, head: string | null | undefined) {
  const { ctx } = reading;
  const incoming = new Map<string, Set<string>>();
  for (const [id, e] of Object.entries(ctx.state.entities)) {
    for (const r of e.relations) {
      if (r.type !== "uses" && r.type !== "in") continue;
      const ids = incoming.get(r.to) ?? new Set<string>();
      ids.add(id);
      incoming.set(r.to, ids);
    }
  }
  return (keep: string, drop: string): { code: string } | { expected: string } => {
    if (head === undefined) return { code: "stale" };
    for (const id of [keep, drop]) {
      if (!isThing(ctx, id) || isGone(ctx.state, id) || !visibleEntity(reading, id)) return { code: "missing_entity" };
    }
    if (keep === drop) return { code: "self" };
    if (holdersOf(ctx.state, keep).includes(drop) || holdersOf(ctx.state, drop).includes(keep)) return { code: "cycle" };
    const refs = [...(incoming.get(drop) ?? [])].sort();
    for (const id of refs) {
      if (!visibleEntity(reading, id)) return { code: "missing_entity" };
      const grants = own(ctx.state.entities, id)!.relations.filter((r) => r.type === "uses");
      if (grants.some((r) => r.to === drop) && grants.some((r) => r.to === keep)) return { code: "conflict" };
    }
    const ids = [keep, drop, ...refs];
    return { expected: hashJson([call.scope.chat, reading.turn?.node ?? null, head, reading.reality, ctx.state.revision, ids.map((id) => [id, own(ctx.state.entities, id)])]) };
  };
}

const merge: OpDef = {
  name: "merge",
  lane: "engine",
  needs: ["keep", "drop"],
  takes: ["keep", "drop", "expected"],
  get example() {
    return { op: this.name, ...WRITE_OPS_BY_NAME.get("item_merge")?.example };
  },
  run(o) {
    const refuse = (code: string): Unread => ({ line: "not_applicable", fields: { n: o.n, op: o.op, code }, data: { code } });
    o.call.signal.throwIfAborted();
    const writer = WRITE_OPS_BY_NAME.get("item_merge");
    if (!writer || !isItemReviewer(o.call)) return refuse("not_held");
    const protectedOp = protectedByBuildFurther(o);
    if (protectedOp) return protectedOp;
    const { keep, drop, expected } = o.args;
    if (typeof keep !== "string" || typeof drop !== "string") return refuse("missing_entity");
    // The lane probe predates the answer. A positive confirmation only covers the caller's original fingerprint.
    const gate = o.call.permissions?.engine;
    const confirmed = o.call.trial !== true && gate?.setting === "confirm" && gate.answer?.go === true;
    if (confirmed && typeof expected !== "string") return refuse("stale");
    const review = reviewItemPairs(o.call, o.reading, o.reading.reviewHeadValue)(keep, drop);
    if ("code" in review) return refuse(confirmed ? "stale" : review.code);
    if (expected !== undefined && expected !== review.expected) return refuse("stale");
    o.after(() => ({ keep, drop, expected: review.expected }));
    return writer.run(o);
  },
};

/** The operations on people and things, by name. */
export const THING_OPS: readonly OpDef[] = [move, place, give, wear, store, spawn, merge];
