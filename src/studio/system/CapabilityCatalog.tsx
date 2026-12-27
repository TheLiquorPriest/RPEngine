// UX §14.3, API §14.2. The roster and external clients share the current viewer’s action catalog.
import { useState } from "preact/hooks";
import { query, ReadStatus, Search, title, useGet, words, type SectionProps } from "./controls";

type Capability = { technicalId: string; description: string; readOnly: boolean };
type Catalog = {
  groups: { id: string; label: string; summary: string; actions: (Capability & { label: string })[] }[];
  blueprints: { blueprintId: string; title: string; verbs: (Capability & { title: string })[] }[];
};

export function capabilityWords(text: string, fallback: string) {
  if (typeof text !== "string") return fallback;
  return words(text.replace(/\b(?:world_graph|cast_mind|artifacts|wiki|promises|realities|guidance|blueprints|chronicle|turns|bp)\.[\w.-]+/gi,
    "this action"), fallback);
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
    const match = name.toLocaleLowerCase().includes(term);
    const actions = group.actions.flatMap(a => {
      const label = capabilityWords(a.label, "Action");
      const description = capabilityWords(a.description, "");
      return match || (label + " " + description).toLocaleLowerCase().includes(term) ? [{ ...a, label, description }] : [];
    });
    return match || actions.length ? [{ ...group, name, actions }] : [];
  });
  return <section class="sys-card stack">
    <div class="row"><h2>Capabilities</h2><button onClick={catalog.refresh}>Refresh capabilities</button></div>
    <p>Available actions depend on the role, story and permissions.</p>
    {!story && <small>Open a story to include its mounted Blueprints.</small>}
    <Search label="Find a capability" value={search} change={change} />
    {visible.map(group => <details key={group.id} open={!!term}>
      <summary>{group.name} · {group.actions.length}</summary>
      <p>{group.summary}</p>
      {!group.actions.length && <small>No actions available for this role.</small>}
      {group.actions.map(a => <article key={a.technicalId} class="sys-line">
        <div class="row"><strong>{a.label}</strong><small class="pill">{a.readOnly ? "Read only" : "Can make changes"}</small></div>
        {a.description && <p>{a.description}</p>}
        <details><summary>Technical IDs</summary><code>{a.technicalId}</code></details>
      </article>)}
    </details>)}
    {!visible.length && <p>No matching capabilities.</p>}
  </section>;
}

// Both approval surfaces show the server’s field labels and preserve the original comparison for inspection.
export type ChangeDiff = { field: string; fieldLabel?: string; label?: string; before: unknown; after: unknown };

function fieldName(key: string, label?: string) {
  return title(label || key?.replace(/([a-z0-9])([A-Z])/g, "$1 $2"), "Change");
}

function value(v: unknown): string {
  if (v == null) return "None";
  if (Array.isArray(v)) return v.map(value).join(" · ");
  if (typeof v === "object") return Object.entries(v).map(([key, item]) => fieldName(key) + " · " + value(item)).join("\n");
  return words(String(v), "See technical details");
}

export function ChangeComparison({ diffs, original, preview }: {
  diffs: readonly ChangeDiff[]; original?: string; preview?: string;
}) {
  return <>{diffs.map((d, i) => <div key={i} class="stack">
    <strong>{d.label && d.fieldLabel && d.label !== d.fieldLabel && words(d.label, "Record") + " · "}
      {fieldName(d.field, d.fieldLabel || d.label)}</strong>
    <div class="sys-comparison">
      <p>Before · {value(d.before)}</p>
      <p>After · {value(original && d.after === original ? preview : d.after)}</p>
    </div>
  </div>)}</>;
}
