// §5.revisions. The lane owns identity and writer custody. The private
// reader additionally owns the specific evidence grant and receiving index.
import type { Database } from "bun:sqlite";
import type { AuthorityLease, Basis, Ref, TrustedRunScope } from "rp-harness/contract";
import type { App } from "../app";
import type { AuthoritySource, ProducerCall } from "./authority";
import { authenticated, chatStamp, sameScope } from "./authority/owner";
import { previewReader } from "./authority/enrollment";
import { hasPlayed, playedView } from "./authority/lead-receipt";
import { CorrectionPreview, correctionVersion, type CorrectionCaller, type CorrectionQuery, type CorrectionReader } from "./correction-preview";
import { nonblank } from "./evidence/journal";
import { digest, encode, requireEvidence, same } from "./evidence/scope";
import type { Turns } from "./lane";

export type CorrectionRequest = { caller: CorrectionCaller; chat: string; query: CorrectionQuery };
export interface CorrectionHold extends Pick<CorrectionReader, "evidence" | "coverage"> {
  // Resolve independently from the retained credential or admitted tool
  // dispatch, including its effective arguments. Reject ambiguous handles.
  // The version pins reader visibility, continuation lineage and coverage.
  current(db: Database): {
    request: CorrectionRequest;
    scope: TrustedRunScope;
    store: string;
    writer: string;
    recipient: string;
    basis: Basis;
    checkpoint?: string;
    call?: ProducerCall;
    firstInvocation?: string;
    firstWriter?: string;
    source: Ref;
    version: string;
  } | undefined;
  release(): void;
}

type Acquire = (request: CorrectionRequest, signal: AbortSignal) => Promise<CorrectionHold | undefined>;
const readers = new WeakMap<App, Acquire | null>();

// Install before mounting the turn area, alongside the corresponding inventory.
export function bindCorrection(app: App, acquire: Acquire) {
  requireEvidence(!readers.has(app), "conflict");
  readers.set(app, acquire);
}

function invocation(lease: AuthorityLease | undefined, caller: Extract<CorrectionCaller, { kind: "assistant" }>, chat: string) {
  const { admission, scope, agent, run } = caller;
  requireEvidence(lease?.current() && admission?.invocation && admission.op && caller.callId && run
    && lease.use.kind === "evidence" && lease.use.action === "record" && lease.run === run
    && lease.actor === agent.id && same(lease.agent, agent) && sameScope(admission.scope, lease.scope)
    && scope.chat === chat && lease.scope.chat === chat && scope.user === lease.scope.user
    && scope.session === lease.scope.session && scope.turn === lease.scope.turn
    && admission.work.run === run && admission.work.session === scope.session
    && same(admission.work, lease.origin) && same(admission.basis, lease.basis)
    && !admission.intents.length && !admission.fences.length, "forbidden");
  return lease;
}

export function mountCorrection(app: App, turns: Turns, authority?: AuthoritySource) {
  const acquire = readers.get(app);
  readers.set(app, null);
  const played = hasPlayed(app);
  if ((!acquire && !played) || !authority) return;
  requireEvidence(!played || !acquire, "conflict");
  return new CorrectionPreview(async (input, chat, signal, requested) => {
    const lane = turns.authority;
    if (!lane || app.builds.barred) return;
    const limits = structuredClone(authority.limits());
    const caller = structuredClone(input);
    const selected = requested === null;
    if (selected && (!played || caller.kind !== "assistant")) return;
    const user = caller.kind === "page" ? caller.auth.user : caller.scope.user;
    const stop = AbortSignal.any([signal, app.builds.stopping]);
    const lease = caller.kind === "assistant" ? await turns.env.authority?.acquire() : undefined;
    let held: CorrectionHold | undefined;
    function release() {
      try { held?.release(); } finally { lease?.release(); }
    }
    try {
      const account = lane.current();
      requireEvidence(account && account.user === user, "forbidden");
      const selection = caller.kind === "page"
        ? authenticated(app, caller.auth) && authority.catalog(user, chat)
        : invocation(lease, caller, chat);
      requireEvidence(selection && selection.scope.chat === chat && selection.scope.principal === account.principal
        && selection.scope.generation === account.generation && selection.scope.host === account.host, "forbidden");
      const { scope, store, root } = selection;
      const seat = { user, chat, session: root };
      const writer = authority.writer(seat);
      const stamp = chatStamp(turns.store, scope);
      const recipient = caller.kind === "page" ? scope.principal : caller.agent.id;
      // A producer lease by itself authorizes no tool. Only the original
      // enrolled task can supply its dispatched call and continuation grant.
      const dispatched = () => caller.kind === "assistant" && caller.admission
        ? lane.correction?.(caller.admission) : undefined;
      const grant = dispatched();
      // Only the signed dispatch can supply this first page. Keep the
      // observed tool call unchanged through every recheck.
      if (selected) requireEvidence(grant?.selected && same(grant.call.args, { selected: true })
        && grant.firstInvocation === grant.call.invocation && grant.firstWriter === undefined, "forbidden");
      const query: CorrectionQuery | undefined = requested ?? (grant?.selected && { ref: grant.source.id, rev: grant.source.rev });
      requireEvidence(query && [chat, query.ref, query.rev].every(s => s && s.length <= limits.inputBytes && s.trim() === s)
        && (query.cursor?.length ?? 0) <= limits.bytes && Buffer.byteLength(encode(query)) <= limits.bytes, "invalid");
      const request = { caller, chat, query };
      if (caller.kind === "assistant") {
        requireEvidence(grant && grant.checkpoint === lease?.checkpoint && grant.source.id === query.ref
          && grant.source.rev === query.rev && !!grant.selected === selected && (selected || same(grant.call.args, query)), "forbidden");
      }
      function live() {
        requireEvidence(!stop.aborted && !app.builds.barred && !authority?.inventory(user).barred && same(account, lane?.current())
          && same(limits, authority?.limits()) && writer && authority?.writer(seat) === writer
          && authority.store(seat) === store && stamp === chatStamp(turns.store, scope), "forbidden");
        if (caller.kind === "page") {
          requireEvidence(authenticated(app, caller.auth) && same(selection, authority.catalog(user, chat)), "forbidden");
        } else {
          invocation(lease, caller, chat);
          requireEvidence(grant && same(grant, dispatched()), "forbidden");
        }
      }
      live();
      if (played) {
        const select = () => playedView(app, scope, store, caller);
        const view = select();
        requireEvidence(view && writer && (caller.kind === "page" || !!view.reader === selected), "forbidden");
        if (caller.kind === "assistant" && view.reader) {
          const current = await previewReader(turns, { user, chat, session: scope.session }, limits);
          live();
          requireEvidence(current && current.version === view.reader && same(current.agent, caller.agent), "forbidden");
        }
        let open = true;
        held = {
          evidence: view.read(() => open && !stop.aborted),
          current(db) {
            if (!open || db !== app.db) return;
            const now = select()?.projection(query.ref, query.rev);
            if (now && now.version === view.version) return {
              request, scope, store, writer, recipient, source: now.source, version: now.version,
              basis: lease?.basis ?? { scope: scope.path, reads: [], contracts: [], sources: [] },
              call: grant?.call, checkpoint: grant?.checkpoint, firstInvocation: grant?.firstInvocation,
              firstWriter: grant?.firstWriter,
            };
          },
          coverage: () => undefined,
          release() { open = false; },
        };
      } else if (acquire) held = await acquire(structuredClone(request), stop);
      const pin = held;
      live();
      requireEvidence(pin, "forbidden");
      const e = pin.evidence;
      requireEvidence(e.db === app.db && sameScope(e.scope, scope) && e.host.recipient === recipient
        && e.host.store === store && e.host.rows <= Math.min(limits.rows, limits.scan)
        && e.host.bytes <= limits.bytes, "forbidden");
      const approved = pin.current(app.db);
      requireEvidence(approved && same(approved.request, request) && sameScope(approved.scope, scope)
        && approved.store === store && approved.writer === writer && approved.recipient === recipient
        && approved.checkpoint === lease?.checkpoint && nonblank(approved.version) && approved.source.space === scope.path.space
        && approved.source.id === query.ref && approved.source.rev === query.rev, "forbidden");
      const { call, firstInvocation, firstWriter, checkpoint, basis } = approved;
      if (grant) {
        requireEvidence((firstWriter === undefined || !!query.cursor && nonblank(firstWriter))
          && same(grant, { call, firstInvocation, firstWriter, checkpoint, ...(selected && { selected: true }), source: approved.source, version: approved.version,
            rows: e.host.rows, bytes: e.host.bytes })
          && same(basis, lease?.basis), "forbidden");
      } else requireEvidence(call === undefined && firstInvocation === undefined && firstWriter === undefined, "forbidden");
      const original = digest(approved);
      // A subsequent page can have a new signed checkpoint. Both tasks
      // must approve the same first invocation and exact causal read set.
      const version = correctionVersion(approved.version, firstWriter ?? writer, stamp, basis, firstInvocation);
      const source = structuredClone(approved.source);
      return {
        evidence: e,
        selected: selected ? query : undefined,
        firstInvocation,
        version() {
          live();
          const now = pin.current(app.db);
          requireEvidence(now && digest(now) === original && pin.evidence === e
            && (!grant || grant.rows === e.host.rows && grant.bytes === e.host.bytes), "forbidden");
          // The producer revalidates the original basis on dispatch lookup.
          // A page has its own visibility and collection witnesses.
          if (!grant) requireEvidence(e.compare(now.basis).status === "current", "forbidden");
          live();
          return version;
        },
        revision: () => source,
        coverage: (ref, bounds, signal) => pin.coverage(structuredClone(ref), bounds, signal),
        release,
      };
    } catch (error) {
      release();
      throw error;
    }
  }, authority.cursorKey, played ? (auth, chat, signal) => {
    const { user } = auth;
    const lane = turns.authority;
    if (!lane || signal.aborted || app.builds.barred || !authenticated(app, auth)) return;
    const account = lane.current();
    const selected = authority.catalog(user, chat);
    if (!selected || !account || account.user !== user || selected.scope.chat !== chat
      || selected.scope.principal !== account.principal || selected.scope.generation !== account.generation
      || selected.scope.host !== account.host) return;
    const { scope, store, root } = selected;
    const seat = { user, chat, session: root };
    const writer = authority.writer(seat);
    const view = writer && playedView(app, scope, store, { auth });
    if (!view || signal.aborted || app.builds.barred || !authenticated(app, auth)
      || !same(account, lane.current()) || !same(selected, authority.catalog(user, chat))
      || writer !== authority.writer(seat)) return;
    return { message: view.message, items: view.rows.map(({ type, material: { source: { id, rev } } }) => ({ type, id, rev })) };
  } : undefined);
}
