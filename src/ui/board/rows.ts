// Live §5.4. Only the typed projection drives navigation. Expanded JSON fields
// are untrusted text, never destinations, permissions or a source of new work.
import { isRecord } from "../../shared/json";
import type { BoardRange } from "../../shared/board";
import { duration, tokenWords } from "../words";
import type { BoardItem } from "./model";
import { captions, labels, words } from "./feed-words";

export type Field = BoardRange["field"];
export const fields: Field[] = ["event", "text", "thinking", "arguments", "result"];
const measure = 80;

export function noteLine(row: BoardItem) {
  const life = row.lifecycle;
  const facts: string[] = [labels[row.kind]];
  if (row.call !== undefined) facts.push("#" + row.call);
  if (life && "run" in life) facts.push(life.run);
  if (life && "after" in life) facts.push(words.after + " " + life.after);
  if (life && "status" in life) facts.push(life.status);
  if (life?.kind === "run_ended") facts.push(life.released ? words.released : words.unreleased);
  if (row.kind === "tool_ended" && row.result !== undefined) facts.push(row.result ? words.recorded : words.unknown);
  if (row.usage) facts.push(tokenWords(row.usage));
  return facts.join(" · ");
}

/** A provider's call id can occur more than once. Only follow the actual
 * invocation in the same run generation or the same agent's numbered attempt. */
export function related(row: BoardItem, all: readonly BoardItem[]) {
  return all.filter(other => {
    if (other.head.id !== row.head.id || row.id === other.id) return false;
    if (row.invocation) return row.invocation === other.invocation;
    return row.call !== undefined && row.attempt !== undefined && !!row.agent
      && row.agent.id === other.agent?.id && row.attempt === other.attempt && row.call === other.call;
  });
}

// Lay out long lines as well as paragraphs. Each page has at most the line
// budget, using a conventional 80-column text measure before browser wrapping.
export function sections(text: string, lines: number) {
  const starts = [0];
  let count = 0;
  for (let i = 0; i < text.length;) {
    let end = Math.min(i + measure, text.length);
    const newline = text.slice(i, end).indexOf("\n");
    if (newline >= 0) end = i + newline + 1;
    else if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end]!)) end--;
    i = end;
    if (++count === lines && i < text.length) {
      starts.push(i);
      count = 0;
    }
  }
  return starts;
}

export function tail(text: string, lines: number) {
  const { start } = livePage(text, lines);
  return (start ? "…" : "") + text.slice(start);
}

// Read at most one display window on a stream tick. A user paging back
// pins a boundary in the retained text, never a copy of a rolling buffer.
export function livePage(text: string, lines: number, edge?: { before: number } | { after: number }) {
  const boundary = (n: number) => n - Number(/[\uDC00-\uDFFF]/.test(text[n] ?? ""));
  if (edge && "after" in edge && edge.after < text.length) {
    const start = boundary(edge.after);
    const slice = text.slice(start, boundary(start + lines * measure));
    return { start, end: start + (sections(slice, lines)[1] ?? slice.length) };
  }
  const end = edge && "before" in edge ? boundary(Math.min(edge.before, text.length)) : text.length;
  let start = end;
  for (let i = 0; i < lines && start; i++) {
    const lo = Math.max(0, start - measure);
    const newline = text.slice(lo, start - 1).lastIndexOf("\n");
    start = newline < 0 ? lo : lo + newline + 1;
    if (/[\uDC00-\uDFFF]/.test(text[start] ?? "")) start++;
  }
  return { start, end };
}

function entries(value: unknown) {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function facts(value: unknown, keys: string[]): string[] {
  if (!isRecord(value)) return [];
  return keys.flatMap(key => {
    const v = value[key];
    if (typeof v === "number" && ["ms", "waitedMs", "wait"].includes(key)) {
      return [(key === "wait" ? words.retry + " " : "") + duration(v)];
    }
    const label = captions[key] ?? key[0].toUpperCase() + key.slice(1);
    return (typeof v === "string" && v.trim()) || typeof v === "number" || typeof v === "boolean"
      ? [label + " · " + (v === "owner" ? words.owner : String(v))] : [];
  });
}

function resultOf(value: unknown) {
  if (!isRecord(value)) return [];
  const lines = facts(value, ["error", "notKept"]);
  for (const part of entries(value.content)) {
    if (part.type === "text" && typeof part.text === "string") lines.push(part.text);
  }
  if (Array.isArray(value.reports)) for (const line of value.reports) {
    if (typeof line === "string") lines.push(words.report + " · " + line);
  }
  return lines;
}

// Arguments are an independently authorized field. Walk iteratively so a
// nested value cannot exhaust the stack. Binary attachments are never rendered.
function argumentsOf(value: unknown) {
  const pending = [{ key: words.arguments, value }];
  const lines: string[] = [];
  while (pending.length) {
    const item = pending.pop()!;
    if (isRecord(item.value) || Array.isArray(item.value)) {
      lines.push(item.key);
      if (isRecord(item.value) && item.value.type === "image") continue;
      for (const [key, child] of Object.entries(item.value).reverse()) pending.push({ key, value: child });
    } else lines.push(item.key + " · " + String(item.value));
  }
  return lines;
}

export function detailText(field: Field, text: string, row: BoardItem) {
  if (field === "text" || field === "thinking") return text;
  let event: unknown;
  try { event = JSON.parse(text); } catch { return null; }
  if (field === "arguments") return argumentsOf(event).join("\n");
  if (field === "result") return resultOf(event).join("\n") || null;
  if (!isRecord(event) || event.kind !== row.kind) return null;
  const lines = facts(event, ["lead", "definition", "operation", "connection", "model", "effort", "set", "tools",
    "messages", "deferred", "stop", "ms", "failure", "words", "status", "tries", "retries", "retried", "wait",
    "error", "reason", "why", "named", "used", "asked", "sent", "how", "waitedMs", "tool", "via", "clean",
    "rule", "hook", "outcome", "lane", "workflow", "phase", "by", "from", "to", "urgent", "wake", "taken",
    "window", "op", "part", "version", "order", "action", "change", "before", "after", "of", "done", "bytes",
    "turn", "sparedTokens", "costTokens", "tokens", "pictures", "time"]);
  if (row.kind === "call_ended") lines.push(...facts(event, ["thinkingSummary"]));
  if (row.kind === "call_failed") lines.push(...facts(event, ["at", "category"]));
  if (row.kind === "player_answered" && event.text === "") lines.push(words.go);
  if (["spoke", "heard", "intent", "said", "part_released", "player_answered"].includes(row.kind)
    && typeof event.text === "string" && event.text) lines.push(event.text);
  for (const tool of entries(event.toolCalls)) lines.push(...facts(tool, ["name"]));
  for (const permission of [event.permission, ...entries(event.permissions)]) {
    if (!isRecord(permission)) continue;
    lines.push(words.permission, ...facts(permission, ["lane", "setting"]), ...facts(permission.answer, ["go", "reason"]));
  }
  if (isRecord(event.refused)) lines.push(words.refused, ...facts(event.refused, ["by", "lane", "reason", "rule", "right", "error"]));
  if (isRecord(event.stretch)) {
    lines.push(...facts(event.stretch.cause, ["owner", "turn", "job"]), ...facts(event.stretch.took, ["words", "payloads"]));
  }
  lines.push(...facts(event.answer, ["go", "reason"]), ...facts(event.hit, ["limit", "value", "max"]),
    ...facts(event.job, ["agent", "state", "report"]), ...facts(event.stretch, ["key", "turn"]),
    ...facts(event.firing, ["rule", "title", "moment"]), ...facts(event.from, ["connection", "model"]),
    ...facts(event.to, ["connection", "model"]), ...facts(event.outcome, ["status", "released"]));
  if (row.kind === "tool_update") for (const line of resultOf(event.partial)) lines.push(line);
  for (const item of entries(event.items)) lines.push(...facts(item, ["text", "done", "tokens"]));
  for (const notice of entries(event.notices)) lines.push(...facts(notice, ["kind", "marker", "message"]));
  return lines.join("\n") || null;
}
