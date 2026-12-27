// UX §§6.7, 14.2 and API §3.5. An amendment edits the existing section identities.
// The locked revision starts the hold. Only its draft revision may release it.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { SessionClient } from "rp-harness/client";
import { human, Status, title, useStage, useStageRead } from "../state";
import { enc, type CampfireScene, type Page, type Person } from "../client";
import type { BeatPortrayal, PortrayalMode } from "../../live-store";
import { EntityLabel } from "../MindEditors";
import { changed, retain, useCommand, useRetained, type Board, type Desk } from "./board";

type Beat={id:string;content:string;portrayals?:BeatPortrayal[]};
type Draft={revision:number;source:Beat[];beats:Beat[]};
type Requirements=Awaited<ReturnType<SessionClient["listArtifacts"]>>["obligations"];
type Membership={activeCastIds?:readonly string[];members?:readonly string[];portrayals?:readonly BeatPortrayal[]};
type Selection=BeatPortrayal & {beatId:string};
const modes={dedicated_agent:"Own Agent",ensemble_group:"Ensemble",direct_authorial:"Direct"};
const changedModes=(beat:Beat,source:Beat)=>JSON.stringify(beat.portrayals)!==JSON.stringify(source.portrayals);

function portrayals(view:Board,id:string,metadata?:Membership) {
  if (id==="owner-note") return [];
  const related=view.obligations?.movements.filter(m=>m.feedsFromSectionIds?.includes(id)) ?? [];
  const explicit=metadata?.portrayals ?? related.flatMap(m=>m.portrayals ?? []);
  const ids=metadata?.activeCastIds ?? metadata?.members ?? related.flatMap(m=>m.activeCastIds ?? []);
  const actor=(key:string)=>key.replace(/^character:/,"");
  const cast=new Set([...ids,...explicit.map(p=>p.actorId)].map(actor));
  const seats=view.seats.filter(s=>s.seatId.startsWith("character:"));
  return Array.from(cast,actorId=>{
    const planned=explicit.find(p=>actor(p.actorId)===actorId);
    const seat=seats.find(s=>s.seatId==="character:"+actorId);
    return planned ? {...planned,actorId} : {actorId,portrayalMode:seat?.portrayalMode ?? "dedicated_agent"};
  });
}

function ModePicker({value,view,person,update}:{value:BeatPortrayal;view:Board;person?:Person;update(next:BeatPortrayal):void}) {
  const {actorId,portrayalMode}=value;
  const seat=view.seats.find(s=>s.seatId==="character:"+actorId);
  // A participant outside the visible cast page still has its own settings.
  const settings=useStageRead<{ensembleGroupId?:string}>(person ? undefined : "cast/"+enc(actorId)+"/settings");
  const group=person?.ensembleGroupId ?? settings.data?.ensembleGroupId;
  return <div class="row">
    <EntityLabel id={actorId} label={seat?.seatDisplayName ?? person?.canonicalName}/>
    <select aria-label={"Portrayal for "+human(seat?.seatDisplayName ?? person?.canonicalName,"character")}
      value={portrayalMode} onChange={e=>{
        const mode=e.currentTarget.value as PortrayalMode;
        update({actorId,portrayalMode:mode,...(mode==="ensemble_group" && group ? {ensembleGroupId:group} : {})});
      }}>
      {Object.entries(modes).map(([key,label])=><option key={key} value={key}
        disabled={key==="ensemble_group" && !person && !settings.data}>{label}</option>)}
    </select>
    {!person && !settings.data && <Status read={settings} label="Ensemble group"/>}
  </div>;
}

function Pickers({beat,view,update}:{beat:Beat;view:Board;update(next:BeatPortrayal):void}) {
  const entries=beat.portrayals?.filter(p=>p.portrayalMode!=="post_release_agent");
  const roster=useStageRead<Page<Person>>(entries?.length ? "cast?limit=25" : undefined);
  if (!entries?.length) return null;
  if (!roster.data && !roster.error) return <Status read={roster} label="Cast"/>;
  return <>{entries.map(value=><ModePicker key={value.actorId} {...{view,value,update}}
    person={roster.data?.items.find(p=>p.entityId===value.actorId)}/>)}</>;
}

// The unlocked outline belongs to the Author. Keep choices local until
// the owner reviews the matching sections in the revision-checked hold.
function selected(beat:Beat,choices:Selection[]):Beat {
  return {...beat,portrayals:beat.portrayals?.map(p=>{
    const choice=choices.find(c=>c.beatId===beat.id && c.actorId===p.actorId);
    if (!choice || p.portrayalMode==="post_release_agent" || choice.portrayalMode===p.portrayalMode) return p;
    const {beatId,...mode}=choice;
    return mode;
  })};
}
// The locked-turn receipt and sidecar enter the same revision-checked editor.
// Opening the sidecar alone must never engage the drafting hold.
export function useOutline(desk:Desk) {
  const {connection,show,readOnly}=useStage();
  const {store,view,sessionId}=desk;
  const {runEnvelope:run,obligations:plan}=view;
  const key=desk.memory+"amend:"+JSON.stringify([run?.takeId,run?.pathEpoch,plan?.lockedRevision]);
  const [local,save]=useRetained<Draft|undefined>(key,undefined);
  const selectionKey=desk.memory+"modes:"+JSON.stringify([run?.takeId,run?.pathEpoch]);
  const [choices,choose]=useRetained<Selection[]>(selectionKey,[]);
  const command=useCommand();
  const stamp=JSON.stringify([key,plan?.lockState,view.panes.find(p=>p.windowId==="outline")?.revision]);
  const [facts,inspect]=useState<{stamp:string;requirements:Requirements;beats?:Beat[]}>();
  const mounted=useRef(true);
  useLayoutEffect(()=>()=>{mounted.current=false;},[]);
  const held=plan?.lockState==="amending";
  const draft=held && local?.revision===plan?.draftRevision ? local : undefined;
  const changedBeats=draft?.beats.filter((beat,i)=>beat.content!==draft.source[i].content || changedModes(beat,draft.source[i])) ?? [];
  const valid=()=> {
    const now=store.snapshot;
    return now?.veil==="showrunner" && run && now.runEnvelope?.takeId===run.takeId &&
      now.runEnvelope.pathEpoch===run.pathEpoch && now.obligations?.lockedRevision===plan?.lockedRevision &&
      now.obligations?.draftRevision===plan?.draftRevision && now.obligations?.lockState===plan?.lockState;
  };
  const busy=!!readOnly || !!store.error || command.busy;
  async function readOutline(amend:boolean) {
    if (!run || !plan || !valid() || !sessionId || !connection) return changed;
    // Continuations can have new artifact keys under the same take. Resolve
    // the current workflow binding before reading any editable sections.
    const catalog=await connection.opened;
    if (!mounted.current || !valid()) return changed;
    const session=await catalog.openSession(sessionId);
    let source:Beat[];
    try {
      const list=await session.listArtifacts({limit:1});
      if (!mounted.current || !valid() || list.turnId!==run.takeId) return changed;
      inspect({stamp,requirements:list.obligations});
      if (!amend && plan.lockState!=="drafting") return;
      const outline=list.obligations.find(o=>o.kind==="BeatOutline");
      const artifact=await session.readArtifact({id:outline?.id ?? "outline-"+run.takeId});
      if (!mounted.current || !valid()) return changed;
      if (!amend && !artifact?.parts?.length) return "Waiting for the Author’s first beat.";
      if (!amend && artifact?.locked) return changed;
      if (artifact?.kind==="BeatOutline" && artifact.parts?.length) {
        source=artifact.parts.map(p=>({id:p.partId,content:p.content,
          portrayals:portrayals(view,p.partId,p.metadata as Membership|undefined)}));
        if (!amend) {
          inspect({stamp,requirements:list.obligations,beats:source});
          return;
        }
      } else return changed;
      if ((artifact.lockedRevision ?? artifact.revision)!==plan.lockedRevision ||
        (held && artifact.draftRevision!==plan.draftRevision)) return changed;
    } finally {await session.close();}
    if (!mounted.current || !valid()) return changed;
    const result=held ? plan : await store.amendOutline({action:"begin",expectedRevision:plan.lockedRevision});
    if (result.lockState!=="amending" || result.draftRevision==null || store.snapshot?.veil!=="showrunner") return changed;
    save({revision:result.draftRevision,source,beats:source.map(b=>selected(b,choices))});
    show({summary:"Release & Drafting Hold · Review each beat before resuming."});
  }
  async function finish(action:"save_relock"|"cancel") {
    if (!held || !valid() || plan.draftRevision==null || action==="save_relock" && !draft) return changed;
    const result=await store.amendOutline({action,expectedRevision:plan.draftRevision,
      outlineDraft:action==="save_relock" ? {beats:draft!.beats.map((b,i)=>
        changedModes(b,draft!.source[i]) ? b : {id:b.id,content:b.content})} : undefined});
    if (result.lockState!=="locked") return changed;
    retain(key,undefined);
    choose([]);
    show({summary:action==="cancel" ? "Amendment cancelled · Drafting resumed" :
      "BeatOutline v"+plan.lockedRevision+" → v"+result.lockedRevision+" · Drafting resumed"});
  }
  const amend=()=>command.run(()=>readOutline(true));
  return {busy,command,amend,readOutline,finish,draft,save,changedBeats,facts,stamp,choices,choose};
}

export type OutlineEditor=ReturnType<typeof useOutline>;
export function Outline({desk,scene,pinned,editor}:{desk:Desk;scene?:CampfireScene;pinned:boolean;editor:OutlineEditor}) {
  const {connection,readOnly}=useStage();
  const {view,sessionId}=desk;
  const {runEnvelope:run,obligations:plan}=view;
  const {busy,command,amend,readOutline,finish,draft,save,changedBeats,facts,stamp,choices,choose}=editor;
  const held=plan?.lockState==="amending";
  const drafting=plan?.lockState==="drafting";
  const sections=new Set(plan?.movements.flatMap(m=>m.feedsFromSectionIds ?? []));
  const planned=facts?.stamp===stamp && facts.beats || Array.from(sections,id=>({id,content:"",portrayals:portrayals(view,id)}));
  const reply=view.panes.find(p=>p.windowId==="reply");
  const revision=view.panes.find(p=>p.windowId==="outline")?.revision;
  useEffect(()=>{
    if (drafting && revision && sessionId && connection && run && !pinned && !readOnly && !document.hidden && facts?.stamp!==stamp)
      void command.run(()=>readOutline(false));
  },[stamp,sessionId,connection,pinned,readOnly]);
  return <div class="stack live-obligations">
    <h4>Workflow obligations</h4>
    <div class="row">
      <span class="pill">BeatOutline · {plan ? title(plan.lockState)+(plan.lockedRevision ? " v"+plan.lockedRevision : "") : "No active outline"}</span>
      <span class="pill">ReplyDraft · {reply?.revision ? "v"+reply.revision : "Waiting"}</span>
      {facts?.stamp===stamp ? facts.requirements.map(item=>
        <span key={item.id} class="pill" data-tone={!item.active ? undefined : item.satisfied ? "pos" : "warn"}>
          {human(item.kind,"Requirement")} · {!item.active ? "Inactive" : item.satisfied ? "Satisfied" : "Pending"}
          {item.mustLock && (item.locked ? " · Locked" : " · Lock required")}
        </span>) : scene?.draft?.obligations.map((id,i)=>
          <span class="pill" key={i}>{id.startsWith("outline-") ? "BeatOutline" :
            id.startsWith("reply-") ? "ReplyDraft" : human(id,"Requirement "+(i+1))}</span>)}
      {run && plan && sessionId && connection && <button disabled={busy}
        onClick={()=>void command.run(()=>readOutline(false))}>{drafting ? "Review beats and requirements" : "Check requirements"}</button>}
    </div>
    {scene?.draft?.amendments.map((reason,i)=><p key={i}>{human(reason,"Outline revised")}</p>)}
    {held && <strong data-tone="warn">Release & Drafting Hold · v{plan.lockedRevision} locked</strong>}
    {run && drafting && !readOnly && planned.map((beat,i)=>beat.portrayals?.some(p=>p.portrayalMode!=="post_release_agent") &&
      <fieldset class="stack" key={beat.id} disabled={busy || pinned}>
        <legend>Beat #{i+1} · Portrayals</legend>
        {beat.content && <p>{beat.content}</p>}
        <Pickers beat={selected(beat,choices)} view={view} update={next=>{
          const kept=choices.filter(c=>c.beatId!==beat.id || c.actorId!==next.actorId);
          const source=beat.portrayals?.find(p=>p.actorId===next.actorId);
          choose(source?.portrayalMode===next.portrayalMode ? kept : [...kept,{beatId:beat.id,...next}]);
        }}/>
      </fieldset>)}
    {!draft && !!choices.length && !readOnly && <div class="row">
      <small>Choices stay here until you open Amend Outline after lock and select Save &amp; Resume.</small>
      <button disabled={busy} onClick={()=>choose([])}>Discard choices</button>
    </div>}
    {plan?.movements.map((movement,i)=>{
      const feeds=movement.feedsFromSectionIds;
      const hit=changedBeats.find(beat=>feeds?.includes(beat.id));
      const index=hit && draft ? draft.beats.indexOf(hit)+1 : undefined;
      return <div class="row" key={movement.partId}>
        <span>Movement {i+1}</span>
        <strong>{index ? "Superseded by amended Beat #"+index+" — will re-draft on resume" :
          movement.readiness==="superseded" ? "Superseded · awaiting re-draft" :
          draft && movement.readiness!=="drafting" ? "Anchored" : title(movement.readiness)}</strong>
      </div>;
    })}
    {run && plan && !readOnly && (held || plan.lockState==="locked") && <>
      {draft ? <fieldset class="stack" disabled={busy || pinned}>
        <legend>Amend locked outline · v{plan.lockedRevision}</legend>
        {draft.beats.map((beat,i)=><div class="stack" key={beat.id}>
          <label>
          {beat.id==="owner-note" ? "Owner note" : "Beat #"+(i+1)}
          <textarea rows={4} value={beat.content} onInput={e=>{
            const content=e.currentTarget.value;
            save({...draft,beats:draft.beats.map(b=>b===beat ? {...b,content} : b)});
          }}/>
          </label>
          {beat.content!==draft.source[i].content && <del>{draft.source[i].content}</del>}
          <Pickers {...{beat,view}} update={next=>{
            const original=draft.source[i].portrayals?.find(p=>p.actorId===next.actorId);
            const value=original?.portrayalMode===next.portrayalMode ? original : next;
            const portrayals=beat.portrayals?.map(p=>p.actorId===next.actorId ? value : p);
            save({...draft,beats:draft.beats.map(b=>b===beat ? {...b,portrayals} : b)});
          }}/>
          {changedModes(beat,draft.source[i]) && <small>Portrayal changed · this beat will be redrafted.</small>}
        </div>)}
        <button class="primary" disabled={!changedBeats.length || draft.beats.some(b=>!b.content.trim())}
          onClick={()=>void command.run(()=>finish("save_relock"))}>Save & Resume</button>
        <small>Relocking resumes drafting for affected movements.</small>
      </fieldset> : <>
        <button disabled={busy || !sessionId || !connection || pinned} onClick={()=>void amend()}>
          {held ? "Open amendment" : "Amend Outline"}</button>
        {pinned && <small>Follow latest to amend the current outline.</small>}
        {!sessionId && <small>Waiting for the active session.</small>}
      </>}
      {held && <button disabled={busy || !plan.draftRevision} onClick={()=>void command.run(()=>finish("cancel"))}>Cancel Amendment</button>}
    </>}
    {command.busy && <small role="status">Checking the current outline…</small>}
    {command.note && <p role="alert">{command.note}</p>}
  </div>;
}
