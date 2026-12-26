// UX §§6.7, 11.1 and API §3.5. A target chip owns a separate draft.
// A lost acknowledgement can only be looked up through Verify Status.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { CommandReceiptView, SendSteerRequest } from "../../live-store";
import { human, useStage } from "../state";
import { ended, seatName, useCommand, useRetained, type Desk, type Focus, type Store } from "./board";

type Address=SendSteerRequest["target"];
type Choice={label:string;target:Address;key:string};
export type Intent="@"|"#"|"/"|"";
export const slash=["pause","resume","stop","retry","model","effort","answer","go","help"] as const;
export type Slash=typeof slash[number];
export type QueuedSteer={text:string;idlePolicy:SendSteerRequest["idlePolicy"]};
type Pending=Map<string,QueuedSteer>;
export type SteerProps={desk:Desk;focus?:Focus;invoke(action:Slash):void;pending:Pending;
  intent?:{kind:Intent};multiple:boolean};
function options({view}:Desk,kind:Intent):Choice[] {
  if (kind==="#") return view.panes.filter(p=>{
    const owner=(p as typeof p & {seatId?:string}).seatId;
    return !owner || view.seats.some(s=>s.seatId===owner && !ended(s) && s.status!=="failed");
  }).map(p=>({label:human(p.title,"Window"),key:p.windowId,target:{kind:"window",id:p.windowId}}));
  return view.seats.filter(s=>!ended(s) && s.status!=="failed").map(s=>({
    label:seatName(s),key:s.seatId,target:{kind:"seat",id:s.seatId},
  }));
}
const normalized=(text:string)=>text.toLocaleLowerCase().trim().replaceAll(/[ -]/g,"");
function resolve(list:Choice[],prefix:string) {
  const named=list.filter(c=>normalized(c.label)===normalized(prefix) ||
    c.target.kind==="window" && c.key.toLowerCase()===prefix.toLowerCase());
  const matches=named.length ? named : list.filter(c=>normalized(c.label).startsWith(normalized(prefix)));
  if (matches.length===1) return matches[0];
}
export function QuickSteerBar({desk,focus,intent,invoke,multiple,pending}:SteerProps) {
  const {store,view,memory}=desk;
  const {readOnly}=useStage();
  const [chip,choose]=useRetained<Address|undefined>(memory+"target",undefined);
  const [delivery,when]=useRetained<SendSteerRequest["delivery"]>(memory+"delivery","urgent_next_request");
  const [idlePolicy,idle]=useRetained<SendSteerRequest["idlePolicy"]>(memory+"idle","leave_idle");
  const [picker,open]=useState<Intent>(""),[filter,find]=useState("");
  const command=useCommand();
  const text=useRef<HTMLTextAreaElement>(null),search=useRef<HTMLInputElement>(null);
  const selected=chip ?? (focus?.kind==="seat" ? {kind:"seat" as const,id:focus.id} : undefined);
  const [draft,edit]=useRetained(memory+"draft:"+JSON.stringify(chip ?? focus ?? "default"),"");
  const list=options(desk,selected?.kind==="window" ? "#" : "@");
  const active=list.find(c=>c.target.id===selected?.id);
  const author=!!view.runEnvelope && !selected && !focus && !multiple && list.some(c=>c.target.id==="lead");
  const label=active ? (selected?.kind==="window" ? "#" : "@")+active.label :
    selected ? "Target unavailable" : author ? "Author · this turn" : "Choose a target";
  const matches=slash.filter(command=>command.startsWith(filter.trim().replace(/^\//,"")));
  const choices=options(desk,picker).filter(c=>normalized(c.label).includes(normalized(filter)));
  useLayoutEffect(()=>{
    if (!intent) return;
    open(intent.kind);
    find("");
    if (!intent.kind) text.current?.focus();
  },[intent]);
  useLayoutEffect(()=>{if (picker) search.current?.focus();},[picker]);
  function pick(value?:Address) {
    choose(value);
    command.report("");
    open("");
    find("");
    text.current?.focus();
  }
  function run(action:Slash) {
    open("");
    find("");
    invoke(action);
  }
  async function send() {
    if (readOnly) return;
    let message=draft.trim();
    if (message.startsWith("/")) {
      const action=slash.find(s=>"/"+s===message);
      if (!action) return "Choose a command from the / menu.";
      edit("");
      run(action);
      return;
    }
    const now=store.snapshot;
    if (now?.veil!=="showrunner" || !now.runEnvelope || now.runEnvelope.takeId!==view.runEnvelope?.takeId ||
      now.runEnvelope.pathEpoch!==view.runEnvelope.pathEpoch || now.runEnvelope.turnSeq!==view.runEnvelope.turnSeq)
      return "The turn changed. Review the target before sending.";
    let target=active?.target ?? (author ? {kind:"run_default" as const} : undefined);
    if (message.startsWith("@") || message.startsWith("#")) {
      const match=/^([@#])(?:"([^"]+)"|(\S+))\s+([\s\S]+)$/.exec(message);
      if (!match) return "Choose a target and add your message.";
      const resolved=resolve(options({...desk,view:now},match[1] as Intent),match[2] ?? match[3]);
      if (!resolved) return "That target is missing or ambiguous. Choose one by name.";
      target=resolved.target;
      message=match[4].trim();
    }
    if (!target || !message) return "Choose a single active seat or window first.";
    if (target.kind!=="run_default" && !options({...desk,view:now},target.kind==="seat" ? "@" : "#")
      .some(c=>c.target.id===target?.id)) return "This target is no longer available. Choose another one.";
    const receipt=await store.sendSteer({target,text:message,delivery,idlePolicy});
    if (receipt.status==="rejected") return "The steer was rejected. Your draft is still here.";
    if (receipt.status==="waiting_to_send" || receipt.status==="held_at_seat") pending.set(receipt.opId,{text:message,idlePolicy});
    edit("");
    return human(receipt.targetLabel,"Steer")+" · "+states[receipt.status];
  }
  return <section class="live-steer stack" aria-label="Quick Steer">
    <div class="row">
      <strong>Quick Steer</strong>
      <button aria-pressed={picker==="@"} onClick={()=>{open(picker==="@" ? "" : "@");find("");}}>@seat</button>
      <button aria-pressed={picker==="#"} onClick={()=>{open(picker==="#" ? "" : "#");find("");}}>#window</button>
      <button aria-pressed={picker==="/"} onClick={()=>{open(picker==="/" ? "" : "/");find("");}}>/ Commands</button>
      <span class="pill">{label}</span>
      {chip && <button onClick={()=>pick()}>Clear target</button>}
      <select aria-label="Delivery" value={delivery} onChange={e=>when(e.currentTarget.value as typeof delivery)}>
        <option value="urgent_next_request">Urgent · next request</option><option value="follow_up">Follow-up</option>
      </select>
      <select aria-label="Idle policy" value={idlePolicy} onChange={e=>idle(e.currentTarget.value as typeof idlePolicy)}>
        <option value="leave_idle">Leave idle</option><option value="explicit_wake">Wake</option>
      </select>
    </div>
    {picker && <div class="live-targets row" data-command-panel="" onKeyDown={e=>{
      if (e.key==="Escape") {e.stopPropagation();open("");text.current?.focus();}
    }}>
      {picker==="/" ? <>
        <form class="row" onSubmit={e=>{
          e.preventDefault();
          const action=matches.find(s=>s===filter.trim().replace(/^\//,""));
          if (action) run(action);
        }}>
          <input ref={search} aria-label="Slash command" placeholder="Type a command" value={filter}
            onInput={e=>find(e.currentTarget.value)}/>
          {matches.map(s=><button type="button" onClick={()=>run(s)}>/{s}</button>)}
        </form>
        {!matches.length && <small>No matching commands.</small>}
      </> : <>
        <input type="search" aria-label={picker==="@"?"Find a seat":"Find a window"} ref={search} value={filter}
          onInput={e=>find(e.currentTarget.value)}/>
        {choices.map(c=><button key={c.key} onClick={()=>pick(c.target)}>{picker}{c.label}</button>)}
        {!choices.length && <small>No matching live targets.</small>}
      </>}
      <button onClick={()=>open("")}>Close</button>
    </div>}
    <form class="row live-steer-send" onSubmit={e=>{e.preventDefault();void command.run(send);}}>
      <textarea ref={text} aria-label="Steering message" rows={1} value={draft} disabled={command.busy || !!readOnly}
        onInput={e=>edit(e.currentTarget.value)} placeholder={view.runEnvelope ? "Direct the next move…" : "Draft a direction for the next turn…"}/>
      <button class="primary" disabled={!!readOnly || command.busy || !draft.trim() ||
        !draft.trim().startsWith("/") && (!view.runEnvelope || !!store.error)}>{command.busy ? "Sending…" : "Send"}</button>
    </form>
    {command.note && <p role="status">{command.note}</p>}
  </section>;
}

export const states:Record<CommandReceiptView["status"],string>={
  waiting_to_send:"Waiting to send",held_at_seat:"Held at seat",delivered_to_model:"Delivered to model",
  acted_on:"Acted on",verify_status:"Needs check",needs_check:"Needs check",rejected:"Rejected",
  withdrawn:"Withdrawn",applied:"Applied",resolved:"Resolved",
};
function Chip({receipt,store,record,pending}:{receipt:CommandReceiptView;store:Store;record():void;pending?:Pending}) {
  const {readOnly}=useStage();
  const [editing,set]=useState(false),[draft,edit]=useState("");
  const {opId,status,kind}=receipt;
  const local=pending?.get(opId);
  const check=status==="verify_status" || status==="needs_check";
  const command=useCommand();
  const queued=status==="held_at_seat" || status==="waiting_to_send";
  const canChange=queued && !readOnly && !!receipt.targetLabel && !!store.snapshot && store.snapshot.veil==="showrunner" &&
    !!store.snapshot.runEnvelope && (kind==="steer" || !kind) && !store.error;
  async function update(action:"edit"|"withdraw"|"wake"|"check") {
    const result=await (action==="check" ? store.verifyReceipt(opId) : action==="withdraw" ? store.withdrawSteer(opId) :
      action==="wake" ? store.wakeSteerNow(opId) : store.editSteer(opId,draft));
    if (action==="withdraw" && ["withdrawn","rejected"].includes(result.status)) record();
    if (action==="edit" && local) local.text=draft;
    if (action==="wake" && local) local.idlePolicy="explicit_wake";
    set(false);
    edit("");
    return action==="edit" ? "Edit submitted" : action==="withdraw" ? "Withdrawal recorded" : states[result.status];
  }
  return <article class="row live-chip">
    <strong>{store.scope.veil==="down" ? "Turn" : human(receipt.targetLabel,"Command")}</strong>
    <span>{states[status]}</span>
    {check && <button disabled={command.busy} onClick={()=>void command.run(()=>update("check"))}>Verify Status</button>}
    {canChange && (editing ? <>
      <textarea autoFocus rows={2} aria-label="Replacement steer" value={draft} disabled={command.busy} onInput={e=>edit(e.currentTarget.value)}/>
      <button disabled={command.busy || !draft.trim()} onClick={()=>void command.run(()=>update("edit"))}>Save edit</button>
      <button disabled={command.busy} onClick={()=>set(false)}>Cancel</button>
    </> : <>
      <button disabled={command.busy} onClick={()=>{edit(local?.text ?? "");set(true);}}>Edit</button>
      <button disabled={command.busy} onClick={()=>void command.run(()=>update("withdraw"))}>Withdraw</button>
      {local?.idlePolicy!=="explicit_wake" && <button disabled={command.busy} onClick={()=>void command.run(()=>update("wake"))}>Wake Now</button>}
    </>)}
    {command.note && <small role="status">{command.note}</small>}
  </article>;
}
export function Receipts({store,pending}:{store:Store;pending?:Pending}) {
  const [withdrawn,remember]=useState(new Set<string>());
  const recent=[...store.commandReceipts.values()].reverse().map(r=>withdrawn.has(r.opId) && r.status==="rejected"
    ? {...r,status:"withdrawn" as const} : r);
  const needs=recent.filter(r=>["verify_status","needs_check"].includes(r.status));
  const steers=store.scope.veil==="showrunner" ? recent.filter(r=>!needs.includes(r) &&
    (r.kind==="steer" || r.kind?.startsWith("/live/steers") || !r.kind)) : [];
  const queued=steers.filter(r=>r.status==="waiting_to_send" || r.status==="held_at_seat");
  const history=steers.filter(r=>r.status!=="waiting_to_send" && r.status!=="held_at_seat");
  useLayoutEffect(()=>{
    if (!pending) return;
    for (const opId of pending.keys()) {
      const status=store.commandReceipts.get(opId)?.status;
      if (!status || !["waiting_to_send","held_at_seat","needs_check","verify_status"].includes(status)) pending.delete(opId);
    }
  },[store.revision,pending]);
  const chip=(receipt:CommandReceiptView)=><Chip key={receipt.opId} {...{store,receipt,pending}}
    record={()=>remember(old=>new Set(old).add(receipt.opId))}/>;
  return <>
    {needs.length>0 && <div class="live-chips">{needs.map(chip)}</div>}
    {queued.length>0 && <div class="live-chips">{queued.map(chip)}</div>}
    {history.length>0 && <details class="live-receipts">
      <summary>Steer receipts · {human(history[0].targetLabel,"Steer")} · {states[history[0].status]}</summary>
      <div class="live-chips">{history.map(chip)}</div>
    </details>}
  </>;
}
