// Figure filtering for the six `turn-reads` tools (`4.01-means.md` §1.7, `4.01-tasks.md` §4.60 (e)):
// when a company agent (not the user's Assistant desk) calls any of the six `turn-reads` tools and
// `turn.figuresToAgents` is off (the default), every count of calls, tokens, cost/money, and
// time/duration is stripped from the returned structured data. When called by the Assistant or when
// `turn.figuresToAgents` is on, figures are kept intact.

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { NO_CHAT } from "../tree";
import { turnSettings } from "../turn/settings";
import type { AssistantCall } from "./kit";

/** Structured keys that carry call counts, token counts, cost/money, or time/duration figures. */
const FIGURE_KEYS: ReadonlySet<string> = new Set([
  "usage",
  "cost",
  "costBreakdown",
  "preBuildUsage",
  "weighted",
  "weighed",
  "calls",
  "tokens",
  "input",
  "output",
  "cacheRead",
  "cacheWrite",
  "reasoning",
  "imageOutput",
  "estimated",
  "cutShort",
  "sparedTokens",
  "costTokens",
  "tellTokens",
  "timings",
  "ms",
  "duration",
  "durationMs",
  "elapsed",
  "elapsedMs",
  "wait",
  "intake",
  "started",
  "ended",
  "received",
  "firstWord",
  "released",
  "releasedAt",
  "finished",
  "began",
  "at",
  "since",
  "opened",
  "closedAt",
  "lastTidyAt",
  "askedAt",
]);

/** Whether this call must strip calls, tokens, cost, and time figures from its `turn-reads` answer. */
export async function shouldHideFigures(call: AssistantCall): Promise<boolean> {
  if (!call.company) return false;
  const turns = call.deps.turns();
  const chat = call.chat ?? call.scope.chat ?? NO_CHAT;
  const settings = await turnSettings(turns.files, { user: call.scope.user, chat, session: call.scope.session }, call.deps.app.log).catch(() => null);
  return settings?.figuresToAgents !== true;
}

/** Recursively strips call counts, token counts, cost/money, and time/duration keys from a JSON payload. */
export function stripFigures(value: JsonValue): JsonValue {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(stripFigures);
  const out: JsonObject = {};
  for (const [key, entry] of Object.entries(value)) {
    if (FIGURE_KEYS.has(key)) continue;
    // StandingView.window holds `{ tokens, of }` — strip it completely when hiding figures.
    if (key === "window" && entry !== null && typeof entry === "object" && !Array.isArray(entry) && "tokens" in entry) {
      continue;
    }
    // HeldWindowItem.line is the token count of the replacement line (a number) — strip numeric `line` token counts.
    if (key === "line" && typeof entry === "number") continue;
    out[key] = stripFigures(entry);
  }
  return out;
}
