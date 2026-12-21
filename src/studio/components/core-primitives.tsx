// UX-SPEC §4.1. Semantic readouts, disclosures and a measured, windowed ledger.
// The host owns paging. Sorting and collapse operate on the supplied slice.
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { DisplayValue, NodeOf, ViewNode } from "../../blueprints/viewspec";
import { useView } from "./interactive-primitives";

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
  const items = limited && !all ? [...node.items].sort((a, b) => Number(!!b.mobilePriority) - Number(!!a.mobilePriority)).slice(0, 3) : node.items;
  return <div>
    <dl class="metrics">{items.map(i => <div>
      <dt>{i.label}</dt>
      <dd data-tone={i.tone}><Value value={i.value} /> {i.unit && <small>{i.unit}</small>}
        {i.delta !== undefined && <small> · <Value value={i.delta} /></small>}</dd>
    </div>)}</dl>
    {limited && <button class="ghost" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show less" : "Show all"}</button>}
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
    for (const { row } of rows) prefix.push(prefix.at(-1)! + (sizes.get(row.id) ?? (mobile ? 400 : 100)));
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

export function LedgerTable({ node }: Props<"LedgerTable">) {
  const { render, mobile, host } = useView();
  const [sort, setSort] = useState("");
  const [direction, setDirection] = useState(1);
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const rows = useMemo(() => outline(node.rows, sort, direction, collapsed), [node.rows, sort, direction, collapsed]);
  const w = useWindow(rows, mobile);
  const { columns, primaryColumn, secondaryColumn, pagination } = node;
  const extra = columns.filter(c => c.key !== primaryColumn && c.key !== secondaryColumn);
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
      <strong><Value value={row.cells[primaryColumn]} /></strong> {row.badge && <Badge badge={row.badge} />}
    </div>;
  }
  const actions = (row: Entry) => row.actions?.length ? <div class="row">{render(row.actions)}</div> : null;
  function fields(row: Entry, list: Column[]) {
    return <dl class="facts dense">{list.map(c => <div>
      <dt>{c.label}</dt><dd><Value value={row.cells[c.key] ?? "—"} format={c.format} /></dd>
    </div>)}</dl>;
  }
  const span = columns.length + 2;
  const gap = (height: number) => <tr aria-hidden="true"><td style={{ height: height + "px", padding: 0, border: 0 }} colSpan={span} /></tr>;
  return <section class="ledger stack">
    <div class="row">
      <strong>{pagination?.total ?? node.rows.length} entries</strong>
      {node.batchActions && render(node.batchActions)}
      {pagination?.previous && <button onClick={() => host.page(pagination.previous!)}>Previous</button>}
      {pagination?.next && <button onClick={() => host.page(pagination.next!)}>Next</button>}
      {mobile && <select aria-label="Sort entries" value={sort} onChange={e => sortBy(e.currentTarget.value)}>
        <option value="">Ledger order</option>{columns.map(c => <option value={c.key}>{c.label}</option>)}
      </select>}
    </div>
    {!rows.length ? render([node.emptyNotice]) :
      <div class="ledger-window" tabIndex={0} role="region" aria-label="Ledger entries" ref={w.ref}
        onScroll={e => w.setTop(e.currentTarget.scrollTop)}>
        {mobile ? <>
          <div style={{ height: w.before + "px" }} />
          {visible.map(item => {
            const { row } = item;
            const count = row.diff ? 2 : 4;
            return <article key={row.id} data-entry={row.id} class="ledger-card stack">
              {heading(item)}<div><Value value={row.cells[secondaryColumn]} /></div>
              {row.diff && <Diff diff={row.diff} />}
              {fields(row, extra.slice(0, count))}
              {extra.length > count && <details><summary>More fields</summary>{fields(row, extra.slice(count))}</details>}
              {actions(row)}
            </article>;
          })}
          <div style={{ height: w.after + "px" }} />
        </> : <table aria-rowcount={rows.length + 1}>
          <thead><tr>
            {columns.map(c => <th aria-sort={sort === c.key ? (direction === 1 ? "ascending" : "descending") : "none"}>
              <button onClick={() => sortBy(c.key)}>{c.label} {sort === c.key ? (direction === 1 ? "↑" : "↓") : "↕"}</button>
            </th>)}
            <th>Reconciliation</th><th>Review</th>
          </tr></thead>
          <tbody>{gap(w.before)}
            {visible.map((item, i) => <tr key={item.row.id} data-entry={item.row.id} aria-rowindex={w.start + i + 2}>
              {columns.map(c => <td style={{ textAlign: c.align }}>{c.key === primaryColumn ? heading(item) :
                <Value value={item.row.cells[c.key] ?? "—"} format={c.format} />}</td>)}
              <td>{item.row.diff && <Diff diff={item.row.diff} />}</td><td>{actions(item.row)}</td>
            </tr>)}
            {gap(w.after)}</tbody>
        </table>}
      </div>}
  </section>;
}

// UX §4.2. Pivot a cross-tab by row on narrow screens. Cell actions remain
// attached to their own row and column in either reading order.
function Pager({pagination}:{pagination:Ledger["pagination"]}) {
  const {host}=useView();
  if (!pagination) return null;
  return <nav class="row" aria-label="Pages">
    {pagination.previous && <button onClick={()=>host.page(pagination.previous!)}>Previous</button>}
    {pagination.total!=null && <span>{pagination.total} entries</span>}
    {pagination.next && <button onClick={()=>host.page(pagination.next!)}>Next</button>}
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
  return <section class="stack ledger">{mobile ? <>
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
  const {render,mobile}=useView();
  const [selected,select]=useState("");
  const active=node.columns.find(c=>c.id===selected) ?? node.columns[0];
  if (!active) return <>{render([node.emptyNotice])}</>;
  return <section class="stack">
    {!node.columns.some(c=>c.count) && render([node.emptyNotice])}
    {mobile && <nav class="segments row" aria-label="Stages">{node.columns.map(c=>
      <button aria-pressed={active===c} onClick={()=>select(c.id)}>{c.label} · {c.count}</button>)}</nav>}
    <div class={mobile ? "stack" : "plates"}>{(mobile ? [active] : node.columns).map(c=>
      <section class="stack" key={c.id}>
        {!mobile && <h4>{c.label} · {c.count}</h4>}
        {c.actions && render(c.actions)}
        {c.cards.map(card=><article key={card.id} class="plate"><div class="stack">
          <h4>{card.title}</h4>{card.subtitle && <small>{card.subtitle}</small>}
          {card.badges?.length ? <BadgeStrip node={{type:"BadgeStrip",badges:card.badges}}/> : null}
          {card.body && <p>{card.body}</p>}{card.actions && render(card.actions)}
        </div></article>)}
        {!c.cards.length && <p>No cards in this stage.</p>}
        <Pager pagination={c.pagination}/>
      </section>)}</div>
  </section>;
}
