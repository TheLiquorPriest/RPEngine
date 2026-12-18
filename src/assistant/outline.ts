// How an Assistant tool reads a long value in pieces (a Build job's result, a chat's state view): whole where it fits in one answer, else as
// an outline of what it holds to read further into, or, where the call names where to begin, its JSON text from there, a piece at a time.
// What fits is the engine's own `engine.worldChars`, which the call's settings carry.

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { Reply } from "../iface/kit";
import type { Fields } from "../iface/texts";
import { isRecord } from "../shared/json";
import { getAt, parsePointer } from "../shared/json-patch";

/** What a value holds, as an outline shows it: how many members, items or characters; a number, true, false and null as they are. */
export function held(value: JsonValue): JsonValue {
  if (typeof value === "string") return { text: value.length };
  if (Array.isArray(value)) return { list: value.length };
  if (value !== null && typeof value === "object") return { object: Object.keys(value).length };
  return value;
}

/** A value as one answer holds it: whole, outlined, or a piece of its JSON text; `size` is the length of the whole text. */
export type Reading = { size: number } & (
  | { kind: "whole"; value: JsonValue }
  | { kind: "outline"; outline: JsonValue }
  | { kind: "piece"; from: number; to: number; next: number | null; text: string }
);

/** Reads `value` as one answer of at most `chars` characters holds it; with `offset`, the JSON text from there. */
export function readOf(value: JsonValue, chars: number, offset?: number): Reading {
  const json = JSON.stringify(value);
  if (offset !== undefined) {
    const from = Math.max(0, offset);
    const piece = json.slice(from, from + chars);
    const to = from + piece.length;
    return { size: json.length, kind: "piece", from, to, next: to < json.length ? to : null, text: piece };
  }
  if (json.length <= chars) return { size: json.length, kind: "whole", value };
  const outline = isRecord(value) ? Object.fromEntries(Object.entries(value).map(([key, each]) => [key, held(each)])) : Array.isArray(value) ? { list: value.length } : { text: json.length };
  return { size: json.length, kind: "outline", outline };
}

/** The lines a family answers a reading with: the whole value, its outline, a piece of its text. Each is a line of the family's answers; the outline's gets `size`, the piece's `from`, `to` and `size`. */
export interface ReadingLines {
  whole: string;
  outline: string;
  piece: string;
}

/** A reading as the answer a tool gives: its line, and its data (`base` first, then the value, its outline, or the piece with where to read on). */
export function readingAnswer(reply: Reply, reading: Reading, lines: ReadingLines, said: Fields, base: JsonObject): Reply {
  if (reading.kind === "whole") return reply.line(lines.whole, said).data({ ...base, value: reading.value });
  if (reading.kind === "outline") return reply.line(lines.outline, { ...said, size: reading.size }).data({ ...base, size: reading.size, outline: reading.outline });
  return reply.line(lines.piece, { ...said, from: reading.from, to: reading.to, size: reading.size }).data({ ...base, size: reading.size, offset: reading.from, next: reading.next, text: reading.text });
}

/** The lines a family reads a view at a pointer with: the three of a reading (`ReadingLines`), a pointer that cannot be read (it gets `at` and `why`) and one that points at nothing (`at`). */
export interface PointerLines extends ReadingLines {
  badPointer: string;
  nothingAt: string;
}

/**
 * A view read at a JSON pointer (`ask.at`, none for the whole) as one answer of `ask.chars` holds it (`readingAnswer`), or in pieces from `ask.offset`;
 * a pointer that cannot be read, or points at nothing, is a failed answer in the family's lines. `said` and `base` are the line's fields and the data that go
 * with every reading; the pointer is added to both.
 */
export function pointedAnswer(reply: Reply, view: JsonValue, ask: { at: string; offset: number | undefined; chars: number }, lines: PointerLines, said: Fields, base: JsonObject): Reply {
  let tokens: string[];
  try {
    tokens = parsePointer(ask.at);
  } catch (error) {
    return reply.line(lines.badPointer, { at: ask.at, why: error instanceof Error ? error.message : String(error) }).fail();
  }
  const value = getAt(view, tokens);
  if (value === undefined) return reply.line(lines.nothingAt, { at: ask.at }).fail();
  return readingAnswer(reply, readOf(value, ask.chars, ask.offset), lines, { ...said, at: ask.at }, { ...base, at: ask.at });
}
