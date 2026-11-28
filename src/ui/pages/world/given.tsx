// The World page's As given (plan §6.9, §5.3): the world state exactly as the Author was given it at the start of a
// turn, as the text kept in that turn's folder (`world-state.md`), for the turn the page's picker names (the newest
// turn on the chat's path when none). A turn whose folder was pruned no longer holds it, and the page says so in a
// line. The text is the layout's own words, secrets included, so the page shows it behind its spoiler gate.

import type { TurnId, TurnRow } from "../../../shared/api";
import { Banner, Pre } from "../../../frontend/components";
import { useApp } from "../../app";
import { RpeError } from "../../client";
import { useRead } from "../../reading";
import { NO_TURNS } from "./bar";
import { readGiven } from "./read";

/** What is said of a turn whose folder no longer holds the file. */
export const NOT_KEPT = "not kept: turn folders past `retention.turnFolders`";

/** What one read of the turn's file gave: its text, or that the turn does not keep it. */
export type GivenRead = { kept: true; text: string } | { kept: false };

export interface GivenViewProps {
  /** The turn read; null where the chat has none on its path. */
  turn: TurnId | null;
  /** Whether the turns are read, and whether none was played. */
  noTurns: boolean;
  read: GivenRead | null;
  loading: boolean;
  problem: string | null;
}

/** As given, as drawn from the turn's file. */
export function GivenView(props: GivenViewProps) {
  const { read } = props;
  return (
    <div class="lre-stack" data-view="given">
      {props.noTurns ? <p class="rpe-meta">{NO_TURNS}</p> : null}
      {props.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="The world state could not be read">
          <span>{props.problem}</span>
        </Banner>
      )}
      {read === null ? props.loading ? <p class="lre-muted rpe-line">Reading the turn's world state…</p> : null : read.kept ? <Pre text={read.text} /> : <p class="rpe-line" data-not-kept>{NOT_KEPT}</p>}
    </div>
  );
}

/** The turn's `world-state.md`: its text, or that the turn's folder was pruned (the route answers 404 for a file the folder does not hold). */
export async function readGivenOf(client: Parameters<typeof readGiven>[0], chat: string, turn: TurnId): Promise<GivenRead> {
  try {
    return { kept: true, text: (await readGiven(client, chat, turn)).text };
  } catch (error) {
    if (error instanceof RpeError && error.status === 404) return { kept: false };
    throw error;
  }
}

/** As given for a chat: the file of the chosen turn, or of the newest one on the path where none is chosen. */
export function GivenPane(props: { chat: string; turn: TurnId | null; turns: readonly TurnRow[] | null }) {
  const app = useApp();
  const target = props.turn ?? props.turns?.find((t) => t.onPath)?.id ?? null;
  const read = useRead(target === null ? null : () => readGivenOf(app.client, props.chat, target), [props.chat, target]);
  return <GivenView turn={target} noTurns={props.turns !== null && target === null} read={read.value} loading={read.loading || (props.turns === null && props.turn === null)} problem={read.problem} />;
}
