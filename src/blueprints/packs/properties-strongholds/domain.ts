// CORE §§9.2, 15.4. Ask the kernel for active office powers, including the scope of each grant.
// This source is shared at authoring time. Neither pack needs the other mounted.
export const officeSource = `
async function requireOffice(actor, collective, powers, scope) {
  if (collective) {
    let cursor;
    do {
      const page = await bp.authorityGrants(actor, {cursor});
      if (page.items.some(g => g.collectiveEntityId === collective && powers.includes(g.kind)
          && (!g.scopeEntityIds || g.scopeEntityIds.some(id => id === collective || scope.includes(id))))) return;
      cursor = page.nextCursor;
    } while (cursor);
  }
  throw Error("You need an active office with permission for this action.");
}
`;

export const propertySource = `
async function managed() {
  const p = await find("property_records", args.propertyId);
  if (p.status === "retired") throw Error("This property is no longer in use.");
  if (p.ownerEntityId !== args.actorEntityId)
    await requireOffice(args.actorEntityId, p.collectiveEntityId, ["property_access","enter_restricted_place"], [p.propertyId,p.placeId]);
  return p;
}
async function manageAccess() {
  const p = await managed();
  const {holderEntityId,grantKind,codeOrKeyLabel,active} = args;
  const grantId = JSON.stringify([p.propertyId,holderEntityId,grantKind]);
  const old = (await bp.get("access_grants",grantId))?.data;
  if (!active && (!old?.active || old.codeOrKeyLabel !== codeOrKeyLabel))
    throw Error("Choose the active key you want to revoke.");
  return save("access_grants",grantId,{grantId,propertyId:p.propertyId,ownerEntityId:p.ownerEntityId,
    holderEntityId,grantKind,codeOrKeyLabel,active},
    (active ? "Issued " : "Revoked ") + codeOrKeyLabel + " · " + p.label);
}
async function changeSecurity() {
  const p = await managed();
  const next = {...p,securityPosture:args.securityPosture};
  const result = await save("property_records",p.propertyId,next,"Security at " + p.label + " is now " + next.securityPosture + ".");
  if (next.securityPosture === "breached" && p.securityPosture !== "breached") {
    await bp.readEntity(args.actorEntityId);
    result.salienceSignals = [{actorId:args.actorEntityId,emitterId:"security_breach",text:p.label + " is no longer secure."}];
  }
  return result;
}
async function approveRepair() {
  const p = await managed();
  return save("property_records",p.propertyId,{...p,repairOrder:args.repairOrder,status:"under_repair",
    authorizedByEntityId:args.actorEntityId},"Approved work at " + p.label + " · " + args.repairOrder);
}
async function inspectStash() {
  const p = await managed();
  const output = await find("room_stash_links",args.stashId);
  if (output.propertyId !== p.propertyId) throw Error("Choose storage on this property.");
  return {output,wordedSummary:output.label + (output.restricted ? " · Restricted access" : " · Open access")};
}
async function registerProperty() {
  const {propertyId = key("property"),stashes = [],...fields} = args;
  const old = (await bp.get("property_records",propertyId))?.data;
  if (old && (fields.ownerEntityId !== old.ownerEntityId || fields.placeId !== old.placeId ||
      fields.collectiveEntityId !== old.collectiveEntityId))
    throw Error("Keep the same owner, group and site when updating a property.");
  await live(fields.placeId,"place");
  if (fields.floorplanPlaceId) await live(fields.floorplanPlaceId,"place");
  await live(fields.ownerEntityId,"person","collective");
  if (fields.collectiveEntityId) await live(fields.collectiveEntityId,"collective");
  const property = {...fields,propertyId};
  if (old?.repairOrder && fields.status === "under_repair") {
    property.repairOrder = old.repairOrder;
    property.authorizedByEntityId = old.authorizedByEntityId;
  }
  const result = await save("property_records",propertyId,property,(old ? "Updated " : "Registered ") + fields.label + ".");
  for (const item of stashes) {
    await live(item.roomPlaceId,"place");
    await live(item.containerEntityId,"container","item");
    const stashId = key("stash");
    await bp.put("room_stash_links",stashId,{...item,stashId,propertyId});
  }
  return result;
}
async function recordUpkeep() {
  const p = await find("property_records",args.propertyId);
  const previous = args.scheduleId && (await bp.get("upkeep_schedules",args.scheduleId))?.data;
  if (previous && (previous.propertyId !== p.propertyId || previous.currency !== args.currency))
    throw Error("Keep the same property and currency for this schedule.");
  const scheduleId = args.scheduleId ?? key("upkeep");
  const output = {...args,scheduleId,ownerEntityId:p.ownerEntityId,arrearsMinor:args.arrearsMinor ?? previous?.arrearsMinor ?? 0};
  return save("upkeep_schedules",scheduleId,output,"Updated maintenance for " + p.label + " · " + output.label);
}
async function accrueUpkeep() {
  const actorId = event.entityId;
  let charged = 0, first;
  for await (const s of rows("upkeep_schedules",{ownerEntityId:actorId,statusKey:"active"})) {
    if (s.nextDueClockMs > clockMs) continue;
    const p = await find("property_records",s.propertyId);
    if (p.status === "retired") continue;
    const periods = safe(Math.floor(safe(clockMs - s.nextDueClockMs) / s.intervalMs) + 1);
    const arrearsMinor = safe(s.arrearsMinor + safe(periods * s.costMinor));
    const nextDueClockMs = safe(s.nextDueClockMs + safe(periods * s.intervalMs));
    await bp.put("upkeep_schedules",s.scheduleId,{...s,arrearsMinor,nextDueClockMs});
    charged = safe(charged + periods);
    if (arrearsMinor && !first) first = s.label + " at " + p.label;
  }
  const salienceSignals = first && (await bp.readEntity(actorId))?.kind === "person"
    ? [{actorId,emitterId:"property_upkeep",text:first + " is overdue."}] : [];
  return {output:{charged},salienceSignals,wordedSummary:"Maintenance periods charged · " + charged};
}
`;
