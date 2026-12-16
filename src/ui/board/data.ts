// Live §5.4. Mount once above either layout. Switching views keeps the cut.
// Do not show the previous selection between rendering and effect cleanup.
import { useEffect, useState } from "preact/hooks";
import { useApp } from "../app";
import { EMPTY_LIVE } from "../live-model";
import { watchChat, watchRun, watchTurn } from "../live-watch";
import { useUiSettings } from "../ui-settings";
import { boardOf, type BoardProps } from "./model";
import { type BoardWatch, type Selection, selectionId } from "./watch";

export function useBoard(selection: Selection): BoardProps {
  const { client, timers } = useApp();
  const settings = useUiSettings();
  const { chat, turn, target } = selection;
  const id = selectionId(selection);
  const [value, set] = useState<{ client: typeof client; id: string; props: BoardProps }>();
  useEffect(() => {
    const limits = () => {
      const p = settings.values.get();
      return { renderMs: p.redrawMs, boardRows: p.boardRows, pieceBytes: p.filePieceBytes,
        keepRuns: p.keepRuns, keepFailures: p.keepFailures, silenceMs: p.reconnectMaxMs, readMs: p.startMs };
    };
    const show = (watch: BoardWatch) => {
      const { model, streams, whole, loading, stale, problem, behind, failures, refresh, next } = watch;
      set({ id, client, props: { board: boardOf(model, stale), streams, whole, loading, stale,
        problem, behind, failures, more: !!model.board?.more, refresh, next } });
    };
    if (target && (target.scope.chat ?? null) !== chat || turn !== undefined
      && (!turn.trim() || chat === null || target && target.scope.turn !== turn)) {
      set({ id, client, props: { ...empty(), loading: false, problem: "unavailable" } });
      return;
    }
    if (target) return watchRun(client, target, timers, show, limits);
    if (turn && chat !== null) return watchTurn(client, chat, turn, timers, show, limits);
    return watchChat(client, chat, timers, show, limits);
  }, [id, client, settings, timers]);
  return value?.id === id && value.client === client ? value.props : empty();
}

function empty(): BoardProps {
  return {
    board: boardOf(EMPTY_LIVE), streams: null, whole: null, loading: true, stale: true,
    problem: null, behind: 0, failures: [], more: false, next() {}, refresh() {},
  };
}
