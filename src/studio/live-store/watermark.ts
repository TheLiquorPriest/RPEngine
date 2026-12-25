// CONTRACT §8.8 and UX §6.7. A call is one row across all of its deltas and terminal updates.
import type { ColumnFollow, LiveBoardStreamEvent } from "./types";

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
  resync(seq:number) {
    if (!Number.isSafeInteger(seq) || seq<this.headEventSeq) return false;
    if (seq>this.headEventSeq) {
      this.tails.clear();
      this.streams.clear();
      this.calls.clear();
      this.headEventSeq=seq;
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
    if (previous>=e.sourceSeq && e.kind==="delta") {
      this.headEventSeq=e.eventSeq;
      return "duplicate";
    }
    const terminal=e.kind==="call_state" && ["completed","ended","failed","call_ended","call_failed"].includes(e.status ?? "");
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
