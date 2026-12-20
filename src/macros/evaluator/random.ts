// Core §4.4 and master plan §4.4. The caller supplies the branch's replay seed.
// A carried take keeps it, even if the fork acquires a new branch identifier.
import { deriveDeterministicSeed, Xoshiro128StarStar } from "../../kernel/sovereignty/prng";
import { MAX_AST_NODES, type Expression } from "../parser/ast";
import type { MacroEvalContext } from "./context";

type Stochastic = Extract<Expression, { kind: "roll" | "pick" | "random" }>;
export class Draws {
  private readonly calls = new Map<string, number>();
  private remaining = MAX_AST_NODES;
  constructor(private ctx: MacroEvalContext) {}

  draw(expr: Stochastic, hash: string, offset: number): number | string | undefined {
    const count = expr.kind === "roll" ? expr.count : 1;
    if (count > this.remaining) return;
    this.remaining -= count;
    const key = hash + ":" + offset;
    const seq = expr.kind === "pick" ? 0 : this.calls.get(key) ?? 0;
    if (expr.kind !== "pick") this.calls.set(key, seq + 1);
    const seed = deriveDeterministicSeed(String(this.ctx.prngSeed), this.ctx.asOfTurnSeq, key, seq);
    const rng = new Xoshiro128StarStar(seed);
    if (expr.kind !== "roll") return expr.choices[rng.nextInt(0, expr.choices.length - 1)];
    const kept = expr.keepHighest;
    let total = expr.offset;
    if (kept === undefined) {
      for (let i = 0; i < count; i++) total += rng.nextInt(1, expr.sides);
    } else {
      const dice = Array.from({ length: count }, () => rng.nextInt(1, expr.sides)).sort((a, b) => b - a);
      for (let i = 0; i < kept; i++) total += dice[i];
    }
    return total;
  }
}
