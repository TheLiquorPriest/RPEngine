// What the World page's views share: the bar that chooses between them, and the picker of the turn the
// world is seen at, which every view reads by (the chat's head when none is chosen). Each view draws its own
// reads; the choice of view and of turn is the page's, so a turn chosen in one view stays in the next.

import { wallTime } from "../../../frontend/format";
import type { TurnRow } from "../../../shared/api";
import { Button, Seg, type SegOption } from "../../../frontend/components";
import { TURN_KIND_WORDS } from "../../live/turn-words";

/** The views of the World page: what stands now, the world a sort at a time, the tree, the state as the Author was given it, and what changed between two turns. */
export type WorldViewId = "overview" | "browse" | "tree" | "given" | "between";

/** The bar's choices, in its order. */
export const VIEW_CHOICES: readonly SegOption<WorldViewId>[] = [
  { value: "overview", label: "Overview" },
  { value: "browse", label: "Browse" },
  { value: "tree", label: "Hierarchy" },
  { value: "given", label: "Prompt Snapshot" },
  { value: "between", label: "Compare Turns" },
];

/** The view the page opens on, when no address names a level (an address that does opens the tree there). */
export const START_VIEW: WorldViewId = "overview";

/** The bar of views, under the page's header: it wraps where the drawer is narrow. */
export function ViewBar(props: { view: WorldViewId; onView(view: WorldViewId): void }) {
  return <Seg value={props.view} options={VIEW_CHOICES} onChange={props.onView} label="Views of the world" />;
}

/** How a turn is named in a picker: when it was received and what kind it was. */
export function turnWords(turn: Pick<TurnRow, "kind" | "timings">): string {
  return `After the turn of ${wallTime(turn.timings.received)} (${TURN_KIND_WORDS[turn.kind]})`;
}

export const NO_TURNS = "No turn of this chat has been played on RPE yet, so its world is shown as it stands now.";

/** The turn the world is seen at: the chat's head, or one of the turns RPE has played (older ones on request). A chat with none says so. */
export function TurnPicker(props: { turn: string | null; turns: readonly TurnRow[] | null; more?: { more: boolean; onMore(): void }; onTurn(turn: string | null): void }) {
  return (
    <>
      {props.turns !== null && props.turns.length === 0 ? (
        <p class="rpe-meta" data-as-it-stood="none">
          {NO_TURNS}
        </p>
      ) : (
        <label class="lre-field">
          <span class="label">As it stood</span>
          <select class="lre-input" value={props.turn ?? ""} onChange={(event) => props.onTurn(event.currentTarget.value === "" ? null : event.currentTarget.value)}>
            <option value="">Latest (Current Scene)</option>
            {(props.turns ?? []).map((turn) => (
              <option key={turn.id} value={turn.id}>
                {turnWords(turn)}
              </option>
            ))}
          </select>
        </label>
      )}
      {props.more?.more === true ? (
        <Button size="sm" variant="secondary" onClick={props.more.onMore}>
          Older turns
        </Button>
      ) : null}
    </>
  );
}
