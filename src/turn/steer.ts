// §5.1. All page presses and separately mandated Assistant operations use
// the same selection and the same owner gate. Pi owns the final comparisons,
// hold reasons, wake and replay. Never retry a refusal through a positional API.
import type { Database } from "bun:sqlite";
import type { ApprovalTarget, CommandReceipt, CommandResult, Control, JobTarget, JobView, LiveCommand, OwnerCommand, OwnerScope, Ref, TrustedRunScope } from "rp-harness/contract";
import { idlePress, livePress, ownerApproval, ownerPage, ownerScope, turnAttempt } from "./authority/owner";
import { ownerCut, ownerSelection } from "./board/selection";
import { RouteError } from "../app";
import type { SteerPress, SteerReply } from "../shared/steer";
import { JoinedTurnError } from "../store";
import { digest, EvidenceError, same } from "./evidence/scope";
import type { Turns } from "./lane";
import { jobPoint } from "./job-record";
import type { Destination, SteerAction, SteerCall, SteerChoice } from "./steer-binding";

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

export function steerPlan(action: SteerAction, choice: SteerChoice, press: SteerPress): Plan {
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
      check(action.session === choice.session && (!live || live.what === "talk" && live.rev === p.rev));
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

export function waitingApproval(db: Database, scope: TrustedRunScope, action: Extract<SteerAction, { kind: "approval" }>,
  t: ApprovalTarget, bytes: number) {
  const row = db.query<{ args: string }, (string | number | null)[]>(
    `SELECT args FROM approval WHERE user=? AND id=? AND chat=? AND turn IS ? AND job IS ?
      AND state='waiting' AND call=? AND tool=? AND lane=? AND octet_length(args)+octet_length(agent)<=?
      AND json_valid(agent) AND json_extract(agent,'$.id')=? AND json_valid(args)`
  ).get(scope.user, t.id, scope.chat ?? "", scope.turn ?? null, "job" in action ? action.job : null,
    t.callId, t.tool, t.lane, bytes, t.agent);
  return row && t.argsDigest === digest(JSON.parse(row.args));
}

// Check current domain identity on a new press. H checks again under its
// writer. A duplicate must instead reach the original receipt after settlement.
async function current(turns: Turns, scope: Scope, action: SteerAction, { control, variant, lead }: Plan, choice: SteerChoice) {
  if (variant.kind === "approval" && action.kind === "approval") {
    const bytes = "job" in action ? turns.authority?.jobReadLimits().bytes : undefined;
    check(choice.bytes && waitingApproval(turns.store.db, scope, action, variant.target, Math.min(choice.bytes, bytes ?? choice.bytes)));
    if ("job" in action) return; // The waiting cut pins the committed job under the decision writer.
  }
  if ("job" in action) {
    const job = await turns.harness.jobs.get(scope.user, action.job);
    check(job && job.id === action.job && job.scope.user === scope.user && job.scope.chat === scope.chat
      && job.scope.session === scope.session && job.scope.turn === scope.turn);
    check(["queued", "held", "running", "asking"].includes(job.state));
    if (choice.jobStamp) check(choice.jobStamp === digest(job));
    if (action.kind === "holdJob") check(job.state === "queued");
    if (action.kind === "pauseJob") check(job.state === "running" || job.state === "asking");
    if (variant.kind === "answerJob") {
      const { question, questionRev, ...jobTarget } = variant.target;
      check(job.state === "asking" && same(job.target, jobTarget) && same(job.asks?.target, variant.target));
    }
    else if (variant.kind === "cancelJob") check(same(job.target, variant.target));
    else if (variant.kind === "pauseJob" || variant.kind === "letGoJob")
      check(same(job.target ?? choice.job, variant.target));
    else check((job.target ?? choice.job)?.generation === scope.generation && (job.target ?? choice.job)?.run === control.run);
  }
  if (variant.kind === "stopTurn" || lead) return captureLead(turns, scope, action, control, choice.adapterGeneration);
}

// Keep the R generation and the actual adapter instance pinned. Harness
// invokes this only after reserving the event, before any runner stop.
export function captureLead(turns: Turns, scope: Scope, action: SteerAction, control: Control, generation?: string) {
  const { turn, user } = scope;
  const { run } = control;
  check(turn && run && generation && scope.path.turn === turn && control.turn === turn && scope.intent.id === control.op
    && scope.path.epoch === control.epoch && scope.path.attempt === control.attempt);
  const active = turns.runs.running(user, turn);
  check(active && active.chat === scope.chat && active.session === scope.session && active.traceRun === run
    && active.generation === generation && active.finished === null && !active.stop.signal.aborted);
  if ("key" in action) check(active.lead === action.key);
  const adapter = turns.lane;
  const stop = adapter.stopAdapter;
  const exact = () => turns.lane === adapter && adapter.stopAdapter === stop
    && turns.runs.running(user, turn) === active && active.traceRun === run
    && active.generation === generation && active.session === scope.session && active.chat === scope.chat
    && active.turn === turn && active.user === user && (!("key" in action) || active.lead === action.key);
  return async (current: () => boolean) => {
    if (!current() || !exact() || active.finished !== null || active.stop.signal.aborted) return false;
    const stopped = await stop.call(adapter, user, turn, run);
    return stopped === true && current() && exact();
  };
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

export function steerOps(turns: Turns) {
  async function execute(call: SteerCall, input: SteerAction, original?: SteerPress, showJob?: (view: JobView) => void, mandate?: Ref): Promise<SteerReply> {
    page(call);
    const { authority, harness } = turns;
    const steering = authority?.steering;
    const action = structuredClone(input);
    const pressed = structuredClone(original);
    if ("turn" in action) {
      const row = turns.store.user(call.user).turn(action.turn);
      if (!row || row.chat !== action.chat) throw new RouteError(404, "missing");
      if (row.joined !== null) throw new JoinedTurnError(action.turn, row.joined);
    }
    if (!authority) return ownerControl(turns, call, action, pressed, showJob);
    check(steering, "unavailable");
    const op = pressed?.op ?? crypto.randomUUID();
    const choice = await steering.choice({ user: call.user, auth: call.auth, signal: call.signal }, action, op, pressed, mandate);
    check(choice !== "ambiguous", "ambiguous");
    if (!choice) throw new RouteError(404, "missing");
    check(choice.user === call.user, "forbidden");
    const press = pressed ?? { ...choice.observed, op };
    if (action.kind === "answerJob" && !pressed && choice.threshold) {
      check(!action.question && !action.questionRev, "invalid");
      action.question = choice.threshold.question;
      action.questionRev = choice.threshold.questionRev;
    }
    const planned = steerPlan(action, choice, press);
    const { target, control, variant } = planned;
    page(call);
    return authority.command(call.auth, target, control, variant, call.signal, async (scope, bindStop) => {
      check(scope.user === call.user && scope.intent.id === control.op && (scope.chat ?? null) === target.chat && scope.session === target.session
        && scope.generation === target.generation && scope.turn === target.turn && scope.path.epoch === control.epoch
        && scope.path.turn === control.turn && (variant.kind === "retry" || variant.kind === "runOn" || scope.path.attempt === control.attempt), "forbidden");
      const { live, approvals } = harness;
      check(live.receipt && live.command, "unavailable");
      const expected = digest({ scope, control, variant });
      const verify = (r: CommandReceipt) => {
        check(r.op === control.op && r.requested === variant.kind && r.generation === scope.generation
          && r.argsDigest === expected && r.observed === control.expectedRev
          && (r.target === target.id || r.state === "refused" && !r.target), "conflict");
      };
      const prior = await live.receipt(scope, control.op);
      if (prior) {
        verify(prior);
        // Job delivery and the Pi receipt have separate writers. Only a
        // matching command can reconcile a committed transition on replay.
        const reconcile = prior.state === "pending" && (variant.kind === "answerJob" || variant.kind === "cancelJob");
        if (prior.state !== "effective" && !reconcile) return { receipt: prior };
      } else {
        const cancel = await current(turns, scope, action, planned, choice);
        if (action.kind === "approval" && "job" in action) await authority.jobApproval(call, action.job);
        if (cancel) bindStop(current => cancel(() => !call.signal.aborted && current()));
      }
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
          && job.scope.session === scope.session && job.scope.turn === scope.turn && (job.target?.generation === scope.generation
            || choice.job?.generation === scope.generation && choice.jobStamp === digest(job))) showJob(job);
      }
      return reply;
    }, choice.witness);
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
    tool(user: string, signal: AbortSignal, action: SteerAction, press?: SteerPress) {
      return guarded(async () => {
        check(!turns.authority, "forbidden");
        return ownerControl(turns, { user, signal }, structuredClone(action), structuredClone(press));
      });
    },
    assistant(user: string, mandate: Ref, action: SteerAction, press: SteerPress) {
      return guarded(async () => {
        const steering = turns.authority?.steering;
        check(mandate && steering && press, "forbidden");
        const input = structuredClone({ action, press, mandate });
        const call = await steering.mandate(user, input.mandate, input.action, input.press);
        check(call && call.user === user, "forbidden");
        return execute(call, input.action, input.press, undefined, input.mandate);
      });
    },
    receipt(call: SteerCall, op: string) {
      return guarded(async () => {
        page(call);
        const { authority } = turns;
        const steering = authority?.steering;
        if (!authority) {
          ownerPage(turns.app, call.auth, call.user, call.signal);
          const prior = recorded(turns, call.user, op);
          if (!prior) throw new RouteError(404, "missing");
          return { receipt: prior.receipt };
        }
        check(steering, "unavailable");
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
            && receipt.observed === control.expectedRev && (receipt.target === target.id || receipt.state === "refused" && !receipt.target)
            && receipt.argsDigest === digest({ scope, control, variant }), "conflict");
          return { receipt };
        }, original.witness);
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

export function recorded(turns: Turns, user: string, op: string): SteerReply | undefined {
  const prior = turns.store.db.query<{ value: string }, [string, string]>(
    "SELECT value FROM kv WHERE user=? AND key=?").get(user, "turn.control." + op);
  if (prior) return JSON.parse(prior.value);
}

// Positional Harness controls have no receipt argument. Reserve the page's
// operation before dispatch so a lost response cannot repeat an effect.
async function ownerControl(turns: Turns, call: Pick<SteerCall, "user" | "signal"> & Partial<Pick<SteerCall, "auth">>, a: SteerAction, p?: SteerPress, showJob?: (view: JobView) => void): Promise<SteerReply> {
  const { user, auth, signal } = call;
  const { app, harness: { live, jobs, talks } } = turns;
  const checkPage = () => {
    if (auth) return ownerPage(app, auth, user, signal);
    signal.throwIfAborted();
    check(user === app.auth.owner && user === app.config.lumiverse.user, "forbidden");
    check(!app.builds.barred && !app.builds.stopping.aborted, "unavailable");
  };
  checkPage();
  const op = p?.op ?? crypto.randomUUID();
  const argsDigest = digest([user, a, p ?? null]);
  const prior = recorded(turns, user, op);
  if (prior) {
    check(prior.receipt.argsDigest === argsDigest, "conflict");
    return prior;
  }
  const point = "job" in a && p ? jobPoint(turns.store, user, a.job, app.config.live.boardReadBytes) : undefined;
  const job = "job" in a ? await jobs.get(user, a.job) : undefined;
  if ("job" in a && (!job || job.id !== a.job || job.scope.user !== user)) throw new RouteError(404, "missing");
  let to = a.kind === "tell" ? a.to : "";
  if (to.startsWith("#")) {
    try { to = decodeURIComponent(to.slice(1)); } catch { check(false, "invalid"); }
  }
  const key = "key" in a ? a.key : to.startsWith("@") ? to.slice(1) : undefined;
  if (key !== undefined) check(key.trim() && key !== "player", "invalid");
  const running = live.running(user).filter(v => v.scope.user === user);
  const named = "chat" in a && key && running.find(v => v.scope.chat === a.chat && v.sessions.some(s => s.key === key));
  const run = ("run" in a && a.run) || job?.id || p?.run || (named && named.run) ||
    ("turn" in a && turns.runs.running(user, a.turn)?.traceRun) || undefined;
  const view = run ? running.find(v => v.run === run) : undefined;
  const chat = "chat" in a ? a.chat : job?.scope.chat ?? view?.scope.chat;
  if (chat) check(turns.store.user(user).chat(chat)?.deleted === null, "forbidden");
  if (view) check(view.scope.chat === chat && (!job || view.what === "job" && same(job.scope, view.scope)));
  const turn = "turn" in a ? a.turn : view?.scope.turn ?? job?.scope.turn;
  const active = view && turnAttempt(turns.runs, view);
  const local = auth && active;
  const idleCut = () => {
    check(auth && chat && key);
    const { busyKeys, missing, asOf } = ownerCut(turns, user, { chat }, ownerSelection(app.db, auth, { chat }));
    check(!missing && !busyKeys().has(key));
    return asOf;
  };
  const standing = async () => {
    if (!chat || !key) return;
    const item = await turns.harness.sessions.standingSummary(user, chat, key, signal).catch(() => {
      signal.throwIfAborted();
      check(false, "unavailable");
    });
    checkPage();
    check(item?.key === key && (item.state === "idle" || item.state === "paused"));
    return item;
  };
  const cut = p && !view && !run && key ? idleCut() : undefined;
  const idle = cut ? await standing() : undefined;
  const scope = p && job && !view ? ownerScope(job.scope) : undefined;
  const press = idle && chat && cut ? { ...idlePress(user, chat, idle, cut), run: undefined, turn: undefined }
    : view && p ? livePress(view, local) : { generation: job?.target?.generation ?? scope?.generation ?? view?.generation ?? digest({ user, job: job?.started, started: view?.started, run }), chat: chat ?? null,
    turn, run: job?.target?.run ?? undefined, epoch: scope?.path.epoch, rev: job?.target?.rev ?? point?.stamp ?? view?.rev ?? digest(view ?? job ?? a), attempt: scope?.path.attempt ?? job?.target?.generation ?? scope?.generation };
  const requested = a.kind === "sayJob" || a.kind === "sayTurn" ? "say" : a.kind === "holdJob" ? "pauseJob"
    : a.kind === "stopStretch" ? "stopSession" : a.kind;
  const target = "id" in a ? a.id : "question" in a && a.kind === "answer" ? a.question : "job" in a ? a.job
    : "key" in a ? a.key : "lane" in a ? a.lane : "agent" in a ? a.agent : "to" in a ? a.to
    : "session" in a ? a.session : turn && ("turn" in a || a.kind === "stopTurn") ? turn : run;
  check(target && op.trim() && op.length <= app.config.live.boardReadBytes, "invalid");
  const receipt: CommandReceipt = { requested, target, op, argsDigest, observed: p?.rev ?? press.rev,
    generation: press.generation, state: "uncertain", affected: [], survivors: [] };
  const reply: SteerReply = { receipt };
  const agent = "agent" in a ? view?.agents.find(v => v.id === a.agent) : undefined;
  const ask = a.kind === "answer" && view?.asking?.find(q => q.id === a.question && q.agent.id === a.agent
    && q.call === a.call && q.run === run && q.state === "open");
  const approval = p && a.kind === "approval" && view ? ownerApproval(app, view, a.id, local) : undefined;
  const lead = active?.lead;
  const sessionKey = local && (a.kind === "stopTurn" || "turn" in a) ? lead : key;
  const session = view?.sessions.find(s => s.key === sessionKey);
  const stopLead = a.kind === "stopTurn" || !!lead && (a.kind === "stopSession" || a.kind === "stopStretch"
    ? key === lead : a.kind === "stopLane" && view?.agents.some(v => (v.key ?? v.definition) === lead && v.agentLane === a.lane));
  if (view && "turn" in a) check(view.scope.turn === a.turn);
  if ("job" in a && "run" in a && a.run !== undefined) check(job && a.run === job.id);
  if (p) {
    const attempt = auth && (a.kind === "retry" || a.kind === "runOn") ? digest([press, a.agent]) : press.attempt;
    check(p.chat === press.chat && p.turn === press.turn && p.generation === press.generation && p.run === press.run
      && p.epoch === press.epoch && p.attempt === attempt && p.rev === (ask ? ask.rev : approval?.press.rev ?? press.rev)
      && p.sessionIncarnation === (idle?.incarnation ?? session?.stretch));
    if (key) check(session || idle);
    if ("lane" in a) check(view?.agents.some(v => v.agentLane === a.lane));
    if ("agent" in a) check(agent && (a.kind !== "answer" || ask));
    if (a.kind === "approval") check(approval);
    if (a.kind === "stopStretch") check(view?.what === "stretch");
    if (a.kind === "stopTalk") check(view?.what === "talk" && view.scope.session === a.session);
    if (a.kind === "answerJob") check(job?.asks?.target && job.asks.target.question === a.question && job.asks.target.questionRev === a.questionRev);
    check(view || job || idle);
    if (a.kind === "runOn") check(Object.keys(a.on).length && Object.values(a.on).every(v => v?.trim()), "invalid");
  }
  if (stopLead) check(lead && turn && p?.confirmTurn === turn, "turn_confirmation");
  else check(!p?.confirmTurn);
  if (a.kind === "tell") check(to && to !== "@player" && a.text.trim(), "invalid");
  const validate = () => {
    checkPage();
    if (cut) check(cut === idleCut());
    if (view) {
      check(same(view, live.running(user).find(v => v.run === run && v.scope.user === user)));
      if (active) check(turnAttempt(turns.runs, view) === active && (!p || same(press, livePress(view, local))));
    }
    if (approval && view) check(same(approval, ownerApproval(app, view, approval.id, local)));
    if (a.kind === "approval") check(app.db.query(`SELECT 1 FROM approval WHERE user=? AND id=? AND chat=? AND job IS ?
      AND (? IS NULL OR turn=?) AND state='waiting'`).get(user, a.id, chat ?? "", job?.id ?? null, turn ?? null, turn ?? null));
    if (point) check(point.current());
    if (job) check(app.db.query("SELECT 1 FROM job WHERE user=? AND id=? AND started=? AND state=?").get(user, job.id, job.started, job.state));
  };
  if (p) await saveControl(turns, user, reply, validate);
  if (idle) check(same(idle, await standing()));
  validate();
  async function apply() {
    if (stopLead && turn) return turns.lane.stop(user, turn);
    switch (a.kind) {
      case "pauseTurn": case "letGoTurn": return live[a.kind](user, a.chat, a.turn);
      case "sayTurn":
        if (!view || view.scope.turn !== a.turn || !lead) return false;
        if (view.what === "stretch") return !!await live.tell(user, a.chat, "@" + lead, a.text,
          { turn: a.turn, session: view.scope.session, urgent: true, wake: true });
        return live.say(user, view.run, a.text);
      case "tell": {
        const became = await live.tell(user, a.chat, to, a.text, { urgent: a.urgent, wake: a.wake,
          ...(view && { turn: view.scope.turn, session: view.scope.session }) });
        reply.became = became || null;
        return !!became;
      }
      case "pauseSession": case "letGoSession": case "stopSession": return live[a.kind](user, a.chat, a.key);
      case "stopStretch": return !!chat && live.stopSession(user, chat, a.key);
      case "pauseLane": case "letGoLane": case "stopLane": return live[a.kind]?.(user, a.chat, a.lane);
      case "pause": case "letGo": return !!view && live[a.kind](user, a.run);
      case "answer": return !!ask && live.answer?.(user, a.run, a.agent, a.call, a.text);
      case "retry": reply.did = await live.retry?.(user, a.run, a.agent) ?? null; return !!reply.did;
      case "runOn": return live.runOn?.(user, a.run, a.agent, a.on);
      case "stopTalk": return view?.what === "talk" && view.scope.session === a.session && talks?.stop(view.scope);
      case "approval": {
        const result = await turns.approvals.answer(user, a.id, a.answer);
        reply.answered = result.ok;
        reply.settled = !result.ok && result.why === "settled";
        return result.ok;
      }
      case "sayJob": return view?.what === "job" && live.say(user, a.job, a.text);
      case "pauseJob": return view?.what === "job" && live.pause(user, a.job);
      case "letGoJob": case "holdJob": case "cancelJob": case "answerJob": {
        if (a.kind === "letGoJob" && view) return live.letGo(user, a.job);
        const result = a.kind === "answerJob" ? await jobs.answer(user, a.job, a.answer)
          : await jobs[a.kind === "holdJob" ? "hold" : a.kind === "cancelJob" ? "cancel" : "letGo"](user, a.job);
        if (!result || "refused" in result) return false;
        showJob?.(result);
        return true;
      }
    }
  }
  reply.done = !!await apply();
  receipt.state = reply.done ? "effective" : "refused";
  if (reply.done) receipt.affected.push(target);
  if (p) await saveControl(turns, user, reply);
  checkPage();
  if (job && reply.done && ["pauseJob", "letGoJob", "sayJob"].includes(a.kind)) {
    const updated = await jobs.get(user, job.id);
    if (updated && same(updated.scope, job.scope)) showJob?.(updated);
  }
  return reply;
}

export async function saveControl(turns: Turns, user: string, reply: SteerReply, reserve?: () => void) {
  const key = "turn.control." + reply.receipt.op;
  await turns.writes.run(db => {
    const value = JSON.stringify(reply);
    if (reserve) {
      reserve();
      check(db.run("INSERT OR IGNORE INTO kv(user,key,value) VALUES(?,?,?)", [user, key, value]).changes, "conflict");
    } else check(db.run("UPDATE kv SET value=? WHERE user=? AND key=?", [value, user, key]).changes, "conflict");
  });
}
