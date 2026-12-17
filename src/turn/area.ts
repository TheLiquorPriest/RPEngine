// The turn lane's registration with the application (plan §4.1): its tables, its settings (RPH's among
// them), its routes, the lane itself built over the other areas' ports, and what it fills of the door's
// lanes: the tagged reply it plays, the changes it hears, the history window, the stretches a chat
// names, and the model layer's pass.
//
// What it takes from other areas is named in `TurnTakes`: the door's reads of Lumiverse and what a
// migration carried of a chat. The views an agent is given by name come from every area's `fills`,
// through the app's hook (`App.hooks.views`), not from one area's alone.

import { isDeepStrictEqual } from "node:util";
import type { Clock, CreateHarnessOptions } from "rp-harness";
import { HarnessClosed } from "rp-harness/helpers";
import type { Environment, Harness, HostUserScope, PromptMessage, RunScope } from "rp-harness/contract";
import type { WindowStep } from "../adapter/lumiverse/answer";
import { type Fields, loadGuidance } from "../app/guidance";
import { loreBooks } from "../adapter/lumiverse/books";
import type { ChatChange } from "../adapter/lumiverse/events";
import { connectionRoutes, externalRoutes, type App, type Area } from "../app";
import { NO_CHAT } from "../tree";
import type { CarriedPort, EngineDeps } from "../iface/kit";
import { mapRoutes } from "../iface/map/routes";
import { harnessSettings } from "../app/setting-list";
import type { LoreBooks, LoreProposals, ProjectionBooks } from "../lore";
import { MEANING_TABLE } from "../search/meaning";
import { Preparer, type Store } from "../store";
import { storyCoverage } from "../story";
import { firstHeld, historyWindowWithTokens, type WindowCut, type WindowSettings } from "../story/window";
import { takeAuthority } from "./authority";
import { mountCorrection } from "./correction-reader";
import { evidenceRoutes } from "./evidence-routes";
import { boardBinding } from "./board/mount";
import { buildTurns, MACHINE_CLOCK, openAppStore, type Turns, type TurnsOptions } from "./lane";
import { promptOf } from "./request";
import { FOLDER_KIND } from "./live-routes";
import { ownerWork } from "./work/reads";
import { workRoutes } from "./work-routes";
import { storeUsers } from "./kv";
import { jobRoutes } from "./job-routes";
import { JOB_KIND } from "./jobs";
import { REQUESTS_KIND } from "./requests";
import { TALK_KIND } from "./talk";
import { type TurnOps, turnOps, turnRoutes } from "./routes";
import { type RevisionOps, revisionOps, revisionViews } from "./revise";
import { reviseRoutes } from "./revise-routes";
import { sessionRoutes } from "./session-routes";
import { globalConfig, passConnection, TURN_SETTINGS, turnSettings, usageWeights, weighedConnections } from "./settings";
import { namedStretches } from "./stage";
import { assigningJob } from "./retention-job";
import { RETENTION_MIGRATIONS } from "./retention-tables";
import { HARNESS_MIGRATIONS, PROMPT_MIGRATIONS } from "./tables";
import { EMPTY_REPLY_KIND, leadConnection, NO_SESSION, type MigratedSource, TURN_HALTED_KIND, turnErrorWords } from "./turns";
import { WHOLE_FILES_KIND } from "./whole-files";
import { type UsageOps, usageOps, usageRoutes } from "./usage-routes";
import { CONNECTIONS_ANSWERS, WEB_SETTING_DEFS, webRoutes } from "./web";

type ActivityHost = { env: Environment; harness: Harness };
type Activity = "idle" | "busy" | "unknown";
const bindings = new WeakMap<Harness, ((host: ActivityHost, owner: () => string) => Activity) | null>();

/** One authenticated inventory per installation. Only the installed Harness can supply activity. */
export function bindHostActivity(turns: ActivityHost, current: () => HostUserScope | undefined, app?: Pick<App, "db" | "builds">): () => void {
  const { env, harness } = turns;
  if (bindings.has(harness)) throw new Error("Host activity already bound.");
  const unbind = () => { bindings.set(harness, null); };
  // Reserve the slot before consulting the host, including on unsuccessful installation.
  bindings.set(harness, null);
  const { id, authority } = env;
  const inventory = authority?.inventory;
  const activity = harness.activity;
  const scope = structuredClone(current());
  if (!scope || scope.host !== id || !authority || !inventory || !activity ||
      ![scope.host, scope.user, scope.principal, scope.generation, scope.grant?.space, scope.grant?.kind,
        scope.grant?.id, scope.grant?.rev, scope.grant?.digest].every(value => value?.trim())) {
    return unbind;
  }
  const installed = (host: ActivityHost, owner: () => string) => {
    const now = current();
    if (!now) return;
    if (host === turns && owner() === scope.user && bindings.get(harness) === read &&
        turns.env === env && turns.harness === harness && env.id === id && env.authority === authority &&
        authority.inventory === inventory && harness.activity === activity && isDeepStrictEqual(scope, now)) return now;
    unbind();
  };
  const read = (host: ActivityHost, owner: () => string): Activity => {
    const now = installed(host, owner);
    if (!now) return "unknown";
    // Jobs.list can initiate recovery. Check persisted work, including jobs
    // left by an earlier process, without loading records or starting work.
    // INDEXED BY deliberately refuses an installation missing the migration.
    if (app) {
      if (!app.builds.barred) return "unknown";
      const job = app.db.query("SELECT 1 FROM job INDEXED BY job_by_state WHERE user=? AND state IN ('queued','running') LIMIT 1").get(scope.user);
      if (!installed(host, owner) || !app.builds.barred) return "unknown";
      if (job) return "busy";
    }
    const result = activity.call(harness, now);
    if (!installed(host, owner)) return "unknown";
    if (result.state === "busy") {
      // Harness charges the exact pending owner start before assignJob.
      // Only that admission can be present while it reserves its own seat.
      return app && assigningJob(app.db) && result.uncheckpointed === 1
        && result.pendingWrites === 0 && result.unresolved === 0 ? "idle" : "busy";
    }
    return result.state === "idle" && result.uncheckpointed === 0 && result.pendingWrites === 0 && result.unresolved === 0 ? "idle" : "unknown";
  };
  bindings.set(harness, read);
  return unbind;
}

/** Keep the owner and installation mounted with the lane's live counts. */
export function recoveryActivity(turns: ActivityHost, owner: () => string, pending: () => number): () => Activity {
  const { env, harness } = turns;
  const user = owner();
  return () => {
    const count = pending();
    if (!Number.isSafeInteger(count) || count < 0) return "unknown";
    if (count) return "busy";
    if (owner() !== user || turns.env !== env || turns.harness !== harness) {
      bindings.set(harness, null);
      return "unknown";
    }
    try {
      return bindings.get(harness)?.(turns, owner) ?? "unknown";
    } catch {
      return "unknown";
    }
  };
}

/** What the turn lane takes from the composition. */
export interface TurnTakes {
  /** The door's parts, once it is set up for a Lumiverse (the adapter's reads, its chat port, Lumiverse's Stop); null before, or when RPE is not set up for one. */
  lumiverse: TurnsOptions["lumiverse"];
  /** What a migration carried of a chat, for its first briefing on RPE, over the store the lane made. */
  migrated(app: App, store: Store): MigratedSource;
  /** The lore's proposals, where an agent's suggestion about lore is kept for his approval. */
  proposals: () => Pick<LoreProposals, "suggested">;
  /** What RPE writes to his books for the projection book, through the door's writes once it is set up for a Lumiverse. */
  projectionBooks: ProjectionBooks;
  clock?: Clock;
  /** A migrated turn's record as the old engine kept it, for the agents (the composition reads it from the migration's records). */
  carried?: (app: App) => CarriedPort;
  /** The world service Build's routes call, for the agents' world tools (the worlds area's `service()`). */
  worlds?: (app: App) => NonNullable<EngineDeps["worlds"]>;
  /** Tests only: the models agents run on, in place of the model layer's, and RPH's ids. */
  harness?: Pick<CreateHarnessOptions, "models" | "ids">;
  /** Tests only: RPE as a build before RPH's seat ran, with no database for RPH's root sessions. */
  seat?: false;
  /** Tests only: skip resuming jobs on the internal harness at startup. */
  resumeOnStart?: false;
  /** Tests only: RPH's resume as the lane reaches it, in place of the seam over the pinned harness. */
  resumes?: TurnsOptions["resumes"];
}

/** What the turn and usage routes read, as functions, once the routes are made: what the Assistant's tools of turns and usage call. */
export interface TurnReads {
  turns: TurnOps;
  usage: UsageOps;
}

/** The turn area, and the lane it builds when it is mounted. */
export interface TurnArea {
  readonly area: Area;
  /** The turn lane and the harness, once mounted; null before. */
  turns(): Turns | null;
  /** The revisions of past turns, over the lane, once mounted (plan 3.2.2 build 4 §2.1.10): what the Assistant's family of revisions calls. */
  revisions(): RevisionOps | null;
}

export function turnArea(takes: TurnTakes): TurnArea {
  const clock = takes.clock ?? MACHINE_CLOCK;
  let app: App | null = null;
  let turns: Turns | null = null;
  /** The pass over the chats whose states this build cannot use yet, once mounted (`src/store/prepare.ts`). */
  let preparer: Preparer | null = null;
  let disconnectActivity: (() => void) | undefined;

  async function closeLane() {
    disconnectActivity?.();
    disconnectActivity = undefined;
    try {
      turns?.lane.stopping();
      await preparer?.stop();
      await turns?.lane.prepared();
      await turns?.trace.close();
    } finally {
      await turns?.harness.close();
    }
  }

  /** The routes' own reads, made when the routes are. */
  let reads: TurnReads | null = null;
  /** The revisions of past turns, made when the lane is. */
  let revisions: RevisionOps | null = null;
  let correction: ReturnType<typeof mountCorrection> | undefined;
  const made = (): Turns => {
    if (turns === null) throw new Error("RPE's turn lane is not mounted yet.");
    return turns;
  };
  const owner = (): string => app?.config.lumiverse.user ?? "";
  /**
   * By chat, the changes Lumiverse told of it that wait while RPE makes the chat ready for this build (`Preparer.ready`): each is
   * handed to the lane after the one before it, in the order told, so none is folded on RPE's thread meanwhile and none overtakes another.
   */
  const told = new Map<string, Promise<void>>();
  const talks = new Set<Promise<void>>();
  let finishing: Promise<void> | undefined;
  let history: Promise<void> | undefined;
  const changed = (change: ChatChange): void => {
    // Settlement and edits remain ordered during a provisional hold. Either
    // invalidates the sample, even when its write settles before the count.
    if (app?.builds.stopping.aborted) return;
    app?.builds.admitted();
    const before = told.get(change.chat);
    if (before === undefined && (preparer?.preparing(owner(), change.chat) ?? null) === null) {
      made().lane.changed(change);
      return;
    }
    const next = (before ?? preparer?.ready(owner(), change.chat) ?? Promise.resolve())
      .then(() => made().lane.changed(change))
      .catch((error: unknown) => app?.log.error("A change Lumiverse told of could not be handed on once its chat was ready.", { chat: change.chat, change: change.kind, error: error instanceof Error ? error.message : String(error) }));
    told.set(change.chat, next);
    void next.finally(() => {
      if (told.get(change.chat) === next) told.delete(change.chat);
    });
  };
  /** A chat's settings as its levels' config files set them, read outside any session. */
  const chatSettings = (chat: string) => turnSettings(made().files, { user: owner(), chat, session: NO_SESSION }, made().env.log);
  /** Cuts the history window on `path`, enforcing `window.tokens` via `harness.models.count` against the lead's connection when set. */
  const cutWindow = (chat: string, path: readonly WindowStep[], window: WindowSettings, lead: string | null, held: ReadonlySet<string>): Promise<WindowCut> =>
    historyWindowWithTokens(path, window, held, async (counted, baseFirst) => {
      const parts = takes.lumiverse();
      if (parts === null) return null;
      const loaded = await parts.reads.messagesById(chat, counted.slice(baseFirst).map((m) => m.id));
      const byId = new Map(loaded.map((m) => [m.id, m] as const));
      const prompt: PromptMessage[] = counted.slice(baseFirst).map((m) => {
        const msg = byId.get(m.id);
        return { role: msg?.role ?? (m.user ? "user" : "assistant"), content: msg?.text ?? "" };
      });
      const scope = { user: owner(), chat, session: NO_SESSION };
      const { models, definitions } = made().harness;
      const cache = new Map<number, number>();
      let connection: string | null = null;
      const countFrom = async (from: number): Promise<number> => {
        const hit = cache.get(from);
        if (hit !== undefined) return hit;
        const count = await models.count(scope, connection, prompt.slice(from - baseFirst));
        cache.set(from, count);
        return count;
      };
      try {
        connection = await leadConnection(definitions, scope, lead);
        await countFrom(baseFirst);
      } catch (error) {
        app?.log.warn("The history window's token count could not be read from the lead's model; keeping the message window alone.", { chat, error: error instanceof Error ? error.message : String(error) });
        return null;
      }
      return countFrom;
    });

  /**
   * The messages the story record covers, for the window's hold: read along `turn`'s own line (the turn the coming one follows, so a
   * swipe's hold is the state its parent left and never the replaced attempt's records), or at the chat's head with `turn` undefined;
   * none at the world's start (`turn` null), or for a chat RPE has not played, which has no record.
   */
  const covered = (chat: string, turn?: string | null): ReadonlySet<string> => {
    const { store } = made();
    if (turn === null || store.user(owner()).chat(chat) === null) return new Set();
    return storyCoverage({ store, user: owner(), chat, turn: turn ?? null }).covered;
  };
  /** The user's books as the lore reads them: through the door's reads and its search index, once it is set up for a Lumiverse. */
  const booksNow = (): LoreBooks => {
    const parts = takes.lumiverse();
    if (parts === null) throw new Error("RPE is not set up for a Lumiverse, so it has no books to read.");
    return loreBooks(parts.reads, owner(), parts.feed);
  };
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

  const area: Area = {
    name: "turn",
    tables: [
      { area: "prompt", migrations: PROMPT_MIGRATIONS },
      { area: "harness", migrations: HARNESS_MIGRATIONS },
      { area: "retention", migrations: RETENTION_MIGRATIONS },
    ],
    settings: [...harnessSettings(), ...TURN_SETTINGS, ...Object.values(WEB_SETTING_DEFS)],
    liveKinds: [REQUESTS_KIND, FOLDER_KIND, JOB_KIND, EMPTY_REPLY_KIND, TURN_HALTED_KIND, TALK_KIND, WHOLE_FILES_KIND],
    fills: {
      // What a revision's run reads by name (`turn:revised`, `turn:lived`): null for any other name, and before the lane is mounted.
      views: async (scope, agent, ref) => (turns === null ? null : await revisionViews(turns.lane.revisionViewDeps())(scope, agent, ref)),
      // A chat a route that keeps or changes something of it names is taken on before the route answers (`chatTaker`, `takesChat`): its
      // row and its folders, by what Lumiverse says of it.
      chatNamed: async (user, chat) => {
        await made().take(user, chat);
      },
      // A chat a route names waits while RPE makes its states ready for this build, and is taken next.
      chatReady: async (user, chat) => {
        await preparer?.ready(user, chat);
      },
      // How far it is, which a page whose read waits is told.
      chatPreparing: (user, chat) => preparer?.preparing(user, chat) ?? null,
      // What the routes of a chat's turns and of the usage read, as functions, which the Assistant's tools of turns and usage call as the
      // pages do; and the revisions of past turns, which the Assistant's family of revisions calls.
      assistant: {
        correctionPreview: () => correction,
        turnReads: () => {
          if (reads === null) throw new Error("The turn routes are not made yet.");
          return reads;
        },
        revise: () => {
          if (revisions === null) throw new Error("RPE's turn lane is not mounted yet.");
          return revisions;
        },
      },
      door: {
        // A generation in a chat RPE is making ready for this build waits for it, as a page's read does, and for the chat's changes told
        // before it and waiting with it, so it overtakes none; a generation stopped meanwhile waits no more, and its run ends at once
        // (the lane begins nothing for a stopped one). Its start is a link of the chat's chain of changes told (`told`), so a change told
        // after it is handed on once its turn is under way, as when nothing waits, and waits for every change told before it too.
        turns: {
          play: async (turn, out, signal) => {
            if (app?.builds.barred) throw new Error(app.stoppingWords);
            app?.builds.admitted();
            const chat = turn.tag.chat;
            const before = told.get(chat);
            if (before === undefined && (preparer?.preparing(owner(), chat) ?? null) === null) return await made().lane.play(turn, out, signal);
            const stopped = Promise.withResolvers<void>();
            if (signal.aborted) stopped.resolve();
            else signal.addEventListener("abort", () => stopped.resolve(), { once: true });
            let played: Promise<void> | undefined;
            const begun = Promise.race([Promise.all([preparer?.ready(owner(), chat), before]), stopped.promise]).then(() => {
              played = made().lane.play(turn, out, signal);
            });
            const link = Promise.all([begun.catch(() => undefined), before]).then(() => undefined);
            told.set(chat, link);
            void link.finally(() => {
              if (told.get(chat) === link) told.delete(chat);
            });
            await begun;
            await played;
          },
        },
        changes: { changed, reopened: () => {
          app?.builds.admitted();
          made().lane.reopened();
        } },
        // The history window on the chat's settings: the first history message the prompt keeps; with both bounds off the chat's path is
        // never read, nor where the token bound is off and the prompt's history spans no more than the message window (on receipt), which
        // it keeps whole. Its hold reads the record the coming turn starts from: the turn it follows.
        window: async (ask) => {
          const { lead, window } = await chatSettings(ask.chat);
          if (window.size === null && window.tokens === null) return null;
          if (window.tokens === null && ask.span !== undefined && ask.span() <= window.size!) return null;
          return (await cutWindow(ask.chat, await ask.path(), window, lead, covered(ask.chat, (await ask.follows())?.turn ?? null))).first;
        },
        // The window as a page shows it, read at the chat's head: whether it is on, the first message the prompt holds past its cut (`firstHeld`:
        // where agents may read hidden messages, past the hidden ones after it), and what the story has covered.
        windowView: async (chat, path) => {
          const { lead, window, hiddenReadable } = await chatSettings(chat);
          const held = covered(chat);
          if (window.size === null && window.tokens === null) return { on: false, first: null, covered: held };
          const cut = (await cutWindow(chat, path, window, lead, held)).first;
          const kept = cut === null ? 0 : path.findIndex((m) => m.id === cut.id);
          const at = kept < 0 ? kept : firstHeld(path, kept, hiddenReadable);
          const first = at === kept ? cut : (path[at] ?? null);
          return { on: true, first: first === null ? null : { id: first.id, index: first.index }, covered: held };
        },
        // Where a turn not yet begun will start on the question's path, from RPE's own store alone (R-5): the hidden marks it holds laid on
        // the path. A chat RPE is making ready for this build waits for it, as a generation does, so the question folds nothing the pass is
        // about to store; and a long fold runs on a worker (`afar`), so the question never stalls other chats. The door's secrecy, its
        // window and the receipt's own check read the state this left held, and fold nothing more.
        start: async (ask) => {
          await preparer?.ready(owner(), ask.chat);
          const { store } = made();
          return await store.afar(() => store.user(owner()).turnStart(ask.chat, ask.path, ask.point));
        },
        hiddenReadable: async (chat) => (await chatSettings(chat)).hiddenReadable,
        // The messages RPE hid in Lumiverse and holds as its own, from its record (plan 3.2.1 item 11).
        rpeHidden: async (chat) => made().hide.rpeHidden(owner(), chat),
        storyFrom: async (chat) => (await chatSettings(chat)).storyFrom,
        ranges: async (chat, turn) => await made().store.afar(() => namedStretches(made().store, owner(), chat, turn, made().prompts.keptAt(owner(), chat, turn))),
        summarized: async (chat) => made().prompts.summarized(owner(), chat),
        // `chat_search` by meaning: the chat's messages in the index of vectors (`src/search/meaning.ts`), on his embedding connection.
        meaning: (chat, text, limit, docs) => made().meaning.nearest(owner(), chat, "chat", text, limit, docs),
        // The prompt RPE passed on for the attempt a regenerate or a swipe replaces: the turn tied to the message as the chat's path shows
        // it (its newest attempt where the path no longer holds it), as its request record keeps it; null where none is kept.
        replaced: async (tag) => {
          const message = tag.target.message;
          if (message === null) return null;
          const s = made().store.user(owner());
          const turn = s.path(tag.chat).find((e) => e.message === message)?.turn ?? s.swipes(tag.chat, message).at(-1)?.id ?? null;
          const kept = turn === null ? null : made().prompts.carried(owner(), turn);
          return kept === null || kept.prompt === null ? null : { prompt: kept.prompt, layout: kept.layout };
        },
        // The model layer's pass, given the user this RPE belongs to: the door names no user of its own.
        models: { pass: (request, sink, signal) => made().harness.models.pass(owner(), request, sink, signal) },
        passConnection: () => (app === null ? null : passConnection(app.paths.files, app.log)),
        // A passed request's failure in the shipped file's words, from the levels every chat shares; its key alone where it has none or cannot be read.
        passWords: async (key, fields) => {
          try {
            const part = await loadGuidance(made().files, { user: owner() }).part("reply-errors");
            return (part?.format === "lines" ? part.line(key, fields) : undefined) ?? key;
          } catch {
            return key;
          }
        },
        // What a store of Lumiverse's holds, in the shipped file's words (`.prompts/store-lines.md`); its name alone where the file has none or cannot be read.
        storeLine: async (store) => {
          try {
            const part = await loadGuidance(made().files, { user: owner() }).part("store-lines");
            return (part?.format === "lines" ? part.line(store, {}) : undefined) ?? store;
          } catch {
            return store;
          }
        },
        // The Author's model's room for a chat's prompt (plan §4.2): its window as the model layer gives it, less the reply's room (the
        // request's own, else RPH's room kept for the answer); the model layer's count of a prompt as the Author's model takes it; and
        // whether the story record covers messages.
        room: async (chat, reply) => {
          const scope = { user: owner(), chat, session: NO_SESSION };
          const settings = await chatSettings(chat);
          const { models, definitions } = made().harness;
          const connection = await leadConnection(definitions, scope, settings.lead);
          const limits = await models.limits(owner(), connection);
          const window = limits.contextWindow?.tokens ?? null;
          return {
            room: window === null ? null : window - (reply ?? settings.reserve),
            count: async (prompt) => models.count(scope, connection, promptOf(prompt as Parameters<typeof promptOf>[0], limits.pictures?.takes === true).messages),
            covered: async (ids, turn) => {
              const held = covered(chat, turn);
              return ids.every((id) => held.has(id));
            },
          };
        },
      },
    },
    async mount(at) {
      app = at;
      // The index file's table of vectors for search by meaning (`src/search/meaning.ts`), made by the index's own writer.
      await at.index.table(MEANING_TABLE);
      const store = openAppStore(at);
      const options: TurnsOptions = {
        store,
        lumiverse: takes.lumiverse,
        books,
        migrated: takes.migrated(at, store),
        clock,
        views: at.hooks.views,
        jobTools: at.hooks.jobTools,
        proposals: takes.proposals,
        projectionBooks: takes.projectionBooks,
        ...(takes.harness !== undefined ? { harness: takes.harness } : {}),
        ...(takes.seat === false ? { seat: false as const } : {}),
        ...(takes.resumeOnStart === false ? { resumeOnStart: false as const } : {}),
        ...(takes.resumes !== undefined ? { resumes: takes.resumes } : {}),
        ...(takes.carried !== undefined ? { carried: takes.carried(at) } : {}),
        ...(takes.worlds !== undefined ? { worlds: takes.worlds(at) } : {}),
      };
      const authority = await takeAuthority(at, store);
      try {
        turns = buildTurns(at, { ...options, authority });
        if (turns.authority) {
          await turns.authority.activate();
          disconnectActivity = bindHostActivity(turns, turns.authority.current, at);
        }
        // Listing wakes interrupted jobs. Wait until the configured lane
        // has activated before allowing recovery to open any sessions.
        if (options.resumeOnStart !== false) for (const user of storeUsers(at.db)) {
          if (user !== at.auth.owner) continue;
          turns.harness.jobs.list({ user, limit: 1 }).catch((error: unknown) =>
            at.log.error("The jobs interrupted by a restart could not be listed.", { user, error: error instanceof Error ? error.message : String(error) }));
        }
        at.routes.add("connections", connectionRoutes(turns.harness.models, turns.harness.jobs, owner, at.log));
        at.routes.add("external", externalRoutes({ external: turns.harness.external, owner, scope: (user, chat) => ({ user, chat: chat ?? NO_CHAT, session: NO_SESSION }), log: at.log }));
        const { env, harness, lane, runs } = turns;
        at.stoppingWords = await turnErrorWords(turns.files, { user: owner(), chat: NO_CHAT }, "rpe_stopping");
        at.builds.stopping.addEventListener("abort", () => lane.stopping(), { once: true });
        // A talk may give its caller a storage receipt before the work and final save end. Follow the
        // host's actual talk promise, even when it is no longer listed as a live run.
        const talk = harness.talk;
        if (talk !== undefined) {
          harness.talk = async (...args) => {
            if (at.builds.barred) throw new HarnessClosed("talk", at.stoppingWords ?? "");
            at.builds.admitted();
            const work = talk(...args);
            talks.add(work);
            try {
              await work;
            } finally {
              talks.delete(work);
            }
          };
        }
        const installed = turns.authority;
        const original = owner();
        const pending = () => {
          const known = runs.going + lane.activity + told.size + talks.size + (finishing === undefined ? 0 : 1);
          if (known) return known;
          if (!installed) return harness.live.running(owner()).length;
          // Recheck after the barred snapshot as well. Never redirect a
          // probe to a replacement owner, even if the setting changes back.
          if (owner() !== original) disconnectActivity?.();
          else if (installed.current()?.user === original) return 0;
          return -1;
        };
        at.builds.pending(pending);
        if (installed) {
          at.builds.recoveryActivity(recoveryActivity(turns, owner, pending), "paired");
        } else {
          let closed = false;
          disconnectActivity = () => { closed = true; };
          // Listing jobs would wait for startup recovery. Read the queue in place, counting
          // running jobs even when RPH's switches keep the next queued job from starting.
          const count = at.db.query<{ n: number }, [string, string]>(`
            SELECT count(*) AS n FROM job INDEXED BY job_by_state
            WHERE user = ? AND state IN ('running', 'queued')
              AND (state = 'running' OR NOT EXISTS (
                SELECT 1 FROM kv WHERE user = ? AND key = 'jobs/switches'
                  AND (json_type(value, '$.off') = 'true' OR json_type(value, '$.held') = 'true')
              ))`);
          const activeJobs = () => {
            if (closed || owner() !== original || turns?.env !== env || turns?.harness !== harness) return -1;
            return count.get(original, original)!.n;
          };
          at.builds.counts(activeJobs);
          at.builds.recoveryActivity(() => {
            const jobs = activeJobs();
            if (jobs < 0) return "unknown";
            return jobs > 0 || pending() > 0 ? "busy" : "idle";
          }, "legacy");
        }
        if (!installed && options.resumeOnStart !== false && original && at.auth.owner === original) {
          const active = () => turns?.harness === harness && !at.builds.barred && !at.builds.stopping.aborted &&
            owner() === original && at.auth.owner === original;
          const track = (work: Promise<void>) => {
            at.builds.admitted();
            talks.add(work);
            void work.catch(error => {
              if (active()) at.log.error("An interrupted Assistant thread could not be resumed.", {
                error: error instanceof Error ? error.message : String(error),
              });
            }).finally(() => talks.delete(work));
          };
          const local = turns.talks;
          at.builds.afterReturn(() => {
            if (active()) track(local.recover(original, at.config.live, active, track));
          });
        }
        const shared = () => globalConfig(at.paths.files, at.log);
        // The weights of the weighted figure, read as a page asks. The connections are listed only where one is given weights of its own, to find by its id the name its calls carry; where they cannot be listed, the weights set under a name still hold.
        const weights = async (user: string) => {
          const read = shared();
          if (weighedConnections(read).length === 0) return usageWeights(read, []);
          const listed = await harness.models.list(user).catch((error: unknown) => {
            at.log.warn("The connections could not be listed to weigh each one's calls by its own weights; those set under a connection's id are passed over for this read.", { error: error instanceof Error ? error.message : String(error) });
            return { connections: [] };
          });
          return usageWeights(read, listed.connections);
        };
        const turnDeps = { turns, board: boardBinding(at, turns, authority), chatName: async (chat: string) => (await takes.lumiverse()?.reads.chat(chat))?.name ?? null, shared, weights };
        // What the models were used for, from the rows kept of each call: one turn's use, a span of his calls, and the reading in of what was played before the rows were kept.
        const usageDeps = { workers: at.workers, calls: turns.calls, runs, db: at.db, turn: (user: string, turn: string) => made().store.user(user).turn(turn), kept: (scope: RunScope, run?: string) => made().trace.kept(scope, run), shared, weights, embeddings: (user: string) => harness.usage.day(user, "embeddings"), log: at.log };
        reads = { turns: turnOps(turnDeps), usage: usageOps(usageDeps) };
        at.routes.add("turn", turnRoutes(turnDeps));
        correction = mountCorrection(at, turns, authority);
        at.routes.add("turn", evidenceRoutes(correction));
        if (!turns.authority) at.routes.add("turn", workRoutes(ownerWork(turns)));
        at.routes.add("jobs", jobRoutes({ turns, shared }));
        at.routes.add("usage", usageRoutes(usageDeps));
        at.routes.add("sessions", sessionRoutes({ turns, writes: at.writes, files: at.paths.files, log: at.log }));
        const ops = revisionOps({ lane, db: at.db, words: (user, chat, line, fields) => turnErrorWords(made().files, { user, chat }, line, fields) });
        revisions = ops;
        at.routes.add("revisions", reviseRoutes(ops));
        // His press of Test on the Connections page answers in a line of the Assistant's connections answers, as the guidance in force words it for him.
        const webWords = async (line: string, fields: Fields): Promise<string | undefined> => {
          const part = await loadGuidance(made().files, { user: owner(), session: NO_SESSION }).part(CONNECTIONS_ANSWERS);
          return part?.format === "lines" ? part.line(line, fields) : undefined;
        };
        at.routes.add("web", webRoutes({ secrets: at.secrets, config: shared, words: webWords }));
        at.routes.add("maps", mapRoutes({ store: turns.store, writes: at.writes, live: at.live, config: async (chat) => (await chatSettings(chat)).map }));
        await lane.preload();
        preparer = new Preparer({ store, user: owner, write: (write, label) => at.writes.run(() => write(), label), log: at.log });
      } catch (error) {
        // The app stops only areas whose mount finished. A failure during
        // route registration or preload must release the installation here.
        if (turns) await closeLane();
        else await authority?.close();
        throw error;
      }
    },
    // Once RPE listens, the chats this build cannot fold from a snapshot yet are made ready, a stretch at a time; and a revision whose swipe
    // Lumiverse added before RPE stopped is finished, each chat once it is ready, beside the rest of the start and never holding it.
    started: () => {
      preparer?.start();
      history = turns?.authority?.prepareHistory?.().catch(() => {
        // A withdrawn installation leaves the original history untouched.
      }).finally(() => { history = undefined; });
      finishing = turns?.lane.finishRevisions(async (user, chat) => await preparer?.ready(user, chat)).finally(() => { finishing = undefined; });
    },
    stopping: async () => {
      try {
        // Harness drains stored posts before closing the installed authority.
        await closeLane();
      } finally {
        if (turns?.authority) app?.builds.withdraw();
        await Promise.allSettled([finishing, history, ...told.values(), ...talks]);
        await turns?.lane.wound();
      }
    },
  };
  return { area, turns: () => turns, revisions: () => revisions };
}
