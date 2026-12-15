// §5.revisions, §5.recovery and §5.contracts. Invented records on the actual migration
// runner, application's WriteQueue and the store fixture used by store/undo.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AcceptedPart, Basis, Check, ContractFences, Delivery, EffectIntent, Fence, FenceDecision, JsonValue, Receipt, Ref, ReleaseCut, TrustedScope, WorkEvent,
} from "rp-harness/contract";
import { openDatabase, WriteQueue } from "../../src/app/database";
import { familyTools } from "../../src/assistant/kit";
import { ASSISTANT_DEFAULTS } from "../../src/assistant/settings";
import { family } from "../../src/assistant/tools/revisions";
import { migrate, Migrations } from "../../src/app/migrations";
import { isRecord } from "../../src/shared/json";
import { STORE_MIGRATIONS } from "../../src/store/schema";
import { HARNESS_MIGRATIONS } from "../../src/turn/tables";
import { EVIDENCE_STEP } from "../../src/turn/evidence-tables";
import { EvidenceService, type RevisionRecord } from "../../src/turn/evidence";
import { CorrectionPreview, type CorrectionReader } from "../../src/turn/correction-preview";
import { evidenceRoutes } from "../../src/turn/evidence-routes";
import { EffectService, effectIntent, reversalArgs, type Command, type Writer } from "../../src/turn/effects";
import { engine, pay, testStore, USER } from "../store/fixtures";
import { callRoute } from "../app/call";
import { makeBed } from "../app/helpers";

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
      releaseAction: "reply.release",
      registry: async () => ({ rev: "v1", actions: ["post"], roles: [], predicates: [] }),
      approve: (_, __, { intent }) => state.admitted && intent.actor === "owner"
        ? { bindingRev: "v1", checks: [], pinned: [], resources: [intent.target] } : undefined,
      disclose: () => state.visible,
      confirmed: (_, { intent }) => state.confirmed ? ref(intent.target) : undefined,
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

// Match the opposite participant at the public boundary. Its private artifact
// proof is deliberately different from the grant and source pins held here.
function prepared(who: TrustedScope, intent: EffectIntent, action: string): { fence: Fence; checks: Check[] } {
  const bindingRev = "v1";
  const id = createHash("sha256").update(JSON.stringify([who, intent, action, bindingRev],
    (_, value) => value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value)).digest("hex");
  const fence = { id, op: intent.op, index: intent.index, action, scope: who.path,
    basis: intent.basis, grant: who.grant, pinned: [ref("artifact")], bindingRev };
  return { fence, checks: [{ action, bindingRev, work: intent.origin, expected: [], owner: null, fixers: [],
    source: null, missing: [], checkedAt: 1, fence: id, status: "satisfied" }] };
}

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
    prepare: async (who, intent, action) => ({ prepared: true, ...prepared(who, intent, action) }),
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
    expect(b.effects.pending(0).keys).toEqual([{ op: "paired", index: 0, scope, mode: "paired", recipient: "watcher", store: "local" }]);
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
    expect(first.items).toHaveLength(5);
    const second = b.evidence.previewCorrection({ source: collection, direction: "from", cursor: first.next });
    expect(second.items).toHaveLength(5);
    const third = b.evidence.previewCorrection({ source: collection, direction: "from", cursor: second.next });
    expect(new Set([...first.items, ...second.items, ...third.items].map(r => r.id)).size).toBe(15);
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
    const op = command("interrupted", "paired");
    const held = prepared(scope, op.intent, op.action).fence.id;
    let state: FenceDecision = { state: "unresolved", fence: held };
    const peer: ContractFences = {
      prepare: async (caller, intent, action) => {
        if (first) {
          first = false;
          throw Error("lost");
        }
        return { prepared: true, ...prepared(caller, intent, action) };
      },
      decision: async () => state,
      finish: async (_, __, ___, decision) => state = decision,
    };
    b.effects.connect(peer);
    await expect(b.effects.reserveIntent(op)).rejects.toThrow("lost");
    await expect(b.effects.commitEffect(op, result)).rejects.toThrow("unresolved");
    expect(await b.effects.recover("interrupted", 0)).toEqual({ state: "unresolved", fence: held });
    b.state.admitted = false;
    await expect(b.effects.commitEffect(op, result)).rejects.toThrow("forbidden");
    await b.effects.abort("interrupted", 0, "cancelled");
    await expect(b.writes.run(db => b.evidence.guard(db, [payment.account]))).rejects.toThrow("unresolved");
    expect((await b.effects.recover("interrupted", 0))?.state).toBe("aborted");
    expect(b.effects.pending(0).keys).toHaveLength(0);
    expect(b.effects.receipt("interrupted", 0)?.receipt.state).toBe("refused");
  } finally { await b.close(); }
});

test("incoming prepare joins exactly once, refuses durably, and finishes with revoked mutation rights", async () => {
  const root = await mkdtemp(join(tmpdir(), "prepare-"));
  const file = join(root, "operations.db");
  let b = open(file);
  let answer: FenceDecision | undefined;
  const peer: ContractFences = {
    prepare: async () => { throw Error("unexpected"); },
    decision: async () => answer,
    finish: async () => { throw Error("unexpected"); },
  };
  try {
    b.effects.connect(peer);
    const denied = command("denied");
    b.state.admitted = false;
    expect(await b.effects.prepare(scope, denied.intent, denied.action)).toEqual({ prepared: false, checks: [] });
    await b.close();
    b = open(file);
    b.effects.connect(peer);
    expect((await b.effects.prepare(scope, denied.intent, denied.action)).prepared).toBe(false);
    await expect(b.effects.reserveIntent(denied)).rejects.toThrow("conflict");
    await expect(b.effects.prepare(scope, denied.intent, "another")).rejects.toThrow("conflict");
    await b.writes.run(db => b.evidence.guardBranch(db));
    const op = command("incoming");
    const attempt = () => b.effects.prepare(scope, op.intent, op.action);
    const [first, second] = await Promise.all([attempt(), attempt()]);
    if (!first.prepared) throw Error("refused");
    const other = prepared(scope, op.intent, op.action).fence;
    expect(second).toEqual(first);
    expect(first.fence.id).toBe(other.id);
    expect(first.fence.pinned).not.toEqual(other.pinned);
    expect(b.effects.held(other)).toBe(true);
    expect(b.effects.held({ ...other, bindingRev: "wrong" })).toBe(false);
    await expect(b.effects.prepare(scope, { ...op.intent, target: "changed" }, op.action)).rejects.toThrow("conflict");
    await expect(b.effects.prepare(scope, command("competitor").intent, op.action)).rejects.toThrow("unresolved");
    expect(b.effects.outbox(0).events).toHaveLength(1);
    b.state.allowed = false;
    b.state.admitted = false;
    expect(await attempt()).toEqual(first);
    expect(() => b.effects.held(other)).toThrow("forbidden");
    expect(() => b.effects.receipt("incoming", 0)).toThrow("forbidden");
    await expect(b.effects.abort("incoming", 0, "cancelled")).rejects.toThrow("unresolved");
    const abort: FenceDecision = { state: "aborted", fence: other.id, cause: "cancelled" };
    await expect(b.effects.finish(scope, "incoming", 0, abort)).rejects.toThrow("conflict");
    answer = abort;
    const finish = () => b.effects.finish(scope, "incoming", 0, abort);
    expect(await Promise.all([finish(), finish()])).toEqual([abort, abort]);
    expect(await b.effects.decision(scope, "incoming", 0)).toEqual(abort);
    expect(b.effects.outbox(0).events).toHaveLength(2);
    await expect(attempt()).rejects.toThrow("conflict");
    b.state.allowed = true;
    await b.writes.run(db => b.evidence.guardBranch(db));
  } finally {
    await b.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("false cannot overrule a live pin, forged identity or a disconnected finish", async () => {
  const b = open(":memory:");
  const op = command("withdraw", "paired");
  const { fence, checks } = prepared(scope, op.intent, op.action);
  let response: "wrong" | "negative" | "held" = "wrong";
  let remote: FenceDecision | undefined = { state: "unresolved", fence: fence.id };
  const peer: ContractFences = {
    prepare: async () => response === "negative" ? { prepared: false, checks: [] }
      : { prepared: true, checks, fence: response === "wrong" ? { ...fence, id: "wrong" } : fence },
    decision: async () => remote,
    finish: async (_, __, ___, answer) => {
      expect(await b.effects.decision(scope, "withdraw", 0)).toEqual(answer);
      remote = answer;
      b.effects.disconnect();
      return answer;
    },
  };
  const blocked = () => b.writes.run(db => b.evidence.guardBranch(db));
  try {
    b.effects.connect(peer);
    await expect(b.effects.reserveIntent(op)).rejects.toThrow("conflict");
    response = "negative";
    await expect(b.effects.recover("withdraw", 0)).rejects.toThrow("unresolved");
    await expect(blocked()).rejects.toThrow("unresolved");
    response = "held";
    expect(await b.effects.recover("withdraw", 0)).toEqual(remote);
    await expect(b.effects.commitEffect(op, (db, args, own) => ({
      ...result(db, args, own), destinationRef: ref("acct_wren", "changed"),
    }))).rejects.toThrow("conflict");
    expect(b.effects.receipt("withdraw", 0)?.receipt.state).toBe("pending");
    const refused = await b.effects.commitEffect(op, db => {
      db.run("INSERT INTO kv VALUES(?,?,?)", [USER, "withdraw", "discard"]);
      return { state: "declined", changes: [], prior: [], resultRefs: [], original: null, result: null };
    });
    expect(refused.receipt.state).toBe("declined");
    expect(b.db.query("SELECT value FROM kv WHERE key='withdraw'").get()).toBeNull();
    expect(await peer.decision(scope, "withdraw", 0)).toEqual({ state: "aborted", cause: "declined", fence: fence.id });
    await expect(blocked()).rejects.toThrow("unresolved");
    b.effects.connect(peer);
    b.state.allowed = false;
    expect(await b.effects.recover("withdraw", 0)).toEqual(remote);
    b.state.allowed = true;
    await blocked();
    const denied = command("negative", "paired");
    response = "negative";
    remote = undefined;
    expect((await b.effects.reserveIntent(denied)).reserved).toBe(false);
    expect(await b.effects.decision(scope, "negative", 0)).toEqual({
      state: "aborted", cause: "contract", fence: prepared(scope, denied.intent, denied.action).fence.id,
    });
    expect((await b.effects.commitEffect(denied, () => { throw Error("unexpected"); })).receipt.state).toBe("refused");
    await blocked();
  } finally { await b.close(); }
});

test("peer acceptance verifies the original revision, decision and whole UTF-16 release span", async () => {
  const b = open(":memory:");
  const text = "sea⚓🌊";
  const part = { ...ref("part"), digest: createHash("sha256").update(text).digest("hex") };
  const order = 3;
  const action = "reply.release";
  const origin = { ...work, run: "boat" };
  const intent = effectIntent({ ...command("emit").intent, origin, target: part.id }, [JSON.parse(JSON.stringify(part)), order]);
  const { fence } = prepared(scope, intent, action);
  const receipt: Receipt & { state: "committed" } = { op: "emit", index: 0, state: "committed", seq: "101",
    attempt: origin.attempt, prior: [], changes: [], resultRefs: [part] };
  const accepted: AcceptedPart = { part, order, scope: scope.path, generation: scope.generation, run: origin.run,
    work: origin, decision: { fence: fence.id, state: "committed", receipt } };
  let answer = accepted.decision;
  const effects = new EffectService(b.evidence, {
    ...b.effects.policy,
    approve: () => ({ bindingRev: "v1", checks: [], pinned: [], resources: [part.id], release: { part, order } }),
    confirmed: () => part,
  });
  effects.connect({
    prepare: async () => { throw Error("unexpected"); },
    decision: async () => answer,
    finish: async () => { throw Error("unexpected"); },
  });
  try {
    await expect(effects.prepare(scope, { ...intent, argsDigest: "wrong" }, action)).rejects.toThrow("conflict");
    expect((await effects.prepare(scope, intent, action)).prepared).toBe(true);
    for (const bad of [{ attempt: "later" }, { op: "different" }, { index: 3 },
      { seq: JSON.parse('"01"') }, { seq: JSON.parse('""') }, { resultRefs: [{ ...part, space: "elsewhere" }] },
      { resultRefs: [{ ...part, rev: "later" }] }, { resultRefs: [], changes: [part] },
      { resultRefs: [], destinationRef: part }]) {
      answer = { ...accepted.decision, receipt: { ...receipt, ...bad } };
      await expect(effects.recover("emit", 0)).rejects.toThrow("conflict");
    }
    answer = accepted.decision;
    expect(await effects.recover("emit", 0)).toEqual(accepted.decision);
    const verify = (a: AcceptedPart, body = text, to = body.length) =>
      b.writes.run(db => effects.verifyRelease(db, a, { from: 0, to }, body));
    await expect(verify(accepted)).resolves.toBeUndefined();
    await expect(verify(accepted, text, text.length - 1)).rejects.toThrow("conflict");
    await expect(verify(accepted, "sea")).rejects.toThrow("conflict");
    await expect(verify({ ...accepted, run: "other" })).rejects.toThrow("conflict");
    await expect(verify({ ...accepted, order: 4 })).rejects.toThrow("conflict");
    await expect(verify({ ...accepted, generation: "other" })).rejects.toThrow("conflict");
    await expect(verify({ ...accepted, part: { ...part, rev: "2" } })).rejects.toThrow("conflict");
  } finally { await b.close(); }
});

test("recovery reconstructs a previous boot and settles an observed external post without granting a retry", async () => {
  const root = await mkdtemp(join(tmpdir(), "recover-"));
  const file = join(root, "pending.db");
  let b = open(file);
  const post = command("send", "external");
  try {
    const initial = await b.effects.reserveIntent(post);
    expect(initial.reserved).toBe(true);
    await b.close();
    b = open(file);
    const current = new EffectService(new EvidenceService({
      ...b.evidence.host, scope: { ...scope, generation: "restart" },
    }), b.effects.policy);
    const [key] = current.pending(0).keys;
    expect(key).toEqual({ op: "send", index: 0, mode: "external", scope, recipient: "watcher", store: "local" });
    await expect(current.reserveIntent(post)).rejects.toThrow("forbidden");
    await expect(current.recoverExternal("send", 0, () => undefined)).rejects.toThrow("forbidden");
    const restored = new EffectService(new EvidenceService({ ...b.evidence.host, scope: key.scope }), b.effects.policy);
    const other = new EffectService(new EvidenceService({ ...b.evidence.host, store: "other" }), b.effects.policy);
    expect(other.outbox(0).events).toHaveLength(0);
    await expect(other.recoverExternal("send", 0, () => undefined)).rejects.toThrow("forbidden");
    b.state.allowed = false;
    b.state.admitted = false;
    b.state.confirmed = false;
    const settle = () => restored.recoverExternal(key.op, key.index, (db, request, prior) => {
      expect(db.inTransaction).toBe(true);
      expect(request.intent).toEqual(post.intent);
      expect(prior).toEqual(initial.outcome.receipt);
      return { state: "committed", destinationRef: ref(payment.account) };
    });
    await expect(settle()).rejects.toThrow("unresolved");
    expect(current.pending(0).keys).toHaveLength(1);
    b.state.confirmed = true;
    await Promise.all([settle(), settle()]);
    expect(current.pending(0).keys).toHaveLength(0);
    expect(() => restored.receipt("send", 0)).toThrow("forbidden");
    b.state.allowed = true;
    const replay = await restored.reserveIntent(post);
    expect(replay.reserved).toBe(false);
    expect(replay.outcome.receipt.state).toBe("committed");
    expect(restored.outbox(0).events).toHaveLength(2);
  } finally {
    await b.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a lazy predicate import cannot mask a later arrival and repeated roots share a bounded proof", async () => {
  const b = open(":memory:");
  try {
    const parent = ref("census");
    const leaf = ref("count");
    const root = ref("forecast");
    let checks = 0;
    let stamp: "current" | "changed" | "unknown" = "current";
    const e = new EvidenceService({
      ...b.evidence.host,
      external: (_, r) => r.id === parent.id ? stamp : "unknown",
      visible: () => { checks++; return true; },
    });
    const absent = basis();
    absent.reads.push({ query: parent, collection: parent, visibility: parent, scope: scope.path });
    await b.writes.run(db => {
      e.append(db, { ...revision(leaf), basis: absent }, null);
      e.append(db, { ...revision(root), basis: basis(leaf) }, null);
      e.append(db, revision(parent), null);
    });
    expect(e.compare(basis(root)).status).toBe("current");
    stamp = "changed";
    expect(e.compare(basis(root)).status).toBe("conflict");
    stamp = "unknown";
    expect(e.compare(basis(root)).status).toBe("unknown");
    stamp = "current";
    checks = 0;
    expect((await e.resolve(scope, [root, root, root], "watcher")).status).toBe("resolved");
    expect(checks).toBeLessThanOrEqual(9);
    const limited = new EvidenceService({ ...e.host, rows: 6 });
    expect(limited.compare(basis(root)).status).toBe("unknown");
    const small = new EvidenceService({ ...e.host, bytes: 1300 });
    expect(small.compare(basis(root)).status).toBe("unknown");
    expect((await small.resolve(scope, [root, leaf], "watcher")).status).toBe("unknown");
    await b.writes.run(db => e.append(db, revision(ref(parent.id, "2")), parent));
    expect(e.compare(basis(root))).toEqual({ status: "conflict", changed: [] });
    expect(e.compare(basis(leaf)).status).toBe("conflict");
    await expect(b.writes.run(db => e.append(db, { ...revision(ref("update")), basis: basis(root) }, null))).rejects.toThrow("stale");
  } finally { await b.close(); }
});

test("smaller reopen limits preserve the original cut, protect invisible edges and stop oversized Undo and outbox reads", async () => {
  const dir = await mkdtemp(join(tmpdir(), "limits-"));
  const file = join(dir, "cuts.db");
  let b = open(file);
  const first = ref("first");
  const second = ref("second");
  const hidden = ref("reason");
  const cut: ReleaseCut = {
    state: "prepared", scope: scope.path, prepare: "curtain", lead: "pilot", parts: [first, second],
    sessions: [{ key: "pilot", incarnation: "one", conversation: 1, entry: 2, inbox: "rev" }],
    windows: [], high: "22",
  };
  const complete: ReleaseCut = { ...cut, state: "complete", completion: "done" };
  const versions: Receipt[] = [];
  try {
    await b.writes.run(db => {
      for (const source of [first, second, hidden]) b.evidence.append(db, revision(source), null);
      b.evidence.link(db, { id: "private", from: first, to: second, reasonRef: hidden, audience,
        producer: work, relation: "excerpt", strength: "direct" });
      b.evidence.markRelease(db, cut, 4);
      b.evidence.append(db, revision(ref("later")), null);
      b.evidence.markRelease(db, complete, 4);
    });
    for (const ord of [1, 2]) {
      const op = command("unit-" + ord);
      await b.effects.reserveIntent(op);
      const paid = await b.effects.commitEffect(op, (...args) => ({
        ...result(...args), original: "x".repeat(2600), unit: { group: "both", ord },
      }));
      versions.unshift(paid.receipt);
    }
    const undo = command("reverse", "local", reversalArgs("both", versions), "both");
    await b.effects.reserveIntent(undo);
    await b.close();
    b = open(file);
    const host = b.evidence.host;
    const frozen = structuredClone(scope);
    const e = new EvidenceService({ ...host, scope: frozen, visible: (_, __, ___, r) => r.id !== hidden.id });
    frozen.path.branch = "changed";
    expect(e.scope.path.branch).toBe("north");
    expect(Object.isFrozen(e.scope.grant)).toBe(true);
    const before = b.db.query("SELECT total_changes() AS n").get();
    expect(e.previewCorrection({ source: first, direction: "from" })).toEqual({ items: [] });
    expect(b.db.query("SELECT total_changes() AS n").get()).toEqual(before);
    const small = new EvidenceService({ ...host, bytes: 120 });
    expect(() => small.carry(complete)).toThrow("unavailable");
    expect(() => small.previewCorrection({ source: first, direction: "from" })).toThrow("unavailable");
    const thin = new EffectService(small, b.effects.policy);
    expect(() => thin.pending(0)).toThrow("unavailable");
    expect(() => thin.outbox(0)).toThrow("unavailable");
    expect(() => thin.receipt("unit-1", 0)).toThrow("unavailable");
    const limited = new EffectService(new EvidenceService({ ...host, bytes: 6500 }), b.effects.policy);
    expect(limited.receipt("unit-1", 0)?.receipt.state).toBe("committed");
    await expect(limited.undoGroup(undo, "both", versions, () => { throw Error("unexpected"); })).rejects.toThrow("unavailable");
    expect(b.effects.receipt("reverse", 0)?.receipt.state).toBe("pending");
    const fork = new EvidenceService({ ...host, scope: { ...scope, generation: "another" } });
    expect(() => fork.carry(complete)).toThrow("conflict");
    expect(e.carry(complete)).toMatchObject({ stagedOrd: 4, high: 3, parts: [first, second] });
    await expect(b.writes.run(db => e.markRelease(db, { ...complete, parts: [second, first] }, 4))).rejects.toThrow("unresolved");
    expect(e.carry(complete).high).toBe(3);
  } finally {
    await b.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a lost host prepare reply can be explicitly aborted after revocation without preparing again", async () => {
  const root = await mkdtemp(join(tmpdir(), "lost-"));
  const file = join(root, "work.db");
  let b = open(file);
  const op = command("lost", "paired");
  const { fence } = prepared(scope, op.intent, op.action);
  let held: FenceDecision | undefined;
  let calls = 0;
  const peer: ContractFences = {
    prepare: async () => {
      calls++;
      held = { state: "unresolved", fence: fence.id };
      throw Error("lost");
    },
    decision: async () => held,
    finish: async (s, key, index, answer) => {
      expect(await b.effects.decision(s, key, index)).toEqual(answer);
      held = answer;
      return answer;
    },
  };
  try {
    b.effects.connect(peer);
    await expect(b.effects.reserveIntent(op)).rejects.toThrow("lost");
    b.state.allowed = false;
    await b.effects.abort("lost", 0, "cancelled");
    await b.close();
    b = open(file);
    b.state.allowed = false;
    b.effects.connect(peer);
    const [key] = b.effects.pending(0).keys;
    expect(key.scope).toEqual(scope);
    const answer = await b.effects.recover(key.op, key.index);
    expect(answer).toEqual({ state: "aborted", fence: fence.id, cause: "cancelled" });
    expect(calls).toBe(1);
    expect(b.effects.pending(0).keys).toEqual([]);
    b.state.allowed = true;
    expect((await b.effects.reserveIntent(op)).reserved).toBe(false);
    await b.writes.run(db => b.evidence.guardBranch(db));
  } finally {
    await b.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("the page and revisions family walk the same scoped correction graph without changing the story", async () => {
  const bed = await makeBed();
  const b = open(":memory:");
  const { writes, db, evidence: e, state } = b;
  const [hint, heard, witness, note, plan, lost, book, backstage, door, intercept, secret] =
    ["hint", "heard", "witness", "note", "storm", "lost", "book", "backstage", "door", "intercept", "secret"].map(id => ref(id));
  const edge = (id: string, from: Ref, to: Ref) => ({ id, from, to, audience, producer: work });
  try {
    const app = await bed.open();
    await writes.run(into => {
      for (const r of [heard, witness, book, backstage, door]) e.append(into, revision(r), null);
      e.append(into, { ...revision(hint), type: "release" }, null);
      e.append(into, { ...revision(secret), audience: ["pilot"] }, null);
      e.append(into, { ...revision(intercept), type: "action" }, null);
      e.append(into, { ...revision(plan), type: "proposal" }, null);
      e.append(into, { ...revision(note), type: "note" }, null);
      e.append(into, { ...revision(lost), type: "unknown", unavailable: "removed" }, null);
      e.link(into, { ...edge("spoken", hint, heard), relation: "excerpt", strength: "direct" });
      e.link(into, { ...edge("saw", witness, heard), relation: "support", strength: "independent" });
      e.link(into, { ...edge("remembered", heard, note), relation: "derivation", strength: "direct" });
      e.link(into, { ...edge("possible", hint, plan), relation: "possible_match", strength: "candidate" });
      e.link(into, { ...edge("missing", hint, lost), relation: "support", strength: "unknown" });
      e.link(into, { ...edge("private", hint, secret), relation: "support", strength: "independent" });
      e.link(into, { ...edge("concealed", hint, book), reasonRef: secret, relation: "support", strength: "independent" });
      e.link(into, { ...edge("offstage", hint, backstage), audience: ["pilot"], relation: "support", strength: "independent" });
      e.link(into, { ...edge("move", door, intercept), relation: "use", strength: "direct" });
    });

    let stamp = "first";
    let mounted = true;
    const reader: CorrectionReader = {
      evidence: e,
      version: () => stamp,
      revision: (id, rev) => id === "wrong" ? hint : ref(id, rev),
      coverage(source) {
        if (source.id === "note") return;
        if (source.id !== "heard") return { active: [], owed: [], unknown: false };
        return {
          active: [{ id: "recorder", source, delivery: { source, status: "transport", form: "range",
            span: { part: "first", from: 2, to: 5, digest: "unprojected" } } }],
          owed: [{ id: "relief", source, delivery: { source, status: "offered", form: "pointer" } }],
          unknown: false,
        };
      },
    };
    const preview = new CorrectionPreview(caller => {
      if (!mounted || (caller.kind === "assistant" && caller.scope.session !== "talk-desk")) return;
      return reader;
    });
    const routes = evidenceRoutes(preview);
    app.routes.add("turn", routes);
    const [route] = routes;
    expect(route.path).toBe("/api/v1/chats/:chat/evidence/:id/impact");
    expect(route.method).toBe("GET");
    const read = (id: string, cursor?: string, rev = "1", user = USER) => callRoute(route, {
      params: { chat: "c", id }, user, query: cursor === undefined ? { rev } : { rev, cursor },
    });
    const tools = await familyTools([family], {
      app, services: { correctionPreview: () => preview }, turns: () => { throw Error(); }, chatName: async () => null,
    }, { read: async (kind, name) => kind === "tools" && name === "correction_preview" ? "" : undefined }, { ...ASSISTANT_DEFAULTS });
    const [tool] = tools;
    expect(tool).toMatchObject({ name: "correction_preview", tier: "read", replay: "safe", reading: true });
    const ask = (args: JsonValue, session = "talk-desk") => tool.run(args, {
      scope: { user: USER, chat: "c", session }, agent: { id: "desk", definition: "assistant" }, run: "first",
      callId: "read", signal: new AbortController().signal, onUpdate: () => undefined,
    });
    const changes = () => db.query("SELECT total_changes() AS n").get();
    const before = changes();
    const args = { ref: hint.id, rev: hint.rev };
    const first = await read("hint");
    const reply = await ask(args);
    expect(reply.error).toBeUndefined();
    expect(reply.details).not.toHaveProperty("receipt");
    if (!isRecord(reply.data)) throw Error();
    expect(reply.data.items).toEqual(first.items);
    expect(first.items[0].edges.map(x => [x.id, x.category, x.related.type])).toEqual([
      ["spoken", "dependent", "observation"], ["possible", "candidate", "proposal"], ["missing", "unknown", "unknown"],
    ]);
    expect(first.items[0].uncertain).toBe(true);
    expect(first.items[0].edges[2].related.unavailable).toBe(true);
    expect(JSON.stringify(first)).not.toMatch(/secret|private|concealed|offstage|book|backstage|pilot|digest|harbor|audience|grant/);
    expect(changes()).toEqual(before);
    const cursor = first.next;
    const next = reply.data.next;
    if (!cursor || typeof next !== "string") throw Error();
    expect(Buffer.byteLength(JSON.stringify(first)) + Math.ceil(cursor.length / 3) + 44).toBeLessThanOrEqual(e.host.bytes);
    expect((await read("hint")).next?.length).toBe(cursor.length);

    // A later edge must not enter either reader's cut. Independent evidence
    // appears only as support, never as another consequence to traverse.
    await writes.run(into => e.link(into, { ...edge("late", heard, book), relation: "support", strength: "independent" }));
    const after = changes();
    const second = await read("hint", cursor);
    const continued = await ask({ ...args, cursor: next });
    expect(continued.data).toMatchObject({ items: second.items });
    expect(second.items[0]).toMatchObject({
      path: ["spoken"], focus: { ref: { id: "heard" } }, uncertain: false,
      active: [{ id: "recorder", delivery: { form: "range", status: "transport", span: { part: "first", from: 2, to: 5 } } }],
      owed: [{ id: "relief", delivery: { form: "pointer", status: "offered" } }],
    });
    expect(second.items[0].edges.map(x => [x.id, x.direction, x.category, x.related.type])).toEqual([
      ["remembered", "from", "dependent", "note"], ["spoken", "to", "dependent", "release"],
      ["saw", "to", "independent", "observation"],
    ]);
    expect(JSON.stringify(second)).not.toMatch(/unprojected|digest|book|late"|pilot|secret/);
    const last = await read("hint", second.next!);
    expect(last.items[0]).toMatchObject({ path: ["spoken", "remembered"], coverageUnknown: true, uncertain: true });
    expect(last.next).toBeNull();
    expect((await read("door")).items[0].edges[0].related.type).toBe("action");
    expect((await read("book")).items[0].edges.every(x => x.direction === "to")).toBe(true);

    await expect(read("hint", cursor + "!")).rejects.toThrow("correction_stale");
    await expect(read("book", cursor)).rejects.toThrow("correction_stale");
    await expect(read("hint", next)).rejects.toThrow("correction_stale");
    await expect(read("secret")).rejects.toThrow("correction_unavailable");
    await expect(read("wrong")).rejects.toThrow("correction_unavailable");
    await expect(read("hint", undefined, "1", "visitor")).rejects.toThrow("correction_unavailable");
    await expect(read("hint", undefined, "bad")).rejects.toThrow("correction_unavailable");
    await expect(read("hint", undefined, "")).rejects.toThrow();
    for (const request of [{ ...args, chat: "elsewhere" }, { ...args, recipient: "pilot" }, { ...args, rev: 1 },
      { ...args, cursor: "x".repeat(e.host.bytes + 1) }, { ...args, ref: "secret" }]) {
      expect((await ask(request)).error).toBe(true);
    }
    expect((await ask(args, "talk-other")).error).toBe(true);
    reader.evidence = new EvidenceService({ ...e.host, recipient: "visitor", visible: () => true });
    await expect(read("witness")).rejects.toThrow("correction_unavailable");
    await expect(read("hint", cursor)).rejects.toThrow("correction_unavailable");
    reader.evidence = e;
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(preview.read({ kind: "page", auth: { user: USER, access: "page", listener: "tcp", credential: null } },
      "c", args, cancelled.signal)).rejects.toThrow();
    const coverage = reader.coverage;
    reader.coverage = () => ({ active: [{ id: "wrong", source: secret }], owed: [], unknown: false });
    await expect(read("hint")).rejects.toThrow("correction_unavailable");
    reader.coverage = () => { throw Error("private"); };
    const refused = await ask(args);
    expect(refused.error).toBe(true);
    expect(JSON.stringify(refused)).not.toContain("private");
    reader.coverage = coverage;
    state.grant = "other";
    await expect(read("hint", cursor)).rejects.toThrow("correction_unavailable");
    state.grant = "1";
    stamp = "next";
    expect((await ask({ ...args, cursor: next })).details).toMatchObject({ refused: { code: "correction_stale" } });
    state.allowed = false;
    await expect(read("hint", cursor)).rejects.toThrow("correction_unavailable");
    state.allowed = true;
    mounted = false;
    expect((await ask(args)).error).toBe(true);
    mounted = true;
    expect(changes()).toEqual(after);

    const previous = await read("hint");
    await writes.run(into => {
      e.append(into, { ...revision(ref("hint", "2")), type: "edit" }, hint);
      e.append(into, revision(ref("door", "2")), door);
    });
    expect(e.compare(basis(heard)).status).toBe("conflict");
    expect(e.compare(basis(note)).status).toBe("conflict");
    expect(e.compare(basis(intercept)).status).toBe("conflict");
    for (const r of [witness, book, backstage, plan]) expect(e.compare(basis(r)).status).toBe("current");
    expect((await read("hint")).items[0].source.type).toBe("release");
    expect((await read("hint", undefined, "2")).items[0].source.type).toBe("edit");
    await expect(read("hint", previous.next!, "2")).rejects.toThrow("correction_stale");

    await writes.run(into => {
      const corrected = ref("door", "2");
      e.append(into, { ...revision(ref("intercept", "2")), type: "action", basis: basis(corrected) }, intercept);
      e.append(into, { ...revision(ref("reply-two")), type: "release", basis: basis(ref("intercept", "2")) }, null);
      e.link(into, { ...edge("return", ref("intercept", "2"), corrected), relation: "use", strength: "direct" });
    });
    const corrected = await read("door", undefined, "2");
    expect(corrected.items[0].edges[0].related.ref.rev).toBe("2");
    const refreshed = await read("door", corrected.next!, "2");
    expect(refreshed.items[0].edges[0].related.type).toBe("release");
    const final = await read("door", refreshed.next!, "2");
    expect(final.items[0].focus.ref.id).toBe("reply-two");
    expect(final.next).toBeNull();

    // Continued adjacency stays on one snapshot even after a filtered page.
    // Limit the frontier independently of the number of visible edges.
    await writes.run(into => {
      for (let i = 0; i < 8; i++) {
        const child = ref("page-" + i);
        e.append(into, revision(child), null);
        e.link(into, { ...edge("read-" + i, book, child), relation: "use", strength: "direct" });
      }
    });
    reader.evidence = new EvidenceService({ ...e.host, rows: 5 });
    const small = await read("book");
    expect(small.items[0].edges.filter(x => x.direction === "from")).toHaveLength(2);
    const more = await read("book", small.next!);
    expect(more.items[0].edges.map(x => x.id)).toEqual(["read-2", "read-3"]);
    const bounded = await read("book", more.next!);
    expect(bounded.items[0]).toMatchObject({ truncated: true, uncertain: true });
    reader.evidence = new EvidenceService({ ...e.host, bytes: 4600 });
    const narrow = await read("book");
    expect(narrow.items[0]).toMatchObject({ truncated: true, uncertain: true });
    expect(Buffer.byteLength(JSON.stringify(narrow)) + Math.ceil((narrow.next?.length ?? 0) / 3) + 44).toBeLessThanOrEqual(4600);
    reader.evidence = new EvidenceService({ ...e.host, bytes: 128 });
    await expect(read("book")).rejects.toThrow("correction_unavailable");
  } finally {
    await b.close();
    await bed.remove();
  }
});
