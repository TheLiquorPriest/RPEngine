// CORE §§1.2, 5.2, 8.1, 11.1 and CONTRACT §8.2. Pi owns auth and provider dispatch for standing and stateless calls.
import { resolve } from "node:path";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { Sql } from "postgres";
import { BoundedLru, type KernelSupervisor } from "../../supervisor";
import { guidanceOverlayOp, stripWorldGuidanceMembraneOp } from "../../guidance";
import { guidanceRevision, revisionChannel } from "../../guidance/revision";
import { SessionContract, type RphDaemonHandle, type HostGuidanceOverlayResult, builtinProviders, createRphModels, resolveModelInfo, type RphModels, type EmbeddingModel,
  type RphDaemonOptions } from "rp-harness";
import { createPiEmbeddingDriver } from "../../wiki/search/embed";
import { ensureHalfvecPartitionTable } from "../../kernel/ddl";
import { createPiSalienceTransport } from "../../minds/salience";
import type { ConsolidationHooks } from "../../pipeline/phase-b2";
import { ApiFault, type Context } from "./wire";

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

async function guidanceProvider({sql,connectionUrl,supervisor,daemon,lifetime,log}:GuidanceHost,root:string,shipped:string) {
  let current="0",connected=false,initial=true;
  let pending=Promise.resolve();
  async function push(revision:string) {
    const live=daemon();
    if (!live || lifetime.aborted) return;
    const ctx=withAbortSignal(AbortSignal.any([lifetime,AbortSignal.timeout(5000)]),BACKGROUND_CONTEXT);
    await Promise.all(Object.entries(live.workers.state()).map(async ([id,{status}])=>{
      if (status!=="running" && status!=="starting") return;
      try {
        const ref=live.hostInstance.hold(SessionContract,{id},ctx);
        try { await ref.invalidateGuidance({revision},ctx); }
        finally { ref.release(); }
      } catch (error) {
        if (!lifetime.aborted && live.workers.state()[id]?.status==="running") log(error);
      }
    }));
  }
  function invalidateGuidance(revision:string) {
    // The terminal reply can arrive before or after NOTIFY. Do not let a
    // delayed acknowledgement move the revision or its cache backwards.
    if (BigInt(revision)>BigInt(current)) {
      current=revision;
      pending=push(revision).catch(log);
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
      // RPH keys its snapshots by session, scope and actor. A revision is
      // installation-wide, so no catalog or DB call is needed on a hit.
      if (connected && ask.knownRevision!==undefined && ask.knownRevision===current)
        return {unchanged:true,revision:current};
      const scope=ask.scope ?? (await daemon()?.catalog.getSession(ask.sessionId))?.scope;
      const worldId=scope?.worldId ?? "",branch=scope?.branchId ?? "";
      if (branch && !worldId) throw new TypeError("Invalid branch scope");
      const branchId=branch && !branch.startsWith(worldId+":") ? worldId+":"+branch : branch;
      const actorRole=ask.actorRole;
      const key=JSON.stringify([worldId,branchId,actorRole,current]);
      let task=loading.get(key);
      if (!task) {
        task=supervisor.dispatch(guidanceOverlayOp,{connectionUrl,root,worldId,branchId,actorRole},
          {actorKey:branchId || ask.sessionId,signal:lifetime}).then(({revision,files}):Snapshot=>{
          for (const [path,file] of Object.entries(files)) {
            if (!/(^|\/)world\.md$/i.test(path) || file.off) continue;
            const content=supervisor.runSync(stripWorldGuidanceMembraneOp,{actorRole,content:file.content});
            files[path]={...file,content};
          }
          return {unchanged:false,revision,files};
        }).finally(()=>loading.delete(key));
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
    const provider=ask.action==="switch_model_retry" ? config.chat?.provider : ask.replacementConnectionId;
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
    if (!embedding) return {};
    return { async embed(chunks) {
      const vectors = await embedding.embedMany(chunks.map(chunk=>chunk.text),{ signal:c.signal,sessionId:c.session });
      const first = vectors[0];
      if (!first) return;
      await c.sql.begin(async tx=>{
        const table = await ensureHalfvecPartitionTable(tx,first.modelSlug,first.values.length);
        if (!table) return;
        const rows = chunks.map(({ chunkId:id,text },i)=>({ id,text,emb:JSON.stringify(vectors[i].values) }));
        await tx`insert into rpe_v5.${tx(table)} (chunk_id,emb)
          select c.chunk_id,d.emb::halfvec from jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb) d(id uuid,text text,emb text)
          join rpe_v5.rpe_search_chunk c on c.chunk_id=d.id and c.body_text=d.text
          where c.world_id=${c.w} and c.branch_id=${c.b} limit ${rows.length}
          on conflict(chunk_id) do update set emb=excluded.emb`;
      });
    } };
  }
  async function draw(prompt:string,signal:AbortSignal) {
    const image = config.image && models.getModelOfType("image",config.image.provider,config.image.modelId);
    if (!image) throw new ApiFault("seat_fault","Choose an image connection and model first.");
    const result = await models.generateImages(image,{ input:[{ type:"text",text:prompt }] },{ signal });
    const output = result.output.find(block=>block.type==="image");
    if (result.stopReason!=="stop" || !output) throw new ApiFault("provider_policy_refusal","The provider returned no picture.");
    return { bytes:Buffer.from(output.data,"base64"),mimeType:output.mimeType };
  }
  const guidance=host ? await guidanceProvider(host,workspace,shipped) : {
    hostGuidance:{ async roots() { return {shipped,workspace}; } },
    async invalidateGuidance() { /* Filesystem roots have no revision listener. */ },
  };
  return { tools:undefined as RphDaemonOptions["hostTools"],workspace,...guidance,hostModels,retryModel,model:config.chat,transport,consolidation,draw,embedding };
}
