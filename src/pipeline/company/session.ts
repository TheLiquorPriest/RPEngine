// CORE §6.1 and CONTRACT §§2,8. Observe and join each Pi submission on its own conversation.
import { BACKGROUND_CONTEXT, withCancel, withoutAbortSignal, type Context } from "@earendil-works/chord/context";
import type { LiveState, EntryRecord } from "@earendil-works/pi-durable";
import { openSessionClient, type RphDaemonHandle, type SessionClient } from "rp-harness";
import { problem } from "../phase-a/store";

type Assistant = Extract<NonNullable<EntryRecord["model"]>[number],{ role:"assistant" }>;
type Reply = { text:string } & Partial<Pick<Assistant,"usage" | "model" | "provider">>;
export type Observation = {
  input(id:number):void;
  tool(name:string):void;
  thinking(preview:string|undefined,writing:boolean):void;
};

// Attach the observer before submission. A fast model may already be done
// when the request receipt arrives, and intermediate tool calls are not prose.
export async function submit(client: SessionClient, text: string, requestId: string, progress: Observation, signal: AbortSignal | undefined,runEpochId:string,
  standing?:{client:SessionClient;actorId:string}) {
  signal?.throwIfAborted();
  const initial = client.getSnapshot().view.entries.at(-1)?.id ?? 0;
  const answer = Promise.withResolvers<Reply>();
  let answerId:number|undefined,receipt: number | undefined, task: number | undefined;
  let lastEntry=initial,preview="",written=0;
  const tools=new Set<string>();
  function tool(id:string,name:string) {
    if (!id || !name || tools.has(id)) return;
    tools.add(id);
    progress.tool(name);
  }
  const observe = () => {
    if (receipt === undefined) return;
    const { view, status } = client.getSnapshot();
    if (status === "disconnected" || status === "failed") return answer.reject(problem("seat_disconnected",503));
    const live = view.docs["pi.live"] as LiveState | undefined;
    // Pi can publish a completed assistant entry between two live snapshots.
    // Walk only this submission's new suffix and count the same call ID once.
    let first=view.entries.length;
    while (first && view.entries[first-1].id>lastEntry) first--;
    for (const entry of view.entries.slice(first)) {
      lastEntry=entry.id;
      for (const m of entry.model ?? []) if (m.role==="assistant") for (const part of m.content) {
        if (part.type==="toolCall") tool(part.id,part.name);
        if (part.type==="thinking" && part.thinking && preview!==part.thinking.slice(-480)) {
          preview=part.thinking.slice(-480);
          progress.thinking(preview,false);
        }
      }
    }
    if (live?.runFailure?.inputs.some(id=>id===receipt))
      return answer.reject(Object.assign(new Error(live.runFailure.detail || live.runFailure.reason),
        {runFailureReason:live.runFailure.reason}));
    if (live?.run?.inputs.some(id=>id===receipt)) {
      task = live.run.taskId;
      progress.input(live.run.inputs[0]);
      for (const slot of [...live.tools ?? [],...live.nestedTools ?? []]) tool(slot.callId,slot.name);
      for (const part of live.generation?.message?.content ?? []) {
        if (part.type==="toolCall") tool(part.id,part.name);
        if (part.type==="thinking" && part.thinking && preview!==part.thinking.slice(-480)) {
          preview=part.thinking.slice(-480);
          progress.thinking(preview,false);
        }
        if (part.type==="text" && part.text && written!==part.text.length) {
          written=part.text.length;
          progress.thinking(undefined,true);
        }
      }
      return;
    }
    if (standing && !answerId) return;
    const entry = view.entries.findLast(e => e.kind==="pi.assistant" &&
      (standing ? e.id===answerId : e.id>initial && (task===undefined || e.byTaskId===task)));
    if (entry) complete(entry);
  };
  function complete(entry:EntryRecord) {
    const message=entry.model?.find(m=>m.role==="assistant");
    if (!message || message.content.some(c => c.type === "toolCall")) return;
    if (message.stopReason === "error" || message.stopReason === "aborted")
      return answer.reject(new Error(message.errorMessage || message.stopReason));
    const { usage,model,provider } = message;
    answer.resolve({ text:message.content.map(c => c.type === "text" ? c.text : "").join(""),usage,model,provider });
  };
  const unsubscribe = client.subscribe(observe);
  const abort = () => answer.reject(signal?.reason);
  try {
    if (standing) {
      const {client:parent,actorId}=standing;
      const {woken}=await parent.wakeActors({runEpochId,targets:[{actorId,text,requestId,sliceTag:runEpochId}]});
      const wake=woken.find(w=>w.actorId===actorId);
      if (!wake || wake.conversationId!==client.getSnapshot().view.conversation.id) throw problem("target_changed",409);
      receipt=wake.submissionId;
      const joined=parent.joinActors({actorIds:[actorId],submissionIds:{[actorId]:receipt},mode:"all"});
      void joined.then(async result=>{
        const settled=result.settled.find(s=>s.actorId===actorId && s.submissionId===receipt);
        if (result.status!=="settled" || settled?.status!=="done" || !settled.answer)
          return answer.reject(problem("seat_fault",502));
        answerId=settled.answer;
        const entry=client.getSnapshot().view.entries.find(e=>e.id===answerId) ??
          (await client.entries({minEntryId:answerId,maxEntryId:answerId,limit:1})).items[0];
        if (!entry || entry.id!==answerId || entry.kind!=="pi.assistant") throw problem("seat_fault",502);
        complete(entry);
      }).catch(answer.reject);
    } else receipt=(await client.submit({text,requestId,runEpochId,whenBusy:"reject"})).id;
    signal?.throwIfAborted();
    signal?.addEventListener("abort",abort,{ once:true });
    observe();
    return await answer.promise;
  } finally {
    unsubscribe();
    signal?.removeEventListener("abort",abort);
    if (signal?.aborted && receipt !== undefined) await client.abort({});
  }
}

// CORE §§1.4, 6.1. Observe worker failure before Chord starts connecting.
// Once connected, keep the session alive for abort and cleanup until close.
export async function openManagedSessionClient(
  daemon: RphDaemonHandle,
  id: string,
  context: Context,
  sessionScope?: () => Record<string, string> | undefined,
): Promise<SessionClient> {
  context.abortSignal?.throwIfAborted();
  if (daemon.workers.state()[id]?.status === "failed")
    await daemon.workers.retry(id, withoutAbortSignal(context));

  const connectScope = withCancel(withoutAbortSignal(context));
  let settled = false;
  let abortedEarly = false;
  const failed = Promise.withResolvers<never>();
  function failConnect(error: unknown) {
    if (settled) return;
    settled = true;
    abortedEarly = true;
    connectScope.cancel();
    failed.reject(error);
  }
  const obs = await daemon.workers.changes.follow({
    advance(call) {
      if (call.kind !== "value") return;
      const state = (call.value as Record<string, { status?: string; error?: string } | undefined>)[id];
      if (state?.status === "failed") failConnect(new Error(state.error || "worker_unavailable"));
    },
    end() {},
  });
  const onAbort = () => failConnect(context.abortSignal?.reason ?? new Error("aborted"));
  try {
    const state = obs.value[id];
    if (state?.status === "failed") failConnect(new Error(state.error || "worker_unavailable"));
    if (context.abortSignal?.aborted) onAbort();
    else context.abortSignal?.addEventListener("abort", onAbort, { once: true });

    const opening = openSessionClient(daemon.hostInstance, id, connectScope.context, sessionScope);
    const guarded=opening.then(async client=>{
      if (abortedEarly) await client.close();
      return client;
    });
    const client = await Promise.race([guarded, failed.promise]);
    settled = true;
    const closeClient = client.close.bind(client);
    return {
      ...client,
      async close() {
        try { await closeClient(); }
        finally { connectScope.cancel(); }
      },
    };
  } catch (error) {
    connectScope.cancel();
    throw error;
  } finally {
    obs.detach();
    context.abortSignal?.removeEventListener("abort", onAbort);
  }
}
