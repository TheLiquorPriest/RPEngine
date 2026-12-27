// CORE ch. 9, API ch. 7. Stage typed records, maintaining one final edit per
// logical key. Kernel projections publish revisions, pointers and edges together.
import { compile } from "@earendil-works/pi-schema";
import type { TransactionSql } from "postgres";
import { atomic, effective, readState, type Cut, type Database } from "../../kernel/cow/read";
import { blueprintRows, captureBlueprintDeltas, type BlueprintDelta } from "../../kernel/cow/projections";
import { lookupPath } from "../forge/validate";
import { lockedCut, mountsAt, persistDeltas, type BlueprintMount, type BlueprintWrite } from "./store";
import { queryRecordsAt, type RecordEdit, type RecordKey, type TableKey, type ViewerMembrane } from "./query";
import type { BlueprintTableSpec } from "./schema";

interface Edge {fieldName:string;toNs:string;toId:string;onDelete:"restrict"|"cascade"|"set_null"}
interface Incoming extends RecordKey {fieldName:string;onDelete:Edge["onDelete"]}
const ns=(q:TableKey)=>q.blueprintId+":"+q.tableId;
const identity=(q:RecordKey)=>ns(q)+":"+q.recordId;
const keyAt=(c:Cut,q:RecordKey)=>({blueprint_id:q.blueprintId,reality_id:c.realityId,table_id:q.tableId,record_id:q.recordId});
const editKey=(realityId:string,id:string)=>JSON.stringify([realityId,id]);
export const recordEditKey=({key:k}:RecordEdit)=>editKey(k.reality_id,k.blueprint_id+":"+k.table_id+":"+k.record_id);
const nonempty=(v:unknown):v is string=>typeof v==="string" && !!v.trim();
const text=(v:unknown)=>{
  if (!nonempty(v)) throw new TypeError("Expected a nonempty record field");
  return v;
};
function indexText(v:unknown,strict:boolean) {
  if (!strict) return nonempty(v) ? v : undefined;
  return v==null ? undefined : text(v);
}
function indexNumber(v:unknown,strict:boolean) {
  if (v==null) return;
  if (typeof v==="number" && Number.isSafeInteger(v)) return v;
  if (strict) throw new TypeError("Expected an integer index value");
}
function tags(v:unknown,strict:boolean) {
  if (v==null) return [];
  if (!strict) return Array.isArray(v) ? v.filter(nonempty) : [];
  if (!Array.isArray(v)) throw new TypeError("Expected a list of tags");
  return v.map(text);
}
function scalar(v:unknown) {
  if (v==null) return null;
  if (!["string","number","boolean"].includes(typeof v)) throw new TypeError("Expected a scalar key");
  return v;
}
// Mounted schemas are shared by the preimage check and strict writes. Let
// their validators expire with the snapshot that supplied the schema.
const validators=new WeakMap<BlueprintTableSpec["schema"],(data:unknown)=>boolean>();
export function recordValidator(table:BlueprintTableSpec) {
  let check=validators.get(table.schema);
  if (!check) {
    check=compile(table.schema).check;
    validators.set(table.schema,check);
  }
  return check;
}
export function omnibarFields(table:BlueprintTableSpec,data:unknown,opts?:{strict?:boolean}) {
  const index=table.omnibarIndex;
  if (!index) return;
  const strict=opts?.strict!==false,label=lookupPath(data,index.label);
  return {label:strict ? text(label) : indexText(label,false),
    subtitle:index.subtitle && indexText(lookupPath(data,index.subtitle),strict),
    tags:tags(index.tags && lookupPath(data,index.tags),strict)};
}
export function recordDelta(c:Cut,key:RecordKey,table:BlueprintTableSpec,data:unknown,opts?:{strict?:boolean}):RecordEdit {
  text(key.recordId);
  const strict=opts?.strict!==false;
  if (key.tableId!==table.tableId || (strict ? !recordValidator(table)(data) :
    !data || typeof data!=="object" || Array.isArray(data))) throw new TypeError("Invalid table record");
  const m=table.indexMap ?? {};
  const get=(path?:string)=>path && lookupPath(data,path);
  const field=(path?:string)=>indexText(get(path),strict);
  const parts=[table.uniqueBy ?? []].flat().map(k=>scalar(get(k)));
  const uniqueKey=!parts.length || parts.some(p=>p==null) ? null :
    parts.length===1 && typeof parts[0]==="string" ? parts[0] : JSON.stringify(parts);
  const refs:Edge[]=[];
  for (const ref of table.refs ?? []) {
    const toId=field(ref.field);
    if (toId==null) continue;
    const toNs=ref.targetKind==="entity" ? "kernel_entity" : (ref.targetBlueprintId ?? key.blueprintId)+":"+ref.targetTableId;
    refs.push({fieldName:ref.field,toNs,toId,onDelete:ref.onDelete});
  }
  const search=omnibarFields(table,data,opts);
  const value={
    owner_entity_id:field(m.ownerEntityId),target_entity_id:field(m.targetEntityId),
    parent_record_id:field(m.parentRecordId),place_id:field(m.placeId),status_key:field(m.statusKey),
    num_a:indexNumber(get(m.sortNum ?? m.numA),strict),num_b:indexNumber(get(m.numB),strict),
    text_a:field(m.sortText ?? m.textA) ?? search?.label,
    tags:[...new Set([...tags(get(m.tags),strict),...search?.tags ?? []])],
    // An omitted key projects to SQL NULL in jsonb_populate_recordset.
    ...(uniqueKey!=null && {unique_key:uniqueKey}),
    refs_jsonb:refs,deleted:false,data_jsonb:data,
  };
  return {kind:"record",key:keyAt(c,key),value};
}

// Legacy imports kept unresolved IDs in the document. Rebuild only the
// live edges, looking up distinct targets for one page and reality at a time.
export async function retainLiveRefs(tx:TransactionSql,c:Cut,rows:RecordEdit[],staged?:ReadonlyMap<string,BlueprintDelta>) {
  const refs=rows.flatMap(d=>d.value?.refs_jsonb ?? []) as Edge[];
  const live=new Set<Edge>();
  for (const [toNs,edges] of Map.groupBy(refs,ref=>ref.toNs)) {
    const entity=toNs==="kernel_entity";
    const ids=new Set<string>();
    for (const edge of edges) {
      const pending=entity ? undefined : staged?.get(editKey(c.realityId,toNs+":"+edge.toId));
      if (!pending) ids.add(edge.toId);
      else if (pending.kind==="record" && pending.value && !pending.value.deleted) live.add(edge);
    }
    if (!ids.size) continue;
    const [blueprintId,componentId]=toNs.split(":");
    const targets=entity
      ? await tx`SELECT entity_id AS id FROM (${effective(tx,c)}) e
          WHERE NOT deleted AND entity_id=ANY(${[...ids]}::text[]) LIMIT ${ids.size}`
      : await tx`SELECT record_id AS id FROM (${blueprintRows(tx,c,"record",{blueprintId,componentId,entityIds:[...ids]})}) r
          LIMIT ${ids.size}`;
    const resolved=new Set(targets.map(r=>r.id));
    for (const edge of edges) if (resolved.has(edge.toId)) live.add(edge);
  }
  for (const {value} of rows) if (value?.refs_jsonb?.length)
    value.refs_jsonb=value.refs_jsonb.filter(ref=>live.has(ref as Edge));
}

export function recordConflict(error:unknown) {
  if (error instanceof Error && (/Blueprint unique_key conflict/.test(error.message) ||
    "code" in error && error.code==="23505" && /rpe_bp_head_unique_key_idx/.test(error.message)))
    return uniqueConflict();
  return error;
}
function uniqueConflict() {
  return Object.assign(new Error("Another live record already uses this value."),{status:409,code:"blueprint_unique_key_conflict"});
}

export class RecordSession {
  private writes=0;
  constructor(readonly tx:TransactionSql,readonly cut:Cut,readonly mounts:BlueprintMount[],
    readonly edits=new Map<string,BlueprintDelta>(),private charge?:()=>void) {}
  table(key:TableKey,active=true) {
    const m=this.mounts.find(m=>m.blueprintId===key.blueprintId);
    const table=m?.bundle?.tables?.find(t=>t.tableId===key.tableId);
    if (!table || active && (!m?.enabled || m.granularity==="off")) throw new RangeError("Unknown or inactive record table");
    return table;
  }
  private stage(d:RecordEdit) {
    this.charge?.();
    if (++this.writes>128) throw new RangeError("Too many related changes in one operation");
    this.edits.set(recordEditKey(d),d);
  }
  async get(key:RecordKey,viewerMembrane?:ViewerMembrane) {
    const {blueprintId,tableId,recordId}=key;
    return (await queryRecordsAt(this.tx,this.cut,{blueprintId,tableId,filters:{recordId:text(recordId)},
      limit:1,viewerMembrane},this.edits.values())).items[0] ?? null;
  }
  async checkUnique(key:RecordKey,uniqueKey:string) {
    const {blueprintId,tableId}=key;
    const matches=await queryRecordsAt(this.tx,this.cut,{blueprintId,tableId,filters:{uniqueKey},limit:2},
      this.edits.values());
    if (matches.items.some(r=>r.recordId!==key.recordId)) throw uniqueConflict();
  }
  async put(key:RecordKey,data:unknown,internal=false) {
    const d=recordDelta(this.cut,key,this.table(key,!internal),data);
    const value=d.value!;
    if (value.unique_key!=null) await this.checkUnique(key,value.unique_key);
    for (const ref of value.refs_jsonb as Edge[]) {
      const [target,table]=ref.toNs.split(":");
      const valid=ref.toNs==="kernel_entity" ? await readState(this.tx,this.cut,ref.toId) :
        ref.toNs===ns(key) && ref.toId===key.recordId || await this.get({blueprintId:target,tableId:table,recordId:ref.toId});
      if (!valid) throw Object.assign(new Error("Choose an existing record for this link."),{status:409,code:"ref_target_missing"});
    }
    this.stage(d);
    return {recordId:key.recordId,stateSeq:this.cut.seq+1};
  }

  private async incoming(toNs:string,toId:string) {
    const {tx,cut:c}=this;
    const edges=await tx`SELECT from_bp,from_table,from_id,field_name,on_delete FROM rpe_v5.rpe_blueprint_ref_edge
      WHERE world_id=${c.worldId} AND branch_id=${c.branchId} AND reality_id=${c.realityId}
        AND to_ns=${toNs} AND to_id=${toId} AND NOT deleted
      ${c.parentBranchId ? tx`UNION ALL SELECT v.blueprint_id,v.table_id,v.record_id,
          coalesce(f->>'fieldName',f->>'field_name'),coalesce(f->>'onDelete',f->>'on_delete')
        FROM (${blueprintRows(tx,c,"record")}) v CROSS JOIN LATERAL jsonb_array_elements(v.refs_jsonb) f
        WHERE v.branch_id<>${c.branchId} AND coalesce(f->>'toNs',f->>'to_ns')=${toNs}
          AND coalesce(f->>'toId',f->>'to_id')=${toId}` : tx``}
      ORDER BY 1,2,3,4 LIMIT 257`;
    if (edges.length>256) throw new RangeError("Too many linked records to change together");
    const links:Incoming[]=[];
    for (const r of edges) {
      const key={blueprintId:r.from_bp,tableId:r.from_table,recordId:r.from_id};
      if (!this.edits.has(editKey(c.realityId,identity(key)))) links.push({...key,fieldName:r.field_name,onDelete:r.on_delete});
    }
    for (const d of this.edits.values()) if (d.kind==="record" && d.key.reality_id===c.realityId && d.value && !d.value.deleted) {
      for (const edge of d.value.refs_jsonb as Edge[]) if (edge.toId===toId && edge.toNs===toNs)
        links.push({blueprintId:d.key.blueprint_id,tableId:d.key.table_id,recordId:d.key.record_id,
          fieldName:edge.fieldName,onDelete:edge.onDelete});
    }
    return links;
  }

  async unlink(toNs:string,toId:string) {
    const links=await this.incoming(toNs,toId);
    const restricted=links.filter(r=>r.onDelete==="restrict");
    if (restricted.length) {
      const linkedRecords=restricted.map(r=>{
        const title=this.mounts.find(m=>m.blueprintId===r.blueprintId)?.bundle?.title;
        const field=r.fieldName.replace(/Id$/,"").replace(/([A-Z])/g," $1").replace(/[._-]/g," ").trim().toLowerCase();
        return {...r,message:(title ?? "A related record")+" still uses this "+field+". Remove the link first."};
      });
      throw Object.assign(new Error(linkedRecords[0].message),{status:409,code:"ref_restrict_conflict",linkedRecords});
    }
    for (const rows of Map.groupBy(links,identity).values()) {
      const key=rows[0],original=await this.get(key);
      if (!original) continue;
      if (rows.some(r=>r.onDelete==="cascade")) await this.tombstone(key,true);
      else {
        const data=structuredClone(original.data);
        for (const r of rows) {
          const path=r.fieldName.split("."),field=path.pop()!,parent=lookupPath(data,path.join("."));
          if (!parent || typeof parent!=="object" || !Object.hasOwn(parent,field)) throw new Error("Missing link field");
          Reflect.set(parent,field,null);
        }
        await this.put(key,data,true);
      }
    }
  }
  async tombstone(key:RecordKey,internal=false) {
    this.table(key,!internal);
    if (!await this.get(key)) throw new RangeError("Unknown record");
    // Mask first. A cycle of cascade links cannot revisit a deleted row.
    this.stage({kind:"record",key:keyAt(this.cut,key),value:{data_jsonb:null,deleted:true,refs_jsonb:[]}});
    await this.unlink(ns(key),key.recordId);
    return {recordId:key.recordId,deleted:true,deletedAtStateSeq:this.cut.seq+1};
  }
}

async function writeRecord(sql:Database,q:BlueprintWrite & RecordKey,op:(session:RecordSession)=>Promise<unknown>) {
  try {
    return await atomic(sql,async tx=>{
      const c=await lockedCut(tx,q),all=await mountsAt(tx,c);
      const session=new RecordSession(tx,c,all);
      await op(session);
      const b=all.find(m=>m.blueprintId===q.blueprintId)!.bundle!;
      return persistDeltas(tx,c,q,b,"blueprint.record",[...session.edits.values()]);
    });
  } catch (error) {
    const cause=recordConflict(error);
    throw cause instanceof Error ? Object.assign(cause,{rollbackConfirmed:true}) : cause;
  }
}
export function putBlueprintRecord(sql:Database,q:BlueprintWrite & RecordKey & {data:unknown}) {
  return writeRecord(sql,q,s=>s.put(q,q.data));
}
export async function tombstoneBlueprintRecord(sql:Database,q:BlueprintWrite & RecordKey) {
  const result=await writeRecord(sql,q,s=>s.tombstone(q));
  return {...result,deleted:true,deletedAtStateSeq:result.stateSeq};
}

// The entity owner folds these two slices into its own native tombstone
// receipt, under its branch lock. Death patches never enter this path.
export async function planBlueprintEntityTombstone(tx:TransactionSql,c:Cut,entityId:string) {
  const session=new RecordSession(tx,c,await mountsAt(tx,c));
  await session.unlink("kernel_entity",text(entityId));
  const {local,after}=await captureBlueprintDeltas(tx,c,[...session.edits.values()]);
  return {before:{blueprints:local},after:{blueprints:after}};
}
