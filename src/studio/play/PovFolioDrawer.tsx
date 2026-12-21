// UX §§3.4, 4.3, 5.4, 10–11 and API §§4–5, 7, 10. Request only the visible folio,
// with the authenticated perspective on every read, image and Blueprint invocation.
import { useState } from "preact/hooks";
import type { KeysetPageReply } from "../../kernel/types";
import type { Args } from "../../blueprints/viewspec";
import { Dialog, ViewSpecRenderer, type Receipt, type ViewHost } from "../components";
import type { BoundView, ChangeReceipt } from "../workshop/client";
import { placeTitle } from "../tokens";
import { words } from "../workshop/http";
import { PageButtons, ReadStatus, usePages, useRead } from "../workshop/state";
import { encode, type Persona, type PlayClient, type PlayPostureProps } from "./client";
import { Illustration, Plate } from "./Media";
import { useDesktop } from "./TurnActions";

import { PersonaEditor } from "./SceneTools";

interface Props {
  book?:boolean;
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
  return { ...read, controls: <PageButtons {...pages} next={read.data?.nextCursor ?? null} />, move: pages.move };
}

function Location(props: Props) {
  const { client, head, seatId, personas, owner, onSeatChange } = props;
  const cast = useRead(signal => client.get<KeysetPageReply<Person>>("/cast?limit=100", signal), [client, head]);
  const person = cast.data?.items.find(p => p.entityId === seatId);
  const persona = personas.find(p => p.seatId === seatId);
  const site = useRead(async signal => {
    if (!person?.placeId) return;
    const [places, nearby] = await Promise.all([
      client.get<KeysetPageReply<Person>>("/places?limit=100", signal),
      client.get<KeysetPageReply<Person>>("/entities?placeId=" + encode(person.placeId), signal),
    ]);
    return { place: places.items.find(x => x.entityId === person.placeId)?.canonicalName, realityId: places.realityId,
      nearby: nearby.items.filter(n => n.entityId !== seatId) };
  }, [client, person, head]);
  const scenes = useRead(async signal => {
    if (person?.placeId) return client.get<{ realityId: string; label: string }[]>("/realities?limit=100", signal);
  }, [client, person, head]);
  const scene = scenes.data?.find(r => r.realityId === site.data?.realityId);
  return <section class="stack">
    {owner && onSeatChange && personas.length > 1 ? <label class="stack">Persona<select value={seatId}
      onChange={e => onSeatChange(e.currentTarget.value)}>
      {personas.map(p => <option value={p.seatId} key={p.seatId}>{words(p.name, "Player character")}</option>)}
    </select></label> : <h3>{words(persona?.name ?? person?.canonicalName ?? "", "Your character")}</h3>}
    {persona?.outlets?.map((slot, i) => <small key={i}>{words(slot, "Persona detail")}</small>)}
    {!cast.data ? <ReadStatus label="Character" {...cast} /> : !person?.placeId ?
      <p>No location has been revealed for this character.</p> : !site.data ? <ReadStatus label="Location" {...site} /> : <>
        <span class="eyebrow">Location</span>
        <h3>{words(placeTitle(site.data.place, scene?.label) ?? "", "Current scene")}</h3>
        {scenes.error && <ReadStatus label="Scene name" {...scenes} />}
        {site.data.nearby.length > 0 && <div class="row" aria-label="In this zone">
          {site.data.nearby.map(p => <button key={p.entityId} onClick={() => props.onOpenWiki(p.entityId)}>
            {words(p.canonicalName, "Explore in Wiki")}</button>)}
        </div>}
      </>}
  </section>;
}

function Journal(props: Props) {
  const journal = usePage<Quest>(props, "/play/quests");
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
  const gallery = usePage<ImageBinding>(props, "/media?limit=12");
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
  const views = usePage<BoundView>(props, "/viewspecs/play.pov.folio" + (seatId ? "?entityId=" + encode(seatId) : ""));
  const [message, set] = useState("");
  const [selected, inspect] = useState<string>();
  const details = useRead(async signal => {
    if (!selected || !props.veilOpen) return;
    return client.get<{ anchor: { turnSeq: number; text: string; hookChain: { summary: string }[] } }>(
      "/epistemics/inspect?receiptId=" + encode(selected), signal);
  }, [client, selected, props.veilOpen]);
  function host(id: string): ViewHost {
    const invoke = (verb: string, args: Args, dryRun: boolean, signal?: AbortSignal) =>
      client.write<ChangeReceipt & { ok: boolean; dryRun: boolean; wordedPreview: string }>(
        "/blueprints/" + encode(id) + "/verbs/" + encode(verb) + "/invoke",
        { dryRun, args, expectedHeadSeq: head, audience: "pov_actor" }, signal);
    return {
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
      page: views.move,
      openEntity: props.onOpenWiki,
      openReceipt: receipt => {
        if (props.onOpenReceipt) props.onOpenReceipt(receipt);
        else if (props.veilOpen) inspect(receipt);
        else set("The Veil keeps this receipt private.");
      },
      illustration: id => <Illustration client={client} hash={id} alt="Folio illustration" />,
      moveToken: (token, place, x, y) => {
        const pose = { placeId: place, realityId: views.data!.realityId, posM: { x, y, z: 0 } };
        void client.write("/entities/" + encode(token) + "/pose", { expectedHeadSeq: head, pose }, undefined, "PUT")
          .then(props.changed, () => set("Couldn’t move that token. Check your permissions and location."));
      },
    };
  }
  if (!views.data) return <ReadStatus label="Character details" {...views} />;
  return <>
    {views.data.items.map(({ blueprintId, viewSpec }, i) =>
      <ViewSpecRenderer key={blueprintId + i} host={host(blueprintId)} document={viewSpec} scope={slot} />)}
    {selected && <Dialog title="Change Receipt" close={() => inspect(undefined)}>
      {!details.data ? <ReadStatus label="Receipt" {...details} /> : <>
        <h3>Turn {details.data.anchor.turnSeq}</h3>
        <p>{words(details.data.anchor.text, "Recorded change")}</p>
        {details.data.anchor.hookChain.map((h, i) => <p key={i}>{words(h.summary, "Rule applied")}</p>)}
      </>}
    </Dialog>}
    {message && <p role="status">{message}</p>}
    {views.controls}
  </>;
}

function SceneRoster(props:Props) {
  const pages=usePages(),[q,find]=useState("");
  const [selection,pick]=useState<Persona>();
  const results=useRead(async signal=>{
    if (!q.trim() && props.personas.length) return;
    const params=new URLSearchParams({kinds:"person",q:q.trim(),limit:"25"});
    if (pages.cursor) params.set("cursor",pages.cursor);
    return props.client.get<KeysetPageReply<{entityId:string;displayName:string}>>("/entities/picker?"+params,signal);
  },[props.client,props.head,q,pages.cursor,!!props.personas.length],q ? 180 : 0);
  const people=results.data?.items.map(p=>({seatId:p.entityId,name:p.displayName})) ?? props.personas;
  const choices=selection && !people.some(p=>p.seatId===selection.seatId) ? [selection,...people] : people;
  return <section class="stack">
    <h3>Scene Roster</h3>{props.personas.map(p=><span key={p.seatId}>{p.name}</span>)}
    <input type="search" aria-label="Find focalizer" placeholder="Find a character" value={q}
      onInput={e=>{find(e.currentTarget.value);pages.reset();}}/>
    <label>Focalizer<select value={props.focalizer ?? ""} onChange={e=>{
      const id=e.currentTarget.value;
      pick(choices.find(p=>p.seatId===id));
      props.focus?.(id);
    }}>
      <option value="">Omniscient</option>
      {choices.map(p=><option key={p.seatId} value={p.seatId}>Close POV · {p.name}</option>)}
    </select></label>
    {results.error && <ReadStatus label="Characters" {...results}/>}
    <PageButtons {...pages} next={results.data?.nextCursor ?? null}/>
    <h3>Chapter Outline</h3>{props.outline?.length ? <ol>{props.outline.map(line=><li>{line}</li>)}</ol> : <p>No outline for this chapter yet.</p>}
  </section>;
}

export function PovFolioDrawer(props: Props) {
  const wide = useDesktop();
  const title=props.book ? "Scene Roster & Focalizer" : "Story Folio";
  const content = <div class="play-folio-body stack">
    {props.book ? <SceneRoster {...props}/> : <>
      <Location {...props} />
      {props.seatId && <details><summary>My Persona</summary>
        <PersonaEditor key={props.seatId} {...props} actorId={props.seatId}/>
      </details>}
    </>}
    {!props.book && <><Panels {...props} /><Journal {...props} /></>}
    {!!props.whispers?.length && <section class="stack"><h3>Private Whispers</h3>
      {props.whispers.map((line, i) => <p key={i}><strong>{words(line.from, "Player")}</strong> {line.text}</p>)}
    </section>}
    <Gallery {...props} />
    <button onClick={() => props.onOpenWiki()}>Open Wiki</button>
  </div>;
  return wide ? <aside class="play-folio">
    <div class="dialog-head row"><h2>{title}</h2><button aria-label="Close" onClick={props.close}>×</button></div>
    {content}
  </aside> : <Dialog title={title} drawer close={props.close}>{content}</Dialog>;
}
