// The frame both shells put the pages in: the bars that offer the pages (`PagesBar`, made from the pages'
// own entries, `page-list.ts`), which page a route shows (`PageFor`), and what stands above and in front
// of the page: the line that says which road the page reaches RPE by, what the extension lacks and what
// went wrong, and what an update left waiting for the user's own files (`Frame`). A page is offered by
// both shells by its own entry, with no edit here. Whatever a page or a notice throws is held where it was
// thrown (`Caught`), so the bars and the frame always draw: a page says in its place that it could not be
// shown, and where to compare the builds (`PageFailed`).

import { Component, type ComponentChildren } from "preact";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { Icon, type IconName } from "./icons";
import { createStore, useSelect } from "./store";
import { LIVE_USER, type ExtensionStatusReply, type FileUpdatesReply, type MissingPermissionShown } from "../shared/api";
import { useRoad } from "./rph/use-rpe-daemon";
import { BootstrapPart } from "./pages/jobs/bootstrap";
import { AppContext, drawerClient, type Route, useApp } from "./app";
import { Badge, Banner, Button, Disclosure, Empty } from "../frontend/components";
import { type ClientState, NoSuchRoute, type RpeClient } from "./client";
import type { PageEntry } from "./page-entry";
import { PAGES } from "./page-list";
import { movedWaiting, UPDATES_VIEW, updatesWatch } from "./updates";
import { Identity, pageHeader, pagesDiffer, serverHeader } from "./pages/runtime/identity";
import { buildWords } from "./pages/runtime/build-words";
import { errorWords, num } from "./words";

/** Where a page's navigation entry goes, for the chat the page is on: a page that is about a chat, or can show one's own levels, takes it. */
export function routeFor(id: string, chat: string | null, pages: readonly PageEntry[] = PAGES): Route {
  if (id === "bootstrap") return { page: "jobs", chat, at: ["~bootstrap"] };
  const page = pages.find((entry) => entry.id === id);
  return page?.needsChat === true || page?.withChat === true ? { page: id, chat } : { page: id };
}

/** Where a bar of pages is: across the top of the web shell, at its foot at phone width, or atop the drawer. */
export type BarPlace = "top" | "foot" | "drawer";

export interface PagesBarProps {
  place: BarPlace;
  /** The id of the page shown. */
  current: string;
  /** The pages the bar offers; every page of the shells when left out. */
  pages?: readonly PageEntry[];
  disabled(item: PageEntry): boolean;
  go(id: string): void;
}

/**
 * The room a list hanging from a bar has before the edge of what shows it: the window's, or that of a panel which clips what overflows
 * it (Lumiverse's drawer). Down from the list's top, or up from its foot for the bar at the foot of the screen.
 */
function roomFor(list: HTMLElement, upward: boolean): number {
  const at = list.getBoundingClientRect();
  let top = 0;
  let bottom = window.innerHeight;
  for (let el = list.parentElement; el !== null; el = el.parentElement) {
    if (getComputedStyle(el).overflowY === "visible") continue;
    const box = el.getBoundingClientRect();
    top = Math.max(top, box.top);
    bottom = Math.min(bottom, box.bottom);
  }
  return Math.max(0, Math.floor(upward ? at.bottom - top : bottom - at.top));
}

// UX §3.1. Bootstrap is a deep link to the same control as Jobs.
const groups = [
  ["World & Story", ["world", "cast", "story", "lore", "places", "quests", "build"]],
  ["Agents & Sessions", ["agents", "sessions", "jobs", "bootstrap"]],
  ["Workspace & Rules", ["files", "prompt", "rules", "settings", "connections"]],
  ["System & Storage", ["usage", "storage", "runtime", "migration", "chats"]],
] as const;

export function PagesBar(props: PagesBarProps) {
  const { place, current } = props;
  const [open, setOpen] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const listed = useRef<HTMLDivElement>(null);
  const listId = useId();
  useEffect(() => setOpen(false), [current]);
  useLayoutEffect(() => {
    const list = listed.current;
    if (!open || list === null) return;
    const end = () => {
      if (list.scrollHeight <= list.clientHeight + list.scrollTop + 1) list.setAttribute("data-end", "");
      else list.removeAttribute("data-end");
    };
    const fit = () => {
      list.style.setProperty("--rpe-more-room", `${roomFor(list, place === "foot")}px`);
      end();
    };
    list.addEventListener("scroll", end);
    fit();
    window.addEventListener("resize", fit);
    return () => { window.removeEventListener("resize", fit); list.removeEventListener("scroll", end); };
  }, [open, place]);
  const items = (props.pages ?? PAGES).filter((item) => item.shells.includes(place === "drawer" ? "drawer" : "web"));
  const jobs = items.find(item => item.id === "jobs");
  if (jobs) items.push({ ...jobs, id: "bootstrap", title: "Bootstrap" });
  const rest = items.filter(item => !item.often || item.id === "world" || item.id === "chats");
  const go = (id: string): void => {
    setOpen(false);
    props.go(id);
  };
  /** An entry's words: its icon and title in the web shell, its title alone among the drawer's tabs. */
  const face = (icon: IconName, title: string) =>
    place === "drawer" ? (
      title
    ) : (
      <>
        <Icon name={icon} size={18} />
        <span class="lre-bottomnav-label">{title}</span>
      </>
    );
  const entries = items
    .filter((item) => !rest.includes(item))
    .map((item) => (
      <button key={item.id} type="button" aria-current={item.id === current ? "page" : undefined} disabled={props.disabled(item)} onClick={() => go(item.id)}>
        {face(item.icon, item.title)}
      </button>
    ));
  const moreButton = (
    <button ref={more} type="button" class="rpe-more" aria-expanded={open ? "true" : "false"} aria-controls={open ? listId : undefined} aria-current={rest.some((item) => item.id === current) ? "page" : undefined} disabled={rest.every((item) => props.disabled(item))} onClick={() => setOpen(!open)}>
      {face("more", "More")}
    </button>
  );
  const list = open ? (
    <>
      <div class="rpe-more-away" onClick={() => setOpen(false)} />
      <div ref={listed} id={listId} class="rpe-more-list" role="group" aria-label="More pages">
        {groups.map(([label, ids]) => {
          const links = rest.filter(item => (ids as readonly string[]).includes(item.id))
            .sort((a, b) => (ids as readonly string[]).indexOf(a.id) - (ids as readonly string[]).indexOf(b.id));
          return links.length ? <><strong>{label}</strong>{links.map(item => (
          <button key={item.id} type="button" aria-current={item.id === current ? "page" : undefined} disabled={props.disabled(item)} onClick={() => go(item.id)}>
            <Icon name={item.icon} size={16} />
            <span>{item.title}</span>
          </button>
        ))}</> : null;
        })}
      </div>
    </>
  ) : null;
  const onKeyDown = (event: KeyboardEvent): void => {
    if (!open || event.key !== "Escape") return;
    // Kept from the page around it (Lumiverse's drawer): Escape here closes only the list.
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    more.current?.focus();
  };
  if (place === "drawer") {
    return (
      <nav class="rpe-drawer-nav" aria-label="RPE's pages" onKeyDown={onKeyDown}>
        <div class="lre-tabs">
          {entries}
          {moreButton}
        </div>
        {list}
      </nav>
    );
  }
  return (
    <nav class={place === "top" ? "rpe-web-nav" : "rpe-web-bottom"} aria-label="Pages" onKeyDown={onKeyDown}>
      {place === "top" ? <>{entries}{moreButton}</> : <div class="lre-bottomnav">{entries}{moreButton}</div>}
      {list}
    </nav>
  );
}

/** The page a route shows, by its entry: with a chat where the page needs one and none is open, a way to one. */
export function PageFor(props: { route: Route; pages?: readonly PageEntry[] }) {
  const app = useApp();
  const { route } = props;
  if (route.page === "jobs" && route.at?.[0] === "~bootstrap") return <BootstrapPart chat={route.chat ?? null} />;
  const entry = (props.pages ?? PAGES).find((page) => page.id === route.page);
  if (entry === undefined) {
    return (
      <Empty icon="alert" title="No such page">
        <span>RPE has no page called {route.page}.</span>
      </Empty>
    );
  }
  if (!entry.needsChat) return <>{entry.render(route)}</>;
  const chat = route.chat ?? null;
  if (chat === null) {
    return app.shell === "drawer" ? (
      <Empty icon="message" title="Open a chat">
        <span>RPE's pages show the chat Lumiverse has open.</span>
      </Empty>
    ) : (
      <Empty icon="message" title="Pick a chat first">
        <Button onClick={() => app.go({ page: "chats" })}>See the chats</Button>
      </Empty>
    );
  }
  return <>{entry.render({ ...route, chat })}</>;
}

/** Which road the page is on, in a line: straight to RPE, or through Lumiverse and why; or why it is on none. */
export function RoadLine(props: { state: ClientState; onRetry: () => void }) {
  const { state } = props;
  switch (state.phase) {
    case "idle":
      return null;
    case "connecting":
      return (
        <div class="rpe-road" data-road="none">
          <Badge>Connecting</Badge>
          <span>Reaching RPE…</span>
        </div>
      );
    case "direct":
      return (
        <div class="rpe-road" data-road="direct">
          <Badge tone="pos">Direct</Badge>
          <span>
            straight to RPE at <code class="lre-id">{state.address}</code>
          </span>
        </div>
      );
    case "relay":
      return (
        <div class="rpe-road" data-road="relay">
          <Disclosure summary={<span class="lre-inline"><Badge tone="warn">Through Lumiverse</Badge><span>RPE is reached by way of its extension</span></span>}>
            <span class="rpe-line">{state.why}</span>
          </Disclosure>
        </div>
      );
    case "failed":
      return (
        <div data-road="failed">
          <Banner tone="neg" icon="alert" title="Not connected to RPE" actions={<Button onClick={props.onRetry}>Try again</Button>}>
            <span>{state.error}</span>
          </Banner>
        </div>
      );
    case "signed-out":
      return null;
  }
}

/** What a page has heard of RPE's extension in Lumiverse. */
export interface ExtensionWord {
  /** RPE's word, from its status route; null until it has come. */
  rpe: ExtensionStatusReply | null;
  /** The extension's own word on what it lacks, fresher than RPE's, where the page has one (the drawer); null where it has none. */
  own: readonly MissingPermissionShown[] | null;
  /** Why RPE's word could not be read; null when it was. */
  problem: string | null;
}

/**
 * How RPE's extension in Lumiverse stands, until it is put right (plan §4.2): it does not hold RPE's
 * registration, so chats on RPE's connection are not played, in RPE's words; or it lacks permissions,
 * each named with the extension's own reason for it. Nothing while all is well.
 */
export function ExtensionNotice(props: { word: ExtensionWord; onCheck: () => void }) {
  const { rpe, problem } = props.word;
  const missing = lackedBy(props.word);
  const check = <Button onClick={props.onCheck}>Check again</Button>;
  return (
    <>
      {rpe?.sockets && [rpe.sockets.events, rpe.sockets.relay].some(s => ["waiting", "lost", "refused"].includes(s)) && (
        <Banner tone="neg" icon="alert" title="Lumiverse connection interrupted" actions={check}>
          <span>Chat events · {rpe.sockets.events}</span><br />
          <span>Drawer relay · {rpe.sockets.relay}</span><br />
          <span>{[rpe.sockets.events, rpe.sockets.relay].some(s => s === "lost" || s === "refused")
            ? "Sign in to Lumiverse again to reconnect." : "RPE will request a fresh ticket automatically."}</span>
        </Banner>
      )}
      {rpe === null || rpe.registered ? null : (
        <Banner tone="neg" icon="alert" title="Chats on RPE's connection are not being played" actions={check}>
          <span>RPE's extension in Lumiverse does not hold RPE's registration.</span>
          {rpe.why === null ? null : <> <span>{rpe.why}</span></>}
        </Banner>
      )}
      {missing.length === 0 ? null : (
        <Banner tone="neg" icon="lock" title="RPE's extension is missing permissions" actions={check}>
          <ul class="rpe-reports">
            {missing.map((m) => (
              <li key={m.permission}>
                <strong>{m.permission}</strong>: {m.why}
              </li>
            ))}
          </ul>
        </Banner>
      )}
      {problem === null ? null : (
        <Banner tone="warn" icon="alert" title="RPE did not say how its extension in Lumiverse stands" actions={check}>
          <span>{problem}</span>
        </Banner>
      )}
    </>
  );
}

/** What the page has heard from RPE of its extension. */
export type ExtensionHeard = Pick<ExtensionWord, "rpe" | "problem">;

/**
 * Reads RPE's word on its extension each time the page reaches RPE, each time the page is told to read
 * afresh (following began, or updates were lost on the way), on `check()`, and the moment RPE publishes
 * a change of it on the user's own channel (`LIVE_USER`: the registration lost, a permission granted or
 * withdrawn, the extension stopped or started), which the page follows while it watches. Only the latest
 * read's answer is told.
 */
export function watchExtension(client: RpeClient, onChange: (heard: ExtensionHeard) => void): { check(): void; stop(): void } {
  let heard: ExtensionHeard = { rpe: null, problem: null };
  let asked = 0;
  let alive = true;
  const read = (): void => {
    const { phase } = client.state.get();
    if (!alive || (phase !== "direct" && phase !== "relay")) return;
    const mine = ++asked;
    const tell = (next: ExtensionHeard): void => {
      if (!alive || mine !== asked) return;
      heard = next;
      onChange(next);
    };
    client.call("GET /api/v1/status/extension", {}).then(
      (rpe) => tell({ rpe, problem: null }),
      (error: unknown) => tell({ rpe: heard.rpe, problem: errorWords(error) }),
    );
  };
  const offState = client.state.subscribe(read);
  const offReset = client.onReset(read);
  const offUser = client.follow(LIVE_USER, { events: read, reset: () => undefined, refused: () => undefined });
  read();
  return {
    check: read,
    stop() {
      alive = false;
      offState();
      offReset();
      offUser();
    },
  };
}

/** The permissions the extension lacks, by its own word where the page has one (the drawer, where it is fresher), else by RPE's. */
export function lackedBy(word: ExtensionWord): readonly MissingPermissionShown[] {
  return word.own ?? word.rpe?.missing ?? [];
}

/** UX §3.1. A dismissal is local to this browser session and this set of changes. */
export function UpdatesNotice(props: { waiting: number; moved?: number; settings?: number; onList: (() => void) | null; dismiss?(): void }) {
  const { waiting, settings = 0, moved = 0, onList } = props;
  if ((!waiting && !settings) || !onList) return null;
  return <div class="rpe-update" data-updates-waiting={waiting}
    title={`Your copies are unchanged. ${moved} renamed files · ${settings} settings to review`}>
    <span>{waiting ? `${num(waiting)} updated file${waiting === 1 ? "" : "s"}` : `${num(settings)} changed setting${settings === 1 ? "" : "s"}`} to review ·</span>
    <button onClick={onList}>Review</button>
    {props.dismiss && <button aria-label="Dismiss for this session" onClick={props.dismiss}>×</button>}
  </div>;
}

/**
 * What both shells put the pages in: the road line, how RPE's extension stands, what an update left waiting, and the page. While
 * the extension lacks a permission no page is shown: the notice stands in front of them (the page behind it
 * stays as it was, out of reach and out of sight), it cannot be dismissed, and it goes only when the
 * permission is granted, the moment RPE or the extension says so. What an update left waiting is read once, when the page first
 * reaches RPE, and again when a page acts on it (`updates.ts`): never on a timer.
 */
type PageProps = { route: Route; pages?: readonly PageEntry[] };

function DrawerTab({ route, pages, active, selected }: PageProps & { active: boolean; selected: boolean }) {
  const app = useApp();
  const [tab] = useState(() => {
    const visible = createStore(active);
    const place = createStore(route);
    const client = drawerClient(app.client, visible, place);
    return { visible, place, app: { ...app, client, route: place } };
  });
  useLayoutEffect(() => {
    if (JSON.stringify(tab.place.get()) !== JSON.stringify(route)) tab.place.set(route);
    tab.visible.set(active);
  }, [active, route]);
  useLayoutEffect(() => () => tab.app.client.close(), []);
  return <div data-active-tab={selected ? route.page : undefined} hidden={!selected} style={{ display: selected ? "contents" : "none" }}>
    <AppContext.Provider value={tab.app}>
      <Caught at={JSON.stringify(route)} retry={active} shown={(error, again) => active ? <PageFailed error={error} route={route} onAgain={again} /> : null}>
        <PageFor route={route} pages={pages} />
      </Caught>
    </AppContext.Provider>
  </div>;
}

const visiblePage = createStore(true);
export function DrawerPages({ route, pages }: PageProps) {
  const app = useApp();
  const visible = useSelect(app.client.visible ?? visiblePage, value => value);
  const [foreground, setForeground] = useState(!globalThis.document?.hidden);
  useLayoutEffect(() => {
    const doc = globalThis.document;
    const update = () => setForeground(!doc?.hidden);
    doc?.addEventListener?.("visibilitychange", update);
    return () => doc?.removeEventListener?.("visibilitychange", update);
  }, []);
  const visited = useRef(new Map<string, Route>());
  visited.current.set(route.page, route);
  return <>{[...visited.current].map(([page, place]) =>
    <DrawerTab key={page} route={place} pages={pages} selected={page === route.page} active={foreground && visible && page === route.page} />)}</>;
}

export function Transport() {
  const { client, shell } = useApp();
  const phase = useSelect(client.state, s => s.phase);
  const road = useRoad(phase);
  if (phase === "failed" && shell === "drawer") return <button onClick={() => client.reconnect()}>Retry connection</button>;
  return <span class="rpe-transport" role="status">{road}</span>;
}

export function Frame(props: PageProps & { activeChat?: string | null }) {
  const app = useApp();
  const state = useSelect(app.client.state, (s) => s);
  const own = useSelect(app.client.missing, (m) => m);
  const [heard, setHeard] = useState<ExtensionHeard>({ rpe: null, problem: null });
  const watcher = useRef<{ check(): void } | null>(null);
  useEffect(() => {
    const watching = watchExtension(app.client, setHeard);
    watcher.current = watching;
    return watching.stop;
  }, []);
  const reached = state.phase === "direct" || state.phase === "relay";
  const watch = updatesWatch(app.client);
  const updates = useSelect(watch.held, (reply) => reply);
  useEffect(() => {
    if (reached) watch.once();
  }, [reached]);
  const listing = props.route.page === "files" && props.route.at?.[0] === UPDATES_VIEW;
  const word: ExtensionWord = { rpe: reached ? heard.rpe : null, own, problem: reached ? heard.problem : null };
  const notice = <ExtensionNotice word={word} onCheck={() => watcher.current?.check()} />;
  const blocked = lackedBy(word).length > 0;
  // Where the frame is, as `Caught` tells one place from another: the page, the chat and the inner place.
  const at = JSON.stringify([props.route.page, props.route.chat ?? null, props.route.at ?? []]);
  return (
    <>
      <div class="lre-stack rpe-notices">
        <Caught at={at} shown={() => null}>
          {/* Recovery and the web failure notice retain their retry actions. */}
          {state.phase !== "failed" || app.shell === "drawer" ? null : <RoadLine state={state} onRetry={() => app.client.reconnect()} />}
          {blocked ? null : notice}
          {blocked || updates === null ? null : <UpdatesWaiting updates={updates} onList={listing ? null : () => app.go({ page: "files", chat: props.route.chat ?? null, at: [UPDATES_VIEW] })} />}
        </Caught>
      </div>
      <div class="rpe-frame" data-blocked={blocked ? "yes" : "no"}>
        <div class="rpe-frame-page" aria-hidden={blocked ? "true" : undefined} {...(blocked ? { inert: true } : {})}>
          <DrawerPages key={JSON.stringify(props.activeChat)} {...props} />
        </div>
        {blocked ? (
          <div class="rpe-frame-block" role="alert">
            <Caught at={at} shown={() => null}>
              {notice}
            </Caught>
          </div>
        ) : null}
      </div>
    </>
  );
}

/** The notice of what an update left waiting, from the list as read: drawn under the notices' `Caught`, so nothing in it takes the frame down. */
function UpdatesWaiting(props: { updates: FileUpdatesReply; onList: (() => void) | null }) {
  const { updates } = props;
  const key = "rpe:updates-dismissed";
  const [hidden, hide] = useState(() => {
    try { return sessionStorage.getItem(key); } catch { return null; }
  });
  const signature = useMemo(() => JSON.stringify([updates.waiting, updates.files.map(f => [f.hash, f.at, f.settled !== null]), updates.settings.length]), [updates]);
  if (signature === hidden) return null;
  return <UpdatesNotice dismiss={() => {
    hide(signature);
    try { sessionStorage.setItem(key, signature); } catch { /* Memory only. */ }
  }} waiting={updates.waiting} moved={movedWaiting(updates)} settings={updates.settings.length} onList={props.onList} />;
}

/**
 * What the frame holds a throw of in: whatever its children throw while drawn is caught here and shown as `shown` says, for as long as the
 * frame stays at the place (`at`) it was thrown at, so the bars of pages and the rest of the frame always draw and work. A new place tries
 * the children afresh, and so does `again`. Without it one page's throw took every page with it: Preact keeps no tree it could not draw, and
 * every later draw of the frame threw again. A page newer than RPE on the server (the drawer, between Lumiverse's update of the extension and
 * RPE's restart onto the build it brought) is the case it was made for; a fault of the page itself is caught the same way.
 */
export class Caught extends Component<{ at: string; retry?: boolean; shown(error: unknown, again: () => void): ComponentChildren; children?: ComponentChildren }, { error: unknown; at: string | null }> {
  override state: { error: unknown; at: string | null } = { error: null, at: null };

  override componentDidCatch(error: unknown): void {
    this.setState({ error, at: this.props.at });
  }

  // A place left lets go of what was caught there, so coming back to it (after RPE was updated, say) tries the children afresh.
  override componentDidUpdate(previous: { at: string; retry?: boolean }): void {
    if ((previous.at !== this.props.at || this.props.retry && !previous.retry) && this.state.at !== null) this.setState({ error: null, at: null });
  }

  override render(): ComponentChildren {
    if (this.state.at === null || this.state.at !== this.props.at) return this.props.children;
    return this.props.shown(this.state.error, () => this.setState({ error: null, at: null }));
  }
}

/**
 * In the page's place, where it threw: that it could not be shown. Where RPE on the server has no route the page asked for, or runs another
 * build than these pages, with both builds and the way to Runtime, where its Update is. The error's
 * own words are folded beneath, for whoever looks for the fault. It reads nothing it could throw on: the builds route answers alike in every
 * build from 3.2.1.3.06 on, and a read that fails leaves the build unnamed.
 */
export function PageFailed(props: { error: unknown; route: Route; onAgain(): void }) {
  const app = useApp();
  const pages = pageHeader(app.build);
  const [running, setRunning] = useState<ReturnType<typeof pageHeader> | null>(null);
  useEffect(() => {
    if (pages.id === null) return undefined;
    let alive = true;
    app.client.call("GET /api/v1/status/builds", {}).then(
      (reply) => {
        if (alive && typeof reply?.builds?.running === "string") setRunning(serverHeader(reply.builds));
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, []);
  const skew = running && pagesDiffer(pages, running);
  const needsBuilds = skew || props.error instanceof NoSuchRoute;
  const toRuntime = needsBuilds && props.route.page !== "runtime";
  return (
    <div class="lre-stack rpe-page" data-page-failed={needsBuilds ? "builds" : "fault"}>
      <Banner
        tone="warn"
        icon="alert"
        title="This page could not be shown"
        actions={
          <>
            {toRuntime ? <Button onClick={() => app.go(routeFor("runtime", props.route.chat ?? null))}>Go to Runtime</Button> : null}
            <Button onClick={props.onAgain}>Try again</Button>
          </>
        }
      >
        {skew && pages.state === "verified" && running.state === "verified" ? (
          <div class="lre-stack">
            <Identity title={buildWords.server} header={running} />
            <Identity title={buildWords.pages} header={pages} />
          </div>
        ) : <span>
          {!needsBuilds
            ? "Something in it went wrong while it was drawn. The other pages still work."
            : skew && running.id && pages.id ? buildWords.mismatch(running.id, pages.id) : buildWords.missingRoute}
        </span>}
      </Banner>
      <Disclosure summary="What failed" defaultOpen>
        <code class="lre-id">{errorWords(props.error)}</code>
      </Disclosure>
    </div>
  );
}
