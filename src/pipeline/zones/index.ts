// CORE §§5.1, 6.3, 8.3 and RPH §§3.1, 8.1. Assemble already membrane-filtered seat material.
import { compileZonedPrompt, diffPromptZoneBreakdowns, recordPromptZonesSpan,
  type CompileZonedPromptOptions, type CompiledZonedPrompt, type PromptCacheZone, type PromptZoneBlock,
  type PromptZoneBreakdown } from "rp-harness";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";
import { resolve } from "node:path";
import type { BlueprintAudience, BlueprintMount } from "../../blueprints";
import type { CanonActivationRule, CompetenceEnvelope } from "../../kernel/types";

type Slot = CanonActivationRule["promptSlot"];
export function promptSlotZone(slot: Slot): PromptCacheZone {
  if (slot === "WORLD_LAW" || slot === "CRAFT_VOICE") return 1;
  if (slot === "POST_HISTORY_CRAFT") return 3;
  return 2;
}
export interface SeatPrompt {
  roleGuidance: string;
  guidanceFragments: readonly (string | { content: string; zone: 1 | 2 })[];
  toolSchemas: readonly string[];
  identity: { originLens: string; tier3Self: string } | { world: string; writing: string; simulation: string };
  competence?: CompetenceEnvelope;
  sceneFrame: string;
  topology: string;
  wiki: readonly { id: string; promptSlot: Slot; content: string; volatility?: PromptZoneBlock["volatility"] }[];
  digests: readonly string[];
  tier2Memories: readonly string[];
  tier1Slots: readonly string[];
  worldClockMs: number;
  sensoryReceipts: readonly string[];
  newestBeat: string;
}
export function compileSeatPrompt(input: SeatPrompt, options?: CompileZonedPromptOptions,
  previous?: CompiledZonedPrompt | readonly PromptZoneBreakdown[]) {
  const blocks: PromptZoneBlock[] = [];
  const volatility = ["static", "session_stable", "working_set", "volatile"] as const;
  const add = (zone: PromptCacheZone, slot: string, values: readonly string[], role: PromptZoneBlock["role"] = "system") =>
    values.forEach((content, i) => blocks.push({ id: slot + "/" + i, slot, role, content, zone, volatility: volatility[zone] }));
  add(0, "role", [input.roleGuidance]);
  add(0, "tools", input.toolSchemas);
  // A caller may also supply the plain-text copy from guidanceFor. Keep
  // the loader's zone and independent IDs for the two prefix boundaries.
  const fragments = new Map<string, 1 | 2>();
  for (const f of input.guidanceFragments) {
    if (typeof f !== "string") fragments.set(f.content, f.zone);
    else if (!fragments.has(f)) fragments.set(f, 1);
  }
  const counts = { 1: 0, 2: 0 };
  for (const [content, zone] of fragments) {
    blocks.push({ id: "blueprint/" + zone + "/" + counts[zone]++, slot: "blueprint",
      role: "system", content, zone, volatility: volatility[zone] });
  }
  const identity = input.identity;
  if ("tier3Self" in identity) {
    add(1, "origin", [identity.originLens]);
    add(1, "tier3", [identity.tier3Self]);
    if (compileZonedPrompt(blocks.slice(-1), options).totalEstimatedTokens > 1200)
      throw new RangeError("Tier 3 exceeds the live seat budget");
  } else add(1, "pillars", [identity.world, identity.writing, identity.simulation]);
  if (input.competence) add(2,"competence",[JSON.stringify(input.competence)]);
  add(2, "scene", [input.sceneFrame, input.topology]);
  for (const entry of input.wiki) {
    const zone = promptSlotZone(entry.promptSlot);
    blocks.push({ zone, id: "wiki/" + entry.id, slot: entry.promptSlot, role: "system",
      content: entry.content, volatility: entry.volatility ?? volatility[zone] });
  }
  add(2, "digest", input.digests);
  add(2, "tier2", input.tier2Memories.slice(0, 8));
  add(3, "tier1", input.tier1Slots.slice(0, 12));
  add(3, "clock", [String(input.worldClockMs)]);
  add(3, "inbox", input.sensoryReceipts);
  add(3, "beat", [input.newestBeat], "user");
  const prompt = compileZonedPrompt(blocks, options);
  return { ...prompt, prefixBreak: previous ? diffPromptZoneBreakdowns(previous, prompt) : undefined };
}

export async function recordSeatPrompt(context: TelemetryContext, sessionId: string, seatId: string,
  prompt: ReturnType<typeof compileSeatPrompt>, cacheHitRatio: number) {
  const [zone0Tokens, zone1Tokens, zone2Tokens, zone3Tokens] = prompt.breakdown.map(z => z.estimatedTokens);
  await recordPromptZonesSpan(context, { sessionId, seatId, zone0Tokens, zone1Tokens, zone2Tokens, zone3Tokens,
    zoneHashes: prompt.breakdown.map(z => z.prefixHash), cacheHitRatio });
  return { seatId, breakdown: prompt.breakdown, prefixBreak: prompt.prefixBreak };
}

export async function loadBlueprintGuidance(mounts:BlueprintMount[],present:Set<string>,root=resolve(import.meta.dir,
  import.meta.url.endsWith(".ts") ? "../../../guidance" : "guidance"),toolSearch=false) {
  const fragments=mounts.flatMap(m=>!m.enabled || m.granularity==="off" || !m.bundle ? [] :
    m.bundle.guidanceFragments.filter(f=>f.loadCondition==="always_when_active" ||
      (f.loadCondition==="scene_entity_present" ? present.has(m.blueprintId) : toolSearch)));
  const files=new Map<string,Promise<string>>();
  for (const {markdownPath:path} of fragments) {
    if (!/^\.skills\/blueprints\/fragments\/[a-zA-Z0-9_-]+\.md$/.test(path)) throw new RangeError("Invalid guidance fragment");
    if (!files.has(path)) files.set(path,Bun.file(resolve(root,path)).text());
  }
  const loaded=await Promise.all(fragments.map(async f=>({...f,body:await files.get(f.markdownPath)!})));
  function zoned(seat:string) {
    const role=seat.toLowerCase().replaceAll(" ","_");
    const audience:BlueprintAudience|undefined=/^(lead|author|co[-_]writer)$/.test(role) ? "author_horizon" :
      /^(gm|co[-_]gm|clerk|director|referee)$/.test(role) ? "gm_steward" :
      /^workshop[-_]architect$/.test(role) ? "workshop_architect" :
      /^(character|principal_character|ensemble|understudy)(:.+)?$/.test(role) ? "pov_actor" : undefined;
    const byContent = new Map<string, 1 | 2>();
    for (const f of loaded) if (audience && f.audiences.includes(audience)) {
      // A second scene reference cannot move an always-active fragment.
      if (f.loadCondition==="always_when_active") byContent.set(f.body,1);
      else if (!byContent.has(f.body)) byContent.set(f.body,2);
    }
    return Array.from(byContent, ([content,zone])=>({content,zone}));
  }
  return Object.assign((seat:string)=>zoned(seat).map(f=>f.content), {zoned});
}
