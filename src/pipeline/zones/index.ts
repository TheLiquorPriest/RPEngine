// CORE §§5.1, 6.3, 8.3 and RPH §§3.1, 8.1. Assemble already membrane-filtered seat material.
import { compileZonedPrompt, diffPromptZoneBreakdowns, recordPromptZonesSpan,
  type CompileZonedPromptOptions, type CompiledZonedPrompt, type PromptCacheZone, type PromptZoneBlock,
  type PromptZoneBreakdown } from "rp-harness";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";
import { resolve } from "node:path";
import { extractAndStripThoughtSpans } from "../prose";
import type { BlueprintAudience, BlueprintMount } from "../../blueprints";
import type { CanonActivationRule, CompetenceEnvelope, RetconFence } from "../../kernel/types";
import { publicWorld as stripWorldSecrets } from "../../guidance/world";
import { companyRole, seatStudio, visibleDocument, type StudioConfig } from "../../guidance/studio";
import { applyContinuity, matchingRetcons, retconAnnotation } from "../../wiki/compiler/fences";

export { stripWorldSecrets };

type Slot = CanonActivationRule["promptSlot"];
export function promptSlotZone(slot: Slot): PromptCacheZone {
  if (slot === "WORLD_LAW" || slot === "CRAFT_VOICE") return 1;
  if (slot === "POST_HISTORY_CRAFT") return 3;
  return 2;
}

export interface SeatPrompt {
  role?: string;
  seatId?: string;
  boundaries?: string;
  publicWorld?: string;
  showrunnerNotes?: string;
  personas?: readonly { seatId:string; observableIdentity:string; privateBackstory?:string }[];
  retconFences?: readonly RetconFence[];
  availableOnRequest?: readonly { slug:string; title:string; estimatedTokens:number }[];
  studio?: StudioConfig;
  directorNotes?: Partial<Record<"branch" | "chapter" | "scene",string>>;
  verbatimTail?: readonly (string | {text:string; turnSeq:number; entityIds:string[]})[];
  closingCraftReminder?: string | null;
  salience?: readonly string[];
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

const TIER3_BUDGET_ERROR = "Tier 3 exceeds the live seat budget";

function formatAtHandCatalog(entries: NonNullable<SeatPrompt["availableOnRequest"]>): string {
  const handles = entries.slice(0, 64).map(({ slug, title, estimatedTokens }) =>
    `[${slug}] ${title.replace(/\s+/gu, " ").trim()} (~${estimatedTokens} tok) — canon_read`);
  const remaining = entries.length - handles.length;
  if (remaining > 0) handles.push(`...and ${remaining} more canon articles (use chronicle_search and canon_read)`);
  return "Available on Request\n" + handles.join("\n");
}

export function compileSeatPrompt(input: SeatPrompt, options?: CompileZonedPromptOptions,
  previous?: CompiledZonedPrompt | readonly PromptZoneBreakdown[]) {
  const blocks: PromptZoneBlock[] = [];
  const volatility = ["static", "session_stable", "working_set", "volatile"] as const;
  const cast = "tier3Self" in input.identity;
  const role = companyRole(input.role) ?? input.role?.toLowerCase() ?? (cast ? "character" : "author");
  const company=cast ? undefined : companyRole(role);
  const studio=seatStudio(input.studio ?? {slots:[]},company,input.closingCraftReminder);
  const reminder=studio.closingCraftReminder.enabled ? studio.closingCraftReminder.roles : [];
  const visible=(name:string)=>visibleDocument(name,company,reminder);
  const director=visible("DIRECTOR_NOTES");
  const add = (zone: PromptCacheZone, slot: string, values: readonly (string | undefined)[], role: PromptZoneBlock["role"] = "system") =>
    values.forEach((content, i) => {
      if (content) blocks.push({ id: "z"+zone+"."+slot+(slot==="director-note" ? "" : "."+i),
        slot, role, content, zone, volatility: volatility[zone] });
    });
  add(0,"role",[input.roleGuidance]);
  add(0,"tools",input.toolSchemas);
  const fragments = new Map<string, 1 | 2>();
  for (const f of input.guidanceFragments) {
    if (typeof f !== "string") fragments.set(f.content, f.zone);
    else if (!fragments.has(f)) fragments.set(f, 1);
  }
  for (const zone of [1,2] as const) add(zone,"blueprint",[...fragments].filter(([,z])=>z===zone).map(([text])=>text));
  const identity = input.identity;
  if ("tier3Self" in identity) {
    add(1,"origin",[identity.originLens]);
    add(1,"tier3",[identity.tier3Self]);
    if (identity.tier3Self && compileZonedPrompt(blocks.slice(-1),options).totalEstimatedTokens > 1200)
      throw new RangeError(TIER3_BUDGET_ERROR);
  }
  add(1,"pillars",["tier3Self" in identity ? stripWorldSecrets(input.publicWorld ?? "") : identity.world,
    input.boundaries, !("tier3Self" in identity) && visible("WRITING.md") ? identity.writing : undefined,
    !("tier3Self" in identity) && visible("SIMULATION.md") ? identity.simulation : undefined,
    ...input.personas?.flatMap(p=>[p.observableIdentity,
      !cast || role==="understudy" && p.seatId===input.seatId ? p.privateBackstory : undefined]) ?? []]);
  if (director) add(1,"director-note",[input.directorNotes?.branch]);
  if (input.competence) add(2,"competence",[JSON.stringify(input.competence)]);
  add(2,"scene",[input.sceneFrame,input.topology,director ? input.showrunnerNotes : undefined]);
  const fences=company ? (input.retconFences ?? []).filter(f=>!f.retracted) : [];
  const substitutions=fences.filter(f=>f.supersededClaim);
  const current=(text:string)=>company==="narrator" ? applyContinuity(text,substitutions) : text;
  for (const entry of input.wiki) {
    if (!visible(entry.id) || cast && ["CRAFT_VOICE","DIRECTOR_NOTE","POST_HISTORY_CRAFT","PERSONA"].includes(entry.promptSlot)) continue;
    if (entry.promptSlot==="POST_HISTORY_CRAFT" && (!company || !reminder.includes(company)) || entry.promptSlot==="DIRECTOR_NOTE" && !director) continue;
    const zone = promptSlotZone(entry.promptSlot);
    const section=zone===1 ? "pillars.wiki" : zone===3 ? "closing-craft.wiki":"wiki";
    blocks.push({ zone, id:"z"+zone+"."+section+"."+encodeURIComponent(entry.id), slot:entry.promptSlot, role:"system",
      content:cast ? stripWorldSecrets(entry.content) : current(entry.content), volatility:entry.volatility ?? volatility[zone] });
  }
  add(2,"retcon",fences.map(f=>f.canonicalTruth));
  if (input.availableOnRequest?.length) {
    add(2,"at_hand",[formatAtHandCatalog(input.availableOnRequest)]);
  }
  const publicText = (text:string)=>current(extractAndStripThoughtSpans(text).publicProse);
  if (director || (!cast && role==="clerk")) add(2,"digest",input.digests.map(publicText));
  add(2,"tier2",input.tier2Memories.slice(0,8));
  if (director) add(2,"director-note",[input.directorNotes?.chapter]);
  add(3,"tier1",input.tier1Slots.slice(0,12));
  add(3,"salience",input.salience ?? []);
  add(3,"clock",[String(input.worldClockMs)]);
  add(3,"inbox",input.sensoryReceipts);
  if (director) {
    add(3,"tail",input.verbatimTail?.map(beat=>{
      if (typeof beat==="string") return publicText(beat);
      const text=publicText(beat.text);
      if (company==="narrator") return text;
      const matches=matchingRetcons(fences,beat.turnSeq,beat.entityIds,text);
      return [text,...matches.map(retconAnnotation)].join("\n");
    }) ?? []);
    add(3,"director-note",[input.directorNotes?.scene]);
  }
  blocks.push(...studio.blocks);
  add(3,"beat",[current(input.newestBeat)],"user");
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
      /^(gm|co[-_]gm|clerk|stage[-_]director|director|referee)$/.test(role) ? "gm_steward" :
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
