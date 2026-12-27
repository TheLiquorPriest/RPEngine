// UX §14.5 and API §§6.5, 14.2. Each status has its own server cursor.
// The drawer carries the selected reality and original branch head through a write.
import { useState } from "preact/hooks";
import type { HorizonTier, OffscreenSpec } from "../../kernel/types";
import { Dialog } from "../components";
import { explain } from "../workshop/http";
import { enc, query } from "./client";
import { ChooseEntity } from "./MindEditors";
import { human, Status, title, useList, useStage, useStageRead } from "./state";

const filters={Open:["promised","claimed"],Fulfilled:["settled","landed_otherwise"],Superseded:["superseded"],Dropped:["dropped"]} as const;
type Filter=keyof typeof filters;
type State=typeof filters[Filter][number];
const kinds={entity_detail:"Character or world detail",inventory_currency:"Belongings or money",spatial_travel:"Travel",
  clock_obligation:"Scheduled event",consequence_ruling:"Consequence or ruling",offscreen_character_beat:"Off-screen character beat"};
type Kind=keyof typeof kinds;
type Entry={promiseId:string;title:string;summary?:string;kind:Kind;status:State;horizonTier:HorizonTier;turnSeq:number;
  dueClockMs?:number|null;triggerConditionMd?:string;offscreenSpec?:OffscreenSpec;resolutionNote?:string;realityId:string};
type Action={kind:"Add"}|{kind:"Resolve"|"Drop";entry:Entry};
type Cut={realityId:string;head?:number};
type Edit=(action:Action)=>void;
const horizons:HorizonTier[]=["turn","short","medium","long"];
const calendar=new Intl.DateTimeFormat(undefined,{dateStyle:"medium",timeStyle:"short",timeZone:"UTC"});

export function Horizon({entry}:{entry:Pick<Entry,"horizonTier"|"dueClockMs">}) {
  const due=entry.dueClockMs==null ? undefined : new Date(Number(entry.dueClockMs));
  return <>
    <span class="pill">{title(entry.horizonTier)}</span>
    {due && <small>Due {Number.isFinite(due.getTime()) ? calendar.format(due) : "date unavailable"}</small>}
  </>;
}

function Card({entry,edit}:{entry:Entry;edit:Edit}) {
  const {busy,readOnly,go}=useStage();
  const open=entry.status==="promised" || entry.status==="claimed";
  return <article class="st-panel stack">
    <h4>{human(entry.title,"Story promise")}</h4>
    <div class="row"><Horizon entry={entry}/><span>{title(entry.status)}</span>
      {entry.turnSeq>0 && <small>Turn #{entry.turnSeq}</small>}</div>
    {entry.kind==="offscreen_character_beat" ?
      <div><button class="pill" onClick={()=>go("live","offscreen/"+entry.promiseId)}>Off-screen simulation ↗</button></div> :
      <small>{kinds[entry.kind]}</small>}
    {entry.summary && entry.summary!==entry.title && <p class="st-prose">{human(entry.summary)}</p>}
    {entry.triggerConditionMd && <p>When · {human(entry.triggerConditionMd)}</p>}
    {entry.offscreenSpec && <p>At stake · {human(entry.offscreenSpec.stakesSummary)}</p>}
    {entry.resolutionNote && <p>Resolution · {human(entry.resolutionNote)}</p>}
    {open && !readOnly && <div class="row">
      <button disabled={busy} onClick={()=>edit({kind:"Resolve",entry})}>Resolve</button>
      <button disabled={busy} class="danger" onClick={()=>edit({kind:"Drop",entry})}>Drop</button>
    </div>}
  </article>;
}

function Group({status,edit,head,realityId}:{status:State;edit:Edit} & Cut) {
  const list=useList<Entry>("promises",{status,realityId,limit:25,asOfStateSeq:head});
  return <section class="stack">
    <h4>{title(status)}</h4>
    {!list.data ? <Status label="Promises" read={list}/> : <>
      {!list.data.items.length && <small>No matching promises on this page.</small>}
      {list.data.items.map(entry=><Card entry={entry} key={entry.promiseId} edit={edit}/>)}
      {list.pagination}
    </>}
  </section>;
}

function Drawer({action,close,head,realityId}:{action:Action;close():void} & Cut) {
  const {busy,save,error}=useStage();
  const [expectedHeadSeq]=useState(head);
  const [name,setName]=useState(""),[summary,setSummary]=useState("");
  const [kind,setKind]=useState<Kind>("entity_detail"),[horizonTier,setTier]=useState<HorizonTier>("turn");
  const [due,setDue]=useState(""),[trigger,setTrigger]=useState("");
  const [actors,setActors]=useState<{entityId:string;displayName:string}[]>([]);
  const [place,setPlace]=useState<{entityId:string;displayName:string}>();
  const [stakes,setStakes]=useState(""),[exchanges,setExchanges]=useState("");
  const [resolution,setResolution]=useState(""),[outcome,setOutcome]=useState("settled");
  const [submitted,mark]=useState(false);
  const offscreen=kind==="offscreen_character_beat";
  const stale=expectedHeadSeq!==head;
  const ready=action.kind!=="Add" || !!name.trim() && (!offscreen || actors.length>0 && !!stakes.trim());
  async function submit() {
    if (!ready || busy || stale) return;
    mark(true);
    const scope={realityId,expectedHeadSeq};
    if (action.kind==="Add") {
      const offscreenSpec=offscreen ? {actorIds:actors.map(a=>a.entityId),placeId:place?.entityId,
        stakesSummary:stakes.trim(),maxExchanges:exchanges ? Number(exchanges) : undefined} : undefined;
      if (await save("promises",{...scope,kind,title:name.trim(),summary:summary.trim() || undefined,horizonTier,
        dueClockMs:due ? Date.parse(due+"Z") : undefined,triggerConditionMd:trigger.trim() || undefined,offscreenSpec},
        "Promise added ✓")) close();
    } else {
      const status=action.kind==="Drop" ? "dropped" : outcome;
      if (await save("promises/"+enc(action.entry.promiseId),{...scope,status,resolutionNote:resolution.trim() || undefined},
        "Promise "+title(status).toLowerCase()+" ✓","PATCH")) close();
    }
  }
  return <Dialog drawer title={action.kind+" Promise"} close={close} busy={busy}>
    <form class="stack" onSubmit={e=>{e.preventDefault();void submit();}}>
      <fieldset class="stack" disabled={busy}>
        {action.kind==="Add" ? <>
          <label>Title<input required maxLength={512} value={name} onInput={e=>setName(e.currentTarget.value)}/></label>
          <label>Summary<textarea rows={3} value={summary} onInput={e=>setSummary(e.currentTarget.value)}/></label>
          <div class="row">
            <label>Kind<select value={kind} onChange={e=>setKind(e.currentTarget.value as Kind)}>
              {Object.entries(kinds).map(([value,label])=><option value={value}>{label}</option>)}
            </select></label>
            <label>Horizon<select value={horizonTier} onChange={e=>setTier(e.currentTarget.value as HorizonTier)}>
              {horizons.map(h=><option value={h}>{title(h)}</option>)}
            </select></label>
          </div>
          <label>Due on the story calendar (optional)<input type="datetime-local" value={due} onInput={e=>setDue(e.currentTarget.value)}/></label>
          <label>Trigger (optional)<textarea maxLength={512} value={trigger} onInput={e=>setTrigger(e.currentTarget.value)}/></label>
          {offscreen && <>
            <h4>Participants</h4>
            {actors.map(actor=><div key={actor.entityId} class="row">{human(actor.displayName)}
              <button type="button" onClick={()=>setActors(actors.filter(a=>a!==actor))}>Remove</button></div>)}
            <ChooseEntity label="participant" kinds="person" realityId={realityId} exclude={actors.map(a=>a.entityId)}
              choose={actor=>setActors([...actors,actor])}/>
            <h4>Location (optional)</h4>
            {place ? <div class="row">{human(place.displayName)}<button type="button" onClick={()=>setPlace(undefined)}>Change</button></div> :
              <ChooseEntity label="location" kinds="place" realityId={realityId} exclude={[]} choose={setPlace}/>}
            <label>What’s at stake<textarea rows={3} required value={stakes} onInput={e=>setStakes(e.currentTarget.value)}/></label>
            <label>Maximum exchanges (optional)<input type="number" min="1" step="1" value={exchanges}
              onInput={e=>setExchanges(e.currentTarget.value)}/></label>
          </>}
        </> : <>
          <strong>{human(action.entry.title)}</strong>
          {action.kind==="Resolve" ? <label>Outcome<select value={outcome} onChange={e=>setOutcome(e.currentTarget.value)}>
            <option value="settled">Fulfilled</option><option value="landed_otherwise">Landed otherwise</option>
            <option value="superseded">Superseded</option>
          </select></label> : <p>This promise will move to Dropped.</p>}
          <label>Resolution note (optional)<textarea rows={4} maxLength={512} value={resolution}
            onInput={e=>setResolution(e.currentTarget.value)}/></label>
        </>}
      </fieldset>
      {submitted && error!=null && <p role="alert">{explain(error)}</p>}
      {stale && <p role="alert">The story changed. Review the updated ledger before saving.</p>}
      <div class="row">
        <button class={action.kind==="Drop" ? "danger" : "primary"} disabled={!ready || stale || busy}>{busy ? "Saving…" : action.kind+" Promise"}</button>
        <button type="button" disabled={busy} onClick={close}>Cancel</button>
      </div>
    </form>
  </Dialog>;
}

export function PromiseLedger({realityId,head,promiseId}:Cut & {promiseId?:string}) {
  const {veilOpen,go,readOnly,busy}=useStage();
  const [filter,setFilter]=useState<Filter>("Open");
  const [action,edit]=useState<Action>();
  const pinned=useStageRead<Entry>(veilOpen && promiseId ? query("promises/"+enc(promiseId),{realityId,asOfStateSeq:head}) : undefined);
  if (!veilOpen) return null;
  return <section class="stack">
    <div class="row st-heading"><h3>Promise Ledger</h3>
      {!readOnly && <button class="primary" disabled={busy} onClick={()=>edit({kind:"Add"})}>+ Add Promise</button>}
    </div>
    {action && !readOnly && <Drawer {...{action,realityId,head}} close={()=>edit(undefined)}/>}
    <nav class="filters" aria-label="Promise status">
      {(Object.keys(filters) as Filter[]).map(key=><button key={key} aria-pressed={!promiseId && key===filter}
        onClick={()=>{setFilter(key);if (promiseId) go("gm","promises");}}>{key}</button>)}
    </nav>
    {promiseId ? pinned.data ? <Card entry={pinned.data} edit={edit}/> : <Status label="Linked promise" read={pinned}/> :
      <div class={filters[filter].length>1 ? "st-halves" : "stack"}>
        {filters[filter].map(status=><Group key={status} {...{status,edit,realityId,head}}/>)}
      </div>}
  </section>;
}
