// The company's settings (plan 3.2.2 build 4, §5): how much of what changed a head of the company (the GM, the director, the keeper
// and the like) is given whole at each stretch of its standing session, the rest a line to a turn; and the dials of off-screen life
// (§2.1.8): whether it is on, how each casting is played while it is out of the scene, the world's step and a reality where no
// principal stands, the shortest span worth playing and the longest one scene plays, and whether it goes on while no page follows the
// chat. Each is read for its chat from the config files of the chat's levels, the nearer level's value over the farther one's, through
// the one reader of the config levels, as every area reads its own. Code reads the dials and lays them out for the gm lane; what is
// played, and when, is the gm's to decide by its guidance.

import type { FilesPort, Log } from "rp-harness/contracts";
import type { Scope } from "../app/host-contracts";
import { portTexts, readConfig } from "../app/config-read";
import type { Setting } from "../app/setting-list";
import { OFFSCREEN_MODES, type OffscreenMode } from "../cast/record";

/** How the world's own step goes on off-screen: the gm's settle passes the turn's time with the engine's `world` step (engine), or not (off). */
export const OFFSCREEN_WORLD = ["engine", "off"] as const;
export type OffscreenWorld = (typeof OFFSCREEN_WORLD)[number];

/** How a reality where no principal stands goes on: its time passed with the engine's `world` step in the gm's settle (engine), or its clock waiting (rest). */
export const OFFSCREEN_REALITIES = ["engine", "rest"] as const;
export type OffscreenRealities = (typeof OFFSCREEN_REALITIES)[number];

/** The dials of off-screen life for a chat. */
export interface OffscreenSettings {
  on: boolean;
  /** Principals out of the scene who are together at one place, and one alone. */
  together: OffscreenMode;
  alone: OffscreenMode;
  supporting: OffscreenMode;
  extras: OffscreenMode;
  world: OffscreenWorld;
  realities: OffscreenRealities;
  /** Story minutes: a shorter span waits and grows. */
  shortestMinutes: number;
  /** Story minutes one scene plays; a longer span is played as several in order. Null: one scene, however long. */
  longestMinutes: number | null;
  /** How many tables off stage play at the same time; one more waits for a place. */
  atOnce: number;
  /** Whether off-screen scenes go on while no page follows the chat. */
  whileAway: boolean;
}

/** The company's settings for a chat. */
export interface CompanySettings {
  /** Tokens of each view of what changed (`world:since`, `story:since`, `turn:since`, `chat:since`) given whole, the newest turns first; null: every turn whole. */
  sinceTokens: number | null;
  offscreen: OffscreenSettings;
}

/**
 * The company's settings as shipped: as much of what changed whole as a character's session is given whole of what it perceived
 * (`cast.newlyPerceivedTokens`); off-screen life on, principals together played by their own sessions, the rest told in a few lines,
 * extras not at all, the world's step taken, a reality with no principal resting, an hour the shortest span worth a scene and eight
 * hours the longest one scene plays (ruled by the lead), and scenes going on while he is away.
 */
export const COMPANY_DEFAULTS: Readonly<CompanySettings> = Object.freeze({
  sinceTokens: 6000,
  offscreen: Object.freeze({ on: true, together: "played", alone: "told", supporting: "told", extras: "off", world: "engine", realities: "rest", shortestMinutes: 60, longestMinutes: 480, atOnce: 1, whileAway: true } as const),
});

const MODES_SAID = "played (their own sessions play the span with them, at a table off stage that the director starts as a job), told (the Co-writer settles it in a few lines and the keeper records what each perceived), engine (the world's own step alone: routines move them) or off (nothing)";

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
  on: {
    key: "offscreen.on",
    default: COMPANY_DEFAULTS.offscreen.on,
    takes: { type: "yesNo" },
    perConnection: false,
    name: "Off-screen life",
    about: "Whether the people of the story who are out of the scene go on living while it goes on: after each reply the director looks at who is due, and their time is played at a table off stage, told, or left to the world's own step, as the dials below say. Off: nobody is played off stage, and the director is told so.",
    effect: "turn",
  },
  together: {
    key: "offscreen.principals.together",
    default: COMPANY_DEFAULTS.offscreen.together,
    takes: { type: "oneOf", values: OFFSCREEN_MODES },
    perConnection: false,
    name: "Principals together off-screen",
    about: `How principals out of the scene who are at one place together spend the time that passed: ${MODES_SAID}. A character's own sheet on the Cast page may say otherwise for that character.`,
    effect: "turn",
  },
  alone: {
    key: "offscreen.principals.alone",
    default: COMPANY_DEFAULTS.offscreen.alone,
    takes: { type: "oneOf", values: OFFSCREEN_MODES },
    perConnection: false,
    name: "A principal alone off-screen",
    about: `How a principal out of the scene with no other principal at its place spends the time that passed: ${MODES_SAID}. A character's own sheet may say otherwise.`,
    effect: "turn",
  },
  supporting: {
    key: "offscreen.supporting",
    default: COMPANY_DEFAULTS.offscreen.supporting,
    takes: { type: "oneOf", values: OFFSCREEN_MODES },
    perConnection: false,
    name: "Supporting characters off-screen",
    about: `How supporting characters out of the scene spend the time that passed: ${MODES_SAID}. A character's own sheet may say otherwise.`,
    effect: "turn",
  },
  extras: {
    key: "offscreen.extras",
    default: COMPANY_DEFAULTS.offscreen.extras,
    takes: { type: "oneOf", values: OFFSCREEN_MODES },
    perConnection: false,
    name: "Extras off-screen",
    about: `How extras out of the scene spend the time that passed: ${MODES_SAID}. Off by default: an extra is not looked at once it leaves. A character's own sheet may say otherwise.`,
    effect: "turn",
  },
  world: {
    key: "offscreen.world",
    default: COMPANY_DEFAULTS.offscreen.world,
    takes: { type: "oneOf", values: OFFSCREEN_WORLD },
    perConnection: false,
    name: "The world's own step",
    about: "Whether the GM, as it moves the clock, passes the time with the engine's world step, which moves everyone with a routine and runs the world's processes and rules for the span (engine), or not (off).",
    effect: "turn",
  },
  realities: {
    key: "offscreen.realities",
    default: COMPANY_DEFAULTS.offscreen.realities,
    takes: { type: "oneOf", values: OFFSCREEN_REALITIES },
    perConnection: false,
    name: "A reality where no principal stands",
    about: "Where the chat holds more than one reality: one where no principal stands rests, its clock waiting until the story comes back to it (rest), or runs, its time passed with the engine's world step as the scene's time passes (engine).",
    effect: "turn",
  },
  shortestMinutes: {
    key: "offscreen.shortestMinutes",
    default: COMPANY_DEFAULTS.offscreen.shortestMinutes,
    takes: { type: "whole", least: 0 },
    perConnection: false,
    name: "The shortest span worth playing",
    about: "Story minutes that must have passed for someone out of the scene before their time is played or told: a shorter span waits and grows with the next turns. 0: every span, however short.",
    effect: "turn",
  },
  longestMinutes: {
    key: "offscreen.longestMinutes",
    default: COMPANY_DEFAULTS.offscreen.longestMinutes,
    takes: { type: "whole", least: 1 },
    orNone: true,
    none: "one scene, however long the span",
    perConnection: false,
    name: "The longest span one scene plays",
    about: "Story minutes one off-screen scene plays at most: a longer span is played as several scenes, one after another, each from where the last left off. None: one scene, however long the span.",
    effect: "turn",
  },
  atOnce: {
    key: "offscreen.atOnce",
    default: COMPANY_DEFAULTS.offscreen.atOnce,
    takes: { type: "whole", least: 1 },
    perConnection: false,
    name: "Tables off stage at once",
    about: "How many tables off stage play at the same time; one more waits for a place. Each counts among the jobs as well (jobs.atOnce).",
    effect: "use",
  },
  whileAway: {
    key: "offscreen.whileAway",
    default: COMPANY_DEFAULTS.offscreen.whileAway,
    takes: { type: "yesNo" },
    perConnection: false,
    name: "Off-screen scenes while you are away",
    about: "Whether off-screen scenes go on while no page of yours follows the chat. Off: when the last page following the chat stops following it, its off-screen scenes are held where they stand, and one that would begin meanwhile waits; they go on when a page follows the chat again. Nothing is started by it, and each hold and let-go is logged.",
    effect: "use",
  },
} as const satisfies Record<"sinceTokens" | keyof OffscreenSettings, Setting>;

/** Every setting the company reads, as a config file writes it, for the Settings page. */
export const COMPANY_SETTINGS: readonly Setting[] = Object.values(COMPANY_SETTING_DEFS);

/** The company's settings for a chat, as its levels' config files set them over the defaults. */
export async function companySettings(files: FilesPort, scope: Scope, log: Log): Promise<CompanySettings> {
  const read = readConfig(await portTexts(files, scope), log, COMPANY_SETTINGS);
  const d = COMPANY_SETTING_DEFS;
  // Each value is one its setting takes, so it is of the type the setting's `takes` says.
  return {
    sinceTokens: read.value(d.sinceTokens) as number | null,
    offscreen: {
      on: read.value(d.on) as boolean,
      together: read.value(d.together) as OffscreenMode,
      alone: read.value(d.alone) as OffscreenMode,
      supporting: read.value(d.supporting) as OffscreenMode,
      extras: read.value(d.extras) as OffscreenMode,
      world: read.value(d.world) as OffscreenWorld,
      realities: read.value(d.realities) as OffscreenRealities,
      shortestMinutes: read.value(d.shortestMinutes) as number,
      longestMinutes: read.value(d.longestMinutes) as number | null,
      atOnce: read.value(d.atOnce) as number,
      whileAway: read.value(d.whileAway) as boolean,
    },
  };
}
