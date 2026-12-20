// CORE §§5 and 13.1. Fold each projected item in version order. Preserve the full
// source under the actor's private desk, including overflow and superseded notes.
import { kernelValidators } from "../types";
import { parse, put, receipt, rows, uuid, type Scope, type Doc } from "./staging";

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

async function actor(c: Scope, id: string, name: string, doc: Doc) {
  const {tx} = c, key = {branch_id:c.branch,actor_id:id};
  const source = await receipt(c,"v4.cast",id,{actorId:id,syntheticOrigin:"migrated_v4"},[id]);
  const desk = async (path: string, content: string) => {
    await put(tx,"cast_private_desk",{...key,doc_path:path,content_md:content,updated_at_turn_seq:c.seq});
  };
  await desk("migration/v4.json",JSON.stringify(doc));
  let voice = "", slots = 0, sensory = 0;
  const convictions: string[] = [], scars: string[] = [], reflexes: string[] = [], graph: Doc = Object.create(null);
  async function slot(kind: string, value: Doc) {
    if (slots>=12 || value.filed || !text(value).trim()) return;
    slots++;
    await put(tx,"cast_tier1_slot",{...key,world_id:c.world,slot_id:"v4-"+slots,slot_index:slots,
      kind,text_vernacular:text(value),updated_at_turn_seq:c.seq});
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
    } else if (part==="relationship") {
      const target = v.targetEntityId ?? v.target ?? v.with ?? v.who ?? v.to ?? (item.key.startsWith("relationship:") ? undefined : item.key);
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
        turn_seq:c.seq,beat_index:sensory++,source_receipt_id:source,clarity:v.clarity ?? "clear",
        perceived_text:text(v),encoding_state:"consolidated"});
    } else if (["memory","knowledge","history","dream"].includes(part)) {
      const charge = Math.max(0,clamp(v.emotionalCharge ?? v.charge ?? v.weight ?? 0.5));
      const flag = (s: string) => v[s] || v.retention===s || list(v.flags).includes(s);
      const retention = flag("secret") ? "secret" : flag("oath") ? "oath" :
        flag("scar") || charge>=0.65 ? "scar" : "ephemeral";
      if (retention==="scar") scars.push(text(v));
      const heard = part==="knowledge" || !!v.from;
      const provenance = {sourceReceiptIds:[source],syntheticOrigin:"migrated_v4",
        agendaLens:v.agendaLens ?? id,epistemicChain:v.epistemicChain ?? {mode:heard ? "heard":"firsthand",hops:heard ? 1:0},
        fidelityState:v.fidelityState ?? "settled",confidence:v.confidence ?? (heard ? "suspects":"certain")};
      if (!kernelValidators.cognitiveProvenance.check(provenance)) throw new Error("Invalid migrated provenance");
      await put(tx,"cast_tier2_memory",{...key,memory_id:uuid(c.branch,id,part,k),world_id:c.world,
        turn_seq:c.seq,world_clock_ms:c.clock,subjective_text:text(v),emotional_charge:charge,retention,
        source_receipt_ids:[source],provenance,entity_refs:list(v.entityRefs ?? v.who ?? v.about).filter(s => typeof s==="string"),
        place_id:v.placeId ?? v.place});
    }
    c.sample();
  }
  const payload = {voiceFingerprint:voice || name,coreConvictions:convictions,scarsAndTraumas:scars,
    instinctiveReflexes:reflexes,originLensIds:[],standingGraph:graph};
  if (!kernelValidators.tier3GeologicalSelf.check({...payload,actorId:id,pendingGrowthProposals:[]})) {
    throw new Error("Invalid geological self");
  }
  await put(tx,"cast_tier3_self",{...key,seat_tier:"principal",payload_jsonb:payload,updated_at_turn_seq:c.seq});
}

export async function cast(c: Scope) {
  const {tx} = c;
  const projection = tx`t='store_proj_cast' AND b=${c.sourceBranch} AND (d->>'node' IS NULL OR d->>'node'=${c.node})`;
  let last = "";
  for (;;) {
    const ids = await tx`SELECT DISTINCT coalesce(d->>'character_id',d->>'actor_id',d->>'id') AS actor
      FROM v4_input WHERE ((${projection}) OR (b=${c.sourceBranch} AND (t='character' OR t LIKE 'cast!_%' ESCAPE '!')))
      AND coalesce(d->>'character_id',d->>'actor_id',d->>'id')>${last} ORDER BY actor LIMIT 250`;
    if (!ids.length) return;
    for (const {actor:id} of ids) {
      last = id;
      const doc: Doc = Object.create(null);
      let name = id;
      for await (const {d,t} of rows(tx,tx`b=${c.sourceBranch} AND (t='character' OR t LIKE 'cast!_%' ESCAPE '!')
        AND coalesce(d->>'character_id',d->>'actor_id',d->>'id')=${id}`,c.sample)) {
        name = d.name ?? name;
        if (t!=="character") {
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
        Object.assign(doc,parse(d.doc_json));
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
      await actor(c,id,name,doc);
    }
  }
}
