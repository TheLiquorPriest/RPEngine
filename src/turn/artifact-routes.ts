// §5.contracts and §5.4. The same library works inside and outside a turn.
// Read a pinned schema or field independently. Bindings never confer access.
import { route, shape } from "../app";
import { isRecord } from "../shared/json";
import type { PaneAttestations, PaneBindings, PaneCheck, PaneDefinition, PaneDiff, PaneReceipt,
  PaneResolution, PaneResult, PaneRevisions } from "../shared/panes";
import { nonblank } from "./evidence/journal";
import { requireEvidence, same } from "./evidence/scope";
import { artifact, get, id, location, opt, page, pane, range, rangeReply, reference, span, unavailable } from "./panes/access";
import type { PaneBinding, PanePorts } from "./panes/binding";
import { command, commandBody, rebind, rebindBody } from "./panes/commands";
import { attestation, bindingRow, check, receipt, resolution, revision, selected } from "./panes/project";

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

export function artifactRoutes(ports: Pick<PanePorts, "artifacts" | "contracts">, binding?: PaneBinding) {
  const root = "/api/v1/artifacts";
  const revPath = "/api/v1/artifacts/:id/revisions/:rev";
  const workPath = "/api/v1/work/:assignment/contracts";
  return [
    route({
      ...get, path: root, query: { ...where, cursor: opt }, reply: revisions, does: "List visible artifact heads.",
      handle(call) {
        const { cursor } = call.query;
        return pane(binding, call, call.query, { action: "list", cursor }, async ctx => {
          const q = { scan: ctx.rows, limit: ctx.rows, bytes: ctx.bytes };
          const p = await artifact(ctx, "list", [q], () => ports.artifacts?.list(ctx.scope, { ...q, cursor, signal: ctx.signal }) ?? unavailable());
          requireEvidence(p.unavailable || nonblank(p.asOf), "stale");
          return page(ctx, p, r => revision(ctx, r), cursor);
        });
      },
    }),
    route({
      ...get, path: "/api/v1/artifacts/:id/history", query: { ...where, cursor: opt }, reply: revisions,
      does: "Read a page of immutable revisions of one artifact.",
      handle(call) {
        const { id } = call.params;
        const { cursor } = call.query;
        return pane(binding, call, call.query, { action: "history", id, cursor }, async ctx => {
          const q = { scan: ctx.rows, limit: ctx.rows, bytes: ctx.bytes };
          const p = await artifact(ctx, "history", [id, q], () =>
            ports.artifacts?.history(ctx.scope, id, { ...q, cursor, signal: ctx.signal }) ?? unavailable());
          requireEvidence(p.unavailable || nonblank(p.asOf), "stale");
          return page(ctx, p, r => revision(ctx, r, id), cursor);
        });
      },
    }),
    route({
      ...get, path: revPath, query: { ...where, part: id, ...span }, reply: rangeReply,
      does: "Read a range from one part at its selected revision.",
      handle(call) {
        const { id, rev } = call.params;
        const { part, from, to, cursor } = call.query;
        return pane(binding, call, call.query, { action: "read", id, rev, part, range: { from, to, cursor } }, async ctx => {
          const q = { scan: ctx.rows, bytes: ctx.bytes, from, to };
          const p = await artifact(ctx, "read", [id, rev, part, q], () =>
            ports.artifacts?.read(ctx.scope, id, rev, part, { ...q, cursor, signal: ctx.signal }) ?? unavailable());
          return range(ctx, p, rev, part, call.query);
        });
      },
    }),
    route({
      ...get, path: `${revPath}/schema`, query: where, reply: definition, does: "Interpret a revision under its stored definition.",
      handle(call) {
        const { id, rev } = call.params;
        return pane(binding, call, call.query, { action: "definitionAt", id, rev }, ctx =>
          artifact(ctx, "definitionAt", [id, rev], () => ports.artifacts?.definitionAt(ctx.scope, id, rev) ?? unavailable()));
      },
    }),
    route({
      ...get, path: `${revPath}/compare`, query: { ...where, compare: id, cursor: opt }, reply: diff,
      does: "Compare changed parts with another selected revision.",
      handle(call) {
        const { id, rev } = call.params;
        const { compare, cursor } = call.query;
        return pane(binding, call, call.query, { action: "diff", id, rev, compare, cursor }, async ctx => {
          const q = { scan: ctx.rows, limit: ctx.rows, bytes: ctx.bytes, at: rev };
          const p = await artifact(ctx, "diff", [id, rev, compare, q], () =>
            ports.artifacts?.diff(ctx.scope, id, rev, compare, { ...q, cursor, signal: ctx.signal }) ?? unavailable());
          requireEvidence(p.unavailable || p.asOf === rev, "stale");
          return page(ctx, p, ({ key, from, to }) => {
            requireEvidence((from || to) && (!from || from.part === key) && (!to || to.part === key), "stale");
            return { key, from: from && reference(from, ctx.scope.path.space), to: to && reference(to, ctx.scope.path.space) };
          }, cursor);
        });
      },
    }),
    route({
      ...get, path: `${revPath}/attestations`, query: { ...where, digest: id, cursor: opt }, reply: attestations,
      does: "Read the locks, approvals and declines recorded for this exact content.",
      handle(call) {
        const { id, rev } = call.params;
        const { space, digest, cursor } = call.query;
        const ref = { space, kind: "artifact", id, rev, digest };
        return pane(binding, call, call.query, { action: "attestations", artifact: ref, cursor }, async ctx => {
          const q = { scan: ctx.rows, limit: ctx.rows, bytes: ctx.bytes, at: rev };
          const p = await artifact(ctx, "attestations", [ref, q], () =>
            ports.artifacts?.attestations(ctx.scope, ref, { ...q, cursor, signal: ctx.signal }) ?? unavailable());
          requireEvidence(p.unavailable || p.asOf === rev, "stale");
          return page(ctx, p, a => attestation(ctx, a, ref), cursor);
        });
      },
    }),
    route({
      ...get, path: "/api/v1/artifacts/definitions/:id", query: { ...where, kind: id, rev: id, digest: id, part: opt },
      reply: resolved, does: "Resolve the selected effective source and its reusable definitions.",
      handle(call) {
        const { space, kind, rev, digest, part } = call.query;
        const source = { space, kind, id: call.params.id, rev, digest, part };
        return pane(binding, call, call.query, { action: "resolve", source }, async ctx =>
          resolution(ctx, source, await artifact(ctx, "resolve", [source], () => ports.contracts?.resolve(ctx.scope, source) ?? unavailable())));
      },
    }),
    route({
      ...get, path: workPath, query: { ...workQuery, at: opt, cursor: opt }, reply: bindings,
      does: "Read current or historical requirements for a specific assignment attempt.",
      handle(call) {
        const { attempt, piece, at, cursor } = call.query;
        const key = { ...call.params, attempt, piece };
        return pane(binding, call, call.query, { action: "bindings", work: key, at, cursor }, async ctx => {
          const work = selected(ctx, key);
          const q = { scan: ctx.rows, limit: ctx.rows, bytes: ctx.bytes, at };
          const p = await artifact(ctx, "bindings", [work, q], () =>
            ports.contracts?.bindings(ctx.scope, work, { ...q, cursor, signal: ctx.signal }) ?? unavailable());
          requireEvidence(p.unavailable || (p.bindingRev === null ? !at && !p.asOf && !p.items.length && !p.gaps.length && !p.more
            : nonblank(p.bindingRev) && p.asOf === p.bindingRev && (!at || at === p.bindingRev)), "stale");
          return { ...page(ctx, p, b => bindingRow(ctx, b, work, p.bindingRev), cursor), bindingRev: p.bindingRev };
        });
      },
    }),
    route({
      ...get, path: `${workPath}/check`, query: { ...workQuery, action: id, bindingRev: id }, reply: checked,
      does: "Inspect a protected action without changing the work.",
      handle(call) {
        const { attempt, piece, action, bindingRev } = call.query;
        const key = { ...call.params, attempt, piece };
        return pane(binding, call, call.query, { action: "check", work: key, operation: action, bindingRev }, async ctx => {
          const work = selected(ctx, key);
          const c = await artifact(ctx, "check", [work, action, bindingRev], () =>
            ports.contracts?.check(ctx.scope, work, action, bindingRev) ?? unavailable(), ctx.hold.role);
          requireEvidence(c.bindingRev === bindingRev && c.action === action && same(c.work, work), "stale");
          return check(ctx, c);
        });
      },
    }),
    route({
      ...post, path: "/api/v1/artifacts/:id/commands", query: where, body: commandBody, reply: result,
      does: "Apply one authorized change to a draft, revision, decision, membership or binding.",
      handle: call => pane(binding, call, call.query, { action: "command", id: call.params.id, command: call.body },
        ctx => command(ctx, ports.artifacts, call.params.id, call.body)),
    }),
    route({
      ...post, path: workPath, query: workQuery, body: rebindBody, reply: result,
      does: "Replace the entire reviewed binding selection at the expected revision.",
      handle(call) {
        const { attempt, piece } = call.query;
        const work = { ...call.params, attempt, piece };
        return pane(binding, call, call.query, { action: "rebind", work, selection: call.body },
          ctx => rebind(ctx, ports.contracts, work, call.body));
      },
    }),
    route({
      ...get, path: "/api/v1/artifacts/receipts/:op", query: where, reply: observed,
      does: "Read an existing operation state without repeating the change.",
      handle: call => pane(binding, call, call.query, { action: "receipt", op: call.params.op },
        async ctx => receipt(ctx, call.params.op, ctx.hold.receipt)),
    }),
  ] as const;
}
