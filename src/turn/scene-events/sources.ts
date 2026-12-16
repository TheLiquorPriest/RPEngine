// §5.5. These are recorded facts. Never parse a line, window name or agent key to fill a missing field.
import type { StockTraceRecord, WindowConversationLine } from "rp-harness/contract";
import { CAST_WRITE } from "../../cast/fold";
import { ENGINE_EVENTS } from "../../engine/engine-pack";
import { doorState, type Drawn, type Moving, spotData, squareAt, squareOf, standsAt } from "../../packs/space/core/grid-model";
import { POS_EVENT } from "../../packs/space/core/positions";
import { hashParts } from "../../shared/hash";
import { isRecord } from "../../shared/json";
import type { SceneEvent, SceneFact, SceneRoom, SceneSquare } from "../../shared/scene-events";
import type { TrialStatus } from "../../store/trials";
import { type ChangeRow, FIRST_REALITY } from "../../store/types";
import type { EvidenceService, RevisionRecord } from "../evidence";
import { requireEvidence, same } from "../evidence/scope";

export type SceneContext = Pick<SceneEvent, "beat" | "trial" | "clock" | "stage" | "actor" | "playedBy" | "voice"
  | "understudy" | "audience" | "respondsTo" | "parallelGroup" | "changeRef" | "supersedes" | "roomRev">;

export type SceneSource =
  | { type: "change"; id: number; movement?: { previous: string; place: string } }
  | { type: "trial"; id: number; action: "open" | "keep" | "drop" | "keepUntil" }
  | { type: "rehearsal"; id: number; call: number; row: ChangeRow }
  | { type: "trace"; record: StockTraceRecord; operation?: { n: number; part: "attempt" | "roll" };
      line?: WindowConversationLine; speech?: Pick<Extract<SceneFact, { window: string; text: string }>, "kind" | "to" | "returnBeat"> }
  | { type: "grid"; drawn: Drawn; moving: Moving; exitDoors?: ReadonlySet<number> }
  | { type: "table"; fact: Extract<SceneFact, { kind: "seat" | "intent" | "reaction" | "decision" | "ruling" | "attendance" }> };

function square(value: unknown): SceneSquare {
  requireEvidence(Array.isArray(value) && value.length === 2 && value.every(n => Number.isSafeInteger(n) && n > 0));
  return [value[0], value[1]];
}

// Called with the disclosure-filtered grid at the recorded clock, never today's map.
function room({ drawn, moving, exitDoors }: Extract<SceneSource, { type: "grid" }>, e: EvidenceService): SceneRoom {
  const { width, height, symbols } = drawn;
  requireEvidence(Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0
    && width * height === symbols.length && symbols.length <= e.host.bytes, "unavailable");
  const pieces = Object.keys(moving.pieces);
  requireEvidence(pieces.length + Object.keys(drawn.items).length + drawn.doors.size <= e.host.rows, "unavailable");
  const rows = Array.from({ length: height }, (_, i) => symbols.slice(i * width, (i + 1) * width).join(""));
  const indices = [...drawn.doors].sort((a, b) => a - b);
  const doors = indices.map(i => {
    const state = doorState(drawn, moving, i);
    requireEvidence(state);
    return { square: square(squareAt(drawn, i)), state };
  });
  const fixtures = Object.entries(drawn.items).map(([id, i]) => ({ id, square: square(squareAt(drawn, i)) }));
  const positions = pieces.flatMap(id => {
    const at = standsAt(moving, id);
    return at ? [{ id, square: square(at) }] : [];
  });
  // An interior door does not establish an exit. Only the room record can.
  const exits = doors.filter((_, i) => exitDoors?.has(indices[i]));
  requireEvidence(!exitDoors || exits.length === exitDoors.size, "stale");
  return { grid: drawn.id, place: drawn.scope, width, height, rows, doors, exits, exitsKnown: !!exitDoors, fixtures, positions };
}

function perception(value: Record<string, unknown>, context: SceneContext): SceneFact {
  const { character: person, value: fields } = value;
  requireEvidence(typeof person === "string" && value.part === "perception" && isRecord(fields));
  const { _lines, _cuts, _replaces, _addition, _table } = fields;
  if (typeof fields._beat === "string") requireEvidence(fields._beat === context.beat, "stale");
  if (Array.isArray(_lines) && typeof _table === "string") {
    const lines = _lines.map(line => {
      requireEvidence(isRecord(line) && typeof line.source === "string" && line.source);
      return line.source;
    });
    requireEvidence(lines.length && same(context.audience, [person]));
    return { kind: "witness", person, table: _table, lines };
  }
  const replaced = _replaces ?? _addition;
  const lines: unknown[] = typeof replaced === "string" ? [replaced]
    : Array.isArray(_cuts) ? _cuts : isRecord(_cuts) ? Object.keys(_cuts) : [];
  requireEvidence(context.stage === "correction" && lines.length && lines.every((l): l is string => typeof l === "string"));
  return { kind: "correction", person, lines };
}

const text = (s: unknown) => typeof s === "string" ? s : null;

function change(e: EvidenceService, source: Extract<SceneSource, { type: "change" }>, c: SceneContext): SceneFact {
  const { turn, reality } = e.scope.path;
  requireEvidence(turn && reality && c.changeRef && c.changeRef.id === String(source.id) && Number.isSafeInteger(source.id));
  const row = e.db.query<{ op: string; value: string }, [number, string, string, string, string, number]>(
    `SELECT op,value FROM change WHERE id=? AND user=? AND turn=? AND coalesce(reality,?)=?
       AND applied=1 AND job IS NULL AND octet_length(value)<=?`
  ).get(source.id, e.user, turn, FIRST_REALITY, reality, e.host.bytes);
  requireEvidence(row, "unavailable");
  requireEvidence(c.stage !== "rehearsal");
  return action(row.op, JSON.parse(row.value), c, source.movement);
}

function action(op: string, v: unknown, c: SceneContext, movement?: { previous: string; place: string }): SceneFact {
  requireEvidence(isRecord(v));
  if (op === CAST_WRITE) return perception(v, c);
  if (movement) {
    const { previous, place } = movement;
    requireEvidence(op === "set" && v.type === op && v.field === "place" && typeof v.entity === "string"
      && typeof v.value === "string" && previous !== v.value && (previous === place || v.value === place));
    return { kind: "attendance", person: v.entity, place, transition: v.value === place ? "arrived" : "left" };
  }
  const d = v.data;
  if (op === POS_EVENT) {
    requireEvidence(v.type === op && isRecord(d) && typeof d.entity === "string");
    const start = spotData(d.from), end = spotData(d.at);
    const place = end?.scope ?? start?.scope;
    requireEvidence(place && (!start || start.scope === place) && (start || d.from === null) && (end || d.at === null));
    const from = start && square(squareOf(start)), to = end && square(squareOf(end));
    const path = Array.isArray(d.path) ? d.path.map(square) : null;
    if (path) requireEvidence(from && to && same(path[0], from) && same(path.at(-1), to));
    return { kind: "position", entity: d.entity, place, from, to, path };
  }
  if (op === "combat.act") {
    requireEvidence(v.type === op && isRecord(d) && c.actor && d.actor === c.actor && typeof d.action === "string");
    return { kind: "attempt", action: d.action, target: text(d.target), result: text(d.outcome), roll: text(d.roll),
      harm: typeof d.harm === "number" ? d.harm : null, reachable: typeof d.reachable === "boolean" ? d.reachable : null };
  }
  if (op === ENGINE_EVENTS.check) {
    requireEvidence(v.type === op && isRecord(d) && c.actor && d.actor === c.actor && typeof d.total === "number");
    return { kind: "roll", total: d.total, outcome: text(d.outcome), notation: text(d.notation) };
  }
  requireEvidence(c.stage === "consequence");
  return { kind: "consequence", op };
}

function trace(e: EvidenceService, source: Extract<SceneSource, { type: "trace" }>, c: SceneContext, r: RevisionRecord): SceneFact {
  const { record, speech } = source;
  const { event, scope } = record;
  requireEvidence(scope.user === e.user && scope.chat === e.scope.chat && scope.turn === e.scope.path.turn
    && record.generation === e.scope.generation && same(record.path, e.scope.path)
    && record.work && same(record.work, r.producer) && record.run && Number.isSafeInteger(record.seq) && record.seq > 0, "stale");
  if (event.kind === "spoke") {
    requireEvidence(event.window && speech && (speech.kind !== "aside" || c.audience?.length));
    const { line } = source;
    if (line) requireEvidence(line.turn === scope.turn && line.text === event.text && line.id, "stale");
    const key = line ? hashParts(event.to, line.id ?? null, line.from, line.at, line.text) : null;
    return { kind: speech.kind, to: speech.to, returnBeat: speech.returnBeat, window: event.to, line: key, text: event.text };
  }
  if (event.kind === "window_changed") {
    requireEvidence(event.part && event.version && ["wrote", "edited", "amended"].includes(event.op));
    return { kind: "window", window: event.window, part: event.part, version: event.version };
  }
  if (event.kind === "reply_part" || event.kind === "part_released") {
    const stage = event.kind === "part_released" ? "release" : event.op === "written" ? "draft"
      : event.op === "rewritten" ? "replacement" : "correction";
    requireEvidence(c.stage === stage);
    return { kind: "part", part: event.part, order: event.order };
  }
  requireEvidence(event.kind === "tool_ended" && event.clean && !event.refused && !event.result.error && event.resultRef
    && r.basis.sources.some(ref => same(ref, event.resultRef)));
  const data = event.result.data;
  requireEvidence(isRecord(data));
  if (event.tool === "world_apply") {
    const { operation } = source;
    requireEvidence(operation && c.actor && Array.isArray(data.operations));
    e.bounded(data.operations, data.operations.length);
    const entries = data.operations.filter(row => isRecord(row) && row.n === operation.n);
    const row = entries[0];
    requireEvidence(entries.length === 1 && isRecord(row) && row.op === "act" && row.applied === true
      && typeof row.action === "string" && Array.isArray(row.changes) && row.changes.length);
    if (c.stage === "rehearsal") requireEvidence(c.changeRef === null && row.changes.every(id => typeof id === "number" && id < 0));
    else requireEvidence(c.changeRef && row.changes.some(id => typeof id === "number" && id > 0 && String(id) === c.changeRef?.id));
    if (operation.part === "roll") {
      requireEvidence(isRecord(row.roll) && typeof row.roll.rolled === "number");
      return { kind: "roll", total: row.roll.rolled, outcome: text(row.outcome), notation: text(row.roll.dice) };
    }
    return { kind: "attempt", action: row.action, target: null, result: text(row.outcome), roll: null, harm: null, reachable: null };
  }
  requireEvidence(!source.operation);
  if (event.tool === "checks_odds") {
    const odds = data.odds;
    requireEvidence(isRecord(odds) && typeof odds.action === "string");
    const chances = isRecord(odds.chances) ? Object.fromEntries(Object.entries(odds.chances).map(([key, value]) => {
      requireEvidence(typeof value === "number");
      return [key, value];
    })) : null;
    return { kind: "odds", action: odds.action, chances, dc: typeof odds.dc === "number" ? odds.dc : null };
  }
  requireEvidence(event.tool === "map_measure" && c.actor && c.roomRev && isRecord(data.from) && isRecord(data.to)
    && typeof data.sees === "boolean" && typeof data.clear === "boolean" && typeof data.lit === "boolean");
  return { kind: "sight", viewer: c.actor, from: square(data.from.at), to: square(data.to.at),
    seen: data.sees, clear: data.clear, lit: data.lit };
}

export function project(e: EvidenceService, source: SceneSource, c: SceneContext, revision: RevisionRecord): SceneFact {
  switch (source.type) {
    case "grid":
      requireEvidence(c.roomRev);
      return { kind: "room", room: room(source, e) };
    case "change": return change(e, source, c);
    case "trace": return trace(e, source, c, revision);
    case "table": {
      const f = source.fact;
      switch (f.kind) {
        case "decision":
          requireEvidence(c.stage === "approval" && c.respondsTo);
          return { kind: f.kind, approved: f.approved };
        case "ruling":
          requireEvidence(c.respondsTo && (!f.at || c.roomRev));
          return { kind: f.kind, decision: f.decision, reason: f.reason, at: f.at && square(f.at) };
        case "attendance":
          requireEvidence(c.stage === "actual");
          return { kind: f.kind, person: f.person, transition: f.transition, place: f.place };
        case "seat": return { kind: f.kind, person: f.person, table: f.table };
        case "reaction":
        case "intent": return { kind: f.kind, text: f.text };
      }
      break;
    }
    case "rehearsal": {
      const { row, id, call } = source;
      requireEvidence(c.stage === "rehearsal" && c.trial === String(id) && c.changeRef === null
        && row.applied && row.turn === e.scope.path.turn && row.chat === e.scope.chat && row.id < 0
        && Number.isSafeInteger(call) && call >= 0 && row.job === null);
      requireEvidence(e.db.query("SELECT 1 FROM trial WHERE user=? AND chat=? AND turn=? AND id=? AND status='open'")
        .get(e.user, row.chat, row.turn, id), "stale");
      e.bounded(row.value);
      return action(row.op, row.value, c);
    }
    case "trial": {
      const { chat, path } = e.scope;
      requireEvidence(chat && path.turn && c.trial === String(source.id) && Number.isSafeInteger(source.id));
      const row = e.db.query<{ name: string; status: TrialStatus; beat: string | null; at_clock: number | null; kept_until: number | null },
        [number, string, string, string, number]>(
        "SELECT name,status,beat,at_clock,kept_until FROM trial WHERE id=? AND user=? AND chat=? AND turn=? AND octet_length(name)+coalesce(octet_length(beat),0)<=?"
      ).get(source.id, e.user, chat, path.turn, e.host.bytes);
      requireEvidence(row && c.beat === row.beat && c.clock === row.at_clock, "stale");
      const { action } = source;
      if (action === "keepUntil") requireEvidence(row.status !== "open" || row.kept_until !== null);
      else requireEvidence(row.status === (action === "open" ? "open" : action === "drop" ? "dropped" : "kept"));
      requireEvidence(c.stage === (action === "keep" || action === "keepUntil" ? "actual" : "rehearsal"));
      return { kind: "trial", action, name: row.name, status: row.status, keptUntil: row.kept_until };
    }
  }
  requireEvidence(false);
}
