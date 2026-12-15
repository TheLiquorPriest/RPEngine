// Live §5.4. One operator workspace through Wide and Split reflow. The page
// owns the watch, URL, steering session and grants. Keep only view ids here.
import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../icons";
import { Head, SessionName } from "./head";
import { changeTab, focusScope, guarded, listKey, named } from "./keys";
import { budget, laneName, nameOf, rail, running, useRoom } from "./layout";
import type { BoardItem, BoardProps, BoardSession, BoardTarget } from "./model";
import { Sidecar } from "./sidecar";
import { brief, legend, type Pane, tabs, words } from "./desktop-words";

export interface DesktopProps extends BoardProps {
  mode: "wide" | "split";
  drawer: boolean;
  columnPx: number;
  panePx: number;
  rows: number;
  lines: number;
  focusId?: string;
  focus(id: string): void;
  show(pane: Exclude<Pane, "compare"> | "waiting", target?: BoardTarget): void;
  inspect(item: BoardItem): void;
  shortcut(key: string, target: BoardTarget | null): boolean;
  column(props: {
    data: BoardProps; id: string; title: string; rows: readonly BoardItem[];
    active: boolean; limit: number; lines: number; selected?: string;
    pick(id: string): void; inspect(row: BoardItem): void;
  }): ComponentChildren;
}

export function Board(data: DesktopProps) {
  const { board, focusId, mode, columnPx, panePx } = data;
  const root = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const room = useRoom(root, data.drawer);
  const [offset, scroll] = useState(0);
  const [width, resize] = useState<number>();
  const [expanded, expand] = useState(false);
  const [feed, merge] = useState(false);
  const [help, explain] = useState(false);
  const [filter, choose] = useState<string>();
  const [pin, hold] = useState<string>();
  const [pane, switchPane] = useState<Pane>("agent");
  const [comparison, compare] = useState<string>();
  const [issue, say] = useState("");
  const pending = useRef<string | undefined>(undefined);
  const returnTo = useRef<HTMLElement | undefined>(undefined);
  const focused = useRef<HTMLElement | undefined>(undefined);
  const dialog = useRef(false);
  const narrow = room.width < columnPx * 2;
  const min = Math.min(columnPx, panePx, room.width / 2);
  const max = Math.max(min, room.width - columnPx);
  const side = Math.round(Math.min(max, Math.max(min, width ?? (mode === "wide" ? panePx : room.width / 2))));
  const available = narrow ? room.width : room.width - side;
  const visible = !expanded && available > 0;
  const safe = !data.stale && !data.problem && !board.gaps.length;
  const run = board.heads.find(h => h.id === filter);
  const sessions = board.sessions.filter(s => !run || s.heads.some(h => h.id === run.id));
  const included = new Set(sessions);
  const lanes = board.lanes.filter(l => l.sessions.some(s => included.has(s)));
  const rows = run ? board.rows.filter(r => r.head.id === run.id) : board.rows;
  const selected = rows.find(r => r.id === focusId);
  const current = sessions.find(s => s.id === (selected?.sessionId ?? focusId));
  const lane = lanes.find(l => l.id === focusId || current && l.sessions.includes(current));
  const active = current ?? lane?.sessions.find(s => included.has(s)) ?? sessions[0];
  const target = current ?? selected?.head ?? lane ?? (run && run.id === focusId ? run : null);
  const pinned = board.sessions.find(s => s.id === pin);
  const inspecting = pane === "compare" && pinned && (expanded || !narrow);
  const merged = sessions.length ? feed : rows.length > 0;
  const feedId = JSON.stringify(["feed", run?.id]);
  const compareId = JSON.stringify(["compare", pin]);
  const bands = rail(lanes, included, columnPx, room.tap, active?.id);
  const cursor = bands.bands.flatMap(b => b.cells).find(cell => cell.session === active);
  const left = Math.max(0, Math.min(offset, bands.end - available));
  const shown = bands.bands.flatMap(({ lane, cells }) => {
    const onScreen = cells.filter(c => c.end > left && c.left < left + available);
    return onScreen.length ? [{ lane, cells: onScreen }] : [];
  });
  const mounted = !visible ? [] : merged ? [feedId] : mode === "split" ? active ? [active.id] : [] :
    shown.flatMap(b => b.cells.filter(c => !c.folded).map(c => c.session.id));
  if (inspecting) mounted.push(compareId);
  const shares = budget(mounted, data.rows, merged ? feedId : active?.id);
  const view: DesktopProps = safe ? data : { ...data, stale: true, commands: undefined, laneControls: undefined,
    runControls: undefined, sessionControls: undefined };

  function focusSession(id: string, move = true) {
    if (!sessions.some(s => s.id === id)) choose(undefined);
    if (move) pending.current = id;
    if (active?.id === id && cursor && track.current) {
      track.current.scrollLeft = cursor.left;
      scroll(cursor.left);
    }
    expand(false);
    merge(false);
    say("");
    data.focus(id);
  }

  function changePane(next: Pane) {
    switchPane(next);
    if (next !== "compare") data.show(next, current ?? run);
    if (narrow) expand(true);
  }

  function toggleFeed(show: boolean) {
    merge(show);
    expand(false);
    pending.current = show ? feedId : active?.id;
  }

  function toggleHelp(show: boolean) {
    const from = root.current && focusScope(root.current).activeElement;
    if (show && from instanceof HTMLElement) returnTo.current = from;
    explain(show);
  }

  useLayoutEffect(() => {
    const el = root.current;
    if (!el || data.drawer || el.closest("[inert]")) return;
    const doc = el.ownerDocument;
    const scope = focusScope(el);
    const from = scope.activeElement;
    if ((!from || from === doc.body || from.closest("nav")) &&
      !scope.querySelector('[aria-modal="true"]') && !scope.querySelector("dialog[open]"))
      el.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    if (filter && !run) choose(undefined);
    if (pin && !pinned) {
      hold(undefined);
      compare(undefined);
      if (pane === "compare") switchPane("agent");
    }
  }, [filter, run, pin, pinned, pane]);
  useLayoutEffect(() => {
    if (help) root.current?.querySelector<HTMLElement>(".desk-legend button")?.focus();
    else if (returnTo.current) {
      (returnTo.current.isConnected ? returnTo.current : root.current)?.focus();
      returnTo.current = undefined;
    }
  }, [help]);
  useLayoutEffect(() => {
    const rail = track.current;
    if (!rail || !cursor || merged || !visible || mode === "split") return;
    const x = rail.scrollLeft || 0;
    const next = cursor.left < x ? cursor.left : cursor.end > x + available ? cursor.end - available : x;
    rail.scrollLeft = next;
    scroll(next);
  }, [cursor?.session.id, cursor?.left, cursor?.end, available, mode, merged, visible, filter]);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const scope = focusScope(el);
    const from = scope.activeElement;
    const empty = !from || from === el.ownerDocument.body || !from.isConnected;
    const closing = dialog.current;
    dialog.current = !!scope.querySelector(".rpe-command-panel");
    if (dialog.current || (!empty && !el.contains(from))) {
      pending.current = undefined;
      return;
    }
    if (closing && empty && focused.current?.isConnected) {
      focused.current.focus({ preventScroll: true });
      return;
    }
    const lost = empty && (closing || focused.current && !focused.current.isConnected);
    if (!pending.current && !lost) return;
    const id = pending.current ?? (merged ? feedId : active?.id);
    const slot = id && named(el, "data-session-column", id);
    if (slot) {
      const selectedId = id === compareId ? comparison : focusId;
      const row = selectedId && named(slot, "data-board-row", selectedId);
      (row || slot).focus({ preventScroll: true });
      pending.current = undefined;
    } else if (lost || expanded || !id || id !== active?.id) {
      pending.current = undefined;
      el.focus({ preventScroll: true });
    }
  });

  function keydown(e: KeyboardEvent) {
    const el = root.current;
    const from = e.target;
    if (!el || !(from instanceof Element) || guarded(e, from)) return;
    const key = e.key;
    const inPane = from.closest(".desk-pane");
    if (inPane && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Enter", "Home", "End"].includes(key)) return;
    if (key === "Enter" && ["button", "summary", "a"].some(tag => from.closest(tag))) return;
    if (e.repeat && !["h", "j", "k", "l", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(key)) return;
    const origin = from.closest<HTMLElement>("[data-session-column]");
    const list = origin ??
      named(el, "data-session-column", merged ? feedId : active?.id ?? "");
    const inCompare = list?.getAttribute("data-session-column") === compareId;
    const owner = inCompare ? pinned : sessions.find(s => s.id === list?.getAttribute("data-session-column"));
    const visibleRows = owner ? owner.rows.filter(r => inCompare || !run || r.head.id === run.id) : rows;
    if (help) {
      if (key !== "Escape" && key !== "?") return;
      toggleHelp(false);
    } else if (changeTab(e, from)) {
      // Native tab and button activation continue to work without board focus.
    } else if (key === "?") toggleHelp(true);
    else if (key === "0") toggleFeed(true);
    else if (/^[1-9]$/.test(key)) {
      const session = sessions[Number(key) - 1];
      if (!session) return;
      focusSession(session.id);
    } else if (["h", "l", "ArrowLeft", "ArrowRight"].includes(key)) {
      if (!sessions.length) return;
      const step = key === "h" || key === "ArrowLeft" ? -1 : 1;
      const start = origin && owner && !inCompare ? owner : active;
      const at = start ? sessions.indexOf(start) : 0;
      focusSession(sessions[(at + step + sessions.length) % sessions.length].id);
    } else if (key === "w" || key === "W") {
      const index = tabs.findIndex(t => t[0] === pane);
      const next = tabs[(index + (key === "w" ? 1 : -1) + tabs.length) % tabs.length][0];
      changePane(next);
      named(el, "data-pane", next)?.focus();
    } else if (key === "Escape" && inPane) {
      named(el, "data-pane", pane)?.focus();
    } else if (list && listKey(key, list, from, visibleRows.map(r => r.id), id => {
      if (!named(list, "data-board-row", id))
        pending.current = list.getAttribute("data-session-column") ?? undefined;
      if (inCompare) compare(id);
      else data.focus(id);
    })) {
      // Use the mounted list's own disclosure and follow state.
    } else if (key === "Escape") {
      if (expanded) expand(false);
      else if (pane !== "agent") changePane("agent");
      else if (merged && sessions.length) toggleFeed(false);
      else if (filter) choose(undefined);
      else if (from !== el) el.focus();
      else return;
    } else if (["/", "@", "#", "a", "p", "P", "s", "S", "r", "m"].includes(key)) {
      const session = origin && owner ? owner : current;
      const group = session ? board.lanes.find(l => l.sessions.includes(session)) : lane;
      const dest = key === "P" || key === "S" ? group : key === "a" ? null : session ?? target;
      if (!safe || !data.shortcut(key, dest ?? null)) {
        say(words.unavailable);
        return;
      }
      say("");
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  function column(session?: BoardSession, other = false) {
    const id = other ? compareId : session?.id ?? feedId;
    const items = session ? session.rows.filter(row => other || !run || row.head.id === run.id) : rows;
    const title = session ? nameOf(session) : words.merged;
    const limit = shares.get(id);
    return <section key={id} class="desk-column" aria-label={title} data-session-column={id}
      tabIndex={other || !session || active === session ? 0 : -1}
      data-current={!!session && current === session ? "yes" : undefined}>
      {session && !other && <div class="desk-session">
        <button type="button" class="desk-key" aria-pressed={current === session} onClick={() => focusSession(session.id)}>
          <SessionName session={session} />
        </button>
        {view.sessionControls && <details><summary>{words.controls}</summary>{view.sessionControls(session)}</details>}
      </div>}
      {limit ? <div class="desk-list">{data.column({ data: view, id, title, rows: items, limit, lines: data.lines,
        active: session ? running(session) && (other || !run || run.active) : run ? run.active : board.heads.some(h => h.active),
        selected: other ? comparison : selected?.id, pick: other ? compare : data.focus, inspect: data.inspect })}</div> :
        <p>{words.budget} {other ? words.expandSide : words.pickSession}</p>}
    </section>;
  }

  const band = lanes.find(l => active && l.sessions.includes(active));
  return <div ref={root} class="rpe-desktop" data-mode={mode} role="region" aria-label={words.workspace}
    tabIndex={0} onKeyDown={keydown} onFocusIn={e => {
      if (e.target instanceof HTMLElement) focused.current = e.target;
    }} style={{ height: room.height > 0 ? room.height + "px" : undefined }}>
    <Head data={view} filter={filter} choose={id => {
      choose(id);
      if (id) data.focus(id);
    }} />
    <div class="desk-tools">
      <button type="button" class="desk-key" disabled={!sessions.length} aria-pressed={merged} onClick={() => toggleFeed(!merged)}>
        <Icon name={merged ? "grid" : "list"} /> {merged ? words.sessions : words.feed}
      </button>
      {sessions.length > 0 && <label>{words.session}
        <select value={current?.id ?? ""} onChange={e => focusSession(e.currentTarget.value)}>
          {!current && <option disabled value="">{words.pick}</option>}
          {sessions.map(s => <option key={s.id} value={s.id}>{s.lane && brief(s.lane) + " · "}{nameOf(s)}</option>)}
        </select>
      </label>}
      {narrow && !expanded && <button type="button" class="desk-key" onClick={() => expand(true)}>{words.inspector}</button>}
      <button type="button" class="desk-key" aria-expanded={help} onClick={() => toggleHelp(!help)}>{words.keys}</button>
      {issue && <span role="status" class="desk-warn">{issue}</span>}
    </div>
    {help && <section class="desk-legend" aria-label={words.shortcuts} onFocusOut={e => {
      if (e.relatedTarget instanceof Element && !e.currentTarget.contains(e.relatedTarget)) {
        returnTo.current = undefined;
        explain(false);
      }
    }}>
      <button type="button" class="desk-key" onClick={() => toggleHelp(false)}>{words.close}</button>
      <dl>{legend.map(([keys, label]) => <div key={keys}><dt>{keys}</dt><dd>{label}</dd></div>)}</dl>
    </section>}
    <div class="desk-work" style={{ gridTemplateColumns: expanded || narrow ? "minmax(0,1fr)" : "minmax(0,1fr) " + side + "px" }}>
      {!expanded && <div class="desk-main" role="region" aria-label={words.lanes}>
        {mode === "split" && !merged && band && <>
          <div class="desk-tabs" data-roving="" role="group" aria-label={words.lane}>
            {lanes.map(l => <button type="button" class="desk-key" key={l.id} aria-pressed={l === band}
              tabIndex={l === band ? 0 : -1} onClick={() => {
                const first = l.sessions.find(s => included.has(s));
                if (first) focusSession(first.id, false);
              }}>{laneName(l)}</button>)}
          </div>
          {view.laneControls?.(band)}
        </>}
        {!visible ? null : merged ? column() : !active ?
          <p>{data.loading ? words.loading : !safe ? words.refused : words.empty}</p> :
          mode === "split" ? column(active) :
          <div class="desk-rail" tabIndex={0} aria-label={words.columns} role="region" ref={track}
            onScroll={e => scroll(e.currentTarget.scrollLeft)}>
            <div aria-hidden="true" style={{ flex: "0 0 " + (shown[0]?.cells[0]?.left ?? 0) + "px" }} />
            {shown.map(({ lane, cells }) => <section key={lane.id} class="desk-band" aria-label={laneName(lane)}
              style={{ width: cells[cells.length - 1].end - cells[0].left + "px" }}>
              <div class="desk-lane" style={{ maxWidth: available + "px" }}>
                <strong>{laneName(lane)}</strong>{view.laneControls?.(lane)}
              </div>
              <div class="desk-cells">
                {cells.map(c => <div key={c.session.id} class="desk-cell" style={{ width: c.end - c.left + "px" }}>
                  {c.folded ? <button type="button" class="desk-key desk-fold" aria-expanded={false}
                    onFocus={() => focusSession(c.session.id)} onClick={() => focusSession(c.session.id)}>
                    {nameOf(c.session)} · {words.ended}
                  </button> : column(c.session)}
                </div>)}
              </div>
            </section>)}
            <div aria-hidden="true" style={{ flex: "0 0 " + (bands.end - (shown.at(-1)?.cells.at(-1)?.end ?? 0)) + "px" }} />
          </div>}
      </div>}
      {(!narrow || expanded) && <Sidecar data={view} current={current} pinned={pinned} select={focusSession}
        pin={id => { hold(id); compare(undefined); if (!id) changePane("agent"); else switchPane("compare"); }}
        expanded={expanded} expand={() => expand(!expanded)} pane={pane} switchTo={changePane}
        min={min} max={max} width={side} resize={resize} comparison={inspecting ? column(pinned, true) : null} />}
    </div>
    {data.line && <footer class="desk-foot"><fieldset disabled={!safe}>{data.line(target)}</fieldset></footer>}
  </div>;
}
