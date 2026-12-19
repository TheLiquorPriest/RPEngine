// Core §§2, 4.4, API §6. A branch owns this index. Rebuild it from marked
// source at projection time, never by scanning the Wiki on a preview request.
import { MAX_AST_NODES, type MacroAst, type SecretNode, type Span, type TemplateNode } from "../parser/ast";
import { sha256 } from "../parser/cache";
import type { MacroEvalContext, MacroResolver } from "../evaluator/context";
import { bindSecret, type SecretGate, type SecretTwin } from "./visibility";

// Unicode character classification only. The grammar and substitution use no regular expressions.
const punctuation = /\p{P}/u;
function normalized(text: string, offsets?: number[]) {
  let value = "", index = 0, gap = -1;
  for (const c of text) {
    if (c.trim()) {
      if (value && gap >= 0) {
        value += " ";
        offsets?.push(gap);
      }
      gap = -1;
      const lower = c.toLowerCase();
      value += lower;
      if (offsets) for (let n = 0; n < lower.length; n++) offsets.push(index);
    } else if (gap === -1) gap = index;
    index += c.length;
  }
  offsets?.push(gap < 0 ? index : gap);
  return value;
}

export function normalizeSecretText(text: string) {
  const chars = Array.from(normalized(text));
  let left = 0, right = chars.length;
  while (left < right && (chars[left] === " " || punctuation.test(chars[left]))) left++;
  while (right > left && (chars[right - 1] === " " || punctuation.test(chars[right - 1]))) right--;
  return chars.slice(left, right).join("");
}

export function secretDigest(text: string) {
  return sha256(normalizeSecretText(text));
}

interface State {
  readonly next: Map<string, State>;
  readonly depth: number;
  records?: Map<string, SecretTwin>;
  fail?: State;
  suffix?: State;
}

function state(depth: number): State {
  return { depth, next: new Map() };
}

export interface TwinMatch extends Span {
  readonly record: SecretTwin;
}

// The storage key is (world, branch, digest, source). Repeating a paragraph
// under different marks in one article must never turn into last-write-wins.
function intersect(a: SecretGate, b: SecretGate): SecretGate {
  if (!a.knownSeatIds.length && !a.hiddenFromSeatIds.length) return a;
  if (!b.knownSeatIds.length && !b.hiddenFromSeatIds.length) return b;
  let known = a.knownSeatIds.length ? a.knownSeatIds : b.knownSeatIds;
  if (a.knownSeatIds.length && b.knownSeatIds.length) {
    const other = new Set(b.knownSeatIds);
    known = a.knownSeatIds.filter(id => other.has(id));
    // A valid but disjoint audience can still learn the secret in play.
    // Reserve two empty lists for malformed marks, which cannot unlock.
    if (!known.length) return { knownSeatIds: a.knownSeatIds, hiddenFromSeatIds: a.knownSeatIds };
  }
  return { knownSeatIds: known, hiddenFromSeatIds: [...new Set([...a.hiddenFromSeatIds, ...b.hiddenFromSeatIds])] };
}

export class SecretTwinIndex {
  readonly #root = state(0);
  readonly #entries = new Map<string, SecretTwin>();
  readonly #templates = new WeakSet<SecretTwin>();
  #dirty = false;
  #hasTemplates = false;

  get size() { return this.#entries.size; }
  entries(): IterableIterator<SecretTwin> { return this.#entries.values(); }

  register(text: string, rule: SecretGate & { sourceRef: string }): SecretTwin {
    const key = normalizeSecretText(text);
    const normSha256 = sha256(key), id = normSha256 + ":" + rule.sourceRef;
    const previous = this.#entries.get(id);
    const gate = previous ? intersect(previous, rule) : rule;
    const record = Object.freeze({
      normSha256, sourceRef: rule.sourceRef,
      knownSeatIds: Object.freeze([...gate.knownSeatIds]),
      hiddenFromSeatIds: Object.freeze([...gate.hiddenFromSeatIds]),
    });
    if (!key) return record;
    let s = this.#root;
    for (let i = 0; i < key.length; i++) {
      let child = s.next.get(key[i]);
      if (!child) {
        child = state(i + 1);
        s.next.set(key[i], child);
      }
      s = child;
    }
    (s.records ??= new Map()).set(id, record);
    if (text.includes("{{") || text.includes("[[") || previous && this.#templates.has(previous)) {
      this.#templates.add(record);
      this.#hasTemplates = true;
    }
    this.#entries.set(id, record);
    this.#dirty = true;
    return record;
  }

  // Also used on a private, evaluation-local index for duplicates in the same draft.
  registerTemplate(ast: MacroAst, sourceRef: string, ctx: MacroEvalContext, resolver: MacroResolver) {
    const bound = new Map<SecretNode, { record: SecretTwin; fault?: ReturnType<typeof bindSecret>["fault"] }>();
    const visit = (nodes: readonly TemplateNode[], parents: SecretGate[]) => {
      for (const node of nodes) {
        if (node.kind === "if") {
          visit(node.yes, parents);
          visit(node.no, parents);
        } else if (node.kind === "secret") {
          const { gate, fault } = bindSecret(node, ctx, resolver);
          const text = ast.source.slice(node.bodyRange.start, node.bodyRange.end);
          const record = this.register(text, { ...gate, sourceRef });
          bound.set(node, { record, fault });
          for (const parent of parents) this.register(text, { ...parent, sourceRef });
          visit(node.body, [...parents, gate]);
        }
      }
    };
    visit(ast.nodes, []);
    return bound;
  }

  // Aho–Corasick failure links. Each input character advances once, regardless
  // of the number of secrets. Retain suffix links instead of copying result lists.
  prepare() {
    if (!this.#dirty) return;
    const queue = [this.#root];
    for (let head = 0; head < queue.length; head++) {
      const parent = queue[head];
      for (const [c, child] of parent.next) {
        let suffix = parent.fail;
        while (suffix && !suffix.next.has(c)) suffix = suffix.fail;
        child.fail = suffix?.next.get(c) ?? this.#root;
        child.suffix = child.fail.records ? child.fail : child.fail.suffix;
        queue.push(child);
      }
    }
    this.#dirty = false;
  }

  *matches(text: string, templatesOnly = false): IterableIterator<TwinMatch> {
    if (!this.size || !text || templatesOnly && !this.#hasTemplates) return;
    this.prepare();
    const offsets: number[] = [];
    const key = normalized(text, offsets);
    let s = this.#root, count = 0;
    for (let i = 0; i < key.length; i++) {
      while (s.fail && !s.next.has(key[i])) s = s.fail;
      s = s.next.get(key[i]) ?? this.#root;
      for (let node: State | undefined = s; node; node = node.suffix) {
        if (!node.records) continue;
        for (const record of node.records.values()) {
          if (++count > MAX_AST_NODES) throw new RangeError("ERR_MACRO_AST_LIMIT");
          if (templatesOnly && !this.#templates.has(record)) continue;
          const start = offsets[i + 1 - node.depth];
          // A lowercased code point can expand to multiple code units.
          let end = i + 1;
          while (end < key.length && offsets[end] === offsets[i]) end++;
          yield { start, end: offsets[end], record };
        }
      }
    }
  }
}
