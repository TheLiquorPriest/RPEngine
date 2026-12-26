// CORE §§3.3, 9.3, 15.4. Boarding changes a physical parent once. Occupants
// follow that parent or its mobile interior until a verified disembarkation.
export const travel = `
function describe(v) {
  return {...v,lens:"legal_omniscient",statusLabel:v.seized ? "Seized" : labelFor(v.status)};
}
const sightingKey = (vehicleRecordId,actorId) => JSON.stringify([vehicleRecordId,actorId]);
function observed(v,observedTurnSeq,observedClockMs) {
  const {label,propulsion,fuelPct,conditionPct,statusLabel}=v;
  return {label,propulsion,fuelPct,conditionPct,statusLabel,observedPlaceId:v.placeId,
    observedPlaceLabel:v.placeLabel,observedTurnSeq,observedClockMs};
}
function readerCopy(v,ownerEntityId,facts,position) {
  const {vehicleRecordId,vehicleEntityId}=v;
  const visibleToEntityIds=[ownerEntityId];
  // A stop with no floor plan is anchored to its local origin. Keep the
  // precision visible and never copy coordinates from a previous stop.
  const anchor=position ?? {x:0,y:0,detail:"At "+facts.observedPlaceLabel+" · exact position unknown"};
  const geometry=mapPoint(anchor,facts.label,{visibleToEntityIds,entityId:vehicleEntityId,lastKnownBy:visibleToEntityIds});
  return {...facts,sightingId:sightingKey(vehicleRecordId,ownerEntityId),vehicleRecordId,vehicleEntityId,
    ownerEntityId,visibleToEntityIds,geometry};
}
function evolveVehicle(row) {
  if (input.tableId==="vehicle_sightings") return readerCopy(row,row.ownerEntityId,row,row.geometry);
  if (input.tableId!=="fleet_records") return row;
  const v={...row,lens:"legal_omniscient"};
  if (!row.lens && row.placeId && !row.initialSighting) {
    const viewers=new Set(row.useGrants ?? []);
    if (row.ownerEntityId) viewers.add(row.ownerEntityId);
    if (viewers.size) v.initialSighting={...observed(row,row.lastKnownTurn ?? 0,clockMs),
      position:row.position,visibleToEntityIds:[...viewers]};
  }
  return v;
}
async function lastSighting(v,actorId) {
  const row=(await bp.get("vehicle_sightings",sightingKey(v.vehicleRecordId,actorId)))?.data;
  if (row?.ownerEntityId===actorId && row.vehicleRecordId===v.vehicleRecordId) return row;
  const initial=v.initialSighting;
  if (!initial?.visibleToEntityIds.includes(actorId)) return;
  const {position,visibleToEntityIds,...facts}=initial;
  const copy=readerCopy(v,actorId,facts,position);
  await bp.put("vehicle_sightings",copy.sightingId,copy);
  return copy;
}
function witnesses(visibleToEntityIds=[],witnessedByEntityIds=[]) {
  return [...new Set([...visibleToEntityIds,...witnessedByEntityIds])];
}
async function observe(v,observers,visibleToEntityIds=[]) {
  const people=new Set(observers);
  if (!v.placeId) {
    if (visibleToEntityIds.length) throw Error("Place the vehicle before recording a sighting.");
    return;
  }
  for (const id of visibleToEntityIds) if (!people.has(id)) {
    const witness=await live(id,"person");
    if (!present(v,witness)) throw Error("Choose witnesses who are here with the vehicle.");
    people.add(id);
  }
  const facts=observed(v,input.asOfTurnSeq,clockMs);
  let first;
  for (const ownerEntityId of people) {
    const copy=readerCopy(v,ownerEntityId,facts,v.position);
    await bp.put("vehicle_sightings",copy.sightingId,copy);
    first ??= copy;
  }
  return first;
}
async function registerVehicle({creatorEntityId,witnessedByEntityIds,visibleToEntityIds,...args}) {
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
  const owner=args.ownerEntityId && await bp.readEntity(args.ownerEntityId);
  if (args.ownerEntityId && !["person","collective"].includes(owner?.kind))
    throw Error("Select a person or group as owner.");
  if (!here && placeId && vehicle.physicalParent) throw Error("Remove the vehicle from storage first.");
  const arrival=!here && placeId ? await bp.arrivalPose(vehicle.entityId,placeId) : undefined;
  const pose=arrival ?? vehicle.physicalParent?.pose;
  const data=describe({odometerKm:0,...args,vehicleRecordId,placeId,placeLabel:place?.canonicalName ?? "Unplaced",
    position:pose?.posM ?? args.position,
    status:args.conditionPct===0 ? "disabled" : args.status ?? "parked",seized:false});
  const result=await save("fleet_records",vehicleRecordId,data,"Registered "+data.label);
  const people=witnesses(visibleToEntityIds,witnessedByEntityIds);
  if (creatorEntityId && present(data,await live(creatorEntityId,"person"))) people.push(creatorEntityId);
  await observe(data,[],people);
  if (arrival) result.entityPatches=[{entityId:vehicle.entityId,physicalParent:{mode:"at_place",pose:arrival}}];
  return result;
}
async function vehicleAt(vehicleRecordId) {
  const v=await find("fleet_records",vehicleRecordId);
  const entity=await live(v.vehicleEntityId,"vehicle");
  if (!v.placeId || entity.physicalParent?.pose?.placeId!==v.placeId) throw Error("Check the current location before continuing.");
  if (v.interiorPlaceId && (await live(v.interiorPlaceId,"place")).place?.mobileFrameEntityId!==v.vehicleEntityId)
    throw Error("Check the vehicle interior.");
  return {...v,position:entity.physicalParent.pose.posM ?? v.position};
}
function aboard(v,person) {
  const p=person.physicalParent;
  return v.interiorPlaceId ? p?.pose?.placeId===v.interiorPlaceId : p?.mode==="inside" && p.parentEntityId===v.vehicleEntityId;
}
async function occupants(v,moving=false) {
  const seats=[],observers=[];
  for await (const seat of rows("passengers",{parentRecordId:v.vehicleRecordId,statusKey:"boarded"})) {
    const actor=await bp.readEntity(seat.actorEntityId);
    const here=actor?.kind==="person" && actor.aliveOrIntact && actor.presence!=="away" && aboard(v,actor);
    // An inconsistent seat must be reconciled before travel. At a stop it
    // still occupies capacity but cannot witness or prevent someone leaving.
    if (here) observers.push(actor.entityId);
    else if (moving) throw Error("Check the passenger list against the people aboard.");
    seats.push({seat,actor});
  }
  return {seats,observers};
}
function present(v,actor) {
  return aboard(v,actor) || !!v.placeId && actor.physicalParent?.pose?.placeId===v.placeId;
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
      !await holdsOfficeIn(actorId,v.ownerEntityId,"fleet_dispatch",[v.vehicleRecordId,v.vehicleEntityId]))
    throw Error("Choose a vehicle you can use.");
  if (v.seized && !leaving) throw Error("This vehicle is unavailable.");
  return v;
}
async function select_active_ride({actorId,vehicleRecordId}) {
  const v=await authorizedRide(actorId,vehicleRecordId);
  const actor=await live(actorId,"person");
  const known=present(v,actor) ? await observe(await vehicleAt(vehicleRecordId),[actorId]) : await lastSighting(v,actorId);
  if (!known) throw Error("Choose a vehicle you have seen or meet it at a stop.");
  return save("active_rides",actorId,{ownerEntityId:actorId,vehicleRecordId},"Chose "+known.label);
}
async function record_vehicle_sighting({actorId,vehicleRecordId,position,report,visibleToEntityIds}) {
  const v=await authorizedRide(actorId,vehicleRecordId,true);
  if (report) {
    if (visibleToEntityIds?.length || report.observedTurnSeq>input.asOfTurnSeq || report.observedClockMs>clockMs)
      throw Error("Record a past report in your own log.");
    const prior=await lastSighting(v,actorId);
    if (prior && (report.observedTurnSeq<prior.observedTurnSeq ||
        report.observedTurnSeq===prior.observedTurnSeq && report.observedClockMs<prior.observedClockMs))
      throw Error("Keep the more recent sighting.");
    if (report.label!==v.label) throw Error("Check the vehicle named in this report.");
    const copy=readerCopy(v,actorId,report,position);
    return save("vehicle_sightings",copy.sightingId,copy,"Recorded a report of "+copy.label);
  }
  const current=await vehicleAt(vehicleRecordId);
  if (!present(current,await live(actorId,"person"))) throw Error("Meet the vehicle or enter the report you received.");
  const output=await observe({...current,position:current.position ?? position},[actorId],visibleToEntityIds);
  return {output,wordedSummary:"Saw "+output.label+" at "+output.observedPlaceLabel};
}
async function board_or_disembark({actorId,vehicleRecordId,action,role,visibleToEntityIds}) {
  const leaving=action==="disembark";
  vehicleRecordId=(await authorizedRide(actorId,vehicleRecordId,leaving)).vehicleRecordId;
  const request={actorEntityId:actorId,vehicleRecordId,visibleToEntityIds};
  if (leaving && role) throw Error("Choose a seat only when boarding.");
  const result=leaving ? await disembarkPassenger(request) : await boardPassenger({...request,role:role ?? "passenger"});
  if (!leaving) await bp.put("active_rides",actorId,{ownerEntityId:actorId,vehicleRecordId});
  return result;
}
async function refuel_or_maintain({actorId,vehicleRecordId,action,amountPct,visibleToEntityIds}) {
  const v=await authorizedRide(actorId,vehicleRecordId);
  vehicleRecordId=v.vehicleRecordId;
  const actor=await live(actorId,"person");
  if (v.status==="in_transit" || !present(v,actor))
    throw Error("Meet the vehicle at a stop.");
  if (action==="repair" && v.conditionPct===100) throw Error("No repairs are needed.");
  const result=action==="refuel" ? await refuelOrCharge({vehicleRecordId,amountPct,actorEntityId:actorId,visibleToEntityIds}) :
    await serviceVehicle({vehicleRecordId,action,amountPct,actorEntityId:actorId,visibleToEntityIds});
  const {fuelPct,conditionPct}=result.output;
  return {...result,output:{vehicleRecordId,fuelPct,conditionPct}};
}
function consume(v,fuelUsedPct,wearPct) {
  if (fuelUsedPct>v.fuelPct) throw Error("Check the fuel or charge required.");
  if (wearPct>v.conditionPct) throw Error("Check the vehicle’s condition.");
  return describe({...v,fuelPct:v.fuelPct-fuelUsedPct,conditionPct:v.conditionPct-wearPct,
    status:wearPct===v.conditionPct ? "disabled" : v.status});
}
async function log_fuel_and_wear({actorId,vehicleRecordId,fuelUsedPct=0,wearPct=0,visibleToEntityIds}) {
  const selected=await authorizedRide(actorId,vehicleRecordId);
  const v=await vehicleAt(selected.vehicleRecordId);
  if (!fuelUsedPct && !wearPct || v.status==="in_transit" || fuelUsedPct && v.propulsion==="sail")
    throw Error("Check the fuel used and wear at this stop.");
  const data=consume(v,fuelUsedPct,wearPct);
  await serviceObservers(data,actorId,visibleToEntityIds);
  await bp.put("fleet_records",v.vehicleRecordId,data);
  return {output:{vehicleRecordId:v.vehicleRecordId,fuelPct:data.fuelPct,conditionPct:data.conditionPct},
    wordedSummary:"Recorded fuel and wear for "+v.label};
}
async function request_vehicle_dispatch(request) {
  return dispatch_driver(request);
}
async function dispatch_driver(request) {
  return recordJourney(request);
}
async function log_trip(request) {
  return recordJourney({...request,driverEntityId:request.actorId});
}
async function recordJourney({actorId,driverEntityId,vehicleRecordId,destinationPlaceId,distanceKm,note,visibleToEntityIds}) {
  const v=await authorizedRide(actorId,vehicleRecordId);
  vehicleRecordId=v.vehicleRecordId;
  // A saved selection is not proof of presence. A remote dispatcher
  // may send a driver from a known stop, but does not see the arrival.
  const actor=await live(actorId,"person");
  const riding=aboard(v,actor);
  if (actorId===driverEntityId) {
    if (!riding) throw Error("Take the driver's seat before logging this trip.");
  } else if (!present(v,actor)) {
    const known=await lastSighting(v,actorId);
    if (!known || known.observedPlaceId!==v.placeId) throw Error("Confirm the departure stop with the driver.");
  } else if (!riding) {
    await observe(await vehicleAt(vehicleRecordId),[actorId]);
  }
  const result=await moveVehicle({vehicleRecordId,destinationPlaceId,distanceKm,driverEntityId,visibleToEntityIds});
  const tripId=key("trip");
  const output={tripId,vehicleRecordId,ownerEntityId:actorId,driverEntityId,fromPlaceId:v.placeId,destinationPlaceId,
    distanceKm,worldClockMs:input.clockMs,turn:input.asOfTurnSeq,note};
  if (riding) {
    output.odometerKm=result.output.odometerKm;
    output.fuelUsedPct=v.fuelPct-result.output.fuelPct;
  }
  await bp.put("trip_logs",tripId,output);
  return {...result,output,wordedSummary:riding ? result.wordedSummary : "Dispatched " + v.label};
}
async function mayDrive(v,actor) {
  if (v.useGrants?.length && actor.entityId!==v.ownerEntityId && !v.useGrants.includes(actor.entityId) &&
      !await holdsOfficeIn(actor.entityId,v.ownerEntityId,"fleet_dispatch",[v.vehicleRecordId,v.vehicleEntityId]))
    throw Error("The driver needs permission.");
  const domain=v.propulsion==="sail" ? "sailing" : v.vehicleClass==="aircraft" ? "piloting" : "driving";
  if (actor.competence?.domains?.[domain]?.tier==="untrained" || actor.competence?.hardLimitations?.includes(domain))
    throw Error("Choose a trained driver.");
}
async function boardPassenger({witnessedByEntityIds,visibleToEntityIds,...args}) {
  const {actorEntityId,vehicleRecordId,role}=args;
  const actor=await live(actorEntityId,"person"),v=await vehicleAt(vehicleRecordId);
  if (v.seized || v.status!=="parked" || actor.physicalParent?.pose?.placeId!==v.placeId || actor.attributes?.aboardVehicleId)
    throw Error("Meet the vehicle at its stop before boarding.");
  if (await bp.count("passengers",{filters:{ownerEntityId:actorEntityId,statusKey:"boarded"}}))
    throw Error("This person is already aboard.");
  const {seats,observers}=await occupants(v);
  if (role==="driver" && seats.some(p=>p.seat.role==="driver")) throw Error("There is already a driver.");
  if (seats.length>=v.passengerSeatCount) throw Error("There is no more room aboard.");
  if (role==="driver") await mayDrive(v,actor);
  const seatAssignmentId=args.seatAssignmentId ?? key("aboard");
  await fresh("passengers",seatAssignmentId);
  const data={...args,seatAssignmentId,status:"boarded",label:actor.canonicalName,vehicleLabel:v.label,placeId:v.placeId,placeLabel:v.placeLabel};
  const physicalParent=v.interiorPlaceId ?
    {mode:"at_place",pose:{...await bp.arrivalPose(actorEntityId,v.interiorPlaceId),posture:"seated",anchorZone:role}} :
    {mode:"inside",parentEntityId:v.vehicleEntityId,slot:role};
  await observe(v,[actorEntityId,...observers],witnesses(visibleToEntityIds,witnessedByEntityIds));
  return {...await save("passengers",seatAssignmentId,data,actor.canonicalName+" boarded "+v.label),
    entityPatches:[{entityId:actorEntityId,physicalParent,attributes:{aboardVehicleId:v.vehicleEntityId}}],emitEvents:[moved(actorEntityId)]};
}
async function disembarkPassenger({actorEntityId,vehicleRecordId,witnessedByEntityIds,visibleToEntityIds}) {
  const actor=await live(actorEntityId,"person"),v=await vehicleAt(vehicleRecordId);
  const {seats,observers}=await occupants(v);
  const p=seats.find(p=>p.seat.actorEntityId===actorEntityId)?.seat;
  if (v.status==="in_transit" || !p || !aboard(v,actor)) throw Error("Disembark at the next stop.");
  const pose={...await bp.arrivalPose(actorEntityId,v.placeId),posture:"standing"};
  const data={...p,status:"disembarked",placeId:v.placeId,placeLabel:v.placeLabel};
  await observe(v,observers,witnesses(visibleToEntityIds,witnessedByEntityIds));
  return {...await save("passengers",p.seatAssignmentId,data,actor.canonicalName+" left "+v.label),
    entityPatches:[{entityId:actorEntityId,physicalParent:{mode:"at_place",pose},attributes:{aboardVehicleId:null}}],
    emitEvents:[moved(actorEntityId)]};
}
async function serviceObservers(v,actorEntityId,witnessedByEntityIds) {
  const {observers}=await occupants(v);
  if (actorEntityId) {
    if (!present(v,await live(actorEntityId,"person"))) throw Error("Meet the vehicle at a stop.");
    observers.push(actorEntityId);
  }
  await observe(v,observers,witnessedByEntityIds);
}
async function refuelOrCharge({vehicleRecordId,amountPct,actorEntityId,witnessedByEntityIds,visibleToEntityIds}) {
  const v=await vehicleAt(vehicleRecordId);
  if (v.status==="in_transit" || v.propulsion==="sail" || v.fuelPct===100) throw Error("This vehicle cannot be refueled here.");
  const data=describe({...v,fuelPct:Math.min(100,v.fuelPct+amountPct)});
  await serviceObservers(data,actorEntityId,witnesses(visibleToEntityIds,witnessedByEntityIds));
  return save("fleet_records",vehicleRecordId,data,
    v.propulsion==="electric" ? "Charged "+v.label : "Refueled "+v.label);
}
async function moveVehicle({vehicleRecordId,destinationPlaceId,distanceKm,fuelUsedPct,driverEntityId,witnessedByEntityIds,visibleToEntityIds,position}) {
  const v=await vehicleAt(vehicleRecordId);
  if (v.seized || !["parked","in_transit"].includes(v.status) || !v.conditionPct ||
    destinationPlaceId===v.placeId || destinationPlaceId===v.interiorPlaceId) throw Error("Check departure and destination.");
  const place=await live(destinationPlaceId,"place");
  const {seats,observers:riders}=await occupants(v,true);
  const driver=seats.find(p=>p.seat.role==="driver" && (!driverEntityId || driverEntityId===p.seat.actorEntityId));
  if (!driver) throw Error("A driver must be at the controls.");
  await mayDrive(v,driver.actor);
  const rate=v.fuelPerKm ?? (v.propulsion==="electric" ? 0.18 : 0.09);
  const used=fuelUsedPct ?? (v.propulsion==="sail" ? 0 : 100*distanceKm*rate/(v.fuelCapacity ?? 100));
  const wear=distanceKm*(v.wearPerKm ?? 0.01);
  if (used<=0 && v.propulsion!=="sail") throw Error("Check the fuel or charge required for this trip.");
  const pose=await bp.arrivalPose(v.vehicleEntityId,destinationPlaceId);
  const placeLabel=place.canonicalName;
  const data=consume({...v,placeLabel,placeId:destinationPlaceId,position:pose.posM ?? position,
    odometerKm:(v.odometerKm ?? 0)+distanceKm,status:"parked"},used,wear);
  for (const {seat} of seats) await bp.put("passengers",seat.seatAssignmentId,{...seat,placeId:destinationPlaceId,placeLabel});
  await observe(data,riders,witnesses(visibleToEntityIds,witnessedByEntityIds));
  const time=v.cruiseSpeedKph ? " · "+Math.ceil(60*distanceKm/v.cruiseSpeedKph)+" minutes" : "";
  return {...await save("fleet_records",vehicleRecordId,data,v.label+" reached "+placeLabel+" · "+distanceKm+" km"+time),
    entityPatches:[{entityId:v.vehicleEntityId,physicalParent:{mode:"at_place",pose}}],
    emitEvents:[moved(v.vehicleEntityId),...riders.map(moved)]};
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
async function serviceVehicle({vehicleRecordId,action,amountPct,buyerEntityId,note,actorEntityId,witnessedByEntityIds,visibleToEntityIds}) {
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
  const data=describe(v);
  await serviceObservers(data,actorEntityId,witnesses(visibleToEntityIds,witnessedByEntityIds));
  return save("fleet_records",vehicleRecordId,data,labelFor(action)+" · "+v.label+(note ? " · "+note : ""));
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
  const data=describe(v);
  const owner=v.ownerEntityId && await bp.readEntity(v.ownerEntityId);
  if (owner?.kind==="person" && owner.aliveOrIntact && owner.presence!=="away" && aboard(v,owner)) {
    const current=await vehicleAt(v.vehicleRecordId);
    await observe({...data,position:current.position},[owner.entityId]);
    const alert=state=>salienceSignals.push({actorId:owner.entityId,emitterId:"vehicle_alert",text:v.label+" · "+state});
    if (v.propulsion!=="sail" && v.fuelPct<=10) alert("low_fuel");
    if (v.conditionPct<=15) alert("vehicle_damage");
  }
  return {...await save("fleet_records",v.vehicleRecordId,data,"Daily wear · "+v.label),salienceSignals};
}
`;
