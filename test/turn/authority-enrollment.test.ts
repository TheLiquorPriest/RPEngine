// §5.revisions. The app and Harness own the lane, page, operation and seat.
// The disposable writer holds the submission and templates before the tool runs.
import { afterEach, expect, spyOn, test } from "bun:test";
import { lstat, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { HostTool, JsonObject, Ref, ToolAdmission, TrustedRunScope } from "rp-harness/contract";
import { rigModels, scriptedModel } from "rp-harness/testing/rig";
import { compose } from "../../src/app/compose";
import { hashJson } from "../../src/shared/hash";
import { FIRST_REALITY } from "../../src/store/types";
import { inventedWorld } from "../store/fixtures";
import { deskResolution, deskTarget } from "../../src/turn/authority/producer";
import type { Admission, DeskGrant, LaneAuthority, Original, ProducerCall, RunnerRequest, TalkRead, TalkReceipt, Unit } from "../../src/turn/authority";
import { retainedBackup, retainedLink, retainedSources } from "../../src/app/retained";
import type { DeskIssuer } from "../../src/turn/authority/desk";
import { originalAuthority } from "../../src/turn/authority/original";
import { retentionAuthority, type EnrollmentOwner, type OriginalTalk, type ReadBinding, type ReadTemplate } from "../../src/turn/authority/enrollment";
import { digest, same } from "../../src/turn/evidence/scope";
import type { Turns } from "../../src/turn/lane";
import type { RetentionAuthority, RetentionConnect } from "../../src/turn/retention-install";
import type { RetentionOwner } from "../../src/turn/retention-issuer";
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
const tool: HostTool = { name: "correction_preview", family: "revisions", tier: "read", reading: true, replay: "safe",
  parameters: { type: "object", properties: { ref: { type: "string" }, rev: { type: "string" } }, required: ["ref", "rev"] },
  description: "", async run() { throw Error("unexpected"); } };

type Desk = {
  reverse?: { key: TalkReceipt; seq: string; edit: string };
  previous?: DeskGrant["previous"];
  missingProof?: boolean; changed?: boolean; withoutUnit?: boolean; deniedUnit?: boolean;
};
async function fixture(preview = false, production = false, desk?: Desk) {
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
    db.exec("CREATE INDEX IF NOT EXISTS job_by_state ON job(user,state)");
  });
  await base.harness.sessions.opensWith({ user: OWNER, chat, session }, chat);
  await initial.close();
  const { dev, ino } = await lstat(join(bed.paths.files, "chats", folder.character, folder.chat, "rph.sqlite"), { bigint: true });
  if (!production || desk) {
    const dir = join(bed.paths.files, ".agents", "assistant");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "tools.yml"), desk ? 'tools:\n  gm_time: "held"\n  gm_edit_undo: "held"\n' : 'tools:\n  todo: "held"\n  correction_preview: "held"\n');
  }
  let placed = false, conversation: number | undefined, task: number | undefined;
  const bindings: ReadBinding[] = [];
  const presses = new Map<string, Original>();
  const selections: boolean[] = [];
  const owner: RetentionOwner = {
    current: () => account, opened() {}, refresh() {}, refreshed() {}, async close() {},
    async resolve(location) {
      if (location.chat !== chat || location.session) return;
      return { file: { dev, ino }, origin: { kind: "talk", opened: 1 }, history: [], catalog: false,
        writer: {
          current: () => ({ user: OWNER, chat, session, store, writer, generation: account.scope.generation, attempt }),
          check(key) {
            if (!placed || key.kind !== "generation" || key.conversation <= 0 || key.task <= 0) return "unknown";
            conversation ??= key.conversation;
            if (key.conversation !== conversation) return "unknown";
            if (!task || state.follow && key.task !== task) { task = key.task; state.follow = false; }
            return task === key.task ? "owned" : "unknown";
          },
          interrupted: () => false,
        },
        async aliases() { return { items: [], done: true }; },
        async pending() { return { items: [], done: true }; },
      };
    },
  };
  const state = { missing: false, revoked: false, follow: false, releases: 0, registered: true, policy: true,
    change: (_original: OriginalTalk) => {}, afterBind: async () => {} };
  let scope: TrustedRunScope, saved: OriginalTalk | undefined, issuer: RetentionAuthority;
  const first: { call: string; args: JsonObject } = desk ? { call: "gm_time", args: { control: "pause", to: true } } : production ? { call: "tool_search", args: { guide: "todo" } }
    : preview ? { call: tool.name, args: { ref: "log", rev: "1" } } : { call: "todo", args: { items: [] } };
  const model = scriptedModel(desk ? [{ pieces: [first] }] : [{ pieces: [first] }, { pieces: [{ text: "B" }] }],
    { contextWindow: 128_000, maxTokens: 4000 });
  let turns: Turns | undefined;
  const connect: RetentionConnect = async app => {
    const input: Omit<EnrollmentOwner, "retain"> = {
      owner, turns: () => turns,
      limits: () => ({ rows: 50, bytes: 65536, scan: 120, preview: 64, chunk: 100, nodes: 1000, depth: 30,
        documentBytes: 262144, pieces: 8, observers: 3, graph: 12, inputBytes: 4096, minCheckMs: 5, maxCheckMs: 10, retryMs: 20 }),
      registry: () => ({ rev: "list", actions: desk ? ["gm_time", "gm_edit_undo"] : !production || state.policy ? ["post"] : [], roles: [], predicates: [] }),
      hold: async () => undefined, recover: async () => "unresolved",
      work: current => ({
        authorize: async () => ({ allowed: false, reason: "forbidden" }),
        resolveRecipient: async () => ({ resolved: false, reason: "unknown" }),
        checkBasis: (s, basis) => current()!.evidence.validate(s, basis),
        record: (s, event) => current()!.evidence.publish(s, event),
      }),
    };
    issuer = production ? originalAuthority(app, input) : retentionAuthority(app, {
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
          request, policy, registry: "list", account, submission: "entry", checkpoint: "receipt",
          origin: { attempt, assignment: "ship", session, talk: session, run },
          basis: { scope: scope.path, sources: [], reads: [], contracts: [] },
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
            await state.afterBind();
            return true;
          },
          visible: (db, who, to, value) => db === app.db && to === agent.id && same(who, scope)
            && (same(value, source) || same(value, policy)),
          external: (db, value) => db === app.db && (same(value, source) || state.policy && same(value, policy)) ? "current" : "unknown",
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
    return { owner, authority: issuer };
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
    const received: ReturnType<NonNullable<LaneAuthority["correction"]>>[] = [];
    const registered: HostTool = { ...tool, async run(_, ctx) {
      const proof = ctx.admission && lane.correction?.(ctx.admission);
      received.push(proof);
      if (proof) state.follow = true;
      return { content: [] };
    } };
    if (!production && !desk) spyOn(tools, "all").mockImplementation(async at => [...await all(at), ...state.registered ? [registered] : []]);
    const token = await app.auth.mintSession("web shell");
    const auth = app.auth.answer("page", token.token, "tcp")!;
    return { app, lane, authority, port, received, auth, turns, harness: turns.harness, issuer };
  };
  const firstOpen = await open();
  const { app, lane, auth } = firstOpen;
  scope = await lane.read(auth, { kind: "talk", operation: "talk-page", id: session, session, chat, depth: "summary" },
    signal, async scope => structuredClone(scope));
  const send = (message = "bay", read?: TalkRead) => lane.post(auth, session, message, {
    progress() {}, content() {}, finish() {}, error(e) { throw Error(JSON.stringify(e)); },
  }, signal, () => { placed = true; }, read);
  const resume = () => issuer.enroll!(structuredClone(saved!.request), signal);
  async function reopen() {
    await app.close();
    turns = undefined;
    return open();
  }
  return { ...firstOpen, model, bindings, scope, state, send, resume, reopen, presses, selections };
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

test("a scheduled host preview receives only the approved source and the original task", async () => {
  const { send, received, model, scope, bindings } = await fixture(true);
  await send();
  expect(received).toHaveLength(1);
  expect(model.requests).toHaveLength(2);
  const [memo] = bindings;
  expect(memo.template).toBe("preview");
  expect(received[0]).toEqual({
    source: ref(scope.path.space, "log"), version: "visible", firstInvocation: memo.invocation,
    checkpoint: memo.checkpoint, call: { name: tool.name, tier: "read", from: "host",
      args: { ref: "log", rev: "1" }, invocation: memo.invocation, op: memo.op },
  });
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
  await expect(send(message, { kind: "correction", source: ref("other", "missing") })).rejects.toThrow();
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

for (const posts of [1, 2]) test("the installed desk settles a scheduled write and its grouped Undo across " + posts + " post(s)", async () => {
  const desk: Desk = {};
  const { send, app, turns, model, state, lane, port } = await fixture(false, false, desk);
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
  const { send, app, lane, turns, model, port } = await fixture(false, false, {});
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
  const { send, app, lane, turns, model, state } = await fixture(false, false, desk);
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
  const { app, lane, auth, send, state, model, reopen, turns } = await fixture(false, true, desk);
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
  const { app, send, auth, lane, turns, model, state } = await fixture(false, true, desk);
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
  const { app, turns, lane, state, model, send } = await fixture(false, true, desk);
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
  const { app, turns, model, send } = await fixture(false, true, {});
  model.add({ pieces: [{ text: "B" }] });
  await send("bay", { kind: "guide", tool: "gm_time" });
  expect(model.requests[1]?.messages.at(-1)).toMatchObject({ role: "toolResult", isError: true });
  expect(app.db.query("SELECT state,binding FROM talk_authorization").all()).toEqual([{ state: "closed", binding: null }]);
  expect(app.db.query("SELECT 1 FROM effect_intent").get()).toBeNull();
  expect(turns.store.user(OWNER).ownerChanges(chat)).toHaveLength(0);
});
