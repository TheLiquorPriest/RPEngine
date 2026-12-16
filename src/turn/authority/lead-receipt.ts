// A reservation precedes emission. Only local acceptance records reply bytes. Reopening may
// authenticate the result, never claim the same destination again.
import { createHash } from "node:crypto";
import type { Database } from "bun:sqlite";
import type { ProducerLeadSession, TurnRequest } from "rp-harness/contract";
import type { App } from "../../app";
import { digest, encode, requireEvidence } from "../evidence/scope";
import type { LeadApproval, LeadOwner } from "./lead-issuer";
import type { Catalog } from "./types";

type Scope = TurnRequest["scope"];
type Seal = (value: unknown) => string;

type Bound = { run: string; agent: string; session: ProducerLeadSession };
type Entry = { approval: string; writer: string; grant: string; policy: string; input: string; submission: string;
  bound: Bound; placement?: { receipt: string; state: "uncertain" | "placed" | "enqueued" | "buffered";
    sha256?: string; decision?: { id: string; digest: string } } };

const key = (s: Scope) => "turn.lead." + digest([s.user, s.turn]);

function receipt(app: App, scope: Scope, limit: number) {
  return app.db.query<{ value: string }, [string, string, number]>(
    "SELECT value FROM kv WHERE user=? AND key=? AND octet_length(value)<=?").get(scope.user, key(scope), limit)?.value;
}

export function registered(app: App, approval: LeadApproval, trace: string | null, reply = "") {
  const { scope: { user, chat, session, turn }, run, adapterGeneration, destination } = approval;
  return !!app.db.query(`SELECT 1 FROM turn_run r
    JOIN turn_ledger l USING(user,turn,chat,session)
    JOIN session s ON s.user=r.user AND s.id=r.session AND s.chat=r.chat
    WHERE r.user=? AND r.id=? AND r.chat=? AND r.session=? AND r.turn=? AND r.generation=?
      AND r.kind='new' AND r.status='running' AND r.ended IS NULL AND r.trace_run IS ? AND s.closed_by IS NULL AND r.reply=?
      AND r.target IS ? AND r.swipe IS ? AND r.lv_connection IS ? AND r.base=?`)
    .get(user, run, chat, session, turn, adapterGeneration, trace, reply,
      destination.target, destination.swipe, destination.connection, destination.base);
}

function pins(at: Catalog, run: string) {
  const { scope: { host, user, chat, principal, path, session, generation, turn }, store } = at;
  requireEvidence(chat && turn, "unavailable");
  const space = digest([host, user, chat, path.space]);
  const destination = digest([digest([space, principal]), path.branch, path.reality ?? null, path.epoch]);
  return {
    peer: [user, store, generation],
    rows: [["placement", ""], ["session", session], ["turn", turn], ["run", run]]
      .map(([kind, item]) => [user, destination, chat, kind, item]),
  };
}

export function reservation(app: App, approval: LeadApproval, at: Catalog, seal: Seal, limit: number) {
  const { scope, run } = approval;
  const { user } = scope;
  const id = key(scope);
  // Losing a receipt cannot turn an earlier application run back into
  // an unused turn. Check again in the transaction that claims it.
  function fresh() {
    const runs = app.db.query<{ id: string }, [string, string]>(
      "SELECT id FROM turn_run INDEXED BY turn_run_turn WHERE user=? AND turn=? LIMIT 2").all(user, scope.turn);
    return runs.length === 1 && runs[0].id === run && !app.db.query(
      "SELECT 1 FROM kv WHERE user=? AND key=?").get(user, id);
  }
  requireEvidence(fresh(), "conflict");
  let expected: string | undefined;
  let entry: Entry | undefined;
  let reply = "";

  function save(db: Database, next: Entry) {
    const value = encode({ body: next, seal: seal(next) });
    requireEvidence(db.inTransaction && Buffer.byteLength(value) <= limit, "unavailable");
    const result = expected === undefined
      ? db.run("INSERT OR IGNORE INTO kv(user,key,value) VALUES(?,?,?)", [user, id, value])
      : db.run("UPDATE kv SET value=? WHERE user=? AND key=? AND value=?", [value, user, id, expected]);
    requireEvidence(result.changes === 1, "conflict");
    expected = value;
    entry = next;
  }
  return {
    current(trace: string | null) {
      return registered(app, approval, trace, reply) && receipt(app, scope, limit) === expected;
    },
    claim(db: Database, bound: Bound, writer: string, submission: string, policy: string) {
      requireEvidence(!entry && fresh() && db.run("UPDATE turn_run SET trace_run=? WHERE user=? AND id=? AND trace_run IS NULL",
        [bound.run, user, run]).changes === 1, "conflict");
      const { rows, peer } = pins(at, bound.run);
      const insert = db.query("INSERT OR IGNORE INTO evidence_retention VALUES(?,?,?,?,?)");
      for (const row of rows) insert.run(...row);
      db.run("INSERT OR IGNORE INTO evidence_peer VALUES(?,?,?)", peer);
      save(db, { approval: digest(approval), writer, grant: digest(at.scope), input: approval.inputDigest, submission, policy, bound });
    },
    get placement() { return entry?.placement; },
    reserve(db: Database, receipt: string, sha256: string, decision?: { id: string; digest: string }) {
      requireEvidence(entry && !entry.placement, "conflict");
      save(db, { ...entry, placement: { receipt, sha256, decision, state: "uncertain" } });
    },
    confirm(db: Database, receipt: string, text: string, state: "enqueued" | "buffered") {
      requireEvidence(entry?.placement?.state === "uncertain" && entry.placement.receipt === receipt
        && createHash("sha256").update(text).digest("hex") === entry.placement.sha256 && db.run(
        "UPDATE turn_run SET reply=? WHERE user=? AND id=? AND trace_run=? AND reply=''",
        [text, user, run, entry.bound.run]).changes === 1, "stale");
      save(db, { ...entry, placement: { ...entry.placement, state } });
      reply = text;
    },
  };
}

export function placementStatus(app: App, approval: LeadApproval, at: Catalog, seal: Seal, limit: number, owner: LeadOwner) {
  const { scope: where, run, adapterGeneration, store, output, destination } = approval;
  const value = receipt(app, where, limit);
  if (!value || at.store !== store) return;
  const { body, seal: proof }: { body: Entry; seal: string } = JSON.parse(value);
  if (proof !== seal(body) || body.approval !== digest(approval)
    || body.grant !== digest(at.scope) || body.input !== approval.inputDigest) return;
  const { rows, peer } = pins(at, body.bound.run);
  const present = app.db.query("SELECT 1 FROM evidence_retention WHERE user=? AND destination=? AND origin=? AND kind=? AND item=?");
  if (!app.db.query("SELECT 1 FROM evidence_peer WHERE user=? AND store=? AND generation=?").get(...peer)
    || !rows.every(row => present.get(...row))) return;
  const row = app.db.query<{ reply: string }, (string | number | null)[]>(
    `SELECT r.reply FROM turn_run r JOIN turn_ledger l USING(user,turn,chat,session)
      JOIN session s ON s.user=r.user AND s.id=r.session AND s.chat=r.chat
      WHERE r.user=? AND r.id=? AND r.turn=? AND r.chat=? AND r.session=? AND r.generation=? AND r.trace_run=?
      AND octet_length(r.reply)<=? AND r.target IS ? AND r.swipe IS ? AND r.lv_connection IS ? AND r.base=?`)
    .get(where.user, run, where.turn, where.chat, where.session, adapterGeneration, body.bound.run, limit,
      destination.target, destination.swipe, destination.connection, destination.base);
  if (!row) return;
  if (!body.placement) return "unresolved";
  const { sha256, decision, state } = body.placement;
  if ("sha256" in output) {
    if (decision || sha256 !== undefined && output.sha256 !== sha256) return;
  } else {
    const current = decision && owner.decision?.(app.db, decision.id);
    if (!sha256 || !current || !decision || current.signal.aborted || current.digest !== decision.digest) return;
  }
  if (state === "uncertain" && !row.reply && sha256) return state;
  const expected = "sha256" in output ? output.sha256 : sha256;
  if (createHash("sha256").update(row.reply).digest("hex") !== expected) return;
  // Legacy void callbacks never proved that the sink accepted the bytes.
  return state === "placed" ? "uncertain" : state;
}
