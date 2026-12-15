// The Assistant's settings (DESIGN-agents item 3): the agent definition the Assistant page talks with, how many log lines one read of
// RPE's log gives, and how its docs tools read (where Lumiverse's own docs are, how many sections a search gives, how many lines a
// read gives, how long the list of Lumiverse's docs is kept); and whether it tries first when a turn of a chat stops on a failure, with
// how many of the turn's last trace records it is handed (`src/turn/try-first.ts`).
// Read at the levels of the call's thread: a chat's for a thread of a chat, the user's own for a thread of no chat.

import type { NumberSettings, Setting } from "../app/setting-list";
import { IFACE_DEFAULTS } from "../iface/kit";

export const ASSISTANT_DEFAULTS = Object.freeze({
  /** The definition the Assistant page talks with, by its name. */
  agent: "assistant",
  changePage: 50,
  changeMembers: 500,
  changeBytes: 64 * 1024,
  /** The log lines one read of RPE's own log gives, the newest first. */
  logLines: 100,
  /** Lumiverse's own folder, the one that holds its `user-docs` and `developer-docs`: none as shipped, and then its docs are not searched. */
  lumiverseFolder: "",
  /** The most sections one docs search answers with, best first. */
  searchHits: 8,
  /** The most lines of a doc one read answers with. */
  readLines: 400,
  /** Minutes the list of Lumiverse's docs read from its folder is kept before the folder is read again. */
  lumiverseRecheckMinutes: 10,
  /** The engine's own limits on what one answer gives of a world: the characters of its document, and the items of a list about it. */
  worldChars: IFACE_DEFAULTS.worldChars,
  worldListed: IFACE_DEFAULTS.worldListed,
});

/** The settings the Assistant's tools read, as they stand for a call. */
export interface AssistantSettings {
  agent: string;
  logLines: number;
  lumiverseFolder: string;
  searchHits: number;
  readLines: number;
  lumiverseRecheckMinutes: number;
  /** The engine's own `engine.worldChars`: how many characters of a world's document one answer gives. */
  worldChars: number;
  /** The engine's own `engine.worldListItems`: how many items of a list about a world (a lint's issues) one answer gives. */
  worldListed: number;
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

/** Whether the Assistant tries first when a turn stops on a failure: off as shipped (the owner's word), settable for one chat. */
export const ASSISTANT_TRY_FIRST: Setting = {
  key: "assistant.tryFirst",
  default: false,
  takes: { type: "yesNo" },
  perConnection: false,
  name: "Let the Assistant try first",
  about:
    "When a turn stops on a failure before it finished (a model call that failed after its tries, a request the provider refused) and its work is kept, the Assistant is started in a job of the chat to find why and to go on with the turn once, as Resume does, on another connection, model or effort where that is the cause. It changes none of your settings or files, and says in its report what it found and what would help. Never for a turn you stopped, one at a limit or one a restart cut off. A turn is tried once.",
  effect: "use",
};

/** How many of a stopped turn's last trace records the Assistant, trying first, is handed. */
export const ASSISTANT_TRY_FIRST_EVENTS: Setting = {
  key: "assistant.tryFirstEvents",
  default: 20,
  takes: { type: "whole", least: 0 },
  perConnection: false,
  name: "Trace records the Assistant is handed when it tries first",
  about: "How many of the stopped turn's last trace records, as facts, the Assistant is given when it tries first (Let the Assistant try first). The whole trace is on the turn's page, and in its folder.",
  effect: "use",
};

// Registered together with the settings page and its generated help.
function changeLimit(key: string, value: number, name: string, about: string) {
  return { key, default: value, takes: { type: "whole", least: 1 }, perConnection: false, name, about, effect: "use" } as const;
}

export const CHANGE_SETTINGS = {
  page: changeLimit("assistant.changePage", ASSISTANT_DEFAULTS.changePage, "Changes per Assistant page",
    "How many tool calls and how many changes the Assistant checks on one page. More changes can be read on the next page."),
  members: changeLimit("assistant.changeMembers", ASSISTANT_DEFAULTS.changeMembers, "Changes checked together for Undo",
    "How many changes the Assistant can check together, including those on other pages, and how many reversals it can record in one Undo. A larger edit stays in place."),
  bytes: changeLimit("assistant.changeBytes", ASSISTANT_DEFAULTS.changeBytes, "Bytes for Assistant changes",
    "How many bytes each step can use to read, describe or reverse changes. A page may show fewer changes. Undo leaves an edit in place if it cannot check or reverse the whole edit within this limit."),
} satisfies NumberSettings<"page" | "members" | "bytes">;

/** The service tools' numbers. */
export const SERVICE_SETTING_DEFS = {
  logLines: { key: "assistant.logLines", default: ASSISTANT_DEFAULTS.logLines, takes: { type: "whole", least: 1 }, perConnection: false, name: "Log lines one read gives", about: "The most lines of RPE's own log one service_log answers with, the newest first, when the call names no number; RPE keeps service.logLines of them.", effect: "use" },
} as const satisfies NumberSettings<"logLines">;

/** Where Lumiverse's own docs are: its folder, the one that holds `user-docs/docs` and `developer-docs/docs`. */
export const DOCS_LUMIVERSE_FOLDER: Setting = {
  key: "docs.lumiverseFolder",
  default: ASSISTANT_DEFAULTS.lumiverseFolder,
  takes: { type: "text" },
  levels: ["shipped", "global"],
  perConnection: false,
  name: "Lumiverse's folder, for its docs",
  about: "The folder Lumiverse's code is in, the one that holds user-docs and developer-docs. Set, the Assistant's docs tools search Lumiverse's own docs from the files there, beside RPE's; left empty, they search RPE's alone and say so. Nothing is read from the network.",
  effect: "use",
};

/** The docs tools' numbers. */
export const DOCS_SETTING_DEFS = {
  searchHits: { key: "docs.searchHits", default: ASSISTANT_DEFAULTS.searchHits, takes: { type: "whole", least: 1 }, perConnection: false, name: "Sections a docs search gives", about: "The most sections one docs_search answers with, best first; how many more matched is said.", effect: "use" },
  readLines: { key: "docs.readLines", default: ASSISTANT_DEFAULTS.readLines, takes: { type: "whole", least: 1 }, perConnection: false, name: "Lines of a doc read at once", about: "The most lines of a doc one docs_read answers with; the rest is read on from where it stops.", effect: "use" },
  lumiverseRecheckMinutes: {
    key: "docs.lumiverseRecheckMinutes",
    default: ASSISTANT_DEFAULTS.lumiverseRecheckMinutes,
    takes: { type: "whole", least: 0 },
    perConnection: false,
    name: "Minutes Lumiverse's docs are kept",
    about: "How long Lumiverse's docs, read from its folder (docs.lumiverseFolder), are kept before the folder is read again; at 0 it is read at every search.",
    effect: "use",
  },
} as const satisfies NumberSettings<"searchHits" | "readLines" | "lumiverseRecheckMinutes">;

/** What Enter does in the Assistant page's message box: the page reads it, and the box's own control sets it. */
export const ASSISTANT_ENTER: Setting = {
  key: "assistant.enter",
  default: "device",
  takes: { type: "oneOf", values: ["device", "send", "newline"] },
  levels: ["shipped", "global"],
  perConnection: false,
  name: "What Enter does in the Assistant's message box",
  about: "device: as the device suits, so on a phone or a tablet typed on by touch Enter makes a new line and only Send sends, and with a keyboard Enter sends. send: Enter sends wherever you type. newline: Enter makes a new line wherever you type. Shift-Enter always makes a new line, Ctrl-Enter or Cmd-Enter always sends, and Enter while an input method composes a word only ends the word. The message box has a control beside it that sets this.",
  effect: "use",
};

/** Every setting of the Assistant, as a config file writes it. */
export const ASSISTANT_SETTINGS: readonly Setting[] = [ASSISTANT_AGENT, ASSISTANT_ENTER, ASSISTANT_TRY_FIRST, ASSISTANT_TRY_FIRST_EVENTS, ...Object.values(CHANGE_SETTINGS), ...Object.values(SERVICE_SETTING_DEFS), DOCS_LUMIVERSE_FOLDER, ...Object.values(DOCS_SETTING_DEFS)];
