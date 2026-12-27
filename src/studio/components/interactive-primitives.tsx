// UX-SPEC §§4.1, 10–11 and API-SPEC ch. 7. A preview is valid only for the
// current inputs. The host commits exactly those inputs and owns the Undo receipt.
import { createContext, type ComponentChildren } from "preact";
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Action, Args, FormArgs, Field, NodeOf, ViewNode } from "../../blueprints/viewspec";
import { PinToCaseboard } from "../graphs/PinToCaseboard";
import { createHttpPlayClient } from "../play/client";
import { PermissionRequired, readPage, readWorkspaceManifest } from "./reads";
import { explain, words } from "../workshop/http";
import { isPlainViewText } from "../../blueprints/viewspec";

export interface Receipt {
  summary: string;
  undoLabel?: string;
  undo: () => Promise<void>;
}
export type PickerRow={entityId:string;displayName:string;kind:string;subtitle?:string;portraitThumbSha256?:string;
  recordId?:string;data?:Record<string,unknown>};
type PickerField=Extract<Field,{kind:"entity_query"}>;
export type PickerPage={items:PickerRow[];nextCursor?:string|null;asOfStateSeq?:number};
export interface ViewHost<Values extends FormArgs=Args> {
  asOfStateSeq?:number;
  worldId?:string;
  branchId?:string;
  realityId?:string;
  veil?:"down"|"open";
  seatId?:string;
  entityId?:string;
  povEntityId?:string;
  actingAsOfficeId?:string;
  grants?:string[];activePlaceId?:string;selectedId?:string;
  account?(id:string):{currency:string;minorUnits:number}|undefined;
  specId?:string;
  blueprintId?:string;
  get?<T>(branchPath:string,signal:AbortSignal,headers?:Record<string,string>):Promise<T>;
  refresh?():void | Promise<void>;
  forBlueprint?(blueprintId:string):ViewHost<Values>;
  moveCard?(id:string,columnId:string):Promise<Receipt>;
  retryExtension?(blueprintId:string,asOfStateSeq?:number):void | Promise<void>;
  pickEntities?(field:PickerField,q:string,cursor:string|undefined,signal:AbortSignal,asOfStateSeq?:number):Promise<PickerPage>;
  // A shell-owned receipt survives filtering, virtualization and replaced nodes.
  showReceipt?(receipt: Receipt): void;
  preview(action: NodeOf<"VerbForm">, args: Values, signal: AbortSignal): Promise<string>;
  commit(action: Action, args: Values): Promise<Receipt>;
  openEntity(id: string): void;
  openReceipt(id: string): void;
  page(cursor: string,asOfStateSeq?:number): void;
  illustration(mediaId: string): ComponentChildren;
  moveToken(id: string, parcelId: string, x: number, y: number): void | Receipt | Promise<void | Receipt>;
}
export interface ViewContext {
  host: ViewHost<FormArgs>;
  readOnly?:boolean|string;
  workspace?:boolean;
  composition?:import("./workspace").Composition;
  mobile: boolean;
  desktop: boolean;
  render: (nodes: ViewNode[]) => ComponentChildren;
}
export const View = createContext<ViewContext | undefined>(undefined);
export function useView() {
  const context = useContext(View);
  if (!context) throw Error("Mount components inside the view renderer.");
  return context;
}

export function Dialog({ title, close, children, drawer = false, busy = false,fullscreen=false }: {
  title: string; close(): void; children: ComponentChildren; drawer?: boolean; busy?: boolean; fullscreen?:boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const start = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const previous = document.activeElement;
    dialog.showModal();
    const viewport = window.visualViewport;
    const resize = () => {
      if (!viewport) return;
      dialog.style.setProperty("--panel-height", viewport.height + "px");
      dialog.style.setProperty("--panel-inset", Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) + "px");
    };
    resize();
    viewport?.addEventListener("resize", resize);
    viewport?.addEventListener("scroll", resize);
    return () => {
      viewport?.removeEventListener("resize", resize);
      viewport?.removeEventListener("scroll", resize);
      dialog.close();
      if ((previous instanceof HTMLElement || previous instanceof SVGElement) && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={ref} aria-labelledby={titleId} class={fullscreen ? "full-stage" : drawer ? "drawer" : "modal"} onCancel={e => {
    e.preventDefault();
    if (!busy) close();
  }}>
    <div class="dialog-head row">
      {drawer && <div class="grab" aria-hidden="true" onPointerDown={e => {
        start.current = e.clientY;
        e.currentTarget.setPointerCapture(e.pointerId);
      }} onPointerMove={e => {
        if (start.current !== undefined && ref.current) ref.current.style.translate = `0 ${Math.max(0, e.clientY - start.current)}px`;
      }} onLostPointerCapture={e => {
        if (ref.current) ref.current.style.translate = "";
        if (!busy && start.current !== undefined && e.clientY - start.current > 80) close();
        start.current = undefined;
      }} />}
      <h3 id={titleId}>{title}</h3>
      <button class="ghost" disabled={busy} onClick={close} aria-label={fullscreen ? "Done" : "Close"} type="button">{fullscreen ? "Done" : "×"}</button>
    </div>
    {children}
  </dialog>;
}

function useChange() {
  const { host, readOnly } = useView();
  const reason=typeof readOnly==="string" ? readOnly : readOnly ? "This view is read only. Return to the live scene to make changes." : undefined;
  const [receipt, setReceipt] = useState<Receipt>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const running = useRef(false);
  async function run(action?: Action, args: FormArgs = {}) {
    if (running.current || readOnly) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      if (action) {
        const saved = await host.commit(action, args);
        if (host.showReceipt) host.showReceipt(saved);
        else setReceipt(saved);
      }
      else if (receipt) {
        await receipt.undo();
        setReceipt(undefined);
      }
      return true;
    } catch (error) {
      setError(action ? explain(error) : "Couldn’t undo this change. Check for newer changes first.");
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  const result = <>
    {receipt && <div class="receipt row" role="status"><div><strong>Change Receipt</strong><p>{receipt.summary}</p></div>
      <button type="button" onClick={() => run()} disabled={!!readOnly || busy} title={reason}>{receipt.undoLabel ?? "Undo"}</button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </>;
  function begin() {
    setReceipt(undefined);
    setError("");
  }
  return { run, busy, result, receipt, begin, reason };
}

function Shortcut({node,primary}:{node:NodeOf<"ActionButton">;primary?:boolean}) {
  const {host,readOnly}=useView(),s=node.shortcut!;
  const [error,fail]=useState("");
  const {branchId,worldId,seatId,veil}=host;
  if (readOnly) return null;
  if (s.kind==="pin_to_caseboard" && s.ref && s.sourceKind && worldId && branchId)
    return <PinToCaseboard client={createHttpPlayClient({worldId,branchId,seatId,veilOpen:veil==="open",
      principalKind:veil==="open"?"owner":"seat_player"})} source={{sourceRef:s.ref,sourceKind:s.sourceKind,title:s.title ?? node.label}}/>;
  async function go() {
    if (s.kind==="open_mind" && s.ref) return host.openEntity(s.ref);
    const root=location.hash.match(/^#\/w\/[^/]+\/b\/[^/?]+/)?.[0];
    if (s.kind==="jump_atlas" && s.ref && root) { location.hash=root+"/world/map/"+encodeURIComponent(s.ref);return; }
    if (s.kind==="navigate") {
      if (!s.app && !s.spec && s.tab) {window.dispatchEvent(new CustomEvent("workspace-tab",{detail:s.tab}));return;}
      const {rail}=await readWorkspaceManifest(host,new AbortController().signal);
      const item=rail.find(i=>(!s.app || i.workspaceAppId===s.app) && (!s.spec || i.specId===s.spec || i.specIds?.includes(s.spec)));
      if (item && root) {
        location.hash=root+"/world/systems/"+encodeURIComponent(item.blueprintId)+"/"+encodeURIComponent(s.spec ?? item.specId)+
          (s.tab?"?tab="+encodeURIComponent(s.tab):"");
        return;
      }
    }
    throw Error("Open this workspace in Studio to continue.");
  }
  return <><button class={primary?"primary":undefined} type="button" onClick={()=>void go().catch(e=>fail(explain(e)))}>{node.label}</button>{error && <p role="alert">{error}</p>}</>;
}
export function ActionButton({ node,primary }: { node: NodeOf<"ActionButton">;primary?:boolean }) {
  const {workspace}=useView();
  if (node.shortcut) return <Shortcut node={node} primary={primary}/>;
  if (workspace || node.inspection) return <ActionDrawer primary={primary} node={{type:"VerbForm",inspection:node.inspection,triggerLabel:node.label,title:node.confirm?.title ?? node.label,
    inputSchemaRef:node.verb,verb:node.verb,audience:node.audience,fields:[],previewMode:"dry_run",submitLabel:node.label,
    defaults:node.args}} description={node.confirm?.body}/>;
  return <DirectButton node={node} primary={primary}/>;
}
function DirectButton({ node,primary }: { node: NodeOf<"ActionButton">;primary?:boolean }) {
  const [open, setOpen] = useState(false);
  const { busy, result, run, reason } = useChange();
  useEffect(()=>{if (reason) setOpen(false);},[reason]);
  const confirm = node.confirm ?? (node.variant === "danger" ? { title: node.label + "?", body: "Confirm this change before continuing." } : undefined);
  const invoke = async () => {
    await run(node, node.args);
    setOpen(false);
  };
  const caption = busy ? <><span class="spinner" /> Saving…</> : node.label;
  return <div class="action">
    <button class={primary==null ? node.variant : primary ? "primary" : "secondary"} type="button" aria-busy={busy} disabled={busy || !!reason} title={reason}
      onClick={() => confirm ? setOpen(true) : invoke()}>{caption}</button>
    {open && !reason && confirm && <Dialog busy={busy} title={confirm.title} close={() => setOpen(false)}>
      <p>{confirm.body}</p>
      <div class="row">
        <button disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
        <button disabled={busy} class={node.variant} onClick={invoke}>{caption}</button>
      </div>
    </Dialog>}
    {result}
  </div>;
}

type Input = { field: Field; value: FormArgs[string] | undefined; set(value?: FormArgs[string]): void };
function AmountInput({ field, value, set }: Input & { field: Extract<Field, { kind: "amount" }> }) {
  const estimate = typeof value === "object" && !Array.isArray(value) && "kind" in value && value.kind === "vague";
  return <fieldset><legend>{field.label}</legend>
    <div class="row">
      <button type="button" aria-pressed={!estimate} onClick={() => estimate && set()}>Exact</button>
      <button type="button" aria-pressed={estimate} onClick={() => !estimate && set({ kind: "vague", prose: "", band: "modest" })}>Estimate</button>
    </div>
    {estimate ? <>
      <label>Description<input value={value.prose} required onInput={e => set({ ...value, prose: e.currentTarget.value })} /></label>
      {!isPlainViewText(value.prose) && <small role="alert">Use plain words without markup or styles.</small>}
      <label>Approximate size<select value={value.band} onChange={e => set({ ...value, band: e.currentTarget.value as typeof value.band })}>
        {["trivial", "modest", "significant", "heavy", "ruinous"].map(b => <option value={b}>{b[0].toUpperCase() + b.slice(1)}</option>)}
      </select></label>
    </> : <label>{field.unit}<input type="number" inputMode="decimal" required={field.required}
      value={typeof value === "object" && !Array.isArray(value) && "kind" in value && value.kind === "exact" ? value.value : ""} min={field.min} max={field.max} step={field.step ?? "any"}
      onInput={e => set(e.currentTarget.value ? { kind: "exact", unit: field.unit, value: e.currentTarget.valueAsNumber } : undefined)} /></label>}
  </fieldset>;
}

async function pickerPage(host:ViewHost<FormArgs>,field:PickerField,q:string,cursor:string|undefined,signal:AbortSignal) {

  const params=new URLSearchParams({q,limit:"25"});
  if (cursor) params.set("cursor",cursor);
  if (field.entityKinds) params.set("kinds",field.entityKinds.join(","));
  if (field.blueprintTable) params.set("blueprintTable",field.blueprintTable);
  const page=host.pickEntities ? await host.pickEntities(field,q,cursor,signal,host.asOfStateSeq) :
    await readPage<PickerPage>(host,"/entities/picker",params,signal);
  if (host.asOfStateSeq!=null && page.asOfStateSeq!=null && host.asOfStateSeq!==page.asOfStateSeq) throw Error("The scene changed.");
  if (!Array.isArray(page.items) || page.items.some(r=>!r.displayName || !r.entityId && !(field.blueprintTable && r.recordId))) throw Error("Invalid search results");
  if (!field.blueprintTable) return page;
  const options=new Map<string,PickerRow>();
  for (const row of page.items) {
    if (field.key==="modifierId" && Array.isArray(row.data?.modifiers)) {
      if (host.povEntityId && row.entityId!==host.povEntityId) continue;
      for (const m of row.data.modifiers) {
        if (!m || typeof m.id!=="string" || !m.id.trim()) continue;
        const displayName=m.label ?? m.source ?? m.id;
        if (typeof displayName!=="string" || q && ![displayName,m.source].some(s=>
          typeof s==="string" && s.toLowerCase().includes(q.toLowerCase()))) continue;
        options.set(m.id,{entityId:m.id,displayName,kind:"Modifier",subtitle:row.displayName});
      }
    } else {
      const value=row.data?.[field.key];
      const entityId=typeof value==="string" ? value : row.recordId ?? row.entityId;
      options.set(entityId,{...row,entityId});
    }
  }
  return {...page,items:[...options.values()]};
}

type ChoiceField=Extract<Field,{kind:"entity_query"|"entity"}>;
export function EntityQueryPicker({field,value,set,host:provided}:Input & {field:ChoiceField;host?:ViewHost<FormArgs>}) {
  const context=useContext(View);
  const host=provided ?? context?.host;
  if (!host) throw Error("Provide a world to search.");
  const list=useId();
  const [cursorTrail,move]=useState<string[]>([]);
  const [query,edit]=useState(""),[retry,reload]=useState(0),[active,highlight]=useState(-1);
  const [page,show]=useState<PickerPage>(),[failed,fail]=useState<unknown>();
  const [labels,name]=useState<Record<string,string>>({});
  const [open,expand]=useState(()=>Array.isArray(value) ? value.length>0 : !!value);
  const selected=Array.isArray(value) ? value : typeof value==="string" ? [value] : [];
  const multiple=field.kind==="entity_query" && field.allowMultiple;
  const pin=useRef(host.asOfStateSeq);
  const cursor=cursorTrail.at(-1);
  const signature=JSON.stringify(field);
  const focused=useRef(-1);
  useLayoutEffect(()=>{
    pin.current=host.asOfStateSeq;
    move([]);show(undefined);name({});
  },[host.asOfStateSeq,host.seatId,host.realityId,host.veil,host.worldId,host.branchId,signature]);
  useEffect(()=>{
    const controller=new AbortController(),{signal}=controller;
    show(undefined);fail(undefined);focused.current=-1;highlight(-1);
    if (!open) return;
    if (field.kind==="entity") {
      const matches=field.options.filter(o=>o.label.toLowerCase().includes(query.toLowerCase()) ||
        o.id===value && !query);
      const at=cursor ? matches.findIndex(o=>o.id===cursor)+1 : 0;
      const items=matches.slice(at,at+25).map(o=>({entityId:o.id,displayName:o.label,kind:""}));
      show({items,nextCursor:at+25<matches.length ? items.at(-1)?.entityId : null});
      return;
    }
    const timer=setTimeout(()=>{
      void pickerPage({...host,asOfStateSeq:pin.current},field,query.trim(),cursor,signal).then(data=>{
        if (signal.aborted) return;
        pin.current??=data.asOfStateSeq;
        const chosen=data.items.filter(row=>selected.includes(row.entityId));
        if (chosen.length) name(current=>({...current,...Object.fromEntries(chosen.map(row=>[row.entityId,row.displayName]))}));
        show(data);
      },error=>{if (!signal.aborted) fail(error);});
    },180);
    return ()=>{controller.abort();clearTimeout(timer);};
  },[host.asOfStateSeq,host.seatId,host.realityId,host.veil,host.worldId,host.branchId,signature,query,cursor,retry,open]);
  function toggle(id:string,label:string) {
    const ids=selected.includes(id) ? selected.filter(s=>s!==id) : multiple ? [...selected,id] : [id];
    name({...labels,[id]:label});
    set(ids.length ? multiple ? ids : ids[0] : undefined);
    if (!multiple && ids.length) expand(false);
  }
  const rows=page?.items ?? [];
  return <fieldset class="stack entity-picker"><legend>{field.label}</legend>
    {!!selected.length && <div class="row">{selected.map((id,i)=>{
      const label=labels[id] ?? rows.find(r=>r.entityId===id)?.displayName ??
        (field.kind==="entity" ? field.options.find(o=>o.id===id)?.label : undefined) ?? "Selection "+(i+1);
      return <button type="button" onClick={()=>{toggle(id,label);expand(true);}}>Remove {words(label,"selection")} ×</button>;
    })}</div>}
    <input type="search" list={undefined} role="combobox" aria-label={"Find "+field.label} aria-expanded={open} aria-controls={list}
      aria-autocomplete="list" aria-activedescendant={open && rows[active] ? list+"-"+active : undefined}
      placeholder={field.kind==="entity_query" && field.placeholder || "Search by name"} value={query}
      onInput={e=>{edit(e.currentTarget.value);move([]);expand(true);}} onFocus={()=>expand(true)} onClick={()=>expand(true)}
      onKeyDown={e=>{
        if (e.key==="Escape" && open) {e.preventDefault();e.stopPropagation();expand(false);}
        if (e.key==="Enter") {
          e.preventDefault();
          const row=rows[focused.current];
          if (row && open) toggle(row.entityId,row.displayName);
          else expand(true);
        }
        if (!["ArrowDown","ArrowUp"].includes(e.key)) return;
        e.preventDefault(); expand(true);
        if (!rows.length) return;
        const next=focused.current<0 ? (e.key==="ArrowDown" ? 0 : rows.length-1) :
          (focused.current+(e.key==="ArrowDown" ? 1 : -1)+rows.length)%rows.length;
        focused.current=next;highlight(next);
        document.getElementById(list+"-"+next)?.scrollIntoView({block:"nearest"});
      }}/>
    {open && <>
      {failed ? <div role="alert">{failed instanceof PermissionRequired ? "Sign in to search." : "Search couldn’t load."}
        <button type="button" onClick={()=>reload(retry+1)}>Retry</button></div> :
        <small role="status">{!page ? "Searching…" : !rows.length ? "No matches. Try another name." : rows.length+" results"}</small>}
      <div role="listbox" id={list} aria-label={field.label} aria-multiselectable={!!multiple}>
        {rows.map((row,i)=><button type="button" key={row.entityId} id={list+"-"+i} role="option"
          aria-selected={selected.includes(row.entityId)} tabIndex={-1} data-active={active===i}
          onClick={()=>toggle(row.entityId,row.displayName)}>
          {row.portraitThumbSha256 && <span class="thumb">{host.illustration(row.portraitThumbSha256)}</span>}
          <span>{words(row.displayName,"Unnamed")} {row.kind && "· "+words(row.kind,"Record")}
            {row.subtitle && <small>{words(row.subtitle,"")}</small>}</span>
        </button>)}
      </div>
      <div class="row">{cursor && <button type="button" onClick={()=>move(cursorTrail.slice(0,-1))}>Previous</button>}
        {page?.nextCursor && <button type="button" onClick={()=>move([...cursorTrail,page.nextCursor!])}>Next</button>}</div>
    </>}
  </fieldset>;
}

// UX §13.3. Parse decimal strings directly, without a binary float round-trip.
function HumanAmount({field,value,set}:Input & {field:Extract<Field,{kind:"currency"|"percent_bps"}>}) {
  const percent=field.kind==="percent_bps";
  const code=!percent && (field.currency ?? field.unit);
  const currency=code && /^[A-Z]{3}$/.test(code) && Intl.supportedValuesOf("currency").includes(code)
    ? new Intl.NumberFormat("en-US",{style:"currency",currency:code}):undefined;
  const places=percent ? 2 : field.minorUnits ?? 2;
  const unit=percent?"%":currency?.formatToParts(0).find(p=>p.type==="currency")?.value ?? (code || "$");
  const format=(n:unknown)=>{
    if (typeof n!=="number") return "";
    const digits=Math.abs(n).toString().padStart(places+1,"0");
    const whole=digits.slice(0,digits.length-places).replace(/\B(?=(\d{3})+(?!\d))/g,",");
    const decimals=places ? "."+digits.slice(-places) : "";
    return (n<0?"-":"")+(percent?"":unit+(unit.length>1?" ":""))+whole+decimals+(percent?"%":"");
  };
  const [raw,edit]=useState(()=>format(value));
  const [bad,invalid]=useState(false);
  return <label>{field.label} {!field.label.includes(unit) && "("+unit+")"}
    <input type="text" inputMode="decimal" value={raw} required={field.required} aria-invalid={bad}
      onBlur={()=>{if (!bad) edit(format(value));}} onInput={e=>{
        const source=e.currentTarget.value.trim();
        edit(e.currentTarget.value);
        const signed=source.startsWith("-");
        let s=signed ? source.slice(1).trim() : source;
        if (percent && s.endsWith("%")) s=s.slice(0,-1).trim();
        if (code && s.startsWith(code)) s=s.slice(code.length).trim();
        else if (!percent && s.startsWith(unit)) s=s.slice(unit.length).trim();
        const [whole,frac=""]=s.split(".");
        const n=(signed?-1:1)*Number(whole.replaceAll(",","")+frac.padEnd(places,"0"));
        const ok=/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?$/.test(s) && frac.length<=places && Number.isSafeInteger(n) && (!percent || n>=0 && n<=10000);
        invalid(!ok && !!source);
        e.currentTarget.setCustomValidity(!ok && source ? "Check the amount and decimal places." : "");
        set(ok ? n : undefined);
      }}/>
    {bad && <small role="alert">{percent?"Use 0 to 100% with up to two decimals.":"Use up to "+places+" decimal places."}</small>}
  </label>;
}
function Duration({field,value,set}:Input & {field:Extract<Field,{kind:"duration"}>}) {
  const units={seconds:1000,minutes:60000,hours:3600000,days:86400000};
  const [unit,select]=useState<keyof typeof units>(field.unit ?? "minutes");
  return <fieldset><legend>{field.label}</legend><div class="row">
    <input type="number" min="0" step="any" aria-label={field.label} required={field.required}
      value={typeof value==="number"?value/units[unit]:""} onInput={e=>set(e.currentTarget.value ? Math.round(e.currentTarget.valueAsNumber*units[unit]) : undefined)}/>
    <select aria-label="Time unit" value={unit} onChange={e=>select(e.currentTarget.value as keyof typeof units)}>
      {Object.keys(units).map(u=><option value={u}>{u}</option>)}</select></div></fieldset>;
}
// A story clock is a wall clock. Keep browser edits local while a date segment
// is incomplete and read complete values on the same UTC scale as the display.
function StoryDate({field,value,set}:Input & {field:Extract<Field,{kind:"date_story"}>}) {
  const [raw,edit]=useState(()=>{
    if (typeof value!=="number") return String(value ?? "");
    const date=new Date(value);
    if (!Number.isFinite(date.getTime())) return "";
    return date.toISOString().slice(0,field.includeTime ? 23 : 10).replace(/(T\d\d:\d\d):00\.000$/,"$1").replace(/\.000$/,"");
  });
  return <label>{field.label}<input type={field.includeTime ? "datetime-local" : "date"}
    required={field.required} step="any" value={raw} onInput={e=>{
      const input=e.currentTarget,source=input.value;
      edit(source);
      if (!source) {
        if (!input.validity.badInput) set(undefined);
        return;
      }
      if (field.format!=="clock_ms") return set(source);
      const parsed=Number.isFinite(input.valueAsNumber) ? input.valueAsNumber :
        Date.parse(source+(field.includeTime ? "Z" : "T00:00:00Z"));
      if (Number.isFinite(parsed)) set(parsed);
    }}/></label>;
}
function InputField({ field, value, set }: Input) {
  switch (field.kind) {
    case "currency": case "percent_bps": return <HumanAmount {...{field,value,set}}/>;
    case "duration": return <Duration {...{field,value,set}}/>;
    case "date_story": return field.format==="story" ?
      <label>{field.label}<input required={field.required} value={String(value ?? "")} onInput={e=>set(e.currentTarget.value)}/></label> :
      <StoryDate {...{field,value,set}}/>;
    case "entity":
    case "entity_query": return <EntityQueryPicker field={field} value={value} set={set} />;
    case "amount": return <AmountInput field={field} value={value} set={set} />;
    case "enum": return <fieldset><legend>{field.label}</legend><div class="row">
      {field.options.map(choice => <button type="button" aria-pressed={choice === value} onClick={() => set(choice)}>{choice}</button>)}
    </div></fieldset>;
    case "toggle_pill":
      if (field.options) return <fieldset><legend>{field.label}</legend>{field.options.map(o=>
        <button class="pill" type="button" aria-pressed={value===o.id} onClick={()=>set(o.id)}>{o.label}</button>)}</fieldset>;
    case "toggle": return <button class="pill" type="button" role="switch" aria-checked={!!value} onClick={() => set(!value)}>
      {field.label} · {value ? "On" : "Off"}
    </button>;
    case "number": {
      const props = {
        min: field.min, max: field.max, step: field.step ?? "any", value: typeof value === "number" ? value : "",
        onInput: (e: Event) => {
          const input = e.currentTarget as HTMLInputElement;
          set(input.value ? input.valueAsNumber : undefined);
        },
      };
      return <label>{field.label} {field.slider ? <><output>{String(value ?? "")}</output><input type="range" {...props} /></> :
        <input type="number" required={field.required} {...props} />}</label>;
    }
    case "text": {
      if (/(?:^id$|I(?:d|D)s?$|_ids?$|uuid$|UUID$)/.test(field.key) || /\b(?:UUIDs?|(?:entity|record|actor|character) IDs?)\b/i.test(field.label))
        return <EntityQueryPicker field={{...field,kind:"entity_query",allowMultiple:/Ids$|_ids$/.test(field.key)}} value={value} set={set}/>;
      if (field.multiline) return <label>{field.label}<textarea placeholder={field.placeholder} required={field.required} value={String(value ?? "")} onInput={e=>set(e.currentTarget.value)}/></label>;
      return <label>{field.label}<input placeholder={field.placeholder} value={String(value ?? "")} required={field.required} onInput={e => set(e.currentTarget.value)} /></label>;
    }
  }
}

function ready(fields: Field[], args: FormArgs) {
  return fields.every(f => {
    const v = args[f.key];
    if (v === undefined) return !f.required;
    switch (f.kind) {
      case "currency": case "duration": case "percent_bps":
      case "amount":
      case "number": {
        if (f.kind === "amount" && typeof v === "object" && !Array.isArray(v) && "kind" in v && v.kind === "vague") return !!v.prose.trim() && isPlainViewText(v.prose);
        const n = f.kind === "amount" && typeof v === "object" && !Array.isArray(v) && "kind" in v && v.kind === "exact" && v.unit === f.unit ? v.value : v;
        if (f.kind==="percent_bps") return typeof n==="number" && Number.isSafeInteger(n) && n>=0 && n<=10000 &&
          n/100>=(f.minPct ?? 0) && n/100<=(f.maxPct ?? 100) && n>=(f.min ?? 0) && n<=(f.max ?? 10000) &&
          (f.stepPct==null || (n-Math.round((f.minPct ?? 0)*100))%Math.round(f.stepPct*100)===0);
        if (f.kind==="currency" && (typeof n!=="number" || !Number.isSafeInteger(n) ||
          n/10**(f.minorUnits ?? 2)<(f.minMajor ?? -Infinity) || n/10**(f.minorUnits ?? 2)>(f.maxMajor ?? Infinity))) return false;
        return typeof n === "number" && Number.isFinite(n) && n >= (f.min ?? -Infinity) && n <= (f.max ?? Infinity);
      }
      case "enum": return typeof v === "string" && f.options.includes(v);
      case "entity_query": return f.allowMultiple ? Array.isArray(v) && !!v.length : typeof v==="string" && !!v;
      case "entity": return f.options.some(o => o.id === v);
      case "date_story": return f.format==="clock_ms" ? typeof v==="number" && Number.isFinite(v) : typeof v==="string" && !!v.trim();
      case "toggle_pill": if (f.options) return f.options.some(o=>o.id===v);
      case "toggle": return typeof v === "boolean";
      case "text": return Array.isArray(v) ? !!v.length && /Ids$|_ids$/.test(f.key) : typeof v === "string" && (!f.required || !!v.trim());
    }
  });
}

export function ActionDrawer({ node,description,primary=true }: { node: NodeOf<"VerbForm">;description?:string;primary?:boolean }) {
  const { host,workspace } = useView();
  const token=(field:Field)=>field.autoBind ?? (node.audience==="pov_actor" &&
    ["actorEntityId","actorId","entityId","observerEntityId","senderEntityId","proposerEntityId"].includes(field.key) ? "$povEntityId" : undefined);
  const defaults=()=>{
    const values:FormArgs={...node.defaults};
    for (const field of node.fields) {
      if (field.kind==="toggle_pill" && !field.options && values[field.key]===undefined) values[field.key]=false;
      const amount=values[field.key];
      if (field.kind==="currency" && amount && typeof amount==="object" && "currency" in amount) values[field.key]=amount.minorUnits;
      const t=token(field);
      if (t) {
        const id=t==="$povEntityId"?host.povEntityId:t==="$selectedId"?host.selectedId:t==="$activeOfficeId"?host.actingAsOfficeId:host.activePlaceId;
        if (t==="$selectedId" && values[field.key] && values[field.key]!==t) continue;
        if (id) values[field.key]=id;
        else delete values[field.key];
      }
    }
    return values;
  };
  const [args, setArgs] = useState<FormArgs>(node.defaults ?? {});
  const [open, setOpen] = useState(false);
  const [trial, setTrial] = useState<{ inputs: FormArgs; summary?: string; key:string; error?:string }>();
  const change = useChange();
  const dry = node.inspection || workspace || node.previewMode === "dry_run";
  const accountId=args.sourceAccountId ?? args.accountId ?? args.payerAccountId ?? args.destAccountId ?? host.selectedId;
  const currentAccount=typeof accountId==="string" ? host.account?.(accountId) : undefined;
  const lookup=open && node.fields.some(f=>f.kind==="currency") && !currentAccount && typeof accountId==="string" &&
    host.get && host.specId && host.blueprintId && accountId!==host.selectedId ? accountId : undefined;
  const [account,loaded]=useState<{id:string;currency?:string;minorUnits?:number;error?:string}>();
  useEffect(()=>{
    if (!lookup) return;
    const controller=new AbortController();
    const params=new URLSearchParams({blueprintId:host.blueprintId!,currencyAccountId:lookup});
    void readPage<{currency:string;minorUnits:number;asOfStateSeq:number}>(host,"/viewspecs/"+encodeURIComponent(host.specId!),params,controller.signal)
      .then(data=>loaded({...data,id:lookup}),e=>{if (!controller.signal.aborted) loaded({id:lookup,error:explain(e)});});
    return ()=>controller.abort();
  },[lookup,host.asOfStateSeq,host.specId,host.blueprintId]);
  const scale=currentAccount ?? (lookup && lookup===account?.id ? account : undefined);
  const submitted={...args};
  const fields=node.fields.map((f):Field=>{
    if (f.kind!=="currency") return f;
    const code=args[f.currencyKey ?? "currency"];
    const prior=node.defaults?.[f.key];
    const denomination=prior && typeof prior==="object" && "currency" in prior ? prior.currency : undefined;
    const currency=scale?.currency ?? (typeof code==="string" ? code : denomination ?? f.currency ?? f.defaultCurrency ?? f.unit);
    const minorUnits=scale?.minorUnits ?? (typeof args.minorUnits==="number"?args.minorUnits:f.minorUnits ?? 2);
    const minor=args[f.key];
    if (node.amountObjects?.includes(f.key) && typeof minor==="number" && currency)
      submitted[f.key]={minorUnits:minor,currency};
    return {...f,currency,minorUnits};
  });
  const missingGrant=node.requiredAuthorityGrant && host.actingAsOfficeId && !host.grants?.includes(node.requiredAuthorityGrant);
  const missingContext=fields.find(f=>token(f) && f.required && !args[f.key]);
  const valid=!missingContext && (!lookup || !!scale?.currency) && !missingGrant && ready(fields,args) &&
    fields.every(f=>f.kind!=="currency" || args[f.key]===undefined || !node.amountObjects?.includes(f.key) || !!f.currency);
  const key=JSON.stringify([host.worldId,host.branchId,host.realityId,host.povEntityId,host.actingAsOfficeId,host.asOfStateSeq,node.verb,node.defaults,submitted,valid]);
  const current = trial?.inputs === args && trial.key===key ? trial : undefined;
  useEffect(() => {
    if (change.reason) { setOpen(false); setTrial(undefined); return; }
    if (!open || !dry || !valid || change.receipt) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer=window.setTimeout(()=>{
      void host.preview(node,submitted,signal).then(summary=>{
        if (!signal.aborted) setTrial({inputs:args,summary,key});
      }).catch(e=>{
        if (!signal.aborted) setTrial({inputs:args,error:explain(e),key});
      });
    },150);
    return ()=>{window.clearTimeout(timer);controller.abort();};
  }, [open, host, args, node, key, dry, valid, change.receipt, change.reason]);
  const disabled = !!change.reason || change.busy || !valid || (dry && !current?.summary);
  return <div class="action">
    <button class={primary?"primary":undefined} disabled={!!change.reason || change.busy} title={change.reason} onClick={() => {
      change.begin();
      setArgs(defaults());
      setTrial(undefined);
      setOpen(true);
    }}>{node.triggerLabel}</button>
    {open && !change.reason && <Dialog drawer title={node.title} busy={change.busy} close={() => setOpen(false)}>
      {change.receipt ? <div class="fields">{change.result}<button onClick={() => setOpen(false)}>Done</button></div> :
        <form onSubmit={e => {
          e.preventDefault();
          if (node.inspection) {setOpen(false);return;}
          if (!disabled) void change.run(node, submitted).then(ok => {
            if (ok && host.showReceipt) setOpen(false);
          });
        }}>
          {(description ?? node.description) && <p>{description ?? node.description}</p>}
          {lookup && !scale?.currency && <p role="status">{account?.id===lookup ? account.error : "Reading the account currency…"}</p>}
          {missingContext && <p role="alert">{token(missingContext)==="$activeOfficeId" ? "Choose an office first." :
            token(missingContext)==="$selectedId" ? "Select an entry first." :
            token(missingContext)==="$activePlaceId" ? "Choose a location first." : "Choose a viewpoint character first."}</p>}
          {missingGrant && <p role="alert">This office doesn’t have permission for this action.</p>}
          <fieldset class="fields" disabled={change.busy}>
            {fields.filter(field=>!token(field)).map(field => <div key={field.key}>
              {field.helpText && <small>{field.helpText}</small>}
              {!(field.kind==="currency" && lookup && !scale?.currency) && <InputField key={field.key+(field.kind==="currency"?String(field.minorUnits)+field.currency+accountId:"")} field={field} value={args[field.key]} set={v => {
              const next = { ...args };
              if (v === undefined) delete next[field.key];
              else next[field.key] = v;
              if (["accountId","sourceAccountId","currency","minorUnits"].includes(field.key))
                for (const f of fields) if (f.kind==="currency") delete next[f.key];
              setArgs(next);
            }} />}</div>)}
          </fieldset>
          <footer>
            {dry && <div role="status"><strong>{node.inspection ? "Result" : "Preview"}</strong>
              <p>{!valid ? "Check the required details to preview." : !current ? "Calculating…" :
                current.summary ?? current.error ?? "The preview failed. Check the values and try again."}</p>
            </div>}
            {change.result}
            <div class="row">
              {dry && <button type="button" disabled={!valid || change.busy} onClick={() => setArgs({ ...args })}>Preview</button>}
              <button class="primary" type="submit" disabled={disabled}>{node.inspection ? "Done" : change.busy ? "Saving…" : node.submitLabel}</button>
            </div>
          </footer>
        </form>}
    </Dialog>}
    {!open && change.result}
  </div>;
}

export { ActionDrawer as VerbForm };

export function ComparisonSplit({ node }: { node: NodeOf<"ComparisonSplit"> }) {
  const { mobile, render } = useView();
  const [tab, setTab] = useState(0);
  const labels = [node.leftLabel, node.rightLabel, "Differences"];
  const panels = useRef<(HTMLElement | null)[]>([]);
  return <section class="stack">
    {mobile && <div class="segments row">{labels.map((name, i) =>
      <button aria-pressed={i === tab} onClick={() => setTab(i)}>{name}</button>)}</div>}
    {(!mobile || tab === 2) && node.deltaSummary && <p class="delta">{node.deltaSummary}</p>}
    <div class="split">{[node.left, node.right].map((side, i) => {
      if (mobile && tab !== 2 && tab !== i) return null;
      const nodes = mobile && tab === 2 ? side.filter((n, k) => JSON.stringify(n) !== JSON.stringify((i ? node.left : node.right)[k])) : side;
      return <section key={i} class="stack" ref={el => { panels.current[i] = el; }} onScroll={e => {
        const target = panels.current[1 - i], here = e.currentTarget;
        if (mobile || !target) return;
        const top = here.scrollTop / Math.max(1, here.scrollHeight - here.clientHeight) * (target.scrollHeight - target.clientHeight);
        if (Math.abs(top - target.scrollTop) > 1) target.scrollTop = top;
      }}><h4>{labels[i]}</h4>{nodes.length ? render(nodes) : "No differences."}</section>;
    })}</div>
  </section>;
}

const wallTime = new Intl.DateTimeFormat("en-US", { month: "2-digit", day: "2-digit", year: "numeric", hour: "numeric", minute: "2-digit" });
export function TimelineList({ node }: { node: NodeOf<"TimelineList"> }) {
  const { render, host,composition } = useView();
  const [filter, setFilter] = useState("");
  const {pagination}=node;
  const items = node.items.filter(i => !filter || i.badges?.some(b => b.label === filter));
  return <section class="stack">
    {node.filters && <div class="row">{["", ...node.filters].map(f =>
      <button aria-pressed={f === filter} onClick={() => setFilter(f)}>{f || "All"}</button>)}</div>}
    {items.length ? <ol class="spine">{items.map(i => <li key={i.id}>
      <small>{i.storyDate} {i.wallTime !== undefined && <time>{wallTime.format(i.wallTime)}</time>}</small>
      <h4>{i.title}</h4>{i.body && <p>{i.body}</p>}
      {i.badges?.length ? render([{ type: "BadgeStrip", badges: i.badges }]) : null}
      {i.actions && render(i.actions)}
      {i.sourceReceiptRef && <button class="ghost" onClick={() => host.openReceipt(i.sourceReceiptRef!)}>View receipt ↗</button>}
    </li>)}</ol> : render([node.emptyNotice])}
    {pagination && <nav class="row" aria-label="Timeline pages">
      {composition?.previous ? <button onClick={composition.previous}>Previous</button> : pagination.previous && <button onClick={()=>host.page(pagination.previous!,host.asOfStateSeq)}>Previous</button>}
      <span>{pagination.total ?? node.items.length} entries</span>
      {pagination.next && <button onClick={()=>host.page(pagination.next!,host.asOfStateSeq)}>Next</button>}
    </nav>}
  </section>;
}
