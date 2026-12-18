// What every engine tool is made of (plan §6.8): a spec in code (its name, family, tier, lane, the
// shape of its arguments, a worked example and what it runs) and the words in files (its
// description and each argument's text from `.tools/<name>.md`; every sentence of its answers from
// `.prompts/engine-answers.md`). An answer is data from the store plus lines from that file.

import { createHash } from "node:crypto";
import type { PlacesSettings } from "../places/settings";
import type { QuestHolder } from "../quests/holders";
import type { QuestsSettings } from "../quests/settings";
import type { PlaceSourcesReader } from "../places/sources";
import type { PgTx } from "../app";
import type { AgentRef, ApprovalsPort, CallLane, CallPermission, HostTool, LoreEntry, ToolContent, ToolCtx, ToolResult, ToolTier } from "../shared/host-contracts";
import type { JsonObject, JsonSchema, JsonValue, RunScope, Scope } from "rp-harness/contracts";
import type { NumberSettings, Setting } from "../app/setting-list";
import type { MapConfig } from "../shared/map-config";
import type { GridMoves, MapView } from "./map/ports";
import type { UserStore } from "../store/store";
import type { FoldEnv } from "../store/fold";
import type { ChangeInput, Lane, RealityId, StoreState } from "../store/types";
import type { Part } from "../store/words";
import type { WorldStateSettings } from "../store/world-state";
import type { WorldService } from "../worlds/service";
import { type ReceiptKeeper, receiptOf } from "./receipt";
import type { ImprovisePort } from "./improvise";
import type { NearLookPort } from "./near";
import type { BoundPerson } from "./reality";
import { type Fields, type GuidanceFiles, type Lines, type ToolText, toolText } from "./texts";

/** Every fixed value of the engine's tools, each a setting with this default. */
export const IFACE_DEFAULTS = Object.freeze({
  /** How many near matches an answer about a name that is not there lists. */
  nearMatches: 5,
  /** How far off in spelling a name may be and still be offered as a near match, as a part of the name's length (a quarter of it). */
  nearDistance: 0.25,
  /** How many levels below its point `world_query` shows when it names no depth. */
  queryDepth: 1,
  /** How many things `world_search` answers with at most. */
  searchHits: 10,
  /** How many things falling due in a span an answer lists at most, soonest first; how many more fall in the span is said, not listed. */
  dueItems: 50,
  /** The credit score the finance tables are read at for someone with no score recorded. */
  creditScoreAssumed: 700,
  /** The most operations one GM edit carries. */
  editOps: 64,
  /** The places a chat makes in play before each further one is reported, where its world sets no `placeCap`. */
  placeCap: 64,
  /** The most characters of an old engine's record `turn_carried` gives in one answer; the rest is read on from where the answer stops. */
  carriedChars: 6000,
  /** The most characters of a world's document one `world_read` answers with, past which it answers an outline to read further into. */
  worldChars: 6000,
  /** The most items of a list about a world's document (issues of a lint, revisions of its history) one answer gives. */
  worldListed: 20,
  itemAdviceChanges: 512,
  itemAdviceEntities: 512,
  itemAdviceLinks: 4096,
  itemAdviceNameChars: 65536,
  itemAdviceGroup: 64,
});

export type IfaceSettings = { -readonly [K in keyof typeof IFACE_DEFAULTS]: number };

/**
 * Each of the engine tools' settings as a config file writes it, under `engine:`, read at every level and
 * taken in by the host (the turn lane) for the chat a call is in, at each turn.
 */
export const IFACE_SETTING_DEFS = {
  itemAdviceChanges: { key: "engine.itemAdviceChanges", default: IFACE_DEFAULTS.itemAdviceChanges, takes: { type: "whole", least: 0 }, perConnection: false, name: "Changes checked for item advice", about: "How many recent changes of the current turn to check on a world read. A single write with more changes gets no item advice. Zero turns advice off. This never limits the write itself.", effect: "turn" },
  itemAdviceEntities: { key: "engine.itemAdviceEntities", default: IFACE_DEFAULTS.itemAdviceEntities, takes: { type: "whole", least: 0 }, perConnection: false, name: "World records checked for item advice", about: "Skip item advice when the selected world has more entity records than this. Raising it lets larger worlds be checked and takes more time. Zero turns advice off.", effect: "turn" },
  itemAdviceLinks: { key: "engine.itemAdviceLinks", default: IFACE_DEFAULTS.itemAdviceLinks, takes: { type: "whole", least: 0 }, perConnection: false, name: "Links checked for item advice", about: "Skip item advice when the selected world's relations and owner entries together exceed this count. Raising it lets more complex inventories be checked and takes more time.", effect: "turn" },
  itemAdviceNameChars: { key: "engine.itemAdviceNameChars", default: IFACE_DEFAULTS.itemAdviceNameChars, takes: { type: "whole", least: 0 }, perConnection: false, name: "Characters checked for item advice", about: "Skip item advice when entity names and ids in the selected world together exceed this many characters. Raising it lets longer lists of names be checked. Names and review values are never shortened.", effect: "turn" },
  itemAdviceGroup: { key: "engine.itemAdviceGroup", default: IFACE_DEFAULTS.itemAdviceGroup, takes: { type: "whole", least: 0 }, perConnection: false, name: "Items sharing a name for duplicate checks", about: "Skip a name or noun shared by more visible items than this. Raising it compares larger groups and may take longer. Values below two skip name comparisons. Near matches limits the pairs returned.", effect: "turn" },
  nearMatches: { key: "engine.nearMatches", default: IFACE_DEFAULTS.nearMatches, takes: { type: "whole", least: 0 }, perConnection: false, name: "Near matches listed", about: "How many near matches an answer about a name that is not there lists. This also limits duplicate pairs in item advice. Zero suppresses those pairs.", effect: "turn" },
  nearDistance: { key: "engine.nearDistance", default: IFACE_DEFAULTS.nearDistance, takes: { type: "number", least: 0 }, perConnection: false, name: "Spelling distance of a near match", about: "How far off in spelling a name may be and still be offered as a near match, as a part of the name's length: 0.25 lets a quarter of its letters differ.", effect: "turn" },
  queryDepth: { key: "engine.queryDepth", default: IFACE_DEFAULTS.queryDepth, takes: { type: "whole", least: 0 }, perConnection: false, name: "Depth of a world query", about: "How many levels below its point world_query shows when it names no depth.", effect: "turn" },
  // A search that may give no hit at all would answer nothing whatever it was asked.
  searchHits: { key: "engine.searchHits", default: IFACE_DEFAULTS.searchHits, takes: { type: "whole", least: 1 }, perConnection: false, name: "Hits a world search gives", about: "The most things one world_search answers with. Together with engine.worldListItems this limits the items checked and findings returned in item advice. The smaller count applies.", effect: "turn" },
  dueItems: { key: "engine.maxDueItems", default: IFACE_DEFAULTS.dueItems, takes: { type: "whole", least: 0 }, perConnection: false, name: "Things falling due listed", about: "The most things falling due in a span an answer lists, soonest first; how many more fall in it is said.", effect: "turn" },
  creditScoreAssumed: { key: "engine.creditScoreAssumed", default: IFACE_DEFAULTS.creditScoreAssumed, takes: { type: "whole", least: 300, most: 850 }, perConnection: false, name: "Score assumed for someone with none", about: "The credit score the finance tables are read at for someone with no score recorded.", effect: "turn" },
  editOps: { key: "engine.maxEditOps", default: IFACE_DEFAULTS.editOps, takes: { type: "whole", least: 1 }, perConnection: false, name: "Operations one GM edit carries", about: "The most operations one GM edit carries; an edit with more is refused naming this setting, and one already recorded is never held to it.", effect: "turn" },
  placeCap: { key: "engine.placesBeforeReport", default: IFACE_DEFAULTS.placeCap, takes: { type: "whole", least: 0 }, perConnection: false, name: "Places a chat makes before each further one is reported", about: "The places a chat makes in play before each further one is reported, where the world sets no placeCap of its own. A place past it is made all the same.", effect: "turn" },
  carriedChars: { key: "engine.carriedChars", default: IFACE_DEFAULTS.carriedChars, takes: { type: "whole", least: 1 }, perConnection: false, name: "Characters of an old record read at once", about: "The most characters of what an earlier build recorded for a migrated turn that one turn_carried answers with; the rest is read on from where it stops.", effect: "turn" },
  worldChars: { key: "engine.worldChars", default: IFACE_DEFAULTS.worldChars, takes: { type: "whole", least: 1 }, perConnection: false, name: "Characters of a world's document read at once", about: "The most characters of a world's document one world_read answers with; a longer value is answered as an outline to read further into. This also limits the text and data of item advice together. A finding that cannot fit is omitted whole.", effect: "turn" },
  worldListed: { key: "engine.worldListItems", default: IFACE_DEFAULTS.worldListed, takes: { type: "whole", least: 1 }, perConnection: false, name: "Items of a list about a world listed", about: "The most items of a list about a world's document, such as the issues of its lint or its revisions, that one answer gives; how many more there are is said. Together with engine.searchHits this limits items checked and findings returned in item advice. The smaller count applies.", effect: "turn" },
} as const satisfies NumberSettings<keyof IfaceSettings>;

/** Every setting the engine's tools read, as a config file writes it. */
export const IFACE_SETTINGS: readonly Setting[] = Object.values(IFACE_SETTING_DEFS);

/** The application's one write queue (`App.writes`): every change the tools record goes through it. */
export interface Writes {
  run<T>(write: (tx: PgTx) => Promise<T> | T, label?: string, signal?: AbortSignal, lockKey?: string): Promise<T>;
}

/** One thing a span of time brings due, as the store lists it (`src/store/due.ts`): data only, nothing applied. */
export interface DueItem {
  /** When, in minutes since the world's epoch. */
  at: number;
  /** What kind of thing falls due (a schedule, a routine, an arrival, a need, an effect ending, a future, a price, the weather). */
  kind: string;
  /** Where in the tree it falls: a tree ref. */
  where?: string;
  /** Who or what it concerns, by entity id. */
  who?: string[];
  /** The record it comes from, as the store names it. */
  what: JsonValue;
  /** What it is in the words an agent is told it, where its game system words it (a need): said in place of `what`. */
  words?: string;
}

/** What a span brings due as far as the store lists it: the soonest, in time order, and how many more fall in the span. */
export interface DueListing {
  items: DueItem[];
  /** How many more fall in the span than are listed; null when more do, but the store could count them only by going through the span year by year. */
  more: number | null;
}

/** What time brings due (plan §6.4): the store's list (`src/store/due.ts`), for a span and a part of the tree, the soonest `most` in time order, the rest counted. It applies none of it. */
export interface DueList {
  due(state: StoreState, span: { from: number; to: number }, at: string | null, most: number): DueListing;
}

/** One thing found by words. */
export interface StateHit {
  /** Its tree ref. */
  ref: string;
  name: string;
  /** What it is: its kind's label, or "place". */
  what: string;
  /** Where it is, as a tree ref, when it is somewhere. */
  where?: string;
  /** What the words matched: its name, another name, its description, a note. */
  matched: string;
}

/** The search over a chat's state by words (plan §6.8 `world_search`). */
export interface StateSearch {
  search(state: StoreState, env: FoldEnv, words: string, opts: { kind?: StateKind; limit: number; count?(value: number): void; signal?: AbortSignal }): StateHit[] | Promise<StateHit[]>;
}

export const SEARCH_KINDS = ["person", "thing", "place", "group", "quest"] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];
/** The kinds the state's own search finds: a quest is found from the quest records, beside it. */
export type StateKind = Exclude<SearchKind, "quest">;

/** A statement about a thing, as the `fact` operation gives it to the fact store (plan §6.6). */
export interface FactWrite {
  /** The tree ref of what it is about. */
  about: string;
  /** A key the agent chooses; the same key replaces. */
  key: string;
  /** The value in words. */
  value: string;
  /** The id of a standing fact this one replaces, whatever its key. */
  replaces?: string;
}

/** The fact store as the engine's tools hold it (the store's `factStore`): what records a fact, and what a thing's facts are now. */
export interface FactStore {
  /** The change that records `fact` (the store operation and its value). */
  change(fact: FactWrite): Pick<ChangeInput, "op" | "value">;
  /** The facts standing on `about` in this state, as data. */
  of(state: StoreState, about: string): JsonValue[];
}

/** One text a carried record names, word for word: the part of the record that names it, where it was kept, and its words (null: the earlier build's clean-up had removed it). */
export interface CarriedText {
  part: string;
  path: string;
  text: string | null;
}

/** What an earlier build recorded on one migrated turn, kept beside the turn and read-only: which engine played it, each part of the record by name, the texts it names, why the reply stood unplayed, and where it said something against what its turn decided. */
export interface CarriedRecord {
  turn: string;
  chat: string;
  message: string;
  swipe: number;
  engine: JsonValue;
  fields: { name: string; value: JsonValue }[];
  texts: CarriedText[];
  unplayed: string | null;
  departures: string[];
}

/** The migration's records, as the application reads them (`oldRecord`): the user's own, by turn; null for a turn no migration carried. */
export interface CarriedPort {
  record(user: string, turn: string): Promise<CarriedRecord | null> | CarriedRecord | null;
}

/** A panel's press as the turn lane keeps it (`src/turn/requests.ts`): its action, where it has one, and the values the player gave it. */
export interface Press {
  action: string | null;
  values: JsonObject;
}

/** What the engine's tools are given by the host (the turn, `src/turn/`). */
export interface EngineDeps {
  /** The application's pool and store for read-only world queries. */
  reads?: import("../app/workers/reads").ToolReads;
  readLimits?: import("../app/workers/reads").ReadLimits;
  /** The store's user API, for the scope's user. */
  store: UserStore;
  /** Runs pure store reads with long historical folds offloaded to a worker thread (`Store.offThread`); absent: runs inline. */
  offThread?: <T>(read: () => T) => Promise<T>;
  /** What the store folds with: the registry and the world documents by revision. */
  env: FoldEnv;
  /** The write queue: every change goes through it. */
  writes: Writes;
  /** The guidance files in force for the chat: tool descriptions and the answers' lines. */
  files: GuidanceFiles;
  /** The search `world_search` runs. */
  search: StateSearch;
  /** The user's Auto / Confirm / Never per lane; absent, every lane is Auto (Appendix D.1). */
  approvals?: ApprovalsPort;
  /** What time brings due, for an answer that lets time pass and for what a span of `world_query` lists. */
  due: DueList;
  /** Minutes of story time ahead that what `world_query` shows of a level says what falls due in (the user's `worldState.dueAheadMinutes`); absent, that setting's default. */
  dueAhead?: number;
  /** Squares on a map, for the operations that name one. */
  grid: GridMoves;
  /** A place's map as text, for what `world_query` shows of a place. */
  map: MapView;
  /** Settings over `IFACE_DEFAULTS`. */
  settings?: Partial<IfaceSettings>;
  /** The map's settings for the chat (`map:` in its config), for the map tools; absent, their defaults. */
  mapSettings?: MapConfig;
  /** The places' settings for the chat (`places:` in its config): how many entries of each part of a place's record a level shows; absent, their defaults. */
  places?: Partial<PlacesSettings>;
  /** The quests' settings for the chat (`quests:` in its config): how many beats a quest's history gives; absent, their defaults. */
  quests?: Partial<QuestsSettings>;
  /** The characters whose knowledge names a quest or one of its stages by ref (the cast's), at a turn of the chat (null: its head); absent: none. */
  questHolders?(user: string, chat: string, turn: string | null, quest: string): Promise<QuestHolder[]> | QuestHolder[];
  /** What a place's record reads of the lore: the entries bound to a place and each as Lumiverse holds it now, for the base a call writes and the sources a place shows. Absent: no entry is bound to any place. */
  placeSources?: PlaceSourcesReader;
  /** Bound titles and revisions in one authorized lore read within this query. */
  sourceEntries?: (scope: Scope, ids: readonly string[], who: AgentRef, brief: import("../app/workers/reads").ReadBrief, signal: AbortSignal) => Promise<LoreEntry[]>;
  /** What an earlier build recorded on a migrated turn, read-only, for `turn_carried`: given by the application, which holds the migration's records. Absent: none is held. */
  carried?: CarriedPort;
  /** The panel's presses told to a turn, oldest first (the turn lane's requests), for `pass_time` that names the player's press as its source. Absent: no press is read. */
  presses?(user: string, turn: string): readonly Press[];
  /** The world service Build's routes call (`src/worlds/service.ts`), for the tools that read and change a world's document and move a chat on to another revision of it. Absent: the user's worlds are not reachable from this run. */
  worlds?: Pick<WorldService, "list" | "read" | "draft" | "commit" | "lint" | "chats">;
  /** Keeps the values each line the call said was filled with, as the answers part's last use in the call's chat (the Prompts preview reads them). Absent: none is kept. */
  lastUse?: LastUseKeeper;
  /** Where the whole of a write's answer is kept when its caller reads a receipt (plan §5.2), and a receipt's size: the user's `tools.receiptTokens` for the chat. Absent: every answer is given whole. */
  receipts?: ReceiptKeeper;
  /** A text's tokens at the chat's characters to a token (RPH's `tokens.charsPerToken`): what an answer counts the size of what it names by (plan 3.2 §7.1). Absent: no size is said. */
  tokens?: (text: string) => number;
  /** Milliseconds since 1970, for an approval's question; `Date.now` when absent. */
  now?: () => number;
  /** The world's person the cast binds the character an agent plays to, by its id, for the realities that agent may reach (`reachable`). Absent: none is bound. */
  person?: BoundPerson;
  /** Whether `name` is an open shared window of the turn (marks a trial opened under that name as a table's trial). */
  isSharedWindow?: (scope: Scope, name: string) => Promise<boolean> | boolean;
  /** Resolves a beat id (e.g. `b02`) to its recorded hour string on the turn ledger or hours window; null when unknown. */
  beatHour?: (scope: Scope & { turn: string }, beat: string) => Promise<string | null> | string | null;
  /** Records a beat's hour on the turn ledger when `pass_time` or `trial` `keep` reaches it (`TurnLedgerStore.setBeatHour`). */
  recordBeatHour?: (user: string, turn: string, beat: string, hour: string) => Promise<void> | void;
  /** Records a table's beat association on the turn ledger when a table trial opens (`TurnLedgerStore.setTableBeat`). */
  recordTableBeat?: (user: string, turn: string, table: string, beat: string) => Promise<void> | void;
  /** Whether the calling run/job is off stage (`for: "offscreen"` / `"offstage"`), which opens no trial and never passes the clock. */
  isOffstage?: (info: { user: string; chat: string; turn?: string; job?: string; agent: AgentRef }) => Promise<boolean> | boolean;
  /** World state settings (`worldState.*`) for spot rendering and `stage` grid size presets. */
  worldState?: Partial<WorldStateSettings>;
  /** Resolves a beat id or table window name to its staged spot ref on the turn ledger (`TurnLedgerStore.spotOf`). */
  spotOf?: (user: string, turn: string, key: string) => Promise<string | null> | string | null;
  /** Records a beat's or table's staged spot on the turn ledger (`TurnLedgerStore.setSpot`). */
  recordSpot?: (user: string, turn: string, kind: "beat" | "table", key: string, spot: string, beat?: string | null) => Promise<void> | void;
  /** Four-source look before making (`near: true` and post-make near list across world, caller-visible lore, story, and chat; task 4.66 (a)). */
  nearLook?: NearLookPort;
  /** Refs/names of Promise deliveries marked `begun` on the ledger after a stop (`TurnLedgerStore.begunDeliveriesOfChat`, task 4.69 (g)). */
  begunDeliveries?: (user: string, chat: string) => Promise<ReadonlySet<string>> | ReadonlySet<string>;
  /** Clears a `begun` delivery marker once `deliver` finishes it (`TurnLedgerStore.clearDeliveryBegun`, task 4.69 (g)). */
  finishBegunDelivery?: (user: string, chat: string, ref: string) => Promise<void> | void;
  /** The chat's improvising boxes and non-blocking improvised item recorder (`4.01-tasks.md` §4.67). */
  improvise?: ImprovisePort;
  /** Records a write that overwrote a value set by a later turn (`TurnLedgerStore.recordOverwrittenLater`, task 4.72 (d)). */
  recordOverwrittenLater?: (user: string, turn: string, entry: { who: string; turn: string; what: string; was?: string }) => Promise<void> | void;
  /** Records an engine fault line from `friction` onto a turn's ledger without touching world/story/cast state (task 4.70 (c)). */
  recordFriction?: (entry: {
    user: string;
    chat: string;
    turn: string;
    surface: string;
    needed: string;
    instead: string;
    by: string;
    at: number;
  }) => Promise<string | void> | string | void;
  /** Whether the calling run/job is a Clerk `for: "build-further"` job, which only adds and never raises `placeCap` (task 4.70 (b)). */
  isBuildFurther?: (info: { user: string; chat: string; turn?: string; job?: string; agent: AgentRef }) => Promise<boolean> | boolean;
}

// ---------------------------------------------------------------- answers

/** How a part of an answer came to be, for the live view and for the test that holds words to files. */
export type PartKind = "data" | "line" | "tree";

/** A report kept as data: the line's name and its fields beside its words, and the operation it is about (the field `n`), so the store can keep it with the change. */
export interface KeptReport {
  line: string;
  fields: Fields;
  words: string;
  n?: number;
}

/**
 * What a receipt says of a write in place of its answer's data (plan §5.2): `lists` of what was written, each entry the id it was
 * written under, with its number and operation in the call and whatever the engine made of it that the call did not send; `rest`,
 * what else of that kind belongs to the whole call. A receipt too long for its size gives up entries from the end of the last list
 * first, so the list named first is the one it keeps longest.
 */
export interface Wrote {
  lists: Readonly<Record<string, readonly JsonValue[]>>;
  rest: JsonObject;
}

/**
 * An answer being made: parts the model reads (data as JSON, the store's tree as it prints it, and
 * lines of the answers' file), reports (lines too), marks a rule can name, and details for the live
 * view. Nothing here holds a word of its own.
 */
export class Reply {
  readonly parts: ToolContent[] = [];
  readonly kinds: PartKind[] = [];
  readonly values: JsonValue[] = [];
  readonly trees: string[] = [];
  readonly reports: string[] = [];
  /** Each report as data, in the order they were made. */
  readonly kept: KeptReport[] = [];
  readonly marks = new Set<string>();
  details: JsonObject = {};
  failed = false;
  /** What a receipt holds in place of this answer's data; none where the tool names none, and its answer is its own receipt. */
  wrote: Wrote | null = null;

  constructor(private readonly lines: Lines) {}

  data(value: JsonValue, opts?: { pretty?: boolean }): this {
    const compact = JSON.stringify(value);
    const shouldPretty = opts?.pretty ?? compact.length > 200;
    const text = shouldPretty && compact.length > 200 ? JSON.stringify(value, null, 2) : compact;
    this.parts.push({ type: "text", text });
    this.kinds.push("data");
    this.values.push(value);
    return this;
  }

  /** The store's tree as the tree's part words it; nothing when it words to nothing. */
  tree(text: string): this {
    if (text.trim() === "") return this;
    this.parts.push({ type: "text", text });
    this.kinds.push("tree");
    this.trees.push(text);
    return this;
  }

  /** Whether the answers' file has a line called `name`. */
  says(name: string): boolean {
    return this.lines.has(name);
  }

  /** A line of the answers' file, filled; nothing when the file has no such line. */
  line(name: string, fields: Fields = {}): this {
    const text = this.lines.line(name, fields);
    if (text !== undefined && text.trim() !== "") {
      this.parts.push({ type: "text", text });
      this.kinds.push("line");
    }
    return this;
  }

  /** A report, as a line of the answers' file. */
  report(name: string, fields: Fields = {}): this {
    const text = this.lines.line(name, fields);
    if (text !== undefined && text.trim() !== "") {
      this.reports.push(text);
      this.kept.push({ line: name, fields, words: text, ...(typeof fields.n === "number" ? { n: fields.n } : {}) });
    }
    return this;
  }

  /** A report that came worded: another part's (the map's, for what the grid finds of a placing), its line's name, its fields and its words as that part's file says them. */
  reported(name: string, fields: Fields, words: string): this {
    this.reports.push(words);
    this.kept.push({ line: name, fields, words, ...(typeof fields.n === "number" ? { n: fields.n } : {}) });
    return this;
  }

  mark(mark: string): this {
    this.marks.add(mark);
    return this;
  }

  /** The call did not do what it was asked: the answer says why, in lines. */
  fail(): this {
    this.failed = true;
    return this;
  }

  /**
   * What a receipt says in place of this answer's data, for a tool that writes (`Wrote`). The answer itself stays as it is: the one
   * builder of host tools gives the receipt in its place where the user's setting asks for one, and keeps the answer whole in a file.
   */
  receipt(lists: Wrote["lists"], rest: JsonObject = {}): this {
    this.wrote = { lists, rest };
    return this;
  }

  /**
   * What a refusal carries as data (the `choices` a value was one of, or the `near` names a name was drawn from), kept in the
   * answer's details beside the sentence the model reads: for the Turn page, a rule and the next tool to build on.
   */
  refusedWith(data: JsonObject): this {
    this.details = { ...this.details, refused: data };
    return this;
  }

  /** The structured data this answer carries beside its words (for `ToolResult.data` and code-mode scripts). */
  private structured(): JsonObject {
    let out: JsonObject;
    if (this.values.length === 0) out = {};
    else if (this.values.every((v): v is JsonObject => typeof v === "object" && v !== null && !Array.isArray(v))) out = Object.assign({}, ...this.values);
    else if (this.values.length === 1) out = { value: this.values[0] as JsonValue };
    else out = { items: [...this.values] };
    if (this.trees.length > 0 && !Object.hasOwn(out, "text")) out = { ...out, text: this.trees.join("\n") };
    return out;
  }

  result(): ToolResult {
    return {
      content: this.parts,
      ...(this.failed ? { error: true as const } : { data: this.structured() }),
      ...(this.reports.length > 0 ? { reports: [...this.reports] } : {}),
      ...(this.marks.size > 0 ? { marks: [...this.marks] } : {}),
      details: { ...this.details, parts: this.kinds },
    };
  }
}

// ---------------------------------------------------------------- tool specs

/** What one call of any area's tool has: where it is made, who makes it, and the words of the answers in force. An area's own call adds what its tools need (its deps, its settings). */
export interface AreaCall {
  scope: Scope;
  /** A thread keeps the ids of its changes inside the transaction that wrote them. */
  keepChanges?: (db: PgTx, ids: readonly number[]) => void | Promise<void>;
  agent: AgentRef;
  run?: string;
  callId: string;
  signal: AbortSignal;
  /** The tool's own name, as the approvals and the details name it. */
  tool: string;
  /** The answers' lines in force, as this call says them. */
  lines: Lines;
  /** For a tool that declares `lanes`: each lane's permission as RPH's gate resolved it, his word included. */
  permissions?: Readonly<Record<string, CallPermission>>;
  /** For a tool that declares `right`: the caller's resolved state of that right in `permissions.yml` (`ToolCtx.right`). */
  right?: string;
  /** A question hands its source to another reader. Keep reviewer-only material out of that source. */
  forReader?: boolean;
  /** The shared window whose line woke this piece of work (`ToolCtx.wakingWindow`); reads automatically read an open table trial of this name. */
  wakingWindow?: string;
  reply(): Reply;
}

/** One call of an engine tool: who calls, where, and what the call has to hand. */
export interface Call extends AreaCall {
  deps: EngineDeps;
  settings: IfaceSettings;
  /** The words of the world's tree (the world state's part), for an answer that shows part of the tree. */
  tree: Part;
  /**
   * The reality the call reads and writes (plan §6.6), by id, where its `reality` argument named one (`withReality`); absent, the
   * scene's, read and written as before realities.
   */
  reality?: RealityId;
  /** `true` for a dry-run trial, or a trial name for reading/writing inside a named trial (4.65). */
  trial?: boolean | string;
  /** The raw tool arguments (without `trial`), preserved when recording a call into a named trial so `keep` with `until` can re-run it. */
  rawArgs?: JsonObject;
  /** Pre-resolved beat hour strings for `stage` and `deliver` operations in this call (populated by `prepareStage`). */
  beatHours?: ReadonlyMap<string, string | null>;
  /** Pre-resolved refs/names of Promise deliveries marked `begun` after an earlier stop (task 4.69 (g)). */
  begunDeliveries?: ReadonlySet<string>;
  /** True when the calling run/job is a `for: "build-further"` job: only adds, never moves pre-existing entities, never raises `placeCap` (task 4.70 (b)). */
  buildFurther?: boolean;
  /** Entity ids that already existed in the chat's world before this `build-further` job started (protected from being moved/removed). */
  preJobEntities?: ReadonlySet<string>;
}

/** The words every answer is given in, read once for the list of tools: the answers' lines and the tree's part. */
export interface Words {
  lines: Lines;
  tree: Part;
}

/** A tool of any area as code holds it: everything but its words. */
export interface AreaSpec<C extends AreaCall> {
  name: string;
  family: string;
  tier: ToolTier;
  /** For a tool all of whose writes go to one lane. `world_apply` names none: each operation says its own. */
  lane?: string;
  /** The right in `permissions.yml` that gates this tool (`HostTool.right`). */
  right?: string;
  rightStates?: HostTool["rightStates"];
  /** Its answer is something it read: RPH adds `whole` and `into` (`HostTool.reading`). Defaults to true for read-tier tools. */
  reading?: boolean;
  /** The schema of the structured `data` every non-error answer carries (`HostTool.dataSchema`); defaults to `{ type: "object" }`. */
  dataSchema?: JsonSchema;
  /** Set explicitly on tools that only read, so a call interrupted by a restart replays automatically (`HostTool.replay`). */
  replay?: "safe";
  /** For a tool whose one call writes to several lanes: dry-run read of each lane and what of the call he is shown for it. */
  lanes?(args: JsonObject, call: C): Promise<readonly CallLane[]>;
  /**
   * Its arguments' schemas, with no description: each argument's text is in the tool's file. A tool that reads takes a question a
   * reader answers (`QUESTION`, plan 3.2 §7.4) by naming `question` among them: its own code is never given that argument.
   */
  properties: Record<string, JsonObject>;
  required: readonly string[];
  /** A worked call, for the operation reference and the tests. */
  example: JsonObject;
  run(args: JsonObject, call: C): Promise<Reply>;
}

/** An engine tool as code holds it. */
export interface ToolSpec extends AreaSpec<Call> {
  lane?: Lane;
  /** True for a tool that acts on the chat's own world, its first reality, wherever the scene stands: it takes no `reality` (`engineTools`). */
  ownWorld?: true;
}

/**
 * The schema with each argument's text where the tool's file gives one. A path names an argument
 * through properties and list items: `operations` is the list, `operations.to` a property of each
 * of its items.
 */
export function described(properties: Readonly<Record<string, JsonObject>>, required: readonly string[], text: ToolText): JsonSchema {
  const walk = (schema: JsonObject, path: string): JsonObject => {
    const out: JsonObject = { ...schema };
    const said = text.arguments[path];
    if (said !== undefined) out.description = said;
    const props = schema.properties;
    if (typeof props === "object" && props !== null && !Array.isArray(props)) {
      out.properties = Object.fromEntries(Object.entries(props).map(([name, inner]) => [name, walk(inner as JsonObject, `${path}.${name}`)]));
    }
    const items = schema.items;
    if (typeof items === "object" && items !== null && !Array.isArray(items)) out.items = walk(items as JsonObject, path);
    return out;
  };
  return {
    type: "object",
    properties: Object.fromEntries(Object.entries(properties).map(([name, schema]) => [name, walk(schema, name)])),
    ...(required.length > 0 ? { required: [...required] } : {}),
  };
}

/**
 * What a call's thrown error is answered as, for any area's tool: a fault in RPE's own code, said in the words of the
 * answers' file in force (the line `engine_fault`), handed to the store's own sink for the log and the live view (`turn`: the
 * turn the call belongs to, "" when none), and kept in the call's details (`fault`) so the Turn page shows it as a fault,
 * never as the agent's write refused.
 */
export function faultAnswer(lines: Lines, tool: string, error: unknown, failed: FoldEnv["failed"], turn: string): ToolResult {
  failed?.({ op: tool, error, turn, change: null });
  const reply = new Reply(lines).line("engine_fault", { tool }).fail();
  reply.details = { fault: { tool, error: error instanceof Error ? error.message : String(error), ...(error instanceof Error && error.stack !== undefined ? { stack: error.stack } : {}) } };
  return reply.result();
}

/** The prompt part every engine answer's sentences come from. */
export const ANSWERS_PART = "engine-answers";

/** What keeps the values a part's lines were last said with in a chat, for the Prompts preview: the part, and each line said with the fields it was filled with. */
export type LastUseKeeper = (scope: Scope, part: string, lines: Record<string, JsonObject>) => void | Promise<void>;

/**
 * `lines` as one call says them: each line said with fields is noted, and `keep` hands them to `keeper` as `part`'s last use in the
 * call's chat (a line said twice, by its last saying). A call that said none, or a host with no keeper, keeps nothing. It never fails the call.
 */
export function lastUse(lines: Lines, keeper: LastUseKeeper | undefined, scope: Scope, part: string): { lines: Lines; keep(): Promise<void> } {
  if (keeper === undefined) return { lines, keep: async () => undefined };
  const said: Record<string, JsonObject> = {};
  return {
    lines: lines.watching((name, fields) => {
      if (Object.keys(fields).length > 0) said[name] = JSON.parse(JSON.stringify(fields)) as JsonObject;
    }),
    async keep() {
      if (Object.keys(said).length === 0) return;
      try {
        await keeper(scope, part, said);
      } catch {
        // The preview shows the values before; the call is answered all the same.
      }
    },
  };
}

/**
 * What an area gives the one builder of host tools (the engine, the story, the cast: any area's): the prompt part its answers' lines
 * are read from and those lines, what keeps their last use, the store's sink for faults, how its own call is made from the base
 * every call has, and which throws it tells as the fact they are.
 */
export interface AreaWords<C extends AreaCall> {
  /** The prompt part the lines are read from, as the Prompts preview names it. */
  part: string;
  lines: Lines;
  /** The lines as an agent of `definition` is answered in, where the area words its answers by definition (`GuidanceFiles.read`'s `as`); none: every agent is answered in `lines`. */
  linesAs?(definition: string): Promise<Lines>;
  lastUse?: LastUseKeeper;
  /** Where a fault in the area's own code is told (the store's `failed`), for the log and the live view. */
  failed?: FoldEnv["failed"];
  /** The call the tool's code is given: the base, with what the area's tools take besides (its deps, its settings). */
  call(base: AreaCall): C;
  /** A throw the area answers as the fact it is (a scope found unreadable, a turn joined to another), said in its lines; none for any other, which is a fault. */
  told?(error: unknown, call: C): Reply | undefined;
  /** Where the whole of a write's answer is kept when its caller reads a receipt, and a receipt's size (`receipt.ts`); none: every answer is given whole. */
  receipts?: ReceiptKeeper;
}

/**
 * A call's context as the host that built the tools may give it: RPH's, and the scope whose folders hold the call's own files where
 * that is another than the scope it works at. A continue's held turn reads and writes the state at the turn it was joined to, and its
 * folder stays its own.
 */
export interface AreaCtx extends ToolCtx {
  folders?: RunScope;
  keepChanges?: AreaCall["keepChanges"];
}

/**
 * The argument a reading tool takes for a question (plan 3.2 §7.4), declared beside its own: asked with one, the tool answers as the
 * call asks, whole where the call names no `how`, and a reader answers the question from that answer (`hostTool`).
 */
export const QUESTION: Readonly<Record<string, JsonObject>> = { question: { type: "string" } };

/** Maximum length of a reader source label so `cache/given/<agent>.<source>.md` never approaches filesystem filename limits. */
const MAX_READER_SOURCE_NAME = 80;

/** Maximum number of parked reader sources cached across Pi Durable park/wake cycles. */
const MAX_READER_SOURCE_CACHE = 256;
/** Maximum total UTF-8 bytes held across all parked reader sources (16 MB). */
const READER_SOURCE_MAX_BYTES = 16 * 1024 * 1024;
/** Maximum UTF-8 bytes for a single parked reader source (4 MB); larger payloads are not cached. */
const READER_SOURCE_SINGLE_MAX_BYTES = 4 * 1024 * 1024;
/** Time-to-live for a parked reader source before automatic eviction (5 minutes). */
const READER_SOURCE_TTL_MS = 5 * 60_000;

export const READER_SOURCE_LIMITS = {
  maxEntries: MAX_READER_SOURCE_CACHE,
  maxBytes: READER_SOURCE_MAX_BYTES,
  singleMaxBytes: READER_SOURCE_SINGLE_MAX_BYTES,
  ttlMs: READER_SOURCE_TTL_MS,
} as const;

interface CachedReaderSource {
  sourceName: string;
  text: string;
  bytes: number;
  at: number;
}

/**
 * Memoizes pre-reader tool output across Pi Durable park/wake cycles for the same `(run, callId)`
 * so re-entering `hostTool.run` after a parked `ctx.reader` wakes does not re-execute `spec.run`.
 * Bounded oldest-first by entry count (`256`), total bytes (`16 MB`), single-entry size (`4 MB`),
 * and TTL (`5 min`) so parked-then-aborted runs never accumulate unbounded memory.
 */
const READER_SOURCE_CACHE = new Map<string, CachedReaderSource>();
let readerSourceBytes = 0;

function deleteReaderSource(key: string): void {
  const existing = READER_SOURCE_CACHE.get(key);
  if (existing === undefined) return;
  READER_SOURCE_CACHE.delete(key);
  readerSourceBytes = Math.max(0, readerSourceBytes - existing.bytes);
}

function pruneExpiredReaderSources(now: number): void {
  for (const [key, entry] of READER_SOURCE_CACHE) {
    if (now - entry.at > READER_SOURCE_TTL_MS) deleteReaderSource(key);
  }
}

function readReaderSource(key: string, now = Date.now()): CachedReaderSource | undefined {
  const entry = READER_SOURCE_CACHE.get(key);
  if (entry === undefined) return undefined;
  if (now - entry.at > READER_SOURCE_TTL_MS) {
    deleteReaderSource(key);
    return undefined;
  }
  return entry;
}

function rememberReaderSource(key: string, sourceName: string, text: string, now = Date.now()): void {
  pruneExpiredReaderSources(now);
  deleteReaderSource(key);
  const bytes = Buffer.byteLength(text, "utf8") + Buffer.byteLength(sourceName, "utf8");
  if (bytes > READER_SOURCE_SINGLE_MAX_BYTES) return;
  READER_SOURCE_CACHE.set(key, { sourceName, text, bytes, at: now });
  readerSourceBytes += bytes;
  for (const oldest of READER_SOURCE_CACHE.keys()) {
    if (READER_SOURCE_CACHE.size <= MAX_READER_SOURCE_CACHE && readerSourceBytes <= READER_SOURCE_MAX_BYTES) break;
    deleteReaderSource(oldest);
  }
}

/** @internal Inspects current parked reader source cache usage (for tests and diagnostics). */
export function readerSourceCacheStats(now = Date.now()): { entries: number; bytes: number } {
  pruneExpiredReaderSources(now);
  return { entries: READER_SOURCE_CACHE.size, bytes: readerSourceBytes };
}

/** @internal Clears all parked reader sources (for tests). */
export function clearReaderSourceCache(): void {
  READER_SOURCE_CACHE.clear();
  readerSourceBytes = 0;
}

function isParkedResult(result: ToolResult): boolean {
  const rec = result as unknown as Record<string, unknown>;
  return rec.park !== undefined || rec.parked !== undefined;
}

/** Formats a tool call's label for `ctx.reader`, capping long argument JSON with a deterministic SHA-256 suffix. */
function readerSourceName(tool: string, rest: JsonObject): string {
  const full = `${tool} ${JSON.stringify(rest)}`;
  if (full.length <= MAX_READER_SOURCE_NAME) return full;
  const digest = createHash("sha256").update(full).digest("hex").slice(0, 12);
  return `${full.slice(0, MAX_READER_SOURCE_NAME - 1 - digest.length)}-${digest}`;
}

/** What a tool's answer says, as a model reads it: its texts, then each line it reports. */
function answerText(result: ToolResult): string {
  return [...result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])), ...(result.reports ?? [])].join("\n");
}

/**
 * A tool of any area as RPH holds it: its spec with its file's words, run with the call's context. A throw in its code is a fault,
 * answered as one (`faultAnswer`) unless the area tells it as a fact. A tool that writes answers with a receipt where the area holds
 * a keeper for one (`receipt.ts`); whatever fails in making the receipt is told as a fault of RPE's and the answer is given whole, since
 * what the call wrote stands. A tool that reads and takes a question (`QUESTION`) hands its answer to a reader with the question,
 * through the door RPH gives the call (`ToolCtx.reader`), and answers what the reader says: its own answer reaches nobody's window.
 * An answer that says the call could not be read stands as it is, and a caller that can ask no reader is told so (`question_none`).
 */
export function hostTool<C extends AreaCall>(spec: AreaSpec<C>, text: ToolText, area: AreaWords<C>): HostTool {
  const isReading = spec.reading ?? spec.tier === "read";
  return {
    name: spec.name,
    family: spec.family,
    tier: spec.tier,
    ...(spec.lane !== undefined ? { lane: spec.lane } : {}),
    ...(spec.right !== undefined ? { right: spec.right } : {}),
    ...(spec.rightStates !== undefined ? { rightStates: spec.rightStates } : {}),
    ...(isReading ? { reading: true as const } : {}),
    ...(spec.tier === "read" && isReading && spec.replay === "safe" ? { parallel: true as const } : {}),
    ...(spec.lanes !== undefined
      ? {
          async lanes(args: JsonValue, ctx: AreaCtx): Promise<readonly CallLane[]> {
            const all = typeof args === "object" && args !== null && !Array.isArray(args) ? args : {};
            const { scope } = ctx;
            if (scope.chat === undefined) return [];
            const worded = area.linesAs === undefined ? area.lines : await area.linesAs(ctx.agent.definition);
            const call = area.call({ scope, agent: ctx.agent, run: ctx.run, callId: ctx.callId, signal: ctx.signal, tool: spec.name, lines: worded, ...(ctx.permissions !== undefined ? { permissions: ctx.permissions } : {}), ...(ctx.right !== undefined ? { right: ctx.right } : {}), ...(ctx.wakingWindow !== undefined ? { wakingWindow: ctx.wakingWindow } : {}), reply: () => new Reply(worded) });
            try {
              return await spec.lanes!(all, call);
            } catch (error) {
              if (ctx.signal.aborted) throw error;
              return [];
            }
          },
        }
      : {}),
    description: text.description,
    parameters: described(spec.properties, spec.required, text),
    dataSchema: spec.dataSchema ?? OBJECT,
    ...(spec.replay !== undefined ? { replay: spec.replay } : {}),
    async run(args: JsonValue, ctx: AreaCtx): Promise<ToolResult> {
      const all = typeof args === "object" && args !== null && !Array.isArray(args) ? args : {};
      // A question is the reader's, never the tool's own argument; asked with one and no `how`, the tool answers whole.
      const takes = spec.tier === "read" && Object.hasOwn(spec.properties, "question");
      const { question, ...rest } = all;
      const asks = takes && typeof question === "string" && question.trim() !== "" ? question : undefined;
      const given: JsonObject = !takes ? all : asks === undefined ? rest : { ...rest, ...(Object.hasOwn(spec.properties, "how") && rest.how === undefined ? { how: "whole" } : {}) };
      // A job of no chat has no chat's records to work on: said in the answers' words, nothing read or written.
      const { scope } = ctx;
      // The answers' lines as this agent's definition words them.
      const worded = area.linesAs === undefined ? area.lines : await area.linesAs(ctx.agent.definition);
      if (scope.chat === undefined) return new Reply(worded).line("no_chat_run", { tool: spec.name }).fail().result();
      // Each line the call says is told to the chat's keeper as the answers part's last use there, once the call is over.
      const use = lastUse(worded, area.lastUse, scope, area.part);
      const lines = use.lines;
      const call = area.call({ scope, agent: ctx.agent, run: ctx.run, callId: ctx.callId, signal: ctx.signal, tool: spec.name, lines, ...(asks !== undefined && { forReader: true }), ...(ctx.keepChanges !== undefined ? { keepChanges: ctx.keepChanges } : {}), ...(ctx.permissions !== undefined ? { permissions: ctx.permissions } : {}), ...(ctx.right !== undefined ? { right: ctx.right } : {}), ...(ctx.wakingWindow !== undefined ? { wakingWindow: ctx.wakingWindow } : {}), reply: () => new Reply(lines) });
      try {
        // A parked source is private to the same reader, scope, tool and selectors, even if
        // another caller reuses the same run and call ids.
        // A world query can change lineage, grants, bindings or host revisions while
        // parked. Resolve it again even when the run and call identifiers survive.
        if (asks !== undefined) ctx.signal.throwIfAborted();
        const readerCacheKey = asks !== undefined && ctx.callId !== "" && spec.name !== "world_query"
          ? createHash("sha256").update(JSON.stringify([ctx.run, ctx.callId, scope, ctx.agent, ctx.permissions, ctx.right, ctx.wakingWindow, spec.name, given, asks])).digest("hex")
          : null;
        const cachedSource = readerCacheKey !== null ? readReaderSource(readerCacheKey) : undefined;
        if (asks !== undefined && cachedSource !== undefined) {
          if (ctx.reader === undefined) {
            deleteReaderSource(readerCacheKey!);
            return new Reply(lines).line("question_none", { tool: spec.name }).fail().result();
          }
          try {
            const answered = await ctx.reader(asks, [{ name: cachedSource.sourceName, text: cachedSource.text }]);
            ctx.signal.throwIfAborted();
            if (isParkedResult(answered)) return answered;
            deleteReaderSource(readerCacheKey!);
            return answered.error === true || answered.data !== undefined ? answered : { ...answered, data: { answer: answerText(answered) } };
          } catch (error) {
            deleteReaderSource(readerCacheKey!);
            if (ctx.signal.aborted) throw error;
            return faultAnswer(lines, spec.name, error, area.failed, ctx.scope.turn ?? "");
          }
        }
        let reply: Reply;
        try {
          reply = await spec.run(given, call);
        } catch (error) {
          if (ctx.signal.aborted) throw error;
          const told = area.told?.(error, call);
          if (told !== undefined) return told.result();
          return faultAnswer(lines, spec.name, error, area.failed, ctx.scope.turn ?? "");
        }
        if (asks !== undefined) {
          ctx.signal.throwIfAborted();
          const whole = reply.result();
          if (whole.error === true) return whole;
          if (ctx.reader === undefined) return new Reply(lines).line("question_none", { tool: spec.name }).fail().result();
          const sourceName = readerSourceName(spec.name, rest);
          const text = answerText(whole);
          if (readerCacheKey !== null) rememberReaderSource(readerCacheKey, sourceName, text);
          try {
            const answered = await ctx.reader(asks, [{ name: sourceName, text }]);
            ctx.signal.throwIfAborted();
            if (isParkedResult(answered)) return answered;
            if (readerCacheKey !== null) deleteReaderSource(readerCacheKey);
            return answered.error === true || answered.data !== undefined ? answered : { ...answered, data: { answer: answerText(answered) } };
          } catch (error) {
            if (readerCacheKey !== null) deleteReaderSource(readerCacheKey);
            if (ctx.signal.aborted) throw error;
            return faultAnswer(lines, spec.name, error, area.failed, ctx.scope.turn ?? "");
          }
        }
        if (spec.tier !== "write" || area.receipts === undefined) return reply.result();
        try {
          return await receiptOf(reply, lines, area.receipts, { scope: ctx.folders?.chat !== undefined ? { ...ctx.folders, chat: ctx.folders.chat } : scope, callId: ctx.callId, tool: spec.name, agent: ctx.agent });
        } catch (error) {
          area.failed?.({ op: spec.name, error, turn: ctx.scope.turn ?? "", change: null });
          return reply.result();
        }
      } finally {
        await use.keep();
      }
    },
  };
}

/** An area's tools for a chat, as RPH holds them: each with its description and arguments' texts from its file in `.tools/`; one whose file is not in force for the chat (switched off) is not offered. */
export async function areaTools<C extends AreaCall>(specs: readonly AreaSpec<C>[], files: GuidanceFiles, area: AreaWords<C>): Promise<HostTool[]> {
  const out: HostTool[] = [];
  for (const spec of specs) {
    const file = await files.read("tools", spec.name);
    if (file !== undefined) out.push(hostTool(spec, toolText(file, `.tools/${spec.name}.md`), area));
  }
  return out;
}

// ---------------------------------------------------------------- schema pieces

export const TEXT: JsonObject = { type: "string" };
export const NUMBER: JsonObject = { type: "number" };
export const WHOLE: JsonObject = { type: "integer" };
export const YES_NO: JsonObject = { type: "boolean" };
export const TEXTS: JsonObject = { type: "array", items: { type: "string" } };
export const OBJECT: JsonObject = { type: "object" };
export const TRIAL_WRITE_ARG: JsonObject = { anyOf: [{ type: "boolean" }, { type: "string", minLength: 1 }] };

export function oneOf(values: readonly string[]): JsonObject {
  return { type: "string", enum: [...values] };
}
