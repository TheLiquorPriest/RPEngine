// UX §4.1 and API §4. Preserve the underlying workspace and its exact viewing cut.
import { useEffect, useState } from "preact/hooks";
import type { FormArgs } from "../../blueprints/viewspec";
import { words } from "../workshop/http";
import { Dialog, type ViewHost } from "./interactive-primitives";
import { PermissionRequired, readPage } from "./reads";
import { ViewSpecRenderer } from "./ViewSpecRenderer";

type Description=string|{label?:string;displayName?:string;name?:string;summary?:string;role?:string;title?:string;
  kind?:string;knownName?:string;stance?:string;collectiveName?:string};
type Facet={title?:string;spec?:unknown;viewSpec?:unknown;blueprintId?:string;nodes?:unknown;hostSlot?:string};
interface Detail {
  asOfStateSeq:number;
  identity?:Description;entity?:Description;displayName?:string;
  location?:Description;ownership?:Description;
  locationSummary?:Description;ownershipSummary?:Description;
  roles?:Description[];holds_office_in?:Description[];holdsOfficeIn?:Description[];
  perceivedStance?:Description;
  facets?:Facet[]|Record<string,Facet[]>;blueprintFacets?:Facet[];
}
function caption(d?:Description) {
  if (!d) return "";
  if (typeof d==="string") return words(d,"");
  const role=[d.role,d.collectiveName].filter(Boolean).join(" · ");
  return words(d.summary ?? d.knownName ?? d.displayName ?? d.name ?? d.label ?? d.title ?? d.stance ?? role,"");
}
export function EntityQuickInspector({host,entityId,close,asOfStateSeq=host.asOfStateSeq}:{
  host:ViewHost<FormArgs>;entityId:string;close():void;asOfStateSeq?:number;
}) {
  const [attempt,retry]=useState(0),[data,show]=useState<Detail>(),[error,fail]=useState<unknown>();
  useEffect(()=>{
    const controller=new AbortController();
    show(undefined);fail(undefined);
    void readPage<Detail>({...host,asOfStateSeq},"/entities/"+encodeURIComponent(entityId)+"/quick-inspector",
      new URLSearchParams(),controller.signal).then(show,e=>{if (!controller.signal.aborted) fail(e);});
    return ()=>controller.abort();
  },[entityId,attempt,asOfStateSeq,host.worldId,host.branchId,host.veil,host.seatId,host.realityId]);
  const identity=data?.identity ?? data?.entity;
  const roles=data?.roles ?? data?.holds_office_in ?? data?.holdsOfficeIn ?? [];
  const facets=data?.facets ?? data?.blueprintFacets ?? [];
  return <Dialog drawer title={caption(identity) || caption(data?.displayName) || "Details"} close={close}>
    <div class="stack fields">{error ?
      <div role="alert">{error instanceof PermissionRequired ? "You don’t have access to these details." : "Couldn’t load these details."}
        <button onClick={()=>retry(attempt+1)}>Retry</button></div> :
      !data ? <p role="status">Loading…</p> : <>
        <dl class="facts">
          {typeof identity==="object" && identity.kind && <div><dt>Kind</dt><dd>{caption(identity.kind)}</dd></div>}
          <div><dt>Location</dt><dd>{caption(data.locationSummary ?? data.location) || "Unknown"}</dd></div>
          <div><dt>Ownership</dt><dd>{caption(data.ownershipSummary ?? data.ownership) || "Unknown"}</dd></div>
          {roles.length>0 && <div><dt>Roles</dt><dd>{roles.map(r=><p>{caption(r)}</p>)}</dd></div>}
          {data.perceivedStance && <div><dt>Apparent stance</dt><dd>{caption(data.perceivedStance)}</dd></div>}
        </dl>
        {(Array.isArray(facets) ? facets : Object.values(facets).flat()).map(f=><section class="stack">
          {f.title && <h4>{words(f.title,"Details")}</h4>}
          <ViewSpecRenderer host={{...host,asOfStateSeq:data.asOfStateSeq}} scope={{readOnly:true}}
            document={f.spec ?? f.viewSpec ?? {nodes:f.nodes,hostSlot:f.hostSlot}}/>
        </section>)}
      </>}
    </div>
  </Dialog>;
}
