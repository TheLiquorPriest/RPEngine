// UX §§7.3, 8, 11, API §11. Read bounded pages, edit complete overrides and reconcile shipped changes explicitly.
import { useUnsavedChanges } from "../shell/SheetStack";
import { StudioError } from "../workshop/http";
import { useEffect, useRef, useState } from "preact/hooks";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { unifiedMergeView } from "@codemirror/merge";
import { history, historyKeymap, defaultKeymap } from "@codemirror/commands";
import { autocompletion, completionKeymap, type CompletionSource } from "@codemirror/autocomplete";
import { markdown } from "@codemirror/lang-markdown";
import { Action, Checks, Choice, count, id, PageButtons, Problem, query, ReadStatus, Search, title,
  useAction, useGet, usePages, useRead, words, type Page, type SectionProps } from "./controls";
import { type Agent, agentName } from "./AgentsProfilesSection";

const labels = { shipped: "Shipped [Read-Only]", user_global: "Global", world: "World", branch: "Branch" };
type Layer = keyof typeof labels;
const levels = Object.keys(labels) as Layer[];
type FileInfo = { path: string; layer: Layer; revision: string; byteSize: number; mode:Mode; updateAvailable?: boolean; off: boolean };
type Chunk = FileInfo & { mode: "append" | "replace"; content: string; nextOffset: number | null };
type Update = FileInfo & { previousShipped: string | null; mine: string; newShipped: string | null };
const size = (bytes: number) => count(Math.ceil(bytes / 1024)) + " KB";
const name = (f: FileInfo) => f.path.replace(/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/gi,"…");
const filePath = "/guidance/artifacts/content";

function Editor({ client, story, initial, path, change }: SectionProps & {
  initial: string; path: string; change(value: string): void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const isMarkdown = /\.md$/i.test(path);
  const current = useRef(initial);
  const [error, report] = useState<unknown>();
  useEffect(() => {
    const lifetime = new AbortController();
    const suggest: CompletionSource = async context => {
      const part = context.matchBefore(/[{][{][^{}\n]{0,126}/);
      if (!story || !part) return null;
      const controller = new AbortController();
      context.addEventListener("abort", () => controller.abort(), { onDocChange: true });
      const signal = AbortSignal.any([lifetime.signal, controller.signal]);
      try {
        const response = await client.get<{ groups: { symbols: string[]; group: string }[] }>(
          "/worlds/" + id(story.worldId) + "/macros/autocomplete" +
          query({ branchId: story.branchId, surface: "markdown_prose", prefix: part.text }), signal);
        if (signal.aborted) return null;
        report(undefined);
        return { from: part.from + 2, options: response.groups.flatMap(g => g.symbols.map(symbol => ({
          label: words(symbol, "Macro"), detail: title(g.group), apply: symbol + "}}" + (symbol.startsWith("#secret ") ? "{{/secret}}" : symbol.startsWith("#if ") ? "{{/if}}" : ""),
        }))) };
      } catch (e) {
        if (!signal.aborted) report(e);
        return null;
      }
    };
    const view = new EditorView({ parent: root.current!, doc: current.current, extensions: [
      history(), lineNumbers(), EditorView.lineWrapping, keymap.of([...completionKeymap, ...defaultKeymap, ...historyKeymap]),
      EditorView.contentAttributes.of({ "aria-label": "Edit file" }),
      isMarkdown ? markdown() : [], story ? autocompletion({ override: [suggest] }) : [],
      EditorView.updateListener.of(event => { if (event.docChanged) {
        current.current = event.state.doc.toString();
        change(current.current);
      } }),
    ] });
    return () => { lifetime.abort(); view.destroy(); };
  }, [client, story, isMarkdown, change]);
  return <>
    <div class="sys-code" ref={root} />
    <small>{story ? "Type {{ for story macros." : "Choose a story to complete macros as you type."}</small>
    <Problem error={error} />
  </>;
}

function Pins({ client, story, path }: SectionProps & { path: string }) {
  const pages=usePages();
  const agents=useGet<Page<Agent>>(client,"/agents"+query({limit:200,cursor:pages.cursor}));
  const pins = useGet<{ roles: string[] }>(client, "/files/pins" + query({ ...story, path }));
  const [draft, set] = useState<string[]>();
  const roles = draft ?? pins.data?.roles;
  const [saving,pending]=useState(false);
  useUnsavedChanges(!!draft,saving);
  if (!agents.data) return <ReadStatus {...agents} label="Agents" />;
  if (!agents.data.items.length) return <p>No agents are available to pin this file to.</p>;
  if (!roles) return <ReadStatus {...pins} label="Pinned agents" />;
  return <div class="stack">
    <div class="sys-grid">{agents.data.items.map(row => <Checks key={row.role} label={agentName(row)}
      selected={roles.includes(row.role)} change={enabled => set(enabled ? [...roles, row.role] : roles.filter(r => r !== row.role))} />)}</div>
    <PageButtons {...pages} next={agents.data.nextCursor}/>
    <Action disabled={!draft} perform={async ()=>{
      pending(true);
      try {
        await client.write("/files/pins",{...story,path,roles},undefined,"PUT");
        set(undefined);
        pins.refresh();
      } finally {pending(false);}
    }} done="Pins saved">Save pins</Action>
  </div>;
}


const modeOptions=[["append","Append Supplement"],["replace","Full Override (Replace)"]] as const;
type Mode=typeof modeOptions[number][0];
type Obligation={kind:string;mustLock?:boolean;requiresFreshLock?:string;when?:{field:string;op:string;value:unknown}};
type ReviewInput=SectionProps & {path:string;layer:Layer;content:string;mode:Mode;enabled:boolean};
function ModePicker({mode,change,path}:{mode:Mode;change(mode:Mode):void;path:string}) {
  return <div class="stack">
    {path===".prompts/studio.json" ? <span class="pill">Full Override (Replace) · Complete prompt configuration</span> :
      <div class="row" role="group" aria-label="Composition mode">{modeOptions.map(([value,label])=>
        <button type="button" key={value} aria-pressed={value===mode} onClick={()=>change(value)}>{label}</button>)}</div>}
    <small>{mode==="append" ? "Adds your supplement after inherited guidance. Write only what you want to add." :
      "Replaces all inherited guidance at this path. Include everything you want to keep."}</small>
  </div>;
}
function useReview({client,story,path,layer,content,mode,enabled}:ReviewInput) {
  const workflow=enabled && /^workflows\/[a-zA-Z0-9_.-]+\.md$/.test(path);
  const macros=enabled && !!story && /\.md$/i.test(path) && content.includes("{{");
  const inherited=workflow && mode==="append" && !/^\uFEFF?---[ \t]*\r?\n/.test(content);
  const parent=layer==="branch" ? {worldId:story?.worldId} : layer==="world" ? {} : {layer:"shipped"};
  const source=filePath+query({...parent,path,full:true});
  const base=useRead(async signal=>{
    if (!inherited) return "";
    try {
      const row=await client.get<Chunk>(source,signal);
      return row.off ? "" : row.content;
    } catch(error) {
      if (error instanceof StudioError && error.error.code==="not_found") return "";
      throw error;
    }
  },[client,source,inherited]);
  const check=useRead(async signal=>{
    if (!workflow || inherited && base.data===undefined) return;
    const text=inherited && base.data ? base.data+"\n\n"+content : content;
    return client.write<{workflowObligations:Obligation[]}>("/guidance/workflows/validate",{path,content:text},signal);
  },[client,workflow,path,content,inherited,base.data],280);
  const macro=useRead(async signal=>{
    if (!macros || !story) return;
    const response=await client.write<{results:{diagnostics:{severity:string;message:string}[]}[]}>(
      "/worlds/"+id(story.worldId)+"/macros/evaluate",{branchId:story.branchId,surface:"markdown_prose",
        template:content,audiences:["omniscient"]},signal);
    return response.results.flatMap(r=>r.diagnostics.filter(d=>d.severity==="error"));
  },[client,story,macros,content],350);
  const rules=check.data?.workflowObligations;
  const details=check.error instanceof StudioError ? check.error.error.details as
    {field?:string;line?:number;remedy?:string}|undefined : undefined;
  const feedback=<div class="stack" aria-live="polite">
    {workflow && (base.error ? <ReadStatus {...base} label="Inherited workflow"/> :
      details?.field ? <p role="alert">{path} · {labels[layer]} · Line {details.line} · {words(details.field,"Field")} ·
        {" "}{words(details.remedy ?? "","Check the workflow header.")}</p> :
      check.error ? <ReadStatus {...check} label="Workflow validation"/> :
      !rules ? <small>Checking workflow…</small> : <div class="row">
        {!rules.some(r=>r.kind==="BeatOutline") && <span class="pill">No outline gate</span>}
        {rules.map(rule=><>
          <span class="pill" data-tone="info">{rule.mustLock || rule.requiresFreshLock ? "Locked " : ""}
            {words(rule.kind,"Artifact")} required</span>
          {rule.when && <span class="pill">{rule.when.field==="beatCount" && (rule.when.op==="gt" &&
            rule.when.value===1 || rule.when.op==="gte" && rule.when.value===2) ? "Exemption: 1 beat" :
            words(rule.when.field,"Condition")+" "+rule.when.op+" "+String(rule.when.value)}</span>}
        </>)}
      </div>)}
    {macros && (macro.error ? <ReadStatus {...macro} label="Macro validation"/> : !macro.data ? <small>Checking macros…</small> :
      macro.data.length ? macro.data.map(d=><p role="alert">{words(d.message,"Check the marked macro.")}</p>) :
      <small>Macros checked</small>)}
  </div>;
  return {feedback,blocked:workflow && !rules || macros && (!macro.data || !!macro.data.length)};
}

function EditLayer({client,story,item,layer,refresh}: SectionProps & {item:Chunk;layer:Layer;refresh():void}) {
  const {path}=item;
  const original=layer===item.layer;
  const defaultMode=path===".prompts/studio.json" ? "replace" : original ? item.mode : "append";
  const [mode,setMode]=useState<Mode>(defaultMode);
  const [draft,edit]=useState<string>();
  const [off,switchOff]=useState(original && item.off);
  const [compare,show]=useState(false);
  const [version,restart]=useState(0);
  const [decision,decide]=useState<"convert"|"keep">();
  const legacy=original && item.mode==="replace" && /^\.agents\//.test(path);
  const initial=original || mode==="replace" ? item.content : "";
  const content=draft ?? initial;
  const changed=content!==initial || mode!==defaultMode || off!==(original && item.off);
  const [saving,pending]=useState(false);
  const guard=useUnsavedChanges(changed,saving);
  const review=useReview({client,story,path,content,layer,mode,enabled:!off});
  const target=useRead(async signal=>{
    if (original) return item;
    try {return await client.get<Chunk>(filePath+query({...story,path,layer}),signal);}
    catch(error) {
      if (error instanceof StudioError && error.error.code==="not_found") return null;
      throw error;
    }
  },[client,story,path,layer,item]);
  async function save(remove=false) {
    pending(true);
    try {
      await client.write(filePath,{...story,path,layer,expectedRevision:target.data?.revision,
        ...remove ? {} : {content,mode,off}},undefined,remove?"DELETE":"PUT");
      refresh();
    } finally {pending(false);}
  }
  function convert() {
    decide("convert");
    setMode("append");
    edit("");
    show(true);
  }
  return <section class="stack">
    {legacy && !decision && <aside class="callout stack" data-tone="info">
      <strong>Whole-file agent override</strong>
      <p>If this is a pre-upgrade copy, compare it with the shipped file and keep only your additions.
        Your saved file stays unchanged until you save.</p>
      <div class="row"><button onClick={()=>guard(convert)}>Bring files up to date</button>
        <button onClick={()=>decide("keep")}>Play as they are</button></div>
    </aside>}
    {decision==="convert" && <div class="stack">
      <h4>Previous whole file · Copy your changes into the supplement</h4>
      <pre>{item.content}</pre><button onClick={()=>guard(()=>{decide(undefined);edit(undefined);setMode(item.mode);})}>Cancel conversion</button>
    </div>}
    <ModePicker {...{mode,path}} change={next=>{
      if (mode===next) return;
      if (!original && draft===undefined) restart(n=>n+1);
      setMode(next);
    }}/>
    <div inert={saving}>
      <Editor key={decision==="convert" ? "convert" : version}
        {...{client,story,path}} initial={content} change={edit}/>
    </div>
    <Checks label="Turn off at this layer" selected={off} change={switchOff}/>
    {review.feedback}
    <details open={compare} onToggle={e=>show(e.currentTarget.open)}><summary>Diff vs. Shipped</summary>
      {compare && <Difference {...{client,story,path}} text={decision==="convert" ? item.content : content}/>}
    </details>
    {!original && target.data===undefined && <ReadStatus {...target} label="Destination layer"/>}
    <div class="row">
      <Action primary disabled={saving || target.data===undefined || review.blocked || original && !changed ||
        mode==="append" && !content.trim() && !off && (!original || decision==="convert")}
        confirm={!original && target.data ? "Replace the saved file at "+labels[layer]+"?" : undefined}
        perform={()=>save()}>Save {labels[layer]}</Action>
      {original && <Action disabled={saving} confirm="Remove your override and inherit the previous layer?"
        perform={()=>save(true)}>Reset to Inherited</Action>}
    </div>
  </section>;
}

function Shipped({client,story,item}:SectionProps & {item:Chunk}) {
  const review=useReview({client,story,...item,enabled:true});
  return <>{review.feedback}<pre>{item.content}</pre></>;
}

function Content({ client, story, file, refresh }: SectionProps & { file: FileInfo; refresh(): void }) {
  const { path, layer } = file;
  const [full, load] = useState(false);
  const [offsets, page] = useState<number[]>([]);
  const read = useGet<Chunk>(client, filePath + query({ ...story, path, layer, full, offset: full ? 0 : offsets.at(-1) }));
  const [target, choose] = useState<Layer>(layer === "shipped" ? "user_global" : layer);
  const [pin, show] = useState(false);
  const [preview, strip] = useState(false);
  const [copy,begin] = useState(false);
  const guard=useUnsavedChanges(false);
  const item = read.data;
  if (!item) return <ReadStatus label="File" {...read} />;
  const partial = item.nextOffset != null || (!full && offsets.length > 0);
  const targets = levels.filter(level => level !== "shipped" && (story || level === "user_global") &&
    levels.indexOf(level) >= levels.indexOf(layer));
  return <article class="sys-card stack">
    <h3>{name(file)} · {labels[layer]}</h3>
    {partial ? <>
      <div class="row">
        <p>{offsets.length ? "Page " + (offsets.length + 1) : "Showing first 64 KB"} of {size(item.byteSize)} ·</p>
        <button onClick={() => load(true)}>Load full file</button>
      </div>
      <pre>{item.content}</pre>
      <div class="row">
        {!!offsets.length && <button onClick={() => page(offsets.slice(0, -1))}>Previous page</button>}
        {item.nextOffset !== null && <button onClick={() => page([...offsets, item.nextOffset!])}>Next page</button>}
      </div>
    </> : <>
      <Choice<Layer> label="Save in" value={target} onChange={value=>guard(()=>{choose(value);begin(true);})}
        options={targets.map(t => [t, labels[t]])} />
      {layer==="shipped" && !copy ? <>
        <Shipped {...{client,story,item}}/>
        <button onClick={()=>begin(true)}>Edit a copy</button>
      </> : <EditLayer key={target} {...{client,story,item,refresh}} layer={target}/>}
    </>}
    {/(^|\/)WORLD\.md$/i.test(path) && <details onToggle={e => strip(e.currentTarget.open)}>
      <summary>WORLD.md · What reaches the Cast</summary>
      {preview && <Membrane {...{client,story,path}} />}
    </details>}
    <details onToggle={e => {if (e.currentTarget.open) show(true);}}><summary>Pin-to-Agent</summary>
      {pin && <Pins {...{ client, story, path }} />}</details>
  </article>;
}

function Membrane({ client,story,path }: SectionProps & { path:string }) {
  const read = useGet<Chunk>(client,filePath + query({ ...story,path,actorRole:"character",full:true }));
  return read.data ? <><small>Saved guidance after removing private material</small>
    <pre>{read.data.content || "No visible content"}</pre></> : <ReadStatus {...read} label="Cast preview" />;
}
function Difference({ client,story,path,text }: SectionProps & { path:string;text:string }) {
  const read = useGet<Chunk>(client,filePath + query({ ...story,path,layer:"shipped",full:true }));
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!read.data || !root.current) return;
    const editor = new EditorView({ parent:root.current,doc:text,extensions:[
      EditorView.editable.of(false),EditorView.lineWrapping,
      unifiedMergeView({original:read.data.content,mergeControls:false}),
    ] });
    return () => editor.destroy();
  },[text,read.data]);
  return read.data ? <div ref={root} class="sys-code" /> : <ReadStatus {...read} label="Shipped file" />;
}

function NewFile({ client, story, close }: SectionProps & {close(path?:string):void}) {
  const [path, name] = useState("");
  const [layer, choose] = useState<Layer>(story ? "branch" : "user_global");
  const [content, edit] = useState("");
  const [selection,setMode]=useState<Mode>("append");
  const mode=path===".prompts/studio.json" ? "replace" : selection;
  const [saving,pending]=useState(false);
  const guard=useUnsavedChanges(!!(path || content),saving);
  const safe = path.normalize("NFC") === path && !path.includes("..") && !/[\\:\x00-\x1f\x7f]/.test(path)
    && path.split("/").every(part => part.trim() && part !== "." && !part.toLowerCase().startsWith(".rph-cas-"));
  const review=useReview({client,story,path,layer,mode,content,enabled:safe});
  return <section class="sys-card stack">
    <div class="row">
      <label>Relative path<input maxLength={512} value={path} onInput={e => name(e.currentTarget.value)} /></label>
      <Choice<Layer> label="Layer" value={layer} options={levels.filter(k=>k!=="shipped" && (story || k==="user_global")).map(k => [k,labels[k]])} onChange={choose} />
    </div>
    {path && !safe && <p role="alert">Use a relative file name without empty folders or parent references.</p>}
    <ModePicker {...{mode,path}} change={setMode}/>
    <div inert={saving}><Editor {...{client,story,path}} initial="" change={edit} /></div>
    {review.feedback}
    <div class="row"><Action primary disabled={!safe || review.blocked || !content.trim()} confirm="Save this file? A copy at the same path and layer will be replaced."
      perform={async () => {
        pending(true);
        try {
          await client.write(filePath,{ ...story,path,layer,content,mode,off:false },undefined,"PUT");
          close(path);
        } finally {pending(false);}
      }}>Save new file</Action><button onClick={() => guard(()=>close())}>Cancel</button></div>
  </section>;
}

function CombinedFile({ update, change }: { update: Update; change(value: string): void }) {
  const root = useRef<HTMLDivElement>(null);
  const { mine, newShipped } = update;
  useEffect(() => {
    const editor = new EditorView({ parent: root.current!, doc: mine, extensions: [
      history(), lineNumbers(), EditorView.lineWrapping, keymap.of([...defaultKeymap, ...historyKeymap]),
      EditorView.contentAttributes.of({ "aria-label": "Combined file" }),
      unifiedMergeView({
        original: newShipped ?? "",
        mergeControls(type, apply) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = type === "reject" ? "Use shipped" : "Keep edit";
          button.onclick = apply;
          return button;
        },
      }),
      EditorView.updateListener.of(event => { if (event.docChanged) change(event.state.doc.toString()); }),
    ] });
    return () => editor.destroy();
  }, [mine, newShipped, change]);
  return <div class="sys-code" ref={root} />;
}

function Merge({ client, story, update, refresh }: SectionProps & { update: Update; refresh(): void }) {
  const { path, layer, previousShipped, mine, newShipped, revision } = update;
  const [content, edit] = useState(mine);
  const [line, mark] = useState<number>();
  const [confirm, choose] = useState(false);
  const save = useAction();
  useUnsavedChanges(content!==mine,save.busy);
  const review=useReview({client,story,path,layer,mode:update.mode,content,enabled:true});
  function resolve(action: string) {
    return save.run(async () => {
      const result = await client.write<{ conflict?: boolean; line?: number }>("/guidance/merge",
        { ...story, path, layer, expectedRevision: revision, action, content: action === "apply_merged" ? content : undefined });
      if (result.conflict) mark(result.line);
      else refresh();
    });
  }
  return <article class="sys-card stack">
    <h3>{name(update)} · {labels[layer]}</h3>
    <div class="sys-comparison">{[previousShipped, mine, newShipped].map((text, index) => <section>
      <h4>{["Shipped Previous", "Your File", "New Shipped"][index]}</h4>
      <pre>{text ?? "File absent"}</pre>
    </section>)}</div>
    {line && <p role="alert">Both versions changed near line {line}. Edit the combined file below.</p>}
    <h4>Combined file</h4>
    <small>Compare your edits with the new shipped file. Apply Merged saves your choices.</small>
    <CombinedFile update={update} change={edit} />
    {review.feedback}
    <fieldset disabled={save.busy}><div class="row">
      <button onClick={() => resolve("auto_merge")}>Auto-Merge Clean</button>
      <button class="danger" onClick={() => choose(true)}>Take Shipped</button>
      <button onClick={() => resolve("keep_mine")}>Keep Mine</button>
      <button class="primary" disabled={review.blocked} onClick={() => resolve("apply_merged")}>Apply Merged</button>
    </div>
    {confirm && <div class="row">Delete this override?
      <button onClick={() => choose(false)}>Cancel</button>
      <button class="danger" onClick={() => resolve("take_shipped")}>Confirm</button>
    </div>}</fieldset>
    <Problem error={save.error} />
  </article>;
}

export function FilesSection({ client, story }: SectionProps) {
  const guard=useUnsavedChanges(false);
  const [search, set] = useState("");
  const [layer, filter] = useState("");
  const [updates, review] = useState(false);
  const [adding, create] = useState(false);
  const [selected, open] = useState<FileInfo>();
  const pages = usePages();
  const list = useGet<Page<FileInfo & Partial<Update>>>(client, (updates ? "/files/updates" : "/guidance/artifacts") +
    query({ ...story, layer, q: search.trim(), cursor: pages.cursor, limit: updates ? 1 : 50 }), search ? 250 : 0);
  function reset() { open(undefined); pages.reset(); }
  function refresh() { reset(); list.refresh(); }
  return <section class="stack" data-draft-owner>
    <p>Shipped [Read-Only] → Global → World → Branch</p>
    <div class="sys-grid">
      <Search label="Search filenames and text" value={search} change={v => { if (updates) guard(()=>{set(v);pages.reset();}); else {set(v);pages.reset();} }} />
      <Choice label="Layer" value={layer} onChange={v => guard(()=>{ filter(v); reset(); })}
        options={[["", "All available layers"], ...levels.filter(v=>story || v==="shipped" || v==="user_global").map(v => [v, labels[v]] as const)]} />
    </div>
    <div class="row"><button onClick={() => guard(()=>{reset();review(false);create(true);})}>+ New file</button>
      <button aria-pressed={updates} onClick={() => guard(()=>{create(false);review(!updates);reset();})}>
      {updates ? "Back to files" : "Review shipped updates"}</button></div>
    {adding && <NewFile {...{client,story}} close={path => {
      create(false);
      if (path) { set(path); filter(""); review(false); refresh(); }
    }} />}
    {updates ? !list.data ? <ReadStatus {...list} label="Updates"/> :
      !list.data.items.length ? <p>No updates match this search.</p> : list.data.items.map(item => <Merge key={item.path + item.layer + item.revision} update={item as Update}
        {...{ client, story, refresh }} />) : <div class="sys-files">
        <nav aria-label="Layers">{!list.data ? <ReadStatus {...list} label="Files"/> :
          !list.data.items.length ? <p>No files match this search.</p> : levels.map(level => {
          const files = list.data!.items.filter(f => f.layer === level);
          return files.length > 0 && <details key={level} open><summary>{labels[level]}</summary>
            {files.map(f => <button class="sys-file" key={f.path} aria-pressed={selected?.path===f.path && selected.layer===f.layer} onClick={() => guard(()=>{create(false);open(f);})}>
              {name(f)} {f.layer!=="shipped" && <span class="pill">{f.off?"Off":f.mode==="replace"?"Full Override (Replace)":"Append Supplement"}</span>} <small>{size(f.byteSize)}{f.updateAvailable && " · Update available"}</small></button>)}
          </details>;
        })}</nav>
        {selected && <Content key={selected.path + selected.layer} file={selected} {...{ client, story, refresh }} />}
      </div>}
    <PageButtons {...pages} next={list.data?.nextCursor ?? null} move={cursor =>
      updates ? guard(()=>pages.move(cursor)) : pages.move(cursor)} />
  </section>;
}
