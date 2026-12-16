// Live §5.1, §5.6. Resolve against the displayed cut. Never use a row,
// a display timestamp or a session name as evidence of a current execution.
import { commandWords as words } from "./command-words";
import { samePath, sourceId } from "./read";
import type { ControlSource } from "./command-source";
import type { BoardChoice, BoardRun } from "../../shared/board";
import type { Choice, Decision, Focus, Observation } from "./command-types";

type Run = { kind: "run"; press: Observation; held: boolean };
export type Target = Choice | Decision | Run;
export type ModelTarget = Extract<Choice, { kind: "agent" }>;
export type Recipient = Extract<Choice, { kind: "session" | "window" | "job" | "lead" }>;
export type HoldTarget = Run | Extract<Choice, { kind: "lane" | "session" }>;
export type StopTarget = Extract<Choice, { stop?: unknown }>;

export function one<T>(values: readonly T[]): T | undefined {
  if (values.length === 1) return values[0];
}

export function address(t: Target) {
  switch (t.kind) {
    case "session": return "@" + t.key;
    case "window": return "#" + encodeURIComponent(t.name);
    case "lane": return "lane:" + t.lane;
    case "job": return words.job + " " + t.job;
    case "lead": return words.lead + " " + t.agent;
    case "agent": return t.agent;
    case "threshold": return words.job + " " + t.job + " · " + t.id;
    case "approval": return t.tool + " · " + t.id;
    case "player": return t.agent + " · " + t.call;
    default: return t.kind + " " + t.press.run;
  }
}
// Check duplicates before discarding stale or invalid variants. A second
// revision of the same slot is not permission to pick the first one.
function slot(t: BoardChoice | Target) {
  const key = "id" in t ? t.id : "key" in t ? t.key : t.kind === "agent" ? t.agent :
    t.kind === "window" ? t.name : t.kind === "lane" ? t.lane : null;
  return JSON.stringify([t.press.run, t.press.generation, t.kind, key]);
}

export function identity(t: Target) {
  const p = t.press;
  return JSON.stringify([slot(t), p.chat, p.epoch, p.turn, p.attempt, p.sessionIncarnation, p.rev,
    t.kind === "talk" ? t.session : null, "job" in t ? t.job : null, "agent" in t ? t.agent : null,
    "questionRev" in t ? t.questionRev : null, "call" in t ? t.call : null]);
}

function matches(h: BoardRun, p: Observation) {
  return h.run === p.run && h.generation === p.generation && h.path.epoch === p.epoch &&
    h.scope.turn === p.turn && h.path.turn === p.turn;
}

const present = (s?: string) => typeof s === "string" && !!s.trim();

function member(h: BoardRun, agent: string, p: Observation, choices: readonly BoardChoice[]) {
  const actor = one(h.agents?.filter(a => a.id === agent) ?? []);
  if (!actor || !present(agent)) return false;
  if (!actor.key) return true;
  if (!present(p.sessionIncarnation)) return false;
  // The issuer may not offer a standing control for this member. If it
  // does, both observations must identify the very same incarnation.
  const sessions = choices.filter(c => c.kind === "session" && !c.idle && c.key === actor.key &&
    c.press.run === p.run && c.press.generation === p.generation);
  return !sessions.length || one(sessions)?.press.sessionIncarnation === p.sessionIncarnation;
}

function choice(t: BoardChoice, h: BoardRun, all: readonly BoardChoice[]): Choice | undefined {
  const p = t.press;
  if (t.kind !== "agent" && p.attempt !== h.path.attempt) return;
  if (t.kind === "talk") {
    if (h.what !== "talk" || p.turn !== undefined || p.sessionIncarnation !== undefined) return;
    const target = { ...t, kind: t.kind, session: h.scope.session };
    return safeStop(target) ? target : undefined;
  }
  if (h.state !== "active") return;
  if (t.kind === "turn") {
    const target = { ...t, kind: t.kind };
    return p.chat && p.turn && h.what === "turn" && safeStop(target) ? target : undefined;
  }
  switch (t.kind) {
    case "session": case "stretch": {
      if (!p.chat || !present(p.sessionIncarnation) || !present(t.key) || t.key === "player") return;
      const work = one(h.sessions?.filter(s => s.key === t.key) ?? []);
      if (!work || !present(work.agent)) return;
      if (t.kind === "stretch") return h.what === "stretch" && safeStop(t) ? t : undefined;
      if (t.idle || t.stop && (!!t.lead !== !!t.stop.lead || !safeStop(t))) return;
      if (t.stop?.lead) {
        const turn = one(all.filter(c => c.kind === "turn" && c.press.run === p.run && c.press.generation === p.generation));
        if (!turn || turn.kind !== "turn" || turn.press.rev !== p.rev || turn.press.sessionIncarnation !== p.sessionIncarnation ||
            !matches(h, turn.press) || turn.press.attempt !== p.attempt || JSON.stringify(t.stop) !== JSON.stringify(turn.stop)) return;
      }
      return t;
    }
    case "lane": return p.chat && present(t.lane) && (!t.stop || safeStop(t)) ? t : undefined;
    case "window": return p.chat && present(t.name) && !t.name.startsWith("@") && t.name.isWellFormed() ? t : undefined;
    case "lead": return !p.sessionIncarnation && p.chat && p.turn && h.what === "turn" &&
      one(h.agents?.filter(a => a.id === t.agent) ?? []) ? t : undefined;
    case "agent": return typeof p.attempt === "string" && p.attempt !== h.path.attempt && /^[0-9a-f]{64}$/.test(p.attempt)
      && member(h, t.agent, p, all) && (t.retry !== "now" || h.held === false)
      && (t.retry !== "again" || present(p.sessionIncarnation)) ? t : undefined;
    case "job": return h.what === "job" && t.job === h.run ? t : undefined;
  }
}

function decision(d: Decision, h: BoardRun, all: readonly BoardChoice[]) {
  if (h.state !== "active" || !present(d.id) || !Number.isSafeInteger(d.at) || d.press.attempt !== h.path.attempt ||
      !Number.isFinite(new Date(d.at).getTime()) || typeof d.text !== "string") return false;
  if (d.kind === "threshold") {
    const job = one(all.filter(t => t.kind === "job" && t.job === d.job && t.press.run === h.run));
    return h.what === "job" && d.job === h.run && present(d.questionRev) && job && matches(h, job.press)
      && job.press.chat === d.press.chat && job.press.rev === d.press.rev && job.press.attempt === d.press.attempt;
  }
  if (!present(d.call) || !member(h, d.agent, d.press, all)) return false;
  if (d.kind === "approval") return (h.what === "job" ? d.job === h.run : !d.job && !!d.press.chat)
    && present(d.tool) && present(d.lane) && typeof d.args === "string";
  const q = one(h.asking?.filter(a => a.id === d.id) ?? []);
  return q && q.agent.id === d.agent && q.call === d.call && q.rev === d.press.rev && q.at === d.at &&
    q.size === d.text.length && (q.preview === undefined || d.text.startsWith(q.preview)) &&
    JSON.stringify(q.attach) === JSON.stringify(d.attach) && (!d.attach || d.attach.every(present) && new Set(d.attach).size === d.attach.length);
}

export function menuOf(s: ControlSource, now: number, blocked = false) {
  const page = !blocked && s.current(now) ? s.page : undefined;
  const byRun = new Map<string, BoardRun | undefined>();
  const key = (r: BoardRun) => JSON.stringify([r.run, r.generation]);
  for (const r of page?.runs ?? []) byRun.set(key(r), byRun.has(key(r)) ? undefined : r);
  const heads = (page ? s.board.heads : []).filter(h => h.source === "live" && h.ended === undefined &&
    (h.active && h.state === "active" || !h.active && h.state === "parked" && h.what === "talk") &&
    present(h.run) && present(h.generation) && present(h.scope.session) && present(h.path.attempt) &&
    h.path.turn === h.scope.turn && (s.chat !== null || (h.what === "job" && !h.scope.turn)) &&
    byRun.has(key(h)))
    .filter(h => {
      const r = byRun.get(key(h));
      return r && sourceId(r) === h.id && samePath(r.path, h.path) && r.liveRev === h.liveRev &&
        r.source === h.source && r.state === h.state && r.ended === h.ended && r.what === h.what;
    })
    .map(h => ({ ...h, scope: { ...h.scope }, path: { ...h.path } }));
  const visible = new Map(heads.map(h => [key(h), h]));
  const head = (p: Observation) => {
    const h = visible.get(JSON.stringify([p.run, p.generation]));
    return h && matches(h, p) ? h : undefined;
  };
  const fresh = (t: BoardChoice | Decision) => t.press.chat === s.chat && t.press.epoch === page?.epoch &&
    present(t.press.rev) && present(t.press.generation) && (t.press.sessionIncarnation === undefined || present(t.press.sessionIncarnation)) &&
    (t.expires === undefined || Number.isSafeInteger(t.expires) && now < t.expires);
  const offered = page?.choices ?? [];
  const waiting = page?.waiting?.items ?? [];
  const counts = new Map<string, number>();
  for (const item of [...offered, ...waiting]) {
    const key = slot(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const choices: Choice[] = [];
  const eligible = offered.filter(t => counts.get(slot(t)) === 1 && fresh(t));
  for (const t of eligible) {
    const { press: p } = t;
    if (t.kind === "session" && t.idle) {
      if (s.chat && p.run === undefined && p.turn === undefined && p.attempt === undefined && present(p.sessionIncarnation)
        && present(t.key) && t.key !== "player" && !t.stop && !t.lead) choices.push(structuredClone(t));
      continue;
    }
    const h = head(p);
    const valid = h && choice(t, h, eligible);
    if (valid) choices.push(structuredClone(valid));
  }
  const runs: Run[] = [];
  for (const h of heads) {
    // Run hold has no BoardChoice variant. Its authenticated projection is
    // the exact liveRev + holds pair and the corresponding folded command.
    if (!h.active || !present(h.liveRev) || !h.holds || h.held !== !!h.holds.length ||
      !choices.some(t => matches(h, t.press))) continue;
    const held = h.holds.includes("run");
    const command = one(h.commands.filter(c => c.kind === "run" && c.action === (held ? "resume" : "pause")));
    if (command && command.press.rev === h.liveRev && matches(h, command.press) && command.press.chat === s.chat &&
      command.press.attempt === h.path.attempt) runs.push({ kind: "run", press: { ...command.press }, held });
  }
  const decisions: Decision[] = [];
  for (const d of waiting) {
    if (counts.get(slot(d)) !== 1 || !fresh(d)) continue;
    const h = head(d.press);
    if (h && decision(d, h, choices)) decisions.push(structuredClone(d));
  }
  decisions.sort((a, b) => a.at - b.at);
  const all: Target[] = [...choices, ...decisions, ...runs];
  const unique = new Map(all.map(t => [slot(t), t]));
  const recipients = choices.filter((t): t is Recipient => t.kind === "session" || t.kind === "window"
    || t.kind === "job" || t.kind === "lead");
  const same = (t: Target, f: Focus | null) => !f || (t.press.run === f.run && t.press.generation === f.generation);
  const agentOf = (f: Focus) => one(one(heads.filter(h => h.run === f.run && h.generation === f.generation))?.agents?.filter(
    a => f.agent ? a.id === f.agent : !!f.key && a.key === f.key) ?? []);
  const session = (f: Focus | null, key = f?.key ?? (f && agentOf(f)?.key)) =>
    one(choices.filter(t => t.kind === "session" && t.key === key && same(t, f)));
  const lane = (f: Focus | null, name = f?.lane ?? (f && agentOf(f)?.agentLane)) =>
    one(choices.filter(t => t.kind === "lane" && t.lane === name && same(t, f)));
  function model(f: Focus | null, key?: string) {
    return one(choices.filter((t): t is ModelTarget => t.kind === "agent" && same(t, f) &&
      !!head(t.press)?.agents?.some(a => a.id === t.agent && (key ? a.key === key : f && agentOf(f)?.id === t.agent))));
  }
  function recipient(f: Focus | null) {
    const candidates = recipients.filter(t => same(t, f));
    if (f?.window) return one(candidates.filter(t => t.kind === "window" && t.name === f.window));
    if (f?.key || f?.agent) {
      const agent = agentOf(f);
      if (f.agent && (!agent || (f.key && agent.key !== f.key))) return;
      return one(candidates.filter(t => t.kind === "session" && t.key === (f.key ?? agent?.key)
        || t.kind === "lead" && t.agent === agent?.id || t.kind === "job" && s.chat === null));
    }
    const authors = candidates.filter(t => (t.kind === "lead" || (t.kind === "session" && !t.idle)) &&
      head(t.press)?.agents?.some(a => (t.kind === "lead" ? a.id === t.agent : a.key === t.key) && a.definition === "author"));
    if (authors.length) return one(authors);
    return one(candidates.filter(t => t.kind === "session" ? t.lead : t.kind === "lead" || t.kind === "job"));
  }
  const uniqueRun = (f: Focus | null) => one(heads.filter(h => !f || (h.run === f.run && h.generation === f.generation)));
  const run = (f: Focus | null) => uniqueRun(f) && one(runs.filter(t => same(t, f)));
  const stop = (f: Focus | null) => uniqueRun(f) && one(choices.filter((t): t is StopTarget =>
    (t.kind === "turn" || t.kind === "job" || t.kind === "stretch" || t.kind === "talk") && same(t, f)));
  return { heads, choices, decisions, recipients, head, session, lane, model, recipient, run, stop,
    current(t: Target) {
      const candidate = unique.get(slot(t));
      return candidate && identity(candidate) === identity(t) ? candidate : undefined;
    } };
}

export function safeStop(t: StopTarget) {
  const impact = t.stop;
  if (!impact?.affected?.length || !impact.survivors || !t.press.run) return false;
  const members = [...impact.affected, ...impact.survivors];
  if (!members.every(present) || new Set(members).size !== members.length) return false;
  if (t.kind === "talk" || t.kind === "job") return impact.lead === null && !impact.survivors.length &&
    impact.affected.length === 1 && impact.affected[0] === (t.kind === "talk" ? t.session : t.job);
  if (impact.lead === null) return t.kind !== "turn" && !(t.kind === "session" && t.lead);
  return !!impact.lead && !!t.press.turn && impact.lead.turn === t.press.turn && impact.lead.run === t.press.run;
}
