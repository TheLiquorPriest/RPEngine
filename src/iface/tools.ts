// The engine's tools as the host hands them to RPH (plan §6.8, Appendix A `ToolsPort`): the four
// fixed tools and the searchable ones, each with its words from its file. The list depends on no
// turn, so it holds for a session; each call reads its chat and turn from its scope. Every one of
// them takes `reality` beside its own arguments (plan §6.6), added here, in the one place they are
// built: which of the chat's realities the call reads and writes, the scene's where it names none.
// A tool that acts on the chat's own world (`ToolSpec.ownWorld`) takes none.

import type { HostTool } from "../shared/host-contracts";
import { WorkersBusy } from "../app/workers/pool";
import { ReadRefused } from "../app/workers/reads";
import { JoinedTurnError } from "../store/types";
import { readPart } from "../store/words";
import { beforeWorldApply, WORLD_APPLY } from "./apply";
import { ROLL, WORLD_QUERY, WORLD_SEARCH } from "./fixed";
import { ANSWERS_PART, type AreaWords, type Call, type EngineDeps, hostTool, IFACE_DEFAULTS, type IfaceSettings, TEXT, type ToolSpec, type Words } from "./kit";
import { MAP_TOOLS } from "./maptools";
import { PROMISES } from "./ops-promise";
import { Reading, saysUnreadable, ScopeError } from "./reading";
import { reachable, realityNamed, realityText } from "./reality";
import { SEARCHABLE_TOOLS } from "./searchable";
import { Lines, textOf, toolText } from "./texts";
import { TRIAL } from "./trials";

export { ANSWERS_PART };

/** The prompt part that words the world's tree wherever it is shown: the world state, and `world_query`. */
export const TREE_PART = "world-state";

/** The six tools an agent's definition lists to hold them fixed: the state family. */
export const FIXED_TOOLS: readonly ToolSpec[] = [WORLD_QUERY, WORLD_SEARCH, WORLD_APPLY, ROLL, TRIAL, PROMISES];

/** Every tool the engine registers, fixed first. */
export const ENGINE_TOOLS: readonly ToolSpec[] = [...FIXED_TOOLS, ...SEARCHABLE_TOOLS, ...MAP_TOOLS];

/** Only pure reads whose whole input fits the world-query snapshot may cross this boundary. */
export function workerRead(name: string): ToolSpec | undefined {
  if (!["orgs_list", "orgs_who_may", "orgs_read", "money_journal", "money_balances"].includes(name)) return undefined;
  return SEARCHABLE_TOOLS.find(spec => spec.name === name && spec.tier === "read" && spec.replay === "safe");
}

/** The prompt part whose words are the `reality` argument's, in every engine tool's schema. */
export const REALITY_PART = "reality-argument";

/** The argument every engine tool takes beside its own. */
export const REALITY_ARG = "reality";

/** The words of the `reality` argument in force for the chat; none when the part is switched off, and the argument is then given with none. */
export async function realityWords(deps: Pick<EngineDeps, "files">): Promise<string | undefined> {
  const text = await deps.files.read("prompts", REALITY_PART);
  if (text === undefined) return undefined;
  const said = readPart(text, `.prompts/${REALITY_PART}.md`).body.render().trim();
  return said === "" ? undefined : said;
}

/** A restricted grant belongs only to the host implementation which explicitly accepts it. */
function worldWriter(spec: ToolSpec): ToolSpec {
  if (spec.right !== "records.world") return spec;
  const allowed = async (call: Call) => {
    if (call.right !== "yes" && !(call.right === "merge" && spec.rightStates?.includes("merge"))) return false;
    const at = await call.deps.reads?.scope?.();
    const { scope } = call;
    return call.deps.store.id === scope.user && (!at || (at.user === scope.user && at.chat === scope.chat && at.session === scope.session && at.turn === scope.turn));
  };
  return {
    ...spec,
    ...(spec.lanes && {
      async lanes(args, call) {
        if (!(await allowed(call)) || (args.reality && await beforeWorldApply(args, call))) return [];
        return spec.lanes!(args, call);
      },
    }),
    async run(args, call) {
      if (!(await allowed(call))) return call.reply().line("not_applicable", { n: 1, op: call.tool, code: "not_held" }).line("nothing_recorded", {}).fail();
      if (spec.name === "world_apply" && args.reality) {
        const denied = await beforeWorldApply(args, call);
        if (denied) return denied;
      }
      return spec.run(args, call);
    },
  };
}

/**
 * A tool that takes `reality`: named, the reality is found among those the caller may reach (`reachable`), by id or name, and the tool
 * runs with it as the call's (`Call.reality`); one not there is answered with those there are, as a name that is not there is, and
 * nothing is read or written. Left out, the tool runs as it always did, in the scene's reality.
 */
export function withReality(spec: ToolSpec): ToolSpec {
  return {
    ...spec,
    properties: { ...spec.properties, [REALITY_ARG]: TEXT },
    ...(spec.lanes !== undefined
      ? {
          async lanes(args, call) {
            const { [REALITY_ARG]: said, ...rest } = args;
            if (said === undefined || said === null || said === "") return spec.lanes!(rest, call);
            if (typeof said !== "string") return [];
            const folded = await Reading.folded(call);
            if ("missing" in folded) return [];
            const open = reachable(folded.state, call);
            const found = realityNamed(open, said);
            if (Array.isArray(found)) return [];
            return spec.lanes!(rest, { ...call, reality: found.id });
          },
        }
      : {}),
    async run(args, call) {
      // Resolve reality and trial together on the worker, before any fold on this thread.
      if (spec === WORLD_QUERY || workerRead(spec.name)) {
        for (const field of [REALITY_ARG, "trial"]) {
          const value = args[field];
          if (value !== undefined && value !== null && typeof value !== "string") return call.reply().line("needs_field", { field }).fail();
        }
        if (typeof args.trial === "string" && args.trial.trim()) call = { ...call, trial: args.trial.trim() };
        if (call.deps.reads) return (await import("./world-query")).queryAway(call.deps.reads, args, call, undefined, spec === WORLD_QUERY ? undefined : spec.name);
      }
      const { [REALITY_ARG]: said, ...rest } = args;
      if (typeof said !== "string" || said === "") return spec.run(rest, call);
      const reply = call.reply();
      const folded = await Reading.folded(call);
      // A scope with no state to read is told by the tool itself, as for a call that names no reality.
      if ("missing" in folded) return spec.run(rest, call);
      const open = reachable(folded.state, call);
      const found = realityNamed(open, said);
      if (!Array.isArray(found)) return spec.run(rest, { ...call, reality: found.id });
      if (found.length > 1) return reply.line("several", { field: REALITY_ARG, name: said, several: textOf(found.map(realityText)) }).fail();
      return saysUnreadable(reply, { missing: "reality", id: said, exist: open.map(realityText) });
    },
  };
}

/** Wraps an engine read tool that does not declare `trial` in its own properties so callers may still pass `trial: "<name>"` to read an open trial. */
function withTrialRead(spec: ToolSpec): ToolSpec {
  if (spec.tier !== "read" || Object.hasOwn(spec.properties, "trial")) return spec;
  return {
    ...spec,
    properties: { ...spec.properties, trial: TEXT },
    async run(args, call) {
      const { trial: rawTrial, ...rest } = args;
      const trial = typeof rawTrial === "string" && rawTrial.trim() !== "" ? rawTrial.trim() : undefined;
      return spec.run(rest, trial !== undefined ? { ...call, trial } : call);
    },
  };
}

/** The answers' lines in force for the chat; none when the part is switched off, so every answer is given with no words. */
export async function answerLines(deps: Pick<EngineDeps, "files">): Promise<Lines> {
  const text = await deps.files.read("prompts", ANSWERS_PART);
  return text === undefined ? Lines.none() : Lines.parse(text, `.prompts/${ANSWERS_PART}.md`);
}

/** The words of every answer in force for the chat: the answers' lines, and the tree's part (switched off, the tree is shown with no words). */
export async function answerWords(deps: Pick<EngineDeps, "files">): Promise<Words> {
  const tree = await deps.files.read("prompts", TREE_PART);
  return { lines: await answerLines(deps), tree: readPart(tree ?? "", `.prompts/${TREE_PART}.md`) };
}

/**
 * The engine's tools for a chat, as RPH holds them: each with its description and arguments' texts
 * from its file in `.tools/`, and `reality` worded by `.prompts/reality-argument.md`; its answers
 * worded from `.prompts/engine-answers.md`, and the tree it shows worded by
 * `.prompts/world-state.md`. A tool whose file is not in force for the chat (switched off) is not
 * offered. Each call works on the chat and the turn its scope names, in the reality it names, and
 * records through the write queue.
 */
export async function engineTools(deps: EngineDeps): Promise<HostTool[]> {
  const words = await answerWords(deps);
  const reality = await realityWords(deps);
  const settings: IfaceSettings = { ...IFACE_DEFAULTS, ...(deps.settings ?? {}) };
  const area: AreaWords<Call> = {
    part: ANSWERS_PART,
    lines: words.lines,
    ...(deps.lastUse !== undefined ? { lastUse: deps.lastUse } : {}),
    ...(deps.receipts !== undefined ? { receipts: deps.receipts } : {}),
    failed: (fault) => deps.env.failed?.(fault),
    call: (base) => ({ ...base, deps, settings, tree: words.tree }),
    // A scope found unreadable while the call ran (a turn joined to another in between) is told as the fact.
    told: (error, call) => {
      const busy = error instanceof WorkersBusy ? error : error instanceof ReadRefused && error.busy;
      if (busy) {
        const refusal = { reason: "overload", retryable: true, task: busy.task, queueMs: busy.queueMs, workerMs: busy.workerMs };
        return call.reply().line("query_refused", refusal).data(refusal).refusedWith(refusal).fail();
      }
      if (error instanceof ReadRefused) {
        const refusal = { reason: error.reason, retryable: error.reason !== "oversized" };
        return call.reply().line("query_refused", refusal).data(refusal).refusedWith(refusal).fail();
      }
      if (error instanceof ScopeError) return saysUnreadable(call.reply(), error.why);
      if (error instanceof JoinedTurnError) return saysUnreadable(call.reply(), { missing: "joined", id: error.turn, into: error.joined });
      return undefined;
    },
  };
  const out: HostTool[] = [];
  for (const spec of ENGINE_TOOLS) {
    const file = await deps.files.read("tools", spec.name);
    if (file === undefined) continue;
    const text = toolText(file, `.tools/${spec.name}.md`);
    if (spec.ownWorld === true) {
      out.push(hostTool(worldWriter(spec), text, area));
      continue;
    }
    const worded = reality === undefined || Object.hasOwn(text.arguments, REALITY_ARG) ? text : { ...text, arguments: { ...text.arguments, [REALITY_ARG]: reality } };
    out.push(hostTool(worldWriter(withReality(withTrialRead(spec))), worded, area));
  }
  return out;
}
