// API §§3.5, 12.1 and UX §§3.6, 6.7. Subscribe through the shell's existing host.
// Reads coalesce. A lost acknowledgement only permits a receipt lookup.
import { headers, mintClientOpId, type StudioTransport } from "../shell/transport";
import { GatewayError, SignInRequired, StudioError, studioFetch, studioJson } from "../workshop/http";
import { ActorEvents, EventWatermark } from "./watermark";
import type { CommandReceiptView, EventPage, HandBackReply, ShowrunnerLiveBoardView, LiveScope, LiveSnapshot, ObservableLiveTurnStore,
  TransportState, WaitingDecisionItem } from "./types";

const enc=encodeURIComponent;
const registry=new WeakMap<StudioTransport,Map<string,ObservableLiveTurnStore>>();
export function getLiveTurnStore(scope:LiveScope,connection:StudioTransport):ObservableLiveTurnStore {
  let stores=registry.get(connection);
  if (!stores) registry.set(connection,stores=new Map());
  const key=JSON.stringify([scope.worldId,scope.branchId,scope.veil]);
  const existing=stores.get(key);
  if (existing) return existing;
  const store=createStore(Object.freeze({...scope}),connection,()=>stores.delete(key));
  stores.set(key,store);
  return store;
}
export function clearLiveTurnStores(connection:StudioTransport) {
  for (const store of registry.get(connection)?.values() ?? []) store.clearAuthScopedState();
}

function createStore(scope:LiveScope,connection:StudioTransport,forget:()=>void):ObservableLiveTurnStore {
  const identity={...connection.identity(),down:scope.veil==="down"};
  let switching=identity.down!==connection.identity().down;
  const base="/api/v1/worlds/"+enc(scope.worldId)+"/branches/"+enc(scope.branchId);
  const storageKey=()=>"rpe.live.pending."+JSON.stringify([scope.worldId,scope.branchId,scope.veil,identity.seatId]);
  const controller=new AbortController(),{signal}=controller;
  const listeners=new Set<()=>void>(),answered=new Set<string>();
  const commands=new Map<string,CommandReceiptView>(),pending=new Map<string,CommandReceiptView>();
  let mark=new EventWatermark(),snapshot:LiveSnapshot["view"]|null=null;
  let sheet:AbortController|undefined,peek:ShowrunnerLiveBoardView|null=null,sheetError:unknown;
  let actors=new ActorEvents(),actorCursor:number|undefined,actorTake:string|undefined;
  let handing:Promise<HandBackReply>|undefined,cutoff:{take:string;reply:HandBackReply}|undefined;
  function resetActors() {
    actors=new ActorEvents();
    actorTake=actorCursor=undefined;
  }
  function closeSheet() {
    sheet?.abort();
    sheet=undefined;
    peek=null;
    sheetError=undefined;
    if (identity.down) resetActors();
  }
  let decisions:readonly WaitingDecisionItem[]=[],pin:string|null=null;
  let transport:TransportState="reconnecting",revision=0,error:unknown;
  let polling:boolean|undefined;
  let headStateSeq=0,headTurnSeq=0,flight:Promise<void>|undefined,dirty=false;
  let reattach:ReturnType<typeof setTimeout>|undefined,watchGeneration=0;
  let stopWatch:(()=>void)|undefined,poll:ReturnType<typeof setTimeout>|undefined;
  const publish=()=>{revision++;for (const listener of listeners) listener();};
  function persist() {
    if (switching) return;
    // Only operation IDs survive reload. Never serialize command text, labels or credentials.
    const ids=[...commands.values()].filter(c=>pending.has(c.opId) || c.status==="verify_status").map(c=>c.opId);
    try {
      if (ids.length) sessionStorage.setItem(storageKey(),JSON.stringify(ids));
      else sessionStorage.removeItem(storageKey());
    } catch (cause) { console.warn("Unable to retain pending operation IDs",cause); }
  }
  function restorePending() {
    try {
      const ids:unknown=JSON.parse(sessionStorage.getItem(storageKey()) ?? "[]");
      if (Array.isArray(ids)) for (const opId of ids) if (typeof opId==="string" && /^[a-f0-9-]{36}$/i.test(opId))
        commands.set(opId,{opId,status:"verify_status",targetLabel:"",updatedAtMs:Date.now()});
    } catch (cause) { console.warn("Unable to read pending operation IDs",cause); }
  }
  if (!switching) restorePending();
  function clearSeatView() {
    closeSheet();resetActors();handing=cutoff=undefined;
    snapshot=null;
    decisions=[];
    commands.clear();pending.clear();answered.clear();
    mark=new EventWatermark();
  }
  function uncertain() {
    for (const [id,receipt] of commands)
      if (pending.has(id) || receipt.status==="waiting_to_send" || receipt.status==="held_at_seat")
        commands.set(id,{...receipt,status:"verify_status"});
    persist();
    publish();
  }
  function receipt(value:CommandReceiptView,save=true) {
    const old=commands.get(value.opId);
    if (old && !pending.has(value.opId) && old.status!=="verify_status" && old.updatedAtMs>value.updatedAtMs) return;
    if (identity.down) value={...value,targetLabel:""};
    commands.set(value.opId,value.status==="needs_check" ? {...value,status:"verify_status"} : value);
    if (save) persist();
  }
  async function read<T>(path:string,method="GET",body?:object,signal=controller.signal):Promise<T> {
    signal.throwIfAborted();
    const response=await studioFetch(base+path,{method,headers:headers({...connection.identity(),down:scope.veil==="down"}),signal,cache:"no-store",
      body:body && JSON.stringify(body)});
    if (response.status===401 || response.status===403) {
      if (response.status===401) clearLiveTurnStores(connection);
      else if (!path.includes("peek=true")) store.clearAuthScopedState();
      else {peek=null;resetActors();}
      throw new SignInRequired();
    }
    const data=await studioJson<T>(response,signal);
    signal.throwIfAborted();
    return data;
  }
  function apply(data:LiveSnapshot & {pollActive?:boolean},gap=false) {
    if (data.view.veil!==scope.veil) throw new Error("The server returned a different viewing mode.");
    const before=snapshot?.veil==="showrunner" ? snapshot.runEnvelope?.takeId : undefined;
    const after=data.view.veil==="showrunner" ? data.view.runEnvelope?.takeId : undefined;
    const stage=(v:LiveSnapshot["view"])=>v.veil==="down" ? v.settlementStatus : v.settlement.stage;
    const transition=before!==after || polling!==data.pollActive || !!snapshot && stage(snapshot)!==stage(data.view);
    const advanced=data.headStateSeq>headStateSeq || data.headTurnSeq>headTurnSeq;
    if (!advanced && !transition && data.headStateSeq<headStateSeq) return;
    // Release detaches the run envelope while the same company is still
    // streaming settlement into the session's event ring.
    const settling=!after && data.view.veil==="showrunner" && data.view.settlement.stage!=="idle" && data.pollActive!==false;
    const finished=before!==after && !settling || data.pollActive===false || !after && stage(data.view)==="idle" &&
      (data.view.veil==="showrunner" || !data.view.canStop);
    // Events may land between the page and the snapshot. Drain them from the
    // ring instead of skipping a partial call when the same turn is running.
    const drain=!gap && !!snapshot && (settling || after && before===after) && mark.headEventSeq<data.headEventSeq;
    if (!mark.resync(drain ? mark.headEventSeq : data.headEventSeq,advanced || transition,finished)) return;
    if (drain) dirty=true;
    polling=data.pollActive;
    headStateSeq=Math.max(headStateSeq,data.headStateSeq);
    headTurnSeq=data.headTurnSeq;
    snapshot=data.view;
    if (snapshot.veil==="showrunner") bindActors(snapshot);
    if (snapshot.veil==="showrunner" && snapshot.commandReceipts) {
      for (const value of snapshot.commandReceipts) if (!pending.has(value.opId)) receipt(value,false);
      persist();
    }
    for (const id of answered) if (!snapshot.needsYouNow.some(i=>i.itemId===id)) answered.delete(id);
    decisions=snapshot.needsYouNow.filter(i=>!answered.has(i.itemId)).sort((a,b)=>a.createdAtMs-b.createdAtMs);
  }
  function bindActors(view:ShowrunnerLiveBoardView) {
    const run=view.runEnvelope;
    const take=run && JSON.stringify([run.turnSeq,run.pathEpoch,run.takeId]);
    if (take && take!==actorTake) {
      resetActors();
      actorTake=take;
      actorCursor=0;
    }
    if (!take && view.settlement.stage==="idle" && !sheet) resetActors();
    actors.bind(view.seats);
  }
  // An open sheet is the sole owner of the extra down-lens projection.
  // Never put it in snapshot, the decision queue, receipts or session storage.
  async function readActors() {
    const lease=sheet;
    if (identity.down) {
      if (!lease) return;
      const data=await read<LiveSnapshot>("/live?peek=true","GET",undefined,lease.signal);
      if (sheet!==lease) return;
      if (data.view.veil!=="showrunner") throw Error("Live details are unavailable for this viewer.");
      peek=data.view;
      bindActors(peek);
    }
    const source=actors;
    if (lease && identity.down && !document.hidden) publish();
    while (actorCursor!=null && !document.hidden && listeners.size) {
      const after=actorCursor;
      const page=await read<EventPage>("/live/events?afterEventSeq="+after+"&limit=200"+(identity.down?"&peek=true":""),
        "GET",undefined,identity.down ? lease!.signal : signal);
      if (source!==actors || identity.down && lease!==sheet) return;
      source.gap ||= page.gapDetected;
      source.append(page.actorEvents ?? []);
      const last=page.events.at(-1)?.eventSeq;
      const next=last ?? page.headEventSeq;
      if (next<=after || next>=page.headEventSeq || !identity.down && next>=mark.headEventSeq) {
        actorCursor=identity.down ? Math.max(after,next) : undefined;
        break;
      }
      actorCursor=next;
      publish();
    }
  }
  // A late POV binding replaces the watermark while the store stays mounted.
  // Don't apply a page or snapshot requested for the previous seat.
  async function catchUp(start:EventWatermark) {
    let gap=false,emptyHead:number|undefined;
    if (snapshot && !(identity.down && sheet)) {
      const page=await read<EventPage>("/live/events?afterEventSeq="+mark.headEventSeq+"&limit=200");
      if (start!==mark) return;
      gap=page.gapDetected;
      if (!identity.down && actorCursor==null) {
        actors.gap ||= gap;
        actors.append(page.actorEvents ?? []);
      }
      if (!page.events.length) emptyHead=page.headEventSeq;
      let structural=gap;
      if (!structural) for (const event of page.events) {
        const result=mark.accept(event);
        if (result==="gap") {gap=true;structural=true;break;}
        if (result==="duplicate") continue;
        if (event.receipt) receipt(event.receipt);
        if (event.kind!=="delta") structural=true;
      }
      if (!structural && page.events.length && mark.headEventSeq===page.headEventSeq && !dirty) return;
    }
    const data=await read<LiveSnapshot>("/live");
    if (start!==mark) return;
    // A closed worker may have advanced the durable head without leaving a ring.
    apply(data,gap || emptyHead!==undefined && emptyHead>mark.headEventSeq && emptyHead>=data.headEventSeq);
  }
  function schedule() {
    clearTimeout(poll);
    if (!listeners.size || signal.aborted || document.hidden) return;
    const active=snapshot?.veil==="showrunner" ? snapshot.runEnvelope || snapshot.settlement.stage!=="idle"
      : snapshot?.settlementStatus==="updating";
    if ((polling ?? active) || sheet && peek?.runEnvelope || error || sheetError && sheet) poll=setTimeout(refresh,error || sheetError ? 5000 : 1500);
  }
  function refresh():Promise<void> {
    if (switching || signal.aborted || document.hidden) return Promise.resolve();
    if (flight) {dirty=true;return flight;}
    clearTimeout(poll);
    flight=(async()=>{
      do {
        dirty=false;
        const start=mark;
        try {
          await catchUp(start);
          if (start!==mark) continue;
          error=undefined;
          if (sheet || !identity.down && actorCursor!=null) {
            const lease=sheet;
            try {
              await readActors();
              if (lease===sheet) sheetError=undefined;
            } catch (cause) {
              if (signal.aborted) return;
              if (lease===sheet && start===mark) sheetError=cause;
            }
          }
        } catch (cause) {
          if (signal.aborted) return;
          if (start!==mark) continue;
          error=cause;
          if (cause instanceof GatewayError) uncertain();
          break;
        }
        publish();
      } while (dirty && !signal.aborted && !document.hidden);
    })().finally(()=>{flight=undefined;schedule();if (error && !signal.aborted) publish();});
    return flight;
  }
  function detach() {
    watchGeneration++;
    clearTimeout(reattach);
    reattach=undefined;
    stopWatch?.();
    stopWatch=undefined;
  }
  function attach() {
    if (switching || signal.aborted || stopWatch || !listeners.size) return;
    const generation=++watchGeneration;
    stopWatch=connection.watch(scope.worldId,scope.branchId,()=>{
      if (generation!==watchGeneration) return;
      const current=connection.status();
      if (current==="Relay" || current==="Direct") transport=current==="Relay" ? "relay_fallback" : "direct_ws";
      void refresh();
    },cause=>{
      if (generation!==watchGeneration) return;
      detach();
      disconnect(cause);
      reattach=setTimeout(attach,2500);
    });
  }
  function disconnect(cause:unknown) {
    if (signal.aborted) return;
    transport="reconnecting";
    error=cause;
    uncertain();
    schedule();
  }
  const unobserve=connection.observe(state=>{
    if (state==="identity") {
      const next=connection.identity();
      const sameSession=identity.csrfToken===next.csrfToken || (!identity.csrfToken && !!next.csrfToken);
      if (identity.down!==next.down || !sameSession) return store.clearAuthScopedState();
      identity.csrfToken=next.csrfToken;
      const seatChanged=identity.seatId!==next.seatId;
      if (seatChanged) {
        identity.seatId=next.seatId;
        clearSeatView();
      }
      switching=false;
      restorePending();
      if (listeners.size) {
        if (seatChanged) detach();
        attach();
        void refresh();
        if (seatChanged) publish();
      }
      return;
    }
    if (state==="close") return store.clearAuthScopedState();
    if (state==="drop") return uncertain();
    if (state==="wake") {if (listeners.size) {attach();void refresh();}return;}
    transport=state==="Direct" ? "direct_ws" : state==="Relay" ? "relay_fallback" : state==="Offline" ? "offline" : "reconnecting";
    if (transport==="offline" || transport==="reconnecting") uncertain();
    else {
      publish();
      if (listeners.size) void refresh();
    }
  });
  async function command<T>(path:string,input:object|undefined,method="POST",opId=mintClientOpId(),steer=false):Promise<T> {
    signal.throwIfAborted();
    if (pending.has(opId)) throw new Error("This command is already in flight.");
    const start=mark;
    const previous=commands.get(opId);
    const local:CommandReceiptView={opId,targetLabel:previous?.targetLabel ?? "",updatedAtMs:Date.now(),status:"waiting_to_send",kind:path};
    pending.set(opId,local);
    commands.set(opId,local);
    persist();
    publish();
    try {
      const keyed=method==="POST" && !path.startsWith("/live/outline-");
      const result=await read<T>(path,method,input && (keyed ? {...input,opId} : input));
      // Report the outcome to the caller without copying it into another seat's receipts.
      if (start!==mark) return result;
      if (steer) receipt(result as CommandReceiptView);
      else {
        const status=result && typeof result==="object" && "status" in result ? result.status : undefined;
        if (status==="preview" || input && "previewOnly" in input && input.previewOnly) commands.delete(opId);
        else commands.set(opId,{...local,status:result && typeof result==="object" && "ok" in result && result.ok===false || status==="target_changed" || status==="expired" ||
          status==="invalid_effort" ? "rejected" : "applied",updatedAtMs:Date.now()});
      }
      return result;
    } catch (cause) {
      if (start===mark && !signal.aborted) {
        if (cause instanceof StudioError && !(cause instanceof GatewayError)) {
          commands.set(opId,previous ?? {...local,status:"rejected"});
          if (String(cause.error.code)==="already_delivered") void verify(opId).catch(e=>{
            if (start===mark) {error=e;publish();}
          });
        } else commands.set(opId,{...local,status:"verify_status"});
      }
      throw cause;
    } finally {
      if (start===mark && !signal.aborted) {
        pending.delete(opId);
        persist();publish();void refresh();
      }
    }
  }
  async function verify(opId:string) {
    const start=mark;
    const value=await read<CommandReceiptView>("/live/receipts/"+enc(opId));
    if (value.opId!==opId) throw new Error("This receipt belongs to another command.");
    if (start!==mark) return value;
    receipt(value);
    publish();
    return value;
  }
  const store:ObservableLiveTurnStore={
    scope,locallyAnsweredIds:answered,commandReceipts:commands,
    get transportState(){return transport;},get headEventSeq(){return mark.headEventSeq;},
    get headStateSeq(){return headStateSeq;},get headTurnSeq(){return headTurnSeq;},
    get snapshot(){return snapshot;},get needsYouNow(){return decisions;},get pendingAnswerPin(){return pin;},
    get columnFollow(){return mark.columns;},get streams(){return mark.streams;},
    get error(){return error;},get revision(){return revision;},
    subscribe(listener) {
      signal.throwIfAborted();
      listeners.add(listener);
      attach();
      return ()=>{
        listeners.delete(listener);
        if (!listeners.size) {clearTimeout(poll);detach();}
      };
    },
    refresh,
    setColumnFrozen(id,anchorItemId) {
      Object.assign(mark.column(id),{followMode:"user_frozen",anchorItemId});
      publish();
    },
    returnColumnLive(id) {
      Object.assign(mark.column(id),{followMode:"live_following",anchorItemId:null,unreadCount:0});
      publish();
    },
    get sheetBoard(){return snapshot?.veil==="showrunner" ? snapshot : peek;},
    get sheetError(){return sheetError;},
    get actorEvents(){return actors;},
    openLiveSheet() {
      signal.throwIfAborted();
      closeSheet();
      const lease=sheet=new AbortController();
      void refresh();
      return ()=>{if (lease===sheet) closeSheet();};
    },
    get handBackPending(){return !!handing;},
    handBack() {
      const run=store.sheetBoard?.runEnvelope;
      if (!run) return Promise.reject(Error("There is no active turn."));
      if (handing) return handing;
      if (cutoff?.take===run.takeId) return Promise.resolve(cutoff.reply);
      const start=mark;
      const task=command<HandBackReply>("/live/hand-back"+(identity.down ? "?peek=true" : ""),{turnSeq:run.turnSeq,takeId:run.takeId}).then(reply=>{
        if (start===mark && reply.ok && reply.state!=="stale_target") cutoff={take:run.takeId,reply};
        return reply;
      }).finally(()=>{if (task===handing) {handing=undefined;publish();}});
      handing=task;
      publish();
      return task;
    },
    sendSteer:input=>command("/live/steers"+(peek?"?peek=true":""),{...input,observedEventSeq:mark.headEventSeq},"POST",mintClientOpId(),true),
    editSteer:(id,text)=>command("/live/steers/"+enc(id),{text},"PATCH",id,true),
    withdrawSteer:id=>command("/live/steers/"+enc(id),undefined,"DELETE",id,true),
    wakeSteerNow:id=>command("/live/steers/"+enc(id)+"/wake",undefined,"POST",id,true),
    verifyReceipt:verify,
    changeHold:input=>command("/live/holds",input),
    requestStop:input=>command("/live/stop",input),
    hotSwapModel:input=>command("/live/hotswap",input),
    async resolveNeedsYouNow(id,input) {
      const start=mark;
      const item=decisions.find(i=>i.itemId===id);
      if (pin || !item || item.runId!==input.runId || item.callId!==input.callId || item.seatId!==input.seatId ||
        item.revision!==input.expectedRevision || item.digest!==input.digest) throw new Error("This decision changed. Refresh the queue.");
      pin=id;
      publish();
      try {
        const result=await command<Awaited<ReturnType<ObservableLiveTurnStore["resolveNeedsYouNow"]>>>(
          "/needs-you-now/"+enc(id)+"/resolve",input);
        if (start===mark && (result.status==="resolved" || result.status==="already_answered")) answered.add(id);
        return result;
      } catch (cause) {
        if (start===mark && cause instanceof StudioError && String(cause.error.code)==="already_answered") answered.add(id);
        throw cause;
      } finally {
        pin=null;
        decisions=decisions.filter(i=>!answered.has(i.itemId));
        publish();
      }
    },
    toggleOutlineHold:(armed,turnSeq)=>command("/live/outline-hold",{
      armed,turnSeq:turnSeq ?? (snapshot?.veil==="showrunner" ? snapshot.runEnvelope?.turnSeq : undefined),
    }),
    amendOutline:input=>command("/live/outline-amend",input),
    clearAuthScopedState() {
      controller.abort();
      clearTimeout(poll);
      detach();
      unobserve();
      forget();
      clearSeatView();
      persist();
      headStateSeq=headTurnSeq=0;
      pin=null;
      error=undefined;
      transport="offline";
      publish();
      listeners.clear();
    },
  };
  return store;
}
