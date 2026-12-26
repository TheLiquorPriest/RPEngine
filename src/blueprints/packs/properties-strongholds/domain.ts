// CORE §§9.2, 15.4. A deed and the linked site are both valid scopes for access.
export const propertySource = `
function projectProperty(p) {
  const readers = [p.ownerEntityId];
  return {...p,geometry:mapPoint(p.geometry,p.label,{entityId:p.placeId,visibleToEntityIds:readers,lastKnownBy:readers})};
}
async function managed() {
  const p = await find("property_records", args.propertyId);
  if (p.status === "retired") throw Error("This property is no longer in use.");
  if (p.ownerEntityId !== args.actorEntityId &&
      !await holdsOfficeIn(args.actorEntityId,p.collectiveEntityId ?? p.ownerEntityId,"property_access",[p.propertyId,p.placeId]))
    throw Error("You need permission to manage this property.");
  return projectProperty(p);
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
    result.salienceSignals = [{actorId:args.actorEntityId,emitterId:"security_breach",text:p.label + " · security_breached"}];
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
  const place = await live(fields.placeId,"place");
  if (fields.floorplanPlaceId) await live(fields.floorplanPlaceId,"place");
  await live(fields.ownerEntityId,"person","collective");
  if (fields.collectiveEntityId) await live(fields.collectiveEntityId,"collective");
  const geometry = fields.geometry ?? old?.geometry ?? place.physicalParent?.pose?.posM;
  const property = projectProperty({...fields,propertyId,geometry});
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
  const due = await dueBatch("upkeep_schedules","nextDueClockMs",32);
  for (const s of due) {
    const p = await find("property_records",s.propertyId);
    const periods = safe(Math.floor(safe(clockMs - s.nextDueClockMs) / s.intervalMs) + 1);
    const nextDueClockMs = safe(s.nextDueClockMs + safe(periods * s.intervalMs));
    // A retired site owes nothing for these intervals and cannot keep
    // later schedules from reaching the front of the due index.
    if (p.status === "retired") {
      await bp.put("upkeep_schedules",s.scheduleId,{...s,nextDueClockMs});
      continue;
    }
    const arrearsMinor = safe(s.arrearsMinor + safe(periods * s.costMinor));
    await bp.put("upkeep_schedules",s.scheduleId,{...s,arrearsMinor,nextDueClockMs});
    charged = safe(charged + periods);
    if (arrearsMinor && !first) first = s.label + " at " + p.label;
  }
  const salienceSignals = first && (await bp.readEntity(actorId))?.kind === "person"
    ? [{actorId,emitterId:"property_upkeep",text:first + " · upkeep_overdue"}] : [];
  const hasMore = (await dueBatch("upkeep_schedules","nextDueClockMs",1)).length > 0;
  return {output:{charged,hasMore},salienceSignals,wordedSummary:"Maintenance periods charged · " + charged};
}
`;
