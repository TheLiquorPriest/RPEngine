// GM → Edits (plan §14, the GM view; DESIGN §5.1, §11): what you changed in this chat and that is still in force, newest first, each
// worded in full with the Undo that takes it back (`POST /edits/:edit/undo`, as a chip's Undo sends it); the writes made while a
// turn was under way that wait for it; and the writes that were held during a reply and did not apply, with the reason.

import { useEffect, useRef } from "preact/hooks";
import { Badge, Button, Empty, Section, useBusy } from "../../../frontend/components";
import { useApp, useView } from "../../../frontend/app";
import { humanize } from "../../../frontend/format";
import { ActionRow, ActionRows } from "../../../frontend/gm/ui";
import type { QueuedOn } from "../../../shared/gm-parts";
import type { GmView } from "../../../shared/state-view";
import type { GmPageSection, GmSectionView } from "./section";

type Edit = GmView["edits"][number];

/** What a held write waits on, as a reader names it. */
const WAITS: Readonly<Record<QueuedOn, string>> = {
  engine: "Waiting for the engine to finish planning the turn",
  page: "Waiting for the reply to start",
  reply: "Waiting for the reply to be written",
};

/** What a write does, one line under another; `none` where it words nothing. */
function Lines(props: { lines: readonly string[]; none: string }) {
  if (props.lines.length === 0) return <>{props.none}</>;
  return (
    <span class="lre-stack">
      {props.lines.map((line, i) => (
        <span key={i}>{line}</span>
      ))}
    </span>
  );
}

/** One edit in force: its lines, whose it is, and Undo. */
function EditRow(props: { edit: Edit; busy: boolean; onUndo(edit: string): void }) {
  const { edit } = props;
  const undo = edit.undo;
  return (
    <ActionRow
      title={<Lines lines={edit.lines} none="A change with nothing to word" />}
      subtitle={edit.by === undefined ? undefined : `The player's action: ${edit.by}`}
      actions={
        undo === null ? (
          <Badge tone="neutral" title="Only an edit on the latest reply can be undone from here.">
            Not undoable now
          </Badge>
        ) : (
          <Button size="sm" variant="secondary" icon="undo" disabled={props.busy} onClick={() => props.onUndo(undo)}>
            Undo
          </Button>
        )
      }
    />
  );
}

function Edits(props: GmSectionView) {
  const app = useApp();
  const { gm } = props.editor;
  const [busy, run] = useBusy();
  // Edits follows the chat's live view. The kept App reads the chat's state again whenever RPE says it changed (its `state` kind), the
  // hub dropped words on the way, or following began again (`play/source.ts`); each such read reads the edits again here, since an edit
  // of his (a time control above all) need not move what the GM's parts are otherwise loaded again on.
  const view = useView();
  const seen = useRef(view);
  useEffect(() => {
    if (seen.current === view) return;
    seen.current = view;
    void props.gm.reload();
  }, [view]);
  const undo = (edit: string) =>
    run(async () => {
      const said = await app.request({ type: "lre.chip", chatId: props.chat, chip: edit, choice: "undo" });
      if (said === null) return;
      await props.gm.reload();
      app.toast(said.said !== undefined && said.said !== "" ? said.said : said.applied ? "Took the edit back." : "Nothing was taken back.");
    });
  return (
    <div class="lre-stack" data-lre-gm-edits>
      <Section
        title="Your edits in force"
        aside={
          <Button size="sm" variant="ghost" icon="refresh" disabled={busy} onClick={() => void props.gm.reload()}>
            Refresh
          </Button>
        }
      >
        <span class="lre-field-help">What you changed in this chat, newest first. Undo takes one back and leaves what came after it as it is.</span>
        {gm.edits.length === 0 ? (
          <Empty icon="edit">No edit of yours is in force.</Empty>
        ) : (
          <ActionRows label="Your edits in force">
            {gm.edits.map((edit) => (
              <EditRow key={`${edit.messageId}:${edit.seq}:${edit.undo ?? ""}`} edit={edit} busy={busy || props.editor.busy} onUndo={undo} />
            ))}
          </ActionRows>
        )}
      </Section>
      <Section title="Writes held for a turn">
        <span class="lre-field-help">Changes made while a turn was under way. Each applies once what it waits on is done.</span>
        {gm.held.length === 0 ? (
          <p class="lre-gm-none">None.</p>
        ) : (
          <ActionRows label="Writes held for a turn">
            {gm.held.map((write) => (
              <ActionRow
                key={write.id}
                title={<Lines lines={write.lines} none={humanize(write.kind)} />}
                subtitle={[humanize(write.kind), write.by === undefined ? null : `the player's action: ${write.by}`, WAITS[write.waitsOn]].filter((part) => part !== null).join(" · ")}
                id={write.id}
              />
            ))}
          </ActionRows>
        )}
      </Section>
      <Section title="Writes refused">
        <span class="lre-field-help">Changes held during a reply that did not apply when it finished, with the reason.</span>
        {gm.refused.length === 0 ? (
          <p class="lre-gm-none">None.</p>
        ) : (
          <ActionRows label="Writes refused">
            {gm.refused.map((write) => (
              <ActionRow key={write.id} title={write.reason} subtitle="A write that did not apply" id={write.id} tone="warn" />
            ))}
          </ActionRows>
        )}
      </Section>
    </div>
  );
}

export const section: GmPageSection = {
  id: "edits",
  title: "Edits",
  order: 60,
  parts: ["edits", "held", "refused"],
  component: Edits,
};
