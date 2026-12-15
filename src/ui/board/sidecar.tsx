// Live §§5.4–5.5. A pin is only an id. Read both sides again from this cut.
import type { ComponentChildren } from "preact";
import { Icon } from "../icons";
import { counted } from "../words";
import { SessionName, Stamp } from "./head";
import { nameOf } from "./layout";
import type { BoardSession } from "./model";
import type { DesktopProps } from "./board";
import { brief, dependency, type Pane, tabs, words } from "./desktop-words";

function Facts({ session, data, select }: {
  session: BoardSession; data: DesktopProps; select(id: string): void;
}) {
  const link = (s: BoardSession, relation: string) => <button key={s.id} type="button" class="desk-key"
    onClick={() => select(s.id)}>{relation} · {nameOf(s)}</button>;
  const parent = data.board.sessions.find(s => s.id === session.parentId);
  return <div class="desk-facts">
    <div class="desk-line">{session.agents.map(a => <span key={a.id}>{brief(a.definition)} · {brief(a.id)}{a.plays && " · " + brief(a.plays)}</span>)}</div>
    {session.work.map(w => <div key={w.stretch}>{w.state} {words.since} <Stamp at={w.since} /> · {brief(w.stretch)}</div>)}
    {session.heads.map(h => <div key={h.id}>
      <div>{h.what} {brief(h.run)} · {h.state}{h.path.scene && " · " + words.scene + " " + h.path.scene}
        {h.path.take && " · " + words.take + " " + h.path.take}</div>
      {h.waits?.filter(w => w.agent && (w.agent.key ? session.key === w.agent.key :
        session.agents.some(own => own.id === w.agent?.id))).map(w =>
          <div class="desk-warn" key={w.id}>{brief(dependency(w.reason), 256)} {words.since} <Stamp at={w.since} /></div>)}
      {h.progress && <div>{words.progress} · {h.progress.id} · {h.progress.rev}</div>}
      {h.reply && <div>{words.reply} · {h.reply.id} · {h.reply.rev}</div>}
    </div>)}
    <div class="desk-line">
      {parent && link(parent, words.parent)}
      {data.board.sessions.filter(s => s.parentId === session.id).map(s => link(s, words.helper))}
    </div>
    <span>{counted(session.rows.length, words.record)}</span>
    {!session.work.length && !session.streams.length && <span> · {words.noStretch}</span>}
  </div>;
}

interface SideProps {
  data: DesktopProps;
  current?: BoardSession;
  pinned?: BoardSession;
  select(id: string): void;
  pin(id?: string): void;
  expanded: boolean;
  expand(): void;
  pane: Pane;
  switchTo(pane: Pane): void;
  width: number;
  min: number;
  max: number;
  resize(px: number): void;
  comparison: ComponentChildren;
}

export function Sidecar(p: SideProps) {
  const { data, current, pinned, pane } = p;
  return <aside class="desk-side" aria-label={words.side} tabIndex={0}>
    <div class="desk-side-head">
      <div class="desk-line">
        <strong class="rpe-caption">{words.title}</strong>
        {!p.expanded && <label class="desk-size">{words.width}
          <input type="range" min={p.min} max={p.max} value={p.width}
            aria-valuetext={p.width + " " + words.pixels} onInput={e => p.resize(e.currentTarget.valueAsNumber)} />
        </label>}
        <button type="button" class="desk-key" aria-expanded={p.expanded} onClick={p.expand}>
          <Icon name={p.expanded ? "shrink" : "expand"} />{p.expanded ? words.restore : words.expand}
        </button>
      </div>
      <div class="desk-line">
        {current ? <SessionName session={current} /> : <span>{words.pick}</span>}
        {current && current !== pinned && <button type="button" class="desk-key" onClick={() => p.pin(current.id)}>
          <Icon name="pin" /> {pinned ? words.replace : words.pin}
        </button>}
      </div>
      {pinned && <div class="desk-line">
        <button type="button" class="desk-key" onClick={() => p.select(pinned.id)}>{words.pinned} · {nameOf(pinned)}</button>
        <button type="button" class="desk-key" onClick={() => p.pin()}>{words.unpin}</button>
      </div>}
      <div class="desk-tabs" role="group" aria-label={words.panes} data-roving="">
        {tabs.map(([key, label]) => <button type="button" class="desk-key" data-pane={key} key={key}
          tabIndex={pane === key ? 0 : -1} aria-pressed={pane === key} onClick={() => p.switchTo(key)}>{label}</button>)}
      </div>
    </div>
    <div class="desk-content" tabIndex={0} key={pane} role="region" aria-label={tabs.find(t => t[0] === pane)?.[1]}>
      {pane === "compare" ? pinned ? <>
        <div class="desk-line"><SessionName session={pinned} /></div>
        {p.comparison}
      </> : <p>{words.compare}</p> :
        <>
          {current && pane === "agent" && <Facts session={current} data={data} select={p.select} />}
          <div class="desk-pane">{data.panes?.(data.mode) ?? <p>{words.noPane}</p>}</div>
        </>}
    </div>
  </aside>;
}
