// API §§1.4, 8 and UX §8. Authorize the complete request before reading any lens.
import { assertMacroSurfaceAllowed, type MacroSurface } from "../zones";
import {
  AUTOCOMPLETE_GROUPS, omniscient, visible, type Lens, type MacroAudience, type MacroEvalContext,
  type MacroResolver, type MacroResult,
} from "./context";
import { evaluateMacro } from "./evaluate";

export class MacroAudienceError extends Error {
  readonly status = 403;
  constructor(readonly code: "veil_locked" | "seat_forbidden") {
    super(code === "veil_locked" ? "Switch to Showrunner to preview this view." : "This view is unavailable to your seat.");
    this.name = "MacroAudienceError";
  }
}

function audienceContext(base: MacroEvalContext, audience: MacroAudience): MacroEvalContext {
  const character = audience.startsWith("character:")
    ? audience === base.viewerSeatId ? base.viewerSeatId : audience.slice("character:".length)
    : undefined;
  if (audience !== "omniscient" && audience !== "spoiler_safe" && !character)
    throw new MacroAudienceError("seat_forbidden");
  const other = audience === "omniscient" || character !== undefined && character !== base.viewerSeatId;
  if (other && !omniscient(base))
    throw new MacroAudienceError(base.viewerRole === "owner" ? "veil_locked" : "seat_forbidden");
  if (audience === "omniscient") return { ...base, viewerRole: "omniscient" };
  return {
    ...base, viewerSeatId: character ?? base.viewerSeatId,
    viewerRole: base.viewerRole === "seat_player" || base.viewerRole === "hud_companion" ? base.viewerRole : "character",
    veilState: "down",
  };
}

export type AudiencePreview = MacroResult & { audience: MacroAudience };
export function evaluateMacroForAudiences(template: string, baseCtx: MacroEvalContext,
  audiences: readonly MacroAudience[], resolver: MacroResolver): AudiencePreview[] {
  assertMacroSurfaceAllowed(baseCtx.surface);
  const contexts = audiences.map(audience => audienceContext(baseCtx, audience));
  return audiences.map((audience, i) => ({ audience, ...evaluateMacro(template, contexts[i], resolver) }));
}

const builtins: readonly (readonly string[])[] = [
  ["pov.name", "self.name", "self.pronouns", "name(entity)", "known_name(entity)", 'pronoun(entity, "subj")'],
  ["scene.place.name", "world.title", "world.clock.date", "world.clock.weekday", "world.clock.time", "clock()"],
  [], [],
  ["#if exists(pov.name)", '#secret known="..."', "pick::a|b|c", "random::a|b|c", "roll::2d6+3", "trim", "else", "/if", "/secret"],
];

export interface AutocompleteAsk {
  prefix: string;
  surface: MacroSurface;
  veilState: Lens["veilState"];
  viewerSeatId: string;
  viewerRole?: Lens["viewerRole"];
  resolver: Pick<MacroResolver, "autocomplete">;
}

export function getMacroAutocomplete(ask: AutocompleteAsk) {
  assertMacroSurfaceAllowed(ask.surface);
  const { viewerSeatId, viewerRole = "seat_player", surface } = ask;
  const lens = { viewerSeatId, viewerRole, veilState: ask.veilState };
  if (!omniscient(lens)) lens.veilState = "down";
  let prefix = ask.prefix.trimStart();
  if (prefix.startsWith("{{")) prefix = prefix.slice(2).trimStart();
  prefix = prefix.toLowerCase();
  const groups = AUTOCOMPLETE_GROUPS.map(group => ({ group, symbols: [] as string[] }));
  const limit = 200;
  const seen = new Set<string>();
  function add(i: number, symbol: string) {
    if (i >= 0 && symbol.toLowerCase().startsWith(prefix) && !seen.has(symbol) && seen.size < limit) {
      seen.add(symbol);
      groups[i].symbols.push(symbol);
    }
  }
  builtins.forEach((symbols, i) => symbols.forEach(symbol => add(i, symbol)));
  const matches = ask.resolver.autocomplete?.({ ...lens, prefix, surface, limit });
  if (matches) {
    let consumed = 0;
    for (const row of matches) {
      if (++consumed > limit || seen.size === limit) break;
      if (!visible(row.visibility, lens) || row.surfaces && !row.surfaces.includes(surface)) continue;
      add(AUTOCOMPLETE_GROUPS.indexOf(row.group), row.symbol);
    }
  }
  return groups;
}
