// Core §§1.3, 4.1. Cache syntax only. Bindings, visibility and PRNG state belong to one evaluation.
import { createHash } from "node:crypto";
import { BoundedLru } from "../../supervisor/lru";
import { GRAMMAR_VERSION, type MacroAst } from "./ast";
import { parseTemplate } from "./template";

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

// Count retained source, substrings, arrays and object slots conservatively, including
// the cache entry. Freeze every shared object before exposing a compiled tree.
function freezeAndWeigh(value: unknown): number {
  if (typeof value === "string") return 32 + value.length * 2;
  if (!value || typeof value !== "object") return 8;
  if (Object.isFrozen(value)) return 0;
  let bytes = 96;
  for (const member of Object.values(value)) bytes += 24 + freezeAndWeigh(member);
  Object.freeze(value);
  return bytes;
}

export const AST_CACHE_LIMITS = Object.freeze({ maxEntries: 4096, maxBytes: 16_777_216 });

export class MacroAstCache {
  readonly #entries: BoundedLru<string, MacroAst>;

  constructor({ maxEntries, maxBytes }: { maxEntries: number; maxBytes: number } = AST_CACHE_LIMITS) {
    if (!Number.isSafeInteger(maxEntries) || !Number.isSafeInteger(maxBytes) || maxEntries < 1 || maxBytes < 1)
      throw new RangeError("Invalid AST cache bounds");
    this.#entries = new BoundedLru({
      maxEntries: Math.min(maxEntries, AST_CACHE_LIMITS.maxEntries),
      maxBytes: Math.min(maxBytes, AST_CACHE_LIMITS.maxBytes),
      sizeOf: ast => 320 + freezeAndWeigh(ast),
    });
  }

  get size() { return this.#entries.stats().entries; }
  get bytes() { return this.#entries.stats().bytes; }

  compile(source: string): MacroAst {
    const hash = sha256(source), key = GRAMMAR_VERSION + ":" + hash;
    const hit = this.#entries.get(key);
    if (hit?.source === source) return hit;
    const ast = parseTemplate(source, hash);
    this.#entries.set(key, ast);
    return ast;
  }
}

const cache = new MacroAstCache();
export function compileMacro(template: string): MacroAst {
  return cache.compile(template);
}
