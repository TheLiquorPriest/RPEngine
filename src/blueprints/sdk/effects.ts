// CORE §§2, 4, 9.1. Fold each envelope into the next guest's snapshot and
// emit one reversible set of final values, even when several hooks touch a key.
import { listTier1Slots, upsertTier1Slot, type WorkingSlot } from "../../minds/tiers/seat";
import { readBlueprintMounts, type BlueprintMount } from "./store";
import type { BlueprintSuccess } from "./cascade";
import type { TransactionSql } from "postgres";
import { readCut, storyRevisions, type Cut, type EntityState } from "../../kernel/cow/read";
import { captureBlueprintDeltas, type BlueprintDelta, type Delta, type StoryHorizon } from "../../kernel/cow/projections";
import { revision } from "../../kernel/cow/write";
import { portalAt } from "../../kernel/spatial";
import { kernelValidators } from "../../kernel/types";
import { evaluateMacro } from "../../macros/evaluator/evaluate";
import { lookupPath } from "../forge/validate";
import type { BlueprintAudience } from "../viewspec";
import type { BlueprintBundle, CausalEnvelope } from "./schema";
import { archetypeDelta, componentDelta, type loadSnapshot, type TickKey } from "./store";

export function worded(template: string, values: object, c: Cut, seat: string, seed: bigint, audience?: BlueprintAudience) {
  const pov = audience==="pov_actor";
  return evaluateMacro(template,{
    worldId:c.worldId,branchId:c.branchId,realityId:c.realityId,asOfTurnSeq:c.asOfTurnSeq,viewerSeatId:seat,
    viewerRole:pov ? "character" : "GM",veilState:pov ? "down" : "open",surface:"receipt",
    outputEncoding:"plain_text",prngSeed:seed,maxDepth:8,maxWikiTransclusionDepth:4,maxExpandedBytes:131072,
  },{
    lookup(scope,query) {
      if (scope!=="blueprint" || query.kind!=="path") return;
      const value = lookupPath(values,query.path);
      if (typeof value==="string" || typeof value==="boolean" || typeof value==="number" || kernelValidators.scalarAmount.check(value))
        return { value,visibility:"public" };
    },
    resolveSeats:name=>name===seat ? [seat] : [],
  }).resolvedText;
}

export class CascadeEffects {
  readonly edits = new Map<string,BlueprintDelta>();
  readonly ticks = new Map<string,TickKey>();
  readonly signals: (NonNullable<CausalEnvelope["salienceSignals"]>[number] & { blueprintId:string })[] = [];
  private readonly entities = new Map<string,EntityState>();
  private readonly portals = new Map<string,NonNullable<CausalEnvelope["portalModifiers"]>[number]>();
  private readonly horizons = new Map<string,NonNullable<CausalEnvelope["horizonUpdates"]>[number]>();
  constructor(readonly c: Cut, readonly snapshot: Awaited<ReturnType<typeof loadSnapshot>>) {}

  hasChanges(): boolean {
    return this.edits.size > 0 || this.ticks.size > 0 || this.entities.size > 0 ||
      this.portals.size > 0 || this.horizons.size > 0 || this.signals.length > 0;
  }

  private entity(id: string) {
    const entity = this.snapshot.entities.find(e=>e.entityId===id);
    if (!entity) throw new RangeError("Entity outside the selected live snapshot");
    if (!this.entities.has(id)) this.entities.set(id,structuredClone(entity));
    return entity;
  }

  apply(b: BlueprintBundle, e: CausalEnvelope) {
    const deaths=new Set<string>();
    const {components,archetypes} = this.snapshot;
    for (const write of e.componentWrites ?? []) {
      const {entityId,componentId,data} = write;
      if (!this.snapshot.entities.some(e=>e.entityId===entityId)) throw new RangeError("Component outside the selected live snapshot");
      const delta = componentDelta(b,this.c,entityId,componentId,data);
      this.edits.set(JSON.stringify(delta.key),delta);
      const index = components.findIndex(v=>v.blueprintId===b.id && v.entityId===entityId && v.componentId===componentId);
      components[index<0 ? components.length : index] = { ...write,blueprintId:b.id,semver:b.semver,
        turnSeq:this.c.seq+1,realityId:this.c.realityId };
    }
    for (const write of e.archetypeWrites ?? []) {
      const delta = archetypeDelta(b,write);
      this.edits.set(JSON.stringify(delta.key),delta);
      const index = archetypes.findIndex(a=>a.blueprintId===b.id && a.archetypeId===write.archetypeId);
      archetypes[index<0 ? archetypes.length : index] = { ...write,blueprintId:b.id };
    }
    for (const patch of e.entityPatches ?? []) {
      const target = this.entity(patch.entityId);
      if (target.aliveOrIntact && patch.aliveOrIntact===false) deaths.add(patch.entityId);
      Object.assign(target,patch,patch.attributes && {attributes:{...target.attributes,...patch.attributes}});
    }
    for (const {entityId,authority,revoke} of e.authorityGrants ?? []) {
      const entity = this.entity(entityId);
      const current = entity.competence ?? { entityId,backgroundLensIds:[],domains:{},hardLimitations:[],authorityGrants:[] };
      const grants = new Set(current.authorityGrants);
      if (revoke) grants.delete(authority);
      else grants.add(authority);
      entity.competence = { ...current,authorityGrants:[...grants] };
    }
    for (const signal of e.salienceSignals ?? []) {
      const source = b.salienceEmitters?.find(d=>d.emitterId===signal.emitterId);
      if (!source || !this.snapshot.entities.some(e=>e.entityId===signal.actorId)) throw new Error("Invalid salience signal");
      if (this.signals.filter(s=>s.actorId===signal.actorId && s.blueprintId===b.id &&
        s.emitterId===signal.emitterId).length>=source.maxSlotsPerActor) throw new RangeError("Salience slots exceeded");
      this.signals.push({...signal,blueprintId:b.id});
    }
    for (const p of e.portalModifiers ?? []) this.portals.set(p.portalId,p);
    for (const h of e.horizonUpdates ?? []) this.horizons.set(h.horizonId,h);
    return deaths;
  }

  async project(tx: TransactionSql, receiptId: string, clockMs: number) {
    const {c} = this;
    const changes = [...this.edits.values()];
    for (const t of this.ticks.values()) changes.push({
      kind:"tick",key:{ blueprint_id:t.blueprintId,reality_id:c.realityId,schedule_id:t.scheduleId,
        entity_id:t.entityId,period_key:t.periodKey },value:{ receipt_id:receiptId,settled_at_clock_ms:clockMs },
    });
    const captured = await captureBlueprintDeltas(tx,c,changes);
    const before: Delta = { blueprints:captured.local }, after: Delta = { blueprints:captured.after };
    const targetEntityIds = changes.flatMap(d=>"entity_id" in d.key ? [d.key.entity_id] : []);
    if (this.entities.size) {
      before.revisions = [...this.entities.values()].map(e=>revision(c,e));
      after.revisions = this.snapshot.entities.filter(e=>this.entities.has(e.entityId)).map(e=>revision(c,e));
    }
    for (const {portalId,permeability} of this.portals.values()) {
      const old = await portalAt(tx,c,portalId);
      if (!old || old.fromRealityId!==c.realityId || permeability.acoustic.attenuationDb<0) throw new Error("Invalid portal");
      (before.portals ??= []).push(old);
      (after.portals ??= []).push({...old,permeability});
      targetEntityIds.push(old.fromPlaceId,old.toPlaceId);
    }
    for (const edit of this.horizons.values()) {
      const [old] = await tx<StoryHorizon[]>`SELECT horizon_id AS "horizonId",kind,title,payload_jsonb AS payload,
        due_clock_ms AS "dueClockMs",discovered_by_seat_ids AS "discoveredBySeatIds",deleted
        FROM (${storyRevisions(tx,c,{ horizonId:edit.horizonId })}) s WHERE NOT deleted LIMIT 1`;
      if (old && old.kind!==edit.kind) throw new Error("Horizon kind changed");
      const next = { ...edit,payload:{ ...old?.payload,...edit.payload },dueClockMs:edit.dueClockMs ?? old?.dueClockMs ?? null,
        discoveredBySeatIds:edit.discoveredBySeatIds ?? old?.discoveredBySeatIds ?? [],deleted:false };
      (before.horizons ??= []).push(old ?? {...next,deleted:true});
      (after.horizons ??= []).push(next);
    }
    return { before,after,targetEntityIds,beforeAfterDiff:{ before:{...before,blueprints:captured.visible},after:{...after} } };
  }
}

export async function writePressures(tx:TransactionSql,ref:{worldId:string;branchId:string;takeId?:string},result:BlueprintSuccess,mounts?:BlueprintMount[]) {
  if (result.dryRun || !result.salienceSignals.length) return;
  const turn=(await readCut(tx,{worldId:ref.worldId,branchId:ref.branchId})).headTurnSeq;
  const bundles = new Map((mounts ?? await readBlueprintMounts(tx,ref)).map(m=>[m.blueprintId,m.bundle]));
  const byActor = new Map<string,WorkingSlot[]>();
  for (const {actorId,blueprintId,emitterId,text} of result.salienceSignals) {
    const key={worldId:ref.worldId,branchId:ref.branchId,actorId,callerRole:"Keeper" as const,takeId:ref.takeId};
    const slots = byActor.get(actorId) ?? await listTier1Slots(tx,key);
    const emitters = bundles.get(blueprintId)?.salienceEmitters;
    const capacity = emitters?.find(e=>e.emitterId===emitterId)?.maxSlotsPerActor ?? 1;
    // SDK identifiers exclude colons. Keep the source ID intact for readers,
    // and reclaim old UUID slots only when their emitter is unambiguous.
    const prefix = "pressure:"+blueprintId+":"+emitterId+":";
    slots.sort((a,b)=>a.updatedAtTurnSeq-b.updatedAtTurnSeq);
    const owned = slots.filter(s=>s.kind==="material_pressure" && s.sourceBlueprintId===blueprintId &&
      (s.slotId.startsWith(prefix) || (emitters?.length ?? 0)<=1 && !s.slotId.startsWith("pressure:")));
    const match = owned.find(s=>s.text===text);
    const free = Array.from({length:12},(_,i)=>i+1).find(i=>!slots.some(s=>s.slotIndex===i));
    const slotIndex = match?.slotIndex ?? (owned.length>=capacity ? owned[0].slotIndex : free ?? slots.find(s=>s.kind!=="active_plan")?.slotIndex);
    if (!slotIndex) throw new RangeError("No room for a material pressure alongside the active plans");
    const next = await upsertTier1Slot(tx,{...key,slotId:prefix+slotIndex,slotIndex,kind:"material_pressure",
      text,sourceBlueprintId:blueprintId,updatedAtTurnSeq:turn});
    byActor.set(actorId,[...slots.filter(s=>s.slotIndex!==slotIndex),next]);
  }
}
