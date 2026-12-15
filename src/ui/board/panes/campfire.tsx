// Live §5.5. A conversation and its selected exchange, shared with the room.
import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { SceneEvent } from "../../../shared/scene-events";
import { Icon } from "../../icons";
import { useUiSetting } from "../../ui-settings";
import type { SceneProps } from "./scene";
import { context, labels, preview, related, shortcut, sources, speaker, stages, words } from "./scene-facts";

export function Pages<T>({ items, render, name }: {
  items: readonly T[]; render(item: T, index: number): ComponentChildren; name: string;
}) {
  const size = useUiSetting("rowsAtOnce");
  const [offset, set] = useState(0);
  const start = offset < items.length ? offset : 0;
  return <>
    {items.slice(start, start + size).map((item, i) => render(item, start + i))}
    {items.length > size && <div class="sc-bar">
      <button disabled={!start} onClick={() => set(Math.max(0, start - size))}>Previous {name}</button>
      <span>{start + 1}–{Math.min(items.length, start + size)} / {items.length}</span>
      <button disabled={start + size >= items.length} onClick={() => set(start + size)}>Next {name}</button>
    </div>}
  </>;
}

function Passage({ text }: { text: string }) {
  const size = useUiSetting("briefChars") * useUiSetting("boardStreamLines");
  const [index, set] = useState(0);
  const chars = Array.from(text);
  const start = index * size < chars.length ? index * size : 0;
  return <>
    <p dir="auto">{chars.slice(start, start + size).join("")}</p>
    {chars.length > size && <div class="sc-bar">
      <button disabled={!start} onClick={() => set(index - 1)}>Previous text</button>
      <span>{start + 1}–{Math.min(chars.length, start + size)} / {chars.length}</span>
      <button disabled={start + size >= chars.length} onClick={() => set(start / size + 1)}>Next text</button>
    </div>}
  </>;
}

export function Heading({ event: e }: { event: SceneEvent }) {
  const size = useUiSetting("titleChars");
  return <span class="sc-heading">
    <span class="sc-id">#{e.seq}</span>
    <strong>{e.actor && <bdi>{preview(e.actor, size)} · </bdi>}{labels[e.kind]}</strong>
    <span class="sc-stage">{stages[e.stage]}</span>
    {e.beat && <span>Beat {preview(e.beat, size)}</span>}
    {e.take && <span>Take {preview(e.take, size)}</span>}
    {e.parallelGroup && <span>∥ {preview(e.parallelGroup, size)}</span>}
  </span>;
}

export interface Events {
  items: SceneEvent[];
  selected: SceneEvent;
  select(event: SceneEvent, inspect: boolean): void;
  pause(): void;
}

export function Campfire({ items, selected, select, pause, compact, following }: Events & { compact: boolean; following: boolean }) {
  const list = useRef<HTMLOListElement>(null);
  const moveFocus = useRef(false);
  const shown = useRef<SceneEvent | undefined>(undefined);
  const size = useUiSetting("rowsAtOnce");
  const brief = useUiSetting("briefChars");
  const here = items.indexOf(selected);
  const start = Math.max(0, Math.min(here - Math.floor(size / 2), items.length - size));

  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const row = el.querySelector<HTMLButtonElement>('[aria-current="true"]');
    if (moveFocus.current) {
      moveFocus.current = false;
      row?.focus();
    }
    if (following) el.scrollTop = el.scrollHeight;
    else if (row && shown.current !== selected) {
      const bounds = el.getBoundingClientRect();
      const box = row.getBoundingClientRect();
      if (box.top < bounds.top || box.bottom > bounds.bottom) el.scrollTop += box.top - bounds.top;
    }
    shown.current = selected;
  }, [selected, start, following]);

  return <div class="sc-feed">
    {start > 0 && <button onClick={() => select(items[start - 1], false)}>Earlier exchanges</button>}
    <ol class="sc-list" ref={list} aria-label="Exchanges" onScroll={e => {
      const el = e.currentTarget;
      if (following && el.scrollHeight - el.clientHeight - el.scrollTop > 1) pause();
    }}>
      {items.slice(start, start + size).map((event, i) => {
        const speech = event.kind === "speech" || event.kind === "aside";
        return <li key={event.id} data-kind={event.kind}>
          <button aria-current={event === selected} data-exchange={event.seq} tabIndex={event === selected ? 0 : -1}
            onFocus={pause} onClick={() => select(event, true)}
            onKeyDown={e => {
              if (!shortcut(e)) return;
              const index = e.key === "ArrowDown" ? start + i + 1 : e.key === "ArrowUp" ? start + i - 1 :
                e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : null;
              if (index === null) return;
              e.preventDefault();
              e.stopPropagation();
              if (items[index]) {
                moveFocus.current = true;
                select(items[index], false);
              }
            }}>
            <Heading event={event} />
            <span class="sc-words" dir="auto">{preview(words(event), brief)}</span>
            {speech && !compact && <span class="sc-meta">
              To {event.to === null ? "unknown" : preview(event.to.join(", ") || "none", brief)}
              {event.kind === "aside" && <> · Audience {preview(event.audience?.join(", ") ?? "unknown", brief)}</>}
            </span>}
          </button>
        </li>;
      })}
    </ol>
    {start + size < items.length && <button onClick={() => select(items[start + size], false)}>Later exchanges</button>}
  </div>;
}

export function Exchange({ selected, items, select, operator, onReference, switchView, view }: Events &
  Pick<SceneProps, "operator" | "onReference"> & { switchView(): void; view: "campfire" | "tabletop" }) {
  const [references, disclose] = useState(false);
  const jump = selected.playedBy && operator?.(speaker(selected));
  const brief = useUiSetting("briefChars");
  const links = related(selected, items);
  return <>
    <Heading event={selected} />
    <Passage text={words(selected)} />
    <div class="sc-meta"><Passage text={context(selected)} /></div>
    <div class="sc-bar">
      {jump && <button onClick={jump}><Icon name="user" /> Operator</button>}
      <button onClick={switchView}>{view === "campfire" ? "Find on map" : "In conversation"}</button>
    </div>
    {links.length > 0 && <div class="sc-links" role="group" aria-label="Related exchanges">
      <Pages name="links" items={links} render={({ label, other }) =>
        <button key={other.id} onClick={() => select(other, true)}>
          <span>{label} · #{other.seq} · {labels[other.kind]}</span>
          <span dir="auto">{preview(words(other), brief)}</span>
        </button>} />
    </div>}
    <details class="sc-links" onToggle={e => disclose(e.currentTarget.open)}>
      <summary>References</summary>
      {references && <Pages name="references" items={sources(selected)} render={([name, ref], i) =>
        <div key={i}>
          <strong>{name}</strong>
          <Passage text={[ref.space, ref.kind, ref.id, ref.rev, ref.part, ref.digest].filter(s => s !== undefined).join(" · ")} />
          {onReference && <button onClick={() => onReference(ref)}>Open {name.toLowerCase()}</button>}
        </div>} />}
    </details>
  </>;
}
