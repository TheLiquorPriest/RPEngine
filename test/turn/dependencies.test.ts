import { expect, test } from "bun:test";
import type { WorkEvent } from "rp-harness/contract";
import { retainedSources, retainedBackup, unplaced } from "../../src/app/retained";
import { problemsOf } from "../../src/app/routes";
import type { DependencyEdit } from "../../src/shared/api/dependencies";
import { dependencyRoutes } from "../../src/turn/dependency-routes";
import { DependencyWaits, type DependencyCheckpoint, type DependencySignal } from "../../src/turn/dependencies/wait";
import { USER } from "../store/fixtures";
import { fixture, edge, work, ref, signal, target } from "./dependencies-fixture";

test("page press, recorded reason, CAS and receipt survive migration and restart", async () => {
  const f = await fixture();
  const [list, set, revise] = dependencyRoutes({ page: async () => f.host });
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
  const { db } = f.host.evidence;
  expect(unplaced(db, USER)).toBe(false);
  expect(retainedBackup(db, USER)).toBe(true);
  const plan = db.query<{ detail: string }, [string]>(
    "EXPLAIN QUERY PLAN SELECT 1 FROM dependency_choice WHERE user=? LIMIT 1").all(USER);
  expect(plan.some(row => row.detail.startsWith("SEARCH dependency_choice"))).toBe(true);
  expect(retainedSources(db, USER, f.chat, "session", f.cut.scope.session)).toBe(true);
  expect(retainedSources(db, USER, f.chat, "run", f.cut.run)).toBe(true);
  expect(retainedSources(db, USER, f.chat, "session", "other")).toBe(false);
  expect(await set.handle({ ...call, body })).toEqual(item);
  expect(f.facts.wakes).toEqual([item.decisionRev]);
  const page = await list.handle({ ...call, query: target, body: undefined });
  expect(problemsOf(list.reply, page)).toEqual([]);
  expect(page.items).toEqual([item]);
  expect(JSON.stringify(page)).not.toContain("executive");
  const drop = { ...target, id: edge.id, choice: "drop", expectedRev: item.decisionRev,
    sourceRefs: ["revision"], reasonRef: "correction" } as const;
  const change = { ...drop, sourceRefs: [...drop.sourceRefs] };
  f.admit({ ...change, action: "reconsider" }, "remove");
  const removed = await revise.handle({ ...call, body: { ...change, op: "remove" } });
  expect(removed.state).toBe("removed");
  expect(f.service.gate(target, "reply.release").ready).toBeTrue();
  await expect(f.save({ ...change, action: "reconsider" }, "late")).rejects.toThrow("stale");
  await expect(f.save({ ...edge, id: "unrelated" }, "page")).rejects.toThrow("conflict");
  expect(await f.save(edge, "page")).toEqual(item);
  expect(f.db.query("PRAGMA foreign_key_check").all()).toEqual([]);
});

test("a private witness gates only the chosen doorway beat at the chosen stage", async () => {
  const f = await fixture();
  const service = f.service;
  const early = service.gate(target, "reply.release");
  expect(early.ready).toBeTrue();
  await f.save();
  await f.save({ ...edge, action: "reconsider", choice: "add", mode: "reference", id: "books" }, "read");
  await f.save({ ...edge, mode: "optional", id: "storm" }, "plan");
  f.facts.clock += 120;
  const gate = service.gate(target, "reply.release");
  expect(gate.blocked[0]).toMatchObject({ freshness: "current", backgroundMs: 139, inputToReleaseMs: null });
  expect(gate.blocked.map(d => [d.id, d.waitMs])).toEqual([["intercept", 120]]);
  expect(service.gate(target, "draft.accept").ready).toBeTrue();
  expect(service.gate({ ...target, beat: "shelf" }, "reply.release").ready).toBeTrue();
  const receipt = f.complete();
  receipt.delivery.status = "offered";
  expect(service.gate(target, "reply.release").ready).toBeFalse();
  receipt.delivery.status = "response";
  receipt.incarnation = "other";
  expect(service.gate(target, "reply.release").ready).toBeFalse();
  receipt.incarnation = f.cut.incarnation;
  delete receipt.delivery.responseSeq;
  expect(service.gate(target, "reply.release").ready).toBeFalse();
  receipt.delivery.responseSeq = "6";
  const ready = service.gate(target, "reply.release");
  expect(ready.ready).toBeTrue();
  expect(ready.pins).toContainEqual(ref("observation"));
  expect(ready.pins).toContainEqual(ref("received"));
  await f.writes.run(db => service.atWriter(db, target, "reply.release", ready.stamp));
  await expect(f.writes.run(db => service.atWriter(db, target, "reply.release", early.stamp))).rejects.toThrow("stale");
  receipt.receipt = ref("new-delivery");
  await expect(f.writes.run(db => service.atWriter(db, target, "reply.release", ready.stamp))).rejects.toThrow("stale");
  receipt.receipt = ref("received");
  f.facts.stale.add("hint");
  await expect(f.writes.run(db => service.atWriter(db, target, "reply.release", ready.stamp))).rejects.toThrow("stale");
  expect(service.gate(target, "reply.release").blocked[0].state).toBe("stale");
  f.facts.hidden.add("hint");
  expect(service.list({ ...target, action: "list" }, signal)).toEqual({ items: [], next: null });
  expect(() => service.gate(target, "reply.release")).toThrow("forbidden");
  await expect(f.save()).rejects.toThrow("forbidden");
});

test("loss and replacement never satisfy an old result or delivery, a later correction requires an explicit choice", async () => {
  const f = await fixture();
  const received = f.complete();
  const first = await f.save({ ...edge, stage: "draft" });
  expect(first.request).toBe("seen");
  received.delivery.form = "missing";
  expect(f.service.gate(target, "draft.edit").blocked[0].state).toBe("stale");
  f.complete("replacement");
  expect(f.service.gate(target, "draft.accept").ready).toBeFalse();
  await f.later();
  const corrected = { ...target, consumingInput: "correction" };
  expect(f.service.gate(corrected, "reply.release").ready).toBeTrue();
  expect(f.service.list({ ...corrected, action: "list" }, signal).items[0]).toMatchObject({ state: "superseded", inputToReleaseMs: 1 });
  expect(() => f.service.gate(target, "reply.release")).toThrow("stale");
  f.complete("corrected");
  f.proof.versionRef.rev = "v2";
  const revise: DependencyEdit = { ...edge, ...corrected, action: "reconsider", choice: "change", expectedRev: first.decisionRev,
    version: "v2", reasonRef: "corrected-sight", sourceRefs: ["updated"] };
  f.facts.stale.add("hint");
  const second = await f.save(revise, "second");
  expect(second.result).toBe("corrected");
  expect(second.decisionRev).not.toBe(first.decisionRev);
  expect(f.service.gate(corrected, "reply.release").ready).toBeTrue();
  await expect(f.save(revise, "old")).rejects.toThrow("stale");
});

test("immutable command, authority and producer race checks, abort and atomic rollback", async () => {
  const f = await fixture();
  const unsigned = { ...edge, reasonRef: "other" };
  f.admit(edge, "write");
  await expect(f.service.decide(unsigned, "write", signal)).rejects.toThrow("forbidden");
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
  f.facts.rollback = true;
  await expect(f.save()).rejects.toThrow("unavailable");
  expect(f.db.query("SELECT * FROM dependency").all()).toHaveLength(0);
  expect(f.db.query("SELECT * FROM dependency_choice").all()).toHaveLength(0);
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
  await expect(f.service.decide(edge, "press", cancelled.signal)).rejects.toThrow();
  f.cut.paused = true;
  await expect(f.save()).rejects.toThrow("unavailable");
  f.cut.paused = false;
  f.cut.head = "moved";
  expect(() => f.service.gate(target, "draft.accept")).toThrow("stale");
});

test("independent visit, payload and reader caps with cut-bound cursors", async () => {
  const f = await fixture();
  await f.save();
  await f.save({ ...edge, id: "second" }, "second");
  const ask = { ...target, action: "list" } as const;
  const caps = f.facts.limits;
  caps.pageRows = 1;
  const page = f.service.list(ask, signal);
  expect(page.items.map(i => i.id)).toEqual([edge.id]);
  const cursor = page.next!;
  expect(f.service.list({ ...ask, cursor }, signal).items[0].id).toBe("second");
  expect(() => f.service.list({ ...ask, cursor, beat: "elsewhere" }, signal)).toThrow("stale");
  f.cut.stamp = "moved";
  expect(() => f.service.list({ ...ask, cursor }, signal)).toThrow("stale");
  caps.pageBytes = 5;
  expect(() => f.service.list(ask, signal)).toThrow("unavailable");
  caps.pageBytes = 2000;
  caps.readSources = 1;
  expect(() => f.service.gate(target, "reply.release")).toThrow("unavailable");
  caps.readSources = 20;
  caps.readBytes = 100;
  expect(() => f.service.list(ask, signal)).toThrow("unavailable");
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
  const wait = () => waits.wait(f.service, target, "reply.release", port, signal);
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
    expect(f.service.gate(target, "reply.release").ready).toBeFalse();
  }
  const question = wait();
  send("4", "question");
  expect(await question).toEqual({ interrupted: "question" });
  const failed = wait();
  f.proof.head.state = "failed";
  send("4", "failed");
  const outcome = await failed;
  expect("gate" in outcome && outcome.gate.blocked[0].repair).toContain("retry");
  expect(await f.writes.run(db => f.service.retry(db, target, edge.id, saved.decisionRev))).toMatchObject({ work });
  expect(stopped).toBe(7);
  f.proof.head.state = "running";
  port.listen = () => { f.complete(); return () => { stopped++; }; };
  const replay = await wait();
  expect("gate" in replay && replay.gate.ready).toBeTrue();
  expect(stopped).toBe(8);
});
