// CORE §§1.2, 5.2, 8.1, 11.1 and CONTRACT §8.2. Pi owns auth and provider dispatch for standing and stateless calls.
import { arr,compile,int,num,obj,oneOf,opt,str } from "@earendil-works/pi-schema";
import { contentText } from "@earendil-works/pi-ai";
import { parseFrontmatter } from "rp-harness";
import { beliefStanceSchema,beliefSubjectKindSchema,memoryConfidenceSchema,memoryRetentionSchema } from "../../kernel/types";
import { resolveArtifact,shipped as shippedFile } from "../../guidance/artifacts";
import { resolve } from "node:path";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { Sql } from "postgres";
import { advisoryChannel, runAdvisoryHook } from "../../blueprints/sdk/cascade";
import { writePressures } from "../../pipeline/blueprints";
import { BlueprintWorkerPool, BoundedLru, type KernelSupervisor } from "../../supervisor";
import { guidanceOverlayOp, overlayRevision } from "../../guidance/overlay";
import { guidanceRevision, revisionChannel } from "../../guidance/revision";
import { SessionContract, type RphDaemonHandle, type HostGuidanceOverlayResult, builtinProviders, createRphModels, resolveModelInfo, type RphModels, type EmbeddingModel,
  type RphDaemonOptions } from "rp-harness";
import { createPiEmbeddingDriver, upsertSearchVectors } from "../../wiki/search";
import { createPiSalienceTransport } from "../../minds/salience";
import { settleBeatActors,type CastOptions } from "../../pipeline/company/settle-cast";
import { runOffscreenPromises } from "../../pipeline/promises/offscreen";
import type { ConsolidationHooks } from "../../pipeline/promises/clerk";
import { ApiFault,head,type Context } from "./wire";

const nonempty=str({pattern:"\\S"}),regardScore=num({minimum:-1,maximum:1});
const takeInSchema=obj({reflections:arr(obj({
  sensoryId:nonempty,subjectiveText:nonempty,agendaLens:nonempty,confidence:memoryConfidenceSchema,
  retention:memoryRetentionSchema,emotionalCharge:num({minimum:0,maximum:1}),
  claims:arr(obj({subjectKind:beliefSubjectKindSchema,subjectId:nonempty,claimFacet:nonempty,claimMd:nonempty,
    stance:beliefStanceSchema,confidenceBps:int({minimum:0,maximum:10000}),
    epistemicMode:oneOf(["firsthand","hearsay","testimony","inferred","rationalized"])})),
  regard:opt(obj({targetEntityId:nonempty,trust:regardScore,affection:regardScore,leverage:str(),summary:nonempty})),
  active_plan:opt(obj({text:nonempty,because:nonempty})),
}),{minItems:1,maxItems:200})});
const takeIn=compile(takeInSchema);
type Target = { provider:string;modelId:string };
export interface ModelSelection {
  models?:RphModels;
  chat?:Target;
  image?:Target;
  embedding?:EmbeddingModel;
  dimensions?:number;
  salience?:Target & { instructions:string;noMatch:string };
}
export type Providers = Awaited<ReturnType<typeof createProviders>>;
interface GuidanceHost {
  sql:Sql;
  connectionUrl:string;
  supervisor:KernelSupervisor;
  daemon:()=>RphDaemonHandle|undefined;
  lifetime:AbortSignal;
  log:(error:unknown)=>void;
}

// Coalesce notifications. Attach before catch-up so an outer commit cannot
// slip through the subscription gap. A cold, empty queue starts no isolate.
async function advisoryProvider({sql,lifetime,log}:GuidanceHost) {
  let draining=false,dirty=false;
  async function drain() {
    dirty=true;
    if (draining || lifetime.aborted) return;
    draining=true;
    try {
      do {
        dirty=false;
        const rows=await sql`select firing_id from rpe_v5.rpe_system_firing_log where rule_id='blueprint.hook.queued'
          and outcome='blueprint.hook.queued' order by created_at,(trigger_facts->>'order')::int,firing_id limit 32`;
        if (!rows.length) continue;
        await using pool=new BlueprintWorkerPool();
        for (const row of rows) {
          if (lifetime.aborted) return;
          await runAdvisoryHook(sql,row.firing_id,pool,writePressures);
        }
        dirty ||= rows.length===32;
      } while (dirty && !lifetime.aborted);
    } finally {draining=false;}
  }
  const wake=()=>{void drain().catch(log);};
  const listener=await sql.listen(advisoryChannel,wake,wake,error=>{if (!lifetime.aborted) log(error);});
  lifetime.addEventListener("abort",()=>{void listener.unlisten().catch(log);},{once:true});
  wake();
}

async function guidanceProvider({sql,connectionUrl,supervisor,daemon,lifetime,log}:GuidanceHost,root:string,shipped:string) {
  let current="0",connected=false,initial=true;
  let pending=Promise.resolve();
  async function push(revision:string) {
    const live=daemon();
    if (!live || lifetime.aborted) return;
    const ids=Object.keys(live.workers.state());
    let next=0;
    await Promise.all(Array.from({length:Math.min(4,ids.length)},async()=>{
      while (!lifetime.aborted && next<ids.length) {
        const id=ids[next++],status=live.workers.state()[id]?.status;
        if (status!=="running" && status!=="starting") continue;
        const ctx=withAbortSignal(AbortSignal.any([lifetime,AbortSignal.timeout(5000)]),BACKGROUND_CONTEXT);
        try {
          const ref=live.hostInstance.hold(SessionContract,{id},ctx);
          try { await ref.invalidateGuidance({revision},ctx); }
          finally { ref.release(); }
        } catch (error) {
          if (!lifetime.aborted && live.workers.state()[id]?.status==="running") log(error);
        }
      }
    }));
  }
  function invalidateGuidance(revision:string) {
    // The terminal reply can arrive before or after NOTIFY. Do not let a
    // delayed acknowledgement move the revision or its cache backwards.
    if (BigInt(revision)>BigInt(current)) {
      current=revision;
      // Overlapping commits share the same four slots and reach workers in order.
      pending=pending.then(()=>push(revision)).catch(log);
    }
    return pending;
  }
  async function catchUp() {
    const revision=await guidanceRevision(sql);
    await invalidateGuidance(revision);
    connected=true;
  }
  const listener=await sql.listen(revisionChannel,revision=>{
    if (/^\d+$/.test(revision)) void invalidateGuidance(revision);
  },()=>{
    if (!initial) void catchUp().catch(log);
  },error=>{connected=false;if (!lifetime.aborted) log(error);});
  initial=false;
  lifetime.addEventListener("abort",()=>{void listener.unlisten().catch(log);},{once:true});
  await catchUp();

  type Snapshot = Extract<HostGuidanceOverlayResult,{unchanged:false}>;
  const loading=new BoundedLru<string,Promise<Snapshot>>({maxEntries:64,maxBytes:65536,sizeOf:()=>1024});
  const hostGuidance = {
    async roots() { return {shipped}; },
    async overlay(ask,ctx):Promise<HostGuidanceOverlayResult> {
      ctx.abortSignal?.throwIfAborted();
      const scope=ask.scope ?? (await daemon()?.catalog.getSession(ask.sessionId))?.scope;
      const worldId=scope?.worldId ?? "",branch=scope?.branchId ?? "";
      if (branch && !worldId) throw new TypeError("Invalid branch scope");
      const branchId=branch && !branch.startsWith(worldId+":") ? worldId+":"+branch : branch;
      const actorRole=ask.actorRole;
      const key=overlayRevision(current,worldId,branchId,actorRole);
      if (connected && ask.knownRevision===key) return {unchanged:true,revision:key};
      let task=loading.get(key);
      if (!task) {
        task=supervisor.dispatch(guidanceOverlayOp,{connectionUrl,root,worldId,branchId,actorRole},
          {actorKey:branchId || ask.sessionId,signal:lifetime}).then(({revision,files}):Snapshot=>
          ({unchanged:false,revision,files})).finally(()=>loading.delete(key));
        loading.set(key,task);
      }
      const snapshot=await task;
      ctx.abortSignal?.throwIfAborted();
      return snapshot;
    },
  } satisfies NonNullable<RphDaemonOptions["hostGuidance"]>;
  return {hostGuidance,invalidateGuidance};
}

export async function createProviders(config: ModelSelection = {},host?: GuidanceHost) {
  const source = import.meta.url.endsWith(".ts");
  const base = resolve(import.meta.dir,source ? "../../.." : ".");
  const workspace = resolve(base,"guidance"),shipped = resolve(base,source ? "node_modules/rp-harness/guidance" : "guidance-harness");
  const models = config.models ?? createRphModels();
  if (!config.models) for (const p of builtinProviders()) models.setProvider(p);
  const hostModels:NonNullable<RphDaemonOptions["hostModels"]> = {
    async listModels(_,ctx) { return (await models.getAvailable(undefined,{ signal:ctx.abortSignal })).map(resolveModelInfo); },
    async defaultModel() { return config.chat ?? null; },
    async resolve({provider,modelId},ctx) {
      const model = models.getModel(provider,modelId);
      if (!model) return null;
      const auth = await models.resolveModelAuth(provider,{ signal:ctx.abortSignal });
      return auth ? { ...resolveModelInfo(model),baseUrl:model.baseUrl,auth } : null;
    },
  };
  function retryModel(ask:{ action:string;replacementConnectionId?:string;modelId?:string }) {
    if (!["switch_model_retry","fallback_connection_retry","swap_seat_connection"].includes(ask.action)) return config.chat;
    const provider=ask.replacementConnectionId ?? (ask.action==="switch_model_retry" ? config.chat?.provider : undefined);
    const modelId=ask.modelId ?? config.chat?.modelId;
    if (!provider || !modelId || !models.getModel(provider,modelId))
      throw new ApiFault("seat_fault","Choose an available connection and model for this retry.");
    return {provider,modelId};
  }

  const embedding = createPiEmbeddingDriver(models,config.embedding,config.dimensions);
  const gate = config.salience;
  const classifier = gate && (models.getModelOfType("classifier",gate.provider,gate.modelId) ?? models.getModel(gate.provider,gate.modelId));
  if (gate && !classifier) throw new Error("Unknown salience model");
  const transport = gate && classifier && createPiSalienceTransport({ models,model:classifier,...gate });
  function consolidation(c: Context): ConsolidationHooks {
    const options=async():Promise<CastOptions>=>{
      const {cut}=await head(c,{});
      return {worldId:c.w,branchId:c.b,daemon:c.owner!.daemon,flightLog:c.owner!.flightLog,
        model:config.chat ?? await (await import("./history")).defaultSavedModel(c.sql),
        changed:()=>c.owner?.notifyBranch?.(c.b),
        async guidance(path) {
          const doc=await resolveArtifact(c.sql,c.w,cut,path,await shippedFile(workspace,path));
          return doc?.content ?? "";
        }};
    };
    const hooks:ConsolidationHooks={signal:c.signal,changed:()=>c.owner?.notifyBranch?.(c.b),
      settleCast:async(ref,state,signal)=>settleBeatActors(c.sql,ref,state,await options(),signal),
      offscreen:async(ref,state,signal,executor)=>runOffscreenPromises(c.sql,ref,state,options,signal,executor)};
    if (config.chat) {
      const model=models.getModel(config.chat.provider,config.chat.modelId);
      if (!model) throw new ApiFault("seat_fault","Choose an available Keeper connection.");
      hooks.reflect=async (receipts,person)=>{
        const {cut}=await head(c,{});
        const parts=await Promise.all([".agents/keeper/system-prompt.md",".tools/mind_consolidate.md"].map(async path=>{
          const doc=await resolveArtifact(c.sql,c.w,cut,path,await shippedFile(workspace,path));
          if (!doc?.content) throw new ApiFault("seat_fault","Keeper guidance is unavailable.");
          return parseFrontmatter(doc.content).body;
        }));
        c.signal.throwIfAborted();
        const reply=await models.completeSimple(model,{systemPrompt:parts.join("\n\n"),messages:[{role:"user",timestamp:Date.now(),
          content:JSON.stringify({person,receipts,responseSchema:takeInSchema})}]},{signal:c.signal});
        c.signal.throwIfAborted();
        if (reply.stopReason!=="stop") throw new Error(reply.errorMessage ?? reply.stopReason);
        const answer=takeIn.validate(JSON.parse(contentText(reply.content)));
        if (!answer.ok) throw new TypeError("Invalid witness reflection");
        return answer.value.reflections;
      };
    }
    if (embedding) hooks.embed=async chunks=>{
      const vectors = await embedding.embedMany(chunks.map(chunk=>chunk.text),{ signal:c.signal,sessionId:c.session });
      if (vectors.length!==chunks.length) throw new Error("Incomplete embedding batch");
      await upsertSearchVectors(c.sql,chunks.map(({chunkId,stateSeq},i)=>({
        worldId:c.w,branchId:c.b,chunkId,stateSeq,embedding:vectors[i],
      })));
    };
    return hooks;
  }
  async function draw(prompt:string,signal:AbortSignal) {
    const image = config.image && models.getModelOfType("image",config.image.provider,config.image.modelId);
    if (!image) throw new ApiFault("seat_fault","Choose an image connection and model first.");
    const result = await models.generateImages(image,{ input:[{ type:"text",text:prompt }] },{ signal });
    const output = result.output.find(block=>block.type==="image");
    if (result.stopReason!=="stop" || !output) throw new ApiFault("provider_policy_refusal","The provider returned no picture.");
    return { bytes:Buffer.from(output.data,"base64"),mimeType:output.mimeType };
  }
  if (host) await advisoryProvider(host);
  const guidance=host ? await guidanceProvider(host,workspace,shipped) : {
    hostGuidance:{ async roots() { return {shipped,workspace}; } },
    async invalidateGuidance() { /* Filesystem roots have no revision listener. */ },
  };
  return { tools:undefined as RphDaemonOptions["hostTools"],workspace,...guidance,hostModels,retryModel,model:config.chat,transport,consolidation,draw,embedding };
}
