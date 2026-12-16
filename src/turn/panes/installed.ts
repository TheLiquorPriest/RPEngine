// A placed Scene can be inspected by its approved page. Neither the
// producer's lease nor a query survives as an admission for a later read.
import type { AuthorityUse, Ref } from "rp-harness/contract";
import type { App, CallAuth } from "../../app";
import { directSettings, leadChoice, type LeadApproval } from "../authority/lead-issuer";
import { authenticated } from "../authority/owner";
import { playedView } from "../authority/lead-receipt";
import type { Admission, AuthoritySource, Held, ReadTarget } from "../authority/types";
import { digest, requireEvidence, same } from "../evidence/scope";
import type { Turns } from "../lane";
import type { PaneBinding } from "./binding";
import { fieldOf, origins, reads, saved, select, stateOf, type Selection } from "./selection";

type Enter = <T>(auth: CallAuth, target: ReadTarget, signal: AbortSignal, held: Held,
  call: (use: AuthorityUse) => Promise<T>) => Promise<T>;

export function installedPanes(app: App, turns: Turns, source: AuthoritySource, enter: Enter): PaneBinding | undefined {
  const issuer = origins.get(source);
  const play = source.leadIssuer?.play;
  if (!issuer || !play || play !== turns.playOwner) return;
  const { boardReadRows, boardReadBytes } = app.config.live;
  const { rows, scan, bytes } = source.limits();
  const limits = { boardReadRows: Math.min(rows, scan, boardReadRows), boardReadBytes: Math.min(bytes, boardReadBytes) };
  const active = app.db.query<{ turn: string }, [string, string]>(
    `SELECT n.turn FROM chat c JOIN path_node n ON n.user=c.user AND n.key=c.head
      WHERE c.user=? AND c.id=? AND c.deleted IS NULL`);

  function open(auth: CallAuth, chat: string, signal: AbortSignal) {
    const { user } = auth;
    if (!issuer || signal.aborted || !issuer.page(auth)) return;
    const turn = active.get(user, chat)?.turn;
    if (!turn) return;
    const row = saved(app, user, turn, bytes);
    if (!row.choice || !row.placement || !row.selection) return;
    const { body: cut, seal }: { body: Selection; seal: string } = JSON.parse(row.selection);
    if (seal !== issuer.seal(["cut", cut]) || digest(row.choice) !== cut.choice || digest(row.placement) !== cut.placement) return;
    const { body }: { body: { approval: LeadApproval; auth: CallAuth } } = JSON.parse(row.choice);
    const { approval } = body;
    const { at, entry, basis, registry } = cut;
    const { scope, store } = at;
    const { session, generation, path } = scope;
    const where = { user, chat, session, turn };
    const writer = source.writer(scope, store);
    if (!writer || body.auth.user !== user || !authenticated(app, body.auth) || !same(approval.scope, where) || scope.chat !== chat || scope.user !== user || scope.turn !== turn
      || !approval.outline || !approval.standing || approval.principal !== scope.principal || approval.store !== store
      || approval.generation !== generation || approval.attempt !== path.attempt || approval.policy.registry !== digest(registry)
      || approval.standing.version !== entry.target.membership || approval.policy.rev !== entry.target.access
      || approval.outline.role !== cut.lock.role || approval.outline.window !== entry.target.name
      || !same(basis.sources, approval.outline.sources.map(r => ({ ...r, space: path.space })))) return;
    const current = () => !signal.aborted && !app.builds.withdrawing.aborted && turns.playOwner === play && source.leadIssuer?.play === play
      && issuer.page(auth) && authenticated(app, body.auth) && writer === source.writer(scope, store)
      && same(issuer.resolve(scope, turn), at) && digest(source.registry()) === cut.base
      && stateOf(app, turns.store, user, chat, turn) === cut.state && active.get(user, chat)?.turn === turn
      && same(row, saved(app, user, turn, bytes));
    // This checks the owner's original decision and signed receipt, retained
    // path, actual save, hidden and pending edits, and the reader's audience.
    const view = current() && playedView(app, scope, store, { auth });
    if (!view) return;
    const placed = () => current() && playedView(app, scope, store, { auth })?.version === view.version && current();
    async function approved() {
      const { lead, workflow, policy } = approval;
      const choice = await leadChoice(turns, where, { lead, session: lead, workflow }, source.limits(), current);
      return choice.outline && same(approval.outline, { ...choice.outline, sources: approval.outline?.sources })
        && choice.version === entry.target.membership && same(basis.contracts, [{ space: path.space, ...choice.source }])
        && await directSettings(turns, where, lead, choice, current) === policy.settings && placed();
    }
    return { cut, location: { ...path, chat, session, generation }, current, approved, writer, seal };
  }

  return {
    limits,
    locate(auth, chat, signal) {
      const pin = open(auth, chat, signal);
      if (pin) return { location: pin.location, name: pin.cut.entry.target.name };
    },
    async hold(auth, request, signal) {
      const chat = request.location.chat;
      if (!chat || request.rows !== limits.boardReadRows || request.bytes !== limits.boardReadBytes) return;
      const pin = open(auth, chat, signal);
      if (!pin || !same(pin.location, request.location)) return;
      const { cut, writer, seal } = pin;
      const use = select(cut, request);
      if (!use || !await pin.approved()) return;
      const { at, entry, artifact, inspection, basis, registry } = cut;
      const { scope } = at;
      const { session, turn, principal, generation } = scope;
      const requestDigest = digest(request);
      const target: ReadTarget = { kind: "pane", id: requestDigest, chat, session, turn, generation,
        operation: request.action, depth: "detail", rev: inspection.rev };
      const checkpoint = issuer.seal(["read", seal, auth, writer, target, use]);
      const root = { space: scope.path.space, kind: "page", id: session, rev: generation, digest: checkpoint };
      const facts: Admission = { ...at, actor: principal, recipient: principal, origin: { root }, checkpoint,
        use, basis, registry, limits: source.limits() };
      const refs = [scope.grant, root, ...basis.contracts, ...basis.sources];
      const known = (ref: Ref) => refs.some(r => same(ref, r));
      let live = true;
      let entered = false;
      const current = () => live && pin.current() && checkpoint === issuer.seal(["read", seal, auth, writer, target, use]);
      const held: Held = {
        current: db => db === app.db && current() ? facts : undefined,
        visible: (db, s, to, ref) => db === app.db && live && !signal.aborted && same(scope, s) && to === principal && known(ref),
        external: (db, ref) => db === app.db && live && !signal.aborted && known(ref) ? "current" : "unknown",
        provenance: () => undefined, destination: () => undefined, attest: () => false, observed: () => false,
        intake() { requireEvidence(false, "forbidden"); },
        release() { reads.delete(held); },
      };
      return {
        scope: structuredClone(scope), actor: principal, requestDigest, current,
        window: { ...entry.target, revision: inspection.rev, detail: request.action === "window-range" ? request.detail : undefined },
        admitted: { artifact, parts: cut.parts, acl: cut.acl, lock: cut.lock.ref },
        async run(call) {
          requireEvidence(!entered && current(), "forbidden");
          entered = true;
          reads.set(held, { target, facts, entry, field: fieldOf(cut) });
          const result = await enter(auth, target, signal, held, call);
          requireEvidence(await pin.approved() && current(), "stale");
          return result;
        },
        release() { live = false; held.release(); },
      };
    },
  };
}
