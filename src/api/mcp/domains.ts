// CORE §§7.1–7.2,12 and API §§3–6,12.2. Build discovery and execution from the
// same grant. No user arguments select the branch, the principal or the recalling mind.
import { arr, bool, int, obj, oneOf, opt, type Schema, type Static } from "@earendil-works/pi-schema";
import { mcpResult, type McpActionRegistry, type McpDomainAction } from "rp-harness";
import { checkProtectedUnknowns, queryRelations } from "../../kernel/entities";
import type { Database } from "../../kernel/cow/read";
import { lockBranch } from "../../kernel/cow/write";
import { recallMemories, selfRow } from "../../minds/tiers";
import { lineage } from "../../minds/tiers/access";
import { inspectEpistemicDivergence } from "../../minds/membrane/read";
import { visibleTurn } from "../../pipeline/phase-a/store";
import { SEAT_EPISTEMIC_MATRIX, assertSeatToolAllowed } from "../../pipeline/seats";
import { readChronicleWindow, readTurnForensics } from "../../pipeline/situations";
import { createCanonProposal } from "../../wiki/proposals";
import { authorizeRequest } from "../auth";
import { library } from "../routes/library";
import { history } from "../server/history";
import { scope as wikiScope } from "../server/template";
import { ApiFault, branch, bytes, conflict, denied, head, id, invalid, label, missing, one,
  page, ref, seq, shortId, wire, type Context } from "../server/wire";
import { park, type Scope } from "./approval";

const recallSchema=obj({query:label,entityRefs:opt(arr(id)),limit:opt(int({minimum:1,maximum:8}))});
const propose=obj({slug:opt(id),entityId:opt(id),expectedCanonRev:seq});
const routes=[...library,...history];
const shared=(suffix:string,method="GET")=>routes.find(r=>r.method===method && r.path===branch+suffix) ?? missing();
const send=shared("/turns/send","POST");
const articles=shared("/wiki/articles");
const article=shared("/wiki/articles/:slug");
const search=shared("/search","POST");
const simulate=shared("/wiki/simulate-activation","POST");
const readWindow=shared("/chronicle");
type Args=Record<string,unknown>;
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
        if (e instanceof ApiFault) return {...mcpResult({error:{code:e.code,message:e.message}}),isError:true};
        throw e;
      }
    } };
}
function usingRoute(c:Context,r:typeof article,args:Args) {
  authorizeRequest(c.viewer,r.access,c.params,args);
  return r.run(c,r.parse(args));
}

export function recallAction(c:Context,role:NonNullable<Scope["role"]>) {
  return tool("recall",recallSchema,c,async(ctx,args)=>{
    const actorId=ctx.viewer.seatId ?? denied();
    const self=await selfRow(ctx.sql,{...ref(ctx),actorId});
    assertSeatToolAllowed(role,"recall",{actorId,who:actorId,member:self?.seatTier==="ensemble_member",
      understudy:self?.understudyMode});
    return recallMemories(ctx.sql,{...args,...ref(ctx),actorId,callerSeatId:actorId,callerRole:role,
      callerPrincipal:{...ctx.viewer,worldId:ctx.w,branchId:ctx.b}});
  });
}

async function mutation(s:Scope,action:string,args:Args) {
  const {context:c,writePolicy}=s;
  const h=await head(c,{});
  const turn=action==="chronicle.send_turn";
  if (turn && args.expectedHeadSeq!==h.n) conflict();
  if (turn && !args.rawInput && !args.channels && !(args.attachmentMediaHashes as string[]|undefined)?.length) invalid();
  if (!turn && !args.slug && !args.entityId) invalid();
  const subject=[args.slug,args.entityId].filter(Boolean).join(", ");
  const preview=turn ? {
    wordedPreview:"Send a new turn in "+shortId(c.b)+".",
    beforeAfterDiff:[{field:"Story",before:"Through turn "+h.n,after:args.rawInput ?? args.channels ?? args.attachmentMediaHashes}],
  } : {
    wordedPreview:"Propose "+subject+" for canon review.",
    beforeAfterDiff:[{field:"Canon review",before:"No change to canon",after:"Add a proposal for "+subject}],
  };
  if (writePolicy==="read_only") denied();
  if (writePolicy==="draft_only") return {dryRun:true,...preview};
  async function approvedProposal(db:Database,seq:number) {
    // Approval still pins the *source* head. Only a committed proposal can
    // account for the next head, and a rewind must not revive its result.
    const [prior]=await db`select p.args_preview->'result' as result
      from rpe_v5.rpe_pending_external_request p
      join rpe_v5.rpe_mcp_grant g using(world_id,branch_id)
      join rpe_v5.rpe_canon_proposal a using(world_id,branch_id)
      join rpe_v5.rpe_world w using(world_id)
      where p.world_id=${c.w} and p.branch_id=${c.b} and p.source_protocol='mcp'
        and p.action_name=${action} and p.status='approved' and p.args_preview->>'actorSeat'=${s.principal}
        and g.grant_id=${s.principal} and g.revoked_at is null and g.write_policy='confirm_writes'
        and p.args_preview->'args'=${db.json(args as never)} and p.args_preview->>'realityId'=${h.r}
        and p.args_preview->'headSeq'=to_jsonb(${seq-1}::bigint)
        and a.proposal_id=(p.args_preview#>>'{result,proposalId}')::uuid and a.state_seq=${seq}
        and a.expected_canon_rev=w.canon_rev order by p.created_at desc limit 1`;
    return prior?.result;
  }
  if (!turn && writePolicy==="confirm_writes") {
    const result=await approvedProposal(c.sql,h.n);
    if (result) return result;
  }
  const request=writePolicy==="confirm_writes" && await park(s,action,{args,headSeq:h.n,realityId:h.r},preview);
  if (request && request.status!=="approved") return {requestId:request.request_id,status:request.status,...preview};
  c.signal.throwIfAborted();
  if (turn) return usingRoute(c,send,args);
  // Concurrent retries at the original head share this request lock and result.
  return c.sql.begin(async tx=>{
    await lockBranch(tx,ref(c));
    if (request) {
      const row=one(await tx`select status,args_preview->'result' as result from rpe_v5.rpe_pending_external_request
        where request_id=${request.request_id} limit 1 for update`);
      if (row.status!=="approved") denied();
      if (row.result) return await approvedProposal(tx,h.n+1) ?? conflict();
    }
    const [cut]=await tx`select head_seq from rpe_v5.rpe_branch where world_id=${c.w} and branch_id=${c.b}
      and disposition='live' limit 1 for share`;
    if (Number(cut?.head_seq)!==h.n) conflict();
    const result=await createCanonProposal(tx,wikiScope(c,h),args as Static<typeof propose>);
    if (request) await tx`update rpe_v5.rpe_pending_external_request
      set args_preview=jsonb_set(args_preview,'{result}',${tx.json(result)}) where request_id=${request.request_id}`;
    return result;
  });
}

export function registerDomains(registry:McpActionRegistry,s:Scope) {
  const {context:c,role,writePolicy}=s;
  const seat=role && SEAT_EPISTEMIC_MATRIX[role];
  const has=(name:string)=>!seat || seat.tools.includes(name);
  if (role && seat?.knots==="own") {
    registry.registerDomainActions("cast_mind",[recallAction(c,role)]);
    return;
  }
  const write=writePolicy!=="read_only";
  const company=!role || ["Author","GM","Co-Writer","Assistant","Keeper","Stage Director"].includes(role);
  const story=!role || ["Author","GM","Assistant"].includes(role);
  const concordance:McpDomainAction[]=[];
  if (has("chronicle_search")) concordance.push(tool("chronicle_search",search.schema,c,async(ctx,q)=>{
    const args=q as Args;
    if (args.branchScope==="all") denied();
    const layers=seat?.layers;
    if (layers && Array.isArray(args.layers) && args.layers.some(layer=>!layers.includes(layer))) denied();
    return usingRoute(ctx,search,{...args,branchScope:"current",layers:args.layers ?? layers ?? [1,2,3,4]});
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
    const rows=await sql`WITH ${lineage(sql,cut)}, selected AS (
      SELECT DISTINCT ON (c.turn_seq) c.turn_seq,c.active_take_id,c.exclude_player_input,c.exclude_ai_reply
      FROM lineage l JOIN rpe_v5.rpe_chronicle_turn c ON ${visibleTurn(sql)}
      WHERE c.turn_seq=ANY(${result.items.map(item=>item.turnSeq)}::bigint[])
      ORDER BY c.turn_seq,l.hop DESC)
      SELECT turn_seq,active_take_id FROM selected WHERE NOT exclude_player_input AND NOT exclude_ai_reply
      LIMIT ${result.items.length}`;
    const allowed=new Map(rows.map(r=>[Number(r.turn_seq),r.active_take_id]));
    const items=await Promise.all(result.items.map(async item=>{
      if (allowed.get(item.turnSeq)!==item.activeTakeId) return item;
      const {receipts,takeId}=await readTurnForensics(sql,{...cut,turnSeq:item.turnSeq,limit:Math.ceil(200/result.items.length)});
      if (takeId!==item.activeTakeId) return item;
      return {...item,...q.includeReceipts && {receipts},...q.includeDiffs && {
        diffs:receipts.map((r:Args)=>({before:r.before_slice,after:r.after_slice}))}};
    }));
    return {...result,items};
  }));
  registry.registerDomainActions("search",concordance);
  const graph:McpDomainAction[]=[];
  if (has("world_graph_query")) graph.push(tool("world_graph_query",obj({...page,rootEntityIds:opt(arr(id)),
    types:opt(arr(id)),hops:opt(int({minimum:1}))}),c,async(ctx,q)=>queryRelations(ctx.sql,{...q,...ref(ctx)})));
  if (has("canon_check")) graph.push(tool("canon_check",obj({proposedName:opt(label),kind:opt(id),claimSummary:label,
    scopeTags:opt(arr(id)),placeId:opt(id),realityId:opt(id)}),c,async(ctx,q)=>checkProtectedUnknowns(ctx.sql,{
      ...ref(ctx),...q,scopeTags:[...q.scopeTags ?? [],q.kind,q.placeId,q.realityId].filter((v):v is string=>!!v)})));
  registry.registerDomainActions("world_graph",graph);
  if (company && (!seat || seat.rooms.includes("company")) && has("epistemic_query")) registry.registerDomainActions("cast_mind",[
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
  if (company || role==="Workshop Architect") {
    const actions=[
      tool("read_article",obj({...page,slug:id,lens:opt(oneOf(["omniscient","spoiler_safe","character"])),
        characterSeatId:opt(id),compareTurnSeq:opt(seq)}),c,async(ctx,{slug,...args})=>
          usingRoute({...ctx,params:{...ctx.params,slug}},article,args)),
      tool("list_articles",articles.schema,c,async(ctx,q)=>usingRoute(ctx,articles,q as Args)),
      tool("simulate_activation",simulate.schema,c,async(ctx,q)=>usingRoute(ctx,simulate,q as Args)),
    ];
    if (write && (has("lore_propose") || role==="GM")) actions.push(tool("propose_canon",propose,c,
      (ctx,args)=>mutation({...s,context:ctx},"wiki.propose_canon",args),true));
    registry.registerDomainActions("wiki",actions);
  }
  if (company) {
    const actions=[tool("read_window",readWindow.schema,c,async(ctx,q)=>usingRoute(ctx,readWindow,q as Args)),
      tool("list_rehearsals",obj({limit:page.limit,cursor:page.cursor}),c,async(ctx,q)=>{
        const limit=q.limit ?? 50;
        const rows=await ctx.sql`select branch_id,label,fork_turn_seq,head_seq from rpe_v5.rpe_branch
          where world_id=${ctx.w} and parent_branch_id=${ctx.b} and disposition='rehearsal'
          and branch_id>${q.cursor ? ctx.w+":"+q.cursor : ""} order by branch_id limit ${limit+1}`;
        return {items:rows.slice(0,limit).map(wire),nextCursor:rows.length>limit ? shortId(rows[limit-1].branch_id) : null};
      })];
    if (write && story) actions.push(tool("send_turn",send.schema,c,
      (ctx,q)=>mutation({...s,context:ctx},"chronicle.send_turn",q as Args),true));
    registry.registerDomainActions("chronicle",actions);
  }
}
