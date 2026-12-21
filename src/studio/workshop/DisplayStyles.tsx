// UX §7.2. The render service owns pattern compilation and output limits.
// Stored prose never passes through the save operation.
import { useState } from "preact/hooks";
import { Action, branch, Checks, Choice, id, PageButtons, query, ReadStatus, Search,
  useGet, usePages, useRead, words, type Page, type StudioClient } from "../system/controls";
import type { Workspace } from "./WorkshopPosture";

type Rule = { ruleId?:string;label:string;pattern:string;flags:string;replacementTemplate:string;
  placement:string[];minDepth:number|null;maxDepth:number|null;trimStrings:string[];enabled:boolean;
  engineStatus?:string };
type Preview = { output:string;matchCount:number;truncatedByCap:boolean;engineStatus?:string;reason?:string };
const fresh: Rule = { label:"",pattern:"",flags:"g",placement:["prose"],replacementTemplate:"",
  minDepth:null,maxDepth:null,trimStrings:[],enabled:true };
const targets = ["prose","user_input","assistant_output","wiki","reasoning"];
function Editor({ client, path, initial, saved, cancel }: {
  client:StudioClient;path:string;initial:Rule;saved():void;cancel():void;
}) {
  const [rule,set] = useState(initial);
  const [input,sample] = useState("");
  const [atDepth,depth] = useState(0);
  const [atPlacement,place] = useState(initial.placement[0] ?? "prose");
  const [cap,limit] = useState("");
  const [promptOnly,mark] = useState(initial.engineStatus === "needs_craft_migration");
  const [trim,trimText] = useState(rule.trimStrings.join("\n"));
  const {pattern,flags,replacementTemplate,placement,minDepth,maxDepth,enabled,label,ruleId} = rule;
  const fields = {pattern,flags,replacementTemplate,placement,minDepth,maxDepth,enabled,promptOnly,
    trimStrings:trim.split("\n").filter(Boolean)};
  const valid = placement.length > 0 && (minDepth == null || maxDepth == null || minDepth <= maxDepth) &&
    [minDepth,maxDepth,atDepth].every(n => n == null || n >= 0 && Number.isInteger(n)) &&
    (!cap || Number.isInteger(Number(cap)) && Number(cap) > 0 && Number(cap) <= 240000);
  const preview = useRead(signal => valid && pattern ? client.write<Preview>(path,{ ...fields,input,atDepth,atPlacement,
    maxOutputBytes:cap ? Number(cap) : undefined,previewOnly:true },signal) : Promise.resolve(undefined),
    [client,path,rule,trim,input,atDepth,atPlacement,cap,promptOnly],230);
  const result = preview.data;
  const disabled = result?.engineStatus === "needs_re2_rewrite";
  const url = ruleId ? path + "/" + id(ruleId) : path;
  return <section class="sys-card stack">
    <h3>{ruleId ? "Edit display style" : "New display style"}</h3>
    <div class="sys-grid">
      <label>Style name<input value={label} onInput={e => set({...rule,label:e.currentTarget.value})} /></label>
      <label>Pattern<input value={pattern} onInput={e => set({...rule,pattern:e.currentTarget.value})} /></label>
      <label>Flags<input value={flags} onInput={e => set({...rule,flags:e.currentTarget.value})} /></label>
      <label>Replacement<input value={replacementTemplate} onInput={e => set({...rule,replacementTemplate:e.currentTarget.value})} /></label>
    </div>
    <fieldset><legend>Placement</legend><div class="row">
      {[...new Set([...targets,...placement])].map(kind => <Checks label={words(kind,"Placement")} selected={placement.includes(kind)}
        change={on => set({...rule,placement:on ? [...placement,kind] : placement.filter(k => k !== kind)})} />)}
    </div></fieldset>
    <div class="sys-grid">
      {(["minDepth","maxDepth"] as const).map(key => <label>{key === "minDepth" ? "Minimum depth" : "Maximum depth"}
        <input type="number" min="0" value={rule[key] ?? ""} onInput={e =>
          set({...rule,[key]:e.currentTarget.value ? e.currentTarget.valueAsNumber : null})} /></label>)}
      <label>Trim strings · one per line<textarea rows={2} value={trim} onInput={e => trimText(e.currentTarget.value)} /></label>
    </div>
    <div class="row">
      <Checks label="Enabled" selected={enabled} change={on => set({...rule,enabled:on})} />
      <Checks label="Prompt only" selected={promptOnly} change={mark} />
    </div>
    {promptOnly && <p class="callout" data-tone="warn">Needs Craft Migration · Move this instruction into guidance. It will stay off here.</p>}
    {(disabled || !result && initial.engineStatus === "needs_re2_rewrite") && <aside class="callout stack" data-tone="warn">
      <strong>Needs Pattern Simplification · Disabled</strong>
      <p>{words(result?.reason ?? "","This pattern cannot run in a display style.")}</p>
      <button onClick={() => {
        set({...rule,pattern:pattern.replace(/[.*+?^$()|[\]{}\\]/g,"\\$&"),flags:"g",enabled:true});
        mark(false);
      }}>Convert to Native Display Style or Simplify Pattern</button>
      <small>Conversion treats the current pattern as literal text. Review the match below before saving.</small>
    </aside>}
    <h3>Live render preview</h3>
    <div class="sys-grid">
      <Choice label="Preview placement" value={atPlacement} onChange={place}
        options={[...new Set([...placement,...targets])].map(name => [name,words(name,"Placement")])} />
      <label>Preview depth<input type="number" min="0" value={atDepth} onInput={e => depth(e.currentTarget.valueAsNumber)} /></label>
      <label>Preview byte limit<input type="number" min="1" max="240000" value={cap} onInput={e => limit(e.currentTarget.value)} /></label>
    </div>
    {!valid && <p role="alert">Choose a placement and check the depth range and byte limit.</p>}
    <div class="sys-comparison">
      <label>Original<textarea rows={5} value={input} onInput={e => sample(e.currentTarget.value)} /></label>
      <div><strong>Display only</strong>
        {pattern && valid && !result ? <ReadStatus {...preview} label="Preview" /> : <pre>{result?.output ?? input}</pre>}
        {result && <small>{result.matchCount} matches</small>}
        {result?.truncatedByCap && <span class="pill" data-tone="warn">Output exceeds the byte limit · Original kept</span>}
      </div>
    </div>
    <div class="row"><Action primary disabled={!label.trim() || !result || !valid} perform={async () => {
      await client.write(url,{ ...fields,label,enabled:enabled && !disabled && !promptOnly },undefined,ruleId ? "PATCH" : "POST");
      saved();
    }}>{disabled || promptOnly ? "Save disabled" : "Save style"}</Action>
    {ruleId && <Action confirm="Delete this display style?" perform={async () => {
      await client.write(url,{},undefined,"DELETE"); saved();
    }}>Delete</Action>}
    <button onClick={cancel}>Cancel</button></div>
  </section>;
}
export function DisplayStyles({ client, story }: Workspace) {
  const path = branch(story) + "/display-styles";
  const [selected,edit] = useState<Rule>();
  const [search,set] = useState("");
  const [inactive,expand] = useState(false);
  const pages = usePages();
  const list = useGet<Page<Rule> & {inactiveCount:number}>(client,path +
    query({cursor:pages.cursor,q:search.trim(),inactive,limit:24}),search ? 200 : 0);
  return <>
    <h2>Display Styles</h2>
    <p>Change how text looks on screen. The original story stays intact.</p>
    <div class="row"><Search label="Find a style" value={search} change={v => { set(v); pages.reset(); }} />
      <button onClick={() => edit(fresh)}>+ New style</button></div>
    {selected && <Editor key={selected.ruleId ?? "new"} initial={selected} client={client} path={path}
      cancel={() => edit(undefined)} saved={() => { edit(undefined); pages.reset(); list.refresh(); }} />}
    {!list.data ? <ReadStatus {...list} label="Styles" /> : <>
      {(inactive || list.data.inactiveCount > 0) && <details open={inactive} onToggle={e => {
        if (inactive !== e.currentTarget.open) { expand(e.currentTarget.open); pages.reset(); }
      }}><summary>{list.data.inactiveCount} inactive legacy scripts need simplification if you ever re-enable them</summary>
        <small>Choose a script below to convert it. Close this group to return to current styles.</small>
      </details>}
      {!list.data.items.length && <p>No matching styles.</p>}
      {list.data.items.map(rule => <button class="sys-file" aria-pressed={selected?.ruleId === rule.ruleId}
        onClick={() => edit(rule)} key={rule.ruleId}>{words(rule.label,"Style")}
        <small>{rule.engineStatus === "needs_craft_migration" ? "Needs Craft Migration" :
          rule.engineStatus === "needs_re2_rewrite" ? "Needs Pattern Simplification" : rule.enabled ? "Active" : "Off"}</small></button>)}
      <PageButtons {...pages} next={list.data.nextCursor} />
    </>}
  </>;
}
