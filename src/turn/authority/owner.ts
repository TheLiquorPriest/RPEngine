// §5.revisions. Preserve the original page press apart from the destination's
// current view. A tool argument, an account id or a copied scope is insufficient.
import { localScope } from "rp-harness";
import type { Control, OwnerCandidate, OwnerCommand, RunView, StandingSummary, TrustedScope } from "rp-harness/contract";
import type { App } from "../../app";
import type { CallAuth } from "../../app/routes";
import type { Store } from "../../store";
import { nonblank } from "../evidence/journal";
import { digest, requireEvidence, same } from "../evidence/scope";
import type { Run, Runs } from "../runs";
import type { Read } from "../panes/selection";
import type { Admission, Destination, Press, ReadTarget } from "./types";

export function authenticated(app: App, auth: CallAuth): boolean {
  const { user, credential } = auth;
  if (auth.listener !== "tcp" || auth.access !== "page" || !credential || user !== app.auth.owner || user !== app.config.lumiverse.user) return false;
  const { kind, hash, madeBy, until } = credential;
  return (kind === "web" || kind === "page") && !!madeBy && madeBy !== "mcp server"
    && app.auth.holdOf(hash) === until && !!app.db.query(
      "SELECT 1 FROM page_token WHERE user=? AND hash=? AND kind=? AND made_by=? AND expires IS ?"
    ).get(user, hash, kind, madeBy, until);
}

export function chatStamp(store: Store, scope: TrustedScope, intent?: string): string {
  requireEvidence(Object.hasOwn(scope, "chat"), "forbidden");
  if (scope.chat === undefined) return digest(null);
  const user = store.user(scope.user);
  const row = user.chat(scope.chat);
  const turn = scope.path.turn ? user.turn(scope.path.turn) : null;
  requireEvidence(row && row.deleted === null && (!scope.path.turn || turn?.chat === row.id), "forbidden");
  return digest([row, turn && intent !== undefined ? { ...turn, intent } : turn]);
}

export function sameScope(a: TrustedScope, b: TrustedScope): boolean {
  return Object.hasOwn(a, "chat") && Object.hasOwn(b, "chat") && same(a, b);
}

function page(facts: Admission, target: Destination) {
  const { scope, run, actor, agent } = facts;
  requireEvidence(!agent && actor === scope.principal && !facts.producer && target.chat === (scope.chat ?? null)
    && (target.chat !== null || target.kind === "talks" || nonblank(target.session))
    && (target.session === undefined || target.session === scope.session)
    && (target.turn === undefined || target.turn === scope.turn)
    && (target.run === undefined || target.run === run), "forbidden");
}

export function readDestination(facts: Admission, target: ReadTarget, read?: Read) {
  page(facts, target);
  if (read) {
    requireEvidence(target.kind === "pane" && same(target, read.target) && same(facts.use, read.facts.use)
      && facts.checkpoint === read.facts.checkpoint && facts.scope.generation === target.generation, "forbidden");
    return;
  }
  const { use, scope, run } = facts;
  requireEvidence((use.kind === "summary" || use.kind === "detail") && use.kind === target.depth
    && use.field === target.field && (use.kind === "detail" ? nonblank(use.field) : use.field === undefined)
    && target.operation === use.target.kind, "forbidden");
  const { kind, id, rev } = use.target;
  const { field, parts, generation } = target;
  const selected = kind === "talk-entry" ? scope.session : parts;
  requireEvidence(use.target.digest === digest([kind, id, rev, field ?? null, selected ?? null])
    && (target.rev === undefined || target.rev === rev), "stale");
  if (kind !== "talk-entry") requireEvidence(target.entry === undefined, "forbidden");
  if (kind !== "talk-entry" && !["stream", "trace-detail"].includes(kind))
    requireEvidence(field === undefined || field === "all" && kind !== "talk-head", "forbidden");
  if (target.kind === "talks") {
    requireEvidence(kind === "talk-heads" && id === scope.path.branch && rev === scope.path.epoch
      && target.id === (scope.chat ?? scope.user) && scope.session === facts.root
      && (generation === undefined || generation === scope.generation) && !parts && !scope.turn && !run, "forbidden");
  } else if (target.kind === "talk") {
    requireEvidence(target.id === scope.session && target.session === scope.session && !parts && !run && !scope.turn
      && (generation === undefined || generation === scope.generation)
      && (kind === "talk-entry" ? id === target.entry && target.rev === rev && field && generation
        : kind === "waits" ? id === scope.path.branch && rev === scope.generation && generation && target.depth === "summary"
        : (kind === "talk-head" || kind === "talk-page") && id === scope.session && rev === scope.generation), "forbidden");
  } else {
    requireEvidence(target.kind === "run" && id === run && id === target.id && rev === generation
      && (kind === "run-heads" && generation === scope.generation && !parts
        || kind === "trace-page" && !parts || kind === "trace-detail" && parts && !Array.isArray(parts)
          && parts.space === scope.path.space && field
        || kind === "stream" && Array.isArray(parts) && parts.length === 3 && nonblank(parts[0])
          && Number.isSafeInteger(parts[1]) && Number.isSafeInteger(parts[2]) && parts[1] >= 0 && parts[2] >= 0
          && (field === "text" || field === "thinking")), "forbidden");
  }
}

function destination(v: OwnerCommand, control: Control, generation: string) {
  if ("run" in v) requireEvidence(v.run === control.run, "stale");
  if ("turn" in v && v.turn !== undefined) requireEvidence(v.turn === control.turn, "stale");
  if ("target" in v) {
    requireEvidence(v.target.rev === control.expectedRev, "stale");
    if ("key" in v.target) {
      requireEvidence(nonblank(v.target.incarnation) && v.target.incarnation === control.sessionIncarnation, "stale");
      return v.target.key;
    }
    requireEvidence(v.target.generation === generation && v.target.run === (control.run ?? null), "stale");
    return "job" in v.target ? v.target.job : v.target.id;
  }
  if ("key" in v) {
    requireEvidence(nonblank(v.incarnation) && v.incarnation === control.sessionIncarnation, "stale");
    return v.key;
  }
  switch (v.kind) {
    case "stopTalk":
      requireEvidence(v.generation === generation && v.rev === control.expectedRev, "stale");
      return v.session;
    case "tell": return v.to;
    case "answer": return v.question;
    case "retry": case "runOn": return v.agent;
    case "pauseLane": case "letGoLane": case "stopLane": return v.lane;
    case "pauseTurn": case "letGoTurn": case "stopTurn": return v.turn;
    case "pause": case "letGo": case "say": return v.run;
  }
}

export function press(facts: Admission, target: Press, control: Control, variant: OwnerCommand) {
  page(facts, target);
  const { scope, use, run, incarnation } = facts;
  const { generation, path } = scope;
  requireEvidence(use.kind === "command" && use.action === variant.kind && nonblank(control.op) && use.op === control.op
    && use.target.kind === target.kind && use.target.id === target.id && target.id === destination(variant, control, generation)
    && (variant.kind !== "stopTalk" || variant.session === scope.session)
    && (variant.kind !== "tell" || !variant.session || variant.session === scope.session), "forbidden");
  requireEvidence(generation === target.generation && use.target.rev === target.rev && target.rev === control.expectedRev
    && control.epoch === path.epoch && control.turn === scope.turn && control.run === run
    && (variant.kind === "retry" || variant.kind === "runOn"
      ? !!path.attempt && !!control.attempt && /^[0-9a-f]{64}$/.test(control.attempt)
        && control.attempt === facts.live?.head.attempt
        && facts.live.head.members.filter(m => m.run === variant.run && m.agent.id === variant.agent).length === 1
      : control.attempt === path.attempt)
    && control.sessionIncarnation === incarnation, "stale");
  const intent = { space: path.space, kind: "command", id: control.op, rev: control.expectedRev, digest: digest([scope, control, variant]) };
  const owner = { ...scope, intent };
  const argsDigest = digest({ scope: owner, control, variant });
  requireEvidence(facts.commandDigest === argsDigest, "forbidden");
  return { scope: owner, control, variant, argsDigest } satisfies OwnerCandidate;
}

/** The route already authenticated the caller. Recheck its lifetime at
 * each read and immediately before handing a control to Harness. */
export function ownerPage(app: App, auth: CallAuth, user: string, signal: AbortSignal) {
  signal.throwIfAborted();
  requireEvidence(user === auth.user && authenticated(app, auth), "forbidden");
  requireEvidence(!app.builds.barred && !app.builds.stopping.aborted, "unavailable");
}

export function ownerScope({ user, session, chat, turn }: { user: string; session: string; chat?: string; turn?: string }) {
  requireEvidence(chat !== undefined || turn === undefined, "forbidden");
  return localScope("rpe", chat === undefined ? { user, session, chat } : { user, session, chat, turn });
}

export function turnAttempt(runs: Runs, view: RunView) {
  const { user, chat, session, turn } = view.scope;
  if (!turn || !chat || view.what !== "turn" && view.what !== "stretch") return;
  const active = runs.running(user, turn);
  const sessions = view.sessions.filter(s => s.key === active?.lead);
  if (view.what === "stretch" || sessions.length) {
    if (sessions.length !== 1 || !sessions[0].stretch.trim()
      || !view.agents.some(a => a.id === sessions[0].agent && a.key === sessions[0].key)) return;
  }
  if (active && active.user === user && active.chat === chat && active.session === session && active.turn === turn
    && active.traceRun === view.run && active.status === "running" && active.ended === null && !active.stop.signal.aborted)
    return active;
}

export function livePress(view: RunView, active?: Run) {
  const { generation, path } = ownerScope(view.scope);
  const { chat, turn } = view.scope;
  return { chat: chat ?? null, turn, run: view.run, generation: view.generation ?? generation,
    epoch: path.epoch, attempt: active?.id ?? path.attempt ?? (view.what === "job" ? view.generation ?? generation : undefined),
    rev: active ? digest([view, active.id, active.generation, active.finished, active.lead ?? null]) : view.rev ?? digest(view) };
}

export function idlePress(user: string, chat: string, view: StandingSummary, asOf: string) {
  const { path, generation } = ownerScope({ user, chat, session: view.session });
  // Stock owns the session stamps. The page generation also pins the
  // reader and selected path, neither of which the session can attest.
  return { chat, generation: digest([generation, asOf, view.key, view.session]), epoch: path.epoch,
    attempt: path.attempt, rev: view.rev, sessionIncarnation: view.incarnation };
}

export function ownerApproval(app: App, view: RunView, id: string, active?: Run) {
  const wait = view.waits?.find(w => !w.ended && w.run === view.run && w.reason.on === "approval" && w.reason.id === id);
  if (!wait?.agent || wait.reason.on !== "approval" || !same(wait.scope, view.scope)) return;
  const { user, chat, turn } = view.scope;
  const job = view.what === "job" ? view.run : undefined;
  const row = app.db.query<{ tool: string; args: string; lane: string; at: number }, (string | number | null)[]>(`
    SELECT tool,args,lane,asked AS at FROM approval WHERE user=? AND id=? AND chat=? AND turn IS ? AND job IS ?
      AND state='waiting' AND call=? AND octet_length(agent)+octet_length(args)<=?
      AND json_valid(agent) AND json_extract(agent,'$.id')=? AND json_valid(args)`)
    .get(user, id, chat ?? "", turn ?? null, job ?? null, wait.reason.call, app.config.live.boardReadBytes, wait.agent.id);
  if (!row) return;
  return { ...row, kind: "approval" as const, id, agent: wait.agent.id, call: wait.reason.call, job,
    text: row.tool, press: { ...livePress(view, active), rev: digest([view.run, id, wait.rev, row]) } };
}
