// CORE §9.2. Interpret the JSON ABI on the transaction owner. The guest has
// no branch, SQL, viewer or permission parameters.
import { arr, compile, int, map, nullable, num, obj, oneOf, opt, str, union, unknown } from "@earendil-works/pi-schema";
import { readState, type EntityState } from "../../kernel/cow/read";
import { relationsAt } from "../../kernel/entities/relations";
import { arrivalPose } from "../../kernel/spatial";
import { authorityGrantSchema, type KernelRelation } from "../../kernel/types";
import type { Delta } from "../../kernel/cow/projections";
import { aggregateAt, queryRecordsAt, projectPovOutput, type ViewerMembrane } from "./query";
import type { RecordSession } from "./records";
import type { GuestBudget, HostRpc, Nested } from "./runtime";
import { id, text, type BlueprintBundle } from "./schema";

const frame=compile(obj({method:oneOf(["get","query","put","tombstone","count","aggregate","callVerb",
  "readEntity","queryRelations","authorityGrants","assignOffice","arrivalPose"]),
  args:arr(unknown(),{minItems:1,maxItems:3})}));
const recordAsk=compile(obj({blueprintId:opt(id),tableId:id,recordId:opt(text),data:opt(unknown()),
  filters:opt(map(union([text,num(),arr(text,{maxItems:50})]))),q:opt(str()),cursor:opt(text),limit:opt(num()),
  direction:opt(oneOf(["asc","desc"])),sortBy:opt(oneOf(["sortNum","sortText","recordId"])),
  aggregate:opt(oneOf(["count","sum","min","max"])),field:opt(oneOf(["sortNum","numA","numB"])),groupBy:opt(text)}));
const verbAsk=compile(obj({blueprintId:opt(id),verb:id,args:unknown()}));

const page={cursor:opt(text),limit:opt(int({minimum:1,maximum:50}))};
const relationAsk=compile(obj({...page,rootEntityIds:arr(text,{minItems:1,maxItems:50,uniqueItems:true}),
  types:opt(arr(text,{minItems:1,maxItems:50,uniqueItems:true}))}));
const grantPage=compile(obj(page));
const officeFields={officeTitle:text,authorityGrants:arr(authorityGrantSchema),validUntilClockMs:opt(num())};
const officeAttributes=compile(obj({...officeFields,delegatedFromEntityId:opt(text)}));
const officeAsk=compile(obj({...officeFields,officeId:text,collectiveEntityId:text,holderEntityId:nullable(text)}));
type Relation=KernelRelation & {deleted?:boolean};
type Target={blueprintId:string;hookOrVerb:string};

// One live entity slice and one set of relation preimages for the entire
// savepoint, including nested verbs. Never serialize that slice into a v2 guest.
export class KernelCursors {
  private readonly before=new Map<string,Relation>();
  private readonly after=new Map<string,Relation>();
  constructor(private records:RecordSession, private entities:EntityState[], private clockMs:number,
    private budget:GuestBudget) {}

  hasChanges(): boolean {
    return this.after.size > 0;
  }

  async readEntity(id:string,target:Target) {
    this.budget.query(target);
    const known=this.entities.find(e=>e.entityId===id);
    const entity=known ?? await readState(this.records.tx,this.records.cut,id);
    if (!entity) return null;
    if (Buffer.byteLength(JSON.stringify(entity))>262144) throw new RangeError("Entity exceeds the host response budget");
    if (!known) this.entities.push(entity);
    return entity;
  }

  async relations(input:unknown,target:Target) {
    if (!relationAsk.check(input)) throw new TypeError("Select a bounded relation page");
    const {rootEntityIds,types,limit=50}=input;
    let cursor=input.cursor;
    const matches:KernelRelation[]=[];
    const {tx,cut}=this.records;
    // Read past shadowed keys. The write budget bounds the number of these.
    while (matches.length<=limit) {
      this.budget.query(target);
      const rows=await relationsAt(tx,cut,{rootEntityIds,types,clockMs:this.clockMs,cursor,limit:limit+1});
      matches.push(...rows.filter(r=>!this.after.has(r.relationId)));
      if (rows.length<=limit) break;
      cursor=rows[limit].relationId;
    }
    for (const r of this.after.values()) if (!r.deleted && (!input.cursor || r.relationId>input.cursor)
      && (!types || types.includes(r.type)) && (rootEntityIds.includes(r.fromEntityId) || rootEntityIds.includes(r.toEntityId)))
      matches.push(r);
    if (this.after.size) matches.sort((a,b)=>a.relationId<b.relationId ? -1 : a.relationId>b.relationId ? 1 : 0);
    const items:KernelRelation[]=[];
    let bytes=0;
    for (const row of matches) {
      if (items.length===limit) break;
      bytes+=Buffer.byteLength(JSON.stringify(row));
      if (bytes>262144) {
        if (!items.length) throw new RangeError("Relation exceeds the host response budget");
        break;
      }
      items.push(row);
    }
    return {items,nextCursor:matches.length>items.length ? items[items.length-1].relationId : null};
  }

  async grants(actorId:string,options:unknown,target:Target) {
    if (!grantPage.check(options)) throw new TypeError("Select a page of office grants");
    const {items,nextCursor}=await this.relations({...options,rootEntityIds:[actorId],types:["holds_office_in"]},target);
    const grants=[];
    let bytes=0;
    for (const e of items) {
      const a=e.attributes;
      if (e.fromEntityId!==actorId || !officeAttributes.check(a) ||
        a.validUntilClockMs!=null && a.validUntilClockMs<=this.clockMs) continue;
      for (const g of a.authorityGrants) {
        const grant={...g,collectiveEntityId:e.toEntityId,officeTitle:a.officeTitle};
        bytes+=Buffer.byteLength(JSON.stringify(grant));
        if (bytes>262144) throw new RangeError("Narrow the selection of office grants");
        grants.push(grant);
      }
    }
    return {nextCursor,items:grants};
  }

  async assignOffice(input:unknown,target:Target) {
    if (!officeAsk.check(input)) throw new TypeError("Check the office and its powers");
    const {holderEntityId,collectiveEntityId,officeId,validUntilClockMs,officeTitle,authorityGrants}=input;
    const relationId="office:"+JSON.stringify([target.blueprintId,officeId]);
    const {tx,cut}=this.records;
    this.budget.query(target);
    const old=this.after.get(relationId) ?? (await relationsAt(tx,cut,{relationId,clockMs:this.clockMs}))[0];
    if (old && (old.type!=="holds_office_in" || old.toEntityId!==collectiveEntityId))
      throw new Error("The office belongs to another group");
    if (!holderEntityId && !old) return null;
    let next:Relation;
    if (holderEntityId) {
      const person=await this.readEntity(holderEntityId,target);
      const group=await this.readEntity(collectiveEntityId,target);
      if (person?.kind!=="person" || !person.aliveOrIntact || group?.kind!=="collective" || !group.aliveOrIntact ||
        validUntilClockMs!=null && validUntilClockMs<=this.clockMs) throw new Error("Choose a living officer and an active group");
      next={relationId,type:"holds_office_in",fromEntityId:holderEntityId,toEntityId:collectiveEntityId,
        validFromClockMs:this.clockMs,validUntilClockMs,visibility:"restricted",attributes:{officeTitle,authorityGrants}};
    } else next={...old,deleted:true};
    this.budget.write(target);
    if (!this.before.has(relationId)) this.before.set(relationId,old ?? {...next,deleted:true});
    this.after.set(relationId,next);
    return relationId;
  }

  project(before:Delta,after:Delta,targets:string[]) {
    if (!this.after.size) return;
    before.relations=[...this.before.values()];
    after.relations=[...this.after.values()];
    for (const edge of [...before.relations,...after.relations]) targets.push(edge.fromEntityId,edge.toEntityId);
  }
}

// A trusted handler can work on hidden contra entries, but returning a cursor
// row does not confer access. Re-read returned rows at this exact staged cut.
export async function outwardResult(value:unknown,viewer:ViewerMembrane,records:RecordSession,budget:GuestBudget,target:Target) {
  const requests=new Map<string,{blueprintId:string;tableId:string;ids:Set<string>}>();
  const projected=new Map<string,unknown>();
  function walk(v:unknown,collect:boolean):unknown {
    if (!v || typeof v!=="object") return v;
    if (Array.isArray(v)) return v.map(item=>walk(item,collect)).filter(item=>item!==undefined);
    const row=v as Record<string,unknown>;
    const {blueprintId,tableId,recordId}=row;
    if (typeof blueprintId==="string" && typeof tableId==="string" && typeof recordId==="string" && "data" in row) {
      const key=blueprintId+":"+tableId;
      if (!collect) return projected.get(key+":"+recordId);
      const group=requests.get(key) ?? {blueprintId,tableId,ids:new Set<string>()};
      group.ids.add(recordId);
      requests.set(key,group);
      return;
    }
    return Object.fromEntries(Object.entries(v).map(([k,child])=>[k,walk(child,collect)]));
  }
  walk(value,true);
  for (const [key,{blueprintId,tableId,ids}] of requests) {
    const table=records.table({blueprintId,tableId});
    if (table.audiences && !table.audiences.includes("pov_actor")) continue;
    const keys=[...ids];
    for (let i=0;i<keys.length;i+=50) {
      budget.query(target);
      const page=await queryRecordsAt(records.tx,records.cut,{blueprintId,tableId,viewerMembrane:viewer,
        filters:{recordId:keys.slice(i,i+50)},limit:50},records.edits.values());
      if (page.nextCursor) throw new RangeError("Narrow the records returned by this action");
      for (const row of page.items) projected.set(key+":"+row.recordId,row);
    }
  }
  return projectPovOutput(requests.size ? walk(value,false) : value,viewer.povEntityId);
}

export function cursorHost(b:BlueprintBundle,name:string,records:RecordSession,budget:GuestBudget,viewer:ViewerMembrane,kernel:KernelCursors,
  invoke:(bp:string,verb:string,args:unknown,nested:Nested)=>Promise<unknown>,trustedPov=false,inspection=false):HostRpc {
  const target={blueprintId:b.id,hookOrVerb:name};
  const permitted=(bp:string)=>bp===b.id || b.dependencies?.includes(bp);
  const restricted=viewer.veilState!=="open" || !viewer.audiences.some(a=>a!=="pov_actor");
  return async (input,signal,nested)=>{
    signal.throwIfAborted();
    if (!frame.check(input)) throw new TypeError("Invalid host cursor");
    const {method,args}=input,[first,second,third]=args;
    if (method==="readEntity" || method==="queryRelations" || method==="authorityGrants" || method==="assignOffice" || method==="arrivalPose") {
      if (restricted && trustedPov && method==="authorityGrants" && typeof first==="string" && first===viewer.povEntityId)
        return kernel.grants(first,second ?? {},target);
      if (restricted ? !trustedPov || method==="authorityGrants" || method==="assignOffice" : !viewer.audiences.includes("gm_steward")) throw new Error("Objective world data requires a steward");
      if (method==="queryRelations") return kernel.relations(first,target);
      if (method==="assignOffice" && inspection) throw new Error("An inspection cannot assign an office");
      if (method==="assignOffice") return kernel.assignOffice(first,target);
      if (typeof first!=="string" || !first.trim()) throw new TypeError("Choose an entity");
      if (method==="arrivalPose") {
        const entity=await kernel.readEntity(first,target);
        if (!entity || typeof second!=="string" || (await kernel.readEntity(second,target))?.kind!=="place")
          throw new TypeError("Choose a destination");
        budget.query(target);
        return arrivalPose(records.tx,records.cut,entity,{realityId:records.cut.realityId,placeId:second});
      }
      return method==="readEntity" ? kernel.readEntity(first,target) : kernel.grants(first,second ?? {},target);
    }
    if (method==="callVerb") {
      const ask=typeof first!=="string" ? first : args.length===3 ? {blueprintId:first,verb:second,args:third}
        : {verb:first,args:second ?? {}};
      if (!verbAsk.check(ask)) throw new TypeError("Invalid nested verb");
      const bp=ask.blueprintId ?? b.id;
      if (!permitted(bp)) throw new Error("Undeclared Blueprint dependency");
      budget.query(target);
      return await invoke(bp,ask.verb,ask.args,nested);
    }
    const single=method==="get" || method==="put" || method==="tombstone";
    let ask=first;
    if (typeof first==="string") {
      const parts=first.split(":");
      if (parts.length>2) throw new TypeError("Invalid table name");
      const tableId=parts.pop()!,blueprintId=parts[0] ?? b.id;
      if (single) ask={tableId,blueprintId,recordId:second,...(method==="put" && {data:third})};
      else {
        if (second!=null && typeof second!=="object") throw new TypeError("Invalid query");
        ask={...second,tableId,blueprintId};
      }
    }
    if (!recordAsk.check(ask)) throw new TypeError("Invalid record request");
    const blueprintId=ask.blueprintId ?? b.id;
    if (!permitted(blueprintId)) throw new Error("Undeclared Blueprint dependency");
    // Only verified catalog code reached through an authorized verb receives
    // the working copy. Dependencies still have to publish the referenced table.
    const internal=trustedPov && restricted;
    const membrane=internal ? undefined : viewer;
    const query={...ask,blueprintId,viewerMembrane:membrane};
    const table=records.table(query);
    if (blueprintId!==b.id && !table.public || !internal && table.audiences && !table.audiences.some(a=>viewer.audiences.includes(a) && (!restricted || a==="pov_actor")))
      throw new Error("Table unavailable to this viewer");
    if (single && !ask.recordId) throw new TypeError("Choose a record");
    const key={tableId:query.tableId,blueprintId,recordId:ask.recordId!};
    const get=(membrane?:ViewerMembrane)=>{
      budget.query(target);
      return records.get(key,membrane);
    };
    if (method==="get") return await get(membrane);
    if (method==="put" || method==="tombstone") {
      if (inspection) throw new Error("An inspection cannot change records");
      if (blueprintId!==b.id) throw new Error("Only the owning Blueprint can change this table");
      if (restricted && !internal && await get() && !await get(viewer))
        throw new Error("Record unavailable to this viewer");
      const result=method==="put" ? await records.put(key,ask.data) : await records.tombstone(key);
      if (restricted && !internal && method==="put" && !await get(viewer))
        throw new Error("Record unavailable to this viewer");
      return result;
    }
    budget.query(target);
    const {tx,cut,edits}=records;
    if (method==="query") return await queryRecordsAt(tx,cut,query,edits.values());
    const groups=await aggregateAt(tx,cut,method==="count" ? {...query,aggregate:"count",groupBy:undefined} : query,edits.values());
    return method==="aggregate" && ask.groupBy ? groups : groups[0].value;
  };
}
