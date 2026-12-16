// Live §5.4. Re-resolve the selected row or operator on each draw. Load
// one field only on request and leave work/context reads to their pane.
import { words } from "./words";
import { useState } from "preact/hooks";
import type { BoardRange } from "../../../shared/board";
import { Controls } from "../controls";
import { useWhole } from "../../whole";
import { useUiSetting } from "../../ui-settings";
import { counted, cut, tokenWords, usageCostWords, when } from "../../words";
import type { BoardItem, BoardTarget } from "../model";
import { label, type MobileProps, useMobileNavigation } from "./navigation";
import { Badge, Page, Pin, stateOf } from "./operator";

export function Detail({ data, item }: { data: MobileProps; item: BoardTarget }) {
  const nav = useMobileNavigation();
  const { sessions, lanes } = data.board;
  const parent = "heads" in item && sessions.find(s => s.id === item.parentId);
  const lane = "heads" in item && lanes.find(l => l.sessions.some(s => s.id === item.id));
  const members = "heads" in item ? sessions.filter(s => s.parentId === item.id)
    : "run" in item ? sessions.filter(s => s.heads.some(h => h.id === item.id)) : item.sessions;
  const partial = nav.blocked || data.more || ("run" in item && item.covered === null);
  const { focus } = nav;
  const controls = focus && ("heads" in item ? <>
    {focus.key && <Controls steer={data.steer} focus={focus} kind="session"/>}
    {focus.agent && <Controls steer={data.steer} focus={focus} kind="agent"/>}
  </> : <Controls steer={data.steer} focus={focus} kind={"run" in item ? "run" : "lane"}/>);
  return <div class="lre-stack">
    <div class="rm-entry">
      <strong>{nav.brief(label(item))}</strong>
      <div class="rm-meta">{nav.brief(stateOf(item))}</div>
      {"heads" in item && <div class="rm-meta">
        {item.tier && nav.brief(item.tier)} {item.operation} · {partial && !item.rows.length ? words.incomplete : counted(item.rows.length, words.loaded)}
      </div>}
      {"run" in item && <>
        <div>{partial ? words.incomplete : <>
          {counted(item.calls, words.call)} · {counted(item.tools, words.tool)} {words.inView}
        </>}</div>
        {item.started !== undefined && <div>{words.started} {when(item.started)}</div>}
        {item.ended !== undefined && <div>{words.ended} {when(item.ended)}</div>}
        {item.usage && <div>{tokenWords(item.usage)} · {usageCostWords(item.usage)}</div>}
        {item.previousRun && <div>{words.previousRun} · {nav.brief(item.previousRun)}</div>}
      </>}
    </div>
    <div class="rm-wrap">
      <button type="button" class="rm-action" onClick={() => nav.go("feed", item.id)}>{words.activity}</button>
      <button type="button" onClick={() => nav.go("agent", item.id)}>{words.agent}</button>
      <button type="button" onClick={() => nav.go("window", item.id)}>{words.window}</button>
      {"heads" in item && <Pin session={item}/>}
    </div>
    {controls ?? <span class="rpe-meta">{words.noControls}</span>}
    <div class="rm-wrap">
      {parent && <Badge item={parent} prefix={words.parent + " · "}/>}
      {lane && <Badge item={lane} prefix={words.lane + " · "}/>}
      {"heads" in item && <Page items={item.heads} selected={h => h.id === nav.selected} draw={h =>
        <Badge key={h.id} item={h} prefix={h.state + " · "}/>}/>}
    </div>
    {members.length > 0 && <section class="lre-stack">
      <strong>{"heads" in item ? words.helpers : words.sessions}</strong>
      <Page items={members} selected={m => m.id === nav.selected} draw={m =>
        <div class="rm-wrap" key={m.id}><Badge item={m}/><span>{nav.brief(stateOf(m))}</span></div>}/>
    </section>}
  </div>;
}

export function RecordDetail({ data, row }: { data: MobileProps; row: BoardItem }) {
  const nav = useMobileNavigation();
  const [field, choose] = useState<BoardRange["field"]>();
  const brief = useUiSetting("briefChars");
  const content = useWhole(data.whole, row, !!field && !nav.blocked, field);
  const fields: BoardRange["field"][] = ["event", "text", "thinking", "arguments", "result"];
  const session = data.board.sessions.find(s => s.id === row.sessionId);
  return <div class="lre-stack">
    <strong>{row.kind.replaceAll("_", " ")} · {when(row.at)}</strong>
    <div class="rm-wrap">
      {session && <Badge item={session}/>}
      <Badge item={row.head}/>
    </div>
    {row.gist && <p class="rpe-line">{cut(row.gist, brief).toWellFormed()}</p>}
    {row.usage && <span>{tokenWords(row.usage)} · {usageCostWords(row.usage)}</span>}
    {data.whole && !nav.blocked ? <div class="rm-wrap">
      {fields.filter(f => f === "event" || row.truncated?.some(t => t.field === f)).map(f =>
        <button key={f} type="button" aria-pressed={field === f} onClick={() => choose(field === f ? undefined : f)}>{words.read} {f}</button>)}
    </div> : <span class="rpe-meta">{words.noRecord}</span>}
    {content.loading && <div role="status">{words.reading}</div>}
    {content.problem && <div role="alert">{nav.brief(content.problem)}</div>}
    {content.text !== null && <pre class="rm-text">{content.text}</pre>}
    {content.more && <button type="button" onClick={content.next}>{words.part}</button>}
  </div>;
}
