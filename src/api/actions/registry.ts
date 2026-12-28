// CORE §16.3, API §14.1. Build discovery and execution from the
// same grant. No user arguments select the branch, the principal or the recalling mind.
import { arr, bool, compile, int, obj, oneOf, opt, str, union, type Schema } from "@earendil-works/pi-schema";
import { lockBranch } from "../../kernel/cow/write";
import { worldWrites } from "./writes";
import { characterView, characterWords, asCharacter, castInline, castSchema, checkCharacterInput, isCast, verbSchema } from "./projection";
import { checkProtectedUnknowns, queryRelations } from "../../kernel/entities";
import { recallMemories, selfRow } from "../../minds/tiers";
import { companyPreviewRoles, companyPreviewSlug } from "../routes/v54-largo-previews";
import { roles } from "../../pipeline/phase-a/standing";
import { namesOf } from "../routes/world-cast-wiki";
import { scope } from "../server/template";
import { checkRetconFence } from "../../wiki/compiler";
import { memories, memoryColumns, livedMemory } from "../../minds/tiers";
import { canInspect, lineage } from "../../minds/tiers/access";
import { inspectEpistemicDivergence } from "../../minds/membrane/read";
import { promiseSuccessor, storedBeats, visibleTurn } from "../../pipeline/phase-a/store";
import { SEAT_EPISTEMIC_MATRIX, assertSeatToolAllowed } from "../../pipeline/seats";
import { readChronicleWindow } from "../../pipeline/situations";
import { directory } from "../routes/collections";
import { isInspection } from "../server/blueprint";
import { branch, bytes, conflict, denied, head, id, invalid, label, empty,
  page, ref, seq, shortId, wire, type Context, type Route } from "../server/wire";
import { applyPlan, park, transaction, withWriteGrant } from "../mcp/approval";
import { checkPolicy, checked, protectActionEffort, presentation, rolledBack, trialSeat, writeSchema, fields, schemaFor, usingRoute, type Args, type Scope, type Write } from "./actions";
import { authorizeTrial, stewardship } from "./stewardship";
import { artifacts, castWrites, readGuidance, readGuidanceSchema, guidanceLayer, layerFor, guidanceScope, guidanceWrites, quarantined } from "./authoring";
import { atlasLayers, catalog, describeAsk, describePack, mountWrites, invokeAsk, invokeVerb, queryAsk, records, spatialWrites, type active, verbs } from "./blueprints";
import { forensicAsk, forensics, liveAsk, liveTurn, turnWrites } from "./turns";
import { authorizeWikiTrial, collections, wikiWrites } from "./wiki";

export const graphQuery=obj({...page,rootEntityIds:opt(arr(id)),types:opt(arr(id)),hops:opt(int({minimum:1}))});
export type Action={
  name:string;title:string;description:string;inputSchema:Schema;readOnly:boolean;deferred:boolean;
  metadata?:Args;
  run(args:Args, signal:AbortSignal):Promise<unknown>;
};
export const previewGroup="Simulation & Readiness Previews";
export const previews=new Set(["turns.preview_time_skip","cast_mind.read_waking_context_preview",
  "company.preview_seat_context","world_graph.preview_sensory_reach","artifacts.preview_delivery",
  "cast_mind.preview_episode_strike","turns.preflight_turn"]);
const descriptions:Record<string,string>={
  preview_time_skip:"See which events would occur and when time would stop.",
  preview_episode_strike:"Check which beliefs and memories would be affected by removing an episode.",
  preview_seat_context:"See which guidance, history and World Book entries a company member would receive.",
  preview_sensory_reach:"Check who could hear or see a proposed action.",
  preview_delivery:"See who would receive or notice a message or exhibit.",
  preflight_turn:"Check the scene, cast, connections and open promises before starting a turn.",
  recall:"Recall personal memories of a person, place, object or event.",
  list_entities:"Find people, places, groups and objects by name, location or container.",
  list_artifacts:"Find messages, documents and other objects you can examine.",
  list_realities:"Compare parallel worlds and their clocks.",
  list_promises:"Find outstanding or resolved promises by kind, horizon and reality.",
  read_settings:"Read the World Book token budget, scan depth and recursion settings.",
  describe_pack:"Inspect a mounted Blueprint’s tables, actions, permissions and schemas.",
  list_catalog:"Compare installed and available Blueprint versions.",
  list_workspaces:"Find workspaces provided by the mounted Blueprints.",
  read_pov_quick_dock:"Check the current viewpoint, story date and immediate pressures.",
  query_records:"Search a mounted table using the selected point of view.",
  list_atlas_layers:"Find map overlays for the current world.",
  invoke_verb:"Run or preview an action from a mounted Blueprint.",
  chronicle_search:"Search the visible story and its sources in the current branch.",
  chronicle_span:"Read up to 100 consecutive turns with their available records.",
  world_graph_query:"Follow relationships from a person, place or object.",
  canon_check:"Check a proposed name or claim against established facts and protected unknowns.",
  epistemic_query:"Trace what each witness perceived and how the account spread.",
  list_cast_roster:"Find characters and check their roles and current locations.",
  read_mind_dossier:"Read a character’s identity, relationships, beliefs and memories.",
  read_waking_context_preview:"Review what a character will know when they wake.",
  who_knows:"Find the witnesses to an event or the holders of a belief.",
  list_collections:"Browse World Books and their activation settings.",
  preview_bind_wizard:"Check which people or places an article could describe.",
  list_articles:"Find articles in the world’s reference books.",
  read_article:"Read an article and inspect its sources.",
  simulate_activation:"Preview the articles a scene would bring to mind.",
  list_overrides:"Find guidance that has been customized.",
  read_effective_guidance:"Read guidance at one layer or compare the layers that form it.",
  list_quarantined:"Review archived guidance that needs attention.",
  list_workflows:"Find the workflows available to the company.",
  read_window:"Read a page of the story around a selected turn.",
  read_live_turn:"See who is active and what has changed in the current turn.",
  read_turn_forensics:"Review the timing, usage and difficulties of a completed turn.",
  list_rehearsals:"Find rehearsals that branch from the current story.",
};
function tool<I>(name:string,inputSchema:Schema<I>,c:Context,run:(c:Context,input:I)=>Promise<unknown>,writing=false):Action {
  const title=name.replace(/^upsert_/,"create_or_edit_").replaceAll("_"," ").replace(/^./,ch=>ch.toUpperCase())
    .replace(/\bPov\b/i,"point of view").replace("Triage books","Review World Books")
    .replace("World graph query","Explore relationships").replace("Epistemic query","Trace witnesses")
    .replace("Invoke verb","Run a Blueprint action").replace("Canon check","Check continuity");
  return {name,title,description:descriptions[name] ?? title+".",inputSchema,readOnly:!writing,deferred:true,
    async run(args,signal) {
      signal.throwIfAborted();
      return run({...c,signal},args as I);
    }};
}
function recallAction(c:Context,asOfStateSeq:number|undefined,role:NonNullable<Scope["role"]>) {
  return tool("recall",castInline.recall,c,async(ctx,args)=>{
    const actorId=ctx.viewer.seatId ?? denied();
    const self=await selfRow(ctx.sql,{...ref(ctx),actorId,asOfStateSeq});
    assertSeatToolAllowed(role,"recall",{actorId,who:actorId,member:self?.seatTier==="supporting" && !!self.ensembleGroupId,
      understudy:self?.understudyMode});
    return recallMemories(ctx.sql,{...args,...ref(ctx),actorId,asOfStateSeq,callerSeatId:actorId,callerRole:role,
      callerPrincipal:{...ctx.viewer,worldId:ctx.w,branchId:ctx.b}});
  });
}

function access({role}: Scope) {
  const seat=role && SEAT_EPISTEMIC_MATRIX[role];
  if (role && !seat) denied();
  const has=(name:string)=>!seat || seat.tools.includes(name);
  const steward=!role || ["Author","GM","Co-GM","Clerk","Assistant","Keeper","Stage Director","Workshop Architect"].includes(role);
  const company=!role || ["Author","GM","Co-Writer","Assistant","Keeper","Stage Director"].includes(role);
  const story=!role || ["Author","GM","Assistant"].includes(role);
  const guidance=!role || role==="Assistant" || role==="Workshop Architect";
  return {seat,has,steward,company,story,guidance};
}

// Rebuild from the current grant at approval, including the same seat ceilings.
export function writes(s:Scope,routes:Route[]):Write[] {
  const {has,seat,story,guidance}=access(s);
  const trial=!!trialSeat(s);
  const minds=(!seat || seat.layers.includes(3)) && (s.parents ?? []).every(r=>SEAT_EPISTEMIC_MATRIX[r].layers.includes(3));
  const expand=trial && (s.role==="Author" || s.role==="Co-GM");
  const manage=expand || s.role==="Workshop Architect" || s.role==="Assistant" ||
    !s.internal && has("bp_invoke") && !isCast(s) && s.context.viewer.veilPolicy==="open";
  const desk=!seat || seat.desk==="all_rw" || (seat.desk==="veil_open" && s.context.viewer.veilPolicy==="open");
  const editorial=story || manage ? stewardship(routes,desk).filter(({name})=>{
    if (["cast_mind.merge_duplicate_actor","cast_mind.configure_seat","cast_mind.upsert_persona"].includes(name)) return manage;
    return story || expand;
  }) : [];
  const actions=[
    ...worldWrites(routes,k=>expand || !s.role || s.role==="Assistant" || (k==="graph" ?
      ["GM","Co-GM","Clerk","Workshop Architect"].includes(s.role) : has(k))),
    ...editorial,
    ...wikiWrites(routes,expand || has("wiki_edit"),expand || has("lore_propose") || s.role==="GM"),
    ...guidance || expand ? guidanceWrites(routes) : [],
    ...castWrites(routes,story,desk),
    ...manage && has("bp_invoke") && (trial || s.role!=="Author") && s.context.viewer.veilPolicy==="open" ? mountWrites(routes) : [],
    ...story || expand || has("pose_move") ? spatialWrites(routes,expand || has("pose_move") || s.role==="Assistant") : [],
    ...story && !trial && (!s.internal || s.role==="Assistant") ? turnWrites(routes) : [],
  ];
  return actions.filter(a=>minds || !a.name.startsWith("cast_mind.")).map(a=>
    a.name.startsWith("turns.") ? a : {...a,schema:writeSchema(a.schema,trial)});
}

function previewOf(plan:Awaited<ReturnType<Write["prepare"]>>) {
  const preview={...presentation(plan),...plan.counts!=null && {counts:plan.counts},
    ...plan.collisionNotes?.length && {collisionNotes:plan.collisionNotes}};
  if (Buffer.byteLength(JSON.stringify(preview))>bytes/2-1024) invalid("Submit a smaller change.");
  return preview;
}

async function trialMutation(s:Scope,action:Write,args:Args,realityId?:string) {
  const c=s.context;
  const observed=await head(c,{realityId});
  if (args.expectedHeadSeq!=null && args.expectedHeadSeq!==observed.n ||
      s.asOfStateSeq!=null && s.asOfStateSeq!==observed.n) conflict();
  if (action.name==="guidance.restore_quarantined") await quarantined(c,String(args.artifactId),false);
  await authorizeTrial(c,observed,action.name,args);
  if (action.name.startsWith("wiki.") && [s.role,...s.parents ?? []].some(r=>r && !SEAT_EPISTEMIC_MATRIX[r].layers.includes(3)))
    await authorizeWikiTrial(c,observed,args);
  return rolledBack(c,async ctx=>{
    const h=await head(ctx,{realityId});
    if (h.n!==observed.n || h.r!==observed.r) conflict();
    const plan=await action.prepare(ctx,args,h);
    const preview=previewOf(plan);
    // Include receipt composition and constraints in the trial as on a direct write.
    const result=await applyPlan(ctx,action.name,plan,h);
    const sql=ctx.sql;
    const hooks=await sql`select entry->>'blueprintId' as "blueprintId",entry->>'hookOrVerb' as "hookOrVerb",
        entry#>>'{envelope,wordedSummary}' as summary
      from rpe_v5.rpe_kernel_receipt r cross join lateral
        jsonb_array_elements(r.after_slice->'blueprintCalls') with ordinality calls(entry,ordinal)
      where r.world_id=${ctx.w} and r.branch_id=${ctx.b} and r.state_seq>${h.n} and r.state_seq<=${result.headSeq}
      order by r.state_seq,r.beat_index,r.receipt_id,ordinal limit 201`;
    if (hooks.length>200) invalid("Choose a shorter span to inspect the resulting changes.");
    const appliedSummary=result.wordedSummary;
    return {dryRun:true,wouldSucceed:true,headSeq:h.n,realityId:h.r,...preview,
      ...appliedSummary && {appliedSummary},...hooks.length && {hookEffects:hooks}};
  });
}

async function mutation(s:Scope,action:Write,args:Args):Promise<Args> {
  const {context:c,writePolicy}=s;
  checkPolicy(s,args,action.name);
  const source=action.name==="realities.create_reality" ? undefined : args.realityId ?? args.fromRealityId;
  const {dryRun,...clean}=args;
  if (!action.name.startsWith("turns.") && (dryRun===true || writePolicy==="draft_only"))
    return trialMutation(s,action,clean,source as string|undefined);
  args=clean;
  const immediate=!writePolicy || writePolicy==="allow_writes";
  if (immediate && !action.name.startsWith("turns.") && !("savepoint" in c.sql)) {
    const commit=(context:Context)=>mutation({...s,context},action,args);
    const result=writePolicy==="allow_writes" ? await withWriteGrant(s,commit) : await c.sql.begin(async tx=>{
      await lockBranch(tx,ref(c));
      return commit(transaction(c,tx));
    });
    if (!result.dryRun) {
      c.owner?.notifyBranch?.(c.b);
      if (action.name.startsWith("blueprints.")) c.owner?.mcp?.changed(c.b);
      if (result.guidanceRevision!=null) await c.owner?.providers.invalidateGuidance(String(result.guidanceRevision));
    }
    return result;
  }
  const h=await head(c,{realityId:source as string|undefined});
  if (args.expectedHeadSeq!=null && args.expectedHeadSeq!==h.n) conflict();
  const plan=await action.prepare(c,args,h);
  const preview=previewOf(plan);
  c.signal.throwIfAborted();
  if (writePolicy==="confirm_writes") {
    const match={args,headSeq:h.n,realityId:h.r,...plan.binding && {binding:plan.binding}};
    const row=await park(s,action.name,match,preview);
    return {requestId:row.request_id,status:row.status,...preview,...row.result};
  }
  const result=immediate ? await applyPlan(c,action.name,plan,h) : await plan.apply();
  if (writePolicy==="allow_writes" && action.name.startsWith("turns.")) c.owner?.notifyBranch?.(c.b);
  return {...result,...preview};
}

export function projectActionsForSeat(s:Scope,routes:Route[],mounts:Awaited<ReturnType<typeof active>>) {
  const {context:c,role}=s,tools=verbs(s,mounts);
  const {seat,has,company,story,guidance,steward}=access(s);
  const actions=new Map<string,Action>(),cast=!!isCast(s);
  function add(domain:string,entries:Action[]) {
    for (const action of entries) {
      const name=domain+"."+action.name;
      if (actions.has(name)) throw new Error("Duplicate action "+name);
      const inputSchema=cast && domain!=="bp" ? castSchema(action.inputSchema) : action.inputSchema;
      const properties=(action.inputSchema as {properties?:Args}).properties;
      const title=cast ? characterWords(action.title,action.name) : action.title;
      const description=cast ? characterWords(action.description,title) : action.description;
      actions.set(name,{...action,name,inputSchema,title,description,async run(args,signal){
        if (!action.readOnly) protectActionEffort(name,args);
        if (cast) checkCharacterInput(args,!s.internal && domain==="bp" && !action.readOnly);
        if (!compile(inputSchema).check(args)) invalid();
        if (s.asOfStateSeq!==undefined && action.readOnly && domain!=="bp" && properties?.asOfStateSeq) {
          const turn=args.asOfTurnSeq==null ? undefined : await head(c,{asOfTurnSeq:Number(args.asOfTurnSeq)});
          if (turn && turn.at>s.asOfStateSeq) denied();
          args={...args,asOfStateSeq:Math.min(Number(args.asOfStateSeq ?? turn?.at ?? s.asOfStateSeq),s.asOfStateSeq)};
        }
        const result=await action.run(args,signal);
        if (cast && !s.internal && domain==="bp" && args.dryRun===true && !action.readOnly) {
          const {wordedPreview,actorDiff}=result as Args;
          return {dryRun:true,wouldSucceed:true,wordedPreview,actorDiff};
        }
        return cast ? characterView(result) : result;
      }});
    }
  }
  const ceilings=[...role ? [role] : [],...s.parents ?? []];
  const allowedTargets=companyPreviewRoles.filter(name=>{
    const target=roles[companyPreviewSlug(name)];
    return ceilings.every(r=>SEAT_EPISTEMIC_MATRIX[target].layers.every(layer=>SEAT_EPISTEMIC_MATRIX[r].layers.includes(layer)));
  });
  function read(name:string,suffix:string,method="GET",param?:string,fallback?:Schema) {
    const schema=schemaFor(routes,branch+suffix,method,fallback);
    return tool(name,param ? fields(schema,{[param]:param==="seatRole" ? oneOf(allowedTargets) : id}) : schema,c,async(ctx,input)=>{
      const q={...input as Args};
      const params=param ? {[param]:String(q[param])} : {};
      if (param==="seatRole" && !allowedTargets.some(name=>name===params.seatRole)) denied();
      if (param) delete q[param];
      return usingRoute(routes,ctx,suffix,q,method,params);
    });
  }

  if (has("bp_invoke")) {
    if (!cast) add("blueprints",[
      tool("describe_pack",describeAsk,c,describePack),
      tool("list_catalog",empty,c,ctx=>catalog(ctx)),
      read("list_workspaces","/viewspecs/manifest"),
      read("read_pov_quick_dock","/pov/quick-dock","GET",undefined,empty),
      tool("query_records",queryAsk,c,(ctx,q)=>records(s,ctx,q)),
      tool("list_atlas_layers",directory,c,async(_,q)=>atlasLayers(s,mounts,q)),
      tool("invoke_verb",invokeAsk(s),c,(ctx,{blueprintId,verb,args,...cut})=>{
        const target=tools.find(t=>t.m.blueprintId===blueprintId && t.v.name===verb) ?? denied();
        return invokeVerb({...s,context:ctx},target,args,{...cut,dryRun:cut.dryRun===true});
      },true),
    ]);
    add("bp",tools.map(target=>{
      const {m,v,name}=target;
      return {...tool(name,verbSchema(s,target),c,async(ctx,input)=>{
        const {asActorId,actingCharacterId,actingAsOfficeId,expectedHeadSeq,realityId,dryRun,...args}=input;
        const scope=await asCharacter({...s,context:ctx},actingCharacterId as string|undefined);
        return invokeVerb(scope,target,args,{asActorId,actingAsOfficeId,expectedHeadSeq,realityId,dryRun} as Parameters<typeof invokeVerb>[3]);
      },!isInspection(v)),title:v.title,description:v.description,...!cast && {
        metadata:{approvalPolicy:m.verbApprovalPolicies[v.name] ?? v.approvalPolicy,audience:v.audience,
          blueprintId:m.blueprintId,verbName:v.name,readOnly:isInspection(v)}}};
    }));
  }
  if (role && seat?.knots==="own") {
    add("cast_mind",[recallAction(c,s.asOfStateSeq,role)]);
    add("world_graph",[read("list_entities","/entities")]);
    add("artifacts",[read("list_artifacts","/artifacts")]);
    return actions;
  }
  if (steward) {
    add("world_graph",[read("list_entities","/entities")]);
    add("artifacts",[read("list_artifacts","/artifacts")]);
    add("promises",[read("list_promises","/promises")]);
    add("realities",[read("list_realities","/realities")]);
    add("wiki",[read("read_settings","/wiki/settings")]);
  }
  for (const action of writes(s,routes)) {
    const [domain,name]=action.name.split(".");
    add(domain,[{...tool(name,action.schema,c,
      (ctx,input)=>mutation({...s,context:ctx},action,input as Args),true),description:action.description}]);
  }
  const {asOfStateSeq}=s,veiled=c.viewer.veilPolicy!=="open";
  const search=schemaFor(routes,branch+"/search","POST");
  const concordance:Action[]=[];
  if (has("chronicle_search")) concordance.push(tool("chronicle_search",search,c,async(ctx,q)=>{
    const args=q as Args;
    if (args.branchScope==="all") denied();
    const layers=veiled ? [2,3] : seat?.layers.filter(n=>ceilings.every(r=>SEAT_EPISTEMIC_MATRIX[r].layers.includes(n)));
    if (layers && Array.isArray(args.layers) && args.layers.some(layer=>!layers.includes(layer))) denied();
    return usingRoute(routes,ctx,"/search",{...args,branchScope:"current",layers:args.layers ?? layers ?? [1,2,3,4]},"POST");
  }));
  if (has("chronicle_span")) concordance.push(tool("chronicle_span",obj({fromTurnSeq:seq,toTurnSeq:seq,
    includeReceipts:opt(bool()),includeDiffs:opt(bool())}),c,async(c,q)=>{
    const h=await head(c,{asOfStateSeq}),w=c.w;
    if (q.fromTurnSeq>q.toTurnSeq || q.toTurnSeq-q.fromTurnSeq>=100) invalid();
    const evidence=!!(q.includeDiffs || q.includeReceipts);
    if (evidence && (veiled || ceilings.some(seat=>!["Author","Co-Writer","Assistant"].includes(seat)))) denied();
    const ask={...ref(c),veilOpen:!veiled,viewerSeatId:veiled?c.viewer.seatId:undefined,asOfStateSeq,
      beforeTurnSeq:Math.min(q.toTurnSeq,h.cut.asOfTurnSeq)+1,afterTurnSeq:q.fromTurnSeq-1,limit:100};
    const data=await readChronicleWindow(c.sql,ask);
    if (!data.items.length) return data;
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
          ORDER BY receipt_id DESC LIMIT ${Math.ceil(200/data.items.length)}) page)` : sql`NULL`} AS receipts
      FROM selected t LIMIT ${data.items.length}`;
    const cuts=new Map(rows.map(r=>[Number(r.turn_seq),r]));
    const items=data.items.flatMap(item=>{
      const cut=cuts.get(item.turnSeq);
      if (!cut || cut.active_take_id!==item.activeTakeId) return [];
      const beats=item.beats.filter(b=>cut.allowed.includes(b.beatIndex));
      if (!beats.length && (cut.hide_input || cut.hide_reply)) return [];
      return [{...item,beats,rulingAnswer:cut.hide_reply?null:item.rulingAnswer,...q.includeReceipts && {receipts:cut.receipts ?? []},
        ...q.includeDiffs && {diffs:(cut.receipts ?? []).map((r:Args)=>({before:r.before_slice,after:r.after_slice}))}}];
    });
    return {...data,items};
  }));
  add("chronicle",concordance);
  const graph:Action[]=[];
  if (has("world_graph_query")) graph.push(tool("world_graph_query",graphQuery,c,async(c,q)=>{
    const h=await head(c,{asOfStateSeq});
    if (asOfStateSeq!==undefined && q.asOfTurnSeq!=null && q.asOfTurnSeq>h.cut.asOfTurnSeq) denied();
    if (!veiled) return queryRelations(c.sql,{...ref(c),...q});
    // Use the World inspector's visibility projection at the requested cut.
    // A hidden intermediary must not enable a walk into another neighborhood.
    if (q.hops && q.hops!==1) denied();
    const at=await head(c,q);
    const edges=await queryRelations(c.sql,{...ref(c),...q,realityId:at.r,asOfStateSeq:at.at,publicOnly:true});
    const names=await namesOf(c,at,edges.flatMap(e=>[e.fromEntityId,e.toEntityId]));
    return edges.flatMap(({type,fromEntityId,toEntityId})=>names.has(fromEntityId) && names.has(toEntityId)
      ? [{type,fromEntityId,toEntityId}] : []);
  }));
  if (has("canon_check")) graph.push(tool("canon_check",obj({proposedName:opt(label),kind:opt(id),claimSummary:label,
    scopeTags:opt(arr(id)),placeId:opt(id),realityId:opt(id)}),c,async(c,q)=>{
    const h=await head(c,{asOfStateSeq,realityId:q.realityId});
    const fence=await checkRetconFence(c.sql,scope(c,h,role),{claimSummary:q.claimSummary,proposedName:q.proposedName,asOfStateSeq:h.at});
    if (fence.verdict==="retcon_fenced") return fence;
    return await checkProtectedUnknowns(c.sql,{ ...ref(c),...q,asOfStateSeq:h.at,scopeTags:[...q.scopeTags ?? [],q.kind,q.placeId,q.realityId].filter((v):v is string=>!!v) });
  }));
  add("world_graph",graph);
  const minds=ceilings.every(r=>SEAT_EPISTEMIC_MATRIX[r].layers.includes(3));
  if ((minds || role==="Co-GM" && ceilings.every(r=>r==="Co-GM" || SEAT_EPISTEMIC_MATRIX[r].layers.includes(3))) && has("epistemic_query")) add("cast_mind",[
    tool("epistemic_query",obj({factOrReceiptId:id,mode:opt(oneOf(["who_knows","earshot_of","witness_divergence","rumor_path"]))}),
      c,async(c,{factOrReceiptId:key,mode})=>{
    const h=await head(c,{asOfStateSeq});
    const viewer={callerPrincipal:{...c.viewer,worldId:c.w,branchId:c.b},veilState:c.viewer.veilPolicy};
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
      }),
  ]);
  if (steward && !veiled && !cast) {
    add("turns",[read("preview_time_skip","/turns/skip-preview","POST"),read("preflight_turn","/turns/preflight","POST")]);
    if (allowedTargets.length) add("company",[read("preview_seat_context","/company/:seatRole/context-preview","POST","seatRole")]);
    add("world_graph",[read("preview_sensory_reach","/places/:placeId/sensory-preview","POST","placeId")]);
    add("artifacts",[read("preview_delivery","/artifacts/preview-delivery","POST")]);
    if (minds) {
      const strike="/cast/:actorId/episodes/:episodeId/strike-preview";
      add("cast_mind",[read("read_waking_context_preview","/cast/:actorId/waking-context-preview","POST","actorId"),
        tool("preview_episode_strike",fields(schemaFor(routes,branch+strike,"POST"),{actorId:id,episodeId:id}),c,
          (ctx,input)=>{
            const {actorId,episodeId,...q}=input as Args;
            return usingRoute(routes,ctx,strike,q,"POST",{actorId:String(actorId),episodeId:String(episodeId)});
          })]);
    }
  }
  if (minds && (story || role==="Keeper")) add("cast_mind",[
    read("list_cast_roster","/cast"),
    read("read_mind_dossier","/cast/:actorId/mind-dossier","GET","actorId",obj({...page,peek:opt(oneOf(["true","false"]))})),
    read("who_knows","/epistemics/who-knows","POST",undefined,
      obj({receiptId:opt(id),artifactId:opt(id),wikiSlug:opt(id),claimId:opt(id)})),
  ]);
  if (company || has("wiki_edit")) add("wiki",[
    tool("list_collections",schemaFor(routes,branch+"/wiki/collections"),c,(ctx,q)=>collections(routes,ctx,q as Args)),
    read("preview_bind_wizard","/wiki/bind-wizard/preview","POST"),
    read("list_articles","/wiki/articles"),
    read("read_article","/wiki/articles/:slug","GET","slug"),
    read("simulate_activation","/wiki/simulate-activation","POST"),
  ]);
  if (guidance) {
    add("guidance",[
      tool("list_overrides",obj({cursor:page.cursor,limit:page.limit,asOfStateSeq:page.asOfStateSeq,
        asOfTurnSeq:page.asOfTurnSeq,layer:opt(guidanceLayer),path:opt(label),q:opt(str())}),c,(ctx,{layer,...q})=>
        checked(routes,ctx,artifacts,{...q,...guidanceScope(ctx),layer:layerFor(layer)})()),
      tool("read_effective_guidance",readGuidanceSchema,c,readGuidance),
      tool("list_quarantined",obj({limit:page.limit,cursor:page.cursor,q:opt(label),
        includeContent:opt(union([bool(),oneOf(["true","false"])]))}),c,(ctx,{includeContent,...q})=>
        usingRoute(routes,ctx,"/guidance/quarantine",{...q,...includeContent!=null && {includeContent:String(includeContent)}})),
      read("list_workflows","/guidance/workflows"),
    ]);
  }
  if (company) {
    add("chronicle",[read("read_window","/chronicle")]);
    add("turns",[
      tool("read_live_turn",liveAsk,c,(ctx,q)=>liveTurn(routes,ctx,q)),
      tool("read_turn_forensics",forensicAsk,c,forensics),
      tool("list_rehearsals",obj({limit:page.limit,cursor:page.cursor}),c,async(ctx,q)=>{
        const limit=q.limit ?? 50;
        const rows=await ctx.sql`select branch_id,label,fork_turn_seq,head_seq from rpe_v5.rpe_branch
          where world_id=${ctx.w} and parent_branch_id=${ctx.b} and disposition='rehearsal'
          and branch_id>${q.cursor ? ctx.w+":"+q.cursor : ""} order by branch_id limit ${limit+1}`;
        return {items:rows.slice(0,limit).map(wire),nextCursor:rows.length>limit ? shortId(rows[limit-1].branch_id) : null};
      })]);
  }
  return actions;
}
