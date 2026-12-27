// CORE §§5.1, 6.3, 8.3 and RPH §§3.1, 8.1. Assemble already membrane-filtered seat material.
import { parseFrontmatter,compileZonedPrompt, diffPromptZoneBreakdowns, recordPromptZonesSpan,
  type CompileZonedPromptOptions, type CompiledZonedPrompt, type PromptCacheZone, type PromptZoneBlock,
  type PromptZoneBreakdown } from "rp-harness";
import type { TelemetryContext } from "@earendil-works/pi-telemetry";
import { resolve } from "node:path";
import { extractAndStripThoughtSpans } from "../prose";
import type { BlueprintAudience, BlueprintMount } from "../../blueprints";
import type { CanonActivationRule, CompetenceEnvelope, RetconFence } from "../../kernel/types";
import { castRole } from "../../wiki/search/scope";
import { castText, auditCharacterMembrane, publicWorld as stripWorldSecrets } from "../../guidance/world";
import { companyRole, seatStudio, visibleDocument, type StudioConfig } from "../../guidance/studio";
import { applyContinuity, matchingRetcons, retconAnnotation } from "../../wiki/compiler/fences";

export { stripWorldSecrets, auditCharacterMembrane };

type Slot = CanonActivationRule["promptSlot"];
export function promptSlotZone(slot: Slot): PromptCacheZone {
  if (slot === "WORLD_LAW" || slot === "CRAFT_VOICE") return 1;
  if (slot === "POST_HISTORY_CRAFT") return 3;
  return 2;
}

export type ChronicleContext = {
  text:string; turnSeq:number; side?:"player"|"reply"|"both"; entityIds?:readonly string[];
  excludePlayerInput?:boolean; excludeAiReply?:boolean; sendTimeLeaveOut?:boolean;
};

export function includeChronicleContext(part:ChronicleContext,currentTurnSeq=Infinity) {
  if (part.turnSeq>=currentTurnSeq) return true;
  const side=part.side ?? "reply";
  return !(side!=="reply" && part.excludePlayerInput || side!=="player" && part.excludeAiReply);
}

export interface SeatPrompt {
  currentTurnSeq?:number;
  role?: string;
  seatId?: string;
  boundaries?: string;
  publicWorld?: string;
  showrunnerNotes?: string;
  personas?: readonly { seatId:string; observableIdentity:string; privateBackstory?:string }[];
  retconFences?: readonly RetconFence[];
  availableOnRequest?: readonly { slug:string; title:string; estimatedTokens:number; category?:string; proximity?:number }[];
  studio?: StudioConfig;
  directorNotes?: Partial<Record<"branch" | "chapter" | "scene",string>>;
  verbatimTail?: readonly (string | ChronicleContext)[];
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
  digests: readonly (string | ChronicleContext)[];
  tier2Memories: readonly string[];
  tier1Slots: readonly string[];
  worldClockMs: number;
  sensoryReceipts: readonly string[];
  castStakes?:string;
  arrival?:string;
  newestBeat: string;
}

const TIER3_BUDGET_ERROR = "Tier 3 exceeds the live seat budget";

export function formatAtHandCatalog(entries: NonNullable<SeatPrompt["availableOnRequest"]>,options?:CompileZonedPromptOptions) {
  type Handle=typeof entries[number];
  const categories=new Map<string,{count:number;first:Handle}>();
  const hooks:Handle[]=[];
  for (const entry of entries) {
    const key=entry.category || entry.slug.split(/[-/:]/,1)[0];
    const group=categories.get(key);
    if (!group) categories.set(key,{count:1,first:entry});
    else {
      group.count++;
      if ((entry.proximity ?? 0)>(group.first.proximity ?? 0)) group.first=entry;
    }
    if (entry.proximity===undefined || entry.proximity>0) hooks.push(entry);
  }
  const compact=(value:string)=>value.replace(/\s+/gu," ").trim();
  const catalog=[...categories].sort((a,b)=>b[1].count-a[1].count || a[0].localeCompare(b[0]));
  const fits=(content:string)=>Buffer.byteLength(content)<=32000 && compileZonedPrompt([{
    id:"z2.at_hand.0",zone:2,role:"system",slot:"at_hand",content,volatility:"working_set",
  }],options).totalEstimatedTokens<=8000;
  let content="";
  function append(lines:Iterable<string>,budget:number) {
    const items:string[]=[];
    let bytes=Buffer.byteLength(content);
    for (const line of lines) {
      const n=Buffer.byteLength(line)+1;
      if (n>budget) continue;
      if (bytes+n>budget) break;
      items.push(line);
      bytes+=n;
    }
    const prefix=(n:number)=>[content,...items.slice(0,n)].filter(Boolean).join("\n");
    let lo=0,hi=items.length;
    while (lo<hi) {
      const mid=Math.ceil((lo+hi)/2);
      if (fits(prefix(mid))) lo=mid;
      else hi=mid-1;
    }
    content=prefix(lo);
  }
  append((function*(){
    for (const [key,{count,first}] of catalog)
      yield JSON.stringify({category:compact(key),count,canon_read:first.slug});
  })(),hooks.length ? 12000 : 32000);
  hooks.sort((a,b)=>(b.proximity ?? 0)-(a.proximity ?? 0));
  append((function*(){
    for (const {slug,title,estimatedTokens} of hooks)
      yield JSON.stringify({canon_read:slug,title:compact(title),estimatedTokens});
  })(),32000);
  return content;
}

// CORE §15.3. An allowlist, separate from the company Studio compiler.
export function compileCharacterZones(input:SeatPrompt,options?:CompileZonedPromptOptions,
  previous?:CompiledZonedPrompt | readonly PromptZoneBreakdown[]) {
  if (!input.seatId || !("tier3Self" in input.identity)) throw new TypeError("Missing character identity");
  const blocks:PromptZoneBlock[]=[],volatility=["static","session_stable","working_set","volatile"] as const;
  const add=(zone:PromptCacheZone,slot:string,values:readonly (string | undefined)[])=>{
    values.forEach((raw,i)=>{
      const content=raw && castText(raw);
      if (content) blocks.push({zone,id:"z"+zone+"."+slot+"."+i,slot,content,
        role:slot==="beat"?"user":"system",volatility:volatility[zone]});
    });
  };
  add(0,"role",[input.roleGuidance]);
  add(0,"tools",input.toolSchemas);
  for (const zone of [1,2] as const) add(zone,"blueprint",input.guidanceFragments.flatMap(f=>
    typeof f==="string" ? zone===1 ? [f] : [] : f.zone===zone ? [f.content] : []));
  add(1,"tier3",[input.identity.tier3Self]);
  if (compileZonedPrompt(blocks.filter(b=>b.slot==="tier3"),options).totalEstimatedTokens>1200)
    throw new RangeError(TIER3_BUDGET_ERROR);
  const own=input.personas?.find(p=>p.seatId===input.seatId);
  add(1,"identity",[own?.observableIdentity,own?.privateBackstory]);
  const skill=input.competence;
  if (skill) add(2,"competence",[...Object.values(skill.domains).map(d=>d.basis),...skill.hardLimitations,...skill.conditions ?? []]);
  add(2,"wiki",input.wiki.filter(w=>!["CRAFT_VOICE","DIRECTOR_NOTE","POST_HISTORY_CRAFT","PERSONA"].includes(w.promptSlot)
    && !/(?:retcon|protected.unknown|digest|persona|boundaries|world\.md)/i.test(w.id)).map(w=>w.content));
  add(2,"tier2",input.tier2Memories);
  add(3,"tier1",input.tier1Slots);
  add(3,"cast-stakes",[input.castStakes]);
  add(3,"inbox",input.sensoryReceipts);
  add(3,"intent",[input.newestBeat]);
  add(3,"beat",[input.arrival]);
  const text=blocks.map(b=>b.content).join("\n");
  const audit=auditCharacterMembrane(text,input.personas?.flatMap(p=>
    p.seatId!==input.seatId && p.privateBackstory ? [p.privateBackstory]:[]));
  if (!blocks.some(b=>b.slot==="beat") || Object.values(audit).some(h=>h.length))
    throw new TypeError("Character perception failed the membrane audit");
  const prompt=compileZonedPrompt(blocks,options);
  return {...prompt,prefixBreak:previous ? diffPromptZoneBreakdowns(previous,prompt) : undefined};
}

export function compileSeatPrompt(input: SeatPrompt, options?: CompileZonedPromptOptions,
  previous?: CompiledZonedPrompt | readonly PromptZoneBreakdown[]) {
  if (castRole(input.role) || "tier3Self" in input.identity) return compileCharacterZones(input,options,previous);
  const blocks: PromptZoneBlock[] = [];
  const volatility = ["static", "session_stable", "working_set", "volatile"] as const;
  const role = companyRole(input.role) ?? input.role?.toLowerCase() ?? "author";
  const company=companyRole(role);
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
  add(1,"pillars",[identity.world,input.boundaries,visible("WRITING.md") ? identity.writing : undefined,
    visible("SIMULATION.md") ? identity.simulation : undefined,
    ...input.personas?.flatMap(p=>[p.observableIdentity,p.privateBackstory]) ?? []]);
  if (director) add(1,"director-note",[input.directorNotes?.branch]);
  if (input.competence) add(2,"competence",[JSON.stringify(input.competence)]);
  add(2,"scene",[input.sceneFrame,input.topology,director ? input.showrunnerNotes : undefined]);
  const fences=company ? (input.retconFences ?? []).filter(f=>!f.retracted) : [];
  const substitutions=fences.filter(f=>f.supersededClaim);
  const current=(text:string)=>company==="narrator" ? applyContinuity(text,substitutions) : text;
  for (const entry of input.wiki) {
    if (!visible(entry.id)) continue;
    if (entry.promptSlot==="POST_HISTORY_CRAFT" && (!company || !reminder.includes(company)) || entry.promptSlot==="DIRECTOR_NOTE" && !director) continue;
    const zone = promptSlotZone(entry.promptSlot);
    const section=zone===1 ? "pillars.wiki" : zone===3 ? "closing-craft.wiki":"wiki";
    blocks.push({ zone, id:"z"+zone+"."+section+"."+encodeURIComponent(entry.id), slot:entry.promptSlot, role:"system",
      content:current(entry.content), volatility:entry.volatility ?? volatility[zone] });
  }
  add(2,"retcon",fences.map(f=>f.canonicalTruth));
  if (input.availableOnRequest?.length) {
    add(2,"at_hand",[formatAtHandCatalog(input.availableOnRequest,options)]);
  }
  const publicText = (text:string)=>current(extractAndStripThoughtSpans(text).publicProse);
  if (director || role==="clerk") add(2,"digest",input.digests.map(part=>typeof part==="string" ? publicText(part) :
    includeChronicleContext({...part,side:part.side ?? "both"},input.currentTurnSeq) ? publicText(part.text) : undefined));
  add(2,"tier2",input.tier2Memories.slice(0,8));
  if (director) add(2,"director-note",[input.directorNotes?.chapter]);
  add(3,"tier1",input.tier1Slots.slice(0,12));
  add(3,"salience",input.salience ?? []);
  add(3,"clock",[String(input.worldClockMs)]);
  add(3,"inbox",input.sensoryReceipts);
  if (director || company==="editor") {
    add(3,"tail",input.verbatimTail?.map(beat=>{
      if (typeof beat==="string") return publicText(beat);
      if (!includeChronicleContext(beat,input.currentTurnSeq)) return;
      const text=publicText(beat.text);
      if (company==="narrator") return text;
      const matches=matchingRetcons(fences,beat.turnSeq,[...beat.entityIds ?? []],text);
      return [text,...matches.map(retconAnnotation)].join("\n");
    }) ?? []);
    if (director) add(3,"director-note",[input.directorNotes?.scene]);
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
  import.meta.url.endsWith(".ts") ? "../../../guidance" : "guidance"),toolSearch=false,witnesses?:ReadonlyMap<string,Set<string>>) {
  const fragments=mounts.flatMap(m=>!m.enabled || m.granularity==="off" || !m.bundle ? [] :
    m.bundle.guidanceFragments.filter(f=>f.loadCondition==="always_when_active" ||
      (f.loadCondition==="scene_entity_present" ? present.has(m.blueprintId) : toolSearch)).map(f=>({...f,blueprintId:m.blueprintId})));
  const files=new Map<string,Promise<string>>();
  for (const {markdownPath:path} of fragments) {
    if (!/^\.skills\/blueprints\/fragments\/[a-zA-Z0-9_-]+\.md$/.test(path)) throw new RangeError("Invalid guidance fragment");
    if (!files.has(path)) files.set(path,Bun.file(resolve(root,path)).text());
  }
  const loaded=await Promise.all(fragments.map(async f=>({...f,body:parseFrontmatter(await files.get(f.markdownPath)!).body.trim()})));
  function zoned(seat:string) {
    const role=seat.toLowerCase().replaceAll(" ","_");
    const audience:BlueprintAudience|undefined=/^(lead|author|co[-_]writer)$/.test(role) ? "author_horizon" :
      /^(gm|co[-_]gm|clerk|assistant|keeper|stage[-_]director|director|referee)$/.test(role) ? "gm_steward" :
      /^workshop[-_]architect$/.test(role) ? "workshop_architect" :
      /^(character|principal_character|ensemble|understudy)(:.+)?$/.test(role) ? "pov_actor" : undefined;
    const byContent = new Map<string, 1 | 2>();
    const actor=seat.slice(seat.indexOf(":")+1);
    for (const f of loaded) if (f.body && audience && f.audiences.includes(audience)) {
      if (audience==="pov_actor" && f.loadCondition==="scene_entity_present" && !witnesses?.get(actor)?.has(f.blueprintId)) continue;
      // A second scene reference cannot move an always-active fragment.
      if (f.loadCondition==="always_when_active") byContent.set(f.body,1);
      else if (!byContent.has(f.body)) byContent.set(f.body,2);
    }
    return Array.from(byContent, ([content,zone])=>({content,zone}));
  }
  return Object.assign((seat:string)=>zoned(seat).map(f=>f.content), {zoned});
}
