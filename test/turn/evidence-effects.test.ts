// §5.revisions, §5.recovery and §5.contracts. Invented records on the actual migration
// runner, application's WriteQueue and the store fixture used by store/undo.
import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { link, lstat, mkdir, mkdtemp, rename, readFile, readdir, rm, stat, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AcceptedPart, Basis, Check, ContractFences, Delivery, EffectIntent, Fence, JsonValue, Ref, ReleaseCut, WorkEvent } from "../../src/shared/host-contracts";
import type { FenceDecision, Receipt, TrustedScope } from "../../src/shared/host-contracts";
import { compose } from "../../src/app/compose";
import { lineLog, openApp } from "../../src/app";
import { makeBed, writeConfig } from "../app/helpers";
import { digest, same } from "../../src/turn/evidence/scope";
import { takeFolderLock } from "../../src/app/data-folder";
import { Auth } from "../../src/app/auth";
import { makeBackup, type StoreCopier } from "../../src/app/backup";
import { backupOps } from "../../src/app/backups-route";
import { Builds } from "../../src/app/update";
import { CONFIG_DEFAULTS, dataPaths } from "../../src/app/config";
import { openDatabase, WriteQueue } from "../../src/app/database";
import { familyTools } from "../../src/assistant/kit";
import { Lines, shippedTexts as guidance } from "../../src/iface/texts";
import { ASSISTANT_DEFAULTS } from "../../src/assistant/settings";
import { family } from "../../src/assistant/tools/revisions";
import { migrate, Migrations } from "../../src/app/migrations";
import { isRecord } from "../../src/shared/json";
import { expiryFilter, retainedBackup, retainedSources } from "../../src/app/retained";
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
import { EvidenceService, type RevisionRecord } from "../../src/turn/evidence";
import { CorrectionPreview, type CorrectionReader } from "../../src/turn/correction-preview";
import { evidenceRoutes } from "../../src/turn/evidence-routes";
import { EffectService, effectIntent, reversalArgs, type Command, type Writer } from "../../src/turn/effects";
import { engine, pay, testStore, USER } from "../store/fixtures";
import { callRoute } from "../app/call";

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
      ["store", 20], ["store", 21], ["store", 22], ["store", 23], ["harness", 34], ["harness", 35],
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
    db.run("SAVEPOINT incomplete");
    db.run("DROP TABLE effect_refusal");
    expect(() => migrate(db, registry(35), options)).toThrow("unavailable");
    db.run("ROLLBACK TO incomplete");
    db.run("RELEASE incomplete");
    const joined = { ...options, version: "joined" };
    const current = migrate(db, registry(), joined);
    expect(current.applied.map(s => [s.area, s.version])).toEqual([["harness", 36], ["harness", 37], ["harness", 38], ["harness", 39], ["harness", 40], ["harness", 41], ["harness", 42], ["harness", 43], ["harness", 44]]);
    expect(await readdir(options.backups)).toHaveLength(2);
    db.close();
    db = openDatabase(file, 2000);
    expect(migrate(db, registry(), joined)).toEqual({ applied: [], backup: null });
    expect(db.query("SELECT value FROM kv WHERE user=? AND key='original'").get(USER)).toEqual({ value: '{ "amount":25 }' });
    for (const object of ["INDEX dependency_required", "TRIGGER retain_dependency_choice", "TABLE dependency_choice",
      "INDEX job_by_state", "INDEX job_by_chat", "INDEX approval_by_job", "INDEX call_dedup",
      "INDEX turn_ledger_speech_source", "TABLE trace_projection"]) {
      db.run("SAVEPOINT damaged");
      db.run("DROP " + object);
      expect(() => retainedBackup(db, USER)).toThrow("unavailable");
      expect(() => migrate(db, registry(), joined)).toThrow("unavailable");
      db.run("ROLLBACK TO damaged");
      db.run("RELEASE damaged");
    }
  } finally { db.close(); await rm(root, { recursive: true, force: true }); }
});

test("upgrades preserve scoped history at each migration boundary", () => {
  const options = { user: USER, version: "joined", backups: null, now: () => 1 };
  for (const version of [39, 40, 41, 42, 43]) {
    const pending = Array.from({ length: 44 - version }, (_, i) => ["harness" as const, version + 1 + i]);
    const db = openDatabase(":memory:", 2000);
    try {
      const prior = registry(version);
      migrate(db, prior, options);
      expect(retainedBackup(db, USER)).toBeFalse();
      db.run("INSERT INTO trace_projection VALUES(?,'scope','one',7)", [USER]);
      db.run(`INSERT INTO approval(user,id,chat,turn,job,agent,call,tool,lane,args,asked,state)
        VALUES(?,'one','',NULL,'haul','{}','call','move','assistant','{}',1,'waiting')`, [USER]);
      expect(retainedBackup(db, USER)).toBeTrue();
      expect(migrate(db, registry(), options).applied.map(s => [s.area, s.version]))
        .toEqual(pending);
      expect(migrate(db, registry(), options)).toEqual({ applied: [], backup: null });
      expect(db.query("SELECT through FROM trace_projection WHERE user=? AND trace_scope='scope' AND run='one'").get(USER))
        .toEqual({ through: 7 });
      expect(retainedBackup(db, USER)).toBeTrue();
      for (const damage of [
        "DELETE FROM migration WHERE area='harness' AND version=38",
        "DELETE FROM migration WHERE area='harness' AND version=39",
        "DELETE FROM migration WHERE area='harness' AND version=40",
        "DELETE FROM migration WHERE area='harness' AND version=41",
        "DELETE FROM migration WHERE area='harness' AND version=42",
        "DROP INDEX approval_by_job",
        "DROP INDEX approval_by_job; CREATE INDEX approval_by_job ON approval(user,chat,job,turn,state)",
        "DROP INDEX approval_by_job; CREATE INDEX approval_by_job ON approval(user,chat,turn,job,state) WHERE state='waiting'",
        "DROP INDEX approval_by_job; CREATE INDEX approval_by_job ON approval(user,chat,turn,job COLLATE NOCASE,state)",
        "DROP INDEX approval_by_job; CREATE INDEX approval_by_job ON approval(user,chat,turn,job,state DESC)",
        "DROP INDEX approval_by_job; CREATE UNIQUE INDEX approval_by_job ON approval(user,chat,turn,job,state)",
        "DROP INDEX job_by_chat",
        "DROP INDEX job_by_chat; CREATE INDEX job_by_chat ON job(chat,user)",
        "DROP INDEX job_by_chat; CREATE UNIQUE INDEX job_by_chat ON job(user,chat)",
        "DROP INDEX job_by_chat; CREATE INDEX job_by_chat ON job(user,chat) WHERE state='running'",
        "DROP INDEX job_by_chat; CREATE INDEX job_by_chat ON job(user,chat COLLATE NOCASE)",
        "DROP INDEX job_by_chat; CREATE INDEX job_by_chat ON job(user,chat,lower(id))",
        "DROP INDEX job_by_state; CREATE INDEX job_by_state ON job(state,user)",
        "ALTER TABLE agent_sent RENAME COLUMN trace_scope TO unscoped",
        "ALTER TABLE trace_projection RENAME COLUMN through TO unscoped",
        "DROP TABLE migration",
      ]) {
        db.run("SAVEPOINT damaged");
        db.exec(damage);
        expect(() => retainedBackup(db, USER)).toThrow("unavailable");
        if (damage !== "DROP TABLE migration") expect(() => migrate(db, registry(), options)).toThrow("unavailable");
        db.run("ROLLBACK TO damaged");
        db.run("RELEASE damaged");
        expect(retainedBackup(db, USER)).toBeTrue();
      }
      // Finish the destructive schema checks before preparing an indexed read.
      const lookup = "SELECT id FROM approval INDEXED BY approval_by_job WHERE user=? AND chat='' AND turn IS NULL AND job='haul' AND state='waiting'";
      const read = db.prepare<{ id: string }, [string]>(lookup);
      const plan = db.prepare<{ detail: string }, [string]>("EXPLAIN QUERY PLAN " + lookup);
      try {
        expect(read.all(USER)).toEqual([{ id: "one" }]);
        expect(plan.all(USER).map(r => r.detail))
          .toEqual(["SEARCH approval USING INDEX approval_by_job (user=? AND chat=? AND turn=? AND job=? AND state=?)"]);
      } finally {
        plan.finalize();
        read.finalize();
      }
      db.run("INSERT INTO trace_projection VALUES('another','scope','one',7)");
      expect(() => retainedBackup(db, USER)).toThrow("forbidden");
    } finally { db.close(); }
  }
});

test("fresh and upgraded recovery lookups seek only the owner's queued and running jobs", () => {
  const sql = "SELECT 1 FROM job INDEXED BY job_by_state WHERE user=? AND state IN ('queued','running') LIMIT 1";
  const options = { user: USER, version: "current", backups: null, now: () => 1 };
  for (const upgrade of [false, true]) {
    const db = openDatabase(":memory:", 2000);
    try {
      migrate(db, upgrade ? registry(37) : registry(), options);
      db.run(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<512)
        INSERT INTO job(user,id,state) SELECT ?,i,'done' FROM n`, [USER]);
      db.run("INSERT INTO job(user,id,state) VALUES('other','one','running'),('other','two','queued')");
      if (upgrade) {
        expect(db.query("SELECT 1 FROM sqlite_schema WHERE name='job_by_state'").get()).toBeNull();
        expect(migrate(db, registry(), options).applied.map(s => [s.area, s.version])).toEqual([["harness", 38], ["harness", 39], ["harness", 40], ["harness", 41], ["harness", 42], ["harness", 43], ["harness", 44]]);
      }
      expect(migrate(db, registry(), options)).toEqual({ applied: [], backup: null });
      expect(db.query<{ detail: string }, [string]>("EXPLAIN QUERY PLAN " + sql).all(USER).map(r => r.detail))
        .toEqual(["SEARCH job USING COVERING INDEX job_by_state (user=? AND state=?)"]);
      const active = db.query(sql);
      expect(active.get(USER)).toBeNull();
      expect(active.get("other")).not.toBeNull();
      for (const state of ["queued", "running"]) {
        db.run("UPDATE job SET state=? WHERE user=? AND id='1'", [state, USER]);
        expect(active.get(USER)).not.toBeNull();
      }
      db.run("UPDATE job SET state='done' WHERE user=? AND id='1'", [USER]);
      expect(active.get(USER)).toBeNull();
    } finally { db.close(); }
  }
});

test("fresh and upgraded first-turn lookups seek the exact chat across all job history", () => {
  const sql = "SELECT 1 FROM job INDEXED BY job_by_chat WHERE user=? AND chat=? LIMIT 1";
  const options = { user: USER, version: "current", backups: null, now: () => 1 };
  for (const upgrade of [false, true]) {
    const db = openDatabase(":memory:", 2000);
    try {
      migrate(db, upgrade ? registry(40) : registry(), options);
      db.run("INSERT INTO job(user,id,started,chat,state,value) VALUES(?, 'old',0,'bay','done','{}'),('other','one',1,'pier','queued','{}')", [USER]);
      db.run(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<512)
        INSERT INTO job(user,id,started,chat,state) SELECT ?,i,i,'other','done' FROM n`, [USER]);
      const rows = db.query("SELECT rowid, * FROM job ORDER BY rowid");
      const prior = rows.all();
      if (upgrade) {
        expect(db.query("SELECT 1 FROM sqlite_schema WHERE name='job_by_chat'").get()).toBeNull();
        expect(migrate(db, registry(), options).applied.map(s => [s.area, s.version])).toEqual([["harness", 41], ["harness", 42], ["harness", 43], ["harness", 44]]);
      }
      expect(migrate(db, registry(), options)).toEqual({ applied: [], backup: null });
      expect(rows.all()).toEqual(prior);
      expect(db.query<{ detail: string }, [string, string]>("EXPLAIN QUERY PLAN " + sql).all(USER, "bay").map(r => r.detail))
        .toEqual(["SEARCH job USING COVERING INDEX job_by_chat (user=? AND chat=?)"]);
      const any = db.query(sql);
      expect(any.get(USER, "bay")).not.toBeNull();
      expect(any.get(USER, "pier")).toBeNull();
      expect(any.get("other", "pier")).not.toBeNull();
      expect(any.get("other", "bay")).toBeNull();
    } finally { db.close(); }
  }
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

for (const [step, collision, created] of [
  [37, "dependency_required", "dependency_choice"],
  [38, "job_by_state", "trace_projection"], [39, "trace_projection", "turn_ledger_speech_source"],
  [41, "job_by_chat", "retention_store"],
  [42, "approval_by_job", "retention_store"],
] as const) {
  test("a failed harness migration " + step + " preserves the earlier prefix and its copy", async () => {
    const root = await mkdtemp(join(tmpdir(), "collision-"));
    const options = { user: USER, version: "new", backups: join(root, "copies"), now: () => 1 };
    const db = openDatabase(join(root, "story.db"), 2000);
    try {
      migrate(db, registry(step - 1), { ...options, version: "prior" });
      if (step === 39) {
        // An unrecorded projection is already a partial store. Also exercise
        // rollback at the final CREATE using a conflicting index name.
        db.run("SAVEPOINT incomplete");
        db.run("CREATE TABLE trace_projection(user TEXT)");
        expect(() => retainedBackup(db, USER)).toThrow("unavailable");
        expect(() => migrate(db, registry(), options)).toThrow("unavailable");
        db.run("ROLLBACK TO incomplete");
        db.run("RELEASE incomplete");
        db.run("CREATE INDEX trace_projection ON job(user)");
      } else db.run("CREATE TABLE " + collision + "(user TEXT)");
      expect(() => migrate(db, registry(), options)).toThrow("harness migration " + step);
      expect(db.query("SELECT max(version) AS v FROM migration WHERE area='harness'").get()).toEqual({ v: step - 1 });
      expect(db.query("SELECT 1 FROM sqlite_schema WHERE name=?").get(created)).toBeNull();
      expect(await readdir(options.backups)).toHaveLength(1);
    } finally { db.close(); await rm(root, { recursive: true, force: true }); }
  });
}

function open(file: string) {
  const db = openDatabase(file, 2000);
  try {
    migrate(db, registry(), { user: USER, version: "new", backups: null, now: () => 1 });
    const writes = new WriteQueue(db, 20);
    const state = { bindingRev: "v1", allowed: true, grant: "1", branch: "north", visible: true, admitted: true, confirmed: true, fail: false };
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
      approve: (_, who, { intent, action, mode }) => {
        if (intent.actor !== "owner" || !state.admitted && mode !== "peer") return;
        const bindingRev = state.bindingRev;
        const checks: Check[] = [];
        if (!state.admitted) {
          const [check] = prepared(who, intent, action, bindingRev).checks;
          checks.push({ ...check, status: "forbidden" });
        }
        return { bindingRev, checks, pinned: [], resources: [intent.target] };
      },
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

async function identity(file: string) {
  const { dev, ino } = await lstat(file, { bigint: true });
  return { dev, ino };
}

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
      expect((await b.effects.prepare(scope, denied.intent, denied.action, { bindingRev: "v1" })).prepared).toBe(false);
      b.state.admitted = true;
      await b.effects.reserveIntent(command("owed", "external", payment, "other"));
      const event: WorkEvent = { id: "seen", sourceStore: "seat", generation: "boot", seq: "9007199254740993",
        scope: scope.path, work, kind: "progress", at: 0, audience, rev: "first" };
      expect((await b.evidence.publish(scope, event)).status).toBe("recorded");
      const ops = backupOps(paths, () => 1, {
        owns: path => path === "chats/pier/rph.sqlite",
        admit: async () => ({ user: USER, complete: true, rows: 12, bytes: 16000, valid: () => true, confirm: async () => true, release() {},
          peers: [{ file: await identity(join(folder, "rph.sqlite")), path: "chats/pier/rph.sqlite", store: "seat", generation: "boot" }] }),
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

function prepared(who: TrustedScope, intent: EffectIntent, action: string, bindingRev = "v1"): { fence: Fence; checks: Check[] } {
  const id = createHash("sha256").update(JSON.stringify([who, intent, action, bindingRev],
    (_, value) => value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value)).digest("hex");
  const fence = { id, op: intent.op, index: intent.index, action, scope: who.path,
    basis: intent.basis, grant: who.grant, pinned: [ref("artifact")], bindingRev };
  return { fence, checks: [{ action, bindingRev, work: intent.origin, expected: [], owner: null, fixers: [],
    source: null, missing: [], checkedAt: 1, fence: id, status: "satisfied" }] };
}

function cancellation(cmd: Command, bindingRev = "v1"): Required<Parameters<ContractFences["prepare"]>[3]> {
  const { fence } = prepared(scope, cmd.intent, cmd.action, bindingRev);
  return { bindingRev, decision: { state: "aborted", fence: fence.id, cause: "cancelled" } };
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
      request: "letter", form: "unknown", status: "offered", offeredSeq: "1",
    };
    const admitted: Delivery = { ...observation, form: "whole", status: "admitted", entry: "2", placedSeq: "3" };
    const view: Delivery = { ...admitted, status: "request-visible", visibleSeq: "5",
      span: { from: 1, to: 13, part: "body", digest: source.digest } };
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
      e.delivery(db, admitted);
      e.delivery(db, view);
      e.markRelease(db, complete, 7);
    });
    expect(e.carry(complete).stagedOrd).toBe(7);
    expect(() => e.carry({ ...complete, completion: "other" })).toThrow("conflict");
    await expect(writes.run(db => e.delivery(db, { ...admitted, placedSeq: "4" }))).rejects.toThrow("conflict");
    expect(b.db.query("SELECT count(*) AS n FROM delivery").get()).toEqual({ n: 3 });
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
    const prepared = await b.effects.prepare(scope, intent, "post", { bindingRev: "v1" });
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
    await expect(b.effects.prepare(scope, intent, "post", { bindingRev: "v1" })).rejects.toThrow("unresolved");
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
    expect(await b.effects.prepare(scope, denied.intent, denied.action, { bindingRev: "v1" })).toMatchObject({
      prepared: false, denied: cancellation(denied).decision.fence, checks: [{ status: "forbidden" }],
    });
    await b.close();
    b = open(file);
    b.effects.connect(peer);
    expect((await b.effects.prepare(scope, denied.intent, denied.action, { bindingRev: "v1" })).prepared).toBe(false);
    await expect(b.effects.reserveIntent(denied)).rejects.toThrow("conflict");
    await expect(b.effects.prepare(scope, denied.intent, "another", { bindingRev: "v1" })).rejects.toThrow("conflict");
    await b.writes.run(db => b.evidence.guardBranch(db));
    const op = command("incoming");
    const attempt = () => b.effects.prepare(scope, op.intent, op.action, { bindingRev: "v1" });
    const [first, second] = await Promise.all([attempt(), attempt()]);
    if (!first.prepared) throw Error("refused");
    const other = prepared(scope, op.intent, op.action).fence;
    expect(second).toEqual(first);
    expect(first.fence.id).toBe(other.id);
    expect(first.fence.pinned).toEqual([]);
    expect(b.effects.held(other)).toBe(true);
    expect(b.effects.held({ ...other, bindingRev: "wrong" })).toBe(false);
    await expect(b.effects.prepare(scope, { ...op.intent, target: "changed" }, op.action, { bindingRev: "v1" })).rejects.toThrow("conflict");
    await expect(b.effects.prepare(scope, command("competitor").intent, op.action, { bindingRev: "v1" })).rejects.toThrow("unresolved");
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
    prepare: async (s, i, a) => response === "negative" ? { prepared: false, denied: prepared(s, i, a).fence.id, checks: [] }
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
    await expect(effects.prepare(scope, { ...intent, argsDigest: "wrong" }, action, { bindingRev: "v1" })).rejects.toThrow("conflict");
    expect((await effects.prepare(scope, intent, action, { bindingRev: "v1" })).prepared).toBe(true);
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
    expect(retainedSources(b.db, USER, "c", "session", "desk")).toBe(true);
    expect(retainedSources(b.db, USER, "c", "session", "other")).toBe(false);
    expect(b.db.query("SELECT 1 FROM evidence_unplaced WHERE user=?").get(USER)).toBeNull();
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
  const offer: Delivery = { ...revision(heard).material, id: "receipt", request: "read", recipient: "watcher",
    conversation: "first", offeredSeq: "1", status: "offered", form: "unknown" };
  const accepted: Delivery = { ...offer, status: "admitted", placedSeq: "2", form: "range" };
  const view: Delivery = { ...accepted, status: "request-visible", visibleSeq: "3", size: 3,
    span: { part: "first", from: 2, to: 5, digest: "unprojected" } };
  const sent: Delivery = { ...view, status: "transport", sentSeq: "4" };
  const pending: Delivery = { ...offer, id: "other", request: "held" };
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
      for (const row of [offer, accepted, view, sent, pending]) e.delivery(into, row);
    });

    let stamp = "first";
    let mounted = true;
    const reader: CorrectionReader = {
      evidence: new EvidenceService({ ...e.host, rows: 24 }),
      firstInvocation: "original",
      version: () => stamp,
      revision: (id, rev) => id === "wrong" ? hint : ref(id, rev),
      coverage(source) {
        if (source.id === "note") return;
        if (source.id !== "heard") return { active: [], owed: [], unknown: false };
        return {
          active: [{ id: "recorder", source, recipient: "watcher", delivery: sent }],
          owed: [{ id: "relief", source, recipient: "watcher", delivery: pending }],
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
    const texts = guidance(new URL("../../guidance", import.meta.url).pathname);
    const answers = Lines.parse((await texts.read("prompts", "revisions-answers"))!, "revisions-answers");
    expect(answers.problems).toEqual([]);
    for (const key of ["correction_invalid", "correction_unavailable", "correction_stale"]) {
      expect(answers.line(key)?.trim()).toBeTruthy();
    }
    const tools = await familyTools([family], {
      app, services: { correctionPreview: () => preview }, turns: () => { throw Error(); }, chatName: async () => null,
    }, texts, { ...ASSISTANT_DEFAULTS });
    const tool = tools.find(item => item.name === "correction_preview")!;
    expect(tool).toMatchObject({ name: "correction_preview", tier: "read", replay: "safe", reading: true });
    expect(tool.parameters.properties).toMatchObject({ selected: { type: "boolean" }, ref: { type: "string" },
      rev: { type: "string" }, cursor: { type: "string" } });
    expect(tool.parameters.properties).not.toHaveProperty("chat");
    expect(tool.parameters.required).toBeUndefined();
    const ask = (args: JsonValue, session = "talk-desk") => tool.run(args, {
      scope: { user: USER, chat: "c", session }, agent: { id: "desk", definition: "assistant" }, run: "first",
      callId: "read", signal: new AbortController().signal, onUpdate: () => undefined,
    });
    const changes = () => db.query("SELECT total_changes() AS n").get();
    const before = changes();
    const args = { ref: hint.id, rev: hint.rev };
    const invalidCalls: JsonValue[] = [{}, { selected: false }, { selected: "true" }, { selected: true, ...args },
      { selected: true, chat: "c" }, { selected: true, level: "chat" }, { selected: true, cursor: "next" },
      { selected: true, extra: "other" }, { ...args, chat: "c" }, { ...args, selected: false }];
    for (const invalid of invalidCalls) {
      expect((await ask(invalid)).details).toMatchObject({ refused: { code: "correction_invalid" } });
    }
    expect((await ask({ selected: true })).details).toMatchObject({ refused: { code: "correction_unavailable" } });
    const first = await read("hint");
    const reply = await ask(args);
    expect(reply.error).toBeUndefined();
    const text = answers.line("correction_preview", { ...args, n: 3, one: false, more: true, uncertain: true });
    if (!text) throw Error();
    expect(reply.content[0]).toEqual({ type: "text", text });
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
    reader.firstInvocation = "different";
    expect((await ask({ ...args, cursor: next })).details).toMatchObject({ refused: { code: "correction_stale" } });
    reader.firstInvocation = "original";
    const continued = await ask({ ...args, cursor: next });
    expect(continued.data).toMatchObject({ items: second.items });
    expect(second.items[0]).toMatchObject({
      path: ["spoken"], focus: { ref: { id: "heard" } }, uncertain: true,
      active: [{ id: "recorder", delivery: { form: "range", status: "transport" } }],
      owed: [{ id: "relief", delivery: { form: "unknown", status: "offered" } }],
    });
    expect(second.items[0].edges.map(x => [x.id, x.direction, x.category, x.related.type])).toEqual([
      ["remembered", "from", "dependent", "note"], ["spoken", "to", "dependent", "release"],
      ["saw", "to", "independent", "observation"],
    ]);
    expect(JSON.stringify(second)).not.toMatch(/unprojected|digest|book|late"|pilot|secret|span|conversation|request/);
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
    reader.evidence = new EvidenceService({ ...e.host, rows: 24 });
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(preview.read({ kind: "page", auth: { user: USER, access: "page", listener: "tcp", credential: null } },
      "c", args, cancelled.signal)).rejects.toThrow();
    const coverage = reader.coverage;
    reader.coverage = source => ({
      active: [{ id: "absent", source, recipient: "watcher", delivery: { ...sent, id: "missing" } }],
      owed: [], unknown: false,
    });
    expect((await read("heard")).items[0]).toMatchObject({ active: [{ id: "absent" }], coverageUnknown: true });
    reader.coverage = source => ({
      active: [{ id: "unverified", source, recipient: "watcher", delivery: { ...sent, span: { ...sent.span!, digest: "changed" } } }],
      owed: [], unknown: false,
    });
    expect((await read("heard")).items[0].active).toEqual([{ id: "unverified" }]);
    reader.coverage = () => ({ active: [{ id: "wrong", source: secret, recipient: "watcher" }], owed: [], unknown: false });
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

    const whole: Delivery = { ...offer, id: "full", request: "full-request" };
    const placed: Delivery = { ...whole, status: "admitted", placedSeq: "2", form: "whole" };
    const mapped: Delivery = { ...placed, status: "request-visible", visibleSeq: "3",
      span: { part: "original", from: 1, to: 13, digest: heard.digest } };
    const wire: Delivery = { ...mapped, status: "transport", sentSeq: "4" };
    await writes.run(into => { for (const row of [whole, placed, mapped, wire]) e.delivery(into, row); });
    reader.coverage = source => ({
      active: [{ id: "whole", source, recipient: "watcher", delivery: wire }], owed: [], unknown: false,
    });
    expect((await read("heard")).items[0]).toMatchObject({ coverageUnknown: false,
      active: [{ id: "whole", delivery: { form: "whole", status: "transport" } }] });
    reader.evidence = new EvidenceService({ ...e.host, rows: 6 });
    await expect(read("heard")).rejects.toThrow("correction_unavailable");
    reader.evidence = new EvidenceService({ ...e.host, rows: 24 });
    reader.coverage = coverage;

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
    reader.evidence = new EvidenceService({ ...e.host, rows: 8 });
    const small = await read("book");
    expect(small.items[0].edges.filter(x => x.direction === "from")).toHaveLength(2);
    const more = await read("book", small.next!);
    expect(more.items[0].edges.filter(x => x.direction === "from").map(x => x.id)).toEqual(["read-2", "read-3"]);
    const middle = await read("book", more.next!);
    const bounded = await read("book", middle.next!);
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

// Exercise both private port roles with two independent SQLite queues.
// The assembled H writer is covered separately by the paired integration run.
test("opposite first pins unwind after reopen using only recovery authority, even with a lost refusal", async () => {
  const root = await mkdtemp(join(tmpdir(), "opposite-"));
  const files = [join(root, "left.db"), join(root, "right.db")];
  let left = open(files[0]), right = open(files[1]);
  const one = command("first", "paired");
  const two = command("second", "paired");
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let paused = true, lose = true;
  const link = () => {
    left.effects.connect({
      prepare: async (...args) => {
        expect(left.db.inTransaction).toBe(false);
        if (paused) {
          entered.resolve();
          await resume.promise;
        }
        const reply = await right.effects.prepare(...args);
        if (args[3].decision && lose) {
          expect(args[3]).toEqual(cancellation(one));
          expect(reply.prepared).toBe(false);
          lose = false;
          throw Error("lost");
        }
        return reply;
      },
      decision: (...args) => right.effects.decision(...args),
      finish: (...args) => right.effects.finish(...args),
    });
    right.effects.connect(left.effects);
  };
  const reopen = async () => {
    await left.close();
    await right.close();
    left = open(files[0]);
    right = open(files[1]);
    left.state.allowed = right.state.allowed = false;
    link();
  };
  try {
    link();
    const start = left.effects.reserveIntent(one);
    await entered.promise;
    await expect(right.effects.reserveIntent(two)).rejects.toThrow("unresolved");
    paused = false;
    resume.resolve();
    await expect(start).rejects.toThrow("unresolved");
    await reopen();
    await left.effects.abort(one.intent.op, 0, "cancelled");
    await right.effects.abort(two.intent.op, 0, "cancelled");
    await expect(left.effects.recover(one.intent.op, 0)).rejects.toThrow("lost");
    expect(left.effects.pending(0).keys).toHaveLength(1);
    expect(right.effects.pending(0).keys).toHaveLength(1);
    expect(right.db.query("SELECT count(*) AS n FROM effect_refusal").get()).toEqual({ n: 1 });
    await reopen();
    expect(await right.effects.recover(two.intent.op, 0)).toEqual(cancellation(two).decision);
    expect(await left.effects.recover(one.intent.op, 0)).toEqual(cancellation(one).decision);
    await reopen();
    const pairs: [typeof left, Command][] = [[left, two], [right, one]];
    for (const [host, other] of pairs) {
      expect(host.effects.pending(0).keys).toHaveLength(0);
      expect(host.db.query("SELECT count(*) AS n FROM effect_pin").get()).toEqual({ n: 0 });
      expect(host.db.query("SELECT count(*) AS n FROM effect_refusal").get()).toEqual({ n: 1 });
      expect(host.db.query("SELECT count(*) AS n FROM effect_intent").get()).toEqual({ n: 1 });
      expect(host.effects.outbox(0).events).toHaveLength(2);
      expect(await host.effects.decision(scope, other.intent.op, 0)).toBeUndefined();
      host.state.allowed = true;
      await host.writes.run(db => host.evidence.guardBranch(db));
      expect((await host.effects.prepare(scope, other.intent, other.action, { bindingRev: "v1" })).prepared).toBe(false);
      await expect(host.effects.reserveIntent(other)).rejects.toThrow("conflict");
    }
  } finally {
    resume.resolve();
    await left.close();
    await right.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("abort proof must match the authenticated owner, scope, binding and live connection", async () => {
  const b = open(":memory:");
  const op = command("absent", "paired");
  const proof = cancellation(op);
  let remote: FenceDecision | undefined;
  let reconnect = false, outage = false, recover = true;
  const e = new EvidenceService({
    ...b.evidence.host,
    authorize: (_, __, action) => {
      if (action !== "recover") throw Error("ordinary authority");
      return recover;
    },
  });
  const effects = new EffectService(e, {
    ...b.effects.policy,
    approve: () => { throw Error("ordinary approval"); },
    registry: async () => { throw Error("ordinary registry"); },
    disclose: () => { throw Error("disclosure"); },
  });
  const peer: ContractFences = {
    decision: async (caller, key, index) => {
      expect(b.db.inTransaction).toBe(false);
      expect([caller, key, index]).toEqual([scope, op.intent.op, 0]);
      if (outage) throw Error("offline");
      if (reconnect) {
        effects.disconnect();
        effects.connect(peer);
      }
      return remote;
    },
    prepare: async () => { throw Error("unexpected"); },
    finish: async () => { throw Error("unexpected"); },
  };
  effects.connect(peer);
  const send = (claim = proof) => effects.prepare(scope, op.intent, op.action, claim);
  try {
    await expect(send()).rejects.toThrow("unresolved");
    remote = { state: "unresolved", fence: proof.decision.fence };
    await expect(send()).rejects.toThrow("unresolved");
    remote = proof.decision;
    await expect(effects.prepare({ ...scope, generation: "later" }, op.intent, op.action, proof)).rejects.toThrow("forbidden");
    await expect(effects.prepare(scope, { ...op.intent, index: 1 }, op.action, proof)).rejects.toThrow("conflict");
    await expect(effects.prepare(scope, { ...op.intent, target: "other" }, op.action, proof)).rejects.toThrow("conflict");
    await expect(send({ ...proof, bindingRev: "wrong" })).rejects.toThrow("conflict");
    await expect(send({ ...proof, decision: { ...proof.decision, cause: "" } })).rejects.toThrow("conflict");
    await expect(send({ ...proof, decision: { ...proof.decision, cause: "other" } })).rejects.toThrow("conflict");
    await expect(send(cancellation(op, "wrong"))).rejects.toThrow("conflict");
    outage = true;
    await expect(send()).rejects.toThrow("offline");
    outage = false;
    reconnect = true;
    await expect(send()).rejects.toThrow("unresolved");
    reconnect = false;
    const pending = send();
    recover = false;
    await expect(pending).rejects.toThrow("forbidden");
    recover = true;
    expect(b.db.query("SELECT count(*) AS n FROM effect_refusal").get()).toEqual({ n: 0 });
    expect(await send()).toEqual({ prepared: false, denied: proof.decision.fence, checks: [] });
    expect(await send()).toEqual({ prepared: false, denied: proof.decision.fence, checks: [] });
    const altered = cancellation(op, "later");
    remote = altered.decision;
    await expect(send(altered)).rejects.toThrow("conflict");
    expect((await effects.prepare(scope, op.intent, op.action, { bindingRev: "v1" })).prepared).toBe(false);
    await expect(effects.prepare(scope, op.intent, "other", { bindingRev: "v1" })).rejects.toThrow("conflict");
    expect(b.db.query("SELECT count(*) AS n FROM effect_refusal").get()).toEqual({ n: 1 });
    expect(b.db.query("SELECT count(*) AS n FROM effect_intent").get()).toEqual({ n: 0 });
    expect(effects.outbox(0).events).toEqual([]);
  } finally { await b.close(); }
});

test("a racing positive requires ordinary finish and a settled peer cannot turn into a negative", async () => {
  const b = open(":memory:");
  const op = command("racing", "paired");
  const proof = cancellation(op);
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  b.effects.connect({
    decision: async () => {
      entered.resolve();
      await resume.promise;
      return proof.decision;
    },
    prepare: async () => { throw Error("unexpected"); },
    finish: async () => { throw Error("unexpected"); },
  });
  try {
    const cancel = () => b.effects.prepare(scope, op.intent, op.action, proof);
    const inFlight = cancel();
    await entered.promise;
    const ordinary = await b.effects.prepare(scope, op.intent, op.action, { bindingRev: "v1" });
    expect(ordinary.prepared).toBe(true);
    b.state.allowed = false;
    resume.resolve();
    expect(await inFlight).toEqual(ordinary);
    expect(b.effects.pending(0).keys).toHaveLength(1);
    expect(await b.effects.finish(scope, op.intent.op, 0, proof.decision)).toEqual(proof.decision);
    await expect(cancel()).rejects.toThrow("conflict");
    expect(await b.effects.decision(scope, op.intent.op, 0)).toEqual(proof.decision);
    expect(b.db.query("SELECT count(*) AS n FROM effect_refusal").get()).toEqual({ n: 0 });
    expect(b.effects.pending(0).keys).toHaveLength(0);
    b.state.allowed = true;
    await b.writes.run(db => b.evidence.guardBranch(db));
  } finally {
    resume.resolve();
    await b.close();
  }
});

test("delayed ordinary prepare and its positive or negative reply cannot undo cancellation", async () => {
  for (const pause of ["before", "positive", "negative"]) {
    const owner = open(":memory:");
    const participant = open(":memory:");
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const op = command("delayed-" + pause, "paired");
    let outage = false;
    let proofs = 0;
    const delay = async () => {
      entered.resolve();
      await resume.promise;
    };
    participant.effects.connect(owner.effects);
    owner.effects.connect({
      prepare: async (...args) => {
        if (args[3].decision) {
          proofs++;
          expect(args[3]).toEqual(cancellation(op));
          return participant.effects.prepare(...args);
        }
        expect(args[3]).toEqual({ bindingRev: "v1" });
        if (pause === "before") await delay();
        const result = await participant.effects.prepare(...args);
        if (pause !== "before") await delay();
        return result;
      },
      decision: async (...args) => {
        if (outage) throw Error("offline");
        return participant.effects.decision(...args);
      },
      finish: (...args) => participant.effects.finish(...args),
    });
    try {
      participant.state.admitted = pause !== "negative";
      const pending = owner.effects.reserveIntent(op);
      await entered.promise;
      await owner.effects.abort(op.intent.op, 0, "cancelled");
      outage = true;
      await expect(owner.effects.recover(op.intent.op, 0)).rejects.toThrow("offline");
      await expect(owner.writes.run(db => owner.evidence.guardBranch(db))).rejects.toThrow("unresolved");
      outage = false;
      participant.state.admitted = true;
      expect(await owner.effects.recover(op.intent.op, 0)).toEqual(cancellation(op).decision);
      expect(proofs).toBe(pause === "positive" ? 0 : 1);
      resume.resolve();
      expect((await pending).reserved).toBe(false);
      expect(owner.effects.receipt(op.intent.op, 0)?.receipt.state).toBe("refused");
      expect(participant.effects.outbox(0).events).toHaveLength(pause === "positive" ? 2 : 0);
      for (const side of [owner, participant]) {
        expect(side.effects.pending(0).keys).toHaveLength(0);
        await side.writes.run(db => side.evidence.guardBranch(db));
      }
    } finally {
      resume.resolve();
      await owner.close();
      await participant.close();
    }
  }
});

test("the participant verifies binding before a pin or refusal and never guesses a prior binding", async () => {
  const root = await mkdtemp(join(tmpdir(), "binding-"));
  const file = join(root, "right.db");
  let b = open(file);
  const op = command("bind", "paired");
  const proof = cancellation(op);
  const peer: ContractFences = {
    decision: async () => proof.decision,
    prepare: async () => { throw Error("unexpected"); },
    finish: async () => { throw Error("unexpected"); },
  };
  const ordinary = (bindingRev = "v1") => b.effects.prepare(scope, op.intent, op.action, { bindingRev });
  try {
    b.effects.connect(peer);
    // Exercise the untyped transport boundary even though TypeScript callers
    // have to provide a proof. Explicit undefined is distinct from omission.
    for (const bad of [undefined, null, {}, { bindingRev: " " }, { bindingRev: 4 }, { bindingRev: "v1", decision: undefined },
      { bindingRev: "v1", decision: null }, { bindingRev: "v1", decision: { ...proof.decision, extra: "unknown" } },
      { bindingRev: "v1", extra: "unknown" }]) {
      await expect(Reflect.apply(b.effects.prepare, b.effects, [scope, op.intent, op.action, bad])).rejects.toThrow();
    }
    const unknown = new EffectService(b.evidence, { ...b.effects.policy, approve: () => undefined });
    unknown.connect(peer);
    await expect(unknown.prepare(scope, op.intent, op.action, { bindingRev: "v1" })).rejects.toThrow("unresolved");
    b.state.bindingRev = "different";
    await expect(ordinary()).rejects.toThrow("unresolved");
    b.state.admitted = false;
    await expect(ordinary()).rejects.toThrow("unresolved");
    expect(b.db.query("SELECT count(*) AS n FROM effect_refusal").get()).toEqual({ n: 0 });
    expect(b.db.query("SELECT count(*) AS n FROM effect_pin").get()).toEqual({ n: 0 });
    expect(b.effects.outbox(0).events).toHaveLength(0);
    await b.close();
    b = open(file);
    b.effects.connect(peer);
    await expect(ordinary("different")).rejects.toThrow("unresolved");
    expect(await ordinary()).toMatchObject({ prepared: true, fence: { bindingRev: "v1", id: proof.decision.fence, pinned: [] } });
    expect(b.db.query("SELECT count(*) AS n FROM effect_pin").get()).toEqual({ n: 3 });
    b.state.bindingRev = "different";
    await expect(ordinary()).rejects.toThrow("unresolved");
    await expect(ordinary("different")).rejects.toThrow("conflict");
    expect(b.db.query("SELECT count(*) AS n FROM effect_refusal").get()).toEqual({ n: 0 });
    b.state.allowed = false;
    expect(await b.effects.finish(scope, op.intent.op, 0, proof.decision)).toEqual(proof.decision);
    expect(b.effects.pending(0).keys).toEqual([]);
  } finally {
    await b.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("divergent binding, corrected checkpoint and lost refusal replay across both reopened queues", async () => {
  const root = await mkdtemp(join(tmpdir(), "bind-replay-"));
  const files = [join(root, "owner.db"), join(root, "participant.db")];
  let owner = open(files[0]), other = open(files[1]);
  const op = command("lost-denial", "paired");
  const denied = cancellation(op).decision.fence;
  let lost = false;
  const attach = () => {
    owner.effects.connect({
      prepare: async (...args) => {
        expect(args[3]).toEqual({ bindingRev: "v1" });
        const reply = await other.effects.prepare(...args);
        if (!lost) {
          expect(reply).toMatchObject({ prepared: false, denied, checks: [{ status: "forbidden" }] });
          lost = true;
          throw Error("lost");
        }
        expect(reply).toEqual({ prepared: false, denied, checks: [] });
        return reply;
      },
      decision: (...args) => other.effects.decision(...args),
      finish: (...args) => other.effects.finish(...args),
    });
    other.effects.connect(owner.effects);
  };
  const reopen = async () => {
    await owner.close();
    await other.close();
    owner = open(files[0]);
    other = open(files[1]);
    attach();
  };
  try {
    attach();
    other.state.bindingRev = "different";
    await expect(owner.effects.reserveIntent(op)).rejects.toThrow("unresolved");
    expect(other.db.query("SELECT count(*) AS n FROM effect_refusal").get()).toEqual({ n: 0 });
    expect(await owner.effects.decision(scope, op.intent.op, 0)).toEqual({ state: "unresolved", fence: denied });
    await reopen();
    owner.state.bindingRev = "other";
    await expect(owner.effects.recover(op.intent.op, 0)).rejects.toThrow("unresolved");
    owner.state.bindingRev = "v1";
    other.state.admitted = false;
    await expect(owner.effects.recover(op.intent.op, 0)).rejects.toThrow("lost");
    await reopen();
    await expect(other.effects.prepare(scope, op.intent, op.action, { bindingRev: "other" })).rejects.toThrow("conflict");
    await expect(owner.writes.run(db => owner.evidence.guardBranch(db))).rejects.toThrow("unresolved");
    expect(await owner.effects.recover(op.intent.op, 0)).toEqual({ state: "aborted", cause: "contract", fence: denied });
    await owner.writes.run(db => owner.evidence.guardBranch(db));
    expect(other.effects.outbox(0).events).toEqual([]);
    await reopen();
    expect((await owner.effects.reserveIntent(op)).reserved).toBe(false);
    expect(await other.effects.prepare(scope, op.intent, op.action, { bindingRev: "v1" }))
      .toEqual({ prepared: false, denied, checks: [] });
    await other.writes.run(db => db.run("UPDATE effect_refusal SET identity=? WHERE op=?", ["0".repeat(64), op.intent.op]));
    await expect(other.effects.prepare(scope, op.intent, op.action, { bindingRev: "v1" })).rejects.toThrow("conflict");
    expect(other.effects.pending(0).keys).toEqual([]);
  } finally {
    await owner.close();
    await other.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("malformed prepare evidence and decision replies preserve the original coordinator pin", async () => {
  const b = open(":memory:");
  const op = command("transport", "paired");
  const { fence, checks: [check] } = prepared(scope, op.intent, op.action);
  const yes = { prepared: true, fence, checks: [check] };
  const no = { prepared: false, denied: fence.id, checks: [] };
  const stale = { ...check, status: "stale" };
  let reply: unknown, lookup: unknown;
  // Pass the adversarial values over a JSON seam, including null and false.
  b.effects.connect({
    prepare: async (_, __, ___, proof) => {
      expect(proof).toEqual({ bindingRev: "v1" });
      return JSON.parse(JSON.stringify(reply));
    },
    decision: async () => lookup === undefined ? undefined : JSON.parse(JSON.stringify(lookup)),
    finish: async () => { throw Error("unexpected"); },
  });
  const recover = () => b.effects.recover(op.intent.op, 0);
  try {
    reply = { prepared: false, checks: [] };
    await expect(b.effects.reserveIntent(op)).rejects.toThrow();
    for (reply of [null, { ...no, denied: " " }, { ...no, denied: "wrong" }, { ...no, prepared: 0 },
      { ...no, fence }, { ...yes, denied: fence.id }, { ...yes, prepared: 1 }, { ...yes, checks: [stale] },
      { ...yes, fence: { ...fence, pinned: null } }, { ...yes, fence: { ...fence, index: 5 } },
      { ...no, checks: Array(13).fill(stale) }, { ...no, checks: [stale, { ...check, status: "unresolved" }] },
      ...[null, check, { ...stale, status: "different" }, { ...stale, work: { ...work, attempt: "wrong" } },
        { ...stale, bindingRev: "wrong" }, { ...stale, action: "wrong" }, { ...stale, missing: [{}] },
        { ...stale, fence: "" }, { ...stale, fence: "wrong" }, { ...stale, expected: null },
        { ...stale, checkedAt: "later" }].map(c => ({ ...no, checks: [c] }))]) {
      await expect(recover()).rejects.toThrow();
      expect(await b.effects.decision(scope, op.intent.op, 0)).toEqual({ state: "unresolved", fence: fence.id });
    }
    reply = no;
    for (lookup of [null, false, "", 0, {}, { state: "aborted", fence: fence.id, cause: " " },
      { state: "unresolved", fence: "another" }, { state: "committed", fence: fence.id, receipt: {} },
      { state: "unresolved", fence: fence.id, receipt: {} }]) {
      await expect(recover()).rejects.toThrow();
      expect(b.effects.pending(0).keys).toHaveLength(1);
    }
    await expect(b.writes.run(db => b.evidence.guardBranch(db))).rejects.toThrow("unresolved");
    lookup = undefined;
    reply = { ...no, checks: [check, stale] };
    expect(await recover()).toEqual({ state: "aborted", cause: "contract", fence: fence.id });
    await b.writes.run(db => b.evidence.guardBranch(db));
  } finally { await b.close(); }
});

test("a late negative cannot overtake an in-flight or already recorded affirmative", async () => {
  for (const malformed of [true, false]) {
    const b = open(":memory:");
    const op = command("affirmed", "paired");
    const { fence, checks } = prepared(scope, op.intent, op.action);
    const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    const querying = Promise.withResolvers<void>(), answer = Promise.withResolvers<void>();
    let first = true;
    b.effects.connect({
      prepare: async () => {
        if (first) {
          first = false;
          entered.resolve();
          await resume.promise;
          return { prepared: true, fence, checks };
        }
        return { prepared: false, denied: fence.id, checks: [{ ...checks[0], status: "stale" }] };
      },
      decision: async () => {
        querying.resolve();
        await answer.promise;
        return malformed ? JSON.parse("null") : undefined;
      },
      finish: async () => { throw Error("unexpected"); },
    });
    try {
      const reservation = b.effects.reserveIntent(op);
      await entered.promise;
      const late = b.effects.recover(op.intent.op, 0);
      await querying.promise;
      if (malformed) {
        answer.resolve();
        await expect(late).rejects.toThrow("unresolved");
      }
      resume.resolve();
      expect((await reservation).reserved).toBe(true);
      if (!malformed) {
        answer.resolve();
        await expect(late).rejects.toThrow("conflict");
      }
      expect(await b.effects.decision(scope, op.intent.op, 0)).toEqual({ state: "unresolved", fence: fence.id });
      await expect(b.writes.run(db => b.evidence.guardBranch(db))).rejects.toThrow("unresolved");
    } finally {
      resume.resolve();
      answer.resolve();
      await b.close();
    }
  }
});

test("invalid abort causes roll back before a decision and only exact absence permits exclusion", async () => {
  const root = await mkdtemp(join(tmpdir(), "cause-"));
  const file = join(root, "effects.db");
  let b = open(file);
  const op = command("abort-cause", "paired");
  const proof = cancellation(op);
  let lookup: unknown;
  let excluded = 0;
  const peer: ContractFences = {
    prepare: async (_, __, ___, supplied) => {
      if (!supplied.decision) throw Error("lost");
      excluded++;
      expect(supplied).toEqual(proof);
      return { prepared: false, denied: supplied.decision.fence, checks: [] };
    },
    decision: async () => lookup === undefined ? undefined : JSON.parse(JSON.stringify(lookup)),
    finish: async () => { throw Error("unexpected"); },
  };
  try {
    b.effects.connect(peer);
    await expect(b.effects.reserveIntent(op)).rejects.toThrow("lost");
    for (const cause of ["", " \t ", "x".repeat(16001), "x".repeat(15900), "\ud800"]) {
      await expect(b.effects.abort(op.intent.op, 0, cause)).rejects.toThrow();
      expect((await b.effects.decision(scope, op.intent.op, 0))?.state).toBe("unresolved");
      expect(b.effects.outbox(0).events).toHaveLength(1);
    }
    await b.close();
    b = open(file);
    b.effects.connect(peer);
    b.state.allowed = false;
    await b.effects.abort(op.intent.op, 0, "cancelled");
    for (lookup of [null, false, 0, "", {}]) {
      await expect(b.effects.recover(op.intent.op, 0)).rejects.toThrow("unresolved");
      expect(b.effects.pending(0).keys).toHaveLength(1);
      expect(excluded).toBe(0);
    }
    lookup = undefined;
    expect(await b.effects.recover(op.intent.op, 0)).toEqual(proof.decision);
    expect(excluded).toBe(1);
    expect(b.effects.pending(0).keys).toHaveLength(0);
  } finally {
    await b.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a paired writer cannot make a blank or oversized decline irreversible", async () => {
  const b = open(":memory:");
  const op = command("decline-cause", "paired");
  let decision: FenceDecision | undefined;
  b.effects.connect({
    prepare: async (s, i, a) => ({ prepared: true, ...prepared(s, i, a) }),
    decision: async () => decision,
    finish: async (_, __, ___, value) => decision = value,
  });
  try {
    await b.effects.reserveIntent(op);
    const decline = (cause: string) => b.effects.commitEffect(op, () => ({
      state: "declined", changes: [], prior: [], resultRefs: [], original: null, result: null, cause,
    }));
    for (const cause of ["", " ", "x".repeat(16001)]) {
      await expect(decline(cause)).rejects.toThrow();
      expect(b.effects.outbox(0).events).toHaveLength(1);
      expect(b.effects.receipt(op.intent.op, 0)?.receipt.state).toBe("pending");
      expect(decision).toBeUndefined();
    }
    expect((await decline("cancelled")).receipt.state).toBe("declined");
    expect(decision).toEqual(cancellation(op).decision);
  } finally { await b.close(); }
});

test("contradictory admission or missing stored evidence cannot authenticate a reply", async () => {
  const b = open(":memory:");
  const op = command("invalid-binding", "paired");
  const proof = { bindingRev: "v1" };
  const { fence, checks } = prepared(scope, op.intent, op.action);
  const other = new EffectService(b.evidence, {
    ...b.effects.policy,
    approve: () => ({ ...proof, checks: [{ ...checks[0], bindingRev: "wrong" }], pinned: [], resources: [] }),
  });
  const peer: ContractFences = {
    decision: async () => undefined,
    prepare: async () => { throw Error("unexpected"); },
    finish: async () => { throw Error("unexpected"); },
  };
  try {
    other.connect(peer);
    b.effects.connect(peer);
    await expect(other.reserveIntent(op)).rejects.toThrow("conflict");
    await expect(other.prepare(scope, op.intent, op.action, proof)).rejects.toThrow("conflict");
    expect(b.db.query("SELECT count(*) AS n FROM effect_intent").get()).toEqual({ n: 0 });
    const prepare = () => b.effects.prepare(scope, op.intent, op.action, proof);
    expect(await prepare()).toMatchObject({ prepared: true, fence: { id: fence.id } });
    await b.writes.run(db => db.run("UPDATE effect_fence SET decision='null'"));
    await expect(prepare()).rejects.toThrow("unresolved");
    await expect(b.effects.decision(scope, op.intent.op, 0)).rejects.toThrow("unresolved");
    await b.writes.run(db => db.run("DELETE FROM effect_fence"));
    b.state.admitted = false;
    await expect(prepare()).rejects.toThrow();
    expect(b.db.query("SELECT count(*) AS n FROM effect_refusal").get()).toEqual({ n: 0 });
    await expect(b.writes.run(db => b.evidence.guardBranch(db))).rejects.toThrow("unresolved");
  } finally { await b.close(); }
});

test("unproved view or wire mappings cannot acquire delivery marks or change immutable material", async () => {
  const b = open(":memory:");
  const source = ref("cut");
  const offered: Delivery = { ...revision(source).material, id: "excerpt", recipient: "watcher", request: "read",
    conversation: "room", form: "unknown", status: "offered", offeredSeq: "1" };
  const admitted: Delivery = { ...offered, status: "admitted", form: "range", placedSeq: "3", entry: "2" };
  const span = { from: 40, to: 43, part: "body", digest: "subset" };
  const view: Delivery = { ...admitted, size: 3, span, status: "request-visible", visibleSeq: "5" };
  const wire: Delivery = { ...view, status: "transport", sentSeq: "7", span: { ...span, from: 1, to: 4 } };
  const save = (item: Delivery) => b.writes.run(db => b.evidence.delivery(db, item));
  try {
    await b.writes.run(db => {
      b.evidence.append(db, revision(source), null);
      b.evidence.append(db, revision(ref("different")), null);
    });
    const malformed = structuredClone(offered);
    Reflect.set(malformed, "offeredSeq", "01");
    for (const item of [view, admitted, wire, { ...offered, size: 1 }, malformed,
      { ...offered, visibleSeq: "9" }, { ...offered, span }] satisfies Delivery[]) await expect(save(item)).rejects.toThrow();
    await save(offered);
    for (const change of [{ request: "other" }, { recipient: "other" }, { conversation: "elsewhere" },
      { source: ref("different") }, { requiredBy: ref("cut") }, { recoveryRef: ref("cut") }, { mode: "required" },
      { size: 9 }, { unit: "tokens" }, { offeredSeq: "2" }, { placedSeq: "1" }, { offeredSeq: "0" },
      { placedSeq: undefined }, { sentSeq: "7" }] satisfies Partial<Delivery>[]) {
      await expect(save({ ...admitted, ...change })).rejects.toThrow();
    }
    await save(admitted);
    for (const change of [{ placedSeq: "4" }, { visibleSeq: "2" }, { span: { ...span, digest: source.digest } },
      { entry: undefined }, { entry: "3" }, { size: 12 }, { span: undefined }, { span: { ...span, from: -1, to: 2 } },
      { form: "whole" }, { span: { ...span, to: 42 } }] satisfies Partial<Delivery>[]) {
      await expect(save({ ...view, ...change })).rejects.toThrow();
    }
    await save(view);
    await save(offered);
    await save(view);
    await expect(save({ ...admitted, entry: "other" })).rejects.toThrow();
    await expect(save({ ...wire, sentSeq: undefined })).rejects.toThrow();
    await expect(save({ ...wire, span: { ...span, digest: "different" } })).rejects.toThrow();
    await expect(save({ ...wire, span: { ...span, part: "other" } })).rejects.toThrow();
    await expect(save({ ...view, status: "response", responseSeq: "8" })).rejects.toThrow();
    const opaque: Delivery = { ...offered, status: "transport", placedSeq: "3", visibleSeq: "5" };
    await expect(save({ ...opaque, sentSeq: "7" })).rejects.toThrow();
    await expect(save({ ...opaque, visibleSeq: undefined })).rejects.toThrow();
    await save(opaque);
    await expect(save({ ...wire, status: "response", responseSeq: "9" })).rejects.toThrow();
    const answer: Delivery = { ...opaque, status: "response", responseSeq: "9" };
    await save(answer);
    await expect(save({ ...answer, status: "acknowledged", acknowledgedSeq: "11" })).rejects.toThrow();
    const next = { ...offered, id: "unbound", request: "retry", offeredSeq: "11" } satisfies Delivery;
    await save(next);
    const unknown: Delivery = { ...next, status: "unknown" };
    await save(unknown);
    await expect(save({ ...unknown, form: "whole", status: "admitted", placedSeq: "15" })).rejects.toThrow();
    await expect(save({ ...unknown, status: "transport", form: "whole", sentSeq: "15",
      span: { ...span, from: 0, to: 12, digest: source.digest } })).rejects.toThrow();
    await save({ ...unknown, status: "transport" });
    await save({ ...unknown, status: "response", responseSeq: "17" });
    const rows = b.db.query<{ body: string }, []>("SELECT body FROM delivery ORDER BY seq").all().map(r => JSON.parse(r.body));
    expect(rows.slice(0, 5)).toEqual([offered, admitted, view, opaque, answer]);
    expect(rows).toHaveLength(9);
    expect(rows.every(r => !r.sentSeq && !r.acknowledgedSeq)).toBe(true);
  } finally { await b.close(); }
});
