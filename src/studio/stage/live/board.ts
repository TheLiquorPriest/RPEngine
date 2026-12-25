// UX §§3.5–3.6, 6.7 and API §§3.5, 12.1. UI state stays within one authenticated lens.
// Only the shared store submits commands or consumes event watermarks.
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { LiveSeat, ObservableLiveTurnStore, ShowrunnerLiveBoardView } from "../../live-store";
import { explain, GatewayError, StudioError } from "../../workshop/http";
import { human } from "../state";

export type Board = ShowrunnerLiveBoardView;
export type Store = ObservableLiveTurnStore;
export type Lane = Board["lanes"][number];
export type Focus = {kind:"seat"|"lane"; id:string};
export type Target = {scope:"seat"|"lane"|"run_all"; targetId?:string; expectedExecutionRev?:string;
  turnSeq:number; takeId?:string; pathEpoch?:number; label:string};
export type Desk = {store:Store; view:Board; memory:string; sessionId?:string};
export const ended = (s:LiveSeat) => s.status==="done" || s.status==="stopped";
export const seatName = (s:LiveSeat) => s.seatId==="stage-director" ? "Stage Director" :
  s.seatId==="lead" ? "Author" : human(s.seatDisplayName,"Company member");
export function nameOf(view:Board,id:string) {
  const seat=view.seats.find(s=>s.seatId===id);
  return seat ? seatName(seat) : "Other participant";
}
export function laneHeld(view:Board,laneId:string) {
  return view.holds.roomHeldIds.includes("lane-"+laneId+(laneId==="cast" ? "-"+view.runEnvelope?.takeId : ""));
}
export function target(view:Board,focus?:Focus):Target|undefined {
  const run=view.runEnvelope;
  if (!run) {
    const seq=view.settlement.settlingTurnSeq;
    if (!focus && seq!=null && view.settlement.stage!=="idle")
      return {scope:"run_all",turnSeq:seq,label:"Settlement for Turn #"+seq};
    return;
  }
  const {takeId,turnSeq,pathEpoch}=run;
  const common={takeId,turnSeq,pathEpoch};
  if (!focus) return {...common,scope:"run_all",label:"Turn #"+turnSeq,expectedExecutionRev:run.executionRev};
  if (focus.kind==="lane") {
    const lane=view.lanes.find(l=>l.laneId===focus.id);
    if (lane?.executionRev && view.seats.some(s=>lane.seatIds.includes(s.seatId) && !ended(s)))
      return {...common,scope:"lane",targetId:focus.id,expectedExecutionRev:lane.executionRev,label:human(lane.label)};
  } else {
    const seat=view.seats.find(s=>s.seatId===focus.id);
    if (seat && !ended(seat) && seat.executionRev)
      return {...common,scope:"seat",targetId:focus.id,expectedExecutionRev:seat.executionRev,label:seatName(seat)};
  }
}
export function matches(store:Store,pin:Target) {
  const view=store.snapshot;
  if (view?.veil!=="showrunner") return false;
  const fresh=target(view,pin.scope==="run_all" ? undefined : {kind:pin.scope,id:pin.targetId!});
  return fresh?.turnSeq===pin.turnSeq && fresh.takeId===pin.takeId && fresh.pathEpoch===pin.pathEpoch &&
    fresh.expectedExecutionRev===pin.expectedExecutionRev;
}
// Keep free-form text intact while suppressing automatically embedded keys.
export function prose(value:string) {
  return value.replace(/(?:\b(?:character|ensemble|actor|session|seat):)?[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|\b[a-f0-9]{64}\b/gi,"[reference]");
}
export const changed="Target changed — review updated state";
export function problem(error:unknown) {
  if (error instanceof GatewayError) return "Connection interrupted. Check the receipt before doing anything else.";
  if (error instanceof StudioError) {
    switch (String(error.error.code)) {
      case "already_answered": return "Already answered — refreshing queue";
      case "already_delivered": return "Already delivered to the model. The message can no longer be changed.";
      case "target_changed": return changed;
      case "outline_free_workflow": return "This workflow runs without an outline.";
    }
  }
  return human(explain(error),"Refresh the current view and check the result.");
}

// Never store session tokens, command payloads or server snapshots. Drafts and
// view preferences are tab-local, indexed by the public owner session ID.
export function recall<T>(key:string,initial:T):T {
  try {
    const raw=sessionStorage.getItem(key);
    if (raw!==null) return JSON.parse(raw) as T;
  } catch (error) { console.warn("Stage could not restore a view preference.",error); }
  return initial;
}
export function retain(key:string,value:unknown) {
  try {
    if (value===undefined) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key,JSON.stringify(value));
  } catch (error) { console.warn("Stage could not retain this draft or selection.",error); }
}
export function useRetained<T>(key:string,initial:T):[T,(value:T)=>void] {
  const restored=useMemo(()=>({key,value:recall(key,initial)}),[key]);
  const [entry,set]=useState(restored);
  const value=entry.key===key ? entry.value : restored.value;
  return [value,next=>{ retain(key,next); set({key,value:next}); }];
}
export function clearScope(prefix:string) {
  try {
    for (const key of Object.keys(sessionStorage)) if (key.startsWith(prefix)) sessionStorage.removeItem(key);
  } catch (error) { console.warn("Stage could not clear stored view preferences.",error); }
}
export function useCommand() {
  const running=useRef(false);
  const mounted=useRef(true);
  const [busy,setBusy]=useState(false),[note,report]=useState("");
  useLayoutEffect(()=>()=>{mounted.current=false;},[]);
  async function run(action:()=>Promise<string|void>) {
    if (running.current) return;
    running.current=true;
    setBusy(true);
    report("");
    try {
      const result=await action();
      if (result && mounted.current) report(result);
    } catch (error) {
      if (mounted.current) report(problem(error));
    } finally {
      running.current=false;
      if (mounted.current) setBusy(false);
    }
  }
  return {busy,run,note,report};
}
