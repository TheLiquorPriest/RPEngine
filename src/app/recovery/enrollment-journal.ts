// One generation per explicit enrollment. Never create or repair a store on
// open. The independent intent list survives a lost table or database rollback.
import { Database } from "bun:sqlite";
import { appendFileSync, closeSync, fsyncSync, lstatSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RecoveryOutcome } from "../../shared/recovery";
import { isId, isKey } from "../../shared/recovery-wire";
import { operationRoot } from "./operation";
import { newId } from "./runtime";
import { requireFact } from "./unit";
import type { Sample } from "./health";

export interface JournalRef { generation: string; database: string; intents: string }
export interface Receipt {
  id: string;
  invocation: string;
  boot: string | null;
  build: string;
  target: string;
  statement: string | null;
  unit: string | null;
  result: RecoveryOutcome;
  returned: string | null;
  returnedPid: number | null;
  at: number;
}

function files(data: string, generation: string) {
  requireFact(isId(generation));
  const stem = join(operationRoot(data), "operations-" + generation);
  return { database: stem + ".db", intents: stem + ".ids" };
}

function identity(path: string) {
  const st = lstatSync(path, { bigint: true });
  requireFact(st.isFile() && st.nlink === 1n && Number(st.uid) === process.getuid?.() && !(Number(st.mode) & 0o077));
  return st.dev + "/" + st.ino;
}

function append(path: string, value: string) {
  const fd = openSync(path, "r+");
  try {
    // The operation lock serializes all writers.
    const previous = readFileSync(fd, "utf8");
    appendFileSync(fd, value + "\n");
    fsyncSync(fd);
    requireFact(readFileSync(path, "utf8") === previous + value + "\n");
  } finally { closeSync(fd); }
}

/** Called once, under the enrollment lock, before publishing consent. */
export function initializeJournal(data: string, key: string): JournalRef {
  requireFact(isKey(key));
  const generation = newId();
  const paths = files(data, generation);
  for (const path of Object.values(paths)) closeSync(openSync(path, "wx", 0o600));
  const db = new Database(paths.database, { create: false, readwrite: true });
  try {
    db.run("PRAGMA synchronous = FULL");
    db.run("CREATE TABLE enrollment (generation TEXT PRIMARY KEY, owner TEXT NOT NULL, total INTEGER NOT NULL)");
    db.run("INSERT INTO enrollment VALUES (?, ?, 0)", [generation, key]);
    db.run("CREATE TABLE receipts (id TEXT PRIMARY KEY, result TEXT NOT NULL, invocation TEXT NOT NULL, boot TEXT, build TEXT NOT NULL, at INTEGER NOT NULL, returned TEXT, target TEXT NOT NULL, statement TEXT, unit TEXT, returnedPid INTEGER)");
    append(paths.intents, generation);
    return { generation, database: identity(paths.database), intents: identity(paths.intents) };
  } finally { db.close(); }
}

export class Journal {
  private db: Database;
  private paths: ReturnType<typeof files>;

  constructor(data: string, private key: string, private ref: JournalRef, private capacity: number) {
    this.paths = files(data, ref.generation);
    this.checkFiles();
    this.db = new Database(this.paths.database, { create: false, readwrite: true });
    try {
      this.db.run("PRAGMA synchronous = FULL");
      this.db.run("PRAGMA trusted_schema = OFF");
      this.check();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close() { this.db.close(); }

  private checkFiles() {
    requireFact(identity(this.paths.database) === this.ref.database && identity(this.paths.intents) === this.ref.intents);
  }

  check() {
    this.checkFiles();
    const row = this.db.query<{ generation: string; owner: string; total: number }, []>("SELECT * FROM enrollment").all();
    requireFact(row.length === 1 && row[0]?.generation === this.ref.generation && row[0].owner === this.key);
    const ids = this.db.query<{id: string}, []>("SELECT id FROM receipts ORDER BY rowid").all();
    requireFact(row[0].total === ids.length && ids.every(r => isId(r.id)));
    const list = readFileSync(this.paths.intents, "utf8");
    const expected = [this.ref.generation, ...ids.map(r => r.id)].join("\n") + "\n";
    requireFact(list === expected);
  }

  read(id: string) {
    this.check();
    return this.db.query<Receipt, [string]>("SELECT * FROM receipts WHERE id=?").get(id);
  }

  blocked(cooldown: number, limit: number, window: number) {
    this.check();
    const now = Date.now();
    const counts = this.db.query<{ total: number; recent: number; last: number; open: number }, [number]>(
      "SELECT count(*) total, sum(at>=?) recent, max(at) last, sum(result NOT IN ('recovered','fallback','failed','refused')) open FROM receipts"
    ).get(now - window)!;
    return counts.total >= this.capacity || counts.open > 0 || counts.recent >= limit || (counts.total > 0 && now - counts.last < cooldown);
  }

  record(id: string, sample: Sample) {
    this.check();
    this.db.transaction(() => {
      this.db.run("INSERT INTO receipts VALUES (?, 'pending', ?,?,?,?,NULL,?,?,?,NULL)", [
        id, sample.invocation, sample.pulse?.boot ?? null, sample.build, Date.now(), sample.target, sample.statement ?? null, sample.unit ?? null,
      ]);
      this.db.run("UPDATE enrollment SET total=total+1");
    }).immediate();
    append(this.paths.intents, id);
    this.check();
  }

  completed(id: string, invocation: string, pid?: number) {
    this.check();
    requireFact(isId(invocation) && (pid === undefined || Number.isSafeInteger(pid) && pid > 1));
    this.db.run("UPDATE receipts SET returned=?, returnedPid=? WHERE id=? AND result='pending' AND returned IS NULL", [invocation, pid ?? null, id]);
  }

  done(id: string, result: RecoveryOutcome) {
    this.check();
    this.db.run("UPDATE receipts SET result=?, at=? WHERE id=? AND result='pending'", [result, Date.now(), id]);
  }
}
