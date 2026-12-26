// API 1.4 and UX 3.5, 10.1. Bind reads, mutations and failures to the same lens.
import { createContext } from "preact";
import { useContext, useLayoutEffect, useState } from "preact/hooks";
import { SignInRequired, StudioError, explain, studioFetch, studioJson } from "../workshop/http";
import { ReadStatus } from "../workshop/state";
import { headers, type StudioTransport, type Identity } from "./transport";

export interface ShowrunnerGate {
  veilOpen: boolean;
  requestShowrunner(): void;
  connection?: StudioTransport;
}
export const ShowrunnerGateContext=createContext<ShowrunnerGate | undefined>(undefined);
export function useShowrunnerGate(): ShowrunnerGate {
  const gate=useContext(ShowrunnerGateContext);
  if (!gate) throw Error("Showrunner controls require the Studio shell.");
  return gate;
}

export const readingPath="/settings/values?keys="+["font","size","leading","measure","ink","dialogueVoice","diegeticCards","mode","portraits","displayStyles"]
  .map(key=>"ui.reading."+key).concat("ui.presentationRules").join(",");

export function requests(identity:Identity,readOnly=false) {
  async function request<T>(path:string,signal?:AbortSignal,seat?:string,body?:object,method="GET"):Promise<T> {
    const who=seat && !identity.down ? {...identity,down:true,seatId:seat} : identity;
    const response=await studioFetch("/api/v1"+path,{signal,headers:headers(who),credentials:"same-origin",method,cache:"no-store",
      body:body && JSON.stringify(body)});
    if (response.status===401) throw new SignInRequired();
    if (response.status===403) throw new PermissionDenied();
    if (response.status===404) throw new Unavailable();
    const result=await studioJson<T>(response,signal);
    if (path.startsWith("/assistant/threads")) {
      const envelope=result as {items?:{createdUnderVeil?:string}[];createdUnderVeil?:string};
      const expected=who.down ? "down" : "showrunner";
      if ((envelope.items ?? [envelope]).some(row=>row.createdUnderVeil!==expected)) throw new PermissionDenied();
    }
    return result;
  }
  return {
    get:<T,>(path:string,signal?:AbortSignal,seat?:string)=>request<T>(path,signal,seat),
    write<T>(path:string,body:object,signal?:AbortSignal,method="POST") {
      if (readOnly && !path.endsWith("/search") && !path.endsWith("/omnibar")) return Promise.reject<T>(new PermissionDenied());
      return request<T>(path,signal,undefined,body,method);
    },
  };
}
export type Client=ReturnType<typeof requests>;
export class Unavailable extends StudioError {
  constructor() {super({code:"not_found",message:"We couldn’t find that record."});}
}
export class PermissionDenied extends StudioError {
  constructor() {super({code:"seat_forbidden",message:"Permission required. Return to an allowed view."});}
}

export function Panel({error,refresh,home,missing,seat,turn,latest,keyhole,create,live}:{
  error?:unknown;refresh():void;home:string;missing?:boolean;seat?:()=>void;turn?:number;latest?:number;
  keyhole?:string;create?:()=>void;live?:()=>void;
}) {
  if (error instanceof SignInRequired || error instanceof PermissionDenied)
    return <div class="callout" role="alert"><h3>Permission or sign-in required</h3>
      {error instanceof SignInRequired ? <button onClick={()=>location.reload()}>Sign in</button> :
        <a href={home+"/play"}>Return to allowed view</a>}</div>;
  if (error && !(error instanceof Unavailable && missing))
    return <div class="callout" role="alert"><h3>Couldn’t load view</h3><button onClick={refresh}>Retry</button>
      <details><summary>Technical Details</summary>{explain(error)}</details></div>;
  if (seat) return <div class="callout"><h3>No character bound</h3><button onClick={seat}>Choose a character</button></div>;
  if (!missing) return <ReadStatus label="Your view" refresh={refresh}/>;
  if (keyhole) return <div class="callout">Not yet known by {keyhole}</div>;
  if (turn!=null) return <div class="callout"><h3>Did not exist yet at Turn #{turn}</h3>
    <button onClick={live}>Return to Live Turn #{latest}</button></div>;
  return <div class="callout"><h3>No active records yet</h3>
    {create ? <button onClick={create}>Create or import</button> : <a class="shell-explore" href={home+"/world"}>Explore World</a>}</div>;
}

function saved(key:string) {
  try { return localStorage.getItem(key); } catch { return null; }
}
export function useVeil(sessionId:string,home:string,defaultOpen:boolean) {
  const key="studio:veil:"+sessionId+":"+home;
  const [choice,set]=useState<{key:string;open:boolean}>();
  const stored=saved(key);
  const open=choice?.key===key ? choice.open : stored===null ? defaultOpen : stored==="open";
  useLayoutEffect(()=>{
    const sync=(e:StorageEvent)=>{
      if (!e.key || e.key===key) set({key,open:e.newValue==="open"});
    };
    addEventListener("storage",sync);
    return ()=>removeEventListener("storage",sync);
  },[key]);
  return {open,change(next:boolean){
    set({key,open:next});
    try {localStorage.setItem(key,next?"open":"down");} catch { /* Private mode retains this tab's choice. */ }
  }};
}
export function forgetVeil(sessionId:string) {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith("studio:veil:"+sessionId+":")) localStorage.removeItem(key);
  } catch { /* Storage is unavailable in this tab. */ }
}
