// The state of the chat the kept App is for, as RPE holds it (plan §14): the one `ChatState` the App's
// `sync` is, for the chat a store names. In Play the chat is the page's; in Build it is the chat
// Lumiverse has open in the drawer, or the one the route names in the web shell. Only Play needs
// the scene and activity. Build needs the attachment to mark the current world and offer Attach.

import type { SyncState } from "../../frontend/protocol-client";
import type { LiveEvent } from "../../shared/api";
import { type Readable, createStore } from "../store";
import { type RpeClient, replyOf } from "../client";
import { errorWords } from "../words";
import { type ChatState, chatState } from "./play/source";

/** Before anything is read, or with no chat: no view and nothing waiting. */
function idle(chat: string | null): SyncState {
  return { chatId: chat, rev: null, view: null, status: chat === null ? "closed" : "syncing", resyncs: 0, activity: null, canStop: null, failed: null };
}

export function openChatState(client: Pick<RpeClient, "call" | "follow">, chat: Readable<string | null>, heard?: (events: readonly LiveEvent[]) => void, reality: string | null = null, mode: "build" | "play" = "play"): ChatState {
  const state = createStore<SyncState>(idle(chat.get()));
  let following: ChatState | null = null;
  let stopHearing: (() => void) | null = null;
  const bind = (id: string | null): void => {
    stopHearing?.();
    following?.stop();
    following = null;
    stopHearing = null;
    state.set(idle(id));
    if (id === null) return;
    const mine = mode === "build" ? attachment(client, id, heard) : chatState(client, id, heard, reality);
    following = mine;
    stopHearing = mine.subscribe((next) => state.set(next));
    state.set(mine.get());
  };
  bind(chat.get());
  const offChat = chat.subscribe((id) => {
    if (id !== (following?.get().chatId ?? null)) bind(id);
  });
  return {
    get: () => state.get(),
    subscribe: (listener) => state.subscribe(listener),
    read: () => following?.read(),
    stop() {
      offChat();
      stopHearing?.();
      following?.stop();
      following = null;
    },
  };
}

/** Subscribe before the initial read. A burst of changes needs at most one trailing read. */
function attachment(client: Pick<RpeClient, "call" | "follow">, chat: string, heard?: (events: readonly LiveEvent[]) => void): ChatState {
  const state = createStore(idle(chat));
  let pending: AbortController | undefined;
  let attached = false;
  let dirty = false;
  const read = () => {
    if (!attached) return;
    if (pending) {
      dirty = true;
      return;
    }
    const { signal } = pending = new AbortController();
    void client.call("GET /api/v1/worlds/chats", {}, { signal, query: { chat, limit: "1" } }).then(replyOf).then(({ chats }) => {
      if (!signal.aborted && !dirty) state.set({ ...idle(chat), buildWorld: chats.find(c => c.chat === chat)?.world ?? null, status: "live" });
    }).catch(error => {
      if (!signal.aborted) state.set({ ...idle(chat), failed: errorWords(error), status: "closed" });
    }).finally(() => {
      if (signal.aborted) return;
      pending = undefined;
      if (dirty) {
        dirty = false;
        read();
      }
    });
  };
  const clear = (failed: string | null = null) => {
    attached = dirty = false;
    pending?.abort();
    pending = undefined;
    state.set({ ...idle(chat), failed });
  };
  const off = client.follow(chat, {
    events(events, missed) {
      heard?.(events);
      if (missed || events.some(e => e.kind === "state")) read();
    },
    reset() {
      clear();
      attached = true;
      read();
    },
    suspended: () => clear(),
    refused: clear,
  });
  return { get: state.get, subscribe: state.subscribe, read, stop() { off(); clear(); } };
}
