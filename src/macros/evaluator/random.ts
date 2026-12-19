// Core §4.4 and master plan §4.4. The caller supplies the branch's replay seed.
// A carried take keeps it, even if the fork acquires a new branch identifier.
import { sha256 } from "../parser/cache";
import { MAX_AST_NODES, type Expression } from "../parser/ast";
import type { MacroEvalContext, MacroResolver } from "./context";

export interface SeededPrng {
  nextUint32(): number;
}

function rotl(x: number, n: number) {
  return (x << n) | (x >>> (32 - n));
}

export class Xoshiro128StarStar implements SeededPrng {
  private a: number;
  private b: number;
  private c: number;
  private d: number;

  constructor(seed: bigint) {
    const word = (shift: bigint) => Number(BigInt.asUintN(32, seed >> shift));
    this.a = word(0n);
    this.b = word(32n);
    this.c = word(64n);
    this.d = word(96n);
    if (!(this.a | this.b | this.c | this.d)) this.a = 1;
  }

  nextUint32() {
    const result = Math.imul(rotl(Math.imul(this.b, 5), 7), 9) >>> 0;
    const t = this.b << 9;
    this.c ^= this.a;
    this.d ^= this.b;
    this.b ^= this.c;
    this.a ^= this.d;
    this.c ^= t;
    this.d = rotl(this.d, 11);
    return result;
  }
}

type Stochastic = Extract<Expression, { kind: "roll" | "pick" | "random" }>;
export class Draws {
  private calls = new Map<string, number>();
  private remaining = MAX_AST_NODES;
  constructor(private ctx: MacroEvalContext, private resolver: MacroResolver) {}

  draw(expr: Stochastic, hash: string, offset: number): number | string | undefined {
    const key = hash + ":" + offset;
    const seq = expr.kind === "pick" ? 0 : this.calls.get(key) ?? 0;
    if (expr.kind !== "pick") this.calls.set(key, seq + 1);
    const seed = BigInt("0x" + sha256([this.ctx.prngSeed, this.ctx.asOfTurnSeq, key, seq].join(":")).slice(0, 32));
    const rng = this.resolver.createPrng?.(seed) ?? new Xoshiro128StarStar(seed);
    const count = expr.kind === "roll" ? expr.count : 1;
    const sides = expr.kind === "roll" ? expr.sides : expr.choices.length;
    const ceiling = 2 ** 32 - (2 ** 32 % sides);
    let total = expr.kind === "roll" ? expr.offset : 0;
    for (let i = 0; i < count; i++) {
      let raw: number;
      do {
        if (--this.remaining < 0) return;
        raw = rng.nextUint32();
      } while (raw >= ceiling);
      if (expr.kind !== "roll") return expr.choices[raw % sides];
      total += 1 + raw % sides;
    }
    return total;
  }
}
