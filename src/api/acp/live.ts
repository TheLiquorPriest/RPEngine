// CORE §§6–7, 12, CONTRACT §6.3. Resolve only explicit app bindings. The
// app runs as a seat, with the same host tool checks as its standing Pi peer.
import { readScopedFile } from "../system/files";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { actorIdOf, mcpResult, openSessionClient, seatId, type SessionClient } from "rp-harness";
import type { SeatRole } from "../../kernel/types";
import type { RphHostOptions } from "../../pipeline/phase-a";
import { storedSeat } from "../../minds/tiers/seat";
import { compileSeatPrompt } from "../../pipeline/zones";
import { SEAT_EPISTEMIC_MATRIX, assertSeatToolAllowed, type SeatScope } from "../../pipeline/seats";
import { denied, head, invalid, key, shortId, type Context } from "../server/wire";
import { createHudRoutes } from "../hud";
import { mountAcpSeat, type SeatTool } from "./driver";
import { connection } from "./connections";

const roles:Record<string,SeatRole>=Object.fromEntries((Object.keys(SEAT_EPISTEMIC_MATRIX) as SeatRole[])
  .map(name=>[name==="Principal Character" ? "character" : name.toLowerCase().replaceAll(" ","-"),name]));
const roleFor=(actor:string)=>actor==="lead" ? "author" : actor.startsWith("character:") ? "character" : actor;
type Binding={role:string;id:string;model:string;configured:string};
async function bindings(c:Context) {
  return await c.sql<Binding[]>`select a.role,p.id,p.profile->>'modelId' model,a.config->>'modelId' configured
    from rpe_v5.rpe_seat_model_override a join rpe_v5.rpe_connection p on p.id=a.config->>'connectionId'
    where a.role=any(${Object.keys(roles)}::text[]) and p.profile->>'kind'='antigravity_acp'
      and a.config->>'enabled' is distinct from 'false' limit ${Object.keys(roles).length}`;
}
async function run(c:Context,branch:Binding,actor:string,client:SessionClient,text:string,privateOnly=false) {
  const {id,model,configured}=branch,slug=branch.role,role=roles[slug] ?? denied();
  if (model!==configured) invalid("Match the connection’s model before using this seat.");
  const {providers}=c.owner!,sessionId=c.session!;
  const [prompt,doc]=await Promise.all(["system-prompt.md","tools.yml"].map(async name=>{
    const file=await readScopedFile(c,{path:".agents/"+slug+"/"+name,full:true,...c.w && {worldId:c.w,branchId:shortId(c.b)}});
    if (file.off || !file.content) invalid("Enable the seat’s guidance and tools before using it.");
    return file.content;
  }));
  const allow=(Bun.YAML.parse(doc) as {tools?:unknown})?.tools;
  if (!Array.isArray(allow) || !allow.every(name=>typeof name==="string")) invalid("Check the seat’s tool list.");
  const who=actor.replace(/^character:/,"");
  const understudy=slug==="understudy" ? await storedSeat(c.sql,{worldId:c.w,branchId:c.b,actorId:who}):undefined;
  const scope:SeatScope={actorId:who,understudy:understudy?.understudyMode,who,member:slug==="ensemble",assigned:slug==="co-gm",veilOpen:c.viewer.veilPolicy==="open",
    audience:SEAT_EPISTEMIC_MATRIX[role].knots==="own" ? "pov_actor" : slug==="author" ? "author_horizon" :
      slug==="workshop-architect" ? "workshop_architect" : "gm_steward"};
  const tools:SeatTool[]=[],host=providers.tools;
  const context=withAbortSignal(c.signal,BACKGROUND_CONTEXT);
  const view=client.getSnapshot();
  const conversationId=view.actors.find(a=>a.id===actor)?.conversationId ?? view.view.conversation.id;
  if (host && !privateOnly) for (const spec of await host.definitions({sessionId},context)) {
    if (!allow.includes(spec.name)) continue;
    const readOnlyHint=["chronicle_search","chronicle_span","world_graph_query","recall","canon_check","canon_read",
      "epistemic_query","desk_read","macro_eval"].includes(spec.name);
    try { assertSeatToolAllowed(role,spec.name,{...scope,acp:true,writing:!readOnlyHint && !spec.requiresApproval}); }
    catch { continue; }
    const action={name:spec.name,description:spec.description,inputSchema:spec.inputSchema as {type:"object"},
      annotations:{readOnlyHint}};
    if (spec.requiresApproval) {
      // A proposal has no host invocation. Keep the original arguments intact
      // and bind the owner's decision to the branch revision separately.
      tools.push({...action,async requestApproval(args) {
        const requestId=key();
        const result=await c.sql`insert into rpe_v5.rpe_pending_external_request
          (request_id,world_id,branch_id,source_protocol,source_label,action_name,args_preview,status,created_at,presentation)
          select ${requestId},world_id,branch_id,'acp',${id},${spec.name},${c.sql.json(args as never)},'pending',${Date.now()},
            jsonb_build_object('headSeq',head_seq,'actorSeat',${actor}::text,'sessionId',${sessionId}::text,
              'conversationId',${conversationId}::bigint)
          from rpe_v5.rpe_branch where world_id=${c.w} and branch_id=${c.b} and disposition in ('live','rehearsal')`;
        if (result.count!==1) denied();
        return mcpResult({pendingApproval:true,requestId});
      }});
    } else tools.push({...action,async call(args) {
        const result=await host.invoke({sessionId,actorId:actor,conversationId,callId:key(),tool:spec.name,args:args as import("rp-harness/contracts").HostToolCall["args"]},context);
        return mcpResult(result.text ? JSON.parse(result.text) : result);
      }});
  }
  await using mounted=await mountAcpSeat(c,id,{seatId:seatId(actor),role,host:client,scope,tools,optIn:true});
  if (slug==="assistant") {
    const compiled=compileSeatPrompt({role:slug,roleGuidance:prompt,guidanceFragments:[],toolSchemas:[doc],
      identity:{world:"",writing:"",simulation:""},sceneFrame:"",topology:"",wiki:[],digests:[],tier2Memories:[],
      tier1Slots:[],worldClockMs:c.w ? (await head(c,{})).clock : Date.now(),sensoryReceipts:[],newestBeat:text},
      {statelessWindow:true});
    text=compiled.systemBlocks.map(b=>b.text).join("\n\n");
  }
  return await mounted.prompt([{type:"text",text}]);
}
type Retry={action:string;replacementConnectionId?:string;seatId?:string;modelId?:string};
export async function liveSeats(c:Context,retry?:Retry):Promise<NonNullable<RphHostOptions["external"]>> {
  const byRole=new Map((await bindings(c)).map(b=>[b.role,b]));
  // A replacement applies to this interrupted seat only. The recovery journal
  // validates its identity before play can invoke the replacement.
  if (retry?.action==="swap_seat_connection" && retry.replacementConnectionId && retry.seatId) {
    const role=roleFor(actorIdOf(retry.seatId));
    const next=await connection(c,retry.replacementConnectionId);
    if (next.kind==="antigravity_acp") {
      const model=next.modelId ?? denied();
      byRole.set(role,{id:next.id,role,model,configured:retry.modelId ?? model});
    } else byRole.delete(role);
  }
  return {
    bound:(actor,role)=>byRole.has(role ?? roleFor(actorIdOf(actor))),
    async speak(host,actor,text,plan,role) {
      const binding=byRole.get(role ?? roleFor(actor)) ?? denied();
      const result=await run(c,binding,actor,host.rph!.client,text);
      return {text:result.text,provenance:{...result.provenance,seatId:actor,seatRole:binding.role,connectionId:binding.id,
        transport:"acp",modelId:result.provenance.model}};
    },
  };
}
export async function assistantBinding(c:Context) {
  return (await bindings(c)).find(r=>r.role==="assistant");
}
export async function assistantSeat(c:Context,binding:Binding,client:SessionClient,text:string,privateOnly=false) {
  await client.registerSeat({id:"assistant",name:"Assistant",kind:"external"});
  return await run(c,binding,"assistant",client,text,privateOnly);
}
export async function askHud(c:Context,input:Record<string,unknown>,binding:Binding) {
  const route=createHudRoutes(async facts=>{
    const {cut}=await head(c,{});
    c.session=cut.rphSessionId;
    const parent=await openSessionClient(c.owner!.daemon.hostInstance,c.session,withAbortSignal(c.signal,BACKGROUND_CONTEXT),
      ()=>({worldId:c.w,branchId:c.b}));
    try {
      const {text,provenance:p}=await assistantSeat(c,binding,parent,JSON.stringify(facts),true);
      return {answer:text,provenance:{connection:binding.id,model:p.model ?? binding.model,effort:p.effort ?? "",time:p.timestamp}};
    } finally { await parent.close(); }
  }).find(r=>r.path==="/hud/assistant/ask")!;
  return await route.run(c,input);
}
