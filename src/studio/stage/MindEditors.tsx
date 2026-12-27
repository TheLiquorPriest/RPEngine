// UX §14.2, API §§5 and 14.1. Each edit keeps the head it started from.
// Relationships go through the linked belief write, never a graph replacement.
import { useState } from "preact/hooks";
import type { CastSeatConfig, CompetenceEnvelope, Tier1WorkingSlot } from "../../kernel/types";
import { enc, query, type Person } from "./client";
import { human, Status, title, useList, useStage, useStageRead } from "./state";

type Subject={actorId:string;root:string;head:number};
type Self=CastSeatConfig["geologicalSelf"];
type Edge=Self["standingGraph"][string];
type Domain=CompetenceEnvelope["domains"][string];
type Entity={entityId:string;displayName:string;kind:string};

export function EntityLabel({id,label,realityId}:{id:string;label?:string;realityId?:string}) {
  const read=useStageRead<Entity>(label ? undefined : query("entities/"+enc(id)+"/quick-inspector",{realityId}));
  if (label) return <>{human(label)}</>;
  if (read.error) return <button type="button" onClick={read.refresh}>Retry name</button>;
  return <>{read.data ? human(read.data.displayName) : "Reading name…"}</>;
}

export function ChooseEntity({label,kinds,realityId,exclude,choose}:{
  label:string;kinds?:string;realityId?:string;exclude:readonly string[];choose(item:Entity):void;
}) {
  const [search,set]=useState("");
  const read=useList<Entity>("entities/picker",{kinds,realityId,q:search.trim(),limit:25},search ? 180 : 0);
  const options=read.data?.items.filter(row=>!exclude.includes(row.entityId));
  return <div class="row">
    <input aria-label={"Find "+label} placeholder={"Find "+label} type="search" value={search} maxLength={512}
      onInput={e=>{set(e.currentTarget.value);read.reset();}}/>
    {!options ? <Status read={read} label={label}/> :
      <select aria-label={label} value="" onChange={e=>{
        const item=options.find(item=>item.entityId===e.currentTarget.value);
        if (item) {choose(item);set("");read.reset();}
      }}>
        <option value="" disabled>{options.length ? "Choose "+label : "No matches on this page"}</option>
        {options.map(item=><option value={item.entityId}>{human(item.displayName)}{!kinds && " · "+title(item.kind)}</option>)}
      </select>}
    {read.pagination}
  </div>;
}

function Actions({valid,stale,submit,cancel}:{valid:boolean;stale:boolean;submit():Promise<void>;cancel():void}) {
  const {busy}=useStage();
  return <>
    {stale && <small role="alert">The story changed during this edit. Copy any changes you want to keep, then cancel to review the latest version.</small>}
    <div class="row"><button class="primary" disabled={busy || stale || !valid} onClick={()=>void submit()}>Save</button>
      <button disabled={busy} onClick={cancel}>Cancel</button></div>
  </>;
}

const pillars={coreConvictions:"Core Convictions",scarsAndTraumas:"Scars & Traumas",instinctiveReflexes:"Instinctive Reflexes"};
type Core=Pick<Self,"ideal"|"voiceFingerprint"|"originLensIds"|keyof typeof pillars>;
function CoreSelf({subject,self}:{subject:Subject;self:Self}) {
  const {save,busy}=useStage();
  const [draft,edit]=useState<{head:number;core:Core}>();
  const {ideal,voiceFingerprint,coreConvictions,scarsAndTraumas,instinctiveReflexes,originLensIds}=self;
  const core=draft?.core ?? {ideal,voiceFingerprint,coreConvictions,scarsAndTraumas,instinctiveReflexes,originLensIds};
  const patch=(change:Partial<Core>)=>edit({head:draft?.head ?? subject.head,core:{...core,...change}});
  const keys=Object.keys(pillars) as (keyof typeof pillars)[];
  return <section class="stack st-panel">
    <h3>Core Convictions &amp; Self</h3>
    <label>Ideal<textarea rows={2} disabled={busy} value={core.ideal ?? ""} onInput={e=>patch({ideal:e.currentTarget.value})}/></label>
    <label>Voice<textarea rows={3} disabled={busy} value={core.voiceFingerprint}
      onInput={e=>patch({voiceFingerprint:e.currentTarget.value})}/></label>
    {keys.map(key=><section class="stack" key={key}>
      <h4>{pillars[key]}</h4>
      {core[key].map((text,index)=><div class="stack">
        <textarea disabled={busy} rows={2} aria-label={pillars[key]+" "+(index+1)} value={text}
          onInput={e=>patch({[key]:core[key].map((v,i)=>i===index ? e.currentTarget.value : v)})}/>
        <button disabled={busy} onClick={()=>patch({[key]:core[key].filter((_,i)=>i!==index)})}>Remove</button>
      </div>)}
      <button disabled={busy} onClick={()=>patch({[key]:[...core[key],""]})}>+ Add {pillars[key]}</button>
    </section>)}
    <h4>Origin Lenses</h4>
    {core.originLensIds.map(id=><div key={id} class="row"><EntityLabel id={id}/>
      <button disabled={busy} onClick={()=>patch({originLensIds:core.originLensIds.filter(key=>key!==id)})}>Remove</button></div>)}
    <fieldset disabled={busy}><ChooseEntity label="origin lens" exclude={core.originLensIds}
      choose={item=>patch({originLensIds:[...core.originLensIds,item.entityId]})}/></fieldset>
    {draft && <Actions stale={draft.head!==subject.head} valid={keys.every(k=>core[k].every(v=>v.trim()))}
      submit={async()=>{
        if (await save(subject.root+"/settings",{geologicalSelf:core,expectedHeadSeq:draft.head},"Core self saved ✓","PATCH")) edit(undefined);
      }} cancel={()=>edit(undefined)}/>}
  </section>;
}

function Relationships({subject,graph,people}:{subject:Subject;graph:Self["standingGraph"];people:readonly Person[]}) {
  const {busy,save}=useStage();
  const [draft,edit]=useState<{head:number;targetEntityId:string;name?:string;trust:string;affection:string;leverage:string;summary:string}>();
  const start=(targetEntityId="",edge?:Edge,name?:string)=>edit({head:subject.head,targetEntityId,name,
    trust:String(edge?.trust ?? 0),affection:String(edge?.affection ?? 0),leverage:edge?.leverage ?? "",summary:edge?.summary ?? ""});
  const nameOf=(id:string)=>people.find(p=>p.entityId===id)?.canonicalName;
  const entries=Object.entries(graph);
  const editor=draft && <fieldset class="stack" disabled={busy}>
    <legend>{draft.targetEntityId && Object.hasOwn(graph,draft.targetEntityId) ? "Edit relationship" : "Add relationship"}</legend>
    {draft.targetEntityId ? <strong><EntityLabel id={draft.targetEntityId} label={draft.name ?? nameOf(draft.targetEntityId)}/></strong> :
      <ChooseEntity label="person" kinds="person" exclude={[subject.actorId,...Object.keys(graph)]}
        choose={item=>edit({...draft,targetEntityId:item.entityId,name:item.displayName})}/>}
    <div class="row">
      <label>Trust (−1 to 1)<input type="number" min="-1" max="1" step="any" value={draft.trust}
        onInput={e=>edit({...draft,trust:e.currentTarget.value})}/></label>
      <label>Affection<input type="number" step="any" value={draft.affection}
        onInput={e=>edit({...draft,affection:e.currentTarget.value})}/></label>
    </div>
    <label>Leverage<textarea rows={2} value={draft.leverage} onInput={e=>edit({...draft,leverage:e.currentTarget.value})}/></label>
    <label>Summary<textarea rows={3} maxLength={512} value={draft.summary} onInput={e=>edit({...draft,summary:e.currentTarget.value})}/></label>
    <Actions stale={draft.head!==subject.head} valid={!!draft.targetEntityId && !!draft.summary.trim() &&
      !!draft.trust && +draft.trust>=-1 && +draft.trust<=1 && !!draft.affection && Number.isFinite(+draft.affection)}
      submit={async()=>{
        if (await save(subject.root+"/relationships",{targetEntityId:draft.targetEntityId,expectedHeadSeq:draft.head,
          trust:+draft.trust,affection:+draft.affection,leverage:draft.leverage,summary:draft.summary},"Relationship saved ✓")) edit(undefined);
      }} cancel={()=>edit(undefined)}/>
  </fieldset>;
  return <section class="stack st-panel">
    <h3>Standing &amp; Relationships</h3>
    <small>These feelings belong to this character. Saving also updates what they believe about the other person.</small>
    {entries.map(([id,edge])=><article class="stack" key={id}>
      {draft?.targetEntityId===id ? editor : <>
        <strong><EntityLabel id={id} label={nameOf(id)}/></strong>
        <span class="st-prose">{edge.summary}</span>
        <small>Trust {edge.trust} · Affection {edge.affection}{edge.leverage && " · Leverage "+edge.leverage}</small>
        <button disabled={busy || !!draft} onClick={()=>start(id,edge)}>Edit relationship</button>
      </>}
    </article>)}
    {draft && !Object.hasOwn(graph,draft.targetEntityId) && editor}
    {!draft && <button disabled={busy} onClick={()=>start()}>+ Add relationship</button>}
  </section>;
}

const tiers:Domain["tier"][]=["untrained","novice","competent","practitioner","expert","master"];
type Skills={domains:(Domain & {name:string})[];hardLimitations:readonly string[]};
export function Capabilities({subject,envelope}:{subject:Subject;envelope:CompetenceEnvelope}) {
  const {busy,save}=useStage();
  const [draft,edit]=useState<(Skills & {head:number})>();
  const [editingLimit,selectLimit]=useState<number>();
  const domains=draft?.domains ?? Object.entries(envelope.domains).map(([name,data])=>({...data,name}));
  const hardLimitations=draft?.hardLimitations ?? envelope.hardLimitations;
  const patch=(changes:Partial<Skills>)=>edit({head:draft?.head ?? subject.head,domains,hardLimitations,...changes});
  const names=domains.map(d=>d.name.trim());
  const duplicate=new Set(names).size!==names.length;
  return <section class="stack">
    <h4>Domains</h4>
    {domains.map((domain,index)=>{
      const update=(change:Partial<typeof domain>)=>patch({domains:domains.map((d,i)=>i===index ? {...d,...change} : d)});
      return <fieldset class="stack" disabled={busy}>
        <label>Name<input value={domain.name} onInput={e=>update({name:e.currentTarget.value})}/></label>
        <label>Tier<select value={domain.tier} onChange={e=>update({tier:e.currentTarget.value as Domain["tier"]})}>
          {tiers.map(t=><option value={t}>{title(t)}</option>)}
        </select></label>
        <label>Basis<textarea rows={2} value={domain.basis} onInput={e=>update({basis:e.currentTarget.value})}/></label>
        <button onClick={()=>patch({domains:domains.filter((_,i)=>i!==index)})}>Remove domain</button>
      </fieldset>;
    })}
    {duplicate && <small role="alert">Each domain needs a different name.</small>}
    <button disabled={busy} onClick={()=>patch({domains:[...domains,{name:"",tier:"untrained",basis:"",source:"tier0_bio"}]})}>+ Add domain</button>
    <h4>Hard Limitations</h4>
    {hardLimitations.map((limit,index)=><div class="row">
      {editingLimit===index || !limit.trim() ? <input aria-label={"Limitation "+(index+1)} disabled={busy} value={limit}
        onInput={e=>patch({hardLimitations:hardLimitations.map((v,i)=>i===index ? e.currentTarget.value : v)})}/> :
        <button class="pill" disabled={busy} title="Edit limitation" onClick={()=>{patch({});selectLimit(index);}}>{limit}</button>}
      <button disabled={busy} onClick={()=>{
        selectLimit(undefined);
        patch({hardLimitations:hardLimitations.filter((_,i)=>i!==index)});
      }}>Remove</button>
    </div>)}
    <button disabled={busy} onClick={()=>{
      selectLimit(hardLimitations.length);
      patch({hardLimitations:[...hardLimitations,""]});
    }}>+ Add limitation</button>
    {draft && <Actions stale={draft.head!==subject.head} valid={!duplicate && names.every(Boolean) && hardLimitations.every(v=>v.trim())}
      submit={async()=>{
        const entries=domains.map(({name,...value})=>[name.trim(),value]);
        if (await save(subject.root+"/settings",{competenceEnvelope:{domains:Object.fromEntries(entries),hardLimitations},
          expectedHeadSeq:draft.head},"Capabilities saved ✓","PATCH")) {edit(undefined);selectLimit(undefined);}
      }} cancel={()=>{edit(undefined);selectLimit(undefined);}}/>}
  </section>;
}

const kinds:Record<Tier1WorkingSlot["kind"],string>={scene_read:"Scene read",active_want:"Active want",acute_fear:"Acute fear",
  unspoken_subtext:"Unspoken subtext",material_pressure:"Material pressure",active_plan:"Active plan"};
type SlotDraft={head:number;slotId?:string;slotIndex:number;kind:Tier1WorkingSlot["kind"];text:string;because:string};
function ActiveMind({subject,slots}:{subject:Subject;slots:readonly Tier1WorkingSlot[]}) {
  const {save,busy}=useStage();
  const [draft,edit]=useState<SlotDraft>();
  const free=Array.from({length:12},(_,i)=>i+1).filter(i=>!slots.some(slot=>slot.slotIndex===i));
  const start=(slot?:Tier1WorkingSlot)=>edit({head:subject.head,slotId:slot?.slotId,slotIndex:slot?.slotIndex ?? free[0],
    kind:slot?.kind ?? "scene_read",text:slot?.text ?? "",because:slot?.because ?? ""});
  const original=slots.find(slot=>slot.slotId===draft?.slotId);
  const form=draft && <fieldset disabled={busy} class="stack">
    <legend>{draft.slotId ? "Slot "+draft.slotIndex : "New active mind slot"}</legend>
    {!draft.slotId && <label>Slot<select value={draft.slotIndex} onChange={e=>edit({...draft,slotIndex:+e.currentTarget.value})}>
      {free.map(index=><option value={index}>{index}</option>)}</select></label>}
    <label>Kind<select value={draft.kind} onChange={e=>edit({...draft,kind:e.currentTarget.value as Tier1WorkingSlot["kind"]})}>
      {Object.entries(kinds).map(([kind,label])=>
        <option disabled={original?.kind==="active_plan" && kind==="material_pressure"} value={kind}>{label}</option>)}
    </select></label>
    <label>Thought<textarea rows={3} maxLength={512} value={draft.text} onInput={e=>edit({...draft,text:e.currentTarget.value})}/></label>
    {draft.kind==="active_plan" && <label>Because<textarea rows={2} maxLength={512} value={draft.because}
      onInput={e=>edit({...draft,because:e.currentTarget.value})}/></label>}
    <Actions stale={draft.head!==subject.head} valid={!!draft.text.trim() && draft.text.length<=512 &&
      (draft.kind!=="active_plan" || !!draft.because.trim() && draft.because.length<=512)}
      submit={async()=>{
        const {slotId,slotIndex,kind,text,because,head}=draft;
        if (await save(subject.root+"/tier1",{slotId,slotIndex,kind,text,because:kind==="active_plan" ? because : undefined,
          expectedHeadSeq:head},"Active mind saved ✓")) edit(undefined);
      }} cancel={()=>edit(undefined)}/>
  </fieldset>;
  return <section class="stack st-panel">
    <h3>Active Mind</h3>
    {slots.map(slot=><article class="stack" key={slot.slotId}>
      {draft?.slotId===slot.slotId ? form : <>
        <strong>{slot.slotIndex} · {kinds[slot.kind]}</strong>
        <span class="st-prose">{slot.text}</span>
        {slot.because && <small>Because {slot.because}</small>}
        <div class="row">
          <button disabled={busy || !!draft} onClick={()=>start(slot)}>Edit</button>
          <button disabled={busy || !!draft} class="danger" onClick={()=>void save(subject.root+"/tier1/"+enc(slot.slotId),
            {expectedHeadSeq:subject.head},"Active mind slot cleared ✓","DELETE")}>Clear</button>
        </div>
      </>}
    </article>)}
    {!original && form}
    {!draft && (free.length ? <button disabled={busy} onClick={()=>start()}>+ Add Active Mind Slot</button> :
      <small>All 12 slots are in use. Clear a slot to add another.</small>)}
  </section>;
}

export function MindEditors({subject,self,people,slots}:{
  subject:Subject;self:Self;people:readonly Person[];slots:readonly Tier1WorkingSlot[];
}) {
  return <>
    <CoreSelf subject={subject} self={self}/>
    <Relationships subject={subject} graph={self.standingGraph} people={people}/>
    <ActiveMind subject={subject} slots={slots}/>
  </>;
}
