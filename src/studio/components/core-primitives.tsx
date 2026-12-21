// UX-SPEC §4.1. Semantic readouts, disclosures and a measured, windowed ledger.
// The host owns paging. Sorting and collapse operate on the supplied slice.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { validateViewSpec } from "../../blueprints/viewspec";
import type { DisplayValue, NodeOf, ViewNode } from "../../blueprints/viewspec";
import { Dialog, useView, type Receipt } from "./interactive-primitives";

type Props<T extends ViewNode["type"]> = { node: NodeOf<T> };
type BadgeData = NodeOf<"BadgeStrip">["badges"][number];
type Ledger = NodeOf<"LedgerTable">;
type Entry = Ledger["rows"][number];
type Column = Ledger["columns"][number];
const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 20 });
export function displayText(value: DisplayValue) {
  if (typeof value !== "object") return String(value);
  return value.kind === "vague" ? value.prose : `${number.format(value.value)} ${value.unit}`;
}
function Value({ value, format }: { value: DisplayValue; format?: Column["format"] }) {
  if (typeof value === "object" && value.kind === "vague") {
    return <>{value.prose} <span class="pill" data-tone="warn" title={value.approxBand ?? value.band}>~est</span></>;
  }
  return <>{typeof value === "number" && format === "number" ? number.format(value) : displayText(value)}</>;
}
function Badge({ badge }: { badge: BadgeData }) {
  const [open, setOpen] = useState(false);
  const name = <>{badge.icon && <span aria-hidden="true">{badge.icon} </span>}{badge.label}</>;
  return badge.tooltip ? <span class="hint">
    <button type="button" class="pill" data-tone={badge.tone} aria-expanded={open} onClick={() => setOpen(!open)}
      onKeyDown={e => { if (e.key === "Escape") setOpen(false); }}>{name} ⓘ</button>
    {open && <span class="hint-text">{badge.tooltip}</span>}
  </span> : <span class="pill" data-tone={badge.tone}>{name}</span>;
}
export function BadgeStrip({ node }: Props<"BadgeStrip">) {
  return <div class="row badges">{node.badges.map(badge => <Badge badge={badge} />)}</div>;
}
export function MetricRow({ node }: Props<"MetricRow">) {
  const { mobile } = useView();
  const [all, setAll] = useState(false);
  const limited = mobile && node.items.length > 3;
  const items = limited ? [...node.items].sort((a, b) => Number(!!b.mobilePriority) - Number(!!a.mobilePriority)).slice(all ? 3 : 0, all ? 4 : 3) : node.items;
  return <div>
    <dl class="metrics">{items.map(i => <div>
      <dt>{i.label}</dt>
      <dd data-tone={i.tone}><Value value={i.value} /> {i.unit && <small>{i.unit}</small>}
        {i.delta !== undefined && <small> · <Value value={i.delta} /></small>}</dd>
    </div>)}</dl>
    {limited && <button class="ghost" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Main figures" : "More figures"}</button>}
  </div>;
}
export function ProgressBar({ node }: Props<"ProgressBar">) {
  const percent = (value: number) => Math.max(0, Math.min(100, value / node.max * 100)) + "%";
  const caption = node.vagueText ?? `${node.current} / ${node.max} ${node.unit ?? ""}`;
  return <div class="progress">
    <div class="row"><strong>{node.label}</strong><span>{caption}</span></div>
    <div class="track" role="progressbar" aria-label={node.label} aria-valuemin={0} aria-valuemax={node.max}
      aria-valuenow={Math.max(0, Math.min(node.current, node.max))} aria-valuetext={caption}>
      <div style={{ width: percent(node.current) }} />
      {node.thresholds?.map(t => <i data-tone={t.tone} title={String(t.at)} style={{ left: percent(t.at) }} />)}
    </div>
  </div>;
}
export function EntityLink({ node }: Props<"EntityLink">) {
  const { host } = useView();
  return <button class="ghost entity" onClick={() => host.openEntity(node.entityId)}>
    {node.aliasUsed ?? node.label} {node.kindBadge && <span class="pill">{node.kindBadge}</span>} ↗
  </button>;
}
export function KeyValueList({ node }: Props<"KeyValueList">) {
  const { host } = useView();
  return <dl class={node.dense ? "facts dense" : "facts"}>
    {node.entries.map(e => <div class={displayText(e.value).length > 28 ? "long" : ""}>
      <dt>{e.label}</dt>
      <dd data-tone={e.tone}>{e.entityRef ?
        <button class="ghost" onClick={() => host.openEntity(e.entityRef!)}><Value value={e.value} /> ↗</button> :
        <Value value={e.value} />}{e.note && <small>{e.note}</small>}</dd>
    </div>)}
  </dl>;
}
export function Callout({ node }: Props<"Callout">) {
  const { render } = useView();
  return <aside class="callout" data-tone={node.tone}>
    <h4>{node.title}</h4><p>{node.body}</p>
    {node.actions && <div class="row">{render(node.actions)}</div>}
  </aside>;
}
export function Accordion({ node }: Props<"Accordion">) {
  const { render } = useView();
  const [open, setOpen] = useState(node.defaultOpen ?? false);
  return <details open={open} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{node.summary}</summary>
    <div class="stack">{node.badge && <Badge badge={node.badge} />}{open && render(node.children)}</div>
  </details>;
}
export function EmptyNotice({ node }: Props<"EmptyNotice">) {
  const { render } = useView();
  return <div class="empty stack">
    <h4>{node.title}</h4><p>{node.body}</p>{node.primaryAction && render([node.primaryAction])}
  </div>;
}

function Diff({ diff }: { diff: NonNullable<Entry["diff"]> }) {
  return <div class="diff"><span><small>Before</small><Value value={diff.before} /></span>
    <span aria-hidden="true">→</span><span><small>After</small><Value value={diff.after} /></span></div>;
}
function compare(a: DisplayValue, b: DisplayValue) {
  const x = typeof a === "object" && a.kind === "exact" ? a.value : a;
  const y = typeof b === "object" && b.kind === "exact" ? b.value : b;
  return typeof x === "number" && typeof y === "number" ? x - y :
    displayText(a ?? "").localeCompare(displayText(b ?? ""), "en", { numeric: true });
}

function outline(rows: Entry[], sort: string, direction: number, collapsed: Set<string>) {
  const groups = new Map<string | undefined, Entry[]>();
  for (const row of rows) {
    const group = groups.get(row.parentId) ?? [];
    group.push(row);
    groups.set(row.parentId, group);
  }
  const flat: { row: Entry; depth: number; branch: boolean }[] = [];
  function add(id?: string, depth = 0) {
    const siblings = groups.get(id);
    if (!siblings) return;
    if (sort) siblings.sort((a, b) => direction * compare(a.cells[sort], b.cells[sort]));
    for (const row of siblings) {
      flat.push({ row, depth, branch: groups.has(row.id) });
      if (!collapsed.has(row.id)) add(row.id, depth + 1);
    }
  }
  add();
  return flat;
}

// Changes to word wrapping, disclosures and receipts are observed in-place. Binary
// search finds both ends of the window without visiting every row on scroll.
function useWindow(rows: ReturnType<typeof outline>, mobile: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(600);
  const sizes = useMemo(() => new Map<string, number>(), [mobile]);
  const [revision, resize] = useState(0);
  const offsets = useMemo(() => {
    const prefix = [0];
    for (const { row } of rows) prefix.push(prefix.at(-1)! + (sizes.get(row.id) ?? (mobile ? 112 : 88)));
    return prefix;
  }, [rows, sizes, mobile, revision]);
  function index(y: number) {
    let lo = 0, hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (offsets[mid + 1] <= y) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  const start = Math.max(0, index(top) - 3), end = Math.min(rows.length, index(top + height) + 4);
  useLayoutEffect(() => {
    const container = ref.current;
    if (!container) return;
    const observer = new ResizeObserver(entries => {
      let changed = false;
      for (const entry of entries) {
        const el = entry.target as HTMLElement;
        if (el === container) {
          setHeight(el.clientHeight);
          continue;
        }
        const id = el.dataset.entry!, size = el.getBoundingClientRect().height;
        if (size && sizes.get(id) !== size) {
          sizes.set(id, size);
          changed = true;
        }
      }
      if (changed) resize(r => r + 1);
    });
    observer.observe(container);
    for (const el of container.querySelectorAll("[data-entry]")) observer.observe(el);
    return () => observer.disconnect();
  }, [rows, start, end, sizes]);
  return { ref, start, end, before: offsets[start], after: offsets.at(-1)! - offsets[end], setTop };
}

function SelectedDetails({id}:{id:string}) {
  const {composition,render,readOnly}=useView();
  const [nodes,show]=useState<ViewNode[]>(),[failed,fail]=useState(false),[attempt,retry]=useState(0);
  useEffect(()=>{
    if (!composition?.detail) return;
    const controller=new AbortController();
    fail(false);
    void composition.detail(id,controller.signal).then(spec=>{
      const result=validateViewSpec(spec,{readOnly});
      if (result.ok) show(result.value.nodes);
      else fail(true);
    }).catch(()=>{if (!controller.signal.aborted) fail(true);});
    return ()=>controller.abort();
  },[id,attempt]);
  if (!composition?.detail) return null;
  if (failed) return <div role="alert">Details couldn’t load. <button onClick={()=>retry(attempt+1)}>Retry</button></div>;
  return nodes ? <>{render(nodes)}</> : <p role="status">Loading details…</p>;
}

export function LedgerTable({ node }: Props<"LedgerTable">) {
  const { render, mobile, host, composition } = useView();
  const [detail,inspect]=useState("");
  const [term,search]=useState(""),[column,choose]=useState(""),[value,filter]=useState("");
  const {columns,primaryColumn,secondaryColumn,pagination}=node;
  const remote=composition?.search;
  const key=column==="status" ? "statusKey" : column;
  const indexed=!!remote && ["statusKey","sortText","tags","uniqueKey"].includes(key);
  const selection=indexed && value ? key+"="+value : "";
  const last=useRef("");
  useEffect(()=>{
    if (!remote) return;
    const signature=term+"|"+selection;
    if (signature===(last.current || "|")) return;
    const timer=setTimeout(()=>{
      last.current=signature;
      remote({q:term.trim(),filters:indexed && value ? {[key]:value} : {}});
    },240);
    return ()=>clearTimeout(timer);
  },[term,selection]);
  const filtered=useMemo(()=>{
    const matches=(s:DisplayValue,q:string)=>displayText(s ?? "").toLowerCase().includes(q.trim().toLowerCase());
    if ((remote || !term) && (!column || !value || indexed)) return node.rows;
    return node.rows.filter(r=>(remote || !term || Object.values(r.cells).some(v=>matches(v,term))) &&
      (!column || !value || indexed || matches(r.cells[column],value))).map(r=>({...r,parentId:undefined}));
  },[term,node.rows,value,column,indexed,!!remote]);
  const [sort, setSort] = useState("");
  const [direction, setDirection] = useState(1);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const rows = useMemo(() => outline(filtered, sort, direction, collapsed), [filtered, sort, direction, collapsed]);
  const w = useWindow(rows, mobile);
  useLayoutEffect(()=>{ w.ref.current?.scrollTo(0,0);w.setTop(0); },[filtered]);
  const joined=composition?.columns ?? [];
  const extensions=composition?.actions ?? [];
  const selected=node.rows.find(r=>r.id===detail);
  const status=columns.find(c=>/^(status|statusLabel|statusKey)$/.test(c.key));
  const amount=columns.find(c=>c.format==="amount" || /^(balance|amount|price|value)(Label|Minor)?$/.test(c.key));
  const paged=!!(remote || pagination?.previous || pagination?.next || composition?.previous);
  const diff=node.rows.some(r=>r.diff);
  const count=pagination?.total ?? node.rows.length;
  const actionable=!!extensions.length || node.rows.some(r=>r.actions?.length);
  function badges(row:Entry,full=false) {
    const base=row.badge ?? ((mobile || full) && status && row.cells[status.key] ? {label:displayText(row.cells[status.key])} : undefined);
    const candidates=(composition?.badges ?? []).flatMap(p=>{
      const label=p.value(row.id);
      return label ? [{label,tooltip:p.label,tone:p.tone(row.id)}] : [];
    });
    const severity={neg:3,warn:2,info:1,pos:0};
    candidates.sort((a,b)=>(severity[b.tone ?? "pos"]-severity[a.tone ?? "pos"]));
    const seen=new Set(base ? [base.label.trim().toLowerCase()] : []);
    const extra=candidates.filter(b=>{
      const key=b.label.trim().toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const visible=full ? extra : extra.slice(0,mobile ? 1 : 2);
    if (!base && !visible.length) return null;
    return <div class="row badges">{base && <Badge badge={base}/>}{visible.map(b=><Badge badge={b}/>)}
      {!full && !mobile && extra.length>2 && <details><summary>+{extra.length-2}</summary>{extra.slice(2).map(b=><Badge badge={b}/>)}</details>}
    </div>;
  }
  const visible = rows.slice(w.start, w.end);
  function sortBy(key: string) {
    setSort(key);
    setDirection(sort === key ? -direction : 1);
    w.ref.current?.scrollTo(0, 0);
  }
  function heading({ row, branch, depth }: typeof rows[number]) {
    const folded = collapsed.has(row.id);
    return <div style={{ paddingInlineStart: Math.min(depth, 4) * 8 + "px" }}>
      {branch && <button class="tree" aria-label={`${folded ? "Expand" : "Collapse"} ${displayText(row.cells[primaryColumn])}`}
        aria-expanded={!folded} onClick={() => {
          const next = new Set(collapsed);
          if (folded) next.delete(row.id);
          else next.add(row.id);
          setCollapsed(next);
        }}>{folded ? "▸" : "▾"}</button>}
      <button class="ghost entry-title" onClick={()=>inspect(row.id)}><strong><Value value={row.cells[primaryColumn]} /></strong></button>
      {!mobile && badges(row)}
    </div>;
  }
  function actions(row:Entry,all=false) {
    const base=row.actions ?? [];
    const choices=[...base.map(a=>render([a])),...extensions.map(p=>
      <button onClick={()=>composition?.select(p,row.id)}>{p.label}</button>)];
    if (!choices.length) return null;
    return <div class="row">{all ? choices : <>{choices[0]}
      {choices.length>1 && <button aria-label="More actions" onClick={()=>inspect(row.id)}>⋯</button>}</>}</div>;
  }
  function fields(row: Entry, list: Column[]) {
    return <dl class="facts dense">{list.map(c => <div>
      <dt>{c.label}</dt><dd><Value value={row.cells[c.key] ?? "—"} format={c.format} /></dd>
    </div>)}</dl>;
  }
  const span = columns.length + Math.min(2,joined.length)+Number(diff)+Number(actionable);
  const gap = (height: number) => <tr aria-hidden="true"><td style={{ height: height + "px", padding: 0, border: 0 }} colSpan={span} /></tr>;
  return <section class="ledger stack">
    <div class="row ledger-filters">
      <input type="search" aria-label="Search entries" placeholder={!remote && paged ? "Search this page" : "Search entries"} value={term} onInput={e=>search(e.currentTarget.value)}/>
      <select aria-label="Filter by column" value={column} onChange={e=>{choose(e.currentTarget.value);filter("");}}>
        <option value="">All columns</option>{columns.map(c=><option value={c.key}>{c.label}</option>)}
      </select>
      {column && <input type="search" aria-label="Column filter" value={value} placeholder={paged && !indexed ? "Filter this page" : "Filter by value"} onInput={e=>filter(e.currentTarget.value)}/>}
    </div>
    <div class="row">
      <strong>{count} {count===1 ? "entry" : "entries"}</strong>
      {node.batchActions && render(node.batchActions)}
      {composition?.previous ? <button onClick={composition.previous}>Previous</button> : pagination?.previous && <button onClick={() => host.page(pagination.previous!,host.asOfStateSeq)}>Previous</button>}
      {pagination?.next && <button onClick={() => host.page(pagination.next!,host.asOfStateSeq)}>Next</button>}
      {mobile && !paged && <select aria-label="Sort entries" value={sort} onChange={e => sortBy(e.currentTarget.value)}>
        <option value="">Ledger order</option>{columns.map(c => <option value={c.key}>{c.label}</option>)}
      </select>}
    </div>
    {selected && <Dialog drawer title={displayText(selected.cells[primaryColumn])} close={()=>inspect("")}>
      <div class="stack fields">{badges(selected,true)}{fields(selected,columns)}
        {selected.diff && <Diff diff={selected.diff}/>}
        {[...joined,...(composition?.sections ?? [])].map(p=><div class="row">
          <strong>{p.label}</strong>{p.value(selected.id) || "—"}
          {p.specId && <button onClick={()=>composition?.select(p,selected.id)}>Open {p.label}</button>}
        </div>)}
        <SelectedDetails key={selected.id} id={selected.id}/>
        {actions(selected,true)}
      </div></Dialog>}
    {!rows.length ? term || value ? <p>No matches. Try a different search.</p> : render([node.emptyNotice]) :
      <div class="ledger-window" tabIndex={0} role="region" aria-label="Ledger entries" ref={w.ref}
        onScroll={e => w.setTop(e.currentTarget.scrollTop)}>
        {mobile ? <>
          <div style={{ height: w.before + "px" }} />
          {visible.map(item => {
            const { row } = item;
            const balance=amount ? row.cells[amount.key] : row.diff?.after;
            const subtitle=row.cells[secondaryColumn];
            const caption=joined.find(p=>p.value(row.id))?.value(row.id) ?? row.cells.custodian ?? row.cells.owner;
            return <article key={row.id} data-entry={row.id} class="ledger-card" onClick={e=>{
              if (!(e.target as Element).closest("button,summary")) inspect(row.id);
            }}>
              <div class="card-line">{heading(item)}{balance!=null && <strong><Value value={balance}/></strong>}</div>
              <div class="card-line"><span>{amount?.key!==secondaryColumn && <Value value={subtitle}/>}</span>
                {caption && <small><Value value={caption}/></small>}</div>
              {badges(row)}
              {!!row.actions?.length && actions(row)}
            </article>;
          })}
          <div style={{ height: w.after + "px" }} />
        </> : <table aria-rowcount={rows.length + 1}>
          <thead><tr>
            {columns.map(c => <th aria-sort={sort === c.key ? (direction === 1 ? "ascending" : "descending") : "none"}>
              {paged ? c.label : <button onClick={() => sortBy(c.key)}>{c.label} {sort === c.key ? (direction === 1 ? "↑" : "↓") : "↕"}</button>}
            </th>)}
            {joined.slice(0,2).map(c=><th>{c.label}</th>)}
            {diff && <th>Reconciliation</th>}{actionable && <th>Review</th>}
          </tr></thead>
          <tbody>{gap(w.before)}
            {visible.map((item, i) => <tr key={item.row.id} data-entry={item.row.id} aria-rowindex={w.start + i + 2}>
              {columns.map(c => <td style={{ textAlign: c.align }}>{c.key === primaryColumn ? heading(item) :
                <Value value={item.row.cells[c.key] ?? "—"} format={c.format} />}</td>)}
              {joined.slice(0,2).map(c=><td>{c.value(item.row.id) || "—"}</td>)}
              {diff && <td>{item.row.diff && <Diff diff={item.row.diff} />}</td>}{actionable && <td>{actions(item.row)}</td>}
            </tr>)}
            {gap(w.after)}</tbody>
        </table>}
      </div>}
  </section>;
}

// UX §4.2. Pivot a cross-tab by row on narrow screens. Cell actions remain
// attached to their own row and column in either reading order.
function Pager({pagination}:{pagination:Ledger["pagination"]}) {
  const {host,composition}=useView();
  if (!pagination) return null;
  return <nav class="row" aria-label="Pages">
    {composition?.previous ? <button onClick={composition.previous}>Previous</button> : pagination.previous && <button onClick={()=>host.page(pagination.previous!,host.asOfStateSeq)}>Previous</button>}
    {pagination.total!=null && <span>{pagination.total} entries</span>}
    {pagination.next && <button onClick={()=>host.page(pagination.next!,host.asOfStateSeq)}>Next</button>}
  </nav>;
}
export function MatrixGrid({node}:Props<"MatrixGrid">) {
  const {render,mobile}=useView();
  const [term,search]=useState(""),[selected,select]=useState("");
  const cells=useMemo(()=>new Map(node.cells.map(cell=>[JSON.stringify([cell.rowId,cell.columnId]),cell])),[node]);
  const rows=node.rows.filter(r=>r.label.toLowerCase().includes(term.trim().toLowerCase()));
  const active=rows.find(r=>r.id===selected) ?? rows[0];
  const cell=(row:string,column:string)=>{
    const item=cells.get(JSON.stringify([row,column]));
    return item ? <div data-tone={item.tone}>{item.icon && <span aria-hidden="true">{item.icon} </span>}
      <Value value={item.value}/>{item.verbForm && render([item.verbForm])}</div> : "—";
  };
  if (!node.rows.length || !node.columns.length) return <>{node.emptyNotice ? render([node.emptyNotice]) :
    <p>No entries to compare.</p>}<Pager pagination={node.pagination}/></>;
  return <section class="stack ledger">{node.title && <h3>{node.title}</h3>}{mobile ? <>
    <label class="stack">Find a row<input type="search" value={term} onInput={e=>search(e.currentTarget.value)}/></label>
    {!active ? <p>No matching rows.</p> : <>
      <label class="stack">Compare<select value={active.id} onChange={e=>select(e.currentTarget.value)}>
        {rows.map(r=><option key={r.id} value={r.id}>{r.label}</option>)}
      </select></label>
      <dl class="stack">{node.columns.map(c=><div key={c.id} class="zone"><dt>{c.label}</dt>
        <dd>{cell(active.id,c.id)}</dd></div>)}</dl>
    </>}
  </> : <div class="ledger-window"><table style={{minWidth:(node.columns.length+1)*132}}>
    <thead><tr><th scope="col">Comparison</th>{node.columns.map(c=><th scope="col">{c.label}</th>)}</tr></thead>
    <tbody>{node.rows.map(r=><tr key={r.id}><th scope="row">{r.label}</th>
      {node.columns.map(c=><td>{cell(r.id,c.id)}</td>)}</tr>)}</tbody>
  </table></div>}<Pager pagination={node.pagination}/></section>;
}

export function BoardView({node}:Props<"BoardView">) {
  const {render,mobile,readOnly,host}=useView();
  const [selected,select]=useState(""),[term,search]=useState(""),[id,inspect]=useState("");
  const [receipt,show]=useState<Receipt>(),[error,fail]=useState(""),[busy,wait]=useState(false);
  const origin=node.columns.find(c=>c.cards.some(card=>card.id===id));
  const detail=origin?.cards.find(c=>c.id===id);
  const movable=!readOnly && !!host.moveCard;
  const drag=useRef<string>("");
  async function move(cardId:string,to:string) {
    if (busy || !movable || !cardId || node.columns.find(c=>c.id===to)?.cards.some(c=>c.id===cardId)) return;
    wait(true);fail("");
    try {
      const change=await host.moveCard!(cardId,to);
      if (host.showReceipt) host.showReceipt(change);
      else show(change);
      inspect("");select(to);
    } catch {fail("Couldn’t move this card. Check the destination and try again.");}
    finally {wait(false);}
  }
  const active=node.columns.find(c=>c.id===selected) ?? node.columns[0];
  if (!active) return <>{render([node.emptyNotice])}</>;
  return <section class="stack">
    <input type="search" aria-label="Filter cards" placeholder="Find a card, cost or tag" value={term} onInput={e=>search(e.currentTarget.value)}/>
    {error && !detail && <p role="alert">{error}</p>}
    {receipt && <div class="receipt row" role="status">{receipt.summary}
      <button disabled={busy} onClick={async()=>{
        wait(true);fail("");
        try {await receipt.undo();show(undefined);}
        catch {fail("Couldn’t undo this move. Check for newer changes.");}
        finally {wait(false);}
      }}>Undo</button></div>}
    {!node.columns.some(c=>c.count) && render([node.emptyNotice])}
    {mobile && <nav class="segments row" aria-label="Stages">{node.columns.map(c=>
      <button aria-pressed={active===c} onClick={()=>select(c.id)}>{c.label} · {c.count}</button>)}</nav>}
    <div class={mobile ? "stack" : "plates board-lanes"}>{(mobile ? [active] : node.columns).map(c=>{
      const cards=c.cards.filter(card=>[card.title,card.subtitle,card.body,...(card.badges ?? []).map(b=>b.label)]
        .join(" ").toLowerCase().includes(term.trim().toLowerCase()));
      return <section class="stack" key={c.id} onDragOver={e=>{if (drag.current) e.preventDefault();}}
        onDrop={e=>{if (drag.current) {e.preventDefault();void move(drag.current,c.id);drag.current="";}}}>
        {!mobile && <h4>{c.label} · {c.count}</h4>}
        {c.actions && render(c.actions)}
        {cards.map(card=><article key={card.id} class="plate" draggable={movable && !mobile && !busy}
          onDragStart={e=>{drag.current=card.id;e.dataTransfer?.setData("text/plain",card.title);}} onDragEnd={()=>drag.current=""}>
          <div class="stack">
            <h4><button class="ghost" onClick={()=>inspect(card.id)}>{card.title}</button></h4>
            {card.subtitle && <small>{card.subtitle}</small>}
            {card.badges?.length ? <BadgeStrip node={{type:"BadgeStrip",badges:card.badges}}/> : null}
            {card.body && <p>{card.body}</p>}{card.actions && render(card.actions)}
          </div></article>)}
        {!cards.length && <p>{term ? "No matching cards." : "No cards in this stage."}</p>}
        <Pager pagination={c.pagination}/>
      </section>;
    })}</div>
    {detail && <Dialog drawer title={detail.title} busy={busy} close={()=>inspect("")}>
      <div class="stack fields">
        <small>{origin?.label} · {detail.subtitle}</small>
        {detail.badges?.length ? <BadgeStrip node={{type:"BadgeStrip",badges:detail.badges}}/> : null}
        {detail.body && <p>{detail.body}</p>}{detail.actions && render(detail.actions)}
        {movable && node.columns.filter(c=>c!==origin).map(c=>
          <button disabled={busy} onClick={()=>move(id,c.id)}>Move to {c.label}</button>)}
        {error && <p role="alert">{error}</p>}
      </div></Dialog>}
  </section>;
}
