// UX §7.6 and API §10. The server applies the active viewer's Veil to
// both pages and image requests. Edits retain the binding's visibility.
import { useState } from "preact/hooks";
import { Action, branch, Checks, Choice, EntityPicker, id, PageButtons, query, ReadStatus, title,
  useGet, usePages, words, type EntityChoice, type Page } from "../system/controls";
import type { Workspace } from "./WorkshopPosture";

type Asset = { bindingId:string;targetKind:string;targetId:string;mediaSha256:string;expressionTag?:string;
  width:number;height:number;hasThumbnail:boolean };
function Bind({ p, path, item, close, saved }: {p:Workspace;path:string;item?:Asset;close():void;saved():void}) {
  const [file,pick] = useState<File>();
  const [entity,choose] = useState<EntityChoice>();
  const [tag,set] = useState(item?.expressionTag ?? "");
  const [kind,change] = useState(item?.targetKind ?? "entity_portrait");
  const [shared,share] = useState(false);
  const options = [["entity_portrait","Portrait"],["entity_expression","Expression"],["place_map","Place map"]] as const;
  const needsTarget = !item || kind !== item.targetKind;
  return <section class="sys-card stack">
    <h3>{item ? "Tag or bind to entity" : "Upload an image"}</h3>
    {item ? <img alt={words(item.expressionTag ?? "","Selected image")} class="media-sample"
      src={"/api/v1" + path + "/" + id(item.mediaSha256)} /> :
      <label>Image<input type="file" accept="image/jpeg,image/png,image/webp,image/gif"
        onChange={e => pick(e.currentTarget.files?.[0])} /></label>}
    <div class="sys-grid">
      <Choice label="Use as" value={kind} options={item && !options.some(([k]) => k === item.targetKind) ?
        [[item.targetKind,title(item.targetKind)],...options] : options} onChange={v => { change(v); choose(undefined); }} />
      <label>Tag · use letters, numbers or hyphens<input maxLength={128} value={tag} onInput={e => set(e.currentTarget.value)} /></label>
    </div>
    {options.some(([k]) => k === kind) && <EntityPicker {...p} kind={kind === "place_map" ? "place" : undefined}
      label={entity ? words(entity.canonicalName,"Selected") : needsTarget ? "Choose an entity" : "Change linked entity"} choose={choose} />}
    {!item && <Checks label="Make visible to all players" selected={shared} change={share} />}
    <div class="row">
      <Action primary disabled={!item && !file || needsTarget && !entity || !!tag.trim() && !/^[a-zA-Z0-9_@.:-]+$/.test(tag.trim())} perform={async () => {
        if (item) await p.client.write(path + "/" + id(item.bindingId),{ expressionTag:tag.trim() || null,
          targetKind:entity ? kind : undefined,targetId:entity?.entityId },undefined,"PATCH");
        else {
          const data = new FormData();
          data.set("file",file!);
          data.set("targetId",entity!.entityId);
          data.set("targetKind",kind);
          data.set("membraneVisibility",JSON.stringify({public:shared}));
          if (tag.trim()) data.set("expressionTag",tag.trim());
          await p.client.write(path,data);
        }
        saved();
      }}>{item ? "Save binding" : "Upload and bind"}</Action>
      {item && <Action confirm="Delete this image link? Other uses of this image will remain." perform={async () => {
        await p.client.write(path + "/" + id(item.bindingId),{},undefined,"DELETE");
        saved();
      }}>Delete</Action>}
      <button onClick={close}>Cancel</button>
    </div>
  </section>;
}
export function Gallery(p: Workspace) {
  const path = branch(p.story) + "/media";
  const pages = usePages();
  const [entity,filter] = useState<EntityChoice>();
  const [edit,select] = useState<Asset | "new">();
  const read = useGet<Page<Asset>>(p.client,path + query({limit:24,targetId:entity?.entityId,cursor:pages.cursor}));
  return <>
    <div class="row"><h2>World Media Gallery</h2><button class="primary" onClick={() => select("new")}>Upload</button>
      {entity && <button onClick={() => { filter(undefined);pages.reset(); }}>All images</button>}</div>
    <EntityPicker {...p} label={entity ? words(entity.canonicalName,"Selected") : "Filter by entity"}
      choose={e => { filter(e); pages.reset(); }} />
    {edit && <Bind key={edit === "new" ? edit : edit.bindingId} path={path} p={p} item={edit === "new" ? undefined : edit}
      close={() => select(undefined)} saved={() => { select(undefined);pages.reset();read.refresh(); }} />}
    {!read.data ? <ReadStatus {...read} label="Gallery" /> : <>
      {!read.data.items.length && <p>No images here yet.</p>}
      <div class="sys-grid">{read.data.items.map(item => <button class="stack" key={item.bindingId} onClick={() => select(item)}>
        <img class="media-sample" loading="lazy" decoding="async" alt={words(item.expressionTag ?? "",title(item.targetKind))}
          src={"/api/v1" + path + "/" + id(item.mediaSha256) + query({thumbnail:item.hasThumbnail})} />
        {title(item.targetKind)} · {words(item.expressionTag ?? "","Untagged")} · {item.width} × {item.height}
      </button>)}</div>
      <PageButtons {...pages} next={read.data.nextCursor} />
    </>}
  </>;
}
