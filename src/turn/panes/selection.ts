// The accepted release is the last point at which the directory, original
// writer and both immutable window heads are all available together.
import type { AuthorityUse, ContractGrant, Ref, WindowDirectoryEntry } from "rp-harness/contract";
import type { App, CallAuth } from "../../app";
import { isRecord } from "../../shared/json";
import type { Store } from "../../store";
import type { LeadOutline } from "../authority/lead-outline";
import type { Operation } from "../authority/operation";
import type { Admission, AuthoritySource, Catalog, Held, ReadTarget, SeatOwner } from "../authority/types";
import { digest, encode, same } from "../evidence/scope";
import type { PaneRequest } from "./binding";

export type Origin = {
  resolve(owner: SeatOwner, turn: string): Catalog | undefined;
  page(auth: CallAuth): boolean;
  seal(value: unknown): string;
};
export const origins = new WeakMap<AuthoritySource, Origin>();

type Lock = { ref: Ref; by: string; at: number; role: string };
const locks = new WeakMap<LeadOutline, Lock>();
export function rememberLock(outline: LeadOutline, result: unknown) {
  const ref = outline.lock;
  if (!ref || !isRecord(result) || !isRecord(result.attestation)) return;
  const { by, at, role } = result.attestation;
  if (typeof by === "string" && typeof at === "number" && typeof role === "string" && same(ref, result.attestation.ref))
    locks.set(outline, { ref: structuredClone(ref), by, at, role });
}

export interface Selection {
  at: Catalog;
  entry: WindowDirectoryEntry;
  inspection: Ref;
  head: Ref;
  lock: Lock;
  artifact: Ref;
  parts: Ref[];
  acl: string;
  basis: Admission["basis"];
  registry: Admission["registry"];
  base: string;
  state: string;
  placement: string;
  choice: string;
}

export function saved(app: App, user: string, turn: string, bytes: number) {
  const read = (key: string) => app.db.query<{ value: string }, [string, string, number]>(
    "SELECT value FROM kv WHERE user=? AND key=? AND octet_length(value)<=?").get(user, key, bytes)?.value;
  const id = digest([user, turn]);
  const key = "turn.pane." + id;
  return { key, selection: read(key), placement: read("turn.lead." + id), choice: read("turn.choice." + digest(turn)) };
}

// Across reopen the persistent chat mark covers all folds, including the selected node.
export function stateOf(app: App, store: Store, user: string, chat: string, turn: string) {
  const node = app.db.query<{ head: string; node: string; revision: string }, [string, string, string]>(
    `SELECT c.head,t.node,c.revision FROM chat c JOIN turn t ON t.user=c.user AND t.chat=c.id
      WHERE c.user=? AND c.id=? AND t.id=? AND c.deleted IS NULL`).get(user, chat, turn);
  if (node) return digest([node, store.markOf(user, chat)]);
}

// Placement precedes the save which advances the chat head and its fold mark.
// Only that run's first observed save can bind the signed cut to the new head.
export function settleSelection(app: App, store: Store, source: AuthoritySource, scope: Catalog["scope"]) {
  const origin = origins.get(source);
  const { user, chat, turn } = scope;
  if (!origin || !chat || !turn || !app.db.inTransaction) return;
  const { bytes } = source.limits();
  const row = saved(app, user, turn, bytes);
  if (!row.selection || !row.placement || !row.choice) return;
  const { body, seal }: { body: Selection; seal: string } = JSON.parse(row.selection);
  if (seal !== origin.seal(["cut", body]) || !same(body.at.scope, scope)
    || body.choice !== digest(row.choice) || body.placement !== digest(row.placement)) return;
  const state = stateOf(app, store, user, chat, turn);
  if (!state || body.state === state) return;
  body.state = state;
  const value = encode({ body, seal: origin.seal(["cut", body]) });
  app.db.run("UPDATE kv SET value=? WHERE user=? AND key=? AND value=?", [value, user, row.key, row.selection]);
}

export async function retainSelection(app: App, store: Store, source: AuthoritySource, writer: Operation) {
  const origin = origins.get(source);
  const outline = writer.held.outline;
  const unit = writer.facts.binding;
  if (!origin || !outline || !unit?.beats) return;
  const { scope, root, store: physical, basis, registry, enrollment, limits } = outline.a;
  const { user, chat, turn, principal, path } = scope;
  const { entry, content, access } = outline;
  const lock = locks.get(outline);
  const [inspection] = outline.releaseProofs(unit.approval.checks[0]) ?? [];
  const request = enrollment?.request;
  if (!chat || !turn || !inspection || !entry || !content?.window || !request || !writer.current()
    || !same(content, unit.beats) || !same(scope, writer.scope) || !same(unit.policy, access.policy)
    || !lock || lock.by !== principal || !same(lock.ref, outline.lock) || lock.role !== access.role?.name
    || !same(content.role, access.role?.proof) || !access.role || !registry.roles.includes(access.role.name)
    || !same(entry.members, [{ who: "@" + request.agent.key, as: "owner" }])
    || entry.target.membership !== access.membership.rev || entry.target.access !== access.policy.rev
    || entry.target.id !== inspection.id || entry.target.id !== content.window.head.id
    || entry.target.artifact !== content.chosen.artifact.id || !same(content.window.parts, content.revision.parts)
    || !("aclRev" in content.revision) || typeof content.revision.aclRev !== "string") return;
  const at = { scope, root, store: physical };
  const state = stateOf(app, store, user, chat, turn);
  if (!state) return;
  const row = saved(app, user, turn, limits.bytes);
  if (row.selection || !row.choice || !row.placement || request.writer !== source.writer(scope, physical)
    || !same(origin.resolve(scope, turn), at)) return;
  const body: Selection = { at, entry: { ...entry, rights: ["read"] }, inspection, head: content.window.head,
    lock, artifact: content.chosen.artifact, parts: content.revision.parts, acl: content.revision.aclRev, basis, registry,
    base: digest(source.registry()), state, placement: digest(row.placement), choice: digest(row.choice) };
  const value = encode({ body, seal: origin.seal(["cut", body]) });
  if (Buffer.byteLength(value) > limits.bytes) return;
  await app.writes.run(db => {
    if (!db.inTransaction || !writer.current() || !same(row, saved(app, user, turn, limits.bytes))
      || stateOf(app, store, user, chat, turn) !== state || request.writer !== source.writer(scope, physical)) return;
    db.run("INSERT OR IGNORE INTO kv(user,key,value) VALUES(?,?,?)", [user, row.key, value]);
  });
}

export type Read = {
  target: ReadTarget;
  facts: Admission;
  entry: WindowDirectoryEntry;
  field: ContractGrant["field"];
};
export const reads = new WeakMap<Held, Read>();

export function fieldOf(cut: Selection): ContractGrant["field"] {
  const { entry, inspection, head, parts, lock, at: { scope } } = cut;
  return (target, row) => {
    if (!same(entry.target, target)) return false;
    if (!("section" in row)) return same(inspection, row) || same(head, row) || parts.some(p => same(p, row));
    switch (row.section) {
      case "parts": return row.name === row.detail.part && same(parts[row.order - 1], row.detail);
      case "history": return row.turn === scope.turn && row.by === scope.principal && row.part === row.detail.part
        && parts.some(p => same(p, row.detail));
      case "locks": return same(row, { section: "locks", at: lock.at, by: lock.by });
      case "members": return entry.members.some(m => same(row, { section: "members", ...m }));
      default: return false;
    }
  };
}

// Select only from the signed cut. Harness signs its own cursors separately.
// The independent host checkpoint also covers cursor, range and page identity.
export function select(cut: Selection, request: PaneRequest): AuthorityUse | undefined {
  const { at: { scope }, entry, inspection, artifact, parts } = cut;
  const { action, rows: scan, bytes } = request;
  const { name } = entry.target;
  const { space, id, rev } = artifact;
  const q = { scan, bytes, limit: scan };
  const call = (action: Extract<AuthorityUse, { kind: "artifact" }>["action"], ...args: unknown[]): AuthorityUse =>
    ({ kind: "artifact", action, target: { space, kind: "artifact-call", id: action, rev: scope.generation,
      digest: digest([action, ...args]) } });
  if ("name" in request && (request.name !== name || "revision" in request && request.revision !== inspection.rev)) return;
  if ("id" in request && (request.id !== id || "rev" in request && request.rev !== rev)) return;
  switch (action) {
    case "window-head":
    case "window-page": {
      const field = action === "window-head" ? "head" : "page";
      if (action === "window-page" && !["parts", "history", "members", "locks"].includes(request.section)) return;
      const args = action === "window-head" ? [{ bytes, scan }] : [inspection.rev, request.section, { ...q, at: inspection.rev }];
      return { kind: "detail", field, target: { space, kind: "window-call", id: name, rev: scope.generation,
        digest: digest([field, name, ...args]) } };
    }
    case "window-range": {
      const target = parts.find(p => same(p, request.detail));
      if (target) return { kind: "evidence", action: "range", target };
      return;
    }
    case "list": return call(action, q);
    case "history": return call(action, id, q);
    case "definitionAt": return call(action, id, rev);
    case "read": {
      const { from, to } = request.range;
      const part = parts.find(p => p.part === request.part);
      if (part) return call(action, id, rev, part.part, { scan, bytes, from, to });
      return;
    }
    case "attestations":
      if (same(artifact, request.artifact)) return call(action, artifact, { ...q, at: rev });
  }
}
