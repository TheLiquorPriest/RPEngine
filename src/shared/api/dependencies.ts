// §5.continuity. Public handles name choices. Authority, source metadata and
// execution receipts stay with the authenticated turn and never travel here.
export type DependencyTarget = { scene: string; beat: string; consumingInput: string };
export type DependencySelection = {
  assignment: string;
  piece: string;
  attempt: string;
  version: string;
  stage: "draft" | "release";
  mode: "required" | "reference" | "optional";
  minimum: "result" | "request-visible" | "transport" | "response" | "acknowledged";
};
export type DependencyReason = DependencyTarget & { id: string; reasonRef: string; sourceRefs: string[] };
export type DependencyEdit = DependencyReason & (
  | (DependencySelection & { action: "set" })
  | (DependencySelection & { action: "reconsider"; choice: "add" })
  | (DependencySelection & { action: "reconsider"; choice: "change"; expectedRev: string })
  | { action: "reconsider"; choice: "drop"; expectedRev: string }
);
export type DependencyQuery = DependencyTarget & { action: "list"; cursor?: string };
export type DependencyCommand = DependencyQuery | DependencyEdit;
export type DependencyView = DependencyReason & DependencySelection & {
  decisionRev: string;
  owner: string;
  state: "pending" | "satisfied" | "failed" | "stale" | "superseded" | "removed";
  request: string | null;
  result: string | null;
  waitMs: number;
  freshness: "current" | "stale" | "off-path" | "unknown";
  backgroundMs: number | null;
  inputToReleaseMs: number | null;
  repair: ("retry" | "reconsider" | "wait")[];
};
export type DependencyPage = { items: DependencyView[]; next: string | null };
export type DependencyFailure = "invalid" | "forbidden" | "stale" | "conflict" | "unavailable";
