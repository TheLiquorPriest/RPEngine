// CORE §§5 and 13.1. Fold each projected item in version order. Preserve the full
// source under the actor's private desk, including overflow and superseded notes.
import { normalizeSeatTier } from "../types";
import { entity } from "./spatial";
import { parse, put, scope, receipt, rows, unref, uuid, type Scope, type Doc } from "./staging";

const list = (v: any) => v == null ? [] : Array.isArray(v) ? v : [v];
const text = (v: any): string => typeof v==="string" ? v :
  String(v?.text ?? v?.content ?? v?.gist ?? v?.summary ?? v?.description ?? v?.subjectiveText ?? JSON.stringify(v));
const strings = (v: any) => list(v).map(text);
const clamp = (v: any) => Math.min(1,Math.max(-1,Number(v) || 0));

function* surfaces(doc: Doc): Generator<{part:string; value:Doc; key:string}> {
  for (const [key,item] of Object.entries(doc)) {
    if (item?.part && Array.isArray(item.rows)) {
      const value: Doc = {};
      for (const row of item.rows) {
        Object.assign(value,row.value);
        for (const k of row.unset ?? []) delete value[k];
      }
      if (!value.drop && !value.dropped) yield {part:item.part,value,key};
      continue;
    }
    for (const [i,v] of list(item).entries()) {
      const value = typeof v==="object" && v!=null ? v : {text:v};
      const part = ({memories:"memory",relationships:"relationship",perceptions:"perception"} as Doc)[key] ?? key;
      yield {part,value,key:key+":"+i};
    }
  }
}
const slotKinds: Record<string,string> = {
  attention:"scene_read", feeling:"scene_read", belief:"scene_read", want:"active_want", wants:"active_want",
  plan:"active_plan", hiding:"unspoken_subtext", pressure:"material_pressure", pressures:"material_pressure",
  fear:"acute_fear", sceneReads:"scene_read", scene_read:"scene_read",active_want:"active_want",
  material_pressure:"material_pressure",active_plan:"active_plan",acute_fear:"acute_fear",unspoken_subtext:"unspoken_subtext",
};

export async function episode(c:Scope,id:string,k:string,v:Doc,source:string[] = []) {
  let turn=v.literary_turn_seq ?? v.turn_seq ?? v.turnSeq ?? v.occurredTurnSeq ?? v.turn;
  let clock=v.occurred_clock_ms ?? v.occurredClockMs ?? v.world_clock_ms ?? v.worldClockMs ?? v.at_ms ?? v.clock;
  if (turn!=null && !Number.isSafeInteger(Number(turn))) {
    const [r]=await c.tx`select d from v4_input where t='turn' and d->>'id'=${turn} limit 1`;
    turn=r?.d.turn_seq ?? r?.d.seq ?? (r?.d.depth!=null ? Number(r.d.depth)+1:null);
    clock ??=r?.d.world_clock_ms;
  }
  if (clock!=null && !Number.isFinite(+clock)) clock=Date.parse(clock);
  if (clock==null && turn!=null) {
    const [beat]=await c.tx`select world_clock_ms from pg_temp.rpe_chronicle_beat where branch_id=${c.branch}
      and reality_id=${c.reality} and turn_seq=${turn} order by beat_index desc limit 1`;
    clock=beat?.world_clock_ms;
  }
  await put(c.tx,"cast_episode",{...scope(c),actor_id:id,episode_id:v.memory_id ?? uuid(c.branch,id,k),
    literary_turn_seq:turn ?? null,world_clock_ms:Number.isFinite(Number(clock)) ? Number(clock):0,
    undated:clock==null || !Number.isFinite(+clock),mode:"ingested",summary_md:v.subjective_text ?? text(v),
    agenda_lens:v.agendaLens ?? v.provenance?.agendaLens ?? id,emotional_charge:v.emotional_charge ?? 0.5,
    retention:v.retention ?? "standard",sensory_fidelity:"settled",source_receipt_ids:v.source_receipt_ids ?? source,
    entity_refs:list(v.entity_refs ?? v.entityRefs ?? v.who ?? v.about).filter(s=>typeof s==="string"),place_id:v.place_id ?? v.placeId ?? v.place});
}
export async function seat(c:Scope,id:string,name:string,payload:Doc,slots:Doc[],config:Doc) {
  const {tx}=c;
  const [person]=await tx`select kind,canonical_name from pg_temp.rpe_kernel_head_ptr where branch_id=${c.branch}
    and reality_id=${c.reality} and entity_id=${id} limit 1`;
  if (!person) await entity(c,id,{kind:"person",name});
  else if (person.kind!=="person") throw Error("Cast identity conflicts with a non-person");
  if (name===id && person) name=person.canonical_name;
  const graph:Doc=Object.create(null);
  for (const [key,r] of Object.entries(payload.standingGraph ?? {}) as [string,Doc][]) {
    const ref=unref(String(r.targetEntityId ?? key));
    const [resolved]=await tx`select coalesce(
      (select target from v4_redirect where branch=${c.branch} and reality=${c.reality} and id=${ref}),
      (select entity_id from pg_temp.rpe_kernel_head_ptr where branch_id=${c.branch} and reality_id=${c.reality}
        and entity_id=${ref} and not deleted),
      (select min(entity_id) from pg_temp.rpe_kernel_head_ptr where branch_id=${c.branch} and reality_id=${c.reality}
        and kind='person' and not deleted and lower(canonical_name)=lower(${ref}) having count(*)=1),${ref}) as target`;
    const target=resolved.target,summary=text(r);
    graph[target]={targetEntityId:target,trust:clamp(r.trust),affection:clamp(r.affection),leverage:String(r.leverage ?? ""),
      summary,updatedAtStateSeq:r.updatedAtStateSeq ?? r.updatedAtTurnSeq ?? c.seq};
    const [subject]=await tx`select kind from pg_temp.rpe_kernel_head_ptr where branch_id=${c.branch}
      and reality_id=${c.reality} and entity_id=${target} limit 1`;
    await put(tx,"cast_belief",{...scope(c),actor_id:id,belief_rev_id:uuid(c.branch,id,target,c.seq,"standing"),
      subject_kind:["place","item","collective"].includes(subject?.kind) ? subject.kind:"person",subject_id:target,
      claim_facet:"standing",stance:"certain",claim_md:summary,confidence_bps:10000,epistemic_mode:"authored_stance"},
      ["belief_rev_id"]);
  }
  const tier=config.casting_tier ?? config.seat_tier ?? config.seatTier;
  const mode=config.understudy_mode ?? config.understudyMode;
  // A v50 tier-three row can supplement a seat already copied at this cut.
  if (config.payload_jsonb && (await tx`update pg_temp.rpe_cast_seat_config set
    geological_self=geological_self||${tx.json({...payload,actorId:id,standingGraph:graph})},
    working_slots=case when working_slots='[]' then ${JSON.stringify(slots)}::text::jsonb else working_slots end
    where world_id=${c.world} and branch_id=${c.branch} and actor_id=${id} and state_seq=${c.seq}
    returning actor_id`).length) return;
  await put(tx,"cast_seat_config",{world_id:c.world,branch_id:c.branch,state_seq:c.seq,actor_id:id,
    seat_tier:normalizeSeatTier(["ensemble_member","supporting","extra","parked"].includes(tier) ? tier : "principal"),
    ensemble_group_id:config.ensemble_group_id ?? config.ensembleGroupId,cast_line_trusted:config.cast_line_trusted ?? config.castLineTrusted ?? false,
    lived_elapsed_ms:config.lived_elapsed_ms ?? config.livedElapsedMs ?? 0,
    understudy_mode:["mind","spirit","free"].includes(mode) ? mode:"off",working_slots:slots,
    speaker_color_oklch:config.speaker_color,competence_envelope:config.competenceEnvelope ??
      {entityId:id,backgroundLensIds:[],domains:{},hardLimitations:[],authorityGrants:[]},
    geological_self:{voiceFingerprint:name,coreConvictions:[],scarsAndTraumas:[],instinctiveReflexes:[],
      originLensIds:[],pendingGrowthProposals:[],...payload,actorId:id,standingGraph:graph}});
}

async function actor(c: Scope, id: string, name: string, doc: Doc) {
  const {tx} = c, key = {world_id:c.world,branch_id:c.branch,actor_id:id,state_seq:c.seq};
  const source = await receipt(c,"v4.cast",id,{actorId:id,syntheticOrigin:"migrated_v4"},[id]);
  const desk = async (path: string, content: string) => {
    await put(tx,"cast_private_desk",{...key,doc_path:path,content_md:content});
  };
  await desk("migration/v4.json",JSON.stringify(doc));
  let voice = "", sensory = 0;
  const slots:Doc[]=[];
  const convictions: string[] = [], scars: string[] = [], reflexes: string[] = [], graph: Doc = Object.create(null);
  async function slot(kind: string, value: Doc) {
    if (slots.length>=12 || value.filed || !text(value).trim()) return;
    const index=slots.length+1;
    slots.push({slotId:"v4-"+index,slotIndex:index,kind,text:text(value),updatedAtTurnSeq:c.turn ?? c.seq});
  }
  for (const item of surfaces(doc)) {
    const {part,value:v,key:k} = item;
    if (part==="mind") {
      const fields = Object.keys(v).filter(s => Object.hasOwn(slotKinds,s));
      if (fields.length) {
        for (const field of fields) for (const entry of list(v[field])) await slot(slotKinds[field],entry);
      } else await slot(slotKinds[v.kind] ?? "scene_read",v);
    } else if (["identity","seed","soul","growth","casting","background"].includes(part)) {
      convictions.push(...strings(v.coreConvictions ?? v.convictions ?? v));
      scars.push(...strings(v.scarsAndTraumas ?? v.scars));
      reflexes.push(...strings(v.instinctiveReflexes ?? v.reflexes));
      if (v.voice) voice = text(v.voice);
    } else if (["voice","inner_voice","lines"].includes(part)) {
      voice = [voice,v.voiceFingerprint ?? text(v)].filter(Boolean).join("\n");
    } else if (part==="relationship" || part==="standingGraph") {
      const target = v.targetEntityId ?? v.target ?? v.with ?? v.who ?? v.to ?? (/^(?:relationships?|standingGraph):/.test(item.key) ? undefined : item.key);
      const entries = target ? [[target,v]] : Object.entries(v).filter(([,r]) => r && typeof r==="object");
      for (const [targetId,r] of entries) {
        graph[targetId] = {targetEntityId:targetId,trust:clamp(r.trust),affection:clamp(r.affection ?? r.warmth),
          leverage:String(r.leverage ?? ""),summary:text(r),updatedAtTurnSeq:c.seq};
      }
    } else if (part==="desk" || part==="note") {
      if (v.path || v.text || v.content) await desk(v.path ?? k,text(v));
      else for (const [path,body] of Object.entries(v)) await desk(path,text(body));
    } else if (part==="perception") {
      await put(tx,"cast_sensory_inbox",{...key,sensory_id:uuid(c.branch,id,k),reality_id:c.reality,
        literary_turn_seq:c.turn ?? c.seq,beat_index:sensory++,source_receipt_id:await receipt(c,"v4.perception",id+":"+k,{actorId:id},[id]),clarity:v.clarity ?? "clear",
        perceived_text:text(v),encoding_state:"consolidated"});
    } else if (["memory","knowledge","history","dream"].includes(part)) {
      const charge = Math.max(0,clamp(v.emotionalCharge ?? v.charge ?? v.weight ?? 0.5));
      const flag = (s: string) => v[s] || v.retention===s || list(v.flags).includes(s);
      const retention = flag("secret") ? "secret" : flag("oath") ? "oath" :
        flag("scar") || charge>=0.65 ? "scar" : "ephemeral";
      if (retention==="scar" && v.scar===true) scars.push(text(v));
      await episode(c,id,part+":"+k,{...v,emotional_charge:charge,retention},[source]);
    }
    c.sample();
  }
  const payload = {voiceFingerprint:voice || name,coreConvictions:convictions,scarsAndTraumas:scars,
    instinctiveReflexes:reflexes,originLensIds:[],standingGraph:graph};
  await seat(c,id,name,payload,slots,{...doc,...doc.casting});
}

async function bindActor(c:Scope,id:string,name:string,doc:Doc) {
  const {tx}=c,person=doc.person_id ?? doc.personId ?? doc.person;
  const [match]=await tx`select coalesce(
    (select entity_id from pg_temp.rpe_kernel_head_ptr where branch_id=${c.branch} and reality_id=${c.reality}
      and kind='person' and not deleted and entity_id=${person==null ? null:unref(String(person))}),
    (select min(entity_id) from pg_temp.rpe_kernel_head_ptr where branch_id=${c.branch} and reality_id=${c.reality}
      and kind='person' and not deleted and lower(canonical_name)=lower(${name}) having count(*)=1),
    ${unref(id)}) target`;
  if (match.target!==id || unref(id)!==match.target) await tx`insert into v4_redirect values
    (${c.branch},${c.reality},${id},${match.target}),(${c.branch},${c.reality},${unref(id)},${match.target})
    on conflict do nothing`;
  return String(match.target);
}

async function locate(c:Scope,id:string,target:string,doc:Doc,presence:Doc) {
  const {tx}=c;
  const places=[doc.location,presence[id],presence[target]].map(v=>unref(String(v?.placeId ?? v?.place ?? v?.location ?? v ?? ""))).filter(Boolean);
  if (!places.length) return;
  await tx`with room as (
    select entity_id from pg_temp.rpe_kernel_head_ptr where branch_id=${c.branch} and reality_id=${c.reality}
      and kind='place' and not deleted and entity_id=any(${places}::text[]) order by array_position(${places}::text[],entity_id) limit 1
  ), placed as (
    update pg_temp.rpe_kernel_head_ptr h set place_id=r.entity_id,parent_mode='at_place' from room r
    where h.branch_id=${c.branch} and h.reality_id=${c.reality} and h.entity_id=${target} and h.kind='person'
      and h.place_id is null and h.parent_entity_id is null and coalesce(h.parent_mode,'at_place')='at_place'
    returning h.*,jsonb_build_object('mode','at_place','pose',jsonb_build_object('realityId',h.reality_id,
      'placeId',h.place_id,'placementSource','inferred_from_turn_597')) parent
  ) update pg_temp.rpe_entity_rev e set physical_parent=h.parent,state_json=jsonb_set(e.state_json,'{physicalParent}',h.parent)
    from placed h where e.branch_id=h.branch_id and e.reality_id=h.reality_id and e.entity_id=h.entity_id and e.state_seq=h.state_seq`;
}

export async function cast(c: Scope,presence:Doc) {
  const {tx} = c;
  // A relationship may name a later character. Spool one document at a time
  // until every character key has its canonical person in the redirect table.
  await tx`create temp table v4_mind(id text primary key,target text,name text,doc jsonb) on commit drop`;
  const projection = tx`t='store_proj_cast' AND b=${c.sourceBranch} AND (d->>'node' IS NULL OR d->>'node'=${c.node})`;
  let last = "";
  for (;;) {
    const ids = await tx`SELECT DISTINCT coalesce(d->>'character_id',d->>'actor_id',d->>'character',d->>'id') AS actor
      FROM v4_input WHERE ((${projection}) OR (b=${c.sourceBranch} AND (t='character' OR (t LIKE 'cast!_%' ESCAPE '!' AND t<>'cast_binding'))))
      AND coalesce(d->>'character_id',d->>'actor_id',d->>'character',d->>'id')>${last} ORDER BY actor LIMIT 250`;
    if (!ids.length) break;
    for (const {actor:id} of ids) {
      last = id;
      const doc: Doc = Object.create(null);
      let name = id;
      for await (const {d,t} of rows(tx,tx`b=${c.sourceBranch} AND (t='character' OR (t LIKE 'cast!_%' ESCAPE '!' AND t<>'cast_binding'))
        AND coalesce(d->>'character_id',d->>'actor_id',d->>'character',d->>'id')=${id}`,c.sample)) {
        name = d.name ?? name;
        if (t==="character") Object.assign(doc,d,parse(d.doc_json ?? {}));
        else {
          const part = t.slice(5), value = parse(d.doc_json ?? d.data_json ?? d);
          if (part==="projection") Object.assign(doc,value);
          else (doc[part] ??= []).push(value);
        }
      }
      for await (const {d} of rows(tx,tx`t='character_doc' AND d->>'character'=${id} AND (b IS NULL OR b=${c.sourceBranch})
        AND NOT EXISTS (SELECT 1 FROM v4_input x WHERE x.t='character_doc' AND x.d->>'character'=${id}
        AND (x.b IS NULL OR x.b=${c.sourceBranch}) AND x.d->>'part'=v4_input.d->>'part'
        AND (x.d->>'id')::bigint>(v4_input.d->>'id')::bigint LIMIT 1)`,c.sample)) {
        doc[d.part] = d.text;
      }
      for await (const {d} of rows(tx,tx`${projection} AND d->>'character_id'=${id}
        AND rid=(SELECT rid FROM v4_input WHERE ${projection} AND d->>'character_id'=${id}
          ORDER BY (rid=${c.reality}) DESC,rid LIMIT 1)`,c.sample)) {
        name = d.name ?? name;
        const projected={...d,...parse(d.doc_json)};
        Object.assign(doc,projected,{
          person_id:projected.person_id ?? projected.personId ?? projected.person ?? doc.person_id,
          location:projected.location ?? doc.location,
        });
      }
      for await (const {d} of rows(tx,tx`t='note_version' AND b=${c.sourceBranch} AND d->>'agent'=${id}
        AND coalesce(d->>'dropped','0')='0' AND NOT EXISTS (SELECT 1 FROM v4_input x WHERE x.t='note_version'
          AND x.b=${c.sourceBranch} AND x.d->>'agent'=${id} AND x.d->>'path'=v4_input.d->>'path'
          AND (x.d->>'id')::bigint>(v4_input.d->>'id')::bigint LIMIT 1)`,c.sample)) {
        (doc.desk ??= {})[d.path] = d.text ?? d.after;
      }
      for await (const {d} of rows(tx,tx`t='cast_binding' AND d->>'character'=${id}`,c.sample)) {
        (doc.bindings ??= []).push({kind:d.kind,ref:d.ref,defines:d.defines});
      }
      name=doc.name ?? name;
      if (name==="Narrator" && (doc.scenario || doc.dummy || doc.is_narrator)) {
        await receipt(c,"v4.scenario",id,{card:doc});
      } else {
        const target=await bindActor(c,id,name,doc);
        await tx`insert into v4_mind values(${id},${target},${name},${JSON.stringify(doc)}::text::jsonb)`;
      }
    }
  }
  last="";
  for (;;) {
    const [mind]=await tx`select * from v4_mind where id>${last} order by id limit 1`;
    if (!mind) break;
    last=mind.id;
    await actor(c,mind.target,mind.name===mind.id ? mind.target:mind.name,mind.doc);
    await locate(c,mind.id,mind.target,mind.doc,presence);
    c.sample();
  }
  await tx`drop table pg_temp.v4_mind`;
}
