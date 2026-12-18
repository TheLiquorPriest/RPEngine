// Three of the four fixed tools (plan §6.8): `world_query` reads the tree at any point and depth, by
// the store's tree view, and can be asked what falls due in a coming span for that part of the
// tree; `world_search` finds things by words; `roll` makes dice and checks by the world's ruleset,
// once, and records the roll with what it was for. Their answers are the store's data and lines of
// the answers' file.

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { readList } from "rp-harness/helpers";
import { readLimits, ReadRefused } from "../app/workers/reads";
import { hashParts } from "../shared/hash";
import { isRecord } from "../shared/json";
import type { CheckDef } from "../shared/world";
import { checkOf, readyCheck, rollCheck } from "../engine/checks";
import { DiceError, parseDice, rollDice } from "../engine/dice";
import { ENGINE_EVENTS } from "../engine/engine-pack";
import { offeredActions } from "../engine/offered";
import { createRng } from "../engine/rng";
import { formatMoney } from "../shared/world";
import { own, rowOf, strOf } from "../engine/pack-kit";
import { kindIs, placeOfEntity } from "../engine/scope";
import { contentsOf } from "../engine/things";
import { accountsOf, balance, classOf, holdersOf, statusOf } from "../packs/economy/core/model";
import { driverOf } from "../packs/vehicles/core";
import { isOn, rulesOf } from "../packs/d20/core/model";
import { rollOfName } from "../packs/d20/core/procedures";
import { WORLD_STATE_DEFAULTS } from "../store/world-state";
import { worldSpot, type SpotTarget } from "../store/spot";
import type { ViewLine } from "../store/words";
import { rulesetData } from "./bestiary";
import { type Call, type EngineDeps, oneOf, QUESTION, Reply, SEARCH_KINDS, type SearchKind, type StateHit, TEXT, type ToolSpec, WHOLE, YES_NO } from "./kit";
import { baseOf, deliverCallFor, isPlaceFactPart, livePromiseOf, PLACE_FACT_PARTS, PLACES_DEFAULTS, placeAtState, placeSliceOf, preloadPlaceFacts, sourcesNow, sourcesOf, withPlaceLines } from "../places";
import { queryQuestsResult, searchedQuests } from "../quests/query";
import { clockText, listDue, timeFrom } from "./ops-time";
import { missed, missedData, severalText, unknownFields } from "./ops";
import { projectedSearch } from "./search";
import { type Found, isFound, nearestOf, Reading, type ReadingCall, saysUnreadable, type Unreadable } from "./reading";
import { textOf } from "./texts";
import { commit, Draft } from "./writing";

/** Runs a pure store read through `deps.offThread` when available so long historical folds never run on RPE's main thread. */
function runOffThread<T>(deps: Pick<EngineDeps, "offThread">, read: () => T): Promise<T> {
  return deps.offThread !== undefined ? deps.offThread(read) : Promise.resolve(read());
}

async function placeLinesPreloaded(call: Call, reading: Reading, places: readonly string[], extra: { part?: (typeof PLACE_FACT_PARTS)[number]; sources?: Awaited<ReturnType<typeof sourcesNow>> } = {}) {
  const at = placeAtState(call.deps.store, call.deps.env, call.scope.chat, reading.turn?.id ?? null, reading.state, reading.ctx, new Map<string, string | null>());
  for (const place of places) {
    call.signal.throwIfAborted();
    await preloadPlaceFacts(at, place);
  }
  const settings = { ...PLACES_DEFAULTS, ...(call.deps.places ?? {}) };
  return (place: string, lines: readonly ViewLine[]): ViewLine[] =>
    withPlaceLines(lines, { at, place, settings, ...(call.deps.mapSettings !== undefined ? { config: call.deps.mapSettings } : {}), ...extra });
}

/** A reading for the call, or the reply that says why there is none. */
export async function readingOr(call: Call, reply: Reply): Promise<Reading | null> {
  const r = await Reading.of(call);
  if (r instanceof Reading) return r;
  saysUnreadable(reply, r);
  return null;
}

const jobOf = (call: ReadingCall) => call.agent.job;

/** Like `readingOr`, ensuring projections are ready before reading. */
export async function readingOrOffThread(call: Call, reply: Reply): Promise<Reading | null> {
  if (call.scope.turn === undefined &&
      call.deps.store.id === call.scope.user && !jobOf(call) && !call.trial) {
    await call.deps.store.projections.ensureReady(call.scope.chat);
  }
  const r = await Reading.of(call);
  if (r instanceof Reading) return r;
  saysUnreadable(reply, r);
  return null;
}

/** The reply that says why a write could not be recorded where it was made: its turn's changes dropped, its job ended, or its turn joined to another. */
export function unreadable(call: Call, why: Unreadable): Reply {
  return saysUnreadable(call.reply(), why);
}

/** A name a fixed tool's argument gives, found; or null, the reply having said it is not there or fits several. */
export function foundOr(reading: Reading, reply: Reply, field: string, said: JsonValue | undefined, want: Parameters<Reading["find"]>[1]): Found | null {
  if (typeof said !== "string" || said.trim() === "") {
    reply.line("needs_field", { field }).fail();
    return null;
  }
  const r = reading.find(said, want);
  if (isFound(r)) return r;
  if (r.several.length > 0) reply.line("several", { field, name: r.name, several: severalText(r.several) });
  else reply.line("unknown", missed(reading.lines, field, r, want)).refusedWith({ field, ...missedData(r) });
  reply.fail();
  return null;
}

/** The tree's own name for the world's ruleset part, which `world_query` also reads. */
export const RULESET_POINT = "ruleset";

/** How `world_query` gives a point where no depth is said (plan 3.2 §7.1): by its gist, the point with one line on what is beneath it, or whole, everything beneath it. */
const WORLD_HOWS = ["gist", "whole"] as const;

/** Detail tiers for querying a vehicle (`world_query` `tier`, 4.74). */
const VEHICLE_TIERS = ["details", "full"] as const;

/** Maximum byte ceiling for whole-world root `world_query { at: "world", depth: "full" }` so readers fit in one inline pass. */
const WORLD_ROOT_FULL_MAX_BYTES = 96 * 1024;
/** Target tree-text budget when compacting whole-world root `world_query`, leaving headroom for truncation metadata. */
const WORLD_ROOT_FULL_TREE_BUDGET = 92 * 1024;
/** Character cap for individual value/fact bullet lines when compacting an oversized whole-world root dump. */
const WORLD_ROOT_VALUE_MAX_CHARS = 200;
const WORLD_ROOT_BOUNDED_NOTE =
  'Whole-world root world_query with depth "full" exceeded 96 KB and was compacted to preserve the world hierarchy and IDs. Query a specific place or entity id with depth "full" for its complete detail.';

function capWorldBulletLine(line: string): string {
  const trimmed = line.trimStart();
  if (!trimmed.startsWith("· ") || line.length <= WORLD_ROOT_VALUE_MAX_CHARS) return line;
  return `${line.slice(0, WORLD_ROOT_VALUE_MAX_CHARS).trimEnd()}… [${trimmed.length} chars]`;
}

function isNestedBulletLine(line: string): boolean {
  const indent = line.length - line.trimStart().length;
  return indent >= 4 && line.slice(indent).startsWith("· ");
}

/**
 * Compacts an oversized (> 96 KB) whole-world root `world_query { at: "world", depth: "full" }` tree under
 * `WORLD_ROOT_FULL_TREE_BUDGET` while preserving the world hierarchy, place/entity IDs, and reflection lines.
 */
async function compactWorldRootFull(
  printed: string,
  originalBytes: number,
  renderAt: (d: number) => Promise<string | null>,
): Promise<{ text: string; originalBytes: number; shownBytes: number; omittedLines: number }> {
  const lines = printed.split("\n");
  // Pass 1: Cap verbose value/fact bullet lines while keeping every node and bullet line.
  const pass1 = lines.map(capWorldBulletLine).join("\n");
  const pass1Bytes = Buffer.byteLength(pass1, "utf8");
  if (pass1Bytes <= WORLD_ROOT_FULL_TREE_BUDGET) {
    return { text: pass1, originalBytes, shownBytes: pass1Bytes, omittedLines: 0 };
  }

  // Pass 2: Drop per-place / per-entity bulk bullet detail lines while keeping every place, group, and entity header line.
  const keptPass2: string[] = [];
  let omittedPass2 = 0;
  for (const line of lines) {
    if (isNestedBulletLine(line)) {
      omittedPass2++;
    } else {
      keptPass2.push(capWorldBulletLine(line));
    }
  }
  const pass2 = keptPass2.join("\n");
  const pass2Bytes = Buffer.byteLength(pass2, "utf8");
  if (pass2Bytes <= WORLD_ROOT_FULL_TREE_BUDGET) {
    return { text: pass2, originalBytes, shownBytes: pass2Bytes, omittedLines: omittedPass2 };
  }

  // Pass 3: Step down tree depth (3 -> 2 -> 1) so the deepest intact world hierarchy fits inside the budget.
  let smallestLines = keptPass2;
  for (const d of [3, 2, 1]) {
    const shallow = await renderAt(d);
    if (shallow === null) continue;
    const sLines = shallow.split("\n");
    const capped = sLines.map(capWorldBulletLine).join("\n");
    const cappedBytes = Buffer.byteLength(capped, "utf8");
    if (cappedBytes <= WORLD_ROOT_FULL_TREE_BUDGET) {
      return { text: capped, originalBytes, shownBytes: cappedBytes, omittedLines: Math.max(0, lines.length - sLines.length) };
    }
    const stripped = sLines.filter((l) => !isNestedBulletLine(l)).map(capWorldBulletLine);
    const strippedText = stripped.join("\n");
    const strippedBytes = Buffer.byteLength(strippedText, "utf8");
    if (strippedBytes <= WORLD_ROOT_FULL_TREE_BUDGET) {
      return { text: strippedText, originalBytes, shownBytes: strippedBytes, omittedLines: Math.max(0, lines.length - stripped.length) };
    }
    smallestLines = stripped;
  }

  // Pass 4: Hard byte ceiling at a clean line boundary.
  const hardLimit = WORLD_ROOT_FULL_TREE_BUDGET - 160;
  const out: string[] = [];
  let used = 0;
  for (const line of smallestLines) {
    const add = Buffer.byteLength(line, "utf8") + (out.length > 0 ? 1 : 0);
    if (used + add > hardLimit) break;
    out.push(line);
    used += add;
  }
  const omittedLines = Math.max(1, lines.length - out.length);
  out.push(`… (${omittedLines} lines omitted; query a specific place or entity id with depth "full" for complete detail)`);
  const text = out.join("\n");
  return { text, originalBytes, shownBytes: Buffer.byteLength(text, "utf8"), omittedLines };
}

/** Formats a vehicle's summary or details tier cleanly for `world_query` (4.74). */
function queryVehicle(reading: Reading, reply: Reply, at: Found, tier: "summary" | "details" | "full", fullPrinted: string | null): void {
  const ctx = reading.ctx;
  const e = own(ctx.state.entities, at.id);
  if (!e) return;
  const f = e.fields;
  const clsId = strOf(f.class);
  const cls = clsId !== "" ? rowOf(ctx, "vehicles.classes", clsId) : undefined;
  const clsName = strOf(cls?.name) || clsId || e.kind;
  const place = placeOfEntity(ctx.state, at.id);
  const placeName = place ? (own(ctx.world.places, place)?.name ?? place) : null;
  const ownerId = strOf(f.owner);
  const ownerName = ownerId !== "" ? reading.nameOf(ownerId) : null;
  const driverId = driverOf(ctx, at.id);
  const driverName = driverId !== null ? reading.nameOf(driverId) : null;
  const status = strOf(f.status) || "runs fine";
  const runs = status.toLowerCase() !== "broken" && status.toLowerCase() !== "disabled";
  const fuelPct = typeof f.fuel_pct === "number" ? Math.round(f.fuel_pct) : undefined;
  const color = strOf(f.color) || strOf(f.colour) || undefined;
  const tires = f.tires !== undefined && f.tires !== null && f.tires !== "" ? f.tires : undefined;
  const fluids = f.fluids !== undefined && f.fluids !== null && f.fluids !== "" ? f.fluids : undefined;
  const service = Array.isArray(f.service) ? f.service : undefined;
  const cargo = contentsOf(ctx.state, at.id).map((cid) => reading.nameOf(cid));

  const lines: string[] = [
    `${e.name} [${at.id}] (${clsName})`,
    ...(placeName ? [`  where: ${placeName}`] : []),
    ...(ownerName ? [`  owner: ${ownerName}`] : []),
    ...(driverName ? [`  driver: ${driverName}`] : []),
    `  status: ${status} (${runs ? "runs" : "does not run"})${fuelPct !== undefined ? `, fuel ${fuelPct}%` : ""}`,
  ];

  const data: JsonObject = {
    id: at.id,
    ref: at.ref,
    name: e.name,
    kind: e.kind,
    class: clsName,
    tier,
    ...(place ? { place, placeName } : {}),
    ...(ownerId !== "" ? { owner: ownerId, ownerName } : {}),
    ...(driverId !== null ? { driver: driverId, driverName } : {}),
    status,
    runs,
    ...(fuelPct !== undefined ? { fuel_pct: fuelPct } : {}),
  };

  if (tier === "details" || tier === "full") {
    const make = strOf(f.make) || undefined;
    const model = strOf(f.model) || undefined;
    const year = typeof f.year === "number" ? f.year : undefined;
    const plate = strOf(f.plate) || undefined;
    const odometer = typeof f.odometer_mi === "number" ? f.odometer_mi : undefined;
    const engineHours = typeof f.engine_hours === "number" ? f.engine_hours : undefined;
    const condition = typeof f.condition === "number" ? f.condition : undefined;
    const home = strOf(f.home) || undefined;
    const homeName = home ? (own(ctx.world.places, home)?.name ?? home) : undefined;
    if (year || make || model) lines.push(`  model: ${[year, make, model].filter(Boolean).join(" ")}`);
    if (color) lines.push(`  color: ${color}`);
    if (plate) lines.push(`  plate: ${plate}`);
    if (odometer !== undefined) lines.push(`  odometer: ${odometer} mi`);
    if (engineHours !== undefined) lines.push(`  engine hours: ${engineHours} h`);
    if (condition !== undefined) lines.push(`  condition: ${condition}%`);
    if (homeName) lines.push(`  home: ${homeName}`);
    if (tires !== undefined) lines.push(`  tires: ${typeof tires === "string" ? tires : JSON.stringify(tires)}`);
    if (fluids !== undefined) lines.push(`  fluids: ${typeof fluids === "string" ? fluids : JSON.stringify(fluids)}`);
    if (cargo.length > 0) lines.push(`  cargo: ${cargo.join(", ")}`);
    Object.assign(data, {
      ...(year !== undefined ? { year } : {}),
      ...(make !== undefined ? { make } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(color !== undefined ? { color } : {}),
      ...(plate !== undefined ? { plate } : {}),
      ...(odometer !== undefined ? { odometer_mi: odometer } : {}),
      ...(engineHours !== undefined ? { engine_hours: engineHours } : {}),
      ...(condition !== undefined ? { condition } : {}),
      ...(home !== undefined ? { home, homeName } : {}),
      ...(tires !== undefined ? { tires } : {}),
      ...(fluids !== undefined ? { fluids } : {}),
      ...(cargo.length > 0 ? { cargo } : {}),
    });
  }

  if (tier === "full") {
    if (f.specs !== undefined) {
      lines.push(`  specs: ${JSON.stringify(f.specs)}`);
      data.specs = f.specs;
    }
    if (service !== undefined) {
      lines.push(`  service history: ${service.map((s) => (typeof s === "string" ? s : JSON.stringify(s))).join("; ")}`);
      data.service = service;
    }
    reply.tree(fullPrinted ?? lines.join("\n"));
    reply.data({ vehicle: data });
    return;
  }

  reply.tree(lines.join("\n"));
  reply.line("vehicle_tier_more", tier === "summary" ? { details: true, full: true, ref: at.id } : { full: true, ref: at.id });
  reply.data({ vehicle: data });
}

/** Validate every selector before any ledger lookup. Never silently drop a malformed target. */
export function spotsOf(args: JsonObject, most: number): string[] | null {
  const spot = args.spot;
  if (spot === undefined || spot === null || spot === "") return [];
  if (args.at !== undefined && args.at !== null && args.at !== "") return null;
  const parsed = readList(spot);
  if (parsed === undefined && typeof spot === "string" && spot.trimStart().startsWith("[")) return null;
  const list = parsed ?? (typeof spot === "string" ? spot.split(",", most + 1) : []);
  if (list.length > most) throw new ReadRefused("oversized");
  const keys: string[] = [];
  for (const key of list) {
    if (typeof key !== "string" || !key.trim()) return null;
    keys.push(key.trim());
  }
  return keys.length ? keys : null;
}

export const WORLD_QUERY: ToolSpec = {
  name: "world_query",
  family: "state",
  tier: "read",
  replay: "safe",
  properties: { at: TEXT, spot: { anyOf: [TEXT, { type: "array", items: TEXT }] }, depth: { anyOf: [{ type: "integer", minimum: 0 }, oneOf(["full"])] }, due: TEXT, map: YES_NO, part: oneOf(PLACE_FACT_PARTS), how: oneOf(WORLD_HOWS), tier: oneOf(VEHICLE_TIERS), trial: TEXT, ...QUESTION },
  required: [],
  example: { at: "thornbury", depth: 2, due: "six hours" },
  async run(args, call) {
    call.signal.throwIfAborted();
    const reply = call.reply();
    const rawSpots = spotsOf(args, call.deps.readLimits?.perCall ?? readLimits().perCall);
    if (rawSpots === null) return reply.line("needs_one_field", { fields: ["at", "spot"] }).fail();
    const trial = typeof args.trial === "string" && args.trial.trim() !== "" ? args.trial.trim() : undefined;
    const reading = await readingOrOffThread(trial !== undefined ? { ...call, trial } : call, reply);
    if (reading === null) return reply;
    // (4.68 (a)) `spot`: render the spot view for one or more beats, tables, places, or vehicles.
    if (rawSpots.length) {
      let dueMinutes: number | undefined;
      if (typeof args.due === "string" && args.due.trim() !== "") {
        const to = timeFrom(reading, reading.state.world, args.due);
        if (to === null) return reply.line("unreadable", { field: "due", value: JSON.stringify(args.due), wants: reading.lines.line("wants_time") ?? "" }).fail();
        dueMinutes = Math.max(0, to - reading.state.world.clock);
      }
      const turnId = reading.turn?.id ?? null;
      const targets: SpotTarget[] = [];
      for (const key of rawSpots) {
        call.signal.throwIfAborted();
        let ref = turnId !== null && call.deps.spotOf !== undefined ? await call.deps.spotOf(call.scope.user, turnId, key) : null;
        if (ref === null) {
          const found = reading.find(key, "point");
          if (isFound(found)) {
            if (found.ref.startsWith("place:")) ref = found.ref;
            else if (found.ref.startsWith("entity:")) {
              const e = own(reading.state.world.entities, found.id);
              if (e !== undefined && kindIs(reading.registry, reading.ctx.world, e.kind, "vehicle")) ref = found.ref;
            }
          }
        }
        targets.push({ ref, for: key });
      }
      call.signal.throwIfAborted();
      const renderPlace = await placeLinesPreloaded(call, reading, targets.flatMap((t) => (t.ref?.startsWith("place:") ? [t.ref.slice("place:".length)] : [])));
      const placeLines = (ref: string, lines: readonly ViewLine[]): ViewLine[] => renderPlace(ref.slice("place:".length), lines);
      const block = await runOffThread(call.deps, () =>
        worldSpot(reading.view(), {
          targets,
          layout: call.tree,
          map: call.deps.map,
          due: call.deps.due,
          ...(dueMinutes !== undefined ? { dueMinutes } : {}),
          settings: { ...WORLD_STATE_DEFAULTS, ...(call.deps.worldState ?? {}), ...(call.deps.dueAhead !== undefined ? { dueAhead: call.deps.dueAhead } : {}) },
          charsPerToken: call.deps.readLimits?.charsPerToken ?? 4,
          placeLines,
        }),
      );
      reply.tree(block.text);
      return reply.data({ spots: block.spots, ...(block.unstaged.length > 0 ? { unstaged: block.unstaged } : {}) });
    }
    if (args.at === undefined || args.at === null || args.at === "") {
      return reply.line("needs_one_field", { fields: ["at", "spot"] }).fail();
    }
    // Every action the world plays, the packs' (the tabletop rules' only while they are on in this chat) and its own, by id: what `act` carries out and `checks_odds` reads.
    if (args.at === RULESET_POINT) return reply.data({ ruleset: rulesetData(reading.doc, [...offeredActions(reading.registry, reading.ctx).keys()].sort()) });
    // (4.74) `accounts:<party>` opens a party's accounts when requested via `person_accounts`.
    if (typeof args.at === "string" && args.at.startsWith("accounts:")) {
      const target = args.at.slice("accounts:".length).trim();
      const party = foundOr(reading, reply, "at", target, "party");
      if (party === null) return reply;
      const accIds = accountsOf(reading.ctx, party.id, "sees");
      const accounts = accIds.map((id) => {
        const cls = classOf(reading.ctx, id);
        const bal = balance(reading.state.world, id);
        return {
          id,
          ref: `entity:${id}`,
          name: reading.nameOf(id),
          class: cls ?? "account",
          status: statusOf(reading.state.world, id),
          cents: bal,
          balance: formatMoney(bal, reading.doc.currency),
          holders: holdersOf(reading.state.world, id).map((h) => ({ id: h, name: reading.nameOf(h) })),
        };
      });
      const lines = accounts.length === 0
        ? [`${party.name} [${party.id}] holds no accounts.`]
        : [`${party.name} [${party.id}] — accounts (${accounts.length}):`, ...accounts.map((a) => `  - ${a.name} [${a.id}] (${a.class}, ${a.status}): ${a.balance}`)];
      reply.tree(lines.join("\n"));
      return reply.data({ party: party.id, name: party.name, count: accounts.length, accounts });
    }
    // (S17Story, quests) The quests' level, or a quest by name, id or ref: its record whole.
    const questMissed = new Map<string, Set<number>>();
    const quest = await queryQuestsResult(call, reading, args.at, questMissed);
    if (quest.kind === "unknown") return reply.line("unknown", { name: quest.name, sought: "a quest", near: textOf(quest.near) }).fail();
    if (quest.kind === "data") return reply.data(quest.data);
    const at = foundOr(reading, reply, "at", args.at, "point");
    if (at === null) return reply;
    const saidDepth = args.depth === "full" ? "full" : typeof args.depth === "number" ? args.depth : undefined;
    // A depth said holds; with none, `how` names one end of it, and with neither the setting's depth is shown.
    const depth = saidDepth ?? (args.how === "gist" ? 0 : args.how === "whole" ? "full" : call.settings.queryDepth);
    // (S17Story, places) A place's record: what the story changed there, its features and its access and state, as lines of their own, or one part whole.
    const part = typeof args.part === "string" && isPlaceFactPart(args.part) ? args.part : undefined;
    if (part !== undefined && !at.ref.startsWith("place:")) return reply.line("part_needs_place", { at: `${at.name} [${at.id}]`, choices: textOf(PLACE_FACT_PARTS) }).fail();
    // Its sources are read live, as Lumiverse holds the entries now, and set against its base.
    let sources: Awaited<ReturnType<typeof sourcesNow>> | undefined;
    if (call.deps.placeSources !== undefined && at.ref.startsWith("place:") && part === undefined) {
      const slice = placeSliceOf(reading.state);
      const held = sourcesOf(slice, at.id);
      const most = call.deps.readLimits?.readSources ?? readLimits().readSources;
      if (held.length > most) throw new ReadRefused("oversized");
      const bound = await call.deps.placeSources.bindings(call.scope.user, at.id);
      if (bound.length > most || new Set([...bound, ...held].map((row) => row.entry)).size > most) throw new ReadRefused("oversized");
      const reader = call.deps.placeSources;
      sources = await sourcesNow({ bindings: () => bound, entry: (scope, id) => reader.entry(scope, id) },
        { user: call.scope.user, chat: call.scope.chat }, at.id, baseOf(slice, at.id), held);
    }
    // A place's own lines carry its record; the levels below it are worded as the tree keeps them.
    const renderPlace = at.ref.startsWith("place:")
      ? await placeLinesPreloaded(call, reading, [at.id], { ...(part !== undefined ? { part } : {}), ...(sources !== undefined ? { sources } : {}) })
      : undefined;
    const placeRecord = renderPlace ? (lines: ViewLine[]): ViewLine[] => renderPlace(at.id, lines) : undefined;
    const view = reading.view();
    const horizon = { due: call.deps.due, ahead: call.deps.dueAhead ?? WORLD_STATE_DEFAULTS.dueAhead };
    const entity = at.ref.startsWith("entity:") ? own(reading.state.world.entities, at.id) : undefined;
    const isVehicle = entity !== undefined && kindIs(reading.registry, reading.ctx.world, entity.kind, "vehicle");
    if (isVehicle) {
      const tier: "summary" | "details" | "full" = args.tier === "details" ? "details" : args.tier === "full" ? "full" : "summary";
      const fullPrinted = tier === "full" ? await runOffThread(call.deps, () => view.print(at.ref, "full", call.tree, horizon, placeRecord)) : null;
      queryVehicle(reading, reply, at, tier, fullPrinted);
    } else {
      const printed = await runOffThread(call.deps, () => view.print(at.ref, depth, call.tree, horizon, placeRecord));
      if (printed !== null) {
        const originalBytes = at.ref === "world" && depth === "full" ? Buffer.byteLength(printed, "utf8") : 0;
        if (at.ref === "world" && depth === "full" && originalBytes > WORLD_ROOT_FULL_MAX_BYTES) {
          const bounded = await compactWorldRootFull(printed, originalBytes, (d) =>
            runOffThread(call.deps, () => view.print(at.ref, d, call.tree, horizon, placeRecord)),
          );
          reply.tree(bounded.text);
          reply.data({
            _truncated: true,
            originalBytes: bounded.originalBytes,
            shownBytes: bounded.shownBytes,
            omittedLines: bounded.omittedLines,
            note: WORLD_ROOT_BOUNDED_NOTE,
          });
        } else {
          reply.tree(printed);
        }
      }
      // (4.74) On a person read, name how many accounts they hold and the ref that opens them.
      if (entity !== undefined && reading.isPerson(at.id)) {
        const accCount = accountsOf(reading.ctx, at.id, "sees").length;
        if (accCount > 0) reply.line("person_accounts", { count: accCount, ref: `accounts:${at.id}` });
      }
      // An answer that is not the whole says how much it shows of how much, and the call that reads the rest (plan 3.2 §7.1).
      const { tokens } = call.deps;
      if (printed !== null && depth !== "full" && tokens !== undefined) {
        const whole = await runOffThread(call.deps, () => view.print(at.ref, "full", call.tree, horizon, placeRecord));
        if (whole !== null && whole.length > printed.length) reply.line("shown_of", { at: `${at.name} [${at.id}]`, id: at.id, shown: tokens(printed), whole: tokens(whole) });
      }
    }
    const promiseMark = livePromiseOf(reading.state, reading.ctx, at.ref);
    if (promiseMark !== null) {
      const deliverCall = deliverCallFor(promiseMark);
      const settledText = promiseMark.settled.join("; ");
      reply.line("promised_line", {
        name: promiseMark.name,
        id: promiseMark.id,
        what: promiseMark.what,
        ...(promiseMark.for !== undefined ? { for: promiseMark.for } : {}),
        ...(settledText !== "" ? { settled: settledText } : {}),
        owed: textOf(promiseMark.owed),
        call: deliverCall,
      });
      reply.data({
        promise: {
          ref: promiseMark.ref,
          id: promiseMark.id,
          name: promiseMark.name,
          what: promiseMark.what,
          ...(promiseMark.for !== undefined ? { for: promiseMark.for } : {}),
          settled: promiseMark.settled,
          owed: promiseMark.owed,
          turn: promiseMark.n,
          call: deliverCall,
        },
      });
    }
    if (typeof args.due === "string") {
      const to = timeFrom(reading, reading.state.world, args.due);
      if (to === null) return reply.line("unreadable", { field: "due", value: JSON.stringify(args.due), wants: reading.lines.line("wants_time") ?? "" }).fail();
      const from = reading.state.world.clock;
      const span = { from: clockText({ reading }, Math.min(from, to)), to: clockText({ reading }, Math.max(from, to)) };
      reply.data({ span, due: listDue({ reading, reply, call }, call.deps.due.due(reading.state, { from: Math.min(from, to), to: Math.max(from, to) }, at.ref, call.settings.dueItems)) }, { pretty: true });
    }
    if (args.map === true) {
      const place = at.ref.startsWith("place:") || isVehicle ? at.id : null;
      const printed = place === null ? null : call.deps.map.text({ state: reading.state, env: call.deps.env, place });
      if (printed === null) {
        if (promiseMark !== null) {
          reply.line("needs_delivered", {
            tool: "world_query",
            name: promiseMark.name,
            owed: textOf(promiseMark.owed),
            call: deliverCallFor(promiseMark),
          });
        } else {
          reply.line("no_map", { at: `${at.name} [${at.id}]` });
        }
      } else {
        reply.tree(printed.text);
      }
    }
    return reply;
  },
};

export const WORLD_SEARCH: ToolSpec = {
  name: "world_search",
  family: "state",
  tier: "read",
  replay: "safe",
  properties: { words: { type: "string", minLength: 1 }, kind: oneOf(SEARCH_KINDS), limit: { type: "integer", minimum: 1 } },
  required: ["words"],
  example: { words: "cider cask", kind: "thing" },
  async run(args, call) {
    const reply = call.reply();
    const reading = await readingOrOffThread(call, reply);
    if (reading === null) return reply;
    const words = typeof args.words === "string" ? args.words.trim() : "";
    if (words === "") return reply.line("needs_field", { field: "words" }).fail();
    const asked = typeof args.limit === "number" ? args.limit : call.settings.searchHits;
    // At most what the setting allows, with how many more were found beyond what is listed.
    const shown = Math.min(asked, call.settings.searchHits);
    const { found, total } = await worldSearchFound(call, reading, words, args.kind as SearchKind | undefined, shown, call.signal);
    if (found.length === 0) return reply.line("none_found", { words });
    if (total > shown) reply.line("more_found", { words, shown, more: total - shown });
    const hits = found.slice(0, shown).map((h): JsonObject => {
      const mark = livePromiseOf(reading.state, reading.ctx, h.ref);
      if (mark === null) return { ...h } as JsonObject;
      const deliverCall = deliverCallFor(mark);
      const settledText = mark.settled.join("; ");
      reply.line("promised_line", {
        name: mark.name,
        id: mark.id,
        what: mark.what,
        ...(mark.for !== undefined ? { for: mark.for } : {}),
        ...(settledText !== "" ? { settled: settledText } : {}),
        owed: textOf(mark.owed),
        call: deliverCall,
      });
      return {
        ...h,
        promised: true,
        settled: mark.settled,
        owed: mark.owed,
        deliver: deliverCall,
      } as JsonObject;
    });
    return reply.data({ hits }, { pretty: true });
  },
};

/**
 * Everything `world_search` finds for the words, best first, before it is cut to the hits it gives: the state's own things by the
 * search the call is given (its state index), then (S17Story, quests) the quests whose name, objective and stages hold the words; with
 * `kind`, of that sort alone, a quest's asked of the quests alone. The World page's search runs it as the tool does.
 */
export async function worldSearchFound(call: ReadingCall & { deps: Pick<EngineDeps, "search" | "offThread"> }, reading: Reading, words: string, kind: SearchKind | undefined, limit: number, signal?: AbortSignal) {
  let count: number | undefined;
  const stateKind = kind === undefined || kind === "quest" ? undefined : kind;
  signal?.throwIfAborted();
  const fromState = kind === "quest" ? [] : (await projectedSearch(call, reading, words, stateKind, limit, n => { count = n; }))
    ?? await call.deps.search.search(reading.state, call.deps.env, words, { ...(stateKind !== undefined ? { kind: stateKind } : {}), limit, signal, count: n => { count = n; } });
  const fromQuests = kind === undefined || kind === "quest" ? await runOffThread(call.deps, () => searchedQuests(call, reading, words)) : [];
  return { found: [...fromState, ...fromQuests.slice(0, Math.max(0, limit - fromState.length))], total: (count ?? fromState.length) + fromQuests.length };
}

/** How many rolls the turn has recorded for someone: the next of theirs is drawn after these. Read inside the write that records the next, so two rolls made at once are counted apart. */
async function rollsBefore(call: Call, turn: string, who: string): Promise<number> {
  return (await call.deps.store.changes(turn)).filter((c) => c.op === ENGINE_EVENTS.check && isRecord(c.value) && isRecord(c.value.data) && c.value.data.actor === who).length;
}

/** How a roll is made: dice by their notation, or a check of the world's by the id it was asked by. */
type RollBy = { dice: string } | { check: string; def: CheckDef };

/**
 * A roll of one of the tabletop rules' skills, abilities or saves: the layer's own procedure (`d20.check`, `d20.save`), the one `act
 * check` and `act save` carry out, drawn and drafted as this roll and answered with its record and its words.
 */
async function layerRoll(call: Call, reading: Reading, who: Found, purpose: string, kind: "check" | "save", said: string, against: number | null, target: Found | null): Promise<{ out: JsonObject | Reply; draft: Draft | null }> {
  const reply = call.reply();
  const turn = reading.turn;
  const type = `d20.${kind}`;
  // Drawn from the turn, who rolls and how many of the layer's rolls the turn has recorded for them, as any roll is.
  const before = turn === null ? 0 : (await call.deps.store.changes(turn.id)).filter((c) => c.op === type && isRecord(c.value) && isRecord(c.value.data) && c.value.data.who === who.id).length;
  const rng = createRng(turn === null ? hashParts("rpe.roll", type, jobOf(call) ?? call.scope.session, call.callId, who.id) : hashParts("rpe.roll", type, turn.id, who.id, String(before)));
  const draft = new Draft(reading, call);
  const effect = reading.registry.effects.get(type);
  const params: Record<string, string | number> = kind === "check" ? { skill: said, ...(against !== null ? { difficulty: against } : {}), ...(target !== null ? { vs: target.id } : {}) } : { save: said, ...(against !== null ? { difficulty: against } : {}) };
  const events = effect?.resolve({ who: who.id }, { ...draft.w.ctx, rng, params });
  if (!events) return { out: reply.line("not_applicable", { n: 1, op: "roll", code: "d20_off" }).fail(), draft: null };
  if (!Array.isArray(events)) return { out: reply.line("d20_roll_refused", { why: events.reason }).fail(), draft: null };
  const bad = draft.applyAll(events);
  if (bad) return { out: reply.line("not_applicable", { n: 1, op: "roll", code: bad.code }).fail(), draft: null };
  draft.record(1, "roll", "engine", { source: null, precision: null, standing: null, marks: [] }, 0);
  const record = events.find((e) => e.type === type);
  const words = record ? reading.registry.get(type)?.describe(record, draft.w.ctx) : undefined;
  return { out: { actor: who.id, for: purpose, check: said, ...(record && "data" in record && isRecord(record.data) ? (record.data as JsonObject) : {}), ...(words !== undefined ? { told: words } : {}) }, draft };
}

/** Whether someone has a sheet of the tabletop rules in this chat: the rules on, and of a kind that carries them. */
function hasSheet(reading: Reading, who: string): boolean {
  const rules = rulesOf(reading.world);
  const kind = reading.state.world.entities[who]?.kind;
  return rules !== null && kind !== undefined && isOn(reading.ctx) && rules.kinds.some((k) => kindIs(reading.registry, reading.world, kind, k));
}

/** Whether dice carry a modifier of their own (`1d20+4`). */
function modified(dice: string): boolean {
  try {
    return parseDice(dice).flat !== 0;
  } catch (error) {
    if (error instanceof DiceError) return false;
    throw error;
  }
}

/** A roll drawn and drafted on the state as it stands: what it came to, or the reply that says why it could not be made. */
async function drawRoll(call: Call, reading: Reading, who: Found, purpose: string, by: RollBy, against: number | null, sum: { expression: string; total: number } | null, target: Found | null): Promise<{ out: JsonObject | Reply; draft: Draft | null }> {
  const reply = call.reply();
  const turn = reading.turn;
  // A roll is drawn from the turn, who rolls and how many rolls the turn has recorded for them; a call of no turn, from its job or session and the call: no wording moves it.
  const rng = createRng(turn === null ? hashParts("rpe.roll", jobOf(call) ?? call.scope.session, call.callId, who.id) : hashParts("rpe.roll", turn.id, who.id, String(await rollsBefore(call, turn.id, who.id))));
  const data: JsonObject = { actor: who.id, for: purpose, ...(target !== null ? { target: target.id } : {}) };
  if ("dice" in by) {
    let rolled;
    try {
      rolled = rollDice(by.dice, rng);
    } catch (error) {
      if (!(error instanceof DiceError)) throw error;
      return { out: reply.line("unreadable", { field: "dice", value: JSON.stringify(by.dice), wants: call.lines.line("wants_dice") ?? "" }).fail(), draft: null };
    }
    Object.assign(data, { check: "", notation: rolled.notation, dice: rolled.dice.filter((d) => d.kept).map((d) => d.value), natural: rolled.natural, total: rolled.total, dc: against, outcome: against === null ? "rolled" : rolled.total >= against ? "success" : "failure" });
  } else {
    // A difficulty given stands for any opposition the check has: nobody is named to roll against. Without one, the target is who it is rolled against.
    const { vs: _vs, ...unopposed } = by.def;
    const ready = readyCheck(reading.registry, reading.ctx, against === null ? by.def : { ...unopposed, dc: String(against) }, { self: who.id, actor: who.id, ...(target !== null ? { target: target.id } : {}) });
    if ("code" in ready) return { out: reply.line("not_applicable", { n: 1, op: "roll", code: ready.code }).fail(), draft: null };
    const rolled = rollCheck(ready, rng);
    Object.assign(data, { check: by.check, notation: ready.notation, dice: rolled.roll.dice.filter((d) => d.kept).map((d) => d.value), natural: rolled.natural, total: rolled.total, dc: ready.dc, outcome: rolled.outcome });
  }
  if (sum !== null) data.sum = { expression: sum.expression, total: sum.total };
  const draft = new Draft(reading, call);
  const bad = draft.applyAll([{ type: ENGINE_EVENTS.check, data }]);
  if (bad) return { out: reply.line("not_applicable", { n: 1, op: "roll", code: bad.code }).fail(), draft: null };
  draft.record(1, "roll", "engine", { source: null, precision: null, standing: null, marks: [] }, 0);
  return { out: data, draft };
}

/**
 * An expression of numbers worked out: + - * / and brackets, decimals, a percent sign (8% is 0.08). Its value, or null when it is
 * anything but that (a word, a division by nothing).
 */
function sumOf(text: string): number | null {
  const src = text.replace(/\s+/g, "");
  let at = 0;
  const factor = (): number | null => {
    const sign = src[at] === "-" ? -1 : 1;
    if (src[at] === "-" || src[at] === "+") at++;
    let value: number | null;
    if (src[at] === "(") {
      at++;
      value = expression();
      if (value === null || src[at] !== ")") return null;
      at++;
    } else {
      const m = /^(?:\d+(?:\.\d+)?|\.\d+)/.exec(src.slice(at));
      if (!m) return null;
      at += m[0].length;
      value = Number(m[0]);
    }
    while (src[at] === "%") {
      value /= 100;
      at++;
    }
    return sign * value;
  };
  const term = (): number | null => {
    let value = factor();
    while (value !== null && (src[at] === "*" || src[at] === "/")) {
      const op = src[at++];
      const next = factor();
      if (next === null || (op === "/" && next === 0)) return null;
      value = op === "*" ? value * next : value / next;
    }
    return value;
  };
  const expression = (): number | null => {
    let value = term();
    while (value !== null && (src[at] === "+" || src[at] === "-")) {
      const op = src[at++];
      const next = term();
      if (next === null) return null;
      value = op === "+" ? value + next : value - next;
    }
    return value;
  };
  const total = expression();
  return total !== null && at === src.length && Number.isFinite(total) ? Number(total.toPrecision(12)) : null;
}

export const ROLL: ToolSpec = {
  name: "roll",
  family: "state",
  tier: "write",
  lane: "engine",
  right: "records.world",
  properties: { who: TEXT, for: TEXT, dice: TEXT, check: TEXT, against: WHOLE, target: TEXT, sum: TEXT },
  required: [],
  example: { who: "wren", for: "whether she slips past the gate guard unseen", check: "stealth", against: 13 },
  async run(args, call) {
    const reply = call.reply();
    // A sum asked for is worked out as it is written: answered as data alone, or recorded with the roll it is part of.
    const expression = typeof args.sum === "string" && args.sum.trim() !== "" ? args.sum.trim() : undefined;
    const total = expression === undefined ? null : sumOf(expression);
    if (expression !== undefined && total === null) return reply.line("unreadable", { field: "sum", value: JSON.stringify(args.sum), wants: call.lines.line("wants_sum") ?? "" }).fail();
    const sum = expression !== undefined && total !== null ? { expression, total } : null;
    if (sum !== null && args.dice === undefined && args.check === undefined) return reply.data({ sum });
    const reading = await readingOrOffThread(call, reply);
    if (reading === null) return reply;
    const who = foundOr(reading, reply, "who", args.who, "entity");
    if (who === null) return reply;
    const purpose = typeof args.for === "string" ? args.for.trim() : "";
    if (purpose === "") return reply.line("needs_field", { field: "for" }).fail();
    const dice = typeof args.dice === "string" && args.dice.trim() !== "" ? args.dice.trim() : undefined;
    const checkId = typeof args.check === "string" && args.check.trim() !== "" ? args.check.trim() : undefined;
    if ((dice === undefined) === (checkId === undefined)) return reply.line("needs_one_field", { fields: ["dice", "check"] }).fail();
    const against = typeof args.against === "number" ? Math.round(args.against) : null;
    const def = checkId === undefined ? null : checkOf(reading.doc, checkId);
    // One of the tabletop rules' skills, abilities or saves, where they are on: rolled by their own procedure, as `act check` rolls it.
    const layered = def === null && checkId !== undefined ? rollOfName(reading.ctx, who.id, checkId) : null;
    if (layered !== null && checkId !== undefined) {
      const t = args.target === undefined || args.target === null || args.target === "" ? null : foundOr(reading, reply, "target", args.target, "entity");
      if (t === null && args.target !== undefined && args.target !== null && args.target !== "") return reply;
      const done = await commit(call, async () => {
        const missing = call.reply();
        const now = await readingOr(call, missing);
        return now === null ? { out: missing, draft: null } : await layerRoll(call, now, who, purpose, layered, checkId, against, t);
      });
      if (done.gone) return unreadable(call, done.gone);
      if (done.out instanceof Reply) return done.out;
      const rowId = done.done?.rows[0]?.id;
      return reply.data({ roll: { ...(rowId !== undefined ? { id: String(rowId) } : {}), ...done.out, who: `${who.name} [${who.id}]` } });
    }
    const by: RollBy | null = dice !== undefined ? { dice } : checkId !== undefined && def !== null ? { check: checkId, def } : null;
    if (by === null) {
      const ids = Object.keys(reading.doc.checks);
      const near = nearestOf(checkId ?? "", ids, call.settings).slice(0, call.settings.nearMatches);
      return reply.line("unknown", unknownFields(call.lines, "check", "check", checkId ?? "", near, [], ids.length === 0)).refusedWith({ field: "check", near: near.map((id) => ({ id, name: id, what: "check" })) }).fail();
    }
    const target = args.target === undefined || args.target === null || args.target === "" ? null : foundOr(reading, reply, "target", args.target, "entity");
    if (target === null && args.target !== undefined && args.target !== null && args.target !== "") return reply;
    // A check rolled against someone, with no one named and no difficulty given, says what it needs.
    if ("check" in by && by.def.vs !== undefined && against === null && target === null) return reply.line("check_needs_against", { check: by.check }).fail();
    // Drawn inside the write that records it, on the state as it stands then, so a roll made at the same time for the same person is counted before this one and draws other dice.
    const worked = await commit(call, async () => {
      const missing = call.reply();
      const now = await readingOr(call, missing);
      return now === null ? { out: missing, draft: null } : await drawRoll(call, now, who, purpose, by, against, sum, target);
    });
    if (worked.gone) return unreadable(call, worked.gone);
    if (worked.out instanceof Reply) return worked.out;
    const id = worked.done?.rows[0]?.id;
    // Dice with a modifier for someone with a sheet of the rules: the roll stands, and it is said that a check from the sheet is `act check`.
    if (dice !== undefined && hasSheet(reading, who.id) && modified(dice)) reply.line("d20_roll_from_sheet", { who: who.name, ...(against !== null ? { dc: against } : {}) });
    return reply.data({ roll: { ...(id !== undefined ? { id: String(id) } : {}), who: `${who.name} [${who.id}]`, ...worked.out } });
  },
};
