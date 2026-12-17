// Live §§5.4–5.5. Keep one stage and its way back in reach throughout
// inspection. Speakers come only from the selected scene's projection.
import { words } from "./words";
import { useContext } from "preact/hooks";
import { Icon } from "../../icons";
import type { BoardTarget } from "../model";
import { counted } from "../../words";
import { MobileStatus, type MobileProps, type Pane, useMobileNavigation } from "./navigation";
import { idleBoard } from "../watch";
import { waitingCut } from "./selection";
import { Badge, Page } from "./operator";

const scenes: Pane[] = ["campfire", "tabletop", "window", "reply"];
const artifacts: Pane[] = ["outline", "library"];
const titles: Record<Pane, string> = words;

export function Scene({ data, pane }: { data: MobileProps; pane: Exclude<Pane, "waiting"> }) {
  const nav = useMobileNavigation();
  if (pane === "campfire" && !data.board.heads.length && !data.steer.source.page?.scope.turn
    && idleBoard(data.steer.source.page) && !data.problem && !data.stale && !data.loading)
    return <p class="rm-empty">{words.emptyScene}</p>;
  const tabs = artifacts.includes(pane) ? artifacts : pane === "agent" ? [] : scenes;
  return <>
    {tabs.length > 0 && <nav class="rm-tabs" aria-label={titles[pane]}>
      {tabs.map(p => <button type="button" key={p} aria-pressed={pane === p}
        onClick={() => nav.go(p)}>{titles[p]}</button>)}
    </nav>}
    {data.renderPane?.("mobile", pane, nav.target ?? undefined) ?? data.panes?.("mobile") ?? <p class="rpe-line">{titles[pane]} · {words.unavailable}</p>}
  </>;
}

export function Status({ data, live, canBack }: { data: MobileProps; live(): void; canBack: boolean }) {
  const nav = useMobileNavigation();
  const status = useContext(MobileStatus);
  const { board } = data;
  const active = board.heads.filter(h => h.active);
  const questions = active.reduce((n, h) => n + (h.asking?.length ?? 0), 0);
  const decisions = waitingCut(data.steer) ? data.steer.menu.decisions.length : undefined;
  const page = data.steer.source.page;
  const idle = !data.problem && !data.loading && !data.stale && idleBoard(page);
  const history = idle && !data.behind && board.gaps.length > 0;
  const gap = board.gaps.length > 0 && <div class="rm-warn">{counted(board.gaps.length, words.gap)} · {nav.brief(board.gaps[0].reason)}</div>;
  const refresh = <button type="button" disabled={data.loading} onClick={data.refresh}>{words.refresh}</button>;
  const state = data.problem ? words.unavailable : data.loading ? words.reading : data.stale ? words.stale
    : idle ? words.idle : board.gaps.length || data.more || page?.activeComplete === false ? words.incomplete : active.length ? counted(active.length, words.active) : words.inactive;
  const speakers = data.problem ? undefined : status.speakers;
  return <header class="rm-head">
    <div class="rm-wrap">
      {canBack && <button type="button" onClick={nav.back}><Icon name="chevron-left"/>{words.back}</button>}
      <span role="status" class={nav.blocked && !history ? "rm-warn" : "rm-meta"}>{state}</span>
      {history && <details><summary>{words.history}</summary>{gap}{refresh}</details>}
      {(!history && (nav.blocked || data.steer.stale) || data.behind > 0) && refresh}
      {(canBack || status.returnLive) && <button type="button" onClick={live}>{words.catchUp}</button>}
      {(decisions ?? questions) > 0 ? <button type="button" class="rm-warn" onClick={nav.waiting}>
        {decisions !== undefined ? counted(decisions, words.decision) : counted(questions, words.player)}
      </button> : null}
    </div>
    {data.problem && <div role="alert">{nav.brief(data.problem)}</div>}
    {!history && gap}
    {data.behind > 0 && <div>{counted(data.behind, words.missed)}</div>}
    {data.failures.length > 0 && <details><summary>{counted(data.failures.length, words.failure)}</summary>
      <Page items={data.failures} draw={f => <div key={f.seq}>{nav.brief(f.op)} · {nav.brief(f.error)}</div>}/>
    </details>}
    {(status.beat || !!speakers?.length) && <div class="rm-wrap">
      {!data.problem && status.beat && <strong>{nav.brief(status.beat)}</strong>}
      {speakers?.length ? <Page items={speakers} draw={speaker => {
        const session = board.sessions.find(s => s.id === speaker.sessionId);
        return session ? <button type="button" data-operator={session.id} onClick={() => nav.open(session.id)}>
          <Icon name="user"/>{nav.brief(speaker.name)}</button> : <span>{nav.brief(speaker.name)}</span>;
      }}/> : null}
    </div>}
  </header>;
}

export function OperatorStrip({ data }: { data: MobileProps }) {
  const nav = useMobileNavigation();
  const items = data.board.sessions.length ? data.board.sessions : data.board.heads;
  if (!items.length) return null;
  return <nav class="rm-strip" aria-label={words.open}>
    <Page<BoardTarget> items={items} selected={s => s.id === nav.selected} draw={item => <Badge key={item.id} item={item}/>}/>
  </nav>;
}
