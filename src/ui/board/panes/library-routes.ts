// The pane reader shares the board's page lifetime and generated client.
import type { Ref, ScopeRef, TraceRecord, WorkRef } from "../../../shared/api";
import type { PaneLocation } from "../../../shared/panes";
import type { RpeClient } from "../../client";
import type { RunNode } from "../../live-model";

export type LibraryCall = RpeClient["call"];
export interface LibraryProps {
  layout: "wide" | "split" | "mobile";
  location: PaneLocation | null;
  /** Identity of the authorized reader and grant. Never sent to the server. */
  access: string | null;
  stale: boolean;
  call: LibraryCall;
  pane?: "artifacts" | "window" | "reply";
  invalidation?: string | number;
  frozen?: boolean;
  windows?: readonly string[];
  selection?: { name: string; revision?: string };
  onWindow?(name: string, revision?: string): void;
  run?: RunNode;
  records?: readonly TraceRecord[];
  saved?: readonly { kind: "saved" | "corrected"; ref: Ref; at: number; text?: string }[];
  sources?: readonly Ref[];
  work?: Pick<WorkRef, "assignment" | "attempt" | "piece"> & { at?: string };
  permits?: readonly ({ kind: "create"; definition: Ref } | {
    kind: "revise" | "amend"; artifact: string; rev: string; aclRev: string; reasons?: readonly Ref[];
  })[];
  onReceipt?(op: string): void;
  pending?: string;
}

export interface Reader extends LibraryProps {
  location: PaneLocation;
  refuse(status: number): void;
}

export function pathKey(p: ScopeRef) {
  return JSON.stringify([p.space, p.branch, p.epoch, p.turn, p.scene, p.input, p.reality, p.attempt, p.take]);
}

export function same(a: Ref, b: Ref) {
  return a.space === b.space && a.id === b.id && a.kind === b.kind && a.rev === b.rev
    && a.part === b.part && a.digest === b.digest;
}
