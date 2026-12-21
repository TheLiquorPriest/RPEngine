// UX §7.1 and API §§2, 8, 11.1. Story settings share the live guidance
// hierarchy. Only the public pact is eligible for the player mirror.
import { useState } from "preact/hooks";
import type { SovereigntyProfile } from "../../kernel/types";
import { MacroField } from "../macros/UniformMacroEditor";
import { Action, branch, Choice, EntityPicker, id, ReadStatus, useGet, useRead, words } from "../system/controls";
import { Badges, Domains } from "./EpochForgePanel";
import {usePages,PageButtons} from "./state";
import { StudioError, collectionPage, type CollectionPage } from "./http";
import type { Workspace } from "./WorkshopPosture";

type Document = { content: string; revision?: string; layer?: string; mode?: string };
function Pact(p: Workspace & { privateNotes?: boolean }) {
  const notes = p.privateNotes;
  const path = notes ? "SHOWRUNNER_NOTES.md" : "BOUNDARIES.md";
  const endpoint = branch(p.story) + (notes ? "/showrunner-notes" : "/table-pact");
  const read = useRead(async signal => {
    try { return await p.client.get<Document>(endpoint,signal); }
    catch (error) {
      if (error instanceof StudioError && error.error.code === "not_found") return { content: "" } as Document;
      throw error;
    }
  },[endpoint,p.client]);
  const [draft, set] = useState<string>();
  const [valid, validate] = useState(false);
  const doc = read.data;
  const text = draft ?? doc?.content ?? "";
  return <section class="sys-card stack">
    <h2>{notes ? "Premise & Showrunner Notes" : "Table Pact · Session-Stable"}</h2>
    <small>{path} · Zone {notes ? 2 : 1}</small>
    <small>{notes ? "Only the Author, Narrator and GM see these themes, pacing notes and character directions." :
      "Public safety lines and agreements. Everyone at the table can read these in Play."}</small>
    {!doc ? <ReadStatus {...read} label={path} /> : <>
      <MacroField {...p} template={text} onChange={set} onValidity={validate} cacheZone={notes ? 2 : 1} fixedZone />
      <Action primary disabled={draft === undefined || !!text && !valid} done="Saved" perform={async () => {
        const common = { content: text, off: false, mode: "replace" };
        if (notes) await p.client.write(endpoint,{ ...common, expectedRevision: doc.revision },undefined,"PUT");
        else await p.client.write("/guidance/artifacts/content",{ ...common, ...p.story, layer: "branch", path,
          expectedRevision: doc.layer === "branch" && doc.mode === "replace" ? doc.revision : undefined },undefined,"PUT");
        set(undefined);
        read.refresh();
      }}>{notes ? "Save private notes" : "Publish table pact"}</Action>
    </>}
  </section>;
}

function Spectrum({ story, client }: Workspace) {
  const base = branch(story);
  const read = useGet<SovereigntyProfile & {forgedSovereignty?: SovereigntyProfile}>(client,base + "/sovereignty");
  const [draft, change] = useState<number>();
  const profile = read.data;
  if (!profile) return <ReadStatus {...read} label="Sovereignty" />;
  const value = draft ?? profile.master ?? .5;
  return <section class="sys-card stack">
    <h2>Sovereignty Spectrum</h2>
    <Badges active={profile} forged={profile.forgedSovereignty} />
    <label>Live play · {value.toFixed(2)}
      <input type="range" min="0" max="1" step="0.05" value={value} onInput={e => change(Number(e.currentTarget.value))} />
    </label>
    <div class="row">{["Cold World","Plausible Drama","Story First"].map((name,i) =>
      <button aria-pressed={value === i/2} onClick={() => change(i/2)}>{name} · {(i/2).toFixed(2)}</button>)}</div>
    <Action primary disabled={draft == null} perform={async () => {
      await client.write(base + "/sovereignty",{ master: value, domainOverrides: profile.domainOverrides,
        temporaryScope: profile.temporaryScope },undefined,"PUT");
      change(undefined);
      read.refresh();
    }}>Save live dial</Action>
    <Domains profile={profile} http={client} base={base} saved={read.refresh} />
  </section>;
}

const settings = {
  proseLength: ["Prose length","Brief","Balanced","Expansive"],
  sensoryDensity: ["Sensory density","Spare","Balanced","Lush"],
  dialogueSharpness: ["Dialogue sharpness","Soft","Balanced","Sharp"],
  povDistance: ["POV distance","Close","Balanced","Distant"],
} as const;
type Dial = keyof typeof settings;
const keys = Object.keys(settings) as Dial[];
type Style = Record<Dial,string>;
type Slot = { id: string; slot: string; zone: number; content: string; roles?: string[] };
type Config = { slots: Slot[] };
const defaults: Style = { proseLength:"Balanced", sensoryDensity:"Balanced", dialogueSharpness:"Balanced", povDistance:"Balanced" };
const active = "craft-dials", preset = "craft-preset";
function parse<T>(slot: Slot | undefined): T | undefined {
  if (!slot) return;
  try { return JSON.parse(slot.content) as T; } catch { return; }
}
function Dials({ client, story }: Workspace) {
  const path = branch(story);
  const read = useGet<Config>(client,path + "/prompt-cache-layers");
  const [draft, set] = useState<Style>();
  const [name, rename] = useState("");
  if (!read.data) return <ReadStatus label="Craft dials" {...read} />;
  const slots = read.data.slots;
  const current = slots.find(s => s.slot === active);
  const style = draft ?? parse<Style>(current) ?? defaults;
  const presets = slots.filter(s => s.slot === preset).map(s => ({ slot:s, value:parse<{name:string;style:Style}>(s) }));
  async function save(target: string, content?: object, original?: Slot) {
    const latest = await client.get<Config>(path + "/prompt-cache-layers");
    const revised = latest.slots.filter(s => s.id !== original?.id);
    // Library entries have no audience. Applying a preset sends only the
    // four typed choices to writing roles through the live prompt compiler.
    if (content) revised.push({ slot: target, content: JSON.stringify(content), zone: 1, id: original?.id ?? crypto.randomUUID(),
      roles: target === preset ? [] : ["author","co-writer","narrator","editor"] });
    await client.write(path + "/prompt-studio",{ slots: revised },undefined,"PUT");
    if (target === active) set(undefined);
    rename("");
    read.refresh();
  }
  const existing = presets.find(item => item.value?.name === name.trim());
  return <section class="sys-card stack">
    <h2>Craft Dials</h2>
    <div class="sys-grid">{keys.map(key => <Choice<string> label={settings[key][0]} value={style[key]}
      options={settings[key].slice(1).map(label => [label,label])} onChange={v => set({ ...style, [key]:v })} />)}</div>
    <Action primary perform={() => save(active,style,current)} done="Live style saved">Apply to writing roles</Action>
    <h3>Named Style Presets</h3>
    {presets.map(({ slot, value }) => value ? <div key={slot.id} class="row">
      <button onClick={() => { set(value.style); rename(value.name); }}>{value.name}</button>
      <Action confirm={"Remove " + value.name + "?"} perform={() => save(preset,undefined,slot)}>Remove</Action>
    </div> : <p role="alert">A preset needs repair in Prompt Studio.</p>)}
    <div class="row"><label>Preset name<input value={name} onInput={e => rename(e.currentTarget.value)} /></label>
      <Action disabled={!name.trim()} confirm={existing && "Replace this preset?"}
        perform={() => save(preset,{ name:name.trim(),style },existing?.slot)}>Save preset</Action></div>
  </section>;
}

type Placement = { entityId: string; pose?: unknown };
type Scene = { openingId?: string; label: string; modePreset: string; proseTemplate: string; initialClockMs: number;
  sortOrder: number; initialPlaceId?: string; initialPovEntityIds?: string[]; initialCastPlacements?: Placement[] };
const modes: Record<string,string> = {solo_play:"play",book_showrun:"showrun",vtt_table:"table",world_forge:"workshop"};
function Openings(p: Workspace) {
  const url = "/worlds/" + id(p.worldId) + "/openings";
  const pages=usePages();
  const read = useGet<CollectionPage<Scene>>(p.client,url+(pages.cursor ? "?cursor="+id(pages.cursor) : ""));
  const [draft,set] = useState<Scene>();
  const [picked,remember] = useState<Record<string,string>>({});
  const [valid,validate] = useState(false);
  const pov = draft?.initialPovEntityIds ?? [];
  const cast = draft?.initialCastPlacements ?? [];
  const saved=[...new Set([draft?.initialPlaceId,...pov,...cast.map(c=>c.entityId)].filter((key):key is string=>!!key && !picked[key]))];
  const resolved=useRead(async signal=>Object.fromEntries(await Promise.all(saved.map(async key=>{
    const record=await p.client.get<{displayName:string}>(branch(p.story)+"/entities/"+id(key)+"/quick-inspector",signal);
    return [key,record.displayName];
  }))),[p.client,url,p.branchId,JSON.stringify(saved)]);
  const names:Record<string,string>={...resolved.data,...picked};
  if (!read.data) return <ReadStatus label="Opening Scenes" {...read} />;
  const {items,nextCursor}=collectionPage(read.data);
  function update(change: Partial<Scene>) { if (draft) set({ ...draft, ...change }); }
  return <section class="sys-card stack">
    <h2>Opening Scenes · {items.length}</h2>
    <p>Choose an alternate start for a new branch. An opening has its own prose and cast.</p>
    {items.map(item => <div class="row" key={item.openingId}>
      <button onClick={() => set({ ...item, initialClockMs:Number(item.initialClockMs ?? 0), modePreset: modes[item.modePreset] ?? item.modePreset })}>{words(item.label,"Opening")}</button>
      <Action confirm={"Delete " + item.label + "?"} perform={async () => {
        await p.client.write(url + "/" + id(item.openingId!),{},undefined,"DELETE");
        if (draft?.openingId === item.openingId) set(undefined);
        read.refresh();
      }}>Delete</Action>
    </div>)}
    <PageButtons {...pages} next={nextCursor}/>
    <button onClick={() => set({ label:"", modePreset:"play", proseTemplate:"", initialClockMs:0,
      sortOrder:items.reduce((order,item)=>Math.max(order,item.sortOrder+1),0) })}>+ New opening</button>
    {draft && <div class="stack" key={draft.openingId ?? "new"}>
      <div class="sys-grid">
        <label>Scene title<input value={draft.label} onInput={e => update({label:e.currentTarget.value})} /></label>
        <Choice label="Mode" value={draft.modePreset} options={[["play","Solo Play"],["table","Table"],
          ["showrun","Showrun"],["workshop","World Forge"]]} onChange={modePreset => update({modePreset})} />
        <label>Opening date and time · UTC<input type="datetime-local" step="0.001"
          value={Number.isFinite(new Date(draft.initialClockMs).valueOf()) ? new Date(draft.initialClockMs).toISOString().slice(0,-1) : ""}
          onInput={e => update({initialClockMs:e.currentTarget.valueAsNumber})} /></label>
        <label>Order<input type="number" step="1" value={draft.sortOrder}
          onInput={e => update({sortOrder:e.currentTarget.valueAsNumber})} /></label>
      </div>
      <MacroField {...p} template={draft.proseTemplate} onValidity={validate} onChange={proseTemplate => update({proseTemplate})} />
      {resolved.error && <ReadStatus label="Saved place and character names" {...resolved}/>}
      <EntityPicker {...p} kind="place" label={"Starting place · " + (names[draft.initialPlaceId ?? ""] ??
        (draft.initialPlaceId ? "Saved place" : "Choose a place"))} choose={e => {
          remember({...names,[e.entityId]:e.canonicalName}); update({initialPlaceId:e.entityId});
        }} />
      {(["Point of view","Cast at the opening"] as const).map((label,i) => {
        const ids = i ? cast.map(c => c.entityId) : pov;
        return <div class="stack">
          <EntityPicker {...p} kind="person" label={label + " · Add character"} choose={e => {
            remember({...names,[e.entityId]:e.canonicalName});
            if (!ids.includes(e.entityId)) update(i ? {initialCastPlacements:[...cast,{entityId:e.entityId}]} :
              {initialPovEntityIds:[...pov,e.entityId]});
          }} />
          <div class="row">{ids.map((key,n) => <button onClick={() => update(i ?
            {initialCastPlacements:cast.filter(c => c.entityId !== key)} : {initialPovEntityIds:pov.filter(k => k !== key)})}>
            {names[key] ?? "Character " + (n+1)} · Remove</button>)}</div>
        </div>;
      })}
      <div class="row"><Action primary disabled={!draft.label.trim() || !!draft.proseTemplate && !valid ||
        !Number.isFinite(draft.initialClockMs) || !Number.isInteger(draft.sortOrder)} perform={async () => {
        const { openingId, label, modePreset, proseTemplate, initialPlaceId, initialClockMs, sortOrder } = draft;
        await p.client.write(openingId ? url + "/" + id(openingId) : url,
          { label, modePreset, proseTemplate, initialPlaceId: initialPlaceId ?? undefined, initialClockMs, sortOrder,
            initialPovEntityIds:draft.initialPovEntityIds,initialCastPlacements:draft.initialCastPlacements },
          undefined,openingId ? "PATCH" : "POST");
        set(undefined); read.refresh();
      }}>Save opening</Action><button onClick={() => set(undefined)}>Cancel</button></div>
    </div>}
  </section>;
}
export function StoryCraft(p: Workspace) {
  return <><Spectrum {...p} /><Pact {...p} /><Pact {...p} privateNotes /><Dials {...p} /><Openings {...p} /></>;
}
