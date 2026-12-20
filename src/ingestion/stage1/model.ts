// CORE §§5, 10 and API §9. Shared staging identities and the typed, metered
// extraction boundary. A model gets a passage or one actor's evidence, never SQL.
import { arr, int, map, num, obj, oneOf, opt, str, union, unknown, type Static } from "@earendil-works/pi-schema";
import type { ApiErrorCode, CognitiveProvenance, EraAlias, Tier1WorkingSlot } from "../../kernel/types";
import type { GeologicalCore } from "../../minds/tiers";

export const domains=["rules_mechanics","world_locations","cast_minds_secrets","timeline_story","open_threads_conflicts"] as const;
export type Domain=typeof domains[number];
export const depths=["express","balanced","exhaustive"] as const;
export type Depth=typeof depths[number];
export const authorities=["authoritative_canon","story_transcript","unreliable_testimony","rules_mechanics"] as const;
export type Authority=typeof authorities[number];
export const kinds=["novels","chat_jsonl","character_card_v2_v3","lumiverse_world_book","stat_sheet_csv_json","rpe_v4_db"] as const;
const key=str({minLength:1,maxLength:128,pattern:"^[a-zA-Z0-9_@.:-]+$"});
export const sourceSchema=obj({
  kind:oneOf(kinds),authority:oneOf(authorities),name:opt(str({maxLength:512})),sourceId:opt(key),
  encoding:opt(oneOf(["base64","utf8"])),content:opt(union([str(),map(unknown()),arr(unknown())])),
  uploadId:opt(key),parts:opt(int({minimum:1})),actorId:opt(key),
  memory_font_colors:opt(map(str())),format:opt(str({maxLength:32})),
});
export const spend=num({minimum:0});
export type Source=Static<typeof sourceSchema>;
export type Fields=Record<string,any>;
export interface Citation {
  sourceId:string; chapterOrMsg:string; byteRange:[number,number]; pointer?:string;
}
export interface Chunk {
  ordinal:number; kind:Source["kind"]; authority:Authority; passage:string; citation:Citation; converted:Fields;
}
export type Severity="none"|"soft"|"hard_contradiction"|"causal_break"|"protected_unknown_clash";
export interface AttendanceGraph { sceneId:string; witnesses:string[] }
export interface RumorTransmissionGraph { from:string; to:string; message:string; spin:string; hops:number }
export interface Evidence {
  sceneId:string; text:string; spin:string; mode:"firsthand"|"rumor"; sourceActorId:string;
  hops:number; clockMs:number; citation:Citation;
}
export interface Keystone {
  sceneId:string; subjectiveText:string; retention:"scar"|"oath"|"secret"; emotionalCharge:number;
  worldClockMs:number; provenance:CognitiveProvenance;
}
export interface Mind {
  actorId:string; tier1:Omit<Tier1WorkingSlot,"updatedAtTurnSeq">[]; tier2:Keystone[]; tier3:GeologicalCore;
}
export interface Extraction {
  people?:{name:string; actorId?:string; aliases?:(string|EraAlias)[]}[];
  places?:string[]; witnesses?:string[]; rumors?:RumorTransmissionGraph[];
  claims?:{subject:string; value:string; actorId?:string; severity?:Severity}[];
  openThreads?:string[]; protectedUnknowns?:string[]; stats?:Fields[];
}
export interface Meter {
  signal:AbortSignal; requestId:string; maxCostUsd:number;
}
export interface Extractors {
  // A provider must enforce this upper bound and deduplicate by requestId.
  maxCostUsd:number;
  excavate?:(chunk:Chunk,meter:Meter)=>Promise<Extraction>;
  crystallize?:(input:{actorId:string; evidence:Evidence[]; reliveSceneId?:string},meter:Meter)=>Promise<Mind>;
}
export type ProposalKind="person"|"place"|"opening"|"wiki"|"scene"|"claim"|"thread"|"unknown"|"mechanics"|"field"|"mind";
export interface Proposal {
  kind:ProposalKind; payload:Fields; citation:Citation; authority:Authority; actorId?:string;
  confidence?:number; severity?:Severity; subject?:string; value?:string; dependents?:number;
}
export const categories:Record<ProposalKind,Domain>={
  person:"cast_minds_secrets",mind:"cast_minds_secrets",place:"world_locations",wiki:"world_locations",
  opening:"timeline_story",scene:"timeline_story",claim:"open_threads_conflicts",thread:"open_threads_conflicts",
  unknown:"open_threads_conflicts",field:"rules_mechanics",mechanics:"rules_mechanics",
};
export class IntakeError extends Error {
  constructor(readonly code:ApiErrorCode,message:string) { super(message); }
  static invalid(message:string):never { throw new IntakeError("schema_invalid",message); }
  static missing():never { throw new IntakeError("not_found","We couldn’t find that record."); }
  static stale():never { throw new IntakeError("head_seq_conflict","The draft changed. Refresh it and try again."); }
}

export class Identity {
  static key(name:string) {
    const normalized=name.trim().normalize("NFKC").toLowerCase();
    if (!normalized) IntakeError.invalid("Supply a character or place name.");
    return /^[a-z0-9_@.:-]{1,128}$/.test(normalized.replace(/\s+/g,"-")) ?
      normalized.replace(/\s+/g,"-") : "id-"+new Bun.CryptoHasher("sha256").update(normalized).digest("hex").slice(0,24);
  }
  static people(list:unknown):string[] {
    const values=Array.isArray(list) ? list : typeof list==="string" ? list.split(/[,;]|\s+and\s+/i) : [];
    return [...new Set(values.map(v=>String(v?.actorId ?? v?.name ?? v).trim()).filter(Boolean))];
  }
}
