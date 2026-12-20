// Core §§4.3, 7.1, 9.1. All reads are synchronous projections of the supplied branch,
// reality, turn and authenticated seat. Never give a template a host object or function.
import type { Span, MacroDiagnostic, Expression } from "../parser/ast";
import type { CacheZoneRank, MacroSurface } from "../zones";
import type { SecretTwinIndex } from "../secrets/twins";
import type { SeededPrng } from "./random";

export type OutputEncoding = "markdown_prose" | "plain_text" | "viewspec_label";
export type MacroAudience = "omniscient" | "spoiler_safe" | `character:${string}`;
export interface MacroEvalContext {
  readonly worldId: string;
  readonly branchId: string;
  readonly realityId: string;
  readonly asOfTurnSeq: number;
  readonly viewerSeatId: string;
  readonly viewerRole: string;
  readonly veilState: "down" | "open";
  readonly cacheZone?: CacheZoneRank;
  readonly surface: MacroSurface;
  readonly outputEncoding: OutputEncoding;
  /** Retain navigation edges in a Wiki document. Unlabelled sections still transclude. */
  readonly preserveWikiLinks?: boolean;
  readonly prngSeed: bigint;
  readonly maxDepth: 8;
  readonly maxWikiTransclusionDepth: 4;
  readonly maxExpandedBytes: 131_072;
}

export type ScalarAmount =
  | { readonly kind: "exact"; readonly value: number; readonly unit: string; readonly minorUnits?: number }
  | { readonly kind: "vague"; readonly prose: string; readonly band: "trivial" | "modest" | "significant" | "heavy" | "ruinous" };

export type MacroValue = string | number | boolean | ScalarAmount;
export type MacroScope = "local" | "caller" | "scene" | "blueprint" | "world";
export type MacroLookup = Exclude<Expression, { kind: "roll" | "random" | "pick" }>
  | { kind: "knows" | "in_scene"; args: string[] };
export type Visibility = "public" | "hidden" | "gm" | "secret" | "layer4" | readonly string[];
export interface MacroBinding {
  readonly visibility: Visibility;
  readonly value: MacroValue;
  readonly sourceRef?: string;
}

export const AUTOCOMPLETE_GROUPS = [
  "Characters & Aliases", "Scene & World Clock", "Wiki Outlets", "Blueprint Values", "Conditionals & Helpers",
] as const;
export interface MacroSymbol {
  readonly group: typeof AUTOCOMPLETE_GROUPS[number];
  readonly symbol: string;
  readonly visibility: Visibility;
  readonly surfaces?: readonly MacroSurface[];
}

export type Lens = Pick<MacroEvalContext, "viewerSeatId" | "viewerRole" | "veilState">;
export interface MacroResolver {
  // An absent binding continues the scope search. A restricted binding shadows lower scopes.
  lookup(scope: MacroScope, query: MacroLookup, ctx: MacroEvalContext): MacroBinding | undefined;
  // The registry is authoritative, including homonyms outside a viewer's slice.
  // Return at most two distinct matches. Zero and many both keep the block closed.
  resolveSeats(name: string, ctx: MacroEvalContext): readonly string[];
  knowsSecret?(normSha256: string, ctx: MacroEvalContext): boolean;
  heldSecrets?(ctx: MacroEvalContext): ReadonlyMap<string, number>;
  readonly secretTwins?: SecretTwinIndex;
  createPrng?(seed: bigint): SeededPrng;
  // Provide a prefix-indexed, seat-filtered projection in this resolver's world/branch.
  autocomplete?(query: Lens & { prefix: string; surface: MacroSurface; limit: number }): Iterable<MacroSymbol>;
}

export interface RedactedSpan extends Span {
  readonly kind: "secret" | "twin" | "unavailable";
  readonly redacted: boolean;
}
export interface SourceChip extends Span {
  readonly sourceRef: string;
}
export interface MacroResult {
  resolvedText: string;
  redactedSpans: RedactedSpan[];
  sourceChips: SourceChip[];
  cacheZoneRank: CacheZoneRank;
  diagnostics: MacroDiagnostic[];
}

export function omniscient(lens: Lens): boolean {
  return lens.veilState === "open" && ["omniscient", "owner", "GM", "Author", "Showrunner"].includes(lens.viewerRole);
}

export function visible(visibility: Visibility, lens: Lens): boolean {
  if (visibility === "public") return true;
  if (Array.isArray(visibility)) return visibility.includes(lens.viewerSeatId) || omniscient(lens);
  return (visibility === "gm" || visibility === "secret" || visibility === "layer4") && omniscient(lens);
}

export function boundContext(ctx: MacroEvalContext): MacroEvalContext {
  return !omniscient(ctx) && ctx.veilState !== "down" ? { ...ctx, veilState: "down" } : ctx;
}
