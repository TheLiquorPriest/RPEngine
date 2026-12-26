// CORE §§3.3, 9.3. Resolve items through present, unlocked parents at the
// moment of a swap. A saved outfit is a plan, never proof of custody.
export const wardrobe = `
function worn(g,isWorn) {
  return {...g,isWorn,wearStatus:isWorn ? "Wearing" : "Stored",slotLabel:labelFor(g.slot),concealmentLabel:labelFor(g.concealment)};
}
function move(entityId,parentEntityId,slot) {
  return {entityId,physicalParent:{mode:"inside",parentEntityId,slot}};
}
async function registerGarment(args) {
  const garmentId=args.garmentId ?? key("garment");
  await fresh("garments",garmentId);
  const item=await live(args.itemEntityId,"item","container");
  await live(args.ownerEntityId,"person");
  const edge=item.physicalParent;
  const isWorn=edge?.mode==="inside" && edge.parentEntityId===args.ownerEntityId && edge.slot==="worn";
  const data=worn({...args,garmentId,slot:args.slot.replace(" ","_"),concealment:args.concealment.replace(" ","_")},isWorn);
  if (isWorn) await checkLayers(args.ownerEntityId,[data]);
  return save("garments",garmentId,data,"Added "+data.label);
}
async function reachable(item,actor,heldOnly=false) {
  const seen=new Set();
  let root=item;
  for (;;) {
    const edge=root.physicalParent;
    if (edge?.mode==="inside" && edge.parentEntityId===actor.entityId) return;
    if (!heldOnly && edge?.mode==="at_place" && edge.pose.placeId===actor.physicalParent?.pose?.placeId) return;
    if (edge?.mode!=="inside" || seen.has(edge.parentEntityId) || seen.size>=32) break;
    seen.add(edge.parentEntityId);
    root=await live(edge.parentEntityId,"item","container");
    if (root.attributes?.locked) break;
  }
  throw Error("Bring "+item.canonicalName+" within reach first.");
}
function checkFit(layers) {
  const occupied=new Set();
  for (const g of layers) {
    if (g.condition==="ruined") throw Error(g.label+" needs repair.");
    const place=g.slot+":"+g.layerOrder;
    if (occupied.has(place)) throw Error("Two garments use the same layer. Change their order first.");
    occupied.add(place);
  }
}
async function checkLayers(ownerEntityId,incoming) {
  const layers=[...incoming];
  for await (const g of rows("garments",{ownerEntityId,statusKey:"Wearing"})) {
    if (!incoming.some(v=>v.garmentId===g.garmentId)) layers.push(g);
  }
  checkFit(layers);
}
async function wearOrRemoveGarment({garmentId,action,concealment}) {
  const g=await find("garments",garmentId);
  const actor=await live(g.ownerEntityId,"person");
  const item=await live(g.itemEntityId,"item","container");
  const wear=action==="wear";
  await reachable(item,actor,!wear);
  if (wear) await checkLayers(g.ownerEntityId,[g]);
  else if (item.physicalParent?.slot!=="worn" || item.physicalParent.parentEntityId!==g.ownerEntityId)
    throw Error("This person is not wearing that item.");
  const next=worn({...g,concealment:concealment ?? g.concealment},wear);
  return {...await save("garments",garmentId,next,(wear ? "Put on " : "Took off ")+g.label),
    entityPatches:[move(g.itemEntityId,g.ownerEntityId,wear ? "worn" : "stowed")]};
}
async function updateItemCondition({garmentId,condition}) {
  const g=await find("garments",garmentId);
  await live(g.itemEntityId,"item","container");
  return save("garments",garmentId,{...g,condition},g.label+" · "+labelFor(condition));
}
// An explicit reach checks physical custody. A note or a saved link
// never refreshes a last-known parent or reveals who might now hold it.
const linkId=(actorId,itemId)=>JSON.stringify([actorId,itemId]);
async function storageRight(actorId,path,vehicleId) {
  let cursor;
  do {
    const page=await bp.queryRelations({rootEntityIds:path,
      types:["legal_owner","presumed_owner","granted_use","leased_to","held_in_trust_for"],cursor,limit:50});
    for (const r of page.items) {
      if (!path.includes(r.toEntityId)) continue;
      if (r.fromEntityId===actorId || await holdsOfficeIn(actorId,r.fromEntityId,"property_access",r.toEntityId) ||
          vehicleId && await holdsOfficeIn(actorId,r.fromEntityId,"fleet_dispatch",[r.toEntityId,vehicleId]))
        return true;
    }
    cursor=page.nextCursor;
  } while (cursor);
  return false;
}
async function aboardStorageVehicle(actor,vehicleId) {
  const edge=actor.physicalParent;
  if (edge?.mode==="inside") return edge.parentEntityId===vehicleId;
  if (edge?.mode!=="at_place") return false;
  return (await bp.readEntity(edge.pose.placeId))?.place?.mobileFrameEntityId===vehicleId;
}
async function reachFor(item,actor,except) {
  const path=[];
  let root=item;
  while (root && root.aliveOrIntact && root.presence!=="away" && !path.includes(root.entityId) &&
    root.entityId!==except && (["item","container"].includes(root.kind) || path.length && root.kind==="vehicle")) {
    if (path.length && root.attributes?.locked) break;
    path.push(root.entityId);
    const edge=root.physicalParent;
    const vehicleId=root.kind==="vehicle" ? root.entityId : undefined;
    const nearby=edge?.mode==="at_place" && edge.pose.placeId===actor.physicalParent?.pose?.placeId &&
      edge.pose.realityId===actor.physicalParent.pose.realityId;
    if ((nearby || vehicleId && await aboardStorageVehicle(actor,vehicleId)) &&
        await storageRight(actor.entityId,path,vehicleId)) return "local";
    if (edge?.mode!=="inside") break;
    if (edge.parentEntityId===actor.entityId) return "held";
    root=await bp.readEntity(edge.parentEntityId);
  }
  throw Error("You cannot reach that item here.");
}
async function remember(ownerEntityId,patch,restSpot=false) {
  const {entityId:itemEntityId,physicalParent:{parentEntityId,slot}}=patch;
  const data={ownerEntityId,itemEntityId,parentEntityId,slot,lastCheckedTurnSeq:input.asOfTurnSeq,restSpot};
  await bp.put("container_links",linkId(ownerEntityId,itemEntityId),data);
  return data;
}
async function swap_outfit_preset({actorId,loadoutId}) {
  const set=await find("edc_loadouts",loadoutId);
  if (set.ownerEntityId!==actorId) throw Error("Choose one of your own outfits.");
  const result=await activate(set);
  for (const patch of result.entityPatches) await remember(actorId,patch);
  return result;
}
async function relocate(actorId,itemId,from,to,action) {
  const actor=await live(actorId,"person"),item=await bp.readEntity(itemId);
  const reach=await reachFor(item,actor),edge=item.physicalParent;
  if (from && (edge.mode!=="inside" || edge.parentEntityId!==from) || action==="rest" && reach!=="held")
    throw Error("Check the item where you last put it.");
  if (to!==actorId) {
    const target=await live(to,"container");
    const location=await reachFor(target,actor,itemId);
    if (target.attributes?.locked || action==="rest" && location!=="local") throw Error("Choose accessible local storage.");
  }
  const garment=(await bp.query("garments",{filters:{uniqueKey:itemId},limit:1})).items[0]?.data;
  const slot=action==="equip" ? (garment ? "worn" : "ready") : "stowed";
  if (edge.mode==="inside" && edge.parentEntityId===to && edge.slot===slot) throw Error("The item is already there.");
  if (garment) {
    if (garment.ownerEntityId!==actorId) throw Error("Choose your own clothing.");
    if (slot==="worn") await checkLayers(actorId,[garment]);
    await bp.put("garments",garment.garmentId,worn(garment,slot==="worn"));
  }
  const patch=move(itemId,to,slot);
  const output=await remember(actorId,patch,action==="rest");
  return {output,entityPatches:[patch],wordedSummary:labelFor(slot)+" · "+item.canonicalName};
}
async function transfer_item_between_containers({actorId,itemEntityId,fromContainerId,toContainerId}) {
  if (fromContainerId===toContainerId) throw Error("Choose a different container.");
  return relocate(actorId,itemEntityId,fromContainerId,toContainerId,"transfer");
}
async function equip_or_stow_edc({actorId,itemEntityId,action}) {
  return relocate(actorId,itemEntityId,null,actorId,action);
}
async function put_away_at_rest_spot({actorId,itemEntityId,restSpotContainerId}) {
  if (restSpotContainerId===actorId) throw Error("Choose a storage container at this stop.");
  return relocate(actorId,itemEntityId,null,restSpotContainerId,"rest");
}
async function annotate_provenance({actorId,itemEntityId,note}) {
  const known=await bp.get("container_links",linkId(actorId,itemEntityId)) ||
    await bp.count("garments",{filters:{ownerEntityId:actorId,parentRecordId:itemEntityId}}) ||
    await bp.count("edc_loadouts",{filters:{ownerEntityId:actorId,tags:[itemEntityId]}});
  if (!known) await reachFor(await bp.readEntity(itemEntityId),await live(actorId,"person"));
  const entryId=key("provenance");
  return save("item_provenance",entryId,{entryId,ownerEntityId:actorId,itemEntityId,note,
    recordedTurnSeq:input.asOfTurnSeq},"Added a provenance note");
}
async function inspectSet(set,activate) {
  const actor=await live(set.ownerEntityId,"person");
  const items=new Map(),garments=new Map();
  let grams=0;
  for (const itemId of set.itemEntityIds) {
    const item=await live(itemId,"item","container");
    if (activate && args.actorId) await reachFor(item,actor);
    else if (activate) await reachable(item,actor);
    items.set(itemId,item);
    grams+=1000*(item.physical?.massKg ?? 0)*(item.physical?.quantity ?? 1);
  }
  const currentCarryGrams=safe(Math.round(grams));
  if (currentCarryGrams>set.maxCarryGrams) throw Error("The selected items exceed the carry limit.");
  for (let i=0;i<set.itemEntityIds.length;i+=50) {
    for await (const g of rows("garments",{parentRecordId:set.itemEntityIds.slice(i,i+50)})) {
      if (g.ownerEntityId!==set.ownerEntityId) throw Error("Select clothing belonging to this person.");
      garments.set(g.itemEntityId,g);
    }
  }
  if (activate) checkFit(garments.values());
  const itemLabel=[...items.values()].map(item=>item.canonicalName).join(", ");
  return {next:{...set,currentCarryGrams,itemLabel},garments,actor};
}
function select(set,isActive) {
  return {...set,isActive,selection:isActive ? "Active" : "Saved"};
}
async function activate(set,previous) {
  const {next,garments,actor}=await inspectSet(set,true);
  const ownerEntityId=actor.entityId;
  const displaced=new Set(previous?.itemEntityIds ?? []);
  const patches=new Map();
  for await (const old of rows("edc_loadouts",{ownerEntityId,statusKey:"Active"})) {
    if (old.loadoutId===set.loadoutId) continue;
    await bp.put("edc_loadouts",old.loadoutId,select(old,false));
    for (const id of old.itemEntityIds) displaced.add(id);
  }
  for await (const g of rows("garments",{ownerEntityId,statusKey:"Wearing"})) {
    if (garments.has(g.itemEntityId)) continue;
    displaced.add(g.itemEntityId);
    await bp.put("garments",g.garmentId,worn(g,false));
  }
  for (const id of displaced) {
    if (set.itemEntityIds.includes(id)) continue;
    const edge=(await bp.readEntity(id))?.physicalParent;
    if (edge?.mode==="inside" && edge.parentEntityId===ownerEntityId && ["worn","ready"].includes(edge.slot))
      patches.set(id,move(id,ownerEntityId,"stowed"));
  }
  for (const id of set.itemEntityIds) {
    const g=garments.get(id);
    if (g) await bp.put("garments",g.garmentId,worn(g,true));
    patches.set(id,move(id,ownerEntityId,g ? "worn" : "ready"));
  }
  return {...await save("edc_loadouts",set.loadoutId,select(next,true),"Switched to "+set.title),
    entityPatches:[...patches.values()]};
}
async function saveEdcLoadout(args) {
  const loadoutId=args.loadoutId ?? key("loadout");
  const old=(await bp.get("edc_loadouts",loadoutId))?.data;
  if (old && old.ownerEntityId!==args.ownerEntityId) throw Error("Choose a set belonging to this person.");
  const set={notes:"",...old,...args,loadoutId};
  if (set.isActive) return activate(set,old);
  if (old?.isActive) throw Error("Switch to another set before changing this one.");
  const {next}=await inspectSet(set,false);
  return save("edc_loadouts",loadoutId,select(next,false),"Saved "+set.title);
}
async function switchActiveLoadout({loadoutId}) {
  return activate(await find("edc_loadouts",loadoutId));
}
`;
