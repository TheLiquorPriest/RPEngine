// §5.revisions. The app and Harness own the lane, page, operation and seat.
// The disposable writer holds the submission and templates before the tool runs.
import { afterEach, expect, spyOn, test } from "bun:test";
import { lstat, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Worker } from "node:worker_threads";
import type { ApiRoutes } from "../../src/shared/api";
import { initializeWriter } from "rp-harness";
import type { JobView, HostTool, JsonObject, Ref, ToolAdmission, TrustedRunScope } from "rp-harness/contract";
import { gate, rigModels, scriptedModel, type Gate } from "rp-harness/testing/rig";
import { LIVE_JOBS, problemsOf, type RouteReply } from "../../src/app";
import type { talkRoutes } from "../../src/turn/talk-routes";
import type { App } from "../../src/app";
import type { CallAuth } from "../../src/app/routes";
import { replyProblems } from "../app/call";
import { insertPageToken, observePageIssues } from "../../src/app/auth";
import { storeStamp } from "../../src/app/retained-backup";
import { admitBackup, retainedDurable } from "../../src/turn/retention";
import { takeFolderLock } from "../../src/app/data-folder";
import { assistantRetention, createRetainedThread, createdRetention, prepareRetainedOwner, type CreatedControl } from "../../src/turn/retention-creator";
import { assistantWork } from "../../src/turn/work";
import type { IssuedTask, TaskSelection } from "../../src/turn/work/issuance";
import { SecretsFile } from "../../src/app/secrets";
import { compose } from "../../src/app/compose";
import { hashJson } from "../../src/shared/hash";
import { FIRST_REALITY } from "../../src/store/types";
import { inventedWorld } from "../store/fixtures";
import { deskResolution, deskTarget } from "../../src/turn/authority/producer";
import type { Admission, DeskGrant, LaneAuthority, Original, ProducerCall, RunnerRequest, TalkRead, TalkReceipt, Unit } from "../../src/turn/authority";
import { retainedBackup, retainedLink, retainedSources } from "../../src/app/retained";
import type { DeskIssuer } from "../../src/turn/authority/desk";
import { originalAuthority, type AssistantParent } from "../../src/turn/authority/original";
import { retentionAuthority, type EnrollmentOwner, type OriginalTalk, type ReadBinding, type ReadTemplate } from "../../src/turn/authority/enrollment";
import { isRecord } from "../../src/shared/json";
import { createClient, webConnector } from "../../src/ui/client";
import { browserDeps } from "../../src/ui/roads";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { AppContext, type Route, type UiApp } from "../../src/ui/app";
import { PageFor } from "../../src/ui/frame";
import { createStore } from "../../src/ui/store";
import { createUiSettings, UiSettingsContext } from "../../src/ui/ui-settings";
import { storedTokens } from "../../src/ui/web";
import { createSessions } from "../../src/ui/web-signin";
import { settle } from "../ui/asking";
import { openPage, PageEvent } from "../ui/kept/dom";
import { button, until } from "../ui/kept/play/mount";
import { watchChat } from "../../src/ui/live-watch";
import type { BoardRow } from "../../src/shared/board";
import type { BoardWatch } from "../../src/ui/board/watch";
import { readBoardReader } from "../../src/ui/board/reader";
import { commandSource } from "../../src/ui/board/command-source";
import { menuOf } from "../../src/ui/board/command-menu";
import { dispatch } from "../../src/ui/board/command-wire";
import { steerCall } from "../../src/ui/board/command-client";
import { bindCorrection, type CorrectionHold } from "../../src/turn/correction-reader";
import { EvidenceService } from "../../src/turn/evidence";
import { digest, same } from "../../src/turn/evidence/scope";
import type { Turns } from "../../src/turn/lane";
import type { RetentionAuthority, RetentionConnect, RetentionControl } from "../../src/turn/retention-install";
import type { RetentionOwner } from "../../src/turn/retention-issuer";
import { oneUser, signInTo } from "../../src/app/commands/sign-in";
import { loadConfig } from "../../src/app/config";
import { bearer, cliIo, LUMIVERSE, makeBed, OWNER, type Bed } from "../app/helpers";

const beds: Bed[] = [];
afterEach(async () => { for (const bed of beds.splice(0)) await bed.remove(); });
const signal = new AbortController().signal;
const chat = "port", session = "talk-ship", attempt = "one", store = "bay", writer = "dock";
const ref = (space: string, id: string): Ref => ({ space, kind: "record", id, rev: "1", digest: digest(id) });
const agent = { id: "assistant-1", definition: "assistant" };
const account = { scope: { host: "rpe", user: OWNER, generation: "first", principal: "reader",
  grant: ref("sea", "owner") }, revision: "first", stores: 1 };
const stock: ReadTemplate = { id: "steps", family: "todo",
  call: { name: "todo", tier: "read", from: "rph", args: { items: [] } } };
const tool = { name: "correction_preview", family: "revisions" };
const catalog = "fleet";

// The unmounted Work domain cannot authorize a call in these page fixtures.
const work: RetentionAuthority["work"] = current => ({
  authorize: async () => ({ allowed: false, reason: "forbidden" }),
  resolveRecipient: async () => ({ resolved: false, reason: "unknown" }),
  checkBasis: (s, basis) => current()!.evidence.validate(s, basis),
  record: (s, event) => current()!.evidence.publish(s, event),
});

function authorityInputs(owner: RetentionOwner, turns: () => Turns | undefined, policy: () => boolean): Omit<EnrollmentOwner, "retain"> {
  return {
    owner, turns,
    limits: () => ({ rows: 50, bytes: 65536, scan: 120, preview: 64, chunk: 100, nodes: 1000, depth: 30,
      documentBytes: 262144, pieces: 8, observers: 3, graph: 12, inputBytes: 4096, minCheckMs: 5, maxCheckMs: 10, retryMs: 20 }),
    registry: () => ({ rev: "list", actions: policy() ? ["post"] : [], roles: [], predicates: [] }),
    hold: async () => undefined, recover: async () => "unresolved",
    work,
  };
}

type Desk = {
  reverse?: { key: TalkReceipt; seq: string; edit: string };
  previous?: DeskGrant["previous"];
  missingProof?: boolean; changed?: boolean; withoutUnit?: boolean; deniedUnit?: boolean;
};
async function existingThread(desk?: Desk) {
  const bed = await makeBed();
  beds.push(bed);
  const config = { lumiverse: { url: null, user: OWNER } };
  const offline: Parameters<typeof compose>[0] = { resumeOnStart: false, fetch: async () => { throw Error("offline"); } };
  const seed = compose(offline);
  const initial = await bed.open({ areas: seed.areas, config });
  const base = seed.turns()!;
  const folder = await base.chats.place(OWNER, chat, { character: null, chat: { name: chat } });
  await initial.writes.run(db => {
    const doc = inventedWorld();
    if (desk) base.store.user(OWNER).putWorld(hashJson(doc), doc);
    base.store.user(OWNER).createChat(desk ? { id: chat, world: doc.id, revision: hashJson(doc) } : { id: chat });
    db.run("INSERT INTO talk VALUES(?,?,?,1)", [OWNER, session, chat]);
  });
  await base.harness.sessions.opensWith({ user: OWNER, chat, session }, chat);
  return { bed, initial, base, folder, config, offline };
}

async function fixture(preview = false, production = false, page?: "chat" | "chatless", held?: Gate, desk?: Desk) {
  const { bed, initial, base, folder, config, offline } = await existingThread(desk);
  const alone = new Map<string, { dev: bigint; ino: bigint }>();
  async function reserve(lane: Turns, id: string) {
    const file = await lane.env.durable!.file({ user: OWNER, session: id });
    await mkdir(dirname(file), { recursive: true });
    expect((await lane.harness.sessions.copyStore({ user: OWNER, chat }, file)).copied).toBeTrue();
    const { dev, ino } = await lstat(file, { bigint: true });
    alone.set(id, { dev, ino });
  }
  if (page === "chatless") await reserve(base, "catalog");
  await initial.close();
  const { dev, ino } = await lstat(join(bed.paths.files, "chats", folder.character, folder.chat, "rph.sqlite"), { bigint: true });
  if (!production || preview || desk) {
    const dir = join(bed.paths.files, ".agents", "assistant");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "tools.yml"), desk ? 'tools:\n  gm_time: "held"\n  gm_edit_undo: "held"\n' : 'tools:\n  todo: "held"\n  correction_preview: "held"\n');
  }
  let placed = false, conversation: number | undefined, task: number | undefined;
  const bindings: ReadBinding[] = [];
  const presses = new Map<string, Original>();
  const selections: boolean[] = [];
  const created = "talk-coast";
  let issued = false, control: RetentionControl | undefined;
  const owner: RetentionOwner = {
    current: () => ({ ...account, revision: issued ? "joined" : "first", stores: 1 + alone.size }), opened() {}, refresh() {}, refreshed() {}, async close() {},
    async resolve(location) {
      const id = location.session ?? (preview ? catalog : session);
      const file = location.chat === chat && !location.session ? { dev, ino } : alone.get(id);
      if (!file) return;
      const isCatalog = preview || id === "catalog";
      return { file, origin: isCatalog ? { kind: "catalog" } : { kind: "talk", opened: 1 }, history: [], catalog: isCatalog,
        writer: {
          current: () => ({ user: OWNER, chat: location.chat, session: id, store: location.session ?? store, writer, generation: account.scope.generation, attempt }),
          check(key) {
            if (!placed || key.kind !== "generation" || key.conversation <= 0 || key.task <= 0) return "unknown";
            conversation ??= key.conversation;
            if (key.conversation !== conversation) return "unknown";
            if (!task || state.follow && key.task !== task) { task = key.task; state.follow = false; }
            return task === key.task ? "owned" : "unknown";
          },
          interrupted: run => state.interrupted === run,
        },
        async aliases() {
          const items = preview ? [{ session, origin: { kind: "talk" as const, opened: 1 } }] : page === "chat" && issued ? [{ session: created, origin: { kind: "talk" as const, opened: 1 } }] : [];
          return { items, done: true };
        },
        async pending() { return { items: [], done: true }; },
      };
    },
  };
  const state: { missing: boolean; revoked: boolean; follow: boolean; releases: number; registered: boolean;
    policy: boolean; conflict: boolean; interrupted: string; change(original: OriginalTalk): void; intervene(): void; visible: boolean; version: string;
    role?: string; projection?: { rows?: number; bytes?: number; version?: string; source?: Ref };
    causal: "current" | "unknown" | "changed"; afterBind(): Promise<void> } = {
    missing: false, revoked: false, follow: false, releases: 0, registered: true, policy: true, conflict: false, interrupted: "",
    change: (_original: OriginalTalk) => {}, intervene: () => {}, visible: true, version: "visible",
    causal: "current", afterBind: async () => {} };
  let scope: TrustedRunScope, saved: OriginalTalk | undefined, issuer: RetentionAuthority;
  const first: { call: string; args: JsonObject; id?: string } = desk ? { call: "gm_time", args: { control: "pause", to: true } } : production && !preview ? { call: "tool_search", args: { guide: "todo" } }
    : preview ? { call: tool.name, id: "preview", args: { ref: "log", rev: "1" } } : { call: "todo", args: { items: [] } };
  const next: JsonObject = {};
  const finish = { pieces: [...(held ? [{ hold: held }] : []), { text: "B" }] };
  const continuation = () => ({ pieces: [{ call: tool.name, args: next, id: "continuation" }] });
  const waiting = gate();
  const model = scriptedModel(desk ? [{ pieces: [first] }] : preview ? [{ pieces: [first] }, finish, continuation, finish] : page ? [
    { pieces: [{ text: "A" }] }, { pieces: [{ hold: waiting }, { text: "B" }] }, { pieces: [{ text: "C" }] },
  ] : [{ pieces: [first] }, finish],
    { contextWindow: 128_000, maxTokens: 4000 });
  let turns: Turns | undefined;
  let installation: RetentionControl;
  let pageScope: TrustedRunScope;
  let pageAuth: CallAuth;
  let mountedApp: App;
  const received: ReturnType<NonNullable<LaneAuthority["correction"]>>[] = [];
  function basis(who: TrustedRunScope) {
    const { path } = who;
    const read = { scope: path, query: ref(path.space, "query"), collection: ref(path.space, "collection"),
      visibility: ref(path.space, "visibility") };
    return { scope: path, sources: [], contracts: [], reads: preview ? [read] : [] };
  }
  const witness = (r: Ref) => ["query", "collection", "visibility"].some(id => same(r, ref(scope.path.space, id)));
  function records(who: TrustedRunScope, recipient: string) {
    const app = mountedApp;
    return new EvidenceService({
      db: app.db, writes: app.writes, scope: who, recipient, store, now: () => 1, rows: 50, bytes: 65536,
      authorize: (db, s) => db === app.db && same(s, who) && !state.revoked,
      visible: (db, s, to, item) => db === app.db && same(s, who) && to === recipient && state.visible
        && item.space === who.path.space && (["log", "note"].includes(item.id) || witness(item)),
      external: (_, r) => witness(r) ? state.causal : "unknown",
      provenance: installation.provenance((_, s) => same(s, scope) ? { complete: true, sources: [],
        peers: [{ chat, session, generation: scope.generation, store }] } : undefined),
      attest: () => true, observed: () => false, producer: () => false, intake() { throw Error(); },
    });
  }
  const connect: RetentionConnect = async app => {
    mountedApp = app;
    bindCorrection(app, async request => {
      const { caller, query } = request;
      const source = ref(scope.path.space, "log");
      if (request.chat !== chat || source.id !== query.ref || source.rev !== query.rev) return;
      const isPage = caller.kind === "page";
      const who = isPage ? pageScope : scope;
      const recipient = isPage ? account.scope.principal : agent.id;
      const evidence = records(who, recipient);
      const current: CorrectionHold["current"] = db => {
        if (db !== app.db || state.revoked) return;
        const common = { request, scope: who, store, writer, recipient, source, version: state.version };
        if (caller.kind === "page") {
          if (!same(caller.auth, pageAuth)) return;
          return { ...common, basis: basis(who) };
        }
        if (production) {
          const approved = caller.admission && turns?.authority?.correction?.(caller.admission);
          if (!approved || !same(approved.source, source)) return;
          const { checkpoint, firstInvocation, call } = approved;
          return { ...common, checkpoint, firstInvocation, call, basis: caller.admission.basis };
        }
        const memo = bindings.find(m => m.invocation === caller.admission?.invocation);
        const read = saved?.reads.find(r => r.id === memo?.template);
        if (!saved || !memo || !read?.correction || caller.run !== saved.request.run || !same(read.correction.source, source)) return;
        const { invocation, op, checkpoint } = memo;
        return { ...common, checkpoint, basis: saved.basis, firstInvocation: read.correction.firstInvocation ?? invocation,
          call: { ...read.call, invocation, op } };
      };
      if (caller.kind === "assistant" && caller.admission) {
        received.push(turns?.authority?.correction?.(caller.admission));
        if (production) state.follow = true;
      }
      return { evidence, current, coverage() { state.intervene(); return { active: [], owed: [], unknown: false }; }, release() {} };
    });
    const input: Omit<EnrollmentOwner, "retain"> = {
      owner, turns: () => turns,
      limits: () => ({ rows: 50, bytes: 65536, scan: 120, preview: 64, chunk: 100, nodes: 1000, depth: 30,
        documentBytes: 262144, pieces: 8, observers: 3, graph: 12, inputBytes: 4096, minCheckMs: 5, maxCheckMs: 10, retryMs: 20 }),
      registry: () => ({ rev: "list", actions: desk ? ["gm_time", "gm_edit_undo"] : !production || state.policy ? ["post"] : [],
        roles: state.role ? [state.role] : [], predicates: [] }),
      hold: async () => undefined, recover: async () => "unresolved",
      work: current => ({
        authorize: async () => ({ allowed: false, reason: "forbidden" }),
        resolveRecipient: async () => ({ resolved: false, reason: "unknown" }),
        checkBasis: (s, basis) => current()!.evidence.validate(s, basis),
        record: (s, event) => current()!.evidence.publish(s, event),
      }),
    };
    issuer = production ? originalAuthority(app, {
      ...input,
      correction(db, who, recipient, id, rev) {
        const source = ref(scope.path.space, "log");
        if (db === app.db && same(who, scope) && recipient === agent.id && id === source.id && rev === source.rev
          && state.visible && !state.revoked && state.policy && state.causal === "current") {
          return { source, version: state.version, rows: 50, bytes: 65536, ...state.projection };
        }
      },
      original: async () => state.conflict ? "ambiguous" : undefined,
      live: page ? {
        activation: () => ({ signal: app.builds.stopping, lifetime: "page" }),
        actor({ run, agent, scope }) {
          const { user, chat, session, generation } = scope;
          const id = crypto.randomUUID();
          return {
            member: () => ({ id, kind: "talk", agent, run, scope: { user, chat, session }, generation }),
            observe: () => () => {}, retained: () => undefined,
          };
        },
      } : undefined,
      async thread(auth, selected, stop) {
        expect(auth.user).toBe(OWNER);
        expect(selected).toBe(page === "chat" ? chat : null);
        if (!page || issued || !control || !turns) throw Error("unavailable");
        const lane = turns;
        await control.refresh(async () => {
          stop.throwIfAborted();
          if (page === "chatless") await reserve(lane, created);
          await app.writes.run(db => db.run("INSERT INTO talk VALUES(?,?,?,1)", [OWNER, created, selected]));
          issued = true;
        });
        return { session: created, attempt, store: selected ? store : created };
      },
    }) : retentionAuthority(app, {
      ...input,
      async original(call, op) {
        selections.push(!!call.close);
        const intent = presses.get(op);
        if (!intent || !saved || !same(saved.request.scope, scope)) return;
        return {
          current: () => !state.revoked && state.policy && presses.get(op) === intent ? intent : undefined,
          release() {},
        };
      },
      async retain({ run }) {
        if (state.missing) return;
        const space = scope.path.space;
        const source = ref(space, "log");
        const policy = ref(space, "read");
        const request: RunnerRequest = { scope, root: session, store, writer, run, agent,
          inputDigest: digest([session, run, agent.definition, "bay", null]) };
        const original: OriginalTalk = saved ?? {
          request, policy, registry: "list", account, submission: "entry", checkpoint: "receipt", projection: { rows: 50, bytes: 65536 },
          origin: { attempt, assignment: "ship", session, talk: session, run },
          basis: basis(scope),
          record: { role: "lead", session, parts: [], withdrawn: [], proofs: [source] },
          reads: [structuredClone(stock), { id: "preview", family: tool.family,
            call: { name: tool.name, tier: "read", from: "host", args: { ref: source.id, rev: source.rev } },
            correction: { source, version: "visible" } }],
        };
        state.change(original);
        return {
          current: db => db === app.db && !state.revoked ? { original, bindings } : undefined,
          async bind(binding, stop, live) {
            if (stop.aborted || !live()) return false;
            if (bindings.some(b => b.op === binding.op || b.invocation === binding.invocation || b.template === binding.template)) return false;
            bindings.push(binding);
            saved = original;
            if (preview) state.follow = true;
            await state.afterBind();
            return true;
          },
          visible: (db, who, to, value) => db === app.db && to === agent.id && same(who, scope)
            && (same(value, source) || same(value, policy) || witness(value)),
          external: (db, value) => witness(value) ? state.causal
            : db === app.db && (same(value, source) || state.policy && same(value, policy)) ? "current" : "unknown",
          provenance: () => undefined,
          release() { state.releases++; },
        };
      },
    });
    if (desk) {
      let setup: Admission | undefined;
      const hold: RetentionAuthority["hold"] = async locator => {
        const saved = setup;
        if (!saved || locator.kind !== "producer" || !same(locator.producer, saved.producer)) return;
        const known = [saved.scope.grant, ...saved.basis.contracts, ...saved.basis.sources];
        return {
          current: () => setup === saved && !state.revoked ? saved : undefined,
          external: (_, value) => known.some(r => same(r, value)) ? "current" : "unknown",
          visible: (_, who, to, value) => to === saved.recipient && same(who, saved.scope) && known.some(r => same(r, value)),
          provenance: () => undefined, destination: () => undefined, release() {},
          attest: () => false, observed: () => false, intake() { throw Error("unexpected"); },
        };
      };
      const prepare = async (request: RunnerRequest, origin: OriginalTalk["origin"]) => {
        const t = turns!;
        const { run } = request;
        if (!same(request.scope, scope) || !same(request.agent, agent) || request.store !== store || request.writer !== writer
          || request.inputDigest !== digest([session, run, agent.definition, "bay", null])) return;
        const space = scope.path.space;
        const policy = ref(space, "desk");
        const owner = { user: OWNER, chat, session };
        const declared = (await t.harness.definitions.workflows(owner)).find(row => row.name === "request" && !row.header.contracts)!;
        const file = await t.env.files.readBytes(owner, declared.path, { offset: 0, length: input.limits().documentBytes });
        if (file.status !== "bytes" || file.data.length !== file.size) throw Error("unresolved");
        const workflow = { space, kind: "workflow", id: declared.name, rev: file.hash,
          digest: digest({ path: declared.path, level: declared.level, hash: file.hash }) };
        const proof = ref(space, "empty");
        const basis = { scope: scope.path, sources: [], reads: [], contracts: [workflow, proof] };
        const contracts = t.harness.contracts!;
        const checkpoint = digest(["absent", scope.path, origin]);
        const producer = { store, checkpoint, submission: run, attempt, run };
        const artifact = (action: "resolve" | "rebind", ...args: unknown[]): Admission => ({
          ...request, basis, checkpoint, producer, actor: agent.id, recipient: agent.id, origin,
          registry: input.registry(), limits: input.limits(),
          use: { kind: "artifact", action, target: { space, kind: "artifact-call", id: action,
            rev: scope.generation, digest: digest([action, ...args]) } },
        });
        setup = artifact("resolve", workflow);
        const resolved = await t.authority!.produce(producer, signal, scope => contracts.resolve(scope, workflow));
        if (resolved.status !== "resolved") throw Error(resolved.status);
        const selection = { work: origin, workflow, contractDigest: resolved.digest, basis, state: "empty", proof, comparison: proof } satisfies Parameters<typeof contracts.rebind>[3];
        setup = artifact("rebind", run, null, selection);
        const book = await t.authority!.produce(producer, signal, scope => contracts.rebind(scope, run, null, selection));
        setup = undefined;
        if (!book.ok) throw Error(book.status);
        return { bindingRev: book.bindingRev, basis, policy, checkpoint, space };
      };
      if (production) {
        const issued: DeskIssuer = {
          async select(request, work, stop) {
            const ready = await prepare(request, work);
            const operation = this.current(app.db, request, desk.reverse ? "undo" : "pause");
            if (!ready || !operation || stop.aborted) return;
            const { basis, bindingRev, policy } = ready;
            const stamp = turns!.store.user(OWNER).undoStamp(chat);
            return { operation, version: desk.reverse ? "undo" : "pause", basis, stamp, reality: FIRST_REALITY,
              previous: desk.reverse && { key: desk.reverse.key, seq: desk.reverse.seq },
              approval: { bindingRev, resources: [chat], pinned: [policy], checks: [
                { status: "satisfied", bindingRev, expected: [policy], action: operation.name, work, source: policy,
                  checkedAt: 1, owner: scope.principal, fixers: [], missing: [] },
              ] } };
          },
          current(db, request, version): DeskGrant["operation"] | undefined {
            if (db !== app.db || state.revoked || !state.policy || !same(request.scope, scope)
              || request.inputDigest !== digest([session, request.run, agent.definition, "bay", null])) return;
            if (version === "pause") return { name: "gm_time", args: { control: "pause", to: !desk.changed } };
            if (version === "undo" && desk.reverse) return { name: "gm_edit_undo", args: { edit: desk.reverse.edit } };
          },
        };
        issuer = originalAuthority(app, { ...input, hold, desk: issued });
        if (desk.withoutUnit) {
          const enroll = issuer.enroll!;
          issuer.enroll = async (...args) => {
            const held = await enroll(...args);
            if (held) return { ...held, unit(db, op, index) {
              if (held.unit?.(db, op, index)) desk.deniedUnit = true;
              return undefined;
            } };
          };
        }
        return { owner, authority: issuer };
      }
      issuer.hold = hold;
      issuer.enroll = async request => {
        const t = turns!;
        const { run } = request;
        const origin = { attempt, assignment: run, session, talk: session, run };
        const ready = await prepare(request, origin);
        if (!ready) return;
        const { basis, bindingRev, policy, checkpoint, space } = ready;
        const grants = [...basis.contracts, policy];
        const ownerKey = digest([digest([scope.host, OWNER, chat, space]), scope.principal]);
        const units = new Map<string, Unit>();
        const plans = new Map<string, { selected: ProducerCall; grant: DeskGrant; target: Ref }>();
        const known = (value: Ref) => grants.some(r => same(r, value)) || [...plans.values()].some(p => same(p.target, value));
        return {
          current: () => state.revoked ? undefined : { request, origin, basis, checkpoint, submission: run,
            record: { role: "lead", session, parts: [], withdrawn: [], proofs: grants } },
          approved(_, call) {
            if (call.parent || !state.policy) return;
            const previous = desk.previous;
            const name = previous ? "gm_edit_undo" : "gm_time";
            const args: JsonObject = previous ? { edit: previous.receipt.undoGroup! } : { control: "pause", to: true };
            if (!plans.has(call.op)) {
              if (call.name !== name || !same(call.args, args) || [...plans.values()].some(p => p.selected.name === name)) return;
              const stamp = t.store.user(OWNER).undoStamp(chat);
              const selection = { operation: { name, args }, chat, stamp, reality: FIRST_REALITY, policy, checkpoint, previous };
              const target = deskTarget(space, call, selection);
              const pinned = [policy, target];
              const grant: DeskGrant = { ...selection,
                approval: { bindingRev, pinned, resources: [chat], checks: [{ action: name, bindingRev, work: origin, expected: pinned,
                  owner: scope.principal, fixers: [], source: policy, missing: [], status: "satisfied", checkedAt: 1 }] } };
              plans.set(call.op, { selected: structuredClone(call), grant, target });
            }
            const { selected, grant, target } = plans.get(call.op)!;
            if (!same(selected, call)) return;
            state.follow = true;
            return { call: selected, desk: grant, plan: { approvals: [policy], units: [
              { kind: selected.name, action: selected.name, target, bindingRev, local: false, resolved: deskResolution(grant) },
            ] } };
          },
          visible: (_, who, to, value) => same(who, scope) && to === agent.id && known(value),
          external: (_, value) => known(value) ? "current" : "unknown",
          unit(db, op, index) {
            if (index !== 0 || !db.query("SELECT 1 FROM effect_intent WHERE user=? AND owner=? AND op=? AND idx=?")
              .get(OWNER, ownerKey, op, index)) return;
            const unit = structuredClone(units.get(op));
            if (desk.changed && unit?.desk) unit.desk.proof.identity = digest("other");
            return unit;
          },
          provenance(db, who, fact) {
            if (desk.missingProof && fact.table === "effect_receipt" && fact.receipt.state === "committed") return;
            if (!db.inTransaction || !same(who, scope) || (fact.table !== "effect_intent" && fact.table !== "effect_receipt")
              || !(plans.has(fact.value.intent.op) || same(fact.value, desk.previous?.request))) return;
            if (fact.table === "effect_intent") {
              if (!fact.deskUnit || !same(fact.deskUnit.request, fact.value)) return;
              units.set(fact.value.intent.op, structuredClone(fact.deskUnit));
            }
            return { complete: true, peers: [{ chat, session, store, generation: scope.generation }], sources: [{ chat, kind: "session", item: session }] };
          },
          destination(db, intent) {
            const plan = plans.get(intent.op);
            if (!plan) return;
            const { target, selected } = plan;
            const rows = db.query<{ id: number }, [string, string, string]>(
              "SELECT change AS id FROM talk_change WHERE user=? AND talk=? AND invocation=? ORDER BY change LIMIT 3"
            ).all(OWNER, session, selected.invocation);
            const changes = t.store.user(OWNER).checkedMembers(rows.map(r => r.id));
            if (changes?.length === 2 && changes.every(c => c.chat === chat && c.applied)) return target;
          },
          delivery: () => !state.revoked, release() {},
        };
      };
    }
    return { owner, authority: issuer, installed(value) { installation = control = value; } };
  };
  const open = async () => {
    const composition = compose({ ...offline, retention: connect,
      harness: { models: { models: () => rigModels([model]), agentModel: async () => model.agentModel("off") } } });
    const app = await bed.open({ areas: composition.areas, config });
    turns = composition.turns()!;
    const lane = turns.authority!;
    const authority = turns.env.authority!;
    const port = authority.producer!;
    if (production && desk) {
      const authorize = port.authorize.bind(port);
      spyOn(port, "authorize").mockImplementation(async (call, admission, proof) => {
        const plan = await authorize(call, admission, proof);
        // The next generation can acknowledge a refused tool as well.
        state.follow = true;
        return plan;
      });
    }
    const tools = turns.env.tools!;
    const all = tools.all.bind(tools);
    if (!production && !desk) spyOn(tools, "all").mockImplementation(async at => (await all(at)).filter(t => state.registered || t.name !== tool.name));
    const reader = app.hooks.assistant.correctionPreview!()!;
    const reads = spyOn(reader, "read");
    const token = await app.auth.mintSession("web shell");
    const auth = app.auth.answer("page", token.token, "tcp")!;
    const completions: Promise<void>[] = [];
    const receipts: string[] = [];
    if (page || preview && production) {
      const post = lane.post.bind(lane);
      spyOn(lane, "post").mockImplementation((who, id, text, sink, stop, stored, read) => {
        if (!preview) expect(read).toBeUndefined();
        const result = post(who, id, text, sink, stop, () => {
          receipts.push(id);
          placed = true;
          task = undefined;
          stored?.();
        }, read);
        completions.push(result);
        return result;
      });
    }
    return { app, lane, authority, port, received, reads, auth, turns, harness: turns.harness, issuer, completions, receipts };
  };
  const firstOpen = await open();
  const { app, lane, auth } = firstOpen;
  scope = await lane.read(auth, { kind: "talk", operation: "talk-page", id: session, session, chat, depth: "summary" },
    signal, async scope => structuredClone(scope));
  pageAuth = auth;
  if (preview) pageScope = await lane.read(auth, { kind: "talks", operation: "talk-heads", id: chat, chat, depth: "summary" },
    signal, async scope => structuredClone(scope));
  const source = ref(scope.path.space, "log");
  const path = "/api/v1/chats/:chat/evidence/:id/impact";
  async function impactPage(after?: string, rev = source.rev) {
    const route = app.routes.fix().get(path)!.get("GET")!.route;
    if (!("handle" in route)) throw Error();
    const reply: unknown = await route.handle({ auth, user: OWNER, params: { id: source.id, chat }, query: { rev, after },
      signal, body: undefined });
    expect(replyProblems(app, "GET " + path, reply)).toEqual([]);
    if (!isRecord(reply) || !Array.isArray(reply.items)) throw Error();
    return reply;
  }
  if (preview) {
    const e = records(scope, agent.id);
    const audience = [agent.id, account.scope.principal];
    const producer = { assignment: "voyage", session, attempt };
    const note = ref(source.space, "note");
    await app.writes.run(db => {
      for (const item of [source, note]) e.append(db, { origin: item.digest, author: "captain", producer, audience,
        material: { source: item, mode: "reference", unit: "utf16", size: 3 }, fields: [],
        type: item === source ? "release" : "note",
        basis: { scope: scope.path, sources: [], reads: [], contracts: [] } }, null);
      e.link(db, { from: source, to: note, audience, producer, id: "derived", relation: "use", strength: "direct" });
    });
  }
  const send = (message = "bay", read?: TalkRead, caller = auth) => lane.post(caller, session, message, {
    progress() {}, content() {}, finish() {}, error(e) {
      if (!held || e.code !== "closed") throw Error(JSON.stringify(e));
    },
  }, signal, () => { placed = true; task = undefined; }, read);
  const resume = () => issuer.enroll!(structuredClone(saved!.request), signal);
  async function reopen() {
    await mountedApp.close();
    turns = undefined;
    return open();
  }
  return { ...firstOpen, model, bindings, scope, state, send, resume, reopen, presses, selections, waiting, page: impactPage, next, source };
}

test("the installed writer holds the original Assistant grant across the real stock task and re-entry", async () => {
  const { state, send, resume, port, model, bindings, reopen } = await fixture();
  const authorize = port.authorize.bind(port);
  const calls: ProducerCall[] = [];
  spyOn(port, "authorize").mockImplementation(async (call, admission) => {
    const plan = await authorize(call, admission);
    if (plan) {
      calls.push(structuredClone(call));
      if (admission) state.follow = true;
    }
    return plan;
  });
  await send();
  expect(model.requests).toHaveLength(2);
  expect(calls).toHaveLength(2);
  expect(calls[0]).toEqual(calls[1]);
  expect(bindings).toHaveLength(1);
  const [memo] = bindings;
  expect(memo.op).toBe(calls[0].op);
  expect(memo.invocation).toBe(calls[0].invocation);
  const { app } = await reopen();
  state.registered = false;
  expect(await resume()).toBeUndefined();
  state.registered = true;
  bindings.push({ ...memo, template: "preview" });
  expect(await resume()).toBeUndefined();
  bindings.pop();
  const hold = await resume();
  const live = () => hold?.current(app.db)?.authorization === memo.authorization;
  expect(live()).toBeTrue();
  expect(await hold?.prepareRead?.(calls[0], memo.checkpoint, true, live)).toBeTrue();
  expect(await hold?.prepareRead?.(calls[0], "moved", true, live)).toBeFalse();
  expect(await hold?.prepareRead?.({ ...calls[0], op: "other" }, memo.checkpoint, false, live)).toBeFalse();
  expect(await hold?.prepareRead?.({ ...calls[0], invocation: "other" }, memo.checkpoint, false, live)).toBeFalse();
  expect(await hold?.prepareRead?.({ ...calls[0], args: {} }, memo.checkpoint, false, live)).toBeFalse();
  state.revoked = true;
  expect(hold?.approved?.(app.db, calls[0])).toBeUndefined();
  expect(await hold?.prepareRead?.(calls[0], memo.checkpoint, true, live)).toBeFalse();
  expect(await resume()).toBeUndefined();
  hold?.release();
  expect(port.capture()).toBeUndefined();
});

test.each(["current", "revoked", "forced"])("normal shutdown rechecks the enrolled read before parking (%s)", async mode => {
  const held = gate();
  const { app, state, model, send, resume, bindings, received } = await fixture(true, false, undefined, held);
  const post = send();
  try {
    await Promise.race([model.received(2), post.then(() => { throw Error("ended"); })]);
    expect(received).toHaveLength(1);
    expect(bindings).toHaveLength(1);
    app.builds.stopping.addEventListener("abort", () => {
      if (mode === "revoked") state.policy = false;
      if (mode === "forced") app.builds.close();
    }, { once: true });
    const closing = app.close();
    const [result, end, late] = await Promise.allSettled([post, closing, resume()]);
    expect(end.status).toBe("fulfilled");
    expect(late).toEqual({ status: "fulfilled", value: undefined });
    if (mode !== "current") expect(result).toMatchObject({ status: "rejected", reason: { message: "forbidden" } });
    else if (result.status === "rejected") throw result.reason;
    expect(state.releases).toBe(1);
    expect(bindings).toHaveLength(1);
    expect(model.requests).toHaveLength(2);
  } finally {
    held.open();
    await Promise.allSettled([post, app.close()]);
  }
});

test("the enrolled Assistant recovers a lost Close only with the retained writer and a new authenticated read", async () => {
  const first = await fixture(true);
  const { presses, selections, state, model, scope } = first;
  await first.send();
  expect(first.received).toHaveLength(1);
  expect(first.bindings).toHaveLength(1);
  const { generation, path: { epoch } } = scope;
  const op = "retire";
  // Issue from the writer's own observation. No field from the page
  // supplies the grant, destination, opening or authority to reissue it.
  const rev = await first.lane.read(first.auth, { kind: "talk", operation: "talk-head", id: session,
    session, chat, depth: "summary" }, signal, async current => {
    expect(current).toEqual(scope);
    const head = await first.harness.talks!.head!(current);
    if ("unavailable" in head) throw Error(head.unavailable);
    return head.rev;
  });
  const original = {
    target: { kind: "talk", id: session, session, chat, generation, rev },
    control: { op, epoch, attempt, expectedRev: rev },
    variant: { kind: "closeTalk", target: { id: session, generation, rev, run: null } },
    close: { scope, writer, store, opened: 1 },
  } satisfies Original;
  presses.set(op, original);
  const selected = { op, epoch, generation, rev };
  function routes({ app, auth }: Pick<typeof first, "app" | "auth">) {
    const table = app.routes.fix();
    const path = "/api/v1/talks/:talk/close";
    const send = table.get(path)?.get("POST")?.route;
    const lookup = table.get(path + "/:op")?.get("GET")?.route;
    if (!send || !("handle" in send) || !lookup || !("handle" in lookup)) throw Error("missing");
    const call = { auth, user: OWNER, signal, body: undefined };
    return {
      close: (query = selected) => send.handle({ ...call, query, params: { talk: session } }),
      receipt: () => lookup.handle({ ...call, query: {}, params: { talk: session, op } }),
    };
  }
  const api = first.harness.talks!;
  let writes = 0;
  first.harness.talks = { ...api, async closeThread(...args) {
    writes++;
    await api.closeThread!(...args);
    throw Error("lost");
  } };
  await expect(routes(first).close()).rejects.toThrow("unavailable");
  expect(writes).toBe(1);
  expect(selections).toEqual([true, false]);
  const next = await first.reopen();
  expect(next.auth.credential?.hash).not.toBe(first.auth.credential?.hash);
  const { close, receipt } = routes(next);
  const restored = next.harness.talks!;
  let reads = 0;
  next.harness.talks = { ...restored, async closeReceipt(...args) {
    reads++;
    return restored.closeReceipt!(...args);
  }, async closeThread(...args) {
    writes++;
    return restored.closeThread!(...args);
  } };
  const result = await receipt();
  expect(result).toMatchObject({ receipt: { op, requested: "closeTalk", target: session, observed: rev, state: "effective" } });
  expect(selections.slice(2)).toEqual([false, false]);
  expect(reads).toBe(1);
  state.revoked = true;
  await expect(receipt()).rejects.toThrow("forbidden");
  state.revoked = false;
  for (const altered of [{ writer: "other" }, { opened: 2 }, { store: "other" },
    { scope: { ...scope, grant: ref(scope.path.space, "other") } }]) {
    presses.set(op, { ...original, close: { ...original.close, ...altered } });
    await expect(receipt()).rejects.toThrow();
    await expect(close()).rejects.toThrow();
  }
  expect(reads).toBe(1);
  presses.clear();
  await expect(receipt()).rejects.toThrow("absent");
  presses.set(op, structuredClone(original));
  await expect(close({ ...selected, rev: "other" })).rejects.toThrow("stale");
  // Withdraw only after Harness has returned the receipt, while the
  // refreshed head is in flight. Neither result may escape the lost hold.
  const installed = next.harness.talks;
  let heads = 0;
  next.harness.talks = { ...installed, async head(...args) {
    const head = await restored.head!(...args);
    if (++heads === 2) state.revoked = true;
    return head;
  } };
  await expect(close()).rejects.toThrow("stale");
  expect(heads).toBe(2);
  state.revoked = false;
  next.harness.talks = installed;
  const [a, b] = await Promise.all([close(), close()]);
  expect(a).toMatchObject({ talk: { id: session, state: "closed" } });
  if (!result || typeof result !== "object") throw Error("missing");
  expect(a).toMatchObject(result);
  expect(b).toEqual(a);
  expect(await receipt()).toEqual(result);
  expect(writes).toBe(1);
  expect(model.requests).toHaveLength(2);
  expect(first.bindings).toHaveLength(1);
});

test("missing, moved, withdrawn or ambiguous originals refuse the authenticated post before storage", async () => {
  const { state, model, send, bindings } = await fixture();
  state.missing = true;
  await expect(send()).rejects.toThrow();
  state.missing = false;
  await expect(send("other")).rejects.toThrow();
  const invalid: Array<(original: OriginalTalk) => void> = [
    o => { o.origin.attempt = "old"; },
    o => { o.request.writer = "other"; },
    o => { o.request.scope = { ...o.request.scope, chat: "other" }; },
    o => { o.account = { ...account, scope: { ...account.scope, grant: ref("sea", "other") } }; },
    o => { o.request.agent = { ...agent, id: "other" }; },
    o => { o.record.withdrawn = [o.submission]; },
    o => { o.registry = "old"; },
    o => { o.reads = [...o.reads, { ...stock, id: "another" }]; },
    o => { o.reads[0].call.name = "task"; },
    o => { o.reads[0].call.name = "sub"; },
    o => { o.reads[1].correction!.source = ref(o.request.scope.path.space, "other"); },
    o => { o.reads[1].call.gateArgs = {}; },
    o => { o.reads[1].call.requiredRight = "other"; },
  ];
  for (const change of invalid) {
    state.change = change;
    await expect(send()).rejects.toThrow();
  }
  state.change = () => {};
  state.registered = false;
  await expect(send()).rejects.toThrow();
  expect(model.requests).toHaveLength(0);
  expect(bindings).toHaveLength(0);
  expect(state.releases).toBe(invalid.length + 2);
});

test("a correction selection never enters an unpaired message", async () => {
  const { initial: app } = await existingThread();
  const token = await app.auth.mintSession("web shell");
  const auth = app.auth.answer("page", token.token, "tcp")!;
  const call = pageRoutes({ app, auth });
  await expect(call("POST", "/:talk/messages", session, {}, {
    message: "bay", correction: { id: "log", rev: "1" },
  })).rejects.toThrow("correction_unavailable");
  expect(app.db.query("SELECT run FROM talk_authorization").get()).toBeNull();
  await app.close();
});

test("a scheduled preview rejects premature and substituted reads and a second selection while busy", async () => {
  const held = gate();
  const b = await fixture(true, true, undefined, held);
  const { app, port, received, model, receipts, completions } = b;
  const reader = app.hooks.assistant.correctionPreview!()!;
  const authorize = port.authorize.bind(port);
  const correction = { id: "log", rev: "1" };
  const args = { ref: correction.id, rev: correction.rev };
  const submit = () => pageRoutes(b)("POST", "/:talk/messages", session, {}, { message: "bay", correction });
  let checked = false;
  spyOn(port, "authorize").mockImplementation(async (call, admission, proof) => {
    if (!admission) return authorize(call, admission, proof);
    const caller = { kind: "assistant", scope: { user: OWNER, chat, session }, agent, run: admission.work.run,
      callId: "preview", admission } satisfies Parameters<typeof reader.read>[0];
    const refused = { code: "correction_unavailable" } satisfies Awaited<ReturnType<typeof reader.read>>;
    expect(await reader.read(caller, chat, args, signal)).toEqual(refused);
    const plan = await authorize(call, admission, proof);
    expect(plan).toBeDefined();
    expect(await reader.selected(caller, chat, signal)).toEqual(refused);
    for (const change of [{ approvals: [] }, { invocation: "other" }, { op: "other" }]) {
      expect(await reader.read({ ...caller, admission: { ...admission, ...change } }, chat, args, signal)).toEqual(refused);
    }
    expect(await reader.read(caller, chat, { ...args, rev: "other" }, signal)).toEqual(refused);
    expect(received).toHaveLength(0);
    checked = true;
    return plan;
  });
  try {
    await submit();
    await Promise.race([model.received(2), completions[0].then(() => { throw Error("ended"); })]);
    expect(checked).toBeTrue();
    expect(received).toHaveLength(1);
    await expect(submit()).rejects.toThrow();
    expect(receipts).toEqual([session]);
    expect(app.db.query("SELECT run FROM talk_authorization").all()).toHaveLength(1);
  } finally {
    held.open();
    await completions[0];
  }
});

test("a scheduled host preview receives only the approved source and the original task", async () => {
  const b = await fixture(true, true);
  const { app, auth, lane, source, received, model, scope, reads, page, next, reopen, state } = b;
  const choice = { id: source.id, rev: source.rev };
  const send = (correction: unknown) => pageRoutes(b)("POST", "/:talk/messages", session, {}, { message: "bay", correction });
  for (const change of [{ id: "other" }, { rev: "other" }, { digest: "other" }, { part: "other" }, { space: "other" },
    { source }, { grant: scope.grant }, { invocation: "task" }, { agent }, { proof: source }, { id: "x".repeat(4097) }]) {
    await expect(send({ ...choice, ...change })).rejects.toThrow();
  }
  state.visible = false;
  await expect(send(choice)).rejects.toThrow();
  state.visible = true;
  state.revoked = true;
  await expect(send(choice)).rejects.toThrow();
  state.revoked = false;
  for (const projection of [{ source: { ...source, digest: "other" } }, { source: { ...source, id: "note" } },
    { rows: 0 }, { rows: 51 }, { bytes: 1 }, { bytes: 65537 }, { version: "x".repeat(4097) }]) {
    state.projection = projection;
    await expect(send(choice)).rejects.toThrow();
  }
  state.projection = undefined;
  expect(app.db.query("SELECT run FROM talk_authorization").get()).toBeNull();
  const posted = await send(choice);
  await b.completions.at(-1);
  expect(b.receipts).toEqual([session]);
  const projected = await reads.mock.results[0]?.value;
  expect(projected).toMatchObject({ items: [{ edges: [{ id: "derived", category: "dependent" }] }] });
  expect(received).toHaveLength(1);
  const head = await page();
  if (!isRecord(projected) || typeof projected.next !== "string" || typeof head.next !== "string") throw Error();
  expect(head.items).toEqual(projected.items);
  await expect(page(projected.next)).rejects.toThrow("correction_stale");
  expect((await page(head.next)).items).toMatchObject([{ path: ["derived"] }]);
  expect(model.requests).toHaveLength(2);
  const closed = (app: App, run: string) => {
    const entry = app.db.query<{ original: string; binding: string; state: string }, [string, string]>(
      "SELECT original,binding,state FROM talk_authorization WHERE user=? AND run=?").get(OWNER, run)!;
    expect(entry.state).toBe("closed");
    const binding: ReadBinding = JSON.parse(entry.binding);
    const saved: { original: OriginalTalk } = JSON.parse(entry.original);
    expect(saved.original.reads[0].id).toBe(binding.template);
    expect(saved.original.record.proofs).toEqual([source]);
    return { original: saved.original, key: { session, chat, run, op: binding.op,
      invocation: binding.invocation, checkpoint: binding.checkpoint } };
  };
  const [attempt, selected, query] = reads.mock.calls[0];
  if (attempt.kind !== "assistant" || !attempt.admission || !attempt.run) throw Error();
  expect(posted.talk).toMatchObject({ id: session, chat });
  const { run } = await pageRoutes(b)("GET", "/:talk/work", session);
  expect(run).toBe(attempt.run);
  if (!run) throw Error();
  const { entries, talk, pageGeneration } = await pageRoutes(b)("GET", "/:talk", session);
  const resultEntry = entries.find(e => e.kind === "tool" && e.tool === tool.name);
  if (resultEntry?.kind !== "tool" || !resultEntry.sizes?.answer) throw Error();
  const range = await pageRoutes(b)("GET", "/:talk/entries/:entry/range", session, {
    field: "answer", revision: resultEntry.revision, generation: pageGeneration, epoch: talk.epoch,
    from: 0, to: resultEntry.sizes.answer,
  }, undefined, "", signal, resultEntry.id);
  expect(range.missing).toEqual([]);
  const cursor = range.text?.match(/"next":"([A-Za-z0-9_-]+)"/)?.[1];
  expect(cursor === projected.next).toBeTrue();
  if (!cursor) throw Error();
  const { original: initial, key: memo } = closed(app, attempt.run);
  expect(await lane.receipt!(auth, memo, "verify", signal)).toBeTrue();
  expect(received[0]).toEqual({
    source: ref(scope.path.space, "log"), version: "visible", firstInvocation: memo.invocation, rows: 50, bytes: 65536,
    checkpoint: memo.checkpoint, call: { name: tool.name, tier: "read", from: "host",
      args: { ref: "log", rev: "1" }, invocation: memo.invocation, op: memo.op },
  });
  const answer = model.requests[1].messages.findLast(message => message.role === "toolResult");
  expect(JSON.stringify(answer)).toContain(projected.next);
  expect(answer).toMatchObject({ isError: false });
  expect(JSON.stringify(answer)).not.toMatch(/checkpoint|firstInvocation|digest|collection|recipient/);
  expect(attempt.admission.invocation).toBe(memo.invocation);
  expect(await app.hooks.assistant.correctionPreview!()!.read(attempt, selected, query, signal))
    .toEqual({ code: "correction_unavailable" });
  const continuation = { run, cursor };
  const resumed = await reopen();
  const submit = (correction: unknown, caller = auth) => pageRoutes({ app: resumed.app, auth: caller })(
    "POST", "/:talk/messages", session, {}, { message: "inlet", correction });
  const more = (run: string, cursor: string) => submit({ ...choice, continuation: { run, cursor } });
  expect(await resumed.lane.receipt!(auth, memo, "verify", signal)).toBeTrue();
  await expect(submit({ ...choice, continuation }, resumed.auth)).rejects.toThrow();
  await expect(submit({ ...choice, rev: "other", continuation })).rejects.toThrow();
  const substitution = { ...continuation, firstInvocation: memo.invocation };
  await expect(submit({ ...choice, continuation: substitution })).rejects.toThrow();
  await expect(more(memo.run, projected.next + "A")).rejects.toThrow();
  await expect(more(memo.run, head.next)).rejects.toThrow();
  await expect(more("other", projected.next)).rejects.toThrow();
  state.causal = "unknown";
  await expect(more(memo.run, projected.next)).rejects.toThrow();
  state.causal = "current";
  state.policy = false;
  await expect(more(memo.run, projected.next)).rejects.toThrow();
  state.policy = true;
  state.version = "moved";
  await expect(more(memo.run, projected.next)).rejects.toThrow();
  state.version = "visible";
  state.projection = { rows: 49 };
  await expect(more(run, cursor)).rejects.toThrow();
  state.projection = undefined;
  state.role = "other";
  await expect(more(run, cursor)).rejects.toThrow();
  state.role = undefined;
  expect(model.requests).toHaveLength(2);
  expect(resumed.receipts).toHaveLength(0);
  Object.assign(next, { ref: choice.id, rev: choice.rev, cursor });
  const continued = await submit({ ...choice, continuation });
  await resumed.completions.at(-1);
  expect(resumed.receipts).toEqual([session]);
  const follow = resumed.reads.mock.calls.at(-1)?.[0];
  if (follow?.kind !== "assistant" || !follow.run) throw Error();
  expect(continued.talk).toMatchObject({ id: session, chat });
  expect((await pageRoutes({ app: resumed.app, auth })("GET", "/:talk/work", session)).run).toBe(follow.run);
  const { original, key: second } = closed(resumed.app, follow.run);
  expect(second.run).not.toBe(memo.run);
  expect(second.op).not.toBe(memo.op);
  expect(original.policy).not.toEqual(initial.policy);
  expect(original.submission).not.toBe(initial.submission);
  expect(original.origin.assignment).not.toBe(initial.origin.assignment);
  expect(original.projection?.firstRun).toBe(memo.run);
  expect(original.reads[0].call.args).toEqual({ ref: source.id, rev: source.rev, cursor: projected.next });
  expect(received[1]?.version).toBe(received[0]?.version);
  expect(second.invocation).not.toBe(memo.invocation);
  expect(second.checkpoint).not.toBe(memo.checkpoint);
  expect(received[1]?.firstInvocation).toBe(memo.invocation);
  expect(await resumed.reads.mock.results.at(-1)?.value).toMatchObject({ items: [{ path: ["derived"] }], next: null });
  const result = model.requests[3].messages.findLast(message => message.role === "toolResult");
  expect(result).toMatchObject({ isError: false });
  expect(JSON.stringify(result)).not.toMatch(/checkpoint|firstInvocation|digest|collection|recipient/);
  await expect(more(second.run, projected.next)).rejects.toThrow();
  expect(model.requests).toHaveLength(4);
  const after = await reopen();
  expect(await after.lane.receipt!(auth, memo, "verify", signal)).toBeTrue();
  expect(await after.lane.receipt!(auth, second, "verify", signal)).toBeTrue();
  expect(await after.lane.receipt!(after.auth, memo, "verify", signal)).toBeFalse();
  expect(await after.issuer.enroll!(original.request, signal)).toBeUndefined();
  state.visible = false;
  expect(await after.lane.receipt!(auth, memo, "verify", signal)).toBeFalse();
  expect(await after.lane.receipt!(auth, second, "verify", signal)).toBeFalse();
  state.visible = true;
  expect(await after.lane.receipt!(auth, memo, "withdraw", signal)).toBeTrue();
  expect(await after.lane.receipt!(auth, second, "verify", signal)).toBeFalse();
  await expect(pageRoutes({ app: after.app, auth })("POST", "/:talk/messages", session, {},
    { message: "inlet", correction: { ...choice, continuation } })).rejects.toThrow();
  expect(model.requests).toHaveLength(4);
});

test("a scheduled preview without the authenticated page choice gets no read", async () => {
  const b = await fixture(true, true);
  const { app, reads, received, state, port, model } = b;
  const authorize = port.authorize.bind(port);
  const attempts: unknown[] = [];
  spyOn(port, "authorize").mockImplementation(async (call, admission) => {
    const plan = await authorize(call, admission);
    attempts.push([call.name, plan]);
    state.follow = true;
    return plan;
  });
  await pageRoutes(b)("POST", "/:talk/messages", session, {}, { message: "bay" });
  await b.completions.at(-1);
  expect(attempts).toEqual([[tool.name, undefined]]);
  expect(model.requests[1].messages.findLast(m => m.role === "toolResult")).toMatchObject({ isError: true });
  expect(reads.mock.calls).toHaveLength(0);
  expect(received).toHaveLength(0);
  expect(app.db.query("SELECT run FROM talk_authorization WHERE invocation IS NOT NULL").get()).toBeNull();
});

test("a scheduled preview loses its signed source before disclosure", async () => {
  const b = await fixture(true, true);
  const { state, reads, received, completions, app } = b;
  state.intervene = () => { state.version = "moved"; };
  await pageRoutes(b)("POST", "/:talk/messages", session, {}, { message: "bay", correction: { id: "log", rev: "1" } });
  await expect(completions[0]).rejects.toThrow();
  expect(received[0]?.version).toBe("visible");
  expect(state.version).toBe("moved");
  expect(await reads.mock.results[0]?.value).toEqual({ code: "correction_unavailable" });
  expect(app.db.query("SELECT state FROM talk_authorization WHERE user=?").get(OWNER)).toEqual({ state: "dispatched" });
});

test("a scheduled preview cannot substitute a newer reader version", async () => {
  const { send, state, received, reads, model } = await fixture(true);
  state.version = "moved";
  await send();
  expect(received[0]?.version).toBe("visible");
  expect(await reads.mock.results[0]?.value).toEqual({ code: "correction_unavailable" });
  const answer = model.requests[1].messages.findLast(message => message.role === "toolResult");
  expect(answer).toMatchObject({ isError: true });
  expect(JSON.stringify(answer)).not.toMatch(/derived|checkpoint|digest/);
});

test("a scheduled preview loses the original dispatch when a causal read changes", async () => {
  const { send, state, reads, received } = await fixture(true);
  state.intervene = () => { state.causal = "changed"; };
  await expect(send()).rejects.toThrow();
  expect(received[0]?.version).toBe("visible");
  expect(state.causal).toBe("changed");
  expect(await reads.mock.results[0]?.value).toEqual({ code: "correction_unavailable" });
});

test("the registered page checks causal reads, visibility and reader version through disclosure", async () => {
  const { page, state, app } = await fixture(true);
  const before = () => app.db.query("SELECT total_changes() AS n").get();
  const changes = before();
  const head = await page();
  if (typeof head.next !== "string") throw Error();
  await expect(page(undefined, "other")).rejects.toThrow("correction_unavailable");
  const causes: Array<typeof state.causal> = ["unknown", "changed"];
  for (const cause of causes) {
    state.causal = cause;
    await expect(page()).rejects.toThrow("correction_unavailable");
  }
  state.causal = "current";
  state.version = " ";
  await expect(page()).rejects.toThrow("correction_unavailable");
  state.version = "visible";
  state.visible = false;
  await expect(page()).rejects.toThrow("correction_unavailable");
  state.visible = true;
  state.version = "next";
  await expect(page(head.next)).rejects.toThrow("correction_stale");
  state.intervene = () => { state.revoked = true; };
  await expect(page()).rejects.toThrow("correction_unavailable");
  expect(before()).toEqual(changes);
});

test("only the registered preview under its exact dispatched read can reach the reader", async () => {
  const { authority, lane, state, send, scope, port, bindings } = await fixture();
  const authorize = port.authorize.bind(port);
  let dispatched: ToolAdmission | undefined;
  let checked = false;
  const args = { ref: "log", rev: "1" };
  const call: ProducerCall = { name: tool.name, from: "host", tier: "read", args, op: "lookup", invocation: "query" };
  spyOn(port, "authorize").mockImplementation(async (actual, admission) => {
    const result = await authorize(actual, admission);
    if (!admission || !result) return result;
    const lease = await authority.acquire();
    if (!lease || "root" in lease.origin) throw Error("unavailable");
    try {
      const expected = { units: [], approvals: [ref(scope.path.space, "read"), ref(scope.path.space, "log")] };
      const original: ToolAdmission = { scope, basis: lease.basis, work: lease.origin, invocation: call.invocation, op: call.op,
        intents: [], fences: [], approvals: expected.approvals };
      expect(lane.correction?.(original)).toBeUndefined();
      const changes: Partial<ProducerCall>[] = [
        { op: actual.op }, { invocation: actual.invocation }, { from: "rph" }, { tier: "write" },
        { name: "other" }, { right: "yes" }, { requiredRight: "other" }, { permissions: {} }, { actions: [] },
        { gateArgs: {} }, { args: { ...args, chat: "other" } }, { args: { ...args, into: "other" } },
        { args: { selected: true } }, { args: { ...args, selected: true } },
        { args: { ...args, ref: "other" } }, { args: { ...args, rev: "old" } }, { parent: "other" },
      ];
      for (const change of changes) expect(await authorize({ ...call, ...change })).toBeUndefined();
      expect(await authorize(call, original)).toBeUndefined();
      expect(await authorize(call)).toEqual(expected);
      expect(lane.correction?.(original)).toBeUndefined();
      for (const change of changes) expect(await authorize({ ...call, ...change }, original)).toBeUndefined();
      expect(await authorize(call, { ...original, approvals: [] })).toBeUndefined();
      expect(await authorize(call, original)).toEqual(expected);
      expect(lane.correction?.({ ...original, invocation: "other" })).toBeUndefined();
      expect(lane.correction?.(original)).toEqual({ call, checkpoint: lease.checkpoint, source: expected.approvals[1],
        version: "visible", firstInvocation: call.invocation, rows: 50, bytes: 65536 });
      expect(lease.current()).toBeTrue();
      dispatched = original;
      checked = true;
      state.follow = true;
    } finally { lease.release(); }
    return result;
  });
  await send();
  expect(checked).toBeTrue();
  expect(bindings).toHaveLength(2);
  expect(lane.correction?.(dispatched!)).toBeUndefined();
});

test("the writer rechecks authorization after awaiting the task binding", async () => {
  const { state, send, port, bindings } = await fixture();
  const authorize = port.authorize.bind(port);
  const answers: unknown[] = [];
  state.afterBind = async () => {
    await Promise.resolve();
    state.revoked = true;
  };
  spyOn(port, "authorize").mockImplementation(async (...args) => {
    const answer = await authorize(...args);
    answers.push(answer);
    return answer;
  });
  await expect(send()).rejects.toThrow();
  expect(bindings).toHaveLength(1);
  expect(answers).toEqual([undefined]);
  expect(port.capture()).toBeUndefined();
});

test.each(["registration", "policy"])("a stale %s cannot dispatch the original stock call", async change => {
  const { state, send, port, authority } = await fixture();
  const authorize = port.authorize.bind(port);
  let checked = false;
  spyOn(port, "authorize").mockImplementation(async (call, admission) => {
    if (!admission) return authorize(call);
    const lease = await authority.acquire();
    try {
      if (change === "registration") state.registered = false;
      else state.policy = false;
      expect(await authorize(call, admission)).toBeUndefined();
      state.registered = state.policy = true;
      expect(await authorize(call, admission)).toBeUndefined();
      expect(lease?.current()).toBeFalse();
      checked = true;
    } finally { lease?.release(); }
  });
  await expect(send()).rejects.toThrow();
  expect(checked).toBeTrue();
});

test("issued chat and chatless posts retain traces but lose their original authority on reopen", async () => {
  const bed = await makeBed();
  const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  const config = { lumiverse: { url: null, user: OWNER } };
  const offline = { resumeOnStart: false, fetch: async () => { throw Error("offline"); } } as const;
  const model = scriptedModel([
    { pieces: [{ call: "tool_search", args: { guide: "todo" } }] }, { pieces: [{ text: "B" }] },
    { pieces: [{ text: "B" }] },
  ], { contextWindow: 128_000, maxTokens: 4000 });
  const open = async () => {
    let turns: Turns | undefined;
    let issuer: RetentionAuthority | undefined;
    let physical: RetentionOwner | undefined;
    const retention = createdRetention((app, owner) => {
      physical = owner;
      issuer = originalAuthority(app, authorityInputs(owner, () => turns, () => true));
      return issuer;
    });
    const composition = compose({ ...offline, retention,
      harness: { models: { models: () => rigModels([model]), agentModel: async () => model.agentModel("off") } } });
    const app = await bed.open({ areas: composition.areas, config });
    turns = composition.turns()!;
    return { app, turns, lane: turns.authority!, issuer: issuer!, owner: physical! };
  };
  try {
    const seed = compose(offline);
    const setup = await bed.open({ areas: seed.areas, config });
    const first = seed.turns()!;
    await first.chats.place(OWNER, chat, { character: null, chat: { name: chat } });
    await setup.writes.run(() => first.store.user(OWNER).createChat({ id: chat }));
    const token = await setup.auth.mintSession("web shell");
    const auth = setup.auth.answer("page", token.token, "tcp")!;
    const shared = await createRetainedThread(setup, first, auth, chat);
    const alone = await createRetainedThread(setup, first, auth, null);
    await setup.close();
    const before = await open();
    const { app, lane } = before;
    const send = (session: string, read?: TalkRead) => lane.post(auth, session, "bay", {
      progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify(e)); },
    }, signal, undefined, read);
    await expect(send(alone.session, { kind: "guide", tool: "todo" })).rejects.toThrow();
    expect(app.db.query("SELECT 1 FROM talk_authorization").get()).toBeNull();
    await send(shared.session, { kind: "guide", tool: "todo" });
    await send(alone.session);
    expect(model.requests).toHaveLength(3);
    const rows = app.db.query<{ original: string; run: string; state: string; binding: string | null }, [string]>(
      "SELECT original,run,state,binding FROM talk_authorization WHERE user=? ORDER BY rowid LIMIT 3").all(OWNER);
    expect(rows.map(r => r.state)).toEqual(["closed", "closed"]);
    const runs = rows.map(row => {
      const { original }: { original: OriginalTalk } = JSON.parse(row.original);
      const { request } = original;
      const { session, chat } = request.scope;
      const thread = chat ? shared : alone;
      expect(request.store).toBe(thread.store);
      expect(session).toBe(thread.session);
      expect(original.origin.attempt).toBe(thread.attempt);
      expect(retainedSources(app.db, OWNER, chat, "run", row.run)).toBeTrue();
      return { request, session, chat: chat ?? null, run: row.run };
    });
    const memo: ReadBinding = JSON.parse(rows[0].binding!);
    const key = { run: rows[0].run, op: memo.op, invocation: memo.invocation, checkpoint: memo.checkpoint, session: shared.session, chat };
    expect(await lane.receipt!(auth, key, "verify", signal)).toBeTrue();
    const trace = (host: typeof before, at: typeof runs[number]) => host.lane.read(auth,
      { kind: "run", operation: "trace-page", depth: "summary", session: at.session, chat: at.chat,
        id: at.run, run: at.run, generation: at.request.scope.generation }, signal,
      scope => host.turns.harness.watches.tracePage!({ scope, run: at.run, generation: scope.generation }, {}));
    for (const run of runs) expect((await trace(before, run)).items.length).toBeGreaterThan(0);
    await expect(trace(before, { ...runs[0], session: alone.session, chat: null })).rejects.toThrow();
    expect(retainedBackup(app.db, OWNER)).toBeTrue();
    expect(() => retainedBackup(app.db, "other")).toThrow("forbidden");
    const held = before.owner.current()!;
    await app.close();
    expect(lane.current()).toBeUndefined();
    expect(before.owner.current()).toBeUndefined();
    const after = await open();
    try {
      expect(after.lane.current()).toEqual(held.scope);
      expect(after.owner.current()!.revision).not.toBe(held.revision);
      expect(retainedBackup(after.app.db, OWNER)).toBeTrue();
      for (const run of runs) {
        expect(await after.issuer.enroll!(run.request, signal)).toBeUndefined();
        expect(after.app.db.query("SELECT through FROM trace_projection WHERE user=? AND run=?").get(OWNER, run.run)).toBeTruthy();
      }
      expect(await after.lane.receipt!(auth, key, "verify", signal)).toBeFalse();
      expect(await after.lane.receipt!(auth, key, "withdraw", signal)).toBeFalse();
      await after.app.auth.endSession(auth.credential!.hash);
      await expect(trace(after, runs[0])).rejects.toThrow();
      expect(model.requests).toHaveLength(3);
    } finally { await after.app.close(); }
  } finally {
    try { await bed.remove(); } finally { lock.release(); }
  }
});

test("the authenticated send seals its exact registered read and rechecks it after reopening both writers", async () => {
  const { app, auth, lane, state, send, port, model, reopen } = await fixture(false, true);
  const authorize = port.authorize.bind(port);
  let observed = false;
  spyOn(port, "authorize").mockImplementation(async (call, admission) => {
    expect(await authorize({ ...call, args: { guide: "other" } }, admission)).toBeUndefined();
    expect(await authorize({ ...call, gateArgs: {} }, admission)).toBeUndefined();
    const plan = await authorize(call, admission);
    expect(await authorize(call, admission)).toBeUndefined();
    if (admission && plan) {
      observed = true;
      state.follow = true;
    }
    return plan;
  });
  const message = "bay-sample";
  await expect(send(message, { kind: "guide", tool: "missing_tool" })).rejects.toThrow();
  await expect(send(message, { kind: "correction", chat, selection: { id: "missing", rev: "1" } })).rejects.toThrow();
  expect(app.db.query("SELECT run FROM talk_authorization").get()).toBeNull();
  await send(message, { kind: "guide", tool: "todo" });
  expect(observed).toBeTrue();
  expect(model.requests).toHaveLength(2);
  const saved = app.db.query<{ run: string; original: string; binding: string; state: string }, [string]>(
    "SELECT run,original,binding,state FROM talk_authorization WHERE user=?").get(OWNER)!;
  expect(saved.state).toBe("closed");
  expect(app.db.query<{ detail: string }, [string, string]>(
    "EXPLAIN QUERY PLAN SELECT original FROM talk_authorization WHERE user=? AND run=?"
  ).get(OWNER, saved.run)?.detail).toContain("SEARCH talk_authorization");
  await expect(app.writes.run(db => db.run("UPDATE talk_authorization SET original='{}' WHERE user=?", [OWNER])))
    .rejects.toThrow("conflict");
  expect(saved.original.includes(message)).toBeFalse();
  expect(saved.original.includes(auth.credential!.hash)).toBeFalse();
  const memo: ReadBinding = JSON.parse(saved.binding);
  const key = { run: saved.run, op: memo.op, invocation: memo.invocation, checkpoint: memo.checkpoint, session, chat };
  expect(await lane.receipt!(auth, key, "verify", signal)).toBeTrue();
  expect(retainedLink(app.db, OWNER, "session", session)).toBeTrue();
  expect(retainedSources(app.db, OWNER, chat, "run", saved.run)).toBeTrue();
  expect(retainedBackup(app.db, OWNER)).toBeTrue();
  expect(() => retainedBackup(app.db, "other")).toThrow();
  await expect(app.writes.run(db => {
    db.run("DELETE FROM talk_authorization WHERE user=?", [OWNER]);
    expect(() => retainedBackup(db, OWNER)).toThrow("unavailable");
    throw Error("rollback");
  })).rejects.toThrow("rollback");
  const after = await reopen();
  const prior: { original: OriginalTalk } = JSON.parse(saved.original);
  expect(await after.issuer.enroll!(prior.original.request, signal)).toBeUndefined();
  state.policy = false;
  expect(await after.lane.receipt!(auth, key, "verify", signal)).toBeFalse();
  state.policy = true;
  expect(await after.lane.receipt!(auth, key, "verify", signal)).toBeTrue();
  const rows = await after.lane.read(auth, { kind: "run", operation: "trace-page", depth: "summary", session,
    chat, id: key.run, run: key.run, generation: account.scope.generation }, signal,
  scope => after.harness.watches.tracePage!({ scope, run: key.run, generation: scope.generation }, {}));
  expect(rows.items.length).toBeGreaterThan(0);
  expect(after.app.db.query("SELECT through FROM trace_projection WHERE user=? AND run=?").get(OWNER, key.run)).toBeTruthy();
  for (const change of [{ op: "other" }, { invocation: "other" }, { run: "other" }, { checkpoint: "other" }]) {
    expect(await after.lane.receipt!(auth, { ...key, ...change }, "verify", signal)).toBeFalse();
  }
  const token = await after.app.auth.mintSession("web shell");
  const other = after.app.auth.answer("page", token.token, "tcp")!;
  expect(await after.lane.receipt!(other, key, "verify", signal)).toBeFalse();
  expect(await after.lane.receipt!(auth, key, "withdraw", signal)).toBeTrue();
  expect(await after.lane.receipt!(auth, key, "withdraw", signal)).toBeFalse();
  await expect(after.app.writes.run(db => db.run("UPDATE talk_authorization SET state='closed' WHERE user=?", [OWNER])))
    .rejects.toThrow("conflict");
  expect(await after.lane.receipt!(auth, key, "verify", signal)).toBeFalse();
  expect(model.requests).toHaveLength(2);
});

test("the authenticated writer refuses a lost page between planning and dispatch and a late receipt", async () => {
  const { app, auth, send, port, reopen } = await fixture(false, true);
  const authorize = port.authorize.bind(port);
  let denied = false;
  spyOn(port, "authorize").mockImplementation(async (call, admission) => {
    if (admission) {
      await app.auth.endSession(auth.credential!.hash);
      denied = await authorize(call, admission) === undefined;
      return;
    }
    return authorize(call);
  });
  await expect(send("bay", { kind: "guide", tool: "todo" })).rejects.toThrow();
  expect(denied).toBeTrue();
  const saved = app.db.query<{ run: string; state: string; binding: string }, [string]>(
    "SELECT run,state,binding FROM talk_authorization WHERE user=?").get(OWNER)!;
  expect(saved.state).toBe("bound");
  const memo: ReadBinding = JSON.parse(saved.binding);
  const key = { run: saved.run, op: memo.op, invocation: memo.invocation, checkpoint: memo.checkpoint, session, chat };
  const after = await reopen();
  const token = await after.app.auth.mintSession("web shell");
  const other = after.app.auth.answer("page", token.token, "tcp")!;
  expect(await after.lane.receipt!(other, key, "verify", signal)).toBeFalse();
  await expect(after.lane.receipt!(auth, key, "verify", signal)).rejects.toThrow();
});

function pageRoutes({ app, auth, http }: Pick<Awaited<ReturnType<typeof fixture>>, "app" | "auth"> & {
  http?: string;
}) {
  const routes = app.routes.fix();
  type Paths = ReturnType<typeof talkRoutes>;
  return async function call<M extends "GET" | "POST", S extends string>(method: M, suffix: S, talk: string, query = {}, body?: unknown,
    op = "", stop = signal, entry = "") {
    const path = "/api/v1/talks" + suffix;
    const route = routes.get(path)?.get(method)?.route;
    if (!route || !("handle" in route)) throw Error("missing");
    let sent: unknown;
    if (http !== undefined) {
      const server = app.listening();
      if (!server) throw Error("unavailable");
      const url = new URL(path.replace(":talk", encodeURIComponent(talk)).replace(":op", encodeURIComponent(op)).replace(":entry", encodeURIComponent(entry)), server.loopback);
      for (const [name, value] of Object.entries(query)) url.searchParams.set(name, String(value));
      const headers = { ...bearer(http), "content-type": "application/json" };
      let response = await fetch(url, { method, signal: stop, headers, body: JSON.stringify(body) });
      sent = await response.json();
      if (response.status === 202 && sent && typeof sent === "object" && "answer" in sent) {
        if (typeof sent.answer !== "string") throw Error("missing");
        const answer = server.loopback + "/api/v1/answers/" + encodeURIComponent(sent.answer);
        await server.drained();
        response = await fetch(answer, { headers, signal: stop });
        sent = await response.json();
        expect((await fetch(answer, { headers })).status).toBe(410);
      }
      if (!response.ok && sent && typeof sent === "object" && "error" in sent && typeof sent.error === "string")
        throw Error(sent.error);
      expect(response.status).toBe(route.accepted ? 202 : 200);
    } else {
      if (route.body && problemsOf(route.body, body).length) throw Error("invalid");
      const reply = await route.handle({ params: { talk, op, entry }, query, body, user: OWNER, auth, signal: stop });
      sent = JSON.parse(JSON.stringify(reply));
    }
    type Reply = RouteReply<S extends "" ? Paths[M extends "GET" ? 0 : 1] : Extract<Paths[number], { path: `/api/v1/talks${S}` }>>;
    function valid(value: unknown): value is Reply {
      const problems = replyProblems(app, method + " " + path, value);
      expect(problems).toEqual([]);
      return !problems.length;
    }
    if (!valid(sent)) throw Error("unavailable");
    return sent;
  };
}

// Exercise the saved installation, not a page minted on an earlier lane.
async function installation(bed: Bed) {
  const io = cliIo({ secret: "bay" });
  const token = crypto.randomUUID();
  const user = { id: OWNER, username: "port" };
  const blank = bed.config({ lumiverse: { url: null, user: null } });
  io.fetch = async (url, init) => {
    if (url !== LUMIVERSE + "/api/auth/sign-in/username" || init?.method !== "POST") throw Error("offline");
    return Response.json({ token, user });
  };
  await signInTo(LUMIVERSE, user.username, {}, { paths: bed.paths, config: blank, io, version: "1.0.0", what: "rpe up" },
    oneUser(bed.paths, blank));
  const { lumiverse } = await loadConfig(bed.paths, {});
  expect(lumiverse.user).toBe(OWNER);
  const host = {
    checks: 0, owner: OWNER, onCheck: async () => {},
    async fetch(url: string, init: RequestInit) {
      if (new Headers(init.headers).get("authorization") !== "Bearer " + token) throw Error("offline");
      if (url === LUMIVERSE + "/api/auth/get-session") {
        host.checks++;
        await host.onCheck?.();
        return Response.json({ user: { ...user, id: host.owner } });
      }
      if (url === LUMIVERSE + "/api/v1/chats/another?messages=false")
        return Response.json({ id: "another", user_id: "other", name: "another", metadata: {}, updated_at: bed.clock.now });
      if (url === LUMIVERSE + "/api/v1/chats/" + chat + "?messages=false")
        return Response.json({ id: chat, user_id: OWNER, name: chat, metadata: {}, updated_at: bed.clock.now });
      return Response.json(null, { status: 404 });
    },
  };
  const local = { fetch: host.fetch, open: () => ({ send() {}, close() {} }) };
  async function page(app: Awaited<ReturnType<Bed["open"]>>, listening?: Awaited<ReturnType<App["start"]>>) {
    const server = listening ?? app.listening() ?? await app.start();
    const reply = await fetch(server.loopback + "/api/v1/signin/lumiverse", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: token }),
    });
    expect(reply.status).toBe(200);
    const body: unknown = await reply.json();
    if (!isRecord(body) || typeof body.session !== "string") throw Error("unavailable");
    const auth = app.auth.answer("page", body.session, "tcp")!;
    return { call: pageRoutes({ app, auth, http: body.session }), auth, server, headers: bearer(body.session), token: body.session };
  }
  return { local, config: { lumiverse }, host, page };
}

test("normal Assistant startup preserves unsigned history without enrolling it on upgrade", async () => {
  const bed = await makeBed();
  const { config, local, host, page } = await installation(bed);
  const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  try {
    const model = scriptedModel([{ pieces: [{ text: "B" }] }, { pieces: [{ text: "C" }] }],
      { contextWindow: 128_000, maxTokens: 4000 });
    const first = compose({ ...local,
      harness: { models: { models: () => rigModels([model]), agentModel: async () => model.agentModel("off") } } });
    const app = await bed.open({ areas: first.areas, config });
    const { call, headers: before } = await page(app);
    const turns = first.turns()!;
    const posted = spyOn(turns.harness, "talk");
    const ids: string[] = [];
    const displayed: ApiRoutes["POST /api/v1/talks/:talk/earlier"]["reply"][] = [];
    for (const selected of [chat, null]) {
      const opened = await call("POST", "", "", {}, { chat: selected, message: "bay" });
      ids.push(opened.talk.id);
      await posted.mock.results.at(-1)?.value;
      const read = await call("GET", "/:talk", opened.talk.id);
      expect(read.entries.map(entry => entry.kind)).toEqual(["user", "agent"]);
      const [question, answer] = read.entries;
      if (question?.kind !== "user" || answer?.kind !== "agent") throw Error("missing");
      displayed.push({ kind: "unverified", exchanges: [{ question: question.text, answer: answer.text }] });
      expect(read.source).toBe("recent");
      expect(read.unavailable).toBe("unknown");
    }
    expect(displayed).toEqual([
      { kind: "unverified", exchanges: [{ question: "bay", answer: "B" }] },
      { kind: "unverified", exchanges: [{ question: "bay", answer: "C" }] },
    ]);
    expect(model.requests).toHaveLength(2);
    expect(retainedBackup(app.db, OWNER)).toBeFalse();
    await app.close();
    const checks = host.checks;
    const guarded = compose({ ...local, retention: assistantRetention(() => { throw Error("unexpected"); }) });
    await expect(bed.open({ areas: guarded.areas, config })).rejects.toThrow("unavailable");
    expect(host.checks).toBe(checks);
    const returned = compose(local);
    const next = await bed.open({ areas: returned.areas, config, version: "1.0.1" });
    const fresh = await page(next);
    expect(await next.secrets.read("turn.authority")).toBeNull();
    expect(next.db.query("SELECT 1 FROM retention_owner").get()).toBeNull();
    const lane = returned.turns()!;
    lane.harness.talks = { ...lane.harness.talks! };
    const liveRead = spyOn(lane.harness.talks, "read");
    const restarted = spyOn(lane.harness, "talk");
    const renewed = await fetch(fresh.server.loopback + "/api/v1/signin/session", {
      method: "POST", headers: { ...fresh.headers, "content-type": "application/json" }, body: "{}",
    });
    const token: unknown = await renewed.json();
    if (!isRecord(token) || typeof token.session !== "string") throw Error("missing");
    const localSession = await next.auth.mintSession("web shell");
    for (const headers of [before, bearer(token.session), bearer(localSession.token)]) {
      const response = await fetch(fresh.server.loopback + "/api/v1/talks?chat=none", { headers });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ items: [{ kind: "earlier", selection: null }] });
    }
    const observations = [];
    for (const [index, id] of ids.entries()) {
      const selected = index === 0 ? chat : null;
      const listed = await fresh.call("GET", "", "", { chat: selected ?? "none" });
      const earlier = listed.items[0];
      if (!earlier || !("kind" in earlier) || !earlier.selection) throw Error("missing");
      expect(earlier).toEqual({ kind: "earlier", id, opened: expect.any(Number), chat: selected, selection: expect.any(String) });
      const file = await lane.env.durable!.file(selected ? { user: OWNER, chat: selected } : { user: OWNER, session: id });
      const sample = async () => {
        const { dev, ino, size, ctimeNs } = await lstat(file, { bigint: true });
        return { dev, ino, size, ctimeNs };
      };
      const stored = await sample();
      const choice = { chat: selected, selection: earlier.selection, custody: true };
      const view = () => fresh.call("POST", "/:talk/earlier", id, {}, choice);
      const client = createClient(webConnector(fresh.server.loopback, {
        get: () => fresh.headers.authorization.slice(7), set: () => {},
      }, browserDeps()));
      try {
        client.connect();
        const page = await client.call("GET /api/v1/talks", {}, { query: { chat: selected ?? "none" } });
        expect(page).toEqual(listed);
        const target = page.items[0];
        if (!target || !("kind" in target) || !target.selection) throw Error("missing");
        const result = await client.call("POST /api/v1/talks/:talk/earlier", { talk: target.id },
          { body: { chat: target.chat, selection: target.selection, custody: true } });
        observations.push(result);
        expect(replyProblems(next, "POST /api/v1/talks/:talk/earlier", result)).toEqual([]);
        await expect(client.call("GET /api/v1/talks/:talk", { talk: id }, { singleAttempt: true })).rejects.toMatchObject({ status: 503 });
      } finally { client.close(); }
      expect(await sample()).toEqual(stored);
      const carried = await fetch(fresh.server.loopback + "/api/v1/talks/" + id + "/earlier", {
        method: "POST", headers: { ...before, "content-type": "application/json" }, body: JSON.stringify(choice),
      });
      expect(carried.status).toBe(200);
      expect(await carried.json()).toEqual({ kind: "unavailable" });
      expect(await fresh.call("POST", "/:talk/earlier", ids[1 - index]!, {}, choice)).toEqual({ kind: "unavailable" });
      host.owner = "other";
      expect(await view()).toEqual({ kind: "unavailable" });
      host.owner = OWNER;
      await next.writes.run(db => db.run("UPDATE call SET cut_short=1 WHERE user=? AND chat IS ?", [OWNER, selected]));
      expect(await view()).toEqual({ kind: "unavailable" });
      await next.writes.run(db => db.run("UPDATE call SET cut_short=0 WHERE user=? AND chat IS ?", [OWNER, selected]));
      await next.writes.run(db => db.run("UPDATE talk SET opened=opened+1 WHERE user=? AND id=?", [OWNER, id]));
      expect(await view()).toEqual({ kind: "unavailable" });
      await next.writes.run(db => db.run("UPDATE talk SET opened=opened-1 WHERE user=? AND id=?", [OWNER, id]));
      expect(await sample()).toEqual(stored);
      expect(liveRead).not.toHaveBeenCalled();
      expect(restarted).not.toHaveBeenCalled();
      let moved = false;
      host.onCheck = async () => {
        host.onCheck = async () => {};
        await rename(file, file + ".moved");
        moved = true;
      };
      try {
        expect(await view()).toEqual({ kind: "unavailable" });
        expect(moved).toBeTrue();
      } finally {
        if (moved) await rename(file + ".moved", file);
      }
      expect(next.db.query("SELECT 1 FROM talk WHERE user=? AND id=?").get(OWNER, id)).toBeTruthy();
      const response = await fetch(fresh.server.loopback + "/api/v1/talks/" + id, { headers: fresh.headers });
      expect(response.status).toBe(503);
      await response.arrayBuffer();
      const closed = await fresh.call("POST", "/:talk/close", id);
      expect(closed.talk.state).toBe("closed");
      expect(closed.receipt).toBeUndefined();
    }
    liveRead.mockRestore();
    await next.auth.endSession(fresh.auth.credential!.hash);
    const retired = await fetch(fresh.server.loopback + "/api/v1/talks?chat=none", { headers: fresh.headers });
    expect(retired.ok).toBeFalse();
    await retired.arrayBuffer();
    expect((await next.hooks.assistant.backups!().make()).path).toBeTruthy();
    await next.close();

    // An independent, ordinary open must be excluded even after cancellation
    // has answered the page, until the worker has actually exited.
    const peer = scriptedModel([{ pieces: [{ text: "First reply" }] }, { pieces: [{ text: "Second reply" }] },
      { pieces: [{ text: "Third reply" }] }],
      { contextWindow: 128_000, maxTokens: 4000 });
    const accountSession = crypto.randomUUID();
    const again = compose({ ...local,
      harness: { models: { models: () => rigModels([peer]), agentModel: async () => peer.agentModel("off") } },
      async fetch(url, init) {
        if (url === LUMIVERSE + "/api/auth/sign-in/username" && init.method === "POST") {
          expect(JSON.parse(String(init.body))).toEqual({ username: "port", password: "bay" });
          return Response.json({ token: accountSession, user: { id: OWNER, username: "port" } });
        }
        if (url === LUMIVERSE + "/api/auth/sign-out" && init.method === "POST" &&
            new Headers(init.headers).get("authorization") === "Bearer " + accountSession) return Response.json({});
        return local.fetch(url, init);
      },
    });
    const last = await bed.open({ areas: again.areas, config, version: "1.0.1" });
    const guest = await page(last);
    const item = (await guest.call("GET", "", "", { chat: "none" })).items[0];
    if (!item || !("kind" in item) || !item.selection) throw Error("missing");
    const open = () => again.turns()!.harness.talks!.read({ user: OWNER, session: item.id });
    const view = () => guest.call("POST", "/:talk/earlier", item.id, {}, {
      selection: item.selection, chat: null, custody: true,
    });
    let held = false;
    host.onCheck = async () => {
      host.onCheck = async () => {};
      await expect(open()).rejects.toMatchObject({ code: "seat_held" });
      held = true;
    };
    const overlap = await view();
    expect(held).toBeTrue();
    const revoked = await page(last);
    const choice = (await revoked.call("GET", "", "", { chat: "none" })).items[0];
    if (!choice || !("kind" in choice) || !choice.selection) throw Error("missing");
    expect(choice.selection).not.toBe(item.selection);
    let checksBeforeLogout = 0;
    host.onCheck = async () => {
      if (++checksBeforeLogout === 2) await last.auth.endSession(revoked.auth.credential!.hash);
    };
    expect(await revoked.call("POST", "/:talk/earlier", item.id, {}, {
      selection: choice.selection, chat: null, custody: true,
    })).toEqual({ kind: "unavailable" });
    expect(last.auth.holdOf(revoked.auth.credential!.hash)).toBeFalse();
    let checksBeforeDelivery = 0;
    host.onCheck = async () => {
      if (++checksBeforeDelivery === 2)
        await last.writes.run(db => db.run("UPDATE call SET output=output+1 WHERE user=? AND chat IS NULL", [OWNER]));
    };
    expect(await view()).toEqual({ kind: "unavailable" });
    host.onCheck = async () => {};
    if (checksBeforeDelivery === 2)
      await last.writes.run(db => db.run("UPDATE call SET output=output-1 WHERE user=? AND chat IS NULL", [OWNER]));
    // Run the registered page through the reopened service with its own web
    // account, HTTP transport and live socket. Keep the earlier file closed.
    const harness = again.turns()!.harness;
    const sends = spyOn(harness, "talk");
    bed.clock.now++;
    const sibling = await guest.call("POST", "", "", {}, { chat: null, message: "current" });
    await sends.mock.results.at(-1)?.value;
    const current = sibling.talk.id;
    const inspected = spyOn(again.turns()!.talks.recent!, "inspect");
    const browser = browserDeps();
    const timers = { ...browser.timers, now: last.now };
    const tokens = storedTokens(null);
    const settings = createUiSettings(null);
    let catalogReady = Promise.withResolvers<void>();
    const requested: string[] = [];
    let lists = 0;
    const client = createClient(webConnector(guest.server.loopback, tokens, {
      ...browser, timers, async fetch(url, init) {
        const path = new URL(url).pathname;
        requested.push(init.method + " " + path);
        const reply = await browser.fetch(url, init);
        // Wait for the catalog read after the subscription was acknowledged.
        if (path === "/api/v1/talks" && ++lists === 2) catalogReady.resolve();
        return reply;
      },
    }, settings));
    const sessions = createSessions(guest.server.loopback, tokens, null, { ...browser, timers }, settings, () => client.reconnect());
    const route = createStore<Route>({ page: "assistant", chat: null });
    const shell: UiApp = {
      shell: "web", route, timers, webSession: sessions.lifetime, client,
      keptHost() { throw Error("unexpected"); }, async kept() { throw Error("unexpected"); },
      go(next) { route.set(next); draw(); },
    };
    function draw() {
      render(h(AppContext.Provider, { value: shell, children: h(UiSettingsContext.Provider, { value: settings,
        children: h(PageFor, { route: route.get() }) }) }), document.body);
    }
    const dom = openPage();
    const root = dom.document.body;
    const row = () => root.querySelector(`[data-opening="${item.id}"] button`)!;
    const words = () => root.querySelectorAll("[data-local-history] article p").map(p => p.textContent);
    async function choose() {
      const count = inspected.mock.calls.length;
      await act(() => row().click());
      expect(root.textContent).toContain("Unverified local history");
      expect(root.querySelector("[data-talk-composer]")).toBeNull();
      const check = root.querySelector("[data-local-history] input")!;
      expect(check.checked).toBeFalse();
      check.checked = true;
      await act(() => { check.dispatchEvent(new PageEvent("change")); });
      expect(inspected).toHaveBeenCalledTimes(count);
      await act(() => button(root, "View exchange").click());
      await until("the selected exchange", () => words().length === 2);
      expect(words()).toEqual(["bay", "C"]);
      expect(inspected).toHaveBeenCalledTimes(count + 1);
    }
    const finished = Promise.withResolvers<void>();
    let stop: (() => void) | undefined;
    try {
      await sessions.withAccount("port", "bay");
      expect(sessions.lifetime.get()?.ends).toBeGreaterThan(last.now());
      client.reconnect();
      await until("the web connection", () => client.state.get().phase === "direct");
      await act(draw);
      await catalogReady.promise;
      await until("the earlier opening", () => !!row() && !row().disabled);
      expect(client.subscriptions?.get()).toBe("attached");
      expect(root.querySelectorAll("[data-talks] li").map(li => li.getAttribute("data-talk") ?? li.getAttribute("data-opening")))
        .toEqual([current, item.id]);
      expect(row().textContent).toContain("#2");
      expect(inspected).not.toHaveBeenCalled();
      await choose();
      expect(requested.filter(path => path.includes("/talks/"))).toEqual(["POST /api/v1/talks/" + item.id + "/earlier"]);
      expect(sends).toHaveBeenCalledTimes(1);
      expect(peer.requests).toHaveLength(1);
      expect(last.db.query("SELECT 1 FROM retention_owner").get()).toBeNull();
      expect(await last.secrets.read("turn.authority")).toBeNull();
      stop = client.follow(LIVE_JOBS, {
        reset() {}, refused() { finished.reject(Error("refused")); },
        events(events) {
          if (events.some(e => e.kind === "talk" && e.data.talk === current && e.data.say === "finish")) finished.resolve();
        },
      });
      // Another page continues the other thread while the owner reads.
      await guest.call("POST", "/:talk/messages", current, {}, { message: "second" });
      await sends.mock.results.at(-1)?.value;
      await finished.promise;
      await act(settle);
      expect(words()).toEqual(["bay", "C"]);
      expect(inspected).toHaveBeenCalledTimes(1);
      await act(() => button(root, "Back to threads").click());
      expect(dom.document.activeElement).toBe(row());
      expect(words()).toEqual([]);
      await choose();
      stop();
      await act(() => sessions.signOut());
      expect(words()).toEqual([]);
      expect(sessions.lifetime.get()).toBeNull();
      expect(tokens.get()).toBeNull();
      expect(peer.requests).toHaveLength(2);
      expect(sends).toHaveBeenCalledTimes(2);
      expect(retainedBackup(last.db, OWNER)).toBeFalse();
      await act(() => render(null, document.body));
      lists = 0;
      catalogReady = Promise.withResolvers<void>();
      await sessions.withAccount("port", "bay");
      client.reconnect();
      await until("the new account connection", () => client.state.get().phase === "direct");
      await act(draw);
      await catalogReady.promise;
      const recent = () => root.querySelector(`[data-talk="${current}"] button`);
      await until("the current thread", () => !!recent());
      await act(() => recent()!.click());
      await until("the recent reply", () => root.textContent.includes("Second reply"));
      expect(root.textContent).toContain("Recent messages only. Some history may be missing.");
      const box = root.querySelector("[data-talk-composer] textarea")!;
      expect(box.value).toBe("");
      box.value = "third";
      await act(() => { box.dispatchEvent(new PageEvent("input")); });
      await act(() => { root.querySelector("[data-talk-composer]")!.dispatchEvent(new PageEvent("submit")); });
      await until("the ordinary send", () => sends.mock.calls.length === 3);
      await sends.mock.results.at(-1)?.value;
      await until("the new reply", () => root.textContent.includes("Third reply"));
      expect(requested.filter(path => path.endsWith("/messages"))).toEqual(["POST /api/v1/talks/" + current + "/messages"]);
      expect(peer.requests).toHaveLength(3);
      expect(inspected).toHaveBeenCalledTimes(2);
      expect(requested.filter(path => path.includes(item.id))).toEqual(Array(2).fill("POST /api/v1/talks/" + item.id + "/earlier"));
    } finally {
      stop?.();
      await act(() => render(null, document.body));
      sessions.stop();
      client.close();
      dom.close();
      inspected.mockRestore();
      sends.mockRestore();
    }

    const finish = gate();
    const post = Worker.prototype.postMessage;
    const terminate = Worker.prototype.terminate;
    let reading: Worker | undefined, closing: Promise<void> | undefined;
    const dispatch = spyOn(Worker.prototype, "postMessage").mockImplementation(function(this: Worker, value, transfer) {
      post.call(this, value, transfer);
      if (isRecord(value) && value.task === "earlierTalk") {
        reading = this;
        queueMicrotask(() => { closing = last.workers.close(); });
      }
    });
    const ending = spyOn(Worker.prototype, "terminate").mockImplementation(async function(this: Worker) {
      if (this === reading) await finish.opened;
      return terminate.call(this);
    });
    try {
      expect(await view()).toEqual({ kind: "unavailable" });
      expect(closing).toBeDefined();
      await expect(open()).rejects.toMatchObject({ code: "seat_held" });
    } finally {
      finish.open();
      await closing;
      ending.mockRestore();
      dispatch.mockRestore();
    }
    expect((await open()).entries).toHaveLength(2);
    await last.close();
    expect(observations).toEqual(displayed);
    expect(overlap).toEqual(observations[1]);
    expect(checksBeforeLogout).toBe(2);
    expect(checksBeforeDelivery).toBe(2);
  } finally {
    try { await bed.remove(); } finally { lock.release(); }
  }
});

async function initialOwner(bed: Bed) {
  const config = { lumiverse: { url: null, user: OWNER } };
  const local = { resumeOnStart: false, fetch: async () => { throw Error("offline"); } } as const;
  const seed = compose(local);
  const setup = await bed.open({ areas: seed.areas, config });
  const first = seed.turns()!;
  await first.chats.place(OWNER, chat, { character: null, chat: { name: chat } });
  await setup.writes.run(() => first.store.user(OWNER).createChat({ id: chat }));
  const token = await setup.auth.mintSession("web shell");
  const auth = setup.auth.answer("page", token.token, "tcp")!;
  return { setup, first, auth, config, local };
}

test.each(["replacement", "change", "deletion", "missing"])("the installed owner loses file continuity after %s", async fault => {
  const bed = await makeBed();
  const { config, local } = await installation(bed);
  const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  try {
    const live = compose({ ...local, retention: { work: assistantWork() } });
    const app = await bed.open({ areas: live.areas, config });
    const lane = live.turns()!.authority!;
    const owner = lane.current();
    expect(owner).toBeDefined();
    const { secrets } = app;
    await Promise.all([secrets.write("first", true), secrets.write("second", true)]);
    expect(await secrets.read("first")).toBeTrue();
    expect(await secrets.read("second")).toBeTrue();
    expect((await lstat(secrets.path)).mode & 0o777).toBe(0o600);
    expect(lane.current()).toEqual(owner);
    if (fault === "replacement") {
      // Another instance rewriting identical bytes cannot advance the original observation.
      const other = new SecretsFile(secrets.path);
      const original = await lstat(secrets.path);
      await other.write("second", true);
      expect((await lstat(secrets.path)).ino).not.toBe(original.ino);
    } else if (fault === "missing") {
      await rename(secrets.path, secrets.path + ".moved");
      await expect(secrets.write("second", null)).rejects.toThrow();
    } else {
      await secrets.write("turn.authority", fault === "change" ? "0".repeat(64) : null);
    }
    // A later ordinary update must not bridge the missed predecessor.
    if (fault !== "missing") await secrets.write("first", null);
    expect(lane.current()).toBeUndefined();
  } finally {
    try { await bed.remove(); } finally { lock.release(); }
  }
});

test("the first signed catalog withholds an unplaced thread and rejects a retired page", async () => {
  const bed = await makeBed();
  const { config, local, page } = await installation(bed);
  const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  try {
    const live = compose({ ...local, retention: { work: assistantWork() } });
    const app = await bed.open({ areas: live.areas, config });
    const { auth, call } = await page(app);
    const read = pageRoutes({ app, auth });
    await expect(read("GET", "", "", { chat: "none", after: "old" })).rejects.toThrow("stale");
    await expect(call("GET", "", "", { chat })).rejects.toThrow("forbidden");
    await app.auth.endSession(auth.credential!.hash);
    await expect(read("GET", "", "", { chat: "none" })).rejects.toThrow("forbidden");

    // The signed store count still says zero. The opening has no catalog
    // or backing file, even after the next completed physical walk.
    await app.writes.run(db => db.run("INSERT INTO talk VALUES(?,?,NULL,1)", [OWNER, "lost"]));
    await app.close();
    const again = compose({ ...local, retention: { work: assistantWork() } });
    const next = await bed.open({ areas: again.areas, config });
    const fresh = await page(next);
    expect(again.turns()!.authority!.current()).toBeDefined();
    await expect(fresh.call("GET", "", "", { chat: "none" })).rejects.toThrow("forbidden");
    expect(next.db.query("SELECT stores FROM retention_owner").get()).toEqual({ stores: 0 });
    expect(next.db.query("SELECT id FROM talk").get()).toEqual({ id: "lost" });
  } finally {
    try { await bed.remove(); } finally { lock.release(); }
  }
});

test("the signed Assistant page stops its first silent request and shows the receipt on return", async () => {
  const bed = await makeBed();
  const { config, local } = await installation(bed);
  const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  beds.push(bed);
  const held = gate();
  try {
    const arrived = Promise.withResolvers<void>();
    const model = scriptedModel([() => {
      arrived.resolve();
      return { pieces: [{ hold: held }, { text: "late coast" }] };
    }], { contextWindow: 128_000, maxTokens: 4000 });
    const account = crypto.randomUUID();
    let signedOut = false;
    const live = compose({ ...local, retention: { work: assistantWork() },
      harness: { models: { models: () => rigModels([model]), agentModel: async () => model.agentModel("off") } },
      async fetch(url, init) {
        if (url === LUMIVERSE + "/api/auth/sign-in/username" && init.method === "POST") {
          expect(JSON.parse(String(init.body))).toEqual({ username: "port", password: "bay" });
          return Response.json({ token: account, user: { id: OWNER, username: "port" } });
        }
        if (url === LUMIVERSE + "/api/auth/sign-out" && init.method === "POST" &&
            new Headers(init.headers).get("authorization") === "Bearer " + account) {
          signedOut = true;
          return Response.json({});
        }
        return local.fetch(url, init);
      },
    });
    const app = await bed.open({ areas: live.areas, config });
    const server = await app.start();
    const lane = live.turns()!.authority!;
    const owner = lane.current();
    expect(owner).toBeDefined();
    const browser = browserDeps();
    const timers = { ...browser.timers, now: app.now };
    const tokens = storedTokens(null);
    const settings = createUiSettings(null);
    // Observe only requests the page issues. No extra head or command reads.
    const posts: URL[] = [];
    const catalog = Promise.withResolvers<void>();
    const active = Promise.withResolvers<Record<string, unknown>>();
    const firstWork = Promise.withResolvers<void>();
    const afterStop = Promise.withResolvers<void>();
    const history = Promise.withResolvers<void>();
    const work: { before: unknown; status: number; body: unknown; back: boolean }[] = [];
    let detail: unknown;
    const stopped = Promise.withResolvers<void>();
    const effective = Promise.withResolvers<void>();
    const returned = Promise.withResolvers<void>();
    const lists: unknown[] = [];
    let returning = false;
    const client = createClient(webConnector(server.loopback, tokens, {
      ...browser, timers, async fetch(url, init) {
        const request = new URL(url);
        const { pathname } = request;
        const back = returning;
        const before = detail;
        if (init.method === "POST") posts.push(request);
        const reply = await fetch(url, { ...init, cache: "no-store" });
        if (pathname === "/api/v1/talks") {
          if (init.method === "GET" && lists.length < 2) {
            lists.push({ chat: request.searchParams.get("chat"), status: reply.status, page: await reply.clone().json() });
            if (lists.length === 2) catalog.resolve();
          }
          if (init.method === "POST" && !reply.ok) active.reject(Error("opening " + reply.status));
        } else if (/^\/api\/v1\/talks\/[^/]+$/.test(pathname)) {
          const page: unknown = await reply.clone().json();
          if (reply.ok && isRecord(page)) detail = page.talk;
          if (back && !reply.ok) returned.reject(Error("return " + reply.status));
          else if (back) returned.resolve();
          else if (isRecord(page) && isRecord(page.talk)) {
            if (isRecord(page.talk.stoppable)) active.resolve(page.talk.stoppable);
            else if (posts.length === 2 && page.talk.run === null) stopped.resolve();
          }
        } else if (pathname.endsWith("/work")) {
          const body: unknown = await reply.clone().json();
          work.push({ before, status: reply.status, body, back });
          if (back) history.resolve();
          else if (posts.length === 1) firstWork.resolve();
          else if (isRecord(body) && body.ended) afterStop.resolve();
        } else if (pathname.endsWith("/stop") || pathname.includes("/live/receipts/")) {
          if (reply.ok) {
            const value: unknown = await reply.clone().json();
            if (!isRecord(value) || !isRecord(value.receipt) || value.receipt.state !== "effective")
              effective.reject(Error("ineffective command"));
            else if (!pathname.endsWith("/stop") || isRecord(value.talk) && value.talk.rev === request.searchParams.get("rev"))
              effective.resolve();
          } else if (!pathname.endsWith("/stop")) effective.reject(Error("receipt " + reply.status));
        }
        return reply;
      },
    }, settings));
    const sessions = createSessions(server.loopback, tokens, null, { ...browser, timers }, settings, () => client.reconnect());
    const route = createStore<Route>({ page: "assistant", chat: null });
    const shell: UiApp = {
      shell: "web", route, timers, webSession: sessions.lifetime, client,
      keptHost() { throw Error("unexpected"); }, async kept() { throw Error("unexpected"); },
      go(next) { route.set(next); draw(); },
    };
    function draw() {
      render(h(AppContext.Provider, { value: shell, children: h(UiSettingsContext.Provider, { value: settings,
        children: h(PageFor, { route: route.get() }) }) }), document.body);
    }
    const dom = openPage();
    const root = dom.document.body;
    try {
      await sessions.withAccount("port", "bay");
      expect(sessions.lifetime.get()?.ends).toBeGreaterThan(app.now());
      expect(lane.current()).toEqual(owner);
      client.reconnect();
      await settle();
      expect(client.state.get().phase).toBe("direct");
      await act(draw);
      await catalog.promise;
      await act(settle);
      expect(lists).toEqual(Array(2).fill({ chat: "none", status: 200, page: { items: [], next: null } }));
      expect(app.db.query("SELECT stores FROM retention_owner").get()).toEqual({ stores: 0 });
      for (const table of ["talk", "job", "retention_store", "retention_alias", "evidence_peer", "talk_authorization"]) {
        expect(app.db.query(`SELECT 1 FROM ${table} LIMIT 1`).get()).toBeNull();
      }
      expect(client.subscriptions?.get()).toBe("attached");
      expect(lane.current()).toEqual(owner);
      expect(root.querySelector("[data-talk]")).toBeNull();
      await act(() => button(root, "New thread").click());
      const box = root.querySelector("[data-talk-composer] textarea")!;
      box.value = "shore";
      await act(() => { box.dispatchEvent(new PageEvent("input")); });
      await act(() => { root.querySelector("[data-talk-composer]")!.dispatchEvent(new PageEvent("submit")); });
      const [target] = await Promise.all([active.promise, arrived.promise, firstWork.promise]);
      await act(settle);
      const id = route.get().at?.[0]!;
      expect(route.get()).toMatchObject({ page: "assistant", chat: null });
      expect(root.querySelector("[data-talk-entries]")!.textContent).toContain("shore");
      const run = { run: target.run, generation: target.generation };
      expect(work[0]).toMatchObject({
        before: { ...run, epoch: target.epoch, id }, status: 200, body: { ...run, ended: false, gaps: [] },
      });
      expect(work[0]!.body).not.toHaveProperty("unavailable");
      const showWork = async () => {
        if (!root.querySelector("[data-work-pane]"))
          await act(() => root.querySelectorAll("summary").find(s => s.textContent.startsWith("Work ·"))!.click());
      };
      const progress = "Latest activity · " + target.run + " · " + target.generation;
      await showWork();
      expect(root.querySelector("[data-work-pane]")!.textContent).toContain(progress);
      expect(root.textContent).not.toContain("Current activity unknown:");
      expect(model.requests[0]!.pushed).toEqual([]);
      expect(held.isOpen).toBeFalse();
      await act(() => button(root, "Stop").click());
      await effective.promise;
      await Promise.all([stopped.promise, afterStop.promise]);
      held.open();
      await act(settle);
      const op = posts[1]!.searchParams.get("op");
      if (!op) throw Error("missing operation");
      expect(Object.fromEntries(posts[1]!.searchParams)).toEqual({ ...target, op });
      const receipt = () => root.querySelector(`[data-receipt="${op}"]`)?.textContent;
      const outcome = receipt();
      expect(outcome).toContain("stopTalk");
      expect(outcome).toContain("effective");
      expect(root.textContent).not.toContain("late coast");
      await act(() => root.querySelectorAll("button").find(b => b.getAttribute("aria-label") === "Back to the threads")!.click());
      expect(receipt()).toBeUndefined();
      returning = true;
      await act(() => root.querySelector(`[data-talk="${id}"] button`)!.click());
      await Promise.all([returned.promise, history.promise]);
      expect(work.every(item => item.status === 200 && item.before !== undefined)).toBeTrue();
      for (const back of [false, true]) {
        const saved = work.find(item => item.back === back && isRecord(item.body) && item.body.ended);
        expect(saved?.body).toMatchObject({ ...run, ended: true, gaps: [] });
        expect(saved?.body).not.toHaveProperty("unavailable");
      }
      await act(settle);
      expect(receipt()).toBe(outcome);
      await showWork();
      expect(root.querySelector("[data-work-pane]")!.textContent).toContain(progress);
      expect(root.querySelector("[data-talk-entries]")!.textContent).toContain("shore");
      expect(root.textContent).not.toContain("late coast");
      expect(root.querySelectorAll("button").some(b => b.textContent === "Stop")).toBeFalse();
      expect(posts.map(url => url.pathname)).toEqual(["/api/v1/talks", "/api/v1/talks/" + id + "/stop"]);
      expect(model.requests).toHaveLength(1);
      expect(model.requests[0]!.pushed).toEqual([]);
      await act(() => sessions.signOut());
      expect(signedOut).toBeTrue();
      expect(tokens.get()).toBeNull();
      expect(sessions.lifetime.get()).toBeNull();
      expect(lane.current()).toEqual(owner);
    } finally {
      held.open();
      await act(() => render(null, document.body));
      sessions.stop();
      client.close();
      dom.close();
    }
  } finally {
    try { await bed.remove(); } finally { lock.release(); }
  }
});

async function servingThread(bed: Bed, mode?: "deferred" | "job", fresh = false) {
  const { setup, first, auth, config, local } = await initialOwner(bed);
  const shared = fresh ? await prepareRetainedOwner(setup, first, auth)
    : await createRetainedThread(setup, first, auth, chat);
  // A new job would change physical placement. Switch only progress on
  // an existing job to test the independent activity check.
  if (mode === "job")
    await setup.writes.run(db => db.run("INSERT INTO job(user,id,state) VALUES(?,?,?)", [OWNER, "waiting", "done"]));
  await setup.close();
  let turns: Turns | undefined;
  const model = scriptedModel([{ pieces: [{ text: "B" }] }], { contextWindow: 128_000, maxTokens: 4000 });
  const retention = assistantRetention((_, owner) => authorityInputs(owner, () => turns, () => true));
  const live = compose({ ...local, retention,
    harness: { models: { models: () => rigModels([model]), agentModel: async () => model.agentModel("off") } } });
  const app = await bed.open({ areas: live.areas, config });
  if (mode === "deferred") app.config.server.answerLateSeconds = 1;
  turns = live.turns()!;
  const lane = turns.authority!;
  const token = await app.auth.mintSession("web shell");
  const server = await app.start();
  const headers = { ...bearer(token.token), "content-type": "application/json" };
  const send = (signal?: AbortSignal) => fetch(server.loopback + "/api/v1/talks", {
    method: "POST", headers, body: JSON.stringify({ chat: fresh ? null : chat, message: "bay" }), signal,
  });
  const queued: Promise<void>[] = [];
  const post = lane.post.bind(lane);
  spyOn(lane, "post").mockImplementation((...args) => {
    const result = post(...args);
    queued.push(result);
    return result;
  });
  return { app, server, headers, send, shared, queued, lane, model, token };
}

test("the signed Assistant POST publishes one chat alias through its own tracked request", async () => {
  const bed = await makeBed();
  const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  try {
    const { app, server, send, shared, queued, lane, model } = await servingThread(bed);
    if (!shared) throw Error("missing");
    let presses = 0;
    const open = lane.openThread!;
    spyOn(lane, "openThread").mockImplementation((...args) => {
      presses = server.presses;
      return open(...args);
    });
    const response = await send();
    expect(presses).toBe(1);
    expect(response.status).toBe(200);
    const reply = await response.json();
    expect(replyProblems(app, "POST /api/v1/talks", reply)).toEqual([]);
    await Promise.all(queued);
    expect(queued).toHaveLength(1);
    expect(model.requests).toHaveLength(1);
    expect(server.presses).toBe(0);
    expect(lane.current()).toBeDefined();
    const saved = app.db.query<{ original: string }, [string]>("SELECT original FROM talk_authorization WHERE user=?").all(OWNER);
    expect(saved).toHaveLength(1);
    const { original }: { original: OriginalTalk } = JSON.parse(saved[0]!.original);
    expect(original.request.store).toBe(shared.store);
    expect(original.request.scope.session).not.toBe(shared.session);
    expect(retainedLink(app.db, OWNER, "session", original.request.scope.session)).toBeTrue();
  } finally {
    try { await bed.remove(); } finally { lock.release(); }
  }
});

for (const fresh of [false, true]) test("the signed Assistant POST keeps its count across a deferred " +
  (fresh ? "chatless creation" : "chat alias"), async () => {
  const bed = await makeBed();
  const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  const release = Promise.withResolvers<number>();
  try {
    const { app, server, send, headers, queued, model } = await servingThread(bed, "deferred", fresh);
    let sampling = false;
    app.builds.counts(() => {
      if (sampling) return 0;
      sampling = true;
      return release.promise;
    });
    const response = await send();
    expect(response.status).toBe(202);
    const { answer } = await response.json();
    const read = () => fetch(server.loopback + "/api/v1/answers/" + answer, { headers });
    expect((await read()).status).toBe(202);
    expect(sampling).toBeTrue();
    expect(server.presses).toBe(1);
    expect(app.builds.barred).toBeTrue();
    expect(await app.builds.busy()).toBeGreaterThan(0);
    expect(await app.builds.recoveryWork()).toBe("busy");
    expect(await app.builds.recoveryWork({ id: "other", until: bed.clock.now + 1000 })).toBe("unknown");
    await expect(admitBackup(app)).rejects.toThrow();
    expect((await app.builds.restartHere()).restart).toBe("none");
    expect((await app.builds.arrived("a".repeat(64), true)).taken).toBeFalse();
    expect((await send()).status).toBe(503);
    expect(server.presses).toBe(1);
    release.resolve(0);
    await server.drained();
    expect(server.presses).toBe(0);
    const reply = await read();
    expect(reply.status).toBe(200);
    expect(replyProblems(app, "POST /api/v1/talks", await reply.json())).toEqual([]);
    expect((await read()).status).toBe(410);
    await Promise.all(queued);
    expect(queued).toHaveLength(1);
    expect(model.requests).toHaveLength(1);
    expect(app.db.query("SELECT count(*) AS n FROM retention_alias").get()).toEqual({ n: fresh ? 0 : 2 });
    expect(app.db.query("SELECT stores FROM retention_owner").get()).toEqual({ stores: fresh ? 2 : 1 });
    expect(app.db.query("SELECT count(*) AS n FROM talk_authorization").get()).toEqual({ n: 1 });
  } finally {
    release.resolve(1);
    try { await bed.remove(); } finally { lock.release(); }
  }
});

test("the signed Assistant POST cannot borrow a simultaneous press or reuse its own dispatch", async () => {
  const bed = await makeBed();
  const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  try {
    const { app, server, send, lane, queued } = await servingThread(bed);
    const open = lane.openThread!;
    const counts: number[] = [];
    spyOn(lane, "openThread").mockImplementation(async (...args) => {
      counts.push(server.presses);
      if (counts.length === 1) {
        entered.resolve();
        await release.promise;
      }
      return open(...args);
    });
    const first = send();
    await Promise.race([entered.promise, first]);
    expect(counts).toEqual([1]);
    expect(await app.builds.recoveryWork()).toBe("busy");
    expect(await app.builds.recoveryWork({ id: "other", until: bed.clock.now + 1000 })).toBe("busy");
    await expect(admitBackup(app)).rejects.toThrow();
    expect((await send()).status).toBe(503);
    expect(counts).toEqual([1, 2]);
    release.resolve();
    expect((await first).status).toBe(503);
    expect(server.presses).toBe(0);
    expect(queued).toHaveLength(0);
    expect(app.db.query("SELECT count(*) AS n FROM retention_alias").get()).toEqual({ n: 1 });
    expect(await app.builds.recoveryWork()).toBe("idle");
  } finally {
    release.resolve();
    try { await bed.remove(); } finally { lock.release(); }
  }
});

for (const loss of ["work", "placement", "unknown", "epoch", "commit", "expiry", "withdrawal", "owner", "cancel", "fresh cancellation", "shutdown"]) {
  test("the signed Assistant POST refuses publication on " + loss, async () => {
    const bed = await makeBed();
    const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
    const release = Promise.withResolvers<number>();
    try {
      const fresh = loss === "fresh cancellation";
      const { app, server, send, lane, token, queued, model } = await servingThread(bed, loss === "work" ? "job" : undefined, fresh);
      const abort = new AbortController();
      const cancelled = Promise.withResolvers<void>();
      const entered = Promise.withResolvers<void>();
      const open = lane.openThread!;
      spyOn(lane, "openThread").mockImplementation((auth, chat, signal) => {
        signal.addEventListener("abort", () => cancelled.resolve(), { once: true });
        return open(auth, chat, signal);
      });
      app.builds.counts(() => {
        entered.resolve();
        return release.promise;
      });
      const sent = send(abort.signal).catch(() => undefined);
      await Promise.race([entered.promise, sent]);
      expect(server.presses).toBe(1);
      expect(app.builds.barred).toBeTrue();
      if (loss === "work")
        await app.writes.run(db => db.run("UPDATE job SET state='queued' WHERE user=? AND id='waiting'", [OWNER]));
      if (loss === "placement")
        await app.writes.run(db => db.run("INSERT INTO job(user,id,state) VALUES(?,?,?)", [OWNER, "waiting", "queued"]));
      if (loss === "unknown") await app.writes.run(db => db.exec("DROP INDEX job_by_state"));
      if (loss === "epoch") app.builds.admitted();
      let changed = false;
      if (loss === "commit") {
        const reserved = app.builds.reserved.bind(app.builds);
        spyOn(app.builds, "reserved").mockImplementation(id => {
          if (app.db.inTransaction) {
            changed = true;
            app.builds.admitted();
          }
          return reserved(id);
        });
      }
      if (loss === "expiry") bed.clock.now = token.expires;
      if (loss === "owner") app.config.lumiverse.user = "other";
      if (loss === "withdrawal") await app.auth.endSession(app.auth.answer("page", token.token, "tcp")!.credential!.hash);
      if (loss === "shutdown") app.builds.close();
      if (loss === "cancel" || fresh) {
        abort.abort();
        await cancelled.promise;
      }
      release.resolve(0);
      const response = await sent;
      if (loss === "cancel" || fresh) expect(response).toBeUndefined();
      else expect(response?.status).toBe(loss === "commit" ? 409 : 503);
      await server.drained();
      expect(server.presses).toBe(0);
      if (loss === "commit") expect(changed).toBeTrue();
      if (loss === "work") expect(await app.builds.recoveryWork()).toBe("busy");
      if (loss === "unknown" || loss === "placement") expect(await app.builds.recoveryWork()).toBe("unknown");
      expect(queued).toHaveLength(0);
      expect(model.requests).toHaveLength(0);
      expect(app.db.query("SELECT stores FROM retention_owner").get()).toEqual({ stores: fresh ? 0 : 1 });
      expect(app.db.query("SELECT count(*) AS n FROM retention_alias").get()).toEqual({ n: fresh ? 0 : 1 });
      expect(app.db.query("SELECT count(*) AS n FROM talk").get()).toEqual({ n: fresh ? 0 : 1 });
      expect(app.db.query("SELECT count(*) AS n FROM talk_authorization").get()).toEqual({ n: 0 });
    } finally {
      release.resolve(1);
      try { await bed.remove(); } finally { lock.release(); }
    }
  });
}

for (const suffix of ["", "-journal", "-wal", "-shm"]) test("an unexpected physical store blocks an alias " + (suffix || "root"), async () => {
  const bed = await makeBed();
  const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  try {
    const { setup, first, auth, config, local } = await initialOwner(bed);
    await createRetainedThread(setup, first, auth, chat);
    await setup.close();
    let turns: Turns | undefined;
    const retention = createdRetention((app, owner, thread) => originalAuthority(app, {
      ...authorityInputs(owner, () => turns, () => true), thread,
    }));
    const live = compose({ ...local, retention });
    const app = await bed.open({ areas: live.areas, config });
    turns = live.turns()!;
    const path = await turns.env.durable!.file({ user: OWNER, session: "other" }) + suffix;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "unissued", { flag: "wx" });
    await expect(turns.authority!.openThread!(auth, chat, signal)).rejects.toThrow(suffix ? "unavailable" : "conflict");
    expect(app.db.query("SELECT count(*) AS n FROM retention_alias").get()).toEqual({ n: 1 });
    expect(app.db.query("SELECT count(*) AS n FROM talk").get()).toEqual({ n: 1 });
    expect(await Bun.file(path).text()).toBe("unissued");
    expect(turns.authority!.current()).toBeUndefined();
    expect(app.builds.barred).toBeFalse();
  } finally {
    try { await bed.remove(); } finally { lock.release(); }
  }
});

const faults = ["admission", "queued", "withdrawal", "unfinished", "replacement", "journal", "changed"];
for (const fault of faults) test("an interrupted first page cannot sign a root after " + fault, async () => {
  const selected = ["admission", "queued", "unfinished"].includes(fault) ? chat : null;
  const bed = await makeBed();
  const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  try {
    const { setup, first, auth, config, local } = await initialOwner(bed);
    await expect(prepareRetainedOwner(setup, first, { ...auth, user: "other" })).rejects.toThrow();
    await prepareRetainedOwner(setup, first, auth);
    await expect(prepareRetainedOwner(setup, first, auth)).rejects.toThrow();
    await setup.close();

    let turns: Turns | undefined;
    let control: CreatedControl | undefined;
    let witnessed = false;
    let catalog: string | undefined;
    const retention = createdRetention((app, owner, thread) => originalAuthority(app, {
      ...authorityInputs(owner, () => turns, () => true), thread,
    }), bound => { control = bound; }, async (port, hold, cancel) => {
      const reservation = hold.current()!;
      expect(reservation.barred).toBeTrue();
      expect(reservation.chat).toBe(selected ?? undefined);
      expect(reservation.scope.user).toBe(OWNER);
      expect(port).toBe(turns!.env.durable!);
      const path = await port.file(selected ? { user: OWNER, chat: selected } : { user: OWNER, session: reservation.session });
      const file = await lstat(path, { bigint: true });
      expect(file.size).toBe(0n);
      expect(reservation.file).toEqual({ dev: file.dev, ino: file.ino });
      await expect(control!.thread(auth, selected)).rejects.toThrow("conflict");
      if (fault === "unfinished") {
        witnessed = true;
        throw Error("interrupted");
      }
      await initializeWriter(port, hold, cancel);
      expect(hold.current()).toEqual(reservation);
      expect((await lstat(path)).size).toBeGreaterThan(0);
      if (fault === "queued") {
        const run = app.writes.run.bind(app.writes);
        spyOn(app.writes, "run").mockImplementationOnce((write, label, signal) => run(db => {
          app.builds.admitted();
          witnessed = true;
          return write(db);
        }, label, signal));
        return;
      }
      if (fault === "admission" || fault === "withdrawal") {
        if (selected) app.builds.admitted();
        else await app.auth.endSession(auth.credential!.hash);
        expect(hold.current()).toBeUndefined();
      } else if (!catalog) {
        catalog = path;
        return;
      } else {
        // The first file passed independent inspection before the second
        // was reserved. Neither may be signed after that proof changes.
        expect(path).not.toBe(catalog);
        if (fault === "replacement") {
          await rename(catalog, catalog + ".old");
          await writeFile(catalog, "unissued", { flag: "wx" });
        } else if (fault === "journal") {
          await writeFile(catalog + "-journal", "unissued", { flag: "wx" });
        } else {
          await writeFile(catalog, "unissued", { flag: "a" });
        }
      }
      witnessed = true;
    });
    const live = compose({ ...local, retention });
    const app = await bed.open({ areas: live.areas, config });
    turns = live.turns()!;
    expect(turns.authority!.current()).toBeDefined();
    await expect(control!.thread({ ...auth, user: "other" }, selected)).rejects.toThrow();
    await expect(control!.thread(auth, selected, AbortSignal.abort())).rejects.toThrow();
    await expect(pageRoutes({ app, auth })("POST", "", "", {}, { chat: selected, message: "bay" })).rejects.toThrow();
    expect(witnessed).toBeTrue();
    expect(app.builds.barred).toBeFalse();
    expect(app.db.query("SELECT stores FROM retention_owner").get()).toEqual({ stores: 0 });
    for (const table of ["talk", "retention_store", "retention_alias", "evidence_peer", "talk_authorization"]) {
      expect(app.db.query(`SELECT 1 FROM ${table} LIMIT 1`).get()).toBeNull();
    }
    expect(turns.authority!.current()).toBeUndefined();
    await app.close();
    const retry = compose({ ...local, retention });
    await expect(bed.open({ areas: retry.areas, config })).rejects.toThrow();
  } finally {
    try { await bed.remove(); } finally { lock.release(); }
  }
});

for (const root of [chat, null]) test("the installed history pass restores a pre-index " +
  (root ? "chat" : "chatless") + " thread before paging", async () => {
  const bed = await makeBed();
  const { local, config, page } = await installation(bed);
  const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  try {
    // The creator had already enrolled this exact file and thread before
    // its first ordinary send. No owner is added to an existing history.
    const model = scriptedModel([{ pieces: [{ text: "B" }] }, { pieces: [{ text: "C" }] }],
      { contextWindow: 128_000, maxTokens: 4000 });
    const seed = compose({ ...local, resumeOnStart: false,
      harness: { models: { models: () => rigModels([model]), agentModel: async () => model.agentModel("off") } } });
    const first = await bed.open({ areas: seed.areas, config });
    const initial = seed.turns()!;
    if (root) {
      await initial.chats.place(OWNER, root, { character: null, chat: { name: root } });
      await first.writes.run(() => initial.store.user(OWNER).createChat({ id: root }));
    }
    const token = await first.auth.mintSession("web shell");
    const original = first.auth.answer("page", token.token, "tcp")!;
    const { session: id } = await createRetainedThread(first, initial, original, root);
    const sent = spyOn(initial.harness, "talk");
    for (const message of ["bay", "sea"]) {
      await initial.talks.send(initial.talks.scopeOf(OWNER, id)!, message);
      await sent.mock.results.at(-1)?.value;
    }
    expect(model.requests).toHaveLength(2);
    await first.close();

    const live = compose({ ...local, retention: { work } });
    const app = await bed.open({ areas: live.areas, config, version: "1.0.1" });
    const turns = live.turns()!;
    const prepare = spyOn(turns.authority!, "prepareHistory");
    // Harness caches bound methods behind a proxy. Observe the published
    // delegate on the lane so both calls and their results are counted.
    turns.harness.talks = { ...turns.harness.talks! };
    const batch = spyOn(turns.harness.talks, "backfill");
    const send = spyOn(turns.harness, "talk");
    const login = await app.auth.mintSession("web shell");
    const auth = app.auth.answer("page", login.token, "tcp")!;
    await expect(pageRoutes({ app, auth })("GET", "/:talk", id)).rejects.toThrow("unknown");
    // Before indexing, the separate chatless aggregate has no mirror yet.
    await expect(pageRoutes({ app, auth })("GET", "", "", { chat: root ?? "none" }))
      .rejects.toThrow(root ? "unknown" : "unavailable");
    expect(batch).not.toHaveBeenCalled();
    const fresh = await page(app);
    expect(await fresh.call("POST", "/:talk/earlier", id, {}, { chat: root, selection: "other", custody: true }))
      .toEqual({ kind: "unavailable" });
    expect(prepare).toHaveBeenCalledTimes(1);
    await prepare.mock.results[0]!.value;
    const batches = batch.mock.calls.length;
    expect(batches).toBeGreaterThan(0);
    expect(await batch.mock.results.at(-1)!.value).toBe("ready");
    const latest = await fresh.call("GET", "/:talk", id, { limit: 2 });
    expect(latest.entries).toMatchObject([{ kind: "user", text: "sea" }, { kind: "agent", text: "C" }]);
    expect(latest.before).toBeString();
    const older = await fresh.call("GET", "/:talk", id, { before: latest.before, limit: 2 });
    expect(older.entries).toMatchObject([{ kind: "user", text: "bay" }, { kind: "agent", text: "B" }]);
    expect(older.entries[0]!.at).toBeGreaterThan(older.entries[1]!.at);
    expect(older.asOf).toBe(latest.asOf);
    expect(older.before).toBeNull();
    expect((await fresh.call("GET", "/:talk", id)).entries).toEqual([...older.entries, ...latest.entries]);
    expect(batch).toHaveBeenCalledTimes(batches);
    expect(send).not.toHaveBeenCalled();
    expect(app.db.query("SELECT 1 FROM talk_authorization LIMIT 1").get()).toBeNull();
    await app.close();
  } finally {
    try { await bed.remove(); } finally { lock.release(); }
  }
});

for (const selected of [chat, null]) test("installed Jobs recovers " +
  (selected ? "a lost helper answer" : "a chatless result") + " after reopening", () => installedJobs(selected));

test("a waiting Job keeps its question while the same owner uses a kept Assistant Task", () => installedJobs(chat, "task"));
test("a waiting Job survives loss of the page opening the first Assistant thread", () => installedJobs(chat, "loss"));

async function installedJobs(selected: string | null, opening?: "task" | "loss") {
  const bed = await makeBed();
  const { config, local, page } = await installation(bed);
  const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  try {
    await mkdir(bed.paths.files, { recursive: true });
    await writeFile(bed.paths.globalConfig, "permissions:\n  engine: confirm\n");
    const model = scriptedModel([
      { pieces: [{ call: "roll", args: { sum: "2+2" }, id: "write" }] },
      ...opening === "task" ? [
        { pieces: [{ call: "task", args: { pieces: [{ brief: "bay", keep: true }] } }] },
        { pieces: [{ text: "inlet" }] }, { pieces: [{ text: "coast" }] },
      ] : [],
      { pieces: [{ text: "B" }] },
    ], { contextWindow: 128_000, maxTokens: 4000 });
    const retention = { work: opening ? assistantWork() : work };
    const harness = { models: { models: () => rigModels([model]), agentModel: async () => model.agentModel("off") } };
    const live = compose({ ...local, retention, harness });
    const app = await bed.open({ areas: live.areas, config });
    const start = await page(app);
    async function request({ server, headers }: typeof start, path: string, value?: unknown, signal?: AbortSignal) {
      const response = await fetch(server.loopback + "/api/v1/" + path, {
        method: value ? "POST" : "GET", headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(value), signal,
      });
      const result: unknown = await response.json();
      if (!response.ok || !isRecord(result)) throw Error(path + " " + JSON.stringify(result));
      return result;
    }
    const ended = Promise.withResolvers<JobView>();
    live.turns()!.onJob(view => { if (view.ended !== undefined) ended.resolve(view); });
    const waiting = Promise.withResolvers<void>();
    const updates = app.live.follow(LIVE_JOBS, { take() {
      if (app.db.query("SELECT 1 FROM approval WHERE user=? AND state='waiting'").get(OWNER)) waiting.resolve();
      return true;
    } });
    const controller = new AbortController();
    const path = selected ? "chats/" + selected + "/jobs" : "jobs";
    const { job } = await request(start, path, { definition: "co-gm", brief: "A" }, controller.signal);
    controller.abort();
    if (!isRecord(job) || typeof job.id !== "string") throw Error("missing job");
    const id = job.id;
    const route = "jobs/" + id;
    const op = crypto.randomUUID();
    const decision = { go: false, reason: "low tide" };
    let question: string | undefined;
    let generation: string | undefined;
    let observed: string | undefined;
    let pending: BoardRow["kind"][] = [];
    let dropped = 0;
    function noTalk({ db }: App) {
      expect(db.query("SELECT 1 FROM talk WHERE user=? AND chat IS ?").get(OWNER, selected)).toBeNull();
      noTalkGrant(db);
    }
    function noTalkGrant(db: App["db"]) {
      // The shared authorization table may contain only the job's own records.
      expect(db.query(`SELECT 1 FROM talk_authorization WHERE user=? AND
        substr(run,1,instr(run,':')) NOT IN ('job-seat:', 'job-placement:', 'job-press:', 'job-ended:')`).get(OWNER)).toBeNull();
    }
    async function board(reader: typeof start, chat: string) {
      const deps = browserDeps();
      const client = createClient(webConnector(reader.server.loopback, { get: () => reader.token, set() {} }, {
        ...deps, async fetch(url, init) {
          const reply = await fetch(url, init);
          if (reply.ok && init.method === "POST" && url.endsWith("/questions/" + question + "/answer")) {
            await reply.body?.cancel();
            dropped++;
            throw Error("lost answer");
          }
          return reply;
        },
      }));
      const ready = Promise.withResolvers<BoardWatch>();
      let continued = false;
      const stop = watchChat(client, chat, deps.timers, watch => {
        if (watch.loading) return;
        if (watch.problem) ready.reject(Error(watch.problem));
        else if (!watch.stale && watch.model.board) {
          if (watch.model.board.more) {
            continued = true;
            watch.next();
          } else ready.resolve(watch);
        }
      }, () => ({ renderMs: 1, keepRuns: 4, keepFailures: 3 }));
      const close = () => { stop(); client.close(); };
      try {
        const selection = { chat };
        const grant = { ...await readBoardReader(client, selection, signal), signal };
        const source = commandSource({ selection, watch: await ready.promise, grant }, app.now());
        const cut = source.page;
        if (!cut) throw Error("missing board");
        expect(cut.more).toBeFalse();
        expect(cut.gaps).toEqual([]);
        expect(cut.rows.map(row => row.seq)).toEqual(cut.rows.map((_, n) => n + 1));
        expect(cut.watermarks).toMatchObject([{ run: id, high: cut.rows.length, through: cut.rows.length }]);
        return { client, source, cut, continued, close };
      } catch (error) { close(); throw error; }
    }
    if (selected) {
      await Promise.race([waiting.promise, ended.promise.then(view => { throw Error(view.state); })]);
      const reader = await page(app, start.server);
      const { approval, questions } = await request(reader, route + "/questions");
      if (!isRecord(approval) || !isRecord(approval.press) || typeof approval.id !== "string") throw Error("missing approval");
      question = approval.id;
      expect(questions).toMatchObject([{ id: question, state: "waiting" }]);
      if (opening) {
        updates.stop();
        expect(await reader.call("GET", "", "", { chat: selected })).toEqual({ items: [], next: null });
        noTalk(app);
        const posted = spyOn(live.turns()!.authority!, "post");
        async function decide(returning: typeof reader, crossed?: string) {
          const client = createClient(webConnector(returning.server.loopback, { get: () => returning.token, set() {} }, browserDeps()));
          try {
            const current = await client.call("GET /api/v1/jobs/:job/questions", { job: id });
            expect(current).toMatchObject({ questions, approval });
            if (!current.approval) throw Error("missing approval");
            const target = current.approval;
            const answer = (job: string, op: string) => client.call("POST /api/v1/jobs/:job/questions/:question/answer",
              { job, question: target.id }, { singleAttempt: true, body: { ...decision, press: { ...target.press, op } } });
            if (crossed) await expect(answer(crossed, crypto.randomUUID())).rejects.toThrow();
            expect(await answer(id, op)).toMatchObject({ answered: true, receipt: { op, state: "effective", target: question } });
          } finally { client.close(); }
          expect((await ended.promise).state).toBe("done");
          await live.turns()!.harness.jobs.get(OWNER, id);
        }
        if (opening === "loss") {
          const other = await page(app);
          const seat = (session: string) => live.turns()!.env.authority!.seat!({ user: OWNER, chat: selected, session });
          const jobSession = app.db.query<{ session: string }, [string, string]>(
            "SELECT json_extract(value,'$.scope.session') AS session FROM job WHERE user=? AND id=?").get(OWNER, id)!.session;
          const held = live.turns()!.authority!.current();
          expect(held).toBeDefined();
          const open = (auth: CallAuth, stop = signal) =>
            pageRoutes({ app, auth })("POST", "", "", {}, { chat: selected, message: "shore" }, "", stop);
          const cut = () => app.db.query<{ additions: number; changed: number }, []>(
            "SELECT additions,changed FROM temp.retention_stamp").get()!;
          const before = cut();
          const abort = new AbortController();
          const run = app.writes.run.bind(app.writes);
          const queue = spyOn(app.writes, "run").mockImplementationOnce((write, label, stop) => run(db => {
            const value = write(db);
            expect(db.query("SELECT 1 FROM talk WHERE user=?").get(OWNER)).not.toBeNull();
            abort.abort(Error("cancel opening"));
            return value;
          }, label, stop));
          const [first, competing] = await Promise.allSettled([open(reader.auth, abort.signal), open(other.auth)]);
          expect(first.status === "rejected" && first.reason).toBe(abort.signal.reason);
          expect(competing.status === "rejected" && competing.reason).toMatchObject({ status: 503, message: "unavailable" });
          expect(queue).toHaveBeenCalledTimes(1);
          expect(cut()).toEqual(before);
          noTalk(app);
          expect(seat(jobSession)).toBeDefined();

          // Queue the real logout immediately behind the append. Let both
          // writes finish before resuming the opener even across a drain slice.
          let logout: Promise<void>;
          queue.mockImplementationOnce(async (write, label, stop) => {
            const result = await run(write, label, stop);
            await logout;
            return result;
          });
          const lost = open(reader.auth);
          logout = app.auth.endSession(reader.auth.credential!.hash);
          await expect(lost).rejects.toThrow("stale");
          queue.mockRestore();
          expect(app.auth.pageUser(reader.token)).toBeNull();
          const talks = app.db.query<{ id: string }, [string, string]>(
            "SELECT id FROM talk WHERE user=? AND chat=?").all(OWNER, selected);
          expect(talks).toHaveLength(1);
          expect(cut()).toEqual({ additions: before.additions + 3, changed: 0 });
          expect(live.turns()!.authority!.current()).toEqual(held);
          expect(seat(talks[0]!.id)).toBeDefined();
          expect(seat(jobSession)).toBeDefined();
          noTalkGrant(app.db);
          expect(posted).not.toHaveBeenCalled();
          expect(model.requests).toHaveLength(1);
          const fresh = await page(app);
          await decide(fresh);
          expect(await request(fresh, route + "/questions")).toMatchObject({
            questions: [{ id: question, state: "answered", answer: decision }],
          });
          expect(app.db.query("SELECT count(*) AS n FROM talk_authorization WHERE run LIKE 'job-press:%'").get()).toEqual({ n: 1 });
          expect(posted).not.toHaveBeenCalled();
          expect(model.requests).toHaveLength(2);
          await app.close();
          return;
        }
        const { talk } = await reader.call("POST", "", "", {}, { chat: selected, message: "shore" });
        expect(posted).toHaveBeenCalledTimes(1);
        await posted.mock.results[0]!.value;
        expect(model.requests).toHaveLength(4);
        expect(app.db.query("SELECT count(*) AS n FROM delivery").get()).toEqual({ n: 3 });
        const old = live.turns()!.env.authority!.seat!({ user: OWNER, chat: selected, session: talk.id })!;
        const task = app.db.query<{ task: number; conversation: number }, []>(
          `SELECT json_extract(l.body,'$.task') AS task,json_extract(d.body,'$.dispatch.conversation') AS conversation
            FROM work_issuance l JOIN work_issuance d ON d.user=l.user AND d.store=l.store AND l.entry='launch.'||d.child
            WHERE d.entry='dispatch'`).get()!;
        const key = { kind: "generation" as const, ...task };
        expect(old.work?.({ kind: "task", key })).toBe("completed");

        async function thread(page: typeof reader) {
          const list = await page.call("GET", "", "", { chat: selected });
          expect(list).toMatchObject({ items: [{ id: talk.id, chat: selected }], next: null });
          const detail = await page.call("GET", "/:talk", talk.id);
          expect(detail.talk.id).toBe(talk.id);
          expect(detail.entries.filter(e => e.kind === "agent").map(e => e.text)).toEqual(["coast"]);
          return detail.entries;
        }
        const returning = await page(app);
        const entries = await thread(returning);
        await decide(returning, talk.id);
        await app.close();
        const again = compose({ ...local, retention: { work: assistantWork() }, harness });
        const next = await bed.open({ areas: again.areas, config });
        const later = await page(next);
        expect(old.work?.({ kind: "task", key })).toBe("unknown");
        expect(await thread(later)).toEqual(entries);
        expect(next.db.query("SELECT count(*) AS n FROM delivery").get()).toEqual({ n: 3 });
        expect(await request(later, route + "/record")).toMatchObject({ job: { id, state: "done", report: "B" } });
        expect(await request(later, route + "/questions")).toMatchObject({
          questions: [{ id: question, state: "answered", answer: decision }],
        });
        expect(next.db.query("SELECT count(*) AS n FROM talk_authorization WHERE run LIKE 'job-press:%'").get()).toEqual({ n: 1 });
        expect(model.requests).toHaveLength(5);
        await next.close();
        return;
      }
      const { client, source, cut, continued, close } = await board(reader, selected);
      try {
        expect(continued).toBeTrue();
        pending = cut.rows.map(row => row.kind);
        expect(pending.slice(0, 3)).toEqual(["run_started", "agent_started", "rule_fired"]);
        expect(pending.slice(-2)).toEqual(["tool_started", "approval_asked"]);
        expect(source.page?.runs).toMatchObject([{ what: "job", run: id, source: "live",
          activity: { waiting: { count: 1 } } }]);
        const menu = menuOf(source, app.now());
        expect(menu.choices).toEqual([]);
        expect(menu.decisions).toMatchObject([{ kind: "approval", job: id, id: approval.id, call: approval.call, press: approval.press }]);
        const [target] = menu.decisions;
        if (target?.kind !== "approval") throw Error("missing control");
        generation = target.press.generation;
        observed = target.press.rev;
        expect(cut.rows.every(r => r.run === id && r.generation === generation)).toBeTrue();
        // This installed catalog has one placed Job and no Assistant member.
        expect(await client.call("GET /api/v1/talks", {}, { query: { chat: selected } }))
          .toEqual({ items: [], next: null });
        noTalk(app);
        await expect(dispatch(steerCall(client), { kind: "approval", target, ...decision }, op, signal)).rejects.toThrow();
        expect(dropped).toBe(1);
        const session = source.page?.runs[0]?.scope.session;
        if (!session) throw Error("missing session");
        await expect(request(reader, "runs/" + id + "/stop", {
          kind: "talk", session, press: { ...target.press, op },
        })).rejects.toThrow();
        expect(app.db.query("SELECT 1 FROM talk_authorization WHERE run LIKE 'press:%'").get()).toBeNull();
        noTalk(app);
      } finally { close(); }
    }
    updates.stop();
    expect((await ended.promise).state).toBe("done");
    expect(model.requests).toHaveLength(2);
    await live.turns()!.harness.jobs.get(OWNER, job.id);
    expect(app.db.query("SELECT count(*) AS n FROM talk").get()).toEqual({ n: 0 });
    expect(app.db.query("SELECT count(*) AS n FROM talk_authorization WHERE run LIKE 'job-ended:%'").get()).toEqual({ n: 1 });
    await app.close();
    const again = compose({ ...local, retention });
    const next = await bed.open({ areas: again.areas, config });
    const later = await page(next);
    const catalog = selected ?? "none";
    const listing = () => later.call("GET", "", "", { chat: catalog });
    const turns = again.turns()!;
    turns.harness.talks = { ...turns.harness.talks! };
    const heads = spyOn(turns.harness.talks, "heads");
    const backfill = spyOn(turns.harness.talks, "backfill");
    expect(await listing()).toEqual({ items: [], next: null });
    await expect(later.call("GET", "", "", { chat: selected ? "none" : chat })).rejects.toThrow();
    await expect(pageRoutes({ app: next, auth: later.auth })("GET", "", "", { chat: catalog, after: "old" }))
      .rejects.toThrow("stale");
    expect(heads).not.toHaveBeenCalled();
    expect(backfill).not.toHaveBeenCalled();
    noTalk(next);
    if (selected) {
      const { client, cut, close } = await board(later, selected);
      try {
        expect(await client.call("GET /api/v1/live/receipts/:op", { op }, { singleAttempt: true })).toMatchObject({
          receipt: { op, state: "effective", requested: "approval", observed, generation, target: question },
        });
        expect(cut.runs).toMatchObject([{ what: "job", run: id, generation, source: "history", state: "ended" }]);
        expect(cut.waiting?.items).toEqual([]);
        expect(cut.rows.map(row => row.kind).slice(0, pending.length)).toEqual(pending);
        expect(cut.rows.filter(row => row.kind === "approval_answered")).toHaveLength(1);
        expect(cut.rows.at(-1)?.kind).toBe("run_ended");
      } finally { close(); }
      expect(next.db.query("SELECT count(*) AS n FROM talk_authorization WHERE run LIKE 'job-press:%'").get()).toEqual({ n: 1 });
      noTalk(next);
    }
    expect(await request(later, route + "/record")).toMatchObject({ job: { id, state: "done", report: "B" } });
    expect(await request(later, route + "/questions")).toMatchObject({
      questions: selected ? [{ id: question, state: "answered", answer: decision }] : [],
    });
    // Change the signed terminal report between the two membership samples.
    const limit = turns.talks.threadLimit.bind(turns.talks);
    const changed = spyOn(turns.talks, "threadLimit").mockImplementationOnce(async scope => {
      const result = await limit(scope);
      await next.writes.run(db => db.run("UPDATE job SET value=json_set(value,'$.report','other') WHERE user=? AND id=?", [OWNER, id]));
      return result;
    });
    await expect(listing()).rejects.toThrow("stale");
    expect(changed).toHaveBeenCalledTimes(1);
    await expect(listing()).rejects.toThrow("unavailable");
    expect(heads).not.toHaveBeenCalled();
    await expect(request(later, route + "/record")).rejects.toThrow("forbidden");
    await next.close();
  } finally {
    try { await bed.remove(); } finally { lock.release(); }
  }
}

for (const targets of [[chat, chat], [null, null], [chat, null]]) test("a serving page issues " +
  targets.map(id => id ? "chat" : "chatless").join(" then ") + " over HTTP", async () => {
  const bed = await makeBed();
  const { config, local, host, page } = await installation(bed);
  const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  try {
    const retention = { work };
    host.owner = "other";
    await expect(bed.open({ areas: compose({ ...local, retention }).areas, config })).rejects.toThrow("forbidden");
    expect(host.checks).toBe(1);
    host.owner = OWNER;
    const model = scriptedModel([{ pieces: [{ text: "B" }] }, { pieces: [{ text: "C" }] }],
      { contextWindow: 128_000, maxTokens: 4000 });
    const live = compose({ ...local, retention,
      harness: { models: { models: () => rigModels([model]), agentModel: async () => model.agentModel("off") } } });
    const app = await bed.open({ areas: live.areas, config });
    const lane = live.turns()!.authority!;
    expect(host.checks).toBe(2);
    const { call, server } = await page(app);
    expect(app.db.query("SELECT stores FROM retention_owner").get()).toEqual({ stores: 0 });
    const queued: Promise<void>[] = [];
    const post = lane.post.bind(lane);
    spyOn(lane, "post").mockImplementation((...args) => {
      const result = post(...args);
      queued.push(result);
      return result;
    });
    if (targets[0]) {
      await expect(call("POST", "", "", {}, { chat: "another", message: "bay" })).rejects.toThrow();
      expect(app.db.query("SELECT 1 FROM tree_chat").get()).toBeNull();
      expect(app.db.query("SELECT 1 FROM retention_store").get()).toBeNull();
      expect(app.builds.barred).toBeFalse();
      expect(queued).toHaveLength(0);
    }
    const sessions: string[] = [];
    for (const selected of targets) {
      const opened = await call("POST", "", "", {}, { chat: selected, message: sessions.length ? "sea" : "bay" });
      sessions.push(opened.talk.id);
      await Promise.all(queued);
      expect(server.presses).toBe(0);
      expect(queued).toHaveLength(sessions.length);
      expect(model.requests).toHaveLength(sessions.length);
      expect(app.builds.barred).toBeFalse();
      expect(lane.current()).toBeDefined();
    }
    expect(sessions[0]).not.toBe(sessions[1]);
    const runs = app.db.query<{ original: string; state: string }, [string]>(
      "SELECT original,state FROM talk_authorization WHERE user=? ORDER BY rowid LIMIT 3").all(OWNER);
    expect(runs.map(row => row.state)).toEqual(["closed", "closed"]);
    const sends = runs.map(row => {
      const { original }: { original: OriginalTalk } = JSON.parse(row.original);
      return original;
    });
    expect(sends.map(send => send.request.scope.session)).toEqual(sessions);
    expect(sends[0].registry).toMatch(/^[0-9a-f]{64}$/);
    expect(sends[1].registry).toBe(sends[0].registry);
    for (const send of sends) {
      expect(send.policy.rev).toBe(send.registry);
      expect(send.reads).toHaveLength(0);
    }
    expect(sends[0].request.writer).toBe(sends[1].request.writer);
    expect(sends[0].origin.attempt === sends[1].origin.attempt).toBe(targets[0] === targets[1]);
    expect(sends[0].request.store === sends[1].request.store).toBe(!targets.includes(null));
    const catalogs = app.db.query<{ store: string; catalog: string }, [string]>(
      "SELECT store,catalog FROM retention_store WHERE user=? AND catalog IS NOT NULL").all(OWNER);
    expect(catalogs).toHaveLength(new Set(targets).size);
    for (const [index, target] of targets.entries()) {
      const catalog = catalogs.find(row => row.catalog === digest(target))!;
      expect(sends[index].request.scope.chat ?? null).toBe(target);
      expect(sends[index].request.store === catalog.store).toBe(target !== null);
    }
    const stores = new Set([...catalogs.map(row => row.store), ...sends.map(send => send.request.store)]);
    expect(stores.size).toBe(targets.includes(null) ? 3 : 1);
    for (const id of sessions) {
      const page = await call("GET", "/:talk", id, { limit: 1 });
      expect(page.talk.id).toBe(id);
      expect(page.entries).toHaveLength(1);
    }
    const gate = await admitBackup(app);
    try {
      expect(gate.valid()).toBeTrue();
      expect(new Set(gate.peers.map(peer => peer.store))).toEqual(stores);
    } finally { gate.release(); }
    const archive = await app.hooks.assistant.backups!().make();
    const entries = await new Bun.Archive(await readFile(archive.path)).files();
    expect([...entries.keys()].filter(key => key.endsWith("/rph.sqlite"))).toHaveLength(stores.size);
    const owner = app.db.query("SELECT generation,stores FROM retention_owner WHERE user=?").get(OWNER);
    expect(owner).toMatchObject({ stores: stores.size });
    await app.close();
    expect(lane.current()).toBeUndefined();
    if (targets[0] !== targets[1]) return;
    await expect(bed.open({ areas: compose(local).areas, config })).rejects.toThrow("unavailable");
    const again = compose({ ...local, retention });
    const seen = host.checks;
    const next = await bed.open({ areas: again.areas, config });
    const turns = again.turns()!;
    expect(host.checks).toBe(seen);
    expect(next.db.query("SELECT generation,stores FROM retention_owner WHERE user=?").get(OWNER)).toEqual(owner);
    const prepare = spyOn(turns.authority!, "prepareHistory");
    // Harness caches bound methods behind a proxy. Observe the published
    // delegate on the lane so both calls and their results are counted.
    turns.harness.talks = { ...turns.harness.talks! };
    const batch = spyOn(turns.harness.talks, "backfill");
    const fresh = await page(next);
    await prepare.mock.results[0]!.value;
    const batches = batch.mock.calls.length;
    expect(batches).toBe(sessions.length);
    for (const result of batch.mock.results) expect(await result.value).toBe("ready");
    const [id] = sessions;
    const read = await fresh.call("GET", "/:talk", id);
    expect(read.talk.chat).toBe(targets[0]);
    expect(read.entries).toHaveLength(2);
    expect(read.entries).toMatchObject([{ kind: "user", text: "bay" }, { kind: "agent", text: "B" }]);
    expect(read.entries[0]!.at).toBeGreaterThan(read.entries[1]!.at);
    expect(batch).toHaveBeenCalledTimes(batches);
    const { generation, epoch, rev } = read.talk;
    const op = crypto.randomUUID();
    const api = turns.harness.talks!;
    let closes = 0;
    turns.harness.talks = { ...api, async closeThread(...args) {
      closes++;
      return api.closeThread!(...args);
    } };
    const closed = await fresh.call("POST", "/:talk/close", id, { generation, epoch, rev, op });
    expect(closed.talk.state).toBe("closed");
    expect(closed.receipt?.state).toBe("effective");
    expect((await fresh.call("GET", "/:talk/close/:op", id, {}, undefined, op)).receipt).toEqual(closed.receipt!);
    expect(closes).toBe(1);
    await next.close();
  } finally {
    try { await bed.remove(); } finally { lock.release(); }
  }
});

test.each(["live", "reopen", "withdrawn", "receipt"])("the signed Assistant delivers its kept Task through the registered writer on %s", async mode => {
  const bed = await makeBed();
  const { config, local, page } = await installation(bed);
  const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  try {
    const model = scriptedModel([{ pieces: [{ call: "task", args: { pieces: [{ brief: "bay", keep: true }] } }] },
      { pieces: [{ text: "inlet" }] }, { pieces: [{ text: "coast" }] }], { contextWindow: 128_000, maxTokens: 4000 });
    const open = async () => {
      const live = compose({ ...local, retention: { work: assistantWork() },
        harness: { models: { models: () => rigModels([model]), agentModel: async () => model.agentModel("off") } } });
      const app = await bed.open({ areas: live.areas, config });
      return { app, turns: live.turns()! };
    };
    const { app, turns } = await open();
    let session: string;
    const deliveries = (app: App) => app.db.query<{ recipient: string; request: string; stage: string }, []>(
      "SELECT recipient,request,json_extract(body,'$.status') AS stage FROM delivery ORDER BY seq").all();
    const interrupt = new AbortController();
    const actors = new Set<string>();
    const received: { status: string; deliveryDigest?: string }[] = [];
    let rows;
    let definition: string;
    try {
      const { call, auth } = await page(app);
      const decisions = spyOn(turns.env.authority!.producer!, "authorize");
      const evidence = turns.env.evidence!;
      const send = evidence.publish;
      evidence.publish = async (scope, event) => {
        const receipt = await send(scope, event);
        if (receipt.deliveryDigest) {
          expect(event.audience).toEqual([scope.principal]);
          actors.add(scope.principal);
          received.push(receipt);
          if (received.length === 1) {
            if (mode !== "live") interrupt.abort();
            throw Error("lost");
          }
        }
        return receipt;
      };
      const post = turns.authority!.post.bind(turns.authority);
      const queued: Promise<void>[] = [];
      spyOn(turns.authority!, "post").mockImplementation((...args) => {
        args[4] = AbortSignal.any([args[4], interrupt.signal]);
        const result = post(...args);
        queued.push(result);
        return result;
      });
      session = (await call("POST", "", "", {}, { chat, message: "shore" })).talk.id;
      expect(queued).toHaveLength(1);
      if (mode !== "live") await expect(queued[0]).rejects.toThrow();
      else await queued[0];
      expect(model.requests).toHaveLength(3);
      expect(model.requests[2].messages.findLast(m => m.role === "toolResult")).toMatchObject({ isError: false });
      expect(JSON.stringify(model.requests[2].messages.at(-1))).toContain("inlet");
      const calls = decisions.mock.calls.filter(([call]) => call.name === "task");
      expect(calls[0][1]).toBeUndefined();
      expect(calls[0][2]?.call).toBeTruthy();
      expect(calls.some(([, admission]) => !!admission)).toBeTrue();
      for (const [call, admission, proof] of calls) {
        expect(call).toEqual(calls[0][0]);
        expect(proof).toEqual(calls[0][2]);
        if (admission) expect(admission.invocation).toBe(call.invocation);
      }
      const signed = app.db.query<{ original: string }, [string]>(
        "SELECT original FROM talk_authorization WHERE state=?").get(mode !== "live" ? "issued" : "closed")!;
      const { original }: { original: OriginalTalk } = JSON.parse(signed.original);
      definition = original.request.agent.definition;
      expect(original.request.agent.id).not.toBe(original.account.scope.principal);
      expect(actors.size).toBe(1);
      expect(actors.has(original.account.scope.principal)).toBeFalse();
      expect(actors.has(original.request.agent.id)).toBeFalse();
      expect(received.map(a => a.status)).toEqual(mode !== "live" ? ["recorded"] : ["recorded", "duplicate", "recorded", "recorded"]);
      rows = deliveries(app);
      expect(new Set(rows.map(row => row.recipient))).toEqual(actors);
      expect(new Set(rows.map(row => row.request)).size).toBe(1);
      expect(rows).toMatchObject(mode !== "live" ? [{ stage: "offered" }] : [{ stage: "offered" }, { stage: "admitted" }, { stage: "request-visible" }]);
      expect(app.db.query("SELECT count(*) AS n FROM work_link").get()).toEqual({ n: rows.length });
      expect(app.db.query("SELECT count(*) AS n FROM work_issuance").get()).toEqual({ n: rows.length + 2 });
      expect(app.db.query(`SELECT 1 FROM work_issuance WHERE body LIKE '%"args"%' OR body LIKE '%"grant"%'
        OR body LIKE '%"bay"%'`).get()).toBeNull();
      if (mode !== "live") await app.auth.endSession(auth.credential!.hash);
    } finally { await app.close(); }
    if (mode === "withdrawn") {
      const dir = join(bed.paths.files, ".agents", definition);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "permissions.yml"), 'start:\n  "*": "no"\n');
    }
    const next = await open();
    try {
      const { call } = await page(next.app);
      if (mode === "receipt") await next.app.writes.run(db => {
        // Retain the real committed inbox and link but invalidate their
        // signed packet receipt. The inbox alone cannot justify an ack.
        expect(db.run("UPDATE work_issuance SET withdrawn='lost' WHERE entry LIKE 'event.%'").changes).toBe(1);
      });
      const authorizations = spyOn(next.turns.env.authority!.producer!, "authorize");
      const starts = spyOn(next.turns.harness, "talk");
      const evidence = next.turns.env.evidence!;
      const publish = evidence.publish;
      evidence.publish = async (scope, event) => {
        const ack = await publish(scope, event);
        if (ack.deliveryDigest) received.push(ack);
        return ack;
      };
      const thread = await call("GET", "/:talk", session, { limit: 2 });
      expect(thread.talk.id).toBe(session);
      expect(thread.entries.filter(item => item.kind === "agent").map(item => item.text)).toEqual(["coast"]);
      const again = await call("GET", "/:talk", session, { limit: 2 });
      expect(again.entries).toEqual(thread.entries);
      expect(authorizations).not.toHaveBeenCalled();
      expect(starts).not.toHaveBeenCalled();
      expect(model.requests).toHaveLength(3);
      if (mode === "withdrawn" || mode === "receipt") {
        expect(received.map(a => a.status)).toEqual(["recorded"]);
        expect(deliveries(next.app)).toEqual(rows);
        return;
      }
      expect(received.map(a => a.status)).toEqual(["recorded", "duplicate", "recorded", "recorded"]);
      expect(received[1].deliveryDigest).toBe(received[0].deliveryDigest);
      const after = deliveries(next.app);
      expect(after.slice(0, rows.length)).toEqual(rows);
      expect(after).toMatchObject([{ stage: "offered" }, { stage: "admitted" }, { stage: "request-visible" }]);
      expect(new Set(after.map(row => row.recipient))).toEqual(actors);
      expect(next.app.db.query("SELECT count(*) AS n FROM work_link").get()).toEqual({ n: 3 });
      expect(next.app.db.query("SELECT count(*) AS n FROM work_issuance").get()).toEqual({ n: 5 });
      // Inspect the new holder independently. No caller-supplied slot or
      // material is provided to the service during settlement.
      const issued = next.app.db.query<{ body: string }, []>(
        "SELECT body FROM work_issuance WHERE entry='dispatch'").all();
      expect(issued).toHaveLength(1);
      const { dispatch, selection }: { dispatch: IssuedTask; selection: TaskSelection } = JSON.parse(issued[0].body);
      const row = next.app.db.query<{ original: string }, []>("SELECT original FROM talk_authorization").get()!;
      const { original }: { original: OriginalTalk } = JSON.parse(row.original);
      const { run, agent, scope } = original.request;
      const address = { user: scope.user, chat: scope.chat, session: scope.session };
      const holder = next.turns.env.authority!.seat!(address)!;
      const generation = next.app.db.query<{ task: number }, []>(
        "SELECT json_extract(body,'$.task') AS task FROM work_issuance WHERE entry LIKE 'launch.%'").get()!;
      const { parent, task, slot, conversation, call: id } = dispatch;
      const child = { scope: address, run, parent, call: id, task, slot, conversation, session: dispatch.session,
        agent: { id: selection.agent, definition: agent.definition, parent: agent.id }, kept: true, fork: false, role: "task" as const };
      expect(holder.work?.({ kind: "launch", child, task: generation.task })).toBe("completed");
      expect(holder.work?.({ kind: "launch", child: { ...child, slot: slot + 1 }, task: generation.task })).toBe("unknown");
    } finally { await next.app.close(); }
  } finally {
    try { await bed.remove(); } finally { lock.release(); }
  }
});

test.each(["credential", "start"])("the installed Assistant observes its own Task slots until withdrawal of %s", async loss => {
  const bed = await makeBed();
  const { config, local, page } = await installation(bed);
  const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  const release = Promise.withResolvers<void>();
  const queued: Promise<void>[] = [];
  try {
    const parents: AssistantParent[] = [];
    const issuer = Object.assign((...args: Parameters<typeof work>) => work(...args),
      { observeParent: (parent: AssistantParent) => { parents.push(parent); } });
    const pieces = [{ brief: "bay", keep: true }, { brief: "sea", keep: true }];
    const model = scriptedModel([{ pieces: [{ call: "task", args: { pieces } }] }, { pieces: [{ text: "B" }] }],
      { contextWindow: 128_000, maxTokens: 4000 });
    const live = compose({ ...local, retention: { work: issuer },
      harness: { models: { models: () => rigModels([model]), agentModel: async () => model.agentModel("off") } } });
    const app = await bed.open({ areas: live.areas, config });
    try {
      const { call, auth } = await page(app);
      const turns = live.turns()!;
      const lane = turns.authority!;
      const port = turns.env.authority!.producer!;
      const authorize = port.authorize.bind(port);
      let admitted = 0;
      const asked = Promise.withResolvers<ProducerCall>();
      let observed: ReturnType<AssistantParent["current"]>;
      spyOn(port, "authorize").mockImplementation(async (...args) => {
        const actual = structuredClone(args[0]);
        try {
          const [parent] = parents;
          observed = parent.current();
          const { producer: { checkpoint }, original } = observed!;
          const choice = await parent.task(actual, checkpoint);
          expect(choice).toMatchObject({ op: actual.op, invocation: actual.invocation, digest: digest(actual),
            slots: pieces.map((piece, slot) => ({ slot, definition: original.request.agent.definition,
              inputDigest: digest(piece), material: { size: 3, mode: "required", unit: "bytes" } })) });
          expect(await parent.task(actual, checkpoint)).toEqual(choice);
          expect(await parent.task(actual, "other")).toBeUndefined();
          const changes: JsonObject[] = [{ agent: "other" }, { keep: false }, { attach: ["other"] }, { fork: true }];
          for (const change of changes) {
            expect(await parent.task({ ...actual, args: { pieces: [{ ...pieces[0], ...change }] } }, checkpoint)).toBeUndefined();
          }
          if (loss === "start") {
            const dir = join(bed.paths.files, ".agents", original.request.agent.definition);
            await mkdir(dir, { recursive: true });
            await writeFile(join(dir, "permissions.yml"), 'start:\n  "*": "no"\n');
            expect(await parent.task(actual, checkpoint)).toBeUndefined();
          }
          asked.resolve(actual);
        } catch (error) { asked.reject(error); }
        await release.promise;
        const plan = await authorize(...args);
        if (plan) admitted++;
        return plan;
      });
      const post = lane.post.bind(lane);
      spyOn(lane, "post").mockImplementation((...args) => {
        const result = post(...args);
        queued.push(result);
        return result;
      });
      const id = (await call("POST", "", "", {}, { chat, message: "coast" })).talk.id;
      expect(queued).toHaveLength(1);
      const actual = await Promise.race([asked.promise, queued[0].then(() => { throw Error("ended"); })]);
      expect(actual).toMatchObject({ name: "task", right: "yes", requiredRight: "start", args: { pieces } });
      expect(parents).toHaveLength(1);
      const [parent] = parents;
      const { original, producer, supervisor } = observed!;
      const { checkpoint } = producer;
      expect(original.request.scope.session).toBe(id);
      expect(original.request.scope.principal).toBe(original.account.scope.principal);
      expect(supervisor.principal).toBe(original.request.agent.id);
      expect(supervisor.principal).not.toBe(original.request.scope.principal);
      expect(supervisor.grant).not.toEqual(original.request.scope.grant);
      // Even the same locator and input outside the active producer must fail.
      expect(await parent.task(actual, checkpoint)).toBeUndefined();
      if (loss === "credential") {
        expect(parent.current()).toEqual(observed);
        await app.auth.endSession(auth.credential!.hash);
      }
      expect(parent.current()).toBeUndefined();
      expect(parent.lost.aborted).toBeTrue();
      expect(await parent.task(actual, checkpoint)).toBeUndefined();
      release.resolve();
      if (loss === "credential") {
        await expect(queued[0]).rejects.toThrow();
        expect(model.requests).toHaveLength(1);
      } else {
        // Withdrawing start leaves the original page free to get a reply.
        await queued[0];
        expect(model.requests).toHaveLength(2);
        expect(model.requests[1].messages.findLast(m => m.role === "toolResult")).toMatchObject({ isError: true });
      }
      expect(admitted).toBe(0);
    } finally {
      release.resolve();
      await Promise.allSettled(queued);
      await app.close();
    }
  } finally {
    try { await bed.remove(); } finally { lock.release(); }
  }
});

test("a signed HTTP correction continues only the same page choice across physical writers", async () => {
  const bed = await makeBed();
  const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  try {
    const { setup, first, auth, config, local } = await initialOwner(bed);
    await prepareRetainedOwner(setup, first, auth);
    await setup.close();
    const dir = join(bed.paths.files, ".agents", "assistant");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "tools.yml"), 'tools:\n  correction_preview: "held"\n');
    const choice = { id: "log", rev: "1" };
    const args = { ref: choice.id, rev: choice.rev };
    const next: JsonObject = {};
    const finish = { pieces: [{ text: "B" }] };
    const model = scriptedModel([finish, { pieces: [{ call: tool.name, args, id: "first" }] }, finish,
      () => ({ pieces: [{ call: tool.name, args: next, id: "more" }] }), finish],
      { contextWindow: 128_000, maxTokens: 4000 });

    async function open(previous?: { id: string; token: string }) {
      let turns: Turns | undefined;
      let physical: RetentionOwner;
      let control: RetentionControl;
      let view: ReturnType<typeof reader> | undefined;
      const connect = assistantRetention((app, owner) => {
        physical = owner;
        bindCorrection(app, async (request, stop) => view?.acquire(request, stop));
        return {
          ...authorityInputs(owner, () => turns, () => true),
          correction: (...params) => view?.resolve(...params),
        };
      });
      const retention: RetentionConnect = async (app, stop) => {
        const mounted = await connect(app, stop);
        return { ...mounted, installed(value) { mounted.installed?.(value); control = value; } };
      };
      const live = compose({ ...local, retention,
        harness: { models: { models: () => rigModels([model]), agentModel: async () => model.agentModel("off") } } });
      const app = await bed.open({ areas: live.areas, config });
      turns = live.turns()!;
      const lane = turns.authority!;
      expect(retainedDurable(app.db)).toBe(physical!.durable);
      expect(turns.env.durable).toBe(physical!.durable);
      await app.start();
      const token = previous?.token ?? (await app.auth.mintSession("web shell")).token;
      const login = app.auth.answer("page", token, "tcp")!;
      const call = pageRoutes({ app, auth: login, http: token });
      let completion: Promise<void> | undefined;
      const post = lane.post.bind(lane);
      spyOn(lane, "post").mockImplementation((...params) => completion = post(...params));
      const id = previous?.id ?? (await call("POST", "", "", {}, { chat, message: "bay" })).talk.id;
      await completion;
      const scope = await lane.read(login, { kind: "talk", operation: "talk-page", chat, session: id, id, depth: "summary" },
        signal, async at => structuredClone(at));
      const cut = await admitBackup(app);
      const writer = physical!.issuingWriter!();
      const [peer] = cut.peers;
      try {
        expect(cut.peers).toHaveLength(1);
        expect(cut.valid()).toBeTrue();
        expect(peer.generation).toBe(scope.generation);
      } finally { cut.release(); }
      if (!writer || !scope.path.attempt) throw Error();
      const { store } = peer;
      const continuity = physical!.continuity!(writer, store);
      if (!continuity) throw Error();
      const source = ref(scope.path.space, "log");
      const note = ref(source.space, "note");
      const revised = { ...source, rev: "2", digest: digest("revised") };
      const audience = [agent.id, scope.principal];
      const version = digest([continuity, source, note, audience]);
      const producer = { assignment: "voyage", session: id, attempt: scope.path.attempt };
      const basis = { scope: scope.path, sources: [], reads: [], contracts: [] };
      const limits = { rows: 50, bytes: 65536 };
      const alias = app.db.query("SELECT 1 FROM retention_alias WHERE user=? AND store=? AND session=?");
      const current = () => physical.continuity!(writer, store) === continuity && !!alias.get(OWNER, store, id);
      const evidence = new EvidenceService({
        db: app.db, writes: app.writes, scope, recipient: agent.id, store, now: app.now, ...limits,
        authorize: (db, who) => db === app.db && same(who, scope) && current(),
        visible: (db, who, recipient, item) => db === app.db && same(who, scope) && audience.includes(recipient)
          && (same(item, source) || same(item, note) || same(item, revised)),
        provenance: control!.provenance((_, who) => same(who, scope) && current() ? { complete: true, sources: [],
          peers: [{ chat, session: id, generation: scope.generation, store }] } : undefined),
        external: () => "unknown", attest: (_, item) => same(item.producer, producer),
        observed: () => false, producer: () => false, intake() { throw Error(); },
      });
      if (!previous) await app.writes.run(db => {
        for (const item of [source, note]) evidence.append(db, { origin: item.digest, author: "captain", producer, audience,
          material: { source: item, mode: "reference", unit: "utf16", size: 3 }, fields: [],
          type: item === source ? "release" : "note", basis }, null);
        evidence.link(db, { from: source, to: note, audience, producer, id: "derived", relation: "use", strength: "direct" });
      });

      const revise = () => app.writes.run(db => evidence.append(db, {
        origin: revised.digest, author: "captain", producer, audience,
        material: { source: revised, mode: "reference", unit: "utf16", size: 3 }, fields: [], type: "release", basis,
      }, source));

      // The reader checks the live dispatch against the original held by the
      // writer. Its evidence comes from the indexed source on that store.
      let dispatched: string | undefined;
      function reader() {
        const resolve: NonNullable<Parameters<typeof originalAuthority>[1]["correction"]> = (db, who, recipient, key, rev) => {
          if (db === app.db && same(who, scope) && recipient === agent.id && key === source.id && rev === source.rev
            && alias.get(OWNER, store, id)) {
            return { source, ...limits, version };
          }
        };
        const acquire: Parameters<typeof bindCorrection>[1] = async request => {
          const { caller } = request;
          if (caller.kind !== "assistant" || !caller.admission || !caller.run) return;
          const { run, admission } = caller;
          return {
            evidence,
            current(db) {
              const row = db.query<{ original: string; binding: string }, [string, string, number]>(
                "SELECT original,binding FROM talk_authorization WHERE user=? AND run=? AND state='dispatched' AND octet_length(original)+octet_length(binding)<=?"
              ).get(OWNER, run, limits.bytes);
              if (!row || !current() || db !== app.db || !evidence.readable(source) || !evidence.readable(source, scope.principal)) return;
              const { original }: { original: OriginalTalk } = JSON.parse(row.original);
              const memo: ReadBinding = JSON.parse(row.binding);
              const [read] = original.reads;
              if (!same(original.request.scope, scope) || !same(original.request.agent, agent) || original.request.store !== store
                || original.request.writer !== writer || !same(read.correction?.source, source) || memo.template !== read.id
                || memo.invocation !== admission.invocation || memo.op !== admission.op) return;
              const projection = resolve(db, scope, agent.id, request.query.ref, request.query.rev);
              if (projection) dispatched = run;
              if (projection) return { ...projection, request, scope, recipient: agent.id, store, writer,
                basis: original.basis, checkpoint: memo.checkpoint, firstInvocation: read.correction?.firstInvocation ?? memo.invocation,
                firstWriter: read.correction?.firstWriter, call: { ...read.call, op: memo.op, invocation: memo.invocation } };
            },
            coverage: () => ({ active: [], owed: [], unknown: true }), release() {},
          };
        };
        return { resolve, acquire };
      }
      view = reader();
      const send = (correction: unknown, page = call) => page("POST", "/:talk/messages", id, {}, { message: "inlet", correction });
      async function select(correction: unknown) {
        const sent = await send(correction);
        await completion;
        expect(sent.talk.id).toBe(id);
        const run = previous ? dispatched : (await call("GET", "/:talk/work", id)).run;
        if (!run || run !== dispatched) throw Error();
        const row = app.db.query<{ original: string; binding: string }, [string, string]>(
          "SELECT original,binding FROM talk_authorization WHERE user=? AND run=? AND state='closed'").get(OWNER, run);
        if (!row?.binding) throw Error();
        const binding: ReadBinding = JSON.parse(row.binding);
        const { original }: { original: OriginalTalk } = JSON.parse(row.original);
        return { run, binding, original };
      }
      return { app, call, id, token, select, send, revise, writer, store, continuity, lane, login };
    }

    const before = await open();
    const { id, token, call } = before;
    await expect(before.send({ ...choice, rev: "other" })).rejects.toThrow("forbidden");
    expect(model.requests).toHaveLength(1);
    const initial = await before.select(choice);
    const { entries, talk, pageGeneration } = await call("GET", "/:talk", id);
    const item = entries.find(e => e.kind === "tool" && e.tool === tool.name);
    if (item?.kind !== "tool" || !item.sizes?.answer) throw Error();
    const range = await call("GET", "/:talk/entries/:entry/range", id, {
      field: "answer", revision: item.revision, generation: pageGeneration, epoch: talk.epoch, from: 0, to: item.sizes.answer,
    }, undefined, "", signal, item.id);
    expect(range.missing).toEqual([]);
    const cursor = range.text?.match(/"next":"([A-Za-z0-9_-]+)"/)?.[1];
    if (!cursor) throw Error("missing position");
    expect(range.text).toContain("derived");
    expect(model.requests).toHaveLength(3);
    await before.app.close();

    const after = await open({ id, token });
    expect(after.writer).not.toBe(before.writer);
    expect(after.store).toBe(before.store);
    expect(after.continuity).toBe(before.continuity);
    // A new writer may verify the selection for a new dispatch. The same
    // credential cannot use it to withdraw the old writer's signed task.
    const { op, invocation, checkpoint } = initial.binding;
    expect(await after.lane.receipt!(after.login, { session: id, chat, run: initial.run, op, invocation, checkpoint },
      "withdraw", signal)).toBeFalse();
    const { app } = after;
    const fresh = await app.auth.mintSession("web shell");
    const other = pageRoutes({ app, auth: app.auth.answer("page", fresh.token, "tcp")!, http: fresh.token });
    const selection = { ...choice, continuation: { run: initial.run, cursor } };
    await expect(after.send(selection, other)).rejects.toThrow("forbidden");
    await expect(after.send({ ...choice, continuation: { run: initial.run, cursor: cursor + "A" } })).rejects.toThrow("forbidden");
    expect(model.requests).toHaveLength(3);
    Object.assign(next, args, { cursor });
    const second = await after.select(selection);
    expect(second.original.request.writer).toBe(after.writer);
    expect(second.original.projection?.firstRun).toBe(initial.run);
    expect(second.original.reads[0].correction).toMatchObject({
      firstInvocation: initial.binding.invocation, firstWriter: before.writer,
    });
    expect(second.run).not.toBe(initial.run);
    expect(second.binding.op).not.toBe(initial.binding.op);
    expect(second.binding.invocation).not.toBe(initial.binding.invocation);
    expect(second.binding.checkpoint).not.toBe(initial.binding.checkpoint);
    const result = model.requests[4].messages.findLast(m => m.role === "toolResult");
    expect(result).toMatchObject({ isError: false });
    expect(JSON.stringify(result)).toContain("derived");
    const text = result?.content.flatMap(piece => piece.type === "text" ? [piece.text] : []).join("");
    expect(text).toContain('"next":null');
    expect(text).toContain('"path":["derived"]');
    expect(JSON.stringify(result)).not.toMatch(/checkpoint|firstInvocation|firstWriter|continuity|digest|recipient/);
    await after.revise();
    await expect(after.send(selection)).rejects.toThrow("forbidden");
    await app.auth.endSession(app.auth.answer("page", token, "tcp")!.credential!.hash);
    expect(app.auth.answer("page", token, "tcp")).toBeNull();
    await expect(after.send(selection)).rejects.toThrow();
    await expect(after.send(selection, other)).rejects.toThrow("forbidden");
    expect(model.requests).toHaveLength(5);
  } finally {
    try { await bed.remove(); } finally { lock.release(); }
  }
});

test("signed page issuance lasts through later sign-ins and their expiry", async () => {
  const bed = await makeBed();
  try {
    const app = await bed.open({ config: { auth: { pageTokenMinutes: 1 } } });
    const issued = observePageIssues(app.auth, app.db);
    const session = await app.auth.mintSession("web shell");
    const credential = app.auth.answer("page", session.token, "tcp")!.credential!;
    expect(issued(credential, app.now())).toBeTrue();
    // More than the former eviction threshold, without keeping the
    // short sessions live for the whole lifetime of the web session.
    for (let i = 0; i < 10_000; i++) {
      if (i && i % 1000 === 0) bed.clock.now += 60_000;
      await app.auth.mintPageToken(OWNER, "extension");
    }
    bed.clock.now += 60_000;
    await app.auth.mintPageToken(OWNER, "extension");
    expect(app.auth.answer("page", session.token, "tcp")!.credential).toEqual(credential);
    expect(issued(credential, app.now())).toBeTrue();
    await app.auth.endSession(credential.hash);
    expect(issued(credential, app.now())).toBeFalse();
  } finally { await bed.remove(); }
});

test("signed page issuance follows the committing writer and mount", async () => {
  const bed = await makeBed();
  try {
    const app = await bed.open({ config: { auth: { pageTokenMinutes: 1 } } });
    const { auth, db } = app;
    const login = (page: { token: string }) => auth.answer("page", page.token, "tcp")!.credential!;
    const ordinary = await auth.mintSession("web shell");
    const prior = login(ordinary);
    expect(db.query("SELECT 1 FROM temp.sqlite_schema WHERE name = 'page_issue'").get()).toBeNull();
    const first = observePageIssues(auth, db);
    expect(first(prior, app.now())).toBeFalse();
    const old = login(await auth.mintSession("web shell"));
    expect(first(old, app.now())).toBeTrue();
    const pending = auth.mintSession("web shell");
    const issued = observePageIssues(auth, db);
    const queued = login(await pending);
    expect(first(old, app.now())).toBeFalse();
    const current = login(await auth.mintPageToken(OWNER, "extension"));
    expect(issued(current, app.now())).toBeTrue();
    for (const other of [prior, old, queued, { ...current, madeBy: "web shell" }, { ...current, until: old.until }]) {
      expect(issued(other, app.now())).toBeFalse();
    }
    expect(login(ordinary)).toEqual(prior);
    const counts = () => db.query(`SELECT (SELECT count(*) FROM main.page_token WHERE kind='page') AS pages,
      (SELECT count(*) FROM temp.page_issue) AS proofs`).get();
    expect(counts()).toEqual({ pages: 4, proofs: 2 });
    await app.writes.run(writer => writer.run(`CREATE TEMP TRIGGER cancel_issue AFTER INSERT ON page_issue
      BEGIN SELECT RAISE(ABORT, 'cancelled'); END;`));
    await expect(auth.mintSession("web shell")).rejects.toThrow("cancelled");
    expect(counts()).toEqual({ pages: 4, proofs: 2 });
    expect(issued(current, app.now())).toBeTrue();
    await app.writes.run(writer => writer.run("DROP TRIGGER temp.cancel_issue"));
    bed.clock.now = current.until!;
    expect(issued(current, app.now())).toBeFalse();
    const fresh = login(await auth.mintSession("web shell"));
    expect(counts()).toEqual({ pages: 4, proofs: 2 });
    expect(issued(fresh, app.now())).toBeTrue();
    await app.writes.run(writer => writer.run("UPDATE page_token SET made = made - 1 WHERE hash = ?", [fresh.hash]));
    expect(issued(fresh, app.now())).toBeFalse();
    await auth.endSession(fresh.hash);
    expect(counts()).toEqual({ pages: 3, proofs: 1 });
    expect(issued(fresh, app.now())).toBeFalse();
    const other = await makeBed();
    try {
      const separate = await other.open();
      const wrong = observePageIssues(auth, separate.db);
      expect(wrong(login(await auth.mintSession("web shell")), app.now())).toBeFalse();
      expect(counts()).toEqual({ pages: 4, proofs: 1 });
    } finally { await other.remove(); }
  } finally { await bed.remove(); }
});

for (const root of ["chat", "chatless"] as const) test("a signed " + root + " page recovers only the original lost Close across writers", async () => {
  const bed = await makeBed();
  const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  try {
    const { setup, first, auth, config, local } = await initialOwner(bed);
    const model = scriptedModel([{ pieces: [{ text: "B" }] }], { contextWindow: 128_000, maxTokens: 4000 });
    let approved = true;
    const open = async (cleanup?: (app: typeof setup) => Promise<void>) => {
      let turns: Turns | undefined;
      let physical: RetentionOwner | undefined;
      const retention = assistantRetention((_, owner) => {
        physical = owner;
        return authorityInputs(owner, () => turns, () => approved);
      });
      const composition = compose({ ...local, retention,
        harness: { models: { models: () => rigModels([model]), agentModel: async () => model.agentModel("off") } } });
      const app = await bed.open({ areas: composition.areas, config: { ...config, auth: { pageTokenMinutes: 1 } } });
      turns = composition.turns()!;
      await cleanup?.(app);
      const token = root === "chat" ? await app.auth.mintSession("web shell") : await app.auth.mintPageToken(OWNER, "extension");
      const auth = app.auth.answer("page", token.token, "tcp")!;
      const owner = physical!;
      const disk = owner.durable!;
      expect(disk).toBeDefined();
      expect(turns.env.durable).toBe(disk);
      expect(retainedDurable(app.db)).toBe(disk);
      async function cut() {
        const gate = await admitBackup(app);
        try {
          const writer = owner.issuingWriter!();
          expect(writer).toBeString();
          expect(gate.peers).toHaveLength(3);
          const files = new Map<string, string>();
          for (const peer of gate.peers) files.set(peer.store, await storeStamp(app.paths.files, peer));
          expect(gate.valid()).toBeTrue();
          expect(turns!.env.durable).toBe(disk);
          expect(retainedDurable(app.db)).toBe(disk);
          return { writer, files, account: owner.current() };
        } finally { gate.release(); }
      }
      await app.start();
      return { app, auth, turns, lane: turns.authority!, cut, http: token.token };
    };
    await prepareRetainedOwner(setup, first, auth);
    const row = (app: typeof setup, hash: string) => app.db.query<{ id: number; made: number }, [string]>(
      "SELECT rowid AS id,made FROM page_token WHERE hash=?").get(hash);
    const top = await setup.auth.mintSession("web shell");
    const topHash = setup.auth.answer("page", top.token, "tcp")!.credential!.hash;
    const old = row(setup, topHash)!;
    await setup.close();

    // Remove two rows after mount so the first signed command uses a
    // lower row number. On the next mount remove just the last one.
    const before = await open(async mounted => {
      if (root === "chat") bed.clock.now = top.expires;
      else {
        await mounted.auth.endSession(topHash);
        await mounted.auth.endSession(auth.credential!.hash);
      }
    });
    const { app, lane, turns } = before;
    expect(row(app, before.auth.credential!.hash)!.id).toBeLessThan(old.id);
    expect(row(app, topHash)).toBeNull();
    const shared = await lane.openThread!(before.auth, chat, signal);
    const alone = await lane.openThread!(before.auth, null, signal);
    const call = pageRoutes(before);
    const post = lane.post.bind(lane);
    const queued: Promise<void>[] = [];
    spyOn(lane, "post").mockImplementation((...args) => {
      const result = post(...args);
      queued.push(result);
      return result;
    });
    const opened = root === "chat" ? await call("POST", "", "", {}, { chat, message: "bay" })
      : await call("POST", "/:talk/messages", alone.session, {}, { message: "bay" });
    await Promise.all(queued);
    expect(queued).toHaveLength(1);
    const id = opened.talk.id;
    expect(id).not.toBe(shared.session);
    const original = app.db.query<{ original: string }, [string]>("SELECT original FROM talk_authorization WHERE user=?").get(OWNER)!;
    const saved: { original: OriginalTalk } = JSON.parse(original.original);
    expect(saved.original.request.scope.session).toBe(id);
    expect(saved.original.request.store).toBe(root === "chat" ? shared.store : alone.store);
    expect(retainedLink(app.db, OWNER, "session", id)).toBeTrue();
    const { run, scope } = saved.original.request;
    const { generation } = scope;
    const head = (await call("GET", "/:talk", id)).talk;
    expect(head.generation).toBe(generation);
    const { epoch, rev } = head;
    const close = { op: "retire", generation, epoch, rev };
    const api = turns.harness.talks!;
    let writes = 0;
    turns.harness.talks = { ...api, async closeThread(...args) {
      writes++;
      await api.closeThread!(...args);
      throw Error("lost");
    } };
    await expect(call("POST", "/:talk/close", id, close)).rejects.toThrow("unavailable");
    expect(writes).toBe(1);
    const receipt = await call("GET", "/:talk/close/:op", id, {}, undefined, close.op);
    expect(receipt.receipt.state).toBe("effective");
    const signed = await lane.closeIntent!({ user: OWNER, auth: before.auth, signal }, close.op);
    expect(signed?.close?.store).toBe(saved.original.request.store);
    expect(signed?.close?.writer).toBe(saved.original.request.writer);
    if (root === "chatless") {
      const catalog = signed!.close!.catalog!;
      expect(catalog.writer).toBe(saved.original.request.writer);
      expect(catalog.store).not.toBe(alone.store);
      expect(catalog.store).not.toBe(shared.store);
      expect(retainedLink(app.db, OWNER, "session", catalog.scope.session)).toBeTrue();
    }
    // The other store is enrolled but has never been posted to. Its first
    // head must be a cold miss, with the original writer still installed.
    const sibling = root === "chat" ? alone : shared;
    const prior = await before.cut();
    expect(prior.writer).toBe(signed!.close!.writer);
    await expect(call("GET", "/:talk/close/:op", sibling.session, {}, undefined, close.op)).rejects.toThrow("unknown");
    expect(lane.current()).toEqual(prior.account!.scope);
    const checked = await before.cut();
    expect(checked.writer).toBe(prior.writer);
    expect(prior.files.has(sibling.store)).toBeTrue();
    expect(checked.files.get(sibling.store)).toBe(prior.files.get(sibling.store));
    await expect(call("POST", "/:talk/close", id, { ...close, rev: "other" })).rejects.toThrow();
    expect((await call("POST", "/:talk/close", id, close)).receipt).toEqual(receipt.receipt);
    expect(writes).toBe(1);
    expect(lane.current()).toBeDefined();
    const next = await app.auth.mintSession("web shell");
    const current = app.auth.answer("page", next.token, "tcp")!;
    await app.auth.endSession(before.auth.credential!.hash);
    await expect(call("GET", "/:talk/close/:op", id, {}, undefined, close.op)).rejects.toThrow();
    expect(await lane.closeIntent!({ user: OWNER, auth: current, signal }, close.op)).toEqual(signed);
    const renewedPage = pageRoutes({ app, auth: current, http: next.token });
    await expect(renewedPage("GET", "/:talk/close/:op", shared.session, {}, undefined, close.op)).rejects.toThrow();
    const last = await app.auth.mintPageToken(OWNER, "extension");
    const retired = app.auth.answer("page", last.token, "tcp")!;
    const high = row(app, retired.credential!.hash)!;
    await app.close();
    const after = await open(async mounted => {
      if (root === "chat") await mounted.auth.endSession(retired.credential!.hash);
      else bed.clock.now = last.expires;
    });
    const issued = row(after.app, after.auth.credential!.hash)!;
    expect(issued.id).toBe(high.id);
    if (root === "chat") expect(issued.made).toBe(high.made);
    expect(row(after.app, retired.credential!.hash)).toBeNull();
    expect(after.app.auth.answer("page", last.token, "tcp")).toBeNull();
    expect(after.app.auth.answer("page", next.token, "tcp")).toEqual(current);
    const cold = await after.cut();
    expect(cold.writer).not.toBe(prior.writer);
    expect(cold.account!.revision).not.toBe(prior.account!.revision);
    expect(after.lane.current()).toEqual(prior.account!.scope);
    const intent = (auth: typeof current) => after.lane.closeIntent!({ user: OWNER, auth, signal }, close.op);
    await expect(intent(current)).rejects.toThrow("stale");
    await expect(intent(retired)).rejects.toThrow("forbidden");
    // A valid login committed outside this mount's Auth cannot supply
    // the issuance proof, even with a newer row and matching timestamp.
    const outside = await after.app.writes.run(db => insertPageToken(db, OWNER, "extension", 60_000, after.app.now()));
    const login = after.app.auth.answer("page", outside.token, "tcp")!;
    expect(row(after.app, login.credential!.hash)!.id).toBeGreaterThan(issued.id);
    await expect(intent(login)).rejects.toThrow("stale");
    await expect(intent({ ...after.auth, user: "other" })).rejects.toThrow("forbidden");
    approved = false;
    await expect(intent(after.auth)).rejects.toThrow("stale");
    approved = true;
    const renewed = (await intent(after.auth))!;
    expect(renewed.close!.writer).toBe(cold.writer!);
    expect(renewed.close!.scope).toEqual(signed!.close!.scope);
    if (root === "chatless") expect(renewed.close!.catalog!.writer).toBe(cold.writer!);
    const { target: destination, control, variant } = renewed;
    let admitted = false;
    await expect(after.lane.command(after.auth, destination, control, variant, signal, async () => {
      admitted = true;
    }, digest(signed))).rejects.toThrow();
    expect(admitted).toBeFalse();
    await expect(after.lane.command(after.auth, destination, { ...control, attempt: "other" }, variant,
      signal, async () => { admitted = true; }, digest(renewed))).rejects.toThrow();
    await expect(after.lane.command(after.auth, { ...destination, generation: "other" }, control, variant,
      signal, async () => { admitted = true; }, digest(renewed))).rejects.toThrow();
    expect(admitted).toBeFalse();
    await after.lane.command(after.auth, destination, control, variant, signal, async scope => {
      const candidate = { scope, control, variant, argsDigest: digest({ scope, control, variant }) };
      const owner = after.turns.env.owner!;
      expect(await owner.authorize(candidate, "admission")).toBeTrue();
      expect(await owner.authorize(candidate, "effect")).toBeFalse();
    }, digest(renewed));
    const again = pageRoutes(after);
    const reopened = after.turns.harness.talks!;
    after.turns.harness.talks = { ...reopened, async closeThread() { writes++; throw Error("duplicate"); } };
    await expect(pageRoutes({ app: after.app, auth: current, http: next.token })("GET", "/:talk/close/:op", id, {}, undefined, close.op))
      .rejects.toThrow("stale");
    const thread = await again("GET", "/:talk", id, { limit: 1 });
    expect(thread.talk).toMatchObject({ id, generation, epoch, state: "closed" });
    expect(thread.entries).toHaveLength(1);
    const target = { kind: "run", id: run, run, session: id, chat: scope.chat ?? null, generation, depth: "summary" } as const;
    const { watches } = after.turns.harness;
    const history = { ...target, operation: "run-heads" } as const;
    const heads = await after.lane.read(after.auth, history, signal,
      at => watches.runHeads!(at, run, { limit: 1, signal }));
    expect(heads.items).toHaveLength(1);
    expect(heads.items[0]).toMatchObject({ run, generation, state: "ended" });
    const seat = after.turns.env.authority!.seat!({ user: OWNER, session: id, chat: scope.chat })!;
    expect(seat.interrupted(run)).toBeFalse();
    const events = await after.lane.read(after.auth, { ...target, operation: "trace-page" }, signal,
      at => watches.tracePage!({ scope: at, run, generation }, { limit: 1, signal }));
    expect(events).toMatchObject({ run, generation, more: true });
    expect(events.items).toHaveLength(1);
    expect(events.items[0]!.kind).toBe("run_started");

    expect(await after.cut()).toEqual(cold);
    // Harness reads the receipt on the command seat. Its first opening
    // may create a WAL, but the other files and the repeat stay untouched.
    expect((await again("GET", "/:talk/close/:op", id, {}, undefined, close.op)).receipt).toEqual(receipt.receipt);
    const inspected = await after.cut();
    expect(inspected.writer).toBe(cold.writer);
    expect(inspected.account).toEqual(cold.account);
    for (const [store, stamp] of cold.files) {
      if (store !== renewed.close!.store) expect(inspected.files.get(store)).toBe(stamp);
      else expect(inspected.files.get(store)!.split("/")[0]).toBe(stamp.split("/")[0]);
    }
    expect((await again("POST", "/:talk/close", id, close)).receipt).toEqual(receipt.receipt);
    expect(writes).toBe(1);

    // Losing permission after admission must suppress even a completed
    // cold read. Neither a cancelled request nor a logout retires the owner.
    const cancel = new AbortController();
    let cancelled = false;
    await expect(after.lane.read(after.auth, history, cancel.signal, async at => {
      const reading = watches.runHeads!(at, run, { limit: 1, signal: cancel.signal });
      cancel.abort();
      const result = await reading;
      cancelled = result.unavailable === "cancelled" && !result.items.length;
      return result;
    })).rejects.toThrow("stale");
    expect(cancelled).toBeTrue();
    let read = false;
    await expect(after.lane.read(after.auth, history, signal, async at => {
      const result = await watches.runHeads!(at, run, { limit: 1, signal });
      read = result.items[0]?.run === run;
      await after.app.auth.endSession(after.auth.credential!.hash);
      return result;
    })).rejects.toThrow("stale");
    expect(read).toBeTrue();
    await expect(intent(after.auth)).rejects.toThrow("forbidden");
    await expect(again("GET", "/:talk", id, { limit: 1 })).rejects.toThrow();
    expect(seat.interrupted(run)).toBeFalse();
    expect(await after.cut()).toEqual(inspected);
    const archive = await after.app.hooks.assistant.backups!().make();
    const entries = await new Bun.Archive(await readFile(archive.path)).files();
    expect([...entries.keys()].filter(key => key.endsWith("/rph.sqlite"))).toHaveLength(3);
    expect(await after.cut()).toEqual(inspected);
    expect(after.app.db.query("SELECT COUNT(*) AS n FROM talk_authorization").get()).toEqual({ n: 2 });
    expect(model.requests).toHaveLength(1);
    const file = await after.turns.env.durable!.file(root === "chat" ? { user: OWNER, chat } : { user: OWNER, session: id });
    await after.app.close();
    // Even byte-identical content under the same name has a different birth.
    const displaced = join(bed.paths.root, "displaced");
    await rename(file, displaced);
    await writeFile(file, await readFile(displaced), { flag: "wx" });
    await expect(open()).rejects.toThrow();
  } finally {
    try { await bed.remove(); } finally { lock.release(); }
  }
});

for (const root of ["chat", "chatless"] as const) test("the retained page authenticates queued sends and both lost commands on " + root, async () => {
  const b = await fixture(false, true, root);
  const call = pageRoutes(b);
  const { harness, app, model, completions, receipts } = b;
  const selected = root === "chat" ? chat : null;
  try {
    const opened = await call("POST", "", "", {}, { chat: selected, message: "bay" });
    const id = opened.talk.id;
    await completions[0];
    if (!selected) await expect(call("POST", "/:talk/messages", id, {}, {
      message: "bay", correction: { id: "log", rev: "1" },
    })).rejects.toThrow("correction_unavailable");
    expect(opened.talk).toMatchObject({ chat: selected, first: "bay" });
    if (root === "chatless") expect(retainedLink(app.db, OWNER, "session", "catalog")).toBeTrue();
    expect(app.db.query("SELECT state FROM talk_authorization WHERE user=?").get(OWNER)).toEqual({ state: "closed" });
    await call("POST", "/:talk/messages", id, {}, { message: "coast" });
    await Promise.race([model.received(2), completions[1].then(() => { throw Error("ended"); })]);
    expect(receipts).toEqual([id, id]);
    const current = (await call("GET", "/:talk", id)).talk;
    expect(current.stoppable?.run).toBeString();
    const { generation, epoch, rev } = current;
    const close = { op: "retire", generation, epoch, rev };
    const api = harness.talks!;
    let writes = 0;
    harness.talks = { ...api, async closeThread(...args) {
      writes++;
      await api.closeThread!(...args);
      throw Error("lost");
    } };
    await expect(call("POST", "/:talk/close", id, { ...close, rev: "other" })).rejects.toThrow();
    expect(writes).toBe(0);
    await expect(call("POST", "/:talk/close", id, close)).rejects.toThrow("unavailable");
    expect(writes).toBe(1);
    b.state.conflict = true;
    await expect(call("GET", "/:talk/close/:op", id, {}, undefined, close.op)).rejects.toThrow();
    b.state.conflict = false;
    const recovered = await call("GET", "/:talk/close/:op", id, {}, undefined, close.op);
    expect(recovered.receipt.state).toBe("effective");
    const closed = await call("POST", "/:talk/close", id, close);
    expect(closed.receipt).toEqual(recovered.receipt);
    expect(writes).toBe(1);
    await expect(call("POST", "/:talk/close", session, close)).rejects.toThrow();
    const stop = { ...closed.talk.stoppable!, op: "halt" };
    const live = harness.live;
    let stops = 0;
    harness.live = { ...live, async command(...args) {
      stops++;
      await live.command!(...args);
      throw Error("lost");
    } };
    await expect(call("POST", "/:talk/stop", id, { ...stop, rev })).rejects.toThrow();
    await expect(call("POST", "/:talk/stop", session, stop)).rejects.toThrow();
    expect(stops).toBe(0);
    await expect(call("POST", "/:talk/stop", id, stop)).rejects.toThrow("unavailable");
    expect(stops).toBe(1);
    const stopped = await call("POST", "/:talk/stop", id, stop);
    expect(stopped).toMatchObject({ stopped: true, receipt: { state: "effective", requested: "stopTalk" } });
    expect(stops).toBe(1);
    await completions[1];
    await app.auth.endSession(b.auth.credential!.hash);
    await expect(call("POST", "/:talk/stop", id, stop)).rejects.toThrow();
    await expect(call("POST", "/:talk/messages", id, {}, { message: "lost" })).rejects.toThrow();
    const next = await b.reopen();
    const read = pageRoutes(next);
    await read("POST", "/:talk/messages", id, {}, { message: "again" });
    await next.completions[0];
    expect((await read("POST", "/:talk/close", id, close)).talk.state).toBe("open");
    expect((await read("POST", "/:talk/stop", id, stop)).receipt).toEqual(stopped.receipt);
    expect((await read("GET", "/:talk", id)).talk.state).toBe("open");
    expect(model.requests.length).toBe(3);
    expect(next.app.db.query("SELECT 1 FROM talk_authorization WHERE user=? AND original LIKE '%again%'").get(OWNER)).toBeNull();
    await expect(read("POST", "/:talk/stop", id, { ...stop, run: "other" })).rejects.toThrow();
    b.state.policy = false;
    await expect(read("POST", "/:talk/close", id, close)).rejects.toThrow();
    b.state.policy = true;
    expect(await next.lane.withdrawThread!({ auth: next.auth, user: OWNER, signal }, close.op)).toBeTrue();
    await expect(read("GET", "/:talk/close/:op", id, {}, undefined, close.op)).rejects.toThrow();
  } finally {
    b.waiting.open();
    await Promise.allSettled(completions);
  }
});

for (const root of ["chat", "chatless"] as const) test("normal shutdown checkpoints the queued original on " + root, async () => {
  const b = await fixture(false, true, root);
  const call = pageRoutes(b);
  const { app, auth, lane, completions, receipts, model } = b;
  const selected = root === "chat" ? chat : null;
  try {
    const { talk: { id } } = await call("POST", "", "", {}, { chat: selected, message: "bay" });
    await completions[0];
    await call("POST", "/:talk/messages", id, {}, { message: "coast" });
    const post = completions[1];
    await Promise.race([model.received(2), post.then(() => { throw Error("ended"); })]);
    const head = { kind: "talk", operation: "talk-head", depth: "summary", session: id, chat: selected, id } as const;
    const active = await lane.read(auth, head, signal, scope => b.harness.talks!.head!(scope));
    if ("unavailable" in active || !active.stoppable) throw Error("missing run");
    const run = active.stoppable.run;
    expect(active.view.run).toBe(run);
    const closing = app.close();
    expect(app.builds.barred).toBeTrue();
    expect(app.builds.writerBarred).toBeFalse();
    const late = call("POST", "/:talk/messages", id, {}, { message: "late" });
    const [result, end, refused] = await Promise.allSettled([post, closing, late]);
    expect(end.status).toBe("fulfilled");
    expect(refused.status).toBe("rejected");
    expect(app.builds.withdrawing.aborted).toBeTrue();
    expect(receipts).toEqual([id, id]);
    if (result.status === "rejected") throw result.reason;
    b.state.interrupted = run;
    const next = await b.reopen();
    const parked = await next.lane.read(next.auth, head, signal, scope => next.harness.talks!.head!(scope));
    if ("unavailable" in parked) throw Error(parked.unavailable);
    expect(parked.stoppable).toEqual(active.stoppable);
    expect(parked.view.run).toBeUndefined();
    const generation = active.generation;
    const trace = await next.lane.read(next.auth, { kind: "run", id: run, session: id, chat: selected, run, generation,
      depth: "summary", operation: "trace-page" }, signal, scope => next.harness.watches.tracePage!({ scope, run, generation }, {}));
    expect(trace.items.length).toBeGreaterThan(0);
    expect(trace.items.some(item => item.kind === "run_ended")).toBeFalse();
    expect(next.app.db.query("SELECT state FROM talk_authorization WHERE user=? AND run=?").get(OWNER, run))
      .toEqual({ state: "closed" });
    expect(next.receipts).toHaveLength(0);
    expect(model.requests).toHaveLength(2);
  } finally {
    b.waiting.open();
    await Promise.allSettled([...completions, app.close()]);
  }
});

test.each(["current", "policy", "credential", "forced"])("normal shutdown preserves only a verified original read (%s)", async mode => {
  const held = gate();
  const { app, auth, lane, state, send, port, model, reopen } = await fixture(false, true, undefined, held);
  const authorize = port.authorize.bind(port);
  let dispatched = 0;
  const approved = Promise.withResolvers<void>();
  spyOn(port, "authorize").mockImplementation(async (call, admission, proof) => {
    const plan = await authorize(call, admission, proof);
    if (admission && plan) {
      dispatched++;
      state.follow = true;
    }
    if (admission || !plan) approved.resolve();
    return plan;
  });
  const post = send("bay", { kind: "guide", tool: "todo" });
  try {
    await Promise.race([approved.promise, post]);
    expect(dispatched).toBe(1);
    await Promise.race([model.received(2), post]);
    expect(model.requests).toHaveLength(2);
    const row = app.db.query<{ run: string; original: string; binding: string; state: string }, [string]>(
      "SELECT run,original,binding,state FROM talk_authorization WHERE user=?").get(OWNER)!;
    expect(row.state).toBe("dispatched");
    const { run } = row;
    const memo: ReadBinding = JSON.parse(row.binding);
    const key = { run, session, chat, op: memo.op, invocation: memo.invocation, checkpoint: memo.checkpoint };
    if (mode === "credential") await app.auth.endSession(auth.credential!.hash);
    app.builds.stopping.addEventListener("abort", () => {
      if (mode === "policy") state.policy = false;
      if (mode === "forced") app.builds.close();
    }, { once: true });
    const closing = app.close();
    const [result, end, late, newPost] = await Promise.allSettled([
      post, closing, lane.receipt!(auth, key, "verify", signal), send(),
    ]);
    expect(end.status).toBe("fulfilled");
    expect(late.status).toBe("rejected");
    expect(newPost.status).toBe("rejected");
    if (mode === "current" && result.status === "rejected") throw result.reason;
    if (mode !== "current") expect(result.status).toBe("rejected");
    state.policy = true;
    const next = await reopen();
    const persisted = next.app.db.query("SELECT run,original,binding,state FROM talk_authorization WHERE user=? AND run=?")
      .get(OWNER, run);
    expect(persisted).toEqual({ ...row, state: mode === "current" ? "closed" : "dispatched" });
    const saved: { original: OriginalTalk } = JSON.parse(row.original);
    expect(await next.issuer.enroll!(saved.original.request, signal)).toBeUndefined();
    if (mode === "credential") await expect(next.lane.receipt!(auth, key, "verify", signal)).rejects.toThrow();
    else expect(await next.lane.receipt!(auth, key, "verify", signal)).toBe(mode === "current");
    expect(await next.lane.receipt!(next.auth, key, "verify", signal)).toBeFalse();
    expect(dispatched).toBe(1);
    expect(model.requests).toHaveLength(2);
  } finally {
    held.open();
    await Promise.allSettled([post, app.close()]);
  }
});

test.each(["bound", "dispatched"])("normal shutdown bars dispatch during the original read check (%s)", async phase => {
  const held = gate();
  const { app, auth, send, port, model, reopen, harness } = await fixture(false, true, undefined, held);
  const authorize = port.authorize.bind(port);
  const entering = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let refused = false;
  const list = harness.definitions.list.bind(harness.definitions);
  // Stop either before entering dispatch, or while its last registry
  // recheck is outstanding after the writer has recorded the attempt.
  let checking = false;
  spyOn(harness.definitions, "list").mockImplementation(async (...args) => {
    if (checking && phase === "dispatched" && app.db.query(
      "SELECT 1 FROM talk_authorization WHERE user=? AND state='dispatched'").get(OWNER)) {
      entering.resolve();
      await resume.promise;
    }
    return list(...args);
  });
  spyOn(port, "authorize").mockImplementation(async (call, admission, proof) => {
    if (!admission) return authorize(call, admission, proof);
    checking = true;
    if (phase === "bound") {
      entering.resolve();
      await resume.promise;
    }
    const plan = await authorize(call, admission, proof);
    refused = !plan;
    return plan;
  });
  const post = send("bay", { kind: "guide", tool: "todo" });
  try {
    await Promise.race([entering.promise, post]);
    const row = app.db.query<{ run: string; binding: string; state: string }, [string]>(
      "SELECT run,binding,state FROM talk_authorization WHERE user=?").get(OWNER)!;
    expect(row.state).toBe(phase);
    const closing = app.close();
    resume.resolve();
    const [result, end] = await Promise.allSettled([post, closing]);
    expect(end.status).toBe("fulfilled");
    expect(refused).toBeTrue();
    expect(result.status).toBe("rejected");
    const next = await reopen();
    expect(next.app.db.query("SELECT run,binding,state FROM talk_authorization WHERE user=?").get(OWNER)).toEqual(row);
    const memo: ReadBinding = JSON.parse(row.binding);
    const key = { session, chat, run: row.run, op: memo.op, invocation: memo.invocation, checkpoint: memo.checkpoint };
    expect(await next.lane.receipt!(auth, key, "verify", signal)).toBeFalse();
    expect(model.requests).toHaveLength(1);
  } finally {
    resume.resolve();
    held.open();
    await Promise.allSettled([post, app.close()]);
  }
});

test.each(["chat", "chatless", "forced", "active chat", "active chatless"])("a signed shutdown retains only the admitted checkpoint (%s)", async mode => {
  const bed = await makeBed();
  const lock = await takeFolderLock(bed.paths.root, "rpe serve", { waitMs: 0 });
  const held = gate();
  const release = Promise.withResolvers<void>();
  try {
    const { setup, first, auth, config, local } = await initialOwner(bed);
    const active = mode.startsWith("active ");
    const selected = mode.endsWith("chatless") ? null : chat;
    const prior = active ? undefined : await createRetainedThread(setup, first, auth, selected);
    if (active) await prepareRetainedOwner(setup, first, auth);
    await setup.close();
    const parents: AssistantParent[] = [];
    const entered = Promise.withResolvers<void>();
    const model = scriptedModel([() => {
      entered.resolve();
      return { pieces: [{ hold: held }, { text: "B" }] };
    }], { contextWindow: 128_000, maxTokens: 4000 });
    const open = async () => {
      let turns: Turns | undefined;
      const retention = active ? { work: Object.assign((...args: Parameters<typeof work>) => work(...args),
        { observeParent: (parent: AssistantParent) => { parents.push(parent); } }) }
        : assistantRetention((_, owner) => authorityInputs(owner, () => turns, () => true));
      const composition = compose({ ...local, retention,
        harness: { models: { models: () => rigModels([model]), agentModel: async () => model.agentModel("off") } } });
      const app = await bed.open({ areas: composition.areas, config });
      turns = composition.turns()!;
      const token = await app.auth.mintSession("web shell");
      if (active) await app.start();
      return { app, auth: app.auth.answer("page", token.token, "tcp")!, turns, lane: turns.authority!,
        http: active ? token.token : undefined };
    };
    const before = await open();
    const { app, lane } = before;
    const call = pageRoutes(before);
    const post = lane.post.bind(lane);
    const queued: Promise<void>[] = [];
    let placed = 0;
    spyOn(lane, "post").mockImplementation((who, session, text, sink, stop, stored, read) => {
      const result = post(who, session, text, sink, stop, () => { placed++; stored?.(); }, read);
      queued.push(result);
      return result;
    });
    const id = prior ? prior.session : (await call("POST", "", "", {}, { chat: selected, message: "bay" })).talk.id;
    if (prior) await call("POST", "/:talk/messages", id, {}, { message: "bay" });
    expect(queued).toHaveLength(1);
    await Promise.race([entered.promise, queued[0].then(() => { throw Error("ended"); })]);
    const row = app.db.query<{ run: string; original: string }, [string]>(
      "SELECT run,original FROM talk_authorization WHERE user=?").get(OWNER)!;
    const { original }: { original: OriginalTalk } = JSON.parse(row.original);
    const { run } = row;
    const { generation } = original.request.scope;
    const catalog = (mounted: typeof app) => mounted.db.query<{ store: string }, [string, string]>(
      "SELECT store FROM retention_store WHERE user=? AND catalog=?").get(OWNER, digest(selected));
    const shelf = catalog(app);
    expect(original.request.scope.session).toBe(id);
    expect(original.request.scope.chat ?? null).toBe(selected);
    expect(original.request.run).toBe(run);
    expect(shelf).not.toBeNull();
    expect(shelf!.store === original.request.store).toBe(selected !== null);
    if (active && selected === null) expect(parents).toHaveLength(0);
    if (active && selected !== null) {
      expect(parents).toHaveLength(1);
      expect(parents[0].current()?.producer.run).toBe(run);
      expect(parents[0].lost.aborted).toBeFalse();
    }
    if (mode === "forced") app.builds.stopping.addEventListener("abort", () => app.builds.close(), { once: true });
    else if (!active) {
      // Finish the actual reply, then start shutdown while the writer
      // is still checking the role for its final signed transaction.
      const checking = Promise.withResolvers<void>();
      const talks = before.turns.talks;
      const agent = talks.agent.bind(talks);
      spyOn(talks, "agent").mockImplementation(async (...args) => {
        const result = await agent(...args);
        checking.resolve();
        await release.promise;
        return result;
      });
      held.open();
      await Promise.race([checking.promise, queued[0].then(() => { throw Error("ended"); })]);
    }
    const closing = app.close();
    release.resolve();
    expect(app.builds.barred).toBeTrue();
    if (active && selected !== null) {
      expect(parents[0].lost.aborted).toBeTrue();
      expect(parents[0].current()).toBeUndefined();
    }
    const late = call("POST", "/:talk/messages", id, {}, { message: "late" });
    const [result, end, refused] = await Promise.allSettled([queued[0], closing, late]);
    expect(end.status).toBe("fulfilled");
    expect(refused.status).toBe("rejected");
    expect(placed).toBe(1);
    expect(model.requests).toHaveLength(1);
    // HTTP bars the late request before dispatch. Direct handlers reach
    // the lane, where the second post must reject before storage.
    if (active) {
      expect(held.isOpen).toBeFalse();
      expect(queued).toHaveLength(1);
    } else expect(await Promise.allSettled(queued.slice(1))).toMatchObject([{ status: "rejected" }]);
    expect(app.builds.withdrawing.aborted).toBeTrue();
    if (mode === "forced") expect(result.status).toBe("rejected");
    else if (result.status === "rejected") throw result.reason;
    const after = await open();
    try {
      expect(after.app.db.query("SELECT run,original,state FROM talk_authorization WHERE user=? LIMIT 2").all(OWNER))
        .toEqual([{ ...row, state: mode === "forced" ? "issued" : "closed" }]);
      expect(catalog(after.app)).toEqual(shelf);
      expect(after.auth.credential!.hash).not.toBe(before.auth.credential!.hash);
      const target = { kind: "run", id: run, session: id, chat: selected, run, generation, depth: "summary" } as const;
      const { watches } = after.turns.harness;
      if (active) {
        const heads = await after.lane.read(after.auth, { ...target, operation: "run-heads" }, signal,
          scope => watches.runHeads!(scope, run, { limit: 1, signal }));
        expect(heads.items).toMatchObject([{ run, generation, state: "parked", high: 3 }]);
      }
      const trace = await after.lane.read(after.auth, { ...target, operation: "trace-page" }, signal,
        scope => watches.tracePage!({ scope, run, generation }, { limit: 16, signal }));
      expect(trace.items.length).toBeGreaterThan(0);
      expect(trace.items.some(item => item.kind === "run_ended")).toBe(!active && mode !== "forced");
      if (active) {
        expect(trace).toMatchObject({ run, generation, more: false });
        expect(trace.items.map(item => item.kind)).toEqual(["run_started", "agent_started", "call_started"]);
        const read = pageRoutes(after);
        const page = await read("GET", "/:talk", id, { limit: 2 });
        expect(page.talk).toMatchObject({ id, generation, state: "open" });
        expect(page.entries).toMatchObject([{ kind: "user", text: "bay" }]);
        const list = await read("GET", "", "", { chat: selected ?? "none", limit: 2 });
        expect(list.items).toMatchObject([{ id, generation, state: "open" }]);
        expect(held.isOpen).toBeFalse();
      }
      expect(model.requests).toHaveLength(1);
    } finally { await after.app.close(); }
  } finally {
    held.open();
    release.resolve();
    try { await bed.remove(); } finally { lock.release(); }
  }
});

for (const posts of [1, 2]) test("the installed desk settles a scheduled write and its grouped Undo across " + posts + " post(s)", async () => {
  const desk: Desk = {};
  const { send, app, turns, model, state, lane, port } = await fixture(false, false, undefined, undefined, desk);
  let reversedReplay: boolean | undefined;
  if (posts === 1) {
    const execute = lane.desk!;
    let first: Parameters<NonNullable<typeof port.replay>> | undefined;
    lane.desk = async (ctx, name, args, run) => {
      const result = await execute(ctx, name, args, run);
      if (first) reversedReplay = await port.replay!(...first).then(() => true, () => false);
      else first = structuredClone([ctx.admission!, result.receipts!]);
      return result;
    };
  }
  const s = turns.store.user(OWNER);
  const rows = () => app.db.query<{ seq: number; original: string; outcome: string; settled: number }, [string]>(`
    SELECT r.seq,i.body AS original,r.body AS outcome,f.settled FROM effect_intent i JOIN effect_fence f ON f.intent=i.id
    JOIN effect_receipt r ON r.intent=i.id WHERE i.user=? ORDER BY r.seq`).all(OWNER);
  const history = () => rows().map(row => JSON.parse(row.outcome).receipt.state);
  const reverse = () => {
    expect(history()).toEqual(["pending", "committed"]);
    expect(s.headState(chat).state.world.time.paused).toBe(true);
    expect(s.ownerChanges(chat)).toHaveLength(2);
    const first = rows()[1]!;
    expect(first.settled).toBe(1);
    state.follow = true;
    desk.previous = { request: JSON.parse(first.original).request, receipt: { ...JSON.parse(first.outcome).receipt, seq: String(first.seq) } };
    return { pieces: [{ call: "gm_edit_undo", args: { edit: desk.previous.receipt.undoGroup! } }] };
  };
  if (posts === 2) model.add({ pieces: [{ text: "B" }] });
  model.add(reverse, { pieces: [{ text: "B" }] });
  await send();
  if (posts === 2) { state.follow = true; await send(); }
  expect(model.requests.flatMap(x => x.messages.filter(m => m.role === "toolResult" && m.isError))).toHaveLength(0);
  if (posts === 1) expect(reversedReplay).toBe(false);
  expect(history()).toEqual(["pending", "committed", "pending", "reversed", "committed"]);
  expect(s.headState(chat).state.world.time.paused).toBe(false);
  expect(s.ownerChanges(chat)).toHaveLength(4);
  const [, original, , reversed, inverse] = rows();
  const before = JSON.parse(original!.outcome);
  expect(before.receipt.changes).toEqual([before.receipt.destinationRef]);
  expect(before.result.members).toHaveLength(2);
  expect(JSON.parse(reversed!.outcome)).toEqual({ ...before, receipt: { ...before.receipt, state: "reversed", seq: String(original!.seq) } });
  expect(JSON.parse(inverse!.outcome).result.members).toHaveLength(2);
  expect(app.db.query("SELECT 1 FROM effect_pin").get()).toBeNull();
  expect(app.db.query("SELECT 1 FROM evidence_unplaced").get()).toBeNull();
  expect(app.db.query("SELECT 1 FROM evidence_retention WHERE kind='session' AND item=?").get(session)).toBeTruthy();
});

test("the installed desk compares the effective call and recovers the exact paired answer after a lost response", async () => {
  const { send, app, lane, turns, model, port } = await fixture(false, false, undefined, undefined, {});
  model.add({ pieces: [{ text: "B" }] });
  const authorize = port.authorize;
  let verified = 0, lost = 0, replayed = 0;
  const denied: boolean[] = [];
  spyOn(port, "authorize").mockImplementation(async (call, original, proof) => {
    if (proof && same(call.args, { control: "pause", to: true }) && proof.argsDigest === digest([call.args])) verified++;
    if (original && proof) {
      const attempts: Parameters<typeof authorize>[] = [
        [call, original], [call, original, { ...proof, identity: digest("other") }],
        [call, original, { ...proof, argsDigest: digest([{}]) }],
        [{ ...call, args: { control: "pause", to: false } }, original, proof],
        [{ ...call, gateArgs: { into: "other" } }, original, proof],
        [call, { ...original, approvals: [] }, proof],
        [call, { ...original, fences: original.fences.map(f => ({ ...f, bindingRev: "other" })) }, proof],
        [call, { ...original, intents: original.intents.map(i => ({ ...i, target: "other" })) }, proof],
      ];
      for (const input of attempts) denied.push(!await authorize(...input).catch(() => undefined));
    }
    return authorize(call, original, proof);
  });
  const execute = lane.desk!;
  lane.desk = async (ctx, name, args, run) => {
    const result = await execute(ctx, name, args, execution => {
      const effects = execution.effects;
      const commit = effects.commitEffect.bind(effects);
      spyOn(effects, "commitEffect").mockImplementation(async (...args) => {
        await commit(...args);
        lost++;
        throw Error("lost");
      });
      return run(execution);
    });
    const receipts = result.receipts!;
    const again = await port.replay!(ctx.admission!, receipts);
    if (same(result, again)) replayed++;
    denied.push(await port.replay!(ctx.admission!, receipts.map(r => ({ ...r, seq: "0" }))).then(() => false, () => true));
    denied.push(await execute(ctx, name, args, run).then(() => false, () => true));
    return result;
  };
  await send();
  expect({ verified, lost, replayed }).toEqual({ verified: 2, lost: 1, replayed: 1 });
  expect(denied).toEqual(Array(10).fill(true));
  expect(turns.store.user(OWNER).ownerChanges(chat)).toHaveLength(2);
  expect(app.db.query("SELECT settled FROM effect_fence").all()).toEqual([{ settled: 1 }]);
  expect(model.requests[1]?.messages.at(-1)).toMatchObject({ role: "toolResult", isError: false });
});

for (const fault of ["provenance", "revoked", "withdrawn", "changed custody"]) test("the installed desk rolls back on " + fault + " in the writer", async () => {
  const desk: Desk = {};
  const { send, app, lane, turns, model, state } = await fixture(false, false, undefined, undefined, desk);
  model.add({ pieces: [{ text: "B" }] });
  const execute = lane.desk!;
  let entered = 0;
  lane.desk = (ctx, name, args, run) => execute(ctx, name, args, execution => {
    const effects = execution.effects;
    const commit = effects.commitEffect.bind(effects);
    spyOn(effects, "commitEffect").mockImplementation((command, write, signal) =>
      commit(command, (...args) => {
        entered++;
        expect(app.db.inTransaction).toBe(true);
        if (fault === "changed custody") desk.changed = true;
        if (fault === "provenance") desk.missingProof = true;
        if (fault === "revoked") state.policy = false;
        if (fault === "withdrawn") state.revoked = true;
        return write(...args);
      }, signal));
    return run(execution);
  });
  const outcome = await send().then(() => "answered", () => "lost");
  expect(entered).toBe(1);
  if (outcome === "answered") expect(model.requests[1]?.messages.at(-1)).toMatchObject({ role: "toolResult", isError: true });
  const s = turns.store.user(OWNER);
  expect(s.ownerChanges(chat)).toHaveLength(0);
  expect(s.headState(chat).state.world.time.paused).toBe(false);
  expect(app.db.query("SELECT 1 FROM talk_change").get()).toBeNull();
  expect(app.db.query("SELECT 1 FROM effect_receipt WHERE json_extract(body,'$.receipt.state')='committed'").get()).toBeNull();
  expect(app.db.query("SELECT 1 FROM evidence_unplaced").get()).toBeNull();
});

test("the retained desk binds the first reservation and verifies its original after reopening", async () => {
  const desk: Desk = {};
  const { app, lane, auth, send, state, model, reopen, turns } = await fixture(false, true, undefined, undefined, desk);
  model.add({ pieces: [{ text: "B" }] });
  const execute = lane.desk!;
  let lost = 0;
  lane.desk = (ctx, name, args, run) => execute(ctx, name, args, execution => {
    const effects = execution.effects;
    const commit = effects.commitEffect.bind(effects);
    spyOn(effects, "commitEffect").mockImplementation(async (...args) => {
      await commit(...args);
      lost++;
      throw Error("lost");
    });
    return run(execution);
  });
  await send();
  expect(lost).toBe(1);
  const row = app.db.query<{ run: string; state: string; binding: string }, [string]>(
    "SELECT run,state,binding FROM talk_authorization WHERE user=?").get(OWNER)!;
  expect(row.state).toBe("closed");
  expect(model.requests[1]?.messages.at(-1)).toMatchObject({ role: "toolResult", isError: false });
  const { op, invocation, checkpoint } = JSON.parse(row.binding);
  const key = { chat, session, run: row.run, op, invocation, checkpoint };
  expect(turns.store.user(OWNER).ownerChanges(chat)).toHaveLength(2);
  expect(await lane.receipt!(auth, key, "verify", signal)).toBeTrue();
  const after = await reopen();
  expect(await after.lane.receipt!(auth, key, "verify", signal)).toBeTrue();
  expect(after.turns.store.user(OWNER).ownerChanges(chat)).toHaveLength(2);
  const journal = after.app.db.query<{ body: string }, [string]>(
    "SELECT body FROM effect_receipt WHERE user=? ORDER BY seq DESC LIMIT 1").get(OWNER)!;
  const { receipt, result } = JSON.parse(journal.body);
  expect(receipt.destinationRef).toEqual(receipt.changes[0]);
  expect(result.answer.content).toEqual(model.requests[1]?.messages.at(-1)?.content);
  expect(result.members.map((r: Ref) => Number(r.id)))
    .toEqual(after.turns.store.user(OWNER).ownerChanges(chat).map(c => c.id).sort((a, b) => a - b));
  expect(retainedSources(after.app.db, OWNER, chat, "run", key.run)).toBeTrue();
  expect(retainedLink(after.app.db, OWNER, "session", session)).toBeTrue();
  expect(retainedBackup(after.app.db, OWNER)).toBeTrue();
  expect(row.binding).not.toContain("control");
  expect(await after.lane.receipt!(auth, { ...key, checkpoint: "other" }, "verify", signal)).toBeFalse();
  desk.changed = true;
  expect(await after.lane.receipt!(auth, key, "verify", signal)).toBeFalse();
  desk.changed = false;
  state.revoked = true;
  expect(await after.lane.receipt!(auth, key, "verify", signal)).toBeFalse();
  state.revoked = false;
  expect(await after.lane.receipt!(auth, key, "withdraw", signal)).toBeTrue();
  expect(await after.lane.receipt!(auth, key, "verify", signal)).toBeFalse();
  expect(after.app.db.query("SELECT count(*) FROM effect_intent").values()).toEqual([[1]]);
  expect(after.app.db.query("SELECT count(*) FROM effect_receipt").values()).toEqual([[2]]);
  expect(after.app.db.query("SELECT 1 FROM evidence_unplaced").get()).toBeNull();
  expect(model.requests).toHaveLength(2);
});

test("the retained desk verifies the selected version on a second post and records grouped Undo", async () => {
  const desk: Desk = {};
  const { app, send, auth, lane, turns, model, state } = await fixture(false, true, undefined, undefined, desk);
  model.add({ pieces: [{ text: "B" }] });
  await send();
  const latest = () => app.db.query<{ run: string; binding: string; seq: number; edit: string }, [string]>(`
    SELECT a.run,a.binding,r.seq,json_extract(r.body,'$.receipt.undoGroup') AS edit
    FROM talk_authorization a JOIN effect_intent i ON a.user=i.user AND a.op=i.op
    JOIN effect_receipt r ON r.user=i.user AND r.intent=i.id WHERE a.user=? ORDER BY r.seq DESC LIMIT 1`).get(OWNER)!;
  const keyOf = (row: ReturnType<typeof latest>) => {
    const { checkpoint, op, invocation } = JSON.parse(row.binding);
    return { chat, session, checkpoint, op, invocation, run: row.run };
  };
  const first = latest();
  desk.reverse = { key: keyOf(first), seq: "0", edit: first.edit };
  await expect(send()).rejects.toThrow();
  expect(latest()).toEqual(first);
  expect(model.requests).toHaveLength(2);
  expect(turns.store.user(OWNER).ownerChanges(chat)).toHaveLength(2);
  desk.reverse.seq = String(first.seq);
  state.follow = true;
  model.add({ pieces: [{ call: "gm_edit_undo", args: { edit: first.edit } }] }, { pieces: [{ text: "B" }] });
  await send();
  expect(app.db.query("SELECT json_extract(body,'$.receipt.state') FROM effect_receipt ORDER BY seq").values().flat())
    .toEqual(["pending", "committed", "pending", "reversed", "committed"]);
  expect(turns.store.user(OWNER).ownerChanges(chat)).toHaveLength(4);
  expect(turns.store.user(OWNER).headState(chat).state.world.time.paused).toBe(false);
  expect(await lane.receipt!(auth, keyOf(first), "verify", signal)).toBeFalse();
  expect(await lane.receipt!(auth, keyOf(latest()), "verify", signal)).toBeTrue();
});

for (const fault of ["missing unit", "revoked"]) test("the retained desk refuses a " + fault + " grant", async () => {
  const desk: Desk = { withoutUnit: fault === "missing unit" };
  const { app, turns, lane, state, model, send } = await fixture(false, true, undefined, undefined, desk);
  model.add({ pieces: [{ text: "B" }] });
  let entered = false;
  const execute = lane.desk!;
  lane.desk = (ctx, name, args, run) => execute(ctx, name, args, execution => {
    const effects = execution.effects;
    const commit = effects.commitEffect.bind(effects);
    spyOn(effects, "commitEffect").mockImplementation((command, write, signal) =>
      commit(command, (...args) => {
        entered = app.db.inTransaction;
        state.revoked = true;
        return write(...args);
      }, signal));
    return run(execution);
  });
  const result = await send().then(() => "answered", () => "lost");
  if (result === "answered") expect(model.requests[1]?.messages.at(-1)).toMatchObject({ role: "toolResult", isError: true });
  expect(entered).toBe(fault === "revoked");
  if (desk.withoutUnit) {
    expect(desk.deniedUnit).toBeTrue();
    expect(app.db.query("SELECT 1 FROM effect_intent").get()).toBeNull();
  }
  expect(turns.store.user(OWNER).ownerChanges(chat)).toHaveLength(0);
  expect(turns.store.user(OWNER).headState(chat).state.world.time.paused).toBeFalse();
  expect(app.db.query("SELECT 1 FROM talk_change").get()).toBeNull();
  expect(app.db.query("SELECT 1 FROM effect_receipt WHERE json_extract(body,'$.receipt.state')='committed'").get()).toBeNull();
  expect(app.db.query("SELECT 1 FROM evidence_unplaced").get()).toBeNull();
});

test("the retained desk cannot use a guide read to authorize its scheduled write", async () => {
  const { app, turns, model, send } = await fixture(false, true, undefined, undefined, {});
  model.add({ pieces: [{ text: "B" }] });
  await send("bay", { kind: "guide", tool: "gm_time" });
  expect(model.requests[1]?.messages.at(-1)).toMatchObject({ role: "toolResult", isError: true });
  expect(app.db.query("SELECT state,binding FROM talk_authorization").all()).toEqual([{ state: "closed", binding: null }]);
  expect(app.db.query("SELECT 1 FROM effect_intent").get()).toBeNull();
  expect(turns.store.user(OWNER).ownerChanges(chat)).toHaveLength(0);
});
