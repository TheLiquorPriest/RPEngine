// CORE §§6.3, 7.1, 11.1 and API §11. Use the installed seat matrix and Pi's
// monotone prompt compiler for profiles, like-unit counts and prefix diagnostics.
import { join } from "node:path";
import { createHash } from "node:crypto";
import { arr, bool, compile, int, map, num, obj, oneOf, opt, str, type Static } from "@earendil-works/pi-schema";
import { compileZonedPrompt, diffPromptZoneBreakdowns, tokens, type PromptZoneBlock } from "rp-harness";
import type { TransactionSql } from "postgres";
import { BoundedLru } from "../../supervisor";
import { SEAT_EPISTEMIC_MATRIX } from "../../pipeline/seats";
import { branch, empty, id, invalid, key, label, missing, one, page, slice, wire, type Context, type Route } from "../server/wire";
import { opsRoute } from "./schema";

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
async function agents(c:Context) {
  const root = c.owner!.providers.workspace;
  let loaded = agentDefaults.get(root);
  if (!loaded) {
    loaded = defaults(root).catch(e=>{agentDefaults.delete(root);throw e;});
    agentDefaults.set(root,loaded);
  }
  const rows = await c.sql`select role,config,profile_id from rpe_v5.rpe_system_agent_config where role<>'salience_gate' limit ${roles.length}`;
  const model = c.owner!.providers.model;
  return {items:(await loaded).map(item=>{
    const row = rows.find(r=>r.role===item.role);
    return {...item,connectionId:model?.provider,modelId:model?.modelId,...row?.config,
      profileId:row?.profile_id,layer:row ? "user_global" : "shipped"};
  })};
}
async function upsert(tx:TransactionSql,role:string,config:object,profileId?:string) {
  await tx`insert into rpe_v5.rpe_system_agent_config values(${role},${JSON.stringify(config)}::text::jsonb,
    ${profileId ?? null},${Date.now()}) on conflict(role) do update set
    config=rpe_system_agent_config.config||excluded.config,profile_id=excluded.profile_id,updated_at=excluded.updated_at`;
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
  const json = JSON.stringify(q.bindings);
  return wire(one(c.params.profileId ?
    await c.sql`update rpe_v5.rpe_system_profile set name=${q.name},bindings=${json}::text::jsonb,updated_at=${Date.now()}
      where profile_id=${c.params.profileId} returning *` :
    await c.sql`insert into rpe_v5.rpe_system_profile values(${key()},${q.name},${json}::text::jsonb,${Date.now()}) returning *`));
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
async function inspect(c:Context,q:Static<typeof preview>) {
  const {sql,w,b} = c;
  const [config] = await sql`select p.* from rpe_v5.rpe_branch h left join rpe_v5.rpe_system_prompt_config p using(world_id,branch_id)
    where h.world_id=${w} and h.branch_id=${b} limit 1`;
  if (!config) missing();
  const history = await sql`select t.turn_seq,call->'breakdown' zones,call->'prefixBreak' as change,
    (call->>'cacheHitRatio')::float8 as ratio from (
      select t.turn_seq,k.provenance from rpe_v5.rpe_chronicle_turn t join rpe_v5.rpe_chronicle_take k using(world_id,branch_id,turn_seq)
      where t.world_id=${w} and t.branch_id=${b} and k.take_id=t.active_take_id and t.turn_seq<=${q.turnSeq ?? Number.MAX_SAFE_INTEGER}
      order by t.turn_seq desc limit 2) t
    cross join lateral (select value as call from jsonb_array_elements(t.provenance->'calls')
      where value->>'seatId'=${q.seatId ?? "author"} limit 1) s order by t.turn_seq desc limit 2`;
  return {...diagnostics(config.slots ? {...config,slots:config.slots} : {slots:[]},q.seatId),
    cacheHitRatio:history[0]?.ratio ?? null,turns:history.map(wire)};
}
async function edit(c:Context,data:Static<typeof studio>|Static<typeof note>) {
  const {sql,w,b} = c;
  const slots = "slots" in data;
  const row = one(await sql`insert into rpe_v5.rpe_system_prompt_config(world_id,branch_id,slots,note,updated_at)
    select world_id,branch_id,${JSON.stringify(slots ? data.slots : [])}::text::jsonb,
      ${slots ? null : JSON.stringify(data)}::text::jsonb,${Date.now()} from rpe_v5.rpe_branch
      where world_id=${w} and branch_id=${b} limit 1
    on conflict(world_id,branch_id) do update set previous=rpe_system_prompt_config.slots,previous_note=rpe_system_prompt_config.note,
      ${slots ? sql`slots=excluded.slots` : sql`note=excluded.note`},updated_at=excluded.updated_at returning *`);
  return slots ? diagnostics({...row,slots:row.slots}) : row.note;
}
// The bundled selectors are read through the global override. A null pair
// changes effort without erasing either half of an existing model binding.
async function shippedProfiles(c:Context) {
  const [file] = await c.sql`select content,off from rpe_v5.rpe_system_file where layer='user_global'
    and world_id='' and branch_id='' and path='RPE-global.yml' limit 1`;
  const text = file && !file.off ? file.content : await Bun.file(join(c.owner!.providers.workspace,"RPE-global.yml")).text();
  const root = Bun.YAML.parse(text) as {profiles?:Record<string,Record<string,Static<typeof binding>>>};
  return Object.entries(root?.profiles ?? {}).map(([name,bindings])=>({
    name,bindings,profileId:"guidance:"+name,source:file && !file.off ? "user_global":"shipped",
  }));
}
const profiles = "/profiles/:profileId";
export const companyRoutes:Route[] = [
  opsRoute("GET","/agents",empty,agents),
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
    const rows = await sql`select * from rpe_v5.rpe_system_profile where profile_id collate "C">${q.cursor ?? ""}
      order by profile_id collate "C" limit ${limit+1}`;
    const defaults = (await shippedProfiles(c)).filter(p=>p.profileId>(q.cursor ?? ""));
    return slice([...rows.map(wire),...defaults].sort((a,b)=>a.profileId<b.profileId?-1:1),limit,r=>r.profileId,0,"r1");
  }),
  opsRoute("POST","/profiles",profile,save),
  opsRoute("PUT",profiles,profile,save),
  opsRoute("DELETE",profiles,empty,async ({sql,params})=>sql.begin(async tx=>{
    await tx`update rpe_v5.rpe_system_agent_config set profile_id=null where profile_id=${params.profileId}`;
    return wire(one(await tx`delete from rpe_v5.rpe_system_profile where profile_id=${params.profileId} returning profile_id`));
  })),
  opsRoute("POST",profiles+"/apply",empty,async c=>{
    const {sql,params:{profileId}} = c;
    const source = profileId.startsWith("guidance:") ? (await shippedProfiles(c)).find(p=>p.profileId===profileId) : undefined;
    return await sql.begin(async tx=>{
      await tx`select pg_advisory_xact_lock(7245014)`;
      const bindings = source?.bindings ?? one(await tx`select bindings from rpe_v5.rpe_system_profile where profile_id=${profileId} limit 1 for update`).bindings;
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
    const [row] = await sql`select note from rpe_v5.rpe_system_prompt_config where world_id=${w} and branch_id=${b} limit 1`;
    return row?.note ?? {scope:"scene",text:""};
  }),
  opsRoute("PUT",branch+"/director-note",note,edit),
  opsRoute("PUT",branch+"/prompts/directors-note",note,edit),
];
