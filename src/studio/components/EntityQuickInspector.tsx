// UX §4.1 and API §4. Preserve the underlying workspace and its exact viewing cut.
import { useContext, useEffect, useState } from "preact/hooks";
import type { FormArgs } from "../../blueprints/viewspec";
import { PinToCaseboard } from "../graphs/PinToCaseboard";
import { createHttpPlayClient } from "../play/client";
import { words } from "../workshop/http";
import { Dialog, View, type ViewHost } from "./interactive-primitives";
import { PermissionRequired, readPage } from "./reads";
import { ViewSpecRenderer } from "./ViewSpecRenderer";
import type { WorkspacePage } from "./workspace";

type Relation={displayName:string;type:string;officeTitle?:string};
type Facet=Pick<WorkspacePage,"extensions"|"extensionFaults"> & {
  title:string;blueprintId:string;specId:string;nodes:unknown;hostSlot:string;
};
interface Detail {
  asOfStateSeq:number;
  realityId:string;
  kind:string;
  displayName:string;
  location:{displayName:string}|null;
  ownership:Relation[];
  roles:Relation[];
  perceivedStance?:{claimFacet:string;claimMd:string;stance?:string}[];
  facets:Record<string,Facet[]>;
}
function label(value:string) {
  return words(value.replace(/_/g," ").replace(/([a-z])([A-Z])/g,"$1 $2").replace(/^./,c=>c.toUpperCase()),"Details");
}
function fullRecord(host:ViewHost<FormArgs>,entityId:string,kind:string) {
  const match=location.hash.match(/^(#\/w\/[^/?#]+\/b\/[^/?#]+)/);
  const root=host.worldId && host.branchId ?
    "#/w/"+encodeURIComponent(host.worldId)+"/b/"+encodeURIComponent(host.branchId) : match?.[1];
  if (!root) return;
  // Same entity destinations as World search. System routes take record
  // keys, which need not be the same as the underlying entity IDs.
  const area=kind==="person" ? "cast" : kind==="place" ? "map" : "belongings";
  const destination=kind==="collective" ? "systems/collectives-governance/governance" : area+"/"+encodeURIComponent(entityId);
  const params=new URLSearchParams(location.hash.split("?")[1]);
  const query=new URLSearchParams();
  for (const key of ["asOfTurnSeq","realityId","seatId"]) if (params.has(key)) query.set(key,params.get(key)!);
  if (host.realityId) query.set("realityId",host.realityId);
  return root+"/world/"+destination+(query.size ? "?"+query : "");
}
export function EntityQuickInspector({host,entityId,close,asOfStateSeq=host.asOfStateSeq}:{
  host:ViewHost<FormArgs>;entityId:string;close():void;asOfStateSeq?:number;
}) {
  const scope=useContext(View);
  const [attempt,retry]=useState(0),[data,show]=useState<Detail>(),[error,fail]=useState<unknown>();
  useEffect(()=>{
    const controller=new AbortController();
    show(undefined);fail(undefined);
    void readPage<Detail>({...host,asOfStateSeq},"/entities/"+encodeURIComponent(entityId)+"/quick-inspector",
      new URLSearchParams(),controller.signal).then(show,e=>{if (!controller.signal.aborted) fail(e);});
    return ()=>controller.abort();
  },[entityId,attempt,asOfStateSeq,host.worldId,host.branchId,host.veil,host.seatId,host.realityId]);
  const href=data && fullRecord(host,entityId,data.kind);
  return <Dialog drawer title={words(data?.displayName ?? "","") || "Details"} close={close}>
    <div class="stack fields">{error ?
      <div role="alert">{error instanceof PermissionRequired ? "You don’t have access to these details." : "Couldn’t load these details."}
        <button onClick={()=>retry(attempt+1)}>Retry</button></div> :
      !data ? <p role="status">Loading…</p> : <>
        <dl class="facts">
          <div><dt>Kind</dt><dd>{label(data.kind)}</dd></div>
          <div><dt>Location</dt><dd>{words(data.location?.displayName ?? "","Unknown")}</dd></div>
          <div><dt>Ownership</dt><dd>{data.ownership.length ? data.ownership.map(r=>
            <p>{label(r.type)} · {words(r.displayName,"Unknown")}</p>) : "Unknown"}</dd></div>
          {!!data.roles.length && <div><dt>Roles</dt><dd>{data.roles.map(r=>
            <p>{words(r.officeTitle ?? "","Officer")} · {words(r.displayName,"Unknown")}</p>)}</dd></div>}
          {!!data.perceivedStance?.length && <div><dt>Apparent stance</dt><dd>{data.perceivedStance.map(r=>
            <p><strong>{label(r.claimFacet)}</strong> · {words(r.claimMd,r.stance ? label(r.stance) : "Unknown")}</p>)}</dd></div>}
        </dl>
        {scope && !scope.readOnly && host.worldId && host.branchId &&
          <PinToCaseboard source={{sourceKind:"entity",sourceRef:entityId,title:data.displayName}}
            client={createHttpPlayClient({worldId:host.worldId,branchId:host.branchId,seatId:host.seatId,
              principalKind:host.veil==="open"?"owner":"seat_player",veilOpen:host.veil==="open"})}/>}
        {href ? <a class="full-record" href={href} onClick={close}>Open Full Record ↗</a> :
          <button onClick={()=>{close();host.openEntity(entityId);}}>Open Full Record ↗</button>}
        {Object.values(data.facets).flat().map(f=><section class="stack">
          <h4>{words(f.title,"Details")}</h4>
          <ViewSpecRenderer host={{...host,asOfStateSeq:data.asOfStateSeq,realityId:data.realityId}} scope={{readOnly:true}}
            blueprintId={f.blueprintId} specId={f.specId} entityId={entityId}
            extensions={f.extensions} extensionFaults={f.extensionFaults}
            document={{nodes:f.nodes,hostSlot:f.hostSlot}}/>
        </section>)}
      </>}
    </div>
  </Dialog>;
}
