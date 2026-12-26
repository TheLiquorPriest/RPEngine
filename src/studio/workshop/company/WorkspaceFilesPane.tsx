// UX §7.3 and API §11. Keep private desk identities separate from public
// paths. Saving a comparison always requires an explicit revision choice.
import { useState } from "preact/hooks";
import { branch, Choice, count, Dialog, EntityPicker, id, PageButtons, Problem, query, ReadStatus,
  Search, stamp, useAction, useGet, usePages, words, type EntityChoice, type Page } from "../../system/controls";
import { useUnsavedChanges } from "../../shell/SheetStack";
import { byteLength } from "../client";
import type { Workspace } from "../WorkshopPosture";

const visibility={company:"Company",shared_room:"Shared room",private_cast:"Private character desk"};
type Visibility=keyof typeof visibility;
type FileRow={path:string; visibility:Visibility; ownerSeatId?:string|null; stateSeq:number;
  updatedAtMs?:number|null; housekeepingCheckpoint:boolean; byteSize:number};
type Document=Pick<FileRow,"path"|"visibility"|"ownerSeatId"|"stateSeq"|"housekeepingCheckpoint"> & {content:string};
const short=(path:string)=>path.replace(/^(?:workspace\/)?cast\/[^/]+\//,"");
const display=(path:string)=>words(short(path),"Desk document");
const relative=(path:string)=>path.normalize("NFC")===path && !path.includes("..") && !/[\\:\x00-\x1f\x7f]/.test(path)
  && !/^(?:workspace\/)?cast\//.test(path) && path.split("/").every(part=>part.trim() && part!=="." &&
    !part.toLowerCase().startsWith(".rph-cas-"));
type FileProps={p:Workspace; url:string; finish(message?:string):void};

function Character({p,owner}:{p:Workspace;owner:string}) {
  const read=useGet<{displayName:string}>(p.client,branch(p.story)+"/entities/"+id(owner.replace(/^character:/,""))+"/quick-inspector");
  return read.data ? <strong>{words(read.data.displayName,"Character")}</strong> :
    <ReadStatus {...read} label="Desk owner"/>;
}

function Current({p,url,address,adopt}:{p:Workspace;url:string;address:{path:string;ownerSeatId?:string};
  adopt(doc:Document):void}) {
  const read=useGet<Document>(p.client,url+query(address));
  const doc=read.data;
  if (!doc) return <ReadStatus {...read} label="Latest saved document"/>;
  return <section class="stack"><h4>Current file · v{doc.stateSeq}</h4>
    <span class="pill">{visibility[doc.visibility]}</span>
    <pre>{doc.content}</pre>
    <button onClick={()=>adopt(doc)}>Use this revision as the base and keep my text</button>
    <button onClick={read.refresh}>Refresh comparison</button>
  </section>;
}

function Editor({p,url,finish,initial,person}:FileProps & {initial?:Document;person?:EntityChoice}) {
  const [base,rebase]=useState(initial);
  const [path,rename]=useState(base ? short(base.path) : "");
  const [content,edit]=useState(base?.content ?? "");
  const [scope,choose]=useState<Visibility>(base?.visibility ?? (person ? "private_cast" : "company"));
  const [owner,pick]=useState(person);
  const [checkpoint,check]=useState(base?.housekeepingCheckpoint ?? true);
  const [deleting,confirm]=useState(false);
  const [compare,show]=useState(false);
  const action=useAction();
  const privateDesk=scope==="private_cast";
  const housekeepingCheckpoint=privateDesk || checkpoint;
  const ownerSeatId=privateDesk ? base?.ownerSeatId ?? owner?.entityId : undefined;
  const address={path:base?.path ?? path,ownerSeatId};
  const changed=base ? content!==base.content || scope!==base.visibility ||
    housekeepingCheckpoint!==base.housekeepingCheckpoint : !!(path || content);
  const valid=(!!base || relative(path)) && (!privateDesk || !!ownerSeatId);
  const guard=useUnsavedChanges(changed,action.busy,valid && !deleting ? ()=>void save() : undefined);
  function save(remove=false) {
    return action.run(async ()=>{
      try {
        await p.client.write(url,{...address,visibility:scope,expectedStateSeq:base?.stateSeq ?? 0,
          housekeepingCheckpoint,content:remove ? undefined : content},undefined,remove?"DELETE":"PUT");
        finish((remove ? "Deleted " : "Saved ")+display(path)+".");
      } catch (error) {
        confirm(false);
        show(true);
        throw error;
      }
    });
  }
  return <article class="sys-card stack">
    <h3>{base ? display(path) : "New workspace file"}</h3>
    <fieldset class="stack" disabled={action.busy}>
      {!base && <>
        <label>Relative path<input value={path} maxLength={512} placeholder="dossiers/harbor.md"
          onInput={e=>{rename(e.currentTarget.value);show(false);}}/></label>
        {!!path && !relative(path) && <small role="alert">Use a relative path. Choose a character below for private files.</small>}
      </>}
      {!base || !privateDesk ? <Choice<Visibility> label="Visibility" value={scope} onChange={v=>{choose(v);show(false);}}
        options={(Object.keys(visibility) as Visibility[]).filter(k=>!base || k!=="private_cast").map(k=>[k,visibility[k]])}/> :
        <span class="pill">{visibility.private_cast}</span>}
      {privateDesk && <>
        {base && ownerSeatId ? <Character p={p} owner={ownerSeatId}/> :
          <EntityPicker {...p} kind="person" label={owner ? words(owner.canonicalName,"Change character") : "Choose character"}
            choose={next=>{pick(next);show(false);}}/>}
        <small>Peer characters barred · Company seats permitted</small>
      </>}
      <div class={compare ? "company-compare" : "stack"}>
        <label>Document · {count(byteLength(content))} bytes
          <textarea value={content} rows={16} onInput={e=>edit(e.currentTarget.value)}/></label>
        {compare && valid && <Current {...{p,url,address}} adopt={doc=>{
          rebase(doc);choose(doc.visibility);show(false);
        }}/>}
      </div>
      <label class="row"><input type="checkbox" checked={housekeepingCheckpoint} disabled={privateDesk}
        onChange={e=>check(e.currentTarget.checked)}/>Save edits as housekeeping checkpoint</label>
      <small>{privateDesk ? "Character private desk (always checkpointed)" :
        housekeepingCheckpoint ? "Keep these edits across narrative swipes." : "These edits will follow story history."}</small>
      <div class="row">
        <button class="primary" disabled={!valid || !changed} onClick={()=>save()}>{action.busy?"Working…":"Save file"}</button>
        {base && <button onClick={()=>show(!compare)}>{compare?"Close comparison":"Compare latest"}</button>}
        {base && <button onClick={()=>confirm(true)}>Delete file</button>}
        <button onClick={()=>guard(()=>finish())}>Close</button>
      </div>
    </fieldset>
    <Problem error={action.error}/>
    {deleting && <Dialog title="Delete this document?" busy={action.busy} close={()=>confirm(false)}>
      <p>{display(path)} will be removed from the workspace.</p>
      <div class="row"><button disabled={action.busy} onClick={()=>confirm(false)}>Cancel</button>
        <button class="danger" disabled={action.busy} onClick={()=>save(true)}>Delete file</button></div>
    </Dialog>}
  </article>;
}
function OpenFile({row,...props}:FileProps & {row:FileRow}) {
  const read=useGet<Document>(props.p.client,props.url+query({path:row.path,
    ownerSeatId:row.visibility==="private_cast" ? row.ownerSeatId ?? undefined : undefined}));
  return read.data ? <Editor {...props} initial={read.data}/> : <ReadStatus {...read} label="Document"/>;
}

export function WorkspaceFilesPane(p:Workspace) {
  const [q,search]=useState("");
  const [owner,pick]=useState<EntityChoice>();
  const [file,open]=useState<FileRow|"new">();
  const [notice,report]=useState("");
  const guard=useUnsavedChanges(false);
  const pages=usePages();
  const root=branch(p.story)+"/workspace-files";
  const read=useGet<Page<FileRow>>(p.client,root+query({ownerSeatId:owner?.entityId,q:q.trim(),cursor:pages.cursor,limit:30}),q ? 180 : 0);
  function finish(message?:string) {
    open(undefined);
    if (message) {report(message);pages.reset();read.refresh();}
  }
  function filter(next?:EntityChoice) {
    guard(()=>{open(undefined);pick(next);pages.reset();});
  }
  const props={p,url:root+"/content",finish};
  return <section class="stack" data-draft-owner>
    <h2>Workspace Files</h2>
    <p>Dossiers, rulings, notebooks and private character desks stay with this branch.</p>
    <div class="sys-grid">
      <Search label="Search file paths" value={q} change={v=>{search(v.substring(0,256));pages.reset();}}/>
      <EntityPicker {...p} kind="person" label={owner ? words(owner.canonicalName,"Private desk") : "Find a character’s desk"} choose={filter}/>
    </div>
    <div class="row">
      {owner && <button onClick={()=>filter()}>All desks</button>}
      <button onClick={()=>guard(()=>{report("");open("new");})}>New workspace file</button>
      <button onClick={read.refresh}>Refresh files</button>
    </div>
    {notice && <p role="status">{notice}</p>}
    <div class="sys-files">
      <nav aria-label="Files in this branch">
        {!read.data ? <ReadStatus {...read} label="Workspace files"/> : <>
          {!read.data.items.length && <p>No matching files. Try another path or create a file.</p>}
          {read.data.items.map(row=><button class="sys-file" key={row.path}
            aria-pressed={file!=="new" && file?.path===row.path}
            onClick={()=>guard(()=>{report("");open(row);})}>
            <strong>{display(row.path)}</strong>
            <span class="pill">{visibility[row.visibility]}</span>
            <small>{count(row.byteSize)} bytes{row.updatedAtMs ? " · "+stamp(row.updatedAtMs) : ""}</small>
            {row.housekeepingCheckpoint && <small>Housekeeping checkpoint</small>}
          </button>)}
          <PageButtons {...pages} next={read.data.nextCursor}/>
        </>}
      </nav>
      {file==="new" ? <Editor {...props} person={owner}/> :
        file && <OpenFile {...props} key={file.path} row={file}/>}
    </div>
  </section>;
}
