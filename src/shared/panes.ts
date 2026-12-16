// §5.4–5.5. Live reads one authorized projection at a time. No host grants,
// private binding evidence, transaction handles or receipt internals cross here.
import type { JsonValue, Ref, ScopeRef, WorkRef } from "./api";

export interface PaneLocation extends ScopeRef {
  generation: string;
  session: string;
  chat?: string;
}

type Missing = "absent" | "unknown" | "unavailable" | "indexing" | "stale" | "expired" | "forbidden"
  | "removed" | "redacted" | "unreadable" | "overloaded" | "cancelled";

interface Position {
  scope: ScopeRef;
  generation: string;
}

interface Page<T> extends Position {
  asOf: string;
  oldest: string | null;
  high: string | null;
  through: string | null;
  items: T[];
  gaps: { from: string; to: string; reason: Missing }[];
  more: boolean;
  next?: string;
}

export interface PaneRange extends Position {
  revision: string;
  field: string;
  from: number;
  to: number;
  total?: number;
  text?: string;
  missing: { from: number; to: number }[];
  next?: number;
  cursor?: string;
}

export interface PaneWindow extends Position {
  name: string;
  revision: string;
  life: "turn" | "scene" | "chat";
}
export interface PaneSelection {
  location: PaneLocation;
  name: string;
  revision: string;
}
export interface PaneCatalog {
  location: PaneLocation;
  windows: string[];
  scene?: ScopeRef;
  work?: { assignment: string; attempt: string };
}
export type PaneWindowRow =
  | { section: "members"; who: string; as: "owner" | "reader" | "writer" }
  | { section: "parts"; name: string; order: number; version: number; detail: Ref }
  | { section: "locks"; part?: string; by: string; at: number }
  | { section: "history"; part: string; version: number; by: string; at: number; turn: string; reasonRef?: Ref; detail: Ref }
  | { section: "speech"; id: string; from: string; at: number; turn: string; detail: Ref }
  | { section: "children"; name: string };
export interface PaneWindowPage extends Page<PaneWindowRow> {
  name: string;
  revision: string;
  life?: PaneWindow["life"];
}

export interface PaneRevision {
  artifact: string;
  rev: string;
  parent?: string;
  definition: Ref;
  author: string;
  at: number;
  aclRev: string;
  parts: Ref[];
  contentDigest: string;
  origin: WorkRef | null;
  reasonRef?: Ref;
  state: "draft" | "locked" | "amended" | "approved" | "unverified";
}
export type PaneRevisions = Page<PaneRevision>;
export type PaneDiff = Page<{ key: string; from?: Ref; to?: Ref }>;
export interface PaneAttestation {
  ref: Ref;
  artifact: Ref;
  definition: Ref;
  by: string;
  role: string;
  kind: "lock" | "approval" | "decline";
  at: number;
}
export type PaneAttestations = Page<PaneAttestation>;

type Primitive = "text" | "number" | "boolean" | "time" | "ref" | "part";
type FieldSpec = { required?: boolean; label?: string; hint?: string } & (
  | { type: Primitive } | { enum: string[] } | { type: "record"; fields: Record<string, PaneField> }
  | { type: "list"; items: PaneField; min?: number; max?: number }
);
export type PaneField = Primitive | `${Primitive}?` | `${Primitive}[]` | `enum(${string})` | FieldSpec;
export type PaneDefinition = {
  version: number; storage: "window" | "document"; label?: string; display?: string;
} & (
  | { fields: Record<string, PaneField>; parts?: never }
  | { parts: (FieldSpec & { key: string; repeat?: string; min?: number; max?: number })[]; fields?: never }
);
export interface PaneUse {
  id: string;
  definition: string;
  role: string;
  scope: string;
  window?: string;
  fresh: "current" | "pinned";
  before: string[];
  when?: { field: string; op: "eq" | "ne" | "lt" | "lte" | "gt" | "gte"; value: string | number | boolean };
  signer?: string;
  require: "present" | "locked" | "approved";
}
export type PaneResolution =
  | { status: "resolved"; source: Ref; digest: string; uses: PaneUse[];
      definitions: { ref: Ref; origin: Ref; definition: PaneDefinition }[] }
  | { status: "invalid"; source: Ref; errors: { origin: Ref; field: string; code: string; remedy: string }[] }
  | { status: "forbidden" | "unresolved" };

export type PaneBindingRow = { id: string; work: WorkRef; workflow: Ref; contractDigest: string; rev: string } & (
  | { state: "bound"; use: PaneUse; artifact: Ref }
  | { state: "pending"; use: PaneUse }
  | { state: "empty"; proof: Ref }
);
export interface PaneBindings extends Page<PaneBindingRow> {
  bindingRev: string | null;
}
export interface PaneCheck {
  action: string;
  bindingRev: string;
  expected: Ref[];
  actual?: Ref[];
  owner: string | null;
  fixers: string[];
  source: Ref | null;
  missing: { field: string; code: string; remedy: string; ref?: Ref }[];
  status: "satisfied" | "missing" | "invalid" | "forbidden" | "unlocked" | "approval_needed" | "stale" | "changed_definition" | "unresolved";
  checkedAt: number;
}

type Change = { key: string; value: JsonValue; sources: Ref[] };
type Write = { expectedRev: string; aclRev: string };
export type PaneCommand = { op: string; definition: Ref } & (
  | { kind: "create"; expectedRev: null; parts: Change[] }
  | (Write & (
    | { kind: "revise"; parts: Change[] }
    | { kind: "amend"; parts: Change[]; lock: Ref; reasonRef: Ref; relock?: boolean }
    | { kind: "lock"; parts: Ref[] }
    | { kind: "sign"; decision: "approve" | "decline" }
    | { kind: "share"; recipient: string; rights: ("read" | "write" | "lock" | "sign" | "interpret" | "share" | "bind")[] }
    | { kind: "bind"; assignment: string; attempt: string; piece?: string; bindingRev: string;
        workflow: Ref; contractDigest: string; use: string; artifact: Ref }
  ))
);
export type PaneRebind = { op: string; expectedRev: string | null; workflow: Ref; contractDigest: string; comparison: Ref } & (
  | { state: "empty"; proof: Ref }
  | { state: "declared"; requirements: ({ state: "pending"; use: string } | { state: "bound"; use: string; artifact: Ref })[] }
);

export interface PaneReceipt {
  op: string;
  index: number;
  state: "pending" | "staged" | "applied" | "committed" | "placed" | "declined" | "refused"
    | "conflict" | "uncertain" | "superseded" | "reversed";
}
export type PaneResult =
  | { ok: true; receipt: PaneReceipt; revision: PaneRevision; affected: PaneBindingRow[]; attestation?: PaneAttestation }
  | { ok: true; receipt: PaneReceipt; bindingRev: string }
  | { ok: false; receipt: PaneReceipt; status: Exclude<PaneCheck["status"], "satisfied"> | "conflict"; checks: PaneCheck[] };
