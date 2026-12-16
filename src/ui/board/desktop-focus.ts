// Live §§5.4–5.6. Resolve the observed position before looking for an
// authorized action. Removing an ineligible head must never break a tie.
import { one } from "./command-menu";
import type { BoardHead, BoardItem, BoardLane, BoardSession } from "./model";
import type { Focus, Steering } from "./steer";

export function runFocus(steer: Steering, head: BoardHead): Focus | undefined {
  if (steer.stale) return;
  const match = one(steer.menu.heads.filter(h => h.id === head.id));
  if (match && match.path.attempt === head.path.attempt)
    return { run: head.run, generation: head.generation };
}

export function sessionFocus(steer: Steering, session: BoardSession, filter?: BoardHead, row?: BoardItem) {
  if (row && (row.sessionId !== session.id || !session.rows.includes(row))) return;
  const head = one(session.heads.filter(h => (!filter || h === filter) && (!row || h === row.head)));
  if (!head) return;
  const run = runFocus(steer, head);
  if (!run) return;
  const key = session.key;
  const work = key ? head.sessions?.filter(w => w.key === key) ?? [] : [];
  if (work.length > 1) return;
  const member = one(work);
  const actor = row?.agent?.id ?? member?.agent ?? (!key ? one(session.agents)?.id : undefined);
  const agents = head.agents?.filter(a => actor ? a.id === actor : !!key && a.key === key) ?? [];
  const agent = one(agents);
  if (agents.length > 1 || (!agent && !member) || (agent && agent.key !== key) ||
      (member && actor !== member.agent) || (row?.agent?.key && row.agent.key !== key)) return;
  if (agent && head.agents?.filter(a => a.id === agent.id).length !== 1) return;
  const lane = member?.agentLane ?? agent?.agentLane;
  if (lane && agent?.agentLane && lane !== agent.agentLane) return;
  const focus: Focus = { ...run, key, agent: agent?.id ?? member?.agent, lane };
  const standing = steer.menu.session(focus);
  const model = steer.menu.model(focus);
  if (key && !member && !model) return;
  // Display ids can span generations. Keep command-bearing incarnations and
  // enrolled attempts distinct even when a standing key survives a refresh.
  const stamp = JSON.stringify([head.id, head.path.attempt, focus, standing?.press.sessionIncarnation,
    model?.press.sessionIncarnation, model?.press.attempt]);
  return { focus, stamp, head };
}

export function laneFocus(steer: Steering, lane: BoardLane, filter?: BoardHead) {
  if (!lane.name) return;
  const heads = new Set(lane.sessions.flatMap(s => s.heads.filter(h => !filter || filter === h)));
  const head = one([...heads]);
  if (!head || !lane.sessions.some(s => sessionFocus(steer, s, head)?.focus.lane === lane.name)) return;
  const focus: Focus = { run: head.run, generation: head.generation, lane: lane.name };
  const target = steer.menu.lane(focus);
  if (target?.kind === "lane" && target.lane === lane.name)
    return { focus, stamp: JSON.stringify([head.id, head.path.attempt, lane.name, target.press.sessionIncarnation]) };
}

export function acceptsShortcut(steer: Steering, key: string, focus: Focus) {
  const { menu } = steer;
  if (steer.stale || steer.panel) return false;
  if (key === "r" || key === "m") {
    const target = menu.model(focus);
    return !!target && target.agent === focus.agent && !steer.blocked(target) &&
      !!(key === "r" ? target.retry : target.change);
  }
  if (key === "s" || key === "p" || key === "S" || key === "P") {
    const lane = key === "S" || key === "P";
    const target = lane ? menu.lane(focus) : menu.session(focus);
    if (target?.kind !== "lane" && target?.kind !== "session" || steer.blocked(target)) return false;
    if (target.kind === "lane" ? !lane || target.lane !== focus.lane : lane || target.key !== focus.key) return false;
    return key === "s" || key === "S" ? !!target.stop : target.held !== undefined;
  }
  return true;
}

export function waitingKnown(steer: Steering) {
  const { page, waiting, waitingRev } = steer.source;
  if (!page || steer.stale || page.more || !waiting || waiting.rev !== waitingRev ||
    waiting.items.length !== steer.menu.decisions.length) return false;
  return steer.board.heads.every(h => {
    if (!h.active) return true;
    const items = steer.menu.decisions.filter(item => item.press.run === h.run && item.press.generation === h.generation);
    const count = h.activity?.waiting?.count;
    if (count !== undefined && count !== items.length) return false;
    if (!h.asking) return count !== undefined || items.length > 0;
    return h.asking.every(q => items.some(item => item.kind === "player" && item.id === q.id));
  });
}
