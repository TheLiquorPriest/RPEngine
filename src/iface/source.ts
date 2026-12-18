// Where a recorded value comes from, how exact it is and how it stands (plan §6.6, `4.01.md` §7,
// task 4.66): every operation that makes a named thing or sets a value can carry them. `improvised`
// marks what the call improvised, with who made it; legacy `invented` is read as `improvised` via
// `normalizeSourceKind`. Missing-source, missing-gap-check, and missing-consent marks are gone.

import type { AgentRef } from "../shared/host-contracts";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { normalizeSourceKind } from "../shared/moves";
import { type ChangeInput, PRECISIONS, SOURCES, STANDINGS, type Precision, type Source, type Standing } from "../store/types";
import { oneOf, type Reply, TEXT } from "./kit";

/** What an agent may name as a source: every kind the store keeps but an import, which only a migration writes. */
export const SOURCE_KINDS = SOURCES.filter((s) => s !== "import");

/** Source kinds accepted in tool schemas, including legacy `invented` normalized to `improvised` (4.01-crossing.md §3.2). */
const SOURCE_INPUT_KINDS = [...SOURCE_KINDS, "invented"] as const;

/**
 * The schema of the three arguments every writing operation takes: a source is its kind alone
 * ("prose") or an object with its kind (`from`) and what it cites, and precision and standing are
 * drawn from their fixed choices. RPH/Pi checks them before the tool runs.
 */
export const PROVENANCE_PROPERTIES: Record<string, JsonObject> = {
  source: {
    anyOf: [
      oneOf(SOURCE_INPUT_KINDS),
      { type: "object", properties: { from: oneOf(SOURCE_INPUT_KINDS), lore: TEXT, message: TEXT, roll: TEXT }, required: ["from"] },
    ],
  },
  precision: oneOf(PRECISIONS),
  standing: oneOf(STANDINGS),
};

/** A source as the call gave it: its kind and what it cites. */
export interface Cited {
  from: Source;
  lore?: string;
  message?: string;
  roll?: string;
}

/** An operation's provenance as read: what the store keeps on each of its changes. */
export interface Provenance {
  source: Cited | null;
  precision: Precision | null;
  standing: Standing | null;
  marks: string[];
}

/**
 * The provenance of what the engine fills in from the world itself (an account's authored opening, a
 * value drawn from the world's tables): no call said it, so it never carries a call's provenance. It
 * comes from the world's defaults and stands as assumed (plan §6.6), so the world state counts it
 * among what is not settled.
 */
export const FILLED_IN: Provenance = { source: { from: "default" }, precision: null, standing: "assumed", marks: [] };

/** Why provenance could not be read: which argument, and what it may be. */
export interface Unreadable {
  field: string;
  value: JsonValue;
  choices: readonly string[];
}

const text = (v: JsonValue | undefined): string | undefined => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);

/** Reads `source`, `precision` and `standing` off an operation. Absent is fine; legacy `invented` reads as `improvised`; present and not one of the choices cannot be read. */
export function provenanceOf(op: JsonObject, _agent: AgentRef): Provenance | Unreadable {
  const precision = op.precision;
  if (precision !== undefined && !(PRECISIONS as readonly JsonValue[]).includes(precision)) return { field: "precision", value: precision, choices: PRECISIONS };
  const standing = op.standing;
  if (standing !== undefined && !(STANDINGS as readonly JsonValue[]).includes(standing)) return { field: "standing", value: standing, choices: STANDINGS };
  const given = op.source;
  let source: Cited | null = null;
  if (given !== undefined && given !== null) {
    const rawFrom = typeof given === "object" && !Array.isArray(given) ? given.from : given;
    const from = typeof rawFrom === "string" ? normalizeSourceKind(rawFrom) : rawFrom;
    if (!(SOURCE_KINDS as readonly JsonValue[]).includes(from ?? null)) return { field: "source.from", value: rawFrom ?? null, choices: SOURCE_KINDS };
    const cites = typeof given === "object" && !Array.isArray(given) ? given : {};
    source = { from: from as Source };
    const lore = text(cites.lore);
    const message = text(cites.message);
    const roll = text(cites.roll);
    if (lore !== undefined) source.lore = lore;
    if (message !== undefined) source.message = message;
    if (roll !== undefined) source.roll = roll;
  }
  return { source, precision: (precision as Precision | undefined) ?? null, standing: (standing as Standing | undefined) ?? null, marks: [] };
}

/** Emits the `improvised` answer line when `prov` records an improvised write (`4.01.md` §7, task 4.66 (c)). Optional `box` flags (`raised` / `asked`) are hooks for 4.67. */
export function emitImprovisedLine(
  reply: Reply,
  n: number,
  op: string,
  prov: Provenance | undefined,
  by?: string,
  box?: { raised?: boolean; asked?: boolean },
): void {
  if (prov === undefined) return;
  for (const mark of prov.marks) reply.mark(mark);
  if (prov.source?.from !== "improvised") return;
  reply.line("improvised", {
    n,
    op,
    ...(by !== undefined && by !== "" ? { by } : {}),
    ...(box?.raised === true ? { raised: true } : {}),
    ...(box?.asked === true ? { asked: true } : {}),
  });
}

/** The provenance as an answer's data shows it. */
export function provenanceData(p: Provenance): JsonObject {
  const out: JsonObject = {};
  if (p.source) {
    const s: JsonObject = { from: p.source.from };
    if (p.source.lore !== undefined) s.lore = p.source.lore;
    if (p.source.message !== undefined) s.message = p.source.message;
    if (p.source.roll !== undefined) s.roll = p.source.roll;
    out.source = s;
  }
  if (p.precision !== null) out.precision = p.precision;
  if (p.standing !== null) out.standing = p.standing;
  return out;
}

/** What a write cites besides its source's kind, as the store keeps it on each change (`cite`); null when nothing is cited. */
export function citeOf(p: Provenance): JsonObject | null {
  const s = provenanceData(p).source;
  if (typeof s !== "object" || s === null || Array.isArray(s)) return null;
  const { from: _from, ...cites } = s;
  return Object.keys(cites).length > 0 ? cites : null;
}

/** What a change keeps of a write's provenance (`stampOf`): the story's and the cast's writes carry it per write. */
export type Stamp = Pick<ChangeInput, "source" | "precision" | "standing" | "cite">;

/** The provenance as the store keeps it on a change: its source's kind, how exact, how sure, and what it cites. */
export function stampOf(p: Provenance): Stamp {
  return { source: p.source?.from ?? null, precision: p.precision, standing: p.standing, cite: citeOf(p) };
}

/**
 * The provenance an item of a tool that records what it can read carries (`story_record`, `cast_update`, a character's own tools): an
 * argument of it that cannot be read is left out and returned with the choices it was one of, so the item is recorded without it and
 * the answer says so, never refused for it.
 */
export function provenanceLeniently(given: JsonObject, agent: AgentRef): { prov: Provenance; left: Unreadable[] } {
  const rest: JsonObject = { ...given };
  const left: Unreadable[] = [];
  for (;;) {
    const read = provenanceOf(rest, agent);
    if (!("field" in read)) return { prov: read, left };
    left.push(read);
    delete rest[read.field.split(".")[0] as string];
  }
}
