// §5.4. A catalog can be opened without a scene, a run or a chat.
// History, comparisons and content all use the selected immutable revision.
import { libraryWords as words } from "./library-words";
import { useState } from "preact/hooks";
import type { Ref } from "../../../shared/api";
import type { PaneDefinition, PaneRevision } from "../../../shared/panes";
import { replyOf } from "../../client";
import { Bindings, Requirement } from "./library-checks";
import { entries, matches, Schema, Value } from "./library-fields";
import { Pages, Range, Read, Reference, requireCurrent, Rows, When } from "./library-read";
import { type Reader, same } from "./library-routes";
import { Editor, type Send } from "./library-write";

interface Props { reader: Reader; send?: Send }
interface Target { id: string; rev: string }

function Source({ reader, source, send }: Props & { source: Ref }) {
  const { id, kind, rev, digest, part } = source;
  return <Read reader={reader} load={async signal => {
    const answer = replyOf(await reader.call("GET /api/v1/artifacts/definitions/:id", { id },
      { query: { ...reader.location, kind, rev, digest, part }, signal }));
    requireCurrent(!("source" in answer) || same(answer.source, source));
    return answer;
  }}>{r => {
    if (r.status === "invalid") return <Rows items={r.errors}>{(e, i) => <div key={i}>
      <Reference value={e.origin} />{e.field} · {e.code} · {e.remedy}
    </div>}</Rows>;
    if (r.status !== "resolved") return <p role="status">{words.definition} · {r.status}</p>;
    return <>
      <Reference value={r.source} /><code>{r.digest}</code>
      <Rows items={r.definitions}>{d => <div key={JSON.stringify(d.ref)} class="lib-row">
        <Reference value={d.ref} />
        <div>{words.origin} <Reference value={d.origin} /></div>
        <Schema definition={d.definition} />
        <Editor reader={reader} send={send} definition={d.ref} schema={d.definition} />
      </div>}</Rows>
      <h4>{words.requirements}</h4>
      <Rows items={r.uses}>{u => <Requirement use={u} key={u.id} />}</Rows>
    </>;
  }}</Read>;
}

function Part({ reader, target, part, definition, link }: {
  reader: Reader; target: Target; part: string; definition?: PaneDefinition; link?(key: string): void;
}) {
  const entry = definition && entries(definition).find(e => matches(e, part));
  return <Range reader={reader} revision={target.rev} field={part} load={async (signal, span) =>
    replyOf(await reader.call("GET /api/v1/artifacts/:id/revisions/:rev", target,
      { query: { ...reader.location, part, ...span }, signal }))}
    complete={entry && link ? text => <Value field={entry.field} name={part} text={text} link={link} /> : undefined} />;
}

function Contents({ reader, current, schema }: Props & { current: PaneRevision; schema: PaneDefinition }) {
  const [expanded, expand] = useState(false);
  const [selected, set] = useState<string>();
  const [back, remember] = useState<string>();
  const fields = entries(schema);
  const timeline = schema.display === "timeline";
  const parts = current.parts.map(r => r.part).filter(p => p !== undefined);
  function rank(part: string) {
    const i = fields.findIndex(f => matches(f, part));
    return i < 0 ? fields.length : i;
  }
  parts.sort((a, b) => rank(a) - rank(b));
  return <>
    <h4>{timeline ? words.timeline : words.fields} · {parts.length}</h4>
    <div class={timeline ? "lib-timeline" : "lib-actions"}>
      <Rows items={parts}>{(key, i) => <button key={key} aria-pressed={selected === key}
        onClick={() => { remember(undefined); set(key); }}>{i + 1} · {key}</button>}</Rows>
    </div>
    {selected && <div class="lib-row">
      {back && <button onClick={() => { set(back); remember(undefined); }}>{words.back} {back}</button>}
      <h4>{selected}</h4>
      {parts.includes(selected) ? <Part key={selected} reader={reader} target={{ id: current.artifact, rev: current.rev }}
        part={selected} definition={schema} link={key => { remember(selected); set(key); }} /> : <p>{words.missingPart}</p>}
    </div>}
    <button aria-expanded={expanded} onClick={() => expand(!expanded)}>{words.schema} · v{schema.version}</button>
    {expanded && <Schema definition={schema} />}
  </>;
}

function Changes({ reader, target, compare }: Props & { target: Target; compare: string }) {
  const [open, set] = useState<string>();
  return <>
    <p>{target.rev} → {compare}</p>
    <Pages reader={reader} load={async (signal, cursor) => {
      const p = replyOf(await reader.call("GET /api/v1/artifacts/:id/revisions/:rev/compare", target,
        { query: { ...reader.location, compare, cursor }, signal }));
      requireCurrent(p.asOf === target.rev);
      return p;
    }}>{p => <Rows items={p.items}>{d => <div class="lib-row" key={d.key}>
      <button aria-expanded={open === d.key} onClick={() => set(open === d.key ? undefined : d.key)}>{d.key}</button>
      {open === d.key && <>
        <strong>{words.before} · {target.rev}</strong>
        {d.from ? <><Reference value={d.from} /><Part reader={reader} target={target} part={d.key} /></> : words.absent}
        <strong>{words.after} · {compare}</strong>
        {d.to ? <><Reference value={d.to} /><Part reader={reader} target={{ ...target, rev: compare }} part={d.key} /></> : words.absent}
      </>}
    </div>}</Rows>}</Pages>
  </>;
}

function Marks({ reader, target, current, schema, send }: Props & {
  target: Target; current: PaneRevision; schema: PaneDefinition;
}) {
  const digest = current.contentDigest;
  return <Pages reader={reader} load={async (signal, cursor) => {
    const p = replyOf(await reader.call("GET /api/v1/artifacts/:id/revisions/:rev/attestations", target,
      { query: { ...reader.location, digest, cursor }, signal }));
    requireCurrent(p.asOf === target.rev && p.items.every(m => m.artifact.id === target.id && m.artifact.rev === target.rev
      && m.artifact.digest === digest && same(m.definition, current.definition)));
    return p;
  }}>{p => <Rows items={p.items}>{m => <div class="lib-row" key={JSON.stringify(m.ref)}>
    <strong>{m.kind} · {m.by} · {m.role}</strong><When at={m.at} />
    <Reference value={m.ref} />
    {m.kind === "lock" && <Editor {...{ reader, current, schema, send }} definition={current.definition} lock={m.ref} />}
  </div>}</Rows>}</Pages>;
}

function Byline({ row }: { row: PaneRevision }) {
  return <div class="rpe-meta">{row.state} · {row.author} · <When at={row.at} /></div>;
}

function Revision({ reader, head, send }: Props & { head: PaneRevision }) {
  const [older, select] = useState<PaneRevision>();
  const [compare, against] = useState<string>();
  const [section, show] = useState(words.contents);
  const current = older ?? head;
  const { artifact: id, rev, definition, origin } = current;
  const target = { id, rev };
  function open(row?: PaneRevision) {
    select(row);
    against(undefined);
    show(words.contents);
  }
  return <>
    <h3>{id} · {rev}</h3><Byline row={current} />
    {older && <button onClick={() => open()}>{words.back} {head.rev}</button>}
    <Reference value={definition} />
    {current.parent && <div>{words.parent} · {current.parent}</div>}
    {origin && <div>{words.assignment} · {origin.assignment} / {origin.attempt}{origin.piece && " / " + origin.piece}</div>}
    {current.reasonRef && <div>{words.reason} <Reference value={current.reasonRef} /></div>}
    <div class="lib-actions">
      {[words.contents, words.history, words.marks].map(s =>
        <button key={s} aria-pressed={section === s} onClick={() => show(s)}>{s}</button>)}
    </div>
    {section === words.history ? <>
      <Pages reader={reader} load={async (signal, cursor) => {
        const p = replyOf(await reader.call("GET /api/v1/artifacts/:id/history", { id }, { query: { ...reader.location, cursor }, signal }));
        requireCurrent(p.items.every(r => r.artifact === id && r.definition.space === reader.location.space));
        return p;
      }}>{p => <Rows items={p.items}>{r => <div key={r.rev} class="lib-row">
        <Byline row={r} />
        {r.reasonRef && <Reference value={r.reasonRef} />}
        <div class="lib-actions">
          <button disabled={rev === r.rev} onClick={() => open(r)}>{words.open} {r.rev}</button>
          <button disabled={rev === r.rev} aria-pressed={compare === r.rev} onClick={() => against(r.rev)}>{words.compare} {r.rev}</button>
        </div>
      </div>}</Rows>}</Pages>
      {compare && <Changes key={compare} reader={reader} target={target} compare={compare} />}
    </> : <Read key={rev} reader={reader} load={async signal => replyOf(await reader.call(
      "GET /api/v1/artifacts/:id/revisions/:rev/schema", target, { query: reader.location, signal }))}>{schema =>
        section === words.contents ? <>
          <Contents {...{ reader, current, schema }} />
          {!older && <Editor {...{ reader, current, schema, send, definition }} />}
        </> : <Marks {...{ reader, current, target, schema }} send={older ? undefined : send} />
      }</Read>}
  </>;
}

export function ArtifactPanel({ reader, send }: Props) {
  const [selected, select] = useState<Target>();
  const [section, show] = useState(words.library);
  const [source, choose] = useState<Ref>();
  const sources = reader.sources?.filter(s => s.space === reader.location.space);
  const active = sources?.find(s => source && same(source, s));
  return <>
    <div class="lib-actions">
      {[words.library, words.definitions, words.bindings].map(s => <button key={s} aria-pressed={section === s} onClick={() => show(s)}>{s}</button>)}
    </div>
    {section === words.definitions ? <>
      {!sources?.length && <p>{words.noSource}</p>}
      <Rows items={sources ?? []}>{s => <button key={JSON.stringify(s)} aria-pressed={active === s} onClick={() => choose(s)}>
        {s.id} · {s.rev}{s.part && " / " + s.part}
      </button>}</Rows>
      {active && <Source key={JSON.stringify([active, reader.invalidation])} reader={reader} source={active} send={send} />}
    </> : section === words.bindings ? <Bindings key={JSON.stringify([reader.work, reader.invalidation])} reader={reader} /> :
      <Pages key={reader.invalidation} reader={reader} load={async (signal, cursor) => {
        const p = replyOf(await reader.call("GET /api/v1/artifacts", {}, { query: { ...reader.location, cursor }, signal }));
        requireCurrent(p.items.every(r => r.definition.space === reader.location.space));
        return p;
      }}>{p => {
        const head = p.items.find(r => r.artifact === selected?.id && r.rev === selected.rev);
        return <>
          <Rows items={p.items}>{r => <div key={r.artifact} class="lib-row">
            <button aria-pressed={head === r} onClick={() => select({ id: r.artifact, rev: r.rev })}>{r.artifact} · {r.rev}</button>
            <Byline row={r} />
          </div>}</Rows>
          {selected && !head && <p role="status">{words.revisionGone}</p>}
          {head && <Revision key={JSON.stringify([head.artifact, head.rev])} reader={reader} head={head} send={send} />}
        </>;
      }}</Pages>}
  </>;
}
