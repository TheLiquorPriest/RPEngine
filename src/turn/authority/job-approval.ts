import { createHmac, randomUUID } from "node:crypto";
import type { LiveSelector, TrustedRunScope, TrustedScope } from "rp-harness/contract";
import type { App } from "../../app";
import { type ApprovalRow, jobQuestions } from "../approvals";
import { boardGroup } from "../board/active";
import type { BoardLookup } from "../board/observations";
import { controls } from "../board/choices";
import { digest, same } from "../evidence/scope";
import type { SteerCall } from "../steer-binding";
import type { presented } from "./live";
import type { Operation } from "./operation";
import { authenticated, sameScope } from "./owner";
import type { AuthoritySource, LaneAuthority } from "./types";

// Retain the gate's identity only for the life of the actual enrollment.
// A new press has its own operation and must independently find that actor.
export function jobApprovals(app: App, source: AuthoritySource) {
  const jobs = new Map<string, Set<Operation>>();
  const shown = new WeakMap<Operation, ReturnType<typeof presented>>();
  const guards = new WeakMap<Operation, () => boolean>();

  const groups = new Map<string, { count: number; rev: string }>();
  function changed(scope: TrustedRunScope, delta: number) {
    const key = boardGroup(scope);
    const count = (groups.get(key)?.count ?? 0) + delta;
    if (count) groups.set(key, { count, rev: randomUUID() });
    else groups.delete(key);
  }

  // Index the held enrollments, never the page operations. A second owner
  // of the same seat makes that selection ambiguous until release.
  function track(op: Operation, open: boolean) {
    const { enrollment, run, agent, scope } = op.facts;
    if (!enrollment || !run || agent?.job !== run) return;
    const key = digest(scope);
    const owners = jobs.get(key);
    changed(scope, open ? 1 : -1);
    if (open) {
      if (owners) owners.add(op);
      else jobs.set(key, new Set([op]));
    } else {
      shown.delete(op);
      if (owners?.delete(op) && !owners.size) jobs.delete(key);
    }
  }

  function unique(scope: TrustedScope) {
    const owners = jobs.get(digest(scope));
    if (owners?.size === 1) return owners.values().next().value;
  }

  // Stock pins a chat actor's lane before attaching its observer. Only
  // the committed producer can establish this lifetime, never a question.
  function lane(scope: TrustedScope, id: string) {
    const producer = unique(scope);
    if (!producer || !sameScope(producer.scope, scope) || !producer.current()) return;
    const { agent, run, checkpoint } = producer.facts;
    const member = producer.held.liveActor?.member();
    if (run && agent?.job === run && agent.agentLane === id && member?.kind === "job"
      && member.run === run && member.job === run && same(member.agent, agent) && producer.current())
      return digest([run, member.id, checkpoint]);
  }

  function held(scope: TrustedRunScope, run: string) {
    const { path, session } = scope;
    const find = () => unique(scope);
    const producer = find();
    const proof = producer && shown.get(producer);
    if (!path.attempt || !producer || !proof || producer.facts.run !== run || !sameScope(producer.scope, scope)) return;
    const { member, target, at } = proof;
    const { actor, origin, basis, checkpoint } = producer.facts;
    const { id, callId } = target;
    if (member.job !== run || member.agent.job !== run || actor !== target.agent || "root" in origin
      || origin.attempt !== path.attempt || origin.job !== run || origin.run !== run || origin.session !== session
      || !same(basis.scope, path)) return;
    const enrolled = () => {
      if (find() !== producer || shown.get(producer) !== proof) return false;
      if (producer.current() && producer.held.liveActor === proof.actor && same(member, proof.actor.member())) return true;
      // Once the member is replaced its original wait cannot revive.
      shown.delete(producer);
      return false;
    };
    if (!enrolled()) return;

    function matches(page: ApprovalRow[]) {
      const pending = page.filter(row => row.state === "waiting");
      const [row] = pending;
      return pending.length === 1 && row.id === id && row.answer === null && row.answered === null
        && same(row.agent, member.agent) && row.call === callId && row.asked === at && row.tool === target.tool
        && row.lane === target.lane && digest(row.args) === target.argsDigest;
    }
    return { producer, member, target, at, enrolled, matches, custody: { actor, origin, basis, checkpoint } };
  }

  // A signed board sees the very same gate as Jobs. Pin the independent
  // producer and its one committed question through the end of the read.
  const board: BoardLookup = (catalog, budget) => {
    const group = boardGroup(catalog);
    const at = groups.get(group);
    const rev = at?.rev ?? digest([group, 0]);
    const pins: (() => boolean)[] = [];
    const current = () => !budget.signal.aborted && groups.get(group) === at && pins.every(check => check());
    return {
      rev, jobs: at?.count ?? 0, current,
      async read(scope, run, signal) {
        if (!at || !current() || boardGroup(scope) !== group || pins.length >= budget.rows) return;
        const proof = held(scope, run);
        if (!proof) return;
        const bytes = Math.min(budget.bytes, source.limits().documentBytes);
        const cut = source.jobs?.waiting(scope, run, bytes);
        const view = await cut?.read(scope, run, signal);
        const gates = view?.waiting?.approvals;
        if (!cut || !view?.job || !view.waiting || view.waiting.rev !== cut.waitingRev
          || !same(view.members, [proof.member]) || gates?.length !== 1 || gates[0].at !== proof.at
          || !same(gates[0].target, proof.target)) return;
        const valid = () => !signal.aborted && proof.enrolled() && cut.current()
          && proof.matches(jobQuestions(app.db, proof.member.scope, run, 1, bytes, "waiting") ?? []);
        if (!valid()) return;
        pins.push(valid);
        view.job.approvalOnly = true;
        return view;
      },
    };
  };

  async function select(op: Operation, call: SteerCall, run: string, limits: ReturnType<LaneAuthority["jobReadLimits"]>) {
    const { scope, live } = op.facts;
    const { user, chat, generation, path } = scope;
    const { rows, preview } = limits;
    const bytes = Math.min(limits.bytes, limits.documentBytes);
    if (!path.attempt || !op.current() || user !== call.user || (live ? live.head.run : op.facts.run) !== run) return;
    const proof = held(scope, run);
    if (!proof) return;
    const { producer, member, target, at, enrolled, custody } = proof;
    const { id, callId } = target;
    const account = source.catalog(user, chat);
    if (!account || account.scope.user !== user || account.scope.chat !== chat || account.scope.generation !== generation
      || account.scope.host !== scope.host || account.scope.principal !== scope.principal || account.root !== account.scope.session
      || account.scope.path.space !== path.space || account.scope.path.branch !== path.branch || account.scope.path.epoch !== path.epoch) return;
    const checks: (() => boolean)[] = [];
    function pin(s: TrustedRunScope, selector?: LiveSelector) {
      const held = source.activation?.(s, selector);
      if (!held || held.signal.aborted || !held.lifetime.trim()) return;
      checks.push(() => {
        const now = source.activation?.(s, selector);
        return !held.signal.aborted && now?.signal === held.signal && now.lifetime === held.lifetime;
      });
      return held;
    }
    const root = pin(account.scope);
    const writer = source.writer(account.scope);
    if (!root || !writer || source.store(account.scope) !== account.store || !pin(scope)
      || !pin(scope, { kind: "run", id: run, generation })) return;
    const access = createHmac("sha256", source.cursorKey)
      .update(digest(["board", call.auth.credential?.hash, account, digest([account.store, writer]), root.lifetime])).digest("hex");
    const { signal } = call;
    const cut = source.jobs ? source.jobs.waiting(scope, run, bytes)
      : source.steering?.board?.(call, account.scope, { signal, access, rows, bytes });
    if (!cut?.rev.trim() || !cut.waitingRev?.trim() || !cut.current()) return;
    const observed = await cut.read(scope, run, signal);
    if (!observed || !cut.current() || !op.current() || !observed.complete || observed.state !== "active"
      || observed.run !== run || !sameScope(observed.scope, scope) || observed.store !== producer.facts.store
      || observed.writer !== producer.facts.enrollment?.request.writer || observed.members.length > rows
      || !observed.members.some(m => same(m, member))) return;
    const { waiting, job } = observed;
    if (!job || waiting?.rev !== cut.waitingRev || waiting.approvals?.length !== 1 || waiting.player?.length !== 0
      || waiting.threshold || waiting.approvals[0].at !== at || !same(waiting.approvals[0].target, target)) return;
    if (live && (!same(live.head.approval, target) || !same(live.head.job, job.target) || live.jobStamp !== job.stamp
      || !same(live.head.members, observed.members) || live.head.sessionIncarnation !== member.incarnation
      || !same(live.custody, custody))) return;
    let expires = Infinity;
    const view = controls(app, { boardReadRows: rows, boardReadBytes: bytes, traceShownChars: preview }, observed,
      { what: "job", live: { what: "job", run, generation, scope: member.scope } }, cut.waitingRev, item => {
        if (item.expires === undefined) return true;
        expires = Math.min(expires, item.expires);
        return Number.isSafeInteger(item.expires) && item.expires > app.now();
      }, check => checks.push(check), selector => !!pin(scope, selector), false);
    if (!view.waits) return;
    const waits = waiting.records?.filter(w => w.ended === undefined && w.reason.on === "approval");
    const decision = view.decisions?.[0];
    if (waits?.length !== 1 || !same(waits[0].agent, member.agent)
      || decision?.kind !== "approval" || decision.id !== id || decision.call !== callId || decision.job !== run) return;
    const current = (page: ApprovalRow[]) => {
      if (signal.aborted || !authenticated(app, call.auth) || !enrolled() || !cut.current()
        || !same(account, source.catalog(user, chat)) || writer !== source.writer(account.scope)
        || source.store(account.scope) !== account.store || !checks.every(check => check()) || app.now() >= expires) return false;
      return proof.matches(page);
    };
    if (live) guards.set(op, () => current(jobQuestions(app.db, member.scope, run, rows, bytes, "waiting") ?? []));
    return { selection: { id, call: callId, press: { ...decision.press, run, attempt: path.attempt } }, current };
  }

  function show(op: Operation, proof: ReturnType<typeof presented>) {
    shown.set(op, proof);
    changed(op.scope, 0);
  }
  return { show, board, lane, track, select, allowed(op: Operation) {
    const action = op.facts.live?.action;
    return action?.kind !== "approval" || !("job" in action) || guards.get(op)?.() === true;
  } };
}
