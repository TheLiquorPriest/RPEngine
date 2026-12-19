// Numbers, times, counts and the tree's levels as the pages say them.

import type { CostBreakdown, LayerLevel, LimitHit, Usage } from "../shared/api";
import { cachedCostOf, uncachedCostOf } from "../shared/usage-sum";

/** The levels of the agents' tree, as the Files and Settings pages name them. */
export const LEVEL_WORDS: Readonly<Record<LayerLevel, string>> = { shipped: "Shipped", global: "Yours", character: "This character's", chat: "This chat's" };

const NUMBER = new Intl.NumberFormat("en");

export function num(n: number): string {
  return NUMBER.format(n);
}

/** What RPH found wrong with a file, as a page says it: its own words, with the line where it names one ("Line 3: …"). */
export function problemWords(problem: { line?: number; message: string }): string {
  return problem.line === undefined ? problem.message : `Line ${problem.line}: ${problem.message}`;
}

/** "1 call", "3 calls". */
export function counted(n: number, one: string, many = `${one}s`): string {
  return `${num(n)} ${n === 1 ? one : many}`;
}

/** A text cut to `most` characters, the cut shown by an ellipsis in the last of them. */
export function cut(text: string, most: number): string {
  return text.length > most ? `${text.slice(0, most - 1)}…` : text;
}

/** A size: "512 bytes", "2.0 KB", "1.4 MB", "2.0 GB". */
export function bytesWords(n: number): string {
  if (n < 1024) return counted(n, "byte");
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

/** A length of time: "850 ms", "12.4 s", "3 min 05 s", "1 h 02 min". */
export function duration(ms: number): string {
  const whole = Math.max(0, ms);
  if (whole < 1000) return `${Math.round(whole)} ms`;
  if (whole < 60_000) return `${(whole / 1000).toFixed(1)} s`;
  const seconds = Math.round(whole / 1000);
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, "0")} s`;
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}

/** A moment as a clock shows it, in the page's own time zone: "20:15:04". */
export function clock(at: number): string {
  return new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

const wallTime = new Intl.DateTimeFormat("en-US", {
  month: "2-digit", day: "2-digit", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true,
});
export function when(at: number): string {
  return wallTime.format(at).replace(/\s/g, " ");
}

/** Tokens in and out: "12,345 in (8,000 cached) · 456 out (120 reasoning)". */
export function tokenWords(usage: Usage): string {
  const cached = usage.cacheRead > 0 ? ` (${num(usage.cacheRead)} cached)` : "";
  const reasoning = usage.reasoning !== undefined && usage.reasoning > 0 ? ` (${num(usage.reasoning)} reasoning)` : "";
  return `${num(usage.input)} in${cached} · ${num(usage.output)} out${reasoning}`;
}

/** Formats a USD money amount cleanly, never collapsing small positive spend to `$0.00`. Caller must only pass known prices. */
export function usd(amount: number): string {
  if (!Number.isFinite(amount)) return "—";
  if (amount < 0) return `-${usd(-amount)}`;
  if (amount === 0) return "$0.00";
  if (amount >= 10) return `$${amount.toFixed(2)}`;
  const raw = amount >= 0.01 ? amount.toFixed(4) : amount.toFixed(6);
  const minDec = amount >= 0.01 ? 2 : 4;
  const [whole, frac = ""] = raw.split(".");
  let trimmed = frac.replace(/0+$/, "");
  if (trimmed.length < minDec) trimmed = frac.slice(0, minDec);
  return `$${whole}.${trimmed}`;
}

/** Summarizes `Usage`'s dollar cost, cached/uncached split, and provider-billed/reckoned/unpriced/pre-build status. Never renders `$0.00` for unrecorded or unpriced calls. */
export function usageCostWords(usage: Usage, options?: { preBuild?: boolean; cutShort?: boolean }): string {
  const { cost } = usage;
  if (cost === undefined) {
    if (options?.preBuild) return "Pre-build (cost not recorded)";
    if (usage.calls === 0) return "—";
    return "Unpriced (cost not recorded)";
  }
  const atLeast = options?.cutShort ? "at least " : "";
  const uncached = uncachedCostOf(cost);
  const cached = cachedCostOf(cost);
  const provenance =
    cost.totalFromProvider === true
      ? "provider-billed"
      : cost.billed !== undefined && cost.billed > 0
        ? `${num(cost.billed)} of ${num(usage.calls)} provider-billed`
        : "estimated";
  const excl = cost.unpriced !== undefined && cost.unpriced > 0 ? `, excl. ${counted(cost.unpriced, "unpriced call")}` : "";
  return `${atLeast}${usd(cost.total)} (uncached ${usd(uncached)}, cached ${usd(cached)} · ${provenance}${excl})`;
}

/** Summarizes a `CostBreakdown`, keeping cached/uncached, billed/reckoned, unpriced, pre-build, and cut-short apart. */
export function breakdownCostWords(cost: CostBreakdown): string {
  if (cost.total === null) {
    if (cost.preBuildCalls > 0 && cost.unpricedCalls > 0) return "Pre-build & unpriced (cost not recorded)";
    if (cost.preBuildCalls > 0) return "Pre-build (cost not recorded)";
    if (cost.unpricedCalls > 0) return "Unpriced model (no cost recorded)";
    return "—";
  }
  const atLeast = cost.cutShortCalls > 0 ? "at least " : "";
  const split = `uncached ${usd(cost.uncached ?? 0)}, cached ${usd(cost.cached ?? 0)}`;
  const source =
    cost.billed.calls > 0 && cost.reckoned.calls > 0
      ? ` · provider-billed ${usd(cost.billed.total)} (${counted(cost.billed.calls, "call")}), estimated ${usd(cost.reckoned.total)} (${counted(cost.reckoned.calls, "call")})`
      : cost.billed.calls > 0
        ? " · provider-billed"
        : " · estimated";
  const notes: string[] = [];
  if (cost.unpricedCalls > 0) notes.push(counted(cost.unpricedCalls, "unpriced call"));
  if (cost.preBuildCalls > 0) notes.push(counted(cost.preBuildCalls, "pre-build call"));
  const excl = notes.length === 0 ? "" : ` (excl. ${notes.join(", ")})`;
  return `${atLeast}${usd(cost.total)} (${split}${source})${excl}`;
}

const LIMIT_OF: Readonly<Record<LimitHit["limit"], string>> = {
  calls: "model calls",
  tokensIn: "tokens sent",
  tokensOut: "tokens written",
  tokens: "tokens sent and written",
  time: "time",
  depth: "depth of sub-agents",
  agents: "sub-agents started",
  jobs: "jobs started",
  callTokensIn: "tokens sent in one call",
  callTokensOut: "tokens written in one answer",
  callTime: "time of one call",
  toolRounds: "rounds of tool calls",
  repeats: "the same tool call in a row",
  tokensPerMinute: "tokens in a minute",
};

const LIMIT_OVER: Readonly<Record<LimitHit["per"], string>> = { turn: "in a turn", agent: "by one agent", job: "in one job", day: "in a day", connection: "on a connection" };

/** What a limit reached was a limit on, in plain words: "model calls in a turn", "tokens sent in a day". */
export function limitName(hit: Pick<LimitHit, "limit" | "per" | "connection">): string {
  const over = hit.connection === undefined ? LIMIT_OVER[hit.per] : hit.per === "connection" ? `on ${hit.connection}` : `${LIMIT_OVER[hit.per]}, on ${hit.connection}`;
  return `${LIMIT_OF[hit.limit]} ${over}`;
}

/**
 * The count against a limit reached: "6 of 5", a time as its length; where the limit was not passed but too little was left under it
 * for an answer, what was left, the least room an answer is given, and that the next call was not made for it.
 */
export function limitCount(hit: Pick<LimitHit, "limit" | "max" | "value" | "floor">): string {
  if (hit.floor !== undefined) return `${num(hit.max - hit.value)} of ${num(hit.max)} left, less than the ${num(hit.floor)} tokens your setting "Least room for an answer" keeps for an answer, so the next call was not made`;
  const say = hit.limit === "time" || hit.limit === "callTime" ? duration : num;
  return `${say(hit.value)} of ${say(hit.max)}`;
}

/** A value as JSON, laid out to read. */
export function json(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? String(value);
}

/** An error's own words. */
export function errorWords(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
