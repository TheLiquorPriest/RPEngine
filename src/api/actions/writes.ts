// API §14.1. Signature, route validation and mutation share the same schema.
// Capture the winning preimage before displaying or applying a change.
import { obj, type Schema } from "@earendil-works/pi-schema";
import { readState } from "../../kernel/cow/read";
import { artifactAt } from "../../kernel/artifacts";
import { relationsAt } from "../../kernel/entities/relations";
import { portalAt } from "../../kernel/spatial";
import { readWikiSettings } from "../../wiki/activation";
import { checkPromiseHorizon, promiseAt } from "../routes/promises";
import { branch, id, invalid, missing, ref, type Route, type Head, type Context } from "../server/wire";
import { checked, change, fields, schemaFor, type Write, type Args } from "./actions";
import { agency } from "./stewardship";
import { isHumanActor } from "../../minds/merge-memory";

type Read=(c:Context,h:Head,q:Args)=>Promise<unknown>;
export function worldWrites(routes:Route[],allow:(capability:string)=>boolean) {
  const writes:Write[]=[];
  function add(capability:string,name:string,description:string,suffix:string,read:Read,method="POST",param?:string) {
    if (!allow(capability)) return;
    const path=branch+suffix,route=schemaFor(routes,path,method);
    let schema=param ? fields(route,{[param]:id}) : route;
    if (name==="promises.upsert_promise") {
      const patch=schemaFor(routes,path+"/:promiseId","PATCH") as {properties:Record<string,Schema>};
      const {status,resolutionNote,...changes}=patch.properties;
      schema={...obj({}),properties:{...(schema as {properties:object}).properties,...changes},required:[]};
    }
    if (name==="promises.transition_promise") {
      const {status,resolutionNote,expectedHeadSeq,realityId}=(route as {properties:Record<string,Schema>}).properties;
      schema={...obj({}),properties:{promiseId:id,status,resolutionNote,expectedHeadSeq,realityId},required:["promiseId","status"]};
    }
    if (name==="world_graph.upsert_entity") schema=fields(schema,{},["state","stateJson"]);
    writes.push({name,description,schema,async prepare(c,input,h){
      const args={...input,expectedHeadSeq:h.n} as Args,params:Record<string,string>={};
      const before=await read(c,h,input);
      let target=path,verb=method;
      if (param) {
        params[param]=String(input[param]);
        delete args[param];
      }
      if (name==="world_graph.upsert_entity") {
        if (input.kind==="person" && Object.keys(input.attributes ?? {}).some(k=>
          ["playing","pov","tier3","privateBackstory","playerPersona","competenceEnvelope"].includes(k))) agency();
        if (before) {
          if ((before as Args).kind!==args.kind) invalid("An existing entity cannot change kind.");
          if (input.kind==="person" && input.competence) {
            const attrs=(before as {attributes?:Args}).attributes;
            if (attrs?.pov===true || attrs?.playing==="user" || await isHumanActor(c.sql,h.cut,String(input.entityId))) agency();
          }
          params.entityId=String(args.entityId);
          target+="/:entityId";
          verb="PATCH";
          delete args.entityId;
          delete args.kind;
        }
      }
      if (name==="promises.upsert_promise") {
        if (!before && !input.kind) invalid("A new promise needs a kind.");
        if (before && input.kind && input.kind!==(before as Args).kind) invalid("The promise kind cannot change.");
        if (before && !["canonicalTargetId","reconciliationUnitKey","dependsOnIds","affectedWorkspaceIds","witnessSeatIds"].some(k=>k in input)) {
          target+="/:promiseId";
          params.promiseId=String(args.promiseId);
          delete args.promiseId;
          delete args.kind;
          verb="PATCH";
        } else if (before) {
          // Only the collection route owns these bindings. Preserve the
          // existing required fields on an otherwise partial update.
          args.kind=(before as Args).kind;
          args.title??=(before as Args).title;
        }
      }
      const shape=schemaFor(routes,target,verb) as {properties?:Record<string,Schema>};
      if (shape.properties?.realityId && name!=="realities.create_reality") args.realityId=h.r;
      if (name==="realities.upsert_cross_reality_portal" && !args.toRealityId) invalid("Select the destination reality.");
      const apply=checked(routes,c,target,args,verb,params);
      const after=verb==="DELETE" ? null : {...before && typeof before==="object" ? before : {},...input};
      if (name.startsWith("promises.") && after) checkPromiseHorizon(after);
      return change(description,description.replace(/\.$/,""),before ?? null,after,apply);
    }});
  }
  const portal:Read=(c,h,q)=>q.portalId ? portalAt(c.sql,h.cut,String(q.portalId)):Promise.resolve(undefined);
  const relation:Read=async(c,h,q)=>q.relationId ? (await relationsAt(c.sql,h.cut,{relationId:String(q.relationId)},true))[0] : undefined;
  const artifact:Read=async(c,h,q)=>q.artifactId ? artifactAt(c.sql,h.cut,String(q.artifactId)) : undefined;
  const promise:Read=async(c,h,q)=>q.promiseId ? promiseAt(c.sql,h.cut,String(q.promiseId)):undefined;
  const reality:Read=async(_,h)=>h.reality;
  add("graph","world_graph.upsert_entity","Create or update a place, person, group or object.","/entities",
    async(c,h,q)=>q.entityId ? readState(c.sql,h.cut,String(q.entityId)):undefined);
  add("portal_set","world_graph.upsert_portal","Connect places and set passage, visibility and sound.","/portals",portal);
  add("graph","world_graph.upsert_relation","Record a relationship and its period of validity.","/relations",relation);
  add("graph","world_graph.retire_relation","Retire a relationship while preserving its history.","/relations/:relationId",
    async(c,h,q)=>await relation(c,h,q) ?? missing(),"DELETE","relationId");
  add("promise_file","promises.upsert_promise","File a promise or revise its horizon.","/promises",promise);
  add("promise_file","promises.transition_promise","Resolve, replace or drop an open promise.","/promises/:promiseId",
    async(c,h,q)=>await promise(c,h,q) ?? missing(),"PATCH","promiseId");
  add("reality_link","realities.create_reality","Create a reality with its own clock.","/realities",async()=>null);
  add("reality_shift","realities.update_reality","Rename a reality, set its rate or change the active scene.",
    "/realities/:realityId",reality,"PATCH","realityId");
  add("clock_advance","realities.advance_clock","Advance a reality clock or preview the next scheduled event.",
    "/realities/:realityId/advance-clock",reality,"POST","realityId");
  add("reality_link","realities.upsert_cross_reality_portal","Connect two realities through a passage.",
    "/realities/:realityId/portals",portal,"POST","realityId");
  add("reality_shift","realities.transit_portal","Move people and their belongings through a passage.",
    "/realities/:realityId/transit",async(c,h,q)=>{
      const ids=q.actorIds as string[] ?? [String(q.entityId)];
      const p=await portal(c,h,q) ?? missing();
      return {portal:p,actorIds:ids,realityId:h.r};
    },"POST","realityId");
  add("graph","artifacts.upsert_artifact","Create or update an exhibit, message or document.","/artifacts",artifact);
  add("graph","artifacts.reveal_artifact","Reveal an exhibit to selected witnesses.","/artifacts/:artifactId/reveal",
    async(c,h,q)=>await artifact(c,h,q) ?? missing(),"POST","artifactId");
  add("wiki_edit","wiki.update_settings","Set the World Book token budget, scan depth and recursion passes.",
    "/wiki/settings",c=>readWikiSettings(c.sql,ref(c)),"PATCH");
  return writes;
}
