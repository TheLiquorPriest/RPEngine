// UX-SPEC §§4.1, 10–11 and API-SPEC ch. 7. A preview is valid only for the
// current inputs. The host commits exactly those inputs and owns the Undo receipt.
import { createContext, type ComponentChildren } from "preact";
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Action, Args, FormArgs, Field, NodeOf, ViewNode } from "../../blueprints/viewspec";
import { isPlainViewText } from "../../blueprints/viewspec";

export interface Receipt {
  summary: string;
  undoLabel?: string;
  undo: () => Promise<void>;
}
type PickerRow={entityId:string;displayName:string;kind:string;subtitle?:string};
type PickerField=Extract<Field,{kind:"entity_query"}>;
type PickerPage={items:PickerRow[];nextCursor?:string|null};
export interface ViewHost<Values extends FormArgs=Args> {
  asOfStateSeq?:number;
  pickEntities?(field:PickerField,q:string,cursor:string|undefined,signal:AbortSignal):Promise<PickerPage>;
  // A shell-owned receipt survives filtering, virtualization and replaced nodes.
  showReceipt?(receipt: Receipt): void;
  preview(action: NodeOf<"VerbForm">, args: Values, signal: AbortSignal): Promise<string>;
  commit(action: Action, args: Values): Promise<Receipt>;
  openEntity(id: string): void;
  openReceipt(id: string): void;
  page(cursor: string): void;
  illustration(mediaId: string): ComponentChildren;
  moveToken(id: string, parcelId: string, x: number, y: number): void;
}
export interface ViewContext {
  host: ViewHost<FormArgs>;
  readOnly?:boolean;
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

export function Dialog({ title, close, children, drawer = false, busy = false }: {
  title: string; close(): void; children: ComponentChildren; drawer?: boolean; busy?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const start = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const previous = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if ((previous instanceof HTMLElement || previous instanceof SVGElement) && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={ref} aria-labelledby={titleId} class={drawer ? "drawer" : "modal"} onCancel={e => {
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
      <button class="ghost" disabled={busy} onClick={close} aria-label="Close" type="button">×</button>
    </div>
    {children}
  </dialog>;
}

function useChange() {
  const { host } = useView();
  const [receipt, setReceipt] = useState<Receipt>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const running = useRef(false);
  async function run(action?: Action, args: FormArgs = {}) {
    if (running.current) return;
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
    } catch {
      setError(action ? "Couldn’t save this change. Review the values and try again." : "Couldn’t undo this change. Check for newer changes first.");
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  const result = <>
    {receipt && <div class="receipt row" role="status"><div><strong>Change Receipt</strong><p>{receipt.summary}</p></div>
      <button type="button" onClick={() => run()} disabled={busy}>{receipt.undoLabel ?? "Undo"}</button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </>;
  function begin() {
    setReceipt(undefined);
    setError("");
  }
  return { run, busy, result, receipt, begin };
}

export function ActionButton({ node }: { node: NodeOf<"ActionButton"> }) {
  const [open, setOpen] = useState(false);
  const { busy, result, run } = useChange();
  const confirm = node.confirm ?? (node.variant === "danger" ? { title: node.label + "?", body: "Confirm this change before continuing." } : undefined);
  const invoke = async () => {
    await run(node, node.args);
    setOpen(false);
  };
  const caption = busy ? <><span class="spinner" /> Saving…</> : node.label;
  return <div class="action">
    <button class={node.variant} type="button" aria-busy={busy} disabled={busy}
      onClick={() => confirm ? setOpen(true) : invoke()}>{caption}</button>
    {open && confirm && <Dialog busy={busy} title={confirm.title} close={() => setOpen(false)}>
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
  const estimate = typeof value === "object" && !Array.isArray(value) && value.kind === "vague";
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
      value={typeof value === "object" && !Array.isArray(value) && value.kind === "exact" ? value.value : ""} min={field.min} max={field.max} step={field.step ?? "any"}
      onInput={e => set(e.currentTarget.value ? { kind: "exact", unit: field.unit, value: e.currentTarget.valueAsNumber } : undefined)} /></label>}
  </fieldset>;
}

async function pickerPage(host:ViewHost<FormArgs>,field:PickerField,q:string,cursor:string|undefined,signal:AbortSignal) {
  if (host.pickEntities) return host.pickEntities(field,q,cursor,signal);
  const scope=location.hash.match(/^#\/w\/([^/?#]+)\/b\/([^/?#]+)/);
  if (!scope) throw new Error("Open a world to search");
  const params=new URLSearchParams({q,limit:"25"});
  if (cursor) params.set("cursor",cursor);
  if (field.entityKinds) params.set("kinds",field.entityKinds.join(","));
  if (field.blueprintTable) params.set("blueprintTable",field.blueprintTable);
  if (host.asOfStateSeq!=null) params.set("asOfStateSeq",String(host.asOfStateSeq));
  const url="/api/v1/worlds/"+scope[1]+"/branches/"+scope[2]+"/entities/picker?"+params;
  const response=await fetch(url,{signal,credentials:"same-origin",headers:{"x-rpe-veil":"down"}});
  if (!response.ok) throw new Error("Search unavailable");
  const page:PickerPage=await response.json();
  if (!Array.isArray(page.items) || page.items.some(r=>!r.displayName || !r.entityId)) throw new Error("Invalid search results");
  return page;
}

export function EntityQueryPicker({field,value,set}:Input & {field:PickerField}) {
  const {host}=useView();
  const [query,edit]=useState(""),[trail,move]=useState<string[]>([]),[retry,reload]=useState(0);
  const [page,show]=useState<PickerPage>(),[failed,fail]=useState(false);
  const [labels,name]=useState<Record<string,string>>({});
  const selected=Array.isArray(value) ? value : typeof value==="string" ? [value] : [];
  useEffect(()=>{
    const controller=new AbortController(),{signal}=controller;
    show(undefined);fail(false);
    const timer=setTimeout(()=>{
      void pickerPage(host,field,query.trim(),trail.at(-1),signal).then(data=>{
        if (!signal.aborted) show(data);
      }).catch(()=>{if (!signal.aborted) fail(true);});
    },180);
    return ()=>{controller.abort();clearTimeout(timer);};
  },[host,field,query,trail,retry]);
  function toggle(id:string,label:string) {
    const ids=selected.includes(id) ? selected.filter(s=>s!==id) : field.allowMultiple ? [...selected,id] : [id];
    name({...labels,[id]:label});
    set(ids.length ? field.allowMultiple ? ids : ids[0] : undefined);
  }
  return <fieldset class="stack"><legend>{field.label}</legend>
    <div class="row">{selected.map((id,i)=>{
      const label=labels[id] ?? page?.items.find(r=>r.entityId===id)?.displayName ?? "Selection "+(i+1);
      return <button type="button" onClick={()=>toggle(id,label)}>Remove {label} ×</button>;
    })}</div>
    <input type="search" aria-label={"Find "+field.label} placeholder={field.placeholder ?? "Search by name"}
      value={query} onInput={e=>{edit(e.currentTarget.value);move([]);}} />
    {failed ? <div role="alert">Search couldn’t load. <button type="button" onClick={()=>reload(retry+1)}>Retry</button></div>
      : !page ? <p role="status">Searching…</p> : !page.items.length ? <p>No matches. Try another name.</p> :
        page.items.map(row=><button type="button" key={row.entityId} aria-pressed={selected.includes(row.entityId)}
          onClick={()=>toggle(row.entityId,row.displayName)}>{row.displayName} · {row.kind}
          {row.subtitle && <small> — {row.subtitle}</small>}</button>)}
    <div class="row">{trail.length>0 && <button type="button" onClick={()=>move(trail.slice(0,-1))}>Previous</button>}
      {page?.nextCursor && <button type="button" onClick={()=>move([...trail,page.nextCursor!])}>Next</button>}</div>
  </fieldset>;
}

function InputField({ field, value, set }: Input) {
  const [query, setQuery] = useState("");
  switch (field.kind) {
    case "entity_query": return <EntityQueryPicker field={field} value={value} set={set} />;
    case "amount": return <AmountInput field={field} value={value} set={set} />;
    case "enum": return <fieldset><legend>{field.label}</legend><div class="row">
      {field.options.map(choice => <button type="button" aria-pressed={choice === value} onClick={() => set(choice)}>{choice}</button>)}
    </div></fieldset>;
    case "entity": return <fieldset><legend>{field.label}</legend>
      <input type="search" aria-label={`Find ${field.label}`} placeholder="Search by name" value={query} onInput={e => setQuery(e.currentTarget.value)} />
      <select aria-label={field.label} value={String(value ?? "")} required={field.required} onChange={e => set(e.currentTarget.value || undefined)}>
        <option value="">Choose…</option>
        {field.options.filter(o => o.id === value || o.label.toLowerCase().includes(query.toLowerCase()))
          .map(o => <option value={o.id}>{o.label}</option>)}
      </select>
    </fieldset>;
    case "toggle": return <button type="button" role="switch" aria-checked={!!value} onClick={() => set(!value)}>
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
    case "text": return <label>{field.label}<input value={String(value ?? "")} required={field.required} onInput={e => set(e.currentTarget.value)} /></label>;
  }
}

function ready(fields: Field[], args: FormArgs) {
  return fields.every(f => {
    const v = args[f.key];
    if (v === undefined) return !f.required;
    switch (f.kind) {
      case "amount":
      case "number": {
        if (f.kind === "amount" && typeof v === "object" && !Array.isArray(v) && v.kind === "vague") return !!v.prose.trim() && isPlainViewText(v.prose);
        const n = f.kind === "amount" && typeof v === "object" && !Array.isArray(v) && v.kind === "exact" && v.unit === f.unit ? v.value : v;
        return typeof n === "number" && Number.isFinite(n) && n >= (f.min ?? -Infinity) && n <= (f.max ?? Infinity);
      }
      case "enum": return typeof v === "string" && f.options.includes(v);
      case "entity_query": return f.allowMultiple ? Array.isArray(v) && !!v.length : typeof v==="string" && !!v;
      case "entity": return f.options.some(o => o.id === v);
      case "toggle": return typeof v === "boolean";
      case "text": return typeof v === "string" && (!f.required || !!v.trim());
    }
  });
}

export function VerbForm({ node }: { node: NodeOf<"VerbForm"> }) {
  const { host } = useView();
  const [args, setArgs] = useState<FormArgs>(node.defaults ?? {});
  const [open, setOpen] = useState(false);
  const [trial, setTrial] = useState<{ inputs: FormArgs; summary?: string }>();
  const change = useChange();
  const dry = node.previewMode === "dry_run";
  const valid = ready(node.fields, args);
  const current = trial?.inputs === args ? trial : undefined;
  useEffect(() => {
    if (!open || !dry || !valid || change.receipt) return;
    const controller = new AbortController();
    const { signal } = controller;
    void host.preview(node, args, signal).then(summary => {
      if (!signal.aborted) setTrial({ inputs: args, summary });
    }).catch(() => {
      if (!signal.aborted) setTrial({ inputs: args });
    });
    return () => controller.abort();
  }, [open, host, args, node, dry, valid, change.receipt]);
  const disabled = change.busy || !valid || (dry && !current?.summary);
  return <div class="action">
    <button class="primary" onClick={() => {
      change.begin();
      setArgs(node.defaults ?? {});
      setTrial(undefined);
      setOpen(true);
    }}>{node.triggerLabel}</button>
    {open && <Dialog drawer title={node.title} busy={change.busy} close={() => setOpen(false)}>
      {change.receipt ? <div class="fields">{change.result}<button onClick={() => setOpen(false)}>Done</button></div> :
        <form onSubmit={e => {
          e.preventDefault();
          if (!disabled) void change.run(node, args).then(ok => {
            if (ok && host.showReceipt) setOpen(false);
          });
        }}>
          <fieldset class="fields" disabled={change.busy}>
            {node.fields.map(field => <InputField key={field.key} field={field} value={args[field.key]} set={v => {
              const next = { ...args };
              if (v === undefined) delete next[field.key];
              else next[field.key] = v;
              setArgs(next);
            }} />)}
          </fieldset>
          <footer>
            {dry && <div role="status"><strong>Test Preview</strong>
              <p>{!valid ? "Check the required details to preview." : !current ? "Calculating…" :
                current.summary ?? "The preview failed. Check the values and try again."}</p>
            </div>}
            {change.result}
            <div class="row">
              {dry && <button type="button" disabled={!valid || change.busy} onClick={() => setArgs({ ...args })}>Preview</button>}
              <button class="primary" type="submit" disabled={disabled}>{change.busy ? "Saving…" : node.submitLabel}</button>
            </div>
          </footer>
        </form>}
    </Dialog>}
    {!open && change.result}
  </div>;
}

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
  const { render, host } = useView();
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
      {i.sourceReceiptRef && <button class="ghost" onClick={() => host.openReceipt(i.sourceReceiptRef!)}>View receipt ↗</button>}
    </li>)}</ol> : render([node.emptyNotice])}
    {pagination && <nav class="row" aria-label="Timeline pages">
      {pagination.previous && <button onClick={()=>host.page(pagination.previous!)}>Previous</button>}
      <span>{pagination.total ?? node.items.length} entries</span>
      {pagination.next && <button onClick={()=>host.page(pagination.next!)}>Next</button>}
    </nav>}
  </section>;
}
