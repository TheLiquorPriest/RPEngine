// API-SPEC ch. 3 and 7. Page through turn notes and seed only explicitly selected, open entries.
import { useState } from "preact/hooks";
import type { FrictionSeed, WorkshopForgeClient } from "./client";
import { explain, words } from "./http";
import { PageButtons, ReadStatus, useAction, usePages, useRead } from "./state";

export function FrictionSeedPanel({ client, onDraft }: {
  client: WorkshopForgeClient; onDraft(seed: FrictionSeed): void;
}) {
  const pages = usePages();
  const notes = useRead(signal => client.listFriction(pages.cursor, signal), [client, pages.cursor]);
  const [selected, select] = useState<string[]>([]);
  const seed = useAction();
  const open = notes.data?.items.filter(note => !note.seededBlueprintDraftId);
  return <section class="stack">
    <h3>Friction notes</h3>
    <p>Choose moments where the rules fell short. Start a draft with those notes.</p>
    {!notes.data ? <ReadStatus {...notes} label="Friction notes" /> : <>
      {open?.length ? <fieldset disabled={seed.busy}>
        <legend>Open notes</legend>
        {open.map(note => <label class="forge-note" key={note.frictionId}>
          <input type="checkbox" checked={selected.includes(note.frictionId)} onChange={e => {
            const checked = e.currentTarget.checked;
            select(previous => checked ? [...previous, note.frictionId] : previous.filter(id => id !== note.frictionId));
          }} />
          <span><small>Turn {note.turnSeq.toLocaleString("en-US")} · {words(note.detailsJsonb.surface, "World rule")}</small>
            {words(note.summary, "Review the rule for this turn.")}</span>
        </label>)}
      </fieldset> : <div class="empty stack">
        <p>{pages.previous || notes.data.nextCursor ? "No open notes on this page." : "New notes from play will appear here."}</p>
        <button onClick={notes.refresh}>Refresh</button>
      </div>}
      <PageButtons {...pages} next={notes.data.nextCursor} />
    </>}
    {!!selected.length && <div class="row">
      <button class="primary" disabled={seed.busy} onClick={() => seed.run(async () => {
        const draft = await client.seedFromFriction(selected);
        if (draft.rule.blueprintId !== draft.draft.blueprintId) throw Error("Draft selection changed");
        select([]);
        notes.refresh();
        onDraft(draft);
      })}>{seed.busy ? "Preparing draft…" : "Seed Blueprint Fix From Friction"}</button>
      <small>{selected.length} selected</small>
      <button disabled={seed.busy} onClick={() => select([])}>Clear selection</button>
    </div>}
    {seed.error && <p role="alert">{explain(seed.error)}</p>}
  </section>;
}
