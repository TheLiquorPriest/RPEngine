// CORE §9.2 #9 and CR1.7. QuickJS code. A payday has two dates. The nominal
// one is the persistent key even when a workday rule moves the event.
export const calendarSource = String.raw`
const dayMs = 86400000;
const solarMonths = ["January","February","March","April","May","June","July","August","September","October","November","December"];
const seasons = ["Winter","Spring","Summer","Autumn"];
const weekdays = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
const phases = ["New moon","Waxing crescent","First quarter","Waxing gibbous","Full moon","Waning gibbous","Last quarter","Waning crescent"];
const mod = (n,d) => ((n % d) + d) % d;
const pad = (n,digits=2) => String(n).padStart(digits,"0");

function calendar(c) {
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
  const dayOf = ms => Math.floor((ms + offset)/dayMs);
  const festivals = c.festivals ?? [];
  const eras = [...c.eras ?? []].sort((a,b)=>b.startYear-a.startYear);
  if (new Set(eras.map(e=>e.startYear)).size !== eras.length) throw Error("Two eras start together");
  const lengths = custom ? c.months.map(m=>m.days) : [31,29,31,30,31,30,31,31,30,31,30,31];
  for (const f of festivals) {
    if (!lengths[f.month-1] || f.day>lengths[f.month-1]) throw Error("Festival outside the calendar");
  }
  const payDays = [...c.payDays ?? [1,15]].sort((a,b)=>a-b);
  const scheduleId = c.scheduleId ?? "payday_1_15";
  if ((c.payCycle === "custom" && !c.payDays) || (c.payCycle === "1st_and_15th" && c.payDays)
      || payDays.some(d=>!lengths.some(n=>d<=n))) throw Error("Invalid pay cycle");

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
    const workingDay = (working ? working.includes(weekdayIndex) : custom || weekdayIndex>0 && weekdayIndex<6)
      && !today.some(f=>f.holiday);
    const key = (year<0 ? "-" : "") + pad(Math.abs(year),4)+"-"+pad(month)+"-"+pad(day);
    return {year,month,day,length,monthName,season,weekdayIndex,workingDay,today,key};
  }

  // Find the nominal interval corresponding to (from, through]. If payment
  // moves forward, dates after the last open day still have to be paid.
  const shift = c.payAdjustment==="next_workday" ? 1 : c.payAdjustment==="previous_workday" ? -1 : 0;
  function openDay(index, direction) {
    const limit = (festivals.length+1)*week;
    for (let i=0;i<=limit;i++,index+=direction) if (date(index).workingDay) return index;
    throw Error("Pay cycle has no reachable workday");
  }
  function cutoff(index) {
    if (!shift) return index;
    return shift===1 ? openDay(index,-1) : openDay(index+1,1)-1;
  }
  function payDate(index) {
    const paid = shift ? openDay(index,shift) : index;
    // Every calendar targets the same economy hook. Namespace its ledger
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
        const data = {calendarEntityId:entityId, dateKey, dueClockMs:paid*dayMs-offset, scheduleId};
        events.push({type:"calendar.payday",entityId,periodKey,scheduleId:data.scheduleId,data});
        for (const target of c.paydayEntityIds ?? [entityId]) {
          events.push({type:"onClockTick",entityId:target,scheduleId:"payday_1_15",periodKey,data});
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
            periodKey:date(boundary).key,data:{name:f.name,active:delta===0,dueClockMs:boundary*dayMs-offset}});
        }
      }
      i = first+m.length;
    }
    events.sort((a,b)=>a.data.dueClockMs-b.data.dueClockMs);
    return {output:{periodKeys,projection:projection(to)},emitEvents:events};
  }
  return {projection,cross};
}

function publish(entityId,config,data) {
  return [...new Set([entityId,...config.observerEntityIds ?? []])].map(target=>({
    componentId:"clockProjection",entityId:target,data
  }));
}
function configureCalendar({args,clockMs}) {
  const {entityId,...config} = args;
  const output = calendar(config).projection(clockMs);
  return {output,componentWrites:[{entityId,componentId:"calendarSystem",data:config},...publish(entityId,config,output)]};
}
function projectDate({args,clockMs,bp}) {
  const source = args.calendarEntityId ?? args.entityId;
  const config = bp.component(source,"calendarSystem");
  if (source!==args.entityId && !config?.observerEntityIds?.includes(args.entityId))
    throw Error("Calendar unavailable to this observer");
  return {output:calendar(config).projection(args.clockMs ?? clockMs)};
}
function advance(entityId,from,to,bp) {
  const config = bp.component(entityId,"calendarSystem");
  const crossed = calendar(config).cross(entityId,from,to);
  return {...crossed,componentWrites:publish(entityId,config,crossed.output.projection),
    wordedSummary:crossed.output.projection.localDate};
}
function advancePayPeriod({args,bp}) {
  return advance(args.entityId,args.fromClockMs,args.toClockMs,bp);
}
function tickDay({event,clockMs,bp}) {
  const from = event.data?.fromClockMs ?? bp.component(event.entityId,"clockProjection")?.clockMs;
  return advance(event.entityId,from,event.data?.toClockMs ?? clockMs,bp);
}
`;
