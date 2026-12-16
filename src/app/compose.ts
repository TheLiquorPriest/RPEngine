// RPE put together (plan §4.1): every area, in the order it is mounted, over one application. Each area
// names its own tables, settings, routes and hooks in a file of its own (`area.ts` in its folder), and
// this file names each area once and hands it what it takes from the others: the turn lane's store and
// guidance to the areas that read them, the door's reads of Lumiverse to the turn lane, and what a
// migration carried of a chat. A route, a table, a setting or a view added later is added in its area's
// file; a new area is one more name here.
//
// The shipped level of the agents' files is laid by the tree, the first of the areas that read them,
// and the turn lane builds RPH's environment and the harness over the areas before it. The areas that
// serve over the turn lane (the cast, the story, Build, the play panels, the tree's routes, bootstrap)
// add their routes once every area is mounted. The door to Lumiverse mounts last, playing each tagged
// reply through the turn lane, and opens its sockets once the server listens.
//
// The migration's tables are made by the running application as by the migration itself, so every
// install's database holds them at this build's version whether or not a migration ever ran there. The
// turn lane reads no migration: what one carried of a chat is handed to it from here.

import { mountEarlierReader } from "../turn/earlier";
import type { HostTool } from "rp-harness/contract";
import type { Clock, CreateHarnessOptions } from "rp-harness";
import { lumiverseAccounts } from "../adapter/lumiverse/accounts";
import { doorArea } from "../adapter/lumiverse/area";
import { loreBooks } from "../adapter/lumiverse/books";
import { EXTENSION_IDENTIFIER } from "../adapter/lumiverse/pipe-wire";
import { bunSocket } from "../adapter/lumiverse/socket";
import type { AdapterDeps, LumiverseDoor } from "../adapter/lumiverse/mount";
import { agentsArea } from "../agents/area";
import { buildArea } from "../build/area";
import { worldsArea } from "../worlds/area";
import type { WorldService } from "../worlds/service";
import { castArea } from "../cast/area";
import { companyArea } from "../company/area";
import { installHistoryLines, isHistoryFile, shippedTexts } from "../iface";
import { ifaceArea } from "../iface/area";
import { assistantArea } from "../assistant/area";
import { loreArea } from "../lore/area";
import { EntryNumbers, type LoreBooks, loreLines, LoreProposals, type LoreWorldWrites, worldEntryWrites } from "../lore";
import { LORE_PROPOSAL_SETTING_DEFS } from "../lore/settings";
import { MIGRATED_NOTICE, MIGRATED_PART, migratedChat } from "../migrate/briefing";
import { oldRecord } from "../migrate/old-records";
import { migrateArea } from "../migrate/area";
import { lastReport } from "../migrate/tables";
import { goingBackArea } from "../migrate/engine-book";
import { playArea } from "../play/area";
import { storeArea } from "../store/area";
import { storyArea } from "../story/area";
import { treeArea } from "../tree/area";
import { isRecord } from "../shared/json";
import { SIGN_IN_PART } from "./command-routes";
import { retainedBackup } from "./retained";
import { installedAssistant } from "../turn/authority/service";
import { retentionArea, type RetentionAuthority, type RetentionConnect } from "../turn/retention-install";
import { admitBackup, backupOwner } from "../turn/retention";
import { carryMovedNames, carryReportOf, carryScope, FileVersions, folderSettingsStore, harnessReads, levelFiles, markCarryReportSeen, MOUNTS, NO_CHAT, OwnFiles, readMovedNames, RPE_GUIDANCE, runInstallCarry, storeOwner, treeReader, unreadSettingsFor } from "../tree";
import { GLOBAL_FOLDERS } from "../tree/layout";
import { MACHINE_CLOCK, NO_SESSION, tokenCount, turnSettings, type Turns, type TurnsOptions } from "../turn";
import { turnArea } from "../turn/area";
import { globalConfig } from "../turn/settings";
import { castLayouts } from "../turn/turns";
import { bootstrapArea } from "../turn/bootstrap/area";
import { guidanceTexts } from "../turn/texts";
import { switchesListing } from "./switches-listing";
import { loadGuidance } from "./guidance";
import { appArea } from "./area";
import type { TurnTimes } from "./service-timings";
import type { App, Area } from "./app";
import type { SettingsReader } from "./config-read";
import { type LevelFound, writeSetting } from "./settings-routes";

export interface ComposeOptions {
  /** Authenticated storage and operation owners, installed before the lane opens. */
  retention?: RetentionConnect | Pick<RetentionAuthority, "work">;
  /** Lumiverse's network as the door reaches it: the machine's when absent. */
  fetch?: AdapterDeps["fetch"];
  open?: AdapterDeps["open"];
  sleep?: AdapterDeps["sleep"];
  clock?: Clock;
  /** Tests only: the models agents run on, in place of the model layer's, and RPH's ids. */
  harness?: Pick<CreateHarnessOptions, "models" | "ids">;
  /** Tests only: RPE as a build before RPH's seat ran, with no database for RPH's root sessions, so each session is kept in its file. */
  seat?: false;
  /** Tests only: skip resuming jobs on the internal harness at startup. */
  resumeOnStart?: false;
  /** Tests only: RPH's resume as the lane reaches it, in place of the seam over the pinned harness. */
  resumes?: TurnsOptions["resumes"];
}

export interface Composition {
  /** Every area, in the order it is mounted. */
  readonly areas: readonly Area[];
  readonly door: LumiverseDoor;
  /** The turn lane and the harness, once mounted; null before. */
  turns(): Turns | null;
  /** The one reader of the config levels every area is handed, once the app is open. */
  readonly settings: SettingsReader;
}

async function checkInstallation(at: App, stop: AbortSignal, request: AdapterDeps["fetch"], clock: Clock) {
  // The door mounts after the lane. Verify the installation saved by
  // sign-in through the same adapter before the first owner is sealed.
  const { url, user } = at.config.lumiverse;
  const { secrets } = at;
  if (!url || !user || at.auth.owner !== user) throw new Error("forbidden");
  const base = new URL(url);
  if (base.origin !== url || !(base.protocol === "https:" ||
    base.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname))) throw new Error("forbidden");
  const signal = AbortSignal.any([stop, at.builds.stopping, AbortSignal.timeout(at.config.commandLine.signInMs)]);
  const current = () => !signal.aborted && secrets === at.secrets && at.config.lumiverse.url === url &&
    at.config.lumiverse.user === user && at.auth.owner === user;
  const saved = await secrets.read(SIGN_IN_PART);
  if (!current() || !isRecord(saved) || saved.user !== user || typeof saved.username !== "string" ||
    typeof saved.savedAt !== "number" || typeof saved.token !== "string" || !saved.token) throw new Error("forbidden");
  const accounts = lumiverseAccounts({ base: () => url, clock,
    fetch: (address, init) => request(address, { ...init, signal }) });
  const found = await accounts.check(saved.token);
  if (found.user !== user || !current()) throw new Error("forbidden");
  return { current, async unchanged() {
    const now = await secrets.read(SIGN_IN_PART);
    return current() && isRecord(now) && now.user === user && now.token === saved.token &&
      now.username === saved.username && now.savedAt === saved.savedAt;
  } };
}

export function compose(options: ComposeOptions = {}): Composition {
  let opened: App | null = null;
  const app = (): App => {
    if (opened === null) throw new Error("RPE is not open yet, so its settings are not read.");
    return opened;
  };
  // The one reader of the config levels, every area's: over the tree's levels, a chat's placed by the turn lane's chats.
  const reader = treeReader({ files: () => app().paths.files, folders: (user, chat) => made().chats.folders(user, chat), log: () => app().log, known: () => app().settings });
  const request: AdapterDeps["fetch"] = options.fetch ?? ((url, init) => fetch(url, init));
  const clock = options.clock ?? MACHINE_CLOCK;
  const retention = typeof options.retention === "object"
    ? installedAssistant(() => turn.turns(), options.retention.work)
    : options.retention;
  const door = doorArea({
    fetch: request,
    open: options.open ?? bunSocket,
    clock,
    sleep: options.sleep ?? ((ms) => Bun.sleep(ms)),
    settings: reader,
  });
  const turn = turnArea({
    lumiverse: door.lumiverse,
    migrated: (app, store) => ({ part: MIGRATED_PART, notice: MIGRATED_NOTICE, fields: (user, chat) => migratedChat({ db: app.db, store, user, chat }) }),
    // The earlier engine's record of a carried turn, as the migration kept it, for the engine's tools: the turn lane may not import the migration.
    carried: (app) => ({ record: (user, turn) => oldRecord(app.db, user, turn) }),
    // His worlds for the engine's world tools, through the worlds area's service. The turn lane is made before that area is mounted, so each call asks for the service when it is made.
    worlds: () => ({
      list: (...a: Parameters<WorldService["list"]>) => worlds.service().list(...a),
      read: (...a: Parameters<WorldService["read"]>) => worlds.service().read(...a),
      draft: (...a: Parameters<WorldService["draft"]>) => worlds.service().draft(...a),
      commit: (...a: Parameters<WorldService["commit"]>) => worlds.service().commit(...a),
      lint: (...a: Parameters<WorldService["lint"]>) => worlds.service().lint(...a),
      get chats() {
        return worlds.service().chats;
      },
    }),
    proposals: () => proposals(),
    // The projection book is written to his books through the door's writes, once it is set up for a Lumiverse.
    projectionBooks: {
      create: (user, chat, name) => lumiverse().writes.createProjection(user, chat, name),
      replace: (user, book, entries) => lumiverse().writes.replaceProjection(user, book, entries),
      remove: (user, book) => lumiverse().writes.removeProjection(user, book),
    },
    ...(options.clock !== undefined ? { clock: options.clock } : {}),
    ...(options.harness !== undefined ? { harness: options.harness } : {}),
    ...(options.seat === false ? { seat: false as const } : {}),
    ...(options.resumeOnStart === false ? { resumeOnStart: false as const } : {}),
    ...(options.resumes !== undefined ? { resumes: options.resumes } : {}),
  });
  const made = (): Turns => {
    const turns = turn.turns();
    if (turns === null) throw new Error("RPE's turn lane is not mounted yet.");
    return turns;
  };
  // The user's books as the lore reads them, and what RPE writes to them, through the door's parts once it is set up for a Lumiverse.
  const lumiverse = () => {
    const parts = door.lumiverse();
    if (parts === null) throw new Error("RPE is not set up for a Lumiverse, so it has no books to read or write.");
    return parts;
  };
  const booksNow = (): LoreBooks => loreBooks(lumiverse().reads, app().config.lumiverse.user ?? "", lumiverse().feed);
  const books: LoreBooks = {
    attached: (user, chat, at) => booksNow().attached(user, chat, at),
    book: (user, id) => booksNow().book(user, id),
    entries: (user, book) => booksNow().entries(user, book),
    entry: (user, id) => booksNow().entry(user, id),
    list: async (user, chat) => {
      const now = booksNow();
      if (now.list === undefined) throw new Error("The door's books give no list of your books.");
      return await now.list(user, chat);
    },
    found: async (user, ids, words, limit) => {
      const now = booksNow();
      if (now.found === undefined) throw new Error("The door's books give no search of the lore index.");
      return await now.found(user, ids, words, limit);
    },
  };
  // His worlds, kept by the worlds area: Build edits them through its service, and a proposal for a world's entry is approved through its store, once mounted.
  // The chats that play his worlds are listed with Lumiverse's name for each, where RPE is set up for a Lumiverse; a world is attached only to a chat Lumiverse has among his (the same read, `place` below too).
  const worlds = worldsArea(() => ({
    store: made().store,
    turning,
    chatName: async (chat) => (await door.lumiverse()?.reads.chat(chat))?.name ?? null,
    hasChat: async (chat) => {
      const reads = door.lumiverse()?.reads;
      return reads === undefined ? null : (await reads.chat(chat)) !== null;
    },
  }));
  const build = buildArea(() => ({
    store: made().store,
    worlds: worlds.service(),
    // RPH's jobs and files, for Build's model jobs run as jobs of no chat (C-23).
    rph: { jobs: made().harness.jobs, files: made().files, onJob: made().onJob },
    // Which runs the Assistant's families reach (a thread, a job he started himself), as the turn lane decides it.
    reaches: (scope) => made().reaches(scope),
    // His books for Build's lore: read as the lore reads them, an entry's fields written through the lore's one recorded writer, and a chat's messages as Lumiverse holds them.
    lore: {
      books,
      writes: { edit: (user, entry, fields, revision) => proposals().edit(user, entry, fields, revision), create: (user, book, fields) => proposals().create(user, book, fields) },
      // The lore index of the books a world reads, worded by the lore's lines in force for him.
      index: async (user, world) => made().loreIndex.ofWorld(user, world, await loreLines(loadGuidance(made().files, { user }))),
      messages: async (_user, chat) => {
        const reads = lumiverse().reads;
        const path = await reads.path(chat);
        return path === null ? [] : (await reads.messages(chat, { from: 0, to: path.length })).map((m) => ({ id: m.id, role: m.role, text: m.text }));
      },
    },
  }));
  const worldWrites = (): LoreWorldWrites => worldEntryWrites(worlds.service().worlds);
  // The agents' suggestions about lore, kept as proposals and written to his books only on his approval: one queue, made when first asked for.
  let proposed: LoreProposals | null = null;
  const proposals = (): LoreProposals =>
    (proposed ??= new LoreProposals({
      db: app().db,
      writes: app().writes,
      numbers: new EntryNumbers(app().db, app().writes),
      books,
      write: {
        update: (user, entry, fields, revision) => lumiverse().writes.update(user, entry, fields, revision),
        create: (user, book, fields) => lumiverse().writes.create(user, book, fields),
        remove: (user, entry, revision) => lumiverse().writes.remove(user, entry, revision),
      },
      worlds: {
        entry: (user, world, key) => worldWrites().entry(user, world, key),
        update: (user, world, key, fields, stamp) => worldWrites().update(user, world, key, fields, stamp),
      },
      settings: globalConfig(app().paths.files, app().log).numbers(LORE_PROPOSAL_SETTING_DEFS),
    }));
  // What the areas that read the turn lane's store are handed: whether a turn of a chat goes on, and the guidance files and settings in force for it.
  const scope = (user: string, chat: string) => ({ user, chat, session: NO_SESSION });
  const turning = (user: string, chat: string): boolean => made().runs.ofChat(user, chat).length > 0;
  const files = (user: string, chat: string) => guidanceTexts(made().files, scope(user, chat), made().env.log);
  // The engine's history lines (`.prompts/history-*.md`, one file to a family) as his shared levels hold them, which every chat's history and notices are said in:
  // installed here, and handed to every worker thread, so a job on a thread says what the main thread says.
  const installLines = async (): Promise<void> => app().workers.share("lines", await installHistoryLines(files(app().config.lumiverse.user ?? "", NO_CHAT)));
  const settings = (user: string, chat: string) => turnSettings(made().files, scope(user, chat), made().env.log);
  // What the files name that runs a command or calls out is listed as waiting whenever something looks: when RPE starts, before the list is read, and after a file written through the Files routes.
  const listing = switchesListing({
    external: () => made().harness.external,
    owner: () => app().config.lumiverse.user,
    scope: (user, chat) => scope(user, chat ?? NO_CHAT),
    chats: (user) => made().chats.placed(user).filter((c) => c.deleted === null).map((c) => c.chat),
    log: () => app().log,
  });
  // A chat RPE has not played yet is placed by the one placer its first turn and its jobs use: under its character, by Lumiverse's own names for both.
  const place = (owner: string, chat: string) => made().place(owner, chat);
  // The levels of the agents' tree that have a config file, where they are on disk: a chat's own once it has its folder, or placed for a write.
  const settingLevels = async (chat: string | null, make = false) => {
    const owner = app().config.lumiverse.user ?? "";
    const folders = chat === null ? null : make ? await place(owner, chat) : made().chats.folders(owner, chat);
    return levelFiles({ files: app().paths.files, character: folders?.character ?? null, chat: folders?.chat ?? null });
  };
  // Every level's config file there is, whichever chat is open, for a change every level must follow (a profile renamed or removed):
  // yours, then each character's and each chat's RPE has placed, deleted ones too, whose files stay.
  const everyLevel = async () => {
    const files = app().paths.files;
    const found = new Map<string, LevelFound>();
    for (const f of levelFiles({ files, character: null, chat: null })) if (f.level === "global") found.set(f.disk, { ...f, where: "every chat" });
    for (const c of made().chats.placed(app().config.lumiverse.user ?? ""))
      for (const f of levelFiles({ files, character: c.character, chat: c.folder })) {
        if (found.has(f.disk)) continue;
        if (f.level === "character") found.set(f.disk, { ...f, where: `${c.character}'s chats` });
        if (f.level === "chat") found.set(f.disk, { ...f, where: `the chat ${c.folder}` });
      }
    return [...found.values()];
  };
  // Every session of a chat, and every job of no chat, page by page, as the prunes read them.
  const harness = harnessReads({
    sessions: {
      list: (user, chat, page) => made().harness.sessions.list(user, chat, page),
      standing: (user, chat) => made().harness.sessions.standing(user, chat),
      earlier: (user, chat) => made().harness.sessions.earlier(user, chat),
      forget: (scope, how) => made().harness.sessions.forget(scope, how),
      compactStore: (user, chat) => made().harness.sessions.compactStore(user, chat),
    },
    jobs: { list: (filter) => made().harness.jobs.list(filter) },
  });
  const sessionsOf = harness.sessions;
  // The root session a store of the tree is the database of, for the install's user.
  const storeOf = (path: string) => {
    const admitted = backupOwner(app(), path);
    if (admitted !== undefined) return admitted;
    const owner = app().config.lumiverse.user ?? "";
    return storeOwner(path, owner, made().chats.placed(owner));
  };
  // "Apply now" (R-119): the chat's open session starts its opening block afresh; none open, nothing to renew. A chat not placed yet is placed, as any write at its level places it.
  const apply = async (user: string, chat: string): Promise<{ session: string | null }> => {
    await place(user, chat);
    const open = (await sessionsOf(user, chat)).find((s) => s.state === "open");
    if (open === undefined) return { session: null };
    await made().harness.definitions.apply({ user, chat, session: open.id });
    return { session: open.id };
  };

  // The user's own files writer with versioning, used by the per-agent settings carry at install and on Settings page requests.
  const carryOwn = () =>
    new OwnFiles({
      files: app().paths.files,
      chats: made().chats,
      writes: app().writes,
      now: app().now,
      place,
      versions: new FileVersions({ db: app().db, writes: app().writes, now: app().now }),
    });
  const carryDeps = () => ({
    files: app().paths.files,
    db: app().db,
    writes: app().writes,
    now: app().now,
    own: carryOwn(),
    harness: made().harness,
  });

  const areas: Area[] = [
    // The engine's lines of words, first of all: the shipped ones as the area mounts, before any other runs the engine, and the user's own in force once the turn lane can read the files.
    { name: "history-lines", mount: async () => void (await installHistoryLines(shippedTexts())), mounted: () => installLines() },
    appArea({
      opened: (at) => {
        // Never open signed threads on the ordinary, unguarded lane.
        if (!retention && ["retention_owner", "retention_store", "retention_alias", "retention_original", "talk_authorization"]
          .some(table => at.db.query(`SELECT 1 FROM ${table} LIMIT 1`).get())) throw new Error("unavailable");
        opened = at;
        if (!retention && options.seat !== false) mountEarlierReader(at, async (chat, signal) => {
          const host = door.lumiverse(), lane = made(), user = at.auth.owner;
          if (!host || !user || lane.writes !== at.writes) throw Error("unavailable");
          const account = await checkInstallation(at, signal, request, clock);
          if (chat !== null) {
            const selected = await host.reads.chat(chat);
            if (!selected || selected.id !== chat || selected.user !== user ||
                selected.metadata.branched_from || selected.metadata.branch_at_message) throw Error("forbidden");
          }
          const current = () => {
            const session = host.session.state();
            return account.current() && session.state === "signed-in" && session.user === user &&
              at === app() && lane === made() && host === door.lumiverse();
          };
          if (!await account.unchanged() || !current()) throw Error("unavailable");
          return current;
        });
      },
      // What the files name that runs a command or calls out is listed as waiting when RPE starts.
      listing,
      settings: (at) => {
        const owner = at.config.lumiverse.user ?? "";
        return {
          levels: settingLevels,
          everyLevel,
          connections: async () => (await made().harness.models.list(owner)).connections.map((c) => ({ id: c.id, name: c.name })),
          // The definitions in force for a chat (none: as a new chat takes them), whose names the settings set per agent are listed under.
          definitions: async (user: string, chat: string | null) => (await made().harness.definitions.list(scope(user, chat ?? NO_CHAT))).map((d) => d.name),
          unread: (user: string, chat: string | null) => unreadSettingsFor(made().harness, chat === null ? { user } : scope(user, chat)),
          carry: async (user: string, chat: string | null, only) => {
            const own = carryOwn();
            const loc = own.locationOf(user, chat);
            const atScope = chat === null ? { user } : scope(user, chat);
            return await carryScope({ ...carryDeps(), own }, user, atScope, loc, only);
          },
          folderSettings: folderSettingsStore({ files: app().paths.files, own: carryOwn }),
        };
      },
      // The web app's sign-in with a Lumiverse account asks Lumiverse through the door.
      accounts: door.accounts,
      // Every session's store in a backup the app makes, copied through RPH: through the connection that holds it open where one does.
      stores: {
        retained: () => retainedBackup(app().db, app().auth.owner),
        admit: () => admitBackup(app()),
        owns: (path) => storeOf(path) !== null,
        copy: async (path, to) => {
          const owner = storeOf(path);
          return owner !== null && (await made().harness.sessions.copyStore(owner, to)).copied;
        },
      },
      // The Runtime page's timings: the latest turns' moments, as the turn lane keeps them, of one chat or the newest across chats.
      turns: async (user, chat, limit) => {
        const runs = made().runs;
        const out: TurnTimes[] = [];
        for (const c of chat === null ? runs.chats(user) : [{ chat, last: Number.POSITIVE_INFINITY }]) {
          const oldest = out.length < limit ? Number.NEGATIVE_INFINITY : (out[limit - 1]?.received ?? Number.NEGATIVE_INFINITY);
          if (c.last < oldest) break;
          for (const r of runs.ofChatKept(user, c.chat, limit)) out.push({ chat: c.chat, turn: r.turn, received: r.received, started: r.started, firstWord: r.firstWord, released: r.released, ended: r.ended, intent: r.intent, thinking: r.thinking, intake: r.intake, wait: r.wait });
          out.sort((a, b) => b.received - a.received);
        }
        return out.slice(0, limit);
      },
    }),
    storeArea(),
    loreArea(() => ({
      store: made().store,
      turns: made().loreTurns,
      indexing: { index: made().loreIndex, jobs: made().harness.jobs, definitions: made().harness.definitions, scope: (user, chat) => scope(user, chat) },
      secrecy: { settingsFor: made().secretSettings, wording: made().secretMarks, log: (message) => made().env.log.warn(message) },
      proposals: proposals(),
      projection: made().projection,
    })),
    ifaceArea(() => ({ store: made().store })),
    // The Assistant's settings; its tools are the turn lane's to offer a talk.
    assistantArea(),
    migrateArea({
      identifier: EXTENSION_IDENTIFIER,
      // His own file at the global level of the tree, written as he writes one on the Files page: `path` below the level's folder (`.agents/x.md`).
      writeAsUser: (user, path, text) => {
        const own = new OwnFiles({ files: app().paths.files, chats: made().chats, writes: app().writes, now: app().now });
        return own.writeAsUser(user, own.locationOf(user, null), `${MOUNTS.global}${path}`, "global", text);
      },
      // His answer to a paused chat lands the held turns' changes through the turn lane's store.
      store: () => made().store,
      // The global level's folders of agents, skills and prompt parts, where his carried files go.
      folders: { agents: GLOBAL_FOLDERS.agents, skills: GLOBAL_FOLDERS.skills, prompts: GLOBAL_FOLDERS.prompts },
    }),
    goingBackArea({
      identifier: EXTENSION_IDENTIFIER,
      // The engine books' press reaches Lumiverse through the door, once RPE is set up for one.
      door: () => {
        const parts = door.lumiverse();
        return parts === null ? null : { books: () => parts.reads.books(), chats: () => parts.reads.chats(), entries: (book) => parts.reads.entries(book), removeBook: (user, book) => parts.writes.removeBook(user, book) };
      },
    }),
    // The tree lays the shipped files before the areas after it read them.
    treeArea(() => ({
      chats: made().chats,
      suggestions: made().suggestions,
      turning,
      // With no chat named, the stack the shipped and global levels give: a chat that is never placed has no levels of its own.
      stack: (user, chat, agent, run) => made().harness.definitions.stack(scope(user, chat ?? NO_CHAT), agent, run === undefined ? undefined : { run }),
      // A part as RPH renders it for the chat, with the values of its last use there, for the Files page's preview.
      preview: async (user, chat, kind, name, text) => {
        const at = scope(user, chat ?? NO_CHAT);
        const { parts } = made().harness;
        const [part, values] = await Promise.all([parts.preview(at, kind, name, text), parts.lastFields(at, kind, name)]);
        return { part, values: values ?? null };
      },
      apply,
      place,
      ...harness,
      // A deleted chat's turns, changes and snapshots go the store's own way: kept where a branch reads them.
      // The snapshots of a living chat's folds are derived: the fold makes them again when next due, every answer the same.
      // The vectors of search by meaning and the state search's tokens are derived too: kept in the index file, made again from their sources when next searched.
      derived: [
        { name: "snapshots", keeps: ["snapshot"], drop: async (user, chat) => void (await app().writes.run(() => made().store.user(user).dropSnapshots(chat), "dropping a chat's snapshots")) },
        { name: "search by meaning", keeps: [], held: (user, chat) => made().meaning.held(user, chat), drop: (user, chat) => made().meaning.dropChat(user, chat) },
        { name: "state search", keeps: [], drop: async (user, chat) => void (await made().stateIndex.forget(user, chat)) },
      ],
      dropStored: (user, chat) => app().writes.run(() => made().store.user(user).deleteChat(chat), "removing a deleted chat's turns"),
      // What RPH itself makes of the files of a chat's view, for the Files page.
      guidance: (user, chat) => {
        const at = scope(user, chat ?? NO_CHAT);
        const { definitions, external, rules } = made().harness;
        return {
          rules: () => rules.list(at),
          definitions: () => definitions.list(at),
          stack: (agent) => definitions.stack(at, agent),
          // What the files name that runs or calls out, the hooks in force among them, as RPH lists it.
          external: () => external.list(at),
          // Every problem RPH finds in the files it reads for the view, a hooks file that will not parse among them.
          problems: () => made().harness.problems(at),
        };
      },
      written: async (saved) => {
        await listing.written(saved);
        if (isHistoryFile(saved.path)) await installLines();
      },
    })),
    ...(retention ? [retentionArea((at, stop) => retention(at, stop, {
      check: () => checkInstallation(at, stop, request, clock),
      async chat(id, signal) {
        const lane = made(), host = door.lumiverse(), user = at.auth.owner;
        if (!host || !user || lane.writes !== at.writes) throw new Error("unavailable");
        const account = await checkInstallation(at, AbortSignal.any([stop, signal]), request, clock);
        const selected = await host.reads.chat(id);
        if (!selected || selected.id !== id || selected.user !== user ||
            selected.metadata.branched_from || selected.metadata.branch_at_message) throw new Error("forbidden");
        const current = () => {
          const session = host.session.state();
          return account.current() && session.state === "signed-in" && session.user === user &&
            at === app() && lane === made() && host === door.lumiverse();
        };
        if (!current()) throw new Error("forbidden");
        // The sign-in check has its own deadline. A played turn instead
        // follows the lifetime of the selected account and socket.
        const identity = host.session.state();
        const attached = () => {
          const now = host.session.state();
          return !stop.aborted && !at.builds.stopping.aborted && identity.state === "signed-in"
            && now.state === "signed-in" && now.signedInAt === identity.signedInAt && now.user === user
            && host.events.open && at.auth.owner === user && at.config.lumiverse.user === user
            && at === app() && lane === made() && host === door.lumiverse();
        };
        return { current, attached, async place() {
          if (!current()) throw new Error("forbidden");
          await lane.place(user, id);
          if (!current()) throw new Error("stale");
        } };
      },
    }))] : []),
    turn.area,
    // Carry renamed definition names and per-agent settings from config files into agent folders and profile folders once at install, and record the comparison report.
    {
      name: "carry",
      mounted: async (at) => {
        const user = at.config.lumiverse.user;
        if (user === null) return;
        try {
          await carryMovedNames({ files: app().paths.files, own: carryOwn(), chats: made().chats, log: at.log }, user);
        } catch (error) {
          at.log.warn("Renamed definition names could not be carried at start.", { error: error instanceof Error ? error.message : String(error) });
        }
        try {
          await runInstallCarry({ ...carryDeps(), chats: made().chats, log: at.log }, user);
        } catch (error) {
          at.log.warn("Per-agent settings could not be carried at start.", { error: error instanceof Error ? error.message : String(error) });
        }
      },
    },
    // The Agents page: his definitions with what each runs on, the tools an agent's requests declare, how each skill stands before each, the workflows in force
    // and what each agent is handed, as the harness gives them; each skill's whole text counted in tokens as the chat counts them, which is what `always` adds
    // to every call, and its brief's, which is what `brief` adds.
    agentsArea(() => ({
      definitions: made().harness.definitions,
      scope: (user, chat) => scope(user, chat ?? NO_CHAT),
      skillSizes: async (user, chat, names) => {
        const guidance = loadGuidance(made().files, scope(user, chat ?? NO_CHAT));
        const count = tokenCount((await settings(user, chat ?? NO_CHAT)).charsPerToken);
        const movedNames = await readMovedNames(app().paths.files);
        const oldSkillsFor = (canonical: string): string[] =>
          Object.entries(movedNames.skills ?? {}).flatMap(([from, to]) => (to === canonical ? [from] : []));
        const found = await Promise.all(
          names.map(async (name) => {
            let skill = await guidance.skill(name);
            if (skill === undefined) {
              for (const oldName of oldSkillsFor(name)) {
                skill = await guidance.skill(oldName);
                if (skill !== undefined) break;
              }
            }
            return [name, skill] as const;
          }),
        );
        return new Map(
          found.flatMap(([name, skill]) => {
            if (skill === undefined) return [];
            // A brief as RPH reads it (`Skill.brief`): its header's `brief:`, trimmed, where it holds any words.
            const brief = typeof skill.header.brief === "string" ? skill.header.brief.trim() : "";
            return [[name, { description: skill.description, level: skill.source.level, tokens: count(skill.body), ...(brief !== "" ? { briefTokens: count(brief) } : {}) }] as const];
          }),
        );
      },
      carryReport: (user, chat) => carryReportOf(app().db, user, chat),
      markCarryReportSeen: (user, chat) => markCarryReportSeen(app().writes, user, chat),
      filesRoot: app().paths.files,
      own: carryOwn,
      toolRights: async (user, chat) => {
        const at = scope(user, chat ?? NO_CHAT);
        const tools = await made().env.tools.all(at);
        const map = new Map<string, Pick<HostTool, "right" | "rightStates">>();
        for (const { name, right, rightStates } of tools) if (right !== undefined) map.set(name, { right, ...(rightStates && { rightStates }) });
        return map;
      },
      beforeFirstTurnAfterUpdate: (user, chat) => {
        const updateAt =
          app()
            .db.query<{ at: number | null }, [string]>("SELECT MAX(at) AS at FROM tree_default WHERE user = ?")
            .get(user)?.at ?? 0;
        if (updateAt <= 0) return false;
        const runs = made().runs;
        if (chat !== null) {
          const latest = runs.ofChatKept(user, chat, 1)[0];
          return latest === undefined || latest.received < updateAt;
        }
        const chats = runs.chats(user);
        const latestGlobal = chats.reduce((max, c) => Math.max(max, c.last), 0);
        return latestGlobal < updateAt;
      },
    })),
    bootstrapArea({
      turns: made,
      carried: async (app, user) => (lastReport(app.db, user)?.imports ?? []).filter((c) => c.outcome === "imported" || c.outcome === "replaced").map((c) => c.chatId),
    }),
    castArea(() => ({
      store: made().store,
      files,
      settings: async (user, chat) => (await settings(user, chat)).cast,
      // How a refusal of a name the world lacks offers the nearest, as the chat sets it for the engine's tools.
      near: async (user, chat) => (await settings(user, chat)).engine,
      sources: made().sources,
      // How large what waits for a character's agent is, counted as the chat counts tokens.
      tokens: async (user, chat) => tokenCount((await settings(user, chat)).charsPerToken),
      // What a mind is judged grown by: the size of a mind its own agent is handed whole, as the chat sets it.
      start: async (user, chat) => (await settings(user, chat)).castStart,
      // The chat's jobs, as the cast's facts read them: what a job of a character's own agent has in hand is not shown as waiting.
      jobs: made().castJobs,
      // A character's session on its sheet: the chat's standing sessions and the definitions in force, as the harness has them.
      standing: (user, chat) => made().harness.sessions.standing(user, chat),
      definitions: (user, chat) => made().harness.definitions.list(scope(user, chat)),
      // The parts in force for a run that lay out the views of those on stage (`cast:stage(…)`), as the turn's own views are laid out.
      layouts: (at, names) => castLayouts(loadGuidance(made().files, at), names),
    })),
    // What changed since a head of the company last worked, as its standing session is handed it at each stretch: from the store, a turn's reply as saved by its runs, and the chat as the agents' chat_read reads it.
    companyArea(() => ({
      store: made().store,
      files: made().files,
      reply: (user, turn) => {
        const run = made().runs.reply(user, turn);
        return run === null || run.released === null ? null : { text: run.saved ?? run.base + run.reply, at: run.released };
      },
      chat: () => door.lumiverse()?.chat ?? null,
      // The chat's off-screen scenes, for the gm's view of who is due and for holding them while he is away.
      jobs: () => made().harness.jobs,
      runs: () => made().harness.live,
      log: made().env.log,
    })),
    storyArea(() => ({
      store: made().store,
      files,
      settings: async (user, chat) => (await settings(user, chat)).story,
      // The history window the last prompt kept and the story so far at the head, as the next briefing works them out.
      window: (user, chat) => made().lane.windowOf(user, chat),
      soFar: (user, chat) => made().lane.soFarAt(user, chat),
      // Old messages hidden in Lumiverse by RPE: its status and Unhide all, on the Story page.
      hide: made().hide,
      // The places' settings for the chat, and the lore a place is bound to, each entry as Lumiverse holds it now.
      places: { settings: async (user, chat) => (await settings(user, chat)).places, sources: made().placeSources, cast: (user, chat, turn) => made().castKnowledge(user, chat, turn) },
      // The quests' settings for the chat: how many records a page of them holds.
      quests: async (user, chat) => (await settings(user, chat)).quests,
    })),
    worlds,
    build,
    playArea(() => ({
      store: made().store,
      worlds: worlds.service(),
      turning,
      guidance: RPE_GUIDANCE,
      texts: files,
      settings: async (user: string, chat: string) => {
        const s = await settings(user, chat);
        return { dueItems: s.engine.dueItems, editOps: s.engine.editOps, taps: s.taps, map: s.map };
      },
      requests: made().requests,
      // What RPE writes to Lumiverse through the door, once it is set up for a Lumiverse.
      lumiverse: () => lumiverse().writes,
      // A chat's own setting written to its RPE.yml as the Settings page writes one (the panels' tidy switch).
      writeChatSetting: (chat, key, value) => writeSetting({ settings: app().settings, levels: settingLevels }, { level: "chat", chat, key, value }),
      nextMessagePending: (user, chat) => made().nextMessage.pending(user, chat),
    })),
    door.area,
  ];

  return { areas, door, turns: turn.turns, settings: reader };
}
