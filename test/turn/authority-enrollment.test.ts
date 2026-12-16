// §5.revisions. The app and Harness own the lane, page, operation and seat.
// The disposable writer holds the submission and templates before the tool runs.
import { afterEach, expect, spyOn, test } from "bun:test";
import { lstat, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { HostTool, JsonObject, Ref, ToolAdmission, TrustedRunScope } from "rp-harness/contract";
import { gate, rigModels, scriptedModel, type Gate } from "rp-harness/testing/rig";
import { problemsOf, type RouteReply } from "../../src/app";
import type { talkRoutes } from "../../src/turn/talk-routes";
import type { App } from "../../src/app";
import type { CallAuth } from "../../src/app/routes";
import { compose } from "../../src/app/compose";
import type { LaneAuthority, Original, ProducerCall, RunnerRequest, TalkRead } from "../../src/turn/authority";
import { retainedBackup, retainedLink, retainedSources } from "../../src/app/retained";
import { originalAuthority } from "../../src/turn/authority/original";
import { retentionAuthority, type EnrollmentOwner, type OriginalTalk, type ReadBinding, type ReadTemplate } from "../../src/turn/authority/enrollment";
import { isRecord } from "../../src/shared/json";
import { bindCorrection, type CorrectionHold } from "../../src/turn/correction-reader";
import { EvidenceService } from "../../src/turn/evidence";
import { digest, same } from "../../src/turn/evidence/scope";
import type { Turns } from "../../src/turn/lane";
import type { RetentionAuthority, RetentionConnect, RetentionControl } from "../../src/turn/retention-install";
import type { RetentionOwner } from "../../src/turn/retention-issuer";
import { replyProblems } from "../app/call";
import { makeBed, OWNER, type Bed } from "../app/helpers";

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

async function existingThread() {
  const bed = await makeBed();
  beds.push(bed);
  const config = { lumiverse: { url: null, user: OWNER } };
  const offline: Parameters<typeof compose>[0] = { resumeOnStart: false, fetch: async () => { throw Error("offline"); } };
  const seed = compose(offline);
  const initial = await bed.open({ areas: seed.areas, config });
  const base = seed.turns()!;
  const folder = await base.chats.place(OWNER, chat, { character: null, chat: { name: chat } });
  await initial.writes.run(db => {
    base.store.user(OWNER).createChat({ id: chat });
    db.run("INSERT INTO talk VALUES(?,?,?,1)", [OWNER, session, chat]);
  });
  await base.harness.sessions.opensWith({ user: OWNER, chat, session }, chat);
  return { bed, initial, base, folder, config, offline };
}

async function fixture(preview = false, production = false, page?: "chat" | "chatless", held?: Gate) {
  const { bed, initial, base, folder, config, offline } = await existingThread();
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
  if (!production || preview) {
    const dir = join(bed.paths.files, ".agents", "assistant");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "tools.yml"), 'tools:\n  todo: "held"\n  correction_preview: "held"\n');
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
  const first: { call: string; args: JsonObject; id?: string } = production && !preview ? { call: "tool_search", args: { guide: "todo" } }
    : preview ? { call: tool.name, id: "preview", args: { ref: "log", rev: "1" } } : { call: "todo", args: { items: [] } };
  const next: JsonObject = {};
  const finish = { pieces: [...(held ? [{ hold: held }] : []), { text: "B" }] };
  const continuation = () => ({ pieces: [{ call: tool.name, args: next, id: "continuation" }] });
  const waiting = gate();
  const model = scriptedModel(preview ? [{ pieces: [first] }, finish, continuation, finish] : page ? [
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
      registry: () => ({ rev: "list", actions: !production || state.policy ? ["post"] : [],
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
    const tools = turns.env.tools!;
    const all = tools.all.bind(tools);
    if (!production) spyOn(tools, "all").mockImplementation(async at => (await all(at)).filter(t => state.registered || t.name !== tool.name));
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
    return { app, lane, authority, port, received, reads, auth, harness: turns.harness, issuer, completions, receipts };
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

function pageRoutes({ app, auth }: Pick<Awaited<ReturnType<typeof fixture>>, "app" | "auth">) {
  const routes = app.routes.fix();
  type Paths = ReturnType<typeof talkRoutes>;
  return async function call<S extends string>(method: "GET" | "POST", suffix: S, talk: string, query = {}, body?: unknown,
    op = "", stop = signal, entry = "") {
    const path = "/api/v1/talks" + suffix;
    const route = routes.get(path)?.get(method)?.route;
    if (!route || !("handle" in route)) throw Error("missing");
    if (route.body && problemsOf(route.body, body).length) throw Error("invalid");
    const reply = await route.handle({ params: { talk, op, entry }, query, body, user: OWNER, auth, signal: stop });
    type Reply = RouteReply<S extends "" ? Paths[1] : Extract<Paths[number], { path: `/api/v1/talks${S}` }>>;
    function valid(value: unknown): value is Reply {
      const problems = replyProblems(app, method + " " + path, value);
      expect(problems).toEqual([]);
      return !problems.length;
    }
    const sent: unknown = JSON.parse(JSON.stringify(reply));
    if (!valid(sent)) throw Error("unavailable");
    return sent;
  };
}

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
