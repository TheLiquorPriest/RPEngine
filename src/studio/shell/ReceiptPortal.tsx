// UX 3.4. Mount in the active modal's subtree to keep Undo accessible, then
// enter the top layer after the dialog. Receipt clocks survive reparenting.
import { createContext } from "preact";
import { createPortal } from "preact/compat";
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Receipt } from "../components/interactive-primitives";
import { explain, words } from "../workshop/http";
import { SheetStack } from "./SheetStack";

export const Receipts=createContext<((receipt:Receipt)=>void)|undefined>(undefined);
export function useReceipts(epoch:string) {
  const channel=useMemo(()=>({epoch}),[epoch]);
  const active=useRef(channel);
  active.current=channel;
  const seq=useRef(0);
  const [queue,set]=useState<{channel:typeof channel;id:number;receipt:Receipt}[]>([]);
  const list=queue.filter(entry=>entry.channel===channel).slice(0,3);
  function show(receipt:Receipt) {
    if (active.current!==channel) return;
    const entry={channel,id:++seq.current,receipt};
    set(old=>[...old.filter(item=>item.channel===channel),entry]);
  }
  return {list,show,remove:(id:number)=>set(old=>old.filter(item=>item.id!==id))};
}
function Toast({receipt,remove}:{receipt:Receipt;remove():void}) {
  const [hover,over]=useState(false),[focused,focus]=useState(false);
  const [busy,save]=useState(false),[error,warn]=useState<unknown>();
  const [clock]=useState(()=>({left:15000}));
  useLayoutEffect(()=>{
    if (hover || focused || error || busy) return;
    const started=performance.now(),timer=setTimeout(remove,clock.left);
    return ()=>{clearTimeout(timer);clock.left-=performance.now()-started;};
  },[hover,focused,error,busy,clock]);
  return <article class="receipt-toast" onMouseEnter={()=>over(true)} onMouseLeave={()=>over(false)}
    onFocusIn={()=>focus(true)} onFocusOut={()=>focus(false)}>
    <span role="status">{words(receipt.summary,"Change saved")}</span>
    <button disabled={busy} onClick={async()=>{
      save(true);
      try {await receipt.undo();remove();}
      catch(e) {warn(e);save(false);}
    }}>{receipt.undoLabel ?? "Undo"}</button>
    <button aria-label="Dismiss" disabled={busy} onClick={remove}>×</button>
    {!!error && <p role="alert">{explain(error)}</p>}
  </article>;
}
export function ReceiptPortal({list,remove}:ReturnType<typeof useReceipts>) {
  const [parent,set]=useState<HTMLDialogElement>();
  const [portal]=useState(()=>{
    const el=document.createElement("section");
    el.className="receipt-portal";
    el.setAttribute("popover","manual");
    el.setAttribute("aria-label","Recent changes");
    return el;
  });
  useLayoutEffect(()=>{
    const host=parent?.isConnected ? parent : document.querySelector(".studio.shell") ?? document.querySelector(".play");
    if (!host) return;
    host.append(portal);
    portal.hidden=!list.length;
    if (list.length) portal.showPopover?.();
    return ()=>{portal.hidePopover?.();portal.remove();};
  },[parent,!!list.length]);
  return <><SheetStack onTop={set}/>{createPortal(list.map(({id,receipt})=>
    <Toast key={id} receipt={receipt} remove={()=>remove(id)}/>),portal)}</>;
}
