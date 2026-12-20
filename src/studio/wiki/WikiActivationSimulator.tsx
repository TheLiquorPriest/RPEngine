// UX §7.4 and API §6. Keep rule edits separate from a read-only beat simulation.
// Show only the matches and exclusion details the current lens can inspect.
import { useState } from "preact/hooks";
import type { CanonActivationRule as Rule, KeysetPageReply } from "../../kernel/types";
import { explain, words } from "../workshop/http";
import { PageButtons, ReadStatus, useAction, usePages, useRead } from "../workshop/state";
import { enc, query, type Lens, type Person } from "./reader";

export interface Collection { collectionId: string; title: string; enabled: boolean; activationRule?: Rule }
const modes = { graph_bound: "Graph-Bound", always_on: "Stay Active", triggered: "Keyword", semantic_only: "Semantic", manual: "Manual" };
const triggers = { ...modes, keyword: "Keyword", semantic: "Semantic", sticky_linger: "Stay Active", recursive: "Linked article" };
const logic = { AND_ANY: "And any", AND_ALL: "And all", NOT_ANY: "None of", NOT_ALL: "Exclude when all match" };
interface Simulation {
  activated: { slug: string; title: string; trigger: keyof typeof triggers; estimatedTokens: number; cacheZone: number }[];
  zone2Tokens: number; membraneExcludedSlugs: string[] | number | null; partial: boolean;
  dropped?: { title: string; reason: string }[];
}
const manual: Rule = {
  mode: "manual", caseSensitive: false, wholeWord: false, scanDepthTurns: 4, probability: 1,
  vectorSemanticEnabled: false, persistence: { kind: "none" }, promptSlot: "ACTIVE_CANON",
  recursion: { maxDepth: 4, noCascadeIn: false, noCascadeOut: false, cascadeOnly: false },
  audienceLayers: ["company", "gm", "narrator", "public_cast"],
};

interface Access { base: string; lens: Lens }
function Subjects({ base, lens, selected, change }: Access & {
  selected: readonly string[]; change(ids: string[]): void;
}) {
  const pages = usePages();
  const subjects = useRead(signal => lens.get<KeysetPageReply<Person>>(base + "/entities" +
    query({ cursor: pages.cursor, limit: 30 }), signal), [base, pages.cursor]);
  if (!subjects.data) return <ReadStatus {...subjects} label="Scene subjects" />;
  return <div class="row">
    {subjects.data.items.map(s => <label>
      <input type="checkbox" checked={selected.includes(s.entityId)} onChange={e => change(e.currentTarget.checked ?
        [...selected, s.entityId] : selected.filter(id => id !== s.entityId))} />
      {words(s.canonicalName, "World record")}
    </label>)}
    {!subjects.data.items.length && <p>No visible subjects on this page.</p>}
    <PageButtons {...pages} next={subjects.data.nextCursor} />
  </div>;
}

export function ActivationControls({ base, lens, rule = manual, save }: Access & { rule?: Rule; save(rule: Rule): void }) {
  const patch = (delta: Partial<Rule>) => save({ ...rule, ...delta });
  const persist = rule.persistence;
  const keywords = (label: string, key: "primaryKeys" | "secondaryKeys") =>
    <label class="stack">{label} · comma separated
      <input defaultValue={rule[key]?.join(", ")} onInput={e =>
        patch({ [key]: e.currentTarget.value.split(",").map(k => k.trim()).filter(Boolean) })} />
    </label>;
  return <div class="stack">
    <div class="row">{(Object.keys(modes) as Rule["mode"][]).map(mode =>
      <button type="button" aria-pressed={mode === rule.mode} onClick={() =>
        patch({ mode, vectorSemanticEnabled: mode === "semantic_only",
          boundEntityIds: mode === "graph_bound" ? rule.boundEntityIds : undefined })}>{modes[mode]}</button>)}</div>
    {rule.mode === "graph_bound" && <>
      <h4>Activate when these subjects are present</h4>
      <Subjects base={base} lens={lens} selected={rule.boundEntityIds ?? []}
        change={boundEntityIds => patch({ boundEntityIds })} />
    </>}
    {rule.mode === "triggered" && <>
      {keywords("Primary keywords", "primaryKeys")}
      <select aria-label="Combine secondary keywords" value={rule.secondaryLogic ?? "AND_ANY"}
        onChange={e => patch({ secondaryLogic: e.currentTarget.value as Rule["secondaryLogic"] })}>
        {Object.entries(logic).map(([key, label]) => <option value={key}>{label}</option>)}
      </select>
      {keywords("Secondary keywords", "secondaryKeys")}
      <div class="row">
        <label><input type="checkbox" checked={rule.wholeWord} onChange={() => patch({ wholeWord: !rule.wholeWord })} /> Whole word</label>
        <label><input type="checkbox" checked={rule.caseSensitive} onChange={() => patch({ caseSensitive: !rule.caseSensitive })} /> Case sensitive</label>
      </div>
    </>}
    <div class="row">
      <label>Stay Active for <input type="number" min="0" value={persist.kind === "turns" ? persist.value : 0}
        onInput={e => {
          const turns = Number(e.currentTarget.value);
          patch({ persistence: { ...persist, kind: turns ? "turns" : "none", value: turns || undefined } });
        }} /> turns</label>
      <label>Rest for <input type="number" min="0" value={persist.cooldownTurns ?? 0}
        onInput={e => patch({ persistence: { ...persist, cooldownTurns: Number(e.currentTarget.value) } })} /> turns</label>
      <label>Follow links up to <input type="number" min="0" max="4" value={rule.recursion.maxDepth}
        onInput={e => patch({ recursion: { ...rule.recursion, maxDepth: Number(e.currentTarget.value) } })} /> steps</label>
    </div>
    {(persist.kind === "scene" || persist.kind === "clock_duration") &&
      <small>Active for {persist.kind === "scene" ? "this scene" : "a world clock interval"} until you choose a turn count.</small>}
  </div>;
}

function CollectionForm({ base, lens, item, save, busy }: Access & {
  item?: Collection; busy: boolean; save(fields: object): void;
}) {
  const [rule, set] = useState(item?.activationRule ?? manual);
  return <form class="stack" onSubmit={e => {
    e.preventDefault();
    if (!(e as SubmitEvent).submitter?.hasAttribute("data-save")) return;
    const data = new FormData(e.currentTarget);
    save({ title: data.get("name"), enabled: data.has("active"), activationRule: rule });
  }}>
    <label class="stack">Collection name<input required name="name" defaultValue={item?.title} /></label>
    <label><input type="checkbox" name="active" defaultChecked={item?.enabled ?? true} /> Enabled in this branch</label>
    <ActivationControls base={base} lens={lens} rule={rule} save={set} />
    <button data-save class="primary" disabled={busy || rule.mode === "graph_bound" && !rule.boundEntityIds?.length}>{item ? "Save Collection" : "Create Collection"}</button>
  </form>;
}

export function WikiActivationSimulator({ base, lens, open, refresh, head }: {
  base: string; lens: Lens; open(slug: string): void; refresh(): void; head: number;
}) {
  const pages = usePages();
  const [editing, edit] = useState<string>();
  const [filter, narrow] = useState("");
  const [expanded, expand] = useState(false);
  const path = base + "/wiki/collections";
  const browse = lens.full && (expanded || editing !== undefined);
  const list = useRead(signal => browse ?
    lens.get<Collection[]>(path + query({ cursor: pages.cursor, limit: 50 }), signal) : Promise.resolve([]),
    [base, browse, pages.cursor, head]);
  const shown = list.data?.filter(c => c.title.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()));
  const change = useAction();
  const [beat, set] = useState("");
  const [present, include] = useState<string[]>([]);
  const [choosing, choose] = useState(false);
  const [sample, test] = useState<{ sampleText: string; presentEntityIds?: string[] }>();
  const matches = useRead(async signal => sample && lens.post<Simulation>(base + "/wiki/simulate-activation", sample, signal),
    [sample, base, lens.full, lens.step, head]);
  const result = matches.data;
  const excluded = result?.membraneExcludedSlugs;
  return <section class="stack wiki-card">
    {lens.full && <>
      <details onToggle={e => expand(e.currentTarget.open)}>
        <summary>Wiki Collections</summary>
        <label>Filter this page <input type="search" value={filter} onInput={e => narrow(e.currentTarget.value)} /></label>
        {!list.data ? <ReadStatus {...list} label="Collections" /> : <div class="row">
          <div class="row wiki-collections">
            {!shown?.length && <small>No matching collections on this page.</small>}
            {shown?.map(c => <button key={c.collectionId} aria-pressed={editing === c.collectionId}
              onClick={() => edit(c.collectionId)}>{words(c.title, "Collection")} · {c.enabled ? "On" : "Off"}</button>)}
          </div>
          <PageButtons {...pages} next={list.data.length === 50 ? list.data.at(-1)!.collectionId : null} />
          <button onClick={() => edit("")}>New Collection</button>
        </div>}
      </details>
      {editing !== undefined && list.data && (!editing || list.data.some(c => c.collectionId === editing)) &&
        <CollectionForm base={base} lens={lens} key={editing} item={list.data.find(c => c.collectionId === editing)} busy={change.busy}
          save={fields => void change.run(async () => {
            await lens.post(path + (editing ? "/" + enc(editing) : ""), { ...fields, expectedHeadSeq: head },
              undefined, editing ? "PATCH" : "POST");
            edit(undefined); refresh();
          })} />}
      {change.error && <p role="alert">{explain(change.error)}</p>}
    </>}
    <h3>Activation Simulator</h3>
    <label class="stack">Sample beat<textarea rows={3} value={beat} onInput={e => { set(e.currentTarget.value); test(undefined); }} /></label>
    <button aria-expanded={choosing} onClick={() => choose(!choosing)}>Present in this beat ({present.length})</button>
    {choosing && <Subjects base={base} lens={lens} selected={present}
      change={ids => { include(ids); test(undefined); }} />}
    <button class="primary" disabled={!beat.trim()} onClick={() =>
      test({ sampleText: beat, presentEntityIds: present })}>Test What Activates on This Beat</button>
    {sample && (!result ? <ReadStatus {...matches} label="Activation" /> : <div class="stack" aria-live="polite">
      <strong>Zone 2 · {result.zone2Tokens} tokens</strong>
      {!result.activated.length && <p>No articles activated for this beat.</p>}
      {result.activated.map(a => <div class="row">
        <button onClick={() => open(a.slug)}>{words(a.title, "Article")}</button>
        <span class="pill">{triggers[a.trigger]}</span>Zone {a.cacheZone} · {a.estimatedTokens} tokens
      </div>)}
      {result.partial && <p>Showing the first {result.activated.length} matches.</p>}
      {result.dropped?.map(d => <p>{words(d.title, "Article")} · {words(d.reason, "Excluded by activation rules")}</p>)}
      {excluded != null && <p>{Array.isArray(excluded) ? excluded.length : excluded} excluded by the Spoiler Veil</p>}
      {lens.full && Array.isArray(excluded) && excluded.map(slug =>
        <button onClick={() => open(slug)}>{words(slug, "Review excluded article")}</button>)}
    </div>)}
  </section>;
}
