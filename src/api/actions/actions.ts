// API §§12.2, 13.1–2 and CORE §§12, 15. Keep the HTTP route as the owner
// of validation, authorization and execution plane, including during consent.
import { bool, compile, lit, obj, type Schema } from "@earendil-works/pi-schema";
import { atomic, type Database } from "../../kernel/cow/read";
import { lockBranch } from "../../kernel/cow/write";
import type { BlueprintAudience } from "../../blueprints";
import { seatRoleSchema, type SeatRole } from "../../kernel/types";
import { safePath } from "../../guidance/artifacts";
import { authorizeRequest } from "../auth";
import { ApiFault, branch, denied, ref, invalid, missing, shortId, type Context, type Head, type Params,
  type Route, type Viewer } from "../server/wire";

export type Args = Record<string, unknown>;
export type Scope = {
  context: Context; principal: string; role?: SeatRole; parents?:SeatRole[]; actingCharacterId?:string; internal?:boolean; approved?:boolean; asOfStateSeq?:number; writePolicy?: string; client?: string;
};
export type Presentation = { beforeAfterDiff: unknown; wordedPreview: string };
export type Undo = { path: string; method: string; body: Args };
export type Change = Presentation & {
  counts?: unknown; collisionNotes?: string[];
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
  "Co-GM":"gm_steward", Clerk:"gm_steward", "Stage Director":"gm_steward", Author:"author_horizon",
  "Workshop Architect":"workshop_architect", Assistant:"gm_steward",
};

const validSeat = compile(seatRoleSchema).check;
export function grantViewer(grant: { world_id:string; branch_id:string; seat_role:SeatRole; seat_id?:string }): Viewer {
  if (!validSeat(grant.seat_role)) denied();
  const player = roles[grant.seat_role] === "pov_actor";
  if (player && !grant.seat_id) denied();
  return { authenticated:true, principalKind:player ? "seat_player" : "owner",
    worldId:grant.world_id, branchId:shortId(grant.branch_id), seatId:player ? grant.seat_id?.replace(/^(character|ensemble|understudy|player):/,"") : undefined,
    veilPolicy:player ? "down" : "open", allowedPostures:["play"] };
}

export class EffortLocked extends ApiFault {
  readonly status = 403;
  constructor() { super("effort_locked","This change would modify protected effort settings."); }
}

// CORE §17.6. Only canonical guidance documents can defer the raw string
// check to the locked comparison of the stored and effective YAML.
export function isGuidanceConfigYaml(path:string):boolean {
  return safePath(path) && /^(?:RPE-global|\.agents\/[^/]+\/(?:skills|tools|prompts|rules|agent|config)|\.tools\/[^/]+)\.ya?ml$/.test(path);
}
export function isGuidanceDocument(path:string) {
  return path.endsWith(".md") ? safePath(path) : isGuidanceConfigYaml(path);
}
export function effortDocument(path:string) {
  // The general file editor also reaches older nested seat and profile files.
  return isGuidanceConfigYaml(path) || /(^|\/)(?:\.agents\/[^/]+\/(?:agent|config)|RPE-global)\.ya?ml$/i.test(path);
}
export function protectActionEffort(name:string,args:Args) {
  if (name==="guidance.read_effective_guidance" || name==="guidance.list_overrides") return;
  if ((name==="guidance.upsert_supplement" || name==="guidance.delete_override") &&
      typeof args.path==="string" && isGuidanceConfigYaml(args.path)) {
    const {path,content,...metadata}=args;
    return protectEffort(metadata);
  }
  protectEffort(args);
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
          /^(?:.*[./])?(?:thinking[_-]?level|(?:reasoning[_-]?)?effort)(?:\.(?:md|ya?ml))?$/i.test(text.trim())) throw new EffortLocked();
    } else if (item && typeof item === "object") {
      for (const [key, child] of Object.entries(item)) pending.push(key, child);
    }
  }
}

// CORE §17.5. The same lock applies to a helper working under a trial seat.
export const trialSeat=(s:Scope)=>s.internal && [s.role,...s.parents ?? []].some(r=>r==="Author" || r==="Co-GM");
export const trialCall=(name:string,args:Args)=>!name.startsWith("turns.") && args.dryRun===true;
export function writeSchema(schema:Schema,locked:boolean):Schema {
  const {properties,required}=schema as {properties:Record<string,Schema>;required?:string[]};
  return {...schema,properties:{...properties,dryRun:locked ? lit(true) : bool()},
    required:[...(required ?? []).filter(k=>k!=="dryRun"),...locked ? ["dryRun"] : []]};
}

export function checkPolicy(s: Scope, args: Args, name:string) {
  protectActionEffort(name,args);
  if (trialCall(name,args)) return;
  if (s.internal) {
    if (trialSeat(s) || s.role==="Assistant" && !s.approved) denied();
    return;
  }
  if (s.role === undefined && s.writePolicy === undefined) return; // authenticated owner bearer
  if (s.writePolicy==="allow_writes" && s.role && roles[s.role] && roles[s.role]!=="pov_actor") return;
  if (s.writePolicy==="draft_only" && !name.startsWith("turns.")) return;
  if (s.writePolicy!=="confirm_writes") denied();
}

class DryRunRollback extends Error {
  constructor(readonly result:Args) { super("Discard the completed trial"); }
}

// atomic chooses a savepoint on a leased connection. The only worker
// needed by a trial is the isolated Blueprint guest, never a database owner.
export async function rolledBack(c:Context,run:(trial:Context)=>Promise<Args>):Promise<Args> {
  c.signal.throwIfAborted();
  try {
    return await atomic(c.sql as Database,async tx=>{
      await lockBranch(tx,ref(c));
      c.signal.throwIfAborted();
      const trial:Context={...c,rollbackOnly:true,sql:tx as unknown as Context["sql"],session:undefined,
        runSync:c.runSync ?? c.owner?.kernel.runSync.bind(c.owner.kernel),
        embedQuery:undefined,macroBatch:undefined,workspace:c.workspace ?? c.owner?.providers.workspace,
        owner:c.owner && {...c.owner,notifyBranch:undefined,mcp:undefined,flightLog:undefined,
          providers:{...c.owner.providers,async invalidateGuidance() { /* Rolled back before publication. */ }}}};
      const result=await run(trial);
      await tx`set constraints all immediate`;
      c.signal.throwIfAborted();
      throw new DryRunRollback(result);
    });
  } catch (error) {
    if (error instanceof DryRunRollback) return error.result;
    throw error;
  }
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
    // A pending request executes on the branch transaction. Dispatching to
    // another pool here would both lose its savepoint and wait on its own lock.
    let result:unknown;
    if ("savepoint" in c.sql && (c.rollbackOnly || !path.includes("/live/") && !path.includes("/turns/"))) {
      result=await route.run({...c,params:bound},args);
    } else {
      const owner=c.owner ?? invalid("Open Pending External Requests in System to apply this request.");
      const {execute}=await import("../server/operations");
      result=await execute(owner.daemon,owner.kernel,owner.providers,owner.dataDir,{},route,bound,
        c.viewer,args,c.signal,undefined,owner);
    }
    if (!(result instanceof Response)) return result as Args;
    const body=await result.json() as Args;
    if (!result.ok) {
      const fault=body.error as ApiFault;
      throw Object.assign(new ApiFault(fault.code,fault.message,fault.details),{status:result.status});
    }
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
  return { wordedPreview, beforeAfterDiff:[{field, fieldLabel:field, before, after}], apply, undo };
}
export function plain(value:string) {
  return value.replace(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/ig,"the selected record")
    .replaceAll("_"," ")
    .replace(/(\d+)\s*cents?\b/ig,(_,n)=>(Number(n)/100).toFixed(2))
    .replace(/\d+\s*minor\s*units?\b/ig,"the specified amount")
    .replace(/\s*\b(?:minor\s*units?|in the smallest currency unit|in parts per ten thousand)\b/ig,"")
    .replace(/\bbps\b/ig,"rate").trim() || "Change";
}

// A template can interpolate raw amounts without naming the unit. A
// currency’s scale belongs to its Blueprint, so use the action title if
// the template exposes a storage integer without formatting it.
export function verbWords(title:string,words:string|undefined,args:Args,output:unknown) {
  const text=plain(words || title);
  const amounts=new Set<string>(),pending:unknown[]=[args,output];
  while (pending.length) {
    const item=pending.pop();
    if (item && typeof item==="object") for (const [k,v] of Object.entries(item)) {
      if (v && typeof v==="object") pending.push(v);
      else if (/(?:minor(?:_?units?)?|cents|bps)$/i.test(k) && /^-?\d+$/.test(String(v))) amounts.add(String(v));
    }
  }
  for (const match of text.matchAll(/(?<![\w.,])-?\d+(?!\w|[.,]\d)/g))
    if (amounts.has(match[0])) return plain(title);
  return text;
}

// Keep the changed lines even for single-line documents. The digest covers
// the complete original so two equal-looking excerpts never imply consent.
function hunk(text:string,other:string,sign:string) {
  let first=0;
  while (first<text.length && text[first]===other[first]) first++;
  let end=text.length;
  while (end>first && other.length-text.length+end>first && text[end-1]===other[other.length-text.length+end-1]) end--;
  const start=Math.max(text.lastIndexOf("\n",first-1)+1,first-160);
  const line=text.slice(0,start).split("\n").length;
  const snippet=text.slice(start,Math.min(end+160,start+1800)).split("\n").slice(0,16);
  const omitted=Buffer.byteLength(text)-Buffer.byteLength(snippet.join("\n"));
  return {hunk:"@@ "+sign+line+","+snippet.length+" @@\n"+snippet.map((s,i)=>sign+(line+i)+" "+s).join("\n")+
    "\n… "+omitted+" bytes omitted.",digest:new Bun.CryptoHasher("sha256").update(text).digest("hex")};
}
function bounded(value:unknown,other:unknown,sign:string):unknown {
  if (typeof value==="string" && Buffer.byteLength(value)>32768) return hunk(value,typeof other==="string"?other:"",sign);
  if (!value || typeof value!=="object") return value;
  if (Array.isArray(value)) return value.map((x,i)=>bounded(x,Array.isArray(other)?other[i]:undefined,sign));
  return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,bounded(v,(other as Args)?.[k],sign)]));
}
export function presentation(plan:Presentation) {
  const rows=Array.isArray(plan.beforeAfterDiff)?plan.beforeAfterDiff:[plan.beforeAfterDiff];
  return {wordedPreview:plain(plan.wordedPreview),beforeAfterDiff:rows.map(row=>{
    const {before,after}=row;
    const label=String(row.fieldLabel ?? row.field ?? "Change").replace(/([a-z0-9])([A-Z])/g,"$1 $2")
      .replaceAll("_"," ").trim().replace(/\s+minor(?:\s+units?)?$/i,"");
    return {...row,fieldLabel:plain(label.replace(/^./,s=>s.toUpperCase())),
      before:bounded(before,after,"-"),after:bounded(after,before,"+")};
  })};
}
