// CORE §§5.1–5.2, 17.7. A single copy-on-write row owns configuration, self and slots.
// Live grants are folded only at read time, so vacating an office takes effect immediately.
import type { TransactionSql } from "postgres";
import { readCut } from "../../kernel/cow/read";
import { listAuthorityGrantsForActor } from "../../kernel/entities/relations";
import { kernelValidators, type CastSeatConfig, type Tier1WorkingSlot } from "../../kernel/types";
import { lineage, seatRow, onBranch, recordChanges, requireWriter, type ActorKey, type MindKey,
  type MindSql, type MindWrite, type SeatCaller, type Viewer, canInspect, isOwnSeat } from "./access";

export type WorkingSlot = Tier1WorkingSlot & { slotIndex: number };
type Fields = Omit<CastSeatConfig, "worldId" | "branchId" | "actorId" | "stateSeq" | "deleted">;
type Changes = Partial<Omit<Fields, "ensembleGroupId" | "playerPersona" | "speakerColorOklch" | "geologicalSelf">> & {
  ensembleGroupId?: string | null; playerPersona?: Fields["playerPersona"] | null; speakerColorOklch?: string | null;
  geologicalSelf?: Omit<Fields["geologicalSelf"], "pendingGrowthProposals"> & Partial<Pick<Fields["geologicalSelf"], "pendingGrowthProposals">>;
};
const emptySelf = { voiceFingerprint: "", coreConvictions: [], scarsAndTraumas: [], instinctiveReflexes: [],
  originLensIds: [], standingGraph: {}, pendingGrowthProposals: [] };

// The supervisor carries these fields across the worker boundary. The API
// maps domain errors by code without a dependency from minds to the server.
class SeatFault extends Error {
  readonly status: 403 | 422;
  constructor(readonly code: "schema_invalid" | "membrane_forbidden", message: string) {
    super(message);
    this.status = code === "membrane_forbidden" ? 403 : 422;
  }
}
function forbidden(): never {
  throw new SeatFault("membrane_forbidden", "This seat cannot access that record.");
}

function standingGraph(graph: Record<string, unknown> | undefined, stateSeq: number) {
  const numeric = (value: unknown) => {
    const n = typeof value === "number" || typeof value === "string" ? Number(value) : NaN;
    return Number.isFinite(n) ? n : 0;
  };
  return Object.fromEntries(Object.entries(graph ?? {}).map(([key, value]) => {
    const entry = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const seq = numeric(entry.updatedAtStateSeq ?? entry.updatedAtTurnSeq ?? stateSeq);
    return [key, {
      targetEntityId: typeof entry.targetEntityId === "string" && entry.targetEntityId.trim() ? entry.targetEntityId : key,
      trust: numeric(entry.trust), affection: numeric(entry.affection),
      leverage: typeof entry.leverage === "string" ? entry.leverage : "",
      summary: typeof entry.summary === "string" ? entry.summary : typeof value === "string" ? value : "",
      updatedAtStateSeq: Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.trunc(seq))),
    }];
  }));
}

export async function storedSeat(sql: MindSql, key: ActorKey): Promise<CastSeatConfig | undefined> {
  const [r] = await sql`WITH ${lineage(sql, key)} ${seatRow(sql, sql`${key.actorId}`)}`;
  if (!r) return;
  return { worldId: r.world_id, branchId: key.branchId, actorId: r.actor_id, stateSeq: Number(r.state_seq),
    livedElapsedMs: Number(r.lived_elapsed_ms), seatTier: r.seat_tier, understudyMode: r.understudy_mode, castLineTrusted: r.cast_line_trusted,
    spiritHardHaltTriggers: r.spirit_hard_halt_triggers,
    ...(r.ensemble_group_id != null && { ensembleGroupId: r.ensemble_group_id }),
    ...(r.speaker_color_oklch != null && { speakerColorOklch: r.speaker_color_oklch }),
    ...(r.player_persona != null && { playerPersona: r.player_persona }),
    ...(r.crystallized_at_state_seq != null && { crystallizedAtStateSeq: Number(r.crystallized_at_state_seq) }),
    competenceEnvelope: { entityId: key.actorId, domains: {}, hardLimitations: [], backgroundLensIds: [],
      authorityGrants: [], ...r.competence_envelope },
    geologicalSelf: { ...emptySelf, ...r.geological_self,
      standingGraph: standingGraph(r.geological_self?.standingGraph, Number(r.state_seq ?? 0)) },
    workingSlots: Array.isArray(r.working_slots) ? r.working_slots.map((s: Tier1WorkingSlot) => s.kind === "active_plan" &&
      (typeof s.because !== "string" || !s.because.trim()) ? { ...s, because: s.text || "Migrated plan" } : s) : [],
    deleted: false };
}

export async function getSeatConfig(sql: MindSql, key: MindKey & Partial<Viewer> & SeatCaller) {
  const self = key.callerPrincipal ? isOwnSeat(key.callerPrincipal, key) ||
    canInspect({ callerPrincipal: key.callerPrincipal, veilState: key.veilState ?? "down" })
    : (!key.callerSeatId && !key.callerRole) || key.callerSeatId === key.actorId ||
      key.callerSeatId === `character:${key.actorId}` || (key.callerRole === "Author" && key.veilState !== "down");
  if (!self) forbidden();
  const cut = await readCut(sql, key);
  const row = await storedSeat(sql, { ...key, asOfStateSeq: cut.seq });
  if (!row) return;
  const grants = await listAuthorityGrantsForActor(sql, cut, key.actorId);
  const envelope = row.competenceEnvelope;
  const authorityGrants = [...new Map([...envelope.authorityGrants, ...grants].map(g => [JSON.stringify(g), g])).values()];
  return { ...row, competenceEnvelope: { ...envelope, authorityGrants } };
}

export function positions(slots: readonly Tier1WorkingSlot[]): WorkingSlot[] {
  return slots.map((s, i) => ({ ...s, slotIndex: s.slotIndex ?? i + 1 })).sort((a,b) => a.slotIndex - b.slotIndex);
}

export async function saveSeat(tx: TransactionSql, key: MindKey & SeatCaller, head: number,
  before: CastSeatConfig | undefined, patch: Changes) {
  const actorId = key.actorId;
  const slots = positions(patch.workingSlots ?? before?.workingSlots ?? []);
  if (slots.length > 12 || new Set(slots.map(s => s.slotId)).size !== slots.length
    || new Set(slots.map(s => s.slotIndex)).size !== slots.length
    || slots.some(s => typeof s.slotId !== "string" || !s.slotId.trim() || typeof s.text !== "string" || !s.text.trim()))
    throw new SeatFault("schema_invalid", "Invalid working slots.");
  // Preserve pre-upgrade plans on unrelated writes. Every new motivation
  // belongs to the person whose seat is changing.
  for (const s of slots) {
    const previous=before?.workingSlots.find(p=>p.slotId===s.slotId);
    if (s.kind==="active_plan" && (previous?.kind!==s.kind || previous.text!==s.text || previous.because!==s.because ||
      previous.updatedAtTurnSeq!==s.updatedAtTurnSeq)) {
      if (typeof s.because !== "string" || !s.because.trim())
        throw new SeatFault("schema_invalid", "Provide a 'because' reason for an active plan.");
      if (key.callerSeatId?.replace(/^(character|ensemble|understudy|player):/,"")!==actorId && key.callerRole!=="Keeper" && !key.explicitShowrunnerEdit)
        forbidden();
    }
    if (s.kind==="material_pressure" && before?.workingSlots.some(p=>p.kind==="active_plan" &&
        (p.slotIndex===s.slotIndex || p.slotId===s.slotId))) throw new SeatFault("schema_invalid", "A plan occupies this slot.");
  }
  const geologicalSelf = { ...emptySelf, ...(patch.geologicalSelf ?? before?.geologicalSelf) };
  // Relationships and pending growth have their own lifecycles. Measure
  // just the six identity pillars, and only on an explicit self write.
  if (patch.geologicalSelf !== undefined) {
    const { ideal, voiceFingerprint, coreConvictions, scarsAndTraumas, instinctiveReflexes, originLensIds } = geologicalSelf;
    const prosePillars = { ideal, voiceFingerprint, coreConvictions, scarsAndTraumas, instinctiveReflexes, originLensIds };
    if (Math.ceil(Buffer.byteLength(JSON.stringify(prosePillars)) / 4) > 16384)
      throw new SeatFault("schema_invalid", "Character identity prose exceeds the 64 KiB limit.");
  }
  const competenceEnvelope = patch.competenceEnvelope ?? before?.competenceEnvelope ??
    { entityId: actorId, domains: {}, hardLimitations: [], backgroundLensIds: [], authorityGrants: [] };
  const group = patch.ensembleGroupId === undefined ? before?.ensembleGroupId : patch.ensembleGroupId;
  const persona = patch.playerPersona === undefined ? before?.playerPersona : patch.playerPersona;
  const color = patch.speakerColorOklch === undefined ? before?.speakerColorOklch : patch.speakerColorOklch;
  const crystal = patch.crystallizedAtStateSeq ?? before?.crystallizedAtStateSeq;
  const triggers = patch.spiritHardHaltTriggers ?? before?.spiritHardHaltTriggers;
  const next: CastSeatConfig = { worldId: key.worldId, branchId: key.branchId, actorId, stateSeq: head, deleted: false,
    livedElapsedMs: patch.livedElapsedMs ?? before?.livedElapsedMs ?? 0,
    seatTier: patch.seatTier ?? before?.seatTier ?? "principal", understudyMode: patch.understudyMode ?? before?.understudyMode ?? "off",
    ...(triggers && { spiritHardHaltTriggers: triggers }),
    castLineTrusted: patch.castLineTrusted ?? before?.castLineTrusted ?? false, competenceEnvelope, geologicalSelf, workingSlots: slots,
    ...(group != null && { ensembleGroupId: group }), ...(persona && { playerPersona: persona }),
    ...(color != null && { speakerColorOklch: color }), ...(crystal != null && { crystallizedAtStateSeq: crystal }) };
  if (!kernelValidators.castSeatConfig.check(next) || competenceEnvelope.entityId !== actorId
    || !Number.isSafeInteger(next.livedElapsedMs) || (geologicalSelf.actorId && geologicalSelf.actorId !== actorId)
    || (crystal != null && crystal > head)) throw new SeatFault("schema_invalid", "Invalid seat configuration.");
  // A non-self edit must carry the exact historical Self, including legacy
  // fields that the typed read fills with defaults for presentation.
  const selfImage=before && patch.geologicalSelf===undefined ?
    tx`(WITH ${lineage(tx,{...key,asOfStateSeq:before.stateSeq})}
      SELECT geological_self FROM (${seatRow(tx,tx`${actorId}`)}) s LIMIT 1)` :
    tx`${JSON.stringify(geologicalSelf)}::text::jsonb`;
  const [saved] = await tx`INSERT INTO rpe_v5.rpe_cast_seat_config (world_id,branch_id,actor_id,state_seq,seat_tier,ensemble_group_id,
      understudy_mode,cast_line_trusted,competence_envelope,player_persona,geological_self,working_slots,crystallized_at_state_seq,speaker_color_oklch,
      lived_elapsed_ms,spirit_hard_halt_triggers)
    VALUES (${key.worldId},${key.branchId},${actorId},${head},${next.seatTier},${group ?? null},${next.understudyMode},
      ${next.castLineTrusted},${JSON.stringify(competenceEnvelope)}::text::jsonb,${persona ? JSON.stringify(persona) : null}::text::jsonb,
      ${selfImage},${JSON.stringify(slots)}::text::jsonb,${crystal ?? null},${color ?? null},
      ${next.livedElapsedMs},${triggers === undefined ? tx`DEFAULT` : tx`${triggers}::text[]`})
    ON CONFLICT (world_id,branch_id,actor_id,state_seq) DO UPDATE SET seat_tier=excluded.seat_tier,
      lived_elapsed_ms=excluded.lived_elapsed_ms,ensemble_group_id=excluded.ensemble_group_id,understudy_mode=excluded.understudy_mode,cast_line_trusted=excluded.cast_line_trusted,
      competence_envelope=excluded.competence_envelope,player_persona=excluded.player_persona,geological_self=excluded.geological_self,
      working_slots=excluded.working_slots,crystallized_at_state_seq=excluded.crystallized_at_state_seq,
      spirit_hard_halt_triggers=excluded.spirit_hard_halt_triggers,speaker_color_oklch=excluded.speaker_color_oklch,deleted=false
    RETURNING spirit_hard_halt_triggers`;
  const stored={...next,spiritHardHaltTriggers:saved.spirit_hard_halt_triggers};
  await recordChanges(tx, key, "seat", head, [{ actorId, previous: before ?? null, next:stored }]);
  return stored;
}

export async function upsertSeatConfig(sql: MindSql, input: MindWrite & Changes) {
  requireWriter(input);
  if (input.livedElapsedMs !== undefined && !input.explicitShowrunnerEdit) forbidden();
  return onBranch(sql, input, async (tx, head) => saveSeat(tx, input, head, await storedSeat(tx, input), input));
}

export async function listTier1Slots(sql: MindSql, key: MindKey) {
  return positions((await storedSeat(sql, key))?.workingSlots ?? []);
}

export async function upsertTier1Slot(sql: MindSql, input: MindWrite & WorkingSlot) {
  requireWriter(input);
  const { slotId, slotIndex, kind, text, updatedAtTurnSeq, sourceBlueprintId } = input;
  if (kind==="active_plan" && (typeof input.because !== "string" || !input.because.trim()))
    throw new SeatFault("schema_invalid", "Provide a 'because' reason for an active plan.");
  const next = { slotId, slotIndex, kind, text, updatedAtTurnSeq, ...(kind==="active_plan" && {because:input.because}), ...(sourceBlueprintId != null && { sourceBlueprintId }) };
  return onBranch(sql, input, async (tx, head) => {
    const old = await storedSeat(tx, input);
    const occupied = positions(old?.workingSlots ?? []).filter(s => s.slotIndex !== slotIndex && s.slotId !== slotId);
    await saveSeat(tx, input, head, old, { workingSlots: [...occupied, next] });
    return next;
  });
}

export async function deleteTier1Slot(sql: MindSql, input: MindWrite & { slotId: string; turnSeq?: number }) {
  requireWriter(input);
  return onBranch(sql, input, async (tx, head) => {
    const old = await storedSeat(tx, input);
    if (!old || !old.workingSlots.some(s => s.slotId === input.slotId)) return false;
    await saveSeat(tx, input, head, old, { workingSlots: positions(old.workingSlots).filter(s => s.slotId !== input.slotId) });
    return true;
  });
}
