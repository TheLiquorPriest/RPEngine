// CORE 13.1, CR3.6. Project each Desk entry once and keep its original in the receipt.
import { put, receipt, scope, unref, uuid, type Doc, type Scope } from "../staging";

export function activation(secret=true) {
  return {presencePolicy:"reference_only",boundEntityIds:[],vectorSemanticEnabled:false,
    audienceLayers:secret ? ["company","gm","narrator"]:["company","gm","narrator","public_cast"]};
}
export function revision(c:Scope) {
  return {world_id:c.world,branch_id:c.branch,state_seq:c.seq,updated_at:c.created};
}
export async function guidance(c:Scope,path:string,content:string,world=false) {
  if (!content?.trim()) return;
  const branch=world ? "":c.branch;
  await c.tx`insert into pg_temp.rpe_guidance_artifact
    (artifact_id,layer,world_id,branch_id,rel_path,state_seq,mode,content,updated_at)
    values(${uuid(c.world,branch,path,c.seq)},${world ? "world":"branch"},${c.world},${branch},${path},${c.seq},
      ${path.endsWith(".json") ? "replace":"append"},${content},${c.created})
    on conflict(artifact_id) do update set content=case when ${path.endsWith(".json")} then excluded.content
      else concat_ws(E'\n\n',rpe_guidance_artifact.content,excluded.content) end`;
}
export async function proposal(c:Scope,id:string,title:string,body:string,data:Doc,status:"pending"|"accepted"|"rejected"="pending") {
  const [w]=await c.tx`select canon_rev from pg_temp.rpe_world where world_id=${c.world} limit 1`;
  await put(c.tx,"canon_proposal",{world_id:c.world,branch_id:c.branch,state_seq:c.seq,literary_turn_seq:c.turn ?? c.seq,
    proposal_id:uuid(c.branch,id),expected_canon_rev:w.canon_rev,before_slice:{},status:status==="accepted" ? "approved":status,created_at:c.created,
    after_slice:{source:data,article:{slug:id,title,markdownTemplate:body,epistemicTier:"meta_secret",nativeActivation:activation()}}},
    ["world_id","branch_id","proposal_id"]);
}
export async function storyDesk(c:Scope,kind:string,id:string,story:Doc) {
  const f=story.fields ?? story, title=String(f.title ?? story.name ?? f.label ?? f.summary ?? id);
  const body=String(f.text ?? f.body ?? f.content ?? f.description ?? f.summary ?? f.truth ?? f.prose ?? title);
  const slug="story-"+kind+"-"+id;
  // Several revisions can share a slug at the migrated head. Keep each
  // distinct source in its receipt while projecting the slug only once.
  const rid=await receipt(c,"v4.story",uuid(slug,story),{story:{...story,kind}});
  if (kind==="canon" || kind==="retcon") {
    await put(c.tx,"wiki_article",{...revision(c),slug,title,epistemic_tier:"objective_truth",markdown_template:body,
      native_activation:activation(false),retcon_fence:kind==="retcon" ? {fenceId:slug,revId:rid,
        supersededClaim:f.supersededClaim ?? f.before ?? f.why ?? title,canonicalTruth:f.canonicalTruth ?? f.text ?? body,
        effectiveTurnSeq:Number(f.turnSeq ?? story.opened ?? c.turn ?? c.seq),visibility:"public_continuity",
        entityRefs:Array.isArray(f.entityRefs) ? f.entityRefs.map((id:string)=>unref(String(id))) : f.of ? [unref(String(f.of))]:[]}:undefined},
      ["world_id","branch_id","slug","state_seq"]);
  } else if (kind==="player" || kind==="premise") {
    await guidance(c,kind==="player" ? "BOUNDARIES.md":"SHOWRUNNER_NOTES.md",body);
  } else if (kind==="record") await proposal(c,slug,title,body,story);
  else if (!(kind==="beat" && f.prose)) {
    const minutes=f.at_time ?? story.at_time;
    const due=minutes!=null && Number.isFinite(+minutes) ? Number(minutes)*60_000 : f.dueClockMs ?? f.due_clock_ms ?? f.due_ms ?? f.at_ms ?? f.timeDue ?? f.due ?? f.at;
    const at=kind==="due" && due!=null ? Number.isFinite(+due) ? +due:Date.parse(due):null;
    const date=at!=null && Number.isFinite(at) ? new Date(at).toISOString():undefined;
    const surface=kind==="due" ? "agenda":["chapter","arc","scene","beat"].includes(kind) ? "chronicle-spine":"tracks";
    await put(c.tx,"story_horizon",{...scope(c),horizon_id:slug,kind:["arc","thread","quest","mystery","motif","seed"].includes(kind) ? kind:"horizon",
      title:date ? date.slice(0,16).replace("T"," ")+" · "+title:title,due_clock_ms:date ? at:null,
      payload_jsonb:{...f,summary:body,category:kind,surface,calendarDate:date}},
      ["world_id","branch_id","reality_id","horizon_id","state_seq"]);
  }
  return rid;
}
