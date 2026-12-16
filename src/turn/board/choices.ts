// §5.1. A visible destination is an observation, never an owner intent.
// Project only named fields. The command issuer still compares the entire
// selection and the actual operation under its writer at the press.
import type { AgentRef, LiveSelection, LiveSelector, RunOnChange, TrustedRunScope, WaitRecord } from "rp-harness/contract";
import type { App } from "../../app";
import type { BoardActivity, BoardChoice, BoardDecision, BoardImpact, BoardPress } from "../../shared/board";
import { isRecord } from "../../shared/json";
import { nonblank } from "../evidence/journal";
import { digest, same } from "../evidence/scope";
import type { BoardLimits, BoardProjection } from "./binding";
import type { BoardCut, RunObservation } from "./observations";

type Keep = (check: () => boolean) => void;
type Deadline = { expires?: number };
const named = (name: string) => nonblank(name) && name.isWellFormed();
function visible({ id, definition, key, agentLane, tier, plays, parent, job }: AgentRef) {
  return { id, definition, key, agentLane, tier, plays, parent, job };
}

function reason(r: WaitRecord["reason"]): WaitRecord["reason"] {
  switch (r.on) {
    case "answer": return { on: r.on, call: r.call, tool: r.tool, from: [...r.from] };
    case "approval": return { on: r.on, call: r.call, id: r.id };
    case "carry": return { on: r.on, root: r.root, done: r.done, of: r.of, bytes: r.bytes };
    case "join": return { on: r.on, join: r.join, pieces: [...r.pieces] };
    case "player": return { on: r.on, call: r.call, question: r.question };
    case "hold": return { on: r.on, reason: r.reason };
    case "held": case "place": case "taken-up": return { on: r.on };
  }
}

// A missing wait projection cannot certify an empty queue. A player or
// approval wait must also match a visible, current decision on this page.
function waits(result: BoardProjection, facts: RunObservation, actors: LiveSelection[], decisions: BoardDecision[]) {
  const { waiting, run, scope } = facts;
  if (!waiting?.records || !waiting.player || !waiting.approvals || !facts.complete) return;
  const list: NonNullable<BoardProjection["waits"]> = [];
  const ids = new Set<string>();
  for (const w of waiting.records) {
    const { id, since, ended, rev, agent, reason: r } = w;
    if (!named(id) || !named(rev) || ids.has(id) || w.run !== run || w.what !== result.what
      || !same(w.scope, { user: scope.user, session: scope.session, chat: scope.chat, turn: scope.turn })
      || !Number.isSafeInteger(since) || ended !== undefined && (!Number.isSafeInteger(ended) || ended < since)
      || agent && !actors.some(m => same(m.agent, agent))) return;
    ids.add(id);
    if (ended === undefined && (r.on === "player" || r.on === "approval")
      && !decisions.some(d => d.kind === r.on && d.agent === agent?.id && d.call === r.call
        && d.id === (r.on === "player" ? r.question : r.id))) return;
    list.push({ id, since, ended, rev, agent: agent && visible(agent), reason: reason(r) });
  }
  const summary: NonNullable<BoardActivity["waiting"]> = { count: 0 };
  const seen = new Set<string>();
  for (const d of decisions) {
    const agent = d.kind === "threshold" ? actors.find(a => a.kind === "job")?.agent.id : d.agent;
    const key = digest([d.kind, d.id]);
    if (!agent || !Number.isSafeInteger(d.at) || seen.has(key)) return;
    seen.add(key);
    summary.count++;
    if (!summary.oldest || d.at < summary.oldest.at) summary.oldest = { kind: d.kind, id: d.id, at: d.at, agent };
  }
  result.waits = list;
  result.activity = { ...result.activity, waiting: summary };
  if (result.live) result.live.asking ??= [];
}

function model(on?: RunOnChange) {
  if (!on) return;
  const { connection, model, effort } = on;
  return { connection, model, effort };
}

export function idleChoices(cut: BoardCut, scope: TrustedRunScope, limits: BoardLimits, fresh: (item: Deadline) => boolean) {
  const choices: BoardChoice[] = [];
  const { chat, generation, path: { epoch } } = scope;
  const idle = cut.idle;
  if (!chat || !idle) return;
  let budget = limits.boardReadBytes / 4;
  const keys = idle.map(item => item.key);
  if (new Set(keys).size !== idle.length) return;
  for (const item of idle) {
    const { key, incarnation, rev, held, expires } = item;
    if (!fresh(item) || ![key, incarnation, rev].every(named) || key === "player") continue;
    const choice: BoardChoice = { kind: "session", key, idle: true, held, expires, press: { chat, generation, epoch, rev, sessionIncarnation: incarnation } };
    budget -= Buffer.byteLength(JSON.stringify(choice)) + 1;
    if (budget < 0 || choices.length >= limits.boardReadRows) break;
    choices.push(choice);
  }
  return choices;
}

// Same roots as the Stop transaction. Only owner edges carry Stop to a
// descendant. Incomplete membership cannot prove even a negative lead.
function impact(facts: RunObservation, roots: LiveSelection[], adapter: boolean): BoardImpact | undefined {
  if (!facts.complete || !roots.length || roots.some(m => m.kind === "job" || m.kind === "talk")) return;
  const affected = new Set(roots);
  const children = new Map<string, LiveSelection[]>();
  for (const member of facts.members) {
    if (!member.ownedBy || member.kind !== "helper" && member.kind !== "stretch") continue;
    const list = children.get(member.ownedBy) ?? [];
    list.push(member);
    children.set(member.ownedBy, list);
  }
  for (const member of affected) for (const child of children.get(member.id) ?? []) affected.add(child);
  const leads = roots.filter(m => m.kind === "lead");
  const lead = leads[0];
  if (lead && (!adapter || leads.length !== 1 || !lead.tag || lead.tag !== facts.scope.turn || lead.run !== facts.run
    || !facts.turn || (lead.agent.key ?? lead.agent.definition) !== facts.turn.lead.key)) return;
  return { affected: [...affected].map(m => m.id), survivors: facts.members.filter(m => !affected.has(m)).map(m => m.id),
    lead: lead?.tag ? { run: lead.run, turn: lead.tag } : null };
}

export function controls(app: Pick<App, "db">, limits: BoardLimits, facts: RunObservation,
  info: BoardProjection, waitingRev: string | undefined, fresh: (item: Deadline) => boolean,
  keep: Keep, active: (selector: LiveSelector) => boolean, adapter: boolean, talkRev?: string): BoardProjection {
  const { members, scope, run, waiting } = facts;
  const { user, session, chat, turn, generation, path: { epoch, attempt } } = scope;
  const { live, what } = info;
  if (!live) return info;
  const { boardReadRows: rows, boardReadBytes: bytes } = limits;
  const over = { ...info, omitted: "oversize" } satisfies BoardProjection;
  let count = 0;
  for (const list of [members, facts.agents, facts.sessions, facts.lanes, facts.windows, facts.runHold?.holds,
    waiting?.player, waiting?.approvals, waiting?.records]) {
    count += list?.length ?? 0;
    if (count > rows) return over;
  }
  for (const q of waiting?.player ?? []) if ((count += q.attach?.length ?? 0) > rows) return over;
  for (const { reason } of waiting?.records ?? []) {
    count += reason.on === "join" ? reason.pieces.length : reason.on === "answer" ? reason.from.length : 0;
    if (count > rows) return over;
  }
  const sourceBytes = Buffer.byteLength(JSON.stringify(facts));
  if (sourceBytes > bytes) return over;
  let remaining = bytes - sourceBytes;
  const ids = new Set<string>(), actors = new Set<string>();
  const local: LiveSelection[] = [];
  for (const m of members) {
    const key = digest([m.run, m.agent.id]);
    if (!named(m.id) || !named(m.run) || !named(m.agent.id) || !named(m.agent.definition) || ids.has(m.id) || actors.has(key)
      || m.scope.user !== user || m.scope.chat !== chat || m.generation !== generation
      || m.agent.key && !nonblank(m.incarnation) || m.tag && m.tag !== m.scope.turn
      || m.agent.job && m.job !== m.agent.job || m.kind === "job" && m.job !== m.run) return info;
    ids.add(m.id);
    actors.add(key);
    if (m.run === run) {
      if (m.scope.session !== session || m.scope.turn !== turn) return info;
      local.push(m);
    }
  }
  if (facts.complete && members.some(m => m.ownedBy && !ids.has(m.ownedBy))) return info;
  const press = (rev: string, sessionIncarnation?: string): BoardPress =>
    ({ chat: chat ?? null, run, turn, generation, epoch, attempt, sessionIncarnation, rev });
  const choices: BoardChoice[] = [], decisions: BoardDecision[] = [];
  const view: NonNullable<BoardProjection["live"]> = { ...live };
  const result: BoardProjection = { ...info, choices, decisions, live: view };
  let output = bytes;
  function add(choice: BoardChoice) {
    output -= Buffer.byteLength(JSON.stringify(choice)) + 1;
    if (output >= 0) choices.push(choice);
  }
  if (what === "talk" && !turn && facts.talk && named(facts.talk.rev) && talkRev === facts.talk.rev && fresh(facts.talk) && facts.complete
    && (facts.state === "parked" ? !members.length : members.length === 1 && local[0]?.kind === "talk" && !local[0].job && !local[0].agent.job)) {
    add({ kind: "talk", press: press(talkRev), expires: facts.talk.expires,
      stop: { affected: [session], survivors: [], lead: null } });
  }
  if (facts.state === "parked") return choices.length ? result : info;
  if (!local.length) return info;
  if (facts.complete) {
    view.agents = local.map(m => visible(m.agent));
    const lanes = new Map<string | null, number>();
    for (const { agent, kind } of local) {
      const lane = agent.agentLane ?? null;
      if (lane || kind !== "lead") lanes.set(lane, (lanes.get(lane) ?? 0) + 1);
    }
    result.activity = { ...result.activity, lanes: [...lanes].map(([lane, count]) => ({ lane, count })) };
  }
  const hold = facts.runHold;
  if (hold && named(hold.rev) && facts.complete) {
    view.rev = hold.rev;
    view.holds = [...hold.holds];
    view.held = hold.holds.length > 0;
  }
  const current = local.filter(m => !turn || m.tag === turn);
  const turnStop = adapter && turn && facts.turn && fresh(facts.turn) ? impact(facts, current, adapter) : undefined;
  // A standing lead has a stretch head. The same confirmed turn Stop
  // requires the adapter, its unique lead and the exact session observed.
  if (chat && turn && facts.turn && named(facts.turn.rev) && turnStop?.lead) {
    const lead = current.find(m => m.kind === "lead");
    const standing = facts.turn.lead.standing;
    if (lead && (what === "turn" || what === "stretch" && standing)
      && (!standing || lead.agent.key === facts.turn.lead.key && lead.incarnation)) {
      const pin = press(facts.turn.rev, standing ? lead.incarnation : undefined);
      add({ kind: "turn", press: pin, stop: turnStop, expires: facts.turn.expires });
      if (!standing) add({ kind: "lead", press: pin, agent: lead.agent.id, expires: facts.turn.expires });
    }
  }
  if (chat) for (const s of facts.sessions ?? []) {
    const { key, incarnation, rev, held, work, expires } = s;
    if (output < 0) return over;
    const selected = current.filter(m => m.agent.key === key && m.incarnation === incarnation
      && (m.kind === "lead" || m.kind === "stretch"));
    const member = selected[0];
    if (key === "player" || ![rev, key, incarnation].every(named) || !fresh(s) || !member || selected.length !== 1
      || work.agent !== member.agent.id || work.key !== key || work.agentLane !== member.agent.agentLane) continue;
    if (!active({ kind: "session", chat, id: key, incarnation })) continue;
    if (member.kind === "lead" && (!facts.turn?.lead.standing || facts.turn.lead.key !== key)) continue;
    const { agent, agentLane, tier, state, stretch, since } = work;
    (view.sessions ??= []).push({ key, agent, agentLane, tier, state, stretch, since });
    const lead = member.kind === "lead";
    const stop = !s.stop ? undefined : lead ? facts.turn?.rev === rev ? turnStop : undefined
      : member.kind === "stretch" ? impact(facts, selected, adapter) : undefined;
    const pin = press(rev, incarnation);
    add({ kind: "session", press: pin, expires, key, idle: false, lead, held, stop });
    if (what === "stretch" && stop) add({ kind: "stretch", press: pin, expires, key, stop });
  }
  if (chat) for (const item of facts.lanes ?? []) {
    if (output < 0) return over;
    const { rev, lane, held, expires } = item;
    const roots = current.filter(m => m.agent.agentLane === lane && (m.kind === "lead" || m.kind === "stretch"));
    if (!named(rev) || !named(lane) || !fresh(item) || !local.some(m => m.agent.agentLane === lane)) continue;
    if (!active({ kind: "lane", chat, id: lane })) continue;
    const stop = item.stop ? impact(facts, roots, adapter) : undefined;
    add({ kind: "lane", press: press(rev, stop?.lead ? roots.find(m => m.kind === "lead")?.incarnation : undefined), lane, held, stop, expires });
  }
  if (chat) for (const item of facts.windows ?? []) {
    if (named(item.name) && named(item.rev) && fresh(item) && !item.name.startsWith("@"))
      add({ kind: "window", press: press(item.rev), name: item.name, expires: item.expires });
  }
  if (attempt && facts.complete) for (const a of facts.agents ?? []) {
    const member = local.find(m => m.agent.id === a.agent);
    if (!member || !fresh(a) || !named(a.rev) || !/^[0-9a-f]{64}$/.test(a.attempt)) continue;
    const retry = a.retry === "now" && view.held === false ? "now"
      : a.retry === "again" && member.incarnation ? "again" : undefined;
    add({ kind: "agent", press: { ...press(a.rev, member.incarnation), attempt: a.attempt },
      agent: a.agent, expires: a.expires, retry, change: a.change, character: member.agent.plays,
      current: model(a.current), pending: model(a.pending), applied: model(a.applied) });
  }
  const job = facts.job;
  let threshold = false;
  if (what === "job") {
    if (!job || !fresh(job) || !named(job.target.rev) || !active({ kind: "job", id: run, generation })
      || !same(job.target, { job: run, run, generation, rev: job.target.rev })) return info;
    const budget = remaining;
    const load = () => {
      const row = app.db.query<{ value: string }, [string, string, number]>(
        "SELECT value FROM job WHERE user=? AND id=? AND octet_length(value)<=? AND state IN ('running','held','asking') AND json_valid(value) AND json_extract(value,'$.state')=state"
      ).get(user, run, budget);
      const value: unknown = row && JSON.parse(row.value);
      if (row && isRecord(value) && value.id === run && same(value.scope, { user, session, chat, turn })
        && digest(value) === job.stamp && same(value.target, job.target)) return { value, size: Buffer.byteLength(row.value) };
    };
    const loaded = load();
    if (!loaded) return info;
    const { value: record, size } = loaded;
    remaining -= size;
    keep(() => !!load());
    const pin = press(job.target.rev);
    const stop = job.stop && facts.complete && local.some(m => m.kind === "job" && m.job === run)
      ? { affected: [run], survivors: [], lead: null } : undefined;
    if (!job.approvalOnly) add({ kind: "job", press: pin, expires: job.expires, job: run, stop });
    const q = waiting?.threshold;
    threshold = record.state === "asking";
    if (waitingRev && waiting?.rev === waitingRev && q && fresh(q) && record.state === "asking" && isRecord(record.asks)
      && same(record.asks.target, q.target) && q.threshold === record.asks.at && q.spent === record.asks.tokens
      && named(q.target.question) && named(q.target.questionRev) && same(q.target, {
        ...job.target, question: q.target.question, questionRev: q.target.questionRev,
      })) decisions.push({ kind: "threshold", press: pin, expires: q.expires, job: run, text: q.text,
        id: q.target.question, questionRev: q.target.questionRev, at: q.at, threshold: q.threshold, spent: q.spent });
  }
  if (output < 0 || choices.length > rows) return over;
  if (!waitingRev || waiting?.rev !== waitingRev) return result;
  for (const q of waiting.player ?? []) {
    const member = local.find(m => same(m.agent, q.agent));
    if (!member || q.run !== run || q.state !== "open" || ![q.id, q.call, q.rev].every(named) || !fresh(q)
      || q.attach?.some(id => !named(id)) || waiting.player?.filter(item => item.id === q.id).length !== 1) continue;
    const { id, call, text, at, rev, attach, expires } = q;
    (view.asking ??= []).push({ id, run, agent: visible(q.agent), call, text, at, rev, attach, state: "open" });
    decisions.push({ kind: "player", press: press(rev, member.incarnation), id, call, text, at, agent: q.agent.id, attach, expires });
  }
  for (const item of waiting.approvals ?? []) {
    const { target: t, job, expires, at, text, summary } = item;
    const member = local.find(m => m.agent.id === t.agent);
    if (!member || !fresh(item) || t.run !== run || t.generation !== generation || job !== (what === "job" ? run : undefined)
      || (!chat && !job) || ![t.id, t.callId, t.lane, t.tool, t.rev].every(named)) continue;
    const budget = remaining;
    const load = () => {
      return app.db.query<{ args: string; size: number }, (string | number | null)[]>(`
        SELECT args, octet_length(args)+octet_length(agent) AS size FROM approval WHERE user=? AND id=? AND state='waiting' AND chat=? AND turn IS ? AND job IS ?
          AND asked=? AND call=? AND tool=? AND lane=? AND octet_length(args)+octet_length(agent)<=?
          AND json_valid(agent) AND json_extract(agent,'$.id')=? AND json_valid(args)
      `).get(user, t.id, chat ?? "", turn ?? null, job ?? null, at, t.callId, t.tool, t.lane, budget, t.agent);
    };
    const row = load();
    if (!row) continue;
    remaining -= row.size;
    if (t.argsDigest !== digest(JSON.parse(row.args))) continue;
    keep(() => load()?.args === row.args);
    decisions.push({ kind: "approval", press: press(t.rev, member.incarnation), expires, id: t.id, agent: t.agent,
      call: t.callId, tool: t.tool, lane: t.lane, args: summary, job, at, text });
  }
  // Only certify the count (including zero) when every current item was
  // resolved. A failed digest or missing threshold is not an empty queue.
  const expected = (waiting.player?.filter(fresh).length ?? 0) + (waiting.approvals?.filter(fresh).length ?? 0)
    + Number(threshold || !!waiting.threshold);
  if (decisions.length === expected) waits(result, facts, local, decisions);
  return decisions.length + choices.length > rows || Buffer.byteLength(JSON.stringify(result)) > bytes ? over : result;
}
