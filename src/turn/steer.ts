// §5.1. All page presses and separately mandated Assistant operations use
// the same selection and the same owner gate. Pi owns the final comparisons,
// hold reasons, wake and replay. Never retry a refusal through a positional API.
import type { CommandReceipt, CommandResult, Control, JobTarget, JobView, LiveCommand, OwnerCommand, OwnerScope, Ref, TrustedRunScope } from "rp-harness/contract";
import { RouteError } from "../app";
import type { SteerPress, SteerReply } from "../shared/steer";
import { JoinedTurnError } from "../store";
import { digest, EvidenceError, same } from "./evidence/scope";
import type { Turns } from "./lane";
import type { Destination, LaneCalls, SteerAction, SteerCall, SteerChoice, SteerSource } from "./steer-binding";

type Host = Turns & { authority?: LaneCalls; steering?: SteerSource };
type Scope = TrustedRunScope & OwnerScope;
type Variant = LiveCommand | Extract<OwnerCommand, { kind: "approval" }>;
type Plan = { target: Destination; control: Control; variant: Variant; lead?: boolean };

function check(value: unknown, code = "stale"): asserts value {
  if (!value) throw new RouteError(code === "forbidden" ? 403 : code === "unavailable" ? 503 : code === "invalid" ? 400 : 409, code);
}

async function guarded<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (error instanceof EvidenceError) check(false, error.code);
    if (error instanceof Error && error.message === "owner_unavailable") check(false, "unavailable");
    throw error;
  }
}

function page({ auth, user, signal }: SteerCall) {
  check(auth.user === user && auth.access === "page" && auth.listener === "tcp"
    && (auth.credential?.kind === "page" || auth.credential?.kind === "web") && !signal.aborted, "forbidden");
}

function plan(action: SteerAction, choice: SteerChoice, press: SteerPress): Plan {
  const { op, confirmTurn, ...p } = press;
  check(same(p, choice.observed));
  check([op, p.generation, p.rev, p.epoch, choice.session].every(v => v?.trim()), "invalid");
  if ("chat" in action) check(action.chat === p.chat);
  if ("turn" in action) check(action.turn === p.turn);
  if ("run" in action && action.run !== undefined) check(action.run === p.run);
  if (p.chat === null) check(!p.turn);
  const control: Control = { op, expectedRev: p.rev, epoch: p.epoch };
  if (p.run !== undefined) control.run = p.run;
  if (p.turn !== undefined) control.turn = p.turn;
  if (p.attempt !== undefined) control.attempt = p.attempt;
  if (p.sessionIncarnation !== undefined) control.sessionIncarnation = p.sessionIncarnation;
  const send = (kind: string, id: string, variant: Variant): Plan => {
    check(id.trim(), "invalid");
    return { control, variant, target: { kind, id, chat: p.chat, session: choice.session,
      ...(p.run !== undefined && { run: p.run }), ...(p.turn !== undefined && { turn: p.turn }),
      generation: p.generation, rev: p.rev } };
  };
  const live = choice.live;
  if (live) check(live.scope.user === choice.user && (live.scope.chat ?? null) === p.chat
    && live.scope.session === choice.session && live.run === p.run && live.generation === p.generation
    && live.scope.turn === p.turn);
  const jobTarget = (job: string): JobTarget => ({ job, rev: p.rev, generation: p.generation, run: p.run ?? null });
  const stopLead = () => {
    check(p.turn && p.chat && p.run && confirmTurn === p.turn, "turn_confirmation");
    return send("turn", p.turn, { kind: "stopTurn", turn: p.turn });
  };
  if (confirmTurn !== undefined) check(["stopSession", "stopStretch", "stopTurn", "stopLane"].includes(action.kind), "invalid");
  if (action.kind === "stopSession" || action.kind === "stopStretch" || action.kind === "stopLane") {
    check(choice.leads, "unavailable");
    if (choice.leads.length) {
      const [lead] = choice.leads;
      check(choice.leads.length === 1 && lead.turn === p.turn && lead.run === p.run, "turn_confirmation");
      if ("key" in action) {
        check(p.sessionIncarnation && choice.lead?.standing && choice.lead.key === action.key);
        return stopLead();
      }
      check(confirmTurn === lead.turn, "turn_confirmation");
      return { ...send("lane", action.lane, { kind: "stopLane", lane: action.lane }), lead: true };
    } else check(confirmTurn === undefined);
  }
  switch (action.kind) {
    case "pauseTurn": case "letGoTurn":
      return send("turn", action.turn, { kind: action.kind, turn: action.turn });
    case "sayTurn": {
      const lead = choice.lead;
      check(lead && lead.key.trim() && action.text.trim());
      if (!lead.standing) {
        check(p.run && live?.what === "turn");
        return send("run", p.run, { kind: "say", run: p.run, text: action.text });
      }
      check(p.sessionIncarnation);
      return send("session", "@" + lead.key, { kind: "tell", turn: action.turn, to: "@" + lead.key, text: action.text, urgent: true, wake: true });
    }
    case "tell": {
      const recipient = choice.recipient;
      check(recipient && recipient.address === action.to && recipient.to !== "@player" && action.to !== "@player" && action.text.trim());
      const standing = action.to.startsWith("@");
      check(standing ? recipient.to.startsWith("@") && p.sessionIncarnation : !recipient.to.startsWith("@"));
      if (!standing) {
        let window = action.to;
        try {
          if (window.startsWith("#")) window = decodeURIComponent(window.slice(1));
        } catch { throw new RouteError(400, "invalid"); }
        check(window === recipient.to);
      }
      return send(standing ? "session" : "window", recipient.to, {
        kind: "tell", to: recipient.to, text: action.text, session: choice.session,
        ...(p.turn !== undefined && { turn: p.turn }),
        ...(action.urgent !== undefined && { urgent: action.urgent }),
        ...(action.wake !== undefined && { wake: action.wake }),
      });
    }
    case "pauseLane": case "letGoLane": case "stopLane":
      return send("lane", action.lane, { kind: action.kind, lane: action.lane });
    case "pauseSession": case "letGoSession": case "stopSession": case "stopStretch":
      check(p.chat && p.sessionIncarnation);
      if (action.kind === "stopStretch") check(live?.what === "stretch" && live.sessions.some(s => s.key === action.key));
      return send("session", action.key, { kind: action.kind === "stopStretch" ? "stopSession" : action.kind,
        key: action.key, incarnation: p.sessionIncarnation });
    case "pause": case "letGo":
      check(live && live.rev === p.rev);
      return send("run", action.run, { kind: action.kind, run: action.run });
    case "stopTurn":
      check(live?.what === "turn" || (live?.what === "stretch" && choice.leads?.length === 1
        && choice.leads[0].turn === p.turn && choice.leads[0].run === p.run));
      return stopLead();
    case "stopTalk":
      check(action.session === choice.session && live?.what === "talk");
      return send("talk", action.session, { kind: "stopTalk", session: action.session, run: action.run, generation: p.generation, rev: p.rev });
    case "retry": case "runOn":
      check(p.attempt && live && live.agents.filter(a => a.id === action.agent).length === 1);
      if (action.kind === "runOn") {
        const { connection, model, effort } = action.on;
        check([connection, model, effort].some(v => v !== undefined) && Object.values(action.on).every(v => v?.trim()), "invalid");
      }
      return send("agent", action.agent, action);
    case "answer": {
      const asks = live?.asking?.filter(q => q.id === action.question);
      check(asks?.length === 1 && asks[0].state === "open" && asks[0].run === action.run
        && asks[0].agent.id === action.agent && asks[0].call === action.call && asks[0].rev === p.rev);
      return send("player", action.question, action);
    }
    case "approval": {
      const t = choice.approval;
      check(t && t.id === action.id && t.generation === p.generation && t.run === p.run && t.rev === p.rev);
      return send("approval", t.id, { kind: "approval", target: t, answer: action.answer });
    }
    case "cancelJob": case "pauseJob": case "letGoJob": case "holdJob":
      check(!live || live.what === "job");
      if (action.run) check(live?.what === "job");
      return send("job", action.job, { kind: action.kind === "holdJob" ? "pauseJob" : action.kind, target: jobTarget(action.job) });
    case "answerJob": {
      const target = choice.threshold;
      check(target && p.run && same(target, { ...jobTarget(action.job), question: target.question, questionRev: target.questionRev }));
      check(action.question === target.question && action.questionRev === target.questionRev);
      return send("job", action.job, { kind: "answerJob", target, answer: action.answer });
    }
    case "sayJob":
      check(live?.what === "job" && p.run);
      return send("run", p.run, { kind: "say", run: p.run, text: action.text });
  }
}

// Check current domain identity on a new press. H checks again under its
// writer. A duplicate must instead reach the original receipt after settlement.
async function current(turns: Turns, scope: Scope, action: SteerAction, { target, control, variant, lead }: Plan, signal: AbortSignal) {
  if (variant.kind === "approval" && action.kind === "approval") {
    const t = variant.target;
    const row = turns.store.db.query<{ chat: string; turn: string | null; job: string | null; call: string; tool: string; lane: string; agent: string }, [string, string]>(
      "SELECT chat,turn,job,call,tool,lane,json_extract(agent,'$.id') AS agent FROM approval WHERE user=? AND id=? AND state='waiting'",
    ).get(scope.user, t.id);
    check(row && row.chat === (scope.chat ?? "") && row.turn === (scope.turn ?? null)
      && row.job === ("job" in action ? action.job : null)
      && row.agent === t.agent && row.call === t.callId && row.tool === t.tool && row.lane === t.lane);
  }
  if ("job" in action) {
    const job = await turns.harness.jobs.get(scope.user, action.job);
    check(job && job.id === action.job && job.scope.user === scope.user && job.scope.chat === scope.chat
      && job.scope.session === scope.session && job.scope.turn === scope.turn);
    if (action.kind === "holdJob") check(job.state === "queued");
    if (action.kind === "pauseJob") check(job.state === "running" || job.state === "asking");
    if (variant.kind === "answerJob") check(job.state === "asking" && same(job.asks?.target, variant.target));
    else if (variant.kind === "cancelJob" || variant.kind === "pauseJob" || variant.kind === "letGoJob")
      check(same(job.target, variant.target));
    else check(job.target?.generation === scope.generation && job.target.run === control.run);
  }
  if (variant.kind === "stopTalk") {
    const talks = turns.harness.talks;
    check(talks?.head, "unavailable");
    const head = await talks.head(scope, { signal });
    check(!("unavailable" in head) && head.view.session === scope.session && head.view.chat === scope.chat
      && head.rev === variant.rev && head.stoppable?.generation === scope.generation && head.stoppable.run === variant.run);
  }
  if (target.kind === "session" || (variant.kind === "stopTurn" && "key" in action)) {
    const sessions = turns.harness.sessions;
    check(sessions.incarnation, "unavailable");
    check(scope.chat !== undefined && control.sessionIncarnation
      && await sessions.incarnation(scope, "key" in action ? action.key : target.id.slice(1)) === control.sessionIncarnation);
  }
  if (variant.kind === "stopTurn" || lead) {
    check(scope.turn && control.run && exactLead(turns, scope, control.run));
    if ("key" in action) check(turns.runs.running(scope.user, scope.turn)?.lead === action.key);
  }
}

function exactLead(turns: Turns, scope: TrustedRunScope, run: string) {
  if (!scope.turn) return false;
  const active = turns.runs.running(scope.user, scope.turn);
  return active && active.chat === scope.chat && active.session === scope.session && active.traceRun === run;
}

/** Destination of a claimed turn Stop. Called by the stop writer after H
 * commits the event, once, never on receipt lookup. The lane captures this
 * very run before its first await and cancels the adapter generation first. */
export function stopSteeredTurn(turns: Turns, scope: Scope, control: Control, current: () => boolean) {
  check(scope.turn && scope.turn === control.turn && scope.path.turn === control.turn && scope.intent.id === control.op
    && scope.path.epoch === control.epoch && scope.path.attempt === control.attempt
    && control.run && current() && exactLead(turns, scope, control.run));
  return turns.lane.stop(scope.user, scope.turn);
}

function outcome(receipt: CommandReceipt, value: CommandResult["value"]): SteerReply {
  if (receipt.state !== "effective") return { receipt };
  if (receipt.requested === "tell") {
    check(value === "at-work" || value === "inbox" || value === "woken" || value === "window" || value === false);
    return { receipt, became: value || null, done: !!value };
  }
  if (receipt.requested === "retry") {
    check(value === "now" || value === "again" || value === null);
    return { receipt, did: value };
  }
  if (typeof value === "boolean") return { receipt, done: value };
  check(value && typeof value === "object" && ("target" in value || "refused" in value));
  return { receipt, done: "target" in value };
}

export function steerOps(turns: Host) {
  async function execute(call: SteerCall, input: SteerAction, original?: SteerPress, showJob?: (view: JobView) => void): Promise<SteerReply> {
    page(call);
    const { authority, steering, harness } = turns;
    const action = structuredClone(input);
    const pressed = structuredClone(original);
    if ("turn" in action) {
      const row = turns.store.user(call.user).turn(action.turn);
      if (!row || row.chat !== action.chat) throw new RouteError(404, "missing");
      if (row.joined !== null) throw new JoinedTurnError(action.turn, row.joined);
    }
    check(authority && steering, "unavailable");
    const op = pressed?.op ?? crypto.randomUUID();
    const choice = await steering.choice({ user: call.user, auth: call.auth, signal: call.signal }, action, op, pressed);
    check(choice !== "ambiguous", "ambiguous");
    if (!choice) throw new RouteError(404, "missing");
    check(choice.user === call.user, "forbidden");
    const press = pressed ?? { ...choice.observed, op };
    if (action.kind === "answerJob" && !pressed && choice.threshold) {
      check(!action.question && !action.questionRev, "invalid");
      action.question = choice.threshold.question;
      action.questionRev = choice.threshold.questionRev;
    }
    const planned = plan(action, choice, press);
    const { target, control, variant } = planned;
    page(call);
    return authority.command(call.auth, target, control, variant, call.signal, async scope => {
      check(scope.user === call.user && scope.intent.id === control.op && (scope.chat ?? null) === target.chat && scope.session === target.session
        && scope.generation === target.generation && scope.turn === target.turn && scope.path.epoch === control.epoch
        && scope.path.turn === control.turn && scope.path.attempt === control.attempt, "forbidden");
      const { live, approvals } = harness;
      check(live.receipt && live.command, "unavailable");
      const expected = digest({ scope, control, variant });
      const verify = (r: CommandReceipt) => {
        check(r.op === control.op && r.requested === variant.kind && r.generation === scope.generation
          && r.argsDigest === expected && (r.state === "refused" || r.observed === control.expectedRev), "conflict");
      };
      const prior = await live.receipt(scope, control.op);
      if (prior) {
        verify(prior);
        if (prior.state !== "effective") return { receipt: prior };
      } else await current(turns, scope, action, planned, call.signal);
      page(call);
      if (variant.kind === "approval") {
        check(approvals.decide, "unavailable");
        const { receipt, delivery } = await approvals.decide(scope, control, variant.target, variant.answer);
        verify(receipt);
        return receipt.state === "effective" ? { receipt, answered: delivery.answered }
          : !delivery.answered && delivery.why === "settled" ? { receipt, settled: true } : { receipt };
      }
      const result = await live.command(scope, control, variant);
      verify(result.receipt);
      const reply = outcome(result.receipt, result.value);
      if (showJob && "job" in action && reply.done && !call.signal.aborted) {
        const job = await harness.jobs.get(scope.user, action.job);
        if (job && job.id === action.job && job.scope.user === scope.user && job.scope.chat === scope.chat
          && job.scope.session === scope.session && job.scope.turn === scope.turn && job.target?.generation === scope.generation) showJob(job);
      }
      return reply;
    });
  }

  return {
    page: (call: SteerCall, action: SteerAction, press?: SteerPress) => guarded(() => execute(call, action, press)),
    job(call: SteerCall, action: Extract<SteerAction, { job: string }>, press?: SteerPress) {
      return guarded(async () => {
        let job: JobView | undefined;
        const reply = await execute(call, action, press, view => { job = view; });
        return { ...reply, job };
      });
    },
    assistant(user: string, mandate: Ref, action: SteerAction, press: SteerPress) {
      return guarded(async () => {
        check(mandate && turns.steering && press, "forbidden");
        const input = structuredClone({ action, press });
        const call = await turns.steering.mandate(user, mandate, input.action, input.press);
        check(call && call.user === user, "forbidden");
        return execute(call, input.action, input.press);
      });
    },
    receipt(call: SteerCall, op: string) {
      return guarded(async () => {
        page(call);
        const { authority, steering } = turns;
        check(steering && authority, "unavailable");
        const original = await steering.original({ user: call.user, auth: call.auth, signal: call.signal }, op);
        if (!original) throw new RouteError(404, "missing");
        const { target, control, variant } = structuredClone(original);
        check(control.op === op, "conflict");
        page(call);
        return authority.command(call.auth, target, control, variant, call.signal, async scope => {
          check(scope.user === call.user && scope.intent.id === op && scope.generation === target.generation, "forbidden");
          page(call);
          const live = turns.harness.live;
          check(live.receipt, "unavailable");
          const receipt = await live.receipt(scope, op);
          if (!receipt) throw new RouteError(404, "missing");
          check(receipt.op === op && receipt.generation === scope.generation && receipt.requested === variant.kind
            && receipt.argsDigest === digest({ scope, control, variant }), "conflict");
          return { receipt };
        });
      });
    },
  };
}

// The existing tool callers supply no proof until they adopt an explicit
// mandate. An omitted context must never become a page press.
export type SteerContext = { call: SteerCall; press?: SteerPress } | { mandate: Ref; press: SteerPress };
export function relaySteer(turns: Turns, user: string, action: SteerAction, context?: SteerContext) {
  check(context, "forbidden");
  const service = steerOps(turns);
  if ("mandate" in context) return service.assistant(user, context.mandate, action, context.press);
  check(context.call.user === user, "forbidden");
  return service.page(context.call, action, context.press);
}
