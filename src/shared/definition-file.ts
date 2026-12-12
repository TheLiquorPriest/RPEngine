// A definition's file read and made again by RPE's own code (plan §5.4, §14 Agents): its header, the front matter between its two `---` lines, read
// field by field into values, and written back with any field but `name` (the file's) set to a value, added or taken out. Every line of a field that is
// not changed stays as it was, with its comments; a comment above a field stays above it; a field taken out loses its own lines only. A list keeps the
// form it was written in (one line or a block), and is written as a block where one line cannot hold it; a map is written as a block, an entry of a block
// map that is not changed keeping its lines. Fields are taken by name, so a field RPH does not read yet is written as any other. The Agents page's form
// and the Assistant's agent_save both make the file this way. A copy made under a new name (`renamed`) is the one write of `name`: a new name is a new
// agent. Plain code, no YAML library: the page runs it in the browser.

const OPEN = /^---[ \t]*\n/;
const CLOSE = /(^|\n)---[ \t]*(\n|$)/;
const FIELD = /^([A-Za-z][A-Za-z0-9_-]*)[ \t]*:(?=[ \t]|$)/;
/** A map's key at the start of an entry line, plain or quoted. */
const KEY = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#'"[\]{},:][^:#]*?)[ \t]*:(?=[ \t]|$)/;
/** A scalar YAML reads as something other than a text. */
const NOT_TEXT = /^(?:true|True|TRUE|false|False|FALSE|null|Null|NULL|~|[-+]?(?:\d[\d_]*)?\.?\d+(?:[eE][-+]?\d+)?|0x[0-9a-fA-F]+|0o[0-7]+|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;
const CLOSES: Readonly<Record<string, string>> = { "[": "]", "(": ")", "{": "}" };

export type HeaderScalar = string | number | boolean;
export type HeaderList = readonly string[];
export type HeaderMap = { readonly [key: string]: HeaderScalar | HeaderList };
/** A header field's value: a text (or a number or a yes/no), a list of names, or a map (`purposes`, `skills`, `limits`). */
export type HeaderValue = HeaderScalar | HeaderList | HeaderMap;

/** A header as read: each field's value by name, in the order written (null where the field is written with no value), and the fields whose value
 * this reader does not take (a text over several lines, a map in a map): those are kept as written, and can be set whole. */
export interface Header {
  fields: Record<string, HeaderValue | null>;
  unread: string[];
}

/** What `rewrite` sets: each field by name with its value, or null to take it out. `name` is the file's and is never set. */
export type HeaderSet = Readonly<Record<string, HeaderValue | null>> & { readonly name?: never };

interface Parts {
  /** The text before the header's lines (its `---` line), the header's lines, its closing `---` line, and the text after it. */
  head: string;
  lines: string[];
  fence: string;
  body: string;
  hasHeader: boolean;
}

function parts(text: string): Parts {
  const source = (text.startsWith("\uFEFF") ? text.slice(1) : text).replace(/\r\n?/g, "\n");
  const open = OPEN.exec(source);
  const close = open === null ? null : CLOSE.exec(source.slice(open[0].length));
  if (open === null || close === null) return { head: "", lines: [], fence: "", body: source, hasHeader: false };
  const rest = source.slice(open[0].length);
  return {
    head: open[0],
    lines: close.index === 0 ? [] : rest.slice(0, close.index).split("\n"),
    fence: close[0].slice(close[1].length),
    body: rest.slice(close.index + close[0].length),
    hasHeader: true,
  };
}

/** A file split into the lines of its header and its text; a file with no header has none, and its text is all of it. */
export function splitFile(text: string): { header: string[]; body: string; hasHeader: boolean } {
  const { lines, body, hasHeader } = parts(text);
  return { header: lines, body, hasHeader };
}

// ---- Reading -------------------------------------------------------------------------------------------------------------------------------------

/** Where a top-level field stands among the header's lines: its own line, and past its last (comments and blank lines after it are not its own). */
interface Span {
  name: string;
  start: number;
  end: number;
}

const isComment = (line: string): boolean => /^[ \t]*#/.test(line);
const isBlank = (line: string): boolean => /^[ \t]*$/.test(line);
const indentOf = (line: string): number => /^[ \t]*/.exec(line)?.[0].length ?? 0;

/** The lines from `start` that go on what `start` opens: indented lines (and `- ` lines, where `margin` allows them), up to the last that is not a comment. */
function extent(lines: readonly string[], start: number, margin: number, dashAtMargin: boolean): number {
  let end = start + 1;
  for (let j = start + 1; j < lines.length; j++) {
    const line = lines[j];
    if (isBlank(line) || isComment(line)) continue;
    const at = indentOf(line);
    if (at > margin || (dashAtMargin && at === margin && /^-(?:[ \t]|$)/.test(line.slice(at)))) end = j + 1;
    else break;
  }
  return end;
}

function spans(lines: readonly string[]): Span[] {
  const out: Span[] = [];
  for (let i = 0; i < lines.length; i++) {
    const field = FIELD.exec(lines[i]);
    if (field === null) continue;
    const end = extent(lines, i, 0, true);
    out.push({ name: field[1], start: i, end });
    i = end - 1;
  }
  return out;
}

/** A line with its comment cut off, from column `from`: a `#` after a space or at the start, outside quotes. */
function uncommented(line: string, from = 0): string {
  let quote: string | undefined;
  for (let i = from; i < line.length; i++) {
    const c = line.charAt(i);
    if (quote !== undefined) {
      if (quote === '"' && c === "\\") i++;
      else if (c === quote) quote = undefined;
      continue;
    }
    if ((c === '"' || c === "'") && (i === from || /[\s[{,:]/.test(line.charAt(i - 1)))) quote = c;
    else if (c === "#" && (i === from || /[ \t]/.test(line.charAt(i - 1)))) return line.slice(from, i).trimEnd();
  }
  return line.slice(from).trimEnd();
}

class Unread extends Error {}

function scalar(text: string): HeaderScalar | null {
  const t = text.trim();
  if (t.startsWith('"')) {
    try {
      const value: unknown = JSON.parse(t);
      if (typeof value === "string") return value;
    } catch {
      // A YAML escape JSON does not have: the field is not read here.
    }
    throw new Unread();
  }
  if (t.startsWith("'")) {
    if (!t.endsWith("'") || t.length < 2) throw new Unread();
    return t.slice(1, -1).replace(/''/g, "'");
  }
  if (t === "" || /^(?:null|Null|NULL|~)$/.test(t)) return null;
  if (/^[[{|>&*!%@`]/.test(t)) throw new Unread();
  if (/^(?:true|True|TRUE)$/.test(t)) return true;
  if (/^(?:false|False|FALSE)$/.test(t)) return false;
  if (/^[-+]?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?$/.test(t)) return Number(t);
  if (NOT_TEXT.test(t)) throw new Unread();
  return t;
}

function name(text: string): string {
  const value = scalar(text);
  if (typeof value !== "string") throw new Unread();
  return value;
}

/** A bracketed text (`[a, b]`, `{ k: v }`) cut at the commas outside brackets, parentheses, braces and an item's quotes, as RPH cuts a list. */
function cut(text: string): string[] {
  const inner = text.trim();
  const closer = CLOSES[inner.charAt(0)];
  if (closer === undefined || !inner.endsWith(closer)) throw new Unread();
  const items: string[] = [];
  const closers: string[] = [];
  let quote: string | undefined;
  let from = 1;
  for (let i = 1; i < inner.length - 1; i++) {
    const c = inner.charAt(i);
    if (quote !== undefined) {
      if (quote === '"' && c === "\\") i++;
      else if (c === quote && quote === "'" && inner.charAt(i + 1) === "'") i++;
      else if (c === quote) quote = undefined;
      continue;
    }
    if ((c === '"' || c === "'") && inner.slice(from, i).trim() === "") quote = c;
    else if (CLOSES[c] !== undefined) closers.push(CLOSES[c]);
    else if (c === "]" || c === ")" || c === "}") {
      if (closers.pop() !== c) throw new Unread();
    } else if (c === "," && closers.length === 0) {
      items.push(inner.slice(from, i).trim());
      from = i + 1;
    }
  }
  if (quote !== undefined || closers.length > 0) throw new Unread();
  const last = inner.slice(from, -1).trim();
  if (last !== "") items.push(last);
  if (items.some((item) => item === "")) throw new Unread();
  return items;
}

function flowList(text: string): string[] {
  return cut(text).map(name);
}

function flowMap(text: string): HeaderMap {
  const map: Record<string, HeaderScalar | HeaderList> = {};
  for (const entry of cut(text)) {
    const key = KEY.exec(entry);
    if (key === null) throw new Unread();
    const value = entry.slice(key[0].length).trim();
    const read = value.startsWith("[") ? flowList(value) : scalar(value);
    if (read === null) throw new Unread();
    map[name(key[1])] = read;
  }
  return map;
}

/** A value written from column `from` of `lines[0]` and on the lines under it, the content of a field or of a map's entry. */
function valueOf(lines: readonly string[], from: number, allowMap: boolean): HeaderValue | null {
  const own = uncommented(lines[0], from).trim();
  const content = lines.slice(1).filter((line) => !isBlank(line) && !isComment(line));
  if (own !== "") {
    if (own.startsWith("[") || (allowMap && own.startsWith("{"))) {
      const text = [own, ...lines.slice(1).map((line) => uncommented(line).trim())].join(" ");
      return own.startsWith("[") ? flowList(text) : flowMap(text);
    }
    if (content.length > 0) throw new Unread();
    return scalar(own);
  }
  if (content.length === 0) return null;
  if (/^-(?:[ \t]|$)/.test(content[0].trimStart())) return blockList(content);
  if (!allowMap) throw new Unread();
  return blockMap(lines.slice(1));
}

function blockList(content: readonly string[]): string[] {
  const at = indentOf(content[0]);
  return content.map((line) => {
    if (indentOf(line) !== at || !/^-(?:[ \t]|$)/.test(line.slice(at))) throw new Unread();
    return name(uncommented(line, at + 1));
  });
}

/** A block map's entries: each key's line and past its last line, among `lines`. */
function entries(lines: readonly string[]): { key: string; start: number; end: number; keyEnd: number }[] {
  const first = lines.find((line) => !isBlank(line) && !isComment(line));
  if (first === undefined) return [];
  const margin = indentOf(first);
  const out: { key: string; start: number; end: number; keyEnd: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isBlank(line) || isComment(line)) continue;
    const key = indentOf(line) === margin ? KEY.exec(line.slice(margin)) : null;
    if (key === null) throw new Unread();
    const end = extent(lines, i, margin, true);
    out.push({ key: name(key[1]), start: i, end, keyEnd: margin + key[0].length });
    i = end - 1;
  }
  return out;
}

function blockMap(lines: readonly string[]): HeaderMap {
  const map: Record<string, HeaderScalar | HeaderList> = {};
  for (const entry of entries(lines)) {
    const value = valueOf(lines.slice(entry.start, entry.end), entry.keyEnd, false);
    if (value === null || (typeof value === "object" && !Array.isArray(value))) throw new Unread();
    map[entry.key] = value as HeaderScalar | HeaderList;
  }
  return map;
}

/** The value of a field from its span, or undefined where this reader does not take it. */
function fieldValue(lines: readonly string[], span: Span): HeaderValue | null | undefined {
  const own = lines.slice(span.start, span.end);
  const field = FIELD.exec(own[0]);
  try {
    return valueOf(own, field === null ? 0 : field[0].length, true);
  } catch (error) {
    if (error instanceof Unread) return undefined;
    throw error;
  }
}

/** A definition's header read field by field. A file with no header reads as one with no fields. */
export function readHeader(text: string): Header {
  const { lines } = parts(text);
  const fields: Record<string, HeaderValue | null> = {};
  const unread: string[] = [];
  for (const span of spans(lines)) {
    if (Object.hasOwn(fields, span.name) || unread.includes(span.name)) continue;
    const value = fieldValue(lines, span);
    if (value === undefined) unread.push(span.name);
    else fields[span.name] = value;
  }
  return { fields, unread };
}

// ---- Writing -------------------------------------------------------------------------------------------------------------------------------------

function same(a: HeaderValue | null, b: HeaderValue | null): boolean {
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return a === b;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => item === b[i]);
  const am = a as HeaderMap;
  const bm = b as HeaderMap;
  const keys = Object.keys(am);
  return keys.length === Object.keys(bm).length && keys.every((key) => Object.hasOwn(bm, key) && same(am[key], bm[key]));
}

/** Whether a text reads back as itself written plain on a line of a block. */
function blockPlain(text: string): boolean {
  return (
    text !== "" &&
    text === text.trim() &&
    !/[\n\r\t]/.test(text) &&
    !/^[[\]{}#&*!|>'"%@`,]/.test(text) &&
    !/^[-?:](?:\s|$)/.test(text) &&
    !/:(?:\s|$)/.test(text) &&
    !/\s#/.test(text) &&
    !NOT_TEXT.test(text)
  );
}

/** Whether a name reads back as itself written plain in a one-line list: RPH cuts such a list only at the commas outside brackets, parentheses and braces. */
function flowPlain(text: string): boolean {
  if (!blockPlain(text)) return false;
  const closers: string[] = [];
  for (const c of text) {
    if (CLOSES[c] !== undefined) closers.push(CLOSES[c]);
    else if (c === "]" || c === ")" || c === "}") {
      if (closers.pop() !== c) return false;
    } else if (c === "," && closers.length === 0) return false;
  }
  return closers.length === 0;
}

function keyText(key: string): string {
  return /^[A-Za-z_][A-Za-z0-9_-]*$/.test(key) ? key : JSON.stringify(key);
}

/** The comment written after a value on its line, with the space before it; empty where there is none. */
function trailing(line: string, from: number): string {
  const value = uncommented(line, from);
  const rest = line.slice(from + value.length);
  return /^[ \t]+#/.test(rest) ? rest : "";
}

/**
 * A text or a list as written after `lead` (`model:`, `given:`, `  batch:`), where `old` is how it was written from column `from` of its first line. A
 * list stays a block of `- ` lines at `indent` where it was one, and is one where a line cannot hold its names plain; else it is one line.
 */
function valueLines(lead: string, value: HeaderScalar | HeaderList, old: readonly string[] | undefined, from: number, indent: string): string[] {
  const comment = old !== undefined && old.length === 1 ? trailing(old[0], from) : "";
  if (!Array.isArray(value)) {
    const scalar = value as HeaderScalar;
    return [`${lead} ${typeof scalar === "string" && !blockPlain(scalar) ? JSON.stringify(scalar) : String(scalar)}${comment}`];
  }
  const items = value as HeaderList;
  const wasBlock = old !== undefined && uncommented(old[0], from).trim() === "" && old.slice(1).some((line) => /^[ \t]*-(?:[ \t]|$)/.test(line));
  if (items.length === 0 || (!wasBlock && (items.every(flowPlain) || !items.every(blockPlain)))) {
    return [`${lead} [${items.map((item) => (flowPlain(item) ? item : JSON.stringify(item))).join(", ")}]${comment}`];
  }
  return [`${lead}${comment}`, ...items.map((item) => `${indent}- ${blockPlain(item) ? item : JSON.stringify(item)}`)];
}

/** A changed map's lines: a block, each entry of a block map already written that is not changed kept as it was, with the comments among them. */
function mapLines(field: string, value: HeaderMap, old: readonly string[] | undefined, from: number): string[] {
  const keys = Object.keys(value);
  if (keys.length === 0) return [`${field}: {}`];
  let kept: string[] | undefined;
  if (old !== undefined && uncommented(old[0], from).trim() === "") {
    try {
      const inner = old.slice(1);
      const found = entries(inner);
      const margin = found.length === 0 ? "  " : (/^[ \t]*/.exec(inner[found[0].start])?.[0] ?? "  ");
      const out = [old[0]];
      let at = 0;
      for (const entry of found) {
        out.push(...inner.slice(at, entry.start));
        at = entry.end;
        if (!Object.hasOwn(value, entry.key)) continue;
        const own = inner.slice(entry.start, entry.end);
        const was = valueOf(own, entry.keyEnd, false);
        if (was !== null && same(was as HeaderValue, value[entry.key])) out.push(...own);
        else out.push(...valueLines(own[0].slice(0, entry.keyEnd), value[entry.key], own, entry.keyEnd, `${margin}  `));
      }
      out.push(...inner.slice(at));
      const known = new Set(found.map((entry) => entry.key));
      for (const key of keys) if (!known.has(key)) out.push(...valueLines(`${margin}${keyText(key)}:`, value[key], undefined, 0, `${margin}  `));
      kept = out;
    } catch (error) {
      if (!(error instanceof Unread)) throw error;
    }
  }
  return kept ?? [`${field}:`, ...keys.flatMap((key) => valueLines(`  ${keyText(key)}:`, value[key], undefined, 0, "    "))];
}

function fieldLines(field: string, value: HeaderValue, old: readonly string[] | undefined): string[] {
  const from = old === undefined ? 0 : (FIELD.exec(old[0])?.[0].length ?? 0);
  if (typeof value === "object" && !Array.isArray(value)) return mapLines(field, value as HeaderMap, old, from);
  const indent = old?.slice(1).find((line) => /^[ \t]*-(?:[ \t]|$)/.test(line))?.match(/^[ \t]*/)?.[0] ?? "  ";
  return valueLines(old === undefined ? `${field}:` : old[0].slice(0, from), value as HeaderScalar | HeaderList, old, from, indent);
}

/**
 * The file with each field of `set` written into its header (null takes the field out) and, where `body` is given, its text replaced. A field whose
 * value is what the header already says keeps its lines; a changed one is written where it stands; a new one goes at the header's end.
 */
export const rewrite: (file: string, set: HeaderSet, body?: string) => string = written;

/** The file as a copy of it under another name: its header's `name:` is `name`, where it stands (at the header's end where it has none), every other line as it was. */
export function renamed(file: string, name: string): string {
  return written(file, { name });
}

function written(file: string, set: Readonly<Record<string, HeaderValue | null>>, body?: string): string {
  const source = parts(file);
  let lines = source.lines;
  for (const [field, value] of Object.entries(set) as [string, HeaderValue | null][]) {
    const span = spans(lines).find((s) => s.name === field);
    if (span === undefined) {
      if (value !== null) lines = [...lines, ...fieldLines(field, value, undefined)];
      continue;
    }
    if (value === null) {
      lines = [...lines.slice(0, span.start), ...lines.slice(span.end)];
      continue;
    }
    const was = fieldValue(lines, span);
    if (was !== undefined && same(was, value)) continue;
    const old = lines.slice(span.start, span.end);
    lines = [...lines.slice(0, span.start), ...fieldLines(field, value, was === undefined ? undefined : old), ...lines.slice(span.end)];
  }
  const text = body ?? source.body;
  if (!source.hasHeader) return `---\n${lines.map((line) => `${line}\n`).join("")}---\n${text}`;
  const fence = text !== "" && !source.fence.endsWith("\n") ? `${source.fence}\n` : source.fence;
  return `${source.head}${lines.map((line) => `${line}\n`).join("")}${fence}${text}`;
}

// ---- YAML part writer (single-key editor, 4.01-definitions.md §6 & §9) ---------------------------------------------------------------------------

/** Any value a YAML part of an agent's folder (or a profile's) may hold: scalars, `~` (null), lists, and nested mappings. */
export type YamlValue = string | number | boolean | null | readonly YamlValue[] | { readonly [key: string]: YamlValue };

/** A YAML 1.1/1.2 boolean or null word that must be quoted when written as a mapping key. */
const YAML_KEYWORD = /^(?:true|false|null|yes|no|on|off|y|n|~)$/i;

/** Formats a mapping key: bare when a safe plain identifier, else double-quoted. */
function yamlKeyText(key: string): string {
  return /^[A-Za-z_][A-Za-z0-9_-]*$/.test(key) && !YAML_KEYWORD.test(key) ? key : JSON.stringify(key);
}

/** Formats a scalar for an agent folder's YAML file: strings quoted (4.01-definitions.md §2.1), null as `~`, booleans and numbers plain. */
function yamlScalarText(value: string | number | boolean | null): string {
  if (value === null) return "~";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return String(value);
  return JSON.stringify(value);
}

/** Formats `key: value` as YAML lines at `indent` spaces, keeping any inline `comment` on the key's own line. */
function yamlEntryLines(key: string, value: YamlValue, indent: number, comment = "", keyPrefix?: string): string[] {
  const pad = " ".repeat(indent);
  const head = keyPrefix ?? `${pad}${yamlKeyText(key)}:`;
  if (value === null || typeof value !== "object") return [`${head} ${yamlScalarText(value)}${comment}`];
  if (Array.isArray(value)) {
    if (value.length === 0) return [`${head} []${comment}`];
    const items = value as readonly YamlValue[];
    return [
      `${head}${comment}`,
      ...items.flatMap((item) => {
        if (item === null || typeof item !== "object") return [`${pad}  - ${yamlScalarText(item)}`];
        if (Array.isArray(item)) return [`${pad}  - ${JSON.stringify(item)}`];
        const pairs = Object.entries(item as Record<string, YamlValue>);
        if (pairs.length === 0) return [`${pad}  - {}`];
        const [firstKey, firstVal] = pairs[0]!;
        const firstLines = yamlEntryLines(firstKey, firstVal, indent + 4);
        const firstHead = `${pad}  - ${firstLines[0]!.slice(indent + 4)}`;
        return [firstHead, ...firstLines.slice(1), ...pairs.slice(1).flatMap(([ck, cv]) => yamlEntryLines(ck, cv, indent + 4))];
      }),
    ];
  }
  const pairs = Object.entries(value as Record<string, YamlValue>);
  if (pairs.length === 0) return [`${head} {}${comment}`];
  return [`${head}${comment}`, ...pairs.flatMap(([ck, cv]) => yamlEntryLines(ck, cv, indent + 2))];
}

/** Wraps `value` in nested mappings for `rest` (`["a", "b"]` -> `{ a: { b: value } }`). */
function wrapNested(rest: readonly string[], value: YamlValue): YamlValue {
  let out: YamlValue = value;
  for (let i = rest.length - 1; i >= 0; i--) out = { [rest[i]!]: out };
  return out;
}

/** Matches a YAML mapping key at column 0 of a sliced line: double-quoted, single-quoted, or plain up to the first `:` followed by space/tab/end. */
const YAML_KEY_AT = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#'"[\]{},?][^\n]*?)[ \t]*:(?=[ \t]|$)/;

function parseYamlKey(raw: string): string | null {
  if (raw.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === "string" ? parsed : null;
    } catch {
      return null;
    }
  }
  if (raw.startsWith("'")) return raw.length >= 2 && raw.endsWith("'") ? raw.slice(1, -1).replace(/''/g, "'") : null;
  // A plain key cannot contain an inline comment (` #`).
  if (/[ \t]#/.test(raw)) return null;
  return raw.trimEnd();
}

interface YamlEntry {
  key: string;
  at: number;
  end: number;
  indent: number;
  /** Column right after the `:` on `lines[at]`. */
  keyEnd: number;
}

/** Block-mapping entries at exact `indent` inside `lines[from..to)`, each ending at its last deeper non-blank/non-comment line. */
function yamlEntries(lines: readonly string[], from: number, to: number, indent: number): YamlEntry[] {
  const out: YamlEntry[] = [];
  for (let i = from; i < to; i++) {
    const line = lines[i] ?? "";
    if (isBlank(line) || isComment(line)) continue;
    if (indentOf(line) !== indent) continue;
    const sliced = line.slice(indent);
    if (/^-(?:[ \t]|$)/.test(sliced)) continue;
    const m = YAML_KEY_AT.exec(sliced);
    if (m === null) continue;
    const key = parseYamlKey(m[1]!);
    if (key === null) continue;
    let end = i + 1;
    for (let j = i + 1; j < to; j++) {
      const next = lines[j] ?? "";
      if (isBlank(next)) continue;
      const ci = indentOf(next);
      if (isComment(next)) {
        if (ci <= indent) break;
        continue;
      }
      if (ci > indent || (ci === indent && /^-(?:[ \t]|$)/.test(next.slice(ci)))) end = j + 1;
      else break;
    }
    out.push({ key, at: i, end, indent, keyEnd: indent + m[0].length });
    i = end - 1;
  }
  return out;
}

/** Child mapping indent under `entry`, or null if `entry` has an inline value or no block-mapping children. */
function yamlChildIndent(lines: readonly string[], entry: YamlEntry): number | null {
  const inline = uncommented(lines[entry.at] ?? "", entry.keyEnd).trim();
  if (inline !== "") return null;
  for (let i = entry.at + 1; i < entry.end; i++) {
    const line = lines[i] ?? "";
    if (isBlank(line) || isComment(line)) continue;
    const ci = indentOf(line);
    return ci > entry.indent && !/^-(?:[ \t]|$)/.test(line.slice(ci)) ? ci : null;
  }
  return null;
}

/** Parses a simple inline flow mapping (`{ a: "on", b: ~ }`) into a record, or null if not one. */
function parseFlowObject(text: string): Record<string, YamlValue> | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null;
  try {
    const items = cut(trimmed);
    const out: Record<string, YamlValue> = {};
    for (const item of items) {
      const m = YAML_KEY_AT.exec(item);
      if (m === null) return null;
      const k = parseYamlKey(m[1]!);
      if (k === null) return null;
      const raw = item.slice(m[0].length).trim();
      if (raw.startsWith("{")) {
        const nested = parseFlowObject(raw);
        if (nested === null) return null;
        out[k] = nested;
      } else if (raw.startsWith("[")) {
        out[k] = cut(raw).map((el) => scalar(el));
      } else {
        out[k] = scalar(raw);
      }
    }
    return out;
  } catch {
    return null;
  }
}

/** Sets or removes `path` inside a nested plain object (mutating a cloned copy); returns undefined if empty after removal. */
function setInObject(obj: Record<string, YamlValue>, path: readonly string[], value: YamlValue | undefined): Record<string, YamlValue> | undefined {
  const out: Record<string, YamlValue> = { ...obj };
  const [head, ...rest] = path;
  if (head === undefined) return out;
  if (rest.length === 0) {
    if (value === undefined) delete out[head];
    else out[head] = value;
  } else {
    const cur = out[head];
    const base = cur !== null && typeof cur === "object" && !Array.isArray(cur) ? (cur as Record<string, YamlValue>) : {};
    if (value === undefined && (cur === null || typeof cur !== "object" || Array.isArray(cur))) return Object.keys(out).length === 0 ? undefined : out;
    const next = setInObject(base, rest, value);
    if (next === undefined) delete out[head];
    else out[head] = next;
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

/** Whether any line in `lines[from..to)` holds YAML content (not blank and not a comment). */
function hasContent(lines: readonly string[], from: number, to: number): boolean {
  for (let i = from; i < to; i++) {
    const line = lines[i] ?? "";
    if (!isBlank(line) && !isComment(line)) return true;
  }
  return false;
}

/**
 * Sets or removes one key (by its segment `path`, e.g. `["limits", "calls"]` or `["pins", "notes/style.md"]`) in a YAML part
 * of an agent's folder (or a profile's), leaving every other line and comment byte-for-byte intact, and creating the file's
 * text when `text` is empty. Pass `null` to write `~`; pass `undefined` to remove the key (and any parent mapping left empty,
 * so no dangling `parent:` is left to read as `~`).
 */
export function setYamlKey(text: string, path: readonly string[], value: YamlValue | undefined): string {
  if (path.length === 0) return text;
  const crlf = text.includes("\r\n");
  const eol = crlf ? "\r\n" : "\n";
  const normalized = crlf ? text.replace(/\r\n/g, "\n") : text;
  const hasTrailingNewline = normalized.endsWith("\n");
  const lines = normalized === "" ? [] : (hasTrailingNewline ? normalized.slice(0, -1) : normalized).split("\n");

  // Walk down existing block-mapping levels along `path`.
  const chain: YamlEntry[] = [];
  let from = 0;
  let to = lines.length;
  let indent = 0;
  for (let i = 0; i < path.length; i++) {
    const found = yamlEntries(lines, from, to, indent).find((e) => e.key === path[i]);
    if (found === undefined) break;
    chain.push(found);
    if (i === path.length - 1) break;
    const child = yamlChildIndent(lines, found);
    if (child === null) break;
    from = found.at + 1;
    to = found.end;
    indent = child;
  }

  const deepest = chain.at(-1);
  const depth = chain.length;

  if (value === undefined) {
    // Removing a key.
    if (depth === 0) return text;
    if (depth < path.length) {
      // Key might live inside an inline flow mapping on `deepest`.
      const inline = uncommented(lines[deepest!.at] ?? "", deepest!.keyEnd).trim();
      const flow = parseFlowObject(inline);
      if (flow === null) return text;
      const updated = setInObject(flow, path.slice(depth), undefined);
      const comment = trailing(lines[deepest!.at] ?? "", deepest!.keyEnd);
      const prefix = (lines[deepest!.at] ?? "").slice(0, deepest!.keyEnd);
      if (updated === undefined) {
        lines.splice(deepest!.at, deepest!.end - deepest!.at);
        pruneEmptyAncestors(lines, path, depth - 1);
      } else {
        const replacement = yamlEntryLines(deepest!.key, updated, deepest!.indent, comment, prefix);
        lines.splice(deepest!.at, deepest!.end - deepest!.at, ...replacement);
      }
      return lines.length === 0 ? "" : `${lines.join(eol)}${eol}`;
    }
    // Exact key found at `deepest`.
    lines.splice(deepest!.at, deepest!.end - deepest!.at);
    pruneEmptyAncestors(lines, path, depth - 1);
    return lines.length === 0 ? "" : `${lines.join(eol)}${eol}`;
  }

  // Setting a key.
  if (depth === path.length) {
    // Exact key exists at `deepest`: replace its span, preserving key spelling and inline comment on scalar lines.
    const ownLine = lines[deepest!.at] ?? "";
    const comment = deepest!.end === deepest!.at + 1 ? trailing(ownLine, deepest!.keyEnd) : "";
    const prefix = ownLine.slice(0, deepest!.keyEnd);
    const replacement = yamlEntryLines(deepest!.key, value, deepest!.indent, comment, prefix);
    lines.splice(deepest!.at, deepest!.end - deepest!.at, ...replacement);
    return `${lines.join(eol)}${eol}`;
  }

  if (deepest !== undefined && yamlChildIndent(lines, deepest) === null) {
    // An ancestor exists with an inline value (e.g. `limits: ~` or `skills: { a: "on" }`) or empty mapping (`limits:`).
    const ownLine = lines[deepest.at] ?? "";
    const inline = uncommented(ownLine, deepest.keyEnd).trim();
    const comment = deepest.end === deepest.at + 1 ? trailing(ownLine, deepest.keyEnd) : "";
    const prefix = ownLine.slice(0, deepest.keyEnd);
    const flow = parseFlowObject(inline);
    const merged = flow !== null ? (setInObject(flow, path.slice(depth), value) ?? {}) : wrapNested(path.slice(depth), value);
    const replacement = yamlEntryLines(deepest.key, merged, deepest.indent, comment, prefix);
    lines.splice(deepest.at, deepest.end - deepest.at, ...replacement);
    return `${lines.join(eol)}${eol}`;
  }

  // Deepest is either undefined (add at top level) or an existing block mapping missing `path[depth]`.
  const addedKey = path[depth]!;
  const addedVal = wrapNested(path.slice(depth + 1), value);
  if (deepest === undefined) {
    const added = yamlEntryLines(addedKey, addedVal, 0);
    lines.push(...added);
  } else {
    const child = yamlChildIndent(lines, deepest) ?? deepest.indent + 2;
    const added = yamlEntryLines(addedKey, addedVal, child);
    lines.splice(deepest.end, 0, ...added);
  }
  return `${lines.join(eol)}${eol}`;
}

/** Removes any ancestor mapping along `path[0..count)` that now holds zero YAML entries. */
function pruneEmptyAncestors(lines: string[], path: readonly string[], count: number): void {
  for (let target = count - 1; target >= 0; target--) {
    let from = 0;
    let to = lines.length;
    let indent = 0;
    let anc: YamlEntry | undefined;
    for (let i = 0; i <= target; i++) {
      anc = yamlEntries(lines, from, to, indent).find((e) => e.key === path[i]);
      if (anc === undefined) break;
      if (i < target) {
        const child = yamlChildIndent(lines, anc);
        if (child === null) {
          anc = undefined;
          break;
        }
        from = anc.at + 1;
        to = anc.end;
        indent = child;
      }
    }
    if (anc === undefined) break;
    const inline = uncommented(lines[anc.at] ?? "", anc.keyEnd).trim();
    if (inline !== "" || hasContent(lines, anc.at + 1, anc.end)) break;
    lines.splice(anc.at, anc.end - anc.at);
  }
}

/** Convenience wrapper: removes one key from a YAML part (`setYamlKey(text, path, undefined)`). */
export function removeYamlKey(text: string, path: readonly string[]): string {
  return setYamlKey(text, path, undefined);
}

/** Applies several single-key YAML edits in order, leaving every untouched line and comment byte-for-byte intact. */
export function setYamlKeys(text: string, edits: readonly { path: readonly string[]; value: YamlValue | undefined }[]): string {
  return edits.reduce((cur, edit) => setYamlKey(cur, edit.path, edit.value), text);
}
