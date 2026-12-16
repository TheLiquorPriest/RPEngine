// Live §5.4. One native disclosure per event. The watch owns the stream,
// the expanded row alone owns its current field request and parsed page.
import { useContext, useMemo, useRef, useState } from "preact/hooks";
import { AppContext } from "../app";
import { Icon, type IconName } from "../icons";
import { Written } from "../markdown";
import { useStreamed } from "../streams";
import { useWhole } from "../whole";
import { duration, usageCostWords } from "../words";
import type { BoardItem, BoardProps } from "./model";
import { detailText, fields, type Field, livePage, noteLine, related, sections, tail } from "./rows";
import { words } from "./feed-words";

interface RowProps {
  data: BoardProps;
  item: BoardItem;
  lines: number;
  current: boolean;
  open: boolean;
  inspect(row: BoardItem): void;
  toggle(): void;
  focus(): void;
}

function LiveText({ text, lines }: { text: string; lines: number }) {
  const [edge, move] = useState<{ before: number } | { after: number }>();
  const { start, end } = livePage(text, lines, edge);
  return <>
    {(start > 0 || end < text.length) && <div class="rf-actions">
      <button type="button" disabled={!start} onClick={() => move({ before: start })}>{words.previous}</button>
      <button type="button" disabled={end >= text.length} onClick={() => {
        const next = { after: end };
        move(livePage(text, lines, next).end === text.length ? undefined : next);
      }}>{words.next}</button>
    </div>}
    <div class="rf-plain">{text.slice(start, end)}</div>
  </>;
}

function Paragraphs({ text, lines, rich }: { text: string; lines: number; rich?: boolean }) {
  const [index, move] = useState(0);
  const starts = useMemo(() => sections(text, lines), [text, lines]);
  const last = starts.length - 1;
  const at = Math.min(index, last);
  const page = text.slice(starts[at], starts[at + 1]);
  return <>
    {last > 0 && <div class="rf-actions">
      <button type="button" disabled={!at} onClick={() => move(at - 1)}>{words.previous}</button>
      <span>{at + 1} / {last + 1}</span>
      <button type="button" disabled={at === last} onClick={() => move(at + 1)}>{words.next}</button>
    </div>}
    {!page ? words.none : rich ? <Written text={page}/> : <div class="rf-plain">{page}</div>}
  </>;
}

function FieldBody({ data, item, lines, field }: RowProps & { field: Field }) {
  const range = useWhole(data.whole, item, true, field);
  const [continued, advance] = useState(0);
  const structured = field !== "text" && field !== "thinking";
  const shown = useMemo(() => {
    if (range.text === null || structured && (continued || range.more)) return null;
    return detailText(field, range.text, item);
  }, [field, item.kind, range.text, range.more, continued]);
  return <div aria-busy={range.loading}>
    {range.loading ? words.reading : range.problem ? <span class="rf-error" role="alert">{range.problem}</span>
      : shown !== null ? <Paragraphs key={continued} text={shown} lines={lines} rich={field === "text"}/>
      : structured && range.more ? words.incomplete : words.unavailable}
    {range.more && !structured && <button type="button" onClick={() => {
      advance(continued + 1);
      range.next();
    }}>{words.range}</button>}
  </div>;
}

function Detail(props: RowProps) {
  const { data, item, inspect, lines } = props;
  const app = useContext(AppContext);
  const { chat, session } = item.scope;
  const turn = item.head.turn ?? item.scope.turn;
  const job = item.agent?.job;
  const options = fields.filter(field => item.truncated ? item.truncated.some(t => t.field === field)
    : field === "event" || item.kind === "call_ended" && (field === "text" || field === "thinking")
      || item.kind === "tool_started" && field === "arguments" || item.kind === "tool_ended" && field === "result");
  const [choice, choose] = useState<Field>();
  const field = choice && options.includes(choice) ? choice
    : item.kind === "call_ended" && options.includes("text") ? "text" : options[0];
  const links = related(item, data.board.rows);
  const [offset, page] = useState(0);
  const start = Math.min(offset, Math.max(0, links.length - 1));
  return <div class="rf-detail">
    <div class="rf-actions">
      <button type="button" onClick={() => inspect(item)}>{words.inspect}</button>
      {app && turn && chat && <button type="button" onClick={() => app.go({ page: "turns", chat, at: [turn] })}>{words.turn}</button>}
      {app && session && chat && <button type="button" onClick={() => app.go({ page: "sessions", chat, at: [session] })}>{words.session}</button>}
      {app && job && <button type="button" onClick={() => app.go({ page: "jobs", chat: chat ?? null, at: [job] })}>{words.job}</button>}
      {item.attempt !== undefined && <span>{words.attempt} {item.attempt}</span>}
      {item.usage && <span>{usageCostWords(item.usage)}</span>}
    </div>
    {links.length > 0 && <div class="rf-actions">
      {start > 0 && <button type="button" onClick={() => page(Math.max(0, start - lines))}>{words.earlier}</button>}
      {links.slice(start, start + lines).map(link => <button type="button" key={link.id} onClick={() => inspect(link)}>
        {words.related} · {noteLine(link)}
      </button>)}
      {start + lines < links.length && <button type="button" onClick={() => page(start + lines)}>{words.newer}</button>}
    </div>}
    {options.length > 1 && <div class="rf-actions">{options.map(f =>
      <button type="button" key={f} aria-pressed={field === f} onClick={() => choose(f)}>{words[f]}</button>)}</div>}
    {field && data.whole ? <FieldBody key={field} {...props} field={field}/> : words.unavailable}
  </div>;
}

function glyph(item: BoardItem): IconName {
  if (item.kind.endsWith("_failed") || item.kind === "limit") return "alert";
  if (item.kind.startsWith("tool_")) return "wrench";
  if (item.kind.startsWith("call_")) return "pulse";
  if (item.kind === "heard" || item.kind === "spoke" || item.kind === "player_answered") return "message";
  if (item.kind === "paused") return "pause";
  return item.agent ? "user" : "clock";
}

export function Row(props: RowProps) {
  const { item, data, lines, current, open } = props;
  const { started } = item.head;
  const date = new Date(item.at);
  const time = Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
  const name = item.agent?.key || item.agent?.plays || item.agent?.definition || item.head.what;
  const icon = glyph(item);
  // Refresh can replace Whole without replacing the reader or the row.
  // Retire paragraph cursors and parsed text with the old range request.
  const cache = useRef({ owner: data.whole, version: 0 });
  if (cache.current.owner !== data.whole) cache.current = { owner: data.whole, version: cache.current.version + 1 };
  const stream = useStreamed(data.streams, item.stream);
  const writing = stream?.text;
  const thinking = stream?.thinking;
  const summary = thinking && (!writing || open);
  return <>
    <button type="button" data-board-row={item.id} class="rf-toggle" aria-expanded={open}
      tabIndex={current ? 0 : -1} onClick={props.toggle} onFocus={props.focus}>
      <span class="rf-by">
        <Icon name={icon} size={15}/><strong>{name}</strong>
        <time dateTime={time} title={time} aria-label={time ?? words.unknownTime}>
          {time && started !== undefined && item.at >= started ? "+" + duration(item.at - started) : time ?? words.unknownTime}
        </time>
        <Icon name={open ? "chevron-up" : "chevron-down"} size={14}/>
      </span>
      <span class={icon === "alert" ? "rf-error" : "rf-note"}>{noteLine(item)}</span>
      {item.gist && <span class="rf-preview">{tail(item.gist, lines)}</span>}
      {stream && !open && <span class="rf-preview">
        {summary ? <span class="rf-dim">{words.thinking} · {tail(thinking, lines)}</span>
          : writing ? tail(writing, lines) : words.pending}
      </span>}
      {item.stream && (!stream || stream.missing) && <span class="rf-error">{words.missing}</span>}
      {item.kind === "call_started" && !item.stream && <span class="rf-dim">{words.noStream}</span>}
    </button>
    {open && <div key={cache.current.version} data-board-detail={item.id}>
      {summary && <div class="rf-dim">{words.thinking}<LiveText text={thinking} lines={lines}/></div>}
      {writing && <LiveText text={writing} lines={lines}/>}
      <Detail key={JSON.stringify([item.seq, item.detail?.rev])} {...props}/>
    </div>}
  </>;
}
