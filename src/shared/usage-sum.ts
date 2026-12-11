// Shared accumulation and reading helpers for model-call usage and money costs, usable by both server and UI zones without importing RPH directly.

/** Monetary breakdown of one or more model calls, in US dollars, matching `Usage["cost"]`. */
export interface UsageCostLike {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  totalFromProvider?: true;
  billed?: number;
  unpriced?: number;
}

/** Provider-unreported token estimate kept apart from billed counts. */
export interface UsageEstimatedLike {
  calls: number;
  input: number;
  output: number;
}

/** Token and dollar counts of one call, agent, job, or run, matching `Usage`. */
export interface UsageLike {
  calls: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoning?: number;
  imageOutput?: number;
  cost?: UsageCostLike;
  estimated?: UsageEstimatedLike;
}

/** Empty usage accumulator. */
export function emptyUsage(): UsageLike {
  return { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
}

/** How many of `usage`'s calls were billed directly by their provider. */
export function billedCallsOf(usage: Pick<UsageLike, "calls" | "cost">, calls = usage.calls): number {
  const { cost } = usage;
  if (cost === undefined) return 0;
  return cost.billed ?? (cost.totalFromProvider === true ? calls : 0);
}

/**
 * Adds `usage` into `into` using RPH's exact cost-merging rules: preserves unpriced counts across mixed sums, tracks
 * provider-billed call counts (`billed` and `totalFromProvider`), and sums reasoning, image output, and estimated counts.
 */
export function addUsage<T extends UsageLike>(into: T, usage: UsageLike, ended = into.calls): void {
  const { cost } = usage;
  if (cost !== undefined) {
    const was = into.cost;
    const unpriced = (was === undefined ? ended : (was.unpriced ?? 0)) + (cost.unpriced ?? 0);
    const billed = (was === undefined ? 0 : billedCallsOf(into, ended)) + billedCallsOf(usage, usage.calls);
    into.cost = {
      input: (was?.input ?? 0) + cost.input,
      output: (was?.output ?? 0) + cost.output,
      cacheRead: (was?.cacheRead ?? 0) + cost.cacheRead,
      cacheWrite: (was?.cacheWrite ?? 0) + cost.cacheWrite,
      total: (was?.total ?? 0) + cost.total,
      ...(billed > 0 && billed === ended + usage.calls ? { totalFromProvider: true as const } : {}),
      ...(billed > 0 ? { billed } : {}),
      ...(unpriced > 0 ? { unpriced } : {}),
    };
  } else if (into.cost !== undefined && usage.calls > 0) {
    const { totalFromProvider: _allBilled, ...was } = into.cost;
    const billed = billedCallsOf(into, ended);
    into.cost = {
      ...was,
      ...(billed > 0 ? { billed } : {}),
      unpriced: (into.cost.unpriced ?? 0) + usage.calls,
    };
  }
  into.calls += usage.calls;
  into.input += usage.input;
  into.cacheRead += usage.cacheRead;
  into.cacheWrite += usage.cacheWrite;
  into.output += usage.output;
  if (usage.reasoning !== undefined) into.reasoning = (into.reasoning ?? 0) + usage.reasoning;
  if (usage.imageOutput !== undefined) into.imageOutput = (into.imageOutput ?? 0) + usage.imageOutput;
  if (usage.estimated !== undefined) {
    into.estimated = {
      calls: (into.estimated?.calls ?? 0) + usage.estimated.calls,
      input: (into.estimated?.input ?? 0) + usage.estimated.input,
      output: (into.estimated?.output ?? 0) + usage.estimated.output,
    };
  }
}

/** Cached dollar cost (cache reads + cache writes). */
export function cachedCostOf(cost: Pick<UsageCostLike, "cacheRead" | "cacheWrite">): number {
  return cost.cacheRead + cost.cacheWrite;
}

/** Uncached dollar cost (remainder of `total` after cached cost so component sums equal `total`). */
export function uncachedCostOf(cost: Pick<UsageCostLike, "total" | "cacheRead" | "cacheWrite">): number {
  return Math.max(0, cost.total - cachedCostOf(cost));
}
