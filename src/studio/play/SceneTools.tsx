// UX §§5.1–5.4 and API §§3–5. Scope each read and write to the active reader.
import { projected, useQuickDock } from "./MyWorldQuickDock";
import { createContext } from "preact";
import { useContext, useState } from "preact/hooks";
import { Dialog, type WorkspacePage } from "../components";
import type { BoundView } from "../workshop/client";
import type { CharacterGender, KeysetPageReply } from "../../kernel/types";
import { GenderChoice, genderLabel } from "../components/Gender";
import { ReadStatus, useAction, usePages, useRead, PageButtons } from "../workshop/state";
import { StudioError, explain, words } from "../workshop/http";
import { encode, type Persona, type PlayClient } from "./client";

type Client=Pick<PlayClient,"get"|"write">;
type Access={client:Client;head:number;changed():void};
export type FolioView=BoundView & Omit<WorkspacePage,"spec"> & {specId?:string};
type Inspection={displayName:string;realityId:string;location?:{entityId:string;displayName:string}};
export function folioPath(at:number,seatId?:string) {
  return "/viewspecs/play.pov.folio?asOfStateSeq="+at+(seatId ? "&entityId="+encode(seatId) : "");
}
export function useSceneInfo(client:Client,at?:number,seatId?:string,placeId?:string,historical=false) {
  const inspect=(id:string,signal:AbortSignal)=>client.get<Inspection>(
    "/entities/"+encode(id)+"/quick-inspector?asOfStateSeq="+at,signal);
  const person=useRead(async signal=>at!=null && seatId ? inspect(seatId,signal) : undefined,[client,seatId,at]);
  const site=useRead(async signal=>{
    if (at!=null && placeId && !person.data?.location && (!seatId || person.data || person.error))
      return inspect(placeId,signal);
  },[client,seatId,at,placeId,person.data,person.error]);
  const panels=useRead(async signal=>at==null ? undefined :
    client.get<KeysetPageReply<FolioView>>(folioPath(at,seatId),signal),[client,seatId,at]);
  // Quick-Dock is live-only. Never show today's conditions over a historical cut.
  const dock=useQuickDock(client,historical ? undefined : at);
  const data=dock.data,slots=data?.sceneHeaderSlots;
  const calendar=slots?.storyDate,sky=slots?.weather;
  const date=data && calendar && (projected(data,calendar.projectorSlot) || data.storyDate);
  const climate=data && sky && (projected(data,sky.projectorSlot) || data.weather);
  const label=(name:string|undefined,value:string)=>[words(name ?? "",""),value].filter(Boolean).join(" ");
  // A calendar projector can include local time and season in the same value.
  const parts=date?.split(" · ").filter(Boolean) ?? [];
  let clock=parts.findIndex(part=>/\d{1,2}:\d{2}/.test(part));
  if (calendar && data && clock<0 && calendar.timeLabel && Number.isFinite(data.clockEpochMs)) {
    clock=parts.length;
    parts.push(new Date(data.clockEpochMs).toLocaleTimeString(undefined,{timeZone:"UTC",hour:"numeric",minute:"2-digit"}));
  }
  const storyDate=parts.map((part,i)=>label(i===clock ? calendar?.timeLabel : i===0 ? calendar?.label : undefined,part)).join(" · ");
  return {person,site,panels,dock,place:person.data?.location?.displayName ?? site.data?.displayName ?? data?.location,
    storyDate,weather:climate && label(sky?.label,climate)};
}
export type SceneInfo=ReturnType<typeof useSceneInfo>;
export function SceneStrip(p:{client:Client;info?:SceneInfo;place?:string;date?:string;weather?:string;
  latest:number;jump(n:number|"latest"):void;book:boolean;folio:boolean;open():void;adjust():void}) {
  const [info,show]=useState(false);
  const pact=useRead(async signal=>info ? p.client.get<{content:string}>("/table-pact",signal) : undefined,[p.client,info]);
  const label=[p.place || "Scene Info",p.date,p.weather].filter(Boolean).join(" · ");
  const folio=p.book ? "Scene Roster & Focalizer" : "Story Folio · My World";
  return <div class="play-tools">
    <button class="play-scene" aria-label={"Scene Info & Jump · "+label} onClick={()=>show(true)}>{label}</button>
    <button aria-label="Reading Comfort" onClick={p.adjust}>Aa</button>
    <button aria-label={folio} title={folio} aria-expanded={p.folio} onClick={p.open}>
      <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5">
        <path d="M11 5Q7 2 2 4V18Q7 16 11 19Q15 16 20 18V4Q15 2 11 5V19"/></svg>
    </button>
    {info && <Dialog title="Scene Info & Jump" close={()=>show(false)}>
      <h3>{label}</h3>{p.info?.site.error && <ReadStatus label="Location" {...p.info.site}/>}
      {p.info?.dock.error && <ReadStatus label="Scene conditions" {...p.info.dock}/>}
      {p.info?.panels.error && <ReadStatus label="Scene details" {...p.info.panels}/>}
      <form class="row" onSubmit={e=>{e.preventDefault();p.jump(Number(new FormData(e.currentTarget).get("turn")));show(false);}}>
        <input aria-label="Jump to turn" type="number" name="turn" required min={1} max={p.latest} placeholder="Turn"/>
        <button>Jump Turn</button><button type="button" onClick={()=>{p.jump("latest");show(false);}}>Latest</button>
      </form>
      <details><summary>Table Pact</summary>{pact.data ? <p style={{whiteSpace:"pre-wrap"}}>{pact.data.content || "No agreements yet."}</p> :
        <ReadStatus label="Table Pact" {...pact}/>}</details>
    </Dialog>}
  </div>;
}

export const ReadOnlyStory=createContext(false);
interface Profile {gender:CharacterGender;asOfStateSeq:number;observableIdentity:string;privateBackstory:string;
  outlets:{name:string;audience:"public"|"company"|"self";content:string}[]}
export function PersonaEditor({client,head,actorId,changed,readOnly}:Access & {actorId:string;readOnly?:boolean}) {
  const preview=useContext(ReadOnlyStory);
  const path="/cast/"+encode(actorId)+"/persona",act=useAction();
  const [draft,set]=useState<Profile>(),[saved,mark]=useState<Profile>();
  const profile=useRead(signal=>client.get<Profile>(path,signal),[client,path,head]);
  // A shell refresh can still be pinned to the cut preceding the acknowledged write.
  const current=saved && !profile.error && head<=saved.asOfStateSeq &&
    (!profile.data || profile.data.asOfStateSeq<saved.asOfStateSeq) ? saved : profile.data;
  const value=draft ?? current;
  if (!value) return <ReadStatus label="My Persona" {...profile}/>;
  if (preview || readOnly) return <section class="stack">
    <h3>My Persona</h3>
    <p>Gender · {genderLabel(value.gender)}</p>
    <h4>Visible to Everyone</h4><p>{value.observableIdentity || "No description yet."}</p>
    <h4>Private Background</h4><p>{value.privateBackstory || "No background yet."}</p>
    {value.outlets.map(item=><article><strong>{item.name}</strong><p>{item.content}</p></article>)}
  </section>;
  const edit=(patch:Partial<Profile>)=>set({...value,...patch});
  const stale=draft && current && draft.asOfStateSeq!==current.asOfStateSeq;
  return <section class="stack"><h3>My Persona</h3>
    <GenderChoice value={value.gender} change={gender=>edit({gender})} disabled={act.busy}/>
    <label>Visible to Everyone<textarea disabled={act.busy} value={value.observableIdentity} onInput={e=>edit({observableIdentity:e.currentTarget.value})}/></label>
    <label>Private Background<textarea disabled={act.busy} value={value.privateBackstory} onInput={e=>edit({privateBackstory:e.currentTarget.value})}/></label>
    {value.outlets.map((item,i)=>{
      const update=(patch:Partial<typeof item>)=>edit({outlets:value.outlets.map((o,j)=>i===j ? {...o,...patch} : o)});
      return <fieldset disabled={act.busy}><legend>Outlet {i+1}</legend>
        <input aria-label="Outlet name" value={item.name} onInput={e=>update({name:e.currentTarget.value})}/>
        <select aria-label="Visible to" value={item.audience} onChange={e=>update({audience:e.currentTarget.value as typeof item.audience})}>
          <option value="public">Everyone</option><option value="company">Company</option><option value="self">Only me</option>
        </select>
        <textarea aria-label="Outlet text" value={item.content} onInput={e=>update({content:e.currentTarget.value})}/>
        <button onClick={()=>edit({outlets:value.outlets.filter((_,j)=>i!==j)})}>Remove outlet</button>
      </fieldset>;
    })}
    <button disabled={act.busy} onClick={()=>edit({outlets:[...value.outlets,{name:"",audience:"self",content:""}]})}>Add outlet</button>
    {stale && <small role="alert">The story changed. Your draft is still here. Discard it to load the current persona.</small>}
    <button disabled={act.busy || stale || !draft || value.outlets.some(o=>!o.name.trim())} onClick={()=>void act.run(async()=>{
      const {gender,observableIdentity,privateBackstory,outlets,asOfStateSeq}=value;
      const {headSeq,...next}=await client.write<Omit<Profile,"asOfStateSeq"> & {headSeq:number}>(
        path,{gender,observableIdentity,privateBackstory,outlets,expectedHeadSeq:asOfStateSeq},undefined,"PUT");
      set(undefined);mark({...next,asOfStateSeq:headSeq});changed();
    })}>{act.busy ? "Saving…" : "Save Persona"}</button>
    {!draft && saved?.asOfStateSeq===value.asOfStateSeq && <small role="status">Persona saved</small>}
    {draft && <button disabled={act.busy} onClick={()=>{set(undefined);profile.refresh();}}>Discard draft</button>}
    {draft && act.error && <p role="alert">{explain(act.error)}</p>}
  </section>;
}

export type Scene={onStage?:{displayName:string;seatId:string}[];draft?:{outline:string[];parts?:readonly {status:string}[]};
  objections?:{objectionId:string;actorId:string;reason:string}[]};
type Focus={client:Client;head:number;personas:readonly Persona[];focalizer?:string;focus?(id:string):void};
export function FocalizerPicker({client,head,personas,focalizer,focus}:Focus) {
  const pages=usePages(),[q,find]=useState("");
  const [selection,pick]=useState<Persona>();
  const results=useRead(async signal=>{
    if (!q.trim() && personas.length) return;
    const params=new URLSearchParams({kinds:"person",q:q.trim(),limit:"25",asOfStateSeq:String(head)});
    if (pages.cursor) params.set("cursor",pages.cursor);
    return client.get<KeysetPageReply<{entityId:string;displayName:string}>>("/entities/picker?"+params,signal);
  },[client,head,q,pages.cursor,!!personas.length],q ? 180 : 0);
  const people=results.data?.items.map(p=>({seatId:p.entityId,name:p.displayName})) ?? personas;
  const choices=selection && !people.some(p=>p.seatId===selection.seatId) ? [selection,...people] : people;
  return <div class="stack">
    <input type="search" aria-label="Find focalizer" placeholder="Find a character" value={q}
      onInput={e=>{find(e.currentTarget.value);pages.reset();}}/>
    <label>Focalizer<select value={focalizer ?? ""} onChange={e=>{
      const id=e.currentTarget.value;
      pick(choices.find(p=>p.seatId===id));focus?.(id);
    }}>
      <option value="">Omniscient</option>
      {choices.map(p=><option key={p.seatId} value={p.seatId}>Close POV · {p.name}</option>)}
    </select></label>
    {results.error && <ReadStatus label="Characters" {...results}/>}
    <PageButtons {...pages} next={results.data?.nextCursor ?? null}/>
  </div>;
}
export function SceneBrief({client,head,changed,scene,close,...picker}:Access & Focus & {scene?:Scene;close():void}) {
  type Note={scope:string;text:string};
  const read=useRead(signal=>client.get<Note>("/director-note",signal),[client]);
  const [draft,set]=useState<Note>(),[saved,mark]=useState(false),note=draft ?? read.data,act=useAction();
  return <Dialog drawer title="Scene Brief & Your Director's Note" close={close} busy={act.busy}>
    <div class="play-sheet play-brief stack">
    <p>{scene?.onStage?.map(p=>p.displayName).join(" · ")}</p>
    {scene?.draft?.outline?.map(line=><p>{line}</p>)}
    {!!scene?.draft?.parts?.length && <small role="status">
      {scene.draft.parts.filter(p=>p.status==="released").length} of {scene.draft.parts.length} beats released
    </small>}
    <FocalizerPicker {...{client,head}} {...picker}/>
    {note && <span class="pill">{note.scope==="branch" ? "Whole branch · Refreshes the session cache once" :
      note.scope==="chapter" ? "Carries across scenes" : "Instant · Keeps the cache"}</span>}
    {note ? <div class="stack">
      <select aria-label="Note duration" value={note.scope} onChange={e=>{mark(false);set({text:note.text,scope:e.currentTarget.value});}}>
        <option value="scene">This Scene</option><option value="chapter">This Chapter</option>
        <option value="branch">Whole Branch</option>
      </select>
      <textarea aria-label="Your Director's Note" value={note.text} onInput={e=>{mark(false);set({text:e.currentTarget.value,scope:note.scope});}}/>
      <button disabled={!draft || act.busy} onClick={()=>void act.run(async()=>{
        await client.write("/director-note",draft!,undefined,"PUT");mark(true);read.refresh();set(undefined);
      })}>Save Note</button>{saved && <small role="status">Note saved</small>}
    </div> : <ReadStatus label="Your Director's Note" {...read}/>}
    {!!scene?.objections?.length && <h3>Cast Objections</h3>}
    {scene?.objections?.map(o=><article key={o.objectionId}><p>{o.reason}</p>
      {Object.entries({kept:"Keep Beat",ask:"Ask Character",revise:"Revise Beat"}).map(([disposition,title])=>
        <button disabled={act.busy} onClick={()=>void act.run(async()=>{
          await client.write("/cast/"+encode(o.actorId)+"/objections/"+encode(o.objectionId),{expectedHeadSeq:head,disposition});changed();
        })}>{title}</button>)}</article>)}
    {act.error && <p role="alert">{explain(act.error)}</p>}
    </div>
  </Dialog>;
}

type Page<T>={items:T[];nextCursor:string|null;totalCount:number};
interface Adjustment {adjustmentId:string;receiptId:string;wordedSummary:string;includeInNextTurn:boolean}
interface UndoConflict {
  conflictingLegs: {receiptId:string;changedBy:"newer_edit"|"settling_turn";conflictingTurnSeq?:number}[];
  readByProseTurnSeqs?:number[];
}
function UndoExplanation({error,items}:{error:Error;items?:Adjustment[]}) {
  if (!(error instanceof StudioError) || error.error.code!=="conservation_undo_conflict")
    return <p role="alert">{explain(error)}</p>;
  const details=error.error.details as UndoConflict|undefined;
  return <div class="stack" role="alert">
    <strong>These edits move together. Nothing was undone.</strong>
    {details?.conflictingLegs.map((leg,index)=>{
      const edit=items?.find(item=>item.receiptId===leg.receiptId);
      const cause=leg.changedBy==="settling_turn" ? "a world update" : "a newer edit";
      return <p key={index}>{words(edit?.wordedSummary ?? "","Part "+(index+1))} changed in {cause}
        {leg.conflictingTurnSeq!=null && " on Turn #"+leg.conflictingTurnSeq}.</p>;
    })}
    {!!details?.readByProseTurnSeqs?.length && <p>The story already used this change in
      {details.readByProseTurnSeqs.map(seq=>" Turn #"+seq).join(",")}.</p>}
    <p>Review the later change before undoing this one.</p>
  </div>;
}
export function ChangesTray({client,head,changed}:Access) {
  const pages=usePages(),act=useAction(),[open,show]=useState(false);
  const [receipt,report]=useState("");
  const path="/manual-edits";
  const read=useRead(signal=>client.get<Page<Adjustment>>(path+"?limit="+(open ? "20":"1")+"&asOfStateSeq="+head+(pages.cursor ? "&cursor="+encode(pages.cursor) : ""),signal),
    [client,head,pages.cursor,open]);
  const count=read.data?.totalCount ?? read.data?.items.length;
  if (!count && !open && !read.error) return null;
  return <>
    <button aria-expanded={open} onClick={()=>show(true)}>Manual World Edits ({count ?? "…"})</button>
    {open && <Dialog drawer title={"Manual World Edits ("+(count ?? "…")+")"} close={()=>{pages.reset();show(false);}} busy={act.busy}>
      {receipt && <p role="status">{receipt}</p>}
      {read.data && !count && <p>No edits waiting for the next turn.</p>}
      {!read.data ? <ReadStatus label="Changes" {...read}/> : <>
        {read.data.items.map(item=><section class="stack" key={item.adjustmentId}>
          <p>{words(item.wordedSummary,"Manual edit")}</p>
          <label><input type="checkbox" checked={item.includeInNextTurn} disabled={act.busy} onChange={()=>void act.run(async()=>{
            report("");
            await client.write(path+"/"+encode(item.adjustmentId),{includeInNextTurn:!item.includeInNextTurn,expectedHeadSeq:head},undefined,"PATCH");
            read.refresh();
          })}/> Include in next turn</label>
          <button disabled={act.busy} onClick={()=>void act.run(async()=>{
            report("");
            const result=await client.write<{undoneReceiptIds:string[]}>("/receipts/"+encode(item.receiptId)+"/undo",{expectedHeadSeq:head});
            const undone=result.undoneReceiptIds;
            report(undone.length>1 ? "Undid all "+undone.length+" linked edits together." : "Edit undone.");
            pages.reset();changed();
          })}>Undo</button>
        </section>)}
        <PageButtons {...pages} next={read.data.nextCursor}/>
      </>}{act.error && <UndoExplanation error={act.error} items={read.data?.items}/>}
    </Dialog>}
  </>;
}

export type Round={mode:"free_form"|"turn_order"|"simultaneous_collect";roundSeq:number;turnOrderSeatIds:string[];
  staged:{seatId:string;ready:boolean;rawInput?:string}[]};
const modes={free_form:"Free-Form",turn_order:"Turn Order",simultaneous_collect:"Collecting Moves"};
export function TableChip({round,client,people,seatId,draft,owner,refresh}:{
  round?:Round;client:Client;people:readonly Persona[];seatId?:string;draft:string;owner:boolean;refresh():void
}) {
  const [open,show]=useState(false),act=useAction();
  if (!round) return open ? <Dialog title="Table Turn" close={()=>show(false)}>
    <button onClick={refresh}>Refresh table</button>
  </Dialog> : null;
  const order=round.turnOrderSeatIds;
  const ids=[...new Set([...(order.length ? order : people.map(p=>p.seatId)),...round.staged.map(p=>p.seatId),...seatId ? [seatId] : []])];
  const active=round.mode==="turn_order" ? order[(round.roundSeq-1)%order.length] : undefined;
  const label=modes[round.mode]+(round.mode==="simultaneous_collect" ? " ("+round.staged.filter(s=>s.ready).length+"/"+ids.length+" Ready)" : "");
  return <>
    <button onClick={()=>show(true)}>{label}</button>
    {open && <Dialog title={"Table Turn · Round "+round.roundSeq} close={()=>show(false)} busy={act.busy}>
      <button disabled={act.busy} onClick={refresh}>Refresh table</button>
      {owner && <div class="row">{Object.entries(modes).map(([mode,name])=>
        <button aria-pressed={mode===round.mode} disabled={act.busy || mode==="turn_order" && !ids.length}
          onClick={()=>void act.run(async()=>{
            await client.write("/table-turn",{mode,turnOrderSeatIds:ids},undefined,"PUT");refresh();
          })}>{name}</button>)}</div>}
      {ids.map((id,i)=>{
        const staged=round.staged.find(s=>s.seatId===id),input=(!staged?.ready && id===seatId ? draft.trim() && draft : undefined) || undefined;
        return <div class="row" key={id}><span>{people.find(p=>p.seatId===id)?.name ?? "Seat "+(i+1)}{active===id && " · Up next"}</span>
          <button aria-pressed={!!staged?.ready} disabled={act.busy || (!owner && id!==seatId) || !!active && active!==id || !input && !staged}
            onClick={()=>void act.run(async()=>{
              await client.write("/table-turn/stage",{seatId:id,roundSeq:round.roundSeq,ready:!staged?.ready,rawInput:input});refresh();
            })}>{staged?.ready ? "Ready ✓" : "Mark ready"}</button></div>;
      })}
      {act.error && <p role="alert">{explain(act.error)}</p>}
    </Dialog>}
  </>;
}
