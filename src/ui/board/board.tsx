// Live §5.4. One operator workspace through Wide and Split reflow. The page
// owns the watch, URL, steering session and grants. Keep only view ids here.
import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../icons";
import { commandWords } from "./command-words";
import { Controls, CommandStatus } from "./controls";
import type { useBoard } from "./data";
import { acceptsShortcut, laneFocus, runFocus, sessionFocus } from "./desktop-focus";
import { useBindings, useLocations, type Locations } from "./locations";
import { selectionPin, waitingCut } from "./selection";
import { CommandLine } from "./line";
import { Waiting } from "./waiting";
import { Head, SessionName } from "./head";
import { changeTab, focusScope, guarded, listKey, named } from "./keys";
import { budget, laneName, nameOf, rail, running, useRoom } from "./layout";
import type { BoardItem, BoardProps, BoardSession, BoardTarget } from "./model";
import { Sidecar } from "./sidecar";
import { brief, legend, type Pane, tabs, words } from "./desktop-words";

export interface DesktopProps extends Omit<ReturnType<typeof useBoard>,
  "line" | "sessionControls" | "laneControls" | "runControls" | "waiting" | "commands"> {
  mode: "wide" | "split";
  drawer: boolean;
  columnPx: number;
  panePx: number;
  rows: number;
  lines: number;
  focusId?: string;
  focusHead?: string;
  retired?: boolean;
  renderPane?(layout: "wide" | "split", pane: Exclude<Pane, "compare">, target?: BoardTarget): ComponentChildren;
  focus(id: string, head?: string): void;
  show(pane: Exclude<Pane, "compare"> | "waiting", target?: BoardTarget): void;
  inspect(item: BoardItem): void;
  column(props: {
    data: BoardProps; id: string; title: string; rows: readonly BoardItem[];
    active: boolean; limit: number; lines: number; selected?: string;
    pick(id: string): void; inspect(row: BoardItem): void;
  }): ComponentChildren;
}

export function Board(data: DesktopProps) {
  const { steer } = data;
  const access = steer.source.page?.access;
  const lifetime = useRef({ steer, access, version: 0 });
  const prior = lifetime.current;
  if (prior.steer !== steer || access && access !== prior.access)
    lifetime.current = { steer, access, version: prior.version + 1 };
  if (steer.source.signal?.aborted || steer.problem === commandWords.access)
    return <div class="rpe-desktop" role="alert">{commandWords.access}</div>;
  return <Workspace key={lifetime.current.version} {...data} />;
}

function Workspace(data: DesktopProps) {
  const { board, steer, focusId, mode, columnPx, panePx } = data;
  const root = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const room = useRoom(root, data.drawer);
  const locations = useLocations();
  const saved = locations.desktop;
  const [offset, scroll] = useState(saved?.offset ?? 0);
  const [width, resize] = useState(saved?.width);
  const [expanded, expand] = useState(saved?.expanded ?? false);
  const [feed, merge] = useState(saved?.feed ?? false);
  const [help, explain] = useState(false);
  const [filter, choose] = useState(data.focusHead ?? saved?.filter);
  const [pin, hold] = useState<NonNullable<Locations["desktop"]>["pin"]>(saved?.pin);
  const [composePin, setComposePin] = useState(saved?.composePin ?? false);
  const [revision, reselect] = useState(0);
  const prefix = useRef<string | undefined>(undefined);
  const opener = useRef<HTMLElement | undefined>(undefined);
  // Keep the first observed execution for an id until an explicit re-selection.
  const observed = useRef<{ id?: string; stamp?: string; revision?: number }>({});
  const [pane, switchPane] = useState<Pane>(locations.pane ?? saved?.pane ?? "agent");
  const [comparison, compare] = useState(saved?.comparison);
  const [issue, say] = useState("");
  const pending = useRef<string | undefined>(undefined);
  const returnTo = useRef<HTMLElement | undefined>(undefined);
  const focused = useRef<HTMLElement | undefined>(undefined);
  const restoreOffset = useRef(saved?.offset);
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
  const pinned = board.sessions.find(s => s.id === pin?.id);
  const ready = safe && !data.loading && !steer.stale && steer.board === board;
  const decisions = ready && !!waitingCut(steer);
  const position = ready && current ? sessionFocus(steer, current, run, selected) : undefined;
  const head = selected?.head ?? board.heads.find(h => h.id === focusId);
  const selectedRun = ready && !current && !selected?.agent && !selected?.sessionId && head && (!run || head === run)
    ? runFocus(steer, head) : undefined;
  const selectedLane = ready && lane && lane.id === focusId ? laneFocus(steer, lane, run) : undefined;
  const stamp = data.retired === undefined && focusId ? selectionPin(steer, focusId, run?.id) : undefined;
  const changed = data.retired ?? (observed.current.id === focusId && observed.current.revision === revision &&
    observed.current.stamp !== stamp);
  useLayoutEffect(() => {
    if (!ready || data.retired !== undefined) return;
    if (observed.current.id !== focusId || observed.current.revision !== revision)
      observed.current = { id: focusId, stamp, revision };
    else if (changed) observed.current.stamp = undefined;
  }, [ready, focusId, stamp, revision, changed, data.retired]);
  const mainFocus = changed ? undefined : position?.focus ?? selectedRun;
  const otherHead = pinned?.heads.find(h => h.id === pin?.head);
  const otherRow = pinned?.rows.find(r => r.id === comparison);
  const other = ready && pinned && otherHead && (!comparison || otherRow)
    ? sessionFocus(steer, pinned, otherHead, otherRow) : undefined;
  const pinnedFocus = other && pin?.stamp && pin.stamp === selectionPin(steer, pin.id, pin.head) ? other.focus : undefined;
  // Numbered answers cannot shift to a remaining decision on a partial cut.
  const lineFocus = decisions ? composePin ? pinnedFocus : mainFocus : undefined;
  useBindings(locations, steer, lineFocus, composePin ? pin?.id : focusId, composePin ? pin?.head : run?.id);
  const restoreTop = useRef(saved && { pane: saved.pane, top: saved.top });
  useLayoutEffect(() => {
    const el = root.current?.querySelector<HTMLElement>(".desk-content");
    if (el && restoreTop.current) {
      if (restoreTop.current.pane === pane) el.scrollTop = restoreTop.current.top;
      restoreTop.current = undefined;
    }
    const snapshot = { width, expanded, feed, filter, pin, composePin, pane, comparison, offset, top: el?.scrollTop ?? 0 };
    locations.desktop = snapshot;
    return () => {
      if (el) {
        snapshot.top = el.scrollTop;
        if (!el.isConnected) restoreTop.current = { pane, top: snapshot.top };
      }
    };
  });
  const inspecting = pane === "compare" && pinned && (expanded || !narrow);
  const merged = sessions.length ? feed : rows.length > 0;
  const feedId = JSON.stringify(["feed", run?.id]);
  const compareId = JSON.stringify(["compare", pin?.id]);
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
  const exit = () => {
    (opener.current?.isConnected ? opener.current : root.current)?.focus();
    opener.current = undefined;
    setComposePin(false);
  };
  const view = {
    board, mode, stale: !safe, loading: data.loading, problem: data.problem, behind: data.behind,
    failures: data.failures, streams: data.streams, whole: data.whole, more: data.more,
    next: data.next, refresh: data.refresh, panes: data.renderPane && pane !== "compare"
      ? () => data.renderPane?.(mode, pane, changed ? undefined : current ?? head ?? run) : data.panes,
    runControls(h: typeof board.heads[number]) {
      const focus = ready && runFocus(steer, h);
      if (!focus || !steer.menu.run(focus) && !steer.menu.stop(focus)) return null;
      return <details data-run={h.id}><summary>{words.runControls}</summary><Controls steer={steer} kind="run" focus={focus} /></details>;
    },
    sessionControls(session: BoardSession) {
      const focus = ready && (session === current ? mainFocus : sessionFocus(steer, session, run)?.focus);
      if (!focus) return null;
      const standing = focus.key && steer.menu.session(focus);
      const actor = focus.agent && steer.menu.model(focus);
      if (!standing && !actor) return null;
      return <details><summary>{words.controls}</summary>
        {standing && <Controls steer={steer} kind="session" focus={focus} />}
        {actor && <Controls steer={steer} kind="agent" focus={focus} />}
      </details>;
    },
    laneControls(group: typeof board.lanes[number]) {
      const match = ready && laneFocus(steer, group, run);
      return match ? <Controls steer={steer} kind="lane" focus={match.focus} /> : null;
    },
    waiting: decisions ? () => <Waiting steer={steer} onExit={exit} /> : undefined,
  };

  function selectOther(id: string) {
    const row = pinned?.rows.find(r => r.id === id);
    if (!pinned || !row) return;
    const binding = ready ? sessionFocus(steer, pinned, row.head, row) : undefined;
    hold({ id: pinned.id, head: row.head.id, stamp: binding && selectionPin(steer, pinned.id, row.head.id) });
    compare(id);
  }

  function select(id: string, within: string | null = run?.id ?? null) {
    if (data.retired === undefined && id === focusId && changed) reselect(n => n + 1);
    setComposePin(false);
    data.focus(id, within ?? undefined);
  }

  useLayoutEffect(() => {
    const key = prefix.current;
    prefix.current = undefined;
    if (key && lineFocus && !steer.shortcut(key, lineFocus)) say(words.unavailable);
  });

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
    select(id, sessions.some(s => s.id === id) ? run?.id : null);
  }

  function changePane(next: Pane) {
    switchPane(next);
    if (next === "compare") locations.pane = undefined;
    else {
      setComposePin(false);
      data.show(next, changed ? undefined : current ?? run);
    }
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
    if (!el || saved || locations.phone || data.drawer || el.closest("[inert]")) return;
    const doc = el.ownerDocument;
    const scope = focusScope(el);
    const from = scope.activeElement;
    if ((!from || !from.isConnected || from === doc.body || from.closest("nav")) &&
      !scope.querySelector('[aria-modal="true"]') && !scope.querySelector("dialog[open]"))
      el.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    if (data.loading) return;
    if (filter && !run) choose(undefined);
    if (pin && ready && pin.stamp && selectionPin(steer, pin.id, pin.head) !== pin.stamp) {
      hold({ id: pin.id });
    }
    if (pin && !pinned) {
      setComposePin(false);
      hold(undefined);
      compare(undefined);
      if (pane === "compare") switchPane("agent");
    }
  }, [filter, run, pin, pinned, pane, data.loading, ready, board]);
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
    if (restoreOffset.current !== undefined) {
      rail.scrollLeft = left;
      restoreOffset.current = undefined;
      return;
    }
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
      if (inCompare) selectOther(id);
      else select(id);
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
      const rowId = from.closest("[data-board-row]")?.getAttribute("data-board-row");
      const row = rowId ? visibleRows.find(r => r.id === rowId) : undefined;
      const laneKey = key === "P" || key === "S";
      const choice = inCompare ? pinnedFocus : mainFocus ?? (laneKey && !changed ? selectedLane?.focus : undefined);
      const decision = key === "a" && decisions ? steer.menu.decisions.find(d => !steer.blocked(d)) : undefined;
      const focus = decision?.press.run ? { run: decision.press.run, generation: decision.press.generation } : choice;
      const compose = ["/", "@", "#"].includes(key);
      const group = from.closest("[data-lane]")?.getAttribute("data-lane");
      const runId = from.closest("[data-run]")?.getAttribute("data-run");
      const wrongList = (origin && !inCompare && owner && owner !== current) ||
        (group && group !== lane?.id) || (runId && runId !== (position?.head.id ?? head?.id));
      const wrongRow = rowId && (!row || row.head.run !== choice?.run || row.head.generation !== choice.generation ||
        row.agent?.id !== choice.agent);
      if (!ready || !focus || wrongList || wrongRow || (key === "a" && !decision) ||
          (compose && !decisions) || !acceptsShortcut(steer, key, focus)) {
        say(words.unavailable);
        return;
      }
      if (compose || key === "a") opener.current = from instanceof HTMLElement ? from : el;
      if (compose && composePin !== inCompare) {
        prefix.current = key;
        setComposePin(inCompare);
      } else if (!steer.shortcut(key, focus)) {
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
        {view.sessionControls(session)}
      </div>}
      {limit ? <div class="desk-list">{data.column({ data: view, id, title, rows: items, limit, lines: data.lines,
        active: session ? running(session) && (other || !run || run.active) : run ? run.active : board.heads.some(h => h.active),
        selected: other ? comparison : selected?.id, pick: other ? selectOther : id => select(id),
        inspect: row => {
          if (run && run !== row.head) choose(undefined);
          select(row.id, run === row.head ? run.id : null);
          if (pane !== "agent" || narrow && !expanded) changePane("agent");
          data.inspect(row);
        } })}</div> :
        <p>{words.budget} {other ? words.expandSide : words.pickSession}</p>}
    </section>;
  }

  const band = lanes.find(l => active && l.sessions.includes(active));
  return <div ref={root} class="rpe-desktop" data-mode={mode} role="region" aria-label={words.workspace}
    tabIndex={0} onKeyDown={keydown} onFocusIn={e => {
      if (e.target instanceof HTMLElement) focused.current = e.target;
    }} style={{ height: room.height > 0 ? room.height + "px" : undefined }}>
    <Head data={view} decisions={decisions} filter={filter} choose={id => {
      choose(id);
      if (id) select(id, id);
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
              <div class="desk-lane" data-lane={lane.id} style={{ maxWidth: available + "px" }}>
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
      {(!narrow || expanded) && <Sidecar data={view} current={changed ? undefined : current} pinned={pinned} select={focusSession}
        pin={id => {
          locations.pane = undefined;
          hold(id ? { id, head: position?.head.id, stamp: !changed && position ? selectionPin(steer, id, position.head.id) : undefined } : undefined);
          compare(undefined);
          setComposePin(false);
          if (!id) changePane("agent");
          else switchPane("compare");
        }}
        expanded={expanded} expand={() => expand(!expanded)} pane={pane} switchTo={changePane}
        min={min} max={max} width={side} resize={resize} comparison={inspecting ? column(pinned, true) : null} />}
    </div>
    <footer class="desk-foot">
      {steer.source.signal && <CommandStatus steer={steer} />}
      {lineFocus ? <CommandLine steer={steer} focus={lineFocus} onExit={exit} /> :
        <span class="rpe-meta">{ready && !focusId ? commandWords.missing : words.unavailable}</span>}
    </footer>
  </div>;
}
