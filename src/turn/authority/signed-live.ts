// An enrollment owns the member. Only Stock observing that same producer
// under the held operation publishes it to the signed Assistant board.
import { randomUUID } from "node:crypto";
import type { AuthorityLimits, LiveSelection, TrustedScope } from "rp-harness/contract";
import type { App } from "../../app";
import { boardGroup } from "../board/active";
import { digest, requireEvidence, same } from "../evidence/scope";
import type { Turns } from "../lane";
import type { RetentionOwner } from "../retention-issuer";
import type { JobObserver, LiveInputs, ObserveTalk, TalkActor } from "./types";

export function signedLive(app: App, owner: RetentionOwner, turns: () => Turns | undefined,
  limits: () => AuthorityLimits): LiveInputs {
  let read: ObserveTalk | undefined;
  let jobs: JobObserver | undefined;
  let signal: AbortSignal | undefined;
  const observed = new Map<string, { writer: string; store: string; actor: TalkActor }>();
  const revisions = new Map<string, { count: number; rev: string }>();

  function account(scope: TrustedScope) {
    if (!signal || signal.aborted || app.builds.barred || app.auth.owner !== scope.user) return;
    const held = owner.current();
    if (held && held.scope.host === scope.host && held.scope.principal === scope.principal
      && held.scope.user === scope.user && held.scope.generation === scope.generation
      && same(held.scope, turns()?.authority?.current())) return held;
  }

  return {
    observeTalk(active, stop, jobBoard) {
      requireEvidence(!read, "conflict");
      read = active;
      jobs = jobBoard;
      signal = AbortSignal.any([stop, app.builds.withdrawing, app.builds.stopping]);
      signal.addEventListener("abort", () => {
        observed.clear();
        revisions.clear();
      }, { once: true });
      return scope => revisions.get(boardGroup(scope))?.count ?? 0;
    },
    activation(scope, selector) {
      if (!signal || signal.aborted || app.builds.barred || scope.user !== app.auth.owner) return;
      if (selector?.kind === "lane") {
        const actor = selector.chat === scope.chat && jobs?.lane(scope, selector.id);
        if (!actor) return;
        return { signal, lifetime: digest([scope.grant, selector, actor]) };
      }
      if (selector && (selector.kind !== "run" && selector.kind !== "job" || selector.generation !== scope.generation
        || selector.kind === "job" && !jobs)) return;
      // source.activation has re-resolved the signed seat and path. Bind
      // the address, never the credential or an individual command intent.
      return { signal, lifetime: digest([scope.host, scope.generation, scope.grant, selector ?? null]) };
    },
    actor({ scope, writer, store, root, agent, run }, lead) {
      const { user, chat, session, generation } = scope;
      const original = account(scope);
      const birth = owner.continuity?.(writer, store);
      if (!original || !birth || lead || scope.turn || root !== session || agent.job || agent.key || agent.parent) return;
      const member: LiveSelection = { id: randomUUID(), kind: "talk", run, agent, scope: { user, chat, session }, generation };
      const group = boardGroup(scope);
      let retired = false;
      // The enclosing retained actor checks its original and account on
      // every member read. Recheck the birth at attachment as well.
      const current = () => !retired && signal && !signal.aborted && !app.builds.barred;
      return {
        member: () => current() ? structuredClone(member) : undefined,
        observe(_, custody) {
          const actor = { member, custody };
          requireEvidence(current() && same(original, account(scope)) && owner.continuity?.(writer, store) === birth
            && custody.actor === agent.id && custody.origin.talk === session
            && custody.origin.run === run && same(custody.basis.scope, scope.path)
            && !observed.has(member.id) && same(read?.(scope, run), actor), "stale");
          // Exceeding the observation budget leaves the cut incomplete.
          // It must not stop the underlying producer or evict a live peer.
          if (observed.size >= limits().scan) return () => { retired = true; };
          observed.set(member.id, { actor, writer, store });
          revisions.set(group, { count: (revisions.get(group)?.count ?? 0) + 1, rev: randomUUID() });
          return () => {
            retired = true;
            if (!observed.delete(member.id)) return;
            const left = revisions.get(group)!.count - 1;
            if (left) revisions.set(group, { count: left, rev: randomUUID() });
            else revisions.delete(group);
          };
        },
        // originalAuthority alone resolves signed Stop approvals.
        retained: () => undefined,
      };
    },
    board(catalog, budget) {
      const original = account(catalog);
      const ceiling = limits();
      if (!original || budget.signal.aborted || budget.rows > Math.min(ceiling.rows, ceiling.scan)
        || budget.bytes > ceiling.bytes) return;
      const group = boardGroup(catalog);
      const at = revisions.get(group);
      const cut = jobs?.board(catalog, budget);
      const rev = digest([original.revision, group, at?.rev ?? null, cut?.rev ?? null]);
      const pins: (() => boolean)[] = [];
      const current = () => !budget.signal.aborted && at === revisions.get(group)
        && (!cut || cut.current()) && same(original, account(catalog)) && pins.every(valid => valid());
      return {
        rev, current, jobs: cut?.jobs, waitingRev: rev,
        async read(scope, run, stop) {
          stop.throwIfAborted();
          requireEvidence(current() && boardGroup(scope) === group && pins.length < budget.rows, "stale");
          const live = read?.(scope, run);
          const found = live && observed.get(live.member.id);
          if (!live) {
            const view = await cut?.read(scope, run, stop);
            if (view?.waiting) return { ...view, waiting: { ...view.waiting, rev } };
            return;
          }
          if (!found || !same(live, found.actor)) return;
          const { writer, store } = found;
          pins.push(() => observed.get(live.member.id) === found && same(read?.(scope, run), live));
          return { scope, writer, store, run, state: "active", members: [live.member], complete: true, signedTalk: true };
        },
      };
    },
  };
}
