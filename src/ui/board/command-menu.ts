// Live §5.1, §5.6. Resolve against the displayed cut. Never use a row,
// a display timestamp or a session name as evidence of a current execution.
import { commandWords as words } from "./command-words";
import type { BoardCommand } from "./model";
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
    p.rev, t.kind, address(t), t.kind === "talk" ? t.session : null, "job" in t ? t.job : null, "id" in t ? t.id : null, "key" in t ? t.key : null,
    "questionRev" in t ? t.questionRev : null, "call" in t ? [t.agent, t.call] : null]);
}

function matches(h: BoardRun, p: Observation) {
  return h.run === p.run && h.generation === p.generation && h.path.epoch === p.epoch &&
    h.scope.turn === p.turn && h.path.turn === p.turn;
}

function valid(t: Choice, head: BoardRun) {
  const p = t.press;
  // Retry and Runs on repeat the enrolled actor's observed attempt digest.
  // All other presses repeat the writer's path attempt (authority/owner).
  if (t.kind !== "agent" && p.attempt !== head.path.attempt) return false;
  switch (t.kind) {
    case "session": return !!p.chat && !!p.sessionIncarnation?.trim() && !!t.key.trim() && t.key !== "player";
    case "lane": return !!p.chat && !!t.lane.trim();
    case "window": return !!p.chat && !t.name.startsWith("@") && !!t.name.trim() && t.name.isWellFormed();
    case "lead": return !p.sessionIncarnation && !!p.chat && !!p.turn && head.what === "turn" && !!one(head.agents?.filter(a => a.id === t.agent) ?? []);
    case "agent": return !!head.path.attempt && !!p.attempt && /^[0-9a-f]{64}$/.test(p.attempt) && !!one(head.agents?.filter(a => a.id === t.agent) ?? []);
    case "turn": return !!p.chat && !!p.turn && head.what === "turn";
    case "talk": return head.what === "talk" && !p.turn && t.session === head.scope.session;
    case "job": return head.what === "job" && !!t.job.trim();
    case "stretch": return !!p.chat && head.what === "stretch" && !!p.sessionIncarnation && !!one(head.sessions?.filter(s => s.key === t.key) ?? []);
  }
}

function observed(h: BoardRun, rev: string): Observation {
  return { chat: h.scope.chat ?? null, run: h.run, generation: h.generation, rev,
    epoch: h.path.epoch, turn: h.scope.turn, attempt: h.path.attempt };
}

export function menuOf(s: CommandSource, now: number) {
  const available = !s.stale && !!s.access && !s.gaps?.length;
  const heads = (available ? s.heads : []).filter(h => h.active !== false && h.source === "live" && h.state === "active" &&
    h.ended === undefined && !!h.run.trim() && !!h.generation.trim() && !!h.path.epoch.trim() && !!h.scope.session.trim() &&
    h.path.turn === h.scope.turn &&
    (h.scope.chat ?? null) === s.chat && (s.chat !== null || (h.what === "job" && !h.scope.turn)))
    .map(h => ({ ...h, scope: { ...h.scope }, path: { ...h.path } }));
  const head = (p: Observation) => {
    const h = one(heads.filter(h => h.run === p.run && h.generation === p.generation));
    return h && matches(h, p) ? h : undefined;
  };
  const fresh = (t: Choice | Decision) => t.press.chat === s.chat && !!t.press.rev?.trim() &&
    (t.expires === undefined || now < t.expires);
  const choices = (available ? s.choices ?? [] : []).filter(t => {
    if (!fresh(t)) return false;
    const h = head(t.press);
    if (h) return valid(t, h);
    // A standing inbox can exist without a run. It needs its own generation.
    return t.kind === "session" && t.idle && !!s.chat && t.press.run === undefined &&
      !t.press.turn && !t.press.attempt && !!t.press.epoch && !!t.press.generation && !!t.press.sessionIncarnation?.trim() && !!t.key.trim() && t.key !== "player";
  }).map(t => structuredClone(t));
  const runs: Run[] = [];
  const decisions: Decision[] = [];
  const waiting = s.waiting?.rev.trim() && s.waiting.rev === s.waitingRev ? s.waiting.items : undefined;
  for (const h of heads) {
    if (!h.liveRev?.trim() || head(observed(h, h.liveRev)) !== h) continue;
    const held = h.holds?.includes("run");
    const admitted = (p: Observation, match: (c: BoardCommand) => boolean) =>
      !h.commands || !!one(h.commands.filter(c => match(c) && matches(h, c.press) && c.press.chat === p.chat &&
        c.press.attempt === p.attempt && c.press.rev === p.rev && c.press.sessionIncarnation === p.sessionIncarnation));
    const run = observed(h, h.liveRev);
    if (held !== undefined && admitted(run, c => c.kind === "run" && c.action === (held ? "resume" : "pause"))) {
      runs.push({ kind: "run", press: run, held });
    }
    if (!s.waitingRev?.trim()) continue;
    for (const q of h.asking ?? []) {
      if (!q.rev || !q.id || !q.agent.id || !q.call || !one(h.asking?.filter(a => a.id === q.id) ?? [])) continue;
      const press = observed(h, q.rev);
      if (!admitted(press, c => c.kind === "answer" && c.question === q.id && c.agent === q.agent.id && c.call === q.call)) continue;
      if (s.waiting) {
        const item = one(waiting?.filter(i => i.kind === "player" && i.id === q.id && i.agent === q.agent.id &&
          i.call === q.call && i.press.rev === q.rev && i.press.attempt === press.attempt && head(i.press) === h) ?? []);
        if (item && fresh(item) && item.text.length === q.size) decisions.push(structuredClone(item));
      } else if (q.preview !== undefined && q.size === q.preview.length) {
        decisions.push({ kind: "player", id: q.id, press, at: q.at, agent: q.agent.id, call: q.call, text: q.preview, attach: q.attach });
      }
    }
  }
  for (const d of waiting ?? []) {
    if (!fresh(d) || !d.id || d.kind === "player") continue;
    const h = head(d.press);
    if (!h || h.path.attempt !== d.press.attempt || (d.job ? h.what !== "job" : !s.chat || h.what === "job")) continue;
    if (d.kind === "approval" ? d.agent && d.call && d.tool && d.lane : d.job && d.questionRev) decisions.push(structuredClone(d));
  }
  decisions.sort((a, b) => a.at - b.at);
  const all: Target[] = [...choices, ...decisions, ...runs];
  // Conflicting revisions, incarnations or question metadata for one
  // destination are ambiguous even if a picker retained one particular id.
  const slot = (t: Target) => JSON.stringify([t.press.run, t.press.generation, t.kind, "id" in t ? t.id : address(t)]);
  const unique = new Map<string, Target | undefined>();
  for (const t of all) {
    const key = slot(t);
    unique.set(key, unique.has(key) ? undefined : t);
  }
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
  if (!impact?.affected.length || !impact.survivors || !t.press.run) return false;
  if (impact.lead === null) return t.kind !== "turn" && !(t.kind === "session" && t.lead);
  return !!impact.lead && !!t.press.turn && impact.lead.turn === t.press.turn && impact.lead.run === t.press.run &&
    t.kind !== "talk" && t.kind !== "job";
}
