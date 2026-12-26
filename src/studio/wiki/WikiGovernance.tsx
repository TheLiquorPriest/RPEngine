// UX §7.4 and API §§2, 6. Review the branch and world revisions together.
// Nothing is pulled into play by default, including on a new page of changes.
import { useState } from "preact/hooks";
import { collectionPage, type CollectionPage, explain, words } from "../workshop/http";
import { PageButtons, ReadStatus, useAction, usePages, useRead } from "../workshop/state";
import { enc, query, type Lens } from "./reader";

interface Slice { article?: { title: string }; entity?: { canonical_name: string } }
interface Proposal { proposalId: string; turnSeq: number; expectedCanonRev: number; before: Slice; after: Slice }
interface Change { kind: "article" | "entity"; id: string; worldTitle: string; playedTitle?: string; overridden: boolean }
interface Preview { changes: Change[]; headSeq: number; canonRev: number }
const key = (c: Change) => c.kind + ":" + c.id;
const name = (s: Slice) => words(s?.article?.title ?? s?.entity?.canonical_name ?? "", "New entry");

export function WikiGovernance({ base, lens, refresh, retcons }: { base: string; lens: Lens; refresh(): void; retcons(): void }) {
  const [preview, show] = useState(false);
  const [pull, select] = useState(new Set<string>());
  const action = useAction();
  const pages = usePages();
  const proposals=usePages();
  const inbox = useRead(async signal => lens.full && collectionPage(await lens.get<CollectionPage<Proposal>>(
    base + "/canon-proposals"+query({status:"pending",cursor:proposals.cursor}),signal)), [base,lens.full,proposals.cursor]);
  const upgrade = useRead(async signal => lens.full && preview && lens.get<Preview>(
    base + "/world-upgrade-preview" + query({ cursor: pages.cursor, limit: 50 }), signal), [base, lens.full, preview, pages.cursor]);
  if (!lens.full) return null;
  const batch = upgrade.data;
  return <section class="stack wiki-card">
    <div class="row"><h3>Canon Proposals Inbox</h3><button onClick={retcons}>Review Retcons</button></div>
    {!inbox.data ? <ReadStatus {...inbox} label="Proposals" /> : !inbox.data.items.length ?
      <p>No branch changes awaiting approval.</p> : inbox.data.items.map(p => <article class="stack wiki-card">
        <strong>{name(p.before)} → {name(p.after)}</strong>
        <div class="row">Turn {p.turnSeq} · World canon
          {["Approve", "Reject"].map(label => <button disabled={action.busy} onClick={() =>
            void action.run(async () => {
              await lens.post(base + "/canon-proposals/" + enc(p.proposalId) + "/" + label.toLowerCase(),
                { expectedCanonRev: p.expectedCanonRev });
              inbox.refresh(); refresh();
            })}>{label}</button>)}
        </div>
      </article>)}
    {inbox.data && <PageButtons {...proposals} next={inbox.data.nextCursor}/>}
    <button aria-expanded={preview} onClick={() => show(!preview)}>World Upgrade Preview</button>
    {preview && (!batch ? <ReadStatus {...upgrade} label="World changes" /> : <>
      <p>{batch.changes.length ? "Keep the played version unless you select a world edit below." : "No further changes."}</p>
      {batch.changes.map(c => <label class="row">
        <input type="checkbox" checked={pull.has(key(c))} onChange={() => {
          const next = new Set(pull);
          if (!next.delete(key(c))) next.add(key(c));
          select(next);
        }} />
        {words(c.playedTitle ?? "", "New in world")} → {words(c.worldTitle, "World edit")}
        {c.overridden && <span class="pill" data-tone="warn">Changed in play</span>}
      </label>)}
      <PageButtons {...pages} move={cursor => { select(new Set()); pages.move(cursor); }}
        next={batch.changes.length === 50 ? key(batch.changes.at(-1)!) : null} />
      <button disabled={!pull.size || action.busy} onClick={() => void action.run(async () => {
        await lens.post(base + "/world-upgrade-apply", { expectedHeadSeq: batch.headSeq, expectedCanonRev: batch.canonRev,
          after: pages.cursor, choices: batch.changes.map(c => ({
            kind: c.kind, id: c.id, choice: pull.has(key(c)) ? "pull_world_edit" : "keep_played",
          })) });
        refresh();
      })}>Apply {pull.size} world edits</button>
    </>)}
    {action.error && <p role="alert">{explain(action.error)}</p>}
  </section>;
}
