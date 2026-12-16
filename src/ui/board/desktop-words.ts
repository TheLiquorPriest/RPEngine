// Live §5.4. Operator labels and keyboard reference shared by Wide and Split.
import type { BoardHead } from "./model";

export const tabs = [
  ["agent", "Agent"], ["compare", "Compare"], ["campfire", "Campfire"], ["tabletop", "Tabletop"],
  ["window", "Window"], ["reply", "To chat"], ["outline", "Outline"], ["library", "Library"],
] as const;
export type Pane = typeof tabs[number][0];

export const legend = [
  ["j k · ↓ ↑", "Next or previous row"], ["h l · ← →", "Previous or next column or tab"],
  ["1–9 · 0", "Jump to a session · merged feed"], ["Enter · o", "Open or close a row"],
  ["g · Home", "First row"], ["G · End", "Latest row and follow"], ["f", "Toggle follow"],
  ["w · W", "Next or previous pane"], ["Tab · Shift Tab", "Move through controls and leave the board"],
  ["Esc · ?", "Back one level · keyboard help"], ["/ · @ · #", "Compose · recipient · window"],
  ["a", "Oldest decision"], ["p · P", "Hold or release session · lane"],
  ["s · S", "Stop session · lane, then confirm with y or the button"],
  ["r · m", "Retry · model"], ["Scene", "Arrows to move, Enter for detail, Esc to return"],
];

export const words = {
  jobs: "Jobs", turns: "Turns", runtime: "Runtime",
  workspace: "Live operators", lanes: "Operator lanes", columns: "Session columns", lane: "Lane",
  emptyLane: "Unassigned", emptySession: "Unnamed session", session: "Session", sessions: "Sessions",
  merged: "Merged feed", feed: "Feed", inspector: "Inspector", keys: "? Keys", close: "Close help",
  shortcuts: "Keyboard shortcuts", controls: "Controls", runControls: "Run controls", waiting: "Waiting",
  ended: "Ended", active: "active", working: "working", loaded: "Loaded", held: "Held",
  noUsage: "Usage unavailable", unknownReason: "reason unavailable", turn: "Turn",
  resumed: "Resumed from", status: "Run status and decisions", reading: "Reading…", stale: "Stale",
  live: "Live", noDecisions: "Decisions unknown", refresh: "Refresh", more: "More records",
  filter: "Filter runs", all: "All", unknown: "No activity recorded", since: "since",
  side: "Agent and artifact sidecar", title: "Agent & artifact", width: "Width", pixels: "pixels",
  restore: "Restore", expand: "Expand", pin: "Pin", replace: "Replace pin", pinned: "Pinned", unpin: "Unpin",
  panes: "Inspector panes", noPane: "Pane details unavailable.", progress: "Progress", reply: "Reply",
  parent: "Parent", helper: "Helper", scene: "scene", take: "take", noStretch: "No current stretch reported",
  pick: "Select a session to inspect it.", compare: "Pin a session, then select another to compare their records.",
  unavailable: "Unavailable for this selection. Check the current work and permissions.",
  budget: "Row budget in use.", expandSide: "Expand the sidecar.", pickSession: "Select this session or close Compare.",
  loading: "Reading sessions…", refused: "Session list unavailable.",
  empty: "No work here yet. Open Library to browse artifacts.",
  calls: "call", tools: "tool", total: "total", paused: "paused call", work: "working session",
  question: "player question", missed: "missed event", gap: "gap", failure: "failure", record: "loaded record",
};

// Keep a stable suffix for distinguishing long names. Ids passed to actions stay intact.
export function brief(value: string, limit = 96) {
  if (value.length <= limit) return value;
  const suffix = Math.min(12, Math.floor(limit / 2));
  let start = Math.max(0, limit - suffix - 1);
  let end = value.length - suffix;
  if (start && /[\uD800-\uDBFF]/.test(value[start - 1])) start--;
  if (end < value.length && /[\uDC00-\uDFFF]/.test(value[end])) end++;
  return value.slice(0, start) + "…" + value.slice(end);
}

export function dependency(reason: NonNullable<BoardHead["waits"]>[number]["reason"]) {
  switch (reason.on) {
    case "join": return "Join " + reason.join + " · " + brief(reason.pieces.join(", "));
    case "answer": return reason.tool + " · waiting for " + brief(reason.from.join(", "));
    case "approval": return "Approval " + reason.id;
    case "player": return "Player · " + reason.question;
    case "carry": return "Carry " + reason.done + " / " + reason.of;
    case "hold": return "Hold · " + reason.reason;
    default: return reason.on;
  }
}
