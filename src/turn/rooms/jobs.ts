// PLAN §§1,3. The existing job record is the durable admission point.
// The catalog owns the worker, Pi owns the task and its submission receipt.
import type { App } from "../../app";
import type { JobView, JobStart, JobAnswer, JobResumeOptions } from "../../app/host-contracts";
import type { JobRefusal, RunScope } from "../../shared/api";
import { portTexts, readConfig } from "../../app/config-read";
import type { Setting } from "../../app/setting-list";
import { formatChordError } from "rp-harness";
import { isRecord } from "../../shared/json";
import type { Turns } from "../lane";
import { harnessTools } from "../rph/definitions-api";
import type { RphService } from "../rph/service";
import { companyId, registerCompany, openCompany, type Company, type Actor } from "./company";
import { checkTags, stretch } from "./turn-engine";
import { addUsage } from "../../shared/usage-sum";
import { type PiReply, callUsage, keepCall, checkpoints, configure, liveRun, signal } from "./session-state";
import { digest } from "../evidence/scope";

type Source = { user: string; chat?: string; session?: string; turn?: string };
const actorOf = (job: JobStart) => (job.plays ? "character:" + job.plays : job.agent) as Actor;
const meta = (job: JobView) => ({ id: job.id, actor: actorOf(job), title: job.brief, for: job.for });
const applies: JobView["state"][] = ["interrupted","cancelled","failed"];
type Resume = JobResumeOptions & { conversationId: number; parked: boolean };
const resumeKey = (id: string) => "jobs/resume/" + id;
type Observer = { ready: PromiseWithResolvers<void>; job: JobView; company?: Company; stop: AbortController; done?: Promise<void> };
const limits: Setting[] = ["atOnce","perDay"].map(name => ({ key: "jobs." + name, default: null,
  takes: { type: "whole", least: 1 }, perConnection: false, name, about: "Jobs", effect: "use" }));

const resumeJobs: Setting = { key: "durable.resumeJobs", default: true, takes: { type: "yesNo" },
  perConnection: false, name: "Resume jobs", about: "Jobs", effect: "use" };

export function nativeJobs(app: App, env: Turns["env"], host: RphService, mounted: () => Turns,
  changed: (job: JobView) => void, owns: (user: string) => boolean) {
  const records = env.store.jobs, observing = new Map<string, Observer>();
  const get = (user: string, id: string) => records.get({ user }, id);
  const closing = new AbortController();
  const report = (error: unknown) => app.log.error("Job recovery failed.", { error: formatChordError(error) });
  async function switches(user: string) {
    const settings = await env.store.get({ user }, "jobs/switches");
    return { off: isRecord(settings) && settings.off === true, held: isRecord(settings) && settings.held === true };
  }
  async function mayResume(scope: Source) {
    const read = readConfig(await portTexts(env.files, { ...scope, session: scope.session ?? "none" }), app.log, [resumeJobs]);
    return read.value(resumeJobs) !== false;
  }
  async function bounds(scope: Source) {
    const read = readConfig(await portTexts(env.files, { ...scope, session: scope.session ?? "none" }), app.log, limits);
    return limits.map(def => read.value(def) as number | null);
  }
  async function count(db: import("../../app").PgQueryable, user: string, max: number | null) {
    const window = 24 * 60 * 60 * 1000;
    const row = await db.get<{ n: number }>('SELECT count(*)::bigint AS n FROM job WHERE "user"=$1 AND started>=$2', [user, app.now() - window]);
    return { window, max, count: row?.n ?? 0 };
  }
  function revise(job: JobView, state: JobView["state"]) {
    job.state = state;
    job.target = { job: job.id, generation: job.target?.generation ?? job.id,
      rev: crypto.randomUUID(), run: state === "queued" || state === "held" ? null : job.id };
    delete job.asks;
    return job;
  }
  async function save(job: JobView) {
    const value = structuredClone(job);
    await records.set({ user: job.scope.user }, value);
    changed(value);
  }
  function watch(job: JobView, company: Company) {
    const update = () => {
      if (job.state !== "running" && job.state !== "asking" || job.asks?.target?.question.startsWith("budget:")) return;
      const snapshot = company.session.getSnapshot(), gate = snapshot.pendingApprovals[0] ?? snapshot.pendingQuestions[0];
      const questionRev = gate && digest(gate);
      if (questionRev === job.asks?.target?.questionRev) return;
      revise(job, gate ? "asking" : "running");
      if (gate) job.asks = { at: app.now(), tokens: snapshot.contextInventory.tokens ?? 0,
        target: { ...job.target!, run: job.id, question: gate.key, questionRev } };
      void save(job).catch(report);
    };
    const detach = company.session.subscribe(update);
    update();
    return detach;
  }
  async function play(observer: Observer, recover: boolean) {
    const { job, stop } = observer, { user } = job.scope, actor = actorOf(job);
    const signal = AbortSignal.any([stop.signal, closing.signal, app.builds.stopping]);
    // A process shutdown releases this observer. Pi retains its submission,
    // including any open signal, unless this start explicitly forbids recovery.
    const leaveRunning = () => signal.aborted && !stop.signal.aborted && !job.check && !job.afterRestart;
    let detached = false;
    let detach: (() => void) | undefined;
    let calls = Promise.resolve();
    const limits = job.limits;
    const counted = { ...job.usage };
    const started = app.now();
    const boundary = (message: PiReply, entry: number) => {
      if (!limits || !message.content.some(b => b.type === "toolCall") || signal.aborted) return;
      const {input,output,cacheRead,cacheWrite} = callUsage(message);
      addUsage(counted, { calls:1, input,output,cacheRead,cacheWrite });
      const tokens = counted.input + counted.output;
      const values = { calls: counted.calls, tokensIn: counted.input, tokensOut: counted.output, tokens,
        time: Math.floor((app.now() - started) / 1000) };
      for (const limit of ["calls", "tokensIn", "tokensOut", "tokens", "time"] as const) {
        const max = limits[limit];
        if (max && values[limit] >= max) {
          job.limit = { limit, per:"job", max, value:values[limit] };
          job.stoppedBy = {by:"engine", reason:"limit"};
          stop.abort();
          return;
        }
      }
      const at = limits.askAt;
      if (!at || tokens < at || job.state !== "running") return;
      const stretch = observer.company?.stretches.get(actor);
      if (!stretch) return;
      const question = "budget:" + entry;
      const paused = stretch.control("pause");
      calls = calls.then(async () => {
        if (!await paused || signal.aborted || job.state !== "running") return;
        revise(job,"asking");
        job.asks = { at, tokens, target: { ...job.target!, run:job.id, question, questionRev:digest([job.target,question,at,tokens]) } };
        await save(job);
      }).catch(report);
    };
    const onCall = (message: PiReply, entry: number) => {
      calls = calls.then(async () => {
        const wrote = await app.writes.run(db => keepCall(db,{...job.scope,run:job.id,job:job.id,actor},message,entry,app.now()),
          "recording a job call");
        if (wrote) {
          const {cost,cutShort,...tokens} = callUsage(message);
          addUsage(job.usage,{calls:1,...tokens,...(cost && {cost})});
        }
      }).catch(report);
      if (!recover) boundary(message, entry);
    };
    try {
      const company = observer.company = await openCompany(host, job.scope, meta(job));
      const defs = mounted().harness.definitions;
      const check = job.check && await checkTags(mounted(), user, job.check.connection);
      if (check?.refused) throw new Error(check.refused);
      const source = { ...job.scope, session: job.startedIn ?? "none" };
      const def = check ?? await defs.get(source, job.agent);
      if (!def || def.off) throw new Error("job_unavailable");
      if ("tools" in def && def.tools.length) {
        const known = new Set([...await env.tools.known(),...await harnessTools()]);
        const tools = def.tools.filter(t => !known.has(t));
        if (tools.length) app.log.warn("Tools an agent's definition lists are registered by nobody; it holds the rest.", { agent: job.agent, tools });
      }
      const { model, connection } = def.runsOn;
      const systemPrompt = check ? check.systemPrompt : (await defs.stack(source, job.agent)).map(p => p.text).join("\n\n");
      const seat = await company.seat(actor, { systemPrompt, ...(model && connection && { model: { provider: connection.id, modelId: model } }) });
      signal.throwIfAborted();
      const requestId = job.target?.generation ?? job.id;
      // Only the admitted generation may change the actor binding. Keep the
      // selection with the queued job so it also survives a delayed start.
      if (requestId !== job.id) {
        const key = resumeKey(job.id);
        const plan = await env.store.get(job.scope,key) as (Resume & { generation:string }) | undefined;
        if (plan?.generation === requestId) {
          let { conversationId } = seat;
          if (conversationId === plan.conversationId) {
            if (plan.parked) await company.session.abort({ conversationId });
            if (plan.from !== undefined) {
              const fork = await company.fork(actor,{ conversationId,entryId:plan.from });
              conversationId = fork.conversationId;
            }
          }
          await configure(company.session,conversationId,plan);
          await env.store.delete(job.scope,key);
        }
      }
      signal.throwIfAborted();
      detach = watch(job, company);
      if (check) job.report = JSON.stringify(await check.play(company,job.id,signal,onCall));
      else job.report = (await stretch(company, { actor, requestId, text: requestId === job.id ? job.brief : undefined, signal, recover, onCall, leaveRunning, admitted: async () => observer.ready.resolve() })).text;
      signal.throwIfAborted();
      revise(job, "done");
    } catch (error) {
      detached = leaveRunning();
      if (!detached) {
        revise(job, stop.signal.aborted ? "cancelled" : signal.aborted ? "interrupted" : "failed");
        job.report = error instanceof Error ? error.message : String(error);
      }
    } finally {
      observer.ready.resolve();
      detach?.();
      await calls;
      if (!detached) job.ended = app.now();
      try { await save(job); }
      finally {
        observing.delete(job.id);
        await observer.company?.close();
        void dispatch(user).catch(report);
      }
    }
  }
  async function admit(job: JobView, recover = false) {
    const { user, chat } = job.scope;
    if (closing.signal.aborted || app.builds.stopping.aborted || observing.has(job.id)) return;
    if (recover && job.afterRestart === "interrupted") {
      job.ended = app.now();
      await save(revise(job, "interrupted"));
      return;
    }
    if (!recover) {
      const [[max], group] = await Promise.all([bounds(job.scope), env.jobBound(job.scope, job)]);
      const expected = job.target?.rev;
      revise(job,"running");
      const claimed = await app.writes.run(async db => {
        if (closing.signal.aborted || app.builds.stopping.aborted) return false;
        const occupied = async (filter = "", args: (string | number)[] = []) => {
          const row = await db.get<{ n: number }>(`SELECT count(*)::bigint AS n FROM job WHERE "user"=$1 AND (state IN ('running','asking') OR (state='held' AND public.rpe_try_jsonb(value)#>>'{target,run}' IS NOT NULL))${filter}`, [user, ...args]);
          return row?.n ?? 0;
        };
        if (max && (await occupied()) >= max || group && (await occupied(" AND chat=$2 AND public.rpe_json_text(value,'for')=$3", [chat!, group.group])) >= group.atOnce) return false;
        return !!(await db.run(`UPDATE job SET state='running', value=$1 WHERE "user"=$2 AND id=$3 AND state='queued'
          AND public.rpe_try_jsonb(value)#>>'{target,rev}' IS NOT DISTINCT FROM $4 AND NOT EXISTS
          (SELECT 1 FROM kv WHERE "user"=$2 AND key='jobs/switches' AND (coalesce((public.rpe_try_jsonb(value)->>'held')::boolean, false) OR coalesce((public.rpe_try_jsonb(value)->>'off')::boolean, false)))`,
          [JSON.stringify(job), user, job.id, expected ?? null])).changes;
      }, "claiming a catalog job", undefined, `jobs:${user}`);
      if (!claimed) return;
      changed({ ...job });
    }
    const observer: Observer = { ready: Promise.withResolvers<void>(), job, stop: new AbortController() };
    observing.set(job.id, observer);
    observer.done = play(observer, recover);
    void observer.done.catch(report);
  }
  async function dispatch(user: string, recover = false) {
    if (!owns(user) || closing.signal.aborted || app.builds.stopping.aborted) return;
    const states: JobView["state"][] = recover ? ["running","asking"] : ["queued"];
    let cursor: string | undefined;
    do {
      const page = await records.list({ user }, { states, cursor, limit: app.config.live.boardReadRows });
      await Promise.all(page.jobs.reverse().map(job => admit(job, recover)));
      cursor = page.next;
    } while (cursor);
    if (recover) await dispatch(user);
  }
  async function start(scope: Source, spec: JobStart, own?: () => void, previous?: JobView,
    check?: Extract<Awaited<ReturnType<typeof checkTags>>,{name:string}>, resume?: Resume): Promise<JobView | JobRefusal> {
    const { user, chat } = scope, settings = await switches(user);
    if (!owns(user) || settings.off || settings.held) return { refused: "off" };
    if (chat) await mounted().place(user, chat);
    const def = check ?? await mounted().harness.definitions.get({ ...scope, session: scope.session ?? "none" }, spec.agent);
    if (!def || def.off) return { refused: "agent", agent: spec.agent };
    for (const limit of ["calls","tokensIn","tokensOut","tokens","time","askAt"] as const) {
      const value = spec.limits?.[limit];
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 1)) return { refused:"limit",limit,value };
    }
    const id = previous?.id ?? crypto.randomUUID(), session = companyId(scope,id);
    const job: JobView = { ...spec, ...(check?.runsOn.connection && { check:{ connection:check.runsOn.connection.id } }),
      id, state:"queued", startedBy:"user", startedIn:scope.session, started:app.now(),
      usage:{ calls:0,input:0,cacheRead:0,cacheWrite:0,output:0 }, scope:chat ? { user,chat,turn:scope.turn,session } : { user,session } };
    if (previous) Object.assign(job,previous,{ ended:undefined, report:undefined, stoppedBy:undefined, limit:undefined });
    if (!await mayResume(scope)) job.afterRestart = "interrupted";
    revise(job,"queued");
    if (previous) job.target!.generation = crypto.randomUUID();
    const [,max] = await bounds(scope);
    const refused = await app.writes.run(async db => {
      if (!owns(user) || closing.signal.aborted || app.builds.stopping.aborted) return { refused:"off" as const };
      if (!previous && max) {
        const today = await count(db, user, max);
        if (today.count >= max) return { refused:"day-count" as const, max, value:today.count };
      }
      if (previous) {
        if (!(await db.run(`UPDATE job SET state='queued', value=$1 WHERE "user"=$2 AND id=$3 AND state=$4 AND public.rpe_try_jsonb(value)#>>'{target,rev}' IS NOT DISTINCT FROM $5`,
          [JSON.stringify(job), user, id, previous.state, previous.target?.rev ?? null])).changes)
          return { refused:"state" as const, id, state:previous.state, applies };
        if (resume) await db.run('INSERT INTO kv("user", key, value) VALUES ($1, $2, $3) ON CONFLICT ("user", key) DO UPDATE SET value = EXCLUDED.value',
          [user, resumeKey(id), JSON.stringify({...resume, generation:job.target!.generation})]);
      } else await db.run('INSERT INTO job("user", id, started, chat, turn, state, value) VALUES ($1, $2, $3, $4, $5, \'queued\', $6)',
        [user, id, job.started, chat ?? "", job.scope.turn ?? null, JSON.stringify(job)]);
    }, "admitting a job within the daily allowance", undefined, `jobs:${user}`);
    if (refused) return refused;
    own?.();
    try { await registerCompany(host,scope,meta(job)); }
    catch (error) {
      job.ended = app.now();
      job.report = error instanceof Error ? error.message : String(error);
      await save(revise(job,"failed"));
      throw error;
    }
    changed(job);
    await admit({ ...job });
    const current = await get(user,id);
    if (!current) return { refused:"no-job",id };
    return current;
  }
  async function resume(user: string, id: string, options: JobResumeOptions = {}): Promise<JobView|JobRefusal> {
    const job = await get(user,id);
    if (!job) return { refused:"no-job",id };
    if (!applies.includes(job.state) || observing.has(id)) return { refused:"state",id,state:job.state,applies };
    const settings = await switches(user);
    if (!owns(user) || settings.held || settings.off) return { refused:"off" };
    const point = await mounted().harness.visit(job.scope,c => checkpoints(c,actorOf(job),app.config.live.boardReadRows));
    if (!point || !point.points.length) return { refused:"state",id,state:job.state,applies };
    if (options.from !== undefined && !point.points.some(p => p.call === options.from))
      return { refused:"point",id,call:options.from };
    return start(job.scope,job,undefined,{ ...job,limits:{ ...job.limits,...options.more } },undefined,
      { ...options,conversationId:point.conversationId,parked:point.parked });
  }
  async function hold(user: string, id: string, action: "pause"|"resume"): Promise<JobView|JobRefusal> {
    const job = await get(user,id), observer = observing.get(id);
    if (!job) return { refused:"no-job",id };
    if (!observer && (job.state === "queued" && action === "pause" || job.state === "held" && action === "resume")) {
      const next = revise({...job},action === "pause" ? "held" : "queued");
      const changedRow = await app.writes.run(async db => (await db.run(
        `UPDATE job SET state=$1, value=$2 WHERE "user"=$3 AND id=$4 AND state=$5 AND public.rpe_try_jsonb(value)#>>'{target,rev}' IS NOT DISTINCT FROM $6`,
        [next.state, JSON.stringify(next), user, id, job.state, job.target?.rev ?? null],
      )).changes, "changing a queued job hold", undefined, `jobs:${user}`);
      if (!changedRow) return { refused:"state",id,state:job.state,applies:[job.state] };
      changed(next);
      if (next.state === "queued") await admit({...next});
      return (await get(user,id)) ?? {refused:"no-job",id};
    }
    if (observer) await observer.ready.promise;
    const state = action === "pause" ? "running" : "held";
    if (job.state !== state || !observer || observer.job.target?.rev !== job.target?.rev ||
        !await observer.company?.stretches.get(actorOf(job))?.control(action))
      return { refused:"state",id,state:job.state,applies:[state] };
    revise(observer.job, action === "pause" ? "held" : "running");
    observer.job.target!.run = id;
    await save(observer.job);
    return { ...observer.job };
  }
  return {
    observing, start, get, switches, resume, hold, dispatch,
    dayCount: async (scope: Source) => await count(app.db, scope.user, (await bounds(scope))[1]),
    async answer(user: string, id: string, answer: JobAnswer, key?: string, rev?: string): Promise<JobView|JobRefusal> {
      const job = await get(user,id);
      if (!job) return { refused:"no-job",id };
      const observer = observing.get(id);
      if (observer && key?.startsWith("budget:")) {
        const active = observer.job;
        const target = active.asks?.target;
        if (active.state !== "asking" || !target || key !== target.question || rev !== target.questionRev || target.rev !== job.target?.rev)
          return { refused:"state",id,state:job.state,applies:["asking"] };
        if (answer.go === "end") {
          observer.stop.abort();
          await observer.done;
          return active;
        }
        const stretch = observer.company?.stretches.get(actorOf(active));
        if (!stretch?.paused) return { refused:"state",id,state:job.state,applies:["asking"] };
        if (active.limits) active.limits.askAt = answer.askAt;
        revise(active,"running");
        await save(active);
        if (!await stretch.control("resume")) return { refused:"state",id,state:active.state,applies:["asking"] };
        return active;
      }
      const client = observer?.company?.session, snapshot = client?.getSnapshot();
      const gate = snapshot?.pendingApprovals[0] ?? snapshot?.pendingQuestions[0];
      if (!client || !gate || job.state !== "asking" || gate.key !== key || digest(gate) !== rev ||
        !await signal(client,actorOf(job),key,String(gate.taskId),answer.go,answer.go === "on"))
        return { refused:"state",id,state:job.state,applies:["asking"] };
      return job;
    },
    async cancel(user: string, id: string) {
      const job = await get(user,id);
      if (!job || !["running","queued","asking","held"].includes(job.state)) return { refused:"missing" as const };
      const observer = observing.get(id);
      if (observer) { observer.stop.abort(); await observer.done; return observer.job; }
      const before = job.state, revision = job.target?.rev;
      job.ended = app.now();
      revise(job,"cancelled");
      const stopped = await app.writes.run(async db => (await db.run(
        `UPDATE job SET state='cancelled', value=$1 WHERE "user"=$2 AND id=$3 AND state=$4 AND public.rpe_try_jsonb(value)#>>'{target,rev}' IS NOT DISTINCT FROM $5`,
        [JSON.stringify(job), user, id, before, revision ?? null],
      )).changes, "cancelling a queued job", undefined, `jobs:${user}`);
      if (!stopped) return { refused:"missing" as const };
      changed(job);
      void dispatch(user).catch(report);
      return job;
    },
    async resumable(user: string, id: string) {
      const job = await get(user,id);
      if (!job) return { refused:"no-job" as const,id };
      const data = applies.includes(job.state) && await mounted().harness.visit(job.scope,
        c => checkpoints(c,actorOf(job),app.config.live.boardReadRows));
      if (!data) return { refused:"state" as const,id,state:job.state,applies };
      return { points:data.points, whole:data.whole };
    },
    running: (user:string) => [...observing.values()].filter(o => o.job.scope.user === user).map(({ job,company }) => liveRun({ run:job.id, scope:job.scope,
      what:"job", started:job.started, generation:job.target?.generation }, [actorOf(job)], company)),
    async close() {
      closing.abort();
      await Promise.allSettled([...observing.values()].map(o => o.done));
    },
  };
}
