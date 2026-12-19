// §5.contracts and §5.4. The same library works inside and outside a turn.
// Read a pinned schema or field independently. Bindings never confer access.
import { route, shape } from "../app";
import { isRecord } from "../shared/json";
import type { PaneAttestations, PaneBindings, PaneCheck, PaneDefinition, PaneDiff, PaneReceipt,
  PaneResolution, PaneResult, PaneRevisions } from "../shared/panes";
import { nonblank } from "./evidence/journal";
import { address, get, id, location, opt, rangeReply, span } from "./window-routes";
import { digest } from "./evidence/scope";
import { RouteError, type CallAuth } from "../app";
import type { PaneBindingRow, PaneRevision, PaneLocation } from "../shared/panes";
import type { SessionClient } from "rp-harness/client";
import type { Turns } from "./lane";
const ref = shape.object({ space: id, kind: id, id, rev: id, part: opt, digest: id });
const parts = shape.list(shape.object({ key: id, value: shape.json(), sources: shape.list(ref) }));
const version = { op: id, definition: ref, expectedRev: id, aclRev: id };
const workflow = { workflow: ref, contractDigest: id };
const prior = { op: id, expectedRev: shape.nullable(id), ...workflow, comparison: ref };
export const commandBody = shape.union(
  shape.object({ kind: shape.literal("create"), op: id, definition: ref, expectedRev: shape.literal(null), parts }),
  shape.object({ kind: shape.literal("revise"), ...version, parts }),
  shape.object({ kind: shape.literal("amend"), ...version, lock: ref, reasonRef: ref, parts, relock: shape.optional(shape.yesNo()) }),
  shape.object({ kind: shape.literal("lock"), ...version, parts: shape.list(ref) }),
  shape.object({ kind: shape.literal("sign"), ...version, decision: shape.oneOf("approve", "decline") }),
  shape.object({ kind: shape.literal("share"), ...version, recipient: id,
    rights: shape.list(shape.oneOf("read", "write", "lock", "sign", "interpret", "share", "bind")) }),
  shape.object({ kind: shape.literal("bind"), ...version, ...workflow, assignment: id, attempt: id, piece: opt,
    bindingRev: id, use: id, artifact: ref }),
);
export const rebindBody = shape.union(
  shape.object({ state: shape.literal("empty"), ...prior, proof: ref }),
  shape.object({ state: shape.literal("declared"), ...prior, requirements: shape.list(shape.union(
    shape.object({ state: shape.literal("pending"), use: id }),
    shape.object({ state: shape.literal("bound"), use: id, artifact: ref }),
  )) }),
);
const where = { ...location, chat: opt };
const workQuery = { ...where, attempt: id, piece: opt };
const post = { ...get, method: "POST" } as const;
const isPage = (v: unknown) => isRecord(v) && isRecord(v.scope) && nonblank(v.generation)
  && typeof v.asOf === "string" && Array.isArray(v.items) && Array.isArray(v.gaps) && v.more === nonblank(v.next);
const revisions = shape.carried<PaneRevisions>("PaneRevisions", "../panes", "Accessible artifact revisions in storage order.",
  "artifact revisions", (v): v is PaneRevisions => isPage(v));
const diff = shape.carried<PaneDiff>("PaneDiff", "../panes", "Changed part references between two revisions.",
  "part changes", (v): v is PaneDiff => isPage(v));
const attestations = shape.carried<PaneAttestations>("PaneAttestations", "../panes", "Locks and decisions on this revision.",
  "attestations", (v): v is PaneAttestations => isPage(v));
const bindings = shape.carried<PaneBindings>("PaneBindings", "../panes", "The reviewed selection for this work.",
  "bindings", (v): v is PaneBindings => isPage(v) && isRecord(v) && (v.bindingRev === null || nonblank(v.bindingRev)));
const definition = shape.carried<PaneDefinition>("PaneDefinition", "../panes", "The schema stored with this revision.",
  "a schema", (v): v is PaneDefinition => isRecord(v) && Number.isSafeInteger(v.version) && (isRecord(v.fields) || Array.isArray(v.parts)));
const resolved = shape.carried<PaneResolution>("PaneResolution", "../panes", "Effective definitions and their origins.",
  "a resolution", (v): v is PaneResolution => isRecord(v) && nonblank(v.status));
const checked = shape.carried<PaneCheck>("PaneCheck", "../panes", "Evidence for a protected operation at a binding revision.",
  "a check", (v): v is PaneCheck => isRecord(v) && nonblank(v.status) && nonblank(v.bindingRev) && Array.isArray(v.missing));
const observed = shape.carried<PaneReceipt>("PaneReceipt", "../panes", "Recorded state of an artifact operation.",
  "a receipt", (v): v is PaneReceipt => isRecord(v) && nonblank(v.op) && v.index === 0 && nonblank(v.state));
const result = shape.carried<PaneResult>("PaneResult", "../panes", "An artifact or selection result with its operation state.",
  "an operation result", (v): v is PaneResult => isRecord(v) && observed.holds(v.receipt)
    && (v.ok === true ? isRecord(v.revision) || nonblank(v.bindingRev) : v.ok === false && Array.isArray(v.checks)));

type Item = Awaited<ReturnType<SessionClient["listArtifacts"]>>["items"][number];
const schema: PaneDefinition = { version: 1, storage: "document", fields: { text: "text" } };
export function artifactRoutes(turns: Turns) {
  async function reader(call: { auth: CallAuth; signal: AbortSignal; query: PaneLocation }) {
    const { user } = call.auth, { session, turn } = call.query;
    const ctx = address(turns, call, call.query);
    await ctx.check();
    const ref = (kind: string, id: string, rev: string) => ({ space: ctx.scope.space, kind, id, rev, digest: digest([session,kind,id,rev]) });
    const revision = ({ id, kind, revision, locked }: Item): PaneRevision => ({
      artifact: id, rev: String(revision), definition: ref("definition",kind,"1"), author: "author", at: 0,
      aclRev: ctx.generation, parts: [{ ...ref("part",id,String(revision)), part: "text" }],
      contentDigest: digest([session,id,revision]), origin: null, state: locked ? "locked" : "draft",
    });
    const visit = <T>(fn: (c: SessionClient, conversationId?: number) => Promise<T>) => ctx.visit(async c => {
      const conversation = c.getSnapshot().actors.find(a => a.id === "author");
      return fn(c, conversation?.conversationId);
    });
    async function read(id: string, rev?: string, includeHistory = false) {
      const item = await visit((c,conversationId) => c.readArtifact({ id, conversationId,
        revision: rev === undefined ? undefined : Number(rev), includeHistory, historyLimit: ctx.limit }));
      if (!item) throw new RouteError(404, "missing");
      return item;
    }
    async function list() {
      const result = await visit((c,conversationId) => c.listArtifacts({ conversationId, limit: ctx.limit }));
      if (turn && result.turnId && result.turnId !== turn) throw new RouteError(409, "stale");
      return result;
    }
    const key = (op: string) => "artifact/" + digest([session,turn ?? null,op]);
    const receipt = async (op: string) => {
      const row = await turns.env.store.get({ user }, key(op));
      if (!isRecord(row) || !observed.holds(row.receipt)) throw new RouteError(404,"missing");
      const value = row.receipt as unknown as PaneReceipt;
      return value;
    };
    return { ...ctx, revision, visit, read, list, ref, key, receipt };
  }
  const root = "/api/v1/artifacts";
  const revPath = "/api/v1/artifacts/:id/revisions/:rev";
  const workPath = "/api/v1/work/:assignment/contracts";
  return [
    route({
      ...get, path: root, query: { ...where, cursor: opt }, reply: revisions, does: "List visible artifact heads.",
      async handle(call) {
        const r = await reader(call);
        const list = await r.list();
        return r.page(list.items.map(r.revision), digest(list), call.query.cursor);
      },
    }),
    route({
      ...get, path: "/api/v1/artifacts/:id/history", query: { ...where, cursor: opt }, reply: revisions,
      does: "Read a page of immutable revisions of one artifact.",
      async handle(call) {
        const r = await reader(call);
        const item = await r.read(call.params.id, undefined, true);
        const rows = (item.history ?? []).map(h => r.revision({ ...item, revision: h.revision, locked: false }));
        if (!rows.some(row => row.rev === String(item.revision))) rows.push(r.revision(item));
        return r.page(rows, String(item.revision), call.query.cursor);
      },
    }),
    route({
      ...get, path: revPath, query: { ...where, part: id, ...span }, reply: rangeReply,
      does: "Read a range from one part at its selected revision.",
      async handle(call) {
        const r = await reader(call);
        const { id, rev } = call.params;
        if (call.query.part !== "text") throw new RouteError(404, "missing");
        return r.range(call.query, rev, "text", (await r.read(id, rev)).text);
      },
    }),
    route({
      ...get, path: `${revPath}/schema`, query: where, reply: definition, does: "Interpret a revision under its stored definition.",
      async handle(call) {
        const r = await reader(call);
        await r.read(call.params.id, call.params.rev);
        return schema;
      },
    }),
    route({
      ...get, path: `${revPath}/compare`, query: { ...where, compare: id, cursor: opt }, reply: diff,
      does: "Compare changed parts with another selected revision.",
      async handle(call) {
        const r = await reader(call);
        const { id, rev } = call.params;
        const a = await r.read(id, rev), b = await r.read(id, call.query.compare);
        return r.page(a.text === b.text ? [] : [{ key: "text", from: r.revision(a).parts[0], to: r.revision(b).parts[0] }], rev);
      },
    }),
    route({
      ...get, path: `${revPath}/attestations`, query: { ...where, digest: id, cursor: opt }, reply: attestations,
      does: "Read the locks, approvals and declines recorded for this exact content.",
      async handle(call) {
        const r = await reader(call);
        const { id, rev } = call.params;
        const row = r.revision(await r.read(id,rev));
        return r.page(row.state === "locked" ? [{ ref: r.ref("lock",id,rev), artifact: r.ref("artifact",id,rev),
          definition: row.definition, by: row.author, role: "owner", kind: "lock" as const, at: row.at }] : [], rev);
      },
    }),
    route({
      ...get, path: "/api/v1/artifacts/definitions/:id", query: { ...where, kind: id, rev: id, digest: id, part: opt },
      reply: resolved, does: "Resolve the selected effective source and its reusable definitions.",
      async handle(call) {
        const r = await reader(call);
        const source = r.ref("definition",call.params.id,"1");
        if (call.query.digest !== source.digest || !(await r.list()).items.some(item => item.kind === source.id))
          return { status: "unresolved" as const };
        return { status: "resolved" as const, source, digest: source.digest, uses: [], definitions: [{ ref: source, origin: source, definition: schema }] };
      },
    }),
    route({
      ...get, path: workPath, query: { ...workQuery, at: opt, cursor: opt }, reply: bindings,
      does: "Read current or historical requirements for a specific assignment attempt.",
      async handle(call) {
        const r = await reader(call);
        const list = await r.list(), rev = digest(list.obligations);
        if (call.query.at && call.query.at !== rev) throw new RouteError(409, "stale");
        const work = { assignment: call.params.assignment, attempt: call.query.attempt };
        const items = list.obligations.filter(o => o.active).map((o): PaneBindingRow => {
          const use = { id: o.id, definition: o.kind, role: "author", scope: "turn", fresh: "current" as const,
            before: o.before ?? [], when: o.when, require: o.mustLock ? "locked" as const : "present" as const };
          const base = { work, id: o.id, rev, use, workflow: r.ref("workflow",list.workflow ?? "",rev), contractDigest: rev };
          return o.currentRevision === undefined ? { ...base, state: "pending" } :
            { ...base, state: "bound", artifact: r.ref("artifact",o.id,String(o.currentRevision)) };
        });
        return { ...r.page(items,rev,call.query.cursor), bindingRev: rev };
      },
    }),
    route({
      ...get, path: `${workPath}/check`, query: { ...workQuery, action: id, bindingRev: id }, reply: checked,
      does: "Inspect a protected action without changing the work.",
      async handle(call) {
        const r = await reader(call);
        const list = await r.list(), { action, bindingRev } = call.query;
        const missing = list.obligations.filter(o => o.active && !o.satisfied && (!o.before?.length || o.before.includes(action)))
          .map(o => ({ field: o.id, code: "missing", remedy: o.mustLock ? "lock" : "create" }));
        const status: PaneCheck["status"] = bindingRev !== digest(list.obligations) ? "stale" : missing.length ? "missing" : "satisfied";
        return { action, bindingRev, expected: [], owner: "author", fixers: [], source: null, missing, status, checkedAt: turns.app.now() };
      },
    }),
    route({
      ...post, path: "/api/v1/artifacts/:id/commands", query: where, body: commandBody, reply: result,
      does: "Apply one authorized change to a draft, revision, decision, membership or binding.",
      async handle(call) {
        const r = await reader(call);
        const { user } = call.auth, { id } = call.params, cmd = call.body;
        const key = r.key(cmd.op);
        const prior = await turns.env.store.get({ user },key);
        if (prior !== undefined) throw new RouteError(409,"conflict");
        if (cmd.kind === "bind" || cmd.kind === "share" || cmd.kind === "sign" || cmd.definition.space !== r.scope.space ||
          cmd.kind !== "create" && cmd.aclRev !== r.generation) throw new RouteError(403, "forbidden");
        const text = cmd.kind === "lock" ? undefined : cmd.parts[0]?.value;
        if (cmd.kind !== "lock" && (cmd.parts.length !== 1 || cmd.parts[0].key !== "text" || typeof text !== "string"))
          throw new RouteError(400, "invalid_part");
        const receipt: PaneReceipt = { op: cmd.op, index: 0, state: "pending" };
        await turns.env.store.update({ user },key,old => {
          if (old !== undefined) throw new RouteError(409,"conflict");
          return { receipt: { ...receipt } };
        });
        const item = await r.visit((c,conversationId) => c.mutateArtifact({ conversationId, id, action: cmd.kind,
          kind: cmd.definition.id, revision: cmd.expectedRev === null ? undefined : Number(cmd.expectedRev),
          text: typeof text === "string" ? text : undefined, reason: cmd.kind === "amend" ? cmd.reasonRef.id : undefined }));
        receipt.state = item.ok ? "committed" : "conflict";
        await turns.env.store.set({ user },key,{ receipt: { ...receipt } });
        return item.ok && item.item ? { ok: true as const, receipt, revision: r.revision(item.item), affected: [] }
          : { ok: false as const, receipt, status: "conflict" as const, checks: [] };
      },
    }),
    route({
      ...post, path: workPath, query: workQuery, body: rebindBody, reply: result,
      does: "Replace the entire reviewed binding selection at the expected revision.",
      async handle(call) {
        const r = await reader(call);
        await r.list();
        throw new RouteError(409,"workflow_owned");
      },
    }),
    route({
      ...get, path: "/api/v1/artifacts/receipts/:op", query: where, reply: observed,
      does: "Read an existing operation state without repeating the change.",
      async handle(call) {
        const r = await reader(call);
        return r.receipt(call.params.op);
      },
    }),
  ] as const;
}
