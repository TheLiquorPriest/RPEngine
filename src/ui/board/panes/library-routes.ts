// Live §§5.4–5.5. Local RpeClient signatures until the pane routes join the generated table.
import type { Ref, ScopeRef, TraceRecord, WorkRef } from "../../../shared/api";
import type { PaneAttestations, PaneBindings, PaneCheck, PaneCommand, PaneDefinition, PaneDiff,
  PaneLocation, PaneRange, PaneReceipt, PaneResolution, PaneResult, PaneRevisions, PaneWindow,
  PaneWindowPage, PaneWindowRow } from "../../../shared/panes";
import type { RpeClient } from "../../client";
import type { RunNode } from "../../live-model";

type Route<P, Q, R, B = undefined> = {
  params: P; query: Q; reply: R; body: B; joined: true; paged: false; long: false;
};
type Cursor = { cursor?: string };
type Where = Omit<PaneLocation, "chat">;
type At = Where & { chat?: string };
type Span = Cursor & { from: number; to: number };
type WindowKey = { chat: string; window: string };
type Target = { id: string; rev: string };
type Work = { assignment: string };
type Attempt = At & { attempt: string; piece?: string };

interface PaneRoutes {
  "GET /api/v1/chats/:chat/windows/:window": Route<WindowKey, Where & Cursor & {
    revision?: string; section?: PaneWindowRow["section"];
  }, PaneWindow | PaneWindowPage>;
  "GET /api/v1/chats/:chat/windows/:window/range": Route<WindowKey, Where & Span & Target & {
    kind: "window-part" | "window-speech"; digest: string; part?: string; revision: string;
  }, PaneRange>;
  "GET /api/v1/artifacts": Route<Record<string, never>, At & Cursor, PaneRevisions>;
  "GET /api/v1/artifacts/:id/history": Route<{ id: string }, At & Cursor, PaneRevisions>;
  "GET /api/v1/artifacts/:id/revisions/:rev": Route<Target, At & Span & { part: string }, PaneRange>;
  "GET /api/v1/artifacts/:id/revisions/:rev/schema": Route<Target, At, PaneDefinition>;
  "GET /api/v1/artifacts/:id/revisions/:rev/compare": Route<Target, At & Cursor & { compare: string }, PaneDiff>;
  "GET /api/v1/artifacts/:id/revisions/:rev/attestations": Route<Target, At & Cursor & { digest: string }, PaneAttestations>;
  "GET /api/v1/artifacts/definitions/:id": Route<{ id: string }, At & Pick<Ref, "kind" | "rev" | "digest" | "part">, PaneResolution>;
  "GET /api/v1/work/:assignment/contracts": Route<Work, Attempt & Cursor & { at?: string }, PaneBindings>;
  "GET /api/v1/work/:assignment/contracts/check": Route<Work, Attempt & { action: string; bindingRev: string }, PaneCheck>;
  "POST /api/v1/artifacts/:id/commands": Route<{ id: string }, At, PaneResult, PaneCommand>;
  "GET /api/v1/artifacts/receipts/:op": Route<{ op: string }, At, PaneReceipt>;
}

declare module "../../../shared/api" {
  interface ApiRoutes extends PaneRoutes {}
}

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
