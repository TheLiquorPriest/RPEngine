import { expect, test } from "bun:test";
import type { Delivery, WorkEvent } from "../../src/shared/host-contracts";
import { retainedSources, retainedBackup, unplaced } from "../../src/app/retained";
import { problemsOf } from "../../src/app/routes";
import type { DependencyEdit } from "../../src/shared/api/dependencies";
import { DependencyWaits, type DependencyCheckpoint, type DependencySignal } from "../../src/turn/dependencies/wait";
import { USER } from "../store/fixtures";
import { fixture, protectedReference, edge, work, ref, signal, target } from "./dependencies-fixture";

test("page press, recorded reason, CAS and receipt survive migration and restart", async () => {
  const f = await fixture();
  const [list, set, revise] = f.mounted.routes;
  const auth = { user: USER, access: "page", listener: "tcp",
    credential: { kind: "web", hash: "fixture", madeBy: null, until: null } } as const;
  const call = { auth, user: USER, params: { chat: f.chat }, signal, query: {} };
  const { action, ...args } = edge;
  const body = { ...args, op: "page" };
  expect(problemsOf(set.body!, { ...body, scope: f.cut.scope })).not.toEqual([]);
  expect(problemsOf(set.body!, body)).toEqual([]);
  await expect(Promise.resolve(set.handle({ ...call, body }))).rejects.toThrow("forbidden");
  f.admit(edge, body.op);
  const item = await set.handle({ ...call, body });
  expect(problemsOf(set.reply, item)).toEqual([]);
  expect(item.state).toBe("pending");
  await f.restart();
  const { db } = f;
  expect(await unplaced(db, USER)).toBe(false);
  expect(await retainedBackup(db, USER)).toBe(true);
  const plan = await db.all<{ "QUERY PLAN": string }>(
    'EXPLAIN SELECT 1 FROM dependency_choice WHERE "user" = $1 LIMIT 1',
    [USER],
  );
  const indexes = await db.all<{ indexname: string }>(
    "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'dependency_choice'",
  );
  expect(plan.length).toBeGreaterThan(0);
  expect(indexes.length).toBeGreaterThan(0);
  expect(await retainedSources(db, USER, f.chat, "session", f.cut.scope.session)).toBe(true);
  expect(await retainedSources(db, USER, f.chat, "run", f.cut.run)).toBe(true);
  expect(await retainedSources(db, USER, f.chat, "session", "other")).toBe(false);
  expect(await set.handle({ ...call, body })).toEqual(item);
  expect(f.facts.wakes).toEqual([item.decisionRev]);
  const page = await list.handle({ ...call, query: target, body: undefined });
  expect(problemsOf(list.reply, page)).toEqual([]);
  expect(page.items).toEqual([item]);
  await expect(Promise.resolve(list.handle({ ...call, query: { ...target, beat: "other" }, body: undefined }))).rejects.toThrow("forbidden");
  expect(f.facts.released).toBe(4);
  expect(JSON.stringify(page)).not.toContain("executive");
  const drop = { ...target, id: edge.id, choice: "drop", expectedRev: item.decisionRev,
    sourceRefs: ["revision"], reasonRef: "correction" } as const;
  const change = { ...drop, sourceRefs: [...drop.sourceRefs] };
  f.admit({ ...change, action: "reconsider" }, "remove");
  const removed = await revise.handle({ ...call, body: { ...change, op: "remove" } });
  expect(removed.state).toBe("removed");
  expect((await (await f.service).gate(target, "reply.release")).ready).toBeTrue();
  await expect(f.save({ ...change, action: "reconsider" }, "late")).rejects.toThrow("stale");
  await expect(f.save({ ...edge, id: "unrelated" }, "page")).rejects.toThrow("conflict");
  expect(await f.save(edge, "page")).toEqual(item);
  expect(await f.db.all(
    "SELECT conname FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid WHERE c.contype = 'f' AND NOT c.convalidated AND t.relname IN ('dependency', 'dependency_choice')",
  )).toEqual([]);
});

test("a private witness gates only the chosen doorway beat at the chosen stage", async () => {
  const f = await fixture();
  const service = await f.service;
  const early = await service.gate(target, "reply.release");
  expect(early.ready).toBeTrue();
  await f.save();
  await f.save({ ...edge, action: "reconsider", choice: "add", mode: "reference", id: "books" }, "read");
  await f.save({ ...edge, mode: "optional", id: "storm" }, "plan");
  f.facts.clock += 120;
  const gate = await service.gate(target, "reply.release");
  expect(gate.blocked[0]).toMatchObject({ freshness: "current", backgroundMs: 139, inputToReleaseMs: null });
  expect(gate.blocked.map(d => [d.id, d.waitMs])).toEqual([["intercept", 120]]);
  expect((await service.gate(target, "draft.accept")).ready).toBeTrue();
  expect((await (await f.forBeat("shelf")).gate({ ...target, beat: "shelf" }, "reply.release")).ready).toBeTrue();
  const receipt = await f.complete();
  receipt.delivery.status = "offered";
  expect((await service.gate(target, "reply.release")).ready).toBeFalse();
  receipt.delivery.status = "response";
  receipt.incarnation = "other";
  expect((await service.gate(target, "reply.release")).ready).toBeFalse();
  receipt.incarnation = f.cut.incarnation;
  delete receipt.delivery.responseSeq;
  expect((await service.gate(target, "reply.release")).ready).toBeFalse();
  receipt.delivery.responseSeq = "9";
  receipt.reader = "other";
  expect((await service.gate(target, "reply.release")).ready).toBeFalse();
  receipt.reader = f.cut.reader;
  const ready = await service.gate(target, "reply.release");
  expect(ready.ready).toBeTrue();
  expect(ready.pins).toContainEqual(ref("observation"));
  expect(ready.pins).toContainEqual(ref("received-observation"));
  await f.writes.run(db => service.atWriter(db, target, "reply.release", ready.stamp));
  await expect(f.writes.run(db => service.atWriter(db, target, "reply.release", early.stamp))).rejects.toThrow("stale");
  receipt.receipt = ref("new-delivery");
  await expect(f.writes.run(db => service.atWriter(db, target, "reply.release", ready.stamp))).rejects.toThrow("stale");
  receipt.receipt = ref("received-observation");
  f.facts.stale.add("hint");
  await expect(f.writes.run(db => service.atWriter(db, target, "reply.release", ready.stamp))).rejects.toThrow("stale");
  expect((await service.gate(target, "reply.release")).blocked[0]!.state).toBe("stale");
  f.facts.hidden.add("hint");
  expect(await service.list({ ...target, action: "list" }, signal)).toEqual({ items: [], next: null });
  await expect(service.gate(target, "reply.release")).rejects.toThrow("forbidden");
  await expect(f.save()).rejects.toThrow("forbidden");
});

test("loss and replacement never satisfy an old result or delivery, a later correction requires an explicit choice", async () => {
  const f = await fixture();
  const received = await f.complete();
  f.facts.stale.add("hint");
  await expect(f.save({ ...edge, stage: "draft" })).rejects.toThrow("stale");
  expect(await f.db.get("SELECT count(*)::int n FROM dependency_choice")).toEqual({ n: 0 });
  f.facts.stale.delete("hint");
  const first = await f.save({ ...edge, stage: "draft" });
  expect(first.request).toBe("seen-observation");
  received.delivery.form = "missing";
  expect((await (await f.service).gate(target, "draft.edit")).blocked[0]!.state).toBe("stale");
  await f.complete("replacement");
  expect((await (await f.service).gate(target, "draft.accept")).ready).toBeFalse();
  await f.later();
  const corrected = { ...target, consumingInput: "correction" };
  expect((await (await f.service).gate(corrected, "reply.release")).ready).toBeTrue();
  expect((await (await f.service).list({ ...corrected, action: "list" }, signal)).items[0]).toMatchObject({ state: "superseded", inputToReleaseMs: 1 });
  await expect((await f.service).gate(target, "reply.release")).rejects.toThrow("forbidden");
  await f.complete("corrected");
  const revise: DependencyEdit = { ...edge, ...corrected, action: "reconsider", choice: "change", expectedRev: first.decisionRev,
    version: "v2", reasonRef: "corrected-sight", sourceRefs: ["updated"] };
  f.facts.stale.add("hint");
  f.facts.stale.add("updated");
  await expect(f.save(revise, "second")).rejects.toThrow("stale");
  expect((await (await f.service).list({ ...corrected, action: "list" }, signal)).items[0]!.decisionRev).toBe(first.decisionRev);
  f.facts.stale.delete("updated");
  const second = await f.save(revise, "second");
  expect(second.result).toBe("corrected");
  expect(second.decisionRev).not.toBe(first.decisionRev);
  expect((await (await f.service).gate(corrected, "reply.release")).ready).toBeTrue();
  await expect(f.save(revise, "old")).rejects.toThrow("stale");
});

test("immutable command, authority and producer race checks, abort and atomic rollback", async () => {
  const f = await fixture();
  const unsigned = { ...edge, reasonRef: "other" };
  f.admit(edge, "write");
  await expect((await f.service).decide(unsigned, "write", signal)).rejects.toThrow("forbidden");
  await expect(f.save({ ...edge, sourceRefs: [] })).rejects.toThrow("invalid");
  await expect(f.save({ ...edge, version: "other" })).rejects.toThrow("stale");
  await expect(f.save({ ...edge, attempt: "other" })).rejects.toThrow("stale");
  await expect(f.save({ ...edge, reasonRef: "absent" })).rejects.toThrow("forbidden");
  const race = f.save();
  f.facts.authorized = false;
  await expect(race).rejects.toThrow("forbidden");
  f.facts.authorized = true;
  const version = f.save();
  f.proof.head.rev = "two";
  await expect(version).rejects.toThrow("stale");
  f.proof.head.rev = "v1";
  f.facts.rollback = true;
  await expect(f.save()).rejects.toThrow("unavailable");
  expect(await f.db.all("SELECT * FROM dependency")).toHaveLength(0);
  expect(await f.db.all("SELECT * FROM dependency_choice")).toHaveLength(0);
  expect(f.facts.wakes).toHaveLength(0);
  f.facts.rollback = false;
  const input = structuredClone(edge);
  const first = f.save(input);
  input.sourceRefs.push("other");
  const second = f.save();
  expect(await first).toEqual(await second);
  expect(f.facts.wakes).toHaveLength(1);
  const cancelled = new AbortController();
  f.admit(edge, "press");
  cancelled.abort();
  await expect((await f.service).decide(edge, "press", cancelled.signal)).rejects.toThrow();
  f.cut.paused = true;
  await expect(f.save()).rejects.toThrow("unavailable");
  f.cut.paused = false;
  f.cut.head = "moved";
  await expect((await f.service).gate(target, "draft.accept")).rejects.toThrow("stale");
});

test("a committed receiving observation survives reopen, rechecks rights and refuses a changed writer", async () => {
  const f = await fixture();
  const read = await f.complete();
  const saved = await f.save();
  expect(saved.state).toBe("satisfied");
  await f.restart();
  expect(await f.save()).toEqual(saved);
  expect(f.facts.wakes).toEqual([saved.decisionRev]);
  for (const table of ["dependency", "dependency_choice", "evidence_revision"]) {
    expect(await f.db.get("SELECT count(*)::int n FROM " + table)).toEqual({ n: 1 });
  }
  const observed = f.events.get(read.event)!;
  for (const read of f.requests.values()) {
    expect((await f.receiver.port.record(f.cut.scope, f.events.get(read.event)!.event)).status).toBe("duplicate");
  }
  expect(await f.db.get("SELECT count(*)::int n FROM delivery")).toEqual({ n: 5 });
  expect(await f.db.get("SELECT count(*)::int n FROM event_inbox")).toEqual({ n: 7 });
  expect(await unplaced(f.db, USER)).toBe(false);
  expect(await f.db.all('SELECT store, generation FROM evidence_peer WHERE "user"=$1 ORDER BY store', [USER]))
    .toEqual(["coverage", "events", "local"].map(store => ({ store, generation: f.cut.scope.generation })));
  const service = await f.service;
  const gate = await service.gate(target, "reply.release");
  expect(gate.ready).toBeTrue();
  const release = () => f.writes.run(db => service.atWriter(db, target, "reply.release", gate.stamp));
  const queued = release();
  f.facts.authorized = false;
  await expect(queued).rejects.toThrow("forbidden");
  f.facts.authorized = true;
  const original = f.cut.scope;
  f.cut.scope = { ...original, principal: "other" };
  await expect(release()).rejects.toThrow("forbidden");
  f.cut.scope = original;
  f.cut.reader = "other";
  await expect(release()).rejects.toThrow("forbidden");
  f.cut.reader = "writer";
  f.cut.incarnation = "another";
  await expect(release()).rejects.toThrow("forbidden");
  f.cut.incarnation = "one";
  f.facts.visible = false;
  await expect(release()).rejects.toThrow("forbidden");
  expect((await service.list({ ...target, action: "list" }, signal)).items).toEqual([]);
  await expect(f.save()).rejects.toThrow("forbidden");
  f.facts.visible = true;
  await release();
  f.facts.target = false;
  await expect(release()).rejects.toThrow("stale");
  f.facts.target = true;
  f.proof.basis = { ...f.proof.basis, sources: [ref("another")] };
  await expect(release()).rejects.toThrow("stale");
  f.proof.basis = { ...f.proof.basis, sources: [] };
  await release();
  f.placement.generation = "replaced";
  await expect(release()).rejects.toThrow("stale");
  f.placement.generation = "child";
  observed.event.scope = { ...observed.event.scope, branch: "swipe" };
  await expect(release()).rejects.toThrow("stale");
  observed.event.scope = f.cut.scope.path;
  f.proof.version.detail.digest = "changed";
  await expect(release()).rejects.toThrow("stale");
});

test("the bridge independently checks the transition, payload, executor and producer generations", async () => {
  const f = await fixture();
  await f.complete();
  const completed = f.events.get("event-2")!.event;
  const original = structuredClone(completed);
  for (const changed of [
    { rev: "changed" }, { generation: "other" }, { kind: "failed" }, { payloadRef: ref("replacement") },
    { work: { ...work, attempt: "other" } }, { scope: { ...completed.scope, epoch: "other" } },
  ]) {
    Object.assign(completed, changed);
    await expect(f.save()).rejects.toThrow("stale");
    Object.assign(completed, original);
  }
  f.proof.head.current!.generation = "other";
  await expect(f.save()).rejects.toThrow("stale");
  f.proof.head.current!.generation = "child";
  f.proof.head.detail.rev = "other";
  await expect(f.save()).rejects.toThrow("stale");
  f.proof.head.detail.rev = f.proof.head.rev;
  expect((await f.save()).state).toBe("satisfied");
});

test("a missing submission or switch on the same attempt cannot satisfy a saved link", async () => {
  const f = await fixture();
  await f.complete();
  await f.save();
  const original = f.proof.head.current!;
  f.proof.head.current = null;
  expect((await (await f.service).gate(target, "reply.release")).ready).toBeFalse();
  f.proof.head.current = { ...original, submission: "switched" };
  expect((await (await f.service).gate(target, "reply.release")).ready).toBeFalse();
});

test("a changed submission is not proved by the same piece and attempt", async () => {
  const f = await fixture();
  await f.complete();
  await f.save();
  f.proof.head.current!.submission = "switched";
  expect((await (await f.service).gate(target, "reply.release")).ready).toBeFalse();
});

test("a newer material revision blocks release, first use and reconsideration against the old source", async () => {
  const f = await fixture();
  const { delivery: { source } } = await f.complete();
  const saved = await f.save();
  const ready = await (await f.service).gate(target, "reply.release");
  expect(ready.ready).toBeTrue();
  const replacement = { ...source, rev: "two", digest: ref("replacement").digest };
  await f.writes.run(db => f.evidence.append(db, {
    origin: "newer", author: "witness", type: "observation", producer: work, audience: [f.cut.reader],
    fields: [], basis: f.proof.basis, material: { source: replacement, size: "replacement".length, unit: "utf16", mode: "required" },
  }, source));
  await expect(f.writes.run(async db => (await f.service).atWriter(db, target, "reply.release", ready.stamp))).rejects.toThrow("stale");
  await f.restart();
  expect((await (await f.service).gate(target, "reply.release")).blocked[0]!.state).toBe("stale");
  await expect(f.save({ ...edge, id: "new" }, "first-use")).rejects.toThrow("stale");
  await expect(f.save({ ...edge, action: "reconsider", choice: "change", expectedRev: saved.decisionRev,
    reasonRef: "new-hint" }, "correction")).rejects.toThrow("stale");
  expect(await f.db.get("SELECT count(*)::int n FROM dependency_choice")).toEqual({ n: 1 });
});

test("a forged whole observation cannot satisfy the receiving minimum", async () => {
  const f = await fixture();
  const read = await f.complete();
  await f.save();
  read.delivery.size = 1;
  read.delivery.span = { from: 0, to: 1, part: "body", digest: "other" };
  expect((await (await f.service).gate(target, "reply.release")).ready).toBeFalse();
});

test("whole claims with a changed source, digest, recipient or size fail at intake without partial writes", async () => {
  const f = await fixture();
  const { offered, admitted, visible, transport, response } = await f.result();
  await f.receive(offered);
  await f.receive(admitted);
  for (const change of [
    { source: ref("other") }, { recipient: "other" }, { source: { ...visible.source, rev: "two" } },
    { size: 1, span: { ...visible.span!, to: 6 } }, { span: { ...visible.span!, digest: "other" } }, { placedSeq: "4" },
  ] satisfies Partial<Delivery>[]) await expect(f.receive({ ...visible, ...change })).rejects.toThrow();
  expect(await f.db.get("SELECT count(*)::int n FROM delivery")).toEqual({ n: 2 });
  expect(await f.db.get("SELECT count(*)::int n FROM event_inbox")).toEqual({ n: 4 });
  await f.receive(visible);
  await expect(f.receive(response)).rejects.toThrow("conflict");
  await expect(f.receive({ ...transport, span: { ...transport.span!, part: "other" } })).rejects.toThrow("conflict");
  expect((await f.save()).state).toBe("pending");
  expect((await (await f.service).gate(target, "reply.release")).ready).toBeFalse();
  expect(await f.db.get("SELECT count(*)::int n FROM delivery")).toEqual({ n: 3 });
});

test("each minimum uses its own event and span, including after a shifted wire mapping and restart", async () => {
  const f = await fixture();
  const id = "door-🔑";
  const { material, history, recipient } = await protectedReference(id);
  expect(material).toMatchObject({ size: 9, unit: "bytes", source: { digest: ref(id).digest } });
  expect(history.items.map(row => row.status)).toEqual(["offered", "unknown"]);
  const { offered, admitted, visible, transport, response } = await f.result(id, material);
  // This other actor's history grants neither visibility nor a receipt.
  for (const item of history.items) {
    expect(item).toMatchObject({ source: material.source, form: "unknown", recipient });
    await expect(f.writes.run(db => f.evidence.delivery(db, item))).rejects.toThrow("forbidden");
  }
  expect(await f.db.get("SELECT count(*)::int n FROM delivery")).toEqual({ n: 0 });
  // A distinct authenticated receiving request for the same immutable source.
  const stages = [offered, admitted, visible, transport, response];
  const minima = ["request-visible", "transport", "response"] as const;
  for (const minimum of minima) {
    await f.save({ ...edge, minimum, id: minimum }, minimum);
  }
  const gate = async () => (await f.service).gate(target, "reply.release");
  for (const [index, step] of stages.entries()) {
    await f.receive(step);
    expect((await gate()).blocked.map(item => item.minimum)).toEqual(minima.slice(Math.max(index - 1, 0)));
  }
  const ready = await gate();
  expect(ready.ready).toBeTrue();
  expect(ready.pins).toContainEqual(material.source);
  expect(offered.size).toBe(9);
  expect(visible.size).toBe(7);
  await f.restart();
  const rows = await f.db.all<{ body: string }>("SELECT body FROM delivery ORDER BY seq");
  expect(rows.map(r => JSON.parse(r.body))).toEqual(stages);
  await f.writes.run(async db => (await f.service).atWriter(db, target, "reply.release", ready.stamp));
  const { pageRows } = f.facts.limits;
  f.facts.limits.pageRows = 1;
  const ask = { ...target, action: "list" } as const;
  const svc = await f.service;
  let page = await svc.list(ask, signal);
  for (const stage of stages.slice(2)) {
    expect(page.items).toMatchObject([{ version: "v1", minimum: stage.status, request: stage.request, result: id, state: "satisfied" }]);
    if (page.next) page = await svc.list({ ...ask, cursor: page.next }, signal);
  }
  expect(page.next).toBeNull();
  f.facts.limits.pageRows = pageRows;
  const view = f.requests.get("request-visible")!;
  view.delivery.span = transport.span;
  expect((await gate()).blocked.map(i => i.minimum)).toEqual(["request-visible"]);
  await expect(f.writes.run(async db => (await f.service).atWriter(db, target, "reply.release", ready.stamp))).rejects.toThrow("stale");
  view.delivery.span = visible.span;
  const sent = f.requests.get("transport")!;
  sent.reader = "other";
  expect((await gate()).blocked.map(i => i.minimum)).toEqual(["transport"]);
  sent.reader = f.cut.reader;
  // A retained response cannot reconstruct a missing wire observation.
  await f.writes.run(async db => {
    await db.run("DELETE FROM delivery WHERE id=$1 AND body::jsonb ->> 'status' = 'transport'", [transport.id]);
  });
  await f.restart();
  expect((await gate()).blocked.map(i => i.minimum)).toEqual(["transport", "response"]);
  await expect(f.writes.run(async db => (await f.service).atWriter(db, target, "reply.release", ready.stamp))).rejects.toThrow("stale");
});

test("an unproved transport and answer cannot upgrade the proved request", async () => {
  const f = await fixture();
  const { offered, admitted, visible, response } = await f.result("reference", {
    source: ref("reference"), size: 9, unit: "utf16", mode: "reference",
  });
  for (const d of [offered, admitted, visible]) await f.receive(d);
  const wire: Delivery = { ...offered, status: "transport", placedSeq: admitted.placedSeq, visibleSeq: visible.visibleSeq };
  await f.receive(wire);
  await expect(f.receive(response)).rejects.toThrow("conflict");
  await f.receive({ ...wire, status: "response", responseSeq: "11" });
  expect((await f.save({ ...edge, minimum: "request-visible" })).state).toBe("satisfied");
  for (const minimum of ["transport", "response"] as const) {
    expect((await f.save({ ...edge, minimum, id: minimum }, minimum)).state).toBe("pending");
  }
  expect((await (await f.service).gate(target, "reply.release")).blocked.map(i => i.minimum)).toEqual(["transport", "response"]);
});

test("independent visit, payload and reader caps with cut-bound cursors", async () => {
  const f = await fixture();
  await f.save();
  await f.save({ ...edge, id: "second" }, "second");
  const ask = { ...target, action: "list" } as const;
  const caps = f.facts.limits;
  caps.pageRows = 1;
  const svc = await f.service;
  const page = await svc.list(ask, signal);
  expect(page.items.map(i => i.id)).toEqual([edge.id]);
  const cursor = page.next!;
  expect((await svc.list({ ...ask, cursor }, signal)).items[0]!.id).toBe("second");
  await expect(svc.list({ ...ask, cursor, beat: "elsewhere" }, signal)).rejects.toThrow("forbidden");
  f.cut.stamp = "moved";
  await expect((await f.service).list({ ...ask, cursor }, signal)).rejects.toThrow("stale");
  caps.pageBytes = 5;
  await expect((await f.service).list(ask, signal)).rejects.toThrow("unavailable");
  caps.pageBytes = 2000;
  caps.readSources = 1;
  await expect((await f.service).gate(target, "reply.release")).rejects.toThrow("unavailable");
  caps.readSources = 20;
  caps.readBytes = 100;
  await expect((await f.service).list(ask, signal)).rejects.toThrow("unavailable");
});

test("one passive checkpoint, ordered replay, failed sibling, interruption, detach and retry", async () => {
  const f = await fixture();
  const saved = await f.save();
  const waits = new DependencyWaits();
  let emit: (e: DependencySignal) => void = () => { throw Error("detached"); };
  let stopped = 0;
  const port: DependencyCheckpoint = {
    sourceStore: "events", current: () => null,
    join: { id: "join", caller: { assignment: "executive", attempt: "exec" }, assignment: "watch",
      rev: "one", selector: "one", detail: ref("selection"), checkpoint: "cp", generation: "boot", watermark: "1",
      state: "waiting", ready: 0, pending: 1 },
    listen(fn) { emit = fn; return () => { stopped++; }; },
  };
  function send(seq: WorkEvent["seq"], kind: WorkEvent["kind"], piece = work.piece) {
    emit({ kind: "work", event: { seq, id: seq, work: { ...work, piece }, scope: f.cut.scope.path,
      generation: "boot", sourceStore: "events", kind, at: 1, audience: ["writer"], rev: "one" } });
  }
  const svc = await f.service;
  const wait = () => waits.wait(svc, target, "reply.release", port, signal);
  const pending = wait();
  await expect(wait()).rejects.toThrow("conflict");
  send("2", "failed", "sibling");
  send("3", "progress");
  send("3", "question");
  send("2", "paused");
  emit({ kind: "interrupt", reason: "input" });
  expect(await pending).toEqual({ interrupted: "input" });
  for (const reason of ["deadline", "detached", "pause", "stale"] as const) {
    const next = wait();
    emit({ kind: "interrupt", reason });
    expect(await next).toEqual({ interrupted: reason });
    expect((await svc.gate(target, "reply.release")).ready).toBeFalse();
  }
  const question = wait();
  send("4", "question");
  expect(await question).toEqual({ interrupted: "question" });
  const failed = wait();
  await f.transition("failed");
  send("4", "failed");
  const outcome = await failed;
  expect("gate" in outcome && outcome.gate.blocked[0]!.repair).toContain("retry");
  expect(await f.writes.run(db => svc.retry(db, target, edge.id, saved.decisionRev))).toMatchObject({ work });
  expect(stopped).toBe(7);
  await f.transition("running");
  const rejoined = wait();
  await f.complete();
  send("5", "completed");
  const replay = await rejoined;
  expect("gate" in replay && replay.gate.ready).toBeTrue();
  expect(stopped).toBe(8);
});
