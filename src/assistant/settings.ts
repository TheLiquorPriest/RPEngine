// The Assistant's settings (DESIGN-agents item 3): the agent definition the Assistant page talks with, how many log lines one read of
// RPE's log gives, and how its docs tools read (how many sections a search gives, how many lines a read gives, how long the running
// Lumiverse's list of its own docs is kept).
// Read at the levels of the call's thread: a chat's for a thread of a chat, the user's own for a thread of no chat.

import type { NumberSettings, Setting } from "../app/setting-list";

export const ASSISTANT_DEFAULTS = Object.freeze({
  /** The definition the Assistant page talks with, by its name. */
  agent: "assistant",
  /** The log lines one read of RPE's own log gives, the newest first. */
  logLines: 100,
  /** The most sections one docs search answers with, best first. */
  searchHits: 8,
  /** The most lines of a doc one read answers with. */
  readLines: 400,
  /** Minutes the running Lumiverse's list of its own docs is kept before it is read again. */
  lumiverseRecheckMinutes: 10,
});

/** The settings the Assistant's tools read, as they stand for a call. */
export interface AssistantSettings {
  agent: string;
  logLines: number;
  searchHits: number;
  readLines: number;
  lumiverseRecheckMinutes: number;
}

/** The definition the page talks with. */
export const ASSISTANT_AGENT: Setting = {
  key: "assistant.agent",
  default: ASSISTANT_DEFAULTS.agent,
  takes: { type: "text" },
  perConnection: false,
  name: "The Assistant's definition",
  about: "The agent definition the Assistant page talks with, by its name: the shipped assistant, or a definition of your own.",
  effect: "use",
};

/** The service tools' numbers. */
export const SERVICE_SETTING_DEFS = {
  logLines: { key: "assistant.logLines", default: ASSISTANT_DEFAULTS.logLines, takes: { type: "whole", least: 1 }, perConnection: false, name: "Log lines one read gives", about: "The most lines of RPE's own log one service_log answers with, the newest first, when the call names no number; RPE keeps service.logLines of them.", effect: "use" },
} as const satisfies NumberSettings<"logLines">;

/** The docs tools' numbers. */
export const DOCS_SETTING_DEFS = {
  searchHits: { key: "docs.searchHits", default: ASSISTANT_DEFAULTS.searchHits, takes: { type: "whole", least: 1 }, perConnection: false, name: "Sections a docs search gives", about: "The most sections one docs_search answers with, best first; how many more matched is said.", effect: "use" },
  readLines: { key: "docs.readLines", default: ASSISTANT_DEFAULTS.readLines, takes: { type: "whole", least: 1 }, perConnection: false, name: "Lines of a doc read at once", about: "The most lines of a doc one docs_read answers with; the rest is read on from where it stops.", effect: "use" },
  lumiverseRecheckMinutes: {
    key: "docs.lumiverseRecheckMinutes",
    default: ASSISTANT_DEFAULTS.lumiverseRecheckMinutes,
    takes: { type: "whole", least: 0 },
    perConnection: false,
    name: "Minutes Lumiverse's list of docs is kept",
    about: "How long the list of the running Lumiverse's own docs is kept before it is read again; at 0 it is read at every search.",
    effect: "use",
  },
} as const satisfies NumberSettings<"searchHits" | "readLines" | "lumiverseRecheckMinutes">;

/** Every setting of the Assistant, as a config file writes it. */
export const ASSISTANT_SETTINGS: readonly Setting[] = [ASSISTANT_AGENT, ...Object.values(SERVICE_SETTING_DEFS), ...Object.values(DOCS_SETTING_DEFS)];
