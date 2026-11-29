// The merge of an update into a file of the user's own (D58): his file, the shipped text it was made from and the shipped
// file now, three ways. What the update changed and he did not is taken, what he changed and the update did not is kept, and
// a place both changed differently is not settled here: it is marked in the text, with his lines and the update's, for him to
// settle. Nothing here writes a file (`service.ts` does, on his press), and nothing here reads one.
//
// A file with a header between `---` lines (a definition, a rule, a skill) has its header merged key by key before its text is
// merged by lines, since a header is where an update's changes most often land and where a merge by lines most often stops
// for nothing: a key the update added comes in, a key he added stays, a key both gave different values is a place to settle,
// a list (`tools: [a, b]`, or one item to a line) is merged item by item and holds no item twice, and a key that holds keys of
// its own (`skills:`) is merged the same way one level down. A header this cannot read key by key is merged by lines.
//
// The text is merged by the changes each side made to the shipped text, each a run of lines replaced: two changes that take
// none of the same lines are both made, also when they touch (he added a block after a paragraph the update reworded: the
// reworded paragraph, then his block), and two that take the same lines differently are a place to settle. Where both added
// lines at the file's end, the update's come first and his after them: what he appended stays at the end of the new text.

import { diffOf, linesOf } from "./defaults";

/** One place a merge left for the user to settle: where it is in the merged text, and his lines and the update's as they stand between its marks. */
export interface MergeConflict {
  /** The line of its opening mark in the merged text, from 1. */
  line: number;
  /** Whether it is in the file's header or in its text. */
  part: "header" | "body";
  /** For a key of the header: its name, a key inside a key as `skills.voice`. */
  key?: string;
  mine: string[];
  theirs: string[];
}

/** What a merge came to: the merged text, whether nothing in it is left to settle, and the places that are. */
export interface Merged {
  text: string;
  clean: boolean;
  conflicts: MergeConflict[];
}

/** The words after the marks of a place to settle: whose lines stand above the middle mark, and whose below it. */
export interface MergeMarks {
  mine: string;
  theirs: string;
}

export interface MergeOptions {
  /** The most line pairs a difference compares one by one (the setting `files.diffCells`); none, where left out. */
  cells?: number;
  marks?: MergeMarks;
}

/** The marks of a place to settle, each at the start of a line of its own: his lines follow the first, the update's the middle one. */
export const MERGE_MARKS = { open: "<<<<<<<", middle: "=======", close: ">>>>>>>" } as const;

/** A text without what only its bytes hold: a byte order mark, and the carriage return before each line break. */
export function plainText(text: string): string {
  return (text.startsWith("\uFEFF") ? text.slice(1) : text).replace(/\r\n/g, "\n");
}

// ---------------------------------------------------------------- lines, three ways

/** One change a side made to the base: its lines from `start` up to `end` replaced by `lines` (none of them, where it only added). */
interface Hunk {
  start: number;
  end: number;
  lines: string[];
}

type Span = Pick<Hunk, "start" | "end">;

/** A run of merged lines, or a place both sides changed, with what each made of it. */
type Piece = { lines: string[] } | { base: string[]; mine: string[]; theirs: string[] };

function sameLines(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((line, i) => line === b[i]);
}

function hunksOf(base: readonly string[], side: readonly string[], cells: number): Hunk[] {
  const out: Hunk[] = [];
  let at = 0;
  let open: Hunk | null = null;
  for (const op of diffOf(base, side, cells)) {
    if (op.op === "same") {
      open = null;
      at++;
      continue;
    }
    if (open === null) {
      open = { start: at, end: at, lines: [] };
      out.push(open);
    }
    if (op.op === "removed") open.end = ++at;
    else open.lines.push(op.text);
  }
  return out;
}

/** Whether two changes take any of the same lines: two that only add do where they add at one place, and one that only adds does inside what the other replaces, never at its edge. */
function overlap(a: Span, b: Span): boolean {
  const adds = (s: Span): boolean => s.start === s.end;
  if (adds(a) && adds(b)) return a.start === b.start;
  if (adds(a)) return b.start < a.start && a.start < b.end;
  if (adds(b)) return a.start < b.start && b.start < a.end;
  return a.start < b.end && b.start < a.end;
}

/** The lines of `span` as one side left them: its changes made, the lines between them as the base has them. */
function applied(base: readonly string[], span: Span, hunks: readonly Hunk[]): string[] {
  const out: string[] = [];
  let at = span.start;
  for (const h of hunks) {
    out.push(...base.slice(at, h.start), ...h.lines);
    at = h.end;
  }
  out.push(...base.slice(at, span.end));
  return out;
}

/** The base with both sides' changes made, in order: each change that takes no line the other side's take, and as one place those that do. */
function merge3(base: readonly string[], mine: readonly string[], theirs: readonly string[], cells: number): Piece[] {
  const ours = hunksOf(base, mine, cells);
  const others = hunksOf(base, theirs, cells);
  const out: Piece[] = [];
  const say = (lines: readonly string[]): void => {
    if (lines.length === 0) return;
    const last = out.at(-1);
    if (last !== undefined && "lines" in last) last.lines.push(...lines);
    else out.push({ lines: [...lines] });
  };
  let at = 0;
  let i = 0;
  let j = 0;
  while (i < ours.length || j < others.length) {
    const a = ours[i];
    const b = others[j];
    if (a !== undefined && b !== undefined && overlap(a, b)) {
      // Every change of either side that takes a line of the place is part of it.
      const span = { start: Math.min(a.start, b.start), end: Math.max(a.end, b.end) };
      let ni = i + 1;
      let nj = j + 1;
      for (let grew = true; grew; ) {
        grew = false;
        const na = ours[ni];
        if (na !== undefined && overlap(na, span)) {
          span.end = Math.max(span.end, na.end);
          ni++;
          grew = true;
        }
        const nb = others[nj];
        if (nb !== undefined && overlap(nb, span)) {
          span.end = Math.max(span.end, nb.end);
          nj++;
          grew = true;
        }
      }
      say(base.slice(at, span.start));
      out.push({ base: base.slice(span.start, span.end), mine: applied(base, span, ours.slice(i, ni)), theirs: applied(base, span, others.slice(j, nj)) });
      at = span.end;
      i = ni;
      j = nj;
    } else if (a !== undefined && (b === undefined || a.start < b.start || (a.start === b.start && a.start === a.end))) {
      say(base.slice(at, a.start));
      say(a.lines);
      at = a.end;
      i++;
    } else if (b !== undefined) {
      say(base.slice(at, b.start));
      say(b.lines);
      at = b.end;
      j++;
    }
  }
  say(base.slice(at));
  return out;
}

/**
 * The places of a merge by lines made as small as they are: the lines both sides gave a place alike, at its start and its end, are
 * merged; a place where both only added and one added nothing more is the other's lines; and where both added at the file's end, the
 * update's lines come first and his after them, with the blank lines both began with before each. What is left is a place to settle.
 */
function settled(pieces: readonly Piece[]): Piece[] {
  const out: Piece[] = [];
  const say = (lines: readonly string[]): void => {
    if (lines.length === 0) return;
    const last = out.at(-1);
    if (last !== undefined && "lines" in last) last.lines.push(...lines);
    else out.push({ lines: [...lines] });
  };
  pieces.forEach((piece, n) => {
    if ("lines" in piece) return say(piece.lines);
    const { mine, theirs, base } = piece;
    let head = 0;
    while (head < mine.length && head < theirs.length && mine[head] === theirs[head]) head++;
    let tail = 0;
    while (tail < mine.length - head && tail < theirs.length - head && mine[mine.length - 1 - tail] === theirs[theirs.length - 1 - tail]) tail++;
    const ours = mine.slice(head, mine.length - tail);
    const others = theirs.slice(head, theirs.length - tail);
    const alike = mine.slice(0, head);
    say(alike);
    if (ours.length === 0 && others.length === 0) {
      // Both made the same of it.
    } else if (base.length === 0 && (ours.length === 0 || others.length === 0)) {
      say(ours.length === 0 ? others : ours);
    } else if (base.length === 0 && n === pieces.length - 1) {
      say(others);
      // Blank lines both began with stood between the text and what each added: they stand before his lines as well.
      if (alike.every((line) => line.trim() === "")) say(alike);
      say(ours);
    } else {
      out.push({ base, mine: ours, theirs: others });
    }
    say(mine.slice(mine.length - tail));
  });
  return out;
}

// ---------------------------------------------------------------- a header, key by key

/** One key of a header, or of a key's own keys, as written: the comment and blank lines above it, its own line, and the lines of its value below. */
interface Entry {
  key: string;
  lead: string[];
  line: string;
  rest: string[];
  /** What follows the key's colon on its own line. */
  inline: string;
}

/** The keys at one depth of a header, with the comment and blank lines after the last of them. */
interface Block {
  entries: Entry[];
  tail: string[];
  indent: number;
}

/** One item of a list: what it is compared by, its lines as a list of one item to a line writes it, and its one-line form (null where it takes more lines than one). */
interface Item {
  key: string;
  lines: string[];
  text: string | null;
}

type Value = { kind: "scalar"; text: string } | { kind: "items"; flow: boolean; items: Item[]; indent: number; tail: string[] } | { kind: "map"; block: Block } | { kind: "other" };

/** What a header gave a key, or a place in it both sides changed. */
type HeaderPiece = { lines: string[] } | { key?: string; mine: string[]; theirs: string[] };

const BLANK = /^\s*(#.*)?$/;
const FENCE = /^---[ \t]*$/;
const NO_BLOCK: Block = { entries: [], tail: [], indent: 0 };

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

function unquoted(text: string): string {
  const q = text[0];
  return text.length >= 2 && (q === '"' || q === "'") && text.endsWith(q) ? text.slice(1, -1) : text;
}

/** The key a line names and what follows its colon, the line's indent taken off; null for a line that names none. */
function keyOf(text: string): { key: string; value: string } | null {
  const quote = text[0];
  if (quote === '"' || quote === "'") {
    const close = text.indexOf(quote, 1);
    const after = close < 0 ? null : /^\s*:(?:\s+(.*))?$/.exec(text.slice(close + 1));
    return after === null ? null : { key: text.slice(1, close), value: (after[1] ?? "").trim() };
  }
  if (/^[[\]{}&*!|>%@`?,#]/.test(text)) return null;
  const found = /^((?:[^:]|:(?!\s|$))+?)\s*:(?:\s+(.*))?$/.exec(text);
  return found === null ? null : { key: (found[1] ?? "").trim(), value: (found[2] ?? "").trim() };
}

const isItem = (text: string): boolean => text === "-" || text.startsWith("- ");

/** The keys of a header's lines at their one depth, each with its lines; null for lines that are not keys one under another, each named once. */
function parseBlock(lines: readonly string[]): Block | null {
  const first = lines.find((line) => !BLANK.test(line));
  if (first === undefined) return { entries: [], tail: [...lines], indent: 0 };
  const indent = indentOf(first);
  const entries: Entry[] = [];
  let pending: string[] = [];
  let open: Entry | null = null;
  for (const line of lines) {
    if (BLANK.test(line)) {
      pending.push(line);
      continue;
    }
    const at = indentOf(line);
    const text = line.slice(at);
    // A value's own lines stand deeper than its key; a list's items may stand right under it.
    if (at > indent || (at === indent && isItem(text) && open !== null && open.inline === "")) {
      if (open === null) return null;
      open.rest.push(...pending, line);
      pending = [];
      continue;
    }
    const named = at < indent || isItem(text) ? null : keyOf(text);
    if (named === null || named.key === "") return null;
    open = { key: named.key, lead: pending, line, rest: [], inline: named.value };
    pending = [];
    entries.push(open);
  }
  if (new Set(entries.map((e) => e.key)).size !== entries.length) return null;
  return { entries, tail: pending, indent };
}

/** The items of a list written between brackets, as written; null where its brackets or quotes do not close. */
function splitFlow(inner: string): string[] | null {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let from = 0;
  let fresh = true;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i] ?? "";
    if (quote !== null) {
      if (c === quote) quote = null;
      continue;
    }
    if ((c === '"' || c === "'") && fresh) quote = c;
    else if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") {
      if (depth === 0) return null;
      depth--;
    } else if (c === "," && depth === 0) {
      out.push(inner.slice(from, i).trim());
      from = i + 1;
      fresh = true;
      continue;
    }
    if (c.trim() !== "") fresh = false;
  }
  if (quote !== null || depth !== 0) return null;
  out.push(inner.slice(from).trim());
  return out.filter((item) => item !== "");
}

/** The items of a list written one to a line, each with the comment lines above it and the lines of its own below; null for lines that are not such a list. */
function parseList(lines: readonly string[]): Extract<Value, { kind: "items" }> | null {
  const first = lines.find((line) => !BLANK.test(line));
  if (first === undefined) return null;
  const indent = indentOf(first);
  const items: { lines: string[]; own: string[] }[] = [];
  let pending: string[] = [];
  for (const line of lines) {
    if (BLANK.test(line)) {
      pending.push(line);
      continue;
    }
    const at = indentOf(line);
    const text = line.slice(at);
    const open = items.at(-1);
    if (at === indent && isItem(text)) items.push({ lines: [...pending, line], own: [text.slice(1).trim()] });
    else if (at > indent && open !== undefined) {
      open.lines.push(...pending, line);
      open.own.push(line.slice(indent));
    } else return null;
    pending = [];
  }
  return { kind: "items", flow: false, indent, tail: pending, items: items.map((item) => (item.own.length === 1 ? { key: unquoted(item.own[0] ?? ""), lines: item.lines, text: item.own[0] ?? "" } : { key: item.own.join("\n"), lines: item.lines, text: null })) };
}

const VALUES = new WeakMap<Entry, Value>();

/** What a key holds: one value on its line, a list, keys of its own, or anything else (a text over several lines), which is compared and merged as lines. */
function valueOf(entry: Entry): Value {
  const known = VALUES.get(entry);
  if (known !== undefined) return known;
  const read = (): Value => {
    if (entry.rest.length === 0) {
      if (entry.inline.startsWith("[") && entry.inline.endsWith("]")) {
        const items = splitFlow(entry.inline.slice(1, -1));
        if (items !== null) return { kind: "items", flow: true, indent: 0, tail: [], items: items.map((text) => ({ key: unquoted(text), lines: [], text })) };
      }
      return { kind: "scalar", text: unquoted(entry.inline) };
    }
    if (entry.inline !== "") return { kind: "other" };
    const first = entry.rest.find((line) => !BLANK.test(line));
    if (first === undefined) return { kind: "scalar", text: "" };
    if (isItem(first.trimStart())) return parseList(entry.rest) ?? { kind: "other" };
    const block = parseBlock(entry.rest);
    return block === null || block.indent <= indentOf(entry.line) ? { kind: "other" } : { kind: "map", block };
  };
  const value = read();
  VALUES.set(entry, value);
  return value;
}

const whole = (entry: Entry): string[] => [...entry.lead, entry.line, ...entry.rest];

/** Whether two keys hold the same, however each writes it: its quotes, its comments, a list between brackets or one item to a line. */
function sameValue(a: Entry, b: Entry): boolean {
  const va = valueOf(a);
  const vb = valueOf(b);
  if (va.kind === "scalar" && vb.kind === "scalar") return va.text === vb.text;
  if (va.kind === "items" && vb.kind === "items") return sameLines(va.items.map((i) => i.key), vb.items.map((i) => i.key));
  if (va.kind === "map" && vb.kind === "map") {
    return va.block.entries.length === vb.block.entries.length && va.block.entries.every((e) => {
      const other = vb.block.entries.find((o) => o.key === e.key);
      return other !== undefined && sameValue(e, other);
    });
  }
  return va.kind === "other" && vb.kind === "other" && sameLines([a.inline, ...a.rest], [b.inline, ...b.rest]);
}

/** Comment lines three ways: the update's where he left the base's as they were, else his. */
function three(base: readonly string[], mine: readonly string[], theirs: readonly string[]): string[] {
  return [...(sameLines(mine, base) ? theirs : mine)];
}

/** A list three ways, by item: what either side added is in it, what either took out is not, each item once, in his order with the update's own put where the update has them. */
function mergeItems(base: readonly Item[], mine: readonly Item[], theirs: readonly Item[], cells: number): { own: boolean; item: Item }[] {
  const keys = (items: readonly Item[]): string[] => items.map((item) => item.key);
  const order: string[] = [];
  for (const piece of merge3(keys(base), keys(mine), keys(theirs), cells)) {
    if ("lines" in piece) order.push(...piece.lines);
    else order.push(...piece.mine.filter((k) => piece.theirs.includes(k) || !piece.base.includes(k)), ...piece.theirs.filter((k) => !piece.mine.includes(k) && !piece.base.includes(k)));
  }
  const out: { own: boolean; item: Item }[] = [];
  for (const key of new Set(order)) {
    const own = mine.find((item) => item.key === key);
    const other = own ?? theirs.find((item) => item.key === key);
    if (other !== undefined) out.push({ own: own !== undefined, item: other });
  }
  return out;
}

/** A merged list as his key writes its own: between brackets on its line, or one item to a line at his indent; null where an item of several lines would have to go between brackets. */
function listLines(mine: Entry, own: Extract<Value, { kind: "items" }>, other: Extract<Value, { kind: "items" }>, merged: readonly { own: boolean; item: Item }[]): string[] | null {
  if (own.flow) {
    const texts = merged.map((m) => m.item.text);
    if (texts.some((text) => text === null)) return null;
    return [`${mine.line.slice(0, mine.line.lastIndexOf(mine.inline))}[${texts.join(", ")}]`];
  }
  const pad = " ".repeat(own.indent);
  const lines = [mine.line];
  for (const { own: his, item } of merged) {
    if (his) lines.push(...item.lines);
    else if (other.flow) lines.push(`${pad}- ${item.text ?? ""}`);
    else lines.push(...item.lines.map((line) => (BLANK.test(line) ? line : `${pad}${line.slice(other.indent)}`)));
  }
  return [...lines, ...own.tail];
}

/** One key three ways: none, its lines, or a place to settle. */
function mergeEntry(base: Entry | undefined, mine: Entry | undefined, theirs: Entry | undefined, path: readonly string[], cells: number): HeaderPiece[] {
  const raw = (a: Entry | undefined, b: Entry | undefined): boolean => a !== undefined && b !== undefined && sameLines(whole(a), whole(b));
  if (mine === undefined && theirs === undefined) return [];
  if (raw(mine, theirs)) return [{ lines: whole(mine as Entry) }];
  // He left it as the shipped text had it (or never had it): what the update made of it. And the other way about.
  if (base === undefined ? mine === undefined : raw(mine, base)) return theirs === undefined ? [] : [{ lines: whole(theirs) }];
  if (base === undefined ? theirs === undefined : raw(theirs, base)) return mine === undefined ? [] : [{ lines: whole(mine) }];
  const key = path.join(".");
  if (mine === undefined || theirs === undefined) {
    // One took the key out and the other changed it: where only its comments or its layout changed, it is out.
    const kept = (mine ?? theirs) as Entry;
    if (base !== undefined && sameValue(kept, base)) return [];
    return [{ key, mine: mine === undefined ? [] : whole(mine), theirs: theirs === undefined ? [] : whole(theirs) }];
  }
  const lead = three(base?.lead ?? [], mine.lead, theirs.lead);
  if (sameValue(mine, theirs)) return [{ lines: [...lead, mine.line, ...mine.rest] }];
  if (base !== undefined && sameValue(mine, base)) return [{ lines: [...lead, theirs.line, ...theirs.rest] }];
  if (base !== undefined && sameValue(theirs, base)) return [{ lines: [...lead, mine.line, ...mine.rest] }];
  const [vb, vm, vt] = [base === undefined ? null : valueOf(base), valueOf(mine), valueOf(theirs)];
  if (vm.kind === "items" && vt.kind === "items" && (vb === null || vb.kind === "items")) {
    const lines = listLines(mine, vm, vt, mergeItems(vb?.items ?? [], vm.items, vt.items, cells));
    if (lines !== null) return [{ lines: [...lead, ...lines] }];
  } else if (vm.kind === "map" && vt.kind === "map" && (vb === null || vb.kind === "map")) {
    return [{ lines: [...lead, mine.line] }, ...mergeBlock(vb?.block ?? NO_BLOCK, vm.block, vt.block, path, cells)];
  } else if (base !== undefined && vb?.kind === "other" && vm.kind === "other" && vt.kind === "other") {
    // A value written over several lines is merged as lines.
    const pieces = settled(merge3([base.line, ...base.rest], [mine.line, ...mine.rest], [theirs.line, ...theirs.rest], cells));
    return [{ lines: lead }, ...pieces.map((p): HeaderPiece => ("lines" in p ? p : { key, mine: p.mine, theirs: p.theirs }))];
  }
  return [{ key, mine: whole(mine), theirs: whole(theirs) }];
}

/** The keys of one depth three ways: in his order, a key the update added put after the key the update has it after. */
function mergeBlock(base: Block, mine: Block, theirs: Block, path: readonly string[], cells: number): HeaderPiece[] {
  const of = (block: Block, key: string): Entry | undefined => block.entries.find((e) => e.key === key);
  const order = mine.entries.map((e) => e.key);
  let after = -1;
  for (const entry of theirs.entries) {
    const at = order.indexOf(entry.key);
    if (at >= 0) after = at;
    else order.splice(++after, 0, entry.key);
  }
  return [...order.flatMap((key) => mergeEntry(of(base, key), of(mine, key), of(theirs, key), [...path, key], cells)), { lines: three(base.tail, mine.tail, theirs.tail) }];
}

// ---------------------------------------------------------------- a file

/** A file's header and text as lines; `header` is null for a file with none. */
interface Parts {
  header: string[] | null;
  open: string;
  close: string;
  body: string[];
  ends: boolean;
}

function partsOf(text: string): Parts {
  const lines = linesOf(text);
  const ends = text.endsWith("\n");
  const close = FENCE.test(lines[0] ?? "") ? lines.findIndex((line, i) => i > 0 && FENCE.test(line)) : -1;
  if (close < 0) return { header: null, open: "---", close: "---", body: lines, ends };
  return { header: lines.slice(1, close), open: lines[0] ?? "---", close: lines[close] ?? "---", body: lines.slice(close + 1), ends };
}

/** A header three ways: the update's whole where he left the shipped one as it was, his whole where the update did, else key by key (by lines, where one of the three is no list of keys). */
function mergeHeader(base: Parts, mine: Parts, theirs: Parts, cells: number): HeaderPiece[] {
  const same = (a: Parts, b: Parts): boolean => (a.header === null) === (b.header === null) && sameLines(a.header ?? [], b.header ?? []);
  if (same(mine, base)) return [{ lines: theirs.header ?? [] }];
  if (same(theirs, base) || same(mine, theirs)) return [{ lines: mine.header ?? [] }];
  const [b, m, t] = [parseBlock(base.header ?? []), parseBlock(mine.header ?? []), parseBlock(theirs.header ?? [])];
  if (b !== null && m !== null && t !== null) return mergeBlock(b, m, t, [], cells);
  return settled(merge3(base.header ?? [], mine.header ?? [], theirs.header ?? [], cells)).map((p): HeaderPiece => ("lines" in p ? p : { mine: p.mine, theirs: p.theirs }));
}

/**
 * Merges what changed from `base` to `theirs` into `mine`: `base` is the shipped text the user's file was made from, `theirs` the
 * shipped file now, `mine` his file. The merged text keeps his line breaks and his byte order mark; where a place is left to
 * settle it holds both his lines and the update's between marks (`MERGE_MARKS`), and `clean` is false.
 */
export function merge(base: string, mine: string, theirs: string, options: MergeOptions = {}): Merged {
  // A copy he never changed is the shipped file now, to the byte; a shipped file no update changed leaves his as it is.
  if (mine === base || mine === theirs) return { text: theirs, clean: true, conflicts: [] };
  if (theirs === base) return { text: mine, clean: true, conflicts: [] };
  const cells = options.cells ?? Number.POSITIVE_INFINITY;
  const marks = options.marks ?? { mine: "", theirs: "" };
  const [b, m, t] = [partsOf(plainText(base)), partsOf(plainText(mine)), partsOf(plainText(theirs))];
  const out: string[] = [];
  const conflicts: MergeConflict[] = [];
  const put = (part: MergeConflict["part"], piece: HeaderPiece): void => {
    if ("lines" in piece) return void out.push(...piece.lines);
    conflicts.push({ line: out.length + 1, part, ...(piece.key === undefined ? {} : { key: piece.key }), mine: piece.mine, theirs: piece.theirs });
    out.push(`${MERGE_MARKS.open} ${marks.mine}`.trimEnd(), ...piece.mine, MERGE_MARKS.middle, ...piece.theirs, `${MERGE_MARKS.close} ${marks.theirs}`.trimEnd());
  };
  if (b.header !== null || m.header !== null || t.header !== null) {
    const pieces = mergeHeader(b, m, t, cells);
    // A header is written where his file has one, and where the merge left a file of his without one anything to hold.
    const fences = m.header !== null ? m : pieces.some((p) => !("lines" in p) || p.lines.length > 0) ? t : null;
    if (fences !== null) {
      out.push(fences.open);
      for (const piece of pieces) put("header", piece);
      out.push(fences.close);
    }
  }
  for (const piece of settled(merge3(b.body, m.body, t.body, cells))) put("body", piece);
  const ends = m.ends === b.ends ? t.ends : m.ends;
  const joined = `${out.join("\n")}${ends && out.length > 0 ? "\n" : ""}`;
  const text = `${mine.startsWith("\uFEFF") ? "\uFEFF" : ""}${mine.includes("\r\n") ? joined.replace(/\n/g, "\r\n") : joined}`;
  return { text, clean: conflicts.length === 0, conflicts };
}
