// An authenticated composer selection, a host generation and the published
// session are separate observations. No request can supply a writer or actor.
import type { ContractRegistration, LiveSelection, ProducerLeadSession, TurnRequest } from "rp-harness/contract";
import type { App } from "../../app";
import type { CallAuth } from "../../app/routes";
import type { ChatChange } from "../../adapter/lumiverse/events";
import { digest, encode, requireEvidence, same } from "../evidence/scope";
import type { Turns } from "../lane";
import type { Run } from "../runs";
import type { RequestRecord } from "../requests";
import type { Publisher } from "../retention-creator";
import type { Installation, RetentionAuthority } from "../retention-install";
import type { RetentionOwner } from "../retention-issuer";
import { turnSettings } from "../settings";
import { directSettings, issueLeads, leadChoice, type LeadApproval, type LeadOwner } from "./lead-issuer";
import { authenticated } from "./owner";
import type { InstalledPlay, RunnerRequest } from "./types";

// Harness requires the full registration even for an empty workflow.
// The installed turn can only prepare workflow reads. No artifact or
// window tool gets an approval plan from this registration.
const registration = {
  rights: {
    artifact_list: "list", artifact_read: "read", artifact_history: "history", artifact_diff: "diff",
    contract_check: "check", window: "read-draft", artifact_create: "create", artifact_revise: "revise",
    artifact_lock: "lock", artifact_amend: "amend", artifact_sign: "sign", artifact_share: "share",
    artifact_bind: "bind", contract_rebind: "rebind", window_write: "change-draft",
  },
  policy: {
    artifact_create: { lane: "records", actions: ["create"] }, artifact_revise: { lane: "records", actions: ["revise"] },
    artifact_lock: { lane: "records", actions: ["lock"] }, artifact_amend: { lane: "records", actions: ["amend"] },
    artifact_sign: { lane: "records", actions: ["sign"] }, artifact_share: { lane: "records", actions: ["share"] },
    artifact_bind: { lane: "records", actions: ["bind"] }, contract_rebind: { lane: "records", actions: ["rebind"] },
    window_write: { lane: "draft", actions: ["make"] },
  },
} satisfies ContractRegistration;

type Selection = { request: RequestRecord; auth: CallAuth; attached(): boolean; start?: Extract<ChatChange, { kind: "generation-started" }> };
type Seat = {
  auth: CallAuth; approval: LeadApproval; signal: AbortSignal; current(): boolean;
  actor?: { request: RunnerRequest; lead: ProducerLeadSession; current(): boolean };
  decision?: string;
  retained?: string;
};
type Saved = Pick<Seat, "approval" | "auth" | "decision">;

export function installPlay(app: App, physical: RetentionOwner, ports: RetentionAuthority,
  select: Installation["chat"], publish: Publisher, turns: LeadOwner["turns"]): RetentionAuthority {
  const { db, builds } = app;
  const pending = new Map<string, Selection>();
  const active = new Map<string, Seat>();
  const { live, threads, jobRegistration } = ports;
  const other = live?.actor;
  requireEvidence(live && other && threads?.issued && jobRegistration, "unavailable");
  const page = (auth: CallAuth) => auth.user === app.auth.owner && authenticated(app, auth) && threads.issued?.(auth) === true;
  function registry() {
    const base = ports.registry();
    const actions = [...Object.values(registration.policy).flatMap(rule => rule.actions), "reply.release"];
    return { ...base, actions, rev: digest([base, actions, registration]) };
  }
  let sign: ((value: unknown) => string) | undefined;
  const key = (turn: string) => "turn.choice." + digest(turn);
  const value = ({ approval, auth, decision }: Saved) => {
    const body = { approval, auth, decision };
    requireEvidence(sign && decision, "unavailable");
    return encode({ body, seal: sign(body) });
  };
  const read = (turn: string) => db.query<{ value: string }, [string, string, number]>(
    "SELECT value FROM kv WHERE user=? AND key=? AND octet_length(value)<=?")
    .get(app.auth.owner, key(turn), ports.limits().bytes)?.value;
  function previous(turn: string) {
    const saved = read(turn);
    if (!saved) return;
    const { body }: { body: Saved } = JSON.parse(saved);
    if (value(body) === saved && body.approval.scope.turn === turn && authenticated(app, body.auth)
      && body.approval.generation === physical.current()?.scope.generation && !builds.stopping.aborted)
      return { ...body, signal: builds.stopping };
  }

  const actor: NonNullable<typeof live.actor> = (request, lead) => {
    if (!lead) return other.call(live, request);
    const { scope, agent, store, writer, root, run, inputDigest } = request;
    const { user, chat, session, generation, turn } = scope;
    const seat = turn && active.get(turn);
    const stretch = lead.standing;
    const birth = physical.continuity?.(writer, store);
    if (!seat || !turn || !chat || !stretch || !birth || seat.actor || !seat.current()) return;
    const a = seat.approval;
    if (a.store !== store || a.generation !== generation || a.principal !== scope.principal || a.attempt !== scope.path.attempt ||
      a.inputDigest !== inputDigest || !same(a.scope, { user, chat, session, turn }) || session !== root || lead.key !== session ||
      stretch.key !== a.standing?.key || stretch.key !== agent.key || agent.definition !== a.lead || agent.id === scope.principal ||
      agent.job || agent.parent || !stretch.session || stretch.session === session || !stretch.incarnation ||
      stretch.conversation === lead.conversation || !run) return;
    const member: LiveSelection = { kind: "lead", id: agent.id, agent, scope: a.scope, tag: turn, generation, run,
      incarnation: stretch.incarnation };
    let retired = false;
    const current = () => !retired && seat.current() && physical.continuity?.(writer, store) === birth;
    seat.actor = { request, lead, current };
    return {
      member: () => current() ? structuredClone(member) : undefined,
      observe(_, custody) {
        requireEvidence(current() && custody.actor === agent.id && custody.origin.run === run &&
          same(custody.basis.scope, scope.path), "stale");
        return () => { retired = true; };
      },
      retained: () => undefined,
    };
  };
  const owner: LeadOwner = {
    turns, registration: () => structuredClone(registration), registry,
    current(at, scope, offer) {
      if (at !== db) return;
      const seat = active.get(scope.turn);
      if (!seat) {
        const prior = !offer && previous(scope.turn);
        if (prior && same(prior.approval.scope, scope)) return prior;
      } else if (seat.current() && same(seat.approval.scope, scope)) return seat;
    },
    approve(at, proposal) {
      const turn = proposal.unit.request.intent.basis.scope.turn;
      const seat = turn && active.get(turn);
      if (at !== db || !seat || !seat.actor || seat.decision || !seat.actor.current()) return;
      const { approval: a, actor: { request, lead } } = seat;
      const { unit, workflow, command, candidate } = proposal;
      if (a.policy.workflow !== workflow.digest || a.workflow !== workflow.id || proposal.assignment !== digest(a)
        || !proposal.submission || proposal.policy !== digest([a, registry(), registration, workflow])
        || proposal.writer !== request.writer || !same(proposal.session, lead) || !same(command.by, request.agent)
        || command.run !== request.run || !lead.standing || candidate.lead !== lead.standing.conversation
        || candidate.form !== a.output.form || !candidate.final || candidate.names.length || "writer" in candidate || "file" in candidate
        || !same(unit.empty, workflow) || !same(unit.request.intent.basis.contracts, [workflow])
        || !unit.approval.bindingRev || unit.approval.checks.length || unit.approval.release?.part.digest !== candidate.sha256
        || unit.request.action !== "reply.release" || proposal.policy !== unit.policy.digest || !seat.actor.current()) return;
      seat.decision = digest(proposal);
      return turn;
    },
    retain(at, turn) {
      const seat = active.get(turn);
      requireEvidence(at === db && db.inTransaction && seat && seat.actor?.current(), "stale");
      const bytes = value(seat);
      requireEvidence(Buffer.byteLength(bytes) <= ports.limits().bytes, "unavailable");
      db.run("INSERT INTO kv(user,key,value) VALUES(?,?,?)", [seat.auth.user, key(turn), bytes]);
      requireEvidence(read(turn) === bytes, "conflict");
      seat.retained = bytes;
    },
    decision(at, turn) {
      if (at !== db) return;
      const seat = active.get(turn);
      const choice = seat ? seat.current() && (!seat.retained || read(turn) === seat.retained) && seat : previous(turn);
      if (choice && choice.decision) return { digest: choice.decision, signal: choice.signal };
    },
  };
  const activation: typeof live.activation = (scope, selector) => {
    const turn = scope.path.turn;
    if (!turn) return live.activation(scope, selector);
    const seat = active.get(turn);
    const held = seat?.actor;
    if (!seat || !held || !held.current() || !same(scope, held.request.scope)) return;
    const { agent, run } = held.request;
    if (selector && !(selector.kind === "run" ? selector.id === run && selector.generation === scope.generation
      : selector.kind === "turn" ? selector.chat === scope.chat && selector.id === turn
      : selector.kind === "lane" ? selector.chat === scope.chat && selector.id === agent.agentLane
      : selector.kind === "session" && selector.chat === scope.chat && selector.id === agent.key &&
        selector.incarnation === held.lead.standing?.incarnation)) return;
    return { signal: seat.signal, lifetime: digest([scope.grant, run, held.lead, selector ?? null]) };
  };
  const issued = issueLeads(app, { ...ports, live: { ...live, actor, activation } }, owner);
  const issuer = issued.authority.leadIssuer;
  const connect = issuer?.connect;
  requireEvidence(issuer && connect, "unavailable");
  issuer.connect = (seal, address) => {
    connect(seal, address);
    sign = body => seal(["choice", body]);
  };

  const play: InstalledPlay = {
    status: issued.status,
    idle: () => !active.size,
    async hold(credential, chat, signal, take) {
      const auth = structuredClone(credential);
      requireEvidence(page(auth), "forbidden");
      // This existing admission places only the chat and its folder.
      // It neither reserves a Job seat nor issues a Task.
      await jobRegistration.prepare(auth, chat, signal);
      const selected = await select(chat, signal);
      requireEvidence(page(auth) && selected.current() && physical.current(), "stale");
      const held = await take();
      requireEvidence(page(auth) && selected.current() && physical.current(), "stale");
      if (held.request.kind === "depth") {
        for (const [id, prior] of pending) if (!page(prior.auth)) pending.delete(id);
        requireEvidence(pending.has(chat) || pending.size < ports.limits().scan, "unavailable");
        requireEvidence(selected.attached && selected.attached(), "stale");
        pending.set(chat, { auth, attached: selected.attached, request: structuredClone(held.request) });
      }
      return held;
    },
    changed(change) {
      if (!change) return pending.clear();
      const selection = pending.get(change.chat);
      if (!selection) return;
      if (change.kind === "chat-deleted" || change.kind === "chat-forked"
        || ("message" in change && change.message === selection.start?.staged?.message)) {
        pending.delete(change.chat);
        return;
      }
      if (change.kind !== "generation-started" && change.kind !== "generation-ended") return;
      if (change.kind === "generation-started" && !selection.start) selection.start = structuredClone(change);
      else if (change.kind === "generation-started" || selection.start?.generation === change.generation) pending.delete(change.chat);
    },
    begin({ tag, model, whole }, stop) {
      const { chat, user, generation, connection } = tag;
      const selection = pending.get(chat);
      const lane = turns();
      const account = physical.current()?.scope;
      requireEvidence(lane && account && account.user === user && selection && tag.kind === "new" && !whole
        && connection && app.config.lumiverse.connections.includes(connection) && model && selection.start?.model === model
        && selection.start.generation === generation && selection.start.staged?.message && same(tag.target, selection.start.staged)
        && selection.request.kind === "depth" && "choice" in selection.request.asked, "forbidden");
      const { request, auth } = selection;
      const workflow = selection.request.asked.choice;
      const destination = { target: tag.target.message, swipe: tag.target.swipe, connection, base: "" };
      const signal = AbortSignal.any([stop, builds.stopping, builds.withdrawing]);
      const claimed = db.query(`SELECT 1 FROM request WHERE user=? AND chat=? AND id=? AND kind='depth'
        AND asked=? AND at=? AND dropped=0 AND played=0 AND turn IS ?`);
      const valid = () => !signal.aborted && selection === pending.get(chat) && selection.attached() && turns() === lane && page(auth)
        && app.config.lumiverse.connections.includes(connection);
      const asked = JSON.stringify(request.asked);
      const matches = (turn: string | null) => valid() && !!claimed.get(user, chat, request.id, asked, request.at, turn);
      const exclusive = (turn: string | null = null, run?: Run) =>
        lane.runs.ofChat(user, chat).every(item => item === run)
        && !db.query("SELECT 1 FROM job INDEXED BY job_by_chat WHERE user=? AND chat=? LIMIT 1").get(user, chat)
        && !db.query("SELECT 1 FROM talk WHERE user=? AND chat=? LIMIT 1").get(user, chat)
        && !db.query("SELECT 1 FROM turn_halted WHERE user=? AND chat=? LIMIT 1").get(user, chat)
        && !db.query("SELECT 1 FROM turn WHERE user=? AND chat=? AND id IS NOT ? LIMIT 1").get(user, chat, turn)
        && !db.query("SELECT 1 FROM session WHERE user=? AND chat=? AND id IS NOT ? LIMIT 1").get(user, chat, run?.session ?? null)
        && !db.query("SELECT 1 FROM turn_run WHERE user=? AND chat=? AND id IS NOT ? LIMIT 1").get(user, chat, run?.id ?? null)
        && !db.query("SELECT 1 FROM turn_ledger WHERE user=? AND chat=? AND turn IS NOT ? LIMIT 1").get(user, chat, run?.turn ?? null);
      const check = () => requireEvidence(matches(null) && !builds.barred && same(physical.current()?.scope, account)
        && exclusive(), "forbidden");
      check();
      let plan: Omit<LeadApproval, "run" | "inputDigest"> | undefined;
      let settingsStamp: string | undefined;
      let chosen = false;
      let captured: Seat | undefined;
      return {
        check,
        async prepare(scope) {
          const settings = await turnSettings(lane.files, scope, lane.env.log);
          check();
          const lead = settings.lead;
          requireEvidence(lead, "forbidden");
          const live = () => { check(); return true; };
          const choice = await leadChoice(lane, scope, { lead, session: lead, workflow }, ports.limits(), live);
          settingsStamp = await directSettings(lane, scope, lead, choice, live);
        },
        async open(turn, scene, create, reserve) {
          const opening = () => matches(null) && !!db.query(`SELECT 1 FROM turn WHERE user=? AND chat=? AND id=? AND generation=?
            AND parent IS NULL AND status='open' AND kind='new'`).get(user, chat, turn, generation);
          requireEvidence(exclusive(turn) && opening(), "stale");
          const selected = await select(chat, signal);
          const current = () => opening() && selected.current();
          requireEvidence(current() && exclusive(turn), "stale");
          const { session, store, attempt } = await reserve(() => publish(auth, chat, signal, undefined, { scene, turn, current, open() {
            requireEvidence(current() && exclusive(turn), "stale");
            return create();
          } }));
          const scope = { user, chat, session, turn };
          const live = () => current() && !builds.barred && same(account, physical.current()?.scope);
          requireEvidence(live(), "stale");
          const settings = await turnSettings(lane.files, scope, lane.env.log);
          const lead = settings.lead;
          requireEvidence(lead && live(), "forbidden");
          const choice = await leadChoice(lane, scope, { lead, session: lead, workflow }, ports.limits(), live);
          requireEvidence(settingsStamp && live() && await directSettings(lane, scope, lead, choice, live) === settingsStamp && live(), "stale");
          plan = { scope, principal: account.principal, generation: account.generation, attempt, store, assignment: request.id,
            adapterGeneration: generation, lead, destination, standing: { key: lead, version: choice.version },
            workflowTool: true, workflow, rights: ["read", "create", "release"], output: { form: "tags", approval: "release" },
            policy: { rev: digest([account, request, selection.start, destination, settingsStamp]), settings: settingsStamp,
              registry: digest(registry()), registration: digest(registration), workflow: choice.source.digest } };
          return { id: session };
        },
        workflow(name) {
          requireEvidence(matches(null) && plan && name === plan.workflow && !chosen, "forbidden");
          chosen = true;
        },
        capture(run, input: TurnRequest) {
          requireEvidence(plan && chosen && !captured && matches(null) && same(plan.scope, input.scope)
            && input.kind === "new" && input.lead === plan.lead && input.parent === null && !input.resume
            && run.generation === generation && run.turn === plan.scope.turn && !active.has(run.turn), "forbidden");
          const approval = { ...plan, inputDigest: digest([input]), run: run.id };
          const { turn, session } = plan.scope;
          captured = { approval, auth, signal, current: () => matches(turn) && active.get(turn) === captured
            && lane.runs.running(user, turn) === run && !!db.query(`SELECT 1 FROM session s JOIN turn t
              ON s.user=t.user AND s.chat=t.chat AND s.opened_by=t.id JOIN request_told r ON r.user=t.user AND r.turn=t.id
              JOIN turn_ledger l ON l.user=s.user AND l.chat=s.chat AND l.session=s.id AND l.turn=t.id
              WHERE s.user=? AND s.chat=? AND s.id=? AND t.id=? AND t.generation=? AND r.request=? AND s.closed_by IS NULL
                AND json_extract(l.message, '$.workflow')=?`)
              .get(user, chat, session, turn, generation, request.id, workflow) };
          active.set(turn, captured);
        },
        async launch(run, input, sink, emit) {
          // Check again after the asynchronous briefing, at admission. Only
          // the session, ledger and run opened for this press may now exist.
          requireEvidence(captured?.current() && captured.approval.run === run.id
            && exclusive(run.turn, run), "forbidden");
          return issued.launch(run, input, sink, emit);
        },
        close() {
          if (pending.get(chat) === selection) pending.delete(chat);
          if (captured) active.delete(captured.approval.scope.turn);
        },
      };
    },
  };
  issuer.play = play;
  return issued.authority;
}
