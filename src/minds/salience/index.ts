// CORE §5.2, CR1.2–3. One stateless Pi decision for a beat's silent witnesses.
// Each answer selects an ordinal in its own row. No provider text enters a seat or the audit log.
import { contentText, type Api, type ClassifierApi, type ClassifierContext, type ClassifierModel,
  type ClassifierResult, type Model, type Models, type ModelsClassifierOptions, type ModelsSimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { compile, lit, map, obj, oneOf, str, union, type Static } from "@earendil-works/pi-schema";
import { claimSensory, perception, sensory, sensoryColumns, type Perception } from "../membrane";
import { slotVersions } from "../tiers";
import type { MindSql } from "../tiers/access";

type Witness = { receipt: Perception; activeTier1Stakes: string[] };
type Wake = { reason: "directly_addressed" | "stake"; receipt: Perception };
export const salienceDecisionSchema = union([
  obj({ decision: oneOf(["ignore", "store_only"]) }),
  obj({ decision: lit("wake_mid_scene"), stake: str({ pattern: "^s[0-9]+$" }) }),
]);
export type SalienceDecision = Static<typeof salienceDecisionSchema>;
const batchSchema = obj({ decisions: map(salienceDecisionSchema) });
const batchValidator = compile(batchSchema);

export interface SalienceTransport {
  classify: (context: ClassifierContext, options: ModelsClassifierOptions) =>
    Promise<ClassifierResult | Static<typeof batchSchema>>;
  instructions: string;
  noMatch: string;
}

// Resolve auth and effort through the host's configured Pi collection. Each
// completion receives only this beat and the response schema, never a transcript.
export function createPiSalienceTransport(config: {
  models: Pick<Models, "completeSimple" | "classify">;
  model: Model<Api> | ClassifierModel<ClassifierApi>;
  instructions: string; noMatch: string; reasoning?: ModelsSimpleStreamOptions["reasoning"];
}): SalienceTransport {
  const { models, model, instructions, noMatch, reasoning } = config;
  return { instructions, noMatch, async classify(context, { signal }) {
    signal?.throwIfAborted();
    if (model.type === "classifier") return await models.classify(model, context, { signal });
    const reply = await models.completeSimple(model, {
      systemPrompt: instructions, messages: [{ role: "user", timestamp: Date.now(),
        content: JSON.stringify({ ...context, responseSchema: batchSchema }) }],
    }, { signal, reasoning });
    signal?.throwIfAborted();
    if (reply.stopReason !== "stop") throw new Error(reply.errorMessage ?? reply.stopReason);
    let output: unknown;
    try { output = JSON.parse(contentText(reply.content)); }
    catch { throw new TypeError("Invalid salience JSON"); }
    if (!batchValidator.check(output) || Object.keys(output.decisions).length !== Object.keys(context.questions).length) {
      throw new TypeError("Invalid salience response");
    }
    for (const [id, question] of Object.entries(context.questions)) {
      const decision = output.decisions[id];
      if (!decision || (decision.decision === "wake_mid_scene" && !Object.hasOwn(question.criteria, decision.stake))) {
        throw new TypeError("Invalid salience witness or stake");
      }
    }
    return output;
  } };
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
  if ("decisions" in result) return silent.map((w, i) => {
    const choice = result.decisions[`w${i}`];
    // Neither quiet decision can erase a waiting perception (CORE §5.2 Tier C).
    if (choice.decision !== "wake_mid_scene") return -1;
    const index = w.activeTier1Stakes.findIndex((_, j) => choice.stake === `s${j}`);
    if (index < 0) throw new TypeError("Invalid salience decision");
    return index;
  });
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
  const rows = await sql`WITH ${sensory(sql, input)}
    SELECT ${sensoryColumns(sql)}, ARRAY(
      SELECT value->>'textVernacular' FROM (${slotVersions(sql, sql`i.actor_id`)}) s ORDER BY item::int LIMIT 12
    ) AS stakes FROM sensory i
    WHERE i.reality_id=${realityId} AND i.turn_seq=${turnSeq} AND i.beat_index=${beatIndex}
      AND i.encoding_state='heard_waiting' AND i.sensory_id=ANY(${sensoryIds}::uuid[])
    ORDER BY actor_id,sensory_id LIMIT ${sensoryIds.length}`;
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
        sensoryId: w.receipt.sensoryId, actorId: w.receipt.actorId,
        trippedStakeTelemetry: index == null ? undefined : w.activeTier1Stakes[index],
      }];
    });
    if (!selected.length) return;
    input.signal?.throwIfAborted();
    const changed = await claimSensory(sql, input, selected, "alerted_mid_scene");
    await Promise.all(changed.map(async receipt => {
      woken.push({ reason, receipt });
      await input.wake(receipt);
    }));
  }
  await alert(addressed, "directly_addressed");
  if (silent.length) await alert(silent, "stake", await classifyBatch(silent, input.transport, input.signal));
  return woken;
}
