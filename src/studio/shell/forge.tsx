// UX §7.5. Load the code editor only when the owner enters a branch Workshop.
import { useState, useMemo } from "preact/hooks";
import { Dialog } from "../components";
import { studioRequests, words } from "../workshop/http";
import { createHttpWorkshopClient, WorkshopBlueprintForge, type ForgeHost } from "../workshop";
const enc=encodeURIComponent;
export function Forge({w,b}:{w:string;b:string}) {
  const [detail,show]=useState<string>();
  const [selected,select]=useState<string>();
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
      page:cursor=>void client.getViewSpecs("gm.desk.panel",cursor).then(page=>show(page.items.map(i=>
        i.viewSpec.nodes.map(n=>("title" in n ? n.title : "")).join(" ")).join(" ") || "End of entries."),
        ()=>show("Couldn’t load this page.")),
      async describeChange(rule,description) {
        const bundle=JSON.parse(rule.source);
        const [major,minor,patch]=rule.semver.split(/[.+-]/);
        const semver=[major,minor,Number(patch)+1].join(".");
        const draft={...rule,description,semver,source:JSON.stringify({...bundle,description,semver},null,2)};
        const result=await client.validateBlueprint(draftFields(draft));
        if (!result.compiled) throw Error(result.errors.join(" "));
        return draftFields(draft);
      },
    };
  },[w,b,client]);
  return <>
    <WorkshopBlueprintForge key={selected} client={client} host={host} initialBlueprintId={selected} />
    {detail && <Dialog title="Preview" close={()=>show(undefined)}><p>{detail}</p></Dialog>}
  </>;
}
function draftFields({blueprintId,description,semver,source,viewSpecs}:import("../workshop").BlueprintDraft) {
  return {blueprintId,description,semver,source,viewSpecs};
}
