// What the Storage page does, as functions: the work of its routes (`routes-storage.ts`) held in one place, so that the Assistant's tools
// (`src/assistant/tools/storage.ts`) call the very service a page's route calls and never a second implementation. Every function acts for
// the user and answers what its route answers; a refusal is the `RouteError` a route answers with. The routes validate what they are
// sent, call these, and put the answer in the form their declaration takes.

import { join } from "node:path";
import type { CompactView } from "../shared/host-contracts";
import { RouteError } from "../app";
import { type ChatKeeping, chatKeeping } from "./keeping";
import { type StorageKinds, storageKinds } from "./kinds";
import { CHATS_FOLDER } from "./layout";
import { type PruneAsk, type PruneItem, type PruneSpared, planPrune } from "./prune";
import type { RouteKit } from "./route-kit";
import { treeSettingsOf } from "./settings";
import { type NoteFiles, noteFiles, type TreeStorage, treeStorage } from "./storage";

/** What a prune is asked for: what to prune, and, once it has been said what would go, the plan that stands for exactly that. */
export interface PruneRequest extends PruneAsk {
  plan?: string | undefined;
}

/** What a prune answers: the places it would take (`removed` false) or took (`removed` true), how many files and bytes, the plan standing for exactly them, and how many closed sessions `retention.closedSessions` keeps where the plan goes by it. */
export interface PruneAnswer {
  plan: string;
  removed: boolean;
  files: number;
  bytes: number;
  items: PruneItem[];
  sessionsKept: number | null;
  spared?: PruneSpared[];
}

/** The Storage page's work as functions. */
export interface StorageService {
  /** What the tree takes, a page of chats at a time from the sizes RPE keeps, with the user's own level, the shipped level and the database. */
  chats(user: string, ask: { limit?: number | undefined; after?: string | undefined }): Promise<TreeStorage>;
  /** Each kind RPE keeps, with how many, how big, the oldest, how long it is kept and what its press prunes. */
  kinds(user: string): Promise<StorageKinds>;
  /** A chat's largest notes, and those agents rewrote most. */
  notes(user: string, ask: { chat: string; limit?: number | undefined }): Promise<NoteFiles>;
  /** What a chat keeps beyond its turns: its database, earlier stores, standing sessions, shared windows, and its turns' windows by count and size. */
  keeping(user: string, ask: { chat: string }): Promise<ChatKeeping>;
  /** Compacts a chat's database (`VACUUM`), reclaiming free room unless work is under way. */
  compact(user: string, ask: { chat: string }): Promise<CompactView>;
  /**
   * Prunes on request, asked first: without `plan` it says which places would go, how many files and bytes, and a plan standing for
   * exactly that; with the plan it takes exactly that, or nothing if the tree has changed since (a refusal in words).
   */
  prune(user: string, ask: PruneRequest): Promise<PruneAnswer>;
}

export function storageService(kit: RouteKit): StorageService {
  const { deps, own } = kit;
  return {
    async chats(user, ask) {
      const s = await treeSettingsOf(await own.locationOf(user, null));
      return await treeStorage(deps, user, { limit: Math.min(ask.limit ?? s.chatsListed, s.listMost), after: ask.after, staleMs: s.recheckHours * 3_600_000 });
    },
    kinds: (user) => storageKinds(deps, user),
    async notes(user, ask) {
      const loc = await own.locationOf(user, ask.chat);
      const { notesListed, notesMost } = await treeSettingsOf(loc);
      return await noteFiles(deps, loc, user, ask.chat, Math.min(ask.limit ?? notesListed, notesMost));
    },
    async keeping(user, ask) {
      const folders = await deps.chats.folders(user, ask.chat);
      if (folders === null) throw new RouteError(404, `RPE has no folder for chat ${ask.chat}.`);
      const reads = { sessions: deps.sessions, standing: deps.standing ?? (async () => []), ...(deps.earlier !== undefined ? { earlier: deps.earlier } : {}) };
      return await chatKeeping(reads, join(deps.files, CHATS_FOLDER, folders.character, folders.chat), user, ask.chat);
    },
    async compact(user, ask) {
      const folders = await deps.chats.folders(user, ask.chat);
      if (folders === null) throw new RouteError(404, `RPE has no folder for chat ${ask.chat}.`);
      if (deps.turning(user, ask.chat)) return { refused: "working", sessions: [], jobs: [] };
      if (deps.compactStore === undefined) return { refused: "none" };
      const view = await deps.compactStore(user, ask.chat);
      if ("bytes" in view) deps.measurer.request(user, ask.chat);
      return view;
    },
    async prune(user, ask) {
      const planned = await planPrune(deps, user, ask);
      const { plan, items, files, bytes, sessionsKept, spared } = planned;
      if (ask.plan === undefined) return { plan, removed: false, files, bytes, items, sessionsKept, ...(spared.length > 0 ? { spared } : {}) };
      if (ask.plan !== plan) throw new RouteError(409, "What there is to prune has changed since you asked: ask again, and prune what that says.");
      await planned.take();
      for (const chat of planned.chats) deps.measurer.request(user, chat);
      return { plan, removed: true, files, bytes, items, sessionsKept, ...(spared.length > 0 ? { spared } : {}) };
    },
  };
}
