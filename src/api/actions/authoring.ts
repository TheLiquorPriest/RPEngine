// API §§5, 11, 13, 15.5 and CORE §§15, 17.6. Share the file editor's
// revision and protected-field checks across stewardship and approval.
import { bool, int, type Static, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { readState } from "../../kernel/cow/read";
import { readPrivateDeskDoc } from "../../minds/desk";
import { safePath } from "../../guidance/artifacts";
import { readScopedFile, readScopedLayers } from "../system/files";
import { ApiFault, branch, conflict, denied, id, invalid, label, missing, page, ref, revision, shortId,
  type Context, type Route } from "../server/wire";
import { change, checked, effortDocument, EffortLocked, fields, inverse, isGuidanceDocument, protectActionEffort,
  protectEffort, schemaFor, usingRoute, type Write } from "./actions";

export const artifacts = "/guidance/artifacts";
export const content = artifacts + "/content";
export const guidanceScope = (c: Context) => ({worldId:c.w,branchId:shortId(c.b)});
export const guidanceLayer=oneOf(["branch","world","user_global","global"]);
export const layerFor=(layer:unknown):"user_global"|"world"|"branch"=>
  layer==="global" || layer==="user_global" ? "user_global" : layer==="world" ? "world" : "branch";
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

export const readGuidanceSchema=obj({path:label,layer:opt(oneOf(["shipped","effective","branch","world","user_global"])),
  includeLayers:opt(bool()),actorRole:opt(str()),offset:opt(int({minimum:0})),asOfStateSeq:page.asOfStateSeq,asOfTurnSeq:page.asOfTurnSeq});
export async function readGuidance(c:Context,{layer,includeLayers,...q}:Static<typeof readGuidanceSchema>) {
  if (!isGuidanceDocument(q.path)) invalid("Choose a guidance file.");
  const ask={...q,...guidanceScope(c),layer:layer==="effective" ? undefined : layer};
  return includeLayers ? readScopedLayers(c,ask) : readScopedFile(c,ask,true);
}

// A restore resolves its protected path and content indirectly. Check them
// before a trial, then verify them again while holding the artifact lock.
export async function quarantined(c:Context,artifactId:string,lock:boolean) {
  const {sql}=c;
  const [row]=await sql`select artifact_id,layer,rel_path,content,off_flag,mode,quarantine_reason,quarantined_at,
    md5(content) revision from rpe_v5.rpe_guidance_artifact
    where artifact_id=${artifactId} and (layer,world_id,branch_id) in
      (('global','',''),('world',${c.w},''),('branch',${c.w},${c.b})) and not deleted limit 1 ${lock ? sql`for update` : sql``}`;
  if (!row) missing();
  if (effortDocument(row.rel_path)) throw new EffortLocked();
  protectEffort([row.rel_path,row.content]);
  if (!row.off_flag || row.quarantine_reason!=="legacy_v3_tool_override" || !safePath(row.rel_path) || !row.rel_path.endsWith(".md")) denied();
  return row;
}

export function guidanceWrites(routes: Route[]): Write[] {
  return [{
    name:"guidance.delete_override", description:"Remove an override and inherit guidance without changing effort.",
    schema:obj({path:label,layer:opt(guidanceLayer),expectedRevision:opt(id)}),
    async prepare(c,args) {
      protectActionEffort("guidance.delete_override",args);
      const path=String(args.path);
      if (!isGuidanceDocument(path)) invalid("Choose a guidance override.");
      const target={...guidanceScope(c),layer:layerFor(args.layer),path};
      const prior=await readScopedFile(c,{...target,full:true},"delete");
      if (args.expectedRevision && prior.revision!==args.expectedRevision) conflict();
      return change("Remove the override for "+path+".",path,prior,"Inherited guidance",
        checked(routes,c,content,{...target,expectedRevision:prior.revision},"DELETE"));
    },
  },{
    name:"guidance.upsert_supplement", description:"Save a Markdown or YAML supplement or full override. Agent effort is locked.",
    schema:obj({path:label,content:str(),mode,layer:opt(guidanceLayer),expectedRevision:opt(id)}),
    async prepare(c,args) {
      protectActionEffort("guidance.upsert_supplement",args);
      const path = String(args.path);
      if (!isGuidanceDocument(path)) invalid("Choose a guidance file.");
      const target = {...guidanceScope(c),layer:layerFor(args.layer),path};
      const proposed={layer:target.layer,content:String(args.content),mode:args.mode as Static<typeof mode>,off:false};
      const prior = await optional(readScopedFile(c,{...target,full:true},proposed));
      if (args.expectedRevision && prior?.revision!==args.expectedRevision) conflict();
      const input = {...target,...proposed,...prior ? {expectedRevision:prior.revision} : {expectedAbsent:true}};
      const before = prior && {content:prior.content,mode:prior.mode,off:prior.off,revision:prior.revision,byteSize:prior.byteSize};
      return change((args.mode==="append" ? "Save a supplement to " : "Replace the effective text of ")+path+".",
        path,before ?? "No override",args,checked(routes,c,content,input,"PUT"),
        result=>({path:content,method:prior ? "PUT":"DELETE",
          body:{...target,expectedRevision:result.revision,...prior && {mode:prior.mode,off:prior.off,content:prior.content}}}));
    },
  },{
    name:"guidance.restore_quarantined", description:"Restore archived guidance at its original layer with an explicit composition mode.",
    schema:fields(schemaFor(routes,branch+quarantine,"POST",obj({mode})),{artifactId:id,mode}),
    async prepare(c,{artifactId,...input}) {
      const row=await quarantined(c,String(artifactId),true);
      const after = {mode:input.mode,content:row.content};
      const apply = checked(routes,c,branch+quarantine,input,"POST",{artifactId:String(artifactId)});
      return change("Restore "+row.rel_path+" as "+(input.mode==="append" ? "a supplement." : "a full override."),
        row.rel_path,{layer:row.layer,mode:row.mode,revision:row.revision,archived:true},after,apply,
        result=>({path:content,method:"PUT",body:{...guidanceScope(c),layer:layerFor(row.layer),path:row.rel_path,
          off:true,mode:row.mode,expectedRevision:row.revision,undoRestore:{artifactId:row.artifact_id,
            quarantinedAt:Number(row.quarantined_at),restoredAt:result.restoredAt,restoredMode:result.mode}}}));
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
      return change("Save "+docPath+" on the character’s private desk.","Desk note",old?.contentMd,contentMd,apply,
        (_,n)=>inverse(c,suffix,old ? "PUT":"DELETE",{expectedHeadSeq:n,realityId:h.r,...old && {contentMd:old.contentMd}}));
    },
  });
  return writes;
}
