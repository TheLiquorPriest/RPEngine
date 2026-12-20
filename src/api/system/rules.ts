// API §§11–12, CORE §§9, 11 and UX §9.8. Local grants survive browser
// suspensions. Blueprint state and firing details come from the live branch.
import type { Sql, TransactionSql } from "postgres";
import { bool, int, map, obj, oneOf, opt, str, unknown, type Static } from "@earendil-works/pi-schema";
import { configureBlueprint, lockedCut, mountsAt, readBlueprintMounts } from "../../blueprints/sdk/store";
import { ApiFault, branch, branchKey, id, invalid, key, label, missing, one, page, seq, slice, wire,
  type Context, type Route } from "../server/wire";
import { ensureSystemOpsSchema, opsRoute } from "./schema";
import { fileRequestOp } from "./files";

const kind = oneOf(["code-mode","mcp-command","acp-local-app","web-search","recovery"]);
const grant = obj({kind,fingerprint:id});
const list = {limit:page.limit,cursor:page.cursor};
const scope = {worldId:opt(id),branchId:opt(id)};
const facts = map(unknown());
const required = ()=>new ApiFault("owner_consent_required","Allow this exact configuration on the server first.");

// The server-local allow/deny commands are the sole writers of grant identities.
export async function setSystemConsent(sql:Sql,kind:Static<typeof grant>["kind"],fingerprint:string,granted:boolean) {
  await ensureSystemOpsSchema(sql);
  if (granted) await sql`insert into rpe_v5.rpe_system_consent values(${kind},${fingerprint},${Date.now()},true)
    on conflict(kind,fingerprint) do update set granted_at=excluded.granted_at,enabled=true`;
  else await sql`delete from rpe_v5.rpe_system_consent where kind=${kind} and fingerprint=${fingerprint}`;
}
export async function requireSystemConsent(sql:Sql,kind:Static<typeof grant>["kind"],fingerprint:string) {
  const [row] = await sql`select enabled from rpe_v5.rpe_system_consent
    where kind=${kind} and fingerprint=${fingerprint} limit 1`;
  if (!row?.enabled) throw required();
}

// Persist a guidance decision in the same transaction as its caller's change.
// The caller supplies the actual trigger facts and outcome, never a preview.
export async function recordSystemFiring(tx:TransactionSql,event:{ruleId:string;worldId:string;branchId:string;
  turnSeq:number;entityId?:string;triggerFacts:Record<string,unknown>;outcome:string}) {
  const [row] = await tx`insert into rpe_v5.rpe_system_firing_log
    (rule_id,world_id,branch_id,turn_seq,entity_id,trigger_facts,outcome,created_at)
    select r.rule_id,${event.worldId},${event.branchId},${event.turnSeq},${event.entityId ?? null},
      ${JSON.stringify(event.triggerFacts)}::text::jsonb,${event.outcome},${Date.now()}
    from rpe_v5.rpe_system_rule r where r.rule_id=${event.ruleId} and r.enabled
      and r.world_id in ('',${event.worldId}) and r.branch_id in ('',${event.branchId})
      and (r.fingerprint is null or exists(select 1 from rpe_v5.rpe_system_consent g
        where g.kind=r.kind and g.fingerprint=r.fingerprint and g.enabled limit 1))
    limit 1 returning firing_id`;
  if (!row) throw required();
  return row.firing_id as string;
}
const history = obj({...list,...scope,ruleId:opt(id),turnSeq:opt(seq),entityId:opt(id)});
async function firingLog({sql,w,b,params}:Context,q:Static<typeof history>) {
  if (!params.worldId) w = b = "";
  if (w && q.worldId && w!==q.worldId || b && q.branchId && b!==branchKey(w,q.branchId)) invalid();
  const world = w || q.worldId,branch = b || (q.branchId && world ? branchKey(world,q.branchId) : undefined);
  if (q.branchId && !world) invalid();
  const [time,after] = q.cursor?.split("/",2) ?? [String(Number.MAX_SAFE_INTEGER),"~"];
  if (!/^\d+$/.test(time) || !after) invalid();
  const limit = q.limit ?? 50;
  const filter = sql`created_at<=${time} ${world ? sql`and world_id=${world}` : sql``}
    ${branch ? sql`and branch_id=${branch}` : sql``} ${q.turnSeq!=null ? sql`and turn_seq=${q.turnSeq}` : sql``}`;
  const rows = await sql`with history as (
    (select created_at,'g:'||firing_id firing_id,world_id,branch_id,turn_seq,rule_id,trigger_facts,outcome,array[entity_id] entity_ids
     from rpe_v5.rpe_system_firing_log where ${filter}
      and (created_at,'g:'||firing_id)<(${time},${after})
      ${q.ruleId ? sql`and rule_id=${q.ruleId}` : sql``} ${q.entityId ? sql`and entity_id=${q.entityId}` : sql``}
     order by created_at desc,2 desc limit ${limit+1})
    union all
    (select created_at,'b:'||receipt_id||':'||n,world_id,branch_id,turn_seq,
      'hook:'||(call->>'blueprintId')||':'||(call->>'hookOrVerb'),
      jsonb_build_object('receiptId',receipt_id,'action',op_kind,'call',call-'envelope','realityId',reality_id),
      worded_summary,target_entity_ids
     from rpe_v5.rpe_kernel_receipt cross join lateral jsonb_array_elements(after_slice->'blueprintCalls') with ordinality as f(call,n)
     where after_slice ? 'blueprintCalls' and (op_kind<>'blueprint.verb' or n>1) and ${filter}
       and (created_at,'b:'||receipt_id||':'||n)<(${time},${after})
       ${q.ruleId ? sql`and 'hook:'||(call->>'blueprintId')||':'||(call->>'hookOrVerb')=${q.ruleId}` : sql``}
       ${q.entityId ? sql`and target_entity_ids @> array[${q.entityId}]::text[]` : sql``}
     order by created_at desc,2 desc limit ${limit+1}))
    select * from history order by created_at desc,firing_id desc limit ${limit+1}`;
  return slice(rows.map(wire),limit,r=>r.createdAt+"/"+r.firingId,0,"r1");
}
const patch = obj({...scope,name:opt(label),priority:opt(int()),triggerFacts:opt(facts),enabled:opt(bool()),expectedHeadSeq:opt(seq)});
async function changeRule(c:Context,q:Static<typeof patch>) {
  const {ruleId} = c.params;
  if (ruleId.startsWith("hook:")) {
    const [,blueprintId,hookId] = ruleId.split(":");
    if (!q.worldId || !q.branchId || q.enabled===undefined || q.priority!=null || q.name || q.triggerFacts) invalid();
    const input = {worldId:q.worldId,branchId:branchKey(q.worldId,q.branchId),blueprintId,
      actorSeat:c.viewer.seatId ?? "owner",signal:c.signal,expectedHeadSeq:q.expectedHeadSeq};
    return await c.sql.begin(async tx=>{
      const m = one(await mountsAt(tx,await lockedCut(tx,input),blueprintId));
      if (!m.bundle?.hooks.some(h=>h.hookId===hookId)) missing();
      const paused = new Set(m.pausedHooks);
      if (q.enabled) paused.delete(hookId);else paused.add(hookId);
      return await configureBlueprint(tx,{...input,config:{pausedHooks:[...paused]}});
    });
  }
  if (ruleId.startsWith("file:")) {
    if (q.enabled===undefined || q.name || q.priority!=null || q.triggerFacts || q.branchId && !q.worldId) invalid();
    const path = ".rules/"+ruleId.slice(5)+".md";
    const input = {worldId:q.worldId,branchId:q.branchId,path};
    const common = {root:c.owner!.providers.workspace,connectionUrl:c.connectionUrl};
    const row = await c.supervisor.dispatch(fileRequestOp,{...common,action:"read",input:{...input,full:true}},{signal:c.signal});
    if (!("content" in row) || row.content===undefined) missing();
    return await c.supervisor.dispatch(fileRequestOp,{...common,action:"write",input:{...input,content:row.content,
      layer:q.branchId?"branch":q.worldId?"world":"user_global",off:!q.enabled}},{signal:c.signal});
  }
  return wire(one(await c.sql`update rpe_v5.rpe_system_rule set enabled=coalesce(${q.enabled ?? null},enabled),
    name=coalesce(${q.name ?? null},name),priority=coalesce(${q.priority ?? null},priority),
    trigger_facts=coalesce(${q.triggerFacts ? JSON.stringify(q.triggerFacts) : null}::text::jsonb,trigger_facts),
    updated_at=${Date.now()} where rule_id=${ruleId} returning *`));
}
export const ruleRoutes:Route[] = [
  opsRoute("GET","/runtime/consents",obj({...list,kind:opt(kind)}),async ({sql},q)=>{
    const limit = q.limit ?? 50;
    const rows = await sql`select * from rpe_v5.rpe_system_consent where kind||':'||fingerprint>${q.cursor ?? ""}
      ${q.kind ? sql`and kind=${q.kind}` : sql``} order by kind,fingerprint limit ${limit+1}`;
    return slice(rows.map(wire),limit,r=>r.kind+":"+r.fingerprint,0,"r1");
  }),
  ...["POST","DELETE"].map(method=>opsRoute(method,"/runtime/consents",grant,async ({sql},q)=>{
    const [row] = await sql`update rpe_v5.rpe_system_consent set enabled=${method==="POST"}
      where kind=${q.kind} and fingerprint=${q.fingerprint} returning *`;
    if (!row) throw required();
    return wire(row);
  })),
  opsRoute("POST","/rules",obj({...scope,name:label,priority:opt(int()),enabled:opt(bool()),triggerFacts:facts,
    kind:opt(oneOf(["guidance","code-mode"])),fingerprint:opt(id)}),async ({sql},q)=>{
    if (q.branchId && !q.worldId || q.kind==="code-mode" && !q.fingerprint) invalid();
    const branch = q.branchId ? branchKey(q.worldId!,q.branchId) : "";
    return wire(one(await sql`insert into rpe_v5.rpe_system_rule values(${key()},${q.name},${q.enabled ?? true},
      ${q.priority ?? 0},${JSON.stringify(q.triggerFacts)}::text::jsonb,${q.kind ?? "guidance"},${q.worldId ?? ""},
      ${branch},${q.fingerprint ?? null},${Date.now()}) returning *`));
  }),
  opsRoute("PATCH","/rules/:ruleId",patch,changeRule),
  opsRoute("GET","/rules",obj({...scope,...list}),async (c,q)=>{
    if (q.branchId && !q.worldId) invalid();
    const {sql} = c,limit = q.limit ?? 50,w = q.worldId ?? "",b = q.branchId ? branchKey(w,q.branchId) : "";
    const [priority,after] = q.cursor?.split("/",2) ?? ["2147483647",""];
    if (!/^-?\d+$/.test(priority) || after==null) invalid();
    await c.supervisor.dispatch(fileRequestOp,{root:c.owner!.providers.workspace,connectionUrl:c.connectionUrl,
      action:"list",input:{q:".rules/",limit:1}},{signal:c.signal});
    const rows = await sql`with rules as (
      select r.rule_id,name,r.enabled,priority,trigger_facts,kind,r.world_id,r.branch_id,
        r.fingerprint is not null and not coalesce(g.enabled,false) as needs_consent
      from rpe_v5.rpe_system_rule r left join rpe_v5.rpe_system_consent g using(kind,fingerprint)
      where r.world_id in ('',${w}) and r.branch_id in ('',${b})
      union all
      (select distinct on (path) 'file:'||substring(path from 8 for length(path)-10),path,not off,0,
        jsonb_build_object('layer',layer),'guidance',world_id,branch_id,false
       from rpe_v5.rpe_system_file where path like '.rules/%.md' and world_id in ('',${w}) and branch_id in ('',${b})
       order by path,array_position(array['branch','world','user_global','shipped'],layer)))
      select * from rules where priority<${priority} or priority=${priority} and rule_id>${after}
      order by priority desc,rule_id collate "C" limit ${limit+1}`;
    const mounts = b ? await readBlueprintMounts(sql,{worldId:w,branchId:b}) : [];
    const hooks = mounts.flatMap(m=>m.bundle?.hooks.map(h=>({ruleId:"hook:"+m.blueprintId+":"+h.hookId,name:h.hookId,
      triggerFacts:{event:h.event,filter:h.eventFilter,minGranularity:h.minGranularity},kind:"blueprint",priority:h.priority,
      enabled:m.enabled && !m.pausedHooks.includes(h.hookId),worldId:w,branchId:q.branchId})) ?? []);
    const items = [...rows.map(wire),...hooks.filter(h=>h.priority<+priority || h.priority===+priority && h.ruleId>after)];
    items.sort((a,b)=>b.priority-a.priority || (a.ruleId<b.ruleId ? -1 : 1));
    return slice(items,limit,r=>r.priority+"/"+r.ruleId,0,"r1");
  }),
  opsRoute("GET","/rules/firing-log",history,firingLog),
  opsRoute("GET",branch+"/firing-log",history,firingLog),
];
