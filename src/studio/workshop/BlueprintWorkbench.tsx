// UX-SPEC §§4.2–4.3, 7.5. The editor never evaluates source. Bind only validated panels
// and run every interactive preview as a trial, even when the view calls it a save.
import type { BlueprintBundle, PackStudioBindings } from "../../blueprints";
import { useEffect, useMemo, useState } from "preact/hooks";
import {
  HOST_SLOT_ALLOWED_AUDIENCES, validateViewSpec, type Action, type Args, type ViewSpecV2HostSlot, type ViewSpecV2Document,
} from "../../blueprints/viewspec";
import { ViewSpecRenderer, type Receipt, type ViewHost, type WorkspacePage } from "../components";
import { readPage, readWorkspaceManifest, workspacePanels } from "../components/reads";
import type { Blueprint, BlueprintDraft, BoundView, EvolutionPreview, ForgeHost, WorkshopForgeClient } from "./client";
import { ForgeError, type FaultActions } from "./BlueprintFaultCard";
import { DryRunSandbox } from "./DryRunSandbox";
import { PageButtons, ReadStatus, useAction, usePages, useRead, useRevision } from "./state";
import { budgetFault, words } from "./http";

const slots: Record<ViewSpecV2HostSlot, string> = {
  "play.pov.folio": "Play Folio", "cast.dossier.tab": "Cast Dossier", "wiki.entity.infobox": "Wiki Infobox",
  "world.systems.workspace": "World Systems", "world.atlas.lens": "Atlas & Maps",
  "gm.desk.panel": "GM Desk", "timeline.receipt.card": "Timeline Receipt",
};
const hostSlots = Object.keys(slots) as ViewSpecV2HostSlot[];
function PanelPicker({ slot, select, choices }: {
  slot: ViewSpecV2HostSlot; select(slot: ViewSpecV2HostSlot): void; choices: readonly ViewSpecV2HostSlot[];
}) {
  return <label class="forge-panel-picker">Preview in
    <select value={slot} onChange={e => select(e.currentTarget.value as ViewSpecV2HostSlot)}>
      {choices.map(s => <option value={s}>{slots[s]}</option>)}
    </select>
  </label>;
}

// The mount validator checks primary labels. Also reject internal strings in prose,
// display values, user-selectable options and nested ledger cells before showing a preview.
const internal = new Set([
  "id", "key", "type", "verb", "audience", "previewMode", "hostSlot", "primaryColumn", "secondaryColumn",
  "metricKey", "from", "to", "args", "defaults", "pagination", "blueprintTable", "entityKinds", "geometryMode",
  "archetype", "query", "detailQuery", "readOnlyMode", "queries", "$bind", "$agg",
]);
function readable(value: unknown, key = ""): boolean {
  if (typeof value === "string") return words(value, "") === value;
  if (!value || typeof value !== "object") return true;
  return Object.entries(value).every(([k, v]) =>
    (key !== "cells" && key !== "metrics" && (internal.has(k) || /(?:Id|Ref)$/.test(k))) ||
    (k === "kind" && v === "entity_query" && "key" in value) || readable(v, k));
}

// Enum choices carry the wire values themselves. Give the renderer readable
// choices without changing the stored layout or the arguments sent back.
function panelChoices(document: ViewSpecV2Document) {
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
function ownerScope(rule: Blueprint, hostSlot: ViewSpecV2HostSlot) {
  return {
    hostSlot, audiences: HOST_SLOT_ALLOWED_AUDIENCES[hostSlot],
    verbAudience: (name: string) => rule.verbs.find(item => bare(rule, item.verb) === bare(rule, name))?.audience,
  };
}

type Common = { client: WorkshopForgeClient; rule: Blueprint; host: ForgeHost; actions: FaultActions };
function PanelPreview({ client, rule, host, actions, document, slot, draft, move, panel }: Common & {
  panel?: Omit<BoundView, "viewSpec">;
  document: ViewSpecV2Document; slot: ViewSpecV2HostSlot; draft?: BlueprintDraft; move(cursor: string): void;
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
      worldId: host.worldId, branchId: host.branchId, veil: host.veil,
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
    <ViewSpecRenderer document={choices.display} host={preview} scope={scope}
      blueprintId={panel?.blueprintId} specId={panel?.specId} entityId={panel?.entityId}
      items={panel?.items} nextCursor={panel?.nextCursor} asOfStateSeq={panel?.asOfStateSeq} realityId={panel?.realityId}
      extensions={panel?.extensions} extensionFaults={panel?.extensionFaults} />
    {trial && <div class="forge-paper stack" role="status">
      <strong>Action preview</strong><p>{trial.summary}</p>
      <button onClick={trial.undo}>{trial.undoLabel}</button>
    </div>}
    <ForgeError error={error} actions={actions} />
  </section>;
}

type Mounted = Common & { slot: ViewSpecV2HostSlot; initialCursor?: string };
function WorkspacePanel({ specId, at, ...props }: Mounted & { specId: string; at: number }) {
  const { host, rule } = props;
  const { blueprintId } = rule;
  const pages = usePages();
  const read = useRead(async signal => {
    const params = new URLSearchParams({ blueprintId });
    if (pages.cursor) params.set("cursor", pages.cursor);
    const page = await readPage<WorkspacePage>({ ...host, asOfStateSeq: at },
      "/viewspecs/" + encodeURIComponent(specId), params, signal);
    if (page.blueprintId && page.blueprintId !== blueprintId || page.spec?.specId && page.spec.specId !== specId)
      throw Error("Workspace changed");
    return page;
  }, [host, rule, specId, at, pages.cursor]);
  if (!read.data) return <ReadStatus {...read} label="Panel preview" />;
  const { spec, ...panel } = read.data;
  if (!spec) return <p class="empty">No matching records in this view.</p>;
  return <>
    <PanelPreview {...props} document={spec} move={pages.move} panel={{ ...panel, blueprintId, specId, asOfStateSeq: at }} />
    {!spec.nodes.some(n => n.type === "LedgerTable" || n.type === "TimelineList" || n.type === "MatrixGrid") &&
      <PageButtons {...pages} next={panel.nextCursor ?? null} />}
  </>;
}

// The published card groups documents by slot. Use the same named panels as
// World, hydrating only the selected panel at the manifest's reading cut.
function WorkspacePicker(props: Mounted) {
  const { host, rule } = props;
  const [selected, select] = useState<string>();
  const manifest = useRead(signal => readWorkspaceManifest(host, signal), [host, rule]);
  if (!manifest.data) return <ReadStatus {...manifest} label="Workspace list" />;
  const entry = manifest.data.rail.find(item => item.blueprintId === rule.blueprintId);
  // Extensions belong to their host on the rail and have no rail entry of their own.
  if (!entry) return <SlotPanels {...props} />;
  const panels = workspacePanels(entry);
  const specId = panels.find(p => p.specId === selected)?.specId ?? entry.specId;
  return <>
    {panels.length > 1 && <label class="forge-panel-picker">Workspace panel
      <select value={specId} onChange={e => select(e.currentTarget.value)}>
        {panels.map(p => <option key={p.specId} value={p.specId}>{p.title}</option>)}
      </select>
    </label>}
    <WorkspacePanel key={specId} {...props} specId={specId} at={manifest.data.asOfStateSeq} />
  </>;
}

function MountedSlot(props: Mounted) {
  return props.slot === "world.systems.workspace" && props.host.worldId && props.host.branchId && !props.initialCursor
    ? <WorkspacePicker {...props} /> : <SlotPanels {...props} />;
}
function SlotPanels(props: Mounted) {
  const { rule, host, slot } = props;
  const pages = usePages();
  const cursor = pages.cursor ?? props.initialCursor;
  const read = useRead(signal => host.page(slot, cursor, signal, rule.blueprintId), [host, slot, cursor, rule]);
  if (!read.data) return <ReadStatus {...read} label="Panel preview" />;
  const { items, asOfStateSeq, realityId, nextCursor } = read.data;
  const found = items.filter(item => item.blueprintId === rule.blueprintId);
  return <>
    {found.length ? found.map(({ viewSpec, ...panel }, i) =>
      <PanelPreview key={panel.specId ?? String(cursor) + i} {...props} move={pages.move} document={viewSpec}
        panel={{ ...panel, asOfStateSeq: panel.asOfStateSeq ?? asOfStateSeq, realityId: panel.realityId ?? realityId }} />) :
      <p class="empty">No matching records in this view. Choose another panel or check which details this rule tracks.</p>}
    <PageButtons {...pages} next={nextCursor} />
  </>;
}
function DraftPanel(props: Common & { document: ViewSpecV2Document; slot: ViewSpecV2HostSlot; draft: BlueprintDraft }) {
  const [cursor, select] = useState<string>();
  if (!cursor) return <PanelPreview {...props} move={select} />;
  return <section class="stack">
    <div class="row"><button onClick={() => select(undefined)}>Back to draft panel</button></div>
    <MountedSlot {...props} initialCursor={cursor} />
  </section>;
}

export function MountedView(props: Common) {
  const choices = [...new Set(props.rule.viewSpecs.map(doc => doc.hostSlot))];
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

type Panels = Partial<Record<ViewSpecV2HostSlot, string>>;
export function beginDraft(draft: BlueprintDraft) {
  const panels: Panels = {};
  for (const view of draft.viewSpecs) if (!view.partialAudienceStrip) panels[view.hostSlot] = JSON.stringify(view, null, 2);
  return { source: draft.source, semver: draft.semver, panels,
    description: draft.description, proposal: draft.proposal, slot: hostSlots.find(s => panels[s]) ?? hostSlots[0] };
}
type Editor = ReturnType<typeof beginDraft>;

function checkPanels(panels: Panels, rule: Blueprint) {
  const viewSpecs: ViewSpecV2Document[] = [];
  const errors: string[] = [];
  for (const slot of hostSlots) {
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
  const bindings = useMemo(() => inspectBindings(draft), [source]);
  const ready = !checked.errors.length && !!bindings.technical && !!semver.trim();
  function changePanel(text: string) {
    edit({ ...editor, panels: { ...panels, [slot]: text } });
  }
  return <section class="stack" aria-label="Blueprint Workbench">
    <div class="forge-pair">
      <label class="forge-field">Draft version<input value={semver} required onInput={e => edit({ ...editor, semver: e.currentTarget.value })} /></label>
      <PanelPicker slot={slot} select={next => edit({ ...editor, slot: next })} choices={hostSlots} />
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
    <BindingRows result={bindings} />
    <small>Checks run as you edit the rule logic or panel layout.</small>
    <div class="row" role="status">
      {checked.errors.length ? checked.errors.map(error => <span class="pill" data-tone="warn">{words(error, "Check the panel’s wording and actions.")}</span>)
        : <span class="pill" data-tone="pos">{checked.viewSpecs.length ? "Panel checks passed" : "No separate layouts"}</span>}
      {(!source.trim() || !semver.trim()) && <span class="pill" data-tone="warn">Enter the rule logic and version.</span>}
    </div>
    {ready && <Compile key={revision} {...props} rule={rule} draft={draft} review={result => onReview(draft, result)} />}
    {view ? <DraftPanel key={slot + revision} {...props} rule={rule} slot={slot} document={view} draft={draft} /> :
      panels[slot] === undefined && <div class="empty stack">
        <p>Named workspace panels are edited in Rule logic. You can also add a separate layout for {slots[slot]}.</p>
        <div class="row">{checked.viewSpecs.map(doc => <button onClick={() => changePanel(JSON.stringify({ ...doc, hostSlot: slot }, null, 2))}>
          Copy {slots[doc.hostSlot]}</button>)}</div>
      </div>}
  </section>;
}

// UX §§14.1, 14.3. Preview declarations without importing the server SDK or executing a guest.
// The ordinary Forge compile above remains authoritative for the full bundle.
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === "string" && !!v.trim();
const readableName = (v: unknown, fallback = "") => text(v) ?
  words(v.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " "), fallback) : fallback;
const entityNames = { collective: "Organization", place: "Place", item: "Item", vehicle: "Vehicle", person: "Person" };
function inspectBindings(draft: BlueprintDraft) {
  const errors: string[] = [], rows: { area: string; label: string; detail: string }[] = [];
  let bundle: BlueprintBundle;
  try {
    bundle = JSON.parse(draft.source);
    if (!object(bundle)) throw Error();
  } catch {
    return { rows, errors: ["Check the quotes, commas and brackets in Rule logic."] };
  }
  const v54 = bundle.v54 === undefined ? draft.v54 : bundle.v54;
  if (v54 !== undefined && !object(v54)) return { rows, errors: ["Enter the rule declarations as an object."] };
  const declared = v54?.studioBindings === undefined ? draft.studioBindings : v54.studioBindings;
  if (declared !== undefined && !object(declared)) return { rows, errors: ["Enter Studio bindings as an object."] };
  const bindings: PackStudioBindings = declared ?? {};
  const known: (keyof PackStudioBindings)[] = ["quickDockTile", "workspaceTitleOverride", "entityInspectorTargets",
    "conservationSlotActions", "sceneHeaderSlots"];
  if (Object.keys(bindings).some(k => !known.some(key => key === k)))
    errors.push("Check the Studio binding names. One or more settings are unknown.");
  const panels = Array.isArray(bundle.viewSpecs) ? bundle.viewSpecs.filter(object) : [];
  const verbs = Array.isArray(bundle.verbs) ? bundle.verbs.filter(object) : [];
  const tables = new Set(Array.isArray(bundle.tables) ? bundle.tables.filter(object).map(t => t.tableId) : []);
  const extensions = [...panels.map(p => p.extendsWorkspace), bundle.extendsWorkspace]
    .filter(ext => ext && ext.titleOverride !== undefined);
  const priority = (ext: typeof extensions[number]) => ext && "priority" in ext && Number.isFinite(ext.priority) ? ext.priority! : 0;
  const extension = extensions.sort((a, b) => priority(b) - priority(a))[0];
  const override = bindings.workspaceTitleOverride === undefined && extension ?
    { targetWorkspaceAppId: extension.target, title: extension.titleOverride ?? "",
      priority: "priority" in extension ? extension.priority ?? 0 : 0 } : bindings.workspaceTitleOverride;
  const tile = bindings.quickDockTile, scene = bindings.sceneHeaderSlots, artifacts = v54?.artifactArchetypeBindings;
  const technical = { studioBindings: bindings, extensions, artifactArchetypeBindings: artifacts };
  function check(area: string, item: unknown, required: string[], optional: string[] = []) {
    if (!object(item) || required.some(k => !text(item[k])) || optional.some(k => item[k] !== undefined && !text(item[k]))) {
      errors.push(area + " · Check the required names and references.");
      return false;
    }
    return true;
  }
  function list<T>(area: string, items: readonly T[] | undefined, render: (item: T, area: string) => void) {
    if (items === undefined) return;
    if (!Array.isArray(items)) errors.push(area + " · Enter a list.");
    else items.forEach((item, i) => render(item, area + " " + (i + 1)));
  }
  function table(area: string, id?: string) {
    if (id && !tables.has(id)) errors.push(area + " · Choose a table declared by this rule.");
  }
  if (override !== undefined && check("Workspace title", override, ["targetWorkspaceAppId", "title"])) {
    if (!Number.isFinite(override.priority)) errors.push("Workspace title · Enter a numeric priority.");
    else rows.push({ area: "Workspace title", label: words(override.title, "Workspace"),
      detail: readableName(override.targetWorkspaceAppId, "Target workspace") + " · Priority " + override.priority });
  }
  if (tile !== undefined && check("My World", tile, ["title"], ["workspaceAppId", "coreRoute", "summarySlot", "alertSlot"])) {
    if (!Number.isFinite(tile.order)) errors.push("My World · Enter a numeric tile order.");
    else {
      const target = tile.workspaceAppId ?? bundle.workspaceAppId ?? draft.blueprintId;
      rows.push({ area: "My World", label: words(override?.targetWorkspaceAppId === target ? override.title : tile.title, "Workspace"),
        detail: ["Order " + tile.order, tile.summarySlot && "Summary · " + readableName(tile.summarySlot),
          tile.alertSlot && "Alert · " + readableName(tile.alertSlot)].filter(Boolean).join(" · ") });
    }
  }
  list("Entity inspector", bindings.entityInspectorTargets, (target, area) => {
    if (!check(area, target, ["entityKind", "workspaceAppId", "targetSpecId"], ["label"])) return;
    const panel = panels.find(p => p.specId === target.targetSpecId);
    if (!Object.hasOwn(entityNames, target.entityKind)) errors.push(area + " · Choose an entity kind.");
    else if (!panel || panel.workspaceAppId && panel.workspaceAppId !== target.workspaceAppId)
      errors.push(area + " · Choose a panel in the target workspace.");
    else if (target.priority !== undefined && !Number.isFinite(target.priority)) errors.push(area + " · Enter a numeric priority.");
    else rows.push({ area: "Entity inspector", label: entityNames[target.entityKind],
      detail: words(target.label ?? panel.title, "Workspace panel") + " · Priority " + (target.priority ?? 0) });
  });
  list("Belongings action", bindings.conservationSlotActions, (action, area) => {
    if (!check(area, action, ["label", "verb"], ["slotKind", "argKey", "recordTableId", "icon"])) return;
    const verb = verbs.find(v => v.name === action.verb);
    table(area, action.recordTableId);
    if (!verb) errors.push(area + " · Choose an action declared by this rule.");
    else rows.push({ area: "Belongings", label: words(action.label, "Action"),
      detail: readableName(action.slotKind, "All slots") + " · " + words(verb.title, "Rule action") });
  });
  if (scene !== undefined && !object(scene)) errors.push("Scene Strip · Enter the date and sky settings as an object.");
  const date = scene?.storyDate, sky = scene?.weather;
  if (date !== undefined && check("Story date", date, [], ["label", "timeLabel", "tableId", "projectorSlot"])) {
    table("Story date", date.tableId);
    rows.push({ area: "Scene Strip", label: words(date.label ?? "", "Date") + " · " + words(date.timeLabel ?? "", "Time"),
      detail: readableName(date.projectorSlot, "Story date") });
  }
  if (sky !== undefined && check("Sky", sky, [], ["label", "projectorSlot"]))
    rows.push({ area: "Scene Strip", label: words(sky.label ?? "", "Sky"), detail: readableName(sky.projectorSlot, "Conditions") });
  list("Artifact delivery", artifacts, (binding, area) => {
    if (!check(area, binding, ["deliveryMode"], ["fallbackTableId", "threadTableId"])) return;
    if (!Array.isArray(binding.archetypes) || !binding.archetypes.length || !binding.archetypes.every(text))
      errors.push(area + " · Choose at least one artifact type.");
    else if (binding.deliveryMode === "message_copy_fallback" && !binding.fallbackTableId)
      errors.push(area + " · Choose where message copies will be saved.");
    else if (!["advisory_hook", "message_copy_fallback"].includes(binding.deliveryMode))
      errors.push(area + " · Choose an advisory hook or a message copy.");
    else {
      table(area, binding.fallbackTableId);
      table(area, binding.threadTableId);
      rows.push({ area: "Artifacts", label: binding.archetypes.map(v => readableName(v, "Artifact")).join(", "),
        detail: binding.deliveryMode === "advisory_hook" ? "Advisory hook" : "Message copy fallback" });
    }
  });
  return { rows, errors, technical };
}

export function StudioBindingsPreview({ draft }: { draft: BlueprintDraft }) {
  const result = useMemo(() => inspectBindings(draft), [draft.source, draft.v54, draft.studioBindings]);
  return <BindingRows result={result} />;
}
function BindingRows({ result }: { result: ReturnType<typeof inspectBindings> }) {
  return <section class="forge-paper stack" aria-label="Studio bindings">
    <h3>Studio bindings</h3>
    <div aria-live="polite">
      {result.errors.map(error => <p data-tone="warn">{error}</p>)}
      {!result.errors.length && <small>{result.rows.length ? "Studio binding checks passed." : "No Studio bindings declared."}</small>}
    </div>
    {result.rows.map(row => <div class="stack"><small>{row.area}</small><strong>{row.label}</strong><span>{row.detail}</span></div>)}
    {result.technical && <details><summary>Technical IDs</summary><pre>{JSON.stringify(result.technical, null, 2)}</pre></details>}
  </section>;
}
