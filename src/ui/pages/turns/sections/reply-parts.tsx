import { releasedPartsWords, replyPartWords } from "../../../trace-view";
import type { RunNode } from "../../../live-model";
import { EachRun } from "../parts";
import type { TurnSection } from "../types";

/** Who wrote a part of the reply: the agent's definition, and whom it plays. */
function byWords(by: { definition: string; plays?: string }): string {
  return by.plays === undefined ? by.definition : `${by.definition} (playing ${by.plays})`;
}

/** One run's reply written a part at a time: who wrote, wrote again or mended which part, in order, and the parts it was released as. */
function RunParts(props: { run: RunNode }) {
  const { parts, released } = props.run;
  const sent = released === null ? "" : releasedPartsWords(released);
  return (
    <div class="lre-stack" data-reply-parts>
      <ol class="rpe-plain lre-stack">
        {parts.map(({ event }, i) => (
          <li key={i} class="rpe-line" data-reply-part={event.part}>
            {byWords(event.by)}: {replyPartWords(event)}
          </li>
        ))}
      </ol>
      {sent === "" ? <p class="rpe-meta">{released === null ? "Its draft was not released." : "It was released whole."}</p> : <p class="rpe-meta">Released{sent}.</p>}
    </div>
  );
}

/** A reply written a part at a time into the turn's draft (RPH's reply draft): each part as it was written, written again or mended, and the parts it went out as. */
export const section: TurnSection = {
  id: "reply-parts",
  order: 41,
  title: "The reply's parts",
  spoiler: true,
  body: ({ turn, runs }) => {
    const drafted = runs.filter((run) => run.parts.length > 0 || (run.released?.parts?.length ?? 0) > 0);
    return drafted.length === 0 ? null : <EachRun runs={drafted} views={turn.runs} part={(run) => <RunParts run={run} />} />;
  },
};
