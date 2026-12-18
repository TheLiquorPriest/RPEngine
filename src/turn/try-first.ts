// "Let the Assistant try first" (`assistant.tryFirst`, off as shipped, settable for one chat): when a turn of a chat where it is on stops
// on a failure (a provider's refusal among them; never a stop, a limit or a restart) and is kept to go on with, the Assistant is started
// in a job of that chat, as a job the user starts is, for the purpose `mend-turn`, with the brief of `.prompts/turn-mend.md` and the
// turn as it stopped given by name (`turn:halted(<turn>)`). It is started once for a turn, whatever becomes of the runs after it: the
// job is kept with the turn (`HaltedTurns.tried`). What it may do is its brief's and its tools' (it goes on with the turn once, with
// `turn_go_on`); nothing here does more than start it.
//
// The item `turn:halted(<turn>)` lays the turn's facts out by the template `.prompts/turn-halted.md`: what stopped it and the error's
// own words, the work that stands, its lead, its points, the request a refusal kept, the last records of its trace as facts, what the
// lead's last call held by part, his connections, and the connection named for refused calls.

import { SETTINGS as RPH_SETTINGS } from "rp-harness/helpers";
import type { FilesPort, JsonValue, Log } from "rp-harness/contracts";
import type { ResumableTurn, TraceRecord } from "../app/host-contracts";
type Harness = import("./lane").PlacingHarness;
import { type Fields, loadGuidance } from "../app/guidance";
import { portTexts, readConfig } from "../app/config-read";
import { ASSISTANT_AGENT, ASSISTANT_TRY_FIRST, ASSISTANT_TRY_FIRST_EVENTS } from "../assistant/settings";
import type { PlacingHarness } from "./lane";
import type { Expected, OwnJobs } from "./own-jobs";
import type { HaltedRow, HaltedTurns } from "./resume";
import type { Runs } from "./runs";
import { NO_SESSION } from "./turns";

/** The part whose line `mend` briefs the job, and the purpose it is started for. */
export const TURN_MEND_PART = "turn-mend";
export const MEND_PURPOSE = "mend-turn";
/** The template the item `turn:halted(<turn>)` is laid out by. */
export const TURN_HALTED_PART = "turn-halted";
/** The item, by the turn it names. */
export const TURN_HALTED_ITEM = /^turn:halted\(([^)]+)\)$/;

export interface TryFirstDeps {
  files: FilesPort;
  harness(): PlacingHarness;
  ownJobs: Pick<OwnJobs, "expect" | "forget">;
  halted: Pick<HaltedTurns, "tried">;
  /** Told once a job is started for a turn, so the line under its reply says the Assistant is trying. */
  told(row: HaltedRow): void;
  log: Log;
}

/** What `TurnLaneDeps.tryFirst` is: never awaited by the lane, its failures logged. */
export function tryFirstStarter(deps: TryFirstDeps): (row: HaltedRow, resumable: ResumableTurn) => void {
  return (row) => {
    void start(deps, row).catch((error: unknown) => deps.log.warn("The Assistant could not be started to try a stopped turn first; the turn is offered to go on with as ever.", { chat: row.chat, turn: row.turn, error: error instanceof Error ? error.message : String(error) }));
  };
}

async function start(deps: TryFirstDeps, row: HaltedRow): Promise<void> {
  const at = { user: row.user, chat: row.chat };
  const read = readConfig(await portTexts(deps.files, at), deps.log, [ASSISTANT_TRY_FIRST, ASSISTANT_AGENT]);
  if (read.value(ASSISTANT_TRY_FIRST) !== true) return;
  const part = await loadGuidance(deps.files, { ...at, session: NO_SESSION }).part(TURN_MEND_PART);
  const brief = part?.format === "lines" ? part.line("mend", { turn: row.turn }) : undefined;
  if (brief === undefined || brief.trim() === "") {
    deps.log.warn(`The Assistant was not started to try a stopped turn first: the part ${TURN_MEND_PART} is switched off or has no line mend, which briefs it.`, { chat: row.chat, turn: row.turn });
    return;
  }
  const agent = String(read.value(ASSISTANT_AGENT));
  // His own job, claimed as his only once its chat is placed, as RPH starts it: what it is given of the turn is given by name.
  let expected: Expected | undefined;
  try {
    const job = await deps.harness().jobs.start({ user: row.user, chat: row.chat, session: NO_SESSION }, { agent, brief, for: MEND_PURPOSE, attach: [`turn:halted(${row.turn})`] }, () => {
      expected = deps.ownJobs.expect({ user: row.user, chat: row.chat, agent });
    });
    if ("refused" in job) {
      deps.log.warn("The Assistant was not started to try a stopped turn first: jobs refused it.", { chat: row.chat, turn: row.turn, refused: JSON.stringify(job) });
      return;
    }
    await deps.halted.tried(row.user, row.turn, job.id);
    deps.told(row);
  } finally {
    if (expected !== undefined) deps.ownJobs.forget(expected);
  }
}

export interface HaltedFactsDeps {
  files: FilesPort;
  runs: Pick<Runs, "record">;
  /** The records a turn's folder keeps of what ran in it. */
  kept(scope: { user: string; chat: string; session: string; turn: string }): Promise<TraceRecord[]>;
  harness(): Harness;
  log: Log;
}

/** A record's facts, without the text a model wrote or a tool gave back, which the trace keeps and the turn's folder holds. */
function factsOf(record: TraceRecord): string {
  const event = record.event as unknown as Record<string, JsonValue>;
  const { kind: _kind, text: _text, thinking: _thinking, result: _result, args: _args, partial: _partial, messages: _messages, ...facts } = event;
  return JSON.stringify(facts);
}

/** The fields of `turn-halted.md` for a turn kept to go on with, as RPH answers it now. */
export async function haltedFacts(deps: HaltedFactsDeps, row: HaltedRow, halt: ResumableTurn): Promise<Fields> {
  const at = { user: row.user, chat: row.chat };
  const read = readConfig(await portTexts(deps.files, at), deps.log, [ASSISTANT_TRY_FIRST_EVENTS, ...RPH_SETTINGS.filter((def) => def.key === "calls.refusalFallback")]);
  const most = Number(read.value(ASSISTANT_TRY_FIRST_EVENTS));
  const fallbackDef = RPH_SETTINGS.find((def) => def.key === "calls.refusalFallback");
  const fallback = fallbackDef === undefined ? null : read.value(fallbackDef);
  const run = await deps.runs.record(row.user, row.turn);
  const records = await deps.kept({ user: row.user, chat: row.chat, session: row.session, turn: row.turn }).catch(() => []);
  const own = run?.traceRun === null || run === null ? records : records.filter((r) => r.run === run.traceRun);
  const lead = own.find((r) => r.event.kind === "run_started")?.agent?.id;
  const failed = own.findLast((r) => r.event.kind === "call_failed");
  const kept = failed !== undefined && "kept" in failed.event && typeof failed.event.kept === "string" ? failed.event.kept : undefined;
  const lastCall = own.findLast((r) => r.event.kind === "call_started" && r.agent?.id === lead);
  const parts = lastCall !== undefined && lastCall.event.kind === "call_started" ? (lastCall.event.parts ?? []) : [];
  const connections = await deps
    .harness()
    .models.list(row.user)
    .then((list) => list.connections.map((c) => ({ name: c.name, id: c.id })))
    .catch(() => []);
  const error = halt.error;
  return {
    turn: row.turn,
    cause: halt.cause,
    is: { [halt.cause]: true },
    at: new Date(halt.at).toISOString(),
    ...(error === undefined
      ? {}
      : {
          error: {
            code: error.code,
            ...(error.detail !== undefined ? { detail: error.detail } : {}),
            ...(error.broke !== undefined ? { failure: error.broke.failure, tries: error.broke.tries, ...(error.broke.category !== undefined ? { category: error.broke.category } : {}), ...(error.broke.connection !== undefined ? { connection: error.broke.connection } : {}) } : {}),
          },
          ...(error.broke?.failure === "refused" ? { refused: true } : {}),
        }),
    ...(halt.limit !== undefined ? { limit: { limit: halt.limit.limit, per: halt.limit.per, max: halt.limit.max, value: halt.limit.value } } : {}),
    work: { calls: halt.calls, minutes: Math.round(halt.ms / 60_000), tokensIn: halt.usage.input, tokensOut: halt.usage.output, shown: halt.shown.length },
    lead: { definition: halt.lead.definition, connection: halt.lead.connection, model: halt.lead.model, ...(halt.lead.effort !== undefined ? { effort: halt.lead.effort } : {}) },
    points: halt.points.map((p) => ({ call: p.call, at: new Date(p.at).toISOString(), tools: p.tools.join(", ") })),
    ...(halt.whole ? {} : { rebuilt: true }),
    ...(kept !== undefined ? { kept } : {}),
    events: own.slice(-Math.max(0, most)).map((r) => ({ seq: r.seq, kind: r.event.kind, ...(r.agent !== undefined ? { agent: r.agent.definition } : {}), facts: factsOf(r) })),
    window: parts.map((p) => ({ part: p.part, ...(p.name !== undefined ? { name: p.name } : {}), tokens: p.tokens })),
    connections,
    ...(typeof fallback === "string" && fallback.trim() !== "" ? { fallback } : {}),
  };
}

/** The item `turn:halted(<turn>)` laid out, or its template's words for none where the turn is not kept to go on with; null where the template is off. */
export async function haltedView(deps: HaltedFactsDeps, scope: { user: string; chat?: string }, found: { row: HaltedRow; resumable: ResumableTurn } | undefined): Promise<string | null> {
  const layout = await loadGuidance(deps.files, { user: scope.user, chat: scope.chat ?? "", session: NO_SESSION }).part(TURN_HALTED_PART);
  if (layout?.format !== "template") return null;
  if (found === undefined) return layout.render({ none: true }).text.trim();
  return layout.render(await haltedFacts(deps, found.row, found.resumable)).text.trim();
}
