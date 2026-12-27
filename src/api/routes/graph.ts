// API §14.2. Ordinary and cross-reality portals share permeability and revision handling.
import { arr, bool, map, num, obj, oneOf, opt, unknown, type Static } from "@earendil-works/pi-schema";
import { canonicalRelationTypeSchema, crossRealityPortalKindSchema, portalPermeabilitySchema, type PortalPermeability } from "../../kernel/types";
import { relationsAt } from "../../kernel/entities/relations";
import { commitKernelMutation } from "../../kernel/cow/write";
import { createCrossRealityPortal } from "../../kernel/realities";
import { portalAt, upsertPortal, deletePortal } from "../../kernel/spatial";
import { branch, head, id, invalid, key, missing, revision, route, write, type Context } from "../server/wire";

const fields={...revision,kind:opt(crossRealityPortalKindSchema),fromRealityId:opt(id),toRealityId:opt(id),
  bidirectional:opt(bool()),transitRuleBlueprint:opt(id),locked:opt(bool()),concealed:opt(bool()),
  visibleToEntityIds:opt(arr(id)),acousticAttenuationDb:opt(num({minimum:0})),permeability:opt(portalPermeabilitySchema)};
const create=obj({...fields,portalId:opt(id),fromPlaceId:id,toPlaceId:id});
const patch=obj({...fields,fromPlaceId:opt(id),toPlaceId:opt(id)});
async function writePortal(c:Context,q:Static<typeof create>|Static<typeof patch>) {
  const portalId=c.params.portalId ?? ("portalId" in q && q.portalId || key());
  const source=c.params.realityId ?? q.fromRealityId ?? q.realityId;
  if ([q.fromRealityId,q.realityId].some(v=>v && v!==source)) invalid();
  const h=await head(c,{realityId:source}),old=await portalAt(c.sql,h.cut,portalId);
  if (c.params.portalId && !old) missing();
  if (old && old.fromRealityId!==h.r) invalid("Choose the original source reality.");
  const wr=await write(c,{expectedHeadSeq:q.expectedHeadSeq ?? h.n,realityId:h.r});
  const base=q.permeability ?? old?.permeability;
  const permeability:PortalPermeability={
    traversal:{...base?.traversal,state:q.locked==null ? base?.traversal.state ?? "open" : q.locked ? "locked" : "open",
      ...q.concealed!=null && {concealed:q.concealed},...q.visibleToEntityIds && {visibleToEntityIds:q.visibleToEntityIds}},
    visual:base?.visual ?? {state:"clear"},acoustic:{attenuationDb:q.acousticAttenuationDb ?? base?.acoustic.attenuationDb ?? 0}};
  const p={...old,portalId,fromRealityId:source ?? old?.fromRealityId ?? h.r,toRealityId:q.toRealityId ?? old?.toRealityId ?? h.r,
    kind:q.kind ?? old?.kind,bidirectional:q.bidirectional ?? old?.bidirectional ?? true,
    fromPlaceId:q.fromPlaceId ?? old!.fromPlaceId,toPlaceId:q.toPlaceId ?? old!.toPlaceId,
    transitRuleBlueprint:q.transitRuleBlueprint ?? old?.transitRuleBlueprint,permeability};
  const cross=p.fromRealityId!==p.toRealityId;
  if (c.params.realityId && !cross) invalid("Select another destination reality.");
  if (cross) p.kind ??= "dimensional";
  const result=cross ? await createCrossRealityPortal(c.sql,{...wr,portal:{...p,kind:p.kind!}}) :
    await upsertPortal(c.sql,{...wr,portal:p});
  return {...p,...result};
}

const portal=branch+"/portals",relations=branch+"/relations";
export const graphWrites=[
  route("POST",portal,"owner",create,writePortal),
  route("PATCH",portal+"/:portalId","owner",patch,writePortal),
  route("POST",branch+"/realities/:realityId/portals","owner_any_veil",create,writePortal,"actor"),
  route("DELETE",portal+"/:portalId","owner",obj(revision),async(c,q)=>
    deletePortal(c.sql,{...await write(c,q),portalId:c.params.portalId})),
  route("POST",relations,"owner",obj({...revision,relationId:opt(id),type:canonicalRelationTypeSchema,
    fromEntityId:id,toEntityId:id,attributes:opt(map(unknown())),validFromClockMs:opt(num()),validUntilClockMs:opt(num()),
    visibility:opt(oneOf(["public","restricted","secret"]))}),async(c,q)=>{
    const h=await head(c,q),relationId=q.relationId ?? key();
    const [old]=await relationsAt(c.sql,h.cut,{relationId},true);
    const relation={relationId,type:q.type,fromEntityId:q.fromEntityId,toEntityId:q.toEntityId,
      attributes:q.attributes ?? old?.attributes ?? {},visibility:q.visibility ?? old?.visibility ?? "restricted" as const,
      validFromClockMs:q.validFromClockMs ?? old?.validFromClockMs ?? h.clock,validUntilClockMs:q.validUntilClockMs ?? old?.validUntilClockMs};
    if (relation.validUntilClockMs!=null && relation.validUntilClockMs<=relation.validFromClockMs) invalid();
    return {...relation,...await commitKernelMutation(c.sql,{...await write(c,{...q,expectedHeadSeq:q.expectedHeadSeq ?? h.n}),
      opKind:"relation.upsert",relations:[relation]})};
  }),
  route("DELETE",relations+"/:relationId","owner",obj(revision),async(c,q)=>{
    const h=await head(c,q),{relationId}=c.params;
    const [old]=await relationsAt(c.sql,h.cut,{relationId},true);
    if (!old) missing();
    return {relationId,deleted:true,...await commitKernelMutation(c.sql,{...await write(c,{...q,expectedHeadSeq:q.expectedHeadSeq ?? h.n}),
      opKind:"relation.retire",relations:[old]})};
  }),
];
