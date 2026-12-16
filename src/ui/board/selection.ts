// §5.4. A location is an observation, never an instruction to find the next
// eligible member. Compare execution and membership independently of labels,
// progress, holds and the ordering of rows.
import { identity, one } from "./command-menu";
import type { BoardHead, BoardSession } from "./model";
import type { Steering } from "./steer";

function execution(steer: Steering, head: BoardHead, session?: BoardSession) {
  const p = head.path;
  const key = session?.key;
  const actor = session && !key ? one(session.agents)?.id : undefined;
  const members = head.agents?.filter(a => !session || (key ? a.key === key : a.id === actor)) ?? [];
  const work = head.sessions?.filter(w => !session || (key ? w.key === key : w.agent === actor)) ?? [];
  const observed = steer.stale ? steer.source.page?.choices : steer.menu.choices;
  const choices = observed?.filter(c => c.press.run === head.run &&
    c.press.generation === head.generation && (!session ||
      (c.kind === "agent" && members.some(a => a.id === c.agent)) ||
      (c.kind === "session" && c.key === key) ||
      (c.kind === "lane" && c.lane === session.lane))) ?? [];
  return JSON.stringify([head.id, head.what, head.source, head.state,
    p.space, p.branch, p.epoch, p.reality, p.scene, p.input, p.turn, p.attempt, p.take,
    members.map(a => JSON.stringify([a.id, a.key, a.agentLane, a.parent])).sort(),
    work.map(w => JSON.stringify([w.agent, w.key, w.agentLane, w.stretch])).sort(),
    choices.map(c => JSON.stringify([c.kind, "agent" in c ? c.agent : "key" in c ? c.key :
      c.kind === "lane" ? c.lane : undefined, c.press.sessionIncarnation, c.press.attempt])).sort()]);
}

export function selectionPin(steer: Steering, id: string, filter?: string) {
  const { board } = steer;
  const row = board.rows.find(r => r.id === id);
  const session = board.sessions.find(s => s.id === (row?.sessionId ?? id));
  const lane = board.lanes.find(l => l.id === id);
  const heads = row ? [row.head] : session?.heads ?? (lane ? [...new Set(lane.sessions.flatMap(s => s.heads))]
    : board.heads.filter(h => h.id === id));
  const work = heads.filter(h => !filter || h.id === filter);
  if (!work.length || row?.sessionId && !session) return;
  return JSON.stringify([steer.source.id, steer.source.page?.access, id, row?.sessionId, row?.agent?.id,
    work.map(h => execution(steer, h, session)).sort()]);
}

// The issuer certifies a complete queue only in activity.waiting. A player
// list alone says nothing about approvals or job thresholds.
export function waitingCut(steer: Steering) {
  const { page, waiting, waitingRev } = steer.source;
  const { decisions, heads } = steer.menu;
  if (!page || steer.stale || page.more || !waiting || waiting.rev !== waitingRev ||
    waiting.items.length !== decisions.length || decisions.length > steer.limit || page.runs.length !== steer.board.heads.length) return;
  for (const h of steer.board.heads) {
    if (h.source !== "live" || h.state === "parked" || h.state === "ended") continue;
    const summary = h.activity?.waiting;
    if (!h.active || !heads.some(head => head.id === h.id) || !summary || !h.asking || !h.waits) return;
    const items = decisions.filter(d => d.press.run === h.run && d.press.generation === h.generation);
    if (summary.count !== items.length || h.asking.length !== items.filter(d => d.kind === "player").length) return;
    const oldest = summary.oldest;
    const first = items[0];
    if (!first && oldest) return;
    if (first && (!oldest?.agent || first.id !== oldest.id || first.at !== oldest.at ||
      first.kind !== oldest.kind || first.kind !== "threshold" && first.agent !== oldest.agent)) return;
    for (const { reason, agent } of h.waits) {
      if (reason.on !== "player" && reason.on !== "approval") continue;
      if (!items.some(d => d.kind === reason.on && d.agent === agent?.id && d.call === reason.call &&
        d.id === (reason.on === "player" ? reason.question : reason.id))) return;
    }
  }
  return JSON.stringify([waitingRev, decisions.map(identity)]);
}
