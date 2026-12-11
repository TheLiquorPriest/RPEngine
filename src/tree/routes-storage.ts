// The Storage page's routes (plan §5.5, §14): what the tree takes chat by chat and area by area, each kind RPE
// keeps with its count, size, oldest and how long it is kept, a chat's largest and most rewritten notes, and
// what is pruned on request: always asked first, so the page says what goes before it goes, and then taken
// exactly as asked. Pruning a chat's old turn folders in one step (`files-prune`) is the page's old way, kept
// until the page asks first.

import { route, RouteError, shape } from "../app";
import { pruneChat } from "./retention";
import type { RouteKit } from "./route-kit";
import { chatKeepingReply, compactBody, compactReply, notesReply, pruneBody, pruneReply, storageKindsReply, storagePruneBody, storagePruneReply, storageReply } from "./shapes";
import type { StorageService } from "./storage-service";

export function storageRoutes(kit: RouteKit, storage: StorageService) {
  const { deps } = kit;
  return [
    route({
      method: "GET",
      path: "/api/v1/storage",
      access: "page",
      group: "files",
      does: "What the tree takes, a page of chats at a time from the sizes RPE keeps (a chat not measured yet is measured meanwhile and shows its sizes at the next read): each chat's folder by area and its rows of the database, the user's own level, the shipped level, and RPE's database file with what no chat's rows take of it.",
      query: { limit: shape.optional(shape.whole({ least: 1 }), "How many chats a page holds; the `storage.page` setting's when left out, and at most `files.list.maxPage`."), after: shape.optional(shape.text(), "The chat after which the page starts: the `next` of the page before.") },
      reply: storageReply,
      handle: ({ user, query }) => storage.chats(user, query),
    }),
    route({
      method: "GET",
      path: "/api/v1/storage/kinds",
      access: "page",
      group: "files",
      does: "Each kind RPE keeps (notes, the lasting workspace, versions of notes, suggestions, turn folders kept whole and pruned, sessions' databases, session files of earlier builds, sessions' other files, standing sessions, shared windows of scenes and chats, sessions of jobs of no chat, empty folders, the user's files, what the migration carried, the shipped level, the database, the migration's backups, copies of the database, archives) with how many, how big, the oldest, how long it is kept and by which setting, what its press prunes by that setting, when the user last pruned, and the tidy's last run by itself with what it took.",
      reply: storageKindsReply,
      handle: ({ user }) => storage.kinds(user),
    }),
    route({
      method: "GET",
      path: "/api/v1/storage/notes",
      access: "page",
      group: "files",
      does: "A chat's largest notes, and those agents rewrote most.",
      query: { chat: shape.field(shape.text({ blank: false }), "The chat whose notes are listed."), limit: shape.optional(shape.whole({ least: 0 }), "How many of each; the Storage page's setting when left out, and at most its largest.") },
      reply: notesReply,
      handle: ({ user, query }) => storage.notes(user, query),
    }),
    route({
      method: "GET",
      path: "/api/v1/storage/chat",
      access: "page",
      group: "files",
      does: "What a chat keeps beyond its turns, read from its folder and from RPH: each standing session (its folder, its size and its database's, its key, whom it plays, whether it is at work, its stretches, its newest stretch on the chat's line and the words waiting for it), each shared window of its scenes and its own (its name, life, folder, the session keeping a scene's and whether that is closed, its size, when it was last written, the windows inside it), and its turns' windows by count and size. Nothing is changed.",
      query: { chat: shape.field(shape.text({ blank: false }), "The chat whose keeping is listed.") },
      reply: chatKeepingReply,
      handle: ({ user, query }) => storage.keeping(user, query),
    }),
    route({
      method: "POST",
      path: "/api/v1/storage/compact",
      access: "page",
      group: "files",
      does: "Compacts a chat's database (`VACUUM`) through RPH, reclaiming free room unless work is under way.",
      body: compactBody,
      reply: compactReply,
      handle: ({ user, body }) => storage.compact(user, body),
    }),
    route({
      method: "POST",
      path: "/api/v1/storage-prune",
      access: "page",
      group: "files",
      does: "Prunes on request, asked first: without `plan` it answers which places would go (of a chat, or by a setting of every chat with no turn going on: old turn folders, closed sessions' folders with their databases (a scene's shared windows stay), workspace files untouched for their days, jobs of no chat's sessions, empty folders RPE drew, decided suggestions and note versions past what is kept; Tidy now, every one of those by its setting; one scene's or the chat's own shared window named by its folder, with the windows inside it; a deleted chat's other files, its standing sessions and windows among them; the backup or copy of the database named), how many files and bytes, and a plan standing for exactly that; with the plan it takes exactly that, or nothing if the tree has changed since. Never a turn going on, his own files, the notes, what the migration carried, a session open or at work, the session the chat's newest scene is in, a standing session of a living chat, or a window while the chat's work goes on (a turn, a stretch of a standing session, a job).",
      body: storagePruneBody,
      reply: storagePruneReply,
      handle: ({ user, body }) => storage.prune(user, body),
    }),
    route({
      method: "POST",
      path: "/api/v1/files-prune",
      access: "page",
      group: "files",
      does: "Prunes a chat's old turn folders as the chat's retention setting says, never while a turn of it is going on; says what it took away.",
      body: pruneBody,
      reply: pruneReply,
      handle: async ({ user, body }) => {
        if (deps.turning(user, body.chat)) throw new RouteError(409, "A turn of this chat is going on: prune once it is over.");
        const pruned = await pruneChat(deps, user, body.chat);
        deps.measurer.request(user, body.chat);
        return { pruned };
      },
    }),
  ] as const;
}
