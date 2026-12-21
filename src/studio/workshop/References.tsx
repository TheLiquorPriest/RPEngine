// UX §7.3 and API §11.1. Only the selected source is read in full. Copying
// appends to a guidance artifact and never changes the archive.
import { useState } from "preact/hooks";
import { Action, branch, Choice, count, id, PageButtons, query, ReadStatus, Search,
  useGet, usePages, words, type Page } from "../system/controls";
import type { Workspace } from "./WorkshopPosture";
type Entry = {refId:string;title:string;category:string;sourceKind:string;byteSize:number};
function Reference({ p, entry }: {p:Workspace;entry:Entry}) {
  const [layer, choose] = useState("branch");
  const [targetPath, target] = useState("WRITING.md");
  const read = useGet<{contentMd:string}>(p.client,"/worlds/" + id(p.worldId) + "/imported-references/" + id(entry.refId));
  return <article class="sys-card stack">
    <h3>{words(entry.title,"Imported text")}</h3>
    {!read.data ? <ReadStatus {...read} label="Imported text" /> : <>
      <pre>{read.data.contentMd}</pre>
      <div class="row">
        <Choice label="Layer" value={layer} options={[["branch","Branch"],["world","World"]]} onChange={choose} />
        <Choice label="Append to" value={targetPath} options={["WRITING.md","SIMULATION.md","SHOWRUNNER_NOTES.md","WORLD.md"]
          .map(path => [path,path])} onChange={target} />
        <Action primary done="Appended to guidance" perform={() => p.client.write(branch(p.story) + "/imported-reference/" +
          id(entry.refId) + "/copy-into-craft",{ layer,targetPath,mode:"append" })}>Copy into Craft / Guidance</Action>
      </div>
    </>}
  </article>;
}
export function References(p: Workspace) {
  const pages = usePages();
  const [text,set] = useState("");
  const [kind,filter] = useState("");
  const [entry,open] = useState<Entry>();
  const read = useGet<Page<Entry>>(p.client,branch(p.story) + "/imported-reference" +
    query({sourceKind:kind,q:text.trim(),cursor:pages.cursor,limit:25}),text ? 220 : 0);
  return <>
    <h2>Imported Reference · Read-only</h2>
    <div class="sys-grid">
      <Search label="Find a title or passage" value={text} change={v => { set(v); pages.reset(); open(undefined); }} />
      <Choice label="Source" value={kind} onChange={v => { filter(v); pages.reset(); open(undefined); }}
        options={[["","All sources"],["preset","Presets"],["loom_item","Writing tools"],["lumia_item","Writing styles"],
          ["imported_codex","Imported Codex"],["legacy_regex_pcre","Legacy scripts"]]} />
    </div>
    {!read.data ? <ReadStatus {...read} label="Archive" /> : <>
      {!read.data.items.length && <p>No matching references.</p>}
      <div class="sys-files">
        <nav aria-label="Archive">{read.data.items.map(row => <button class="sys-file" key={row.refId}
          aria-pressed={row.refId === entry?.refId} onClick={() => open(row)}>
          {words(row.title,"Imported text")}<small>{words(row.category,"Reference")} · {count(row.byteSize)} bytes</small>
        </button>)}</nav>
        {entry && <Reference key={entry.refId} p={p} entry={entry} />}
      </div>
      <PageButtons {...pages} next={read.data.nextCursor} move={c => { open(undefined); pages.move(c); }} />
    </>}
  </>;
}
