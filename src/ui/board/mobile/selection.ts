import { one } from "../command-menu";
import { laneFocus, runFocus, sessionFocus } from "../desktop-focus";
import type { BoardHead, BoardItem, BoardTarget } from "../model";
import type { Focus, Steering } from "../steer";

export { selectionPin as mobilePin, waitingCut } from "../selection";

export function focusOf(steer: Steering, target: BoardTarget | null, row?: BoardItem, filter?: BoardHead): Focus | undefined {
  if (steer.stale || !target) return;
  if ("run" in target) return row?.agent || row?.sessionId ? undefined : runFocus(steer, target);
  if ("heads" in target) return sessionFocus(steer, target, filter, row)?.focus;
  return laneFocus(steer, target, filter)?.focus;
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
