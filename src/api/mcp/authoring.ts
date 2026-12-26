// API §§5, 11, 13 and CORE §15. External clients can edit branch prose.
// Never forward arbitrary file, agent configuration or seat settings payloads.
import { obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { readState } from "../../kernel/cow/read";
import { readPrivateDeskDoc } from "../../minds/desk";
import { safePath } from "../../guidance/artifacts";
import { readScopedFile } from "../system/files";
import { ApiFault, branch, conflict, denied, id, invalid, label, missing, ref, revision, shortId,
  type Context, type Route } from "../server/wire";
import { change, checked, fields, inverse, protectEffort, schemaFor, usingRoute, type Write } from "./actions";

export const artifacts = "/guidance/artifacts";
export const content = artifacts + "/content";
export const guidanceScope = (c: Context) => ({worldId:c.w,branchId:shortId(c.b)});
const mode = oneOf(["append","replace"]);
const quarantine = "/guidance/quarantine/:artifactId/restore";
const settings = "/cast/:actorId/settings";

async function optional<T>(read: Promise<T>) {
  try { return await read; }
  catch (error) {
    if (error instanceof ApiFault && error.code==="not_found") return;
    throw error;
  }
}

export function guidanceWrites(routes: Route[]): Write[] {
  return [{
    name:"guidance.upsert_supplement", description:"Save a branch Markdown supplement or full override. Agent effort is locked.",
    schema:obj({path:label,content:str(),mode,expectedRevision:opt(id)}),
    async prepare(c,args) {
      const path = String(args.path);
      if (!safePath(path) || !path.endsWith(".md")) invalid("Choose a Markdown guidance file.");
      const target = {...guidanceScope(c),layer:"branch" as const,path};
      const prior = await optional(readScopedFile(c,target));
      if (prior?.nextOffset!=null) invalid("Open this long override in the Workshop to review its full contents.");
      if (args.expectedRevision && prior?.revision!==args.expectedRevision) conflict();
      const input = {...target,content:args.content,mode:args.mode,off:false,...prior && {expectedRevision:prior.revision}};
      const before = prior && {content:prior.content,mode:prior.mode,off:prior.off,revision:prior.revision,byteSize:prior.byteSize};
      return change((args.mode==="append" ? "Save a supplement to " : "Replace the effective text of ")+path+".",
        path,before ?? "No branch override",args,checked(routes,c,content,input,"PUT"),
        result=>({path:content,method:prior ? "PUT":"DELETE",
          body:{...target,expectedRevision:result.revision,...prior && {mode:prior.mode,off:prior.off,content:prior.content}}}));
    },
  },{
    name:"guidance.restore_quarantined", description:"Restore archived guidance in its original branch with an explicit composition mode.",
    schema:fields(schemaFor(routes,branch+quarantine,"POST",obj({mode})),{artifactId:id,mode}),
    async prepare(c,{artifactId,...input}) {
      const [row] = await c.sql`select rel_path,content,off_flag,mode,quarantine_reason,md5(content) revision from rpe_v5.rpe_guidance_artifact
        where artifact_id=${String(artifactId)} and world_id=${c.w} and branch_id=${c.b}
        and layer='branch' and not deleted limit 1`;
      if (!row) missing();
      protectEffort([row.rel_path,row.content]);
      if (!row.off_flag || row.quarantine_reason!=="legacy_v3_tool_override" || !safePath(row.rel_path) || !row.rel_path.endsWith(".md")) denied();
      const after = {mode:input.mode,content:row.content};
      const apply = checked(routes,c,branch+quarantine,input,"POST",{artifactId:String(artifactId)});
      return change("Restore "+row.rel_path+" as "+(input.mode==="append" ? "a supplement." : "a full override."),
        row.rel_path,"Archived",after,apply,result=>{
          const expectedRevision = result.revision ?? row.revision;
          return {path:content,method:"PUT",body:{...guidanceScope(c),layer:"branch",path:row.rel_path,
            off:true,mode:row.mode,expectedRevision}};
        });
    },
  }];
}

export function castWrites(routes: Route[], color: boolean, desk: boolean): Write[] {
  const writes: Write[] = [];
  if (color) writes.push({
    name:"cast_mind.set_speaker_color", description:"Change only a character’s spoken dialogue color.",
    schema:obj({...revision,actorId:id,speakerColorOklch:label}),
    async prepare(c,{actorId,speakerColorOklch},h) {
      const params = {actorId:String(actorId)};
      const old = await optional(usingRoute(routes,c,settings,{asOfStateSeq:h.at},"GET",params));
      const actor = await readState(c.sql,h.cut,params.actorId);
      if (actor?.kind!=="person") missing();
      const previous = old?.speakerColorOklch ?? actor.speakerColor;
      return change("Change the speaker color for "+actor.canonicalName+".","Speaker color",previous,speakerColorOklch,
        checked(routes,c,branch+settings,{expectedHeadSeq:h.n,realityId:h.r,speakerColorOklch},"PATCH",params),
        (_,n)=>previous ? inverse(c,"/cast/"+actorId+"/settings","PATCH",
          {expectedHeadSeq:n,realityId:h.r,speakerColorOklch:previous}) : undefined);
    },
  });
  if (desk) writes.push({
    name:"cast_mind.upsert_desk_note",description:"Create or replace a private desk note.",
    schema:obj({...revision,actorId:id,docPath:label,contentMd:str()}),
    async prepare(c,{actorId,docPath,contentMd},h) {
      const params = {actorId:String(actorId),docPath:String(docPath)};
      if (!safePath(params.docPath) || params.docPath==="migration/v4.json") invalid();
      const apply = checked(routes,c,branch+"/cast/:actorId/desk/*",
        {expectedHeadSeq:h.n,realityId:h.r,contentMd},"PUT",params);
      const old = await readPrivateDeskDoc(c.sql,{...ref(c),...params,asOfStateSeq:h.at,
        callerPrincipal:{...c.viewer,branchId:c.b},veilState:c.viewer.veilPolicy});
      const suffix = "/cast/"+actorId+"/desk/"+params.docPath.split("/").map(encodeURIComponent).join("/");
      return change("Save "+docPath+" on the private desk of "+actorId+".","Desk note",old?.contentMd,contentMd,apply,
        (_,n)=>inverse(c,suffix,old ? "PUT":"DELETE",{expectedHeadSeq:n,realityId:h.r,...old && {contentMd:old.contentMd}}));
    },
  });
  return writes;
}
