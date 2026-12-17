// The Assistant page (DESIGN-agents item 3, "Page Assistant"): the user talks with his own agent outside the story, in threads of
// the chat that is open and of no chat (a world is built before any chat exists). The page lists both, starts a thread, opens one
// as a conversation that streams as the agent writes, sends into a thread at work (the message joins that work), stops and closes
// one, undoes what its tool calls changed, and answers its run's approval asks.
// Its address is the thread open (`at: [id]`, or `["new"]` while one is started), so a reload or Back returns to it. A message being
// written is kept for its thread (a new one by where it goes) in the browser's storage, through a reload and the app closed, until RPE
// took it (`composer.ts`). The page opens a thread at its latest words and follows what comes while he is at the bottom; reading
// further up, he is shown a way to the latest instead. It measures what covers the bottom of the view (the web app's page bar, an
// on-screen keyboard) so the message box sits above it, and how much room the view has for the box opened to take the page. The
// work with RPE is `desk.ts`; the drawing is `view.tsx`.

import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { useApp, useNow } from "../../app";
import type { PageEntry } from "../../page-entry";
import { useSelect } from "../../store";
import { siteStorage, useUiSettings } from "../../ui-settings";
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
  const boxOf = (el: HTMLElement): { top: number; bottom: number } => (el === document.scrollingElement || el === document.documentElement ? { top: 0, bottom: window.innerHeight } : el.getBoundingClientRect());
  const page = scrollerOf(holder);
  const pageBox = boxOf(page);
  const view = globalThis.visualViewport;
  let bottom = Math.min(pageBox.bottom, view ? view.offsetTop + view.height : window.innerHeight);
  let covered = pageBox.top;
  for (const bar of document.querySelectorAll(".rpe-web-bottom")) {
    const r = bar.getBoundingClientRect();
    if (r.height > 0 && r.top < bottom && getComputedStyle(bar).position === "fixed") bottom = r.top;
  }
  const drawerBar = holder.closest(".rpe-drawer")?.querySelector(".rpe-drawer-bar");
  for (const bar of drawerBar ? [drawerBar] : document.querySelectorAll(".rpe-web-top")) {
    const r = bar.getBoundingClientRect();
    // The drawer bar scrolls through the host's top padding before it
    // sticks. Its initial bottom leaves a slit above the pinned title.
    if (r.height > 0) covered = Math.max(covered, drawerBar ? pageBox.top + r.height : r.bottom);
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
  const settings = useUiSettings();
  const { chat } = props;
  const [shown, setShown] = useState<AssistantShown>({ ...NOTHING, chat });
  // Keep ticking during a wait, but sample the clock on each render: a new wait may have started after the last tick.
  useNow(shown.thread?.talk.run != null && !shown.thread.work.ended);
  const desk = useRef<Desk | null>(null);
  const preferences = useRef<AbortController | null>(null);
  const [inChat, setInChat] = useState(chat !== null);
  const at = props.at?.[0] ?? null;
  const starting = at === NEW;
  const open = starting ? null : at;
  const key = draftKey(open, chat, inChat);
  const [draft, setDraft] = useState(() => DRAFTS.get(key));
  const shownKey = useRef(key);
  shownKey.current = key;
  const offline = useSelect(app.client.state, (s) => (s.phase === "failed" ? s.error : s.phase === "signed-out" ? "You are signed out of RPE." : null));
  const connection = useSelect(app.client.state, s => s.phase);
  const column = useSelect(settings.values, s => s.boardColumnPx);
  const [wide, setWide] = useState(false);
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
  const anchor = useRef<{ talk: string; id: string; top: number } | null>(null);
  const entries = useRef(shown.thread?.entries);
  const capture = () => {
    const el = holder.current, s = scroller.current;
    if (!el || !s || anchor.current) return;
    const top = s === document.scrollingElement ? 0 : s.getBoundingClientRect().top;
    const row = Array.from(el.querySelectorAll<HTMLElement>("[data-talk-entries] [data-entry]"))
      .find(item => item.getBoundingClientRect().bottom > top);
    if (row?.dataset.entry && landed.current)
      anchor.current = { talk: landed.current, id: row.dataset.entry, top: row.getBoundingClientRect().top };
  };

  useLayoutEffect(() => {
    const made = openDesk(app.client, chat, next => {
      if (!following.current && next.thread?.entries !== entries.current) capture();
      entries.current = next.thread?.entries;
      setShown(next);
    }, { timers: app.timers, redrawMs: () => settings.values.get().redrawMs, toolMs: () => settings.values.get().jobPollMs, rows: () => settings.values.get().boardRows }, document, app);
    desk.current = made;
    setInChat(chat !== null);
    return () => {
      made.dispose();
      desk.current = null;
    };
  }, [chat]);
  useLayoutEffect(() => {
    anchor.current = null;
    landed.current = null;
    desk.current?.address(open);
  }, [open, chat, starting]);
  const priorPick = useRef(shown.selection);
  useLayoutEffect(() => {
    const was = priorPick.current;
    const pick = priorPick.current = shown.selection;
    if (pick?.kind === "loading" || pick?.kind === "checking" ||
        pick?.kind === "problem" && pick.reason === "changed") return;
    const node = holder.current;
    if (pick) {
      const panel = node?.querySelector<HTMLElement>("[data-record-picker]");
      if (panel) {
        panel.scrollTop = 0;
        panel.focus({ preventScroll: true });
        panel.scrollIntoView({ block: "nearest" });
      }
    } else if (was && !shown.sending) node?.querySelector<HTMLElement>("[data-record-open] button")?.focus();
  }, [shown.selection]);
  const priorOpening = useRef<string | null>(null);
  useLayoutEffect(() => {
    const panel = holder.current?.querySelector<HTMLElement>("[data-local-history]");
    if (shown.history && panel) {
      if (priorOpening.current !== shown.history.row.id || shown.history.result) {
        panel.focus();
        panel.scrollIntoView({ block: "nearest" });
      }
      priorOpening.current = shown.history.row.id;
    } else if (priorOpening.current) {
      const rows = holder.current?.querySelectorAll<HTMLElement>("[data-opening]") ?? [];
      const row = Array.from(rows).find(el => el.getAttribute("data-opening") === priorOpening.current);
      priorOpening.current = null;
      row?.querySelector("button")?.focus();
    }
  }, [shown.history?.row, shown.history?.result]);
  // The drawer and the web layout can have different room at the same viewport width.
  useLayoutEffect(() => {
    const pane = holder.current?.querySelector<HTMLElement>(".rpe-open-session");
    if (!pane || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setWide(pane.clientWidth >= 2 * column));
    observer.observe(pane);
    return () => observer.disconnect();
  }, [open, shown.open, drafting, column]);
  // The draft of the thread now shown: taken up where it was left.
  useEffect(() => setDraft(DRAFTS.get(key)), [key]);
  // A list read to its end lets go the drafts of its threads that are gone from it.
  useEffect(() => {
    for (const [of, list] of [[chat, shown.lists.chat], ["none", shown.lists.none]] as const) {
      if (shown.chat === chat && of !== null && !list.loading && !list.displaced && list.next === null && list.problem === null) DRAFTS.sweep(of, new Set(list.items.map((t) => t.id)));
    }
  }, [shown.lists]);
  // What waits to be written to storage is written when the page goes or the browser leaves it.
  useEffect(() => {
    const flush = (): void => {
      desk.current?.leave();
      DRAFTS.flush();
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);
  // What Enter does, and how a message sent while it works joins that work: read for this chat.
  useEffect(() => {
    const request = new AbortController();
    preferences.current = request;
    const query = (under: string) => ({ signal: request.signal, query: chat === null ? { under } : { under, chat } });
    app.client.call("GET /api/v1/settings/values", {}, query("assistant.enter")).then(
      (reply) => {
        const mode = reply.values["assistant.enter"];
        if (!request.signal.aborted && ENTER_MODES.includes(mode as EnterMode)) setEnterMode(mode as EnterMode);
      },
      // The device's own way stays until the next read.
      () => undefined,
    );
    app.client.call("GET /api/v1/settings/values", {}, query("talk.whileBusy")).then(
      (reply) => {
        const way = reply.values["talk.whileBusy"];
        if (!request.signal.aborted) setWhileBusy(way === "follow-up" ? "follow-up" : "steer");
      },
      () => undefined,
    );
    return () => {
      request.abort();
      preferences.current = null;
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
      if (s !== null && following.current && !holder.current?.querySelector("[data-local-history]")) toLatest(s);
    };
    track();
    const bar = holder.current?.closest(".rpe-drawer")?.querySelector(".rpe-drawer-bar");
    const observer = bar && typeof ResizeObserver !== "undefined" ? new ResizeObserver(onResize) : null;
    if (bar) observer?.observe(bar);
    window.addEventListener("resize", onResize);
    globalThis.visualViewport?.addEventListener("resize", onResize);
    globalThis.visualViewport?.addEventListener("scroll", onResize);
    return () => {
      unfollow.current?.();
      unfollow.current = null;
      observer?.disconnect();
      scroller.current = null;
      window.removeEventListener("resize", onResize);
      globalThis.visualViewport?.removeEventListener("resize", onResize);
      globalThis.visualViewport?.removeEventListener("scroll", onResize);
    };
  }, []);
  // A thread opens at its latest words; what comes after follows only while he is at the latest.
  useLayoutEffect(() => {
    const s = track();
    const thread = shown.thread;
    if (s === null || thread === null || drafting) return;
    const keep = anchor.current;
    anchor.current = null;
    if (keep && keep.talk === thread.talk.id) {
      const row = Array.from(holder.current?.querySelectorAll<HTMLElement>("[data-talk-entries] [data-entry]") ?? [])
        .find(el => el.dataset.entry === keep.id);
      if (row) s.scrollTop += row.getBoundingClientRect().top - keep.top;
      setBehind(true);
      return;
    }
    const mark = `${thread.entries.at(-1)?.id}:${thread.entries.length}:${thread.tail.content.length}:${thread.work.run}:${thread.work.seq}:${thread.said ?? ""}`;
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

  const go = (to: string | null): void => {
    desk.current?.leave();
    if (to === at) desk.current?.address(open);
    app.go({ page: "assistant", chat, at: to === null ? [] : [to] });
  };
  const write = (text: string): void => {
    if (text !== draft) desk.current?.changedDraft();
    setDraft(text);
    // A thread's draft is kept with the list it is in, once the thread is read, so it goes when the thread is no longer listed.
    const thread = shown.thread?.talk;
    DRAFTS.put(key, text, thread !== undefined && thread.agent && thread.id === open ? (thread.chat ?? "none") : null);
  };
  return (
    <div ref={holder} class="rpe-talk-holder">
      <AssistantView
        shown={shown}
        connection={connection}
        wide={wide}
        onNewest={list => desk.current?.newest(list)}
        onRefresh={() => desk.current?.refresh()}
        onCheck={op => desk.current?.check(op)}
        onRespond={(q, text) => desk.current?.respond(q, text)}
        onRange={(entry, field, next) => desk.current?.range(entry, field, next)}
        onDismiss={() => desk.current?.dismiss()}
        now={app.timers.now()}
        starting={starting}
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
          const signal = preferences.current?.signal;
          const was = enterMode;
          setEnterMode(mode);
          setEnterProblem(null);
          app.client.call("PUT /api/v1/settings", {}, { signal, singleAttempt: true, body: { level: "global", key: "assistant.enter", value: mode } }).then(
            () => undefined,
            (error: unknown) => {
              if (signal?.aborted) return;
              setEnterMode(was);
              setEnterProblem(`Not saved: ${error instanceof Error ? error.message : String(error)}`);
            },
          );
        }}
        onDrafting={setDrafting}
        onLatest={() => {
          const s = scroller.current;
          if (s === null) return;
          if (shown.thread?.displaced) desk.current?.refresh();
          following.current = true;
          setBehind(false);
          toLatest(s);
        }}
        onDraft={write}
        onInChat={setInChat}
        onOpen={go}
        onChoose={row => desk.current?.choose(row)}
        onCustody={(row, kept) => desk.current?.custody(row, kept)}
        onInspect={row => desk.current?.inspect(row)}
        onPosition={(row, at) => desk.current?.position(row, at)}
        onLeave={() => {
          desk.current?.leave();
          if (at) go(null);
        }}
        onLive={(session, run, generation) => {
          if (open === session) app.go({ page: "live", chat: null, at: ["talk", session, run, generation] });
        }}
        onStart={() => go(NEW)}
        onRecord={(action, before) => desk.current?.record(action, before)}
        onSend={() => {
          const text = shown.selection ? draft : draft.trim();
          if (!text.trim()) return;
          // Kept until RPE took it, so a message refused is still there to send again.
          const from = key;
          const taken = (): void => {
            if (DRAFTS.get(from) !== draft) return;
            DRAFTS.clear(from);
            if (shownKey.current === from) {
              setDraft("");
              setDrafting(false);
            }
          };
          following.current = true;
          if (starting)
            desk.current?.start(text, inChat, (id) => {
              taken();
              if (shownKey.current === from) go(id);
            });
          else desk.current?.say(text, taken, shown.selection);
        }}
        onMore={(list) => desk.current?.more(list)}
        onEarlier={() => {
          following.current = false;
          desk.current?.earlier();
        }}
        onStop={() => desk.current?.stop(shown.thread?.talk.stoppable)}
        onClose={() => desk.current?.close()}
        onUndo={(change, page) => desk.current?.undo(change, page)}
        onChanges={(page, back) => desk.current?.changes(page, back)}
        onAnswer={(approval, go, observed) => desk.current?.answer(approval, go, observed)}
      />
    </div>
  );
}

export const entry: PageEntry = { id: "assistant", title: "Assistant", icon: "sparkle", shells: ["web", "drawer"], needsChat: false, withChat: true, often: true, order: 15, render: (route) => <AssistantPage chat={route.chat ?? null} at={route.at} /> };
