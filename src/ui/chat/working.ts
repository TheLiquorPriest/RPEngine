// The reply marker shares the HUD's follower. Only a release of the active run can own a
// marker. The message may be tied later, so try again when the chat's state is refreshed.

import { runningWords } from "../../frontend/play/activity";
import { replyOf } from "../client";
import { createStore, type Readable } from "../store";
import { chatPlay } from "./chat-play";
import type { FrameEnv } from "./surface";

interface Working {
  chat: string;
  message: string;
  line: string;
}

const made = new WeakMap<FrameEnv, { chat: string; store: Readable<Working | null>; stop(): void }>();

export function working(env: FrameEnv): Readable<Working | null> {
  const play = chatPlay(env);
  const held = made.get(env);
  if (held && held.chat === play?.chat) return held.store;
  held?.stop();
  const store = createStore<Working | null>(null);
  if (!play) return store;
  const { chat, app } = play;
  let owner: string | undefined;
  let message: string | undefined;
  let pending: AbortController | null = null;
  let checked = app.sync.get().view;
  const refresh = (): void => {
    const { activity, view } = app.sync.get();
    const current = activity?.state === "running" && activity.chatId === chat && activity.released && activity.cancellable && activity.turn ? activity.run : undefined;
    const changed = owner !== current || checked !== view;
    if (owner !== current) {
      pending?.abort();
      pending = null;
      message = undefined;
      owner = current;
    }
    checked = view;
    if (!current || !activity?.turn) return store.set(null);
    message ??= activity.message;
    if (message) {
      const line = runningWords(activity).text;
      if (store.get()?.message !== message || store.get()?.line !== line) store.set({ chat, message, line });
      return;
    }
    store.set(null);
    if (!changed) return;
    pending?.abort();
    const { signal } = (pending = new AbortController());
    const turn = activity.turn;
    void env.client.call("GET /api/v1/chats/:chat/turns/:turn", { chat, turn }, { query: { trace: "line" }, signal }).then(replyOf).then((read) => {
      if (signal.aborted || read.id !== turn || read.chat !== chat || !read.onPath || !read.message) return;
      const match = read.runs.find((r) => r.run === current);
      if (!match || match.kind === "settle" || match.status !== "running" || match.timings.released === null || match.timings.ended !== null) return;
      message = read.message;
      refresh();
    }).catch(() => undefined);
  };
  const off = app.sync.subscribe(refresh);
  const leave = env.chat.subscribe(() => releaseWorking(env, store));
  made.set(env, {
    chat, store,
    stop() {
      pending?.abort();
      off();
      leave();
      made.delete(env);
      store.set(null);
    },
  });
  refresh();
  return store;
}

export function releaseWorking(env: FrameEnv, store?: Readable<Working | null>): void {
  const held = made.get(env);
  if (!store || held?.store === store) held?.stop();
}
