// The user's own files that stand behind shipped files an update changed (D58), as every page of a shell shares them: read once
// when the page first reaches RPE, and again when a page says something of them changed (an update applied, a file kept), never
// on a timer. The frame's notice says how many wait, the Files page lists them and acts on them, and the Agents page marks the
// definitions among them: all from this one read, kept for the page's client.

import type { FileUpdate, FileUpdatesReply } from "../shared/api";
import type { RpeClient } from "./client";
import { createStore, type Readable } from "./store";

/** The Files page's address of the list of them: no file or folder is named so (a name of the tree never begins with `~`). */
export const UPDATES_VIEW = "~updates";

export interface UpdatesWatch {
  /** The list as last read; null until it has been, and where it could not be. */
  readonly held: Readable<FileUpdatesReply | null>;
  /** Reads the list now, of every chat's levels, and holds it. A read already out is the one answered, so two askers at once make one request. */
  read(): Promise<FileUpdatesReply>;
  /** Reads it if it was never read: once for the page's life. A read that fails leaves nothing held, and says nothing. */
  once(): void;
}

const WATCHES = new WeakMap<object, UpdatesWatch>();

/** The watch of a page's client: the same for every page the client serves. */
export function updatesWatch(client: Pick<RpeClient, "call">): UpdatesWatch {
  const known = WATCHES.get(client);
  if (known !== undefined) return known;
  const held = createStore<FileUpdatesReply | null>(null);
  let out: Promise<FileUpdatesReply> | null = null;
  let asked = false;
  const read = (): Promise<FileUpdatesReply> => {
    asked = true;
    out ??= client.call("GET /api/v1/files-updates", {}, {}).then(
      (reply) => {
        out = null;
        held.set(reply);
        return reply;
      },
      (error: unknown) => {
        out = null;
        throw error;
      },
    );
    return out;
  };
  const watch: UpdatesWatch = {
    held,
    read,
    once() {
      if (!asked) read().catch(() => undefined);
    },
  };
  WATCHES.set(client, watch);
  return watch;
}

/** What names one of those files among them: its path, and the chat whose view names it so. */
export function updateKey(file: Pick<FileUpdate, "chat" | "path">): string {
  return `${file.chat ?? ""}\n${file.path}`;
}

/** Whether a chat's view holds one of those files: a file of every chat is in every view. */
export function inViewOf(file: Pick<FileUpdate, "level" | "chats">, chat: string | null): boolean {
  return file.level === "global" || (chat !== null && file.chats.includes(chat));
}

/** How many of those files that wait stand in place of a shipped file that moved to a new name: the notice counts them with the changed ones. */
export function movedWaiting(reply: Pick<FileUpdatesReply, "files">): number {
  return reply.files.filter((f) => f.settled === null && f.moved !== undefined).length;
}
