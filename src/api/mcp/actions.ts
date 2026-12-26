// API §§12.2, 13.1–2 and CORE §§12, 15. Keep the HTTP route as the owner
// of validation, authorization and execution plane, including during consent.
import { compile, obj, type Schema } from "@earendil-works/pi-schema";
import type { BlueprintAudience } from "../../blueprints";
import { seatRoleSchema, type SeatRole } from "../../kernel/types";
import { authorizeRequest } from "../auth";
import { branch, denied, invalid, missing, shortId, type Context, type Head, type Params,
  type Route, type Viewer } from "../server/wire";

export type Args = Record<string, unknown>;
export type Scope = {
  context: Context; principal: string; role?: SeatRole; writePolicy?: string; client?: string;
};
export type Presentation = { beforeAfterDiff: unknown; wordedPreview: string };
export type Undo = { path: string; method: string; body: Args };
export type Change = Presentation & {
  apply(): Promise<Args>;
  undo?: (result: Args, headSeq: number) => Undo | undefined;
  binding?: Args;
};
export type Write = {
  name: string; schema: Schema; description: string;
  prepare(c: Context, args: Args, h: Head): Promise<Change>;
};

export const roles: Partial<Record<SeatRole, BlueprintAudience>> = {
  "Principal Character":"pov_actor", Ensemble:"pov_actor", Understudy:"pov_actor", GM:"gm_steward",
  "Co-GM":"gm_steward", Clerk:"gm_steward", Author:"author_horizon",
  "Workshop Architect":"workshop_architect", Assistant:"gm_steward",
};

const validSeat = compile(seatRoleSchema).check;
export function grantViewer(grant: { world_id:string; branch_id:string; seat_role:SeatRole; seat_id?:string }): Viewer {
  if (!validSeat(grant.seat_role)) denied();
  const player = roles[grant.seat_role] === "pov_actor";
  if (player && !grant.seat_id) denied();
  return { authenticated:true, principalKind:player ? "seat_player" : "owner",
    worldId:grant.world_id, branchId:shortId(grant.branch_id), seatId:player ? grant.seat_id : undefined,
    veilPolicy:player ? "down" : "open", allowedPostures:["play"] };
}

export class EffortLocked extends Error {
  readonly code = "effort_locked";
  readonly status = 403;
  constructor() { super("Agent effort and configuration cannot be changed through MCP."); }
}

// Run before RPH validates the tool schema (also for rph_call), and again
// after resolving an indirect target, e.g. a quarantined artifact.
export function protectEffort(value: unknown) {
  const pending = [value];
  while (pending.length) {
    const item = pending.pop();
    if (typeof item === "string") {
      const text = item.normalize("NFKC").replaceAll("\\", "/").replace(/%2f|%5c/ig,"/").replace(/%2e/ig,".");
      if (/\.agents\/+[^\r\n]*?\/config\.ya?ml\b/i.test(text) ||
          /(?:^|[\s{,;"'./])(?:thinking[_ -]?level|(?:reasoning[_ -]?)?effort)["']?\s*[:=]/im.test(text) ||
          /^(?:.*[./])?(?:thinking[_-]?level|(?:reasoning[_-]?)?effort)$/i.test(text.trim())) throw new EffortLocked();
    } else if (item && typeof item === "object") {
      for (const [key, child] of Object.entries(item)) pending.push(key, child);
    }
  }
}

export function checkPolicy(s: Scope, args: Args) {
  protectEffort(args);
  if (s.role === undefined && s.writePolicy === undefined) return; // authenticated owner bearer
  if (s.writePolicy !== "draft_only" && s.writePolicy !== "confirm_writes") denied();
}

export function schemaFor(routes: Route[], path: string, method = "GET", fallback?: Schema) {
  return routes.find(r => r.path === path && r.method === method)?.schema ?? fallback ?? missing();
}

export function fields(schema: Schema, add: Record<string, Schema>, omit: string[] = []): Schema {
  const source = schema as { properties?: Record<string, Schema>; required?: string[] };
  const properties = { ...source.properties };
  for (const key of omit) delete properties[key];
  return { ...obj({}), properties: { ...properties, ...add },
    required: [...new Set([...(source.required ?? []).filter(k => !omit.includes(k)), ...Object.keys(add)])] };
}

// Add server-owned preconditions only where the registered route accepts
// them. Keep client fields intact so the route still rejects extra input.
export function atRevision(schema: Schema, args: Args, h: Head) {
  const fields = (schema as { properties?:Record<string, Schema> }).properties;
  return {...args,...fields?.expectedHeadSeq && {expectedHeadSeq:h.n},...fields?.realityId && {realityId:h.r}};
}

export function checked(routes: Route[], c: Context, path: string, args: Args = {}, method = "GET", params: Params = {}) {
  const route = routes.find(r => r.method === method && r.path === path) ?? missing();
  if (Object.values(params).some(value=>value==="." || value==="..")) invalid();
  const bound = { worldId:c.w, branchId:shortId(c.b), ...params };
  authorizeRequest(c.viewer, route.access, bound, args, route.path, method);
  route.parse(args);
  return async () => {
    const owner = c.owner ?? invalid("Open Pending External Requests in System to apply this request.");
    const { execute } = await import("../server/operations");
    const result = await execute(owner.daemon, owner.kernel, owner.providers, owner.dataDir, {}, route, bound,
      c.viewer, args, c.signal, undefined, owner);
    if (!(result instanceof Response)) return result as Args;
    const body = await result.json() as Args;
    if (!result.ok) throw Object.assign(new Error("The change was refused."), body.error);
    return body;
  };
}

export function usingRoute(routes: Route[], c: Context, suffix: string, args: Args = {}, method = "GET", params: Params = {}) {
  return checked(routes, c, branch + suffix, args, method, params)();
}

export function inverse(c: Context, suffix: string, method: string, body: Args): Undo {
  return { path:"/worlds/" + encodeURIComponent(c.w) + "/branches/" + encodeURIComponent(shortId(c.b)) + suffix,
    method, body };
}

export function change(wordedPreview: string, field: string, before: unknown, after: unknown,
  apply: Change["apply"], undo?: Change["undo"]): Change {
  return { wordedPreview, beforeAfterDiff:[{field, before, after}], apply, undo };
}
