// API §§12.2,13.2 and CORE §§12,15. RPH owns the protocol, version, principal-bound sessions and cancellation.
// A request sees one branch catalog. Changes invalidate discovery without mutating an in-flight registry.
import { directory, directoryPage, position } from "../routes/collections";
import { cancelSignIns } from "../acp/signin";
import { ensureAcpSchema } from "../acp/store";
import { outbound, closeOutbound } from "./outbound";
import { batchApprove, resolveRequest } from "./approval";
import { registerDomains } from "./domains";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { arr, obj, oneOf, opt } from "@earendil-works/pi-schema";
import { McpActionRegistry, McpDispatcher, createMcpHttpHandler, mcpResult, type RphDaemonHandle } from "rp-harness";
import { flightLog } from "../../kernel/log";
import { checkPolicy, trialCall, protectActionEffort, EffortLocked, grantViewer, roles, type Args, type Scope } from "../actions/actions";
import { characterView, isCast } from "../actions/projection";
import { active, verbs } from "../actions/blueprints";
import { TrackedTimerRegistry } from "../../supervisor";
import { seatRoleSchema, type SeatRole } from "../../kernel/types";
import { loadBlueprintGuidance } from "../../pipeline/zones";
import { inspections } from "../server/blueprint";
import { ApiFault, branchKey, denied, empty, id, invalid, key, label, missing, one, required, route, shortId,
  wire, type Context, type Viewer, type Route } from "../server/wire";

const grants="/integrations/mcp-grants",pending="/integrations/pending-requests";
const digest=(token:string)=>createHash("sha256").update(token).digest("hex");
const policy=oneOf(["read_only","draft_only","confirm_writes","allow_writes"]);
function validateGrant(role:SeatRole,seat:string | undefined,policy:string) {
  if (roles[role]==="pov_actor" && !seat || policy==="allow_writes" && (!roles[role] || roles[role]==="pov_actor")) denied();
}
export const integrations:Route[]=[
  ...outbound,
  route("POST",grants,"owner",obj({worldId:id,branchId:opt(id),seatId:opt(id),seatRole:seatRoleSchema,
    label,writePolicy:opt(policy),write_policy:opt(policy)}),async(c,q)=>{
    if (q.writePolicy && q.write_policy && q.writePolicy!==q.write_policy) invalid();
    validateGrant(q.seatRole,q.seatId,q.writePolicy ?? q.write_policy ?? "read_only");
    const token=randomBytes(32).toString("base64url"),grantId=key();
    one(await c.sql`insert into rpe_v5.rpe_mcp_grant
      (grant_id,token_sha256,world_id,branch_id,seat_role,seat_id,write_policy,label,created_at)
      select ${grantId},${digest(token)},world_id,branch_id,${q.seatRole},${q.seatId ?? null},
        ${q.writePolicy ?? q.write_policy ?? "read_only"},${q.label},${Date.now()}
      from rpe_v5.rpe_branch where world_id=${c.w} and branch_id=${c.b} and disposition='live' returning grant_id`);
    (c.owner?.flightLog ?? flightLog).info({area:"http",event:"mcp.grant.created",worldId:c.w,branchId:c.b,
      role:q.seatRole,message:"Created a scoped MCP grant.",data:{writePolicy:q.writePolicy ?? q.write_policy ?? "read_only"}});
    return {token,grantId};
  },"main"),
  route("PATCH",grants+"/:grantId","owner_any_veil",obj({label:opt(label),seatRole:opt(seatRoleSchema),
    writePolicy:opt(policy),write_policy:opt(policy)}),async(c,q)=>{
    if (!Object.keys(q).length || q.writePolicy && q.write_policy && q.writePolicy!==q.write_policy)
      throw new ApiFault("schema_invalid","Choose a label, a seat or one write policy.",{badRequest:true});
    const {grantId}=c.params;
    const updated=await c.sql.begin(async tx=>{
      const existing=one(await tx`select seat_role,seat_id,write_policy,label from rpe_v5.rpe_mcp_grant
        where grant_id=${grantId} and revoked_at is null for update`);
      const role=q.seatRole ?? existing.seat_role, next=q.writePolicy ?? q.write_policy ?? existing.write_policy;
      validateGrant(role,existing.seat_id,next);
      return one(await tx`update rpe_v5.rpe_mcp_grant set label=${q.label ?? existing.label},
        seat_role=${role},write_policy=${next} where grant_id=${grantId} and revoked_at is null
        returning grant_id,label,world_id,branch_id,seat_role,seat_id,write_policy,created_at`);
    });
    (c.owner?.flightLog ?? flightLog).info({area:"http",event:"mcp.grant.updated",worldId:updated.world_id,
      branchId:updated.branch_id,role:updated.seat_role,message:"Updated a scoped MCP grant.",
      data:{grantId,writePolicy:updated.write_policy}});
    c.owner?.mcp?.changed(updated.branch_id);
    return wire(updated);
  },"main"),
  route("GET",grants,"owner",directory,async({sql},q)=>{
    const after=q.cursor && position(q.cursor),limit=q.limit ?? 50;
    const rows=await sql`select grant_id,label,world_id,branch_id,seat_role,seat_id,write_policy,created_at
      from rpe_v5.rpe_mcp_grant where revoked_at is null
      ${after ? sql`and (created_at,grant_id)<(${after.order},${after.id})` : sql``}
      ${q.q ? sql`and strpos(lower(concat_ws(' ',label,seat_role,world_id,branch_id)),lower(${q.q}))>0` : sql``}
      order by created_at desc,grant_id desc limit ${limit+1}`;
    return directoryPage(rows.map(wire),limit,r=>r.createdAt+":"+r.grantId);
  }),
  route("DELETE",grants+"/:grantId","owner",empty,async c=>wire(one(await c.sql`update rpe_v5.rpe_mcp_grant
    set revoked_at=${Date.now()} where grant_id=${c.params.grantId} and revoked_at is null returning grant_id`))),
  route("GET",pending,"owner",directory,async({sql},q)=>{
    const after=q.cursor && position(q.cursor),limit=q.limit ?? 50;
    const rows=await sql`select p.request_id,p.world_id,p.branch_id,b.label as branch_label,
    p.source_protocol,coalesce(p.presentation->>'client',p.source_label) as source_label,p.action_name,
    coalesce(p.presentation->'beforeAfterDiff',p.args_preview->'beforeAfterDiff') as before_after_diff,
    coalesce(p.presentation->>'wordedPreview',p.args_preview->>'wordedPreview') as worded_preview,p.status,p.created_at
    from rpe_v5.rpe_pending_external_request p left join rpe_v5.rpe_branch b using(world_id,branch_id)
    where p.status='pending' ${after ? sql`and (p.created_at,p.request_id)>(${after.order},${after.id})` : sql``}
      ${q.q ? sql`and strpos(lower(concat_ws(' ',p.action_name,p.source_protocol,p.source_label,b.label,
        p.presentation->>'client')),lower(${q.q}))>0` : sql``}
    order by p.created_at,p.request_id limit ${limit+1}`;
    return directoryPage(rows.map(wire),limit,r=>r.createdAt+":"+r.requestId);
  }),
  route("POST",pending+"/batch-approve","owner_any_veil",obj({requestIds:arr(id,{minItems:1,maxItems:50,uniqueItems:true})}),
    (c,q)=>batchApprove(c,q.requestIds),"actor"),
  ...["approve","deny"].map(action=>route("POST",pending+"/:requestId/"+action,"owner",empty,c=>resolveRequest(c,action==="approve"),
    action==="approve" ? "main":"actor")),
];

// RPH has already authenticated the session here. Guard both forms of
// tools/call before the domain validator can discard a protected field.
class Registry extends McpActionRegistry {
  forbidden=false;
  faultStatus?:number;
  scope!:Scope;
  private readonly reads=new Set<string>();
  private readonly readVerbs=new Set<string>();
  override registerDomainActions(...[namespace,actions]:Parameters<McpActionRegistry["registerDomainActions"]>) {
    super.registerDomainActions(namespace,actions);
    for (const a of actions) {
      if (a.annotations?.readOnlyHint) this.reads.add(namespace+"."+a.name);
      const meta=a._meta as {blueprintId?:string;verbName?:string;readOnly?:boolean} | undefined;
      if (meta?.readOnly && meta.blueprintId && meta.verbName) this.readVerbs.add(meta.blueprintId+":"+meta.verbName);
    }
  }
  override async callTool(...call:Parameters<McpActionRegistry["callTool"]>) {
    const [name,input]=call, indirect=name==="rph_call";
    const action=indirect ? input.action : name;
    if (typeof action!=="string" || !indirect && action.startsWith("rph_")) return super.callTool(...call);
    const args=(indirect ? input.arguments : input) as Args | undefined;
    const {context:c,role}=this.scope;
    const read=this.reads.has(action) || action==="blueprints.invoke_verb" &&
      (inspections.has(String(args?.verb)) || this.readVerbs.has(String(args?.blueprintId ?? "")+":"+String(args?.verb ?? "")));
    if (this.inputSchema(action)) (c.owner?.flightLog ?? flightLog).info({
      area:"http",event:"mcp.tool.called",message:"Received a scoped MCP call.",worldId:c.w,branchId:c.b,
      role,tool:action,data:{readOnly:read || trialCall(action,args ?? {}) || this.scope.writePolicy==="draft_only",writePolicy:this.scope.writePolicy},
    });
    try {
      if (!read || action==="blueprints.invoke_verb") protectActionEffort(action,args ?? {});
      if (action==="cast_mind.configure_seat" && Object.keys(args ?? {}).some(k=>/config|effort|thinking/i.test(k)))
        throw new EffortLocked();
      if (isCast(this.scope) && (action==="cast_mind.configure_seat" || args?.asActorId!=null)) denied();
      if (!read) checkPolicy(this.scope,args ?? {},action);
      const result=await super.callTool(...call);
      const error=(result.structuredContent as {error?:Args} | undefined)?.error;
      if (result.isError && typeof error?.status==="number") this.faultStatus=error.status;
      if (result.isError && (error?.code==="effort_locked" || error?.code==="seat_forbidden" || error?.code==="player_agency_violation")) this.forbidden=true;
      return result;
    } catch (e) {
      if (!(e instanceof EffortLocked || e instanceof ApiFault && e.code==="seat_forbidden")) throw e;
      this.forbidden=true;
      return {...mcpResult({error:{status:403,code:e.code,message:e.message}}),isError:true};
    }
  }
}
const current=new AsyncLocalStorage<Registry>();
class Discovery extends McpDispatcher {
  override inputSchema(name:string) { return current.getStore()?.inputSchema(name); }
  override async dispatch(...args:Parameters<McpDispatcher["dispatch"]>) {
    const reply=await new McpDispatcher(current.getStore()!).dispatch(...args);
    if (reply && "result" in reply && "capabilities" in reply.result && reply.result.capabilities)
      reply.result.capabilities={...reply.result.capabilities,tools:{listChanged:true}};
    return reply;
  }
}
function catalog(scope:Scope,mounts:Awaited<ReturnType<typeof active>>,routes:Route[]) {
  const {context:c,principal,role,writePolicy}=scope;
  const tools=verbs(scope,mounts);
  const permitted=mounts.filter(m=>tools.some(t=>t.m===m));
  const cast=!!isCast(scope);
  const state=cast ? {character:scope.context.viewer.seatId} : {worldId:c.w,branchId:shortId(c.b),seatRole:role ?? "owner",writePolicy,
    blueprints:permitted.map(m=>({id:m.blueprintId,title:m.bundle!.title,semver:m.semver}))};
  const registry=new Registry({
    bootstrap:()=>mcpResult(state),
    guidance:async()=>{
      const fragments=await loadBlueprintGuidance(permitted,new Set(),c.owner!.providers.workspace,true);
      return mcpResult({fragments:cast ? characterView(fragments("character:"+c.viewer.seatId)) : fragments(role ?? "Author")});
    },
    resume:async()=>cast ? mcpResult(state) : mcpResult({...state,...wire(one(await c.sql`select head_seq,active_reality_id from rpe_v5.rpe_branch
      where world_id=${c.w} and branch_id=${c.b} limit 1`))}),
    approvalStatus:async()=>mcpResult({requests:(await c.sql`select request_id,status ${cast ? c.sql`` : c.sql`,action_name,
      coalesce(args_preview->'result',presentation->'result') as result`} from rpe_v5.rpe_pending_external_request
      where world_id=${c.w} and branch_id=${c.b} and source_protocol in ('mcp','blueprint_verb')
        and coalesce(presentation->>'principal',args_preview->>'actorSeat')=${principal}
      order by created_at desc limit 100`).map(wire)}),
    async listResources() { return {resources:cast ? [] : permitted.map(m=>({key:m.blueprintId,revision:m.semver,name:m.bundle!.title}))}; },
    async readResource(pin) {
      if (cast) return;
      const m=permitted.find(m=>m.blueprintId===pin.key && m.semver===pin.revision);
      return m && {...pin,text:m.bundle!.description,mimeType:"text/plain"};
    },
  },64);
  registry.scope=scope;
  registerDomains(registry,scope,routes,mounts);
  return registry;
}

export async function mcp(daemon:RphDaemonHandle,owner:NonNullable<Context["owner"]>,authenticate:(req:Request)=>Promise<{viewer:Viewer}>) {
  const {sql,connectionUrl}=daemon.pg;
  await ensureAcpSchema(sql);
  await sql`create index if not exists rpe_mcp_request_actor_idx on rpe_v5.rpe_pending_external_request
    (world_id,branch_id,(args_preview->>'actorSeat'),created_at desc)`;
  await sql`create index if not exists rpe_mcp_request_pending_idx on rpe_v5.rpe_pending_external_request
    (created_at,request_id) where status='pending'`;
  let handler:ReturnType<typeof createMcpHttpHandler>|undefined;
  const timers=new TrackedTimerRegistry();
  const streams=new Set<{branch:string;principal:string;id:string;send:()=>void;close:()=>void}>();
  async function handle(request:Request) {
    if (!["GET","POST","DELETE"].includes(request.method)) missing();
    const token=request.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1] ?? required();
    const [grant]=await sql`select g.* from rpe_v5.rpe_mcp_grant g join rpe_v5.rpe_branch b using(world_id,branch_id)
      where g.token_sha256=${digest(token)} and g.revoked_at is null and b.disposition='live' limit 1`;
    const role=grant?.seat_role as SeatRole|undefined;
    const viewer:Viewer=grant ? grantViewer({world_id:grant.world_id,branch_id:grant.branch_id,
      seat_id:grant.seat_id,seat_role:role!}) : (await authenticate(request)).viewer;
    if (!grant && (viewer.principalKind!=="owner" || viewer.veilPolicy!=="open")) denied();
    const params=new URL(request.url).searchParams;
    const world=params.get("worldId"),branch=params.get("branchId");
    const [row]=grant ? [grant] : await sql`select world_id,branch_id from rpe_v5.rpe_branch where disposition='live'
      ${world ? sql`and world_id=${world} and branch_id=${branchKey(world,branch ?? "main")}` : sql``}
      order by updated_at desc,branch_id limit 1`;
    if (!row) return daemon.handleMcp(request,viewer.sessionId ?? "owner");
    const w=row.world_id,b=row.branch_id;
    if (world && w!==world || branch && b!==branchKey(w,branch)) denied();
    const principal=grant?.grant_id ?? viewer.sessionId ?? "owner";
    const c:Context={sql,connectionUrl,owner,supervisor:owner.kernel,viewer,w,b,params:{worldId:w,branchId:shortId(b)},signal:request.signal,embedQuery:owner.providers.embedding?.embedQuery};
    const {routes}=await import("../server/operations");
    const registry=catalog({context:c,principal,role,writePolicy:grant?.write_policy,client:grant?.label},await active(c),routes);
    handler ??=createMcpHttpHandler(new Discovery(registry));
    const reply=await current.run(registry,()=>handler!(request,principal+"@"+b));
    if (registry.forbidden || registry.faultStatus) return new Response(reply.body,{status:registry.forbidden ? 403 : registry.faultStatus,headers:reply.headers});
    const id=request.headers.get("mcp-session-id");
    if (id && request.method==="DELETE" && reply.ok) for (const s of streams) if (s.id===id) s.close();
    if (!id || reply.status!==405 || request.method!=="GET" || !request.headers.get("accept")?.includes("text/event-stream")) return reply;
    let cancel:()=>void;
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        const end=()=>{streams.delete(listener);request.signal.removeEventListener("abort",close);timers.cancel(expiry);};
        const close=()=>{end();controller.close();};
        const expiry=timers.scheduleTimeout(close,30*60_000);
        const listener={id,principal,branch:b,close,send() {
          if ((controller.desiredSize ?? 0)>0) controller.enqueue(new TextEncoder().encode(
            "event: message\ndata: "+JSON.stringify({jsonrpc:"2.0",method:"notifications/tools/list_changed"})+"\n\n"));
        }};
        cancel=end;
        streams.add(listener);
        request.signal.addEventListener("abort",close,{once:true});
        controller.enqueue(new TextEncoder().encode(": connected\n\n"));
      },
      cancel(){cancel();},
    }),{headers:{"content-type":"text/event-stream","cache-control":"no-store"}});
  }
  // The server's synchronous close hook must revoke transports before the
  // listener stops. Async owners can also wait for process-group reaping.
  let cleanup:Promise<PromiseSettledResult<unknown>[]>|undefined;
  function close() {
    if (cleanup) return;
    cancelSignIns(daemon);
    cleanup=Promise.allSettled([closeOutbound(daemon)]);
    for (const s of streams) s.close();
    handler?.close();
    timers[Symbol.dispose]();
  }
  return {handle,changed(branch:string){for (const s of streams) if (s.branch===branch) s.send();},
    revoke(id:string){for (const s of streams) if (s.principal===id) s.close();},
    close,async [Symbol.asyncDispose](){close();await cleanup;}};
}
