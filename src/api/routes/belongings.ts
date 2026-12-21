// CORE §9.2 and UX §6.2. The perceived inventory page owns the join keys.
// Each extension gets its own savepoint and may only contribute to those keys.
import { hydrateViewSpecAt, joinedAt, type BlueprintBundle } from "../../blueprints";
import { validateExtension, compositionOrder } from "../../blueprints/forge/validate";
import { blueprintRows } from "../../kernel/cow/projections";
import { recordAudience } from "./records";
import { ref, type Context, type Head } from "../server/wire";

export async function contributions(c:Context,h:Head,ids:string[],owner?:string) {
  const viewerMembrane=recordAudience(c);
  const extensions:Record<string,unknown>=Object.create(null);
  const extensionFaults:{blueprintId:string;status:"faulted";reason:string}[]=[];
  const joinedColumns:NonNullable<NonNullable<BlueprintBundle["extendsWorkspace"]>["joinedColumns"]>=[];
  const cells=new Map<string,Record<string,unknown>>();
  function fail(b:BlueprintBundle) {
    const reason=b.title+" couldn’t load. Try again.";
    extensionFaults.push({blueprintId:b.id,status:"faulted",reason});
    extensions[b.id]={status:"faulted",error:reason};
  }
  await c.sql.begin("isolation level repeatable read read only",async tx=>{
    const rows=await tx<{bundle:BlueprintBundle}[]>`select bundle_jsonb bundle
      from (${blueprintRows(tx,h.cut,"mount")}) m where enabled and granularity<>'off'
      and bundle_jsonb#>>'{extendsWorkspace,target}'='kernel:belongings' order by blueprint_id limit 5`;
    let ordered:BlueprintBundle[];
    try { ordered=compositionOrder(rows.map(r=>r.bundle)); }
    catch { for (const {bundle} of rows) fail(bundle); return; }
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
            const filters=owner && table?.indexMap?.ownerEntityId && !source?.filters?.ownerEntityId ?
              {ownerEntityId:owner} : undefined;
            tabs[spec.specId]=await hydrateViewSpecAt(sub,h.cut,{id:b.id,verbs,spec,tables:b.tables,contributors:[]},
              {...ref(c),blueprintId:b.id,specId:spec.specId,viewerMembrane,selectedId:owner,filters});
          }
          const name=x.query ?? "rows";
          const queries:Record<string,Awaited<ReturnType<typeof joinedAt>>>=Object.create(null);
          for (const key of new Set([name,...slots.joinedColumns?.map(col=>col.query ?? name) ?? []])) {
            const source=panels.find(s=>s.queries?.[key])?.queries?.[key];
            const tableId=source?.tableId ?? (key===name ? x.tableId : undefined);
            const table=b.tables?.find(t=>t.tableId===tableId);
            if (!table || table.audiences && !table.audiences.some(a=>viewerMembrane.audiences.includes(a)))
              throw new Error("Unavailable table");
            const filters={...source?.filters};
            for (const [field,value] of Object.entries(filters)) if (value==="$selectedId") {
              if (!owner) throw new Error("Missing selection");
              filters[field]=owner;
            }
            queries[key]=await joinedAt(sub,h.cut,{...source,filters,blueprintId:b.id,tableId:table.tableId,viewerMembrane},ids);
          }
          const {[name]:data,...other}=queries;
          const result={status:"ok",slots,data,queries:other,subTabs:tabs};
          if (Buffer.byteLength(JSON.stringify([extensions,result]))>196608) throw new RangeError("Narrow the extension page");
          return result;
        });
        extensions[b.id]=extension;
        for (const column of extension.slots.joinedColumns ?? []) {
          joinedColumns.push(column);
          const rows=column.query && column.query!==extension.slots.query ? extension.queries[column.query] : extension.data;
          for (const row of rows) if (row.parentRecordId && column.field) {
            const fields=cells.get(row.parentRecordId) ?? {};
            fields[column.key]=(row.data as Record<string,unknown>)[column.field];
            cells.set(row.parentRecordId,fields);
          }
        }
      } catch (error) {
        if (c.signal.aborted) throw error;
        fail(b);
      }
    }
  });
  return {extensions,extensionFaults,joinedColumns,cells};
}
