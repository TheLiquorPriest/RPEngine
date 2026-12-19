// The Assistant's `owner_jobs` family: the user's own jobs, as the Jobs page's routes list and steer them (`src/turn/job-routes.ts`,
// `src/turn/owner-jobs.ts`), and the bootstrap, as the chat's page and the Migration page start and answer it
// (`src/turn/bootstrap/`). The tools call the routes' own functions (`jobOps`, `ownerJobOps`, and the bootstrap's `BootstrapJobs`), so a
// job is started, answered, cancelled, started again and its changes undone exactly as the page does it, as the user's own act and
// tied to no turn. RPH's own `job_start` and `job_*` tools reach only the jobs an agent started; these are the user's.

import type { Effort, JsonObject, JsonValue } from "rp-harness/contracts";
import type { JobLimits } from "../../app/host-contracts";
import { TEXT, TEXTS, WHOLE, YES_NO, oneOf } from "../../iface/kit";
import type { BootstrapJobs } from "../../turn/bootstrap";
import { livePress, ownerScope } from "../../turn/auth-scope";
import { jobOps } from "../../turn/job-routes";
import { ownerJobOps } from "../../turn/owner-jobs";
import { globalConfig, jobsPage } from "../../turn/settings";
import { NO_SESSION } from "../../turn/turns";
import { type AssistantCall, type AssistantFamily, type AssistantSpec, receipt } from "../kit";
import { plain } from "../plain";
import { refusing } from "../refused";

declare module "../../app/hooks" {
  interface AssistantServices {
    /** The bootstrap's own start, question and answer (`BootstrapJobs`), which the bootstrap area gives. */
    bootstrap: BootstrapJobs;
  }
}

/** The limits a job may be given, each a whole number above 0. */
const LIMITS: JsonObject = { type: "object", properties: { calls: WHOLE, tokensIn: WHOLE, tokensOut: WHOLE, tokens: WHOLE, time: WHOLE, askAt: WHOLE } };

function text(value: JsonValue | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function whole(value: JsonValue | undefined): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

/** A list of names an argument gives; none where it gives none. */
function names(value: JsonValue | undefined): string[] | undefined {
  return Array.isArray(value) ? value.flatMap((n) => (typeof n === "string" && n.trim() !== "" ? [n.trim()] : [])) : undefined;
}

/** The limits an argument names: each a whole number, as RPH takes them; a value that is no whole number is left for RPH to refuse by its own words. */
function limitsOf(value: JsonValue | undefined): JobLimits | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const out: Record<string, number> = {};
  for (const key of ["calls", "tokensIn", "tokensOut", "tokens", "time", "askAt"]) {
    const n = value[key];
    if (typeof n === "number") out[key] = n;
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

/** The page's functions over the user's jobs, as the turn lane makes the routes' own. */
function jobsOf(call: AssistantCall) {
  const { app } = call.deps;
  const deps = { turns: call.deps.turns(), shared: () => globalConfig(app.paths.files, app.log) };
  return { ops: jobOps(deps), recorded: ownerJobOps(deps.turns), shared: deps.shared };
}

/** Pin the control to the caller's own thread and the job observed for this operation. */
async function selected(call: AssistantCall, id: string) {
  const { user, session } = call.scope;
  const { ops } = jobsOf(call);
  const job = await ops.jobOf(user, id);
  const view = call.deps.turns().harness.live.running(user).find(r => r.what === "job" && r.run === id);
  const mandate = { ...ownerScope(call.scope).grant, part: session };
  const { path } = ownerScope(job.scope);
  const point = view ? livePress(view) : job.target && {
    chat: job.scope.chat ?? null, turn: job.scope.turn, run: job.target.run ?? undefined,
    generation: job.target.generation, attempt: job.target.generation, rev: job.target.rev, epoch: path.epoch,
  };
  return { job, pins: [mandate, point && { op: call.callId, ...point }] as const };
}

/** The chat a tool `at` a chat works on: the kit never runs one without a chat. */
function chatOf(call: AssistantCall): string {
  if (call.chat === null) throw new Error(`${call.tool} was run without a chat.`);
  return call.chat;
}

/** A control of one of the user's jobs: the page's own function, and the job as it stands after (a refusal is said in the page's words). */
function jobControl(name: string, properties: Record<string, JsonObject>, required: string[], example: JsonObject, line: string, control: (ops: ReturnType<typeof jobOps>, user: string, args: JsonObject, call: AssistantCall) => Promise<{ job: { id: string; state: string } }>): AssistantSpec {
  return {
    name,
    tier: "write",
    properties,
    required,
    example,
    async run(args, call) {
      return await refusing(call, async () => {
        const { ops } = jobsOf(call);
        if (text(args.job) === "") return call.reply().line("job_needed").fail();
        const { job } = await control(ops, call.scope.user, args, call);
        return receipt(call.reply().line(line, { job: job.id, state: job.state }).data({ job: plain(job) }), { changed: [`job:${job.id}`], changes: [] });
      });
    },
  };
}

export const family: AssistantFamily = {
  name: "owner_jobs",
  tools: [
    {
      name: "owner_jobs_list",
      tier: "read",
      replay: "safe",
      properties: { chat: TEXT, state: TEXT, limit: WHOLE, after: TEXT },
      required: [],
      example: { state: "running,asking", limit: 20 },
      async run(args, call) {
        return await refusing(call, async () => {
          const { ops, shared } = jobsOf(call);
          const sizes = jobsPage(shared());
          const chat = text(args.chat);
          const state = text(args.state);
          const after = text(args.after);
          const page = await ops.list(call.scope.user, { ...(chat === "" ? {} : { chat }), ...(state === "" ? {} : { state }), limit: Math.min(whole(args.limit) ?? sizes.default, sizes.most), ...(after === "" ? {} : { after }) });
          const reply = call.reply();
          if (page.items.length === 0) return reply.line("jobs_none");
          return reply.line("jobs_listed", { n: page.items.length, one: page.items.length === 1, more: page.next !== null }).data({ items: plain(page.items), next: page.next });
        });
      },
    },
    {
      name: "owner_job_read",
      tier: "read",
      replay: "safe",
      properties: { job: TEXT },
      required: ["job"],
      example: { job: "a-job-id" },
      async run(args, call) {
        return await refusing(call, async () => {
          const { ops, recorded } = jobsOf(call);
          const id = text(args.job);
          const job = await ops.jobOf(call.scope.user, id);
          const changes = await recorded.changes(call.scope.user, id);
          return call.reply().line("job_read", { job: job.id, agent: job.agent, state: job.state, n: changes.changes.length, one: changes.changes.length === 1 }).data({ job: plain(job), changes: plain(changes.changes), told: plain(changes.told) });
        });
      },
    },
    {
      name: "owner_job_start",
      tier: "write",
      properties: { agent: TEXT, brief: TEXT, attach: TEXTS, for: TEXT, leave: TEXTS, limits: LIMITS, chat: TEXT },
      required: ["agent", "brief"],
      example: { agent: "indexer", brief: "Index the lore of this chat.", limits: { tokens: 200000 } },
      async run(args, call) {
        return await refusing(call, async () => {
          const { ops } = jobsOf(call);
          const user = call.scope.user;
          // Of the chat named, else this thread's chat; a thread of no chat starts a job of no chat.
          const chat = text(args.chat) === "" ? (call.scope.chat ?? null) : text(args.chat);
          const attach = names(args.attach);
          const leave = names(args.leave);
          const limits = limitsOf(args.limits);
          const purpose = text(args.for);
          const { job } = await ops.start(chat === null ? { user } : { user, chat, session: NO_SESSION }, { definition: text(args.agent), brief: typeof args.brief === "string" ? args.brief : "", ...(attach === undefined ? {} : { given: attach }), ...(purpose === "" ? {} : { for: purpose }), ...(leave === undefined ? {} : { leave }), ...(limits === undefined ? {} : { limits }) });
          const reply = call.reply().line("job_started", { job: job.id, agent: job.agent, chat: chat ?? "", ofChat: chat !== null }).data({ job: plain(job) });
          // A job is stopped with owner_job_cancel and what it changed is undone with owner_job_change_undo: the page has no store Undo of the start.
          return receipt(reply, { changed: [`job:${job.id}`], changes: [] });
        });
      },
    },
    {
      name: "owner_job_cancel",
      asks: true,
      tier: "write",
      properties: { job: TEXT },
      required: ["job"],
      example: { job: "a-job-id" },
      async run(args, call) {
        return await refusing(call, async () => {
          const { ops } = jobsOf(call);
          const { job: current, pins } = await selected(call, text(args.job));
          const { job } = ["queued", "held", "running", "asking"].includes(current.state)
            ? await ops.cancel(call.scope.user, current.id, ...pins) : { job: current };
          const reply = call.reply().line("job_cancelled", { job: job.id, state: job.state }).data({ job: plain(job) });
          return receipt(reply, { changed: [`job:${job.id}`], changes: [] });
        });
      },
    },
    {
      name: "owner_job_answer",
      tier: "write",
      properties: { job: TEXT, go: oneOf(["on", "end"]), askAt: WHOLE },
      required: ["job", "go"],
      example: { job: "a-job-id", go: "on", askAt: 400000 },
      async run(args, call) {
        return await refusing(call, async () => {
          const { ops } = jobsOf(call);
          const askAt = whole(args.askAt);
          const go = args.go === "end" ? "end" : "on";
          const { job: current, pins } = await selected(call, text(args.job));
          const target = current.asks?.target;
          const { job } = target ? await ops.answer(call.scope.user, current.id, go === "end" ? { go } : { go, askAt },
            ...pins, target.question, target.questionRev)
            : await ops.control({ refused: "state", id: current.id, state: current.state, applies: ["asking"] });
          const reply = call.reply().line(go === "end" ? "job_ended" : "job_goes_on", { job: job.id, state: job.state }).data({ job: plain(job) });
          return receipt(reply, { changed: [`job:${job.id}`], changes: [] });
        });
      },
    },
    {
      name: "owner_job_again",
      tier: "write",
      properties: { job: TEXT },
      required: ["job"],
      example: { job: "a-job-id" },
      async run(args, call) {
        return await refusing(call, async () => {
          const { ops } = jobsOf(call);
          const { job } = await ops.again(call.scope.user, text(args.job));
          const reply = call.reply().line("job_again", { was: text(args.job), job: job.id, agent: job.agent }).data({ job: plain(job) });
          return receipt(reply, { changed: [`job:${job.id}`], changes: [] });
        });
      },
    },
    {
      name: "owner_job_change_undo",
      tier: "write",
      properties: { job: TEXT, change: TEXT },
      required: ["job"],
      example: { job: "a-job-id", change: "42" },
      async run(args, call) {
        return await refusing(call, async () => {
          const { recorded } = jobsOf(call);
          const user = call.scope.user;
          const id = text(args.job);
          const change = text(args.change);
          const done = change === "" ? await recorded.undoAll(user, id) : await recorded.undoChange(user, id, change);
          const reply = call.reply().line(change === "" ? "job_changes_undone" : "job_change_undone", { job: id, change, n: done.recorded.length, one: done.recorded.length === 1, left: done.left.length }).data({ job: id, ...(change === "" ? {} : { change }), recorded: done.recorded, left: plain(done.left), leftWords: done.leftWords });
          // The changes that reverse it are the user's own, recorded at the chat's head citing what they undo; the page has no Undo of an Undo.
          return receipt(reply, { changed: [change === "" ? `job:${id}` : `job:${id}:change:${change}`], changes: [] });
        });
      },
    },
    {
      name: "bootstrap_start",
      tier: "write",
      at: "chat",
      properties: { relive: TEXT, tokenLimit: WHOLE },
      required: [],
      example: { relive: "the whole past", tokenLimit: 400000 },
      async run(args, call) {
        const bootstrap = call.deps.services.bootstrap;
        if (bootstrap === undefined) return call.reply().line("not_given").fail();
        const relive = text(args.relive);
        const started = await bootstrap.start(call.scope.user, chatOf(call), { relive: relive === "" ? null : relive, tokenLimit: whole(args.tokenLimit) ?? null });
        if ("refused" in started) return call.reply().line("refused", { why: started.refused.why }).data({ status: started.refused.status }).fail();
        const reply = call.reply().line("bootstrap_started", { job: started.started.id, relive, named: relive !== "" }).data({ job: plain(started.started) });
        return receipt(reply, { changed: [`job:${started.started.id}`], changes: [] });
      },
    },
    {
      name: "bootstrap_status",
      tier: "read",
      replay: "safe",
      at: "chat",
      properties: { jobs: YES_NO, limit: WHOLE, after: TEXT },
      required: [],
      example: {},
      async run(args, call) {
        const bootstrap = call.deps.services.bootstrap;
        if (bootstrap === undefined) return call.reply().line("not_given").fail();
        const chat = chatOf(call);
        const user = call.scope.user;
        const status = await bootstrap.chat(user, chat);
        const after = text(args.after);
        const kept = args.jobs === true ? await bootstrap.jobs(user, chat, whole(args.limit) ?? 50, after === "" ? undefined : after) : null;
        const waiting = status.questions.length;
        return call
          .reply()
          .line("bootstrap_status", { chat, skill: status.start.skill, underWay: status.underWay.length, oneUnder: status.underWay.length === 1, waiting, tokenLimit: status.start.tokenLimit })
          .data({ chat, status: plain(status), ...(kept === null ? {} : { jobs: plain(kept.items), next: kept.next }) });
      },
    },
    {
      name: "bootstrap_answer",
      tier: "write",
      at: "chat",
      properties: { job: TEXT, go: oneOf(["on", "end"]), more: WHOLE },
      required: ["job", "go"],
      example: { job: "a-job-id", go: "on", more: 400000 },
      async run(args, call) {
        const bootstrap = call.deps.services.bootstrap;
        if (bootstrap === undefined) return call.reply().line("not_given").fail();
        const go = args.go === "end" ? "end" : "on";
        const answered = await bootstrap.answer(call.scope.user, chatOf(call), text(args.job), go === "end" ? { go } : { go, more: whole(args.more) ?? null });
        if ("refused" in answered) return call.reply().line("refused", { why: answered.refused.why }).data({ status: answered.refused.status }).fail();
        const reply = call.reply().line(go === "end" ? "bootstrap_ended" : "bootstrap_goes_on", { job: answered.started.id, state: answered.started.state }).data({ job: plain(answered.started) });
        return receipt(reply, { changed: [`job:${answered.started.id}`], changes: [] });
      },
    },
    jobControl("owner_job_carry_on", { job: TEXT, limits: LIMITS }, ["job"], { job: "a-job-id", limits: { tokens: 200000 } }, "job_carried_on", (ops, user, args) => ops.carryOn(user, text(args.job), limitsOf(args.limits) ?? {})),
    jobControl(
      "owner_job_resume",
      { job: TEXT, connection: TEXT, model: TEXT, effort: oneOf(["off", "minimal", "low", "medium", "high", "xhigh", "max"]), from: WHOLE, more: LIMITS },
      ["job"],
      { job: "a-job-id" },
      "job_resumed",
      (ops, user, args) => {
        const more = limitsOf(args.more);
        const from = whole(args.from);
        const effort = text(args.effort);
        return ops.resume(user, text(args.job), {
          ...(text(args.connection) === "" ? {} : { connection: text(args.connection) }),
          ...(text(args.model) === "" ? {} : { model: text(args.model) }),
          ...(effort === "" ? {} : { effort: effort as Effort }),
          ...(from === undefined ? {} : { from }),
          ...(more === undefined ? {} : { more }),
        });
      },
    ),
    jobControl("owner_job_hold", { job: TEXT }, ["job"], { job: "a-job-id" }, "job_held", async (ops, user, args, call) => ops.hold(user, text(args.job), ...(await selected(call, text(args.job))).pins)),
    jobControl("owner_job_release", { job: TEXT }, ["job"], { job: "a-job-id" }, "job_released", async (ops, user, args, call) => ops.release(user, text(args.job), ...(await selected(call, text(args.job))).pins)),
    jobControl("owner_job_pause", { job: TEXT }, ["job"], { job: "a-job-id" }, "job_paused", async (ops, user, args, call) => ops.pause(user, text(args.job), ...(await selected(call, text(args.job))).pins)),
    jobControl("owner_job_word", { job: TEXT, text: TEXT }, ["job", "text"], { job: "a-job-id", text: "A word for the lead of the job." }, "job_word_said", async (ops, user, args, call) => ops.word(user, text(args.job), text(args.text), ...(await selected(call, text(args.job))).pins)),
    {
      name: "owner_jobs_switches",
      tier: "read",
      replay: "safe",
      properties: { chat: TEXT },
      required: [],
      example: {},
      async run(args, call) {
        return await refusing(call, async () => {
          const { ops } = jobsOf(call);
          const chat = text(args.chat);
          const switches = await ops.switches(call.scope.user, chat === "" ? undefined : chat);
          return call.reply().line("switches_read", { off: switches.off, held: switches.held }).data({ switches: plain(switches) });
        });
      },
    },
    {
      name: "owner_jobs_switch",
      tier: "write",
      properties: { off: YES_NO, held: YES_NO },
      required: [],
      example: { held: true },
      async run(args, call) {
        return await refusing(call, async () => {
          const { ops } = jobsOf(call);
          const off = typeof args.off === "boolean" ? args.off : undefined;
          const held = typeof args.held === "boolean" ? args.held : undefined;
          if (off === undefined && held === undefined) return call.reply().line("switch_needs_one").fail();
          const switches = await ops.setSwitches(call.scope.user, { off, held });
          return receipt(call.reply().line("switches_set", { off: switches.off, held: switches.held }).data({ switches: plain(switches) }), { changed: ["jobs:switches"], changes: [] });
        });
      },
    },
    {
      name: "cast_take_in",
      tier: "write",
      at: "chat",
      properties: { characters: TEXTS },
      required: ["characters"],
      example: { characters: ["a-character-name"] },
      async run(args, call) {
        return await refusing(call, async () => {
          const { ops } = jobsOf(call);
          const named = names(args.characters) ?? [];
          if (named.length === 0) return call.reply().line("take_in_needs_characters").fail();
          const done = await ops.takeIn(call.scope.user, chatOf(call), named);
          const reply = call.reply().line(done.jobs.length === 0 ? "take_in_none" : "take_in_started", { n: done.jobs.length, one: done.jobs.length === 1, refused: done.refused.length, anyRefused: done.refused.length > 0 }).data({ chat: chatOf(call), started: plain(done.jobs), refused: plain(done.refused) });
          return done.jobs.length === 0 ? reply : receipt(reply, { changed: done.jobs.map((j) => `job:${j.job.id}`), changes: [] });
        });
      },
    },
    {
      name: "cast_put_in_order",
      tier: "write",
      at: "chat",
      properties: { characters: TEXTS, all: YES_NO },
      required: [],
      example: { characters: ["a-character-name"] },
      async run(args, call) {
        return await refusing(call, async () => {
          const { ops } = jobsOf(call);
          const named = names(args.characters) ?? [];
          const all = args.all === true;
          if (named.length === 0 && !all) return call.reply().line("in_order_needs_characters").fail();
          const done = await ops.inOrder(call.scope.user, chatOf(call), named, all);
          // Asked for every character and none named, a list with nobody in it is nothing waiting for anyone.
          const noneWaiting = named.length === 0 && done.jobs.length === 0 && done.refused.length === 0;
          const reply = call.reply().line(done.jobs.length === 0 ? "in_order_none" : "in_order_started", { n: done.jobs.length, one: done.jobs.length === 1, refused: done.refused.length, anyRefused: done.refused.length > 0, noneWaiting }).data({ chat: chatOf(call), started: plain(done.jobs), refused: plain(done.refused) });
          return done.jobs.length === 0 ? reply : receipt(reply, { changed: done.jobs.map((j) => `job:${j.job.id}`), changes: [] });
        });
      },
    },
    {
      name: "cast_weigh",
      tier: "write",
      at: "chat",
      properties: { characters: TEXTS, all: YES_NO },
      required: [],
      example: { all: true },
      async run(args, call) {
        return await refusing(call, async () => {
          const { ops } = jobsOf(call);
          const chat = chatOf(call);
          const named = names(args.characters) ?? [];
          const all = args.all === true || named.length === 0;
          const done = await ops.weigh(call.scope.user, chat, named, all);
          const reply = call.reply().data({ chat, started: plain(done.jobs), refused: plain(done.refused) });
          return done.jobs.length === 0 ? reply : receipt(reply, { changed: done.jobs.map((j) => `job:${j.job.id}`), changes: [] });
        });
      },
    },
    {
      name: "cast_known",
      tier: "write",
      at: "chat",
      properties: { characters: TEXTS, all: YES_NO },
      required: [],
      example: { all: true },
      async run(args, call) {
        return await refusing(call, async () => {
          const { ops } = jobsOf(call);
          const chat = chatOf(call);
          const named = names(args.characters) ?? [];
          const all = args.all === true || named.length === 0;
          const done = await ops.known(call.scope.user, chat, named, all);
          const reply = call
            .reply()
            .line("job_started", { job: done.job.id, agent: done.job.agent, chat, ofChat: true })
            .data({ chat, job: plain(done.job), characters: done.characters, refused: plain(done.refused) });
          return receipt(reply, { changed: [`job:${done.job.id}`], changes: [] });
        });
      },
    },
    {
      name: "cast_prepare",
      tier: "write",
      at: "chat",
      properties: {},
      required: [],
      example: {},
      async run(_args, call) {
        return await refusing(call, async () => {
          const { ops } = jobsOf(call);
          const chat = chatOf(call);
          const done = await ops.prepare(call.scope.user, chat);
          if (!done.started || done.job === null) {
            return call
              .reply()
              .line("refused", { why: done.why ?? "Nothing was started." })
              .data({ chat, started: false, character: plain(done.character), why: done.why })
              .fail();
          }
          const reply = call
            .reply()
            .line("job_started", { job: done.job.id, agent: done.job.agent, chat, ofChat: true })
            .data({ chat, started: true, job: plain(done.job), character: plain(done.character) });
          return receipt(reply, { changed: [`job:${done.job.id}`], changes: [] });
        });
      },
    },
  ],
};
