// Live §5.5. A visible request owns one page or one range. Never retain a
// previous answer through a scope change or turn a missing span into text.
import { libraryWords as words } from "./library-words";
import type { ComponentChildren } from "preact";
import { useLayoutEffect, useState } from "preact/hooks";
import type { Ref, ScopeRef } from "../../../shared/api";
import type { PaneRange } from "../../../shared/panes";
import { RpeError } from "../../client";
import { useUiSetting } from "../../ui-settings";
import { pathKey, type Reader } from "./library-routes";

export function requireCurrent(ok: unknown): asserts ok {
  if (!ok) throw new RpeError(409, "stale");
}

function verify(reader: Reader, p: { scope: ScopeRef; generation: string }) {
  requireCurrent(p.generation === reader.location.generation && pathKey(p.scope) === pathKey(reader.location));
}

export function Read<T>({ reader, load, children }: {
  reader: Reader; load(signal: AbortSignal): Promise<T>; children(result: T): ComponentChildren;
}) {
  const [answer, set] = useState<{ value: T } | { failed: true }>();
  const [retry, again] = useState(0);
  useLayoutEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function start() {
      try {
        const value = await load(signal);
        if (!signal.aborted) set({ value });
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof RpeError) reader.refuse(error.status);
        set({ failed: true });
      }
    }
    void start();
    return () => controller.abort();
  }, [retry]);
  if (!answer) return <p role="status" aria-busy="true">{words.reading}</p>;
  if ("failed" in answer) return <div role="alert">{words.failed}{" "}
    <button onClick={() => { set(undefined); again(retry + 1); }}>{words.retry}</button></div>;
  return <>{children(answer.value)}</>;
}

interface Page {
  generation: string;
  scope: ScopeRef;
  asOf: string;
  gaps: { reason: string }[];
  items: unknown[];
  more: boolean;
  next?: string;
}

export function Pages<T extends Page>({ reader, load, children }: {
  reader: Reader;
  load(signal: AbortSignal, cursor?: string): Promise<T>;
  children(page: T): ComponentChildren;
}) {
  const [position, go] = useState<{ cursor: string; asOf: string }>();
  return <Read key={position?.cursor} reader={reader} load={async signal => {
    const page = await load(signal, position?.cursor);
    verify(reader, page);
    requireCurrent((!position || position.asOf === page.asOf)
      && page.more === !!page.next && (!page.more || page.next !== position?.cursor));
    return page;
  }}>{page => <>
    {page.gaps.length > 0 && <p role="status">{words.gaps} · {[...new Set(page.gaps.map(g => g.reason))].join(", ")}</p>}
    {children(page)}
    {!page.items.length && !page.gaps.length && <p class="rpe-meta">{words.emptyPage}</p>}
    <div class="lib-actions">
      {position && <button onClick={() => go(undefined)}>{words.first}</button>}
      {page.next && <button onClick={() => page.next && go({ cursor: page.next, asOf: page.asOf })}>{words.nextPage}</button>}
    </div>
  </>}</Read>;
}

/** Bound the mounted portion even when a returned page or a form has many entries. */
export function Rows<T>({ items, children }: { items: readonly T[]; children(item: T, index: number): ComponentChildren }) {
  const size = Math.min(useUiSetting("rowsAtOnce"), useUiSetting("boardRows"));
  const [offset, move] = useState(0);
  const from = offset < items.length ? offset : 0;
  return <>
    {items.slice(from, from + size).map((item, i) => children(item, from + i))}
    {items.length > size && <div class="lib-actions">
      <button disabled={!from} onClick={() => move(Math.max(0, from - size))}>{words.previous}</button>
      <span role="status">{from + 1}–{Math.min(items.length, from + size)} {words.of} {items.length}</span>
      <button disabled={from + size >= items.length} onClick={() => move(from + size)}>{words.next}</button>
    </div>}
  </>;
}

export function Reference({ value }: { value: Ref }) {
  return <details><summary>{value.kind} · {value.id} · {value.rev}{value.part && " / " + value.part}</summary>
    <code>{value.space} · {value.digest}</code></details>;
}

export function When({ at }: { at: number }) {
  const d = new Date(at);
  return <time dateTime={Number.isFinite(d.getTime()) ? d.toISOString() : undefined}>{d.toLocaleString()}</time>;
}

export function Range({ reader, revision, field, load, complete }: {
  reader: Reader; revision: string; field: string;
  load(signal: AbortSignal, span: { from: number; to: number; cursor?: string }): Promise<PaneRange>;
  complete?(text: string): ComponentChildren;
}) {
  const [point, move] = useState<{ from: number; cursor?: string; total?: number }>({ from: 0 });
  // Both stores apply their byte and scan budgets and supply the next UTF-16 boundary.
  const to = Number.MAX_SAFE_INTEGER;
  return <Read reader={reader} key={point.from} load={async signal => {
    const p = await load(signal, { from: point.from, to, cursor: point.cursor });
    verify(reader, p);
    requireCurrent(p.revision === revision && p.field === field && p.from === point.from
      && Number.isSafeInteger(p.to) && p.to >= p.from && p.to <= (p.total ?? to) && (point.total === undefined || p.total === point.total)
      && (p.text === undefined || (p.text.length === p.to - p.from && p.text.isWellFormed()))
      && (p.next === undefined ? !p.cursor : p.next === p.to && p.next > p.from && p.cursor && p.cursor !== point.cursor));
    return p;
  }}>{p => <>
    <div class="rpe-meta">{p.from}–{p.to}{p.total !== undefined && " of " + p.total} · UTF-16</div>
    {p.missing.length > 0 && <p role="status">{words.spans} · {p.missing.map(m => m.from + "–" + m.to).join(", ")}</p>}
    {p.text === undefined || p.missing.length ? <p>{words.noText}</p> :
      p.from === 0 && p.total === p.to && !p.cursor && complete ? complete(p.text)
        : <pre class="rpe-pre prose">{p.text || words.empty}</pre>}
    <div class="lib-actions">
      {point.from > 0 && <button onClick={() => move({ from: 0 })}>{words.start}</button>}
      {p.next !== undefined && <button onClick={() => move({ from: p.to, cursor: p.cursor, total: p.total })}>{words.more}</button>}
      {!p.cursor && p.total !== undefined && p.total > p.to && <span>{words.end}</span>}
    </div>
  </>}</Read>;
}
