// PLAN §§1–4, W5. Page and Assistant reads use the same mounted daemon
// and RPE run keys. Catalog membership alone never authorizes a chat.
import type { StandingWindowView, StandingView, JobView, JobStart } from "../../app/host-contracts";
import { sessionDatabases } from "../../tree";
import { rm } from "node:fs/promises";
import { RouteError } from "../../app";
import type { App } from "../../app";
import { loadGuidance, splitFile } from "../../app/guidance";
import { templateOf } from "rp-harness/helpers";
import { BG_CONTEXT } from "../../tree/ranged";
import type { RunScope, Scope, SessionShown, Usage, RunView, JobRefusal } from "../../shared/api";
import { formatChordError } from "rp-harness";
import { openSessionClient, type SessionSummary, type SessionClient } from "rp-harness/client";
import { isRecord } from "../../shared/json";
import type { Turns } from "../lane";
import { modelsApi } from "../rph/models-api";
import { definitionsApi } from "../rph/definitions-api";
import type { RphService } from "../rph/service";
import { companyId, compactKey } from "./company";
import { liveRun, pending } from "./session-state";
import { nativeJobs } from "./jobs";
import { turnSettings } from "../settings";
import { checkTags } from "./turn-engine";
import { activeStory } from "./story";

const publicRoom = ({ id }: { id: string }) => !id.startsWith("play/") || /^play\/[^/]+$/.test(id);
export const emptyUsage = (): Usage => ({ calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 });

export function turnServices(app: App, env: Turns["env"], host: RphService, mounted: () => Turns, changed: (job:JobView) => void) {
  const { catalog, hostInstance, readPlane } = host.daemon;
  const readCtx = BG_CONTEXT as Parameters<typeof readPlane.readConversation>[1];
  const { definitions, rules, external } = definitionsApi(app, env);
  const models = modelsApi(app);
  const jobs = env.store.jobs;
  const queue = nativeJobs(app,env,host,mounted,changed,owns);
  const { start, get, switches, observing } = queue;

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
  async function conversation(scope: Scope) {
    if (scope.session !== companyId(scope)) return { id: scope.session };
    const actors = await readPlane.readActors(scope.session);
    return { id: scope.session, conversationId: actors.find(a => a.id === "author")?.conversationId };
  }
  async function summary(row: SessionSummary): Promise<SessionShown> {
    const { user, chat } = row.scope;
    const turns = (await app.db.get<{ n: number }>(
      'SELECT count(*)::bigint AS n FROM turn_ledger WHERE "user"=$1 AND chat=$2 AND session=$3',
      [user, chat, row.id],
    ))?.n ?? 0;
    const current = row.kind === "story" && chat && row.id === companyId({ user, chat });
    const projections = mounted().store.user(user).projections;
    const scene = current && !row.archived && await projections.ensureReady(chat)
      ? (await projections.listStory(chat, { kind: "scene", status: "open", limit: 1 }))[0]?.itemId : undefined;
    const compactAsked = await env.store.get({ user }, compactKey(row.id));
    return { user, chat, id: row.id, ...(scene && { scene }),
      ...(compactAsked === true && { compactAsked: true }),
      ...(current && row.archived && { closedHow: "user", closedAt: row.updatedAt }), state: row.archived ? "closed" : "open", opened: row.createdAt,
      kind: row.kind === "assistant" ? "talk" : row.kind === "story" || row.kind === "chat" ? "scene" : row.kind,
      key: row.scope.key, agent: row.scope.definition, turns };
  }
  async function archive(scope: Scope, archived: boolean) {
    const row = await inScope(scope);
    if (!row || activeStory(host, row.id)) throw new RouteError(409,"session_unavailable");
    return await summary(await catalog.archiveSession(row.id, archived));
  }
  const talks = new Map<string, { client:SessionClient; scope:RunScope; started:number }>();
  const watching = new Map<string,Promise<void>>();
  const workers = host.daemon.workers;
  let closed = false;
  function syncTalks() {
    if (closed) return;
    const state = workers.state();
    for (const [id,talk] of talks) if (state[id]?.status !== "running") {
      talks.delete(id);
      void talk.client.close();
    }
    for (const [id,status] of Object.entries(state)) {
      if (status.status !== "running" || watching.has(id) || talks.has(id)) continue;
      watching.set(id,catalog.getSession(id).then(async row => {
        if (closed || row?.kind !== "assistant" || row.archived || !owns(row.scope.user)) return;
        const { user,chat } = row.scope;
        const client = await openSessionClient(hostInstance,id);
        if (closed || workers.state()[id]?.status !== "running") return client.close();
        talks.set(id,{client,scope:chat ? {user,chat,session:id} : {user,session:id},started:status.startedAt ?? row.createdAt});
      }).catch(error => app.log.warn("Could not observe live session.",{error:formatChordError(error)})).finally(() => watching.delete(id)));
    }
  }
  const followed = workers.changes.follow({ advance: syncTalks, end() {} });
  syncTalks();
  function running(user: string): RunView[] {
    if (!owns(user)) return [];
    const { runs } = mounted();
    const assistant = [...talks.values()].flatMap(({ client, scope, started }) => {
      const snapshot = client.getSnapshot(), live = snapshot.view.docs["pi.live"] as { run?: {taskId:number} } | undefined;
      if (!live?.run || scope.user !== user) return [];
      const run = scope.session + "/" + live.run.taskId;
      return [liveRun({ run, scope, started, generation:run, what:"talk" },["lead"],undefined,snapshot)];
    });
    return runs.chatsGoing().flatMap(chat => runs.ofChat(user, chat).map(r =>
      liveRun({ run: r.id, scope: { user, chat, turn: r.turn, session: r.session }, started: r.started ?? r.received,
        what: "turn", generation: r.generation ?? r.id }, [r.lead, ...r.owed ?? []].filter((id): id is string => !!id),
        activeStory(host,r.session)?.company))).concat(queue.running(user),assistant);
  }
  async function again(user: string, id: string): Promise<JobView | JobRefusal> {
    const job = await get(user,id);
    if (!job) return { refused:"no-job",id };
    const applies: JobView["state"][] = ["interrupted", "failed", "cancelled"];
    if (!applies.includes(job.state) || observing.has(id)) return { refused:"state",id,state:job.state,applies };
    return start(job.scope,{agent:job.agent,brief:job.brief,plays:job.plays,for:job.for,attach:job.attach,leave:job.leave,limits:job.limits});
  }
  async function usage(user: string, query: string, args: (number | string)[]) {
    return (await app.db.get<Usage>(
      `SELECT count(*)::bigint AS calls, coalesce(sum(input), 0)::bigint AS input,
        coalesce(sum(output), 0)::bigint AS output, coalesce(sum(cache_read), 0)::bigint AS "cacheRead",
        coalesce(sum(cache_write), 0)::bigint AS "cacheWrite"
       FROM call WHERE "user"=$1 AND ${query}`,
      [user, ...args],
    )) ?? emptyUsage();
  }
  function story(user: string, chat: string) { return { user, chat, session: companyId({ user, chat }) }; }
  async function control(scope: Scope, actor: string, action: "pause" | "resume" | "stop") {
    if (!owns(scope.user)) return false;
    const company = activeStory(host,scope.session)?.company;
    const current = company?.stretches.get(actor);
    if (current) return current.control(action);
    return await visit(scope, async c => {
      const conversationId = c.getSnapshot().actors.find(a => a.id === actor)?.conversationId;
      if (!conversationId) return false;
      const key = "standing/" + scope.session + "/" + conversationId;
      if (action === "resume") {
        if (!await env.store.get(scope,key)) return false;
        await c.continueRun({ conversationId });
        company?.held.delete(actor);
        await env.store.set(scope,key,false);
        return true;
      }
      const stopped = await c.abort({ conversationId });
      if (stopped) {
        if (action === "pause") company?.held.add(actor);
        else company?.held.delete(actor);
        await env.store.set(scope,key,action === "pause");
      }
      return stopped;
    }) ?? false;
  }
  const seats = sessionDatabases({files:app.paths.files, folders:(u,c) => mounted().chats.folders(u,c)});
  const sessions = {
    async earlier(user: string, chat: string) {
      if (!owns(user)) return [];
      const ids: string[] = await seats.earlierSessions({user,chat});
      return Promise.all(ids.map(async session => {
        const path = await seats.earlier({user,chat,session});
        const db = Bun.file(path);
        // The catalog indexes earlier databases in place. They are
        // still sources of record, even after a successful registration.
        return { session, path, bytes: db.size, sessions:[session], keys:[], state:{ uncarried:{
          code:"seat_uncarried" as const, cause:"No independent copy of this session has been recorded." } } };
      }));
    },
    async forget(scope: Scope, how?: {plan:true}) {
      const { session } = scope;
      const row = await inScope(scope);
      if (!row) return { session, refused:"none" as const, earlier:[] };
      if (activeStory(host,session) || observing.has(row.scope.job ?? "")) return {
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
      return {session, conversations:1, entries:(await summary(row)).turns, bytes, done:!how?.plan, sessions:[session],
        jobs:row.scope.job ? [row.scope.job] : [], folders:[], files:[dbPath], unattributed:[], earlier:[]};
    },
    async copyStore(_owner: {user:string;chat?:string;session?:string;earlier?:true}, _to: string) {
      // RPH 2.1.1.10+ sessions live in the shared PostgreSQL database (backed up via pg_dump); no per-session SQLite file exists to copy.
      return { copied: false };
    },
    async compactStore(user: string, chat: string) {
      // PostgreSQL autovacuum maintains RPH session storage without per-session SQLite VACUUM locks.
      if (!owns(user)) return { refused: "none" as const };
      const rows = await catalog.listSessions({ scope: { user, chat }, limit: app.config.live.boardReadRows });
      for (const row of rows) {
        if (row.scope.user === user && row.scope.chat === chat && (activeStory(host, row.id) || observing.has(row.scope.job ?? ""))) {
          return { refused: "working" as const, sessions: [row.id], jobs: row.scope.job ? [row.scope.job] : [] };
        }
      }
      return { refused: "none" as const };
    },
    async get(scope: Scope) {
      const row = await inScope(scope);
      return row ? await summary(row) : undefined;
    },
    async list(user: string, chat: string, page?: { limit?: number; after?: string }) {
      const limit = page?.limit ?? app.config.live.boardReadRows;
      const from = page?.after ? await inScope({ user, chat, session: page.after }) : undefined;
      if (!owns(user) || page?.after && !from) return { sessions: [] };
      // Both catalog indexes use the same descending (updatedAt, id) cursor.
      const pages = await Promise.all([false, true].map(archived =>
        catalog.listSessions({ scope: { user, chat }, archived, limit: limit + 1, before: from })));
      const rows = pages.flat().sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
      const items = await Promise.all(rows.slice(0, limit).filter(row => row.scope.user === user && row.scope.chat === chat).map(summary));
      return { sessions: items, next: rows.length > limit ? rows[limit - 1].id : undefined };
    },
    async standing(user: string, chat: string): Promise<StandingView[]> {
      if (!owns(user)) return [];
      const scope = story(user, chat);
      const [storyRow, standingRows] = await Promise.all([
        inScope(scope),
        catalog.listSessions({ scope: { user, chat }, kind: "standing", limit: app.config.live.boardReadRows }),
      ]);
      const allLive = running(user).filter(r => r.scope.chat === chat);
      const held = new Set((await app.db.all<{ key: string }>(
        'SELECT key FROM kv WHERE "user"=$1 AND starts_with(key, $2) AND value=\'true\'',
        [user, "standing/" + scope.session + "/"],
      )).map(r => r.key));
      const countFor = async (agent: string) => (await app.db.get<{ n: number }>(
        'SELECT count(*)::bigint AS n FROM turn_ledger_piece p JOIN turn_ledger l USING("user", turn) WHERE p."user"=$1 AND l.chat=$2 AND p.agent=$3',
        [user, chat, agent],
      ))?.n ?? 0;
      const out: StandingView[] = [];
      const seen = new Set<string>();
      if (storyRow) {
        const live = allLive.filter(r => r.scope.session === scope.session).flatMap(r => r.sessions);
        const actors = await readPlane.readActors(scope.session);
        const views = await Promise.all(actors.filter(a => a.id !== "lead").map(async (a): Promise<StandingView | undefined> => {
          const read = await readPlane.readConversation({ id: scope.session, conversationId: a.conversationId, limit: 1 }, readCtx);
          if (!read) return undefined;
          const docs = read.view.docs;
          const items = (docs["pi.inbox"] as {items:{mode:string}[]}|undefined)?.items ?? [];
          const writes = items.filter(i => i.mode === "write").length;
          const approvals = read.pendingApprovals.filter(p => p.conversationId === undefined || p.conversationId === a.conversationId);
          const questions = read.pendingQuestions.filter(q => q.conversationId === undefined || q.conversationId === a.conversationId);
          const waiting = approvals.length || questions.length;
          const paused = held.has("standing/" + scope.session + "/" + a.conversationId);
          const plays = a.id.split(":")[1];
          const inv = read.contextInventory;
          const hasWindow = (inv.tokens ?? 0) > 0 || inv.items.length > 0;
          return {
            key: a.id,
            definition: a.id.split(":")[0],
            session: scope.session,
            ...(plays !== undefined ? { plays } : {}),
            waiting: { words: items.length - writes + questions.length, payloads: writes + approvals.length },
            state: live.find(s => s.key === a.id)?.state ??
              (paused ? "paused" : waiting ? "waiting" : (docs["pi.live"] as { run?: unknown } | undefined)?.run ? "working" : "idle"),
            stretches: await countFor(a.id),
            ...(hasWindow ? { window: { tokens: inv.tokens ?? 0, of: inv.capacity ?? null } } : {}),
          };
        }));
        for (const v of views) {
          if (!v || seen.has(v.key)) continue;
          seen.add(v.key);
          out.push(v);
        }
      }
      const standalone = standingRows.filter(row => row.id !== scope.session && row.scope.user === user && row.scope.chat === chat);
      if (standalone.length > 0) {
        const summaries = await Promise.all(standalone.map(async (row): Promise<StandingView | undefined> => {
          const s = await readPlane.readStandingSummary({ id: row.id }, readCtx);
          if (!s) return undefined;
          const key = row.scope.key ?? s.actor.id;
          if (seen.has(key)) return undefined;
          const live = allLive.filter(r => r.scope.session === row.id).flatMap(r => r.sessions);
          const plays = key.includes(":") ? key.split(":")[1] : undefined;
          const inv = s.contextInventory;
          const hasWindow = (inv.tokens ?? 0) > 0 || inv.items.length > 0;
          return {
            key,
            definition: row.scope.definition ?? key.split(":")[0],
            session: row.id,
            ...(plays !== undefined ? { plays } : {}),
            waiting: { words: 0, payloads: 0 },
            state: live.find(item => item.key === key)?.state ?? (s.activeRun ? "working" : "idle"),
            stretches: s.actor.stretch || await countFor(key),
            ...(hasWindow ? { window: { tokens: inv.tokens ?? 0, of: inv.capacity ?? null } } : {}),
          };
        }));
        for (const v of summaries) {
          if (!v || seen.has(v.key)) continue;
          seen.add(v.key);
          out.push(v);
        }
      }
      return out;
    },
    async holding(user: string, chat: string, actor: string): Promise<StandingWindowView | undefined> {
      const toView = (sessionId: string, inventory: { items: { entryId: number; kind?: string; preview?: string; attachment?: string; tokens?: number; omitted?: boolean }[]; tokens?: number }): StandingWindowView => ({
        key: actor,
        tokens: inventory.tokens ?? 0,
        count: inventory.items.length,
        items: inventory.items.map((i): StandingWindowView["items"][number] => ({
          tokens: i.tokens ?? 0,
          name: String(i.entryId),
          kind: i.kind || "entry",
          what: i.preview || i.attachment || String(i.entryId),
          state: i.omitted ? "let_go" : "carried",
        })),
        atWork: !!activeStory(host, sessionId),
      });
      const scope = story(user, chat);
      if (await inScope(scope)) {
        const actors = await readPlane.readActors(scope.session);
        const named = actors.find(a => a.id === actor);
        if (named) {
          const inventory = await readPlane.readContextInventory({ id: scope.session, conversationId: named.conversationId }, readCtx);
          if (inventory) return toView(scope.session, inventory);
        }
      }
      if (!owns(user)) return;
      const standingRows = await catalog.listSessions({ scope: { user, chat }, kind: "standing", limit: app.config.live.boardReadRows });
      const match = standingRows.find(row => row.scope.user === user && row.scope.chat === chat && (row.scope.key === actor || row.id === actor));
      if (!match) return;
      const inventory = await readPlane.readContextInventory({ id: match.id }, readCtx);
      return inventory ? toView(match.id, inventory) : undefined;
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
      if (!await inScope(scope)) return "";
      const read = await readPlane.readConversation({ ...await conversation(scope), limit: app.config.live.boardReadRows }, readCtx);
      if (!read) return "";
      return read.entries.flatMap(e =>
        e.model?.flatMap(m => typeof m.content === "string" ? [m.content] : m.content.flatMap(b => b.type === "text" ? [b.text] : [])) ?? []).join("\n");
    },
    async compactions(scope: Scope): Promise<import("../../shared/api").CompactionShown[]> {
      if (!await inScope(scope)) return [];
      const at = await conversation(scope);
      const [items, inventory] = await Promise.all([
        readPlane.listCompactions({ ...at, limit: app.config.live.boardReadRows }),
        readPlane.readContextInventory(at, readCtx),
      ]);
      if (!items.length) return [];
      const byEntry = new Map((inventory?.items ?? []).map(i => [i.entryId, i]));
      const ledgerRows = await app.db.all<{ turn: string; created: number }>(
        'SELECT turn, created FROM turn_ledger WHERE "user"=$1 AND chat=$2 AND session=$3 ORDER BY created ASC',
        [scope.user, scope.chat, scope.session],
      );
      const ordered = [...items].sort((a, b) => a.entryId - b.entryId);
      let prevAt = 0;
      return ordered.map((item) => {
        const inv = byEntry.get(item.entryId);
        const stands = inv ? inv.inContext && !inv.omitted : true;
        const turns = item.at > 0
          ? ledgerRows.filter(r => r.created > prevAt && r.created <= item.at).map(r => r.turn)
          : [];
        if (item.at > 0) prevAt = item.at;
        const isTurns = turns.length > 0;
        return {
          id: String(item.entryId),
          turn: scope.turn ?? turns.at(-1) ?? "",
          summary: item.summary,
          of: isTurns ? ("turns" as const) : ("run" as const),
          turns,
          at: item.at,
          ...(item.tokens !== undefined ? { before: item.tokens } : {}),
          ...(inv?.tokens !== undefined ? { after: inv.tokens } : {}),
          stands,
          ...(!stands ? { undone: true as const } : {}),
        };
      });
    },
    async uncompact(scope: Scope, id: string) {
      const items = await sessions.compactions(scope);
      if (!items.some(item => item.id === id && item.stands)) return items;
      const { conversationId } = await conversation(scope);
      if (!await visit(scope, c => c.windowOp({ action: "bring_back", conversationId, entryIds: [Number(id)] }))) throw new RouteError(409,"missing");
      return sessions.compactions(scope);
    },
    close: (scope: Scope, _opts?: {by: string}) => archive(scope, true),
    reopen: (scope: Scope) => archive(scope, false),
    async compact(scope: Scope, kept: number) {
      const row = await inScope(scope);
      if (!row || row.archived) throw new RouteError(409,"missing");
      const view = await summary(row);
      if (view.compactAsked || view.turns <= kept) return view;
      const folded = (await sessions.compactions(scope)).reduce((n, c) => n + (c.stands ? c.turns.length : 0), 0);
      if (view.turns - folded <= kept) return view;
      await env.store.set(scope, compactKey(row.id), true);
      return { ...view, compactAsked: true as const };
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
      hold: (u:string,id:string) => queue.hold(u,id,"pause"),
      letGo: (u:string,id:string) => queue.hold(u,id,"resume"),
      answer: queue.answer,
      recover: (user:string) => queue.dispatch(user,true),
      async tagCheck(user:string,connection:string):Promise<JobView|JobRefusal> {
        const check = await checkTags(mounted(),user,connection);
        if (check.refused) return check;
        return start({user},{agent:"author",brief:check.name},undefined,undefined,check);
      },
      resume: queue.resume, resumable: queue.resumable,
      carryOn: (user:string,id:string,more?:JobView["limits"]) => queue.resume(user,id,{more}),
      async setSwitches(user: string, patch: { held?: boolean; off?: boolean }) {
        const state = { ...await switches(user), ...patch };
        await env.store.set({ user }, "jobs/switches", state);
        if (!state.held && !state.off) await queue.dispatch(user);
        return state;
      },
      dayCount: queue.dayCount, cancel: queue.cancel,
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
      assistant: async (scope:RunScope) => {
        const row = await inScope(scope);
        return row?.kind === "assistant" && !row.archived;
      },
      pending: (v: RunView) => pending(v.what === "talk" ? talks.get(v.scope.session)?.client.getSnapshot() : (v.what === "job" ? observing.get(v.run)?.company :
        activeStory(host,v.scope.session)?.company)?.session.getSnapshot()),
      pauseSession: (u: string,h: string,a: string) => control(story(u,h),a,"pause"),
      letGoSession: (u: string,h: string,a: string) => control(story(u,h),a,"resume"),
      stopSession: (u: string,h: string,a: string) => control(story(u,h),a,"stop"),
      pause: (user: string,id: string) => queue.hold(user,id,"pause").then(v => !("refused" in v)),
      letGo: (user: string,id: string) => queue.hold(user,id,"resume").then(v => !("refused" in v)),
      async stopTurn(user: string, chat: string, turn: string) {
        if (mounted().runs.running(user, turn)?.chat !== chat) return false;
        return mounted().lane.stop(user, turn);
      },
      async waiting(user: string, chat?: string) {
        return running(user).filter(r => chat === undefined || r.scope.chat === chat).flatMap(r => (r.waits ?? []).flatMap(w =>
          "agent" in w && w.reason.on !== "player" && w.reason.on !== "join" && !w.ended
            ? [{ run:r.run, scope:r.scope, what:r.what, agent:w.agent, since:w.since, wait:w.reason }] : []));
      },
      async tell(user: string, chat: string, target: string, text: string, opts?: { wake?: boolean; purpose?: string; urgent?: boolean; whenBusy?: "steer"|"followUp"; requestId?: string }) {
        const scope = story(user, chat);
        return await visit(scope, async client => {
          const actor = client.getSnapshot().actors.find(a => a.id === target.replace(/^@/, ""));
          if (!actor) return false;
          const inbox = opts?.wake === false || activeStory(host, scope.session)?.company.stretches.get(actor.id)?.paused;
          if (inbox) {
            const room = await client.openRoom("play/stage");
            try { await room.addMember({ actorId: "lead" });
              await room.postMessage({ actorId: "lead", text, to: actor.id, wake: false });
            } finally { await room.close(); }
          } else await client.submit({ conversationId: actor.conversationId, text, whenBusy: opts?.whenBusy ?? "steer", requestId: opts?.requestId });
          return inbox ? "inbox" as const : "woken" as const;
        }) ?? false;
      },
    },
    visit,
    async watches({user,chat,session,run}: {user:string;chat?:string;session?:string;run?:string}) {
      const job = run && await get(user,run);
      const key = job ? job.scope.session : session ?? (chat ? story(user,chat).session : "");
      if (!key) return undefined;
      const scope = chat ? {user,chat,session:key} : {user,session:key};
      if (!await inScope(scope)) return undefined;
      const read = await readPlane.readConversation({ id: key, limit: 1 }, readCtx);
      if (!read) return undefined;
      return {
        id: read.session.id,
        pid: 0,
        view: read.view,
        taskGraph: read.taskGraph,
        actors: read.actors,
        rooms: read.rooms,
        pendingApprovals: read.pendingApprovals,
        pendingQuestions: read.pendingQuestions,
        contextInventory: read.contextInventory,
        status: "live" as const,
      };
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
      async list(scope: Scope) {
        if (!await inScope(scope)) return [];
        const { rooms } = await readPlane.readRooms({ id: scope.session });
        return rooms.filter(publicRoom);
      },
      async read(scope: Scope, id: string) {
        if (!await inScope(scope)) return;
        const { rooms, messages } = await readPlane.readRooms({ id: scope.session, roomId: id, limit: app.config.live.boardReadRows });
        const room = rooms.find(r => r.id === id);
        if (!room || !publicRoom(room)) return;
        const lines = messages ?? [];
        const bounds = scope.turn && lines.length ? await app.db.get<{ start: number; end: number | null }>(
          `SELECT l.created AS start, (SELECT min(created) FROM turn_ledger WHERE "user"=l."user" AND session=l.session
            AND created>l.created) AS "end" FROM turn_ledger l WHERE l."user"=$1 AND l.chat=$2 AND l.turn=$3`,
          [scope.user, scope.chat, scope.turn],
        ) : null;
        const prefix = scope.turn + "/";
        const owner = room.members[0];
        const actors = await readPlane.readActors(scope.session);
        // Every member can update a room part. Nonmembers can only see the public room.
        const readers = actors.filter(a => !room.members.includes(a.id)).map(a => a.id);
        return {
          ...room,
          name: room.id,
          lock: null as string | null,
          inside: rooms.filter(child => publicRoom(child) && child.id.startsWith(id + "/")).map(child => child.id),
          members: { owner: owner ?? "", writers: room.members.slice(1), readers },
          parts: Object.entries(room.parts)
            .filter(([name]) => id !== "reply" || !scope.turn || name.startsWith(prefix))
            .map(([name, text], order) => ({
              name: name.startsWith(prefix) ? name.slice(prefix.length) : name,
              text,
              order,
              lock: undefined as string | undefined,
              versions: [{ version: room.revision, text, reason: undefined as string | undefined, turn: scope.turn ?? "" }],
            })),
          conversation: lines
            .filter(l => !scope.turn || bounds && l.at >= bounds.start && (!bounds.end || l.at < bounds.end))
            .map(l => ({ ...l, id: String(l.id), from: l.actorId, turn: scope.turn ?? "" })),
        };
      },
    },
    usage: {
      day: async (user: string, kind?: string) => await usage(user, "started >= $2" + (kind === "jobs" ? " AND job IS NOT NULL" : ""),
        [app.now() - 24 * 60 * 60 * 1000]),
      async run(user: string, run: string) {
        const agents = await app.db.all<{ id: string; definition: string }>(
          'SELECT DISTINCT agent AS id, definition FROM call WHERE "user"=$1 AND run=$2',
          [user, run],
        );
        return {
          run,
          total: await usage(user, "run=$2", [run]),
          agents: await Promise.all(agents.map(async agent => ({ agent, usage: await usage(user, "run=$2 AND agent=$3", [run, agent.id]) }))),
        };
      },
      async window(scope: Scope, agent: string) {
        if (!await inScope(scope)) return;
        const actors = await readPlane.readActors(scope.session);
        const actor = actors.find(a => a.id === agent);
        if (!actor && !(actors.length === 0 && agent === "lead")) return;
        const usageWin = await readPlane.readUsageWindow(
          actor ? { id: scope.session, conversationId: actor.conversationId } : { id: scope.session },
          readCtx,
        );
        const inventory = usageWin?.contextInventory;
        if (!inventory) return;
        let window = inventory.capacity;
        if (!window) {
          const connection = (await definitions.get(scope, agent.split(":")[0]))?.runsOn.connection;
          if (connection) window = (await models.limits(scope.user, connection.id)).contextWindow?.tokens;
        }
        if (window) {
          return {
            used: inventory.tokens ?? inventory.items.reduce((n, i) => n + (i.tokens ?? 0), 0),
            window,
            reserve: (await turnSettings(env.files, scope, app.log)).reserve,
          };
        }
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
        const saved = await env.store.get(scope, ["fields",scope.chat,kind,name].join("/"));
        const fields = isRecord(saved) ? saved : {};
        if (text !== undefined) {
          const path = (kind === "tool" ? ".tools/" : ".prompts/") + name + ".md";
          try {
            const { body, header } = splitFile(text, path);
            const render = templateOf(body, { path });
            return { ...render({ ...header, ...fields }), fields: render(header).missing };
          } catch (error) {
            return { fields: [], missing: [], problems: [{ message: error instanceof Error ? error.message : String(error) }] };
          }
        }
        const guide = loadGuidance(mounted().files, scope);
        const part = await (kind === "tool" ? guide.tool(name) : guide.part(name));
        if (part?.format !== "template") return { fields: [], missing: [], problems: [{ message: "No template for this part." }] };
        const rendered = part.render(fields);
        const problems = (await definitions.problems(scope)).filter(p => p.path.includes(name)).map(p => ({ message:p.reason }));
        return { ...rendered, fields: part.render({}).missing, problems };
      },
    },
    async resumable(scope: Scope) {
      return (await mounted().lane.halted(scope.user, scope.chat, scope.turn)).find(h => h.row.session === scope.session)?.resumable;
    },
    async close() {
      closed = true;
      (await followed).detach();
      await Promise.allSettled(watching.values());
      await Promise.allSettled([queue.close(), ...[...talks.values()].map(t => t.client.close())]);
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
