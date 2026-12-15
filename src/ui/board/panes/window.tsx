// §5.5. Open an opaque window name and inspect one section at an immutable cut.
import { libraryWords as words } from "./library-words";
import { useState } from "preact/hooks";
import type { PaneWindowRow } from "../../../shared/panes";
import { replyOf } from "../../client";
import type { WindowPanes } from "./fold";
import { Pages, Range, Read, Reference, requireCurrent, Rows, When } from "./library-read";
import { pathKey, type Reader } from "./library-routes";

type Section = PaneWindowRow["section"];
const sections: Record<Section, string> = {
  parts: words.parts, history: words.history, members: words.members, locks: words.locks, speech: words.speech, children: words.children,
};

interface WindowProps {
  reader: Reader;
  panes: WindowPanes;
  select(name: string, revision?: string): void;
  name: string;
  revision?: string;
}

export function WindowPanel(props: WindowProps) {
  const { reader, name, revision } = props;
  const [section, show] = useState<Section>("parts");
  const selected = { ...props, section, show };
  const { chat, ...query } = reader.location;
  if (!chat || !name) return <p>{words.noWindow}</p>;
  if (revision) return <Snapshot key={revision} {...selected} revision={revision} chat={chat} />;
  if (reader.frozen) return <p>{words.noCut}</p>;
  return <Read key={reader.invalidation} reader={reader} load={async signal => {
    const head = replyOf(await reader.call("GET /api/v1/chats/:chat/windows/:window", { chat, window: name }, { query, signal }));
    requireCurrent(head.name === name && head.generation === query.generation && head.revision
      && pathKey(head.scope) === pathKey(query) && !("items" in head));
    return head;
  }}>{head => <Snapshot {...selected} chat={chat} revision={head.revision} life={head.life} />}</Read>;
}

function Snapshot({ reader, panes, name, revision, chat, life, select, section, show }: WindowProps & {
  revision: string; chat: string; life?: string;
  section: Section; show(value: Section): void;
}) {
  const { chat: _, ...where } = reader.location;
  const params = { chat, window: name };
  const receipts = panes.heard.filter(item => item.name === name);
  return <>
    <header><h3>{name}</h3><span class="rpe-meta">{words.revision} {revision}{life && " · " + life}</span></header>
    <div class="lib-actions">
      {!reader.frozen && <button onClick={() => select(name, life ? revision : undefined)}>{life ? words.pin : words.current}</button>}
      {sectionKeys.map(key => <button key={key} aria-pressed={section === key} onClick={() => show(key)}>{sections[key]}</button>)}
    </div>
    <Pages key={section} reader={reader} load={async (signal, cursor) => {
      const p = replyOf(await reader.call("GET /api/v1/chats/:chat/windows/:window", params, {
        query: { ...where, section, revision, cursor }, signal,
      }));
      requireCurrent("items" in p && p.name === name && p.revision === revision && p.asOf === revision
        && p.items.every(i => i.section === section));
      return p;
    }}>{page => <>
      {!life && page.life && <span>{page.life}</span>}
      <Entries {...{ reader, name, revision, chat, select, rows: page.items }} />
    </>}</Pages>
    {section === "speech" && !reader.frozen && life && receipts.length > 0 && <>
      <h4>{words.heard}</h4>
      <Rows items={receipts}>{r => <div key={r.seq}>{r.by ?? words.noRecipient} · {r.taken} · {r.item} {words.from} {r.from} · <When at={r.at} /></div>}</Rows>
    </>}
  </>;
}
const sectionKeys: Section[] = ["parts", "history", "members", "locks", "speech", "children"];

function Entries({ reader, name, revision, chat, select, rows }: {
  reader: Reader; name: string; revision: string; chat: string; select(name: string): void; rows: PaneWindowRow[];
}) {
  const [open, set] = useState<string>();
  const { chat: _, ...where } = reader.location;
  return <Rows items={rows}>{(r, i) => {
    if (r.section === "members") return <div class="lib-row" key={i}>{r.who} · {r.as}</div>;
    if (r.section === "children") return reader.frozen ? <div key={i}>{r.name}</div> :
      <button key={i} onClick={() => select(r.name)}>{r.name}</button>;
    if (r.section === "locks") return <div key={i}>{r.part ?? words.whole} · {words.locked} {r.by} · <When at={r.at} /></div>;
    const { id, kind, rev, part, digest } = r.detail;
    const key = JSON.stringify([id, rev, part, digest, i]);
    return <div class="lib-row" key={key}>
      <button aria-expanded={open === key} onClick={() => set(open === key ? undefined : key)}>
        {r.section === "parts" ? r.order + " · " + r.name + " · v" + r.version :
          r.section === "history" ? r.part + " · v" + r.version + " · " + r.by : r.from + " · " + r.id}
      </button>
      {r.section !== "parts" && <span class="rpe-meta"><When at={r.at} /> · {r.turn}</span>}
      {r.section === "history" && r.reasonRef && <Reference value={r.reasonRef} />}
      {open === key && <Range reader={reader} revision={rev} field="text" load={async (signal, span) => {
        requireCurrent(r.detail.space === where.space && (kind === "window-part" || kind === "window-speech"));
        return replyOf(await reader.call("GET /api/v1/chats/:chat/windows/:window/range", { chat, window: name }, {
          query: { ...where, revision, kind, id, rev, part, digest, ...span }, signal,
        }));
      }} />}
    </div>;
  }}</Rows>;
}
