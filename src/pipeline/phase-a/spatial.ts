// CORE §§3.3, 6.2–3. Replay the historical pose, weather, floor and portal
// cut for changed prose, using the same kernel primitive as live whispers.
import { computeWeatherPortalPermeability, packV54, briefSlots, type BlueprintBundle } from "../../blueprints";
import { blueprintRows } from "../../kernel/cow/projections";
import { effective, lineage, readCut } from "../../kernel/cow/read";
import { getPlaceFloorPlan } from "../../kernel/spatial";
import { solveActorSensoryEnvelope, solveSensoryEnvelope, type SensoryInput } from "../../kernel/spatial/sensory";
import { KernelSupervisor } from "../../supervisor";
import { extractAndStripThoughtSpans } from "../prose";
import { problem, type Beat, type BranchRef, type DB, type Witness } from "./store";

export interface MuffledAcousticToken {
  readonly durationBand:"brief"|"short"|"extended";
  readonly volumePitchBand:"hushed"|"steady"|"raised"|"sharp";
  readonly voiceFamiliarity:"unknown"|"familiar_guess"|"recognized";
  readonly guessedActorId?:string;
  readonly cadenceTag?:"urgent"|"argumentative"|"laughter"|"sobbing"|"measured";
}
export function muffledToken(text:string,voice:SensoryInput["voice"]="normal_speech"):MuffledAcousticToken {
  const words=text.trim().split(/\s+/u,26).length;
  return {durationBand:words<6?"brief":words<=25?"short":"extended",voiceFamiliarity:"unknown",
    volumePitchBand:voice==="whisper"?"hushed":voice==="normal_speech"?"steady":"raised"};
}

// Only reconstruct the acoustic fields. Legacy rows may contain raw words.
export function acousticCue(value:string):MuffledAcousticToken {
  if (value.startsWith("{")) {
    let cue:unknown;
    try { cue=JSON.parse(value); } catch { return muffledToken(value); }
    const token=cue as MuffledAcousticToken;
    if (token && ["brief","short","extended"].includes(token.durationBand) &&
      ["hushed","steady","raised","sharp"].includes(token.volumePitchBand))
      return {durationBand:token.durationBand,volumePitchBand:token.volumePitchBand,voiceFamiliarity:"unknown"};
  }
  return muffledToken(value);
}

export async function projectWitnesses(sql:DB,ref:BranchRef,beat:Beat,asOfStateSeq:number,
  voice:SensoryInput["voice"]="normal_speech",focusActorId?:string,members?:ReadonlySet<string>) {
  const text=extractAndStripThoughtSpans(beat.prose).publicProse;
  if (!text.trim() || !beat.placeId) return [];
  const origin=beat.placeId,w=ref.worldId;
  const cut=await readCut(sql,{worldId:w,branchId:ref.branchId,asOfStateSeq});
  const h={cut,r:cut.realityId,at:asOfStateSeq};
  const actorId=focusActorId ?? beat.speakerSpans?.[0]?.speakerEntityId ?? beat.sceneFocalizerActorId ?? "";
  const [speaker]=actorId ? await sql`SELECT physical_parent->'pose' pose,physical_parent->>'mode' parent FROM (${effective(sql,cut,{kind:"person"},actorId)}) e
    WHERE NOT deleted AND place_id=${origin} LIMIT 1` : [];
  if (actorId && !speaker) return [];
  const source:SensoryInput["source"]=speaker?.pose ?? {realityId:h.r,placeId:origin};
  await using supervisor=new KernelSupervisor();
  const paths = await sql`with recursive portals as (select distinct on(portal_id) p.*,
      jsonb_build_object('traversal',p.traversal_jsonb,'visual',p.visual_jsonb,
        'acoustic',jsonb_build_object('attenuationDb',p.attenuation_db)) AS permeability from (${lineage(sql,h.cut)}) l
    join rpe_v5.rpe_portal p on p.branch_id=l.branch_id and p.state_seq<=l.max_seq where p.world_id=${w}
    order by portal_id,ord desc,p.state_seq desc), edges as (
      select from_reality_id a,from_place_id x,to_reality_id z,to_place_id y,permeability p,portal_id from portals where not deleted
      union all select to_reality_id,to_place_id,from_reality_id,from_place_id,permeability,portal_id from portals where bidirectional and not deleted),
    reach(reality_id,place_id,passages,hops) as (select ${h.r}::text,${origin}::text,'[]'::jsonb,0
      union all select z,y,passages||jsonb_build_array(jsonb_build_object('base',p,'id',portal_id,'from',x,'to',y)),hops+1 from reach join edges on a=reality_id and x=place_id
      where hops<2 and (z,y)<>(${h.r},${origin}))
    select * from reach order by hops,place_id,reality_id limit 201`;
  const mounts=await sql<{blueprint_id:string;enabled:boolean;granularity:string;v54:BlueprintBundle["v54"]}[]>`
    select blueprint_id,enabled,granularity,bundle_jsonb->'v54' v54 from (${blueprintRows(sql,h.cut,"mount")}) m
    where bundle_jsonb#>'{v54,actorBriefProjectors}' is not null order by blueprint_id limit 201`;
  if (mounts.length>200) throw new RangeError("Blueprint snapshot exceeds the mount budget");
  type Base=SensoryInput["portals"][number];
  type Sky=Parameters<typeof computeWeatherPortalPermeability>[1] & {outdoorPortals:{portalId:string;basePermeability:Base}[]};
  const weather=new Map<string,Sky>();
  const places=[...new Set(paths.filter(p=>p.reality_id===h.r).map(p=>String(p.place_id)))];
  const bases=new Map<string,Base>();
  for (const m of mounts) for (const p of packV54(m).actorBriefProjectors ?? []) {
    if (p.slot!==briefSlots.weather || p.matchMode!=="place") continue;
    const enabled=m.enabled && m.granularity!=="off";
    const rows=await sql`select place_id,data_jsonb from (${blueprintRows(sql,h.cut,"record",
      {blueprintId:m.blueprint_id,componentId:p.tableId})}) sky where place_id=any(${places}::text[])
      ${p.includeStatuses ? sql`and status_key=any(${[...p.includeStatuses]}::text[])` : sql``}
      ${p.excludeStatuses ? sql`and coalesce(status_key,'')<>all(${[...p.excludeStatuses]}::text[])` : sql``}
      order by place_id,record_id limit 201`;
    if (rows.length>200) throw new RangeError("Too many local sky records");
    for (const r of rows) {
      const sky=r.data_jsonb as Sky;
      if (!Number.isFinite(sky.ambientNoiseDb) || !Number.isFinite(sky.visibilityMeters)) continue;
      for (const portal of sky.outdoorPortals ?? []) {
        if (enabled || !bases.has(portal.portalId)) bases.set(portal.portalId,portal.basePermeability);
      }
      if (enabled) weather.set(r.place_id,sky);
    }
  }
  function passage({base,id,from,to}:{base:Base;id:string;from:string;to:string}) {
    const skies=[weather.get(from),weather.get(to)].filter((s):s is Sky=>!!s);
    const sky=skies.sort((a,b)=>b.ambientNoiseDb-a.ambientNoiseDb || a.visibilityMeters-b.visibilityMeters)[0];
    const dry=bases.get(id) ?? base;
    return sky ? computeWeatherPortalPermeability(dry,sky) : dry;
  }
  const plan=await getPlaceFloorPlan(sql,{...ref,placeId:origin,realityId:h.r,asOfStateSeq:h.at});
  const walls=plan?.walls;
  const [place]=plan ? [] : await sql`SELECT lower(state_json#>>'{attributes,buildStatus}') status,standing
    FROM (${effective(sql,cut,{kind:"place"},origin)}) e WHERE NOT deleted LIMIT 1`;
  const bare=(place?.status==="promised" || place?.standing==="provisional") &&
    (!speaker || speaker.parent==="at_place");
  const listeners = await sql`select entity_id,place_id,physical_parent->'pose' pose,physical_parent->>'mode' parent from (${effective(sql,h.cut)}) e
    where kind='person' and not deleted and entity_id<>${actorId}
      and place_id=any(${paths.map(p => p.place_id)}::text[]) order by entity_id limit 201`;
  function solve(listener: SensoryInput["listener"], portals: SensoryInput["portals"]) {
    const local=!portals.length ? weather.get(origin) : undefined;
    const input:SensoryInput = { source:source!,listener,portals,ambientNoiseDb:local?.ambientNoiseDb,visibilityMeters:local?.visibilityMeters,voice,...(walls && { walls }) };
    return Bun.isMainThread ? supervisor.runSync(solveSensoryEnvelope,input) : supervisor.runSync(solveActorSensoryEnvelope,input);
  }

  if (listeners.length>200 || paths.length>200) throw problem("conflicts_unresolved",409);
  const observations=new Map<string,Witness>();
  if (actorId) observations.set(actorId,{actorId,clarity:"clear",perceivedText:text});
  for (const p of listeners) {
    if (bare && p.place_id===origin && p.parent==="at_place") {
      const clear=voice!=="whisper" || !!members?.has(p.entity_id);
      const token=clear?undefined:muffledToken(text,voice);
      observations.set(p.entity_id,{actorId:p.entity_id,clarity:clear?"clear":"muffled",token,
        perceivedText:clear?text:JSON.stringify(token)});
      continue;
    }
    if (!p.pose || p.pose.realityId!==h.r) continue;
    const readings=paths.filter(path=>path.place_id===p.pose.placeId && path.reality_id===h.r)
      .map(path=>solve(p.pose,path.passages.map(passage)));
    const best=readings.sort((a,b)=>(b.effectiveDb ?? -Infinity)-(a.effectiveDb ?? -Infinity))[0];
    if (!best) continue;
    const visible=readings.some(r=>r.lineOfSight);
    const db=best.effectiveDb ?? -Infinity;
    const clarity=db>=38 && (voice!=="whisper" || members?.has(p.entity_id)) ? "clear":
      db>=24?"muffled":visible?"visual_only":"inaudible";
    if (clarity==="inaudible") continue;
    // An unquoted line cannot safely be separated from visible action by
    // punctuation. A non-clear listener gets a cue only.
    const token=clarity==="muffled"?muffledToken(text,voice):undefined;
    observations.set(p.entity_id,{actorId:p.entity_id,clarity,token,
      perceivedText:clarity==="clear" ? text:JSON.stringify(token ?? {visualOnly:true})});
  }
  return [...observations.values()];
}
