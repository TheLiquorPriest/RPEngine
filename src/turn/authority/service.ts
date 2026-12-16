// Service-wide ceilings and registrations. A page, tool or effect still
// needs its own live selection and approval under the installed writer.
import type { AuthorityLimits } from "rp-harness/contract";
import { SETTINGS } from "rp-harness/helpers";
import type { App } from "../../app/app";
import { digest, requireEvidence, same } from "../evidence/scope";
import type { Turns } from "../lane";
import { assistantRetention } from "../retention-creator";
import { installAssistantWork } from "../work/assistant";
import { globalConfig } from "../settings";
import { NO_SESSION } from "../turns";
import { previewReader, type PreviewReader, TALK_ROLE } from "./enrollment";
import type { AssistantParent } from "./original";
import { originalRecovery } from "./recovery";
import { installPlay } from "./lead-installed";
import { bindPlayed } from "./lead-receipt";
import { signedLive } from "./signed-live";
import type { Admission, AuthorityMount, Catalog } from "./types";

export function serviceLimits(app: App): AuthorityLimits {
  const global = globalConfig(app.paths.files, app.log);
  const { workers, live, server, database } = app.config;
  function setting(key: string) {
    const def = SETTINGS.find(s => s.key === key);
    requireEvidence(def, "unavailable");
    const value = global.value(def);
    requireEvidence(typeof value === "number" && Number.isSafeInteger(value) && value >= 0, "unavailable");
    return value;
  }
  const scan = workers.readSources;
  const rows = Math.min(live.boardReadRows, setting("tools.perCall"), scan);
  const bytes = Math.min(live.boardReadBytes, workers.readBytes, setting("tools.maxAnswerBytes"));
  // One bounded page per visited source. Work observers share the service's
  // follow budget. Do not poll the durable writer faster than its progress
  // signal or retry a delivery faster than its persistence interval.
  const minCheckMs = Math.max(database.sliceMs, setting("durable.progressMs"));
  const limits = {
    rows, bytes, scan, preview: Math.min(live.traceShownChars, bytes), chunk: Math.min(bytes, setting("durable.pageBytes")),
    nodes: Math.min(scan * rows, workers.readBytes), depth: scan, documentBytes: workers.readBytes,
    pieces: rows, observers: live.follows, graph: scan, inputBytes: Math.min(server.bodyBytes, workers.readBytes),
    minCheckMs, maxCheckMs: setting("calls.deferredWaitSeconds") * 1000,
    retryMs: Math.max(minCheckMs, setting("durable.persistWithinMs")),
  };
  requireEvidence(Object.values(limits).every(n => Number.isSafeInteger(n) && n > 0)
    && limits.minCheckMs <= limits.maxCheckMs, "unavailable");
  return limits;
}

type InstalledWork = AuthorityMount["work"] & { observeParent?(parent: AssistantParent): void };

export function installedAssistant(turns: () => Turns | null, work: InstalledWork) {
  requireEvidence(typeof work === "function", "unavailable");
  return assistantRetention((app, owner, lookup, birth) => {
    const limits = Object.freeze(serviceLimits(app));
    const observe = work.observeParent;
    const registered = () => work.observeParent === observe;
    let operation: Parameters<AuthorityMount["work"]>[0] | undefined;
    const bind: AuthorityMount["work"] = (get, ...ports) => {
      requireEvidence(!operation, "conflict");
      operation = get;
      return work(get, ...ports);
    };
    const observeParent = observe && ((parent: AssistantParent) => {
      observe.call(work, { ...parent, async task(call, checkpoint) {
        const op = operation?.();
        const held = parent.current();
        if (!op || !held || !op.current() || !same(op.facts.producer, held.producer) ||
          op.facts.enrollment?.authorization !== held.authorization ||
          op.facts.actor !== held.supervisor.principal || !same(op.facts.scope, held.original.request.scope)) return;
        const choice = await parent.task(call, checkpoint);
        if (choice && op.current() && parent.current()) return choice;
      } });
    });
    const lane = () => turns() ?? undefined;
    let installed: Pick<Turns["env"], "approvals" | "switches" | "work"> | undefined;
    // The registration follows installed operations, not a login, store
    // count or ephemeral writer. Effective definition, host tool and read
    // selection stamps belong to the individual signed enrollment.
    function registry(): Admission["registry"] {
      const at = lane();
      const authority = at?.authority;
      requireEvidence(registered() && at && authority && at.writes === app.writes && at.env.switches === app.switches &&
        at.env.approvals?.permission && at.env.work && app.auth.owner === owner.current()?.scope.user, "unavailable");
      const { approvals, switches, work } = at.env;
      installed ??= { approvals, switches, work };
      requireEvidence(installed.approvals === approvals && installed.switches === switches &&
        installed.work === work, "stale");
      const actions = [];
      if (authority.openThread && typeof at.talks.send === "function" && typeof authority.post === "function")
        actions.push("post");
      if (authority.closeIntent && at.harness.talks?.closeThread) actions.push("closeTalk");
      if (authority.steering && at.harness.talks?.stop) actions.push("stopTalk");
      const roles = actions.includes("post") ? [TALK_ROLE] : [];
      const assignments = work.assignments;
      if (observe && roles.length && assignments?.child && assignments.saved &&
        typeof assignments.member === "function" && typeof assignments.material === "function") {
        actions.push("start");
        roles.push("task");
      }
      const predicates = typeof authority.beatCount === "function" ? ["beatCount"] : [];
      return { rev: digest({ actions, roles, predicates }), actions, roles, predicates };
    }
    const policy = { limits: () => limits, registry };
    const installTasks = installAssistantWork(work, app, owner, birth, lane);
    const continuity = owner.continuity;
    return { ...policy, turns: lane, work: bind, live: signedLive(app, owner, lane, policy.limits), observeParent, installTasks, ...originalRecovery(app, lookup, policy),
      history(writer, store) {
        if (continuity && continuity === owner.continuity && lane()?.harness.talks?.backfill)
          return continuity.call(owner, writer, store);
      },
    };
  }, true, (app, owner, ports, select, publish) => {
    const installed = installPlay(app, owner, ports, select, publish, () => turns() ?? undefined);
    const issuer = installed.leadIssuer, play = issuer?.play;
    const threads = installed.threads, issued = threads?.issued;
    requireEvidence(issuer && play && threads && issued, "unavailable");
    const status = play.status;
    const candidates = new WeakMap<Catalog, PreviewReader>();
    // The signed choice attests the original page. Require a current
    // page of this installation as well. No Assistant audience is implied.
    bindPlayed(app, {
      eligible: at => candidates.get(at),
      page: auth => threads.issued === issued && issued.call(threads, auth),
      status(scope) {
        const lane = turns();
        if (lane?.playOwner === play && lane.env.durable === owner.durable
          && installed.leadIssuer === issuer && issuer.play === play && play.status === status)
          return status.call(play, scope);
      },
    }, installed.limits);
    // The thread need not exist at play time. Inspect the chat's effective
    // Talk configuration only for this one reservation. A subsequent send
    // must establish the same reader on its actual enrolled thread.
    return { ...installed, async hold(lookup, signal) {
      const lane = turns();
      if (lookup.kind !== "turn" || !lane || !lookup.scope.chat) return installed.hold(lookup, signal);
      const { address, scope: { user, chat } } = lookup;
      const candidate = await previewReader(lane, { user, chat, session: NO_SESSION }, installed.limits()).catch(() => undefined);
      if (candidate && candidate.agent.id !== address.scope.principal && !signal.aborted && turns() === lane)
        candidates.set(address, candidate);
      try { return await installed.hold(lookup, signal); }
      finally { candidates.delete(address); }
    } };
  });
}
