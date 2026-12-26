// API §§1.3, 11 and CORE §§1.2, 6.3. Index overrides by scope and key. Read
// usage directly from the Pi call receipts captured with each take by Phase A.
import { arr, bool, compile, int, map, nullable, num, obj, oneOf, opt, str, union, unknown, type Schema } from "@earendil-works/pi-schema";
import { SETTINGS, checkSettingValue } from "rp-harness/helpers";
import type { Sql } from "postgres";
import { branchKey, id, invalid, page, slice, type Context, type Route } from "../server/wire";
import { opsRoute } from "./schema";

const natural = int({minimum:0});
const positive = num({exclusiveMinimum:0});
const aliases:Record<string,string> = {"ui.reading.fontSize":"ui.reading.size","ui.reading.lineHeight":"ui.reading.leading"};
const family = (key:string)=>[key,...Object.entries(aliases).flatMap(([a,k])=>key===a ? [k] : key===k ? [a] : [])];
function setting(key:string,label:string,value:unknown,schema:Schema<unknown>,unit?:string,advice?:string) {
  return {key,label,default:value,section:key.split(".")[0],unit,advice,schema,validator:compile(schema)};
}
// Describe the editor controls with the same schema vocabulary as native settings.
// The harness still validates its own values on both read and write.
function harnessSchema(t:typeof SETTINGS[number]["takes"]):Schema {
  switch (t.type) {
    case "whole": return int({minimum:t.least,maximum:t.most});
    case "number": return num({minimum:t.least,maximum:t.most});
    case "yesNo": return bool();
    case "oneOf": return oneOf(t.values);
    case "text": return str({pattern:"\\S"});
    case "texts": return arr(str({pattern:"\\S"}));
    case "choices": return {...map(oneOf(t.values)),propertyNames:str({pattern:"\\S"})};
  }
}
const registry = [
  setting("ui.reading.font","Reading font","editorial",oneOf(["editorial","serif","ui","dyslexia"])),
  setting("ui.reading.size","Text size",16,num({minimum:13,maximum:24}),"px"),
  setting("ui.reading.leading","Line spacing",1.65,num({minimum:1.2,maximum:2.2})),
  setting("ui.reading.fontSize","Text size",16,positive,"px"),
  setting("ui.reading.lineHeight","Line spacing",1.65,positive),
  setting("ui.reading.measure","Line width",66,num({minimum:52,maximum:82}),"ch"),
  setting("ui.reading.ink","Dialogue ink","vivid",oneOf(["off","subtle","vivid"])),
  setting("ui.reading.dialogueVoice","Dialogue voice","optical",oneOf(["optical","match","humanist"])),
  setting("ui.reading.diegeticCards","Diegetic cards","styled",oneOf(["styled","plain"])),
  setting("atlas.externalTileEnabled","Enable external map tile proxy",false,bool()),
  setting("atlas.externalTileProvider","External map tile URL template","",str()),
  setting("ui.reading.mode","Reading mode","world",oneOf(["world","light","dark","system"])),
  setting("ui.reading.portraits","Show portraits",true,bool()),
  setting("ui.reading.displayStyles","Display Styles",true,bool()),
  setting("ui.reading.dialogueIntensity","Dialogue color strength",1,num({minimum:0,maximum:1})),
  setting("ui.reading.theme","Reading theme","system",oneOf(["light","dark","system"])),
  setting("ui.reading.speakerColors","Speaker colors",true,bool()),
  setting("ui.presentationRules","Display transforms",{parchment:true,redactions:true},obj({parchment:bool(),redactions:bool()})),
  setting("ui.composerSnippets","Composer snippets",[],arr(obj({id:str(),label:str(),text:str()}))),
  setting("turn.pacing","Reply pacing","reply_first_stream_early",oneOf(["reply_first_stream_early","full_table_before_release"])),
  setting("turn.autoMendOnFault","Mend interrupted turns",false,bool()),
  setting("story.from","Story source","everyone",oneOf(["everyone","replies"])),
  setting("story.newest","Newest input","normal",oneOf(["normal","directive","leave_out"])),

  setting("wiki.inlineTokenBudget","Inline canon budget",50000,natural,"tokens","Matched articles beyond this limit stay available on request. Set 0 for unlimited."),
  setting("wiki.scanDepthTurns","Recent turns to scan for canon",2,natural,"turns","How many recent turns are checked for keyword matches before the current beat."),
  setting("wiki.maxRecursionPasses","Linked-article scan passes",3,natural,"passes","How many rounds matched articles can pull in linked articles by keyword. Set 0 to disable."),
  setting("retention.keepBackups","Backups to retain",6,int({minimum:1}),"backups"),
  setting("retention.days","Keep expired sessions and older backups for",30,natural,"days"),
  ...SETTINGS.map(def=>({
    ...def,key:"rph."+def.key,label:def.name ?? def.key,section:def.key.startsWith("calls.")?"retry":"rph",
    schema:def.orNone ? nullable(harnessSchema(def.takes)) : harnessSchema(def.takes),
    validator:{check:(value:unknown)=>value!==undefined && checkSettingValue(def,value as typeof def.default).ok},
  })),
];
const byKey = Object.fromEntries(registry.map(s=>[s.key,s]));
const scope = {scope:opt(oneOf(["global","world","branch"])),worldId:opt(id),branchId:opt(id)};
type Scope = {scope?:string;worldId?:string;branchId?:string};
function address(q:Scope) {
  const scope = q.scope ?? (q.branchId ? "branch" : q.worldId ? "world" : "global");
  if (scope!=="global" && !q.worldId || scope==="branch" && !q.branchId) invalid();
  const w = scope==="global" ? "" : q.worldId!,b = scope==="branch" ? branchKey(w,q.branchId!) : "";
  return {scope,w,b};
}
export async function readSystemSettings(sql:Sql,q:Scope,keys:string[]) {
  if (keys.some(key=>key==="update.restartCommand" || !Object.hasOwn(byKey,key))) invalid("Choose a listed setting.");
  const {scope,w,b} = address(q);
  const lookup = [...new Set(keys.flatMap(family))];
  const rows = await sql`select distinct on (key) key,scope,value from rpe_v5.rpe_system_setting
    where (scope,world_id,branch_id) in (('global','',''),('world',${w},''),('branch',${w},${b}))
      and key=any(${lookup}::text[])
    order by key,case scope when 'branch' then 0 when 'world' then 1 else 2 end limit ${lookup.length}`;
  const values = Object.fromEntries(keys.map(k=>[k,byKey[k].default]));
  const sources:Record<string,string>={};
  for (const key of keys) {
    const names=family(key),priority=["branch","world","global"];
    const r=rows.filter(r=>names.includes(r.key)).sort((a,b)=>priority.indexOf(a.scope)-priority.indexOf(b.scope))[0];
    if (!r) continue;
    const value = key==="ui.reading.size" ? Math.max(13,Math.min(24,r.value)) :
      key==="ui.reading.leading" ? Math.max(1.2,Math.min(2.2,r.value)) : r.value;
    if (byKey[key].validator.check(value)) { values[key]=value; sources[key]=r.scope; }
  }
  return {scope,values,sources};
}
const yes = union([bool(),oneOf(["true","false"])]);
const get = obj({...scope,q:opt(str()),changed:opt(yes),cursor:page.cursor,limit:page.limit});
const put = obj({...scope,key:opt(str()),value:opt(unknown()),values:opt(map(unknown())),resetToDefault:opt(union([bool(),arr(str())]))});
async function search(c:Context,q:Scope & {q?:string;changed?:string|boolean;cursor?:string;limit?:number}) {
  if (q.q==="update.restartCommand") invalid("Choose a listed setting.");
  const {scope,values,sources} = await readSystemSettings(c.sql,q,Object.keys(byKey));
  const items = registry.filter(s=>!q.q || [s.key,s.label,s.section,"about" in s && s.about,"advice" in s && s.advice]
    .filter(Boolean).join(" ").toLowerCase().includes(q.q.toLowerCase()))
    .map(({validator,...s})=>({...s,value:values[s.key],source:sources[s.key] ?? "default",
      changed:JSON.stringify(values[s.key])!==JSON.stringify(s.default)}))
    .filter(s=>s.key>(q.cursor ?? "") && (String(q.changed)!=="true" || s.changed))
    .sort((a,b)=>a.key<b.key?-1:1);
  return {scope,...slice(items,q.limit ?? 50,item=>item.key,0,"r1")};
}
const range = union([natural,str({pattern:"^[0-9]+$"})]);
export const settingsRoutes:Route[] = [
  opsRoute("GET","/settings",get,search),
  opsRoute("GET","/settings/registry",get,search),
  opsRoute("GET","/settings/values",obj({...scope,keys:opt(str()),key:opt(str())}),async ({sql},q)=>{
    if (q.keys!==undefined && q.key!==undefined) invalid();
    const keys = (q.keys ?? q.key ?? "").split(",").filter(Boolean);
    if (!keys.length) invalid("Choose the settings to read.");
    return await readSystemSettings(sql,q,keys);
  }),
  opsRoute("PUT","/settings/values",put,async ({sql},q)=>{
    const {scope,w,b} = address(q);
    const pairs = q.key ? [[q.key,q.value] as const] : Object.entries(q.values ?? {});
    const resets = q.resetToDefault===true ? pairs.map(([key])=>key) : q.resetToDefault || [];
    const keys = [...new Set([...resets,...pairs.map(([key])=>key)])];
    if (!keys.length || q.key && q.values || keys.some(k=>k==="update.restartCommand" || !Object.hasOwn(byKey,k))) invalid();
    await sql.begin(async tx=>{
      for (const [key,value] of pairs) {
        if (resets.includes(key)) continue;
        if (!byKey[key].validator.check(value)) invalid();
        const alias=family(key)[1];
        if (alias) await tx`delete from rpe_v5.rpe_system_setting where scope=${scope} and world_id=${w}
          and branch_id=${b} and key=${alias}`;
        await tx`insert into rpe_v5.rpe_system_setting values(${scope},${w},${b},${key},${JSON.stringify(value)}::text::jsonb)
          on conflict(scope,world_id,branch_id,key) do update set value=excluded.value`;
      }
      if (resets.length) await tx`delete from rpe_v5.rpe_system_setting where scope=${scope} and world_id=${w}
        and branch_id=${b} and key=any(${resets.flatMap(family)}::text[])`;
    });
    return await readSystemSettings(sql,q,keys);
  }),
  opsRoute("GET","/usage",obj({worldId:opt(id),seatRole:opt(str()),connectionId:opt(str()),modelId:opt(str()),
    from:opt(range),to:opt(range),limit:page.limit,cursor:page.cursor}),async ({sql,viewer},q)=>{
    const end = Number(q.to ?? Date.now()+1),start = Number(q.from ?? end-30*86400000),limit = q.limit ?? 50;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end<=start) invalid();
    const down = viewer.veilPolicy === "down";
    const rows = await sql`with calls as (
      select to_char(to_timestamp(k.created_at/1000.0) at time zone 'UTC','YYYY-MM-DD') as day,k.world_id,
        ${down ? sql`null::text` : sql`coalesce(c->>'seatRole',c->>'seatId')`} seat,
        coalesce(c->>'connectionId',c->>'provider') conn,c->>'modelId' model,
        coalesce(c->>'transport'='acp' or c->>'driver'='acp' or c->>'provider'='antigravity',false) acp,
        c,coalesce(c->'usage',c) u
      from rpe_v5.rpe_chronicle_take k cross join lateral jsonb_array_elements(k.provenance->'calls') c
      where k.provenance ? 'calls' and k.created_at>=${start} and k.created_at<${end}
        ${q.worldId ? sql`and k.world_id=${q.worldId}` : sql``}
    ), grouped as (
      select day,world_id as "worldId",${down ? sql`` : sql`seat as "seatRole",`}conn as "connectionId",model as "modelId",
        case when acp then 'Tracked in Antigravity' else 'direct' end lane,
        count(*)::int calls,sum((c->>'weightedTokens')::float8) as "weightedTokens",
        sum(coalesce(u->>'input',u->>'inputTokens')::float8) as input,
        sum(coalesce(u->>'output',u->>'outputTokens')::float8) as output,
        sum(coalesce(u->>'cacheRead',u->>'cacheReadTokens')::float8) as "cacheRead",
        sum(coalesce(u->>'cacheWrite',u->>'cacheWriteTokens')::float8) as "cacheWrite",
        sum(coalesce(u->>'reasoning',u->>'reasoningTokens')::float8) as reasoning,
        case when not acp then sum(coalesce(c->>'costUsd',u#>>'{cost,total}',u->>'costUsd')::float8) end as "costUsd",
        avg((c->>'cacheHitRatio')::float8)*100 as "cacheHitPercent",
        jsonb_build_array(
          avg((c#>>'{breakdown,0,cacheHitRatio}')::float8)*100,
          avg((c#>>'{breakdown,1,cacheHitRatio}')::float8)*100,
          avg((c#>>'{breakdown,2,cacheHitRatio}')::float8)*100,
          avg((c#>>'{breakdown,3,cacheHitRatio}')::float8)*100) as "zoneCacheHitPercent",
        jsonb_build_array(
          sum((c#>>'{breakdown,0,estimatedTokens}')::float8),
          sum((c#>>'{breakdown,1,estimatedTokens}')::float8),
          sum((c#>>'{breakdown,2,estimatedTokens}')::float8),
          sum((c#>>'{breakdown,3,estimatedTokens}')::float8)) as "zoneEstimatedTokens",
        count(*) filter(where c->>'source'='providerBilled')::int as "billedCalls",
        count(*) filter(where c->>'source'='estimated')::int as "estimatedCalls",
        jsonb_build_array(day,world_id,seat,conn,model,acp)::text as position
      from calls where true
        ${!down && q.seatRole ? sql`and seat=${q.seatRole}` : sql``}
        ${q.connectionId ? sql`and conn=${q.connectionId}` : sql``}
        ${q.modelId ? sql`and model=${q.modelId}` : sql``}
      group by day,world_id,seat,conn,model,acp)
      select * from grouped ${q.cursor ? sql`where position<${q.cursor}` : sql``}
      order by position desc limit ${limit+1}`;
    return slice(rows,limit,r=>r.position,0,"r1");
  }),
];
