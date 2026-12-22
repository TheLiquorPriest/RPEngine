// API 3 and UX 3.4–3.5. Keep the Chronicle's time window and mutation
// receipts on the active viewer, including the separate POV folio client.
import { createHttpPlayClient, type ChroniclePage, type PlayClient, type PlayScope } from "../play";
import type { Receipt } from "../components";
import { PermissionDenied } from "./lens";

type Change={ok?:boolean;accepted?:boolean;aborted?:boolean;dismissed?:boolean;activeTakeId?:string;receiptId?:string;
  wordedSummary?:string;realityId?:string;headSeq?:number;dryRun?:boolean};
export function recordChange(result:unknown,path:string,show:(receipt:Receipt)=>void,refresh:()=>void,
  write:PlayClient["write"],prefix="") {
  const change=result as Change|undefined;
  // An active take carries the first beat’s evidence, not an inverse
  // operation for this edit. A take change restores its prior selection.
  if (change?.accepted===true || change?.aborted===true || change?.dismissed===true || change?.activeTakeId) {refresh();return;}
  if (!change?.receiptId || change.dryRun || change.ok===false || path.endsWith("/undo")) return;
  const receiptId=change.receiptId;
  show({summary:change.wordedSummary || "Change saved",undo:async()=>{
    await write(prefix+"/receipts/"+encodeURIComponent(receiptId)+"/undo",{
      expectedHeadSeq:change.headSeq,realityId:change.realityId,
    });
    refresh();
  }});
  refresh();
}
export function storyClient(scope:PlayScope,turn:number|undefined,readOnly:boolean,
  show:(receipt:Receipt)=>void,refresh:()=>void):PlayClient {
  const client=createHttpPlayClient(scope);
  return {...client,
    async get<T>(path:string,signal?:AbortSignal) {
      if (turn==null) return client.get<T>(path,signal);
      const [resource,suffix]=path.split("?"),q=new URLSearchParams(suffix);
      if (resource==="/chronicle") {
        q.set("beforeTurnSeq",String(Math.min(turn+1,Number(q.get("beforeTurnSeq") ?? turn+1))));
        const page=await client.get<ChroniclePage>(resource+"?"+q,signal);
        return {...page,items:page.items.filter(item=>item.turnSeq<=turn),asOfTurnSeq:turn} as T;
      }
      if (resource==="/realities" || resource==="/table-pact" || q.has("asOfStateSeq")) return client.get<T>(path,signal);
      q.set("asOfTurnSeq",String(turn));
      return client.get<T>(resource+"?"+q,signal);
    },
    async write<T>(path:string,body:object,signal?:AbortSignal,method?:string) {
      if (readOnly) throw new PermissionDenied();
      const result=await client.write<T>(path,body,signal,method);
      // These actions provide their own wording and Undo in the shell portal.
      if (method==="DELETE" || path.endsWith("/invoke") || path.endsWith("/pose") || path.endsWith("/undo") || path.endsWith("/select")) {
        if (!(body as Change).dryRun) refresh();
      } else recordChange(result,path,show,refresh,client.write);
      return result;
    },
    async fork(name,seq) {
      if (readOnly) throw new PermissionDenied();
      return client.fork(name,seq);
    },
  };
}
