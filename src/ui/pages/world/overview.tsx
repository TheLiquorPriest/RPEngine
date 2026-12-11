// The World page's Overview (plan §6.9, §14): the chat's world state as the Author is given it at a turn or at
// the chat's head, drawn as interface and never as the layout's text. The route gives each section as lines,
// each with its kind and the values its layout words it with; every kind of line is a row drawn here from those
// fields, and a kind this page has no row for is drawn plainly from its fields, never left out. Above them stand
// what the chat's clock and sky say and where the scene is, then Here (who is at hand and what they hold), what
// is above it, what is due ahead and what fell due, what is open, what changed last turn (each level it
// touched opens in the tree), and what is not yet sure, sourced or applied; the rest of the world in outline
// is kept closed. It reads everything, secrets included.

import { type ComponentChildren, Fragment } from "preact";
import { useState } from "preact/hooks";
import type { BuildFurtherPlaceShown, CheckBooksReply, FactSource, JsonValue, TurnId, WorldOverviewReply, WorldPromiseShown, WorldStateLine, WorldStateSections } from "../../../shared/api";
import { Badge, Banner, Button, Disclosure, Pre } from "../../../frontend/components";
import { useApp, useNow } from "../../app";
import { SOURCE_WORDS } from "../../marks";
import { useRead } from "../../reading";
import { counted, duration, errorWords, num } from "../../words";
import { leavePlaceBuildFurther, readBuildFurther, readOverview, readWorldPromises, startCheckBooks, startDeliverPromises, startPlaceBuildFurther } from "./read";

type Fields = WorldStateLine["fields"];
type Plain = { [key: string]: JsonValue };

const isObject = (v: JsonValue | undefined): v is Plain => typeof v === "object" && v !== null && !Array.isArray(v);

/** A field that holds words or a number, as words; null where it holds neither. */
export function text(fields: Fields, key: string): string | null {
  const v = fields[key];
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : null;
}

const whole = (fields: Fields, key: string): number | null => (typeof fields[key] === "number" ? (fields[key] as number) : null);
const on = (fields: Fields, key: string): boolean => fields[key] === true;

/** The words a kind of line goes by when this page has none for it: "changed_his" is "changed his". */
export function kindWords(kind: string): string {
  return kind.replace(/_/g, " ");
}

/** Any recorded value as one plain line: words as they are, a list joined, a thing with parts as `key: value` pairs; the layout's wrappers (`names`, `list`, `pieces`) opened. */
export function plain(v: JsonValue | undefined): string {
  if (v === undefined || v === null) return "none";
  if (typeof v === "string") return v;
  if (typeof v !== "object") return String(v);
  if (Array.isArray(v)) return v.map(plain).join(", ");
  const entries = Object.entries(v);
  const only = entries.length === 1 ? entries[0] : undefined;
  if (only !== undefined && (only[0] === "names" || only[0] === "list")) return plain(only[1]);
  if (typeof v.kind === "string" && isObject(v.fields)) return `${kindWords(v.kind)}: ${Object.entries(v.fields).map(([k, x]) => `${k} ${plain(x)}`).join(", ")}`;
  if (only !== undefined && only[0] === "pieces") return plain(only[1]);
  return entries.map(([k, x]) => `${k}: ${plain(x)}`).join("; ");
}

/** The names a layout wraps in a field (`{ names: [...] }`, `{ list: [...] }`). */
function listed(fields: Fields, key: string): string[] {
  const v = fields[key];
  if (!isObject(v)) return [];
  const inner = v.names ?? v.list;
  return Array.isArray(inner) ? inner.map(plain) : [];
}

/** The refs a line carries beside the names under `key` (`touched.refs`), in the names' order. */
function refsOf(fields: Fields, key: string): string[] {
  const v = fields[key];
  return isObject(v) && Array.isArray(v.refs) ? v.refs.map(plain) : [];
}

/** How long a number of minutes of story time is, in the largest two units it holds. */
export function minutesWords(minutes: number): string {
  if (minutes < 60) return counted(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 === 0 ? counted(hours, "hour") : `${counted(hours, "hour")} ${counted(minutes % 60, "minute")}`;
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? counted(days, "day") : `${counted(days, "day")} ${counted(hours % 24, "hour")}`;
}

/** Where a recorded value comes from, as the lines of the world state carry it: how exact and sure, from where, and the turn that wrote it. */
function markBits(fields: Fields): string[] {
  const bits: string[] = [];
  const precision = text(fields, "precision");
  const standing = text(fields, "standing");
  const source = text(fields, "source");
  if (precision !== null) bits.push(precision);
  if (standing !== null) bits.push(standing);
  if (source !== null) bits.push(Object.hasOwn(SOURCE_WORDS, source) ? SOURCE_WORDS[source as FactSource] : source);
  const turn = text(fields, "turn");
  if (turn !== null) bits.push(`turn ${turn}`);
  return bits;
}

const CLOCK_WORDS: Readonly<Record<string, string>> = { clock_paused: "the clock paused for this scene", clock_resumed: "the clock running again" };

/** What a change did to the clock's pause, in words; empty for a change that did not. */
function clockWords(fields: Fields): string | null {
  const clock = fields.clock;
  const pieces = isObject(clock) && Array.isArray(clock.pieces) ? clock.pieces : [];
  const said = pieces.flatMap((piece) => (isObject(piece) && typeof piece.kind === "string" ? [Object.hasOwn(CLOCK_WORDS, piece.kind) ? (CLOCK_WORDS[piece.kind] as string) : kindWords(piece.kind)] : []));
  return said.length === 0 ? null : said.join(", ");
}

/** A level's counts and notes, as its line carries them: people, things, places, groups, records, what is open and due, when it last changed. */
function reflectionWords(fields: Fields): string[] {
  const r = fields.reflection;
  const pieces = isObject(r) && Array.isArray(r.pieces) ? r.pieces : [];
  return pieces.flatMap((piece) => {
    if (!isObject(piece) || typeof piece.kind !== "string") return [];
    const f: Fields = isObject(piece.fields) ? piece.fields : {};
    const n = whole(f, "n") ?? 0;
    switch (piece.kind) {
      case "reflection_people": {
        const notable = listed(f, "notable");
        return [`${counted(n, "person", "people")}${notable.length === 0 ? "" : ` (${notable.join(", ")})`}`];
      }
      case "reflection_things":
        return [counted(n, "thing")];
      case "reflection_places":
        return [counted(n, "place")];
      case "reflection_groups":
        return [counted(n, "group")];
      case "reflection_records":
        return [counted(n, "record")];
      case "reflection_open":
        return [`${n} open`];
      case "reflection_due":
        return [`${whole(f, "n") === null ? "more than one due" : `${n} due`}, the soonest in ${minutesWords(whole(f, "after") ?? 0)}${text(f, "kind") === null ? "" : ` (${text(f, "kind")})`}`];
      case "reflection_changed":
        return [`last changed on turn ${text(f, "turn") ?? "?"}`];
      case "reflection_note":
        return [`note: ${text(f, "text") ?? ""}`];
      default:
        return [`${kindWords(piece.kind)}: ${Object.entries(f).map(([k, x]) => `${k} ${plain(x)}`).join(", ")}`];
    }
  });
}

/** A line and the lines nested under it (the ones that follow it and stand deeper). */
export interface Nested {
  line: WorldStateLine;
  kids: Nested[];
}

/** The lines of a section as a tree by their depth: a level's values and the levels in it stand under its own line. */
export function nest(lines: readonly WorldStateLine[]): Nested[] {
  const roots: Nested[] = [];
  const stack: Nested[] = [];
  for (const line of lines) {
    const node: Nested = { line, kids: [] };
    while (stack.length > 0 && (stack[stack.length - 1] as Nested).line.depth >= line.depth) stack.pop();
    const parent = stack[stack.length - 1];
    (parent === undefined ? roots : parent.kids).push(node);
    stack.push(node);
  }
  return roots;
}

/** What a row can send the page to. */
export interface OverviewActions {
  /** Opens a level of the world, by its ref, in the tree. */
  onLevel(ref: string): void;
  /** Opens a level's detail, by its ref. */
  onDetails(ref: string): void;
  /** Opens a quest, by its id. */
  onQuest(id: string): void;
}

const LEVEL_TITLES: Readonly<Record<string, string>> = { level_world: "The world", level_place: "A place", level_groups: "Groups", level_elsewhere: "Elsewhere" };
const LEVEL_BADGES: Readonly<Record<string, string>> = { level_world: "World", level_place: "Place" };
const PLACE_LABELS_FIRST = ["value", "name", "text", "audience", "light", "to", "state"] as const;

/** One value of a level: its key, what it says, where it comes from and what wrote it. */
function ValueLine(props: { fields: Fields }) {
  const f = props.fields;
  const key = text(f, "key") ?? "";
  const from = f.from;
  const origin = [text(f, "system") === null ? null : `kept by the ${text(f, "system")} system`, isObject(from) ? (from.world === true ? "from the world" : `from ${plain(from.name ?? from.ref)}`) : null].filter((w): w is string => w !== null);
  const how = [
    origin.join(", "),
    on(f, "paused") ? "the clock is paused for this scene" : "",
    markBits(f).join(", "),
    whole(f, "facts") === null ? "" : `${counted(whole(f, "facts") ?? 0, "fact")} beside it`,
  ].filter((w) => w !== "");
  return (
    <p class="rpe-line" data-line="value" data-key={key}>
      <span class="rpe-strong">{key}</span>: {f.value === undefined ? "none" : plain(f.value)}
      {how.length === 0 ? null : <span class="rpe-meta"> ({how.join("; ")})</span>}
    </p>
  );
}

/** A plain statement about a level, with how exact and sure it is. */
function FactRow(props: { fields: Fields; kind: string; at?: string | null }) {
  const f = props.fields;
  const by = text(f, "by");
  return (
    <p class="rpe-line" data-line={props.kind}>
      <Badge tone="gm">fact</Badge> {props.at === null || props.at === undefined ? "" : `${props.at}: `}
      {text(f, "key")}: “{plain(f.value)}” <span class="rpe-meta">({[...markBits(f), ...(by === null ? [] : [`by ${by}`])].join(", ")})</span>
    </p>
  );
}

/** One of a place's own lines (since when it stands, its features, its access, its ways): its label, what it holds, and the rest as a note. */
function PlaceRow(props: { kind: string; fields: Fields }) {
  const { kind, fields } = props;
  const label = kindWords(kind.replace(/^place_/, ""));
  if (kind === "place_none") return <p class="rpe-meta" data-line={kind}>{`No ${text(fields, "part") ?? label} is recorded.`}</p>;
  if (kind === "place_more") return <p class="rpe-meta" data-line={kind}>{`${counted(whole(fields, "n") ?? 0, "more")} of its ${text(fields, "part") ?? "lines"} are not shown here.`}</p>;
  const main = PLACE_LABELS_FIRST.find((k) => fields[k] !== undefined);
  const rest = Object.entries(fields).filter(([k]) => k !== main && k !== "id");
  return (
    <p class="rpe-line" data-line={kind}>
      <span class="rpe-strong">{label}</span>: {main === undefined ? "" : plain(fields[main])}
      {rest.length === 0 ? null : <span class="rpe-meta"> ({rest.map(([k, x]) => `${k} ${plain(x)}`).join("; ")})</span>}
    </p>
  );
}

/** A line of the tidy's: what it would do, in words, for each operation it would make. */
function fixWords(piece: JsonValue): string {
  if (!isObject(piece) || typeof piece.kind !== "string") return plain(piece);
  const f: Fields = isObject(piece.fields) ? piece.fields : {};
  const at = (k: string): string => plain(f[k]);
  switch (piece.kind) {
    case "fix_move":
      return `move ${at("item")} to ${at("to")}`;
    case "fix_wear":
      return `take ${at("item")} off ${at("who")}`;
    case "fix_label":
      return `mark ${at("item")} as ${at("size")}`;
    case "fix_own":
      return `give ${at("item")} back to its owner ${at("owner")}`;
    case "fix_grant":
      return `let ${at("who")} hold ${at("item")}`;
    case "fix_merge":
      return `merge ${at("drop")} into ${at("keep")}`;
    default:
      return plain(piece);
  }
}

/** The turn a change stands at: its number, or that it was placed between turns. */
function turnBit(fields: Fields): string | null {
  return on(fields, "between") ? "between turns" : text(fields, "turn") === null ? null : `turn ${text(fields, "turn")}`;
}

/** The levels a line names, each opening that level in the tree by the ref the line carries beside its name (`refs`, in the names' order). */
function Names(props: { names: readonly string[]; refs: readonly string[]; actions: OverviewActions }) {
  return (
    <>
      {props.names.map((name, i) => {
        const ref = props.refs[i];
        return (
          <Fragment key={name}>
            {i === 0 ? "" : ", "}
            {ref === undefined ? (
              name
            ) : (
              <Button size="sm" variant="ghost" onClick={() => props.actions.onLevel(ref)}>
                {name}
              </Button>
            )}
          </Fragment>
        );
      })}
    </>
  );
}

/** What one line of the world state says, other than a level's own line: a row for each kind this page knows, and the fields plainly for one it does not. */
function Leaf(props: { line: WorldStateLine; actions: OverviewActions }) {
  const { line, actions } = props;
  const f = line.fields;
  const kind = line.kind;
  switch (kind) {
    case "value":
      return <ValueLine fields={f} />;
    case "fact":
      return <FactRow fields={f} kind={kind} />;
    case "map":
      return <Pre text={text(f, "text") ?? ""} />;
    case "horizon_words":
      return <p class="rpe-line" data-line={kind}>{`“${text(f, "text") ?? ""}” is on the horizon in the Author's own words; nothing in the world is called that.`}</p>;
    case "horizon_none":
      return <p class="rpe-meta" data-line={kind}>Nothing is at hand: no place, person or thing is on the horizon.</p>;
    case "on_the_way": {
      const after = whole(f, "after");
      return <p class="rpe-line" data-line={kind}>{`${text(f, "who") ?? ""} is on the way to ${text(f, "to") ?? ""}${after === null ? "" : `, arriving in ${minutesWords(after)}`}.`}</p>;
    }
    case "due_scene":
    case "due_around":
    case "due_beyond":
      return <span class="rpe-caption" data-line={kind}>{kind === "due_scene" ? "In the scene" : kind === "due_around" ? "In the places beside it" : "Elsewhere"}</span>;
    case "due_none":
      return <p class="rpe-meta" data-line={kind}>{`Nothing is due in the next ${minutesWords(whole(f, "minutes") ?? 0)} of story time.`}</p>;
    case "due":
    case "fell_due": {
      const after = whole(f, kind === "due" ? "after" : "ago");
      const when = text(f, "when") ?? (after === null ? null : kind === "due" ? `in ${minutesWords(after)}` : `${minutesWords(after)} ago`);
      const bits = [when, text(f, "where") === null ? null : `at ${text(f, "where")}`, text(f, "who")].filter((w): w is string => w !== null);
      return (
        <p class="rpe-line" data-line={kind}>
          <Badge>{text(f, "kind") ?? kindWords(kind)}</Badge> {f.what === undefined ? "" : plain(f.what)}
          {bits.length === 0 ? null : <span class="rpe-meta"> ({bits.join(" · ")})</span>}
        </p>
      );
    }
    case "fell_left": {
      const left = whole(f, "left") ?? 0;
      return <p class="rpe-meta" data-line={kind}>{`${left} of the ${whole(f, "total") ?? left} that fell due ${on(f, "one") ? "has" : "have"} no change recorded for ${on(f, "one") ? "it" : "them"}:`}</p>;
    }
    case "quest": {
      const id = text(f, "id");
      const way = f.way;
      const bits = [text(f, "stage"), text(f, "owner") === null ? null : `${text(f, "owner")}'s`].filter((w): w is string => w !== null);
      return (
        <div class="lre-stack" data-line={kind}>
          <div class="lre-spread">
            <p class="rpe-line">
              <Badge>{text(f, "kind") ?? "quest"}</Badge> <span class="rpe-strong">{text(f, "label") ?? id ?? ""}</span>
              {bits.length === 0 ? null : `: ${bits.join(", ")}`}
              {markBits(f).length === 0 ? null : <span class="rpe-meta"> ({markBits(f).join(", ")})</span>}
            </p>
            {id === null ? null : (
              <Button size="sm" variant="ghost" onClick={() => actions.onQuest(id)}>
                Quest
              </Button>
            )}
          </div>
          {isObject(way) ? <p class="rpe-meta">{`${way.fails === true ? "It fails here by its own condition" : "What moves it on"} to ${plain(way.to)}${way.fails === true ? "" : " has happened"}: nothing moves it but a call.`}</p> : null}
        </div>
      );
    }
    case "thread": {
      const names = listed(f, "names");
      const bits = [text(f, "state"), text(f, "stakes") === null ? null : `at stake: ${text(f, "stakes")}`, names.length === 0 ? null : names.join(", ")].filter((w): w is string => w !== null);
      return (
        <p class="rpe-line" data-line={kind}>
          <Badge>{text(f, "kind") ?? "thread"}</Badge> {text(f, "text") ?? text(f, "id") ?? ""} {on(f, "hot") ? <Badge tone="warn">hot</Badge> : null}
          {bits.length === 0 ? null : <span class="rpe-meta"> ({bits.join(" · ")})</span>}
        </p>
      );
    }
    case "changed":
    case "changed_his":
    case "changed_none": {
      const lane = `${text(f, "lane") ?? ""} lane`;
      if (kind === "changed_none") return <p class="rpe-meta" data-line={kind}>{`${lane}: nothing changed.`}</p>;
      const n = whole(f, "n") ?? 0;
      const ops = listed(f, "ops");
      const touched = listed(f, "touched");
      const by = listed(f, "by");
      const clock = clockWords(f);
      const unapplied = whole(f, "unapplied");
      return (
        <p class="rpe-line" data-line={kind}>
          {kind === "changed_his" ? (
            <>
              <Badge tone="gm">yours</Badge>{" "}
            </>
          ) : null}
          <span class="rpe-strong">{lane}</span>: {counted(n, "change")}
          {kind === "changed_his" ? " of your own" : ""}
          {ops.length === 0 ? null : <span class="rpe-meta"> ({ops.join(", ")})</span>}
          {clock === null ? null : <span class="rpe-meta"> ({clock})</span>}
          {touched.length === 0 ? null : (
            <>
              {", to "}
              <Names names={touched} refs={refsOf(f, "touched")} actions={actions} />
            </>
          )}
          {by.length === 0 ? "" : `, by ${by.join(", ")}`}
          {unapplied === null ? "" : `; ${unapplied} did not apply`}
        </p>
      );
    }
    case "unsettled_fact":
      return <FactRow fields={f} kind={kind} at={text(f, "at")} />;
    case "unsettled_value":
      return (
        <p class="rpe-line" data-line={kind}>
          <Badge>value</Badge> {text(f, "at")}: {text(f, "key")}: {f.value === undefined ? "none" : plain(f.value)} <span class="rpe-meta">({markBits(f).join(", ")})</span>
        </p>
      );
    case "unsettled_change":
    case "unsettled_stopped": {
      const stopped = kind === "unsettled_stopped";
      const clock = clockWords(f);
      const about = listed(f, "about");
      const bits = [
        turnBit(f),
        text(f, "by") === null ? null : `by ${text(f, "by")}`,
        about.length === 0 ? null : `about ${about.join(", ")}`,
        !stopped && f.applied === false ? "not applied" : null,
      ].filter((w): w is string => w !== null);
      const reports = Array.isArray(f.codes) ? f.codes.map(plain) : [];
      return (
        <p class="rpe-line" data-line={kind}>
          <Badge tone={stopped ? "warn" : "neutral"}>{stopped ? "no longer applies" : "change"}</Badge> {clock ?? text(f, "op")}
          {bits.length === 0 ? null : <span class="rpe-meta"> ({bits.join(", ")})</span>}
          {reports.length === 0 ? null : `: ${reports.join(", ")}`}
          {clock === null && f.value !== undefined ? <span class="rpe-meta">{` — ${plain(f.value)}`}</span> : null}
        </p>
      );
    }
    case "unsettled_hold": {
      const fix = f.fix;
      const pieces = isObject(fix) && Array.isArray(fix.pieces) ? fix.pieces : [];
      return (
        <p class="rpe-line" data-line={kind}>
          <Badge tone="warn">{text(f, "kind") ?? "hold"}</Badge> {listed(f, "things").join(", ")}
          {pieces.length === 0 ? null : <span class="rpe-meta">{`; the tidy would ${pieces.map(fixWords).join(", ")}`}</span>}
        </p>
      );
    }
    case "realism": {
      const levels = Object.entries(f).filter(([k, x]) => typeof x === "number" && k !== "turn");
      return (
        <p class="rpe-line" data-line={kind}>
          <span class="rpe-strong">Realism</span>: {text(f, "preset")}
          {text(f, "standing") === null ? null : <span class="rpe-meta"> ({text(f, "standing")}: the shipped defaults, which nobody chose)</span>}
          <span class="rpe-meta">{levels.length === 0 ? "" : ` · ${levels.map(([k, x]) => `${k} ${plain(x)}`).join(" · ")}`}</span>
        </p>
      );
    }
    case "left_out":
      return <p class="rpe-meta" data-line={kind}>{`… and ${counted(whole(f, "n") ?? 0, "more")}, left out to keep the world state within its budget.`}</p>;
    case "left_out_uncounted":
      return <p class="rpe-meta" data-line={kind}>… and more, not counted, left out to keep the world state within its budget.</p>;
    case "folded":
      return <p class="rpe-meta" data-line={kind}>{`Holds ${text(f, "names") ?? "more"} — ${num(whole(f, "tokens") ?? 0)} tokens, not shown here.`}</p>;
    default:
      if (kind.startsWith("place_")) return <PlaceRow kind={kind} fields={f} />;
      // A kind this page has no row for: drawn plainly from its fields.
      return (
        <p class="rpe-line" data-line={kind} data-plain>
          <Badge>{kindWords(kind)}</Badge> {Object.entries(f).map(([k, x]) => `${k}: ${plain(x)}`).join(" · ")}
        </p>
      );
  }
}

/** A level's own line: its name and what it is, how it stands (worn, gone…), what is beneath it, and the way into the tree. */
function LevelHead(props: { line: WorldStateLine; actions: OverviewActions }) {
  const { line, actions } = props;
  const f = line.fields;
  const ref = text(f, "ref");
  const title = text(f, "name") ?? LEVEL_TITLES[line.kind] ?? text(f, "id") ?? kindWords(line.kind);
  const what = text(f, "what") ?? LEVEL_BADGES[line.kind] ?? null;
  const flags = [on(f, "worn") ? "worn" : null, on(f, "equipped") ? "equipped" : null, on(f, "on") ? "on it" : null].filter((w): w is string => w !== null);
  const beneath = reflectionWords(f);
  return (
    <div class="lre-stack" data-line={line.kind} data-ref={ref ?? undefined}>
      <div class="lre-spread">
        <span class="lre-inline rpe-wrap">
          <span class="rpe-strong">{title}</span>
          {what === null || what === title ? null : <Badge>{what}</Badge>}
          {flags.map((flag) => (
            <Badge key={flag}>{flag}</Badge>
          ))}
          {on(f, "gone") ? <Badge tone="warn">gone</Badge> : null}
        </span>
        {ref === null ? null : (
          <span class="lre-inline rpe-wrap">
            <Button size="sm" variant="ghost" onClick={() => actions.onDetails(ref)}>
              Details
            </Button>
            <Button size="sm" variant="ghost" onClick={() => actions.onLevel(ref)}>
              In Tree
            </Button>
          </span>
        )}
      </div>
      {beneath.length === 0 ? null : <p class="rpe-meta">{beneath.join(" · ")}</p>}
    </div>
  );
}

const isLevel = (n: Nested): boolean => n.line.kind.startsWith("level_");

/** A line with what stands under it: a level's own values first, then the levels in it, indented. */
function StateRow(props: { node: Nested; actions: OverviewActions }) {
  const { node, actions } = props;
  const { line } = node;
  const level = isLevel(node);
  const own = level ? node.kids.filter((k) => !isLevel(k) && k.line.kind !== "folded") : [];
  const below = level ? node.kids.filter((k) => isLevel(k) || k.line.kind === "folded") : node.kids;
  return (
    <div class="lre-stack" data-row={line.kind}>
      {level ? <LevelHead line={line} actions={actions} /> : <Leaf line={line} actions={actions} />}
      {own.length === 0 ? null : (
        <div class="rpe-open lre-stack">
          {own.map((kid, i) => (
            <StateRow key={i} node={kid} actions={actions} />
          ))}
        </div>
      )}
      {below.length === 0 ? null : (
        <div class="rpe-children">
          {below.map((kid, i) => (
            <StateRow key={i} node={kid} actions={actions} />
          ))}
        </div>
      )}
    </div>
  );
}

/** A section's lines, drawn row by row. */
function Lines(props: { lines: readonly WorldStateLine[]; actions: OverviewActions }) {
  return (
    <div class="lre-stack">
      {nest(props.lines).map((node, i) => (
        <StateRow key={i} node={node} actions={props.actions} />
      ))}
    </div>
  );
}

/** A section of the world state: its title, and its lines, or that it holds nothing. */
function SectionBox(props: { id: string; title: string; lines: readonly WorldStateLine[] | undefined; actions: OverviewActions; empty?: string; more?: ComponentChildren }) {
  const { lines } = props;
  if (lines === undefined) return null;
  return (
    <section class="lre-section" data-section={props.id}>
      <div class="lre-section-head">
        <h3 class="lre-section-title">{props.title}</h3>
      </div>
      <div class="lre-section-body lre-stack">
        {lines.length === 0 ? <p class="rpe-meta">{props.empty ?? "Nothing."}</p> : <Lines lines={lines} actions={props.actions} />}
        {props.more}
      </div>
    </section>
  );
}

/** What the clock and the sky say, and where the scene is, found in the lines the world state gives: the scene's own place, then the places above it and the world. */
export interface Now {
  scene: { name: string; ref: string | null } | null;
  time: string | null;
  paused: boolean;
  weather: string | null;
}

/** The value a level's line holds under `key` (the lines that stand directly under it). */
function valueUnder(node: Nested, key: string): Fields | null {
  const found = node.kids.find((k) => k.line.kind === "value" && text(k.line.fields, "key") === key);
  return found === undefined ? null : found.line.fields;
}

export function nowOf(sections: WorldStateSections): Now | null {
  const horizon = nest(sections.horizon ?? []);
  const scene = horizon.find((n) => n.line.kind === "level_place");
  const levels = [...(scene === undefined ? [] : [scene]), ...nest(sections.above ?? []).filter((n) => n.line.kind === "level_place" || n.line.kind === "level_world")];
  const time = levels.map((n) => valueUnder(n, "time")).find((v) => v !== null) ?? null;
  const weather = levels.map((n) => valueUnder(n, "weather")).find((v) => v !== null) ?? null;
  if (scene === undefined && time === null && weather === null) return null;
  return {
    scene: scene === undefined ? null : { name: text(scene.line.fields, "name") ?? text(scene.line.fields, "id") ?? "", ref: text(scene.line.fields, "ref") },
    time: time === null ? null : plain(time.value),
    paused: time !== null && on(time, "paused"),
    weather: weather === null ? null : plain(weather.value),
  };
}

/** The clock, the sky and the scene's place, at the top of the Overview. */
function NowBlock(props: { now: Now; actions: OverviewActions }) {
  const { now } = props;
  const { scene } = now;
  return (
    <section class="lre-section" data-section="now">
      <div class="lre-section-head">
        <h3 class="lre-section-title">Now</h3>
      </div>
      <div class="lre-section-body lre-stack">
        {now.time === null ? null : (
          <p class="rpe-line" data-now="time">
            <span class="rpe-strong">{now.time}</span>
            {now.paused ? <span class="rpe-meta"> · the clock is paused for this scene</span> : null}
          </p>
        )}
        {now.weather === null ? null : (
          <p class="rpe-line" data-now="weather">
            Weather: {now.weather}
          </p>
        )}
        {scene === null ? null : (
          <div class="lre-spread" data-now="scene">
            <p class="rpe-line">Scene: {scene.name}</p>
            {scene.ref === null ? null : (
              <Button size="sm" variant="ghost" onClick={() => props.actions.onLevel(scene.ref as string)}>
                In Tree
              </Button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/** Why the world state has nothing to show, where it has not. */
export const MISSING_WORDS = {
  no_turn: "No turn of this chat has been played on RPE yet, so there is no world state to show.",
  no_layout: "The world state's layout is switched off for this chat, so it has no sections to show.",
} as const;

export interface OverviewViewProps extends OverviewActions {
  read: WorldOverviewReply | null;
  loading: boolean;
  /** RPE's refusal of the last read, in its words; null when it answered. */
  problem: string | null;
}

/** The Overview as drawn from one read of the world state. */
export function OverviewView(props: OverviewViewProps) {
  const { read } = props;
  const actions: OverviewActions = { onLevel: props.onLevel, onDetails: props.onDetails, onQuest: props.onQuest };
  const sections = read?.sections ?? {};
  const now = read === null ? null : nowOf(sections);
  return (
    <div class="lre-stack" data-view="overview">
      {props.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="The world state could not be read">
          <span>{props.problem}</span>
        </Banner>
      )}
      {read === null ? props.loading ? <p class="lre-muted rpe-line">Reading the world state…</p> : null : null}
      {read === null ? null : read.missing !== null ? (
        <p class="rpe-line" data-missing={read.missing}>
          {MISSING_WORDS[read.missing]}
        </p>
      ) : (
        <>
          <p class="rpe-meta" data-overview-turn>
            {read.head ? `At the chat's head, after turn ${read.n}.` : `As it stood after turn ${read.n}.`} {`The sections after Here took ${num(read.tokens)} of the ${num(read.budget)} tokens they may.`}
          </p>
          {read.sinceEdits > 0 ? (
            <p class="rpe-line" data-since-edits>
              <Badge tone="gm">yours</Badge> {`${counted(read.sinceEdits, "edit")} of yours since turn ${read.n}`}
            </p>
          ) : null}
          {now === null ? null : <NowBlock now={now} actions={actions} />}
          <SectionBox id="here" title="Here" lines={sections.horizon === undefined && sections.around === undefined ? undefined : (sections.horizon ?? [])} actions={actions} empty="Nothing is at hand." more={sections.around === undefined || sections.around.length === 0 ? null : <div class="lre-stack" data-around><span class="rpe-caption">Beside it</span><Lines lines={sections.around} actions={actions} /></div>} />
          <SectionBox id="above" title="Above" lines={sections.above} actions={actions} />
          <SectionBox id="due" title="Due ahead" lines={sections.due} actions={actions} empty="Nothing is due in the time ahead." />
          <SectionBox id="passed" title="Fell due" lines={sections.passed} actions={actions} empty="Nothing fell due as the clock moved." />
          <SectionBox id="open" title="Open" lines={sections.open} actions={actions} empty="Nothing is open here." />
          <SectionBox id="changed" title="Changed last turn" lines={sections.changed} actions={actions} />
          <SectionBox id="unsettled" title="Unsettled" lines={sections.unsettled} actions={actions} empty="Nothing is waiting to be settled." />
          {sections.outline === undefined ? null : (
            <section class="lre-section" data-section="outline">
              <Disclosure summary="The rest of the world, in outline">
                <Lines lines={sections.outline} actions={actions} />
              </Disclosure>
            </section>
          )}
        </>
      )}
    </div>
  );
}

/** What the World page's Check the books press says it does (`4.01-tasks.md` §5.4). */
export const CHECK_BOOKS_ABOUT = "The Clerk goes over each party's postings against the story and proposes each correction. Nothing is posted without your yes.";

/** The World page's Check the books press: starts the Clerk job (`for: "books"`, tied to no turn) and shows its status. */
export function CheckBooksControl(props: { busy: boolean; started: CheckBooksReply | null; problem: string | null; onStart(): void }) {
  return (
    <section class="lre-section" data-section="check-books">
      <div class="lre-section-head">
        <h3 class="lre-section-title">Books</h3>
        <Button size="sm" variant="secondary" disabled={props.busy} onClick={props.onStart}>
          {props.busy ? "Starting…" : "Check the books"}
        </Button>
      </div>
      <div class="lre-section-body lre-stack">
        <p class="rpe-meta">{CHECK_BOOKS_ABOUT}</p>
        {props.problem === null ? null : (
          <Banner tone="neg" icon="alert" title="The books could not be checked">
            <span>{props.problem}</span>
          </Banner>
        )}
        {props.started === null ? null : (
          <p class="rpe-line" data-check-books-job={props.started.job.id}>
            Clerk job {props.started.job.id} started ({props.started.job.state}).
          </p>
        )}
      </div>
    </section>
  );
}

/** Wired Check the books section for a chat's World page Overview. */
export function CheckBooksSection(props: { chat: string }) {
  const app = useApp();
  const [busy, setBusy] = useState(false);
  const [started, setStarted] = useState<CheckBooksReply | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const onStart = (): void => {
    setBusy(true);
    setProblem(null);
    startCheckBooks(app.client, props.chat, { all: true }).then(
      (res) => {
        setStarted(res);
        setBusy(false);
      },
      (err: unknown) => {
        setProblem(errorWords(err));
        setBusy(false);
      },
    );
  };
  return <CheckBooksControl busy={busy} started={started} problem={problem} onStart={onStart} />;
}

/** Exact §5.4 row text for one outstanding Promise on the World page. */
export function worldPromiseLine(p: WorldPromiseShown, now: number): string {
  const settled = p.settled.length > 0 ? p.settled.join("; ") : "none";
  const owed = p.owed.length > 0 ? p.owed.join(", ") : "none";
  const turn = p.n > 0 ? String(p.n) : p.turn || "?";
  const elapsed = duration(Math.max(0, now - p.at));
  return `${p.name}: settled, ${settled}; owed, ${owed}; made on turn ${turn}, outstanding for ${elapsed}`;
}

/** The World page's "Promised, and not yet built" list (`4.01-tasks.md` §5.4). */
export function WorldPromisesControl(props: {
  promises: readonly WorldPromiseShown[];
  now: number;
  busyRef: string | null;
  notice: string | null;
  problem: string | null;
  onDeliver(ref: string): void;
}) {
  if (props.promises.length === 0 && props.notice === null && props.problem === null) return null;
  return (
    <section class="lre-section" data-section="world-promises">
      <div class="lre-section-head">
        <h3 class="lre-section-title">Promised, and not yet built</h3>
      </div>
      <div class="lre-section-body lre-stack">
        {props.problem === null ? null : (
          <Banner tone="neg" icon="alert" title="The Promise could not be delivered">
            <span>{props.problem}</span>
          </Banner>
        )}
        {props.notice === null ? null : <p class="rpe-meta">{props.notice}</p>}
        {props.promises.length === 0 ? null : (
          <ul class="rpe-plain lre-stack" data-world-promises>
            {props.promises.map((p) => (
              <li key={p.ref} class="rpe-entry" data-world-promise={p.ref}>
                <div class="lre-spread">
                  <p class="rpe-line">{worldPromiseLine(p, props.now)}</p>
                  <Button size="sm" variant="secondary" disabled={props.busyRef !== null} onClick={() => props.onDeliver(p.ref)}>
                    {props.busyRef === p.ref ? "Starting…" : "Deliver now"}
                  </Button>
                </div>
                {p.begun || p.waitingConfirm || p.error !== undefined ? (
                  <p class="rpe-meta">
                    {p.begun ? <Badge tone="warn">delivery begun</Badge> : null}
                    {p.waitingConfirm ? <> <Badge tone="warn">waiting on your word</Badge></> : null}
                    {p.error !== undefined ? <> <Badge tone="neg">{`failed: ${p.error}`}</Badge></> : null}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** Wired "Promised, and not yet built" section for a chat's World page Overview. */
export function WorldPromisesSection(props: { chat: string }) {
  const app = useApp();
  const [reads, setReads] = useState(0);
  const [busyRef, setBusyRef] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const read = useRead(() => readWorldPromises(app.client, props.chat), [props.chat, reads]);
  const promises = read.value?.promises ?? [];
  const now = useNow(promises.length > 0);
  const onDeliver = (ref: string): void => {
    setBusyRef(ref);
    setProblem(null);
    setNotice(null);
    startDeliverPromises(app.client, props.chat, { name: ref }).then(
      (res) => {
        const job = res.jobs[0];
        setNotice(job === undefined ? "No Promise was started." : `Clerk job ${job.id} started (${job.state}).`);
        setBusyRef(null);
        setReads((n) => n + 1);
      },
      (err: unknown) => {
        setProblem(errorWords(err));
        setBusyRef(null);
      },
    );
  };
  return <WorldPromisesControl promises={promises} now={now} busyRef={busyRef} notice={notice} problem={problem ?? read.problem} onDeliver={onDeliver} />;
}

/** The World page's "Could be built further" list (`4.01-tasks.md` §5.4). */
export function BuildFurtherControl(props: {
  places: readonly BuildFurtherPlaceShown[];
  busyRef: string | null;
  notice: string | null;
  problem: string | null;
  onBuild(ref: string): void;
  onLeave(ref: string): void;
}) {
  if (props.places.length === 0 && props.notice === null && props.problem === null) return null;
  return (
    <section class="lre-section" data-section="build-further">
      <div class="lre-section-head">
        <h3 class="lre-section-title">Could be built further</h3>
      </div>
      <div class="lre-section-body lre-stack">
        {props.problem === null ? null : (
          <Banner tone="neg" icon="alert" title="The place could not be built further">
            <span>{props.problem}</span>
          </Banner>
        )}
        {props.notice === null ? null : <p class="rpe-meta">{props.notice}</p>}
        {props.places.length === 0 ? null : (
          <ul class="rpe-plain lre-stack" data-build-further>
            {props.places.map((p) => (
              <li key={p.ref} class="rpe-entry" data-build-further-place={p.ref}>
                <div class="lre-spread">
                  <p class="rpe-line">
                    <strong>{p.name}</strong>
                    {p.parentName !== null ? ` · in ${p.parentName}` : ""}
                    {p.status === "held" ? <> <Badge tone="warn">held for turn in play</Badge></> : null}
                    {p.status === "running" ? <> <Badge tone="gm">building</Badge></> : null}
                  </p>
                  <span class="lre-inline">
                    <Button size="sm" variant="secondary" disabled={props.busyRef !== null || p.status === "running"} onClick={() => props.onBuild(p.ref)}>
                      {props.busyRef === p.ref ? "Starting…" : "Build further"}
                    </Button>
                    <Button size="sm" variant="ghost" disabled={props.busyRef !== null} onClick={() => props.onLeave(p.ref)}>
                      Leave it
                    </Button>
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** Wired "Could be built further" section for a chat's World page Overview. */
export function BuildFurtherSection(props: { chat: string }) {
  const app = useApp();
  const [reads, setReads] = useState(0);
  const [busyRef, setBusyRef] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const read = useRead(() => readBuildFurther(app.client, props.chat), [props.chat, reads]);
  const places = read.value?.places ?? [];
  const onBuild = (ref: string): void => {
    setBusyRef(ref);
    setProblem(null);
    setNotice(null);
    startPlaceBuildFurther(app.client, props.chat, ref).then(
      (res) => {
        setNotice(
          res.held
            ? `Held until the turn playing in ${res.place.name} releases its reply.`
            : res.job !== null
              ? `Clerk job ${res.job.id} started (${res.job.state}).`
              : "Started.",
        );
        setBusyRef(null);
        setReads((n) => n + 1);
      },
      (err: unknown) => {
        setProblem(errorWords(err));
        setBusyRef(null);
      },
    );
  };
  const onLeave = (ref: string): void => {
    setBusyRef(ref);
    setProblem(null);
    setNotice(null);
    leavePlaceBuildFurther(app.client, props.chat, ref).then(
      () => {
        setBusyRef(null);
        setReads((n) => n + 1);
      },
      (err: unknown) => {
        setProblem(errorWords(err));
        setBusyRef(null);
      },
    );
  };
  return <BuildFurtherControl places={places} busyRef={busyRef} notice={notice} problem={problem ?? read.problem} onBuild={onBuild} onLeave={onLeave} />;
}

/** The Overview of a chat: its world state read at the chosen turn (the chat's head when none), again whenever either changes. */
export function OverviewPane(props: { chat: string; turn: TurnId | null; onLevel(ref: string): void; onDetails(ref: string): void; onQuest(id: string): void }) {
  const app = useApp();
  const read = useRead(() => readOverview(app.client, props.chat, props.turn), [props.chat, props.turn]);
  return (
    <>
      <OverviewView read={read.value} loading={read.loading} problem={read.problem} onLevel={props.onLevel} onDetails={props.onDetails} onQuest={props.onQuest} />
      <WorldPromisesSection chat={props.chat} />
      <BuildFurtherSection chat={props.chat} />
      <CheckBooksSection chat={props.chat} />
    </>
  );
}
