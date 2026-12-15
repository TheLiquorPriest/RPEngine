// Live §5.4. The phone opens on the scene. Only the current stop on the
// stack mounts its body. The page owns the watch, steering and scene cut.
import { words } from "./words";
import { useContext, useLayoutEffect, useRef, useState } from "preact/hooks";
import { scrollParent } from "../../../frontend/scroll";
import { AppContext } from "../../app";
import { Icon } from "../../icons";
import { useUiSetting } from "../../ui-settings";
import { cut } from "../../words";
import { Detail, RecordDetail } from "./detail";
import { destination, type MobileProps, MobileStatus, type Navigation, ready, type Screen, Stack } from "./navigation";
import { Feed, Operators } from "./operator";
import { QuickSheet } from "./quick-steer";
import { OperatorStrip, Scene, Status } from "./scene";

export { type MobileProps, MobileStatus, useMobileNavigation } from "./navigation";

interface Place {
  screen: Screen;
  id?: string;
  selected?: string;
  anchor?: string;
  top?: number;
}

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
  const status = useContext(MobileStatus);
  const shell = useContext(AppContext)?.shell;
  const limit = Math.min(data.rows, useUiSetting("rowsAtOnce"));
  const chars = useUiSetting("titleChars");
  const root = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const history = useRef<Place[]>([]);
  const opener = useRef<HTMLElement | null>(null);
  const [place, visit] = useState<Place>(() => {
    const id = data.focusId || undefined;
    if (status.pane) return { screen: status.pane, id: ["agent", "window"].includes(status.pane) ? id : undefined };
    if (id && destination(data.board, id)) return { screen: "detail", id };
    if (id && data.board.rows.some(row => row.id === id)) return { screen: "record", id };
    return { screen: "campfire" };
  });
  const spectator = useRef<"campfire" | "tabletop">(place.screen === "tabletop" ? "tabletop" : "campfire");
  const [pins, pin] = useState<string[]>([]);
  const [sheet, setSheet] = useState<{ id?: string; prefix?: string }>();
  const { board } = data;
  const { screen, id } = place;
  const [selected, select] = useState(data.focusId);
  const row = board.rows.find(r => r.id === (screen === "record" ? id : selected));
  const current = screen === "record" || screen === "feed" && row
    ? row?.sessionId ?? row?.head.id : id;
  const target = destination(board, current);
  const filter = destination(board, id);
  const missingRow = screen === "feed" && selected && selected !== id && !row;
  const lost = screen === "record" ? !row || !target : (screen === "agent" && !id) || (!!id && !filter);
  const blocked = !ready(data) || lost || !!missingRow;
  const steering = sheet?.id ? destination(board, sheet.id) : null;
  const visible = !!sheet && !blocked && !!data.line && (!sheet.id || !!steering);
  const first = useRef(true);

  useLayoutEffect(() => measure(root.current!), []);
  useLayoutEffect(() => {
    if (!visible && opener.current) {
      const before = opener.current;
      opener.current = null;
      (before.isConnected && !before.matches(":disabled") ? before : body.current)?.focus({ preventScroll: true });
    }
    if (sheet && !visible) setSheet(undefined);
    if (pins.some(key => !board.sessions.some(s => s.id === key))) {
      pin(pins.filter(key => board.sessions.some(s => s.id === key)));
    }
  }, [visible, board, pins, sheet]);
  useLayoutEffect(() => {
    if (first.current) {
      first.current = false;
      if (shell === "web") root.current?.focus({ preventScroll: true });
      return;
    }
    const area = body.current!;
    area.scrollTop = place.top ?? 0;
    const restore = place.anchor && Array.from(area.querySelectorAll<HTMLElement>("button")).find(el =>
      el.getAttribute("data-operator") === place.anchor || el.getAttribute("data-board-row") === place.anchor);
    if (restore || place.screen !== "waiting" || !area.contains(area.ownerDocument.activeElement)) {
      (restore || area).focus({ preventScroll: true });
    }
  }, [place]);

  function pick(value: string) {
    select(value);
    data.focus(value);
  }
  function move(to: Place) {
    opener.current = null;
    setSheet(undefined);
    visit(to);
    const item = board.rows.find(r => r.id === to.id);
    if (to.screen === "campfire" || to.screen === "tabletop") spectator.current = to.screen;
    const focus = to.screen === "detail" ? to.id ?? "" : to.selected ?? to.id ?? "";
    if (to.screen === "feed" && to.selected && !board.rows.some(r => r.id === focus) && focus !== to.id) {
      select(to.selected);
      data.focus("");
    } else pick(destination(board, focus) || board.rows.some(r => r.id === focus) ? focus : "");
    if (to.screen === "record") {
      if (item) data.inspect(item);
    } else if (to.screen !== "operators" && to.screen !== "feed" && to.screen !== "detail") {
      const next = destination(board, to.id);
      if (!to.id || next) data.show(to.screen, next ?? undefined);
    }
  }
  function go(screen: Screen, id?: string) {
    if (screen === place.screen && id === place.id) {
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
    history.current.push({ ...place, top: body.current?.scrollTop, selected: restore, anchor });
    move({ screen, id });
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
    if (blocked || !data.line) return;
    const before = trigger ?? root.current?.ownerDocument.activeElement;
    opener.current = before instanceof HTMLElement && root.current?.contains(before) ? before : body.current;
    setSheet({ id: target?.id, prefix });
  };
  const navigation: Navigation = {
    pane: screen, target, selected: screen === "detail" ? place.anchor ?? selected : selected, blocked, limit, brief: text => cut(text, chars).toWellFormed(),
    open, go, back, close: () => setSheet(undefined), waiting, pick, pins,
    pin: key => pin(pins.includes(key) ? pins.filter(p => p !== key) : [...pins, key]),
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
      else if (["/", "@", "#"].includes(e.key) && data.line && !blocked) quick(e.key);
      else if (blocked || !["p", "P", "s", "S", "r", "m"].includes(e.key) || !data.shortcut(e.key, target)) return;
      e.preventDefault();
      e.stopPropagation();
    }}>
      <div class="rm-stage" inert={visible}>
        <Status data={data} live={live} canBack={canBack}/>
        <div ref={body} class="rm-body" tabIndex={-1} role="region" aria-label={name} data-screen={screen}>
          {!visible && data.commands?.(blocked ? [] : board.commands)}
          {missingRow && <div role="status">{words.missingRow} <button type="button" onClick={() => pick(id ?? "")}>{words.clear}</button></div>}
          {lost ? <p role="status">{words.loss}</p>
            : screen === "operators" ? <Operators data={data}/>
            : screen === "feed" ? <Feed data={data} filter={filter}/>
            : screen === "detail" ? target && <Detail key={target.id} data={data} item={target}/>
            : screen === "record" ? row && <RecordDetail data={data} key={row.id} row={row}/>
            : screen === "waiting" ? !blocked && board.waitingRev && data.waiting
              ? data.waiting(board) : <p role="status">{words.pending}</p>
            : <Scene data={data} pane={screen}/>}
        </div>
        <footer class="rm-foot">
          <OperatorStrip data={data}/>
          <nav aria-label={words.views} class="rm-dock">
            <div class="rm-links">
              <button type="button" aria-pressed={home} onClick={() => go(spectator.current)}><Icon name="eye"/>{words.scene}</button>
              <button type="button" aria-pressed={outline} onClick={() => go("outline")}><Icon name="book"/>{words.artifacts}</button>
              <button type="button" aria-pressed={screen === "waiting"} onClick={waiting}><Icon name="hourglass"/>{words.waiting}</button>
              <button type="button" aria-pressed={!home && !outline && screen !== "waiting"} onClick={() => go("operators")}><Icon name="users"/>{words.operators}</button>
            </div>
            <button type="button" class="rm-action" aria-haspopup="dialog" aria-expanded={visible} disabled={blocked || !data.line}
              onClick={e => quick(undefined, e.currentTarget)}><Icon name="bolt"/>{words.quick}</button>
          </nav>
        </footer>
      </div>
      {visible && <QuickSheet data={data} target={steering} prefix={sheet?.prefix}/>}
    </div>
  </Stack.Provider>;
}
