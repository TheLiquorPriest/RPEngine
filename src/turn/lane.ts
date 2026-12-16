// RPE as RPH's host: the `Environment`, assembled from one port per area, and the harness built over
// it, with the turn lane that plays each tagged reply. What each port is, and who gives it:
//
//   files    the tree (`src/tree/`)                 prompt   this lane: the layout each request carried, maps by preset
//   chat     the adapter's chat port                lore     the lore lane's `Lore`, through its port; its index, its tool
//                                                            (`lore_index_write`) and the next batch given by name (`index:batch`)
//   tools    the engine's (`src/iface/`), the cast's (`src/cast/`) and the story's (`src/story/`), each
//            worded by its file in force for the chat, each writing through the write queue under the
//            environment's approvals
//   facts    a registry each area adds to; this lane's own counts are in it
//   models   the app's connections                  store    this lane: `kv` in RPE's database
//   trace    the live hub and the turn's folder     events   this lane: kept with the turn; the turn's own views,
//                                                            a host's and the cast's given by name
//   clock    the machine's                          log      the app's
//
// Left out, as the contract allows: `stores` (RPE reaches no store but its own). `approvals` is this lane's (`approvals.ts`: each lane Auto,
// Confirm or Never as he set it for the chat, and the questions a Confirm waits on, kept with the turn's card). `switches` is the app's
// registry (`src/app/switches.ts`): RPH asks it, for the run's user, before anything that runs a command or calls out, and before a
// provider key goes to a connection whose place changed.

import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHarness, type CreateHarnessOptions } from "rp-harness";
import { marksOff, movesOf, SETTINGS as RPH_SETTINGS } from "rp-harness/helpers";
import { type LinesPart, loadGuidance } from "../app/guidance";
import { type AssistantDeps, assistantToolNames, assistantTools, isTalk, turnReadTools } from "../assistant";
import type { AgentRef, AttachMoment, Clock, Environment, GapQuery, Harness, HostTool, JobRefusal, JobStart, JobState, JobView, JsonValue, RunScope, Scope, StoresPort, UserScope, UserSessionScope } from "rp-harness/contract";
import type { ChatReads } from "../adapter/lumiverse/chat";
import { forkOf } from "../adapter/lumiverse/events";
import type { Hide } from "../adapter/lumiverse/hide";
import type { Hints } from "../adapter/lumiverse/hint";
import type { IndexFeed } from "../adapter/lumiverse/index-feed";
import type { LumiverseReads } from "../adapter/lumiverse/reads";
import type { Stores } from "../adapter/lumiverse/stores";
import { type App, LIVE_JOBS, RouteError, WritesClosed } from "../app";
import { readMark, ReadRefused } from "../app/workers/reads";
import { writeSetting } from "../app/settings-routes";
import type { JobTools } from "../app/hooks";
import { portTexts, readConfig } from "../app/config-read";
import type { Setting } from "../app/setting-list";
import { type BookReader, CAST_OBJECTIONS, CAST_PLAYER_MIND, CAST_TOOLS, CAST_UNDERSTUDY, castFacts, CastRecord, castTools, chatLine, findCharacter, type JobRead, type JobsOf, MemorySearch, objectionsOf, playerMindOf, type SourceReader, understudyOf } from "../cast";
import { castHere, type Group, groupAt, groupsOn, nearAt, playedAt, playsGroup } from "../cast/ensemble";
import { groupKey } from "../shared/cast-group";
import { mountAuthority, type AuthoritySource, type LaneAuthority } from "./authority";
import { RecentTalks } from "./talk-recent";
import type { TalkReadBinding } from "./talk-reads";
import { groupJobReader } from "./group-jobs";
import { PLAY_CARRY_TOOLS, playCarryTools } from "./play-carry";
import { castAt } from "../cast/path";
import { charactersOf, sheetSettings } from "../cast/record";
import { leavesOutSecrets } from "../engine/feed";
import { holdersOf } from "../quests/holders";
import { createRegistry } from "../engine/registry-impl";
import { ENGINE_TOOLS, engineTools, gridMoves, mapView, mapWording } from "../iface";
import type { AreaCtx, CarriedPort, EngineDeps, LastUseKeeper } from "../iface/kit";
import { receiptKeeper } from "../iface/receipt";
import { indexedSearch } from "../iface/search";
import { bindingsInForce, EntryNumbers, Lore, type LoreBooks, LoreIndex, LORE_INDEX_SETTING_DEFS, LORE_SETTINGS, LORE_TOOLS, LoreProjection, type LoreProposals, type LoreScope, loreLines, lorePort, loreSettingsFor, loreTools, overlayCheck, type ProjectionBooks, secretIds, secretMarkLines, type SecretSettingsFor, secretSettingsFor, storedBindings, storePath, storeWorlds } from "../lore";
import type { CastKnowledge, PlaceSourcesReader } from "../places";
import { madeOf } from "../lore/made";
import { ALL_PACKS } from "../packs/index";
import { MeaningIndex } from "../search/meaning";
import { hashJson } from "../shared/hash";
import { type ChatRow, openStore, STATE_SEARCH_SETTING_DEFS, StateIndex, type Store, STORE_SETTING_DEFS, storedWorlds, timeDue, WORLD_DOCS_SETTING_DEFS } from "../store";
import type { StoreFailure } from "../store/store";
import type { FoldJob, StoreBrief } from "../store/away";
import { STORY_FACT_SETTING_DEFS, STORY_TOOLS, storyCoverage, storyFacts, storyTools } from "../story";
import { storyAt } from "../story/path";
import { StoryRecord } from "../story/record";
import { HistoryHide } from "../story/hide";
import { carriedKeysFor, CharacterCalls, type ChatFolders, chatPlacer, CHATS_FOLDER, FileVersions, GeneratedFiles, harnessReads, levelFiles, listWholeFileSplits, NO_CHAT, OwnFiles, promptMapFields, pruneChat, retentionOf, sessionDatabases, SESSIONS_FOLDER, splitWholeFile, Tidy, TREE_SETTING_DEFS, TreeChats, type TreeFiles, treeFiles, TreeNotes, TreeSuggestions, turnFolderName, TURNS_FOLDER } from "../tree";
import { Approvals } from "./approvals";
import { BuildFurtherService } from "./build-further";
import { type EventsDeps, givenViews, ownTo, toldRows, turnEvents } from "./events";
import { FactsRegistry, turnFacts } from "./facts";
import { ImprovisedStore } from "./improvise";
import { JOB_KIND, jobRowOf } from "./jobs";
import { kvStore, servedUser, storeUsers, type Writes } from "./kv";
import { TurnLedgerStore } from "./ledger";
import { PROMPT_MAP_FILE, PROMPT_MAP_FILENAME, type TurnPrompts, turnPrompts } from "./prompt";
import { type LeadChoice, leadChoices, sceneRead } from "./lore-kept";
import type { LoreTurns } from "../lore/sources";
import { TurnMarks } from "./marks";
import { FOLDER_KIND } from "./live-routes";
import { Requests, REQUESTS_KIND } from "./requests";
import { CARRIED_SESSION, Runs } from "./runs";
import { stateSearcher, storySearcher } from "./searchers";
import { createNearLook } from "./near";
import { webSearcher } from "./web";
import { STORE_AREAS } from "./store-areas";
import { unasked } from "../store/away";
import { afterTurns } from "../store/turn-reads";
import { clearForgotten } from "./forgotten";
import { RunTimes } from "./spans";
import { globalConfig, turnSettings, usageRowsKeptDays } from "./settings";
import { SinceKept } from "./since";
import { closedScenesAt, countedOn, type SceneRef, scenesAcross, scenesClosedIn, scenesOf, type Stage, stagesAt } from "./stage";
import { guidanceTexts } from "./texts";
import { OwnJobs } from "./own-jobs";
import { Talks } from "./talk";
import { type TurnTrace, turnTrace } from "./trace";
import { renderTurnStart, TurnStartStore } from "./turn-start";
import { renderTurnOwed, renderTurnStaged } from "./owed-views";
import { renderReplyPart } from "./part-view";
import { renderCastBeat } from "./beat-view";
import { NextMessageGate } from "./next-message";
import { agentNaming, characterName, type MigratedSource, NO_SESSION, tokenCount, turnErrorWords, TURN_HALTED_KIND, TurnLane } from "./turns";
import { REVISE_TOOLS, reviseTools } from "./revise";
import { HaltedTurns, harnessResumes, type ResumeSeam } from "./resume";
import { WHOLE_FILES_KIND, WholeFileGate } from "./whole-files";
import { haltedView, tryFirstStarter } from "./try-first";
import type { Writes as LumiverseWrites } from "../adapter/lumiverse/writes";
import { CallRows } from "./usage";

/**
 * RPE's file port for the one user it serves, that user read each time the port is asked, since it may
 * be set after the lane is built: before one is set every call is refused, and the tree's own port
 * refuses a scope of anyone else, an empty user's included. A pattern that parses is never refused for
 * being slow (R-55): the tree's grep stops a slow one itself, under `files.grepMs`. Each file written
 * is told to `written`, so a turn's folder growing is told live.
 */
function servedFiles(owner: () => string | null, make: (user: string) => TreeFiles, written: (scope: Scope | UserScope, path: string) => void): TreeFiles {
  let made: { user: string; files: TreeFiles } | null = null;
  const now = (): TreeFiles => {
    const user = servedUser(owner);
    if (made === null || made.user !== user) made = { user, files: make(user) };
    return made.files;
  };
  const chatRead = <T extends Scope | UserScope>(scope: T): T =>
    "chat" in scope && typeof scope.chat === "string" && scope.session === ""
      ? ({ ...scope, session: NO_SESSION } as T)
      : scope;
  return {
    get disk() {
      return now().disk;
    },
    layers: async (scope) => now().layers(chatRead(scope)),
    places: async (scope, agent) => now().places(scope, agent),
    moved: async (scope) => (await now().moved?.(chatRead(scope))) ?? {},
    carried: async (scope) => (await now().carried?.(chatRead(scope))) ?? [],
    read: async (scope, path, range) => now().read(chatRead(scope), path, range),
    readBytes: async (scope, path, span) => now().readBytes(chatRead(scope), path, span),
    find: async (scope, query) => now().find(chatRead(scope), query),
    watch: async (scope, targets, onChange) => now().watch(chatRead(scope), targets, onChange),
    write: async (scope, path, op, by) => {
      const out = await now().write(scope, path, op, by);
      if (out.status === "written") written(scope, out.path);
      return out;
    },
    update: async (scope, path, change) => {
      const out = await now().update(scope, path, change);
      if (out.status === "written") written(scope, out.path);
      return out;
    },
    turnDisk: async (scope) => now().turnDisk(scope),
    sessionDisk: async (scope) => now().sessionDisk(scope),
  };
}

/**
 * The harness as the turn lane hands it on: its jobs' start takes, for a start of his, the registration that claims the job as his
 * (`OwnJobs.expect`), which it makes once the chat is placed and immediately before RPH's start, so no other job of the chat that RPH
 * builds while the chat is being placed can take his start's place.
 */
export type PlacingHarness = Harness & { jobs: { start(scope: Scope | UserScope, start: JobStart, his?: () => void): Promise<JobView | JobRefusal> } };

/**
 * The harness, its jobs placing the chat a job is started in before it starts (`chatPlacer`), so a job started before the chat's first
 * message (the lore's indexing, the prompt's mapper, a bootstrap, the Jobs page's own form) has its chat's folder for its session, its
 * transcripts and the results it keeps; a chat Lumiverse does not have starts no job and is refused in words. A job of no chat places
 * nothing.
 */
export function placingJobs(harness: Harness, place: (user: string, chat: string) => Promise<unknown>): PlacingHarness {
  const { jobs } = harness;
  return {
    ...harness,
    jobs: {
      list: (filter) => jobs.list(filter),
      get: (user, id) => jobs.get(user, id),
      switches: (user) => jobs.switches(user),
      dayCount: (scope, connection) => jobs.dayCount(scope, connection),
      start: async (scope: Scope | UserScope, start: JobStart, his?: () => void) => {
        if ("chat" in scope && scope.chat !== NO_CHAT) await place(scope.user, scope.chat);
        // Nothing awaited between his start's registration and RPH's start.
        his?.();
        return await jobs.start(scope, start);
      },
      owe: async (scope, start) => {
        if (scope.chat !== NO_CHAT) await place(scope.user, scope.chat);
        return await jobs.owe(scope, start);
      },
      cancel: (user, id) => jobs.cancel(user, id),
      setSwitches: (user, change) => jobs.setSwitches(user, change),
      hold: (user, id) => jobs.hold(user, id),
      letGo: (user, id) => jobs.letGo(user, id),
      again: (user, id) => jobs.again(user, id),
      carryOn: (user, id, more) => jobs.carryOn(user, id, more),
      resume: (user, id, options) => jobs.resume(user, id, options),
      resumable: (user, id) => jobs.resumable(user, id),
      answer: (user, id, answer) => jobs.answer(user, id, answer),
      tagCheck: (user, connection) => jobs.tagCheck(user, connection),
      tagChecks: (user) => jobs.tagChecks(user),
    },
  };
}

/** How RPE takes a chat on: its row in the store, and that and its folders. */
export interface ChatTaker {
  /** The chat's row, made the first time anything names the chat. */
  take(user: string, chat: string): Promise<ChatRow>;
  /** The chat taken on, and its folders, laid again should one have gone. */
  place(user: string, chat: string): Promise<ChatFolders>;
}

/**
 * The one way RPE takes a chat on (plan §4.2: "A reply in a chat RPE has never seen: the chat is created on the spot. Nothing has to be
 * prepared first"): whatever names the chat first (a page's route, its first turn, a job started in it, a write at its levels) makes its
 * row in the store by what Lumiverse says of it, a branch sharing the tree of the chat it was made from where RPE holds that one, and
 * its folders by Lumiverse's names for it (`chatPlacer`). A chat the store holds is as it is, whether or not Lumiverse still has it. A
 * chat Lumiverse does not have is refused in words, and so is a chat RPE does not hold while it cannot reach Lumiverse to look it up.
 */
export function chatTaker(d: { store: Store; writes: Writes; chats: TreeChats; reads: () => LumiverseReads | null }): ChatTaker {
  const folders = chatPlacer(d.chats, d.reads);
  const take = async (user: string, chat: string): Promise<ChatRow> => {
    const store = d.store.user(user);
    const held = store.chat(chat);
    if (held !== null) return held;
    const reads = d.reads();
    if (reads === null) throw new RouteError(503, "RPE is not connected to Lumiverse, so it cannot look this chat up yet: try again once it is.");
    const lv = await reads.chat(chat);
    if (lv === null) throw new RouteError(404, "Lumiverse has no such chat of yours, so RPE holds nothing of it.");
    const fork = await forkOf(reads, chat);
    const at = lv.metadata.branch_at_message;
    await d.writes.run(() => {
      if (store.chat(chat) !== null) return;
      if (fork !== null && store.chat(fork.from) !== null) store.branchChat({ id: chat, from: fork.from, map: fork.ids, at: typeof at === "string" ? at : null });
      else store.createChat({ id: chat });
    }, "taking a chat on");
    await folders(user, chat);
    return store.chat(chat) as ChatRow;
  };
  return {
    take,
    place: async (user, chat) => {
      await take(user, chat);
      return await folders(user, chat);
    },
  };
}

/**
 * A character's sources as Lumiverse holds them now (the cast's `SourceReader`): a card or a persona
 * through the adapter's reads, a lore entry through the lore, a memory entity through the adapter's
 * stores, each with a revision that changes whenever its text does: an entry's is the lore's own
 * (the one the catalog, `lore_read` and the index give), a memory entity's Lumiverse's own. A memory
 * entity is a chat's, so a job of no chat finds none. A read that cannot be made fails in the words
 * of the turn-errors part in force for the chat.
 */
function liveSources(lumiverse: () => { reads: LumiverseReads; stores: Stores } | null, lore: Lore, files: TreeFiles): SourceReader {
  const parts = async (scope: { user: string; chat: string }): Promise<{ reads: LumiverseReads; stores: Stores }> => {
    const now = lumiverse();
    if (now === null) throw new Error(await turnErrorWords(files, scope, "no_lumiverse_sources"));
    return now;
  };
  return async (scope, source) => {
    switch (source.kind) {
      case "entry": {
        const [entry] = await lore.read({ user: scope.user, chat: scope.chat }, [source.ref]);
        if (entry === undefined) return null;
        if (entry.revision === undefined) throw new Error(`The lore gave no revision for ${source.ref}.`);
        return { title: entry.title, revision: entry.revision };
      }
      case "card": {
        const card = await (await parts(scope)).reads.character(source.ref);
        return card === null ? null : { title: card.name, revision: hashJson([card.name, card.description, card.personality, card.scenario, card.firstMessage, card.exampleMessages, card.systemPrompt, card.postHistoryInstructions]) };
      }
      case "persona": {
        const persona = await (await parts(scope)).reads.persona(source.ref);
        return persona === null ? null : { title: persona.name, revision: hashJson([persona.name, persona.title, persona.description]) };
      }
      case "memory": {
        const { stores } = await parts(scope);
        if (scope.chat === "") return null;
        const entity = await stores.entity(scope.chat, source.ref);
        return entity === null ? null : { title: entity.name, revision: String(entity.revision) };
      }
    }
  };
}

/**
 * A Lumiverse book entry's text as its book holds it, its secret marks in it (the cast's `BookReader`, for a secret a book marks), read
 * through the lore's reader of the user's books: only of a book the chat has attached, as Lumiverse scans them for it, so a secret is
 * read from no book the chat does not have. Null when the chat has no such book, or the book no such entry.
 */
function bookTexts(books: LoreBooks): BookReader {
  return async ({ user, chat }, book, entry) => {
    if (!(await books.attached(user, chat)).includes(book)) return null;
    const found = await books.entry(user, entry);
    return found === null || found.book !== book ? null : found.content;
  };
}

/** The machine's clock. */
export const MACHINE_CLOCK: Clock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as Timer),
};

/**
 * RPE's store over the application's database: the shipped packs' handlers fold its changes, a chat on a
 * real world folds over the revision's document the store keeps, and its snapshots are the store's own (`storeIdentity`), never a
 * build's: what one build stored serves the next, and the import's serve it from the first read. A
 * handler that throws is an error in the engine, not in the story: its text goes to the log, and to the
 * live view of the chat whose change failed, with the turn and the change, and of no other chat, whether
 * or not a run goes on there; the change's report, all a model is shown, says only that it failed. Its
 * limits are the global level's settings, read once: the store is made once for every chat.
 */
export function openAppStore(app: Pick<App, "db" | "log" | "live" | "paths" | "workers" | "writes">): Store {
  const handlerFailed = (failure: StoreFailure): void => {
    const { op, chat, turn, change, user } = failure;
    const error = failure.error instanceof Error ? failure.error.message : String(failure.error);
    app.log.error("An engine handler failed on a change, which is recorded as not applied.", { op, error, user, chat: chat ?? null, turn, change });
    if (chat !== undefined) app.live.publish(chat, { kind: "handler_failed", data: { op, error, turn, change } });
  };
  const global = globalConfig(app.paths.files, app.log);
  const worlds = storedWorlds(app.db, global.numbers(WORLD_DOCS_SETTING_DEFS));
  // A walk the store's settings cut short (`engine.maxKindChain`, `maxHolderDepth`, `places.maxVisitDepth`) is logged, once for each chain.
  // A fold over more changes than `store.workerFoldAt` runs on a worker thread, which reads the same file and folds with the same areas (`workers/tasks.ts`).
  const away = { path: app.paths.database, run: (brief: StoreBrief, job: FoldJob) => app.workers.run("fold", { brief, job }) };
  // What a read folds, or a turn's end keeps, is stored soon after, in one write for whatever is held by then, so a restart keeps it
  // though nothing is played.
  const storing = new Set<string>();
  const heldWaiting = (user: string): void => {
    if (storing.has(user)) return;
    storing.add(user);
    // RPE's own write, outside the read that held them (`unasked`): its queueing turns no read's bar off.
    setImmediate(() =>
      unasked(() => {
        storing.delete(user);
        app.writes.run(() => store.user(user).storeHeld(), "snapshots a read folded").catch((error: unknown) => {
          if (!(error instanceof WritesClosed)) app.log.warn("The snapshots a read folded could not be stored; the next write stores them.", { error: error instanceof Error ? error.message : String(error) });
        });
      }),
    );
  };
  const store = openStore({ db: app.db, registry: createRegistry(ALL_PACKS), worlds, handlerFailed, log: (message, data) => app.log.warn(message, data as Record<string, JsonValue>), areas: STORE_AREAS, away, heldWaiting, ...global.numbers(STORE_SETTING_DEFS) });
  return store;
}

export interface TurnsOptions {
  authority?: AuthoritySource;
  talkCheckpoint?: TalkReadBinding["checkpoint"];
  store: Store;
  /**
   * The adapter's reads of Lumiverse, its chat port, and Lumiverse's Stop of one generation of the
   * user's (false when it was not going on), the search index's feed the lore searches books by, the
   * names of a chat's prompt's blocks found since a turn's layout was made (`Hints`), and the empty
   * reply a turn left taken away where `lumiverse.reply.removeEmpty` is on (null where it is off);
   * null before it is mounted, or when RPE is not set up for a Lumiverse.
   */
  lumiverse(): { reads: LumiverseReads; chat: ChatReads; stores: Stores; stopGeneration(generation: string): Promise<boolean>; feed?: Pick<IndexFeed, "foundEntries">; hints?: Pick<Hints, "named">; removeEmptyReply?(user: string, chat: string, message: string, swipe: number | null): Promise<boolean | null>; hide?: Pick<Hide, "setHidden">; writes?: Pick<LumiverseWrites, "startGeneration" | "addSwipe"> } | null;
  /** The user's books, as the lore reads them. */
  books: LoreBooks;
  /** What a migration carried of a chat, for its first briefing on RPE. */
  migrated: MigratedSource;
  /** The lore's proposals, where an agent's suggestion about lore is kept for his approval. */
  proposals: () => Pick<LoreProposals, "suggested">;
  /** What RPE writes to his books for the projection book (`lore.projection`), through the door's writes. */
  projectionBooks: ProjectionBooks;
  /** A view of the host's that an agent is given by name, beyond the turn's own (a job of no chat's too): its text; null for a name that is none of its own. `moment`: when it is given, where RPH tells it (a standing session's stretch among them). */
  views?: (scope: RunScope, agent: AgentRef, ref: string, moment?: AttachMoment) => Promise<string | null>;
  /** The host's tools for a job of no chat (C-23: Build's model jobs), with the name of each it can give; none where absent. */
  jobTools?: JobTools;
  /** In tests: the models agents run on, in place of the model layer's, and RPH's ids. */
  harness?: Pick<CreateHarnessOptions, "models" | "ids">;
  /** In tests: RPE as a build before RPH's seat ran, with no database for RPH's root sessions (`Environment.durable`). */
  seat?: false;
  /** In tests: skip resuming jobs on the internal harness at startup (used when a test harness drives `turns.env` directly). */
  resumeOnStart?: false;
  clock?: Clock;
  /** RPH's resume as the lane reaches it (`resume.ts`); the seam over the harness this build is pinned to where none is given (tests give their own). */
  resumes?: (harness: () => Harness) => ResumeSeam;
  /** A migrated turn's record as the old engine kept it, which the agents read (supplied by the composition from the migration's records). */
  carried?: CarriedPort;
  /** The world service Build's routes call, for the agents' world tools (supplied by the composition). */
  worlds?: NonNullable<EngineDeps["worlds"]>;
}

/** Everything the turn lane made, for the composition and the routes. */
export interface Turns {
  authority?: LaneAuthority;
  talkRead?: TalkReadBinding;
  lane: TurnLane;
  store: Store;
  harness: PlacingHarness;
  env: Environment;
  facts: FactsRegistry;
  files: TreeFiles;
  /** The tree's record of where each chat's folders are; `place` is the one way a chat gets them (`chatTaker`), by whatever writes at its levels first. */
  chats: TreeChats;
  /** The one way RPE takes a chat on, by whatever names it first (`chatTaker`): its row in the store, and with `place` its folders too. */
  take: ChatTaker["take"];
  place: ChatTaker["place"];
  prompts: TurnPrompts;
  /** What activated for each turn's prompt, as the lore's routes ask for it: the prompts' own, with how each entry of a turn's prompt stood (`LoreTurns.held`). */
  loreTurns: LoreTurns;
  runs: Runs;
  /** What he asks for beside his words, waiting or kept with the turn that answered it. */
  requests: Requests;
  /** The one home of the decision whether a write goes ahead, and the questions a lane set to Confirm waits on: what the card's routes read and answer. */
  approvals: Approvals;
  /** Calls `listener` on every harness job state change (`TurnEvents.job`); returns an unsubscribe handle. */
  onJob(listener: (job: JobView) => void): () => void;
  /** The application's write queue: what the routes that record something (an undo from the card) write through. */
  writes: App["writes"];
  /** The marks each turn carries apart from its run's status. */
  marks: TurnMarks;
  trace: TurnTrace;
  /** Each model call as a row of its own, and what each agent was handed (`usage.ts`): what a turn's use and the Usage page read. */
  calls: CallRows;
  /** Each turn's structured ledger, without any embedded trace (`ledger.ts`, 4.56). */
  ledger: TurnLedgerStore;
  /** The next-message gate (`next-message.ts`, 4.58 (d)): asks, waits, or stops owed work when a message arrives while work is owed. */
  nextMessage: NextMessageGate;
  /** Recorded improvised writes, non-blocking `asked` chip state, and player Accept / Mend / Strike actions (`improvise.ts`, 4.67). */
  improvised: ImprovisedStore;
  /** Building places further & Promise deliveries with active-turn place hold (`build-further.ts`, 4.70). */
  buildFurther: BuildFurtherService;
  lore: Lore;
  /** A chat's secrecy settings, as the turn's start records them and the lore's secrecy lane reads them. */
  secretSettings: SecretSettingsFor;
  /** The words of the secrecy marks in force for a chat (`.prompts/secret-marks.md`); undefined where the part is off. */
  secretMarks: (at: LoreScope) => Promise<LinesPart | undefined>;
  /** The lore index: what indexing runs wrote of each entry of a chat's lore, beside what the database holds. */
  loreIndex: LoreIndex;
  /** The notes agents write, which follow the turn. */
  notes: TreeNotes;
  /** The suggestions agents file of the tree's files. */
  suggestions: TreeSuggestions;
  /** The projection book of each chat's world, kept in step with the story (`lore.projection`). */
  projection: LoreProjection;
  /** The vectors of search by meaning (plan §9.4, §10.5), in the index file: what a prune of a living chat's derived rows drops (`dropChat`). */
  meaning: MeaningIndex;
  /** A world search's index of tokens in the index file: what a prune of a living chat's derived rows forgets (`forget`). */
  stateIndex: StateIndex;
  /** What RPE gives by each name an agent is given, at a scope as a run's would be joined (`givenViews`): the resolver the turn uses, for the Agents page. */
  given(scope: Scope, agent: AgentRef, refs: readonly string[], moment: AttachMoment): Promise<{ ref: string; text: string | null }[]>;
  /** A character's sources as Lumiverse holds them now, the cast's reader: what the Cast page marks each bound source by. */
  sources: SourceReader;
  /** A place's lore as it is bound and as Lumiverse holds it now, the places' reader: what a place shows as its sources and a base is drawn against. */
  placeSources: PlaceSourcesReader;
  /** The cast as a place's or a quest's record reads it at a turn of the chat (the head where none is named): every character's items and names. */
  castKnowledge(user: string, chat: string, turn: string | null): CastKnowledge;
  /** The chat's jobs as the cast reads them (`JobsOf`): what the Cast page and the press that starts a take-in count a job of a character's own agent by, as the cast's facts do. */
  castJobs: JobsOf;
  /** Old messages hidden in Lumiverse by RPE (plan 3.2.1 item 11): its record, the hide after a turn, Unhide all and the status, for the story's routes. */
  hide: HistoryHide;
  /** The Assistant's threads (`talk.ts`): opened and sent to, their ids and chats, what their tools changed, for the talk routes. */
  talks: Talks;
  /** His own jobs (`own-jobs.ts`): which jobs the Assistant's families reach. */
  ownJobs: OwnJobs;
  /** Whether the Assistant's families reach a run: a thread, or a job he started himself. */
  reaches(scope: RunScope): Promise<boolean>;
  /** The turns that stopped before they finished and can be gone on with. */
  halted: HaltedTurns;
  /** The first-message whole-file definition gate (`4.01-crossing.md` §2.6). */
  wholeFiles: WholeFileGate;
  /** RPH's resume, through RPE's one seam to it: what the jobs' routes go on with a job by. */
  resumes: ResumeSeam;
}

export function buildTurns(app: App, options: TurnsOptions): Turns {
  const owner = (): string | null => app.config.lumiverse.user;
  const clock = options.clock ?? MACHINE_CLOCK;
  const { store } = options;
  const chats = new TreeChats(app.db, app.writes, app.paths.files);
  // A chat is taken on by whatever names it first, by what Lumiverse says of it: its row in the store and its folders, by Lumiverse's own names.
  const { take, place } = chatTaker({ store, writes: app.writes, chats, reads: () => options.lumiverse()?.reads ?? null });
  const notes = new TreeNotes({ files: app.paths.files, db: app.db, writes: app.writes, chats });
  const suggestions = new TreeSuggestions({ db: app.db, writes: app.writes, now: () => clock.now(), limits: (user, chat) => chats.suggestionLimits(user, chat) });
  // The tool calls of the agents that play a character, as the trace hears them: each reads its own calls' kept answers.
  const characterCalls = new CharacterCalls();
  const runs = new Runs(app.db, app.writes);
  // A file written with a turn named is told on the chat's live socket, so the Live page shows the turn's folder as it is written.
  const files = servedFiles(
    owner,
    (user) =>
      treeFiles({
        files: app.paths.files,
        user,
        chats,
        place,
        // A grep's pattern runs on the worker pool, ended at `files.grepMs` even inside one line.
        workers: app.workers,
        // Read once, at RPE's start: the setting at the global level.
        hashStatesKept: globalConfig(app.paths.files, app.log).value(TREE_SETTING_DEFS.hashStates) as number,
        async turnFolder(scope) {
          const turn = scope.turn === undefined ? null : store.user(scope.user).turn(scope.turn);
          return turn === null || turn.chat !== scope.chat ? null : turnFolderName(turn.depth + 1, turn.id);
        },
        // Hide discarded off-path turn folders from agents' file tools without removing forensic files from disk.
        // Returns direct `turn_run` paths plus bare turn folder names so `TreeFiles` resolves all standing-session copies from its cached session/turn index with zero repeated `readdir` scans.
        unreachedTurns(scope) {
          const u = store.user(scope.user);
          if (u.chat(scope.chat) === null) return [];
          const reachable = new Set<string>(u.path(scope.chat).flatMap((e) => (e.turn === null ? [] : [e.turn])));
          if (scope.turn !== undefined) reachable.add(scope.turn);
          for (const live of runs.ofChat(scope.user, scope.chat)) reachable.add(live.turn);
          const rows = store.db
            .query<{ id: string; depth: number }, [string, string]>("SELECT id, depth FROM turn WHERE user = ? AND chat = ?")
            .all(scope.user, scope.chat);
          const offPathById = new Map<string, string>();
          const hidden = new Set<string>();
          for (const row of rows) {
            if (reachable.has(row.id)) continue;
            const folder = turnFolderName(row.depth + 1, row.id);
            offPathById.set(row.id, folder);
            hidden.add(folder);
          }
          if (offPathById.size === 0) return [];
          try {
            const runRows = app.db
              .query<{ session: string; turn: string }, [string, string]>("SELECT DISTINCT session, turn FROM turn_run WHERE user = ? AND chat = ?")
              .all(scope.user, scope.chat);
            for (const r of runRows) {
              const folder = offPathById.get(r.turn);
              if (folder !== undefined && r.session !== "") {
                hidden.add(`${SESSIONS_FOLDER}/${r.session}/${TURNS_FOLDER}/${folder}/`);
              }
            }
          } catch {
            // Ignore when turn_run is not populated yet.
          }
          return [...hidden];
        },
        // The character an agent plays, as the cast finds it by name along the chat's line: its own folder of the workspace is named by its id (item 10).
        async castCharacter(scope, plays) {
          return findCharacter(store.db, scope.user, chatLine(store.user(scope.user), scope.chat), plays)?.id ?? null;
        },
        // The ensemble group an agent (or its helper/reader) plays, resolved from the cast along the chat's line.
        async castGroup(scope, plays) {
          const turn = scope.turn !== undefined && store.user(scope.user).turn(scope.turn)?.chat === scope.chat ? scope.turn : null;
          return await store.afar(() => groupAt(store, scope.user, scope.chat, turn, plays)?.key ?? null);
        },
        characterCalls,
        carried: (user, loc) => carriedKeysFor(app.db, user, loc),
        writes: app.writes,
        now: () => clock.now(),
      }),
    (scope, path) => {
      if ("chat" in scope && scope.turn !== undefined) FOLDER_KIND.publish(app.live, scope.chat, { turn: scope.turn, path });
    },
  );
  // Each chat's PROMPT-MAP.md, laid out by the part `prompt-map-file` in force for the chat; switched off, none is written.
  const generated = new GeneratedFiles({ files: app.paths.files, chats });
  const prompts = turnPrompts(
    app.db,
    app.writes,
    () => clock.now(),
    async (user, chat, map, layout) => {
      const part = await loadGuidance(files, { user, chat, session: NO_SESSION }).part(PROMPT_MAP_FILE);
      if (part?.format !== "template") return;
      await generated.write(user, chat, PROMPT_MAP_FILENAME, `${part.render(promptMapFields(map, layout)).text.trim()}\n`);
    },
    app.log,
    (chat, layout, prompt) => options.lumiverse()?.hints?.named(chat, layout, prompt) ?? layout,
  );
  // Each model call's row, written from the trace's records as they pass (`usage.ts`).
  const calls = new CallRows(app.db, app.writes, app.log);
  // Each turn's structured ledger (4.56): message, outline, pieces, speech, reply parts, hours/spots, owed items, promises.
  const ledger = new TurnLedgerStore({
    db: app.db,
    writes: app.writes,
    store,
    runs,
    files,
    windows: () => harness.windows,
    live: () => harness.live,
    now: () => clock.now(),
    log: app.log,
    changed: (chat) => app.live.publish(chat, { kind: "state", data: {} }),
    onObjectionRevise: async ({ user, chat, turn, objection }) => {
      try {
        const defs = await harness.definitions.list({ user, chat, session: NO_SESSION }).catch(() => []);
        const target = defs.some((d) => !d.off && d.name === "co-writer")
          ? "@co-writer"
          : defs.some((d) => !d.off && d.name === "author-assistant")
            ? "@author-assistant"
            : null;
        if (target === null) return;
        await harness.live.tell(
          user,
          chat,
          target,
          `Revision requested (${objection.who}, turn ${turn}): ${objection.who} says that what was told of them is not what they would have done: ${objection.words}`,
          { wake: true },
        );
      } catch (error) {
        app.log.warn("Could not notify Co-writer of requested objection revision.", { chat, turn, error: error instanceof Error ? error.message : String(error) });
      }
    },
  });
  // The next-message gate (4.58 (d)): asks, waits, or stops active owed work at next request when a message arrives while work is owed.
  const nextMessage = new NextMessageGate({
    ledger,
    store,
    writes: app.writes,
    clock,
    log: app.log,
    jobs: () => harness.jobs,
    live: () => harness.live,
    changed: (chat) => app.live.publish(chat, { kind: "state", data: {} }),
    saveSetting: async (user, chat, value) => {
      const folders = await place(user, chat);
      await writeSetting(
        {
          settings: app.settings,
          levels: async () => levelFiles({ files: app.paths.files, character: folders.character, chat: folders.chat }),
        },
        { level: "chat", chat, key: "turn.onNextMessage", value },
      );
    },
  });
  // Recorded improvised writes, `asked` chip state, and player Accept / Mend / Strike actions (`4.67`).
  const improvised = new ImprovisedStore({
    db: app.db,
    store,
    writes: app.writes,
    clock,
    changed: (chat) => app.live.publish(chat, { kind: "state", data: {} }),
  });
  const requests = new Requests(app.db, app.writes, (chat, waiting) => REQUESTS_KIND.publish(app.live, chat, { waiting }));
  const marks = new TurnMarks(app.db, app.writes);
  const since = new SinceKept(app.db);
  // Old messages hidden in Lumiverse past his `history.hide` threshold (off as shipped), through the door's `bulk-hide` as him.
  const hide = new HistoryHide({
    db: app.db,
    writes: app.writes,
    now: () => clock.now(),
    log: app.log,
    live: app.live,
    door: () => {
      const parts = options.lumiverse();
      const setHidden = parts?.hide?.setHidden;
      if (parts === null || setHidden === undefined) return null;
      const { reads } = parts;
      return {
        path: async (chat, fresh) => {
          if (fresh) reads.dropChat(chat);
          return (await reads.path(chat))?.map((s) => ({ id: s.id, hidden: s.hidden, user: s.role === "user" })) ?? null;
        },
        // Read anew each time (before each batch too): an anchor he set a moment ago must be seen.
        anchor: async (chat) => {
          reads.dropChat(chat);
          const anchor = (await reads.chat(chat))?.metadata.context_history_anchor_message_id;
          return typeof anchor === "string" && anchor !== "" ? anchor : null;
        },
        texts: async (chat, count) => (await reads.messages(chat, { from: 0, to: count })).map((m) => m.text),
        setHidden,
      };
    },
    settings: async (user, chat) => {
      const s = await turnSettings(files, { user, chat, session: NO_SESSION }, app.log);
      return { hide: s.hide, charsPerToken: s.charsPerToken };
    },
    covered: (user, chat) => (store.user(user).chat(chat) === null ? new Set() : storyCoverage({ store, user, chat, turn: null }).covered),
    // A turn of the chat going on as far as RPE can know it (a run, an intake, a generation Lumiverse told begun), and an edit of his
    // heard that no turn has been told yet: the hide waits for both.
    running: (user, chat) => lane.busy(user, chat),
    paused: (user, chat) => store.user(user).editsHeard(chat),
  });
  // `web_search` over the provider he sets on the Connections page; off until he sets one. Where none is set the tool only answers so, and nothing leaves the machine, so no question is put to him for it.
  const web = webSearcher({ secrets: app.secrets, config: () => globalConfig(app.paths.files, app.log) });
  // His own jobs, which the Assistant's families reach as a thread (`own-jobs.ts`); a run they reach is a thread or one of these.
  // Its look for a job RPE was not told of reads the records RPH keeps in RPE's store (`durable.jobs`), never RPH's jobs, which wait while
  // RPH finds the jobs a restart cut off, and build such a job's tools as they find it.
  const ownJobs = new OwnJobs({ db: app.db, writes: app.writes, log: app.log, now: () => clock.now(), jobs: () => durable.jobs });
  const reaches = async (scope: RunScope): Promise<boolean> => isTalk(scope) || (await ownJobs.reaches(scope));
  // A question a job of his waits on is told to the pages that follow his jobs, by the job's row, so the job's page reads it again.
  const jobAsked = (user: string, job: string): void => {
    void harness.jobs.get(user, job).then(
      (view) => {
        if (view !== undefined) JOB_KIND.publish(app.live, LIVE_JOBS, { job: jobRowOf(view, globalConfig(app.paths.files, app.log)) });
      },
      (error: unknown) => app.log.warn("A job's question could not be told to its page.", { job, error: error instanceof Error ? error.message : String(error) }),
    );
  };
  const approvals = new Approvals({
    db: app.db, writes: app.writes, files, log: app.log, now: () => clock.now(),
    idle: async (scope, tool) => tool === "web_search" && !(await web.enabled(scope)),
    ownJob: (scope) => ownJobs.reaches(scope), jobAsked,
    changed: (chat, turn) => {
      if (turn === null) app.live.publish(chat, { kind: "state", data: {} });
    },
  });
  // Search by meaning (plan §9.4, §10.5): one vector per lore entry, chat message, state thing and story item in the index file, made on
  // his embedding connection through the model layer; with none set, nothing is embedded and every search is by words alone.
  const meaning = new MeaningIndex({ index: app.index, embed: (user, texts) => harness.models.embed(user, texts) });
  // The lore may not reach the cast: a character's agent named by the cast's id is found in the world by the cast's name for it.
  const worlds = storeWorlds(store, (user, chat, said) => findCharacter(store.db, user, chatLine(store.user(user), chat), said)?.name ?? null);
  // What is made once for every chat takes its limits from the global level's settings, read once.
  const global = globalConfig(app.paths.files, app.log);
  const { readTimeoutSeconds, readBytes, readSources } = app.config.workers;
  const reads = {
    store, owner, workers: app.workers, files, settings: global.numbers(STORE_SETTING_DEFS), stopping: app.builds.stopping,
    timeoutMs: readTimeoutSeconds === null ? null : readTimeoutSeconds * 1000, readBytes, readSources,
  };
  // A world search's index of tokens in the index file (`store/search.ts`), following each chat's head as the store's writes change it.
  const stateIndex = new StateIndex({ store, index: app.index, log: (message) => app.log.warn(message), ...global.numbers(STATE_SEARCH_SETTING_DEFS) });
  store.onWrite((user, chats) => stateIndex.notify(user, chats));
  // A character's memories found by the words of a cue through the same index file (`cast/search.ts`), fed as they are searched.
  const memorySearch = new MemorySearch(app.index);
  // The lore's settings and lines are its chat's levels, read at no turn: a lore call that names a turn never carries it under a session it did not play in.
  const chatLevels = (at: LoreScope): Scope => ({ user: at.user, chat: at.chat, session: NO_SESSION });
  // The lore's settings for a chat, read once for the lore, its index and the secrecy a turn starts with.
  const config = async (at: LoreScope) => readConfig(await portTexts(files, chatLevels(at)), app.log, LORE_SETTINGS);
  const loreSettings = loreSettingsFor(config);
  const secretSettings = secretSettingsFor(config);
  // The lore-answers lines in force for the chat word the secrets in an entry's text when an agent reads it.
  // A library past `lore.workerCatalogueAt` entries has its catalogue made on a worker thread (`workers/tasks.ts`).
  // A lore search adds what is nearest in meaning where he has an embedding connection: each entry of the chat's catalogue its own vector,
  // its title and readable text embedded again when its revision changes.
  // The ids the lore shows a secret by (`e-112#2`, `w-31`) are the numbers of its entries: the cast reads them with the lore's own resolver.
  const entryNumbers = new EntryNumbers(app.db, app.writes);
  const secretFacts = secretIds({ numbers: entryNumbers, books: options.books });
  const lore = new Lore({
    books: options.books,
    worlds,
    turns: prompts.lore,
    numbers: entryNumbers,
    settingsFor: loreSettings,
    lines: (at) => loreLines(loadGuidance(files, chatLevels(at))),
    away: (input) => app.workers.run("catalogue", input),
    meaning: {
      find: (at, text, limit, catalogue) =>
        meaning.nearest(at.user, at.chat, "lore", text, limit, async () => (await (catalogue ? catalogue() : lore.catalog(at))).map((e) => ({ id: e.id, revision: hashJson([e.revision, e.title, e.text]), text: `${e.title}\n${e.text}` }))),
    },
  });
  // RPH's small durable state, which also keeps an indexing job's plan with the job (plan 3.2 §7.5).
  const durable = kvStore(app.db, app.writes);
  // The index's readable file is written at the top of the chat's folder, worded by the lore's lines in force for the chat.
  const loreIndex = new LoreIndex({
    lore,
    db: app.db,
    writes: app.writes,
    path: storePath(store),
    settings: global.numbers(LORE_INDEX_SETTING_DEFS),
    file: {
      folder: (user, chat) => {
        const folders = chats.folders(user, chat);
        return folders === null ? null : join(app.paths.files, CHATS_FOLDER, folders.character, folders.chat);
      },
      lines: (at) => loreLines(loadGuidance(files, chatLevels(at))),
    },
    now: () => clock.now(),
    // His own index entry heading the index's file (`lore.index.entry`), read for the chat at each write.
    settingsFor: loreSettings,
    log: app.log,
    // A batch handed to a job is held for it while the job may still write it.
    jobRunning: async (user, job) => {
      const view = await harness.jobs.get(user, job);
      return view !== undefined && ["queued", "held", "running", "asking"].includes(view.state);
    },
    plans: durable,
  });
  // The projection book: the world's entries written to a book of his, after a run's reply and at every change of the path, when the
  // chat's `lore.projection` is on; with it off, a book made while it was on is taken away.
  const projection = new LoreProjection({
    db: app.db,
    writes: app.writes,
    lore,
    path: storePath(store),
    books: options.projectionBooks,
    enabled: async (user, chat) => (await loreSettings({ user, chat })).projection,
    made: madeOf({ store, lore }),
    lines: (at) => loreLines(loadGuidance(files, chatLevels(at))),
    now: () => clock.now(),
  });
  const overlay = overlayCheck(worlds);
  const facts = new FactsRegistry();
  facts.add(
    turnFacts(store, {
      runs: (user, turn) => runs.ofTurn(user, turn),
      stopped: (user, turn) => lane.stoppedAt(user, turn),
      story: async (scope) => {
        const s = await turnSettings(files, scope, app.log);
        return { from: s.storyFrom, newest: s.storyNewest, askAtOutline: s.askAtOutline };
      },
      // What the trace told of the run going on, the moment each rule fired, and the firings kept once its agent went on.
      told: (user, turn, since) => new Set([...(runs.running(user, turn)?.told ?? []), ...toldRows(app.db, user, "rule", { turn }).flatMap((r) => (r.at >= since && r.body.fact !== undefined ? [r.body.fact.name] : []))]),
      // As kept, less what the run going on has acted on already (its write of it may not have landed yet).
      unanswered: (user, turn) => {
        const acted = runs.running(user, turn)?.acted;
        return requests.unanswered(user, turn).flatMap((r) => ("what" in r.asked && r.asked.action !== null && acted?.has(r.asked.action.toLowerCase()) !== true ? [{ what: r.asked.what, on: r.asked.on, action: r.asked.action }] : []));
      },
      untoldOwed: (user, chat, turn) => ledger.untoldOwedLanes(user, chat, turn),
      improvise: async (scope) => (await turnSettings(files, scope, app.log)).improvise,
      raisedWaiting: (user, chat, turn) => ledger.raisedWaiting(user, chat, turn),
    }),
  );
  facts.add(loreIndex.facts());
  // The story's counts work out the history window as the prompt's is cut, on the chat's own settings, hidden messages read as they let agents read them.
  facts.add(storyFacts({ store, history: async (scope) => ({ ...(await turnSettings(files, scope, app.log)), rpeHidden: hide.rpeHidden(scope.user, scope.chat) }), settings: global.numbers(STORY_FACT_SETTING_DEFS) }));
  // A press of an action the turn was told is answered the moment an `act` of that action ends in it.
  const trace = turnTrace({ live: app.live, files, characters: characterCalls, runs: new RunTimes(runs, (user, turn, actions) => void app.writes.run((db) => requests.answer(db, user, turn, actions), "keeping the presses a turn acted on").catch((error: unknown) => app.log.error("The presses a turn acted on could not be kept.", { turn, error: error instanceof Error ? error.message : String(error) }))), calls, ledger, ...(options.seat === false ? { durable: false } : {}), log: app.log });
  app.kept.add("Turn runs going on", () => ({ count: runs.going }));
  app.kept.add("Turn folders the trace is writing to", () => ({ count: trace.held().folders }));
  app.kept.add("Trace records not yet written", () => ({ count: trace.held().writes }));
  app.kept.add("Runs whose model calls are being counted", () => ({ count: calls.held().runs }));
  app.kept.add("Rows of model calls not yet written", () => ({ count: calls.held().writes }));
  // The chat port's reads of Lumiverse; one that cannot be made fails in the words of the turn-errors part in force for the chat.
  const chatNow = async (scope: Scope): Promise<ChatReads> => {
    const parts = options.lumiverse();
    if (parts === null) throw new Error(await turnErrorWords(files, scope, "no_lumiverse_chat"));
    return parts.chat;
  };
  // Lumiverse's memory (its entities and arcs), the chat's summaries and its databanks, as stores `archive_search` finds and reads (§6.8).
  const storesNow = async (scope: Scope): Promise<StoresPort> => {
    const parts = options.lumiverse();
    if (parts === null) throw new Error(await turnErrorWords(files, scope, "no_lumiverse_chat"));
    return parts.stores;
  };
  const sources = liveSources(() => options.lumiverse(), lore, files);
  // A place's bound entries in force (the lore's bindings to `place:<id>`), and each entry as the lore reads it now, by the revision `liveSources` gives it.
  // The entries bound in force to a record by its full ref (`place:<id>`, `quest:<id>`).
  const recordBindings = (user: string, record: string) => [...storedBindings(app.db, user)].flatMap(([entry, rows]) => bindingsInForce(rows).filter((r) => r.record === record).map((r) => ({ entry, aspect: r.aspect, by: r.by })));
  const placeSources: PlaceSourcesReader = {
    bindings: (user, place) => recordBindings(user, `place:${place}`),
    recordBindings,
    entry: async (scope, entry) => {
      const [e] = await lore.read({ user: scope.user, chat: scope.chat }, [entry]);
      return e === undefined ? null : { title: e.title, revision: e.revision ?? hashJson([e.title, e.keys, e.text]) };
    },
  };
  // The cast as a place's or a quest's record reads it at a point of the path: every item of every character's record along the chat's
  // line at the turn (the head where none is named), and each character's name.
  const castKnowledge = (user: string, chat: string, turn: string | null): CastKnowledge => {
    const u = store.user(user);
    const chars = charactersOf(store.db, user, chatLine(u, chat));
    return { items: CastRecord.read(store, user, castAt(u, chat, turn)).items.values(), nameOf: (id) => chars.find((c) => c.id === id)?.name };
  };
  // Who holds a quest's secret: the cast's items at the turn, each holder by the character's name.
  const questHolders = (user: string, chat: string, turn: string | null, quest: string) => {
    const known = castKnowledge(user, chat, turn);
    return holdersOf(known.items, (id) => known.nameOf(id), quest);
  };
  // The chat's jobs as the cast reads them (`JobsOf`): those not ended, every one; and those done, ended since `since`. What a job of a
  // character's own agent has in hand is counted by them alike in the cast's facts, on the Cast page and by the press that starts a take-in.
  const castJobs: JobsOf = async ({ user, chat }, since) => {
    const out: JobView[] = [];
    for (const states of [["queued", "held", "running", "asking"], ["done"]] satisfies JobState[][]) {
      if (states[0] === "done" && since === Number.POSITIVE_INFINITY) continue;
      let cursor: string | undefined;
      do {
        const page = await harness.jobs.list({ user, chat, states, ...(cursor !== undefined ? { cursor } : {}) });
        out.push(...page.jobs.filter((j) => states[0] !== "done" || (j.ended ?? 0) >= since));
        cursor = page.next;
      } while (cursor !== undefined);
    }
    // An ensemble's job plays a group, never the person its key would name: it is no character's job, and is its group's, for the
    // members its brief names (`groupJobMembers`), among the group's members as the cast stands at the chat's head.
    const any = out.some((j) => playsGroup({ definition: j.agent }));
    const groups = any ? castHere(store, user, chat, null) : null;
    const byKey = groups === null ? new Map<string, Group>() : groupsOn(groups.record, groups.characters);
    const membersOf = any ? await groupJobReader(files, { user, chat, session: NO_SESSION }) : null;
    return out.map((j): JobRead => {
      const plays: string | null = j.plays ?? null;
      if (!playsGroup({ definition: j.agent })) return { id: j.id, plays, ...(j.for !== undefined ? { for: j.for } : {}), state: j.state, started: j.started, ended: j.ended ?? null, turn: j.scope.turn ?? null };
      const group = plays === null ? undefined : byKey.get(groupKey(plays));
      const members = group === undefined || membersOf === null ? [] : membersOf(group, j);
      return { id: j.id, plays: null, ...(plays !== null ? { group: plays } : {}), ...(members.length > 0 ? { members: members.map((m) => m.character.id) } : {}), ...(j.for !== undefined ? { for: j.for } : {}), state: j.state, started: j.started, ended: j.ended ?? null, turn: j.scope.turn ?? null };
    });
  };
  // Who was on stage at each turn the cast counts, and how that was read (R-56, `countedOn`): the open scene's own list of who is in it; with none recorded, who the state places where the owner's character stands; with neither, nobody. With the place and the story's time there.
  // The scene each turn was played in, and those closed at the reading, from the story record. Whether his own character has a mind is his setting for the chat (`cast.playerMind`), read at each use; the cast's settings are the chat's.
  // The facts are read inside a turn, which nothing could wait in for a worker thread: these reads wait for one themselves, a long fold of a state they read run there (`Store.afar`), each made again going on from the turn it stopped at.
  facts.add(
    castFacts({
      store,
      sources,
      onStage: async ({ user, chat }, turns) => {
        const read = new Map<string, Stage>();
        await store.afar(() => stagesAt(store, user, chat, turns, read));
        return new Map([...read].map(([turn, stage]) => [turn, countedOn(stage)]));
      },
      scenes: ({ user, chat }, turns, at) => {
        const of = new Map<string, SceneRef | null>();
        return store.afar(() => ({ of: scenesOf(store, user, chat, turns, of), closed: closedScenesAt(store, user, chat, at) }));
      },
      closedIn: ({ user, chat }, turn) => store.afar(() => scenesClosedIn(store, user, chat, turn)),
      priorPieceInScene: ({ user, turns, agent }) => ledger.hasPriorPieceInTurns(user, turns, agent),
      jobs: castJobs,
      playerMind: async (scope) => playerMindOf(readConfig(await portTexts(files, scope), app.log, [CAST_UNDERSTUDY, CAST_PLAYER_MIND])),
      settings: async (scope) => (await turnSettings(files, scope, app.log)).cast,
      tokens: async (scope) => tokenCount((await turnSettings(files, scope, app.log)).charsPerToken),
    }),
  );
  // What time brings due over the store's states: listed by the world state's due section and by an answer that lets time pass.
  const due = timeDue(store);
  /** Keeps the values each line a tool's call said was filled with as its answers part's last use in the chat, over the use before, where the Prompts preview reads them. */
  const lastUse: LastUseKeeper = async (scope, part, lines) => {
    const last = (await harness.parts.lastFields(scope, "prompt", part)) ?? {};
    await harness.parts.keep(scope, "prompt", part, { ...last, ...lines });
  };
  // What the Assistant's families reach (`src/assistant/kit.ts`): the app, this lane once it is built, what the other areas give them,
  // and a chat's name in Lumiverse. Read when a talk's tool is called, after the lane is made.
  let built: Turns | null = null;
  const assistant: AssistantDeps = {
    app,
    turns: () => {
      if (built === null) throw new Error("The turn lane is not built yet: an Assistant tool was called while RPE was starting.");
      return built;
    },
    services: app.hooks.assistant,
    chatName: async (chat) => (await options.lumiverse()?.reads.chat(chat))?.name ?? null,
  };
  // Four-source look before making (`4.01-means.md` §4.2, task 4.66 (a)): world, caller-visible lore, story record, and chat history.
  const nearLook = createNearLook({
    store,
    loreIndex,
    lorePorts: {
      read: (s, ids, who) => lorePorts.read(s, ids, who),
      search: (s, q, who) => lorePorts.search(s, q, who),
    },
    chatSearch: async (s, q) => (await chatNow(s)).search(s, q),
    personPlayed: (at, plays) => lore.personPlayedOffThread(at, plays),
  });
  // Promise delivery and building-further service with active-turn place hold (task 4.70).
  const buildFurther = new BuildFurtherService({
    db: app.db,
    writes: app.writes,
    store,
    runs,
    ledger,
    files,
    harness: () => harness,
    ownJobs,
    due,
    nearLook,
    now: () => clock.now(),
    log: app.log,
  });
  // The chat's own tool areas, each with the specs it registers: `hostTools` makes their tools for a chat, `known` names them all.
  type ChatToolsAt = { scope: Scope; texts: ReturnType<typeof guidanceTexts>; wording: Awaited<ReturnType<typeof mapWording>>; settings: Awaited<ReturnType<typeof turnSettings>>; tokens: ReturnType<typeof tokenCount>; receipts: { receipts?: ReturnType<typeof receiptKeeper> }; asked: { approvals?: NonNullable<Environment["approvals"]> } };
  const chatAreas: readonly { specs: readonly { name: string }[]; make: (at: ChatToolsAt) => Promise<HostTool[]> }[] = [
    {
      specs: ENGINE_TOOLS,
      make: ({ scope, texts, wording, settings, tokens, receipts, asked }) =>
        engineTools({
          reads: { ...reads, scope: () => joined(scope) },
          sourceEntries: (at, ids, who, brief, signal) => lorePorts.inRead(at, ids, who, brief, signal, "sources"),
          store: store.user(scope.user),
          offThread: <T>(read: () => T) => store.afar(read),
          env: store.envOf(scope.user),
          writes: app.writes,
          files: texts,
          person: (at, plays) => findCharacter(store.db, at.user, chatLine(store.user(at.user), at.chat), plays)?.person ?? null,
          search: indexedSearch(stateIndex, { user: scope.user, chat: scope.chat }),
          grid: gridMoves(wording.lines, settings.map),
          map: mapView(wording, settings.map),
          mapSettings: settings.map,
          due,
          dueAhead: settings.worldState.dueAhead,
          worldState: settings.worldState,
          settings: settings.engine,
          places: settings.places,
          quests: settings.quests,
          placeSources,
          questHolders,
          lastUse,
          tokens,
          now: () => clock.now(),
          isSharedWindow: async (s, name) => (await harness.windows.read(s, name).catch(() => undefined)) !== undefined,
          beatHour: (s, beat) => ledger.beatHour(s.user, s.chat, s.session, s.turn, beat),
          recordBeatHour: (user, turn, beat, hour) => ledger.setBeatHour(user, turn, beat, hour),
          recordTableBeat: (user, turn, table, beat) => ledger.setTableBeat(user, turn, table, beat),
          spotOf: (user, turn, key) => ledger.spotOf(user, turn, key),
          recordSpot: (user, turn, kind, key, spot, beat) => ledger.setSpot(user, turn, kind, key, spot, beat ?? null),
          begunDeliveries: (user, chat) => ledger.begunDeliveriesOfChat(user, chat),
          finishBegunDelivery: async (user, chat, ref) => {
            await ledger.clearDeliveryBegun(user, chat, ref);
            await ledger.clearDeliveryFailure(user, chat, ref);
          },
          recordFriction: ({ user, turn, surface, needed, instead, by, at }) =>
            ledger.recordFriction(user, turn, { surface, needed, instead, by, at }),
          isBuildFurther: ({ user, job }) => buildFurther.isBuildFurtherJob(user, job),
          isOffstage: async ({ user, turn, job, agent }) => {
            if (ledger.isOffstagePiece(user, turn, agent)) return true;
            if (job !== undefined) {
              const j = await harness.jobs.get(user, job).catch(() => undefined);
              if (j?.for === "offscreen" || j?.for === "offstage") return true;
            }
            return false;
          },
          presses: (user, turn) => requests.pressesTold(user, turn).flatMap((r) => ("what" in r.asked ? [{ action: r.asked.action, values: r.asked.values }] : [])),
          nearLook,
          improvise: { boxes: settings.improvise, record: (item) => improvised.record(item) },
          recordOverwrittenLater: (user, turn, entry) => ledger.recordOverwrittenLater(user, turn, entry),
          ...receipts,
          ...(options.carried !== undefined ? { carried: options.carried } : {}),
          ...(options.worlds !== undefined ? { worlds: options.worlds } : {}),
          ...asked,
        }),
    },
    {
      specs: CAST_TOOLS,
      // The cast counts sizes as the chat does, and reads by scene what the story record says of each turn (plan 3.2 §6.4): both are the turn's to hand it. Its near matches are offered as the engine's are, by the chat's settings.
      make: ({ texts, settings, tokens, receipts, asked }) =>
        castTools({
          store,
          writes: app.writes,
          files: texts,
          sources,
          books: bookTexts(options.books),
          secretFact: (user, shown) => secretFacts.secretFactOf(user, shown),
          secretShown: (user, fact, world) => secretFacts.shownSecretId(user, fact, world),
          search: memorySearch,
          now: () => clock.now(),
          settings: settings.cast,
          start: settings.castStart,
          jobs: castJobs,
          near: settings.engine,
          mapSettings: settings.map,
          tokens,
          scenes: ({ user, chat }, at, turns) => scenesAcross(store, user, chat, at, turns),
          lastUse,
          nearLook,
          improvise: { boxes: settings.improvise, record: (item) => improvised.record(item) },
          windows: {
            read: (s, name) => harness.windows.read(s, name),
            playSession: (s) => {
              const run = s.turn === undefined ? null : runs.reply(s.user, s.turn);
              if (run === null || run.chat !== s.chat || run.released === null || run.session === CARRIED_SESSION) return null;
              const told = run.saved !== null ? /\S/.test(run.saved) : /\S/.test(run.reply) || /\S/.test(run.base);
              return told ? run.session : null;
            },
            playWindows: (s) => (s.turn === undefined ? Promise.resolve([]) : ledger.playWindowNames(s.user, s.chat, s.session, s.turn)),
          },
          ledger: {
            recordLanded: (db, user, turn, entry) => ledger.recordLanded(db, user, turn, entry),
            closeLanded: (db, user, chat, people, targetTurn, closer) => ledger.closeLanded(db, user, chat, people, targetTurn, closer),
            recordOverwrittenLater: (user, turn, entry) => ledger.recordOverwrittenLater(user, turn, entry),
            tableBeat: (user, turn, table) => ledger.tableBeat(user, turn, table),
          },
          ...receipts,
          ...asked,
        }),
    },
    {
      specs: STORY_TOOLS,
      make: ({ texts, settings, tokens, receipts }) =>
        storyTools({
          store,
          writes: app.writes,
          files: texts,
          overlay,
          settings: settings.story,
          lastUse,
          tokens,
          nearLook,
          improvise: { boxes: settings.improvise, record: (item) => improvised.record(item) },
          recordOverwrittenLater: (user, turn, entry) => ledger.recordOverwrittenLater(user, turn, entry),
          ...receipts,
        }),
    },
    { specs: LORE_TOOLS, make: ({ scope }) => loreTools({ index: loreIndex, guidance: loadGuidance(files, scope), log: app.log }) },
    { specs: REVISE_TOOLS, make: ({ scope, settings }) => reviseTools({ store, writes: app.writes, guidance: loadGuidance(files, scope), lead: settings.lead }) },
    { specs: PLAY_CARRY_TOOLS, make: ({ texts }) => playCarryTools({ store, writes: app.writes, runs, ledger, files: texts, treeFiles: files, windows: () => harness.windows, sessions: () => harness.sessions }) },
  ];
  /**
   * The host's tools for a scope: one list for its session (the contract's `ToolsPort`), every family's in it, each on the chat's own
   * settings. The engine's are given squares on a map for the operations that name one, and the map that `world_query` shows, both
   * worded by the map's lines in force, and what time brings due; the story's `overlay` operation writes the lore's overlays. Where his
   * `tools.receiptTokens` is a size, the tools that write answer with receipts and keep each whole answer in the call's turn folder
   * (plan §5.2); at none they are given no keeper, and answer whole.
   */
  const hostTools = async (scope: Scope): Promise<HostTool[]> => {
    const texts = guidanceTexts(files, scope, app.log);
    const asked = env.approvals === undefined ? {} : { approvals: env.approvals };
    const [wording, settings] = await Promise.all([mapWording(texts), turnSettings(files, scope, app.log)]);
    const receipts = settings.receiptTokens === null ? {} : { receipts: receiptKeeper(files, settings.receiptTokens * settings.charsPerToken, app.log) };
    // What an answer counts sizes by (plan 3.2 §7.1): the chat's characters to a token, as every budget of the turn is counted.
    const tokens = tokenCount(settings.charsPerToken);
    const at: ChatToolsAt = { scope, texts, wording, settings, tokens, receipts, asked };
    return (await Promise.all(chatAreas.map((area) => area.make(at)))).flat();
  };
  /**
   * The one place a joined turn is resolved (R-192 (f)): a scope that names a continue's held turn, joined to the turn Lumiverse's end
   * decided it extended, names that turn, for every port and host tool that reads or writes the state at a turn: the host's tools at
   * each call, the facts, the lore's reads, the views given by name and what RPH tells of the turn's work. A job the continue started,
   * still running, so writes on the turn it extended. The held turn's own folder, its prompt, its trace, the lore that activated for
   * its prompt and its intent record stay its own: they are its run's.
   */
  const joined = <S extends RunScope>(scope: S): S => {
    if (scope.turn === undefined) return scope;
    const turns = store.user(scope.user);
    const into = turns.turn(scope.turn) === null ? null : turns.joinedTo(scope.turn);
    return into === null ? scope : { ...scope, turn: into };
  };
  // An ensemble's reader reads the lore as its members together (plan 3.2.2 §2.1.6), at the reading it is at: never as whom its `plays` would name as a character.
  // Any writer of the telling (`narrator`, a `write_reply`/`for: part` writer, a direct-reply lead, or a trusted `cast.line` person) is bound by `secrets.narrator.knowledge` and `secrets.narrator.secrets` (patch 4.01 task 4.59 (f)).
  const lorePorts = lorePort(
    lore,
    loreIndex,
    async (scope, reader, signal) => {
      if (!playsGroup(reader)) return null;
      const group = reader.plays === undefined ? null : await store.afar(() => groupAt(store, scope.user, scope.chat, scope.turn ?? null, reader.plays!, reader.job ?? null));
      signal?.throwIfAborted();
      return (group?.members ?? []).map((m) => ({ id: m.character.id, name: m.character.name }));
    },
    async (scope, reader, signal) => {
      const at = { user: scope.user, chat: scope.chat, ...(scope.turn !== undefined ? { turn: scope.turn } : {}) };
      const world = await lore.worldAtOffThread(at);
      signal?.throwIfAborted();
      const { narrator } = await secretSettings({ user: scope.user, chat: scope.chat, world: world?.world ?? null });
      signal?.throwIfAborted();
      if (!leavesOutSecrets(narrator)) return null;
      if (reader.definition === "narrator" || reader.key === "narrator") return narrator;
      if (ledger.isTellingWriter(scope.user, scope.turn, reader)) return narrator;
      const settings = await turnSettings(files, scope, app.log).catch(() => null);
      signal?.throwIfAborted();
      if (reader.plays !== undefined && !playsGroup(reader) && settings?.cast.line === true) {
        const u = store.user(scope.user);
        const chats = u.chat(scope.chat) !== null ? chatLine(u, scope.chat) : [scope.chat];
        const char = findCharacter(store.db, scope.user, chats, reader.plays);
        if (char !== null && sheetSettings(store.db, scope.user, chats, char.id).line === true) return narrator;
      }
      const isLead = reader.definition === "author" || (settings?.lead !== null && settings?.lead === reader.definition);
      if (isLead) {
        const defs = await harness.definitions.list(scope).catch(() => []);
        const leadDef = defs.find((d) => d.name === reader.definition);
        if (leadDef?.writer === undefined) return narrator;
      }
      return null;
    },
    reads,
    (user, brief, signal) => {
      const source = options.lumiverse()?.reads;
      const mounted = () => user === owner() && source === options.lumiverse()?.reads;
      if (!mounted()) throw new ReadRefused("stale");
      const snapshot = source?.bookFile?.(user);
      if (snapshot) return { file: snapshot.file, current: () => mounted() && snapshot.current() };
      return source?.httpBooks?.(user, brief, app.workers, signal, mounted) ?? null;
    },
  );
  // A continued turn can be joined again while a read is pending. Fence both the
  // original request and the joined target (the latter also has the worker snapshot).
  const joinedLore = async <T>(scope: Scope, signal: AbortSignal | undefined, read: (at: Scope) => Promise<T>) => {
    signal?.throwIfAborted();
    if (scope.user !== owner()) throw new ReadRefused("stale");
    const at = joined(scope);
    const mark = (target: Scope) => {
      const generation = target.turn === undefined ? null : store.db.query(
        "SELECT speaker, persona FROM turn_prompt WHERE user = ? AND chat = ? AND turn = ?",
      ).get(target.user, target.chat, target.turn);
      return JSON.stringify([readMark(store, target, {}), generation]);
    };
    const before = mark(scope);
    const target = at === scope ? before : mark(at);
    const result = await read(at);
    signal?.throwIfAborted();
    if (scope.user !== owner() || before !== mark(scope) || (at !== scope && target !== mark(at)) || joined(scope).turn !== at.turn) throw new ReadRefused("stale");
    return result;
  };
  // The Assistant's threads: their ids and chats, what their tools changed, and `talk:gate`, which tells a thread from a job of his.
  const talks: Talks = new Talks({ db: app.db, writes: app.writes, store, files, live: app.live, log: app.log,
    now: () => clock.now(), harness: () => harness, place, authority: () => authority?.lane,
    recent: !options.authority && options.seat !== false ? new RecentTalks(app) : undefined });
  // A job's end is told through `events.job`, which records it; the lane, made below, brings the sessions of its turn up to date. Each
  // change of a job's state is told to every page that follows his jobs, by the job's row, its brief cut as the shared levels say now: a
  // page that has the job open reads it whole by its id. What tools an agent's definition holds is RPH's reading of the definition in
  // force at the scope, the one the Agents page lists. A view given by name is a host's first, then the threads' (`talk:gate`, and a
  // chat's view in a run of no chat, which no host gives).
  const starts = new TurnStartStore();
  const views = async (scope: RunScope, agent: AgentRef, ref: string, moment?: AttachMoment): Promise<string | null> => (await options.views?.(scope, agent, ref, moment)) ?? (await talks.view(scope, ref)) ?? null;
  const jobListeners = new Set<(job: JobView) => void>();
  const eventsDeps: EventsDeps = {
    db: app.db,
    writes: app.writes,
    store,
    runs,
    // The item the Assistant trying a stopped turn first is given (`try-first.ts`), as RPH keeps the turn now.
    haltedItem: async (scope, turn) => (scope.chat === undefined ? null : await haltedView(haltedDeps, scope, (await lane.halted(scope.user, scope.chat, turn))[0])),
    files,
    sources,
    search: memorySearch,
    loreIndex,
    notes,
    suggestions,
    tools: async (scope, definition) => (await harness.definitions.list(scope)).find((d) => d.name === definition)?.tools ?? [],
    proposals: options.proposals,
    due,
    views,
    now: () => clock.now(),
    jobEnded: (user, chat, turn) => lane.sessionsAfter(user, chat, turn),
    jobTold: (job) => JOB_KIND.publish(app.live, LIVE_JOBS, { job: jobRowOf(job, globalConfig(app.paths.files, app.log)) }),
    job: async (user, id) => {
      const job = await harness.jobs.get(user, id);
      return job === undefined ? null : { brief: job.brief, ...(job.for !== undefined ? { for: job.for } : {}) };
    },
    kept: (user, chat, turn) => prompts.keptAt(user, chat, turn),
    notePartBeats: (user, turn, part, beats) => ledger.notePartBeats(user, turn, part, beats),
    noteTellingWriter: (user, turn, agent) => ledger.noteTellingWriter(user, turn, agent),
    turnStart: (scope, agent, moment, guidance) =>
      renderTurnStart(
        {
          store,
          runs,
          files,
          facts,
          ledger,
          starts,
          harness: () => harness,
          kept: (at) => trace.kept(at),
          now: () => clock.now(),
          log: app.log,
        },
        scope,
        agent,
        moment,
        guidance,
      ),
    turnOwed: (scope, agent, owedLane, moment, guidance) =>
      renderTurnOwed(
        {
          store,
          runs,
          files,
          ledger,
          windows: () => harness.windows,
          log: app.log,
        },
        scope,
        agent,
        owedLane,
        moment,
        guidance,
      ),
    turnStaged: (scope, turn, guidance) =>
      renderTurnStaged(
        {
          store,
          runs,
          files,
          ledger,
          windows: () => harness.windows,
          log: app.log,
        },
        scope,
        turn,
        guidance,
      ),
    replyPart: (scope, agent, part, moment, guidance) =>
      renderReplyPart(
        {
          store,
          files,
          ledger,
          windows: () => harness.windows,
          log: app.log,
        },
        scope,
        agent,
        part,
        moment,
        guidance,
      ),
    castBeat: (scope, agent, beat, moment, guidance) =>
      renderCastBeat(
        {
          store,
          files,
          sources,
          search: memorySearch,
          windows: () => harness.windows,
          log: app.log,
        },
        scope,
        agent,
        beat,
        moment,
        guidance,
      ),
    spotOf: (user, turn, key) => ledger.spotOf(user, turn, key),
    onDeliveryFailed: async (user, turn, job) => {
      const target = job.key ?? job.agent;
      await ledger.recordDeliveryFailure(user, turn, target, job.report?.trim() || "delivery failed");
    },
    promiseContext: (scope, ref) => buildFurther.renderPromiseContext(scope, ref),
    buildFurtherContext: (scope, ref) => buildFurther.renderBuildFurtherContext(scope, ref),
    playerMessages: async (scope) => {
      const parts = options.lumiverse();
      if (parts === null) return [];
      const info = await parts.chat.info(scope).catch(() => null);
      if (info === null || info.length <= 0) return [];
      const msgs = await parts.chat.read(scope, { from: 0, to: info.length }).catch(() => []);
      return msgs.flatMap((m) => (m.role === "user" && typeof m.text === "string" && m.text.trim() !== "" ? [{ message: m.index, text: m.text }] : []));
    },
    coWriterObjections: async (scope, preview) => {
      const read = readConfig(await portTexts(files, scope), app.log, [CAST_OBJECTIONS]);
      const mode = objectionsOf(read);
      const pending = ledger.undeliveredObjections(scope.user, scope.chat);
      if (pending.length === 0) return null;
      const lines = [
        `Objection setting (cast.objections): ${mode}.`,
        ...pending.map(
          (o) =>
            `- Turn ${o.turn}, ${o.who} [${o.status}]: ${o.who} says it is not what they would have done: ${o.words}`,
        ),
      ];
      if (!preview) {
        await ledger.markObjectionsDelivered(
          scope.user,
          scope.chat,
          pending.map((o) => o.id),
        );
      }
      return lines.join("\n");
    },
    loreMapSnapshot: (user, turn) => starts.get(user, turn)?.loreMap ?? null,
    log: app.log,
  };
  const events = turnEvents(eventsDeps);
  const env: Environment = {
    id: "rpe",
    version: app.version,
    files,
    chat: {
      info: async (scope) => (await chatNow(scope)).info(scope),
      read: async (scope, range) => (await chatNow(scope)).read(scope, range),
      position: async (scope, id) => (await chatNow(scope)).position(scope, id),
      search: async (scope, query) => (await chatNow(scope)).search(scope, query),
      // A standing session's work follows the chat's line as the cast reads it (`castAt`): the turns a turn was made after and itself, or
      // the chat's path at its head; a swipe or a delete takes back what a session lived there. A continue's turn stands where the turn it
      // joined stands.
      line: async (scope, turns) => {
        const u = store.user(scope.user);
        const into = (turn: string): string => (u.turn(turn) === null ? turn : (u.joinedTo(turn) ?? turn));
        const { order } = castAt(u, scope.chat, scope.turn === undefined ? null : into(scope.turn));
        return turns.map((turn) => order.get(into(turn)) ?? null);
      },
      // The chat a branch was made from, as the store took it on: its sessions begin as that chat's stood where it branched.
      source: async (scope) => {
        const from = store.user(scope.user).chat(scope.chat)?.sourceChat ?? null;
        return from === null ? undefined : { chat: from };
      },
      // The scene a piece of work belongs to (4.51 / 4.55 (c)): the scene open at this turn or closed by it.
      scene: async (scope) => {
        const at = joined(scope);
        const u = store.user(at.user);
        if (u.chat(at.chat) === null) return undefined;
        if (at.turn !== undefined) {
          const found = scenesOf(store, at.user, at.chat, [at.turn]).get(at.turn);
          if (found !== undefined && found !== null) return found.id;
        }
        const open = StoryRecord.read(store, at.user, storyAt(u, at.chat, at.turn ?? null)).current("scene");
        return open !== null && open.closedBy === null ? open.id : undefined;
      },
    },
    lore: {
      activated: lorePorts.activated,
      read: (scope, ids, reader, signal, purpose) => joinedLore(scope, signal, (at) => lorePorts.read(at, ids, reader, signal, purpose)),
      search: (scope, query, reader, signal) => joinedLore(scope, signal, (at) => lorePorts.search(at, query, reader, signal)),
    },
    prompt: prompts,
    stores: {
      list: async (scope) => (await storesNow(scope)).list(scope),
      search: async (scope, query) => (await storesNow(scope)).search(scope, query),
      read: async (scope, ref) => (await storesNow(scope)).read(scope, ref),
    },
    // `web_search` over the provider he sets on the Connections page; off until he sets one.
    web,
    // RPE's tools are a chat's: a job of no chat is given none of them. A call works at the turn its scope is joined to, and what it keeps
    // of its own (the whole of an answer given as a receipt) goes to its own turn's folder, where RPH keeps the rest of the call. A run the
    // Assistant's families reach (a thread, or a job he started himself: `reaches`) is given them besides: one of a chat beside the chat's
    // tools, one of no chat beside what the no-chat hook gives. Each of its tool calls keeps what it changed by the run's session, for a
    // thread's Undo and a job's page.
    tools: (() => {
      // One stable `lanes` wrapper per (session, tool) so repeated `tools.all` reads within a session keep identical tool descriptors while always calling the freshest implementation.
      const stableLanes = new Map<string, { current: NonNullable<HostTool["lanes"]>; fn: NonNullable<HostTool["lanes"]> }>();
      const lanesOf = (scope: RunScope, name: string, impl: NonNullable<HostTool["lanes"]>): NonNullable<HostTool["lanes"]> => {
        const key = `${scope.user}\0${scope.chat ?? ""}\0${scope.session}\0${name}`;
        let entry = stableLanes.get(key);
        if (entry === undefined) {
          const box = { current: impl, fn: ((args, ctx) => box.current(args, ctx)) as NonNullable<HostTool["lanes"]> };
          if (stableLanes.size >= 256) {
            const oldest = stableLanes.keys().next().value;
            if (oldest !== undefined) stableLanes.delete(oldest);
          }
          stableLanes.set(key, box);
          entry = box;
        } else {
          entry.current = impl;
        }
        return entry.fn;
      };
      return {
        all: async (scope: RunScope) => {
          // Inspection scopes (`NO_SESSION`, used by `problems()` and the Agents/Files pages, never an agent run)
          // expose the union of all tools RPE can offer across chat runs, Assistant talks, and Build jobs so every
          // shipped definition's `tools.yml` (company, Assistant, and Build) validates cleanly with zero false warnings.
          if (scope.session === NO_SESSION) {
            const seen = new Set<string>();
            const push = (into: HostTool[], list: readonly HostTool[]): void => {
              for (const tool of list) {
                if (seen.has(tool.name)) continue;
                seen.add(tool.name);
                into.push(tool);
              }
            };
            const inspected: HostTool[] = [];
            if (scope.chat !== undefined) push(inspected, await hostTools(joined(scope)));
            push(inspected, await turnReadTools(assistant, scope, files));
            push(inspected, await assistantTools(assistant, scope, files));
            push(inspected, (await options.jobTools?.give({ user: scope.user, session: scope.session })) ?? []);
            return inspected;
          }
          const reach = await reaches(scope);
          const families = reach ? await assistantTools(assistant, scope, files) : scope.chat !== undefined ? await turnReadTools(assistant, scope, files) : [];
          const tools: HostTool[] =
            scope.chat === undefined
              ? [...((await options.jobTools?.give(scope)) ?? []), ...families]
              : [
                  ...(await hostTools(joined(scope))).map((tool): HostTool => ({
                    ...tool,
                    ...(tool.lanes !== undefined
                      ? {
                          lanes: lanesOf(scope, tool.name, (args, ctx) => {
                            const at: AreaCtx = { ...ctx, scope: joined(ctx.scope), folders: ctx.scope };
                            return tool.lanes!(args, at);
                          }),
                        }
                      : {}),
                    run: (args, ctx) => {
                      const at: AreaCtx = { ...ctx, scope: joined(ctx.scope), folders: ctx.scope };
                      return tool.run(args, at);
                    },
                  })),
                  ...families,
                ];
          if (!reach) return tools;
          return tools.map((tool): HostTool => ({
            ...tool,
            run: (args, ctx) => talks.made(ctx.scope, tool.name, ctx.callId, (keepChanges) => {
              const at: AreaCtx = { ...ctx, keepChanges };
              return tool.run(args, at);
            }),
          }));
        },
        // Every tool `all` can return for some scope (RPH warns only of a listed name none of them is): the chat's areas, the Assistant's
        // families and the no-chat hook's, each named from the list it is made from, so a tool added to one is known with it.
        known: async () => [...new Set([...chatAreas.flatMap((area) => area.specs.map((spec) => spec.name)), ...assistantToolNames(), ...(options.jobTools?.names ?? [])])],
      };
    })(),
    // `gap_check`'s places beside the chat and the lore: the folded state and the story record, at the check's turn as it is joined.
    searchers: [stateSearcher, storySearcher].map((make) => {
      const searcher = make({ store, meaning, personPlayed: (at, plays) => lore.personPlayed(at, plays), snippet: async (scope) => (await turnSettings(files, scope, app.log)).gapSnippet });
      return { name: searcher.name, search: (scope: Scope, query: GapQuery) => searcher.search(joined(scope), query) };
    }),
    // Every fact RPE counts is a chat's: a job of no chat has none of them. Read for the agent RPH names, where it names one: a fact of
    // what an agent can put right counts that agent's own, and a job's agent reads its job's own world.
    facts: { defs: () => facts.defs(), read: async (scope, names, agent) => (scope.chat === undefined ? {} : await facts.read(joined(scope), names, agent)) },
    models: app.models,
    // The one home of the decision whether a write goes ahead: each lane Auto, Confirm or Never as he set it for the chat. A continue's held turn is the turn it was joined to.
    approvals: {
      permission: (scope, lane) => approvals.permission(joined(scope), lane),
      asked: (scope, ask) => approvals.asked(joined(scope), ask),
      settled: (scope, id, how) => approvals.settled(joined(scope), id, how),
    },
    switches: app.switches,
    // An agent named in RPH's progress lines as the thinking block's headings name it: a character by the name the cast gives it in the chat,
    // an ensemble by its group's name. What an agent's `plays` names, told the definition that would play it (`playedAt`): a character by
    // its id or its name, the chats this one carries on from among them, or for an ensemble a group by its key or name, never a character
    // (plan 3.2.2 part 7, point 25). A standing session is keyed by the id answered, so a session is one character's or one group's
    // whichever way a call names it. Where a name finds nobody, the names nearest to it (`nearAt`, offered as the cast's tools offer them, by the
    // chat's `engine.nearMatches` and `engine.nearDistance`): the groups for `ensemble`, the cast's characters for every other definition, as `playedAt` looks for one.
    names: {
      agent: (scope, agent) => agentNaming(agent, scope.chat === undefined ? () => null : playsGroup(agent) ? (plays) => groupAt(store, scope.user, scope.chat, scope.turn ?? null, plays)?.name ?? null : characterName(store, scope.user, scope.chat)),
      played: async (scope, plays, definition) => {
        const found = playedAt(store, scope, plays, definition);
        if (found?.user === true && scope.chat !== undefined) {
          const read = readConfig(await portTexts(files, scope), app.log, [CAST_UNDERSTUDY, CAST_PLAYER_MIND]);
          if (understudyOf(read) === "off") return undefined;
        }
        return found;
      },
      near: async (scope, definition, name) => {
        const settings = await turnSettings(files, scope, app.log);
        return nearAt(store, scope, definition, name, settings.engine, settings.understudy === "off");
      },
      canRead: async (scope, played, rawRef) => {
        const ref = marksOff(rawRef);
        // Shared windows and files are judged by the harness's own rules (membership and Places.own).
        if (ref.startsWith("window:") || ref.startsWith("file:") || (!ref.includes(":") && ref !== "ruleset")) return undefined;
        const at = joined(scope);
        if (await store.afar(() => ownTo(eventsDeps, at, { plays: played.id, definition: played.definition }, ref))) return true;
        if (ref.startsWith("lore:")) {
          const id = ref.slice("lore:".length);
          const entries = await lorePorts.read(at, [id], { id: `${played.definition}:${played.id}`, definition: played.definition, plays: played.id });
          return entries.length > 0;
        }
        return false;
      },
    },
    store: durable,
    trace,
    events: {
      intent: (scope, text) => events.intent(scope, text),
      attachments: (scope, agent, refs, moment) => events.attachments(joined(scope), agent, refs, moment),
      consent: (scope, grant) => events.consent(joined(scope), grant),
      gapCheck: (scope, check) => events.gapCheck(joined(scope), check),
      dropStaged: (scope, agent) => events.dropStaged(joined(scope), agent),
      ruleFired: (scope, firing) => events.ruleFired(joined(scope), firing),
      suggestion: (scope, agent, suggestion) => events.suggestion(joined(scope), agent, suggestion),
      released: async (scope, release) => {
        const at = joined(scope);
        const now = clock.now();
        if (at.turn !== undefined) ledger.captureReleaseWatermark(at.user, at.turn, now);
        await events.released(at, release);
        if (at.turn !== undefined) await ledger.onReleased({ user: at.user, chat: at.chat, session: at.session, turn: at.turn }, release, now);
        if (at.chat !== undefined) {
          await buildFurther.releaseHeld(at.user, at.chat, at.turn).catch((error: unknown) =>
            app.log.warn("Releasing held build-further jobs after reply failed.", { chat: at.chat, error: error instanceof Error ? error.message : String(error) }),
          );
        }
      },
      partReleased: (scope, part) => {
        const at = joined(scope);
        if (at.turn !== undefined) {
          ledger.onPartReleased({ user: at.user, chat: at.chat, session: at.session, turn: at.turn }, part, clock.now());
          lane.onPartReleased(at.user, at.turn, part);
        }
      },
      picture: (scope, picture) => events.picture?.(joined(scope), picture) ?? Promise.resolve(),
      ended: async (scope, outcome) => {
        const at = joined(scope);
        await events.ended(at, outcome);
        if (at.chat !== undefined) {
          await buildFurther.releaseHeld(at.user, at.chat, at.turn).catch((error: unknown) =>
            app.log.warn("Releasing held build-further jobs after turn end failed.", { chat: at.chat, error: error instanceof Error ? error.message : String(error) }),
          );
          if (at.turn !== undefined && outcome.released) {
            const turnJobs = await harness.jobs.list({ user: at.user, chat: at.chat }).catch(() => ({ jobs: [] }));
            const hasActiveTurnJob = turnJobs.jobs.some((j) => j.scope.turn === at.turn && j.ended === undefined);
            if (!hasActiveTurnJob) {
              await buildFurther.maybeAutoBuildFurther(at.user, at.chat, at.turn).catch((error: unknown) =>
                app.log.warn("Auto build-further after turn end failed.", { chat: at.chat, turn: at.turn ?? null, error: error instanceof Error ? error.message : String(error) }),
              );
            }
          }
        }
        if (at.turn !== undefined) {
          for (const closed of scenesClosedIn(store, at.user, at.chat, at.turn)) {
            await harness.sessions.sceneClosed(at, closed.id).catch((error: unknown) => app.log.warn("Telling sessions a scene closed failed.", { chat: at.chat, scene: closed.id, error: error instanceof Error ? error.message : String(error) }));
          }
        }
      },
      settled: async (scope) => {
        const at = joined(scope);
        if (at.turn !== undefined) {
          await lane.settledTurn(at.user, at.chat, at.turn);
          nextMessage.notify(at.user, at.chat);
          await buildFurther.releaseHeld(at.user, at.chat, at.turn).catch((error: unknown) =>
            app.log.warn("Releasing held build-further jobs after settle failed.", { chat: at.chat, error: error instanceof Error ? error.message : String(error) }),
          );
          await buildFurther.maybeAutoBuildFurther(at.user, at.chat, at.turn).catch((error: unknown) =>
            app.log.warn("Auto build-further after settle failed.", { chat: at.chat, turn: at.turn ?? null, error: error instanceof Error ? error.message : String(error) }),
          );
          for (const closed of scenesClosedIn(store, at.user, at.chat, at.turn)) {
            await harness.sessions.sceneClosed(at, closed.id).catch((error: unknown) => app.log.warn("Telling sessions a scene closed failed.", { chat: at.chat, scene: closed.id, error: error instanceof Error ? error.message : String(error) }));
          }
        }
      },
      // RPH's first word of a job comes as it is queued, before its run builds its tools: a job of his own is known from it (`OwnJobs.told`).
      job: async (scope, job) => {
        ownJobs.told(job);
        const at = joined(scope);
        ledger.onJob(at, job);
        await buildFurther.onJob(job).catch((error: unknown) =>
          app.log.warn("Updating build-further job state failed.", { job: job.id, error: error instanceof Error ? error.message : String(error) }),
        );
        await events.job?.(at, job);
        for (const listener of jobListeners) listener(job);
        if (at.chat !== undefined) nextMessage.notify(at.user, at.chat);
        if (job.ended !== undefined && at.chat !== undefined && at.turn !== undefined) {
          for (const closed of scenesClosedIn(store, at.user, at.chat, at.turn)) {
            await harness.sessions.sceneClosed({ user: at.user, chat: at.chat, session: at.session, turn: at.turn }, closed.id).catch((error: unknown) => app.log.warn("Telling sessions a scene closed failed.", { chat: at.chat, scene: closed.id, error: error instanceof Error ? error.message : String(error) }));
          }
        }
      },
      forgotten: (scope, taken) => clearForgotten({ db: app.db, writes: app.writes, files: app.paths.files, chats }, scope, taken),
    },
    // Per-purpose concurrency bound for off-stage tables (`offscreen.atOnce`, task 4.75 (c) / RPH 4.49).
    jobBound: async (scope, job) => {
      if (job.for !== "offscreen" || scope.chat === undefined) return undefined;
      const def: Setting = {
        key: "offscreen.atOnce",
        default: 1,
        takes: { type: "whole", least: 1 },
        perConnection: false,
        name: "Tables off stage at once",
        about: "How many tables off stage play at the same time; one more waits for a place. Each counts among the jobs as well (jobs.atOnce).",
        effect: "use",
      };
      const atOnce = readConfig(await portTexts(files, { user: scope.user, chat: scope.chat, session: scope.session }), app.log, [def]).value(def) as number;
      return { group: "offscreen", atOnce };
    },
    clock,
    // Each chat's database and each root session's of no chat (`DurablePort`, 4.113 (a)).
    ...(options.seat === false ? {} : { durable: sessionDatabases({ files: app.paths.files, folders: (user, chat) => chats.folders(user, chat) }) }),
    // RPE's own setting keys, as its list declares them: they share sections with RPH's (`turn.*`, `limits.*`, `tools.*`), and RPH
    // passes them over where it logs a key in its sections that none of its settings names.
    settingKeys: app.settings.filter((s) => !RPH_SETTINGS.some((rph) => rph.key === s.key)).map((s) => s.key),
    log: app.log,
  };
  const assetPath = (raw: string | undefined): string | undefined => (raw === undefined || raw === "" ? undefined : isAbsolute(raw) ? raw : fileURLToPath(new URL(raw, import.meta.url)));
  const picturesModule = assetPath(process.env.RPH_IMAGES_WASM);
  const picturesWorker = assetPath(process.env.RPH_IMAGES_WORKER);
  const codemodeModule = assetPath(process.env.RPH_CODEMODE_WASM);
  const codemodeWorker = assetPath(process.env.RPH_CODEMODE_WORKER);
  const authority = options.authority && mountAuthority(app, store, clock, env, options.authority,
    () => harness, scope => talks.agent(scope));
  const talkRead = authority && { limits: app.config.live, checkpoint: options.talkCheckpoint };
  const harness = placingJobs(
    createHarness(env, {
      appName: "RPE",
      ...(picturesModule !== undefined || picturesWorker !== undefined ? { pictures: { ...(picturesModule !== undefined ? { module: picturesModule } : {}), ...(picturesWorker !== undefined ? { worker: picturesWorker } : {}) } } : {}),
      ...(codemodeModule !== undefined || codemodeWorker !== undefined ? { codemode: { ...(codemodeModule !== undefined ? { module: codemodeModule } : {}), ...(codemodeWorker !== undefined ? { worker: codemodeWorker } : {}) } } : {}),
      ...options.harness,
    }),
    place,
  );
  const close = harness.close.bind(harness);
  if (authority) {
    harness.answer = authority.enrolledAnswer(harness.answer.bind(harness));
    if (harness.talk) harness.talk = talks.observeStorage(harness.talk);
    let closing: Promise<void> | undefined;
    harness.close = () => {
      authority.drain();
      return closing ??= close().finally(authority.close);
    };
  }
  approvals.bind(harness.approvals);
  trace.attachWatches(harness.watches, owner(), async (scope) => (await harness.jobs.list({ user: scope.user })).jobs.filter((j) => j.scope.session === scope.session && (scope.chat === undefined || j.scope.chat === scope.chat)).map((j) => j.id));
  const resumes = (options.resumes ?? harnessResumes)(() => harness);
  const halted = new HaltedTurns(app.db, app.writes);
  const haltedDeps = { files, runs, kept: (scope: RunScope & { turn: string }) => trace.kept(scope), harness: () => harness, log: app.log };
  // What the harness keeps that can grow with play, each by its own name, in the Runtime page's list beside RPE's.
  app.kept.addAll(() => harness.kept());
  // The tidy that runs by itself after a turn's reply has landed (item 10, `tree/tidy.ts`): off as shipped, and never of a chat with a turn going on.
  const tidy = new Tidy({ files: app.paths.files, chats, backups: app.paths.backups, writes: app.writes, now: () => clock.now(), turning: (user, chat) => runs.ofChat(user, chat).length > 0, ...harnessReads(harness), db: app.db, suggestions, log: app.log });
  // First-message whole-file definition gate (`4.01-crossing.md` §2.6): waits on the user's choice before running on whole files.
  const wholeFiles = new WholeFileGate({
    db: app.db,
    writes: app.writes,
    now: () => clock.now(),
    definitionsOf: (user, chat) => harness.definitions.list({ user, chat, session: NO_SESSION }),
    turnRunnableOf: async (user, chat) => {
      const scope: Scope = { user, chat, session: NO_SESSION };
      const [settings, moved] = await Promise.all([turnSettings(files, scope, app.log), files.moved?.(scope) ?? Promise.resolve({})]);
      const moves = movesOf(moved);
      return { lead: settings.lead, reader: settings.reader, resolve: (name) => moves.definition(name) };
    },
    splitClean: async (user, chat) => {
      const own = new OwnFiles({
        files: app.paths.files,
        chats,
        writes: app.writes,
        now: () => clock.now(),
        place,
        versions: new FileVersions({ db: app.db, writes: app.writes, now: () => clock.now() }),
      });
      const splitDeps = { files: app.paths.files, db: app.db, chats, own };
      const splits = await listWholeFileSplits(splitDeps, user, chat);
      const done: string[] = [];
      for (const sp of splits) {
        if (!sp.clean) continue;
        await splitWholeFile(splitDeps, user, { chat: sp.chat, path: sp.path, level: sp.level, expect: sp.hash });
        done.push(sp.path);
      }
      return done;
    },
    notify: (chat, waiting) => WHOLE_FILES_KIND.publish(app.live, chat, { waiting }),
  });
  const lane = new TurnLane({
    leadAnswer: options.authority?.leadIssuer?.launch,
    firstLead: options.authority?.leadIssuer?.first,
    store,
    writes: app.writes,
    files,
    chats,
    kept: (scope) => trace.kept(scope),
    place,
    prompts,
    lore,
    loreIndex,
    secretSettings,
    runs,
    requests,
    marks,
    ledger,
    nextMessage,
    starts,
    since,
    approvals,
    notes,
    projection,
    // A chat deleted in Lumiverse: what is derived of it in the index file goes (rebuilt from its sources were it ever played again).
    forgetChat: async (user, chat) => {
      await Promise.all([stateIndex.forget(user, chat), meaning.dropChat(user, chat)]);
    },
    // The older turn folders, and with them the prompt each of their turns carried and where its slices were (plan §5.5, App. B): kept
    // for as many of the chat's newest turns as its folders are, a turn going on kept whatever its age. Then the rows of his model
    // calls past the days `usage.rowsKeptDays` keeps them, where he set any (shipped: kept for good), whichever chat made them.
    pruneTurns: async (user, chat, spare) => {
      const pruned = await pruneChat({ files: app.paths.files, chats }, user, chat, spare);
      const folders = chats.folders(user, chat);
      if (folders !== null) {
        const { turnFolders } = await retentionOf({ files: app.paths.files, character: folders.character, chat: folders.chat });
        const going = new Set(runs.ofChat(user, chat).map((r) => r.turn));
        await app.writes.run((db) => prompts.prune(db, user, chat, turnFolders, going), "pruning the prompts of older turns");
      }
      const keptDays = usageRowsKeptDays(globalConfig(app.paths.files, app.log));
      if (keptDays !== null) {
        await calls.prune(user, clock.now() - keptDays * 86_400_000).catch((error: unknown) => {
          if (!(error instanceof WritesClosed)) app.log.error("The rows of model calls past the days usage.rowsKeptDays keeps could not be removed; the next turn's end tries again.", { error: error instanceof Error ? error.message : String(error) });
        });
      }
      return pruned;
    },
    due,
    migrated: options.migrated,
    sources,
    facts,
    search: memorySearch,
    live: app.live,
    reads: () => options.lumiverse()?.reads ?? null,
    stopGeneration: async (generation) => (await options.lumiverse()?.stopGeneration(generation)) ?? false,
    removeEmptyReply: async (user, chat, message, swipe) => (await options.lumiverse()?.removeEmptyReply?.(user, chat, message, swipe)) ?? null,
    hide,
    tidy: (user) => void tidy.afterTurn(user),
    harness: () => harness,
    resumes,
    halted,
    startGeneration: async (user, chat, how) => {
      const writes = options.lumiverse()?.writes;
      if (writes === undefined) throw new Error("RPE cannot reach Lumiverse to ask for the reply.");
      return await writes.startGeneration(user, chat, how);
    },
    addSwipe: async (user, chat, message, text) => {
      const writes = options.lumiverse()?.writes;
      if (writes === undefined) throw new Error("RPE cannot reach Lumiverse to add the revised reply as a swipe.");
      return await writes.addSwipe(user, chat, message, text);
    },
    tryFirst: tryFirstStarter({ files, harness: () => harness, ownJobs, halted, told: (row) => TURN_HALTED_KIND.publish(app.live, row.chat, { turn: row.turn, message: row.message, cause: row.cause }), log: app.log }),
    wholeFiles,
    owner,
    clock,
    log: app.log,
  });
  // A turn's end stores the chat's head state once the chat's writes settle and no run of it goes on (its jobs' writes too), so a
  // restart reads the chat's newest turns whole and folds nothing (`storeHead`).
  afterTurns(
    store,
    (user, chat) => runs.ofChat(user, chat).length > 0,
    (user, chat) => store.user(user).storeHead(chat, (work) => app.writes.run(work, "the state a turn's end left")),
    (error) => {
      if (!(error instanceof WritesClosed)) app.log.warn("A chat's newest state could not be stored after its turn; a restart works it out from the stored state before it.", { error: error instanceof Error ? error.message : String(error) });
    },
  );
  // A job a restart cut off goes on where its root session's database keeps it, listed as running again with `resumed` in its trace,
  // when `durable.resumeJobs` is on (as shipped); else, or for a job of an earlier build, it is kept as interrupted, with Resume, and
  // told (§13.5). Either is RPH's, on its user's first call of the jobs: each user the store holds is listed once now that the harness
  // and the lane its end is told to are made, so his jobs go on or are shown as interrupted at once, before he calls. A list that
  // fails is logged, and the start goes on.
  if (options.resumeOnStart !== false && !options.authority) {
    for (const user of storeUsers(app.db)) {
      harness.jobs.list({ user, limit: 1 }).catch((error: unknown) => app.log.error("the jobs a restart cut off could not be listed at RPE's start", { user, error: error instanceof Error ? error.message : String(error) }));
    }
  }
  const secretMarks = (at: LoreScope): Promise<LinesPart | undefined> => secretMarkLines(loadGuidance(files, chatLevels(at)));
  const given = (scope: Scope, agent: AgentRef, refs: readonly string[], moment: AttachMoment) => givenViews(eventsDeps, joined(scope), agent, refs, moment);
  // How each entry of a turn's prompt stood, for the Turn page: from the list the turn kept with its request, and what its lead did to its own window, read from the trace its folder keeps.
  const loreTurns: LoreTurns = {
    ...prompts.lore,
    held: async (user, chat, turn) => {
      const kept = sceneRead(prompts.scene(user, chat, turn));
      if (kept === null) return null;
      const here = kept.entries.filter((e) => e.here);
      const scope = { user, chat, session: kept.session, turn };
      const settings = await turnSettings(files, scope, app.log);
      let did: Map<string, LeadChoice> | null = null;
      try {
        // A Settle now run of the turn held none of the lore: what its lead did stands from the run before it.
        const settles = new Set(runs.ofTurn(user, turn).flatMap((r) => (r.kind === "settle" && r.traceRun !== null ? [r.traceRun] : [])));
        did = leadChoices(await trace.kept(scope), here.map((e) => e.id), settles);
      } catch (error) {
        app.log.warn("A turn's trace could not be read for what its lead did with the lore.", { chat, turn, error: error instanceof Error ? error.message : String(error) });
      }
      return new Map(here.map((e) => [e.id, { tokens: e.hash === null ? null : Math.ceil(e.chars / settings.charsPerToken), status: e.status === "gone" ? null : e.status, lead: did?.get(e.id) ?? null }] as const));
    },
  };
  built = { authority: authority?.lane, talkRead, lane, store, harness, env, facts, files, chats, take, place, prompts, loreTurns, runs, requests, approvals, onJob: (listener) => { jobListeners.add(listener); return () => jobListeners.delete(listener); }, writes: app.writes, marks, trace, calls, ledger, nextMessage, improvised, buildFurther, lore, secretSettings, secretMarks, loreIndex, notes, suggestions, projection, meaning, stateIndex, given, sources, placeSources, castKnowledge, castJobs, hide, talks, ownJobs, reaches, halted, wholeFiles, resumes };
  return built;
}
