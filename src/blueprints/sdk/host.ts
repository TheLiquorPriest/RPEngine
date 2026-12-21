// CORE §9.2. Interpret the JSON ABI on the transaction owner. The guest has
// no branch, SQL, viewer or permission parameters.
import { arr, compile, map, num, obj, oneOf, opt, str, union, unknown } from "@earendil-works/pi-schema";
import { aggregateAt, queryRecordsAt, type ViewerMembrane } from "./query";
import type { RecordSession } from "./records";
import type { GuestBudget, HostRpc, Nested } from "./runtime";
import { id, text, type BlueprintBundle } from "./schema";

const frame=compile(obj({method:oneOf(["get","query","put","tombstone","count","aggregate","callVerb"]),
  args:arr(unknown(),{minItems:1,maxItems:3})}));
const recordAsk=compile(obj({blueprintId:opt(id),tableId:id,recordId:opt(text),data:opt(unknown()),
  filters:opt(map(union([text,num(),arr(text,{maxItems:50})]))),q:opt(str()),cursor:opt(text),limit:opt(num()),
  direction:opt(oneOf(["asc","desc"])),sortBy:opt(oneOf(["sortNum","sortText","recordId"])),
  aggregate:opt(oneOf(["count","sum","min","max"])),field:opt(oneOf(["sortNum","numA","numB"])),groupBy:opt(text)}));
const verbAsk=compile(obj({blueprintId:opt(id),verb:id,args:unknown()}));

export function cursorHost(b:BlueprintBundle,name:string,records:RecordSession,budget:GuestBudget,viewer:ViewerMembrane,
  invoke:(bp:string,verb:string,args:unknown,nested:Nested)=>Promise<unknown>):HostRpc {
  const target={blueprintId:b.id,hookOrVerb:name};
  const permitted=(bp:string)=>bp===b.id || b.dependencies?.includes(bp);
  const restricted=viewer.veilState!=="open" || !viewer.audiences.some(a=>a!=="pov_actor");
  return async (input,signal,nested)=>{
    signal.throwIfAborted();
    if (!frame.check(input)) throw new TypeError("Invalid host cursor");
    const {method,args}=input,[first,second,third]=args;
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
    const query={...ask,blueprintId,viewerMembrane:viewer};
    const table=records.table(query);
    if (blueprintId!==b.id && !table.public || table.audiences && !table.audiences.some(a=>viewer.audiences.includes(a) && (!restricted || a==="pov_actor")))
      throw new Error("Table unavailable to this viewer");
    if (single && !ask.recordId) throw new TypeError("Choose a record");
    const key={tableId:query.tableId,blueprintId,recordId:ask.recordId!};
    if (method==="put" || method==="tombstone") {
      if (blueprintId!==b.id) throw new Error("Only the owning Blueprint can change this table");
      if (restricted && await records.get(key) && !await records.get(key,viewer))
        throw new Error("Record unavailable to this viewer");
      const result=method==="put" ? await records.put(key,ask.data) : await records.tombstone(key);
      if (restricted && method==="put" && !await records.get(key,viewer))
        throw new Error("Record unavailable to this viewer");
      return result;
    }
    budget.query(target);
    const {tx,cut,edits}=records;
    if (method==="get") return await records.get(key,viewer);
    if (method==="query") return await queryRecordsAt(tx,cut,query,edits.values());
    const groups=await aggregateAt(tx,cut,method==="count" ? {...query,aggregate:"count",groupBy:undefined} : query,edits.values());
    return method==="aggregate" && ask.groupBy ? groups : groups[0].value;
  };
}
