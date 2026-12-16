// A reservation precedes emission. Only local acceptance records reply bytes. Reopening may
// authenticate the result, never claim the same destination again.
import { createHash } from "node:crypto";
import type { Database } from "bun:sqlite";
import type { AgentRef, ProducerLeadSession, TrustedRunScope, TurnRequest } from "rp-harness/contract";
import type { App } from "../../app";
import type { CallAuth } from "../../app/routes";
import { digest, encode, requireEvidence, same } from "../evidence/scope";
import { playedService, publish, records, retained, type Played } from "../evidence/played";
import type { RunRecord } from "../runs";
import type { PreviewReader } from "./enrollment";
import type { issueLeads, LeadApproval, LeadOwner } from "./lead-issuer";
import type { Catalog, AuthoritySource } from "./types";
import type { Store } from "../../store";
import { settleSelection } from "../panes/selection";

type Scope = TurnRequest["scope"];
type Seal = (value: unknown) => string;

type Bound = { run: string; agent: string; session: ProducerLeadSession };
type Entry = { approval: string; writer: string; grant: string; policy: string; input: string; submission: string;
  bound: Bound; played?: Played; placement?: { receipt: string; size?: number; state: "uncertain" | "placed" | "enqueued" | "buffered";
    sha256?: string; decision?: { id: string; digest: string } } };

const key = (s: Scope) => "turn.lead." + digest([s.user, s.turn]);

// The same installed issuer that authenticated the assignment must still
// recognize it. A TurnRequest, a thread name or a tool choice is no grant.
export interface PlayedOwner {
  status: ReturnType<typeof issueLeads>["status"];
  page?(auth: CallAuth): boolean;
  assistant?(db: Database, approval: string): AgentRef | undefined;
  eligible?(at: Catalog): PreviewReader | undefined;
}
const owners = new WeakMap<App, PlayedOwner & { limits(): { rows: number; bytes: number } }>();

export function bindPlayed(app: App, owner: PlayedOwner, limits: () => { rows: number; bytes: number; scan: number }) {
  requireEvidence(!owners.has(app) && !(owner.assistant && owner.eligible), "conflict");
  owners.set(app, { status: owner.status, page: owner.page, assistant: owner.assistant, eligible: owner.eligible, limits() {
    const { rows, scan, bytes } = limits();
    return { rows: Math.min(rows, scan), bytes };
  } });
}

export const hasPlayed = (app: App) => owners.has(app);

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
  const owner = owners.get(app);
  const eligible = owner?.eligible?.(at);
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
    const played = next.played;
    if (owner && played && next.placement?.state !== "uncertain") {
      const limits = owner.limits();
      const current = () => db === app.db && receipt(app, scope, limit) === value
        && registered(app, approval, next.bound.run, reply) && !app.builds.writerBarred
        && (!owner.assistant || same(played.assistant, owner.assistant(db, next.approval)));
      publish(app, played, records(played, next), limits, current);
    }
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
      const hash = digest(approval);
      // Freeze the conditional reader with this exact approval. A later
      // policy change can deny a read, never cancel the owner's placement.
      const assistant = eligible?.agent ?? owner?.assistant?.(db, hash);
      requireEvidence(!assistant || assistant.id && assistant.definition && assistant.id !== at.scope.principal, "forbidden");
      const played = owner && { scope: at.scope, store: at.store, run, assignment: approval.assignment, assistant,
        reader: eligible?.version };
      save(db, { approval: hash, writer, grant: digest(at.scope), input: approval.inputDigest, submission, policy, bound, played });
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
      reply = text;
      save(db, { ...entry, placement: { ...entry.placement, state, size: Buffer.byteLength(text) } });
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

// A generation-end read ties the independently observed message before
// Runs.put settles the run. An accepted stream without that tie has no save.
function observed(app: App, user: string, chat: string, turn: string) {
  const owner = owners.get(app);
  if (!owner || app.builds.writerBarred || user !== app.auth.owner) return;
  const limits = owner.limits();
  const runs = app.db.query<{ id: string }, [string, string]>(
    "SELECT id FROM turn_run INDEXED BY turn_run_turn WHERE user=? AND turn=? LIMIT 2").all(user, turn);
  if (runs.length !== 1) return;
  const row = app.db.query<{
    id: string; trace: string; session: string; generation: string; message: string; date: number | null;
    saved: string; hash: string;
  }, (number | string)[]>(`SELECT r.id,r.trace_run AS trace,r.session,r.generation,t.message,t.swipe_date AS date,
      coalesce(r.saved,r.base||r.reply) AS saved,t.hash FROM turn t JOIN turn_run r
      ON r.user=t.user AND r.turn=t.id AND r.chat=t.chat AND r.generation=t.generation
      WHERE t.user=? AND t.id=? AND t.chat=? AND r.id=? AND t.status='done' AND t.edited IS NULL
        AND t.message IS NOT NULL AND r.kind='new' AND r.settled IS NOT NULL
        AND r.finished IS NOT NULL AND (r.target IS NULL OR r.target=t.message)
        AND octet_length(t.message)+octet_length(r.base)+octet_length(r.reply)+coalesce(octet_length(r.saved),0)<=?`)
    .get(user, turn, chat, runs[0].id, limits.bytes);
  if (!row) return;
  const { session, trace, generation, message, date, saved, hash, id } = row;
  const where = { user, chat, turn, session };
  const value = receipt(app, where, limits.bytes);
  if (!value) return;
  const state = owner.status(where);
  if (state !== "enqueued" && state !== "buffered") return;
  const { body }: { body: Entry } = JSON.parse(value);
  const at = body.played;
  if (!at || at.run !== id || body.bound.run !== trace || body.placement?.state !== state
    || body.grant !== digest(at.scope) || receipt(app, where, limits.bytes) !== value) return;
  const sha = createHash("sha256").update(saved).digest("hex");
  if (hash !== sha.slice(0, 32)) return;
  const rows = records(at, body, { message, generation, hash: sha, date, size: Buffer.byteLength(saved) });
  if (rows.length !== 3) return;
  return { at, rows, limits, where, value, message, date, hash, state, id, approval: body.approval };
}

export function observeSave(app: App, store: Store, source: AuthoritySource) {
  const owner = owners.get(app);
  if (!owner) return;
  return (db: Database, run: RunRecord) => {
    if (db !== app.db || !db.inTransaction) return;
    const item = observed(app, run.user, run.chat, run.turn);
    if (!item || item.id !== run.id) return;
    const { at, rows, limits, where, value, state } = item;
    const current = () => receipt(app, where, limits.bytes) === value && !app.builds.writerBarred;
    publish(app, at, rows, limits, current);
    requireEvidence(owner.status(where) === state && current(), "stale");
    try { settleSelection(app, store, source, at.scope); } catch { /* An unreadable window must not obstruct the save. */ }
  };
}

// Inspect only the current head and its shown message. A hidden, edited,
// rebased or displaced tie cannot be substituted by an older matching text.
export function playedView(app: App, scope: TrustedRunScope, store: string, reader: { auth: CallAuth } | { agent: AgentRef }) {
  const owner = owners.get(app);
  const { user, chat, principal, path } = scope;
  if (!owner || !chat) return;
  if ("auth" in reader && owner.page && !owner.page(reader.auth)) return;
  const agent = "agent" in reader ? reader.agent : undefined;
  if ("agent" in reader && (!agent || !owner.assistant && !owner.eligible)) return;
  const limits = owner.limits();
  const active = app.db.query<{ turn: string; node: string; shown: string | null; heard: string; heard_count: number }, (string | number)[]>(
    `SELECT n.turn,n.key AS node,c.heard,c.heard_count,
      CASE WHEN json_array_length(c.path)<=? THEN json_extract(c.path,'$[#-1]') END AS shown
      FROM chat c JOIN path_node n ON n.user=c.user AND n.key=c.head
      WHERE c.user=? AND c.id=? AND c.deleted IS NULL AND octet_length(c.path)+octet_length(c.heard)<=?`)
    .get(limits.rows, user, chat, limits.bytes);
  if (!active?.shown) return;
  const item = observed(app, user, chat, active.turn);
  // markHidden and heardEdit precede the next path comparison. A pending
  // change on this message wins even while the old path still names it.
  if (!item || Object.hasOwn(JSON.parse(active.heard), item.message)
    || !same(JSON.parse(active.shown), { turn: active.turn, node: active.node, own: true,
    message: item.message, user: false, hidden: false, date: item.date, hash: item.hash })) return;
  const { at, rows, value, where, approval } = item;
  const original = at.scope;
  if (store !== at.store || scope.host !== original.host || scope.generation !== original.generation
    || principal !== original.principal || original.chat !== chat || original.user !== user || original.turn !== where.turn
    || original.session !== where.session || path.space !== original.path.space || path.branch !== original.path.branch
    || path.reality !== original.path.reality || path.epoch !== original.path.epoch
    || agent && (!same(agent, at.assistant) || (owner.eligible ? !at.reader
      : !same(agent, owner.assistant?.(app.db, approval))))) return;
  const recipient = agent?.id ?? principal;
  const current = () => !app.builds.writerBarred && receipt(app, where, limits.bytes) === value;
  const check = playedService(app, at, rows, limits, original, recipient, current);
  if (!retained(check, rows)) return;
  const version = digest([value, active.node, active.shown, active.heard_count, rows, recipient]);
  return { message: item.message, rows, version, limits, reader: at.reader,
    projection(id: string, rev: string) {
      const source = rows.find(r => r.material.source.id === id && r.material.source.rev === rev)?.material.source;
      if (source) return { source, version, ...limits, played: original.path, reader: at.reader };
    },
    read(live: () => boolean) {
      return playedService(app, at, rows, limits, scope, recipient, () => current() && live());
    },
  };
}
