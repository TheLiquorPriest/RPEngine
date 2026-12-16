// Live §5.4. Mount once above either layout. Switching views keeps the cut.
// Do not show the previous selection between rendering and effect cleanup.
import { useEffect, useState } from "preact/hooks";
import { useApp } from "../app";
import { EMPTY_LIVE } from "../live-model";
import { watchChat, watchRun, watchTurn } from "../live-watch";
import { useUiSettings } from "../ui-settings";
import type { Choice, CommandSource } from "./command-types";
import { boardOf, type BoardProps } from "./model";
import { type BoardWatch, type Selection, selectionId } from "./watch";

interface BoardData extends BoardProps {
  source: CommandSource;
}

/** Both layouts pass this same source to useSteering. Talk's session is
 * recorded on the authenticated head, never supplied by a focused row. */
export function boardData(chat: string | null, watch: BoardWatch): BoardData {
  const { model, streams, whole, loading, problem, behind, failures, refresh, next } = watch;
  const page = model.board;
  const stale = watch.stale || loading || !!problem || !page?.access || !!page.controlsStale;
  const board = boardOf(model, stale);
  const { heads, gaps } = board;
  const choices: Choice[] = [];
  if (!stale && !gaps.length) for (const choice of page?.choices ?? []) {
    switch (choice.kind) {
      case "talk": {
        const matches = heads.filter(h => h.run === choice.press.run && h.generation === choice.press.generation);
        const head = matches[0];
        if (matches.length === 1 && head?.active && head.what === "talk" && head.scope.session) {
          choices.push({ ...choice, kind: "talk", session: head.scope.session });
        }
        break;
      }
      case "turn": choices.push({ ...choice, kind: "turn" }); break;
      case "agent": case "session": case "lane": case "window": case "job": case "stretch": case "lead":
        choices.push(choice);
    }
  }
  const waiting = stale || gaps.length ? undefined : page?.waiting;
  const source: CommandSource = { chat, access: page?.access ?? watch.access ?? "", heads, gaps, stale, choices,
    waitingRev: waiting?.rev === board.waitingRev ? board.waitingRev : null, waiting, refresh };
  return { board, source, streams, whole, loading, stale, problem, behind, failures, more: !!page?.more, refresh, next };
}

export function useBoard(selection: Selection): BoardData {
  const { client, timers } = useApp();
  const settings = useUiSettings();
  const { chat, turn, target } = selection;
  const id = selectionId(selection);
  const [value, set] = useState<{ client: typeof client; id: string; props: BoardData }>();
  useEffect(() => {
    const limits = () => {
      const p = settings.values.get();
      return { renderMs: p.redrawMs, boardRows: p.boardRows, pieceBytes: p.filePieceBytes,
        keepRuns: p.keepRuns, keepFailures: p.keepFailures, silenceMs: p.reconnectMaxMs, readMs: p.startMs };
    };
    const show = (watch: BoardWatch) => set({ id, client, props: boardData(chat, watch) });
    if (target && (target.scope.chat ?? null) !== chat || turn !== undefined
      && (!turn.trim() || chat === null || target && target.scope.turn !== turn)) {
      set({ id, client, props: { ...empty(chat), loading: false, problem: "unavailable" } });
      return;
    }
    if (target) return watchRun(client, target, timers, show, limits);
    if (turn && chat !== null) return watchTurn(client, chat, turn, timers, show, limits);
    return watchChat(client, chat, timers, show, limits);
  }, [id, client, settings, timers]);
  return value?.id === id && value.client === client ? value.props : empty(chat);
}

function empty(chat: string | null): BoardData {
  return {
    source: { chat, access: "", heads: [], stale: true, waitingRev: null, refresh() {} },
    board: boardOf(EMPTY_LIVE), streams: null, whole: null, loading: true, stale: true,
    problem: null, behind: 0, failures: [], more: false, next() {}, refresh() {},
  };
}
