// CORE §§1.2, 8.1 and RPH CONTRACT §4.2. Queries and B2 batches use the same
// Pi provider registry, model identity and halfvec constraints.
import { createHash } from "node:crypto";
import type { EmbeddingModel, EmbeddingOptions, RphModels } from "rp-harness";
import { invalid } from "./scope";

export interface Embedding {
  modelSlug: string;
  values: readonly number[];
}

export function partition(e: Embedding) {
  const dims = e.values.length;
  const name = `rpe_search_vec_${e.modelSlug}_${dims}`;
  if (!dims || dims > 4000 || !/^[a-z0-9_-]+$/.test(e.modelSlug) || name.length > 58 ||
    !e.values.every(n => Number.isFinite(n) && Math.abs(n) <= 65504) || !e.values.some(n => Math.abs(n) >= 6e-8)) {
    invalid("Invalid embedding.");
  }
  return name;
}

// Pi AI 1.10 exposes no standalone embed. RPH dispatches the registered provider's
// embed operation with Pi-resolved auth, cancellation and output shape validation.
export function createPiEmbeddingDriver(models: Pick<RphModels, "embed">, model?: EmbeddingModel, dimensions?: number) {
  if (!model) return undefined;
  if (dimensions !== undefined && (!Number.isInteger(dimensions) || dimensions < 1 || dimensions > 4000))
    invalid("Invalid embedding dimensions.");
  const target = { ...model };
  const modelSlug = createHash("sha256").update(JSON.stringify([target.provider, target.api, target.baseUrl, target.id]))
    .digest("hex").slice(0, 32);
  async function embedMany(input: readonly string[], options: Omit<EmbeddingOptions, "dimensions"> = {}) {
    if (!input.length) return [];
    const { embeddings } = await models.embed(target, input, { ...options, dimensions });
    return embeddings.map(values => {
      const embedding = { modelSlug, values };
      partition(embedding);
      return embedding;
    });
  }
  return {
    embedMany,
    async embedQuery(context: { signal: AbortSignal; session?: string }, query: string) {
      return (await embedMany([query], { signal: context.signal, sessionId: context.session }))[0];
    },
  };
}
