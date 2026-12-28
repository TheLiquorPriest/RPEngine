// CORE §§5.2, 6.2, 7.2. Bind each host call to Pi's actual session and standing actor.
// Reuse route schemas for shared operations. Private calls use the mind's own caller checks.
import { BACKGROUND_CONTEXT,withAbortSignal } from "@earendil-works/chord/context";
import { join } from "node:path";
import { arr, bool, compile, int, lit, map, num, oneOf, unknown, obj, opt, str, type Schema } from "@earendil-works/pi-schema";
import { createSession } from "@earendil-works/pi-durable";
import { MuxArtifactDocFamily, MuxArtifactPartDocFamily } from "pi-multiplex";
import { openPostgresStorage, openSessionClient, seatId, type RphDaemonHandle, type RphDaemonOptions } from "rp-harness";
import type { HostToolCall,HostToolSpec,JsonObject } from "rp-harness/contracts";
import { horizonTierSchema, offscreenSpecSchema, type SeatRole } from "../../kernel/types";
import { deskOwner, readPrivateDeskDoc, writePrivateDeskDoc } from "../../minds/desk";
import { growthField, proposeTier3Growth, raiseCastObjection } from "../../minds/growth";
import { selfRow } from "../../minds/tiers";
import { assertSeatToolAllowed, SEAT_EPISTEMIC_MATRIX } from "../../pipeline/seats";
import { roles } from "../../pipeline/phase-a/standing";
import { storedBeats } from "../../pipeline/phase-a/store";
import { visibleTurn } from "../../kernel/cow/read";
import { promisePole, validatePromiseHorizon } from "../../kernel/promises";
import { movementFields } from "../../pipeline/company/workflows";
import { proposePromise } from "../../pipeline/company/filings";
import { curateCompanyCanon } from "../../pipeline/phase-a/material";
import { readCanonArticleForSeat } from "../../wiki/activation/trace";
import { createCanonProposal } from "../../wiki/proposals";
import type { KernelSupervisor } from "../../supervisor";
import { BlueprintAudienceSchema,isInspection } from "../../blueprints";
import { turnsFor } from "./active-turns";
import { claimKeys } from "../../pipeline/claims";
import { ApiFault } from "./wire";
import { active as activeBlueprints, projectActionsForSeat, type Action, type Scope } from "../actions";
import { protectActionEffort, trialCall } from "../actions/actions";
import { agency } from "../actions/stewardship";
import { castInline, characterWords, sessionSchema } from "../actions/projection";
import { pov } from "./blueprint";
import { scope } from "./template";
import { authorizeRequest } from "../auth";
import { systemToolAccess, systemToolDefinitions } from "../system";
import { apiActor, apiTerminal, execute, routes } from "./operations";
import { branch, change, checkId, denied, head, id, invalid, label, missing, ref, seq, shortId, world, type Context } from "./wire";
import type { Providers } from "./providers";

type ProjectionInput = { readonly description?: string; readonly inputSchema: Record<string, unknown> };
type RoleProjection = { readonly description?: string; readonly inputSchema: JsonObject };

function projectedSpec(spec:Omit<HostToolSpec,"inputSchema">,projections:Record<string,ProjectionInput>,system:boolean):HostToolSpec {
  // The root conversation is called lead in both kinds of session. Keep the
  // Assistant's registration single-arm even before Pi selects the actor.
  const scoped=system && projections.assistant ? {assistant:projections.assistant,lead:projections.assistant} :
    !system && projections.author ? {...projections,lead:projections.author} : projections;
  const roleProjections:Record<string,RoleProjection>=Object.fromEntries(Object.entries(scoped).map(([role,p])=>
    [role,{...p,inputSchema:JSON.parse(JSON.stringify(p.inputSchema)) as JsonObject}]));
  const inputSchema=sessionSchema(Object.values(roleProjections).map(p=>p.inputSchema));
  return {...spec,inputSchema:JSON.parse(JSON.stringify(inputSchema)),roleProjections};
}

const paths:Record<string,[string,string,string?]>={
  chronicle_search:["POST","/search"],macro_eval:["POST",world+"/macros/evaluate"],
  wiki_edit:["POST","/wiki/articles"],mind_consolidate:["POST","/cast/:actorId/encode-now","actorId"],
  pose_move:["PUT","/entities/:entityId/pose","entityId"],item_transfer:["POST","/entities/:entityId/transfer","entityId"],
  portal_set:["POST","/portals"],reality_link:["POST","/realities"],reality_shift:["PATCH","/realities/:realityId","realityId"],
  picture_draw:["POST","/pictures"],trial_roll:["POST","/gm/trial"],clock_advance:["POST","/realities/:realityId/advance-clock","realityId"],
};
const custom={
  bp_invoke:obj({
    expectedHeadSeq:opt(seq),
    realityId:opt(id),
    asActorId:opt(id),
    actingAsOfficeId:opt(id),
    blueprintId:id,
    verb:id,
    args:map(unknown()),
    dryRun:opt(bool()),
    audience:opt(BlueprintAudienceSchema),
  }),
  canon_read:obj({slug:id,asOfStateSeq:opt(seq)}),
  canon_check:obj({ proposedName:opt(label),claimSummary:label,scopeTags:opt(arr(id)),kind:opt(id),placeId:opt(id),realityId:opt(id) }),
  chronicle_span:obj({ fromTurnSeq:seq,toTurnSeq:seq,includeReceipts:opt(bool()),includeDiffs:opt(bool()) }),
  epistemic_query:obj({factOrReceiptId:id,mode:opt(oneOf(["who_knows","earshot_of","witness_divergence","rumor_path"]))}),
  curate_activated_canon:obj({action:oneOf(["keep","drop_to_ref","bring_back"]),slugs:arr(label,{minItems:1,uniqueItems:true}),reason:opt(label)}),
  world_graph_query:obj({
    rootEntityIds:opt(arr(id)),
    types:opt(arr(id)),
    hops:opt(int({minimum:1})),
    asOfStateSeq:opt(seq),
    asOfTurnSeq:opt(seq),
    realityId:opt(id),
    limit:opt(int({minimum:1,maximum:200})),
    cursor:opt(str({maxLength:512})),
  }),
  recall:obj({query:label,entityRefs:opt(arr(id)),limit:opt(int({minimum:1,maximum:8}))}),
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
    kind:oneOf(["inventory_currency","spatial_travel","entity_detail","clock_obligation","consequence_ruling","offscreen_character_beat"]),
    publicTitle:opt(label),
    title:opt(label),
    summary:opt(label),
    realityId:opt(id),
    horizonTier:opt(horizonTierSchema),
    dueClockMs:opt(num()),
    triggerConditionMd:opt(label),
    offscreenSpec:opt(offscreenSpecSchema),
    beatIndex:opt(seq),
    canonicalTargetId:opt(id),
    reconciliationUnitKey:opt(id),
    sovereigntyPole:opt(oneOf(["cold_entropy","plausible_drama","story_defined"])),
    dependsOnIds:opt(arr(id)),
    affectedWorkspaceIds:opt(arr(id)),
    witnessSeatIds:opt(arr(id)),
    spec:opt(map(unknown())),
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
export async function hostTools(providers:Providers,daemon:()=>RphDaemonHandle,kernel:KernelSupervisor,dataDir:string,
  events:Pick<NonNullable<Context["owner"]>,"notifyBranch"|"mcp"|"lifetimeSignal"|"flightLog">):
  Promise<NonNullable<RphDaemonOptions["hostTools"]> & {
    projectSeats(branch:{worldId:string;branchId:string}):Promise<(role:SeatRole)=>string[]>;
  }> {
  function shared(method:string,suffix:string) {
    return routes.find(r=>r.path===(suffix.startsWith(world) ? suffix : branch+suffix) && r.method===method) ?? missing();
  }
  const briefs=new WeakMap<object,Map<string,{revision:number;beats:string[];brief:unknown;attach:unknown}>>();
  const definitions:HostToolSpec[]=[],systemDefinitions:HostToolSpec[]=[];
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
    const spec:HostToolSpec={name,description:doc.description,inputSchema,replay:"unsafe"};
    if (!Object.hasOwn(castInline,name) && name!=="bp_invoke" && name!=="clock_advance") {
      definitions.push(spec);
      systemDefinitions.push(spec);
      continue;
    }
    const projections:Record<string,ProjectionInput>={};
    for (const [slug,role] of Object.entries(roles)) {
      const seat=SEAT_EPISTEMIC_MATRIX[role];
      if (!seat.tools.includes(name)) continue;
      if (seat.knots==="own") {
        if (name==="bp_invoke") continue; // Cast receive only the named, deferred verbs.
        projections[slug]={description:characterWords(doc.description,name),inputSchema:castInline[name as keyof typeof castInline]};
      } else {
        const schema=(role==="Author" || role==="Co-GM") && (name==="bp_invoke" || name==="clock_advance") ?
          {...inputSchema,properties:{...inputSchema.properties,dryRun:lit(true)},required:[...inputSchema.required ?? [],"dryRun"]} : inputSchema;
        projections[slug]={description:doc.description,inputSchema:schema};
      }
    }
    definitions.push(projectedSpec(spec,projections,false));
    systemDefinitions.push(projectedSpec(spec,projections,true));
  }
  const pending=new WeakMap<object,Map<string,ReturnType<typeof activeBlueprints>>>();
  function catalog(worldId:string,branchId:string,loadMounts=true) {
    const d=daemon();
    const c:Context={w:worldId,b:branchId,params:{worldId,branchId:shortId(branchId)},sql:d.pg.sql,connectionUrl:d.pg.connectionUrl,
      signal:new AbortController().signal,supervisor:kernel,owner:{dataDir,daemon:d,kernel,providers},
      viewer:{authenticated:true,principalKind:"owner",allowedPostures:["play"],veilPolicy:"open"}};
    const project=(installed:Awaited<ReturnType<typeof activeBlueprints>>)=>(role?:SeatRole)=>
      projectActionsForSeat({context:c,principal:"catalog",internal:true,role},routes,installed);
    if (!loadMounts) return Promise.resolve(project([]));
    let loading=pending.get(d);
    if (!loading) pending.set(d,loading=new Map());
    let mounts=loading.get(branchId);
    if (!mounts) {
      mounts=activeBlueprints(c).finally(()=>loading.delete(branchId));
      loading.set(branchId,mounts);
    }
    return mounts.then(project);
  }
  async function projectSeats({worldId,branchId}:{worldId:string;branchId:string}) {
    const project=await catalog(worldId,branchId),names=new Map<SeatRole,string[]>();
    return (role:SeatRole)=>{
      let list=names.get(role);
      if (!list) names.set(role,list=[...project(role).keys()]);
      return list;
    };
  }
  async function available(sessionId:string,only?:string) {
    const d=daemon(),session=await d.catalog.getSession(sessionId);
    if (!session || session.archived) denied();
    const {worldId,branchId}=session.scope;
    const system=session.kind==="assistant" || session.kind==="job";
    const specs=(system ? systemDefinitions : definitions).slice();
    if (worldId && branchId && branchId.startsWith(worldId+":") && (!system || session.scope.spoilerScope!=="down")) {
      const project=await catalog(worldId,branchId,!only || only.startsWith("bp."));
      const combined=new Map<string,{spec:Omit<HostToolSpec,"inputSchema">;projections:Record<string,ProjectionInput>}>();
      for (const [slug,role] of Object.entries(roles)) {
        if (system && role!=="Assistant") continue;
        for (const [name,a] of project(role)) {
          if (only && name!==only) continue;
          let entry=combined.get(name);
          if (!entry) {
            entry={spec:{name,description:a.description,
              deferred:a.deferred,replay:a.readOnly ? "safe" : "unsafe",requiresApproval:system && !a.readOnly},projections:{}};
            combined.set(name,entry);
          }
          entry.projections[slug]={description:a.description,inputSchema:a.inputSchema};
        }
      }
      for (const {spec,projections} of combined.values()) specs.push(projectedSpec(spec,projections,system));
      if (!only) {
        const assistant=combined.get("wiki.upsert_article")?.projections.assistant ?? denied();
        const index=specs.findIndex(s=>s.name==="wiki_edit");
        const wiki=specs[index],projections:Record<string,ProjectionInput>={assistant};
        if (!system) for (const [slug,role] of Object.entries(roles)) {
          if (role!=="Assistant" && SEAT_EPISTEMIC_MATRIX[role].tools.includes(wiki.name))
            projections[slug]={description:wiki.description,inputSchema:wiki.inputSchema};
        }
        specs[index]=projectedSpec(wiki,projections,system);
      }
    }
    return systemToolDefinitions(d.catalog,sessionId,specs);
  }
  async function invoke(call:HostToolCall,signal:AbortSignal) {
    const d=daemon(),summary=await d.catalog.getSession(call.sessionId);
    if (call.tool.includes(".") || call.tool==="bp_invoke") protectActionEffort(call.tool,call.args);
    const systemAccess=summary?.kind==="assistant" || summary?.kind==="job" ?
      await systemToolAccess(d.pg.sql,d.catalog,call,(call.tool.includes(".") ? await available(call.sessionId,call.tool) : systemDefinitions).find(spec=>spec.name===call.tool) ?? denied()) : undefined;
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
      standing?.role==="ensemble" ? "Ensemble" : helper?.role ?? roleFor(call.actorId);
    let args=call.args;
    const actorId=call.actorId.replace(/^(character|ensemble|understudy):/,"");
    const actor=sessionRole==="Principal Character" || sessionRole==="Ensemble" || sessionRole==="Understudy";
    const params={ worldId:w,branchId:shortId(b) };
    const c:Context={ w,b,params,sql:d.pg.sql,connectionUrl:d.pg.connectionUrl,signal,session:call.sessionId,
      supervisor:kernel,owner:{ dataDir,daemon:d,kernel,providers,...events },viewer:systemAccess?.viewer ?? { authenticated:true,principalKind:"owner",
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
    // Validate the actor's actual inline schema first. Do not accept even
    // matching client-supplied identity, clock or revision fields from Cast.
    if (actor && Object.hasOwn(castInline,name)) {
      read<unknown>(castInline[name as keyof typeof castInline],args);
      if (name==="desk_read" || name==="desk_write") args={...args,actorId};
      if (name==="write_reply" && live?.writing==="0")
        args={...args,part:live.writing,beats:[...live.movements.get(live.writing)?.feedsFromSectionIds ?? []]};
      if (name==="cast_objection") {
        if (live && (live.closed || !active || active.committed)) denied();
        const turnSeq=live ? active!.turnSeq : h.cut.asOfTurnSeq;
        let beatIndex=live?.currentDraftingBeatIndex;
        if (beatIndex==null) {
          const {sql}=c;
          const [beat]=await sql`select b.beat_index from (${visibleTurn(sql,h.cut,turnSeq)}) t
            cross join lateral (${storedBeats(sql,{worldId:w,branchId:sql`t.branch_id`},turnSeq,sql`t.active_take_id`)}) b
            order by b.beat_index desc limit 1`;
          beatIndex=Number(beat?.beat_index ?? 0);
        }
        args={...args,turnSeq,beatIndex};
      }
    }
    const bp=name==="bp_invoke" ? read(custom.bp_invoke,args) : undefined;
    const mounted=name.startsWith("bp.") || name==="blueprints.invoke_verb" || name==="blueprints.list_atlas_layers" || bp ? await activeBlueprints(c,asOfStateSeq) : [];
    const spec=bp && mounted.find(m=>m.blueprintId===bp.blueprintId)?.bundle?.verbs.find(v=>v.name===bp.verb);
    const actionScope:Scope={context:c,internal:true,role,parents:helper?.parents,principal:call.actorId,approved:call.approved,asOfStateSeq};
    const actionName=bp ? "blueprints.invoke_verb" : name==="clock_advance" ? "realities.advance_clock" :
      role==="Assistant" && name==="wiki_edit" ? "wiki.upsert_article" :
      role==="Assistant" && name==="lore_propose" ? "wiki.propose_canon" : name;
    const projected=(s:Scope):Action=>projectActionsForSeat(s,routes,mounted).get(actionName) ?? denied();
    const action=actionName.includes(".") ? projected(actionScope) : undefined;
    const trial=!!action && trialCall(actionName,args);
    const inspecting=trial || !!spec && isInspection(spec) || !!action?.readOnly;
    if (live && !systemAccess && !inspecting) {
      const keys=(...fields:string[])=>fields.flatMap(k=>typeof args[k]==="string"?[args[k]]:[]);
      const claims=claimKeys({placeIds:keys("placeId","fromPlaceId","toPlaceId"),
        actorIds:[...keys("actorId","actorEntityId","asActorId","actingCharacterId"),
          ...Array.isArray(args.actorIds) ? args.actorIds.filter(id=>typeof id==="string") : []],entityIds:keys("entityId","itemId"),
        storeIds:keys("storeId","sourceStoreId","targetStoreId"),promiseIds:keys("promiseId")});
      if (claims.length) await live.claims?.acquire(claims);
    }
    // Reads stay pinned to the pre-turn cut. Kernels which require a mutable
    // head share one private CoW suffix. A trial must never create that suffix.
    const writable=async():Promise<Context>=>{
      if (asOfStateSeq===undefined) return c;
      if (!live?.replayBranch || live.closed || active?.committed) denied();
      live.signal?.throwIfAborted();
      return {...c,b:await live.replayBranch()};
    };
    const consult=async(ids:string[])=>{
      if (!ids.length) return;
      const {roster,violation}=await import("../../pipeline/company/workflows");
      const refuse=trial ? agency : violation;
      for (const seat of await roster(c.sql,ref(c),[],ids,asOfStateSeq)) {
        if (!seat.human && String(seat.mode)!=="human_only") continue;
        if (seat.mode!=="free") refuse();
        const [consulted]=await c.sql`SELECT 1 FROM rpe_v5.rpe_turn_seat_context_trace t
          WHERE t.world_id=${w} AND t.branch_id=${b} AND t.literary_turn_seq=${live && active ? active.turnSeq:h.cut.asOfTurnSeq+1}
            AND t.seat_id=${"character:"+seat.entityId} AND t.take_id=coalesce(${live?.takeId ?? null},
              (SELECT take_id FROM rpe_v5.rpe_turn_seat_context_trace WHERE world_id=${w} AND branch_id=${b}
                AND seat_id=${owner.actorId} ORDER BY literary_turn_seq DESC,state_seq DESC,beat_index DESC LIMIT 1)) LIMIT 1`;
        if (!consulted) refuse();
      }
    };
    const mind={ ...ref(c),asOfStateSeq,actorId,callerRole:role,callerSeatId:actorId,who:actorId };
    if (action) {
      const specific=actionName==="blueprints.invoke_verb" ? "bp."+String(args.blueprintId)+"."+String(args.verb) :
        actionName.startsWith("bp.") ? actionName : undefined;
      const descriptor=specific && mounted.flatMap(m=>m.bundle!.verbs.map(v=>({m,v})))
        .find(({m,v})=>"bp."+m.blueprintId+"."+v.name===specific);
      for (const parent of helper?.parents ?? []) projected({...actionScope,role:parent});
      if (specific) {
        if (!descriptor || bp?.audience && bp.audience!==descriptor.v.audience) denied();
        const inspection=isInspection(descriptor.v);
        for (const seat of ceilings) assertSeatToolAllowed(seat,"bp_invoke",{actorId,who:actorId,assigned:seat==="Co-GM",
          member:!!self && self.seatTier==="supporting" && !!self.ensembleGroupId,audience:descriptor.v.audience,
          understudy:self ? self.understudyMode : undefined,writing:!inspection && args.dryRun!==true,
          dryRun:args.dryRun===true,inspection,asActorId:typeof args.asActorId==="string" ? args.asActorId:undefined,ownerApproved:call.approved});
      }
      if (actor && role==="Understudy" && (!self || self.understudyMode==="off" ||
          self.understudyMode==="mind" && name!=="cast_mind.recall")) denied();
      if (live && (name==="world_graph.transfer_entity" || name==="blueprints.upsert_map_pin" ||
          name==="realities.transit_portal" || name==="world_graph.upsert_entity" && (args.pose || args.physicalParent))) {
        await consult([args.entityId,...Array.isArray(args.actorIds) ? args.actorIds : []].filter((id):id is string=>typeof id==="string"));
      }
      const {audience,...request}=args;
      const input=bp ? request : args;
      const mutable=!action.readOnly && !(descriptor && isInspection(descriptor.v));
      const target=!trial && (mutable || asOfStateSeq!==undefined && specific) ? await writable() : c;
      try {
        return await (target===c ? action : projected({...actionScope,context:target})).run(input,signal);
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
    const aliases:Record<string,string>={canon_check:"world_graph.canon_check",world_graph_query:"world_graph.world_graph_query",
      chronicle_search:"chronicle.chronicle_search",chronicle_span:"chronicle.chronicle_span",
      epistemic_query:"cast_mind.epistemic_query",recall:"cast_mind.recall"};
    if (Object.hasOwn(aliases,name)) {
      const read=projectActionsForSeat(actionScope,routes,[]).get(aliases[name]) ?? denied();
      return read.run(args,signal);
    }
    const run=async (method:string,path:string,input:Record<string,unknown>,extra:Record<string,string>={})=>{
      const route=shared(method,path),target={...params,...extra};
      if (systemAccess?.viewer) authorizeRequest(c.viewer,route.access,target,input);
      if (asOfStateSeq!==undefined && name!=="macro_eval") {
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
        await consult(ids);
      }
      if (asOfStateSeq!==undefined && name==="macro_eval") {
        input.asOfStateSeq=Math.min(asOfStateSeq,Number(input.asOfStateSeq ?? asOfStateSeq));
        if (input.asOfTurnSeq!=null && Number(input.asOfTurnSeq)>h.cut.asOfTurnSeq) denied();
      }
      if (name==="macro_eval") input.branchId=shortId(b);
      if (!field) return await run(method,path,input);
      const value=input[field];
      if (typeof value!=="string" || !checkId(value)) invalid();
      delete input[field];
      return await run(method,path,(input.input ?? input) as Record<string,unknown>,{ [field]:value });
    }
    switch(name) {
      case "promise_file": {
        if (!live || live.closed || active?.committed) denied();
        const {title,summary,spec,...draft}=read(custom.promise_file,args);
        if (draft.realityId && draft.realityId!==h.cut.activeRealityId) invalid("File this promise in its active reality.");
        validatePromiseHorizon(draft);
        const publicTitle=draft.publicTitle ?? title ?? invalid("Give this promise a title.");
        return proposePromise(live,call.actorId,{...draft,publicTitle,
          spec:spec ? {...spec,...summary && {summary}} : {facts:{summary:summary ?? publicTitle}}},promisePole(h.cut.sovereigntyProfile));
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
      case "curate_activated_canon": {
        if (!live || live.closed || helper || role!=="Author") denied();
        return curateCompanyCanon(live,read(custom.curate_activated_canon,args));
      }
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
    projectSeats,
    async definitions({sessionId}) { return available(sessionId); },
    async invoke(call,ctx) {
      const output=await invoke(call,ctx.abortSignal ?? new AbortController().signal);
      const receipt=output && typeof output==="object" && "receiptId" in output && output.receiptId && "undo" in output ?
        JSON.parse(JSON.stringify(output)) : undefined;
      return {text:JSON.stringify(output),receipt};
    },
  };
}
