// The page owns the send. Its one optional read is independent of the
// later tool call. Only the enrolled Harness task may consume it.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { Database } from "bun:sqlite";
import type { Ref } from "rp-harness/contract";
import type { App } from "../../app";
import { removing, unplaced } from "../../app/retained";
import type { RevisionRecord } from "../evidence";
import { nonblank } from "../evidence/journal";
import { digest, encode, requireEvidence, same, slot } from "../evidence/scope";
import type { RetentionAuthority } from "../retention-install";
import { registration, retentionAuthority, type EnrollmentOwner, type OriginalTalk,
  type ReadTemplate, type RetainedTalk } from "./enrollment";
import { sameScope } from "./owner";
import { deskDestination, type DeskIssuer, type DeskMemo, deskPlan, restoreDesk, selection } from "./desk";
import type { ProducerCall, RunnerRequest, TalkOrigin, TalkRead, TalkReceipt, Unit } from "./types";

type Inputs = Omit<EnrollmentOwner, "retain" | "submit" | "receipt"> & { desk?: DeskIssuer };
type Send = { claimed: boolean; page: TalkOrigin; request: RunnerRequest; read?: TalkRead };
type Saved = { original: OriginalTalk; registryDigest: string; checkpoint: string; authorization: string };
type State = "issued" | "bound" | "dispatched" | "closed" | "withdrawn";
type Row = { original: string; state: State; op: string | null; invocation: string | null; binding: string | null; seal: string };

function pathOf({ scope: { host, user, chat, principal, path } }: TalkOrigin) {
  const space = digest([host, user, chat ?? null, path.space]);
  return digest([digest([space, principal]), path.branch, path.reality ?? null, path.epoch]);
}

// Resolve the exact source and current audience. The operation additionally
// walks reverse dependencies through EvidenceService before any disclosure.
function readable(db: Database, page: TalkOrigin, ref: Ref, recipient: string, bytes: number) {
  const { user, principal, path } = page.scope;
  if (ref.space !== path.space) return false;
  const row = db.query<{ body: string | null }, [number, string, string, string, string, string]>(
    `SELECT CASE WHEN octet_length(r.body)<=? THEN r.body END AS body FROM evidence_revision r
      JOIN evidence_head h USING(user,path,slot,rev)
      WHERE r.user=? AND r.path=? AND r.slot=? AND r.rev=? AND NOT EXISTS
        (SELECT 1 FROM evidence_stale s WHERE s.user=r.user AND s.path=r.path AND s.node=?)`
  ).get(bytes, user, pathOf(page), slot(ref), ref.rev, digest(ref));
  if (!row?.body) return false;
  const record: RevisionRecord = JSON.parse(row.body);
  return same(record.material.source, ref) && !record.unavailable && record.type !== "unknown"
    && record.audience.includes(principal) && record.audience.includes(recipient);
}

function template(page: TalkOrigin, read: TalkRead, id: string): ReadTemplate | undefined {
  if (!page.scope.chat) return;
  if (read.kind === "guide" && /^[a-zA-Z0-9_-]{1,64}$/.test(read.tool) && same(read, { kind: "guide", tool: read.tool })) {
    return { id, family: "tools", call: { name: "tool_search", from: "rph", tier: "read", args: { guide: read.tool } } };
  }
  if (read.kind !== "correction" || !same(read, { kind: "correction", source: read.source })) return;
  const source = read.source;
  if (!source || !Object.keys(source).every(k => ["space", "kind", "id", "rev", "part", "digest"].includes(k))) return;
  return { id, family: "revisions", call: { name: "correction_preview", from: "host", tier: "read",
    args: { ref: source.id, rev: source.rev } }, correction: { source, version: page.seal([id, source]) } };
}

function retain(db: Database, page: TalkOrigin, run: string, row: number | bigint) {
  const { scope: { user, chat, session, generation }, store } = page;
  const insert = db.query("INSERT OR IGNORE INTO evidence_retention VALUES(?,?,?,?,?)");
  const path = pathOf(page);
  for (const [kind, item] of [["placement", ""], ["session", session], ["run", run]]) {
    insert.run(user, path, chat ?? "", kind, item);
  }
  db.run("INSERT OR IGNORE INTO evidence_peer VALUES(?,?,?)", [user, store, generation]);
  requireEvidence(db.run("DELETE FROM evidence_unplaced WHERE user=? AND source='talk_authorization' AND record=?",
    [user, row]).changes === 1, "unavailable");
}

function signature(page: TalkOrigin, run: string, original: string, state: State, binding: string | null) {
  return page.seal([run, original, state, binding]);
}

function lookup(db: Database, page: TalkOrigin, run: string, bytes: number) {
  if (page.live()) return readRow(db, page, run, bytes);
}

function readRow(db: Database, page: TalkOrigin, run: string, bytes: number, placing?: { op: string; prior?: string }) {
  const { user, chat, session, generation } = page.scope;
  if (removing(db, user) || !placing && unplaced(db, user)) return;
  const row = db.query<Row, [string, string, number]>(
    `SELECT original,state,op,invocation,binding,seal FROM talk_authorization WHERE user=?1 AND run=?2
      AND octet_length(original)+coalesce(octet_length(binding),0)+coalesce(octet_length(op),0)
        +coalesce(octet_length(invocation),0)+octet_length(seal)+octet_length(state)<=?3`).get(user, run, bytes);
  if (!row || row.seal !== signature(page, run, row.original, row.state, row.binding)) return;
  const path = pathOf(page);
  if (!db.query("SELECT 1 FROM evidence_peer WHERE user=? AND store=? AND generation=?").get(user, page.store, generation)
    || !db.query("SELECT 1 FROM evidence_retention WHERE user=? AND destination=? AND origin=? AND kind='session' AND item=?")
      .get(user, path, chat ?? "", session)
    || !db.query("SELECT 1 FROM evidence_retention WHERE user=? AND destination=? AND origin=? AND kind='run' AND item=?")
      .get(user, path, chat ?? "", run)) return;
  const memo: DeskMemo | null = row.binding && JSON.parse(row.binding);
  if ((memo?.op ?? null) !== row.op || (memo?.invocation ?? null) !== row.invocation) return;
  return { row, memo };
}

function advance(db: Database, page: TalkOrigin, run: string, row: Row, state: State, memo: DeskMemo | null) {
  const binding = memo && encode(memo);
  const seal = signature(page, run, row.original, state, binding);
  requireEvidence(db.run(`UPDATE talk_authorization SET state=?,op=?,invocation=?,binding=?,seal=?
    WHERE user=? AND run=? AND seal=?`, [state, memo?.op ?? null, memo?.invocation ?? null, binding, seal,
    page.scope.user, run, row.seal]).changes === 1, "conflict");
}

// The private send context exists only during the installed enroll call.
// A later locator, including a recovered call, cannot issue another original.
export function originalAuthority(app: App, input: Inputs): RetentionAuthority {
  const sending = new AsyncLocalStorage<Send>();
  const { desk, ...ports } = input;
  const { owner, turns } = input;
  const select = desk?.select, resolve = desk?.current;

  function confirmed(page: TalkOrigin, key: TalkReceipt) {
    const lane = turns();
    if (!lane || !desk || key.chat !== page.scope.chat || key.session !== page.scope.session || !page.live()) return;
    const limits = input.limits();
    const entry = lookup(app.db, page, key.run, limits.bytes);
    if (!entry?.memo?.desk || entry.row.state !== "closed") return;
    const { original, checkpoint, authorization, registryDigest }: Saved = JSON.parse(entry.row.original);
    const { memo } = entry;
    if (!original.desk || original.request.run !== key.run || key.op !== memo.op || key.invocation !== memo.invocation
      || memo.authorization !== authorization || checkpoint !== key.checkpoint || memo.checkpoint !== checkpoint
      || memo.template !== original.desk.version || !current(page, original, registryDigest)) return;
    const operation = authorized(original);
    if (!operation) return;
    const unit = restoreDesk(original, memo, operation, input.registry());
    if (!unit) return;
    const destination = deskDestination(app.db, lane, original, memo, unit, limits, true);
    if (destination) return { previous: destination.previous, seal: entry.row.seal, original };
  }

  function authorized(original: OriginalTalk) {
    const selected = original.desk;
    if (!selected || !desk || input.desk !== desk || desk.select !== select || desk.current !== resolve) return;
    const value = desk.current(app.db, structuredClone(original.request), selected.version);
    if (value && Buffer.byteLength(encode(value)) <= input.limits().bytes && digest(value) === selected.operationDigest) {
      return structuredClone(value);
    }
  }

  function current(page: TalkOrigin, original: OriginalTalk, registryDigest: string, placing?: { op: string; prior?: string }) {
    const { request, account, registry, reads } = original;
    const source = reads[0]?.correction?.source;
    const now = input.registry();
    return page.live(placing) && (!original.desk || !!authorized(original)) && same(account, owner.current()) && registry === now.rev && digest(now) === registryDigest
      && same(request.scope, page.scope) && request.writer === page.writer && request.store === page.store
      && request.root === page.root && (!source || readable(app.db, page, source, request.agent.id, input.limits().bytes));
  }

  async function retainTalk(request: RunnerRequest, signal: AbortSignal): Promise<RetainedTalk | undefined> {
    const send = sending.getStore();
    const lane = turns(), account = structuredClone(owner.current());
    if (!send || send.claimed || !lane || !account || !same(send.request, request) || !sameScope(send.request.scope, request.scope)) return;
    send.claimed = true;
    const { read, page } = send;
    const { scope, run } = request;
    const { user, session, path } = scope;
    const limits = structuredClone(input.limits());
    if (!page.live() || signal.aborted || !path.attempt || read && Buffer.byteLength(encode(read)) > limits.inputBytes) return;
    const approved = read && template(page, read, randomUUID());
    if (read && !approved) return;
    const reads = approved ? [approved] : [];
    const policySet = input.registry();
    const registry = policySet.rev, registryDigest = digest(policySet);
    const submission = randomUUID(), assignment = randomUUID();
    const origin = { assignment, attempt: path.attempt, session, talk: session, run };
    if (!read && desk && (input.desk !== desk || desk.select !== select || desk.current !== resolve)) return;
    const choice = !read && desk && scope.chat
      ? structuredClone(await desk.select(structuredClone(request), structuredClone(origin), signal)) : undefined;
    if (choice && Buffer.byteLength(encode(choice)) > limits.bytes) return;
    const prior = choice?.previous && confirmed(page, choice.previous.key);
    const previous = prior?.previous;
    if (choice?.previous && (!previous || previous.receipt.seq !== choice.previous.seq)) return;
    const selected = choice && selection(choice, request, lane, limits, previous);
    if (choice && (!selected || !policySet.actions.includes(selected.name))) return;
    const stamp = await registration(lane, { request, reads, desk: selected }, limits);
    if (!stamp || !page.live() || signal.aborted || !same(account, owner.current()) || registryDigest !== digest(input.registry())) return;
    const policy = { space: path.space, kind: "talk-policy", id: submission, rev: registry,
      digest: page.seal([account, request, assignment, submission, stamp, registryDigest, reads, ...(selected ? [selected] : [])]) };
    const source = approved?.correction?.source;
    const original: OriginalTalk = { request, account, registry, policy, reads, submission,
      checkpoint: page.seal([submission, assignment, request.inputDigest, policy]),
      origin, ...(selected && { desk: selected }),
      basis: choice?.basis ?? { scope: path, reads: [], sources: [], contracts: [] },
      record: { role: "lead", session, withdrawn: [], parts: [], proofs: source ? [source] : choice?.basis.contracts ?? [] } };
    let released = false, stale = false, saved: Saved | undefined;
    let proposed: ProducerCall | undefined, retained: Unit | undefined, sealed: string | undefined;
    const placing = () => selected && proposed && app.db.inTransaction
      ? { op: proposed.op, prior: selected.previous?.request.intent.op } : undefined;
    const live = () => !released && !stale && !signal.aborted && turns() === lane && same(limits, input.limits())
      && current(page, original, registryDigest, placing())
      && (!prior || !!authorized(prior.original) && !!app.db.query(
        "SELECT 1 FROM talk_authorization WHERE user=? AND run=? AND state='closed' AND seal=?"
      ).get(user, prior.original.request.run, prior.seal));
    const held = (db: Database) => {
      if (!saved || db !== app.db || !live()) return;
      const found = readRow(db, page, run, limits.bytes, placing());
      if (found && found.row.original === sealed && found.row.state !== "withdrawn") return found;
    };
    const registered = async () => {
      if (live() && await registration(lane, original, limits) === stamp && live()) return true;
      stale = true;
      return false;
    };
    // The call stays provisional until the journal inserts this operation's
    // intent. Only that transaction may attach the private custody proof.
    const deskHold: RetainedTalk["desk"] = selected ? {
      async prepareRead(call, checkpoint, dispatch, check) {
        if (!saved || checkpoint !== saved.checkpoint || !check() || !live()) return false;
        const entry = held(app.db);
        const operation = authorized(original);
        if (!entry || !operation || !deskPlan(original, call, operation)) return false;
        if (dispatch) return entry.row.state === "bound" && !!retained && same(proposed, call);
        if (entry.row.state !== "issued" || proposed && !same(call, proposed)
          || !scope.chat || lane.store.user(user).undoStamp(scope.chat) !== selected.stamp) return false;
        proposed = structuredClone(call);
        return true;
      },
      approved(db, call) {
        if (!same(proposed, call) || !held(db)) return;
        const operation = authorized(original);
        if (operation) return deskPlan(original, call, operation);
      },
      unit(db, op, index) {
        if (index !== 0 || !retained || proposed?.op !== op) return;
        const found = held(db);
        if (found?.memo?.desk && found.memo.desk.unit === digest(retained) && found.memo.op === op) return structuredClone(retained);
      },
      destination(db, intent) {
        if (!retained || !same(intent, retained.request.intent)) return;
        const entry = held(db);
        if (entry?.memo && entry.row.state === "dispatched") return deskDestination(db, lane, original, entry.memo, retained, limits, false)?.target;
      },
    } : undefined;
    const known = (ref: Ref) => {
      if (same(policy, ref)) return true;
      if (!selected || !choice) return false;
      if ([...original.basis.contracts, ...selected.approval.pinned].some(r => same(r, ref))) return true;
      const plan = retained?.desk?.approved ?? (proposed && deskPlan(original, proposed, choice.operation));
      return !!plan && same(ref, plan.plan.units[0]?.target);
    };
    return {
      desk: deskHold,
      async issue(checkpoint, authorization) {
        requireEvidence(!saved && authorization === digest([original, stamp]) && live(), "stale");
        const entry = { original, registryDigest, checkpoint, authorization };
        const body = encode(entry);
        requireEvidence(Buffer.byteLength(body) <= limits.bytes, "unavailable");
        await app.writes.run(db => {
          requireEvidence(db.inTransaction && live() && !removing(db, user) && !unplaced(db, user), "forbidden");
          const result = db.run(`INSERT INTO talk_authorization(user,run,original,seal,state) VALUES(?,?,?,?,'issued')`,
            [user, run, body, signature(page, run, body, "issued", null)]);
          retain(db, page, run, result.lastInsertRowid);
          requireEvidence(live() && lookup(db, page, run, limits.bytes)?.row.original === body, "stale");
        }, undefined, signal);
        saved = entry;
        sealed = body;
        requireEvidence(await registered(), "stale");
      },
      current(db) {
        if (db !== app.db) return;
        if (!saved) return live() ? { original, bindings: [] } : undefined;
        const entry = held(db);
        if (entry) return { original, bindings: entry.memo && !selected ? [entry.memo] : [] };
      },
      ready: dispatch => held(app.db)?.row.state === (dispatch ? "bound" : "issued"),
      async bind(memo, stop, authorized) {
        if (!saved || !approved || memo.template !== approved.id || memo.authorization !== saved.authorization
          || memo.checkpoint !== saved.checkpoint || stop.aborted || !authorized() || !live()) return false;
        return app.writes.run(db => {
          const entry = held(db);
          if (!entry || entry.row.state !== "issued" || entry.memo || !authorized() || stop.aborted) return false;
          advance(db, page, run, entry.row, "bound", memo);
          requireEvidence(authorized() && same(held(db)?.memo, memo), "stale");
          return true;
        }, undefined, stop);
      },
      async dispatchTalk(call, authorized) {
        if (!authorized() || !live()) return false;
        const dispatched = await app.writes.run(db => {
          const entry = held(db);
          if (!entry?.memo || entry.row.state !== "bound" || !authorized()
            || entry.memo.op !== call.op || entry.memo.invocation !== call.invocation) return false;
          advance(db, page, run, entry.row, "dispatched", entry.memo);
          requireEvidence(authorized() && held(db)?.row.state === "dispatched", "stale");
          return true;
        }, undefined, signal);
        return dispatched && await registered() && authorized() && held(app.db)?.row.state === "dispatched";
      },
      async finishTalk(authorized) {
        requireEvidence(authorized() && await registered(), "stale");
        await app.writes.run(db => {
          const entry = held(db);
          requireEvidence(entry && authorized() && (entry.row.state === "issued" || entry.row.state === "dispatched"), "forbidden");
          advance(db, page, run, entry.row, "closed", entry.memo);
          requireEvidence(authorized() && held(db)?.row.state === "closed", "stale");
        }, undefined, signal);
      },
      visible: (db, who, to, ref) => db === app.db && live() && sameScope(who, scope) && to === request.agent.id
        && (known(ref) || !!source && same(source, ref)),
      external: (db, ref) => db === app.db && live() && known(ref) ? "current" : "unknown",
      provenance(db, who, fact) {
        if (!db.inTransaction || !saved || !selected || !proposed || !sameScope(who, scope)) return;
        const entry = held(db);
        if (!entry) return;
        if (fact.table === "effect_intent") {
          const unit = fact.deskUnit;
          if (!unit?.desk || retained || entry.row.state !== "issued" || !scope.chat
            || lane.store.user(user).undoStamp(scope.chat) !== selected.stamp
            || !same(fact.value, unit.request) || !same(unit.desk.approved.call, proposed)) return;
          const memo: DeskMemo = { template: selected.version, checkpoint: saved.checkpoint, authorization: saved.authorization,
            op: proposed.op, invocation: proposed.invocation,
            desk: { proof: unit.desk.proof, unit: digest(unit), pin: digest(fact.pin) } };
          const operation = authorized(original);
          if (!operation || !same(unit, restoreDesk(original, memo, operation, input.registry()))) return;
          advance(db, page, run, entry.row, "bound", memo);
          retained = structuredClone(unit);
          requireEvidence(same(held(db)?.memo, memo), "stale");
        } else if (fact.table !== "effect_receipt" || !retained || !entry.memo?.desk ||
          !(same(fact.value, retained.request) || fact.receipt.state === "reversed" && same(fact.value, selected.previous?.request))) return;
        return { complete: true, peers: [{ chat: scope.chat, session, store: page.store, generation: scope.generation }],
          sources: [{ chat: scope.chat, kind: "session", item: session }] };
      },
      delivery: db => !stale && db === app.db && current(page, original, registryDigest)
        && lookup(db, page, run, limits.bytes)?.row.state === "closed",
      release() { released = true; },
    };
  }

  return retentionAuthority(app, {
    ...ports,
    retain: retainTalk,
    submit: (page, request, read, enroll) => sending.run({ page, request, read, claimed: false }, enroll),
    async receipt(page, key, action, signal) {
      const lane = turns();
      if (!lane || signal.aborted || ![key.run, key.op, key.invocation, key.checkpoint].every(nonblank)) return false;
      const bytes = input.limits().bytes;
      const entry = lookup(app.db, page, key.run, bytes);
      if (!entry?.memo || entry.row.state !== "closed") return false;
      const { original, registryDigest, checkpoint, authorization }: Saved = JSON.parse(entry.row.original);
      const { memo } = entry;
      if (checkpoint !== key.checkpoint || memo.checkpoint !== checkpoint || memo.authorization !== authorization
        || original.request.run !== key.run || memo.op !== key.op || memo.invocation !== key.invocation
        || !current(page, original, registryDigest)) return false;
      if (original.desk) {
        if (!confirmed(page, key)) return false;
      } else if (original.reads.length !== 1 || original.reads[0].id !== memo.template) return false;
      const stamp = await registration(lane, original, input.limits());
      if (!stamp || digest([original, stamp]) !== authorization) return false;
      const matches = (db: Database) => !signal.aborted && turns() === lane && current(page, original, registryDigest)
        && lookup(db, page, key.run, bytes)?.row.seal === entry.row.seal && (!original.desk || !!confirmed(page, key));
      if (action === "verify") return matches(app.db);
      if (action !== "withdraw") return false;
      return app.writes.run(db => {
        if (!matches(db)) return false;
        advance(db, page, key.run, entry.row, "withdrawn", memo);
        requireEvidence(current(page, original, registryDigest) && !signal.aborted, "stale");
        return true;
      }, undefined, signal);
    },
  });
}
