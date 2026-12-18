// PLAN §§1–4, W5. Page and Assistant reads use the same mounted daemon
// and RPE run keys. Catalog membership alone never authorizes a chat.
import type { StandingWindowView, StandingView, JobView, JobStart } from "../../app/host-contracts";
import { sessionDatabases } from "../../tree";
import { rm } from "node:fs/promises";
import { RouteError } from "../../app";
import type { App } from "../../app";
import { loadGuidance } from "../../app/guidance";
import type { RunScope, Scope, SessionShown, Usage, RunView, JobRefusal } from "../../shared/api";
import { openSessionClient, type SessionSummary, type SessionClient } from "rp-harness/client";
import { isRecord } from "../../shared/json";
import type { Turns } from "../lane";
import { modelsApi } from "../rph/models-api";
import { definitionsApi } from "../rph/definitions-api";
import type { RphService } from "../rph/service";
import { companyId, Offscreen, type Actor } from "./company";
import { stretch } from "./turn-engine";
import { checkTags } from "./turn-engine";
import { activeStory } from "./story";

const publicRoom = ({ id }: { id: string }) => !id.startsWith("play/") || /^play\/[^/]+$/.test(id);
export const emptyUsage = (): Usage => ({ calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 });

export function turnServices(app: App, env: Turns["env"], host: RphService, mounted: () => Turns, changed: (job:JobView) => void) {
  const { catalog, hostInstance } = host.daemon;
  const { definitions, rules, external } = definitionsApi(app, env);
  const models = modelsApi(app);
  const jobs = env.store.jobs;
  async function saveJob(user:string,job:JobView) {
    await jobs.set({user},job);
    changed({...job});
  }
  const controllers = new Map<string, AbortController>();
  const work = new Set<Promise<void>>();
  const offscreen = new Offscreen();

  function owns(user: string) {
    return !!user && user === app.config.lumiverse.user && user === app.auth.owner;
  }
  async function inScope({ user, session, chat }: RunScope) {
    if (!owns(user)) return;
    const row = await catalog.getSession(session);
    if (row && row.scope.user === user && row.scope.chat === chat) return row;
  }
  async function visit<T>(scope: RunScope, read: (session: SessionClient) => Promise<T>) {
    if (!await inScope(scope)) return;
    const session = await openSessionClient(hostInstance, scope.session);
    try { return await read(session); }
    finally { await session.close(); }
  }
  function summary(row: SessionSummary): SessionShown {
    const { user, chat } = row.scope;
    return { user, chat, id: row.id, state: row.archived ? "closed" : "open", opened: row.createdAt,
      kind: row.kind === "assistant" ? "talk" : row.kind === "story" || row.kind === "chat" ? "scene" : row.kind,
      key: row.scope.key, agent: row.scope.definition, turns: app.db.query<{ n: number }, [string, string, string]>(
        "SELECT count(*) AS n FROM turn_ledger WHERE user=? AND chat=? AND session=?").get(user, chat, row.id)!.n };
  }
  async function archive(scope: Scope, archived: boolean) {
    const row = await inScope(scope);
    if (!row || activeStory(host, row.id)) throw new RouteError(409,"session_unavailable");
    return summary(await catalog.archiveSession(row.id, archived));
  }
  function running(user: string): RunView[] {
    if (!owns(user)) return [];
    const { runs } = mounted();
    return runs.chatsGoing().flatMap(chat => runs.ofChat(user, chat).map(r => {
      const started = r.started ?? r.received;
      const actors = [r.lead, ...r.owed ?? []].filter((id): id is string => !!id);
      return { run: r.id, scope: { user, chat, turn: r.turn, session: r.session }, started, what: "turn" as const,
        held: false, generation: r.generation ?? r.id, agents: actors.map(id => ({ id, key: id, definition: id.split(":")[0] })),
        sessions: actors.map(key => ({ key, agent: key, stretch: r.id, since: started, state: "working" as const })) };
    }));
  }
  async function switches(user: string) {
    const settings = await env.store.get({ user }, "jobs/switches");
    return { off: isRecord(settings) && settings.off === true, held: isRecord(settings) && settings.held === true };
  }
  async function start(scope: { user: string; chat?: string; session?: string; turn?: string },
    spec: JobStart, own?: () => void, previous?:JobView, check?:Extract<Awaited<ReturnType<typeof checkTags>>,{name:string}>): Promise<JobView | JobRefusal> {
    const { user, chat } = scope;
    const settings = await switches(user);
    if (!owns(user) || settings.off || settings.held) return { refused: "off" };
    if (chat) await mounted().place(user, chat);
    const actor = (spec.plays ? "character:" + spec.plays : spec.agent) as Actor;
    const source = { user, chat, session: scope.session ?? "none" };
    const def = check ? check : await definitions.get(source, spec.agent);
    if (!def || def.off) return { refused: "off" };
    const { model, connection } = def.runsOn;
    const systemPrompt = check ? check.systemPrompt : (await definitions.stack(source, spec.agent)).map(p => p.text).join("\n\n");
    const id = previous?.id ?? crypto.randomUUID();
    const session = companyId({ user, chat }, id);
    const job: JobView = { ...spec, ...(check && connection && {check:{connection:connection.id}}), id, state: "queued", startedBy: "user", started: app.now(), usage: emptyUsage(),
      scope: chat ? { user, chat, turn: scope.turn, session } : {user,session} };
    if (previous) Object.assign(job,previous,{state:"queued",ended:undefined});
    const bound = await env.jobBound?.(source, spec);
    if (controllers.has(id)) return {refused:"state",id,state:"running",applies:["interrupted","failed","cancelled"]};
    const control = new AbortController();
    const signal = AbortSignal.any([control.signal, app.builds.stopping]);
    own?.();
    controllers.set(id, control);
    try { await saveJob(user,job); }
    catch (error) { controllers.delete(id); throw error; }
    const done = offscreen.run(host, { user, chat }, { id, title: spec.brief, actor }, bound?.atOnce ?? Number.MAX_SAFE_INTEGER,
      signal, async company => {
        await company.seat(actor, { systemPrompt, ...(model && connection ? { model: { provider: connection.id, modelId: model } } : {}) });
        job.state = "running";
        await saveJob(user,job);
        if (check) job.report = JSON.stringify(await check.play(company,id,signal));
        else job.report = (await stretch(company, { actor, requestId: previous ? crypto.randomUUID() : id,
          text: previous ? undefined : spec.brief, signal })).text;
        job.state = "done";
      }).catch(error => {
        job.state = control.signal.aborted ? "cancelled" : signal.aborted ? "interrupted" : "failed";
        job.report = error instanceof Error ? error.message : String(error);
      }).finally(async () => {
        controllers.delete(id);
        job.ended = app.now();
        await saveJob(user,job);
      });
    work.add(done);
    void done.then(() => work.delete(done), error => {
      work.delete(done);
      app.log.error("Storing a completed job failed.", { error: String(error) });
    });
    return { ...job };
  }
  const get = (user: string, id: string) => jobs.get({ user }, id);
  const again = async (user: string, id: string): Promise<JobView | JobRefusal> => {
    const job = await get(user, id);
    if (!job || controllers.has(id)) return { refused: "no-job", id };
    return start(job.scope, { agent: job.agent, brief: job.brief, plays: job.plays, for: job.for });
  };
  async function resume(user:string,id:string,limits?:JobView["limits"]):Promise<JobView|JobRefusal> {
    const job = await get(user,id);
    if (!job) return {refused:"no-job",id};
    const applies: JobView["state"][] = ["interrupted","cancelled","failed"];
    if (!applies.includes(job.state) || !await inScope(job.scope)) return {refused:"state",id,state:job.state,applies};
    return start(job.scope,{agent:job.agent,brief:job.brief,plays:job.plays,for:job.for},undefined,
      {...job,limits:{...job.limits,...limits}});
  }
  function usage(user: string, query: string, args: (number | string)[]) {
    return app.db.query<Usage, (string | number)[]>(`SELECT count(*) AS calls, coalesce(sum(input),0) AS input,
      coalesce(sum(output),0) AS output, coalesce(sum(cache_read),0) AS cacheRead, coalesce(sum(cache_write),0) AS cacheWrite
      FROM call WHERE user=? AND ${query}`).get(user, ...args) ?? emptyUsage();
  }
  function story(user: string, chat: string) { return { user, chat, session: companyId({ user, chat }) }; }
  const paused = new Set<string>();
  async function control(scope: Scope, actor: string, action: "pause" | "resume" | "stop") {
    return await visit(scope, async c => {
      const conversationId = c.getSnapshot().actors.find(a => a.id === actor)?.conversationId;
      if (!conversationId) return false;
      const key = scope.session + "/" + actor;
      if (action === "resume") {
        if (!paused.has(key)) return false;
        await c.continueRun({ conversationId });
        paused.delete(key);
        return true;
      }
      const stopped = await c.abort({ conversationId });
      if (action === "pause" && stopped) paused.add(key);
      else if (action === "stop") paused.delete(key);
      return stopped;
    }) ?? false;
  }
  async function controlJob(user: string, id: string, action: "pause" | "resume") {
    const job = await get(user,id);
    return !!job?.scope.chat && control({ ...job.scope, chat: job.scope.chat }, job.plays ? "character:"+job.plays : job.agent, action);
  }
  const seats = sessionDatabases({files:app.paths.files, folders:(u,c) => mounted().chats.folders(u,c)});
  async function hold(user: string, id: string, action: "pause" | "resume"): Promise<JobView | JobRefusal> {
    const job = await get(user,id);
    if (!job) return {refused:"no-job",id};
    const state = action === "pause" ? "running" : "held";
    if (job.state !== state || !await controlJob(user,id,action)) return {refused:"state",id,state:job.state,applies:[state]};
    job.state = action === "pause" ? "held" : "running";
    await jobs.set({user},job);
    return job;
  }
  const sessions = {
    async earlier(user: string, chat: string) {
      if (!owns(user)) return [];
      const ids: string[] = await seats.earlierSessions({user,chat});
      return Promise.all(ids.map(async session => {
        const path = await seats.earlier({user,chat,session});
        const db = Bun.file(path);
        return { session, path, bytes: db.size, sessions:[session], keys:[], state:{carried:db.lastModified} };
      }));
    },
    async forget(scope: Scope, how?: {plan:true}) {
      const { session } = scope;
      const row = await inScope(scope);
      if (!row) return { session, refused:"none" as const, earlier:[] };
      if (activeStory(host,session) || controllers.has(row.scope.job ?? "")) return {
        session, refused:"working" as const, sessions:[session], jobs:row.scope.job ? [row.scope.job] : [] };
      const {dbPath,meta} = await catalog.location(session);
      if (meta.legacy || dbPath !== join(host.dataDir,"sessions",session,"session.sqlite"))
        return {session,refused:"held" as const,code:"seat_held" as const,path:dbPath};
      const bytes = Bun.file(dbPath).size;
      if (!how?.plan) {
        await host.daemon.stopSession(session);
        if (activeStory(host,session)) throw new RouteError(409,"session_busy");
        if (await catalog.deleteSession(session)) await rm(join(host.dataDir,"sessions",session),{recursive:true,force:true});
      }
      return {session, conversations:1, entries:summary(row).turns, bytes, done:!how?.plan, sessions:[session],
        jobs:row.scope.job ? [row.scope.job] : [], folders:[], files:[dbPath], unattributed:[], earlier:[]};
    },
    async copyStore(owner: {user:string;chat?:string;session?:string;earlier?:true}, to: string) {
      const path = owner.earlier ? await seats.earlier(owner) : await seats.file(owner);
      return { copied: owns(owner.user) && await Bun.file(path).exists() && await app.workers.run("sessionStore",{path,to}) };
    },
    async compactStore(user:string,chat:string) {
      const paths = new Map<string,string>();
      let before: SessionSummary | undefined;
      do {
        const rows: SessionSummary[] = await catalog.listSessions({limit:app.config.live.boardReadRows,before});
        for (const row of rows) if (owns(user) && row.scope.user === user && row.scope.chat === chat) {
          if (activeStory(host,row.id) || controllers.has(row.scope.job ?? "")) return {
            refused:"working" as const,sessions:[row.id],jobs:row.scope.job ? [row.scope.job] : [] };
          const loc = await catalog.location(row.id);
          if (!loc.meta.legacy && await Bun.file(loc.dbPath).exists()) paths.set(row.id,loc.dbPath);
        }
        before = rows.at(-1);
      } while (before);
      if (!paths.size) return {refused:"none" as const};
      const bytes = {before:0,after:0};
      for (const [id,path] of paths) {
        await host.daemon.stopSession(id);
        bytes.before += Bun.file(path).size;
        await app.workers.run("sessionStore",{path});
        bytes.after += Bun.file(path).size;
      }
      return {bytes};
    },
    async get(scope: Scope) {
      const row = await inScope(scope);
      return row ? summary(row) : undefined;
    },
    async list(user: string, chat: string, page?: { limit?: number; after?: string }) {
      const limit = page?.limit ?? app.config.live.boardReadRows;
      const from = page?.after ? await inScope({ user, chat, session: page.after }) : undefined;
      if (!owns(user) || page?.after && !from) return { sessions: [] };
      const rows = await catalog.listSessions({ limit: limit + 1, before: from });
      const items = rows.slice(0, limit).filter(row => row.scope.user === user && row.scope.chat === chat).map(summary);
      return { sessions: items, next: rows.length > limit ? rows[limit - 1].id : undefined };
    },
    async standing(user: string, chat: string): Promise<StandingView[]> {
      const scope = story(user, chat);
      return await visit(scope, async client => client.getSnapshot().actors.filter(a => a.id !== "lead").map(a => ({
        key: a.id, definition: a.id.split(":")[0], session: scope.session, plays: a.id.split(":")[1],
        waiting: { words: 0, payloads: 0 },
        state: paused.has(scope.session + "/" + a.id) ? "paused" as const : running(user).some(r => r.scope.chat === chat && r.agents.some(agent => agent.id === a.id)) ? "working" as const : "idle" as const,
        stretches: app.db.query<{ n: number }, [string, string, string]>(
          "SELECT count(*) AS n FROM turn_ledger_piece p JOIN turn_ledger l USING(user,turn) WHERE user=? AND l.chat=? AND agent=?"
        ).get(user, chat, a.id)!.n,
      }))) ?? [];
    },
    async holding(user: string, chat: string, actor: string): Promise<StandingWindowView | undefined> {
      return visit(story(user, chat), async client => {
        const named = client.getSnapshot().actors.find(a => a.id === actor);
        if (!named) return;
        const child = await client.openChild(named.conversationId);
        try {
          const { items, tokens } = child.getSnapshot().contextInventory;
          return { key: actor, tokens: tokens ?? 0, count: items.length, items: items.map((i): StandingWindowView["items"][number] => ({
            tokens: i.tokens ?? 0, name: String(i.entryId), kind: "entry", what: i.attachment ?? String(i.entryId),
            state: i.omitted ? "let_go" : "carried" })), atWork: !!activeStory(host, client.getSnapshot().id) };
        } finally { await child.close(); }
      });
    },
    async letGo(user: string, chat: string, key: string, names: {name: string; note?: string}[], _reason?: { why: string }) {
      const held = await sessions.holding(user,chat,key);
      const selected = names.map(n => held?.items.find(item => item.name === n.name));
      const ok = selected.length && selected.every(Boolean) && await visit(story(user,chat), async c => {
        const conversationId = c.getSnapshot().actors.find(a => a.id === key)?.conversationId;
        return !!conversationId && c.windowOp({ action: "let_go", conversationId, entryIds: names.map(n => Number(n.name)) });
      });
      return ok ? { ok: true as const, names: names.map(n => n.name), tokens: selected.reduce((n,i) => n + (i?.tokens ?? 0),0) }
        : { ok: false as const, why: "missing", name: key };
    },
    async handoff(user: string, chat: string, key: string, ask: { note: string; why?: string; keep?: string[] }) {
      const ok = await visit(story(user,chat), async c => {
        const conversationId = c.getSnapshot().actors.find(a => a.id === key)?.conversationId;
        return !!conversationId && c.windowOp({ action: "handoff", conversationId, text: ask.note, entryIds: ask.keep?.map(Number) });
      });
      return ok ? { ok: true as const, kept: ask.keep ?? [] } : { ok: false as const, why: "missing", name: key };
    },
    async carried(scope: Scope, mode: string) {
      if (mode === "nothing") return "";
      return await visit(scope, async client => client.getSnapshot().view.entries.flatMap(e =>
        e.model?.flatMap(m => typeof m.content === "string" ? [m.content] : m.content.flatMap(b => b.type === "text" ? [b.text] : [])) ?? []).join("\n")) ?? "";
    },
    async compactions(scope: Scope): Promise<import("../../shared/api").CompactionShown[]> {
      return await visit(scope, async c => c.getSnapshot().view.entries.filter(e => e.kind.includes("compaction")).map(e =>
        ({ id: String(e.id), turn: scope.turn ?? "", summary: JSON.stringify(e.model ?? []), of: "run" as const, turns: [], at: 0, stands: true }))) ?? [];
    },
    async uncompact(scope: Scope, id: string) {
      if (!await visit(scope, c => c.windowOp({ action: "bring_back", entryIds: [Number(id)] }))) throw new RouteError(409,"missing");
      return sessions.compactions(scope);
    },
    close: (scope: Scope, _opts?: {by: string}) => archive(scope, true),
    reopen: (scope: Scope) => archive(scope, false),
    async compact(scope: Scope) {
      const row = await inScope(scope);
      if (!row || !await visit(scope, c => c.compact({}))) throw new RouteError(409,"missing");
      return { ...summary(row), compactAsked: true as const };
    },
  };
  return {
    definitions, external, rules, models, sessions,
    async rebuildRequest(scope: Scope,path:string): Promise<Omit<import("../../shared/api").RequestReply,"name">|undefined> {
      const file = await mounted().files.read(scope,path);
      if (file.status !== "read") return;
      const unavailable = {same:false,messages:[],tools:[]};
      try {
        const {messages,tools,hash} = JSON.parse(file.text);
        if (!Array.isArray(messages) || !Array.isArray(tools) || !messages.every(m=>typeof m?.text === "string")) return unavailable;
        const same = new Bun.CryptoHasher("sha256").update(JSON.stringify({messages,tools})).digest("hex") === hash;
        return same ? {same,messages,tools} : unavailable;
      } catch { return unavailable; }
    },
    async problems(scope: RunScope) {
      return (await definitions.problems(scope)).map(({ path, level, reason }) => ({ path, level, message: reason }));
    },
    jobs: {
      list: ({ user, ...filter }: { user: string; chat?: string; limit?: number; states?: JobView["state"][]; cursor?: string }) =>
        jobs.list({ user }, { ...filter, limit: filter.limit ?? app.config.live.boardReadRows }),
      get, start, again, switches,
      hold: (u:string,id:string) => hold(u,id,"pause"),
      letGo: (u:string,id:string) => hold(u,id,"resume"),
      async answer(user:string,id:string,answer:import("../../app/host-contracts").JobAnswer):Promise<JobView|JobRefusal> {
        const job = await get(user,id);
        if (!job) return {refused:"no-job",id};
        if (!job.asks || job.state !== "asking") return {refused:"state",id,state:job.state,applies:["asking"]};
        if (answer.go === "end") controllers.get(id)?.abort();
        else {
          job.limits = {...job.limits,askAt:answer.askAt};
          await controlJob(user,id,"resume");
        }
        job.state = answer.go === "end" ? "done" : "running";
        delete job.asks;
        await jobs.set({user},job);
        return job;
      },
      async tagCheck(user:string,connection:string):Promise<JobView|JobRefusal> {
        const check = await checkTags(mounted(),user,connection);
        if (check.refused) return check;
        return start({user},{agent:"author",brief:check.name},undefined,undefined,check);
      },
      resume: (user:string,id:string,options?:{more?: JobView["limits"]})=>resume(user,id,options?.more),
      carryOn: resume,
      async resumable(user: string, id: string) {
        const job = await get(user, id);
        if (!job) return { refused: "no-job" as const, id };
        const applies: JobView["state"][] = ["interrupted", "cancelled", "failed"];
        if (!applies.includes(job.state)) return { refused: "state" as const, id, state: job.state, applies };
        return { points: [], whole: !!await inScope(job.scope) };
      },
      async setSwitches(user: string, patch: { held?: boolean; off?: boolean }) {
        const state = { ...await switches(user), ...patch };
        await env.store.set({ user }, "jobs/switches", state);
        return state;
      },
      async dayCount({ user }: { user: string; chat?: string; session?: string }) {
        const window = new Date(app.now()).setHours(0, 0, 0, 0);
        return { window, count: app.db.query<{ n: number }, [string, number]>(
          "SELECT count(*) AS n FROM job WHERE user=? AND started>=?").get(user, window)!.n, max: null };
      },
      async cancel(user: string, id: string) {
        const job = await get(user, id);
        if (!job || !controllers.has(id)) return { refused: "missing" as const };
        controllers.get(id)!.abort();
        return job;
      },
      async tagChecks(user: string) {
        const { jobs: current } = await jobs.list({ user }, { states: ["done"], limit: app.config.live.boardReadRows });
        return current.flatMap((job: JobView) => {
          if (!job.check || !job.report) return [];
          try { const report = JSON.parse(job.report); return report.connection === job.check.connection ? [report] : []; }
          catch { return []; }
        });
      },
    },
    live: {
      running,
      pauseSession: (u: string,h: string,a: string) => control(story(u,h),a,"pause"),
      letGoSession: (u: string,h: string,a: string) => control(story(u,h),a,"resume"),
      stopSession: (u: string,h: string,a: string) => control(story(u,h),a,"stop"),
      pause: (user: string,id: string) => controlJob(user,id,"pause"),
      letGo: (user: string,id: string) => controlJob(user,id,"resume"),
      async stopTurn(user: string, chat: string, turn: string) {
        if (mounted().runs.running(user, turn)?.chat !== chat) return false;
        return mounted().lane.stop(user, turn);
      },
      async waiting(user: string, chat?: string) {
        return running(user).filter(r => chat === undefined || r.scope.chat === chat).flatMap(r => (r.waits ?? []).flatMap(w =>
          "agent" in w && w.reason.on !== "player" && w.reason.on !== "join" && !w.ended
            ? [{ ...w, wait: w.reason }] : []));
      },
      async tell(user: string, chat: string, target: string, text: string, opts?: { wake?: boolean; purpose?: string; urgent?: boolean }) {
        const scope = story(user, chat);
        return await visit(scope, async client => {
          const actor = client.getSnapshot().actors.find(a => a.id === target.replace(/^@/, ""));
          if (!actor) return false;
          if (opts?.wake === false) {
            const room = await client.openRoom("play/stage");
            try { await room.addMember({ actorId: "lead" });
              await room.postMessage({ actorId: "lead", text, to: actor.id, wake: false });
            } finally { await room.close(); }
          } else await client.submit({ conversationId: actor.conversationId, text, whenBusy: "steer" });
          return opts?.wake === false ? "inbox" as const : "woken" as const;
        }) ?? false;
      },
    },
    visit,
    async watches({user,chat,session,run}: {user:string;chat?:string;session?:string;run?:string}) {
      const job = run && await get(user,run);
      const key = job ? job.scope.session : session ?? (chat ? story(user,chat).session : "");
      return key ? visit(chat ? {user,chat,session:key} : {user,session:key},async c => c.getSnapshot()) : undefined;
    },
    windows: {
      async carry(scope: Scope, name: string, text: string, actorId: string) {
        return visit(scope, async session => {
          const room = await session.openRoom(name);
          try {
            await room.addMember({ actorId });
            const { parts, revision } = room.getSnapshot().room;
            if (!parts.carried && !await room.updatePart({ actorId, part: "carried", text, revision })) return null;
            return name;
          } finally { await room.close(); }
        });
      },
      async list(scope: Scope) { return await visit(scope, async session => session.getSnapshot().rooms.filter(publicRoom)) ?? []; },
      async read(scope: Scope, id: string) {
        return visit(scope, async client => {
          const room = client.getSnapshot().rooms.find(room => room.id === id);
          if (!room || !publicRoom(room)) return;
          const handle = await client.openRoom(id);
          try {
            const actorId = room.members.find(id => id === "author" || id === "lead" || id === "director") ?? room.members[0];
            const lines = room.messageCount && actorId
              ? await handle.listMessages({ actorId, limit: app.config.live.boardReadRows }) : [];
            const bounds = scope.turn && lines.length ? app.db.query<{start:number;end:number|null},string[]>(
              `SELECT l.created AS start, (SELECT min(created) FROM turn_ledger WHERE user=l.user AND session=l.session
                AND created>l.created) AS end FROM turn_ledger l WHERE l.user=? AND l.chat=? AND l.turn=?`
            ).get(scope.user,scope.chat,scope.turn) : null;
            const prefix = scope.turn + "/";
            return { ...room, name: room.id, lock: null, inside: client.getSnapshot().rooms
              .filter(child => publicRoom(child) && child.id.startsWith(id + "/")).map(child => child.id),
              members: { owner: room.members[0] ?? "", writers: room.members.slice(1), readers: [] as string[] },
              parts: Object.entries(room.parts).filter(([name]) => id !== "reply" || !scope.turn || name.startsWith(prefix))
                .map(([name, text], order) => ({ name: name.startsWith(prefix) ? name.slice(prefix.length) : name, text, order,
                  lock: undefined, versions: [{ version: room.revision, text, reason: undefined as string | undefined, turn: scope.turn ?? "" }] })),
              conversation: lines.filter(l => !scope.turn || bounds && l.at >= bounds.start && (!bounds.end || l.at < bounds.end))
                .map(l => ({ ...l, id: String(l.id), from: l.actorId, turn: scope.turn ?? "" })) };
          } finally { await handle.close(); }
        });
      },
    },
    usage: {
      day: async (user: string, kind?: string) => usage(user, "started >= ?" + (kind === "jobs" ? " AND job IS NOT NULL" : ""),
        [new Date(app.now()).setHours(0, 0, 0, 0)]),
      async run(user:string,run:string) {
        const agents = app.db.query<{id:string;definition:string},string[]>(
          "SELECT DISTINCT agent AS id,definition FROM call WHERE user=? AND run=?").all(user,run);
        return {run,total:usage(user,"run=?",[run]),agents:agents.map(agent=>({agent,usage:usage(user,"run=? AND agent=?",[run,agent.id])}))};
      },
      async window(scope:Scope, agent:string) {
        const held = await sessions.holding(scope.user,scope.chat,agent);
        const def = held && await definitions.get(scope,agent.split(":")[0]);
        if (!held || !def?.runsOn.connection) return;
        const limits = await models.limits(scope.user,def.runsOn.connection.id);
        const window = limits.contextWindow?.tokens;
        if (window) return {used:held.tokens,window,reserve:0};
      },
    },
    parts: {
      async lastFields(scope: Scope, kind: string, name?: string) {
        const v = await env.store.get(scope, ["fields",scope.chat,kind,name].join("/"));
        return isRecord(v) ? v : undefined;
      },
      keep: (scope: Scope, kind: string, name: string, fields: JsonValue) => env.store.set(scope, ["fields",scope.chat,kind,name].join("/"), fields),
      async preview(scope: Scope, kind: string, name: string | undefined, text?: string) {
        if (!name) throw new Error("Missing part name");
        const guide = loadGuidance(mounted().files, scope);
        const part = await (kind === "tool" ? guide.tool(name) : guide.part(name));
        if (part?.format !== "template") return { fields: [], missing: [], problems: [{ message: "No template for this part." }] };
        const rendered = part.render({ text: text ?? "" });
        return { ...rendered, fields: part.render({}).missing, problems: [] };
      },
    },
    async resumable(scope: Scope) {
      return (await mounted().lane.halted(scope.user, scope.chat, scope.turn)).find(h => h.row.session === scope.session)?.resumable;
    },
    async close() {
      for (const controller of controllers.values()) controller.abort();
      await Promise.allSettled(work);
    },
  };
}

// Older turn folders keep their own immutable records. Never read another
// conversation's folder to fill a missing run.
import { join } from "node:path";
import type { JsonValue, Log } from "rp-harness/contracts";
import type { TraceRecord, AgentRef } from "../../shared/api";
import { type TreeFiles, TURN_TRACE } from "../../tree";
/** A record of an agent's traffic, whose payload live/durable storage holds. */
const isTraffic = (record: TraceRecord): record is TraceRecord & { agent: AgentRef } =>
  record.agent !== undefined && (record.event.kind === "call_ended" || record.event.kind === "tool_started" || record.event.kind === "tool_ended");

/**
 * The rows of a JSON-lines file that `takes` takes, none where there is no file. A line torn by a crash, or written over, costs that line:
 * the rest is read, and the log says how many were passed over, and of which file (`name`, below the folder).
 */
async function readLines(folder: string, name: string, takes: (row: Record<string, unknown>) => boolean, log: Log): Promise<Record<string, unknown>[]> {
  const file = Bun.file(join(folder, name));
  if (!(await file.exists())) return [];
  const rows: Record<string, unknown>[] = [];
  let unreadable = 0;
  for (const line of (await file.text()).split("\n")) {
    if (line.trim() === "") continue;
    try {
      const row: unknown = JSON.parse(line);
      if (isRecord(row) && takes(row)) rows.push(row);
      else unreadable++;
    } catch {
      unreadable++;
    }
  }
  if (unreadable > 0) log.warn("Lines of a turn's trace could not be read and were left out of the turn's trace.", { file: name, lines: unreadable });
  return rows;
}

/** A record with its traffic stripped to empty placeholders (`kept` / earlier-build `trace.jsonl` without transcripts). */
function withoutTraffic(record: TraceRecord): TraceRecord {
  if (!isTraffic(record)) return record;
  const { event } = record;
  switch (event.kind) {
    case "call_ended": {
      const { thinking: _thinking, thinkingSummary: _summary, ...rest }: typeof event & { thinkingSummary?: string } = event;
      return {
        ...record,
        event: {
          ...rest,
          text: "",
          toolCalls: event.toolCalls.map((call) => ({ ...call, args: null as JsonValue })),
        },
      };
    }
    case "tool_started":
      return { ...record, event: { ...event, args: null as JsonValue } };
    case "tool_ended": {
      const { content: _content, reports: _reports, error: _error, ...result } = event.result;
      return { ...record, event: { ...event, result: { ...result, content: [] } } };
    }
    default:
      return record;
  }
}

export type TurnTrace = ReturnType<typeof turnTrace>;
export function turnTrace({ files, log }: { files: TreeFiles; log: Log }) {
  async function records(scope: RunScope, run?: string) {
    const folder = await (scope.turn === undefined ? files.sessionDisk(scope) : files.turnDisk(scope));
    if (!folder) return [];
    const rows = await readLines(folder, TURN_TRACE, row => typeof row.seq === "number" && isRecord(row.event)
      && (!run || run === row.run), log);
    return rows as unknown as TraceRecord[];
  }
  return { records, kept: async (scope: RunScope, run?: string) => (await records(scope, run)).map(withoutTraffic) };
}
