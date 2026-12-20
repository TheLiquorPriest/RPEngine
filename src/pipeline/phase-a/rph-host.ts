// CORE §§5–6, RPH §§2,8. Chord owns the standing seats and publishes each
// draft revision. SQL settlement consumes Pi's staged envelopes without waking a model.
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { createSession, type EntryRecord } from "@earendil-works/pi-durable";
import { openSessionClient, openPostgresStorage, seatId, type RphDaemonHandle,
  type SessionClient, type RoomClient } from "rp-harness";
import type { Sql } from "postgres";
import { checkProtectedUnknowns } from "../../kernel/entities/locks";
import { branch } from "../../kernel/cow";
import type { TurnHost, Deliberation } from "./index";
import { composeDraft } from "./draft";
import { beatSlice, problem, takeAt, type BranchRef, type Beat, type TurnRef, type Data } from "./store";

type Model = { provider: string; modelId: string };
type Assistant = Extract<NonNullable<EntryRecord["model"]>[number],{ role:"assistant" }>;
type Reply = { text:string } & Partial<Pick<Assistant,"usage" | "model" | "provider">>;
export interface RphTurnHost extends TurnHost, AsyncDisposable {
  retell: (ref: TurnRef, change: { operation: "swipe" | "revise" | "continue"; fromBeatIndex?: number;
    feedback?: readonly string[]; seed?: string; outcomes?: Data; preceding?: string }) => Promise<Beat>;
  impersonate: (actorId: string, mode: "spirit" | "free", intent: string) => Promise<string>;
}
export interface RphHostOptions extends BranchRef {
  external?: {
    bound(actor:string):boolean;
    speak(host:RphTurnHost,actor:string,text:string,plan?:Deliberation):Promise<string>;
  };
  daemon: RphDaemonHandle;
  context?: Context;
  model?: Model;
  onRelease?: TurnHost["onRelease"];
  salience?: TurnHost["salience"];
  offline?: TurnHost["play"];
  verifyLine?: TurnHost["verifyLine"];
  editor?: TurnHost["editor"];
  observe?: (plan: Deliberation, beat: Beat) => Promise<Pick<Beat,"placeId" | "entityIds" | "witnesses">>;
}
type Live = {
  run?: { taskId: number; inputs: number[] };
  runFailure?: { inputs: number[]; reason: string; detail?: string };
};

// Attach the observer before submission. A fast model may already be done
// when the request receipt arrives, and intermediate tool calls are not prose.
async function submit(client: SessionClient, text: string, requestId: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const initial = client.getSnapshot().view.entries.at(-1)?.id ?? 0;
  const answer = Promise.withResolvers<Reply>();
  let receipt: number | undefined, task: number | undefined;
  const observe = () => {
    if (receipt === undefined) return;
    const { view, status } = client.getSnapshot();
    if (status === "disconnected" || status === "failed") return answer.reject(problem("seat_disconnected",503));
    const live = view.docs["pi.live"] as Live | undefined;
    if (live?.runFailure?.inputs.includes(receipt))
      return answer.reject(new Error(live.runFailure.detail || live.runFailure.reason));
    if (live?.run?.inputs.includes(receipt)) {
      task = live.run.taskId;
      return;
    }
    const entry = view.entries.findLast(e => e.id > initial && e.kind === "pi.assistant" &&
      (task === undefined || e.byTaskId === task));
    const message = entry?.model?.find(m => m.role === "assistant");
    if (!message || message.content.some(c => c.type === "toolCall")) return;
    if (message.stopReason === "error" || message.stopReason === "aborted")
      return answer.reject(new Error(message.errorMessage || message.stopReason));
    const { usage,model,provider } = message;
    answer.resolve({ text:message.content.map(c => c.type === "text" ? c.text : "").join(""),usage,model,provider });
  };
  const unsubscribe = client.subscribe(observe);
  const abort = () => answer.reject(signal?.reason);
  try {
    receipt = (await client.submit({ text,requestId,whenBusy:"reject",onAbort:"keep" })).id;
    signal?.throwIfAborted();
    signal?.addEventListener("abort",abort,{ once:true });
    observe();
    return await answer.promise;
  } finally {
    unsubscribe();
    signal?.removeEventListener("abort",abort);
    if (signal?.aborted && receipt !== undefined) await client.abort({ submissionId: receipt });
  }
}

export async function createRphTurnHost(sql: Sql, options: RphHostOptions) {
  const { daemon, worldId, branchId, context = BACKGROUND_CONTEXT } = options;
  const { rphSessionId: id } = await branch(sql,{ worldId,branchId });
  const summary = await daemon.catalog.getSession(id);
  if (!summary || summary.scope?.worldId !== worldId || summary.scope.branchId !== branchId)
    throw problem("seat_forbidden",403);
  const client = await openSessionClient(daemon.hostInstance,id,context,() => ({ worldId,branchId }));
  const close = new AsyncDisposableStack();
  close.defer(() => client.close());
  try {
    const author = "lead", narrator = "narrator", clerk = "clerk", keeper = "keeper", company = "company";
    const members = [author,narrator,clerk,keeper];
    const model = options.model ?? client.getSnapshot().view.docs["pi.agent"]?.model as Model | undefined;
    const ensure = async (id: string) => await client.ensureActor({ id, name: id, standing: true, model });
    const writer = await ensure(narrator);
    for (const id of [clerk,keeper]) {
      if (!client.getSnapshot().rooms.find(r => r.id === company)?.members.includes(id))
        await client.registerSeat({ id,name:id,kind:"external" });
    }
    if (!client.getSnapshot().rooms.some(r => r.id === company))
      await client.createChannel({ id: company, archetype: "backstage", members });
    const room: RoomClient = await client.openRoom(company);
    close.defer(() => room.close());
    for (const actorId of members) {
      if (!room.getSnapshot().room.members.includes(actorId)) await room.addMember({ actorId });
    }
    let revision = room.getSnapshot().room.revision;
    // A fresh read-only snapshot sees the worker's latest commit. All writes
    // stay on SessionContract: two Pi writers would race document allocation.
    const session: TurnHost["session"] = {
      async snapshot(token,key,ctx) {
        const reader = createSession(await openPostgresStorage(daemon.pg.sql,id,{ ownsPool:false }));
        try { return await reader.snapshot(token,key,ctx); }
        finally { await reader.close(BACKGROUND_CONTEXT); }
      },
    };
    const claim = async (claimSummary: string) => (await checkProtectedUnknowns(sql,{ worldId,branchId,claimSummary })).verdict;
    const [scene] = await sql`SELECT w.title,o.prose_template FROM rpe_v5.rpe_world w LEFT JOIN LATERAL (
      SELECT prose_template FROM rpe_v5.rpe_world_opening WHERE world_id=w.world_id ORDER BY sort_order,opening_id LIMIT 1
    ) o ON true WHERE w.world_id=${worldId} LIMIT 1`;
    const offline = (plan: Deliberation) => {
      const opening = plan.turnSeq === 1 && scene.prose_template;
      const clock = new Date(plan.endClock).toISOString();
      return plan.outline?.length ? plan.outline : [opening || [scene.title,clock].join(" · ")];
    };
    const bound = (actor:string)=>options.external?.bound(actor);
    const speak = async (actor: string, text: string, requestId: string, plan?:Deliberation) => {
      if (options.external?.bound(actor)) {
        if (actor!==author && actor!==narrator) await ensure(actor);
        return await options.external.speak(host,actor,text,plan);
      }
      const { conversationId } = actor === narrator ? writer : await ensure(actor);
      const child = await client.openChild(conversationId);
      try {
        if (model) await child.configure({ model });
        const result = await submit(child,text,requestId,context.abortSignal);
        plan?.recordExternal?.({
          seatId:actor,seatRole:actor === author ? "author" : actor.startsWith("character:") ? "character" : actor,
          connectionId:model?.provider ?? result.provider,modelId:model?.modelId ?? result.model,
          transport:"direct",source:"providerBilled",usage:result.usage,
          costUsd:Number(result.usage?.cost?.total ?? 0),timestamp:Date.now(),
        });
        return result.text;
      } finally { await child.close(); }
    };
    const host: RphTurnHost = {
      author,narrator,clerk,keeper,company,context,session,
      multiplex: { id }, rph: { client,room },
      async canonCheck(plan) {
        if (plan.worldId !== worldId || plan.branchId !== branchId) throw problem("seat_forbidden",403);
        return await claim([plan.prefix,...Object.values(plan.inputFor("Author")),...plan.outline ?? []].join(" "));
      },
      async checkProse(prose) {
        if (await claim(prose) !== "clear") throw problem("protected_unknown_locked",409);
      },
      editor: options.editor,
      async onRelease(part,artifact) {
        revision = Math.max(revision,room.getSnapshot().room.revision);
        if (!await room.updatePart({ actorId: author, part: "released", revision,
          text: JSON.stringify({ artifactId: artifact.id, part: part.partName, revision: artifact.revision }) }))
          throw problem("head_seq_conflict",409);
        revision++;
        await options.onRelease?.(part,artifact);
      },
      async *play(plan) {
        const actor = plan.workflow === "line" ? "character:" + plan.lineActorId :
          bound(author) && !bound(narrator) ? author : narrator;
        const live = model || bound(actor);
        if (!live && options.offline) {
          for await (const beat of await options.offline(plan)) {
            yield beat;
          }
          return;
        }
        const parts = live ? plan.outline?.length ? plan.outline : [undefined] : offline(plan);
        for (let i = plan.recovery?.nextBeat ?? 0; i < parts.length; i++) {
          const prose = live ? await speak(actor, JSON.stringify({
            ...plan.inputFor(actor === narrator ? "Narrator" : actor===author ? "Author" : "Principal Character"), outline: parts[i],
            guidanceFragments:plan.guidanceFor(actor),competence:plan.competenceFor(actor),
            worldClockMs: plan.endClock, prefix: i === 0 ? plan.prefix : undefined, outcomes: plan.outcomes,
          }), plan.takeId + "/" + i,plan) : parts[i]!;
          const beat = { authorSeatId: actor, partName: String(i), prose };
          yield { ...beat,...await options.observe?.(plan,beat) };
        }
      },
      async retell(ref,change) {
        if (ref.worldId !== worldId || ref.branchId !== branchId) throw problem("seat_forbidden",403);
        const prior = await takeAt(sql,ref);
        const [anchor] = await sql`SELECT prose_literal,part_name,place_id FROM
          (${beatSlice(sql,ref,ref.turnSeq,prior.take_id)}) b WHERE beat_index=${change.fromBeatIndex ?? 0} LIMIT 1`;
        if (!anchor) throw problem("not_found",404);
        const id = crypto.randomUUID();
        const prose = model || bound(narrator) ? await speak(narrator,JSON.stringify({ ...change,
          original: anchor.prose_literal, worldClockMs:prior.provenance.endClock }),id)
          : [scene.title,anchor.place_id,new Date(prior.provenance.endClock).toISOString(),
            change.feedback?.at(-1),change.operation,ref.turnSeq].filter(Boolean).join(" · ");
        const draft = await composeDraft(host,"reply-" + id,[{ prose,partName:anchor.part_name,
          placeId: anchor.place_id ?? undefined,authorSeatId:narrator }],{ workflow:"scene",completed:[] });
        return draft.beats[0];
      },
      async impersonate(actorId,mode,intent) {
        const actor = "character:" + actorId;
        const prose = model || bound(actor) ? await speak(actor,JSON.stringify({ mode,intent }),crypto.randomUUID())
          : [actorId,intent].join(" — ");
        if (await claim(prose) !== "clear") throw problem("protected_unknown_locked",409);
        return prose;
      },
      verifyLine: options.verifyLine ?? (async prose => (await claim(prose)) === "clear"),
      async ruling(query) {
        const answer = model || bound("gm") ? await speak("gm",query,crypto.randomUUID()) : [scene.title,query,await claim(query)].join(" · ");
        if (await claim(answer) !== "clear") throw problem("protected_unknown_locked",409);
        return { answer };
      },
      async skip(plan) { return { fromClockMs: plan.startClock, toClockMs: plan.endClock }; },
      salience: options.salience ?? { async wake(receipt) {
        const actorId = "character:" + receipt.actorId;
        await ensure(actorId);
        const channel = "perception/" + receipt.actorId;
        if (!client.getSnapshot().rooms.some(r => r.id === channel))
          await client.createChannel({ id: channel, archetype:"private", members:[author,seatId(actorId)] });
        const channelRoom = await client.openRoom(channel);
        try {
          await channelRoom.postMessage({ actorId: author, text: receipt.perceivedText, to: actorId,
            delivery: model ? "wake" : "passive" });
        } finally { await channelRoom.close(); }
      } },
      [Symbol.asyncDispose]: () => close.disposeAsync(),
    };
    return host;
  } catch (error) {
    await close.disposeAsync();
    throw error;
  }
}
