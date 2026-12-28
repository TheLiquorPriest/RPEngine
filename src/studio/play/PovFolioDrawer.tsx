// UX §§3.4, 4.3, 5.4, 10–11 and API §§4–5, 7, 10. Request only the visible folio,
// with the authenticated perspective on every read, image and Blueprint invocation.
import { MyWorldQuickDock } from "./MyWorldQuickDock";
import { useState } from "preact/hooks";
import type { CharacterGender, KeysetPageReply } from "../../kernel/types";
import { GenderChoice } from "../components/Gender";
import type { Args } from "../../blueprints/viewspec";
import { Dialog, ViewSpecRenderer, type Receipt, type ViewHost } from "../components";
import type { ChangeReceipt } from "../workshop/client";
import { placeTitle } from "../tokens";
import { collectionPage } from "../library/client";
import { tokenMove } from "./tokenMove";
import { words, explain } from "../workshop/http";
import { PageButtons, ReadStatus, useAction, usePages, useRead } from "../workshop/state";
import { encode, type Persona, type PlayClient, type PlayPostureProps } from "./client";
import { Illustration, Plate } from "./Media";
import { useDesktop } from "./TurnActions";

import { PersonaEditor, FocalizerPicker, folioPath, type FolioView, type SceneInfo } from "./SceneTools";

interface Props {
  workspace(id:string):string;
  visible:boolean;
  povStatus?:import("preact").ComponentChildren;
  book?:boolean;
  worldId?:string;
  branchId?:string;
  readOnly?:boolean;
  embedded?:boolean;
  info?:SceneInfo;
  openClient?:PlayClient;
  createCharacter?:PlayPostureProps["createCharacter"];
  focalizer?:string;
  focus?(id:string):void;
  outline?:string[];

  client: PlayClient;
  seatId?: string;
  owner: boolean;
  veilOpen: boolean;
  onOpenReceipt?: PlayPostureProps["onOpenReceipt"];
  head: number;
  personas: readonly Persona[];
  whispers?: PlayPostureProps["whispers"];
  onOpenWiki: PlayPostureProps["onOpenWiki"];
  onSeatChange?: PlayPostureProps["onSeatChange"];
  close(): void;
  changed(): void;
  showReceipt(receipt: Receipt): void;
}
interface Person { entityId: string; canonicalName: string; placeId?: string }
interface Quest { id: string; title: string; status?: "active" | "completed" | "clue" }
interface ImageBinding { bindingId: string; mediaSha256: string; targetKind: string; pictureLedgerState?: string; caption?: string }
const slot = { hostSlot: "play.pov.folio", audiences: ["pov_actor"] } as const;

function usePage<T>(props: Props, path: string) {
  const pages = usePages();
  const qs = pages.cursor ? (path.includes("?") ? "&" : "?") + "cursor=" + encode(pages.cursor) : "";
  const read = useRead(signal => props.client.get<KeysetPageReply<T>>(path + qs, signal),
    [props.client, path, qs, props.head]);
  return { ...read, controls: <PageButtons {...pages} next={read.data?.nextCursor ?? null} /> };
}

function Location(props: Props) {
  const { client, head, seatId, personas, owner, onSeatChange } = props;
  const person=props.info?.person;
  const persona=personas.find(p=>p.seatId===seatId);
  const place=person?.data?.location;
  const pages=usePages();
  const scene=useRead(async signal=>{
    if (!place) return;
    const seen=new Set<string>();
    let cursor:string|undefined;
    for (;;) {
      const page=await collectionPage<{realityId:string;label:string}>(client,"/realities",50,cursor,signal,row=>row.realityId);
      const current=page.items.find(r=>r.realityId===person?.data?.realityId);
      if (current || !page.nextCursor) return current;
      if (seen.has(page.nextCursor)) throw Error("Scene list changed");
      cursor=page.nextCursor;
      seen.add(cursor);
    }
  },[client,place]);
  const nearby=useRead(async signal=>{
    if (!place) return;
    const query=new URLSearchParams({placeId:place.entityId,limit:"25",asOfStateSeq:String(head)});
    if (pages.cursor) query.set("cursor",pages.cursor);
    return client.get<KeysetPageReply<Person>>("/entities?"+query,signal);
  },[client,place,head,pages.cursor]);
  return <section class="stack">
    {owner && onSeatChange && personas.length > 1 ? <label class="stack" data-draft-owner>Active POV<select value={seatId}
      onChange={e => onSeatChange(e.currentTarget.value)}>
      {personas.map(p => <option value={p.seatId} key={p.seatId}>{words(p.name, "Player character")}</option>)}
    </select></label> : <h3>{words(persona?.name ?? person?.data?.displayName ?? "", "Your character")}</h3>}
    {props.povStatus}
    {persona?.outlets?.map((slot, i) => <small key={i}>{words(slot, "Persona detail")}</small>)}
    {seatId && person && !person.data ? <ReadStatus label="Character" {...person} /> : !place ?
      <p>No location has been revealed for this character.</p> : <>
        <span class="eyebrow">Location</span>
        <h3>{words(placeTitle(place.displayName,scene.data?.label) ?? "", "Current scene")}</h3>
        {scene.error && <ReadStatus label="Scene name" {...scene} />}
        {!nearby.data ? <ReadStatus label="Nearby" {...nearby}/> : <div class="row" aria-label="In this zone">
          {nearby.data.items.filter(p=>p.entityId!==seatId).map(p=><button key={p.entityId} onClick={()=>props.onOpenWiki(p.entityId)}>
            {words(p.canonicalName,"Explore in Wiki")}</button>)}
        </div>}
        <PageButtons {...pages} next={nearby.data?.nextCursor ?? null}/>
      </>}
  </section>;
}

function Journal(props: Props) {
  const journal = usePage<Quest>(props, "/play/quests?asOfStateSeq="+props.head);
  return <section class="stack">
    <h3>Quest Journal</h3>
    {!journal.data ? <ReadStatus label="Quest Journal" {...journal} /> : !journal.data.items.length ?
      <p>Discovered quests and clues will appear here as you play.</p> :
      (["active", "completed", "clue"] as const).map(status => {
        const items = journal.data!.items.filter(q => (q.status ?? "active") === status);
        return items.length ? <div class="stack" key={status}>
          <strong>{{ active: "Active", completed: "Completed", clue: "Tracked Clues" }[status]}</strong>
          {items.map(q => <p key={q.id}>{words(q.title, "Discovered quest")}</p>)}
        </div> : null;
      })}
    {journal.controls}
  </section>;
}

function Gallery(props: Props) {
  const gallery = usePage<ImageBinding>(props, "/media?limit=12&asOfStateSeq="+props.head);
  const visible = gallery.data?.items.filter(p => p.pictureLedgerState !== "lost");
  return <section class="stack"><h3>Scene Media Gallery</h3>
    {!visible ? <ReadStatus label="Scene media" {...gallery} /> : visible.length ?
      visible.map(p => <Plate key={p.bindingId} picture={{ ...p, caption: p.caption ?? words(p.targetKind, "Scene illustration") }}
        client={props.client} />) : <p>{props.book ? "No illustrations for this scene yet." : "Portraits, maps and handouts will appear when your character sees them."}</p>}
    {gallery.controls}
  </section>;
}

function Panels(props: Props) {
  const { client, seatId, head } = props;
  const pages=usePages();
  const extra=useRead(async signal=>{
    if (!pages.cursor && props.info) return;
    return client.get<KeysetPageReply<FolioView>>(folioPath(head,seatId)+(pages.cursor ? "&cursor="+encode(pages.cursor) : ""),signal);
  },[client,seatId,head,pages.cursor,!!props.info]);
  const views=!pages.cursor && props.info ? props.info.panels : extra;
  const [message, set] = useState("");
  const [selected, inspect] = useState<string>();
  const details = useRead(async signal => {
    if (!selected || !props.veilOpen) return;
    return (props.openClient ?? client).get<{ anchor: { turnSeq: number; text: string; hookChain: { summary: string }[] } }>(
      "/epistemics/inspect?receiptId=" + encode(selected), signal);
  }, [client, props.openClient, selected, props.veilOpen]);
  function host(view:FolioView,id=view.blueprintId): ViewHost {
    const invoke = (verb: string, args: Args, dryRun: boolean, signal?: AbortSignal) =>
      client.write<ChangeReceipt & { ok: boolean; dryRun: boolean; wordedPreview: string }>(
        "/blueprints/" + encode(id) + "/verbs/" + encode(verb) + "/invoke",
        { dryRun, args, expectedHeadSeq: head, audience: "pov_actor" }, signal);
    return {
      asOfStateSeq:head,worldId:props.worldId,branchId:props.branchId,realityId:views.data?.realityId,
      veil:props.veilOpen && props.openClient===client ? "open" : "down",seatId,get:client.get,
      refresh:props.changed,forBlueprint:blueprintId=>host(view,blueprintId),
      pickEntities(field,q,cursor,signal) {
        const query=new URLSearchParams({q,limit:"25",asOfStateSeq:String(head)});
        if (field.entityKinds?.length) query.set("kinds",field.entityKinds.join(","));
        if (field.blueprintTable) query.set("blueprintTable",field.blueprintTable);
        if (cursor) query.set("cursor",cursor);
        return client.get("/entities/picker?"+query,signal);
      },
      async preview(action, args, signal) {
        const result = await invoke(action.verb, args, true, signal);
        if (!result.ok) throw Error("Preview unavailable");
        return words(result.wordedPreview, "Review the choices before continuing.");
      },
      async commit(action, args) {
        const result = await invoke(action.verb, args, false);
        if (!result.ok) throw Error("Action needs approval");
        const summary = words(result.wordedSummary, "The rule was applied.");
        if (result.receiptId) props.changed();
        return { summary, undoLabel: result.receiptId ? "Undo" : "Dismiss",
          async undo() {
            if (result.receiptId) {
              await client.write("/receipts/" + encode(result.receiptId) + "/undo",
                { expectedHeadSeq: result.headSeq, realityId: result.realityId });
              props.changed();
            } else set("");
          } };
      },
      showReceipt: props.showReceipt,
      page: pages.move,
      openEntity: props.onOpenWiki,
      openReceipt: receipt => {
        if (props.onOpenReceipt) props.onOpenReceipt(receipt);
        else if (props.veilOpen) inspect(receipt);
        else set("The Veil keeps this receipt private.");
      },
      illustration: id => <Illustration client={client} hash={id} alt="Folio illustration" />,
      moveToken:tokenMove((props.openClient ?? client).write,"",head,views.data?.realityId,view.viewSpec.nodes,
        !props.readOnly && props.owner && props.veilOpen,props.changed,props.showReceipt),
    };
  }
  if (!views.data) return <ReadStatus label="Character details" {...views} />;
  return <>
    {views.data.items.map(view=>
      <ViewSpecRenderer key={view.blueprintId+":"+view.specId} host={host(view)} document={view.viewSpec}
        {...{...view,specId:view.specId ?? view.viewSpec.specId,blueprintId:view.blueprintId,entityId:seatId,
          extensions:view.extensions,extensionFaults:view.extensionFaults,asOfStateSeq:head,realityId:views.data?.realityId}}
        scope={{...slot,readOnly:!!props.readOnly}}/>)}
    {selected && <Dialog title="Change Receipt" close={() => inspect(undefined)}>
      {!details.data ? <ReadStatus label="Receipt" {...details} /> : <>
        <h3>Turn {details.data.anchor.turnSeq}</h3>
        <p>{words(details.data.anchor.text, "Recorded change")}</p>
        {details.data.anchor.hookChain.map((h, i) => <p key={i}>{words(h.summary, "Rule applied")}</p>)}
      </>}
    </Dialog>}
    {message && <p role="status">{message}</p>}
    <PageButtons {...pages} next={views.data.nextCursor}/>
  </>;
}

function CharacterLauncher(props:Props) {
  const [creating,show]=useState(false),[name,edit]=useState("");
  const [gender,choose]=useState<CharacterGender>("male");
  const action=useAction();
  return <section class="stack">
    <h3>Who will you play?</h3>
    <p>Start with a name. You can add a portrait and background later.</p>
    <button onClick={()=>show(true)}>Create Your Character</button>
    <button onClick={()=>{
      props.close();
      requestAnimationFrame(()=>document.querySelector<HTMLTextAreaElement>(".play-editor textarea")?.focus());
    }}>Play Without a Sheet (Narrator-Guided Start)</button>
    {creating && <Dialog title="Create Your Character" close={()=>show(false)} busy={action.busy}>
      <form class="stack" onSubmit={e=>{
        e.preventDefault();
        if (name.trim() && props.createCharacter) void action.run(()=>props.createCharacter!(name.trim(),gender));
      }}>
        <label>Character name<input required disabled={action.busy} value={name} onInput={e=>edit(e.currentTarget.value)}/></label>
        <GenderChoice value={gender} change={choose} disabled={action.busy}/>
        <button disabled={action.busy || !name.trim()}>Create character</button>
        {action.error && <p role="alert">{explain(action.error)}</p>}
      </form>
    </Dialog>}
  </section>;
}

function SceneRoster(props:Props) {
  return <section class="stack">
    <h3>Scene Roster</h3>{props.personas.map(p=><span key={p.seatId}>{p.name}</span>)}
    {!props.readOnly && <FocalizerPicker {...props}/>}
    <h3>Chapter Outline</h3>{props.outline?.length ? <ol>{props.outline.map(line=><li>{line}</li>)}</ol> : <p>No outline for this chapter yet.</p>}
  </section>;
}

export function PovFolioDrawer(props: Props) {
  const wide = useDesktop();
  const [persona,expand]=useState(false);
  const title=props.book ? "Scene Roster & Focalizer" : "Story Folio";
  const content = <div class="play-folio-body stack">
    {props.visible && !props.readOnly && <MyWorldQuickDock client={props.client} head={props.head} href={props.workspace}/>}
    {props.createCharacter ? <CharacterLauncher {...props}/> : props.book ? <SceneRoster {...props}/> : <>
      <Location {...props} />
      {props.seatId && <details onToggle={e=>{if (e.currentTarget.open) expand(true);}}><summary>My Persona</summary>
        {persona && <PersonaEditor key={props.seatId} {...props} actorId={props.seatId}/>}
      </details>}
    </>}
    {!props.book && !props.createCharacter && <>
      {props.seatId || props.veilOpen ? <Panels {...props} /> : <p>Choose a character to see their details.</p>}
      <Journal {...props} />
    </>}
    {!!props.whispers?.length && <section class="stack"><h3>Private Whispers</h3>
      {props.whispers.map((line, i) => <p key={i}><strong>{words(line.from, "Player")}</strong> {line.text}</p>)}
    </section>}
    <Gallery {...props} />
    <button onClick={() => props.onOpenWiki()}>Open Wiki</button>
  </div>;
  return props.embedded ? content : wide ? <aside class="play-folio">
    <div class="dialog-head row"><h2>{title}</h2><button aria-label="Close" onClick={props.close}>×</button></div>
    {content}
  </aside> : <Dialog title={title} drawer close={props.close}>{content}</Dialog>;
}
