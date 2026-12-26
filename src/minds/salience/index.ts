// CORE §5.2, CR1.2–3. One stateless Pi decision for a beat's silent witnesses.
// Each answer selects an ordinal in its own row. No provider text enters a seat or the audit log.
import { contentText, type Api, type ClassifierApi, type ClassifierContext, type ClassifierModel,
  type ClassifierResult, type Model, type Models, type ModelsClassifierOptions, type ModelsSimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { compile, lit, map, obj, oneOf, str, union, type Static } from "@earendil-works/pi-schema";
import { parseFrontmatter } from "rp-harness";
import { castText } from "../../guidance/world";
import { claimSensory, perception, sensory, sensoryColumns, type Perception } from "../membrane";
import { beliefRows, episode, episodes, formatEpisodeForPrompt } from "../tiers";
import { seatRow, type MindSql } from "../tiers/access";
import { readCut, realityAt } from "../../kernel/cow/read";
import { relationsAt } from "../../kernel/entities/relations";
import type { Tier1WorkingSlot } from "../../kernel/types";

type Witness = { receipt: Perception; activeTier1Stakes: string[]; pinnedScarAndOathTags: string[];
  matchedBeliefClaims: string[]; frame: string };
function criteria(w: Witness) {
  return [...w.activeTier1Stakes,...w.pinnedScarAndOathTags,...w.matchedBeliefClaims];
}

// D165. The ordered lines are vernacular data. Guidance owns their meaning.
export function formatPersonalStakes(slots: readonly Tier1WorkingSlot[], offices: string[], beliefs: string[], pinned: string[]) {
  const lines = [
    [...slots.filter(s => s.kind !== "material_pressure").map(s => s.text),...pinned],
    [...slots.filter(s => s.kind === "material_pressure").map(s => s.text),...offices],
    beliefs,
  ].map(row => row.map(s => s.replace(/\s+/gu," ").trim()).join(" · "));
  return lines.some(Boolean) ? lines.join("\n") : "";
}
export function renderCastStakes(template:string,actorName:string,slots:readonly Tier1WorkingSlot[],pressures:readonly string[]) {
  const field=(kind:Tier1WorkingSlot["kind"])=>slots.find(s=>s.kind===kind)?.text ?? null;
  const immediateWant=field("active_want") ?? field("active_plan"),immediateFear=field("acute_fear"),
    unspokenTension=field("unspoken_subtext");
  const livedMaterialPressures=[...new Set([...pressures,...slots.filter(s=>s.kind==="material_pressure").map(s=>s.text)])];
  const values:Record<string,string|null>={actorName,immediateWant,immediateFear,unspokenTension,
    livedMaterialPressures:livedMaterialPressures.join("\n"),stakes:[immediateWant,immediateFear].filter(Boolean).join(" · "),
    pressure:livedMaterialPressures.join("\n"),friction:unspokenTension};
  const body=parseFrontmatter(template).body.replace(/\{\{([#^])(\w+)\}\}([\s\S]*?)\{\{\/\2\}\}/g,
    (_,op,key,inside)=>op==="^" ? values[key] ? "" : inside : !values[key] ? "" :
      key==="livedMaterialPressures" && inside.includes("{{.}}") ?
        livedMaterialPressures.map(p=>inside.replaceAll("{{.}}",()=>p)).join("\n") : inside);
  return castText(body.replace(/\{\{(\w+)\}\}/g,(_,k)=>values[k] ?? "")) || castText(actorName);
}

type Wake = { reason: "directly_addressed" | "stake"; receipt: Perception; frame: string };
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

function lexicalMatch(w: Witness) {
  const receipt = w.receipt, activeTier1Stakes = criteria(w);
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
  silent.forEach((w, i) => {
    const { receipt, activeTier1Stakes, pinnedScarAndOathTags, matchedBeliefClaims } = w;
    const id = `w${i}`;
    state[id] = { seatId: receipt.actorId, perceivedText: receipt.perceivedText, clarity: receipt.clarity,
      activeTier1Stakes, pinnedScarAndOathTags, matchedBeliefClaims };
    questions[id] = {
      type: "choice", instructions: transport.instructions,
      criteria: { none: transport.noMatch, ...Object.fromEntries(criteria(w).map((s, j) => [`s${j}`, s])) },
    };
  });
  const result = await transport.classify({ questions, state }, { signal });
  signal?.throwIfAborted();
  if ("decisions" in result) return silent.map((w, i) => {
    const choice = result.decisions[`w${i}`];
    // Neither quiet decision can erase a waiting perception (CORE §5.2 Tier C).
    if (choice.decision !== "wake_mid_scene") return -1;
    const index = criteria(w).findIndex((_, j) => choice.stake === `s${j}`);
    if (index < 0) throw new TypeError("Invalid salience decision");
    return index;
  });
  if (result.stopReason !== "stop") throw new Error(result.errorMessage ?? result.stopReason);
  return silent.map((w, i) => {
    const answer = result.answers[`w${i}`];
    if (answer?.type !== "choice") throw new TypeError("Missing salience decision");
    if (answer.choice === "none") return -1;
    const index = criteria(w).findIndex((_, j) => answer.choice === `s${j}`);
    if (index < 0) throw new TypeError("Invalid salience decision");
    return index;
  });
}

export async function runSalienceGate(sql: MindSql, input: {
  worldId: string; branchId: string; realityId: string; turnSeq: number; beatIndex: number;
  sensoryIds: readonly string[]; directlyAddressedActorIds: readonly string[];
  transport?: SalienceTransport; signal?: AbortSignal;
  sceneEntityIds?: readonly string[];
  wake: (receipt: Perception, frame: string) => void | Promise<void>;
}): Promise<Wake[]> {
  input.signal?.throwIfAborted();
  const { worldId, branchId, realityId, turnSeq, beatIndex, sensoryIds } = input;
  if (!sensoryIds.length) return [];
  const cut = await readCut(sql,input);
  const key = { worldId, branchId, realityId, asOfStateSeq: cut.seq };
  const rows = await sql`WITH ${sensory(sql, key)}
    SELECT ${sensoryColumns(sql)}, (SELECT working_slots FROM (${seatRow(sql,sql`i.actor_id`)}) s LIMIT 1) AS slots,
    ARRAY(SELECT b.claim_md FROM (${beliefRows(sql,sql`i.actor_id`,sql`b.subject_id=ANY(${input.sceneEntityIds ?? []}::text[])
      OR b.subject_id=ANY(SELECT unnest(k.target_entity_ids) FROM rpe_v5.rpe_kernel_receipt k
        WHERE k.world_id=${worldId} AND k.receipt_id=i.source_receipt_id AND k.reality_id=i.reality_id)
      OR b.subject_id=i.actor_id`)}) b WHERE NOT (b.subject_kind='item' AND b.claim_facet='custody')
      ORDER BY (b.stance='doubts') DESC,b.confidence_bps DESC,b.state_seq DESC,b.belief_rev_id LIMIT 8) AS claims,
    to_jsonb(ARRAY(SELECT json_build_object('mode',e.mode,'summary_md',e.summary_md,'literary_turn_seq',e.literary_turn_seq,
      'rumor_hops',e.rumor_hops,'source_actor_id',e.source_actor_id) FROM (${episodes(sql,key)}) e WHERE e.actor_id=i.actor_id AND e.retention IN ('scar','oath')
      ORDER BY e.emotional_charge DESC,e.state_seq DESC,e.episode_id LIMIT 4)) AS pinned FROM sensory i
    WHERE i.reality_id=${realityId} AND coalesce(i.literary_turn_seq,i.state_seq)=${turnSeq} AND i.beat_index=${beatIndex}
      AND i.encoding_state='heard_waiting' AND i.sensory_id=ANY(${sensoryIds}::uuid[])
    ORDER BY actor_id,sensory_id LIMIT ${sensoryIds.length}`;
  if (!rows.length) return [];
  const clock = (await realityAt(sql,cut))?.clockEpochMs;
  if (clock == null) throw new RangeError("Unknown reality");
  const offices = new Map<string,string[]>();
  const actors = [...new Set(rows.map(r => String(r.actor_id)))];
  let cursor: string | undefined;
  do {
    const edges = await relationsAt(sql,cut,{ rootEntityIds: actors, clockMs: clock, types: ["holds_office_in"], cursor, limit: 200 });
    for (const edge of edges) {
      const { officeTitle, validUntilClockMs } = edge.attributes;
      if (typeof officeTitle !== "string" || typeof validUntilClockMs === "number" && validUntilClockMs <= clock) continue;
      const titles = offices.get(edge.fromEntityId) ?? [];
      titles.push(officeTitle);
      offices.set(edge.fromEntityId,titles);
    }
    cursor = edges.length === 200 ? edges.at(-1)!.relationId : undefined;
  } while (cursor);
  const direct = new Set(input.directlyAddressedActorIds);
  const addressed: Witness[] = [], silent: Witness[] = [];
  for (const row of rows) {
    const slots: Tier1WorkingSlot[] = row.slots ?? [];
    const matchedBeliefClaims: string[] = row.claims;
    const pinnedScarAndOathTags = row.pinned
      .map((e: Record<string,unknown>) => formatEpisodeForPrompt(episode(e)));
    const frame = formatPersonalStakes(slots,offices.get(row.actor_id) ?? [],matchedBeliefClaims,pinnedScarAndOathTags);
    (direct.has(row.actor_id) ? addressed : silent).push({ receipt: perception(row), frame,
      activeTier1Stakes: slots.map(s => s.text), pinnedScarAndOathTags, matchedBeliefClaims });
  }
  const woken: Wake[] = [];
  async function alert(group: Witness[], reason: Wake["reason"], matches?: number[]) {
    const selected = group.flatMap((w, i) => {
      const index = matches?.[i];
      return index === -1 ? [] : [{
        sensoryId: w.receipt.sensoryId, actorId: w.receipt.actorId,
        trippedStakeTelemetry: index == null ? undefined : criteria(w)[index],
      }];
    });
    if (!selected.length) return;
    input.signal?.throwIfAborted();
    const changed = await claimSensory(sql, input, selected, "alerted_mid_scene");
    const frames = new Map(group.map(w => [w.receipt.sensoryId,w.frame]));
    await Promise.all(changed.map(async receipt => {
      const frame = frames.get(receipt.sensoryId)!;
      woken.push({ reason, receipt, frame });
      await input.wake(receipt,frame);
    }));
  }
  await alert(addressed, "directly_addressed");
  if (silent.length) await alert(silent, "stake", await classifyBatch(silent, input.transport, input.signal));
  return woken;
}
