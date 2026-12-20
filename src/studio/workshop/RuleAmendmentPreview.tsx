// UX-SPEC §7.5 and API-SPEC ch. 7. Freeze the reviewed draft and head together through commit and Undo.
import { useState } from "preact/hooks";
import type { DisplayValue } from "../../blueprints/viewspec";
import { displayText } from "../components";
import type { Blueprint, BlueprintDraft, ChangeReceipt, EntityDiff, EvolutionCommit, EvolutionPreview, WorkshopForgeClient } from "./client";
import { ForgeError, type FaultActions } from "./BlueprintFaultCard";
import { words } from "./http";
import { useAction } from "./state";

function humanize(value: string, fallback: string) {
  const safe = words(value, "");
  if (!safe) return fallback;
  return safe.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_.-]+/g, " ")
    .trim().toLowerCase().replace(/^./, c => c.toUpperCase()) || fallback;
}
function fieldName(row: EntityDiff) {
  const label = row.fieldLabel?.trim();
  return label && !/_|[a-z][A-Z]/.test(label) ? words(label, "Value") : humanize(label || row.field, "Value");
}
const recordKey = (row: EntityDiff) => row.realityId ? row.realityId + ":" + row.entityId : row.entityId;

function shown(value: DisplayValue) {
  const display = displayText(value);
  if (/^\s*[[{]/.test(display)) return "Structured value";
  const clean = words(display, "");
  return clean || <details><summary>Technical IDs</summary><code>{display}</code></details>;
}
function editable(value: DisplayValue) {
  return typeof value !== "object" ? String(value) : value.kind === "exact" ? String(value.value) : value.prose;
}
function custom(value: DisplayValue, text: string): DisplayValue | undefined {
  if (!text.trim()) return;
  if (typeof value === "string") return text;
  if (typeof value === "object" && value.kind === "vague") return { ...value, prose: text };
  const amount = Number(text);
  if (!Number.isFinite(amount)) return;
  return typeof value === "number" ? amount : { ...value, value: amount };
}

type Edits = Map<string, Map<string, string>>;
export function DiffRows({ changes, edits, update, busy }: {
  changes: readonly EntityDiff[]; edits?: Edits; update?(next: Edits): void; busy?: boolean;
}) {
  if (!changes.length) return <div class="empty">No records would change.</div>;
  const groups = Map.groupBy(changes, recordKey);
  return <div class="forge-diffs" role="table" aria-label="Record changes">
    <div role="row" class="forge-diff-head">
      <strong role="columnheader">Record</strong><strong role="columnheader">Before</strong>
      <strong role="columnheader">After</strong>{edits && <strong role="columnheader">Your choice</strong>}
    </div>
    {Array.from(groups, ([id, rows]) => {
      const label = words(rows[0].label ?? "", humanize(rows[0].entityId, "Record"));
      const repeated = new Map<string, number>();
      for (const row of rows) repeated.set(row.field, (repeated.get(row.field) ?? 0) + 1);
      const override = edits?.get(id);
      return <div role="row" key={id}>
        <strong role="rowheader">{label}</strong>
        {(["before", "after"] as const).map(side => <div role="cell">
          <strong class="forge-side">{side === "before" ? "Before" : "After"}</strong>
          {rows.map(row => <div><small>
            {repeated.get(row.field)! > 1 && row.componentId && humanize(row.componentId, "Record") + " · "}
            {fieldName(row)}
          </small>{shown(row[side])}</div>)}
        </div>)}
        {edits && update && <div role="cell" class="stack">
          <select aria-label={"Value for " + label} disabled={busy} value={override ? "custom" : "keep"} onChange={e => {
            const next = new Map(edits);
            if (e.currentTarget.value === "custom") next.set(id, new Map(rows.map(row => [row.field, editable(row.after)])));
            else next.delete(id);
            update(next);
          }}>
            <option value="keep">Keep evolved value</option>
            <option value="custom">Custom override</option>
          </select>
          {override && rows.map(row => {
            const value = override.get(row.field)!;
            const numeric = typeof row.after === "number" || (typeof row.after === "object" && row.after.kind === "exact");
            const field = <label class="forge-field">{fieldName(row)}
              {typeof row.after === "object" && row.after.kind === "exact" && " · " + words(row.after.unit, "Units")}
              <input disabled={busy} required {...numeric ? { type: "number" as const, step: "any" } : { type: "text" as const }}
                value={value} aria-invalid={custom(row.after, value) === undefined} onInput={e =>
                  update(new Map(edits).set(id, new Map(override).set(row.field, e.currentTarget.value)))} />
            </label>;
            const original = editable(row.after);
            return words(original, "") === original ? field : <details><summary>Technical IDs</summary>{field}</details>;
          })}
        </div>}
      </div>;
    })}
  </div>;
}

export function RuleAmendmentPreview({ client, draft, preview, actions, onBack, onDone, onChange, installed }: {
  client: WorkshopForgeClient; draft: BlueprintDraft; preview: EvolutionPreview; actions: FaultActions;
  onBack(): void; onDone(removed: boolean): void; onChange(): void; installed?: Blueprint;
}) {
  const [edits, update] = useState<Edits>(new Map());
  const [receipt, setReceipt] = useState<ChangeReceipt>();
  const [undone, setUndone] = useState(false);
  const save = useAction();
  const overrides: EvolutionCommit["overrides"][number][] = [];
  const { headSeq, oldVersion, realityId } = preview;
  const installing = oldVersion === "unmounted";
  let valid = preview.blueprintId === draft.blueprintId && preview.newVersion === draft.semver &&
    Number.isSafeInteger(headSeq) && headSeq >= 0 && !!realityId && !!oldVersion;
  for (const row of preview.changes) {
    const text = edits.get(recordKey(row))?.get(row.field);
    if (text === undefined) continue;
    const value = custom(row.after, text);
    if (value === undefined) valid = false;
    else overrides.push({ entityId: recordKey(row), field: row.field, value });
  }
  return <section class="forge-amend stack" aria-label="Rule Amendment Preview">
    <h3>Rule Amendment Preview · v{words(preview.newVersion, "Next")}</h3>
    <div class="forge-lock">
      <strong>History locked</strong>
      <p>{installing ? "This rule starts with the current scene. Closed turns stay unchanged." :
        headSeq > 0 ? "Closed turns 1–" + headSeq.toLocaleString("en-US") + " stay frozen at v" +
        words(oldVersion, "Previous") + ". Only current records are updated." : "Only current records are updated. There are no closed turns."}</p>
    </div>
    {receipt ? <div class="forge-paper stack" role="status">
      <h4>{undone ? "Rule update undone" : "Change Receipt"}</h4>
      {!undone && <p>{words(receipt.wordedSummary, "The rule was updated.")}</p>}
      {!undone && installing && installed?.mounted && <strong data-tone="pos">
        {words(installed.title, "World rule")} · {installed.granularity === "off" ? "Off" : "Active"}
      </strong>}
      <div class="row">
        {!undone && <button class="primary" disabled={save.busy} onClick={() => save.run(async () => {
          await client.undoReceipt(receipt);
          setUndone(true);
          onChange();
        })}>{save.busy ? "Undoing…" : "Undo"}</button>}
        <button disabled={save.busy} onClick={() => onDone(installing && undone)}>Done</button>
      </div>
      <details><summary>Technical IDs</summary><code>{receipt.receiptId}</code></details>
    </div> : <>
      <DiffRows changes={preview.changes} edits={edits} update={update} busy={save.busy} />
      {!valid && <p role="alert">Check the version and fill in each custom value.</p>}
      <div class="row">
        <button class="primary" disabled={!valid || save.busy} onClick={() => save.run(async () => {
          const saved = await client.commitEvolution(preview.blueprintId,
            { draft, oldVersion, expectedHeadSeq: headSeq, realityId, overrides });
          setReceipt(saved);
          onChange();
        })}>{save.busy ? "Applying…" : "Apply Rule Update (Undoable)"}</button>
        <button disabled={save.busy} onClick={onBack}>Back to draft</button>
      </div>
    </>}
    <ForgeError error={save.error} actions={actions} />
  </section>;
}
