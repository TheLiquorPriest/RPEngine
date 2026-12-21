// Shipped surface for CORE-LOGIC-SPEC §§6.2, 7, 9 and 11. Keep independent of the
// files on disk so deleting both a grant and a reference still fails the gate.
export const RPE_V5_TOOL_NAMES = [
  "chronicle_search", "chronicle_span", "world_graph_query", "epistemic_query", "recall", "canon_check", "canon_read",
  "write_reply", "reply_edit", "reply_release", "picture_draw", "friction", "lore_propose", "cast_objection",
  "mind_consolidate", "growth_propose", "desk_read", "desk_write", "whisper_bid", "reality_link", "reality_shift",
  "pose_move", "item_transfer", "portal_set", "trial_roll", "clock_advance", "bp_invoke", "wiki_edit", "macro_eval",
] as const;

export const RPH_BUILTIN_TOOL_NAMES = ["say", "listen", "window", "tool_search", "file_read", "file_write"] as const;

export const CANONICAL_16_ROLES = [
  "author", "co-writer", "gm", "co-gm", "narrator", "editor", "keeper", "clerk", "director", "referee",
  "character", "ensemble", "understudy", "assistant", "workshop-architect", "corpus-excavator",
] as const;

export const BLUEPRINT_SKILLS = {
  combat: ["combat"],
  economy: ["economy-core", "economy-modern-banking"],
  groups: ["collectives-governance"],
  "items-and-wardrobe": ["outfits-edc"],
  "places-and-maps": ["travel-tactics"],
  "ruleset-and-sheets": ["d20", "sheets"],
  time: ["calendar-culture"],
  vehicles: ["vehicles"],
  weather: ["weather"],
} as const;

export const CANONICAL_12_BLUEPRINT_IDS = [
  "economy-core", "economy-modern-banking", "collectives-governance", "outfits-edc", "castlife", "d20", "combat",
  "vehicles", "weather", "sheets", "calendar-culture", "travel-tactics",
] as const;

export const STUDIO_SKILLS = [
  "bootstrap", "rpe-bootstrap", "rpe-build", "rpe-characters", "rpe-files", "rpe-lore-import", "rpe-revise",
  "rpe-rules-hooks", "rpe-tuning",
] as const;

export const CORE_SKILLS = [
  "prose-craft", "scene-craft", "verse", "voice", "theme", "genre", "premise", "story-arcs", "continuity",
  "long-input", "scene-end", "chapter-pass", "casting", "player-agency", "outline", "table",
  "worldbuilding", "realities", "offscreen", "quests", "lore-proposals", "research",
] as const;

export const CANONICAL_40_SKILLS = [...CORE_SKILLS, ...Object.keys(BLUEPRINT_SKILLS), ...STUDIO_SKILLS] as const;

export const CANONICAL_20_WORKFLOWS = [
  "new", "line", "scene", "production", "skip", "ruling", "swipe", "revise", "continue", "prefill",
  "impersonate", "edited", "earlier", "delete", "unplayed", "group", "request", "no-premise", "base-older", "growth",
] as const;
