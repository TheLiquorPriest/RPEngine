// UX-SPEC §§4.2–4.3, 7.5. The editor never evaluates source. Bind only validated panels
// and run every interactive preview as a trial, even when the view calls it a save.
import { useEffect, useMemo, useState } from "preact/hooks";
import {
  HOST_SLOT_ALLOWED_AUDIENCES, validateViewSpec, VIEW_SPEC_HOST_SLOTS, type Action, type Args, type HostSlot, type ViewSpecDocument,
} from "../../blueprints/viewspec";
import { ViewSpecRenderer, type Receipt, type ViewHost } from "../components";
import type { Blueprint, BlueprintDraft, EvolutionPreview, ForgeHost, WorkshopForgeClient } from "./client";
import { ForgeError, type FaultActions } from "./BlueprintFaultCard";
import { DryRunSandbox } from "./DryRunSandbox";
import { PageButtons, ReadStatus, useAction, usePages, useRead, useRevision } from "./state";
import { budgetFault, words } from "./http";

const slots: Record<HostSlot, string> = {
  "play.pov.folio": "Play Folio", "cast.dossier.tab": "Cast Dossier", "wiki.entity.infobox": "Wiki Infobox",
  "world.atlas.lens": "World Atlas", "gm.desk.panel": "GM Desk", "timeline.receipt.card": "Timeline Receipt",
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
  if (typeof value === "string") return words(value, "") === value;
  if (!value || typeof value !== "object") return true;
  return Object.entries(value).every(([k, v]) =>
    (key !== "cells" && key !== "metrics" && internal.test(k)) || readable(v, k));
}

// Enum choices carry the wire values themselves. Give the renderer readable
// choices without changing the stored layout or the arguments sent back.
function panelChoices(document: ViewSpecDocument) {
  const display = structuredClone(document);
  const raw = new Map<string, string>();
  function visit(value: unknown) {
    if (!value || typeof value !== "object") return;
    if ("type" in value && value.type === "VerbForm" && "fields" in value && Array.isArray(value.fields)) {
      const form = value as Extract<Action, { type: "VerbForm" }>;
      for (const field of form.fields) {
        if (field.kind !== "enum") continue;
        field.options = field.options.map(option => {
          const label = words(option, "");
          if (!label) throw Error("Invalid option");
          const key = JSON.stringify([form.verb, form.inputSchemaRef, field.key, label]);
          if (raw.has(key) && raw.get(key) !== option) throw Error("Ambiguous option");
          raw.set(key, option);
          if (form.defaults?.[field.key] === option) form.defaults[field.key] = label;
          return label;
        });
      }
    }
    for (const entry of Object.values(value)) visit(entry);
  }
  try { visit(display); } catch { return; }
  return {
    display,
    inputs(action: Action, values: Args): Args {
      if (action.type !== "VerbForm") return values;
      const args = { ...values };
      for (const field of action.fields) if (field.kind === "enum") {
        const key = JSON.stringify([action.verb, action.inputSchemaRef, field.key, values[field.key]]);
        args[field.key] = raw.get(key) ?? values[field.key];
      }
      return args;
    },
  };
}

// The API returns bare names on cards and accepts them on invocation. Only
// remove this rule's namespace so another rule can't borrow its audience.
function bare(rule: Blueprint, verb: string) {
  const prefix = "bp." + rule.blueprintId + ".";
  return verb.startsWith(prefix) ? verb.slice(prefix.length) : verb;
}
function ownerScope(rule: Blueprint, hostSlot: HostSlot) {
  return {
    hostSlot, audiences: HOST_SLOT_ALLOWED_AUDIENCES[hostSlot],
    verbAudience: (name: string) => rule.verbs.find(item => bare(rule, item.verb) === bare(rule, name))?.audience,
  };
}

type Common = { client: WorkshopForgeClient; rule: Blueprint; host: ForgeHost; actions: FaultActions };
function PanelPreview({ client, rule, host, actions, document, slot, draft, move }: Common & {
  document: ViewSpecDocument; slot: HostSlot; draft?: BlueprintDraft; move(cursor: string): void;
}) {
  const [trial, show] = useState<Receipt>();
  const [error, fail] = useState<unknown>();
  const controller = useMemo(() => new AbortController(), []);
  useEffect(() => () => controller.abort(), [controller]);
  const scope = useMemo(() => ownerScope(rule, slot), [slot, rule]);
  const choices = useMemo(() => panelChoices(document), [document]);
  const preview = useMemo<ViewHost>(() => {
    async function run(action: Action, values: Args, signal = controller.signal) {
      if (!choices) throw Error("Invalid choices");
      const args = choices.inputs(action, values);
      fail(undefined);
      show(undefined);
      try {
        if (draft) {
          const result = await client.runSandbox(rule.blueprintId, {
            draft, ticks: 1, clockAdvanceMs: 0, invocations: [{ tick: 1, verb: bare(rule, action.verb), args }],
          }, signal);
          return words(result.outcomes.map(item => item.summary).join(" "), "The test finished. Run a simulation to review the records.");
        }
        const result = await client.invokeVerb(rule.blueprintId, bare(rule, action.verb), { args, dryRun: true }, signal);
        if (!("wordedPreview" in result)) throw Error("Expected a trial");
        return words(result.wordedPreview, "Review this action in the sandbox.");
      } catch (e) {
        if (!signal?.aborted) fail(e);
        throw e;
      }
    }
    return {
      openEntity: id => host.openEntity(id), openReceipt: id => host.openReceipt(id),
      page: move, illustration: id => host.illustration(id),
      moveToken: (id, parcel, x, y) => host.moveToken(id, parcel, x, y),
      preview: run, showReceipt: show,
      async commit(action, args) {
        const summary = await run(action, args);
        return { summary, undoLabel: "Dismiss preview", async undo() { show(undefined); } };
      },
    };
  }, [client, host, rule, draft, controller, move, choices]);
  if (!choices || !readable(choices.display)) return <p role="alert">Use plain words for panel text and values. Keep identifiers in reference fields.</p>;
  return <section class="stack">
    <small data-tone="info">Preview only · Actions here leave the story unchanged.</small>
    <ViewSpecRenderer document={choices.display} host={preview} scope={scope} />
    {trial && <div class="forge-paper stack" role="status">
      <strong>Action preview</strong><p>{trial.summary}</p>
      <button onClick={trial.undo}>{trial.undoLabel}</button>
    </div>}
    <ForgeError error={error} actions={actions} />
  </section>;
}

function MountedSlot(props: Common & { slot: HostSlot; initialCursor?: string }) {
  const { rule, host, slot } = props;
  const pages = usePages();
  const cursor = pages.cursor ?? props.initialCursor;
  const read = useRead(signal => host.page(slot, cursor, signal, rule.blueprintId), [host, slot, cursor, rule]);
  if (!read.data) return <ReadStatus {...read} label="Panel preview" />;
  const found = read.data.items.filter(item => item.blueprintId === rule.blueprintId);
  return <>
    {found.length ? found.map(({ viewSpec }, i) =>
      <PanelPreview key={String(pages.cursor) + i} {...props} move={pages.move} document={viewSpec} />) :
      <p class="empty">No matching records in this view. Choose another panel or check which details this rule tracks.</p>}
    <PageButtons {...pages} next={read.data.nextCursor} />
  </>;
}
function DraftPanel(props: Common & { document: ViewSpecDocument; slot: HostSlot; draft: BlueprintDraft }) {
  const [cursor, select] = useState<string>();
  if (!cursor) return <PanelPreview {...props} move={select} />;
  return <section class="stack">
    <div class="row"><button onClick={() => select(undefined)}>Back to draft panel</button></div>
    <MountedSlot {...props} initialCursor={cursor} />
  </section>;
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
    description: draft.description, proposal: draft.proposal, slot: draft.viewSpecs[0]?.hostSlot ?? VIEW_SPEC_HOST_SLOTS[0] };
}
type Editor = ReturnType<typeof beginDraft>;

function checkPanels(panels: Panels, rule: Blueprint) {
  const viewSpecs: ViewSpecDocument[] = [];
  const errors: string[] = [];
  for (const slot of VIEW_SPEC_HOST_SLOTS) {
    const text = panels[slot];
    if (text === undefined) continue;
    try {
      const result = validateViewSpec(JSON.parse(text), ownerScope(rule, slot));
      if (!result.ok) errors.push(...result.errors.map(message => slots[slot] + " · " + message));
      else {
        const choices = panelChoices(result.value);
        if (!choices || !readable(choices.display)) errors.push(slots[slot] + " · Use readable words for panel text and values.");
        else viewSpecs.push(result.value);
      }
    } catch {
      errors.push(slots[slot] + " · Check the panel layout for missing quotes, commas or brackets.");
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
        {result.compiled ? "Rule compiled" : "Check the rule logic"}
      </span>
      {result.errors.map(message => <span class="pill" data-tone="warn">{words(message, "Check the rule and its panel settings.")}</span>)}
    </div>
    {passed && <>
      {rule.mounted && rule.semver === draft.semver ? <small>Give the draft a new version to review changes.</small> :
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
  const { editor, edit, onReview } = props;
  // New actions introduced by a draft must participate in the same audience
  // checks and sandbox as existing actions. The server validates all edits.
  const rule = useMemo(() => {
    try {
      const bundle = JSON.parse(editor.source);
      if (bundle.id === props.rule.blueprintId && Array.isArray(bundle.verbs)) {
        const verbs: Blueprint["verbs"] = bundle.verbs.map((v: { name: string; title: string; audience: Blueprint["verbs"][number]["audience"] }) => {
          if (typeof v.name !== "string") throw Error();
          return { verb: v.name, label: v.title, audience: v.audience };
        });
        return { ...props.rule, verbs };
      }
    } catch { /* Keep the last published controls while the rule is being typed. */ }
    return props.rule;
  }, [editor.source, props.rule]);
  const { slot, panels, source, semver, description } = editor;
  const checked = useMemo(() => checkPanels(panels, rule), [panels, rule]);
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
    {editor.proposal && <div class="row" role="status">
      <strong>{words(editor.proposal.summary, "Proposed rule change")}</strong>
      {editor.proposal.validation.valid && <span class="pill" data-tone="pos">Original draft verified</span>}
    </div>}
    <details class="forge-code">
      <summary>Rule logic &amp; panel layout</summary>
      <div class="forge-pair">
        <label class="forge-field">Rule logic<textarea rows={12} spellcheck={false} value={source} required
          onInput={e => edit({ ...editor, source: e.currentTarget.value })} /></label>
        <label class="forge-field">Panel layout · {slots[slot]}
          <textarea rows={12} spellcheck={false} value={panels[slot] ?? ""} onInput={e => changePanel(e.currentTarget.value)} />
        </label>
      </div>
    </details>
    <details><summary>Technical IDs</summary>
      <code>{rule.blueprintId} · {slot}</code>
    </details>
    <small>Checks run as you edit the rule logic or panel layout.</small>
    <div class="row" role="status">
      {checked.errors.length ? checked.errors.map(error => <span class="pill" data-tone="warn">{words(error, "Check the panel’s wording and actions.")}</span>)
        : <span class="pill" data-tone="pos">{checked.viewSpecs.length ? "Panel checks passed" : "No panels defined"}</span>}
      {(!source.trim() || !semver.trim()) && <span class="pill" data-tone="warn">Enter the rule logic and version.</span>}
    </div>
    {ready && <Compile key={revision} {...props} rule={rule} draft={draft} review={result => onReview(draft, result)} />}
    {view ? <DraftPanel key={slot + revision} {...props} rule={rule} slot={slot} document={view} draft={draft} /> :
      panels[slot] === undefined && <div class="empty stack">
        <p>No layout for {slots[slot]} yet. Choose an existing panel to try its layout here.</p>
        <div class="row">{checked.viewSpecs.map(doc => <button onClick={() => changePanel(JSON.stringify({ ...doc, hostSlot: slot }, null, 2))}>
          Copy {slots[doc.hostSlot]}</button>)}</div>
      </div>}
  </section>;
}
