// Live §5.4. The page supplies the observed scene and decision count. The
// stack retains only locations, never a grant, record body or command target.
import { words } from "./words";
import { createContext, type ComponentChildren } from "preact";
import { useContext } from "preact/hooks";
import type { Board, BoardItem, BoardProps, BoardTarget } from "../model";

export type Pane = "campfire" | "tabletop" | "window" | "reply" | "outline" | "library" | "waiting" | "agent";
export type Screen = Pane | "operators" | "feed" | "detail" | "record";
export interface MobileProps extends BoardProps {
  rows: number;
  lines: number;
  focusId?: string;
  focus(id: string): void;
  show(pane: Pane, target?: BoardTarget): void;
  inspect(item: BoardItem): void;
  shortcut(key: string, target: BoardTarget | null): boolean;
  column(props: {
    data: BoardProps; id: string; title: string; rows: readonly BoardItem[]; active: boolean;
    limit: number; lines: number; selected?: string;
    pick(id: string): void; inspect(row: BoardItem): void;
  }): ComponentChildren;
}

export const MobileStatus = createContext<{
  pane?: Pane;
  beat?: string;
  speakers?: readonly { name: string; sessionId?: string }[];
  decisions?: number;
  returnLive?(): void;
}>({});

export interface Navigation {
  pane: Screen;
  target: BoardTarget | null;
  selected?: string;
  blocked: boolean;
  limit: number;
  brief(text: string): string;
  open(id: string): void;
  go(screen: Screen, id?: string): void;
  back(): void;
  close(): void;
  waiting(): void;
  pick(id: string): void;
  pins: readonly string[];
  pin(id: string): void;
}

export const Stack = createContext<Navigation | null>(null);

export function useMobileNavigation() {
  const nav = useContext(Stack);
  if (!nav) throw new Error("Mobile navigation requires a Live board.");
  return nav;
}

export function destination(board: Board, id?: string): BoardTarget | null {
  if (!id) return null;
  return board.sessions.find(s => s.id === id) ?? board.heads.find(h => h.id === id)
    ?? board.lanes.find(l => l.id === id) ?? null;
}

export function label(target: BoardTarget) {
  if ("heads" in target) return target.key || target.agents[0]?.definition || target.work[0]?.key
    || target.agents[0]?.id || words.session;
  if ("run" in target) return target.what + " · " + target.run;
  return target.name || words.unassigned;
}

export function ready(p: BoardProps) {
  return !p.stale && !p.problem && !p.loading && !p.board.gaps.length;
}
