// The page owns the send. Its one optional read is independent of the
// later tool call. Only the enrolled Harness task may consume it.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import type { Database } from "bun:sqlite";
import type { AuthorityLimits, Ref, SourceMaterial, TrustedRunScope } from "rp-harness/contract";
import type { App } from "../../app";
import { removing, unplaced } from "../../app/retained";
import { correctionVersion } from "../correction-preview";
import type { RevisionRecord } from "../evidence";
import { nonblank } from "../evidence/journal";
import { digest, encode, requireEvidence, same, slot } from "../evidence/scope";
import type { RetentionAuthority } from "../retention-install";
import { registration, retentionAuthority, TALK_ROLE, type EnrollmentOwner, type OriginalTalk,
  type ReadTemplate, type RetainedTalk } from "./enrollment";
import { deskDestination, type DeskIssuer, type DeskMemo, deskPlan, restoreDesk, selection } from "./desk";
import { threadCommands } from "./thread-commands";
import { bindPlayed, hasPlayed, playedView, type PlayedOwner } from "./lead-receipt";
import { chatStamp, sameScope } from "./owner";
import type { Catalog, Producer, ProducerCall, RunnerRequest, TalkOrigin, TalkRead, TalkReceipt, Unit, ThreadOwner } from "./types";

type Projection = { source: Ref; version: string; rows: number; bytes: number; played?: TrustedRunScope["path"]; reader?: string };
// Observation of the signed parent only. The issuer must separately hold
// the running call, chosen slot, material and executor before any dispatch.
export interface AssistantParent {
  lost: AbortSignal;
  current(placing?: string): {
    producer: Producer; original: OriginalTalk; authorization: string; continuity: string;
    supervisor: TrustedRunScope; declaration: string;
  } | undefined;
  task(call: ProducerCall, checkpoint: string): Promise<{
    op: string; invocation: string; digest: string;
    slots: { slot: number; definition: string; inputDigest: string; material: SourceMaterial }[];
  } | undefined>;
}

// A bounded brief authored in this invocation can go to a kept helper
// of the same definition. No other material or ambient read is delegated.
function pieces(call: ProducerCall, definition: string, limits: AuthorityLimits) {
  const { args } = call;
  if (call.name !== "task" || call.from !== "rph" || call.tier !== "read" || call.requiredRight !== "start"
    || call.right !== "yes" || call.parent !== undefined || call.gateArgs !== undefined || call.switchable !== undefined
    || call.permission !== undefined || call.permissions !== undefined || call.actions !== undefined
    || !nonblank(call.op) || !nonblank(call.invocation) || !args || typeof args !== "object" || Array.isArray(args)
    || !Array.isArray(args.pieces) || !args.pieces.length || args.pieces.length > Math.min(limits.scan, limits.pieces)
    || !same(args, { pieces: args.pieces }) || Buffer.byteLength(encode(call)) > Math.min(limits.bytes, limits.inputBytes)) return;
  const slots = [];
  for (const [slot, piece] of args.pieces.entries()) {
    if (!piece || typeof piece !== "object" || Array.isArray(piece) || !nonblank(piece.brief)
      || !piece.brief.isWellFormed() || !same(piece, { brief: piece.brief, keep: true,
        ...(piece.agent !== undefined && { agent: definition }) })) return;
    slots.push({ slot, definition, inputDigest: digest(piece), size: Buffer.byteLength(piece.brief),
      hash: createHash("sha256").update(piece.brief).digest("hex") });
  }
  return slots;
}

type Inputs = Omit<EnrollmentOwner, "retain" | "submit" | "receipt" | "threads"> & {
  desk?: DeskIssuer;
  thread?: ThreadOwner["open"];
  observeParent?(parent: AssistantParent): void;
  played?: PlayedOwner;
  // Independently resolve the page choice for the current recipient. Use
  // the same authority, projection stamp and limits as the held reader.
  correction?(db: Database, scope: TrustedRunScope, recipient: string, id: string, rev: string): Projection | undefined;
};
type Send = { claimed: boolean; page: TalkOrigin; request: RunnerRequest; read?: TalkRead };
type Saved = { original: OriginalTalk; registryDigest: string; checkpoint: string; authorization: string };
type State = "issued" | "bound" | "dispatched" | "closed" | "withdrawn";
type Row = { original: string; state: State; op: string | null; invocation: string | null; binding: string | null; seal: string };

function pathOf({ scope: { host, user, chat, principal, path } }: Pick<TalkOrigin, "scope">) {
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

function template(page: TalkOrigin, read: TalkRead, id: string, view?: Projection,
  first?: { invocation: string; writer: string }): ReadTemplate | undefined {
  if (!page.scope.chat) return;
  if (read.kind === "guide" && /^[a-zA-Z0-9_-]{1,64}$/.test(read.tool) && same(read, { kind: "guide", tool: read.tool })) {
    return { id, family: "tools", call: { name: "tool_search", from: "rph", tier: "read", args: { guide: read.tool } } };
  }
  if (read.kind !== "correction" || !view) return;
  const { source, version } = view;
  const next = read.selection.continuation;
  const continuation = next && { run: next.run, cursor: next.cursor };
  const selection = { id: source.id, rev: source.rev, continuation };
  if (!same(read, { kind: "correction", chat: page.scope.chat, selection }) ||
    !Object.keys(source).every(k => ["space", "kind", "id", "rev", "part", "digest"].includes(k))) return;
  // An installed reader gets one first page. Seal its source separately
  // from the literal call the writer must observe on this submission.
  if (view.reader !== undefined) {
    if (!view.played || first || next !== undefined) return;
    return { id, family: "revisions", call: { name: "correction_preview", from: "host", tier: "read", args: { selected: true } },
      correction: { source, version, selected: true } };
  }
  return { id, family: "revisions", call: { name: "correction_preview", from: "host", tier: "read",
    args: { ref: source.id, rev: source.rev, ...(continuation && { cursor: continuation.cursor }) } },
    correction: { source, version, firstInvocation: first?.invocation,
      ...(first && first.writer !== page.writer && { firstWriter: first.writer }) } };
}

function pin(db: Database, page: Pick<Catalog, "scope" | "store">, run?: string) {
  const { scope: { user, chat, session, generation }, store } = page;
  const insert = db.query("INSERT OR IGNORE INTO evidence_retention VALUES(?,?,?,?,?)");
  const path = pathOf(page);
  insert.run(user, path, chat ?? "", "placement", "");
  insert.run(user, path, chat ?? "", "session", session);
  if (run) insert.run(user, path, chat ?? "", "run", run);
  db.run("INSERT OR IGNORE INTO evidence_peer VALUES(?,?,?)", [user, store, generation]);
}

function retain(db: Database, page: Pick<Catalog, "scope" | "store"> & { catalog?: Catalog },
  run: string | undefined, row: number | bigint) {
  pin(db, page, run);
  if (page.catalog) pin(db, page.catalog);
  requireEvidence(db.run("DELETE FROM evidence_unplaced WHERE user=? AND source='talk_authorization' AND record=?",
    [page.scope.user, row]).changes === 1, "unavailable");
}

function signature(page: TalkOrigin, run: string, original: string, state: State, binding: string | null) {
  return page.seal([run, original, state, binding]);
}

function lookup(db: Database, page: TalkOrigin, run: string, bytes: number, continuation = false, placing?: Parameters<TalkOrigin["live"]>[0]) {
  const { user, chat, session, generation } = page.scope;
  if (!page.live(placing) || removing(db, user) || !placing && unplaced(db, user)) return;
  const row = db.query<Row, [string, string, number]>(
    `SELECT original,state,op,invocation,binding,seal FROM talk_authorization WHERE user=?1 AND run=?2
      AND octet_length(original)+coalesce(octet_length(binding),0)+coalesce(octet_length(op),0)
        +coalesce(octet_length(invocation),0)+octet_length(seal)+octet_length(state)<=?3`).get(user, run, bytes);
  if (!row) return;
  if (row.seal !== signature(page, run, row.original, row.state, row.binding)) {
    // Only a closed first read can be checked across mounts. The previous
    // writer is just a signature input, never a live lease or a new issuer.
    if (!continuation || row.state !== "closed" || !row.binding) return;
    let previous: unknown;
    try { previous = JSON.parse(row.original)?.original?.request?.writer; }
    catch { return; }
    if (!nonblank(previous) || !page.verifyClosedCorrection(previous, run, row.original, row.binding, row.seal)) return;
  }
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

function closed(db: Database, page: TalkOrigin, run: string, bytes: number, continuation = false) {
  const entry = lookup(db, page, run, bytes, continuation);
  if (!entry?.memo || entry.row.state !== "closed") return;
  const { row, memo } = entry;
  const saved: Saved = JSON.parse(row.original);
  const { original } = saved;
  if (original.request.run !== run || memo.checkpoint !== saved.checkpoint || memo.authorization !== saved.authorization
    || (original.desk ? continuation || original.desk.version !== memo.template : original.reads.length !== 1 || original.reads[0].id !== memo.template)) return;
  return { row, memo, saved };
}

// The private send context exists only during the installed enroll call.
// A later locator, including a recovered call, cannot issue another original.
export function originalAuthority(app: App, { correction, observeParent, played, ...input }: Inputs): RetentionAuthority {
  if (played) {
    requireEvidence(!correction && input.leadIssuer, "conflict");
    bindPlayed(app, played, input.limits);
  }
  const sending = new AsyncLocalStorage<Send>();
  const { owner, turns, thread, desk, ...ports } = input;
  const select = desk?.select, resolve = desk?.current;
  const attest = owner.continuity;
  const commands = threadCommands(app, input, retain);

  function projection(request: RunnerRequest, { id, rev }: Pick<Ref, "id" | "rev">) {
    const { scope, agent } = request;
    if (!scope.chat || !nonblank(id) || id.trim() !== id || !nonblank(rev) || rev.trim() !== rev
      || !app.hooks.assistant.correctionPreview?.()) return;
    const view = hasPlayed(app) ? playedView(app, scope, request.store, { agent })?.projection(id, rev)
      : correction?.(app.db, structuredClone(scope), agent.id, id, rev);
    const limits = input.limits();
    if (view && Number.isSafeInteger(view.rows) && view.rows > 0 && view.rows <= Math.min(limits.rows, limits.scan)
      && Number.isSafeInteger(view.bytes) && view.bytes > 0 && view.bytes <= limits.bytes
      && nonblank(view.version) && Buffer.byteLength(view.version) <= limits.inputBytes
      && view.source.space === scope.path.space && view.source.id === id && view.source.rev === rev
      && nonblank(view.source.kind) && nonblank(view.source.digest) && (view.source.part === undefined || nonblank(view.source.part))
      && Buffer.byteLength(encode(view.source)) <= Math.min(limits.inputBytes, view.bytes)) return view;
  }

  // Read only the signed first operation. A continuation never becomes a
  // new root and an issued, bound or merely dispatched task is insufficient.
  function first(page: TalkOrigin, run: string, request: RunnerRequest, source: Ref, version: string) {
    if (!nonblank(run) || run === request.run) return;
    const entry = closed(app.db, page, run, input.limits().bytes, true);
    if (!entry) return;
    const { saved, memo } = entry;
    const { original } = saved;
    const [read] = original.reads;
    if (!same(original.request.agent, request.agent) || !original.projection || original.projection.firstRun
      || !same(original.request.scope, request.scope) || original.request.root !== request.root || original.request.store !== request.store
      || !same(read.correction, { source, version }) || !same(read.call.args, { ref: source.id, rev: source.rev })) return;
    const account = owner.current();
    if (!account) return;
    if (original.request.writer === request.writer) {
      if (!same(original.account, account)) return;
    } else {
      const { continuity } = original.projection;
      if (!attest || attest !== owner.continuity || !continuity || continuity !== attest.call(owner, request.writer, request.store)
        || original.account.revision === account.revision
        || !same(original.account, { ...account, revision: original.account.revision })) return;
    }
    return { saved, invocation: memo.invocation, writer: original.request.writer, seal: entry.row.seal };
  }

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

  function current(page: TalkOrigin, original: OriginalTalk, registryDigest: string, held?: ReturnType<typeof first>, placing?: Parameters<TalkOrigin["live"]>[0]) {
    const { request, account, registry, reads } = original;
    const now = input.registry();
    if (!page.live(placing) || original.desk && !authorized(original) || !same(account, owner.current()) || registry !== now.rev || digest(now) !== registryDigest
      || !same(request.scope, page.scope) || request.writer !== page.writer || request.store !== page.store
      || request.root !== page.root) return false;
    const grant = reads[0]?.correction;
    if (!grant) return true;
    const { source, version, firstInvocation } = grant;
    const view = projection(request, source);
    if (!view || !same(source, view.source) || view.version !== version || (view.reader !== undefined) !== !!grant.selected
      || original.projection?.rows !== view.rows || original.projection.bytes !== view.bytes || original.projection.reader !== view.reader
      || !readable(app.db, page, source, request.agent.id, view.bytes)) return false;
    const { firstRun } = original.projection;
    if (!firstRun) return firstInvocation === undefined && grant.firstWriter === undefined;
    // The held seat and current account above pin the same physical cut
    // through checkpoint drain. Recheck the exact sealed first row, including
    // its state and retention links. A receipt has no hold and starts anew.
    const prior = held ?? first(page, firstRun, request, source, version);
    if (held && (attest !== owner.continuity
      || lookup(app.db, page, firstRun, input.limits().bytes, true)?.row.seal !== held.seal)) return false;
    return !!prior && prior.invocation === firstInvocation && prior.writer === (grant.firstWriter ?? page.writer)
      && prior.saved.registryDigest === registryDigest && same(prior.saved.original.basis, original.basis);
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
    if (read?.kind === "correction" && (!scope.chat || read.chat !== scope.chat)) return;
    const choice = read?.kind === "correction" ? read.selection : undefined;
    const view = choice && structuredClone(projection(request, choice));
    const continuation = choice?.continuation;
    const prior = continuation && view && first(page, continuation.run, request, view.source, view.version);
    if (continuation !== undefined && (!prior || !view || !nonblank(continuation?.cursor)
      || !readable(app.db, page, view.source, request.agent.id, view.bytes)
      || prior.saved.registryDigest !== digest(input.registry())
      || prior.saved.original.projection?.rows !== view.rows || prior.saved.original.projection.bytes !== view.bytes
      || !app.hooks.assistant.correctionPreview?.()?.continues(continuation.cursor, {
        scope, agent: request.agent, first: prior.invocation, store: request.store,
        source: view.source, rows: view.rows, bytes: view.bytes,
        version: correctionVersion(view.version, prior.writer, chatStamp(lane.store, scope), prior.saved.original.basis, prior.invocation),
      }))) return;
    const approved = read && template(page, read, randomUUID(), view, prior);
    if (read && !approved) return;
    const reads = approved ? [approved] : [];
    const policySet = input.registry();
    const registry = policySet.rev, registryDigest = digest(policySet);
    const submission = randomUUID(), assignment = randomUUID();
    const origin = { assignment, attempt: path.attempt, session, talk: session, run };
    if (!read && desk && (input.desk !== desk || desk.select !== select || desk.current !== resolve)) return;
    const deskChoice = !read && desk && scope.chat
      ? structuredClone(await desk.select(structuredClone(request), structuredClone(origin), signal)) : undefined;
    if (deskChoice && Buffer.byteLength(encode(deskChoice)) > limits.bytes) return;
    const deskPrior = deskChoice?.previous && confirmed(page, deskChoice.previous.key);
    const previous = deskPrior?.previous;
    if (deskChoice?.previous && (!previous || previous.receipt.seq !== deskChoice.previous.seq)) return;
    const deskSelection = deskChoice && selection(deskChoice, request, lane, limits, previous);
    if (deskChoice && (!deskSelection || !policySet.actions.includes(deskSelection.name))) return;
    let declaration: string | undefined;
    const observe = !read && !deskSelection && attest && policySet.actions.includes("post") && policySet.roles.includes(TALK_ROLE)
      ? observeParent : undefined;
    const selected = view && { rows: view.rows, bytes: view.bytes, reader: view.reader, firstRun: continuation?.run };
    const stamp = await registration(lane, { request, reads, projection: selected, desk: deskSelection }, limits, observe ? value => { declaration = value; } : undefined);
    if (!stamp || !page.live() || signal.aborted || !same(account, owner.current()) || registryDigest !== digest(input.registry())
      || prior && digest([prior.saved.original, stamp]) !== prior.saved.authorization) return;
    if (prior && prior.writer !== request.writer && (!attest || attest !== owner.continuity
      || attest.call(owner, request.writer, request.store) !== prior.saved.original.projection?.continuity)) return;
    const policy = { space: path.space, kind: "talk-policy", id: submission, rev: registry,
      digest: page.seal([account, request, assignment, submission, stamp, registryDigest, reads, ...(deskSelection ? [deskSelection] : [])]) };
    const source = approved?.correction?.source;
    const continuity = view && !prior ? attest?.call(owner, request.writer, request.store) : undefined;
    if (view && !prior && attest && (!continuity || attest !== owner.continuity)) return;
    const original: OriginalTalk = { request, account, registry, policy, reads, submission,
      ...(selected && { projection: { ...selected, continuity } }),
      checkpoint: page.seal([submission, assignment, request.inputDigest, policy]),
      origin, ...(deskSelection && { desk: deskSelection }),
      basis: deskChoice?.basis ?? { scope: path, reads: [], sources: [], contracts: [] },
      record: { role: TALK_ROLE, session, withdrawn: [], parts: [], proofs: source ? [source] : deskChoice?.basis.contracts ?? [] } };
    let released = false, stale = false, saved: Saved | undefined;
    let proposed: ProducerCall | undefined, retained: Unit | undefined;
    const placement = (placing?: string) => deskSelection && proposed && app.db.inTransaction
      ? { op: proposed.op, prior: deskSelection.previous?.request.intent.op } : placing;
    const live = (placing?: string) => !released && !stale && !signal.aborted && turns() === lane && same(limits, input.limits())
      && current(page, original, registryDigest, prior, placement(placing))
      && (!deskPrior || !!authorized(deskPrior.original) && !!app.db.query(
        "SELECT 1 FROM talk_authorization WHERE user=? AND run=? AND state='closed' AND seal=?"
      ).get(user, deskPrior.original.request.run, deskPrior.seal));
    // A stored original remains evidence for its own checkpoint. It
    // cannot open an actor, bind a task or authorize dispatch during drain.
    const active = () => !app.builds.barred && live();
    const held = (db: Database, placing?: string) => {
      if (!saved || db !== app.db || !live(placing)) return;
      const found = lookup(db, page, run, limits.bytes, false, placement(placing));
      if (found && found.row.original === encode(saved) && found.row.state !== "withdrawn") return found;
    };
    const registered = async () => {
      if (live() && await registration(lane, original, limits) === stamp && live()) return true;
      stale = true;
      return false;
    };
    // The call stays provisional until the journal inserts this operation's
    // intent. Only that transaction may attach the private custody proof.
    const deskHold: RetainedTalk["desk"] = deskSelection ? {
      async prepareRead(call, checkpoint, dispatch, check) {
        if (!saved || checkpoint !== saved.checkpoint || !check() || !live()) return false;
        const entry = held(app.db);
        const operation = authorized(original);
        if (!entry || !operation || !deskPlan(original, call, operation)) return false;
        if (dispatch) return entry.row.state === "bound" && !!retained && same(proposed, call);
        if (entry.row.state !== "issued" || proposed && !same(call, proposed)
          || !scope.chat || lane.store.user(user).undoStamp(scope.chat) !== deskSelection.stamp) return false;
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
      if (!deskSelection || !deskChoice) return false;
      if ([...original.basis.contracts, ...deskSelection.approval.pinned].some(r => same(r, ref))) return true;
      const plan = retained?.desk?.approved ?? (proposed && deskPlan(original, proposed, deskChoice.operation));
      return !!plan && same(ref, plan.plan.units[0]?.target);
    };
    const releasedParent = observe && declaration ? new AbortController() : undefined;
    let supervisorGrant: (() => Ref | undefined) | undefined;
    const actor = input.live?.actor?.(structuredClone(request));
    if (input.live && !actor) return;
    return {
      desk: deskHold,
      liveActor: actor && {
        member: () => active() ? actor.member() : undefined,
        observe(read, custody) {
          requireEvidence(active(), "stale");
          return actor.observe(read, custody);
        },
        approval: target => active() && actor.approval?.(target) === true,
        retained(op) {
          if (!active()) return;
          const command = commands.retained(user, op);
          if (command) return command.variant.kind === "stopTalk" && command.variant.run === run
            && command.variant.session === session ? { original: command } : undefined;
          const retained = actor.retained(op);
          if (retained && retained.original.variant.kind !== "stopTalk" && retained.original.variant.kind !== "closeTalk")
            return retained;
        },
      },
      async issue(checkpoint, authorization) {
        requireEvidence(!saved && authorization === digest([original, stamp]) && active(), "stale");
        const entry = { original, registryDigest, checkpoint, authorization };
        const body = encode(entry);
        requireEvidence(Buffer.byteLength(body) <= limits.bytes, "unavailable");
        await app.writes.run(db => {
          requireEvidence(db.inTransaction && active() && !removing(db, user) && !unplaced(db, user), "forbidden");
          const result = db.run(`INSERT INTO talk_authorization(user,run,original,seal,state) VALUES(?,?,?,?,'issued')`,
            [user, run, body, signature(page, run, body, "issued", null)]);
          retain(db, page, run, result.lastInsertRowid);
          requireEvidence(live() && lookup(db, page, run, limits.bytes)?.row.original === body, "stale");
        }, undefined, signal);
        saved = entry;
        requireEvidence(await registered(), "stale");
        const registeredTask = declaration;
        if (observe && releasedParent && registeredTask && attest && scope.chat !== undefined) {
          const cut = attest.call(owner, request.writer, request.store);
          const lost = AbortSignal.any([signal, app.builds.stopping, releasedParent.signal]);
          const producer = { store: request.store, checkpoint, submission, attempt: original.origin.attempt, run };
          // This grant identifies the enrolled lead in the roster. It is
          // separate from the account grant and grants no start or tool use.
          const principal = request.agent.id;
          const grant = { space: path.space, kind: "talk-supervisor", id: submission, rev: checkpoint,
            digest: page.seal(["supervisor", producer, principal, authorization, registeredTask, cut ?? null]) };
          const supervisor = { ...scope, principal, grant };
          const current = (placing?: string) => {
            if (lost.aborted) return;
            try {
              if (cut && principal !== scope.principal && attest === owner.continuity && !app.builds.barred && held(app.db, placing)?.row.state === "issued"
                && attest.call(owner, request.writer, request.store) === cut) {
                return structuredClone({ producer, original, authorization, continuity: cut, supervisor, declaration: registeredTask });
              }
            } catch { /* A lost writer cannot supply membership. */ }
            releasedParent.abort();
          };
          supervisorGrant = () => current()?.supervisor.grant;
          observe({ lost, current, async task(input, expected) {
            if (expected !== checkpoint || !current()) return;
            const call = structuredClone(input);
            const selected = pieces(call, request.agent.definition, limits);
            if (!selected) return;
            let next: string | undefined;
            try {
              if (await registration(lane, original, limits, value => { next = value; }) === stamp
                && next === registeredTask && current()) {
                const key = digest(call);
                const slots = selected.map(({ hash, size, ...item }) => {
                  const source = { space: path.space, kind: "task-brief", rev: checkpoint, digest: hash,
                    id: page.seal(["brief", producer, registeredTask, key, item]) };
                  const material: SourceMaterial = { source, size, unit: "bytes", mode: "required" };
                  return { ...item, material };
                });
                const choice = { op: call.op, invocation: call.invocation, digest: key, slots };
                if (Buffer.byteLength(encode(choice)) <= limits.bytes && current()) return choice;
              }
            } catch { /* No positive observation on an incomplete read. */ }
            releasedParent.abort();
          } });
        }
      },
      current(db) {
        if (!saved) return db === app.db && live() ? { original, bindings: [] } : undefined;
        const entry = held(db);
        if (entry) return { original, bindings: entry.memo && !deskSelection ? [entry.memo] : [] };
      },
      // For this policy, visible and external both require the same live
      // origin as current. Independent evidence reads still check it afresh.
      currentTask(this: RetainedTalk, db, who, to, ref) {
        if (!reads.length && sameScope(who, scope) && to === request.agent.id && same(policy, ref)) return this.current(db);
      },
      currentCorrection(this: RetainedTalk, db, who, to, ref) {
        if (source && sameScope(who, scope) && to === request.agent.id && same(policy, ref)) return this.current(db);
      },
      ready: dispatch => !app.builds.barred && held(app.db)?.row.state === (dispatch ? "bound" : "issued"),
      async bind(memo, stop, authorized) {
        if (!saved || !approved || memo.template !== approved.id || memo.authorization !== saved.authorization
          || memo.checkpoint !== saved.checkpoint || stop.aborted || !authorized() || !active()) return false;
        return app.writes.run(db => {
          const entry = held(db);
          if (!entry || entry.row.state !== "issued" || entry.memo || !authorized() || app.builds.barred || stop.aborted) return false;
          advance(db, page, run, entry.row, "bound", memo);
          requireEvidence(authorized() && same(held(db)?.memo, memo), "stale");
          return true;
        }, undefined, stop);
      },
      async dispatchTalk(call, authorized) {
        if (!authorized() || !active()) return false;
        const dispatched = await app.writes.run(db => {
          const entry = held(db);
          if (!entry?.memo || entry.row.state !== "bound" || !authorized() || app.builds.barred
            || entry.memo.op !== call.op || entry.memo.invocation !== call.invocation) return false;
          advance(db, page, run, entry.row, "dispatched", entry.memo);
          requireEvidence(authorized() && held(db)?.row.state === "dispatched", "stale");
          return true;
        }, undefined, signal);
        return dispatched && !app.builds.barred && await registered() && !app.builds.barred && authorized() && held(app.db)?.row.state === "dispatched";
      },
      async finishTalk(authorized) {
        requireEvidence(authorized() && await registered(), "stale");
        await app.writes.run(db => {
          const entry = held(db);
          requireEvidence(entry && (entry.row.state === "issued" && !entry.memo
            || entry.row.state === "dispatched" && entry.memo) && authorized(entry.memo?.op), "forbidden");
          advance(db, page, run, entry.row, "closed", entry.memo);
          requireEvidence(authorized(entry.memo?.op) && held(db)?.row.state === "closed", "stale");
        }, undefined, signal);
      },
      visible: (db, who, to, ref) => db === app.db && live() && sameScope(who, scope) && to === request.agent.id
        && (known(ref) || !!source && same(source, ref)
          || ref.kind === "talk-supervisor" && same(supervisorGrant?.(), ref)),
      external(db, ref) {
        if (db !== app.db || !live()) return "unknown";
        if (known(ref) || ref.kind === "talk-supervisor" && same(supervisorGrant?.(), ref)) return "current";
        if (hasPlayed(app) && view?.played && source && same(source, ref)) return { played: view.played };
        return "unknown";
      },
      provenance(db, who, fact) {
        if (!db.inTransaction || !saved || !deskSelection || !proposed || !sameScope(who, scope)) return;
        const entry = held(db);
        if (!entry) return;
        if (fact.table === "effect_intent") {
          const unit = fact.deskUnit;
          if (!unit?.desk || retained || entry.row.state !== "issued" || !scope.chat
            || lane.store.user(user).undoStamp(scope.chat) !== deskSelection.stamp
            || !same(fact.value, unit.request) || !same(unit.desk.approved.call, proposed)) return;
          const memo: DeskMemo = { template: deskSelection.version, checkpoint: saved.checkpoint, authorization: saved.authorization,
            op: proposed.op, invocation: proposed.invocation,
            desk: { proof: unit.desk.proof, unit: digest(unit), pin: digest(fact.pin) } };
          const operation = authorized(original);
          if (!operation || !same(unit, restoreDesk(original, memo, operation, input.registry()))) return;
          advance(db, page, run, entry.row, "bound", memo);
          retained = structuredClone(unit);
          requireEvidence(same(held(db)?.memo, memo), "stale");
        } else if (fact.table !== "effect_receipt" || !retained || !entry.memo?.desk ||
          !(same(fact.value, retained.request) || fact.receipt.state === "reversed" && same(fact.value, deskSelection.previous?.request))) return;
        return { complete: true, peers: [{ chat: scope.chat, session, store: page.store, generation: scope.generation }],
          sources: [{ chat: scope.chat, kind: "session", item: session }] };
      },
      delivery: db => !stale && db === app.db && current(page, original, registryDigest)
        && lookup(db, page, run, limits.bytes)?.row.state === "closed",
      release() { released = true; releasedParent?.abort(); },
    };
  }

  return retentionAuthority(app, {
    ...ports, owner, turns,
    threads: commands.threads, original: commands.original,
    retain: retainTalk,
    submit: (page, request, read, enroll) => sending.run({ page, request, read, claimed: false }, enroll),
    async receipt(page, key, action, signal) {
      const lane = turns();
      if (!lane || signal.aborted || ![key.run, key.op, key.invocation, key.checkpoint].every(nonblank)) return false;
      const bytes = input.limits().bytes;
      const entry = closed(app.db, page, key.run, bytes);
      if (!entry) return false;
      const { original, registryDigest, checkpoint, authorization } = entry.saved;
      const { memo } = entry;
      if (checkpoint !== key.checkpoint || memo.op !== key.op || memo.invocation !== key.invocation
        || !current(page, original, registryDigest)) return false;
      if (original.desk && !confirmed(page, key)) return false;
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
