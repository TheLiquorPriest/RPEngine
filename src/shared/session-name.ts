// Pure display naming for standing sessions and company lanes (`4.01-tasks.md` §4.60 (b)-(c), §5.3):
// maps every lane definition (after passing legacy names through `displayDefinitionName` from 4.62)
// to the exact human-readable name shown on the Turn page, Sessions page, and Live view.
// Sandboxed-safe: runs in both server and UI zones.

import { displayDefinitionName } from "./moves";

/** The role bucket of a standing session, for ordering Housekeeping now: people first, then heads, the Author last. */
export type StandingRole = "person" | "head" | "author";

/** Exact lane display names from `4.01-tasks.md` §5.3. */
const LANE_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  author: "The Author",
  "co-writer": "The Co-writer",
  gm: "The GM",
  "co-gm": "The Co-GM",
  director: "The director",
  keeper: "The keeper",
  clerk: "The Clerk",
  narrator: "The narrator",
  editor: "The editor",
  historian: "The historian",
};

/** Exact display name for the user's character's understudy (`4.01-tasks.md` §5.3). */
export const UNDERSTUDY_NAME = "Your character's understudy";

/** Canonicalizes a definition or standing key's prefix through `4.62`'s moves helper (`author-assistant` -> `co-writer`). */
export function canonicalDefinitionName(raw: string): string {
  const clean = raw.trim().replace(/^@/, "");
  if (clean === "") return "";
  const colon = clean.indexOf(":");
  if (colon > 0) return displayDefinitionName(clean.slice(0, colon));
  return displayDefinitionName(clean);
}

/** Display name for a company lane definition (e.g. `"author"` -> `"The Author"`, `"author-assistant"` -> `"The Co-writer"`). */
export function laneDisplayName(definition: string): string {
  const canonical = canonicalDefinitionName(definition);
  if (canonical === "") return definition;
  return LANE_DISPLAY_NAMES[canonical] ?? canonical;
}

/** Role bucket of a standing session (`person`, `head`, or `author`) for Housekeeping ordering. */
export function standingRoleOf(info: { key?: string | null; definition?: string | null }): StandingRole {
  const key = (info.key ?? "").trim().replace(/^@/, "");
  const def = canonicalDefinitionName(info.definition ?? key);
  if (key.startsWith("character:") || key.startsWith("ensemble:") || def === "character" || def === "ensemble") {
    return "person";
  }
  if (key === "author" || def === "author") return "author";
  return "head";
}

/** Sort rank for Housekeeping now: people (0), then heads (1), then Author (2). */
export function housekeepingRoleRank(role: StandingRole): number {
  return role === "person" ? 0 : role === "head" ? 1 : 2;
}

/**
 * Fallback display name for any session or agent when server-resolved cast names are absent:
 * uses `displayName` if present, then `UNDERSTUDY_NAME` if understudy, then `plays` for a character/ensemble,
 * then the lane display name (after legacy moves normalization).
 */
export function sessionDisplayName(info: {
  displayName?: string | null;
  key?: string | null;
  definition?: string | null;
  agent?: string | null;
  plays?: string | null;
  isUnderstudy?: boolean | null;
}): string {
  if (info.displayName !== undefined && info.displayName !== null && info.displayName.trim() !== "") {
    return info.displayName;
  }
  if (info.isUnderstudy === true) return UNDERSTUDY_NAME;
  const key = (info.key ?? "").trim().replace(/^@/, "");
  const def = canonicalDefinitionName(info.definition ?? info.agent ?? key);
  if (def === "character" || def === "ensemble" || key.startsWith("character:") || key.startsWith("ensemble:")) {
    const played = info.plays?.trim() || (key.includes(":") ? key.slice(key.indexOf(":") + 1) : "");
    if (played !== "") return played;
  }
  if (def !== "") return laneDisplayName(def);
  return key || info.agent || "Session";
}
