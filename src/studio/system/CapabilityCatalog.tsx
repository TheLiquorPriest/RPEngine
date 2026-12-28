// UX §§14.3, 15.2–3, API §§14.2, 15.3. The roster and external clients share the current viewer’s action catalog.
import { useState } from "preact/hooks";
import { genderLabel } from "../components/Gender";
import { query, ReadStatus, Search, title, useGet, words, type SectionProps } from "./controls";

type Capability = { technicalId: string; description: string; readOnly: boolean };
type Catalog = {
  groups: { id: string; label: string; summary: string; actions: (Capability & { label: string })[] }[];
  blueprints: { blueprintId: string; title: string; verbs: (Capability & { title: string })[] }[];
};

export function capabilityWords(text: string, fallback: string) {
  if (typeof text !== "string") return fallback;
  return words(text.replace(/\b(?:world_graph|cast_mind|artifacts|wiki|promises|realities|guidance|blueprints|chronicle|turns|company|bp)\.[\w.-]+/gi,
    "this action").replace(/\b(?:savepoint(?:[- ]+dry[-_ ]?run)?|dry[-_ ]?run)\b/gi,"Test Preview"), fallback);
}

export function CapabilityCatalog({ client, story }: SectionProps) {
  const catalog = useGet<Catalog>(client, "/actions/catalog" + query({ worldId: story?.worldId, branchId: story?.branchId }));
  const [search, change] = useState("");
  const term = search.trim().toLocaleLowerCase();
  if (!catalog.data) return <ReadStatus {...catalog} label="Capabilities" />;
  const groups = [...catalog.data.groups, ...catalog.data.blueprints.map(bp => ({
    id: "bp." + bp.blueprintId, label: bp.title, summary: "Mounted Blueprint",
    actions: bp.verbs.map(v => ({ ...v, label: v.title })),
  }))];
  const visible = groups.flatMap(group => {
    const name = capabilityWords(group.label, "Blueprint");
    const summary = capabilityWords(group.summary, "");
    const match = (name + " " + summary).toLocaleLowerCase().includes(term);
    const actions = group.actions.flatMap(a => {
      const label = capabilityWords(a.label, "Action");
      const description = capabilityWords(a.description, "");
      const preview = !a.readOnly && /^(?:world_graph|promises|realities|artifacts|cast_mind|wiki|guidance|blueprints|bp)\./.test(a.technicalId);
      const searchable = [label, description, preview ? "Test Preview" : ""].join(" ");
      return match || searchable.toLocaleLowerCase().includes(term) ? [{ ...a, label, description, preview }] : [];
    });
    return match || actions.length ? [{ ...group, name, summary, actions }] : [];
  });
  return <section class="sys-card stack">
    <div class="row"><h2>Capabilities</h2><button onClick={catalog.refresh}>Refresh capabilities</button></div>
    <p>Available actions depend on the role, story and permissions.</p>
    {!story && <small>Open a story to include its mounted Blueprints.</small>}
    <Search label="Find a capability" value={search} change={change} />
    {visible.map(group => <details key={group.id} open={!!term}>
      <summary>{group.name} · {group.actions.length}</summary>
      {group.summary && <p>{group.summary}</p>}
      {!group.actions.length && <small>No actions available for this role.</small>}
      {group.actions.map(a => <article key={a.technicalId} class="sys-line">
        <div class="row"><strong>{a.label}</strong><small class="pill">{a.readOnly ? "Read only" : "Can make changes"}</small>
          {a.preview && <small class="pill">Test Preview</small>}</div>
        {a.description && <p>{a.description}</p>}
        <details><summary>Technical IDs</summary><code>{a.technicalId}</code></details>
      </article>)}
    </details>)}
    {!visible.length && <p>No matching capabilities.</p>}
  </section>;
}

// Both approval surfaces show the server’s field labels and preserve the original comparison for inspection.
export type ChangeDiff = { field: string; fieldLabel?: string; label?: string; before: unknown; after: unknown };

const genderField = /(?:^|\.)gender$/i;
const legacyField = /(?:^|\.)pronouns(?:\.|$)/i;
function fieldName(key: string, label?: string) {
  if (genderField.test(key)) return "Gender";
  return title(capabilityWords(label || key?.replace(/([a-z0-9])([A-Z])/g, "$1 $2"), "Change"));
}

function value(v: unknown, field: string): string {
  if (v == null) return "None";
  if (genderField.test(field) && (v === "male" || v === "female")) return genderLabel(v);
  if (Array.isArray(v)) return v.map(item=>value(item,field)).join(" · ");
  if (typeof v === "object") return Object.entries(v).filter(([key])=>!legacyField.test(key))
    .map(([key, item]) => fieldName(key) + " · " + value(item,key)).join("\n") || "None";
  return words(String(v), "See technical details");
}

export function ChangeComparison({ diffs, original, preview }: {
  diffs: readonly ChangeDiff[]; original?: string; preview?: string;
}) {
  return <>{diffs.map((d, i) => !legacyField.test(d.field) && <div key={i} class="stack">
    <strong>{d.label && d.fieldLabel && d.label !== d.fieldLabel && capabilityWords(d.label, "Record") + " · "}
      {fieldName(d.field, d.fieldLabel || d.label)}</strong>
    <div class="sys-comparison">
      <p>Before · {value(d.before,d.field)}</p>
      <p>After · {value(original && d.after === original ? preview : d.after,d.field)}</p>
    </div>
  </div>)}</>;
}
