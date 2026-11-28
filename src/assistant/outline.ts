// How an Assistant tool reads a long value in pieces (a Build job's result, a chat's state view): whole where it fits in one answer, else as
// an outline of what it holds to read further into, or, where the call names where to begin, its JSON text from there, a piece at a time.
// What fits is the engine's own `engine.worldChars`, which the call's settings carry.

import type { JsonObject, JsonValue } from "rp-harness/contract";
import type { Reply } from "../iface/kit";
import type { Fields } from "../iface/texts";
import { isRecord } from "../shared/json";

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
