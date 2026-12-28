// CORE §§4.2, 5.1, 7.2. The three character-owned tiers. Only explicit warp changes
// lived prose. Search, decay and receipt traversal never evaluate a stored macro.
import type { TransactionSql } from "postgres";
import {
  kernelValidators, type CompetenceEnvelope, type CognitiveProvenance, type MemoryRetention, type SeatTier,
  type EpisodeMode, type Tier2KeystoneMemory, type Tier3GeologicalSelf, type UnderstudyMode,
} from "../../kernel/types";
import { listPendingGrowthProposals } from "../growth";
import {
  checkTurn, historical, isOwnSeat, lineage, recordChanges, onBranch, MembraneForbiddenError, pageSize, requireWriter,
  type ActorKey, type BranchCut, type MindKey, type MindSql, type MindWrite, type SeatCaller,
} from "./access";
import { saveSeat, storedSeat } from "./seat";
import { appendEpisode, episodes, formatEpisodeForPrompt } from "./episodes";
import { writeBelief, actorBeliefFilter, belief, beliefRows } from "./beliefs";
export * from "./seat";
export * from "./episodes";
export * from "./beliefs";
export * from "./strike";

export function trustFlags(p: CognitiveProvenance) {
  return {
    driftWarning: !p.sourceReceiptIds.length && !p.syntheticOrigin,
    dramaticIrony: p.confidence === "certain" && (p.fidelityState === "warped" || p.epistemicChain.hops >= 2),
    selfRationalized: p.syntheticOrigin === "inference" || p.syntheticOrigin === "rationalization",
  };
}

export type LivedMemory = Tier2KeystoneMemory & ReturnType<typeof trustFlags> & {
  episodeId: string; mode: EpisodeMode; rumorHops: number; stateSeq: number; literaryTurnSeq: number | null;
  sourceActorId?: string; sourceEpisodeId?: string;sourceArtifactId?:string;
};

export function memoryColumns(sql: MindSql) {
  return sql`memory_id, branch_id, actor_id, turn_seq, world_clock_ms, subjective_text, emotional_charge,
    retention, provenance, source_receipt_ids, entity_refs, place_id, episode_id, state_seq, literary_turn_seq, mode, rumor_hops, source_actor_id, source_episode_id,source_artifact_id`;
}

export function livedMemory(row: Record<string, any>): LivedMemory {
  const provenance: CognitiveProvenance = { ...row.provenance, sourceReceiptIds: row.source_receipt_ids };
  return {
    episodeId: row.episode_id, mode: row.mode, rumorHops: row.rumor_hops, stateSeq: Number(row.state_seq),
    literaryTurnSeq: row.literary_turn_seq == null ? null : Number(row.literary_turn_seq),
    ...(row.source_artifact_id && {sourceArtifactId:row.source_artifact_id}),
    ...(row.source_actor_id && { sourceActorId: row.source_actor_id }),
    ...(row.source_episode_id && { sourceEpisodeId: row.source_episode_id }),
    actorId: row.actor_id, branchId: row.branch_id, memoryId: row.memory_id,
    worldClockMs: row.world_clock_ms, turnSeq: Number(row.turn_seq), subjectiveText: row.subjective_text,
    emotionalCharge: row.emotional_charge, retention: row.retention, entityRefs: row.entity_refs,
    ...(row.place_id != null && { placeId: row.place_id }), provenance, ...trustFlags(provenance),
  };
}

export type MemoryInput = MindWrite & {
  memoryId?: string;
  turnSeq: number;
  worldClockMs: number;
  subjectiveText: string;
  emotionalCharge: number;
  retention: MemoryRetention;
  provenance: CognitiveProvenance;
  entityRefs?: readonly string[];
  placeId?: string;
};

export async function recordTier2Memory(sql: MindSql, input: MemoryInput) {
  requireWriter(input);
  const { memoryId = crypto.randomUUID(), worldId, branchId, actorId, turnSeq, worldClockMs, subjectiveText,
    emotionalCharge, retention, provenance, entityRefs = [], placeId } = input;
  const memory = { memoryId, branchId, actorId, turnSeq, worldClockMs, subjectiveText, emotionalCharge, retention,
    provenance, entityRefs, ...(placeId != null && { placeId }) };
  if (!kernelValidators.tier2KeystoneMemory.check(memory) || !subjectiveText.trim() || !provenance.agendaLens.trim()
    || (provenance.fidelityState === "warped") !== !!provenance.warpedFrom
    || (provenance.warpedFrom && (!provenance.warpedFrom.priorText.trim() || !provenance.warpedFrom.driftReason.trim()))
    || !Number.isFinite(worldClockMs) || !Number.isFinite(emotionalCharge)) throw new TypeError("Invalid lived memory");
  return onBranch(sql, input, async (tx, head) => {
    const { epistemicChain: chain, syntheticOrigin } = provenance;
    const mode = syntheticOrigin === "dream" ? "dreamed" : syntheticOrigin ? "ingested" :
      chain.hops >= 2 ? "rumor" : chain.sourceSeatId ? "told_by" : chain.mode === "heard" ? "overheard" : "witnessed";
    const stored = await appendEpisode(tx, { ...input, episodeId: memoryId, mode, summaryMd: subjectiveText, sourceActorId: chain.sourceSeatId,
      sourceReceiptIds: provenance.sourceReceiptIds, agendaLens: provenance.agendaLens,
      sensoryFidelity: provenance.fidelityState === "warped" ? "settled" : provenance.fidelityState }, head, provenance);
    return { ...memory, ...trustFlags(provenance), episodeId: memoryId, stateSeq: head, mode,
      rumorHops: stored.rumorHops, literaryTurnSeq: stored.literaryTurnSeq, sourceActorId: stored.sourceActorId };
  });
}

export function memories(sql: MindSql, key: BranchCut, actorId?: string) {
  return sql`${lineage(sql,key)}, memories AS NOT MATERIALIZED (
    SELECT v.*,episode_id AS memory_id,coalesce(literary_turn_seq,0) AS turn_seq,summary_md AS subjective_text,
      coalesce(original_provenance,jsonb_strip_nulls(jsonb_build_object(
        'sourceReceiptIds',source_receipt_ids,'agendaLens',agenda_lens,
        'epistemicChain',jsonb_build_object('mode',CASE mode WHEN 'witnessed' THEN 'firsthand' WHEN 'rumor' THEN 'rumor'
          WHEN 'dreamed' THEN 'inferred' WHEN 'ingested' THEN 'inferred' ELSE 'heard' END,
          'hops',rumor_hops,'sourceSeatId',source_actor_id),
        'syntheticOrigin',CASE mode WHEN 'dreamed' THEN 'dream' WHEN 'ingested' THEN 'ingested_testimony' END,
        'fidelityState',CASE WHEN sensory_fidelity IN ('settled','faded') THEN sensory_fidelity ELSE 'vivid' END,
        'confidence',CASE WHEN mode='witnessed' THEN 'certain' ELSE 'suspects' END))) AS provenance
    FROM (${episodes(sql,key,actorId)}) v
  )`;
}

async function reviseMemories(tx: TransactionSql, key: MindWrite & { turnSeq: number }, changes: {
  memory: LivedMemory; next: { provenance: CognitiveProvenance; subjectiveText: string };
}[]) {
  const revisions = changes.map(({ memory: { memoryId, actorId, provenance, subjectiveText, retention }, next }) => ({
    id: memoryId, actorId, previous: { provenance, subjectiveText, retention }, next: { ...next, retention, sourceReceiptIds: provenance.sourceReceiptIds },
  }));
  await recordChanges(tx, key, "memory", key.turnSeq, revisions);
}

export async function applyMemoryDecay(sql: MindSql, key: MindWrite & {
  turnSeq: number; settleAfterTurns: number; fadeAfterTurns: number;
}) {
  requireWriter(key);
  const { turnSeq, settleAfterTurns, fadeAfterTurns } = key;
  for (const n of [turnSeq, settleAfterTurns, fadeAfterTurns]) checkTurn(n);
  if (fadeAfterTurns <= settleAfterTurns) throw new RangeError("Fading must follow settling");
  const settled = turnSeq - settleAfterTurns, faded = turnSeq - fadeAfterTurns;
  return await onBranch(sql, key, async tx => {
    let count = 0, cursor: string | undefined;
    for (;;) {
      const rows = await tx`WITH ${memories(tx, key, key.actorId)}
        SELECT ${memoryColumns(tx)} FROM memories WHERE actor_id=${key.actorId}
          AND retention='ephemeral' AND emotional_charge<0.65 AND turn_seq<=${settled}
          AND (provenance->>'fidelityState'='vivid' OR (provenance->>'fidelityState'='settled' AND turn_seq<=${faded}))
          ${cursor ? tx`AND memory_id>${cursor}` : tx``} ORDER BY memory_id LIMIT 200`;
      if (!rows.length) return count;
      await reviseMemories(tx, key, rows.map(livedMemory).map(memory => ({
        memory, next: { subjectiveText: memory.subjectiveText,
          provenance: { ...memory.provenance, fidelityState: memory.turnSeq <= faded ? "faded" : "settled" } },
      })));
      count += rows.length;
      if (rows.length < 200) return count;
      cursor = rows.at(-1)!.memory_id;
    }
  });
}

export async function warpTier2Memory(sql: MindSql, input: MindWrite & {
  memoryId: string; subjectiveText: string; turnSeq: number; driftReason: string;
}) {
  requireWriter(input);
  checkTurn(input.turnSeq);
  if (!input.subjectiveText.trim() || !input.driftReason.trim()) throw new TypeError("Missing text or reason");
  return await onBranch(sql, input, async tx => {
    const [row] = await tx`WITH ${memories(tx, input)} SELECT ${memoryColumns(tx)} FROM memories
      WHERE actor_id=${input.actorId} AND memory_id=${input.memoryId} AND turn_seq<=${input.turnSeq}
        AND provenance->>'fidelityState'='settled' LIMIT 1`;
    if (!row) throw new RangeError("A settled memory is required");
    const memory = livedMemory(row);
    const provenance: CognitiveProvenance = { ...memory.provenance, fidelityState: "warped",
      warpedFrom: { priorText: memory.subjectiveText, warpedAtTurnSeq: input.turnSeq, driftReason: input.driftReason } };
    const next = { subjectiveText: input.subjectiveText, provenance };
    await reviseMemories(tx, input, [{ memory, next }]);
    return { ...memory, ...next, ...trustFlags(provenance) };
  });
}

// Undo traverses all dependent actors within the branch. Only the character recall
// tool below is exposed to a cast seat.
export async function findMemoriesByReceiptId(sql: MindSql, key: BranchCut & {
  worldId: string; receiptId: string; afterMemoryId?: string; limit?: number;
}) {
  const rows = await sql`WITH ${memories(sql, key)} SELECT ${memoryColumns(sql)} FROM memories
    WHERE indexed_receipt_ids @> ARRAY[${key.receiptId}]::uuid[] AND source_receipt_ids @> ARRAY[${key.receiptId}]::uuid[]
      AND world_id = ${key.worldId} AND branch_id = ${key.branchId}
      ${key.afterMemoryId ? sql`AND memory_id > ${key.afterMemoryId}` : sql``}
    ORDER BY memory_id LIMIT ${pageSize(key.limit ?? 200)}`;
  return rows.map(livedMemory);
}

export async function recallMemories(sql: MindSql, key: MindKey & SeatCaller & {
  query: string; entityRefs?: readonly string[]; limit?: number;
}) {
  if (!key.actorId || key.callerSeatId !== key.actorId || (key.callerPrincipal && !isOwnSeat(key.callerPrincipal, key)) ||
    (key.callerRole && !["Principal Character", "Ensemble", "Understudy"].includes(key.callerRole))) {
    throw new MembraneForbiddenError();
  }
  const refs = key.entityRefs ?? [];
  const cut=await historical(sql,key),limit=pageSize(Math.min(8,key.limit ?? 8));
  const rows = await sql`WITH ${memories(sql,cut,key.actorId)} SELECT ${memoryColumns(sql)}
      ,(SELECT at_seq FROM cut) recall_seq,(SELECT rid FROM cut) recall_reality
    FROM memories, websearch_to_tsquery('english', ${key.query}) cue
    WHERE world_id = ${key.worldId} AND branch_id = ${key.branchId} AND actor_id = ${key.actorId}
      AND ((edited_text IS NULL AND tsv_en @@ cue) OR to_tsvector('english',edited_text) @@ cue ${refs.length ? sql`OR entity_refs && ${refs}::text[]` : sql``})
    ORDER BY (entity_refs && ${refs}::text[]) DESC, ts_rank_cd(coalesce(to_tsvector('english',edited_text),tsv_en), cue) DESC,
      emotional_charge DESC, turn_seq DESC, memory_id DESC LIMIT ${limit}`;
  const ids=rows.map(r=>r.episode_id);
  const linked=ids.length && limit>1 ? await sql`WITH ${lineage(sql,{...cut,
    asOfStateSeq:Number(rows[0].recall_seq),realityId:rows[0].recall_reality})}
    SELECT b.* FROM (${beliefRows(sql,sql`${key.actorId}`,undefined,{allVisitedRealities:true})}) b
    WHERE b.supporting_episode_ids && ${ids}::uuid[] AND ${actorBeliefFilter(sql)}
    ORDER BY b.state_seq DESC,b.belief_rev_id DESC LIMIT ${limit-1}` : [];
  const seen=new Set<string>();
  let remaining=limit;
  return rows.flatMap(r=>{
    if (!remaining) return [];
    remaining--;
    const memory=livedMemory(r);
    const beliefs=linked.filter(b=>!seen.has(b.belief_rev_id) && b.supporting_episode_ids.includes(memory.episodeId))
      .slice(0,remaining).map(b=>{
        seen.add(b.belief_rev_id);
        const item=belief(b,key.branchId);
        return {...item,sourceLabel:item.epistemicMode};
      });
    remaining-=beliefs.length;
    const subjectiveText=formatEpisodeForPrompt({...memory,summaryMd:memory.subjectiveText});
    return [{...memory,subjectiveText,beliefs}];
  });
}

export interface MemoryPage {
  asOfStateSeq?: number;
  cursor?: string;
  limit?: number;
  asOfTurnSeq?: number;
}

export async function memoryTimeline(sql: MindSql, key: MindKey & MemoryPage) {
  const limit = pageSize(key.limit);
  let before = sql``;
  if (key.cursor !== undefined) {
    const [seq, id, extra] = key.cursor.split("/");
    if (!/^\d+$/.test(seq) || !id || extra !== undefined) throw new RangeError("Invalid memory cursor");
    checkTurn(Number(seq));
    before = sql`AND (turn_seq, memory_id) < (${seq}::bigint, ${id}::uuid)`;
  }
  // Two memory slices can share the API's 256 KiB envelope. Size the bounded
  // candidate page in PG, keeping space for the other lenses and trust flags.
  const rows = await sql`WITH ${memories(sql, await historical(sql,key), key.actorId)}, candidates AS (
      SELECT ${memoryColumns(sql)} FROM memories
      WHERE world_id = ${key.worldId} AND branch_id = ${key.branchId} AND actor_id = ${key.actorId} ${before}
        ${key.asOfStateSeq == null && key.asOfTurnSeq != null ? sql`AND turn_seq <= ${key.asOfTurnSeq}` : sql``}
      ORDER BY turn_seq DESC, memory_id DESC LIMIT ${limit + 1}
    ), sized AS (
      SELECT candidates.*, count(*) OVER () AS available, row_number() OVER (ORDER BY turn_seq DESC, memory_id DESC) AS position,
        sum(octet_length(row_to_json(candidates)::text) + 96)
          OVER (ORDER BY turn_seq DESC, memory_id DESC) AS bytes
      FROM candidates LIMIT ${limit + 1}
    )
    SELECT * FROM sized WHERE bytes <= ${96 * 1024} OR position = 1
    ORDER BY turn_seq DESC, memory_id DESC LIMIT ${limit}`;
  const items = rows.map(livedMemory);
  const last = items.at(-1);
  return { items, nextCursor: last && Number(rows[0].available) > items.length ? `${last.turnSeq}/${last.memoryId}` : null };
}

export type GeologicalCore = Omit<Tier3GeologicalSelf, "actorId" | "pendingGrowthProposals"> & { ideal?: string };
export type Tier3State = Omit<Tier3GeologicalSelf, "pendingGrowthProposals"> & {
  ideal?: string; seatTier: SeatTier; ensembleGroupId: string | null; understudyMode: UnderstudyMode;
  castLineTrusted: boolean; updatedAtTurnSeq: number; livedElapsedMs: number;
  pendingGrowthProposals: Awaited<ReturnType<typeof listPendingGrowthProposals>>;
};
export type SelfInput = MindWrite & {
  self: GeologicalCore; turnSeq: number; speakerColor?: string; competenceEnvelope?: CompetenceEnvelope; seatTier?: SeatTier; ensembleGroupId?: string | null;
  understudyMode?: UnderstudyMode; castLineTrusted?: boolean;
};
export interface SelfRow {
  livedElapsedMs: number;
  seatTier: SeatTier;
  ensembleGroupId: string | null;
  understudyMode: UnderstudyMode;
  castLineTrusted: boolean;
  updatedAtTurnSeq: number;
  payloadJsonb: GeologicalCore;
}

export async function selfRow(sql: MindSql, key: ActorKey): Promise<SelfRow | undefined> {
  const row = await storedSeat(sql, key);
  if (!row) return;
  const { voiceFingerprint, coreConvictions, scarsAndTraumas, instinctiveReflexes, originLensIds, ideal } = row.geologicalSelf;
  const standingGraph = Object.fromEntries(Object.entries(row.geologicalSelf.standingGraph).map(([id, s]) => {
    const { updatedAtStateSeq, ...standing } = s;
    return [id, { ...standing, targetEntityId: id, updatedAtTurnSeq: updatedAtStateSeq }];
  }));
  return { ...{ seatTier: row.seatTier, understudyMode: row.understudyMode, castLineTrusted: row.castLineTrusted },
    ensembleGroupId: row.ensembleGroupId ?? null, updatedAtTurnSeq: row.stateSeq, livedElapsedMs: row.livedElapsedMs,
    payloadJsonb: { voiceFingerprint, coreConvictions, scarsAndTraumas, instinctiveReflexes, originLensIds,
      standingGraph, ...(ideal != null && { ideal }) } };
}

export async function getTier3Self(sql: MindSql, key: ActorKey): Promise<Tier3State | undefined> {
  const row = await selfRow(sql, key);
  if (!row) return;
  const { payloadJsonb, ...settings } = row;
  return { ...payloadJsonb, ...settings, actorId: key.actorId, pendingGrowthProposals: await listPendingGrowthProposals(sql, key) };
}

// All self mutations, including promotions and Author decisions, share the same
// lock, preserve settings and journal the exact state needed by suffix rollback.
export async function writeSelf(tx: TransactionSql, key: MindKey & SeatCaller, turn: number,
  previous: SelfRow | undefined, next: SelfRow, settings?: Pick<SelfInput,"speakerColor" | "competenceEnvelope">) {
  const { seatTier, ensembleGroupId, understudyMode, castLineTrusted, payloadJsonb } = next;
  const old = await storedSeat(tx,key);
  const [cut] = await tx`WITH ${lineage(tx,key)} SELECT at_seq FROM cut LIMIT 1`;
  const head = Number(cut.at_seq);
  const standingGraph = Object.fromEntries(Object.entries(payloadJsonb.standingGraph).map(([id,s]) => {
    const { updatedAtTurnSeq, ...standing } = s;
    const updatedAtStateSeq = previous?.payloadJsonb.standingGraph[id]?.updatedAtTurnSeq === updatedAtTurnSeq
      ? old?.geologicalSelf.standingGraph[id]?.updatedAtStateSeq ?? head : head;
    return [id, { ...standing, updatedAtStateSeq }];
  }));
  await saveSeat(tx, { ...key, literaryTurnSeq: key.literaryTurnSeq === undefined ? turn : key.literaryTurnSeq }, head, old, {
    seatTier, ensembleGroupId, understudyMode, castLineTrusted, speakerColorOklch: settings?.speakerColor,
    competenceEnvelope: settings?.competenceEnvelope, geologicalSelf: { ...old?.geologicalSelf, ...payloadJsonb, standingGraph },
  });
}

export async function upsertTier3Self(sql: MindSql, input: SelfInput) {
  requireWriter(input);
  checkTurn(input.turnSeq);
  const { actorId, seatTier, ensembleGroupId, understudyMode, castLineTrusted, self, turnSeq } = input;
  const { voiceFingerprint, coreConvictions, scarsAndTraumas, instinctiveReflexes, originLensIds, standingGraph } = self;
  const payload = { voiceFingerprint, coreConvictions, scarsAndTraumas, instinctiveReflexes, originLensIds, standingGraph };
  if (!kernelValidators.tier3GeologicalSelf.check({ ...payload, actorId, pendingGrowthProposals: [] })
    || Object.entries(standingGraph).some(([id, s]) => id !== s.targetEntityId)
    || (self.ideal !== undefined && typeof self.ideal !== "string")) throw new TypeError("Invalid geological self");
  return await onBranch(sql, input, async tx => {
    const old = await selfRow(tx, input);
    if (old && !input.explicitShowrunnerEdit && ensembleGroupId !== undefined && old.ensembleGroupId !== ensembleGroupId) throw new MembraneForbiddenError();
    const ideal = self.ideal ?? old?.payloadJsonb.ideal;
    await writeSelf(tx, input, turnSeq, old, {
      seatTier: seatTier ?? old?.seatTier ?? "principal", ensembleGroupId: ensembleGroupId === undefined ? old?.ensembleGroupId ?? null : ensembleGroupId,
      understudyMode: understudyMode ?? old?.understudyMode ?? "off", castLineTrusted: castLineTrusted ?? old?.castLineTrusted ?? false,
      livedElapsedMs: old?.livedElapsedMs ?? 0, updatedAtTurnSeq: turnSeq, payloadJsonb: { ...payload, ...(ideal !== undefined && { ideal }) },
    }, input);
    return await getTier3Self(tx, input);
  });
}

export async function updateStanding(sql: MindSql, input: MindWrite & {
  standing: GeologicalCore["standingGraph"][string];
}) {
  requireWriter(input);
  const s = input.standing;
  checkTurn(s.updatedAtTurnSeq);
  if (!s.targetEntityId || !Number.isFinite(s.trust) || Math.abs(s.trust) > 1 || !Number.isFinite(s.affection)
    || typeof s.leverage !== "string" || typeof s.summary !== "string") throw new TypeError("Invalid standing");
  return await onBranch(sql, input, async (tx, head) => {
    const old = await selfRow(tx, input);
    if (!old) throw new RangeError("Missing geological self");
    await writeSelf(tx, input, s.updatedAtTurnSeq, old, {
      ...old, updatedAtTurnSeq: Math.max(old.updatedAtTurnSeq, s.updatedAtTurnSeq),
      payloadJsonb: { ...old.payloadJsonb, standingGraph: { ...old.payloadJsonb.standingGraph, [s.targetEntityId]: s } },
    });
    await writeBelief(tx, { ...input, subjectKind: "person", subjectId: s.targetEntityId, claimFacet: "standing",
      claimMd: s.summary, stance: "certain", confidenceBps: 10000, epistemicMode: "firsthand", turnSeq: s.updatedAtTurnSeq }, head, true);
    return s;
  });
}

// Zone 1 is a strict allowlist. Use the caller's tokenizer when available, otherwise
// count UTF-8 bytes conservatively. Add whole facts and keep the stored self intact.
export function serializeTier3Self(self: GeologicalCore, countTokens: (value: string) => number = Buffer.byteLength) {
  const prompt: Record<string, unknown> = {};
  const fits = () => countTokens(JSON.stringify(prompt)) <= 1200;
  prompt.voiceFingerprint = self.voiceFingerprint;
  if (!fits()) {
    const chars = Array.from(self.voiceFingerprint);
    let low = 0, high = chars.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      prompt.voiceFingerprint = chars.slice(0, mid).join("");
      if (fits()) low = mid;
      else high = mid - 1;
    }
    prompt.voiceFingerprint = chars.slice(0, low).join("");
  }
  if (self.ideal !== undefined) {
    prompt.ideal = self.ideal;
    if (!fits()) delete prompt.ideal;
  }
  for (const field of ["coreConvictions", "scarsAndTraumas", "instinctiveReflexes", "originLensIds"] as const) {
    const facts: string[] = [];
    prompt[field] = facts;
    if (!fits()) { delete prompt[field]; continue; }
    for (const fact of self[field]) {
      facts.push(fact);
      if (!fits()) { facts.pop(); break; }
    }
  }
  const graph: Record<string, unknown> = Object.create(null);
  prompt.standingGraph = graph;
  if (!fits()) delete prompt.standingGraph;
  else for (const id in self.standingGraph) {
    graph[id] = self.standingGraph[id];
    if (!fits()) { delete graph[id]; break; }
  }
  return JSON.stringify(prompt);
}
