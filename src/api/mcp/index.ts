// API §12.2 and CORE §12. RPH owns the protocol, version, principal-bound sessions and cancellation.
// A request sees one branch catalog. Changes invalidate discovery without mutating an in-flight registry.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { obj, oneOf, opt } from "@earendil-works/pi-schema";
import { McpActionRegistry, McpDispatcher, createMcpHttpHandler, mcpResult, type RphDaemonHandle } from "rp-harness";
import { readBlueprintMounts, type BlueprintAudience } from "../../blueprints";
import { TrackedTimerRegistry } from "../../supervisor";
import { seatRoleSchema, type SeatRole } from "../../kernel/types";
import { loadBlueprintGuidance } from "../../pipeline/zones";
import { invoke, inspections } from "../server/blueprint";
import { ApiFault, branchKey, denied, empty, id, invalid, key, label, missing, one, required, route, shortId,
  wire, type Context, type Viewer, type Route } from "../server/wire";

const grants="/integrations/mcp-grants",pending="/integrations/pending-requests";
const digest=(token:string)=>createHash("sha256").update(token).digest("hex");
const policy=oneOf(["read_only","draft_only","confirm_writes"]);
const roles:Partial<Record<SeatRole,BlueprintAudience>>={
  "Principal Character":"pov_actor",Ensemble:"pov_actor",Understudy:"pov_actor",GM:"gm_steward","Co-GM":"gm_steward",
  Clerk:"gm_steward",Author:"author_horizon","Workshop Architect":"workshop_architect",Assistant:"gm_steward",
};
export const integrations:Route[]=[
  route("POST",grants,"owner",obj({worldId:id,branchId:opt(id),seatId:opt(id),seatRole:seatRoleSchema,
    label,writePolicy:opt(policy),write_policy:opt(policy)}),async(c,q)=>{
    if (!roles[q.seatRole] || roles[q.seatRole]==="pov_actor" && !q.seatId) invalid();
    const token=randomBytes(32).toString("base64url"),grantId=key();
    one(await c.sql`insert into rpe_v5.rpe_mcp_grant
      (grant_id,token_sha256,world_id,branch_id,seat_role,seat_id,write_policy,label,created_at)
      select ${grantId},${digest(token)},world_id,branch_id,${q.seatRole},${q.seatId ?? null},
        ${q.writePolicy ?? q.write_policy ?? "read_only"},${q.label},${Date.now()}
      from rpe_v5.rpe_branch where world_id=${c.w} and branch_id=${c.b} and disposition='live' returning grant_id`);
    return {token,grantId};
  }),
  route("GET",grants,"owner",empty,async({sql})=>(await sql`select grant_id,label,world_id,branch_id,
    seat_role,seat_id,write_policy,created_at from rpe_v5.rpe_mcp_grant where revoked_at is null
    order by created_at desc limit 200`).map(wire)),
  route("DELETE",grants+"/:grantId","owner",empty,async c=>wire(one(await c.sql`update rpe_v5.rpe_mcp_grant
    set revoked_at=${Date.now()} where grant_id=${c.params.grantId} and revoked_at is null returning grant_id`))),
  route("GET",pending,"owner",empty,async({sql})=>(await sql`select * from rpe_v5.rpe_pending_external_request
    where status='pending' order by created_at,request_id limit 200`).map(wire)),
  ...["approve","deny"].map(action=>route("POST",pending+"/:requestId/"+action,"owner",empty,async c=>{
    const [r]=await c.sql`update rpe_v5.rpe_pending_external_request set status=${action==="approve" ? "approved":"denied"},
      resolved_at=${Date.now()} where request_id=${c.params.requestId} and status='pending' returning *`;
    if (!r) missing();
    return {requestId:r.request_id,status:r.status};
  })),
];

type Scope={context:Context;principal:string;role?:SeatRole;writePolicy?:string};
type Registry=InstanceType<typeof McpActionRegistry>;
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
const active=(c:Context)=>readBlueprintMounts(c.sql,{worldId:c.w,branchId:c.b}).then(ms=>ms.filter(m=>m.enabled && m.bundle && m.granularity!=="off"));
function catalog(scope:Scope,mounts:Awaited<ReturnType<typeof active>>) {
  const {context:c,principal,role,writePolicy}=scope;
  const audience=role && roles[role];
  const tools=mounts.flatMap(m=>m.bundle!.verbs.filter(v=>!audience || v.audience===audience)
    .map(v=>({m,v,name:m.blueprintId+"."+v.name})));
  const permitted=mounts.filter(m=>tools.some(t=>t.m===m));
  const state={worldId:c.w,branchId:shortId(c.b),seatRole:role ?? "owner",writePolicy,
    blueprints:permitted.map(m=>({id:m.blueprintId,title:m.bundle!.title,semver:m.semver}))};
  const registry=new McpActionRegistry({
    bootstrap:()=>mcpResult(state),
    guidance:async()=>mcpResult({fragments:(await loadBlueprintGuidance(permitted,new Set(),c.owner!.providers.workspace,true))(role ?? "Author")}),
    resume:async()=>mcpResult({...state,...wire(one(await c.sql`select head_seq,active_reality_id from rpe_v5.rpe_branch
      where world_id=${c.w} and branch_id=${c.b} limit 1`))}),
    approvalStatus:async()=>mcpResult({requests:(await c.sql`select request_id,status,action_name from rpe_v5.rpe_pending_external_request
      where world_id=${c.w} and branch_id=${c.b} and args_preview->>'actorSeat'=${principal}
      order by created_at desc limit 100`).map(wire)}),
    async listResources() { return {resources:permitted.map(m=>({key:m.blueprintId,revision:m.semver,name:m.bundle!.title}))}; },
    async readResource(pin) {
      const m=permitted.find(m=>m.blueprintId===pin.key && m.semver===pin.revision);
      return m && {...pin,text:m.bundle!.description,mimeType:"text/plain"};
    },
  },64);
  registry.registerDomainActions("bp",tools.map(({m,v,name})=>{
    const approvalPolicy=m.verbApprovalPolicies[v.name] ?? v.approvalPolicy;
    const read=inspections.has(v.name);
    return {name,description:v.description,title:v.title,annotations:{readOnlyHint:read || writePolicy==="read_only"},
      _meta:{approvalPolicy,audience:v.audience},inputSchema:v.inputSchema as {type:"object"},
      async call(args,{signal}) {
        const context={...c,signal};
        const ask={blueprintId:m.blueprintId,verb:v.name,args};
        const access={seat:principal,audience,expectedPolicy:approvalPolicy};
        try {
          if (!read && approvalPolicy==="owner_confirm" && writePolicy!=="read_only" && writePolicy!=="draft_only") {
            const response=await invoke(context,ask,access);
            return mcpResult(response.ok ? response : {...response,status:"pending"});
          }
          if (!read && writePolicy==="confirm_writes") {
            const preview=await invoke(context,{...ask,dryRun:true},access);
            if (!preview.ok) return mcpResult(preview);
            const action="bp."+name;
            const match={args,headSeq:preview.headSeq,actorSeat:principal,semver:m.semver,realityId:preview.realityId};
            const row=await c.sql.begin(async tx=>{
              await tx`select pg_advisory_xact_lock(hashtext(${c.b+principal+name}))`;
              const [found]=await tx`select request_id,status from rpe_v5.rpe_pending_external_request where
                world_id=${c.w} and branch_id=${c.b} and action_name=${action} and source_protocol='mcp'
                and args_preview @> ${tx.json(match as never)} and args_preview->'args'=${tx.json(args as never)}
                order by created_at desc limit 1 for update`;
              if (found) return found;
              return one(await tx`insert into rpe_v5.rpe_pending_external_request
                (request_id,world_id,branch_id,source_protocol,source_label,action_name,args_preview,created_at)
                values (${key()},${c.w},${c.b},'mcp',${m.bundle!.title},${action},
                  ${tx.json({...match,beforeAfterDiff:preview.beforeAfterDiff,wordedPreview:preview.wordedPreview} as never)},${Date.now()})
                returning request_id,status`);
            });
            if (row.status!=="approved") return mcpResult({requestId:row.request_id,status:row.status,...preview});
            return mcpResult(await invoke(context,{...ask,expectedHeadSeq:preview.headSeq},{...access,approved:true}));
          }
          return mcpResult(await invoke(context,{...ask,dryRun:!!writePolicy || approvalPolicy!=="auto"},access));
        } catch (e) {
          if (e instanceof ApiFault) return {...mcpResult({error:{code:e.code,message:e.message,details:e.details}}),isError:true};
          throw e;
        }
      }};
  }));
  return registry;
}

export async function mcp(daemon:RphDaemonHandle,owner:NonNullable<Context["owner"]>,authenticate:(req:Request)=>Promise<{viewer:Viewer}>) {
  const {sql,connectionUrl}=daemon.pg;
  await sql`create table if not exists rpe_v5.rpe_mcp_grant(
    grant_id uuid primary key,token_sha256 text not null unique,world_id text not null,branch_id text not null,
    seat_role text not null,seat_id text,write_policy text not null,label text not null,created_at bigint not null,revoked_at bigint,
    foreign key (world_id,branch_id) references rpe_v5.rpe_branch(world_id,branch_id) on delete cascade)`;
  let handler:ReturnType<typeof createMcpHttpHandler>|undefined;
  const timers=new TrackedTimerRegistry();
  const streams=new Set<{branch:string;principal:string;id:string;send:()=>void;close:()=>void}>();
  async function handle(request:Request) {
    if (!["GET","POST","DELETE"].includes(request.method)) missing();
    const token=request.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1] ?? required();
    const [grant]=await sql`select g.* from rpe_v5.rpe_mcp_grant g join rpe_v5.rpe_branch b using(world_id,branch_id)
      where g.token_sha256=${digest(token)} and g.revoked_at is null and b.disposition='live' limit 1`;
    const role=grant?.seat_role as SeatRole|undefined;
    const viewer:Viewer=grant ? {authenticated:true,principalKind:roles[role!]==="pov_actor" ? "seat_player":"owner",
      seatId:grant.seat_id ?? undefined,veilPolicy:roles[role!]==="pov_actor" ? "down":"open",allowedPostures:["play"]} :
      (await authenticate(request)).viewer;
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
    const c:Context={sql,connectionUrl,owner,supervisor:owner.kernel,viewer,w,b,params:{worldId:w,branchId:shortId(b)},signal:request.signal};
    const registry=catalog({context:c,principal,role,writePolicy:grant?.write_policy},await active(c));
    handler ??=createMcpHttpHandler(new Discovery(registry));
    const reply=await current.run(registry,()=>handler!(request,principal+"@"+b));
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
  return {handle,changed(branch:string){for (const s of streams) if (s.branch===branch) s.send();},
    revoke(id:string){for (const s of streams) if (s.principal===id) s.close();},
    close(){for (const s of streams) s.close();handler?.close();timers[Symbol.dispose]();}};
}
