// CORE §§5 and 13.1. Preserve measured positions independently of descriptive zones.
// A navigation link and a marked doorway both have physical consequences in v5.
import { kernelValidators } from "../types";
import { put, receipt, scope, type Doc, type Scope } from "./staging";

function xyz(...sources: Doc[]) {
  const axis = (key: string, i: number) => {
    for (const s of sources) {
      const v = s?.[key] ?? s?.[i];
      if (v != null && v !== "") {
        if (!Number.isFinite(Number(v))) throw new Error("Invalid spatial coordinate");
        return Number(v);
      }
    }
  };
  const x = axis("x",0), y = axis("y",1), z = axis("z",2);
  if (x == null && y == null && z == null) return;
  if (x == null || y == null) throw new Error("Incomplete metric position");
  return { x, y, z:z ?? 0 };
}
export const unref = (id: string) => id.replace(/^(entity|place|quest):/,"");
export async function relation(c: Scope, id: string, from: string, to: string, type: string, d: Doc) {
  const rid = await receipt(c,"v4.relation",id,{relation:d},[unref(from),unref(to)]);
  await c.tx`INSERT INTO pg_temp.rpe_relation_rev
    (world_id,branch_id,reality_id,state_seq,receipt_id,relation_id,from_entity_id,to_entity_id,relation_type,attributes_jsonb,visibility,valid_from_clock_ms)
    VALUES(${c.world},${c.branch},${c.reality},${c.seq},${rid},${id},${unref(from)},${unref(to)},${type},
      ${JSON.stringify(d.fields ?? d)}::text::jsonb,${d.visibility ?? (d.secret ? "secret":"public")},${c.clock})
    ON CONFLICT (world_id,branch_id,reality_id,relation_id,state_seq) DO UPDATE
    SET attributes_jsonb=excluded.attributes_jsonb,visibility=excluded.visibility`;
}

export async function entity(c: Scope, id: string, d: Doc, where: Doc = {}, base: Doc = {}) {
  const f = d.fields ?? {}, orig = base.fields ?? {};
  const kind = ["person","place","item","container","vehicle","collective","parcel","phenomenon"].includes(d.kind)
    ? d.kind : /^(business|org|organization|llc|llp|trust|subsidiary)$/i.test(d.kind) ? "collective"
      : d.kind === "property" ? "parcel" : "phenomenon";
  const relations: Doc[] = d.relations ?? [];
  const rel = relations.find(r => ["in","on","part_of"].includes(r.type));
  const pose = d.pose ?? f.pose ?? d.physicalParent?.pose ?? {};
  const place = pose.placeId ?? where.placeId ?? f.place ?? d.place ?? orig.place ?? base.place;
  const posM = xyz(pose.posM,f.posM,d.posM,where.posM,where,f,d,base.pose?.posM,orig.posM,orig,base);
  const holder = rel?.to ?? d.holder;
  const parent = !["person","item","container","vehicle"].includes(kind) ? undefined :
    holder ? rel?.type === "on" ? {mode:"upon",surfaceEntityId:holder,offsetM:posM}
      : rel?.type === "part_of" ? {mode:"part_of",hostEntityId:holder} : {mode:"inside",parentEntityId:holder}
    : place ? {mode:"at_place",pose:{...pose,realityId:c.reality,placeId:unref(place),posM,
      anchorZone:pose.anchorZone ?? f.anchorZone ?? where.zone ?? f.zone ?? d.anchorZone ?? orig.anchorZone}} : undefined;
  if (parent && !kernelValidators.physicalParentEdge.check(parent)) throw new Error("Invalid v4 physical parent");
  const level = f.level ?? base.level ?? d.level, parentPlace = d.parent ?? f.parent ?? d.place;
  const state = {
    entityId:id, kind, ...(kind==="collective" && {collectiveMeta:{collectiveKind:f.orgType ?? d.orgType ?? "institution"}}),
    canonicalName:d.name || id, aliases:[],
    pronouns:d.pronouns?.subj ? d.pronouns : {subj:"they",obj:"them",poss:"their",refl:"themself"},
    standing:["canon","provisional"].includes(d.standing) ? d.standing : "established",
    aliveOrIntact:!(d.dead || d.destroyed), createdAtTurnSeq: c.seq, attributes:{...f,legacyV4:d},
    physicalParent:parent, place:kind==="place" ? {
      level:["region","settlement","property","building","floor","room","zone"].includes(level) ? level : "room",
      parentPlaceIds:parentPlace ? [unref(parentPlace)] : [],
    } : undefined,
  };
  const rid = await receipt(c,"v4.entity",id,{revisions:[{realityId:c.reality,entity:state}]},[id]);
  const key = {...scope(c),entity_id:id,kind,canonical_name:state.canonicalName,standing:state.standing,receipt_id:rid};
  await put(c.tx,"entity_rev",{...key,state_json:state,physical_parent:parent});
  await put(c.tx,"kernel_head_ptr",{...key,place_id:kind==="place" ? undefined : place && unref(place),
    parent_entity_id:parent && holder,parent_mode:parent?.mode});
  for (const [i,r] of relations.entries()) {
    await relation(c,JSON.stringify([id,i]),id,r.to,r.type,r);
  }
}

async function portal(c: Scope, id: string, from: string, to: string, link: Doc) {
  const p = link.permeability ?? link;
  const traversal = p.traversal ?? (link.locked ? "locked" : link.closed ? "closed" : "open");
  const visual = p.visual ?? ((traversal.state ?? traversal)==="open" ? "clear" : "opaque");
  const permeability = {
    traversal:typeof traversal==="string" ? {state:traversal} : traversal,
    visual:typeof visual==="string" ? {state:visual} : visual,
    acoustic:{attenuationDb:p.acoustic?.attenuationDb ?? ((traversal.state ?? traversal)==="open" ? 0 : 18)},
  };
  if (!kernelValidators.portalPermeability.check(permeability)) throw new Error("Invalid portal permeability");
  const target = link.toRealityId ?? c.reality;
  await put(c.tx,"portal",{world_id:c.world,branch_id:c.branch,turn_seq:c.seq,portal_id:id,
    from_reality_id:c.reality,to_reality_id:target,from_place_id:from,to_place_id:to,
    kind:target!==c.reality ? link.kind ?? "dimensional" : undefined,
    bidirectional:link.bidirectional!==false,permeability});
}

export async function floorPlan(c: Scope, key: string, map: Doc) {
  const place = map.scope ?? map.placeId ?? map.place_id ?? key, id = map.id ?? key;
  const meters = Number(map.cellMeters ?? map.scaleMeters ?? map.scale_meters ?? 1);
  if (!(meters>0 && Number.isFinite(meters))) throw new Error("Invalid floor plan scale");
  const scale = [0.74,1,1.5,3].reduce((best,v) => Math.abs(v-meters)<Math.abs(best-meters) ? v : best);
  const rooms = [...(map.rooms ?? map.places ?? [])], walls = [...(map.walls ?? [])];
  const fixtures = [...(map.fixtures ?? [])], anchors = [...(map.anchorZones ?? map.anchor_zones ?? [])];
  const names = new Set(anchors.map(z => z.name));
  const roomIds = new Set(rooms.map(r => r.id));
  const prefix = JSON.stringify([c.reality,id]);
  const anchor = (name: string, posM: Doc, portalId?: string) => {
    if (!names.has(name)) {
      names.add(name);
      anchors.push({name,posM,portalId});
    }
  };
  const point = (x: number,y: number) => ({x:x*scale,y:y*scale,z:map.z ?? 0});
  for (const p of map.places ?? []) if (p.at) anchor(p.name ?? p.id,point(p.at[0],p.at[1]));
  for (const [y,line] of (map.layout ?? []).entries()) {
    for (const [x,token] of [...line].entries()) {
      const cell = map.legend?.[token] ?? token, posM = point(x,y);
      if (cell==="wall" || cell==="#" || cell.blocked) {
        walls.push({from:{x:posM.x,y:posM.y},to:{x:posM.x+scale,y:posM.y}});
      }
      if (cell.item || cell.terrain) fixtures.push({...cell,posM});
      if (cell.zone) anchor(cell.zone,posM);
      if (cell.place && !roomIds.has(cell.place)) {
        roomIds.add(cell.place);
        rooms.push({id:cell.place,posM});
      }
      if (cell.door || cell==="door" || cell==="+") {
        const door = prefix+":door:"+x+","+y;
        const dest = cell.place ?? cell.to;
        if (dest) await portal(c,door,place,dest,cell);
        anchor("door:"+x+","+y,posM,dest ? door : undefined);
      }
    }
  }
  for (const [i,link] of [...(map.links ?? []),...(map.portals ?? [])].entries()) {
    await portal(c,link.id ?? prefix+":"+i,link.from ?? link.fromPlaceId ?? place,link.to ?? link.toPlaceId,link);
  }
  await receipt(c,"v4.floor",id,{map},[place]);
  if (!map.layout && !rooms.length && !walls.length && !anchors.length && !fixtures.length) return;
  await put(c.tx,"place_floor_plan",{...scope(c),place_id:place,scale_meters:scale,
    rooms,walls,fixtures,anchor_zones:anchors});
}
