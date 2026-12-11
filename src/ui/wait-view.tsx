// Shared rendering of RPH live waiting & watch state (`RunView.waiting`, `WaitView`, `watchLive` retry/tool slots,
// and `watchTaskGraph` helper/parked tasks) so Live, Sessions, Turn, and Jobs pages show the same clear words
// when a run waits on earlier chat databases, another reader, approvals, retries, helpers, or a restart.

import type { LiveWatchSummary, RunWait, TaskGraphNodeSummary, WaitOn, WaitView } from "../shared/api";
import { bytesWords, num } from "./words";

/** Plain words for `RunView.waiting` (`CarryWait` | `HeldWait`). */
export function runWaitWords(wait: RunWait): string {
  if (wait.on === "carry") {
    return `Waiting on earlier chat databases (${num(wait.done)}/${num(wait.of)}, ${bytesWords(wait.bytes)})`;
  }
  return "Waiting for another reader of this chat's database to finish";
}

/** Plain words for a durable `WaitOn` entry. */
export function waitOnWords(wait: WaitOn): string {
  switch (wait.on) {
    case "taken-up":
      return "Stopped by restart, ready to resume";
    case "hold":
      return wait.reason === "paused" ? "Paused by you" : wait.reason === "all" ? "Held with all jobs" : "Waiting at its ask point";
    case "place":
      return "Waiting for a free agent slot in this chat";
    case "answer":
      return `Waiting on ${wait.tool}${wait.from.length === 0 ? "" : ` (${wait.from.join(", ")})`}`;
    case "approval":
      return `Waiting for approval (${wait.id})`;
  }
}

export interface WaitStatusProps {
  waiting?: RunWait | null;
  waits?: readonly WaitView[];
  live?: readonly LiveWatchSummary[];
  tasks?: readonly TaskGraphNodeSummary[];
  parked?: boolean;
  resumable?: boolean;
}

/** Renders current waits, retries, active tool slots, helper tasks, and parked/resumable state when non-empty. */
export function WaitStatusList(props: WaitStatusProps) {
  const waits = props.waits ?? [];
  const live = props.live ?? [];
  const tasks = (props.tasks ?? []).filter((t) => t.status !== "completing" || t.blocked !== undefined);
  const showParked = (props.parked === true || props.resumable === true) && !waits.some((w) => w.wait.on === "taken-up");
  if (props.waiting == null && waits.length === 0 && live.length === 0 && tasks.length === 0 && !showParked) return null;
  return (
    <div class="lre-stack" data-wait-status>
      {props.waiting == null ? null : (
        <p class="rpe-line" data-run-wait={props.waiting.on}>
          {runWaitWords(props.waiting)}.
        </p>
      )}
      {waits.map((w, i) => (
        <p key={`${w.run}:${w.agent.id}:${w.wait.on}:${i}`} class="rpe-line" data-wait-on={w.wait.on}>
          {`${w.agent.definition}: ${waitOnWords(w.wait)}.`}
        </p>
      ))}
      {showParked ? (
        <p class="rpe-line" data-parked>
          Stopped by restart, ready to resume.
        </p>
      ) : null}
      {live.map((item) => (
        <div key={item.run} class="lre-stack">
          {item.retry === undefined ? null : (
            <p class="rpe-line" data-retry-wait={item.retry.attempt}>
              {`Waiting to retry call (attempt ${num(item.retry.attempt)}): ${item.retry.error}`}
            </p>
          )}
          {item.tools.map((tool) => (
            <p key={tool.callId} class="rpe-meta" data-live-tool={tool.callId}>
              {`${tool.name} (${tool.status})`}
            </p>
          ))}
        </div>
      ))}
      {tasks.map((task) => (
        <p key={task.id} class="rpe-meta" data-task-graph={task.id}>
          {`Task ${task.id} (${task.kind}): ${task.status}${task.phase === undefined ? "" : ` · ${task.phase}`}${task.blocked === undefined ? "" : ` · blocked (${task.blocked})`}`}
        </p>
      ))}
    </div>
  );
}
