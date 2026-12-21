// CORE ch. 8 and API chs. 2, 6. Public Wiki and hybrid retrieval surface.
export {
  type SearchAsk, type SearchChunk, type SearchHit, type Embedding
} from "./search";
export {
  WikiError, SeatForbiddenError, VeilLockedError, HeadSeqConflictError,
  type WikiScope, type MembraneAcl
} from "./search/scope";
export { manualRule } from "./compiler";
export type * from "./compiler";
export type * from "./activation";
export type * from "./templates";
export type * from "./modules";
export type * from "./proposals";
export type { CanonActivationRule, SecondaryKeyLogic } from "../kernel/types";

// CORE §1.3. Bind the existing pool and pure evaluator on the read plane. A principal is
// supplied by the authenticated host, never by the request body. Worker inputs cross IPC
// as data only. The SQL functions above also compose directly inside a leased B1 transaction.
import { arr, bool, int, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { createPostgresPool } from "rp-harness";
import { authPrincipalSchema, nativeCanonActivationSchema, tier3SharedBeliefScopeSchema, ontologicalLayerSchema } from "../kernel/types";
import { defineAsyncOp } from "../supervisor";
import { simulateBeatActivation } from "./activation";
import { compileWikiArticle, upsertWikiArticle, type MacroEvaluator } from "./compiler";
import { hybridSearch } from "./search";
import { type Db } from "./search/scope";
import { applyWorldUpgrade, previewWorldUpgrade } from "./proposals";

const seq = int({ minimum: 0 });
const scope = obj({
  worldId: str(), branchId: str(), realityId: str(), principal: authPrincipalSchema,
  veilState: opt(oneOf(["down", "open"])), viewerSeatId: opt(str()),seatRole:opt(str()),
});
const lens = {
  lens: opt(oneOf(["omniscient", "spoiler_safe", "character"])), characterSeatId: opt(str()), asOfTurnSeq: opt(seq),asOfStateSeq:opt(seq),
};
const embedding = obj({ modelSlug: str(), values: arr(num(), { minItems: 1, maxItems: 4000 }) });
const limits = { timeoutMs: 5000, memoryBudgetMiB: 32, maxInputBytes: 262144 };
export function wikiReadOperations(sql: Db, macroEvaluator?: MacroEvaluator) {
  return {
    search: defineAsyncOp({
      ...limits, name: "wiki.search", plane: "control-main",
      inputSchema: obj({
        scope, ask: obj({
          ...lens, query: str(), layers: opt(arr(ontologicalLayerSchema)), fromTurnSeq: opt(seq), toTurnSeq: opt(seq),
          fromClockMs: opt(num()), toClockMs: opt(num()), placeSubtreeId: opt(str()), speakerIds: opt(arr(str())),
          entityIds: opt(arr(str())), blueprintId: opt(str()), branchScope: opt(oneOf(["current", "all"])),
          queryEmbedding: opt(embedding),cursor:opt(str()), limit: opt(int({ minimum: 1, maximum: 50 })),
        })
      }),
      fn: (_ctx, input) => hybridSearch(sql, input.scope, input.ask),
    }),
    article: defineAsyncOp({
      ...limits, name: "wiki.article", plane: "control-main",
      inputSchema: obj({ scope, ask: obj({ ...lens, slugOrHandle: str(),placeId:opt(str()), compareTurnSeq: opt(seq) }) }),
      fn: (_ctx, input) => compileWikiArticle(sql, input.scope, { ...input.ask, macroEvaluator }),
    }),
    simulate: defineAsyncOp({
      ...limits, name: "wiki.simulate", plane: "control-main",
      inputSchema: obj({
        scope, ask: obj({
          sampleText: str(),asOfStateSeq:opt(seq),seatId:opt(str()),seatRole:opt(str()),collectiveIds:opt(arr(str())),
          originLensIds:opt(arr(str())),recalledEntityIds:opt(arr(str())),turnSeq: seq, worldClockMs: num(), sceneId: opt(str()), placeId: opt(str()),
          presentEntityIds: opt(arr(str())), blueprintIds: opt(arr(str())), horizonIds: opt(arr(str())),
          priorTurns: opt(arr(str())), queryEmbedding: opt(embedding), semanticHits: opt(arr(str())), manualSlugs: opt(arr(str())),
          audience: opt(oneOf(["company", "narrator", "gm", "public_cast"])),
        })
      }),
      fn: (_ctx, input) => simulateBeatActivation(sql, input.scope, { ...input.ask, macroEvaluator }),
    }),
  };
}
const worker = { ...limits, moduleUrl: import.meta.url, memoryBudgetMiB: 96, maxInputBytes: 4194304 };
export const editWikiArticleOp = defineAsyncOp({
  ...worker, name: "wiki.edit", plane: "worker-actor",
  inputSchema: obj({
    connectionUrl: str(), scope, article: obj({
      slug: str(), title: str(), markdownTemplate: str(), humanHandle: opt(str()), entityId: opt(str()), collectionId: opt(str()),
      publicTitle:opt(str()), publicSlug:opt(str()), needsPublicReview:opt(bool()),
      epistemicTier:opt(oneOf(["objective_truth","meta_secret","shared_belief"])),tier3Scope:opt(tier3SharedBeliefScopeSchema),
      nativeActivation:opt(nativeCanonActivationSchema),retconFence:opt(obj({
        fenceId:opt(str()),supersededClaim:str(),canonicalTruth:str(),effectiveTurnSeq:seq,
        visibility:oneOf(["public_continuity","behind_curtain"]),entityRefs:arr(str()),
      })), layer: opt(oneOf([1, 2])), expectedHeadSeq: seq,
      membraneAcl: opt(obj({
        visibility: oneOf(["public", "restricted", "secret"]), knownSeatIds: opt(arr(str())),
        hiddenFromSeatIds: opt(arr(str()))
      })), worldClockMs: opt(num()), takeId: opt(str()),
    })
  }),
  async fn(ctx, input) {
    await using sql = createPostgresPool(input.connectionUrl, { max: 1 });
    return sql.begin(async tx => {
      const result = await upsertWikiArticle(tx, input.scope, input.article);
      ctx.signal.throwIfAborted();
      return result;
    });
  },
});
export const previewWorldUpgradeOp = defineAsyncOp({
  ...worker, name: "wiki.upgrade.preview", plane: "worker-terminal",
  inputSchema: obj({ connectionUrl: str(), scope, after: opt(str()), limit: opt(int({ minimum: 1, maximum: 200 })) }),
  async fn(ctx, input) {
    await using sql = createPostgresPool(input.connectionUrl, { max: 1 });
    ctx.signal.throwIfAborted();
    const page = await previewWorldUpgrade(sql, input.scope, input.after, input.limit);
    return { ...page, changes: [...page.changes] };
  },
});
export const applyWorldUpgradeOp = defineAsyncOp({
  ...worker, name: "wiki.upgrade.apply", plane: "worker-terminal",
  inputSchema: obj({
    connectionUrl: str(), scope, upgrade: obj({
      expectedHeadSeq: seq, expectedCanonRev: seq,
      after: opt(str()), choices: arr(obj({
        kind: oneOf(["article", "entity"]), id: str(),
        choice: oneOf(["keep_played", "pull_world_edit"])
      }), { maxItems: 200 })
    })
  }),
  async fn(ctx, input) {
    await using sql = createPostgresPool(input.connectionUrl, { max: 1 });
    return sql.begin(async tx => {
      const result = await applyWorldUpgrade(tx, input.scope, input.upgrade);
      ctx.signal.throwIfAborted();
      return result;
    });
  },
});
