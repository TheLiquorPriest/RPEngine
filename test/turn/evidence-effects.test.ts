// §5.revisions, §5.recovery and §5.contracts. Invented records on the actual migration
// runner, application's WriteQueue and the store fixture used by store/undo.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  Basis, ContractFences, Delivery, FenceDecision, JsonValue, Receipt, Ref, ReleaseCut, TrustedScope, WorkEvent,
} from "rp-harness/contract";
import { openDatabase, WriteQueue } from "../../src/app/database";
import { migrate, Migrations } from "../../src/app/migrations";
import { STORE_MIGRATIONS } from "../../src/store/schema";
import { HARNESS_MIGRATIONS } from "../../src/turn/tables";
import { EVIDENCE_STEP } from "../../src/turn/evidence-tables";
import { EvidenceService, type RevisionRecord } from "../../src/turn/evidence";
import { EffectService, effectIntent, reversalArgs, type Command, type Writer } from "../../src/turn/effects";
import { engine, pay, testStore, USER } from "../store/fixtures";

const ref = (id: string, rev = "1"): Ref => ({ space: "harbor", id, rev, kind: "record", digest: id + "-" + rev });
const work = { assignment: "trip", attempt: "first", talk: "desk" };
const scope: TrustedScope = {
  host: "local", user: USER, principal: "owner", grant: ref("grant"), generation: "boot",
  chat: "c", path: { space: "harbor", branch: "north", epoch: "one", scene: "landing", input: "arrival" },
};
const basis = (...sources: Ref[]): Basis => ({ scope: scope.path, sources, reads: [], contracts: [] });
const audience = ["watcher"];
const revision = (source: Ref): RevisionRecord => ({
  origin: source.digest, material: { source, size: 12, unit: "utf16", mode: "reference" },
  author: "pilot", producer: work, fields: [], audience, type: "observation", basis: basis(),
});

// The Assistant owner supplies this immediately preceding step at integration.
const assistant = HARNESS_MIGRATIONS.find(s => s.version === 34) ?? {
  version: 34, name: "Assistant change invocation links", sql: `
ALTER TABLE talk_change ADD COLUMN invocation TEXT;
ALTER TABLE talk_change ADD COLUMN target TEXT;
CREATE INDEX talk_change_call ON talk_change (user, talk, call, invocation, at, change);
CREATE INDEX talk_change_origin ON talk_change (user, change, talk);`,
};

function open(file: string, backups: string | null = null) {
  const db = openDatabase(file, 2000);
  const migrations = new Migrations();
  migrations.add("store", STORE_MIGRATIONS);
  migrations.add("harness", [...HARNESS_MIGRATIONS.filter(s => s.version < 34), assistant, EVIDENCE_STEP]);
  const options = { user: USER, version: "new", backups, now: () => 1 };
  try {
    if (backups) {
      const previous = new Migrations();
      previous.add("store", STORE_MIGRATIONS);
      previous.add("harness", [...HARNESS_MIGRATIONS.filter(s => s.version < 34), assistant]);
      migrate(db, previous, { ...options, version: "old" });
      db.run("INSERT INTO kv VALUES(?,?,?)", [USER, "old", "kept"]);
      const outcome = migrate(db, migrations, options);
      expect(outcome.applied.map(s => s.version)).toEqual([35]);
      expect(outcome.backup).toBeTruthy();
      expect(db.query("SELECT value FROM kv WHERE user=? AND key='old'").get(USER)).toEqual({ value: "kept" });
    } else migrate(db, migrations, options);
    const writes = new WriteQueue(db, 20);
    const state = { allowed: true, grant: "1", branch: "north", visible: true, admitted: true, confirmed: true, fail: false };
    const evidence = new EvidenceService({
      db, writes, scope, recipient: "watcher", store: "local", rows: 12, bytes: 16000, now: () => 4,
      authorize: (_, caller, action) => action === "recover" || (state.allowed && caller.path.branch === state.branch && caller.grant.rev === state.grant),
      visible: (_, __, recipient, r) => state.visible && recipient === "watcher" && r.id !== "hidden",
      attest: () => state.admitted,
      observed: () => state.confirmed,
      external: (_, r) => r.id === "grant" ? "current" : "unknown",
      producer: (_, event) => event.sourceStore === "seat" && event.work.attempt === work.attempt,
      intake: (into, event) => {
        into.run("INSERT INTO kv VALUES(?,?,?)", [USER, event.id, event.seq]);
        if (state.fail) throw Error("intake");
      },
    });
    const effects = new EffectService(evidence, {
      registry: async () => ({ rev: "v1", actions: ["post"], roles: [], predicates: [] }),
      approve: (_, __, { intent }) => state.admitted && intent.actor === "owner"
        ? { bindingRev: "v1", checks: [], pinned: [], resources: [intent.target] } : undefined,
      disclose: () => state.visible,
      confirmed: (_, { intent }, r) => state.confirmed && r.destinationRef?.id === intent.target,
    });
    return { db, writes, state, evidence, effects, close: async () => { await writes.close(); db.close(); } };
  } catch (error) {
    db.close();
    throw error;
  }
}

const payment = { account: "acct_wren", cents: 25, currency: "coin" };
function command(op: string, mode: Command["mode"] = "local", args: JsonValue = payment, target = "acct_wren", from = basis()): Command {
  const intent = effectIntent({ op, index: 0, actor: "owner", kind: "post", origin: work, basis: from, target }, args);
  return { args, intent, mode, action: "post" };
}
const result: Writer = () => ({
  state: "committed", changes: [ref("change")], prior: [ref("before")], resultRefs: [ref("after")],
  original: 10, result: 9, destinationRef: ref("acct_wren"),
});

test("a retry joins one write, a second installment posts, and group Undo reverses real changes exactly once", async () => {
  const b = open(":memory:");
  const { db, writes, effects } = b;
  try {
    const { s, revision } = testStore({ db });
    await writes.run(() => s.createChat({ id: "c", revision }));
    const balance = () => s.headState("c").state.world.accounts.acct_wren ?? 0;
    const start = balance();
    const post = (ord: number): Writer => (into, _, own) => {
      expect(into).toBe(db);
      expect(into.inTransaction).toBe(true);
      const before = balance();
      const [change] = s.addOwnerChanges("c", engine(pay(payment.account, payment.cents, "Fare"))).changes;
      into.run("INSERT INTO talk_change(user,talk,change,tool,call,at,invocation,target) VALUES(?,?,?,?,?,?,?,?)",
        [USER, "desk", change.id, "pay", "call", 0, String(own), payment.account]);
      return { state: "committed", changes: [ref(String(change.id))], prior: [ref("funds", String(before))],
        resultRefs: [], original: before, result: change.id, unit: { group: "fares", ord } };
    };
    const first = command("one");
    const reservations = await Promise.all([effects.reserveIntent(first), effects.reserveIntent(first)]);
    expect(reservations.map(x => x.reserved)).toEqual([true, false]);
    await expect(effects.commitEffect(first, (...args) => {
      post(1)(...args);
      throw Error("cut");
    })).rejects.toThrow("cut");
    expect(balance()).toBe(start);
    expect(db.query("SELECT * FROM talk_change").get()).toBeNull();
    expect(effects.receipt("one", 0)?.receipt.state).toBe("pending");
    expect(effects.outbox(0).events).toHaveLength(1);
    const [one, replay] = await Promise.all([effects.commitEffect(first, post(1)), effects.commitEffect(first, post(1))]);
    expect(one).toEqual(replay);
    expect(one.original).toBe(start);
    expect(balance()).toBe(start - 25);
    await expect(effects.reserveIntent(command("one", "local", { ...payment, cents: 5 }))).rejects.toThrow("conflict");
    const second = command("two");
    await effects.reserveIntent(second);
    const two = await effects.commitEffect(second, post(2));
    expect(balance()).toBe(start - 50);
    expect(db.query("SELECT count(*) AS n FROM talk_change").get()).toEqual({ n: 2 });
    const versions = [two.receipt, one.receipt];
    const undo = command("reverse", "local", reversalArgs("fares", versions), "fares");
    await effects.reserveIntent(undo);
    await expect(effects.undoGroup(undo, "fares", versions, () => "changed_since")).rejects.toThrow("changed_since");
    expect(balance()).toBe(start - 50);
    await effects.undoGroup(undo, "fares", versions, (into, members, own) => {
      expect(members.map(m => m.result)).toEqual([two.result, one.result]);
      const done = s.undo(members.map(m => Number(m.result)));
      if (done.left.length) return "remainder";
      return { ...result(into, null, own), changes: done.changes.map(c => ref(String(c.id))) };
    });
    expect(balance()).toBe(start);
    expect((await effects.commitEffect(first, post(1))).receipt.state).toBe("reversed");
    expect((await effects.reserveIntent(second)).outcome.receipt.state).toBe("reversed");
    expect(balance()).toBe(start);
    b.state.visible = false;
    expect(() => effects.receipt("one", 0)).toThrow("forbidden");
  } finally { await b.close(); }
});

test("source CAS, absence, unknown, visibility and read-only pinned pages distinguish independent evidence", async () => {
  const b = open(":memory:");
  const { writes, evidence: e, db } = b;
  try {
    const [door, witness, note, book, other] = ["door", "witness", "note", "book", "other"].map(id => ref(id));
    const edge = (from: Ref, to: Ref) => ({ id: to.id, from, to, producer: work, audience });
    await writes.run(into => {
      for (const r of [door, witness, note, book, other]) e.append(into, revision(r), null);
      e.append(into, { ...revision(ref("lost")), type: "unknown", unavailable: "removed" }, null);
      e.link(into, { ...edge(door, witness), relation: "use", strength: "direct" });
      e.link(into, { ...edge(witness, note), relation: "derivation", strength: "direct" });
      e.link(into, { ...edge(door, book), relation: "support", strength: "independent" });
      e.link(into, { ...edge(door, other), audience: ["pilot"], relation: "possible_match", strength: "candidate" });
    });
    const absent = e.readBasis([], [{ query: door, scope: scope.path, visibility: witness, collection: door }], []);
    expect(e.compare(basis(ref("lost"))).status).toBe("unknown");
    expect(e.compare(basis(ref("missing"))).status).toBe("unknown");
    expect((await e.resolve(scope, [door], "pilot")).status).toBe("forbidden");
    expect((await e.resolve(scope, [door], "watcher")).status).toBe("resolved");
    expect((await e.validate({ ...scope, generation: "old" }, absent)).status).toBe("forbidden");
    const before = db.query("SELECT total_changes() AS n").get();
    const page = e.previewCorrection({ source: door, direction: "from" });
    expect(page.items.map(i => i.id)).toEqual(["witness", "book"]);
    expect(JSON.stringify(page)).not.toContain("pilot");
    expect(db.query("SELECT total_changes() AS n").get()).toEqual(before);
    const next = page.items[0].descendants;
    await writes.run(into => e.link(into, { ...edge(witness, other), id: "late", relation: "excerpt", strength: "direct" }));
    expect(e.previewCorrection({ source: witness, direction: "from", cursor: next }).items.map(i => i.id)).toEqual(["note"]);
    expect(() => e.previewCorrection({ source: book, direction: "from", cursor: next })).toThrow("stale");
    const pending = command("watch", "local", payment, "acct_wren", basis(note));
    await b.effects.reserveIntent(pending);
    await writes.run(into => e.append(into, revision(ref("door", "2")), door));
    expect(e.compare(absent).status).toBe("conflict");
    expect(e.compare(basis(note)).status).toBe("conflict");
    await expect(b.effects.commitEffect(pending, result)).rejects.toThrow("stale");
    await expect(writes.run(into => e.append(into, revision(ref("door", "3")), door))).rejects.toThrow("stale");
    expect((await writes.run(into => e.invalidate(into, []))).more).toBe(false);
    expect(e.compare(basis(book))).toEqual({ status: "current" });
    expect(e.compare(basis(note)).status).toBe("conflict");
    b.state.branch = "south";
    expect(() => e.previewCorrection({ source: witness, direction: "from", cursor: next })).toThrow("forbidden");
  } finally { await b.close(); }
});

test("delivery records only attested observations and carry requires the matched half marks", async () => {
  const b = open(":memory:");
  const { writes, evidence: e } = b;
  try {
    const source = ref("part");
    const observation: Delivery = {
      source, id: "view", recipient: "watcher", size: 12, unit: "utf16", mode: "reference", conversation: "cab",
      request: "letter", form: "whole", status: "offered", offeredSeq: "1",
    };
    const cut: ReleaseCut = { state: "prepared", scope: scope.path, prepare: "release", lead: "pilot",
      sessions: [{ key: "pilot", incarnation: "one", conversation: 1, entry: 2, inbox: "rev" }],
      windows: [], parts: [source], high: "10" };
    const complete: ReleaseCut = { ...cut, state: "complete", completion: "signed" };
    await writes.run(db => {
      e.append(db, revision(source), null);
      e.delivery(db, observation);
      e.markRelease(db, cut, 7);
    });
    expect(() => e.carry(complete)).toThrow("unresolved");
    await expect(writes.run(db => e.markRelease(db, complete, 8))).rejects.toThrow("unresolved");
    b.state.confirmed = false;
    await expect(writes.run(db => e.delivery(db, { ...observation, status: "transport", sentSeq: "5" }))).rejects.toThrow("forbidden");
    b.state.confirmed = true;
    await writes.run(db => {
      e.delivery(db, { ...observation, status: "request-visible", visibleSeq: "4" });
      e.markRelease(db, complete, 7);
    });
    expect(e.carry(complete).stagedOrd).toBe(7);
    expect(() => e.carry({ ...complete, completion: "other" })).toThrow("conflict");
    await expect(writes.run(db => e.delivery(db, { ...observation, status: "admitted", placedSeq: "3" }))).rejects.toThrow("conflict");
    expect(b.db.query("SELECT count(*) AS n FROM delivery").get()).toEqual({ n: 2 });
  } finally { await b.close(); }
});

test("durable participant keeps both pins across a lost answer and never repeats a committed effect", async () => {
  const root = await mkdtemp(join(tmpdir(), "evidence-"));
  const file = join(root, "story.db");
  let b = open(file, join(root, "copies"));
  let answer: FenceDecision | undefined;
  let lose = true;
  const peer: ContractFences = {
    prepare: async (who, intent, action) => ({ prepared: true, checks: [], fence: {
      id: "peer-pin", op: intent.op, index: intent.index, action, scope: who.path,
      basis: intent.basis, grant: who.grant, pinned: [], bindingRev: "v1",
    } }),
    decision: async () => answer,
    finish: async (_, __, ___, decision) => {
      answer = decision;
      if (lose) throw Error("lost");
      return decision;
    },
  };
  const reopen = async () => {
    await b.close();
    b = open(file);
    b.effects.connect(peer);
  };
  const blocked = () => b.writes.run(db => b.evidence.guardBranch(db));
  const event: WorkEvent = { id: "seen", sourceStore: "seat", generation: "boot", seq: "9007199254740993",
    scope: scope.path, work, kind: "progress", at: 0, audience, rev: "first" };
  try {
    b.effects.connect(peer);
    const cmd = command("paired", "paired");
    await b.effects.reserveIntent(cmd);
    await expect(blocked()).rejects.toThrow("unresolved");
    expect(b.effects.pending(0).keys).toEqual([{ op: "paired", index: 0 }]);
    const independent = command("independent", "local", { to: "other" }, "other");
    expect((await b.effects.reserveIntent(independent)).reserved).toBe(true);
    await b.effects.abort(independent.intent.op, 0, "cancelled");
    await expect(b.effects.reserveIntent(command("same-target"))).rejects.toThrow("unresolved");
    const outcome = await b.effects.commitEffect(cmd, result);
    expect(outcome.receipt.state).toBe("committed");
    await expect(blocked()).rejects.toThrow("unresolved");
    b.state.fail = true;
    await expect(b.evidence.publish(scope, event)).rejects.toThrow("intake");
    b.state.fail = false;
    expect((await b.evidence.publish(scope, event)).status).toBe("recorded");
    await reopen();
    await expect(blocked()).rejects.toThrow("unresolved");
    expect((await b.evidence.publish(scope, event)).status).toBe("duplicate");
    await expect(b.evidence.publish(scope, { ...event, id: "changed" })).rejects.toThrow("conflict");
    await expect(b.evidence.publish(scope, { ...event, generation: "impostor" })).rejects.toThrow("forbidden");
    await expect(b.evidence.publish(scope, { ...event, sourceStore: "impostor" })).rejects.toThrow("forbidden");
    expect(b.effects.receipt("paired", 0)).toEqual(outcome);
    lose = false;
    expect(await b.effects.recover("paired", 0)).toEqual(answer);
    await blocked();
    expect(await b.effects.commitEffect(cmd, () => { throw Error("duplicate"); })).toEqual(outcome);
    expect(b.effects.outbox(0).events).toHaveLength(4);
    const [pending] = b.effects.outbox(0).events;
    expect(b.effects.published(pending).receipt.state).toBe("pending");
    expect(() => b.effects.published({ ...pending, seq: "999" })).toThrow("forbidden");
    await b.effects.acknowledge({ ...pending, status: "recorded" });
    expect(b.effects.outbox(0).events).toHaveLength(3);

    answer = undefined;
    const { intent } = command("incoming");
    const prepared = await b.effects.prepare(scope, intent, "post");
    if (!prepared.prepared) throw Error("refused");
    const fence = prepared.fence.id;
    await reopen();
    expect((await b.effects.recover("incoming", 0))?.state).toBe("unresolved");
    await expect(blocked()).rejects.toThrow("unresolved");
    const receipt: Receipt & { state: "committed" } = {
      op: "incoming", index: 0, attempt: work.attempt, state: "committed", prior: [], resultRefs: [], changes: [],
      seq: "123", destinationRef: ref("acct_wren"),
    };
    await expect(b.effects.finish(scope, "incoming", 0, { state: "committed", fence, receipt: { ...receipt, index: 1 } })).rejects.toThrow("conflict");
    await expect(b.effects.finish(scope, "incoming", 0, { state: "committed", fence, receipt: { ...receipt, destinationRef: ref("wrong") } })).rejects.toThrow("conflict");
    await expect(blocked()).rejects.toThrow("unresolved");
    answer = { state: "committed", fence, receipt };
    expect(await b.effects.recover("incoming", 0)).toEqual(answer);
    await blocked();
    await expect(b.effects.finish(scope, "incoming", 0, { state: "aborted", fence, cause: "late" })).rejects.toThrow("conflict");
    b.effects.disconnect();
    await expect(b.effects.prepare(scope, intent, "post")).rejects.toThrow("unresolved");
  } finally {
    await b.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("authority, branch and cancellation are checked under the writer, unknown external outcomes never dispatch twice", async () => {
  const b = open(":memory:");
  try {
    const cmd = command("pending");
    const { effects, state } = b;
    await effects.reserveIntent(cmd);
    state.grant = "2";
    await expect(effects.commitEffect(cmd, result)).rejects.toThrow("forbidden");
    state.grant = "1";
    state.branch = "south";
    await expect(effects.commitEffect(cmd, result)).rejects.toThrow("forbidden");
    state.branch = "north";
    state.admitted = false;
    await expect(effects.commitEffect(cmd, result)).rejects.toThrow("forbidden");
    state.admitted = true;
    await expect(effects.commitEffect(cmd, result, AbortSignal.abort())).rejects.toThrow();
    expect(effects.receipt("pending", 0)?.receipt.state).toBe("pending");
    await effects.abort("pending", 0, "cancelled");
    expect((await effects.commitEffect(cmd, result)).receipt.state).toBe("refused");
    const external = command("send", "external");
    const { outcome } = await effects.reserveIntent(external);
    const uncertain = await effects.reconcileEffect(external, outcome.receipt, { state: "uncertain" });
    expect((await effects.reserveIntent(external)).reserved).toBe(false);
    await expect(effects.commitEffect(external, result)).resolves.toEqual(uncertain);
    await expect(effects.reconcileEffect(external, uncertain.receipt, { state: "committed", destinationRef: ref("wrong") })).rejects.toThrow("unresolved");
    const confirmed = await effects.reconcileEffect(external, uncertain.receipt, { state: "committed", destinationRef: ref("acct_wren") });
    expect(confirmed.receipt.state).toBe("committed");
    const placed = await effects.reconcileEffect(external, confirmed.receipt, { state: "placed" });
    expect(placed.receipt.state).toBe("placed");
    await expect(effects.reconcileEffect(external, confirmed.receipt, { state: "declined" })).rejects.toThrow("changed_since");
  } finally { await b.close(); }
});
test("multi-page absence invalidation resumes at the durable edge and a new branch cannot adopt an old op", async () => {
  const root = await mkdtemp(join(tmpdir(), "correction-"));
  const file = join(root, "turn.db");
  let b = open(file);
  try {
    const collection = ref("arrivals");
    const empty = basis();
    empty.reads.push({ query: ref("query"), scope: scope.path, visibility: ref("access"), collection });
    const commandBefore = command("same-id");
    await b.effects.reserveIntent(commandBefore);
    await b.writes.run(db => {
      for (const r of [collection, ref("query"), ref("access")]) b.evidence.append(db, revision(r), null);
      for (let n = 0; n < 15; n++) b.evidence.append(db, { ...revision(ref("view-" + n)), basis: empty }, null);
    });
    const first = b.evidence.previewCorrection({ source: collection, direction: "from" });
    expect(first.items).toHaveLength(12);
    const second = b.evidence.previewCorrection({ source: collection, direction: "from", cursor: first.next });
    expect(second.items).toHaveLength(3);
    expect(new Set([...first.items, ...second.items].map(r => r.id)).size).toBe(15);
    await b.writes.run(db => {
      b.evidence.append(db, revision(ref("arrivals", "2")), collection);
      expect(b.evidence.invalidate(db, [])).toEqual({ visited: 12, more: true });
    });
    await b.close();
    b = open(file);
    expect(b.evidence.compare(basis(ref("view-14"))).status).toBe("conflict");
    expect(await b.writes.run(db => b.evidence.invalidate(db, []))).toEqual({ visited: 12, more: true });
    expect(await b.writes.run(db => b.evidence.invalidate(db, []))).toEqual({ visited: 7, more: false });
    b.state.branch = "south";
    const path = { ...scope.path, branch: "south", epoch: "second" };
    const e = new EvidenceService({ ...b.evidence.host, scope: { ...scope, path } });
    expect((await e.resolve(e.scope, [collection], "watcher")).status).toBe("missing");
    const other = new EffectService(e, b.effects.policy);
    await expect(other.reserveIntent(command("same-id", "local", payment, payment.account, { ...basis(), scope: path }))).rejects.toThrow("forbidden");
  } finally {
    await b.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a refused lane rolls back its changes and a sibling can commit under the same op", async () => {
  const b = open(":memory:");
  try {
    const lane = command("lanes");
    const sibling = command("lanes");
    sibling.intent.index = 1;
    await b.effects.reserveIntent(lane);
    await b.effects.reserveIntent(sibling);
    const declined = await b.effects.commitEffect(lane, db => {
      db.run("INSERT INTO kv VALUES(?,?,?)", [USER, "lane", "no"]);
      return { state: "declined", changes: [], prior: [], resultRefs: [], original: null, result: null };
    });
    expect(declined.receipt.state).toBe("declined");
    expect(b.db.query("SELECT * FROM kv WHERE key='lane'").get()).toBeNull();
    expect((await b.effects.commitEffect(sibling, result)).receipt.state).toBe("committed");
  } finally { await b.close(); }
});
test("only the authorized current input can reconsider the selected scene dependency", async () => {
  const b = open(":memory:");
  try {
    const r = ref("map");
    const decision = {
      id: "beat", scene: "landing", beat: "dock", producer: work, minimum: r, reasonRef: r,
      decisionRev: "one", consumingInput: "arrival", sourceRefs: [r],
    };
    await b.writes.run(db => {
      b.evidence.append(db, revision(r), null);
      b.evidence.depend(db, { ...decision, state: "pending", mode: "required", stage: "release" }, null);
    });
    const reconsider = (expected: string) => b.writes.run(db => b.evidence.depend(db,
      { ...decision, decisionRev: "two", state: "removed", mode: "reference", stage: "release" }, expected));
    await expect(reconsider("other")).rejects.toThrow("stale");
    b.state.admitted = false;
    await expect(reconsider("one")).rejects.toThrow("forbidden");
    b.state.admitted = true;
    await reconsider("one");
    await expect(reconsider("one")).rejects.toThrow("stale");
    expect(b.db.query("SELECT count(*) AS n FROM dependency").get()).toEqual({ n: 2 });
  } finally { await b.close(); }
});

test("an interrupted prepare retains the host pin until explicit abort reaches the matching peer", async () => {
  const b = open(":memory:");
  try {
    let first = true;
    const peer: ContractFences = {
      prepare: async (caller, intent, action) => {
        if (first) {
          first = false;
          throw Error("lost");
        }
        return { prepared: true, checks: [], fence: {
          id: "held", op: intent.op, index: intent.index, action, basis: intent.basis, grant: caller.grant,
          scope: caller.path, bindingRev: "v1", pinned: [],
        } };
      },
      decision: async () => ({ state: "unresolved", fence: "held" }),
      finish: async (_, __, ___, decision) => decision,
    };
    const op = command("interrupted", "paired");
    b.effects.connect(peer);
    await expect(b.effects.reserveIntent(op)).rejects.toThrow("lost");
    await expect(b.effects.commitEffect(op, result)).rejects.toThrow("unresolved");
    expect(await b.effects.recover("interrupted", 0)).toEqual({ state: "unresolved", fence: "held" });
    b.state.admitted = false;
    await expect(b.effects.commitEffect(op, result)).rejects.toThrow("forbidden");
    await b.effects.abort("interrupted", 0, "cancelled");
    await expect(b.writes.run(db => b.evidence.guard(db, [payment.account]))).rejects.toThrow("unresolved");
    expect((await b.effects.recover("interrupted", 0))?.state).toBe("aborted");
    expect(b.effects.pending(0).keys).toHaveLength(0);
    expect(b.effects.receipt("interrupted", 0)?.receipt.state).toBe("refused");
  } finally { await b.close(); }
});
