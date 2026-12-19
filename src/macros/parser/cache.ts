// Core §§1.3, 4.1. Cache syntax only. Bindings, visibility and PRNG state belong to one evaluation.
import { createHash } from "node:crypto";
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
  readonly #entries = new Map<string, { ast: MacroAst; bytes: number }>();
  #bytes = 0;
  readonly #maxEntries: number;
  readonly #maxBytes: number;

  constructor({ maxEntries, maxBytes }: { maxEntries: number; maxBytes: number } = AST_CACHE_LIMITS) {
    if (!Number.isSafeInteger(maxEntries) || !Number.isSafeInteger(maxBytes) || maxEntries < 1 || maxBytes < 1)
      throw new RangeError("Invalid AST cache bounds");
    this.#maxEntries = Math.min(maxEntries, AST_CACHE_LIMITS.maxEntries);
    this.#maxBytes = Math.min(maxBytes, AST_CACHE_LIMITS.maxBytes);
  }

  get size() { return this.#entries.size; }
  get bytes() { return this.#bytes; }

  compile(source: string): MacroAst {
    const hash = sha256(source), key = GRAMMAR_VERSION + ":" + hash;
    const hit = this.#entries.get(key);
    if (hit) {
      this.#entries.delete(key);
      if (hit.ast.source === source) {
        this.#entries.set(key, hit);
        return hit.ast;
      }
      this.#bytes -= hit.bytes;
    }
    const ast = parseTemplate(source, hash);
    const bytes = 320 + freezeAndWeigh(ast);
    if (bytes <= this.#maxBytes) {
      while (this.size >= this.#maxEntries || this.bytes + bytes > this.#maxBytes) {
        const oldest = this.#entries.keys().next().value!;
        this.#bytes -= this.#entries.get(oldest)!.bytes;
        this.#entries.delete(oldest);
      }
      this.#entries.set(key, { ast, bytes });
      this.#bytes += bytes;
    }
    return ast;
  }
}

const cache = new MacroAstCache();
export function compileMacro(template: string): MacroAst {
  return cache.compile(template);
}
