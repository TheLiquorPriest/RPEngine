// API §§3, 6. Bind images only after the vault fit, and resolve the Stage and player journal at the same cut.
import { arr, bool, compile, map, num, obj, oneOf, opt, str, unknown, type Static } from "@earendil-works/pi-schema";
import { bindMediaAsset, listMediaBindingsForSeat, readMediaAssetBytes, storeMediaAsset } from "../../kernel/media";
import { lockBranch, mutate } from "../../kernel/cow/write";
import { resolveGrowthProposal } from "../../minds/growth";
import { lineage } from "../../minds/tiers/access";
import { pendingDecisions, reviewable } from "./decisions";
import { resolveRequest } from "../mcp/approval";
import { invokeBlueprintVerbOp, readBlueprintMounts } from "../../blueprints";
import { triageProvisionalEntity } from "../../kernel/entities";
import { resolveCanonProposal } from "../../wiki/proposals";
import { upsertWikiArticle } from "../../wiki/compiler";
import { scope } from "../server/template";
import { invoke, pov } from "../server/blueprint";
import { effective, readCut, storyRevisions } from "../../kernel/cow/read";
import { commitKernelMutation, undoKernelReceipt, type StoryHorizon } from "../../kernel/cow";
import { advanceRealityClock } from "../../kernel/realities";
import { deriveDeterministicSeed, rollDiceNotation, Xoshiro128StarStar } from "../../kernel/sovereignty/prng";
import { createEntity, save } from "../server/entities";
import { branch, change, conflict, denied, head, id, invalid, key, label, missing, one, page, ref, revision, route, seq,
  shortId, slice, wire, write, type Context, type Route } from "../server/wire";

const media = branch+"/media", pictures = branch+"/pictures";
const visibility = obj({ public:opt(bool()),allowSeatIds:opt(arr(id)),denySeatIds:opt(arr(id)) });
const fields = { ...revision,targetId:id,membraneVisibility:opt(visibility),pictureLedgerState:opt(oneOf(["kept","lost"])) };
const upload = obj({ ...fields,targetKind:oneOf(["entity_portrait","entity_expression","place_map","wiki_plate","turn_picture","chat_attachment"]),
  expressionTag:opt(id),mediaSha256:opt(str({ pattern:"^[a-f0-9]{64}$" })),mimeType:opt(str({pattern:"^image/(png|jpeg|webp|gif)$"})),
  base64:opt(str({ minLength:1,pattern:"^[A-Za-z0-9+/]+={0,2}$" })) });
const draw = obj({ ...fields,prompt:label });
const viewer = (c:Context)=>({ ...ref(c),viewerSeatId:c.viewer.seatId,veilState:c.viewer.veilPolicy });
const checkUpload=compile(upload);
export async function uploadMedia(c:Context,request:Request) {
  if (c.viewer.principalKind!=="owner" || !request.body) denied();
  const max=128*1024*1024;
  if (Number(request.headers.get("content-length"))>max) invalid();
  let size=0;
  const stream=request.body.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
    transform(bytes,controller) { if ((size+=bytes.length)>max) invalid(); controller.enqueue(bytes); },
  }));
  const type=request.headers.get("content-type") ?? "";
  const input=new Response(stream,{headers:{"content-type":type}});
  let file:Blob;
  const fields:Record<string,unknown>={targetKind:"chat_attachment",targetId:key()};
  if (type.toLowerCase().startsWith("multipart/form-data")) {
    const form=await input.formData().catch(()=>invalid());
    const item=form.get("file");
    if (!(item instanceof Blob) || form.getAll("file").length!==1) invalid();
    file=item;
    for (const [name,value] of form) {
      if (name==="file") continue;
      if (typeof value!=="string" || !["targetId","targetKind","expectedHeadSeq","membraneVisibility","expressionTag"].includes(name)) invalid();
      try { fields[name]=name==="expectedHeadSeq" || name==="membraneVisibility" ? JSON.parse(value) : value; }
      catch { invalid(); }
    }
  } else file=await input.blob();
  const bytes=new Uint8Array(await file.arrayBuffer());
  const magic=Buffer.from(bytes.subarray(0,12));
  const mimeType=magic.subarray(0,8).equals(Buffer.from("89504e470d0a1a0a","hex")) ? "image/png" :
    magic[0]===255 && magic[1]===216 ? "image/jpeg" : magic.toString("ascii",0,3)==="GIF" ? "image/gif" :
    magic.toString("ascii",0,4)==="RIFF" && magic.toString("ascii",8,12)==="WEBP" ? "image/webp" : invalid();
  if (!checkUpload.check(fields)) invalid();
  return bind(c,fields,{bytes,mimeType});
}
async function bind(c:Context,q:Static<typeof upload> | Static<typeof draw>,binary?:{bytes:Uint8Array;mimeType:string}) {
  if (c.viewer.veilPolicy==="down" && (!("targetKind" in q) || !["chat_attachment","turn_picture"].includes(q.targetKind)
    || q.mediaSha256 || q.pictureLedgerState)) denied();
  const request = await write(c,q);
  const image = binary ?? ("prompt" in q ? await c.owner!.providers.draw(q.prompt,c.signal) : q.base64 && q.mimeType && !q.mediaSha256 ?
    { bytes:Buffer.from(q.base64,"base64"),mimeType:q.mimeType } : undefined);
  const asset = image ? await storeMediaAsset(c.sql,{ dataDir:c.owner!.dataDir,supervisor:c.owner!.kernel,signal:c.signal,...image }) :
    "mediaSha256" in q && q.mediaSha256 && !q.base64 && !q.mimeType ? { mediaSha256:q.mediaSha256 } : invalid();
  const result = await bindMediaAsset(c.sql,{ ...request,binding:{ mediaSha256:asset.mediaSha256,
    targetKind:"targetKind" in q ? q.targetKind : "turn_picture",targetId:q.targetId,
    expressionTag:"expressionTag" in q ? q.expressionTag : undefined,
    pictureLedgerState:q.pictureLedgerState ?? ("prompt" in q ? "kept" : undefined),membraneVisibility:q.membraneVisibility ?? (c.viewer.veilPolicy==="down" ? c.viewer.seatId ? {allowSeatIds:[c.viewer.seatId]} : {public:true} : {}) } });
  return { ...asset,...result };
}
const mediaList = obj({ ...page,targetId:opt(id) });
async function gallery(c:Context,q:Static<typeof mediaList>,picturesOnly=false) {
  const limit=q.limit ?? 50;
  const data=await listMediaBindingsForSeat(c.sql,{ ...viewer(c),...q,limit });
  return { items:picturesOnly ? data.filter(x=>x.targetKind==="turn_picture") : data,
    nextCursor:data.length===limit ? data.at(-1)!.bindingId : null };
}

const story = { ...revision,payload:opt(map(unknown())),dueClockMs:opt(num()),discoveredBySeatIds:opt(arr(id)) };
const create = obj({ ...story,id:opt(id),title:label }),patch = obj({ ...story,title:opt(label) });
type Kind = StoryHorizon["kind"];
async function readStory(c:Context,q:Static<ReturnType<typeof storyPage>>,kind:Kind,journal=false) {
  const {sql,params}=c,h=await head(c,q),limit=q.limit ?? 50;
  const rows=await sql`select ${journal ? sql`horizon_id,title,due_clock_ms,state_seq,literary_turn_seq` : sql`*`}
    from (${storyRevisions(sql,h.cut,{ cursor:q.cursor,horizonId:params.id })}) current
    where kind=${kind} and not deleted
    ${journal ? sql`and ${c.viewer.seatId ?? ""}=any(discovered_by_seat_ids)` : sql``}
    order by horizon_id limit ${limit+1}`;
  const items=rows.map(x=>({ ...wire(x),id:x.horizon_id,payload:x.payload_jsonb,title:x.title,
    dueClockMs:x.due_clock_ms,discoveredBySeatIds:x.discovered_by_seat_ids }));
  return slice(items,limit,x=>x.id,h.at,h.r,h.cut.asOfTurnSeq);
}
const storyPage=()=>obj(page);
async function saveStory(c:Context,q:Static<typeof create> | Static<typeof patch>,kind:Kind,request?:Awaited<ReturnType<typeof write>>) {
  const horizonId=c.params.id ?? ("id" in q && q.id || key());
  // The kernel checks the merged story against protected unknowns under the same lock as the receipt.
  const { story: saved, ...receipt } = await commitKernelMutation(c.sql,{
    ...request ?? await write(c,q), opKind:c.params.id ? "story.update" : "story.create",
    story:{ horizonId,kind,title:q.title,payload:q.payload,dueClockMs:q.dueClockMs,discoveredBySeatIds:q.discoveredBySeatIds },
  });
  return { ...saved,...receipt,worldId:c.w,branchId:shortId(c.b),id:horizonId,payloadJsonb:saved?.payload };
}
const storyRoutes = (["arc","thread","horizon","quest"] as const).flatMap(kind=>{
  const path=branch+"/story/"+kind+"s";
  return [
    route("GET",path,"owner",storyPage(),(c,q)=>readStory(c,q,kind)),
    route("GET",path+"/:id","owner",storyPage(),async (c,q)=>one((await readStory(c,q,kind)).items)),
    route("POST",path,"owner",create,(c,q)=>saveStory(c,q,kind)),
    route("PATCH",path+"/:id","owner",patch,(c,q)=>saveStory(c,q,kind)),
  ];
});

// API §§4, 6. Each horizon has one home, including records written before the split.
const homes=["chronicle-spine","tracks","agenda"] as const;
type Home=typeof homes[number];
function atHome(sql:Context["sql"],home:Home) {
  return sql`coalesce(payload_jsonb->>'surface',case
      when due_clock_ms is not null or payload_jsonb ?| array['standingRun','timeDue'] then 'agenda'
      when payload_jsonb ? 'digest' or lower(payload_jsonb->>'category') in ('volume','arc','chapter','scene','beat','digest')
        or horizon_id ~* '^(digest|lumibooks)' then 'chronicle-spine' else 'tracks' end)=${home}`;
}
async function homePage(c:Context,q:Static<ReturnType<typeof storyPage>>,home:Home) {
  const {sql}=c,h=await head(c,q),limit=q.limit ?? 25,down=c.viewer.veilPolicy!=="open";
  const rows=await sql`select horizon_id,kind,title,due_clock_ms,literary_turn_seq,
    ${down ? sql`null::jsonb` : sql`payload_jsonb`} as body
    from (${storyRevisions(sql,h.cut,{cursor:q.cursor,horizonId:c.params.id})}) s
    where not deleted and ${atHome(sql,home)}
    ${down ? sql`and kind in ('thread','quest') and ${c.viewer.seatId ?? ""}=any(discovered_by_seat_ids)
      and coalesce(payload_jsonb->>'shown','')<>'none'` : sql``}
    order by horizon_id limit ${limit+1}`;
  return slice(rows.map(r=>({id:String(r.horizon_id),kind:String(r.kind),title:String(r.title),
    turnSeq:Number(r.literary_turn_seq),dueClockMs:r.due_clock_ms,payload:r.body})),limit,x=>x.id,h.at,h.r,h.cut.asOfTurnSeq);
}
const makeStory=obj({...story,id:opt(id),title:label,kind:opt(oneOf(["arc","thread","quest","horizon","mystery","motif","seed"]))});
const homesRoutes=homes.flatMap(home=>{
  const path=branch+"/story/"+home;
  return [
    route("GET",path,"play",storyPage(),(c,q)=>homePage(c,q,home)),
    route("GET",path+"/:id","play",storyPage(),async(c,q)=>one((await homePage(c,q,home)).items)),
    route("POST",path,"owner",makeStory,(c,q)=>saveStory(c,{...q,payload:{...q.payload,surface:home}},
      (q.kind ?? (home==="chronicle-spine" ? "arc" : home==="agenda" ? "horizon" : "thread")) as Kind)),
    route("PATCH",path+"/:id","owner",patch,async(c,q)=>{
      // Only the immutable kind is needed before the kernel's locked merge.
      const {sql}=c,request=await write(c,q);
      const cut=await readCut(sql,{...ref(c),realityId:request.realityId,asOfStateSeq:request.expectedHeadSeq});
      const old=one(await sql`select kind from (${storyRevisions(sql,cut,{horizonId:c.params.id})}) s
        where not deleted and ${atHome(sql,home)} limit 1`);
      return saveStory(c,{...q,payload:{...q.payload,surface:home}},old.kind,request);
    }),
  ];
});

const decisionPage=obj({...page,kind:opt(oneOf(["unconfirmed_mention","wiki_proposal","collective_motion","cast_growth","landed_otherwise","external_request"]))});
async function decisions(c:Context,q:Static<typeof decisionPage>) {
  const {sql}=c,h=await head(c,q),limit=q.limit ?? 25;
  const rows=await sql`with pending as (
    ${pendingDecisions(sql,h.cut)}), counted as (select *,count(*) over() as total from pending ${q.kind ? sql`where kind=${q.kind}` : sql``})
  select * from counted where kind||':'||id>${q.cursor ?? ""} order by kind||':'||id limit ${limit+1}`;
  return {...slice(rows.map(({kind,id,title,detail})=>({kind,id,title,...detail})),limit,
    x=>x.kind+":"+x.id,h.at,h.r,h.cut.asOfTurnSeq),totalCount:Number(rows[0]?.total ?? 0)};
}
const resolve=obj({...revision,decision:oneOf(["establish","merge","retract","file_note","approve","deny","reject","for","against","accept","edit","strike","acknowledge"]),
  actorId:opt(id),expectedCanonRev:opt(seq),mergeIntoEntityId:opt(id),editedText:opt(label)});
async function decide(c:Context,q:Static<typeof resolve>) {
  const {kind,id}=c.params,{decision,actorId,editedText}=q,wr=await write(c,q);
  if (kind==="landed_otherwise" && (decision==="accept" || decision==="acknowledge")) {
    return change(c,wr,async(tx,stateSeq)=>{
      const cut=await readCut(tx,wr);
      const [review]=await tx`with ${lineage(tx,ref(c))}
        insert into rpe_v5.rpe_promise_ledger
        select (jsonb_populate_record(p,jsonb_build_object('state_seq',${stateSeq}::bigint,
          'branch_id',${c.b}::text,'landed_otherwise_jsonb',coalesce(p.landed_otherwise_jsonb,'{}'::jsonb)||
            jsonb_build_object('review','reviewed','reviewedAt',${Date.now()}::bigint)))).*
        from rpe_v5.rpe_promise_ledger p join (${reviewable(tx,cut,id)}) d using(world_id,branch_id,promise_id,state_seq)
        returning promise_id`;
      if (!review) conflict();
      return {status:"resolved",kind,id};
    });
  }
  if (kind==="external_request" && (decision==="approve" || decision==="deny")) {
    const {sql}=c;
    const row=one(await sql`select source_protocol,action_name,args_preview,status from rpe_v5.rpe_pending_external_request
      where request_id=${id} and world_id=${c.w} and branch_id=${c.b}
        and coalesce(args_preview->>'realityId',presentation->>'realityId',${wr.realityId!})=${wr.realityId!} limit 1`);
    const context={...c,params:{...c.params,requestId:id}};
    if (decision==="deny" || row.source_protocol!=="blueprint_verb" || row.status==="approved")
      return resolveRequest(context,decision==="approve");
    const a=row.args_preview,match=/^bp\.(.+)\.([^.]+)$/.exec(row.action_name);
    if (!match || a.headSeq!==wr.expectedHeadSeq || a.realityId!==wr.realityId) conflict();
    const [,blueprintId,verb]=match;
    const [mount]=await readBlueprintMounts(sql,{...ref(c),blueprintId,asOfStateSeq:a.headSeq});
    const spec=mount?.bundle?.verbs.find(v=>v.name===verb);
    if (!spec || !mount.enabled || mount.granularity==="off" || mount.semver!==a.semver ||
      (mount.verbApprovalPolicies[verb] ?? spec.approvalPolicy)!=="owner_confirm") conflict();
    const approval=await resolveRequest(context,true);
    // The worker matches this original proposal under the branch lock.
    const result=await c.supervisor.dispatch(invokeBlueprintVerbOp,{...ref(c),connectionUrl:c.connectionUrl,
      blueprintId,verb,approvalRequestId:id,audience:spec.audience,actorSeat:a.actorSeat,entityIds:a.entityIds,
      args:a.args,expectedHeadSeq:a.headSeq,realityId:a.realityId,clockMs:a.clockMs,
      ...(a.seed!=null && {seed:BigInt(a.seed)}),pauseOnFault:true},{signal:c.signal});
    return {...approval,...result};
  }
  if (kind==="cast_growth" && actorId && (decision==="accept" || decision==="edit" || decision==="strike")) {
    return change(c,wr,(tx,turnSeq)=>resolveGrowthProposal(tx,{...ref(c),actorId,turnSeq,proposalId:id,decision,editedText,callerPrincipal:c.viewer,explicitShowrunnerEdit:true}));
  }
  if (kind==="collective_motion" && actorId && (decision==="for" || decision==="against")) {
    return invoke(c,{blueprintId:"collectives-governance",verb:"castVote",args:{motionId:id,actorEntityId:actorId,vote:decision},
      expectedHeadSeq:wr.expectedHeadSeq,realityId:wr.realityId});
  }
  if (kind==="wiki_proposal" && q.expectedCanonRev!=null && (decision==="approve" || decision==="reject")) {
    return resolveCanonProposal(c.sql,scope(c,await head(c,q)),{proposalId:id,decision,expectedCanonRev:q.expectedCanonRev});
  }
  if (kind==="unconfirmed_mention" && (decision==="establish" || decision==="merge" || decision==="retract" || decision==="file_note")) {
    const {sql}=c,h=await head(c,q);
    const row=one(await sql`select canonical_name from (${effective(sql,h.cut,false,id)}) e where standing='provisional' and not deleted limit 1`);
    return sql.begin(async tx=>{
      const receipt=await triageProvisionalEntity(tx,{...wr,entityId:id,action:decision==="file_note" ? "retract" : decision,
        mergeIntoEntityId:q.mergeIntoEntityId});
      if (decision!=="file_note") return receipt;
      const note=await upsertWikiArticle(tx,scope(c,h),{slug:key(),title:row.canonical_name,markdownTemplate:editedText ?? row.canonical_name,
        epistemicTier:"objective_truth",layer:1,expectedHeadSeq:receipt.headSeq,worldClockMs:h.clock});
      return {...note,headSeq:note.stateSeq};
    });
  }
  invalid();
}

const tray=branch+"/staged-adjustments";
async function unsettled(c:Context,h:Awaited<ReturnType<typeof head>>) {
  const {sql}=c;
  const open=c.viewer.authenticated && c.viewer.principalKind==="owner" && c.viewer.veilPolicy==="open" && !c.viewer.seatId;
  const actor=open ? undefined : await pov(c,h.cut);
  const seats=[c.viewer.seatId,actor && "player:"+actor].filter((id):id is string=>!!id);
  // Keep the SQL fragment wrapped so the async function never executes it.
  return {predicate:sql`a.world_id=${c.w} and a.branch_id=${c.b} and a.state_seq<=${h.at}
    and a.consumed_by_turn_seq is null and not a.undone and r.world_id=a.world_id and r.branch_id=a.branch_id
    and r.receipt_id=a.receipt_id and r.reality_id=${h.r} and r.superseded_by_receipt_id is null
    ${open ? sql`` : sql`and r.actor_seat=any(${seats}::text[])`}`};
}
async function adjustments(c:Context,q:Static<ReturnType<typeof storyPage>>) {
  const {sql}=c,h=await head(c,q),limit=q.limit ?? 25;
  const rows=await sql`with waiting as (select a.adjustment_id,a.receipt_id,a.worded_summary,a.include_in_next_turn,count(*) over() as total
    from rpe_v5.rpe_branch_staged_adjustment a,rpe_v5.rpe_kernel_receipt r where ${(await unsettled(c,h)).predicate})
    select * from waiting where adjustment_id::text>${q.cursor ?? ""} order by adjustment_id::text limit ${limit+1}`;
  return {...slice(rows.map(({total,...row})=>wire(row)),limit,x=>x.adjustmentId,h.at,h.r,h.cut.asOfTurnSeq),totalCount:Number(rows[0]?.total ?? 0)};
}

// Match both the receipt's actor and its still-unconsumed adjustment under the
// same branch lock as the reversal. A dependent edit rolls back the tray change.
async function undoChange(c:Context,q:Static<typeof undoAsk>) {
  const {sql,params}=c,h=await head(c,q);
  const wr=await write(c,{...q,expectedHeadSeq:q.expectedHeadSeq ?? h.n});
  const {predicate}=await unsettled(c,h);
  return sql.begin(async tx=>{
    await lockBranch(tx,wr);
    const rows=await tx`update rpe_v5.rpe_branch_staged_adjustment a set undone=true
      from rpe_v5.rpe_kernel_receipt r where ${predicate}
      and ${params.adjustmentId ? tx`a.adjustment_id=${params.adjustmentId}` : tx`a.receipt_id=${params.receiptId}`}
      returning a.receipt_id,r.actor_seat`;
    if (!rows.length && (params.adjustmentId || wr.callerRole!=="owner")) denied();
    if (!rows.length && (await tx`select 1 from rpe_v5.rpe_branch_staged_adjustment
      where world_id=${c.w} and branch_id=${c.b} and receipt_id=${params.receiptId} limit 1`).length) denied();
    const undo=await undoKernelReceipt(tx,{...wr,actorSeat:wr.callerRole==="owner" ? wr.actorSeat : rows[0].actor_seat,
      receiptId:rows[0]?.receipt_id ?? params.receiptId});
    if (undo.conservationGroupId) await tx`update rpe_v5.rpe_branch_staged_adjustment set undone=true
      where world_id=${c.w} and branch_id=${c.b} and receipt_id=any(${undo.undoneReceiptIds}::uuid[])
        and consumed_by_turn_seq is null and not undone`;
    return undo;
  });
}
const undoAsk=obj(revision);
export const stage:Route[]=[
  ...homesRoutes,
  route("GET",branch+"/decisions","owner",decisionPage,decisions),
  route("POST",branch+"/decisions/:kind/:id/resolve","owner",resolve,decide,"main"),
  route("GET",tray,"play",storyPage(),adjustments),
  route("PATCH",tray+"/:adjustmentId","play",obj({...revision,includeInNextTurn:bool()}),async(c,q)=>{
    const {sql}=c,h=await head(c,q);
    const {predicate}=await unsettled(c,h);
    return sql.begin(async tx=>{
      await lockBranch(tx,ref(c));
      return wire(one(await tx`update rpe_v5.rpe_branch_staged_adjustment a set include_in_next_turn=${q.includeInNextTurn}
      from rpe_v5.rpe_kernel_receipt r where ${predicate} and a.adjustment_id=${c.params.adjustmentId}
      and exists(select 1 from rpe_v5.rpe_branch b where b.world_id=a.world_id and b.branch_id=a.branch_id
        and b.head_seq=${q.expectedHeadSeq ?? h.n}) returning a.adjustment_id,a.include_in_next_turn`));
    });
  },"main"),
  route("DELETE",tray+"/:adjustmentId","play",undoAsk,undoChange,"main"),
  ...storyRoutes,
  route("GET",branch+"/play/quests","play",storyPage(),(c,q)=>readStory(c,q,"quest",true)),
  route("POST",media,"simulate",upload,bind,"main"),
  route("GET",media,"play",mediaList,gallery),
  route("GET",media+"/:sha256","play",obj({ thumbnail:opt(oneOf(["true","false","1","0"])) }),async (c,q)=>{
    const image=await readMediaAssetBytes(c.sql,{ ...viewer(c),mediaSha256:c.params.sha256,signal:c.signal,
      dataDir:c.owner!.dataDir,thumbnail:q.thumbnail==="true" || q.thumbnail==="1" }) ?? missing();
    return new Response(image.bytes,{ headers:{ "content-type":image.mimeType,"cache-control":image.cacheControl,etag:image.etag } });
  }),
  route("GET",pictures,"play",mediaList,(c,q)=>gallery(c,q,true)),
  route("POST",pictures,"owner",draw,bind,"main"),
  route("GET",branch+"/friction","owner",obj({ limit:page.limit,cursor:page.cursor,turnSeq:opt(seq) }),async (c,q)=>{
    const {sql,w,b}=c,limit=q.limit ?? 50,h=await head(c,{});
    return slice((await sql`select * from rpe_v5.rpe_engine_friction where world_id=${w} and branch_id=${b}
      ${q.turnSeq!=null ? sql`and literary_turn_seq=${q.turnSeq}` : sql``} ${q.cursor ? sql`and friction_id>${q.cursor}` : sql``}
      order by friction_id limit ${limit+1}`).map(wire),limit,x=>x.frictionId,h.at,h.r,h.cut.asOfTurnSeq);
  }),
  route("POST",branch+"/friction","owner",obj({ turnSeq:seq,actorSeat:id,surface:label,needed:label,instead:label,blueprintId:opt(id) }),
    async (c,q)=>{
      const {sql,w,b}=c,h=await head(c,{});
      return wire(one(await sql`insert into rpe_v5.rpe_engine_friction
      (friction_id,world_id,branch_id,state_seq,literary_turn_seq,actor_seat,blueprint_id,summary,details_jsonb,created_at)
      values (${key()},${w},${b},${h.at},${q.turnSeq},${q.actorSeat},${q.blueprintId ?? null},${q.needed},
        ${sql.json({ surface:q.surface,needed:q.needed,instead:q.instead })},${Date.now()}) returning *`));
    }),
  route("POST",branch+"/gm/spawn","owner",createEntity,save),
  route("POST",branch+"/gm/trial","owner",obj({ ...revision,notation:label,callIndex:opt(seq) }),async (c,q)=>{
    const wr=await write(c,q),seed=deriveDeterministicSeed(c.b,wr.expectedHeadSeq,q.notation,q.callIndex);
    const trial={seed:String(seed),notation:q.notation,total:rollDiceNotation(new Xoshiro128StarStar(seed),q.notation)};
    const receipt=await mutate(c.sql,{...wr,actorSeat:"GM",wordedSummary:q.notation},"trial.roll",async()=>({after:{trial}}));
    return {...trial,...receipt};
  }),
  route("POST",branch+"/gm/advance-clock","owner",obj({ ...revision,elapsedMs:num({minimum:0}),dryRun:opt(bool()) }),async (c,q)=>{
    const h=await head(c,q),wr=await write(c,{ ...q,expectedHeadSeq:q.expectedHeadSeq ?? h.n });
    const clockEpochMs=h.clock+q.elapsedMs*h.rate;
    if (!Number.isFinite(clockEpochMs)) invalid();
    return { clockEpochMs,previousClockMs:h.clock,...q.dryRun ? { dryRun:true,headSeq:h.n } :
      await advanceRealityClock(c.sql,{ ...wr,elapsedMs:q.elapsedMs }) };
  }),
  route("POST",branch+"/gm/undo","owner",obj({ ...revision,receiptId:id }),async (c,q)=>
    await undoKernelReceipt(c.sql,{ ...await write(c,q),receiptId:q.receiptId })),
  route("POST",branch+"/receipts/:receiptId/undo","play",undoAsk,undoChange),
];
