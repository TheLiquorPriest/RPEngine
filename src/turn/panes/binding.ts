// §5.4–5.5. The lane resolves each page independently. The inventory, held
// writer and authenticated call stay server-side for the duration of one use.
import type { ArtifactsApi, ArtifactRight, AuthorityUse, Basis, ContractsApi, EvidenceApi, Receipt, Ref,
  TrustedRunScope, WindowsApi, WindowRow, WorkRef } from "rp-harness/contract";
import type { CallAuth } from "../../app";
import type { PaneCommand, PaneLocation, PaneRebind } from "../../shared/panes";

type Work = Pick<WorkRef, "assignment" | "attempt" | "piece">;
type Span = { from: number; to: number; cursor?: string };
export type PaneRequest = {
  location: PaneLocation;
  rows: number;
  bytes: number;
} & (
  | { action: "window-head"; name: string }
  | { action: "window-page"; name: string; revision: string; section: WindowRow["section"]; cursor?: string }
  | { action: "window-range"; name: string; revision: string; detail: Ref; range: Span }
  | { action: "list"; cursor?: string }
  | { action: "history"; id: string; cursor?: string }
  | { action: "read"; id: string; rev: string; part: string; range: Span }
  | { action: "definitionAt"; id: string; rev: string }
  | { action: "diff"; id: string; rev: string; compare: string; cursor?: string }
  | { action: "attestations"; artifact: Ref; cursor?: string }
  | { action: "resolve"; source: Ref }
  | { action: "bindings"; work: Work; at?: string; cursor?: string }
  | { action: "check"; work: Work; bindingRev: string; operation: string }
  | { action: "command"; id: string; command: PaneCommand }
  | { action: "rebind"; work: Work; selection: PaneRebind }
  | { action: "receipt"; op: string }
);

export interface PanePorts {
  windows: Pick<WindowsApi, "head" | "page">;
  evidence?: Pick<EvidenceApi, "range">;
  artifacts?: ArtifactsApi;
  contracts?: ContractsApi;
}

export interface PaneHold {
  scope: TrustedRunScope;
  actor: string;
  // Digest of the exact independently authorized request, not the supplied locator.
  requestDigest: string;
  admitted?: { artifact: Ref; parts: Ref[]; acl: string; lock: Ref };
  work?: WorkRef;
  role?: string;
  window?: { id: string; name: string; revision: string; membership: string; access: string; detail?: Ref };
  // The original operation, including role assignment and comparison, must
  // survive disconnect. Recheck rights and the ACL epoch even on replay.
  write?: {
    op: string;
    checkpoint: string;
    basis: Basis;
    rights: readonly ArtifactRight[];
    role?: Ref;
    aclRev?: string;
    comparison?: Ref;
  };
  // Authenticated journal lookup only. Never execute a command to recover it.
  receipt?: Receipt;
  // Run exactly once in the lane's authority context. Revalidate through
  // commit, including membership, grant, original operation and dependencies.
  run<T>(call: (use: AuthorityUse) => Promise<T>, operation?: AuthorityUse): Promise<T>;
  current(): boolean;
  release(): void;
}

export interface PaneBinding {
  limits: { boardReadRows: number; boardReadBytes: number };
  locate?(auth: CallAuth, chat: string, signal: AbortSignal): { location: PaneLocation; name: string } | undefined
    | Promise<{ location: PaneLocation; name: string } | undefined>;
  // Use the original page credential and the bounded indexes, including
  // explicit chatless space, historical path and an exact cut for details.
  hold(auth: CallAuth, request: PaneRequest, signal: AbortSignal): Promise<PaneHold | undefined>;
}
