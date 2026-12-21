// UX §§7.3, 8, 11, API §11. Read bounded pages, edit complete overrides and reconcile shipped changes explicitly.
import { useEffect, useRef, useState } from "preact/hooks";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { unifiedMergeView } from "@codemirror/merge";
import { history, historyKeymap, defaultKeymap } from "@codemirror/commands";
import { autocompletion, completionKeymap, type CompletionSource } from "@codemirror/autocomplete";
import { markdown } from "@codemirror/lang-markdown";
import { Action, Checks, Choice, count, id, PageButtons, Problem, query, ReadStatus, Search, title,
  useAction, useGet, usePages, words, type Page, type SectionProps } from "./controls";
import { type Agent, agentName } from "./AgentsProfilesSection";

const labels = { shipped: "Shipped [Read-Only]", user_global: "Global", world: "World", branch: "Branch" };
type Layer = keyof typeof labels;
const levels = Object.keys(labels) as Layer[];
type FileInfo = { path: string; layer: Layer; revision: string; byteSize: number; updateAvailable?: boolean; off: boolean };
type Chunk = FileInfo & { mode: "append" | "replace"; content: string; nextOffset: number | null };
type Update = FileInfo & { previousShipped: string | null; mine: string; newShipped: string | null };
const size = (bytes: number) => count(Math.ceil(bytes / 1024)) + " KB";
const name = (f: FileInfo) => f.path;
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
  const agents = useGet<{ items: Agent[] }>(client, "/agents");
  const pins = useGet<{ roles: string[] }>(client, "/files/pins" + query({ ...story, path }));
  const [draft, set] = useState<string[]>();
  const roles = draft ?? pins.data?.roles;
  if (!agents.data) return <ReadStatus {...agents} label="Agents" />;
  if (!agents.data.items.length) return <p>No agents are available to pin this file to.</p>;
  if (!roles) return <ReadStatus {...pins} label="Pinned agents" />;
  return <div class="stack">
    <div class="sys-grid">{agents.data.items.map(row => <Checks key={row.role} label={agentName(row)}
      selected={roles.includes(row.role)} change={enabled => set(enabled ? [...roles, row.role] : roles.filter(r => r !== row.role))} />)}</div>
    <Action perform={() => client.write("/files/pins", { ...story, path, roles }, undefined, "PUT")} done="Pins saved">Save pins</Action>
  </div>;
}

function Content({ client, story, file, refresh }: SectionProps & { file: FileInfo; refresh(): void }) {
  const { path, layer } = file;
  const [full, load] = useState(false);
  const [offsets, page] = useState<number[]>([]);
  const read = useGet<Chunk>(client, filePath + query({ ...story, path, layer, full, offset: full ? 0 : offsets.at(-1) }));
  const [target, choose] = useState<Layer>(layer === "shipped" ? "user_global" : layer);
  const [draft, edit] = useState<string>();
  const [pin, show] = useState(false);
  const [diff, compare] = useState(false);
  const [preview, strip] = useState(false);
  const [mode, setMode] = useState<string>();
  const [off, switchOff] = useState<boolean>();
  const item = read.data;
  if (!item) return <ReadStatus label="File" {...read} />;
  const request = { ...story, path, layer: target, expectedRevision: layer === target ? item.revision : undefined };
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
      <Choice<Layer> label="Save override in" value={target} onChange={choose} options={targets.map(t => [t, labels[t]])} />
      {layer === "shipped" && draft == null ? <>
        <pre>{item.content}</pre>
        <button onClick={() => edit(item.content)}>Edit a copy</button>
      </> : <>
        <Editor {...{ client, story, path }} initial={item.content} change={edit} />
        <div class="row">
          <Choice label="Use this file" value={mode ?? item.mode} onChange={setMode}
            options={[["replace","Replace inherited text"],["append","Append to inherited text"]]} />
          <Checks label="Turn off at this layer" selected={off ?? item.off} change={switchOff} />
        </div>
      </>}
      <div class="row">
        <Action primary={layer === target}
          confirm={layer !== target ? "Copy to " + labels[target] + "? This replaces any override there." : undefined}
          perform={async () => {
            await client.write(filePath, { ...request, content: draft ?? item.content,mode:mode ?? item.mode,off:off ?? item.off }, undefined, "PUT");
            refresh();
          }}>{layer === target ? "Save changes" : "Copy to override"}</Action>
        {layer !== "shipped" && layer === target && <Action confirm="Remove your override and inherit the previous layer?" perform={async () => {
          await client.write(filePath, request, undefined, "DELETE");
          refresh();
        }}>Reset to Inherited</Action>}
      </div>
    </>}
    {!partial && <details onToggle={e => compare(e.currentTarget.open)}><summary>Diff vs. Shipped</summary>
      {diff && <Difference {...{ client,story,path }} text={draft ?? item.content} />}
    </details>}
    {/(^|\/)WORLD\.md$/i.test(path) && <details onToggle={e => strip(e.currentTarget.open)}>
      <summary>WORLD.md · What reaches the Cast</summary>
      {preview && <Membrane {...{client,story,path}} />}
    </details>}
    <details onToggle={e => show(e.currentTarget.open)}><summary>Pin-to-Agent</summary>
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
  const safe = path.normalize("NFC") === path && !path.includes("..") && !/[\\:\x00-\x1f\x7f]/.test(path)
    && path.split("/").every(part => part.trim() && part !== "." && !part.toLowerCase().startsWith(".rph-cas-"));
  return <section class="sys-card stack">
    <div class="row">
      <label>Relative path<input maxLength={512} value={path} onInput={e => name(e.currentTarget.value)} /></label>
      <Choice<Layer> label="Layer" value={layer} options={levels.slice(1,story ? 4 : 2).map(k => [k,labels[k]])} onChange={choose} />
    </div>
    {path && !safe && <p role="alert">Use a relative file name without empty folders or parent references.</p>}
    <Editor {...{client,story,path}} initial="" change={edit} />
    <div class="row"><Action primary disabled={!safe} confirm="Save this file? A copy at the same path and layer will be replaced."
      perform={async () => {
        await client.write(filePath,{ ...story,path,layer,content,mode:"replace",off:false },undefined,"PUT");
        close(path);
      }}>Save new file</Action><button onClick={() => close()}>Cancel</button></div>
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
    <fieldset disabled={save.busy}><div class="row">
      <button onClick={() => resolve("auto_merge")}>Auto-Merge Clean</button>
      <button class="danger" onClick={() => choose(true)}>Take Shipped</button>
      <button onClick={() => resolve("keep_mine")}>Keep Mine</button>
      <button class="primary" onClick={() => resolve("apply_merged")}>Apply Merged</button>
    </div>
    {confirm && <div class="row">Delete this override?
      <button onClick={() => choose(false)}>Cancel</button>
      <button class="danger" onClick={() => resolve("take_shipped")}>Confirm</button>
    </div>}</fieldset>
    <Problem error={save.error} />
  </article>;
}

export function FilesSection({ client, story }: SectionProps) {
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
  return <>
    <p>Shipped [Read-Only] → Global → World → Branch</p>
    <div class="sys-grid">
      <Search label="Search filenames and text" value={search} change={v => { set(v); reset(); }} />
      <Choice label="Layer" value={layer} onChange={v => { filter(v); reset(); }}
        options={[["", "All available layers"], ...levels.slice(0, story ? 4 : 2).map(v => [v, labels[v]] as const)]} />
    </div>
    <div class="row"><button onClick={() => create(true)}>+ New file</button>
      <button aria-pressed={updates} onClick={() => { review(!updates); reset(); }}>
      {updates ? "Back to files" : "Review shipped updates"}</button></div>
    {adding && <NewFile {...{client,story}} close={path => {
      create(false);
      if (path) { set(path); filter(""); review(false); refresh(); }
    }} />}
    {!list.data ? <ReadStatus {...list} label="Files" /> : <>
      {!list.data.items.length && <p>{updates ? "No updates match this search." : "No files match this search."}</p>}
      {updates ? list.data.items.map(item => <Merge key={item.path + item.layer + item.revision} update={item as Update}
        {...{ client, story, refresh }} />) : <div class="sys-files">
        <nav aria-label="Layers">{levels.map(level => {
          const files = list.data!.items.filter(f => f.layer === level);
          return files.length > 0 && <details key={level} open><summary>{labels[level]}</summary>
            {files.map(f => <button class="sys-file" key={f.path} aria-pressed={selected === f} onClick={() => open(f)}>
              {name(f)} <small>{size(f.byteSize)}{f.updateAvailable && " · Update available"}</small></button>)}
          </details>;
        })}</nav>
        {selected && <Content key={selected.path + selected.layer} file={selected} {...{ client, story, refresh }} />}
      </div>}
      <PageButtons {...pages} next={list.data.nextCursor} move={cursor => { open(undefined); pages.move(cursor); }} />
    </>}
  </>;
}
