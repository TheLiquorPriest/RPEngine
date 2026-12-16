// §5.4. Mount below the page's one reader. Only the measured layout owns
// interactive controls. A resize is never a new selection or a new reader.
import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { useApp } from "../app";
import { useUiSetting } from "../ui-settings";
import { Board, type DesktopProps } from "./board";
import type { useBoard } from "./data";
import { focusScope } from "./keys";
import { measure } from "./layout";
import { Positions, retireHidden, type Locations } from "./locations";
import { Mobile } from "./mobile/home";
import type { Pane } from "./mobile/navigation";
import type { BoardTarget } from "./model";
import { selectionPin } from "./selection";

type Data = ReturnType<typeof useBoard>;
type Mode = ReturnType<typeof measure>;

/** Only call on a deliberate selection, never to refresh an old one. */
export function observeSelection(data: Data, id: string, head?: string) {
  const { steer } = data;
  const pin = selectionPin(steer, id, head);
  return { id, head, pin, reader: steer.source.signal, readOnly: steer.stale };
}

export type BoardSelection = ReturnType<typeof observeSelection>;

export interface LayoutProps {
  data: Data;
  selection?: BoardSelection | null;
  focus?(position: BoardSelection | null): void;
  show?: DesktopProps["show"];
  inspect: DesktopProps["inspect"];
  column: DesktopProps["column"];
  panes(layout: Mode, pane: Exclude<Pane, "waiting">, target?: BoardTarget): ComponentChildren;
}

export function Layouts(props: LayoutProps) {
  const { steer } = props.data;
  const access = steer.source.page?.access;
  const owner = useRef({ steer, access, version: 0 });
  const prior = owner.current;
  if (prior.steer !== steer || access && prior.access !== access)
    owner.current = { steer, access, version: prior.version + 1 };
  return <Surface key={owner.current.version} {...props} />;
}

function Surface({ data, selection, focus, show, inspect, column, panes }: LayoutProps) {
  const { steer } = data;
  const drawer = useApp().shell === "drawer";
  const columnPx = useUiSetting("boardColumnPx");
  const panePx = useUiSetting("boardPanePx");
  const rows = useUiSetting("boardRows");
  const lines = useUiSetting("boardStreamLines");
  const root = useRef<HTMLDivElement>(null);
  const [width, size] = useState(0);
  useLayoutEffect(() => {
    const el = root.current!;
    const read = () => size(el.clientWidth || el.getBoundingClientRect().width);
    const observer = new ResizeObserver(read);
    observer.observe(el);
    read();
    return () => observer.disconnect();
  }, [drawer]);

  const mode = measure(width, columnPx, panePx);
  const focused = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const el = root.current;
    const from = focused.current;
    if (!el || !from || from.isConnected || steer.panel) return;
    focused.current = null;
    const scope = focusScope(el);
    const active = scope.activeElement;
    if (active && active.isConnected && active !== el.ownerDocument.body ||
        scope.querySelector('[aria-modal="true"]') || scope.querySelector("dialog[open]")) return;
    el.querySelector<HTMLElement>(mode === "mobile" ? ".rm-body" : ".rpe-desktop")?.focus({ preventScroll: true });
  }, [mode]);
  const positions = useRef<{ version: number; view: Locations }>({ version: 0, view: { bindings: new Map() } });
  const [local, pick] = useState(selection);
  const external = useRef(selection);
  const retired = useRef(new WeakSet<BoardSelection>());
  const changed = external.current !== selection;
  // Echoing a local press must not erase Back history. A deliberate outside
  // selection, even of the same id, starts navigation at that observation.
  if (changed && selection !== local) {
    const { view, version } = positions.current;
    positions.current = { version: version + 1, view: { bindings: view.bindings, panel: view.panel } };
  }
  const { view, version } = positions.current;
  const cursor = changed ? selection : local;
  const id = cursor?.id;
  const current = !data.loading && !data.stale && !data.problem;
  const lost = !!cursor && (cursor.reader !== steer.source.signal || retired.current.has(cursor) || !cursor.pin ||
    cursor.readOnly && !steer.stale ||
    current && selectionPin(steer, cursor.id, cursor.head) !== cursor.pin);
  useLayoutEffect(() => {
    if (changed) {
      external.current = selection;
      pick(selection);
    }
    if (lost && cursor && current) retired.current.add(cursor);
    if (current) retireHidden(view, steer, mode === "mobile");
  }, [changed, selection, lost, cursor, current, mode, view, steer, data.board]);

  function choose(next: BoardSelection | null) {
    pick(next);
    focus?.(next);
  }
  const shared = {
    ...data, rows, lines, column, inspect, focusId: id, focusHead: cursor?.head, retired: lost,
    show(pane: Pane, target?: BoardTarget) {
      if (pane !== "waiting") view.pane = pane;
      if (mode !== "mobile") view.phone = undefined;
      show?.(pane, target);
    },
    renderPane: panes,
  };
  return <div ref={root} style={{ minWidth: 0, width: "100%" }} onFocusIn={e => {
    if (e.target instanceof HTMLElement) focused.current = e.target;
  }}>
    <Positions.Provider key={version} value={view}>
      {width > 0 && (mode === "mobile"
        ? <Mobile {...shared} focusPin={lost ? undefined : cursor?.pin}
            focus={(id, pin) => {
              if (view.desktop) {
                view.desktop.composePin = false;
                view.desktop.filter = undefined;
              }
              choose(id ? { id, pin, reader: steer.source.signal, head: undefined, readOnly: steer.stale } : null);
            }} />
        : <Board {...shared} mode={mode} drawer={drawer} columnPx={columnPx} panePx={panePx}
            focus={(id, head) => {
              view.phone = undefined;
              view.pane = undefined;
              choose(id ? observeSelection(data, id, head) : null);
            }} />)}
    </Positions.Provider>
  </div>;
}
