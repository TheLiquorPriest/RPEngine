// §5.5. One decoded name per path segment. Membership, the actual window
// identity and the row at the selected cut come from the authenticated lane.
import type { TrustedChatScope, TrustedRunScope, WindowRow } from "rp-harness/contract";
import { route, RouteError, shape } from "../app";
import { isRecord } from "../shared/json";
import type { PaneWindow, PaneWindowPage, PaneWindowRow } from "../shared/panes";
import { nonblank } from "./evidence/journal";
import { digest, requireEvidence, same } from "./evidence/scope";
import { bound, type Context, get, id, location, opt, page, pane, range, rangeReply, reference, span, unavailable } from "./panes/access";
import type { PaneBinding, PanePorts } from "./panes/binding";

const section = shape.oneOf("members", "parts", "locks", "history", "speech", "children");
const head = shape.carried<PaneWindow>("PaneWindow", "../panes", "The current visible window revision.", "a window head",
  (v): v is PaneWindow => isRecord(v) && isRecord(v.scope) && nonblank(v.generation) && nonblank(v.name) && nonblank(v.revision)
    && (v.life === "scene" || v.life === "turn" || v.life === "chat"));
const rows = shape.carried<PaneWindowPage>("PaneWindowPage", "../panes", "One section of a selected window revision.",
  "a window page", (v): v is PaneWindowPage => isRecord(v) && isRecord(v.scope) && nonblank(v.name) && nonblank(v.revision)
    && v.asOf === v.revision && Array.isArray(v.items) && Array.isArray(v.gaps) && v.more === nonblank(v.next));

function inChat(scope: TrustedRunScope): asserts scope is TrustedRunScope & TrustedChatScope {
  requireEvidence(nonblank(scope.chat), "forbidden");
}

function windowAt(ctx: Context, name: string, revision?: string) {
  const w = ctx.hold.window;
  requireEvidence(w && w.name === name && [w.id, name, w.revision, w.membership, w.access].every(nonblank), "forbidden");
  requireEvidence(revision === undefined || revision === w.revision, "stale");
  return w;
}

function row(ctx: Context, w: string, section: WindowRow["section"], item: WindowRow): PaneWindowRow {
  requireEvidence(section === item.section, "stale");
  const space = ctx.scope.path.space;
  if ("detail" in item) requireEvidence(item.detail.id === w && (item.section === "speech"
    ? item.detail.kind === "window-speech" : item.detail.kind === "window-part"
      && item.detail.part === (item.section === "parts" ? item.name : item.part)), "stale");
  switch (item.section) {
    case "members": return { section: item.section, who: item.who, as: item.as };
    case "children": return { section: item.section, name: item.name };
    case "locks": return { section: item.section, part: item.part, by: item.by, at: item.at };
    case "parts": return { section: item.section, name: item.name, version: item.version, order: item.order, detail: reference(item.detail, space) };
    case "speech": return { section: item.section, id: item.id, from: item.from, at: item.at, turn: item.turn, detail: reference(item.detail, space) };
    case "history": return { section: item.section, part: item.part, version: item.version, by: item.by, at: item.at, turn: item.turn,
      reasonRef: item.reasonRef && reference(item.reasonRef, space), detail: reference(item.detail, space) };
  }
}

export function windowRoutes(ports: Pick<PanePorts, "windows" | "evidence">, binding?: PaneBinding) {
  const path = "/api/v1/chats/:chat/windows/:window";
  return [
    route({
      ...get, path, does: "Read the head or one section at an exact window revision.",
      query: { ...location, revision: opt, section: shape.optional(section), cursor: opt }, reply: shape.union(head, rows),
      handle(call) {
        const { chat, window: name } = call.params;
        const { revision, section, cursor } = call.query;
        if (!section && !revision && !cursor) return pane(binding, call, { ...call.query, chat }, { action: "window-head", name }, async ctx => {
          const { scope, bytes, rows: scan, signal } = ctx;
          inChat(scope);
          const w = windowAt(ctx, name);
          const target = { space: scope.path.space, kind: "window-head", id: w.id, rev: w.revision,
            digest: digest(["window-head", w.id, w.revision, null, null]) };
          const result = await bound(ctx, { kind: "summary", target }, () =>
            ports.windows.head?.(scope, name, { bytes, scan, signal }) ?? unavailable());
          if ("unavailable" in result) unavailable(result.unavailable);
          requireEvidence(result.name === name && result.revision === w.revision && result.generation === scope.generation
            && same(result.scope, scope.path), "stale");
          return { scope: scope.path, generation: result.generation, name, life: result.life, revision: result.revision };
        });
        if (!section || !revision) throw new RouteError(400, "invalid");
        return pane(binding, call, { ...call.query, chat }, { action: "window-page", name, revision, section, cursor }, async ctx => {
          const { scope, bytes, rows: scan, signal } = ctx;
          inChat(scope);
          const w = windowAt(ctx, name, revision);
          const target = { space: scope.path.space, kind: "window-page", id: w.id, rev: revision,
            digest: digest(["window-page", w.id, revision, null, section]) };
          const result = await bound(ctx, { kind: "summary", target }, () =>
            ports.windows.page?.(scope, name, revision, section, { bytes, scan, limit: scan, at: revision, cursor, signal }) ?? unavailable());
          requireEvidence(result.name === name && result.revision === revision && result.asOf === revision, "stale");
          return { ...page(ctx, result, item => row(ctx, w.id, section, item), cursor), name, revision, life: result.life };
        });
      },
    }),
    route({
      ...get, path: "/api/v1/chats/:chat/windows/:window/range", does: "Read part of a visible window field or conversation line.",
      query: { ...location, ...span, revision: id, id, kind: shape.oneOf("window-part", "window-speech"), rev: id, digest: id, part: opt },
      reply: rangeReply,
      handle(call) {
        const { chat, window: name } = call.params;
        const { space, revision, id, kind, rev, digest: hash, part, from, to, cursor } = call.query;
        const detail = { space, id, kind, rev, digest: hash, part };
        return pane(binding, call, { ...call.query, chat }, { action: "window-range", name, revision, detail, range: { from, to, cursor } }, async ctx => {
          const { scope, bytes, rows: scan, signal } = ctx;
          inChat(scope);
          const w = windowAt(ctx, name, revision);
          requireEvidence(w.id === id && same(w.detail, detail) && (kind === "window-part" ? nonblank(part) : !part), "forbidden");
          const target = { space, kind: "window-range", id, rev, digest: digest(["window-range", id, rev, "text", detail]) };
          const result = await bound(ctx, { kind: "detail", target, field: "text" }, () =>
            ports.evidence?.range(scope, detail, "text", { from, to, cursor, bytes, scan, signal }) ?? unavailable());
          return range(ctx, result, rev, "text", call.query);
        });
      },
    }),
  ] as const;
}
