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
import { readPrivateDeskDoc, writePrivateDeskDoc } from "../../minds/desk";
import { growthField, proposeTier3Growth, raiseCastObjection } from "../../minds/growth";
import { recallMemories, selfRow } from "../../minds/tiers";
import { assertSeatToolAllowed, SEAT_EPISTEMIC_MATRIX } from "../../pipeline/seats";
import { readChronicleWindow, readTurnForensics } from "../../pipeline/situations";
import { checkRetconFence, compileWikiArticle, readRetconFences } from "../../wiki/compiler";
import { applyContinuity } from "../../wiki/compiler/fences";
import { createCanonProposal } from "../../wiki/proposals";
import type { KernelSupervisor } from "../../supervisor";
import { BlueprintAudienceSchema } from "../../blueprints";
import { turnsFor } from "./active-turns";
import { claimKeys } from "../../pipeline/claims";
import { ApiFault } from "./wire";
import { invoke as invokeVerb } from "./blueprint";
import { scope } from "./template";
import { authorizeRequest } from "../auth";
import { namesOf } from "../routes/world-cast-wiki";
import { systemToolAccess, systemToolDefinitions } from "../system";
import { execute, routes } from "./operations";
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
  epistemic_query:obj({ factOrReceiptId:id }),
  world_graph_query:obj({ rootEntityIds:arr(id),types:opt(arr(id)),hops:opt(int({minimum:1})),asOfTurnSeq:opt(seq),realityId:opt(id),limit:opt(seq) }),
  recall:obj({ query:label,entityRefs:opt(arr(id)),limit:opt(int({minimum:1,maximum:8})) }),
  desk_read:obj({ actorId:id,docPath:label }),
  desk_write:obj({ actorId:id,docPath:label,contentMd:str() }),
  friction:obj({ surface:label,needed:label,instead:label,blueprintId:opt(id) }),
  growth_propose:obj({ field:growthField,actorId:id,justification:label,supportingMemoryIds:arr(id),proposedText:label,targetEntityId:opt(id) }),
  cast_objection:obj({ turnSeq:seq,beatIndex:seq,reason:label }),
  lore_propose:obj({ slug:opt(id),entityId:opt(id),expectedCanonRev:seq }),
  whisper_bid:obj({ roomId:id,to:id,text:label }),
  write_reply:obj({ artifactId:id,part:id,content:str({minLength:1}),beats:arr(id),expectedRevision:seq }),
  reply_edit:obj({ artifactId:id,part:id,expectedRevision:seq,patch:str({minLength:1}) }),
  reply_release:obj({ artifactId:id,through:opt(id),expectedRevision:seq }),
  promise_file:obj({
    promiseId:opt(id),
    kind:oneOf(["inventory_currency","spatial_travel","entity_detail","clock_obligation","consequence_ruling"]),
    publicTitle:label,
    beatIndex:opt(seq),
    canonicalTargetId:opt(id),
    reconciliationUnitKey:opt(id),
    dependsOnIds:opt(arr(id)),
    affectedWorkspaceIds:opt(arr(id)),
    witnessSeatIds:opt(arr(id)),
    spec:map(unknown()),
  }),
  outline_lock:obj({
    beats:arr(obj({ id:id,content:label,placeId:opt(id),acousticZoneId:opt(id),members:opt(arr(id)) })),
    expectedRevision:opt(seq),
  }),
  outline_amend:obj({
    action:oneOf(["begin","save_relock","cancel"]),
    expectedRevision:seq,
    beats:opt(arr(obj({ id:id,content:label,placeId:opt(id),acousticZoneId:opt(id),members:opt(arr(id)) }))),
    reason:opt(label),
  }),
};
function roleFor(actor:string):SeatRole {
  if (actor==="lead") return "Author";
  if (actor.startsWith("character:")) return "Principal Character";
  if (actor.startsWith("understudy:")) return "Understudy";
  if (actor.startsWith("ensemble:")) return "Ensemble";
  return (Object.keys(SEAT_EPISTEMIC_MATRIX) as SeatRole[]).find(name=>name.toLowerCase().replace(/[ -]/g,"_")===actor.replaceAll("-","_")) ?? denied();
}
function read<T>(schema:Schema<T>,args:unknown):T {
  if (!compile(schema).check(args)) invalid();
  return args as T;
}
export async function hostTools(providers:Providers,daemon:()=>RphDaemonHandle,kernel:KernelSupervisor,dataDir:string):
  Promise<NonNullable<RphDaemonOptions["hostTools"]>> {
  function shared(method:string,suffix:string) {
    return routes.find(r=>r.path===(suffix.startsWith(world) ? suffix : branch+suffix) && r.method===method) ?? missing();
  }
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
    const standing=call.actorId.startsWith("character:") ?
      (await d.readPlane.readActors(call.sessionId)).find(a=>a.id===call.actorId) : undefined;
    const name=call.tool,sessionRole=systemAccess ? "Assistant" : standing?.role==="understudy" ? "Understudy" :
      standing?.role==="ensemble" ? "Ensemble" : roleFor(call.actorId),args=call.args;
    const actorId=call.actorId.replace(/^(character|ensemble|understudy):/,"");
    const actor=sessionRole==="Principal Character" || sessionRole==="Ensemble" || sessionRole==="Understudy";
    const params={ worldId:w,branchId:shortId(b) };
    const c:Context={ w,b,params,sql:d.pg.sql,connectionUrl:d.pg.connectionUrl,signal,session:call.sessionId,
      supervisor:kernel,owner:{ dataDir,daemon:d,kernel,providers },viewer:systemAccess?.viewer ?? { authenticated:true,principalKind:"owner",
        allowedPostures:["play"],veilPolicy:actor ? "down" : "open",seatId:actor ? actorId : undefined } };
    const h=await head(c,{});
    if (!systemAccess && h.cut.rphSessionId!==call.sessionId) denied();
    // Promotion changes the member's seat tier before the standing conversation
    // is next ensured. Keep Understudy restrictions independent of that tier.
    const self=actor && await selfRow(c.sql,{...ref(c),actorId,asOfStateSeq:h.at});
    const role=sessionRole==="Ensemble" && self && self.seatTier==="principal" ? "Principal Character" : sessionRole;
    const live=turnsFor(d).active.get(b)?.company;
    const veiled=systemAccess?.viewer?.veilPolicy==="down" || !!live?.direct && role==="Narrator";
    if (live && !systemAccess) {
      const keys=(...fields:string[])=>fields.flatMap(k=>typeof args[k]==="string"?[args[k]]:[]);
      await live.claims?.acquire(claimKeys({placeIds:keys("placeId","fromPlaceId","toPlaceId"),
        actorIds:keys("actorId","actorEntityId"),entityIds:keys("entityId","itemId"),
        storeIds:keys("storeId","sourceStoreId","targetStoreId"),promiseIds:keys("promiseId")}));
    }
    const mind={ ...ref(c),actorId,callerRole:role,callerSeatId:actorId,who:actorId };
    if (name==="bp_invoke") {
      const q=read(custom.bp_invoke,args);
      const audience=actor ? "pov_actor" : role==="Author" ? "author_horizon" : role==="Workshop Architect"
        ? "workshop_architect" : role==="Assistant" ? undefined : "gm_steward";
      const dryRun=q.dryRun || (role==="Assistant" && !call.approved);
      assertSeatToolAllowed(role,name,{actorId,who:actorId,member:!!self && self.seatTier==="ensemble_member",assigned:role==="Co-GM",
        audience,understudy:self ? self.understudyMode : undefined,writing:!dryRun,ownerApproved:call.approved});
      try {
        return await invokeVerb(c,{...q,dryRun},{seat:call.actorId,audience,approved:call.approved});
      } catch (error) {
        if (error instanceof ApiFault && error.code==="blueprint_budget_fault") return {ok:false,fault:error.details};
        throw error;
      }
    }
    const line=actor && name==="write_reply";
    if (line && (!live || live.lineActorId!==actorId)) denied();
    assertSeatToolAllowed(role,name,{ actorId,who:actorId,member:!!self && self.seatTier==="ensemble_member",assigned:role==="Co-GM",...line && { workflow:"line" },targetActorId:typeof args.actorId==="string" ? args.actorId : undefined,
      writing:!["chronicle_search","chronicle_span","world_graph_query","recall","canon_read","canon_check","epistemic_query","desk_read","macro_eval"].includes(name),
      ownerApproved:call.approved,veilOpen:c.viewer.veilPolicy==="open",trusted:!!self && self.castLineTrusted,understudy:self ? self.understudyMode : undefined });
    const run=async (method:string,path:string,input:Record<string,unknown>,extra:Record<string,string>={})=>{
      const route=shared(method,path),target={...params,...extra};
      if (systemAccess?.viewer) authorizeRequest(c.viewer,route.access,target,input);
      return await execute(d,kernel,providers,dataDir,{},route,target,c.viewer,input,signal);
    };
    if (Object.hasOwn(paths,name)) {
      const [method,path,field]=paths[name];
      const input={ ...args };
      if (name==="item_transfer" || name==="pose_move") {
        const ids=[args.actorEntityId,args.entityId].filter((id):id is string=>typeof id==="string");
        const {roster,violation}=await import("../../pipeline/company/workflows");
        for (const seat of await roster(c.sql,ref(c),[],ids)) {
          if (seat.human && seat.mode!=="free") violation();
          const [consulted]=await c.sql`SELECT 1 FROM rpe_v5.rpe_turn_seat_context_trace t
            WHERE t.world_id=${w} AND t.branch_id=${b} AND t.literary_turn_seq=${h.cut.asOfTurnSeq+1}
              AND t.seat_id=${"character:"+seat.entityId} AND t.take_id=(SELECT take_id FROM rpe_v5.rpe_turn_seat_context_trace
                WHERE world_id=${w} AND branch_id=${b} AND seat_id=${call.actorId} ORDER BY literary_turn_seq DESC,
                  state_seq DESC,beat_index DESC LIMIT 1) LIMIT 1`;
          if (!consulted) violation();
        }
      }
      if (name==="macro_eval") input.branchId=shortId(b);
      if (name==="chronicle_search") {
        const allowed=veiled ? [2,3] : SEAT_EPISTEMIC_MATRIX[role].layers;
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
      case "canon_read": {
        const q=read(custom.canon_read,args);
        return await c.sql.begin(async tx=>{
          const at=q.asOfStateSeq==null ? h : await head(c,{asOfStateSeq:q.asOfStateSeq},tx);
          const article=await compileWikiArticle(tx,scope(c,at),{slugOrHandle:q.slug,asOfStateSeq:at.at,
            lens:actor ? "character" : veiled ? "spoiler_safe" : "omniscient",characterSeatId:actor ? actorId:undefined});
          // Only return rendered seat material. The editor document contains
          // the original template and the fence's superseded claim.
          const {slug,epistemicTier,stateSeq,asOfStateSeq}=article;
          const fences=actor || veiled ? [] : (await readRetconFences(tx,scope(c,h),h.at)).filter(f=>!f.retracted);
          if (!systemAccess) await tx`UPDATE rpe_v5.rpe_turn_seat_context_trace SET
            available_opened_slugs=array_append(array_remove(available_opened_slugs,${slug}),${slug}),
            available_unopened_slugs=array_remove(available_unopened_slugs,${slug})
            WHERE ctid=(SELECT ctid FROM rpe_v5.rpe_turn_seat_context_trace WHERE world_id=${w} AND branch_id=${b}
              AND seat_id=${call.actorId} ORDER BY literary_turn_seq DESC,state_seq DESC,beat_index DESC LIMIT 1 FOR UPDATE)`;
          return {slug,epistemicTier,stateSeq,asOfStateSeq,opened:true,
            title:applyContinuity(article.title,fences),markdown:applyContinuity(article.markdown,fences)};
        });
      }
      case "canon_check": {
        const q=read(custom.canon_check,args);
        const fence=await checkRetconFence(c.sql,scope(c,h),{claimSummary:q.claimSummary,proposedName:q.proposedName});
        if (fence.verdict==="retcon_fenced") return fence;
        return await checkProtectedUnknowns(c.sql,{ ...ref(c),...q,scopeTags:[...q.scopeTags ?? [],q.kind,q.placeId,q.realityId].filter((v):v is string=>!!v) });
      }
      case "world_graph_query": {
        const q=read(custom.world_graph_query,args);
        if (!veiled) return await queryRelations(c.sql,{ ...ref(c),...q });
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
        if (veiled) {
          if (q.includeDiffs || q.includeReceipts) denied();
          return run("GET","/chronicle",{beforeTurnSeq:q.toTurnSeq+1,afterTurnSeq:Math.max(0,q.fromTurnSeq-1),limit:100});
        }
        const data=await readChronicleWindow(c.sql,{ ...ref(c),veilOpen:true,beforeTurnSeq:q.toTurnSeq+1,afterTurnSeq:q.fromTurnSeq-1,limit:100 });
        if (!q.includeDiffs && !q.includeReceipts) return data;
        if (role!=="Author" && role!=="Co-Writer") denied();
        return await Promise.all(data.items.map(async item=>({ ...item,receipts:(await readTurnForensics(c.sql,{ ...ref(c),turnSeq:item.turnSeq,includeReceipts:true })).receipts })));
      }
      case "epistemic_query": return await run("GET","/epistemics/inspect",{ receiptId:read(custom.epistemic_query,args).factOrReceiptId });
      case "recall": return await recallMemories(c.sql,{ ...mind,...read(custom.recall,args) });
      case "desk_read": return await readPrivateDeskDoc(c.sql,{ ...mind,...read(custom.desk_read,args) }) ?? missing();
      case "desk_write": return await change(c,{ expectedHeadSeq:h.n },async (tx,turnSeq)=>
        await writePrivateDeskDoc(tx,{ ...mind,...read(custom.desk_write,args),turnSeq }));
      case "growth_propose": return await proposeTier3Growth(c.sql,{ ...mind,...read(custom.growth_propose,args),turnSeq:h.at });
      case "cast_objection": return await raiseCastObjection(c.sql,{ ...mind,...read(custom.cast_objection,args) });
      case "lore_propose": return await createCanonProposal(c.sql,scope(c,h),read(custom.lore_propose,args));
      case "friction": return await run("POST","/friction",{ ...read(custom.friction,args),turnSeq:h.cut.asOfTurnSeq,actorSeat:call.actorId });
      case "write_reply": case "reply_edit": case "reply_release": case "whisper_bid": {
        const client=await openSessionClient(d.hostInstance,call.sessionId,withAbortSignal(signal,BACKGROUND_CONTEXT),()=>ref(c));
        try {
          if (name==="whisper_bid") {
            const {roomId,to,text}=read(custom.whisper_bid,args);
            if (!client.getSnapshot().rooms.some(r=>r.id===roomId && r.members.includes(call.actorId) && r.members.includes(to))) denied();
            const room=await client.openRoom(roomId);
            try { return await room.postMessage({ actorId:call.actorId,to,text,delivery:"passive" }); }
            finally { await room.close(); }
          }
          const {artifactId,expectedRevision}=read<{artifactId:string;expectedRevision:number}>(custom[name],args);
          if (!live || live.replyId!==artifactId || live.closed) denied();
          await live.ready();
          const reader=createSession(await openPostgresStorage(d.pg.sql,call.sessionId,{ ownsPool:false }));
          try {
          const draft=await reader.snapshot(MuxArtifactDocFamily,artifactId,BACKGROUND_CONTEXT);
          if (!draft || draft.kind!=="ReplyDraft" || draft.locked) denied();
          if (line && (!draft.membrane.allowSeats?.includes(seatId(call.actorId)) || draft.partOrder.length>0)) denied();
          if (name==="write_reply") {
            const q=read(custom.write_reply,args);
            const movement=live.movements.get(q.part);
            if (live.movements.size && (!movement || live.writing!==q.part || movement.writer!==call.actorId ||
              movement.feedsFromSectionIds.some(id=>!q.beats.includes(id)))) denied();
            return await client.mutateArtifact({ action:"upsertPart",artifactId,expectedRevision,partId:q.part,
              content:q.content,authorSeatId:seatId(call.actorId),metadata:{ beatIds:q.beats },
              ...movement && {feedsFromSectionIds:movement.feedsFromSectionIds,basedOnArtifactRevision:movement.revision} });
          }
          if (name==="reply_release") {
            const q=read(custom.reply_release,args);
            const through=q.through ?? draft.partOrder.at(-1) ?? missing();
            if (!draft.partOrder.includes(through)) missing();
            // Request a release. Only composeDraft may move the fence after checking the final revisions.
            const part=await reader.snapshot(MuxArtifactPartDocFamily,artifactId+":"+through,BACKGROUND_CONTEXT) ?? missing();
            return await client.mutateArtifact({action:"editPart",artifactId,expectedRevision,partId:through,
              expectedPartRevision:part.revision,content:part.content,metadata:{...part.metadata,releaseRequested:true}});
          }
          const q=read(custom.reply_edit,args);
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
    async onActorHeld({sessionId,actorId}) {
      const d=daemon(),summary=await d.catalog.getSession(sessionId);
      const branch=summary?.scope?.branchId;
      if (!branch || !summary?.scope?.worldId) return;
      const registry=turnsFor(d);
      const run=registry.active.get(branch)?.company;
      if (run) await run.claims?.yield("released");
      await d.pg.sql`UPDATE rpe_v5.rpe_structural_claim_lease SET holder_status='paused',expires_at=${Date.now()}
        WHERE world_id=${summary!.scope!.worldId} AND branch_id=${branch} AND holder_seat=${actorId}
          AND holder_status='active' AND expires_at>${Date.now()}`;
    },
    async definitions({sessionId}) { return systemToolDefinitions(daemon().catalog,sessionId,definitions); },
    async invoke(call,ctx) {
      const output=await invoke(call,ctx.abortSignal ?? new AbortController().signal);
      return { text:JSON.stringify(output) };
    },
  };
}
