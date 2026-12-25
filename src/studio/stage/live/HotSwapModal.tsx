// API §3.5, UX §6.7 and CONTRACT §8.7. Preview and commit the same model,
// effort, default policy and execution revision over the shared Live store.
import { useState } from "preact/hooks";
import { Dialog } from "../../components";
import type { Connection, ModelList } from "../../system/ConnectionsSection";
import type { HotSwapReplyView, HotSwapRequest } from "../../live-store";
import { PageButtons, usePages } from "../../workshop/state";
import { enc, query } from "../client";
import { human, Status, title, useStageRead } from "../state";
import { changed, useCommand } from "./board";
import { useGuard, type PinnedDialog } from "./StopBlastDialog";

type Swap=Omit<HotSwapRequest,"opId">;
export function HotSwapModal(props:PinnedDialog) {
  const {view,pin,store}=props;
  const guard=useGuard(props);
  const command=useCommand();
  const seat=view.seats.find(s=>s.seatId===pin.targetId);
  const [connectionId,select]=useState(""),[modelId,pick]=useState(""),[effort,think]=useState("");
  const [persistAsDefault,persist]=useState(seat?.status==="failed");
  const [preview,set]=useState<{input:Swap;result:HotSwapReplyView}>();
  const connections=useStageRead<Connection[]>("/connections",undefined,0,true);
  const connection=connections.data?.find(c=>c.id===connectionId);
  const pages=usePages();
  const models=useStageRead<ModelList>(connection && connection.kind!=="antigravity_acp" ?
    query("/connections/"+enc(connectionId)+"/models",{cursor:pages.cursor,limit:50}) : undefined,undefined,0,true);
  const choices=models.data?.models ?? [];
  const selected=choices.find(m=>m.modelId===modelId);
  const efforts=selected?.efforts ?? [];
  if (!guard.valid || !seat) return null;
  function choose(id:string) {
    pick(id);
    think("");
    command.report("");
  }
  async function submit() {
    if (!guard.check() || !pin.targetId || !pin.expectedExecutionRev) return;
    const input=preview?.input ?? {seatId:pin.targetId,expectedExecutionRev:pin.expectedExecutionRev,
      connectionId,modelId,effort:effort || undefined,persistAsDefault};
    try {
      const result=await store.hotSwapModel({...input,previewOnly:!preview});
      switch (result.status) {
        case "expired": case "target_changed": guard.dismiss(changed); break;
        case "invalid_effort": set(undefined); return "This model needs a different effort. Choose another level.";
        case "preview":
          if (guard.check()) set({input,result});
          break;
        case "pending_next_call": guard.dismiss(pin.label+" · "+human(modelId,"Model")+" pending for the next call"); break;
        case "applied": guard.dismiss(pin.label+" · "+human(modelId,"Model")+" applied"); break;
      }
    } catch (error) { guard.reject(error); }
  }
  return <Dialog title={"Model & effort · "+pin.label} close={()=>guard.dismiss()} busy={command.busy}>
    <div class="stack">
      <p>Current · {human(seat.connectionName,"Default connection")} · {human(seat.modelId,"Default model")} · {human(seat.effort,"Default effort")}</p>
      {!connections.data ? <Status read={connections} label="Connections"/> : !connections.data.length ?
        <p>Set up a model in System → Connections first.</p> : <fieldset class="stack" disabled={command.busy || !!preview}>
        <label>Connection<select value={connectionId} onChange={e=>{select(e.currentTarget.value);pages.reset();choose("");}}>
          <option value="">Choose a connection</option>
          {connections.data.map(c=><option value={c.id}>{human(c.label,"Saved connection")}</option>)}
        </select></label>
        {connection && <>
          <label>Model<select value={modelId} onChange={e=>choose(e.currentTarget.value)}>
            <option value="">Choose a model</option>
            {connection.modelId && !choices.some(m=>m.modelId===connection.modelId) &&
              <option value={connection.modelId}>{human(connection.modelId,"Current model")} · Saved</option>}
            {choices.map(m=><option value={m.modelId}>{human(m.name || m.modelId,"Available model")}</option>)}
          </select></label>
          {!models.data && connection.kind!=="antigravity_acp" && <Status read={models} label="Model catalog"/>}
          {connection.kind==="antigravity_acp" && !connection.modelId && <p>Choose a model in System → Connections first.</p>}
          {models.data?.liveUnavailable && <p>Live catalog unavailable. Showing saved choices.</p>}
          <PageButtons {...pages} next={models.data?.nextCursor ?? null} move={cursor=>{choose("");pages.move(cursor);}}/>
          <label>Effort<select value={effort} onChange={e=>think(e.currentTarget.value)}>
            <option value="">Model default</option>{efforts.map(level=><option value={level}>{title(level)}</option>)}
          </select></label>
        </>}
        <label class="row"><input type="checkbox" checked={persistAsDefault}
          onChange={e=>persist(e.currentTarget.checked)}/>Also set as default for future turns</label>
      </fieldset>}
      {preview && <div class="callout stack">
        <strong>{human(modelId,"Selected model")} · {effort || "Model default"}</strong>
        <p>One-time prefix cache reset. Signed thinking from another provider won’t be sent.</p>
        <p>{preview.result.currentTokens.toLocaleString()} tokens in use · {preview.result.targetContextWindow.toLocaleString()} available</p>
        {!preview.result.fitsContextWindow && <p>Handle Rescue · About {preview.result.handleRescueTokensEstimated.toLocaleString()} tokens will move to handles.</p>}
        <button disabled={command.busy} onClick={()=>set(undefined)}>Change selection</button>
      </div>}
      {command.note && <p role="alert">{command.note}</p>}
      <div class="row"><button disabled={command.busy} onClick={()=>guard.dismiss()}>Cancel</button>
        <button class="primary" disabled={!connection || !modelId || command.busy || !!store.error}
          onClick={()=>void command.run(submit)}>{command.busy ? preview ? "Applying…" : "Checking…" : preview ? "Apply" : "Preview"}</button>
      </div>
    </div>
  </Dialog>;
}
