// CORE §§8.1–8.4, API ch. 6. Real private PostgreSQL 17 branches and viewer cuts.
import { latencyLimit } from "../../scripts/test/limits";
import { afterAll, expect, test } from "bun:test";
import { createRphModels, openaiCompatibleProvider, probePgVector } from "rp-harness";
import { closeV5TestPgCluster, openV5TestDb } from "../helpers/pg-v5";
import {
  createPiEmbeddingDriver, hybridSearch, indexSearchChunk, indexSearchChunksBatch, type SearchAsk, type SearchChunk
} from "../../src/wiki/search";
import { HeadSeqConflictError, SeatForbiddenError, VeilLockedError, type WikiScope } from "../../src/wiki/search/scope";
import { upsertWikiArticle, compileWikiArticle, projectTurnToWikiPhaseB1, manualRule } from "../../src/wiki/compiler";
import { digest } from "../../src/wiki/compiler/markup";
import { macroContext, projection } from "../../src/wiki/compiler/projection";
import { evaluateMacroForAudiences } from "../../src/macros/evaluator/preview";
import { activateBeatCanon, simulateBeatActivation, curateActivatedCanon, promptCacheZone } from "../../src/wiki/activation";
import {
  instantiateWikiTemplate, upsertWikiTemplate, listWikiTemplates, deleteWikiTemplate, getWikiTemplate
} from "../../src/wiki/templates";
import { upsertBranchModule, listBranchModules, toggleBranchModule, upsertWikiCollection } from "../../src/wiki/modules";
import {
  createCanonProposal, resolveCanonProposal, listCanonProposals, previewWorldUpgrade, applyWorldUpgrade,
} from "../../src/wiki/proposals";
import { KernelSupervisor } from "../../src/supervisor";
import { editWikiArticleOp, wikiReadOperations, previewWorldUpgradeOp, applyWorldUpgradeOp, type CanonActivationRule } from "../../src/wiki";

afterAll(closeV5TestPgCluster);
const main: WikiScope = {
  worldId: "w", branchId: "main", realityId: "r1",
  principal: { authenticated: true, principalKind: "owner", seatId: "A", veilPolicy: "open", allowedPostures: ["workshop"] }
};
const down: WikiScope = { ...main, veilState: "down" };
const player: WikiScope = {
  ...main, principal: {
    ...main.principal, principalKind: "seat_player",
    worldId: "w", branchId: "main", allowedPostures: ["table_player"]
  }
};
const child = { ...main, branchId: "other" };
const publicAcl = { visibility: "public" } as const;
const embedding = { modelSlug: "trial-vec", values: [1, 0, 0] };
type Sql = Awaited<ReturnType<typeof openV5TestDb>>["sql"];

async function setup() {
  const db = await openV5TestDb();
  const { sql } = db;
  try {
    await sql`insert into rpe_v5.rpe_world (world_id,title,forged_sovereignty,default_sovereignty,created_at,updated_at)
      values ('w','Islands','{"master":0.5}','{"master":0.5}',0,0)`;
    await sql`insert into rpe_v5.rpe_branch (world_id,branch_id,lineage_path,disposition,label,sovereignty_profile,
      rph_session_id,created_at,updated_at) values ('w','main','main','live','Main','{"master":0.5}','s',0,0)`;
    return db;
  } catch (e) { await db.close(); throw e; }
}
async function fork(sql: Sql, seq: number) {
  await sql`insert into rpe_v5.rpe_branch (world_id,branch_id,parent_branch_id,fork_turn_seq,lineage_path,
    ancestry,disposition,label,head_seq,sovereignty_profile,rph_session_id,created_at,updated_at)
    values ('w','other','main',${seq},'main.other',jsonb_build_array(jsonb_build_object('branchId','main',
      'maxSeq',${seq}::bigint)),'live','Other',${seq},'{"master":0.5}','s2',0,0)`;
}
async function timing(label: string, ms: number, run: () => Promise<unknown>) {
  const samples: number[] = [];
  for (let n = 0; n < 31; n++) {
    const start = performance.now();
    await run();
    samples.push(performance.now() - start);
  }
  const cold = samples.shift()!;
  samples.sort((a, b) => a - b);
  const p95 = samples[28];
  console.log(label, "first", cold.toFixed(2), "p50", samples[14].toFixed(2), "p95", p95.toFixed(2), "ms (30 warm)");
  expect(p95).toBeLessThan(latencyLimit(ms));
}

// Explain the actual bound search, including the mixed-seat predicates and the RRF consumers.
async function searchPlan(sql: Sql, ask: SearchAsk) {
  const prior = sql.options.debug;
  let query = "", values: string[] = [];
  sql.options.debug = (_, text, params) => {
    if (text.startsWith("with recursive")) { query = text; values = params; }
  };
  try { await hybridSearch(sql, player, ask); }
  finally { sql.options.debug = prior; }
  expect(query).toContain("ann as materialized");
  return sql.begin(async tx => {
    await tx`set local hnsw.iterative_scan = 'strict_order'`;
    const [result] = await tx.unsafe("explain (analyze,format json) " + query, values);
    type Node = { "Subplan Name"?: string; "Index Name"?: string; "Actual Rows": number; "Actual Loops": number; Plans?: Node[] };
    function nodes(node: Node): Node[] { return [node, ...node.Plans?.flatMap(nodes) ?? []]; }
    const plan = nodes(result["QUERY PLAN"][0].Plan);
    const cte = (name: string) => plan.find(n => n["Subplan Name"] === "CTE " + name)!;
    expect(nodes(cte("ann")).some(n => n["Index Name"] === "rpe_search_vec_trial-vec_3_hnsw" && n["Actual Loops"] > 0)).toBe(true);
    // The LIMIT's InitPlan counts candidates. Its data child runs only on shortfall.
    return { ann: cte("ann")["Actual Rows"], candidates: cte("candidates")["Actual Rows"], exact: cte("exact")["Actual Rows"],
      scans: cte("exact").Plans!.find(n => !n["Subplan Name"])!["Actual Loops"] };
  });
}

test("scoped RRF ranks, hidden neighbors, HNSW model partition and absent embeddings", async () => {
  await using db = await setup();
  const { sql } = db;
  expect((await probePgVector(sql)).halfvecSupported).toBe(true);
  await sql`update rpe_v5.rpe_branch set head_seq=10`;
  await fork(sql, 4);
  const chunk: SearchChunk = {
    worldId: "w", branchId: "main", realityId: "r1", stateSeq: 4, worldClockMs: 0.5,
    layer: 2, sourceKind: "beat", sourceId: "a", titleOrHandle: "Harbor", bodyText: "Horses were running",
    membraneAcl: publicAcl, embedding, entityIds: ["horse"], placeId: "stable", speakerId: "A", blueprintId: "bp"
  };
  await indexSearchChunksBatch(sql, [chunk, {
    ...chunk, sourceId: "b", worldClockMs: 0.25, titleOrHandle: "Depot", bodyText: "Hay",
    embedding: { ...embedding, values: [-1, 0, 0] }
  }]);
  const bulk = Array.from({ length: 1536 }, (_, i) => ({
    ...chunk, turnSeq: 1, sourceId: "filler" + i, titleOrHandle: "Platform", bodyText: "Empty benches",
    embedding: { ...embedding, values: [1, 0.001 * i + 0.1, 0.02 * (i % 13)] },
  }));
  await indexSearchChunksBatch(sql, bulk);
  // This partition also hosts a larger world. Its rows are never in this seat's cut.
  await sql`with others as (
    insert into rpe_v5.rpe_search_chunk (chunk_id,world_id,branch_id,reality_id,turn_seq,world_clock_ms,
      layer,source_kind,source_id,membrane_acl,body_text)
    select gen_random_uuid(),'away','main','r1',1,1,2,'beat',i::text,'{"visibility":"public"}','Away'
    from generate_series(1,6000) i limit 6000 returning chunk_id,source_id
  ) insert into rpe_v5."rpe_search_vec_trial-vec_3" select chunk_id,
    array[cos(source_id::int*0.19),sin(source_id::int*0.19),cos(source_id::int*0.3)]::halfvec from others limit 6000`;
  await sql`analyze rpe_v5.rpe_search_chunk`;
  await sql`analyze rpe_v5."rpe_search_vec_trial-vec_3"`;
  const ask = { query: "run", queryEmbedding: embedding };
  await timing("HNSW partition", 15, () => hybridSearch(sql, main, ask));
  const before = await hybridSearch(sql, player, ask);
  expect(before.modalitiesUsed).toEqual(["lexical_trgm", "semantic", "coordinates", "causal_graph"]);
  const first = await hybridSearch(sql, player, { ...ask, limit: 1 });
  const next = await hybridSearch(sql, player, { ...ask, cursor: first.nextCursor!, limit: 4 });
  expect([...first.items, ...next.items]).toEqual(before.items.slice(0, 5));
  await expect(hybridSearch(sql, player, { ...ask, cursor: "NaN/0" })).rejects.toThrow();
  expect(before.items[0].sourceId).toBe("a");
  expect(before.items[0].score).toBeCloseTo(3 / 61, 10);
  expect((await sql`select 1 from pg_indexes where schemaname='rpe_v5' and tablename='rpe_search_vec_trial-vec_3'
    and indexdef like '%USING hnsw%' limit 2`).length).toBe(1);
  await indexSearchChunksBatch(sql, [{ ...chunk, layer: 4, sourceId: "horizon" },
  { ...chunk, sourceId: "other reality", realityId: "r2" }, { ...chunk, sourceId: "future", stateSeq: 11 },
  { ...chunk, sourceId: "secret", layer: 1, membraneAcl: { visibility: "secret", knownSeatIds: ["B"] } },
  { ...chunk, sourceId: "child", branchId: "other" }, { ...chunk, sourceId: "world", worldId: "other" }]);
  expect(await hybridSearch(sql, player, ask)).toEqual(before);
  expect(await searchPlan(sql, ask)).toEqual({ ann: 800, candidates: 200, exact: 0, scans: 0 });
  await timing("mixed ACL", 15, () => hybridSearch(sql, player, ask));
  const recent = { ...ask, fromTurnSeq: 4 };
  expect(await searchPlan(sql, recent)).toEqual({ ann: 800, candidates: 1, exact: 1, scans: 1 });
  expect((await hybridSearch(sql, player, recent)).items.map(h => [h.sourceId, h.ranks.semantic])).toEqual([["a", 1], ["b", 2]]);
  expect(await searchPlan(sql, { ...recent, fromClockMs: 0.5 })).toEqual({ ann: 800, candidates: 1, exact: 0, scans: 0 });
  await sql.begin(async tx => {
    await tx`set local hnsw.iterative_scan = 'off'`;
    expect(await hybridSearch(tx, player, ask)).toEqual(before);
    expect((await tx`select current_setting('hnsw.iterative_scan') mode`)[0].mode).toBe("off");
  });
  await expect(hybridSearch(sql, player, { query: "", layers: [4] })).rejects.toBeInstanceOf(SeatForbiddenError);
  await expect(hybridSearch(sql, down, { query: "", layers: [4] })).rejects.toBeInstanceOf(VeilLockedError);
  const three = await hybridSearch(sql, down, {
    query: "harbor", layers: [2], placeSubtreeId: "stable", speakerIds: ["A"],
    fromClockMs: 0.5, toClockMs: 0.5, entityIds: ["horse"], blueprintId: "bp", fromTurnSeq: 4, toTurnSeq: 4
  });
  expect(three.modalitiesUsed).toEqual(["lexical_trgm", "coordinates", "causal_graph"]);
  expect(three.items.map(c => c.sourceId)).toEqual(["a"]);
  expect((await hybridSearch(sql, down, { query: "run", asOfTurnSeq: 3 })).items).toHaveLength(0);
  // The newer hit ranks second lexically and first by coordinates. Both
  // hits have the same RRF score, so only the ascending UUID breaks the tie.
  const tied = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"];
  await indexSearchChunksBatch(sql, tied.map((chunkId, i) => ({
    ...chunk, chunkId, embedding: undefined, turnSeq: 5 + i, bodyText: "quartz",
  })));
  const page = await hybridSearch(sql, player, { query: "quartz", limit: 1 });
  const tail = await hybridSearch(sql, player, { query: "quartz", cursor: page.nextCursor!, limit: 1 });
  expect([page.items[0].chunkId, tail.items[0].chunkId]).toEqual(tied);
  expect(tail.items[0].score).toBe(page.items[0].score);
  expect(tail.nextCursor).toBeNull();
  await sql`drop extension vector cascade`;
  expect((await hybridSearch(sql, down, ask)).modalitiesUsed).toEqual(three.modalitiesUsed);
});

test("editorial versions, secret ranges, graph, historical handle, forks and lenses", async () => {
  await using db = await setup();
  const { sql } = db;
  const a = { slug: "harbor", title: "Harbor", entityId: "h", humanHandle: "H1", markdownTemplate: "Old wharf" };
  await upsertWikiArticle(sql, main, a);
  const b = { slug: "ship", title: "Ship", markdownTemplate: 'See [[H1#East|Port]]. {{#secret known="B"}}Buried   crown [[Vault]]{{/secret}}' };
  await upsertWikiArticle(sql, main, b);
  await fork(sql, 2);
  const read = { slugOrHandle: "H1" };
  await timing("wiki", 10, () => compileWikiArticle(sql, main, read));
  expect((await compileWikiArticle(sql, main, read)).backlinks).toEqual(["ship"]);
  const secret = (await sql`select * from rpe_v5.rpe_secret_twin_hash limit 1`)[0];
  expect(secret.norm_sha256).toBe(digest("Buried crown [[Vault]]"));
  expect(secret.known_seat_ids).toEqual(["B"]);
  const ship = { slugOrHandle: "ship" };
  const visible = await compileWikiArticle(sql, player, ship);
  expect(visible.links).toEqual([{ target: "H1", section: "East", label: "Port" }]);
  expect(visible.markdown).not.toContain("crown");
  expect((await compileWikiArticle(sql, main, { ...ship, lens: "omniscient" })).markdown).toContain("crown");
  expect((await compileWikiArticle(sql, main, { ...ship, lens: "character", characterSeatId: "B" })).markdown).toContain("crown");
  await expect(compileWikiArticle(sql, down, { ...ship, lens: "omniscient" })).rejects.toBeInstanceOf(VeilLockedError);
  await expect(compileWikiArticle(sql, player, { ...ship, lens: "character", characterSeatId: "B" })).rejects.toBeInstanceOf(SeatForbiddenError);
  expect((await hybridSearch(sql, player, { query: "crown" })).items).toHaveLength(0);
  await upsertWikiArticle(sql, main, { ...a, markdownTemplate: "New [[ship]]" });
  await upsertWikiArticle(sql, main, { ...b, markdownTemplate: "No links" });
  const result = await compileWikiArticle(sql, main, { ...read, compareTurnSeq: 2 });
  expect(result.turnDiff?.before).toBe("Old wharf");
  expect(result.markdown).toBe("New [[ship]]");
  expect(result.backlinks).toEqual([]);
  expect((await compileWikiArticle(sql, main, { ...read, asOfTurnSeq: 2 })).backlinks).toEqual(["ship"]);
  expect((await compileWikiArticle(sql, child, read)).markdown).toBe("Old wharf");
  expect((await sql`select * from rpe_v5.rpe_secret_twin_hash limit 1`).length).toBe(0);
  expect((await hybridSearch(sql, main, { query: "crown" })).items).toHaveLength(0);
  expect((await hybridSearch(sql, child, { query: "crown" })).items).toHaveLength(1);
  await expect(upsertWikiArticle(sql, main, { ...a, expectedHeadSeq: 1 })).rejects.toBeInstanceOf(HeadSeqConflictError);
});

test("Wiki and audience previews render typed amounts only through visible component fields", async () => {
  await using db = await setup();
  const { sql } = db;
  const markdownTemplate = '{{bp.coin.purse.balance | format}} and {{bp.coin.purse.estimate}} {{bp.coin.purse.other | "?"}}';
  await upsertWikiArticle(sql, main, { slug: "purse", title: "Purse", markdownTemplate });
  await sql`insert into rpe_v5.rpe_blueprint_component values
    ('w','main','r1','coin','purse','A',1,'1','{
      "membraneAcl":{"visibility":"restricted","knownSeatIds":["A"]},
      "balance":{"kind":"exact","value":12,"unit":"crowns"},
      "estimate":{"kind":"vague","band":"modest","prose":"a handful of silver"},
      "other":{"kind":"vague","prose":"untyped"}
    }')`;
  const expected = "12 crowns and a handful of silver ?";
  expect((await compileWikiArticle(sql, player, { slugOrHandle: "purse" })).markdown).toBe(expected);
  const view = { seat: "A", omniscient: true };
  const resolver = await projection(sql, main, view, 1, [markdownTemplate], ["A", "B"]);
  const previews = evaluateMacroForAudiences(markdownTemplate, macroContext(main, view, 1, "purse"),
    ["omniscient", "character:A", "character:B"], resolver);
  expect(previews.map(p => p.resolvedText)).toEqual([expected, expected, " and  ?"]);
  expect(previews[2].sourceChips).toHaveLength(0);
  await upsertWikiArticle(sql, main, {
    slug: "record", title: "Record", markdownTemplate: '{{#secret known="B"}}a handful of silver{{/secret}}',
  });
  expect((await compileWikiArticle(sql, player, { slugOrHandle: "purse" })).markdown).toBe("12 crowns and  ?");
});

test("B1 indexes one changed entity and observed receipt without rewriting a human article", async () => {
  await using db = await setup();
  const { sql } = db;
  await upsertWikiArticle(sql, main, { slug: "inn", title: "Inn", entityId: "inn", markdownTemplate: "Original text" });
  await sql`update rpe_v5.rpe_branch set head_seq=2`;
  const id = crypto.randomUUID();
  await sql`insert into rpe_v5.rpe_kernel_receipt (receipt_id,world_id,branch_id,reality_id,turn_seq,take_id,
    world_clock_ms,actor_seat,op_kind,target_entity_ids,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
    values (${id},'w','main','r1',2,'one',2.5,'B','arrival','{inn}','{}','{}','Arrived from [[Hill]]','{}',1)`;
  await sql`insert into rpe_v5.rpe_cast_sensory_inbox (sensory_id,branch_id,reality_id,actor_id,turn_seq,
    beat_index,source_receipt_id,clarity,perceived_text,encoding_state)
    select gen_random_uuid(),'main','r1',actor,2,0,${id},'clear','Arrival','consolidated' from unnest('{A,B}'::text[]) actor limit 2`;
  await sql`insert into rpe_v5.rpe_blueprint_component values
    ('w','main','r1','map','room','inn',2,'1','{"guests":3}')`;
  const change = {
    turnSeq: 2, changedEntityIds: ["inn"], receiptAcl: { [id]: publicAcl }, locks: [
      {
        worldId: "w", branchId: "main", lockId: "m", subject: "inn", status: "locked", scopeTags: ["inn"],
        forbiddenResolutionClaims: ["The answer"], lockedBy: "owner"
      }]
  } as const;
  await projectTurnToWikiPhaseB1(sql, main, change);
  expect((await projectTurnToWikiPhaseB1(sql, main, change)).receiptIds).toEqual([id]);
  const page = await compileWikiArticle(sql, main, { slugOrHandle: "inn", lens: "omniscient" });
  expect(page.markdown).toBe("Original text");
  expect(page.timeline).toHaveLength(1);
  expect(page.timeline[0].receiptId).toBe(id);
  expect(page.protectedUnknowns[0].status).toBe("locked");
  expect(page.infobox.bindings[0].state).toEqual({ guests: 3 });
  await sql`update rpe_v5.rpe_blueprint_component set turn_seq=3,data_jsonb='{"guests":6}'`;
  expect((await compileWikiArticle(sql, main, { slugOrHandle: "inn", asOfTurnSeq: 2, lens: "omniscient" }))
    .infobox.bindings[0].state).toEqual({ guests: 3 });
  expect((await compileWikiArticle(sql, player, { slugOrHandle: "inn" })).infobox.bindings).toEqual([]);
  const old = await compileWikiArticle(sql, main, { slugOrHandle: "inn", asOfTurnSeq: 1 });
  expect(old.timeline).toEqual([]);
  expect(old.protectedUnknowns).toEqual([]);
  expect((await sql`select to_slug from rpe_v5.rpe_wiki_backlink limit 1`)[0].to_slug).toBe("Hill");
  const hit = (await hybridSearch(sql, player, { query: "arrived" })).items[0];
  expect(hit.receiptIds).toEqual([id]);
  expect(hit.witnessIds).toEqual(["A"]);
  expect(hit.ranks.causal_graph).toBe(1);
  expect(hit.receiptDiffs).toBeUndefined();
  const ownerHit = (await hybridSearch(sql, main, { query: "arrived" })).items[0];
  expect(ownerHit.receiptDiffs?.[0]).toEqual({ receiptId: id, opKind: "arrival", before: {}, after: {} });
  expect(ownerHit.witnessIds).toEqual(["A", "B"]);
  const hidden = crypto.randomUUID();
  await sql`insert into rpe_v5.rpe_kernel_receipt (receipt_id,world_id,branch_id,reality_id,turn_seq,take_id,
    world_clock_ms,actor_seat,op_kind,target_entity_ids,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
    values (${hidden},'w','main','r1',2,'one',2.5,'B','reason','{inn}','{}',
      '{"membraneAcl":{"visibility":"secret"}}','Hidden reason','{}',1)`;
  await sql`insert into rpe_v5.rpe_cast_sensory_inbox (sensory_id,branch_id,reality_id,actor_id,turn_seq,
    beat_index,source_receipt_id,clarity,perceived_text,encoding_state)
    values (gen_random_uuid(),'main','r1','A',2,0,${hidden},'muffled','A rustle','consolidated')`;
  await projectTurnToWikiPhaseB1(sql, main, change);
  expect([...(await hybridSearch(sql, player, { query: "arrived" })).items]).toEqual([hit]);
  await expect(upsertWikiArticle(sql, main, { slug: "inn", title: "Inn", markdownTemplate: "The answer" }))
    .rejects.toMatchObject({ code: "protected_unknown_locked" });
});

test("B1 pages all receipts in a single beat without losing backlinks at the boundary", async () => {
  await using db = await setup();
  const { sql } = db;
  await sql`insert into rpe_v5.rpe_kernel_receipt (receipt_id,world_id,branch_id,reality_id,turn_seq,take_id,
      world_clock_ms,actor_seat,op_kind,target_entity_ids,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
    select gen_random_uuid(),'w','main','r1',1,'one',0,'A','arrival','{pier}','{}','{}','From [[Hill]]','{}',1
    from generate_series(1,201) limit 201`;
  const result = await projectTurnToWikiPhaseB1(sql, main, { turnSeq: 1, changedEntityIds: ["pier"] });
  expect(new Set(result.receiptIds).size).toBe(201);
  expect(result.backlinks).toHaveLength(201);
  expect((await sql`select count(*)::int n from rpe_v5.rpe_wiki_backlink where to_slug='Hill'`)[0].n).toBe(201);
  expect((await sql`select count(*)::int n from rpe_v5.rpe_search_chunk where source_kind='receipt'`)[0].n).toBe(201);
});

const beat = { sampleText: "Rain falls softly", turnSeq: 20, worldClockMs: 200 };
function activated(slug: string, rule: Partial<CanonActivationRule>, markdownTemplate = slug) {
  return { slug, title: slug, markdownTemplate, activationRule: { ...manualRule, mode: "triggered" as const, ...rule } };
}
test("simulator and opening agree on seeds, graph, lexical rules, recursion and D33", async () => {
  await using db = await setup();
  const { sql } = db;
  await upsertWikiArticle(sql, main, activated("bound", { mode: "graph_bound", boundEntityIds: ["gate"] }, "[[step1]]"));
  for (let i = 1; i <= 5; i++) await upsertWikiArticle(sql, main, activated("step" + i,
    { recursion: { ...manualRule.recursion, cascadeOnly: true } }, "[[step" + (i + 1) + "]]"));
  const keys = { primaryKeys: ["rain"], wholeWord: true, secondaryKeys: ["falls", "softly"] };
  await upsertWikiArticle(sql, main, activated("all", { ...keys, secondaryLogic: "AND_ALL", promptSlot: "WORLD_LAW" }));
  await upsertWikiArticle(sql, main, activated("not", { ...keys, secondaryLogic: "NOT_ANY", promptSlot: "POST_HISTORY_CRAFT" }));
  await upsertWikiArticle(sql, main, activated("semantic", { mode: "semantic_only", vectorSemanticEnabled: true }));
  await upsertWikiArticle(sql, main, activated("never", { mode: "always_on", probability: 0 }));
  for (const slug of ["one", "two"]) await upsertWikiArticle(sql, main, activated(slug,
    { mode: "always_on", inclusionGroup: { groupId: "g", weight: 1, priority: 1 } }));
  await upsertWikiArticle(sql, main, { ...activated("vault", { mode: "always_on" }), membraneAcl: { visibility: "secret" } });
  await sql`update rpe_v5.rpe_branch set head_seq=20`;
  const input = { ...beat, placeId: "gate", semanticHits: ["semantic"] };
  const sim = await simulateBeatActivation(sql, down, input);
  expect(sim.membraneExcludedSlugs).toBe(1);
  expect(sim.activated.find(a => a.slug === "bound")?.trigger).toBe("graph_bound");
  expect(sim.activated.filter(a => a.trigger === "recursive").map(a => a.depth)).toEqual([1, 2, 3, 4]);
  expect(sim.activated.find(a => a.slug === "all")?.cacheZone).toBe(1);
  expect(sim.activated.find(a => a.slug === "semantic")?.trigger).toBe("semantic");
  expect(sim.activated.filter(a => ["one", "two"].includes(a.slug))).toHaveLength(1);
  expect(sim.activated.some(a => ["not", "vault", "never", "step5"].includes(a.slug))).toBe(false);
  expect(sim.zone2Tokens).toBeGreaterThan(0);
  expect((await sql`select * from rpe_v5.rpe_wiki_activation_state limit 1`).length).toBe(0);
  expect(await activateBeatCanon(sql, down, input)).toEqual(sim);
  expect(await activateBeatCanon(sql, down, input)).toEqual(sim);
  const dry = await simulateBeatActivation(sql, down, { ...beat, sampleText: "rain" });
  expect(dry.activated.find(a => a.slug === "not")?.cacheZone).toBe(3);
  expect(dry.activated.some(a => a.slug === "all")).toBe(false);
  expect(promptCacheZone("OUTLET:law")).toBe(2);
  expect(promptCacheZone("CRAFT_VOICE")).toBe(1);
  const opening = curateActivatedCanon(20, sim.activated);
  const next = curateActivatedCanon(20, sim.activated, { bound: "keep", all: "drop_to_ref" }, opening);
  expect(opening.entries.every(e => e.full)).toBe(true);
  expect(next.entries.find(e => e.slug === "all")?.text).toBe("[[all|all]]");
  expect(next.entries.filter(e => e.full).map(e => e.slug)).toEqual(["bound"]);
  expect(curateActivatedCanon(20, sim.activated, { all: "bring_back" }, next).entries.find(e => e.slug === "all")?.full).toBe(true);
});

test("Pi provider batches and live queries share a partition, with no model falling back to three modes", async () => {
  await using db = await setup();
  const { sql } = db;
  const models = createRphModels();
  const model = { id: "colors", provider: "local", api: "word-counts", baseUrl: "local:colors" };
  const context = { signal: new AbortController().signal, session: "library" };
  const absent = createPiEmbeddingDriver(models);
  expect(absent).toBeUndefined();
  const driver = createPiEmbeddingDriver(models, model, 2)!;
  await expect(driver.embedQuery(context, "blue")).rejects.toThrow("embedding_provider_unavailable");
  // An in-process word frequency model exercises the Pi registry without external calls.
  models.setProvider({
    ...openaiCompatibleProvider(), id: model.provider,
    auth: { apiKey: { name: "Local", async resolve() { return { auth: {}, source: "local" }; } } },
    async embed(target, input, options) {
      expect(target).toEqual(model);
      expect(options.dimensions).toBe(2);
      const texts = typeof input === "string" ? [input] : input;
      return { embeddings: texts.map(text => ["blue", "red"].map(color => text.split(" ").filter(w => w === color).length)) };
    },
  });
  const texts = ["red flag", "blue blue sky"];
  const vectors = await driver.embedMany(texts);
  const queryEmbedding = await driver.embedQuery(context, "blue");
  expect(vectors[1]).toEqual({ modelSlug: queryEmbedding.modelSlug, values: [2, 0] });
  await indexSearchChunksBatch(sql, texts.map((bodyText, i) => ({
    worldId: "w", branchId: "main", realityId: "r1", stateSeq: 0, worldClockMs: 0, layer: 1,
    sourceId: String(i), sourceKind: "beat", bodyText, membraneAcl: publicAcl, embedding: vectors[i],
  })));
  const hit = await hybridSearch(sql, player, { query: "blue", queryEmbedding });
  expect(hit.items[0].ranks.semantic).toBe(1);
  expect(hit.items[0].bodyText).toBe(texts[1]);
  const plain = await hybridSearch(sql, player, { query: "blue", queryEmbedding: await absent?.embedQuery(context, "blue") });
  expect(plain.modalitiesUsed).toEqual(["lexical_trgm", "coordinates", "causal_graph"]);
  await expect(driver.embedQuery({ signal: AbortSignal.abort() }, "blue")).rejects.toMatchObject({ name: "AbortError" });
  await expect(driver.embedQuery(context, "green")).rejects.toThrow("Invalid embedding");
});

test("semantic activation follows the visible 3072-dimensional model and ignores an absent model", async () => {
  await using db = await setup();
  const { sql } = db;
  const queryEmbedding = { modelSlug: "long", values: Array.from({ length: 3072 }, (_, i) => i ? 0 : 1) };
  for (const slug of ["clear", "private"]) {
    const article = activated(slug, { mode: "semantic_only", vectorSemanticEnabled: true });
    const membraneAcl = slug === "clear" ? publicAcl : { visibility: "secret" } as const;
    const { receiptId, turnSeq } = await upsertWikiArticle(sql, main, { ...article, membraneAcl });
    const [stored] = await sql`select membrane_acl from rpe_v5.rpe_search_chunk where chunk_id=${receiptId} limit 1`;
    await indexSearchChunk(sql, {
      chunkId: receiptId, worldId: "w", branchId: "main", realityId: "r1", stateSeq: turnSeq, worldClockMs: 0, layer: 1,
      sourceKind: "wiki", sourceId: slug, titleOrHandle: slug, bodyText: slug,
      membraneAcl: stored.membrane_acl, embedding: queryEmbedding
    });
  }
  const input = { ...beat, queryEmbedding };
  expect((await simulateBeatActivation(sql, main, input)).activated.map(a => a.slug)).toEqual(["clear", "private"]);
  const visible = await simulateBeatActivation(sql, player, input);
  expect(visible.activated.map(a => [a.slug, a.trigger])).toEqual([["clear", "semantic"]]);
  expect(visible.membraneExcludedSlugs).toBeNull();
  expect((await simulateBeatActivation(sql, main, { ...beat, queryEmbedding: embedding })).activated).toEqual([]);
});

test("fork inherits sticky activation until expiry, then rests without mutating trunk", async () => {
  await using db = await setup();
  const { sql } = db;
  await upsertWikiArticle(sql, main, activated("rain", {
    primaryKeys: ["rain"],
    persistence: { kind: "turns", value: 2, cooldownTurns: 2 }
  }));
  await activateBeatCanon(sql, main, { ...beat, turnSeq: 1 });
  await fork(sql, 1);
  await sql`update rpe_v5.rpe_branch set head_seq=2 where branch_id='other'`;
  const linger = await activateBeatCanon(sql, child, { ...beat, turnSeq: 2, sampleText: "Dry" });
  expect(linger.activated[0].trigger).toBe("sticky_linger");
  for (const turnSeq of [3, 4]) expect((await simulateBeatActivation(sql, child, { ...beat, turnSeq })).activated).toEqual([]);
  expect((await simulateBeatActivation(sql, child, { ...beat, turnSeq: 5 })).activated[0].trigger).toBe("keyword");
  expect((await sql`select * from rpe_v5.rpe_wiki_activation_state where branch_id='main' limit 2`).length).toBe(1);
});

test("dossier stamping binds seven interlinked articles at one revision and rolls back collisions", async () => {
  await using db = await setup();
  const { sql } = db;
  const input = { templateId: "estate", slugPrefix: "hill", handlePrefix: "E", title: "Hill", entityId: "estate", entityBindings: { grounds: "lawn" } };
  const stamped = await instantiateWikiTemplate(sql, main, input);
  expect(stamped.articles.map(a => a.humanHandle)).toEqual(["E01", "E02", "E03", "E04", "E05", "E06", "E07"]);
  expect((await compileWikiArticle(sql, main, { slugOrHandle: "E01" })).backlinks).toHaveLength(6);
  expect((await compileWikiArticle(sql, main, { slugOrHandle: "E02" })).entityId).toBe("lawn");
  const custom = {
    templateId: "custom", title: "Layout", articles: [
      { key: "first", title: "Door", markdown: "Panel", links: ["history"] },
      { key: "history", title: "History", markdown: "History", links: [] },
    ]
  };
  await upsertWikiTemplate(sql, main, custom);
  expect(await getWikiTemplate(sql, main, "custom")).toEqual(custom);
  expect(await listWikiTemplates(sql, main)).toHaveLength(4);
  await expect(instantiateWikiTemplate(sql, main, { ...input, templateId: "custom", handlePrefix: "Z" })).rejects.toThrow();
  expect(await sql`select * from rpe_v5.rpe_wiki_article limit 8`).toHaveLength(7);
  expect(Number((await sql`select head_seq from rpe_v5.rpe_branch limit 1`)[0].head_seq)).toBe(1);
  await deleteWikiTemplate(sql, main, "custom");
  expect(await listWikiTemplates(sql, main)).toHaveLength(3);
});

test("branch packs activate the collection and overlays together, never write minds and restore sovereignty", async () => {
  await using db = await setup();
  const { sql } = db;
  await upsertWikiArticle(sql, main, { ...activated("mist", { mode: "always_on" }), collectionId: "mist" });
  await upsertWikiCollection(sql, main, { collectionId: "mist", title: "Mist", enabled: false });
  await upsertBranchModule(sql, main, {
    moduleId: "fog", label: "Fog", collectionId: "mist", toneOverlay: { craft: "hush" },
    blueprintActivation: { weather: true }, sovereigntyPreset: { master: 0.9 }
  });
  await fork(sql, 3);
  expect((await listBranchModules(sql, child))[0].estimatedTokens).toBeGreaterThan(0);
  const change = { moduleId: "fog", enabled: true, expectedHeadSeq: 3 };
  const result = await toggleBranchModule(sql, child, change);
  expect(result.blueprintActivation).toEqual({ weather: true });
  expect(result.toneOverlay).toEqual({ craft: "hush" });
  expect((await simulateBeatActivation(sql, child, beat)).activated.map(a => a.slug)).toEqual(["mist"]);
  expect((await simulateBeatActivation(sql, main, beat)).activated).toEqual([]);
  expect((await listBranchModules(sql, main))[0].enabled).toBe(false);
  await expect(toggleBranchModule(sql, child, change)).rejects.toBeInstanceOf(HeadSeqConflictError);
  expect((await sql`select sovereignty_profile from rpe_v5.rpe_branch order by branch_id limit 3`)
    .map(r => r.sovereignty_profile.master)).toEqual([0.5, 0.9]);
  expect((await toggleBranchModule(sql, child, { moduleId: "fog", enabled: false })).profile.master).toBe(0.5);
  await upsertBranchModule(sql, main, { moduleId: "late", label: "Late", collectionId: "late", toneOverlay: {} });
  expect((await listBranchModules(sql, child)).map(m => m.moduleId)).toEqual(["fog"]);
  expect(await sql`select * from rpe_v5.rpe_cast_tier1_slot limit 1`).toHaveLength(0);
  expect(await sql`select * from rpe_v5.rpe_cast_tier2_memory limit 1`).toHaveLength(0);
});

test("only one concurrent approval wins, branch upgrades preserve choices and hide secret tracks", async () => {
  await using db = await setup();
  const { sql } = db;
  await fork(sql, 0);
  const a = { slug: "quay", title: "Quay", markdownTemplate: "Played" };
  await upsertWikiArticle(sql, child, a);
  const stage = () => createCanonProposal(sql, child, { slug: "quay", expectedCanonRev: 1 });
  const proposals = [await stage(), await stage()];
  expect(await listCanonProposals(sql, child)).toHaveLength(2);
  const attempts = await Promise.allSettled(proposals.map(p => resolveCanonProposal(sql, child, { ...p, decision: "approve" })));
  expect(attempts.filter(a => a.status === "fulfilled")).toHaveLength(1);
  expect(attempts.find(a => a.status === "rejected")?.reason).toMatchObject({ status: 409, code: "head_seq_conflict" });
  const reject = await createCanonProposal(sql, child, { slug: "quay", expectedCanonRev: 2 });
  expect((await resolveCanonProposal(sql, child, { ...reject, decision: "reject" })).status).toBe("rejected");
  await upsertWikiArticle(sql, main, { ...a, markdownTemplate: "Rebuilt" });
  await upsertWikiArticle(sql, main, { ...a, slug: "vault", title: "Treasure", membraneAcl: { visibility: "secret" } });
  const veiled = { ...child, veilState: "down" } as const;
  const preview = await previewWorldUpgrade(sql, veiled);
  expect(preview.changes.map(c => c.id)).toEqual(["quay"]);
  expect((await previewWorldUpgrade(sql, child)).changes.map(c => c.id)).toEqual(["quay", "vault"]);
  const choice = { kind: "article", id: "quay" } as const;
  const kept = await applyWorldUpgrade(sql, veiled, {
    expectedHeadSeq: preview.headSeq, expectedCanonRev: preview.canonRev,
    choices: [{ ...choice, choice: "keep_played" }]
  });
  expect((await compileWikiArticle(sql, child, { slugOrHandle: "quay" })).markdown).toBe("Played");
  await applyWorldUpgrade(sql, veiled, {
    expectedHeadSeq: kept.headSeq, expectedCanonRev: preview.canonRev,
    choices: [{ ...choice, choice: "pull_world_edit" }]
  });
  expect((await compileWikiArticle(sql, child, { slugOrHandle: "quay" })).markdown).toBe("Rebuilt");
  expect((await previewWorldUpgrade(sql, veiled)).changes).toHaveLength(0);
});

test("worker actor commits, control plane reads, terminal applies one reviewed revision", async () => {
  await using db = await setup();
  await using supervisor = new KernelSupervisor();
  const { sql, connectionUrl } = db;
  await fork(sql, 0);
  const article = { slug: "pier", title: "Pier", markdownTemplate: "A yellow pier.", expectedHeadSeq: 0 };
  await supervisor.dispatch(editWikiArticleOp, { connectionUrl, scope: main, article }, { actorKey: "main" });
  const ops = wikiReadOperations(sql);
  expect((await supervisor.runAsync(ops.article, { scope: main, ask: { slugOrHandle: "pier" } })).markdown).toBe("A yellow pier.");
  expect((await supervisor.runAsync(ops.search, { scope: main, ask: { query: "yellow" } })).items).toHaveLength(1);
  await expect(supervisor.runAsync(ops.search, { scope: main, ask: { query: "", limit: 51 } })).rejects.toThrow();
  const preview = await supervisor.dispatch(previewWorldUpgradeOp, { scope: child, connectionUrl });
  expect(preview.changes[0].id).toBe("pier");
  await supervisor.dispatch(applyWorldUpgradeOp, {
    scope: child, connectionUrl, upgrade: {
      expectedHeadSeq: preview.headSeq, expectedCanonRev: preview.canonRev,
      choices: [{ id: "pier", kind: "article", choice: "pull_world_edit" }],
    }
  });
  expect((await compileWikiArticle(sql, child, { slugOrHandle: "pier" })).markdown).toBe("A yellow pier.");
});

test("hidden ranges, duplicate prose, malformed markers, active POV and macro inputs stay scoped", async () => {
  await using db = await setup();
  const { sql } = db;
  const article = {
    slug: "source", title: "Source", markdownTemplate:
      'A {{#secret known="A,B" hidden_from="A"}}Ruby   ring{{/secret}} {{#secret hidden_from="B"}}Amber{{/secret}}' +
      ' {{#secret known="A"}}Never closed [[Missing]]'
  };
  await upsertWikiArticle(sql, main, article);
  await upsertWikiArticle(sql, main, { slug: "copy", title: "Copy", markdownTemplate: "Ruby ring" });
  await fork(sql, 2);
  const own = await compileWikiArticle(sql, player, { slugOrHandle: "source" });
  expect(own.markdown.trim()).toBe("A  Amber");
  expect(own.links).toEqual([]);
  expect((await compileWikiArticle(sql, player, { slugOrHandle: "copy" })).markdown).toBe("");
  expect((await hybridSearch(sql, down, { query: "ruby" })).items).toHaveLength(0);
  const stepped = { ...main, viewerSeatId: "B" };
  expect((await compileWikiArticle(sql, stepped, { slugOrHandle: "copy" })).markdown).toBe("Ruby ring");
  expect((await compileWikiArticle(sql, stepped, { slugOrHandle: "source" })).markdown.trim()).toBe("A Ruby   ring");
  await expect(compileWikiArticle(sql, stepped, { slugOrHandle: "source", lens: "omniscient" })).rejects.toBeInstanceOf(VeilLockedError);
  await expect(hybridSearch(sql, { ...player, branchId: "other" }, { query: "" })).rejects.toBeInstanceOf(SeatForbiddenError);
  await upsertWikiArticle(sql, main, { slug: "greet", title: "Greet", markdownTemplate: "Hello {{pov.name}}" });
  const greeting = await compileWikiArticle(sql, main, {
    slugOrHandle: "greet", lens: "character", characterSeatId: "B",
    macroEvaluator: (text, ctx) => text.replace("{{pov.name}}", ctx.viewerSeatId)
  });
  expect(greeting.markdown).toBe("Hello B");
  await upsertWikiArticle(sql, main, { ...article, markdownTemplate: "No more marks." });
  expect((await compileWikiArticle(sql, player, { slugOrHandle: "copy", asOfTurnSeq: 2 })).markdown).toBe("");
  expect((await hybridSearch(sql, { ...child, veilState: "down" }, { query: "ruby" })).items).toHaveLength(0);
  const other = { ...main, realityId: "moon" };
  await upsertWikiArticle(sql, other, { slug: "dome", title: "Dome", markdownTemplate: "Reactor" });
  expect((await hybridSearch(sql, { ...player, realityId: "moon" }, { query: "reactor" })).items).toHaveLength(0);
  await expect(compileWikiArticle(sql, { ...player, realityId: "moon" }, { slugOrHandle: "dome" })).rejects.toMatchObject({ code: "not_found" });
  expect((await hybridSearch(sql, other, { query: "reactor" })).items).toHaveLength(1);
});

test("duplicate marks intersect grants, and prior visits must belong to this world", async () => {
  await using db = await setup();
  const { sql } = db;
  await upsertWikiArticle(sql, main, {
    slug: "paired", title: "Pair", markdownTemplate:
      '{{#secret known="A" hidden_from="C"}}Badge{{/secret}}{{#secret known="B"}}Badge{{/secret}}'
  });
  const copy = { slug: "copy", title: "Copy", markdownTemplate: "Badge" };
  await upsertWikiArticle(sql, main, copy);
  expect((await compileWikiArticle(sql, player, { slugOrHandle: "copy" })).markdown).toBe("");
  expect((await hybridSearch(sql, player, { query: "badge" })).items).toHaveLength(0);
  const moon = { ...player, realityId: "moon" };
  await upsertWikiArticle(sql, { ...main, realityId: "moon" }, { slug: "port", title: "Port", markdownTemplate: "Lunar" });
  const id = crypto.randomUUID();
  await sql`insert into rpe_v5.rpe_kernel_receipt (receipt_id,world_id,branch_id,reality_id,turn_seq,take_id,
    world_clock_ms,actor_seat,op_kind,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
    values (${id},'other','main','moon',1,'one',0,'A','arrival','{}','{}','Landed','{}',1)`;
  await sql`insert into rpe_v5.rpe_cast_sensory_inbox (sensory_id,branch_id,reality_id,actor_id,turn_seq,
    beat_index,source_receipt_id,clarity,perceived_text,encoding_state)
    values (gen_random_uuid(),'main','moon','A',1,0,${id},'clear','Landing','consolidated')`;
  expect((await hybridSearch(sql, moon, { query: "lunar" })).items).toHaveLength(0);
  await sql`update rpe_v5.rpe_kernel_receipt set world_id='w' where receipt_id=${id}`;
  expect((await hybridSearch(sql, moon, { query: "lunar" })).items).toHaveLength(1);
});

test("case and depth, AND_ANY, NOT_ALL, recursive keys, weighted groups and scene/clock persistence", async () => {
  await using db = await setup();
  const { sql } = db;
  const keys = { primaryKeys: ["Rain"], caseSensitive: true, wholeWord: true, secondaryKeys: ["cloud", "storm"] };
  await upsertWikiArticle(sql, main, activated("any", { ...keys, secondaryLogic: "AND_ANY", scanDepthTurns: 2 }, "Garden"));
  await upsertWikiArticle(sql, main, activated("notall", { ...keys, secondaryLogic: "NOT_ALL", scanDepthTurns: 1 }));
  await upsertWikiArticle(sql, main, activated("indirect", {
    primaryKeys: ["garden"],
    recursion: { ...manualRule.recursion, cascadeOnly: true, noCascadeOut: true }
  }, "[[barrier]]"));
  await upsertWikiArticle(sql, main, activated("barrier", { recursion: { ...manualRule.recursion, cascadeOnly: true } }));
  for (const [slug, priority] of [["top", 1], ["bottom", 0]] as const) await upsertWikiArticle(sql, main,
    activated(slug, { mode: "always_on", inclusionGroup: { groupId: "g", priority, weight: 1 } }));
  for (const kind of ["scene", "clock_duration"] as const) await upsertWikiArticle(sql, main, activated(kind,
    { primaryKeys: ["garden"], persistence: { kind, value: 10 }, recursion: { ...manualRule.recursion, noCascadeIn: true } }));
  await sql`update rpe_v5.rpe_branch set head_seq=20`;
  const here = { ...beat, sceneId: "s", priorTurns: ["a storm"] };
  const prev = await simulateBeatActivation(sql, main, here);
  expect(prev.activated.map(a => a.slug)).toEqual(["any", "notall", "top", "indirect"]);
  expect((await simulateBeatActivation(sql, main, { ...here, sampleText: "rain Rainy" })).activated.map(a => a.slug)).toEqual(["top"]);
  await activateBeatCanon(sql, main, { ...here, sampleText: "Garden" });
  const sticky = await simulateBeatActivation(sql, main, { ...beat, turnSeq: 21, sceneId: "s", worldClockMs: 209 });
  expect(sticky.activated.filter(a => a.trigger === "sticky_linger").map(a => a.slug)).toEqual(["clock_duration", "scene"]);
  const next = await simulateBeatActivation(sql, main, { ...beat, turnSeq: 21, sceneId: "new", worldClockMs: 210 });
  expect(next.activated.some(a => a.trigger === "sticky_linger")).toBe(false);
});

test("established entity promotion captures its source revision and hides a secret entity on upgrade", async () => {
  await using db = await setup();
  const { sql } = db;
  await fork(sql, 0);
  await sql`update rpe_v5.rpe_branch set head_seq=1 where branch_id='other'`;
  await sql`insert into rpe_v5.rpe_entity_rev (world_id,branch_id,reality_id,entity_id,turn_seq,receipt_id,kind,
    canonical_name,standing,state_json) values ('w','other','r1','hall',1,gen_random_uuid(),'place','Hall','established',
      '{"membraneAcl":{"visibility":"secret"}}')`;
  const p = await createCanonProposal(sql, child, { entityId: "hall", expectedCanonRev: 1 });
  await sql`insert into rpe_v5.rpe_entity_rev (world_id,branch_id,reality_id,entity_id,turn_seq,receipt_id,kind,
    canonical_name,standing,state_json) values ('w','other','r1','hall',2,gen_random_uuid(),'place','Changed','established','{}')`;
  await sql`update rpe_v5.rpe_branch set head_seq=2 where branch_id='other'`;
  await resolveCanonProposal(sql, child, { ...p, decision: "approve" });
  const [ptr] = await sql`select standing,canonical_name from rpe_v5.rpe_kernel_head_ptr where branch_id='main' limit 1`;
  expect(ptr).toEqual({ standing: "canon", canonical_name: "Hall" });
  expect((await previewWorldUpgrade(sql, child)).changes.map(x => x.id)).toEqual(["hall"]);
  expect((await previewWorldUpgrade(sql, { ...child, veilState: "down" })).changes).toHaveLength(0);
});
