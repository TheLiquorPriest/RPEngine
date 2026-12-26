// CORE §§3.3, 9.3. Boarding changes a physical parent once. Occupants
// follow that parent or its mobile interior until a verified disembarkation.
export const travel = `
function describe(v) {
  return {...v,statusLabel:v.seized ? "Seized" : labelFor(v.status)};
}
async function registerVehicle(args) {
  const vehicleRecordId=args.vehicleRecordId ?? key("vehicle");
  await fresh("fleet_records",vehicleRecordId);
  const vehicle=await live(args.vehicleEntityId,"vehicle");
  const here=vehicle.physicalParent?.pose?.placeId;
  if (here && args.placeId && here!==args.placeId) throw Error("The vehicle is at a different place.");
  const placeId=here ?? args.placeId;
  const place=placeId && await live(placeId,"place");
  if (args.interiorPlaceId) {
    const cabin=await live(args.interiorPlaceId,"place");
    if (cabin.place?.mobileFrameEntityId!==vehicle.entityId || cabin.place.parentPlaceIds.length || placeId===cabin.entityId)
      throw Error("Choose the mobile interior belonging to this vehicle.");
  }
  if (args.ownerEntityId && !["person","collective"].includes((await bp.readEntity(args.ownerEntityId))?.kind))
    throw Error("Select a person or group as owner.");
  if (!here && placeId && vehicle.physicalParent) throw Error("Remove the vehicle from storage first.");
  const arrival=!here && placeId ? await bp.arrivalPose(vehicle.entityId,placeId) : undefined;
  const pose=arrival ?? vehicle.physicalParent?.pose;
  const data=describe({odometerKm:0,...args,vehicleRecordId,placeId,placeLabel:place?.canonicalName ?? "Unplaced",
    position:pose?.posM,lastKnownTurn:pose && input.asOfTurnSeq,
    status:args.conditionPct===0 ? "disabled" : args.status ?? "parked",seized:false});
  const result=await save("fleet_records",vehicleRecordId,data,"Registered "+data.label);
  if (arrival) result.entityPatches=[{entityId:vehicle.entityId,physicalParent:{mode:"at_place",pose:arrival}}];
  return result;
}
async function vehicleAt(vehicleRecordId) {
  const v=await find("fleet_records",vehicleRecordId);
  const entity=await live(v.vehicleEntityId,"vehicle");
  if (!v.placeId || entity.physicalParent?.pose?.placeId!==v.placeId) throw Error("Check the current location before continuing.");
  if (v.interiorPlaceId && (await live(v.interiorPlaceId,"place")).place?.mobileFrameEntityId!==v.vehicleEntityId)
    throw Error("Check the vehicle interior.");
  return {...v,position:entity.physicalParent.pose.posM,lastKnownTurn:input.asOfTurnSeq};
}
function aboard(v,person) {
  const p=person.physicalParent;
  return v.interiorPlaceId ? p?.pose?.placeId===v.interiorPlaceId : p?.mode==="inside" && p.parentEntityId===v.vehicleEntityId;
}
function moved(entityId) {
  return {type:"pose_move",phase:"onEvent",entityId};
}
async function authorizedRide(actorId,vehicleRecordId,leaving=false) {
  // A saved selection supplies the default ID only. Recheck every grant
  // against the current owner, seizure state and office term on each use.
  if (!vehicleRecordId) {
    const selection=(await bp.get("active_rides",actorId))?.data;
    if (selection?.ownerEntityId!==actorId) throw Error("Choose a vehicle first.");
    vehicleRecordId=selection.vehicleRecordId;
  }
  const v=await find("fleet_records",vehicleRecordId);
  if (actorId!==v.ownerEntityId && !v.useGrants?.includes(actorId) &&
      !await holdsOfficeIn(actorId,v.ownerEntityId,"fleet_dispatch",v.vehicleEntityId))
    throw Error("Choose a vehicle you can use.");
  if (v.seized && !leaving) throw Error("This vehicle is unavailable.");
  return v;
}
async function select_active_ride({actorId,vehicleRecordId}) {
  const v=await authorizedRide(actorId,vehicleRecordId);
  return save("active_rides",actorId,{ownerEntityId:actorId,vehicleRecordId},"Chose "+v.label);
}
async function board_or_disembark({actorId,vehicleRecordId,action,role}) {
  const leaving=action==="disembark";
  vehicleRecordId=(await authorizedRide(actorId,vehicleRecordId,leaving)).vehicleRecordId;
  const request={actorEntityId:actorId,vehicleRecordId};
  if (leaving && role) throw Error("Choose a seat only when boarding.");
  const result=leaving ? await disembarkPassenger(request) : await boardPassenger({...request,role:role ?? "passenger"});
  if (!leaving) await bp.put("active_rides",actorId,{ownerEntityId:actorId,vehicleRecordId});
  return result;
}
async function refuel_or_maintain({actorId,vehicleRecordId,action,amountPct}) {
  const v=await authorizedRide(actorId,vehicleRecordId);
  vehicleRecordId=v.vehicleRecordId;
  const actor=await live(actorId,"person");
  if (v.status==="in_transit" || !aboard(v,actor) && actor.physicalParent?.pose?.placeId!==v.placeId)
    throw Error("Meet the vehicle at a stop.");
  if (action==="repair" && v.conditionPct===100) throw Error("No repairs are needed.");
  const result=action==="refuel" ? await refuelOrCharge({vehicleRecordId,amountPct}) :
    await serviceVehicle({vehicleRecordId,action,amountPct});
  const {fuelPct,conditionPct}=result.output;
  return {...result,output:{vehicleRecordId,fuelPct,conditionPct}};
}
async function dispatch_driver(request) {
  return recordJourney(request);
}
async function log_trip(request) {
  return recordJourney({...request,driverEntityId:request.actorId});
}
async function recordJourney({actorId,driverEntityId,vehicleRecordId,destinationPlaceId,distanceKm,note}) {
  const v=await authorizedRide(actorId,vehicleRecordId);
  vehicleRecordId=v.vehicleRecordId;
  const result=await moveVehicle({vehicleRecordId,destinationPlaceId,distanceKm,driverEntityId});
  const tripId=key("trip");
  const output={tripId,vehicleRecordId,ownerEntityId:actorId,driverEntityId,fromPlaceId:v.placeId,destinationPlaceId,
    distanceKm,odometerKm:result.output.odometerKm,fuelUsedPct:v.fuelPct-result.output.fuelPct,
    worldClockMs:input.clockMs,turn:input.asOfTurnSeq,note};
  await bp.put("trip_logs",tripId,output);
  return {...result,output};
}
async function mayDrive(v,actor) {
  if (v.useGrants?.length && actor.entityId!==v.ownerEntityId && !v.useGrants.includes(actor.entityId) &&
      !await holdsOfficeIn(actor.entityId,v.ownerEntityId,"fleet_dispatch",v.vehicleEntityId))
    throw Error("The driver needs permission.");
  const domain=v.propulsion==="sail" ? "sailing" : v.vehicleClass==="aircraft" ? "piloting" : "driving";
  if (actor.competence?.domains?.[domain]?.tier==="untrained" || actor.competence?.hardLimitations?.includes(domain))
    throw Error("Choose a trained driver.");
}
async function boardPassenger(args) {
  const {actorEntityId,vehicleRecordId,role}=args;
  const actor=await live(actorEntityId,"person"),v=await vehicleAt(vehicleRecordId);
  if (v.seized || v.status!=="parked" || actor.physicalParent?.pose?.placeId!==v.placeId || actor.attributes?.aboardVehicleId)
    throw Error("Meet the vehicle at its stop before boarding.");
  if (await bp.count("passengers",{filters:{ownerEntityId:actorEntityId,statusKey:"boarded"}}))
    throw Error("This person is already aboard.");
  let count=0;
  for await (const p of rows("passengers",{parentRecordId:vehicleRecordId,statusKey:"boarded"})) {
    if (role==="driver" && p.role==="driver") throw Error("There is already a driver.");
    count++;
  }
  if (count>=v.passengerSeatCount) throw Error("There is no more room aboard.");
  if (role==="driver") await mayDrive(v,actor);
  const seatAssignmentId=args.seatAssignmentId ?? key("aboard");
  await fresh("passengers",seatAssignmentId);
  const data={...args,seatAssignmentId,status:"boarded",label:actor.canonicalName,vehicleLabel:v.label,placeId:v.placeId,placeLabel:v.placeLabel};
  const physicalParent=v.interiorPlaceId ?
    {mode:"at_place",pose:{...await bp.arrivalPose(actorEntityId,v.interiorPlaceId),posture:"seated",anchorZone:role}} :
    {mode:"inside",parentEntityId:v.vehicleEntityId,slot:role};
  return {...await save("passengers",seatAssignmentId,data,actor.canonicalName+" boarded "+v.label),
    entityPatches:[{entityId:actorEntityId,physicalParent,attributes:{aboardVehicleId:v.vehicleEntityId}}],emitEvents:[moved(actorEntityId)]};
}
async function disembarkPassenger({actorEntityId,vehicleRecordId}) {
  const actor=await live(actorEntityId,"person"),v=await vehicleAt(vehicleRecordId);
  const filters={ownerEntityId:actorEntityId,parentRecordId:vehicleRecordId,statusKey:"boarded"};
  const p=(await bp.query("passengers",{filters,limit:2})).items[0]?.data;
  if (v.status==="in_transit" || !p || !aboard(v,actor)) throw Error("Disembark at the next stop.");
  const pose={...await bp.arrivalPose(actorEntityId,v.placeId),posture:"standing"};
  const data={...p,status:"disembarked",placeId:v.placeId,placeLabel:v.placeLabel};
  return {...await save("passengers",p.seatAssignmentId,data,actor.canonicalName+" left "+v.label),
    entityPatches:[{entityId:actorEntityId,physicalParent:{mode:"at_place",pose},attributes:{aboardVehicleId:null}}],
    emitEvents:[moved(actorEntityId)]};
}
async function refuelOrCharge({vehicleRecordId,amountPct}) {
  const v=await vehicleAt(vehicleRecordId);
  if (v.status==="in_transit" || v.propulsion==="sail" || v.fuelPct===100) throw Error("This vehicle cannot be refueled here.");
  return save("fleet_records",vehicleRecordId,{...v,fuelPct:Math.min(100,v.fuelPct+amountPct)},
    v.propulsion==="electric" ? "Charged "+v.label : "Refueled "+v.label);
}
async function moveVehicle({vehicleRecordId,destinationPlaceId,distanceKm,fuelUsedPct,driverEntityId}) {
  const v=await vehicleAt(vehicleRecordId);
  if (v.seized || !["parked","in_transit"].includes(v.status) || !v.conditionPct ||
    destinationPlaceId===v.placeId || destinationPlaceId===v.interiorPlaceId) throw Error("Check departure and destination.");
  const place=await live(destinationPlaceId,"place");
  const people=[];
  for await (const p of rows("passengers",{parentRecordId:vehicleRecordId,statusKey:"boarded"})) {
    const actor=await live(p.actorEntityId,"person");
    if (!aboard(v,actor)) throw Error("Check the passenger list against the people aboard.");
    if (p.role==="driver") await mayDrive(v,actor);
    people.push(p);
  }
  if (!people.some(p=>p.role==="driver" && (!driverEntityId || driverEntityId===p.actorEntityId)))
    throw Error("A driver must be at the controls.");
  const rate=v.fuelPerKm ?? (v.propulsion==="electric" ? 0.18 : 0.09);
  const used=fuelUsedPct ?? (v.propulsion==="sail" ? 0 : 100*distanceKm*rate/(v.fuelCapacity ?? 100));
  const wear=distanceKm*(v.wearPerKm ?? 0.01);
  if (used>v.fuelPct || used<=0 && v.propulsion!=="sail") throw Error("Check the fuel or charge required for this trip.");
  if (wear>v.conditionPct) throw Error("Repair the vehicle before this trip.");
  const pose=await bp.arrivalPose(v.vehicleEntityId,destinationPlaceId);
  const placeLabel=place.canonicalName;
  const data=describe({...v,placeLabel,placeId:destinationPlaceId,fuelPct:v.fuelPct-used,
    position:pose.posM,lastKnownTurn:input.asOfTurnSeq,
    odometerKm:(v.odometerKm ?? 0)+distanceKm,conditionPct:v.conditionPct-wear,status:wear===v.conditionPct ? "disabled" : "parked"});
  for (const p of people) await bp.put("passengers",p.seatAssignmentId,{...p,placeId:destinationPlaceId,placeLabel});
  const time=v.cruiseSpeedKph ? " · "+Math.ceil(60*distanceKm/v.cruiseSpeedKph)+" minutes" : "";
  return {...await save("fleet_records",vehicleRecordId,data,v.label+" reached "+placeLabel+" · "+distanceKm+" km"+time),
    entityPatches:[{entityId:v.vehicleEntityId,physicalParent:{mode:"at_place",pose}}],
    emitEvents:[moved(v.vehicleEntityId),...people.map(p=>moved(p.actorEntityId))]};
}
async function setCompartment(args) {
  const compartmentId=args.compartmentId ?? key("compartment");
  const v=await vehicleAt(args.vehicleRecordId);
  const old=(await bp.get("compartments",compartmentId))?.data;
  if (old && old.vehicleRecordId!==v.vehicleRecordId) throw Error("Choose a compartment in this vehicle.");
  let space=args.capacityKg;
  for await (const c of rows("compartments",{parentRecordId:v.vehicleRecordId})) {
    if (c.compartmentId!==compartmentId) space+=c.capacityKg;
  }
  if (space>v.cargoCapacityKg || args.capacityKg<(old?.loadKg ?? 0)) throw Error("Check the cargo space and current load.");
  return save("compartments",compartmentId,{loadKg:0,itemEntityIds:[],itemLabel:"Empty",...old,...args,
    compartmentId,lockLabel:args.locked ? "Locked" : "Unlocked"},"Updated "+args.label);
}
async function stashInCompartment({compartmentId,itemEntityId,actorEntityId}) {
  const c=await find("compartments",compartmentId),v=await vehicleAt(c.vehicleRecordId);
  if (c.locked || v.seized || v.status==="in_transit") throw Error("The cargo space is unavailable.");
  const item=await live(itemEntityId,"item","container");
  const parent=item.physicalParent;
  if (parent?.mode==="inside" && parent.parentEntityId===actorEntityId) {
    const actor=await live(actorEntityId,"person");
    if (!aboard(v,actor) && actor.physicalParent?.pose?.placeId!==v.placeId) throw Error("Bring the item to the vehicle.");
  } else if (parent?.mode!=="at_place" || parent.pose.placeId!==v.placeId && parent.pose.placeId!==v.interiorPlaceId)
    throw Error("Bring the item to the vehicle.");
  if (await bp.count("compartments",{filters:{tags:[itemEntityId]}})) throw Error("This item is already loaded.");
  const loadKg=c.loadKg+(item.physical?.massKg ?? 0)*(item.physical?.quantity ?? 1);
  if (loadKg>c.capacityKg) throw Error("This item exceeds the remaining cargo space.");
  const data={...c,loadKg,itemEntityIds:[...c.itemEntityIds,itemEntityId],
    itemLabel:(c.itemEntityIds.length ? c.itemLabel+", " : "")+item.canonicalName};
  return {...await save("compartments",compartmentId,data,"Loaded "+item.canonicalName+" in "+c.label),
    entityPatches:[{entityId:itemEntityId,physicalParent:{mode:"inside",parentEntityId:v.vehicleEntityId,slot:"cargo"}}]};
}
async function serviceVehicle({vehicleRecordId,action,amountPct,buyerEntityId,note}) {
  const v=await vehicleAt(vehicleRecordId);
  if (action==="purchase") {
    await live(buyerEntityId,"person","collective");
    v.ownerEntityId=buyerEntityId;
    v.useGrants=[buyerEntityId];
    v.seized=false;
  } else if (action==="seize") {
    v.seized=true;
    v.useGrants=[];
  } else {
    if (!amountPct) throw Error("Enter the amount of damage or repair.");
    v.conditionPct=Math.min(100,Math.max(0,v.conditionPct+(action==="repair" ? amountPct : -amountPct)));
  }
  v.status=v.conditionPct && !v.seized ? "parked" : "disabled";
  return save("fleet_records",vehicleRecordId,describe(v),labelFor(action)+" · "+v.label+(note ? " · "+note : ""));
}
async function maintain(event) {
  const v=(await bp.query("fleet_records",{filters:{uniqueKey:event.entityId},limit:2})).items[0]?.data;
  if (!v || !["parked","in_transit"].includes(v.status)) return {output:{serviced:false}};
  const days=safe(event.data?.elapsedDays ?? 1);
  if (days<=0) throw Error("Choose a positive maintenance interval.");
  if (v.propulsion==="electric" && v.status==="parked") v.fuelPct=Math.max(0,v.fuelPct-days*0.5);
  v.conditionPct=Math.max(0,v.conditionPct-days*0.1);
  if (!v.conditionPct) v.status="disabled";
  const salienceSignals=[];
  if (v.ownerEntityId && (await bp.readEntity(v.ownerEntityId))?.kind==="person") {
    const alert=text=>salienceSignals.push({actorId:v.ownerEntityId,emitterId:"vehicle_alert",text});
    if (v.propulsion!=="sail" && v.fuelPct<=10) alert(v.label+" is almost out of power.");
    if (v.conditionPct<=15) alert(v.label+" needs repairs.");
  }
  return {...await save("fleet_records",v.vehicleRecordId,describe(v),"Daily wear · "+v.label),salienceSignals};
}
`;
