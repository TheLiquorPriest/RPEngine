// CONTRACT §8.8 and UX §6.7. A call is one row across all of its deltas and terminal updates.
import type { ColumnFollow, LiveBoardStreamEvent, LiveSeat, RphActorStreamEvent } from "./types";

export class EventWatermark {
  headEventSeq=0;
  readonly streams=new Map<string,string>();
  readonly columns=new Map<string,ColumnFollow>();
  private readonly tails=new Map<string,string>();
  private readonly calls=new Map<string,string>();
  column(id:string) {
    let state=this.columns.get(id);
    if (!state) {
      state={followMode:"live_following",anchorItemId:null,unreadCount:0,seenSourceSeq:new Map()};
      this.columns.set(id,state);
    }
    return state;
  }
  resync(seq:number,advanced=false,finished=false) {
    if (!Number.isSafeInteger(seq) || seq<0 || (seq<this.headEventSeq && !advanced)) return false;
    if (finished || seq>this.headEventSeq) {
      this.tails.clear();
      this.streams.clear();
      this.calls.clear();
      this.headEventSeq=Math.max(this.headEventSeq,seq);
    }
    return true;
  }
  accept(e:LiveBoardStreamEvent) {
    if (!Number.isSafeInteger(e.eventSeq)) return "gap";
    if (e.eventSeq<=this.headEventSeq) return "duplicate";
    if (e.eventSeq!==this.headEventSeq+1 || !Number.isSafeInteger(e.sourceSeq)) return "gap";
    const columnId=e.columnId ?? e.sourceId;
    const column=this.column(columnId);
    const key=JSON.stringify([e.sourceId,e.callId]);
    const previous=column.seenSourceSeq.get(e.sourceId) ?? -1;
    const terminal=e.kind==="call_state" && ["completed","aborted","ended","failed","call_ended","call_failed"].includes(e.status ?? "");
    let body="",tail="";
    if (e.kind==="delta" && e.deltaText) {
      body=(this.tails.get(key) ?? "")+e.deltaText;
      const last=body.charCodeAt(body.length-1);
      if (last>=0xd800 && last<=0xdbff) {
        tail=body.slice(-1);
        body=body.slice(0,-1);
      }
      if (!body.isWellFormed()) return "gap";
    }
    if (terminal && this.tails.has(key)) return "gap";
    if (e.kind!=="structural" && e.callId) {
      if (e.sourceSeq>previous && !terminal && !this.calls.has(key) && column.followMode==="user_frozen")
        column.unreadCount++;
      this.calls.set(key,columnId);
      if (this.calls.size>2048) {
        const oldest=this.calls.keys().next().value!;
        this.calls.delete(oldest);
        this.tails.delete(oldest);
        this.streams.delete(oldest);
      }
    }
    if (e.sourceSeq>previous) column.seenSourceSeq.set(e.sourceId,e.sourceSeq);
    if (e.kind==="delta" && e.deltaText) {
      if (tail) this.tails.set(key,tail);
      else this.tails.delete(key);
      if (body) this.streams.set(key,(this.streams.get(key) ?? "")+body);
    }
    this.headEventSeq=e.eventSeq;
    return "accepted";
  }
}

// UX §13.5. Fold the arriving page once. Preserve tool arguments alongside
// results and thought boundaries even when a tool interrupts the text.
type EventOf<K extends string>=Extract<RphActorStreamEvent,{kind:K}>;
export type ActorRow={key:string;seq:number} & (
  | {kind:"thought";text:string;durationMs?:number}
  | {kind:"output";text:string}
  | {kind:"tool";name:string;args?:string;result?:EventOf<"tool_result">}
  | EventOf<"room_message"|"error">
);
export class ActorEvents {
  private heads=new Map<string,number>();
  private seats=new Map<string,string>();
  private feeds=new Map<string,ActorRow[]>();
  private tools=new Map<string,Extract<ActorRow,{kind:"tool"}>>();
  private thoughts=new Map<string,Extract<ActorRow,{kind:"thought"}>[]>();
  private lastText=new Map<string,string>();
  private seen=new Set<string>();
  private counts=new Map<string,number>();
  count(seat:LiveSeat) {
    return this.counts.get(seat.conversationId ?? this.seats.get(seat.seatId) ?? seat.seatId) ?? 0;
  }
  gap=false;
  bind(seats:readonly LiveSeat[]) {
    for (const seat of seats) if (seat.conversationId) this.seats.set(seat.seatId,seat.conversationId);
  }
  rows(seat:LiveSeat):readonly ActorRow[] {
    return this.feeds.get(seat.conversationId ?? this.seats.get(seat.seatId) ?? seat.seatId) ?? [];
  }
  append(page:readonly RphActorStreamEvent[]) {
    for (const event of page) {
      const {conversationId:id,eventSeq}=event;
      if (!Number.isSafeInteger(eventSeq) || eventSeq<=(this.heads.get(id) ?? -1)) continue;
      this.heads.set(id,eventSeq);
      if (event.seatId) this.seats.set(event.seatId,id);
      const rows=this.feeds.get(id) ?? [];
      this.feeds.set(id,rows);
      const key=JSON.stringify([id,eventSeq]);
      const call=JSON.stringify([id,"callIndex" in event ? event.callIndex : event.kind+eventSeq]);
      const fresh=!this.seen.has(call);
      this.seen.add(call);
      const seq=(this.counts.get(id) ?? 0)+Number(fresh);
      this.counts.set(id,seq);
      const prev=rows.at(-1);
      const continues=this.lastText.get(id)===call;
      this.lastText.delete(id);
      switch (event.kind) {
        case "reasoning_delta": {
          const parts=this.thoughts.get(call) ?? [];
          let thought=parts.at(-1);
          if (!thought || !continues || thought!==prev) {
            thought={key,seq,kind:"thought",text:""};
            rows.push(thought);
            parts.push(thought);
            this.thoughts.set(call,parts);
          }
          thought.text+=event.textDelta;
          this.lastText.set(id,call);
          break;
        }
        case "reasoning_done": {
          for (const thought of this.thoughts.get(call) ?? []) thought.durationMs=event.durationMs;
          this.thoughts.delete(call);
          break;
        }
        case "output_delta":
          if (continues && prev?.kind==="output") prev.text+=event.textDelta;
          else rows.push({key,seq,kind:"output",text:event.textDelta});
          this.lastText.set(id,call);
          break;
        case "tool_call":
        case "tool_result": {
          const tool=JSON.stringify([id,event.toolCallId]);
          let row=this.tools.get(tool);
          if (!row) {
            row={kind:"tool",key,seq,name:event.toolName};
            this.tools.set(tool,row);
            rows.push(row);
          }
          if (event.kind==="tool_call") row.args=event.argsPreviewJson;
          else row.result=event;
          break;
        }
        case "room_message":
        case "error":
          rows.push({...event,key,seq});
      }
    }
  }
}
