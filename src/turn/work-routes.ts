// §5.delegation. The page names a space, owner and session. Only the
// authenticated call chooses a bridge. Commands redeem an exact observed press.
import type { WorkSection } from "rp-harness/contract";
import { route, RouteError, shape, type CallAuth, type Infer } from "../app";
import type { WorkAddress, WorkDecision } from "../shared/api/work";
import { WorkError, type WorkBridge } from "./work";
import { fits, requireWork } from "./work/authority";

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

export interface WorkAccess {
  inputBytes(): number;
  resolve(auth: CallAuth, address: WorkAddress): WorkBridge | null;
}

type Call = { user: string; auth: CallAuth; signal: AbortSignal; query: WorkAddress; params: object; body?: unknown };

export function workRoutes(access: WorkAccess) {
  async function use<T>(call: Call, handle: (bridge: WorkBridge) => Promise<T>) {
    const { user, auth, signal, query } = call;
    try {
      requireWork(!signal.aborted, "cancelled");
      requireWork(auth.access === "page" && user === auth.user && (auth.credential?.kind === "page" || auth.credential?.kind === "web"));
      requireWork(fits([query, call.params, call.body], access.inputBytes()), "overloaded");
      const { space, owner, session, chat } = query;
      const bridge = access.resolve(auth, { space, owner, session, chat });
      requireWork(bridge && bridge.matches(user, query));
      return await handle(bridge);
    } catch (error) {
      const code = signal.aborted ? "cancelled" : error instanceof WorkError ? error.code : "unavailable";
      throw new RouteError(code === "forbidden" ? 404 : code === "invalid" ? 400 :
        code === "overloaded" || code === "unavailable" ? 503 : 409, code, { code });
    }
  }
  const common = { access: "page", group: "live" } as const;
  return [
    route({
      ...common, method: "GET", path: "/api/v1/work", does: "Lists assignments for one session.",
      query: { ...page, revision: opt(t) }, reply: view,
      handle: call => use(call, b => b.reads.page({ action: "list", revision: call.query.revision },
        call.signal, call.query.cursor, call.query.limit)),
    }),
    route({
      ...common, method: "GET", path: "/api/v1/work/:assignment", does: "Reads the pieces of an assignment.",
      query: { ...page, revision: opt(t) }, reply: view,
      handle: call => use(call, b => b.reads.page({ action: "read", assignment: call.params.assignment, revision: call.query.revision },
        call.signal, call.query.cursor, call.query.limit)),
    }),
    route({
      ...common, method: "GET", path: "/api/v1/work/:assignment/details", does: "Reads a section at its assignment and item revisions.",
      query: details, reply: view,
      handle: call => use(call, b => b.reads.page({ action: "details", section: sectionOf(call.params.assignment, call.query) },
        call.signal, call.query.cursor, call.query.limit)),
    }),
    route({
      ...common, method: "GET", path: "/api/v1/work/:assignment/events", does: "Reads ordered events for an assignment.",
      query: { ...page, after: opt(t), check: opt(shape.yesNo()) }, reply: view,
      handle: call => use(call, b => {
        const { after, check, cursor, limit } = call.query;
        return b.reads.page({ action: check ? "check" : "events", assignment: call.params.assignment,
          after }, call.signal, cursor, limit);
      }),
    }),
    route({
      ...common, method: "GET", path: "/api/v1/work/:assignment/pieces/:piece/result", does: "Reads a range of one immutable result.",
      query: { ...address, revision: t, attempt: t, from: n, to: n, cursor: opt(t) },
      reply: shape.object({ revision: t, from: n, to: n, text: opt(shape.text()), provisional: shape.yesNo(),
        missing: shape.list(shape.object({ from: n, to: n })), next: opt(n), cursor: opt(t) }),
      handle: call => use(call, b => {
        const { revision, attempt, from, to, cursor } = call.query;
        return b.reads.result({ ...call.params, revision, attempt, from, to }, call.signal, cursor);
      }),
    }),
    route({
      ...common, method: "POST", path: "/api/v1/work/:assignment/commands", does: "Addresses one work command or rejoins its receipt.",
      query: address, body: press, reply: decision,
      handle: call => use(call, async (b): Promise<WorkDecision> => {
        try {
          return await b.command(call.params.assignment, call.body, call.signal);
        } catch (e) {
          if (e instanceof WorkError && (e.code === "conflict" || e.code === "stale" || e.code === "cancelled"))
            return { op: call.body.op, state: e.code };
          throw e;
        }
      }),
    }),
  ] as const;
}
