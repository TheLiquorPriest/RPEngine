// Mounted Live pages over invented authority and public Harness ports. The
// lane supplies a fixed use separately from what the page actually sends.
import { expect, test } from "bun:test";
import type { ArtifactReply, ArtifactRevision, AuthorityUse, Basis, Page, Receipt, Ref, TrustedRunScope } from "rp-harness/contract";
import { RouteTable } from "../../src/app/routes";
import { artifactRoutes } from "../../src/turn/artifact-routes";
import { digest } from "../../src/turn/evidence/scope";
import type { PaneBinding, PaneHold, PanePorts } from "../../src/turn/panes/binding";
import { windowRoutes } from "../../src/turn/window-routes";
import { pathOf } from "../../src/ui/client";
import { callRoute, type Given } from "../app/call";
import { CHAT, SESSION, T0, USER } from "./usage-rig";

const space = "harbor", generation = "reader", id = "log/one", rev = "draft-1", op = "edit-1", aclRev = "access-1";
const path = { space, branch: "east", epoch: "fresh" };
const query = { ...path, session: SESSION, generation };
const user = USER;
const credential = { kind: "page", hash: digest("fixture"), madeBy: "fixture", until: null } as const;

// Supply a disposable page stamp to the existing in-process route fixture.
// Only the synthetic lane recognizes this caller. No auth service is running.
function callPage<R extends Parameters<typeof callRoute>[0]>(route: R, given: Given) {
  return callRoute<R>({ ...route, handle: (call: Parameters<R["handle"]>[0]) =>
    route.handle({ ...call, auth: { ...call.auth, credential } }) }, given);
}

const ref = (kind: string, key = id): Ref => ({ space, kind, id: key, rev, digest: digest([kind, key]) });
const definition = ref("definition", "log");
const grant = ref("grant", user);
const scope: TrustedRunScope = { host: "rpe", principal: user, user, session: SESSION, chat: undefined, path, generation, grant };
const meta = { scope: path, epoch: path.epoch, generation };
const key = "page/one";
const part = { ...ref("part"), part: key };
const basis: Basis = { scope: path, sources: [], reads: [], contracts: [] };
const artifact = ref("artifact");
const record: ArtifactRevision = { artifact: id, rev, definition, space, branch: path.branch, scope: path, author: user, at: T0,
  audience: [user], aclRev, parts: [part], contentDigest: artifact.digest, basis, origin: null, state: "draft" };
const receipt: Receipt = { op, index: 0, state: "committed", attempt: generation, seq: "1", changes: [artifact], prior: [], resultRefs: [artifact] };
const name = "quay/a%2Fb #雪";
const detail = { ...ref("window-part", "physical"), part: key };
const window = { id: detail.id, name, revision: "cut", membership: "member", access: "read", detail };
const params = { chat: CHAT, window: name };
const q = { scan: 3, limit: 3, bytes: 8192 };
const schema = { version: 1, storage: "document", fields: { title: "text" } } as const;
const work = { assignment: "route", attempt: "try" };
const workflow = ref("workflow", "log"), comparison = ref("comparison");
const workPath = { ...path, attempt: work.attempt };
const role = { space, kind: "role", id, part: "editor", rev: grant.rev, digest: digest([path, id, user, "editor", grant.rev]) };
const write = { op, basis, checkpoint: "registered", rights: ["read", "write", "lock", "sign", "bind"], aclRev, comparison, role } as const;
const bindingRev = "book";
const contractDigest = "contract";
const mark = { ref: ref("attestation"), artifact, definition, scope: path, by: user, role: role.part, kind: "lock",
  at: T0, op, index: 0, digest: ref("attestation").digest } as const;

function page<T>(items: T[], asOf = rev): Page<T> {
  return { ...meta, asOf, oldest: null, high: null, through: null, items, gaps: [], more: false };
}

type Action = Extract<AuthorityUse, { kind: "artifact" }>["action"];
function use(action: Action, args: unknown[], part?: string): AuthorityUse {
  return { kind: "artifact", action, target: { space, kind: "artifact-call", id: action, rev: generation,
    digest: digest([action, ...args]), part } };
}

function summary(kind: "window-head" | "window-page", section: string | null): AuthorityUse {
  const field = kind === "window-head" ? "head" : "page";
  const args = section ? [window.revision, section, { ...q, at: window.revision }] : [{ scan: q.scan, bytes: q.bytes }];
  return { kind: "detail", field, target: { space, kind: "window-call", id: name, rev: generation,
    digest: digest([field, name, ...args]) } };
}

function mount(allowed: AuthorityUse, pinned: TrustedRunScope = scope) {
  const state = { allowed, current: true, releases: 0, starts: 0, holds: 0, writes: 0, proven: true };
  const hold: PaneHold = {
    actor: user, scope: pinned, requestDigest: "", write, work, window, receipt,
    current: () => state.current, release: () => { state.releases++; },
    async run(call) { state.starts++; return call(state.allowed); },
  };
  const binding: PaneBinding = {
    limits: { boardReadRows: q.limit, boardReadBytes: q.bytes },
    async hold(auth, request, signal) {
      expect(signal.aborted).toBe(false);
      state.holds++;
      if (auth.user !== user || auth.credential !== credential || !state.proven) return;
      return { ...hold, requestDigest: digest(request) };
    },
  };
  const success = async (): Promise<ArtifactReply> => {
    state.writes++;
    return { ok: true, receipt, revision: record, affected: [] };
  };
  const ports: Required<PanePorts> = {
    windows: {
      async head() { return { ...meta, name, revision: window.revision, life: "chat" }; },
      async page(_s, _n, revision, section, input) {
        expect(input).toMatchObject({ ...q, at: revision });
        expect(section).toBe("parts");
        return { ...page([], revision), name, revision,
          items: [{ section: "parts", name: key, detail, version: 1, order: 1 }], more: true, next: "resume" };
      },
    },
    evidence: {
      async range(_s, target, field, request) {
        expect(target).toEqual(detail);
        expect(request).toMatchObject({ from: 0, to: 4, scan: q.scan, bytes: q.bytes });
        return { ...meta, field, revision: target.rev, from: 0, to: 2, total: 4, text: "🌊", missing: [], next: 2, cursor: "more" };
      },
    },
    artifacts: {
      async list() { return page([record]); },
      async history() { return page([record]); },
      async definitionAt() { return schema; },
      async diff() { return page([{ key, from: part }]); },
      async attestations() { return page([mark]); },
      async read(_s, _id, revision, field, request) {
        expect(request.cursor).toBe("more");
        return { ...meta, field, revision, from: 2, to: 4, total: 4, text: "ab", missing: [] };
      },
      create: success, revise: success, bind: success, amend: success, share: success,
      async sign() { state.writes++; return { ok: false, status: "conflict", receipt: { ...receipt, state: "conflict", seq: "0" }, checks: [] }; },
      async lock() {
        state.writes++;
        return { ok: true, receipt: { ...receipt, prior: [artifact], resultRefs: [artifact, mark.ref] }, revision: record, affected: [], attestation: mark };
      },
    },
    contracts: {
      async resolve() { return { status: "resolved", source: workflow, digest: contractDigest,
        effective: { version: 1, definitions: { log: schema }, uses: [] }, origins: { log: workflow } }; },
      async bindings() { return { ...page([], bindingRev), scope: workPath, bindingRev, items: [
        { id: "rule", state: "empty", workflow, contractDigest, work, scope: workPath, rev: bindingRev, basis, proof: comparison }] }; },
      async check(_s, w, action) { return { work: w, action, bindingRev, status: "missing", expected: [definition],
        source: workflow, owner: user, fixers: [user], checkedAt: T0, missing: [], fence: "private" }; },
      async rebind() {
        state.writes++;
        const result = { space, id: digest(work), rev: bindingRev, kind: "binding", digest: digest([work, bindingRev]) };
        return { ok: true, bindingRev, receipt: { ...receipt, attempt: work.attempt, resultRefs: [result] } };
      },
    },
  };
  const [head, range] = windowRoutes(ports, binding);
  const [list, history, read, stored, diff, marks, resolve, bindings, check, command, rebind, lookup] = artifactRoutes(ports, binding);
  const table = new RouteTable();
  table.add("turn", [head, range, list, history, read, stored, diff, marks, resolve, bindings, check, command, rebind, lookup]);
  expect(table.list().filter(r => r.access === "page")).toHaveLength(14);
  return { ports, state, hold, binding, head, range, list, history, read, stored, diff, marks, resolve, bindings, check, command, rebind, lookup };
}

test("window head, filtered cut and immutable Unicode detail require independent admission", async () => {
  const m = mount(summary("window-head", null), { ...scope, chat: CHAT });
  const encoded = pathOf(m.head.path, params).split("/").at(-1);
  expect(encoded).toBe(encodeURIComponent(name));
  expect(await callPage(m.head, { user, params, query })).toMatchObject({ name, revision: window.revision });
  const cut = { ...query, section: "parts", revision: window.revision };
  m.state.allowed = summary("window-page", "parts");
  expect(await callPage(m.head, { user, params, query: cut })).toMatchObject({ next: "resume", items: [{ detail }] });
  await expect(callPage(m.head, { user, params, query: { ...cut, cursor: "resume" } })).rejects.toMatchObject({ status: 409 });
  await expect(callPage(m.head, { user, params, query: { ...cut, revision: "prior" } })).rejects.toMatchObject({ status: 409 });
  m.state.allowed = { kind: "evidence", target: detail, action: "range" };
  const span = { ...query, ...detail, revision: window.revision, from: 0, to: 4 };
  expect(await callPage(m.range, { user, params, query: span })).toMatchObject({ text: "🌊", next: 2, cursor: "more" });
  await expect(callPage(m.range, { user, params, query: { ...span, digest: "other" } })).rejects.toMatchObject({ status: 404 });
  m.hold.window = { ...window, membership: "" };
  await expect(callPage(m.range, { user, params, query: span })).rejects.toMatchObject({ status: 404 });
  expect(m.state.releases).toBe(7);
  expect(m.state.starts).toBe(4);
});

test("artifact discovery, immutable schema, comparison, decisions and range never expose the basis", async () => {
  const m = mount(use("list", [q]));
  const result = await callPage(m.list, { user, query });
  expect(result.items[0]).toMatchObject({ artifact: id, rev, parts: [part] });
  expect(result.items[0]).not.toHaveProperty("basis");
  expect(result.items[0]).not.toHaveProperty("audience");
  const params = { id, rev };
  m.state.allowed = use("history", [id, q]);
  expect((await callPage(m.history, { user, query, params: { id } })).items).toEqual(result.items);
  m.state.allowed = use("definitionAt", [id, rev]);
  expect(await callPage(m.stored, { user, query, params })).toEqual(schema);
  m.state.allowed = use("diff", [id, rev, "other", { ...q, at: rev }]);
  expect((await callPage(m.diff, { user, params, query: { ...query, compare: "other" } })).items).toMatchObject([{ key }]);
  m.state.allowed = use("attestations", [artifact, { ...q, at: rev }]);
  expect((await callPage(m.marks, { user, params, query: { ...query, digest: artifact.digest } })).items[0]).not.toHaveProperty("op");
  m.state.allowed = use("read", [id, rev, key, { scan: q.scan, bytes: q.bytes, from: 2, to: 4 }]);
  const range = { ...query, part: key, from: 2, to: 4, cursor: "more" };
  expect(await callPage(m.read, { user, params, query: range })).toMatchObject({ text: "ab" });
  m.ports.artifacts.read = async () => ({ ...meta, field: key, revision: rev, from: 2, to: 4, text: "\ud800a", missing: [] });
  await expect(callPage(m.read, { user, params, query: range })).rejects.toMatchObject({ status: 409 });
  expect(m.state.releases).toBe(7);
});

const parts = [{ key, value: "entry", sources: [] }];
const base = { op, definition, artifact: id, basis };
const version = { op, definition, expectedRev: rev, aclRev };

test("standalone authoring pins changes to an original operation and exposes only a committed view", async () => {
  const m = mount(use("create", [{ ...base, expectedRev: null, parts }]));
  const create = { kind: "create", op, definition, expectedRev: null, parts };
  const submit = (body: unknown) => callPage(m.command, { user, params: { id }, query, body });
  expect(await submit(create)).toMatchObject({ ok: true, receipt: { state: "committed" }, revision: { rev } });
  await expect(submit({ ...create, role: "editor" })).rejects.toMatchObject({ status: 400 });
  await expect(submit({ ...create, op: "other" })).rejects.toMatchObject({ status: 404 });
  await expect(submit({ ...create, parts: [{ ...parts[0], value: "other" }] })).rejects.toMatchObject({ status: 404 });
  m.hold.write = { ...write, rights: ["read"] };
  await expect(submit(create)).rejects.toMatchObject({ status: 404 });
  m.hold.write = { ...write, checkpoint: "" };
  await expect(submit(create)).rejects.toMatchObject({ status: 404 });
  m.hold.write = write;
  m.state.allowed = use("revise", [{ ...base, expectedRev: "prior", parts }]);
  const revise = { ...version, kind: "revise", expectedRev: "prior", parts };
  await expect(submit({ ...revise, aclRev: "old" })).rejects.toMatchObject({ status: 409 });
  expect(m.state.writes).toBe(1);
  m.ports.artifacts.revise = async () => ({ ok: true, revision: { ...record, parent: "prior" },
    receipt: { ...receipt, prior: [{ ...artifact, rev: "prior" }] }, affected: [] });
  expect(await submit(revise)).toMatchObject({ ok: true, revision: { parent: "prior" } });
  m.ports.artifacts.revise = async () => ({ ok: true, revision: { ...record, parent: "prior" },
    receipt: { ...receipt, resultRefs: [] }, affected: [] });
  await expect(submit(revise)).rejects.toMatchObject({ status: 503 });
  expect(await callPage(m.lookup, { user, params: { op }, query })).toEqual({ op, state: "committed", index: 0 });
  m.hold.receipt = { ...receipt, state: "uncertain" };
  expect(await callPage(m.lookup, { user, params: { op }, query })).toMatchObject({ state: "uncertain" });
  await expect(callPage(m.lookup, { user, params: { op: "other" }, query })).rejects.toMatchObject({ status: 503 });
  expect(m.state.starts).toBe(4);
  expect(m.state.holds).toBe(m.state.releases);
});

test("lock, amendment and decision require the grant's assigned role and preserve refusals", async () => {
  const current = { ...base, expectedRev: rev };
  const m = mount(use("lock", [{ ...current, parts: [part], role: role.part }], role.part));
  const lock = { ...version, kind: "lock", parts: [part] };
  const submit = (body: unknown) => callPage(m.command, { user, params: { id }, query, body });
  m.hold.write = { ...write, role: undefined };
  await expect(submit(lock)).rejects.toMatchObject({ status: 404 });
  m.hold.write = { ...write, role: { ...role, rev: "withdrawn" } };
  await expect(submit(lock)).rejects.toMatchObject({ status: 404 });
  expect(m.state.writes).toBe(0);
  m.hold.write = write;
  expect(await submit(lock)).toMatchObject({ ok: true, attestation: { kind: "lock" } });
  const reasonRef = ref("reason");
  m.state.allowed = use("amend", [{ ...current, parts, lock: mark.ref, reasonRef }], role.part);
  const amendment = { ...record, rev: "repaired", parent: rev, reasonRef };
  m.ports.artifacts.amend = async () => ({ ok: true, revision: amendment, affected: [],
    receipt: { ...receipt, prior: [artifact], resultRefs: [{ ...artifact, rev: amendment.rev }] } });
  expect(await submit({ ...version, kind: "amend", lock: mark.ref, reasonRef, parts })).toMatchObject({ ok: true, revision: { reasonRef } });
  m.state.allowed = use("sign", [{ ...current, role: role.part, decision: "decline" }], role.part);
  const decide = { ...version, kind: "sign", decision: "decline" };
  await expect(submit({ ...decide, decision: "approve" })).rejects.toMatchObject({ status: 404 });
  expect(await submit(decide)).toEqual({ ok: false, status: "conflict", checks: [], receipt: { op, index: 0, state: "conflict" } });
  expect(m.state.holds).toBe(m.state.releases);
});

test("work reads and replacement bind the attempted work, exact comparison and check, never a fence", async () => {
  const m = mount(use("resolve", [workflow]), { ...scope, path: workPath });
  const params = { assignment: work.assignment };
  const workQuery = { ...query, attempt: work.attempt };
  expect(await callPage(m.resolve, { user, params: { id: workflow.id }, query: { ...workQuery, kind: workflow.kind, rev, digest: workflow.digest } }))
    .toMatchObject({ status: "resolved", definitions: [{ origin: workflow, definition: schema }] });
  m.state.allowed = use("bindings", [work, { ...q, at: bindingRev }]);
  const at = { ...workQuery, at: bindingRev };
  expect(await callPage(m.bindings, { user, params, query: at })).toMatchObject({ bindingRev, items: [{ state: "empty" }] });
  await expect(callPage(m.bindings, { user, params, query: { ...at, attempt: "another" } })).rejects.toMatchObject({ status: 409 });
  m.state.allowed = use("check", [work, "commit", bindingRev]);
  const check = await callPage(m.check, { user, params, query: { ...workQuery, action: "commit", bindingRev } });
  expect(check.status).toBe("missing");
  expect(check).not.toHaveProperty("fence");
  const held = { ...basis, scope: workPath };
  m.hold.write = { ...write, basis: held };
  const selection = { state: "declared", workflow, contractDigest, comparison, requirements: [{ state: "bound", artifact, use: "draft" }] };
  m.state.allowed = use("rebind", [op, null, { ...selection, work, basis: held }]);
  const body = { ...selection, op, expectedRev: null };
  await expect(callPage(m.rebind, { user, params, query: workQuery, body: { ...body, comparison: workflow } })).rejects.toMatchObject({ status: 409 });
  expect(await callPage(m.rebind, { user, params, query: workQuery, body })).toMatchObject({ ok: true, bindingRev });
  expect(m.state.writes).toBe(1);
  expect(m.state.holds).toBe(m.state.releases);
});

test("no fallback for missing identity, stale path, unavailable ports, revoked permission or over-budget disclosure", async () => {
  const m = mount(use("list", [q]));
  const request = { user, query };
  await expect(callRoute(m.list, request)).rejects.toMatchObject({ status: 404 });
  expect(m.state.holds).toBe(0);
  await expect(callPage(artifactRoutes(m.ports)[0], request)).rejects.toMatchObject({ status: 503 });
  await expect(callPage(artifactRoutes({}, m.binding)[0], request)).rejects.toMatchObject({ status: 503 });
  await expect(callPage(m.list, { user, query: { ...query, generation: "prior" } })).rejects.toMatchObject({ status: 409 });
  await expect(callPage(m.list, { user, query: { ...query, branch: "west" } })).rejects.toMatchObject({ status: 409 });
  await expect(callPage(m.list, { user, query: { ...query, cursor: "雪".repeat(3000) } })).rejects.toMatchObject({ status: 413 });
  m.ports.artifacts.list = async () => page([{ ...record, author: "雪".repeat(3000) }]);
  await expect(callPage(m.list, request)).rejects.toMatchObject({ status: 413 });
  m.ports.artifacts.list = async () => page([record, record, record, record]);
  await expect(callPage(m.list, request)).rejects.toMatchObject({ status: 409 });
  m.ports.artifacts.list = async () => ({ ...page([]), unavailable: "expired" });
  await expect(callPage(m.list, request)).rejects.toMatchObject({ status: 409 });
  m.ports.artifacts.list = async () => ({ ...page([]), more: true, next: "advance" });
  expect(await callPage(m.list, request)).toMatchObject({ items: [], more: true, next: "advance" });
  m.ports.artifacts.list = async () => { m.state.current = false; return page([record]); };
  await expect(callPage(m.list, request)).rejects.toMatchObject({ status: 409 });
  expect(m.state.holds).toBe(m.state.releases);
  m.state.proven = false;
  await expect(callPage(m.list, request)).rejects.toMatchObject({ status: 404 });
});

test("abort propagates through the actual handler and releases the hold once", async () => {
  const m = mount(use("list", [q]));
  const controller = new AbortController();
  const signal = controller.signal;
  const cause = new Error("closed");
  m.ports.artifacts.list = async (_s, request) => {
    expect(request.signal).toBe(signal);
    controller.abort(cause);
    return page([record]);
  };
  const auth = { user, listener: "tcp", access: "page", credential } as const;
  await expect(m.list.handle({ auth, user, query, signal, body: undefined, params: {} })).rejects.toBe(cause);
  expect(m.state.releases).toBe(1);
});

test("sharing checks the ACL transition and never delegates a missing permission", async () => {
  const recipient = "visitor", rights = ["read"];
  const m = mount(use("share", [{ ...base, expectedRev: rev, aclRev, recipient, rights }]));
  const body = { ...version, kind: "share", recipient, rights };
  const request = { user, params: { id }, query, body };
  await expect(callPage(m.command, request)).rejects.toMatchObject({ status: 404 });
  m.hold.write = { ...write, rights: ["read", "share"] };
  await expect(callPage(m.command, { ...request, body: { ...body, rights: ["write"] } })).rejects.toMatchObject({ status: 404 });
  expect(m.state.starts).toBe(0);
  const acl = { ...ref("acl"), rev: "access-2" };
  m.ports.artifacts.share = async () => ({ ok: true, revision: { ...record, aclRev: acl.rev }, affected: [],
    receipt: { ...receipt, prior: [artifact], resultRefs: [artifact, acl] } });
  expect(await callPage(m.command, request)).toMatchObject({ ok: true, revision: { aclRev: acl.rev } });
});

test("a binding receipt proves the actual work, use and pinned content", async () => {
  const held = { ...basis, scope: workPath };
  const selection = { state: "bound", work, workflow, contractDigest, basis: held, use: "draft", artifact };
  const m = mount(use("bind", [{ ...base, basis: held, expectedRev: rev, bindingRev, selection }]), { ...scope, path: workPath });
  m.hold.write = { ...write, basis: held };
  const body = { ...version, kind: "bind", ...work, workflow, contractDigest, bindingRev, use: "draft", artifact };
  const request = { user, params: { id }, query: { ...query, attempt: work.attempt }, body };
  const next = "book-2";
  const result = { space, id: digest(work), rev: next, kind: "binding", digest: digest([work, next]) };
  const link = { id: "draft", definition: "log@1", role: "editor", scope: "session", fresh: "pinned", before: ["save"],
    require: "present" } satisfies import("rp-harness/contract").Use;
  m.ports.artifacts.bind = async () => ({ ok: true, revision: { ...record, scope: workPath, basis: held },
    receipt: { ...receipt, attempt: work.attempt, prior: [artifact], resultRefs: [artifact, result] },
    affected: [{ ...selection, state: "bound", id: "rule", use: link, scope: workPath, rev: next }] });
  expect(await callPage(m.command, request)).toMatchObject({ ok: true, affected: [{ work, artifact, rev: next }] });
  result.id = digest({ ...work, attempt: "other" });
  await expect(callPage(m.command, request)).rejects.toMatchObject({ status: 503 });
  expect(m.state.holds).toBe(m.state.releases);
});
