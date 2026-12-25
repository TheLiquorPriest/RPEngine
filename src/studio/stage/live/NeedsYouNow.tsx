// UX §6.7 S-CDO-4, API §3.5. FIFO cards and the answer selector share the
// same exact-call pin with Play. A later revision never inherits an answer.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ResolveDecisionRequest, WaitingDecisionItem } from "../../live-store";
import { human, useStage } from "../state";
import { changed, problem, useCommand, type Store } from "./board";

type Verb=ResolveDecisionRequest["verb"];
export const decisionTitle={
  player_question:"@player",outline_hold:"Review outline",tool_consent:"Permission requested",
  spend_limit:"Spending limit",claim_contention:"Conflicting world update",pc_growth_approval:"Character growth",
};
function stamp(i:WaitingDecisionItem) {
  return JSON.stringify([i.itemId,i.runId,i.seatId,i.callId,i.revision,i.digest]);
}
function Answer({item,send,busy}:{item:WaitingDecisionItem;busy:boolean;
  send(verb:Verb,text?:string,dollars?:number):void}) {
  const [text,edit]=useState("");
  const [nextLimit,setLimit]=useState<number>();
  const question=item.kind==="player_question";
  const choice=question && item.choices?.length===2 && item.choices.includes("approve") && item.choices.includes("deny");
  const spend=item.spendSnapshot;
  const button=(label:string,verb:Verb)=><button disabled={busy} onClick={()=>send(verb)}>{label}</button>;
  return <section class="stack">
    <p class="st-prose">{human(item.promptText,"Review the request before continuing.")}</p>
    {(question || item.kind==="outline_hold") && !choice ? <>
      {item.choices && <div class="row">{item.choices.map(c=>
        <button key={c} disabled={busy} aria-pressed={text===c} onClick={()=>edit(c)}>{human(c,"Option")}</button>)}</div>}
      <label>{question ? "Your answer" : "Note for the outline"}
        <textarea rows={3} disabled={busy} value={text} onInput={e=>edit(e.currentTarget.value)}/></label>
      <div class="row">{button("Go on (no note)","go_on_no_note")}
        <button class="primary" disabled={busy || !text.trim()} onClick={()=>send("send_answer",text)}>Send Answer</button></div>
    </> : item.kind==="spend_limit" ? <>
      {spend && <p>${spend.currentUsd.toFixed(2)} spent of ${spend.limitUsd.toFixed(2)} · {spend.tokensUsed.toLocaleString()} tokens</p>}
      <label>New spending limit in dollars (optional)<input type="number" min="0" step="any" inputMode="decimal"
        disabled={busy} onInput={e=>{
          const input=e.currentTarget;
          setLimit(input.value==="" && !input.validity.badInput ? undefined : input.valueAsNumber);
        }}/></label>
      <div class="row"><button disabled={busy || nextLimit!==undefined && (!Number.isFinite(nextLimit) || nextLimit<=(spend?.currentUsd ?? 0))}
        onClick={()=>send("approve_spend_limit",undefined,nextLimit)}>Approve Spend Limit</button>
        {button("End job","end_job")}</div>
    </> : item.kind==="claim_contention" ? <>
      <p>Resume the earlier update, let this turn go first and queue the update again, or hold this turn.</p>
      <div class="row">{button("Resume holder","resume_holder")}{button("Supersede & requeue","supersede_requeue")}
        {button("Hold turn","hold_turn")}</div>
    </> : <div class="row">{button("Approve","approve")}{button("Deny","deny")}</div>}
  </section>;
}

export function NeedsYouNow({store,done}:{store:Store;done?():void}) {
  const stage=useStage();
  const command=useCommand();
  const [selected,select]=useState<string>();
  const [pending,pin]=useState<WaitingDecisionItem>();
  const queue=store.needsYouNow.filter(i=>!store.locallyAnsweredIds.has(i.itemId));
  const item=pending ?? queue.find(i=>i.itemId===(store.pendingAnswerPin ?? selected)) ?? queue[0];
  const busy=command.busy || !!store.pendingAnswerPin || !!stage.readOnly || !!store.error;
  const concealed=(q:WaitingDecisionItem)=>!stage.veilOpen && ["claim_contention","outline_hold","tool_consent"].includes(q.kind);
  const label=(q:WaitingDecisionItem)=>concealed(q) ? "Turn needs attention" : decisionTitle[q.kind];
  const before=useRef(queue.length);
  useLayoutEffect(()=>{
    if (before.current && !queue.length && !busy) done?.();
    if (!busy) before.current=queue.length;
  },[busy,queue.length]);
  async function answer(verb:Verb,answerText?:string,nextSpendLimitUsd?:number) {
    if (busy || !item) return;
    pin(item);
    const {itemId,runId,seatId,callId,revision:expectedRevision,digest}=item;
    try {
      const reply=await store.resolveNeedsYouNow(itemId,{runId,seatId,callId,expectedRevision,digest,verb,answerText,nextSpendLimitUsd});
      stage.show({summary:reply.status==="resolved" ? "Answer recorded" :
        reply.status==="already_answered" ? "Already answered — refreshing queue" : changed});
      select(undefined);
    } catch (error) {
      const note=problem(error);
      stage.show({summary:note});
      if (!store.locallyAnsweredIds.has(itemId)) return note;
    } finally { pin(undefined); }
  }
  return <div class="stack live-queue">
    <h3>Needs You Now ({queue.length})</h3>
    {item ? <>
      {queue.length>1 && <label>Waiting for you<select value={item.itemId} disabled={busy}
        onChange={e=>{select(e.currentTarget.value);command.report("");}}>
        {queue.map((q,i)=><option value={q.itemId}>{i+1} · {label(q)}
          {stage.veilOpen && " · "+human(q.seatDisplayName,"Company")}</option>)}</select></label>}
      <strong>{label(item)}{stage.veilOpen && " · "+human(item.seatDisplayName,"Company")}</strong>
      {concealed(item) ? <p>Switch to Showrunner to review this decision.</p> :
        <Answer key={stamp(item)} item={item} busy={busy} send={(...args)=>void command.run(()=>answer(...args))}/>}
      {store.pendingAnswerPin && <p role="status">Recording the answer…</p>}
    </> : <p>No decisions are blocking this turn.</p>}
    {command.note && <p role="alert">{command.note}</p>}
  </div>;
}
