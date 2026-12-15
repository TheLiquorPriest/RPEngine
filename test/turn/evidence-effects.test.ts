// §5.revisions, §5.recovery and §5.contracts. Invented records on the actual migration
// runner, application's WriteQueue and the store fixture used by store/undo.
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AcceptedPart, Basis, Check, ContractFences, Delivery, EffectIntent, Fence, FenceDecision, JsonValue, Receipt, Ref, ReleaseCut, TrustedScope, WorkEvent,
} from "rp-harness/contract";
import { Auth } from "../../src/app/auth";
import { makeBackup, type StoreCopier } from "../../src/app/backup";
import { backupOps } from "../../src/app/backups-route";
import { dataPaths } from "../../src/app/config";
import { openDatabase, WriteQueue } from "../../src/app/database";
import { migrate, Migrations } from "../../src/app/migrations";
import { expiryFilter, retainedSources } from "../../src/app/retained";
import { TreeChats, TREE_MIGRATIONS } from "../../src/tree/chats";
import { type PruneDeps, planPrune } from "../../src/tree/prune";
import { TreeNotes } from "../../src/tree/notes";
import { TreeSuggestions } from "../../src/tree/suggestions";
import { STORE_MIGRATIONS } from "../../src/store/schema";
import { HARNESS_MIGRATIONS, PROMPT_MIGRATIONS } from "../../src/turn/tables";
import { clearForgotten } from "../../src/turn/forgotten";
import { turnPrompts } from "../../src/turn/prompt";
import { kvStore } from "../../src/turn/kv";
import { CallRows } from "../../src/turn/usage";
import { writeConfig } from "../app/helpers";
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

function registry(harness = Infinity, store = Infinity) {
  const migrations = new Migrations();
  migrations.add("store", STORE_MIGRATIONS.filter(s => s.version <= store));
  migrations.add("prompt", PROMPT_MIGRATIONS);
  migrations.add("files", TREE_MIGRATIONS);
  migrations.add("harness", HARNESS_MIGRATIONS.filter(s => s.version <= harness));
  return migrations;
}

test("a populated .13 file advances through 34 and 35 once, preserving the original and refusing a downgrade", async () => {
  const root = await mkdtemp(join(tmpdir(), "upgrade-"));
  const file = join(root, "story.db");
  const options = { user: USER, version: "new", backups: join(root, "copies"), now: () => 1 };
  let db = openDatabase(file, 2000);
  try {
    migrate(db, registry(33, 19), { ...options, version: "3.2.2.4.13" });
    db.run("INSERT INTO talk_change VALUES(?, 'desk', 7, 'post', 'first', 3)", [USER]);
    db.run("INSERT INTO kv VALUES(?, 'original', ?)", [USER, '{ "amount":25 }']);
    const outcome = migrate(db, registry(35), options);
    expect(outcome.applied.map(s => [s.area, s.version])).toEqual([
      ["store", 20], ["store", 21], ["store", 22], ["harness", 34], ["harness", 35],
    ]);
    if (!outcome.backup) throw Error("unavailable");
    expect((await stat(outcome.backup)).mode & 0o777).toBe(0o600);
    const before = new Database(outcome.backup, { readonly: true });
    try {
      expect(before.query("SELECT * FROM talk_change").get()).toEqual({ user: USER, talk: "desk", change: 7, tool: "post", call: "first", at: 3 });
      expect(before.query("SELECT 1 FROM sqlite_schema WHERE name='effect_intent'").get()).toBeNull();
      expect(before.query("SELECT max(version) AS v FROM migration WHERE area='harness'").get()).toEqual({ v: 33 });
    } finally { before.close(); }
    db.close();
    db = openDatabase(file, 2000);
    expect(() => migrate(db, registry(34), options)).toThrow("newer");
    expect(migrate(db, registry(35), options)).toEqual({ applied: [], backup: null });
    expect(db.query("SELECT * FROM talk_change").get()).toEqual({
      user: USER, talk: "desk", change: 7, tool: "post", call: "first", at: 3, invocation: null, target: null,
    });
    expect(db.query("SELECT value FROM kv WHERE user=? AND key='original'").get(USER)).toEqual({ value: '{ "amount":25 }' });
    expect(db.query("SELECT 1 FROM evidence_revision").get()).toBeNull();
    expect(db.query("SELECT 1 FROM effect_intent").get()).toBeNull();
    db.run("SAVEPOINT incomplete");
    db.run("DROP TRIGGER retain_effect_receipt");
    expect(() => migrate(db, registry(35), options)).toThrow("unavailable");
    db.run("ROLLBACK TO incomplete");
    db.run("RELEASE incomplete");
    db.run("DROP TABLE effect_refusal");
    expect(() => migrate(db, registry(35), options)).toThrow("unavailable");
    expect(await readdir(options.backups)).toHaveLength(1);
  } finally { db.close(); await rm(root, { recursive: true, force: true }); }
});

test("a collision rolls back all of step 35 and leaves the prior step and the backup intact", async () => {
  const root = await mkdtemp(join(tmpdir(), "collision-"));
  const options = { user: USER, version: "new", backups: join(root, "copies"), now: () => 1 };
  const db = openDatabase(join(root, "story.db"), 2000);
  try {
    migrate(db, registry(34), { ...options, version: "prior" });
    db.run("CREATE TABLE effect_receipt(user TEXT)");
    db.run("INSERT INTO effect_receipt VALUES(?)", [USER]);
    expect(() => migrate(db, registry(35), options)).toThrow("harness migration 35");
    expect(db.query("SELECT max(version) AS v FROM migration WHERE area='harness'").get()).toEqual({ v: 34 });
    expect(db.query("SELECT 1 FROM sqlite_schema WHERE name='evidence_revision'").get()).toBeNull();
    expect(db.query("SELECT * FROM effect_receipt").get()).toEqual({ user: USER });
    expect(await readdir(options.backups)).toHaveLength(1);
  } finally { db.close(); await rm(root, { recursive: true, force: true }); }
});

function open(file: string) {
  const db = openDatabase(file, 2000);
  try {
    migrate(db, registry(), { user: USER, version: "new", backups: null, now: () => 1 });
    const writes = new WriteQueue(db, 20);
    const state = { allowed: true, grant: "1", branch: "north", visible: true, admitted: true, confirmed: true, fail: false };
    const evidence = new EvidenceService({
      db, writes, scope, recipient: "watcher", store: "local", rows: 12, bytes: 16000, now: () => 4,
      authorize: (_, caller, action) => action === "recover" || (state.allowed && caller.path.branch === state.branch && caller.grant.rev === state.grant),
      visible: (_, __, recipient, r) => state.visible && recipient === "watcher" && r.id !== "hidden",
      provenance: (into, caller, fact) => {
        if (into !== db || !into.inTransaction) return;
        const chat = caller.chat;
        const paired = fact.table === "event_inbox" || fact.table === "delivery" || fact.table === "evidence_cut" ||
          (fact.table === "effect_intent" && (fact.value.mode === "paired" || fact.value.mode === "peer"));
        return { complete: true, peers: paired ? [{ store: "seat", generation: "boot", chat, session: "desk" }] : [], sources: [
          { chat, kind: "turn", item: "t" }, { chat, kind: "run", item: "r" },
          { chat, kind: "session", item: "desk" }, { chat, kind: "job", item: "ferry" },
        ] };
      },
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

test("a private full archive restores revisions, pending work, refusals and committed receipts without replay", async () => {
  const root = await mkdtemp(join(tmpdir(), "archive-"));
  const paths = dataPaths(root);
  const b = open(paths.database);
  const peer: ContractFences = {
    prepare: async () => { throw Error("unexpected"); },
    decision: async () => undefined,
    finish: async () => { throw Error("unexpected"); },
  };
  try {
    await writeConfig(paths, { lumiverse: { user: USER } });
    const folder = join(paths.files, "chats", "pier");
    await mkdir(folder, { recursive: true });
    const sibling = new Database(join(folder, "rph.sqlite"));
    try {
      sibling.run("PRAGMA journal_mode=WAL");
      sibling.run("CREATE TABLE marker(value INTEGER)");
      sibling.run("INSERT INTO marker VALUES(7)");
      const r = ref("map");
      await b.writes.run(db => {
        b.evidence.append(db, revision(r), null);
        b.evidence.depend(db, { id: "beat", scene: "landing", beat: "dock", producer: work, minimum: r,
          reasonRef: r, decisionRev: "one", consumingInput: "arrival", sourceRefs: [r], state: "pending",
          mode: "required", stage: "release" }, null);
      });
      const paid = command("paid");
      await b.effects.reserveIntent(paid);
      const previous = await b.effects.commitEffect(paid, result);
      const denied = command("denied");
      b.effects.connect(peer);
      b.state.admitted = false;
      expect((await b.effects.prepare(scope, denied.intent, denied.action)).prepared).toBe(false);
      b.state.admitted = true;
      await b.effects.reserveIntent(command("owed", "external", payment, "other"));
      const event: WorkEvent = { id: "seen", sourceStore: "seat", generation: "boot", seq: "9007199254740993",
        scope: scope.path, work, kind: "progress", at: 0, audience, rev: "first" };
      expect((await b.evidence.publish(scope, event)).status).toBe("recorded");
      const ops = backupOps(paths, () => 1, {
        owns: path => path === "chats/pier/rph.sqlite",
        admit: async () => ({ user: USER, complete: true, rows: 12, bytes: 16000, valid: () => true, release() {},
          peers: [{ path: "chats/pier/rph.sqlite", store: "seat", generation: "boot" }] }),
        copy: async (_, to) => { sibling.run("VACUUM INTO ?", [to]); return true; },
      });
      expect((await ops.plan()).skipped).toEqual([]);
      const made = await ops.make();
      expect((await stat(made.path)).mode & 0o777).toBe(0o600);
      await expect(ops.make()).rejects.toThrow("already");
      expect(await readdir(paths.backups)).toEqual([made.name]);
      const archive = new Bun.Archive(await readFile(made.path));
      const files = await archive.files();
      expect([...files.keys()].sort()).toEqual(["files/chats/pier/rph.sqlite", "rpe.db"]);
      const restored = join(root, "restored");
      await mkdir(restored, { mode: 0o700 });
      // Check the supported tar restore before openDatabase reapplies the private mode.
      const unpack = Bun.spawn(["tar", "-xf", made.path, "-C", restored], { stderr: "inherit" });
      expect(await unpack.exited).toBe(0);
      for (const name of files.keys()) expect((await stat(join(restored, name))).mode & 0o777).toBe(0o600);
      const other = new Database(join(restored, "files/chats/pier/rph.sqlite"), { readonly: true });
      try { expect(other.query("SELECT value FROM marker").get()).toEqual({ value: 7 }); }
      finally { other.close(); }
      const copy = open(dataPaths(restored).database);
      try {
        copy.effects.connect(peer);
        expect(retainedSources(copy.db, USER, "c", "session", "desk")).toBe(true);
        expect(retainedSources(copy.db, USER, "c", "session", "free")).toBe(false);
        expect((await copy.evidence.publish(scope, event)).status).toBe("duplicate");
        expect(copy.evidence.readBasis([r], [], []).sources).toEqual([r]);
        expect(copy.db.query("SELECT rev FROM dependency WHERE user=? AND path=?").get(USER, copy.evidence.path)).toEqual({ rev: "one" });
        expect(await copy.effects.commitEffect(paid, () => { throw Error("replayed"); })).toEqual(previous);
        await expect(copy.effects.reserveIntent(denied)).rejects.toThrow("conflict");
        expect(copy.effects.receipt("owed", 0)?.receipt.state).toBe("pending");
        await expect(copy.writes.run(db => copy.evidence.guardBranch(db))).rejects.toThrow("unresolved");
        copy.state.visible = false;
        expect(() => copy.effects.receipt("paid", 0)).toThrow("forbidden");
        expect(new EffectService(new EvidenceService({
          ...copy.evidence.host, scope: { ...scope, user: "user-b" },
        }), copy.effects.policy).pending(0).keys).toEqual([]);
      } finally { await copy.close(); }
    } finally { sibling.close(); }
  } finally { await b.close(); await rm(root, { recursive: true, force: true }); }
});

test("an archive with retained decisions rejects partial copies, crossing commits and other owners", async () => {
  const root = await mkdtemp(join(tmpdir(), "partial-"));
  const paths = dataPaths(root);
  const b = open(paths.database);
  try {
    await writeConfig(paths, { lumiverse: { user: USER } });
    await mkdir(paths.files);
    const store = join(paths.files, "rph.sqlite");
    const sibling = new Database(store);
    sibling.run("CREATE TABLE marker(value INTEGER)");
    sibling.close();
    const held: StoreCopier = {
      owns: () => true, copy: async () => false,
      admit: async () => ({ user: USER, complete: true, rows: 12, bytes: 16000, valid: () => true, release() {},
        peers: [{ path: "rph.sqlite", store: "seat", generation: "boot" }] }),
    };
    const legacy = await makeBackup(paths, 1, undefined, held);
    expect(legacy.skipped.map(s => s.cause)).toEqual(["held"]);
    await unlink(legacy.path);
    await b.effects.reserveIntent(command("pending", "external"));
    const foreign = new Auth({ db: b.db, writes: b.writes, owner: "other", now: () => 1, pageTokenMs: 1, sessionMs: 1, webKeyMs: null });
    await expect(backupOps(paths, () => 1, undefined, foreign).make()).rejects.toThrow("forbidden");
    await expect(backupOps(paths, () => 1, held).make()).rejects.toThrow("unavailable");
    await expect(backupOps(paths, () => 1, { ...held, owns: () => false }).make()).rejects.toThrow("unavailable");
    await expect(makeBackup(paths, 1, undefined, {
      ...held,
      copy: async (_, to) => {
        expect((await backupOps(paths, () => 1).list()).items).toEqual([]);
        await Bun.write(to, Bun.file(store));
        await b.writes.run(db => db.run("INSERT INTO kv VALUES(?, 'changed', '1')", [USER]));
        return true;
      },
    })).rejects.toThrow("unresolved");
    const link = join(paths.files, "link");
    await symlink(store, link);
    await expect(backupOps(paths, () => 1).plan()).rejects.toThrow("unavailable");
    await expect(makeBackup(paths, 1)).rejects.toThrow("unavailable");
    await unlink(link);
    await unlink(store);
    const event: WorkEvent = { id: "seen", sourceStore: "seat", generation: "boot", seq: "2",
      scope: scope.path, work, kind: "progress", at: 0, audience, rev: "first" };
    await b.evidence.publish(scope, event);
    await expect(backupOps(paths, () => 1).plan()).rejects.toThrow("unavailable");
    await expect(makeBackup(paths, 1)).rejects.toThrow("unavailable");
    await Bun.write(store, "partial");
    await expect(backupOps(paths, () => 1).plan()).rejects.toThrow("unavailable");
    await expect(makeBackup(paths, 1)).rejects.toThrow("unavailable");
    await b.writes.run(db => db.run("INSERT INTO effect_refusal VALUES('user-b','other','op',0,'id')"));
    await expect(makeBackup(paths, 1)).rejects.toThrow("forbidden");
    expect(await readdir(paths.backups)).toEqual([]);
  } finally { await b.close(); await rm(root, { recursive: true, force: true }); }
});

test("retention protects prompt, call, job and talk sources for the owning account alone", async () => {
  const b = open(":memory:");
  const { db, writes } = b;
  try {
    const prompts = turnPrompts(db, writes, () => 1);
    const calls = new CallRows(db, writes, { debug() {}, info() {}, warn() {}, error() {} });
    const { jobs } = kvStore(db, writes);
    const paid = command("paid");
    await b.effects.reserveIntent(paid);
    await b.effects.commitEffect(paid, result);
    // The former account-wide predicate matched even a settled receipt.
    expect(db.query("SELECT 1 WHERE EXISTS(SELECT 1 FROM effect_receipt WHERE user=?)").get(USER)).not.toBeNull();
    for (const user of [USER, "user-b"]) {
      await writes.run(into => {
        into.run("INSERT INTO talk_change(user,talk,change,tool,call,at) VALUES(?,'desk',1,'post','one',1)", [user]);
        into.run("INSERT INTO job(user,id,started,chat) VALUES(?,'ferry',1,'c')", [user]);
        into.run("INSERT INTO turn_prompt(user,turn,chat,layout,lore,cut,received) VALUES(?,'t','c','{}','[]','{}',1)", [user]);
        into.run("INSERT INTO agent_sent VALUES(?,'r','pilot',1,1,'c','t',NULL,'pilot','p',1,'[]')", [user]);
        into.run("INSERT INTO talk_change(user,talk,change,tool,call,at) VALUES(?,'free',1,'post','two',1)", [user]);
        into.run("INSERT INTO job(user,id,started,chat) VALUES(?,'free',1,'c')", [user]);
        into.run("INSERT INTO turn_prompt(user,turn,chat,layout,lore,cut,received) VALUES(?,'free','c','{}','[]','{}',1)", [user]);
        into.run("INSERT INTO agent_sent VALUES(?,'free','pilot',1,1,'c','free',NULL,'pilot','p',1,'[]')", [user]);
        for (const run of ["r", "free"]) into.run(`INSERT INTO call
          (user,run,agent,n,started,ended,chat,definition,model,connection,input,cache_read,cache_write,output,stop)
          VALUES(?,?,'pilot',1,1,2,'c','pilot','local','desk',1,0,0,1,'stop')`, [user, run]);
        prompts.prune(into, user, "c", 0, new Set());
      });
      expect(await calls.prune(user, 2)).toBe(user === USER ? 2 : 4);
      expect(await jobs.prune({ user }, 2)).toBe(user === USER ? 1 : 2);
      await clearForgotten({ db, writes, files: "", chats: { folders: () => null } },
        { user, chat: "c" }, { sessions: ["desk", "free"], jobs: [], folders: [], files: [] });
    }
    await expect(jobs.delete({ user: USER }, "ferry")).rejects.toThrow("unresolved");
    for (const table of ["turn_prompt", "agent_sent", "call", "job", "talk_change"]) {
      expect(db.query(`SELECT user FROM ${table}`).all()).toEqual([{ user: USER }]);
    }
  } finally { await b.close(); }
});

test("a fork pins the authenticated originals and destination while unrelated work stays prunable", async () => {
  const b = open(":memory:");
  const { db, writes } = b;
  try {
    const fork = new EvidenceService({
      ...b.evidence.host, scope: { ...scope, chat: "fork" },
      provenance: (into, caller, origin) => {
        if (!into.inTransaction || caller.chat !== "fork" || origin.table !== "evidence_revision") return;
        return { complete: true, peers: [], sources: [
          { chat: "original", kind: "session", item: "parent" },
          { chat: "original", kind: "turn", item: "prior" },
          { chat: "original", kind: "notes" },
          { chat: undefined, kind: "job", item: "carried" },
        ] };
      },
    });
    const entry = revision(ref("prior"));
    await expect(writes.run(into => {
      fork.append(into, entry, null);
      throw Error("rollback");
    })).rejects.toThrow("rollback");
    expect(retainedSources(db, USER, "original")).toBe(false);
    expect(retainedSources(db, USER, "fork")).toBe(false);
    await writes.run(into => fork.append(into, entry, null));
    expect(retainedSources(db, USER, "fork")).toBe(true);
    expect(retainedSources(db, USER, "original", "session", "parent")).toBe(true);
    expect(retainedSources(db, USER, "original", "session", "free")).toBe(false);
    expect(retainedSources(db, USER, "original", "notes")).toBe(true);
    expect(retainedSources(db, USER, "original", "suggestions")).toBe(false);
    expect(retainedSources(db, USER, undefined, "job", "carried")).toBe(true);
    expect(retainedSources(db, USER, "another")).toBe(false);
    expect(retainedSources(db, "another", "original")).toBe(false);
    const noProof = new EvidenceService({ ...b.evidence.host, provenance: () => undefined });
    await expect(writes.run(into => noProof.append(into, revision(ref("lost")), null))).rejects.toThrow("unavailable");
    expect(retainedSources(db, USER, "c")).toBe(false);
    const chatless = new EvidenceService({ ...b.evidence.host, scope: { ...scope, chat: undefined } });
    await writes.run(into => chatless.append(into, revision(ref("letter")), null));
    expect(retainedSources(db, USER, undefined, "session", "desk")).toBe(true);
    expect(retainedSources(db, USER, "c", "session", "desk")).toBe(false);
    for (const table of ["call", "agent_sent", "job", "turn_prompt", "own_job"] as const) {
      const statement = db.prepare<{ detail: string }, [string]>(
        `EXPLAIN QUERY PLAN DELETE FROM ${table} WHERE user=?${expiryFilter(db, USER, table)}`,
      );
      const plans = statement.all(USER);
      statement.finalize();
      const checks = plans.filter(p => /\b(?:SEARCH|SCAN) p\b/.test(p.detail));
      expect(checks.length).toBeGreaterThan(0);
      expect(checks.every(p => p.detail.startsWith("SEARCH p USING"))).toBe(true);
    }
    await writes.run(into => into.run("INSERT INTO dependency(user,path,id,rev,scene,body) VALUES(?,'unmapped','other','one','landing','{}')", [USER]));
    expect(retainedSources(db, USER, "another")).toBe(true);
    expect(fork.compare(basis(entry.material.source))).toEqual({ status: "unknown", cause: "unavailable" });
    expect(() => fork.readBasis([entry.material.source], [], [])).toThrow("unknown");
  } finally { await b.close(); }
});

test("a retained receipt permits suggestion and version cleanup outside an attested source", async () => {
  const b = open(":memory:");
  const { db, writes } = b;
  const chats = new TreeChats(db, writes, "");
  const notes = new TreeNotes({ db, writes, chats, files: "" });
  const suggestions = new TreeSuggestions({ db, writes, now: () => 1 });
  try {
    const paid = command("once");
    await b.effects.reserveIntent(paid);
    await b.effects.commitEffect(paid, result);
    const e = new EvidenceService({ ...b.evidence.host, provenance: () => ({ complete: true, peers: [], sources: [
      { chat: "prior", kind: "notes" }, { chat: "prior", kind: "suggestions" },
    ] }) });
    await writes.run(into => e.append(into, revision(ref("old")), null));
    for (const chat of ["prior", "c"]) {
      const agent = { id: "pilot", definition: "pilot" };
      const suggestion = await suggestions.file({ user: USER, chat, session: "free" }, agent,
        { target: { file: "log.md" }, text: "x", reason: "y" });
      if (!suggestion?.kept) throw Error("unavailable");
      await suggestions.decide(USER, suggestion.id, "dismissed");
      expect(await suggestions.pruneDecided(USER, chat, 0)).toBe(chat === "prior" ? 0 : 1);
      await writes.run(into => {
        for (const depth of [0, 1]) {
          const turn = chat + depth;
          into.run("INSERT INTO turn(user,id,chat,node,depth,kind,status,created) VALUES(?,?,?,?,?,'turn','done',1)",
            [USER, turn, chat, turn, depth]);
          into.run("INSERT INTO path_node(user,key,prev,turn,depth) VALUES(?,?,?,?,?)", [USER, turn, depth ? chat + 0 : null, turn, depth]);
        }
      });
      await notes.recordVersion(USER, chat, chat + 0, "log.md", null, "x", agent, 1, true);
      expect(await notes.fold(USER, chat, 0)).toBe(chat === "prior" ? 0 : 1);
    }
    await writes.run(into => into.run("DELETE FROM evidence_retention WHERE user=? AND origin='prior'", [USER]));
    expect(retainedSources(db, USER, "unrelated")).toBe(true);
    expect(() => b.effects.receipt("once", 0)).toThrow("unavailable");
  } finally { await b.close(); }
});

test("session cleanup spares pinned descendants and excludes a concurrent original writer through forget", async () => {
  const root = await mkdtemp(join(tmpdir(), "prune-"));
  const b = open(join(root, "story.db"));
  const { db, writes } = b;
  try {
    const chats = new TreeChats(db, writes, root);
    const folders = await chats.place(USER, "c", { character: null, chat: { name: "Harbor" } });
    const sessions = join(root, "chats", folders.character, folders.chat, "sessions");
    for (const id of ["desk", "free", "parent"]) {
      await mkdir(join(sessions, id), { recursive: true });
      await Bun.write(join(sessions, id, "marker"), id);
    }
    const suggestions = new TreeSuggestions({ db, writes, now: () => 2 });
    const removed: string[] = [];
    const deps: PruneDeps = {
      files: root, backups: join(root, "backups"), chats, db, writes, suggestions, now: () => 3,
      sessions: async () => [], jobsOfNoChat: async () => [], turning: () => false,
      forget: async (_, __, id, how) => {
        if (!how) {
          removed.push(id);
          await expect(writes.run(into => b.evidence.append(into, revision(ref("late")), null))).rejects.toThrow("unresolved");
        }
        return { session: id, done: !how, sessions: id === "parent" ? ["parent", "desk"] : [id], jobs: [],
          entries: 1, conversations: 1, bytes: 1, folders: [], files: [], earlier: [], unattributed: [] };
      },
    };
    const plan = () => planPrune(deps, USER, { what: "sessions", chat: "c" });
    const before = await plan();
    const payment = command("once");
    await b.effects.reserveIntent(payment);
    await b.effects.commitEffect(payment, result);
    await expect(before.take()).rejects.toThrow("unresolved");
    expect(removed).toEqual([]);
    const after = await plan();
    expect(after.items.map(i => i.path.split("/").at(-1))).toEqual(["free"]);
    await after.take();
    expect(removed).toEqual(["free"]);
    expect((await readdir(sessions)).sort()).toEqual(["desk", "parent"]);
    await writes.run(into => b.evidence.append(into, revision(ref("late")), null));
    await mkdir(join(sessions, "spare"));
    await clearForgotten({ db, writes, files: root, chats }, { user: USER, chat: "c" },
      { sessions: ["desk", "spare"], jobs: [], folders: ["sessions/desk", "sessions/spare"], files: [] });
    expect((await readdir(sessions)).sort()).toEqual(["desk", "parent"]);
    await chats.deleted(USER, "c", 4);
    expect(await Bun.file(join(sessions, "desk", "marker")).text()).toBe("desk");
    expect((await planPrune(deps, USER, { what: "chat", chat: "c" })).items).toEqual([]);
    const other = await chats.place(USER, "other", { character: null, chat: { name: "Island" } });
    const folder = join(root, "chats", other.character, other.chat);
    await mkdir(folder, { recursive: true });
    await Bun.write(join(folder, "marker"), "x");
    await chats.deleted(USER, "other", 4);
    const unrelated = await planPrune(deps, USER, { what: "chat", chat: "other" });
    expect(unrelated.items).toHaveLength(1);
    await unrelated.take();
    expect(await Bun.file(join(folder, "marker")).exists()).toBe(false);
    expect(b.effects.receipt("once", 0)?.receipt.state).toBe("committed");
  } finally { await b.close(); await rm(root, { recursive: true, force: true }); }
});

test("two required peers need the exact admitted inventory and a stable cut through publication", async () => {
  const root = await mkdtemp(join(tmpdir(), "inventory-"));
  const paths = dataPaths(root);
  const b = open(paths.database);
  const first = { path: "one/rph.sqlite", store: "first", generation: "boot" };
  const second = { path: "two/rph.sqlite", store: "second", generation: "boot" };
  const live: Database[] = [];
  try {
    await writeConfig(paths, { lumiverse: { user: USER } });
    for (const p of [first, second]) {
      await mkdir(join(paths.files, p.path, ".."), { recursive: true });
      const db = new Database(join(paths.files, p.path));
      live.push(db);
      db.run("PRAGMA journal_mode=WAL");
      db.run("CREATE TABLE marker(value INTEGER)");
      db.run("INSERT INTO marker VALUES(1)");
    }
    const e = new EvidenceService({ ...b.evidence.host, producer: () => true,
      provenance: (_, __, origin) => origin.table === "event_inbox" ? { complete: true, sources: [],
        peers: [{ store: origin.value.sourceStore, generation: "boot", chat: "c", session: origin.value.sourceStore }] } : undefined });
    for (const p of [first, second]) await e.publish(scope, { id: p.store, sourceStore: p.store, generation: "boot",
      seq: "1", scope: scope.path, work, kind: "progress", at: 0, audience, rev: "first" });
    expect(retainedSources(b.db, USER, "c", "session", "first")).toBe(true);
    expect(retainedSources(b.db, USER, "c", "session", "second")).toBe(true);
    const plan = b.db.query<{ detail: string }, [string, string, string]>(
      "EXPLAIN QUERY PLAN SELECT 1 FROM evidence_peer WHERE user=? AND store=? AND generation=?",
    ).all(USER, first.store, first.generation);
    expect(plan.some(row => row.detail.startsWith("SEARCH evidence_peer USING PRIMARY KEY"))).toBe(true);
    let peers = [first, second];
    let mode = "ready";
    let held = false;
    const stores: StoreCopier = {
      owns: path => peers.some(p => p.path === path),
      admit: async () => {
        expect(held).toBe(false);
        held = true;
        await b.writes.settled();
        return { user: USER, complete: true, rows: mode === "short" ? 1 : 12, bytes: mode === "small" ? 1 : 16000,
          peers, valid: () => held && mode !== "revoked", release: () => { held = false; } };
      },
      copy: async (path, to) => {
        expect(held).toBe(true);
        if (path === second.path && mode === "held") return false;
        live[path === first.path ? 0 : 1].run("VACUUM INTO ?", [to]);
        if (path === second.path && mode === "write") live[0].run("INSERT INTO marker VALUES(2)");
        if (path === second.path && mode === "revoke") mode = "revoked";
        if (path === second.path && mode === "changed") peers[0] = { ...first, generation: "moved" };
        return true;
      },
    };
    const ops = backupOps(paths, () => 1, stores);
    await expect(makeBackup(paths, 1)).rejects.toThrow("unavailable");
    const { owns, copy } = stores;
    await expect(makeBackup(paths, 1, undefined, { owns, copy })).rejects.toThrow("unavailable");
    peers = [first];
    await expect(ops.make()).rejects.toThrow("unavailable");
    peers = [first, { ...second, store: "extra" }];
    await expect(ops.make()).rejects.toThrow("unavailable");
    peers = [first, { ...second, generation: "older" }];
    await expect(ops.plan()).rejects.toThrow("unavailable");
    peers = [first, second];
    for (mode of ["short", "small"]) {
      await expect(ops.make()).rejects.toThrow("unavailable");
      expect(held).toBe(false);
    }
    for (mode of ["held", "write", "revoke", "changed"]) {
      await expect(ops.make()).rejects.toThrow(mode === "held" ? "unavailable" : "unresolved");
      expect(held).toBe(false);
      expect(await readdir(paths.backups)).toEqual([]);
    }
    mode = "ready";
    peers = [first, second];
    const made = await ops.make();
    expect(held).toBe(false);
    expect(made.files).toBe(2);
    live.pop()?.close();
    await unlink(join(paths.files, second.path));
    await expect(ops.plan()).rejects.toThrow("unavailable");
    await expect(ops.make()).rejects.toThrow("unavailable");
    expect(held).toBe(false);
  } finally {
    for (const db of live) db.close();
    await b.close();
    await rm(root, { recursive: true, force: true });
  }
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
  let b = open(file);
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
