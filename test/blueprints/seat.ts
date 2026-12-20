// CORE §§6.3, 7.1, 9.1. Distinguish the two Company audiences with
// independently loadable shipped fragments on the same seat prompt.
import { weatherBlueprint, d20Blueprint, type BlueprintMount } from "../../src/blueprints";
import { loadBlueprintGuidance, type SeatPrompt } from "../../src/pipeline/zones";

export const seatPrompt: SeatPrompt = { roleGuidance: "Voice", guidanceFragments: ["Sails"], toolSchemas: ["say"],
  identity: { originLens: "Sea", tier3Self: "Steady" }, sceneFrame: "Inn", topology: "Pier", digests: ["Day"],
  wiki: [{ id: "law",promptSlot: "WORLD_LAW",content: "Tradition" },
    { id: "crowd",promptSlot: "OUTLET:local",content: "Crew" },
    { id: "tone",promptSlot: "POST_HISTORY_CRAFT",content: "Hint" }],
  tier1Slots: Array(20).fill("Want"), tier2Memories: Array(20).fill("Yesterday"), worldClockMs: 12,
  sensoryReceipts: ["Bell"], newestBeat: "Now" };

export async function companyGuidance() {
  const mount: BlueprintMount = {
    blueprintId:"weather", semver:weatherBlueprint.semver, turnSeq:1, updatedAt:1, enabled:true,
    granularity:"detailed", ruleBindingPolicy:"log_and_reconcile", pausedHooks:[], pausedVerbs: [], verbApprovalPolicies:{},
    bundle:{ ...weatherBlueprint, guidanceFragments:[
      { ...weatherBlueprint.guidanceFragments[1], audiences:["author_horizon"], loadCondition:"always_when_active" },
      { ...d20Blueprint.guidanceFragments[1], audiences:["gm_steward"], loadCondition:"scene_entity_present" },
      { ...weatherBlueprint.guidanceFragments[0], audiences:["gm_steward"], loadCondition:"on_tool_search" },
    ] },
  };
  return {
    active: await loadBlueprintGuidance([mount],new Set()),
    scene: await loadBlueprintGuidance([mount],new Set(["weather"])),
    search: await loadBlueprintGuidance([mount],new Set(),undefined,true),
  };
}
