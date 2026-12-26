// UX §6.5 and API §6. Keep rule edits separate from a read-only beat simulation.
// Show only the matches and exclusion details the current lens can inspect.
import { useState } from "preact/hooks";
import type { NativeCanonActivation as Rule, KeysetPageReply } from "../../kernel/types";
import { words } from "../workshop/http";
import { PageButtons, ReadStatus, usePages, useRead } from "../workshop/state";
import { query, type Lens } from "./reader";

export interface Collection { collectionId: string; title: string; enabled: boolean;
  archived?:boolean;entryCount:number;reviewCount:number;activeTokens:number }
const policies={always_active:"Always Active",when_connected_to_scene:"When Connected to the Scene",reference_only:"Reference Only"};
const triggers={...policies,graph_bound:"Scene connection",always_on:"Always Active",triggered:"Keyword",manual:"Reference Only",
  semantic_only:"Meaning",keyword:"Keyword",semantic:"Meaning",sticky_linger:"Legacy rule",recursive:"Linked article",
  retcon_fence:"Continuity Retcon",perspective:"Character perspective"};
const dropReasons: Record<string, string> = {
  outlet_only: "Included through a named outlet",
  inclusion_group: "Another article in the same group was chosen",
  cooldown: "Waiting for the next eligible turn",
  probability: "Skipped by chance roll",
};
interface Simulation {
  activated: { slug: string; title: string; collectionId?:string;collectionTitle?:string;trigger: keyof typeof triggers; estimatedTokens: number; cacheZone: number }[];
  zone2Tokens: number;
  inlineTokenBudget?: number;
  membraneExcludedSlugs: string[] | number | null;
  nextCursor:string|null;
  dropped?: { slug?: string; title: string; estimatedTokens?: number; reason: string }[];
}
export const defaultRule:Rule={presencePolicy:"when_connected_to_scene",boundEntityIds:[],vectorSemanticEnabled:true,
  audienceLayers:["company","gm","narrator","public_cast"]};

interface Access { base: string; lens: Lens }
interface Subject { entityId:string;displayName:string }
export function Subjects({ base, lens, selected, change,kinds,head,pickPlace }: Access & {
  kinds?:string; selected: readonly string[]; change(ids: string[],item:Subject): void;
  head?:number;pickPlace?:boolean;
}) {
  const pages = usePages();
  const [q,find]=useState("");
  const subjects=useRead(signal=>lens.get<KeysetPageReply<Subject>>(base+"/entities/picker"+
    query({q,kinds,cursor:pages.cursor,limit:25,asOfStateSeq:head}),signal),[base,pages.cursor,kinds,q,head],q ? 180 : 0);
  return <div class="row">
    <input type="search" aria-label={pickPlace ? "Search places" : "Search scene subjects"} value={q}
      placeholder={pickPlace ? "Search places" : "Search scene subjects"} onInput={e=>{find(e.currentTarget.value);pages.reset();}}/>
    {!subjects.data ? <ReadStatus {...subjects} label="Scene subjects"/> : <>
    {subjects.data.items.map(s => pickPlace ?
      <button type="button" key={s.entityId} aria-pressed={selected.includes(s.entityId)}
        onClick={()=>change([s.entityId],s)}>{words(s.displayName,"Place")}</button> : <label key={s.entityId}>
      <input type="checkbox" checked={selected.includes(s.entityId)} onChange={e => change(e.currentTarget.checked ?
        [...selected, s.entityId] : selected.filter(id => id !== s.entityId),s)} />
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

export function CollectionForm({ base, lens, item, save, busy }: Access & {
  item?: Collection; busy: boolean; save(fields: object): void;
}) {
  return <form class="stack" onSubmit={e => {
    e.preventDefault();
    if (!(e as SubmitEvent).submitter?.hasAttribute("data-save")) return;
    const data = new FormData(e.currentTarget);
    save({ title: data.get("name"), enabled: data.has("active") });
  }}>
    <label class="stack">Book name<input required name="name" defaultValue={item?.title} /></label>
    <label><input type="checkbox" name="active" defaultChecked={item?.enabled ?? true} /> Enabled in this branch</label>
    <button data-save class="primary" disabled={busy}>{item ? "Save Book" : "Create Book"}</button>
  </form>;
}

type Sample={sampleText:string;presentEntityIds:string[];place?:Subject;prior:string};
export function WikiActivationSimulator({ base, lens, open, head, titles }: {
  base: string; lens: Lens; open(slug: string): void; head?: number;
  titles: ReadonlyMap<string, string>;
}) {
  const pages = usePages();
  const [draft,set]=useState<Sample>({sampleText:"",presentEntityIds:[],prior:""});
  const [choosing,choose]=useState<"place"|"present">();
  const [submitted,test]=useState<Sample>();
  const [automatic,live]=useState(false);
  function update(fields:Partial<Sample>) {
    pages.reset();
    set({...draft,...fields});
    test(undefined);
  }
  const sample=automatic && draft.sampleText.trim() ? draft : submitted;
  const matches=useRead(async signal=>{
    if (!sample || !lens.full || head==null) return;
    const {sampleText,presentEntityIds,place,prior}=sample;
    const priorTurns=prior.trim() ? prior.split(/\r?\n/).filter(line=>line.trim()) : undefined;
    return lens.post<Simulation>(base+"/wiki/simulate-activation",
      {sampleText,presentEntityIds,placeId:place?.entityId,priorTurns,cursor:pages.cursor,limit:50,asOfStateSeq:head},signal);
  },[sample,base,lens.full,lens.step,head,pages.cursor],automatic && !pages.cursor ? 350 : 0);
  if (!lens.full) return null;
  const result = matches.data;
  const excluded = result?.membraneExcludedSlugs;
  const overflow = (result?.dropped ?? []).filter(d => d.reason === "inline_budget");
  const otherDropped = (result?.dropped ?? []).filter(d => d.reason !== "inline_budget");
  const books=new Map(result?.activated.filter(a=>a.collectionId && a.collectionTitle).map(a=>[a.collectionId,a.collectionTitle]));
  return <section class="wiki-tester">
    <div class="stack wiki-card">
    <h3>Activation Tester</h3>
    <label class="stack">Sample beat<textarea rows={3} value={draft.sampleText} onInput={e=>update({sampleText:e.currentTarget.value})}/></label>
    <div class="row">
      <button aria-expanded={choosing==="place"} onClick={()=>choose(choosing==="place" ? undefined : "place")}>
        {draft.place ? "Place · "+words(draft.place.displayName,"Selected place") : "Choose a place"}</button>
      {draft.place && <button onClick={()=>update({place:undefined})}>Clear place</button>}
      <button aria-expanded={choosing==="present"} onClick={()=>choose(choosing==="present" ? undefined : "present")}>
        Present in this beat ({draft.presentEntityIds.length})</button>
    </div>
    {choosing==="place" && head!=null && <Subjects {...{base,lens,head}} kinds="place" pickPlace
      selected={draft.place ? [draft.place.entityId] : []} change={(_,place)=>{update({place});choose(undefined);}}/>}
    {choosing==="present" && head!=null && <Subjects {...{base,lens,head}} selected={draft.presentEntityIds}
      change={presentEntityIds=>update({presentEntityIds})}/>}
    <label class="stack">Prior turns<textarea rows={2} value={draft.prior} onInput={e=>update({prior:e.currentTarget.value})}/>
      <small>One turn per line, newest first. Leave blank to use recent story turns.</small></label>
    <label><input type="checkbox" checked={automatic} onChange={e=>{live(e.currentTarget.checked);test(undefined);pages.reset();}}/>Update while typing</label>
    <button class="primary" disabled={head==null || !draft.sampleText.trim() || !!sample && !result && !matches.error} onClick={()=>{
      if (sample && !pages.previous) matches.refresh();
      else {pages.reset();test(draft);}
    }}>Test What Activates on This Beat</button></div>
    <div class="stack wiki-card"><h3>Ignited books &amp; entries</h3>
    {!sample ? <p>Enter a beat and run the tester to see which rules match and what fits the inline budget.</p> : !result ? <ReadStatus {...matches} label="Activation" /> : <div class="stack" aria-live="polite">
      <strong>Active Canon · {result.zone2Tokens.toLocaleString("en-US")}
        {result.inlineTokenBudget && result.inlineTokenBudget > 0 ? " / " + result.inlineTokenBudget.toLocaleString("en-US") : " / unlimited"} tokens</strong>
      {books.size>0 && <div class="row">{[...books].map(([id,name])=><span key={id} class="pill">{name}</span>)}</div>}
      {!result.activated.length && <p>No articles activated for this beat.</p>}
      {result.activated.map(a => <div class="row">
        {a.trigger === "perspective" ? <span>{words(a.title, "Belief")}</span> :
          <button type="button" onClick={() => open(a.slug)}>{words(a.title || titles.get(a.slug) || "", "Article")}</button>}
        {a.collectionTitle && <small>{a.collectionTitle}</small>}
        <span class="pill">{triggers[a.trigger] ?? "Active"}</span>Zone {a.cacheZone} · {a.estimatedTokens.toLocaleString("en-US")} tokens
      </div>)}
      <PageButtons {...pages} next={result.nextCursor}/>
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
    </div>}</div>
  </section>;
}
