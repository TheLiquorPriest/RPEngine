// CORE §9.2 and UX §6.2. The perceived inventory page owns the join keys.
// Each extension gets its own savepoint and may only contribute to those keys.
import { extensionFault, hydrateViewSpecAt, joinedAt, projectViewRows, viewQuerySource, type BlueprintBundle } from "../../blueprints";
import { validateExtension, compositionOrder, lookupPath } from "../../blueprints/forge/validate";
import { blueprintRows } from "../../kernel/cow/projections";
import { recordAudience } from "./records";
import { ref, type Context, type Head } from "../server/wire";

export async function contributions(c:Context,h:Head,ids:string[],owner?:string) {
  const viewerMembrane=recordAudience(c);
  const extensions:Record<string,unknown>=Object.create(null);
  const extensionFaults:{blueprintId:string;status:"faulted";reason:string}[]=[];
  const joinedColumns:NonNullable<NonNullable<BlueprintBundle["extendsWorkspace"]>["joinedColumns"]>=[];
  const cells=new Map<string,Record<string,unknown>>();
  function fail(b:BlueprintBundle,error:unknown) {
    const fault=extensionFault(b,error);
    extensionFaults.push(fault);
    extensions[b.id]={status:"faulted",error:fault.reason};
  }
  await c.sql.begin("isolation level repeatable read read only",async tx=>{
    const rows=await tx<{bundle:BlueprintBundle}[]>`select bundle_jsonb bundle
      from (${blueprintRows(tx,h.cut,"mount")}) m where enabled and granularity<>'off'
      and bundle_jsonb#>>'{extendsWorkspace,target}'='kernel:belongings' order by blueprint_id limit 5`;
    let ordered:BlueprintBundle[];
    try { ordered=compositionOrder(rows.map(r=>r.bundle)); }
    catch (error) { for (const {bundle} of rows) fail(bundle,error); return; }
    for (const b of ordered) {
      c.signal.throwIfAborted();
      try {
        const extension=await tx.savepoint(async sub=>{
          validateExtension(b);
          const x=b.extendsWorkspace!;
          const panels=b.viewSpecs.filter(spec=>spec.audiences.some(a=>viewerMembrane.audiences.includes(a)));
          const visible=({specId}:{specId?:string})=>!specId || panels.some(s=>s.specId===specId);
          const slots={...x,subTabs:x.subTabs?.filter(visible),detailSections:x.detailSections?.filter(visible),
            joinedColumns:x.joinedColumns?.filter(visible),badges:x.badges?.filter(visible),
            rowActions:x.rowActions?.filter(a=>visible(a) && b.verbs.some(v=>v.name===a.verb && viewerMembrane.audiences.includes(v.audience)))};
          const verbs=Object.fromEntries(b.verbs.flatMap(v=>[[v.name,v.audience],["bp."+b.id+"."+v.name,v.audience]]));
          const tabs:Record<string,unknown>=Object.create(null);
          for (const tab of slots.subTabs ?? []) {
            const spec=panels.find(s=>s.specId===tab.specId);
            if (!spec) throw new Error("Missing panel");
            const primary=spec.workspace?.query ?? Object.keys(spec.queries ?? {})[0];
            const source=spec.queries?.[primary],table=b.tables?.find(t=>t.tableId===source?.tableId);
            const filters=owner && table?.indexMap?.ownerEntityId && !Object.hasOwn(source?.filters ?? {},"ownerEntityId") ?
              {ownerEntityId:owner} : undefined;
            // The cells already carry the display values. Keep the column data
            // without copying unrelated notes or whole lists of entity IDs.
            const ledger=spec.nodes.filter(n=>n.type!=="ActionButton" && n.type!=="VerbForm");
            const itemFields=ledger.length===1 && ledger[0].type==="LedgerTable" && !spec.$bind ?
              ledger[0].columns.map(col=>col.key) : undefined;
            tabs[spec.specId]=await hydrateViewSpecAt(sub,h.cut,{id:b.id,verbs,spec,tables:b.tables,contributors:[],itemFields},
              {...ref(c),blueprintId:b.id,specId:spec.specId,viewerMembrane,selectedId:owner,filters});
          }
          const name=x.query ?? "rows";
          const queries:Record<string,Awaited<ReturnType<typeof joinedAt>>>=Object.create(null);
          const parts=[...slots.joinedColumns ?? [],...slots.badges ?? [],...slots.detailSections ?? [],
            ...slots.rowActions ?? [],...slots.subTabs ?? []];
          for (const key of new Set([name,...slots.joinedColumns?.map(col=>col.query ?? name) ?? []])) {
            const source=panels.find(s=>Object.hasOwn(s.queries ?? {},key))?.queries?.[key] ??
              (key===name && x.tableId ? {tableId:x.tableId} : undefined);
            if (!source) throw new Error("Missing extension query");
            const request=viewQuerySource({viewerMembrane,selectedId:owner},b,source);
            const fields=parts.flatMap(p=>(p.query ?? name)===key && p.field ? [p.field] : []);
            const rows=ids.length===0 ? [] : await joinedAt(sub,h.cut,request,ids);
            queries[key]=fields.length ? projectViewRows(rows,[...fields,"tone"]) : rows;
          }
          const {[name]:data,...other}=queries;
          const result={status:"ok",slots,data,queries:other,subTabs:tabs};
          if (Buffer.byteLength(JSON.stringify({...extensions,[b.id]:result}))>196608) throw new RangeError("Narrow the extension page");
          return result;
        });
        extensions[b.id]=extension;
        for (const column of extension.slots.joinedColumns ?? []) {
          joinedColumns.push(column);
          const rows=column.query && column.query!==(extension.slots.query ?? "rows") ? extension.queries[column.query] : extension.data;
          for (const row of rows) if (row.parentRecordId && column.field) {
            const value=lookupPath(row.data,column.field);
            if (value==null || typeof value==="string" && !value.trim()) continue;
            const fields=cells.get(row.parentRecordId) ?? {};
            fields[column.key]=value;
            cells.set(row.parentRecordId,fields);
          }
        }
      } catch (error) {
        if (c.signal.aborted) throw error;
        fail(b,error);
      }
    }
  });
  return {extensions,extensionFaults,joinedColumns,cells};
}
