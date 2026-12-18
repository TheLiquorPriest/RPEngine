// The use of the models, call by call (plan Appendix B, `call` and `agent_sent`): a row for each model call an agent made (whose it
// was, what it was for, on what, when, its tokens, its request by part and what it asked of the provider's cache), and a row for each
// item an agent was handed as it started, both written from RPH's trace as its records pass. The trace never waits for a row: each is
// queued on the application's write queue as its record passes, and a write that fails is logged and costs that row alone. The call
// stays in the trace its run keeps; a reading in (`readIn`, on the Usage page's press) adds it where its turn or job keeps fewer rows than its runs told.
//
// A row is keyed by its run (RPH's own id for it; a job's run is the job's id), its agent's handle, the call's number and when its
// request went out, and carries its chat and the turn its run played in as its records' scope named them (a continue's own held
// turn; none for a job of no turn). Nothing ties a row to a turn the store holds, so a row stays when its turn is swiped away or
// deleted. What a run spent in all stays a row of `usage` (`runs.ts`), read as before.
//
// An agent's calls are told apart by its starts: its own work, the save before a compaction (which runs under the agent's own handle
// and numbers its calls from 1 again), a message that continues it. Each start names what its calls are for. A call a stop or a limit
// cut off has no end of its own in the trace: its agent's end counts it (what the agent spent beyond its calls that ended, as RPH's
// own book counts it), and its row is written then.
//
// RPH's `input` already holds the tokens read from and written to the provider's cache (`Usage`): no sum here adds them again.
//
// Beside the tokens as counted, every sum gives one weighted figure (plan §4 "The pages show"): each token sent fresh counted 1, and
// each read from the cache, written to it and written by the model counted by a weight. The weights are the user's settings, given
// to each read (`UsageWeights`), a connection's own standing over them for its calls; the figure is worked out as it is read, so a
// weight changed changes it for every row kept. It is tokens weighed, never money.

import type { PgDb, PgQueryable, PgTx } from "../app";
import { expiryFilter } from "../app/retained";
import type { Effort, Log } from "rp-harness/contracts";
import type { AgentOperation, CallCache, PartSpend, RequestPart, RequestPartKind, SentItem, TraceRecord, Usage, UsageCost } from "../app/host-contracts";
import { pgTextArray } from "../store/pg-sql";
import { addUsage, emptyUsage } from "../shared/usage-sum";
import type { Writes } from "./kv";

/** On PostgreSQL, `trace_projection` and scoped trace columns are always part of the canonical schema. */
export function scopedTraces(_db?: PgQueryable): boolean {
  return true;
}

/** A historic write on PostgreSQL always targets the given partition (or empty scope). */
export function traceKey(_db: PgQueryable | undefined, partition?: string) {
  return { column: ", trace_scope", slot: ", ?", where: " AND trace_scope = ?", args: [partition ?? ""] as string[] };
}

/** Never join two generations by a raw run, including across calls and sent rows. */
export async function traceSelection(db: PgQueryable, user: string, turns: string, partition?: string) {
  if (partition !== undefined) return traceKey(db, partition);
  const hit = await db.get(
    `WITH selected AS (SELECT jsonb_array_elements_text(($1::text)::jsonb) AS value), sources AS (
       SELECT run, trace_scope FROM call WHERE "user" = $2 AND turn IN (SELECT value FROM selected)
       UNION ALL SELECT run, trace_scope FROM agent_sent WHERE "user" = $2 AND turn IN (SELECT value FROM selected)
       UNION ALL SELECT run, trace_scope FROM turn_ledger_piece WHERE "user" = $2 AND turn IN (SELECT value FROM selected)
       UNION ALL SELECT run, trace_scope FROM turn_ledger_call WHERE "user" = $2 AND turn IN (SELECT value FROM selected)
       UNION ALL SELECT run, trace_scope FROM turn_ledger_speech WHERE "user" = $2 AND turn IN (SELECT value FROM selected)
     )
     SELECT 1 FROM sources GROUP BY run HAVING min(trace_scope) <> max(trace_scope) LIMIT 1`,
    [turns, user],
  );
  if (hit) throw new Error("ambiguous");
  return { column: "", slot: "", where: "", args: [] as string[] };
}



/** One model call as its row keeps it. */
export interface CallRow {
  /** RPH's own id for its run; a job's run is the job's id. */
  run: string;
  /** Its agent's handle. */
  agent: string;
  /** Its number as its agent counted it, from 1; a save before a compaction counts from 1 again under the agent's own handle. */
  n: number;
  /** When its request went out, and when its answer ended (for a call cut off, when its agent ended). */
  started: number;
  ended: number;
  /** Where its run played, as its records' scope named it: the chat (none for a job of no chat) and the turn (a continue's own held turn; none for a job of no turn). */
  chat: string | null;
  turn: string | null;
  /** The job its agent worked for; null for an agent of a turn's run. */
  job: string | null;
  definition: string;
  plays: string | null;
  /** What it was for, as its agent's start named it; null in a row from a record made before RPH named it. */
  operation: AgentOperation | null;
  /** The purpose its agent was started for, where one was known. */
  purpose: string | null;
  model: string;
  connection: string;
  /** The model layer's name for the API its connection's provider speaks. */
  api: string | null;
  effort: Effort | null;
  /** Milliseconds since its agent's last request ended; null on the agent's first. */
  sinceLast: number | null;
  /** Tokens sent, those read from and written to the cache among them. */
  input: number;
  cacheRead: number;
  cacheWrite: number;
  /** Tokens written, reasoning among them, and picture tokens among them. */
  output: number;
  reasoning: number | null;
  imageOutput: number;
  /** What this call cost in US dollars (`Usage.cost`); null where unpriced or pre-build (`costKnown: false`). */
  cost: UsageCost | null;
  /** False on rows kept before RPE recorded money (`4.97`); true on rows recorded from this build on (even if the model was unpriced). */
  costKnown: boolean;
  /** Provider-scaled request part breakdown with per-part dollar cost (`call_ended.parts`). */
  partsSpent: PartSpend[] | null;
  /** The answer's dollar share of `cost.total` (`call_ended.answerCost`). */
  answerCost: number | null;
  /** True when the call was stopped short (stream/limit abort) so spent figures are "at least". */
  cutShort: boolean;
  /** Provider-unreported token estimate kept apart from billed counts. */
  estimated: { calls: number; input: number; output: number } | null;
  /** True when this call belongs to a `save` before compaction under the agent's handle. */
  isSave: boolean;
  /** Its request by part; null where its record gave none (a turn played before RPH told them). */
  parts: RequestPart[] | null;
  /** What it asked of its provider's cache and what came of it; null where its record gave none. */
  cache: CallCache | null;
  /** Why it stopped, in the provider's word; for a call cut off, how its agent ended. */
  stop: string;
  error: string | null;
}

/** One item an agent was handed as it started, as its row keeps it. */
export interface SentRow {
  run: string;
  agent: string;
  /** When the agent was started: a message that continues it hands it things again. */
  started: number;
  /** The item's place among those it was handed then, from 0. */
  ord: number;
  chat: string | null;
  turn: string | null;
  job: string | null;
  definition: string;
  name: string;
  tokens: number;
  /** Who chose it. */
  from: SentItem["from"];
}

/**
 * What each kind of token counts in the weighted figure, a token sent fresh counting 1 (plan §2: "a turn's tokens as the provider
 * weighs them"). They are the user's settings (`usage.weights.*`), shipped as the terms of one provider.
 */
export interface Weights {
  /** A token read from the provider's cache. */
  cacheRead: number;
  /** A token written to the cache by a call that did not ask the long lifetime. */
  cacheWrite: number;
  /** A token written to the cache by a call that asked the long lifetime. */
  cacheWriteLong: number;
  /** A token the model wrote, its reasoning among them. */
  output: number;
}

/** The weights as a read finds them: every connection's, and those of each connection that has its own, by the name its calls' rows carry. */
export interface UsageWeights {
  general: Weights;
  connections: ReadonlyMap<string, Weights>;
}

/** The weights the calls of a connection are weighed by: its own where it has them, else every connection's. */
export function weightsOf(weights: UsageWeights, connection: string): Weights {
  return weights.connections.get(connection) ?? weights.general;
}

/** Dollar cost summary for a set of calls, keeping cached/uncached, provider-billed/reckoned, unpriced, pre-build, and cut-short calls apart. */
export interface CostBreakdown {
  /** Sum in US dollars across priced calls; null when no call has a recorded price (pre-build or all unpriced). */
  total: number | null;
  /** Uncached dollar spend (`total - cached`); null when `total` is null. */
  uncached: number | null;
  /** Cached dollar spend (`cacheRead + cacheWrite`); null when `total` is null. */
  cached: number | null;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  billed: { calls: number; total: number };
  reckoned: { calls: number; total: number };
  pricedCalls: number;
  unpricedCalls: number;
  preBuildCalls: number;
  cutShortCalls: number;
}

/**
 * What a set of calls spent together: how many, their tokens sent (cached ones among them), read from the cache, written to it and
 * of that at the long lifetime, written, and of those the reasoning and picture output; what they weigh under the user's weights;
 * and what they cost in US dollars (`cost`).
 */
export interface Spent {
  calls: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  /** Of `cacheWrite`, the tokens of the calls that asked the provider's long lifetime. */
  cacheWriteLong: number;
  output: number;
  reasoning: number;
  imageOutput: number;
  /** The weighted figure, rounded to a whole number: never money. */
  weighted: number;
  /** Money spent and cost-provenance breakdown. */
  cost: CostBreakdown;
}

/** The calls a sum is over: of one chat, begun at or after `from` and before `to`, recorded under one of `turns`; each left out bounds nothing. */
export interface CallsOf {
  chat?: string;
  from?: number;
  to?: number;
  turns?: readonly string[];
}

/** Per-request-part sums, combining request sizes with provider-scaled cache and cost shares where recorded. */
export interface PartSum {
  part: RequestPartKind;
  name: string | null;
  calls: number;
  chars: number;
  tokens: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number | null;
}

/** What a span of calls spent, in all and by each way of cutting it. */
export interface SpanSums {
  total: Spent;
  /** How many of its calls carry their request by part: the sums by part are of those alone. */
  withParts: number;
  /** Total dollar share attributed to model answers (`call_ended.answerCost`) across calls in the span. */
  answerCost: { total: number | null; calls: number };
  byDefinition: { definition: string; spent: Spent }[];
  byOperation: { operation: AgentOperation | null; spent: Spent }[];
  byPart: PartSum[];
  byChat: { chat: string | null; spent: Spent }[];
  byDay: { day: string; spent: Spent }[];
}

/** The rows the records of a run complete, all one user's. */
interface Rows {
  user: string;
  calls: CallRow[];
  sent: SentRow[];
}

/** One start of an agent, while its work goes on: what its calls are for and on what, what its calls that ended have counted, and its call under way. */
interface Start {
  operation: AgentOperation | null;
  purpose: string | null;
  isSave: boolean;
  connection: string;
  model: string;
  api: string | null;
  effort: Effort | null;
  ended: Usage;
  seenCalls: Set<number>;
  open: { n: number; at: number; connection: string; model: string; parts: RequestPart[] | null; sinceLast: number | null } | null;
}

/** What every row of a record's agent carries: its run, its agent and where its run played. */
function whose(record: TraceRecord & { agent: NonNullable<TraceRecord["agent"]> }): Pick<CallRow, "run" | "agent" | "chat" | "turn" | "job" | "definition"> {
  return { run: record.run, agent: record.agent.id, chat: record.scope.chat ?? null, turn: record.scope.turn ?? null, job: record.agent.job ?? null, definition: record.agent.definition };
}

/**
 * Runs followed by their records, in the order RPH gave them: each record gives the rows it completes. An agent's starts not yet
 * ended are held newest last, so a save before a compaction, started under the agent's own handle while its own work waits, takes its
 * own calls and gives the agent's work back when it ends. A run is let go when it ends (a turn's, with its `run_ended`; a job's, with
 * the view that says it ended), or once none of its agents is at work.
 */
class Followed {
  /** Each run going on, by RPH's id for it: its agents at work, by handle. */
  readonly runs = new Map<string, Map<string, Start[]>>();
  /** Keys `${agent}\0${n}\0${isSave}` already completed in an active run so duplicate `call_ended` events (e.g. kill/recovery) are never counted twice. */
  private readonly seenByRun = new Map<string, Set<string>>();

  constructor(private readonly live = true) {}

  private markSeen(run: string, agent: string, call: number, isSave: boolean): boolean {
    let seen = this.seenByRun.get(run);
    if (seen === undefined) this.seenByRun.set(run, (seen = new Set()));
    const key = `${agent}\0${call}\0${isSave ? 1 : 0}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }

  forgetTrace(identity: string): void {
    this.runs.delete(identity);
    this.seenByRun.delete(identity);
  }

  take(record: TraceRecord, identity = record.run): Rows | null {
    const { event, agent } = record;
    if (event.kind === "run_ended") {
      this.forgetTrace(identity);
      return null;
    }
    if (event.kind === "job") {
      if (event.job.ended !== undefined && (identity === record.run || event.job.id === record.run)) {
        this.forgetTrace(identity === record.run ? event.job.id : identity);
      }
      return null;
    }
    if (agent === undefined) return null;
    const of = { ...record, agent };
    const starts = this.runs.get(identity)?.get(agent.id);
    const start = starts?.at(-1);
    switch (event.kind) {
      case "agent_started": {
        const started: Start = {
          operation: event.operation ?? null,
          purpose: event.for ?? null,
          isSave: event.operation === "save",
          connection: event.connection,
          model: event.model,
          api: event.api ?? null,
          effort: event.effort ?? null,
          ended: emptyUsage(),
          seenCalls: new Set(),
          open: null,
        };
        let agents = this.runs.get(identity);
        if (agents === undefined) this.runs.set(identity, (agents = new Map()));
        if (starts === undefined) agents.set(agent.id, [started]);
        else starts.push(started);
        const sent = (event.sent ?? []).map((item, ord): SentRow => ({ ...whose(of), started: record.at, ord, name: item.name, tokens: item.tokens, from: item.from }));
        return sent.length === 0 ? null : { user: record.scope.user, calls: [], sent };
      }
      case "call_started":
        if (start !== undefined) start.open = { n: event.call, at: record.at, connection: event.connection, model: event.model, parts: event.parts ?? null, sinceLast: event.sinceLast ?? null };
        return null;
      case "call_ended": {
        const isSave = start?.isSave ?? false;
        if (start?.seenCalls.has(event.call) || !this.markSeen(identity, agent.id, event.call, isSave)) {
          if (start?.open?.n === event.call) start.open = null;
          return null;
        }
        start?.seenCalls.add(event.call);
        const open = start?.open?.n === event.call ? start.open : null;
        if (start !== undefined) {
          addUsage(start.ended, event.usage);
          if (open !== null) start.open = null;
        }
        // A call whose request never went out was no call, and RPH counts none: it has no row.
        if (event.usage.calls === 0) return null;
        const costKnown = this.live || event.usage.cost !== undefined || event.parts !== undefined || event.answerCost !== undefined;
        const call: CallRow = {
          ...whose(of),
          n: event.call,
          // By the end record alone, so that a row written as the call ran and one read in from the kept trace are one row.
          started: record.at - event.ms,
          ended: record.at,
          plays: agent.plays ?? null,
          operation: start?.operation ?? null,
          purpose: start?.purpose ?? null,
          model: event.model,
          connection: open?.connection ?? start?.connection ?? "",
          api: start?.api ?? null,
          effort: start?.effort ?? null,
          sinceLast: open?.sinceLast ?? null,
          input: event.usage.input,
          cacheRead: event.usage.cacheRead,
          cacheWrite: event.usage.cacheWrite,
          output: event.usage.output,
          reasoning: event.usage.reasoning ?? null,
          imageOutput: event.usage.imageOutput ?? 0,
          cost: event.usage.cost ?? null,
          costKnown,
          partsSpent: event.parts ?? null,
          answerCost: event.answerCost ?? null,
          cutShort: event.cutShort === true,
          estimated: event.usage.estimated ?? null,
          isSave,
          parts: open?.parts ?? null,
          cache: event.cache ?? null,
          stop: event.stop,
          error: event.error ?? null,
        };
        return { user: record.scope.user, calls: [call], sent: [] };
      }
      case "agent_ended": {
        if (starts === undefined || start === undefined) return null;
        starts.pop();
        if (starts.length === 0) {
          const agents = this.runs.get(identity);
          agents?.delete(agent.id);
          if (agents?.size === 0) this.forgetTrace(identity);
        }
        const { open, ended } = start;
        if (open === null) return null;
        // What its work spent beyond its calls that ended: the call a stop or a limit cut off. RPH counts that call as made (its
        // request went out), so it has its row even where the provider reported no token of it.
        const rest = (count: "calls" | "input" | "cacheRead" | "cacheWrite" | "output"): number => Math.max(0, event.usage[count] - ended[count]);
        if (rest("calls") === 0 && rest("input") === 0 && rest("output") === 0) return null;
        if (start.seenCalls.has(open.n) || !this.markSeen(identity, agent.id, open.n, start.isSave)) return null;
        start.seenCalls.add(open.n);
        const endCost = event.usage.cost;
        const doneCost = ended.cost;
        let residualCost: UsageCost | null = null;
        if (endCost !== undefined && endCost.total > (doneCost?.total ?? 0)) {
          const residualTotal = Math.max(0, endCost.total - (doneCost?.total ?? 0));
          const billedDiff = Math.max(0, (endCost.billed ?? (endCost.totalFromProvider === true ? event.usage.calls : 0)) - (doneCost?.billed ?? (doneCost?.totalFromProvider === true ? ended.calls : 0)));
          residualCost = {
            input: Math.max(0, endCost.input - (doneCost?.input ?? 0)),
            output: Math.max(0, endCost.output - (doneCost?.output ?? 0)),
            cacheRead: Math.max(0, endCost.cacheRead - (doneCost?.cacheRead ?? 0)),
            cacheWrite: Math.max(0, endCost.cacheWrite - (doneCost?.cacheWrite ?? 0)),
            total: residualTotal,
            ...(billedDiff > 0 ? { totalFromProvider: true as const, billed: 1 } : {}),
          };
        }
        const call: CallRow = {
          ...whose(of),
          n: open.n,
          started: open.at,
          ended: record.at,
          plays: agent.plays ?? null,
          operation: start.operation,
          purpose: start.purpose,
          model: open.model,
          connection: open.connection,
          api: start.api,
          effort: start.effort,
          sinceLast: open.sinceLast,
          input: rest("input"),
          cacheRead: rest("cacheRead"),
          cacheWrite: rest("cacheWrite"),
          output: rest("output"),
          reasoning: null,
          imageOutput: Math.max(0, (event.usage.imageOutput ?? 0) - (ended.imageOutput ?? 0)),
          cost: residualCost,
          costKnown: this.live || residualCost !== null,
          partsSpent: null,
          answerCost: null,
          cutShort: true,
          estimated: null,
          isSave: start.isSave,
          parts: open.parts,
          cache: null,
          stop: event.status,
          error: null,
        };
        return { user: record.scope.user, calls: [call], sent: [] };
      }
      default:
        return null;
    }
  }
}

/** Writes rows inside a queued write: call rows are deduplicated by `(user, run, agent, n, is_save, trace_scope)` with DO NOTHING so recovery never double-counts or strips complete live rows. */
async function put(into: PgTx, rows: Rows, how: "REPLACE" | "IGNORE", partition?: string): Promise<{ calls: number; sent: number }> {
  const scope = partition ?? "";
  let calls = 0;
  let sent = 0;
  for (const c of rows.calls) {
    calls += (await into.run(
      `INSERT INTO call ("user", run, agent, n, started, ended, chat, turn, job, definition, plays, operation, purpose, model, connection, api, effort, since_last, input, cache_read, cache_write, output, reasoning, image_output, cost, cost_known, parts_spent, answer_cost, cut_short, estimated, is_save, parts, cache, stop, error, trace_scope)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32, $33, $34, $35, $36)
       ON CONFLICT DO NOTHING`,
      [
        rows.user,
        c.run,
        c.agent,
        c.n,
        c.started,
        c.ended,
        c.chat,
        c.turn,
        c.job,
        c.definition,
        c.plays,
        c.operation,
        c.purpose,
        c.model,
        c.connection,
        c.api,
        c.effort,
        c.sinceLast,
        c.input,
        c.cacheRead,
        c.cacheWrite,
        c.output,
        c.reasoning,
        c.imageOutput,
        c.cost === null ? null : JSON.stringify(c.cost),
        c.costKnown ? 1 : 0,
        c.partsSpent === null ? null : JSON.stringify(c.partsSpent),
        c.answerCost,
        c.cutShort ? 1 : 0,
        c.estimated === null ? null : JSON.stringify(c.estimated),
        c.isSave ? 1 : 0,
        c.parts === null ? null : JSON.stringify(c.parts),
        c.cache === null ? null : JSON.stringify(c.cache),
        c.stop,
        c.error,
        scope,
      ],
    )).changes;
  }
  for (const s of rows.sent) {
    const conflict = how === "IGNORE"
      ? "ON CONFLICT DO NOTHING"
      : 'ON CONFLICT ("user", run, agent, started, ord, trace_scope) DO UPDATE SET chat = EXCLUDED.chat, turn = EXCLUDED.turn, job = EXCLUDED.job, definition = EXCLUDED.definition, name = EXCLUDED.name, tokens = EXCLUDED.tokens, chosen = EXCLUDED.chosen';
    sent += (await into.run(
      `INSERT INTO agent_sent ("user", run, agent, started, ord, chat, turn, job, definition, name, tokens, chosen, trace_scope)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) ${conflict}`,
      [rows.user, s.run, s.agent, s.started, s.ord, s.chat, s.turn, s.job, s.definition, s.name, s.tokens, s.from, scope],
    )).changes;
  }
  return { calls, sent };
}

interface CallColumns {
  run: string;
  agent: string;
  n: number;
  started: number;
  ended: number;
  chat: string | null;
  turn: string | null;
  job: string | null;
  definition: string;
  plays: string | null;
  operation: string | null;
  purpose: string | null;
  model: string;
  connection: string;
  api: string | null;
  effort: string | null;
  since_last: number | null;
  input: number;
  cache_read: number;
  cache_write: number;
  output: number;
  reasoning: number | null;
  image_output: number;
  cost: string | null;
  cost_known: number;
  parts_spent: string | null;
  answer_cost: number | null;
  cut_short: number;
  estimated: string | null;
  is_save: number;
  parts: string | null;
  cache: string | null;
  stop: string;
  error: string | null;
}

function callOf(r: CallColumns): CallRow {
  return {
    run: r.run,
    agent: r.agent,
    n: r.n,
    started: r.started,
    ended: r.ended,
    chat: r.chat,
    turn: r.turn,
    job: r.job,
    definition: r.definition,
    plays: r.plays,
    operation: r.operation as AgentOperation | null,
    purpose: r.purpose,
    model: r.model,
    connection: r.connection,
    api: r.api,
    effort: r.effort as Effort | null,
    sinceLast: r.since_last,
    input: r.input,
    cacheRead: r.cache_read,
    cacheWrite: r.cache_write,
    output: r.output,
    reasoning: r.reasoning,
    imageOutput: r.image_output ?? 0,
    cost: r.cost === null ? null : (JSON.parse(r.cost) as UsageCost),
    costKnown: r.cost_known === 1,
    partsSpent: r.parts_spent === null ? null : (JSON.parse(r.parts_spent) as PartSpend[]),
    answerCost: r.answer_cost,
    cutShort: r.cut_short === 1,
    estimated: r.estimated === null ? null : (JSON.parse(r.estimated) as { calls: number; input: number; output: number }),
    isSave: r.is_save === 1,
    parts: r.parts === null ? null : (JSON.parse(r.parts) as RequestPart[]),
    cache: r.cache === null ? null : (JSON.parse(r.cache) as CallCache),
    stop: r.stop,
    error: r.error,
  };
}

const IS_PRICED_SQL = `cost_known = 1 AND cost IS NOT NULL`;
const IS_BILLED_SQL = `((cost::jsonb)->>'totalFromProvider' IN ('true', '1') OR COALESCE(((cost::jsonb)->>'billed')::double precision, 0) > 0)`;

/** What a set of call rows adds up to, as PostgreSQL SQL: tokens, cache lifetime, and money costs/provenance. */
const SPENT = `count(*)::bigint AS calls, COALESCE(sum(input), 0)::double precision AS input, COALESCE(sum(cache_read), 0)::double precision AS "cacheRead", COALESCE(sum(cache_write), 0)::double precision AS "cacheWrite",
  COALESCE(sum(CASE WHEN cache IS NOT NULL AND (cache::jsonb)->>'asked' = 'long' THEN cache_write ELSE 0 END), 0)::double precision AS "cacheWriteLong", COALESCE(sum(output), 0)::double precision AS output, COALESCE(sum(reasoning), 0)::double precision AS reasoning,
  COALESCE(sum(image_output), 0)::double precision AS "imageOutput",
  COALESCE(sum(CASE WHEN ${IS_PRICED_SQL} THEN COALESCE(((cost::jsonb)->>'input')::double precision, 0) ELSE 0 END), 0)::double precision AS "costInput",
  COALESCE(sum(CASE WHEN ${IS_PRICED_SQL} THEN COALESCE(((cost::jsonb)->>'output')::double precision, 0) ELSE 0 END), 0)::double precision AS "costOutput",
  COALESCE(sum(CASE WHEN ${IS_PRICED_SQL} THEN COALESCE(((cost::jsonb)->>'cacheRead')::double precision, 0) ELSE 0 END), 0)::double precision AS "costCacheRead",
  COALESCE(sum(CASE WHEN ${IS_PRICED_SQL} THEN COALESCE(((cost::jsonb)->>'cacheWrite')::double precision, 0) ELSE 0 END), 0)::double precision AS "costCacheWrite",
  COALESCE(sum(CASE WHEN ${IS_PRICED_SQL} THEN COALESCE(((cost::jsonb)->>'total')::double precision, 0) ELSE 0 END), 0)::double precision AS "costTotal",
  COALESCE(sum(CASE WHEN ${IS_PRICED_SQL} AND ${IS_BILLED_SQL} THEN 1 ELSE 0 END), 0)::bigint AS "billedCalls",
  COALESCE(sum(CASE WHEN ${IS_PRICED_SQL} AND ${IS_BILLED_SQL} THEN COALESCE(((cost::jsonb)->>'total')::double precision, 0) ELSE 0 END), 0)::double precision AS "billedTotal",
  COALESCE(sum(CASE WHEN ${IS_PRICED_SQL} AND NOT ${IS_BILLED_SQL} THEN COALESCE(((cost::jsonb)->>'total')::double precision, 0) ELSE 0 END), 0)::double precision AS "reckonedTotal",
  COALESCE(sum(CASE WHEN ${IS_PRICED_SQL} THEN 1 ELSE 0 END), 0)::bigint AS "pricedCalls",
  COALESCE(sum(CASE WHEN cost_known = 1 AND cost IS NULL THEN 1 ELSE 0 END), 0)::bigint AS "unpricedCalls",
  COALESCE(sum(CASE WHEN cost_known = 0 THEN 1 ELSE 0 END), 0)::bigint AS "preBuildCalls",
  COALESCE(sum(cut_short), 0)::bigint AS "cutShortCalls"`;

/** Tokens and money as counted, before any weight is put on them. */
interface Counted {
  calls: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWriteLong: number;
  output: number;
  reasoning: number;
  imageOutput: number;
  costInput: number;
  costOutput: number;
  costCacheRead: number;
  costCacheWrite: number;
  costTotal: number;
  billedCalls: number;
  billedTotal: number;
  reckonedTotal: number;
  pricedCalls: number;
  unpricedCalls: number;
  preBuildCalls: number;
  cutShortCalls: number;
}

/**
 * What tokens weigh, not rounded: those sent fresh count 1 each (RPH's `input` holds what was read from and written to the cache,
 * so they are what is left of it), and the rest by their weights.
 */
function weigh(of: Pick<Counted, "input" | "cacheRead" | "cacheWrite" | "cacheWriteLong" | "output">, by: Weights): number {
  const short = of.cacheWrite - of.cacheWriteLong;
  return of.input - of.cacheRead - of.cacheWrite + of.cacheRead * by.cacheRead + short * by.cacheWrite + of.cacheWriteLong * by.cacheWriteLong + of.output * by.output;
}

const nothingCost = (): CostBreakdown => ({
  total: null,
  uncached: null,
  cached: null,
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  billed: { calls: 0, total: 0 },
  reckoned: { calls: 0, total: 0 },
  pricedCalls: 0,
  unpricedCalls: 0,
  preBuildCalls: 0,
  cutShortCalls: 0,
});

interface Accumulator extends Spent {
  rawTotal: number;
}

const nothingSpent = (): Accumulator => ({
  calls: 0,
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cacheWriteLong: 0,
  output: 0,
  reasoning: 0,
  imageOutput: 0,
  weighted: 0,
  cost: nothingCost(),
  rawTotal: 0,
});

/** Adds what calls on one connection counted to a sum, weighed by that connection's weights; the sum's weighted figure is rounded once it is whole (`whole`). */
function add(sum: Accumulator, counted: Counted, by: Weights): void {
  sum.calls += counted.calls;
  sum.input += counted.input;
  sum.cacheRead += counted.cacheRead;
  sum.cacheWrite += counted.cacheWrite;
  sum.cacheWriteLong += counted.cacheWriteLong;
  sum.output += counted.output;
  sum.reasoning += counted.reasoning;
  sum.imageOutput += counted.imageOutput;
  sum.weighted += weigh(counted, by);
  const { cost } = sum;
  cost.input += counted.costInput;
  cost.output += counted.costOutput;
  cost.cacheRead += counted.costCacheRead;
  cost.cacheWrite += counted.costCacheWrite;
  cost.billed.calls += counted.billedCalls;
  cost.billed.total += counted.billedTotal;
  cost.reckoned.calls += Math.max(0, counted.pricedCalls - counted.billedCalls);
  cost.reckoned.total += counted.reckonedTotal;
  cost.pricedCalls += counted.pricedCalls;
  cost.unpricedCalls += counted.unpricedCalls;
  cost.preBuildCalls += counted.preBuildCalls;
  cost.cutShortCalls += counted.cutShortCalls;
  sum.rawTotal += counted.costTotal;
}

function whole(sum: Accumulator): Spent {
  const { rawTotal, ...rest } = sum;
  const cached = rest.cost.cacheRead + rest.cost.cacheWrite;
  const priced = rest.cost.pricedCalls > 0;
  return {
    ...rest,
    weighted: Math.round(rest.weighted),
    cost: {
      ...rest.cost,
      total: priced ? rawTotal : null,
      cached: priced ? cached : null,
      uncached: priced ? Math.max(0, rawTotal - cached) : null,
    },
  };
}

/** One call's tokens and money as a sum counts them. */
function countedOf(c: CallRow): Counted {
  const priced = c.costKnown && c.cost !== null;
  const cost = priced ? c.cost! : null;
  const isBilled = cost !== null && (cost.totalFromProvider === true || (cost.billed ?? 0) > 0);
  return {
    calls: 1,
    input: c.input,
    cacheRead: c.cacheRead,
    cacheWrite: c.cacheWrite,
    cacheWriteLong: c.cache?.asked === "long" ? c.cacheWrite : 0,
    output: c.output,
    reasoning: c.reasoning ?? 0,
    imageOutput: c.imageOutput,
    costInput: cost?.input ?? 0,
    costOutput: cost?.output ?? 0,
    costCacheRead: cost?.cacheRead ?? 0,
    costCacheWrite: cost?.cacheWrite ?? 0,
    costTotal: cost?.total ?? 0,
    billedCalls: isBilled ? 1 : 0,
    billedTotal: isBilled ? cost.total : 0,
    reckonedTotal: cost !== null && !isBilled ? cost.total : 0,
    pricedCalls: priced ? 1 : 0,
    unpricedCalls: c.costKnown && c.cost === null ? 1 : 0,
    preBuildCalls: c.costKnown ? 0 : 1,
    cutShortCalls: c.cutShort ? 1 : 0,
  };
}

/** What one call weighs, by its connection's weights. */
export function weighedCall(call: CallRow, weights: UsageWeights): number {
  return Math.round(weigh(countedOf(call), weightsOf(weights, call.connection)));
}

/** What these calls spent together, each weighed by its connection's weights. */
export function spentBy(calls: readonly CallRow[], weights: UsageWeights): Spent {
  const sum = nothingSpent();
  for (const c of calls) add(sum, countedOf(c), weightsOf(weights, c.connection));
  return whole(sum);
}

export class CallRows {
  readonly #live = new Followed(true);
  /** Rows queued and not yet written. */
  readonly #pending = new Set<Promise<unknown>>();

  constructor(
    private readonly db: PgDb,
    private readonly writes: Writes,
    private readonly log: Log,
  ) {}

  /**
   * A record of RPH's trace, as it came. Never waits, and never fails the trace: the rows it completes are queued, and a row that
   * cannot be made or written is logged, its record going on to the live view and the turn's folder as every other does.
   */
  record(record: TraceRecord, identity = record.run, partition?: string): void {
    const lost = (error: unknown): void => this.log.error("A model call's row could not be kept. Its run's kept trace still holds the call; Read them in adds it only where its turn or job has no row at all.", { run: record.run, error: error instanceof Error ? error.message : String(error) });
    try {
      const rows = this.#live.take(record, identity);
      if (rows === null) return;
      const done = this.writes.run(async (into) => await put(into, rows, partition ? "IGNORE" : "REPLACE", partition),
        "keeping a model call's row").catch(lost);
      this.#pending.add(done);
      void done.finally(() => this.#pending.delete(done));
    } catch (error) {
      lost(error);
    }
  }

  /** Resolves once every row queued so far is written, or logged as not kept. */
  async settled(): Promise<void> {
    while (this.#pending.size > 0) await Promise.allSettled([...this.#pending]);
  }

  forgetTrace(identity: string): void {
    this.#live.forgetTrace(identity);
  }

  /** What is held now: the runs followed, and the rows not yet written. */
  held(): { runs: number; writes: number } {
    return { runs: this.#live.runs.size, writes: this.#pending.size };
  }

  /**
   * Reads kept records in, in the order RPH gave them (a turn folder's, or a job's own): the rows they complete are written where
   * none is kept yet, never over a row written as its call ran. How many rows it added, and how many of the calls added carry no
   * parts (a trace kept before RPH told them holds each call's totals alone).
   */
  async readIn(records: readonly TraceRecord[]): Promise<{ calls: number; sent: number; withoutParts: number }> {
    if (records.some(record => "generation" in record || "path" in record)) throw new Error("forbidden");
    const followed = new Followed(false);
    const found = records.flatMap((record) => followed.take(record) ?? []);
    if (found.length === 0) return { calls: 0, sent: 0, withoutParts: 0 };
    return await this.writes.run(async (into) => {
      const added = { calls: 0, sent: 0, withoutParts: 0 };
      for (const rows of found) {
        // Call by call, so that each one added is known to carry parts or none.
        for (const call of rows.calls) {
          const wrote = (await put(into, { user: rows.user, calls: [call], sent: [] }, "IGNORE")).calls;
          added.calls += wrote;
          if (call.parts === null) added.withoutParts += wrote;
        }
        added.sent += (await put(into, { user: rows.user, calls: [], sent: rows.sent }, "IGNORE")).sent;
      }
      return added;
    }, "reading a kept trace in as rows of its model calls");
  }

  /** Removes the user's rows of calls that began before `before`, and of what agents started before it were handed. How many rows went. */
  async prune(user: string, before: number, partition?: string): Promise<number> {
    // Age detail only. Terminal watermarks must outlive replayable source rows.
    const scopeClause = partition === undefined ? "" : " AND trace_scope = $3";
    const args = partition === undefined ? [user, before] : [user, before, partition];
    return await this.writes.run(async (into) =>
      (await into.run('DELETE FROM call WHERE "user" = $1 AND started < $2' + scopeClause + await expiryFilter(into, user, "call"), args)).changes +
      (await into.run('DELETE FROM agent_sent WHERE "user" = $1 AND started < $2' + scopeClause + await expiryFilter(into, user, "agent_sent"), args)).changes,
      "removing old rows of model calls");
  }

  /** The calls recorded under any of these turns, each turn's runs' and its jobs' alike, in the order their requests went out. */
  async ofTurns(user: string, turns: readonly string[], partition?: string): Promise<CallRow[]> {
    if (turns.length === 0) return [];
    const ids = JSON.stringify(turns);
    const key = await traceSelection(this.db, user, ids, partition);
    const scopeClause = key.args.length > 0 ? " AND trace_scope = $3" : "";
    return (await this.db.all<CallColumns>(
      `SELECT * FROM call WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")})${scopeClause} ORDER BY started, n`,
      [user, ids, ...key.args],
    )).map(callOf);
  }

  /** What the agents started under any of these turns were handed, in the order each was started and handed them. */
  async sentOfTurns(user: string, turns: readonly string[], partition?: string): Promise<SentRow[]> {
    if (turns.length === 0) return [];
    const ids = JSON.stringify(turns);
    const key = await traceSelection(this.db, user, ids, partition);
    const scopeClause = key.args.length > 0 ? " AND trace_scope = $3" : "";
    return (await this.db.all<Omit<SentRow, "from"> & { chosen: SentItem["from"] }>(
      `SELECT run, agent, started, ord, chat, turn, job, definition, name, tokens, chosen FROM agent_sent WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")})${scopeClause} ORDER BY started, ord`,
      [user, ids, ...key.args],
    )).map(({ chosen, ...row }) => ({ ...row, from: chosen }));
  }

  /** How many calls of the turn's own runs are kept: those recorded under the turn by an agent of no job (a job's calls are its own run's). */
  async keptOfTurn(user: string, turn: string, partition?: string): Promise<number> {
    const key = await traceSelection(this.db, user, JSON.stringify([turn]), partition);
    const scopeClause = key.args.length > 0 ? " AND trace_scope = $3" : "";
    const row = await this.db.get<{ n: number }>(
      `SELECT count(*)::bigint AS n FROM call WHERE "user" = $1 AND turn = $2 AND job IS NULL${scopeClause}`,
      [user, turn, ...key.args],
    );
    return row?.n ?? 0;
  }

  /**
   * What the kept calls recorded under each of these turns weigh, not rounded: those of the turn's own runs together, and each of
   * its jobs' by the job's id. A turn none of whose calls is kept is not in the answer.
   */
  async weighedOfTurns(user: string, turns: readonly string[], weights: UsageWeights, partition?: string): Promise<Map<string, { runs: number; jobs: Map<string, number> }>> {
    const by = new Map<string, { runs: number; jobs: Map<string, number> }>();
    if (turns.length === 0) return by;
    const ids = JSON.stringify(turns);
    const key = await traceSelection(this.db, user, ids, partition);
    const scopeClause = key.args.length > 0 ? " AND c.trace_scope = $3" : "";
    const rows = await this.db.all<Counted & { turn: string; job: string | null; connection: string }>(
      `SELECT c.turn AS turn, c.job AS job, c.connection AS connection, ${SPENT} FROM call c WHERE c."user" = $1 AND c.turn = ANY(${pgTextArray("$2")})${scopeClause} GROUP BY 1, 2, 3`,
      [user, ids, ...key.args],
    );
    for (const r of rows) {
      let of = by.get(r.turn);
      if (of === undefined) by.set(r.turn, (of = { runs: 0, jobs: new Map() }));
      const weighed = weigh(r, weightsOf(weights, r.connection));
      if (r.job === null) of.runs += weighed;
      else of.jobs.set(r.job, (of.jobs.get(r.job) ?? 0) + weighed);
    }
    return by;
  }

  /**
   * Per-turn and per-job token and cost totals computed purely in SQL (`SUM(...) ... GROUP BY`), without materializing JSON-blob rows
   * (`parts`, `parts_spent`, `cache`, `estimated`).
   */
  async totalsOfTurns(user: string, turns: readonly string[], weights: UsageWeights, partition?: string): Promise<Map<string, { runs: Spent; jobs: Map<string, Spent> }>> {
    const out = new Map<string, { runs: Spent; jobs: Map<string, Spent> }>();
    if (turns.length === 0) return out;
    const ids = JSON.stringify(turns);
    const key = await traceSelection(this.db, user, ids, partition);
    const scopeClause = key.args.length > 0 ? " AND trace_scope = $3" : "";
    const rows = await this.db.all<Counted & { turn: string; job: string | null; connection: string }>(
      `SELECT turn, job, connection, ${SPENT} FROM call WHERE "user" = $1 AND turn = ANY(${pgTextArray("$2")})${scopeClause} GROUP BY 1, 2, 3`,
      [user, ids, ...key.args],
    );
    const acc = new Map<string, { runs: Accumulator; jobs: Map<string, Accumulator> }>();
    for (const r of rows) {
      let entry = acc.get(r.turn);
      if (entry === undefined) acc.set(r.turn, (entry = { runs: nothingSpent(), jobs: new Map() }));
      const by = weightsOf(weights, r.connection);
      if (r.job === null) add(entry.runs, r, by);
      else {
        let jobAcc = entry.jobs.get(r.job);
        if (jobAcc === undefined) entry.jobs.set(r.job, (jobAcc = nothingSpent()));
        add(jobAcc, r, by);
      }
    }
    for (const [turn, entry] of acc) {
      const jobs = new Map<string, Spent>();
      for (const [job, sum] of entry.jobs) jobs.set(job, whole(sum));
      out.set(turn, { runs: whole(entry.runs), jobs });
    }
    return out;
  }

  /**
   * What the user's calls of a span spent: in all, and by the definition that made them, by what they were for, by the parts of
   * their requests, by chat (none for a job of no chat) and by the day each began, counted `offset` minutes east of UTC. Each sum
   * is added up connection by connection, so that each connection's calls are weighed by its own weights.
   */
  async sums(user: string, of: CallsOf, offset: number, weights: UsageWeights, partition?: string): Promise<SpanSums> {
    return await CallRows.sums(this.db, user, of, offset, weights, partition);
  }

  static async sums(db: PgQueryable, user: string, of: CallsOf, offset: number, weights: UsageWeights, partition?: string): Promise<SpanSums> {
    const empty = (): SpanSums => ({
      total: whole(nothingSpent()),
      withParts: 0,
      answerCost: { total: null, calls: 0 },
      byDefinition: [],
      byOperation: [],
      byPart: [],
      byChat: [],
      byDay: [],
    });
    if (of.turns !== undefined && of.turns.length === 0) return empty();
    const args: (string | number)[] = [offset * 60_000, user];
    const where = ['c."user" = $2'];
    if (partition !== undefined) {
      args.push(partition);
      where.push(`c.trace_scope = $${args.length}`);
    }
    if (of.chat !== undefined) {
      args.push(of.chat);
      where.push(`c.chat = $${args.length}`);
    }
    if (of.from !== undefined) {
      args.push(of.from);
      where.push(`c.started >= $${args.length}`);
    }
    if (of.to !== undefined) {
      args.push(of.to);
      where.push(`c.started < $${args.length}`);
    }
    if (of.turns !== undefined) {
      args.push(JSON.stringify(of.turns));
      where.push(`c.turn = ANY(${pgTextArray(`$${args.length}`)})`);
    }
    const span = where.join(" AND ");
    // Single indexed CTE scan computes total, byDefinition, byOperation, byChat, byDay, withParts, and answerCost in one pass
    // instead of scanning `call` six separate times.
    type GroupedRow = Counted & {
      definition: string;
      operation: string | null;
      chat: string | null;
      day: string;
      connection: string;
      withParts: number;
      answerCostTotal: number | null;
      answerCostCalls: number;
    };
    const grouped = await db.all<GroupedRow>(
      `WITH base AS (
         SELECT c.definition, c.operation, c.chat, to_char(to_timestamp((c.started + $1) / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, c.connection,
           c.input, c.cache_read, c.cache_write, c.output, c.reasoning, c.image_output, c.cost_known, c.cost, c.cut_short, c.parts, c.answer_cost,
           CASE WHEN c.cache IS NOT NULL AND (c.cache::jsonb)->>'asked' = 'long' THEN c.cache_write ELSE 0 END AS cw_long,
           CASE WHEN c.cost_known = 1 AND c.cost IS NOT NULL THEN 1 ELSE 0 END AS is_priced,
           CASE WHEN c.cost_known = 1 AND c.cost IS NOT NULL AND ((c.cost::jsonb)->>'totalFromProvider' IN ('true', '1') OR COALESCE(((c.cost::jsonb)->>'billed')::double precision, 0) > 0) THEN 1 ELSE 0 END AS is_billed,
           CASE WHEN c.cost_known = 1 AND c.cost IS NOT NULL THEN COALESCE(((c.cost::jsonb)->>'total')::double precision, 0) ELSE 0 END AS c_total
         FROM call c WHERE ${span}
       )
       SELECT definition, operation, chat, day, connection,
         count(*)::bigint AS calls,
         COALESCE(sum(input), 0)::double precision AS input,
         COALESCE(sum(cache_read), 0)::double precision AS "cacheRead",
         COALESCE(sum(cache_write), 0)::double precision AS "cacheWrite",
         COALESCE(sum(cw_long), 0)::double precision AS "cacheWriteLong",
         COALESCE(sum(output), 0)::double precision AS output,
         COALESCE(sum(reasoning), 0)::double precision AS reasoning,
         COALESCE(sum(image_output), 0)::double precision AS "imageOutput",
         COALESCE(sum(CASE WHEN is_priced = 1 THEN COALESCE(((cost::jsonb)->>'input')::double precision, 0) ELSE 0 END), 0)::double precision AS "costInput",
         COALESCE(sum(CASE WHEN is_priced = 1 THEN COALESCE(((cost::jsonb)->>'output')::double precision, 0) ELSE 0 END), 0)::double precision AS "costOutput",
         COALESCE(sum(CASE WHEN is_priced = 1 THEN COALESCE(((cost::jsonb)->>'cacheRead')::double precision, 0) ELSE 0 END), 0)::double precision AS "costCacheRead",
         COALESCE(sum(CASE WHEN is_priced = 1 THEN COALESCE(((cost::jsonb)->>'cacheWrite')::double precision, 0) ELSE 0 END), 0)::double precision AS "costCacheWrite",
         COALESCE(sum(c_total), 0)::double precision AS "costTotal",
         COALESCE(sum(is_billed), 0)::bigint AS "billedCalls",
         COALESCE(sum(CASE WHEN is_billed = 1 THEN c_total ELSE 0 END), 0)::double precision AS "billedTotal",
         COALESCE(sum(CASE WHEN is_priced = 1 AND is_billed = 0 THEN c_total ELSE 0 END), 0)::double precision AS "reckonedTotal",
         COALESCE(sum(is_priced), 0)::bigint AS "pricedCalls",
         COALESCE(sum(CASE WHEN cost_known = 1 AND cost IS NULL THEN 1 ELSE 0 END), 0)::bigint AS "unpricedCalls",
         COALESCE(sum(CASE WHEN cost_known = 0 THEN 1 ELSE 0 END), 0)::bigint AS "preBuildCalls",
         COALESCE(sum(cut_short), 0)::bigint AS "cutShortCalls",
         count(parts)::bigint AS "withParts",
         sum(answer_cost)::double precision AS "answerCostTotal",
         count(answer_cost)::bigint AS "answerCostCalls"
       FROM base GROUP BY 1, 2, 3, 4, 5`,
      args,
    );
    if (grouped.length === 0) return empty();
    const total = nothingSpent();
    let withParts = 0;
    let answerCostTotal = 0;
    let answerCostCalls = 0;
    const defMap = new Map<string, Accumulator>();
    const opMap = new Map<string | null, Accumulator>();
    const chatMap = new Map<string | null, Accumulator>();
    const dayMap = new Map<string, Accumulator>();
    const bump = <K>(map: Map<K, Accumulator>, k: K, row: Counted, by: Weights): void => {
      let acc = map.get(k);
      if (acc === undefined) map.set(k, (acc = nothingSpent()));
      add(acc, row, by);
    };
    for (const r of grouped) {
      const by = weightsOf(weights, r.connection);
      add(total, r, by);
      withParts += r.withParts;
      if (r.answerCostCalls > 0) {
        answerCostCalls += r.answerCostCalls;
        answerCostTotal += r.answerCostTotal ?? 0;
      }
      bump(defMap, r.definition, r, by);
      bump(opMap, r.operation, r, by);
      bump(chatMap, r.chat, r, by);
      bump(dayMap, r.day, r, by);
    }
    const sortByWeight = <K extends string | null>(map: Map<K, Accumulator>): { key: K; spent: Spent }[] =>
      [...map]
        .map(([cut, sum]) => ({ key: cut, spent: whole(sum) }))
        .sort((a, b) => b.spent.weighted - a.spent.weighted || b.spent.input + b.spent.output - (a.spent.input + a.spent.output) || (a.key === b.key ? 0 : a.key === null ? 1 : b.key === null ? -1 : a.key < b.key ? -1 : 1));
    const partsArgs = args.slice(1);
    const partsSpan = span.replace(/\$(\d+)/g, (_, n) => `$${Number(n) - 1}`);
    const partsRaw =
      withParts === 0
        ? []
        : await db.all<{ part: RequestPartKind; name: string | null; calls: number; chars: number; tokens: number }>(
            `SELECT p.value->>'part' AS part, p.value->>'name' AS name,
               count(DISTINCT (c."user", c.run, c.agent, c.n, c.started, c.trace_scope))::bigint AS calls,
               COALESCE(sum((p.value->>'chars')::double precision), 0)::double precision AS chars,
               COALESCE(sum((p.value->>'tokens')::double precision), 0)::double precision AS tokens
             FROM call c CROSS JOIN LATERAL jsonb_array_elements((c.parts)::jsonb) AS p(value)
             WHERE ${partsSpan} AND c.parts IS NOT NULL
             GROUP BY 1, 2 ORDER BY tokens DESC, 1, 2`,
            partsArgs,
          );
    const partsSpentRows = await db.all<{ part: RequestPartKind; name: string | null; calls: number; tokens: number; cacheRead: number; cacheWrite: number; costSum: number | null; pricedCalls: number }>(
      `SELECT p.value->>'part' AS part, p.value->>'name' AS name,
         count(DISTINCT (c."user", c.run, c.agent, c.n, c.started, c.trace_scope))::bigint AS calls,
         COALESCE(sum((p.value->>'tokens')::double precision), 0)::double precision AS tokens,
         COALESCE(sum((p.value->>'cacheRead')::double precision), 0)::double precision AS "cacheRead",
         COALESCE(sum((p.value->>'cacheWrite')::double precision), 0)::double precision AS "cacheWrite",
         sum((p.value->>'cost')::double precision)::double precision AS "costSum",
         count(p.value->>'cost')::bigint AS "pricedCalls"
       FROM call c CROSS JOIN LATERAL jsonb_array_elements((c.parts_spent)::jsonb) AS p(value)
       WHERE ${partsSpan} AND c.parts_spent IS NOT NULL
       GROUP BY 1, 2`,
      partsArgs,
    );
    const byPartMap = new Map<string, PartSum>();
    for (const p of partsRaw) {
      byPartMap.set(`${p.part}\0${p.name ?? ""}`, { ...p, cacheRead: 0, cacheWrite: 0, cost: null });
    }
    for (const s of partsSpentRows) {
      const k = `${s.part}\0${s.name ?? ""}`;
      const existing = byPartMap.get(k);
      const cost = s.pricedCalls > 0 && s.costSum !== null ? s.costSum : null;
      if (existing !== undefined) {
        existing.cacheRead = s.cacheRead;
        existing.cacheWrite = s.cacheWrite;
        existing.cost = cost;
      } else {
        byPartMap.set(k, { part: s.part, name: s.name, calls: s.calls, chars: 0, tokens: s.tokens, cacheRead: s.cacheRead, cacheWrite: s.cacheWrite, cost });
      }
    }
    const parts = [...byPartMap.values()].sort((a, b) => b.tokens - a.tokens || (a.part < b.part ? -1 : a.part > b.part ? 1 : (a.name ?? "") < (b.name ?? "") ? -1 : (a.name ?? "") > (b.name ?? "") ? 1 : 0));
    return {
      total: whole(total),
      withParts,
      answerCost: { total: answerCostCalls > 0 ? answerCostTotal : null, calls: answerCostCalls },
      byDefinition: sortByWeight(defMap).map((r) => ({ definition: r.key, spent: r.spent })),
      byOperation: sortByWeight(opMap).map((r) => ({ operation: r.key as AgentOperation | null, spent: r.spent })),
      byPart: parts,
      byChat: sortByWeight(chatMap).map((r) => ({ chat: r.key, spent: r.spent })),
      byDay: [...dayMap]
        .map(([day, sum]) => ({ day, spent: whole(sum) }))
        .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0)),
    };
  }
}
