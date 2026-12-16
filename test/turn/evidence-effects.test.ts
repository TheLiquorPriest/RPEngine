// §5.revisions, §5.recovery and §5.contracts. Invented records on the actual migration
// runner, application's WriteQueue and the store fixture used by store/undo.
import { Database } from "bun:sqlite";
import { expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { link, lstat, mkdir, mkdtemp, rename, readFile, readdir, rm, stat, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHarness, type Harness } from "rp-harness";
import { createFolderHost, type FolderController, type FolderEnrollment, type FolderHost } from "rp-harness/hosts/folder";
import { rigModels, scriptedModel } from "rp-harness/testing/rig";
import type {
  AcceptedPart, Basis, Check, ContractFences, Delivery, EffectIntent, Fence, FenceDecision, JsonValue, Receipt, Ref, ReleaseCut, TrustedScope, WorkEvent,
} from "rp-harness/contract";
import { compose } from "../../src/app/compose";
import { lineLog, openApp } from "../../src/app";
import { makeBed, writeConfig } from "../app/helpers";
import type { Admission } from "../../src/turn/authority";
import { originalRecovery } from "../../src/turn/authority/recovery";
import { digest, same } from "../../src/turn/evidence/scope";
import type { RetentionOwner } from "../../src/turn/retention-issuer";
import { physicalOwner, type FileEnrollment, type OriginalApproval } from "../../src/turn/retention-physical";
import { takeFolderLock } from "../../src/app/data-folder";
import { createdRetention, createRetainedThread, type CreatedControl } from "../../src/turn/retention-creator";
import { RETENTION_MIGRATIONS } from "../../src/turn/retention-tables";
import { piRetention, type RetentionAuthority, type RetentionConnect, type RetentionControl } from "../../src/turn/retention-install";
import { Auth } from "../../src/app/auth";
import { makeBackup, type StoreCopier } from "../../src/app/backup";
import { backupOps } from "../../src/app/backups-route";
import { Builds } from "../../src/app/update";
import { admitBackup, backupOwner, mountRetention, retainedDurable, type RetentionIssuer, type RetentionRoot } from "../../src/turn/retention";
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
import { openSet, shippedTexts } from "../guidance/set";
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
  if (harness === Infinity) migrations.add("retention", RETENTION_MIGRATIONS);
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
    db.run("SAVEPOINT incomplete");
    db.run("DROP TABLE effect_refusal");
    expect(() => migrate(db, registry(35), options)).toThrow("unavailable");
    db.run("ROLLBACK TO incomplete");
    db.run("RELEASE incomplete");
    const joined = { ...options, version: "joined" };
    const current = migrate(db, registry(), joined);
    expect(current.applied.map(s => [s.area, s.version])).toEqual([["harness", 36], ["harness", 37], ["harness", 38], ["harness", 39], ["harness", 40], ["harness", 41], ["harness", 42], ["retention", 1]]);
    expect(await readdir(options.backups)).toHaveLength(2);
    db.close();
    db = openDatabase(file, 2000);
    expect(migrate(db, registry(), joined)).toEqual({ applied: [], backup: null });
    expect(db.query("SELECT value FROM kv WHERE user=? AND key='original'").get(USER)).toEqual({ value: '{ "amount":25 }' });
    for (const object of ["INDEX work_high", "TRIGGER reclaim_work", "TABLE work_link", "INDEX dependency_required",
      "TRIGGER retain_dependency_choice", "TABLE dependency_choice", "TABLE retention_alias", "TABLE retention_original",
      "TABLE retention_store", "TABLE retention_owner", "INDEX job_by_state", "INDEX job_by_chat", "INDEX approval_by_job", "INDEX call_dedup",
      "INDEX turn_ledger_speech_source", "TABLE trace_projection", "INDEX talk_authorization_op",
      "TRIGGER immutable_talk_authorization", "TABLE talk_authorization"]) {
      db.run("SAVEPOINT damaged");
      db.run("DROP " + object);
      expect(() => retainedBackup(db, USER)).toThrow("unavailable");
      expect(() => migrate(db, registry(), joined)).toThrow("unavailable");
      db.run("ROLLBACK TO damaged");
      db.run("RELEASE damaged");
    }
    db.run("INSERT INTO work_claim VALUES(?,'owner','op','identity','claim')", [USER]);
    expect(retainedSources(db, USER, "unknown")).toBe(true);
    expect(retainedSources(db, "other", "unknown")).toBe(false);
  } finally { db.close(); await rm(root, { recursive: true, force: true }); }
});

test("either area can finish the joined upgrade without losing the other area's retained history", () => {
  const options = { user: USER, version: "joined", backups: null, now: () => 1 };
  for (const [version, retained, pending] of [
    [39, true, [["harness", 40], ["harness", 41], ["harness", 42]]],
    [40, true, [["harness", 41], ["harness", 42]]],
    [40, false, [["harness", 41], ["harness", 42], ["retention", 1]]],
    [41, true, [["harness", 42]]],
    [41, false, [["harness", 42], ["retention", 1]]],
    [42, false, [["retention", 1]]],
  ] satisfies [number, boolean, ["harness" | "retention", number][]][]) {
    const db = openDatabase(":memory:", 2000);
    try {
      const prior = registry(version);
      if (retained) prior.add("retention", RETENTION_MIGRATIONS);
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
        "DELETE FROM migration WHERE area='retention' AND version=1",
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
        expect(migrate(db, registry(), options).applied.map(s => [s.area, s.version])).toEqual([["harness", 38], ["harness", 39], ["harness", 40], ["harness", 41], ["harness", 42], ["retention", 1]]);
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
        expect(migrate(db, registry(), options).applied.map(s => [s.area, s.version])).toEqual([["harness", 41], ["harness", 42], ["retention", 1]]);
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
  [36, "work_by_attempt", "work_link"], [37, "dependency_required", "dependency_choice"],
  [38, "job_by_state", "trace_projection"], [39, "trace_projection", "turn_ledger_speech_source"],
  [40, "talk_authorization_op", "talk_authorization"], [41, "job_by_chat", "retention_store"],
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
      admit: async () => ({ user: USER, complete: true, rows: 12, bytes: 16000, valid: () => true, confirm: async () => true, release() {},
        peers: [{ file: await identity(store), path: "rph.sqlite", store: "seat", generation: "boot" }] }),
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
        into.run("INSERT INTO talk_change(user,talk,change,tool,call,at) VALUES(?,'free',1,'post','two',1)", [user]);
        into.run("INSERT INTO job(user,id,started,chat) VALUES(?,'free',1,'c')", [user]);
        into.run("INSERT INTO turn_prompt(user,turn,chat,layout,lore,cut,received) VALUES(?,'free','c','{}','[]','{}',1)", [user]);
        for (const [run, partition] of [["r", "first"], ["free", "first"], ["free", "next"]]) {
          into.run(`INSERT INTO agent_sent(user,run,agent,started,ord,chat,turn,definition,name,tokens,chosen,trace_scope)
            VALUES(?,?,'pilot',1,1,'c',?,'pilot','p',1,'[]',?)`, [user, run, run === "r" ? "t" : run, partition]);
          into.run(`INSERT INTO call
            (user,run,agent,n,started,ended,chat,definition,model,connection,input,cache_read,cache_write,output,stop,trace_scope)
            VALUES(?,?,'pilot',1,1,2,'c','pilot','local','desk',1,0,0,1,'stop',?)`, [user, run, partition]);
        }
        prompts.prune(into, user, "c", 0, new Set());
      });
      expect(await calls.prune(user, 2, user === USER ? "first" : "next")).toBe(2);
      if (user === USER) {
        for (const table of ["call", "agent_sent"]) {
          expect(db.query(`SELECT run, trace_scope FROM ${table} WHERE user=? ORDER BY trace_scope`).all(user))
            .toEqual([{ run: "r", trace_scope: "first" }, { run: "free", trace_scope: "next" }]);
        }
      }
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
  const first = { path: "one/rph.sqlite", store: "first", generation: "boot", file: { dev: 0n, ino: 0n } };
  const second = { path: "two/rph.sqlite", store: "second", generation: "boot", file: { dev: 0n, ino: 0n } };
  const live: Database[] = [];
  try {
    await writeConfig(paths, { lumiverse: { user: USER } });
    for (const p of [first, second]) {
      await mkdir(join(paths.files, p.path, ".."), { recursive: true });
      const db = new Database(join(paths.files, p.path));
      p.file = await identity(join(paths.files, p.path));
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
          peers, valid: () => held && mode !== "revoked", confirm: async () => held, release: () => { held = false; } };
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

test("startup and backup share held chat, alias and unopened chatless ownership even while barred", async () => {
  const root = await mkdtemp(join(tmpdir(), "held-"));
  const paths = dataPaths(root);
  const b = open(paths.database);
  const { db, writes } = b;
  const builds = new Builds({ file: null, version: "fixture", now: Date.now, log: { debug() {}, info() {}, warn() {}, error() {} } });
  const auth = new Auth({ db, writes, owner: USER, now: Date.now, pageTokenMs: 1, sessionMs: 1, webKeyMs: null });
  const config = { ...CONFIG_DEFAULTS, lumiverse: { ...CONFIG_DEFAULTS.lumiverse, user: USER } };
  const app = { builds, db, writes, auth, paths, config, now: Date.now };
  const signal = new AbortController().signal;
  const account = { user: USER, host: "rpe", principal: scope.principal, generation: "boot", grant: ref("account") };
  const one = { user: USER, chat: "c", session: "original" };
  const two = { user: USER, chat: undefined, session: "errand" };
  const alias = { ...one, session: "fork" };
  let revision = "first", mode = "", closed = 0, samples = 0, writer = "one";
  const enrolled: RetentionRoot[] = [];
  const walked: string[] = [];
  const issuer: RetentionIssuer = {
    current: () => ({ scope: account, revision, state: "ready" }),
    async *roots() { yield* enrolled; },
    async *pending(root) {
      walked.push(root.store);
      yield { keys: [], done: false };
      if (mode !== "partial") yield { keys: root.owner.chat ? [] : [{ store: "unopened", op: "original", index: 0 }], done: true };
    },
    close: async () => { closed++; },
  };
  let held: Awaited<ReturnType<typeof mountRetention>> | undefined;
  try {
    await writeConfig(paths, { lumiverse: { user: USER } });
    await writes.run(into => {
      into.run("INSERT INTO tree_chat(user,chat,character,folder) VALUES(?,'c','river','pier')", [USER]);
      into.run("INSERT INTO job(user,id,started,chat) VALUES(?,'first-job',1,NULL)", [USER]);
    });
    const chat = "chats/river/pier/rph.sqlite", other = "jobs/sessions/errand/rph.sqlite";
    for (const [path, owner, store] of [[chat, one, "seat"], [other, two, "unopened"]] as const) {
      const file = join(paths.files, path);
      await mkdir(join(file, ".."), { recursive: true });
      const sibling = new Database(file);
      try { sibling.run("CREATE TABLE marker(value INTEGER)"); }
      finally { sibling.close(); }
      enrolled.push({ owner, store, file: await identity(file), generation: "boot", history: ["prior"],
        catalog: !!owner.chat, aliases: owner.chat ? ["fork"] : [], writer: {
          current: () => ({ ...owner, store, generation: "boot", writer, attempt: "exact" }),
          check: () => "owned", interrupted: () => false,
        } });
    }
    const start = () => mountRetention(app, issuer, signal);
    const walk = async (mount: Awaited<ReturnType<typeof start>>) => {
      const pending = [];
      for await (const page of mount.pending(USER, 2, signal)) pending.push(...page);
      return pending;
    };
    const incomplete = await start();
    mode = "partial";
    await expect(walk(incomplete)).rejects.toThrow("unavailable");
    expect(() => incomplete.open()).toThrow("unavailable");
    await incomplete.close();
    await incomplete.close();
    expect(closed).toBe(1);
    mode = "";
    walked.length = 0;
    const mount = held = await start();
    expect(mount.inventory(USER)).toEqual({ scope: account, state: "unresolved", barred: true });
    expect(await walk(mount)).toEqual([{ store: "unopened", op: "original", index: 0 }]);
    expect(walked).toEqual(["seat", "unopened"]);
    expect(mount.inventory(USER)).toEqual({ scope: account, state: "ready", barred: true });
    mount.open();
    expect(mount.catalog(USER, "c")).toBe("original");
    expect(mount.store(two)).toBe("unopened");
    expect(mount.store(alias)).toBe("seat");
    expect(mount.store({ ...alias, user: "other" })).toBeUndefined();
    const seat = mount.seat(alias);
    expect(seat?.current()?.session).toBe(alias.session);
    expect(seat?.current()?.attempt).toBe("exact");
    writer = "replacement";
    expect(seat?.current()).toBeUndefined();
    writer = "one";
    expect(seat?.current()).toBeUndefined();
    expect(seat?.check({ kind: "generation", task: 1, conversation: 1 })).toBe("unknown");
    expect(mount.seat(alias)?.current()?.session).toBe(alias.session);
    const current = { ...scope, host: account.host, session: "fork" };
    const evidence = new EvidenceService({ ...b.evidence.host, scope: current,
      provenance: mount.provenance((into, op) => {
        if (!into.inTransaction || op !== evidence.scope) return;
        return { complete: true, sources: [{ chat: undefined, kind: "job", item: "first-job" }], peers: [
          { chat: "c", session: mode === "alias" ? "other" : "fork", store: "seat", generation: "boot" },
          { chat: undefined, session: "errand", store: "unopened", generation: mode === "generation" ? "unknown" : "prior" },
        ] };
      }),
    });
    const event: WorkEvent = { id: "arrived", sourceStore: "seat", generation: "boot", seq: "1",
      scope: scope.path, work, kind: "progress", at: 0, audience, rev: "first" };
    for (mode of ["alias", "generation"]) await expect(evidence.publish(current, event)).rejects.toThrow("unavailable");
    mode = "";
    expect((await evidence.publish(current, event)).status).toBe("recorded");
    const effects = new EffectService(evidence, b.effects.policy);
    const op = command("trip");
    await effects.reserveIntent(op);
    await effects.commitEffect(op, result);
    b.state.allowed = false;
    await expect(evidence.publish(current, event)).rejects.toThrow("forbidden");
    expect(() => effects.receipt("trip", 0)).toThrow("forbidden");
    for (const session of ["original", "fork"]) expect(retainedSources(db, USER, "c", "session", session)).toBe(true);
    expect(retainedSources(db, USER, "c", "session", "free")).toBe(false);
    expect(retainedSources(db, USER, undefined, "job", "first-job")).toBe(true);
    expect(retainedSources(db, USER, undefined, "session", "errand")).toBe(true);
    expect(retainedSources(db, USER, "c", "session", "errand")).toBe(false);
    builds.recoveryActivity(() => {
      samples++;
      const view = mount.inventory(USER);
      return view.barred && view.state === "ready" && mode !== "busy" ? "idle" : "unknown";
    });
    const ops = backupOps(paths, Date.now, {
      admit: () => admitBackup(app),
      owns: path => !!backupOwner(app, path),
      copy: async (path, to) => {
        expect(builds.barred).toBe(true);
        expect(backupOwner(app, path)).toEqual(path === chat ? { user: USER, chat: "c" } : { user: USER, session: "errand" });
        const sibling = new Database(join(paths.files, path), { readonly: true });
        try { sibling.run("VACUUM INTO ?", [to]); }
        finally { sibling.close(); }
        if (mode === "withdraw") account.grant = ref("changed");
        if (mode === "topology") revision = "changed";
        if (mode === "busy-later") mode = "busy";
        if (mode === "arrival") builds.admitted();
        return true;
      },
    }, auth);
    expect((await ops.plan()).files).toBe(2);
    expect(samples).toBeGreaterThan(2);
    expect(builds.barred).toBe(false);
    const file = join(paths.files, other), outside = join(root, "other");
    await Bun.write(join(paths.files, "rph.sqlite-wal"), Bun.file(file));
    await expect(ops.make()).rejects.toThrow("unavailable");
    await unlink(join(paths.files, "rph.sqlite-wal"));
    await link(file, outside);
    await expect(ops.plan()).rejects.toThrow("unavailable");
    await unlink(outside);
    await rename(file, outside);
    await symlink(outside, file);
    await expect(ops.make()).rejects.toThrow("unavailable");
    await unlink(file);
    await Bun.write(file, Bun.file(outside));
    await expect(ops.make()).rejects.toThrow("unavailable");
    await unlink(file);
    await rename(outside, file);
    for (mode of ["busy", "arrival", "busy-later", "withdraw", "topology"]) {
      await expect(ops.make()).rejects.toThrow();
      expect(builds.barred).toBe(false);
      expect(backupOwner(app, chat)).toBeUndefined();
      expect(await readdir(paths.backups)).toEqual([]);
      account.grant = ref("account");
      revision = "first";
    }
    mode = "";
    const made = await ops.make();
    expect(made.files).toBe(2);
    expect(builds.barred).toBe(false);
    await mount.close();
    expect(closed).toBe(2);
    expect(seat?.current()).toBeUndefined();
    await expect(ops.plan()).rejects.toThrow("unavailable");
    const omitted = enrolled.pop();
    if (!omitted) throw Error("unavailable");
    await expect(start()).rejects.toThrow("unavailable");
    expect(closed).toBe(3);
    // Some SQLite VFS implementations invalidate the live descriptor on link.
    enrolled.push(omitted);
    await link(paths.database, outside);
    await expect(start()).rejects.toThrow("unavailable");
    await unlink(outside);
    expect(closed).toBe(4);
  } finally { await held?.close(); await b.close(); await rm(root, { recursive: true, force: true }); }
});

test("the composed writer discovers real stores, pages aliases and holds backup through publication", async () => {
  const bed = await makeBed();
  const config = { lumiverse: { url: null, user: USER } };
  const account = { user: USER, host: "rpe", principal: "owner", generation: "boot", grant: ref("owner") };
  const locations = new Map<string, string>();
  const placements = new Map<string, FileEnrollment["placement"]>();
  const aliases = Array.from({ length: 105 }, (_, i) => "alias-" + String(i).padStart(3, "0"));
  const fixtures = open(":memory:");
  const owners = new Map<string, FileEnrollment>();
  const walked: string[] = [];
  const stamps = new Set<string>();
  let revision = "first", mode = "", closed = 0, pages = 0, watching = 0;
  let installed: RetentionControl | undefined;
  async function enroll(file: string, store: string, chat: string | undefined, session: string) {
    const fileId = await identity(file);
    owners.set(store, {
      scope: structuredClone(account), chat, session, store, earlier: store === "earliest", attempt: "exact",
      file: fileId, origin: { kind: "talk", opened: 1 }, placement: chat ? placements.get(chat)! : null, history: ["prior"],
      get members() { return store === "c" ? aliases.length + 1 : store === "alone" ? 2 : 1; },
      async aliases(after, rows) {
        pages++;
        if (store === "alone") return { items: [{ session: "errand", origin: { kind: "job", job: "traveler", started: 1 } }], done: true };
        const wanted = store === "c" ? aliases.filter(id => !after || id > after) : [];
        return { items: wanted.slice(0, rows).map(session => ({ session, origin: session === "scene"
          ? { kind: "session", scene: "start", openedBy: "turn" } : { kind: "talk", opened: 1 } })), done: wanted.length <= rows };
      },
    });
  }
  const connect: RetentionConnect = async (app, signal) => ({
    owner: await physicalOwner(app, auth => auth === app.auth ? account : undefined, {
      current: () => ({ scope: account, stamp: revision, stores: owners.size + Number(mode === "missing") }),
      enrolled: file => [...owners.values()].find(o => file.dev === o.file.dev && file.ino === o.file.ino),
      original: () => undefined,
      async observe(hold) {
        const first = hold.current();
        if (!first?.barred) throw Error("unavailable");
        expect(first.attempt).toBe("exact");
        expect(hold.original("unknown", 0)).toBeUndefined();
        stamps.add(first.writer);
        const observedAt = revision;
        watching++;
        let live = true;
        return {
          writer: {
            current() {
              const row = hold.current();
              if (!live || mode === "lost" || !row || mode === "lost-previous" && observedAt !== revision) return;
              const { session, chat, store, writer, attempt } = row;
              return { user: row.scope.user, generation: row.scope.generation, session, chat, store, writer, attempt };
            },
            check: () => "unknown", interrupted: () => false,
          },
          async pending(generation, after) {
            if (!hold.current()?.barred || !live) throw Error("unavailable");
            walked.push(first.store + "/" + generation);
            if (mode === "refresh" && observedAt === revision) mode = "lost-previous";
            if (mode === "partial") return { done: false, items: [] };
            if (mode === "pending" && !after) return { done: false, items: [{ op: "held", index: 0 }] };
            return { done: true, items: [] };
          },
          close() { expect(live).toBeTrue(); live = false; watching--; },
        };
      },
      async close() { closed++; },
    }, signal),
    authority: {
      limits: () => ({ rows: 50, bytes: 65536, scan: 120, preview: 64, chunk: 100, nodes: 1000, depth: 30,
        documentBytes: 262144, pieces: 8, observers: 3, graph: 12, inputBytes: 4096, minCheckMs: 5, maxCheckMs: 10, retryMs: 20 }),
      registry: () => ({ rev: "list", actions: ["post"], roles: [], predicates: [] }),
      hold: async () => undefined, recover: async () => "unresolved",
      work: current => ({
        authorize: async () => ({ allowed: false, reason: "forbidden" }),
        resolveRecipient: async () => ({ resolved: false, reason: "unknown" }),
        checkBasis: (scope, basis) => current()!.evidence.validate(scope, basis),
        record: (scope, event) => current()!.evidence.publish(scope, event),
      }),
    },
    installed(control) { installed = control; },
  });
  const local = { resumeOnStart: false, fetch: async () => { throw Error("offline"); } } as const;
  const start = async () => {
    const composition = compose({ ...local, retention: connect });
    const base = bed.config(config);
    const app = await openApp({ areas: composition.areas, config: { ...base, workers: { ...base.workers, readSources: 4 } },
      paths: bed.paths, version: "1.0.0", now: () => bed.clock.now, log: lineLog(() => {}, () => bed.clock.now) });
    return { app, turns: composition.turns()! };
  };
  const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  try {
    const seed = compose(local);
    const initial = await bed.open({ areas: seed.areas, config });
    const turns = seed.turns()!;
    try {
      for (const chat of ["c", "d", "e", "f"]) {
        const folders = await turns.chats.place(USER, chat, { character: null, chat: { name: chat } });
        locations.set(chat, join(bed.paths.files, "chats", folders.character, folders.chat));
        await initial.writes.run(db => {
          const row = turns.store.user(USER).createChat({ id: chat });
          placements.set(chat, { character: folders.character, folder: folders.chat, created: row.created, seed: row.seed });
          db.run("INSERT INTO talk VALUES(?,?,?,1)", [USER, "thread-" + chat, chat]);
        });
        await turns.harness.sessions.opensWith({ user: USER, chat, session: "thread-" + chat }, chat);
      }
      await initial.writes.run(db => {
        for (const name of [...aliases, "earliest"]) db.run("INSERT INTO talk VALUES(?,?,'c',1)", [USER, name]);
      });
      const earlier = join(locations.get("c")!, "sessions", "earliest");
      await mkdir(earlier, { recursive: true });
      expect((await turns.harness.sessions.copyStore({ user: USER, chat: "c" }, join(earlier, "rph.sqlite"))).copied).toBe(true);
    } finally { await initial.close(); }
    for (const [chat, folder] of locations) await enroll(join(folder, "rph.sqlite"), chat, chat, "thread-" + chat);
    await enroll(join(locations.get("c")!, "sessions", "earliest", "rph.sqlite"), "earliest", "c", "earliest");
    for (mode of ["missing", "partial", "pending"]) await expect(start()).rejects.toThrow();
    expect(closed).toBe(3);
    expect(watching).toBe(0);
    mode = "";
    pages = walked.length = 0;
    const { app, turns: active } = await start();
    try {
      if (!installed || !active.authority) throw Error("unavailable");
      const control = installed;
      expect(active.authority.current()).toEqual(account);
      expect(await app.builds.recoveryWork()).toBe("idle");
      expect(pages).toBe(4 + Math.ceil(aliases.length / 4));
      expect(watching).toBe(5);
      expect(walked.sort()).toEqual([...owners.keys()].flatMap(store => [store + "/boot", store + "/prior"]).sort());
      const token = await app.auth.mintSession("web shell");
      const auth = app.auth.answer("page", token.token, "tcp")!;
      const read = (session: string, chat: string | null) => active.authority!.read(auth,
        { kind: "talk", operation: "talk-page", id: session, chat, session, depth: "summary" }, new AbortController().signal,
        async s => s.session);
      expect(await read("alias-104", "c")).toBe("alias-104");
      await expect(read("alias-104", "d")).rejects.toThrow();
      const thread = { ...scope, host: "rpe", session: "thread-c" };
      const evidence = new EvidenceService({
        ...fixtures.evidence.host, db: app.db, writes: app.writes, scope: thread,
        provenance: control.provenance(() => ({ complete: true, sources: [], peers: [
          { chat: "c", session: "thread-c", store: "c", generation: "boot" },
          { chat: "d", session: "thread-d", store: "d", generation: "prior" },
          { chat: "c", session: "earliest", store: "earliest", generation: "prior" },
        ] })),
      });
      const effects = new EffectService(evidence, fixtures.effects.policy);
      const cmd = command("current");
      await effects.reserveIntent(cmd);
      await effects.commitEffect(cmd, result);
      const backups = app.hooks.assistant.backups!();
      await control.refresh(async () => {
        expect(app.builds.barred).toBeTrue();
        await expect(read("thread-c", "c")).rejects.toThrow();
        await expect(backups.plan()).rejects.toThrow();
        const folders = await active.chats.place(USER, "g", { character: null, chat: { name: "g" } });
        const added = join(bed.paths.files, "chats", folders.character, folders.chat, "rph.sqlite");
        const path = join(bed.paths.files, "jobs", "sessions", "alone");
        await mkdir(path, { recursive: true });
        const file = join(path, "rph.sqlite");
        expect((await active.harness.sessions.copyStore({ user: USER, chat: "d" }, file)).copied).toBe(true);
        expect((await active.harness.sessions.copyStore({ user: USER, chat: "f" }, added)).copied).toBe(true);
        await app.writes.run(db => {
          const row = active.store.user(USER).createChat({ id: "g" });
          placements.set("g", { character: folders.character, folder: folders.chat, created: row.created, seed: row.seed });
          db.run("INSERT INTO talk VALUES(?,'thread-g','g',1)", [USER]);
          db.run("INSERT INTO talk VALUES(?,'alone',NULL,1)", [USER]);
          db.run("INSERT INTO talk VALUES(?,'newer','c',1)", [USER]);
          db.run("INSERT INTO session(user,id,chat,scene,opened_by) VALUES(?,'scene','c','start','turn')", [USER]);
          db.run("INSERT INTO job(user,id,chat,started,state,value) VALUES(?,'traveler','',1,'done',?)",
            [USER, JSON.stringify({ id: "traveler", started: 1, scope: { user: USER, session: "errand" } })]);
        });
        aliases.push("newer", "scene");
        await enroll(file, "alone", undefined, "alone");
        await enroll(added, "g", "g", "thread-g");
        revision = "second";
      });
      expect(watching).toBe(7);
      expect(await read("thread-g", "g")).toBe("thread-g");
      await app.writes.run(db => db.run(`INSERT INTO job(user,id,chat,started,state,value) VALUES(?,'traveler','',1,'done',?)
        ON CONFLICT(user,id) DO UPDATE SET value=excluded.value`,
        [USER, JSON.stringify({ id: "traveler", started: 1, scope: { user: USER, session: "errand" }, transcript: [] })]));
      await expect(app.writes.run(db => {
        db.run("DELETE FROM talk WHERE user=? AND id='newer'", [USER]);
        throw Error("rollback");
      })).rejects.toThrow("rollback");
      expect(await read("newer", "c")).toBe("newer");
      expect(await read("alone", null)).toBe("alone");
      expect((await backups.plan()).skipped).toEqual([]);
      const copies = spyOn(active.env.durable!, "file");
      const historical = spyOn(active.env.durable!, "earlier");
      const saved = await backups.make();
      expect(copies.mock.calls.map(([owner]) => owner)).toEqual(expect.arrayContaining([
        { user: USER, chat: "c" }, { user: USER, chat: "d" }, { user: USER, session: "alone" },
      ]));
      expect(historical).toHaveBeenCalledWith({ user: USER, chat: "c", session: "earliest", earlier: true });
      copies.mockRestore();
      historical.mockRestore();
      const archive = await new Bun.Archive(await readFile(saved.path)).files();
      expect([...archive.keys()].filter(k => k.endsWith("/rph.sqlite"))).toHaveLength(7);
      const file = join(bed.root, "restored");
      await Bun.write(file, archive.get("rpe.db")!);
      const snapshot = new Database(file, { readonly: true });
      try {
        expect(snapshot.query("SELECT 1 FROM effect_receipt WHERE user=?").get(USER)).not.toBeNull();
        expect(retainedSources(snapshot, USER, "c", "session", "earliest")).toBe(true);
      } finally { snapshot.close(); }
      const hold = { id: "last", until: app.now() + app.config.service.drainWaitMs };
      expect(await app.builds.recoveryWork(hold)).toBe("idle");
      account.grant = ref("moved");
      expect(app.builds.held(hold.id)).toBe(false);
      app.builds.release(hold.id);
      expect(active.authority.current()).toBeUndefined();
      await expect(backups.plan()).rejects.toThrow();
    } finally { await app.close(); }
    expect(closed).toBe(4);
    account.grant = ref("owner");
    const crossing = await start();
    try {
      if (!installed) throw Error("unavailable");
      await expect(installed.refresh(async () => {
        revision = "third";
        crossing.app.builds.admitted();
      })).rejects.toThrow();
      expect(crossing.app.builds.barred).toBeFalse();
      expect(crossing.turns.authority!.current()).toBeUndefined();
      expect(watching).toBe(0);
    } finally { await crossing.app.close(); }
    const reopened = await start();
    try {
      mode = "lost";
      await expect(reopened.app.hooks.assistant.backups!().plan()).rejects.toThrow();
      expect(reopened.app.builds.barred).toBeFalse();
      expect(reopened.turns.authority!.current()).toBeUndefined();
      expect(await reopened.app.builds.recoveryWork()).toBe("unknown");
    } finally { await reopened.app.close(); }
    expect(closed).toBe(6);
    expect(stamps.size).toBe(6);
    expect(watching).toBe(0);
    mode = "";
    // Drop only the original observer once the replacement inventory
    // is already reading its pending pages. Its lease cannot be inherited.
    const losing = await start();
    try {
      if (!installed) throw Error("unavailable");
      await expect(installed.refresh(async () => {
        revision = "fourth";
        mode = "refresh";
      })).rejects.toThrow();
      expect(mode).toBe("lost-previous");
      expect(losing.turns.authority!.current()).toBeUndefined();
      expect(losing.app.builds.barred).toBeFalse();
      expect(watching).toBe(0);
    } finally { await losing.app.close(); }
    mode = "";
    const old = owners.get("d")!;
    owners.set("d", { ...old, history: [] });
    await expect(start()).rejects.toThrow();
    owners.set("d", old);
    const moved = await start();
    try {
      moved.app.config.lumiverse.user = "another";
      expect(moved.turns.authority!.current()).toBeUndefined();
      await expect(admitBackup(moved.app)).rejects.toThrow();
      moved.app.config.lumiverse.user = USER;
      expect(moved.turns.authority!.current()).toBeUndefined();
      await expect(moved.app.hooks.assistant.backups!().plan()).rejects.toThrow();
    } finally { await moved.app.close(); }
    const cold = await start();
    try {
      const { app, turns } = cold;
      const token = await app.auth.mintSession("web shell");
      const auth = app.auth.answer("page", token.token, "tcp")!;
      const disclose = () => turns.authority!.read(auth, { kind: "talk", operation: "talk-page", id: "alone",
        chat: null, session: "alone", depth: "summary" }, new AbortController().signal, async s => s.session);
      expect(await disclose()).toBe("alone");
      const hold = { id: "drift", until: app.now() + app.config.service.drainWaitMs };
      expect(await app.builds.recoveryWork(hold)).toBe("idle");
      await app.writes.run(db => db.run("UPDATE talk SET opened=opened+1 WHERE user=? AND id='thread-g'", [USER]));
      expect(app.builds.held(hold.id)).toBeFalse();
      app.builds.release(hold.id);
      await expect(disclose()).rejects.toThrow();
      expect(await app.builds.recoveryWork()).toBe("unknown");
    } finally { await cold.app.close(); }
    expect(watching).toBe(0);
    await expect(start()).rejects.toThrow();
    lock.release();
    await expect(start()).rejects.toThrow();
    expect(closed).toBe(12);
  } finally { lock.release(); await fixtures.close(); await bed.remove(); }
});

test("issued roots require the installed page and leave interrupted creation unclaimed", async () => {
  const bed = await makeBed();
  const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  const config = { lumiverse: { url: null, user: USER } };
  const local = { resumeOnStart: false, fetch: async () => { throw Error("offline"); } } as const;
  try {
    const seed = compose(local);
    const app = await bed.open({ areas: seed.areas, config });
    try {
      const turns = seed.turns()!;
      const token = await app.auth.mintSession("web shell");
      const auth = app.auth.answer("page", token.token, "tcp")!;
      for (const chat of ["c", "d", "e"]) {
        await turns.chats.place(USER, chat, { character: null, chat: { name: chat } });
        await app.writes.run(() => turns.store.user(USER).createChat({ id: chat }));
      }
      const add = (chat: string | null) => createRetainedThread(app, turns, auth, chat);
      await expect(createRetainedThread(app, turns, { ...auth, user: "other" }, "c")).rejects.toThrow();
      const placing = add("c");
      await expect(add("c")).rejects.toThrow("conflict");
      const a = await placing, b = await add("c");
      expect(a.store).toBe(b.store);
      expect(a.session).not.toBe(b.session);
      const alone = await add(null);
      expect(alone.store).not.toBe(a.store);
      expect(app.db.query("SELECT stores FROM retention_owner").get()).toEqual({ stores: 3 });
      const path = await turns.env.durable!.file({ user: USER, chat: "d" });
      await mkdir(dirname(path), { recursive: true });
      await Bun.write(path, "interrupted");
      await expect(add("d")).rejects.toThrow();
      expect(await Bun.file(path).text()).toBe("interrupted");
      await app.writes.run(db => db.run(`CREATE TEMP TRIGGER interrupt_setup AFTER INSERT ON retention_store
        BEGIN SELECT RAISE(ABORT,'interrupted'); END`));
      await expect(add("e")).rejects.toThrow("interrupted");
      await app.writes.run(db => db.run("DROP TRIGGER interrupt_setup"));
      const orphan = await turns.env.durable!.file({ user: USER, chat: "e" });
      expect((await stat(orphan)).size).toBeGreaterThan(0);
      await expect(add("e")).rejects.toThrow("conflict");
      expect(app.db.query("SELECT 1 FROM talk WHERE chat='e'").get()).toBeNull();
      await app.auth.endSession(auth.credential!.hash);
      await expect(add("c")).rejects.toThrow("forbidden");
      expect(app.db.query("SELECT stores FROM retention_owner").get()).toEqual({ stores: 3 });
    } finally { await app.close(); }
  } finally { lock.release(); await bed.remove(); }
});

test.each(["held", "issued"])("installed Pi inspection requires the original approved writer across restart (%s)", async mode => {
  const issued = mode === "issued";
  const bed = await makeBed();
  const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  const config = { lumiverse: { url: null, user: USER } };
  const local = { resumeOnStart: false, fetch: async () => { throw Error("offline"); } } as const;
  const chat = "c";
  let session = "desk", store = "dock";
  const root = { user: USER, chat, session };
  const alone = { user: USER, chat: undefined, session: "alone" };
  const first = { host: "rpe", user: USER, principal: "pilot", generation: "prior", grant: ref("writer") };
  const path = { space: "harbor", branch: "south", epoch: "one", attempt: "first" };
  const signed = { ...first, chat, session: "helm", path, grant: ref("approved") };
  const agent = { id: signed.principal, definition: "assistant" };
  const origin = { assignment: "trip", attempt: path.attempt, session: signed.session, run: "sail" };
  const producer = { store, checkpoint: digest(["absent", path, origin]), submission: "ticket", attempt: path.attempt, run: origin.run };
  const limits = { rows: 50, bytes: 65536, scan: 120, preview: 64, chunk: 100, nodes: 1000, depth: 30,
    documentBytes: 262144, pieces: 8, observers: 3, graph: 12, inputBytes: 4096, minCheckMs: 5, maxCheckMs: 10, retryMs: 20 };
  const registry = { rev: "list", actions: ["post"], roles: [], predicates: [] };
  const signal = new AbortController().signal;
  const files: FileEnrollment[] = [];
  let account = first, closed = 0, settle = false;
  let active: Admission | undefined, approval: OriginalApproval | undefined;
  let bound: RetentionOwner | undefined;
  const reads: string[] = [], attempts: string[] = [];
  const scoped = (id: string) => ({ ...ref(id), space: path.space });
  let control: CreatedControl | undefined;
  const authority = (owner: RetentionOwner): RetentionAuthority => {
    bound = owner;
    return {
      limits: () => limits, registry: () => registry,
      work: current => ({
        authorize: async () => ({ allowed: false, reason: "forbidden" }),
        resolveRecipient: async () => ({ resolved: false, reason: "unknown" }),
        checkBasis: (scope, basis) => current()!.evidence.validate(scope, basis),
        record: (scope, event) => current()!.evidence.publish(scope, event),
      }),
      async recover() { return "unresolved"; },
      async hold(locator) {
        if (locator.kind === "recover") {
          attempts.push(JSON.stringify([locator.key.store, locator.key.op, locator.key.index]));
          if (!settle || !same(locator.key, { store, op: "cross", index: 0 })) return;
        } else if (locator.kind !== "producer" || !same(locator.producer, producer)) return;
        if (!active || locator.user !== USER) return;
        const current = active;
        return {
          current: () => current === active ? current : undefined,
          provenance(db, who, record) {
            if (!db.inTransaction || !same(who, signed) || !current.binding ||
              record.table !== "effect_intent" && record.table !== "effect_receipt" ||
              !same(record.value, current.binding.request)) return;
            return { complete: true, sources: [{ chat, kind: "scope" }],
              peers: [{ chat, session, store, generation: signed.generation }] };
          },
          visible: (_, who, to, r) => same(who, signed) && to === signed.principal && r.space === path.space,
          external: () => "current", attest: () => false, observed: () => false,
          intake() { throw Error("unexpected"); },
          destination(db) {
            if ((db.inTransaction || settle) && db.query("SELECT 1 FROM kv WHERE user=? AND key='dock' AND value='1'").get(USER))
              return scoped("port");
          },
          release() {},
        };
      },
    };
  };
  const connect = issued ? createdRetention((app, owner, _thread, lookup) => {
    const input = authority(owner);
    if (!settle) return input;
    // On cold recovery only the signed writer has the original approval.
    const recovery = originalRecovery(app, lookup, input);
    return { ...input, ...recovery, async hold(locator, signal) {
      if (locator.kind === "recover") attempts.push(JSON.stringify([locator.key.store, locator.key.op, locator.key.index]));
      return recovery.hold(locator, signal);
    } };
  }, value => { control = value; }) : piRetention(async app => ({
    account: auth => auth === app.auth ? account : undefined,
    inventory: {
      current: () => ({ scope: account, stamp: account.generation, stores: files.length }),
      enrolled: file => files.find(item => item.file.dev === file.dev && item.file.ino === file.ino),
      original(id, op, index) {
        reads.push(JSON.stringify([id, op, index]));
        if (id === store && op === "cross" && index === 0) return approval;
      },
      async close() { closed++; },
    },
    authority,
  }));
  async function start() {
    const composition = compose({ ...local, retention: connect });
    const base = bed.config(config);
    const app = await openApp({ areas: composition.areas, config: { ...base, workers: { ...base.workers, readSources: 4 } },
      paths: bed.paths, version: "1.0.0", now: () => bed.clock.now, log: lineLog(() => {}) });
    return { app, turns: composition.turns()! };
  }
  try {
    const seed = compose(local);
    const initial = await bed.open({ areas: seed.areas, config });
    try {
      const turns = seed.turns()!;
      expect(retainedDurable(initial.db)).toBeUndefined();
      const folders = await turns.chats.place(USER, chat, { character: null, chat: { name: chat } });
      if (issued) {
        await initial.writes.run(() => turns.store.user(USER).createChat({ id: chat }));
        const token = await initial.auth.mintSession("web shell");
        const auth = initial.auth.answer("page", token.token, "tcp")!;
        const fresh = await createRetainedThread(initial, turns, auth, chat);
        session = root.session = signed.session = origin.session = fresh.session;
        store = producer.store = fresh.store;
        alone.session = (await createRetainedThread(initial, turns, auth, null)).session;
        for (let i = 0; i < 4; i++) await createRetainedThread(initial, turns, auth, chat);
      } else {
        const { created, seed: source } = await initial.writes.run(db => {
          for (const name of [session, signed.session]) db.run("INSERT INTO talk VALUES(?,?,?,1)", [USER, name, chat]);
          db.run("INSERT INTO talk VALUES(?,?,NULL,1)", [USER, alone.session]);
          return turns.store.user(USER).createChat({ id: chat });
        });
        await turns.harness.sessions.opensWith(root, chat);
        const disk = turns.env.durable!;
        const single = await disk.file({ user: USER, session: alone.session });
        await mkdir(dirname(single), { recursive: true });
        expect((await turns.harness.sessions.copyStore({ user: USER, chat }, single)).copied).toBeTrue();
        const common = { scope: first, members: 1, origin: { kind: "talk", opened: 1 }, history: [], earlier: false,
          aliases: async () => ({ items: [], done: true }) } satisfies Partial<FileEnrollment>;
        files.push({ ...common, chat, session, store, attempt: path.attempt, members: 2,
          aliases: async () => ({ items: [{ session: signed.session, origin: common.origin }], done: true }),
          placement: { character: folders.character, folder: folders.chat, created, seed: source },
          file: await identity(await disk.file(root)) },
        { ...common, chat: undefined, session: alone.session, store: "solo", placement: null, file: await identity(single) });
      }
    } finally { await initial.close(); }
    const { app, turns } = await start();
    const owner = bound!;
    try {
      const { harness, env } = turns;
      expect(owner.durable).toBe(env.durable);
      if (issued) {
        Object.assign(first, turns.authority!.current()!);
        const token = await app.auth.mintSession("web shell");
        const auth = app.auth.answer("page", token.token, "tcp")!;
        const read = (id: string, chat: string | null) => turns.authority!.read(auth,
          { kind: "talk", operation: "talk-page", id, chat, session: id, depth: "summary" }, signal, async s => s);
        expect((await read(alone.session, null)).session).toBe(alone.session);
        const catalog = (chat: string | null) => turns.authority!.read(auth,
          { kind: "talks", operation: "talk-heads", id: chat ?? USER, chat, depth: "summary" }, signal, async s => s);
        const chatCatalog = await catalog(chat), aloneCatalog = await catalog(null);
        expect(chatCatalog.session).not.toBe(session);
        expect(aloneCatalog.session).not.toBe(alone.session);
        expect(chatCatalog.session).not.toBe(aloneCatalog.session);
        expect(aloneCatalog.chat).toBeUndefined();
        await expect(control!.thread(auth, "elsewhere")).rejects.toThrow();
        await expect(createRetainedThread(app, turns, auth, chat)).rejects.toThrow();
        await expect(control!.thread(auth, null)).rejects.toThrow("unavailable");
        const backup = await admitBackup(app);
        try { await expect(control!.thread(auth, chat)).rejects.toThrow(); }
        finally { backup.release(); }
        const adding = control!.thread(auth, chat);
        await expect(control!.thread(auth, chat)).rejects.toThrow("conflict");
        const extra = await adding;
        expect(extra.store).toBe(store);
        expect((await read(extra.session, chat)).session).toBe(extra.session);
        Object.assign(signed, await read(session, chat));
        Object.assign(path, signed.path);
        origin.attempt = producer.attempt = path.attempt;
        agent.id = signed.principal;
        producer.checkpoint = digest(["absent", path, origin]);
        await app.auth.endSession(auth.credential!.hash);
        await expect(control!.thread(auth, chat)).rejects.toThrow("forbidden");
      }
      expect(turns.authority!.current()).toEqual(first);
      const seat = env.authority!.seat!;
      expect(seat({ ...root, session: signed.session })).toBeDefined();
      expect(seat(alone)?.check({ kind: "generation", task: 1, conversation: 1 })).toBe("unknown");
      expect(seat({ ...alone, session: "../desk" })).toBeUndefined();
      expect(seat({ ...root, session: alone.session })).toBeUndefined();
      const declared = (await harness.definitions.workflows(root)).find(row => row.name === "request" && !row.header.contracts)!;
      const file = await env.files.readBytes(root, declared.path, { offset: 0, length: limits.documentBytes });
      if (file.status !== "bytes" || file.data.length !== file.size) throw Error("unresolved");
      const workflow = { space: path.space, kind: "workflow", id: declared.name, rev: file.hash,
        digest: digest({ path: declared.path, level: declared.level, hash: file.hash }) };
      const empty = scoped("empty"), policy = scoped("policy");
      const basis = { scope: path, contracts: [workflow], sources: [empty], reads: [] };
      const common = { scope: signed, root: session, store, agent, actor: signed.principal, recipient: signed.principal,
        origin, run: origin.run, basis, producer, checkpoint: producer.checkpoint, limits, registry };
      const action = (id: "resolve" | "rebind", ...args: unknown[]): Admission => ({
        ...common, use: { kind: "artifact", action: id, target: {
          space: path.space, kind: "artifact-call", id, rev: signed.generation, digest: digest([id, ...args]),
        } },
      });
      const { contracts } = harness;
      active = action("resolve", workflow);
      const resolved = await turns.authority!.produce(producer, signal, s => contracts!.resolve(s, workflow));
      if (resolved.status !== "resolved") throw Error(resolved.status);
      const selection = { work: origin, workflow, contractDigest: resolved.digest, basis,
        state: "empty", proof: empty, comparison: empty } as const;
      active = action("rebind", "bind", null, selection);
      const book = await turns.authority!.produce(producer, signal, s => contracts!.rebind(s, "bind", null, selection));
      if (!book.ok) throw Error(book.status);
      const { bindingRev } = book;
      const intent = { op: "cross", index: 0, actor: signed.principal, origin, basis, kind: "post", argsDigest: digest(["dock"]), target: "port" };
      const request = { intent, action: "post", mode: "paired" } as const;
      active = { ...common, use: { kind: "effect", intent, action: "post", bindingRev, local: false },
        binding: { request, policy, empty, approval: { bindingRev, pinned: [policy, empty], checks: [], resources: ["harbor"] } } };
      await turns.authority!.produce(producer, signal, async (_, { effects }) => {
        const command = { ...request, args: ["dock"] };
        expect((await effects.reserveIntent(command)).reserved).toBeTrue();
        await effects.commitEffect(command, db => {
          db.run("INSERT INTO kv VALUES(?,?,?)", [USER, "dock", "1"]);
          return { state: "committed", changes: [scoped("port")], prior: [], resultRefs: [], original: null, result: true };
        });
      });
      expect(app.db.query("SELECT 1 FROM effect_fence WHERE settled=0").get()).toBeTruthy();
      active = { ...active, use: { kind: "recover", op: intent.op, index: intent.index } };
      approval = { scope: signed, root: session, store, account, work: origin, grant: signed.grant, intent, agent };
    } finally { await app.close(); }
    expect(owner.current()).toBeUndefined();
    if (!issued) expect(closed).toBe(1);
    // Engine discovers its own pin first. The independent Pi page supplies
    // the same key again, then scans strictly beyond it for completion.
    const key = JSON.stringify([store, "cross", 0]);
    await expect(start()).rejects.toThrow("unresolved");
    expect(attempts.splice(0)).toEqual([key, key]);
    if (issued) {
      const alter = (part: "receipt" | "decision", value: string) => {
        const db = openDatabase(bed.paths.database, 2000);
        try {
          if (part === "decision") {
            const old = db.query<{ decision: string }, []>("SELECT decision FROM effect_fence").get()!;
            db.run("UPDATE effect_fence SET decision=?", [value]);
            return old.decision;
          }
          const old = db.query<{ body: string }, []>("SELECT body FROM effect_receipt ORDER BY seq DESC LIMIT 1").get()!;
          db.run("UPDATE effect_receipt SET body=? WHERE seq=(SELECT seq FROM retention_original)", [value]);
          return old.body;
        } finally { db.close(); }
      };
      active = undefined;
      approval = undefined;
      settle = true;
      for (const part of ["receipt", "decision"] as const) {
        const saved = alter(part, "{}");
        const changed = JSON.parse(saved);
        changed.receipt.seq = "808";
        alter(part, JSON.stringify(changed));
        await expect(start()).rejects.toThrow();
        expect(attempts).toEqual([]);
        alter(part, saved);
      }
      const resumed = await start();
      try {
        const { app, turns } = resumed;
        expect(app.db.query("SELECT 1 FROM effect_fence WHERE settled=0").get()).toBeNull();
        expect(attempts).toEqual([key]);
        expect(app.db.query("SELECT value FROM kv WHERE user=? AND key='dock'").get(USER)).toEqual({ value: "1" });
        const saved = await app.hooks.assistant.backups!().make();
        const archive = await new Bun.Archive(await readFile(saved.path)).files();
        expect([...archive.keys()].filter(k => k.endsWith("/rph.sqlite"))).toHaveLength(3);
        const path = join(bed.root, "restored");
        await Bun.write(path, archive.get("rpe.db")!);
        const db = new Database(path, { readonly: true });
        try {
          expect(db.query("SELECT count(*) AS n FROM retention_alias").get()).toEqual({ n: 6 });
          expect(db.query("SELECT seq FROM retention_original").get()).toEqual(db.query("SELECT max(seq) AS seq FROM effect_receipt").get());
        } finally { db.close(); }
        expect(turns.env.authority!.seat!(root)).toBeDefined();
        await app.writes.run(db => db.run("UPDATE retention_owner SET seal='withdrawn'"));
        expect(turns.env.authority!.seat!(root)).toBeUndefined();
        await expect(admitBackup(app)).rejects.toThrow();
      } finally { await resumed.app.close(); }
      await expect(start()).rejects.toThrow();
      return;
    }
    expect(reads.splice(0)).toEqual([key, key]);
    account = { ...first, generation: "now", principal: "reader", grant: ref("current") };
    for (const entry of files) { entry.scope = account; entry.history = [first.generation]; }
    const approved = { ...approval, account };
    for (approval of [undefined, { ...approved, store: "solo" }, { ...approved, account: first },
      { ...approved, intent: { ...approved.intent, index: 1 } },
      { ...approved, scope: { ...signed, generation: "unknown" } },
      { ...approved, agent: undefined }, { ...approved, agent: { id: "reader", definition: "assistant" } },
      { ...approved, grant: account.grant }, { ...approved, work: { ...origin, assignment: "elsewhere" } },
      { ...approved, grant: account.grant, scope: { ...signed, grant: account.grant } },
      { ...approved, scope: { ...signed, session: alone.session }, work: { ...origin, session: alone.session },
        intent: { ...approved.intent, origin: { ...origin, session: alone.session } } }]) {
      await expect(start()).rejects.toThrow();
      expect(attempts.splice(0)).toEqual([key]);
      expect(reads.splice(0)).toEqual([key]);
    }
    approval = approved;
    await expect(start()).rejects.toThrow("unresolved");
    expect(attempts.splice(0)).toEqual([key, key]);
    expect(reads.splice(0)).toEqual([key, key, key]);
    settle = true;
    const resumed = await start();
    try {
      expect(resumed.turns.authority!.current()).toEqual(account);
      expect(resumed.app.db.query("SELECT 1 FROM effect_fence WHERE settled=0").get()).toBeNull();
      expect(resumed.app.db.query("SELECT value FROM kv WHERE user=? AND key='dock'").get(USER)).toEqual({ value: "1" });
      expect(attempts).toEqual([key]);
      expect(reads).toEqual([]);
      const current = account;
      account = { ...current, grant: ref("withdrawn") };
      expect(resumed.turns.authority!.current()).toBeUndefined();
      account = current;
      expect(resumed.turns.env.authority!.seat!(alone)).toBeUndefined();
    } finally { await resumed.app.close(); }
    expect(bound!.current()).toBeUndefined();
    expect(closed).toBe(15);
  } finally { lock.release(); await bed.remove(); }
});

// Match the opposite participant at the public boundary. Its private artifact
// proof is deliberately different from the grant and source pins held here.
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

test("public Harness coverage for an unmapped Talk reference remains unknown in the journal", async () => {
  const files = await openSet(shippedTexts());
  let controller!: FolderController;
  let host: FolderHost | undefined;
  let h: Harness | undefined;
  const b = open(":memory:");
  try {
    await files.harness.close();
    files.put("global", "17.md", "17");
    const { user, chat, session } = files.scope;
    const run = "step", space = "bay", recipient = "assistant-1", generation = "g1", agent = "assistant", message = "13";
    const origin = { assignment: "trial", attempt: "first", run, session, talk: session };
    host = await createFolderHost({ dir: files.host.dir, user, durable: true, authority: {
      key: crypto.getRandomValues(new Uint8Array(32)), connect(c) { controller = c; },
      registry: () => ({ rev: "1", actions: [], roles: [], predicates: [] }),
      limits: () => ({ rows: 32, bytes: 65536, scan: 64, preview: 128, chunk: 256, nodes: 1000, depth: 30,
        documentBytes: 65536, pieces: 8, observers: 4, graph: 20, inputBytes: 2048, minCheckMs: 100, maxCheckMs: 500, retryMs: 500 }),
      hold: async () => ({ current: () => true, release() {} }),
      inventory: async () => ({ current: () => true, release() {} }),
    } });
    const model = scriptedModel([{ pieces: [{ text: "42" }] }]);
    const harness = h = createHarness(host, { models: {
      agentModel: async () => model.agentModel("off"), models: () => rigModels([model]), ended() {},
    } });
    const setup = { user, chat, session, root: session, space, principal: "owner", generation, revision: "v1",
      expires: host.clock.now() + 100000, checkpoint: "step", origin, workflows: [], files: ["@global/17.md"], run,
      agent: { id: recipient, definition: agent }, rights: [{ right: "start", state: "yes" }] };
    const admission: FolderEnrollment = { ...setup, grant: "one", access: { kind: "evidence", action: "record",
      target: { space, id: session, kind: "talk", rev: run, digest: digest([session, run, agent, message, null]) } } };
    const writer = { ...admission, producer: { session, role: "lead", parts: [], withdrawn: [], reads: [] } };
    const sender = await controller.enroll(writer);
    await sender.run(() => harness.talk!(files.scope, agent, message, {
      progress() {}, content() {}, finish() {}, error() { throw Error("unexpected"); },
    }));
    expect(model.requests).toHaveLength(1);
    const read = await controller.enroll({ ...setup, grant: "two", access: { kind: "evidence", action: "coverage",
      target: { space, kind: "coverage", id: recipient, rev: generation, digest: digest(["coverage", recipient, [origin, recipient, null]]) } } });
    const history = await read.run(caller => harness.evidence!.coverage(caller, { work: origin, recipient }));
    expect(history.items.map(item => item.status)).toEqual(["offered", "unknown"]);
    const [source] = sender.basis.sources;
    expect(history.items.every(row => Bun.deepEquals(row.source, source) && row.form === "unknown")).toBe(true);
    await sender.run(async caller => {
      const evidence = new EvidenceService({ ...b.evidence.host, scope: caller, recipient, store: sender.store,
        authorize: (_, active) => Bun.deepEquals(active, sender.scope),
        visible: (_, __, to, ref) => to === recipient && Bun.deepEquals(ref, source),
        observed: (_, row) => history.items.some(item => Bun.deepEquals(row, item)),
      });
      await b.writes.run(db => {
        evidence.append(db, { ...revision(source), audience: [recipient], producer: origin,
          material: { source, size: 2, unit: "bytes", mode: "reference" }, basis: { ...basis(), scope: caller.path } }, null);
        for (const row of history.items) evidence.delivery(db, row);
      });
      const saved = b.db.query<{ body: string }, []>("SELECT body FROM delivery ORDER BY seq").all();
      expect(saved.map(row => JSON.parse(row.body))).toEqual(history.items);
    });
  } finally {
    await h?.close();
    await host?.close();
    await files.close();
    await b.close();
  }
});
