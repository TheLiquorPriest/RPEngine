// The Assistant page (DESIGN-agents item 3, "Page Assistant"): the user talks with his own agent outside the story, in threads of
// the chat that is open and of no chat (a world is built before any chat exists). The page lists both, starts a thread, opens one
// as a conversation that streams as the agent writes, sends into a thread at work (the message joins that work), stops and closes
// one, undoes what its tool calls changed, answers its run's approval asks, and carries the chat's spoiler gate with each message.
// Its address is the thread open (`at: [id]`, or `["new"]` while one is started), so a reload or Back returns to it. A message being
// written is kept while the page is left and taken up again when it comes back (until the page itself reloads). The work with RPE is
// `desk.ts`; the drawing is `view.tsx`.

import { useEffect, useRef, useState } from "preact/hooks";
import { LIVE_JOBS } from "../../../shared/api";
import { useApp } from "../../app";
import type { PageEntry } from "../../page-entry";
import { useSelect } from "../../store";
import { type AssistantShown, type Desk, openDesk } from "./desk";
import { AssistantView } from "./view";

/** The address's word for a thread being started. */
const NEW = "new";

/** What he was writing, by the thread it goes to (a new one by where it goes), kept while the page is away. */
const DRAFTS = new Map<string, string>();

/** Where a draft is kept: the thread's id, or a new thread's place. */
function draftKey(open: string | null, chat: string | null, inChat: boolean): string {
  return open ?? `${NEW}:${inChat && chat !== null ? chat : "none"}`;
}

const NOTHING: AssistantShown = { chat: null, lists: { chat: { items: [], next: null, loading: true, problem: null }, none: { items: [], next: null, loading: true, problem: null } }, open: null, thread: null, unavailable: null, sending: false, sendProblem: null };

export function AssistantPage(props: { chat: string | null; at?: readonly string[] }) {
  const app = useApp();
  const { chat } = props;
  const [shown, setShown] = useState<AssistantShown>({ ...NOTHING, chat });
  const desk = useRef<Desk | null>(null);
  const [inChat, setInChat] = useState(chat !== null);
  const at = props.at?.[0] ?? null;
  const starting = at === NEW;
  const open = starting ? null : at;
  const key = draftKey(open, chat, inChat);
  const [draft, setDraft] = useState(DRAFTS.get(key) ?? "");
  const shownKey = useRef(key);
  shownKey.current = key;
  const gateKey = shown.thread !== null ? (shown.thread.talk.chat ?? LIVE_JOBS) : starting ? (inChat && chat !== null ? chat : LIVE_JOBS) : (chat ?? LIVE_JOBS);
  const gateOpen = useSelect(app.gate, (opened) => opened.has(gateKey));
  const offline = useSelect(app.client.state, (s) => (s.phase === "failed" ? s.error : s.phase === "signed-out" ? "You are signed out of RPE." : null));

  useEffect(() => {
    const made = openDesk(app.client, chat, setShown);
    desk.current = made;
    setInChat(chat !== null);
    return () => {
      made.dispose();
      desk.current = null;
    };
  }, [chat]);
  useEffect(() => desk.current?.open(open), [open, chat]);
  // The draft of the thread now shown: taken up where it was left.
  useEffect(() => setDraft(DRAFTS.get(key) ?? ""), [key]);

  const go = (to: string | null): void => app.go({ page: "assistant", chat, at: to === null ? [] : [to] });
  const write = (text: string): void => {
    setDraft(text);
    if (text === "") DRAFTS.delete(key);
    else DRAFTS.set(key, text);
  };
  return (
    <AssistantView
      shown={shown}
      starting={starting}
      gateOpen={gateOpen}
      gateOfChat={gateKey !== LIVE_JOBS}
      draft={draft}
      inChat={inChat}
      offline={offline}
      onGate={(to) => (to ? app.gate.open(gateKey) : app.gate.close(gateKey))}
      onDraft={write}
      onInChat={setInChat}
      onOpen={go}
      onStart={() => go(NEW)}
      onSend={() => {
        const text = draft.trim();
        if (text === "") return;
        // Kept until RPE took it, so a message refused is still there to send again.
        const from = key;
        const taken = (): void => {
          DRAFTS.delete(from);
          if (shownKey.current === from) setDraft("");
        };
        if (starting)
          desk.current?.start(text, inChat, gateOpen, (id) => {
            taken();
            go(id);
          });
        else desk.current?.say(text, gateOpen, taken);
      }}
      onMore={(list) => desk.current?.more(list)}
      onEarlier={() => desk.current?.earlier()}
      onStop={() => desk.current?.stop()}
      onClose={() => desk.current?.close()}
      onUndo={(change) => desk.current?.undo(change)}
      onAnswer={(callId, go) => desk.current?.answer(callId, go)}
    />
  );
}

export const entry: PageEntry = { id: "assistant", title: "Assistant", icon: "sparkle", shells: ["web", "drawer"], needsChat: false, withChat: true, often: true, order: 15, render: (route) => <AssistantPage chat={route.chat ?? null} at={route.at} /> };
