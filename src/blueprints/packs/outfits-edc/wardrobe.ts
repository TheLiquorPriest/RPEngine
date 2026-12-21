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
async function inspectSet(set,activate) {
  const actor=await live(set.ownerEntityId,"person");
  const items=new Map(),garments=new Map();
  let grams=0;
  for (const itemId of set.itemEntityIds) {
    const item=await live(itemId,"item","container");
    if (activate) await reachable(item,actor);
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
