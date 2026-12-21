// CORE 13.1, CR3.7–8 and UX 2.2. Carry human-authored material locally.
// Validate styles with the same linear engine used by Display Styles.
import { compileLinearRegex, initLinearRegexWasm } from "rp-harness/helpers";
import { json } from "../../cow/read";
import { jsonOrText, uuid, type Doc, type Scope } from "../staging";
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
    where branch_id=${c.branch} and kind='person' and (entity_id=${name} or lower(canonical_name)=lower(${name}))`;
}
export async function speakerColors(c:Scope,lumi:LumiverseReader|undefined,chat:Doc) {
  const meta=chat.metadata ?? {};
  for (const [name,value] of Object.entries(jsonOrText(meta.memory_font_colors) ?? {})) await color(c,name,String(value));
  for await (const d of source(c,lumi,"memory_font_colors",chat.userId))
    await color(c,d.entity_id ?? d.character_name ?? d.speaker ?? d.speaker_name ?? d.name ?? d.character_id,d.color ?? d.hex ?? d.font_color ?? d.color_hex);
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
  for await (const d of source(c,lumi,"personas",chat.userId)) {
    if (meta.active_persona_id && d.id!==meta.active_persona_id) continue;
    const [pc]=await tx`select entity_id from pg_temp.rpe_entity_rev where branch_id=${c.branch} and kind='person'
      and (state_json#>>'{attributes,pov}'='true' or canonical_name=${d.name ?? null} or entity_id=${d.entity_id ?? d.id})
      order by (state_json#>>'{attributes,pov}'='true') desc nulls last,state_seq desc,entity_id limit 1`;
    if (!pc) continue;
    const persona={observableIdentity:d.description ?? d.persona ?? d.content ?? "",privateBackstory:"",outlets:[]};
    await tx`update pg_temp.rpe_entity_rev set state_json=state_json||${json(tx,{...persona,personaNeedsSplit:true})}
      where branch_id=${c.branch} and entity_id=${pc.entity_id}`;
    await tx`update pg_temp.rpe_cast_seat_config set player_persona=${json(tx,persona)}
      where branch_id=${c.branch} and actor_id=${pc.entity_id}`;
    if (meta.active_persona_id) break;
  }
  if (!first) return;
  async function reference(d:Doc,kind:string) {
    const id=kind+":"+(d.id ?? uuid(d));
    await tx`insert into pg_temp.rpe_imported_reference(ref_id,world_id,source_kind,title,category,content_md,metadata_jsonb,created_at)
      values(${id},${c.world},${kind},${d.name ?? d.title ?? d.script_name ?? id},${d.category ?? ""},
        ${String(d.content ?? d.text ?? d.description ?? JSON.stringify(d))},${json(tx,d)},${c.created}) on conflict do nothing`;
  }
  for (const t of ["presets","loom_items","lumia_items"])
    for await (const d of source(c,lumi,t,chat.userId)) await reference(d,t.slice(0,-1));
  for await (const d of source(c,lumi,"regex_scripts",chat.userId)) {
    const raw=String(d.find_regex ?? d.findRegex ?? d.pattern ?? d.regex ?? ""),end=raw.lastIndexOf("/");
    const literal=raw.startsWith("/") && end>0,pattern=literal ? raw.slice(1,end):raw;
    const flags=d.flags ?? (literal ? raw.slice(end+1):"g"),replace=d.replace_string ?? d.replaceString ?? d.replacement ?? "";
    const stripper=d.owner_extension_identifier || (!replace && /(?:think|font|intent)\b/i.test(pattern) && pattern.includes("<"));
    await initLinearRegexWasm();
    const valid=compileLinearRegex(pattern,flags,replace);
    const status=stripper ? "retired_tag_stripper":d.prompt_only || d.promptOnly ? "needs_craft_migration":
      valid.ok ? "active_re2":"needs_re2_rewrite";
    if (status==="needs_re2_rewrite") await reference(d,"legacy_regex_pcre");
    const id=String(d.id ?? uuid(d));
    await tx`insert into pg_temp.rpe_display_style_rule(world_id,rule_id,label,pattern,flags,replacement_template,
      min_depth,max_depth,trim_strings,enabled,engine_status) values(${c.world},${id},${d.script_name ?? d.name ?? id},
      ${pattern},${flags},${replace},${d.min_depth ?? null},${d.max_depth ?? null},${jsonOrText(d.trim_strings) ?? []}::text[],
      ${status==="active_re2" && !d.disabled && d.enabled!==0 && d.enabled!==false},${status}) on conflict do nothing`;
  }
}
