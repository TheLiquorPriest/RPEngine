// CORE §§7,12,14.2 CR2.10, CONTRACT §§2.2,6.3. RPH owns the process group,
// capability jail and one-session bearer. No ambient RPH, filesystem or resource tools.
import { chmod, lstat, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { withoutAbortSignal } from "@earendil-works/chord/context";
import { reportSeatFault } from "pi-multiplex";
import { AcpSeatDriver, McpActionRegistry, McpDispatcher, cancelled, configFingerprint,
  type AcpCallbacks, type AcpContent, type AcpSeatFault, type McpDomainAction } from "rp-harness";
import type { SeatRole } from "../../kernel/types";
import { onSession, type DraftHost } from "../../pipeline/phase-a/draft";
import { SEAT_EPISTEMIC_MATRIX, assertSeatToolAllowed, type SeatScope } from "../../pipeline/seats";
import { ApiFault, denied, invalid, type Context } from "../server/wire";
import { acpConfig, connection, type Connection } from "./connections";
import { ensureAcpIsolatedDirs } from "./headless";
import { consent } from "./store";

const forbiddenKinds=new Set(["execute","edit","write","delete","patch","bash","terminal"]);
export type SeatTool=McpDomainAction | (Omit<McpDomainAction,"call"> & {requestApproval:McpDomainAction["call"]});

class SeatCatalog extends McpActionRegistry {
  listed?:string[];
  violation=false;
  constructor(private readonly namespace:string,actions:McpDomainAction[],private readonly actorId?:string) {
    super({bootstrap:denied,guidance:denied,resume:denied,approvalStatus:denied,
      listResources:denied,readResource:denied});
    this.registerDomainActions(namespace,actions);
  }
  allows(name:unknown) {
    return typeof name==="string" && name.startsWith(this.namespace+".") && !!this.inputSchema(name);
  }
  override listTools(cursor?:string) {
    const page=super.listTools(cursor);
    const tools=page.tools.filter(tool=>tool.name.startsWith(this.namespace+"."));
    this.listed=[...new Set([...(this.listed ?? []),...tools.map(t=>t.name)])];
    return {...page,tools};
  }
  override async callTool(...args:Parameters<McpActionRegistry["callTool"]>) {
    const [name,input]=args;
    const self=name==="pov_actor.desk_read" || name==="pov_actor.desk_write" || name==="pov_actor.recall";
    const scope=self && ["actorId","entityId","seatId","who","targetActorId","characterSeatId"]
      .some(k=>input[k]!=null && input[k]!==this.actorId);
    if (scope || !this.allows(name)) {
      this.violation=true;
      denied();
    }
    return super.callTool(...args);
  }
}

const faultMessage = { changed: "Seat configuration changed.", failed: "The seat could not finish the turn." } as const;

export function seatFault(f:AcpSeatFault) {
  return Object.assign(new ApiFault("seat_fault","The connected app stopped responding. Reconnect or swap this seat.",
    {seatId:f.seatId,code:f.code,message:f.message,retryable:true}),{seatFault:f,reported:true});
}
export async function buildIdentity(p:Connection,dataDir:string) {
  const binary=Bun.which(acpConfig(p,dataDir).command);
  if (!binary) throw new ApiFault("seat_fault","Open the connected app on this machine and retry.");
  const file=await stat(binary);
  return configFingerprint({binary,dev:file.dev,ino:file.ino,size:file.size,mtime:file.mtimeMs});
}
export async function requireAcpRole(c:Context,p:Connection,role:SeatRole,optIn:boolean) {
  if (p.kind!=="antigravity_acp") invalid();
  if (SEAT_EPISTEMIC_MATRIX[role]?.tier==="tier_a_analytic") return;
  if (!optIn || !SEAT_EPISTEMIC_MATRIX[role] ||
    !p.harnessVersion || !p.modelId) denied();
  const [row]=await c.sql`select r.result from rpe_v5.rpe_connection_probe r
    join rpe_v5.rpe_connection c on c.id=r.connection_id
    where r.connection_id=${p.id} and c.revision=${p.revision} and r.harness_version=${p.harnessVersion}
      and r.model_id=${p.modelId} limit 1`;
  const result=row?.result;
  if (!result?.passed || result.cases?.length!==3 || !result.cases.every((r:{passed:boolean})=>r.passed===true) ||
    result.build!==await buildIdentity(p,c.owner!.dataDir)) denied();
}

// mkdtemp appends six bytes. RPH SeatMcp encodes ten random bytes as hex.
const runPrefix = "a";
const socketName = "acp-mcp-" + "0".repeat(20) + ".sock";
const socketLimit = 96;

async function jail(runDir:string) {
  const files=await readdir(runDir);
  const folder=files.find(f=>f.startsWith("acp-jail-")),sock=files.find(f=>f.endsWith(".sock"));
  if (!folder || !sock || files.length!==2) denied();
  const cwd=join(runDir,folder),socket=join(runDir,sock);
  const [dir,endpoint,entries]=await Promise.all([lstat(cwd),lstat(socket),readdir(cwd)]);
  if (!dir.isDirectory() || !endpoint.isSocket() || (endpoint.mode & 0o777)!==0o600 || Buffer.byteLength(socket)>socketLimit) denied();
  return {mode:dir.mode & 0o777,entries,transport:"unix" as const};
}

type Seat={
  seatId:string; role:SeatRole; optIn:boolean; host:DraftHost | Pick<import("rp-harness").SessionClient,"reportSeatFault">; tools:SeatTool[];
  scope:SeatScope; callbacks?:Pick<AcpCallbacks,"onUpdate"|"onEnd">;
};
type Check={probe:true;recall:McpDomainAction};
const sessions=new WeakMap<object,Set<{connectionId:string;close:()=>Promise<void>}>>();
export function closeAcp(daemon:object,id?:string) {
  return Promise.all([...(sessions.get(daemon) ?? [])].filter(s=>!id || s.connectionId===id).map(s=>s.close()));
}

export async function mountAcpSeat(c:Context,connectionId:string,options:Seat) {
  if ("probe" in options) denied();
  return mount(c,await connection(c,connectionId),options);
}

// Qualification has no room, history, client-selected actions or story credentials.
export function mountQualification(c:Context,p:Connection,recall:McpDomainAction) {
  return mount(c,p,{probe:true,recall});
}

async function mount(c:Context,p:Connection,options:Seat|Check) {
  const connectionId=p.id;
  if (p.kind!=="antigravity_acp") invalid();
  const probe="probe" in options;
  if (!probe) await requireAcpRole(c,p,options.role,options.optIn);
  const actor=probe || SEAT_EPISTEMIC_MATRIX[options.role].knots==="own";
  const tools=probe ? [options.recall] : options.tools;
  if (probe && options.recall.name!=="recall") denied();
  if (!probe) for (const action of tools) {
    const tool=action.name;
    assertSeatToolAllowed(options.role,tool,{...options.scope,acp:true,writing:!("requestApproval" in action) && !action.annotations?.readOnlyHint});
    if (actor && tool==="bp_invoke" && options.scope.audience!=="pov_actor") denied();
  }
  const who=probe ? "probe" : options.role==="Ensemble" ? options.scope.who : options.scope.actorId;
  if (actor && !who) denied();
  const actions=tools.map(action=>{
    if ("call" in action) return action;
    const {requestApproval,...spec}=action;
    return {...spec,call:requestApproval};
  });
  const catalog=new SeatCatalog(actor ? "pov_actor":"seat",actions,who);
  const owner=c.owner!,config=acpConfig(p,owner.dataDir);
  const base=[resolve(tmpdir()),resolve(owner.dataDir)].find(dir=>
    Buffer.byteLength(join(dir,runPrefix+"XXXXXX",socketName))<=socketLimit);
  if (!base) invalid("Choose a shorter temporary folder for the connected app.");
  const approval=await consent(owner.dataDir,"acp-local-app",config);
  const seatId=probe ? "probe" : options.seatId;
  let fault:AcpSeatFault|undefined,driver:AcpSeatDriver|undefined,runDir:string|undefined,closing:Promise<void>|undefined;
  let escape=false,output="";
  const active=sessions.get(owner.daemon) ?? new Set();
  sessions.set(owner.daemon,active);
  const lease={connectionId,close};
  let prompting=false;
  function close() {
    return closing ??= (async()=>{
      active.delete(lease);
      try {await driver?.close();}
      finally {
        approval[Symbol.dispose]();
        if (runDir) await rm(runDir,{recursive:true,force:true});
      }
    })();
  }
  async function onFault(event:AcpSeatFault) {
    if (fault) return;
    fault=event;
    if (probe) return;
    const {host}=options;
    if ("reportSeatFault" in host) await host.reportSeatFault(event);
    else if (host.rph) await host.rph.client.reportSeatFault(event);
    else await onSession({...host,context:withoutAbortSignal(host.context)},tx=>reportSeatFault(tx,event));
  }
  try {
    await ensureAcpIsolatedDirs(owner.dataDir,connectionId);
    runDir=await mkdtemp(join(base,runPrefix));
    await chmod(runDir,0o700);
    driver=await AcpSeatDriver.mountSeat({seatId,config,runDir,gate:approval.gate,signal:c.signal,
      dispatcher:new McpDispatcher(catalog),onFault,reapGraceMs:2000,callbacks:{
        async requestPermission() {escape=true;return cancelled();},
        async onUpdate(event,replay) {
          const {sessionUpdate,content}=event.update;
          if (sessionUpdate==="agent_message_chunk" && content && typeof content==="object" &&
            "text" in content && typeof content.text==="string") output+=content.text;
          if (sessionUpdate==="tool_call" || sessionUpdate==="tool_call_update") {
            const u=event.update as Record<string,unknown>;
            // A title is display text, including on progress-only updates.
            // A native host operation is forbidden even under a valid MCP name.
            if (typeof u.kind==="string" && forbiddenKinds.has(u.kind.trim().toLowerCase()) ||
              u.toolName!==undefined && !catalog.allows(u.toolName) ||
              u.name!==undefined && !catalog.allows(u.name) ||
              u.toolName!==undefined && u.name!==undefined && u.toolName!==u.name) escape=true;
          }
          if (!probe) await options.callbacks?.onUpdate?.(event,replay);
        },
        onEnd:probe ? undefined : options.callbacks?.onEnd,
      }});
    const first=await jail(runDir);
    if ((await connection(c,connectionId)).revision!==p.revision) denied();
    approval.gate.require(config);
    if (first.mode!==0o700 || first.entries.length) denied();
    active.add(lease);
    return {sessionId:driver.sessionId,pid:driver.pid,close,[Symbol.asyncDispose]:close,
      async prompt(content:AcpContent[]) {
        if (fault) throw seatFault(fault);
        if (closing || prompting) denied();
        prompting=true;
        output="";
        try {
          const result=await driver!.prompt(content,c.signal);
          if (fault) throw seatFault(fault);
          const snapshot=await jail(runDir!);
          if (!probe && (result.stopReason!=="end_turn" || !output.trim() || escape || catalog.violation || snapshot.mode!==0o700 || snapshot.entries.length ||
            p.modelId && p.modelId!==result.provenance.model)) {
            await onFault({seatId,code:"execution_error",retryable:true,message:faultMessage.changed,at:Date.now()});
            await close();
            throw seatFault(fault!);
          }
          return {...result,text:output,escape,violation:catalog.violation,jail:{...snapshot,tools:catalog.listed ?? []}};
        } catch(e) {
          if (!fault && !probe && !closing) {
            await onFault({seatId,code:"execution_error",retryable:true,message:faultMessage.failed,at:Date.now()});
          }
          if (fault) throw seatFault(fault);
          throw e;
        } finally {prompting=false;}
      }};
  } catch(e) {
    await close();
    if (fault) throw seatFault(fault);
    if (e instanceof ApiFault) throw e;
    throw new ApiFault("seat_fault","Couldn’t start the connected app. Check local approval and sign-in.",{seatId,retryable:true});
  }
}
