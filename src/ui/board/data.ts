// Live §5.4. Mount once above either layout. Switching views keeps the cut.
// Do not show the previous selection between rendering and effect cleanup.
import { useEffect, useState } from "preact/hooks";
import { useApp } from "../app";
import { EMPTY_LIVE } from "../live-model";
import { useUiSettings } from "../ui-settings";
import type { BoardProps } from "./model";
import { useSteering, type CommandGrant, type CommandSource, type Steering } from "./steer";
import { observe, type BoardWatch, type Selection, selectionId } from "./watch";

interface BoardData extends BoardProps {
  steer: Steering;
}

const empty: BoardWatch = {
  model: EMPTY_LIVE, streams: null, whole: null, loading: true, stale: true,
  problem: null, behind: 0, failures: [], detail: null, letGo: [], current: () => false, next() {}, refresh() {},
};

/** The caller owns the reader lifetime. A board alone grants no commands. */
export function useBoard(selection: Selection, grant: CommandGrant | null = null,
  attachment?: CommandSource["attachment"]): BoardData {
  const watch = useBoardWatch(selection);
  return useBoardView(watch, selection, grant, attachment);
}

export function useBoardWatch(selection: Selection, version = 0): BoardWatch {
  const { client, timers } = useApp();
  const settings = useUiSettings();
  const { chat, turn, target } = selection;
  const id = JSON.stringify([selectionId(selection), version]);
  const [value, set] = useState<{ client: typeof client; id: string; watch: BoardWatch }>();
  useEffect(() => {
    const limits = () => {
      const p = settings.values.get();
      return { renderMs: p.redrawMs, boardRows: p.boardRows, pieceBytes: p.filePieceBytes,
        keepRuns: p.keepRuns, keepFailures: p.keepFailures, silenceMs: p.reconnectMaxMs, readMs: p.startMs };
    };
    const show = (watch: BoardWatch) => set({ id, client, watch });
    if (target && (target.scope.chat ?? null) !== chat || turn !== undefined
      && (!turn.trim() || chat === null || target && target.scope.turn !== turn)) {
      show({ ...empty, loading: false, problem: "unavailable" });
      return;
    }
    return observe(client, selection, timers, show, limits);
  }, [id, client, settings, timers]);
  return value?.id === id && value.client === client ? value.watch : empty;
}

export function useBoardView(watch: BoardWatch, selection: Selection, grant: CommandGrant | null,
  attachment?: CommandSource["attachment"]): BoardData {
  const steer = useSteering({ watch, selection, grant, attachment });
  const { streams, whole, loading, stale, problem, behind, failures, refresh, next } = watch;
  return { board: steer.board, steer, streams, whole, loading, stale, problem, behind, failures,
    more: !!watch.model.board?.more, refresh, next };
}
