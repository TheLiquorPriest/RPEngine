// §5.delegation. The page names a space, owner and session. Only the
// authenticated call chooses a bridge. Commands redeem an exact observed press.
import type { WorkSection } from "rp-harness/contract";
import { route, RouteError, shape, type CallAuth, type Infer } from "../app";
import type { WorkAddress, WorkDecision, WorkPress } from "../shared/api/work";
import type { WorkBridge, WorkQuery, WorkRange } from "./work";
import { fits, requireWork, WorkError } from "./work/authority";
import { EvidenceError } from "./evidence/scope";

const t = shape.text({ blank: false });
const opt = shape.optional;
const n = shape.whole({ least: 0 });
const address = { space: t, owner: t, session: t, chat: opt(t) };
const page = { ...address, cursor: opt(t), limit: opt(shape.whole({ least: 1 })) };
const version = shape.object({ revision: t, attempt: t, provisional: shape.yesNo() });
const view = shape.named("WorkPageView", "One authorized page at its pinned revision.", shape.object({
  revision: t, next: opt(t), incomplete: shape.yesNo(), state: opt(t),
  items: shape.list(shape.object({
    id: t, revision: opt(t), state: opt(t), attempt: opt(t), generation: opt(t), submission: opt(t), piece: opt(t),
    slot: opt(n), at: opt(n), freshness: opt(t), result: opt(version), partial: opt(version),
    interrupt: opt(t), nextDue: opt(n),
  })),
}));
const details = {
  ...page, revision: t, piece: opt(t), pieceRev: opt(t), join: opt(t), joinRev: opt(t),
  section: shape.oneOf("joins", "subscriptions", "ready", "pending", "attempts", "waits", "partials", "questions", "effects", "deliveries"),
};
const detailQuery = shape.object(details);
function sectionOf(assignment: string, q: Infer<typeof detailQuery>): WorkSection {
  const { revision: rev, section, piece, pieceRev, join, joinRev } = q;
  if (section === "joins" || section === "subscriptions") {
    requireWork(!piece && !pieceRev && !join && !joinRev, "invalid");
    return { assignment, rev, section };
  }
  if (section === "ready" || section === "pending") {
    requireWork(join && joinRev && !piece && !pieceRev, "invalid");
    return { assignment, rev, section, join, joinRev };
  }
  requireWork(piece && pieceRev && !join && !joinRev, "invalid");
  return { assignment, rev, section, piece, pieceRev };
}

const press = shape.named("WorkCommandPress", "One authorized operation on an observed target.", shape.object({
  op: t, action: shape.oneOf("subscribe", "unsubscribe", "join", "detach", "transfer", "steer", "answer", "cancel", "resume", "retry"),
  revision: t, generation: t, piece: opt(t), attempt: opt(t), submission: opt(t), recipient: opt(t), recipientGeneration: opt(t),
}));
const decision = shape.named("WorkCommandDecision", "The disposition of a work operation.", shape.object({
  op: t, state: shape.oneOf("pending", "staged", "applied", "committed", "placed", "declined", "refused",
    "conflict", "uncertain", "superseded", "reversed", "stale", "cancelled", "unavailable"),
  assignment: opt(t), attempt: opt(t), message: opt(t), join: opt(t), subscription: opt(t),
  delivery: opt(shape.oneOf("queued", "admitted", "sent", "acknowledged", "superseded", "rejected", "undeliverable")),
  survivors: opt(shape.list(shape.object({ assignment: t, piece: opt(t), attempt: t }))),
}));

export type WorkPageRequest = WorkQuery | ({ action: "result" } & WorkRange)
  | { action: "command"; assignment: string; press: WorkPress };

type PageBridge = Pick<WorkBridge, "matches" | "command"> & { reads: Pick<WorkBridge["reads"], "page" | "result"> };

export interface WorkAccess {
  inputBytes(): number;
  run<T>(auth: CallAuth, address: WorkAddress, request: WorkPageRequest, signal: AbortSignal,
    call: (bridge: PageBridge, signal: AbortSignal) => Promise<T>): Promise<T>;
}

type Call = { user: string; auth: CallAuth; signal: AbortSignal; query: WorkAddress; params: object; body?: unknown };

export function workRoutes(access: WorkAccess) {
  async function use<Q extends WorkPageRequest, T>(call: Call, request: () => Q,
    handle: (bridge: PageBridge, signal: AbortSignal, selected: Q) => Promise<T>) {
    const { user, auth, signal, query } = call;
    try {
      requireWork(!signal.aborted, "cancelled");
      requireWork(auth.access === "page" && user === auth.user && (auth.credential?.kind === "page" || auth.credential?.kind === "web"));
      requireWork(fits([query, call.params, call.body], access.inputBytes()), "overloaded");
      const { space, owner, session, chat } = query;
      const address = { space, owner, session, chat };
      const selected = structuredClone(request());
      return await access.run(auth, address, selected, signal, (bridge, live) => {
        requireWork(bridge.matches(user, address) && !live.aborted);
        return handle(bridge, live, selected);
      });
    } catch (error) {
      const code = signal.aborted ? "cancelled" : error instanceof WorkError || error instanceof EvidenceError ? error.code : "unavailable";
      throw new RouteError(code === "forbidden" ? 404 : code === "invalid" ? 400 :
        code === "overloaded" || code === "unavailable" ? 503 : 409, code, { code });
    }
  }
  function read(call: Call & { query: WorkAddress & { cursor?: string; limit?: number } }, query: () => WorkQuery) {
    const { cursor, limit } = call.query;
    return use(call, query, (bridge, signal, selected) => bridge.reads.page(selected, signal, cursor, limit));
  }
  const common = { access: "page", group: "live" } as const;
  return [
    route({
      ...common, method: "GET", path: "/api/v1/work", does: "Lists assignments for one session.",
      query: { ...page, revision: opt(t) }, reply: view,
      handle: call => read(call, () => ({ action: "list", revision: call.query.revision })),
    }),
    route({
      ...common, method: "GET", path: "/api/v1/work/:assignment", does: "Reads the pieces of an assignment.",
      query: { ...page, revision: opt(t) }, reply: view,
      handle: call => read(call, () => ({ action: "read", assignment: call.params.assignment, revision: call.query.revision })),
    }),
    route({
      ...common, method: "GET", path: "/api/v1/work/:assignment/details", does: "Reads a section at its assignment and item revisions.",
      query: details, reply: view,
      handle: call => read(call, () => ({ action: "details", section: sectionOf(call.params.assignment, call.query) })),
    }),
    route({
      ...common, method: "GET", path: "/api/v1/work/:assignment/events", does: "Reads ordered events for an assignment.",
      query: { ...page, after: opt(t), check: opt(shape.yesNo()) }, reply: view,
      handle: call => read(call, () => ({ action: call.query.check ? "check" : "events",
        assignment: call.params.assignment, after: call.query.after })),
    }),
    route({
      ...common, method: "GET", path: "/api/v1/work/:assignment/pieces/:piece/result", does: "Reads a range of one immutable result.",
      query: { ...address, revision: t, attempt: t, from: n, to: n, cursor: opt(t) },
      reply: shape.object({ revision: t, from: n, to: n, text: opt(shape.text()), provisional: shape.yesNo(),
        missing: shape.list(shape.object({ from: n, to: n })), next: opt(n), cursor: opt(t) }),
      handle: call => {
        const { revision, attempt, from, to, cursor } = call.query;
        const range = { ...call.params, revision, attempt, from, to };
        return use(call, () => ({ action: "result", ...range }), (b, signal) => b.reads.result(range, signal, cursor));
      },
    }),
    route({
      ...common, method: "POST", path: "/api/v1/work/:assignment/commands", does: "Addresses one work command or rejoins its receipt.",
      query: address, body: press, reply: decision,
      handle: call => use(call, () => ({ action: "command", assignment: call.params.assignment, press: call.body }),
        async (b, signal, selected): Promise<WorkDecision> => {
          try {
            return await b.command(selected.assignment, selected.press, signal);
          } catch (e) {
            if (e instanceof WorkError && (e.code === "conflict" || e.code === "stale" || e.code === "cancelled"))
              return { op: selected.press.op, state: e.code };
            throw e;
          }
        }),
    }),
  ] as const;
}
