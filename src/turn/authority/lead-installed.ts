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
import { isGone } from "../../engine/scope";
import { ownerPlaceOf } from "../../store";
import { company } from "../scene-events";
import type { OutlineGrant } from "./lead-outline";
import { turnSettings } from "../settings";
import { directSettings, issueLeads, leadChoice, type LeadApproval, type LeadOwner } from "./lead-issuer";
import { authenticated } from "./owner";
import type { InstalledPlay, RunnerRequest } from "./types";

// Register the protected window right. Only the matching effective
// contract and its enrolled writer can prepare these calls.
const registration = {
  rights: {
    artifact_list: "list", artifact_read: "read", artifact_history: "history", artifact_diff: "diff",
    contract_check: "windows.outline", window: "read-draft", artifact_create: "windows.outline", artifact_revise: "revise",
    artifact_lock: "windows.outline", artifact_amend: "amend", artifact_sign: "sign", artifact_share: "share",
    artifact_bind: "windows.outline", contract_rebind: "rebind", window_write: "change-draft",
  },
  policy: {
    artifact_create: { lane: "records", actions: ["create"] }, artifact_revise: { lane: "records", actions: ["revise"] },
    artifact_lock: { lane: "records", actions: ["lock"] }, artifact_amend: { lane: "records", actions: ["amend"] },
    artifact_sign: { lane: "records", actions: ["sign"] }, artifact_share: { lane: "records", actions: ["share"] },
    artifact_bind: { lane: "records", actions: ["bind"] }, contract_rebind: { lane: "records", actions: ["rebind"] },
    window_write: { lane: "draft", actions: ["make"] },
  },
} satisfies ContractRegistration;

// Compare the private registration on every observation. It contains
// only immutable site policy, never a seat, actor or decision.
for (const rule of Object.values(registration.policy)) {
  Object.freeze(rule.actions);
  Object.freeze(rule);
}
Object.freeze(registration.policy);
Object.freeze(registration.rights);
Object.freeze(registration);
const registeredActions = [...Object.values(registration.policy).flatMap(rule => rule.actions), "reply.release"];
const registeredPolicy = digest(registration);

// On a new chat with no authored scene, use the same place and visible
// company as the stage. An ambiguous cast needs a separate selection.
// The session pointer names the standing definition in this signed scene,
// never a guessed stretch or conversation.
function inputs(lane: Turns, scope: TurnRequest["scope"], key: string, version: string) {
  const { user, chat, turn, session } = scope;
  const { store } = lane;
  const u = store.user(user);
  const stamp = u.stateKey(chat, turn);
  const { state, notApplied } = u.stateAt(turn);
  const world = store.env.worlds(state.world.revision);
  const location = world && ownerPlaceOf(store.viewOf(state));
  requireEvidence(world && location && !notApplied.length, "unresolved");
  const place = location.slice("place:".length);
  const people = company(store, state, place);
  const [person] = people.keys();
  requireEvidence(people.size === 1 && person && !isGone(state.world, person) && world.places[place], "unresolved");
  const revision = digest([state.world.revision, stamp]);
  const pointer = (kind: string, id: string, rev: string, body: unknown) =>
    ({ ref: { kind, id, rev, digest: digest(body) }, bytes: encode(body) });
  const records = [
    pointer("place", location, revision, { location, name: world.places[place].name }),
    pointer("session", key, digest([session, version]), { session, key, version }),
    pointer("person", "entity:" + person, revision, { person, location, name: people.get(person) }),
  ];
  return { records, current: () => u.stateKey(chat, turn) === stamp };
}

type Selection = { request: RequestRecord; auth: CallAuth; attached(): boolean; start?: Extract<ChatChange, { kind: "generation-started" }> };
type Seat = {
  auth: CallAuth; approval: LeadApproval; signal: AbortSignal; current(): boolean;
  actor?: { request: RunnerRequest; lead: ProducerLeadSession; current(): boolean };
  original?: ReturnType<typeof inputs>;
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
  // Only the digest of the derived policy is stable. Read the mounted
  // registry and compare all of its inputs on every call.
  let policy: { base: ReturnType<typeof ports.registry>; roles: string[]; actions: string[]; rev: string } | undefined;
  function registry(outline?: OutlineGrant) {
    const base = ports.registry();
    const actions = [...registeredActions];
    if (!outline) return { ...base, actions, rev: digest([base, actions, registration]) };
    const roles = [...new Set([...base.roles, outline.role])];
    const checks = [...new Set([...actions, ...(outline.before ?? [])])];
    if (!policy || !Bun.deepEquals(base, policy.base, true) || !Bun.deepEquals(roles, policy.roles, true)
      || !Bun.deepEquals(checks, policy.actions, true)) {
      policy = structuredClone({ base, roles, actions: checks, rev: digest([base, roles, checks, registeredPolicy]) });
    }
    return { ...base, roles, actions: checks, rev: policy.rev };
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
      agent.plays || agent.job || agent.parent || !stretch.session || stretch.session === session || !stretch.incarnation ||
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
    turns, registration: () => registration, registry,
    current(at, scope, offer) {
      if (at !== db) return;
      const seat = active.get(scope.turn);
      if (!seat) {
        const prior = !offer && previous(scope.turn);
        if (prior && same(prior.approval.scope, scope)) return prior;
      } else if (seat.current() && Bun.deepEquals(seat.approval.scope, scope, true)) return seat;
    },
    reference(at, scope, recipient, source) {
      const seat = active.get(scope.turn);
      if (at !== db || !seat?.original || !Bun.deepEquals(scope, seat.approval.scope, true)) return;
      const actor = seat.actor?.request;
      if (recipient !== seat.approval.principal && (!actor || actor.agent.id !== recipient
        || actor.scope.path.space !== source.space || actor.agent.plays)) return;
      // The issuer checks the live seat and state stamp in this same
      // observation, after reading and verifying all three bodies.
      const { space, ...ref } = source;
      return seat.original.records.find(record => Bun.deepEquals(record.ref, ref, true))?.bytes;
    },
    approve(at, proposal) {
      const turn = proposal.unit.request.intent.basis.scope.turn;
      const seat = turn && active.get(turn);
      if (at !== db || !seat || !seat.actor || seat.decision || !seat.actor.current()) return;
      const { approval: a, actor: { request, lead } } = seat;
      const { unit, workflow, command, candidate } = proposal;
      if (a.policy.workflow !== workflow.digest || a.workflow !== workflow.id || proposal.assignment !== digest(a)
        || !proposal.submission || proposal.policy !== digest([a, registry(a.outline), registration, workflow])
        || proposal.writer !== request.writer || !same(proposal.session, lead) || !same(command.by, request.agent)
        || command.run !== request.run || !lead.standing || candidate.lead !== lead.standing.conversation
        || candidate.form !== a.output.form || !candidate.final || candidate.names.length || "writer" in candidate || "file" in candidate
        || !same(unit.request.intent.basis.contracts, [workflow])
        || !unit.approval.bindingRev || unit.approval.release?.part.digest !== candidate.sha256
        || unit.request.action !== "reply.release" || proposal.policy !== unit.policy.digest || !seat.actor.current()) return;
      if (a.outline) {
        const lane = turns();
        const { beats } = unit;
        const [check] = unit.approval.checks;
        if (!lane || !a.standing || !seat.original || !beats || unit.empty || !beats.chosen.parts.length
          || beats.chosen.use !== a.outline.use || beats.chosen.bindingRev !== unit.approval.bindingRev
          || beats.revision.artifact !== a.outline.artifact || beats.chosen.artifact.rev !== beats.revision.rev
          || unit.approval.checks.length !== 1 || check?.status !== "satisfied" || check.expected[0]?.rev !== beats.revision.rev
          || !same(inputs(lane, a.scope, a.standing.key, a.standing.version).records, seat.original.records)
          || !same(unit.request.intent.basis.sources, a.outline.sources.map(r => ({ ...r, space: request.scope.path.space })))
          || !seat.actor.current()) return;
      } else if (!same(unit.empty, workflow) || unit.approval.checks.length) return;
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
      let original: Seat["original"];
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
          let outline: OutlineGrant | undefined;
          if (choice.outline) {
            requireEvidence("windows." + choice.outline.window === registration.rights.artifact_create, "forbidden");
            original = inputs(lane, scope, lead, choice.version);
            outline = { ...choice.outline, sources: original.records.map(row => row.ref) };
          }
          plan = { scope, outline, principal: account.principal, generation: account.generation, attempt, store, assignment: request.id,
            adapterGeneration: generation, lead, destination, standing: { key: lead, version: choice.version },
            workflowTool: true, workflow, rights: ["read", "create", "release"], output: { form: "tags", approval: "release" },
            policy: { rev: digest([account, request, selection.start, destination, settingsStamp]), settings: settingsStamp,
              registry: digest(registry(outline)), registration: registeredPolicy, workflow: choice.source.digest } };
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
          captured = { approval, auth, signal, original, current: () => (!original || original.current()) && matches(turn) && active.get(turn) === captured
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
