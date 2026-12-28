// CORE §§5 and 13.1. Preserve measured positions independently of descriptive zones.
// A navigation link and a marked doorway both have physical consequences in v5.
import { kernelValidators, normalizeCharacterGender } from "../types";
import { activation, revision, storyDesk } from "./legacy-compiler/story";
import { uuid, put, receipt, scope, unref, type Doc, type Scope } from "./staging";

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
export const packOnly = /^(account|flow|holding|job|card|payment_card|recurring_flow|lease|invoice)$/i;
export const organizations = /^(collective|business|org|orgs|family|company|organization|llc|llp|trust|subsidiary|group|faction|guild|house|party|institution)$/i;
export function legacyKind(d:Doc) {
  return String((d.kind === "abstract_concept" && d.attributes?.legacyV4?.kind ? d.attributes.legacyV4.kind : d.kind) ?? "");
}
function kernelKind(raw:string) {
  if (/^(person|character|npc|actor|pc|protagonist|human)$/i.test(raw)) return "person";
  if (/^(place|room|location|region|settlement|building|floor|zone)$/i.test(raw)) return "place";
  if (/^(item|thing|object|weapon|armor|artifact|tool|garment)$/i.test(raw)) return "item";
  if (organizations.test(raw)) return "collective";
  if (/^(parcel|property)$/i.test(raw)) return "parcel";
  if (/^container$/i.test(raw)) return "container";
  if (/^vehicle$/i.test(raw)) return "vehicle";
  return "phenomenon";
}
export async function relation(c: Scope, id: string, from: string, to: string, type: string, d: Doc) {
  const rid = await receipt(c,"v4.relation",id,{relation:d},[unref(from),unref(to)]);
  await c.tx`INSERT INTO pg_temp.rpe_relation_rev
    (world_id,branch_id,reality_id,state_seq,receipt_id,relation_id,from_entity_id,to_entity_id,relation_type,attributes_jsonb,visibility,valid_from_clock_ms)
    VALUES(${c.world},${c.branch},${c.reality},${c.seq},${rid},${id},${unref(from)},${unref(to)},${type},
      ${JSON.stringify({...d.fields ?? d,...(type==="holds_office_in" && {authorityGrants:d.authorityGrants ?? d.fields?.authorityGrants ?? d.grants ?? []})})}::text::jsonb,${d.visibility ?? (d.secret ? "secret":"public")},${c.clock})
    ON CONFLICT (world_id,branch_id,reality_id,relation_id,state_seq) DO UPDATE
    SET attributes_jsonb=excluded.attributes_jsonb,visibility=excluded.visibility`;
}

export async function entity(c: Scope, id: string, d: Doc, where: Doc = {}, base: Doc = {}) {
  const f = d.fields ?? {}, orig = base.fields ?? {};
  const rawKind=legacyKind(d),kind=kernelKind(rawKind);
  if (packOnly.test(rawKind)) throw Error("Pack records must be compiled by their Blueprint");
  if (/^(quest|mission|objective)$/i.test(rawKind)) {
    await storyDesk(c,"quest",id,d);
    await c.tx`insert into v4_redirect values(${c.branch},${c.reality},${id},${"horizon:story-quest-"+id}) on conflict do nothing`;
    return;
  }
  const name=d.name || d.canonicalName || id;
  const relations: Doc[] = [...(d.relations ?? [])];
  const lender=d.borrowedFrom ?? d.borrowed_from ?? f.borrowedFrom ?? f.borrowed_from;
  if (lender && !relations.some(r=>r.type==="borrowed_from")) relations.push({type:"borrowed_from",to:lender});
  if (/^(abstract_concept|concept|idea|abstract|belief|theme|secret|puzzle|mystery|lore)$/i.test(rawKind)) {
    const slug="concept-"+uuid(c.world,id);
    await put(c.tx,"wiki_article",{...revision(c),slug,title:name,epistemic_tier:"meta_secret",
      native_activation:activation(),markdown_template:d.description ?? f.description ?? JSON.stringify(d)},
      ["world_id","branch_id","slug","state_seq"]);
    await c.tx`insert into v4_redirect values(${c.branch},${c.reality},${id},${"wiki:"+slug}) on conflict do nothing`;
    for (const [i,r] of relations.entries()) await relation(c,id+":"+i,"wiki:"+slug,r.to,r.type,r);
    return;
  }
  if (kind==="collective") {
    const label=name.normalize("NFKC").toLowerCase().replace(/\s+/g," ").trim();
    const [one]=await c.tx`insert into v4_collective values(${c.branch},${c.reality},${label},${id})
      on conflict(branch,reality,label) do update set label=excluded.label returning id`;
    if (one.id!==id) {
      await c.tx`insert into v4_redirect values(${c.branch},${c.reality},${id},${one.id}) on conflict do nothing`;
      await receipt(c,"v4.collective",id,{mergedInto:one.id,original:d},[one.id]);
      for (const [i,r] of relations.entries()) await relation(c,id+":"+i,one.id,r.to,r.type,r);
      return;
    }
  }
  const rel = relations.find(r => ["in","on","part_of"].includes(r.type));
  const pose = d.pose ?? f.pose ?? d.physicalParent?.pose ?? {};
  const place = pose.placeId ?? where.placeId ?? where.place ?? f.placeId ?? f.place ?? d.placeId ?? d.place_id ??
    d.location?.placeId ?? d.place ?? orig.place ?? base.place;
  const posM = xyz(pose.posM,f.posM,d.posM,where.posM,where,f,d,base.pose?.posM,orig.posM,orig,base);
  const holder = rel?.to ?? d.holder ?? d.physicalParent?.parentEntityId ?? d.physicalParent?.hostEntityId ?? d.physicalParent?.surfaceEntityId;
  const parent = !["person","item","container","vehicle"].includes(kind) ? undefined :
    d.physicalParent && !rel ? d.physicalParent : holder ? rel?.type === "on" ? {mode:"upon",surfaceEntityId:holder,offsetM:posM}
      : rel?.type === "part_of" ? {mode:"part_of",hostEntityId:holder} : {mode:"inside",parentEntityId:holder}
    : place ? {mode:"at_place",pose:{...pose,realityId:c.reality,placeId:unref(place),posM,
      anchorZone:pose.anchorZone ?? f.anchorZone ?? where.zone ?? f.zone ?? d.anchorZone ?? orig.anchorZone}} : undefined;
  if (parent && !kernelValidators.physicalParentEdge.check(parent)) throw new Error("Invalid v4 physical parent");
  const level = f.level ?? base.level ?? d.level ?? d.place?.level, parentPlace = d.parent ?? f.parent ?? (typeof d.place==="string" ? d.place:undefined);
  const state = {
    entityId:id, kind, ...(kind==="collective" && {collectiveMeta:{collectiveKind:f.orgType ?? d.orgType ?? "institution"}}),
    canonicalName:name, aliases:d.aliases ?? [],
    ...(kind==="person" ? {gender:normalizeCharacterGender(d.gender,d.pronouns)} : {}),
    standing:["canon","provisional"].includes(d.standing) ? d.standing : "established",
    aliveOrIntact:d.aliveOrIntact ?? !(d.dead || d.destroyed), createdAtTurnSeq:d.createdAtTurnSeq ?? c.turn ?? c.seq, attributes:{...f,...d.attributes,pov:d.pov ?? f.pov ?? d.attributes?.pov,public:[d.public,d.attributes?.public,f.public].includes(true),
      legacyV4:d.attributes?.legacyV4 ?? d},
    physicalParent:parent, place:kind==="place" ? {
      level:["region","settlement","property","building","floor","room","zone"].includes(level) ? level : /^region$/i.test(rawKind) ? "region":"room",
      parentPlaceIds:parentPlace ? [unref(parentPlace)] : d.place?.parentPlaceIds ?? [],
    } : undefined,
  };
  const rid = await receipt(c,"v4.entity",id,{revisions:[{realityId:c.reality,entity:state}]},[id]);
  const key = {...scope(c),entity_id:id,kind,deleted:d.deleted,alive_or_intact:state.aliveOrIntact,canonical_name:state.canonicalName,human_handle:d.humanHandle ?? d.human_handle,standing:state.standing,receipt_id:rid};
  await put(c.tx,"entity_rev",{...key,state_json:state,physical_parent:parent,is_public_baseline:state.attributes.public});
  await put(c.tx,"kernel_head_ptr",{...key,place_id:kind==="place" ? undefined : place && unref(place),
    parent_entity_id:parent && holder,parent_mode:parent?.mode},["branch_id","reality_id","entity_id"]);
  for (const [i,r] of relations.entries()) {
    await relation(c,JSON.stringify([id,i]),id,r.to,r.type,r);
  }
}

export async function portal(c: Scope, id: string, from: string, to: string, link: Doc) {
  const p = link.permeability ?? link;
  const material=String(link.material ?? p.material ?? link.kind ?? "");
  const traversal = p.traversal ?? link.state ?? (link.locked ? "locked" : link.closed ? "closed" :
    /door|curtain|screen|glass|oak/i.test(material) ? "closed":"open");
  const state=traversal.state ?? traversal;
  const attenuation=state==="open" ? 0 : /locked|sealed|barred/.test(state) || /heavy|oak/i.test(material) ? 45 :
    /curtain|screen/i.test(material) ? 6 : /thin|glass/i.test(material) ? 18:30;
  const visual = p.visual ?? ((traversal.state ?? traversal)==="open" ? "clear" : "opaque");
  const permeability = {
    traversal:typeof traversal==="string" ? {state:traversal} : traversal,
    visual:typeof visual==="string" ? {state:visual} : visual,
    acoustic:{attenuationDb:attenuation},
  };
  if (!kernelValidators.portalPermeability.check(permeability)) throw new Error("Invalid portal permeability");
  const target = link.toRealityId ?? c.reality;
  await put(c.tx,"portal",{world_id:c.world,branch_id:c.branch,state_seq:c.seq,portal_id:id,
    from_reality_id:c.reality,to_reality_id:target,from_place_id:unref(from),to_place_id:unref(to),
    cross_reality_kind:target!==c.reality ? link.kind ?? "dimensional" : undefined,
    bidirectional:link.bidirectional!==false,traversal_jsonb:permeability.traversal,visual_jsonb:permeability.visual,attenuation_db:attenuation});
}

export async function floorPlan(c: Scope, key: string, map: Doc) {
  const place = unref(map.scope ?? map.placeId ?? map.place_id ?? key), id = map.id ?? key;
  const meters = Number(map.cellMeters ?? map.scaleMeters ?? map.scale_meters ?? 1);
  if (!(meters>0 && Number.isFinite(meters))) throw new Error("Invalid floor plan scale");
  const scale = [0.74,1,1.5,3].reduce((best,v) => Math.abs(v-meters)<Math.abs(best-meters) ? v : best);
  const rooms = [...(map.rooms ?? map.places ?? [])], walls = [...(map.walls ?? [])];
  const fixtures = [...(map.fixtures ?? [])], anchors = [...(map.anchorZones ?? map.anchor_zones ?? [])];
  const names = new Map(anchors.map(z => [z.name,z]));
  const roomIds = new Set(rooms.map(r => r.id));
  const prefix = JSON.stringify([c.reality,id]);
  const anchor = (name: string, posM: Doc, portalId?: string) => {
    const existing=names.get(name);
    if (existing) {
      if (portalId) existing.portalId=portalId;
    } else {
      const zone={name,posM,portalId};
      names.set(name,zone);
      anchors.push(zone);
    }
  };
  const point = (x: number,y: number) => ({x:x*scale,y:y*scale,z:map.z ?? 0});
  for (const p of map.places ?? []) if (p.at) anchor(p.name ?? p.id,point(p.at[0],p.at[1]));
  const grid=(map.layout ?? []).map((line:string|string[])=>[...line]);
  const adjacent=(x:number,y:number,reach=1):string[] => {
    const rooms=new Set<string>();
    for (const [dx,dy] of [[1,0],[0,1]]) {
      const pair=new Set<string>();
      for (const sign of [-1,1]) {
        for (let step=1;step<=reach;step++) {
          const token=grid[y+sign*dy*step]?.[x+sign*dx*step];
          if (token==null) break;
          const cell=map.legend?.[token];
          if (cell?.place) {
            pair.add(unref(cell.place));
            break;
          }
          if (token==="+" || cell?.door) break;
        }
      }
      if (pair.size===2) return [...pair];
      for (const id of pair) rooms.add(id);
    }
    return rooms.size>=2 || reach===2 ? [...rooms]:adjacent(x,y,2);
  };
  for (const [y,line] of grid.entries()) {
    for (const [x,token] of [...line].entries()) {
      const cell = map.legend?.[token] ?? token, posM = point(x,y);
      if (cell==="wall" || cell==="#" || cell.blocked) {
        walls.push({from:{x:posM.x,y:posM.y},to:{x:posM.x+scale,y:posM.y}});
      }
      if (cell.item || cell.terrain) fixtures.push({...cell,posM});
      if (cell.zone) anchor(cell.zone,posM);
      if (cell.place && !roomIds.has(unref(cell.place))) {
        roomIds.add(unref(cell.place));
        rooms.push({id:unref(cell.place),posM});
      }
      if (token==="+" || cell.door || cell==="door" || cell==="+") {
        const door = prefix+":door:"+x+","+y;
        const dest = cell.place ?? cell.to;
        const [a,b]=dest ? [unref(dest)] : adjacent(x,y);
        const from=b ? a:place,to=b ?? a;
        if (to && from!==to) {
          await portal(c,door,from,to,{material:"door",closed:true,...(typeof cell==="object" && cell)});
          anchor("door:"+x+","+y,posM,door);
        } else anchor("door:"+x+","+y,posM);
      }
    }
  }
  for (const [i,link] of [...(map.links ?? []),...(map.portals ?? [])].entries()) {
    await portal(c,link.id ?? prefix+":"+i,link.from ?? link.fromPlaceId ?? place,link.to ?? link.toPlaceId,link);
  }
  await receipt(c,"v4.floor",id,{map},[place]);
  if (!map.layout && !rooms.length && !walls.length && !anchors.length && !fixtures.length && !map.width && !map.widthM) return;
  await put(c.tx,"place_floor_plan",{...scope(c),literary_turn_seq:undefined,place_id:place,scale_meters:scale,
    plan_jsonb:{rooms,walls,fixtures,anchorZones:anchors,widthM:map.widthM ?? (map.width ?? map.layout?.[0]?.length ?? 0)*meters,
      heightM:map.heightM ?? (map.height ?? map.layout?.length ?? 0)*meters}});
}
