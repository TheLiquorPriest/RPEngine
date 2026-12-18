// The one list of tasks RPE's worker threads run (`pool.ts`), each a function from its input to its
// answer, typed here for its callers. A thread is handed a task's name and input and runs it from this
// list, so a lane's heavy work runs on a thread once its function is listed here. Inputs and answers
// cross between threads by structured clone: plain data, and buffers that may be handed over.
//
// This file is where the lanes' heavy functions are put on the list, so it may reach the lanes that own
// them (the boundary test counts it with the composition). A lane's function is imported by the first
// task that needs it, on the thread that runs it: a static import would load every lane on every thread
// and, since the lanes import the application, which starts these threads, would close an import cycle
// through this file.

import type { WorldQueryInput, WorldQueryOutput } from "../../iface/world-query";
import type { Packet, ReadResult } from "./reads";
import { historyTexts, type HistoryTexts, installHistoryTexts } from "../../iface/history-lines";
import { shippedTexts } from "../../iface/texts";
import type { LoreBooks, LoreWorlds } from "../../lore/sources";
import type { Store } from "../../store/store";
import type { LoreReadInput, LoreSearchInput, SearchOutput } from "../../lore/port";
import type { CatalogueInput } from "../../lore/lore";
import type { WorldDoc } from "../../shared/world";
import type { FoldDone, FoldJob, StoreBrief } from "../../store/away";
import type { LabStepInput, LabStepOutput } from "../../worker/background-lane";
import { INDEX_TASKS } from "../index-file/thread";
import { grepLines } from "./grep";

const decoder = new TextDecoder();

async function loreSnapshot<I extends LoreReadInput, T>(packet: Packet<I>,
  project: (input: I, store: Store, castName: NonNullable<LoreWorlds["castName"]>, host?: LoreBooks) => Promise<T>): Promise<ReadResult<T>> {
  const { unpack, ReadRefused } = await import("./reads");
  const input = unpack(packet);
  const [{ snapshot }, { STORE_AREAS }, { chatLine, findCharacter }] =
    await Promise.all([import("../../iface/read-snapshot"), import("../../turn/store-areas"), import("../../cast/record")]);
  return snapshot(STORE_AREAS, input.brief, input.scope, async (store) => {
    const { file, scope, brief, sources } = input;
    if (file && file.user !== scope.user) throw new ReadRefused("stale");
    const source = file && (await import("../../adapter/lumiverse/book-snapshot")).openBookSnapshot(
      file, { ...brief.limits, readBytes: brief.remaining }, sources.plan?.named ?? null);
    try {
      return await project(input, store, (user, chat, said) =>
        findCharacter(store.db, user, chatLine(store.user(user), chat), said)?.name ?? null, source?.books);
    } finally {
      source?.close();
    }
  });
}

export const TASKS = {
  sessionStore: async ({ path, to }: { path: string; to?: string }) => {
    const { Database } = await import("bun:sqlite");
    const db = new Database(path, { readonly: !!to });
    try {
      if (to) db.run("VACUUM INTO ?", [to]);
      else { db.run("PRAGMA wal_checkpoint(TRUNCATE)"); db.run("VACUUM"); }
      return true;
    } finally { db.close(); }
  },
  prepareLegacy: async (input: { path: string; dataDir: string }) =>
    (await import("../../turn/rph/carry-forward")).prepareSeat(input.path, input.dataDir),
  turnTotals: (listed: { name: string; bytes: number; folder: boolean }[]) => {
    const totals = new Map<string, number>();
    for (const file of listed) if (!file.folder) {
      for (let pos = file.name.indexOf("/"); pos >= 0; pos = file.name.indexOf("/", pos + 1)) {
        const parent = file.name.slice(0, pos);
        totals.set(parent, (totals.get(parent) ?? 0) + file.bytes);
      }
    }
    for (const file of listed) if (file.folder) file.bytes = totals.get(file.name) ?? 0;
    return listed;
  },
  usageSpan: async ({ path, user, within, turns, weights, offset }: {
    path: string; user: string; within: { chat?: string; from?: number; to?: number }; turns?: number;
    weights: import("../../turn/usage").UsageWeights; offset: number;
  }) => {
    const [{ Database }, { Runs }, { CallRows }] = await Promise.all([
      import("bun:sqlite"), import("../../turn/runs"), import("../../turn/usage"),
    ]);
    const db = new Database(path, { readonly: true, strict: true });
    try {
      return db.transaction(() => {
        const played = turns === undefined ? undefined : Runs.newestPlayed(db, user, turns, within);
        const of = played ? { turns: played.flatMap(p => p.under) } : within;
        return { from: played ? played.at(-1)?.received ?? null : within.from ?? null, to: within.to ?? null,
          turns: played?.length ?? null, ...CallRows.sums(db, user, of, offset, weights) };
      })();
    } finally { db.close(); }
  },
  turnPage: async (input: import("../../turn/routes").TurnPage & { brief: StoreBrief }) => {
    const [{ projectAway }, { STORE_AREAS }, { projectTurnPage }] = await Promise.all([
      import("../../store/away-thread"), import("../../turn/store-areas"), import("../../turn/routes"),
    ]);
    return projectAway(input, STORE_AREAS, (store, head) => projectTurnPage(store, head, input));
  },
  chatRead: async (input: import("../../adapter/lumiverse/db").ChatRead) =>
    (await import("../../adapter/lumiverse/db")).projectChat(input),
  gmThings: async (input: import("../../play/gm-read").GmThingsRequest) => {
    const [{ projectAway }, { STORE_AREAS }, { projectThings }] = await Promise.all([
      import("../../store/away-thread"), import("../../turn/store-areas"), import("../../play/gm-read"),
    ]);
    return projectAway(input, STORE_AREAS, (store, head) => projectThings(store, head, input));
  },
  gmParts: async (input: import("../../play/gm-read").GmBatch) => {
    const [{ projectAway }, { STORE_AREAS }, { projectParts }] = await Promise.all([
      import("../../store/away-thread"), import("../../turn/store-areas"), import("../../play/gm-read"),
    ]);
    return projectAway(input, STORE_AREAS, (store, head) => projectParts(store, head, input));
  },
  loreRead: async (packet: Packet<LoreReadInput>) =>
    loreSnapshot(packet, (await import("../../lore/port")).projectLore),
  loreSearch: async (packet: Packet<LoreSearchInput>): Promise<ReadResult<SearchOutput>> =>
    loreSnapshot(packet, (await import("../../lore/port")).projectSearch),
  worldQuery: async (packet: Packet<WorldQueryInput>): Promise<ReadResult<WorldQueryOutput>> => {
    const input = (await import("./reads")).unpack(packet);
    const [{ snapshot }, { STORE_AREAS }, { projectWorld }, { castAt }, { CastRecord, chatLine, charactersOf, findCharacter }, { holdersOf }, { ReadRefused }] =
      await Promise.all([import("../../iface/read-snapshot"), import("../../turn/store-areas"), import("../../iface/world-query"), import("../../cast/path"), import("../../cast/record"), import("../../quests/holders"), import("./reads")]);
    return snapshot(STORE_AREAS, input.brief, input.context.scope, (store) => projectWorld(input, store, {
      person: (at, plays) => findCharacter(store.db, at.user, chatLine(store.user(at.user), at.chat), plays)?.person ?? null,
      ...(input.holders && {
        questHolders: (user, chat, turn, quest) => {
          const u = store.user(user);
          const chars = charactersOf(store.db, user, chatLine(u, chat));
          return holdersOf(CastRecord.read(store, user, castAt(u, chat, turn)).items.values(), (id) => chars.find((c) => c.id === id)?.name, quest);
        },
      }),
    }, (user, record) => {
      const limit = input.brief.limits.readSources;
      const rows = store.db.query<{ entry: string; aspect: string; by: string }, [string, string, number]>(
        `SELECT entry, aspect, by FROM lore_binding b WHERE user = ? AND record = ?
         AND (by != 'run' OR NOT EXISTS (SELECT 1 FROM lore_binding o WHERE o.user=b.user AND o.entry=b.entry AND o.by='owner'))
         ORDER BY created, rowid LIMIT ?`,
      ).all(user, record, limit + 1);
      if (rows.length > limit) throw new ReadRefused("oversized");
      return rows;
    }));
  },
  /** A request's body as JSON; throws a SyntaxError for one that is not. */
  parseJson: (bytes: Uint8Array): unknown => JSON.parse(decoder.decode(bytes)),
  /** Only a measured result may return from an authenticated book page. */
  bookPage: async ({ bytes, remaining }: { bytes: Uint8Array; remaining: number }): Promise<ReadResult<unknown>> => {
    const { pack, ReadRefused } = await import("./reads");
    try {
      const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      return { ok: true, packet: pack({ remaining }, data) };
    } catch (error) {
      return { ok: false, reason: error instanceof ReadRefused ? error.reason : "unavailable" };
    }
  },
  /** A pattern tested on the lines of one file's text: the grep of the agents' files, which the pool may end when its time is out. */
  grepLines,
  /**
   * A fold longer than the store runs where it is asked (`store.workerFoldAt`): the thread reads the database file on a connection of its
   * own, folds with the shipped packs and the areas the store was opened with, and answers with the states it held and the snapshots
   * it found worth storing, which the store takes as its own.
   */
  fold: async (input: { brief: StoreBrief; job: FoldJob }): Promise<FoldDone> => {
    const [{ foldAway }, { STORE_AREAS }] = await Promise.all([import("../../store/away-thread"), import("../../turn/store-areas")]);
    return foldAway(input, STORE_AREAS);
  },
  /** A large library's catalogue (`Lore.catalog`): each entry's id, title, keys, size, how it activates, revision and public text, from the rows alone. */
  catalogue: async (input: CatalogueInput) => (await import("../../lore/lore")).catalogueOf(input),
  /** One step of Build's Playtest or Check world, played by the pure engine on a thread (`worker/background-lane.ts`). */
  labStep: async (input: LabStepInput): Promise<LabStepOutput> => (await import("../../worker/background-lane")).labStep(input),
  /** The lint a lab job ends with. */
  labLint: async (world: WorldDoc) => (await import("../../worker/background-lane")).labLint(world),
  ...INDEX_TASKS,
} as const;

/**
 * What a pool tells every thread it runs (`Workers.share`): the thing each needs to run a task as the main thread does, each a function
 * from the value to what the thread does with it. The engine's lines of words: the texts of `.prompts/history-*.md` as the main thread
 * has them in force, made into lines by the one loader (`iface/history-lines.ts`), so a thread says what the main thread says.
 */
export const SHARED = {
  lines: async (texts: HistoryTexts): Promise<void> => installHistoryTexts(texts),
} as const;

export type SharedName = keyof typeof SHARED;
export type SharedValue<N extends SharedName> = Parameters<(typeof SHARED)[N]>[0];

/** What a thread holds of each shared thing when its pool shared none: the shipped files' own, read by the same loaders the main thread reads its files with. */
export const SHARED_SHIPPED: { readonly [N in SharedName]: () => Promise<SharedValue<N>> } = {
  lines: async () => await historyTexts(shippedTexts()),
};

export type TaskName = keyof typeof TASKS;
export type TaskInput<N extends TaskName> = Parameters<(typeof TASKS)[N]>[0];
export type TaskOutput<N extends TaskName> = Awaited<ReturnType<(typeof TASKS)[N]>>;
