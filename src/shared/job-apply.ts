// What accepting a Build job's proposals writes to a world's draft, as Build's review has it and as the command line and the Assistant
// do it: one place, so that the same proposals bring the same changes whichever way they are applied.

import type { JobProposal } from "./jobs";
import type { JsonObject, JsonValue } from "./json";
import { isRecord } from "./json";
import { pointerOf } from "./json-patch";
import { addToLoreIndex, loreIndexJson, loreSourceOf } from "./lore";
import type { WorldDoc } from "./world";

/** The value a proposal writes: an AI-written lore entry counts as reviewed once applied, as Build's Apply has it. */
export function reviewedValue(p: JobProposal): JsonValue {
  const value = p.value;
  return p.collection === "lore" && isRecord(value) && loreSourceOf(value.source).kind === "ai" ? { ...value, source: { kind: "ai", status: "accepted" } } : value;
}

/** The proposals accepted: those named, or, where none are named, what Build's review starts ticked: the ones with no problems found. */
export function chosenProposals(proposals: readonly JobProposal[], named: readonly string[] | undefined): JobProposal[] {
  return named === undefined ? proposals.filter((p) => (p.problems?.length ?? 0) === 0) : proposals.filter((p) => named.includes(p.id));
}

/**
 * The patch that brings the accepted proposals into the draft: a collection the draft does not have yet is made first, each proposal's
 * value goes in under its key (replacing an item there), and the lookup terms and topics accepted lore entries join are merged into the
 * draft's table in the same write. One patch at one version: all of it lands or none.
 */
export function proposalPatch(draft: WorldDoc, chosen: readonly JobProposal[]): JsonObject[] {
  const ops: JsonObject[] = [];
  for (const collection of new Set(chosen.map((p) => p.collection))) {
    const held: unknown = Reflect.get(draft, collection);
    if (!isRecord(held)) ops.push({ op: "add", path: pointerOf([collection]), value: {} });
  }
  for (const p of chosen) ops.push({ op: "add", path: pointerOf([p.collection, p.key]), value: reviewedValue(p) });
  const filed = chosen.filter((p) => p.collection === "lore" && p.index !== undefined && (p.index.terms.length > 0 || p.index.topics.length > 0));
  if (filed.length > 0) {
    const merged = filed.reduce((index, p) => (p.index ? addToLoreIndex(index, p.key, p.index) : index), draft.loreIndex);
    ops.push({ op: "add", path: "/loreIndex", value: loreIndexJson(merged) });
  }
  return ops;
}
