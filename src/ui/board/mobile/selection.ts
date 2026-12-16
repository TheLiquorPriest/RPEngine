// Operator and lane ids intentionally group different runs. Retain the
// observed execution separately so a Back or resize cannot change a press.
import { identity, one } from "../command-menu";
import type { Board, BoardHead, BoardItem, BoardTarget } from "../model";
import type { Focus, Steering } from "../steer";
import { destination } from "./navigation";

function heads(target: BoardTarget) {
  if ("run" in target) return [target];
  if ("heads" in target) return target.heads;
  return [...new Set(target.sessions.flatMap(s => s.heads))];
}

export function mobilePin(board: Board, id: string) {
  const target = destination(board, id);
  const row = board.rows.find(r => r.id === id);
  const work = row ? [row.head] : target ? heads(target) : [];
  if (!work.length) return;
  const actors = target && "heads" in target
    ? [...new Set([...target.agents.map(a => a.id), ...target.work.map(w => w.agent)])].sort()
    : row?.agent?.id;
  return JSON.stringify([id, actors, work.map(h => JSON.stringify([h.id, h.what, h.path.attempt])).sort()]);
}

function observed(steer: Steering, head?: BoardHead) {
  return head && one(steer.menu.heads.filter(h => h.id === head.id && h.path.attempt === head.path.attempt));
}

export function focusOf(steer: Steering, target: BoardTarget | null, row?: BoardItem): Focus | undefined {
  if (steer.stale || !target) return;
  const candidates = heads(target);
  const head = observed(steer, row ? candidates.find(h => h.id === row.head.id) : one(candidates));
  if (!head) return;
  const { run, generation } = head;
  if ("run" in target) return { run, generation };
  if (!("heads" in target)) return target.name ? { run, generation, lane: target.name } : undefined;
  const key = target.key;
  const actor = row?.agent?.id ?? one([...new Set([...target.work.map(w => w.agent), ...target.agents.map(a => a.id)])]);
  if (!actor) return;
  const members = head.agents?.filter(a => a.id === actor) ?? [];
  const workers = head.sessions?.filter(s => s.agent === actor) ?? [];
  if (members.length > 1 || workers.length > 1) return;
  const member = one(members);
  const work = one(workers);
  if ((!member && !work) || (member?.key && member.key !== key) || (work && work.key !== key)) return;
  if (row?.agent?.key && row.agent.key !== key) return;
  if (key && head.sessions?.some(s => s.key === key && s.agent !== actor)) return;
  const lane = member?.agentLane ?? work?.agentLane;
  if (lane && work?.agentLane && lane !== work.agentLane) return;
  return { run, generation, agent: actor, key, lane };
}

// QuickSteer may choose a default lead for an unqualified run. Never
// substitute that lead for a lane, missing member or ambiguous selection.
export function quickFocus(steer: Steering, focus: Focus | undefined, selected: boolean) {
  if ((selected && !focus) || steer.stale) return;
  const head = !selected && one(steer.menu.heads);
  const scope = focus ?? (head ? { run: head.run, generation: head.generation } : null);
  const recipient = steer.menu.recipient(scope);
  if (!scope && steer.menu.heads.length) return;
  if (focus?.lane && !focus.agent && recipient) return;
  if (focus?.agent && recipient && !(recipient.kind === "session" && recipient.key === focus.key
    || recipient.kind === "lead" && recipient.agent === focus.agent)) return;
  return scope;
}

export function waitingCut(steer: Steering) {
  const { waiting, waitingRev, page } = steer.source;
  if (steer.stale || !waiting || waiting.rev !== waitingRev || page?.more
    || waiting.items.length !== steer.menu.decisions.length) return;
  for (const head of steer.menu.heads) {
    const decisions = steer.menu.decisions.filter(d => d.press.run === head.run && d.press.generation === head.generation);
    if ((head.activity?.waiting?.count ?? 0) > decisions.length ||
      head.asking?.some(q => !decisions.some(d => d.kind === "player" && d.id === q.id))) return;
  }
  return JSON.stringify([waitingRev, steer.menu.decisions.map(identity)]);
}
