// §5.continuity. Page operations and scene_dependency share validation,
// executive admission, CAS and receipt replay. No request carries a scope.
import type { ToolAdmission, ToolCtx } from "../app/host-contracts";
import { type CallAuth, problemsOf, route, RouteError, shape } from "../app/routes";
import type { SceneDependencyCall } from "../iface/scene-dependency";
import type { DependencyCommand, DependencyFailure, DependencyTarget } from "../shared/api/dependencies";
import { DependencyError, type DependencyHost, SceneDependencies, requireChoice, same } from "./dependencies";

const text = shape.text({ blank: false });
const target = { scene: text, beat: text, consumingInput: text };
const ask = { ...target, cursor: shape.optional(text) };
const reason = { ...target, id: text, reasonRef: text, sourceRefs: shape.list(text) };
const select = {
  assignment: text, piece: text, attempt: text, version: text,
  stage: shape.oneOf("draft", "release"), mode: shape.oneOf("required", "reference", "optional"),
  minimum: shape.oneOf("result", "request-visible", "transport", "response", "acknowledged"),
};
const add = { ...reason, ...select, choice: shape.literal("add") };
const change = { ...reason, ...select, choice: shape.literal("change"), expectedRev: text };
const drop = { ...reason, choice: shape.literal("drop"), expectedRev: text };
const reconsider = shape.literal("reconsider");
const command = shape.union(shape.object({ ...ask, action: shape.literal("list") }),
  shape.object({ ...reason, ...select, action: shape.literal("set") }),
  shape.object({ ...add, action: reconsider }), shape.object({ ...change, action: reconsider }),
  shape.object({ ...drop, action: reconsider }));
const item = shape.object({ ...reason, ...select, decisionRev: text, owner: text,
  state: shape.oneOf("pending", "satisfied", "failed", "stale", "superseded", "removed"),
  request: shape.nullable(text), result: shape.nullable(text), waitMs: shape.whole({ least: 0 }),
  freshness: shape.oneOf("current", "stale", "off-path", "unknown"),
  backgroundMs: shape.nullable(shape.whole({ least: 0 })), inputToReleaseMs: shape.nullable(shape.whole({ least: 0 })),
  repair: shape.list(shape.oneOf("retry", "reconsider", "wait")) });

function valid(value: unknown): value is DependencyCommand {
  return problemsOf(command, value).length === 0;
}

function failure(error: unknown): DependencyFailure {
  return error instanceof DependencyError ? error.code : "unavailable";
}

type Acquired = DependencyHost & { release(): void };

export interface DependencyBindings {
  // Look up a registered page press or original tool checkpoint. Never
  // manufacture an intent from route arguments or the selected definition.
  page(auth: CallAuth, chat: string, op: string | null, target: DependencyTarget, signal: AbortSignal): Promise<Acquired | undefined>;
  tool(ctx: ToolCtx, admission: ToolAdmission): Promise<Acquired | undefined>;
}

export function dependencyToolCall(bindings: Pick<DependencyBindings, "tool">): SceneDependencyCall {
  return async (args, ctx) => {
    let host: Acquired | undefined;
    try {
      const a = ctx.admission;
      requireChoice(ctx.right === "yes" && a && a.invocation && a.op && a.work.run === ctx.run
        && ctx.scope.chat && ctx.scope.chat === a.scope.chat && ctx.scope.user === a.scope.user
        && ctx.scope.session === a.scope.session && ctx.scope.turn && ctx.scope.turn === a.scope.turn, "forbidden");
      host = await bindings.tool(ctx, a);
      requireChoice(host && same(host.evidence.scope, a.scope), "forbidden");
      requireChoice(valid(args), "invalid");
      const service = new SceneDependencies(host);
      if (args.action === "list") return await service.list(args, ctx.signal);
      const intent = await host.admission(host.evidence.db, args.action);
      requireChoice(intent && a.intents.some((i: unknown) => same(i, intent)) && same(intent.origin, a.work)
        && same(intent.basis, a.basis), "forbidden");
      return { saved: await service.decide(args, a.op, ctx.signal) };
    } catch (error) { return { failure: failure(error) }; }
    finally { host?.release(); }
  };
}

export function dependencyRoutes(bindings: Pick<DependencyBindings, "page">) {
  async function run<T>(call: { user: string; auth: CallAuth; params: { chat: string }; signal: AbortSignal },
    op: string | null, selected: DependencyTarget, work: (service: SceneDependencies) => T | Promise<T>): Promise<T> {
    let host: Acquired | undefined;
    try {
      const { auth, user, params: { chat }, signal } = call;
      requireChoice(auth.user === user && auth.access === "page" && auth.listener === "tcp"
        && (auth.credential?.kind === "web" || auth.credential?.kind === "page"), "forbidden");
      const { scene, beat, consumingInput } = selected;
      host = await bindings.page(auth, chat, op, { scene, beat, consumingInput }, signal);
      requireChoice(host && host.evidence.scope.user === user && host.evidence.scope.chat === chat, "forbidden");
      return await work(new SceneDependencies(host));
    } catch (error) {
      const code = failure(error);
      throw new RouteError({ invalid: 400, forbidden: 403, conflict: 409, stale: 409, unavailable: 503 }[code], code);
    } finally { host?.release(); }
  }
  const path = "/api/v1/chats/:chat/dependencies";
  const list = route({
    method: "GET", path, access: "page", group: "turns", query: ask,
    does: "Lists the work chosen for a scene beat and the evidence available for each choice.",
    reply: shape.object({ items: shape.list(item), next: shape.nullable(text) }),
    handle: call => run(call, null, call.query, service => service.list({ action: "list", ...call.query }, call.signal)),
  });
  const set = route({
    method: "POST", path: "/api/v1/chats/:chat/dependencies/set", access: "page", group: "turns",
    does: "Records the work a beat needs before drafting or release.",
    body: shape.object({ ...reason, ...select, op: text }), reply: item,
    handle: call => {
      const { op, ...rest } = call.body;
      return run(call, op, rest, service => service.decide({ ...rest, action: "set" }, op, call.signal));
    },
  });
  const revise = route({
    method: "POST", path: "/api/v1/chats/:chat/dependencies/reconsider", access: "page", group: "turns",
    does: "Adds, changes or drops a choice for a scene beat and records the reason.",
    body: shape.union(shape.object({ ...add, op: text }), shape.object({ ...change, op: text }), shape.object({ ...drop, op: text })),
    reply: item,
    handle: call => {
      const { op, ...rest } = call.body;
      return run(call, op, rest, service => service.decide({ ...rest, action: "reconsider" }, op, call.signal));
    },
  });
  return [list, set, revise] as const;
}
