// Build's model jobs run as RPH jobs (plan §13.5, §14; PlanChatUI-B5; C-23): a job he starts from Build is kept in the job home and runs
// as a job of RPH's under a scope naming only him, no chat and no turn, so its agent reads no turn's state. Its agent runs as the kind's
// definition (`guidance/.agents/build-*.md`: the model, the tools) with its brief (`guidance/.prompts/build-jobs.md`, the kind's line),
// both his to edit at the global level; it is given its input by name (`build:job:` and the Build job's id, through the areas' `views` hook) and proposes
// through `world_propose`, beside the world family's reads, which are Build's tools for a job of no chat (the `jobTools` hook). Each call
// of `world_propose` is checked by the kind and kept with the job at once, and the job ends with what its agent proposed when RPH's job
// ends, done or at one of its limits. A piece the agent starts with `task` runs in the same RPH job (its `AgentRef.job`) and proposes
// through the same tool: the job keeps who made each proposal, and tells a call that stood over another agent's whose it was (`propose_replaced`).
// A cancel in Build cancels RPH's job. Nothing here writes to a world: he reviews and applies.
// What a job's kind checks lives in Build's runner while it runs, with its proposals so far saved on `build_job`. Each kind says
// whether it goes on across a restart (`resumeOnRestart`): kinds that read local drafts (`refine`, `index_text`, `describe_map`) reattach
// to their RPH job and finish when it tells them; kinds tied to Lumiverse World Info books (`import_lore`, `propose_routines`) ask RPH
// to mark them interrupted (`afterRestart: "interrupted"`).

import type { AgentRef, HostTool, JobRefusal, JobsApi, JobState, JobView, ToolCtx, ToolResult, UserSessionScope } from "../../shared/host-contracts";
import type { FilesPort, Log, RunScope } from "rp-harness/contracts";
import type { ViewHook } from "../../app";
import { type LinesPart, loadGuidance, type PromptPart } from "../../app/guidance";
import { WORLD_TOOLS } from "../../iface/families/world";
import { type Call, described, type EngineDeps, faultAnswer, IFACE_DEFAULTS, Reply } from "../../iface/kit";
import { Lines, toolText } from "../../iface/texts";
import type { UserId } from "../../shared/ids";
import type { JobResult } from "../../shared/jobs";
import type { JsonObject, JsonValue } from "../../shared/json";
import { readPart } from "../../store/words";
import type { WorldService } from "../../worlds/service";
import type { BuildBooks } from "../lore/books";
import type { JobRun, JobRunner } from "./home";
import { type KindRun, MODEL_KINDS, type ModelKind } from "./kinds";
import type { JobLimits } from "./limits";

/** What a model job's agent is given its input by: this, then `:` and the Build job's id (`build:job:<job>`). */
export const BUILD_GIVEN = "build:job";
/** The prompt part of Build's jobs: each kind's brief, `world_propose`'s answers and the words of RPH's refusals (`format: lines`). */
export const BUILD_JOBS_PART = "build-jobs";
/** Build's own tool for a job of no chat. */
export const WORLD_PROPOSE = "world_propose";

/** The world family's reads a model job's agent may hold: the four that read a world named by id and no chat. */
const READS = ["world_read", "world_shape", "world_status", "world_history"];
/** Every tool `tools` can give a run of no chat, from the same names it gives them from. */
export const BUILD_JOB_TOOLS: readonly string[] = [...READS, WORLD_PROPOSE];
const ENDED: readonly JobState[] = ["done", "failed", "cancelled", "off-path", "interrupted"];

export interface ModelJobsDeps {
  rph: { jobs: JobsApi; files: FilesPort; onJob: (listener: (job: JobView) => void) => () => void };
  worlds: WorldService;
  books: BuildBooks;
  log: Log;
  /** The jobs' limits as they stand. */
  limits(): Promise<JobLimits>;
  /** Whether the Assistant's families reach a run (a thread, or a job he started himself): such a run of no chat reads the stored world its call names. */
  reaches(scope: RunScope): Promise<boolean>;
}

/** A model job that runs now, by its RPH job's id, and by its own while RPH's start of it is under way. */
interface Live {
  job: JobRun;
  run: KindRun;
  calls: number;
}

/** The guidance in force at his own levels (shipped, global), as a job of no chat reads it: a part, and a file's text. */
function userGuidance(files: FilesPort, user: UserId) {
  const guidance = loadGuidance(files, { user });
  return {
    part: (name: string): Promise<PromptPart | undefined> => guidance.part(name),
    async text(kind: "tools" | "prompts", name: string): Promise<string | undefined> {
      const part = kind === "tools" ? await guidance.tool(name) : await guidance.part(name);
      if (part === undefined) return undefined;
      const read = await files.read({ user }, part.source.path);
      return read.status === "read" ? read.text : undefined;
    },
  };
}

function linesOf(part: PromptPart | undefined): LinesPart | undefined {
  return part?.format === "lines" ? part : undefined;
}

/** RPH's refusal to start a job, in the words of the part's `job_refused_<why>` line, else its `job_refused`; the facts as data where neither is there. */
function refusedWords(lines: LinesPart | undefined, refusal: JobRefusal): string {
  const { refused, ...facts } = refusal;
  const fields: Record<string, string | number> = { refused, ...Object.fromEntries(Object.entries(facts).filter((entry): entry is [string, string | number] => typeof entry[1] === "string" || typeof entry[1] === "number")) };
  return lines?.line(`job_refused_${refused.replaceAll("-", "_")}`, fields) ?? lines?.line("job_refused", fields) ?? JSON.stringify(refusal);
}

function objectOf(args: JsonValue): JsonObject {
  return typeof args === "object" && args !== null && !Array.isArray(args) ? args : {};
}

export class ModelJobs {
  readonly #live = new Map<string, Live>();
  /** Each job that runs now, by its Build job's id, from before RPH is asked: RPH's start reads what its agent is given by name as it makes the agent, before it has answered with its own id. */
  readonly #building = new Map<string, Live>();
  /** Starts in flight, by user: a call of the job's agent may come before RPH's start has answered. */
  readonly #starting = new Map<string, Set<Promise<unknown>>>();

  constructor(private readonly deps: ModelJobsDeps) {}

  /** The job home's runners of the five kinds. */
  runners(): Record<ModelKind, JobRunner> {
    const out = {} as Record<ModelKind, JobRunner>;
    for (const kind of Object.keys(MODEL_KINDS) as ModelKind[]) {
      out[kind] = { resumeOnRestart: MODEL_KINDS[kind].resumeOnRestart, bound: (input, limits) => MODEL_KINDS[kind].bound(input, limits), run: (job) => this.run(kind, job) };
    }
    return out;
  }

  /** What a model job's agent is given by name (`build:job:<job>`): its input, as data. Null for any other name, or a job that does not run now. */
  readonly views: ViewHook = async (scope, _agent, ref) => {
    if (!ref.startsWith(`${BUILD_GIVEN}:`)) return null;
    const jobId = ref.slice(BUILD_GIVEN.length + 1);
    if (!this.#building.has(jobId)) await Promise.all(this.#starting.get(scope.user) ?? []);
    const live = this.#building.get(jobId);
    return live === undefined || live.job.user !== scope.user ? null : JSON.stringify(live.run.given);
  };

  /** Build's tools for a job of no chat: the world family's reads and `world_propose`, each worded by its file in force at his levels. */
  readonly tools = async (scope: UserSessionScope): Promise<HostTool[]> => {
    const guidance = userGuidance(this.deps.rph.files, scope.user);
    const answers = await guidance.text("prompts", "engine-answers");
    const lines = answers === undefined ? Lines.none() : Lines.parse(answers, ".prompts/engine-answers.md");
    const out: HostTool[] = [];
    for (const spec of WORLD_TOOLS.filter((t) => READS.includes(t.name))) {
      const file = await guidance.text("tools", spec.name);
      if (file === undefined) continue;
      const text = toolText(file, `.tools/${spec.name}.md`);
      out.push({
        name: spec.name,
        family: spec.family,
        tier: spec.tier,
        reading: true,
        description: text.description,
        parameters: described(spec.properties, spec.required, text),
        dataSchema: spec.dataSchema ?? { type: "object" },
        ...(spec.replay !== undefined ? { replay: spec.replay } : {}),
        run: async (args: JsonValue, ctx: ToolCtx): Promise<ToolResult> => {
          const live = await this.liveOf(ctx.scope.user, ctx.agent);
          // A Build job reads the world it was started on; a run the Assistant's families reach (a thread, a job of his) reads the stored world its call names. Any other run of no chat has none.
          if (live === null && !(await this.deps.reaches(ctx.scope))) return new Reply(lines).line("no_chat_run", { tool: spec.name }).fail().result();
          // The world is the job's, or the talk's call names it: the reads name it, so none of them looks for a chat's.
          const call: Call = {
            scope: { user: ctx.scope.user, chat: "", session: ctx.scope.session },
            agent: ctx.agent,
            callId: ctx.callId,
            signal: ctx.signal,
            tool: spec.name,
            lines,
            reply: () => new Reply(lines),
            deps: { worlds: this.deps.worlds } as unknown as EngineDeps,
            settings: { ...IFACE_DEFAULTS },
            tree: readPart("", ".prompts/world-state.md"),
          };
          try {
            return (await spec.run({ ...objectOf(args), ...(live === null ? {} : { world: live.job.world }) }, call)).result();
          } catch (error) {
            if (ctx.signal.aborted) throw error;
            return faultAnswer(lines, spec.name, error, undefined, "");
          }
        },
      });
    }
    const propose = await guidance.text("tools", WORLD_PROPOSE);
    if (propose !== undefined) {
      const text = toolText(propose, `.tools/${WORLD_PROPOSE}.md`);
      const object = { type: "object" };
      const list = { type: "array", items: object };
      out.push({
        name: WORLD_PROPOSE,
        family: "world",
        tier: "read",
        description: text.description,
        parameters: described({ proposals: list, entries: list, map: object, routines: list, schedules: list }, [], text),
        dataSchema: { type: "object" },
        run: (args: JsonValue, ctx: ToolCtx) => this.propose(args, ctx.scope.user, ctx.agent),
      });
    }
    return out;
  };

  /** The live job an agent runs in, once RPH's start of it has answered; null for an agent of no Build job. */
  private async liveOf(user: string, agent: AgentRef): Promise<Live | null> {
    if (agent.job === undefined) return null;
    if (!this.#live.has(agent.job)) await Promise.all(this.#starting.get(user) ?? []);
    const live = this.#live.get(agent.job);
    return live !== undefined && live.job.user === user ? live : null;
  }

  /** One call of `world_propose`: checked by the job's kind, kept with the job at once with who made it (the job's agent, or a piece it started), and answered as data with the line that says it. */
  private async propose(args: JsonValue, user: string, agent: AgentRef): Promise<ToolResult> {
    const live = await this.liveOf(user, agent);
    const lines = linesOf(await userGuidance(this.deps.rph.files, user).part(BUILD_JOBS_PART));
    if (live === null) return { content: [{ type: "text", text: lines?.line("propose_no_job") ?? JSON.stringify({ proposed: false }) }], error: true };
    const { answer, unusable } = await live.run.propose(objectOf(args), (line, fields) => lines?.line(line, fields), agent.id);
    live.calls += 1;
    const proposals = live.run.proposals((line, fields) => lines?.line(line, fields));
    live.job.report(1 - 1 / (live.calls + 1), { proposals });
    const said = lines?.line(unusable ? "propose_unusable" : "propose_kept", { standing: proposals.length });
    return { content: [...(said === undefined ? [] : [{ type: "text" as const, text: said }]), { type: "text", text: JSON.stringify(answer) }], ...(unusable ? { error: true as const } : { data: answer as JsonValue }) };
  }

  /** Waits directly on the harness's job events and record without polling, resolving early if `signal` aborts. */
  private waitHarnessJob(user: string, id: string, signal: AbortSignal, initial?: JobView): Promise<{ job?: JobView; stopped: boolean }> {
    if (initial !== undefined && ENDED.includes(initial.state)) return Promise.resolve({ job: initial, stopped: false });
    if (signal.aborted) return Promise.resolve({ stopped: true });
    return new Promise((resolve, reject) => {
      let settled = false;
      let unsubscribe: () => void = () => undefined;
      const finish = (outcome: { job?: JobView; stopped: boolean }): void => {
        if (settled) return;
        settled = true;
        unsubscribe();
        signal.removeEventListener("abort", onAbort);
        resolve(outcome);
      };
      const onAbort = (): void => finish({ stopped: true });
      unsubscribe = this.deps.rph.onJob((view) => {
        if (view.id === id && ENDED.includes(view.state)) finish({ job: view, stopped: false });
      });
      signal.addEventListener("abort", onAbort, { once: true });
      // Read RPH's current record after subscribing so no transition between start/reattach and listening is missed.
      void this.deps.rph.jobs.get(user, id).then(
        (current) => {
          if (current === undefined || ENDED.includes(current.state)) finish({ job: current, stopped: false });
        },
        (error) => {
          if (settled) return;
          settled = true;
          unsubscribe();
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  }

  private async run(kind: ModelKind, job: JobRun): Promise<{ result: JobResult; message?: string }> {
    const { rph, worlds, books, log } = this.deps;
    const def = MODEL_KINDS[kind];
    const limits = await this.deps.limits();
    const run = await def.start({ user: job.user, world: job.world, input: job.input, limits, worlds, books, partial: job.partial ?? null });
    const lines = linesOf(await userGuidance(rph.files, job.user).part(BUILD_JOBS_PART));
    const priorProposals = job.partial !== undefined && job.partial !== null && "proposals" in job.partial ? job.partial.proposals.length : 0;
    const live: Live = { job, run, calls: priorProposals };
    this.#building.set(job.id, live);
    try {
      let id: string;
      let initial: JobView | undefined;
      if (typeof job.harnessJob === "string") {
        id = job.harnessJob;
        this.#live.set(id, live);
      } else {
        const draft = await worlds.worlds.working(job.world, job.user);
        const brief = lines?.line(`brief_${kind}`, { world: job.world, name: draft.name, ...run.fields }) ?? "";
        // Held as starting before RPH is asked: its agent may call a tool before the start has answered.
        const { promise: ready, resolve } = Promise.withResolvers<void>();
        const pending = this.#starting.get(job.user) ?? new Set<Promise<unknown>>();
        pending.add(ready);
        this.#starting.set(job.user, pending);
        let started: JobView | JobRefusal;
        try {
          started = await rph.jobs.start({ user: job.user }, { agent: def.agent, brief, attach: [`${BUILD_GIVEN}:${job.id}`], ...(def.resumeOnRestart ? {} : { afterRestart: "interrupted" }) });
          if (!("refused" in started)) {
            this.#live.set(started.id, live);
            await job.keepHarnessJob?.(started.id);
          }
        } catch (error) {
          const words = error instanceof Error ? error.message : String(error);
          throw new Error(lines?.line("job_not_started", { error: words }) ?? words);
        } finally {
          resolve();
          pending.delete(ready);
          if (pending.size === 0) this.#starting.delete(job.user);
        }
        if ("refused" in started) throw new Error(refusedWords(lines, started));
        id = started.id;
        initial = started;
      }
      try {
        const waited = await this.waitHarnessJob(job.user, id, job.signal, initial);
        if (waited.stopped) {
          if (job.signal.reason !== "stop") {
            await rph.jobs.cancel(job.user, id).catch((error: unknown) => log.warn("A Build job's RPH job could not be cancelled.", { job: id, error: error instanceof Error ? error.message : String(error) }));
          }
          return { result: { proposals: run.proposals((line, fields) => lines?.line(line, fields)) } };
        }
        const now = waited.job;
        if (now === undefined) throw new Error(lines?.line("job_gone") ?? "job_gone");
        const cut = now.limit !== undefined;
        const { result, notes } = run.end(cut, (line, fields) => lines?.line(line, fields));
        const proposed = "proposals" in result ? result.proposals.length : 0;
        // A job that ended otherwise than done, with nothing proposed, failed with RPH's last word of it.
        if (now.state !== "done" && !cut && proposed === 0) throw new Error(lines?.line(`job_${now.state.replace("-", "_")}`, { report: now.report ?? "" }) ?? now.report ?? now.state);
        const limit = now.limit === undefined ? undefined : lines?.line("job_limit", { limit: now.limit.limit, max: now.limit.max, value: now.limit.value });
        const message = [...(limit === undefined ? [] : [limit]), ...notes].join(" ");
        return { result, ...(message === "" ? {} : { message }) };
      } finally {
        this.#live.delete(id);
      }
    } finally {
      this.#building.delete(job.id);
    }
  }
}
