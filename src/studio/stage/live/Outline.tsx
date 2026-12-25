// UX §6.7 and API §3.5. An amendment edits the existing section identities.
// The locked revision starts the hold. Only its draft revision may release it.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { SessionClient } from "rp-harness/client";
import { human, title, useStage } from "../state";
import type { CampfireScene } from "../client";
import { changed, retain, useCommand, useRetained, type Desk } from "./board";

type Beat={id:string;content:string};
type Draft={revision:number;source:Beat[];beats:Beat[]};
type Requirements=Awaited<ReturnType<SessionClient["listArtifacts"]>>["obligations"];
// The locked-turn receipt and sidecar enter the same revision-checked editor.
// Opening the sidecar alone must never engage the drafting hold.
export function useOutline(desk:Desk) {
  const {connection,show,readOnly}=useStage();
  const {store,view,sessionId}=desk;
  const {runEnvelope:run,obligations:plan}=view;
  const key=desk.memory+"amend:"+JSON.stringify([run?.takeId,run?.pathEpoch,plan?.lockedRevision]);
  const [local,save]=useRetained<Draft|undefined>(key,undefined);
  const command=useCommand();
  const stamp=JSON.stringify([key,plan?.lockState,view.panes.map(p=>p.revision)]);
  const [facts,inspect]=useState<{stamp:string;requirements:Requirements}>();
  const mounted=useRef(true);
  useLayoutEffect(()=>()=>{mounted.current=false;},[]);
  const held=plan?.lockState==="amending";
  const draft=held && local?.revision===plan?.draftRevision ? local : undefined;
  const changedBeats=draft?.beats.filter((beat,i)=>beat.content!==draft.source[i].content) ?? [];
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
      if (!amend) return;
      const outline=list.obligations.find(o=>o.kind==="BeatOutline");
      const artifact=await session.readArtifact({id:outline?.id ?? "outline-"+run.takeId});
      if (!artifact?.parts?.length || artifact.kind!=="BeatOutline" ||
        (artifact.lockedRevision ?? artifact.revision)!==plan.lockedRevision ||
        (held && artifact.draftRevision!==plan.draftRevision)) return changed;
      source=artifact.parts.map(p=>({id:p.partId,content:p.content}));
    } finally {await session.close();}
    if (!mounted.current || !valid()) return changed;
    const result=held ? plan : await store.amendOutline({action:"begin",expectedRevision:plan.lockedRevision});
    if (result.lockState!=="amending" || result.draftRevision==null || store.snapshot?.veil!=="showrunner") return changed;
    save({revision:result.draftRevision,source,beats:source});
    show({summary:"Release & Drafting Hold · Review each beat before resuming."});
  }
  async function finish(action:"save_relock"|"cancel") {
    if (!held || !valid() || plan.draftRevision==null || action==="save_relock" && !draft) return changed;
    const result=await store.amendOutline({action,expectedRevision:plan.draftRevision,
      outlineDraft:action==="save_relock" ? {beats:draft!.beats} : undefined});
    if (result.lockState!=="locked") return changed;
    retain(key,undefined);
    show({summary:action==="cancel" ? "Amendment cancelled · Drafting resumed" :
      "BeatOutline v"+plan.lockedRevision+" → v"+result.lockedRevision+" · Drafting resumed"});
  }
  const amend=()=>command.run(()=>readOutline(true));
  return {busy,command,amend,readOutline,finish,draft,save,changedBeats,facts,stamp};
}

export type OutlineEditor=ReturnType<typeof useOutline>;
export function Outline({desk,scene,pinned,editor}:{desk:Desk;scene?:CampfireScene;pinned:boolean;editor:OutlineEditor}) {
  const {connection,readOnly}=useStage();
  const {view,sessionId}=desk;
  const {runEnvelope:run,obligations:plan}=view;
  const {busy,command,amend,readOutline,finish,draft,save,changedBeats,facts,stamp}=editor;
  const held=plan?.lockState==="amending";
  const reply=view.panes.find(p=>p.windowId==="reply");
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
        onClick={()=>void command.run(()=>readOutline(false))}>Check requirements</button>}
    </div>
    {scene?.draft?.amendments.map((reason,i)=><p key={i}>{human(reason,"Outline revised")}</p>)}
    {held && <strong data-tone="warn">Release & Drafting Hold · v{plan.lockedRevision} locked</strong>}
    {plan?.movements.map((movement,i)=>{
      const feeds=(movement as {feedsFromSectionIds?:readonly string[]}).feedsFromSectionIds;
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
      {draft ? <fieldset class="stack" disabled={busy}>
        <legend>Amend locked outline · v{plan.lockedRevision}</legend>
        {draft.beats.map((beat,i)=><label key={beat.id}>
          {beat.id==="owner-note" ? "Owner note" : "Beat #"+(i+1)}
          <textarea rows={4} value={beat.content} onInput={e=>{
            const content=e.currentTarget.value;
            save({...draft,beats:draft.beats.map(b=>b===beat ? {...b,content} : b)});
          }}/>
          {changedBeats.includes(beat) && <del>{draft.source[i].content}</del>}
        </label>)}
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
