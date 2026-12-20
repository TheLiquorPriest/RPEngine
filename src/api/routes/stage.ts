// API §§3, 6. Bind images only after the vault fit, and resolve the Stage and player journal at the same cut.
import { arr, bool, map, num, obj, oneOf, opt, str, unknown, type Static } from "@earendil-works/pi-schema";
import { bindMediaAsset, listMediaBindingsForSeat, readMediaAssetBytes, storeMediaAsset } from "../../kernel/media";
import { lineage } from "../../kernel/cow/read";
import { undoKernelReceipt } from "../../kernel/cow/write";
import { advanceRealityClock } from "../../kernel/realities";
import { deriveDeterministicSeed, rollDiceNotation, Xoshiro128StarStar } from "../../kernel/sovereignty/prng";
import { createEntity, save } from "../server/entities";
import { branch, change, conflict, head, id, invalid, key, label, missing, one, page, ref, revision, route, seq,
  slice, wire, write, type Context, type Route } from "../server/wire";

const media = branch+"/media", pictures = branch+"/pictures";
const visibility = obj({ public:opt(bool()),allowSeatIds:opt(arr(id)),denySeatIds:opt(arr(id)) });
const fields = { ...revision,targetId:id,membraneVisibility:opt(visibility),pictureLedgerState:opt(oneOf(["kept","lost"])) };
const upload = obj({ ...fields,targetKind:oneOf(["entity_portrait","entity_expression","place_map","wiki_plate","turn_picture","chat_attachment"]),
  expressionTag:opt(id),mediaSha256:opt(str({ pattern:"^[a-f0-9]{64}$" })),mimeType:opt(str({pattern:"^image/(png|jpeg|webp|gif)$"})),
  base64:opt(str({ minLength:1,pattern:"^[A-Za-z0-9+/]+={0,2}$" })) });
const draw = obj({ ...fields,prompt:label });
const viewer = (c:Context)=>({ ...ref(c),viewerSeatId:c.viewer.seatId,veilState:c.viewer.veilPolicy });
async function bind(c:Context,q:Static<typeof upload> | Static<typeof draw>) {
  const request = await write(c,q);
  const image = "prompt" in q ? await c.owner!.providers.draw(q.prompt,c.signal) : q.base64 && q.mimeType && !q.mediaSha256 ?
    { bytes:Buffer.from(q.base64,"base64"),mimeType:q.mimeType } : undefined;
  const asset = image ? await storeMediaAsset(c.sql,{ dataDir:c.owner!.dataDir,supervisor:c.owner!.kernel,signal:c.signal,...image }) :
    "mediaSha256" in q && q.mediaSha256 && !q.base64 && !q.mimeType ? { mediaSha256:q.mediaSha256 } : invalid();
  const result = await bindMediaAsset(c.sql,{ ...request,binding:{ mediaSha256:asset.mediaSha256,
    targetKind:"targetKind" in q ? q.targetKind : "turn_picture",targetId:q.targetId,
    expressionTag:"expressionTag" in q ? q.expressionTag : undefined,
    pictureLedgerState:q.pictureLedgerState ?? ("prompt" in q ? "kept" : undefined),membraneVisibility:q.membraneVisibility ?? {} } });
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
type Kind = "arc"|"thread"|"horizon"|"quest";
async function readStory(c:Context,q:Static<ReturnType<typeof storyPage>>,kind:Kind,journal=false) {
  const {sql,w,params}=c,h=await head(c,q),limit=q.limit ?? 50;
  const rows=await sql`with l as (${lineage(sql,h.cut)}), current as (
    select distinct on(horizon_id) t.* from rpe_v5.rpe_story_horizon t join l using(branch_id)
    where world_id=${w} and reality_id=${h.r} and turn_seq<=l.max_seq and horizon_id>${q.cursor ?? ""}
      ${params.id ? sql`and horizon_id=${params.id}` : sql``} order by horizon_id,ord desc,turn_seq desc)
    select ${journal ? sql`horizon_id,title,due_clock_ms,turn_seq` : sql`*`} from current where kind=${kind} and not deleted
    ${journal ? sql`and ${c.viewer.seatId ?? ""}=any(discovered_by_seat_ids)` : sql``}
    order by horizon_id limit ${limit+1}`;
  const items=rows.map(x=>({ ...wire(x),id:x.horizon_id,payload:x.payload_jsonb,title:x.title,
    dueClockMs:x.due_clock_ms,discoveredBySeatIds:x.discovered_by_seat_ids }));
  return slice(items,limit,x=>x.id,h.at,h.r);
}
const storyPage=()=>obj(page);
async function saveStory(c:Context,q:Static<typeof create> | Static<typeof patch>,kind:Kind) {
  const h=await head(c,q),horizonId=c.params.id ?? ("id" in q && q.id || key());
  const [old]=(await readStory({ ...c,params:{ ...c.params,id:horizonId } },{ realityId:h.r,asOfTurnSeq:h.at },kind)).items;
  if (c.params.id && !old) missing();
  if (!c.params.id && old) conflict();
  return await change(c,{ ...q,expectedHeadSeq:q.expectedHeadSeq ?? h.n },async (tx,turnSeq,realityId)=>{
    const row=one(await tx`insert into rpe_v5.rpe_story_horizon
      (world_id,branch_id,reality_id,horizon_id,turn_seq,kind,title,payload_jsonb,due_clock_ms,discovered_by_seat_ids)
      values (${c.w},${c.b},${realityId},${horizonId},${turnSeq},${kind},${q.title ?? old.title},
        ${tx.json({ ...old?.payload,...q.payload })},${q.dueClockMs ?? old?.dueClockMs ?? null},
        ${q.discoveredBySeatIds ?? old?.discoveredBySeatIds ?? []}::text[]) returning *`);
    return { ...wire(row),id:horizonId,payload:row.payload_jsonb };
  });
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

export const stage:Route[]=[
  ...storyRoutes,
  route("GET",branch+"/play/quests","play",storyPage(),(c,q)=>readStory(c,q,"quest",true)),
  route("POST",media,"owner",upload,bind,"main"),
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
      ${q.turnSeq!=null ? sql`and turn_seq=${q.turnSeq}` : sql``} ${q.cursor ? sql`and friction_id>${q.cursor}` : sql``}
      order by friction_id limit ${limit+1}`).map(wire),limit,x=>x.frictionId,h.at,h.r);
  }),
  route("POST",branch+"/friction","owner",obj({ turnSeq:seq,actorSeat:id,surface:label,needed:label,instead:label,blueprintId:opt(id) }),
    async ({sql,w,b},q)=>wire(one(await sql`insert into rpe_v5.rpe_engine_friction
      (friction_id,world_id,branch_id,turn_seq,actor_seat,blueprint_id,summary,details_jsonb,created_at)
      values (${key()},${w},${b},${q.turnSeq},${q.actorSeat},${q.blueprintId ?? null},${q.needed},
        ${sql.json({ surface:q.surface,needed:q.needed,instead:q.instead })},${Date.now()}) returning *`))),
  route("POST",branch+"/gm/spawn","owner",createEntity,save),
  route("POST",branch+"/gm/trial","owner",obj({ ...revision,notation:label,callIndex:opt(seq) }),async (c,q)=>{
    const wr=await write(c,q),seed=deriveDeterministicSeed(c.b,wr.expectedHeadSeq,q.notation,q.callIndex);
    return { seed:String(seed),notation:q.notation,total:rollDiceNotation(new Xoshiro128StarStar(seed),q.notation) };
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
  route("POST",branch+"/receipts/:receiptId/undo","owner",obj(revision),async (c,q)=>
    await undoKernelReceipt(c.sql,{ ...await write(c,q),receiptId:c.params.receiptId })),
];
