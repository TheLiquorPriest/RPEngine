// UX-SPEC §§4.2–4.3, 7.5. The editor never evaluates source. Bind only validated panels
// and run every interactive preview as a trial, even when the view calls it a save.
import { useEffect, useMemo, useState } from "preact/hooks";
import {
  validateViewSpec, VIEW_SPEC_HOST_SLOTS, type Action, type Args, type HostSlot, type ViewSpecDocument,
} from "../../blueprints/viewspec";
import { ViewSpecRenderer, type Receipt, type ViewHost } from "../components";
import { auditHumanCopy } from "../tokens";
import type { Blueprint, BlueprintDraft, EvolutionPreview, ForgeHost, WorkshopForgeClient } from "./client";
import { ForgeError, type FaultActions } from "./BlueprintFaultCard";
import { DryRunSandbox } from "./DryRunSandbox";
import { PageButtons, ReadStatus, useAction, usePages, useRead, useRevision } from "./state";
import { budgetFault, words } from "./http";

const slots: Record<HostSlot, string> = {
  "play.pov.folio": "POV Folio", "cast.dossier.tab": "Cast dossier", "wiki.entity.infobox": "Wiki infobox",
  "world.atlas.lens": "World Atlas", "gm.desk.panel": "GM Desk", "timeline.receipt.card": "Timeline receipt",
};
function PanelPicker({ slot, select, choices }: {
  slot: HostSlot; select(slot: HostSlot): void; choices: readonly HostSlot[];
}) {
  return <label class="forge-panel-picker">Preview in
    <select value={slot} onChange={e => select(e.currentTarget.value as HostSlot)}>
      {choices.map(s => <option value={s}>{slots[s]}</option>)}
    </select>
  </label>;
}

// The mount validator checks primary labels. Also reject internal strings in prose,
// display values, user-selectable options and nested ledger cells before showing a preview.
const internal = /^(id|key|verb|audience|inputSchemaRef|previewMode|hostSlot|primaryColumn|secondaryColumn|metricKey|from|to|args|pagination|.*Id|.*Ref)$/;
function readable(value: unknown, key = ""): boolean {
  if (typeof value === "string") return !auditHumanCopy(value).length && !/\b[a-f0-9]{64}\b/i.test(value);
  if (!value || typeof value !== "object") return true;
  return Object.entries(value).every(([k, v]) =>
    (key !== "cells" && key !== "metrics" && internal.test(k)) || readable(v, k));
}

type Common = { client: WorkshopForgeClient; rule: Blueprint; host: ForgeHost; actions: FaultActions };
function PanelPreview({ client, rule, host, actions, document, slot, draft }: Common & {
  document: ViewSpecDocument; slot: HostSlot; draft?: BlueprintDraft;
}) {
  const [trial, show] = useState<Receipt>();
  const [error, fail] = useState<unknown>();
  const controller = useMemo(() => new AbortController(), []);
  useEffect(() => () => controller.abort(), [controller]);
  const scope = useMemo(() => ({
    hostSlot: slot, verbAudience: (name: string) => rule.verbs.find(item => item.verb === name)?.audience,
  }), [slot, rule.verbs]);
  const preview = useMemo<ViewHost>(() => {
    async function run(action: Action, args: Args, signal = controller.signal) {
      fail(undefined);
      show(undefined);
      try {
        if (draft) {
          const result = await client.runSandbox(rule.blueprintId, {
            draft, ticks: 1, clockAdvanceMs: 0, invocations: [{ tick: 1, verb: action.verb, args }],
          }, signal);
          return words(result.outcomes.map(item => item.summary).join(" "), "The test finished. Run a simulation to review the records.");
        }
        const result = await client.invokeVerb(rule.blueprintId, action.verb, { args, dryRun: true }, signal);
        if (!("wordedPreview" in result)) throw Error("Expected a trial");
        return words(result.wordedPreview, "Review this action in the sandbox.");
      } catch (e) {
        if (!signal?.aborted) fail(e);
        throw e;
      }
    }
    return {
      openEntity: id => host.openEntity(id), openReceipt: id => host.openReceipt(id),
      page: cursor => host.page(cursor), illustration: id => host.illustration(id),
      moveToken: (id, parcel, x, y) => host.moveToken(id, parcel, x, y),
      preview: run, showReceipt: show,
      async commit(action, args) {
        const summary = await run(action, args);
        return { summary, undoLabel: "Dismiss preview", async undo() { show(undefined); } };
      },
    };
  }, [client, host, rule.blueprintId, draft, controller]);
  if (!readable(document)) return <p role="alert">Use plain words for panel text and values. Keep identifiers in reference fields.</p>;
  return <section class="stack">
    <small data-tone="info">Preview only · Actions here leave the story unchanged.</small>
    <ViewSpecRenderer document={document} host={preview} scope={scope} />
    {trial && <div class="forge-paper stack" role="status">
      <strong>Action preview</strong><p>{trial.summary}</p>
      <button onClick={trial.undo}>{trial.undoLabel}</button>
    </div>}
    <ForgeError error={error} actions={actions} />
  </section>;
}

function MountedSlot(props: Common & { slot: HostSlot }) {
  const { rule, client, slot } = props;
  const pages = usePages();
  const read = useRead(signal => client.getViewSpecs(slot, pages.cursor, signal), [client, slot, pages.cursor, rule]);
  if (!read.data) return <ReadStatus {...read} label="Panel preview" />;
  const found = read.data.items.filter(item => item.blueprintId === rule.blueprintId);
  return <>
    {found.length ? found.map(({ viewSpec }, i) =>
      <PanelPreview key={String(pages.cursor) + i} {...props} document={viewSpec} />) :
      <p class="empty">No matching records in this view. Choose another panel or check which details this rule tracks.</p>}
    <PageButtons {...pages} next={read.data.nextCursor} />
  </>;
}
export function MountedView(props: Common) {
  const choices = props.rule.viewSpecs.map(doc => doc.hostSlot);
  const [slot, select] = useState(choices[0]);
  if (!props.rule.mounted || props.rule.granularity === "off") {
    return <p class="empty">Choose a tracking level under How this rule works to see it in play.</p>;
  }
  if (!choices.length) return <p class="empty">This rule has no panels. Add one in View Blueprint Code.</p>;
  const active = choices.includes(slot) ? slot : choices[0];
  return <section class="stack">
    <PanelPicker slot={active} select={select} choices={choices} />
    <MountedSlot {...props} key={active} slot={active} />
  </section>;
}

type Panels = Partial<Record<HostSlot, string>>;
export function beginDraft(draft: BlueprintDraft) {
  const panels: Panels = {};
  for (const view of draft.viewSpecs) panels[view.hostSlot] = JSON.stringify(view, null, 2);
  return { source: draft.source, semver: draft.semver, panels,
    description: draft.description, slot: draft.viewSpecs[0]?.hostSlot ?? VIEW_SPEC_HOST_SLOTS[0] };
}
type Editor = ReturnType<typeof beginDraft>;

function checkPanels(panels: Panels, verbs: Blueprint["verbs"]) {
  const viewSpecs: ViewSpecDocument[] = [];
  const errors: string[] = [];
  for (const slot of VIEW_SPEC_HOST_SLOTS) {
    const text = panels[slot];
    if (text === undefined) continue;
    try {
      const result = validateViewSpec(JSON.parse(text), {
        hostSlot: slot, verbAudience: name => verbs.find(item => item.verb === name)?.audience,
      });
      if (!result.ok) errors.push(...result.errors.map(message => slots[slot] + " · " + message));
      else if (!readable(result.value)) errors.push(slots[slot] + " · Use readable words for panel text and values.");
      else viewSpecs.push(result.value);
    } catch {
      errors.push(slots[slot] + " · Check the JSON for missing quotes, commas or brackets.");
    }
  }
  return { viewSpecs, errors };
}

function Compile({ client, rule, actions, draft, review }: Common & {
  draft: BlueprintDraft; review(result: EvolutionPreview): void;
}) {
  const read = useRead(signal => client.validateBlueprint(draft, signal), [client, draft], 320);
  const controller = useMemo(() => new AbortController(), [client, draft]);
  useEffect(() => () => controller.abort(), [controller]);
  const amend = useAction();
  const result = read.data;
  if (budgetFault(read.error)) return <ForgeError error={read.error} actions={actions} />;
  if (!result) return <ReadStatus {...read} label="Code check" />;
  const passed = result.compiled && !result.errors.length;
  return <div class="stack">
    <div class="row" aria-live="polite">
      <span class="pill" data-tone={result.compiled ? "pos" : "warn"}>
        {result.compiled ? "QuickJS compiled" : "Check the QuickJS source"}
      </span>
      {result.errors.map(message => <span class="pill" data-tone="warn">{words(message, "Check the rule and its panel settings.")}</span>)}
    </div>
    {passed && <>
      {rule.semver === draft.semver ? <small>Give the draft a new version to review changes.</small> :
        <div class="row"><button class="primary" disabled={amend.busy} onClick={() => amend.run(async () => {
          const result = await client.previewEvolution(rule.blueprintId, draft, controller.signal);
          if (!controller.signal.aborted) review(result);
        })}>{amend.busy ? "Comparing records…" : "Preview Rule Update"}</button></div>}
      <details><summary>Test this draft</summary>
        <DryRunSandbox client={client} rule={rule} draft={draft} actions={actions} />
      </details>
    </>}
    <ForgeError error={amend.error} actions={actions} />
  </div>;
}

export function BlueprintWorkbench(props: Common & {
  editor: Editor; edit(next: Editor): void; onReview(draft: BlueprintDraft, result: EvolutionPreview): void;
}) {
  const { rule, editor, edit, onReview } = props;
  const { slot, panels, source, semver, description } = editor;
  const checked = useMemo(() => checkPanels(panels, rule.verbs), [panels, rule.verbs]);
  const draft = useMemo<BlueprintDraft>(() => ({
    source, semver, description, blueprintId: rule.blueprintId, viewSpecs: checked.viewSpecs,
  }), [source, semver, description, rule.blueprintId, checked]);
  const view = checked.viewSpecs.find(doc => doc.hostSlot === slot);
  const revision = useRevision(draft);
  const ready = !checked.errors.length && !!source.trim() && !!semver.trim();
  function changePanel(text: string) {
    edit({ ...editor, panels: { ...panels, [slot]: text } });
  }
  return <section class="stack" aria-label="Blueprint Workbench">
    <div class="forge-pair">
      <label class="forge-field">Draft version<input value={semver} required onInput={e => edit({ ...editor, semver: e.currentTarget.value })} /></label>
      <PanelPicker slot={slot} select={next => edit({ ...editor, slot: next })} choices={VIEW_SPEC_HOST_SLOTS} />
    </div>
    {description && <p class="forge-summary">{words(description, "Review the proposed change in the draft.")}</p>}
    <details class="forge-code">
      <summary>Technical IDs</summary>
      <div class="forge-pair">
        <label class="forge-field">QuickJS source<textarea rows={12} spellcheck={false} value={source} required
          onInput={e => edit({ ...editor, source: e.currentTarget.value })} /></label>
        <label class="forge-field">ViewSpec JSON · {slots[slot]}
          <textarea rows={12} spellcheck={false} value={panels[slot] ?? ""} onInput={e => changePanel(e.currentTarget.value)} />
        </label>
      </div>
      <code>{rule.blueprintId} · {slot}</code>
    </details>
    <small>Edit the source and panel layout under Technical IDs. Checks run as you type.</small>
    <div class="row" role="status">
      {checked.errors.length ? checked.errors.map(error => <span class="pill" data-tone="warn">{error}</span>)
        : <span class="pill" data-tone="pos">{checked.viewSpecs.length ? "Panel checks passed" : "No panels defined"}</span>}
      {(!source.trim() || !semver.trim()) && <span class="pill" data-tone="warn">Enter the rule source and version.</span>}
    </div>
    {ready && <Compile key={revision} {...props} draft={draft} review={result => onReview(draft, result)} />}
    {view ? <PanelPreview key={slot + revision} {...props} slot={slot} document={view} draft={draft} /> :
      panels[slot] === undefined && <div class="empty stack">
        <p>No layout for {slots[slot]} yet. Choose an existing panel to try its layout here.</p>
        <div class="row">{checked.viewSpecs.map(doc => <button onClick={() => changePanel(JSON.stringify({ ...doc, hostSlot: slot }, null, 2))}>
          Copy {slots[doc.hostSlot]}</button>)}</div>
      </div>}
  </section>;
}
