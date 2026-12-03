// The company's settings (plan 3.2.2 build 4, §5): how much of what changed a head of the company (the GM, the director, the keeper
// and the like) is given whole at each stretch of its standing session, the rest a line to a turn. Each is read for its chat from the
// config files of the chat's levels, the nearer level's value over the farther one's, through the one reader of the config levels, as
// every area reads its own.

import type { FilesPort, Log, Scope } from "rp-harness/contract";
import { portTexts, readConfig } from "../app/config-read";
import type { Setting } from "../app/setting-list";

/** The company's settings for a chat. */
export interface CompanySettings {
  /** Tokens of each view of what changed (`world:since`, `story:since`, `turn:since`, `chat:since`) given whole, the newest turns first; null: every turn whole. */
  sinceTokens: number | null;
}

/** The company's settings as shipped: as much of what changed whole as a character's session is given whole of what it perceived (`cast.newlyPerceivedTokens`). */
export const COMPANY_DEFAULTS: Readonly<CompanySettings> = Object.freeze({ sinceTokens: 6000 });

/** Each of the company's settings as a config file writes it. */
export const COMPANY_SETTING_DEFS = {
  sinceTokens: {
    key: "briefing.sessionSinceTokens",
    default: COMPANY_DEFAULTS.sinceTokens,
    takes: { type: "whole", least: 0 },
    orNone: true,
    none: "every turn whole, however many",
    perConnection: false,
    name: "What changed, given whole to a head",
    about:
      "Tokens of each view of what changed since a head of the company last worked (world:since, story:since, turn:since, chat:since) that its standing session is given whole at each stretch, the newest turns first. Nothing is cut to fit: each older turn is given as one line, naming what it holds and the call that reads it. None: every turn whole, however many there are.",
    effect: "turn",
  },
} as const satisfies Record<keyof CompanySettings, Setting>;

/** Every setting the company reads, as a config file writes it, for the Settings page. */
export const COMPANY_SETTINGS: readonly Setting[] = Object.values(COMPANY_SETTING_DEFS);

/** The company's settings for a chat, as its levels' config files set them over the defaults. */
export async function companySettings(files: FilesPort, scope: Scope, log: Log): Promise<CompanySettings> {
  const read = readConfig(await portTexts(files, scope), log, COMPANY_SETTINGS);
  // Each value is one its setting takes, so it is of the type the setting's `takes` says.
  return { sinceTokens: read.value(COMPANY_SETTING_DEFS.sinceTokens) as number | null };
}
