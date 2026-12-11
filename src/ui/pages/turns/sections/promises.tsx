// The Turn page's Promises section (`4.01-tasks.md` §5.2, task 4.69 (f)–(h)):
// lists each Promise made by the turn as "{what}: settled, {settled}; owed, {owed}", followed by
// "delivered" or "outstanding for {time}", plus begun, Confirm-wait, or failure status when active.

import { Badge } from "../../../../frontend/components";
import { duration } from "../../../words";
import type { TurnSection } from "../types";

export const section: TurnSection = {
  id: "promises",
  title: "Promises",
  order: 55,
  body({ turn, now }) {
    const list = turn.promises ?? [];
    if (list.length === 0) return null;
    return (
      <ul class="rpe-plain lre-stack" data-turn-promises>
        {list.map((p) => {
          const settledText = p.settled !== null && p.settled.trim() !== "" ? p.settled : "nothing yet";
          const owedText = p.owed.length > 0 ? p.owed.join(", ") : "nothing";
          const age = p.at !== undefined ? duration(Math.max(0, now - p.at)) : null;
          const statusText = p.delivered ? "delivered" : age !== null ? `outstanding for ${age}` : "outstanding";
          return (
            <li key={p.ref} class="rpe-entry" data-promise={p.ref}>
              <p class="rpe-line">
                {`${p.name}: settled, ${settledText}; owed, ${owedText}`}
              </p>
              <p class="rpe-meta">
                <Badge tone={p.delivered ? "pos" : "warn"}>{statusText}</Badge>
                {p.begun === true ? <> <Badge tone="warn">delivery begun</Badge></> : null}
                {p.waitingConfirm === true ? <> <Badge tone="warn">waiting on your word</Badge></> : null}
                {p.error !== undefined ? <> <Badge tone="neg">{`failed: ${p.error}`}</Badge></> : null}
              </p>
            </li>
          );
        })}
      </ul>
    );
  },
};
