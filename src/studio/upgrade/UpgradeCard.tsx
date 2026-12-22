// UX-SPEC §§3.1, 9.10 and CORE-LOGIC-SPEC §13.1. Show the verified report
// independently from the owner's optional, post-upgrade work.
import { useState } from "preact/hooks";
import { collectionPage,type CollectionPage, explain, words } from "../workshop/http";
import { ReadStatus, useAction, useRead } from "../workshop/state";
import { branch, Checks, PageButtons, query, Search, StoryPicker, WorldPicker, storyHome, useGet, usePages, type Story, type StudioClient } from "../system/controls";
import type { Book, Tier, LorebookImport, UpgradeClient, UpgradeReport } from "./client";

const metrics = [
  ["worlds", "Worlds"], ["branches", "Branches"], ["turns", "Turns"],
  ["castMinds", "Cast Minds"], ["floorPlans", "Floor Plans"], ["financialAccounts", "Financial Accounts"],
] as const;
const count = (n: number) => n.toLocaleString("en-US");
const tableNames = new Map([
  ["world", "Worlds"], ["branch", "Branches"], ["turn", "Turns"], ["blueprint_component", "Blueprint records"],
  ["cast_binding", "Cast links"], ["character_doc", "Character notes"], ["character", "Characters"],
  ["change", "Changes"], ["chat", "Chats"], ["migration_put", "Import history"],
  ["store_proj_cast", "Cast records"], ["store_proj_entity", "People and items"], ["store_proj_mark", "Scene markers"],
  ["store_proj_relation", "Connections"], ["store_proj_story", "Story records"], ["store_proj_turn", "Turn records"],
  ["world_part", "World files"], ["world_opening", "Opening scenes"], ["reality", "Realities"],
  ["branch_snapshot", "Branch snapshots"], ["kernel_receipt", "Change receipts"], ["entity_rev", "Record versions"],
  ["kernel_head_ptr", "Current records"], ["entity_relation", "Relationships"], ["place_floor_plan", "Floor plans"],
  ["portal", "Passages"], ["chronicle_turn", "Story turns"], ["chronicle_take", "Alternate takes"],
  ["chronicle_beat", "Story beats"], ["cast_tier1_slot", "Immediate concerns"], ["cast_tier3_self", "Character identities"],
  ["cast_private_desk", "Private notes"], ["cast_sensory_inbox", "Observations"], ["blueprint_mount", "Installed rules"],
  ["media_asset", "Media files"], ["media_binding", "Media links"],
  ["cast_tier2_memory", "Cast memories"], ["floor_plan", "Floor plans"], ["financial_account", "Financial accounts"],
]);

function download(report: UpgradeReport) {
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = "migration-checksum-report.json";
    document.body.appendChild(link);
    try {
      link.click();
    } finally {
      link.remove();
    }
  } finally {
    URL.revokeObjectURL(url);
  }
}

function Verification({ report }: { report: UpgradeReport }) {
  const [failed, warn] = useState(false);
  const [all, expand] = useState(false);
  const { tables, centDrift } = report;
  const verified = (t: typeof tables[number]) => t.verified && t.sourceCount === t.targetCount;
  const passed = tables.filter(verified).length;
  const clean = tables.length > 0 && passed === tables.length;
  return <>
    <dl class="upgrade-metrics">
      {metrics.map(([key, label]) => <div><dt>{label}</dt><dd>{count(report[key])}</dd></div>)}
    </dl>
    <div class="row">
      {centDrift === 0 ? <strong class="pill" data-tone="pos">$0.00 drift verified</strong> :
        <strong class="pill" data-tone="warn">Balance mismatch · {count(centDrift)} cents</strong>}
      <span data-tone={clean ? "pos" : "warn"}>{clean ? "All tables verified" :
        "Check the report before continuing"}</span>
    </div>
    <div class="stack upgrade-verification">
      <details>
        <summary>Table verification · {passed} of {tables.length} passed</summary>
        {tables.length ? <ol class="upgrade-tables">{(all || !clean ? tables : tables.slice(0, 3)).map((table, i) => {
          const key = table.table.replace(/^(?:pg_v4\.|rpe_(v5\.)?(rpe_)?)/, "");
          const name = tableNames.get(key) ?? words(key.replaceAll("_", " "), "Table " + (i + 1));
          return <li key={table.table}>
            <div><strong>{name[0].toUpperCase() + name.slice(1)}</strong>
              <small>Original {count(table.sourceCount)} · Copied {count(table.targetCount)}</small></div>
            {verified(table) ? <strong data-tone="pos">Verified</strong> : <strong data-tone="warn">Check required</strong>}
          </li>;
        })}</ol> : <p class="empty">No table checks were recorded. Review the downloaded report.</p>}
        {clean && tables.length > 3 && <button class="ghost" aria-expanded={all} onClick={() => expand(!all)}>
          {all ? "Show fewer tables" : "Show all " + tables.length + " tables"}
        </button>}
        <details>
          <summary>Technical IDs</summary>
          {tables.map(table => <p><code>{table.table} · SHA-256 {table.sha256}</code></p>)}
        </details>
      </details>
      <div class="row">
        <button onClick={() => {
          try {
            download(report);
            warn(false);
          } catch {
            warn(true);
          }
        }}>Download Checksum Report</button>
        {failed && <p role="alert">The download couldn’t start. Check your browser’s download settings.</p>}
      </div>
    </div>
  </>;
}

type CardProps = { client: UpgradeClient; story?:Story; transport?:StudioClient; destinations?: { worldId: string; title: string }[] };
function Options({ client, report, destinations, transport }: CardProps & { report: UpgradeReport }) {
  const [target, chooseWorld] = useState("");
  const worldId = destinations?.length === 1 ? destinations[0].worldId : target || undefined;
  const [books, choose] = useState(() => new Set(report.lorebooks.map(book => book.id)));
  const [remaining, setRemaining] = useState(report.lorebooks);
  const [imported, setImported] = useState<LorebookImport>();
  const load = useAction();
  if (!report.lorebooks.length) return null;
  return <section class="stack upgrade-options">
    <h3>Optional next steps</h3>
    <div>
      {!!report.lorebooks.length && <section class="stack">
        <h4>World books</h4>
        {imported ? <p role="status" data-tone="pos">Collections imported · {count(imported.importedCollections)}<br />
          Secret blocks converted · {count(imported.convertedSecretBlocks)}</p> : null}
        {remaining.length > 0 &&
          <>
            <p>Copy attached books into Wiki collections. The originals stay in place.</p>
            <details>
              <summary>Choose books · {books.size} selected</summary>
              <fieldset disabled={load.busy}>
                <legend>Attached world books</legend>
                {remaining.map(book => <label key={book.id} class="row">
                  <input type="checkbox" checked={books.has(book.id)} onChange={e => {
                    const checked = e.currentTarget.checked;
                    choose(previous => {
                      const next = new Set(previous);
                      if (checked) next.add(book.id);
                      else next.delete(book.id);
                      return next;
                    });
                  }} />
                  {words(book.title, "Attached world book")}
                </label>)}
              </fieldset>
            </details>
            {transport && !destinations && <WorldPicker client={transport} value={target} choose={chooseWorld}/>}
            {destinations && destinations.length !== 1 && <label class="stack">Destination world
              <select required disabled={load.busy} value={target} onChange={e => chooseWorld(e.currentTarget.value)}>
                <option value="" disabled>Choose a world</option>
                {destinations.map(w => <option value={w.worldId}>{words(w.title, "Untitled world")}</option>)}
              </select>
            </label>}
            <button disabled={load.busy || !books.size || ((!!transport || !!destinations) && !worldId)} onClick={() => load.run(async () => {
              const result = await client.importLorebooks([...books], worldId);
              setImported({
                importedCollections: (imported?.importedCollections ?? 0) + result.importedCollections,
                convertedSecretBlocks: (imported?.convertedSecretBlocks ?? 0) + result.convertedSecretBlocks,
              });
              setRemaining(remaining.filter(book => !books.has(book.id)));
              choose(new Set());
            })}>
              {load.busy ? "Importing…" : "Import World Books into Living Wiki"}
            </button>
            {load.error && <p role="alert">{explain(load.error)}</p>}
          </>}
      </section>}
    </div>
  </section>;
}

// UX §9.10. No classification is persisted until the owner submits the marked
// books. When the report predates the checklist, never preselect a collection.
const tiers = [["objective_truth","T1 · Objective Truth"],["meta_secret","T2 · Behind the Curtain"],
  ["shared_belief","T3 · Shared Belief"]] as const;
function Books({ books,client,transport,story,expectedHeadSeq,unclassified }: {
  books:readonly Book[];client:UpgradeClient;transport?:StudioClient;story:Story;expectedHeadSeq?:number;unclassified:boolean;
}) {
  const [selected,select] = useState(() => new Set(unclassified ? books.map(b => b.collectionId) : []));
  const [edits,set] = useState<Record<string,Tier>>({});
  const [search,find] = useState("");
  const [saved,record] = useState(new Set<string>());
  const [head,pin] = useState(expectedHeadSeq);
  const save = useAction();
  const remaining = books.filter(book => !saved.has(book.collectionId));
  const visible = remaining.filter(b => b.title.toLowerCase().includes(search.trim().toLowerCase()));
  function assign(ids: string[],tier: Tier) {
    select(new Set([...selected,...ids]));
    set({ ...edits, ...Object.fromEntries(ids.map(key => [key,tier])) });
  }
  const assignments = remaining.filter(b => selected.has(b.collectionId)).map(book =>
    ({ collectionId:book.collectionId,epistemicTier:edits[book.collectionId] ?? book.epistemicTier ?? "meta_secret" as Tier }));
  return <section class="stack">
    <h3>World Book Tier Checklist · {remaining.length} remaining</h3>
    <p>{unclassified ?
      "Showing active World Books attached to this story. Unclassified books stay Behind the Curtain—active for the Narrator and GM, hidden from players—until you move them to Objective Truth or Shared Belief. Unattached books from other chats stay disabled in Wiki Collections." :
      "Select the books to review. Unselected collections keep their current access."}</p>
    {saved.size > 0 && <p role="status">Saved access for {saved.size} books.</p>}
    {remaining.length > 0 && <fieldset class="stack" disabled={save.busy}>
      <legend>Choose which books to update</legend>
      <Search label="Search books" value={search} change={find} />
      <div class="row">
        <button onClick={() => select(new Set(visible.map(book => book.collectionId)))}>Select visible</button>
        <button onClick={() => select(new Set())}>Clear selection</button>
      </div>
      {selected.size > 0 && <div class="row"><strong>Set {selected.size} selected</strong>
        {tiers.map(([tier,label]) => <button onClick={() => assign([...selected],tier)}>{label}</button>)}
      </div>}
      <div class="upgrade-books">
        {/* Reserve the mobile three-column grid for the tier buttons. Checks also renders a row. */}
        <style>{`
          .upgrade-book > .row:first-child, .upgrade-book label.row { display: flex; width: auto; }
          .upgrade-book label.row { flex-wrap: nowrap; }
          .upgrade-book .pill { color: var(--fg-muted); }
        `}</style>
        {visible.map(book => {
          const key = book.collectionId;
          const value = edits[key] ?? book.epistemicTier ?? "meta_secret";
          return <div class="upgrade-book" key={key}>
            <div class="row">
              <Checks label={words(book.title,"World book")} selected={selected.has(key)} change={on => {
                const next = new Set(selected);
                if (on) next.add(key); else next.delete(key);
                select(next);
              }} />
              {book.enabled === false && <span class="pill">Off in this branch</span>}
            </div>
            <div class="row" role="group" aria-label={words(book.title,"Book access")}>{tiers.map(([tier,label]) =>
              <button aria-pressed={value === tier} onClick={() => assign([key],tier)}>{label}</button>)}</div>
          </div>;
        })}
        {!visible.length && <small>No titles match.</small>}
      </div>
      <button disabled={!assignments.length || save.busy} class="primary" onClick={() => void save.run(async () => {
        const request = { ...story,assignments,expectedHeadSeq:head };
        const result = client.triageBooks ? await client.triageBooks(request) : await transport!.write("/upgrade/triage-books",request);
        pin(result && typeof result === "object" && "headSeq" in result && typeof result.headSeq === "number" ? result.headSeq : undefined);
        record(new Set([...saved,...selected]));
        select(new Set());
      })}>Save tiers for {assignments.length} books</button>
      {save.error && <p role="alert">{explain(save.error)}</p>}
    </fieldset>}
  </section>;
}
function Collections({ client,story,transport }: { client:UpgradeClient;story:Story;transport:StudioClient }) {
  const pages = usePages();
  const read = useGet<CollectionPage<Book>>(transport,branch(story) + "/wiki/collections" + query({limit:50,cursor:pages.cursor}));
  if (!read.data) return <ReadStatus {...read} label="Wiki collections" />;
  const {items,nextCursor}=collectionPage(read.data);
  return <>
    <Books key={pages.cursor ?? "first"} {...{client,transport,story}} books={items} unclassified={false} />
    <PageButtons {...pages} next={nextCursor} />
  </>;
}

function Wayfinding({client,report,story:provided,transport=client.transport}: CardProps & { report:UpgradeReport }) {
  const [chosen,choose] = useState<Story>();
  const [browse,show] = useState(false);
  const scope = report.worldId && report.branchId ? { worldId:report.worldId,branchId:report.branchId } : undefined;
  const story = provided ?? scope ?? chosen;
  const match = !scope || scope.worldId === story?.worldId && scope.branchId === story?.branchId;
  const base = storyHome(story);
  const counts = match ? report.counts : undefined;
  const total = (n:number|undefined) => n == null ? "" : count(n) + " ";
  const books = match ? report.unclassifiedBooks : undefined;
  return <section class="stack">
    <h3>Story Desk &amp; Archive Map</h3>
    {!provided && !scope && transport && <StoryPicker client={transport} story={story} choose={choose} />}
    {story ? <>
      <nav class="stack" aria-label="Upgrade destinations">
        <a href={base + "/world/wiki?tab=retcons"}>{total(counts?.canon)}Canon &amp; {total(counts?.retcons)}Retcons → Open in Wiki ↗</a>
        <a href={base + "/workshop/craft"}>{total(counts?.tableBoundaries)}Table Boundaries → Open in Story Craft &amp; Pact ↗</a>
        <a href={base + "/stage/desk"}>{total(counts?.unconfirmedMentions)}Unconfirmed Mentions → Open in GM Triage ↗</a>
        <a href={base + "/workshop/guidance/archive"}>{total(counts?.importedReferences)}Archived presets and writing tools → Browse Imported Reference ↗</a>
        <a href={base + "/world/cast"}>Review your persona in Visible Identity. Move hidden history into Private Backstory ↗</a>
        <a href={base + "/workshop/import/crystallize"}>Review cast memories and preview the cost ↗</a>
      </nav>
      {!!counts?.inactiveLegacyScripts && <details>
        <summary>{count(counts.inactiveLegacyScripts)} inactive legacy scripts need simplification if you ever re-enable them</summary>
        <a href={base + "/workshop/directing/styles"}>Review display styles ↗</a>
      </details>}
      {books && (client.triageBooks || transport) ?
        <Books key={base} {...{client,transport,story,books}} expectedHeadSeq={report.headSeq} unclassified /> :
        transport && <details open={browse} onToggle={e => show(e.currentTarget.open)}>
          <summary>Review World Book tiers</summary>
          {browse && <Collections key={base} {...{client,story,transport}} />}
        </details>}
    </> : <a href="#/worlds">Choose a world to review the upgrade ↗</a>}
  </section>;
}

export function UpgradeCard(props: CardProps) {
  const { client } = props;
  const report = useRead(signal => client.getReport(signal), [client]);
  const data = report.data;
  return <article class="upgrade-card stack" aria-label="Upgrade report">
    <small class="eyebrow">Upgrade Wayfinding Card</small>
    <h2>Your move from 4.1.1</h2>
    {data ? <>
      <p class="upgrade-reassurance" data-tone={data.sourceUntouched === false ? "warn" : undefined}>
        {data.sourceUntouched === true ? "Original database intact · 0 destructive overwrites" :
          data.sourceUntouched === false ? "The original changed during the upgrade. Review the report." : "Review the original and copied counts below."}
      </p>
      <p data-tone={data.backupVerified === true ? "pos" : "warn"}>{data.backupVerified === true ?
        "Pre-upgrade .rpe-backup checksum verified" : "Pre-upgrade .rpe-backup checksum unconfirmed. Verify your backup in Storage."}</p>
      <Verification report={data} />
      <Options {...props} report={data} />
      <Wayfinding {...props} report={data} />
    </> : <ReadStatus {...report} label="Upgrade report" />}
  </article>;
}
