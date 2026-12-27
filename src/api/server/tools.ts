// CORE §§5.2, 6.2, 7.2. Bind each host call to Pi's actual session and standing actor.
// Reuse route schemas for shared operations. Private calls use the mind's own caller checks.
import { BACKGROUND_CONTEXT,withAbortSignal } from "@earendil-works/chord/context";
import { join } from "node:path";
import { arr, bool, compile, int, map, oneOf, unknown, obj, opt, str, type Schema } from "@earendil-works/pi-schema";
import { createSession } from "@earendil-works/pi-durable";
import { MuxArtifactDocFamily, MuxArtifactPartDocFamily } from "pi-multiplex";
import { openPostgresStorage, openSessionClient, seatId, type RphDaemonHandle, type RphDaemonOptions } from "rp-harness";
import type { HostToolCall,HostToolSpec } from "rp-harness/contracts";
import { checkProtectedUnknowns, queryRelations } from "../../kernel/entities";
import type { SeatRole } from "../../kernel/types";
import { inspectEpistemicDivergence } from "../../minds/membrane";
import { deskOwner, readPrivateDeskDoc, writePrivateDeskDoc } from "../../minds/desk";
import { growthField, proposeTier3Growth, raiseCastObjection } from "../../minds/growth";
import { memories,memoryColumns,livedMemory,recallMemories,selfRow } from "../../minds/tiers";
import { assertSeatToolAllowed, SEAT_EPISTEMIC_MATRIX } from "../../pipeline/seats";
import { promisePole } from "../../kernel/promises";
import { movementFields } from "../../pipeline/company/workflows";
import { proposePromise } from "../../pipeline/company/filings";
import { curateCompanyCanon } from "../../pipeline/phase-a/material";
import { canInspect,lineage } from "../../minds/tiers/access";
import { visibleTurn, storedBeats, promiseSuccessor } from "../../pipeline/phase-a/store";
import { readChronicleWindow } from "../../pipeline/situations";
import { readCanonArticleForSeat } from "../../wiki/activation/trace";
import { checkRetconFence } from "../../wiki/compiler";
import { createCanonProposal } from "../../wiki/proposals";
import type { KernelSupervisor } from "../../supervisor";
import { BlueprintAudienceSchema,isInspection,readBlueprintMounts } from "../../blueprints";
import { turnsFor } from "./active-turns";
import { claimKeys } from "../../pipeline/claims";
import { ApiFault } from "./wire";
import { invoke as invokeVerb, pov } from "./blueprint";
import { scope } from "./template";
import { authorizeRequest } from "../auth";
import { namesOf } from "../routes/world-cast-wiki";
import { systemToolAccess, systemToolDefinitions } from "../system";
import { apiActor, apiTerminal, execute, routes } from "./operations";
import { branch, change, checkId, denied, head, id, invalid, label, missing, ref, seq, shortId, world, type Context } from "./wire";
import type { Providers } from "./providers";

const paths:Record<string,[string,string,string?]>={
  chronicle_search:["POST","/search"],macro_eval:["POST",world+"/macros/evaluate"],
  wiki_edit:["POST","/wiki/articles"],mind_consolidate:["POST","/cast/:actorId/encode-now","actorId"],
  pose_move:["PUT","/entities/:entityId/pose","entityId"],item_transfer:["POST","/entities/:entityId/transfer","entityId"],
  portal_set:["POST","/portals"],reality_link:["POST","/realities"],reality_shift:["PATCH","/realities/:realityId","realityId"],
  picture_draw:["POST","/pictures"],trial_roll:["POST","/gm/trial"],clock_advance:["POST","/gm/advance-clock"],
};
const custom={
  bp_invoke:obj({blueprintId:id,verb:id,args:map(unknown()),dryRun:opt(bool()),audience:opt(BlueprintAudienceSchema),expectedHeadSeq:opt(seq)}),
  canon_read:obj({slug:id,asOfStateSeq:opt(seq)}),
  canon_check:obj({ proposedName:opt(label),claimSummary:label,scopeTags:opt(arr(id)),kind:opt(id),placeId:opt(id),realityId:opt(id) }),
  chronicle_span:obj({ fromTurnSeq:seq,toTurnSeq:seq,includeReceipts:opt(bool()),includeDiffs:opt(bool()) }),
  epistemic_query:obj({factOrReceiptId:id,mode:opt(oneOf(["who_knows","earshot_of","witness_divergence","rumor_path"]))}),
  curate_activated_canon:obj({action:oneOf(["keep","drop_to_ref","bring_back"]),slugs:arr(label,{minItems:1,uniqueItems:true}),reason:opt(label)}),
  world_graph_query:obj({ rootEntityIds:arr(id),types:opt(arr(id)),hops:opt(int({minimum:1})),asOfTurnSeq:opt(seq),realityId:opt(id),limit:opt(seq) }),
  recall:obj({ query:label,entityRefs:opt(arr(id)),limit:opt(int({minimum:1,maximum:8})) }),
  desk_read:obj({ actorId:id,docPath:label }),
  desk_write:obj({ actorId:id,docPath:label,contentMd:str() }),
  friction:obj({ surface:label,needed:label,instead:label,blueprintId:opt(id) }),
  growth_propose:obj({ field:growthField,actorId:id,justification:label,supportingMemoryIds:arr(id),proposedText:label,targetEntityId:opt(id) }),
  cast_objection:obj({ turnSeq:seq,beatIndex:seq,reason:label }),
  lore_propose:obj({ slug:opt(id),entityId:opt(id),expectedCanonRev:seq }),
  write_reply:obj({artifactId:opt(id),part:id,content:opt(str({pattern:"\\S"})),beats:arr(id),brief:opt(unknown()),attach:opt(unknown()),expectedRevision:opt(seq)}),
  reply_edit:obj({artifactId:opt(id),part:id,expectedRevision:seq,patch:str({minLength:1})}),
  reply_release:obj({artifactId:opt(id),through:opt(id),expectedRevision:opt(seq)}),
  promise_file:obj({
    promiseId:opt(id),
    kind:oneOf(["inventory_currency","spatial_travel","entity_detail","clock_obligation","consequence_ruling"]),
    publicTitle:label,
    beatIndex:opt(seq),
    canonicalTargetId:opt(id),
    reconciliationUnitKey:opt(id),
    sovereigntyPole:opt(oneOf(["cold_entropy","plausible_drama","story_defined"])),
    dependsOnIds:opt(arr(id)),
    affectedWorkspaceIds:opt(arr(id)),
    witnessSeatIds:opt(arr(id)),
    spec:map(unknown()),
  }),
  outline_lock:obj({
    beats:arr(obj({ ...movementFields,id:id,content:label,placeId:opt(id),acousticZoneId:opt(id),members:opt(arr(id)) })),
    expectedRevision:opt(seq),
  }),
  outline_amend:obj({
    action:oneOf(["begin","save_relock","cancel"]),
    expectedRevision:seq,
    beats:opt(arr(obj({ ...movementFields,id:id,content:label,placeId:opt(id),acousticZoneId:opt(id),members:opt(arr(id)) }))),
    reason:opt(label),
  }),
};
function roleFor(actor:string):SeatRole {
  if (actor==="lead") return "Author";
  if (actor==="character" || actor.startsWith("character:")) return "Principal Character";
  if (actor.startsWith("understudy:")) return "Understudy";
  if (actor.startsWith("ensemble:")) return "Ensemble";
  const key=actor.toLowerCase().replace(/[ -]/g,"_");
  return (Object.keys(SEAT_EPISTEMIC_MATRIX) as SeatRole[]).find(name=>name.toLowerCase().replace(/[ -]/g,"_")===key) ?? denied();
}

// CONTRACT §§2.6, 8.2. Helpers are unlisted. A stateless conversation has
// no fork point, but both it and a fork have a task owned by the delegator.
async function delegation(d:RphDaemonHandle,call:HostToolCall,seatOfFork:(id:number)=>string) {
  const {sessionId,conversationId,actorId}=call;
  const roles:SeatRole[]=[];
  let cursor=conversationId;
  for (;;) {
    const rows=await d.pg.sql`WITH RECURSIVE chain(id,depth) AS (
      SELECT ${cursor}::bigint,1
      UNION ALL
      SELECT t.conversation_id,p.depth+1 FROM chain p JOIN rph_conversations c
        ON c.session_id=${sessionId} AND c.id=p.id
        JOIN rph_tasks t ON t.session_id=c.session_id AND t.id=c.owner_task_id
        WHERE t.conversation_id<c.id AND p.depth<32
    ) SELECT c.id,c.owner_task_id,t.conversation_id parent,s.actor->>'id' actor_id,s.actor->>'role' role,
      s.actor->'standing' standing,s.actor->'tools' tools
      FROM chain p JOIN rph_conversations c ON c.session_id=${sessionId} AND c.id=p.id
      LEFT JOIN rph_tasks t ON t.session_id=c.session_id AND t.id=c.owner_task_id
        AND t.status<>'terminal' AND NOT t.abort_requested AND t.conversation_id<c.id
      LEFT JOIN LATERAL (SELECT r.content::jsonb actor FROM rph_documents a
        JOIN rph_document_revisions r ON r.session_id=a.session_id AND r.document_id=a.id AND r.kind='base'
        WHERE a.session_id=c.session_id AND a.scope_kind='conversation' AND a.owner_id=c.id
          AND a.kind='rph.actor.state' AND a.retired_at IS NULL AND a.family=0 AND a.key_value=''
        ORDER BY r.seq DESC LIMIT 1) s ON true ORDER BY p.depth LIMIT 32`;
    if (!rows.length) denied();
    for (const row of rows) {
      if (!row.actor_id || Number(row.id)!==cursor || !roles.length && row.actor_id!==actorId) denied();
      const fork=row.actor_id==="branch:"+cursor && row.owner_task_id==null;
      const seat=fork ? seatOfFork(cursor) : row.actor_id;
      const role=roleFor(row.role ?? seat);
      if (roles.length) {
        assertSeatToolAllowed(role,"delegate",{assigned:true});
        const tools=row.tools;
        if (tools && (Array.isArray(tools) ? !tools.includes(call.tool) :
          Array.isArray(tools.remove) ? tools.remove.includes(call.tool) : !["on","deferred"].includes(tools[call.tool]))) denied();
      }
      if ((row.standing===true || fork) && row.owner_task_id==null && roles.length) {
        return {actorId:seat as string,conversationId:cursor,role:roles[0],parents:[...roles.slice(1),role]};
      }
      if (!row.parent || row.standing!==false || !row.role || row.actor_id!=="helper:"+row.owner_task_id) denied();
      roles.push(role);
      cursor=Number(row.parent);
    }
  }
}
function read<T>(schema:Schema<T>,args:unknown):T {
  if (!compile(schema).check(args)) {
    if (schema===custom.promise_file) {
      const shape=schema as {properties?:Record<string,Schema<unknown>>;required?:string[]};
      const fields=shape.properties ?? {},values=args as Record<string,unknown>;
      for (const name of shape.required ?? []) if (values?.[name]==null) invalid(name+" is required.");
      for (const [field,value] of Object.entries(values ?? {})) {
        if (!Object.hasOwn(fields,field)) invalid(field+" is not a promise field.");
        if (!compile(fields[field]).check(value)) invalid(field+" must match "+JSON.stringify(fields[field]));
      }
    }
    invalid();
  }
  return args as T;
}
export async function hostTools(providers:Providers,daemon:()=>RphDaemonHandle,kernel:KernelSupervisor,dataDir:string):
  Promise<NonNullable<RphDaemonOptions["hostTools"]>> {
  function shared(method:string,suffix:string) {
    return routes.find(r=>r.path===(suffix.startsWith(world) ? suffix : branch+suffix) && r.method===method) ?? missing();
  }
  const briefs=new WeakMap<object,Map<string,{revision:number;beats:string[];brief:unknown;attach:unknown}>>();
  const definitions:HostToolSpec[]=[];
  for (const name of [...Object.keys(paths),...Object.keys(custom)]) {
    const text=await Bun.file(join(providers.workspace,".tools",name+".md")).text();
    const doc=Bun.YAML.parse(text.split("---")[1]) as { description:string;arguments?:Record<string,string> };
    const path=paths[name];
    let schema=path ? shared(path[0],path[1]).schema : custom[name as keyof typeof custom];
    if (path?.[2]) {
      const field=path[2];
      const shape=schema as { properties?:Record<string,unknown>;required?:string[] };
      if (shape.properties) schema={ ...shape,properties:{ ...shape.properties,[field]:id },required:[...shape.required ?? [],field] } as Schema<unknown>;
      else schema=obj({ [field]:id,input:schema });
    }
    const inputSchema=JSON.parse(JSON.stringify(schema));
    for (const [field,description] of Object.entries(doc.arguments ?? {})) {
      if (inputSchema.properties?.[field]) inputSchema.properties[field].description=description;
    }
    definitions.push({ name,description:doc.description,inputSchema,replay:"unsafe" });
  }
  async function invoke(call:HostToolCall,signal:AbortSignal) {
    const d=daemon(),summary=await d.catalog.getSession(call.sessionId);
    const systemAccess=summary?.kind==="assistant" || summary?.kind==="job" ?
      await systemToolAccess(d.pg.sql,d.catalog,call,definitions.find(spec=>spec.name===call.tool) ?? denied()) : undefined;
    const {worldId:w,branchId:b}=systemAccess ?? summary?.scope ?? {};
    if (!w || !b || summary?.archived || !b.startsWith(w+":")) denied();
    const active=turnsFor(d).active.get(b);
    const company=!systemAccess && active?.sessionId===call.sessionId ? active.company : undefined;
    // Older takes can fork an unlisted Pi conversation at a beat anchor.
    // Only this run's actual conversation binding can name that fork's seat.
    const seatOfFork=(id:number)=>{
      if (company) for (const [seat,conversation] of company.conversations) if (conversation===id) return seat;
      return denied();
    };
    if (call.actorId==="branch:"+call.conversationId) call={...call,actorId:seatOfFork(call.conversationId)};
    const helper=call.actorId.startsWith("helper:") ? await delegation(d,call,seatOfFork) : undefined;
    const owner=helper ?? call;
    const standing=call.actorId.startsWith("character:") ?
      (await d.readPlane.readActors(call.sessionId)).find(a=>a.id===call.actorId) : undefined;
    const name=call.tool,sessionRole=systemAccess ? "Assistant" : standing?.role==="understudy" ? "Understudy" :
      standing?.role==="ensemble" ? "Ensemble" : helper?.role ?? roleFor(call.actorId),args=call.args;
    const actorId=call.actorId.replace(/^(character|ensemble|understudy):/,"");
    const actor=sessionRole==="Principal Character" || sessionRole==="Ensemble" || sessionRole==="Understudy";
    const params={ worldId:w,branchId:shortId(b) };
    const c:Context={ w,b,params,sql:d.pg.sql,connectionUrl:d.pg.connectionUrl,signal,session:call.sessionId,
      supervisor:kernel,owner:{ dataDir,daemon:d,kernel,providers },viewer:systemAccess?.viewer ?? { authenticated:true,principalKind:"owner",
        allowedPostures:["play"],veilPolicy:actor ? "down" : "open",seatId:actor ? actorId : undefined } };
    const live=company?.conversations.get(owner.actorId)===owner.conversationId ? company : undefined;
    if (helper && !live && !(await d.readPlane.readActors(call.sessionId)).some(a=>
      a.id===owner.actorId && a.standing && a.conversationId===owner.conversationId)) denied();
    const asOfStateSeq=live?.asOfStateSeq;
    const h=await head(c,{asOfStateSeq});
    if (!systemAccess && h.cut.rphSessionId!==call.sessionId) denied();
    // Promotion changes the member's seat tier before the standing conversation
    // is next ensured. Keep Understudy restrictions independent of that tier.
    const self=actor && await selfRow(c.sql,{...ref(c),actorId,asOfStateSeq:h.at});
    const role=sessionRole==="Ensemble" && self && (self.seatTier==="principal" || self.seatTier==="supporting" && !self.ensembleGroupId) ? "Principal Character" : sessionRole;
    const ceilings=[role,...helper?.parents ?? []];
    const authorize=(options:Parameters<typeof assertSeatToolAllowed>[2])=>{
      for (const seat of ceilings) assertSeatToolAllowed(seat,name,{...options,assigned:seat==="Co-GM"});
    };
    const veiled=systemAccess?.viewer?.veilPolicy==="down";
    // Only the authenticated actor supplies this role. Route-backed search
    // carries it through the same trusted viewer into template.scope.
    const toolViewer={...c.viewer,seatRole:role};
    c.viewer=toolViewer;
    const bp=name==="bp_invoke" ? read(custom.bp_invoke,args) : undefined;
    const spec=bp && (await readBlueprintMounts(c.sql,{...ref(c),asOfStateSeq:h.at,blueprintId:bp.blueprintId}))[0]?.bundle?.verbs.find(v=>v.name===bp.verb);
    const inspecting=!!spec && isInspection(spec);
    if (live && !systemAccess && !inspecting) {
      const keys=(...fields:string[])=>fields.flatMap(k=>typeof args[k]==="string"?[args[k]]:[]);
      const claims=claimKeys({placeIds:keys("placeId","fromPlaceId","toPlaceId"),
        actorIds:keys("actorId","actorEntityId"),entityIds:keys("entityId","itemId"),
        storeIds:keys("storeId","sourceStoreId","targetStoreId"),promiseIds:keys("promiseId")});
      if (claims.length) await live.claims?.acquire(claims);
    }
    // Reads stay pinned to the pre-turn cut. Kernels which require a mutable
    // head share one private CoW suffix for this take, including dry runs.
    const writable=async():Promise<Context>=>{
      if (asOfStateSeq===undefined) return c;
      if (!live?.replayBranch || live.closed || active?.committed) denied();
      live.signal?.throwIfAborted();
      return {...c,b:await live.replayBranch()};
    };
    const mind={ ...ref(c),asOfStateSeq,actorId,callerRole:role,callerSeatId:actorId,who:actorId };
    if (name==="bp_invoke") {
      const q=bp ?? denied();
      const audience=actor ? "pov_actor" : role==="Author" ? "author_horizon" : role==="Workshop Architect"
        ? "workshop_architect" : role==="Assistant" ? undefined : "gm_steward";
      const dryRun=inspecting || q.dryRun || (role==="Assistant" && !call.approved);
      authorize({actorId,who:actorId,member:!!self && self.seatTier==="supporting" && !!self.ensembleGroupId,
        audience,understudy:self ? self.understudyMode : undefined,writing:!dryRun,ownerApproved:call.approved});
      try {
        return await invokeVerb(inspecting ? c : await writable(),{...q,dryRun,...inspecting && {expectedHeadSeq:h.at}},
          {seat:role==="Assistant"?undefined:call.actorId,audience,approved:call.approved});
      } catch (error) {
        if (error instanceof ApiFault && error.code==="blueprint_budget_fault") return {ok:false,fault:error.details};
        throw error;
      }
    }
    const line=actor && name==="write_reply";
    if (line && (!live || live.workflowId!=="line" || live.lineActorId!==actorId || live.writing!=="0" ||
      sessionRole==="Ensemble" || !self || (self.seatTier!=="principal" && self.seatTier!=="supporting") || !self.castLineTrusted)) denied();
    authorize({ actorId,who:actorId,member:!!self && self.seatTier==="supporting" && !!self.ensembleGroupId,...line && { workflow:"line" },targetActorId:typeof args.actorId==="string" ? args.actorId : undefined,
      writing:!["chronicle_search","chronicle_span","world_graph_query","recall","canon_read","canon_check","epistemic_query","desk_read","macro_eval"].includes(name),
      ownerApproved:call.approved,veilOpen:c.viewer.veilPolicy==="open",trusted:!!self && self.castLineTrusted,understudy:self ? self.understudyMode : undefined });
    const run=async (method:string,path:string,input:Record<string,unknown>,extra:Record<string,string>={})=>{
      const route=shared(method,path),target={...params,...extra};
      if (systemAccess?.viewer) authorizeRequest(c.viewer,route.access,target,input);
      if (asOfStateSeq!==undefined && name!=="macro_eval" && name!=="chronicle_search") {
        // The public dispatcher constructs a routable branch from URL params.
        // Keep the internal key on the trusted side of the same worker op.
        const ctx=await writable(),parsed=route.parse(input) as Record<string,unknown>;
        if (route.plane==="main" || route.plane==="blueprint") return route.run({...ctx,params:target},parsed);
        return kernel.dispatch(route.plane==="terminal"?apiTerminal:apiActor,{
          db:ctx.connectionUrl,path:route.path,method,params:target,input:parsed,w:ctx.w,b:ctx.b,viewer:{...ctx.viewer},
        },{actorKey:ctx.b,signal});
      }
      return await execute(d,kernel,providers,dataDir,{},route,target,c.viewer,input,signal);
    };
    if (Object.hasOwn(paths,name)) {
      const [method,path,field]=paths[name];
      const input={ ...args };
      if (name==="item_transfer" || name==="pose_move") {
        const ids=[args.actorEntityId,args.entityId].filter((id):id is string=>typeof id==="string");
        const {roster,violation}=await import("../../pipeline/company/workflows");
        for (const seat of await roster(c.sql,ref(c),[],ids,asOfStateSeq)) {
          if (seat.human && seat.mode!=="free") violation();
          const [consulted]=await c.sql`SELECT 1 FROM rpe_v5.rpe_turn_seat_context_trace t
            WHERE t.world_id=${w} AND t.branch_id=${b} AND t.literary_turn_seq=${live && active ? active.turnSeq:h.cut.asOfTurnSeq+1}
              AND t.seat_id=${"character:"+seat.entityId} AND t.take_id=coalesce(${live?.takeId ?? null},
                (SELECT take_id FROM rpe_v5.rpe_turn_seat_context_trace WHERE world_id=${w} AND branch_id=${b}
                  AND seat_id=${owner.actorId} ORDER BY literary_turn_seq DESC,state_seq DESC,beat_index DESC LIMIT 1)) LIMIT 1`;
          if (!consulted) violation();
        }
      }
      if (asOfStateSeq!==undefined && (name==="macro_eval" || name==="chronicle_search")) {
        input.asOfStateSeq=Math.min(asOfStateSeq,Number(input.asOfStateSeq ?? asOfStateSeq));
        if (input.asOfTurnSeq!=null && Number(input.asOfTurnSeq)>h.cut.asOfTurnSeq) denied();
      }
      if (name==="macro_eval") input.branchId=shortId(b);
      if (name==="chronicle_search") {
        const allowed=veiled ? [2,3] : SEAT_EPISTEMIC_MATRIX[role].layers.filter(layer=>
          ceilings.every(seat=>SEAT_EPISTEMIC_MATRIX[seat].layers.includes(layer)));
        if (Array.isArray(input.layers) && input.layers.some(n=>!allowed.includes(n as 1|2|3|4))) denied();
        input.layers ??= [...allowed];
        input.branchScope="current";
      }
      if (!field) return await run(method,path,input);
      const value=input[field];
      if (typeof value!=="string" || !checkId(value)) invalid();
      delete input[field];
      return await run(method,path,(input.input ?? input) as Record<string,unknown>,{ [field]:value });
    }
    switch(name) {
      case "promise_file": {
        if (!live || live.closed || active?.committed) denied();
        return proposePromise(live,call.actorId,read(custom.promise_file,args),promisePole(h.cut.sovereigntyProfile));
      }
      case "outline_lock": {
        if (!live || live.closed || role!=="Author" || call.actorId!=="lead") denied();
        const {beats,expectedRevision}=read(custom.outline_lock,args);
        return live.lockOutline(beats,expectedRevision);
      }
      case "outline_amend": {
        if (!live || live.closed || role!=="Author" || call.actorId!=="lead") denied();
        const {action,expectedRevision,beats,reason}=read(custom.outline_amend,args);
        if (action!=="save_relock" && beats) invalid();
        return live.amend(action,expectedRevision,beats,"author",reason);
      }
      case "canon_read": {
        const q=read(custom.canon_read,args);
        if (q.asOfStateSeq!=null && q.asOfStateSeq>h.at) denied();
        const at=q.asOfStateSeq==null ? h : await head(c,{asOfStateSeq:q.asOfStateSeq});
        // A helper opens the parent's trace under the narrower canon lens.
        const lens=helper?.parents.find(seat=>!["Author","Co-Writer","GM"].includes(seat)) ?? role;
        const access=scope(c,at,actor ? role : lens);
        if (veiled && !access.viewerSeatId) access.viewerSeatId=await pov(c,at.cut);
        return await readCanonArticleForSeat(c.sql,access,{
          slug:q.slug,asOfStateSeq:at.at,seatId:systemAccess ? access.viewerSeatId ?? (veiled ? undefined : systemAccess.actorSeat) : owner.actorId,
          takeId:live?.takeId,
        });
      }
      case "canon_check": {
        const q=read(custom.canon_check,args);
        const fence=await checkRetconFence(c.sql,scope(c,h,role),{claimSummary:q.claimSummary,proposedName:q.proposedName,asOfStateSeq:h.at});
        if (fence.verdict==="retcon_fenced") return fence;
        return await checkProtectedUnknowns(c.sql,{ ...ref(c),...q,asOfStateSeq,scopeTags:[...q.scopeTags ?? [],q.kind,q.placeId,q.realityId].filter((v):v is string=>!!v) });
      }
      case "world_graph_query": {
        const q=read(custom.world_graph_query,args);
        if (asOfStateSeq!==undefined && q.asOfTurnSeq!=null && q.asOfTurnSeq>h.cut.asOfTurnSeq) denied();
        if (!veiled) return await queryRelations(c.sql,{ ...ref(c),...q,asOfStateSeq:q.asOfTurnSeq==null?asOfStateSeq:undefined });
        // Use the World inspector's visibility projection at the requested cut.
        // A hidden intermediary must not enable a walk into another neighborhood.
        if (q.hops && q.hops!==1) denied();
        const at=await head(c,q);
        const edges=await queryRelations(c.sql,{...ref(c),...q,realityId:at.r,asOfStateSeq:at.at,publicOnly:true});
        const names=await namesOf(c,at,edges.flatMap(e=>[e.fromEntityId,e.toEntityId]));
        return edges.flatMap(({type,fromEntityId,toEntityId})=>names.has(fromEntityId) && names.has(toEntityId)
          ? [{type,fromEntityId,toEntityId}] : []);
      }
      case "chronicle_span": {
        const q=read(custom.chronicle_span,args);
        if (q.fromTurnSeq>q.toTurnSeq || q.toTurnSeq-q.fromTurnSeq>=100) invalid();
        const evidence=!!(q.includeDiffs || q.includeReceipts);
        if (evidence && (veiled || ceilings.some(seat=>seat!=="Author" && seat!=="Co-Writer"))) denied();
        const ask={...ref(c),veilOpen:!veiled,viewerSeatId:veiled?c.viewer.seatId:undefined,asOfStateSeq,
          beforeTurnSeq:Math.min(q.toTurnSeq,h.cut.asOfTurnSeq)+1,afterTurnSeq:q.fromTurnSeq-1,limit:100};
        const data=await readChronicleWindow(c.sql,ask);
        if (!data.items.length) return evidence ? data.items : data;
        const sql=c.sql;
        // Match the winning take, including inherited prefixes. Never
        // return forensic payloads for excluded sides or a different take.
        const rows=await sql`WITH ${lineage(sql,ask)}, selected AS (
          SELECT DISTINCT ON (c.turn_seq) c.turn_seq,c.active_take_id,c.branch_id,
            c.exclude_player_input AS hide_input,c.exclude_ai_reply AS hide_reply
          FROM lineage l JOIN rpe_v5.rpe_chronicle_turn c ON ${visibleTurn(sql)}
          WHERE c.turn_seq=ANY(${data.items.map(i=>i.turnSeq)}::bigint[]) ORDER BY c.turn_seq,l.hop DESC)
          SELECT t.*, ARRAY(SELECT b.beat_index FROM
            (${storedBeats(sql,{worldId:w,branchId:sql`t.branch_id`},sql`t.turn_seq`,sql`t.active_take_id`)}) b
            WHERE CASE WHEN b.part_name LIKE 'player-%' THEN NOT t.hide_input ELSE NOT t.hide_reply END) AS allowed,
            ${evidence ? sql`(SELECT jsonb_agg(page) FROM (
              SELECT receipt_id,state_seq,literary_turn_seq,op_kind,actor_seat,blueprint_id,before_slice,after_slice,
                CASE WHEN op_kind='promise' THEN ${promiseSuccessor(sql,ask)} ELSE superseded_by_receipt_id END AS superseded_by_receipt_id
              FROM lineage l JOIN rpe_v5.rpe_kernel_receipt r ON r.world_id=l.wid AND r.branch_id=l.bid AND r.state_seq<=l.cap
              WHERE r.literary_turn_seq=t.turn_seq AND r.take_id=t.active_take_id AND NOT t.hide_input AND NOT t.hide_reply
              ORDER BY receipt_id DESC LIMIT 100) page)` : sql`NULL`} AS receipts
          FROM selected t LIMIT ${data.items.length}`;
        const cuts=new Map(rows.map(r=>[Number(r.turn_seq),r]));
        const items=data.items.flatMap(item=>{
          const cut=cuts.get(item.turnSeq);
          if (!cut || cut.active_take_id!==item.activeTakeId) return [];
          const beats=item.beats.filter(b=>cut.allowed.includes(b.beatIndex));
          if (!beats.length && (cut.hide_input || cut.hide_reply)) return [];
          return [{...item,beats,rulingAnswer:cut.hide_reply?null:item.rulingAnswer,...evidence && {receipts:cut.receipts ?? []}}];
        });
        return evidence ? items : {...data,items};
      }
      case "curate_activated_canon": {
        if (!live || live.closed || helper || role!=="Author") denied();
        return curateCompanyCanon(live,read(custom.curate_activated_canon,args));
      }
      case "epistemic_query": {
        const {factOrReceiptId:key,mode}=read(custom.epistemic_query,args);
        const viewer={callerPrincipal:{...c.viewer,branchId:b},veilState:c.viewer.veilPolicy};
        if (!canInspect(viewer)) denied();
        const cut={...ref(c),asOfStateSeq:h.at,realityId:h.r};
        const {sql}=c;
        const evidence=await sql`WITH ${memories(sql,cut)}
          SELECT ${memoryColumns(sql)} FROM memories WHERE source_artifact_id=${key}
          ORDER BY actor_id,episode_id LIMIT 201`;
        if (evidence.length>200) invalid("Select a smaller group of witnesses.");
        const artifact=evidence.map(livedMemory);
        const receiptId=artifact[0]?.provenance.sourceReceiptIds[0] ?? key;
        if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(receiptId)) invalid("Choose a receipt or artifact.");
        const result=await inspectEpistemicDivergence(sql,{...cut,...viewer,receiptId});
        const witnesses=artifact.length ? [...Map.groupBy(artifact,m=>m.actorId)].map(([actorId,memories])=>{
          const witness=result.witnesses.find(w=>w.actorId===actorId);
          return {actorId,clarity:witness?.clarity ?? "clear",memories,perceivedText:memories[0].subjectiveText,
            beliefs:witness?.beliefs.filter(b=>b.supportingEpisodeIds.some(id=>memories.some(m=>m.episodeId===id))) ?? []};
        }) : result.witnesses;
        const heard=new Set(witnesses.map(w=>w.actorId));
        const outOfEarshotActorIds=result.outOfEarshotActorIds.filter(id=>!heard.has(id));
        if (mode==="who_knows" && role!=="Co-GM") return {actors:[...new Set(witnesses.filter(w=>w.memories.length).map(w=>w.actorId))]};
        if (mode==="earshot_of" || role==="Co-GM") return {witnesses:witnesses.map(({actorId,clarity})=>({actorId,clarity})),outOfEarshotActorIds};
        if (mode==="rumor_path") return {sources:witnesses.flatMap(w=>w.memories.map(m=>({actorId:w.actorId,provenance:m.provenance,
          sourceActorId:m.sourceActorId,sourceEpisodeId:m.sourceEpisodeId})))};
        return artifact.length ? {sourceArtifactId:key,receiptId,witnesses,outOfEarshotActorIds} : result;
      }
      case "recall": return await recallMemories(c.sql,{ ...mind,...read(custom.recall,args) });
      case "desk_read": {
        const q=read(custom.desk_read,args),ownerId=deskOwner(role,q.actorId),latest=live?.deskWrites.get(ownerId);
        const at=live ? Math.max(live.asOfStateSeq ?? live.planStateSeq ?? h.at,latest?.stateSeq ?? 0) : asOfStateSeq;
        return await readPrivateDeskDoc(c.sql,{...mind,...q,actorId:ownerId,branchId:latest?.branchId ?? b,asOfStateSeq:at}) ?? missing();
      }
      case "desk_write": {
        const q=read(custom.desk_write,args),ownerId=deskOwner(role,q.actorId),target=await writable();
        const result=await change(target,{expectedHeadSeq:target===c ? h.n : undefined},async (tx,turnSeq)=>
          writePrivateDeskDoc(tx,{...mind,...ref(target),asOfStateSeq:undefined,...q,actorId:ownerId,turnSeq}));
        if (live && result.headSeq>=(live.deskWrites.get(ownerId)?.stateSeq ?? 0))
          live.deskWrites.set(ownerId,{branchId:target.b,stateSeq:result.headSeq});
        return result;
      }
      case "growth_propose": {
        const target=await writable();
        return await proposeTier3Growth(c.sql,{...mind,...ref(target),asOfStateSeq:undefined,
          ...read(custom.growth_propose,args),turnSeq:h.at});
      }
      case "cast_objection": {
        const q=read(custom.cast_objection,args);
        if (live && (live.closed || active?.turnSeq!==q.turnSeq)) denied();
        // Historical minds are read-only. A proposed replacement owns
        // its objection until the new take wins the branch transaction.
        const objection=live?.retelling ? {...q,actorId,objectionId:crypto.randomUUID(),
          beatId:q.turnSeq+":"+q.beatIndex,disposition:"pending" as const} : await raiseCastObjection(c.sql,{...mind,...q});
        live?.objections.push(objection);
        live?.changed?.();
        return objection;
      }
      case "lore_propose": return await createCanonProposal(c.sql,scope(await writable(),h,role),read(custom.lore_propose,args));
      case "friction": return await run("POST","/friction",{ ...read(custom.friction,args),turnSeq:h.cut.asOfTurnSeq,actorSeat:call.actorId });
      case "write_reply": case "reply_edit": case "reply_release": {
        const client=await openSessionClient(d.hostInstance,call.sessionId,withAbortSignal(signal,BACKGROUND_CONTEXT),()=>ref(c));
        try {
          const supplied=read<{artifactId?:string;expectedRevision?:number}>(custom[name],args);
          const artifactId=supplied.artifactId ?? live?.replyId;
          if (!live || !artifactId || live.replyId!==artifactId || live.closed) denied();
          if (live.amendingByAuthor && role==="Author") denied();
          await live.ready();
          const reader=createSession(await openPostgresStorage(d.pg.sql,call.sessionId,{ ownsPool:false }));
          try {
          const draft=await reader.snapshot(MuxArtifactDocFamily,artifactId,BACKGROUND_CONTEXT);
          if (!draft || draft.kind!=="ReplyDraft" || draft.locked) denied();
          const expectedRevision=supplied.expectedRevision ?? draft.revision;
          if (line && (!draft.membrane.allowSeats?.includes(seatId(call.actorId)) ||
            draft.partOrder.some(part=>part!==live.writing))) denied();
          if (name==="write_reply") {
            const q=read(custom.write_reply,args);
            if (live.writing!==q.part) denied();
            const movement=live.movements.get(q.part);
            if (live.movements.size && (!movement || live.writing!==q.part || movement.writer!==call.actorId ||
              movement.feedsFromSectionIds.some(id=>!q.beats.includes(id)))) denied();
            const key=JSON.stringify([call.actorId,q.part]);
            const pending=briefs.get(live) ?? new Map();
            const prior=pending.get(key);
            if (!q.content) {
              if (!q.brief || draft.revision!==expectedRevision) invalid("Supply the movement brief or finished prose for this revision.");
              const sections=movement && !line ? q.beats.map(id=>{
                if (!movement.feedsFromSectionIds.includes(id)) denied();
                return live.sections.find(s=>s.id===id) ?? missing();
              }) : undefined;
              pending.set(key,{revision:expectedRevision,beats:q.beats,brief:q.brief,attach:q.attach});
              briefs.set(live,pending);
              return {artifactId,expectedRevision,part:q.part,beats:q.beats,brief:q.brief,attach:q.attach,sections,status:"awaiting_prose"};
            }
            if (prior && (prior.revision!==expectedRevision || !Bun.deepEquals(prior.beats,q.beats)))
              invalid("Read the revised movement before submitting the prose.");
            const saved=await client.mutateArtifact({ action:"upsertPart",artifactId,expectedRevision,partId:q.part,
              content:q.content,authorSeatId:seatId(call.actorId),metadata:JSON.parse(JSON.stringify({beatIds:q.beats,brief:q.brief ?? prior?.brief,attach:q.attach ?? prior?.attach})),
              ...movement && {feedsFromSectionIds:movement.feedsFromSectionIds,basedOnArtifactRevision:movement.revision} });
            pending.delete(key);
            return saved;
          }
          if (name==="reply_release") {
            const q=read(custom.reply_release,args);
            const through=q.through ?? draft.partOrder.at(-1) ?? missing();
            if (!draft.partOrder.includes(through)) missing();
            if (!live.reviewing || role!=="Author" || draft.revision!==expectedRevision || through!==draft.partOrder.at(-1)) denied();
            await live.check("reply.release");
            // The host validates every edited part before moving the physical
            // release fence. A request must not edit that verified revision.
            live.releaseRequested={through,revision:expectedRevision};
            return {artifactId,expectedRevision,through,status:"requested"};
          }
          const q=read(custom.reply_edit,args);
          if (live.editing!==q.part && (role!=="Author" || live.writing!==q.part) ||
            live.lineActorId || q.part.startsWith("player-")) denied();
          const part=await reader.snapshot(MuxArtifactPartDocFamily,artifactId+":"+q.part,BACKGROUND_CONTEXT) ?? missing();
          return await client.mutateArtifact({ action:"editPart",artifactId,expectedRevision,expectedPartRevision:part.revision,
            partId:q.part,content:q.patch });
          } finally { await reader.close(BACKGROUND_CONTEXT); }
        } finally { await client.close(); }
      }
      default: denied();
    }
  }
  return {
    async onActorHeld({sessionId,actorId,scope}) {
      const d=daemon(),summary=await d.catalog.getSession(sessionId);
      const branch=summary?.scope?.branchId;
      if (!branch || !summary?.scope?.worldId) return;
      const registry=turnsFor(d);
      const run=registry.active.get(branch)?.company;
      // An outline amendment holds Reply only. The Author still owns
      // the turn and must be able to file and relock while Reply waits.
      const replyOnly=scope==="room" && run?.holdingReply && run.lanes.get("Reply")?.includes(actorId);
      if (run && !run.closed && !replyOnly) await run.pauseClaims(actorId);
      await d.pg.sql`UPDATE rpe_v5.rpe_structural_claim_lease SET holder_status='paused'
        WHERE world_id=${summary!.scope!.worldId} AND branch_id=${branch} AND holder_seat=${actorId}
          AND holder_run_id IS DISTINCT FROM ${run?.runId ?? null} AND holder_status='active' AND expires_at>${Date.now()}`;
    },
    async definitions({sessionId}) { return systemToolDefinitions(daemon().catalog,sessionId,definitions); },
    async invoke(call,ctx) {
      const output=await invoke(call,ctx.abortSignal ?? new AbortController().signal);
      return { text:JSON.stringify(output) };
    },
  };
}
