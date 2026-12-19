// A revision of a past turn as the Turns page lists it (plan 3.2.2 build 4 §2.1.10, task 4.15): the attempt the revision began is
// named "a revision of turn N", with what he asked, where it stands and what came of it: the swipe it was added as (and how it is
// undone), or its text for him to paste with Lumiverse's refusal whole, or why it failed; what of the later turns no longer applies on
// it, the turns applied again on it, and the sessions told. The page reads the chat's revisions as the routes give them.

import type { RevisionShown } from "../../../shared/api";
import type { RpeClient } from "../../client";
import { Badge, type Tone } from "../../../frontend/components";
import { counted } from "../../words";

/** Where a revision stands, in words, with its badge's tone. */
const STATE_WORDS: Readonly<Record<RevisionShown["status"], { words: string; tone: Tone }>> = {
  running: { words: "Being written", tone: "accent" },
  applied: { words: "Added as a new swipe", tone: "pos" },
  paste: { words: "Waiting for you to paste", tone: "warn" },
  failed: { words: "Failed", tone: "neg" },
  discarded: { words: "Discarded", tone: "warn" },
};

/** The chat's revisions, newest first, as the revisions route gives them. */
export async function readRevisions(client: Pick<RpeClient, "call">, chat: string): Promise<RevisionShown[]> {
  return (await client.call("GET /api/v1/chats/:chat/revisions", { chat })).revisions;
}

/** A revision's attempt as the list names it. */
export function revisionTitle(revision: Pick<RevisionShown, "revises">): string {
  return `A revision of turn ${revision.revises}`;
}

export function RevisionBadge(props: { revision: RevisionShown }) {
  const state = STATE_WORDS[props.revision.status];
  return <Badge tone={state.tone}>{state.words}</Badge>;
}

/** Where its text went: the swipe it stands as, the text to paste with the refusal, why it failed, or that it runs or was discarded. */
function Landed(props: { revision: RevisionShown }) {
  const { revision } = props;
  if (revision.status === "running") return <p class="rpe-line">The Author is writing that turn again. Nothing reaches your chat until it ends.</p>;
  if (revision.status === "discarded") return <p class="rpe-line">Discarded: nothing of it was added to your chat.</p>;
  if (revision.status === "failed") return <p class="rpe-line">Why it failed: {revision.error ?? "no cause was kept"}</p>;
  if (revision.status === "applied") {
    const swipe = revision.swipe;
    return (
      <p class="rpe-line">
        {swipe === null ? "Added as a new swipe of its reply" : `Added as swipe ${swipe.index + 1} of message ${swipe.message}`}; the earlier swipe is kept. To undo it, flip that message back to its earlier swipe in Lumiverse.
      </p>
    );
  }
  return (
    <>
      <p class="rpe-line">{revision.error === null ? "Your setting keeps a revision's text for you to paste, so it was not added as a swipe." : `Lumiverse refused the swipe: ${revision.error}`}</p>
      {revision.text === null ? null : (
        <>
          <p class="rpe-meta">Its text, for you to paste as a new swipe of that message:</p>
          <pre class="rpe-pre prose" data-revision-text>
            {revision.text}
          </pre>
        </>
      )}
    </>
  );
}

/** What he asked of a revision and what came of it, under its attempt's row. */
export function RevisionReport(props: { revision: RevisionShown }) {
  const { revision } = props;
  return (
    <div class="lre-stack lre-section-body" data-revision={revision.id}>
      <p class="rpe-line">You asked: {revision.asked}</p>
      <Landed revision={revision} />
      {revision.notApplied.length === 0 ? null : (
        <>
          <p class="rpe-meta">{`${counted(revision.notApplied.length, "later change")} no longer ${revision.notApplied.length === 1 ? "applies" : "apply"} on it:`}</p>
          <ul class="rpe-reports" data-revision-not-applied>
            {revision.notApplied.map((item) => (
              <li key={item.change}>
                {item.op} in the {item.lane}
                {item.about.length === 0 ? "" : `, about ${item.about.join(", ")}`}
                <details><summary>Technical IDs</summary>Turn {item.turn}</details>
              </li>
            ))}
          </ul>
        </>
      )}
      {revision.rebased === null || revision.rebased.turns.length === 0 ? null : <p class="rpe-meta">{`${counted(revision.rebased.turns.length, "later turn")} applied again on it.`}</p>}
      {revision.told.length === 0 ? null : <p class="rpe-meta" data-revision-told>{`Told what the turn was and what it is now: ${revision.told.join(", ")}.`}</p>}
    </div>
  );
}
