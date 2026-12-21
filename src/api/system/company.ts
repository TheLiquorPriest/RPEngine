// CORE §§6.3, 7.1, 11.1 and API §11. Use the installed seat matrix and Pi's
// monotone prompt compiler for profiles, like-unit counts and prefix diagnostics.
import { join } from "node:path";
import { createHash } from "node:crypto";
import { arr, bool, compile, int, map, num, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { compileZonedPrompt, diffPromptZoneBreakdowns, tokens, type PromptZoneBlock } from "rp-harness";
import type { TransactionSql } from "postgres";
import { BoundedLru } from "../../supervisor";
import { SEAT_EPISTEMIC_MATRIX } from "../../pipeline/seats";
import { branch, empty, id, invalid, key, label, one, page, slice, wire, type Context, type Route } from "../server/wire";
import { opsRoute } from "./schema";
import { readScopedFile, readBranchArtifact, writeBranchArtifact } from "./files";

const roles = Object.entries(SEAT_EPISTEMIC_MATRIX).map(([name,seat])=>({
  name,seat,role:name==="Principal Character" ? "character" : name.toLowerCase().replaceAll(" ","-"),
}));
function roleName(value:string) {
  const slug = value.toLowerCase().replace(/[ _]/g,"-");
  return roles.find(r=>r.role===slug || r.name.toLowerCase().replaceAll(" ","-")===slug)?.role ?? invalid();
}
const bind = {connectionId:id,modelId:label,effort:id};
const binding = obj(bind);
const profile = obj({name:label,bindings:map(binding)});
const agent = obj({connectionId:opt(id),modelId:opt(label),effort:opt(id),enabled:opt(bool()),skills:opt(map(str())),
  limits:opt(map(num({minimum:0}))),sampling:opt(map(num())),roles:opt(arr(id))});
const agentDefaults = new BoundedLru<string,Promise<Awaited<ReturnType<typeof defaults>>>>({
  maxBytes:4*1024*1024,maxEntries:4,sizeOf:()=>1024*1024,
});
async function defaults(root:string) {
  return await Promise.all(roles.map(async ({role,seat,name})=>{
    const dir = join(root,".agents",role);
    const [source,tools,prompt] = await Promise.all(["agent.yml","tools.yml","system-prompt.md"].map(f=>Bun.file(join(dir,f)).text()));
    const doc = Bun.YAML.parse(source) as {tier:string;enabled:boolean;thinkingLevel:string};
    const list = (Bun.YAML.parse(tools) as {tools:string[]}).tools;
    const promptTokens = tokens(prompt.length),toolTokens = tokens(JSON.stringify(list).length);
    return {role,name,tier:doc.tier,enabled:doc.enabled,effort:doc.thinkingLevel,desk:seat.desk,
      promptTokens,toolTokens,totalTokens:promptTokens+toolTokens};
  }));
}
const agentPage=obj({cursor:page.cursor,limit:page.limit});
async function agents(c:Context,q:Static<typeof agentPage>={}) {
  const root = c.owner!.providers.workspace;
  let loaded = agentDefaults.get(root);
  if (!loaded) {
    loaded = defaults(root).catch(e=>{agentDefaults.delete(root);throw e;});
    agentDefaults.set(root,loaded);
  }
  const rows = await c.sql`select role,config,profile_id from rpe_v5.rpe_seat_model_override where role<>'salience_gate' limit ${roles.length}`;
  const model = c.owner!.providers.model;
  const items=(await loaded).filter(item=>item.role>(q.cursor ?? "")).sort((a,b)=>a.role<b.role?-1:1).map(item=>{
    const row = rows.find(r=>r.role===item.role);
    return {...item,connectionId:model?.provider,modelId:model?.modelId,...row?.config,
      profileId:row?.profile_id,layer:row ? "user_global" : "shipped"};
  });
  return slice(items,q.limit ?? 50,item=>item.role,0,"r1");
}
async function upsert(tx:TransactionSql,role:string,config:object,profileId?:string) {
  await tx`insert into rpe_v5.rpe_seat_model_override values(${role},${JSON.stringify(config)}::text::jsonb,
    ${profileId ?? null},${Date.now()}) on conflict(role) do update set
    config=rpe_seat_model_override.config||excluded.config,profile_id=excluded.profile_id,updated_at=excluded.updated_at`;
}
function expand(bindings:Record<string,Static<typeof binding>>) {
  const choices:Record<string,Static<typeof binding>> = Object.create(null);
  for (const [name,value] of Object.entries(bindings)) {
    const role = name==="principal_cast" ? "character" : name==="excavator" ? "corpus-excavator" :
      name==="default" || name==="salience_gate" ? name : roleName(name);
    if (choices[role]) invalid();
    choices[role] = value;
  }
  return roles.map(({role})=>{
    const value = choices[role] ?? choices.default ?? choices.author;
    if (!value) invalid("Choose a model for every role or supply a default.");
    return {role,value};
  });
}
async function save(c:Context,q:Static<typeof profile>) {
  expand(q.bindings);
  const profileId = c.params.profileId ?? key();
  const value = { ...q,updatedAt:Date.now() };
  const {sql} = c;
  if (c.params.profileId) {
    one(await sql`update rpe_v5.rpe_system_setting set value=${sql.json(value)}
      where scope='global' and world_id='' and branch_id='' and key=${"profile:"+profileId} returning key`);
  } else {
    await sql`insert into rpe_v5.rpe_system_setting(scope,world_id,branch_id,key,value)
      values('global','','',${"profile:"+profileId},${sql.json(value)})`;
  }
  return {profileId,...value};
}
const slot = obj({id,slot:id,zone:oneOf([0,1,2,3]),content:str(),role:opt(oneOf(["system","user","developer","assistant"])),
  volatility:opt(oneOf(["static","session_stable","working_set","volatile"])),orderIndex:opt(int())});
const note = obj({scope:oneOf(["scene","chapter","branch"]),text:str()});
const studio = obj({slots:arr(slot)});
const preview = obj({seatId:opt(id),turnSeq:opt(int({minimum:0}))});
function compileProfile(slots:Static<typeof slot>[],director?:Static<typeof note>,seat="author") {
  const blocks:PromptZoneBlock[] = slots.map(s=>({...s,role:s.role ?? "system",
    volatility:s.volatility ?? (["static","session_stable","working_set","volatile"] as const)[s.zone]}));
  if (new Set(blocks.map(s=>s.id)).size!==blocks.length) invalid();
  if (director?.text && ["author","lead","narrator","gm"].includes(seat.toLowerCase())) {
    blocks.push({id:"director-note",zone:2,slot:"DIRECTOR_NOTE",volatility:"working_set",role:"system",content:director.text});
  }
  try { return compileZonedPrompt(blocks,{supportsEphemeralBreakpoints:true}); }
  catch { invalid("Move the changing block to a later zone."); }
}
function diagnostics(data:{slots:Static<typeof slot>[];previous?:Static<typeof slot>[];note?:Static<typeof note>;
  previous_note?:Static<typeof note>},seat?:string) {
  const compiled = compileProfile(data.slots,data.note,seat);
  const before = data.previous && compileProfile(data.previous,data.previous_note,seat);
  const change = before && diffPromptZoneBreakdowns(before,compiled);
  const body = (p:typeof compiled,zone:number)=>Buffer.from(p.blocks.filter(b=>b.zone===zone).map(b=>b.content).join(""));
  let firstDivergentByte:number|undefined;
  if (before && change) {
    const a = body(before,change.zone),b = body(compiled,change.zone);
    let i=0;
    while (i<a.length && i<b.length && a[i]===b[i]) i++;
    firstDivergentByte = i;
  }
  const zones = compiled.breakdown.map(z=>({...z,sha256:createHash("sha256").update(body(compiled,z.zone)).digest("hex")}));
  const repeated = before && zones.reduce((sum,z)=>sum+(z.prefixHash===before.breakdown[z.zone].prefixHash ? z.estimatedTokens : 0),0);
  return {slots:data.slots,zones,totalTokens:compiled.totalEstimatedTokens,
    unchangedPrefixRatio:repeated!=null && compiled.totalEstimatedTokens ? repeated/compiled.totalEstimatedTokens : null,
    prefixBreak:change ? {...change,firstDivergentByte} : null};
}
const studioPath = ".prompts/studio.json";
type StudioConfig = Parameters<typeof diagnostics>[0];
const storedStudio = compile(obj({slots:arr(slot),previous:opt(arr(slot)),note:opt(note),previous_note:opt(note)}));
async function promptConfig(tx: TransactionSql,w:string,b:string): Promise<StudioConfig> {
  const content = await readBranchArtifact(tx,w,b,studioPath);
  if (content == null) return {slots:[]};
  let parsed:unknown;
  try { parsed=JSON.parse(content); }
  catch { invalid("Check the saved prompt configuration."); }
  if (!storedStudio.check(parsed)) invalid("Check the saved prompt slots and director’s note.");
  return parsed;
}
async function inspect(c:Context,q:Static<typeof preview>) {
  const {sql,w,b} = c;
  const config = await sql.begin(tx=>promptConfig(tx,w,b));
  const history = await sql`select t.turn_seq,call->'breakdown' zones,call->'prefixBreak' as change,
    (call->>'cacheHitRatio')::float8 as ratio from (
      select t.turn_seq,k.provenance from rpe_v5.rpe_chronicle_turn t join rpe_v5.rpe_chronicle_take k using(world_id,branch_id,turn_seq)
      where t.world_id=${w} and t.branch_id=${b} and k.take_id=t.active_take_id and t.turn_seq<=${q.turnSeq ?? Number.MAX_SAFE_INTEGER}
      order by t.turn_seq desc limit 2) t
    cross join lateral (select value as call from jsonb_array_elements(t.provenance->'calls')
      where value->>'seatId'=${q.seatId ?? "author"} limit 1) s order by t.turn_seq desc limit 2`;
  return {...diagnostics(config,q.seatId),
    cacheHitRatio:history[0]?.ratio ?? null,turns:history.map(wire)};
}
async function edit(c:Context,data:Static<typeof studio>|Static<typeof note>) {
  const {sql,w,b} = c;
  const slots = "slots" in data;
  return sql.begin(async tx=>{
    await tx`select pg_advisory_xact_lock(hashtext(${w+":"+b}))`;
    const old = await promptConfig(tx,w,b);
    const config = slots ? {...old,previous:old.slots,previous_note:old.note,slots:data.slots} : {...old,note:data};
    const result = slots ? diagnostics(config) : config.note;
    await writeBranchArtifact(tx,w,b,studioPath,JSON.stringify(config));
    return result;
  });
}
// The bundled selectors are read through the global override. A null pair
// changes effort without erasing either half of an existing model binding.
async function shippedProfiles(c:Context) {
  const file = await readScopedFile(c,{path:"RPE-global.yml",full:true});
  const text = file.off ? await Bun.file(join(c.owner!.providers.workspace,"RPE-global.yml")).text() : file.content;
  const root = Bun.YAML.parse(text) as {profiles?:Record<string,Record<string,Static<typeof binding>>>};
  return Object.entries(root?.profiles ?? {}).map(([name,bindings])=>({
    name,bindings,profileId:"guidance:"+name,source:file.off ? "shipped":file.layer,
  }));
}
const profiles = "/profiles/:profileId";
export const companyRoutes:Route[] = [
  opsRoute("GET","/agents",agentPage,agents),
  opsRoute("PATCH","/agents/:role",agent,async (c,{roles:more,...patch})=>{
    if (!Object.keys(patch).length || !!patch.connectionId!==!!patch.modelId) invalid();
    const selected = new Set([c.params.role,...more ?? []].map(roleName));
    await c.sql.begin(async tx=>{
      for (const role of [...selected].sort()) await upsert(tx,role,patch);
    });
    return await agents(c);
  }),
  opsRoute("GET","/profiles",obj({cursor:page.cursor,limit:page.limit}),async (c,q)=>{
    const {sql} = c,limit = q.limit ?? 50;
    const rows = await sql`select substr(key,9) profile_id,value->>'name' as name,
      value->'bindings' as bindings,value->>'updatedAt' as updated_at from rpe_v5.rpe_system_setting
      where scope='global' and world_id='' and branch_id='' and key like 'profile:%'
        and key collate "C">${"profile:"+(q.cursor ?? "")} order by key collate "C" limit ${limit+1}`;
    const defaults = (await shippedProfiles(c)).filter(p=>p.profileId>(q.cursor ?? ""));
    return slice([...rows.map(wire),...defaults].sort((a,b)=>a.profileId<b.profileId?-1:1),limit,r=>r.profileId,0,"r1");
  }),
  opsRoute("POST","/profiles",profile,save),
  opsRoute("PUT",profiles,profile,save),
  opsRoute("DELETE",profiles,empty,async ({sql,params})=>sql.begin(async tx=>{
    await tx`select pg_advisory_xact_lock(7245014)`;
    await tx`update rpe_v5.rpe_seat_model_override set profile_id=null where profile_id=${params.profileId}`;
    return wire(one(await tx`delete from rpe_v5.rpe_system_setting where scope='global' and world_id='' and branch_id=''
      and key=${"profile:"+params.profileId} returning substr(key,9) profile_id`));
  })),
  opsRoute("POST",profiles+"/apply",empty,async c=>{
    const {sql,params:{profileId}} = c;
    const source = profileId.startsWith("guidance:") ? (await shippedProfiles(c)).find(p=>p.profileId===profileId) : undefined;
    return await sql.begin(async tx=>{
      await tx`select pg_advisory_xact_lock(7245014)`;
      const bindings = source?.bindings ?? one(await tx`select value->'bindings' bindings from rpe_v5.rpe_system_setting
        where scope='global' and world_id='' and branch_id='' and key=${"profile:"+profileId} limit 1 for update`).bindings;
      const seats = expand(bindings);
      if (bindings.salience_gate) seats.push({role:"salience_gate",value:bindings.salience_gate});
      for (const {role,value} of seats.sort((a,b)=>a.role.localeCompare(b.role))) {
        if (!value || !compile(id).check(value.effort)) invalid();
        const keepModel = value.modelId===null && value.connectionId===null;
        if (!keepModel && !compile(binding).check(value)) invalid();
        await upsert(tx,role,keepModel ? {effort:value.effort} : value,profileId);
      }
      return {profileId,applied:roles.length};
    });
  }),
  opsRoute("GET",branch+"/prompt-studio",preview,inspect),
  opsRoute("PUT",branch+"/prompt-studio",studio,(c,q)=>{compileProfile(q.slots);return edit(c,q);}),
  opsRoute("GET",branch+"/prompts/preview",preview,inspect),
  opsRoute("GET",branch+"/director-note",empty,async ({sql,w,b})=>{
    const row = await sql.begin(tx=>promptConfig(tx,w,b));
    return row?.note ?? {scope:"scene",text:""};
  }),
  opsRoute("PUT",branch+"/director-note",note,edit),
  opsRoute("PUT",branch+"/prompts/directors-note",note,edit),
];
