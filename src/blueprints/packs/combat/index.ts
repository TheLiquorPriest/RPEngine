// CORE §§3.3, 9.3 #11 and UX §4. A single encounter owner holds the order.
// Participants retain their own condition before and after the exchange.
import { arr, bool, int, lit, num, obj, oneOf, opt } from "@earendil-works/pi-schema";
import { portalPermeabilitySchema } from "../../../kernel/types";
import { defineBlueprint, defineBlueprintTable, text, type BlueprintArchetype, type BlueprintBundle } from "../../sdk/schema";
import { mapGeometry, mapGuestHelper, povVerb, type PackV53Meta } from "../v53-domain";
import { BoardViewSchema } from "../../viewspec";
import { companion, details, fieldsFor, ledger, ownerRef, pageSource, parentRef, person, place, placeRef, record, rules,
  steward, timeline, training, verb } from "../sheets/authoring";

const natural = int({ minimum: 0 });
const wound = obj({ id: text, label: text, severity: oneOf(["minor", "serious", "critical"]) });
const health = {
  maxHealth: int({ minimum: 1 }), currentHealth: natural, wounds: arr(wound), stress: natural, armorClass: int(),
  cover: oneOf(["none", "half", "three_quarters", "full"]),
  stance: oneOf(["standard", "defensive", "aggressive", "incapacitated"]),
  woundLabel: opt(text), coverLabel: opt(text),
};
const combatant = obj(health);
const encounter = obj({
  active: bool(), round: int({ minimum: 1 }), regime: lit("micro_beat"), activeTurnIndex: natural,
  recoveringIds: opt(arr(text, { uniqueItems: true })),
  initiativeOrder: arr(obj({ entityId: text, initiative: int(), actionsRemaining: natural,
    reactionAvailable: bool(), acted: bool() }), { minItems: 2 }),
});
function stencil(archetypeId: string, label: string, maxHealth: number, armorClass: number,
  competenceTags: string[], stance: string, cover: string): BlueprintArchetype {
  return { archetypeId, label, entityKind: "person", competenceTags, defaultComponents: { combatantState: {
    maxHealth, currentHealth: maxHealth, wounds: [], stress: 0, armorClass, stance, cover,
    woundLabel: "Unhurt", coverLabel: cover === "none" ? "No cover" : "Half cover",
  } } };
}
const archetypes = [
  stencil("harbor_watchman", "Harbor watchman", 14, 12, ["patrol", "restraint"], "defensive", "none"),
  stencil("dockside_cutthroat", "Dockside cutthroat", 10, 10, ["stealth", "knives"], "aggressive", "half"),
  stencil("iron_sentinel", "Iron sentinel", 22, 16, ["guard", "shields"], "standard", "none"),
];
const match = { encounterId: text };
const participant = { ...match, entityId: text };
const location = { geometry: opt(mapGeometry), visibleToEntityIds: opt(arr(text,{uniqueItems:true})) };
const battle = obj({ ...match, ...location, hidden: opt(bool()), lens: opt(oneOf(["presumed_self","legal_omniscient"])),
  placeId: text, name: text, status: oneOf(["open","active","ended"]), regime: lit("micro_beat"),
  round: int({ minimum: 1 }), turnEntityId: opt(text), acting: text, sequence: natural });
const fighter = obj({ ...match, ...health, placeId: text, ownerEntityId: text, label: text, encounterName: text, activeKey: opt(text),
  initiative: int(), bonus: int(), status: oneOf(["waiting","turn","ready","down","dead","ended"]), band: text,
  actionsRemaining: natural, reactionAvailable: bool(), vitality: text, board: BoardViewSchema });
const report = obj({ ...match, placeId: text, ownerEntityId: opt(text), title: text, body: text, sequence: int(),
  round: int(), band: opt(text), status: text, turnTags: opt(arr(text)) });
const start = verb("startEncounter","Start encounter","Open a new encounter in Heartbeat time.","gm_steward",
  obj({ placeId: text, name: text, ...location }), battle, "startEncounter");
const join = verb("joinEncounter","Join encounter","Add a participant with a health track and initiative bonus.","gm_steward",
  obj({ ...participant, maxHealth: opt(int({ minimum: 1 })), armorClass: opt(int()), bonus: opt(int()),
    currentHealth: opt(natural), cover: opt(health.cover), stance: opt(health.stance) }),fighter,"joinEncounter");
const stamp = verb("stamp_archetype","Stamp into scene","Apply a bestiary pattern to a new participant.","gm_steward",
  obj({ ...participant, archetypeId: text }),fighter,"stamp");
const roll = verb("rollInitiative","Roll initiative","Roll for new participants and begin the first turn.","gm_steward",
  obj(match),battle,"rollInitiative");
const harm = verb("applyDamageOrHealing","Adjust health","Apply harm or healing without erasing past injuries.","gm_steward",
  obj({ ...participant, kind: oneOf(["damage","healing"]), amount: int({ minimum: 1 }), wound: opt(text) }),fighter,"applyDamageOrHealing");
const next = verb("advanceTurn","Advance turn","Move to the next standing participant.","gm_steward",obj(match),battle,"advanceTurn");
const finish = verb("endEncounter","End encounter","Close the encounter and begin recovery.","gm_steward",obj(match),battle,"endEncounter");
const point = obj({ x: num(), y: num(), z: num() });
// Adjacent rooms have distinct metric origins. The host supplies the live
// portal in the direction of travel with both floor plan landing positions.
const crossing = obj({ portalId: text, fromPlaceId: text, toPlaceId: text, fromPosM: point, toPosM: point,
  permeability: portalPermeabilitySchema });

const act = verb("take_action","Take action","Check reach, cover, action and reaction availability before a strike or maneuver.",
  "gm_steward",obj({ ...participant, targetEntityId: text, action: oneOf(["strike","maneuver"]), rangeMeters: opt(num({ exclusiveMinimum: 0 })),
    reaction: opt(bool()), crossing: opt(crossing) }),obj({ distanceMeters: num(), attackRoll: int(), total: int(), defense: int(),
    hit: bool(), damage: natural, stress: natural, clarity: opt(text) }),"takeAction");
const pick = record("encounterId","Encounter","combat:encounters");
const controls = [
  fieldsFor(start,[place(),{ key: "name", kind: "text", label: "Encounter name", required: true }]),
  fieldsFor(join,[pick,person(),{ key: "maxHealth", kind: "number", label: "Maximum health", step: 1, min: 1, required: true },
    { key: "armorClass", kind: "number", label: "Armor", step: 1 },{ key: "bonus", kind: "number", label: "Initiative bonus", step: 1 }]),
  fieldsFor(stamp,[pick,person(),{ kind: "entity", key: "archetypeId", label: "Archetype", required: true,
    options: archetypes.map(a=>({ id: a.archetypeId, label: a.label })) }]),
  fieldsFor(roll,[pick]),fieldsFor(act,[pick,person(),person("targetEntityId","Target"),
    { key: "action", kind: "enum", label: "Action", options: ["strike","maneuver"], required: true },
    { key: "rangeMeters", kind: "number", label: "Range in meters", min: 0 },{ key: "reaction", kind: "toggle", label: "Reaction" }]),
  fieldsFor(harm,[pick,person(),{ key: "kind", kind: "enum", label: "Change", options: ["damage","healing"], required: true },
    { key: "amount", kind: "number", label: "Points", min: 1, step: 1, required: true },{ key: "wound", kind: "text", label: "Injury" }]),
  fieldsFor(next,[pick]),fieldsFor(finish,[pick]),
];
const refs = [ownerRef,placeRef,parentRef("encounterId","encounters")];
const indexMap = { placeId: "placeId", ownerEntityId: "ownerEntityId", statusKey: "status" };
const tacticalStance = oneOf(["standard","defensive","aggressive"]);
const resource = oneOf(["action","reaction"]);
const sight = { targetEntityId:text, placeId:text, posM:point, cover:health.cover, witnessedTurnSeq:natural,
  woundBand:oneOf(["unhurt","grazed","bloodied","staggered"]) };
const visibility = obj({ ...match, observerEntityId:text, targetEntityId:text, visible:bool() });
export const combatV53Meta: PackV53Meta = {
  workspaceAppId: "character-vitality-endeavors", suiteId: "character_rules",
  verbAuthority: {
    declare_tactical_stance: { authorityTargets: [{ arg: "encounterId", tableId: "encounters" }] },
    commit_stakes_resource: { authorityTargets: [{ arg: "encounterId", tableId: "encounters" }] },
    inspect_cover_and_range: { readOnlyInspection: true, authorityTargets: [{ arg: "encounterId", tableId: "encounters" }] },
  },
  epistemicLenses: ["personal", "witnessed_only", "wound_band"], povAuthorityGrants: [],
  hostEngines: ["WorkspaceShell", "ClockAndTrackGrid", "MapCanvas"],
  artifactContracts: [],
  mapOverlayProjections: [
    {layerId:"tactical",label:"Visible combatants",tableId:"combat_sightings",geometryField:"geometry",
      placeRefField:"placeId",fogPolicy:"witnessed_only"},
  ],
  pressureEmitters: [
    {emitterId:"combat_wound",tableId:"combat_log",lens:"wound_band",templateKey:"combat_injury",fields:["band","round"]},
    {emitterId:"combat_turn",tableId:"combatants",lens:"personal",templateKey:"combat_urgency",
      fields:["status","actionsRemaining","reactionAvailable","stress"]},
  ],
};
export { combatV53Meta as v53Meta };

export const combatBlueprint: BlueprintBundle = defineBlueprint({
  ...rules("combat","Encounters","Initiative, actions, protection and recovery in Heartbeat time."),semver: "2.1.0",
  archetypes, bestiaryTables: [{ tableId: "bestiary", schemaRef: "combatantState" }],
  salienceEmitters: [{ emitterId: "combat_wound", maxSlotsPerActor: 2 },{ emitterId: "combat_turn", maxSlotsPerActor: 1 }],
  components: [{ componentId: "combatantState", schema: combatant },{ componentId: "combatEncounter", schema: encounter }],
  tables: [
    defineBlueprintTable({ tableId: "encounters", schema: battle, audiences: ["pov_actor","gm_steward"], refs: [placeRef,
      { field: "turnEntityId", targetKind: "entity", onDelete: "restrict" }],
      indexMap: { placeId: "placeId", ownerEntityId: "turnEntityId", tags: "visibleToEntityIds", statusKey: "status", sortText: "name", sortNum: "round" },
      omnibarIndex: { label: "name", subtitle: "acting" } }),
    defineBlueprintTable({ tableId: "combatants", schema: fighter, audiences: steward, refs, uniqueBy: "activeKey",
      indexMap: { ...indexMap, parentRecordId: "encounterId", sortNum: "initiative", sortText: "label" }, omnibarIndex: { label: "label", subtitle: "encounterName" } }),
    // Scope each sighting to one witness. An encounter's turn holder cannot
    // inherit the other observers' sightings through a parent record.
    defineBlueprintTable({ tableId:"combat_sightings", schema:obj({...match,...sight,ownerEntityId:text,geometry:opt(mapGeometry)}),
      refs:[...refs,{field:"targetEntityId",targetKind:"entity",onDelete:"cascade"}],
      uniqueBy:["encounterId","ownerEntityId","targetEntityId"],
      indexMap:{ownerEntityId:"ownerEntityId",targetEntityId:"targetEntityId",placeId:"placeId",
        sortNum:"witnessedTurnSeq",sortText:"encounterId"} }),
    // A witnessed encounter does not grant its private injury reports.
    defineBlueprintTable({ tableId: "combat_log", schema: report, refs, indexMap: { ...indexMap, sortNum: "sequence", sortText: "title", tags: "turnTags" },
      omnibarIndex: { label: "title", subtitle: "body" } }),
  ],
  verbs: [start,join,roll,harm,next,finish,stamp,act,
    verb("setCombatVisibility","Update sightline","Record or withdraw one witness’s view of a participant.",
      "gm_steward",visibility,visibility,"setCombatVisibility"),
    povVerb("declare_tactical_stance","Choose a stance","Set your approach for the current exchange.",
      {...match,stance:tacticalStance},obj({stance:tacticalStance})),
    povVerb("commit_stakes_resource","Commit a resource","Spend an available action or reaction on a declared purpose.",
      {...match,resource,purpose:text},obj({resource,actionsRemaining:natural,reactionAvailable:bool()})),
    povVerb("inspect_cover_and_range","Check cover and range","Measure from your position to a witnessed position.",
      {...match,targetEntityId:opt(text)},obj({...sight,distanceMeters:num({minimum:0})}))],
  hooks: [{ hookId: "leaveInitiative", event: "onEntityDeath", priority: 0, minGranularity: "narrative", handlerSource: "death" },
    { hookId: "combat_round_advance", event: "onTurnClose", priority: 0, minGranularity: "detailed", handlerSource: "closeTurn" }],
  viewSpecs: [
    { hostSlot: "world.systems.workspace", specId: "initiative", title: "Encounters", audiences: steward, ...companion,
      workspace: { archetype: "board", query: "fighters", detailQuery: "selected" },
      queries: { fighters: { tableId: "combatants", sortBy: "sortNum", direction: "desc", limit: 24,
        filters: { statusKey: ["waiting","ready","turn","down","dead"] } },
        selected: { tableId: "combatants", filters: { recordId: "$selectedId" } },
        acting: { tableId: "combatants", filters: { statusKey: "turn" }, sortBy: "sortNum", direction: "desc" } },
      $bind: { "BoardView.columns": "acting.board.columns", "ProgressBar.current": "fighters.currentHealth",
        "ProgressBar.max": "fighters.maxHealth", "Health of": "fighters.label", "Selected wounds": "selected.woundLabel",
        "Selected cover": "selected.coverLabel", "Current turn": "acting.label" },
      nodes: [{ type: "BoardView", columns: [], emptyNotice: { type: "EmptyNotice", title: "No active turn", body: "Roll initiative to begin." } },
        details("Current turn","Health of"),{ type: "ProgressBar", label: "Health", current: 0, max: 1 },
        ledger({ label: "Participant", initiative: "Initiative", encounterName: "Encounter", status: "Turn", vitality: "Health", stress: "Stress" },
          "No participants","Start an encounter and choose who joins."),details("Selected wounds","Selected cover"),...controls] },
    { hostSlot: "gm.desk.panel", specId: "bestiary", title: "Encounter log and bestiary", audiences: steward, ...companion,
      queries: { history: { tableId: "combat_log", sortBy: "sortNum", direction: "desc", limit: 16 } },
      nodes: [timeline("No encounters","Start an encounter to follow each exchange."),...controls] },
    { ...companion, hostSlot: "world.systems.workspace", audiences: ["gm_steward", "pov_actor"],
      specId: "encounterHistory", title: "Encounters",
      workspace: { archetype: "timeline", query: "injuries" },
      queries: { injuries: { tableId: "combat_log", sortBy: "sortNum", direction: "desc", filters: { statusKey: "condition" } } },
      $bind: { Condition: "injuries.band" },
      nodes: [details("Condition"),timeline("No injuries","Your condition appears here during an encounter.")] },
    { hostSlot: "play.pov.folio", specId: "health", title: "My injuries", audiences: ["pov_actor"], ...companion,
      queries: { injuries: { tableId: "combat_log", sortBy: "sortNum", direction: "desc",
        filters: { ownerEntityId: "$selectedId", statusKey: "condition" }, limit: 12 } },
      $bind: { Condition: "injuries.band" }, nodes: [details("Condition"),timeline("No injuries","Your condition appears here during an encounter.")] },
  ],
  evolveState: 'row => input.tableId === "encounters" ? encounterVisibility(row) : row',
  guestSource: training + pageSource + mapGuestHelper + `
const patterns = ${JSON.stringify(archetypes)};
function encounterVisibility(e) {
  const visibleToEntityIds=e.visibleToEntityIds ?? e.geometry?.visibleToEntityIds ?? [];
  const hidden=!visibleToEntityIds.length;
  return {...e,visibleToEntityIds,hidden,lens:hidden ? "legal_omniscient" : "presumed_self",
    geometry:e.geometry && {...e.geometry,visibleToEntityIds,lastKnownBy:visibleToEntityIds}};
}
async function encounter(id) {
  const row = await bp.get("encounters",id);
  if (!row || row.data.status==="ended") throw Error("Choose an open encounter.");
  return row.data;
}
async function fighter(id,owner) {
  const row = await bp.get("combatants",keyFor(id,owner));
  if (!row) throw Error("Choose a participant in this encounter.");
  return row.data;
}
async function write(f) {
  const band = f.status==="dead" || f.band==="deceased" ? "deceased" : f.currentHealth===f.maxHealth ? "unhurt" :
    f.currentHealth*4<=f.maxHealth ? "staggered" : f.currentHealth*2<=f.maxHealth ? "bloodied" : "grazed";
  const vitality = f.currentHealth+"/"+f.maxHealth;
  const coverLabel = f.cover==="none" ? "No cover" : words(f.cover)+" cover";
  const woundLabel = f.wounds.map(w=>w.label).join(" · ") || "No wounds";
  const board = {type:"BoardView",columns:[
    {id:"action",label:"Actions",count:1,cards:[{id:"turn",title:f.label,body:f.actionsRemaining+" left · "+f.stance}]},
    {id:"response",label:"Reaction",count:1,cards:[{id:"response",title:f.reactionAvailable ? "Available" : "Spent",body:coverLabel}]},
    {id:"health",label:"Condition",count:1,cards:[{id:"health",title:band,body:vitality+" · "+woundLabel}]}
  ],emptyNotice:{type:"EmptyNotice",title:"No active turn",body:"Roll initiative to begin."}};
  const data = {...f,board,band,vitality,coverLabel,woundLabel};
  await bp.put("combatants",keyFor(f.encounterId,f.ownerEntityId),data);
  return data;
}
async function log(e,body,f) {
  const sequence = ++e.sequence, ownerEntityId = f?.ownerEntityId;
  // The same receipt can run several hooks in separate guests. Count its
  // staged rows through the tag index, independent of encounter or actor.
  const turn = snapshot.asOfStateSeq+1, turnTags = ["turn:"+turn];
  const stepIndex = await bp.count("combat_log",{filters:{tags:turnTags}});
  const row = {encounterId:e.encounterId,placeId:e.placeId,round:e.round,title:e.name+" · Round "+e.round,
    sequence:turn*1000+stepIndex,turnTags,status:f ? "condition" : "exchange",ownerEntityId,body,band:f?.band};
  e=encounterVisibility(e);
  await bp.put("encounters",e.encounterId,e);
  await bp.put("combat_log",keyFor(e.encounterId,sequence),row);
  return {output:e,wordedSummary:body};
}
async function startEncounter() {
  const {placeId,name} = args;
  const place=await requireEntity(placeId,"place");
  const geometry=placePoint(place,args.geometry,name);
  const encounterId = keyFor(placeId,snapshot.asOfStateSeq+1);
  return log({encounterId,placeId,name,geometry,visibleToEntityIds:args.visibleToEntityIds,regime:"micro_beat",round:1,status:"open",acting:"Awaiting initiative",sequence:0},
    "Started "+name);
}
async function joinEncounter() { return enroll(); }
async function enroll(pattern) {
  const {entityId,encounterId} = args, e = await encounter(encounterId);
  const actor = await requireEntity(entityId,"person");
  if (!actor.aliveOrIntact || actor.presence==="away") throw Error("Participant unavailable.");
  if (await bp.get("combatants",keyFor(encounterId,entityId))) throw Error("Already participating.");
  const maxHealth = args.maxHealth ?? 10, currentHealth = args.currentHealth ?? maxHealth;
  if (currentHealth>maxHealth || !currentHealth || args.stance==="incapacitated") throw Error("Choose a standing participant.");
  const base = pattern?.defaultComponents?.combatantState ?? {maxHealth,currentHealth,wounds:[],stress:0,
    armorClass:args.armorClass ?? 10,cover:args.cover ?? "none",stance:args.stance ?? "standard"};
  const output = await write({...base,ownerEntityId:entityId,placeId:actor.physicalParent?.pose?.placeId ?? e.placeId,encounterId,
    label:actor.canonicalName,encounterName:e.name,activeKey:entityId,status:"waiting",bonus:args.bonus ?? 0,initiative:0,
    actionsRemaining:0,reactionAvailable:false});
  const wordedSummary = output.label+" joined "+e.name;
  e.visibleToEntityIds = [...new Set([...(e.visibleToEntityIds ?? []), entityId])];
  await log(e,wordedSummary,output);
  const entityPatches = pattern ? [competencePatch(actor,pattern.competenceTags.map(k=>[k,"competent",pattern.label]))] : [];
  return {output,wordedSummary,entityPatches};
}
async function stamp() {
  const pattern = patterns.find(p=>p.archetypeId===args.archetypeId);
  if (!pattern) throw Error("Choose a bestiary pattern.");
  return enroll(pattern);
}
async function rotate(e,previous) {
  let first, next, passed = !previous;
  for await (const {data:f} of records("combatants",{parentRecordId:e.encounterId},{sortBy:"sortNum",direction:"desc"})) {
    if (f.ownerEntityId===previous) passed=true;
    else if (passed && f.status==="ready") { next=f; break; }
    if (!first && f.status==="ready") first=f;
  }
  if (!next && first) { next=first; if (previous) e.round++; }
  e.turnEntityId=next?.ownerEntityId;
  e.acting=next?.label ?? "No one standing";
  if (next) await write({...next,status:"turn",actionsRemaining:1,reactionAvailable:true});
}
async function rollInitiative() {
  const e = await encounter(args.encounterId);
  let count = 0;
  for await (const {data:f} of records("combatants",{parentRecordId:e.encounterId,statusKey:"waiting"})) {
    await write({...f,initiative:bp.roll(20)+f.bonus,status:"ready",reactionAvailable:true});
    count++;
  }
  if (!count) throw Error("Add a new participant before rolling initiative.");
  e.status="active";
  if (!e.turnEntityId) await rotate(e);
  return turnLog(e,"Rolled initiative · "+e.acting+" acts first");
}
async function turnLog(e,summary) {
  const result=await log(e,summary);
  if (e.turnEntityId) {
    const f=await fighter(e.encounterId,e.turnEntityId);
    await requireEntity(e.turnEntityId,"person");
    result.salienceSignals=[{actorId:e.turnEntityId,emitterId:"combat_turn",text:f.coverLabel+" · "+f.band}];
  }
  return result;
}
async function advance(id) {
  const e = await encounter(id);
  if (!e.turnEntityId) throw Error("No active turn.");
  const f = await fighter(id,e.turnEntityId);
  await write({...f,status:"ready",actionsRemaining:0});
  await rotate(e,f.ownerEntityId);
  return turnLog(e,"Round "+e.round+" · "+e.acting);
}
async function advanceTurn() { return advance(args.encounterId); }
async function closeTurn() {
  const advanced = [],salienceSignals=[];
  for await (const {data:e} of records("encounters",{statusKey:"active"})) {
    if (e.turnEntityId && (!event.entityId || event.entityId===e.placeId || event.entityId===e.turnEntityId)) {
      const result=await advance(e.encounterId);
      advanced.push(result.output);
      salienceSignals.push(...result.salienceSignals ?? []);
    }
  }
  return {output:{advanced},salienceSignals};
}
async function changeHealth(e,f,delta,reason,death=false) {
  if (f.status==="dead") throw Error("This participant has died.");
  const currentHealth=Math.max(0,Math.min(f.maxHealth,f.currentHealth+delta));
  const wounds=[...f.wounds];
  if (delta<0) {
    const severity=!currentHealth ? "critical" : currentHealth*2<=f.maxHealth ? "serious" : "minor";
    wounds.push({id:keyFor(f.ownerEntityId,wounds.length),label:reason ?? severity+" wound",severity});
  }
  const status=death ? "dead" : !currentHealth ? "down" : f.status==="down" ?
    (e.status==="open" ? "waiting" : "ready") : f.status;
  const output = await write({...f,currentHealth,wounds,status,
    stance:!currentHealth ? "incapacitated" : f.stance==="incapacitated" ? "standard" : f.stance,
    ...(!currentHealth && {actionsRemaining:0,reactionAvailable:false})});
  if (!currentHealth && e.turnEntityId===f.ownerEntityId) await rotate(e,f.ownerEntityId);
  if (currentHealth && !e.turnEntityId && e.status==="active" && status==="ready") await rotate(e);
  const wordedSummary = f.label+" · "+output.band;
  await log(e,wordedSummary,output);
  return {output,wordedSummary};
}
async function applyDamageOrHealing() {
  const e = await encounter(args.encounterId), f=await fighter(e.encounterId,args.entityId);
  return changeHealth(e,f,args.kind==="damage" ? -args.amount : args.amount,args.wound);
}
async function death() {
  if (!event.entityId) throw Error("Missing character for the change in initiative.");
  const removed=[];
  for await (const {data:f} of records("combatants",{ownerEntityId:event.entityId,statusKey:["ready","turn","waiting","down"]})) {
    const e = await encounter(f.encounterId);
    await changeHealth(e,f,-f.currentHealth,"Fatal injury",true);
    removed.push(e.encounterId);
  }
  return {output:{removed}};
}
async function endEncounter() {
  const e = await encounter(args.encounterId);
  for await (const {data:f} of records("combatants",{parentRecordId:e.encounterId})) {
    await write({...f,status:"ended",activeKey:undefined,actionsRemaining:0,reactionAvailable:false,stress:Math.max(0,f.stress-1)});
  }
  for await (const row of records("combat_sightings",{sortText:e.encounterId}))
    await bp.tombstone("combat_sightings",row.recordId);
  e.status="ended"; e.turnEntityId=undefined; e.acting="Encounter ended";
  return log(e,"Ended "+e.name);
}
function distance(a,b) {
  return Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z);
}
function requireActiveFighter(f,encounterId,actorId) {
  if (f.ownerEntityId!==actorId || f.encounterId!==encounterId || !["turn","ready"].includes(f.status))
    throw Error("Join this exchange before acting.");
}
async function personalTurn(encounterId,actorId) {
  const f=await fighter(encounterId,actorId);
  requireActiveFighter(f,encounterId,actorId);
  const e=await encounter(encounterId);
  if (e.status!=="active") throw Error("Wait for initiative.");
  return {e,f};
}
async function declare_tactical_stance({actorId,encounterId,stance}) {
  const {e,f}=await personalTurn(encounterId,actorId);
  if (e.turnEntityId!==actorId || !f.actionsRemaining) throw Error("Choose a stance before acting on your turn.");
  const next=await write({...f,stance});
  const wordedSummary=words(stance)+" stance";
  await log(e,wordedSummary,next);
  return {output:{stance},wordedSummary};
}
async function commit_stakes_resource({actorId,encounterId,resource,purpose}) {
  const {e,f}=await personalTurn(encounterId,actorId);
  const reaction=resource==="reaction";
  if (reaction ? !f.reactionAvailable || !e.turnEntityId || e.turnEntityId===actorId :
      e.turnEntityId!==actorId || !f.actionsRemaining) throw Error("That resource is unavailable.");
  const next=await write({...f,...(reaction ? {reactionAvailable:false} : {actionsRemaining:f.actionsRemaining-1})});
  const wordedSummary="Committed "+resource+" · "+purpose;
  await log(e,wordedSummary,next);
  return {output:{resource,actionsRemaining:next.actionsRemaining,reactionAvailable:next.reactionAvailable},wordedSummary};
}
async function combatPose(id) {
  const actor=await requireEntity(id,"person"),pose=actor.physicalParent?.pose;
  if (!pose?.posM || actor.presence==="away" || pose.realityId!==snapshot.realityId)
    throw Error("A local position is needed to measure range.");
  return pose;
}
function sighting(f,pose) {
  if (!["unhurt","grazed","bloodied","staggered"].includes(f.band)) throw Error("No current sighting.");
  return {targetEntityId:f.ownerEntityId,placeId:pose.placeId,posM:pose.posM,cover:f.cover,
    woundBand:f.band,witnessedTurnSeq:snapshot.asOfTurnSeq};
}
async function hasOtherSighting(encounterId,observerEntityId) {
  for await (const {data} of records("combat_sightings",{ownerEntityId:observerEntityId,sortText:encounterId})) {
    if (data.encounterId===encounterId && data.ownerEntityId===observerEntityId) return true;
  }
  return false;
}
async function setCombatVisibility() {
  const {encounterId,observerEntityId,targetEntityId,visible}=args;
  const key=keyFor(encounterId,observerEntityId,targetEntityId);
  if (visible) {
    const e=await encounter(encounterId);
    if (e.status!=="active") throw Error("Wait for initiative.");
    const obs=(await bp.get("combatants",keyFor(encounterId,observerEntityId)))?.data;
    if (obs) requireActiveFighter(obs,encounterId,observerEntityId);
    const f=await fighter(encounterId,targetEntityId);
    const a=await combatPose(observerEntityId),b=await combatPose(targetEntityId);
    if (a.placeId!==b.placeId || (!obs && a.placeId!==e.placeId)) throw Error("Choose a target within the local sightline.");
    const geometry=mapPoint(b.posM,f.label,{entityId:targetEntityId,visibleToEntityIds:[observerEntityId]});
    await bp.put("combat_sightings",key,{encounterId,ownerEntityId:observerEntityId,geometry,...sighting(f,b)});
    e.visibleToEntityIds = [...new Set([...(e.visibleToEntityIds ?? []), observerEntityId])];
    await bp.put("encounters",e.encounterId,encounterVisibility(e));
  } else {
    if (!await bp.get("combat_sightings",key)) throw Error("No current sighting.");
    await bp.tombstone("combat_sightings",key);
    const e=(await bp.get("encounters",encounterId))?.data;
    if (e) {
      const enrolled=!!(await bp.get("combatants",keyFor(encounterId,observerEntityId)));
      if (!enrolled && !await hasOtherSighting(encounterId,observerEntityId)) {
        e.visibleToEntityIds=(e.visibleToEntityIds ?? []).filter(id=>id!==observerEntityId);
        await bp.put("encounters",e.encounterId,encounterVisibility(e));
      }
    }
  }
  return {output:args,wordedSummary:visible ? "Recorded a sighting" : "Sightline lost"};
}
async function inspect_cover_and_range({actorId,encounterId,targetEntityId=actorId}) {
  const {f}=await personalTurn(encounterId,actorId),pose=await combatPose(actorId);
  // Never fetch an opponent's live position or health on a player's read.
  let seen;
  if (targetEntityId===actorId) seen=sighting(f,pose);
  else {
    const row=(await bp.get("combat_sightings",keyFor(encounterId,actorId,targetEntityId)))?.data;
    if (row?.ownerEntityId!==actorId || row.targetEntityId!==targetEntityId || row.encounterId!==encounterId ||
        row.placeId!==pose.placeId || row.witnessedTurnSeq!==snapshot.asOfTurnSeq) throw Error("No current sighting.");
    const {placeId,posM,cover,woundBand,witnessedTurnSeq}=row;
    seen={targetEntityId,placeId,posM,cover,woundBand,witnessedTurnSeq};
  }
  const distanceMeters=distance(pose.posM,seen.posM);
  return {output:{...seen,distanceMeters},wordedSummary:words(seen.cover)+" cover · "+seen.woundBand};
}
async function takeAction() {
  const {entityId,targetEntityId,encounterId,action,reaction,crossing,rangeMeters=1.5} = args;
  const e = await encounter(encounterId), attacker = await fighter(encounterId,entityId), target = await fighter(encounterId,targetEntityId);
  if (entityId===targetEntityId || ![attacker,target].every(f=>["ready","turn"].includes(f.status)) ||
    (reaction ? !attacker.reactionAvailable || e.turnEntityId!==targetEntityId : e.turnEntityId!==entityId || !attacker.actionsRemaining))
    throw Error("Action unavailable.");
  if (target.cover==="full") throw Error("Full cover.");
  const a = (await requireEntity(entityId,"person")).physicalParent?.pose;
  const b = (await requireEntity(targetEntityId,"person")).physicalParent?.pose;
  if (!a?.posM || !b?.posM || a.realityId!==b.realityId) throw Error("Missing shared metric position.");
  let distanceMeters=distance(a.posM,b.posM), clarity;
  if (a.placeId!==b.placeId) {
    if (crossing?.fromPlaceId!==a.placeId || crossing.toPlaceId!==b.placeId) throw Error("Missing connecting passage.");
    const {traversal,visual,acoustic}=crossing.permeability;
    distanceMeters=distance(a.posM,crossing.fromPosM)+distance(b.posM,crossing.toPosM);
    if (traversal.state!=="open" || traversal.clearanceM===0 || ["opaque","obscured"].includes(visual.state) ||
      visual.ambientLux===0 || distanceMeters>(visual.lineOfSightMaxM ?? Infinity)) throw Error("Passage blocked.");
    const db=62-20*Math.log10(Math.max(1,distanceMeters))-acoustic.attenuationDb;
    clarity=db>=38 ? "clear" : db>=24 ? "muffled" : "visual_only";
  } else if (crossing) throw Error("Unexpected passage.");
  if (distanceMeters>rangeMeters) throw Error("Beyond reach.");
  const attackRoll=bp.roll(20), total=attackRoll+(attacker.stance==="aggressive" ? 2 : 0);
  const defense=target.armorClass+({none:0,half:2,three_quarters:5})[target.cover]+
    (target.stance==="defensive" ? 2 : target.stance==="aggressive" ? -2 : 0);
  const hit=attackRoll===20 || attackRoll!==1 && total>=defense;
  const damage=hit && action==="strike" ? bp.roll(6)*(attackRoll===20 ? 2 : 1) : 0;
  const stress=target.stress+(hit ? action==="maneuver" ? 2 : 1 : 0);
  await write({...attacker,...(reaction ? {reactionAvailable:false} : {actionsRemaining:0})});
  const wordedSummary = attacker.label+" · "+(hit ? damage ? "Hit for "+damage : "Cover lost" : "Miss");
  if (hit) await changeHealth(e,{...target,stress,cover:action==="maneuver" ? "none" : target.cover},-damage);
  await log(e,wordedSummary);
  const salienceSignals = damage && (target.currentHealth-damage)*2<=target.maxHealth ?
    [{actorId:targetEntityId,emitterId:"combat_wound",text:"Serious wound"}] : [];
  return {output:{distanceMeters,attackRoll,total,defense,hit,damage,stress,clarity},wordedSummary,salienceSignals};
}
`,
});
