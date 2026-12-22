// UX §6.5 and API §6. Keep rule edits separate from a read-only beat simulation.
// Show only the matches and exclusion details the current lens can inspect.
import { useState } from "preact/hooks";
import type { NativeCanonActivation as Rule, KeysetPageReply } from "../../kernel/types";
import { collectionPage, type CollectionPage, explain, words } from "../workshop/http";
import { PageButtons, ReadStatus, useAction, usePages, useRead } from "../workshop/state";
import { enc, query, type Lens, type Person } from "./reader";

export interface Collection { collectionId: string; title: string; enabled: boolean }
const policies={always_active:"Always Active",when_connected_to_scene:"When Connected to the Scene",reference_only:"Reference Only"};
const triggers={...policies,graph_bound:"Scene connection",always_on:"Always Active",triggered:"Keyword",manual:"Reference Only",
  semantic_only:"Meaning",keyword:"Keyword",semantic:"Meaning",sticky_linger:"Legacy rule",recursive:"Linked article",
  retcon_fence:"Continuity Retcon",perspective:"Character perspective"};
const dropReasons: Record<string, string> = {
  outlet_only: "Included through a named outlet",
  inclusion_group: "Another article in the same group was chosen",
  cooldown: "Waiting for cooldown",
  probability: "Skipped by chance roll",
};
interface Simulation {
  activated: { slug: string; title: string; trigger: keyof typeof triggers; estimatedTokens: number; cacheZone: number }[];
  zone2Tokens: number;
  inlineTokenBudget?: number;
  membraneExcludedSlugs: string[] | number | null;
  partial: boolean;
  dropped?: { slug?: string; title: string; estimatedTokens?: number; reason: string }[];
}
export const defaultRule:Rule={presencePolicy:"when_connected_to_scene",boundEntityIds:[],vectorSemanticEnabled:true,
  audienceLayers:["company","gm","narrator","public_cast"]};

interface Access { base: string; lens: Lens }
export function Subjects({ base, lens, selected, change,kinds }: Access & {
  kinds?:string; selected: readonly string[]; change(ids: string[]): void;
}) {
  const pages = usePages();
  const [q,find]=useState("");
  const subjects=useRead(signal=>lens.get<KeysetPageReply<{entityId:string;displayName:string}>>(base+"/entities/picker"+
    query({q,kinds,cursor:pages.cursor,limit:25}),signal),[base,pages.cursor,kinds,q],q ? 180 : 0);
  return <div class="row">
    <input type="search" aria-label="Search scene subjects" value={q} onInput={e=>{find(e.currentTarget.value);pages.reset();}}/>
    {!subjects.data ? <ReadStatus {...subjects} label="Scene subjects"/> : <>
    {subjects.data.items.map(s => <label>
      <input type="checkbox" checked={selected.includes(s.entityId)} onChange={e => change(e.currentTarget.checked ?
        [...selected, s.entityId] : selected.filter(id => id !== s.entityId))} />
      {words(s.displayName, "World record")}
    </label>)}
    {!subjects.data.items.length && <p>No visible subjects on this page.</p>}
    <PageButtons {...pages} next={subjects.data.nextCursor} /></>}
  </div>;
}

export function ActivationControls({base,lens,rule=defaultRule,save}:Access & {rule?:Rule;save(rule:Rule):void}) {
  const custom=rule.customKeywordRule;
  const [enabled,toggle]=useState(!!custom);
  const [terms,set]=useState(custom?.terms.join("\n") ?? "");
  const [matchMode,mode]=useState<"any"|"all"|"re2">(custom?.matchMode ?? "any");
  const patch=(delta:Partial<Rule>)=>save({...rule,...delta});
  function match(text:string,kind:typeof matchMode) {
    const terms=text.split("\n").map(t=>t.trim()).filter(Boolean);
    patch({customKeywordRule:terms.length ? {terms,matchMode:kind,caseSensitive:custom?.caseSensitive ?? false,wholeWord:custom?.wholeWord ?? false} : undefined});
  }
  return <div class="stack">
    <label>Presence Policy<select value={rule.presencePolicy} onChange={e=>patch({presencePolicy:e.currentTarget.value as Rule["presencePolicy"]})}>
      {Object.entries(policies).map(([id,label])=><option value={id}>{label}</option>)}
    </select></label>
    {rule.presencePolicy==="when_connected_to_scene" && <Subjects {...{base,lens}} selected={rule.boundEntityIds}
      change={boundEntityIds=>patch({boundEntityIds})}/>}
    <label><input type="checkbox" checked={enabled} onChange={()=>{toggle(!enabled);match(enabled ? "" : terms,matchMode);}}/>
      Custom Keyword / Pattern Match</label>
    {enabled && <><select aria-label="Match type" value={matchMode} onChange={e=>{
      const value=e.currentTarget.value as typeof matchMode;mode(value);match(terms,value);
    }}><option value="any">Any keyword</option><option value="all">All keywords</option><option value="re2">RE2 pattern</option></select>
      <label>One keyword or pattern per line<textarea required value={terms} onInput={e=>{set(e.currentTarget.value);match(e.currentTarget.value,matchMode);}}/></label>
      {custom && <div class="row">
        <label><input type="checkbox" checked={custom.wholeWord} onChange={()=>patch({customKeywordRule:{...custom,wholeWord:!custom.wholeWord}})}/>Whole word</label>
        <label><input type="checkbox" checked={custom.caseSensitive} onChange={()=>patch({customKeywordRule:{...custom,caseSensitive:!custom.caseSensitive}})}/>Case sensitive</label>
      </div>}
    </>}
  </div>;
}

function CollectionForm({ base, lens, item, save, busy }: Access & {
  item?: Collection; busy: boolean; save(fields: object): void;
}) {
  return <form class="stack" onSubmit={e => {
    e.preventDefault();
    if (!(e as SubmitEvent).submitter?.hasAttribute("data-save")) return;
    const data = new FormData(e.currentTarget);
    save({ title: data.get("name"), enabled: data.has("active") });
  }}>
    <label class="stack">Collection name<input required name="name" defaultValue={item?.title} /></label>
    <label><input type="checkbox" name="active" defaultChecked={item?.enabled ?? true} /> Enabled in this branch</label>
    <button data-save class="primary" disabled={busy}>{item ? "Save Collection" : "Create Collection"}</button>
  </form>;
}

export function WikiActivationSimulator({ base, lens, open, refresh, head, titles }: {
  base: string; lens: Lens; open(slug: string): void; refresh(): void; head: number;
  titles: ReadonlyMap<string, string>;
}) {
  const pages = usePages();
  const [editing, edit] = useState<string>();
  const [filter, narrow] = useState("");
  const [expanded, expand] = useState(false);
  const path = base + "/wiki/collections";
  const browse = lens.full && (expanded || editing !== undefined);
  const list = useRead(async signal => browse ?
    collectionPage(await lens.get<CollectionPage<Collection>>(path + query({ cursor: pages.cursor, limit: 50 }), signal)) : undefined,
    [base, browse, pages.cursor, head]);
  const shown = list.data?.items.filter(c => c.title.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()));
  const change = useAction();
  const [beat, set] = useState("");
  const [present, include] = useState<string[]>([]);
  const [choosing, choose] = useState(false);
  const [sample, test] = useState<{ sampleText: string; presentEntityIds?: string[] }>();
  const matches = useRead(async signal => sample && lens.post<Simulation>(base + "/wiki/simulate-activation", sample, signal),
    [sample, base, lens.full, lens.step, head]);
  const result = matches.data;
  const excluded = result?.membraneExcludedSlugs;
  const overflow = (result?.dropped ?? []).filter(d => d.reason === "inline_budget");
  const otherDropped = (result?.dropped ?? []).filter(d => d.reason !== "inline_budget");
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
          <PageButtons {...pages} next={list.data.nextCursor} />
          <button onClick={() => edit("")}>New Collection</button>
        </div>}
      </details>
      {editing !== undefined && list.data && (!editing || list.data.items.some(c => c.collectionId === editing)) &&
        <CollectionForm base={base} lens={lens} key={editing} item={list.data.items.find(c => c.collectionId === editing)} busy={change.busy}
          save={fields => void change.run(async () => {
            await lens.post(path + (editing ? "/" + enc(editing) : ""), { ...fields, expectedHeadSeq: head },
              undefined, editing ? "PATCH" : "POST");
            edit(undefined); refresh();
          })} />}
      {change.error && <p role="alert">{explain(change.error)}</p>}
    </>}
    <h3>Live Activation Simulator</h3>
    <label class="stack">Sample beat<textarea rows={3} value={beat} onInput={e => { set(e.currentTarget.value); test(undefined); }} /></label>
    <button aria-expanded={choosing} onClick={() => choose(!choosing)}>Present in this beat ({present.length})</button>
    {choosing && <Subjects base={base} lens={lens} selected={present}
      change={ids => { include(ids); test(undefined); }} />}
    <button class="primary" disabled={!beat.trim()} onClick={() =>
      test({ sampleText: beat, presentEntityIds: present })}>Test What Activates on This Beat</button>
    {sample && (!result ? <ReadStatus {...matches} label="Activation" /> : <div class="stack" aria-live="polite">
      <strong>Active Canon · {result.zone2Tokens.toLocaleString("en-US")}
        {result.inlineTokenBudget && result.inlineTokenBudget > 0 ? " / " + result.inlineTokenBudget.toLocaleString("en-US") : ""} tokens</strong>
      {!result.activated.length && <p>No articles activated for this beat.</p>}
      {result.activated.map(a => <div class="row">
        {a.trigger === "perspective" ? <span>{words(a.title, "Belief")}</span> :
          <button type="button" onClick={() => open(a.slug)}>{words(a.title || titles.get(a.slug) || "", "Article")}</button>}
        <span class="pill">{triggers[a.trigger] ?? "Active"}</span>Zone {a.cacheZone} · {a.estimatedTokens.toLocaleString("en-US")} tokens
      </div>)}
      {result.partial && <p>Showing the first {result.activated.length.toLocaleString("en-US")} matches.</p>}
      {overflow.length > 0 && <details class="stack">
        <summary>Available on request · {overflow.length.toLocaleString("en-US")} matched {overflow.length === 1 ? "article" : "articles"} over the inline budget</summary>
        <p>Matched by this beat, kept out of the inline prompt by your Inline canon budget, and placed first in Available on Request so the Narrator or GM can open them when needed.</p>
        <div class="stack">
          {overflow.map(({ slug, title, estimatedTokens }) => <div class="row" key={slug ?? title}>
            {slug ? <button type="button" onClick={() => open(slug)}>{words(title, "Article")}</button> : <span>{words(title, "Article")}</span>}
            {estimatedTokens != null && <small>~{estimatedTokens.toLocaleString("en-US")} tokens</small>}
          </div>)}
        </div>
      </details>}
      {otherDropped.map(d => <p key={d.slug ?? d.title}>{words(d.title, "Article")} · {Object.hasOwn(dropReasons, d.reason)
        ? dropReasons[d.reason] : "Excluded by activation rules"}</p>)}
      {excluded != null && <p>{(Array.isArray(excluded) ? excluded.length : excluded).toLocaleString("en-US")} excluded by the Spoiler Veil</p>}
      {lens.full && Array.isArray(excluded) && excluded.map((slug, i) =>
        <button type="button" key={slug} onClick={() => open(slug)}>{words(titles.get(slug) ?? "", "Review excluded article " + (i + 1))}</button>)}
    </div>)}
  </section>;
}
