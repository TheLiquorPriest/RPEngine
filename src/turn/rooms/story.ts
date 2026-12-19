// PLAN §§1–3, W5. Story-specific host operations. Pi owns the actors, tool
// execution and workflow checks. RPE owns the tagged turn and release boundary.
import type { HostToolCall, HostToolResult, HostToolSpec, JsonObject } from "rp-harness/contracts";
import { loadGuidance } from "../../app/guidance";
import { addUsage, emptyUsage } from "../../shared/usage-sum";
import { callUsage, keepCall } from "./session-state";
import type { Turns } from "../lane";
import type { Run } from "../runs";
import { traceKey } from "../usage";
import type { RphService } from "../rph/service";
import { definitionsApi } from "../rph/definitions-api";
import { charactersOf, chatLine, CastRecord } from "../../cast/record";
import { groupsOn } from "../../cast/ensemble";
import { castAt } from "../../cast/path";
import { COMPANY, compactKey, type Actor, type Company, type Seat } from "./company";
import { configure } from "./session-state";
import { obligations, stretch } from "./turn-engine";

type Action = "workflow" | "write_reply" | "reply_edit" | "reply_release";
const parameters: Record<Action, Record<string, string>> = {
  workflow: { name: "string", phase: "string" },
  write_reply: { brief: "string", part: "string", live: "boolean", beats: "array" },
  reply_edit: { part: "string", old: "string", new: "string", text: "string", all: "boolean" },
  reply_release: { through: "string" },
};
const playing = new WeakMap<RphService, Map<string, Story>>();
export function activeStory(host: RphService, id: string) { return playing.get(host)?.get(id); }

export async function storySpecs(turns: Turns, scope: { user: string; chat: string; session: string }) {
  const guidance = loadGuidance(turns.files, scope);
  const tools: HostToolSpec[] = [];
  for (const [name, fields] of Object.entries(parameters)) {
    const part = await guidance.tool(name);
    if (part?.format !== "template") continue;
    const args = part.header.arguments;
    const properties: JsonObject = {};
    for (const [key, type] of Object.entries(fields)) {
      const description = args && typeof args === "object" && !Array.isArray(args) ? args[key] : undefined;
      properties[key] = { type, ...(type === "array" ? { items: { type: "string" } } : {}),
        ...(typeof description === "string" ? { description } : {}) };
    }
    tools.push({ name, description: part.render().text, replay: "unsafe",
      inputSchema: { type: "object", properties, additionalProperties: false } });
  }
  return tools;
}

export class Story {
  readonly actors = new Map<string, number>();
  readonly conversations = new Map<string, import("rp-harness/client").SessionClient>();
  readonly points = new Map<string, { conversationId: number; entryId: number }>();
  readonly parts = new Map<string, string>();
  readonly scope;
  readonly definitions;
  private workflow?: string;
  private priorOutline:Record<string,string> = {};
  private async countBeats() {
    const parts = await this.company.room("outline", async r=>r.getSnapshot().room.parts);
    return Object.keys(parts).filter(k=>parts[k] !== this.priorOutline[k]).filter(k=>/^(?:b\d+|beat(?:\d+)?)$/.test(k.replace(this.scope.turn+"/",""))).length;
  }
  private writer?: Actor;
  private sent = 0;
  constructor(readonly turns: Turns, readonly host: RphService, readonly company: Company,
    readonly run: Run, readonly signal: AbortSignal, readonly prompt: string,
    readonly release: (text: string, finish: boolean) => Promise<void>) {
    const { user, chat, turn, session } = run;
    this.scope = { user, chat, turn, session };
    this.definitions = definitionsApi(turns.app, turns.env).definitions;
  }

  async start(lead: Actor, asked?: string, resume?: { options:import("../../app/host-contracts").ResumeOptions; say?:string }) {
    const { company, signal, scope, host } = this;
    const definitions = await this.definitions.list(scope);
    const seats = new Map<Actor, Seat>();
    const store = this.turns.store, { user, chat, turn } = scope;
    const u = store.user(user), people = await charactersOf(store.db, user, await chatLine(u, chat));
    const groups = groupsOn(await CastRecord.read(store, user, await castAt(u, chat, turn)), people);
    const actors = [...COMPANY, ...people.map(c => "character:" + c.id as Actor), ...[...groups.keys()].map(k => "ensemble:" + k as Actor)];
    const stacks = new Map<string,Promise<string>>();
    await Promise.all(actors.map(async id => {
      const role = id === "referee" ? "director" : id.split(":")[0];
      const def = definitions.find(d => d.name === role);
      if (!def || def.off) return;
      const { connection, model } = def.runsOn;
      const key = id === "referee" ? "director/referee" : role;
      if (!stacks.has(key)) stacks.set(key,this.definitions.stack(scope,key).then(stack => stack.map(s => s.text).join("\n\n")));
      const seat = { systemPrompt: await stacks.get(key),
        ...(connection && model ? { model: { provider: connection.id, modelId: model } } : {}) };
      seats.set(id, seat);
      if (def.lane) company.lanes.set(id,def.lane);
      if (id === lead && def.writer && COMPANY.some(a => a === def.writer)) this.writer = def.writer as Actor;
    }));
    if (!seats.has(lead)) throw new Error("missing_turn_lead");
    signal.throwIfAborted();
    for (const [id, seat] of seats) this.actors.set(id, (await company.seat(id, seat)).conversationId);
    const entryId = resume?.options.from;
    if (entryId !== undefined) {
      const fork = await company.fork(lead,{ conversationId:this.actors.get(lead)!,entryId });
      this.actors.set(lead,fork.conversationId);
    }
    const conversationId = this.actors.get(lead)!;
    if (resume) await configure(company.session, conversationId, resume.options);
    else if (await this.turns.env.store.get(scope, compactKey(scope.session))) {
      await company.session.compact({ conversationId: this.actors.get("author") ?? conversationId });
      await this.turns.env.store.delete(scope, compactKey(scope.session));
    }
    const child = await company.session.openChild(conversationId);
    try {
      const after = child.getSnapshot().view.entries.at(-1)?.id ?? 0;
      await this.turns.writes.run(async db => {
        await db.run(
          `INSERT INTO turn_ledger_meta("user", turn, kind, key, value) VALUES ($1, $2, 'lead', 'start', $3)
           ON CONFLICT ("user", turn, kind, key) DO UPDATE SET value = EXCLUDED.value`,
          [user, turn, JSON.stringify({ conversationId, after })],
        );
      }, "keeping the lead conversation boundary");
    } finally { await child.close(); }
    await company.stage("stage", COMPANY.filter(id => seats.has(id)));
    await company.draft("outline", [lead]);
    if (!resume) this.priorOutline = await company.room("outline",async r=>({...r.getSnapshot().room.parts}));
    else {
      const current = await company.session.listArtifacts({conversationId:this.actors.get(lead),limit:1});
      this.workflow = current.workflow ?? undefined;
      await company.room("reply",async room => {
        for (const [key,text] of Object.entries(room.getSnapshot().room.parts))
          if (key.startsWith(turn+"/")) this.parts.set(key.slice(turn.length+1),text);
      });
      if (resume.options.shown === "keep") {
        let shown = "";
        for (const part of this.parts.values()) {
          shown += (shown ? "\n\n" : "") + part;
          if (!this.run.base.startsWith(shown)) break;
          this.sent++;
        }
      }
    }
    await company.draft("reply", this.writer ? [lead, this.writer] : [lead]);
    const map = playing.get(host) ?? new Map<string, Story>();
    if (map.has(scope.session)) throw new Error("turn_already_running");
    playing.set(host, map);
    const drain = await observePieces(this);
    let done = false;
    map.set(scope.session, this);
    try {
      signal.throwIfAborted();
      let selectedText = "";
      if (!resume) {
        await company.session.setWorkflow({ conversationId: this.actors.get(lead), turnId: scope.turn, workflow: null,
          required: [], facts: { beatCount: 0 } });
        if (asked) {
          const picked = JSON.parse(await this.select(lead, asked)) as { text?: string };
          if (typeof picked.text === "string" && picked.text.trim()) selectedText = picked.text.trim();
        }
      }
      const leadPrompt = selectedText ? `${this.prompt}\n\n${selectedText}` : this.prompt;
      const answer = await stretch(company, { actor: lead, requestId: this.run.id, signal,
        text: resume && !resume.say ? undefined : leadPrompt, reasoning: this.reasoning });
      done = true;
      return answer;
    } finally {
      try { await drain(!done); }
      finally { map.delete(scope.session); }
    }
  }

  reasoning?: (text: string) => void;

  private async select(actor: Actor, name: string, phase?: string) {
    const flow = (await this.definitions.workflows(this.scope)).find(f => f.name === name);
    if (!flow) throw new Error("missing_workflow");
    const selected = phase && flow.phases.find(p => p.name === phase);
    if (phase && !selected) throw new Error("missing_phase");
    const { user, turn } = this.scope;
    const required = obligations(flow.header);
    const beats = await this.countBeats();
    await this.company.session.setWorkflow({ conversationId: this.actors.get(actor), workflow: name, turnId: turn,
      facts: { beatCount: beats }, required });
    await this.turns.writes.run(db => this.turns.ledger.updateMessage(db, user, turn, { workflow: name }),
      "recording the chosen workflow", this.signal);
    this.workflow = name;
    return JSON.stringify({ name, text: flow.text, phases: flow.phases, selected, required });
  }

  private async save(actor: Actor, part: string, text: string) {
    if (!part || [...this.parts.keys()].indexOf(part) >= 0 && [...this.parts.keys()].indexOf(part) < this.sent)
      throw new Error("released_part");
    const revision = await this.company.room("reply", async r => r.getSnapshot().room.revision);
    if (!await this.company.revise("reply", actor, this.scope.turn + "/" + part, text, revision))
      throw new Error("draft_changed");
    this.parts.set(part, text);
    return text;
  }

  private async send(through?: string) {
    const parts = [...this.parts];
    const end = through ? parts.findIndex(([key]) => key === through) + 1 : parts.length;
    if (end <= this.sent) throw new Error("missing_draft");
    const text = parts.slice(this.sent, end).map(([, value]) => value).join("\n\n");
    await this.release((this.sent ? "\n\n" : "") + text, !through || end === parts.length);
    this.sent = end;
    return text;
  }

  async invoke(call: HostToolCall): Promise<HostToolResult | undefined> {
    this.signal.throwIfAborted();
    if (this.actors.get(call.actorId) !== call.conversationId) return { isError: true, text: "actor_changed" };
    if (!Object.hasOwn(parameters, call.tool)) return;
    if (call.actorId !== this.run.lead) return { isError: true, text: "not_held" };
    const actor = call.actorId as Actor, { args } = call;
    const part = typeof args.part === "string" ? args.part : "reply";
    try {
      if (this.workflow && call.tool !== "workflow") {
        const conversationId = call.conversationId, session = this.company.session;
        await session.setWorkflow({conversationId,facts:{beatCount:await this.countBeats()}});
        const action = call.tool === "reply_release" ? "reply.release" : call.tool === "reply_edit" ? "draft.edit" : "draft.accept";
        const { obligations } = await session.listArtifacts({conversationId,limit:1});
        const missing = obligations.filter(r=>r.active && !r.satisfied && r.before?.includes(action));
        if (missing.length) return {isError:true,text:JSON.stringify({missing})};
      }
      if (call.tool === "workflow") return { text: await this.select(actor,
        typeof args.name === "string" ? args.name : this.workflow ?? "", typeof args.phase === "string" ? args.phase : undefined) };
      if (this.run.finished !== null) throw new Error("already_released");
      if (call.tool === "write_reply" && this.writer && typeof args.brief === "string") {
        const answer = await stretch(this.company, { actor: this.writer, requestId: this.run.id + "/" + call.callId,
          text: args.brief, signal: this.signal, reasoning: this.reasoning });
        this.signal.throwIfAborted();
        const text = await this.save(this.writer, part, answer.text);
        if (args.live === true) await this.send();
        return { text };
      }
      if (call.tool === "reply_edit") {
        let text = args.text;
        if (typeof text !== "string" && typeof args.old === "string" && args.old && typeof args.new === "string") {
          const pieces = this.parts.get(part)?.split(args.old);
          if (!pieces || pieces.length < 2 || (!args.all && pieces.length !== 2)) throw new Error("draft_changed");
          text = pieces.join(args.new);
        }
        if (typeof text === "string") return { text: await this.save(actor, part, text) };
      }
      if (call.tool === "reply_release") return { text: await this.send(typeof args.through === "string" ? args.through : undefined) };
      throw new Error("invalid_reply");
    } catch (error) { return { isError: true, text: error instanceof Error ? error.message : String(error) }; }
  }
}

// Follow the actual actor states. A room delivery with wake=false is a write,
// never an owed piece. Only stretches admitted after release can be owed.
async function observePieces(story: Story) {
  const { company, run, signal, turns } = story;
  const { user, turn, chat, id } = run;
  const busy = new Set<string>();
  const children = story.conversations;
  let changed = Promise.withResolvers<void>();
  const detach: (()=>void)[] = [];
  let writes = Promise.resolve();
  let failure: unknown;
  const wake = () => { changed.resolve(); changed = Promise.withResolvers<void>(); };
  const cancel = async () => {
    const activeConvs = new Set(Object.values(company.session.getSnapshot().taskGraph?.tasks ?? {}).map(t => Number(t.conversationId)));
    await Promise.all([...children].map(async ([key, child]) => {
      if (busy.has(key) || activeConvs.has(story.actors.get(key)!)) await child.abort({});
    }));
  };
  const hasWork = () => busy.size > 0 || Object.keys(company.session.getSnapshot().taskGraph?.tasks ?? {}).length > 0;
  detach.push(company.session.subscribe(wake));
  function watch(actor: string, child: import("rp-harness/client").SessionClient) {
    let cursor = Number(child.getSnapshot().view.entries.at(-1)?.id ?? 0);
    let callIndex = 0;
    let owed = false;
    const piece = id + "::" + actor;
    detach.push(child.subscribe(() => {
      const { view, status } = child.getSnapshot();
      const live = view.docs["pi.live"] as { run?: object; runFailure?: { reason: string; detail?: string } } | undefined;
      const entries = view.entries.filter(e => e.id > cursor);
      cursor = Number(entries.at(-1)?.id ?? cursor);
      const assistantMessages = entries.flatMap(e =>
        e.kind === "pi.assistant" ? (e.model ?? []).filter(m => m.role === "assistant") : [],
      );
      const last = assistantMessages.at(-1);
      const active = !!live?.run && status === "live";
      const stateChanged = busy.has(actor) !== active || (!!last && !active);
      if (!stateChanged && assistantMessages.length === 0) return;
      const now = turns.app.now();
      const recordedCalls = assistantMessages.map(msg => {
        callIndex += 1;
        const { input,cacheRead,cacheWrite,output,cost,cutShort } = callUsage(msg);
        run.usage ??= emptyUsage();
        addUsage(run.usage, {
          calls: 1,
          input,
          cacheRead,
          cacheWrite,
          output,
          ...(cost ? { cost } : {}),
        });
        return { call: callIndex, input, cacheRead, cacheWrite, output, cost, cutShort, at: msg.timestamp || now, msg };
      });
      let state: "working" | "stopped" | "failed" | "done" | undefined;
      let error: string | undefined;
      let isOwed = owed;
      if (stateChanged) {
        if (!busy.has(actor)) owed = run.released !== null && (actor === "keeper" || actor === "clerk");
        if (active) busy.add(actor); else busy.delete(actor);
        if (owed) {
          run.owed ??= new Set();
          if (active) run.owed.add(actor); else run.owed.delete(actor);
        }
        error = live?.runFailure?.detail ?? live?.runFailure?.reason ?? last?.errorMessage;
        state = active ? "working" : signal.aborted || last?.stopReason === "aborted" ? "stopped" : error ? "failed" : "done";
        isOwed = owed;
      }
      writes = writes.then(() => turns.writes.run(async db => {
        if (recordedCalls.length) {
          const scope = traceKey(db).args[0] ?? "";
          for (const rec of recordedCalls) {
            await keepCall(db, { user, chat, turn, run: id, actor }, rec.msg, rec.call, now);
            await db.run(
              `INSERT INTO turn_ledger_call("user", turn, run, agent, call, calls, input, cache_read, cache_write, output, reasoning, image_output, cost, estimated, cut_short, ms, at, trace_scope)
                VALUES ($1, $2, $3, $4, $5, 1, $6, $7, $8, $9, NULL, NULL, $10, NULL, $11, 0, $12, $13)
                ON CONFLICT ("user", run, agent, call, trace_scope) DO UPDATE SET
                  calls = EXCLUDED.calls, input = EXCLUDED.input, cache_read = EXCLUDED.cache_read, cache_write = EXCLUDED.cache_write,
                  output = EXCLUDED.output, cost = EXCLUDED.cost, cut_short = EXCLUDED.cut_short, at = EXCLUDED.at`,
              [user, turn, id, actor, rec.call, rec.input, rec.cacheRead, rec.cacheWrite, rec.output,
                rec.cost ? JSON.stringify(rec.cost) : null, rec.cutShort, rec.at, scope],
            );
          }
          await turns.runs.put(db, run);
        }
        if (!state) return;
        const pieceScope = traceKey(db).args[0] ?? "";
        await db.run(
          `INSERT INTO turn_ledger_piece("user", turn, id, run, agent, definition, key, operation, owed, state, started, ended, error, trace_scope)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'stretch', $8, $9, $10, $11, $12, $13)
           ON CONFLICT ("user", run, agent, trace_scope) DO UPDATE SET state = EXCLUDED.state, ended = EXCLUDED.ended, error = EXCLUDED.error, owed = EXCLUDED.owed`,
          [user, turn, piece, id, actor, actor.split(":")[0], actor, Number(isOwed), state, now, active ? null : now, error ?? null, pieceScope],
        );
        if (!isOwed) return;
        await db.run(
          'INSERT INTO turn_ledger_owed("user", turn, chat, item, lane, created) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT ("user", turn, item) DO NOTHING',
          [user, turn, chat, actor, actor, now],
        );
        if (state === "done") await db.run(
          `INSERT INTO turn_ledger_owed_close("user", turn, item, closing_turn, closing_piece, closing_run, closing_agent, at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT ("user", turn, item, closing_turn) DO NOTHING`,
          [user, turn, actor, turn, piece, id, actor, now],
        );
        if (state === "failed") await db.run(
          `INSERT INTO turn_ledger_meta("user", turn, kind, key, value) VALUES ($1, $2, 'owed_failed', $3, $4)
           ON CONFLICT ("user", turn, kind, key) DO UPDATE SET value = EXCLUDED.value`,
          [user, turn, actor, error ?? state],
        );
      }, "recording the state of a company stretch")).catch(error => { failure = error; });
      wake();
    }));
  }
  await Promise.all([...story.actors].map(async ([id, conversationId]) => {
    const child = await company.session.openChild(conversationId);
    children.set(id, child);
    watch(id, child);
  }));
  let cancelling: Promise<void> | undefined;
  function stop() { cancelling ??= cancel(); wake(); }
  signal.addEventListener("abort", stop, { once: true });
  return async (abort: boolean) => {
    try {
      if (abort || signal.aborted) stop();
      // The lead and woken actors arrive over distinct Chord subscriptions.
      // Drain already-issued notifications before accepting an idle snapshot.
      while (!cancelling) {
        await company.session.ping({});
        if (!hasWork() || cancelling) break;
        await changed.promise;
      }
      await cancelling;
      for (const remove of detach) remove();
      await writes;
      if (failure) throw failure;
      for (const [actor, child] of children) {
        const entryId = child.getSnapshot().view.entries.at(-1)?.id;
        if (entryId) story.points.set(actor, { conversationId: story.actors.get(actor)!, entryId });
      }
    } finally {
      signal.removeEventListener("abort", stop);
      await Promise.all([...children.values()].map(child => child.close()));
    }
  };
}
