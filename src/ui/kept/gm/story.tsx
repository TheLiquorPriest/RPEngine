// GM → Story (plan §14, the GM view): every quest and track of the chat's world, secrets included, each with its stages, the one in force
// marked and what is true behind each stage, and a stage to move it to: one `stage` edit with its Undo, through the GM's editor. The page's
// address names one track (the section's id), shown alone with a way back to them all.

import { useState } from "preact/hooks";
import { Badge, Banner, Button, Empty, Field, SearchField, Section } from "../../../frontend/components";
import { humanize } from "../../../frontend/format";
import { ActionRow, ActionRows, GmCard } from "../../../frontend/gm/ui";
import type { GmView } from "../../../shared/state-view";
import type { GmPageSection, GmSectionView } from "./section";

type Track = GmView["tracks"][number];

/** The kinds of track, as a reader names them. */
const KIND_WORDS: Readonly<Record<string, string>> = { quest: "Quest", secret: "Secret", puzzle: "Puzzle", agenda: "Agenda" };

const kindWords = (kind: string): string => KIND_WORDS[kind] ?? humanize(kind);

/** One track: its stages top to bottom, the one in force marked, and Move here on each other one. */
function TrackCard(props: GmSectionView & { track: Track }) {
  const { editor, track } = props;
  const now = track.stages.findIndex((s) => s.id === track.stage);
  const move = (to: Track["stages"][number]) => editor.edit([{ op: "stage", track: track.id, to: to.id }], `Moved ${track.label} to ${to.label}.`);
  return (
    <GmCard
      name={track.id}
      title={track.label}
      subtitle={[kindWords(track.kind), track.owner === null ? "nobody's" : `${track.owner}'s`].join(" · ")}
      id={track.id}
      badges={track.visibility === "public" ? undefined : <Badge tone="gm">{humanize(track.visibility)}</Badge>}
    >
      {now < 0 ? <p class="lre-gm-none">{`It is at a stage this world no longer has (${track.stage}). Move it to one of these.`}</p> : null}
      <ActionRows label={`Stages of ${track.label}`}>
        {track.stages.map((stage, i) => (
          <ActionRow
            key={stage.id}
            title={stage.label}
            subtitle={stage.truth === undefined ? undefined : `The truth: ${stage.truth}`}
            id={stage.id}
            value={i === now ? <Badge tone="accent">In force</Badge> : undefined}
            actions={
              i === now ? undefined : (
                <Button size="sm" variant="secondary" disabled={editor.busy} onClick={() => void move(stage)}>
                  Move here
                </Button>
              )
            }
          />
        ))}
      </ActionRows>
      {track.stages.length === 0 ? <p class="lre-gm-none">This track has no stages.</p> : null}
    </GmCard>
  );
}

function Story(props: GmSectionView) {
  const { editor } = props;
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const tracks = editor.gm.tracks;
  if (props.id !== null) {
    const track = tracks.find((t) => t.id === props.id);
    if (track === undefined) {
      return (
        <Banner tone="warn" icon="alert" title="Not in this chat's world" actions={<Button onClick={() => props.open(null)}>Back to Story</Button>}>
          <span>{`Nothing in this chat's world is a quest or track with the id ${props.id}.`}</span>
        </Banner>
      );
    }
    return (
      <div class="lre-stack" data-lre-gm-story>
        <div class="lre-inline">
          <Button size="sm" variant="ghost" icon="chevron-left" onClick={() => props.open(null)}>
            Back to Story
          </Button>
        </div>
        <TrackCard {...props} track={track} />
      </div>
    );
  }
  const kinds = [...new Set(tracks.map((t) => t.kind))].sort((a, b) => kindWords(a).localeCompare(kindWords(b)));
  const q = query.trim().toLowerCase();
  const chosen = kinds.includes(kind) ? kind : "";
  const found = tracks.filter((t) => (chosen === "" || t.kind === chosen) && (q === "" || t.label.toLowerCase().includes(q) || t.id.toLowerCase().includes(q)));
  return (
    <div class="lre-stack" data-lre-gm-story>
      <Section title="Quests and tracks">
        <span class="lre-field-help">Where each part of the story stands, as the GM sees it, secrets included. Moving one to a stage is your own edit, from now on, and you can undo it.</span>
        {tracks.length === 0 ? (
          <Empty icon="list">This world has no quests or tracks.</Empty>
        ) : (
          <>
            <SearchField label="Search by name" placeholder="Search by name" value={query} status={`${found.length} found`} onInput={setQuery} />
            {kinds.length < 2 ? null : (
              <Field label="Kind">
                <select class="lre-input" aria-label="Kind" value={chosen} onChange={(event) => setKind(event.currentTarget.value)}>
                  <option value="">Every kind</option>
                  {kinds.map((k) => (
                    <option key={k} value={k}>
                      {kindWords(k)}
                    </option>
                  ))}
                </select>
              </Field>
            )}
          </>
        )}
      </Section>
      {found.length === 0 && tracks.length > 0 ? <p class="lre-gm-none">Nothing by that name.</p> : null}
      {found.map((track) => (
        <TrackCard key={track.id} {...props} track={track} />
      ))}
    </div>
  );
}

export const section: GmPageSection = {
  id: "story",
  title: "Story",
  order: 40,
  parts: ["tracks"],
  component: Story,
};
