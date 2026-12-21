// UX §§2.2, 3.5, 5.1–5.2 and CORE §6.2. A variable-height window over ordered story turns.
// Each reflow preserves the viewed turn and pixel offset, including when older pages arrive.
import { plainProse, thoughtRuns } from "./thought";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { PALETTES, resolveDialogueStyle, type Voice, type Mode } from "../tokens";
import { words } from "../workshop/http";
import { Plate, Illustration } from "./Media";
import { Heights, locate, saveAnchor, type Anchor } from "./window";
import type { Reading } from "./ReadingComfort";
import type { Beat, LiveStory, PlayClient, PlayPostureProps, Turn } from "./client";
import { TurnActions, type ActionHost } from "./TurnActions";

interface CanvasProps {
  turns: readonly Turn[];
  target?: Anchor;
  position: { current: Anchor | undefined };
  storageKey: string;
  reading: Reading;
  voice: Voice;
  mode: Mode;
  live?: LiveStory;
  host: ActionHost;
  earlier: boolean;
  later: boolean;
  load(edge: "older" | "newer"): void;
  onOpenStage: PlayPostureProps["onOpenStage"];
  actors?: ReadonlyMap<string, { canonicalName: string; speakerColor?: string; portraitSha256?: string }>;
}
type Style = Pick<CanvasProps, "reading" | "voice" | "mode" | "actors"> & { client: PlayClient };

function Prose({ beat, style }: { beat: Beat; style: Style }) {
  const { reading, voice, mode, client } = style;
  const text = beat.proseLiteral;
  function spanRange(from: number, to: number) {
    if (from>0) while (from<to && text[from]==="\n") from++;
    if (to<text.length) while (to>from && text[to-1]==="\n") to--;
    if (to===from) return null;
    const spans: ComponentChildren[] = [];
    let cursor = from;
    for (const span of beat.speakerSpans ?? []) {
      const start = Math.max(from, span.start), end = Math.min(to, span.end);
      if (start < cursor || end <= start || end > text.length) continue;
      const actor = style.actors?.get(span.speakerEntityId);
      const name = words(span.speakerName ?? actor?.canonicalName ?? "", "");
      const portrait = span.portraitSha256 ?? actor?.portraitSha256;
      const hex = span.speakerColor ?? actor?.speakerColor ?? "";
      const palette = PALETTES[voice][mode];
      const color = /^#[a-f\d]{6}$/i.test(hex) ? hex : palette["--fg-primary"];
      const ink = resolveDialogueStyle(color, palette["--bg-canvas"], reading.ink);
      spans.push(text.slice(cursor, start), <span class="play-quote" style={ink}>
        {reading.portraits && portrait && <Illustration client={client} hash={portrait} portrait alt={name} />}
        {reading.ink === "subtle" && name && <span class="play-speaker">{name} </span>}
        {text.slice(start, end)}
      </span>);
      cursor = end;
    }
    spans.push(text.slice(cursor, to));
    return <p class="play-prose" data-letter={reading.presentation.parchment && beat.title === "Letter"}>
      {reading.presentation.redactions ? spans.map(s => typeof s === "string"
        ? s.split(/(\[redacted\])/gi).map(t => /^\[redacted\]$/i.test(t) ? <span class="play-redacted">{t}</span> : t) : s) : spans}
    </p>;
  }
  return <>{thoughtRuns(text).map(({ start, end, thought }) => thought ?
    <blockquote class="play-thought" aria-label="Inner thought" key={start}>{spanRange(start,end)}</blockquote> :
    spanRange(start,end))}</>;
}

function Chapter({ turn, canvas, style }: { turn: Turn; canvas: CanvasProps; style: Style }) {
  const { host, onOpenStage } = canvas;
  const [pill, reveal] = useState<number>();
  function openBeat(index: number, row: HTMLElement, y: number) {
    if (!host.owner) return;
    const rect = row.getBoundingClientRect();
    const frame = row.closest(".play-scroll")!.getBoundingClientRect();
    const top = Math.min(y + 22, frame.bottom - 100);
    row.style.setProperty("--beat-top", Math.max(0, frame.top - rect.top, top - rect.top) + "px");
    reveal(index);
  }
  const [revision, revise] = useState<number>();
  const [branch, fork] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const long = useMemo(() => {
    let n = 0;
    for (const beat of turn.beats) {
      for (const _word of plainProse(beat.proseLiteral).matchAll(/\S+/g)) if (++n > 1500) return true;
    }
    return false;
  }, [turn.beats]);
  const pictures = turn.turnPictures?.filter(p => p.state !== "lost");
  const seq = turn.turnSeq;
  return <section class="play-chapter" ref={ref} onKeyDown={e => {
    if (e.key === "Escape") reveal(undefined);
  }}>
    <div class="play-chapter-title row">
      <span class="eyebrow">Turn {seq}{turn.bookmarked && " · Bookmarked"}</span>
      {host.horizon === seq && <span class="pill">Context Horizon</span>}
    </div>
    {long && <details class="play-scrubber">
      <summary>Beat Jump Scrubber</summary>
      <nav class="stack" aria-label="Jump to beat">{turn.beats.map((beat, i) =>
        <button key={beat.beatIndex} onClick={e => {
          e.currentTarget.closest("details")!.open = false;
          const row = ref.current?.querySelector<HTMLElement>('[data-beat="' + beat.beatIndex + '"]');
          row?.scrollIntoView({ block: "start" });
          row?.focus({ preventScroll: true });
        }}>Beat {i + 1} · {words(beat.title ?? plainProse(beat.proseLiteral).trim().split(/\s+/).slice(0, 5).join(" "), "Story")}</button>)}</nav>
    </details>}
    {turn.rulingAnswer && <p class="play-prose">{turn.rulingAnswer}</p>}
    {turn.beats.map((beat, i) => <div key={beat.beatIndex} class="play-beat" data-beat={beat.beatIndex} tabIndex={-1}
      onMouseEnter={e => {
        if (matchMedia("(hover: hover)").matches && e.currentTarget.matches(":hover")) openBeat(i, e.currentTarget, e.clientY);
      }}
      onMouseLeave={e => { if (!e.currentTarget.contains(document.activeElement)) reveal(undefined); }}
      onFocusIn={e => { if (e.target !== e.currentTarget && host.owner) reveal(i); }} onFocusOut={e => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) reveal(undefined);
      }}>
      {host.owner && <button class="play-tick" aria-label={"Beat " + (i + 1) + " actions"} aria-expanded={pill === i}
        onClick={() => reveal(i)} />}
      <div onClick={e => {
        if (!window.getSelection()?.toString()) openBeat(i, e.currentTarget.parentElement!, e.clientY);
      }}>
        {host.open && beat.retconContinuityBadge && turn.turnSeq < beat.retconContinuityBadge.effectiveTurnSeq &&
          <small class="play-continuity">Continuity note · Turn #{beat.retconContinuityBadge.effectiveTurnSeq}</small>}
        <Prose beat={beat} style={style} />
      </div>
      {pill === i && <div class="play-beat-menu row">
        {host.open && <>
          <button onClick={() => onOpenStage(seq, beat.beatIndex, "stage")}>Inspect Stage</button>
          <button onClick={() => onOpenStage(seq, beat.beatIndex, "heard")}>Who Heard</button>
        </>}
        {host.owner && <>
          <button onClick={() => { revise(i); reveal(undefined); }}>Revise From Beat #{i + 1}</button>
          <button onClick={() => { fork(true); reveal(undefined); }}>Branch Here</button>
          <button onClick={() => host.bookmark(turn)}>{turn.bookmarked ? "Remove Bookmark" : "Bookmark"}</button>
        </>}
        <button aria-label="Close beat actions" onClick={() => reveal(undefined)}>×</button>
      </div>}
      {pictures?.filter(p => p.beatIndex === beat.beatIndex || p.beatIndex == null && i === turn.beats.length - 1)
        .map(p => <Plate key={p.mediaSha256} client={style.client} picture={p} />)}
    </div>)}
    {host.owner && <TurnActions turn={turn} host={host} revision={revision} branch={branch}
      close={() => { revise(undefined); fork(false); }} />}
  </section>;
}

function Draft({ live, style }: { live: LiveStory; style: Style }) {
  const parts = [...(live.parts ?? [])].sort((a, b) => a.orderIndex - b.orderIndex);
  return <div class="play-draft" aria-label="Reply in progress">
    {parts.map(part => <Prose key={part.partName} style={style}
      beat={{ beatIndex: part.orderIndex, proseLiteral: part.prose, speakerSpans: part.speakerSpans }} />)}
    {live.thinking && <details><summary>Thinking…</summary><p>{live.thinking}</p></details>}
  </div>;
}

export function ChronicleCanvas(canvas: CanvasProps) {
  const { turns, position, target, storageKey, host, live, earlier, later } = canvas;
  const container = useRef<HTMLDivElement>(null);
  const style = { reading: canvas.reading, mode: canvas.mode, voice: canvas.voice, client: host.client, actors: canvas.actors };
  const heights = useMemo(() => new Heights(turns.length), [turns]);
  const pending = useRef<Anchor | undefined>(undefined);
  const [range, setRange] = useState<{ first: number; count: number; heights: Heights }>();
  const [, resize] = useState(0);

  const firstRow = Math.max(0, locate(turns, target?.seq ?? Infinity) - 5);
  const start = range?.heights === heights ? range.first : firstRow;
  const end = Math.min(turns.length, start + (range?.heights === heights ? range.count : 12));
  const root = () => container.current!;
  const remember = () => {
    const el = root();
    if (!el.clientHeight || !turns.length) return;
    const index = heights.index(el.scrollTop + 0.5);
    const offset = el.scrollTop - heights.top(index);
    position.current = { seq: turns[index].turnSeq, offset: Math.abs(offset) < 1 ? 0 : offset };
    const first = Math.max(0, index - 4);
    const count = Math.min(39, Math.max(12, heights.index(el.scrollTop + el.clientHeight) - first + 5));
    setRange(old => old?.first === first && old.count === count && old.heights === heights ?
      old : { first, count, heights });
  };
  useLayoutEffect(() => {
    const persist = () => saveAnchor(storageKey, position.current);
    window.addEventListener("pagehide", persist);
    return () => { persist(); window.removeEventListener("pagehide", persist); };
  }, [storageKey]);
  useLayoutEffect(() => {
    pending.current = turns.length ? (target ?? { seq: turns.at(-1)!.turnSeq, offset: 0 }) : undefined;
    if (!turns.length) position.current = undefined;
  }, [turns, target]);
  useLayoutEffect(() => {
    const el = root();
    const rows = el.querySelectorAll<HTMLElement>("[data-turn]");
    const measure = () => {
      if (!el.clientHeight) return;
      // Restoring a long chapter against estimates would clamp the offset to the wrong row.
      const restore = pending.current;
      const anchor = restore ? locate(turns, restore.seq) : heights.index(el.scrollTop + 0.5);
      const distance = el.scrollTop - heights.top(anchor);
      const offset = restore?.offset ?? (Math.abs(distance) < 1 ? 0 : distance);
      let changed = false;
      for (const row of rows) {
        if (heights.measure(Number(row.dataset.index), row.getBoundingClientRect().height)) changed = true;
      }
      if (changed) {
        const top = el.querySelector<HTMLElement>(".play-before")!;
        const bottom = el.querySelector<HTMLElement>(".play-after")!;
        top.style.height = heights.top(start) + "px";
        bottom.style.height = (heights.top(turns.length) - heights.top(end)) + "px";
        resize(n => n + 1);
      }
      if (restore || changed) {
        pending.current = undefined;
        el.scrollTop = heights.top(anchor) + offset;
      }
      remember();
    };
    measure();
    const observer = new ResizeObserver(measure);
    rows.forEach(row => observer.observe(row));
    observer.observe(el);
    return () => observer.disconnect();
  }, [heights, start, end, target]);
  useLayoutEffect(() => {
    // A short page or a seek to the first row may produce no scroll event.
    const frame = requestAnimationFrame(() => {
      const el = root();
      if (!el.clientHeight) return;
      if (earlier && el.scrollTop < 100) canvas.load("older");
      else if (later && el.scrollHeight - el.scrollTop - el.clientHeight < 100) canvas.load("newer");
    });
    return () => cancelAnimationFrame(frame);
  }, [turns, earlier, later]);
  useLayoutEffect(() => {
    if (!later && live?.parts?.length && root().scrollHeight - root().clientHeight - root().scrollTop < 100) {
      root().scrollTop = root().scrollHeight;
    }
  }, [live?.parts, later]);

  return <div class="play-canvas" style={{ "--play-family": canvas.reading.font === "serif" ? "serif" : "var(--font-" + canvas.reading.font + ")",
    "--play-size": canvas.reading.size + "px", "--play-leading": canvas.reading.leading,
    "--play-measure": canvas.reading.measure + "ch" }}>
    <div class="play-scroll" ref={container} role="feed" aria-label="Chronicle" onScroll={() => {
      remember();
      const el = root();
      if (earlier && el.scrollTop < 100) canvas.load("older");
      else if (later && el.scrollHeight - el.scrollTop - el.clientHeight < 100) canvas.load("newer");
    }}>
      <div class="play-before" style={{ height: heights.top(start) + "px" }} />
      {turns.slice(start, end).map((turn, i) => <article tabIndex={0} key={turn.turnSeq}
        data-turn={turn.turnSeq} data-index={start + i} aria-label={"Turn " + turn.turnSeq}>
        <Chapter turn={turn} canvas={canvas} style={style} />
      </article>)}
      <div class="play-after" style={{ height: heights.top(turns.length) - heights.top(end) + "px" }} />
      {!turns.length && !live?.parts?.length && <div class="empty stack">
        <h2>Your story begins here</h2><p>Write an action or speak in character to begin the first scene.</p>
        <button onClick={() => root().closest(".play")?.querySelector("textarea")?.focus()}>Write the first turn</button>
      </div>}
      {end === turns.length && !later && live && (live.parts?.length || live.thinking) ? <Draft live={live} style={style} /> : null}
    </div>
    <BeatAnnouncer live={live} latest={host.latest} final={turns.at(-1)} />
  </div>;
}

// A published part can appear in many stream snapshots. Read only transitions.
function BeatAnnouncer({live,latest,final}:{live?:LiveStory;latest:number;final?:Turn}) {
  const seen=useRef({turn:0,parts:new Set<number>(),complete:latest});
  const [notice,say]=useState("");
  useEffect(()=>{
    const state=seen.current, turn=live?.turnSeq ?? latest+1;
    const messages:string[]=[];
    if (turn>state.turn && live?.parts?.length) { state.turn=turn; state.parts.clear(); }
    if (turn===state.turn) for (const part of live?.parts ?? []) {
      if (part.status!=="released" || state.parts.has(part.orderIndex)) continue;
      state.parts.add(part.orderIndex);
      messages.push("Turn "+turn+", beat "+(part.orderIndex+1)+" released.");
    }
    if (latest>state.complete) {
      if (final?.turnSeq===latest) for (const beat of final.beats) {
        if (state.turn===latest && state.parts.has(beat.beatIndex)) continue;
        messages.push("Turn "+latest+", beat "+(beat.beatIndex+1)+" released.");
      }
      state.complete=latest;
      messages.push("Turn "+latest+" complete.");
    }
    if (messages.length) say(messages.join(" "));
  },[live?.parts,live?.turnSeq,latest,final]);
  return <span class="play-announcer" aria-live="polite" aria-atomic="true">{notice}</span>;
}
