// UX §§3, 5–11, API §§1, 12 and CORE §§10, 12. Authentication owns
// the catalog. A hash change selects a view without replacing the connection.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { CatalogClient } from "rp-harness/client";
import { ShowcaseApp } from "../showcase/ShowcaseApp";
import { Dialog } from "../components";
import { FirstRunOnboarding, TableJoinScreen, WorldLibrary, type World, type Branch } from "../library";
import type { CampfireScene } from "../stage/client";
import { createHttpPlayClient, PlayPosture, type ChroniclePage } from "../play";
import { restoreAnchor, saveAnchor } from "../play/window";
import { createHttpStageClient, StagePosture, type StageClient } from "../stage";
import { LivingWikiPosture } from "../wiki";
import { SculptingChat, WorkshopPosture } from "../workshop";
import { AssistantDesk, AssistantDrawer } from "../assistant";
import { SystemPosture } from "../system";
import { createHudClient, HudApp, hudFeed } from "../hud";
import "../hud/hud.css";
import { createHttpUpgradeClient, UpgradeCard, type BookSelection } from "../upgrade";
import { ReadStatus, useRead } from "../workshop/state";
import { StudioError, SignInRequired, studioRequests, words } from "../workshop/http";
import { Omnibar, Shortcuts } from "./Omnibar";
import { headers, transport, type Transport, type Identity } from "./transport";
import "./shell.css";

const enc=encodeURIComponent;
const path=()=>location.hash;
const navigate=(hash:string)=>{location.hash=hash;};
const http=studioRequests("");
interface Session { sessionId:string;principalKind:"owner"|"seat_player";worldId?:string;branchId?:string;seatId?:string;csrfToken:string }
type Seat={id:string;name:string};
type Modal="peek"|"search"|"find"|"keys"|"more"|"seats"|"branches"|"assistant";
type WindowPage=ChroniclePage & {viewerSeatId?:string;rphSessionId?:string;scene?:CampfireScene};
function parts(hash:string) {
  try {return hash.slice(2).split("?")[0].split("/").map(decodeURIComponent);}
  catch {return [];}
}

function Upgrade() {
  const [status,set]=useState<string>();
  const [destinations, offer] = useState<World[]>([]);
  const [selection,attach]=useState<BookSelection>();
  const [targets,list]=useState<{worldId:string;title:string}[]>([]);
  const [books,select]=useState<BookSelection["books"]>([]);
  const [message,warn]=useState("");
  async function choose(files:FileList) {
    warn("");
    try {
      const available=await studioRequests("").get<typeof targets>("/worlds");
      if (!available.length) return warn("Create a world before importing a book.");
      const books:BookSelection["books"][number][]=[];
      for (const file of files) {
        const raw=JSON.parse(await file.text());
        for (const data of Array.isArray(raw) ? raw : [raw?.world_book ?? raw]) {
          if (!data?.entries || typeof data.entries!=="object" || !(data.id!=null || data.name)) throw Error();
          const id=String(data.id ?? data.name);
          if (books.some(b=>b.id===id)) return warn("Choose books with distinct names or identifiers.");
          books.push({id,title:String(data.name ?? data.title ?? file.name),data});
        }
      }
      if (!books.length) throw Error();
      select(books);
      list(available);
    } catch {warn("Couldn’t open these books. Check the files and your connection.");}
  }
  const client=useMemo(()=>{
    const http=createHttpUpgradeClient("",selection);
    return {...http,async getReport(signal?:AbortSignal) {
      const report=await http.getReport(signal);
      if ("status" in report && report.status==="not_run") {
        set("There’s no previous database to review yet.");
        throw Error("No upgrade report");
      }
      if (!selection && report.lorebooks.length) {
        const worlds = await studioRequests("").get<World[]>("/worlds", signal);
        if (!signal?.aborted) offer(worlds);
      }
      return report;
    }};
  },[selection]);
  if (status) return <article class="upgrade-card stack"><h2>Upgrade</h2><p>{status}</p></article>;
  return <>
    <UpgradeCard key={selection?.worldId ?? ""} client={client} destinations={selection ? undefined : destinations} />
    <section class="upgrade-card stack">
      <h3>World books</h3>
      {selection ? <p>Selected world · {words(targets.find(t=>t.worldId===selection.worldId)!.title,"Untitled world")}</p> :
        <label class="stack">Attach exported world books
          <input type="file" accept=".json,application/json" multiple onChange={e=>{
            const files=e.currentTarget.files;
            if (files?.length) void choose(files);
          }} />
        </label>}
      {message && <p role="alert">{message}</p>}
      {!selection && !!books.length && <label class="stack">Choose the world to receive these books
        <select value="" onChange={e=>attach({worldId:e.currentTarget.value,books})}>
          <option value="" disabled>Choose a world</option>
          {targets.map(t=><option value={t.worldId}>{words(t.title,"Untitled world")}</option>)}
        </select>
      </label>}
      {selection && <button onClick={()=>{attach(undefined);select([]);}}>Change selection</button>}
    </section>
  </>;
}
function SignIn({done}:{done:()=>void}) {
  const [error,set]=useState("");
  return <form class="upgrade-card stack shell-login" onSubmit={async event=>{
    event.preventDefault();
    const form=event.currentTarget;
    try {
      const result=await fetch("/api/v1/auth/signin",{method:"POST",headers:{"content-type":"application/json"},
        body:JSON.stringify({key:new FormData(form).get("key")})});
      if (result.ok) { form.reset(); done(); return; }
      if (result.status === 401) return set("Check your owner key and try again.");
      if (result.status === 403) return set("Sign-in was blocked by an origin or proxy mismatch. Check your server address and try again.");
    } catch { /* Keep the form available for retry. */ }
    set("Couldn’t reach Studio. Check your connection and try again.");
  }}>
    <span class="eyebrow">RPE Studio</span><h1>Sign in</h1>
    <label>Owner key <input required type="password" name="key" autoComplete="current-password" /></label>
    <button class="primary">Sign in</button>
    <p>Joining a table? Open your host’s invitation link.</p>
    {error && <p role="alert">{error}</p>}
  </form>;
}


function Invitation({token,joined}:{token:string;joined():void}) {
  const preview=useRead(signal=>http.get<{worldTitle:string;seatName:string}>("/auth/join/"+enc(token),signal),[token]);
  return preview.data ? <TableJoinScreen inviteToken={token} preview={{worldTitle:preview.data.worldTitle,
    characterName:preview.data.seatName}} onNavigate={navigate} onJoined={joined}/> : <ReadStatus label="Invitation" {...preview}/>;
}
function Companion({worldId,branchId,csrfToken}:{worldId:string;branchId:string;csrfToken:string}) {
  const feed=useMemo(()=>hudFeed(createHudClient(location.origin,(url,options)=>{
    if (url.endsWith("/pair")) return fetch(url,{method:"POST",headers:{"content-type":"application/json","x-rpe-csrf":csrfToken},
      body:JSON.stringify({worldId,branchId})});
    return fetch(url,{...options,credentials:"omit",redirect:"error"});
  },{worldId,branchId,registrationSecret:""})),[worldId,branchId,csrfToken]);
  return <HudApp feed={feed}/>;
}
function useCatalog(session:Session,identity:Identity) {
  const [catalog,set]=useState<CatalogClient>();
  const [status,show]=useState<Transport>("Reconnecting…");
  const manager=useRef<ReturnType<typeof transport>|undefined>(undefined);
  useEffect(()=>{
    let active=true;
    const connection=manager.current=transport(identity,show);
    void connection.opened.then(client=>{if(active)set(client);},()=>{if(active)show("Offline");});
    return ()=>{active=false;void connection.close().catch(console.error);};
  },[session.sessionId]);
  useEffect(()=>manager.current?.identify(identity),[identity.down,identity.seatId,identity.csrfToken]);
  return {catalog,status};
}
function useLiveStory(base:string,identity:Identity,catalog:CatalogClient|undefined,play:boolean) {
  const key=JSON.stringify([base,identity.seatId,identity.down]);
  const [state,set]=useState<{key:string;page?:WindowPage;initial?:WindowPage;error?:unknown}>();
  const primed=useRef("");
  const reload=useRef<()=>void>(undefined);
  useEffect(()=>{
    if (!base) return;
    const controller=new AbortController(),{signal}=controller;
    let dirty=false,reading=false;
    function refresh() {
      if (document.hidden || signal.aborted) return;
      dirty=true;
      if (reading) return;
      reading=true;
      void (async()=>{
        while (dirty && !signal.aborted) {
          dirty=false;
          const first=primed.current!==key;
          const initial=first && play;
          const response=await fetch("/api/v1"+base+"/chronicle?limit="+(initial?32:1),{signal,headers:headers(identity)});
          if (!response.ok) throw Error("Story unavailable");
          const data=await response.json() as WindowPage;
          if (signal.aborted) return;
          primed.current=key;
          const page={...data,items:[...data.items].sort((a,b)=>a.turnSeq-b.turnSeq)};
          set({key,page,initial:initial?page:undefined});
        }
      })().catch(error=>{ if (!signal.aborted) set(old=>old?.key===key && old.page ? old : {key,error}); })
        .finally(()=>{reading=false;});
    }
    reload.current=refresh;
    const detach=catalog?.subscribe(refresh);
    if (!catalog || primed.current!==key) refresh();
    document.addEventListener("visibilitychange",refresh,{signal});
    return ()=>{controller.abort();detach?.();reload.current=undefined;};
  },[key,catalog]);
  return state?.key===key ? {...state,refresh:()=>reload.current?.()} : undefined;
}
function Home({session}:{session:Session}) {
  const first=useRead(signal=>http.get<World[]>("/worlds?limit=1",signal),[]);
  useEffect(()=>{
    if (!first.data) return;
    let last="";
    try {last=localStorage.getItem("studio:"+session.sessionId) ?? "";} catch { /* Private browsing */ }
    location.replace(first.data.length && last.startsWith("#/w/") ? last : first.data.length?"#/worlds":"#/start");
  },[first.data]);
  return <ReadStatus label="Library" {...first}/>;
}
const icons={
  search:"M16 16l5 5 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0",
  seat:"M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M4 21v-1a8 6 0 0 1 16 0v1",
  assistant:"M4 18a9 8 0 1 1 5 2l-6 2Z M8 11h8 M8 15h5",
};
function Icon({name}:{name:keyof typeof icons}) {
  return <svg width="19" height="19" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d={icons[name]}/></svg>;
}
const postures=["Play","Stage","Wiki","Workshop"];
function Shell({session,hash,signout}:{session:Session;hash:string;signout():void}) {
  const [root,w,marker,b,area,sub,focus]=parts(hash);
  const player=session.principalKind==="seat_player";
  const story=root==="w" && marker==="b" && !!w && !!b;
  const worldId=player?session.worldId!:story?w:"",branchId=player?session.branchId!:story?b:"";
  const home=worldId?"#/w/"+enc(worldId)+"/b/"+enc(branchId):"";
  const base=worldId?"/worlds/"+enc(worldId)+"/branches/"+enc(branchId):"";
  const [modal,dialog]=useState<Modal>();
  const close=()=>dialog(undefined);
  const [lifted,lift]=useState("");
  const [preview,step]=useState<{home:string;seat:Seat;from:string}>();
  const seat=preview?.home===home ? preview.seat : undefined;
  const restricted=player || !!seat;
  const destination=restricted && area!=="wiki" ? "play" : story ? area || "play" : root;
  const gm=destination==="stage" || destination==="workshop";
  const veilOpen=!restricted && !!home && lifted===home;
  const needsPeek=!!home && gm && !restricted && !veilOpen;
  const section=needsPeek ? "play" : destination;
  const [persona,choosePersona]=useState<{home:string;id:string}>();
  const selected=persona?.home===home ? persona.id : undefined;
  const identity:Identity={csrfToken:session.csrfToken,down:!!home && !veilOpen,
    seatId:session.seatId ?? seat?.id ?? (!veilOpen ? selected : undefined)};
  const {catalog,status}=useCatalog(session,identity);
  const live=useLiveStory(base,identity,catalog,section==="play");
  const page=live?.page;
  const stage=useMemo<StageClient>(()=>({...createHttpStageClient(),
    watch:(_w,_b,refresh)=>catalog?.subscribe(refresh) ?? (()=>{}),
  }),[catalog]);
  const latest=page?.items.at(-1);
  const phase=!page ? "…" : latest?.phaseB1Status==="faulted" || latest?.phaseB2Status==="faulted" ? "Needs attention" :
    latest?.phaseB1Status==="pending"?"Updating world":latest?.phaseB2Status==="pending"?"Settling":"Settled";
  const world=useRead(signal=>worldId && !player ? http.get<World>("/worlds/"+enc(worldId),signal):Promise.resolve(undefined),
    [worldId,player]);
  const branches=useRead(signal=>worldId && !player ? http.get<Branch[]>("/worlds/"+enc(worldId)+"/branches?limit=50",signal):
    Promise.resolve(undefined),[worldId,player,branchId]);
  const name=words(world.data?.title ?? "",player?"My table":"Worlds");
  const label=words(branches.data?.find(x=>x.branchId===branchId || x.branchId===worldId+":"+branchId)?.label ?? "","Story");
  const cast=useRead(async signal=>{
    if (modal!=="seats" || restricted || !veilOpen) return;
    return (await http.get<{items:{entityId:string;canonicalName:string}[]}>(base+"/cast?limit=100",signal)).items;
  },[base,modal,restricted,veilOpen]);
  const drafts=useRef(new Map<string,string>());
  const [visited,remember]=useState("");
  const [dropped,retain]=useState<readonly File[]>();
  const fileRoot=useRef<HTMLDivElement>(null);
  function go(to:string,files?:readonly File[]) { if(files?.length)retain(files);close();navigate(to); }
  function enter(id:string,name:string) {
    step({home,seat:{id,name},from:hash});
    go(home+"/play");
  }
  function exit() { step(undefined);go(preview?.from ?? home+"/play"); }
  function lower() { lift("");if(gm)go(home+"/play"); }
  function keepDown() {
    close();
    if (needsPeek) { retain(undefined);location.replace(home+"/play"); }
  }
  useEffect(()=>{
    if (!dropped || section!=="workshop" || !fileRoot.current) return;
    const host=fileRoot.current;
    const send=()=>{
      const input=host.querySelector<HTMLInputElement>('input[type="file"][multiple]');
      if (!input) return false;
      const transfer=new DataTransfer();
      for (const file of dropped) transfer.items.add(file);
      input.files=transfer.files;
      input.dispatchEvent(new Event("change",{bubbles:true}));
      retain(undefined);
      return true;
    };
    if (send()) return;
    const observer=new MutationObserver(()=>{if(send())observer.disconnect();});
    observer.observe(host,{subtree:true,childList:true});
    return ()=>observer.disconnect();
  },[dropped,section]);
  useEffect(()=>{
    if (player && hash.split("?")[0]!==home+"/play" && !hash.startsWith(home+"/wiki")) location.replace(home+"/play");
    if (section==="play") remember(home);
    if (home!==preview?.home) step(undefined);
    if (home!==persona?.home) choosePersona(undefined);
    lift(current=>current===home ? current : "");
    if (story && !restricted) try { localStorage.setItem("studio:"+session.sessionId,hash); } catch { /* Private browsing */ }
    window.scrollTo(0,0);
    close();
  },[hash]);
  useEffect(()=>{
    function keys(event:KeyboardEvent) {
      if (event.isComposing || event.defaultPrevented || event.repeat) return;
      const key=event.key.toLowerCase();
      if (key==="escape") {
        if (modal) close(); else if (!document.querySelector("dialog[open]") && seat) exit();
        return;
      }
      const typing=(event.target as Element)?.closest("textarea,input,select,[contenteditable]");
      if (modal==="assistant" && !typing && event.altKey && event.code==="KeyA") {
        event.preventDefault();close();return;
      }
      if (modal || document.querySelector("dialog[open]")) return;
      if ((event.metaKey || event.ctrlKey) && key==="k") dialog("search");
      else if (typing) return;
      else if ((event.metaKey || event.ctrlKey) && key==="f" && home && ["play","wiki"].includes(section)) dialog("find");
      else if (event.altKey && event.code==="KeyA" && !restricted) dialog("assistant");
      else if (event.altKey && /^Digit[1-4]$/.test(event.code) && home) {
        const next=postures[Number(event.code.at(-1))-1];
        if (!restricted || next==="Play" || next==="Wiki") go(home+"/"+next.toLowerCase());
      } else if (key==="?") dialog("keys");
      else return;
      event.preventDefault();
    }
    window.addEventListener("keydown",keys);
    return ()=>window.removeEventListener("keydown",keys);
  },[home,modal,preview,restricted,section]);
  const scope={worldId,branchId,seatId:identity.seatId ?? selected ?? page?.viewerSeatId,principalKind:session.principalKind,veilOpen,onNavigate:go};
  useEffect(()=>{document.title=(home ? name+" · " : "")+"RPE Studio";},[home,name]);
  const readerKind=restricted ? "seat_player" : session.principalKind;
  const anchorKey=JSON.stringify(["play",worldId,branchId,readerKind,scope.seatId,veilOpen]);
  const target=Number(new URLSearchParams(hash.split("?")[1]).get("turn"));
  const jump=section==="play" && Number.isSafeInteger(target) && target>0 ? target : undefined;
  const [jumped,seek]=useState("");
  const requested=jump ? anchorKey+":"+jump : "";
  useEffect(()=>{
    if (jump && page) saveAnchor(anchorKey,{seq:jump,offset:0});
    if (!jump || page) seek(requested);
  },[requested,!!page]);
  const assistant={worldId:worldId || undefined,branchId:branchId || undefined,drafts:drafts.current,onNavigate:go};
  const openStage=(turn:number)=>{if(!restricted)go(home+"/stage/turns/"+turn);};
  const showPlay=section==="play";
  const pov=useMemo(()=>createHttpPlayClient({...scope,veilOpen:false}),[home,scope.seatId,session.principalKind]);
  const onStage=page?.scene?.onStage;
  const needCast=showPlay && !!page && !onStage?.length;
  const people=useRead(async signal=>{
    if (!needCast) return;
    const cast=await pov.get<{items:{entityId:string;canonicalName:string}[]}>("/cast?limit=100",signal);
    return cast.items.map(a=>({seatId:a.entityId,name:a.canonicalName}));
  },[pov,needCast]);
  const personas=onStage?.length ? onStage.map(a=>({seatId:a.seatId,name:a.displayName})) : people.data;
  const whispers=page?.scene?.lines.filter(line=>line.private && scope.seatId &&
    line.participants?.some(p=>p.seatId===scope.seatId)).map(line=>({from:line.displayName,text:line.text}));
  async function whisper(recipient:string,body:string) {
    const name=recipient.toLocaleLowerCase();
    const others=personas?.filter(p=>p.seatId!==scope.seatId) ?? [];
    const exact=others.filter(p=>p.seatId===recipient || p.name.toLocaleLowerCase()===name);
    const matches=exact.length ? exact : others.filter(p=>p.name.split(/\s+/)[0].toLocaleLowerCase()===name);
    if (matches.length!==1) throw new StudioError({code:"schema_invalid",message:matches.length ?
      'More than one person has that name. Use @"Full Name".' : "Choose someone else in this scene."});
    await pov.write("/whispers",{recipientSeatId:matches[0].seatId,body});
    live?.refresh();
  }
  const prior=useRef<typeof scope|undefined>(undefined);
  if (showPlay && page) prior.current=scope;
  const reader=showPlay ? scope : prior.current;
  const system=section==="system";
  const more=<button class="shell-more" onClick={()=>dialog("more")}>More</button>;
  const ownerButtons=!restricted && <>
    <button onClick={()=>dialog("assistant")} title="Assistant (Alt+A)" aria-label="Assistant"><Icon name="assistant"/><span> Assistant</span></button>
    <a href="#/system" aria-label="System" title="System">⚙</a></>;
  if (root==="hud" && !player && w==="w" && b==="b" && marker && area)
    return <Companion worldId={marker} branchId={area} csrfToken={session.csrfToken}/>;
  if (root==="showcase" && !player) return <ShowcaseApp/>;
  return <div class={"studio shell"+(home?" in-story":"")+(seat?" seat-preview":"")} data-voice={world.data?.surfaceVoice ?? "parchment"} data-mode="light">
    <header class="shell-bar">
      <div class="shell-place">
        {player ? <strong>{name}</strong> : <a title={name} href="#/worlds">{name} ▾</a>}
        {home && !restricted && <button title={label} onClick={()=>dialog("branches")}>{label} ▾</button>}
      </div>
      {home && <nav aria-label="Postures" class="shell-tabs">
        {postures.filter(tab=>!restricted || tab==="Play" || tab==="Wiki").map(tab=>
          <a key={tab} aria-current={section===tab.toLowerCase()?"page":undefined} href={home+"/"+tab.toLowerCase()}>{tab}</a>)}
        {more}
      </nav>}
      <div class={"shell-end"+(veilOpen?" lifted":"")}>
        <button aria-label={home?"Search this story":"Quick navigation"} title={home?"Search this story":"Quick navigation"} onClick={()=>dialog("search")}><Icon name="search"/><kbd>⌘K</kbd></button>
        {home && <>
          <span class="shell-phase" title={phase}>{phase}</span>
          {!player && !seat && (veilOpen ? <>
            <button class="shell-lift" title="Curtain Lifted · Return to Play Veil" onClick={lower}>Curtain Lifted<span> · Return to Play Veil</span></button>
            <button aria-label="Step Into Seat" title="Step Into Seat" onClick={()=>dialog("seats")}><Icon name="seat"/><span> Step Into Seat ▾</span></button>
          </> : <button title="Peek Behind the Curtain" onClick={()=>dialog("peek")}>Veil<span> down</span></button>)}</>}
        <span class="shell-transport" role="status" data-state={status} title={status} aria-label={status}><span>{status}</span></span>
        <div class="shell-actions">{ownerButtons}</div>
        {(!home || restricted) && <button class={home?"shell-account":""} aria-label="More" onClick={()=>dialog("more")}>•••</button>}
      </div>
    </header>
    {seat && <button class="shell-ribbon" onClick={exit}>Viewing Strictly As: {seat.name} · Truth-Blind · Esc to Exit</button>}
    {showPlay && !live && <p role="status" class="wrap">Opening the story…</p>}
    {home && reader && (showPlay ? !!live && jumped===requested : visited===home && !restricted) &&
      <PlayPosture key={jump} {...reader} principalKind={readerKind} active={showPlay} surfaceVoice={world.data?.surfaceVoice}
        personas={personas} whispers={whispers} onWhisper={showPlay && scope.seatId && !seat ? whisper : undefined}
        onSeatChange={showPlay && !restricted ? id=>choosePersona({home,id}) : undefined}
        initialPage={showPlay && !restoreAnchor(anchorKey) ? live?.initial : undefined}
        live={showPlay && page ? {headSeq:page.headSeq,phaseB1Status:latest?.phaseB1Status,phaseB2Status:latest?.phaseB2Status}:undefined}
        onOpenStage={openStage} onOpenWiki={id=>go(home+"/wiki"+(id?"/"+enc(id):""))}/>}
    {section==="wiki" && home && <main class="wrap shell-page"><LivingWikiPosture {...scope} focusId={sub}/></main>}
    {section==="stage" && !restricted && home && <StagePosture client={stage} worldId={worldId} branchId={branchId} subRoute={sub} focusId={focus}
      onNavigate={(route,id)=>go(home+"/stage/"+route+(id?"/"+enc(id):""))} onStepIntoSeat={enter}/>}
    {section==="workshop" && !restricted && home && <div ref={fileRoot} class="wrap shell-page">
      <SculptingChat.Provider value={catalog && page?.rphSessionId ?
        {catalog,sessionId:page.rphSessionId,drafts:drafts.current} : undefined}>
        <WorkshopPosture {...scope} subRoute={sub} focusId={focus}/>
      </SculptingChat.Provider>
    </div>}
    {!restricted && <>
      {!root && <Home session={session}/>}
      {root==="start" && <FirstRunOnboarding onNavigate={go}/>}
      {root==="worlds" && <WorldLibrary onNavigate={go}/>}
      {section==="assistant" && (catalog ? <AssistantDesk {...assistant} catalog={catalog} threadId={story?sub:w}/> : <p>Connecting…</p>)}
      {(root==="upgrade" || system && w==="upgrade") ? <main class="wrap"><Upgrade/></main> :
        system && <SystemPosture section={w} onNavigate={go} catalog={catalog}/>}
      {modal==="assistant" && (catalog ? <AssistantDrawer {...assistant} catalog={catalog} onClose={close}/> :
        <Dialog title="Assistant" close={close}>Connecting…</Dialog>)}
      {(needsPeek || modal==="peek") && <Dialog title="Peek Behind the Curtain" close={keepDown}>
        <p>Reveal hidden agendas, objective receipts, and future horizons for this session?</p>
        <div class="row"><button onClick={keepDown}>Keep Veil down</button>
          <button class="primary" onClick={()=>{lift(home);close();}}>Lift the curtain</button></div></Dialog>}
      {modal==="seats" && <Dialog title="Step Into Seat" close={close}>
        {!cast.data ? <ReadStatus {...cast} label="Cast"/> : !cast.data.length ? <p>No characters yet.</p> :
          <div class="stack">{cast.data.map(a=><button onClick={()=>enter(a.entityId,a.canonicalName)}>{a.canonicalName}</button>)}</div>}</Dialog>}
      {modal==="branches" && <Dialog title="Choose a branch" close={close}>
        {!branches.data ? <ReadStatus {...branches} label="Branches"/> :
          <div class="stack">{branches.data.filter(b=>["live","rehearsal"].includes(b.disposition)).map(b=>
            <button onClick={()=>go("#/w/"+enc(worldId)+"/b/"+enc(b.branchId.replace(worldId+":",""))+"/play")}>{b.label}</button>)}</div>}</Dialog>}
    </>}
    {modal==="keys" && <Shortcuts close={close} restricted={restricted}/>}
    {(modal==="search" || modal==="find") && <Omnibar key={home+scope.seatId+veilOpen} home={home}
      article={modal==="find" && section==="wiki"} restricted={restricted} identity={{...identity,seatId:scope.seatId}} close={close}/>}
    {modal==="more" && <Dialog title="More" close={close}><div class="stack">
      {ownerButtons}
      {home && <button onClick={()=>dialog("search")}>Search this story</button>}
      <button onClick={()=>dialog("keys")}>Keyboard shortcuts</button>
      <button onClick={signout}>Sign out</button>
    </div></Dialog>}
  </div>;
}

export function Studio() {
  const [hash,change]=useState(path);
  const [root,token]=parts(hash);
  const auth=useRead(signal=>http.get<Session>("/auth/session",signal),[]);
  useEffect(()=>{
    const moved=()=>change(path());
    addEventListener("hashchange",moved);
    return ()=>removeEventListener("hashchange",moved);
  },[]);
  function signedIn() { if (root==="signin") location.replace("#/");auth.refresh(); }
  async function signout() {
    const response=await fetch("/api/v1/auth/signout",{method:"POST",headers:{"x-rpe-csrf":auth.data!.csrfToken}});
    if (response.ok) {location.replace("#/signin");auth.refresh();}
  }
  if (root==="join" && token) return <div class="studio" data-voice="parchment" data-mode="light">
    <Invitation token={token} joined={auth.refresh}/></div>;
  if (auth.data) return <Shell key={auth.data.sessionId} session={auth.data} hash={root==="signin"?"#/":hash} signout={()=>void signout()}/>;
  return <main class="studio shell-gate" data-voice="parchment" data-mode="light">
    {auth.error instanceof SignInRequired ? <SignIn done={signedIn}/> : <ReadStatus label="Studio" {...auth}/>}</main>;
}
