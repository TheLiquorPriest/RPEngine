// UX §14.5, API §14.2 and CORE §16.7. A trial never sends a turn.
// Approval belongs to one requested duration, reality and observed branch head.
import { useState } from "preact/hooks";
import { Dialog } from "../components";
import { words } from "../workshop/http";
import { ReadStatus, useRead } from "../workshop/state";
import type { PlayClient } from "./client";

export interface Preview {
  startClockMs:number; requestedTargetClockMs:number; throughClockMs:number; stoppedEarly:boolean;
  stoppingHinge?:{atClockMs?:number;formattedDate:string;title:string;summary:string};
  crossedCycles:{label:string;count:number;summary:string}[]; wordedSummary:string; paused:boolean;
}
interface Trial extends Preview {
  dryRun:boolean; advanceMs:number; asOfStateSeq:number; realityId:string;
}
export function storyTime(ms:number) {
  return new Date(ms).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short",timeZone:"UTC"});
}
export function StopSummary({preview:p,open}:{preview:Preview;open:boolean}) {
  const cycles=new Map<string,number>();
  for (const cycle of p.crossedCycles) {
    const label=words(cycle.label,"Scheduled event");
    cycles.set(label,(cycles.get(label) ?? 0)+cycle.count);
  }
  const stop=p.stoppingHinge;
  return <section class="stack" aria-live="polite">
    <strong>Requested span</strong>
    <p>{storyTime(p.startClockMs)} → {storyTime(p.requestedTargetClockMs)}</p>
    {cycles.size>0 ? <div><strong>Scheduled cycles crossed</strong>
      <ul>{[...cycles].map(([label,count])=><li key={label}>{label} · {count}</li>)}</ul>
    </div> : open && <p>No scheduled cycles crossed.</p>}
    {p.paused ? <p data-tone="info">Clock paused. Resume this clock in Realities to advance time.</p> :
      p.stoppedEarly || stop ? <aside class="callout" data-tone="warn">
        <strong>Stops early on {storyTime(stop?.atClockMs ?? p.throughClockMs)} for: </strong>
        {words(stop?.summary || stop?.title || p.wordedSummary,"A development needs your attention.")}
      </aside> : <p>{words(p.wordedSummary,"Time can advance without interruption.")}</p>}
  </section>;
}
export function SkipPreviewDialog({client,head,realityId,open,finish}:{
  client:PlayClient;head:number;realityId?:string;open:boolean;finish(advanceMs?:number):void;
}) {
  const [amount,set]=useState(""),[unit,units]=useState(86400000);
  const [requested,preview]=useState<number>();
  const deltaMs=Math.round(Number(amount)*unit);
  const trial=useRead(async signal=>{
    if (requested==null) return;
    // The route itself is dry-run only. Its strict input accepts exactly one time target.
    return client.write<Trial>("/turns/skip-preview",{deltaMs:requested,realityId},signal);
  },[client,requested,realityId,head]);
  const result=trial.data;
  const matches=result && result.dryRun && result.asOfStateSeq===head &&
    (!realityId || realityId===result.realityId) && result.requestedTargetClockMs===result.startClockMs+deltaMs &&
    Number.isSafeInteger(result.advanceMs) && result.advanceMs>=0;
  return <Dialog title="Skip · Test Preview" close={()=>finish()}>
    <div class="stack fields">
      <form class="stack" onSubmit={e=>{e.preventDefault();preview(deltaMs);}}>
        <label>Time to skip<input type="number" required step="any" min="0" inputMode="decimal" value={amount}
          onInput={e=>{set(e.currentTarget.value);preview(undefined);}}/></label>
        <label>Time unit<select value={unit} onChange={e=>{units(Number(e.currentTarget.value));preview(undefined);}}>
          <option value="86400000">Days</option><option value="604800000">Weeks</option>
          <option value="3600000">Hours</option><option value="60000">Minutes</option>
        </select></label>
        {requested==null && <button disabled={!Number.isSafeInteger(deltaMs) || deltaMs<=0}>Test Preview</button>}
      </form>
      {requested!=null && (!result ? <ReadStatus {...trial} label="Scheduled events"/> :
        !matches ? <p role="alert">The scene changed. Cancel and preview the turn again.</p> :
          <StopSummary preview={result} open={open}/>)}
      <div class="row">
        {matches && !result.paused && <button class="primary" onClick={()=>finish(result.advanceMs)}>
          {result.stoppedEarly || result.stoppingHinge ? "Run to First Stop" : "Advance Time"}
        </button>}
        <button onClick={()=>finish()}>Cancel</button>
      </div>
    </div>
  </Dialog>;
}
