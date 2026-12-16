import type { ApprovalTarget, LiveSelection, TrustedRunScope } from "rp-harness/contract";
import type { App } from "../../app";
import type { Store } from "../../store";
import type { BoardCut, RunObservation } from "../board/observations";
import { digest, encode, requireEvidence, same } from "../evidence/scope";
import { jobPoint } from "../job-record";
import { authenticated, sameScope } from "./owner";
import type { ActorProof, AuthorityMount, Catalog, LiveRecord, Original, PressRequest, RunnerRequest, SeatOwner } from "./types";

type Actor = {
  request: RunnerRequest;
  member: LiveSelection;
  custody: NonNullable<LiveRecord["custody"]>;
  gate?: { at: number; target: ApprovalTarget };
  current(): boolean;
};

// Only actor observations enter this index. A client can name a gate but
// cannot supply its tool, argument digest, membership or writer placement.
export function jobDecisions(app: App, store: Store, mount: AuthorityMount, resolve: (owner: SeatOwner) => Catalog,
  available: () => boolean, sign: (input: unknown) => string) {
  const active = new Map<string, Actor>();
  const register = mount.jobRegistration;
  const commands = new Map<string, { original: Original; credential: string }>();

  function actor(request: RunnerRequest, custody: Actor["custody"], current: () => boolean): ActorProof & { release(): void } {
    const { agent, scope, run } = request;
    const { user, session, chat, generation } = scope;
    const member: LiveSelection = { kind: "job", id: digest([run, agent, custody.origin]), job: run, agent, run,
      scope: { user, session, chat }, generation };
    const held: Actor = { request, member, custody, current };
    function release() {
      if (active.get(run) === held) active.delete(run);
      delete held.gate;
    }
    return {
      member: () => current() ? structuredClone(member) : undefined,
      observe(_, original) {
        requireEvidence(current() && same(original, custody) && !active.has(run), "conflict");
        active.set(run, held);
        return release;
      },
      approval(target, at) {
        if (!current() || active.get(run) !== held || !Number.isSafeInteger(at) || at === undefined
          || target.agent !== agent.id || target.generation !== generation || target.run !== run) return false;
        held.gate = { target, at };
        return true;
      },
      retained(op) {
        const original = commands.get(op)?.original;
        if (current() && active.get(run) === held && original?.variant.kind === "approval"
          && same(original.live?.custody, custody) && same(original.variant.target, held.gate?.target)) return { original };
      },
      release,
    };
  }

  function waiting(scope: TrustedRunScope, run: string, bytes: number): BoardCut | undefined {
    const held = active.get(run);
    const gate = held?.gate;
    if (!held || !gate || !held.current() || !sameScope(held.request.scope, scope)) return;
    const { member, request } = held;
    const { target, at } = gate;
    const row = jobPoint(store, scope.user, run, bytes);
    const job = row.job;
    if (job.target?.job !== run || job.target.run !== run || !job.target.rev.trim() || job.target.generation !== scope.generation
      || job.state !== "running" || job.ended !== undefined
      || job.startedBy !== "user" || !same(job.scope, member.scope) || job.agent !== member.agent.definition) return;
    const rev = digest([member, target, at, row.stamp]);
    const current = () => active.get(run) === held && held.gate === gate && held.current() && row.current();
    const view: RunObservation = { scope, run, store: request.store, writer: request.writer, state: "active",
      members: [member], complete: true, job: { target: job.target, stamp: row.stamp },
      waiting: { rev, player: [], approvals: [{ job: run, at, target, text: target.tool, summary: target.lane }],
        records: [{ id: target.id, rev: target.rev, run, what: "job", scope: member.scope, agent: member.agent, since: at,
          reason: { on: "approval", id: target.id, call: target.callId } }] } };
    return { rev, waitingRev: rev, current, async read(s, id, signal) {
      if (!signal.aborted && id === run && sameScope(scope, s) && current()) return structuredClone(view);
    } };
  }

  // This bounded cache keeps the authenticated intent for reconnect. The
  // effect and the receipt belong exclusively to the Harness writer.
  async function original(call: PressRequest, op: string) {
    const { auth, selection, signal } = call;
    const credential = auth.credential?.hash;
    const valid = () => !signal.aborted && available() && call.user === auth.user && authenticated(app, auth)
      && !mount.threads?.owns?.(call.user, op);
    if (!credential || !valid()) return;
    const { action, press } = selection ?? {};
    const limits = mount.limits();
    const receipt = register?.read(op, auth);
    let saved = receipt ? { original: receipt.original, credential } : commands.get(op);
    const prior = receipt && saved?.original.live && (receipt.original.live?.writer !== mount.seat(saved.original.live.scope)?.current()?.writer
      || receipt.credential !== sign(["credential", credential])) ? { writer: saved.original.live.writer, witness: receipt.credential } : undefined;
    if (!saved && action?.kind === "approval" && "job" in action && press && !selection?.mandate) {
      const run = action.job;
      const held = active.get(run);
      const target = held?.gate?.target;
      if (!held || !target || action.id !== target.id || !held.current()) return;
      const { request: { scope, store, writer }, member, custody } = held;
      const { generation, session, chat, path: { epoch, attempt } } = scope;
      const { id, rev } = target;
      if (!same(press, { op, generation, rev, epoch, attempt, run, chat: chat ?? null })) return;
      const cut = waiting(scope, run, Math.min(limits.bytes, limits.documentBytes, app.config.live.boardReadBytes));
      const view = await cut?.read(scope, run, signal);
      if (!view?.job || !cut?.current() || !valid() || commands.has(op)) return;
      const original: Original = {
        target: { kind: "approval", id, session, chat: chat ?? null, generation, rev, run },
        control: { op, epoch, attempt, run, expectedRev: rev },
        variant: { kind: "approval", target, answer: action.answer },
        live: { scope, store, writer, jobStamp: view.job.stamp, action, custody,
          head: { generation, epoch, rev, attempt, run, target: id, members: [member], approval: target, job: view.job.target } },
      };
      if (Buffer.byteLength(encode(original)) > limits.bytes) return;
      if (register) {
        await register.save(original, auth, signal, () => cut.current() && valid());
        if (!valid() || !cut.current()) return;
      }
      saved = { original: structuredClone(original), credential };
      if (commands.size >= limits.scan) commands.delete(commands.keys().next().value!);
      commands.set(op, saved);
    }
    if (!saved || saved.credential !== credential) return;
    const entry = saved;
    const live = entry.original.live!;
    const current = () => valid() && (register ? same(register.read(op, auth)?.original, entry.original)
      : commands.get(op) === entry) && same(resolve(live.scope), {
      scope: live.scope, store: live.store, root: live.scope.session });
    return {
      prior,
      current: () => current() ? structuredClone({ ...entry.original,
        ...(prior && { lookup: sign(["job-lookup", op, credential, prior]) }) }) : undefined,
      head() {
        if (prior) return;
        const held = active.get(live.head.run!);
        if (current() && held?.current() && same(held.custody, live.custody)
          && same(held.gate?.target, live.head.approval)) return structuredClone(live.head);
      },
      release() {},
    };
  }
  return { actor, waiting, original, owns: (op: string) => register ? register.owns(op) : commands.has(op) };
}
