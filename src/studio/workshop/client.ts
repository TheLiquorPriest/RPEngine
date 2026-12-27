// API-SPEC ch. 3, 7 and CORE-LOGIC-SPEC §9.1. The branch is fixed for a client's lifetime.
import type { PackStudioBindings, PackV54Declarations } from "../../blueprints";
import type { BlueprintGranularity, KeysetPageReply, RuleBindingPolicy } from "../../kernel/types";
import type { Args, BlueprintAudience, DisplayValue, ViewSpecV2HostSlot, ViewSpecV2Document } from "../../blueprints/viewspec";
import type { ViewHost, WorkspacePage } from "../components";
import { studioRequests } from "./http";

export type ApprovalPolicy = "auto" | "preview_before_commit" | "owner_confirm";
export interface BlueprintConfig {
  favoritePinned?: boolean;
  granularity: BlueprintGranularity;
  ruleBindingPolicy: RuleBindingPolicy;
  approvalPolicy: Record<string, ApprovalPolicy>;
}
export interface BlueprintDraft {
  v54?: PackV54Declarations;
  studioBindings?: PackStudioBindings;
  blueprintId: string;
  semver: string;
  source: string;
  viewSpecs: readonly ViewSpecV2Document[];
  description?: string;
  proposal?: { summary: string; validation: { valid: boolean } };
}
export interface Blueprint extends BlueprintDraft, BlueprintConfig {
  title: string;
  summary: string;
  mounted: boolean;
  upgradeAvailable?: boolean;
  latestSemver?: string;
  clauses: readonly string[];
  hooks: readonly { id: string; label: string; paused: boolean }[];
  verbs: readonly { verb: string; label: string; audience: BlueprintAudience; paused?: boolean; defaults?: Args }[];
  bestiary: readonly { title: string; summary: string; traits: readonly { label: string; value: DisplayValue }[] }[];
}
export type ConfigChange = Partial<BlueprintConfig> & { hook?: { hookOrVerb: string; paused: boolean } };
export interface BoundView extends Omit<WorkspacePage, "spec"> {
  blueprintId: string;
  viewSpec: ViewSpecV2Document;
}
export interface FrictionNote {
  frictionId: string;
  turnSeq: number;
  summary: string;
  blueprintId?: string | null;
  detailsJsonb: { surface: string; needed: string; instead: string };
  seededBlueprintDraftId?: string | null;
}
export interface FrictionSeed {
  rule: Blueprint;
  draft: BlueprintDraft;
}
export interface BlueprintValidation {
  compiled: boolean;
  errors: readonly string[];
}
export interface SandboxScenario {
  previewPosture?: "player" | "showrunner" | "workshop";
  ticks: number;
  clockAdvanceMs: number;
  invocations: readonly { tick: number; verb: string; args: Args }[];
  draft?: BlueprintDraft;
}
export interface EntityDiff {
  entityId: string;
  label?: string;
  field: string;
  fieldLabel?: string;
  componentId?: string;
  realityId?: string;
  before: DisplayValue;
  after: DisplayValue;
}
export interface SandboxResult {
  seed: string;
  outcomes: readonly { tick: number; summary: string }[];
  beforeAfterDiff: readonly EntityDiff[];
}
export interface VerbPreview {
  beforeAfterDiff: readonly EntityDiff[];
  wordedPreview: string;
  estimatedCascadeCalls: number;
}
export interface ChangeReceipt {
  receiptId: string;
  headSeq: number;
  realityId: string;
  wordedSummary: string;
}
export interface EvolutionPreview {
  blueprintId: string;
  oldVersion: string;
  newVersion: string;
  headSeq: number;
  realityId: string;
  changes: readonly EntityDiff[];
}
export interface EvolutionCommit {
  draft: BlueprintDraft;
  oldVersion: string;
  expectedHeadSeq: number;
  realityId: string;
  overrides: readonly { entityId: string; field: string; value: DisplayValue }[];
}

// The owning Studio shell supplies navigation, preview-only map and ledger interactions,
// and its Workshop Architect conversation. No model instructions originate in Studio.
export interface ForgeHost extends Pick<ViewHost, "worldId" | "branchId" | "veil" | "openEntity" | "openReceipt" | "illustration" | "moveToken"> {
  page: WorkshopForgeClient["getViewSpecs"];
  describeChange(rule: Blueprint, description: string): Promise<BlueprintDraft>;
  openBlueprint(blueprintId: string): void;
}
export interface WorkshopForgeClient {
  listBlueprints(cursor?: string, signal?: AbortSignal): Promise<KeysetPageReply<Blueprint> & { upgradeAvailableCount?: number }>;
  upgradeFirstParty(): Promise<{
    upgraded: { blueprintId: string; fromSemver: string; toSemver: string; headSeq: number; receiptId?: string }[];
  }>;
  updateConfig(bpId: string, change: ConfigChange): Promise<Blueprint>;
  getViewSpecs(slot: ViewSpecV2HostSlot, cursor?: string, signal?: AbortSignal, blueprintId?: string): Promise<KeysetPageReply<BoundView>>;
  invokeVerb(bpId: string, verb: string, input: { args: Args; dryRun?: boolean; expectedHeadSeq?: number },
    signal?: AbortSignal): Promise<VerbPreview | ChangeReceipt>;
  draftChange(rule: Blueprint, instruction: string): Promise<BlueprintDraft>;
  validateBlueprint(draft: BlueprintDraft, signal?: AbortSignal): Promise<BlueprintValidation>;
  runSandbox(bpId: string, scenario: SandboxScenario, signal?: AbortSignal): Promise<SandboxResult>;
  previewEvolution(bpId: string, draft: BlueprintDraft, signal?: AbortSignal): Promise<EvolutionPreview>;
  commitEvolution(bpId: string, change: EvolutionCommit): Promise<ChangeReceipt>;
  undoReceipt(receipt: ChangeReceipt): Promise<{ receiptId: string; headSeq: number; realityId: string }>;
  listFriction(cursor?: string, signal?: AbortSignal): Promise<KeysetPageReply<FrictionNote>>;
  seedFromFriction(frictionIds: readonly string[]): Promise<FrictionSeed>;
}

// The API accepts declarations inside source only. Keep every v3 panel (including
// multiple workspaces for a slot) separate from the editable grouped v2 layouts.
function forgeDraft({ blueprintId, semver, source, description, viewSpecs }: BlueprintDraft) {
  const bundle = JSON.parse(source);
  const named = Array.isArray(bundle?.viewSpecs) ?
    bundle.viewSpecs.filter((view: ViewSpecV2Document) => view?.partialAudienceStrip) : [];
  return { blueprintId, semver, source, description, viewSpecs: [...named, ...viewSpecs.filter(v => !v.partialAudienceStrip)] };
}

export function createHttpWorkshopClient(baseUrl: string, worldId: string, branchId: string): WorkshopForgeClient {
  const http = studioRequests(baseUrl);
  const id = encodeURIComponent;
  const branch = "/worlds/" + id(worldId) + "/branches/" + id(branchId);
  const blueprints = branch + "/blueprints";
  const forge = branch + "/workshop/blueprints";
  const page = (cursor?: string) => cursor ? "?cursor=" + id(cursor) : "";
  return {
    listBlueprints: (cursor, signal) => http.get(blueprints + page(cursor), signal),
    upgradeFirstParty: () => http.write(blueprints + "/upgrade-first-party", {}),
    updateConfig: (bpId, change) => http.write(blueprints + "/" + id(bpId) + "/config", change, undefined, "PATCH"),
    getViewSpecs: (slot, cursor, signal, blueprintId) => {
      const query = new URLSearchParams();
      if (cursor) query.set("cursor", cursor);
      if (blueprintId) query.set("blueprintId", blueprintId);
      return http.get(branch + "/viewspecs/" + id(slot) + (query.size ? "?" + query : ""), signal);
    },
    invokeVerb: (bpId, verb, input, signal) =>
      http.write(blueprints + "/" + id(bpId) + "/verbs/" + id(verb) + "/invoke", input, signal),
    async draftChange(rule, instruction) {
      const { bundle, summary, validation } = await http.write<{
        bundle: { id: string; semver: string; description: string; viewSpecs: ViewSpecV2Document[] };
        summary: string; validation: { valid: boolean };
      }>(forge + "/" + id(rule.blueprintId) + "/draft-change", { instruction, bundle: JSON.parse(rule.source) });
      if (!validation.valid || bundle.id !== rule.blueprintId) throw Error("Invalid rule draft");
      const panels = new Map<ViewSpecV2HostSlot, ViewSpecV2Document>();
      for (const { hostSlot, nodes } of bundle.viewSpecs.filter(view => !view.partialAudienceStrip)) {
        const existing = panels.get(hostSlot);
        if (existing) existing.nodes.push(...nodes);
        else panels.set(hostSlot, { hostSlot, nodes: [...nodes] });
      }
      return {
        blueprintId: bundle.id, semver: bundle.semver, description: bundle.description,
        source: JSON.stringify(bundle, null, 2), viewSpecs: [...panels.values()], proposal: { summary, validation },
      };
    },
    validateBlueprint: (draft, signal) => http.write(forge + "/validate", forgeDraft(draft), signal),
    runSandbox: (bpId, scenario, signal) => http.write(forge + "/" + id(bpId) + "/test-preview", { previewPosture: "workshop", ...scenario,
      draft: scenario.draft && forgeDraft(scenario.draft) }, signal),
    previewEvolution: (bpId, draft, signal) => http.write(forge + "/" + id(bpId) + "/evolve-preview", forgeDraft(draft), signal),
    commitEvolution: (bpId, change) => http.write(forge + "/" + id(bpId) + "/evolve-commit", { ...change, draft: forgeDraft(change.draft) }),
    undoReceipt: ({ receiptId, headSeq, realityId }) => http.write(branch + "/receipts/" + id(receiptId) + "/undo",
      { expectedHeadSeq: headSeq, realityId }),
    listFriction: (cursor, signal) => http.get(branch + "/friction" + page(cursor), signal),
    seedFromFriction: frictionIds => http.write(forge + "/seed-from-friction", { frictionIds }),
  };
}

// API §11. Context inventories and current desk parts have independent cursors.
// A revision identifies a whole window, not the selected entry or byte range.
export type WindowMeta = {
  windowId:string; kind:"standing"|"window_desk"|"mux.artifact.part"; title:string; role?:string|null;
  revision:number; tokenEstimate?:number|null; capacityTokens?:number|null; byteSize:number;
  partCount:number; updatedAtMs:number; isColdArchive:boolean;
};
export type WindowPart = {partId:string; path:string; byteSize:number; isColdArchive:boolean};
export type WindowSlice = {
  byteOffset:number; nextByteOffset:number|null; totalBytes:number; sliceText:string; matchByteOffset?:number|null;
};
export type WindowEdit =
  | {action:"drop_entry"|"restore_entry"; entryIds:number[]}
  | {action:"handoff"; text:string; entryIds?:number[]}
  | {action:"replace_slice"; partId:string; byteOffset:number; byteLength:number; text:string}
  | {action:"archive_part"; partId:string};
export type ContextEntry = {
  entryId:number; kind:string; role?:string; tool?:string; inContext:boolean; tokens?:number;
  attachment?:"required_read"|"required_outlined"|"missing"|"reference"; preview:string;
};
export type WindowDetail = {
  meta:WindowMeta & {relPath?:string; parts?:WindowPart[]; nextCursor?:string|null};
  initialSlice?:WindowSlice; items?:ContextEntry[]; nextCursor?:string|null;
};
export const sliceBytes=64*1024;
export const byteLength=(text:string)=>new TextEncoder().encode(text).byteLength;
