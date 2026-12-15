// Live §5.1, §5.6. Resolve against the displayed cut. Never use a row,
// a display timestamp or a session name as evidence of a current execution.
import { commandWords as words } from "./command-words";
import type { BoardRun } from "../../shared/board";
import type { Choice, CommandSource, Decision, Focus, Observation } from "./command-types";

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
export function identity(t: Target) {
  const p = t.press;
  return JSON.stringify([p.chat, p.epoch, p.generation, p.run, p.turn, p.attempt, p.sessionIncarnation,
    p.rev, t.kind, address(t), "job" in t ? t.job : null, "id" in t ? t.id : null, "key" in t ? t.key : null,
    "questionRev" in t ? t.questionRev : null, "call" in t ? [t.agent, t.call] : null]);
}

function matches(h: BoardRun, p: Observation) {
  return h.run === p.run && h.generation === p.generation && h.path.epoch === p.epoch &&
    h.path.attempt === p.attempt && h.scope.turn === p.turn && h.path.turn === p.turn;
}

function valid(t: Choice, head: BoardRun) {
  const p = t.press;
  switch (t.kind) {
    case "session": return !!p.chat && !!p.sessionIncarnation?.trim() && !!t.key.trim() && t.key !== "player";
    case "lane": return !!p.chat && !!t.lane.trim();
    case "window": return !!p.chat && !!t.name.trim() && t.name.isWellFormed();
    case "lead": return !p.sessionIncarnation && !!p.chat && !!p.turn && head.what === "turn" && !!one(head.agents?.filter(a => a.id === t.agent) ?? []);
    case "agent": return !!p.attempt && !!one(head.agents?.filter(a => a.id === t.agent) ?? []);
    case "turn": return !!p.chat && !!p.turn && head.what === "turn";
    case "talk": return head.what === "talk" && !!head.scope.session;
    case "job": return head.what === "job" && !!t.job.trim();
    case "stretch": return !!p.chat && head.what === "stretch" && !!p.sessionIncarnation && head.sessions?.some(s => s.key === t.key);
  }
}

function observed(h: BoardRun, rev: string): Observation {
  return { chat: h.scope.chat ?? null, run: h.run, generation: h.generation, rev,
    epoch: h.path.epoch, turn: h.scope.turn, attempt: h.path.attempt };
}

export function menuOf(s: CommandSource, now: number) {
  const heads = s.heads.filter(h => (!("active" in h) || h.active === true) && h.source === "live" && (h.state === "active" || h.state === "parked") &&
    h.ended === undefined && !!h.run && !!h.generation && !!h.path.epoch && h.path.turn === h.scope.turn &&
    (h.scope.chat ?? null) === s.chat && (s.chat !== null || (h.what === "job" && !h.scope.turn)));
  const head = (p: Observation) => one(heads.filter(h => matches(h, p)));
  const fresh = (t: Choice | Decision) => t.press.chat === s.chat && !!t.press.rev?.trim() &&
    (t.expires === undefined || now < t.expires);
  const choices = (s.choices ?? []).filter(t => {
    if (!fresh(t)) return false;
    const h = head(t.press);
    if (h) return valid(t, h);
    // A standing inbox can exist without a run. It needs its own generation.
    return t.kind === "session" && t.idle && !!s.chat && t.press.run === undefined &&
      !t.press.turn && !t.press.attempt && !!t.press.epoch && !!t.press.generation && !!t.press.sessionIncarnation?.trim() && !!t.key.trim() && t.key !== "player";
  });
  const runs: Run[] = [];
  const decisions: Decision[] = [];
  const waiting = s.waiting && s.waiting.rev === s.waitingRev ? s.waiting.items : undefined;
  for (const h of heads) {
    if (h.liveRev && h.holds && head(observed(h, h.liveRev))) {
      runs.push({ kind: "run", press: observed(h, h.liveRev), held: h.holds.includes("run") });
    }
    for (const q of h.asking ?? []) {
      if (!q.rev || !q.id || !q.agent.id || !q.call || !one(h.asking?.filter(a => a.id === q.id) ?? [])) continue;
      const press = observed(h, q.rev);
      if (head(press) !== h) continue;
      if (s.waiting) {
        const item = one(waiting?.filter(i => i.kind === "player" && i.id === q.id && i.agent === q.agent.id &&
          i.call === q.call && i.press.rev === q.rev && head(i.press) === h) ?? []);
        if (item && fresh(item) && item.text.length === q.size) decisions.push(item);
      } else if (q.preview !== undefined && q.size === q.preview.length) {
        decisions.push({ kind: "player", id: q.id, press, at: q.at, agent: q.agent.id, call: q.call, text: q.preview, attach: q.attach });
      }
    }
  }
  for (const d of waiting ?? []) {
    if (!fresh(d) || !d.id || d.kind === "player") continue;
    const h = head(d.press);
    if (!h || (d.job ? h.what !== "job" : !s.chat || h.what === "job")) continue;
    if (d.kind === "approval" ? d.agent && d.call && d.tool && d.lane : d.job && d.questionRev) decisions.push(d);
  }
  decisions.sort((a, b) => a.at - b.at);
  const all: Target[] = [...choices, ...decisions, ...runs];
  const recipients = choices.filter((t): t is Recipient => t.kind === "session" || t.kind === "window"
    || t.kind === "job" || t.kind === "lead");
  const same = (t: Target, f: Focus | null) => !f || (t.press.run === f.run && t.press.generation === f.generation);
  const agentOf = (f: Focus) => one(heads.find(h => h.run === f.run && h.generation === f.generation)?.agents?.filter(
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
    current: (t: Target) => one(all.filter(v => identity(v) === identity(t))) };
}

export function safeStop(t: StopTarget) {
  const impact = t.stop;
  if (!impact?.affected.length || !impact.survivors || !t.press.run) return false;
  if (impact.lead === null) return t.kind !== "turn" && !(t.kind === "session" && t.lead);
  return !!impact.lead && !!t.press.turn && impact.lead.turn === t.press.turn && impact.lead.run === t.press.run &&
    t.kind !== "talk" && t.kind !== "job";
}
