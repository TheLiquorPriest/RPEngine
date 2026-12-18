// Time (the skill `time`): what today's time tools and the weather's own effects do besides passing
// time and setting the clock (`world_apply` `pass_time`, `set`): how someone follows their routine,
// a block of it, one of their schedules overridden, the weather of a region set or cleared, and
// someone's day read. Each runs today's Cast life and weather (`packs/castlife`, `packs/weather`).
// Taking someone off a schedule they do not follow changes nothing and the answer says so.

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { isRecord } from "../../shared/json";
import type { FixOp } from "../../shared/ledger";
import { ROUTINE_AWARENESS, ROUTINE_MODES, ROUTINE_ROLES, SKIP_LIVES } from "../../shared/routines";
import { formatTemperature } from "../../shared/world";
import { calendarOf, clockAt, dateAt, dayPartAt, formatClock, placeOffset } from "../../engine/calendar";
import { kindIs, placeOfEntity } from "../../engine/scope";
import { shownClock, writtenTime } from "../../engine/time";
import { followOf } from "../../packs/castlife/core/routines";
import { routineGmView } from "../../packs/castlife/core/view";
import { lightRead, LIGHT_FIELD } from "../../packs/space/core/light";
import { clockRecorded } from "../../store/blank";
import type { StoreState } from "../../store/types";
import { NUMBER, OBJECT, oneOf, TEXT, WHOLE } from "../kit";
import { find, isUnread, named, notAs, notOneOf, numberArg, type OpContext, textArg, type Unread, unknownFields } from "../ops";
import { clockText, timeFrom } from "../ops-time";
import type { Reading } from "../reading";
import {
  calmStateOf,
  climateOf,
  evaluateWeatherPattern,
  ownRegionOf,
  placePatternAt,
  placeWeatherAt,
  regionOf,
  regionWeatherAt,
  type WeatherPatternStage,
  weatherTarget,
} from "../../packs/weather/core";
import { own } from "../../engine/pack-kit";
import { textOf } from "../texts";
import { editChange, effectChange, foundIn, isAlready, notApplicable, readTool, type WriteDef, writeTool } from "./run";

const FAMILY = "time";

const ROUTINE_OPS = ["routine_follow", "routine_block", "schedule_override"] as const;

/** What `default` returns a part of how someone follows their routine to: the world's own. */
const DEFAULT = "default";

/** The parts `routine_follow` sets, each with the values it takes. */
const FOLLOW: readonly (readonly [string, readonly string[]])[] = [
  ["mode", ROUTINE_MODES],
  ["awareness", ROUTINE_AWARENESS],
  ["role", ROUTINE_ROLES],
  ["skips", SKIP_LIVES],
];

/** The routine change the call asks for, as today's GM → Routine sends it; or what could not be read. */
function routineEdit(o: OpContext, person: string): FixOp | Unread {
  const op = textArg(o.args, "op");
  if (op === "routine_follow") {
    const edit: Record<string, JsonValue> = { op, entity: person };
    for (const [part, values] of FOLLOW) {
      const said = textArg(o.args, part);
      if (said === undefined) continue;
      if (said !== DEFAULT && !values.includes(said)) return notOneOf(o, part, said, [...values, DEFAULT]);
      edit[part] = said === DEFAULT ? null : said;
    }
    if (Object.keys(edit).length === 2) return { line: "needs", fields: { n: o.n, op: o.op, fields: FOLLOW.map(([part]) => part) } };
    return edit as unknown as FixOp;
  }
  if (op !== "routine_block" && op !== "schedule_override") return notOneOf(o, "op", o.args.op ?? null, ROUTINE_OPS);
  const key = op === "routine_block" ? "block" : "schedule";
  const id = textArg(o.args, key);
  const value = o.args.value;
  const missing = [...(id === undefined ? [key] : []), ...(value === undefined ? ["value"] : [])];
  if (missing.length > 0) return { line: "needs", fields: { n: o.n, op: o.op, fields: missing } };
  if (value !== null && !isRecord(value)) return notAs(o, "value", value ?? null, "object_or_null");
  return { op, entity: person, [key]: id, value } as unknown as FixOp;
}

const routine: WriteDef = {
  name: "gm_routine_edit",
  family: FAMILY,
  lane: "engine",
  properties: { op: oneOf(ROUTINE_OPS), person: TEXT, ...Object.fromEntries(FOLLOW.map(([part, values]) => [part, oneOf([...values, DEFAULT])])), block: TEXT, schedule: TEXT, value: OBJECT },
  required: ["op", "person"],
  example: { op: "routine_follow", person: "bram", mode: "no_invitations", source: { from: "prose", message: "m-0301" } },
  run(o) {
    const person = find(o, "person", "person");
    if (isUnread(person)) return person;
    const edit = routineEdit(o, person.id);
    if (isUnread(edit)) return edit;
    const from = o.draft.w.events.length;
    const refused = editChange(o, edit);
    if (refused !== null) {
      if (refused.code === "missing_schedule") return { line: "unknown", fields: { n: o.n, op: o.op, ...unknownFields(o.call.lines, "schedule", "schedule", String(o.args.schedule), Object.keys(o.reading.doc.schedules)) } };
      // A value Cast life cannot read: answered naming it, what a block or a schedule change takes, and Cast life's own problems with it.
      if (refused.code === "bad_value") return { line: "bad_routine_value", fields: { n: o.n, op: o.op, field: "value", value: JSON.stringify(o.args.value ?? null), wants: o.call.lines.line(o.args.op === "routine_block" ? "wants_block_value" : "wants_schedule_value") ?? "", problems: refused.reason } };
      // Taken off a schedule they do not follow: so already, and said.
      if (refused.code !== "not_owner") return notApplicable(o, refused.code);
      o.reply.line("already_so", { n: o.n, op: o.op, what: named(o.reading, person.id) });
    }
    // How they follow their routine is kept apart from them: the answer shows it as it now stands, beside the edit as it was asked, which a receipt leaves out.
    const follows = (state: StoreState): JsonObject => followOf(o.reading.registry.context(o.reading.doc, state.world), person.id) as unknown as JsonObject;
    o.after(
      (state) => ({ routine: follows(state), asked: edit as unknown as JsonObject }),
      (state) => ({ routine: follows(state) }),
    );
    o.draft.record(o.n, o.op, "engine", o.prov, from);
    return undefined;
  },
};

/** Formats a temperature in °C alongside the world's displayed °F. */
function formatTemp(tempC: number): string {
  return `${tempC}°C (${formatTemperature(tempC)})`;
}

/** Formats remaining minutes in plain words. */
function minutesText(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} ${m === 1 ? "minute" : "minutes"}`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem === 0 ? `${h} ${h === 1 ? "hour" : "hours"}` : `${h} ${h === 1 ? "hour" : "hours"} ${rem} ${rem === 1 ? "minute" : "minutes"}`;
}

/** Formats one weather stage via the `weather_stage` answer line. */
function stageWords(lines: Reading["lines"], stage: WeatherPatternStage): string {
  return (
    lines.line("weather_stage", {
      state: stage.state,
      ...(stage.temp !== undefined ? { temp: formatTemp(stage.temp) } : {}),
      ...(stage.minutes !== undefined ? { minutes: Math.round(stage.minutes) } : {}),
      ...(stage.until !== undefined ? { until: stage.until } : {}),
    }) ?? stage.state
  );
}

/** Parses an `until` text relative to `cursor` if it names a calendar time/day-part; undefined if it is prose words. */
function resolveUntilClock(r: Reading, cursor: number, until: string, place: string | null): number | undefined {
  const cal = calendarOf(r.world);
  const offset = (at: number): number => placeOffset(r.world, at, place);
  const parsed = writtenTime(cal, cursor, until, offset) ?? shownClock(cal, until, offset);
  return parsed !== null && parsed > cursor ? parsed : undefined;
}

const STAGE_SCHEMA: JsonObject = {
  type: "object",
  properties: { state: TEXT, temp: NUMBER, minutes: NUMBER, until: TEXT },
  required: ["state"],
};

const weatherSet: WriteDef = {
  name: "weather_set",
  family: FAMILY,
  lane: "engine",
  properties: {
    region: TEXT,
    state: TEXT,
    temp: NUMBER,
    minutes: NUMBER,
    until: TEXT,
    stages: { type: "array", items: STAGE_SCHEMA },
  },
  required: ["region"],
  example: { region: "Thornbury", state: "fog", minutes: 120, source: { from: "prose", message: "m-0302" } },
  run(o) {
    const where = find(o, "region", "point");
    if (isUnread(where)) return where;
    const w = o.draft.w;
    const found = weatherTarget(w.ctx, where.id);
    const placeForOffset = found.place ?? placeOfEntity(w.state, w.ctx.world.pov);
    const stagesRaw = o.args.stages;
    const stages: WeatherPatternStage[] = [];
    let cursor = w.state.clock;

    if (stagesRaw !== undefined && stagesRaw !== null) {
      if (!Array.isArray(stagesRaw) || stagesRaw.length === 0) return notAs(o, "stages", stagesRaw, "list");
      for (const item of stagesRaw) {
        if (!isRecord(item)) return notAs(o, "stages", item ?? null, "stage");
        const st = typeof item.state === "string" ? item.state.trim() : "";
        if (st === "") return { line: "needs", fields: { n: o.n, op: o.op, fields: ["state"] } };
        const temp = item.temp === undefined || item.temp === null ? undefined : typeof item.temp === "number" && Number.isFinite(item.temp) ? item.temp : null;
        if (temp === null) return notAs(o, "temp", item.temp ?? null, "number");
        const mins = item.minutes === undefined || item.minutes === null ? undefined : typeof item.minutes === "number" && Number.isFinite(item.minutes) && item.minutes > 0 ? item.minutes : null;
        if (mins === null) return notAs(o, "minutes", item.minutes ?? null, "minutes");
        const until = typeof item.until === "string" && item.until.trim() !== "" ? item.until.trim() : undefined;
        const untilClock = until !== undefined && mins === undefined ? resolveUntilClock(o.reading, cursor, until, placeForOffset) : undefined;
        stages.push({
          state: st,
          ...(temp !== undefined ? { temp } : {}),
          ...(mins !== undefined ? { minutes: mins } : {}),
          ...(until !== undefined ? { until } : {}),
          ...(untilClock !== undefined ? { untilClock } : {}),
        });
        if (mins !== undefined) cursor += Math.round(mins);
        else if (untilClock !== undefined) cursor = Math.max(cursor, untilClock);
      }
    } else {
      const st = textArg(o.args, "state");
      if (st === undefined) return { line: "needs", fields: { n: o.n, op: o.op, fields: ["state"] } };
      const temp = o.args.temp === undefined || o.args.temp === null ? undefined : numberArg(o.args, "temp");
      if (o.args.temp !== undefined && o.args.temp !== null && temp === undefined) return notAs(o, "temp", o.args.temp, "number");
      const mins = o.args.minutes === undefined || o.args.minutes === null ? undefined : numberArg(o.args, "minutes");
      if (o.args.minutes !== undefined && o.args.minutes !== null && (mins === undefined || mins <= 0)) return notAs(o, "minutes", o.args.minutes, "minutes");
      const until = textArg(o.args, "until");
      const untilClock = until !== undefined && mins === undefined ? resolveUntilClock(o.reading, cursor, until, placeForOffset) : undefined;
      stages.push({
        state: st,
        ...(temp !== undefined ? { temp } : {}),
        ...(mins !== undefined ? { minutes: mins } : {}),
        ...(until !== undefined ? { until } : {}),
        ...(untilClock !== undefined ? { untilClock } : {}),
      });
    }

    const by = o.call.agent.definition;
    const turn = o.reading.turn !== null ? o.reading.turn.depth + 1 : undefined;
    const effectArgs: JsonObject = {
      region: where.id,
      ...(stagesRaw !== undefined && stagesRaw !== null
        ? { stages: stages as unknown as JsonValue }
        : {
            state: stages[0]!.state,
            ...(stages[0]!.temp !== undefined ? { temp: stages[0]!.temp } : {}),
            ...(stages[0]!.minutes !== undefined ? { minutes: stages[0]!.minutes } : {}),
            ...(stages[0]!.until !== undefined ? { until: stages[0]!.until } : {}),
            ...(stages[0]!.untilClock !== undefined ? { untilClock: stages[0]!.untilClock } : {}),
          }),
      ...(by !== "" ? { by } : {}),
      ...(turn !== undefined ? { turn } : {}),
    };

    const from = w.events.length;
    const refused = effectChange(o, { type: "weather.set", args: effectArgs });
    if (refused !== null) {
      if (isAlready(refused.code)) o.reply.line("already_so", { n: o.n, op: o.op, what: named(o.reading, where.id) });
      else return notApplicable(o, refused.code);
    } else {
      if (found.region === null && found.place !== null) o.reply.report("no_weather_region", { n: o.n, op: o.op, where: named(o.reading, found.place), state: stages[0]!.state });
      for (const s of stages) {
        if (!found.states.some((cs) => cs.id === s.state)) {
          o.reply.report("weather_state_unlisted", { n: o.n, op: o.op, state: s.state, states: textOf(found.states.map((cs) => `${cs.label} [${cs.id}]`)) });
        }
      }
      const patternText = stages.map((s) => stageWords(o.call.lines, s)).join("; ");
      const lastUntil = stages[stages.length - 1]?.until;
      o.reply.line("weather_set", {
        n: o.n,
        op: o.op,
        region: named(o.reading, found.region ?? found.place ?? where.id),
        pattern: patternText,
        ...(lastUntil !== undefined ? { until: lastUntil } : {}),
      });
    }
    o.draft.record(o.n, o.op, "engine", o.prov, from);
    return undefined;
  },
};

/** Weather summary for one target (a region entity or a place) at `clock`. */
function readWeatherTarget(
  r: Reading,
  target: { kind: "region"; id: string; name: string } | { kind: "place"; id: string; name: string },
  clock: number,
): {
  atFields: Record<string, string>;
  patternInfo: { by?: string; turn?: number; stage: number; stages: number; left?: string; until?: string; next?: string } | null;
  atLine: string;
  patternLine: string;
  data: JsonObject;
} {
  const cal = calendarOf(r.world);
  const hour = clockText({ reading: r }, clock);
  const dayLight = dayPartAt(cal, clock).label;

  let regionId: string | null;
  let state: string;
  let tempC: number | null;
  let patternInfo: { by?: string; turn?: number; stage: number; stages: number; left?: string; until?: string; next?: string } | null = null;
  let light = dayLight;

  if (target.kind === "region") {
    regionId = target.id;
    const read = regionWeatherAt(r.ctx, regionId, clock);
    state = read.state;
    tempC = read.tempC;
    if (read.pattern !== null) {
      const { data, reading } = read.pattern;
      patternInfo = {
        ...(data.by !== undefined ? { by: data.by } : {}),
        ...(data.turn !== undefined ? { turn: data.turn } : {}),
        stage: reading.stageNumber,
        stages: reading.total,
        ...(reading.leftMinutes !== null ? { left: minutesText(reading.leftMinutes) } : {}),
        ...(reading.stage.until !== undefined ? { until: reading.stage.until } : {}),
        ...(reading.next !== null ? { next: stageWords(r.lines, reading.next) } : {}),
      };
    } else if (read.legacyHold !== null) {
      patternInfo = {
        stage: 1,
        stages: 1,
        ...(read.legacyHold.untilClock !== null ? { left: minutesText(read.legacyHold.untilClock - clock) } : {}),
        ...(read.legacyHold.until !== "" ? { until: read.legacyHold.until } : {}),
      };
    }
  } else {
    const placeDef = own(r.world.places, target.id);
    const placeLight = lightRead(placeDef?.fields[LIGHT_FIELD]);
    if (placeLight !== null) light = `${dayLight} (${placeLight})`;
    const placePat = placePatternAt(r.ctx, target.id);
    const placeActive = placePat !== null ? evaluateWeatherPattern(placePat.pattern, clock, r.ctx) : null;
    const placeOwnWeather = placeWeatherAt(r.ctx, target.id, clock);
    regionId = ownRegionOf(r.ctx, target.id) ?? regionOf(r.ctx, target.id);
    const regRead = regionId !== null ? regionWeatherAt(r.ctx, regionId, clock) : null;

    if (placeActive !== null && placeActive.active && placePat !== null) {
      state = placeActive.stage.state;
      tempC = placeActive.stage.temp ?? (typeof placeDef?.fields.temp_c === "number" ? placeDef.fields.temp_c : (regRead?.tempC ?? null));
      patternInfo = {
        ...(placePat.pattern.by !== undefined ? { by: placePat.pattern.by } : {}),
        ...(placePat.pattern.turn !== undefined ? { turn: placePat.pattern.turn } : {}),
        stage: placeActive.stageNumber,
        stages: placeActive.total,
        ...(placeActive.leftMinutes !== null ? { left: minutesText(placeActive.leftMinutes) } : {}),
        ...(placeActive.stage.until !== undefined ? { until: placeActive.stage.until } : {}),
        ...(placeActive.next !== null ? { next: stageWords(r.lines, placeActive.next) } : {}),
      };
    } else if (placeOwnWeather !== null) {
      state = placeOwnWeather;
      tempC = typeof placeDef?.fields.temp_c === "number" ? placeDef.fields.temp_c : (regRead?.tempC ?? null);
    } else if (regRead !== null) {
      state = regRead.state;
      tempC = regRead.tempC;
      if (regRead.pattern !== null) {
        const { data, reading } = regRead.pattern;
        patternInfo = {
          ...(data.by !== undefined ? { by: data.by } : {}),
          ...(data.turn !== undefined ? { turn: data.turn } : {}),
          stage: reading.stageNumber,
          stages: reading.total,
          ...(reading.leftMinutes !== null ? { left: minutesText(reading.leftMinutes) } : {}),
          ...(reading.stage.until !== undefined ? { until: reading.stage.until } : {}),
          ...(reading.next !== null ? { next: stageWords(r.lines, reading.next) } : {}),
        };
      } else if (regRead.legacyHold !== null) {
        patternInfo = {
          stage: 1,
          stages: 1,
          ...(regRead.legacyHold.untilClock !== null ? { left: minutesText(regRead.legacyHold.untilClock - clock) } : {}),
          ...(regRead.legacyHold.until !== "" ? { until: regRead.legacyHold.until } : {}),
        };
      }
    } else {
      state = "clear";
      tempC = null;
    }
  }

  const climate = regionId !== null ? climateOf(r.ctx, regionId) : null;
  const stateLabel = climate?.states.find((s) => s.id === state)?.label ?? state;
  const regionName = target.kind === "place" && regionId !== null ? (own(r.state.world.entities, regionId)?.name ?? regionId) : undefined;
  const tempText = tempC !== null ? formatTemp(tempC) : undefined;

  const atFields = {
    where: target.name,
    ...(regionName !== undefined ? { region: regionName } : {}),
    hour,
    state: stateLabel,
    ...(tempText !== undefined ? { temp: tempText } : {}),
    light,
  };
  const atLine = r.lines.line("weather_at", atFields) ?? `${target.name}: ${stateLabel}`;

  const patternLine =
    patternInfo !== null
      ? (r.lines.line("weather_pattern", patternInfo) ?? "")
      : (r.lines.line("weather_no_pattern", {}) ?? "");

  return {
    atFields,
    patternInfo,
    atLine,
    patternLine,
    data: {
      where: `${target.name} [${target.id}]`,
      ...(regionId !== null ? { region: `${own(r.state.world.entities, regionId)?.name ?? regionId} [${regionId}]` } : {}),
      hour,
      clock,
      state,
      state_label: stateLabel,
      ...(tempC !== null ? { temp_c: tempC, temp: tempText ?? formatTemp(tempC) } : {}),
      light,
      held: patternInfo !== null,
      ...(patternInfo !== null ? { pattern: patternInfo as unknown as JsonObject } : {}),
    },
  };
}

/** Finds matching weather regions and matching places for a `weather_read` target name or id. */
function weatherMatches(r: Reading, said: string): { regions: { id: string; name: string }[]; places: { id: string; name: string }[] } {
  const raw = said.trim();
  const key = raw.replace(/\s+/g, " ").toLowerCase();
  const explicitEntity = raw.startsWith("entity:") ? raw.slice("entity:".length) : null;
  const explicitPlace = raw.startsWith("place:") ? raw.slice("place:".length) : null;

  const regions: { id: string; name: string }[] = [];
  if (explicitPlace === null) {
    const targetId = explicitEntity ?? raw;
    for (const [id, e] of Object.entries(r.state.world.entities)) {
      if (!kindIs(r.registry, r.world, e.kind, "region")) continue;
      if (id === targetId || (explicitEntity === null && e.name.trim().replace(/\s+/g, " ").toLowerCase() === key)) {
        regions.push({ id, name: e.name });
      }
    }
  }

  const places: { id: string; name: string }[] = [];
  if (explicitEntity === null) {
    const targetId = explicitPlace ?? raw;
    for (const [id, p] of Object.entries(r.world.places)) {
      const aliases = p.fields.aliases;
      const names = [p.name, ...(Array.isArray(aliases) ? aliases.filter((x): x is string => typeof x === "string") : [])];
      if (id === targetId || (explicitPlace === null && names.some((n) => n.trim().replace(/\s+/g, " ").toLowerCase() === key))) {
        places.push({ id, name: p.name });
      }
    }
  }

  return { regions, places };
}

const weatherRead = readTool({
  name: "weather_read",
  family: FAMILY,
  replay: "safe",
  properties: { region: TEXT, at: TEXT },
  required: ["region"],
  example: { region: "Thornbury" },
  async read(r, args, reply, call) {
    const said = textArg(args, "region");
    if (said === undefined) return { line: "needs_field", fields: { field: "region" } };

    // Resolve the target clock: `at` (a beat id via `beatHour`, or a written/formatted clock time), else current reading clock (automatically a table trial's clock when called at a table).
    let targetClock = r.state.world.clock;
    const atSaid = textArg(args, "at");
    if (atSaid !== undefined) {
      let resolved: number | null = null;
      if (r.turn !== null && call.deps.beatHour !== undefined) {
        const beatText = await call.deps.beatHour({ ...call.scope, turn: r.turn.id }, atSaid);
        if (typeof beatText === "string" && beatText.trim() !== "") {
          const place = placeOfEntity(r.state.world, r.world.pov);
          resolved = timeFrom(r, r.state.world, beatText) ?? shownClock(calendarOf(r.world), beatText, (at) => placeOffset(r.world, at, place));
        }
      }
      if (resolved === null) {
        const place = placeOfEntity(r.state.world, r.world.pov);
        resolved = timeFrom(r, r.state.world, atSaid) ?? shownClock(calendarOf(r.world), atSaid, (at) => placeOffset(r.world, at, place));
      }
      if (resolved === null) {
        return { line: "unreadable", fields: { field: "at", value: JSON.stringify(atSaid), wants: r.lines.line("wants_time") ?? "" } };
      }
      targetClock = resolved;
    }

    const { regions, places } = weatherMatches(r, said);
    if (regions.length === 1 && places.length === 1) {
      const reg = regions[0]!;
      const pl = places[0]!;
      const regView = readWeatherTarget(r, { kind: "region", ...reg }, targetClock);
      const plView = readWeatherTarget(r, { kind: "place", ...pl }, targetClock);
      reply.line("weather_both", {
        name: said,
        region: `${reg.name} [${reg.id}]`,
        region_weather: `${regView.atLine}${regView.patternLine !== "" ? ` ${regView.patternLine}` : ""}`,
        place: `${pl.name} [${pl.id}]`,
        place_weather: `${plView.atLine}${plView.patternLine !== "" ? ` ${plView.patternLine}` : ""}`,
      });
      reply.data({ ambiguous: true, region: regView.data, place: plView.data });
      return undefined;
    }

    let target: { kind: "region"; id: string; name: string } | { kind: "place"; id: string; name: string } | null = null;
    if (regions.length === 1 && places.length === 0) target = { kind: "region", ...regions[0]! };
    else if (places.length === 1 && regions.length === 0) target = { kind: "place", ...places[0]! };
    else {
      const found = foundIn(r, "region", said, "point");
      if (isUnread(found)) return found;
      if (found.ref.startsWith("place:")) target = { kind: "place", id: found.id, name: found.name };
      else if (found.ref.startsWith("entity:") && kindIs(r.registry, r.world, own(r.state.world.entities, found.id)?.kind ?? "", "region")) {
        target = { kind: "region", id: found.id, name: found.name };
      } else {
        const regId = regionOf(r.ctx, placeOfEntity(r.state.world, found.id));
        if (regId !== null) target = { kind: "region", id: regId, name: own(r.state.world.entities, regId)?.name ?? regId };
        else return { line: "not_applicable", fields: { n: 1, op: "weather_read", code: "missing_region" } };
      }
    }

    const view = readWeatherTarget(r, target, targetClock);
    reply.line("weather_at", view.atFields);
    if (view.patternInfo !== null) reply.line("weather_pattern", view.patternInfo);
    else reply.line("weather_no_pattern", {});
    reply.data(view.data);
    return undefined;
  },
});

/**
 * Clears the weather: the hold lifts and the sky turns to the state the call gives. With none given, the
 * season's likeliest calm state is read from the climate's own table and recorded as filled in (assumed,
 * source default) in a change of its own; the effect itself picks nothing. A place's own weather is taken off.
 */
const weatherClear = writeTool({
  name: "weather_clear",
  family: FAMILY,
  lane: "engine",
  properties: { region: TEXT, state: TEXT },
  required: ["region"],
  example: { region: "Thornbury", source: { from: "prose", message: "m-0303" } },
  run(o) {
    const where = find(o, "region", "point");
    if (isUnread(where)) return where;
    const state = textArg(o.args, "state") ?? "";
    const w = o.draft.w;
    const found = weatherTarget(w.ctx, where.id);
    const placeOwn = found.place !== null && own(w.ctx.world.places, found.place)?.fields.weather !== undefined;
    const from = w.events.length;
    const refused = effectChange(o, { type: "weather.clear", args: { region: where.id, ...(state !== "" ? { state } : {}) } });
    if (refused !== null) {
      if (!isAlready(refused.code)) return notApplicable(o, refused.code);
      o.reply.line("already_so", { n: o.n, op: o.op, what: named(o.reading, where.id) });
    } else if (state !== "") {
      if (!found.states.some((s) => s.id === state)) o.reply.report("weather_state_unlisted", { n: o.n, op: o.op, state, states: textOf(found.states.map((s) => `${s.label} [${s.id}]`)) });
    } else if (found.region !== null && !placeOwn) {
      const calm = calmStateOf(w.ctx, found.region);
      if (calm !== undefined) {
        const bad = o.draft.fillWith([{ type: "set", entity: found.region, field: "weather", value: calm }]);
        if (bad) return notApplicable(o, bad.code);
      }
    }
    o.draft.record(o.n, o.op, "engine", o.prov, from);
    return undefined;
  },
});

/**
 * Someone's day (today's `time_day`), as the GM's view of their routine lays it (`routineGmView`):
 * each block with when it runs, what it is, where, the kind of time it is and where it comes from
 * (a block of their routine, a schedule, a plan, an agenda, an invitation).
 */
const day = readTool({
  name: "time_day",
  family: FAMILY,
  replay: "safe",
  properties: { person: TEXT, day: WHOLE },
  required: ["person"],
  example: { person: "bram", day: 1 },
  read(r, args, reply) {
    const who = foundIn(r, "person", args.person, "person");
    if (isUnread(who)) return who;
    const offset = typeof args.day === "number" ? args.day : 0;
    const cal = calendarOf(r.world);
    const index = dateAt(cal, r.state.world.clock).dayIndex + offset;
    const blocks = routineGmView(r.ctx, who.id, index).day.blocks.map((b) => ({ from: b.from, to: b.to, label: b.label, activity: b.activity, place: b.place === null ? null : `${r.nameOf(b.place)} [${b.place}]`, kind: b.kind, reasons: b.reasons, origin: b.origin }) as unknown as JsonObject);
    // A day of a clock nobody set has no date to show (a chat with no world): the day is left out.
    const person = `${who.name} [${who.id}]`;
    reply.data(clockRecorded(r.state) ? { person, day: formatClock(cal, clockAt(cal, index, 0)).split(",")[0] ?? "", blocks } : { person, blocks });
    return undefined;
  },
});

/** The family's tools, as RPH's search finds them. */
export const TIME_TOOLS = [writeTool(routine), writeTool(weatherSet), weatherRead, weatherClear, day];
