// CORE §16.7, API §14.2. A trial and its settlement run the same ordered
// transactional guests. The trial rolls the whole span back in one savepoint.
import type { TransactionSql } from "postgres";
import { includeAccountOwners, invokeBlueprintVerb, localCalendars, packV54, runBlueprintHooks,
  type BlueprintEvent, type BlueprintExecutor, type BlueprintMount, type BlueprintSuccess,
  type PackV54Declarations } from "../../blueprints";
import { mountsAt } from "../../blueprints/sdk/store";
import { blueprintRows } from "../../kernel/cow/projections";
import { effective, lineage, realityAt, type Cut } from "../../kernel/cow/read";
import { flightLog } from "../../kernel/log";
import { deriveDeterministicSeed } from "../../kernel/sovereignty/prng";
import { BlueprintWorkerPool } from "../../supervisor";
import { scheduledEvents, schedulesFor, writePressures } from "../blueprints";
import { problem } from "../phase-a/store";

const dayMs=86_400_000;
type Schedule=NonNullable<PackV54Declarations["periodSchedules"]>[number];
type Driver=NonNullable<PackV54Declarations["clockBoundaryDriver"]> & {blueprintId:string};
type Kind="promise"|"shortfall"|"blueprint_hinge"|"directive"|"endeavor";
interface Hinge {
  clockMs:number; atClockMs:number; formattedDate:string; kind:Kind; title:string; summary:string;
  sourceId?:string; blueprintId?:string; promiseKind?:string;
}
interface Cycle {
  blueprintId:string; packId:string; scheduleId:string; periodKey:string; clockMs:number;
  label:string; count:number; summary:string;
}
export interface SkipPreview {
  realityId:string; startClockMs:number; requestedTargetClockMs:number; throughClockMs:number;
  stoppedEarly:boolean; stoppingHinge?:Hinge; crossedCycles:Cycle[]; wordedSummary:string;
  asOfStateSeq:number; asOfTurnSeq:number;
}
interface Options {
  executor?:BlueprintExecutor; signal?:AbortSignal; mounts?:BlueprintMount[];
  takeId?:string; literaryTurnSeq?:number; pathEpoch?:number; conservationGroupId?:string;
  // Ordinary turns have a fixed literary span. Only a Skip can end early.
  fixedSpan?:boolean;
}
interface Source {
  recordId:string; entityId:string; ownerId?:string; starts?:number; ends?:number;
  stamps?:number[]; expiry?:number; next?:number; deadline?:number; interval?:number;
  steps?:number; directive?:boolean;
}
interface Period {
  mount:BlueprintMount; schedule:Schedule; source:Source; clockMs:number; periodKey:string;
  participants?:string[]; deadline?:boolean;
}
function dateLabel(clock:number) {
  const d=new Date(clock);
  return Number.isFinite(d.valueOf()) ? d.toISOString().split("T")[0] : "Day "+Math.floor(clock/dayMs);
}
function hinge(clockMs:number,kind:Kind,title:string,summary:string,sourceId?:string,blueprintId?:string):Hinge {
  return {clockMs,atClockMs:clockMs,formattedDate:dateLabel(clockMs),kind,title,summary,sourceId,blueprintId};
}

// Apply the winning revision and active literary take before selecting the
// earliest due promise. An inherited promise can have a local tombstone.
async function firstPromise(tx:TransactionSql,c:Cut,start:number,end:number):Promise<Hinge|undefined> {
  const [p]=await tx`with l as (${lineage(tx,c)})
    select p.promise_id,p.due_clock_ms,p.kind,p.public_title,p.spec_jsonb->>'summary' summary
    from l join rpe_v5.rpe_promise_ledger p on p.world_id=${c.worldId}
      and p.branch_id=l.branch_id and p.state_seq<=l.max_seq
    left join lateral (select t.active_take_id,t.path_epoch from l x join rpe_v5.rpe_chronicle_turn t
      on t.world_id=p.world_id and t.branch_id=x.branch_id and t.turn_seq=p.literary_turn_seq
      and t.committed_state_seq<=x.max_seq order by x.ord desc limit 1) t
      on t.active_take_id=p.take_id and t.path_epoch=p.path_epoch
    where (t.active_take_id is not null or p.literary_turn_seq=0 and p.take_id='editorial')
      and not p.deleted and p.reality_id=${c.realityId} and p.status in ('promised','claimed')
      and p.due_clock_ms>${start} and p.due_clock_ms<=${end}
      and not exists (select 1 from l n join rpe_v5.rpe_promise_ledger r
        on r.world_id=p.world_id and r.branch_id=n.branch_id and r.state_seq<=n.max_seq
        where r.promise_id=p.promise_id and (n.ord,r.state_seq)>(l.ord,p.state_seq))
    order by p.due_clock_ms,p.promise_id limit 1`;
  if (p) return {...hinge(Number(p.due_clock_ms),"promise",p.public_title,p.summary ?? p.public_title,p.promise_id),
    promiseKind:p.kind};
}

// Fetch just scheduling inputs. The declarations supply the record slice,
// activation paths, selectors and indexed pending/deadline clock fields.
async function* sources(tx:TransactionSql,c:Cut,m:BlueprintMount,s:Schedule,start:number,end:number) {
  const table=m.bundle!.tables?.find(t=>t.tableId===s.sourceTableId);
  const {numA,numB}=table?.indexMap ?? {};
  const records=blueprintRows(tx,c,"record",{blueprintId:m.blueprintId,componentId:s.sourceTableId});
  const target=s.entitySelector==="target";
  const id=target ? tx`p.target_entity_id` : s.entitySelector==="place" ? tx`p.place_id` : tx`p.owner_entity_id`;
  const path=(key?:string)=>key ? tx`p.data_jsonb #> ${key.split(".")}::text[]` : tx`null::jsonb`;
  const clock=(key?:string)=>tx`(${path(key)} #>> '{}')::float8`;
  const begins=clock(s.startAtField),ends=clock(s.endAtField);
  const interval=s.cadence==="interval_elapsed",closure=s.participantClosure;
  const pending=interval && numA?.endsWith("ClockMs") ? numA : undefined;
  const deadline=interval && numB?.endsWith("ClockMs") ? numB : undefined;
  const directive=!!(deadline && s.startAtField && s.endAtField);
  const crossed=(field?:string)=>field ? tx`(${clock(field)}>${start} and ${clock(field)}<=${end})` : tx`false`;
  const timed=interval && !!(pending || deadline) || s.cadence==="scheduled_timestamps";
  let cursor="";
  for (;;) {
    const rows=await tx`select p.record_id,${id} entity_id,${target ? tx`p.owner_entity_id` : tx`null::text`} owner_id,
        ${begins} starts,${ends} ends,${clock(s.expiryField)} expiry,${path(s.timestampArrayField)} stamps,
        ${clock(pending)} pending,${clock(deadline)} deadline,
        ${interval ? tx`coalesce(p.data_jsonb->'intervalMs',p.data_jsonb->'periodMs')` : tx`null::jsonb`} step,
        ${interval ? tx`p.data_jsonb->'segments'` : tx`null::jsonb`} segments,
        ${interval ? tx`p.data_jsonb->'filled'` : tx`null::jsonb`} filled
      from (${records}) p where p.record_id>${cursor} and ${id} is not null
        ${s.activeStatuses ? tx`and p.status_key=any(${[...s.activeStatuses]}::text[])` : tx``}
        ${s.excludedStatuses ? tx`and coalesce(p.status_key,'')<>all(${[...s.excludedStatuses]}::text[])` : tx``}
        ${closure?.parentFilterValue ? tx`and p.parent_record_id=${closure.parentFilterValue}` : tx``}
        ${s.startAtField ? tx`and (${begins} is null or ${begins}<=${end})` : tx``}
        ${s.endAtField ? tx`and (${ends} is null or ${ends}>${start})` : tx``}
        ${timed ? tx`and (${crossed(s.startAtField)} or ${crossed(s.endAtField)} or ${crossed(s.expiryField)}
          or ${crossed(deadline)} or ${pending ? tx`p.num_a<=${end}::float8` : tx`false`}
          ${s.timestampArrayField ? tx`or exists (select from jsonb_array_elements(${path(s.timestampArrayField)}) stamp
            where (coalesce(stamp->'atClockMs',stamp)#>>'{}')::float8>${start}
              and (coalesce(stamp->'atClockMs',stamp)#>>'{}')::float8<=${end} limit 1)` : tx``})` : tx``}
        ${target ? tx`and exists (select from (${effective(tx,c)}) e where e.entity_id=p.target_entity_id
          and not e.deleted and e.alive_or_intact)` : tx``}
      order by p.record_id limit 200`;
    for (const r of rows) {
      const stamps:number[]=[];
      for (const stamp of r.stamps ?? []) {
        const at=typeof stamp==="number" ? stamp : stamp.atClockMs;
        if (Number.isFinite(at) && at>start && at<=end) stamps.push(at);
      }
      const next=r.pending ?? (!pending && r.step && r.starts!=null ? r.starts+r.step : undefined);
      yield {recordId:r.record_id,entityId:r.entity_id,ownerId:r.owner_id,starts:r.starts,ends:r.ends,
        expiry:r.expiry,stamps,next,deadline:r.deadline,interval:r.step,directive,
        steps:r.segments==null ? undefined : r.segments-(r.filled ?? 0)} satisfies Source;
    }
    if (rows.length<200) return;
    cursor=rows.at(-1)!.record_id;
  }
}

// Use calendar-owned nominal keys for local paydays. Unbound schedules
// advance straight from the first to the fifteenth and into the next month.
function* recordPeriods(mount:BlueprintMount,schedule:Schedule,source:Source,start:number,end:number):Generator<Period> {
  const {starts,ends,next,deadline,interval}=source;
  const inside=(at:number)=>start<at && at<=end && at>=(starts ?? -Infinity) && at<(ends ?? Infinity);
  const first=Math.max(start,starts ?? -Infinity);
  const period=(at:number,key="at-"+at)=>({mount,schedule,source,clockMs:at,periodKey:key,
    deadline:at===deadline && source.directive});
  if (schedule.cadence==="daily") {
    for (let d=Math.max(Math.floor(start/dayMs)+1,Math.ceil(first/dayMs));inside(d*dayMs);d++)
      yield period(d*dayMs,"day-"+d);
    return;
  }
  if (schedule.cadence==="payday_1_15") {
    const date=new Date(first);
    if (!Number.isFinite(date.valueOf())) throw new RangeError("Invalid calendar date");
    date.setUTCHours(0,0,0,0);
    date.setUTCDate(1);
    while (date.valueOf()<=end && date.valueOf()<(ends ?? Infinity)) {
      if (inside(date.valueOf())) yield period(date.valueOf(),dateLabel(date.valueOf()));
      if (date.getUTCDate()===1) date.setUTCDate(15);
      else date.setUTCMonth(date.getUTCMonth()+1,1);
    }
    return;
  }
  const times=new Set<number>();
  for (const at of [...source.stamps ?? [],source.expiry,starts,deadline]) if (at!=null && inside(at)) times.add(at);
  // A directive's close is a lifecycle transition. Payment windows are
  // strictly half open and never generate a charge at their close.
  if (source.directive && ends!=null && ends>start && ends<=end) times.add(ends);
  if (schedule.cadence==="hourly" && Math.floor(start/3600000)<Math.floor(end/3600000) && inside(end)) times.add(end);
  if (schedule.cadence==="interval_elapsed" && next==null && !times.size && inside(end) &&
      !source.directive && !interval && deadline==null) times.add(end);
  const fixed=[...times].sort((a,b)=>a-b);
  let i=0;
  if (next!=null) {
    const stride=interval ?? Infinity;
    if (interval!=null && (!Number.isSafeInteger(stride) || stride<=0)) throw new RangeError("Invalid schedule interval");
    const k=Number.isFinite(stride) ? Math.max(0,Math.floor((start-next)/stride)+1,Math.ceil((first-next)/stride)) : 0;
    for (let n=k;n<(source.steps ?? Infinity);n++) {
      const at=n===0 ? next : next+n*stride;
      if (!inside(at)) break;
      while (i<fixed.length && fixed[i]<at) yield period(fixed[i++]);
      if (fixed[i]===at) i++;
      yield period(at);
    }
  }
  for (;i<fixed.length;i++) yield period(fixed[i]);
}

function* localDays(mount:BlueprintMount,schedule:Schedule,source:Source,participants:string[],
  fromDay:number,toDay:number,shift:number,shifts:{fromClockMs:number;toClockMs:number;offsetMinutes:number}[],
  start:number,end:number):Generator<Period> {
  for (let d=fromDay+1;d<=toDay;d++) {
    const estimate=d*dayMs-shift;
    const dst=shifts.find(r=>estimate>=r.fromClockMs && estimate<r.toClockMs);
    const clockMs=estimate-(dst?.offsetMinutes ?? 0)*60000;
    if (clockMs>start && clockMs<=end) yield {mount,schedule,source,participants,clockMs,periodKey:"day-"+d};
  }
}

// Merge lazy streams. The merge depth depends only on the mounted sources,
// never on the length of the skip. A hinge abandons unvisited suffixes.
function* merge(a:Generator<Period>,b:Generator<Period>):Generator<Period> {
  let x=a.next(),y=b.next();
  while (!x.done && !y.done) {
    if (x.value.clockMs<=y.value.clockMs) { yield x.value; x=a.next(); }
    else { yield y.value; y=b.next(); }
  }
  if (!x.done) { yield x.value; yield* a; }
  if (!y.done) { yield y.value; yield* b; }
}

function calendarSchedule(m:BlueprintMount,driver:Driver):Schedule|undefined {
  const declared=packV54(m.bundle).periodSchedules?.some(s=>s.scheduleId===driver.scheduleId);
  if (declared) return schedulesFor(m,false).find(s=>s.scheduleId===driver.scheduleId);
  // A standalone boundary driver may declare only its own calendar hook.
  const levels={off:0,narrative:1,detailed:2,simulation:3};
  const hook=m.bundle?.hooks.find(h=>h.scheduleId===driver.scheduleId && h.hookClass!=="advisory" &&
    !m.pausedHooks.includes(h.hookId) && levels[m.granularity]>=levels[h.minGranularity]);
  if (!hook || hook.event!=="onPeriodTick" && hook.event!=="onClockTick") return;
  return {event:hook.event,cadence:"daily",sourceTableId:driver.calendarTableId,
    entitySelector:"place",scheduleId:driver.scheduleId};
}

export async function* enumerateCrossedPeriods(tx:TransactionSql,c:Cut,mounts:BlueprintMount[],start:number,end:number) {
  if (end<=start) return;
  const streams:Generator<Period>[]=[],localPayees=new Set<string>();
  const dayCrossed=Math.floor(start/dayMs)!==Math.floor(end/dayMs);
  const calendars=await localCalendars(tx,c,start,end,201,[],mounts,dayCrossed);
  if (calendars.length>200) throw new RangeError("Too many local calendars for one settlement");
  for (const row of calendars) {
    const driver:Driver=row.driver,entityId:string=row.entityId;
    const m=mounts.find(item=>item.blueprintId===driver.blueprintId)!;
    const s=calendarSchedule(m,driver);
    if (!s) continue;
    const participants=driver.participantListFields.flatMap(field=>row.config[field] ?? []);
    if (driver.participantListFields.includes("paydayEntityIds"))
      for (const id of row.config.paydayEntityIds ?? [entityId]) localPayees.add(id);
    streams.push(localDays(m,s,{entityId,recordId:entityId},participants,row.fromDay,row.toDay,row.shift,
      row.config.daylightSaving ?? [],start,end));
  }
  for (const m of mounts) for (const s of schedulesFor(m,false)) {
    if (s.scheduleId===packV54(m.bundle).clockBoundaryDriver?.scheduleId) continue;
    if (!dayCrossed && (s.cadence==="daily" || s.cadence==="payday_1_15")) continue;
    for await (const source of sources(tx,c,m,s,start,end)) {
      if (s.cadence==="payday_1_15" && localPayees.has(source.entityId)) continue;
      streams.push(recordPeriods(m,s,source,start,end));
    }
  }
  if (!streams.length) return;
  for (let width=1;width<streams.length;width*=2)
    for (let i=0;i+width<streams.length;i+=2*width) streams[i]=merge(streams[i],streams[i+width]);
  yield* streams[0];
}

function scope(c:Cut,o:Options) {
  const {worldId,branchId,realityId}=c;
  const {takeId,literaryTurnSeq,pathEpoch,signal,conservationGroupId}=o;
  return {worldId,branchId,realityId,takeId,literaryTurnSeq,pathEpoch,signal,conservationGroupId,actorSeat:"Clerk"};
}

function outputHinge(output:unknown,clock:number,blueprintId:string,sourceId?:string):Hinge|undefined {
  const value=output as Record<string,unknown>|null;
  if (Number(value?.shortfalls)>0 || value?.insufficientFunds===true || value?.defaulted===true)
    return hinge(clock,"shortfall","Payment due","A scheduled payment needs funds.",sourceId,blueprintId);
  const stop=value?.stoppingHinge ?? value?.shouldStop ?? value?.stop ??
    (sourceId!==undefined && (output===true || !!value?.kind && !!value.summary));
  if (stop!==true && (!stop || typeof stop!=="object")) return;
  const item=(stop===true ? value : stop) as Record<string,unknown>;
  const kind=item.kind==="shortfall" || item.kind==="directive" || item.kind==="endeavor" ? item.kind : "blueprint_hinge";
  return hinge(clock,kind,typeof item.title==="string" ? item.title : "Decision due",
    typeof item.summary==="string" ? item.summary : "A development needs attention.",
    typeof item.sourceId==="string" ? item.sourceId : sourceId,blueprintId);
}

async function declaredHinge(tx:TransactionSql,c:Cut,o:Options,executor:BlueprintExecutor,p:Period,
  start:number,end:number,entityIds:string[]) {
  const verb=p.schedule.stoppingHingeVerb;
  if (!verb) return;
  const {blueprintId,bundle}=p.mount;
  const definition=bundle!.verbs.find(v=>v.name===verb);
  if (!definition) throw new Error("Missing declared stopping hinge verb");
  const values={entityId:p.source.entityId,recordId:p.source.recordId,scheduleId:p.schedule.scheduleId,
    periodKey:p.periodKey,clockMs:p.clockMs,fromClockMs:start,toClockMs:p.clockMs,
    startClockMs:start,targetClockMs:end,realityId:c.realityId};
  const properties=(definition.inputSchema as {properties?:Record<string,unknown>}).properties ?? {};
  const args=Object.fromEntries(Object.entries(values).filter(([key])=>Object.hasOwn(properties,key)));
  const seed=deriveDeterministicSeed(c.branchId,0,JSON.stringify([c.realityId,blueprintId,verb,p.source.recordId,p.periodKey]));
  const result=await invokeBlueprintVerb(tx,{...scope(c,o),entityIds,blueprintId,verb,args,clockMs:p.clockMs,seed,
    audience:definition.audience,dryRun:true},executor);
  if (!result.ok) throw scheduleFault(c,result.fault);
  return outputHinge(result.output,p.clockMs,blueprintId,p.source.recordId);
}

function scheduleFault(c:Cut,fault:unknown) {
  flightLog.error({worldId:c.worldId,branchId:c.branchId,area:"turn",event:"skip.hook_failed",
    message:"A scheduled Blueprint could not finish",data:{realityId:c.realityId,fault}});
  return Object.assign(problem("blueprint_budget_fault"),{message:"A scheduled change could not finish. Check the Blueprint before trying again."});
}

// Hook results live on the receipt. Nested calendar payments can signal a
// shortfall even when the policy forgives the unpaid amount. Never infer
// this from a balance, or reconstruct the guest's integer postings here.
async function inspectCalls(tx:TransactionSql,c:Cut,result:BlueprintSuccess,clock:number,span:Span) {
  if (!result.receiptId) return;
  const [receipt]=await tx`select (select jsonb_agg(jsonb_build_object('id',b->>'blueprintId',
      'output',b#>'{envelope,output}','drift',b#>'{envelope,centDrift}'))
      from jsonb_array_elements(r.after_slice->'blueprintCalls') b) calls
    from rpe_v5.rpe_kernel_receipt r where r.receipt_id=${result.receiptId}
      and r.world_id=${c.worldId} and r.branch_id=${c.branchId} limit 1`;
  if (!receipt?.calls) throw new Error("Missing schedule receipt");
  let stop:Hinge|undefined;
  for (const {id,output,drift} of receipt.calls) {
    for (const check of [drift,output?.centDrift,output?.driftByCurrency]) {
      if (check==null) continue;
      const amounts=typeof check==="object" ? Object.values(check) : [check];
      for (const amount of amounts) {
        if (!Number.isSafeInteger(amount)) throw new TypeError("Invalid minor unit drift");
        span.centDrift+=Math.abs(amount);
      }
      if (span.centDrift) throw new Error("Unbalanced scheduled posting");
    }
    stop ??=outputHinge(output,clock,id);
  }
  return stop;
}

function cycle(blueprintId:string,scheduleId:string,periodKey:string,clockMs:number):Cycle {
  const label=scheduleId.replaceAll("_"," ").replace(/\b\w/g,v=>v.toUpperCase());
  return {blueprintId,packId:blueprintId,scheduleId,periodKey,clockMs,label,count:1,
    summary:label+" · "+dateLabel(clockMs)};
}
interface Span {
  ticks:number; centDrift:number; changed:Set<string>; cycles:Cycle[]; stop?:Hinge;
  bySchedule:Map<string,{cycle:Cycle;firstClockMs:number}>;
}
// Keep the public period key and clock together at the latest tick. Only
// the span needs the first timestamp to extend the range across sources.
function collectCycle(span:Span,blueprintId:string,scheduleId:string,periodKey:string,clock:number) {
  const key=JSON.stringify([blueprintId,scheduleId]);
  const entry=span.bySchedule.get(key);
  if (!entry) {
    const item=cycle(blueprintId,scheduleId,periodKey,clock);
    span.cycles.push(item);
    span.bySchedule.set(key,{cycle:item,firstClockMs:clock});
    return;
  }
  const existing=entry.cycle;
  existing.count++;
  entry.firstClockMs=Math.min(entry.firstClockMs,clock);
  if (clock>existing.clockMs) existing.periodKey=periodKey;
  existing.clockMs=Math.max(existing.clockMs,clock);
  existing.summary=existing.label+" · "+dateLabel(entry.firstClockMs)+" → "+dateLabel(existing.clockMs);
}
function collect(span:Span,result:BlueprintSuccess,clock:number) {
  for (const d of result.beforeAfterDiff.after.blueprints ?? []) {
    if (d.kind==="tick") {
      span.ticks++;
      span.changed.add(d.key.entity_id);
      collectCycle(span,d.key.blueprint_id,d.key.schedule_id,d.key.period_key,clock);
    } else if (d.kind==="component") span.changed.add(d.key.entity_id);
    else if (d.kind==="record" && d.value) {
      for (const id of [d.value.owner_entity_id,d.value.target_entity_id,d.value.place_id]) if (id) span.changed.add(id);
      const data=d.value.data_jsonb as Record<string,unknown>;
      if ((d.value.status_key==="ready" || d.value.status_key==="completed") &&
          typeof data?.segments==="number" && data.filled===data.segments)
        span.stop ??=hinge(clock,"endeavor","Work completed","An endeavor is ready.",d.key.record_id,d.key.blueprint_id);
    }
  }
}

async function applyPeriod(tx:TransactionSql,c:Cut,o:Options,executor:BlueprintExecutor,mounts:BlueprintMount[],
  span:Span,group:Period[],from:number,start:number,end:number) {
  const p=group[0],{clockMs,periodKey,schedule,source}=p,{blueprintId}=p.mount;
  const {entityId}=source,{scheduleId}=schedule;
  const ids=new Set([entityId,...p.participants ?? []]);
  for (const item of group) if (item.source.ownerId) ids.add(item.source.ownerId);
  if (schedule.entitySelector==="place") {
    const occupants=await tx`select entity_id from (${effective(tx,c,{kind:"person"})}) e where not deleted
      and place_id=${entityId} order by entity_id limit 201`;
    if (occupants.length>200) throw new RangeError("Too many place occupants for one settlement");
    for (const row of occupants) ids.add(row.entity_id);
  }
  await includeAccountOwners(tx,c,ids,mounts);
  const entityIds=[...ids];
  const event:BlueprintEvent={type:"onClockTick",phase:schedule.event,blueprintId,entityId,scheduleId,periodKey,
    data:{fromClockMs:from,toClockMs:clockMs,dueClockMs:clockMs,scheduleId,
      elapsedDays:schedule.cadence==="daily" ? 1 : Math.floor(clockMs/dayMs)-Math.floor(from/dayMs)}};
  // The Clerk runs at a later state sequence than the preview. Draws must
  // still belong to this exact durable period in this reality.
  const seed=deriveDeterministicSeed(c.branchId,0,JSON.stringify([c.realityId,blueprintId,scheduleId,entityId,periodKey]));
  const request={...scope(c,o),clockMs,events:[event],entityIds,seed};
  let result;
  try {
    result=await runBlueprintHooks(tx,request,executor);
  } catch (error) {
    // The blocking policy rejects its entire tick. Its inner savepoint has
    // already unwound. Other guest and database failures must abort the span.
    if (!(error instanceof Error) || !("rollbackConfirmed" in error) || !error.rollbackConfirmed ||
        !/(?:^|Error: )A scheduled payment needs funds\.(?:\n|$)/.test(error.message)) throw error;
    span.stop ??=hinge(clockMs,"shortfall","Payment due","A scheduled payment needs funds.",source.recordId,blueprintId);
    return;
  }
  if (!result.ok) throw scheduleFault(c,result.fault);
  await writePressures(tx,request,result,mounts);
  collect(span,result,clockMs);
  const stop=await inspectCalls(tx,c,result,clockMs,span);
  span.stop ??=stop;
  for (const item of group) {
    if (item.deadline) span.stop ??=hinge(clockMs,"directive","Deadline reached",
      "A directive is due.",item.source.recordId,blueprintId);
    if (item.schedule.stoppingHingeVerb)
      span.stop ??=await declaredHinge(tx,c,o,executor,item,start,end,entityIds);
  }
}

// Multiple records for one owner share one durable tick. Complete the
// entire instant, including independent postings tied with the first stop.
async function runSpan(tx:TransactionSql,c:Cut,start:number,target:number,o:Options,trial:boolean) {
  if (!Number.isFinite(start) || !Number.isFinite(target) || target<start || Math.abs(target)>Number.MAX_SAFE_INTEGER)
    throw new RangeError("Invalid skip interval");
  o.signal?.throwIfAborted();
  const reality=await realityAt(tx,c);
  if (!reality) throw problem("not_found",404);
  const span:Span={ticks:0,centDrift:0,changed:new Set(),cycles:[],bySchedule:new Map()};
  if (reality.clockRateRatio===0 || start===target) return {span,through:start};
  const due=o.fixedSpan ? undefined : await firstPromise(tx,c,start,target);
  const end=due?.clockMs ?? target;
  const mounts=o.mounts ?? (await mountsAt(tx,c)).filter(m=>m.enabled && m.bundle && m.granularity!=="off");
  await using pool=o.executor ? undefined : new BlueprintWorkerPool();
  const executor=o.executor ?? pool!;
  const last=new Map<string,number>(),groups=new Map<string,Period[]>();
  async function flush() {
    for (const [key,group] of groups) {
      o.signal?.throwIfAborted();
      await applyPeriod(tx,c,o,executor,mounts,span,group,last.get(key) ?? start,start,end);
      last.set(key,group[0].clockMs);
    }
    groups.clear();
  }
  let at=start;
  for await (const p of enumerateCrossedPeriods(tx,c,mounts,start,end)) {
    if (at!==p.clockMs) {
      await flush();
      if (span.stop && !o.fixedSpan) break;
      at=p.clockMs;
    }
    const key=JSON.stringify([p.mount.blueprintId,p.schedule.scheduleId,p.source.entityId]);
    const group=groups.get(key);
    if (group) group.push(p);
    else groups.set(key,[p]);
  }
  await flush();
  if (due && (!span.stop || due.clockMs<=span.stop.clockMs)) span.stop=due;
  const through=o.fixedSpan ? target : span.stop?.clockMs ?? end;
  if (!trial && through!==target) throw problem("head_seq_conflict",409);
  // A turn has its own post-release Castlife stage. A direct reality
  // advance must submit the same bounded advisory work at the capped cut.
  if (!trial && !o.takeId && mounts.some(m=>schedulesFor(m,true).length)) {
    const ids=new Set<string>(),events:BlueprintEvent[]=[];
    await scheduledEvents(tx,c,mounts,events,ids,start,through,c.headTurnSeq,true);
    if (events.length) {
      const request={...scope(c,o),clockMs:through,events,entityIds:[...ids]};
      const result=await runBlueprintHooks(tx,request,executor);
      if (!result.ok) throw scheduleFault(c,result.fault);
      await writePressures(tx,request,result,mounts);
      collect(span,result,through);
    }
  }
  o.signal?.throwIfAborted();
  return {span,through};
}

function report(c:Cut,start:number,target:number,through:number,span:Span,trial:boolean) {
  flightLog.info({worldId:c.worldId,branchId:c.branchId,area:"turn",event:trial ? "skip.dry_run" : "skip.committed",
    message:trial ? "Previewed scheduled periods" : "Settled scheduled periods",
    data:{realityId:c.realityId,startClockMs:start,requestedTargetClockMs:target,throughClockMs:through,
      stoppingHinge:span.stop?.kind,ticks:span.ticks,centDrift:span.centDrift,
      crossedCycles:span.cycles.map(({blueprintId,scheduleId,periodKey,clockMs,count})=>({blueprintId,scheduleId,periodKey,clockMs,count}))}});
}

export async function previewTimeSkip(tx:TransactionSql,c:Cut,start:number,target:number,o:Options={}):Promise<SkipPreview> {
  const {span,through}=await tx.savepoint(async sub=>{
    const result=await runSpan(sub,c,start,target,{...o,fixedSpan:false},true);
    await sub.rollback();
    return result;
  });
  report(c,start,target,through,span,true);
  const stoppedEarly=through<target;
  const days=Math.floor((through-start)/dayMs);
  const when=days>0 ? "day "+days+" ("+dateLabel(through)+")" : dateLabel(through);
  const summary=span.stop ? (stoppedEarly ? "Stops early on " : "Stops on ")+when+". "+span.stop.summary :
    stoppedEarly ? "The clock is paused." : "Time advances to "+dateLabel(through)+".";
  return {realityId:c.realityId,startClockMs:start,requestedTargetClockMs:target,throughClockMs:through,stoppedEarly,
    stoppingHinge:span.stop,crossedCycles:span.cycles,wordedSummary:summary,asOfStateSeq:c.seq,asOfTurnSeq:c.asOfTurnSeq};
}

export async function settleTimeSkip(tx:TransactionSql,c:Cut,start:number,throughClockMs:number,o:Options={}) {
  const {span,through}=await runSpan(tx,c,start,throughClockMs,o,false);
  if (through!==throughClockMs) throw problem("head_seq_conflict",409);
  report(c,start,throughClockMs,through,span,false);
  return {ticks:span.ticks,changedEntityIds:[...span.changed],throughClockMs:through,crossedCycles:span.cycles};
}
