// CORE §3 primitive 6, §9.2 #2. Both packs evaluate the same qualified grant
// against the live seat. A timed delegation can expire between two events.
export const authoritySource = String.raw`
function authorityOf(bp, actor, org, name, now) {
  const person = bp.entity(actor);
  const charter = bp.component(org,"orgCharter","orgs");
  if (!person?.aliveOrIntact || person.kind !== "person" || charter?.status !== "active") return;
  const key = "org:"+org+":"+name;
  if (!person.competence?.authorityGrants.includes(key)
      && !bp.component(actor,"memberStanding","orgs")?.authorities.includes(key)) return;
  const seats = charter.seats.filter(s=>s.authorities.includes(name));
  if (seats.some(s=>s.holderEntityId===actor)) return "direct";
  if (seats.some(s=>s.delegatedToEntityId===actor && (s.delegationUntilClockMs===undefined ||
    s.delegationUntilClockMs>now))) return "delegated";
}
`;

export const governanceSource = authoritySource + String.raw`
function distinct(rows,key) {
  if (new Set(rows.map(r=>r[key])).size!==rows.length) throw Error("Duplicate "+key);
}
function current(bp,entityId) {
  const c = bp.component(entityId,"orgCharter");
  if (!c || c.status==="dissolved") throw Error("No live charter");
  return c;
}
function active(bp,id) {
  const c = current(bp,id);
  if (c.status!=="active") throw Error("Organization is not active");
  return c;
}

function horizons(org,old,c) {
  distinct(c.agendas,"agendaId");
  const active = new Map(c.agendas.map(a=>[a.agendaId,a]));
  const all = new Map([...(old?.agendas ?? []).map(a=>[a.agendaId,a]),...active]);
  return Array.from(all,([id,a])=>({
    horizonId:"org:"+encodeURIComponent(org)+":agenda:"+encodeURIComponent(id),
    kind:"horizon",title:a.title,dueClockMs:a.dueClockMs,
    payload:{orgId:org,agendaId:id,status:c.status,active:active.has(id) && c.status!=="dissolved"}
  }));
}

function summary(c,bp) {
  const label = id=>bp.entity(id)?.canonicalName ?? "Unlisted";
  const rosterDisplay = c.seats.map(s=>s.title+" — "+(s.holderEntityId ? label(s.holderEntityId) : "Vacant")
    +(s.delegatedToEntityId ? " (delegate "+label(s.delegatedToEntityId)+")" : "")).join("; ") || "No offices";
  return {...c,memberCount:c.memberships.length,seatCount:c.seats.length,rosterDisplay,
    statusDisplay:({active:"Active",founding:"Founding",winding_down:"Winding down",dissolved:"Dissolved"})[c.status]};
}

function standingFor(c,org,person,now,bp) {
  if (bp.entity(person)?.kind!=="person") throw Error("Include each affected person in the selection");
  const seats = (bp.component(person,"memberStanding")?.seats ?? []).filter(s=>s.orgId!==org);
  for (const s of c.seats) {
    const delegated = s.delegatedToEntityId===person;
    if (!delegated && s.holderEntityId!==person) continue;
    const valid = c.status==="active" && (!delegated || s.delegationUntilClockMs===undefined || s.delegationUntilClockMs>now);
    seats.push({orgId:org,organization:bp.entity(org).canonicalName,seatId:s.seatId,title:s.title,rank:s.rank,
      delegated,delegatedToEntityId:s.delegatedToEntityId,delegationUntilClockMs:s.delegationUntilClockMs,
      authorities:valid ? s.authorities.map(a=>"org:"+org+":"+a) : []});
  }
  const authorities = [...new Set(seats.flatMap(s=>s.authorities))];
  const seatsDisplay = seats.map(s=>s.organization+" — "+s.title+" (rank "+s.rank+(s.delegated ? ", delegated" : "")+")")
    .join("; ") || "No offices";
  const powersDisplay = seats.filter(s=>s.authorities.length).map(s=>s.organization+" — "+
    s.authorities.map(a=>a.split(":").pop().replace(/[_-]/g," ")).join(", ")).join("; ") || "No active powers";
  return {seats,authorities,seatsDisplay,powersDisplay};
}

// Recompute only people touched by the office change. Diff the union across
// their seats so a shared permission survives the loss of one office.
function save(input,old,next,affected,withAgendas) {
  const {bp,args:{entityId:org},clockMs} = input;
  const c = summary(next,bp);
  const componentWrites = [{entityId:org,componentId:"orgCharter",data:c}];
  const authorityGrants = [];
  const people = new Set(affected.flatMap(s=>[s.holderEntityId,s.delegatedToEntityId]).filter(Boolean));
  for (const entityId of people) {
    const data = standingFor(c,org,entityId,clockMs,bp);
    componentWrites.push({entityId,componentId:"memberStanding",data});
    const prefix = "org:"+org+":";
    const belongs = k=>typeof k==="string" && k.startsWith(prefix) && !k.slice(prefix.length).includes(":");
    const held = new Set((bp.entity(entityId).competence?.authorityGrants ?? []).filter(belongs));
    const wanted = new Set(data.authorities.filter(belongs));
    for (const authority of held) if (!wanted.has(authority)) authorityGrants.push({entityId,authority,revoke:true});
    for (const authority of wanted) if (!held.has(authority)) authorityGrants.push({entityId,authority});
  }
  return {output:c,componentWrites,authorityGrants,horizonUpdates:withAgendas ? horizons(org,old,c) : []};
}
function validateSeat(bp,s,now,retainDelegation=false) {
  if (s.delegatedToEntityId && (!s.holderEntityId || s.holderEntityId===s.delegatedToEntityId))
    throw Error("Delegation needs a different holder and delegate");
  if (s.delegationUntilClockMs!==undefined && (!s.delegatedToEntityId || !retainDelegation && s.delegationUntilClockMs<=now))
    throw Error("Invalid delegation term");
  for (const person of [s.holderEntityId,s.delegatedToEntityId])
    if (person && !bp.entity(person)?.aliveOrIntact) throw Error("Select a living appointee");
}
function found(input) {
  const {args,bp,clockMs} = input;
  const {entityId,...values} = args;
  if (bp.entity(entityId)?.kind!=="collective") throw Error("Select an organization");
  const old = bp.component(entityId,"orgCharter");
  if (old && (old.status==="winding_down" || old.status==="dissolved" || old.status==="active" && args.status==="founding"))
    throw Error("Cannot reopen the charter");
  const seen = new Set([entityId]);
  for (let parent = args.parentOrgId;parent;parent = current(bp,parent).parentOrgId) {
    if (seen.has(parent)) throw Error("Circular charter hierarchy");
    seen.add(parent);
  }
  distinct(values.seats,"seatId");
  distinct(values.memberships,"entityId");
  for (const s of values.seats) validateSeat(bp,s,clockMs);
  const c = {...values,status:args.status ?? "active",motions:old?.motions ?? []};
  return save(input,old,c,[...old?.seats ?? [],...c.seats],true);
}
function assign(input) {
  const {args:a,bp,clockMs} = input;
  const c = active(bp,a.entityId);
  const old = c.seats.find(s=>s.seatId===a.seatId);
  const changesTerm = a.delegationUntilClockMs !== undefined;
  if (!old || !(a.holderEntityId || a.delegatedToEntityId || changesTerm || a.removeDelegation) ||
    a.removeDelegation && (a.delegatedToEntityId || changesTerm)) throw Error("Invalid appointment");
  const updated = {...old,holderEntityId:a.holderEntityId ?? old.holderEntityId,
    delegatedToEntityId:a.removeDelegation ? undefined : a.delegatedToEntityId ?? old.delegatedToEntityId,
    delegationUntilClockMs:a.removeDelegation ? undefined : a.delegationUntilClockMs ?? old.delegationUntilClockMs};
  // An expired appointment remains in the charter without granting powers.
  validateSeat(bp,updated,clockMs,!changesTerm && !a.delegatedToEntityId);
  const seats = c.seats.map(s=>s===old ? updated : s);
  return {...save(input,c,{...c,seats},[old,updated],false),output:updated};
}
function windDown(input) {
  const {args,bp} = input;
  const old = current(bp,args.entityId);
  return save(input,old,{...old,status:args.status},old.seats,true);
}
function checkAuthority({args,bp,clockMs}) {
  const mode = authorityOf(bp,args.entityId,args.orgId,args.authority,clockMs);
  return {output:{authorized:!!mode,delegated:mode==="delegated"}};
}
function recordMotion({args,bp,clockMs}) {
  const {entityId,...vote} = args;
  const c = active(bp,entityId);
  if (c.motions.some(m=>m.motionId===vote.motionId)) throw Error("Motion already decided");
  const voters = new Map(c.memberships.filter(m=>m.voting ?? !["suspended","former","inactive"].includes(m.standing))
    .map(m=>[m.entityId,m]));
  const eligible = voters.size;
  const quorumRequired = Math.ceil(eligible*c.quorumPercent/100);
  const cast = vote.votesFor+vote.votesAgainst;
  const attendees = new Set(vote.presentEntityIds ?? []);
  for (const id of attendees) if (!voters.has(id)) throw Error("Ineligible voter");
  for (const id of vote.proxyEntityIds ?? []) {
    if (attendees.has(id) || !attendees.has(voters.get(id)?.proxyToEntityId)) throw Error("Invalid proxy");
  }
  const present = vote.presentEntityIds ? attendees.size+(vote.proxyEntityIds?.length ?? 0) : cast;
  if (cast>present || present>eligible) throw Error("Vote exceeds electorate");
  const status = present<quorumRequired ? "no_quorum" : vote.votesFor>vote.votesAgainst ? "passed" : "rejected";
  for (const signer of vote.signatoryEntityIds ?? []) {
    if (!authorityOf(bp,signer,entityId,"signatory",clockMs) && !authorityOf(bp,signer,entityId,"disburse",clockMs))
      throw Error("Missing signatory power");
  }
  const output = {...vote,status,present,eligible,quorumRequired,passedAtClockMs:status==="passed" ? clockMs : undefined};
  return {output,componentWrites:[{entityId,componentId:"orgCharter",data:{...c,motions:[...c.motions,output]}}]};
}
function shiftAgendas({event,bp}) {
  const {entityId,data} = event;
  const old = current(bp,entityId);
  const updated = {...old,agendas:data.agendas};
  return {componentWrites:[{entityId,componentId:"orgCharter",data:updated}],
    horizonUpdates:horizons(entityId,old,updated),wordedSummary:"Organization agendas updated."};
}
`;
