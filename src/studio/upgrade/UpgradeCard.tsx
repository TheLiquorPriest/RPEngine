// UX-SPEC §§3.1, 9.15 and CORE-LOGIC-SPEC §13.1. Show the verified report
// independently from the owner's optional, post-upgrade work.
import { useState } from "preact/hooks";
import { explain, words } from "../workshop/http";
import { ReadStatus, useAction, useRead } from "../workshop/state";
import type { LorebookImport, MindUpgrade, UpgradeClient, UpgradeReport } from "./client";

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

type CardProps = { client: UpgradeClient; destinations?: { worldId: string; title: string }[] };
function Options({ client, report, destinations }: CardProps & { report: UpgradeReport }) {
  const [target, chooseWorld] = useState("");
  const worldId = destinations?.length === 1 ? destinations[0].worldId : target || undefined;
  const [books, choose] = useState(() => new Set(report.lorebooks.map(book => book.id)));
  const [remaining, setRemaining] = useState(report.lorebooks);
  const [imported, setImported] = useState<LorebookImport>();
  const [minds, setMinds] = useState<MindUpgrade>();
  const load = useAction(), upgrade = useAction();
  if (!report.lorebooks.length && !report.legacyMinds) return null;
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
            {destinations && destinations.length !== 1 && <label class="stack">Destination world
              <select required disabled={load.busy} value={target} onChange={e => chooseWorld(e.currentTarget.value)}>
                <option value="" disabled>Choose a world</option>
                {destinations.map(w => <option value={w.worldId}>{words(w.title, "Untitled world")}</option>)}
              </select>
            </label>}
            <button disabled={load.busy || !books.size || (!!destinations && !worldId)} onClick={() => load.run(async () => {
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
      {report.legacyMinds > 0 && <section class="stack">
        <h4>Cast memories</h4>
        {minds ? <p role="status" data-tone="pos">Cast members upgraded · {count(minds.upgradedCast)}</p> :
          <>
            <p>Organize the memories carried over for {count(report.legacyMinds)} cast {report.legacyMinds === 1 ? "member" : "members"}.</p>
            <button disabled={upgrade.busy} onClick={() => upgrade.run(async () =>
              setMinds(await client.crystallizeMinds()))}>
              {upgrade.busy ? "Updating memories…" : "Crystallize Legacy Minds"}
            </button>
            {upgrade.error && <p role="alert">{explain(upgrade.error)}</p>}
          </>}
      </section>}
    </div>
  </section>;
}

export function UpgradeCard({ client, destinations }: CardProps) {
  const report = useRead(signal => client.getReport(signal), [client]);
  return <article class="upgrade-card stack" aria-label="Upgrade report">
    <small class="eyebrow">Upgrade &amp; Migration</small>
    <h2>Your move from 4.1.1</h2>
    {report.data ? <>
      <p class="upgrade-reassurance">Your previous 4.1.1 database remains untouched on disk.</p>
      <Verification report={report.data} />
      <Options client={client} report={report.data} destinations={destinations} />
    </> : <ReadStatus {...report} label="Upgrade report" />}
  </article>;
}
