// Live §5.1, §5.3, §5.6. Fold the very page that supplied the observations.
// The watcher owns pagination. No second inventory, selection or reader.
import type { BoardRead } from "../../shared/board";
import type { CommandSource } from "./command-types";
import { boardOf } from "./model";
import { samePath, sourceId } from "./read";
import { matchesTalk, selectionId } from "./watch";

export function commandSource(input: CommandSource, now: number) {
  const { selection, watch, grant } = input;
  const { chat, target, turn, talk } = selection;
  const page: BoardRead | undefined = watch.model.board;
  const { asOf, waitingRev, access } = page ?? {};
  const path = grant && { ...grant.scope };
  const user = grant?.user;
  const signal = grant?.signal;
  const selected = selectionId(selection);
  const reader = !!(grant && signal && user?.trim() && grant.chat === chat && grant.access.trim()
    && (talk ? !target && chat === null && !turn && grant.talk?.session === talk.session
      && grant.talk.run === talk.run && grant.talk.generation === talk.generation : !grant.talk)
    && watch.access === grant.access
    && path?.space.trim() && path.branch.trim() && path.epoch.trim()
    && (!page || access === grant.access && samePath(page.scope, path) && page.epoch === path.epoch
      && page.runs.every(r => r.scope.user === user && (r.scope.chat ?? null) === chat &&
        r.path.space === path.space && r.path.branch === path.branch && r.path.epoch === path.epoch)));
  const current = (now: number) => !!(reader && grant && !signal?.aborted && grant.signal === signal &&
    (grant.expires === undefined || Number.isSafeInteger(grant.expires) && now < grant.expires) &&
    grant.user === user && grant.access === access && grant.chat === chat && path && samePath(grant.scope, path) &&
    watch.current(selection) && !watch.model.board?.controlsStale &&
    page && watch.model.board === page && !watch.stale && !watch.loading && watch.problem === null &&
    selectionId(selection) === selected && (!turn || path.turn === turn) && samePath(page.scope, path) &&
    page.epoch === path.epoch && page.access === access && asOf?.trim() && page.asOf === asOf &&
    waitingRev?.trim() && page.waitingRev === waitingRev && page.waiting?.rev === waitingRev &&
    !page.gaps.length && (!turn || page.runs.every(r => (r.turn ?? r.scope.turn) === turn)) &&
    (!talk || page.runs.length === 1 && matchesTalk(talk, page.runs[0])) &&
    (!target || page.runs.length === 1 && sourceId(page.runs[0]) === sourceId(target)));
  const board = boardOf(watch.model, !current(now));
  const id = JSON.stringify([reader, user, grant?.access, path?.space, path?.branch, path?.epoch, path?.reality, path?.scene, path?.input,
    path?.turn, path?.attempt, path?.take, selected]);
  return { board, id, signal, chat, talk, current, page, waiting: page?.waiting, waitingRev: waitingRev ?? null,
    refresh: watch.refresh, attachment: input.attachment };
}

export type ControlSource = ReturnType<typeof commandSource>;
