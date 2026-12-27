// CORE 15.6.6 and 16.4. Historical identities belong only to first-party evolution.
import type { TransactionSql } from "postgres";
import { blueprintRows } from "../../kernel/cow/projections";
import { effective } from "../../kernel/cow/read";
import type { RecordEdit } from "../sdk/query";
import { recordDelta, recordValidator, retainLiveRefs } from "../sdk/records";
import { lockedCut, mountsAt, persistDeltas } from "../sdk/store";
import type { BlueprintExecutor } from "../sdk/runtime";
import { commitBlueprintEvolution, type EvolutionRequest } from "./index";

// CORE §15.6.6. Only complete shipped bundles may delegate before an
// upgrade. PostgreSQL jsonb need not retain key order. Includes the canonical
// release/4.1.1 bundles at 051eeac5b alongside earlier shipped revisions.
export const PRIOR_SHIPPED_FIRST_PARTY_DIGESTS = new Map([
  ["comms-media", new Set(["0e7a0c357c8fc5cde4c491ffc3475be975c6571df5af5c103c79e541af87e8d9"])],
  ["economy-core", new Set([
    "f13d57eef19569ce2748dea1134aaa6456e8f0f6703b511624b633b4305c418c",
    "4dc986b0ba8dc8d9411db5003da937a8dfbdea099f5e8d0708d8f19eb49f6372",
    "2f2922a80940f2f1ac1e4fd3b68c1b378148e412e4726b0b0443229f2e228651",
  ])],
  ["economy-modern-banking", new Set([
    "d68f6076aa9bf24484d9e248db2183ec22375eb7901eefa12ce8e8342916ed1c",
    "5ba4f073f3e6b5de5808c35272d9fddf7b422e0a7154701e89ff814cbcc27d8a",
    "658ed5c88f2c6d57007ece36079fb71a63811c68fc549f9470aebb334d8b8539",
  ])],
  ["collectives-governance", new Set(["de654b6109bfbbea000e4da52cabbaaa1bddeccf17ffc8d7c2425066d513d7c8"])],
  ["outfits-edc", new Set(["2e5ddbaf513dbdc7dc40d9ea541dbf203f4334c6803a9980b1545061aef7bdcb"])],
  ["vehicles", new Set(["76a1a53ea8a6b825a6d8a5278687f76dab0d64fb2e50b5b7fd66ce2cb0122146"])],
  ["travel-tactics", new Set(["afd973dc8e9bbcaddd487fd371d9186e88a86688f40c0fa9f836c1ba607fe844"])],
  ["weather", new Set(["d4f30d403213e26c37ac56a34be2a6bc24a77132d2b8b149bdc40634b7ab4c52"])],
  ["calendar-culture", new Set(["f9a3f41b56b247e7a525427225c5c15d232f498a81d5fdf4ad5277ae72098aa9"])],
  ["sheets", new Set(["c284403e5e40c68fb002c23302bba31174757fc5176de1712a6ba7a0ed2c47e4"])],
  ["d20", new Set(["dc99adf5efc4e39aede94420eae9ef4456e0c61a4301a0f9e97a94724edb9943"])],
  ["combat", new Set(["432561f5b40ed4ba874f755d132b8b29d7918364e8adf3808ac77bed8f456093"])],
  ["castlife", new Set(["7dc64cbd0bb67f7f80857c0b4a671a7cae3a08199e5febb874ca2e230a679bc4"])],
  ["properties-strongholds", new Set(["7741665a921b0d218838a026770516da8d47ca4f653e9194673452e2b5429dd7"])],
  ["health-vitality", new Set(["0a73b9b17304085704ef2f3cdd7d4790a874464276497eb8f7393f870674787f"])],
  ["endeavors-crafting", new Set(["a88619f1873bbddf31c4d6c9f9fca2a45621a0f2832c2f932d170ca93a2db65a"])],
  ["social-reputation", new Set(["36f8bbf129afd95612f4ff4d7a7da06a85e581b18ff78f1b4916e785b913b534"])],
  ["investigations-mysteries", new Set(["140d62fd9c2a478470060072cc6f6ef4127bd4af2d66983a02578403721c9627"])],
  ["oaths-quests", new Set(["0113bf71f3602f9ebfad38e9743a860a91d593a88ed1093990af668e89bf1716"])],
]);

export function hasVehicleEvolution(bundle:EvolutionRequest["bundle"]) {
  return bundle.id==="vehicles" && bundle.tables?.some(t=>t.tableId==="vehicle_sightings");
}
// Preserve each viewer's last observation when the sightings table first appears.
export async function evolveVehicles(tx:TransactionSql,q:EvolutionRequest & {expectedHeadSeq:number},executor:BlueprintExecutor) {
  const cut=await lockedCut(tx,q);
  const table=q.bundle.tables?.find(t=>t.tableId==="vehicle_sightings");
  const [prior]=await mountsAt(tx,cut,"vehicles");
  const result=await commitBlueprintEvolution(tx,q,executor);
  if (!table || !prior?.bundle || prior.bundle.tables?.some(t=>t.tableId===table.tableId)) return result;
  const blueprintId="vehicles",tableId=table.tableId;
  const checkSighting=recordValidator(table);
  let cursor=["","",""],seeded=0;
  for (;;) {
    q.signal?.throwIfAborted();
    const current=await lockedCut(tx,{...q,expectedHeadSeq:result.headSeq});
    const fleet=blueprintRows(tx,current,"record",{blueprintId,componentId:"fleet_records",allRealities:true});
    // Page by viewer as well as vehicle so one large grant list cannot fill a receipt.
    const page=await tx`select f.reality_id,f.record_id,f.data_jsonb->>'vehicleEntityId' vehicle_id,
        (f.data_jsonb->'initialSighting')-'visibleToEntityIds' d,v.viewer_id
      from (${fleet}) f cross join lateral (
        select distinct value viewer_id from jsonb_array_elements_text(f.data_jsonb#>'{initialSighting,visibleToEntityIds}')
      ) v join (${effective(tx,current,true)}) e on e.reality_id=f.reality_id and e.entity_id=v.viewer_id
      where (f.reality_id,f.record_id,v.viewer_id)>(${cursor[0]},${cursor[1]},${cursor[2]})
        and not e.deleted and e.alive_or_intact
      order by f.reality_id,f.record_id,v.viewer_id limit 50`;
    if (!page.length) break;
    const partial=new Set<RecordEdit>();
    const batch=page.map(({d,record_id:vehicleRecordId,reality_id,vehicle_id:vehicleEntityId,viewer_id:viewerId})=>{
      const sightingId=JSON.stringify([vehicleRecordId,viewerId]);
      const {position:pos,...observation}=d,detail=d.observedPlaceLabel;
      const geometry={x:pos?.x ?? 0,y:pos?.y ?? 0,label:d.label,...(detail ? {detail} : {}),
        visibleToEntityIds:[viewerId],entityId:vehicleEntityId,lastKnownBy:[viewerId]};
      const doc={...observation,sightingId,vehicleRecordId,vehicleEntityId,ownerEntityId:viewerId,geometry,visibleToEntityIds:[viewerId]};
      const strict=checkSighting(doc);
      const delta=recordDelta({...current,realityId:reality_id},{blueprintId,tableId,recordId:sightingId},table,doc,{strict});
      if (!strict) partial.add(delta);
      return delta;
    });
    const existing=await tx`select reality_id,record_id from (${blueprintRows(tx,current,"record",{
      blueprintId,componentId:tableId,allRealities:true,entityIds:batch.map(r=>r.key.record_id)})}) s
      where (reality_id,record_id) in (select * from unnest(${batch.map(r=>r.key.reality_id)}::text[],
        ${batch.map(r=>r.key.record_id)}::text[])) limit ${batch.length}`;
    const edits=batch.filter(({key:k})=>!existing.some(r=>r.reality_id===k.reality_id && r.record_id===k.record_id));
    if (edits.length) {
      // Legacy observations can name unmigrated places. Keep the facts and only link live targets.
      const linked=edits.filter(d=>partial.has(d) && d.value?.refs_jsonb?.length);
      for (const [realityId,rows] of Map.groupBy(linked,d=>d.key.reality_id))
        await retainLiveRefs(tx,{...current,realityId},rows);
      Object.assign(result,await persistDeltas(tx,current,q,q.bundle,"blueprint.evolve",edits));
      result.batches++;
      seeded+=edits.length;
    }
    if (page.length<50) break;
    const last=page.at(-1)!;
    cursor=[last.reality_id,last.record_id,last.viewer_id];
  }
  return {...result,seededSightings:seeded};
}
