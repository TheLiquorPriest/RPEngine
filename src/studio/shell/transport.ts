// CORE §§1, 10, 12, API §12.1 and UX §3.5. RPH owns the catalog,
// reconnect schedule and protocol. A road carries ordered binary messages.
import { connectRphDaemon, type CatalogClient, type Link } from "rp-harness/client";
export type Transport = "Direct" | "Relay" | "Reconnecting…" | "Offline";
export interface Identity { csrfToken:string; down:boolean; seatId?:string }
export function headers(identity:Identity) {
  return { "x-rpe-csrf":identity.csrfToken, "content-type":"application/json",
    "x-rpe-veil":identity.down ? "down" : "open",
    ...identity.seatId && identity.down && {"X-Rpe-Step-Into-Seat":identity.seatId} };
}
type Segment = string | {data:string;more:boolean};
function encode(frame:Uint8Array) {
  let text="";
  for (let i=0;i<frame.length;i+=8192) text+=String.fromCharCode(...frame.subarray(i,i+8192));
  return btoa(text);
}
function link(identity:Identity,connected:(route:Transport)=>void):Link & { wake():void } {
  const controller=new AbortController(), {signal}=controller;
  const id=crypto.randomUUID(), pending:Uint8Array[]=[], early:Uint8Array[]=[];
  let receive:((message:Uint8Array)=>void)|undefined, finish:(()=>void)|undefined;
  let socket:WebSocket|undefined, road:"direct"|"relay"|undefined, opening=false, polling=false;
  let queued=0, partial="", timer:ReturnType<typeof setTimeout>|undefined, tail=Promise.resolve();
  function deliver(bytes:Uint8Array) {
    if (!signal.aborted) receive ? receive(bytes) : early.push(bytes);
  }
  async function exchange(op:string,frames?:Segment[]) {
    const response=await fetch("/api/v1/rph/chord",{method:"POST",headers:headers(identity),
      signal:op==="close" ? undefined : signal,keepalive:op==="close",cache:"no-store",
      body:JSON.stringify({op,linkId:id,frames})});
    if (!response.ok) throw Error("Relay unavailable");
    return await response.json() as {frames:Segment[];pending:boolean};
  }
  function close() {
    if (signal.aborted) return;
    clearTimeout(timer);
    controller.abort();
    socket?.close();
    if (road==="relay" || opening) void exchange("close").catch(()=>undefined);
    pending.length=early.length=0;
    finish?.();
  }
  function wake() {
    if (polling || document.hidden || road!=="relay" || signal.aborted) return;
    clearTimeout(timer);
    polling=true;
    void exchange("poll").then(({frames,pending})=>{
      for (const chunk of frames) {
        partial+=atob(typeof chunk==="string"?chunk:chunk.data);
        if (partial.length>4194304) throw Error("Relay frame too long");
        if (typeof chunk==="string" || !chunk.more) {
          deliver(Uint8Array.from(partial,c=>c.charCodeAt(0)));
          partial="";
        }
      }
      polling=false;
      if (!signal.aborted) timer=setTimeout(wake,pending ? 0 : frames.length ? 40 : 400);
    }).catch(close);
  }
  function send(bytes:Uint8Array) {
    if (signal.aborted) return;
    if (road==="direct") { socket!.send(bytes.slice()); return; }
    queued+=bytes.length;
    if (queued>4194304) return close();
    if (!road) { pending.push(bytes);return; }
    tail=tail.then(async ()=>{
      const size=128*1024;
      for (let i=0;i<bytes.length;i+=size) {
        const data=encode(bytes.subarray(i,i+size));
        await exchange("send",[i+size<bytes.length?{data,more:true}:data]);
      }
      queued-=bytes.length;
      wake();
    }).catch(close);
  }
  function ready(via:"direct"|"relay") {
    if (signal.aborted) return;
    clearTimeout(timer);
    road=via;
    connected(via==="direct"?"Direct":"Relay");
    queued=0;
    for (const frame of pending.splice(0)) send(frame);
    wake();
  }
  function fallback() {
    if (signal.aborted || opening || road) return;
    opening=true;
    socket?.close();
    void exchange("open").then(()=>ready("relay")).catch(close);
  }
  timer=setTimeout(fallback,1200);
  try {
    const url=new URL("/api/v1/rph/chord-ws",location.href);
    url.protocol=location.protocol==="https:"?"wss:":"ws:";
    const protocols=["rpe.chord"];
    if (identity.down) protocols.push("rpe.down");
    if (identity.down && identity.seatId) protocols.push("rpe.seat."+btoa(identity.seatId)
      .replaceAll("+","-").replaceAll("/","_").replace(/=+$/,""));
    socket=new WebSocket(url,protocols);
    socket.binaryType="arraybuffer";
    socket.onopen=()=>{ if (!opening) ready("direct"); };
    socket.onmessage=e=>{ if (road==="direct") deliver(new Uint8Array(e.data)); };
    socket.onclose=socket.onerror=()=>road==="direct"?close():fallback();
  } catch { fallback(); }
  return {send,wake,close,
    onMessage(fn) { if (!signal.aborted) { receive=fn;for(const frame of early.splice(0)) fn(frame); } },
    onClose(fn) { if (signal.aborted) fn();else finish=fn; },
  };
}

export function transport(initial:Identity,show:(state:Transport)=>void) {
  let current=initial,road:ReturnType<typeof link>|undefined,via:Transport="Reconnecting…";
  const controller=new AbortController(), {signal}=controller;
  let client:CatalogClient|undefined,detach:(()=>void)|undefined,grace:ReturnType<typeof setTimeout>|undefined;
  function cancel() { clearTimeout(grace);grace=undefined; }
  function update() {
    if (signal.aborted || document.hidden) return;
    if (navigator.onLine && client?.getSnapshot().status==="live") {
      cancel();
      show(via);
    } else if (!grace) grace=setTimeout(()=>{
      grace=undefined;
      if (!document.hidden && !signal.aborted) show(navigator.onLine?"Reconnecting…":"Offline");
    },2500);
  }
  let probe:AbortController|undefined,deadline:ReturnType<typeof setTimeout>|undefined;
  function foreground() {
    cancel();
    clearTimeout(deadline);
    probe?.abort();
    if (document.hidden) return;
    road?.wake();
    const attempt=probe=new AbortController();
    deadline=setTimeout(()=>{
      if (signal.aborted || document.hidden || attempt.signal.aborted) return;
      attempt.abort();
      show("Offline");
      road?.close();
    },2500);
    void fetch("/api/v1/status",{signal:attempt.signal,cache:"no-store",headers:headers(current)})
      .then(async response=>response.ok && (await response.json()).ready)
      .then(ready=>{
        if (!ready || attempt.signal.aborted) return;
        clearTimeout(deadline);
        update();
      },()=>{ /* The grace timer owns the warning and transport recovery. */ });
  }
  document.addEventListener("visibilitychange",foreground,{signal});
  for (const name of ["pageshow","online","offline"]) window.addEventListener(name,foreground,{signal});
  const opened=connectRphDaemon({signal,openLink:()=>road=link(current,state=>{via=state;update();})})
    .then(c=>{
      client=c;
      if (!signal.aborted) { detach=c.subscribe(update);update(); }
      return c;
    });
  return {opened,
    identify(next:Identity) {
      const changed=current.down!==next.down || current.seatId!==next.seatId || current.csrfToken!==next.csrfToken;
      current=next;
      if (changed) road?.close();
    },
    async close() {
      cancel();
      clearTimeout(deadline);
      probe?.abort();
      detach?.();
      controller.abort();
      road?.close();
      const client=await opened.catch(()=>undefined);
      if (client) await client.close();
    },
  };
}
