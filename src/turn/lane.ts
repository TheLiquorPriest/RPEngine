// PLAN §§1–4. Default RPE services for the mounted company and its host tools.
import { join } from "node:path";

import { movesOf } from "rp-harness/helpers";
import { turnServices } from "./rooms/turn-ops";
import type { HostTool } from "../app/host-contracts";
import type { RphService } from "./rph/service";
import { type LinesPart, loadGuidance } from "../app/guidance";
import { type AssistantDeps, assistantToolNames, assistantTools, isTalk, turnReadTools } from "../assistant";
import type { Clock } from "../app/host-contracts";
import type { JsonValue, UserScope } from "rp-harness/contracts";
import type { AgentRef, AttachMoment, JobState, JobView, RunScope, Scope } from "../app/host-contracts";
import type { ChatPort as ChatReads, LorePort } from "../app/host-contracts";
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
import { type BookReader, CAST_OBJECTIONS, CAST_PLAYER_MIND, CAST_TOOLS, CAST_UNDERSTUDY, castFacts, CastRecord, castTools, chatLine, findCharacter, type JobsOf, MemorySearch, objectionsOf, playerMindOf, type SourceReader } from "../cast";
import { groupAt, type JobMembers, obsoletePersonal, playedAt, playsGroup } from "../cast/ensemble";
import { castJobReads, groupJobMembers } from "./group-jobs";
import { PLAY_CARRY_TOOLS, playCarryTools } from "./play-carry";
import { castAt } from "../cast/path";
import { charactersOf, sheetSettings } from "../cast/record";
import { leavesOutSecrets } from "../engine/feed";
import { holdersOf } from "../quests/holders";
import { createRegistry } from "../engine/registry-impl";
import { ENGINE_TOOLS, engineTools, gridMoves, mapView, mapWording } from "../iface";
import type {  CarriedPort, EngineDeps, LastUseKeeper } from "../iface/kit";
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
import { STORY_FACT_SETTING_DEFS, STORY_TOOLS, storyCoverage, storyFacts, storyTools } from "../story";

import { HistoryHide } from "../story/hide";
import { carriedKeysFor, CharacterCalls, type ChatFolders, chatPlacer, CHATS_FOLDER, FileVersions, GeneratedFiles, harnessReads, levelFiles, listWholeFileSplits, OwnFiles, promptMapFields, pruneChat, retentionOf, SESSIONS_FOLDER, splitWholeFile, Tidy, TREE_SETTING_DEFS, TreeChats, type TreeFiles, treeFiles, TreeNotes, TreeSuggestions, turnFolderName, TURNS_FOLDER } from "../tree";
import { Approvals } from "./approvals";
import { BuildFurtherService } from "./build-further";
import { type EventsDeps, givenViews, toldRows } from "./events";
import { FactsRegistry, turnFacts } from "./facts";
import { ImprovisedStore } from "./improvise";
import { JOB_KIND, jobRowOf } from "./jobs";
import { kvStore, servedUser, type Writes } from "./kv";
import { TurnLedgerStore } from "./ledger";
import { PROMPT_MAP_FILE, PROMPT_MAP_FILENAME, type TurnPrompts, turnPrompts } from "./prompt";
import { type LeadChoice, leadChoices, sceneRead } from "./lore-kept";
import type { LoreTurns } from "../lore/sources";
import { TurnMarks } from "./marks";
import { FOLDER_KIND } from "./live-routes";
import { Requests, REQUESTS_KIND } from "./requests";
import { CARRIED_SESSION, Runs } from "./runs";

import { createNearLook } from "./near";
import { webSearcher } from "./web";
import { stateSearcher, storySearcher } from "./searchers";
import { CONTEXT_TOOL_NAMES, contextReadTools } from "./rph/context-tools";
import { STORE_AREAS } from "./store-areas";
import { afterTurns } from "../store/turn-reads";

import { globalConfig, turnSettings, usageRowsKeptDays } from "./settings";
import { SinceKept } from "./since";
import { closedScenesAt, countedOn, type SceneRef, scenesAcross, scenesClosedIn, scenesOf, type Stage, stagesAt } from "./stage";
import { guidanceTexts } from "./texts";
import { OwnJobs } from "./own-jobs";
import { ChangeReceipts } from "./change-receipts";
import { type TurnTrace, turnTrace } from "./rooms/turn-ops";
import { renderTurnStart, TurnStartStore } from "./turn-start";
import { renderTurnOwed, renderTurnStaged } from "./owed-views";
import { renderReplyPart } from "./part-view";
import { renderCastBeat } from "./beat-view";
import { NextMessageGate } from "./next-message";
import { type MigratedSource, NO_SESSION, tokenCount, turnErrorWords, TURN_HALTED_KIND, TurnLane } from "./turns";
import { REVISE_TOOLS, reviseTools } from "./revise";
import { HaltedTurns, harnessResumes, type ResumeSeam } from "./resume";
import { WHOLE_FILES_KIND, WholeFileGate } from "./whole-files";
import { haltedView, tryFirstStarter } from "./try-first";
import type { Writes as LumiverseWrites } from "../adapter/lumiverse/writes";
import { CallRows } from "./usage";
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
    readBytes: async (scope, path, span) => now().readBytes!(chatRead(scope), path, span),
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
export type PlacingHarness = ReturnType<typeof turnServices>;
export interface ChatTaker {
  take(user: string, chat: string): Promise<ChatRow>;
  place(user: string, chat: string): Promise<ChatFolders>;
}
export function chatTaker(d: { store: Store; writes: Writes; chats: TreeChats; reads: () => LumiverseReads | null }): ChatTaker {
  const folders = chatPlacer(d.chats, d.reads);
  const take = async (user: string, chat: string): Promise<ChatRow> => {
    const store = d.store.user(user);
    const held = await store.chat(chat);
    if (held !== null) return held;
    const reads = d.reads();
    if (reads === null) throw new RouteError(503, "RPE is not connected to Lumiverse, so it cannot look this chat up yet: try again once it is.");
    const lv = await reads.chat(chat);
    if (lv === null || lv.id !== chat || lv.user !== user) throw new RouteError(404, "Lumiverse has no such chat of yours, so RPE holds nothing of it.");
    const fork = await forkOf(reads, chat);
    const at = lv.metadata.branch_at_message;
    await d.writes.run(async () => {
      if ((await store.chat(chat)) !== null) return;
      if (fork !== null && (await store.chat(fork.from)) !== null) await store.branchChat({ id: chat, from: fork.from, map: fork.ids, at: typeof at === "string" ? at : null });
      else await store.createChat({ id: chat });
    }, "taking a chat on");
    await folders(user, chat);
    return (await store.chat(chat)) as ChatRow;
  };
  return {
    take,
    place: async (user, chat) => {
      await take(user, chat);
      return await folders(user, chat);
    },
  };
}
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
function bookTexts(books: LoreBooks): BookReader {
  return async ({ user, chat }, book, entry) => {
    if (!(await books.attached(user, chat)).includes(book)) return null;
    const found = await books.entry(user, entry);
    return found === null || found.book !== book ? null : found.content;
  };
}
export const MACHINE_CLOCK: Clock = {
  now: () => Date.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as Timer),
};
export function openAppStore(app: Pick<App, "db" | "log" | "live" | "paths" | "workers" | "writes">): Store {
  const handlerFailed = (failure: StoreFailure): void => {
    const { op, chat, turn, change, user } = failure;
    const error = failure.error instanceof Error ? failure.error.message : String(failure.error);
    if (change === null) {
      app.log.error("An engine tool failed.", { op, error, user, chat: chat ?? null, turn });
      return;
    }
    app.log.error("An engine handler failed on a change, which is recorded as not applied.", { op, error, user, chat: chat ?? null, turn, change });
    if (chat !== undefined) app.live.publish(chat, { kind: "handler_failed", data: { op, error, turn, change } });
  };
  const global = globalConfig(app.paths.files, app.log);
  const worlds = storedWorlds(app.db, global.numbers(WORLD_DOCS_SETTING_DEFS));
  const storing = new Set<string>();
  const heldWaiting = (user: string): void => {
    if (storing.has(user)) return;
    storing.add(user);
    setImmediate(() => {
      storing.delete(user);
      app.writes.run(() => store.user(user).storeHeld(), "snapshots a read folded").catch((error: unknown) => {
        if (!(error instanceof WritesClosed)) app.log.warn("The snapshots a read folded could not be stored; the next write stores them.", { error: error instanceof Error ? error.message : String(error) });
      });
    });
  };
  const store = openStore({ db: app.db, offloadFold: input => app.workers.run("offloadFold", input), registry: createRegistry(ALL_PACKS), worlds, handlerFailed, log: (message, data) => app.log.warn(message, data as Record<string, JsonValue>), areas: STORE_AREAS, heldWaiting, ...global.numbers(STORE_SETTING_DEFS) });
  return store;
}
export interface TurnsOptions {
  store: Store;
  lumiverse(): { reads: LumiverseReads; chat: ChatReads; stores: Stores; stopGeneration(generation: string): Promise<boolean>; feed?: Pick<IndexFeed, "foundEntries">; hints?: Pick<Hints, "named">; removeEmptyReply?(user: string, chat: string, message: string, swipe: number | null): Promise<boolean | null>; hide?: Pick<Hide, "setHidden">; writes?: Pick<LumiverseWrites, "startGeneration" | "addSwipe"> } | null;
  books: LoreBooks;
  migrated: MigratedSource;
  proposals: () => Pick<LoreProposals, "suggested">;
  projectionBooks: ProjectionBooks;
  views?: (scope: RunScope, agent: AgentRef, ref: string, moment?: AttachMoment) => Promise<string | null>;
  jobTools?: JobTools;
  rph?: () => RphService | null;
  harness?: { models?: unknown; ids?: unknown };
  seat?: false;
  resumeOnStart?: false;
  clock?: Clock;
  resumes?: (harness: () => PlacingHarness) => ResumeSeam;
  carried?: CarriedPort;
  worlds?: NonNullable<EngineDeps["worlds"]>;
}
interface Environment {
  id: string;
  version: App["version"];
  files: TreeFiles;
  chat: Pick<ChatReads, "info" | "read" | "position" | "search">;
  lore: LorePort;
  tools: { all(scope: RunScope): Promise<HostTool[]>; known(): Promise<string[]> };
  facts: Pick<FactsRegistry, "defs" | "read">;
  approvals: Pick<Approvals, "permission" | "asked" | "settled">;
  store: ReturnType<typeof kvStore>;
  jobBound(scope: RunScope, job: { for?: string }): Promise<{group: string; atOnce: number} | undefined>;
  clock: Clock;
  log: App["log"];
}
export interface Turns {
  app: App;
  lane: TurnLane;
  store: Store;
  harness: PlacingHarness;
  env: Environment;
  facts: FactsRegistry;
  files: TreeFiles;
  chats: TreeChats;
  take: ChatTaker["take"];
  place: ChatTaker["place"];
  prompts: TurnPrompts;
  loreTurns: LoreTurns;
  runs: Runs;
  starts: TurnStartStore;
  requests: Requests;
  approvals: Approvals;
  onJob(listener: (job: JobView) => void): () => void;
  writes: App["writes"];
  marks: TurnMarks;
  trace: TurnTrace;
  calls: CallRows;
  ledger: TurnLedgerStore;
  nextMessage: NextMessageGate;
  improvised: ImprovisedStore;
  buildFurther: BuildFurtherService;
  lore: Lore;
  secretSettings: SecretSettingsFor;
  secretMarks: (at: LoreScope) => Promise<LinesPart | undefined>;
  loreIndex: LoreIndex;
  notes: TreeNotes;
  suggestions: TreeSuggestions;
  projection: LoreProjection;
  meaning: MeaningIndex;
  stateIndex: StateIndex;
  given(scope: Scope, agent: AgentRef, refs: readonly string[], moment: AttachMoment): Promise<{ ref: string; text: string | null }[]>;
  sources: SourceReader;
  placeSources: PlaceSourcesReader;
  castKnowledge(user: string, chat: string, turn: string | null): Promise<CastKnowledge>;
  castJobs: JobsOf;
  hide: HistoryHide;
  receipts: ChangeReceipts;
  ownJobs: OwnJobs;
  reaches(scope: RunScope): Promise<boolean>;
  halted: HaltedTurns;
  wholeFiles: WholeFileGate;
  resumes: ResumeSeam;
}
export function buildTurns(app: App, options: TurnsOptions): Turns {
  const owner = (): string | null => app.config.lumiverse.user;
  const clock = options.clock ?? MACHINE_CLOCK;
  const { store } = options;
  const chats = new TreeChats(app.db, app.writes, app.paths.files);
  const { take, place } = chatTaker({ store, writes: app.writes, chats, reads: () => options.lumiverse()?.reads ?? null });
  const notes = new TreeNotes({ files: app.paths.files, db: app.db, writes: app.writes, chats });
  const suggestions = new TreeSuggestions({ db: app.db, writes: app.writes, now: () => clock.now(), limits: (user, chat) => chats.suggestionLimits(user, chat) });
  const characterCalls = new CharacterCalls();
  const runs = new Runs(app.db, app.writes);
  const files = servedFiles(
    owner,
    (user) =>
      treeFiles({
        files: app.paths.files,
        user,
        chats,
        place,
        workers: app.workers,
        hashStatesKept: globalConfig(app.paths.files, app.log).value(TREE_SETTING_DEFS.hashStates) as number,
        async turnFolder(scope) {
          const turn = scope.turn === undefined ? null : await store.user(scope.user).turn(scope.turn);
          return turn === null || turn.chat !== scope.chat ? null : turnFolderName(turn.depth + 1, turn.id);
        },
        async unreachedTurns(scope) {
          const u = store.user(scope.user);
          if ((await u.chat(scope.chat)) === null) return [];
          const reachable = new Set<string>((await u.path(scope.chat)).flatMap((e) => (e.turn === null ? [] : [e.turn])));
          if (scope.turn !== undefined) reachable.add(scope.turn);
          for (const live of runs.ofChat(scope.user, scope.chat)) reachable.add(live.turn);
          const rows = await store.db.all<{ id: string; depth: number }>(
            'SELECT id, depth FROM turn WHERE "user" = $1 AND chat = $2',
            [scope.user, scope.chat],
          );
          const offPathById = new Map<string, string>();
          const hidden = new Set<string>();
          for (const row of rows) {
            if (reachable.has(row.id)) continue;
            const folder = turnFolderName(Number(row.depth) + 1, row.id);
            offPathById.set(row.id, folder);
            hidden.add(folder);
          }
          if (offPathById.size === 0) return [];
          try {
            const runRows = await app.db.all<{ session: string; turn: string }>(
              'SELECT DISTINCT session, turn FROM turn_run WHERE "user" = $1 AND chat = $2',
              [scope.user, scope.chat],
            );
            for (const r of runRows) {
              const folder = offPathById.get(r.turn);
              if (folder !== undefined && r.session !== "") {
                hidden.add(`${SESSIONS_FOLDER}/${r.session}/${TURNS_FOLDER}/${folder}/`);
              }
            }
          } catch {
          }
          return [...hidden];
        },
        async castCharacter(scope, plays) {
          return (await playedAt(store, scope, plays, "character"))?.id ?? null;
        },
        async castGroup(scope, plays) {
          const turn = scope.turn !== undefined && (await store.user(scope.user).turn(scope.turn))?.chat === scope.chat ? scope.turn : null;
          return (await groupAt(store, scope.user, scope.chat, turn, plays))?.key ?? null;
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
  const calls = new CallRows(app.db, app.writes, app.log);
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
  const nextMessage = new NextMessageGate({
    runs, clock,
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
    covered: async (user, chat) => ((await store.user(user).chat(chat)) === null ? new Set() : (await storyCoverage({ store, user, chat, turn: null })).covered),
    running: (user, chat) => lane.busy(user, chat),
    paused: (user, chat) => store.user(user).editsHeard(chat),
  });
  const web = webSearcher({ secrets: app.secrets, config: () => globalConfig(app.paths.files, app.log) });
  const ownJobs = new OwnJobs({ db: app.db, writes: app.writes, log: app.log, now: () => clock.now(), jobs: () => durable.jobs });
  const reaches = async (scope: RunScope): Promise<boolean> => isTalk(scope) || !!(await receipts.scopeOf(scope.user, scope.session)) || (await ownJobs.reaches(scope));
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
  const meaning = new MeaningIndex({ index: app.index, embed: (user, texts) => harness.models.embed(user, texts) });
  const worlds = storeWorlds(store, async (user, chat, said) => (await findCharacter(store.db, user, await chatLine(store.user(user), chat), said))?.name ?? null);
  const global = globalConfig(app.paths.files, app.log);
  const { readTimeoutSeconds, readBytes, readSources } = app.config.workers;
  const reads = {
    store, owner, workers: app.workers, files, settings: global.numbers(STORE_SETTING_DEFS), stopping: app.builds.stopping,
    timeoutMs: readTimeoutSeconds === null ? null : readTimeoutSeconds * 1000, readBytes, readSources,
  };
  const stateIndex = new StateIndex({ store, index: app.index, parallel: Math.max(1, Math.floor(app.config.workers.siblings / 2)), log: (message) => app.log.warn(message), ...global.numbers(STATE_SEARCH_SETTING_DEFS) });
  store.onWrite((user, chats) => stateIndex.notify(user, chats));
  const memorySearch = new MemorySearch(app.index);
  const chatLevels = (at: LoreScope): Scope => ({ user: at.user, chat: at.chat, session: NO_SESSION });
  const config = async (at: LoreScope) => readConfig(await portTexts(files, chatLevels(at)), app.log, LORE_SETTINGS);
  const loreSettings = loreSettingsFor(config);
  const secretSettings = secretSettingsFor(config);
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
  const durable = kvStore(app.db, app.writes, async (_db, job) => {
    // Publish a completed job and make its staged changes visible in one write.
    // Interrupted and failed jobs can still resume under the same id.
    if (job.state === "done" && job.ended !== undefined) await store.user(job.scope.user).endJob(job.id);
  });
  const loreIndex = new LoreIndex({
    lore,
    db: app.db,
    writes: app.writes,
    path: storePath(store),
    settings: global.numbers(LORE_INDEX_SETTING_DEFS),
    file: {
      folder: async (user, chat) => {
        const folders = await chats.folders(user, chat);
        return folders === null ? null : join(app.paths.files, CHATS_FOLDER, folders.character, folders.chat);
      },
      lines: (at) => loreLines(loadGuidance(files, chatLevels(at))),
    },
    now: () => clock.now(),
    settingsFor: loreSettings,
    log: app.log,
    jobRunning: async (user, job) => {
      const view = await harness.jobs.get(user, job);
      return view !== undefined && ["queued", "held", "running", "asking"].includes(view.state);
    },
    plans: durable,
  });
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
      told: async (user, turn, since) => new Set([...(runs.running(user, turn)?.told ?? []), ...(await toldRows(app.db, user, "rule", { turn })).flatMap((r) => (r.at >= since && r.body.fact !== undefined ? [r.body.fact.name] : []))]),
      unanswered: async (user, turn) => {
        const acted = runs.running(user, turn)?.acted;
        return (await requests.unanswered(user, turn)).flatMap((r) => ("what" in r.asked && r.asked.action !== null && acted?.has(r.asked.action.toLowerCase()) !== true ? [{ what: r.asked.what, on: r.asked.on, action: r.asked.action }] : []));
      },
      untoldOwed: (user, chat, turn) => ledger.untoldOwedLanes(user, chat, turn),
      improvise: async (scope) => (await turnSettings(files, scope, app.log)).improvise,
      raisedWaiting: (user, chat, turn) => ledger.raisedWaiting(user, chat, turn),
    }),
  );
  facts.add(loreIndex.facts());
  facts.add(storyFacts({ store, history: async (scope) => ({ ...(await turnSettings(files, scope, app.log)), rpeHidden: await hide.rpeHidden(scope.user, scope.chat) }), settings: global.numbers(STORY_FACT_SETTING_DEFS) }));
  const trace = turnTrace({ files, log: app.log });
  const chatNow = async (scope: Scope): Promise<ChatReads> => {
    const parts = options.lumiverse();
    if (parts === null) throw new Error(await turnErrorWords(files, scope, "no_lumiverse_chat"));
    return parts.chat;
  };
  const sources = liveSources(() => options.lumiverse(), lore, files);
  const recordBindings = async (user: string, record: string) => [...(await storedBindings(app.db, user))].flatMap(([entry, rows]) => bindingsInForce(rows).filter((r) => r.record === record).map((r) => ({ entry, aspect: r.aspect, by: r.by })));
  const placeSources: PlaceSourcesReader = {
    bindings: (user, place) => recordBindings(user, `place:${place}`),
    recordBindings,
    entry: async (scope, entry) => {
      const [e] = await lore.read({ user: scope.user, chat: scope.chat }, [entry]);
      return e === undefined ? null : { title: e.title, revision: e.revision ?? hashJson([e.title, e.keys, e.text]) };
    },
  };
  const castKnowledge = async (user: string, chat: string, turn: string | null): Promise<CastKnowledge> => {
    const u = store.user(user);
    const chars = await charactersOf(store.db, user, await chatLine(u, chat));
    const rec = await CastRecord.read(store, user, await castAt(u, chat, turn));
    return { items: rec.items.values(), nameOf: (id) => chars.find((c) => c.id === id)?.name };
  };
  const questHolders = async (user: string, chat: string, turn: string | null, quest: string) => {
    const known = await castKnowledge(user, chat, turn);
    return holdersOf(known.items, (id) => known.nameOf(id), quest);
  };
  const castJobs: JobsOf = async ({ user, chat }, since) => {
    const out: JobView[] = [];
    for (const states of [["queued", "held", "running", "asking"], ["done"]] satisfies JobState[][]) {
      if (states[0] === "done" && since === Number.POSITIVE_INFINITY) continue;
      let cursor: string | undefined;
      do {
        const page = await harness.jobs.list({ user, chat, states, limit: 100, ...(cursor !== undefined ? { cursor } : {}) });
        out.push(...page.jobs.filter((j) => states[0] !== "done" || (j.ended ?? 0) >= since));
        cursor = page.next;
      } while (cursor !== undefined);
    }
    return castJobReads(store, files, { user, chat, session: NO_SESSION }, out);
  };
  const jobMembers: JobMembers = async (scope, id, group) => {
    const job = await harness.jobs.get(scope.user, id);
    if (!job || job.id !== id || job.scope.user !== scope.user || job.scope.chat !== scope.chat || !playsGroup({ definition: job.agent }) || job.plays !== group.key) return [];
    return groupJobMembers(store, files, scope, group, job);
  };
  facts.add(
    castFacts({
      store,
      sources,
      onStage: async ({ user, chat }, turns) => {
        const read = new Map<string, Stage>();
        await stagesAt(store, user, chat, turns, read);
        return new Map([...read].map(([turn, stage]) => [turn, countedOn(stage)]));
      },
      scenes: async ({ user, chat }, turns, at) => {
        const of = new Map<string, SceneRef | null>();
        return { of: await scenesOf(store, user, chat, turns, of), closed: await closedScenesAt(store, user, chat, at) };
      },
      closedIn: ({ user, chat }, turn) => scenesClosedIn(store, user, chat, turn),
      priorPieceInScene: ({ user, turns, agent }) => ledger.hasPriorPieceInTurns(user, turns, agent),
      jobs: castJobs,
      jobMembers,
      playerMind: async (scope) => playerMindOf(readConfig(await portTexts(files, scope), app.log, [CAST_UNDERSTUDY, CAST_PLAYER_MIND])),
      settings: async (scope) => (await turnSettings(files, scope, app.log)).cast,
      tokens: async (scope) => tokenCount((await turnSettings(files, scope, app.log)).charsPerToken),
    }),
  );
  const due = timeDue(store);
  const lastUse: LastUseKeeper = async (scope, part, lines) => {
    const last = (await harness.parts.lastFields(scope, "prompt", part)) ?? {};
    await harness.parts.keep(scope, "prompt", part, { ...last, ...lines });
  };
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
  type ChatToolsAt = {
    scope: Scope;
    texts: ReturnType<typeof guidanceTexts>;
    wording: Awaited<ReturnType<typeof mapWording>>;
    settings: Awaited<ReturnType<typeof turnSettings>>;
    tokens: ReturnType<typeof tokenCount>;
    receipts: { receipts?: ReturnType<typeof receiptKeeper> };
    asked: { approvals?: NonNullable<Environment["approvals"]> };
    chars: readonly import("../cast/record").Character[];
    presses: readonly { action: string | null; values: import("../shared/json").JsonObject }[];
  };
  const chatAreas: readonly { specs: readonly { name: string }[]; make: (at: ChatToolsAt) => Promise<unknown[]> }[] = [
    {
      specs: ENGINE_TOOLS,
      make: ({ scope, texts, wording, settings, tokens, receipts, asked, chars, presses }) =>
        engineTools({
          reads: { ...reads, scope: () => joined(scope) },
          sourceEntries: (at, ids, who, brief, signal) => lorePorts.inRead(at, ids, who, brief, signal, "sources"),
          store: store.user(scope.user),
          offThread: <T>(read: () => T) => Promise.resolve(read()),
          env: store.envOf(scope.user),
          writes: app.writes,
          files: texts,
          person: (_at, plays) => {
            const clean = plays.trim();
            const lower = clean.toLowerCase();
            return (chars.find((c) => c.id === clean) ?? chars.find((c) => c.name.trim().toLowerCase() === lower))?.person ?? null;
          },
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
            if (await ledger.isOffstagePiece(user, turn, agent)) return true;
            if (job !== undefined) {
              const j = await harness.jobs.get(user, job).catch(() => undefined);
              if (j?.for === "offscreen" || j?.for === "offstage") return true;
            }
            return false;
          },
          presses: () => presses,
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
          jobMembers,
          near: settings.engine,
          mapSettings: settings.map,
          tokens,
          scenes: ({ user, chat }, at, turns) => scenesAcross(store, user, chat, at, turns),
          lastUse,
          nearLook,
          improvise: { boxes: settings.improvise, record: (item) => improvised.record(item) },
          windows: {
            read: (s, name) => harness.windows.read(s, name),
            playSession: async (s) => {
              const run = s.turn === undefined ? null : await runs.reply(s.user, s.turn);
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
    { specs: PLAY_CARRY_TOOLS, make: ({ texts }) => playCarryTools({ store, writes: app.writes, runs, ledger, files: texts, visit: (scope, fn) => harness.visit(scope,fn) }) },
  ];
  function checkedTools(tools: readonly unknown[]): HostTool[] {
    return tools.map((tool) => {
      if (!tool || typeof tool !== "object" || !("run" in tool) || typeof tool.run !== "function") throw new Error("invalid_host_tool");
      return tool as HostTool;
    });
  }
  const hostTools = async (scope: Scope): Promise<HostTool[]> => {
    const texts = guidanceTexts(files, scope, app.log);
    const asked = env.approvals === undefined ? {} : { approvals: env.approvals };
    const [wording, settings, chars, presses] = await Promise.all([
      mapWording(texts),
      turnSettings(files, scope, app.log),
      chatLine(store.user(scope.user), scope.chat).then((chats) => charactersOf(store.db, scope.user, chats)),
      scope.turn === undefined
        ? Promise.resolve([])
        : requests.pressesTold(scope.user, scope.turn).then((rs) => rs.flatMap((r) => ("what" in r.asked ? [{ action: r.asked.action, values: r.asked.values }] : []))),
    ]);
    const receipts = settings.receiptTokens === null ? {} : { receipts: receiptKeeper(files, settings.receiptTokens * settings.charsPerToken, app.log) };
    const tokens = tokenCount(settings.charsPerToken);
    const at: ChatToolsAt = { scope, texts, wording, settings, tokens, receipts, asked, chars, presses };
    return checkedTools((await Promise.all(chatAreas.map((area) => area.make(at)))).flat());
  };
  const joined = async <S extends RunScope>(scope: S): Promise<S> => {
    if (scope.turn === undefined) return scope;
    const turns = store.user(scope.user);
    const into = (await turns.turn(scope.turn)) === null ? null : await turns.joinedTo(scope.turn);
    return into === null ? scope : { ...scope, turn: into };
  };
  const lorePorts = lorePort(
    lore,
    loreIndex,
    async (scope, reader, signal) => {
      if (!playsGroup(reader)) {
        if (await obsoletePersonal(store, scope, reader)) return [];
        return null;
      }
      const job = (reader as import("../shared/api").AgentRef).job;
      const group = reader.plays === undefined ? null : await groupAt(store, scope.user, scope.chat, scope.turn ?? null, reader.plays!, job ?? null);
      const members = !group ? [] : job === undefined ? group.members : await jobMembers(scope, job, group);
      signal?.throwIfAborted();
      return members.map((m) => ({ id: m.character.id, name: m.character.name }));
    },
    async (scope, reader, signal) => {
      const at = { user: scope.user, chat: scope.chat, ...(scope.turn !== undefined ? { turn: scope.turn } : {}) };
      const world = await lore.worldAtOffThread(at);
      signal?.throwIfAborted();
      const { narrator } = await secretSettings({ user: scope.user, chat: scope.chat, world: world?.world ?? null });
      signal?.throwIfAborted();
      if (!leavesOutSecrets(narrator)) return null;
      if (reader.definition === "narrator" || reader.key === "narrator") return narrator;
      if (await ledger.isTellingWriter(scope.user, scope.turn, reader)) return narrator;
      const settings = await turnSettings(files, scope, app.log).catch(() => null);
      signal?.throwIfAborted();
      if (reader.plays !== undefined && !playsGroup(reader) && settings?.cast.line === true) {
        const u = store.user(scope.user);
        const chats = (await u.chat(scope.chat)) !== null ? await chatLine(u, scope.chat) : [scope.chat];
        const char = await findCharacter(store.db, scope.user, chats, reader.plays);
        if (char !== null && (await sheetSettings(store.db, scope.user, chats, char.id)).line === true) return narrator;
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
  ) as ReturnType<typeof lorePort> & LorePort;
  const joinedLore = async <T>(scope: Scope, signal: AbortSignal | undefined, read: (at: Scope) => Promise<T>) => {
    signal?.throwIfAborted();
    if (scope.user !== owner()) throw new ReadRefused("stale");
    const at = await joined(scope);
    const mark = async (target: Scope) => {
      const generation = target.turn === undefined ? null : await store.db.get(
        'SELECT speaker, persona FROM turn_prompt WHERE "user" = $1 AND chat = $2 AND turn = $3',
        [target.user, target.chat, target.turn],
      );
      return JSON.stringify([await readMark(store, target, {}), generation]);
    };
    const before = await mark(scope);
    const target = at === scope ? before : await mark(at);
    const result = await read(at);
    signal?.throwIfAborted();
    if (scope.user !== owner() || before !== (await mark(scope)) || (at !== scope && target !== (await mark(at))) || (await joined(scope)).turn !== at.turn) throw new ReadRefused("stale");
    return result;
  };
  const starts = new TurnStartStore();
  const receipts = new ChangeReceipts({ db: app.db, store, files, writes: app.writes, log: app.log, now: () => clock.now() });
  const views = async (scope: RunScope, agent: AgentRef, ref: string, moment?: AttachMoment): Promise<string | null> => (await options.views?.(scope, agent, ref, moment)) ?? null;
  const jobListeners = new Set<(job: JobView) => void>();
  const eventsDeps: EventsDeps = {
    db: app.db,
    writes: app.writes,
    store,
    runs,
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
    jobMembers,
    kept: (user, chat, turn) => prompts.keptAt(user, chat, turn),
    notePartBeats: (user, turn, part, beats) => ledger.notePartBeats(user, turn, part, beats),
    noteTellingWriter: (user, turn, agent) => ledger.noteTellingWriter(user, turn, agent),
    turnStart: (scope, agent, moment, guidance, fromDefinition) =>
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
      const pending = await ledger.undeliveredObjections(scope.user, scope.chat);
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
  const searchersDeps = {
    store,
    personPlayed: () => null,
    snippet: async () => 240,
    meaning,
  };
  const worldGapSearcher = stateSearcher(searchersDeps);
  const storyGapSearcher = storySearcher(searchersDeps);
  const readContextTools = (scope: Scope) => contextReadTools(
    { chat: env.chat, lore: env.lore, prompts, store, files, worldSearcher: worldGapSearcher, storySearcher: storyGapSearcher },
    scope,
  );
  const env: Environment = {
    id: "rpe",
    version: app.version,
    files,
    chat: {
      info: async (scope) => (await chatNow(scope)).info(scope),
      read: async (scope, range) => (await chatNow(scope)).read(scope, range),
      position: async (scope, id) => (await chatNow(scope)).position(scope, id),
      search: async (scope, query) => (await chatNow(scope)).search(scope, query),
    },
    lore: {
      activated: lorePorts.activated,
      read: (scope, ids, reader, signal, purpose) => joinedLore(scope, signal, (at) => lorePorts.read(at, ids, reader, signal, purpose)),
      search: (scope, query, reader, signal) => joinedLore(scope, signal, (at) => lorePorts.search(at, query, reader, signal)),
    },
    tools: (() => {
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
            if (scope.chat !== undefined) {
              const j = await joined(scope);
              push(inspected, await hostTools(j));
              push(inspected, await readContextTools(j));
            }
            push(inspected, await turnReadTools(assistant, scope, files));
            push(inspected, await assistantTools(assistant, scope, files));
            push(inspected, checkedTools(await options.jobTools?.give({ user: scope.user, session: scope.session }) ?? []));
            return inspected;
          }
          const reach = await reaches(scope);
          const families = reach ? await assistantTools(assistant, scope, files) : scope.chat !== undefined ? await turnReadTools(assistant, scope, files) : [];
          if (scope.chat === undefined) {
            return [...checkedTools(await options.jobTools?.give(scope) ?? []), ...families];
          }
          const jScope = await joined(scope);
          return [
            ...(await hostTools(jScope)).map((tool): HostTool => ({
              ...tool,
              ...(tool.lanes !== undefined
                ? {
                    lanes: lanesOf(scope, tool.name, async (args, ctx) => {
                      const at = { ...ctx, scope: await joined(ctx.scope), folders: ctx.scope };
                      return tool.lanes!(args, at);
                    }),
                  }
                : {}),
              run: async (args, ctx) => {
                const at = { ...ctx, scope: await joined(ctx.scope), folders: ctx.scope };
                return tool.run(args, at);
              },
            })),
            ...(await readContextTools(jScope)),
            ...families,
          ];
        },
        known: async () => [...new Set([...chatAreas.flatMap((area) => area.specs.map((spec) => spec.name)), ...CONTEXT_TOOL_NAMES, ...assistantToolNames(), ...(options.jobTools?.names ?? [])])],
      };
    })(),
    facts: { defs: () => facts.defs(), read: async (scope, names, agent) => (scope.chat === undefined ? {} : await facts.read(await joined(scope), names, agent)) },
    approvals: {
      permission: async (scope, lane) => approvals.permission(await joined(scope), lane),
      asked: async (scope, ask) => approvals.asked(await joined(scope), ask),
      settled: async (scope, id, how) => approvals.settled(await joined(scope), id, how),
    },
    store: durable,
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
    log: app.log,
  };
  const service = options.rph?.();
  if (!service) throw new Error("rph_not_mounted");
  const harness = turnServices(app, env, service, () => {
    if (!built) throw new Error("turns_not_mounted");
    return built;
  }, job => {
    ownJobs.told(job);
    void buildFurther.onJob(job).catch(error => app.log.error("Could not record the building job.", { job: job.id, error: String(error) }));
    eventsDeps.jobTold(job);
    for (const receive of jobListeners) receive(job);
    if (job.ended && job.scope.chat && job.scope.turn) void eventsDeps.jobEnded(job.scope.user,job.scope.chat,job.scope.turn);
  });
  const resumes = (options.resumes ?? harnessResumes)(() => harness);
  const halted = new HaltedTurns(app.db, app.writes);
  const haltedDeps = { files, runs, kept: (scope: RunScope & { turn: string }) => trace.kept(scope), harness: () => harness, log: app.log };
  const tidy = new Tidy({ files: app.paths.files, chats, backups: app.paths.backups, writes: app.writes, now: () => clock.now(), turning: (user, chat) => runs.ofChat(user, chat).length > 0, ...harnessReads(harness), db: app.db, suggestions, log: app.log });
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
    mounted() {
      const host = options.rph?.();
      if (!host || !built) throw new Error("story_not_mounted");
      return { turns: built, host };
    },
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
    forgetChat: async (user, chat) => {
      await Promise.all([stateIndex.forget(user, chat), meaning.dropChat(user, chat)]);
    },
    pruneTurns: async (user, chat, spare) => {
      const pruned = await pruneChat({ files: app.paths.files, chats }, user, chat, spare);
      const folders = await chats.folders(user, chat);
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
  afterTurns(
    store,
    (user, chat) => runs.ofChat(user, chat).length > 0,
    (user, chat) => store.user(user).storeHead(chat, (work) => app.writes.run(work, "the state a turn's end left")),
    (error) => {
      if (!(error instanceof WritesClosed)) app.log.warn("A chat's newest state could not be stored after its turn; a restart works it out from the stored state before it.", { error: error instanceof Error ? error.message : String(error) });
    },
  );
  const secretMarks = (at: LoreScope): Promise<LinesPart | undefined> => secretMarkLines(loadGuidance(files, chatLevels(at)));
  const given = async (scope: Scope, agent: AgentRef, refs: readonly string[], moment: AttachMoment) => {
    const views = await givenViews(eventsDeps, await joined(scope), agent, refs, moment);
    if (!refs.includes("talk:gate")) return views;
    const part = await loadGuidance(files,scope).part("talk-gate");
    if (part?.format === "lines") {
      const gate = { ref:"talk:gate", text:part.line(isTalk(scope) || (await receipts.scopeOf(scope.user,scope.session)) ? "thread" : "job") ?? null };
      return [...views.filter(v => v.ref !== gate.ref), gate];
    }
    return views;
  };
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
        const settles = new Set((await runs.ofTurn(user, turn)).flatMap((r) => (r.kind === "settle" && r.traceRun !== null ? [r.traceRun] : [])));
        did = leadChoices(await trace.kept(scope), here.map((e) => e.id), settles);
      } catch (error) {
        app.log.warn("A turn's trace could not be read for what its lead did with the lore.", { chat, turn, error: error instanceof Error ? error.message : String(error) });
      }
      return new Map(here.map((e) => [e.id, { tokens: e.hash === null ? null : Math.ceil(e.chars / settings.charsPerToken), status: e.status === "gone" ? null : e.status, lead: did?.get(e.id) ?? null }] as const));
    },
  };
  built = { app, lane, store, harness, env, facts, files, chats, take, place, prompts, loreTurns, runs, starts, requests, approvals, onJob: (listener) => { jobListeners.add(listener); return () => jobListeners.delete(listener); }, writes: app.writes, marks, trace, calls, ledger, nextMessage, improvised, buildFurther, lore, secretSettings, secretMarks, loreIndex, notes, suggestions, projection, meaning, stateIndex, given, sources, placeSources, castKnowledge, castJobs, hide, receipts, ownJobs, reaches, halted, wholeFiles, resumes };
  return built;
}
