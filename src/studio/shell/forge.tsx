// UX §7.5. Load the code editor only when the owner enters a branch Workshop.
import { useState, useMemo } from "preact/hooks";
import { Dialog } from "../components";
import { studioRequests, words } from "../workshop/http";
import { createHttpWorkshopClient, WorkshopBlueprintForge, type ForgeHost } from "../workshop";
const enc=encodeURIComponent;
export function Forge({w,b,bpId}:{w:string;b:string;bpId?:string}) {
  const [detail,show]=useState<string>();
  const [selected,select]=useState(bpId);
  const client=useMemo(()=>createHttpWorkshopClient("",w,b),[w,b]);
  const host=useMemo<ForgeHost>(()=>{
    const base="/worlds/"+enc(w)+"/branches/"+enc(b);
    const http=studioRequests("");
    async function inspect(path:string) {
      try {
        const data=await http.get<Record<string,unknown>>(base+path);
        show(words(String(data.canonicalName ?? data.wordedSummary ?? data.summary ?? data.title ?? data.kind ?? ""),
          "This entry has no public description."));
      } catch { show("This entry is unavailable in this branch."); }
    }
    return {
      openBlueprint:select,openEntity:id=>void inspect("/entities/"+enc(id)+"/conservation"),
      openReceipt:id=>void inspect("/epistemics/inspect?receiptId="+enc(id)),
      illustration:id=><img alt="Illustration" src={"/api/v1"+base+"/media/"+enc(id)+"?thumbnail=true"} />,
      moveToken:(_id,_parcel,x,y)=>show("Preview position · "+x+" × "+y),
      page: client.getViewSpecs,
      describeChange: (rule, instruction) => client.draftChange(rule, instruction),
    };
  },[w,b,client]);
  return <>
    <WorkshopBlueprintForge key={selected} client={client} host={host} initialBlueprintId={selected} />
    {detail && <Dialog title="Preview" close={()=>show(undefined)}><p>{detail}</p></Dialog>}
  </>;
}
