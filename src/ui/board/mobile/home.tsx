// Live §5.4. The phone opens on the scene. Only the current stop on the
// stack mounts its body. The page owns the watch, steering and scene cut.
import { words } from "./words";
import { useContext, useLayoutEffect, useRef, useState } from "preact/hooks";
import { scrollParent } from "../../../frontend/scroll";
import { CommandStatus } from "../controls";
import { commandWords } from "../command-words";
import { Waiting } from "../waiting";
import { focusOf, mobilePin, quickFocus, waitingCut } from "./selection";
import { acceptsShortcut } from "../desktop-focus";
import { useBindings, useLocations, type Place } from "../locations";
import { Icon } from "../../icons";
import { useUiSetting } from "../../ui-settings";
import { cut as shorten } from "../../words";
import { Detail, RecordDetail } from "./detail";
import { destination, type MobileProps, MobileStatus, type Navigation, ready, type Screen, Stack } from "./navigation";
import { Feed, Operators } from "./operator";
import { QuickSheet } from "./quick-steer";
import { OperatorStrip, Scene, Status } from "./scene";

export { mobilePin } from "./selection";
export { type MobileProps, MobileStatus, useMobileNavigation } from "./navigation";

// A drawer may occupy only part of the visual viewport. Follow the same
// keyboard and bottom-bar limits as the Assistant without scrolling the host.
function measure(root: HTMLElement) {
  const parent = scrollParent(root);
  const view = window.visualViewport;
  const bar = root.closest(".rpe-web")?.querySelector(".rpe-web-bottom");
  const size = () => {
    const rect = root.getBoundingClientRect();
    let bottom = Math.min(parent?.getBoundingClientRect().bottom ?? Infinity,
      view ? view.offsetTop + view.height : window.innerHeight);
    if (bar && getComputedStyle(bar).position === "fixed" && bar.getBoundingClientRect().height) {
      bottom = Math.min(bottom, bar.getBoundingClientRect().top);
    }
    const top = Math.max(rect.top, view?.offsetTop ?? 0);
    root.style.setProperty("--rm-room", Math.max(0, bottom - top) + "px");
  };
  const observer = new ResizeObserver(size);
  observer.observe(root);
  const header = root.closest(".rpe-drawer")?.querySelector(".rpe-drawer-bar");
  if (header) observer.observe(header);
  const links = root.closest(".rpe-page")?.querySelector(".rpe-live-links");
  if (links) observer.observe(links);
  if (parent) observer.observe(parent);
  if (bar) observer.observe(bar);
  size();
  window.addEventListener("resize", size);
  (parent ?? window).addEventListener("scroll", size);
  view?.addEventListener("resize", size);
  view?.addEventListener("scroll", size);
  return () => {
    observer.disconnect();
    window.removeEventListener("resize", size);
    (parent ?? window).removeEventListener("scroll", size);
    view?.removeEventListener("resize", size);
    view?.removeEventListener("scroll", size);
  };
}

export function Mobile(data: MobileProps) {
  const { steer } = data;
  const access = steer.source.page?.access;
  const reader = useRef({ steer, access, key: 0, ignore: false, id: data.focusId, pin: data.focusPin });
  const echo = useRef<{ id: string; pin?: string } | undefined>(undefined);
  const last = reader.current;
  if (last.steer !== steer || access && access !== last.access) {
    echo.current = undefined;
    reader.current = { steer, access, key: last.key + 1, ignore: !!last.access, id: data.focusId, pin: data.focusPin };
  } else if (data.focusId !== last.id || data.focusPin !== last.pin) {
    // An external selection changes the layout. An echo of a local press
    // only updates the common page and must not clear Back history.
    if (echo.current && (data.focusId ?? "") === echo.current.id && data.focusPin === echo.current.pin) {
      last.id = data.focusId;
      last.pin = data.focusPin;
    } else reader.current = { steer, access, key: last.key + 1, ignore: false, id: data.focusId, pin: data.focusPin };
    echo.current = undefined;
  }
  if (steer.source.signal?.aborted || steer.problem === commandWords.access) {
    return <div class="rpe-mobile" role="alert">{commandWords.access}</div>;
  }
  const owner = reader.current;
  return <Theater key={owner.key} {...data} focusId={owner.ignore ? undefined : data.focusId}
    focusPin={owner.ignore ? undefined : data.focusPin} focus={(id, pin) => {
      if (reader.current !== owner) return;
      owner.ignore = false;
      echo.current = { id, pin };
      data.focus(id, pin);
    }}/>;
}

function Theater(data: MobileProps) {
  const status = useContext(MobileStatus);
  const { steer, board } = data;
  const view = useLocations();
  const saved = view.phone;
  const cut = waitingCut(steer);
  const limit = Math.min(data.rows, useUiSetting("rowsAtOnce"));
  const chars = useUiSetting("titleChars");
  const root = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const history = useRef<Place[]>(saved?.history ?? []);
  const opener = useRef<HTMLElement | null>(null);
  const [place, visit] = useState<Place>(() => {
    const id = data.focusId || undefined;
    const pin = data.focusPin;
    if (saved) return saved.place;
    if (view.pane) return { screen: view.pane, id, pin, head: data.focusHead };
    if (status.pane) return { screen: status.pane, id, pin, cut, head: data.focusHead };
    if (id) return { screen: board.rows.some(row => row.id === id) ? "record" : "detail", id, pin, head: data.focusHead };
    return { screen: "campfire" };
  });
  const spectator = useRef<"campfire" | "tabletop">(saved?.spectator ?? (place.screen === "tabletop" ? "tabletop" : "campfire"));
  const [pinned, pin] = useState(saved?.pinned ?? new Map<string, string>());
  const pins = [...pinned.keys()].filter(k => mobilePin(steer, k) === pinned.get(k));
  const [sheet, setSheet] = useState<{ pin: string; prefix?: string }>();
  const { screen, id } = place;
  const [{ selected, selectedPin }, select] = useState({ selected: data.focusId, selectedPin: data.focusPin });
  const row = board.rows.find(r => r.id === (screen === "record" ? id : selected));
  const record = screen === "record" || screen === "feed" || id === row?.id ? row : undefined;
  const current = record ? record.sessionId ?? record.head.id : id;
  const replaced = data.retired || !!id && (!place.pin || mobilePin(steer, id, place.head) !== place.pin);
  const target = replaced ? null : destination(board, current);
  const filter = destination(board, record && id === record.id ? current : id);
  const missingRow = screen === "feed" && !!selected && selected !== id && (!row || mobilePin(steer, selected) !== selectedPin);
  const lost = replaced || (screen === "record" ? !row || !target : (screen === "agent" && !id) || (!!id && !filter));
  const blocked = !ready(data) || lost || !!missingRow;
  const head = place.head ? board.heads.find(h => h.id === place.head) : undefined;
  const focus = !blocked && (!place.head || head) ? focusOf(steer, target, record, head) : undefined;
  const quickTarget = !blocked && cut ? quickFocus(steer, focus, !!current || screen === "window" || !!status.requireTarget) : undefined;
  const sheetPin = JSON.stringify([quickTarget, current, row?.id, cut, place.pin, selectedPin,
    quickTarget && !current && mobilePin(steer, steer.menu.heads[0].id)]);
  const visible = !!sheet && sheet.pin === sheetPin && quickTarget !== undefined;
  const previous = useRef(place);

  useBindings(view, steer, quickTarget, record?.id ?? current, head?.id);
  useLayoutEffect(() => {
    if (saved) body.current!.scrollTop = saved.top;
    return measure(root.current!);
  }, []);
  useLayoutEffect(() => {
    const area = body.current!;
    const snapshot = { place, history: history.current, spectator: spectator.current, pinned, top: area.scrollTop };
    view.phone = snapshot;
    return () => { snapshot.top = area.scrollTop; };
  });
  useLayoutEffect(() => {
    if (!data.loading && !data.stale && !data.problem) {
      // A missing member returning with the same id is still a new selection.
      if (replaced && place.pin) {
        previous.current = { ...place, pin: undefined };
        visit(previous.current);
      }
      if (missingRow && selectedPin) select({ selected, selectedPin: undefined });
      for (const past of history.current) {
        if (past.id && mobilePin(steer, past.id, past.head) !== past.pin) past.pin = undefined;
        if (past.selected && mobilePin(steer, past.selected) !== past.selectedPin) past.selectedPin = undefined;
      }
    }
  }, [board, data.loading, data.stale, data.problem, replaced, missingRow]);
  useLayoutEffect(() => {
    if (!visible && opener.current) {
      const before = opener.current;
      opener.current = null;
      (before.isConnected && !before.matches(":disabled") ? before : body.current)?.focus({ preventScroll: true });
    }
    if (sheet && !visible) setSheet(undefined);
    if (steer.panel && (lost || missingRow)) steer.dismiss();
    if (!data.loading && pins.length !== pinned.size) pin(new Map([...pinned].filter(([k]) => pins.includes(k))));
  }, [visible, board, pinned, sheet, steer, lost, missingRow, data.loading]);
  useLayoutEffect(() => {
    if (place === previous.current || replaced) return;
    previous.current = place;
    const area = body.current!;
    area.scrollTop = place.top ?? 0;
    const restore = place.anchor && Array.from(area.querySelectorAll<HTMLElement>("button")).find(el =>
      el.getAttribute("data-operator") === place.anchor || el.getAttribute("data-board-row") === place.anchor);
    if (restore || place.screen !== "waiting" || !area.contains(area.ownerDocument.activeElement)) {
      (restore || area).focus({ preventScroll: true });
    }
  }, [place]);

  function pick(value: string) {
    const pin = value ? mobilePin(steer, value) : undefined;
    select({ selected: value, selectedPin: pin });
    data.focus(value, pin);
  }
  function move(to: Place) {
    opener.current = null;
    if (steer.panel) steer.dismiss();
    setSheet(undefined);
    visit(to);
    if (to.id && (!to.pin || mobilePin(steer, to.id, to.head) !== to.pin)) {
      pick("");
      return;
    }
    const item = board.rows.find(r => r.id === to.id);
    if (to.screen === "campfire" || to.screen === "tabletop") spectator.current = to.screen;
    const cursor = to.screen === "detail" ? to.id ?? "" : to.selected ?? to.id ?? "";
    if (to.screen === "feed" && to.selected && to.selected !== to.id &&
      (!to.selectedPin || mobilePin(steer, to.selected) !== to.selectedPin)) {
      select({ selected: to.selected, selectedPin: to.selectedPin });
      data.focus("");
    } else pick(destination(board, cursor) || board.rows.some(r => r.id === cursor) ? cursor : "");
    if (to.screen === "record") {
      if (item) data.inspect(item);
    } else if (to.screen !== "operators" && to.screen !== "feed" && to.screen !== "detail") {
      const next = destination(board, to.id);
      if (!to.id || next) data.show(to.screen, next ?? undefined);
    }
  }
  function go(screen: Screen, id?: string) {
    const pin = id ? mobilePin(steer, id) : undefined;
    if (!replaced && screen === place.screen && id === place.id && place.pin === pin) {
      if (screen === "waiting" && place.cut !== cut) visit({ screen, cut });
      setSheet(undefined);
      return;
    }
    // Keep only distinct, observed destinations. Back itself never skips
    // a missing target or substitutes another session after a watch tick.
    history.current = history.current.filter(p => {
      if (p.screen === screen && p.id === id) return false;
      return !p.id || (p.screen === "record" ? board.rows.some(r => r.id === p.id) : !!destination(board, p.id));
    });
    const anchor = screen === "record" || screen === "detail" ? id : undefined;
    const restore = screen === "record" || (screen === "detail" && ["operators", "detail"].includes(place.screen)) ? id : selected;
    history.current.push({ ...place, top: body.current?.scrollTop, selected: restore, anchor,
      selectedPin: restore && restore !== selected ? mobilePin(steer, restore) : selectedPin });
    move({ screen, id, pin, cut: screen === "waiting" ? cut : undefined });
  }
  const back = () => move(history.current.pop() ?? { screen: "campfire" });
  const waiting = () => go("waiting");
  const open = (key: string) => { if (destination(board, key)) go("detail", key); };
  const live = () => {
    history.current = [];
    move({ screen: spectator.current });
    status.returnLive?.();
  };
  const quick = (prefix?: string, trigger?: HTMLElement) => {
    if (quickTarget === undefined || steer.panel || steer.stale) return;
    const before = trigger ?? root.current?.ownerDocument.activeElement;
    opener.current = before instanceof HTMLElement && root.current?.contains(before) ? before : body.current;
    setSheet({ pin: sheetPin, prefix });
  };
  const navigation: Navigation = {
    pane: screen, target: missingRow ? null : target, focus, selected: screen === "detail" ? place.anchor ?? selected : selected,
    blocked, limit, brief: text => shorten(text, chars).toWellFormed(),
    open, go, back, close: () => setSheet(undefined), waiting, pick, pins,
    pin: key => {
      const token = mobilePin(steer, key);
      if (!token) return;
      const next = new Map(pinned);
      if (next.get(key) === token) next.delete(key);
      else next.set(key, token);
      pin(next);
    },
  };
  const home = screen === "campfire" || screen === "tabletop" || screen === "window" || screen === "reply";
  const outline = screen === "outline" || screen === "library";
  const canBack = history.current.length > 0 || screen !== "campfire";
  const name = home ? words.scene : outline ? words.artifacts : screen === "waiting" ? words.waiting
    : screen === "operators" ? words.operators : screen === "feed" ? words.activity : screen === "record" ? words.record : words.operator;

  return <Stack.Provider value={navigation}>
    <div ref={root} class="rpe-mobile" tabIndex={-1} role="region" aria-label={words.live} onKeyDown={e => {
      if (visible || e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey
        || e.repeat || window.getSelection?.()?.toString() || !(e.target instanceof HTMLElement)) return;
      if (e.currentTarget.querySelector('[role="dialog"]')) return;
      if (["textarea", "input", "select", "[contenteditable]", '[role="dialog"]', ".rpe-library"].some(s => e.target instanceof HTMLElement && e.target.closest(s))) return;
      if (e.key === "Escape" && canBack) back();
      else if (e.key === "a") waiting();
      else if (e.key === "0") go("feed");
      else if (["/", "@", "#"].includes(e.key) && quickTarget !== undefined) quick(e.key);
      else if (!focus || !["p", "P", "s", "S", "r", "m"].includes(e.key) || !acceptsShortcut(steer, e.key, focus) || !steer.shortcut(e.key, focus)) return;
      e.preventDefault();
      e.stopPropagation();
    }}>
      <div class="rm-stage" inert={visible}>
        <Status data={data} live={live} canBack={canBack}/>
        <div ref={body} class="rm-body" tabIndex={-1} role="region" aria-label={name} data-screen={screen}>
          {!visible && !steer.stale && !(steer.panel && (lost || missingRow)) && <CommandStatus steer={steer}/>}
          {ready(data) && steer.stale && <div class="rpe-meta">{commandWords.unavailableControl}</div>}
          {!blocked && !steer.stale && !cut && screen !== "waiting" && <div class="rpe-meta">{commandWords.incomplete}</div>}
          {missingRow && <div role="status">{words.missingRow} <button type="button" onClick={() => pick(id ?? "")}>{words.clear}</button></div>}
          {lost ? <p role="status">{words.loss}</p>
            : screen === "operators" ? <Operators data={data}/>
            : screen === "feed" ? <Feed data={data} filter={filter}/>
            : screen === "detail" ? target && <Detail key={target.id} data={data} item={target}/>
            : screen === "record" ? row && <RecordDetail data={data} key={row.id} row={row}/>
            : screen === "waiting" ? !blocked && cut && place.cut === cut
              ? <Waiting steer={steer} compact onExit={back}/> : <p role="status">{cut ? commandWords.changed : data.loading ? words.pending : commandWords.incomplete}</p>
            : <Scene data={data} pane={screen}/>}
        </div>
        <footer class="rm-foot">
          <OperatorStrip data={data}/>
          <nav aria-label={words.views} class="rm-dock">
            <div class="rm-links">
              <button type="button" aria-pressed={home} onClick={() => go(spectator.current)}><Icon name="eye"/>{words.scene}</button>
              <button type="button" aria-label={words.artifacts} aria-pressed={outline} onClick={() => go("outline")}><Icon name="book"/>{words.outline}</button>
              <button type="button" aria-label={words.waiting} aria-pressed={screen === "waiting"} onClick={waiting}><Icon name="hourglass"/>{words.waitingShort}</button>
              <button type="button" aria-pressed={!home && !outline && screen !== "waiting"} onClick={() => go("operators")}><Icon name="users"/>{words.operators}</button>
            </div>
            <button type="button" class="rm-action" aria-label={words.quick} aria-haspopup="dialog" aria-expanded={visible} disabled={quickTarget === undefined || !!steer.panel}
              onClick={e => quick(undefined, e.currentTarget)}><Icon name="bolt"/>{words.steer}</button>
          </nav>
        </footer>
      </div>
      {visible && <QuickSheet steer={steer} focus={quickTarget} prefix={sheet.prefix}/>}
    </div>
  </Stack.Provider>;
}
