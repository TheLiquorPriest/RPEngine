// What the record covers of the chat, and the story so far as the Author is given it (plan §8.1, §14 Story): every stretch of messages the
// record does not cover or has beats for and no summary of, in and out of the prompt's window, each by range with what it holds; a hidden
// message marked as hidden, and the ones above the window counted only where the chat lets agents read hidden messages; and the story so far
// exactly as the next briefing gives it, with its size against its budget and each stretch it had no room for. And the messages RPE hid
// in Lumiverse past the chat's `history.hide` threshold (plan 3.2.1 item 11): how many and which, the setting in words, a hide going on or
// the last one that failed, what he showed again himself, and Unhide all with what it did and what it cannot do. Behind the spoiler gate.

import { useState } from "preact/hooks";
import type { HistoryHidden, HistoryUnhidden, StoryCoverage } from "../../../shared/api";
import { useApp } from "../../app";
import { Badge, Banner, Button, Pre, Section } from "../../../frontend/components";
import { useRead } from "../../reading";
import { useUiSetting } from "../../ui-settings";
import { counted, errorWords, num } from "../../words";

type Stretch = StoryCoverage["stretches"][number];

/** A stretch that needs the player's eye: not covered, or with beats and no summary. */
export function needsEye(s: Stretch): boolean {
  return !s.covered || (s.beats && !s.summarized);
}

/** How many of the hidden messages lie in a stretch. */
export function hiddenIn(s: Pick<Stretch, "from" | "to">, hidden: readonly number[]): number {
  return hidden.filter((n) => n >= s.from && n <= s.to).length;
}

function StretchLine(props: { s: Stretch; hidden: readonly number[] }) {
  const { s } = props;
  const hidden = hiddenIn(s, props.hidden);
  return (
    <li class="rpe-entry" data-stretch={`${s.from}-${s.to}`}>
      <p class="rpe-line">
        <span class="rpe-strong">{s.from === s.to ? `Message ${s.from}` : `Messages ${s.from} to ${s.to}`}</span>{" "}
        <Badge tone={s.covered ? undefined : "warn"}>{s.covered ? "covered" : "not covered"}</Badge>{" "}
        {s.beats ? <Badge>{s.summarized ? "beats, summarized" : "beats, no summary"}</Badge> : null} <Badge tone={s.window ? "pos" : undefined}>{s.window ? "in the window" : "out of the window"}</Badge>
        {hidden === 0 ? null : <Badge tone="gm">{counted(hidden, "hidden message")}</Badge>}
      </p>
    </li>
  );
}

export function CoverageView(props: { coverage: StoryCoverage; shownAtOnce: number; /** How many more pages of stretches were asked for. */ more?: number; onMore?(): void }) {
  const c = props.coverage;
  const eye = c.stretches.filter(needsEye);
  const shown = eye.slice(0, props.shownAtOnce * (1 + (props.more ?? 0)));
  return (
    <div class="lre-stack" data-coverage>
      <p class="rpe-line" data-edge>
        {counted(c.messages, "message")} on the chat's path.{" "}
        {c.edge === null
          ? "The prompt's window keeps them all."
          : `The prompt holds messages from ${c.edge} on: ${c.hidden.some((n) => n < (c.edge ?? 0)) ? "what lies before them, the window cut or you hid" : "the window cut what lies before them"}${c.hiddenByRpe.some((n) => n < (c.edge ?? 0)) ? ", and RPE hid some of it in Lumiverse." : "."}`}
      </p>
      <p class="rpe-line" data-above>
        {c.above === 0 ? "The record covers everything above the window's edge." : `${counted(c.above, "message")} above the window's edge ${c.above === 1 ? "is" : "are"} not covered by the record.`}{" "}
        {c.hidden.length === 0 ? "" : `${counted(c.hidden.length, "message")} you hid; ${c.hiddenReadable ? "agents may read hidden messages in this chat, so an uncovered one above the edge is counted." : "agents may not read hidden messages in this chat, so one above the edge is not counted."}`}
      </p>
      {eye.length === 0 ? (
        <p class="lre-muted rpe-line" data-stretches-none>Every stretch is covered, and every stretch with beats has its summary.</p>
      ) : (
        <ul class="rpe-plain lre-stack" data-stretches>
          {shown.map((s) => (
            <StretchLine key={`${s.from}-${s.to}`} s={s} hidden={c.hidden} />
          ))}
        </ul>
      )}
      {shown.length < eye.length ? <Button onClick={props.onMore}>{`More stretches (${eye.length - shown.length} left)`}</Button> : null}
    </div>
  );
}

export function CoverageSection(props: { chat: string; stamp: number }) {
  const app = useApp();
  const perPage = useUiSetting("rowsAtOnce");
  const [more, setMore] = useState(0);
  const read = useRead(() => app.client.call("GET /api/v1/chats/:chat/story/coverage", { chat: props.chat }), [props.chat, props.stamp]);
  return (
    <Section id="coverage" title="What the record covers">
      {read.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="The coverage could not be read">
          <span>{read.problem}</span>
        </Banner>
      )}
      {read.value === null ? read.problem === null ? <p class="lre-muted rpe-line">Reading what the record covers…</p> : null : <CoverageView coverage={read.value} shownAtOnce={perPage} more={more} onMore={() => setMore((n) => n + 1)} />}
    </Section>
  );
}

/** Where a message RPE hid lies, in words: its number on the chat's path, or that the path no longer holds it. */
function placeWords(at: { index: number | null }): string {
  return at.index === null ? "one no longer on the chat's path" : `message ${at.index}`;
}

/** The chat's `history.hide` setting in words. */
export function hideSettingWords(s: Pick<HistoryHidden, "by" | "keep" | "keepTokens" | "coveredOnly">): string {
  if (s.by === "off") return "Hiding old messages in Lumiverse is off for this chat.";
  const kept = s.by === "messages" ? `the latest ${counted(s.keep, "message")}` : `the latest ${num(s.keepTokens)} tokens of text`;
  return `After each turn, RPE hides in Lumiverse the shown messages before ${kept}${s.coveredOnly ? ", only those the story record covers" : ""}; it never hides the chat's history anchor or anything after it.`;
}

/** What a press of Unhide all came to: what it showed again, or why it could not. */
export type UnhideOutcome = { done: HistoryUnhidden } | { failed: string };

export function HiddenByRpeView(props: { status: HistoryHidden; busy?: boolean; outcome?: UnhideOutcome | null; onUnhide?(): void }) {
  const s = props.status;
  const outcome = props.outcome ?? null;
  return (
    <div class="lre-stack" data-hidden-by-rpe>
      <p class="rpe-line" data-hidden-count>
        {s.count === 0 ? "RPE holds no message of this chat as hidden in Lumiverse." : `${counted(s.count, "message")} hidden in Lumiverse by RPE${s.first !== null && s.last !== null ? (s.count === 1 ? `: ${placeWords(s.first)}` : `, from ${placeWords(s.first)} to ${placeWords(s.last)}`) : ""}.`}{" "}
        {s.released === 0 ? "" : `${counted(s.released, "message")} RPE hid you showed again yourself; RPE never hides ${s.released === 1 ? "it" : "them"} again.`}
      </p>
      <p class="rpe-line" data-hide-setting>
        {hideSettingWords(s)}
      </p>
      {s.running ? <p class="rpe-line" data-hide-running>A hide or an unhide of this chat is going on now.</p> : null}
      {s.failed === null ? null : (
        <Banner tone="neg" icon="alert" title="The last hide or unhide failed">
          <span data-hide-failed>{s.failed.words}</span>
        </Banner>
      )}
      <div class="lre-stack" data-unhide>
        <Button disabled={s.count === 0} busy={props.busy === true || s.running} onClick={props.onUnhide}>
          Unhide all
        </Button>
        <p class="lre-muted rpe-line" data-unhide-note>
          Unhide all shows again every message RPE hid in this chat. While the setting is on, the next turn hides them again. RPE knows its own by its record alone, so it cannot tell a message you hid yourself after RPE hid it: that one is shown again too.
        </p>
        {outcome === null ? null : "done" in outcome ? (
          <p class="rpe-line" data-unhide-done>
            {outcome.done.shown === 0 ? "Nothing was hidden by RPE, so nothing was shown again." : `Shown again: ${counted(outcome.done.shown, "message")}, in ${counted(outcome.done.calls, "call")} to Lumiverse.`}
          </p>
        ) : (
          <Banner tone="neg" icon="alert" title="Unhide all did not finish">
            <span data-unhide-failed>{`${outcome.failed} What was shown again before it stopped is no longer counted as RPE's.`}</span>
          </Banner>
        )}
      </div>
    </div>
  );
}

export function HiddenByRpeSection(props: { chat: string; stamp: number }) {
  const app = useApp();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<UnhideOutcome | null>(null);
  const read = useRead(() => app.client.call("GET /api/v1/chats/:chat/history/hidden", { chat: props.chat }), [props.chat, props.stamp]);
  const unhide = (): void => {
    setBusy(true);
    app.client.call("POST /api/v1/chats/:chat/history/unhide", { chat: props.chat }).then(
      (done) => setOutcome({ done }),
      (error: unknown) => setOutcome({ failed: errorWords(error) }),
    ).finally(() => {
      setBusy(false);
      read.again();
    });
  };
  return (
    <Section id="hidden-by-rpe" title="Hidden in Lumiverse by RPE">
      {read.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="What RPE hid could not be read">
          <span>{read.problem}</span>
        </Banner>
      )}
      {read.value === null ? read.problem === null ? <p class="lre-muted rpe-line">Reading what RPE hid…</p> : null : <HiddenByRpeView status={read.value} busy={busy} outcome={outcome} onUnhide={unhide} />}
    </Section>
  );
}

export function SoFarSection(props: { chat: string; stamp: number }) {
  const app = useApp();
  const read = useRead(() => app.client.call("GET /api/v1/chats/:chat/story/so-far", { chat: props.chat }), [props.chat, props.stamp]);
  const so = read.value;
  return (
    <Section id="so-far" title="The story so far, as the Author is given it">
      {read.problem === null ? null : (
        <Banner tone="info" icon="info" title="Not worked out yet">
          <span data-so-far-problem>{read.problem}</span>
        </Banner>
      )}
      {so === null ? (
        read.problem === null ? <p class="lre-muted rpe-line">Working it out…</p> : null
      ) : (
        <div class="lre-stack" data-so-far>
          <p class="rpe-meta">
            {num(so.tokens)} of at most {num(so.budget)} tokens.
          </p>
          {so.text === "" ? <p class="lre-muted rpe-line">Nothing: no history lies before the first message the prompt holds, or the record holds nothing for it.</p> : <Pre text={so.text} mono={false} />}
          {so.leftOut.length === 0 ? null : (
            <div class="lre-stack" data-left-out>
              <span class="rpe-caption">Had no room for</span>
              <ul class="rpe-reports">
                {so.leftOut.map((l) => (
                  <li key={`${l.from}-${l.to}`}>
                    messages {l.from} to {l.to}: {counted(l.chapters, "chapter")}, {counted(l.scenes, "scene")}, {counted(l.beats, "beat")}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Section>
  );
}
