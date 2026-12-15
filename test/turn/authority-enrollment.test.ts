// §5.revisions. The app and Harness own the lane, page, operation and seat.
// The disposable writer holds the submission and templates before the tool runs.
import { afterEach, expect, spyOn, test } from "bun:test";
import { lstat, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JsonObject, Ref, ToolAdmission, TrustedRunScope } from "rp-harness/contract";
import { rigModels, scriptedModel } from "rp-harness/testing/rig";
import type { App } from "../../src/app";
import type { CallAuth } from "../../src/app/routes";
import { compose } from "../../src/app/compose";
import type { LaneAuthority, ProducerCall, RunnerRequest } from "../../src/turn/authority";
import { retentionAuthority, type OriginalTalk, type ReadBinding, type ReadTemplate } from "../../src/turn/authority/enrollment";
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

async function fixture(preview = false) {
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
  await initial.close();
  const { dev, ino } = await lstat(join(bed.paths.files, "chats", folder.character, folder.chat, "rph.sqlite"), { bigint: true });
  if (preview) {
    const dir = join(bed.paths.files, ".agents", "assistant");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "tools.yml"), 'tools:\n  todo: "held"\n  correction_preview: "held"\n');
  }
  let placed = false, conversation: number | undefined, task: number | undefined;
  const bindings: ReadBinding[] = [];
  const owner: RetentionOwner = {
    current: () => account, opened() {}, refresh() { throw Error(); }, refreshed() { throw Error(); }, async close() {},
    async resolve(location) {
      if (location.chat !== chat || location.session) return;
      return { file: { dev, ino }, history: [], catalog: true, origin: { kind: "catalog" },
        writer: {
          current: () => ({ user: OWNER, chat, session: catalog, store, writer, generation: account.scope.generation, attempt }),
          check(key) {
            if (!placed || key.kind !== "generation" || key.conversation <= 0 || key.task <= 0) return "unknown";
            conversation ??= key.conversation;
            if (key.conversation !== conversation) return "unknown";
            if (!task || state.follow && key.task !== task) { task = key.task; state.follow = false; }
            return task === key.task ? "owned" : "unknown";
          },
          interrupted: () => false,
        },
        async aliases() { return { items: [{ session, origin: { kind: "talk", opened: 1 } }], done: true }; },
        async pending() { return { items: [], done: true }; },
      };
    },
  };
  const state: { missing: boolean; revoked: boolean; follow: boolean; releases: number; registered: boolean;
    prior?: () => Promise<void>; policy: boolean; change(original: OriginalTalk): void; intervene(): void; visible: boolean; version: string;
    causal: "current" | "unknown" | "changed"; afterBind(): Promise<void> } = {
    missing: false, revoked: false, follow: false, releases: 0, registered: true, policy: true,
    change: (_original: OriginalTalk) => {}, intervene: () => {}, visible: true, version: "visible",
    causal: "current", afterBind: async () => {} };
  let scope: TrustedRunScope, saved: OriginalTalk | undefined, issuer: RetentionAuthority;
  const first: { call: string; args: JsonObject } = preview ? { call: tool.name, args: { ref: "log", rev: "1" } } : { call: "todo", args: { items: [] } };
  const next: JsonObject = {};
  let following: { first: OriginalTalk; firstInvocation: string; bindings: ReadBinding[] } | undefined;
  const finish = { pieces: [{ text: "B" }] };
  const continuation = () => ({ pieces: [{ call: tool.name, args: next, id: "continuation" }] });
  const model = scriptedModel([async () => {
    if (!state.prior) return { pieces: [first] };
    await state.prior();
    return finish;
  }, () => state.prior ? continuation() : finish, () => state.prior ? finish : continuation(), finish],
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
        const memo = (following?.bindings ?? bindings).find(m => m.invocation === caller.admission?.invocation);
        const read = saved?.reads.find(r => r.id === memo?.template);
        if (!saved || !memo || !read?.correction || caller.run !== saved.request.run || !same(read.correction.source, source)) return;
        if (following && (!same(following.first.basis, saved.basis)
          || !same(following.first.reads.find(r => r.correction)?.correction?.source, source)
          || bindings.length !== 1 || bindings[0].invocation !== read.correction.firstInvocation)) return;
        const { invocation, op, checkpoint } = memo;
        return { ...common, checkpoint, basis: saved.basis, firstInvocation: read.correction.firstInvocation ?? invocation,
          call: { ...read.call, invocation, op } };
      };
      if (caller.kind === "assistant" && caller.admission) received.push(turns?.authority?.correction?.(caller.admission));
      return { evidence, current, coverage() { state.intervene(); return { active: [], owed: [], unknown: false }; }, release() {} };
    });
    issuer = retentionAuthority(app, {
      owner, turns: () => turns,
      limits: () => ({ rows: 50, bytes: 65536, scan: 120, preview: 64, chunk: 100, nodes: 1000, depth: 30,
        documentBytes: 262144, pieces: 8, observers: 3, graph: 12, inputBytes: 4096, minCheckMs: 5, maxCheckMs: 10, retryMs: 20 }),
      registry: () => ({ rev: "list", actions: ["post"], roles: [], predicates: [] }),
      hold: async () => undefined, recover: async () => "unresolved",
      work: current => ({
        authorize: async () => ({ allowed: false, reason: "forbidden" }),
        resolveRecipient: async () => ({ resolved: false, reason: "unknown" }),
        checkBasis: (s, basis) => current()!.evidence.validate(s, basis),
        record: (s, event) => current()!.evidence.publish(s, event),
      }),
      async retain({ run }) {
        if (state.missing) return;
        const space = scope.path.space;
        const source = ref(space, "log");
        const policy = ref(space, "read");
        const request: RunnerRequest = { scope, root: session, store, writer, run, agent,
          inputDigest: digest([session, run, agent.definition, following ? "inlet" : "bay", null]) };
        const retained = following?.bindings ?? bindings;
        const original: OriginalTalk = saved ?? {
          request, policy, registry: "list", account, submission: following ? "next" : "entry", checkpoint: "receipt",
          origin: { attempt, assignment: "ship", session, talk: session, run },
          basis: basis(scope),
          record: { role: "lead", session, parts: [], withdrawn: [], proofs: [source] },
          reads: [structuredClone(stock), { id: "preview", family: tool.family,
            call: { name: tool.name, tier: "read", from: "host", args: following ? { ...next } : { ref: source.id, rev: source.rev } },
            correction: { source, version: "visible", firstInvocation: following?.firstInvocation } }],
        };
        state.change(original);
        return {
          current: db => db === app.db && !state.revoked ? { original, bindings: retained } : undefined,
          async bind(binding, stop, live) {
            if (stop.aborted || !live()) return false;
            if (retained.some(b => b.op === binding.op || b.invocation === binding.invocation || b.template === binding.template)) return false;
            retained.push(binding);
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
    return { owner, authority: issuer, installed(control) { installation = control; } };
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
    spyOn(tools, "all").mockImplementation(async at => (await all(at)).filter(t => state.registered || t.name !== tool.name));
    const reader = app.hooks.assistant.correctionPreview!()!;
    const reads = spyOn(reader, "read");
    return { app, lane, authority, port, reads };
  };
  const { app, lane, authority, port, reads } = await open();
  const token = await app.auth.mintSession("web shell");
  const auth = app.auth.answer("page", token.token, "tcp")!;
  scope = await lane.read(auth, { kind: "talk", operation: "talk-page", id: session, session, chat, depth: "summary" },
    signal, async scope => structuredClone(scope));
  pageAuth = auth;
  pageScope = await lane.read(auth, { kind: "talks", operation: "talk-heads", id: chat, chat, depth: "summary" },
    signal, async scope => structuredClone(scope));
  const source = ref(scope.path.space, "log");
  const path = "/api/v1/chats/:chat/evidence/:id/impact";
  async function page(after?: string, rev = source.rev) {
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
  const send = (message = "bay") => lane.post(auth, session, message, {
    progress() {}, content() {}, finish() {}, error(e) {
      throw Error(JSON.stringify(e));
    },
  }, signal, () => { placed = true; task = undefined; });
  async function more(cursor: string, firstInvocation: string) {
    Object.assign(next, { ref: source.id, rev: source.rev, cursor });
    if (!saved) throw Error();
    following = { first: saved, firstInvocation, bindings: [] };
    saved = undefined;
    placed = false;
    await send("inlet");
    return following.bindings;
  }
  const resume = () => issuer.enroll!(structuredClone(saved!.request), signal);
  async function reopen() {
    await app.close();
    turns = undefined;
    return open();
  }
  return { app, model, lane, authority, port, bindings, scope, state, send, resume, received, reopen, reads, page, more };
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

test("a scheduled host preview receives only the approved source and the original task", async () => {
  const { app, send, received, model, scope, bindings, reads, page, more } = await fixture(true);
  await send();
  const projected = await reads.mock.results[0]?.value;
  expect(projected).toMatchObject({ items: [{ edges: [{ id: "derived", category: "dependent" }] }] });
  expect(received).toHaveLength(1);
  const head = await page();
  if (!isRecord(projected) || typeof projected.next !== "string" || typeof head.next !== "string") throw Error();
  expect(head.items).toEqual(projected.items);
  await expect(page(projected.next)).rejects.toThrow("correction_stale");
  expect((await page(head.next)).items).toMatchObject([{ path: ["derived"] }]);
  expect(model.requests).toHaveLength(2);
  const [memo] = bindings;
  expect(memo.template).toBe("preview");
  expect(received[0]).toEqual({
    source: ref(scope.path.space, "log"), version: "visible", firstInvocation: memo.invocation,
    checkpoint: memo.checkpoint, call: { name: tool.name, tier: "read", from: "host",
      args: { ref: "log", rev: "1" }, invocation: memo.invocation, op: memo.op },
  });
  const answer = model.requests[1].messages.findLast(message => message.role === "toolResult");
  expect(JSON.stringify(answer)).toContain(projected.next);
  expect(answer).toMatchObject({ isError: false });
  expect(JSON.stringify(answer)).not.toMatch(/checkpoint|firstInvocation|digest|collection|recipient/);
  const [attempt, selected, query] = reads.mock.calls[0];
  if (attempt.kind !== "assistant" || !attempt.admission) throw Error();
  expect(attempt.admission.invocation).toBe(memo.invocation);
  expect(await app.hooks.assistant.correctionPreview!()!.read(attempt, selected, query, signal))
    .toEqual({ code: "correction_unavailable" });
  const [second] = await more(projected.next, memo.invocation);
  expect(second.invocation).not.toBe(memo.invocation);
  expect(second.checkpoint).not.toBe(memo.checkpoint);
  expect(received[1]?.firstInvocation).toBe(memo.invocation);
  expect(await reads.mock.results.at(-1)?.value).toMatchObject({ items: [{ path: ["derived"] }], next: null });
  expect(model.requests).toHaveLength(4);
});

// Exercise the reader boundary with a separately enrolled prior read. As
// in the dispatch checks below, the fixture supplies its first task. The
// continuation is scheduled by Harness with the actual returned cursor.
test("a scheduled continuation requires the prior dispatch and a fresh approval", async () => {
  const { app, send, state, authority, scope, port, reads, more, received, bindings, model } = await fixture(true);
  const reader = app.hooks.assistant.correctionPreview!()!;
  state.prior = async () => {
    const held = await authority.acquire();
    if (!held || "root" in held.origin || !held.run) throw Error();
    try {
      const args = { ref: "log", rev: "1" };
      const call: ProducerCall = { name: tool.name, from: "host", tier: "read", args, op: "lookup", invocation: "prior" };
      const approval = await port.authorize(call);
      if (!approval) throw Error();
      const admission: ToolAdmission = { scope, basis: held.basis, work: held.origin, invocation: call.invocation, op: call.op,
        intents: [], fences: [], approvals: approval.approvals };
      const caller = { kind: "assistant", scope: { user: OWNER, chat, session }, agent, run: held.run, callId: "entry",
        admission } satisfies Parameters<typeof reader.read>[0];
      const unavailable = { code: "correction_unavailable" } satisfies Awaited<ReturnType<typeof reader.read>>;
      expect(await reader.read(caller, chat, args, signal)).toEqual(unavailable);
      expect(await port.authorize(call, admission)).toEqual(approval);
      for (const change of [{ approvals: [] }, { op: "other" }, { invocation: "other" }]) {
        expect(await reader.read({ ...caller, admission: { ...admission, ...change } }, chat, args, signal)).toEqual(unavailable);
      }
      expect(await reader.read(caller, chat, { ...args, rev: "2" }, signal)).toEqual(unavailable);
      const value = await reader.read(caller, chat, args, signal);
      if ("code" in value) throw Error();
      expect(await reader.read(caller, chat, args, signal)).toMatchObject({ items: value.items });
    } finally { held.release(); }
  };
  await send();
  const projected = await reads.mock.results.at(-1)?.value;
  if (!isRecord(projected) || typeof projected.next !== "string") throw Error();
  expect(bindings[0].invocation).toBe("prior");
  const [bound] = await more(projected.next, bindings[0].invocation);
  expect(received).toHaveLength(3);
  expect(received[2]?.firstInvocation).toBe("prior");
  expect(received[2]?.call.invocation).toBe(bound.invocation);
  expect(bound.checkpoint).not.toBe(bindings[0].checkpoint);
  expect(await reads.mock.results.at(-1)?.value).toMatchObject({ items: [{ path: ["derived"] }], next: null });
  expect(model.requests).toHaveLength(3);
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
        version: "visible", firstInvocation: call.invocation });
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
