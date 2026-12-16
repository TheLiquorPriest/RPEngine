// §5.revisions and §5.recovery. The existing app fixture mounts the actual
// lane without listening. The inventory holds the test writers through startup and drain.
import { afterEach, expect, spyOn, test } from "bun:test";
import type {
  JsonObject, ProducerLeadSession, ReplySink, ContractRegistration, ProducerRecord, TurnRequest, WindowTarget, ApprovalTarget, AuthorityLease, Control, Delivery, JobView, LiveSelection, OwnerCommand, Ref, StockTraceRecord, ToolAdmission, TrustedRunScope, WorkEvent,
} from "rp-harness/contract";
import { dirname, join } from "node:path";
import { lstat, mkdir, writeFile } from "node:fs/promises";
import { CONFIG_DEFAULTS } from "../../src/app/config";
import { serviceLimits } from "../../src/turn/authority/service";
import { automatic } from "../../src/turn/authority/lead-release";
import { issueLeads, leadChoice, type FirstAssignment, type LeadApproval } from "../../src/turn/authority/lead-issuer";
import { originalAuthority } from "../../src/turn/authority/original";
import type { PlayedOwner } from "../../src/turn/authority/lead-receipt";
import * as applicationAuthority from "../../src/turn/authority";
import type { RetentionConnect } from "../../src/turn/retention-install";
import { takeFolderLock } from "../../src/app/data-folder";
import { physicalOwner, type FileEnrollment } from "../../src/turn/retention-physical";
import type { PhysicalWriter, RetentionOwner } from "../../src/turn/retention-issuer";
import { admitBackup, mountRetention, type RetentionRoot } from "../../src/turn/retention";
import type { AppFile } from "../../src/app/update";
import { recoveryActivity } from "../../src/turn/area";
import { StandInDb } from "../standin/db";
import type { TaggedTurn } from "../../src/adapter/lumiverse/provider";
import { streamedReply, wholeReply, type ReplyRun } from "../../src/adapter/lumiverse/stream";
import { textHash } from "../../src/adapter/lumiverse/wire";
import { MACHINE_CLOCK, type Turns } from "../../src/turn/lane";
import { compose } from "../../src/app/compose";
import { gate, rigModels, scriptedModel, type Answer, type Gate } from "rp-harness/testing/rig";
import type { reviewRoutes } from "../../src/turn/review";
import type { talkRoutes } from "../../src/turn/talk-routes";
import { LIVE_JOBS, type App, type Area, type LiveBatch, type RouteReply } from "../../src/app";
import { bindAuthority, type Admission, type ApprovalPlan, type AuthorityMount, type Held, type Original, type Producer, type ProducerCall, type ReadTarget, type RunnerHold } from "../../src/turn/authority";
import { captureLead, steerOps } from "../../src/turn/steer";
import { Operation } from "../../src/turn/authority/operation";
import { observer } from "../../src/turn/authority/recovery";
import { bindCorrection, type CorrectionHold } from "../../src/turn/correction-reader";
import { EvidenceService } from "../../src/turn/evidence";
import { family } from "../../src/assistant/tools/revisions";
import { traceScope } from "../../src/turn/trace-projection";
import { digest, same } from "../../src/turn/evidence/scope";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { AppContext, type UiApp } from "../../src/ui/app";
import { entry as jobsPage } from "../../src/ui/pages/jobs";
import { openPage, PageEvent } from "../ui/kept/dom";
import { isRecord } from "../../src/shared/json";
import { bodyProblem, readQuery, RouteError, shape } from "../../src/app/routes";
import { createClient } from "../../src/ui/client";
import { browserDeps, type Road } from "../../src/ui/roads";
import { createStore } from "../../src/ui/store";
import { createUiSettings } from "../../src/ui/ui-settings";
import { readRecord, watchJob, type JobWatched } from "../../src/ui/job-watch";
import { jobStands } from "../../src/ui/pages/jobs/follow";
import { readJobs, type JobsShown } from "../../src/ui/pages/jobs/inventory";
import { replyProblems } from "../app/call";
import { replying } from "./bed";
import { LUMIVERSE, makeBed, OWNER, type Bed } from "../app/helpers";

const beds: Bed[] = [];
afterEach(async () => { for (const b of beds.splice(0)) await b.remove(); });
const path = { space: "bay", branch: "south", epoch: "tide", attempt: "one" };
const ref = (id: string): Ref => ({ space: path.space, kind: "record", id, digest: digest(id), rev: "1" });
const account = { user: OWNER, host: "rpe", principal: "reader", generation: "season", grant: ref("grant") };
const signal = new AbortController().signal;
const work = { assignment: "voyage", attempt: "one", run: "run" };
const producer: Producer = { store: "dock", checkpoint: "entry", submission: "ticket", attempt: "one", run: "run" };
const target: ReadTarget = { kind: "talk", operation: "talk-page", id: "thread", session: "thread", chat: "ship", depth: "summary" };

function facts(principal = account.principal): Admission {
  const chat = "ship";
  const session = "thread";
  const scope: TrustedRunScope = { ...account, principal, path, chat, session };
  const kind = "talk-page";
  return {
    scope, root: session, store: "dock", actor: principal, recipient: principal,
    basis: { scope: path, sources: [], reads: [], contracts: [] }, checkpoint: "entry", origin: work, run: work.run,
    registry: { rev: "list", actions: ["post"], roles: [], predicates: ["beatCount"] },
    limits: { rows: 50, bytes: 65536, scan: 120, preview: 64, chunk: 100, nodes: 1000, depth: 30, documentBytes: 262144,
      pieces: 8, observers: 3, graph: 12, inputBytes: 4096, minCheckMs: 5, maxCheckMs: 10, retryMs: 20 },
    use: { kind: "summary", target: { space: path.space, kind, id: session, rev: account.generation,
      digest: digest([kind, session, account.generation, null, null]) } },
  };
}

function placement(a: Admission): Held["provenance"] {
  const { scope, store, binding, eventDigest } = structuredClone(a);
  const { generation, chat, session } = scope;
  return (db, who, origin) => {
    if (!db.inTransaction || !same(scope, who) || store !== "dock" || session !== "thread" || chat !== "ship") return;
    if (origin.table === "effect_intent" || origin.table === "effect_receipt") {
      if (!binding || !same(binding.request, origin.value)) return;
    } else if (origin.table !== "event_inbox" || digest(origin.value) !== eventDigest) return;
    return { complete: true, sources: [{ chat, kind: "scope" }], peers: [{ store, generation, chat, session }] };
  };
}

type WriterState = { generation: string; grant: typeof account.grant; unavailable?: boolean };

async function mounted(
  bed: Bed,
  configure?: (input: AuthorityMount, at: App, turns: () => Turns | null) => void,
  options: {
    database?: string; generation?: string; appFile?: AppFile; after?: Area; file?: RetentionRoot["file"]; retained?: ReadonlyMap<string, FileEnrollment>;
    played?: PlayedOwner;
    pending?(app: App, state: WriterState, owner: RetentionOwner,
      after: Parameters<PhysicalWriter["pending"]>[1]): ReturnType<PhysicalWriter["pending"]>;
  } = {},
  tool = false,
  held?: Gate,
  job?: { answers: Answer[]; loads?: boolean; reservations?: Map<string, string>; calls?: ProducerCall[];
    compete?: { reserved: Gate; release: Gate }; ids?: () => string; stop?: (generation: string) => Promise<boolean> },
  correction?: Parameters<typeof bindCorrection>[1],
) {
  const model = scriptedModel(job?.answers ?? (tool ? [
    { pieces: [{ call: "todo", args: { items: [] } }] }, { pieces: [{ text: "B" }] },
  ] : [{ pieces: [...(held ? [{ hold: held }] : []), { text: "A" }, { text: "1" }] }, { pieces: [{ text: "B" }, { text: "2" }] }]),
    { contextWindow: 128_000, maxTokens: 4000, speaks: job?.loads ? { api: "openai-completions",
      compat: { supportsMidConvoSystemMessages: true, supportsMidConvoToolAdditions: true } } : undefined });
  const route: { prepare?: () => Promise<void> } = {};
  const state: WriterState & { admitted?: Admission; original?: Original; barred: boolean; revoked: boolean; batches: number;
    hidden?: boolean; closed: number; writer: string } = { barred: true, revoked: false, batches: 0,
    closed: 0, generation: options.generation ?? account.generation, grant: account.grant, writer: "first" };
  const roots = new Map([["thread", "ship"], ["second", "ship"], ["fleet", "ship"],
    ["alone", undefined], ["catalog", undefined], ["journey", "ship"], ["solo", undefined]]);
  for (const file of options.retained?.values() ?? []) {
    if (file.origin.kind === "session") roots.set(file.session, file.chat);
  }
  // A fresh disposable writer places one talk per empty seat. The storage
  // callback opens that claim. The independently approved tool allows
  // a single follow-up generation on that conversation. Reopens own none.
  const placed = new Map<string, string | null>();
  const conversations = new Map<string, number>();
  const continuation = new Set<string>();
  const { limits, registry } = facts();
  let db: App["db"] | undefined;
  const input: AuthorityMount = {
    limits: () => limits,
    registry: () => registry,
    catalog: (_, chat) => chat ? "fleet" : "catalog",
    store(o) {
      if (o.user !== OWNER) return;
      if (o.session.startsWith("talk-")) {
        if (!db?.query("SELECT 1 FROM talk WHERE user=? AND id=? AND chat IS ?").get(o.user, o.session, o.chat ?? null)) return;
      } else if (!roots.has(o.session) || roots.get(o.session) !== o.chat) return;
      return o.chat ? "dock" : "store-" + o.session;
    },
    seat(owner) {
      const store = input.store(owner);
      if (!store) return;
      return {
        current: () => ({ ...owner, store, writer: state.writer, generation: state.generation, attempt: "one" }),
        check(key) {
          if (key.kind !== "generation" || key.task <= 0 || key.conversation <= 0) return "unknown";
          const stamp = digest(key);
          if (placed.get(owner.session) === null) {
            conversations.set(owner.session, key.conversation);
            placed.set(owner.session, stamp);
          } else if (placed.get(owner.session) !== stamp && conversations.get(owner.session) === key.conversation
            && continuation.delete(owner.session)) placed.set(owner.session, stamp);
          return placed.get(owner.session) === stamp ? "owned" : "unknown";
        },
        interrupted: () => false,
      };
    },
    inventory: () => ({ scope: { ...account, generation: state.generation }, barred: state.barred, state: state.unavailable ? "unavailable" : "ready" }),
    async *pending() { yield []; state.batches++; },
    async recover() { throw Error("unexpected"); },
    open() { state.barred = false; },
    async close() { state.closed++; },
    async original(_, op) {
      if (state.original?.control.op !== op) return;
      return { current: () => state.revoked ? undefined : state.original, release() {} };
    },
    lead: (_, definition) => definition === "assistant" ? { id: "assistant-1", definition } : undefined,
    async enroll(request) {
      const { run, agent, scope } = request;
      const { session } = scope;
      if (request.inputDigest !== digest([session, run, agent.definition, "bay", null])) return;
      return {
        current: () => state.revoked ? undefined : {
          request, origin: { assignment: "voyage", attempt: "one", session, run, talk: session },
          submission: "ticket", checkpoint: "entry",
          basis: { scope: scope.path, reads: [], contracts: [], sources: [] },
          record: { role: "lead", session, withdrawn: [], parts: [] },
        },
        provenance: () => undefined,
        visible: () => false, external: () => "unknown",
        delivery: () => !state.revoked,
        release() {},
      };
    },
    work: current => ({
      async authorize() { return { allowed: false, reason: "forbidden" }; },
      async resolveRecipient() { return { resolved: false, reason: "unknown" }; },
      checkBasis: (scope, basis) => current()!.evidence.validate(scope, basis),
      record: (scope, event) => current()!.evidence.publish(scope, event),
    }),
    async hold(locator) {
      return {
        current: () => state.revoked && locator.kind !== "recover" ? undefined : state.admitted,
        provenance: state.admitted ? placement(state.admitted) : () => undefined,
        visible: (_, s, recipient, r) => s.user === OWNER && recipient === s.principal && r.space === path.space,
        external: (_, r) => r.id === "lost" ? "unknown" : "current",
        destination(db) {
          if (state.hidden && !db.inTransaction) return;
          return db.query("SELECT 1 FROM kv WHERE user=? AND key='docked' AND value='yes'").get(OWNER)
            ? ref("port") : undefined;
        },
        attest: () => false, observed: () => false,
        intake(db, event) { db.run("INSERT INTO kv VALUES(?,?,?)", [OWNER, event.id, event.seq]); },
        release() {},
      };
    },
  };
  const reservations = job?.reservations;
  if (reservations) input.reserveJob = async (owner, run, stop, previous) => {
    if (roots.has(owner.session) !== !!previous || reservations.has(run) || stop.aborted) return;
    const { session, chat } = owner;
    roots.set(session, chat);
    reservations.set(run, session);
    if (job?.compete && !job.compete.reserved.isOpen) {
      job.compete.reserved.open();
      await job.compete.release.opened;
    }
    let committed = false;
    const current = () => !stop.aborted && !state.revoked && reservations.get(run) === session;
    return {
      current,
      placed(input) {
        if (!current() || committed || input.run !== run || input.scope.session !== session || input.scope.chat !== chat) return false;
        if (previous && (previous.placement.task === input.task || previous.placement.conversation === input.conversation
          || previous.target.job !== run || !same(previous.placement.scope, input.scope))) return false;
        committed = true;
        placed.set(session, null);
        continuation.add(session);
        return true;
      },
      approved(_, call) { job?.calls?.push(call); return undefined; },
      release() { if (!committed && !previous) roots.delete(session); reservations.delete(run); },
    };
  };
  if (correction) roots.set("talk-preview", "ship");
  const retained = options.retained;
  const connect: RetentionConnect = async (at, stop) => {
    if (!retained) throw Error("missing inventory");
    db = at.db;
    configure?.(input, at, composition.turns);
    const owner = await physicalOwner(at, auth => auth === at.auth && auth.owner === OWNER && !state.unavailable
      ? { ...account, generation: state.generation, grant: state.grant } : undefined, {
      current: () => ({ scope: account, stamp: state.writer, stores: retained.size }),
      enrolled: file => [...retained.values()].find(item => item.file.dev === file.dev && item.file.ino === file.ino),
      original: () => undefined,
      async observe(hold) {
        const first = hold.current();
        if (!first?.barred) throw Error("missing held writer");
        const seat = input.seat({ user: OWNER, chat: first.chat, session: first.session });
        const initial = seat?.current();
        if (!seat || !initial || initial.store !== first.store || initial.generation !== first.scope.generation ||
          initial.attempt !== first.attempt) throw Error("missing seat");
        let closed = false;
        return {
          writer: {
            ...seat,
            current() {
              const held = hold.current();
              if (!closed && held && same(initial, seat.current())) return { ...initial, writer: held.writer };
            },
          },
          async pending(_, after) {
            if (closed || !hold.current()?.barred) throw Error("lost writer");
            state.batches++;
            return options.pending?.(at, state, owner, after) ?? { items: [], done: true };
          },
          close() { closed = true; },
        };
      },
      close: input.close,
    }, stop);
    if (options.played) {
      const { leadIssuer, limits, registry, hold, recover, work, live } = input;
      Object.assign(input, originalAuthority(at, { owner, turns: () => composition.turns() ?? undefined,
        played: options.played, leadIssuer, limits, registry, hold, recover, work, live }));
    }
    return { owner, authority: input };
  };
  const composition = compose({ resumeOnStart: false, open: () => { throw Error("offline"); },
    fetch: async (url, init) => {
      if (!job?.stop || url !== LUMIVERSE + "/api/v1/generate/stop" || init.method !== "POST"
        || typeof init.body !== "string") throw Error("offline");
      const { generation_id } = JSON.parse(init.body);
      if (typeof generation_id !== "string") throw Error("missing generation");
      return Response.json({ stopped: await job.stop(generation_id) });
    },
    ...(retained && { retention: connect }),
    harness: { ids: job?.ids, models: { models: () => rigModels([model]), agentModel: async () => { await route.prepare?.(); return model.agentModel("off"); } } } });
  const areas = composition.areas.map(area => area.name !== "turn" || retained ? area : { ...area, async mount(at: App) {
    db = at.db;
    configure?.(input, at, composition.turns);
    const file = options.file;
    if (file) {
      const owner = { user: OWNER, chat: "ship", session: "thread" };
      const writer = input.seat(owner)!;
      const { hold, enroll, close } = input;
      const retained = await mountRetention(at, {
        current: () => ({ scope: account, revision: "first", state: "ready" }),
        async *roots() {
          yield { owner, store: "dock", generation: account.generation, aliases: [], file, writer };
        },
        async *pending() { yield { keys: [], done: true }; },
        close,
      }, signal);
      Object.assign(input, retained);
      input.hold = async (...args) => {
        const held = await hold(...args);
        if (held) held.provenance = retained.provenance(held.provenance);
        return held;
      };
      input.enroll = async (...args) => {
        const held = await enroll?.(...args);
        if (held) held.provenance = retained.provenance(held.provenance);
        return held;
      };
    }
    const inventory = input.inventory;
    input.inventory = user => {
      const view = inventory(user);
      return { ...view, barred: view.barred || at.builds.writerBarred };
    };
    bindAuthority(at, input);
    if (correction) bindCorrection(at, correction);
    await area.mount!(at);
  } });
  if (options.after) areas.push(options.after);
  const lock = retained && await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  if (lock) areas.unshift({ name: "folder", stopping: () => lock.release() });
  const app = await bed.open({ areas, appFile: options.appFile, config: { lumiverse: { url: job?.stop || options.database ? LUMIVERSE : null, database: options.database ?? null, user: OWNER } } })
    .catch(error => { lock?.release(); throw error; });
  const turns = composition.turns()!;
  if (!retained) await app.writes.run(db => {
    const store = turns.store.user(OWNER);
    if (!store.chat("ship")) store.createChat({ id: "ship" });
    for (const id of ["thread", "second", "alone", ...(correction ? ["talk-preview"] : [])]) db.run(
      "INSERT OR IGNORE INTO talk(user,id,chat,opened) VALUES(?,?,?,?)", [OWNER, id, roots.get(id) ?? null, 30]);
  });
  const folders = await turns.chats.place(OWNER, "ship", { character: null, chat: { name: "Ship" } });
  const { created, seed } = turns.store.user(OWNER).chat("ship")!;
  const chatPlacement = { character: folders.character, folder: folders.chat, created, seed };
  const token = await app.auth.mintSession("web shell");
  const auth = app.auth.answer("page", token.token, "tcp")!;
  const authority = turns.authority!;
  const scope = await authority.read(auth, target, signal, async s => s);
  return { app, route, authority, lane: turns.lane, env: turns.env, harness: turns.harness, auth, state, store: turns.store,
    port: turns.env.authority!, scope, placed, turns, model, continuation, placement: chatPlacement };
}

async function bed() {
  const b = await makeBed();
  beds.push(b);
  return b;
}

function liveInputs(input: AuthorityMount) {
  const lifetime = new AbortController();
  const saved = new Map<string, Original>();
  const policy = { revoked: false, current: () => true, head: (original: Original) => original.live?.head };
  input.live = { activation: () => ({ lifetime: "tide", signal: lifetime.signal }) };
  input.original = async (_, op) => {
    const intent = saved.get(op);
    if (!intent) return;
    return {
      current: () => !policy.revoked && policy.current() && saved.get(op) === intent ? intent : undefined,
      head: () => policy.head(intent),
      release() {},
    };
  };
  return { saved, policy, lifetime, input };
}

function pressOf({ target, control }: Original) {
  const { expectedRev, ...rest } = control;
  return { ...rest, rev: expectedRev, generation: target.generation, chat: target.chat };
}

function talkPress(scope: TrustedRunScope, member: LiveSelection, op: string, attempt: string,
  variant: Extract<OwnerCommand, { kind: "pause" | "letGo" | "retry" | "runOn" }>): Original {
  const { session, generation, path: { epoch } } = scope;
  const { run, agent } = member;
  const rev = "wave";
  const id = "agent" in variant ? variant.agent : run;
  return {
    target: { chat: scope.chat ?? null, session, generation, rev, run, kind: "agent" in variant ? "agent" : "run", id },
    control: { op, expectedRev: rev, run, epoch, attempt }, variant,
    live: {
      scope, writer: "first", store: "dock", action: variant,
      head: { generation, rev, target: id, run, epoch, attempt, members: [member] },
      view: { scope: member.scope, run, generation, rev, what: "talk", agents: [agent], started: 1, held: false, sessions: [] },
    },
  };
}

function fileEnrollment(session: string, file: FileEnrollment["file"], placement: FileEnrollment["placement"],
  scene?: { scene: string; openedBy: string }): FileEnrollment {
  const chat = scene || session === "thread" || session === "fleet" ? "ship" : undefined;
  const aliases = scene || session === "fleet" ? ["second", "thread"] : chat ? ["second"] : [];
  return {
    scope: structuredClone(account), session, file, chat, placement, store: chat ? "dock" : "store-" + session,
    earlier: false, attempt: "one", history: [], members: aliases.length + 1,
    origin: scene ? { kind: "session", scene: scene.scene, openedBy: scene.openedBy } :
      session === "catalog" || session === "fleet" ? { kind: "catalog" } : { kind: "talk", opened: 30 },
    async aliases(after, rows) {
      const remaining = aliases.filter(id => !after || id > after);
      return { items: remaining.slice(0, rows).map(session => ({ session, origin: { kind: "talk", opened: 30 } })),
        done: remaining.length <= rows };
    },
  };
}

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

function running(root: TurnRequest["scope"], run: string, adapterGeneration: string, lead: string,
  stop = new AbortController(), over = Promise.withResolvers<void>()): import("../../src/turn/runs").Run {
  return {
    ...root, traceRun: run, id: "turn-run", generation: adapterGeneration, lead, target: null, swipe: null, kind: "new",
    status: "running", received: 1, started: 2, firstWord: null, released: null, finished: null, ended: null,
    intent: null, thinking: [], withoutIntent: false, intake: null, wait: null, folder: null, usage: null,
    lookups: { searches: 0, reads: 0 }, reply: "", progress: [], error: null, stoppedBy: null, lastText: false,
    notGiven: [], base: "", saved: null, settled: null, held: null, mark: null, intentRecord: null,
    stop, over: over.promise, firstCall: 2, leadCall: { failed: null, open: { heard: false } },
  };
}

for (const mode of ["release", "stale", "wrong bytes", "actor", "deny", "withdraw", "replace", "cancel", "turn", "lane", "early"]) test("fresh protected lead " + mode, async () => {
  const b = await bed();
  const chat = "ship";
  // Register an empty scene on the actual chat file. Only its unrelated
  // Talk has ever opened a Pi session when the first Answer is offered.
  const seed = await mounted(b);
  const scene = await seed.app.writes.run(() => {
    const store = seed.store.user(OWNER);
    const turn = store.beginTurn({ chat, kind: "normal" }).id;
    return store.openSession({ chat, scene: "bay", turn });
  });
  await seed.harness.sessions.opensWith({ user: OWNER, chat, session: "thread" }, "thread");
  const path = await seed.env.durable!.file({ user: OWNER, chat });
  const active = mode === "turn" || mode === "lane" || mode === "early";
  if (active) await seed.app.secrets.write("lumiverse", { user: OWNER, username: "bay", token: crypto.randomUUID(), savedAt: b.clock.now });
  await seed.app.close();
  const { dev, ino } = await lstat(path, { bigint: true });
  const session = scene.id;
  const file = fileEnrollment(session, { dev, ino }, seed.placement, scene);
  const retained = new Map([[session, file]]);
  const stops: string[] = [];
  const placements = new Set<string>();
  let previous: { turn: string; lead: ProducerLeadSession; writer: string } | undefined;
  for (const step of mode === "release" ? [1, 2] : [1]) {
    const actor = { definition: "co-gm", key: "co-gm", agentLane: "gm", tier: "staff" };
    let assignment: TurnRequest;
    let admitted: Admission | undefined;
    let enrollment: ProducerLeadSession | undefined;
    let issued!: ReturnType<typeof liveInputs>;
    let ticket = false, submitted = false, opens = 0, released = 0, attached = 0, retired = 0;
    let current = true;
    let offered = 0;
    const halt = new AbortController();
    const output = "B";
    const hash = new Bun.CryptoHasher("sha256").update(output).digest("hex");
    const placing = mode === "release" || mode === "stale" || mode === "wrong bytes";
    const beforeModel = gate();
    const waiting = gate();
    const over = Promise.withResolvers<void>();
    const adapterGeneration = crypto.randomUUID();
    const registry = { rev: "active", roles: [], predicates: [],
      actions: [...Object.values(registration.policy).flatMap(r => r.actions), "reply.release"] };
    const reply = replying(output, "A");
    if (typeof reply === "function" || !("pieces" in reply)) throw Error("missing");
    const first = await mounted(b, input => {
      issued = liveInputs(input);
      input.registry = () => registry;
      input.leadIssuer = { fresh: true, registration: () => registration,
        original: scope => ticket && same(scope, assignment.scope) ? admitted?.producer : undefined };
      const seat = input.seat;
      input.seat = owner => {
        const writer = seat(owner);
        if (!writer || owner.session !== session) return writer;
        return { ...writer, check: key => attached && key.conversation === enrollment?.conversation ? writer.check(key) : "unknown" };
      };
      const hold = input.hold;
      input.hold = async (lookup, stop) => {
        const owner = await hold(lookup, stop);
        if (!owner) return;
        if (lookup.kind === "producer") {
          const a = admitted;
          if (!ticket || !a || !same(lookup.producer, a.producer)) return;
          const { scope, root, store, origin, basis, leadAccess, agent, run } = a;
          const approved = () => current && ticket && admitted === a && !stop.aborted;
          owner.current = () => approved() ? a : undefined;
          owner.visible = (_, s, recipient, r) => approved() && same(s, scope) && recipient === a.recipient &&
            ([scope.grant, ...basis.sources, ...basis.contracts, ...a.enrollment?.record.proofs ?? [], unit?.approval.release?.part]
              .some(item => item && same(item, r)) || r.kind === "window" && r.id === leadAccess?.draft.target.id && r.rev === head);
          if (!leadAccess || !agent || !run || "root" in origin) return owner;
          const member = leadAccess.member;
          owner.liveActor = {
            member: () => approved() ? member : undefined,
            observe() {
              opens++;
              attached++;
              first.placed.set(session, null);
              beforeModel.open();
              return () => { attached--; retired++; };
            },
            retained(op) {
              const original = issued.saved.get(op);
              if (approved() && original && !issued.policy.revoked) return { original };
            },
          };
          owner.draftRevision = () => approved() ? head : undefined;
          owner.releaseUnit = (db, request, bindingRev, candidate) => {
            if (mode === "release" && !unit) {
              expect(automatic(a, request, candidate)).toBe(true);
              expect(automatic(a, request)).toBe(false);
              expect(automatic(a, { ...request, order: 1 }, candidate)).toBe(false);
              expect(automatic(a, { ...request, digest: digest("other") }, candidate)).toBe(false);
              for (const change of [{ final: false }, { names: ["other"] }, { lead: candidate.lead + 1 },
                { sha256: digest("other") }, { writer: 1 }, { file: { path: "other", hash: candidate.sha256 } }])
                expect(automatic(a, request, { ...candidate, ...change })).toBe(false);
              expect(automatic(a, request, { ...candidate, form: "message" })).toBe(false);
            }
            const permit = leadAccess.output;
            if (!approved() || db !== first.app.db || !permit || !enrollment || !head || !request.expected
              || request.expected.id !== leadAccess.draft.target.id || request.expected.rev !== head
              || request.digest !== digest(["tags", true, [], hash, enrollment.conversation, null, null])) return;
            const { key, incarnation, conversation } = enrollment;
            const release = { windows: ["reply"], lead: key, sessions: [{ key, incarnation, conversation }], bindingRev };
            const part = { space: scope.path.space, kind: "reply-part", id: digest([scope.path, scope.generation, request.expected.id, 0]),
              rev: digest([request, { op: permit.op, sources: [], release }]), digest: mode === "wrong bytes" ? digest("wrong") : hash };
            const action = "reply.release";
            const intent = { op: permit.op, index: 0, kind: action, actor: scope.principal, target: part.id,
              origin, basis, argsDigest: digest([part, 0]) };
            const next: applicationAuthority.Unit = { request: { mode: "peer", action, intent },
              policy: leadAccess.policy, empty: permit.binding.empty, approval: { release: { part, order: 0 }, checks: [],
                resources: [part.id], pinned: [leadAccess.policy, permit.binding.empty], bindingRev } };
            if (!unit) unit = next;
            if (same(unit, next)) return unit;
          };
          owner.destination = (_, intent) => approved() && same(intent, unit?.request.intent) ? unit?.approval.release?.part : undefined;
          owner.provenance = (db, s, event) => {
            if (db.inTransaction && approved() && same(s, scope) && same(event.value, unit?.request))
              return { complete: true, sources: [{ chat, kind: "scope" }], peers: [{ store, generation: scope.generation, chat, session: root }] };
          };
          return owner;
        }
        if (lookup.kind !== "turn" || submitted || !same(assignment.scope, lookup.scope)) return;
        const { scope, root, store } = lookup.address;
        const { path, generation } = scope;
        const { turn } = assignment.scope;
        const origin = { assignment: "voyage", session, attempt: "one" };
        const inputDigest = digest([assignment]);
        const basis: Admission["basis"] = { scope: path, reads: [], contracts: [], sources: [] };
        if (placing) {
          const declared = (await first.harness.definitions.workflows(assignment.scope)).find(w => w.name === "request" && !w.header.contracts)!;
          const file = await first.env.files.readBytes(assignment.scope, declared.path, { offset: 0, length: facts().limits.documentBytes });
          if (file.status !== "bytes" || file.data.length !== file.size) throw Error("unresolved");
          basis.contracts = [{ space: path.space, kind: "workflow", id: declared.name, rev: file.hash,
            digest: digest({ path: declared.path, level: declared.level, hash: file.hash }) }];
        }
        const target = { space: path.space, kind: "turn", id: turn, rev: generation, digest: inputDigest };
        const prior: Admission = { ...facts(), registry, scope, store, root, origin, basis, run: undefined,
          use: { kind: "evidence", action: "record", target } };
        owner.current = () => current && !stop.aborted ? prior : undefined;
        owner.visible = (_, s, recipient, r) => same(s, scope) && recipient === scope.principal &&
          [scope.grant, ...basis.sources, ...basis.contracts].some(item => same(item, r));
        owner.admitLead = async (input, signal) => {
          offered++;
          const { run, agent } = input;
          if (mode === "deny" || submitted || !same(assignment, input.request) || !same(input.scope, scope)
            || !same(agent, { ...actor, id: agent.id }) || signal.aborted) return;
          ticket = submitted = true;
          return {
            current: () => ticket && current,
            release() { released++; ticket = false; },
            async enroll(lead) {
              enrollment = lead;
              if (!current || signal.aborted) return;
              const agent = mode === "actor" ? { ...input.agent, id: "changed" } : input.agent;
              const work = { ...origin, run, conversation: String(lead.conversation) };
              const checkpoint = digest(["absent", path, work]);
              const p = { ...producer, run, checkpoint, submission: crypto.randomUUID() };
              const base = { ...prior, origin: work, run, producer: p, checkpoint };
              const policy = { ...ref("policy"), space: path.space };
              const membership = { ...ref("membership"), space: path.space };
              const member: LiveSelection = { kind: "lead", scope: assignment.scope, tag: turn, id: agent.id,
                generation, agent, run, incarnation: lead.incarnation };
              const action = { kind: "make", name: "reply", by: agent, made: { life: "turn", members: [] } };
              admitted = { ...base, actor: agent.id, agent, recipient: agent.id,
                enrollment: { request: { scope, store, root, writer: lookup.writer, run, agent, inputDigest },
                  basis, checkpoint, origin: work, submission: p.submission,
                  record: { lead: mode === "replace" ? { ...lead, incarnation: "changed" } : lead, role: "lead", session, parts: [], proofs: [membership, policy], withdrawn: [] } },
                use: { kind: "evidence", action: "record", target: { ...target, rev: run } },
                leadAccess: { registration, member, policy, membership, permissions: [],
                  reads: [{ kind: "detail", field: "head", target: { space: path.space, kind: "window-call", id: "reply",
                    rev: generation, digest: digest(["head", "reply", {}]) } }],
                  draft: { target: { name: "reply", id: crypto.randomUUID(), life: "turn", state: "active",
                    membership: membership.rev, access: policy.rev }, members: [{ as: "owner", who: "@" + agent.key }],
                    rights: placing ? ["create", "read", "release"] : ["create", "read"], aliases: [], children: [] },
                  make: { request: { by: agent, run, order: 0, action: "make", expected: null, digest: digest([action, null]) },
                    permit: { op: crypto.randomUUID(), sources: [] } },
                  output: placing ? { form: "tags", op: crypto.randomUUID(),
                    binding: { op: p.submission, workflow: basis.contracts[0]!, empty: basis.contracts[0]!, comparison: basis.contracts[0]! }, sources: [] } : undefined } };
              if (active) await first.app.writes.run(db => {
                db.run("INSERT INTO turn_ledger_piece(user,turn,id,run,agent,definition,state,started) VALUES(?,?,?,?,?,?,?,?)",
                  [OWNER, turn, "piece", run, agent.id, agent.definition, "working", 2]);
                first.turns.runs.hold(running(assignment.scope, run, adapterGeneration, actor.key, halt, over));
              });
              if (mode === "withdraw") current = false;
              if (mode === "cancel") halt.abort();
              return p;
            },
          };
        };
        return owner;
      };
    }, { retained }, false, undefined, { answers: [{ pieces: [{ hold: waiting }, ...reply.pieces] }],
      stop: active ? async generation => { stops.push(generation); return true; } : undefined });
    let unit: applicationAuthority.Unit | undefined, head: string | undefined;
    const { app, store, harness, model, auth } = first;
    const turn = await app.writes.run(db => {
      const id = previous ? store.user(OWNER).beginTurn({ chat, kind: "normal" }).id : scene.openedBy;
      db.run("INSERT INTO turn_ledger(user,turn,chat,session,message,created) VALUES(?,?,?,?,?,?)", [OWNER, id, chat, session, "entry", step]);
      return id;
    });
    const scope = { user: OWNER, chat, session, turn };
    assignment = { scope, lead: actor.key, kind: "new", parent: previous?.turn ?? null,
      prompt: [{ role: "user", content: "B" }], carry: "nothing", since: [], briefing: [] };
    let deliveries = 0;
    for (const key of placements) expect(app.db.query("SELECT 1 FROM kv WHERE user=? AND key=?").get(OWNER, key)).toBeTruthy();
    const sink: ReplySink = { progress() {}, finish() {}, error() {}, content() { throw Error("legacy"); },
      async accepted(part, span, delta) {
        expect(ticket && current && attached === 1).toBe(true);
        expect(part.run).toBe(admitted!.run!);
        expect(part.part).toEqual(unit!.approval.release!.part);
        expect(delta).toBe(output);
        deliveries++;
        const key = digest([part, span]);
        const inserted = await app.writes.run(db => db.run(
          "INSERT OR IGNORE INTO kv(user,key,value) VALUES(?,?,?)", [OWNER, key, JSON.stringify(delta)]).changes);
        if (!inserted) return "duplicate";
        placements.add(key);
        return "placed";
      } };
    await expect(harness.answer(assignment, { ...sink, accepted: undefined }, signal)).rejects.toThrow("forbidden");
    await expect(harness.answer({ ...assignment, carry: "records" }, sink, halt.signal)).rejects.toThrow("forbidden");
    const answer = harness.answer(assignment, sink, halt.signal);
    try {
      if (active || placing) {
        const ended = answer.then(r => { throw Error(r.status); });
        await Promise.race([beforeModel.opened, ended]);
        expect(attached).toBe(1);
        expect(model.requests).toHaveLength(0);
        if (mode !== "early") await Promise.race([model.received(1), ended]);
        const a = admitted!;
        const { run, agent } = a;
        if (!run || !agent || !enrollment) throw Error("missing");
        if (active) {
          const { generation, path: { attempt, epoch } } = a.scope;
          const lane = mode === "lane";
          const id = lane ? "gm" : turn;
          const item: Original = {
            target: { kind: lane ? "lane" : "turn", id, session, run, chat, generation, rev: run, turn },
            control: { op: "halt", run, epoch, attempt, expectedRev: run, turn, sessionIncarnation: enrollment.incarnation },
            variant: lane ? { kind: "stopLane", lane: id } : { kind: "stopTurn", turn },
            live: { scope: a.scope, writer: a.enrollment!.request.writer, store: a.store, confirmTurn: turn, adapterGeneration,
              action: lane ? { kind: "stopLane", lane: id, chat } : { kind: "stopTurn", run },
              view: { scope, run, generation, rev: run, what: "turn", agents: [agent], started: 1, held: false, sessions: [] },
              head: { target: id, members: [a.leadAccess!.member], run, turn, generation, epoch, attempt, rev: run,
                sessionIncarnation: enrollment.incarnation } },
          };
          issued.saved.set(item.control.op, item);
          const send = () => {
            if (!lane) return stopRun(first, item, "turn");
            const route = app.routes.fix().get("/api/v1/chats/:chat/lanes/:lane/stop")?.get("POST")?.route;
            if (!route || !("handle" in route)) throw Error("missing");
            return route.handle({ auth, user: OWNER, signal, params: { chat, lane: "gm" }, query: {},
              body: { press: { ...pressOf(item), confirmTurn: turn } } });
          };
          expect(await send()).toMatchObject({ receipt: { state: "effective" } });
          expect(await answer).toMatchObject({ status: "stopped" });
          expect(await send()).toMatchObject({ receipt: { state: "effective" } });
          expect(stops).toEqual([adapterGeneration]);
        } else {
          const read = await first.authority.produce(a.producer!, signal, s => harness.windows.head!({ ...s, chat }, "reply"));
          if ("unavailable" in read) throw Error("unavailable");
          head = mode === "stale" ? "replaced" : read.revision;
          waiting.open();
          const result = await answer;
          if (mode !== "release") {
            expect(result.released).toBe(false);
            expect(!!unit).toBe(mode === "wrong bytes");
          } else {
            expect(result).toMatchObject({ status: "released", released: true, reply: output });
            expect(placements.size).toBe(step);
          }
          if (previous) {
            expect(a.enrollment!.request.writer).not.toBe(previous.writer);
            expect(enrollment.incarnation).toBe(previous.lead.incarnation);
            expect(enrollment.conversation).toBe(previous.lead.conversation);
            expect(enrollment.turnId).not.toBe(previous.lead.turnId);
          }
          previous = { turn, lead: enrollment, writer: a.enrollment!.request.writer };
        }
        await expect(harness.answer(assignment, sink, signal)).rejects.toThrow("forbidden");
        expect(model.requests).toHaveLength(mode === "early" ? 0 : 1);
        expect(retired).toBe(1);
      } else {
        waiting.open();
        expect((await answer).released).toBe(false);
        expect(model.requests).toHaveLength(0);
        expect(opens).toBe(0);
      }
      expect(offered).toBe(1);
      expect(released).toBe(mode === "deny" ? 0 : 1);
      expect(ticket).toBe(false);
      expect(attached).toBe(0);
      expect(deliveries).toBe(mode === "release" ? 1 : 0);
      expect(placements.size).toBe(mode === "release" ? step : 0);
    } finally {
      over.resolve();
      waiting.open();
      halt.abort();
      await answer;
      await app.close();
      expect(first.state.closed).toBe(1);
    }
  }
});

async function existingTurn(b: Bed, session: string, chat: string, lead: string) {
  // The pre-enrolled path needs a conversation from a completed turn.
  const model = scriptedModel([replying("A", "A")], { contextWindow: 128_000, maxTokens: 4000 });
  const composition = compose({ resumeOnStart: false, fetch: async () => { throw Error("offline"); },
    harness: { models: { models: () => rigModels([model]), agentModel: async () => model.agentModel("off") } } });
  const app = await b.open({ areas: composition.areas, config: { lumiverse: { url: null, user: OWNER } } });
  try {
    const { store, chats, harness } = composition.turns()!;
    const turn = await app.writes.run(() => {
      store.user(OWNER).createChat({ id: chat });
      return store.user(OWNER).beginTurn({ chat, kind: "normal" }).id;
    });
    await chats.place(OWNER, chat, { character: null, chat: { name: "Ship" } });
    const scope = { user: OWNER, session, chat, turn };
    const outcome = await harness.answer({ scope, lead, kind: "new", prompt: [{ role: "user", content: "A" }],
      carry: "nothing", since: [], briefing: [] }, { progress() {}, content() {}, finish() {}, error() {} }, signal);
    expect(outcome.status).toBe("released");
    const point = await harness.sessions.releasePoint(scope);
    if (!point?.lead) throw Error("no lead");
    await app.secrets.write("lumiverse", { user: OWNER, username: "bay", token: crypto.randomUUID(), savedAt: b.clock.now });
    return { turn, conversation: String(point.lead.conversation) };
  } finally { await app.close(); }
}

for (const lane of [false, true]) for (const joined of [true, false]) test("the authenticated " + (lane ? "lane" : "turn") +
  (joined ? " Stop cancels the original generation on a protected Answer" : " Stop owner requires the complete lead selection before cancellation"), async () => {
  const run = "crossing";
  const chat = "ship";
  const session = "journey";
  const agent = { id: "leader", definition: "co-gm", key: "co-gm", agentLane: "gm", tier: "staff" };
  let issuer!: ReturnType<typeof liveInputs>;
  const b = await bed();
  const previous = joined && await existingTurn(b, session, chat, agent.definition);
  const held = gate();
  const ids = [run, agent.id];
  const p = { ...producer, run };
  const registry = { rev: "active", roles: ["keeper"], predicates: [],
    actions: Object.values(registration.policy).flatMap(r => r.actions) };
  let policyNow = registration;
  let admitted: Admission | undefined;
  const cancelled: string[] = [];
  let confirm = async () => true;
  let enrolled = false;
  const first = await mounted(b, input => {
    issuer = liveInputs(input);
    if (!previous) return;
    const seat = input.seat;
    input.seat = owner => {
      const writer = seat(owner);
      if (!writer || owner.session !== session) return writer;
      return { ...writer, check: key => {
        return enrolled && String(key.conversation) === previous.conversation ? writer.check(key) : "unknown";
      } };
    };
    input.leadIssuer = { registration: () => policyNow,
      original: where => admitted && digest(where) === digest(admitted.leadAccess!.member.scope) ? p : undefined };
    input.registry = () => registry;
    const hold = input.hold;
    input.hold = async (lookup, signal) => {
      const owner = await hold(lookup, signal);
      if (!owner || lookup.kind !== "producer" || digest(lookup.producer) !== digest(p)) return;
      owner.current = () => admitted;
      owner.visible = (_, scope, recipient, ref) => recipient === agent.id && digest(admitted?.scope) === digest(scope)
        && [scope.grant, ...admitted?.enrollment?.record.proofs ?? []].some(r => digest(r) === digest(ref));
      owner.liveActor = {
        member: () => admitted?.leadAccess?.member,
        observe() {
          // One newly placed submission for the known released conversation.
          first.placed.set(session, null);
          enrolled = true;
          return () => { enrolled = false; };
        },
        retained(op) {
          const original = issuer.saved.get(op);
          if (original && !issuer.policy.revoked) return { original };
        },
      };
      return owner;
    };
  }, {}, false, undefined, { ids: () => ids.shift() ?? crypto.randomUUID(), answers: [{ pieces: [{ hold: held }, { text: "B" }] }],
    stop: joined ? async generation => { cancelled.push(generation); return confirm(); } : undefined });
  const { app, turns, auth, authority, env, store } = first;
  const turn = await app.writes.run(db => {
    const t = store.user(OWNER).beginTurn({ chat, kind: "normal" });
    db.run("INSERT INTO turn_ledger(user,turn,chat,session,message,created) VALUES(?,?,?,?,?,?)",
      [OWNER, t.id, chat, session, "entry", 1]);
    db.run("INSERT INTO turn_ledger_piece(user,turn,id,run,agent,definition,state,started) VALUES(?,?,?,?,?,?,?,?)",
      [OWNER, t.id, "piece", run, agent.id, agent.definition, "working", 2]);
    return t.id;
  });
  const scope = await authority.read(auth, { kind: "run", id: run, run, turn, chat, session,
    operation: "run-heads", generation: account.generation, depth: "summary" }, signal, async s => s);
  const { generation, path: { attempt, epoch } } = scope;
  const sessionIncarnation = "first";
  const adapterGeneration = "outbound";
  const root = { user: OWNER, session, chat, turn };
  const member = { id: "holder", kind: "lead", agent, generation, run, scope: root, tag: turn, incarnation: sessionIncarnation } satisfies LiveSelection;
  const child = { ...member, kind: "helper", id: "crew", ownedBy: member.id,
    agent: { id: "mate", definition: "mate" } } satisfies LiveSelection;
  const job = { id: "independent", kind: "job", agent: { id: "porter", definition: "porter", job: "cargo" },
    generation, run: "cargo", scope: root, tag: turn, job: "cargo" } satisfies LiveSelection;
  const over = Promise.withResolvers<void>();
  const active = running(root, run, adapterGeneration, agent.key, undefined, over);
  turns.runs.hold(active);
  const launch = async () => {
    if (!previous) throw Error("missing prior turn");
    const origin = { ...work, session, run, conversation: previous.conversation };
    const basis = { scope: scope.path, sources: [], reads: [], contracts: [] };
    const request = { scope: root, parent: previous.turn, lead: agent.key, kind: "new", prompt: [{ role: "user", content: "B" }],
      carry: "nothing", since: [], briefing: [] } satisfies TurnRequest;
    const inputDigest = digest(request);
    const policy = { ...ref("policy"), rev: "owner", space: scope.path.space };
    const membership = { ...ref("roster"), rev: "roster", space: scope.path.space };
    const proof = { ...ref("keeper"), space: scope.path.space };
    const action = { kind: "make", name: "reply", by: agent, made: { life: "turn", members: [] } };
    const record = { role: "lead", session, proofs: [policy, membership, proof], parts: [], withdrawn: [] } satisfies ProducerRecord;
    const draft = { id: crypto.randomUUID(), name: "reply", life: "turn", state: "active",
      membership: "roster", access: "owner" } satisfies WindowTarget;
    admitted = { ...facts(), scope, root: session, store: p.store, run, agent, actor: agent.id, recipient: agent.id,
      registry,
      basis, origin, checkpoint: p.checkpoint, producer: p,
      enrollment: { request: { scope, root: session, store: p.store, writer: "first", run, agent, inputDigest },
        origin, basis, checkpoint: p.checkpoint, submission: p.submission, record },
      leadAccess: { registration, membership, policy, member, role: { name: "keeper", proof },
        draft: { target: draft, rights: ["read", "create"], members: [{ who: "@" + agent.key, as: "owner" }], aliases: [], children: [] },
        make: { request: { by: agent, run, action: "make", expected: null, order: 0, digest: digest([action, null]) },
          permit: { op: crypto.randomUUID(), sources: [] } },
        reads: [{ kind: "detail", field: "head", target: { space: scope.path.space, kind: "window-call", id: "reply",
          rev: generation, digest: digest(["head", "reply", {}]) } }], permissions: [] },
      use: { kind: "evidence", action: "record", target: { space: scope.path.space, kind: "turn", id: turn, rev: run, digest: inputDigest } } };
    const sink = { progress() {}, content() { throw Error("unexpected"); }, finish() {}, error() {} };
    const original = admitted;
    const access = original.leadAccess!;
    const facet = first.port.producer!.contractTools!;
    const refused = async () => {
      await expect(first.harness.answer(request, sink, signal)).rejects.toThrow("forbidden");
      expect(first.model.requests).toHaveLength(0);
    };
    admitted = undefined;
    await refused();
    admitted = { ...original, enrollment: { ...original.enrollment!, record: { ...record, proofs: [policy, membership] } } };
    await refused();
    admitted = { ...original, leadAccess: { ...access, role: { name: "other", proof } } };
    await refused();
    admitted = { ...original, leadAccess: { ...access, draft: { ...access.draft, members: [{ who: "@other", as: "owner" }] } } };
    await refused();
    admitted = original;
    policyNow = { ...registration, rights: { ...registration.rights, window: "changed" } };
    await refused();
    policyNow = registration;
    await expect(authority.produce(p, signal, () => facet.enter(access.reads[0], async () => {
      const before = facet.current()!;
      await Promise.resolve();
      admitted = { ...original, leadAccess: { ...access, draft: { ...access.draft, target: { ...draft, access: "other" } } } };
      expect(before.current()).toBe(false);
    }))).rejects.toThrow("stale");
    admitted = original;
    await expect(first.harness.answer({ ...request, parent: null }, sink, signal)).rejects.toThrow();
    return first.harness.answer(request, sink, active.stop.signal);
  };
  const issue = (op: string) => {
    const rev = joined ? run : "first";
    const id = lane ? "gm" : turn;
    const item: Original = {
      target: { kind: lane ? "lane" : "turn", id, session, run, chat, generation, rev, turn },
      control: { op, run, epoch, attempt, expectedRev: rev, turn, sessionIncarnation },
      variant: lane ? { kind: "stopLane", lane: id } : { kind: "stopTurn", turn },
      live: { scope, writer: "first", store: "dock", confirmTurn: turn, adapterGeneration,
        action: lane ? { kind: "stopLane", lane: id, chat } : { kind: "stopTurn", run },
        view: { scope: root, run, generation, rev, what: "turn", agents: [agent], started: 1, held: false, sessions: [] },
        head: { target: id, members: joined ? [member] : [member, job, child], run, turn, generation, epoch, attempt, rev, sessionIncarnation } },
    };
    issuer.saved.set(op, item);
    return item;
  };
  const send = async (item: Original) => {
    if (!lane) return stopRun(first, item, "turn");
    const route = app.routes.fix().get("/api/v1/chats/:chat/lanes/:lane/stop")?.get("POST")?.route;
    if (!route || !("handle" in route)) throw Error("missing");
    return route.handle({ auth, user: OWNER, signal, params: { chat, lane: "gm" }, query: {},
      body: { press: { ...pressOf(item), confirmTurn: item.live!.confirmTurn } } });
  };
  const chatStop = async (item: Original) => {
    const route = app.routes.fix().get("/api/v1/chats/:chat/turns/:turn/stop")?.get("POST")?.route;
    if (!route || !("handle" in route)) throw Error("missing");
    const { turn: _turn, chat: _chat, ...query } = pressOf(item);
    return route.handle({ auth, user: OWNER, signal, params: { chat, turn }, query: { ...query, confirmTurn: turn }, body: undefined });
  };
  if (!joined) turns.lane.stopAdapter = async (user, selected, trace) => {
    const target = turns.runs.running(user, selected);
    if (!target || target.traceRun !== trace || !target.generation) return false;
    cancelled.push(target.generation);
    return confirm();
  };
  const owner = env.owner!;
  const cancel = owner.live!.cancelLead!;
  async function rejected() {
    const missing = issue("missing");
    delete missing.live!.confirmTurn;
    await expect(send(missing)).rejects.toThrow();
    const wrong = issue("wrong");
    wrong.live!.confirmTurn = "other";
    await expect(send(wrong)).rejects.toThrow();
    const changed = issue("changed");
    changed.live!.adapterGeneration = "other";
    await expect(send(changed)).rejects.toThrow("stale");
    issuer.policy.head = original => ({ ...original.live!.head, members: [{ ...member, id: "new" }] });
    expect(await send(issue("replacement"))).toMatchObject({ receipt: { state: "refused" } });
    if (!lane) {
      const original = issue("confirmed");
      expect(await chatStop(original)).toMatchObject({ stopped: false, receipt: { state: "refused", op: "confirmed", requested: "stopTurn" } });
      issuer.policy.revoked = true;
      await expect(chatStop(original)).rejects.toThrow();
      issuer.policy.revoked = false;
    }
    issuer.policy.head = original => original.live?.head;
    expect(cancelled).toHaveLength(0);
  }
  try {
    if (joined) {
      const answer = launch();
      try {
        await Promise.race([first.model.received(1), answer.then(value => { throw Error(JSON.stringify(value)); })]);
        await rejected();
        expect(enrolled).toBe(true);
        const facet = first.port.producer!.contractTools!;
        const access = admitted!.leadAccess!;
        const granted = access.reads[0];
        const inspect = () => authority.produce(p, signal, async scope => {
          const before = facet.current()!;
          expect(before.entries).toEqual([access.draft]);
          expect(before.role).toBe("keeper");
          expect(before.reply!({ ...access.make.request, order: 1 })).toBeUndefined();
          expect(before.writable(access.draft.target, "release")).toBe(false);
          const result = await first.harness.windows.head!({ ...scope, chat }, "reply");
          expect(result).toMatchObject({ life: "turn", name: "reply", generation });
          expect(await first.harness.windows.head!({ ...scope, chat }, "other")).toHaveProperty("unavailable");
          const nested = await facet.enter(granted, async () => {
            const held = facet.current()!;
            const lease = await first.port.acquire();
            try {
              expect(before.writable(access.draft.target, "create")).toBe(false);
              expect(held.use).toEqual(granted);
              expect(lease?.use).toEqual(granted);
              expect(held.current()).toBe(true);
              expect(held.writable(access.draft.target, "create")).toBe(false);
              return held;
            } finally { lease?.release(); }
          });
          expect(nested.current()).toBe(false);
          expect(facet.current()?.use).toEqual(before.use);
          return before;
        });
        expect((await inspect()).current()).toBe(false);
        const item = issue("ordered");
        const entered = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        confirm = async () => { entered.resolve(); await resume.promise; return true; };
        issuer.policy.revoked = true;
        await expect(send(item)).rejects.toThrow();
        issuer.policy.revoked = false;
        expect(cancelled).toHaveLength(0);
        const pending = send(item);
        try {
          await Promise.race([entered.promise, pending.then(value => { throw Error(JSON.stringify(value)); })]);
          expect(await readDecision(first, item)).toMatchObject({ receipt: { state: "pending" } });
          expect(await send(item)).toMatchObject({ receipt: { state: "pending" } });
          expect(enrolled).toBe(true);
        } finally { resume.resolve(); }
        const sent = await pending;
        expect(sent).toMatchObject({ done: true, receipt: { state: "effective", affected: [member.id] } });
        expect(await answer).toMatchObject({ status: "stopped" });
        expect(await send(item)).toEqual(sent);
        expect(await readDecision(first, item)).toMatchObject({ receipt: { state: "effective" } });
        expect(cancelled).toEqual([adapterGeneration]);
        expect(enrolled).toBe(false);
      } finally {
        held.open();
        active.stop.abort();
        await answer;
      }
      return;
    }
    await rejected();
    // No physical enrolled lead on this seat. A real command cannot use
    // the R record by itself to cancel or deliver a Stop.
    const absent = issue("absent");
    expect(await send(absent)).toMatchObject({ receipt: { state: "refused" } });
    expect(cancelled).toHaveLength(0);

    // Exercise the host half independently at the mounted owner boundary.
    const deliver = async (item: Original, pinned = () => true) => {
      const { target, control, variant, live } = item;
      return authority.command(auth, target, control, variant, signal, async (scope, bind) => {
        const candidate = { scope, control, variant, argsDigest: digest({ scope, control, variant }) };
        bind(captureLead(turns, scope, live!.action, control, live!.adapterGeneration));
        const input = { candidate, lead: member, selected: [member, child], current: pinned };
        expect(await cancel(input)).toBeUndefined();
        expect(await owner.authorize(candidate, "admission")).toBe(true);
        expect(await owner.authorize(candidate, "effect")).toBe(true);
        expect(await cancel({ ...input, selected: [member] })).toBeUndefined();
        expect(await cancel({ ...input, selected: [member, child, job] })).toBeUndefined();
        expect(await cancel({ ...input, lead: { ...member, tag: "other" } })).toBeUndefined();
        expect(await cancel({ ...input, candidate: { ...candidate, argsDigest: digest("other") } })).toBeUndefined();
        const result = await cancel(input);
        expect(await cancel(input)).toBeUndefined();
        return result;
      }, digest(item));
    };
    expect(await deliver(issue("exact"))).toEqual({ cancelled: true, confirmedTurn: turn });
    expect(cancelled).toEqual([adapterGeneration]);
    confirm = async () => false;
    expect(await deliver(issue("lost"))).toBeUndefined();
    let pinned = true;
    confirm = async () => { pinned = false; return true; };
    expect(await deliver(issue("revoked"), () => pinned)).toBeUndefined();
    confirm = async () => {
      issuer.policy.head = original => ({ ...original.live!.head, members: [member, child] });
      return true;
    };
    expect(await deliver(issue("changed-while-waiting"))).toBeUndefined();
    issuer.policy.head = original => original.live?.head;
    if (!lane) {
      issuer.lifetime.abort();
      expect(await chatStop(issue("expired"))).toMatchObject({ stopped: false, receipt: { state: "refused" } });
    }
    expect(cancelled).toEqual(Array(4).fill(adapterGeneration));
  } finally {
    over.resolve();
  }
});

test("mounted stock commands retain only their approved intent and original receipt through reopening", async () => {
  const b = await bed();
  let issuer!: ReturnType<typeof liveInputs>;
  const first = await mounted(b, input => {
    issuer = liveInputs(input);
    input.live!.mandate = async (user, mandate, action, press) => {
      if (user === OWNER && mandate.id === "allow" && action.kind === "letGo" && action.run === "sail"
        && press.op === "release" && !issuer.policy.revoked) return { user, auth: first.auth, signal };
    };
  });
  const { scope, state } = first;
  const run = "sail";
  const member: LiveSelection = { id: "seat", run, generation: scope.generation, kind: "talk",
    scope: { user: OWNER, chat: scope.chat, session: scope.session }, agent: { id: "pilot", definition: "pilot" } };
  const pause = talkPress(scope, member, "stopover", "one", { kind: "pause", run });
  const send = async (owner: typeof first, original: Original) => {
    const route = owner.app.routes.fix().get("/api/v1/runs/:run/pause")?.get("POST")?.route;
    if (!route || !("handle" in route)) throw Error("missing");
    return route.handle({ auth: owner.auth, user: OWNER, signal, params: { run }, query: {}, body: { press: pressOf(original) } });
  };
  const read = async (owner: typeof first) => {
    const route = owner.app.routes.fix().get("/api/v1/live/receipts/:op")?.get("GET")?.route;
    if (!route || !("handle" in route)) throw Error("missing");
    return route.handle({ auth: owner.auth, user: OWNER, signal, params: { op: pause.control.op }, query: {}, body: undefined });
  };
  await expect(send(first, pause)).rejects.toThrow();
  issuer.saved.set(pause.control.op, pause);
  const selected = await first.authority.steering!.original({ user: OWNER, auth: first.auth, signal }, pause.control.op);
  expect(selected?.witness).toBe(digest(pause));
  const enter = (witness?: string) => first.authority.command(first.auth, pause.target, pause.control, pause.variant,
    signal, async () => true, witness);
  const plain = { ...pause, live: undefined };
  issuer.saved.set(pause.control.op, plain);
  await expect(enter(digest(plain))).rejects.toThrow("forbidden");
  await expect(enter()).rejects.toThrow("forbidden");
  issuer.saved.set(pause.control.op, pause);
  await expect(enter()).rejects.toThrow("forbidden");
  await expect(enter(digest(pause.control))).rejects.toThrow("forbidden");
  expect(await enter(selected!.witness)).toBe(true);
  const changed = structuredClone(pause);
  changed.live!.head.members[0].id = "replacement";
  issuer.saved.set(pause.control.op, changed);
  await expect(enter(selected!.witness)).rejects.toThrow("forbidden");
  issuer.saved.set(pause.control.op, pause);
  const sent = await send(first, pause);
  expect(sent).toMatchObject({ receipt: { state: "effective", requested: "pause" }, done: true });
  issuer.policy.head = () => undefined;
  expect(await send(first, pause)).toEqual(sent);
  expect(await read(first)).toMatchObject({ receipt: { state: "effective" } });
  state.writer = "second";
  await expect(read(first)).rejects.toThrow();
  state.writer = "first";
  issuer.saved.set(pause.control.op, { ...pause, target: { ...pause.target, kind: "agent" } });
  await expect(read(first)).rejects.toThrow();
  issuer.saved.set(pause.control.op, pause);
  issuer.policy.head = original => original.live?.head;
  const command: OwnerCommand = { kind: "letGo", run };
  const release = talkPress(scope, member, "release", "one", command);
  release.live!.mandate = ref("allow");
  issuer.saved.set("release", release);
  const ops = steerOps(first.turns);
  await expect(ops.page({ user: OWNER, auth: first.auth, signal }, command, pressOf(release))).rejects.toThrow("forbidden");
  await expect(ops.assistant(OWNER, ref("missing"), command, pressOf(release))).rejects.toThrow("forbidden");
  expect(await ops.assistant(OWNER, ref("allow"), command, pressOf(release))).toMatchObject({ done: true });
  issuer.policy.revoked = true;
  await expect(send(first, pause)).rejects.toThrow();
  await first.app.close();
  const second = await mounted(b, input => { issuer = liveInputs(input); });
  issuer.saved.set(pause.control.op, pause);
  expect(await read(second)).toMatchObject({ receipt: { state: "effective" } });
  expect(await send(second, pause)).toEqual(sent);

  const late = talkPress(scope, member, "late", "one", { kind: "pause", run });
  issuer.saved.set("late", late);
  issuer.policy.head = original => {
    issuer.policy.revoked = true;
    return original.live?.head;
  };
  await expect(send(second, late)).rejects.toThrow();
  issuer.policy.revoked = false;
  issuer.lifetime.abort();
  expect(await send(second, late)).toMatchObject({ receipt: { state: "refused" } });
});

test("a queued job alias binds its saved cut and cannot release changed work", async () => {
  let issuer!: ReturnType<typeof liveInputs>;
  const first = await mounted(await bed(), input => { issuer = liveInputs(input); });
  const { env, authority, auth, app, harness } = first;
  const scope = { user: OWNER, chat: "ship", session: "journey" };
  const job = "haul";
  const view: JobView = { scope, id: job, agent: "keeper", brief: "A", started: 30, startedBy: "user",
    state: "queued", usage: { input: 0, output: 0, calls: 0, cacheRead: 0, cacheWrite: 0 } };
  await harness.jobs.get(OWNER, job);
  await env.store.jobs.set(scope, view);
  const signed = await authority.read(auth, { kind: "run", id: job, run: job, chat: scope.chat, session: scope.session,
    generation: account.generation, operation: "run-heads", depth: "summary" }, signal, async trusted => trusted);
  const { generation, path: { epoch, attempt } } = signed;
  const issue = (op: string, kind: "holdJob" | "letGoJob", selected: JobView) => {
    const rev = digest(selected);
    const target = { job, rev, run: null, generation };
    const original: Original = {
      target: { kind: "job", id: job, chat: scope.chat, session: scope.session, generation, rev },
      variant: { kind: kind === "holdJob" ? "pauseJob" : kind, target },
      control: { op, expectedRev: rev, epoch, attempt },
      live: { scope: signed, writer: "first", store: "dock", action: { kind, job }, jobStamp: rev,
        head: { generation, rev, epoch, attempt, target: job, job: target, members: [] } },
    };
    issuer.saved.set(op, original);
    return original;
  };
  const send = async (action: "hold" | "release", original: Original) => {
    const route = app.routes.fix().get("/api/v1/jobs/:job/" + action)?.get("POST")?.route;
    if (!route || !("handle" in route)) throw Error("missing");
    return route.handle({ auth, user: OWNER, signal, params: { job }, query: pressOf(original), body: undefined });
  };
  const hold = issue("hold", "holdJob", view);
  expect(await send("hold", hold)).toMatchObject({ done: true, receipt: { requested: "pauseJob", state: "effective" } });
  const release = issue("release", "letGoJob", view);
  const changed = { ...view, brief: "B" };
  await env.store.jobs.set(scope, changed);
  await expect(send("release", release)).rejects.toThrow("stale");
  expect(await send("hold", hold)).toMatchObject({ receipt: { state: "effective" } });
  expect(await send("release", issue("new", "letGoJob", changed))).toMatchObject({ receipt: { state: "effective" } });
  const queued = issue("cancel", "holdJob", changed);
  const cancellation = queued.live!;
  const selected = cancellation.head.job!;
  queued.variant = { kind: "cancelJob", target: selected };
  cancellation.action = { kind: "cancelJob", job };
  const issuerCall = { auth, user: OWNER, signal };
  await expect(authority.steering!.original(issuerCall, "cancel")).rejects.toThrow("forbidden");
  cancellation.custody = {
    actor: "keeper-1", checkpoint: "queue", basis: { scope: signed.path, reads: [], sources: [], contracts: [] },
    origin: { assignment: "work", attempt: "one", session: scope.session, job, run: job, conversation: "2" },
  };
  const approved = await authority.steering!.original(issuerCall, "cancel");
  await authority.command(auth, queued.target, queued.control, queued.variant, signal, async () => {
    const lease = await env.authority!.acquire();
    try {
      expect(lease).toMatchObject(cancellation.custody!);
      expect(lease?.agent).toBeUndefined();
      expect(lease?.run).toBeUndefined();
    } finally { lease?.release(); }
  }, approved!.witness);
  await env.store.jobs.set(scope, { ...view, state: "done" });
  await expect(send("hold", issue("ended", "holdJob", { ...view, state: "done" }))).rejects.toThrow("stale");
});

test("a real waiting approval needs its exact arguments and an available decision writer", async () => {
  let issuer!: ReturnType<typeof liveInputs>;
  const { app, turns, scope, auth } = await mounted(await bed(), input => { issuer = liveInputs(input); });
  const { generation, session, path: { epoch, attempt } } = scope;
  const run = "sail";
  const ask = { id: "approval", callId: "choice", agent: { id: "pilot", definition: "pilot" },
    lane: "story", tool: "write", args: { list: [] }, at: 1 };
  await turns.approvals.asked(scope, ask);
  const target = { id: ask.id, run, generation, rev: "1", callId: ask.callId, agent: ask.agent.id,
    lane: ask.lane, tool: ask.tool, argsDigest: digest(ask.args) };
  const answer: Extract<OwnerCommand, { kind: "approval" }>["answer"] = { go: false };
  const action: NonNullable<Original["live"]>["action"] = { kind: "approval", id: ask.id, chat: "ship", answer };
  const member: LiveSelection = { id: "actor", kind: "talk", run, agent: ask.agent, generation,
    scope: { user: OWNER, session, chat: "ship" } };
  const item: Original = {
    target: { kind: "approval", id: ask.id, run, generation, rev: target.rev, session, chat: "ship" },
    control: { op: "decision", expectedRev: target.rev, epoch, attempt, run },
    variant: { kind: "approval", target, answer },
    live: { scope, store: "dock", writer: "first", action,
      custody: { actor: ask.agent.id, checkpoint: "entry", basis: { scope: scope.path, reads: [], contracts: [], sources: [] },
        origin: { assignment: "voyage", attempt: "one", session, run, talk: session } },
      head: { generation, rev: target.rev, target: ask.id, epoch, attempt, run, members: [member], approval: target } },
  };
  const route = app.routes.fix().get("/api/v1/chats/:chat/approvals/:approval/answer")?.get("POST")?.route;
  if (!route || !("handle" in route)) throw Error("missing");
  const decide = async () => route.handle({ auth, user: OWNER, signal, params: { chat: "ship", approval: ask.id },
    query: {}, body: { ...answer, press: pressOf(item) } });
  issuer.saved.set(item.control.op, item);
  issuer.policy.revoked = true;
  await expect(decide()).rejects.toThrow("forbidden");
  issuer.policy.revoked = false;
  target.argsDigest = digest({});
  await expect(decide()).rejects.toThrow("stale");
  target.argsDigest = digest(ask.args);
  const authority = turns.authority!;
  const selected = await authority.steering!.original({ user: OWNER, signal, auth }, "decision");
  await authority.command(auth, item.target, item.control, item.variant, signal, async () => {
    const lease = await turns.env.authority!.acquire();
    try {
      expect(lease).toMatchObject({ ...item.live!.custody, agent: ask.agent, run });
    } finally { lease?.release(); }
  }, selected!.witness);
  expect(await decide()).toMatchObject({ answered: false, receipt: { state: "refused" } });
  expect(turns.approvals.waitingOf(OWNER).map(row => row.id)).toEqual([ask.id]);
});

test("the enrolled talk actor supplies its own Pi attempt, distinct from the writer path", async () => {
  const held = gate();
  let issuer!: ReturnType<typeof liveInputs>;
  let member!: LiveSelection;
  let approved: Required<Extract<OwnerCommand, { kind: "runOn" }>["on"]> | undefined;
  let custody: NonNullable<Original["live"]>["custody"];
  let observe: (() => Promise<string | undefined>) | undefined;
  const first = await mounted(await bed(), input => {
    issuer = liveInputs(input);
    const enroll = input.enroll!;
    input.enroll = async (request, signal) => {
      const runner = await enroll(request, signal);
      if (!runner) return;
      const { scope: { user, chat, session, generation }, run, agent } = request;
      member = { id: "seat", run, agent, scope: { user, chat, session }, generation, kind: "talk" };
      return { ...runner, liveActor: {
        member: () => member,
        observe(read, proof) { custody = proof; observe = read; return () => { observe = undefined; }; },
        retained(op) {
          const original = issuer.saved.get(op);
          if (original && !issuer.policy.revoked) return { original, on: approved };
        },
      } };
    };
  }, undefined, false, held);
  const { authority, auth, turns, model, scope, placed } = first;
  const call = { user: OWNER, auth, signal };
  const send = steerOps(turns);
  const post = authority.post(auth, "thread", "bay", {
    progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify(e)); },
  }, signal, () => placed.set("thread", null));
  try {
    await Promise.race([model.received(1), post]);
    expect(observe).toBeDefined();
    const attempt = await observe!();
    expect(attempt).toMatch(/^[0-9a-f]{64}$/);
    expect(scope.path.attempt).toBe("one");
    const { run, agent } = member;
    const retry: OwnerCommand = { kind: "retry", run, agent: agent.id };
    const change: OwnerCommand = { kind: "runOn", run, agent: agent.id, on: { effort: "off" } };
    function issued(op: string, observed: string, action: Extract<OwnerCommand, { kind: "retry" | "runOn" }>) {
      const item = talkPress(scope, member, op, observed, action);
      item.live!.custody = custody;
      return item;
    }
    for (const action of [retry, change]) {
      for (const bad of ["one", "a".repeat(63), "F".repeat(64)]) {
        const item = issued(action.kind + bad, bad, action);
        issuer.saved.set(item.control.op, item);
        await expect(send.page(call, action, pressOf(item))).rejects.toThrow("stale");
      }
      const other = issued(action.kind + "-other", digest("other"), action);
      issuer.saved.set(other.control.op, other);
      expect((await send.page(call, action, pressOf(other))).receipt.state).toBe("refused");
      const stale = issued(action.kind + "-stale", attempt!, action);
      issuer.saved.set(stale.control.op, stale);
      issuer.policy.head = original => ({ ...original.live!.head, members: [{ ...member, id: "replacement" }] });
      expect((await send.page(call, action, pressOf(stale))).receipt.state).toBe("refused");
      issuer.policy.head = original => original.live?.head;
    }
    const item = issued("eligible", attempt!, retry);
    issuer.saved.set(item.control.op, item);
    const wrong = structuredClone(item);
    wrong.control.op = "other-checkpoint";
    wrong.live!.custody = { ...wrong.live!.custody!, checkpoint: "other" };
    issuer.saved.set(wrong.control.op, wrong);
    expect((await send.page(call, retry, pressOf(wrong))).receipt.state).toBe("refused");
    const receipt = await send.page(call, retry, pressOf(item));
    // This is a placed request, outside backoff. It reaches the Pi writer.
    expect(receipt.receipt).toMatchObject({ state: "refused", reason: "unavailable" });
    expect(await send.receipt(call, item.control.op)).toEqual({ receipt: receipt.receipt });
    const hold = talkPress(scope, member, "wrong-kind", attempt!, { kind: "pause", run });
    issuer.saved.set(hold.control.op, hold);
    await expect(send.page(call, { kind: "pause", run }, pressOf(hold))).rejects.toThrow("stale");
    const on: Required<Extract<OwnerCommand, { kind: "runOn" }>["on"]> = {
      connection: model.model.provider, model: model.model.id, effort: "off",
    };
    const runOn: OwnerCommand = { kind: "runOn", run, agent: agent.id, on };
    const changeRoute = async (op: string) => {
      const selected = issued(op, attempt!, runOn);
      issuer.saved.set(op, selected);
      return send.page(call, runOn, pressOf(selected));
    };
    approved = { ...on, model: "another" };
    expect((await changeRoute("mismatch")).receipt.state).toBe("refused");
    approved = on;
    const entered = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    first.route.prepare = async () => { entered.resolve(); await resume.promise; };
    const delayed = changeRoute("delayed");
    try {
      await Promise.race([entered.promise, delayed.then(() => { throw Error("missing"); })]);
      issuer.policy.revoked = true;
    } finally {
      resume.resolve();
      delete first.route.prepare;
    }
    await expect(delayed).rejects.toThrow();
    issuer.policy.revoked = false;
    await expect(send.receipt(call, "delayed")).rejects.toThrow("missing");
    expect((await changeRoute("approved")).receipt.state).toBe("pending");
    member = { ...member, id: "new" };
    expect(await observe!()).toBeUndefined();
  } finally {
    held.open();
    await post;
  }
  expect(observe).toBeUndefined();
});

async function retainedFiles(b: Bed) {
  const seed = await mounted(b);
  const locations = new Map<string, string>();
  try {
    for (const session of ["thread", "alone", "catalog"]) {
      const chat = { user: OWNER, chat: "ship" };
      const file = await seed.env.durable!.file(session === "thread" ? chat : { user: OWNER, session });
      if (session === "thread") await seed.harness.sessions.opensWith({ ...chat, session }, session);
      else {
        await mkdir(dirname(file), { recursive: true });
        expect((await seed.harness.sessions.copyStore(chat, file)).copied).toBeTrue();
      }
      locations.set(session, file);
    }
  } finally {
    await seed.app.close();
  }
  const files = new Map<string, FileEnrollment>();
  for (const [session, path] of locations) {
    const { dev, ino } = await lstat(path, { bigint: true });
    files.set(session, fileEnrollment(session, { dev, ino }, session === "thread" ? seed.placement : null));
  }
  return files;
}

for (const session of ["thread", "alone"])
test("normal shutdown drains the admitted physical Talk writer for " + session, async () => {
  const b = await bed();
  const retained = await retainedFiles(b);
  const held = gate();
  const entering = Promise.withResolvers<AbortSignal>();
  const resume = Promise.withResolvers<void>();
  const other = session === "thread" ? "alone" : "thread";
  let released = 0;
  const first = await mounted(b, input => {
    const enroll = input.enroll!;
    input.enroll = async (request, stop) => {
      const runner = await enroll(request, stop);
      if (!runner || request.scope.session !== other) return runner;
      entering.resolve(stop);
      await resume.promise;
      return { ...runner, release() { released++; runner.release(); } };
    };
  }, { retained }, false, held);
  const { app, auth, authority, placed } = first;
  const sink = { progress() {}, content() {}, finish() {}, error() {} };
  const post = authority.post(auth, session, "bay", sink, signal, () => placed.set(session, null));
  const head = { ...target, chat: session === "thread" ? "ship" : null, session, id: session, operation: "talk-head" };
  try {
    await Promise.race([first.model.received(1), post.then(() => { throw Error("ended"); })]);
    const task = placed.get(session);
    if (!task) throw Error("missing placement");
    const active = await authority.read(auth, head, signal, scope => first.harness.talks!.head!(scope));
    if ("unavailable" in active || !active.stoppable) throw Error("missing run");
    expect(active.view.run).toBe(active.stoppable.run);
    const pending = authority.post(auth, other, "bay", sink, signal, () => placed.set(other, null));
    const stop = await Promise.race([entering.promise, pending.then(() => { throw Error("ended"); })]);
    expect(stop.aborted).toBeFalse();
    const closing = app.close();
    expect(stop.aborted).toBeTrue();
    expect(authority.current()).toBeUndefined();
    resume.resolve();
    expect(app.close()).toBe(closing);
    expect(app.builds.barred).toBeTrue();
    expect(app.builds.withdrawing.aborted).toBeFalse();
    const late = authority.post(auth, session, "bay", sink, signal);
    const [result, end, refused, canceled] = await Promise.allSettled([post, closing, late, pending]);
    expect(canceled.status).toBe("rejected");
    expect(released).toBe(1);
    expect(placed.has(other)).toBeFalse();
    expect(end.status).toBe("fulfilled");
    expect(app.builds.withdrawing.aborted).toBeTrue();
    expect(refused.status).toBe("rejected");
    expect(first.state.closed).toBe(1);
    if (result.status === "rejected") throw result.reason;
    expect(app.settled).toBeTrue();
    const next = await mounted(b, input => {
      const seat = input.seat;
      input.seat = owner => {
        const writer = seat(owner);
        if (!writer || owner.session !== session) return writer;
        return { ...writer, check: key => digest(key) === task ? "owned" : "unknown",
          interrupted: run => run === active.stoppable?.run };
      };
    }, { retained });
    const parked = await next.authority.read(next.auth, head, signal, scope => next.harness.talks!.head!(scope));
    if ("unavailable" in parked) throw Error(parked.unavailable);
    expect(parked.stoppable).toEqual(active.stoppable);
    expect(parked.view.run).toBeUndefined();
    expect(first.model.requests).toHaveLength(1);
    expect(next.model.requests).toHaveLength(0);
  } finally {
    held.open();
    resume.resolve();
    await Promise.allSettled([post, app.close()]);
  }
});

test("the installed writer guards independent runner holds on chat and chatless Talk through reopen", async () => {
  const b = await bed();
  const retained = await retainedFiles(b);
  let releases = 0;
  let foreign = false;
  let withdraw = false;
  const bound = spyOn(applicationAuthority, "bindAuthority");
  let binding: AuthorityMount | undefined;
  let current: Parameters<AuthorityMount["work"]>[0];
  const first = await mounted(b, input => {
    const work = input.work;
    input.work = (read, connect) => {
      current = read;
      return work(read, connect);
    };
    const issue = input.enroll!;
    input.enroll = async (request, signal) => {
      const issued = await issue(request, signal);
      if (!issued) return;
      const { scope, store } = structuredClone(request);
      const { generation, session, chat } = scope;
      return {
        ...issued,
        provenance: (db, who, origin) => {
          if (!db.inTransaction || !same(who, scope) || origin.table !== "event_inbox"
            || origin.value.work.run !== request.run || origin.value.sourceStore !== store) return;
          if (withdraw) state.revoked = true;
          return { complete: true, sources: [], peers: [{ store: foreign ? "absent" : store, generation, session, chat }] };
        },
        release() { releases++; issued.release(); },
      };
    };
  }, { retained }).finally(() => {
    binding = bound.mock.calls[0]?.[1];
    bound.mockRestore();
  });
  const { app, authority, auth, state } = first;
  expect(state.batches).toBe(3);
  expect(await app.builds.recoveryWork()).toBe("idle");
  const hold = { id: "activity", until: app.now() + app.config.service.managerStopMs };
  const observed: RunnerHold[] = [];
  const posts = new Map<string, { run: string; generation: string; partition: string }>();
  if (!binding?.enroll) throw Error("missing installed enrollment");
  const enroll = binding.enroll;
  binding.enroll = async (request, signal) => {
    const runner = await enroll(request, signal);
    if (!runner) return;
    observed.push(runner);
    try {
      expect(await app.builds.busy()).toBe(1);
      expect(await app.builds.recoveryWork(hold)).toBe("busy");
      const { scope, store, run } = request;
      const { generation, chat, session } = scope;
      const event: WorkEvent = { id: "entry", sourceStore: store, generation, seq: "1", scope: scope.path,
        work: { ...work, run }, kind: "progress", at: 50, audience: [scope.principal], rev: "1" };
      await app.writes.run(db => {
        const origin = { table: "event_inbox", value: event } as const;
        if (withdraw) {
          expect(runner.provenance(db, scope, origin)).toBeUndefined();
          expect(state.revoked).toBeTrue();
          state.revoked = false;
          expect(runner.current(db)).toBeUndefined();
          return;
        }
        posts.set(session, { run, generation, partition: traceScope(request, { scope, path: scope.path, generation }) });
        expect(runner.provenance(db, scope, origin)?.sources).toEqual([{ chat, kind: "session", item: session }]);
        expect(runner.provenance(db, { ...scope, principal: "other" }, origin)).toBeUndefined();
        foreign = true;
        expect(runner.provenance(db, scope, origin)).toBeUndefined();
        foreign = false;
      });
      return runner;
    } catch (error) {
      runner.release();
      throw error;
    }
  };
  const originals = new Map<string, Admission>();
  const records: StockTraceRecord[] = [];
  const record = first.env.trace.record!;
  first.env.trace.record = item => {
    const facts = current()?.facts;
    if (facts && !originals.has(facts.scope.session)) originals.set(facts.scope.session, facts);
    records.push(structuredClone(item));
    record(item);
  };
  try {
    for (const session of ["thread", "alone"]) {
      await authority.post(auth, session, "bay", {
        progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify(e)); },
      }, signal, () => first.placed.set(session, null));
    }
  } finally { first.env.trace.record = record; }
  expect(first.model.requests).toHaveLength(2);
  expect(observed).toHaveLength(2);
  withdraw = true;
  await expect(authority.post(auth, "thread", "bay", {
    progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify(e)); },
  }, signal)).rejects.toThrow("forbidden");
  expect(first.model.requests).toHaveLength(2);
  expect(observed).toHaveLength(3);
  for (const runner of observed) {
    expect(runner.current(app.db)).toBeUndefined();
    runner.release();
  }
  expect(releases).toBe(3);
  expect(await app.builds.recoveryWork(hold)).toBe("idle");
  expect(app.builds.held(hold.id)).toBeTrue();
  state.writer = "withdrawn";
  expect(app.builds.held(hold.id)).toBeFalse();
  app.builds.release(hold.id);
  expect(await app.builds.recoveryWork()).toBe("unknown");
  expect(await app.builds.busy()).toBe(1);
  await app.close();
  expect(state.closed).toBe(1);
  expect(await app.builds.recoveryWork()).toBe("unknown");
  const next = await mounted(b, undefined, { retained });
  const readBoard = async ({ app, auth }: typeof first, session: string) => {
    const board = app.routes.fix().get("/api/v1/runs/:run/board")?.get("GET")?.route;
    if (!board || "raw" in board) throw Error("missing route");
    const { run, generation } = posts.get(session)!;
    const query = { session, generation, chat: session === "thread" ? "ship" : undefined };
    return board.handle({ auth, user: OWNER, signal, body: undefined, params: { run }, query });
  };
  for (const session of ["thread", "alone"]) {
    const thread = { ...target, chat: session === "thread" ? "ship" : null, session, id: session };
    const page = await next.authority.read(next.auth, thread, signal, scope => next.harness.talks!.page!(scope, {}));
    expect(page.items.some(item => item.role === "user")).toBeTrue();
    const { run, partition } = posts.get(session)!;
    expect(next.app.db.query(`SELECT c.n FROM call c JOIN trace_projection p
      ON p.user=c.user AND p.run=c.run AND p.trace_scope=c.trace_scope
      WHERE c.user=? AND c.run=? AND c.trace_scope=? AND p.through>0`).all(OWNER, run, partition)).toEqual([{ n: 1 }]);
  }
  expect(next.app.db.query("SELECT 1 FROM evidence_unplaced WHERE user=?").get(OWNER)).toBeNull();
  expect(next.model.requests).toHaveLength(0);
  expect(await next.app.builds.recoveryWork()).toBe("idle");
  await expect(readBoard(next, "thread")).rejects.toMatchObject({ status: 503 });
  await next.app.close();

  // A thread grant alone cannot identify the chat's aggregate. The same
  // physical store now has an independently issued catalog and two members.
  const catalogs = new Map(retained);
  const seed = retained.get("thread")!;
  catalogs.set("fleet", fileEnrollment("fleet", seed.file, seed.placement));
  catalogs.delete("thread");
  const restored = await mounted(b, undefined, { retained: catalogs });
  const calls = spyOn(restored.turns.calls, "record");
  const ledger = spyOn(restored.turns.ledger, "record");
  try {
    const second = { ...target, session: "second", id: "second" };
    expect(await restored.authority.read(restored.auth, second, signal, async scope => scope.session)).toBe("second");
    for (const session of ["thread", "alone"]) {
      const { run, generation, partition } = posts.get(session)!;
      const feed = records.filter(item => item.run === run && item.scope.session === session);
      const ended = feed.find(item => item.event.kind === "call_ended")?.event;
      if (ended?.kind !== "call_ended") throw Error("missing call");
      const original = originals.get(session);
      if (!original?.producer || !original.enrollment) throw Error("missing enrollment");
      // The original writer no longer holds this file. A repeated submission
      // cannot enter the callback while the current reader can recover history.
      expect(original.enrollment.request).toMatchObject({ run, scope: { session, generation } });
      restored.state.admitted = original;
      let entered = false;
      await expect(restored.authority.produce(original.producer, signal, async () => {
        entered = true;
        for (const item of feed) restored.env.trace.record!(item);
      })).rejects.toThrow("forbidden");
      expect(entered).toBeFalse();
      const history = { runs: [{ run, generation, source: "history", state: "ended", what: "talk" }], gaps: [],
        rows: feed.map(item => ({ run, generation, seq: item.seq, kind: item.event.kind })) };
      expect(await readBoard(restored, session)).toMatchObject(history);
      expect(await readBoard(restored, session)).toMatchObject(history);
      expect(restored.app.db.query(`SELECT c.n, c.input, c.output, p.through FROM call c JOIN trace_projection p
        ON p.user=c.user AND p.run=c.run AND p.trace_scope=c.trace_scope
        WHERE c.user=? AND c.run=? AND c.trace_scope=?`).all(OWNER, run, partition))
        .toEqual([{ n: 1, input: ended.usage.input, output: ended.usage.output, through: feed.at(-1)!.seq }]);
    }
    expect(calls.mock.calls).toHaveLength(0);
    expect(ledger.mock.calls).toHaveLength(0);
  } finally {
    calls.mockRestore();
    ledger.mockRestore();
  }
  expect(restored.model.requests).toHaveLength(0);
  expect(await restored.app.builds.recoveryWork()).toBe("idle");
});

test("the installed writer releases revoked, replaced and cancelled enrollments once before dispatch", async () => {
  const b = await bed();
  const retained = await retainedFiles(b);
  let released = 0;
  let mode = "";
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let missing = false;
  const first = await mounted(b, input => {
    const seat = input.seat;
    input.seat = owner => {
      const writer = seat(owner);
      if (writer) return { ...writer, current: () => missing ? undefined : writer.current() };
    };
    const issue = input.enroll!;
    input.enroll = async (request, signal) => {
      const held = await issue(request, signal);
      if (!held) return;
      const read = held.current;
      if (mode === "missing") missing = true;
      if (mode === "pending") {
        entered.resolve();
        await resume.promise;
      }
      if (mode === "replaced") request.writer = "replacement";
      if (mode === "cancelled") abort.abort();
      return {
        ...held,
        current(db) {
          if (mode === "failed") throw Error("lost reader");
          return read(db);
        },
        release() { released++; held.release(); },
      };
    };
  }, { retained });
  let abort = new AbortController();
  const send = () => first.authority.post(first.auth, "thread", "bay", {
    progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify(e)); },
  }, abort.signal);
  mode = "pending";
  const sending = send();
  try {
    await Promise.race([sending, entered.promise]);
    expect(await first.app.builds.recoveryWork()).toBe("busy");
    first.state.revoked = true;
  } finally {
    resume.resolve();
  }
  await expect(sending).rejects.toThrow();
  expect(released).toBe(1);
  first.state.revoked = false;
  for (mode of ["failed", "replaced", "cancelled"]) await expect(send()).rejects.toThrow();
  expect(released).toBe(4);
  expect(await first.app.builds.recoveryWork()).toBe("idle");
  mode = "missing";
  abort = new AbortController();
  await expect(send()).rejects.toThrow();
  expect(released).toBe(5);
  expect(first.model.requests).toHaveLength(0);
  expect(await first.app.builds.recoveryWork()).toBe("unknown");
});

test("the installed writer keeps recovery closed through service return", async () => {
  const b = await bed();
  const retained = await retainedFiles(b);
  let returning = true;
  const appFile: AppFile = {
    path: join(b.root, "app.js"), service: async () => true, returning: () => returning,
    restart() { throw Error("unexpected"); }, async buildOf() { throw Error("unexpected"); },
    async startsOn() { throw Error("unexpected"); }, async settings() { throw Error("unexpected"); },
    async sleep() { throw Error("unexpected"); },
  };
  const after: Area = { name: "return", async mount({ builds }) {
    expect(builds.barred).toBeTrue();
    expect(await builds.busy()).toBe(1);
    expect(await builds.recoveryWork()).toBe("unknown");
    returning = false;
  } };
  const { app, authority } = await mounted(b, undefined, { retained, appFile, after });
  expect(authority.current()).toEqual(account);
  expect(await app.builds.busy()).toBe(0);
  expect(await app.builds.recoveryWork()).toBe("idle");
  await app.close();
  expect(await app.builds.busy()).toBe(1);
  expect(await app.builds.recoveryWork()).toBe("unknown");
});

function returningFile(b: Bed, returning: () => boolean): AppFile {
  return {
    path: join(b.root, "app.js"), service: async () => true, returning,
    restart() { throw Error("unexpected"); }, async buildOf() { throw Error("unexpected"); },
    async startsOn() { throw Error("unexpected"); }, async settings() { throw Error("unexpected"); },
    async sleep() { throw Error("unexpected"); },
  };
}

test("the installed return walks every writer behind the gate and admits only after release", async () => {
  const b = await bed();
  const retained = await retainedFiles(b);
  let returning = true;
  let lane!: () => Turns | null;
  let walked = 0;
  let physical!: RetentionOwner;
  let admitted = 0;
  const after: Area = { name: "return", async mount(app) {
    const { builds } = app;
    const turns = lane()!;
    const authority = turns.authority!;
    expect(walked).toBe(retained.size);
    expect(() => physical.opened()).toThrow("unresolved");
    expect(authority.current()).toEqual(account);
    expect(turns.env.authority!.inventory(account)).toBe("ready");
    expect(builds.barred).toBeTrue();
    expect(builds.maintenance).toBeTrue();
    const token = await app.auth.mintSession("web shell");
    const auth = app.auth.answer("page", token.token, "tcp")!;
    await expect(authority.read(auth, target, signal, async () => ++admitted)).rejects.toThrow("unavailable");
    await expect(authority.post(auth, "thread", "bay", {
      progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify(e)); },
    }, signal, () => { admitted++; })).rejects.toThrow("unavailable");
    const hold = { id: "competing", until: app.now() + app.config.service.managerStopMs };
    expect(await builds.recoveryWork(hold)).toBe("unknown");
    expect(builds.held(hold.id)).toBeFalse();
    expect((await builds.restartHere()).restart).toBe("none");
    expect((await builds.arrived("other", true)).taken).toBeFalse();
    await expect(admitBackup(app)).rejects.toThrow();
    expect(builds.barred).toBeTrue();
    returning = false;
  } };
  const ready = await mounted(b, (_, __, turns) => { lane = turns; }, {
    retained, after, appFile: returningFile(b, () => returning),
    async pending(app, _, owner) {
      physical = owner;
      expect(() => owner.opened()).toThrow("unresolved");
      walked++;
      expect(app.builds.barred).toBeTrue();
      expect(lane()!.authority!.current()).toBeUndefined();
      expect(await app.builds.recoveryWork()).toBe("unknown");
      return { items: [], done: true };
    },
  });
  const { app, authority, auth } = ready;
  expect(admitted).toBe(0);
  expect(ready.model.requests).toHaveLength(0);
  expect(() => physical.opened()).toThrow("unresolved");
  expect(app.builds.barred).toBeFalse();
  expect(await authority.read(auth, target, signal, async () => ++admitted)).toBe(1);
  const hold = { id: "new", until: app.now() + app.config.service.managerStopMs };
  expect(await app.builds.recoveryWork(hold)).toBe("idle");
  expect(app.builds.held(hold.id)).toBeTrue();
  expect(app.builds.inventoryStartup).toBe("blocked");
  await expect(authority.read(auth, target, signal, async () => ++admitted)).rejects.toThrow();
  app.builds.release(hold.id);
  await app.close();
  expect(ready.state.closed).toBe(1);
  expect(admitted).toBe(1);
});

test.each(["replacement", "cleared", "interrupted", "shutdown", "admission", "grant", "generation", "missing", "pending", "partial"])(
  "the installed return refuses lost startup proof (%s)", async failure => {
    const b = await bed();
    const retained = await retainedFiles(b);
    let returning = true;
    const appFile = returningFile(b, () => returning);
    let walked = false;
    let continued = false;
    let closed = 0;
    let reached = false;
    let stopped!: AbortSignal;
    const after: Area = { name: "return", mount() { reached = true; } };
    await expect(mounted(b, (input, app) => {
      stopped = app.builds.stopping;
      input.close = async () => { closed++; };
    }, { retained, appFile, after, async pending(app, state, _, cursor) {
      walked = true;
      if (failure === "replacement") appFile.returning = () => true;
      if (failure === "cleared") returning = false;
      if (failure === "interrupted") {
        returning = false;
        void app.builds.barred;
        returning = true;
      }
      if (failure === "shutdown") app.builds.close();
      if (failure === "admission") app.builds.admitted();
      if (failure === "grant") state.grant = ref("another");
      if (failure === "generation") state.generation = "another";
      if (failure === "missing") state.unavailable = true;
      if (failure === "pending" || failure === "partial") {
        if (!cursor) return { items: [{ op: "unknown", index: 1 }], done: false };
        continued = cursor.op === "unknown" && cursor.index === 1;
        if (failure === "partial") return { items: [], done: false };
      }
      return { items: [], done: true };
    } })).rejects.toThrow();
    expect(walked).toBeTrue();
    if (failure === "pending" || failure === "partial") expect(continued).toBeTrue();
    expect(reached).toBeFalse();
    expect(stopped.aborted).toBeTrue();
    expect(closed).toBe(1);
  },
);

test.each(["grant", "activity", "transaction"])("the installed return rechecks the physical owner at open (%s)", async change => {
  const b = await bed();
  const retained = await retainedFiles(b);
  let pages = 0;
  let attempted = false;
  let accepted = false;
  let reached = false;
  await expect(mounted(b, undefined, {
    retained, appFile: returningFile(b, () => true),
    after: { name: "return", mount() { reached = true; } },
    async pending(app, state, owner) {
      if (++pages === retained.size) {
        const open = owner.opened;
        owner.opened = () => {
          attempted = true;
          if (change === "grant") state.grant = ref("withdrawn");
          if (change === "activity") app.builds.admitted();
          if (change === "transaction") app.db.transaction(open)();
          else open();
          accepted = true;
        };
      }
      return { items: [], done: true };
    },
  })).rejects.toThrow("unresolved");
  expect(attempted).toBeTrue();
  expect(accepted).toBeFalse();
  expect(reached).toBeFalse();
});

test("the installed return cannot borrow a recovery hold, Update or a late return flag", async () => {
  const b = await bed();
  const retained = await retainedFiles(b);
  const seen: string[] = [];
  let returning = false;
  let reached = false;
  await expect(mounted(b, undefined, {
    retained, appFile: returningFile(b, () => returning),
    after: { name: "return", mount() { reached = true; } },
    async pending({ builds, now, config }) {
      seen.push(builds.inventoryStartup);
      const hold = builds.recoveryWork({ id: "other", until: now() + config.service.managerStopMs });
      if (builds.barred) seen.push(builds.inventoryStartup);
      await hold;
      seen.push(builds.inventoryStartup);
      const update = builds.arrived(null);
      if (builds.maintenance) seen.push(builds.inventoryStartup);
      await update;
      seen.push(builds.inventoryStartup);
      returning = true;
      if (builds.barred) seen.push(builds.inventoryStartup);
      return { items: [], done: true };
    },
  })).rejects.toThrow("unresolved");
  expect(seen).toEqual(["open", "blocked", "open", "blocked", "open", "blocked"]);
  expect(reached).toBeFalse();
});

test("the installed return checks the original grant again after inventory open", async () => {
  const b = await bed();
  const retained = await retainedFiles(b);
  const bound = spyOn(applicationAuthority, "bindAuthority");
  let wrapped = false;
  let opened = false;
  let reached = false;
  try {
    await expect(mounted(b, undefined, {
      retained, appFile: returningFile(b, () => true),
      after: { name: "return", mount() { reached = true; } },
      async pending(_, state) {
        if (wrapped) return { items: [], done: true };
        wrapped = true;
        const binding = bound.mock.calls[0]![1];
        const open = binding.open;
        binding.open = () => {
          open();
          opened = true;
          state.grant = ref("withdrawn");
        };
        return { items: [], done: true };
      },
    })).rejects.toThrow();
  } finally {
    bound.mockRestore();
  }
  expect(opened).toBeTrue();
  expect(reached).toBeFalse();
});

test("the installed return cannot use a barred view as proof that an unrelated inventory opened", async () => {
  const b = await bed();
  let reached = false;
  await expect(mounted(b, undefined, {
    appFile: returningFile(b, () => true),
    after: { name: "return", mount() { reached = true; } },
  })).rejects.toThrow("unresolved");
  expect(reached).toBeFalse();
});

test("the installed writer keeps recovery closed under the service return gate after activation", async () => {
  const b = await bed();
  const retained = await retainedFiles(b);
  let returning = false;
  const appFile: AppFile = {
    path: join(b.root, "app.js"), service: async () => true, returning: () => returning,
    restart() { throw Error("unexpected"); }, async buildOf() { throw Error("unexpected"); },
    async startsOn() { throw Error("unexpected"); }, async settings() { throw Error("unexpected"); },
    async sleep() { throw Error("unexpected"); },
  };
  const { app, authority, auth } = await mounted(b, undefined, {
    retained, appFile, async pending(_, __, owner) {
      expect(() => owner.opened()).toThrow("unresolved");
      return { items: [], done: true };
    },
  });
  returning = true;
  expect(app.builds.barred).toBeTrue();
  expect(await app.builds.busy()).toBe(1);
  expect(await app.builds.recoveryWork()).toBe("unknown");
  await expect(authority.read(auth, target, signal, async () => true)).rejects.toThrow();
  returning = false;
  expect(authority.current()).toEqual(account);
  expect(await app.builds.busy()).toBe(0);
  expect(await app.builds.recoveryWork()).toBe("idle");
  await app.close();
  expect(await app.builds.busy()).toBe(1);
  expect(await app.builds.recoveryWork()).toBe("unknown");
});

test("the installed inventory gates observations, holds and ordinary restarts until close", async () => {
  const b = await bed();
  let restarts = 0;
  const { app, state, authority, auth, harness } = await mounted(b, (input, at) => {
    const walk = input.pending;
    input.pending = async function* (...args) {
      expect(await at.builds.recoveryWork()).toBe("busy");
      yield* walk(...args);
    };
  }, { appFile: {
    path: join(b.root, "app.js"), service: async () => true, restart: () => { restarts++; },
    async buildOf() { throw Error("unexpected"); }, async startsOn() { throw Error("unexpected"); },
    async settings() { throw Error("unexpected"); }, async sleep() { throw Error("unexpected"); },
  } });
  const { builds } = app;
  const hold = { id: "held", until: app.now() + app.config.service.managerStopMs };
  expect(authority.current()).toEqual(account);
  expect(harness.activity?.(account)).toMatchObject({ state: "unknown", reason: "unresolved" });
  expect(await builds.recoveryWork()).toBe("idle");
  expect(builds.barred).toBeFalse();
  await authority.read(auth, target, signal, async () => {
    expect(await builds.recoveryWork()).toBe("busy");
    expect(await builds.recoveryWork(hold)).toBe("busy");
    expect(builds.barred).toBeFalse();
  });
  expect(await builds.recoveryWork(hold)).toBe("idle");
  expect(builds.held(hold.id)).toBeTrue();
  expect(harness.activity?.(account)).toMatchObject({ state: "idle" });
  await expect(authority.read(auth, target, signal, async () => true)).rejects.toThrow();
  expect((await builds.restartHere()).restart).toBe("none");
  state.unavailable = true;
  expect(builds.held(hold.id)).toBeFalse();
  builds.release(hold.id);
  expect(await builds.recoveryWork()).toBe("unknown");
  expect(await builds.recoveryWork(hold)).toBe("unknown");
  expect(builds.barred).toBeFalse();
  await builds.restartHere();
  await builds.drained();
  expect(restarts).toBe(0);
  state.unavailable = false;
  expect(await builds.recoveryWork()).toBe("idle");
  await builds.restartHere();
  await builds.drained();
  expect(restarts).toBe(1);
  expect(builds.barred).toBeTrue();
  await app.close();
  expect(state.closed).toBe(1);
  expect(authority.current()).toBeUndefined();
  expect(harness.activity?.(account)).toMatchObject({ state: "unknown", reason: "closed" });
  expect(await builds.recoveryWork()).toBe("unknown");
});

test("losing the inventory at the final live count cannot certify idle", async () => {
  let sampled = false;
  const { app } = await mounted(await bed(), (input, at) => {
    const inventory = input.inventory;
    input.inventory = user => {
      const view = inventory(user);
      if (at.builds.barred) sampled = true;
      else if (sampled) return { ...view, state: "unavailable" };
      return view;
    };
  });
  expect(await app.builds.recoveryWork()).toBe("unknown");
  expect(sampled).toBeTrue();
});

test("a paired job probe uses only the installed owner's index, including on reopen", async () => {
  const b = await bed();
  const { app, harness } = await mounted(b);
  const jobs = spyOn(harness.jobs, "list");
  const live = spyOn(harness.live, "running");
  try {
    await app.writes.run(db => {
      db.run("INSERT INTO job(user,id,state) VALUES(?,?,?)", ["other", "waiting", "queued"]);
      db.run("INSERT INTO job(user,id,state) VALUES(?,?,?)", [OWNER, "past", "done"]);
    });
    expect(await app.builds.busy()).toBe(0);
    const hold = { id: "job", until: app.now() + app.config.service.managerStopMs };
    expect(await app.builds.recoveryWork(hold)).toBe("idle");
    await app.writes.run(db => db.run("INSERT INTO job(user,id,state) VALUES(?,?,?)", [OWNER, "waiting", "queued"]));
    expect(app.builds.held(hold.id)).toBeFalse();
    app.builds.release(hold.id);
    expect(await app.builds.recoveryWork()).toBe("busy");
    expect(await app.builds.busy()).toBe(1);
    expect(await app.builds.recoveryWork(hold)).toBe("busy");
    expect(app.builds.barred).toBeFalse();
    expect(jobs).not.toHaveBeenCalled();
    expect(live).not.toHaveBeenCalled();
  } finally {
    jobs.mockRestore();
    live.mockRestore();
  }
  await app.close();
  const reopened = await mounted(b);
  expect(await reopened.app.builds.recoveryWork()).toBe("busy");
  await reopened.app.writes.run(db => db.run("UPDATE job SET state='running' WHERE user=? AND id='waiting'", [OWNER]));
  expect(await reopened.app.builds.recoveryWork()).toBe("busy");
  await reopened.app.writes.run(db => db.run("DELETE FROM job WHERE user=? AND id='waiting'", [OWNER]));
  expect(await reopened.app.builds.recoveryWork()).toBe("idle");
});

test("a paired job probe refuses a missing index without recovering or scanning job history", async () => {
  const { app, harness } = await mounted(await bed());
  const jobs = spyOn(harness.jobs, "list");
  const live = spyOn(harness.live, "running");
  try {
    const hold = { id: "index", until: app.now() + app.config.service.managerStopMs };
    expect(await app.builds.recoveryWork(hold)).toBe("idle");
    await app.writes.run(db => db.exec("DROP INDEX job_by_state"));
    expect(app.builds.held(hold.id)).toBeFalse();
    app.builds.release(hold.id);
    expect(await app.builds.recoveryWork()).toBe("unknown");
    expect(await app.builds.recoveryWork(hold)).toBe("unknown");
    expect(await app.builds.busy()).toBe(1);
    expect(jobs).not.toHaveBeenCalled();
    expect(live).not.toHaveBeenCalled();
  } finally {
    jobs.mockRestore();
    live.mockRestore();
  }
});

test("a paired job read loses its result when the writer disappears at the indexed lookup", async () => {
  let lost = () => false;
  const { app, authority } = await mounted(await bed(), input => {
    const inventory = input.inventory;
    const seat = input.seat;
    input.seat = owner => lost() ? undefined : seat(owner);
    input.inventory = user => {
      const view = inventory(user);
      return input.seat({ user, chat: "ship", session: "thread" }) ? view : { ...view, state: "unavailable" };
    };
  });
  await app.writes.run(db => db.run("INSERT INTO job(user,id,state) VALUES(?,?,?)", [OWNER, "waiting", "queued"]));
  expect(await app.builds.recoveryWork()).toBe("busy");
  const queries = spyOn(app.db, "query");
  let barred = false;
  const probe = () => queries.mock.calls.find(([sql]) => sql.includes("INDEXED BY job_by_state"))?.[0];
  try {
    lost = () => {
      if (!probe()) return false;
      if (app.builds.barred) barred = true;
      return true;
    };
    expect(await app.builds.recoveryWork()).toBe("unknown");
    expect(barred).toBeTrue();
    expect(authority.current()).toBeUndefined();
    expect(await app.builds.busy()).toBe(1);
    expect(await app.builds.recoveryWork({ id: "lost", until: app.now() + app.config.service.managerStopMs })).toBe("unknown");
    const sql = probe();
    if (!sql) throw Error("Missing job probe");
    const plan = app.db.query<{ detail: string }, [string]>("EXPLAIN QUERY PLAN " + sql).all(OWNER);
    expect(plan.map(row => row.detail)).toEqual([expect.stringContaining("SEARCH job USING COVERING INDEX job_by_state")]);
  } finally {
    queries.mockRestore();
  }
});

test("a paired pending turn and fresh generation invalidate an idle decision", async () => {
  const { app, lane } = await mounted(await bed());
  const hold = { id: "lane", until: app.now() + app.config.service.managerStopMs };
  const event = { chat: "ship", generation: "fresh" };
  expect(await app.builds.recoveryWork(hold)).toBe("idle");
  lane.changed({ ...event, kind: "feedback-told", feedback: null, message: null });
  expect(lane.pending).toBeGreaterThan(0);
  expect(app.builds.held(hold.id)).toBeFalse();
  await lane.settled();
  expect(app.builds.held(hold.id)).toBeFalse();
  app.builds.release(hold.id);
  const checking = app.builds.recoveryWork();
  lane.changed({ ...event, kind: "generation-started", model: null });
  expect(await checking).toBe("busy");
  expect(await app.builds.busy()).toBe(1);
  expect(await app.builds.recoveryWork(hold)).toBe("busy");
  lane.changed({ ...event, kind: "generation-ended", message: null });
  await lane.settled();
  expect(await app.builds.recoveryWork()).toBe("idle");
});

test("an owner change cannot redirect activity probes to another account", async () => {
  const { app, harness } = await mounted(await bed());
  const jobs = spyOn(harness.jobs, "list");
  const runs = spyOn(harness.live, "running");
  const queries = spyOn(app.db, "query");
  try {
    app.config.lumiverse.user = "other";
    expect(await app.builds.recoveryWork()).toBe("unknown");
    expect(await app.builds.busy()).toBe(1);
    expect(jobs).not.toHaveBeenCalled();
    expect(runs).not.toHaveBeenCalled();
    expect(queries.mock.calls.some(([sql]) => sql.includes("job_by_state"))).toBeFalse();
  } finally {
    queries.mockRestore();
    app.config.lumiverse.user = OWNER;
    jobs.mockRestore();
    runs.mockRestore();
  }
  expect(await app.builds.recoveryWork()).toBe("unknown");
});

test("a real uncheckpointed seat blocks observations, holds and an earlier idle decision", async () => {
  const { app, harness, env } = await mounted(await bed());
  const root = { user: OWNER, chat: "ship", session: "thread" };
  await harness.sessions.opensWith(root, root.session);
  const hold = { id: "held", until: app.now() + app.config.service.managerStopMs };
  expect(await app.builds.recoveryWork(hold)).toBe("idle");
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const read = env.files.read.bind(env.files);
  const files = spyOn(env.files, "read").mockImplementation(async (...args) => {
    if ("session" in args[0] && args[0].session === root.session) {
      entered.resolve();
      await release.promise;
    }
    return read(...args);
  });
  const reading = harness.sessions.get(root);
  try {
    await Promise.race([entered.promise, reading]);
    expect(harness.activity?.(account)).toMatchObject({ state: "busy", uncheckpointed: 1 });
    expect(app.builds.held(hold.id)).toBeFalse();
    app.builds.release(hold.id);
    expect(await app.builds.recoveryWork()).toBe("busy");
    expect(await app.builds.busy()).toBe(1);
    expect(await app.builds.recoveryWork(hold)).toBe("busy");
    expect(app.builds.barred).toBeFalse();
  } finally {
    release.resolve();
    files.mockRestore();
    await reading;
  }
  expect(await app.builds.recoveryWork()).toBe("idle");
});

test("a changed installed generation invalidates a live recovery hold", async () => {
  const { app, authority, state } = await mounted(await bed());
  const hold = { id: "held", until: app.now() + app.config.service.managerStopMs };
  expect(await app.builds.recoveryWork(hold)).toBe("idle");
  state.generation = "another";
  expect(authority.current()).toBeUndefined();
  expect(app.builds.held(hold.id)).toBeFalse();
  app.builds.release(hold.id);
  expect(await app.builds.recoveryWork(hold)).toBe("unknown");
  expect(await app.builds.recoveryWork()).toBe("unknown");
});

test.each(["turn", "later"])("a failed mount closes the installed reader before the Harness (%s)", async failure => {
  let reads = 0;
  let disconnected = false;
  let closed = 0;
  const after: Area = { name: "later", mount() { throw Error("later area"); } };
  await expect(mounted(await bed(), (input, at, turns) => {
    const inventory = input.inventory;
    input.inventory = user => { reads++; return inventory(user); };
    const open = input.open;
    input.open = () => {
      open();
      const lane = turns()!;
      const read = recoveryActivity(lane, () => OWNER, () => 0);
      const close = lane.harness.close;
      lane.harness.close = () => {
        const before = reads;
        disconnected = read() === "unknown" && reads === before;
        return close();
      };
      if (failure === "turn") at.routes.fix();
    };
    input.close = async () => { closed++; };
  }, { after })).rejects.toThrow(failure === "turn" ? "routes came after" : "later area");
  expect(closed).toBe(1);
  expect(disconnected).toBeTrue();
});

test("the mounted lane isolates concurrent presses, rejects cross-chat scopes and expires escaped operations", async () => {
  const { authority, port, auth, env, state, app, harness } = await mounted(await bed());
  const ok = async () => true;
  expect(await port.acquire()).toBeUndefined();
  await expect(authority.activate()).rejects.toThrow("unavailable");
  expect(state.batches).toBe(1);
  expect(port.inventory({ ...account, principal: "other" })).toBe("stale");
  expect(harness.activity!(authority.current()!).state).toBe("unknown");
  state.barred = true;
  expect(harness.activity!(authority.current()!).state).toBe("idle");
  await expect(authority.read(auth, target, signal, ok)).rejects.toThrow("forbidden");
  state.barred = false;
  for (const bad of [{ chat: "pier" }, { chat: null }, { session: "other" }, { generation: "another" }]) {
    await expect(authority.read(auth, { ...target, ...bad }, signal, ok)).rejects.toThrow();
  }
  await expect(authority.read({ ...auth, credential: null }, target, signal, ok)).rejects.toThrow();
  await expect(authority.read({ ...auth, user: "foreign" }, target, signal, ok)).rejects.toThrow();
  const gate = Promise.withResolvers<void>();
  let escaped: Promise<AuthorityLease | undefined> | undefined;
  const leases = await Promise.all(["thread", "second"].map(id =>
    authority.read(auth, { ...target, id, session: id }, signal, async scope => {
      const lease = (await port.acquire())!;
      await Promise.resolve();
      expect(scope.session).toBe(id);
      expect(lease.scope).toEqual(scope);
      expect(JSON.stringify(scope)).not.toContain(auth.credential!.hash);
      expect(lease.current()).toBe(true);
      expect((await env.evidence!.validate(scope, lease.basis)).status).toBe("current");
      await expect(env.evidence!.validate({ ...scope, chat: "pier" }, lease.basis)).rejects.toThrow();
      const other = (await port.acquire())!;
      other.use.kind = "detail";
      expect(other.current()).toBe(false);
      expect(lease.current()).toBe(true);
      if (id === "thread") escaped = gate.promise.then(() => port.acquire());
      return lease;
    })));
  gate.resolve();
  expect(await escaped).toBeUndefined();
  expect(leases.every(l => !l.current())).toBe(true);
  await expect(authority.read(auth, target, signal, async () => {
    const lease = (await port.acquire())!;
    await app.auth.endSession(auth.credential!.hash);
    expect(lease.current()).toBe(false);
  })).rejects.toThrow("stale");
});

test("a composed lane with no seat installs no partial ports", async () => {
  const composition = compose({ seat: false, resumeOnStart: false });
  const app = await (await bed()).open({ areas: composition.areas, config: { lumiverse: { url: null, user: OWNER } } });
  const { env, authority } = composition.turns()!;
  expect([authority, env.authority, env.owner, env.work, env.contracts, env.evidence, env.trace.record, env.trace.stream]
    .every(port => port === undefined)).toBe(true);
  expect(await app.builds.recoveryWork()).toBe("unknown");
  await app.close();
});

test("stock thread, entry, catalog and trace reads survive reopen on both owner roots", async () => {
  const b = await bed();
  const first = await mounted(b);
  const sent = new Map<string, StockTraceRecord[]>();
  const read = async ({ auth, authority, harness, app }: typeof first, chat: string | null, session: string) => {
    const thread: ReadTarget = { ...target, chat, session, id: session };
    const head = await authority.read(auth, { ...thread, operation: "talk-head" }, signal, s => harness.talks!.head!(s));
    if ("unavailable" in head || !head.latestRun) throw Error(JSON.stringify(head));
    const { latestRun: run, generation } = head;
    const page = await authority.read(auth, thread, signal, s => harness.talks!.page!(s, {}));
    expect(page.unavailable).toBeUndefined();
    const denied = await authority.read(auth, thread, signal, s =>
      harness.talks!.page!({ ...s, principal: "other" }, {}));
    expect(denied.unavailable).toBe("forbidden");
    const unrelated = await authority.read(auth, thread, signal, s => harness.talks!.head!(s));
    expect(unrelated).toMatchObject({ unavailable: "forbidden" });
    const entry = page.items.find(item => item.role === "user")!;
    const wrongGrant = await authority.read(auth, thread, signal,
      s => harness.talks!.entryRange!(s, entry.id, "text", entry.revision, 0, 3));
    expect(wrongGrant.unavailable).toBe("forbidden");
    const range = await authority.read(auth, { ...thread, generation, entry: entry.id, rev: entry.revision,
      operation: "talk-entry", depth: "detail", field: "text" }, signal,
      s => harness.talks!.entryRange!(s, entry.id, "text", entry.revision, 0, 3));
    expect(range.text).toBe("bay");
    const selected: ReadTarget = { ...thread, kind: "run", id: run, run, generation, operation: "trace-page" };
    const pageOfTrace = await authority.read(auth, selected, signal, scope =>
      harness.watches.tracePage!({ scope, run, generation }, {}));
    expect(pageOfTrace.unavailable).toBeUndefined();
    expect(pageOfTrace.items.length).toBeGreaterThan(0);
    const delivered = sent.get(session);
    if (!delivered) throw Error("missing callbacks");
    expect(pageOfTrace.items.map(row => [row.seq, row.kind])).toEqual(delivered.map(row => [row.seq, row.event.kind]));
    expect(app.db.query("SELECT run, n FROM call WHERE user = ? AND run = ?").all(OWNER, run)).toEqual([{ run, n: 1 }]);
    // Keep the actual authenticated head on the second page. The first
    // page contributes no association or proof of its own.
    const watches = harness.watches;
    let followed = false;
    harness.watches = {
      ...watches,
      async runHeads(at, id, request) {
        const rows = await watches.runHeads!(at, id, { signal: request.signal });
        if (!request.cursor) return { ...rows, items: [], more: true, next: "later" };
        expect(request.cursor).toBe("later");
        followed = true;
        return rows;
      },
    };
    try {
      const after = await authority.read(auth, selected, signal, scope =>
        harness.watches.tracePage!({ scope, run, generation }, {}));
      expect(followed).toBe(true);
      expect(after.items).toEqual(pageOfTrace.items);
    } finally { harness.watches = watches; }
    const record = pageOfTrace.items.find(item => item.kind === "call_started")!;
    const { call, attempt, agent } = record;
    if (!call || !attempt || !agent) throw Error("missing call");
    const stream = await authority.read(auth, { ...selected, operation: "stream", field: "text",
      depth: "detail", parts: [agent.id, call, attempt] }, signal, scope =>
      harness.watches.streamRange!({ scope, run, generation }, agent.id, call, attempt, "text", 0, 1));
    expect(stream.unavailable).toBeUndefined();
    expect(stream.text).toBe(chat ? "A" : "B");
    const recovered = await authority.read(auth, { ...selected, operation: "stream", field: "text",
      depth: "detail", parts: [agent.id, call, attempt] }, signal, scope =>
      harness.watches.streamRange!({ scope, run, generation }, agent.id, call, attempt, "text", 0, 2));
    expect(recovered).toMatchObject({ text: chat ? "A1" : "B2", missing: [] });
    await expect(authority.read(auth, { ...selected, generation: "other" }, signal, async () => true)).rejects.toThrow();
    const catalog = await authority.read(auth, { chat, kind: "talks", id: chat ?? OWNER,
      operation: "talk-heads", depth: "summary" }, signal, scope => harness.talks!.heads!(OWNER, { chat, scope }, {}));
    expect(catalog.items.map(item => item.latestRun)).toContain(run);
    return head;
  };
  for (const session of ["thread", "alone"]) {
    const chat = session === "thread" ? "ship" : LIVE_JOBS;
    const active: LiveBatch[] = [];
    const held: LiveBatch[] = [];
    const denied: LiveBatch[] = [];
    let closed = false;
    const watch = (to: LiveBatch[]) => first.app.live.follow(chat, {
      writable: () => to === active || closed,
      take(batch) { to.push(batch); return true; },
    });
    const fast = watch(active);
    const slow = watch(held);
    const revoked = watch(denied);
    const trace = first.env.trace;
    const record = trace.record!;
    const stream = trace.stream!;
    const records: StockTraceRecord[] = [];
    sent.set(session, records);
    const calls = spyOn(first.turns.calls, "record");
    const ledger = spyOn(first.turns.ledger, "record");
    let pieces = 0;
    trace.record = item => {
      records.push(item);
      record(item);
      record(structuredClone(item));
    };
    trace.stream = piece => {
      pieces++;
      stream(piece);
      stream(structuredClone(piece));
      if (pieces === 2) stream({ ...piece, text: "hole", textAt: 10 });
    };
    try {
      await first.authority.post(first.auth, session, "bay", {
        progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify({ session, e })); },
      }, signal, () => first.placed.set(session, null));
      closed = true;
      const events = active.flatMap(batch => batch.events);
      expect(records.length).toBeGreaterThan(0);
      expect(pieces).toBe(2);
      expect(events.filter(e => e.kind === "trace")).toHaveLength(records.length);
      expect(events.filter(e => e.kind === "delta")).toHaveLength(pieces);
      expect(calls.mock.calls.length).toBe(records.length);
      expect(ledger.mock.calls.length).toBe(records.length);
      expect(held).toHaveLength(0);
      slow.ready();
      const missing = active.flatMap(batch => batch.missed ?? []);
      const gap = events.filter(e => e.kind === "delta").at(-1)!.seq + 1;
      expect(missing).toEqual([{ from: gap, to: gap, run: records[0]!.run, generation: records[0]!.generation, agent: records[0]!.agent!.id }]);
      expect(held).toHaveLength(1);
      expect(held[0]?.missed).toEqual(missing[0]);
      expect(held[0]?.events.filter(e => e.kind === "delta")).toMatchObject([
        { data: { textAt: 0, text: session === "thread" ? "A1" : "B2" } },
      ]);
      expect(JSON.stringify(held)).not.toContain('"hole"');
      first.state.revoked = true;
      revoked.ready();
      expect(denied).toEqual([{ chat, events: [], missed: { from: events[0]!.seq, to: events.at(-1)!.seq } }]);
      await first.turns.calls.settled();
      expect(first.app.db.query("SELECT through FROM trace_projection WHERE user = ? AND run = ?")
        .get(OWNER, records[0]!.run)).toBeNull();
    } finally {
      first.state.revoked = false;
      fast.stop();
      slow.stop();
      revoked.stop();
      trace.record = record;
      trace.stream = stream;
      calls.mockRestore();
      ledger.mockRestore();
    }
  }
  const a = await read(first, "ship", "thread");
  const c = await read(first, null, "alone");
  const control: Control = { op: "press", expectedRev: a.rev, attempt: first.scope.path.attempt, epoch: first.scope.path.epoch, run: a.latestRun! };
  const variant: OwnerCommand = { kind: "say", run: a.latestRun!, text: "Harbor" };
  const destination = { chat: "ship", session: "thread", kind: "run", id: a.latestRun!, run: a.latestRun!,
    generation: a.generation, rev: a.rev };
  const { auth, authority, state, env } = first;
  const command = async () => true;
  await expect(authority.command(auth, destination, control, variant, signal, command)).rejects.toThrow();
  state.original = structuredClone({ target: destination, control, variant });
  await expect(authority.command(auth, destination, control, { ...variant, text: "Pier" }, signal, command)).rejects.toThrow();
  await expect(authority.command(auth, destination, { ...control, expectedRev: "2" }, variant, signal, command)).rejects.toThrow();
  await authority.command(auth, destination, control, variant, signal, async scope => {
    const candidate = { scope, control, variant, argsDigest: digest({ scope, control, variant }) };
    const owner = env.owner!;
    expect(await owner.authorize(candidate, "effect")).toBe(false);
    expect(await owner.authorize(candidate, "admission")).toBe(true);
    expect(await owner.authorize({ ...candidate, variant: { ...variant, text: "Other" } }, "effect")).toBe(false);
    expect(await owner.authorize(candidate, "effect")).toBe(true);
  });
  await expect(authority.command(auth, destination, control, variant, signal, async scope => {
    const candidate = { scope, control, variant, argsDigest: digest({ scope, control, variant }) };
    expect(await env.owner!.authorize(candidate, "admission")).toBe(true);
    state.revoked = true;
    expect(await env.owner!.authorize(candidate, "effect")).toBe(false);
  })).rejects.toThrow("stale");
  state.revoked = false;
  await expect(authority.command(auth, destination, control, variant, signal, async scope => {
    const candidate = { scope, control, variant, argsDigest: digest({ scope, control, variant }) };
    expect(await env.owner!.authorize(candidate, "admission")).toBe(true);
    await first.app.auth.endSession(auth.credential!.hash);
    expect(await env.owner!.authorize(candidate, "effect")).toBe(false);
  })).rejects.toThrow("stale");
  await first.app.close();
  expect(first.state.closed).toBe(1);
  expect(first.authority.current()).toBeUndefined();
  const second = await mounted(b);
  expect((await read(second, "ship", "thread")).rev).toBe(a.rev);
  expect((await read(second, null, "alone")).rev).toBe(c.rev);
});

test("authenticated trace callbacks account once and preserve repeated call sequences across reopen", async () => {
  // The ordinary mounted harness supplies real trace rows and text pieces.
  // Use their paired envelopes on the authenticated producer entry point.
  const model = scriptedModel([{ pieces: [{ text: "🌊" }, { text: "b" }] }], { contextWindow: 128_000, maxTokens: 4000 });
  const composition = compose({ resumeOnStart: false, fetch: async () => { throw Error("offline"); },
    harness: { models: { models: () => rigModels([model]), agentModel: async () => model.agentModel("off") } } });
  const source = await (await bed()).open({ areas: composition.areas, config: { lumiverse: { url: null, user: OWNER } } });
  const lane = composition.turns()!;
  const scope = { user: OWNER, chat: "ship", session: "thread" };
  await source.writes.run(() => lane.store.user(OWNER).createChat({ id: scope.chat }));
  await lane.chats.place(OWNER, scope.chat, { character: null, chat: { name: "Ship" } });
  const events = spyOn(lane.env.trace, "event");
  const pieces = spyOn(lane.env.trace, "delta");
  await lane.harness.talk!(scope, "assistant", "bay", {
    progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify(e)); },
  }, signal);
  const records = events.mock.calls.map(([record]) => record);
  const slices = pieces.mock.calls.map(([piece]) => piece);
  events.mockRestore();
  pieces.mockRestore();
  await source.close();
  const { run, agent } = records.find(r => r.event.kind === "run_started")!;
  if (!agent) throw Error("agent");
  expect(slices.map(d => d.text).join("")).toBe("🌊b");
  const b = await bed();
  const first = await mounted(b);
  const live: LiveBatch[] = [];
  const watch = first.app.live.follow("ship", { take(batch) { live.push(batch); return true; } });
  let blocked = true;
  function delayed(batches: LiveBatch[]) {
    return first.app.live.follow("ship", {
      writable: () => !blocked,
      take(batch) { batches.push(batch); return true; },
    });
  }
  const held: LiveBatch[] = [];
  const denied: LiveBatch[] = [];
  const slow = delayed(held);
  const revoked = delayed(denied);
  const calls = spyOn(first.turns.calls, "record");
  const ledger = spyOn(first.turns.ledger, "record");
  const admission = { ...producer, run };
  const original = facts(first.scope.principal);
  const turn = await first.app.writes.run(() => first.store.user(OWNER).beginTurn({ chat: scope.chat, kind: "normal" }).id);
  const runScope = { ...scope, turn };
  const selected = { ...path, turn };
  first.state.admitted = { ...original, producer: admission, run, agent, actor: agent.id, traceAttempt: 1,
    scope: { ...original.scope, ...runScope, path: selected }, basis: { ...original.basis, scope: selected },
    origin: { ...work, run, session: scope.session }, use: { kind: "evidence", action: "publish", target: ref("entry") } };
  const marks = (app: App) => app.db.query("SELECT through FROM trace_projection WHERE user = ? AND run = ? ORDER BY through").all(OWNER, run);
  const rows = (app: App) => app.db.query("SELECT run, agent, n FROM call WHERE user = ? AND run = ?").all(OWNER, run);
  await first.authority.produce(admission, signal, async trusted => {
    const trace = first.env.trace;
    for (const record of records) {
      const { event } = record;
      if (event.kind === "tool_started" || event.kind === "tool_update" || event.kind === "tool_ended") throw Error("tool");
      const item = { ...record, scope: runScope, event, generation: trusted.generation, path: trusted.path, attempt: 1 };
      trace.record!(item);
      trace.record!(structuredClone(item));
      trace.event(record);
      if (event.kind !== "call_started") continue;
      let textAt = 0;
      for (const delta of [...slices, slices[0]!]) {
        if (delta === slices[0]) textAt = 0;
        const piece = { run, agent: agent.id, call: event.call, at: delta.at, text: delta.text!, textAt, scope: runScope,
          path: trusted.path, generation: trusted.generation, attempt: 1, fromSeq: record.seq, toSeq: record.seq };
        trace.stream!(piece);
        trace.stream!(structuredClone(piece));
        trace.delta(delta);
        textAt += piece.text.length;
      }
    }
    expect(marks(first.app)).toEqual([]);
    await trace.flush();
    expect(marks(first.app)).toEqual([{ through: records.length }]);
    blocked = false;
    slow.ready();
    expect(held).toHaveLength(1);
    expect(held[0]?.missed).toBeUndefined();
    expect(held[0]?.events.filter(e => e.kind === "delta")).toMatchObject([{ data: { textAt: 0, text: "🌊b" } }]);
    first.state.revoked = true;
    revoked.ready();
    expect(denied).toEqual([{ chat: scope.chat, events: [], missed: { from: 1, to: records.length + slices.length } }]);
  });
  await Promise.all([first.turns.calls.settled(), first.turns.ledger.settled()]);
  const callsKept = (app: App) => app.db.query("SELECT run, agent, call FROM turn_ledger_call WHERE user = ? AND turn = ?").all(OWNER, turn);
  expect(callsKept(first.app)).toEqual([{ run, agent: agent.id, call: 1 }]);
  const traces = live.flatMap(batch => batch.events.filter(e => e.kind === "trace"));
  const deltas = live.flatMap(batch => batch.events.filter(e => e.kind === "delta"));
  expect(rows(first.app)).toEqual([{ run, agent: agent.id, n: 1 }]);
  expect(traces).toHaveLength(records.length);
  expect(ledger.mock.calls.length).toBe(records.length);
  expect(calls.mock.calls.length).toBe(records.length);
  expect(deltas).toHaveLength(slices.length);
  expect(live.some(batch => batch.missed)).toBe(false);
  expect(first.turns.calls.held()).toEqual({ runs: 0, writes: 0 });
  expect(first.turns.trace.held()).toEqual({ runs: 0, folders: 0, writes: 0 });
  slow.stop();
  revoked.stop();
  watch.stop();
  calls.mockRestore();
  ledger.mockRestore();
  await first.app.close();
  const second = await mounted(b, undefined, { generation: "next" });
  expect(callsKept(second.app)).toEqual([{ run, agent: agent.id, call: 1 }]);
  expect(rows(second.app)).toEqual([{ run, agent: agent.id, n: 1 }]);
  const fresh: LiveBatch[] = [];
  const after = second.app.live.follow(scope.chat, { take(batch) { fresh.push(batch); return true; } });
  second.state.admitted = { ...first.state.admitted, scope: { ...first.state.admitted.scope, generation: "next" } };
  await second.authority.produce(admission, signal, async trusted => {
    const trace = second.env.trace;
    const base = { scope: runScope, agent, run, path: trusted.path, generation: trusted.generation, attempt: 1, at: 4 };
    const start = { kind: "run_started", run: "talk", lead: agent.definition } satisfies StockTraceRecord["event"];
    trace.record!({ ...base, event: start, seq: 1, generation: account.generation });
    expect(fresh).toHaveLength(0);
    trace.record!({ ...base, event: start, seq: 1 });
    trace.record!({ ...base, event: { kind: "paused", call: 1 }, seq: 3 });
    trace.record!({ ...base, event: { kind: "resumed", call: 1, ms: 1 }, seq: 4 });
    trace.stream!({ ...base, agent: agent.id, fromSeq: 4, toSeq: 4, call: 1, text: "late", textAt: 0 });
    expect(fresh.flatMap(batch => batch.events.map(e => e.seq))).toEqual([1, 3, 4]);
    expect(fresh.flatMap(batch => batch.missed ?? [])).toEqual([2, 5].map(n =>
      ({ from: n, to: n, run, agent: agent.id, generation: "next" })));
    expect(JSON.stringify(fresh)).not.toContain("late");
    const ended = records.find(r => r.event.kind === "run_ended")?.event;
    if (ended?.kind !== "run_ended") throw Error("end");
    trace.record!({ ...base, event: ended, seq: 5 });
    trace.record!({ ...base, event: { kind: "resumed", call: 1, ms: 1 }, seq: 6 });
    trace.stream!({ ...base, agent: agent.id, fromSeq: 6, toSeq: 6, call: 1, thinking: "late", thinkingAt: 0 });
    expect(fresh.slice(-3)).toMatchObject([
      { events: [{ seq: 6, data: { event: { kind: "run_ended" } } }] },
      { events: [{ seq: 7, data: { event: { kind: "resumed", call: 1 } } }] },
      { events: [], missed: { from: 8, to: 8 } },
    ]);
    expect(second.turns.trace.held().runs).toBe(0);
    await trace.flush();
  });
  after.stop();
  const prior = [{ through: records.length }];
  expect(marks(second.app)).toEqual(prior);
  await second.app.close();

  // Re-admit the same producer after each interruption. The first generation
  // has a terminal marker, the second has the same raw ids but missed seq 2.
  const old = first.state.admitted;
  const next = second.state.admitted;
  const keyOf = (facts: Admission) => traceScope(facts, { scope: runScope, generation: facts.scope.generation, path: selected });
  const one = keyOf(old);
  const two = keyOf(next);
  expect(one).not.toBe(two);

  async function replay(owner: Awaited<ReturnType<typeof mounted>>, approved: Admission, beforeFlush?: () => void) {
    owner.state.admitted = approved;
    await owner.authority.produce(admission, signal, async trusted => {
      const trace = owner.env.trace;
      let seq = 0;
      for (const row of records) {
        const stamp = { ...row, scope: runScope, generation: trusted.generation, path: trusted.path, attempt: 1 };
        const { event } = row;
        if (event.kind === "tool_started" || event.kind === "tool_update" || event.kind === "tool_ended") throw Error("tool");
        if (approved === next && event.kind === "agent_started") {
          trace.record!({ ...stamp, seq: ++seq, event: { ...event, sent: [{ name: "chart", tokens: 5, from: "caller" }] } });
          // Two identical utterances at distinct source positions must both survive replay.
          const speech = { kind: "spoke", from: "owner", to: "crew", text: "wave", wait: false, wake: false, urgent: false } satisfies StockTraceRecord["event"];
          trace.record!({ ...stamp, seq: ++seq, event: speech });
          trace.record!({ ...stamp, seq: ++seq, event: speech });
        } else if (approved === next && event.kind === "call_ended") {
          trace.record!({ ...stamp, seq: ++seq, event: { ...event, usage: { ...event.usage, input: 91 } } });
        } else {
          trace.record!({ ...stamp, seq: ++seq, event });
        }
      }
      beforeFlush?.();
      await trace.flush();
    });
  }

  const failed = await mounted(b, undefined, { generation: "next" });
  await failed.app.writes.run(db => db.exec(`
    CREATE TEMP TRIGGER stop_call BEFORE INSERT ON call BEGIN SELECT RAISE(ABORT,'interrupted'); END;
  `));
  await replay(failed, next);
  expect(rows(failed.app)).toHaveLength(1);
  expect(callsKept(failed.app)).toHaveLength(2);
  expect(marks(failed.app)).toEqual(prior);
  await failed.app.close();

  const interrupted = await mounted(b, undefined, { generation: "next" });
  await interrupted.app.writes.run(db => db.exec(`
    CREATE TEMP TRIGGER stop_piece BEFORE UPDATE ON turn_ledger_piece BEGIN SELECT RAISE(ABORT,'interrupted'); END;
  `));
  await replay(interrupted, next);
  await Promise.all([interrupted.turns.calls.settled(), interrupted.turns.ledger.settled()]);
  expect(rows(interrupted.app)).toHaveLength(2);
  expect(callsKept(interrupted.app)).toHaveLength(2);
  expect(marks(interrupted.app)).toEqual(prior);
  await interrupted.app.close();

  const revokedAtFlush = await mounted(b, undefined, { generation: "next" });
  await replay(revokedAtFlush, next, () => { revokedAtFlush.state.revoked = true; });
  expect(marks(revokedAtFlush.app)).toEqual(prior);
  await revokedAtFlush.app.close();

  const unmarked = await mounted(b, undefined, { generation: "next" });
  await unmarked.app.writes.run(db => db.exec(`
    CREATE TEMP TRIGGER stop_mark BEFORE INSERT ON trace_projection BEGIN SELECT RAISE(ABORT,'interrupted'); END;
  `));
  await expect(replay(unmarked, next)).rejects.toThrow("interrupted");
  expect(rows(unmarked.app)).toHaveLength(2);
  expect(callsKept(unmarked.app)).toHaveLength(2);
  expect(marks(unmarked.app)).toEqual(prior);
  await unmarked.app.close();

  const repaired = await mounted(b, undefined, { generation: "next" });
  const intake = spyOn(repaired.turns.calls, "record");
  await Promise.all([replay(repaired, next), replay(repaired, next)]);
  const pairedRows = records.map(row => ({ ...row, scope: runScope, generation: "next", path: selected }));
  await expect(repaired.turns.calls.readIn(pairedRows)).rejects.toThrow("forbidden");
  expect(intake.mock.calls.length).toBe(records.length + 2);
  intake.mockRestore();
  const both = [...prior, { through: records.length + 2 }];
  expect(marks(repaired.app)).toEqual(both);
  expect(rows(repaired.app)).toHaveLength(2);
  expect(callsKept(repaired.app)).toHaveLength(2);
  const { calls: usage, ledger: kept } = repaired.turns;
  const queries = spyOn(repaired.app.db, "query");
  expect(() => usage.ofTurns(OWNER, [turn])).toThrow("ambiguous");
  expect(() => usage.sentOfTurns(OWNER, [turn])).toThrow("ambiguous");
  await expect(kept.read(OWNER, scope.chat, turn)).rejects.toThrow("ambiguous");
  const earlier = await kept.read(OWNER, scope.chat, turn, one);
  const later = await kept.read(OWNER, scope.chat, turn, two);
  expect(earlier.pieces).toHaveLength(1);
  expect(later.pieces).toHaveLength(1);
  expect(earlier.pieces[0]!.id).not.toBe(later.pieces[0]!.id);
  expect(earlier.pieces[0]!.usage.input).toBe(usage.ofTurns(OWNER, [turn], one)[0]!.input);
  expect(earlier.usage.input).not.toBe(91);
  expect(later.pieces[0]!.usage.input).toBe(91);
  expect(later.usage.input).toBe(91);
  expect(usage.ofTurns(OWNER, [turn], two)).toMatchObject([{ input: 91 }]);
  expect(usage.sentOfTurns(OWNER, [turn], two)).toMatchObject([{ name: "chart" }]);
  expect(earlier.said).toEqual([]);
  expect(later.said.map(s => s.text)).toEqual(["wave", "wave"]);
  expect(repaired.app.db.query("SELECT source_seq FROM turn_ledger_speech WHERE trace_scope = ? ORDER BY seq").all(two))
    .toEqual([{ source_seq: 3 }, { source_seq: 4 }]);
  expect(() => kept.pieceOf(OWNER, turn, earlier.pieces[0]!.id)).toThrow("ambiguous");
  expect(kept.pieceOf(OWNER, turn, earlier.pieces[0]!.id, two)).toBeNull();
  expect(kept.pieceOf(OWNER, turn, later.pieces[0]!.id, two)).toMatchObject({ run, agent: agent.id });
  const statements = new Set(queries.mock.calls.map(([sql]) => sql).filter(sql =>
    sql.includes("AND trace_scope = ?") && sql.includes("turn IN (SELECT value FROM json_each(?))")));
  queries.mockRestore();
  // A time-ordered index on user alone would walk all the user's history.
  const plans = [...statements].flatMap(sql => repaired.app.db.query<{ detail: string }, null[]>("EXPLAIN QUERY PLAN " + sql)
    .all(...Array.from(sql.matchAll(/\?/g), () => null)).map(row => row.detail));
  for (const table of ["call", "agent_sent", "turn_ledger_piece", "turn_ledger_call", "turn_ledger_speech"]) {
    expect(plans).toContain(`SEARCH ${table} USING INDEX ${table}_turn (user=? AND turn=?)`);
  }
  expect(plans).toContain("SEARCH turn_ledger_piece USING INDEX turn_ledger_piece_id (user=? AND turn=? AND id=?)");
  expect(await usage.prune(OWNER, Number.MAX_SAFE_INTEGER, two)).toBe(2);
  expect(usage.keptOfTurn(OWNER, turn, one)).toBe(1);
  expect(usage.keptOfTurn(OWNER, turn, two)).toBe(0);
  await repaired.app.close();

  for (const approved of [next, old]) {
    const reopened = await mounted(b, undefined, { generation: approved.scope.generation });
    const observed = spyOn(reopened.turns.calls, "record");
    const batches: LiveBatch[] = [];
    const stop = reopened.app.live.follow(scope.chat, { take(batch) { batches.push(batch); return true; } });
    await replay(reopened, approved);
    expect(observed.mock.calls.length).toBe(0);
    expect(batches).toEqual([]);
    expect(marks(reopened.app)).toEqual(both);
    expect(rows(reopened.app)).toHaveLength(1);
    expect(callsKept(reopened.app)).toHaveLength(2);
    expect(reopened.turns.calls.sentOfTurns(OWNER, [turn], two)).toEqual([]);
    observed.mockRestore();
    stop.stop();
    await reopened.app.close();
  }
});

test("the page cannot substitute an input, runner or seat for the held enrollment", async () => {
  type Change = "attempt" | "input" | "agent" | "role" | "revoked" | "writer";
  let change: Change = "attempt";
  let released = 0;
  const owner = await mounted(await bed(), input => {
    const issue = input.enroll!;
    input.enroll = async (request, signal) => {
      const hold = await issue(request, signal);
      if (!hold) return;
      if (change === "writer") owner.state.writer = "other";
      return {
        ...hold,
        current(db) {
          const now = hold.current(db);
          if (!now || change === "revoked") return;
          if (change === "attempt") now.origin.attempt = "other";
          if (change === "input") now.request.inputDigest = "other";
          if (change === "role") now.record.role = "sub";
          if (change === "agent") now.request.agent.id = "other";
          return now;
        },
        release() { released++; hold.release(); },
      };
    };
  });
  const send = (message: string) => owner.authority.post(owner.auth, "thread", message, {
    progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify(e)); },
  }, signal);
  await expect(send("B")).rejects.toThrow("forbidden");
  const changes: Change[] =
    ["attempt", "input", "role", "agent", "revoked", "writer"];
  for (change of changes) await expect(send("bay")).rejects.toThrow("forbidden");
  expect(released).toBe(changes.length);
  expect(owner.model.requests).toHaveLength(0);
  expect(owner.port.producer!.capture()).toBeUndefined();
  expect(owner.port.producer!.record()).toBeUndefined();
});

test("the actual runner checks the approved effective call again before dispatch", async () => {
  const seen: string[] = [];
  const first = await mounted(await bed(), input => {
    const issue = input.enroll!;
    input.enroll = async (request, signal) => {
      const hold = await issue(request, signal);
      if (!hold) return;
      const policy = { ...ref("reader"), space: request.scope.path.space };
      hold.visible = (_, scope, to, value) => same(scope, request.scope) && to === request.agent.id && same(value, policy);
      hold.external = (_, value) => same(value, policy) ? "current" : "unknown";
      hold.approved = (_, call) => {
        if (call.name !== "todo" || call.from !== "rph" || call.tier !== "read" || call.parent
          || digest(call.args) !== digest({ items: [] }) || call.gateArgs !== undefined) return;
        seen.push(digest(call));
        if (seen.length === 2 && seen[1] === seen[0]) first.continuation.add(request.scope.session);
        return { call, plan: { approvals: [], units: [] }, read: { policy } };
      };
      return hold;
    };
  }, {}, true);
  await first.authority.post(first.auth, "thread", "bay", {
    progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify(e)); },
  }, signal, () => first.placed.set("thread", null));
  expect(first.model.requests).toHaveLength(2);
  const completed = first.app.db.query<{ run: string; through: number }, [string]>(
    "SELECT run, through FROM trace_projection WHERE user = ?").all(OWNER);
  expect(completed).toHaveLength(1);
  expect(completed[0]!.through).toBeGreaterThan(2);
  expect(first.app.db.query("SELECT n FROM call WHERE user = ? AND run = ? ORDER BY n").all(OWNER, completed[0]!.run))
    .toEqual([{ n: 1 }, { n: 2 }]);
  expect(seen.length).toBeGreaterThanOrEqual(2);
  expect(new Set(seen).size).toBe(1);
});

function enrollment() {
  const a = facts();
  const { scope, root, store, basis } = a;
  const { run, checkpoint, submission } = producer;
  const agent = { id: "worker", definition: "keeper" };
  const origin = { ...work, session: scope.session, conversation: "2" };
  const inputDigest = digest([submission]);
  const use: Admission["use"] = { kind: "evidence", action: "record", target: { ...ref("input"), digest: inputDigest } };
  const request = { scope, root, store, writer: "first", run, agent, inputDigest };
  const admitted: Admission = { ...a, agent, actor: agent.id, recipient: agent.id, origin, use, producer,
    enrollment: { request, origin, submission, checkpoint, basis, record: { session: scope.session, role: "lead", parts: [], withdrawn: [] } } };
  return { admitted, scope, origin, basis };
}

test("only the captured submission can reuse its approved arguments and reconcile its own key", async () => {
  const call: ProducerCall = { name: "todo", args: { items: [] }, tier: "read", from: "rph",
    op: "unit", invocation: "task" };
  const plan = { approvals: [], units: [] };
  const { authority, port, state } = await mounted(await bed(), input => {
    const resolve = input.hold;
    input.hold = async (locator, signal) => {
      const held = await resolve(locator, signal);
      if (held) {
        const policy = ref("reader");
        held.approved = () => ({ call, plan, read: { policy } });
        held.visible = (_, scope, recipient, value) => recipient === "worker" && (same(scope.grant, value) || same(policy, value));
      }
      return held;
    };
  });
  const service = port.producer!;
  const { admitted, scope, origin, basis } = enrollment();
  state.admitted = admitted;
  const capture = await authority.produce(producer, signal, async () => {
    const restore = service.capture()!;
    const lease = (await port.acquire())!;
    lease.release();
    expect(lease.current()).toBe(false);
    const admission = { scope, work: origin, basis, op: call.op, invocation: call.invocation,
      approvals: [], intents: [], fences: [] };
    expect(await service.authorize(call, admission)).toBeUndefined();
    expect(await service.authorize(call)).toEqual(plan);
    expect(await service.authorize({ ...call, gateArgs: {} }, admission)).toBeUndefined();
    expect(await service.authorize({ ...call, args: {} }, admission)).toBeUndefined();
    expect(await service.authorize(call, { ...admission, parent: "other" })).toBeUndefined();
    expect(await service.authorize(call, { ...admission, work: { ...origin, conversation: "3" } })).toBeUndefined();
    expect(await restore(() => service.authorize(call, admission))).toEqual(plan);
    await expect(service.recover("other", 0, async () => true)).rejects.toThrow();
    state.revoked = true;
    expect(await service.authorize(call, admission)).toBeUndefined();
    expect(service.record()).toBeUndefined();
    await restore(() => service.recover(call.op, 0, async () => {
      const lease = await port.acquire();
      expect(lease?.use).toEqual({ kind: "recover", op: call.op, index: 0 });
      expect(lease?.origin).toEqual(origin);
      expect(service.capture()).toBeUndefined();
      expect(await service.authorize(call)).toBeUndefined();
      lease?.release();
    }));
    return restore;
  });
  state.revoked = false;
  await expect(capture(async () => true)).rejects.toThrow("forbidden");
});

test("registered reads require the exact policy and effective right through dispatch", async () => {
  const { admitted, scope, origin, basis } = enrollment();
  let approved: ApprovalPlan | undefined;
  let policyCurrent = true;
  const policy = ref("reader");
  const { authority, port, state } = await mounted(await bed(), input => {
    const issue = input.hold;
    input.hold = async (...args) => {
      const held = (await issue(...args))!;
      held.approved = () => approved;
      held.visible = (_, s, to, r) => same(s, scope) && to === admitted.recipient && (same(r, policy) || same(r, scope.grant));
      held.external = (_, r) => same(r, policy) && !policyCurrent ? "changed" : "current";
      return held;
    };
  });
  const service = port.producer!;
  state.admitted = admitted;
  await authority.produce(producer, signal, async () => {
    for (const name of ["contract_check", "artifact_list", "work_list"]) {
      const call: ProducerCall = { name, requiredRight: "start", right: "yes", tier: "read", from: "rph",
        op: name, invocation: "check", args: name === "contract_check" ? { mode: "bindings" } : {} };
      const admission = { scope, work: origin, basis, op: call.op, invocation: call.invocation, approvals: [], intents: [], fences: [] };
      const read = { policy, requiredRight: "start", right: "yes" };
      const plan = { approvals: [], units: [] };
      approved = { call, plan };
      expect(await service.authorize(call)).toBeUndefined();
      const before = (await port.acquire())!;
      approved = { call, plan, read };
      expect(await service.authorize(call)).toEqual(plan);
      expect(before.current()).toBe(true);
      expect(await service.authorize(call, admission)).toEqual(plan);
      expect(await service.authorize({ ...call, args: { limit: 9 } }, admission)).toBeUndefined();
      expect(await service.authorize({ ...call, right: "other" }, admission)).toBeUndefined();
      approved = { call, plan, read: { ...read, requiredRight: "other" } };
      expect(await service.authorize(call, admission)).toBeUndefined();
      approved = { call, plan, read };
      await Promise.resolve();
      policyCurrent = false;
      expect(before.current()).toBe(false);
      expect(await service.authorize(call, admission)).toBeUndefined();
      policyCurrent = true;
      expect(before.current()).toBe(false);
      before.release();
      const bad: Partial<ProducerCall>[] = [{ tier: "write" }, { actions: ["post"] }, { args: { into: "copy" } },
        { gateArgs: { into: "copy" } }, { switchable: { kind: "command-tool", name: "move", target: "move" } },
        { right: undefined }, { permissions: {} }];
      for (const [i, change] of bad.entries()) {
        const other = { ...call, ...change, op: name + i };
        approved = { call: other, plan, read };
        expect(await service.authorize(other)).toBeUndefined();
      }
    }
  });
});

test("each bound unit needs its own fence and a live independent approval", async () => {
  const { admitted, scope, origin, basis } = enrollment();
  const call: ProducerCall = { name: "post", tier: "write", from: "rph", args: {}, op: "post", invocation: "task" };
  const units = ["first", "second"].map(id => ({ kind: "post", action: "post", target: ref(id),
    bindingRev: "original", local: true, resolved: {} }));
  const plan = { approvals: [], units };
  const intents = units.map(({ kind, target }, index) => ({ kind, target: target.id, index, actor: scope.principal,
    op: call.op, origin, basis, argsDigest: digest([index]) }));
  const fences = intents.map((intent, index) => ({ index, action: "post", bindingRev: "original", op: call.op,
    id: digest([scope, intent, "post", "original"]), scope: scope.path, basis, grant: scope.grant, pinned: [] }));
  const admission = { scope, work: origin, basis, op: call.op, invocation: call.invocation, approvals: [], intents, fences };
  let allowed = true;
  let bound = false;
  const { authority, port, state } = await mounted(await bed(), input => {
    const issue = input.hold;
    input.hold = async (...args) => {
      const held = (await issue(...args))!;
      held.approved = () => allowed ? { call, plan } : undefined;
      held.visible = (_, s, to, r) => same(s, scope) && to === admitted.recipient && r.space === path.space;
      const binding = effect(true, scope.principal).admission.binding!;
      const unit = { ...binding, beats: null, request: { ...binding.request, intent: intents[0]! } };
      held.provenance = placement({ ...admitted, binding: unit });
      held.unit = (_, op, i) => bound && op === call.op && i === 0 ? unit : undefined;
      return held;
    };
  });
  state.admitted = admitted;
  const service = port.producer!;
  await authority.produce(producer, signal, async () => {
    expect(await service.authorize(call)).toEqual(plan);
    const dispatch = (await port.acquire())!;
    expect(await service.authorize(call, admission)).toEqual(plan);
    expect(dispatch.current()).toBe(true);
    // Dispatch alone cannot settle a write without its original binding.
    await expect(service.recover(call.op, 0, async () => true)).rejects.toThrow("unresolved");
    bound = true;
    await expect(service.recover(call.op, 1, async () => true)).rejects.toThrow("unresolved");
    for (const wrong of [[fences[0]!, { ...fences[1]!, index: 7 }], [fences[0]!, fences[0]!],
      [...fences].reverse(), [fences[0]!, { ...fences[1]!, id: "other" }]]) {
      expect(await service.authorize(call, { ...admission, fences: wrong })).toBeUndefined();
    }
    const use = { kind: "effect", intent: intents[0]!, action: "post", bindingRev: "original", local: true } satisfies Extract<Admission["use"], { kind: "effect" }>;
    await expect(service.effect!(use, async () => {
      const lease = (await port.acquire())!;
      expect(lease.current()).toBe(true);
      const answer = await service.prepare!();
      if (!answer.prepared) throw Error("missing reservation");
      expect(answer.fence).toEqual(fences[0]!);
      expect(lease.held(answer.fence)).toBe(true);
      await Promise.resolve();
      allowed = false;
      expect(dispatch.current()).toBe(false);
      dispatch.release();
      expect(lease.current()).toBe(false);
      return true;
    })).rejects.toThrow("unresolved");
    expect(await service.authorize(call, admission)).toBeUndefined();
  });
});

test("run heads use the stored job session and recheck the original owner after awaits", async () => {
  const { env, harness, authority, auth } = await mounted(await bed());
  for (const { key, owner } of [{ key: "journey", owner: "ship" }, { key: "solo", owner: undefined }]) {
    const scope = { user: OWNER, chat: owner, session: key };
    const run = "job-" + key;
    const jobs = env.store.jobs;
    await jobs.set(scope, { scope, id: run, agent: "keeper", brief: "A", started: 30, startedBy: "user",
      state: "done", usage: { input: 0, output: 0, calls: 0, cacheRead: 0, cacheWrite: 0 } });
    const query: ReadTarget = { kind: "run", id: run, run, chat: owner ?? null, session: key,
      generation: account.generation, operation: "run-heads", depth: "summary" };
    await authority.read(auth, query, signal, async trusted => {
      expect(trusted.session).toBe(key);
      expect(trusted.chat).toBe(owner);
      expect(Object.hasOwn(trusted, "chat")).toBe(true);
      const heads = await harness.watches.runHeads!(trusted, run, {});
      expect(heads.items).toEqual([]);
    });
    await expect(authority.read(auth, { ...query, operation: "trace-page" }, signal, async () => true)).rejects.toThrow("unavailable");
    await expect(authority.read(auth, { ...query, session: owner === undefined ? "alone" : "thread" }, signal, async () => true)).rejects.toThrow();
    await expect(authority.read(auth, { ...query, chat: owner === undefined ? "ship" : null }, signal, async () => true)).rejects.toThrow();
    await expect(authority.read(auth, query, signal, async () => jobs.delete(scope, run))).rejects.toThrow("stale");
  }
});

test("a writer replacement cannot retain a task or interrupt an unrelated run", () => {
  const owner = { user: OWNER, chat: undefined, session: "catalog" };
  const stamp = { ...owner, store: "catalog-store", generation: "one", writer: "writer" };
  const key = { task: 2, conversation: 3, kind: "listen" } satisfies Parameters<NonNullable<ReturnType<typeof observer>>["check"]>[0];
  const gate = Promise.withResolvers<void>();
  const watch = observer(owner, {
    current: () => stamp, check: k => k.task === 2 ? "held" : "unknown",
    until: () => gate.promise, interrupted: run => run === "owned",
  }, () => true)!;
  expect(watch.until(key)).toBe(gate.promise);
  expect(watch.interrupted("other")).toBe(false);
  expect(watch.interrupted("owned")).toBe(true);
  stamp.writer = "replacement";
  expect(watch.check(key)).toBe("unknown");
  expect(watch.until(key)).toBeUndefined();
  expect(watch.interrupted("owned")).toBe(false);
  gate.resolve();
});

function effect(local: boolean, principal: string) {
  const a = facts(principal);
  const intent = { op: "post", index: 0, actor: principal, origin: work, basis: a.basis,
    kind: "post", argsDigest: digest(["dock"]), target: "port" };
  const action = "post";
  const policy = ref("policy");
  const empty = ref("empty");
  const admission: Admission = {
    ...a, producer, beats: null, use: { kind: "effect", intent, action, bindingRev: "original", local },
    binding: {
      request: { intent, action, mode: local ? "peer" : "paired" }, policy, empty,
      approval: { bindingRev: "original", pinned: [policy, empty], checks: [], resources: ["harbor"] },
    },
  };
  return { admission, intent, action };
}

test.each(["direct", "installed"])("missing, ambiguous, moved or revoked evidence rolls back the reservation (%s)", async mode => {
  const b = await bed();
  const retained = mode === "installed" ? await retainedFiles(b) : undefined;
  let released = 0;
  const { admission, intent, action } = effect(true, account.principal);
  let problem = "";
  const owner = await mounted(b, input => {
    const issue = input.hold;
    input.hold = async (...args) => {
      const held = (await issue(...args))!;
      const release = held.release;
      held.release = () => { released++; release(); };
      const prove = held.provenance;
      held.provenance = (db, scope, origin) => {
        const proof = prove(db, scope, origin);
        if (!proof || origin.table !== "effect_receipt") return proof;
        const peer = proof.peers[0]!;
        if (problem === "missing") return;
        if (problem === "incomplete") return { ...proof, peers: [] };
        if (problem === "ambiguous") return { ...proof, peers: [peer, { ...peer, store: "other" }] };
        if (problem === "moved") return { ...proof, peers: [{ ...peer, session: "another" }] };
        if (problem === "foreign") return { ...proof, peers: [{ ...peer, generation: "old" }] };
        if (problem === "extra") return { ...proof, peers: [peer, { ...peer, store: "lost", session: "lost" }] };
        if (problem === "revoked") owner.state.revoked = true;
        return proof;
      };
      return held;
    };
  }, { retained });
  owner.state.admitted = admission;
  const cases = ["missing", "incomplete", "ambiguous", "moved", "foreign", ...(retained ? ["extra"] : []), "revoked"];
  for (problem of cases) {
    await expect(owner.authority.produce(producer, signal,
      scope => owner.env.contracts!.prepare(scope, intent, action, { bindingRev: "original" }))).rejects.toThrow("unavailable");
    for (const table of ["effect_intent", "effect_receipt", "evidence_peer", "evidence_retention", "evidence_unplaced"]) {
      expect(owner.app.db.query("SELECT 1 FROM " + table + " LIMIT 1").get()).toBeNull();
    }
  }
  expect(released).toBe(cases.length);
});

test("reopen discovers the Engine pin and refuses admission without its missing Harness decision", async () => {
  const b = await bed();
  const first = await mounted(b);
  const { admission, intent, action } = effect(true, first.scope.principal);
  first.state.admitted = admission;
  await expect(first.authority.produce({ ...producer, submission: "other" }, signal, async () => true)).rejects.toThrow();
  await first.authority.produce(producer, signal, async scope => {
    const port = first.env.contracts!;
    await expect(port.prepare(scope, intent, action, { bindingRev: "new" })).rejects.toThrow();
    await expect(port.prepare(scope, { ...intent, actor: "other" }, action, { bindingRev: "original" })).rejects.toThrow();
    const result = await port.prepare(scope, intent, action, { bindingRev: "original" });
    if (!result.prepared) throw Error("missing reservation");
    const lease = (await first.port.acquire())!;
    expect(result.fence.pinned).toEqual([]);
    expect(lease.held(result.fence)).toBe(true);
    expect(lease.held({ ...result.fence, index: 1 })).toBe(false);
    await expect(port.decision(scope, intent.op, 1)).rejects.toThrow();
    expect((await port.decision(scope, intent.op, intent.index))?.state).toBe("unresolved");
    first.state.revoked = true;
    expect(lease.held(result.fence)).toBe(false);
  });
  expect(first.app.db.query("SELECT 1 FROM effect_pin LIMIT 1").get()).toBeTruthy();
  await first.app.close();
  expect(first.port.inventory(account)).toBe("closed");
  let visited = 0;
  let opened = 0;
  await expect(mounted(b, input => {
    const resolve = input.hold;
    input.open = () => { opened++; };
    input.hold = async (locator, signal) => {
      if (locator.kind !== "recover") throw Error("unexpected");
      expect(locator.key).toEqual({ store: producer.store, op: intent.op, index: intent.index });
      visited++;
      const held = (await resolve(locator, signal))!;
      held.current = () => ({ ...admission, use: { kind: "recover", op: intent.op, index: intent.index } });
      return held;
    };
  })).rejects.toThrow("unresolved");
  expect(visited).toBe(1);
  expect(opened).toBe(0);
});

test("the actual private participant binds artifact reads and rejects a changed call", async () => {
  const { authority, scope: { principal }, state, harness } = await mounted(await bed());
  const a = facts(principal);
  state.admitted = { ...a, producer, use: { kind: "artifact", action: "list", target: {
    space: path.space, kind: "artifact-call", id: "list", rev: account.generation, digest: digest(["list", {}]),
  } } };
  await authority.produce(producer, signal, async scope => {
    await expect(harness.artifacts!.list(scope, { limit: 1 })).rejects.toThrow("forbidden");
    expect((await harness.artifacts!.list(scope, {})).items).toEqual([]);
  });
});

test.each(["direct", "installed"])("an Engine write commits once through the factory's private participant (%s)", async mode => {
  const b = await bed();
  const seed = await mounted(b);
  seed.state.admitted = { ...facts(), producer, use: { kind: "artifact", action: "list", target: {
    space: path.space, kind: "artifact-call", id: "list", rev: account.generation, digest: digest(["list", {}]),
  } } };
  await seed.authority.produce(producer, signal, scope => seed.harness.artifacts!.list(scope, {}));
  const filePath = await seed.env.durable!.file({ user: OWNER, chat: "ship" });
  await seed.app.close();
  const { dev, ino } = await lstat(filePath, { bigint: true });
  const options = mode === "direct" ? { file: { dev, ino } } : { retained: new Map([["thread", fileEnrollment("thread", { dev, ino }, seed.placement)]]) };
  const { authority, scope: { principal }, state, port, harness, env, app } = await mounted(b, undefined, options);
  const a = facts(principal);
  const owner = { user: OWNER, chat: "ship", session: "thread" };
  const declared = (await harness.definitions.workflows(owner)).find(row => row.name === "request" && !row.header.contracts)!;
  const file = await env.files.readBytes(owner, declared.path, { offset: 0, length: a.limits.documentBytes });
  if (file.status !== "bytes" || file.data.length !== file.size) throw Error("unresolved");
  const workflow = { space: path.space, kind: "workflow", id: declared.name, rev: file.hash,
    digest: digest({ path: declared.path, level: declared.level, hash: file.hash }) };
  const proof = ref("empty");
  const basis = { ...a.basis, contracts: [workflow], sources: [proof] };
  const contracts = harness.contracts!;
  const checkpoint = digest(["absent", path, work]);
  const binding = { ...producer, checkpoint };
  const action = (id: "rebind" | "resolve", ...args: unknown[]): Admission => ({
    ...a, basis, checkpoint, producer: binding, use: { kind: "artifact", action: id, target: {
      space: path.space, kind: "artifact-call", id, rev: account.generation, digest: digest([id, ...args]),
    } },
  });
  state.admitted = action("resolve", workflow);
  const resolved = await authority.produce(binding, signal, scope => contracts.resolve(scope, workflow));
  if (resolved.status !== "resolved") throw Error(resolved.status);
  const selection = { work, workflow, contractDigest: resolved.digest, basis, state: "empty", proof, comparison: proof } satisfies Parameters<typeof contracts.rebind>[3];
  state.admitted = action("rebind", "bind", null, selection);
  const book = await authority.produce(binding, signal, scope => contracts.rebind(scope, "bind", null, selection));
  if (!book.ok) throw Error(book.status);
  const { bindingRev } = book;
  const { admission, intent: previous } = effect(false, principal);
  const intent = { ...previous, basis };
  const grant = admission.binding!;
  state.admitted = { ...admission, basis, use: { kind: "effect", intent, action: "post", bindingRev, local: false },
    binding: { ...grant, request: { ...grant.request, intent }, approval: { ...grant.approval, bindingRev } } };
  await authority.produce(producer, signal, async (_, { effects }) => {
    const lease = (await port.acquire())!;
    const command = { intent, action: "post", args: ["dock"], mode: "paired" } satisfies Parameters<typeof effects.reserveIntent>[0];
    expect((await effects.reserveIntent(command)).reserved).toBe(true);
    const outcome = await effects.commitEffect(command, db => {
      db.run("INSERT INTO kv VALUES(?,?,?)", [OWNER, "docked", "yes"]);
      return { state: "committed", changes: [ref("port")], prior: [], resultRefs: [], original: null, result: true };
    });
    expect(lease.confirmed(intent, outcome.receipt)).toBe(true);
    expect(app.db.query("SELECT store,generation FROM evidence_peer WHERE user=?").all(OWNER))
      .toEqual([{ store: producer.store, generation: account.generation }]);
    expect(app.db.query("SELECT item FROM evidence_retention WHERE user=? AND origin=? AND kind='session'").all(OWNER, "ship"))
      .toEqual([{ item: "thread" }]);
    expect(app.db.query("SELECT 1 FROM evidence_unplaced").get()).toBeNull();
    expect(lease.confirmed(intent, { ...outcome.receipt, seq: "123" })).toBe(false);
    expect((await effects.reserveIntent(command)).reserved).toBe(false);
    expect(app.db.query("SELECT 1 FROM effect_fence WHERE settled=0").get()).toBeNull();
  });
  // The writer sees the committed destination, then the independent
  // acknowledgement lookup loses it until the next process opens the seat.
  const later = { ...intent, op: "next" };
  const next: Admission = { ...admission, basis, use: { kind: "effect", intent: later, action: "post", bindingRev, local: false },
    binding: { ...grant, request: { ...grant.request, intent: later }, approval: { ...grant.approval, bindingRev } } };
  state.admitted = next;
  state.hidden = true;
  await authority.produce(producer, signal, async (_, { effects }) => {
    const command = { intent: later, action: "post", args: ["dock"], mode: "paired" } satisfies Parameters<typeof effects.reserveIntent>[0];
    expect((await effects.reserveIntent(command)).reserved).toBe(true);
    await effects.commitEffect(command, db => {
      db.run("INSERT INTO kv VALUES(?,?,?)", [OWNER, "visits", "1"]);
      return { state: "committed", changes: [ref("port")], prior: [], resultRefs: [], original: null, result: true };
    });
    expect(app.db.query("SELECT 1 FROM effect_fence WHERE settled=0").get()).toBeTruthy();
  });
  await app.close();
  let recovered = 0;
  let missing = true;
  let interrupted = false;
  const recover = (input: AuthorityMount) => {
    const hold = input.hold;
    input.hold = async (locator, signal) => {
      if (locator.kind !== "recover" || locator.key.op !== later.op) return;
      const held = (await hold(locator, signal))!;
      const prove = placement(next);
      held.provenance = (db, scope, source) => {
        if (missing || interrupted && recovered > 0) return;
        const proof = prove(db, scope, source);
        if (source.table === "effect_receipt" && source.receipt.attempt === work.attempt && source.receipt.state === "committed"
          && source.value.intent.op === later.op && proof) recovered++;
        return proof;
      };
      held.current = db => db.query("SELECT 1 FROM kv WHERE user=? AND key='visits' AND value='1'").get(OWNER)
        ? { ...next, use: { kind: "recover", op: later.op, index: later.index } } : undefined;
      return held;
    };
  };
  await expect(mounted(b, recover, options)).rejects.toThrow("unresolved");
  // The original receipt is proven at lookup but the hold disappears
  // during peer acknowledgement. The local fence must remain for restart.
  missing = false;
  interrupted = true;
  await expect(mounted(b, recover, options)).rejects.toThrow("unresolved");
  expect(recovered).toBe(1);
  interrupted = false;
  const reopened = await mounted(b, recover, options);
  expect(recovered).toBeGreaterThanOrEqual(3);
  expect(reopened.app.db.query("SELECT 1 FROM effect_fence WHERE settled=0").get()).toBeNull();
  expect(reopened.app.db.query("SELECT item FROM evidence_retention WHERE user=? AND origin=? AND kind='session'").all(OWNER, "ship"))
    .toEqual([{ item: "thread" }]);
  expect(reopened.app.db.query("SELECT value FROM kv WHERE user=? AND key='visits'").get(OWNER)).toEqual({ value: "1" });
});

test("a producer can publish only the observed event and a current ordered selection", async () => {
  const { env, app, authority, state, scope: { principal }, port } = await mounted(await bed());
  const event: WorkEvent = { id: "arrival", sourceStore: producer.store, generation: account.generation, seq: "1",
    scope: path, work, kind: "progress", at: 50, audience: [principal], rev: "1" };
  const a: Admission = { ...facts(principal), producer, eventDigest: digest(event),
    use: { kind: "evidence", action: "publish", target: ref(event.id) } };
  state.admitted = a;
  await authority.produce(producer, signal, async scope => {
    expect(authority.beatCount(scope, work)).toBeUndefined();
    const trace = { scope, run: work.run, generation: scope.generation, path };
    expect(authority.trace({ ...trace, kind: "run_started" })).toBe(true);
    expect(authority.trace(trace)).toBe(false);
    expect(authority.trace({ ...trace, agent: "unknown" })).toBe(false);
    await expect(env.evidence!.publish(scope, { ...event, sourceStore: "other" })).rejects.toThrow();
    await expect(env.evidence!.publish(scope, { ...event, at: 51 })).rejects.toThrow();
    expect((await env.evidence!.publish(scope, event)).status).toBe("recorded");
    expect((await env.work!.record(scope, event)).status).toBe("duplicate");
    expect(app.db.query("SELECT value FROM kv WHERE user=? AND key=?").get(OWNER, event.id)).toEqual({ value: "1" });
  });
  const keys = ["b01", "b02"];
  const artifact = { ...ref("plan"), kind: "artifact" };
  const head = { ...ref("window"), kind: "window" };
  const members = ["end", ...keys].map(part => ({ ...head, part, kind: "window-part", rev: "p-" + part, digest: digest(part) }));
  const parts = members.slice(1);
  const chosen = { work, bindingRev: "v", use: "u", artifact, parts };
  const checkpoint = digest([path, work, "v", "beatCount", "u", artifact, keys]);
  const p = { ...producer, checkpoint };
  const revision = { scope: path, origin: work, artifact: artifact.id, rev: artifact.rev,
    contentDigest: artifact.digest, parts: members };
  const beats = { chosen, revision, window: { artifact, head, parts: structuredClone(members) } };
  state.admitted = { ...a, checkpoint, producer: p, beats };
  await authority.produce(p, signal, async scope => {
    const lease = (await port.acquire())!;
    expect(authority.beatCount(scope, work)?.value).toBe(2);
    expect(authority.beatCount(scope, { ...work, attempt: "two" })).toBeUndefined();
    beats.window.parts.reverse();
    expect(lease.current()).toBe(false);
    expect(authority.beatCount(scope, work)).toBeUndefined();
  });
  await expect(authority.produce(p, signal, async () => true)).rejects.toThrow();
});

test("a partial inventory, changed writer or unverified pending item cannot open admission", async () => {
  const b = await bed();
  let opened = 0;
  let closed = 0;
  let visited = 0;
  await expect(mounted(b, input => {
    input.inventory = () => ({ scope: account, barred: true, state: "unavailable" });
    input.open = () => { opened++; };
    input.close = async () => { closed++; };
  })).rejects.toThrow("unresolved");
  expect(opened).toBe(0);
  expect(closed).toBe(1);
  await expect(mounted(b, input => {
    input.pending = async function* () {
      yield [];
      yield [{ store: "dock", op: "pending", index: 0 }];
      yield [];
      visited++;
    };
    input.open = () => { opened++; };
    input.close = async () => { closed++; };
  })).rejects.toThrow("unresolved");
  expect(visited).toBe(1);
  expect(opened).toBe(0);
  expect(closed).toBe(2);
  const { authority, auth, port, state, app, store } = await mounted(b);
  await expect(authority.read(auth, target, signal, async () => {
    const held = (await port.acquire())!;
    state.generation = "other";
    expect(authority.current()).toBeUndefined();
    expect(held.current()).toBe(false);
    state.generation = account.generation;
    expect(held.current()).toBe(false);
  })).rejects.toThrow("stale");
  const turn = await app.writes.run(db => {
    const t = store.user(OWNER).beginTurn({ chat: "ship", kind: "normal" });
    db.run("INSERT INTO turn_ledger(user,turn,chat,session,message,created) VALUES(?,?,?,?,?,?)",
      [OWNER, t.id, "ship", "thread", "entry", 1]);
    db.run(`INSERT INTO turn_ledger_piece(user,turn,id,run,agent,definition,state,started)
      VALUES(?,?,?,?,?,?,?,?)`, [OWNER, t.id, "piece", "watch", "lead", "pilot", "working", 2]);
    return t.id;
  });
  const head: ReadTarget = { kind: "run", id: "watch", run: "watch", turn, chat: "ship", session: "thread",
    operation: "run-heads", generation: account.generation, depth: "summary" };
  expect(await authority.read(auth, head, signal, async s => s.path.turn)).toBe(turn);
  for (const wrong of [{ turn: "another" }, { session: "second" }, { run: "another" }, { chat: null }]) {
    await expect(authority.read(auth, { ...head, ...wrong }, signal, async () => true)).rejects.toThrow();
  }
  await app.writes.run(db => {
    db.run(`INSERT INTO turn_ledger_piece(user,turn,id,run,agent,definition,state,started)
      VALUES(?,?,?,?,?,?,?,?)`, [OWNER, "other", "extra", "watch", "second", "pilot", "working", 3]);
  });
  await expect(authority.read(auth, head, signal, async () => true)).rejects.toThrow();
  const abort = new AbortController();
  await expect(authority.read(auth, target, abort.signal, async () => {
    const lease = (await port.acquire())!;
    abort.abort();
    expect(lease.current()).toBe(false);
  })).rejects.toThrow("stale");
  await expect(authority.read(auth, target, signal, async () => {
    const held = (await port.acquire())!;
    state.writer = "second";
    expect(held.current()).toBe(false);
  })).rejects.toThrow("stale");
  await expect(authority.read(auth, target, signal, async () => {
    const held = (await port.acquire())!;
    await app.writes.run(db => { db.run("UPDATE talk SET chat=NULL WHERE user=? AND id=?", [OWNER, target.id]); });
    expect(held.current()).toBe(false);
  })).rejects.toThrow("stale");
});

test("mounted correction reads hold the page and refuse an unapproved producer even with matching claims", async () => {
  const b = await bed();
  const example = family.tools.find(t => t.name === "correction_preview")!.example;
  const { ref: id, rev } = example;
  if (typeof id !== "string" || typeof rev !== "string") throw Error();
  const chat = "ship";
  const session = "talk-preview";
  const agent = { id: "assistant-1", definition: "assistant" };
  const origin = { ...work, session, talk: session };
  const selector = { ref: id, rev };
  const path = "/api/v1/chats/:chat/evidence/:id/impact";
  async function open() {
    let admission: ReturnType<CorrectionHold["current"]>;
    let evidence: EvidenceService;
    let released = 0;
    let acquired = 0;
    let onAcquire: (() => Promise<void>) | undefined;
    let onRead: (() => void) | undefined;
    let observed: Delivery | undefined;
    const owner = await mounted(b, input => {
      const hold = input.hold;
      input.hold = async (locator, abort) => {
        const held = await hold(locator, abort);
        if (held) held.visible = (_, scope, to, item) => to === agent.id && digest(item) === digest(scope.grant);
        return held;
      };
    }, {}, false, undefined, undefined, async () => {
      acquired++;
      await onAcquire?.();
      return {
        evidence, current: () => admission, release: () => { released++; },
        coverage(source) {
          onRead?.();
          if (source.id !== id) return;
          return { unknown: false,
            active: [{ id: "caller", source, recipient: "reader", delivery: observed }],
            owed: [{ id: "clerk", source, recipient: "reader" }] };
        },
      };
    });
    const { app, auth, authority } = owner;
    const catalog = await authority.read(auth, { kind: "talks", operation: "talk-heads", id: chat, chat, depth: "summary" }, signal, async s => s);
    const thread = await authority.read(auth, { ...target, session, id: session }, signal, async s => s);
    const source = { ...ref(selector.ref), rev: selector.rev, space: catalog.path.space };
    const child = { ...ref("copy"), space: source.space };
    const material = { source, size: 20, mode: "reference", unit: "utf16" } satisfies Pick<Delivery, "source" | "size" | "mode" | "unit">;
    const offered: Delivery = { ...material, recipient: "reader", request: "request-origin", id: "submission-part",
      conversation: "private-seat", status: "offered", form: "unknown", offeredSeq: "1" };
    const admitted: Delivery = { ...offered, status: "admitted", form: "range", placedSeq: "2" };
    const visible: Delivery = { ...admitted, status: "request-visible", visibleSeq: "3", size: 3,
      span: { part: "private-position", from: 12, to: 15, digest: "slice-hash" } };
    const sent: Delivery = { ...visible, status: "transport", sentSeq: "4" };
    observed = sent;
    function records(scope: TrustedRunScope, recipient: string) {
      return new EvidenceService({
        db: app.db, writes: app.writes, now: () => 1, store: producer.store, scope, recipient,
        rows: 40, bytes: 60000, authorize: () => !owner.state.revoked, visible: (_, s, to, r) =>
          s.path.space === source.space && [account.principal, agent.id].includes(to) && r.space === source.space,
        external: () => "unknown", attest: () => true, producer: () => false, intake() { throw Error(); },
        provenance: (db, who) => db.inTransaction && same(who, catalog) ? { complete: true,
          sources: [{ chat, kind: "scope" }], peers: [{ chat, session, store: producer.store, generation: catalog.generation }] } : undefined,
        observed: (_, row) => [offered, admitted, visible, sent].some(d => digest(d) === digest(row)),
      });
    }
    function page(after?: string) {
      evidence = records(catalog, account.principal);
      admission = { scope: catalog, store: producer.store, writer: "first", recipient: account.principal, source, version: "one",
        basis: { scope: catalog.path, reads: [], sources: [], contracts: [] },
        request: { chat, caller: { kind: "page", auth }, query: { ...selector, cursor: after } } };
    }
    page();
    const e = records(catalog, account.principal);
    const audience = [account.principal, agent.id];
    await app.writes.run(db => {
      for (const record of [source, child]) e.append(db, { origin: record.digest, type: "observation", author: "keeper",
        producer: origin, material: { ...material, source: record }, fields: [], audience,
        basis: { scope: catalog.path, sources: [], reads: [], contracts: [] } }, null);
      e.link(db, { id: "used", from: source, to: child, producer: origin, relation: "use", strength: "direct", audience });
      for (const row of [offered, admitted, visible, sent]) e.delivery(db, row);
    });
    const route = app.routes.fix().get(path)!.get("GET")!.route;
    async function read(after?: string, revision = selector.rev, selected = chat) {
      if (!("handle" in route)) throw Error();
      const reply = await route.handle({ auth, user: OWNER, params: { id: selector.ref, chat: selected }, query: { rev: revision, after },
        signal, body: undefined });
      const value: unknown = JSON.parse(JSON.stringify(reply));
      expect(replyProblems(app, "GET " + path, value)).toEqual([]);
      if (!isRecord(value) || !Array.isArray(value.items)) throw Error();
      return { item: value.items[0], next: value.next };
    }
    const tool = (await owner.env.tools.all({ user: OWNER, session, chat })).find(t => t.name === "correction_preview");
    if (!tool) throw Error();
    expect(tool.description.length).toBeGreaterThan(0);
    const scope = { user: OWNER, session, chat };
    const basis = { scope: thread.path, sources: [], reads: [], contracts: [] };
    const approved: ToolAdmission = { scope: thread, op: "preview", invocation: "invocation", work: origin,
      basis, approvals: [], intents: [], fences: [] };
    const { run, checkpoint, submission } = producer;
    const caller = { scope, agent, run, callId: "call", admission: approved };
    function arm() {
      const request = { scope: thread, root: session, store: producer.store, writer: "first", run, agent, inputDigest: "opening" };
      owner.state.admitted = { ...facts(), ...request, actor: agent.id, agent, origin, basis, recipient: agent.id, checkpoint, producer,
        enrollment: { request, origin, basis, submission, checkpoint, record: { session, role: "lead", parts: [], withdrawn: [] } },
        use: { kind: "evidence", action: "record", target: { ...source, kind: "talk", id: session, rev: run, digest: request.inputDigest } } };
      evidence = records(thread, agent.id);
      admission = { scope: thread, store: producer.store, writer: "first", recipient: agent.id, source, basis, version: "one", checkpoint,
        firstInvocation: approved.invocation, call: { name: "correction_preview", tier: "read", from: "host", args: selector,
          op: approved.op, invocation: approved.invocation },
        request: { chat, caller: { kind: "assistant", ...caller }, query: selector } };
    }
    const call = (change: Partial<typeof caller> = {}, args = example) =>
      tool.run(args, { ...caller, ...change, signal, onUpdate() {} });
    return { app, auth, authority, state: owner.state, read, page, arm, approved, call,
      balanced: () => acquired === released, change: (change: Partial<Delivery>) => { observed = { ...sent, ...change }; },
      during: (fn?: () => void) => { onRead = fn; }, before: (fn: () => Promise<void>) => { onAcquire = fn; } };
  }

  const first = await open();
  const changed = () => first.app.db.query("SELECT total_changes() AS n").get();
  const before = changed();
  const head = await first.read();
  if (typeof head.next !== "string") throw Error();
  const cursor = head.next;
  expect(head.item).toMatchObject({ coverageUnknown: true,
    active: [{ id: "caller", delivery: { status: "transport", form: "range" } }], owed: [{ id: "clerk" }] });
  expect(JSON.stringify(head)).not.toMatch(/request-origin|private-position|private-seat|slice-hash|submission-part|digest|checkpoint/);
  first.page(cursor);
  expect((await first.read(cursor)).item).toMatchObject({ path: ["used"] });
  first.page();
  first.change({ form: "whole" });
  expect((await first.read()).item.active).toEqual([{ id: "caller" }]);
  first.change({ request: "different" });
  await expect(first.read()).rejects.toThrow("correction_unavailable");
  first.change({});
  await expect(first.read(undefined, "other")).rejects.toThrow("correction_unavailable");
  await expect(first.read(undefined, rev, "elsewhere")).rejects.toThrow("correction_unavailable");
  first.during(() => { first.state.writer = "replaced"; });
  await expect(first.read()).rejects.toThrow("correction_unavailable");
  first.state.writer = "first";
  first.during();
  first.arm();
  expect((await first.call()).error).toBe(true);
  await first.authority.produce(producer, signal, async () => {
    expect((await first.call()).error).toBe(true);
    expect((await first.call({ admission: { ...first.approved, invocation: "other" } })).error).toBe(true);
    expect((await first.call({ admission: { ...first.approved, op: "other" } })).error).toBe(true);
    expect((await first.call({ run: "other" })).error).toBe(true);
    expect((await first.call({}, { ...example, chat: "elsewhere" })).error).toBe(true);
  });
  expect((await first.call()).error).toBe(true);
  expect(changed()).toEqual(before);
  first.state.revoked = false;
  first.during();
  first.page();
  first.before(() => first.app.auth.endSession(first.auth.credential!.hash));
  await expect(first.read()).rejects.toThrow("correction_unavailable");
  expect(first.balanced()).toBe(true);
  await first.app.close();
  const reopened = await open();
  reopened.page(cursor);
  await expect(reopened.read(cursor)).rejects.toThrow("correction_stale");
  reopened.page();
  expect((await reopened.read()).item).toEqual(head.item);
  expect(reopened.balanced()).toBe(true);
});

function assistant(owner: Awaited<ReturnType<typeof mounted>>) {
  const { app, auth, authority, placed } = owner;
  const routes = app.routes.fix();
  const completions: Promise<void>[] = [];
  const receipts: string[] = [];
  const post = authority.post.bind(authority);
  authority.post = (auth, session, message, sink, signal, stored) => {
    const result = post(auth, session, message, { ...sink, error(e) {
      throw Error(JSON.stringify({ chat: !!app.db.query("SELECT 1 FROM talk WHERE id=? AND chat IS NOT NULL").get(session), calls: owner.model.requests.length, e }));
    } }, signal, () => {
      receipts.push(session);
      placed.set(session, null);
      stored?.();
    });
    completions.push(result);
    return result;
  };
  type RoutesByIndex = ReturnType<typeof talkRoutes>;
  type Routes = RoutesByIndex[number];
  async function call<M extends "GET" | "POST", S extends string>(method: M, suffix: S, talk = "", query = {}, body?: unknown,
    abort = signal, entry = "") {
    const path = "/api/v1/talks" + suffix;
    const route = routes.get(path)!.get(method)!.route;
    if (!("handle" in route)) throw Error(path);
    const reply = await route.handle({ params: { talk, entry, op: entry }, query, body, user: OWNER, auth, signal: abort });
    type Reply = RouteReply<S extends "" ? M extends "GET" ? RoutesByIndex[0] : RoutesByIndex[1]
      : Extract<Routes, { path: `/api/v1/talks${S}` }>>;
    function valid(value: unknown): value is Reply {
      const problems = replyProblems(app, method + " " + path, value);
      expect(problems).toEqual([]);
      return problems.length === 0;
    }
    const sent: unknown = JSON.parse(JSON.stringify(reply));
    if (!valid(sent)) throw Error(path);
    return sent;
  }
  return { call, completions, receipts };
}

test("mounted Assistant stores one post on each root and reads its indexed pages across reopen", async () => {
  const b = await bed();
  const first = await mounted(b);
  const { call, completions, receipts } = assistant(first);
  const sessions = new Map<string, string | null>();
  for (const chat of ["ship", null]) {
    const created = await call("POST", "", "", {}, { chat, message: "bay" });
    expect(created.talk).toMatchObject({ chat, first: "bay" });
    sessions.set(created.talk.id, chat);
    await completions.at(-1);
  }
  expect(receipts).toEqual([...sessions.keys()]);
  expect(first.model.requests).toHaveLength(2);
  await first.app.close();
  const reopened = await mounted(b);
  const read = assistant(reopened).call;
  for (const [session, chat] of sessions) {
    const list = await read("GET", "", "", { chat: chat ?? "none" });
    expect(list.items).toMatchObject([{ id: session, chat }]);
    const latest = await read("GET", "/:talk", session, { limit: 1 });
    // The rig timestamps its replies at zero. The user's entry has the
    // later timestamp and is the newest recorded item.
    expect(latest.entries).toMatchObject([{ kind: "user", text: "bay" }]);
    expect(latest.next).toBeTruthy();
    const older = await read("GET", "/:talk", session, { limit: 1, after: latest.next });
    expect(older.asOf).toBe(latest.asOf);
    expect(await read("GET", "/:talk", session, { limit: 1, before: latest.before })).toEqual(older);
    expect(older.entries).toMatchObject([{ kind: "agent", text: chat ? "A1" : "B2" }]);
    expect(older.entries[0]!.at).toBeLessThan(latest.entries[0]!.at);
    expect((await read("GET", "/:talk", session)).entries).toEqual([...older.entries, ...latest.entries]);
    const entry = latest.entries[0]!;
    const query = { revision: entry.revision, generation: older.pageGeneration, epoch: older.talk.epoch,
      from: 0, to: 3, field: "text" };
    const range = await read("GET", "/:talk/entries/:entry/range", session, query, undefined, signal, entry.id);
    expect(range.text).toBe("bay");
    const work = await read("GET", "/:talk/work", session);
    expect(work.ended).toBe(true);
    expect(work.unavailable).toBeUndefined();
    expect(work.high).toBe(work.seq);
    await expect(read("POST", "/:talk/stop", session, { op: "late", run: work.run, generation: work.generation,
      rev: latest.talk.rev, epoch: latest.talk.epoch })).rejects.toThrow("stale");
    await expect(read("POST", "/:talk/close", session)).rejects.toThrow("invalid");
    let partial = await read("GET", "/:talk/work", session, { limit: 2 });
    expect(partial).toMatchObject({ seq: 2, unavailable: true, reason: "indexing" });
    expect(partial.next).toBeTruthy();
    await expect(read("GET", "/:talk/work", session, { limit: 2, after: partial.next + "a" })).rejects.toThrow("stale");
    for (let i = 0; i < work.seq && partial.next; i++) {
      const next = await read("GET", "/:talk/work", session, { limit: 2, after: partial.next });
      expect(next.asOf).toBe(partial.asOf);
      expect(next.seq).toBeGreaterThan(partial.seq);
      partial = next;
    }
    expect(partial).toMatchObject({ agents: work.agents, ended: true, seq: work.seq });
  }

  const session = receipts[0]!;
  const abort = new AbortController();
  const api = reopened.harness.evidence!;
  let details = 0;
  reopened.harness.evidence = { ...api, async range(...args) {
    const part = await api.range(...args);
    expect(part.unavailable).toBeUndefined();
    expect(part.field).toBe("event");
    details++;
    if (details === 1) abort.abort(Error("cancelled"));
    else await reopened.app.auth.endSession(reopened.auth.credential!.hash);
    return part;
  } };
  await expect(read("GET", "/:talk/work", session, {}, undefined, abort.signal)).rejects.toThrow("cancelled");
  expect(details).toBe(1);
  await expect(read("GET", "/:talk/work", session)).rejects.toThrow("stale");
  expect(details).toBe(2);
});

test("mounted Assistant retains a stored post after disconnect and serializes identical admissions", async () => {
  const owner = await mounted(await bed());
  const { harness } = owner;
  const { call, completions, receipts } = assistant(owner);
  const api = harness.talks!;
  const disconnected = new AbortController();
  let first = true;
  harness.talks = { ...api, async head(scope, budget) {
    if (first) {
      first = false;
      expect(receipts).toEqual(["thread"]);
      disconnected.abort(Error("disconnected"));
    }
    return api.head!(scope, budget);
  } };
  const post = (abort?: AbortSignal) => call("POST", "/:talk/messages", "thread", {}, { message: "bay" }, abort);
  const one = post(disconnected.signal);
  const two = post();
  await expect(one).rejects.toThrow("disconnected");
  expect((await two).talk.id).toBe("thread");
  await Promise.all(completions);
  expect(receipts).toEqual(["thread", "thread"]);
  expect(owner.model.requests).toHaveLength(2);
  const detail = await call("GET", "/:talk", "thread");
  expect(detail.entries.filter(e => e.kind === "user").map(e => e.text)).toEqual(["bay", "bay"]);
  await expect(post(disconnected.signal)).rejects.toThrow("disconnected");
  expect(completions).toHaveLength(2);
  await expect(call("POST", "/:talk/messages", "thread", {}, { message: "pier" })).rejects.toThrow("forbidden");
  expect(receipts).toHaveLength(2);
  expect(owner.model.requests).toHaveLength(2);
  const entry = detail.entries.find(item => item.kind === "user")!;
  let revoked = false;
  const old = harness.talks;
  harness.talks = { ...old, async entryRange(...args) {
    const part = await api.entryRange!(...args);
    expect(part.text).toBe("bay");
    await owner.app.auth.endSession(owner.auth.credential!.hash);
    revoked = true;
    return part;
  } };
  await expect(call("GET", "/:talk/entries/:entry/range", "thread", { field: "text", revision: entry.revision,
    generation: detail.pageGeneration, epoch: detail.talk.epoch, from: 0, to: 3 }, undefined, signal, entry.id)).rejects.toThrow("stale");
  expect(revoked).toBe(true);
});

test("mounted Assistant cleans up only an unadmitted opening and retains a lost receipt", async () => {
  const stop = new AbortController();
  let cancel = false;
  const owner = await mounted(await bed(), input => {
    const enroll = input.enroll!;
    input.enroll = async (request, signal) => {
      if (cancel) stop.abort(Error("cancelled"));
      return enroll(request, signal);
    };
  });
  const { app, harness } = owner;
  const { call, receipts, completions } = assistant(owner);
  const rows = () => app.db.query("SELECT id, chat, opened FROM talk WHERE user=? ORDER BY id").all(OWNER);
  const initial = rows();
  const create = (message: string, signal?: AbortSignal) =>
    call("POST", "", "", {}, { message, chat: "ship" }, signal);
  await expect(create("pier")).rejects.toThrow("forbidden");
  expect(rows()).toEqual(initial);
  cancel = true;
  await expect(create("bay", stop.signal)).rejects.toThrow("cancelled");
  await expect(create("bay", stop.signal)).rejects.toThrow("cancelled");
  cancel = false;
  expect(rows()).toEqual(initial);
  expect(receipts).toHaveLength(0);
  expect(owner.model.requests).toHaveLength(0);
  // Simulate loss at the outer side of the durable callback, before the
  // lane could deliver the acknowledgement to the caller.
  const post = harness.talk!;
  let kept = "";
  harness.talk = (scope, agent, text, sink, signal, options) =>
    post(scope, agent, text, sink, signal, { ...options, stored() {
      kept = scope.session;
      throw Error("lost");
    } });
  await expect(create("bay")).rejects.toThrow("unavailable");
  harness.talk = post;
  expect(kept).toBeTruthy();
  expect(rows()).toHaveLength(initial.length + 1);
  expect(owner.turns.talks.scopeOf(OWNER, kept)).toEqual({ user: OWNER, session: kept, chat: "ship" });
  const recovered = await call("GET", "/:talk", kept);
  expect(recovered.entries).toMatchObject([{ kind: "user", text: "bay" }]);
  expect(receipts).toHaveLength(0);
  expect(completions).toHaveLength(3);
  const after = rows();
  await expect(create("pier")).rejects.toThrow("forbidden");
  expect(rows()).toEqual(after);

  const disconnected = new AbortController();
  const api = harness.talks!;
  harness.talks = { ...api, async head(scope, budget) {
    disconnected.abort(Error("disconnected"));
    return api.head!(scope, budget);
  } };
  // The fixture's writer owns just one conversation per open seat.
  // Use a separate root to lose the HTTP reply after a delivered receipt.
  const openAlone = () => call("POST", "", "", {}, { message: "bay", chat: null }, disconnected.signal);
  await expect(openAlone()).rejects.toThrow("disconnected");
  harness.talks = api;
  await completions.at(-1);
  expect(receipts).toHaveLength(1);
  const admitted = receipts[0]!;
  expect(admitted).not.toBe(kept);
  const snapshot = rows();
  expect(snapshot).toHaveLength(after.length + 1);
  await expect(openAlone()).rejects.toThrow("disconnected");
  expect(rows()).toEqual(snapshot);
  expect(owner.turns.talks.scopeOf(OWNER, admitted)).toEqual({ user: OWNER, session: admitted });
  expect((await call("GET", "/:talk", kept)).entries).toEqual(recovered.entries);
  const delivered = await call("GET", "/:talk", admitted);
  expect(delivered.entries.filter(e => e.kind === "user")).toHaveLength(1);
  expect(delivered.entries.filter(e => e.kind === "agent")).toHaveLength(1);
  expect(owner.model.requests).toHaveLength(1);
});

test("mounted Assistant holds the next admission behind its busy owner and shares the indexed board", async () => {
  const hold = gate();
  const owner = await mounted(await bed(), undefined, { generation: account.generation }, false, hold);
  const { harness, app, auth, model } = owner;
  const { call, completions, receipts } = assistant(owner);
  const post = () => call("POST", "/:talk/messages", "thread", {}, { message: "bay" });
  const started = Promise.withResolvers<void>();
  const send = harness.talk!;
  let sends = 0;
  harness.talk = (...args) => {
    if (++sends === 2) started.resolve();
    return send(...args);
  };
  try {
    await post();
    await model.received(1);
    const busy = await call("GET", "/:talk/work", "thread");
    if (!busy.run) throw Error("missing busy run");
    expect(busy.ended).toBe(false);
    expect(busy.unavailable).toBeUndefined();
    const board = app.routes.fix().get("/api/v1/runs/:run/board")!.get("GET")!.route;
    if (!("handle" in board)) throw Error("board");
    expect(await board.handle({ user: OWNER, auth, signal, params: { run: busy.run },
      query: { chat: "ship", session: "thread" }, body: undefined })).toMatchObject({
      runs: [{ run: busy.run, generation: busy.generation, what: "talk", state: "active", source: "live" }],
    });
    const next = post();
    await Promise.race([started.promise, next]);
    expect(sends).toBe(2);
    expect(receipts).toEqual(["thread"]);
    expect(model.requests).toHaveLength(1);
    hold.open();
    expect((await next).talk.id).toBe("thread");
    expect(receipts).toEqual(["thread", "thread"]);
    await Promise.all(completions);
    expect(model.requests).toHaveLength(2);
    const done = await call("GET", "/:talk/work", "thread");
    expect(done.run).not.toBe(busy.run);
    expect(done.ended).toBe(true);
    expect(done.unavailable).toBeUndefined();
    expect(app.db.query("SELECT run FROM call WHERE user=? AND run IN (?,?)").all(OWNER, busy.run, done.run)).toHaveLength(2);
  } finally {
    hold.open();
    await Promise.allSettled(completions);
    harness.talk = send;
  }
});

type Mounted = Awaited<ReturnType<typeof mounted>>;
type Decision = Extract<OwnerCommand, { kind: "approval" | "answerJob" | "cancelJob" }>;

async function busyQuestions({ app, authority }: Mounted, chat: string, job: string) {
  const { rows } = authority.jobReadLimits();
  await app.writes.run(db => {
    db.run(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<=?)
      INSERT INTO approval(user,id,chat,turn,job,agent,call,tool,lane,args,asked,state)
      SELECT ?, 'sibling-'||i, ?, NULL, 'sibling-'||i, '{}','other','move','assistant','{}',i,'waiting' FROM n`,
      [rows, OWNER, chat]);
    db.run(`INSERT INTO approval(user,id,chat,turn,job,agent,call,tool,lane,args,asked,state)
      VALUES('other','elsewhere',?,NULL,?,'{}','other','move','assistant','{}',1,'waiting'),
        (?,'another-chat','other',NULL,?,'{}','other','move','assistant','{}',1,'waiting'),
        (?,'another-turn',?,'old',?,'{}','other','move','assistant','{}',1,'waiting')`,
      [chat, job, OWNER, job, OWNER, chat, job]);
  });
}

async function readQuestions({ app, auth }: Pick<Mounted, "app" | "auth">, job: string) {
  const path = "/api/v1/jobs/:job/questions";
  const route = app.routes.fix().get(path)?.get("GET")?.route;
  if (!route || !("handle" in route)) throw Error("missing");
  const value = await route.handle({ auth, user: OWNER, signal, params: { job }, query: {}, body: undefined });
  function valid(reply: unknown): reply is RouteReply<ReturnType<typeof reviewRoutes>[3]> {
    const problems = replyProblems(app, "GET " + path, reply);
    expect(problems).toEqual([]);
    return problems.length === 0;
  }
  if (!valid(value)) throw Error("questions");
  return value;
}

async function decide(owner: Mounted, item: Original, observed?: ReturnType<typeof pressOf>) {
  const { app, auth } = owner;
  const action = item.live!.action;
  if (!("job" in action)) throw Error("job");
  const { job } = action;
  const approval = action.kind === "approval";
  const path = approval ? "questions/:question/answer" : action.kind === "answerJob" ? "answer" : "cancel";
  const route = app.routes.fix().get("/api/v1/jobs/:job/" + path)?.get("POST")?.route;
  if (!route || !("handle" in route)) throw Error("missing");
  const press = pressOf(item);
  const question: Record<string, string> = approval ? { question: action.id } : {};
  const body = approval ? { press: observed ?? press, ...action.answer } : action.kind === "answerJob"
    ? { press, ...action.answer, question: action.question, questionRev: action.questionRev } : undefined;
  return route.handle({ auth, user: OWNER, signal, params: { job, ...question }, query: body ? {} : press, body });
}

async function readJob({ app, auth }: Pick<Mounted, "app" | "auth">, job: string, query: Record<string, string> = {}, abort = signal) {
  const path = "/api/v1/jobs/:job" + (query.trace ? "" : "/record");
  const route = app.routes.fix().get(path)?.get("GET")?.route;
  if (!route || !("handle" in route)) throw Error("missing");
  const value = await route.handle({ auth, user: OWNER, signal: abort, params: { job }, query, body: undefined });
  expect(replyProblems(app, "GET " + path, value)).toEqual([]);
  return value;
}

async function enrolledJob(kind: "approval" | "answer" | "cancel" | "queued" | "failed", resume?: Bed) {
  const b = resume ?? await bed();
  const held = gate();
  const job = "haul";
  const session = "journey";
  const chat = "ship";
  const definition = kind === "approval" ? "co-gm" : "assistant";
  const agent = { id: definition + "-1", definition, job, ...(kind === "approval" && { agentLane: "gm", tier: "staff" }) };
  const start = { agent: definition, brief: "A", ...(kind === "answer" && { limits: { askAt: 1000 } }) };
  const args = { sum: "2+2" };
  if (kind === "approval") {
    await mkdir(b.paths.files, { recursive: true });
    await writeFile(b.paths.globalConfig, "permissions:\n  engine: confirm\n");
  }
  const answers: Answer[] = [kind === "failed" ? { pieces: [{ hold: held }], end: { error: resume ? "401: second refusal" : "400: scripted refusal" } }
    : kind === "approval" ? { pieces: [{ call: "roll", args, id: "write" }] }
    : kind === "answer" ? { pieces: [{ call: "todo", args: { items: [] } }], usage: { input: 1000, output: 100 } }
    : { pieces: [{ hold: held }, { text: "A" }] }, { pieces: [{ text: "B" }] }];
  const ids = resume ? [] : [session, job];
  const member: LiveSelection = { id: "seat", run: job, kind: "job", job, generation: account.generation,
    scope: { user: OWNER, session, chat }, agent };
  const retained = new Map<string, Original>();
  let presented: ApprovalTarget | undefined;
  let observedJob: JobView | undefined;
  const gatekeeper = { member, allowed: () => true, current: () => true, missing: false, competing: false,
    expired: false, changed: false };
  const question = Promise.withResolvers<ApprovalTarget>();
  const waiting = Promise.withResolvers<void>();
  const asking = Promise.withResolvers<void>();
  const ended = Promise.withResolvers<JobView>();
  const calls: ProducerCall[] = [];
  let issuer!: ReturnType<typeof liveInputs>;
  let serial = 0;
  const first = await mounted(b, input => {
    issuer = liveInputs(input);
    input.catalog = (_, chat) => chat ? session : "catalog";
    if (kind === "approval") input.live!.board = (catalog, budget) => {
      if (gatekeeper.missing || catalog.user !== OWNER || catalog.chat !== chat || !budget.access) return;
      return {
        rev: "head", waitingRev: "wait", current: () => gatekeeper.current(),
        async read(selected, run) {
          const target = presented;
          if (!target || run !== job || !same(scope, selected)) return;
          const view = observedJob;
          const row = first.app.db.query<{ asked: number }, [string, string]>(
            "SELECT asked FROM approval WHERE user=? AND id=? AND state='waiting'").get(OWNER, target.id);
          if (!view?.target || !row) return;
          const at = row.asked;
          const item = { job, at, summary: "sum", text: "roll", expires: gatekeeper.expired ? 0 : undefined,
            target: gatekeeper.changed ? { ...target, rev: "changed" } : target };
          return { scope, run, store, writer: "first", state: "active", members: [member], complete: true,
            job: { target: view.target, stamp: digest(view) },
            waiting: { rev: "wait", player: [], approvals: gatekeeper.competing ? [item, item] : [item],
              records: [{ id: "wait", rev: "one", run, what: "job", scope: member.scope, agent, since: at,
                reason: { on: "approval", id: target.id, call: target.callId } }] } };
        },
      };
    };
    input.live!.mandate = async (user, mandate, action, press) => {
      const intent = issuer.saved.get("mandated");
      if (user === OWNER && digest(mandate) === digest(ref("allow")) && action.kind === "cancelJob" && action.job === job
        && intent && digest(press) === digest(pressOf(intent)) && digest(action) === digest(intent.live!.action)
        && !issuer.policy.revoked) return { user, auth: first.auth, signal };
    };
    const resolve = input.hold;
    input.hold = async (locator, signal) => {
      const held = await resolve(locator, signal);
      if (!held || locator.kind !== "producer") return held;
      held.visible = (_, s, to, r) => s.user === OWNER && to === agent.id && digest(s.grant) === digest(r);
      held.liveActor = {
        member: () => gatekeeper.member,
        observe: () => () => {},
        retained(op) {
          const original = retained.get(op);
          if (original && gatekeeper.allowed()) return { original };
        },
        approval(t) {
          if (t.tool !== "roll" || t.argsDigest !== digest(args)) return false;
          first.continuation.add(session);
          presented = t;
          question.resolve(t);
          return true;
        },
      };
      held.approved = (_, call) => {
        calls.push(call);
        if (call.name === "todo" && call.from === "rph" && call.tier === "read" && !call.parent
          && digest(call.args) === digest({ items: [] }) && !call.gateArgs) {
          first.continuation.add(session);
          return { call, plan: { units: [], approvals: [] } };
        }
      };
      return held;
    };
  }, undefined, false, undefined, { answers, ids: () => ids.shift() ?? "aux-" + ++serial });
  const { authority, auth, harness, state, turns } = first;
  const scope = await authority.read(auth, { chat, id: chat, kind: "talks", operation: "talk-heads",
    depth: "summary" }, signal, async s => s);
  const { generation, path: { epoch, attempt } } = scope;
  const origin = { ...work, session, job, run: job, conversation: "10" };
  const basis = { scope: scope.path, sources: [], reads: [], contracts: [] };
  const p = { ...producer, run: job };
  const { checkpoint, store, submission } = p;
  const inputDigest = digest(start);
  state.admitted = { ...facts(), scope, root: session, store, run: job, agent, actor: agent.id, recipient: agent.id,
    basis, origin, checkpoint, producer: p,
    enrollment: { request: { scope, root: session, store, writer: "first", run: job, agent, inputDigest },
      origin, basis, checkpoint, submission, record: { role: "job", session, parts: [], withdrawn: [] } },
    use: { kind: "evidence", action: "record", target: { space: scope.path.space, kind: "job", id: job, rev: job, digest: inputDigest } } };
  const updates = first.app.live.follow(LIVE_JOBS, { take() {
    if (turns.approvals.ofJob(OWNER, job).some(r => r.state === "waiting")) waiting.resolve();
    return true;
  } });
  const events: JobView[] = [];
  turns.onJob(view => {
    if (view.id !== job) return;
    events.push(view);
    if (view.state === "asking") asking.resolve();
    if (view.ended !== undefined) ended.resolve(view);
  });
  first.placed.set(session, null);
  if (kind === "queued") await harness.jobs.setSwitches(OWNER, { held: true });
  const started = Promise.withResolvers<JobView>();
  const finish = Promise.withResolvers<void>();
  const producing = authority.produce(p, signal, async () => {
    const view = await (resume ? harness.jobs.resume(OWNER, job) : harness.jobs.start({ user: OWNER, chat }, start));
    if ("refused" in view) throw Error("job");
    started.resolve(view);
    await finish.promise;
  });
  function issue(op: string, view: JobView, variant: Decision, mandate?: Ref) {
    const { generation, rev, run: selected } = variant.target;
    const run = selected ?? undefined;
    const approval = variant.kind === "approval" ? variant.target : undefined;
    const id = approval?.id ?? job;
    const item: Original = {
      target: { kind: approval ? "approval" : "job", id, session, chat, generation, rev, run },
      control: { op, epoch, attempt, run, expectedRev: rev }, variant,
      live: { scope, store, writer: "first", jobStamp: digest(view), mandate,
        action: variant.kind === "approval" ? { kind: "approval", id, job, answer: variant.answer }
          : variant.kind === "answerJob" ? { kind: "answerJob", job, answer: variant.answer,
            question: variant.target.question, questionRev: variant.target.questionRev } : { kind: "cancelJob", job },
        head: { generation, epoch, rev, attempt, run, target: id, members: run ? [member] : [], approval,
          job: variant.kind === "approval" ? view.target : variant.target },
        custody: { actor: agent.id, origin, basis, checkpoint } },
    };
    retained.set(op, structuredClone(item));
    issuer.saved.set(op, item);
    return item;
  }
  async function close() {
    updates.stop();
    held.open();
    finish.resolve();
    await producing;
    await first.app.close();
  }
  try {
    const view = await Promise.race([started.promise, producing.then(() => { throw Error("ended"); })]);
    expect(view.target).toMatchObject({ job, generation, run: kind === "queued" ? null : job });
    function beforeEnd<T>(ready: Promise<T>) {
      return Promise.race([ready, ended.promise.then(view => { throw Error(view.state); })]);
    }
    if (kind === "cancel" || kind === "failed") await beforeEnd(first.model.received(1));
    if (kind === "answer") await beforeEnd(asking.promise);
    const approval = kind === "approval" ? await beforeEnd(question.promise) : undefined;
    if (approval) await beforeEnd(waiting.promise);
    const current = await harness.jobs.get(OWNER, job);
    if (!current) throw Error("missing");
    observedJob = current;
    return { b, first, issue, issuer, current, approval, gatekeeper, calls, events, ended: ended.promise, release: held.open, close };
  } catch (error) {
    await close();
    throw error;
  }
}

test("unpaired job record keeps each legacy aggregate trace mode separate", async () => {
  const composition = compose({ seat: false, resumeOnStart: false, fetch: async () => { throw Error("offline"); } });
  const app = await (await bed()).open({ areas: composition.areas, config: { lumiverse: { url: null, user: OWNER } } });
  const token = await app.auth.mintSession("web shell");
  const auth = app.auth.answer("page", token.token, "tcp")!;
  const turns = composition.turns()!;
  const id = "haul";
  const scope = { user: OWNER, session: "solo" };
  const job: JobView = { scope, id, started: 30, startedBy: "user", state: "done", ended: 32,
    agent: "keeper", brief: "A", usage: { input: 70, output: 12, calls: 1, cacheRead: 0, cacheWrite: 0 } };
  await turns.env.store.jobs.set(scope, job);
  const kept = spyOn(turns.trace, "kept");
  const records = spyOn(turns.trace, "records");
  try {
    expect(await readJob({ app, auth }, id)).toEqual({ job, observation: null, lastCallError: null });
    const { client } = await registeredJobsClient(app);
    try {
      expect(await readRecord(client, id, signal, scope)).toEqual({ job, observation: undefined, error: null });
    } finally { client.close(); }
    expect(await readQuestions({ app, auth }, id)).toEqual({ questions: [] });
    expect(await readJob({ app, auth }, id, { trace: "none" })).toMatchObject({ job, trace: [] });
    expect(kept).not.toHaveBeenCalled();
    expect(records).not.toHaveBeenCalled();
    await readJob({ app, auth }, id, { trace: "line" });
    expect(kept).toHaveBeenCalledTimes(1);
    expect(records).not.toHaveBeenCalled();
    await readJob({ app, auth }, id, { trace: "all" });
    expect(records).toHaveBeenCalledTimes(1);
  } finally { kept.mockRestore(); records.mockRestore(); await app.close(); }
});

test("installed job record gates the legacy aggregate without accessing unscoped watches", async () => {
  const x = await enrolledJob("cancel");
  const { first, current } = x;
  const { live, usage, jobs } = first.harness;
  const probes = [spyOn(live, "waiting"), spyOn(live, "running"), spyOn(usage, "run"),
    spyOn(first.turns.trace, "kept"), spyOn(first.turns.trace, "records"), spyOn(jobs, "get"), spyOn(jobs, "list")];
  try {
    const { id, scope, target } = current;
    const query = { session: scope.session, chat: "ship", generation: target!.generation, rev: target!.rev };
    expect(await readJob(first, id, query)).toMatchObject({ job: current, observation: { job: id, scope,
      press: { chat: "ship", generation: query.generation, rev: query.rev, run: id, attempt: "one", epoch: expect.any(String) } } });
    for (const [key, value] of Object.entries({ chat: "another", session: "thread", turn: "other", generation: "old", rev: "stale" }))
      await expect(readJob(first, id, { ...query, [key]: value })).rejects.toMatchObject({ status: 409 });
    await expect(readJob(first, "missing")).rejects.toMatchObject({ status: 404 });
    for (const trace of ["all", "line"])
      await expect(readJob(first, id, { trace })).rejects.toMatchObject({ status: 503 });
    expect(await readJob(first, current.id, { trace: "none" })).toMatchObject({
      job: { state: "running", target: current.target }, usage: null, trace: [], windows: [],
    });
    for (const probe of probes) expect(probe).not.toHaveBeenCalled();
    const cancelled = new AbortController();
    const interrupted = readJob(first, id, {}, cancelled.signal);
    cancelled.abort(new Error("cancelled"));
    await expect(interrupted).rejects.toThrow("cancelled");
    x.issuer.lifetime.abort();
    expect(await readJob(first, id)).toMatchObject({ job: current, observation: null });
    const revoked = readJob(first, id);
    first.state.barred = true;
    await expect(revoked).rejects.toMatchObject({ status: 403 });
    first.state.barred = false;
  } finally {
    for (const probe of probes) probe.mockRestore();
    await x.close();
  }
});

test("installed job record observes queued and held revisions without inventing a run", async () => {
  const x = await enrolledJob("queued");
  const { first, current } = x;
  try {
    const { id, scope, target } = current;
    const expected = (rev: string) => ({ job: id, scope,
      press: { chat: "ship", generation: account.generation, rev, epoch: expect.any(String), attempt: "one" } });
    expect(await readJob(first, id)).toEqual({ job: current, observation: expected(target!.rev), lastCallError: null });
    await expect(first.harness.jobs.hold(OWNER, id)).rejects.toThrow("forbidden");
    // The protected pause is a cause hold. Exercise an independently
    // stored held record without changing the live queue or its writer.
    const job = "parked";
    const held: JobView = { ...current, id: job, state: "held", target: { job, generation: account.generation, run: null, rev: "later" } };
    await first.env.store.jobs.set(scope, held);
    await expect(readJob(first, job, { rev: target!.rev })).rejects.toMatchObject({ status: 409 });
    expect(await readJob(first, job)).toEqual({ job: held, observation: { ...expected("later"), job }, lastCallError: null });
    expect(first.model.requests).toHaveLength(0);
  } finally { await x.close(); }
});

test("installed job record recovers a failed job without inferring its last error", async () => {
  const x = await enrolledJob("failed");
  const { first, current } = x;
  const legacy = spyOn(first.env.trace, "event");
  try {
    x.release();
    const done = await x.ended;
    expect(done.state).toBe("failed");
    expect(await first.harness.jobs.get(OWNER, current.id)).toMatchObject(done);
    expect(legacy.mock.calls.some(([r]) => r.run === current.id && r.event.kind === "call_ended" && r.event.error)).toBeFalse();
    const heads = await first.authority.read(first.auth, { chat: "ship", session: current.scope.session,
      kind: "run", operation: "run-heads", depth: "summary", run: current.id, id: current.id,
      generation: account.generation }, signal, scope => first.harness.watches.runHeads!(scope, current.id, { limit: 1, signal }));
    expect(heads.items).toMatchObject([{ state: "ended" }]);
    expect(await readJob(first, current.id)).toMatchObject({ job: done, observation: null, lastCallError: "invalid" });
  } finally { legacy.mockRestore(); await x.close(); }
  const second = await mounted(x.b, input => {
    const limits = input.limits();
    input.limits = () => ({ ...limits, rows: 10, bytes: 8192, scan: 50, preview: 10, documentBytes: 8192 });
  }, { generation: "later" });
  const done = await x.ended;
  const query = { generation: account.generation, session: current.scope.session, chat: "ship", rev: done.target!.rev };
  const original = second.harness.watches;
  const watches = { ...original };
  second.harness.watches = watches;
  const trace = original.tracePage!;
  const heads = original.runHeads!;
  const marks: number[] = [];
  let bytes = 0;
  let rows = 0;
  watches.tracePage = async (target, request) => {
    const page = await trace(target, request);
    marks.push(request.at!);
    bytes += request.bytes!;
    rows += request.scan!;
    expect(target).toMatchObject({ generation: account.generation, run: done.id, scope: { generation: "later" } });
    expect(request).toMatchObject({ limit: 1, scan: 1, fields: "summary", seqs: [request.at],
      after: request.at! - 1, agent: "assistant-1" });
    return page;
  };
  watches.runHeads = async (scope, run, request) => {
    bytes += request.bytes!;
    rows += request.scan!;
    return heads(scope, run, request);
  };
  const unknown = { job: done, observation: null, lastCallError: null };
  const read = () => readJob(second, current.id, query);
  try {
    expect(await read()).toEqual({ ...unknown, lastCallError: "invalid" });
    expect(marks).toHaveLength(2);
    expect(marks[1]).toBeGreaterThan(marks[0]!);
    expect(bytes).toBeLessThanOrEqual(8192);
    expect(rows + 4).toBe(10);
    await expect(readJob(second, current.id, { ...query, generation: "later" })).rejects.toMatchObject({ status: 409 });
    watches.runHeads = heads;

    const store = second.env.store;
    const key = "jobs/spent/haul";
    const spent = await store.get(done.scope, key);
    if (!spent || typeof spent !== "object" || Array.isArray(spent)) throw Error("missing spend");
    const proof = spent.failedCall;
    if (!proof || typeof proof !== "object" || Array.isArray(proof)) throw Error("missing proof");
    expect(digest(proof)).toBe(done.target!.rev);
    expect(proof).toMatchObject({ ended: { seq: marks[0] }, failed: { seq: marks[1] } });
    const jobBytes = Buffer.byteLength(JSON.stringify(await store.jobs.get(done.scope, done.id)));
    const wire = Buffer.byteLength(JSON.stringify([done.id, query]))
      + Buffer.byteLength(JSON.stringify({ ...unknown, lastCallError: "invalid" }));
    expect(bytes + wire + 2 * jobBytes + Buffer.byteLength(JSON.stringify(spent))).toBeLessThanOrEqual(8192);
    await store.delete(done.scope, key);
    expect(await read()).toEqual(unknown);
    await store.set(done.scope, key, { ...spent, failedCall: { ...proof, execution: digest("other") } });
    expect(await read()).toEqual(unknown);
    await store.set(done.scope, key, { ...spent, failedCall: { ...proof, error: "scripted refusal" } });
    expect(await read()).toEqual(unknown);
    await store.set(done.scope, key, { ...spent, extra: "🌊".repeat(2048) });
    expect(await read()).toEqual(unknown);
    expect(marks).toHaveLength(2);
    await store.set(done.scope, key, spent);

    watches.runHeads = async (scope, run, request) => {
      const page = await heads(scope, run, request);
      page.items[0]!.rev = digest("superseded");
      return page;
    };
    expect(await read()).toEqual(unknown);
    expect(marks).toHaveLength(2);
    watches.runHeads = heads;
    watches.tracePage = async (target, request) => {
      const page = await trace(target, request);
      page.items[0]!.attempt = 2;
      return page;
    };
    expect(await read()).toEqual(unknown);
    watches.tracePage = async (target, request) => {
      const page = await trace(target, request);
      if (request.at === marks[1]) page.items[0]!.detail!.digest = digest("other");
      return page;
    };
    expect(await read()).toEqual(unknown);
    watches.tracePage = async (target, request) => {
      const page = await trace(target, request);
      if (request.at === marks[1]) page.asOf = "superseded";
      return page;
    };
    expect(await read()).toEqual(unknown);
    watches.tracePage = async (target, request) => ({ ...await trace(target, request), unavailable: "forbidden" });
    expect(await read()).toEqual(unknown);
    watches.tracePage = async (target, request) => {
      const page = await trace(target, request);
      if (request.at === marks[1]) await store.delete(done.scope, key);
      return page;
    };
    expect(await read()).toEqual(unknown);
    await store.set(done.scope, key, spent);

    // Follow the retained execution through a new reader after SQLite
    // reopen. Losing its proof removes the error without losing spend.
    watches.tracePage = trace;
    const { client, records } = await registeredJobsClient(second.app);
    const loaded = Promise.withResolvers<JobWatched>();
    const seen: JobWatched[] = [];
    const follow = watchJob(client, { id: done.id, chat: "ship" }, view => {
      seen.push(view);
      if (view.problem) loaded.reject(Error(view.problem));
      if (view.job && view.current()) loaded.resolve(view);
    });
    try {
      const selected = await loaded.promise;
      expect(selected).toMatchObject({ job: done, spent: done.usage, error: "invalid", observation: undefined });
      expect(jobStands(selected)).toContain("invalid");
      await store.delete(done.scope, key);
      await follow.refresh();
      expect(records.at(-1)).toEqual({ session: current.scope.session, generation: account.generation, chat: "ship" });
      expect(seen.at(-1)).toMatchObject({ job: done, spent: done.usage, error: null });
      expect(jobStands(seen.at(-1) ?? null)).not.toContain("invalid");
      await store.set(done.scope, key, spent);
      await follow.refresh();
      expect(seen.at(-1)?.error).toBe("invalid");
      second.state.barred = true;
      await follow.refresh();
      expect(seen.at(-1)).toMatchObject({ job: null, spent: null, error: null });
      expect(selected.lifetime.aborted).toBeTrue();
    } finally {
      second.state.barred = false;
      follow();
      client.close();
    }

    const stop = new AbortController();
    watches.tracePage = async (target, request) => {
      const page = await trace(target, request);
      stop.abort();
      return page;
    };
    await expect(readJob(second, current.id, query, stop.signal)).rejects.toMatchObject({ name: "AbortError" });
    watches.tracePage = async (target, request) => {
      const page = await trace(target, request);
      await second.app.auth.endSession(second.auth.credential!.hash);
      return page;
    };
    await expect(read()).rejects.toMatchObject({ status: 409 });
    await expect(read()).rejects.toMatchObject({ status: 403 });
    expect(second.model.requests).toHaveLength(0);
  } finally {
    second.harness.watches = original;
    await second.app.close();
  }
});

test("installed job record rejects old evidence after the same job resumes on a replacement seat", async () => {
  const x = await enrolledJob("failed");
  const key = "jobs/spent/haul";
  const user = { user: OWNER };
  x.release();
  const old = await x.ended;
  const spent = await x.first.env.store.get(user, key).finally(x.close);
  if (!spent) throw Error("missing spend");

  const replacement = await bed();
  const opened = await mounted(replacement);
  try {
    await opened.env.store.jobs.set(old.scope, old);
    await opened.env.store.set(user, key, spent);
    expect(await readJob(opened, old.id)).toEqual({ job: old, observation: null, lastCallError: null });
  } finally { await opened.app.close(); }
  const next = await enrolledJob("failed", replacement);
  const { first } = next;
  try {
    next.release();
    const latest = await next.ended;
    expect(latest).toMatchObject({ id: old.id, scope: old.scope, state: "failed" });
    expect(latest.target?.generation).toBe(old.target?.generation);
    expect(latest.target?.rev).not.toBe(old.target?.rev);
    expect(await readJob(first, latest.id)).toEqual({ job: latest, observation: null, lastCallError: "key" });
    await expect(readJob(first, old.id, { rev: old.target!.rev })).rejects.toMatchObject({ status: 409 });
    await first.env.store.set(user, key, spent);
    expect(await readJob(first, latest.id)).toEqual({ job: latest, observation: null, lastCallError: null });
    await first.env.store.jobs.set(old.scope, old);
    expect(await readJob(first, old.id)).toEqual({ job: old, observation: null, lastCallError: null });
  } finally { await next.close(); }
});

test("installed job record bounds a chatless point read and refuses swapped or conflicting evidence", async () => {
  const first = await mounted(await bed(), input => { liveInputs(input); });
  const { app, env } = first;
  const scope = { user: OWNER, session: "solo" };
  const job = "haul";
  const target = { job, generation: account.generation, run: job, rev: "current" };
  const view: JobView = { scope, id: job, started: 30, startedBy: "user", state: "failed", ended: 32,
    agent: "keeper", brief: "A", usage: { input: 70, output: 12, calls: 1, cacheRead: 0, cacheWrite: 0 },
    report: "a different call", target };
  const stored = { ...view, transcript: "private", memberIds: ["crew"], carried: true };
  const write = (value: JobView) => env.store.jobs.set(scope, value);
  const query = { session: scope.session, rev: target.rev, generation: target.generation };
  await write(stored);
  await busyQuestions(first, "", job);
  await first.turns.approvals.asked(scope, { id: "held", callId: "one", at: 31, lane: "assistant",
    agent: { id: "keeper", definition: "keeper", job }, tool: "owner_job_cancel", args: { job: "another" } });
  const visible = await readQuestions(first, job);
  expect(visible.questions.map(q => q.id)).toEqual(["held"]);
  expect(visible.approval).toBeUndefined();
  await first.turns.approvals.settled(scope, "held", { takenDown: "ended" });
  expect((await readQuestions(first, job)).questions).toMatchObject([{ id: "held", state: "taken_down" }]);
  const reads = spyOn(app.db, "query");
  try {
    const answer = await readJob(first, job, query);
    expect(answer).toEqual({ job: view, observation: null, lastCallError: null });
    const sql = reads.mock.calls.find(([sql]) => sql.includes("CASE WHEN octet_length(value)<=?1 THEN value"))?.[0];
    if (!sql) throw Error("missing bounded query");
    const plan = app.db.query<{ detail: string }, [number, string, string]>("EXPLAIN QUERY PLAN " + sql)
      .all(app.config.live.boardReadBytes, OWNER, job);
    expect(plan.map(r => r.detail)).toEqual([expect.stringContaining("SEARCH job USING INDEX")]);
  } finally { reads.mockRestore(); }
  await expect(readJob(first, job, { ...query, chat: "ship" })).rejects.toMatchObject({ status: 409 });
  await expect(readJob({ app, auth: { ...first.auth, credential: null } }, job)).rejects.toMatchObject({ status: 403 });
  const pending = readJob(first, job, query);
  const replacement = { ...view, target: { ...target, generation: "other" }, usage: { ...view.usage, input: 6 } };
  await write(replacement);
  await expect(pending).rejects.toMatchObject({ status: 409 });
  await expect(readJob(first, job, query)).rejects.toMatchObject({ status: 409 });
  expect(await readJob(first, job, { ...query, generation: "other" })).toEqual({
    job: replacement, observation: null, lastCallError: null,
  });
  await write({ ...view, state: "asking", ended: undefined, asks: { at: 7, tokens: 8,
    target: { ...target, rev: "wrong", question: "first", questionRev: "second" } } });
  await expect(readJob(first, job)).rejects.toMatchObject({ status: 409 });
  const turn = await app.writes.run(() => first.store.user(OWNER).beginTurn({ chat: "ship", kind: "normal" }).id);
  const chat = { session: "journey", chat: "ship", turn };
  const historical = { ...view, scope: { user: OWNER, ...chat } };
  await env.store.jobs.set(historical.scope, historical);
  expect(await readJob(first, job, chat)).toEqual({ job: historical, observation: null, lastCallError: null });
  await expect(readJob(first, job, query)).rejects.toMatchObject({ status: 409 });
  await write({ ...view, report: "🌊".repeat(app.config.live.boardReadBytes / 4) });
  await expect(readJob(first, job)).rejects.toMatchObject({ status: 413 });
});

async function readDecision(owner: Mounted, item: Original) {
  const route = owner.app.routes.fix().get("/api/v1/live/receipts/:op")?.get("GET")?.route;
  if (!route || !("handle" in route)) throw Error("missing");
  return route.handle({ auth: owner.auth, user: OWNER, signal, params: { op: item.control.op }, query: {}, body: undefined });
}

async function reopened(b: Bed, item: Original) {
  let issuer!: ReturnType<typeof liveInputs>;
  const owner = await mounted(b, input => { issuer = liveInputs(input); });
  const changed = structuredClone(item);
  changed.live!.custody = { ...changed.live!.custody!, checkpoint: "replacement" };
  issuer.saved.set(item.control.op, changed);
  await expect(readDecision(owner, changed)).rejects.toThrow();
  issuer.saved.set(item.control.op, item);
  return owner;
}

async function registeredJobsClient(app: App, cancel?: (op: string, query: Record<string, unknown>) => void,
  helper?: { select(job: string, id: string, body: unknown): void; shown(): void; lose: boolean }) {
  const routes = app.routes.fix();
  const token = await app.auth.mintSession("web shell");
  const records: Record<string, unknown>[] = [];
  const reads: string[] = [];
  const road: Road = {
    kind: "direct", async follow() {}, async unfollow() {}, close() {},
    onLive: () => () => {},
    async request(method, path, body, credential) {
      const auth = app.auth.answer("page", credential, "tcp");
      if (!auth) return { status: 401, text: "" };
      const url = new URL(path, "https://fixture.invalid");
      const [, , , resource, id, field, question, decision] = url.pathname.split("/");
      const receipt = resource === "live" && id === "receipts";
      const answer = field === "questions" && question && decision === "answer";
      // Leave unrelated settings, start and work panes offline.
      if (!receipt && (resource !== "jobs" || id === "switches")) return { status: 503, text: "" };
      const pattern = receipt ? "/api/v1/live/receipts/:op" : answer ? "/api/v1/jobs/:job/questions/:question/answer"
        : "/api/v1/jobs" + (field ? "/:job/" + field : "");
      if (method !== "GET" && method !== "POST") throw Error("method");
      const route = routes.get(pattern)?.get(method)?.route;
      if (!route || "raw" in route || route.access !== "page") throw Error("route");
      const value: unknown = body === undefined ? undefined : JSON.parse(body);
      if (route.body ? bodyProblem(route.body, value) : value !== undefined) throw Error("body");
      const query = readQuery(!field ? { ...route.query, limit: shape.whole({ least: 1 }) } : route.query ?? {}, url.searchParams, pattern);
      if (!query.ok) throw Error(query.why);
      const params: Record<string, string> = receipt ? { op: field } : id ? { job: id } : {};
      if (method === "POST" && answer && helper) {
        params.question = decodeURIComponent(question);
        helper.select(id, params.question, value);
      } else if (method === "POST") {
        if (!cancel || field !== "cancel" || typeof query.value.op !== "string") throw Error("unexpected");
        cancel(query.value.op, query.value);
      } else if (field === "record") records.push(query.value);
      if (receipt) reads.push(field);
      try {
        const reply = await route.handle({ auth, user: auth.user, signal, params, query: query.value, body: value });
        if (method === "GET" && field === "questions") helper?.shown();
        if (method === "POST") {
          expect(reply).toMatchObject({ ...(answer ? { answered: true } : { done: true }), receipt: { state: "effective" } });
          if (!answer || helper?.lose) throw Error("lost");
        }
        return { status: 200, text: JSON.stringify(reply) };
      } catch (e) {
        if (!(e instanceof RouteError)) throw e;
        return { status: e.status, text: JSON.stringify({ error: e.message }) };
      }
    },
  };
  const client = createClient({
    timers: browserDeps().timers, missing: createStore(null), canSwitch: false, settings: createUiSettings(null), close() {},
    async connect() {
      return { state: { phase: "direct", address: "fixture" }, credential: { token: () => token.token,
        async renew() { return false; } }, road };
    },
  });
  return { client, records, reads };
}

test("a chatless Jobs start places its own generated seat outside the account catalog", async () => {
  const reservations = new Map<string, string>();
  const first = await mounted(await bed(), input => {
    input.live = { activation: () => ({ lifetime: "tide", signal }) };
    delete input.original;
  }, {}, false, undefined, { reservations, answers: [{ pieces: [{ text: "B" }] }] });
  try {
    const start = first.app.routes.fix().get("/api/v1/jobs")?.get("POST")?.route;
    if (!start || !("handle" in start)) throw Error("start");
    const ended = Promise.withResolvers<JobView>();
    first.turns.onJob(job => { if (job.ended !== undefined) ended.resolve(job); });
    const request = { auth: first.auth, user: OWNER, signal, params: {}, query: {}, body: { definition: "co-gm", brief: "A" } };
    await expect(start.handle({ ...request, auth: { ...first.auth, credential: null } })).rejects.toThrow();
    expect(reservations.size).toBe(0);
    const started = await start.handle(request);
    const job = await ended.promise;
    expect(started).toMatchObject({ job: { id: job.id, scope: job.scope } });
    expect(job.scope.chat).toBeUndefined();
    expect(job.scope.session).not.toBe("catalog");
    expect(job.state).toBe("done");
    expect(first.model.requests).toHaveLength(1);
    expect(await readJob(first, job.id)).toMatchObject({ job: { scope: job.scope, state: "done" } });
  } finally {
    await first.app.close();
    expect(reservations.size).toBe(0);
  }
});

for (const go of [true, false]) test("the Jobs entry answers the enrolled helper and retains go=" + go + " across visits", async () => {
  const b = await bed();
  await mkdir(b.paths.files, { recursive: true });
  await writeFile(b.paths.globalConfig, "permissions:\n  engine: confirm\n");
  const reservations = new Map<string, string>();
  const compete = go ? { reserved: gate(), release: gate() } : undefined;
  const calls: ProducerCall[] = [];
  const first = await mounted(b, input => {
    const lifetime = new AbortController();
    input.live = { activation: () => ({ lifetime: "tide", signal: lifetime.signal }) };
    delete input.original;
  }, {}, false, undefined, { reservations, calls, compete, answers: [
    ...go ? [{ pieces: [], end: { error: "400: scripted refusal" } }] : [],
    { pieces: [{ call: "roll", args: { sum: "2+2" }, id: "write" }] }, { pieces: [{ text: "B" }] },
  ] });
  const start = first.app.routes.fix().get("/api/v1/chats/:chat/jobs")?.get("POST")?.route;
  if (!start || !("handle" in start)) throw Error("start");
  const queued = Promise.withResolvers<JobView>();
  let ended = Promise.withResolvers<JobView>();
  first.turns.onJob(view => {
    queued.resolve(view);
    if (view.ended !== undefined) ended.resolve(view);
  });
  const waitingFor = Promise.withResolvers<void>();
  const updates = first.app.live.follow(LIVE_JOBS, { take() {
    if (first.app.db.query("SELECT 1 FROM approval WHERE user=? AND state='waiting'").get(OWNER)) waitingFor.resolve();
    return true;
  } });
  const launch = async (signal: AbortSignal) => start.handle({ auth: first.auth, user: OWNER, signal,
    params: { chat: "ship" }, query: {}, body: { definition: "co-gm", brief: "A" } });
  const cancel = new AbortController();
  const other = compete && launch(cancel.signal);
  if (compete) await compete.reserved.opened;
  const started = await launch(signal);
  const current = await queued.promise;
  expect(started).toMatchObject({ job: { id: current.id } });
  if (compete) {
    expect([...reservations].some(([id, session]) => id !== current.id && session !== current.scope.session)).toBeTrue();
    cancel.abort();
    compete.release.open();
    await expect(other).rejects.toThrow();
    const failed = await ended.promise;
    expect(failed.state).toBe("failed");
    expect(first.model.requests).toHaveLength(1);
    expect((await first.harness.jobs.get(OWNER, current.id))?.target).toEqual(failed.target);
    const resume = first.app.routes.fix().get("/api/v1/jobs/:job/resume")?.get("POST")?.route;
    if (!resume || !("handle" in resume)) throw Error("resume");
    ended = Promise.withResolvers<JobView>();
    expect(await resume.handle({ auth: first.auth, user: OWNER, signal, params: { job: current.id }, query: {}, body: {} }))
      .toMatchObject({ job: { id: current.id, scope: current.scope } });
  }
  expect(reservations.get(current.id)).toBe(current.scope.session);
  await Promise.race([waitingFor.promise, ended.promise.then(() => { throw Error("no wait"); })]);
  updates.stop();
  const [target] = first.turns.approvals.ofJob(OWNER, current.id);
  expect(target.state).toBe("waiting");
  await busyQuestions(first, "ship", current.id);
  if (go) await first.app.writes.run(db => db.run(`INSERT INTO approval(user,id,chat,turn,job,agent,call,tool,lane,args,asked,state)
    VALUES(?,'expired','ship',NULL,?,'{}','old','roll','engine',json_quote(printf('%.*c',?,'a')),1,'taken_down')`,
    [OWNER, current.id, first.authority.jobReadLimits().bytes]));
  const writes: string[] = [];
  const answer: Extract<Decision, { kind: "approval" }>["answer"] = go ? { go: true } : { go: false, reason: "low tide" };
  const lost = Promise.withResolvers<void>();
  let questions = Promise.withResolvers<void>();
  let count = 0;
  const { client, reads } = await registeredJobsClient(first.app, undefined, {
    lose: !go,
    shown() {
      count++;
      // Let the client parse the registered reply and the page render it.
      const { resolve } = questions;
      setImmediate(() => resolve());
    },
    select(job, id, body) {
      if (!isRecord(body) || !isRecord(body.press) || typeof body.press.op !== "string") throw Error("press");
      expect([job, id]).toEqual([current.id, target.id]);
      writes.push(body.press.op);
      expect(body).toMatchObject({ ...answer, press: { run: current.id, generation: account.generation } });
    },
  });
  const off = client.state.subscribe(state => {
    if (state.phase === "failed") lost.resolve();
  });
  const dom = openPage();
  const root = document.createElement("div");
  document.body.appendChild(root);
  const route = { page: "jobs", at: [current.id] };
  const app: UiApp = { client, timers: browserDeps().timers, shell: go ? "web" : "drawer", route: createStore(route),
    go() {}, keptHost() { throw Error(); }, kept() { throw Error(); } };
  const visit = () => act(() => {
    if (jobsPage.needsChat) throw Error("chat required");
    render(h(AppContext.Provider, { value: app }, jobsPage.render(route)), root);
  });
  const row = () => dom.document.querySelector("[data-question]");
  try {
    await visit();
    await questions.promise;
    const waiting = row();
    if (!waiting) throw Error("waiting");
    expect(waiting.getAttribute("data-question")).toBe(target.id);
    expect(waiting.textContent).toContain(target.tool);
    expect(waiting.textContent).toContain("2+2");
    expect(!!root.querySelector("[data-history-omitted]")).toBe(go);
    expect(count).toBe(1);
    expect(calls).toHaveLength(0);
    if (!go) {
      const input = waiting.querySelector("input");
      if (!input) throw Error("reason");
      await act(() => { input.value = " low tide "; input.dispatchEvent(new PageEvent("input")); });
    }
    const button = waiting.querySelectorAll("button").find(b => b.textContent === (go ? "Go ahead" : "Don't"));
    if (!button) throw Error("decision");
    questions = Promise.withResolvers<void>();
    await act(() => button.click());
    if (!go) {
      await lost.promise;
      await ended.promise;
      await act(() => client.reconnect());
    }
    await questions.promise;
    expect((await ended.promise).state).toBe("done");
    expect(row()?.getAttribute("data-question-state")).toBe("answered");
    expect(row()?.querySelector("button")).toBeNull();
    if (!go) {
      expect(root.querySelector("[data-receipt]")).toBeTruthy();
      expect(row()?.textContent).toContain("low tide");
    }
    expect(count).toBe(2);
    await act(() => render(null, root));
    questions = Promise.withResolvers<void>();
    await visit();
    await questions.promise;
    expect(row()?.getAttribute("data-question-state")).toBe("answered");
    expect(row()?.querySelector("button")).toBeNull();
    if (!go) expect(row()?.textContent).toContain("low tide");
    expect(!!root.querySelector("[data-history-omitted]")).toBe(go);
    expect(first.turns.approvals.ofJob(OWNER, current.id).filter(q => q.id === target.id))
      .toMatchObject([{ id: target.id, state: "answered", answer }]);
    expect(writes).toHaveLength(1);
    expect(reads).toEqual(go ? [] : writes);
    expect(calls).toHaveLength(go ? 1 : 0);
  } finally {
    await act(() => render(null, root));
    dom.close();
    off();
    client.close();
    await first.app.close();
    expect(reservations.size).toBe(0);
  }
});

test("the registered Jobs reader recovers a lost enrolled cancellation by its original receipt", async () => {
  const x = await enrolledJob("queued");
  const { first, current } = x;
  const { app } = first;
  const writes: string[] = [];
  const { client, reads } = await registeredJobsClient(app, (op, query) => {
    if (!current.target) throw Error("missing target");
    writes.push(op);
    // Bind the operation at the enrolled writer using its own target.
    const original = x.issue(op, current, { kind: "cancelJob", target: current.target });
    expect(query).toEqual(pressOf(original));
  });
  const loaded = Promise.withResolvers<JobsShown>();
  const lost = Promise.withResolvers<JobsShown>();
  const recovered = Promise.withResolvers<JobsShown>();
  const reader = readJobs(client, "ship", shown => {
    if (shown.problem) loaded.reject(Error(shown.problem));
    if (!shown.jobs && !shown.loading) lost.reject(Error("lost selection"));
    if (shown.jobs) loaded.resolve(shown);
    if (shown.cancelled?.refused) {
      if (reads.length) recovered.reject(Error(shown.cancelled.refused));
      else lost.resolve(shown);
    }
    if (shown.cancelled?.refused === null && shown.jobs?.[0]?.state === "cancelled") recovered.resolve(shown);
  });
  try {
    expect((await loaded.promise).jobs?.[0]?.state).toBe("queued");
    await expect(readRecord(client, current.id, signal, current.scope, "previous")).rejects.toMatchObject({ status: 409 });
    reader.cancel(current.id);
    expect((await lost.promise).cancelled?.refused).toContain("lost");
    expect((await first.harness.jobs.get(OWNER, current.id))?.state).toBe("cancelled");
    client.reconnect();
    expect((await recovered.promise).cancelled).toEqual({ job: current.id, refused: null });
    expect(writes).toHaveLength(1);
    expect(reads).toEqual(writes);
    expect(x.events.filter(v => v.state === "cancelled")).toHaveLength(1);
    expect(first.model.requests).toHaveLength(0);
    first.state.barred = true;
    await expect(readRecord(client, current.id, signal)).rejects.toMatchObject({ status: 403 });
  } finally {
    first.state.barred = false;
    reader.stop();
    client.close();
    await x.close();
  }
});

test("a queued cancellation lost after the job write confirms its one transition on reopen", async () => {
  const x = await enrolledJob("queued");
  const { current, first, issuer } = x;
  const item = x.issue("cancel", current, { kind: "cancelJob", target: current.target! });
  try {
    // Lose the authenticated press on the first recheck after SQLite commits.
    const state = first.app.db.query<{ state: string }, [string, string]>("SELECT state FROM job WHERE user=? AND id=?");
    issuer.policy.current = () => state.get(OWNER, current.id)?.state !== "cancelled";
    await expect(decide(first, item)).rejects.toThrow();
    expect(await x.ended).toMatchObject({ state: "cancelled", stoppedBy: { by: "user" } });
    expect(first.model.requests).toHaveLength(0);
    await expect(readDecision(first, item)).rejects.toThrow();
  } finally { await x.close(); }
  const second = await reopened(x.b, item);
  const after = await second.harness.jobs.get(OWNER, current.id);
  expect(after?.target?.rev).not.toBe(current.target!.rev);
  const event = after!.target!.rev;
  expect(await readDecision(second, item)).toMatchObject({ receipt: { event, state: "pending" } });
  const confirmed = await decide(second, item);
  expect(confirmed).toMatchObject({ done: true, receipt: { event, state: "effective" } });
  expect(await decide(second, item)).toEqual(confirmed);
  expect(await readDecision(second, item)).toMatchObject({ receipt: { event, state: "effective" } });
  expect(await second.harness.jobs.get(OWNER, current.id)).toEqual(after);
  expect(x.events.filter(v => v.state === "cancelled")).toHaveLength(1);
  expect(second.model.requests).toHaveLength(0);
});

test("an active cancellation needs its enrolled actor in addition to an exact Assistant mandate", async () => {
  const x = await enrolledJob("cancel");
  const { first, issue, gatekeeper, current } = x;
  try {
    const variant: Decision = { kind: "cancelJob", target: current.target! };
    const item = issue("mandated", current, variant, ref("allow"));
    const assistant = (mandate: Ref) => steerOps(first.turns).assistant(OWNER, mandate, item.live!.action, pressOf(item));
    await expect(decide(first, item)).rejects.toThrow("forbidden");
    await expect(assistant({ ...ref("allow"), rev: "old" })).rejects.toThrow("forbidden");
    gatekeeper.allowed = () => false;
    expect(await decide(first, issue("no-runner", current, variant))).toMatchObject({ receipt: { state: "refused" } });
    gatekeeper.allowed = () => true;
    const other = issue("other", current, variant);
    other.live!.custody!.origin = { ...other.live!.custody!.origin, conversation: "11" };
    expect(await decide(first, other)).toMatchObject({ receipt: { state: "refused" } });
    expect((await first.harness.jobs.get(OWNER, current.id))?.state).toBe("running");
    const sent = await assistant(ref("allow"));
    expect(sent).toMatchObject({ done: true, receipt: { requested: "cancelJob", state: "effective" } });
    expect((await x.ended).state).toBe("cancelled");
    expect(await assistant(ref("allow"))).toEqual(sent);
    expect(x.events.filter(v => v.state === "cancelled")).toHaveLength(1);
    expect(first.model.requests).toHaveLength(1);
  } finally { await x.close(); }
});

test("a waiting job resumes once on the original question and revision", async () => {
  const x = await enrolledJob("answer");
  const { first, issue, current, issuer } = x;
  const target = current.asks!.target!;
  const variant: Decision = { kind: "answerJob", target, answer: { go: "on", askAt: 3000 } };
  const item = issue("resume", current, variant);
  try {
    const stale = issue("prior", current, { ...variant, target: { ...target, questionRev: "old" } });
    await expect(decide(first, stale)).rejects.toThrow("stale");
    issuer.policy.head = original => ({ ...original.live!.head, members: [{ ...x.gatekeeper.member, id: "new" }] });
    expect(await decide(first, issue("replaced", current, variant))).toMatchObject({ receipt: { state: "refused" } });
    issuer.policy.head = original => original.live?.head;
    expect((await first.harness.jobs.get(OWNER, current.id))?.asks?.target).toEqual(target);
    expect(await readJob(first, current.id)).toMatchObject({
      job: { target: current.target, asks: { target }, usage: { input: 1000, output: 100 } },
      observation: { press: { rev: target.rev, run: target.run, generation: target.generation } },
    });
    expect(first.model.requests).toHaveLength(1);
    const result = await decide(first, item);
    expect(result).toMatchObject({ done: true, receipt: { state: "effective", requested: "answerJob", observed: target.rev } });
    expect((await x.ended).state).toBe("done");
    expect(await decide(first, item)).toMatchObject({ done: true, receipt: { state: "effective" } });
    expect(x.events.filter(v => v.state === "running" && v.limits?.askAt === 3000)).toHaveLength(1);
    expect(first.model.requests).toHaveLength(2);
  } finally { await x.close(); }
  const second = await reopened(x.b, item);
  expect(await readDecision(second, item)).toMatchObject({ receipt: { state: "effective", observed: target.rev } });
  expect(await decide(second, item)).toMatchObject({ done: true, receipt: { state: "effective" } });
  expect(second.model.requests).toHaveLength(0);
});

for (const go of [false, true]) test("a parked write receives go=" + go + " once through the enrolled approval writer", async () => {
  const x = await enrolledJob("approval");
  const { first, issue, current, gatekeeper } = x;
  const target = x.approval!;
  const answer = go ? { go } : { go, reason: "Leave the other jobs be." };
  const variant: Decision = { kind: "approval", target, answer };
  let item: Original;
  try {
    const waiting = () => first.turns.approvals.ofJob(OWNER, current.id).filter(row => row.id === target.id);
    expect(waiting()).toMatchObject([{ id: target.id, state: "waiting", tool: "roll" }]);
    // A job observation cannot stand in for the independently enrolled
    // approval, even while that exact question is waiting.
    expect(target.rev).not.toBe(current.target!.rev);
    await busyQuestions(first, "ship", current.id);
    if (go) {
      await first.app.writes.run(db => db.run(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<=?)
        INSERT INTO approval(user,id,chat,turn,job,agent,call,tool,lane,args,asked,state)
        SELECT ?, 'past-'||i, 'ship', NULL, ?, '{}','old','roll','engine','{}',i,'waiting' FROM n`,
        [first.authority.jobReadLimits().rows, OWNER, current.id]));
      await expect(readQuestions(first, current.id)).rejects.toMatchObject({ status: 413 });
      await first.app.writes.run(db => db.run(
        "UPDATE approval SET state='taken_down' WHERE user=? AND job=? AND id LIKE 'past-%'", [OWNER, current.id]));
    }
    const questions = await readQuestions(first, current.id);
    expect(questions.questions.map(q => q.id)).toEqual([target.id]);
    expect(questions.historyOmitted).toBe(go ? true : undefined);
    expect(x.issuer.saved.size).toBe(0);
    expect(questions).toMatchObject({ approval: { id: target.id, call: target.callId,
      press: { generation: target.generation, rev: target.rev, attempt: "one", run: current.id } } });
    item = issue("answer", current, variant);
    const { op, ...observed } = pressOf(item);
    expect({ id: target.id, call: target.callId, press: observed }).toEqual(questions.approval!);
    expect(JSON.stringify(questions)).not.toContain(target.argsDigest);
    const page = await readJob(first, current.id);
    expect(page).toMatchObject({ job: { target: current.target }, observation: { press: { rev: current.target!.rev } } });
    expect(JSON.stringify(page)).not.toContain(target.argsDigest);
    expect(await first.harness.approvals.answer(OWNER, target.id, { go })).toMatchObject({ answered: false });
    const stale = issue("changed", current, { ...variant, target: { ...target, argsDigest: digest({ sum: "1" }) } });
    await expect(decide(first, stale)).rejects.toThrow("stale");
    let checks = 0;
    gatekeeper.allowed = () => ++checks < 3;
    const revoked = issue("lost", current, variant);
    expect(await decide(first, revoked)).toMatchObject({ answered: false, receipt: { state: "refused" } });
    expect(checks).toBe(3);
    await expect(readDecision(first, revoked)).rejects.toThrow("missing");
    gatekeeper.allowed = () => true;
    expect(waiting()[0].state).toBe("waiting");
    expect(x.calls).toHaveLength(0);
    const sent = await decide(first, item, { ...questions.approval!.press, op });
    expect(sent).toMatchObject({ answered: true, state: "answered", receipt: { state: "effective", target: target.id } });
    expect(await readDecision(first, item)).toMatchObject({ receipt: { op, observed: target.rev, state: "effective" } });
    expect(await decide(first, item)).toEqual(sent);
    expect((await x.ended).state).toBe("done");
    expect(waiting()).toMatchObject([{ state: "answered", answer }]);
    // A decision reaches the guarded operation. The independent issuer
    // supplies no grant for an Engine write.
    expect(x.calls).toHaveLength(go ? 1 : 0);
    if (go) {
      expect(x.calls[0]).toMatchObject({ name: "roll", tier: "write", from: "host", requiredRight: "records.world",
        permission: { lane: target.lane, setting: "confirm", answer: { go } } });
      expect(digest(x.calls[0].args)).toBe(target.argsDigest);
    }
  } finally { await x.close(); }
  const second = await reopened(x.b, item);
  expect(await readDecision(second, item)).toMatchObject({ receipt: { target: target.id, state: "effective" } });
  expect(await decide(second, item)).toMatchObject({ answered: true, receipt: { state: "effective" } });
  const history = second.turns.approvals.ofJob(OWNER, current.id).filter(row => row.chat === "ship" && row.turn === null);
  expect(history.filter(row => row.id === target.id)).toMatchObject([{ state: "answered", answer }]);
  expect(history).toHaveLength(go ? second.authority.jobReadLimits().rows + 2 : 1);
  expect(second.model.requests).toHaveLength(0);
});

test("a helper approval needs one current waiting cut through dispatch", async () => {
  const x = await enrolledJob("approval");
  const { first, current, gatekeeper, issue } = x;
  const target = x.approval!;
  const variant: Decision = { kind: "approval", target, answer: { go: true } };
  try {
    const read = () => readQuestions(first, current.id);
    const chosen = (await read()).approval!;
    expect(chosen.id).toBe(target.id);
    for (const key of ["expired", "missing", "changed", "competing"] as const) {
      gatekeeper[key] = true;
      const page = await read();
      expect(page.questions).toMatchObject([{ id: target.id, state: "waiting" }]);
      expect(page.approval).toBeUndefined();
      expect(await decide(first, issue(key, current, variant), { ...chosen.press, op: key }))
        .toMatchObject({ answered: false, receipt: { state: "refused" } });
      gatekeeper[key] = false;
    }
    const { writes } = first.app;
    const other = await writes.run(db => db.run(`INSERT INTO approval(user,id,chat,turn,job,agent,call,tool,lane,args,asked,state)
      SELECT user,'other',chat,turn,job,agent,call,tool,lane,args,asked,state FROM approval WHERE user=? AND id=?`,
      [OWNER, target.id]));
    expect(other.changes).toBe(1);
    const multiple = await read();
    expect(multiple.questions).toHaveLength(2);
    expect(multiple.approval).toBeUndefined();
    await writes.run(db => db.run("UPDATE approval SET args=? WHERE user=? AND id='other'",
      ["x".repeat(first.authority.jobReadLimits().bytes), OWNER]));
    await expect(read()).rejects.toMatchObject({ status: 413 });
    await writes.run(db => db.run("DELETE FROM approval WHERE user=? AND id='other'", [OWNER]));
    const update = (agent: LiveSelection["agent"]) => writes.run(db => db.run(
      "UPDATE approval SET agent=? WHERE user=? AND id=?", [JSON.stringify(agent), OWNER, target.id]));
    await update({ ...gatekeeper.member.agent, definition: "another" });
    expect((await read()).approval).toBeUndefined();
    await update(gatekeeper.member.agent);
    expect((await read()).approval).toEqual(chosen);
    let retained = 0;
    gatekeeper.allowed = () => { retained++; return true; };
    gatekeeper.current = () => retained < 2;
    expect(await decide(first, issue("late-withdrawal", current, variant)))
      .toMatchObject({ answered: false, receipt: { state: "refused" } });
    expect(retained).toBe(2);
    gatekeeper.allowed = () => true;
    let checks = 0;
    gatekeeper.current = () => ++checks <= 2;
    expect(await decide(first, issue("withdraw", current, variant), { ...chosen.press, op: "withdraw" }))
      .toMatchObject({ answered: false, receipt: { state: "refused" } });
    expect(checks).toBeGreaterThan(2);
    expect(x.calls).toHaveLength(0);
    expect((await read()).approval).toBeUndefined();
    expect(first.turns.approvals.ofJob(OWNER, current.id)).toMatchObject([{ state: "waiting" }]);
  } finally { await x.close(); }
});

test("replacing an enrolled actor while its approval waits cannot release the parked write", async () => {
  const x = await enrolledJob("approval");
  try {
    const { first, issue, current, gatekeeper } = x;
    const variant: Decision = { kind: "approval", target: x.approval!, answer: { go: true } };
    const original = gatekeeper.member;
    gatekeeper.member = { ...original, id: "replacement" };
    const blocked = async (op: string) => {
      expect(await decide(first, issue(op, current, variant))).toMatchObject({ answered: false, receipt: { state: "refused" } });
      expect(first.turns.approvals.ofJob(OWNER, current.id)).toMatchObject([{ state: "waiting" }]);
      expect(x.calls).toHaveLength(0);
    };
    await blocked("replacement");
    gatekeeper.member = original;
    await blocked("retired");
  } finally { await x.close(); }
});

async function stopRun(owner: Mounted, item: Original, kind: "talk" | "turn") {
  const route = owner.app.routes.fix().get("/api/v1/runs/:run/stop")?.get("POST")?.route;
  if (!route || !("handle" in route)) throw Error("missing");
  const press = { ...pressOf(item), confirmTurn: item.live!.confirmTurn };
  const body = kind === "talk" ? { kind, session: item.target.session, press } : { kind, press };
  return route.handle({ auth: owner.auth, user: OWNER, signal, params: { run: item.control.run! }, query: {}, body });
}

for (const chat of ["ship", null]) for (const phase of ["active", "parked", "interrupted", "revoked"])
test("the registered Stop and Close target one " + phase + (chat ? " chat" : " chatless") + " Talk", async () => {
  const parked = phase === "parked" || phase === "interrupted";
  const b = await bed();
  const held = gate();
  const session = chat ? "thread" : "alone";
  const sibling = chat !== null && !parked;
  const conversations = new Map<number, string>();
  let issuer!: ReturnType<typeof liveInputs>;
  let member!: LiveSelection;
  let custody: NonNullable<Original["live"]>["custody"];
  let task: string | null | undefined;
  const open = () => mounted(b, input => {
    issuer = liveInputs(input);
    const seat = input.seat;
    const enroll = input.enroll!;
    input.seat = owner => {
      const writer = seat(owner);
      if (writer && sibling && owner.chat === chat) {
        // Both sessions share the database. The seat that first opened it
        // routes only a single new placement to the writer whose own message
        // was stored. Each later check stays with that conversation's writer.
        return { ...writer, check(key) {
          const claimed = conversations.get(key.conversation);
          const waiting = ["thread", "second"].filter(id => first.placed.get(id) === null);
          const id = claimed ?? (waiting.length === 1 ? waiting[0] : undefined);
          if (!id || !claimed && [...conversations.values()].includes(id)) return "unknown";
          const result = seat({ ...owner, session: id })?.check(key);
          if (result === "owned") conversations.set(key.conversation, id);
          return result ?? "unknown";
        } };
      }
      if (!writer || !task || owner.session !== session) return writer;
      return { ...writer, check: key => digest(key) === task ? "owned" : "unknown",
        interrupted: run => parked && run === member.run };
    };
    input.enroll = async (request, signal) => {
      const runner = await enroll(request, signal);
      if (!runner) return;
      const { agent, run, scope: { user, chat, session, generation } } = request;
      const enrolled: LiveSelection = { id: "seat-" + session, kind: "talk", agent, run, scope: { user, chat, session }, generation };
      if (session !== "second") member = enrolled;
      return { ...runner, liveActor: {
        member: () => enrolled,
        observe(_, proof) { if (session !== "second") custody = proof; return () => {}; },
        retained(op) {
          const original = issuer.saved.get(op);
          if (original && !issuer.policy.revoked) return { original };
        },
      } };
    };
  }, undefined, false, held);
  let owner = await open();
  const first = owner;
  const sending = first.authority.post(first.auth, session, "bay", {
    progress() {}, content() {}, finish() {}, error() {},
  }, signal, () => first.placed.set(session, null));
  // Withdrawing the inventory first bars the shutdown checkpoint. The
  // original task still has to be reconciled on the next open.
  const post = phase === "interrupted" ? sending.then(() => { throw Error("accepted"); },
    error => { expect(error).toMatchObject({ message: "forbidden" }); }) : sending;
  const head = () => owner.authority.read(owner.auth, { ...target, chat, session, id: session, operation: "talk-head" },
    signal, async scope => {
      const result = await owner.harness.talks!.head!(scope);
      if ("unavailable" in result) throw Error(result.unavailable);
      return { scope, result };
    });
  try {
    await Promise.race([first.model.received(1), post.then(() => { throw Error("ended"); })]);
    if (parked) {
      task = first.placed.get(session);
      expect(task).toBeString();
      if (phase === "interrupted") first.state.revoked = true;
      await Promise.all([post, first.app.close()]);
      owner = await open();
    }
    const { scope, result } = await head();
    const { generation, path: { attempt, epoch } } = scope;
    const { run } = member;
    expect(result.stoppable).toEqual({ run, generation });
    const catalog = await owner.authority.read(owner.auth, { kind: "talks", id: chat ?? OWNER, chat,
      depth: "summary", operation: "talk-heads" }, signal, async scope =>
      ({ scope, page: await owner.harness.talks!.heads!(OWNER, { scope, chat }, {}) }));
    expect(catalog.page.items.map(row => row.latestRun)).toContain(run);
    const api = owner.harness.talks!;
    const bound = assistant(owner);
    let call = bound.call;
    if (sibling) {
      await call("POST", "/:talk/messages", "second", {}, { message: "bay" });
      await Promise.all(bound.completions);
      expect(new Set(conversations.values())).toEqual(new Set(["thread", "second"]));
      expect(first.placed.get("thread")).not.toBe(first.placed.get("second"));
    }
    const other = sibling && await call("GET", "/:talk", "second");
    const closeAt = result.rev;
    const close = {
      target: { kind: "talk", id: session, session, chat, generation, rev: closeAt },
      control: { op: "retire", epoch, attempt, expectedRev: closeAt },
      variant: { kind: "closeTalk", target: { id: session, generation, rev: closeAt, run: null } },
      close: { scope, writer: "first", opened: 30, store: chat ? "dock" : "store-" + session,
        ...(!chat && { catalog: { scope: catalog.scope, root: "catalog", store: "store-catalog", writer: "first" } }) },
    } satisfies Original;
    const selected = { op: close.control.op, rev: closeAt, epoch, generation };
    const sendClose = (patch = {}, abort = signal) =>
      call("POST", "/:talk/close", session, { ...selected, ...patch }, undefined, abort);
    const receipt = (read: typeof call) =>
      read("GET", "/:talk/close/:op", session, {}, undefined, signal, close.control.op);
    issuer.saved.set(close.control.op, close);
    if (other) {
      await expect(call("POST", "/:talk/close", "second", { ...selected, rev: other.talk.rev })).rejects.toThrow("stale");
      await expect(call("GET", "/:talk/close/:op", "second", {}, undefined, signal, selected.op)).rejects.toThrow("stale");
    }
    await expect(receipt(call)).rejects.toThrow("absent");
    await expect(sendClose({ epoch: "other" })).rejects.toThrow("stale");
    await expect(sendClose({ generation: "other" })).rejects.toThrow("stale");
    await expect(sendClose({ rev: "other" })).rejects.toThrow("stale");
    await expect(sendClose({ op: "unissued" })).rejects.toThrow("stale");
    const altered = structuredClone(close);
    altered.control.attempt = "other";
    issuer.saved.set(selected.op, altered);
    await expect(sendClose()).rejects.toThrow("forbidden");
    issuer.saved.set(selected.op, close);
    issuer.policy.revoked = true;
    await expect(sendClose()).rejects.toThrow("forbidden");
    issuer.policy.revoked = false;
    const canceled = new AbortController();
    const readReceipt = api.closeReceipt!;
    owner.harness.talks = { ...api, async closeReceipt(...args) {
      const prior = await readReceipt(...args);
      canceled.abort(Error("cancelled"));
      return prior;
    } };
    await expect(sendClose({}, canceled.signal)).rejects.toThrow("cancelled");
    owner.harness.talks = api;
    expect((await head()).result.view.state).toBe("open");
    const write = api.closeThread!;
    let writes = 0;
    owner.harness.talks = { ...api, async closeThread(...args) {
      writes++;
      await write(...args);
      throw Error("lost");
    } };
    const cut = parked && !chat;
    // Deny the catalog publication only after real owner authorization.
    const authorize = Operation.prototype.authorize;
    let effects = 0;
    const deny = cut && spyOn(Operation.prototype, "authorize").mockImplementation(function (this: Operation, candidate, phase) {
      if (!authorize.call(this, candidate, phase)) return false;
      return candidate.variant.kind !== "closeTalk" || phase !== "effect" || ++effects !== 2;
    });
    try {
      await expect(sendClose()).rejects.toThrow("unavailable");
    } finally {
      if (deny) deny.mockRestore();
      owner.harness.talks = api;
    }
    if (cut) {
      expect(effects).toBe(2);
      const pending = await receipt(call);
      expect(pending.receipt.state).toBe("pending");
      expect((await head()).result.view.state).toBe("closed");
      expect((await call("GET", "", "", { chat: "none" })).items[0]).toMatchObject({ state: "open" });
      await owner.app.close();
      owner = await open();
      issuer.saved.set(close.control.op, close);
      call = assistant(owner).call;
      expect(await receipt(call)).toEqual(pending);
      const retried = await sendClose();
      expect(retried.receipt).toMatchObject({ state: "effective", event: pending.receipt.event });
    }
    const installed = issuer.input.original!;
    let redirected = false;
    issuer.input.original = async (...args) => {
      redirected = true;
      return installed(...args);
    };
    await expect(receipt(call)).rejects.toThrow("forbidden");
    await expect(sendClose()).rejects.toThrow("forbidden");
    expect(redirected).toBeFalse();
    issuer.input.original = installed;
    const recovered = await receipt(call);
    expect(recovered.receipt).toMatchObject({ state: "effective", requested: "closeTalk", target: session, observed: closeAt });
    expect((await sendClose()).receipt).toEqual(recovered.receipt);
    expect(writes).toBe(1);
    const closed = (await head()).result;
    expect((await call("GET", "", "", { chat: chat ?? "none" })).items.find(row => row.id === session))
      .toMatchObject({ state: "closed", rev: closed.rev });
    expect(closed.view.state).toBe("closed");
    expect(closed.stoppable).toEqual({ run, generation });
    expect(closed.rev).not.toBe(closeAt);
    const issue = (op: string, rev = closed.rev) => {
      const item: Original = {
        target: { kind: "talk", session, id: session, run, chat, generation, rev },
        control: { op, run, epoch, attempt, expectedRev: rev },
        variant: { kind: "stopTalk", session, run, generation, rev },
        live: { scope, writer: "first", store: chat ? "dock" : "store-" + session, custody,
          action: { kind: "stopTalk", session, run },
          head: { target: session, members: parked ? [] : [member], run, generation, epoch, attempt, rev } },
      };
      issuer.saved.set(op, item);
      return item;
    };
    const stale = issue("old", "old");
    expect(await stopRun(owner, stale, "talk")).toMatchObject({ receipt: { state: "refused" } });
    const item = issue("stop");
    await expect(owner.authority.command(owner.auth, item.target, item.control, item.variant, signal, async () => true))
      .rejects.toThrow("forbidden");
    issuer.policy.revoked = true;
    await expect(stopRun(owner, item, "talk")).rejects.toThrow();
    issuer.policy.revoked = false;
    expect((await head()).result.stoppable).toEqual({ run, generation });
    const stop = { op: "stop", run, generation, epoch, rev: closed.rev };
    const stopThread = (patch = {}, abort = signal) => call("POST", "/:talk/stop", session, { ...stop, ...patch }, undefined, abort);
    await expect(stopThread({ rev: closeAt })).rejects.toThrow("stale");
    await expect(stopThread({ op: close.control.op })).rejects.toThrow();
    await expect(stopThread({ run: "other" })).rejects.toThrow("stale");
    await expect(stopThread({ epoch: "other" })).rejects.toThrow("stale");
    await expect(stopThread({}, AbortSignal.abort(Error("cancelled")))).rejects.toThrow("cancelled");
    issuer.policy.revoked = true;
    await expect(stopThread()).rejects.toThrow();
    issuer.policy.revoked = false;
    if (phase === "interrupted") {
      // A withdrawal before the checkpoint leaves an indexed hint, but
      // cannot authorize a late Stop on a presumed parked task.
      const denied = await stopThread();
      expect(denied).toMatchObject({ stopped: false, receipt: { requested: "stopTalk", state: "refused", reason: "stale" } });
      expect((await head()).result).toEqual(closed);
      expect(await receipt(call)).toEqual(recovered);
      expect(owner.model.requests).toHaveLength(0);
      return;
    }
    if (phase === "revoked") {
      let heads = 0;
      owner.harness.talks = { ...api, async head(...args) {
        const row = await api.head!(...args);
        if (++heads === 2) issuer.policy.revoked = true;
        return row;
      } };
      try {
        await expect(stopThread()).rejects.toThrow("forbidden");
        expect(heads).toBe(2);
      } finally {
        issuer.policy.revoked = false;
        owner.harness.talks = api;
      }
    } else if (!chat && !parked) {
      const live = owner.harness.live;
      owner.harness.live = { ...live, async command(...args) {
        await live.command!(...args);
        throw Error("lost");
      } };
      try { await expect(stopThread()).rejects.toThrow("unavailable"); }
      finally { owner.harness.live = live; }
    } else {
      expect(await stopThread()).toMatchObject({ stopped: true, talk: { state: "closed", run: null },
        receipt: { requested: "stopTalk", state: "effective", target: session } });
    }
    const answer = await readDecision(owner, item);
    expect(answer).toMatchObject({ receipt: { requested: "stopTalk", state: "effective", target: session } });
    const sent = await stopRun(owner, item, "talk");
    expect(sent).toMatchObject({ done: true, receipt: { state: "effective", target: session } });
    await expect(stopThread()).rejects.toThrow("stale");
    await post;
    expect((await head()).result.stoppable).toBeUndefined();
    await owner.app.close();
    owner = await open();
    issuer.saved.set("stop", item);
    issuer.saved.set(close.control.op, close);
    const restart = assistant(owner);
    const reopened = restart.call;
    if (!chat) {
      const changed = structuredClone(close);
      changed.close.catalog!.writer = "other";
      issuer.saved.set(selected.op, changed);
      await expect(receipt(reopened)).rejects.toThrow("forbidden");
      issuer.saved.set(selected.op, close);
    }
    expect(await receipt(reopened)).toEqual(recovered);
    expect((await reopened("POST", "/:talk/close", session, selected)).receipt).toEqual(recovered.receipt);
    const listed = await reopened("GET", "", "", { chat: chat ?? "none" });
    const listedHead = listed.items.find(row => row.id === session);
    expect(listedHead).toMatchObject({ state: "closed", run: null, rev: (await head()).result.rev });
    if (!listedHead || "kind" in listedHead) throw Error("missing");
    expect(listedHead.stoppable).toBeUndefined();
    expect(await readDecision(owner, item)).toMatchObject({ receipt: { state: "effective", target: session } });
    expect(await stopRun(owner, item, "talk")).toEqual(sent);
    const history = await owner.authority.read(owner.auth, { kind: "run", id: run, chat, session, run, generation,
      depth: "summary", operation: "trace-page" }, signal, scope => owner.harness.watches.tracePage!({ scope, run, generation }, {}));
    expect(history.items.filter(row => row.kind === "run_ended")).toHaveLength(1);
    expect(first.model.requests).toHaveLength(sibling ? 2 : 1);
    if (other) expect(await reopened("GET", "/:talk", "second")).toEqual(other);
    expect(owner.model.requests).toHaveLength(0);
    if (!parked) {
      held.open();
      expect((await reopened("POST", "/:talk/messages", session, {}, { message: "bay" })).talk.state).toBe("open");
      await Promise.all(restart.completions);
      const again = await reopened("POST", "/:talk/close", session, selected);
      expect(again.receipt).toEqual(recovered.receipt);
      expect(again.talk.state).toBe("open");
      expect(again.talk.rev).not.toBe(closed.rev);
      await expect(reopened("POST", "/:talk/stop", session, stop)).rejects.toThrow("stale");
      expect(owner.model.requests).toHaveLength(1);
    }
  } finally {
    held.open();
    await post;
  }
});

function leadStop(request: applicationAuthority.RunnerRequest, member: LiveSelection, scope: LeadApproval["scope"],
  adapterGeneration: string, lane: boolean) {
  const { session, turn, chat } = scope;
  const { run, agent, scope: { generation, path: { attempt, epoch } } } = request;
  const id = lane ? "gm" : turn;
  const item: Original = {
    target: { kind: lane ? "lane" : "turn", id, session, run, chat, generation, rev: run, turn },
    control: { op: "halt", run, epoch, attempt, expectedRev: run, turn, sessionIncarnation: member.incarnation },
    variant: lane ? { kind: "stopLane", lane: id } : { kind: "stopTurn", turn },
    live: { scope: request.scope, writer: request.writer, store: request.store, confirmTurn: turn, adapterGeneration,
      action: lane ? { kind: "stopLane", lane: id, chat } : { kind: "stopTurn", run },
      view: { scope, run, generation, rev: run, what: "turn", agents: [agent], started: 1, held: false, sessions: [] },
      head: { target: id, members: [member], run, turn, generation, epoch, attempt, rev: run,
        sessionIncarnation: member.incarnation } },
  };
  return item;
}

for (const mode of ["release", "lost", "withdraw", "replace", "destination", "bytes", "drain", "early", "lane", "turn"]) test("issued lead " + mode, async () => {
  const b = await bed();
  const chat = "ship";
  // Register an empty scene on the actual chat file. Only its unrelated
  // Talk has ever opened a Pi session when the first Answer is offered.
  const seed = await mounted(b);
  const scene = await seed.app.writes.run(() => {
    const store = seed.store.user(OWNER);
    const turn = store.beginTurn({ chat, kind: "normal" }).id;
    return store.openSession({ chat, scene: "bay", turn });
  });
  await seed.harness.sessions.opensWith({ user: OWNER, chat, session: "thread" }, "thread");
  const path = await seed.env.durable!.file({ user: OWNER, chat });
  const active = mode === "turn" || mode === "lane" || mode === "early";
  if (active) await seed.app.secrets.write("lumiverse", { user: OWNER, username: "bay", token: crypto.randomUUID(), savedAt: b.clock.now });
  await seed.app.close();
  const { dev, ino } = await lstat(path, { bigint: true });
  const session = scene.id;
  const file = fileEnrollment(session, { dev, ino }, seed.placement, scene);
  const retained = new Map([[session, file]]);
  const stops: string[] = [];
  const scope = { user: OWNER, chat, session, turn: scene.openedBy };
  const { turn } = scope;
  const assignment: TurnRequest = { scope, lead: "co-gm", kind: "new", parent: null,
    prompt: [{ role: "user", content: "B" }], carry: "nothing", since: [], briefing: [] };
  const adapterGeneration = crypto.randomUUID();
  const over = Promise.withResolvers<void>();
  const runRecord = running(scope, "", adapterGeneration, assignment.lead, new AbortController(), over);
  runRecord.traceRun = null;
  runRecord.id = crypto.randomUUID();
  const registry = { rev: "active", roles: [], predicates: [],
    actions: [...Object.values(registration.policy).flatMap(r => r.actions), "reply.release"] };
  const approval: LeadApproval = { scope, principal: account.principal, assignment: "voyage", run: runRecord.id, adapterGeneration, store: "dock",
    destination: { target: null, swipe: null, connection: null, base: "" },
    generation: account.generation, attempt: "one", inputDigest: digest([assignment]), lead: assignment.lead,
    policy: { rev: "approved", registry: digest(registry), registration: digest(registration) }, workflow: "request", rights: ["read", "create", "release"],
    output: { form: "tags", sha256: new Bun.CryptoHasher("sha256").update(mode === "bytes" ? "C" : "B").digest("hex") } };
  const withdrawal = new AbortController();
  const beforeModel = gate();
  const waiting = gate();
  const reply = replying("B", "A");
  if (typeof reply === "function" || !("pieces" in reply)) throw Error("missing");
  const pieces = reply.pieces;
  let issued!: ReturnType<typeof liveInputs>;
  let installed!: ReturnType<typeof issueLeads>;
  let proof: { auth: Mounted["auth"]; approval: LeadApproval; signal: AbortSignal } | undefined;
  let request!: applicationAuthority.RunnerRequest;
  let member!: LiveSelection;
  let retired = 0;
  function start() {
    return mounted(b, (input, app, turns) => {
      issued = liveInputs(input);
      input.live!.actor = (actual, lead) => {
        if (!lead || lead.key !== session || actual.scope.turn !== turn || actual.agent.definition !== assignment.lead) return;
        request = actual;
        member = { kind: "lead", scope, tag: turn, id: actual.agent.id, generation: actual.scope.generation,
          agent: actual.agent, run: actual.run, incarnation: lead.incarnation };
        return {
          member: () => member,
          observe() {
            first.placed.set(session, null);
            beforeModel.open();
            return () => { retired++; };
          },
          retained(op) {
            const original = issued.saved.get(op);
            if (original && !issued.policy.revoked) return { original };
          },
        };
      };
      input.registry = () => registry;
      installed = issueLeads(app, input, { turns: () => turns() ?? undefined, registration: () => registration,
        current: (db, where) => db === app.db && same(scope, where) ? proof : undefined });
      Object.assign(input, installed.authority);
    }, { retained }, false, undefined, { answers: [{ pieces: [{ hold: waiting }, ...pieces] }],
      stop: active ? async generation => { stops.push(generation); return true; } : undefined });
  }
  const first = await start();
  const { app, auth, model, turns } = first;
  await app.writes.run(db => {
    db.run("INSERT INTO turn_ledger(user,turn,chat,session,message,created) VALUES(?,?,?,?,?,?)", [OWNER, turn, chat, session, "entry", 1]);
    turns.runs.put(db, runRecord);
    turns.runs.hold(runRecord);
  });
  const deliveries: string[] = [];
  const sink = { progress() {}, finish() {}, error() {} };
  const sendAnswer = () => installed.launch(runRecord, assignment, sink, text => {
    deliveries.push(text);
    if (mode === "lost") throw Error("interrupted");
    return "enqueued";
  });
  await expect(sendAnswer()).rejects.toThrow("forbidden");
  proof = { auth, approval, signal: withdrawal.signal };
  await expect(installed.launch(runRecord, { ...assignment, carry: "records" }, sink, () => undefined)).rejects.toThrow("forbidden");
  const answer = sendAnswer();
  let closing: Promise<void> | undefined;
  try {
    const ended = answer.then(r => { throw Error(r.status); });
    await Promise.race([beforeModel.opened, ended]);
    expect(model.requests).toHaveLength(0);
    expect(turns.runs.running(OWNER, turn)?.traceRun).toBe(request.run);
    await expect(sendAnswer()).rejects.toThrow("forbidden");
    if (mode !== "early") await Promise.race([model.received(1), ended]);
    if (active) {
      const lane = mode === "lane";
      const item = leadStop(request, member, scope, adapterGeneration, lane);
      issued.saved.set(item.control.op, item);
      const send = () => {
        if (!lane) return stopRun(first, item, "turn");
        const route = app.routes.fix().get("/api/v1/chats/:chat/lanes/:lane/stop")?.get("POST")?.route;
        if (!route || !("handle" in route)) throw Error("missing");
        return route.handle({ auth, user: OWNER, signal, params: { chat, lane: "gm" }, query: {},
          body: { press: { ...pressOf(item), confirmTurn: turn } } });
      };
      expect(await send()).toMatchObject({ receipt: { state: "effective" } });
      expect(await answer).toMatchObject({ status: "stopped" });
      expect(await send()).toMatchObject({ receipt: { state: "effective" } });
      expect(stops).toEqual([adapterGeneration]);
    } else {
      if (mode === "withdraw") withdrawal.abort();
      if (mode === "replace") proof = { ...proof, approval: { ...approval, assignment: "other" } };
      if (mode === "destination") runRecord.target = "other";
      if (mode === "drain") closing = app.close();
      waiting.open();
      const result = await answer;
      expect(result.released).toBe(mode === "release");
      if (mode === "replace" || mode === "withdraw") expect(installed.status(scope)).toBeUndefined();
    }
    expect(retired).toBe(1);
    expect(model.requests).toHaveLength(mode === "early" ? 0 : 1);
    expect(deliveries).toEqual(mode === "release" || mode === "lost" ? ["B"] : []);
  } finally {
    over.resolve();
    waiting.open();
    runRecord.stop.abort();
    await answer.catch(() => undefined);
    await (closing ?? app.close());
  }
  if (mode === "release" || mode === "lost") {
    const reopened = await start();
    try {
      proof = { ...proof, auth: reopened.auth };
      expect(installed.status(scope)).toBe(mode === "release" ? "enqueued" : "uncertain");
      expect(reopened.turns.runs.record(OWNER, turn)?.reply).toBe(mode === "release" ? "B" : "");
      await expect(sendAnswer()).rejects.toThrow("forbidden");
      expect(reopened.model.requests).toHaveLength(0);
      expect(deliveries).toEqual(["B"]);
      // A reissued assignment on this turn cannot get a second claim,
      // even with an otherwise valid live Run and a new physical writer.
      const done = Promise.withResolvers<void>();
      const next = running(scope, "", crypto.randomUUID(), assignment.lead, new AbortController(), done);
      next.id = crypto.randomUUID();
      next.traceRun = null;
      await reopened.app.writes.run(db => {
        reopened.turns.runs.put(db, next);
        reopened.turns.runs.hold(next);
      });
      const original = proof;
      try {
        proof = { ...proof, approval: { ...approval, adapterGeneration: next.generation!, run: next.id } };
        const duplicate = () => installed.launch(next, assignment, sink, text => { deliveries.push(text); return "enqueued"; });
        await expect(duplicate()).rejects.toThrow("conflict");
        if (mode === "lost") {
          await reopened.app.writes.run(db => {
            expect(db.run("DELETE FROM kv WHERE user=? AND key=?", [OWNER, "turn.lead." + digest([OWNER, turn])]).changes).toBe(1);
          });
          proof = original;
          expect(installed.status(scope)).toBeUndefined();
          proof = { ...proof, approval: { ...approval, adapterGeneration: next.generation!, run: next.id } };
          await expect(duplicate()).rejects.toThrow("conflict");
        }
        expect(reopened.model.requests).toHaveLength(0);
        expect(deliveries).toEqual(["B"]);
      } finally { done.resolve(); }
      proof = original;
      proof = { ...proof, approval: { ...approval, policy: { ...approval.policy, rev: "later" } } };
      expect(installed.status(scope)).toBeUndefined();
      proof = original;
      await reopened.app.writes.run(db => {
        db.run("UPDATE turn_run SET reply=? WHERE user=? AND id=?", ["C", OWNER, approval.run]);
      });
      expect(installed.status(scope)).toBeUndefined();
    } finally { await reopened.app.close(); }
  }
});

for (const mode of ["line", "standing", "standing stop", "standing scene", "scene", "production", "stream", "whole", "message", "prior", "parked", "ledger", "closed", "dropped", "lost", "denied", "changed", "withdraw", "replaced", "stop"]) test("automatic output release " + mode, async () => {
  const b = await bed();
  using cleanup = new DisposableStack();
  const source = new StandInDb();
  cleanup.defer(() => source.close());
  const chat = "ship";
  const playing = mode.startsWith("standing scene");
  const limits = facts().limits;
  if (playing) limits.scan = CONFIG_DEFAULTS.workers.readSources;
  const history = mode === "stream" || mode === "standing";
  const person = { id: "char-a", name: "A", user_id: OWNER };
  const place = { title: "Bay" };
  source.insert("user", { id: OWNER, name: "A", username: "bay", email: "a@example.invalid" });
  if (playing) source.insert("characters", person);
  source.insert("chats", { id: chat, name: "Ship", user_id: OWNER });
  source.insert("messages", { id: "previous", chat_id: chat, index_in_chat: 0, name: "A", content: "A", send_date: 1 });
  const seed = await mounted(b);
  const scene = await seed.app.writes.run(() => {
    const store = seed.store.user(OWNER);
    if (history) seed.app.db.run("INSERT INTO talk(user,id,chat,opened) VALUES(?,?,?,?)", [OWNER, "talk-bay", chat, 30]);
    const turn = store.beginTurn({ chat, kind: "new" }).id;
    store.record({ kind: "turn", turn }, [{ lane: "story", op: "story.write", by: "keeper",
      value: { part: "scene", item: "sc-bay", value: place } }]);
    const opened = store.openSession({ chat, scene: "sc-bay", turn });
    store.tieTurn(turn, { message: "previous", hash: textHash("A"), date: 1 });
    return opened;
  });
  await seed.harness.sessions.opensWith({ user: OWNER, chat, session: "thread" }, "thread");
  const path = await seed.env.durable!.file({ user: OWNER, chat });
  await seed.app.secrets.write("lumiverse", { user: OWNER, username: "bay", token: crypto.randomUUID(), savedAt: b.clock.now });
  if (mode === "stream" || mode === "prior") {
    await seed.app.writes.run(db => {
      // An older matching job would be outside the former account page.
      db.run(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<?)
        INSERT INTO job(user,id,started,chat,state) SELECT ?,i,i,'elsewhere','done' FROM n`,
        [facts().limits.scan + 2, OWNER]);
      db.run("INSERT INTO job(user,id,started,chat,state) VALUES('other','one',0,?,'done')", [chat]);
      if (mode === "prior") db.run("INSERT INTO job(user,id,started,chat,state) VALUES(?,'old',0,?,'done')", [OWNER, chat]);
    });
  }
  await seed.app.close();
  const form = mode === "message" ? "message" : "tags";
  const standing = mode.startsWith("standing");
  const pending = playing || mode === "scene" || mode === "production";
  const selected = standing || pending || mode === "line";
  const workflow = playing ? "scene" : standing ? "line" : selected ? mode : "request";
  await writeFile(b.paths.globalConfig, "stack: { off: [rules/owed] }\n" + (standing ? "" : "turn: { lead: co-gm }\n") +
    (form === "message" ? "reply: { form: two-step }\n" : ""));
  const { dev, ino } = await lstat(path, { bigint: true });
  const session = scene.id;
  const retained = new Map([[session, fileEnrollment(session, { dev, ino }, seed.placement, scene)]]);
  if (history) {
    const dir = join(b.paths.files, ".agents", "assistant");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "tools.yml"), 'tools:\n  correction_preview: "held"\n');
    const root = fileEnrollment("fleet", { dev, ino }, seed.placement);
    const members = [{ session, origin: { kind: "session" as const, scene: scene.scene, openedBy: scene.openedBy } },
      ...["second", "thread", "talk-bay"].map(session => ({ session, origin: { kind: "talk" as const, opened: 30 } }))];
    members.sort((a, b) => a.session < b.session ? -1 : 1);
    retained.clear();
    retained.set("fleet", { ...root, members: members.length + 1, async aliases() { return { items: members, done: true }; } });
  }
  const generation = crypto.randomUUID();
  const tools = structuredClone(registration);
  if (playing) Object.assign(tools.rights, { artifact_create: "windows.outline", artifact_bind: "windows.outline",
    artifact_lock: "windows.outline", contract_check: "windows.outline" });
  const registry = { rev: "active", roles: selected ? ["author"] : [], predicates: selected ? ["beatCount"] : [],
    actions: [...Object.values(registration.policy).flatMap(r => r.actions), "reply.release",
      ...(selected ? ["phase.play", "table.seat", "beat.dispatch", "beat.resolve", "draft.accept", "draft.edit"] : [])] };
  const tag: TaggedTurn = {
    tag: { v: 1, user: OWNER, chat, generation, kind: "new", target: { message: null, swipe: null }, speaker: { id: null, name: null },
      connection: "dock", preset: null, persona: null, cut: { answered: false }, secrecy: { by: "rpe" }, question: null, messages: [] },
    prompt: [{ role: "user", content: "B" }], layout: { messages: [], complete: false, blocks: [], blocksFrom: null, preset: null },
    cut: { keep: null, byExtension: null, byRpe: 0, joining: { post: "none", collapse: false, from: "body" }, told: false, clipped: null,
      notices: [], secrecy: { by: "rpe" }, question: null, trimmed: null, lore: null },
    model: null, lore: [], parameters: {}, whole: mode === "whole",
  };
  let installed!: ReturnType<typeof issueLeads>;
  const plan: FirstAssignment = { scope: { user: OWNER, chat, session }, principal: account.principal, assignment: "voyage",
    lead: standing ? "author" : "co-gm", adapterGeneration: generation, destination: { target: null, swipe: null, connection: "dock", base: "" },
    store: "dock", generation: account.generation, attempt: "one", workflow, rights: ["read", "create", "release"],
    policy: { rev: "approved", registry: digest(registry), registration: digest(tools) },
    output: { form, approval: "release" } };
  const inventory = [
    { kind: "place", id: "sc-bay", bytes: JSON.stringify(place) },
    { kind: "session", id: plan.lead, bytes: JSON.stringify([session, plan.lead]) },
    { kind: "person", id: "@character:" + person.id, bytes: JSON.stringify(person) },
  ];
  const refs = inventory.map(({ kind, id, bytes }) =>
    ({ kind, id, rev: "1", digest: new Bun.CryptoHasher("sha256").update(bytes).digest("hex") }));
  if (playing) plan.outline = { window: "outline", artifact: "bay", use: "anchor", role: "author", phases: ["plan", "tell"],
    rights: ["read", "create", "lock", "pin", "release"],
    sources: refs };
  let assignment: LeadApproval | undefined;
  let disclose = true;
  const selectedCorrection = { ref: "", rev: "" };
  let enrolled!: ProducerLeadSession;
  const played: PlayedOwner | undefined = history ? {
    status: scope => installed.status(scope),
    assistant: (_, hash) => disclose && assignment && hash === digest(assignment)
      ? { id: "assistant-1", definition: "assistant" } : undefined,
  } : undefined;
  let credential: Mounted["auth"];
  let decision: string | undefined;
  const permission = new AbortController();
  const ticket = crypto.randomUUID();
  let approvals = 0;
  let output = "";
  let offered = 0;
  const waiting = gate();
  const producing = gate();
  const stops: string[] = [];
  let issued!: ReturnType<typeof liveInputs>;
  let request!: applicationAuthority.RunnerRequest;
  let member!: LiveSelection;
  const scriptFailed = Promise.withResolvers<never>();
  function start() {
    const steps: Answer[] = [];
    function step(call: string, id: string, args: () => JsonObject) {
      steps.push(() => {
        first.continuation.add(history ? "fleet" : session);
        expect(offered).toBe(0);
        expect(approvals).toBe(0);
        try {
          return { pieces: [{ call, args: args(), id }] };
        } catch (error) {
          scriptFailed.reject(error);
          throw error;
        }
      });
    }
    if (standing) step("workflow", "choice", () => {
      const args: JsonObject = { name: workflow };
      if (playing) args.phase = "plan";
      return args;
    });
    if (playing) {
      step("tool_search", "search", () => ({ words: "contract_check" }));
      step("contract_check", "stale", () => ({ mode: "check", action: "reply.release", bindingRev: "earlier" }));
    }
    return mounted(b, (input, app, turns) => {
      if (playing) {
        // Match the installed scan on both opens without raising the other ceilings.
        expect(serviceLimits(app).scan).toBe(limits.scan);
        input.limits = () => limits;
      }
      issued = liveInputs(input);
      input.registry = () => registry;
      input.live!.actor = (actual, lead) => {
        if (history && !lead && actual.scope.session === "talk-bay" && actual.scope.chat === chat
          && actual.agent.definition === "assistant" && actual.store === plan.store) {
          const { scope: { user, session, generation }, agent, run } = actual;
          const id = crypto.randomUUID();
          return { member: () => ({ id, kind: "talk", agent, run, scope: { user, chat, session }, generation }),
            observe: () => () => {}, retained: () => undefined };
        }
        if (!assignment || !lead || lead.key !== session || actual.scope.turn !== assignment.scope.turn || actual.agent.definition !== assignment.lead) return;
        request = actual;
        enrolled = lead;
        const scope = assignment.scope;
        member = { kind: "lead", scope, tag: scope.turn, id: actual.agent.id, generation: actual.scope.generation,
          agent: actual.agent, run: actual.run, incarnation: (lead.standing ?? lead).incarnation };
        return { member: () => member, observe() { first.placed.set(history ? "fleet" : session, null); return () => {}; },
          retained(op) { const original = issued.saved.get(op); if (original) return { original }; } };
      };
      installed = issueLeads(app, input, { turns: () => turns() ?? undefined, registration: () => tools,
        first(db, user, id, adapter) {
          if (db === app.db && user === OWNER && id === chat && generation === adapter)
            return { idle: true, assignment: mode === "replaced" && decision ? { ...plan, workflow: "other" } : plan,
              auth: credential, signal };
        },
        current(db, scope, offer) {
          if (db !== app.db || scope.user !== OWNER || scope.chat !== chat || scope.session !== session) return;
          if (offer && !assignment) {
            const run = turns()?.runs.running(OWNER, scope.turn);
            if (!run || run.id !== offer.run || run.generation !== generation || run.lead !== plan.lead) return;
            assignment = { ...plan, scope, run: offer.run, inputDigest: offer.inputDigest };
          }
          if (assignment && same(assignment.scope, scope)) return { auth: credential, approval: assignment, signal };
        },
        reference(db, where, recipient, source) {
          if (db !== app.db || !assignment || !Bun.deepEquals(where, assignment.scope, true)
            || recipient !== plan.principal && (recipient !== member.id || request.scope.path.space !== source.space)) return;
          const i = refs.findIndex(r => r.kind === source.kind && r.id === source.id
            && r.rev === source.rev && r.digest === source.digest);
          if (i < 0) return;
          return inventory[i]?.bytes;
        },
        approve(db, proposal) {
          approvals++;
          if (history) {
            expect(proposal.session).toEqual(enrolled);
            expect(proposal.candidate.lead).toBe((enrolled.standing ?? enrolled).conversation);
          }
          if (proposal.candidate.form !== form || db !== app.db || mode === "denied" || !assignment || !output || proposal.assignment !== digest(assignment)
            || proposal.workflow.id !== workflow || selected && proposal.workflow.digest !== plan.policy.workflow
            || proposal.writer !== request.writer || proposal.command.run !== request.run
            || proposal.candidate.sha256 !== new Bun.CryptoHasher("sha256").update(output).digest("hex")) return;
          if (mode === "line" && (!same(proposal.unit.empty, proposal.workflow) || !proposal.unit.approval.bindingRev
            || proposal.unit.approval.checks.length || !same(proposal.unit.request.intent.basis.contracts, [proposal.workflow]))) return;
          decision = digest(mode === "changed" ? { ...proposal, writer: "other" } : proposal);
          return ticket;
        },
        decision(db, id) {
          if (db === app.db && id === ticket && decision) {
            if (mode === "withdraw" && db.query("SELECT 1 FROM kv WHERE user=? AND key=? AND value LIKE ?")
              .get(OWNER, "turn.lead." + digest([OWNER, assignment?.scope.turn]), '%"uncertain"%')) permission.abort();
            return { digest: decision, signal: permission.signal };
          }
        },
      });
      Object.assign(input, installed.authority);
    }, { retained, database: source.path, played }, false, undefined, { loads: playing, answers: history && assignment ? [
      () => ({ pieces: [{ call: "correction_preview", args: selectedCorrection }] }), { pieces: [{ text: "B" }] },
    ] : [...steps, () => {
      if (!assignment || !request) throw Error("missing");
      output = crypto.randomUUID() + "Ω";
      const reply = form === "message" ? { pieces: [{ text: output }] } : replying(output, "A");
      if (typeof reply === "function" || !("pieces" in reply)) throw Error("missing");
      producing.open();
      return { pieces: [{ hold: waiting }, ...reply.pieces] };
    }], stop: async id => { stops.push(id); return true; } });
  }
  const first = await start();
  credential = first.auth;
  if (selected) {
    const choice = await leadChoice(first.turns, plan.scope, { lead: plan.lead, workflow, session: standing ? plan.lead : undefined }, limits, () => !first.app.builds.barred);
    expect(choice.contracts).toBeTrue();
    plan.policy.workflow = choice.source.digest;
    if (standing) { plan.standing = { key: plan.lead, version: choice.version }; plan.workflowTool = true; }
  }
  const meta = { id: generation, model: "A", created: 1 };
  const blocked = mode === "prior" || mode === "parked" || mode === "ledger";
  if (mode === "ledger" || mode === "parked") await first.app.writes.run(db => {
    if (mode === "ledger") db.run("INSERT INTO turn_ledger(user,turn,chat,session,message,created) VALUES(?,?,?,?,?,?)",
      [OWNER, scene.openedBy, chat, session, "previous", 1]);
    else db.run("INSERT INTO turn_halted(user,turn,chat,run,session,cause,at) VALUES(?,?,?,?,?,?,?)",
      [OWNER, scene.openedBy, chat, "old", session, "stopped", 1]);
  });
  const done = Promise.withResolvers<void>();
  let refused: unknown;
  const play: ReplyRun = async (out, abort) => {
    try {
      if (mode === "closed") out.finish();
      await first.lane.play(tag, { ...out, acceptContent(text) {
        offered++;
        if (mode === "dropped") return;
        const state = out.acceptContent?.(text);
        if (mode === "lost") throw Error("interrupted");
        return state;
      } }, abort);
    } catch (error) { refused = error; throw error; } finally { done.resolve(); }
  };
  const response = mode === "whole" ? wholeReply(play, meta, signal) :
    Promise.resolve(streamedReply(play, meta, signal, { clock: MACHINE_CLOCK, turn: true }));
  const bytes = response.then(r => r.text());
  try {
    if (blocked) {
      await Promise.race([done.promise, producing.opened]);
      expect(refused).toMatchObject({ code: "forbidden" });
      expect(await bytes).toContain('"error"');
      expect(first.model.requests).toHaveLength(0);
      expect(assignment).toBeUndefined();
      expect(approvals).toBe(0);
      expect(offered).toBe(0);
      return;
    }
    await Promise.race([producing.opened, scriptFailed.promise, done.promise.then(() => { throw Error("missing"); })]);
    if (!assignment) throw Error("missing");
    const { scope } = assignment;
    const run = first.turns.runs.running(OWNER, scope.turn)!;
    expect(run.reply).toBe("");
    expect(approvals).toBe(0);
    expect(offered).toBe(0);
    if (mode.endsWith("stop")) {
      const item = leadStop(request, member, scope, generation, false);
      issued.saved.set(item.control.op, item);
      expect(await stopRun(first, item, "turn")).toMatchObject({ receipt: { state: "effective" } });
      expect(await stopRun(first, item, "turn")).toMatchObject({ receipt: { state: "effective" } });
      expect(stops).toEqual([generation]);
    }
    waiting.open();
    const text = await bytes;
    await run.over;
    if (standing) expect(first.model.requests[1]?.messages.filter(m => m.role === "toolResult").at(-1)).toMatchObject({ toolName: "workflow", isError: false });
    if (playing) {
      expect(first.model.requests[2]?.messages.filter(m => m.role === "toolResult").at(-1)).toMatchObject({ toolName: "tool_search", isError: false });
      expect(first.model.requests[3]?.messages.filter(m => m.role === "toolResult").at(-1)).toMatchObject({ toolName: "contract_check", isError: true });
    }
    expect(first.model.requests).toHaveLength(playing ? 4 : standing ? 2 : 1);
    if (pending) {
      expect(approvals).toBe(0);
      expect(offered).toBe(0);
      expect(text).not.toContain(output);
      expect(run.reply).toBe("");
      expect(run.firstWord).toBeNull();
      expect(installed.status(scope)).toBe("unresolved");
      return;
    }
    expect(approvals).toBe(mode.endsWith("stop") ? 0 : 1);
    const accepted = mode === "standing" || mode === "stream" || mode === "whole" || mode === "message" || mode === "line";
    expect(text.split(output)).toHaveLength(accepted || mode === "lost" ? 2 : 1);
    expect(offered).toBe(accepted || mode === "lost" || mode === "closed" || mode === "dropped" ? 1 : 0);
    expect(run.error?.text).toBeUndefined();
    expect(run.reply).toBe(accepted ? output : "");
    expect(run.firstWord !== null).toBe(accepted);
    expect(run.released !== null).toBe(accepted);
    if (mode === "denied" || mode === "changed" || mode === "replaced" || mode.endsWith("stop")) {
      expect(installed.status(scope)).toBe("unresolved");
      return;
    }
    if (mode === "withdraw") expect(permission.signal.aborted).toBe(true);
    const path = "/api/v1/chats/:chat/evidence";
    async function page(b: Mounted, impact = false) {
      const address = path + (impact ? "/:id/impact" : "");
      const route = b.app.routes.fix().get(address)!.get("GET")!.route;
      if (!("handle" in route)) throw Error();
      const reply: unknown = await route.handle({ auth: b.auth, user: OWNER, params: { chat, id: selectedCorrection.ref },
        query: { rev: selectedCorrection.rev }, body: undefined, signal });
      expect(replyProblems(b.app, "GET " + address, reply)).toEqual([]);
      if (!isRecord(reply) || !Array.isArray(reply.items)) throw Error();
      if (!impact) expect(reply.message).toBe("reply");
      return reply.items;
    }
    if (history) {
      await expect(page(first)).rejects.toMatchObject({ status: 404 });
      const saved = standing ? output : "quay";
      source.insert("messages", { id: "reply", chat_id: chat, index_in_chat: 1, name: "A", content: saved,
        send_date: 2, swipes: JSON.stringify([saved]), swipe_dates: "[2]" });
      const end = { kind: "generation-ended" as const, chat, generation, message: "reply" };
      first.lane.changed(end);
      await first.lane.settled();
      const choices = await page(first);
      expect(choices.map(c => c.type)).toEqual(["input", "release", "saved"]);
      selectedCorrection.ref = choices[1].id;
      selectedCorrection.rev = choices[1].rev;
      first.lane.changed(end);
      await first.lane.settled();
      expect(await page(first)).toEqual(choices);
      const [impact] = await page(first, true);
      expect(impact.coverageUnknown).toBeTrue();
      expect(impact.edges).toMatchObject([
        standing ? { related: { type: "saved" }, relation: "use", category: "dependent" }
          : { related: { type: "saved" }, relation: "replacement", category: "unknown" },
        { related: { type: "input" }, relation: "use", category: "dependent" },
      ]);
      expect(JSON.stringify(impact)).not.toContain(output);
      expect(JSON.stringify(impact)).not.toContain("quay");
    }
    await first.app.close();
    const reopened = await start();
    try {
      credential = reopened.auth;
      const state = mode === "standing" || mode === "line" || mode === "stream" || mode === "message" ? "enqueued" : mode === "whole" ? "buffered" :
        mode === "lost" || mode === "closed" || mode === "dropped" ? "uncertain" : "unresolved";
      expect(installed.status(scope)).toBe(mode === "withdraw" ? undefined : state);
      if (mode === "line" || mode === "stream" || mode === "lost") {
        const replay = await wholeReply((out, stop) => reopened.lane.play(tag, out, stop), meta, signal);
        expect(replay.ok).toBe(false);
        expect(await replay.text()).not.toContain(output);
        expect(installed.status(scope)).toBe(state);
      }
      expect(reopened.turns.runs.record(OWNER, scope.turn)?.reply).toBe(accepted ? output : "");
      expect(reopened.model.requests).toHaveLength(0);
      expect(approvals).toBe(mode.endsWith("stop") ? 0 : 1);
      if (accepted) {
        if (history) {
          const choices = await page(reopened);
          expect(choices[1]).toEqual({ type: "release", id: selectedCorrection.ref, rev: selectedCorrection.rev });
          expect(enrolled.key).toBe(session);
          if (standing) {
            expect(enrolled.standing?.key).toBe("author");
            expect(enrolled.standing?.conversation).not.toBe(enrolled.conversation);
          } else expect(enrolled.standing).toBeUndefined();
          const trace = reopened.turns.runs.record(OWNER, scope.turn)?.traceRun;
          expect(trace).toBe(request.run);
          const revision = reopened.app.db.query<{ body: string }, string[]>(
            "SELECT body FROM evidence_revision WHERE user=? AND origin=? AND rev=?");
          for (const { id, rev, type } of choices) {
            const row = JSON.parse(revision.get(OWNER, id, rev)!.body);
            expect(row.producer).toEqual({ assignment: plan.assignment, session, attempt: plan.attempt, run: trace,
              conversation: String((enrolled.standing ?? enrolled).conversation) });
            expect(row.basis.scope).toEqual(request.scope.path);
            if (type === "release") expect(row.author).toBe(request.agent.id);
          }
          const send = () => reopened.authority.post(reopened.auth, "talk-bay", "bay", {
            progress() {}, content() {}, finish() {}, error(e) { throw Error(e.code); },
          }, signal, () => { reopened.placed.set("fleet", null); reopened.continuation.add("fleet"); },
          { kind: "correction", chat, selection: { id: selectedCorrection.ref, rev: selectedCorrection.rev } });
          disclose = false;
          await expect(send()).rejects.toThrow();
          expect(reopened.model.requests).toHaveLength(0);
          disclose = true;
          await send();
          const answer = reopened.model.requests[1].messages.findLast(m => m.role === "toolResult");
          expect(answer).toMatchObject({ isError: false });
          expect(JSON.stringify(answer)).toContain(selectedCorrection.rev);
          expect(JSON.stringify(answer)).not.toContain(output);
          expect(JSON.stringify(answer)).not.toContain(request.run);
          if (standing) {
            await reopened.app.writes.run(db => {
              db.run("UPDATE turn_run SET trace_run=? WHERE user=? AND id=?", [crypto.randomUUID(), OWNER, run.id]);
            });
            await expect(page(reopened, true)).rejects.toMatchObject({ status: 404 });
            await reopened.app.writes.run(db => {
              db.run("UPDATE turn_run SET trace_run=? WHERE user=? AND id=?", [request.run, OWNER, run.id]);
            });
          }
        }
        const prior = decision;
        decision = digest("other");
        expect(installed.status(scope)).toBeUndefined();
        if (history) await expect(page(reopened, true)).rejects.toMatchObject({ status: 404 });
        decision = prior;
        expect(installed.status(scope)).toBe(state);
        if (history) {
          reopened.lane.changed({ kind: "message-edited", chat, message: "reply", hidden: true,
            shown: { date: 2, hash: textHash(standing ? output : "quay") } });
          await reopened.lane.settled();
          await expect(page(reopened)).rejects.toMatchObject({ status: 404 });
          await expect(page(reopened, true)).rejects.toMatchObject({ status: 404 });
          await reopened.app.writes.run(db => {
            db.run("UPDATE turn_run SET reply=? WHERE user=? AND id=?", ["C", OWNER, run.id]);
          });
          expect(installed.status(scope)).toBeUndefined();
        }
        permission.abort();
        expect(installed.status(scope)).toBeUndefined();
      }
    } finally { await reopened.app.close(); }
  } finally {
    waiting.open();
    await first.app.close();
  }
});
