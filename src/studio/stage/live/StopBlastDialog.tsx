// API §3.5 and UX §6.7 S-CDO-2. A preview never authorizes a different execution.
import { useLayoutEffect, useRef } from "preact/hooks";
import { Dialog } from "../../components";
import { StudioError } from "../../workshop/http";
import { ReadStatus, useRead } from "../../workshop/state";
import { useStage } from "../state";
import { changed, matches, nameOf, useCommand, type Desk, type Target } from "./board";

export type PinnedDialog=Desk & {pin:Target;close():void};
export function useGuard({pin,store,close}:PinnedDialog) {
  const {show}=useStage();
  const active=useRef(true);
  const valid=matches(store,pin);
  function dismiss(note?:string) {
    if (!active.current) return;
    active.current=false;
    if (note) show({summary:note});
    close();
  }
  useLayoutEffect(()=>{
    if (!valid) dismiss(changed);
  },[valid]);
  useLayoutEffect(()=>()=>{active.current=false;},[]);
  function check() {
    if (active.current && !matches(store,pin)) dismiss(changed);
    return active.current;
  }
  function reject(error:unknown) {
    if (error instanceof StudioError && String(error.error.code)==="target_changed") dismiss(changed);
    else throw error;
  }
  return {valid,dismiss,check,reject};
}
export function StopBlastDialog(props:PinnedDialog) {
  const {pin,view,store}=props;
  const guard=useGuard(props);
  const command=useCommand();
  const {scope,targetId,expectedExecutionRev,turnSeq}=pin;
  const request={scope,targetId,expectedExecutionRev};
  const preview=useRead(async()=>{
    if (!guard.check()) throw Error(changed);
    return store.requestStop({...request,previewOnly:true});
  },[pin,store]);
  if (!guard.valid) return null;
  const data=preview.data;
  const lead=data?.affectedSeats.includes("lead");
  const everyone=scope==="run_all" || lead;
  function names(ids:readonly string[]) {
    return ids.map(id=>nameOf(view,id)).join(", ") || "None";
  }
  async function stop() {
    if (!guard.check() || !data) return;
    try {
      const reply=await store.requestStop({...request,confirmTurnSeq:turnSeq});
      if (!reply.stopped) return "Stop was not confirmed. Refresh the turn before trying again.";
      guard.dismiss(reply.beforeReleaseCommitPoint ? everyone ? "■ Turn stopped" : pin.label+" stopped" :
        "Settlement stopped. Released prose is unchanged.");
    } catch (error) {
      if (error instanceof StudioError && String(error.error.code)==="turn_lead_stop_confirm_required") {
        preview.refresh();
        return "Stopping the Author stops this turn. Review the new preview.";
      }
      guard.reject(error);
    }
  }
  return <Dialog title={"Stop "+pin.label+"?"} close={()=>guard.dismiss()} busy={command.busy}>
    {!data ? <ReadStatus {...preview} label="Stop preview"/> : <div class="stack">
      {lead && scope!=="run_all" && <strong data-tone="warn">This includes the Author and will stop the entire turn.</strong>}
      <p>{data.beforeReleaseCommitPoint ? everyone ?
        "Before release, stopping cancels work and restores your draft. If release wins, the published prose stays." :
        "The turn has not been released. Other participants can keep working." :
        "Already released. Only remaining work will stop. Published prose stays."}</p>
      <p><strong>Affected</strong> · {names(lead ? [...data.affectedSeats,...data.unaffectedSeats] : data.affectedSeats)}</p>
      <p><strong>Unaffected</strong> · {lead ? "None" : names(data.unaffectedSeats)}</p>
      <div class="row"><button disabled={command.busy} onClick={()=>guard.dismiss()}>Cancel</button>
        <button class="danger" disabled={command.busy || !!store.error}
          onClick={()=>void command.run(stop)}>{command.busy ? "◼ Stopping…" :
            (everyone ? "■ Stop Turn #" : "Confirm Stop · Turn #")+turnSeq}</button></div>
      {command.note && <p role="alert">{command.note}</p>}
    </div>}
  </Dialog>;
}
