// CORE §§1.2, 5.2, 8.1. Pi owns auth and provider dispatch for standing and stateless calls.
import { resolve } from "node:path";
import { builtinProviders, createRphModels, resolveModelInfo, type RphModels, type EmbeddingModel,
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
export async function createProviders(config: ModelSelection = {}) {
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
  const hostGuidance = { async roots() { return { shipped,workspace }; } };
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
  return { tools:undefined as RphDaemonOptions["hostTools"],workspace,hostGuidance,hostModels,retryModel,model:config.chat,transport,consolidation,draw,embedding };
}
