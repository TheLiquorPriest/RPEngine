// Private lane adapter. All producer reads are indexed local observations
// under held custody. No harness calls or lease acquisition inside a writer.
import type { PgQueryable } from "../../app";
import type { AgentRef, Delivery, EffectIntent, PieceSummary, ToolAdmission, WorkEvent } from "../../app/host-contracts";
import type { CallAuth } from "../../app/routes";
import type { DependencyCommand, DependencySelection, DependencyTarget } from "../../shared/api/dependencies";
import { deepFreeze } from "../../shared/json";
import { SceneDependencies } from "../dependencies";
import { dependencyRoutes, dependencyToolCall, type DependencyBindings } from "../dependency-routes";
import type { EvidenceService, RevisionRecord } from "../evidence";
import { slot } from "../evidence/scope";
// Only the committed producer facts queried by the evidence reader.
interface DependencyWork {
  current(db: PgQueryable, op: "read"): { store: string; scope: DependencyCut["scope"]; reader: string; incarnation: string;
    session: string; seat: { kind: string; run?: string }; origin: DependencyCut["work"] } | null | Promise<{ store: string; scope: DependencyCut["scope"]; reader: string; incarnation: string;
    session: string; seat: { kind: string; run?: string }; origin: DependencyCut["work"] } | null>;
  producer(db: PgQueryable, store: string, position: string, event: WorkEvent): { event: WorkEvent; delivery: Delivery | null } | null | Promise<{ event: WorkEvent; delivery: Delivery | null } | null>;
  visible(db: PgQueryable, op: "read" | "result", value: unknown): boolean | Promise<boolean>;
  result(db: PgQueryable, assignment: string, piece: string, attempt: string, rev: string): unknown | Promise<unknown>;
  target(db: PgQueryable, assignment: string, piece: string): { assignment: string; piece: string; revision: string; current: unknown } | null | Promise<{ assignment: string; piece: string; revision: string; current: unknown } | null>;
}
interface ProducerStatus {
  matches(user: string, address: { owner: string; space: string; chat?: string; session: string }): boolean;
  status(attempt: DependencyProof["attempt"]): { state: string; event: string; revision: string } | null;
}
import {
  dependencyDigest, requireChoice, same, selected, validRef,
  type DependencyAction, type DependencyBudget, type DependencyCut, type DependencyHost, type DependencyProof, type ReceivingRequest, type ReceivingStage,
} from "./proof";

export type DependencyLocator =
  | { kind: "page"; auth: CallAuth; chat: string; op: string | null; target: DependencyTarget }
  | { kind: "tool"; admission: ToolAdmission; agent: AgentRef; run: string; callId: string }
  | { kind: "gate" };

export interface DependencyAuthority {
  locator: DependencyLocator;
  cut: DependencyCut;
  target: DependencyTarget;
  // H's work and request clocks have independent stores. Neither is
  // inferred from the local evidence service's own journal identity.
  workStore: string;
  deliveryStore: string;
  actions: readonly DependencyAction[];
  // From the original authorized press or post-hook call, never reconstructed
  // from route arguments. Protected gate leases need no tool command.
  command: DependencyCommand | null;
  intent: EffectIntent | null;
}

// Both views come from the private piece index. The chosen view is keyed
// by piece revision. The latest view is looked up independently by piece.
export type ProducerPiece = Pick<DependencyProof, "attempt" | "basis" | "minimum" | "resultHandle" | "started"> & {
  version: PieceSummary;
  head: PieceSummary;
};

export interface DependencyLease extends Pick<DependencyHost, "evidence" | "limits" | "resolve" | "disclose" | "decision" | "wake"> {
  // Revalidate the original credential, executive right, participant, hold
  // and approved mandate, including the consuming beat and full checkpoint.
  current(db: PgQueryable): DependencyAuthority | undefined | Promise<DependencyAuthority | undefined>;
  bridge: ProducerStatus;
  work: DependencyWork;
  piece(db: PgQueryable, assignment: string, piece: string, version: string): ProducerPiece | undefined | Promise<ProducerPiece | undefined>;
  // The exact event for this minimum, even after a later wire observation.
  request(db: PgQueryable, proof: DependencyProof, stage: ReceivingStage): ReceivingRequest | undefined | Promise<ReceivingRequest | undefined>;
  release(): void;
}

export interface DependencySource {
  acquire(locator: DependencyLocator, signal: AbortSignal): Promise<DependencyLease | undefined>;
}

function take(b: DependencyBudget, body: string | null) {
  requireChoice(body !== null && --b.rows >= 0 && (b.bytes -= Buffer.byteLength(body)) >= 0, "unavailable");
  return body;
}

async function inbox(e: EvidenceService, db: PgQueryable, store: string, b: DependencyBudget, position: string, byId: boolean,
  path = e.scope.path): Promise<WorkEvent | undefined> {
  const row = await db.get<{ body: string | null; position: string }>(`
    SELECT CASE WHEN octet_length(body) <= $1 THEN body END AS body, position FROM event_inbox
    WHERE "user" = $2 AND owner = $3 AND store = $4 AND generation = $5 AND ${byId ? "id" : "position"} = $6`,
  [b.bytes, e.user, e.owner, store, e.scope.generation, position]);
  if (!row) return;
  const event: WorkEvent = JSON.parse(take(b, row.body));
  if (event.seq !== row.position || (byId ? event.id : event.seq) !== position || event.sourceStore !== store || event.generation !== e.scope.generation ||
    !same(event.scope, path) || !event.audience.includes(e.host.recipient)) return;
  return event;
}

async function producer(lease: DependencyLease, db: PgQueryable, store: string, cut: DependencyCut, choice: DependencySelection, b: DependencyBudget): Promise<DependencyProof | undefined> {
  const { evidence: e, work, bridge } = lease;
  const { assignment, piece, version } = choice;
  const record = await lease.piece(db, assignment, piece, version);
  if (!record) return;
  const { head, version: chosen, attempt, basis, started, resultHandle, minimum } = record;
  const submission = chosen?.current;
  if (!head || !submission || !chosen.detail || !head.detail || chosen.rev !== version || chosen.detail.rev !== version || chosen.slot !== head.slot ||
      chosen.assignment !== assignment || chosen.id !== piece || chosen.freshness !== "current" ||
      !validRef(head.detail, cut.scope.path.space) || head.detail.kind !== "piece" ||
      !same(basis.scope, cut.scope.path) || !(await work.visible(db, "read", chosen)) || !(await work.visible(db, "read", head))) return;
  const origin = await inbox(e, db, store, b, chosen.lastSeq, false);
  if (!origin || origin.at !== chosen.changed || !same(origin.work, attempt) ||
      (origin.kind === "completed" && (!chosen.result || !origin.payloadRef || !same(chosen.result.result, origin.payloadRef))) ||
      !same((await work.producer(db, store, origin.seq, origin))?.event ?? null, origin) || !(await work.visible(db, "read", origin))) return;
  const anchor = dependencyDigest([store, e.scope, chosen, attempt, origin.id]);
  const proof = { store, versionEvent: origin.id, anchor, submission, versionRef: chosen.detail, head, attempt, basis, started, resultHandle, minimum };
  if (!selected(proof, choice) || (chosen.rev === head.rev && !same(chosen, head))) return;
  const live = await work.target(db, assignment, piece);
  if (!live || live.assignment !== assignment || live.piece !== piece || live.revision !== head.rev ||
      !same(live.current, submission)) return;
  const status = bridge.status(attempt);
  if (!status || status.state === "unknown" || status.state !== head.state) return;
  // WorkEvent.rev is the assignment revision. PieceSummary.rev and executor
  // generation have separate owners. Verify each against its own observation.
  const transition = await inbox(e, db, store, b, status.event, true);
  if (!transition || transition.kind !== head.state || transition.rev !== status.revision ||
      !same(transition.work, attempt) || !same((await work.producer(db, store, transition.seq, transition))?.event ?? null, transition)) return;
  const latest = await inbox(e, db, store, b, head.lastSeq, false);
  if (!latest || latest.at !== head.changed || !same(latest.work, attempt) ||
      !same((await work.producer(db, store, latest.seq, latest))?.event ?? null, latest) || !(await work.visible(db, "read", latest))) return;
  if (BigInt(chosen.lastSeq) > BigInt(head.lastSeq) || BigInt(transition.seq) > BigInt(head.lastSeq)) return;
  if (head.state === "completed") {
    if (!head.result || !resultHandle || !same((await lease.resolve(db, cut, resultHandle)) ?? null, head.result.result)
      || !(await work.visible(db, "result", head.result)) || !transition.payloadRef || !same(transition.payloadRef, head.result.result) ||
        !same(await work.result(db, assignment, piece, attempt.attempt, head.result.result.rev), head.result)) return;
  } else if (head.result || resultHandle) return;
  return proof;
}

async function receiving(lease: DependencyLease, db: PgQueryable, store: string, cut: DependencyCut, proof: DependencyProof,
  stage: ReceivingStage, b: DependencyBudget): Promise<ReceivingRequest | undefined> {
  const { evidence: e } = lease;
  const read = await lease.request(db, proof, stage);
  if (!read || read.delivery.status !== stage || read.delivery.form !== "whole" || !proof.head.result
    || !same(read.work, proof.attempt) || read.reader !== cut.reader || read.incarnation !== cut.incarnation || !same(read.input, cut.input)) return;
  const d = read.delivery;
  const event = await inbox(e, db, store, b, read.event, true);
  const source = event && (await lease.work.producer(db, store, event.seq, event));
  if (!event || !(await lease.work.visible(db, "read", event)) || event.at !== read.at || event.kind !== "delivery"
    || !source || !same(event, source.event) || !same(source.delivery, d)
    || !same(event.work, cut.work) || event.causeId !== d.id || event.rev !== d.source.rev || !event.payloadRef
    || !same(event.payloadRef, d.source) || !same(d.source, proof.head.result.result) || !(await e.host.observed(db, d))) return;
  const revision = await db.get<{ body: string | null }>(`
    SELECT CASE WHEN octet_length(body) <= $1 THEN body END AS body FROM evidence_revision
    WHERE "user" = $2 AND path = $3 AND slot = $4 AND rev = $5`,
  [b.bytes, e.user, e.path, slot(d.source), d.source.rev]);
  if (!revision) return;
  const r: RevisionRecord = JSON.parse(take(b, revision.body));
  if (!same(r.producer, proof.attempt) || !r.audience.includes(cut.reader) || !same(r.material.source, d.source)
    || !(await e.visible(d.source, cut.reader, db)) || r.material.unit === "tokens"
    || (r.material.unit === "utf16" && r.material.size !== d.size)) return;

  // EvidenceService validated the conversion on intake. Compare the original
  // material with the offer, then the exact selected event with its own row.
  // A request slice can move on the wire. An unknown wire proves no response.
  const rows = await db.all<{ body: string | null }>(`
    SELECT CASE WHEN octet_length(body) <= $1 THEN body END AS body FROM delivery
    WHERE "user" = $2 AND path = $3 AND id = $4 ORDER BY seq LIMIT 6`,
  [b.bytes, e.user, e.path, d.id]);
  const expected: Delivery["status"][] = ["offered", "admitted", "request-visible"];
  if (stage !== "request-visible") expected.push("transport");
  if (d.responseSeq) expected.push("response");
  if (stage === "acknowledged") expected.push("acknowledged");
  let wire: Delivery["span"];
  for (const row of rows) {
    const item: Delivery = JSON.parse(take(b, row.body));
    if (item.status !== expected.shift() || item.id !== d.id || item.offeredSeq !== d.offeredSeq || item.request !== read.request
      || item.conversation !== read.conversation || item.recipient !== cut.reader || !same(item.source, d.source)) return;
    if (item.status === "offered") {
      const { source, mode, size, unit, requiredBy, recoveryRef } = item;
      if (item.form !== "unknown" || !same({ source, mode, size, unit, requiredBy, recoveryRef }, r.material)) return;
      continue;
    }
    if (item.form !== "whole" || item.placedSeq !== d.placedSeq || item.entry !== d.entry) return;
    if (item.status === "admitted") continue;
    if (!item.span || item.visibleSeq !== d.visibleSeq || item.size !== d.size || item.unit !== d.unit
      || item.span.digest !== d.source.digest || item.span.part !== d.span?.part) return;
    if (item.status === "transport") wire = item.span;
    if (item.status === "response" && item.responseSeq !== d.responseSeq) return;
    if (item.status !== "request-visible" && (!wire || item.sentSeq !== d.sentSeq || !same(wire, item.span))) return;
    if (item.status === stage) return same(item, d) ? read : undefined;
  }
}

async function bind(lease: DependencyLease, locator: DependencyLocator) {
  const e = lease.evidence;
  const initial = await lease.current(e.db);
  requireChoice(initial && same(initial.locator, locator) && same(initial.cut.scope, e.scope)
    && (locator.kind !== "page" || same(initial.target, locator.target))
    && (locator.kind !== "tool" || (same(locator.admission.scope, e.scope)
      && same(locator.admission.work, initial.cut.work) && locator.admission.work.run === locator.run))
    && e.host.recipient === initial.cut.reader && lease.bridge.matches(e.user, { owner: e.scope.principal,
      space: e.scope.path.space, chat: initial.cut.scope.chat, session: initial.cut.scope.session }), "forbidden");
  const admitted = deepFreeze(structuredClone(initial));
  const live = async (db: PgQueryable) => {
    const fresh = await lease.current(db);
    const binding = await lease.work.current(db, "read");
    requireChoice(fresh && same(fresh, admitted), "forbidden");
    const { cut, workStore, deliveryStore } = admitted;
    requireChoice(binding && workStore && deliveryStore && binding.store === workStore
      && same(binding.scope, cut.scope) && binding.reader === cut.reader && binding.incarnation === cut.incarnation
      && binding.session === cut.scope.session && binding.seat.kind === "turn" && binding.seat.run === cut.run
      && same(binding.origin, cut.work), "forbidden");
    await e.check("read", e.scope, undefined, undefined, db);
    return admitted;
  };
  const host: DependencyHost & { release(): void } = {
    evidence: e,
    limits: () => lease.limits(),
    async currentCut(db, action, target) {
      const { actions, target: bound, cut } = await live(db);
      if (actions.includes(action) && same(bound, target)) return cut;
    },
    async approved(db, command) {
      const original = await live(db);
      if (command.action === "list" && original.locator.kind !== "tool") return true;
      return same(original.command, command);
    },
    async admission(db, action) {
      const { actions, intent } = await live(db);
      if (actions.includes(action) && intent) return intent;
    },
    resolve: (db, cut, handle) => lease.resolve(db, cut, handle),
    async disclose(db, cut, decision) {
      if (decision.store !== admitted.workStore || !(await lease.disclose(db, cut, decision))) return false;
      const { readSources: rows, readBytes: bytes } = lease.limits();
      const event = await inbox(e, db, decision.store, { rows, bytes }, decision.versionEvent, true, decision.cut.scope.path);
      const version = event && (await lease.work.producer(db, decision.store, event.seq, event))?.event;
      if (!version || !same(version, event) || version.sourceStore !== decision.store || version.id !== decision.versionEvent
        || version.generation !== decision.cut.scope.generation || !same(version.scope, decision.cut.scope.path)
        || !version.audience.includes(cut.reader) || !same(version.work, decision.producer)
        || !(await lease.work.visible(db, "read", version))) return false;
      return !decision.result || (await lease.work.visible(db, "result", {
        work: decision.producer, result: decision.result, provisional: false,
      }));
    },
    proof: (db, cut, choice, b) => producer(lease, db, admitted.workStore, cut, choice, b),
    receiving: (db, cut, proof, stage, b) => receiving(lease, db, admitted.deliveryStore, cut, proof, stage, b),
    async decision(db, row) {
      await live(db);
      return await lease.decision(db, row);
    },
    wake: (target, rev) => lease.wake(target, rev),
    release: () => lease.release(),
  };
  return host;
}

export function mountDependencies(source: DependencySource) {
  async function acquire(input: DependencyLocator, signal: AbortSignal) {
    signal.throwIfAborted();
    const locator = deepFreeze(structuredClone(input));
    const lease = await source.acquire(locator, signal);
    if (!lease) return;
    try {
      signal.throwIfAborted();
      return await bind(lease, locator);
    } catch (error) {
      lease.release();
      throw error;
    }
  }
  const bindings: DependencyBindings = {
    page: (auth, chat, op, target, signal) => acquire({ kind: "page", auth, chat, op, target }, signal),
    tool: (ctx, admission) => acquire({ kind: "tool", admission, agent: ctx.agent, run: ctx.run, callId: ctx.callId }, ctx.signal),
  };
  return { routes: dependencyRoutes(bindings), call: dependencyToolCall(bindings),
    service: async (lease: DependencyLease) => new SceneDependencies(await bind(lease, { kind: "gate" })) };
}
