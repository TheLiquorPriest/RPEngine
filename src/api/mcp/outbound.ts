// CORE §§7.1,12, API §12.2, CONTRACT §6.1. Only local consent enables a transport.
// Bind discovery to the caller's registry before listing, and tear it down on revoke or cancellation.
import { basename } from "node:path";
import { createRegistry, type Registry } from "@earendil-works/pi-durable";
import { arr, map, obj, oneOf, opt, str, unknown, type Static } from "@earendil-works/pi-schema";
import { McpClientManager, bindMcpManagerToRegistry, configFingerprint, type McpConnection } from "rp-harness";
import { seatRoleSchema, type SeatRole } from "../../kernel/types";
import { SEAT_EPISTEMIC_MATRIX, assertSeatToolAllowed } from "../../pipeline/seats";
import { approvals, consent, consentRequired, hasConsent, readSecrets, updateSecrets } from "../acp/store";
import { ApiFault, conflict, denied, empty, id, invalid, label, missing, one, route, type Context, type Route } from "../server/wire";

const named="/integrations/mcp-servers",out="/integrations/outbound-mcp/servers";
const allowedRoles=Object.freeze((Object.keys(SEAT_EPISTEMIC_MATRIX) as SeatRole[])
  .filter(r=>SEAT_EPISTEMIC_MATRIX[r].outboundMcp));
const fields={transport:opt(oneOf(["http","stdio"])),target:opt(label),url:opt(label),command:opt(label),
  args:opt(arr(str())),cwd:opt(label),env:opt(map(str())),headers:opt(map(str()))};
const patch=obj(fields);
const ask=obj({name:id,...fields});
const action=obj({seatRole:seatRoleSchema,tool:opt(label),toolName:opt(label),args:opt(map(unknown())),
  arguments:opt(map(unknown())),fingerprint:opt(id)});
function checkRole(role:SeatRole) {
  if (!allowedRoles.includes(role)) denied();
}
function location(config:McpConnection) {
  if (config.transport==="http") return new URL(config.url).origin;
  if (config.transport==="stdio") return basename(config.command);
  return config.pipeId;
}
function configuration(name:string,q:Static<typeof patch>,old?:McpConnection):McpConnection {
  const transport=q.transport ?? old?.transport ?? invalid();
  if (old && old.transport!==transport || name in Object.prototype) invalid();
  if (transport==="http") {
    if (q.command || q.args || q.cwd || q.env || q.url && q.target) invalid();
    const previous=old?.transport==="http" ? old : undefined;
    const url=q.url ?? q.target ?? previous?.url ?? invalid();
    if (!URL.canParse(url)) invalid();
    const u=new URL(url);
    if (!["https:","http:"].includes(u.protocol) || u.username || u.password || u.hash) invalid();
    const headers=q.headers ?? (previous?.url===url ? previous.headers : undefined);
    return {name,transport,url,...headers && {headers}};
  }
  if (transport!=="stdio" || q.url || q.headers || q.command && q.target) invalid();
  const previous=old?.transport==="stdio" ? old : undefined;
  const command=q.command ?? q.target ?? previous?.command ?? invalid();
  const same=previous?.command===command ? previous : undefined;
  const args=q.args ?? same?.args,env=q.env ?? same?.env,cwd=q.cwd ?? same?.cwd;
  return {name,transport,command,...args && {args},...env && {env},...cwd && {cwd}};
}
type Row={name:string;target:string;transport:string;approved:boolean;fingerprint:string;tool_count:number};
async function summary(c:Context,row:Row,enabled?:ReadonlySet<string>) {
  const {name,target,transport,fingerprint,tool_count:toolCount}=row;
  const approved=row.approved && (enabled?.has(fingerprint) ?? await hasConsent(c.owner!.dataDir,"mcp-command",fingerprint));
  return {name,target,transport,fingerprint,approved,toolCount,allowedRoles};
}
type Lease={ name:string;fingerprint:string;close:()=>Promise<void> };
const live=new WeakMap<object,Set<Lease>>();
export function closeOutbound(owner:object,name?:string,fingerprint?:string) {
  const leases=live.get(owner);
  return Promise.all([...(leases ?? [])].filter(l=>(!name || l.name===name) &&
    (!fingerprint || l.fingerprint===fingerprint)).map(l=>l.close()));
}
async function save(c:Context,name:string,q:Static<typeof patch>,edit:boolean) {
  const row=await updateSecrets(c,async (d,tx)=>{
    const servers=d.mcpServers ??= {};
    const prior=Object.hasOwn(servers,name) ? servers[name] : undefined;
    if (edit && !prior) missing();
    if (!edit && prior) conflict();
    const config=configuration(name,q,prior);
    const fingerprint=configFingerprint(config);
    servers[name]=config;
    const saved=one(await tx<Row[]>`insert into rpe_v5.rpe_connection_mcp as s(name,transport,target,fingerprint)
      values (${name},${config.transport},${location(config)},${fingerprint})
      on conflict(name) do update set target=excluded.target,fingerprint=excluded.fingerprint,
        approved=s.approved and s.fingerprint=excluded.fingerprint,
        tool_count=case when s.fingerprint=excluded.fingerprint then s.tool_count else 0 end returning *`);
    return {saved,old:prior && configFingerprint(prior)};
  });
  if (row.old && row.old!==row.saved.fingerprint) await closeOutbound(c.owner!.daemon,name,row.old);
  return summary(c,row.saved);
}

export async function openOutbound(c:Context,name:string,role:SeatRole,registry:Registry,approve?:string) {
  checkRole(role);
  const row=one(await c.sql<Row[]>`select * from rpe_v5.rpe_connection_mcp where name=${name} limit 1`);
  if (!row.approved && !approve) consentRequired();
  const config=(await readSecrets(c))?.mcpServers?.[name] ?? missing();
  if (row.fingerprint!==configFingerprint(config) || config.name!==name || approve && row.fingerprint!==approve) conflict();
  const connection=await consent(c.owner!.dataDir,"mcp-command",config);
  const manager=new McpClientManager(connection.gate,[config]);
  const unbind=bindMcpManagerToRegistry(manager,registry,{servers:[name]});
  const daemon=c.owner!.daemon;
  const leases=live.get(daemon) ?? new Set<Lease>();
  live.set(daemon,leases);
  let closed:Promise<void>|undefined;
  const abort=()=>{ void close().catch(()=>{}); };
  function close() {
    return closed ??= (async()=>{
      leases.delete(lease);
      c.signal.removeEventListener("abort",abort);
      unbind();
      connection[Symbol.dispose]();
      await manager.close();
    })();
  }
  const lease={name,fingerprint:row.fingerprint,close};
  leases.add(lease);
  c.signal.addEventListener("abort",abort,{once:true});
  try {
    c.signal.throwIfAborted();
    const tools=await manager.discover(name);
    connection.gate.require(config);
    const [current]=await c.sql<Row[]>`update rpe_v5.rpe_connection_mcp set approved=true,tool_count=${tools.length}
      where name=${name} and fingerprint=${row.fingerprint} and (approved or ${!!approve}) returning *`;
    if (!current) conflict();
    return { row:current,tools,[Symbol.asyncDispose]:close,async call(tool:string,args:Record<string,unknown>) {
      assertSeatToolAllowed(role,"mcp:"+name,{ownerApproved:connection.gate.enabled(config)});
      if (!tools.some(t=>t.remoteName===tool)) missing();
      const result=await manager.callTool(name,tool,args,{signal:c.signal});
      return {externalTool:true,server:name,tool,seatRole:role,result};
    }};
  } catch(e) {
    await close();
    if (e instanceof ApiFault) throw e;
    throw new ApiFault("seat_fault","The external tool server couldn’t connect. Check the server and its approval.");
  }
}
async function approve(c:Context,q:{fingerprint:string}) {
  await using lease=await openOutbound(c,c.params.name,"Assistant",createRegistry(),q.fingerprint);
  return {...await summary(c,lease.row),tools:lease.tools.map(t=>t.remoteName)};
}
async function call(c:Context,q:Static<typeof action>) {
  checkRole(q.seatRole);
  if (q.tool && q.toolName || q.args && q.arguments) invalid();
  const tool=q.tool ?? q.toolName ?? invalid();
  await using lease=await openOutbound(c,c.params.name,q.seatRole,createRegistry());
  if (q.fingerprint && lease.row.fingerprint!==q.fingerprint) conflict();
  try { return await lease.call(tool,q.args ?? q.arguments ?? {}); }
  catch(e) {
    if (e instanceof ApiFault) throw e;
    throw new ApiFault("seat_fault","The external tool call was interrupted.");
  }
}
export const outbound:Route[]=[
  ...[named,out].flatMap(path=>[
    route("GET",path,"owner",empty,async c=>{
      const rows=await c.sql<Row[]>`select * from rpe_v5.rpe_connection_mcp order by name limit 200`;
      const enabled=rows.some(r=>r.approved) ? await approvals(c.owner!.dataDir,"mcp-command") : undefined;
      return Promise.all(rows.map(row=>summary(c,row,enabled)));
    }),
    route("POST",path,"owner",ask,(c,q)=>save(c,q.name,q,false),"main"),
  ]),
  route("PATCH",named+"/:name","owner",patch,(c,q)=>save(c,c.params.name,q,true),"main"),
  route("DELETE",named+"/:name","owner",empty,async c=>{
    const name=c.params.name;
    const row=await updateSecrets(c,async (d,tx)=>{
      const r=one(await tx`delete from rpe_v5.rpe_connection_mcp where name=${name} returning name,fingerprint`);
      if (d.mcpServers) delete d.mcpServers[name];
      return r;
    });
    await closeOutbound(c.owner!.daemon,name,row.fingerprint);
    return row;
  },"main"),
  route("POST",out+"/:name/approve","owner",obj({fingerprint:id}),approve,"main"),
  route("POST",out+"/:name/tools/invoke","owner",action,call,"main"),
];
