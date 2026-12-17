// Live §5.4. A paged directory and a single feed. Pins and filters are
// local views of the board and do not change which work a press can affect.
import { words } from "./words";
import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { Icon } from "../../icons";
import { counted } from "../../words";
import type { BoardSession, BoardTarget } from "../model";
import { label, type MobileProps, useMobileNavigation } from "./navigation";

export function Page<T>({ items, draw, selected }: {
  items: readonly T[]; draw: (item: T) => ComponentChildren; selected?: (item: T) => boolean;
}) {
  const { limit } = useMobileNavigation();
  const [start, move] = useState(() => selected ? Math.max(0, Math.floor(items.findIndex(selected) / limit) * limit) : 0);
  const at = Math.min(start, Math.max(0, Math.ceil(items.length / limit) - 1) * limit);
  return <>
    {items.slice(at, at + limit).map(draw)}
    {items.length > limit && <div class="rm-wrap">
      <button type="button" disabled={!at} onClick={() => move(Math.max(0, at - limit))}>{words.previous}</button>
      <span>{at + 1}–{Math.min(at + limit, items.length)} / {items.length}</span>
      <button type="button" disabled={at + limit >= items.length} onClick={() => move(at + limit)}>{words.next}</button>
    </div>}
  </>;
}

export function Badge({ item, prefix }: { item: BoardTarget; prefix?: string }) {
  const nav = useMobileNavigation();
  return <button type="button" class="rm-badge" data-operator={item.id} onClick={() => nav.open(item.id)}>
    <Icon name={"heads" in item ? "user" : "run" in item ? "pulse" : "layers"}/>
    <span>{prefix}{nav.brief(label(item))}</span>
  </button>;
}

function active(s: BoardSession) {
  return s.work.some(w => w.state === "working") || !!s.streams.length;
}

export function stateOf(item: BoardTarget) {
  if ("run" in item) {
    const holds = item.holds?.join(", ");
    return [item.state, item.phase, holds ? words.held + " · " + holds : item.held ? words.held : "",
      item.waiting?.on, item.waits?.length && counted(item.waits.length, words.wait),
      item.asking?.length && counted(item.asking.length, words.question)].filter(Boolean).join(" · ");
  }
  if (!("heads" in item)) return counted(item.sessions.length, words.sessionCount);
  const states = new Set<string>(item.work.map(w => w.state));
  if (item.streams.length) states.add(words.streaming);
  const last = item.rows.at(-1);
  if (last?.lifecycle?.kind === "agent_ended") states.add(last.lifecycle.status);
  if (item.rows.some(r => r.kind === "call_failed")) states.add(words.failed);
  for (const head of item.heads) {
    const belongs = (id: string) => item.heads.length === 1
      ? item.agents.some(a => a.id === id) || item.work.some(w => w.agent === id)
      : !!item.key && (head.agents?.some(a => a.id === id && a.key === item.key)
        || head.sessions?.some(s => s.agent === id && s.key === item.key));
    if (head.callHolds.some(row => row.agent && belongs(row.agent.id))) states.add(words.callHeld);
    if (head.waits?.some(w => w.agent && belongs(w.agent.id))) states.add(words.waitingState);
    if (head.asking?.some(q => belongs(q.agent.id))) states.add(words.asking);
  }
  return [...states].join(" · ") || words.unknown;
}

export function Pin({ session }: { session: BoardSession }) {
  const nav = useMobileNavigation();
  const pinned = nav.pins.includes(session.id);
  return <button type="button" aria-pressed={pinned} aria-label={words.pin + " " + nav.brief(label(session))}
    onClick={() => nav.pin(session.id)}><Icon name="pin"/>{pinned ? words.pinned : words.pin}</button>;
}

export function Pins({ data }: { data: MobileProps }) {
  const { pins } = useMobileNavigation();
  const items = data.board.sessions.filter(s => pins.includes(s.id));
  if (!items.length) return null;
  return <div class="rm-wrap" role="group" aria-label={words.pins}>
    <Page items={items} draw={s => <Badge key={s.id} item={s} prefix="★ "/>} />
  </div>;
}

export function Operators({ data }: { data: MobileProps }) {
  const nav = useMobileNavigation();
  const { board } = data;
  const items = [...board.heads, ...board.lanes, ...board.sessions];
  const busy = (t: BoardTarget) => "heads" in t ? active(t) : "run" in t ? t.active : t.sessions.some(active);
  items.sort((a, b) => Number(busy(b)) - Number(busy(a)));
  return <div class="lre-stack">
    {(board.rows.length > 0 || items.length > 0) &&
      <button type="button" class="rm-action" onClick={() => nav.go("feed")}><Icon name="list"/>{words.merged}</button>}
    <Pins data={data}/>
    {!items.length && !data.loading && !data.problem && <p class="rpe-line">{words.empty}</p>}
    <Page items={items} selected={t => t.id === nav.selected} draw={item =>
      <div class="rm-entry" key={item.id}>
        <div class="rm-wrap">
          <Badge item={item} prefix={"heads" in item ? "" : "run" in item ? words.run + " · " : words.lane + " · "}/>
          {"heads" in item && <Pin session={item}/>}
        </div>
        <div class="rm-meta">{"heads" in item && item.lane ? nav.brief(item.lane) + " · " : ""}{nav.brief(stateOf(item))}</div>
      </div>}/>
    {data.more && !data.loading && !data.stale && !data.problem && <button type="button" onClick={data.next}>{data.steer.source.page?.activeComplete ? words.earlier : words.more}</button>}
  </div>;
}

export function Feed({ data, filter }: { data: MobileProps; filter: BoardTarget | null }) {
  const nav = useMobileNavigation();
  const { board } = data;
  const [choosing, choose] = useState(false);
  const sessions = filter && !("run" in filter) ? ("heads" in filter ? [filter] : filter.sessions) : [];
  const ids = new Set(sessions.map(s => s.id));
  const rows = !filter ? board.rows : "run" in filter ? board.rows.filter(r => r.head.id === filter.id)
    : board.rows.filter(r => r.sessionId && ids.has(r.sessionId));
  const live = !filter ? board.heads.some(h => h.active) : "run" in filter ? filter.active
    : sessions.some(s => s.heads.some(h => h.active));
  const id = filter && "heads" in filter ? filter.id : JSON.stringify(["feed", filter?.id]);
  return <div class="rm-feed">
    <div class="rm-wrap">
      <button type="button" aria-expanded={choosing} onClick={() => choose(!choosing)}><Icon name="filter"/>{words.filter}</button>
      {filter && <button type="button" onClick={() => { choose(false); nav.go("feed"); }}>{words.all}</button>}
      <Page key={String(choosing)} items={choosing ? [...board.heads, ...board.lanes, ...board.sessions]
        : board.sessions.filter(s => nav.pins.includes(s.id))} selected={t => t.id === filter?.id} draw={item =>
        <button type="button" key={item.id} aria-pressed={filter?.id === item.id}
          onClick={() => { choose(false); nav.go("feed", item.id); }}>
          {nav.pins.includes(item.id) && <Icon name="pin"/>}{nav.brief(label(item))}
        </button>}/>
    </div>
    {data.column({ data, id, title: filter ? nav.brief(label(filter)) : words.merged, rows, active: live,
      limit: data.rows, lines: data.lines, selected: nav.selected, pick: nav.pick,
      inspect: row => nav.go("record", row.id) })}
  </div>;
}
