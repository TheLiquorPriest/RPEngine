// CORE §9.3 #8 and CR1.7. QuickJS code. A payday has two dates. The nominal
// one is the persistent key even when a workday rule moves the event.
export const calendarSource = String.raw`
const dayMs = 86400000;
const solarMonths = ["January","February","March","April","May","June","July","August","September","October","November","December"];
const seasons = ["Winter","Spring","Summer","Autumn"];
const weekdays = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
const phases = ["New moon","Waxing crescent","First quarter","Waxing gibbous","Full moon","Waning gibbous","Last quarter","Waning crescent"];
const mod = (n,d) => ((n % d) + d) % d;
const pad = (n,digits=2) => String(n).padStart(digits,"0");

function calendar(c, observances = []) {
  if (!c) throw Error("Calendar not configured");
  const custom = c.kind === "custom";
  if (custom && !c.months) throw Error("Custom calendars need months");
  if (!custom && (c.months || c.epochYear !== undefined || c.epochClockMs !== undefined))
    throw Error("Gregorian dates use the Gregorian months and epoch");
  const week = c.weekLength ?? c.weekdays?.length ?? 7;
  if (!week || c.weekdays && c.weekdays.length !== week || (c.epochWeekday ?? 0) >= week)
    throw Error("Week length and weekday names disagree");
  const working = c.workweekDays;
  if (working?.some(d=>d>=week) || (working?.length === 0 && c.payAdjustment && c.payAdjustment !== "none"))
    throw Error("Invalid workweek");
  const yearDays = custom ? c.months.reduce((sum,m)=>sum+m.days,0) : 0;
  const offset = ((c.offsetMinutes ?? 0) - (c.dayStartMinutes ?? 0))*60000 - (c.epochClockMs ?? 0);
  const shifts = [...c.daylightSaving ?? []].sort((a,b)=>a.fromClockMs-b.fromClockMs);
  if (shifts.some((r,i)=>r.fromClockMs>=r.toClockMs || i && shifts[i-1].toClockMs>r.fromClockMs))
    throw Error("Check daylight saving dates.");
  const clockOffset = ms => offset + (shifts.find(r=>ms>=r.fromClockMs && ms<r.toClockMs)?.offsetMinutes ?? 0)*60000;
  const dayOf = ms => Math.floor((ms + clockOffset(ms))/dayMs);
  const instant = index => {
    const estimate = index*dayMs-offset;
    return index*dayMs-clockOffset(estimate);
  };
  const festivals = c.festivals ?? [];
  const eras = [...c.eras ?? []].sort((a,b)=>b.startYear-a.startYear);
  if (new Set(eras.map(e=>e.startYear)).size !== eras.length) throw Error("Two eras start together");
  const lengths = custom ? c.months.map(m=>m.days) : [31,29,31,30,31,30,31,31,30,31,30,31];
  for (const f of festivals) {
    if (!lengths[f.month-1] || f.day>lengths[f.month-1]) throw Error("Festival outside the calendar");
  }
  const payDays = [...c.payDays ?? [1,15]].sort((a,b)=>a-b);
  const scheduleId = c.scheduleId ?? "payday_1_15";
  if (scheduleId==="calendar_day") throw Error("Choose a separate payday schedule.");
  if ((c.payCycle === "custom" && !c.payDays) || (c.payCycle === "1st_and_15th" && c.payDays)
      || payDays.some(d=>!lengths.some(n=>d<=n))) throw Error("Invalid pay cycle");

  // Compute a year's holidays once. Relative rules can cross either year boundary.
  const years = new Map(), definitions = new Map(observances.map(o=>[o.name,o]));
  function holidays(year) {
    if (years.has(year)) return years.get(year);
    const days = new Map(), visiting = new Set(), resolved = new Map();
    const lens = [...lengths];
    if (!custom && (year%4 || year%100===0 && year%400)) lens[1]=28;
    function first(month) {
      if (custom) return (year-(c.epochYear ?? 1))*yearDays + lens.slice(0,month-1).reduce((s,d)=>s+d,0);
      const d = new Date(0);
      d.setUTCFullYear(year,month-1,1);
      return d.getTime()/dayMs;
    }
    function resolve(o) {
      if (!o || visiting.has(o.name)) throw Error("Choose an existing holiday without a circular reference.");
      if (resolved.has(o.name)) return resolved.get(o.name);
      visiting.add(o.name);
      let at;
      if (o.kind==="easter") {
        if (custom) throw Error("Easter needs a Gregorian calendar.");
        const a=mod(year,19), b=Math.floor(year/100), d=mod(year,100);
        const h=mod(19*a+b-Math.floor(b/4)-Math.floor((b-Math.floor((b+8)/25)+1)/3)+15,30);
        const l=mod(32+2*mod(b,4)+2*Math.floor(d/4)-h-mod(d,4),7);
        const n=h+l-7*Math.floor((a+11*h+22*l)/451)+114;
        at=first(Math.floor(n/31))+mod(n,31);
      } else if (o.kind==="relative") at=resolve(definitions.get(o.relativeTo));
      else {
        if (!lengths[o.month-1]) throw Error("Choose a valid month.");
        const start=first(o.month), len=lens[o.month-1];
        if (o.kind==="fixed") {
          if (!o.day || o.day>lengths[o.month-1]) throw Error("Choose a valid day.");
          if (o.day<=len) at=start+o.day-1;
        } else {
          if (!o.nth || !(o.weekday>=0 && o.weekday<week)) throw Error("Choose a weekday and occurrence.");
          const weekday = i => mod(i+(c.epochWeekday ?? (custom ? 0 : 4)),week);
          const end=start+len-1;
          const match=o.nth>0 ? start+mod(o.weekday-weekday(start),week)+(o.nth-1)*week
            : end-mod(weekday(end)-o.weekday,week)+(o.nth+1)*week;
          if (match>=start && match<=end) at=match;
        }
      }
      if (at!==undefined) at+=o.offsetDays ?? 0;
      visiting.delete(o.name);
      resolved.set(o.name,at);
      return at;
    }
    for (const o of observances) {
      const at=resolve(o);
      if (at===undefined) continue;
      if (!days.has(at)) days.set(at,[]);
      days.get(at).push(o);
    }
    years.set(year,days);
    return days;
  }
  function date(dayIndex) {
    let year, month, day, monthName, season, length;
    if (custom) {
      year = (c.epochYear ?? 1) + Math.floor(dayIndex/yearDays);
      let remaining = mod(dayIndex,yearDays);
      month = 1;
      while (remaining >= lengths[month-1]) {
        remaining -= lengths[month-1];
        month++;
      }
      day = remaining+1;
      const part = c.months[month-1];
      monthName = part.name;
      season = part.season;
      length = part.days;
    } else {
      const date = new Date(dayIndex*dayMs);
      year = date.getUTCFullYear();
      month = date.getUTCMonth()+1;
      day = date.getUTCDate();
      monthName = solarMonths[month-1];
      season = seasons[Math.floor(month%12/3)];
      const leap = year%4===0 && (year%100!==0 || year%400===0);
      length = month===2 && !leap ? 28 : lengths[month-1];
    }
    if (!Number.isSafeInteger(year)) throw Error("Date outside calendar range");
    const weekdayIndex = mod(dayIndex+(c.epochWeekday ?? (custom ? 0 : 4)),week);
    const today = festivals.filter(f=>f.month===month && f.day===day);
    if (observances.length) for (const y of [year-1,year,year+1]) today.push(...holidays(y).get(dayIndex) ?? []);
    const workingDay = (working ? working.includes(weekdayIndex) : custom || weekdayIndex>0 && weekdayIndex<6)
      && !today.some(f=>f.holiday);
    const key = (year<0 ? "-" : "") + pad(Math.abs(year),4)+"-"+pad(month)+"-"+pad(day);
    return {year,month,day,length,monthName,season,weekdayIndex,workingDay,today,key};
  }

  // Find the nominal interval corresponding to (from, through]. If payment
  // moves forward, dates after the last open day still have to be paid.
  const shift = c.payAdjustment==="next_workday" ? 1 : c.payAdjustment==="previous_workday" ? -1 : 0;
  function openDay(index, direction) {
    const limit = (festivals.length+observances.length+1)*week;
    for (let i=0;i<=limit;i++,index+=direction) if (date(index).workingDay) return index;
    throw Error("Pay cycle has no reachable workday");
  }
  function cutoff(index) {
    if (!shift) return index;
    return shift===1 ? openDay(index,-1) : openDay(index+1,1)-1;
  }
  function payDate(index) {
    const paid = shift ? openDay(index,shift) : index;
    // Calendar events address schedules only. Namespace its ledger
    // key by schedule while keeping the actual (adjusted) date separate.
    const nominal = date(index).key;
    const periodKey = scheduleId === "payday_1_15" ? nominal : scheduleId+":"+nominal;
    return {periodKey, paid, dateKey:date(paid).key};
  }
  function nearest(index,direction) {
    let cursor = index;
    for (;;) {
      const m = date(cursor);
      const valid = payDays.filter(d=>d<=m.length);
      const d = direction===1 ? valid.find(d=>d>=m.day) : valid.reverse().find(d=>d<=m.day);
      if (d) return payDate(cursor+d-m.day);
      cursor += direction===1 ? m.length-m.day+1 : -m.day;
    }
  }
  function projection(ms) {
    const index = dayOf(ms);
    const {year,month,day,monthName,season,weekdayIndex,workingDay,today,key} = date(index);
    const eraRule = eras.find(e=>year>=e.startYear);
    const era = eraRule?.name ?? (custom ? "Local era" : year>0 ? "CE" : "BCE");
    const eraYear = eraRule ? year-eraRule.startYear+1 : custom || year>0 ? year : 1-year;
    const weekday = c.weekdays?.[weekdayIndex] ?? (week===7 ? weekdays[weekdayIndex] : "Day "+(weekdayIndex+1));
    const fraction = (anchor,days)=>mod((ms-anchor)/(days*dayMs),1);
    const lunarPhaseIndex = Math.floor(8*fraction(c.lunarAnchorClockMs ?? 947182440000,c.lunarCycleDays ?? 29.530588853));
    const cycles = (c.astronomicalCycles ?? []).map(a=>({name:a.name,fraction:fraction(a.anchorClockMs,a.periodDays)}));
    const last = cutoff(index), next = nearest(last+1,1);
    const activeFestivals = [...new Set(today.map(f=>f.name))];
    return { clockMs:ms,year,month,day,monthName,season,weekdayIndex,weekday,era,eraYear,workingDay,dateKey:key,
      localDate:weekday+", "+day+" "+monthName+" "+eraYear+" "+era,
      lunarPhaseIndex,lunarPhaseLabel:phases[lunarPhaseIndex],lunarMarks:lunarPhaseIndex+1,cycles,
      activeFestivals,festivalDisplay:activeFestivals.join(", ") || "None",payPeriodKey:nearest(last,-1).periodKey,
      nextPayday:next.dateKey,nextPeriodKey:next.periodKey };
  }
  function cross(entityId,from,to) {
    if (!(to>=from)) throw Error("Calendar cannot advance backwards");
    const start = dayOf(from), end = dayOf(to);
    const last = cutoff(end), events = [], periodKeys = [];
    for (let i=cutoff(start)+1;i<=last;) {
      const m = date(i), first = i-m.day+1;
      for (const d of payDays) if (d>=m.day && d<=m.length && first+d-1<=last) {
        const {periodKey,paid,dateKey} = payDate(first+d-1);
        periodKeys.push(periodKey);
        const data = {calendarEntityId:entityId, dateKey, dueClockMs:instant(paid), scheduleId};
        events.push({type:"calendar.payday",entityId,periodKey,scheduleId:data.scheduleId,data});
        for (const target of c.paydayEntityIds ?? [entityId]) {
          events.push({type:"onClockTick",entityId:target,scheduleId,periodKey,data});
        }
      }
      i = first+m.length;
    }
    for (let i=start;festivals.length && i<=end;) {
      const m = date(i), first = i-m.day+1;
      for (const f of festivals) if (f.month===m.month && f.day<=m.length) {
        for (const delta of [0,1]) {
          const boundary = first+f.day-1+delta;
          if (boundary>start && boundary<=end) events.push({type:"calendar.festival",entityId,
            periodKey:date(boundary).key,data:{name:f.name,active:delta===0,dueClockMs:instant(boundary)}});
        }
      }
      i = first+m.length;
    }
    const seen = new Set();
    if (observances.length) for (let y=date(start).year-1;y<=date(end).year+1;y++) {
      for (const [day,list] of holidays(y)) for (const o of list) for (const delta of [0,1]) {
        const boundary = day+delta;
        const key = keyFor(o.name,boundary,delta);
        if (boundary<=start || boundary>end || seen.has(key)) continue;
        seen.add(key);
        events.push({type:"calendar.festival",entityId,periodKey:date(boundary).key,
          data:{name:o.name,active:!delta,dueClockMs:instant(boundary)}});
      }
    }
    events.sort((a,b)=>a.data.dueClockMs-b.data.dueClockMs);
    return {output:{periodKeys,projection:projection(to)},emitEvents:events};
  }
  const localTime = ms => {
    const minutes = mod(Math.floor((ms+clockOffset(ms))/60000)+(c.dayStartMinutes ?? 0),1440);
    return pad(Math.floor(minutes/60))+":"+pad(minutes%60);
  };
  return {projection,cross,localTime,week,workweek:working ?? Array.from({length:week},(_,i)=>i).filter(i=>custom || i>0 && i<6),
    weekday:i=>c.weekdays?.[i] ?? (week===7 ? weekdays[i] : "Day "+(i+1)),payDays};
}

function visibility(known) {
  return {hidden:!known,lens:known ? "presumed_self" : "legal_omniscient"};
}
function publicationFields(isPublic) {
  return {...visibility(isPublic),visibility:isPublic ? "public" : "private",public:!!isPublic};
}
function normEntry(row) {
  const fields=publicationFields(row.publicVisibility);
  return {...row,...fields,publication:fields.visibility};
}
function evolveCalendar(row) {
  switch (input.tableId) {
    case "calendars": return {...row,...visibility(row.status==="observed" && !row.config)};
    case "observances": return {...row,...publicationFields(!row.hidden)};
    case "scheduled_events": return {...row,...visibility(row.hidden===false && !!row.ownerEntityId)};
    case "cultural_norm_entries": return normEntry(row);
    default: return row;
  }
}
async function system(placeId,config) {
  const list = [];
  for await (const row of records("observances",{parentRecordId:placeId})) list.push(row.data);
  return calendar(config,list);
}
async function source(placeId,optional=false) {
  const item = (await bp.get("calendars",placeId))?.data;
  if (!item && optional) return;
  if (!item?.config) throw Error("Set the local calendar first.");
  return item;
}
async function publish(placeId,name,config,engine,date) {
  const cycleSummary = date.cycles.map(c=>c.name+" "+Math.floor(100*c.fraction)+"%").join(" · ") || "None";
  const data = {placeId,name,date,cycleSummary,localTime:engine.localTime(date.clockMs)};
  await bp.put("calendars",placeId,{...data,ownerEntityId:placeId,status:"local",config,...visibility(false)});
  for (const id of config.observerEntityIds ?? []) {
    await requireEntity(id,"person");
    await bp.put("calendars",keyFor("observer",id),{...data,ownerEntityId:id,status:"observed",...visibility(true)});
  }
  await bp.put("cultural_norms",placeId,{calendarId:placeId,name,placeId,
    workweek:engine.workweek.map(engine.weekday).join(", ") || "No workdays",payCycle:engine.payDays.join(", "),
    offsetMinutes:config.offsetMinutes ?? 0,status:date.workingDay ? "working" : "rest"});
}
async function configureCalendar() {
  const {placeId,name,...rules} = args;
  const place = await requireEntity(placeId,"place");
  const prior = (await bp.get("calendars",placeId))?.data;
  const config = {...(prior?.config?.kind===rules.kind ? prior.config : {}),...rules};
  const engine = await system(placeId,config);
  const output = engine.projection(Math.max(clockMs,prior?.date.clockMs ?? clockMs));
  for (const id of prior?.config?.observerEntityIds ?? []) if (!config.observerEntityIds?.includes(id)) {
    const key = keyFor("observer",id);
    if ((await bp.get("calendars",key))?.data.placeId===placeId) await bp.tombstone("calendars",key);
  }
  await publish(placeId,name ?? prior?.name ?? place.canonicalName,config,engine,output);
  return {output,wordedSummary:output.localDate};
}
async function projectDate() {
  const output = (await bp.get("calendars",keyFor("observer",args.entityId)))?.data.date;
  if (!output) throw Error("No calendar for this observer.");
  return {output,wordedSummary:output.localDate};
}
async function addObservance() {
  const {placeId,name} = args, settings = await source(placeId);
  const output = {...args,calendarId:placeId,...publicationFields(true)};
  await bp.put("observances",keyFor(placeId,name),output);
  const engine = await system(placeId,settings.config);
  await publish(placeId,settings.name,settings.config,engine,engine.projection(settings.date.clockMs));
  return {output,wordedSummary:"Calendar updated for "+name};
}
async function recordLanguageFluency() {
  await requireEntity(args.actorEntityId,"person");
  const id=keyFor(args.actorEntityId,args.languageId);
  const prior=await bp.query("language_fluency",{filters:{uniqueKey:id},limit:1});
  await bp.put("language_fluency",prior.items[0]?.recordId ?? id,args);
  return {output:args,wordedSummary:args.languageName+" · "+args.fluencyLevel};
}
async function recordCulturalNorm() {
  await requireEntity(args.placeId,"place");
  if (args.collectiveEntityId) await requireEntity(args.collectiveEntityId,"collective");
  const output=normEntry(args);
  await bp.put("cultural_norm_entries",args.normId,output);
  return {output,wordedSummary:"Recorded "+args.title};
}
async function check_language_fluency({actorId,languageId,medium}) {
  const filters={ownerEntityId:actorId,parentRecordId:languageId};
  const row=(await bp.query("language_fluency",{filters,limit:1})).items[0]?.data;
  const fluencyLevel=row?.fluencyLevel ?? "unintelligible",literate=row?.literate ?? false;
  const canComprehend=fluencyLevel!=="unintelligible" && (medium==="spoken" || literate);
  const comprehension=!canComprehend ? "none" : ["native","fluent"].includes(fluencyLevel) ? "full" : "partial";
  return {output:{fluencyLevel,literate,canComprehend,comprehension},
    wordedSummary:canComprehend ? row.languageName+" · "+fluencyLevel : "You cannot understand this."};
}
async function check_local_etiquette({actorId,category,cursor,q}) {
  const placeId=await physicalPlace(await requireEntity(actorId,"person"));
  if (!placeId) throw Error("Choose a character at a known place.");
  const filters={placeId,statusKey:"public",...(category && {parentRecordId:category})};
  const page=await bp.query("cultural_norm_entries",{filters,cursor,q,sortBy:"sortText",limit:25});
  const entries=page.items.flatMap(({data:n})=>n.publicVisibility && n.placeId===placeId ?
    [{category:n.category,title:n.title,guidanceText:n.guidanceText}] : []);
  return {output:{entries,nextCursor:page.nextCursor},wordedSummary:"Checked local customs."};
}
async function schedule_appointment_or_reminder({actorId,name,dueClockMs,description}) {
  const observed=(await bp.get("calendars",keyFor("observer",actorId)))?.data;
  if (observed?.ownerEntityId!==actorId || observed.status!=="observed")
    throw Error("Choose a calendar you know.");
  if (dueClockMs<clockMs) throw Error("Choose an upcoming date.");
  await requireEntity(actorId,"person");
  const result=await createEvent({placeId:observed.placeId,ownerEntityId:actorId,kind:"timeDue",name,dueClockMs,description},true);
  return {...result,salienceSignals:[{actorId,emitterId:"appointment_due",text:result.output.title}]};
}
async function scheduleEvent() { return createEvent(args); }
async function createEvent(request,personal=false) {
  const {placeId,name,dueClockMs,hoursFromNow,...fields} = request;
  if ((dueClockMs===undefined)===(hoursFromNow===undefined)) throw Error("Choose one due date.");
  const settings = await source(placeId);
  const engine = await system(placeId,settings.config);
  const due = dueClockMs ?? settings.date.clockMs+Math.round(hoursFromNow*3600000);
  if (due<settings.date.clockMs) throw Error("Choose an upcoming date.");
  const eventId = keyFor(placeId,name,due);
  if (await bp.get("scheduled_events",eventId)) throw Error("Already scheduled.");
  const title = name+" · "+engine.projection(due).localDate+" "+engine.localTime(due);
  const output = {...fields,...visibility(personal),placeId,name,calendarId:placeId,eventId,dueClockMs:due,title,
    body:fields.description ?? (fields.kind==="timeDue" ? "Decision needed when due" : "Standing action"),status:"scheduled"};
  await bp.put("scheduled_events",eventId,output);
  return {output,wordedSummary:title};
}
async function advanceCalendarDate() {
  const placeId = event?.entityId ?? args.placeId;
  const settings = await source(placeId,!!event && !event.scheduleId);
  if (!settings) return {output:{advanced:false}};
  const from = settings.date.clockMs;
  const change = event ? event.data ?? {} : args;
  if (change.toClockMs!==undefined && change.days) throw Error("Choose one end date.");
  const to = change.toClockMs ?? (change.days ? from+change.days*dayMs : clockMs);
  if (event && to<from) return {output:{through:from}};
  const engine = await system(placeId,settings.config), crossed = engine.cross(placeId,from,to);
  const date = crossed.output.projection;
  await publish(placeId,settings.name,settings.config,engine,date);
  const horizonUpdates = [];
  let settled = 0;
  for await (const {recordId,data} of records("scheduled_events",{parentRecordId:placeId,statusKey:"scheduled"},{sortBy:"sortNum"})) {
    if (data.dueClockMs>to) break;
    const decision = data.kind==="timeDue";
    const next = {...data,...visibility(data.hidden===false && !!data.ownerEntityId),status:decision ? "due" : "settled",body:(decision ? "Decision due · " : "Ran · ")+data.body};
    await bp.put("scheduled_events",recordId,next);
    if (decision) horizonUpdates.push({horizonId:"agenda."+recordId,kind:"horizon",title:data.name,payload:next,dueClockMs:data.dueClockMs});
    else crossed.emitEvents.push({type:"calendar.standingRun",entityId:data.ownerEntityId ?? placeId,periodKey:recordId,data:next});
    settled++;
  }
  crossed.emitEvents.sort((a,b)=>a.data.dueClockMs-b.data.dueClockMs);
  crossed.emitEvents.push({type:"calendar.localDay",entityId:placeId,periodKey:date.dateKey,
    data:{workingDay:date.workingDay,weekday:date.weekdayIndex,localTime:engine.localTime(to)}});
  return {output:{...crossed.output,settled},emitEvents:crossed.emitEvents,horizonUpdates,wordedSummary:date.localDate+" · "+settled+" due"};
}
`;
