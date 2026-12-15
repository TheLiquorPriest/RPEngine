// The reply marker shares the HUD's follower. Only a release of the active run can own a
// marker. The message may be tied later, so try again when the chat's state is refreshed.

import { runningWords } from "../../frontend/play/activity";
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
  const refresh = (): void => {
    const { activity } = app.sync.get();
    if (activity?.state !== "running" || activity.chatId !== chat || !activity.turn || !activity.target ||
        !activity.released || !activity.message) return store.set(null);
    const line = runningWords(activity).text;
    if (store.get()?.message !== activity.message || store.get()?.line !== line) store.set({ chat, message: activity.message, line });
  };
  const off = app.sync.subscribe(refresh);
  const leave = env.chat.subscribe(() => releaseWorking(env, store));
  made.set(env, {
    chat, store,
    stop() {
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
