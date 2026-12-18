// A skip of time the player asked for from a sheet (the palette's Timelapse, the HUD's), carried out by `pass_time`, the one operation that
// moves the clock: its `target` is the sheet's own (`{type: "shift"}`, `{type: "day_part", dayPart}`), its `routine` is Follow my routine, and
// its `interrupts` are what the player set to stop a skip, class by class. The sheet's press reaches the Author as the span it goes
// (`timelapseOperation`); a `pass_time` that names the player as its source reads the rest, what stops the skip and whether their routine
// runs, from the press the turn was told (`withPress`), and `act` with the timelapse action reads the press's own values to the same place
// (`ops-act.ts`): one road.
//
// What a stop and a held routine can mean depends on how far the skip is run (`step`). Run on the world's own records alone (`books`, the
// default), nothing steps a person or raises an interrupt as it goes, so what the player can stop for is the part of what falls due that has
// a class: an arrival (`arrival`), a need reaching its line (`needs`) and a change in the weather (`weather`). Run by the engine's whole step
// (`world`), the engine raises its own interrupts as it goes too, and stops at the first of a class set to stop; a press may ask for it.

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { clockPlus, MINUTES_PER_DAY } from "../engine/calendar";
import { interruptPolicy } from "../engine/simulate";
import { TIMELAPSE_ACTION } from "../engine/turn";
import { DEFAULT_HORIZON, parseOverrides, parseTarget, resolveTarget } from "../engine/time";
import { INTERRUPT_CLASSES, type InterruptClass, type InterruptPolicy } from "../shared/ids";
import { isRecord } from "../shared/json";
import type { DueItem } from "./kit";
import { isUnread, notAs, type OpContext, type Unread } from "./ops";

/** The arguments of `pass_time` that only a skip the player asked for gives: where it goes, whether their routine runs, what stops it. */
export const PRESS_ARGS = ["target", "routine", "interrupts"] as const;

/** The class of interrupt a thing that falls due is, for those that have one; none for the rest. */
const CLASS_OF_KIND: Readonly<Record<string, InterruptClass>> = { arrival: "arrival", need: "needs", weather: "weather" };

/** The kinds of what falls due that are where a person's routine puts them or what it has them doing: the player's character's are held back when they hold their routine. */
const ROUTINE_KINDS: ReadonlySet<string> = new Set(["place", "activity"]);

/** Where a sheet's press goes, as `pass_time` reads it: a duration as its minutes, any other target as it is, and what `pass_time` reads for itself (`minutes`, `until`, `for`…) as it is, the way an Author may have put the span. */
function spanOf(values: JsonObject): JsonObject {
  const out: JsonObject = {};
  const said = values.target;
  const target = parseTarget(said);
  if (target?.type === "duration") out.minutes = target.minutes;
  else if (said !== undefined && said !== null) out.target = target === null ? said : { ...target };
  for (const field of ["minutes", "seconds", "rounds", "for", "until", "at"]) if (values[field] !== undefined && out[field] === undefined) out[field] = values[field];
  return out;
}

/** What a sheet's press sets for its skip, as `pass_time` reads it: what stops it as `interrupts` (always given, which is what has the skip stop where the player set it to), Follow my routine as `routine`, and how far it is run as `step`, where the press asks. */
function stopsOf(values: JsonObject): JsonObject {
  const stops = values.interrupts ?? values.overrides;
  const out: JsonObject = { interrupts: isRecord(stops) ? (stops as JsonObject) : stops === undefined || stops === null ? {} : stops };
  const routine = values.routine ?? values.followRoutine;
  if (routine !== undefined && routine !== null) out.routine = routine;
  if (values.step !== undefined && values.step !== null) out.step = values.step;
  return out;
}

/**
 * The arguments of `pass_time` that carry out a timelapse as a sheet presses it (`target`, `overrides`, `followRoutine`, `label`): where it
 * goes (`spanOf`) and what it sets for the skip (`stopsOf`); the label is only the press's own name for itself.
 */
export function timelapsePass(values: JsonObject): JsonObject {
  return { ...spanOf(values), ...stopsOf(values) };
}

/**
 * The `pass_time` operation the Author is told to send for a press of a skip of time (the notices part's `panel_request`): where the press
 * goes, from the player. What stops it and whether their routine runs, `pass_time` reads from the press itself (`withPress`). None for a
 * press of any other action.
 */
export function timelapseOperation(action: string | null, values: JsonObject): JsonObject | null {
  return action === TIMELAPSE_ACTION ? { op: "pass_time", ...spanOf(values), source: { from: "player" } } : null;
}

/**
 * The operation as `pass_time` reads it: where it names the player as its source and the turn was told a press of a skip of time, what
 * the newest such press set for the skip (`interrupts`, `routine`, `step`), each where the call gives none of its own; else as it was sent.
 */
export function withPress(o: OpContext): OpContext {
  const turn = o.call.scope.turn;
  if (o.prov.source?.from !== "player" || turn === undefined || o.call.deps.presses === undefined) return o;
  const press = o.call.deps.presses(o.call.scope.user, turn).findLast((p) => p.action?.toLowerCase() === TIMELAPSE_ACTION);
  if (press === undefined) return o;
  const own = stopsOf(press.values);
  const args: JsonObject = { ...o.args };
  for (const field of ["interrupts", "routine", "step"]) if ((args[field] === undefined || args[field] === null) && own[field] !== undefined) args[field] = own[field];
  return { ...o, args };
}

/** Where a sheet's target lands: the clock reading, and for the next interruption the thing that the skip goes to. */
export interface Landing {
  to: number;
  item?: DueItem;
}

/**
 * Where a sheet's target lands, by the engine's own reading of a target (`resolveTarget`): each lands on its own time or is answered as it
 * cannot be, none on a bound. The next interruption is as far as the first thing of a class the player set to stop a skip falls due, over the
 * engine's horizon, by their own settings where the call gives none; where nothing of the kind falls due there, there is none to skip to and
 * the clock stands. A target this build cannot run or one that names no time is answered as such.
 */
export function readTarget(o: OpContext, said: JsonValue, at: string | null): Landing | Unread {
  const target = parseTarget(said);
  // A stage is reached by the story's own record of it, which nothing runs here.
  if (target === null || target.type === "stage") return notAs(o, "target", said, "timelapse_target");
  const now = o.draft.w.state.clock;
  if (target.type === "duration") return { to: clockPlus(now, target.minutes) };
  if (target.type === "interrupt") {
    const given = readInterrupts(o);
    if (isUnread(given)) return given;
    const item = firstStop(o, given ?? interruptPolicy(o.draft.w.state, {}), { from: now, to: clockPlus(now, DEFAULT_HORIZON) }, at);
    return item === undefined ? { line: "time_no_interruption", fields: { n: o.n, op: o.op, field: "target", value: JSON.stringify(said), days: DEFAULT_HORIZON / MINUTES_PER_DAY } } : { to: item.at, item };
  }
  const resolved = resolveTarget(o.reading.registry, o.draft.w.world, o.draft.w.state, target);
  if ("code" in resolved) {
    o.draft.note(resolved);
    return { line: "not_applicable", fields: { n: o.n, op: o.op, code: resolved.code } };
  }
  // The target as far as it lies: a skip here is not run in steps, so the rest of the way is not left for a Continue.
  return { to: resolved.goal ?? resolved.to };
}

/** What the player set to stop a skip, class by class, over their own settings; none where the call gives no `interrupts`. */
export function readInterrupts(o: OpContext): Record<InterruptClass, InterruptPolicy> | Unread | undefined {
  const said = o.args.interrupts;
  if (said === undefined || said === null) return undefined;
  const given = isRecord(said) ? (said as JsonObject) : null;
  const known = (c: string): c is InterruptClass => (INTERRUPT_CLASSES as readonly string[]).includes(c);
  if (given === null || Object.entries(given).some(([c, p]) => !known(c) || (p !== "stop" && p !== "note" && p !== "ignore"))) return notAs(o, "interrupts", said, "interrupts");
  return interruptPolicy(o.draft.w.state, parseOverrides(given));
}

/** Whether the player's character holds their routine for the skip (`routine` false) or it runs as time passes: the default. */
export function readRoutine(o: OpContext): boolean | Unread | undefined {
  const said = o.args.routine;
  if (said === undefined || said === null || said === "") return undefined;
  return said === true || said === "true" ? true : said === false || said === "false" ? false : notAs(o, "routine", said, "yes_no");
}

/** How far a span is run: on the world's own records alone (`books`, the default) or by the engine's whole step (`world`). */
export type Step = "books" | "world";

/** How far the call asks a span to be run (`step`): `books` where it says nothing. */
export function readStep(o: OpContext): Step | Unread {
  const said = o.args.step;
  if (said === undefined || said === null || said === "") return "books";
  return said === "books" || said === "world" ? said : notAs(o, "step", said, "step");
}

/**
 * The first thing in the span, soonest first, of a class the player set to stop a skip, where the player's character is (or at `at`, the part
 * of the tree the call names); none where nothing of that class falls due in it. It is looked for in the whole of what falls due, never in an
 * answer's listing, which the `dueItems` setting cuts: a week at a time, so a long skip that stops early makes no more of the list than that.
 */
export function firstStop(o: OpContext, policy: Readonly<Record<InterruptClass, InterruptPolicy>>, span: { from: number; to: number }, at: string | null): DueItem | undefined {
  if (!INTERRUPT_CLASSES.some((c) => policy[c] === "stop")) return undefined;
  for (let from = span.from; from < span.to; from += DEFAULT_HORIZON) {
    const to = Math.min(span.to, from + DEFAULT_HORIZON);
    const found = o.call.deps.due.due(o.reading.state, { from, to }, at, Number.POSITIVE_INFINITY).items.find((item) => {
      const cls = CLASS_OF_KIND[item.kind];
      return cls !== undefined && policy[cls] === "stop" && item.at > from && item.at <= to;
    });
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The class of interrupt a thing that falls due is; none for one that has none. */
export function classOf(item: DueItem): InterruptClass | undefined {
  return CLASS_OF_KIND[item.kind];
}

/**
 * What a skip lists of what fell due: not what the player set to be ignored, and, where they hold their routine, not where their own routine
 * would put them or what it would have them doing.
 */
export function listedOf(items: readonly DueItem[], policy: Readonly<Record<InterruptClass, InterruptPolicy>> | undefined, routine: boolean | undefined, pov: string): DueItem[] {
  return items.filter((item) => {
    const cls = CLASS_OF_KIND[item.kind];
    if (policy !== undefined && cls !== undefined && policy[cls] === "ignore") return false;
    return !(routine === false && ROUTINE_KINDS.has(item.kind) && item.who?.includes(pov) === true);
  });
}
