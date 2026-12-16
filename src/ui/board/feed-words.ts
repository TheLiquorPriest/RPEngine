// Live §5.4. Labels for the two hosts' shared event lists.
import type { BoardItem } from "./model";

export const labels: Record<BoardItem["kind"], string> = {
  run_started: "Run started", resumed: "Resumed", agent_started: "Joined", tool_unheld: "Tool unavailable",
  intent_began: "Recording intent", intent: "Intent", call_started: "Call started", call_deferred: "Call deferred",
  call_deferred_fallback: "Deferred call fell back", call_ended: "Call ended", call_failed: "Call failed",
  call_fallback: "Fallback", connection_wait: "Waiting for connection", picture_drawn: "Picture drawn",
  picture_kept: "Picture saved", picture_failed: "Picture failed", waiting: "Waiting", connection_stand_in: "Stand-in",
  effort_lowered: "Effort lowered", warm_unmade: "Cache warming skipped", warm_judged: "Cache use",
  warm_unjudged: "Cache cost unknown", tool_started: "Tool started", tool_update: "Tool update", tool_ended: "Tool ended",
  rule_fired: "Rule fired", rule_failed: "Rule failed", rule_classified: "Rule checked", rule_unclassified: "Rule unchecked",
  rule_waiting: "Rule waiting", hook: "Hook", approval_asked: "Approval requested", approval_answered: "Approval answered",
  prompt_notices: "Prompt notices", todo: "Checklist", workflow: "Workflow", limit: "Limit reached",
  player_answered: "Player answered", tried_again: "Retried", runs_on: "Model selection applied", paused: "Paused",
  said: "Message", released: "Released", part_released: "Part released", reply_part: "Draft",
  progress_missing: "Progress missing", compacted: "Context compacted", compaction_unplaced: "Compaction not placed",
  window: "Context", session: "Session", carry: "Carrying work", job: "Job", agent_ended: "Finished",
  stretch_began: "Stretch began", spoke: "Sent", heard: "Heard", window_changed: "Window changed",
  turn_settled: "Turn settled", run_ended: "Run ended",
};

export const words = {
  first: "First", earlier: "Earlier", newer: "Newer", latest: "Latest", follow: "Follow live",
  freeze: "Freeze", back: "Return live", fresh: "new", more: "Load more events", refresh: "Refresh",
  empty: "No events in this view.", loading: "Reading events…", stale: "Updates paused", gap: "Incomplete history",
  inspect: "Inspect", turn: "Open turn", job: "Open job", session: "Open run session",
  reading: "Reading…", unavailable: "Detail unavailable",
  incomplete: "This range does not contain a complete record.", none: "Empty", missing: "Partial stream",
  pending: "Waiting for text", noStream: "Stream unavailable",
  previous: "Previous section", next: "Next section", range: "Next range",
  event: "Details", arguments: "Arguments", result: "Result", text: "Writing", thinking: "Thinking", thinkingSummary: "Thinking summary",
  recorded: "Result recorded", unknown: "Result link unknown", released: "Released", unreleased: "Not released",
  view: "Event list", related: "Related event", owner: "Owner", go: "Go on",
  refused: "Refused", permission: "Permission", report: "Report",
  attempt: "Attempt", after: "after", retry: "Retry wait",
  unknownTime: "Time unknown",
};

export const captions: Record<string, string> = {
  triggered: "Triggered", tool: "Tool", ms: "Duration", waitedMs: "Waited", wait: "Wait",
  by: "By", why: "Reason", op: "Action", named: "Requested", used: "Used", asked: "Requested",
  how: "Retry", go: "Allowed", clean: "Clean result", setting: "Policy", notKept: "Not saved",
  of: "Total", sparedTokens: "Tokens freed", costTokens: "Tokens added", thinkingSummary: words.thinkingSummary,
};
