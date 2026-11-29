// The Assistant page (DESIGN-agents item 3, "Page Assistant"): the user talks with his own agent outside the story, in threads of
// the chat that is open and of no chat (a world is built before any chat exists). The page lists both, starts a thread, opens one
// as a conversation that streams as the agent writes, sends into a thread at work (the message joins that work), stops and closes
// one, undoes what its tool calls changed, answers its run's approval asks, and carries the chat's spoiler gate with each message.
// Its address is the thread open (`at: [id]`, or `["new"]` while one is started), so a reload or Back returns to it. A message being
// written is kept for its thread (a new one by where it goes) in the browser's storage, through a reload and the app closed, until RPE
// took it (`composer.ts`). The page opens a thread at its latest words and follows what comes while he is at the bottom; reading
// further up, he is shown a way to the latest instead. It measures what covers the bottom of the view (the web app's page bar, an
// on-screen keyboard) so the message box sits above it, and how much room the view has for the box opened to take the page. The
// work with RPE is `desk.ts`; the drawing is `view.tsx`.

import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { LIVE_JOBS } from "../../../shared/api";
import { useApp } from "../../app";
import type { PageEntry } from "../../page-entry";
import { useSelect } from "../../store";
import { siteStorage } from "../../ui-settings";
import { draftKey, draftsOver, ENTER_MODES, type EnterMode, touchFirst } from "./composer";
import { type AssistantShown, type Desk, openDesk } from "./desk";
import { AssistantView } from "./view";

/** The address's word for a thread being started. */
const NEW = "new";

/** What he was writing, by the thread it goes to: kept in the browser's storage for this site. */
const DRAFTS = draftsOver(siteStorage(() => globalThis.localStorage));

/** How near the bottom counts as at the latest, in pixels. */
const AT_LATEST = 64;

const NOTHING: AssistantShown = { chat: null, lists: { chat: { items: [], next: null, loading: true, problem: null }, none: { items: [], next: null, loading: true, problem: null } }, open: null, thread: null, unavailable: null, sending: false, sendProblem: null };

/** The element the page scrolls in: its nearest ancestor that scrolls (Lumiverse's drawer panel), else the document's. */
function scrollerOf(el: Element): HTMLElement {
  for (let at = el.parentElement; at !== null; at = at.parentElement) {
    const y = getComputedStyle(at).overflowY;
    if (y === "auto" || y === "scroll" || y === "overlay") return at;
  }
  return (document.scrollingElement ?? document.documentElement) as HTMLElement;
}

function atLatest(scroller: HTMLElement): boolean {
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < AT_LATEST;
}

function toLatest(scroller: HTMLElement): void {
  scroller.scrollTop = scroller.scrollHeight;
}

/**
 * What of the view the page has, set on `holder` for its style: what covers the bottom of the thread's scroller (`--rpe-lift`: the web
 * app's page bar; an on-screen keyboard, which shrinks the visual viewport and not the layout), what covers the top of the page's
 * scroller (`--rpe-top`: the web app's bar), the room between them from `holder`'s top (`--rpe-room`), and the height that brings the
 * split of the list and the thread to the bottom of the view with the page at its top (`--rpe-split`), so each scrolls on its own.
 */
function measure(holder: HTMLElement, scroller: HTMLElement): void {
  const boxOf = (el: HTMLElement): { top: number; bottom: number } => (el === document.scrollingElement || el === document.documentElement ? { top: 0, bottom: innerHeight } : el.getBoundingClientRect());
  const page = scrollerOf(holder);
  const pageBox = boxOf(page);
  const view = globalThis.visualViewport;
  let bottom = Math.min(pageBox.bottom, view ? view.offsetTop + view.height : innerHeight);
  let covered = pageBox.top;
  for (const bar of document.querySelectorAll(".rpe-web-bottom")) {
    const r = bar.getBoundingClientRect();
    if (r.height > 0 && r.top < bottom && getComputedStyle(bar).position === "fixed") bottom = r.top;
  }
  for (const bar of document.querySelectorAll(".rpe-web-top")) {
    const r = bar.getBoundingClientRect();
    if (r.height > 0 && r.bottom > covered) covered = r.bottom;
  }
  const top = Math.max(covered, holder.getBoundingClientRect().top);
  holder.style.setProperty("--rpe-lift", `${Math.max(0, Math.round(boxOf(scroller).bottom - bottom))}px`);
  holder.style.setProperty("--rpe-top", `${Math.max(0, Math.round(covered - pageBox.top))}px`);
  holder.style.setProperty("--rpe-room", `${Math.max(240, Math.round(bottom - top))}px`);
  const split = holder.querySelector<HTMLElement>(".rpe-files-split");
  if (split !== null) {
    // From the split's top to the view's bottom, less what the page holds below the split (the paddings of what holds it), with the
    // page at its top.
    let below = 0;
    for (let at = split.parentElement; at !== null && at !== page && at !== document.documentElement; at = at.parentElement) {
      const style = getComputedStyle(at);
      below += (Number.parseFloat(style.paddingBottom) || 0) + (Number.parseFloat(style.borderBottomWidth) || 0);
    }
    holder.style.setProperty("--rpe-split", `${Math.max(320, Math.round(bottom - (split.getBoundingClientRect().top + page.scrollTop) - below))}px`);
  }
}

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
  const [draft, setDraft] = useState(() => DRAFTS.get(key));
  const shownKey = useRef(key);
  shownKey.current = key;
  const gateKey = shown.thread !== null ? (shown.thread.talk.chat ?? LIVE_JOBS) : starting ? (inChat && chat !== null ? chat : LIVE_JOBS) : (chat ?? LIVE_JOBS);
  const gateOpen = useSelect(app.gate, (opened) => opened.has(gateKey));
  const offline = useSelect(app.client.state, (s) => (s.phase === "failed" ? s.error : s.phase === "signed-out" ? "You are signed out of RPE." : null));
  const [touch] = useState(() => touchFirst());
  const [enterMode, setEnterMode] = useState<EnterMode>("device");
  const [enterProblem, setEnterProblem] = useState<string | null>(null);
  const [whileBusy, setWhileBusy] = useState<"steer" | "follow-up" | null>(null);
  const [drafting, setDrafting] = useState(false);
  const [behind, setBehind] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLElement | null>(null);
  const unfollow = useRef<(() => void) | null>(null);
  const following = useRef(true);
  const landed = useRef<string | null>(null);
  const seen = useRef("");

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
  useEffect(() => setDraft(DRAFTS.get(key)), [key]);
  // A list read to its end lets go the drafts of its threads that are gone from it.
  useEffect(() => {
    for (const [of, list] of [[chat, shown.lists.chat], ["none", shown.lists.none]] as const) {
      if (of !== null && !list.loading && list.next === null && list.problem === null) DRAFTS.sweep(of, new Set(list.items.map((t) => t.id)));
    }
  }, [shown.lists]);
  // What waits to be written to storage is written when the page goes or the browser leaves it.
  useEffect(() => {
    const flush = (): void => DRAFTS.flush();
    addEventListener("pagehide", flush);
    return () => {
      removeEventListener("pagehide", flush);
      flush();
    };
  }, []);
  // What Enter does, and how a message sent while it works joins that work: read for this chat.
  useEffect(() => {
    let live = true;
    const query = (under: string) => ({ query: chat === null ? { under } : { under, chat } });
    app.client.call("GET /api/v1/settings/values", {}, query("assistant.enter")).then(
      (reply) => {
        const mode = reply.values["assistant.enter"];
        if (live && ENTER_MODES.includes(mode as EnterMode)) setEnterMode(mode as EnterMode);
      },
      // The device's own way stays until the next read.
      () => undefined,
    );
    app.client.call("GET /api/v1/settings/values", {}, query("talk.whileBusy")).then(
      (reply) => {
        const way = reply.values["talk.whileBusy"];
        if (live) setWhileBusy(way === "follow-up" ? "follow-up" : "steer");
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [chat]);
  /**
   * The element the thread scrolls in now, measured, with his scrolling of it followed: the thread's own column where the wide web
   * layout gives it one, else what the page scrolls in. Taken again whenever the layout may have changed.
   */
  const track = (): HTMLElement | null => {
    const el = holder.current;
    if (el === null) return null;
    const own = el.querySelector<HTMLElement>(".rpe-open-session");
    const s = own !== null && /auto|scroll/.test(getComputedStyle(own).overflowY) ? own : scrollerOf(el);
    if (scroller.current !== s) {
      unfollow.current?.();
      scroller.current = s;
      const target: HTMLElement | Window = s === document.scrollingElement || s === document.documentElement ? window : s;
      const onScroll = (): void => {
        following.current = atLatest(s);
        if (following.current) setBehind(false);
      };
      target.addEventListener("scroll", onScroll, { passive: true });
      unfollow.current = () => target.removeEventListener("scroll", onScroll);
    }
    measure(el, s);
    return s;
  };
  // The room the view has as it changes (a keyboard opens, the page turns, the window is made wider).
  useEffect(() => {
    const onResize = (): void => {
      const s = track();
      if (s !== null && following.current) toLatest(s);
    };
    track();
    addEventListener("resize", onResize);
    globalThis.visualViewport?.addEventListener("resize", onResize);
    globalThis.visualViewport?.addEventListener("scroll", onResize);
    return () => {
      unfollow.current?.();
      unfollow.current = null;
      scroller.current = null;
      removeEventListener("resize", onResize);
      globalThis.visualViewport?.removeEventListener("resize", onResize);
      globalThis.visualViewport?.removeEventListener("scroll", onResize);
    };
  }, []);
  // A thread opens at its latest words; what comes after follows only while he is at the latest.
  useLayoutEffect(() => {
    const s = track();
    const thread = shown.thread;
    if (s === null || thread === null || drafting) return;
    const mark = `${thread.entries.length}:${thread.tail.content.length}:${thread.tail.thinking.length}:${thread.asks.length}:${thread.said ?? ""}`;
    const grew = mark !== seen.current;
    seen.current = mark;
    if (landed.current !== thread.talk.id) {
      if (thread.entries.length === 0) return;
      landed.current = thread.talk.id;
      following.current = true;
      setBehind(false);
      toLatest(s);
      return;
    }
    if (!grew) return;
    if (following.current) toLatest(s);
    else setBehind(true);
  }, [shown.thread, shown.open, drafting]);
  // The box opened to take the page starts at the page's top, with the room measured there, and takes the keys; closed, the thread is
  // at its latest again and the box keeps them. Nothing takes focus when the page first shows, so a phone opens no keyboard by itself.
  const drafted = useRef(drafting);
  useLayoutEffect(() => {
    if (drafted.current === drafting) return;
    drafted.current = drafting;
    const el = holder.current;
    if (drafting && scroller.current !== null) scroller.current.scrollTop = 0;
    const s = track();
    if (el === null || s === null) return;
    if (!drafting) {
      following.current = true;
      setBehind(false);
      toLatest(s);
    }
    el.querySelector<HTMLTextAreaElement>("[data-talk-composer] textarea")?.focus({ preventScroll: !drafting });
  }, [drafting]);
  useEffect(() => setDrafting(false), [open, starting]);

  const go = (to: string | null): void => app.go({ page: "assistant", chat, at: to === null ? [] : [to] });
  const write = (text: string): void => {
    setDraft(text);
    // A thread's draft is kept with the list it is in, once the thread is read, so it goes when the thread is no longer listed.
    const thread = shown.thread?.talk;
    DRAFTS.put(key, text, thread !== undefined && thread.id === open ? (thread.chat ?? "none") : null);
  };
  return (
    <div ref={holder} class="rpe-talk-holder">
      <AssistantView
        shown={shown}
        starting={starting}
        gateOpen={gateOpen}
        gateOfChat={gateKey !== LIVE_JOBS}
        draft={draft}
        inChat={inChat}
        offline={offline}
        enterMode={enterMode}
        enterProblem={enterProblem}
        touch={touch}
        drafting={drafting}
        whileBusy={whileBusy}
        behind={behind}
        onEnterMode={(mode) => {
          const was = enterMode;
          setEnterMode(mode);
          setEnterProblem(null);
          app.client.call("PUT /api/v1/settings", {}, { body: { level: "global", key: "assistant.enter", value: mode } }).then(
            () => undefined,
            (error: unknown) => {
              setEnterMode(was);
              setEnterProblem(`Not saved: ${error instanceof Error ? error.message : String(error)}`);
            },
          );
        }}
        onDrafting={setDrafting}
        onLatest={() => {
          const s = scroller.current;
          if (s === null) return;
          following.current = true;
          setBehind(false);
          toLatest(s);
        }}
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
            DRAFTS.clear(from);
            if (shownKey.current === from) {
              setDraft("");
              setDrafting(false);
            }
          };
          following.current = true;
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
    </div>
  );
}

export const entry: PageEntry = { id: "assistant", title: "Assistant", icon: "sparkle", shells: ["web", "drawer"], needsChat: false, withChat: true, often: true, order: 15, render: (route) => <AssistantPage chat={route.chat ?? null} at={route.at} /> };
