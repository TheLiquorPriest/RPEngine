// The World page's Between (plan §6.8, §14): what changed along the chat's path from one turn to another, or to the
// chat's head (his own edits since the newest turn among them): two pickers for the turns, and the changes grouped by
// the level of the world each is about, in the order each level was first written, each change worded by its kind,
// with its turn, who made it, whether it applies at the later turn, and for each part of the level it wrote a way
// into that value's history. A level opens in the tree. It reads everything, secrets included.

import { recordLabel } from "../../records";
import { Skeleton } from "../../../frontend/skeleton";
import type { ComponentChildren } from "preact";
import type { BetweenChange, TurnId, TurnRow, WorldBetweenReply } from "../../../shared/api";
import { Badge, Banner, Button } from "../../../frontend/components";
import { useApp } from "../../app";
import { useRead } from "../../reading";
import { useState } from "preact/hooks";
import { HistoryToggle } from "./detail";
import { kindWords, plain } from "./overview";
import { turnWords } from "./bar";
import { readBetween } from "./read";

const OP_WORDS: Readonly<Record<string, string>> = { "store.value": "set a value", "store.fact": "recorded a fact", "store.note": "wrote a note", "store.marker": "set a marker" };

/** What a change did, in the words of its kind: a known one by its own words, any other by its operation's name. */
export function changeWords(change: Pick<BetweenChange, "op" | "value" | "parts">): string {
  const value = change.value;
  const part = change.parts.join(", ");
  const bits = typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
  switch (change.op) {
    case "store.value":
      return `set ${part === "" ? "a value" : part} to ${plain(bits.value)}`;
    case "store.fact":
      return `recorded a fact${part === "" ? "" : ` on ${part}`}: “${plain(bits.value)}”`;
    case "store.note":
      return `wrote a note: ${plain(bits.text)}`;
    default:
      return `${OP_WORDS[change.op] ?? kindWords(change.op)}${part === "" ? "" : ` (${part})`}: ${plain(value)}`;
  }
}

/** When a change was made: the turn it is of, what stands before that turn, or what stands after the newest. */
function whenWords(change: BetweenChange): string {
  if (change.turn === "") return "since the newest turn";
  return change.placed ? `before turn ${change.n}` : `turn ${change.n}`;
}

export interface BetweenViewProps {
  read: WorldBetweenReply | null;
  loading: boolean;
  problem: string | null;
  /** The turns on the chat's path to choose between, newest first; null until read. */
  turns: readonly TurnRow[] | null;
  from: TurnId | null;
  to: TurnId | null;
  onFrom(turn: TurnId): void;
  onTo(turn: TurnId | null): void;
  onLevel(ref: string, key?: string): void;
  /** What stands under a part of a level (its history), with state of its own. */
  history?(level: string, part: string, turn: TurnId | null): ComponentChildren;
}

/** Between, as drawn from one read of the changes. */
export function BetweenView(props: BetweenViewProps) {
  const { read } = props;
  const turns = props.turns ?? [];
  const history = read === null ? null : read.to.head ? null : read.to.turn;
  return (
    <div class="lre-stack" data-view="between">
      {props.turns !== null && turns.length === 0 ? (
        <p class="rpe-meta">No turn of this chat has been played on RPE yet, so there is nothing to compare.</p>
      ) : (
        <div class="lre-stack">
          <label class="lre-field" data-pick="from">
            <span class="label">From</span>
            <select class="lre-input" value={props.from ?? ""} onChange={(event) => props.onFrom(event.currentTarget.value)}>
              {turns.map((turn) => (
                <option key={turn.id} value={turn.id}>
                  {turnWords(turn)}
                </option>
              ))}
            </select>
          </label>
          <label class="lre-field" data-pick="to">
            <span class="label">To</span>
            <select class="lre-input" value={props.to ?? ""} onChange={(event) => props.onTo(event.currentTarget.value === "" ? null : event.currentTarget.value)}>
              <option value="">Latest (Current Scene)</option>
              {turns.map((turn) => (
                <option key={turn.id} value={turn.id}>
                  {turnWords(turn)}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {props.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="The changes could not be read">
          <span>{props.problem}</span>
        </Banner>
      )}
      {read === null ? props.loading ? <Skeleton label="Loading the changes" /> : null : (
        <>
          <p class="rpe-meta" data-between-span>{`From turn ${read.from.n} to ${read.to.head ? `the latest scene, after turn ${read.to.n}` : `turn ${read.to.n}`}.`}</p>
          {read.rows.length === 0 ? <p class="rpe-line" data-empty>Nothing changed between them.</p> : null}
          {read.rows.map((row) => (
            <section key={row.ref} class="lre-section" data-level={row.ref}>
              <div class="lre-section-head">
                <h3 class="lre-section-title">{row.name}</h3>
                <Button size="sm" variant="ghost" onClick={() => props.onLevel(row.ref)}>
                  In Hierarchy
                </Button>
              </div>
              <ul class="lre-section-body rpe-plain lre-stack">
                {row.changes.map((change) => (
                  <li key={change.id} class="rpe-entry" data-change={change.id}>
                    <p class="rpe-line">
                      {change.his ? (
                        <>
                          <Badge tone="gm">yours</Badge>{" "}
                        </>
                      ) : null}
                      {changeWords(change)}
                      {change.applied ? null : <Badge tone="warn">not applied</Badge>}
                    </p>
                    <p class="rpe-meta">{[whenWords(change), `${change.lane} lane`, change.by === null ? null : `by ${recordLabel(change.by, "a character")}`].filter((w) => w !== null).join(" · ")}</p>
                    {change.parts.map((part) => (
                      <div key={part} data-part={part}>
                        {props.history?.(row.ref, part, history)}
                      </div>
                    ))}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </>
      )}
    </div>
  );
}

/** Between for a chat: the changes from one turn to another (the chat's head when none is named), read again when either changes. */
export function BetweenPane(props: { chat: string; turns: readonly TurnRow[] | null; onLevel(ref: string, key?: string): void }) {
  const app = useApp();
  const onPath = (props.turns ?? []).filter((t) => t.onPath);
  const [chosen, setChosen] = useState<{ from: TurnId | null; to: TurnId | null }>({ from: null, to: null });
  // From the turn before the newest where there is one, so that what the last turn did, and what he did since, is what it opens on.
  const from = chosen.from ?? (onPath[1] ?? onPath[0])?.id ?? null;
  const read = useRead(from === null ? null : () => readBetween(app.client, props.chat, from, chosen.to), [props.chat, from, chosen.to]);
  return (
    <BetweenView
      read={read.value}
      loading={read.loading || (props.turns === null)}
      problem={read.problem}
      turns={props.turns === null ? null : onPath}
      from={from}
      to={chosen.to}
      onFrom={(turn) => setChosen((held) => ({ ...held, from: turn }))}
      onTo={(turn) => setChosen((held) => ({ ...held, to: turn }))}
      onLevel={props.onLevel}
      history={(level, part, turn) => <HistoryToggle chat={props.chat} level={level} part={part} turn={turn} />}
    />
  );
}
