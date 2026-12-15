// §5.delivery. EvidenceService owns event bodies and acknowledgements. Its
// synchronous intake callback updates only links and the source's disjoint runs.
import { placeDerived } from "../../app/retained";
import type { Database } from "bun:sqlite";
import type { PieceState, Sequence, WorkEvent, WorkRef } from "rp-harness/contract";
import { current, digest, fits, requireWork, workKey, type WorkBinding, type WorkEvidence, type WorkHost } from "./authority";

export function source(binding: WorkBinding) {
  const { scope: { user, host, chat, path }, store } = binding;
  // A request and an assignment can use the same physical writer and
  // position. Only the authenticated delivery projection marks this clock.
  const seat = [host, chat, path.space];
  if (binding.requestClock) seat.push("evidence");
  return [user, digest(seat), store];
}

function transition(kind: WorkEvent["kind"]): kind is PieceState | "stale" {
  return ["queued", "running", "waiting", "paused", "interrupted", "completed", "failed", "cancelled", "refused", "stale"].includes(kind);
}

export function watermark(db: Database, binding: WorkBinding) {
  const args = source(binding);
  const through = db.query<{ last: Sequence }, string[]>(
    "SELECT last FROM work_interval WHERE user=? AND seat=? AND store=? AND first='1'"
  ).get(...args)?.last ?? "0";
  const high = db.query<{ last: Sequence }, string[]>(`SELECT last FROM work_interval
    WHERE user=? AND seat=? AND store=? ORDER BY length(last) DESC,last DESC LIMIT 1`).get(...args)?.last ?? "0";
  return { through, high };
}

function link(db: Database, binding: WorkBinding, event: WorkEvent, destination: string) {
  const key = source(binding);
  const { seq, work, generation, id, rev } = event;
  const link = db.run("INSERT INTO work_link VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
    [...key, seq, id, generation, binding.reader, digest(event.scope), binding.session, workKey(work), rev, Number(transition(event.kind))]);
  const before = (BigInt(seq) - 1n).toString();
  const after = (BigInt(seq) + 1n).toString();
  const left = db.query<{ first: string }, string[]>(
    "SELECT first FROM work_interval WHERE user=? AND seat=? AND store=? AND last=?").get(...key, before);
  const right = db.query<{ last: string }, string[]>(
    "SELECT last FROM work_interval WHERE user=? AND seat=? AND store=? AND first=?").get(...key, after);
  if (left) db.run("DELETE FROM work_interval WHERE user=? AND seat=? AND store=? AND last=?", [...key, before]);
  if (right) db.run("DELETE FROM work_interval WHERE user=? AND seat=? AND store=? AND first=?", [...key, after]);
  const interval = db.run("INSERT INTO work_interval VALUES(?,?,?,?,?)", [...key, left?.first ?? seq, right?.last ?? seq]);
  placeDerived(db, binding.scope, destination, binding.session, { table: "work_link", row: link.lastInsertRowid,
    interval: interval.lastInsertRowid, store: binding.store, generation });
}

export function workEvidence(host: WorkHost, binding: WorkBinding) {
  function verify(db: Database, event: WorkEvent) {
    const b = current(host, binding, "record");
    const { scope, store } = binding;
    requireWork(db === host.db && db.inTransaction && fits(event, b.inputBytes) && event.sourceStore === store &&
      event.id && event.rev && event.generation === scope.generation && digest(event.scope) === digest(scope.path) &&
      /^[1-9][0-9]*$/.test(event.seq) && event.work.assignment && event.work.attempt &&
      event.audience.length > 0 && event.audience.length <= b.scan);
    const proof = host.producer(db, event.id);
    requireWork(proof && fits(proof, b.inputBytes) && digest(proof.event) === digest(event));
    // Work messages can also have kind "delivery" without request coverage.
    // Only the producer's exact outbox event may carry an observation.
    const { delivery } = proof;
    if (delivery !== null) {
      requireWork(event.kind === "delivery" && delivery && delivery.id === event.causeId
        && delivery.source.rev === event.rev && digest(delivery.source) === digest(event.payloadRef)
        && event.audience.length === 1 && delivery.recipient === event.audience[0]
        && delivery.request && delivery.recipient && delivery.conversation);
      const last = delivery.acknowledgedSeq ?? delivery.responseSeq ?? delivery.sentSeq ?? delivery.visibleSeq
        ?? delivery.placedSeq ?? delivery.offeredSeq;
      requireWork(typeof last === "string" && /^[1-9][0-9]*$/.test(last) && BigInt(last) < BigInt(event.seq));
    }
    return proof;
  }
  const evidence: WorkEvidence = host.evidence({
    producer(db, event) {
      const { delivery } = verify(db, event);
      // Inbox duplicates skip intake. Recheck the original coverage under
      // today's grant as well. A different, otherwise valid next stage cannot
      // be published under this event. Roll back if verification wrote a row.
      if (delivery && db.query("SELECT 1 FROM work_link WHERE user=? AND seat=? AND store=? AND event=?")
        .get(...source(binding), event.id)) {
        const changes = db.query<{ n: string }, []>("SELECT CAST(total_changes() AS TEXT) AS n");
        const before = changes.get();
        requireWork(before, "unavailable");
        evidence.delivery(db, delivery);
        requireWork(changes.get()?.n === before.n, "conflict");
      }
      return true;
    },
    intake(db, event) {
      const { delivery } = verify(db, event);
      link(db, binding, event, evidence.path);
      if (delivery) {
        // A coverage recipient can differ from the supervisor observing the
        // event. EvidenceService verifies that recipient's own request proof.
        requireWork(delivery.request && delivery.recipient && delivery.conversation);
        evidence.delivery(db, delivery);
      }
      requireWork(host.changed(db, event, watermark(db, binding).through) === undefined);
      if (binding.requestClock) verify(db, event);
    },
  });
  return evidence;
}

// Resolve a public continuation from an event the caller may still see.
// Raw store offsets would expose other assignments sharing the same clock.
export function afterEvent(host: WorkHost, binding: WorkBinding, assignment: string, id: string): Sequence {
  const db = host.db;
  const b = current(host, binding, "events");
  requireWork(fits(id, b.inputBytes), "overloaded");
  const row = db.query<{ position: Sequence }, string[]>(`
    SELECT position FROM work_link WHERE user=? AND seat=? AND store=? AND event=? AND path=? AND generation=?`)
    .get(...source(binding), id, digest(binding.scope.path), binding.scope.generation);
  const event = row && host.producer(db, id)?.event;
  requireWork(row && event && fits(event, b.inputBytes) && event.id === id && event.work.assignment === assignment &&
    event.sourceStore === binding.store && event.seq === row.position && event.generation === binding.scope.generation &&
    digest(event.scope) === digest(binding.scope.path) && event.audience.includes(binding.reader) &&
    host.visible(db, "events", event) === true);
  return row.position;
}

// An exact reference for scene_dependency. Resolve state from the durable
// producer, never from a later slot, another attempt or an idle execution.
export function status(host: WorkHost, binding: WorkBinding, work: WorkRef) {
  const b = current(host, binding, "read");
  requireWork(fits(work, b.inputBytes), "overloaded");
  const db = host.db;
  const row = db.query<{ event: string; position: Sequence; generation: string; revision: string }, string[]>(`
    SELECT event,position,generation,revision FROM work_link
    WHERE user=? AND seat=? AND store=? AND path=? AND work=? AND transition=1
    ORDER BY length(position) DESC,position DESC LIMIT 1`).get(...source(binding), digest(binding.scope.path), workKey(work));
  if (!row || row.generation !== binding.scope.generation) return null;
  const proof = host.producer(db, row.event);
  if (!proof || !fits(proof.event, b.inputBytes) || proof.event.id !== row.event ||
      proof.event.sourceStore !== binding.store || proof.event.generation !== row.generation ||
      digest(proof.event.scope) !== digest(binding.scope.path) || !transition(proof.event.kind) ||
      proof.event.rev !== row.revision || proof.event.seq !== row.position ||
      digest(work) !== digest(proof.event.work) || !proof.event.audience.includes(binding.reader) ||
      !host.visible(db, "read", proof.event)) return null;
  const { through, high } = watermark(db, binding);
  if (through !== high) return { state: "unknown" as const };
  return { state: proof.event.kind, revision: row.revision, event: row.event };
}
