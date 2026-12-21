// CORE 13.1, CR3.7–8 and UX 2.2. Carry human-authored material locally.
// Validate styles with the same linear engine used by Display Styles.
import { compileLinearRegex, initLinearRegexWasm } from "rp-harness/helpers";
import { json } from "../../cow/read";
import { seat } from "../cast";
import { jsonOrText, unref, uuid, type Doc, type Scope } from "../staging";
import type { LumiverseReader } from "../lumiverse-reader";
import { source } from "./books";
import { guidance } from "./story";

function channels(hex:string) {
  return [1,3,5].map(i=>{
    const v=parseInt(hex.slice(i,i+2),16)/255;
    return v<=0.04045 ? v/12.92:((v+0.055)/1.055)**2.4;
  });
}
function luminance(hex:string) {
  const [r,g,b]=channels(hex);
  return 0.2126*r+0.7152*g+0.0722*b;
}
// The darkest light surface and lightest dark surface bound all 24 backgrounds.
// Preserve both inks because no single sRGB value can meet both inequalities.
function inks(hex:string) {
  const [r,g,b]=channels(hex);
  const l=Math.cbrt(.4122214708*r+.5363325363*g+.0514459929*b);
  const m=Math.cbrt(.2119034982*r+.6806995451*g+.1073969566*b);
  const s=Math.cbrt(.0883024619*r+.2817188376*g+.6299787005*b);
  const a=1.9779984951*l-2.428592205*m+.4505937099*s,y=.0259040371*l+.7827717662*m-.808675766*s;
  const hue=Math.atan2(y,a)*180/Math.PI,chroma=Math.hypot(a,y);
  function clamp(dark:boolean) {
    const bg=luminance(dark ? "#20283E":"#E8E2D8")+.05;
    const pass=(color:string)=>dark ? (luminance(color)+.05)/bg>=4.5:bg/(luminance(color)+.05)>=4.5;
    if (pass(hex)) return hex;
    let best=dark ? "#ffffff":"#000000",lo=0,hi=1;
    for (let i=0;i<18;i++) {
      const mid=(lo+hi)/2;
      const result=Bun.color(`oklch(${mid*100}% ${chroma} ${hue})`,"hex");
      if (!result) throw Error("Invalid speaker ink");
      const ok=pass(result);
      if (ok) best=result;
      if (ok===dark) hi=mid;
      else lo=mid;
    }
    return best;
  }
  return {light:clamp(false),dark:clamp(true),source:hex};
}
async function color(c:Scope,name:string,raw:string) {
  if (!name || !raw) return;
  const hex=Bun.color(raw,"hex");
  if (!hex) throw Error("Invalid migrated speaker color");
  const pair=inks(hex);
  await c.tx`update pg_temp.rpe_entity_rev set speaker_color=${pair.light},
    state_json=state_json||jsonb_build_object('speakerColor',${pair.light}::text,
      'attributes',coalesce(state_json->'attributes','{}')||jsonb_build_object('speakerInks',${json(c.tx,pair)}))
    where branch_id=${c.branch} and kind='person' and (entity_id=${unref(name)} or lower(canonical_name)=lower(${name})
      or entity_id=(select target from v4_redirect where branch=${c.branch} and reality=${c.reality} and id=${unref(name)}))`;
}
export async function speakerColors(c:Scope,lumi:LumiverseReader|undefined,chat:Doc) {
  const meta=chat.metadata ?? {};
  for (const [name,value] of Object.entries(jsonOrText(meta.memory_font_colors) ?? {})) await color(c,name,String(value));
  for await (const d of source(c,lumi,"memory_font_colors",chat.userId))
    await color(c,d.entity_id ?? d.character_name ?? d.speaker ?? d.speaker_name ?? d.name ?? d.character_id,d.color ?? d.hex ?? d.hex_color ?? d.font_color ?? d.color_hex);
}
async function activePersona(c:Scope,lumi:LumiverseReader|undefined,chat:Doc) {
  const active=chat.metadata?.active_persona_id;
  let setting:string|undefined;
  if (lumi) {
    const cols=lumi.columns("settings");
    for (const r of lumi.records("settings",chat.userId && cols.has("user_id") ? {user_id:chat.userId}:{},
      ["activePersonaId","active_persona_id","key","value","settings","data","settings_json"])) {
      const cfg=jsonOrText(r.settings ?? r.data ?? r.settings_json ?? r.value);
      const id=r.activePersonaId ?? r.active_persona_id ?? cfg?.activePersonaId ?? cfg?.active_persona_id ??
        (["activePersonaId","active_persona_id"].includes(r.key) ? r.value:undefined);
      if (id!=null && (setting==null || String(id)<setting)) setting=String(id).replace(/^"|"$/g,"");
    }
  }
  let selected:Doc|undefined,best=Infinity,only:Doc|undefined;
  for await (const row of source(c,lumi,"personas",chat.userId)) {
    const d={...row,...jsonOrText(row.data_json ?? row.data ?? {})};
    const rank=active!=null && String(d.id)===String(active) ? 1 : setting!=null && String(d.id)===setting ? 2 :
      d.is_default===1 || d.is_default===true ? 3:4;
    if (only && only.id!==d.id) only=undefined;
    else if (!selected) only=d;
    if (rank<best || rank===best && String(d.id)<String(selected?.id)) {
      selected=d;
      best=rank;
    }
  }
  return best<4 ? selected:only;
}

async function bindPersona(c:Scope,lumi:LumiverseReader|undefined,chat:Doc) {
  const {tx}=c,d=await activePersona(c,lumi,chat);
  const narrator=Number(d?.is_narrator ?? 0)===1 || /^narrator$/i.test(String(d?.name ?? "").trim());
  if (!d || narrator) {
    // A bare branch inherits the parent's scene and must not change the world mode.
    if (!lumi && !d && (await tx`select from pg_temp.rpe_branch where branch_id=${c.branch}
      and parent_branch_id is not null limit 1`).length) return;
    if ((await tx`select from pg_temp.rpe_entity_rev where branch_id=${c.branch} and kind='person'
      and state_json#>>'{attributes,pov}'='true' and not deleted limit 1`).length) return;
    await tx`update pg_temp.rpe_branch set story_source_mode='replies' where branch_id=${c.branch}`;
    await tx`update pg_temp.rpe_world w set default_posture_mode='book_showrun' where world_id=${c.world}
      and not exists(select from pg_temp.rpe_entity_rev where world_id=w.world_id and kind='person'
        and not deleted and state_json#>>'{attributes,pov}'='true')`;
    await tx`update pg_temp.rpe_world_opening set mode_preset='book_showrun' where world_id=${c.world}
      and exists(select from pg_temp.rpe_world where world_id=${c.world} and default_posture_mode='book_showrun')`;
    return;
  }
  await tx`update pg_temp.rpe_world set default_posture_mode='solo_play' where world_id=${c.world}`;
  await tx`update pg_temp.rpe_world_opening set mode_preset='solo_play' where world_id=${c.world} and mode_preset='book_showrun'`;
  const name=String(d.name ?? "").trim(),ref=unref(String(d.entity_id ?? d.id ?? ""));
  const [pc]=await tx`with people as (
    select e.*,case when state_json#>>'{attributes,pov}'='true' then 1
      when state_json#>>'{attributes,playing}'='user' then 2
      when e.entity_id=${ref} or e.entity_id=(select target from v4_redirect where branch=${c.branch}
        and reality=e.reality_id and id=${ref}) then 3
      when lower(e.canonical_name)=lower(${name}) or lower(e.human_handle)=lower(${name}) then 4
      when exists(select from jsonb_array_elements(case when jsonb_typeof(state_json->'aliases')='array'
        then state_json->'aliases' else '[]' end) a where lower(coalesce(a->>'alias',a->>'name',a#>>'{}'))=lower(${name})) then 5
      when lower(split_part(btrim(e.canonical_name),' ',1))=lower(${name.split(/\s+/)[0]}) then 6 end priority
    from pg_temp.rpe_entity_rev e join pg_temp.rpe_kernel_head_ptr h using(world_id,branch_id,reality_id,entity_id,state_seq)
    where e.branch_id=${c.branch} and e.kind='person' and not e.deleted
  ), ranked as (select *,count(*) over(partition by priority) matches from people)
    select entity_id,reality_id from ranked where priority<6 or (priority=6 and matches=1)
    order by priority,(reality_id=${c.reality}) desc,state_seq desc,entity_id limit 1`;
  if (!pc) {
    const people=await tx`select from pg_temp.rpe_kernel_head_ptr where branch_id=${c.branch} and kind='person' and not deleted limit 2`;
    if (people.length>=2 || !ref || !name || (await tx`select from pg_temp.rpe_branch where branch_id=${c.branch}
      and parent_branch_id is not null and ${!people.length} limit 1`).length) return;
  }
  const id=pc?.entity_id ?? ref;
  if (!(await tx`select from pg_temp.rpe_cast_seat_config where branch_id=${c.branch} and actor_id=${id} limit 1`).length)
    await seat({...c,reality:pc?.reality_id ?? c.reality},id,name || id,{},[],{});
  const persona={observableIdentity:d.description ?? d.persona ?? d.content ?? "",privateBackstory:"",outlets:[]};
  await tx`update pg_temp.rpe_entity_rev set state_json=state_json||${json(tx,{...persona,personaNeedsSplit:true})}||
      jsonb_build_object('attributes',coalesce(state_json->'attributes','{}')||'{"pov":true,"playing":"user"}'::jsonb)
    where branch_id=${c.branch} and entity_id=${id} and kind='person'`;
  await tx`update pg_temp.rpe_cast_seat_config set player_persona=${json(tx,persona)},seat_tier='principal'
    where branch_id=${c.branch} and actor_id=${id}`;
}

function readable(d:Doc,kind:string) {
  if (kind==="preset") {
    const prompts=jsonOrText(d.prompts ?? jsonOrText(d.data)?.prompts);
    if (Array.isArray(prompts)) {
      const markdown=prompts.map(p=>{
        const body=String(typeof p==="string" ? p : p?.content ?? p?.text ?? p?.prompt ?? "").trim();
        const title=p?.name ?? p?.title ?? p?.identifier;
        return body && (title ? "## "+title+"\n\n"+body:body);
      }).filter(Boolean).join("\n\n");
      if (markdown) return markdown;
    }
  }
  if (kind==="lumia_item") {
    const markdown=[d.definition,d.personality,d.behavior].filter(Boolean).join("\n\n");
    if (markdown) return markdown;
  }
  return String(d.content || d.text || d.description || JSON.stringify(d));
}
function placement(value:unknown) {
  const raw=jsonOrText(value);
  const targets:Record<string,string>={"1":"user_input","2":"assistant_output","5":"wiki","6":"reasoning",
    user:"user_input",assistant:"assistant_output",ai_output:"assistant_output",world_info:"wiki"};
  const mapped=(Array.isArray(raw) ? raw:[raw]).map(v=>String(v).toLowerCase())
    .map(k=>targets[k] ?? k).filter(k=>["prose","user_input","assistant_output","wiki","reasoning"].includes(k));
  return mapped.length ? [...new Set(mapped)]:["prose"];
}

export async function craft(c:Scope,lumi:LumiverseReader|undefined,chat:Doc,first:boolean) {
  const {tx}=c,meta=chat.metadata ?? {};
  if (chat.characterId && lumi) for (const row of lumi.records("characters",{id:chat.characterId})) {
    const d={...row,...jsonOrText(row.data ?? row.data_json ?? {})};
    if (first) {
      await guidance(c,"WORLD.md",[d.description,d.scenario].filter(Boolean).join("\n\n"),true);
      await guidance(c,"WRITING.md",[d.personality,d.mes_example,d.system_prompt].filter(Boolean).join("\n\n"),true);
      const alternates=jsonOrText(d.alternate_greetings) || [];
      const [existing]=await tx`select prose_template from pg_temp.rpe_world_opening
        where world_id=${c.world} and opening_id='default' limit 1`;
      for (const [i,prose] of [d.first_mes,...alternates].entries()) if (prose) {
        await tx`insert into pg_temp.rpe_world_opening(world_id,opening_id,label,mode_preset,prose_template,sort_order)
          values(${c.world},${i ? "greeting-"+i:existing?.prose_template && existing.prose_template!==prose ? "first-message":"default"},${d.name ?? "Opening"},'solo_play',${prose},${i})
          on conflict(world_id,opening_id) do update set prose_template=excluded.prose_template
          where rpe_world_opening.prose_template=''`;
      }
    }
    if (d.post_history_instructions) {
      await guidance(c,".prompts/closing-craft-reminder.md",d.post_history_instructions);
      await guidance(c,".prompts/studio.json",JSON.stringify({slots:[],closingCraftReminder:{roles:["narrator"]}}));
    }
  }
  await bindPersona(c,lumi,chat);
  if (typeof meta.authors_note==="string" && meta.authors_note.trim())
    await reference({id:"authors-note-"+c.branch,name:"Author’s note",category:"authors_note",content:meta.authors_note},"loom_item");
  if (!first) return;
  async function reference(d:Doc,kind:string) {
    const id=kind+":"+(d.id ?? uuid(d));
    await tx`insert into pg_temp.rpe_imported_reference(ref_id,world_id,source_kind,title,category,content_md,metadata_jsonb,created_at)
      values(${id},${c.world},${kind},${d.name ?? d.title ?? d.script_name ?? id},${d.category ?? ""},
        ${readable(d,kind)},${json(tx,d)},${c.created}) on conflict do nothing`;
  }
  for (const t of ["presets","loom_items","lumia_items"])
    for await (const d of source(c,lumi,t,chat.userId)) await reference(d,t.slice(0,-1));
  for await (const d of source(c,lumi,"regex_scripts",chat.userId)) {
    const raw=String(d.find_regex ?? d.findRegex ?? d.pattern ?? d.regex ?? ""),end=raw.lastIndexOf("/");
    const literal=raw.startsWith("/") && end>0,pattern=literal ? raw.slice(1,end):raw;
    const flags=d.flags ?? (literal ? raw.slice(end+1):"g"),replace=d.replace_string ?? d.replaceString ?? d.replacement ?? "";
    const stripper=d.owner_extension_identifier==="lumi_rp_engine" || (!replace && /(?:think|font|intent)\b/i.test(pattern) && pattern.includes("<"));
    await initLinearRegexWasm();
    const valid=compileLinearRegex(pattern,flags,replace);
    const target=jsonOrText(d.target);
    const promptOnly=d.prompt_only || d.promptOnly || (Array.isArray(target) && target.length>0 && target.every(v=>v==="prompt"));
    const status=stripper ? "retired_tag_stripper":promptOnly ? "needs_craft_migration":
      valid.ok ? "active_re2":"needs_re2_rewrite";
    if (status==="needs_re2_rewrite") await reference(d,"legacy_regex_pcre");
    if (status==="needs_craft_migration") await reference(d,"legacy_regex_prompt");
    const id=String(d.id ?? uuid(d));
    await tx`insert into pg_temp.rpe_display_style_rule(world_id,rule_id,label,pattern,flags,replacement_template,
      placement,min_depth,max_depth,trim_strings,enabled,engine_status) values(${c.world},${id},${d.script_name ?? d.name ?? id},
      ${pattern},${flags},${replace},${placement(d.placement)}::text[],${d.min_depth ?? null},${d.max_depth ?? null},${jsonOrText(d.trim_strings) ?? []}::text[],
      ${status==="active_re2" && !d.disabled && d.enabled!==0 && d.enabled!==false},${status}) on conflict do nothing`;
  }
}
