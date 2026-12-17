// Live §5.4. A location selects a reader. The independent page grant
// and current observations determine which controls can be offered.
import { useLayoutEffect, useState } from "preact/hooks";
import { Button } from "../../../frontend/components";
import type { PaneCatalog } from "../../../shared/panes";
import type { Pane } from "../../board/mobile/navigation";
import { Library } from "../../board/panes/library";
import { Scene } from "../../board/panes/scene";
import { useApp } from "../../app";
import { Column } from "../../board/column";
import { one } from "../../board/command-menu";
import { commandWords } from "../../board/command-words";
import { sessionFocus } from "../../board/desktop-focus";
import { brief, words } from "../../board/desktop-words";
import { words as events } from "../../board/feed-words";
import { Layouts, observeSelection, type BoardSelection } from "../../board/layouts";
import { idleBoard, type TalkLocation } from "../../board/watch";
import { MobileStatus } from "../../board/mobile/navigation";
import type { BoardTarget } from "../../board/model";
import { useReaderBoard } from "../../board/reader";
import { noteLine } from "../../board/rows";
import { settings } from "../../board/runs-on";
import { when } from "../../words";
import { FailureLines } from "./failures";

type Data = ReturnType<typeof useReaderBoard>;

function Agent({ data, target, cursor }: { data: Data; target?: BoardTarget; cursor: BoardSelection | null }) {
  const app = useApp();
  if (!target) return <p class="rpe-meta">{words.pick}</p>;
  const row = data.board.rows.find(r => r.id === cursor?.id);
  const session = "heads" in target ? target : undefined;
  const head = "run" in target ? target : row?.head ?? one(session?.heads.filter(h => !cursor?.head || h.id === cursor.head) ?? []);
  if (!head) return <p class="rpe-meta">{commandWords.missing}</p>;
  const { chat, session: id } = head.scope;
  const turn = head.turn ?? head.scope.turn;
  const agent = session && one(head.agents?.filter(a => session.key ? a.key === session.key :
    session.agents.some(member => member.id === a.id)) ?? []);
  const job = head.what === "job" ? head.run : agent?.job;
  const position = session && sessionFocus(data.steer, session, head, row);
  const model = position && data.steer.menu.model(position.focus);
  return <section class="lre-stack">
    <strong>{brief(head.run)} · {brief(head.generation)}</strong>
    {agent && <span>{brief(agent.id)} · {brief(agent.definition)}{agent.plays && " · " + brief(agent.plays)}</span>}
    {model?.current && <span>{commandWords.current} · {brief(settings(model.current))}</span>}
    {row && <div class="rpe-line">{when(row.at)} · {brief(noteLine(row))}
      {row.gist && <p class="rpe-line">{brief(row.gist, 512)}</p>}</div>}
    <div class="rpe-live-links">
      {agent?.definition && <Button size="sm" onClick={() => app.go({ page: "agents", chat, at: [agent.definition] })}>
        {commandWords.definition}</Button>}
      {chat && turn && <Button size="sm" onClick={() => app.go({ page: "turns", chat, at: [turn] })}>{events.turn}</Button>}
      {chat && <Button size="sm" onClick={() => app.go({ page: "sessions", chat, at: [id] })}>{events.session}</Button>}
      {job && <Button size="sm" onClick={() => app.go({ page: "jobs", chat: chat ?? null, at: [job] })}>{events.job}</Button>}
    </div>
  </section>;
}

interface Place {
  chat: string | null;
  turn?: string;
  talk?: TalkLocation;
  anchor: readonly string[];
}

type InspectorProps = {
  data: Data;
  target?: BoardTarget;
  cursor: BoardSelection | null;
  layout: "wide" | "split" | "mobile";
  pane: Exclude<Pane, "agent" | "waiting">;
};

function Inspector({ data, target, cursor, layout, pane }: InspectorProps) {
  const { client } = useApp();
  const { page, chat, signal } = data.steer.source;
  const head = target && "run" in target ? target : target && "heads" in target
    ? one(target.heads.filter(h => !cursor?.head || h.id === cursor.head))
    : data.board.heads.find(h => cursor?.head === h.id);
  const turn = head?.turn ?? head?.scope.turn ?? page?.scope.turn;
  const access = page?.access;
  const key = JSON.stringify([access, chat, turn, page?.scope.space, page?.scope.epoch, page?.scope.branch]);
  const [result, set] = useState<{ key: string; reader: AbortSignal; catalog?: PaneCatalog }>();
  useLayoutEffect(() => {
    if (!chat || !turn || !signal || signal.aborted || !access) return;
    const cancel = new AbortController();
    const stop = AbortSignal.any([signal, cancel.signal]);
    void client.call("GET /api/v1/chats/:chat/panes", { chat }, { query: { turn }, signal: stop })
      .then(catalog => {
        if (stop.aborted) return;
        if (!("location" in catalog)) return set({ key, reader: signal });
        const loc = catalog.location;
        const current = loc.chat === chat && loc.turn === turn && loc.space === page.scope.space
          && loc.branch === page.scope.branch && loc.epoch === page.scope.epoch;
        set({ key, reader: signal, catalog: current ? catalog : undefined });
      }, () => { if (!stop.aborted) set({ key, reader: signal }); });
    return () => cancel.abort();
  }, [client, key, signal]);
  if (!access || signal?.aborted || !signal || data.stale || data.problem) return <p role="status">{events.stale}</p>;
  if (!turn || !chat) {
    if (head && !turn && pane === "library")
      return <Library layout={layout} call={client.call} access={access} stale={false} pane="artifacts"
        location={{ ...head.path, session: head.scope.session, generation: head.generation, chat: head.scope.chat }}/>;
    return <p role="status">{words.pick}</p>;
  }
  if (result?.key !== key || result.reader !== signal) return <p role="status">{words.reading}</p>;
  const catalog = result.catalog;
  if (!catalog) return <p role="status">{words.noPane}</p>;
  const { location, scene, windows, work } = catalog;
  const revision = JSON.stringify([page.asOf, head?.scanned, data.board.rows.at(-1)?.id]);
  if (pane === "campfire" || pane === "tabletop") {
    if (!scene) return <p role="status">{words.noPane}</p>;
    return <Scene key={pane} chat={chat} path={scene} layout={layout} access={access} until={data.expires}
      stale={data.stale} revision={revision} initial={{ view: pane }}/>;
  }
  const run = one(data.model.runs.filter(r => r.scope?.chat === chat && r.scope.turn === turn &&
    r.scope.session === location.session && (!head || r.run === head.run)));
  return <Library layout={layout} location={location} access={access} stale={data.stale} call={client.call}
    pane={pane === "library" ? "artifacts" : pane === "reply" ? "reply" : "window"} windows={windows} work={work}
    invalidation={revision} run={run} selection={pane === "outline" && windows.length ? { name: windows[0] } : undefined}/>;
}

function Work({ chat, turn, talk, anchor }: Place) {
  const app = useApp();
  const data = useReaderBoard({ chat, turn, talk });
  const { steer, board, problem } = data;
  const [selected, select] = useState<{ owner: Data["steer"]; cursor: BoardSelection | null }>();
  const cursor = selected?.owner === steer ? selected.cursor : null;
  const focus = (next: BoardSelection | null) => select({ owner: steer, cursor: next });
  const [dismissed, dismiss] = useState<Set<number>>(new Set());
  useLayoutEffect(() => {
    select(undefined);
    dismiss(new Set());
  }, [steer]);
  const base = talk ? ["talk", talk.session, talk.run, talk.generation] : turn ? ["turn", turn] : [];
  const [, run, generation, session, , seq] = anchor;
  const head = run && one(board.heads.filter(h => h.run === run && h.generation === generation && h.scope.session === session));
  const item = head && (seq ? one(board.rows.filter(r => r.head === head && String(r.seq) === seq)) : head);
  const unavailable = problem !== null && !steer.source.signal || steer.problem === commandWords.access;
  const goTurn = (id: string) => app.go({ page: "turns", chat, at: [id] });
  return <>
    <nav class="rpe-live-links" aria-label={words.live}>
      <strong class={turn ? undefined : "rpe-live-repeat"}>{words.live}{turn && " · " + brief(turn)}</strong>
      {talk && !run && <Button size="sm" onClick={() => app.go({ page: "assistant", chat, at: [talk.session] })}>
        {commandWords.back}</Button>}
      {(turn || run) && <Button size="sm" onClick={() => app.go({ page: "live", chat, at: run ? base : [] })}>
        {run ? commandWords.back : words.all}</Button>}
      {chat && (turn ? <Button size="sm" variant="ghost" onClick={() => goTurn(turn)}>{events.turn}</Button>
        : <span class="rpe-live-repeat"><Button size="sm" variant="ghost" onClick={() => app.go({ page: "turns", chat })}>{words.turns}</Button></span>)}
      {chat && <Button size="sm" variant="ghost" onClick={() => app.go({ page: "sessions", chat })}>{words.sessions}</Button>}
      <Button size="sm" variant="ghost" onClick={() => app.go({ page: "jobs", chat })}>{words.jobs}</Button>
      {(unavailable || steer.stale && !data.loading && (data.stale || problem || !idleBoard(steer.source.page))) && <Button size="sm" onClick={() => app.go({ page: "runtime", chat })}>
        {words.runtime}</Button>}
      {head && item ? <Button size="sm" disabled={data.loading || data.stale || !!steer.panel}
        onClick={() => focus(observeSelection(data, item.id, head.id))}>
        {events.inspect} · {brief(head.run)}{seq && " · " + brief(seq)}</Button>
        : run && !data.loading && !unavailable && <span role="status">{events.unavailable}</span>}
    </nav>
    {chat && <FailureLines failures={data.failures.filter(f => !dismissed.has(f.seq))} onOpenTurn={goTurn}
      onDismiss={seq => dismiss(new Set(data.failures.filter(f => f.seq === seq || dismissed.has(f.seq)).map(f => f.seq)))}/>}
    {unavailable ? <div class="rpe-live-links">
      <span role="alert">{brief(problem ?? commandWords.access, 512)}</span>
      <Button onClick={data.reopen ?? data.refresh}>{words.refresh}</Button>
    </div> : <MobileStatus.Provider value={{ pane: !cursor && (run || talk || !chat) ? "operators" : undefined, requireTarget: !!run }}>
      <Layouts data={chat ? { ...data, failures: [] } : data} selection={cursor} focus={focus}
        column={props => <Column {...props} reader={steer.source}/>}
        inspect={row => app.go({ page: "live", chat,
          at: [...base, "run", row.run, row.generation, row.scope.session, "event", String(row.seq)] })}
        panes={(layout, pane, target) => pane === "agent" ? <Agent data={data} cursor={cursor} target={target}/>
          : <Inspector data={data} cursor={cursor} target={target} layout={layout} pane={pane}/>}/>
    </MobileStatus.Provider>}
  </>;
}

export function LivePage({ chat, at = [] }: { chat: string | null; at?: readonly string[] }) {
  const app = useApp();
  const scoped = at[0] === "turn";
  const turn = scoped ? at[1] : undefined;
  const talk = at[0] === "talk" ? { session: at[1], run: at[2], generation: at[3] } : undefined;
  const anchor = talk ? at.slice(4) : scoped ? at.slice(2) : at;
  const valid = (!talk || chat === null && at.length >= 4 && (!anchor.length ||
    anchor[1] === talk.run && anchor[2] === talk.generation && anchor[3] === talk.session)) &&
    (chat === null || !!chat.trim()) && (!scoped || !!chat && !!turn) && at.every(s => s.trim()) &&
    (!anchor.length || anchor[0] === "run" && (anchor.length === 4 ||
      anchor.length === 6 && anchor[4] === "event" && /^\d+$/.test(anchor[5])));
  return <div class="lre-stack rpe-page" data-page="live">
    {valid ? <Work key={JSON.stringify([chat, turn, talk])} chat={chat} turn={turn} talk={talk} anchor={anchor}/> : <>
      <span role="alert">{events.unavailable}</span>
      <Button onClick={() => app.go({ page: "live", chat })}>{words.live}</Button>
    </>}
  </div>;
}
