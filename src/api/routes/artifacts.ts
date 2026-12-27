// API §14.2. Bind artifact disclosure to the session's witnessed reality and person.
import { arr, bool, map, obj, opt, unknown } from "@earendil-works/pi-schema";
import { getDiegeticArtifact, listDiegeticArtifacts, revealDiegeticArtifact, upsertDiegeticArtifact } from "../../kernel/artifacts";
import { branch, head, id, invalid, label, missing, page, ref, revision, route, shortId, write, type Context } from "../server/wire";
import { playContext } from "./perception";

const root=branch+"/artifacts",item=root+"/:artifactId";
const props={...revision,title:opt(label),medium:opt(label),archetype:opt(id),artifactKind:opt(id),blueprintId:opt(id),
  placeId:opt(id),containerEntityId:opt(id),senderEntityId:opt(id),visibleToEntityIds:opt(arr(id)),concealed:opt(bool()),payload:opt(map(unknown()))};
async function view(c:Context,q:{realityId?:string;asOfStateSeq?:number;asOfTurnSeq?:number}) {
  const h=await head(c,q),{viewer}=await playContext(c,h);
  return {...ref(c),asOfStateSeq:h.at,realityId:h.r,povEntityId:viewer.seatId,veilState:viewer.veilPolicy};
}
type Artifact=NonNullable<Awaited<ReturnType<typeof getDiegeticArtifact>>>;
function project(a:Artifact,open:boolean) {
  if (open) return {...a,branchId:shortId(a.branchId)};
  const {artifactId,title,medium,archetype,artifactKind,payload}=a;
  return {artifactId,title,medium,archetype,artifactKind,payload};
}
function receipt(c:Context,{artifact,...rest}:Awaited<ReturnType<typeof upsertDiegeticArtifact>>) {
  return c.viewer.veilPolicy==="open" ? {...rest,artifact:project(artifact,true)} : rest;
}
export const artifactRoutes=[
  route("GET",root,"play",obj({...page,q:opt(label),placeId:opt(id),containerEntityId:opt(id),archetype:opt(id)}),async(c,q)=>{
    const viewer=await view(c,q),result=await listDiegeticArtifacts(c.sql,{...q,...viewer});
    return {...result,nextCursor:result.nextCursor,items:result.items.map(a=>project(a,viewer.veilState==="open"))};
  }),
  route("GET",item,"play",obj({realityId:page.realityId,asOfStateSeq:page.asOfStateSeq,asOfTurnSeq:page.asOfTurnSeq}),async(c,q)=>{
    const viewer=await view(c,q);
    return project(await getDiegeticArtifact(c.sql,{...viewer,artifactId:c.params.artifactId}) ?? missing(),viewer.veilState==="open");
  }),
  route("POST",root,"owner_any_veil",obj({...props,artifactId:opt(id)}),async(c,q)=>{
    const wr=await write(c,q);
    if ((!q.title || !q.medium || !q.archetype) && (!q.artifactId || !await getDiegeticArtifact(c.sql,{...wr,artifactId:q.artifactId})))
      invalid("Give the artifact a title, medium and archetype.");
    return receipt(c,await upsertDiegeticArtifact(c.sql,{...q,...wr}));
  }),
  route("PATCH",item,"owner_any_veil",obj(props),async(c,q)=>{
    const wr=await write(c,q),artifactId=c.params.artifactId;
    if (!await getDiegeticArtifact(c.sql,{...wr,artifactId})) missing();
    return receipt(c,await upsertDiegeticArtifact(c.sql,{...q,...wr,artifactId}));
  }),
  route("POST",item+"/reveal","owner_any_veil",obj({...revision,witnessEntityIds:arr(id),concealed:opt(bool())}),async(c,q)=>{
    if (!q.witnessEntityIds.length && q.concealed!==false) invalid();
    return receipt(c,await revealDiegeticArtifact(c.sql,{...q,...await write(c,q),artifactId:c.params.artifactId}));
  }),
];
