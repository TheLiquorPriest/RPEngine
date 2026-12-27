// CORE §§7.1–7.2,12 and API §§3–6,12.2,13.2. Build discovery and execution from the
// same grant. No user arguments select the branch, the principal or the recalling mind.
import { arr, bool, int, obj, oneOf, opt, str, union, type Schema } from "@earendil-works/pi-schema";
import { mcpResult, type McpActionRegistry, type McpDomainAction } from "rp-harness";
import { checkProtectedUnknowns, queryRelations } from "../../kernel/entities";
import { recallMemories, selfRow } from "../../minds/tiers";
import { lineage } from "../../minds/tiers/access";
import { inspectEpistemicDivergence } from "../../minds/membrane/read";
import { promiseSuccessor, visibleTurn } from "../../pipeline/phase-a/store";
import { SEAT_EPISTEMIC_MATRIX, assertSeatToolAllowed } from "../../pipeline/seats";
import { readChronicleWindow } from "../../pipeline/situations";
import { directory } from "../routes/collections";
import { isInspection } from "../server/blueprint";
import { ApiFault, branch, bytes, conflict, denied, head, id, invalid, label, empty,
  page, ref, seq, shortId, wire, type Context, type Route } from "../server/wire";
import { applyPlan, park, withWriteGrant } from "./approval";
import { checkPolicy, checked, EffortLocked, presentation, fields, schemaFor, usingRoute, type Args, type Scope, type Write } from "./actions";
import { stewardship } from "./stewardship";
import { artifacts, castWrites, content, guidanceLayer, layerFor, guidanceScope, guidanceWrites } from "./authoring";
import { atlasLayers, catalog, mountWrites, invokeAsk, invokeVerb, queryAsk, records, spatialWrites, type active, type verbs } from "./blueprints";
import { forensicAsk, forensics, liveAsk, liveTurn, turnWrites } from "./turns";
import { collections, wikiWrites } from "./wiki";

const recallSchema=obj({query:label,entityRefs:opt(arr(id)),limit:opt(int({minimum:1,maximum:8}))});
type Run<I>=(c:Context,input:I)=>Promise<unknown>;
function tool<I>(name:string,input:Schema<I>,c:Context,run:Run<I>,writing=false):McpDomainAction {
  return { name,inputSchema:input as {type:"object"},annotations:{readOnlyHint:!writing},
    async call(args,{signal}) {
      try {
        signal.throwIfAborted();
        const data=await run({...c,signal},args as I);
        const result=mcpResult(data && typeof data==="object" && !Array.isArray(data) ? {...data} : {items:data});
        if (Buffer.byteLength(JSON.stringify(result))>bytes) invalid("Choose a smaller page.");
        return result;
      } catch(e) {
        if (e instanceof ApiFault || e instanceof EffortLocked || e instanceof Error && "code" in e &&
          (e.code==="player_agency_violation" || e.code==="effort_locked" || e.code==="seat_forbidden" || e.code==="schema_invalid")) {
          const status=e instanceof EffortLocked || e.code==="effort_locked" || e.code==="seat_forbidden" || e.code==="player_agency_violation" ? 403 : undefined;
          return {...mcpResult({error:{code:e.code,message:e.message,status}}),isError:true};
        }
        throw e;
      }
    } };
}
export function recallAction(c:Context,role:NonNullable<Scope["role"]>) {
  return tool("recall",recallSchema,c,async(ctx,args)=>{
    const actorId=ctx.viewer.seatId ?? denied();
    const self=await selfRow(ctx.sql,{...ref(ctx),actorId});
    assertSeatToolAllowed(role,"recall",{actorId,who:actorId,member:self?.seatTier==="supporting" && !!self.ensembleGroupId,
      understudy:self?.understudyMode});
    return recallMemories(ctx.sql,{...args,...ref(ctx),actorId,callerSeatId:actorId,callerRole:role,
      callerPrincipal:{...ctx.viewer,worldId:ctx.w,branchId:ctx.b}});
  });
}

function access({role}: Scope) {
  const seat=role && SEAT_EPISTEMIC_MATRIX[role];
  if (role && !seat) denied();
  const has=(name:string)=>!seat || seat.tools.includes(name);
  const company=!role || ["Author","GM","Co-Writer","Assistant","Keeper","Stage Director"].includes(role);
  const story=!role || ["Author","GM","Assistant"].includes(role);
  const guidance=!role || role==="Assistant" || role==="Workshop Architect";
  return {seat,has,company,story,guidance};
}

// Rebuild from the current grant at approval, including the same seat ceilings.
export function writes(s:Scope,routes:Route[]):Write[] {
  const {has,seat,story,guidance}=access(s);
  const desk=!seat || seat.desk==="all_rw" || (seat.desk==="veil_open" && s.context.viewer.veilPolicy==="open");
  return [
    ...story ? stewardship(routes,desk) : [],
    ...wikiWrites(routes,has("wiki_edit"),has("lore_propose") || s.role==="GM"),
    ...guidance ? guidanceWrites(routes) : [],
    ...castWrites(routes,story,desk),
    ...has("bp_invoke") && s.context.viewer.veilPolicy==="open" ? mountWrites(routes) : [],
    ...story || has("pose_move") ? spatialWrites(routes,has("pose_move") || s.role==="Assistant") : [],
    ...story ? turnWrites(routes) : [],
  ];
}

async function mutation(s:Scope,action:Write,args:Args):Promise<Args> {
  const {context:c,writePolicy}=s;
  checkPolicy(s,args);
  if (writePolicy==="allow_writes" && !action.name.startsWith("turns.") && !("savepoint" in c.sql)) {
    const result=await withWriteGrant(s,context=>mutation({...s,context},action,args));
    if (!result.dryRun) {
      c.owner?.notifyBranch?.(c.b);
      if (action.name.startsWith("blueprints.")) c.owner?.mcp?.changed(c.b);
      if (result.guidanceRevision!=null) await c.owner?.providers.invalidateGuidance(String(result.guidanceRevision));
    }
    return result;
  }
  const h=await head(c,{realityId:args.realityId as string | undefined});
  if (args.expectedHeadSeq!=null && args.expectedHeadSeq!==h.n) conflict();
  const plan=await action.prepare(c,args,h);
  const preview={...presentation(plan),counts:plan.counts,collisionNotes:plan.collisionNotes};
  if (Buffer.byteLength(JSON.stringify(preview))>bytes/2-1024) invalid("Submit a smaller change.");
  if (writePolicy==="draft_only" || args.dryRun===true) return {dryRun:true,headSeq:h.n,realityId:h.r,...preview};
  c.signal.throwIfAborted();
  if (writePolicy==="confirm_writes") {
    const match={args,headSeq:h.n,realityId:h.r,...plan.binding && {binding:plan.binding}};
    const row=await park(s,action.name,match,preview);
    return {requestId:row.request_id,status:row.status,...preview,...row.result};
  }
  const result=writePolicy==="allow_writes" ? await applyPlan(c,action.name,plan,h) : await plan.apply();
  if (writePolicy==="allow_writes" && action.name.startsWith("turns.")) c.owner?.notifyBranch?.(c.b);
  return {...result,...preview};
}

export function registerDomains(registry:McpActionRegistry,s:Scope,routes:Route[],
  mounts:Awaited<ReturnType<typeof active>>,tools:ReturnType<typeof verbs>) {
  const {context:c,role}=s;
  const {seat,has,company,story,guidance}=access(s);
  function read(name:string,suffix:string,method="GET",param?:string,fallback?:Schema) {
    const schema=schemaFor(routes,branch+suffix,method,fallback);
    return tool(name,param ? fields(schema,{[param]:id}) : schema,c,async(ctx,input)=>{
      const q={...input as Args};
      const params=param ? {[param]:String(q[param])} : {};
      if (param) delete q[param];
      return usingRoute(routes,ctx,suffix,q,method,params);
    });
  }

  if (has("bp_invoke")) {
    registry.registerDomainActions("blueprints",[
      tool("list_catalog",empty,c,ctx=>catalog(ctx)),
      read("list_workspaces","/viewspecs/manifest"),
      read("read_pov_quick_dock","/pov/quick-dock","GET",undefined,empty),
      tool("query_records",queryAsk,c,(ctx,q)=>records(s,ctx,q)),
      tool("list_atlas_layers",directory,c,async(_,q)=>atlasLayers(s,mounts,q)),
      tool("invoke_verb",invokeAsk,c,(ctx,{blueprintId,verb,args,...cut})=>{
        const target=tools.find(t=>t.m.blueprintId===blueprintId && t.v.name===verb) ?? denied();
        return invokeVerb({...s,context:ctx},target,args,cut);
      },true),
    ]);
    registry.registerDomainActions("bp",tools.map(target=>{
      const {m,v,name}=target;
      return {...tool(name,v.inputSchema as Schema<Args>,c,
        (ctx,args)=>invokeVerb({...s,context:ctx},target,args),!isInspection(v)),
        title:v.title,description:v.description,
        _meta:{approvalPolicy:m.verbApprovalPolicies[v.name] ?? v.approvalPolicy,audience:v.audience,
          blueprintId:m.blueprintId,verbName:v.name,readOnly:isInspection(v)}};
    }));
  }
  if (role && seat?.knots==="own") {
    registry.registerDomainActions("cast_mind",[recallAction(c,role)]);
    return;
  }
  for (const action of writes(s,routes)) {
    const [domain,name]=action.name.split(".");
    registry.registerDomainActions(domain,[{...tool(name,action.schema,c,
      (ctx,input)=>mutation({...s,context:ctx},action,input as Args),true),description:action.description}]);
  }
  const search=schemaFor(routes,branch+"/search","POST");
  const concordance:McpDomainAction[]=[];
  if (has("chronicle_search")) concordance.push(tool("chronicle_search",search,c,async(ctx,q)=>{
    const args=q as Args;
    if (args.branchScope==="all") denied();
    const layers=seat?.layers;
    if (layers && Array.isArray(args.layers) && args.layers.some(layer=>!layers.includes(layer))) denied();
    return usingRoute(routes,ctx,"/search",{...args,branchScope:"current",layers:args.layers ?? layers ?? [1,2,3,4]},"POST");
  }));
  if (has("chronicle_span")) concordance.push(tool("chronicle_span",obj({fromTurnSeq:seq,toTurnSeq:seq,
    includeReceipts:opt(bool()),includeDiffs:opt(bool())}),c,async(ctx,q)=>{
    if (q.fromTurnSeq>q.toTurnSeq || q.toTurnSeq-q.fromTurnSeq>=100) invalid();
    const {sql}=ctx;
    const result=await readChronicleWindow(sql,{...ref(ctx),veilOpen:company,
      afterTurnSeq:q.fromTurnSeq-1,beforeTurnSeq:q.toTurnSeq+1,limit:100});
    if (!q.includeDiffs && !q.includeReceipts) return result;
    if (!company) denied();
    if (!result.items.length) return result;
    // Tool pages omit the flags as well as the muted prose. Resolve the
    // winning take first so an excluded child never exposes its parent.
    const cut={...ref(ctx),asOfStateSeq:result.headSeq};
    const perTurn=Math.ceil(200/result.items.length);
    const rows=await sql`WITH ${lineage(sql,cut)}, selected AS (
      SELECT DISTINCT ON (c.turn_seq) c.turn_seq,c.active_take_id,c.exclude_player_input,c.exclude_ai_reply
      FROM lineage l JOIN rpe_v5.rpe_chronicle_turn c ON ${visibleTurn(sql)}
      WHERE c.turn_seq=ANY(${result.items.map(item=>item.turnSeq)}::bigint[])
      ORDER BY c.turn_seq,l.hop DESC)
      SELECT t.turn_seq,t.active_take_id,part.receipts FROM selected t
      CROSS JOIN LATERAL (
        SELECT coalesce(jsonb_agg(p ORDER BY p.receipt_id DESC),'[]'::jsonb) AS receipts FROM (
          SELECT r.receipt_id,r.state_seq,r.literary_turn_seq,r.op_kind,r.actor_seat,r.blueprint_id,
            r.before_slice,r.after_slice,
            CASE WHEN r.op_kind='promise' THEN ${promiseSuccessor(sql,cut)}
              ELSE r.superseded_by_receipt_id END AS superseded_by_receipt_id
          FROM lineage l JOIN rpe_v5.rpe_kernel_receipt r ON r.world_id=l.wid AND r.branch_id=l.bid
          WHERE r.literary_turn_seq=t.turn_seq AND r.state_seq<=l.cap
          ORDER BY r.receipt_id DESC LIMIT ${perTurn}
        ) p
      ) part WHERE NOT t.exclude_player_input AND NOT t.exclude_ai_reply
      LIMIT ${result.items.length}`;
    const allowed=new Map(rows.map(r=>[Number(r.turn_seq),r]));
    const items=result.items.map(item=>{
      const row=allowed.get(item.turnSeq);
      if (!row || row.active_take_id!==item.activeTakeId) return item;
      const receipts:Args[]=row.receipts;
      return {...item,...q.includeReceipts && {receipts},...q.includeDiffs && {
        diffs:receipts.map(r=>({before:r.before_slice,after:r.after_slice}))}};
    });
    return {...result,items};
  }));
  registry.registerDomainActions("chronicle",concordance);
  const graph:McpDomainAction[]=[];
  if (has("world_graph_query")) graph.push(tool("world_graph_query",obj({...page,rootEntityIds:opt(arr(id)),
    types:opt(arr(id)),hops:opt(int({minimum:1}))}),c,async(ctx,q)=>queryRelations(ctx.sql,{...q,...ref(ctx)})));
  if (has("canon_check")) graph.push(tool("canon_check",obj({proposedName:opt(label),kind:opt(id),claimSummary:label,
    scopeTags:opt(arr(id)),placeId:opt(id),realityId:opt(id)}),c,async(ctx,q)=>checkProtectedUnknowns(ctx.sql,{
      ...ref(ctx),...q,scopeTags:[...q.scopeTags ?? [],q.kind,q.placeId,q.realityId].filter((v):v is string=>!!v)})));
  registry.registerDomainActions("world_graph",graph);
  if (company && has("epistemic_query")) registry.registerDomainActions("cast_mind",[
    tool("epistemic_query",obj({factOrReceiptId:id,mode:opt(oneOf(["who_knows","earshot_of","witness_divergence","rumor_path"]))}),
      c,async(ctx,q)=>{
        const result=await inspectEpistemicDivergence(ctx.sql,{...ref(ctx),receiptId:q.factOrReceiptId,
          callerPrincipal:{...ctx.viewer,worldId:ctx.w,branchId:ctx.b},veilState:ctx.viewer.veilPolicy});
        if (q.mode==="who_knows") return {actors:result.witnesses.filter(w=>w.memories.length).map(w=>w.actorId)};
        if (q.mode==="earshot_of") return {witnesses:result.witnesses.map(({actorId,clarity})=>({actorId,clarity})),
          outOfEarshotActorIds:result.outOfEarshotActorIds};
        if (q.mode==="rumor_path") return {sources:result.witnesses.flatMap(w=>w.memories.map(m=>({actorId:w.actorId,provenance:m.provenance})))};
        return result;
      }),
  ]);
  if (story || role==="Keeper") registry.registerDomainActions("cast_mind",[
    read("list_cast_roster","/cast"),
    read("read_mind_dossier","/cast/:actorId/mind-dossier","GET","actorId",obj({...page,peek:opt(oneOf(["true","false"]))})),
    read("read_waking_context_preview","/cast/:actorId/waking-context-preview","GET","actorId",obj(page)),
    read("who_knows","/epistemics/who-knows","POST",undefined,
      obj({receiptId:opt(id),artifactId:opt(id),wikiSlug:opt(id),claimId:opt(id)})),
  ]);
  if (company || has("wiki_edit")) registry.registerDomainActions("wiki",[
    tool("list_collections",schemaFor(routes,branch+"/wiki/collections"),c,(ctx,q)=>collections(routes,ctx,q as Args)),
    read("preview_bind_wizard","/wiki/bind-wizard/preview","POST"),
    read("list_articles","/wiki/articles"),
    read("read_article","/wiki/articles/:slug","GET","slug"),
    read("simulate_activation","/wiki/simulate-activation","POST"),
  ]);
  if (guidance) {
    const scoped=(path:string)=>fields(schemaFor(routes,path),{},["worldId","branchId","layer","full"]);
    registry.registerDomainActions("guidance",[
      tool("list_overrides",obj({cursor:page.cursor,limit:page.limit,asOfStateSeq:page.asOfStateSeq,
        asOfTurnSeq:page.asOfTurnSeq,layer:opt(guidanceLayer),q:opt(str())}),c,(ctx,{layer,...q})=>
        checked(routes,ctx,artifacts,{...q,...guidanceScope(ctx),layer:layerFor(layer)})()),
      tool("read_effective_guidance",scoped(content),c,(ctx,q)=>
        checked(routes,ctx,content,{...q as Args,...guidanceScope(ctx)})()),
      tool("list_quarantined",obj({limit:page.limit,cursor:page.cursor,q:opt(label),
        includeContent:opt(union([bool(),oneOf(["true","false"])]))}),c,(ctx,{includeContent,...q})=>
        usingRoute(routes,ctx,"/guidance/quarantine",{...q,...includeContent!=null && {includeContent:String(includeContent)}})),
      read("list_workflows","/guidance/workflows"),
    ]);
  }
  if (company) {
    registry.registerDomainActions("chronicle",[read("read_window","/chronicle")]);
    registry.registerDomainActions("turns",[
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
}
