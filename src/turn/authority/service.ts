// Service-wide ceilings and registrations. A page, tool or effect still
// needs its own live selection and approval under the installed writer.
import type { AuthorityLimits } from "rp-harness/contract";
import { SETTINGS } from "rp-harness/helpers";
import type { App } from "../../app/app";
import { digest, requireEvidence } from "../evidence/scope";
import type { Turns } from "../lane";
import { assistantRetention } from "../retention-creator";
import { globalConfig } from "../settings";
import { TALK_ROLE } from "./enrollment";
import { originalRecovery } from "./recovery";
import type { Admission, AuthorityMount } from "./types";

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

export function installedAssistant(turns: () => Turns | null, work: AuthorityMount["work"]) {
  requireEvidence(typeof work === "function", "unavailable");
  return assistantRetention((app, owner, lookup) => {
    const limits = Object.freeze(serviceLimits(app));
    const lane = () => turns() ?? undefined;
    let installed: Pick<Turns["env"], "approvals" | "switches" | "work"> | undefined;
    // The registration follows installed operations, not a login, store
    // count or ephemeral writer. Effective definition, host tool and read
    // selection stamps belong to the individual signed enrollment.
    function registry(): Admission["registry"] {
      const at = lane();
      const authority = at?.authority;
      requireEvidence(at && authority && at.writes === app.writes && at.env.switches === app.switches &&
        at.env.approvals?.permission && at.env.work && app.auth.owner === owner.current()?.scope.user, "unavailable");
      const { approvals, switches, work } = at.env;
      installed ??= { approvals, switches, work };
      requireEvidence(installed.approvals === approvals && installed.switches === switches &&
        installed.work === work, "stale");
      const actions = [];
      if (authority.openThread && typeof at.talks.send === "function" && typeof authority.post === "function")
        actions.push("post");
      if (authority.closeIntent && at.harness.talks?.closeThread) actions.push("closeTalk");
      // Jobs activation does not register new Assistant commands.
      const roles = actions.includes("post") ? [TALK_ROLE] : [];
      const predicates = typeof authority.beatCount === "function" ? ["beatCount"] : [];
      return { rev: digest({ actions, roles, predicates }), actions, roles, predicates };
    }
    const policy = { limits: () => limits, registry };
    return { ...policy, turns: lane, work, ...originalRecovery(app, lookup, policy),
      live: {
        activation(scope, selector) {
          const account = owner.current();
          if (!account || app.builds.barred || account.scope.user !== scope.user
            || account.scope.generation !== scope.generation || account.scope.principal !== scope.principal) return;
          return { signal: app.builds.withdrawing, lifetime: digest([account.revision, scope.grant, selector ?? null]) };
        },
        // Harness enrolls every running root when Live is present. The
        // existing thread registration retains its own policy and commands.
        actor({ scope, agent, run }) {
          if (agent.job || scope.turn || agent.parent) return;
          const { user, chat, session, generation } = scope;
          return {
            member: () => ({ kind: "talk", id: agent.id, agent, scope: { user, chat, session }, generation, run }),
            observe: () => () => {}, retained: () => undefined,
          };
        },
      } };
  }, true);
}
