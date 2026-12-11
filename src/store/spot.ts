// The spot view (`4.01-means.md` §4.3, task 4.68 (a)): compiles `world:spot(<table or beat>)` and
// `world_query` with `spot`. Renders the innermost spot whole (with its map, occupants, and
// containers folded past `foldTokens` via `spot_holds`, or grouped by where they stand past
// `worldState.spotLines` via `spot_grouped`), each ancestor level above it once (`spot_above`, own
// values only so weather and inherited fields are never repeated), what is inside or beside it
// (`spot_beside`, nearest first, capped at `worldState.besideLines`), active Promises (`promised`),
// what falls due in the spot (`due`), open business naming someone in the spot (`open`), and
// unreviewed improvisations in the spot (`improvised`).

import type { JsonObject, JsonValue } from "../shared/json";
import { isRecord } from "../shared/json";
import { cellIndex, gridOf } from "../shared/grid";
import { normalizeSourceKind } from "../shared/moves";
import { trackOwner } from "../shared/world";
import { calendarOf, formatClock } from "../engine/calendar";
import { own } from "../engine/pack-kit";
import { wayOn, wayOnFields } from "../engine/tracks";
import { whereOf } from "../packs/space/core/grid-play";
import { clockRecorded } from "./blank";
import { standing } from "./facts";
import { sceneOf } from "./realities";
import type { TreeView, ViewReading } from "./view";
import { factFields, markFields } from "./view";
import { readPart, wordLine, type Part, type ViewLine } from "./words";
import {
  timeOf,
  WORLD_STATE_DEFAULTS,
  type DueEntry,
  type DueSource,
  type MapText,
  type SceneReality,
  type WorldStateInput,
  type WorldStateSettings,
} from "./world-state";

/** One requested spot: a resolved tree ref (`place:<id>` or `entity:<vehicleId>`), or null when unstaged. */
export interface SpotTarget {
  ref: string | null;
  /** The beat, table, or name the caller asked for (used in the heading and `spot_none`). */
  for?: string;
}

export interface WorldSpotInput {
  targets: readonly SpotTarget[];
  /** The world-state layout part (`.prompts/world-state.md`), as text or parsed `Part`. */
  layout: string | Part;
  map?: MapText;
  due?: DueSource;
  /** Override for how many minutes ahead `due` lists (defaults to `settings.dueAhead`). */
  dueMinutes?: number;
  charsPerToken: number;
  settings?: Partial<WorldStateSettings>;
  placeLines?: WorldStateInput["placeLines"];
}

export interface WorldSpotBlock {
  text: string;
  /** Resolved spot tree refs included in the view. */
  spots: string[];
  /** Requested labels for which nothing was staged. */
  unstaged: string[];
  tokens: number;
  reality?: SceneReality;
}

/** Stored Promise shape read via `PLACE_STORE_AREA.reads.promises` without importing `places`. */
interface StoredPromise {
  ref: string;
  name: string;
  what: string;
  for?: string;
  settled: { label: string }[];
  owed: string[];
}

function readPromises(view: TreeView): StoredPromise[] {
  const area = view.env.areas?.get("place");
  const read = area?.reads && Object.hasOwn(area.reads, "promises") ? area.reads.promises : undefined;
  const raw = read?.(view.state.areas?.place ?? area?.initial?.() ?? {}, {});
  if (!Array.isArray(raw)) return [];
  const out: StoredPromise[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.ref !== "string" || typeof item.name !== "string" || typeof item.what !== "string") continue;
    const settled = Array.isArray(item.settled)
      ? item.settled.flatMap((s) => (typeof s === "string" && s !== "" ? [{ label: s }] : isRecord(s) && typeof s.label === "string" ? [{ label: s.label }] : []))
      : [];
    const owed = Array.isArray(item.owed) ? item.owed.filter((o): o is string => typeof o === "string") : [];
    if (owed.length === 0) continue;
    // Struck records no longer hold an active Promise.
    if (view.resolve(item.ref) === null) continue;
    out.push({
      ref: item.ref,
      name: item.name,
      what: item.what,
      ...(typeof item.for === "string" && item.for !== "" ? { for: item.for } : {}),
      settled,
      owed,
    });
  }
  return out;
}

function ancestorsOf(view: TreeView, ref: string): string[] {
  const out: string[] = [];
  for (let at = view.parentOf(ref); at !== null; at = view.parentOf(at)) out.push(at);
  return out;
}

function placeAbove(view: TreeView, ref: string | null): string | null {
  for (let at = ref; at !== null; at = view.parentOf(at)) if (at.startsWith("place:")) return at;
  return null;
}

function said(v: JsonValue): string {
  return typeof v === "string" ? v : JSON.stringify(v);
}

function idOfRef(ref: string): string {
  if (ref === "world") return "world";
  return ref.replace(/^(?:place|entity):/, "");
}

function costOf(part: Part, line: ViewLine): number {
  const text = wordLine(part, line);
  return text === null ? 0 : text.length + 1;
}

/** Where an entity stands inside `spotId` for crowded-spot grouping (`spot_grouped`). */
function whereGroupOf(view: TreeView, spotId: string, occRef: string): string {
  const occId = idOfRef(occRef);
  const where = whereOf(view.state.world, occId);
  if (where?.zone !== undefined && where.zone.trim() !== "") return `in ${where.zone.trim()}`;
  if (where?.words !== undefined && where.words.trim() !== "") return where.words.trim();
  const entity = own(view.state.world.entities, occId);
  const grid = gridOf(view.world, spotId);
  const x = entity?.fields.x;
  const y = entity?.fields.y;
  if (grid && typeof x === "number" && typeof y === "number") {
    const idx = cellIndex(grid, { x, y });
    if (idx !== null && grid.zones) {
      for (const [zone, cells] of Object.entries(grid.zones)) {
        if (cells.includes(idx)) return `in ${zone}`;
      }
    }
    return `at (${x + 1},${y + 1})`;
  }
  return "unplaced";
}

/** Summarizes a container's direct contents by count and distinct kinds (`spot_holds`). */
function holdsLine(view: TreeView, holderRef: string, children: readonly string[], depth: number): ViewLine {
  const kinds = new Set<string>();
  for (const ch of children) {
    const node = view.node(ch);
    if (node?.what) kinds.add(node.what);
  }
  const kindsText = [...kinds].slice(0, 4).join(", ");
  return {
    kind: "spot_holds",
    depth,
    fields: {
      n: children.length,
      one: children.length === 1,
      ...(kindsText !== "" ? { kinds: kindsText } : {}),
      ref: holderRef,
    },
  };
}

/** Renders one spot's own lines: header, own values, place lines, map, and occupants (whole or grouped). */
function spotSectionLines(
  view: TreeView,
  part: Part,
  spotRef: string,
  allSpots: readonly string[],
  settings: WorldStateSettings,
  charsPerToken: number,
  map: MapText | undefined,
  reading: ViewReading | undefined,
  placeLines: WorldStateInput["placeLines"] | undefined,
): { lines: ViewLine[]; occupants: string[] } {
  const out: ViewLine[] = [];
  const head = view.level(spotRef, 0, "own", reading) ?? [];
  const withPlace = spotRef.startsWith("place:") && placeLines !== undefined ? placeLines(spotRef, head) : head;
  out.push(...withPlace);

  const scopeId = idOfRef(spotRef);
  if (map !== undefined) {
    const drawn = map.text({ state: view.state, env: view.env, place: scopeId, around: allSpots });
    if (drawn !== null) out.push({ kind: "map", depth: 1, fields: { text: drawn.text } });
  }

  // Only entities standing directly in the spot; child places belong in `spot_beside`.
  const occupants = view.childrenOf(spotRef).filter((c) => c.startsWith("entity:"));
  const foldChars = settings.foldTokens * charsPerToken;

  if (occupants.length <= settings.spotLines) {
    for (const occ of occupants) {
      const occLines = view.level(occ, 1, "own", reading) ?? [];
      out.push(...occLines);
      const held = view.childrenOf(occ).filter((c) => c.startsWith("entity:"));
      if (held.length === 0) continue;
      const isPerson = view.isPerson(occ);
      const holdsPerson = held.some((c) => view.isPerson(c));
      if (!isPerson && !holdsPerson) {
        const expanded = held.flatMap((c) => view.level(c, 2, "own", reading) ?? []);
        const size = expanded.reduce((n, l) => n + costOf(part, l), 0);
        if (held.length >= 4 || size > foldChars) {
          out.push(holdsLine(view, occ, held, 2));
          continue;
        }
        out.push(...expanded);
        continue;
      }
      // Person (or holder carrying a person): list carried items, summarizing heavy sub-containers.
      for (const ch of held) {
        out.push(...(view.level(ch, 2, "own", reading) ?? []));
        const sub = view.childrenOf(ch).filter((c) => c.startsWith("entity:"));
        if (sub.length > 0 && !view.isPerson(ch)) {
          if (sub.length >= 4) out.push(holdsLine(view, ch, sub, 3));
          else for (const s of sub) out.push(...(view.level(s, 3, "own", reading) ?? []));
        }
      }
    }
  } else {
    // Crowded spot: group people and things by where they stand, with counts.
    const groups = new Map<string, { people: boolean; where: string; count: number }>();
    for (const occ of occupants) {
      const people = view.isPerson(occ);
      const where = whereGroupOf(view, scopeId, occ);
      const key = `${people ? "p" : "t"}\0${where}`;
      const cur = groups.get(key);
      if (cur) cur.count++;
      else groups.set(key, { people, where, count: 1 });
    }
    const ordered = [...groups.values()].sort((a, b) => Number(b.people) - Number(a.people) || b.count - a.count || a.where.localeCompare(b.where));
    for (const g of ordered) {
      out.push({
        kind: "spot_grouped",
        depth: 1,
        fields: { n: g.count, people: g.people, where: g.where, ref: spotRef },
      });
    }
  }

  return { lines: out, occupants };
}

/** Own values of an ancestor level formatted concisely on one line, never repeating inherited weather. */
function ancestorOwnValues(view: TreeView, ancRef: string, part: Part, seenWeather: Set<string>): string {
  const vals = view.values(ancRef, false);
  const parts: string[] = [];
  for (const v of vals) {
    if (v.value === null || v.value === "") continue;
    if (v.key === "weather") {
      const source = v.from?.ref;
      const ancPlace = ancRef.startsWith("place:") ? own(view.world.places, idOfRef(ancRef)) : undefined;
      const ownedHere =
        source === undefined ||
        source === ancRef ||
        (source.startsWith("entity:") && (view.parentOf(source) === ancRef || ancPlace?.fields.region === idOfRef(source)));
      if (!ownedHere) continue;
      const weatherKey = source ?? ancRef;
      if (seenWeather.has(weatherKey)) continue;
      seenWeather.add(weatherKey);
    } else if (v.from?.ref !== undefined && v.from.ref !== ancRef) {
      continue;
    }
    const key = Object.hasOwn(part.keys, v.key) ? (part.keys[v.key] ?? v.key) : v.key;
    parts.push(`${key}: ${v.value}`);
  }
  return parts.join("; ");
}

/** Shortest travel minutes of a route across its modes, or null if none. */
function shortestRouteMinutes(modes: Readonly<Record<string, { minutes: number } | undefined>>): number | null {
  let best: number | null = null;
  for (const leg of Object.values(modes)) {
    if (leg !== undefined && (best === null || leg.minutes < best)) best = leg.minutes;
  }
  return best;
}

/** Compiles the spot view for one or more spots, laid out by `.prompts/world-state.md`. */
export function worldSpot(view: TreeView, input: WorldSpotInput): WorldSpotBlock {
  const part = typeof input.layout === "string" ? readPart(input.layout, "world-state") : input.layout;
  const settings: WorldStateSettings = { ...WORLD_STATE_DEFAULTS, ...input.settings };
  const nameOf = (ref: string): string => view.nameOf(ref) ?? idOfRef(ref);

  const resolved: string[] = [];
  const unstaged: string[] = [];
  const forLabels: string[] = [];
  for (const t of input.targets) {
    if (t.for && !forLabels.includes(t.for)) forLabels.push(t.for);
    const ref = t.ref === null ? null : view.resolve(t.ref);
    if (ref === null) {
      unstaged.push(t.for ?? "this beat");
    } else if (!resolved.includes(ref)) {
      resolved.push(ref);
    }
  }

  const firstPlace = resolved.map((r) => placeAbove(view, r)).find((p) => p !== null) ?? null;
  const time = timeOf(view, firstPlace);
  const forLabel = forLabels.join(", ");
  const reality: SceneReality | undefined =
    view.state.others === undefined
      ? undefined
      : {
          id: sceneOf(view.state),
          name: view.state.reality?.name ?? view.world.name,
          world: { id: view.world.id, name: view.world.name, revision: view.state.world.revision },
        };

  if (resolved.length === 0) {
    const noneLines: ViewLine[] = (unstaged.length > 0 ? unstaged : ["this beat"]).map((label) => ({
      kind: "spot_none",
      depth: 0,
      fields: { for: label },
    }));
    const spotText = noneLines.flatMap((l) => wordLine(part, l) ?? []).join("\n");
    const fields: Record<string, unknown> = {
      spot: spotText,
      ...(forLabel !== "" ? { for: forLabel } : {}),
      ...(time.time !== null ? { hour: time.time } : {}),
      ...(reality !== undefined ? { reality } : {}),
    };
    const text = part.body.render(part.header, fields).trim();
    return { text, spots: [], unstaged, tokens: Math.ceil(text.length / input.charsPerToken), ...(reality !== undefined ? { reality } : {}) };
  }

  const dueMinutes = input.dueMinutes ?? settings.dueAhead;
  const reading: ViewReading | undefined = input.due === undefined ? undefined : { due: input.due, ahead: dueMinutes };
  const promises = readPromises(view);
  const promiseByRef = new Map<string, StoredPromise>(promises.map((p) => [p.ref, p]));

  // 1. The spot(s) whole.
  const spotLines: ViewLine[] = unstaged.map((label) => ({ kind: "spot_none", depth: 0, fields: { for: label } }));
  const allOccupants = new Set<string>();
  for (const spotRef of resolved) {
    const one = spotSectionLines(view, part, spotRef, resolved, settings, input.charsPerToken, input.map, reading, input.placeLines);
    spotLines.push(...one.lines);
    for (const occ of one.occupants) allOccupants.add(occ);
  }

  // 2. Above it, each level once (own values only).
  const resolvedSet = new Set<string>(resolved);
  const aboveRefs: string[] = [];
  for (const spotRef of resolved) {
    for (const anc of ancestorsOf(view, spotRef)) {
      if (!resolvedSet.has(anc) && !aboveRefs.includes(anc)) aboveRefs.push(anc);
    }
  }
  const aboveSet = new Set<string>(aboveRefs);
  const seenWeather = new Set<string>();
  const aboveLines: ViewLine[] = [];
  for (const anc of aboveRefs) {
    const node = view.node(anc);
    if (!node) continue;
    const values = ancestorOwnValues(view, anc, part, seenWeather);
    const what = node.kind === "world" ? "world" : node.kind === "place" ? "place" : (node.what ?? "thing");
    aboveLines.push({
      kind: "spot_above",
      depth: 0,
      fields: {
        name: node.name ?? (node.kind === "world" ? "World" : idOfRef(anc)),
        id: idOfRef(anc),
        what,
        ...(values !== "" ? { values } : {}),
        opens: anc !== "world",
        ref: anc,
      },
    });
  }

  // 3. Inside it and beside it, nearest first, capped at `besideLines`.
  interface BesideItem {
    ref: string;
    how: string;
    rank: number;
    minutes: number;
  }
  const besideMap = new Map<string, BesideItem>();
  const addBeside = (ref: string, how: string, rank: number, minutes = 0): void => {
    if (resolvedSet.has(ref) || aboveSet.has(ref) || view.resolve(ref) !== ref) return;
    const prev = besideMap.get(ref);
    if (!prev || rank < prev.rank || (rank === prev.rank && minutes < prev.minutes)) {
      besideMap.set(ref, { ref, how, rank, minutes });
    }
  };
  const insideSpotPlaces = new Set<string>();
  for (const spotRef of resolved) {
    // Places inside the spot.
    for (const child of view.childrenOf(spotRef)) {
      if (child.startsWith("place:")) {
        insideSpotPlaces.add(child);
        addBeside(child, "inside", 0, 0);
      }
    }
    if (spotRef.startsWith("place:")) {
      const spotId = idOfRef(spotRef);
      // Places joined by a way.
      for (const route of Object.values(view.world.routes)) {
        const other = route.from === spotId ? route.to : route.to === spotId ? route.from : null;
        if (other === null) continue;
        const mins = shortestRouteMinutes(route.modes);
        const how = mins !== null ? `by way, ${mins} min` : "by way";
        addBeside(`place:${other}`, how, 1, mins ?? 9999);
      }
      // Sibling places in the same parent place.
      const parent = view.parentOf(spotRef);
      if (parent !== null) {
        for (const sib of view.childrenOf(parent)) {
          if (sib.startsWith("place:")) addBeside(sib, "beside", 3, 0);
        }
      }
    } else if (spotRef.startsWith("entity:")) {
      // Vehicle interior: other entities on the same road stretch / place, and ways from that place.
      const parent = view.parentOf(spotRef);
      if (parent !== null) {
        for (const sib of view.childrenOf(parent)) {
          if (sib.startsWith("entity:")) addBeside(sib, "on the same stretch", 2, 0);
          else if (sib.startsWith("place:")) addBeside(sib, "beside", 3, 0);
        }
        if (parent.startsWith("place:")) {
          const parentId = idOfRef(parent);
          for (const route of Object.values(view.world.routes)) {
            const other = route.from === parentId ? route.to : route.to === parentId ? route.from : null;
            if (other === null) continue;
            const mins = shortestRouteMinutes(route.modes);
            const how = mins !== null ? `by way, ${mins} min` : "by way";
            addBeside(`place:${other}`, how, 1, mins ?? 9999);
          }
        }
      }
    }
  }
  const allBeside = [...besideMap.values()].sort(
    (a, b) => a.rank - b.rank || a.minutes - b.minutes || nameOf(a.ref).localeCompare(nameOf(b.ref)),
  );
  const besideShown = allBeside.slice(0, settings.besideLines);
  const besideLines: ViewLine[] = [];
  for (const item of besideShown) {
    const levelLine = view.level(item.ref, 0, "none", reading)?.[0];
    const reflection = levelLine?.fields.reflection;
    besideLines.push({
      kind: "spot_beside",
      depth: 0,
      fields: {
        name: nameOf(item.ref),
        id: idOfRef(item.ref),
        how: item.how,
        ...(reflection !== undefined ? { reflection } : {}),
        ...(promiseByRef.has(item.ref) ? { promised: true } : {}),
        ref: item.ref,
      },
    });
  }
  if (allBeside.length > besideShown.length) {
    const n = allBeside.length - besideShown.length;
    besideLines.push({ kind: "left_out", depth: 0, fields: { n, one: n === 1, section: "spot_beside" } });
  }

  // 4. Promised here and above.
  const promiseScope = new Set<string>([...resolved, ...allOccupants, ...aboveRefs, ...insideSpotPlaces]);
  const promisedLines: ViewLine[] = [];
  for (const p of promises) {
    if (!promiseScope.has(p.ref)) continue;
    const settled = p.settled.map((s) => s.label).join("; ");
    const owed = p.owed.join(", ");
    const call = JSON.stringify({ op: "deliver", name: p.name });
    promisedLines.push({
      kind: "promised",
      depth: 0,
      fields: {
        name: p.name,
        id: idOfRef(p.ref),
        what: p.what,
        ...(p.for !== undefined ? { for: p.for } : {}),
        ...(settled !== "" ? { settled } : {}),
        owed,
        call,
      },
    });
  }

  // 5. Due in the spot (and elsewhere by count).
  const dueLines: ViewLine[] = [];
  if (input.due !== undefined) {
    const now = view.state.world.clock;
    const span = { from: now, to: now + dueMinutes };
    const dated = clockRecorded(view.state);
    const formatDue = (d: DueEntry): ViewLine => {
      const where = d.where === undefined ? null : view.resolve(d.where);
      const fields: JsonObject = { after: d.at - now, kind: d.kind, what: d.words ?? said(d.what) };
      if (dated) fields.when = formatClock(calendarOf(view.world), d.at);
      if (where !== null) fields.where = nameOf(where);
      if (d.who !== undefined && d.who.length > 0) fields.who = d.who.map((id) => nameOf(`entity:${id}`)).join(", ");
      return { kind: "due", depth: 0, fields };
    };
    const held: string[] = [];
    for (const spotRef of resolved) {
      const listed = input.due.due(view.state, span, spotRef, 20, held);
      for (const item of listed.items) dueLines.push(formatDue(item));
      if (listed.more !== null && listed.more > 0) {
        dueLines.push({ kind: "left_out", depth: 0, fields: { n: listed.more, one: listed.more === 1, section: "due" } });
      } else if (listed.more === null) {
        dueLines.push({ kind: "left_out_uncounted", depth: 0, fields: { section: "due" } });
      }
      held.push(spotRef);
    }
    const elsewhere = input.due.due(view.state, span, null, 1, held);
    const elsewhereCount = elsewhere.more === null ? null : elsewhere.items.length + elsewhere.more;
    if (elsewhereCount === null) {
      dueLines.push({ kind: "left_out_uncounted", depth: 0, fields: { section: "due" } });
    } else if (elsewhereCount > 0) {
      dueLines.push({ kind: "left_out", depth: 0, fields: { n: elsewhereCount, one: elsewhereCount === 1, section: "due" } });
    }
  }

  // 6. Open business naming someone or somewhere in the spot (others counted).
  const openLines: ViewLine[] = [];
  const hereRefs = new Set<string>([...resolved, ...allOccupants]);
  let elsewhereOpen = 0;
  const trackReading = { state: view.state.world, ctx: view.context };
  for (const [id, t] of Object.entries(view.world.tracks)) {
    const stage = view.state.world.tracks[id]?.stage ?? t.start;
    const at = own(t.stages, stage);
    if ((at?.next.length ?? 0) === 0 && at?.fail === undefined) continue;
    const owner = trackOwner(t);
    const touches = owner !== undefined && hereRefs.has(`entity:${owner}`);
    if (!touches) {
      elsewhereOpen++;
      continue;
    }
    const way = wayOn(view.context.registry, trackReading, id);
    const opened: JsonObject = way === null ? {} : { way: wayOnFields(t, id, way) };
    openLines.push({
      kind: "quest",
      depth: 0,
      fields: {
        id,
        label: t.label,
        kind: t.kind,
        stage: at?.label ?? stage,
        owner: nameOf(`entity:${owner}`),
        ...markFields(view.state.marks[`track:${id}`]?.stage),
        ...opened,
      },
    });
  }
  for (const t of view.threads()) {
    const touches = t.refs.some((r) => hereRefs.has(r));
    if (!touches) {
      elsewhereOpen++;
      continue;
    }
    const words = Object.fromEntries(["text", "kind", "state", "stakes"].flatMap((k) => (typeof t.fields[k] === "string" && t.fields[k] !== "" ? [[k, t.fields[k] as string]] : [])));
    openLines.push({
      kind: "thread",
      depth: 0,
      fields: { id: t.id, ...words, ...(t.fields.hot === true ? { hot: true } : {}), ...(t.refs.length > 0 ? { names: { names: t.refs.map(nameOf) } } : {}) },
    });
  }
  if (openLines.length > 0 && elsewhereOpen > 0) {
    openLines.push({ kind: "left_out", depth: 0, fields: { n: elsewhereOpen, one: elsewhereOpen === 1, section: "open" } });
  }

  // 7. Improvised and not yet looked at (in the spot and its occupants).
  const improvisedLines: ViewLine[] = [];
  for (const ref of hereRefs) {
    for (const f of standing(view.state, ref)) {
      if (f.source !== null && normalizeSourceKind(f.source) === "improvised") {
        improvisedLines.push({ kind: "unsettled_fact", depth: 0, fields: { at: nameOf(ref), ...factFields(f) } });
      }
    }
    const marks = view.state.marks[ref];
    if (!marks) continue;
    const values = view.values(ref, false);
    for (const [key, mark] of Object.entries(marks)) {
      if (mark.source === null || normalizeSourceKind(mark.source) !== "improvised") continue;
      const val = values.find((v) => v.key === key);
      if (!val) continue;
      improvisedLines.push({
        kind: "unsettled_value",
        depth: 0,
        fields: { at: nameOf(ref), key, ...(val.value !== null ? { value: val.value } : {}), ...markFields(mark) },
      });
    }
  }

  const renderLines = (lines: readonly ViewLine[]): string =>
    lines.flatMap((l) => wordLine(part, l) ?? []).join("\n");

  const spotText = renderLines(spotLines);
  const aboveText = renderLines(aboveLines);
  const besideText = renderLines(besideLines);
  const promisedText = renderLines(promisedLines);
  const dueText = renderLines(dueLines);
  const openText = renderLines(openLines);
  const improvisedText = renderLines(improvisedLines);

  const fields: Record<string, unknown> = {
    spot: spotText,
    ...(forLabel !== "" ? { for: forLabel } : {}),
    ...(time.time !== null ? { hour: time.time } : {}),
    ...(aboveText !== "" ? { spot_above: aboveText } : {}),
    ...(besideText !== "" ? { spot_beside: besideText } : {}),
    ...(promisedText !== "" ? { promised: promisedText } : {}),
    ...(dueText !== "" ? { due: dueText } : {}),
    ...(openText !== "" ? { open: openText } : {}),
    ...(improvisedText !== "" ? { improvised: improvisedText } : {}),
    ...(reality !== undefined ? { reality } : {}),
  };

  const text = part.body.render(part.header, fields).trim();
  return {
    text,
    spots: resolved,
    unstaged,
    tokens: Math.ceil(text.length / input.charsPerToken),
    ...(reality !== undefined ? { reality } : {}),
  };
}
