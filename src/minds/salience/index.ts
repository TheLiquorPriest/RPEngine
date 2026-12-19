// CORE §5.2, CR1.2–3. One stateless Pi decision for a beat's silent witnesses.
// Each answer selects an ordinal in its own row. No provider text enters a seat or the audit log.
import type { ClassifierContext, ClassifierResult, ModelsClassifierOptions } from "@earendil-works/pi-ai";
import { perception, sensoryColumns, type Perception } from "../membrane";
import type { MindSql } from "../tiers/access";

type Witness = { receipt: Perception; activeTier1Stakes: string[] };
type Wake = { reason: "directly_addressed" | "stake"; receipt: Perception };

// Bound to the configured RphModels.classify and classifier model by the worker.
// Both pieces of wording come from guidance.
export interface SalienceTransport {
  classify: (context: ClassifierContext, options: ModelsClassifierOptions) => Promise<ClassifierResult>;
  instructions: string;
  noMatch: string;
}

function words(text: string) {
  return text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function lexicalMatch({ receipt, activeTier1Stakes }: Witness) {
  const cues = new Set(words(receipt.perceivedText));
  let best = 0, choice = -1;
  for (const [index, stake] of activeTier1Stakes.entries()) {
    let score = 0;
    for (const term of new Set(words(stake))) {
      if (term.length >= 4 && cues.has(term)) score += term.length;
    }
    if (score > best) { best = score; choice = index; }
  }
  return choice;
}

async function classifyBatch(silent: Witness[], transport?: SalienceTransport, signal?: AbortSignal) {
  if (!transport) return silent.map(lexicalMatch);
  const questions: ClassifierContext["questions"] = {};
  const state: ClassifierContext["state"] = {};
  silent.forEach(({ receipt, activeTier1Stakes }, i) => {
    const id = `w${i}`;
    state[id] = { seatId: receipt.actorId, perceivedText: receipt.perceivedText, clarity: receipt.clarity,
      activeTier1Stakes: [...activeTier1Stakes] };
    questions[id] = {
      type: "choice", instructions: transport.instructions,
      criteria: { none: transport.noMatch, ...Object.fromEntries(activeTier1Stakes.map((s, j) => [`s${j}`, s])) },
    };
  });
  const result = await transport.classify({ questions, state }, { signal });
  signal?.throwIfAborted();
  if (result.stopReason !== "stop") throw new Error(result.errorMessage ?? result.stopReason);
  return silent.map((w, i) => {
    const answer = result.answers[`w${i}`];
    if (answer?.type !== "choice") throw new TypeError("Missing salience decision");
    if (answer.choice === "none") return -1;
    const index = w.activeTier1Stakes.findIndex((_, j) => answer.choice === `s${j}`);
    if (index < 0) throw new TypeError("Invalid salience decision");
    return index;
  });
}

export async function runSalienceGate(sql: MindSql, input: {
  worldId: string; branchId: string; realityId: string; turnSeq: number; beatIndex: number;
  sensoryIds: readonly string[]; directlyAddressedActorIds: readonly string[];
  transport?: SalienceTransport; signal?: AbortSignal;
  wake: (receipt: Perception) => void | Promise<void>;
}): Promise<Wake[]> {
  input.signal?.throwIfAborted();
  const { worldId, branchId, realityId, turnSeq, beatIndex, sensoryIds } = input;
  const rows = await sql`SELECT ${sensoryColumns(sql)}, ARRAY(
      SELECT text_vernacular FROM rpe_v5.rpe_cast_tier1_slot s
      WHERE s.world_id = ${worldId} AND s.branch_id = i.branch_id AND s.actor_id = i.actor_id
      ORDER BY slot_index LIMIT 12
    ) AS stakes FROM rpe_v5.rpe_cast_sensory_inbox i
    WHERE i.branch_id = ${branchId} AND i.reality_id = ${realityId} AND i.turn_seq = ${turnSeq}
      AND i.beat_index = ${beatIndex} AND i.encoding_state = 'heard_waiting'
      AND i.sensory_id = ANY(${sensoryIds}::uuid[]) ORDER BY actor_id, sensory_id`;
  const direct = new Set(input.directlyAddressedActorIds);
  const addressed: Witness[] = [], silent: Witness[] = [];
  for (const row of rows) {
    (direct.has(row.actor_id) ? addressed : silent).push({ receipt: perception(row), activeTier1Stakes: row.stakes });
  }
  const woken: Wake[] = [];
  async function alert(group: Witness[], reason: Wake["reason"], matches?: number[]) {
    const selected = group.flatMap((w, i) => {
      const index = matches?.[i];
      return index === -1 ? [] : [{
        id: w.receipt.sensoryId, actor: w.receipt.actorId,
        stake: index == null ? null : w.activeTier1Stakes[index],
      }];
    });
    if (!selected.length) return;
    input.signal?.throwIfAborted();
    const changed = await sql`UPDATE rpe_v5.rpe_cast_sensory_inbox i
      SET encoding_state = 'alerted_mid_scene', tripped_stake_telemetry = chosen.stake
      FROM jsonb_to_recordset(${sql.json(selected)}::jsonb) chosen(id uuid, actor text, stake text)
      WHERE i.sensory_id = chosen.id AND i.actor_id = chosen.actor AND i.branch_id = ${branchId}
        AND i.reality_id = ${realityId} AND i.turn_seq = ${turnSeq} AND i.beat_index = ${beatIndex}
        AND i.encoding_state = 'heard_waiting' RETURNING ${sensoryColumns(sql)}`;
    await Promise.all(changed.map(row => {
      const receipt = perception(row);
      woken.push({ reason, receipt });
      return input.wake(receipt);
    }));
  }
  await alert(addressed, "directly_addressed");
  if (silent.length) await alert(silent, "stake", await classifyBatch(silent, input.transport, input.signal));
  return woken;
}
