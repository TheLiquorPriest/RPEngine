// UX §§3, 5–11, API §§1, 12 and CORE §§10, 12. Authentication owns
// the catalog. A hash change selects a view without replacing the connection.
import type { ComponentChildren } from "preact";
import { useLayoutEffect, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { CatalogClient } from "rp-harness/client";
import { ShowcaseApp } from "../showcase/ShowcaseApp";
import { Dialog } from "../components";
import { allPages, collectionPage, FirstRunOnboarding, TableJoinScreen, WorldLibrary, type World, type Branch } from "../library";
import type { CampfireScene } from "../stage/client";
import type { Settings } from "../play/ReadingComfort";
import { ReadOnlyStory, useSceneInfo } from "../play/SceneTools";
import { PlayPosture, playCast, running, type LiveStory, type ChroniclePage } from "../play";
import { restoreAnchor, type Anchor } from "../play/window";
import { StagePosture, type StageClient } from "../stage";
import { recordChange, storyClient } from "./storyClient";
import { useMode } from "../tokens";
import { TransitionContext, useTransitionGuard, useUnsavedChanges, useMedia, useViewport, useTabCentering } from "./SheetStack";
import { ReceiptPortal, Receipts, useReceipts } from "./ReceiptPortal";
import { useRealities } from "./RealityDrawer";
import { WorldRail, worldRoute } from "./WorldRail";
import { Panel, requests, useVeil, forgetVeil, ShowrunnerGateContext } from "./lens";
import { SculptingChat, WorkshopPosture } from "../workshop";
import { AssistantDesk, AssistantDrawer } from "../assistant";
import { SystemPosture } from "../system";
import { createHudClient, HudApp, hudFeed } from "../hud";
import "../hud/hud.css";
import { createHttpUpgradeClient, UpgradeCard, type BookSelection } from "../upgrade";
import { PageButtons, usePages, ReadStatus, useAction, useRead } from "../workshop/state";
import { StudioError, SignInRequired, studioRequests, words, explain } from "../workshop/http";
import { Omnibar, SearchPage, Shortcuts } from "./Omnibar";
import { transport, type Transport, type Identity } from "./transport";
import { getLiveTurnStore } from "../live-store";
import "./shell.css";

const enc=encodeURIComponent;
const path=()=>location.hash;
const navigate=(hash:string)=>{
  // A sheet already occupies a history entry. Replace that entry when its
  // action navigates, leaving Back at the original page exactly once.
  if (history.state?.studioSheets && history.state.studioRoute===location.hash && hash!==location.hash) location.replace(hash);
  else location.hash=hash;
};
const http=studioRequests("");
interface Session { sessionId:string;principalKind:"owner"|"seat_player";worldId?:string;branchId?:string;seatId?:string;csrfToken:string }
type Seat={id:string;name:string};
type Modal="confirm"|"peek"|"search"|"find"|"keys"|"more"|"seats"|"branches"|"realities";
type WindowPage=ChroniclePage & Pick<LiveStory,"thinking"|"recovery"> & {viewerSeatId?:string;rphSessionId?:string;scene?:CampfireScene & Pick<LiveStory,"thinking"|"recovery">};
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
      const available=await allPages<typeof targets[number]>(http,"/worlds",new AbortController().signal);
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
        const worlds = await allPages<World>(studioRequests(""),"/worlds",signal ?? new AbortController().signal);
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
  const [binding,bind]=useState<Identity>();
  const manager=useRef<ReturnType<typeof transport>|undefined>(undefined);
  useEffect(()=>{
    let active=true;
    const connection=manager.current=transport(identity,show);
    bind(connection.identity());
    void connection.opened.then(client=>{if(active)set(client);},()=>{if(active)show("Offline");});
    return ()=>{active=false;void connection.close().catch(console.error);};
  },[session.sessionId]);
  useLayoutEffect(()=>{
    if (!manager.current) return;
    manager.current.identify(identity);
    // identify retires existing stores synchronously, including on a late POV.
    bind(manager.current.identity());
  },[identity.down,identity.seatId,identity.csrfToken]);
  return {catalog,status,manager,binding};
}
function useLiveStory(base:string,identity:Identity,{catalog,manager}:ReturnType<typeof useCatalog>,
  worldId:string,branchId:string,play:boolean) {
  const key=useMemo(()=>({base}),[base,identity.seatId,identity.down]);
  const [state,set]=useState<{key:typeof key;page?:WindowPage;initial?:WindowPage;error?:unknown;revision:number}>();
  const primed=useRef<typeof key|undefined>(undefined);
  const reload=useRef<()=>number>(undefined);
  const version=useRef(0);
  const refresh=()=>reload.current?.() ?? version.current;
  useEffect(()=>{
    if (!base) return;
    const controller=new AbortController(),{signal}=controller;
    let dirty=false,reading=false,graceUntil=0,working=false;
    let warning:ReturnType<typeof setTimeout>|undefined,queued:ReturnType<typeof setTimeout>|undefined;
    let poll:ReturnType<typeof setInterval>|undefined;
    function safety() {
      if (!working || document.hidden || signal.aborted) {clearInterval(poll);poll=undefined;}
      else poll??=setInterval(()=>{if (!reading) refresh();},1500);
    }
    function wake() {
      safety();
      if (document.hidden) return;
      graceUntil=performance.now()+2500;
      refresh();
    }
    function schedule() {
      if (signal.aborted) return version.current;
      if (!dirty) version.current++;
      dirty=true;
      if (!document.hidden && !reading) queued??=setTimeout(read,0);
      return version.current;
    }
    async function read() {
      queued=undefined;
      if (document.hidden || signal.aborted) return;
      const revision=version.current;
      dirty=false;
      reading=true;
      try {
        const initial=primed.current!==key && play;
        const data=await requests(identity).get<WindowPage>(base+"/chronicle?limit="+(initial?32:1),signal);
        if (signal.aborted) return;
        clearTimeout(warning);
        primed.current=key;
        const page={...data,items:[...data.items].sort((a,b)=>a.turnSeq-b.turnSeq)};
        working=running(page.scene?.activeTurn);
        safety();
        set({key,page,initial:initial?page:undefined,revision});
      } catch(error) {
        if (signal.aborted) return;
        clearTimeout(warning);
        warning=setTimeout(()=>{
          if (!signal.aborted && !document.hidden) set(old=>old?.key===key && old.page ? {...old,error,revision} : {key,error,revision});
        },Math.max(0,graceUntil-performance.now()));
      } finally {
        reading=false;
        if (dirty) schedule();
      }
    }
    reload.current=schedule;
    const unwatch=manager.current?.watch(worldId,branchId,schedule,error=>{
      console.error("Branch watch interrupted",error);
      schedule();
    });
    schedule();
    document.addEventListener("visibilitychange",wake,{signal});
    window.addEventListener("online",wake,{signal});
    window.addEventListener("pageshow",wake,{signal});
    return ()=>{
      controller.abort();clearTimeout(warning);clearTimeout(queued);clearInterval(poll);
      unwatch?.();reload.current=undefined;
    };
  },[key]);
  useEffect(()=>catalog?.subscribe(refresh),[catalog,key]);
  return {...(state?.key===key ? state : {}),refresh};
}
function Home({session}:{session:Session}) {
  const first=useRead(signal=>collectionPage<World>(http,"/worlds",1,undefined,signal,w=>w.worldId),[]);
  useEffect(()=>{
    if (!first.data) return;
    let last="";
    try {last=localStorage.getItem("studio:"+session.sessionId) ?? "";} catch { /* Private browsing */ }
    location.replace(first.data.items.length && last.startsWith("#/w/") ? last : first.data.items.length?"#/worlds":"#/start");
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
const postures=["Play","World","Stage","Workshop"];
const signals={Direct:["●","Direct"],Relay:["◐","Relay"],"Reconnecting…":["▲","Reconnecting"],Offline:["✕","Offline"]};
function numberParam(value:string|null) {
  return value && /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
}
function Shell({session,hash,signout,transition}:{session:Session;hash:string;signout():void;transition:ComponentChildren}) {
  const [root,w,marker,b,area,utilityPart]=parts(hash);
  const player=session.principalKind==="seat_player";
  const story=root==="w" && marker==="b" && !!w && !!b;
  const worldId=player?session.worldId!:story?w:"",branchId=player?session.branchId!:story?b:"";
  const home=worldId?"#/w/"+enc(worldId)+"/b/"+enc(branchId):"";
  const base=worldId?"/worlds/"+enc(worldId)+"/branches/"+enc(branchId):"";
  const [modal,dialog]=useState<Modal>();
  const [colorTarget,editColor]=useState<import("../play/ChronicleCanvas").CastColorTarget>();
  const [dock,toggle]=useState(false);
  const close=()=>dialog(undefined);
  const [preview,step]=useState<{home:string;seat:Seat;from:string}>();
  const seat=preview?.home===home ? preview.seat : undefined;
  const restricted=player || !!seat;
  const requestedArea=story ? area || "play" : root;
  const section=restricted && !["play","world","assistant"].includes(requestedArea) ? "play" : requestedArea;
  const system=section==="system",fullAssistant=section==="assistant";
  const utility=system || fullAssistant;
  const systemPart=story?utilityPart:w;
  const back=useRef(""),offset=useRef(0);
  const returnTo=!home ? "#/worlds" : back.current.startsWith(home+"/") ? back.current : home+"/play";
  const behind=story && utility ? returnTo : hash;
  const tabChange=!utility && story && (section==="stage" || section==="workshop") &&
    back.current.startsWith(home+"/"+section) && back.current!==hash;
  const [,,,,prior,sub,focus,specId,recordId]=parts(behind);
  const mounted=utility && story ? prior : section;
  const params=new URLSearchParams(behind.split("?")[1]);
  const turn=numberParam(params.get("asOfTurnSeq"));
  const atTurn=turn==null ? "" : "?asOfTurnSeq="+turn;
  useLayoutEffect(()=>{
    if (utility || !story) return;
    if (hash!==back.current && !tabChange) offset.current=0;
    back.current=hash;
    const save=()=>{offset.current=window.scrollY;};
    window.addEventListener("scroll",save);
    return ()=>window.removeEventListener("scroll",save);
  },[hash]);
  const desktop=useMedia("(min-width: 1024px)");
  const safeStage=!sub || sub==="live" || sub==="campfire";
  const gm=section==="workshop" || section==="stage" && !safeStage;
  const guard=useUnsavedChanges(false);
  const world=useRead(signal=>worldId && !player ? http.get<World>("/worlds/"+enc(worldId),signal):Promise.resolve(undefined),
    [worldId,player]);
  const ready=!home || player || !!world.data;
  const veil=useVeil(session.sessionId,home,["vtt_table","book_showrun","world_forge"].includes(world.data?.defaultPostureMode ?? ""));
  const veilOpen=!restricted && ready && veil.open;
  useLayoutEffect(()=>{
    if (!veil.open) step(undefined);
    if (veil.open && (modal==="peek" || modal==="confirm")) close();
  },[veil.open]);
  const needsPeek=!!home && gm && !restricted && !veilOpen;
  const [persona,choosePersona]=useState<{home:string;id:string}>();
  const selected=persona?.home===home ? persona.id : undefined;
  const identity:Identity={csrfToken:session.csrfToken,down:!veilOpen,
    seatId:session.seatId ?? seat?.id ?? (!veilOpen ? selected : undefined)};
  const [auto,bound]=useState<{home:string;id?:string}>();
  const connectionState=useCatalog(session,{...identity,seatId:identity.down ?
    identity.seatId ?? (auto?.home===home ? auto.id : undefined) : undefined});
  const {catalog,status}=connectionState;
  const showrunner=useMemo(()=>({veilOpen,requestShowrunner:()=>{if (!restricted) dialog("peek");},
    connection:connectionState.manager.current}),[veilOpen,restricted,connectionState.manager.current]);
  const live=useLiveStory(ready?base:"",identity,connectionState,worldId,branchId,section==="play" && turn==null);
  const page=live.page;
  useLayoutEffect(()=>{if (identity.down && !identity.seatId && page) bound({home,id:page.viewerSeatId});},
    [home,identity.down,identity.seatId,!!page,page?.viewerSeatId]);
  const viewer=identity.down ? identity.seatId ?? page?.viewerSeatId : undefined;
  const readOnly=seat ? "Read-only keyhole preview" : turn!=null ? "Read-only at Turn #"+turn : undefined;
  const client=useMemo(()=>requests({...identity,seatId:viewer},!!readOnly),[session,home,identity.down,viewer,readOnly]);
  const historical=useRead(async signal=>{
    if (!page || turn==null) return;
    return client.get<{asOfStateSeq:number}>(base+"/entities?limit=1&asOfTurnSeq="+turn,signal);
  },[base,turn,!!page,client]);
  const epoch=JSON.stringify([home,veilOpen,viewer,turn,!!seat]);
  // Never carry an explicit thread URL, pinned context or a composer into
  // another perspective. History entries keep their originating partition.
  const partition=JSON.stringify([session.sessionId,home,veilOpen,viewer,!!seat]);
  const last=useRef<{home:string;partition:string}|undefined>(undefined);
  const thread=fullAssistant ? story ? utilityPart : w : undefined;
  const foreign=!!thread && (last.current?.home===home && last.current.partition!==partition ||
    history.state?.assistantPartition && history.state.assistantPartition!==partition);
  useLayoutEffect(()=>{
    if (!ready || home && !page) return;
    last.current={home,partition};
    if (foreign) location.replace((home || "#")+"/assistant"+(hash.includes("?scope=general")?"?scope=general":""));
    else if (thread) history.replaceState({...history.state,assistantPartition:partition},"",location.href);
  },[ready,!!page,partition,hash]);
  const explicitStepSeatId=seat?.id ?? session.seatId ?? selected;
  const readerEpoch=JSON.stringify([home,veilOpen,explicitStepSeatId,turn]);
  const retained=useRef<{epoch:string;at:number}|undefined>(undefined);
  const revision=turn==null ? page?.headSeq : historical.data?.asOfStateSeq;
  const at=utility && retained.current?.epoch===epoch ? retained.current.at : revision;
  const paused=useRef(false);
  paused.current=utility;
  useLayoutEffect(()=>{
    if (at!=null && !utility) retained.current={epoch,at};
  },[at,utility,epoch]);
  const receipts=useReceipts(epoch);
  const stage=useMemo<StageClient>(()=>({
    get<T>(path:string,signal:AbortSignal,step?:string) {
      if (at!=null && path.startsWith(base+"/")) {
        const [url,q]=path.split("?"),p=new URLSearchParams(q);
        if (turn!=null && url===base+"/chronicle") p.set("beforeTurnSeq",String(Math.min(turn+1,Number(p.get("beforeTurnSeq") ?? turn+1))));
        // Historical POV comes from that turn unless a grant or Keyhole pins the viewer.
        else if (turn!=null && url.endsWith("/mind-dossier"))
          return requests({...identity,seatId:session.seatId ?? seat?.id},true).get<T>(path,signal);
        else if (url.endsWith("/mind-dossier") || url.endsWith("/waking-context-preview")) return client.get<T>(path,signal,step);
        else if (/^\/(entities|cast|places|viewspecs|belongings|story|decisions|staged-adjustments|media|pictures|play\/quests)(\/|$)/.test(url.slice(base.length))) {
          p.delete("asOfTurnSeq");
          p.set("asOfStateSeq",String(at));
        } else return client.get<T>(path,signal,step);
        path=url+"?"+p;
      }
      return client.get<T>(path,signal,step);
    },
    async write<T>(path:string,body:object,signal?:AbortSignal,method?:string) {
      const result=await client.write<T>(path,body,signal,method);
      recordChange(result,path,receipts.show,live.refresh,client.write,base);
      return result;
    },
    watch:(_w,_b,refresh)=>catalog?.subscribe(()=>{if (!paused.current && turn==null) refresh();}) ?? (()=>{}),
  }),[client,catalog,turn,at,seat?.id]);
  const latest=page?.items.at(-1);
  const interruption=(page?.scene?.recovery ?? page?.recovery)?.faultKind;
  const phase=turn!=null ? "Read-only" : !page ? "…" : running(page.scene?.activeTurn) ? "Working…" :
    latest?.phaseB1Status==="faulted" || latest?.phaseB2Status==="faulted" || interruption && interruption!=="stopped" ? "Needs attention" :
    latest?.phaseB1Status==="pending"?"Updating world":latest?.phaseB2Status==="pending"?"Settling":"Settled";
  const branchPage=usePages();
  const branches=useRead(signal=>worldId && !restricted ?
    collectionPage<Branch>(http,"/worlds/"+enc(worldId)+"/branches",50,branchPage.cursor,signal,b=>b.branchId):
    Promise.resolve(undefined),[worldId,restricted,branchPage.cursor,branchId]);
  const name=words(world.data?.title ?? "",restricted?"My table":"Worlds");
  const label=words(branches.data?.items.find(x=>x.branchId===branchId || x.branchId===worldId+":"+branchId)?.label ?? "","Story");
  const castPages=usePages();
  const [filter,find]=useState("");
  const cast=useRead(async signal=>{
    if (modal!=="seats" || restricted) return;
    const q=new URLSearchParams({limit:"40"});
    if (castPages.cursor) q.set("cursor",castPages.cursor);
    if (filter) q.set("q",filter);
    return client.get<{items:{entityId:string;canonicalName:string}[];nextCursor:string|null}>(base+"/cast?"+q,signal);
  },[base,modal,restricted,client,castPages.cursor,filter],filter?150:0);
  const draftStore=useRef(new Map<string,Map<string,string>>());
  const drafts=useMemo(()=>{
    const map=draftStore.current.get(epoch) ?? new Map<string,string>();
    draftStore.current.set(epoch,map);
    return map;
  },[epoch]);
  const [visited,remember]=useState("");
  const [dropped,retain]=useState<readonly File[]>();
  const fileRoot=useRef<HTMLDivElement>(null);
  const content=useRef<HTMLDivElement>(null);
  const osMode=useMode();
  const [appearance,apply]=useState<Settings>({});
  const choice=appearance["ui.reading.mode"];
  const mode=choice==="light" || choice==="dark" ? choice : osMode;
  function go(to:string,files?:readonly File[]) {
    if (files?.length) retain(files);
    close();
    if (to.includes("/assistant")) toggle(false);
    navigate(to);
  }
  function enter(id:string,name:string) {
    if (!veilOpen || readOnly) return;
    guard(()=>{step({home,seat:{id,name},from:hash});go(home+"/play");});
  }
  function exit() {step(undefined);go(preview?.from ?? home+"/play");}
  function lower() {
    guard(()=>{
      editColor(undefined);
      step(undefined);
      veil.change(false);
      close();
      if(gm) go(home+(section==="stage"?"/stage/live":"/play"));
    });
  }
  function keepDown() {
    editColor(undefined);
    close();
    if (needsPeek) {retain(undefined);location.replace(home+(section==="stage"?"/stage/live":"/play"));}
  }
  function returnLive() {params.delete("asOfTurnSeq");go(hash.split("?")[0]+(params.size?"?"+params:""));}
  function assistantDock() {close();toggle(value=>!value);}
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
  },[dropped,section,needsPeek,!!page]);
  useLayoutEffect(()=>{
    if (story && area==="wiki") {location.replace(hash.replace(home+"/wiki",home+"/world/wiki"));return;}
    if (story && area==="stage" && ["map","cast","conservation","story","quests"].includes(sub)) {
      location.replace(worldRoute(home,sub,focus)+(params.size?"?"+params:""));return;
    }
    if (player && (!story || w!==worldId || b!==branchId || requestedArea!==section)) {
      location.replace(home+(root==="assistant"?"/assistant"+(w?"/"+enc(w):""):"/play"));return;
    }
    if (home!==preview?.home) step(undefined);
    if (home!==persona?.home) choosePersona(undefined);
    if (story && !restricted && !system) try {localStorage.setItem("studio:"+session.sessionId,hash);} catch { /* Private browsing */ }
    if (!tabChange) window.scrollTo(0,!utility && story ? offset.current : 0);
    editColor(undefined);
    close();
  },[hash]);
  useEffect(()=>{if (section==="play") remember(readerEpoch);},[section,readerEpoch]);
  useEffect(()=>{branchPage.reset();castPages.reset();find("");},[home]);
  useEffect(()=>{
    function keys(event:KeyboardEvent) {
      if (event.isComposing || event.defaultPrevented || event.repeat) return;
      const top=document.querySelector("dialog[open]");
      if (top && !(dock && event.altKey && event.code==="KeyA" && top.closest(".assistant-drawer") &&
        document.querySelectorAll("dialog[open]").length===1)) return;
      const key=event.key.toLowerCase();
      if (key==="escape") {
        if (modal) close();else if (dock) toggle(false);else if (seat) exit();
        return;
      }
      if (key==="f6" && dock) {
        const side=document.querySelector<HTMLElement>(".assistant-dock");
        (side?.contains(document.activeElement)?content.current:side)?.focus({preventScroll:true});
      } else if ((event.metaKey || event.ctrlKey) && key==="k") dialog("search");
      else if (event.altKey && event.code==="KeyA" && section!=="assistant") assistantDock();
      else if ((event.target as Element)?.closest("textarea,input,select,[contenteditable]")) return;
      else if ((event.metaKey || event.ctrlKey) && key==="f" && home && (section==="play" || sub==="wiki")) dialog("find");
      else if (event.altKey && /^Digit[1-4]$/.test(event.code) && home) {
        const index=Number(event.code.at(-1))-1;
        if (!restricted || index<2) go(home+"/"+postures[index].toLowerCase()+(index<3 ? atTurn : ""));
      } else if (key==="?") dialog("keys");
      else return;
      event.preventDefault();
    }
    window.addEventListener("keydown",keys);
    return ()=>window.removeEventListener("keydown",keys);
  },[home,modal,preview,restricted,section,dock,sub]);
  const solo=world.data?.defaultPostureMode==="solo_play";
  const needsPov=mounted==="play" || visited===readerEpoch;
  const autoPov=useRead(async signal=>{
    if (!solo || selected || !veilOpen || !page || !needsPov) return;
    return requests({...identity,down:true}).get<WindowPage>(base+"/chronicle?limit=1",signal);
  },[base,solo,selected,veilOpen,!!page,needsPov]);
  const scope={worldId,branchId,asOfTurnSeq:turn,asOfStateSeq:at,readOnly:!!readOnly,
    seatId:viewer ?? selected ?? page?.viewerSeatId ?? autoPov.data?.viewerSeatId,principalKind:restricted ? "seat_player" as const : session.principalKind,veilOpen,onNavigate:go};
  useEffect(()=>{document.title=(home ? name+" · " : "")+"RPE Studio";},[home,name]);
  const readerKind=restricted ? "seat_player" : session.principalKind;
  const anchorKey=JSON.stringify(["play",worldId,branchId,readerKind,veilOpen,explicitStepSeatId,...turn==null ? [] : [turn]]);
  const playPoint=useRef<import("../play/PlayPosture").PlayReturn|undefined>(undefined);
  const previousPlay=playPoint.current?.lens===anchorKey ? playPoint.current : undefined;
  const target=Number(params.get("turn"));
  const jump=mounted==="play" && Number.isSafeInteger(target) && target>0 ? target : undefined;
  const requested=jump ? anchorKey+":"+jump : "";
  const [jumped,seek]=useState<{key:string;from?:Anchor}>({key:""});
  // The departing canvas saves its exact offset in layout cleanup, before this effect.
  useEffect(()=>{
    if (!jump || page) seek({key:requested,from:jump ? restoreAnchor(anchorKey) : undefined});
  },[requested,!!page]);
  const assistant={worldId:worldId || undefined,branchId:branchId || undefined,veilOpen,seatId:viewer,client,drafts,readOnly:!!readOnly,onNavigate:go};
  const openStage=(seq:number,beat:number,view:"stage"|"heard")=>{
    if (!restricted) go(home+"/stage/"+(view==="heard" ? "epistemics/"+seq+":"+beat : "forensics/"+seq)+atTurn);
  };
  const showPlay=section==="play" && area!=="wiki";
  const reading=useMemo(()=>storyClient({...scope,principalKind:readerKind},turn,!!readOnly,receipts.show,live.refresh),
    [epoch]);
  const pov=useMemo(()=>veilOpen && scope.seatId ? storyClient({...scope,veilOpen:false},turn,!!readOnly,receipts.show,live.refresh) :
    reading,[reading,scope.seatId]);
  const sceneInfo=useSceneInfo(pov,showPlay && (scope.seatId || veilOpen && !solo) ? at : undefined,
    scope.seatId,turn==null ? latest?.beats.findLast(b=>b.placeId)?.placeId ?? undefined : undefined,turn!=null);
  const realities=useRealities(reading,turn==null && home ? page?.headSeq : undefined,veilOpen && !readOnly,()=>guard(()=>dialog("realities")));
  const switchingPov=useAction();
  function selectPov(id:string) {
    if (restricted || readOnly || at==null || switchingPov.busy) return;
    guard(()=>void switchingPov.run(async()=>{
      // Switch the branch's own POV outside the temporary Step Into Seat lens.
      const result=await requests({csrfToken:session.csrfToken,down:true}).write<{activePovEntityId:string}>(
        base+"/pov",{activePovEntityId:id,expectedHeadSeq:at},undefined,"PATCH");
      if (result.activePovEntityId!==id) throw Error("The selected character changed. Choose again.");
      choosePersona({home,id});
      live.refresh();
      if (modal==="seats") close();
    }));
  }
  const povStatus=switchingPov.busy ? <small role="status">Switching character…</small> :
    switchingPov.error && <p role="alert">{explain(switchingPov.error)}</p>;
  async function createCharacter(canonicalName:string,gender:import("../../kernel/types").CharacterGender) {
    const author=requests({csrfToken:session.csrfToken,down:false});
    const result=await author.write<{entityId:string}>(base+"/entities",{
      kind:"person",canonicalName,gender,state:{pov:true},expectedHeadSeq:at,
    });
    choosePersona({home,id:result.entityId});
    live.refresh();
  }
  const onStage=turn==null ? page?.scene?.onStage : undefined;
  const needCast=showPlay && turn==null && !restricted && !!page && !onStage?.length;
  const people=useRead(async signal=>{
    if (!needCast || at==null) return;
    const cast=await playCast(pov,worldId,branchId,at,signal);
    return [...cast.values()].map(a=>({seatId:a.entityId,name:a.knownName ?? a.canonicalName}));
  },[pov,needCast,at]);
  const personas=onStage?.length ? onStage.map(a=>({seatId:a.seatId,name:a.displayName})) : people.data;
  const whispers=turn!=null ? undefined : page?.scene?.lines?.filter(line=>line.private && scope.seatId &&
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
  const showDock=dock && section!=="assistant";
  const [glyph,connection]=signals[status];
  const actions=<>
    {fullAssistant ? <a href={returnTo}>← Back</a> : <button onClick={assistantDock} title="Assistant (Alt+A)" aria-label="Assistant" aria-expanded={showDock}>
      <Icon name="assistant"/><span>Assistant</span></button>}
    {!restricted && <a href={(home || "#")+"/system"} aria-label="System" title="System">⚙<span>System</span></a>}
  </>;
  const search=<button aria-label={home?"Search this story":"Quick navigation"} onClick={()=>dialog("search")}>
    <Icon name="search"/><kbd>⌘K</kbd><span>Search</span></button>;
  const lens=(home || utility || root==="upgrade") && !restricted && <>
    {veilOpen ? <button class="shell-lift" title="Return to Play Veil" onClick={lower}>Showrunner</button> :
      <button title="Switch to Showrunner" onClick={()=>dialog("peek")}>Veil<span> down</span></button>}
    {home && veilOpen && !readOnly && <button aria-label="Step Into Seat" title="Step Into Seat" onClick={()=>dialog("seats")}><Icon name="seat"/><span>Step Into Seat</span></button>}
  </>;
  const branch=home && !restricted && <button title={label} onClick={()=>dialog("branches")}>{label} ▾</button>;
  const searchProps={base,home,client,at,turn,realityId:params.get("realityId") ?? undefined,go};
  const pageReady=!home || !!page && at!=null && ready;
  const gate=<Panel {...(!ready ? world : turn!=null && page ? historical : live)} home={home}/>;
  const embedded=showPlay && desktop;
  const companion=catalog && <AssistantDrawer key={epoch} {...assistant} catalog={catalog} open={showDock}
    embedded={embedded} onClose={()=>toggle(false)}/>;
  if (root==="hud" && !player && w==="w" && b==="b" && marker && area)
    return <Companion worldId={marker} branchId={area} csrfToken={session.csrfToken}/>;
  if (root==="showcase" && !player) return <ShowcaseApp/>;
  const {binding,manager}=connectionState;
  const liveStore=mounted==="world" && home && pageReady && !restricted && manager.current &&
    binding && binding.down===!veilOpen && binding.seatId===viewer && binding.csrfToken===session.csrfToken ?
    getLiveTurnStore({worldId,branchId,veil:veilOpen ? "showrunner" : "down"},manager.current) : undefined;
  const play=home && (showPlay || visited===readerEpoch) && jumped.key===requested &&
    <PlayPosture key={JSON.stringify([home,veilOpen,explicitStepSeatId,turn,requested])} {...scope}
      back={previousPlay} rememberPlay={point=>{playPoint.current=point;}} liveBeat={numberParam(params.get("liveBeat"))}
      explicitStepSeatId={explicitStepSeatId} principalKind={readerKind} active={showPlay}
      connection={connectionState.manager.current} onRequestShowrunner={restricted ? undefined : showrunner.requestShowrunner}
      onOpenLiveBoard={()=>go(home+"/stage/live")}
      postureMode={world.data?.defaultPostureMode} asOfTurnSeq={turn} jumpFrom={jumped.from} jumpTurnSeq={jump}
      assistantOpen={showDock} onCloseAssistant={()=>toggle(false)} onOpenAssistant={()=>toggle(true)}
      assistant={companion} sceneInfo={sceneInfo}
      createCharacter={solo && !restricted && !readOnly && !scope.seatId && (!veilOpen || !!autoPov.data) ? createCharacter : undefined}
      mode={mode} client={reading} povClient={pov} surfaceVoice={world.data?.surfaceVoice}
      personas={personas} whispers={whispers} onWhisper={showPlay && scope.seatId && !readOnly ? whisper : undefined}
      onSeatChange={showPlay && !restricted && !readOnly ? selectPov : undefined} povStatus={povStatus}
      colorTarget={colorTarget} onColorTarget={showPlay && !restricted && !readOnly ? target=>{
        editColor(target);
        if (target && !veilOpen) dialog("peek");
      } : undefined}
      initialPage={showPlay && turn==null && !jump && !restoreAnchor(anchorKey) ? live.initial : undefined}
      live={turn==null && page ? {headSeq:page.headSeq,phaseB1Status:latest?.phaseB1Status,
        phaseB2Status:latest?.phaseB2Status,scene:page.scene,working:page.scene?.working,turnSeq:page.scene?.turnSeq,
        parts:page.scene?.draft?.parts,thinking:page.scene?.thinking ?? page.thinking,
        activeTurn:page.scene?.activeTurn ?? null,recovery:page.scene?.recovery ?? page.recovery ?? null,
        refresh:live.refresh,revision:live.revision!,asOfTurnSeq:page.asOfTurnSeq,error:live.error}:undefined}
      onOpenStage={openStage} onOpenWiki={id=>go(home+"/world/wiki"+(id?"/"+enc(id):"")+atTurn)}/>;
  return <ShowrunnerGateContext.Provider value={showrunner}><div class={"studio shell"+(home?" in-story":"")+(seat?" seat-preview":"")+
    (turn!=null?" time-preview":"")+(showDock && !embedded?" docked":"")} data-voice={world.data?.surfaceVoice ?? "parchment"} data-mode={mode}>
    <header class="shell-bar">
      <div class="shell-place">
        {restricted ? <strong>{name}</strong> : <a title={name} href="#/worlds">{name} ▾</a>}
        {branch}{desktop && realities.button}
      </div>
      {home && <nav aria-label="Postures" class="shell-tabs">
        {postures.filter(tab=>!restricted || tab==="Play" || tab==="World").map(tab=>
          <a key={tab} aria-current={section===tab.toLowerCase()?"page":undefined} href={home+"/"+tab.toLowerCase()+(tab==="Workshop" ? "" : atTurn)}>
            {tab==="Play" && world.data?.defaultPostureMode==="book_showrun" ? "Manuscript" : tab}</a>)}
      </nav>}
      <div class="shell-end">
        {search}
        {home && <span class="shell-phase" title={phase}>{phase}</span>}
        {lens}
        <span class="shell-transport" role="status" data-state={status} title={connection} aria-label={connection}>
          <b aria-hidden="true">{glyph}</b><span>{connection}</span></span>
        <div class="shell-actions">{actions}</div>
        <button class="shell-menu" aria-label="Menu" onClick={()=>dialog("more")}>☰<span>Menu</span></button>
      </div>
    </header>
    {seat && <button class="shell-ribbon" onClick={exit}>Viewing Strictly As: {seat.name} · Truth-Blind · Esc to Exit</button>}
    {turn!=null && <button class="shell-ribbon time" onClick={returnLive}>As of Turn #{turn} · Read-Only · Return to Live Turn #{page?.asOfTurnSeq} ×</button>}
    <Receipts.Provider value={receipts.show}>
      <ReceiptPortal {...receipts}/>
      <ReadOnlyStory.Provider value={!!readOnly}>
      <div class="shell-content" ref={content} tabIndex={-1} key={readerEpoch}>
        {!pageReady ? gate : <>
          {!!live.error && (!showPlay || turn!=null) && <Panel {...live} home={home}/>}
          {play}
          {autoPov.error && showPlay && <Panel {...autoPov} home={home}/>}
          {people.error && showPlay && <Panel {...people} home={home}/>}
          {mounted==="world" && home && <div hidden={section!=="world"}>{params.has("omnibar") ?
            <SearchPage {...searchProps} at={numberParam(params.get("asOfStateSeq")) ?? at} params={params} key={behind}/> :
            <WorldRail backToPlay={()=>go(previousPlay?.route ?? home+"/play"+atTurn)} scope={scope} client={client} worldClient={stage} liveStore={liveStore} at={at!} turn={turn} latest={page!.asOfTurnSeq}
              refresh={live.refresh} live={returnLive} keyhole={seat?.name} readOnly={readOnly} params={params}
              sub={sub==="atlas"?"map":sub} focus={focus} specId={specId} recordId={recordId} enter={enter} jump={()=>dialog("search")} seat={()=>dialog("seats")}/>}</div>}
          {(section==="stage" || mounted==="stage" && !safeStage) && !restricted && (veilOpen || safeStage) && <div hidden={section!=="stage"}><StagePosture {...scope} client={stage}
            connection={connectionState.manager.current} ownerSessionId={session.sessionId} onRequestShowrunner={()=>dialog("peek")}
            subRoute={sub==="forensics"?"turns":sub} focusId={focus}
            onNavigate={(route,id)=>go(worldRoute(home,route,id)+atTurn)} onStepIntoSeat={enter}/></div>}
          {section==="workshop" && veilOpen && <div ref={fileRoot} class="wrap shell-page">
            <SculptingChat.Provider value={catalog && page?.rphSessionId ?
              {catalog,sessionId:page.rphSessionId,drafts} : undefined}>
              <WorkshopPosture {...scope} active modePreset={world.data?.defaultPostureMode} subRoute={sub} focusId={focus}/>
            </SculptingChat.Provider>
          </div>}
          {!restricted && <>
            {!root && <Home session={session}/>}
            {root==="start" && <FirstRunOnboarding onNavigate={go}/>}
            {root==="worlds" && <WorldLibrary onNavigate={go}/>}
            {system && home && systemPart==="upgrade" &&
              <a class="system-back" href={returnTo}>← Back to {name} · {label}</a>}
            {veilOpen && (root==="upgrade" || system && systemPart==="upgrade") ? <main class="wrap"><Upgrade/></main> :
              (system || root==="upgrade") && <SystemPosture returnTo={returnTo} client={veilOpen ? undefined : client} onReadingSaved={apply}
                veilOpen={veilOpen} onRequestShowrunner={()=>dialog("peek")} worldId={worldId || undefined} branchId={branchId || undefined}
                worldTitle={world.data?.title} branchLabel={label}
                section={root==="upgrade" || systemPart==="storage"?"database":systemPart || "settings"} onNavigate={to=>go(home && to===home+"/play" ? returnTo : home?to.replace("#/system",home+"/system"):to)} catalog={catalog}/>}
          </>}
          {fullAssistant && (catalog ? <AssistantDesk key={epoch} {...assistant} catalog={catalog} threadId={foreign ? undefined : thread}
            scope={new URLSearchParams(hash.split("?")[1]).get("scope")==="general"?"general":undefined}/> : <p role="status">Connecting…</p>)}
        </>}
      </div>
      </ReadOnlyStory.Provider>
      {showDock && !embedded && pageReady && companion}
    </Receipts.Provider>
    {modal==="realities" && home && turn==null && realities.drawer(close,()=>go(home+"/play"),!restricted)}
    {!restricted && <>
      {ready && !veilOpen && (needsPeek || modal==="peek" || modal==="confirm") &&
        <Dialog title="Switch to Showrunner?" close={keepDown}>
          <small>{modal==="confirm" ? "Step 2 of 2" : "Step 1 of 2"}</small>
          <p>{modal==="confirm" ? "Reveals hidden agendas, backstage company lanes, objective receipts, and future horizons you cannot un-read." :
            "Showrunner lets you see and edit the story beyond your character’s perspective."}</p>
          <div class="row">
            <button onClick={keepDown}>Keep Veil down</button>
            <button class="primary" onClick={()=>modal==="confirm" ?
              guard(()=>{veil.change(true);close();}) : dialog("confirm")}>
              {modal==="confirm" ? "Switch to Showrunner" : "Continue"}</button>
          </div>
        </Dialog>}
      {modal==="seats" && <Dialog title={veilOpen?"Step Into Seat":"Choose a character"} close={close} busy={switchingPov.busy}>
        {!veilOpen && povStatus}
        <input placeholder="Find a character" aria-label="Find a character" type="search" value={filter}
          onInput={e=>{find(e.currentTarget.value);castPages.reset();}}/>
        {!cast.data ? <Panel home={home} {...cast}/> : <>
          <div class="stack">{cast.data.items.map(a=><button onClick={()=>{
            if (veilOpen) enter(a.entityId,a.canonicalName);
            else selectPov(a.entityId);
          }}>{words(a.canonicalName,"Character")}</button>)}</div>
          {!cast.data.items.length && (filter ? <p>No matches</p> :
            <button onClick={()=>go(home+"/world/cast")}>Create Your Character</button>)}
          <PageButtons {...castPages} next={cast.data.nextCursor}/>
        </>}
      </Dialog>}
      {modal==="branches" && <Dialog title="Choose a branch" close={close}>{realities.manage}
        {!branches.data ? <Panel {...branches} home={home}/> :
          <div class="stack">{branches.data.items.filter(b=>["live","rehearsal"].includes(b.disposition)).map(b=>
            <button onClick={()=>go("#/w/"+enc(worldId)+"/b/"+enc(b.branchId.replace(worldId+":",""))+"/play")}>{b.label}</button>)}
            <PageButtons {...branchPage} next={branches.data.nextCursor}/></div>}</Dialog>}
    </>}
    {modal==="keys" && <Shortcuts close={close} restricted={restricted}/>}
    {(modal==="search" || modal==="find") && (pageReady ? <Omnibar key={epoch} {...searchProps}
      article={modal==="find" && sub==="wiki"} close={close}/> : <Dialog title="Search" close={close}>{gate}</Dialog>)}
    {modal==="more" && <Dialog title="Menu" drawer close={close}><div class="stack shell-utilities" onClick={e=>{
      const link=e.target instanceof Element && e.target.closest("a");
      if (link && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {e.preventDefault();go(link.hash);}
    }}>
      {actions}{search}{lens}
      {home && !restricted && <button onClick={()=>dialog("branches")}>Branches · {label}</button>}
      {realities.button || realities.manage}
      {home && !restricted && <a href={home+"/system/reading"}>Reading Comfort</a>}
      <button onClick={()=>dialog("keys")}>Keyboard shortcuts</button>
      <button onClick={signout}>Sign out</button>
    </div></Dialog>}
    {transition}
  </div></ShowrunnerGateContext.Provider>;
}

export function Studio() {
  useViewport();
  useTabCentering();
  const {registry,dialog}=useTransitionGuard();
  const [hash,change]=useState(path);
  const [root,token]=parts(hash);
  const auth=useRead(signal=>http.get<Session>("/auth/session",signal),[]);
  useEffect(()=>{
    const moved=()=>{
      const next=path();
      if (next===hash) return;
      let allowed=false;
      registry.guard(()=>{
        allowed=true;
        if (path()!==next) history.replaceState(null,"",next);
        change(next);
      });
      if (!allowed) history.replaceState(null,"",hash || "#/");
    };
    addEventListener("hashchange",moved);
    return ()=>removeEventListener("hashchange",moved);
  },[hash,registry]);
  function signedIn() { if (root==="signin") location.replace("#/");auth.refresh(); }
  async function signout() {
    const response=await fetch("/api/v1/auth/signout",{method:"POST",headers:{"x-rpe-csrf":auth.data!.csrfToken}});
    if (response.ok) {forgetVeil(auth.data!.sessionId);location.replace("#/signin");auth.refresh();}
  }
  if (root==="join" && token) return <div class="studio" data-voice="parchment" data-mode="light">
    <Invitation token={token} joined={auth.refresh}/></div>;
  if (auth.data) return <TransitionContext.Provider value={registry}>
    <Shell key={auth.data.sessionId} session={auth.data} hash={root==="signin"?"#/":hash} transition={dialog}
      signout={()=>registry.guard(()=>void signout())}/>
  </TransitionContext.Provider>;
  return <main class="studio shell-gate" data-voice="parchment" data-mode="light">
    {auth.error instanceof SignInRequired ? <SignIn done={signedIn}/> : <ReadStatus label="Studio" {...auth}/>}</main>;
}
