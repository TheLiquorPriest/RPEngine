// UX §§2.2, 3.5, 5.1–5.2 and CORE §6.2. A variable-height window over ordered story turns.
// Each reflow preserves the viewed turn and pixel offset, including when older pages arrive.
import { plainProse, thoughtRuns } from "./thought";
import { compileLinearRegex, initLinearRegexWasm, replaceLinearRegex } from "rp-harness/helpers";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { PALETTES, resolveDialogueStyle, type Voice, type Mode } from "../tokens";
import { words } from "../workshop/http";
import { Plate, Illustration } from "./Media";
import { Heights, locate, saveAnchor, type Anchor } from "./window";
import type { Reading } from "./ReadingComfort";
import type { AuthorChannels, Beat, LiveStory, PlayClient, PlayPostureProps, Speaker, Turn } from "./client";
import { TurnActions, type ActionHost } from "./TurnActions";
import type { StartingTurn } from "./LiveTurnStage";

export interface DisplayStyle {
  pattern:string; flags:string; replacementTemplate:string; placement:string[]; enabled:boolean;
  minDepth?:number|null; maxDepth?:number|null; trimStrings?:string[]; maxOutputBytes?:number;
  engineStatus?:string;
}

export async function compileDisplayStyles(rows:DisplayStyle[]) {
  const active=rows.filter(r=>r.enabled && (!r.engineStatus || r.engineStatus==="active_re2") &&
    r.placement.some(p=>p==="prose" || p==="assistant_output"));
  if (!active.length) return [];
  await initLinearRegexWasm();
  return active.map(rule=>{
    const result=compileLinearRegex(rule.pattern,rule.flags,rule.replacementTemplate);
    if (!result.ok) throw Error(result.message);
    return {...rule,compiled:result.compiled};
  });
}
type Rules=Awaited<ReturnType<typeof compileDisplayStyles>>;

// CORE §6.4 and UX §7.2. Source offsets always refer to the untouched literal.
// Resolve structural markers and attribution before styling visible text, with
// one cumulative expansion budget across the entire beat and all its rules.
function displayBeat(beat:Beat,rules:Rules|undefined,depth:number,live:boolean) {
  const text=beat.proseLiteral,speakers=beat.speakerSpans ?? [];
  let index=0;
  const runs=thoughtRuns(text).map(({start,end,thought})=>{
    let cursor=start;
    if (start>0) while (cursor<end && text[cursor]==="\n") cursor++;
    if (end<text.length) while (end>cursor && text[end-1]==="\n") end--;
    const pieces:{raw:string;styled?:string;speaker?:Speaker}[]=[];
    while (index<speakers.length && speakers[index].start<end) {
      const speaker=speakers[index],left=Math.max(cursor,speaker.start),right=Math.min(end,speaker.end);
      if (right>left) {
        if (left>cursor) pieces.push({raw:text.slice(cursor,left)});
        pieces.push({raw:text.slice(left,right),speaker});
        cursor=right;
      }
      if (speaker.end>end) break;
      index++;
    }
    if (cursor<end) pieces.push({raw:text.slice(cursor,end)});
    return {start,thought,pieces};
  });
  const active=rules?.filter(rule=>(rule.placement.includes("prose") || live && rule.placement.includes("assistant_output")) &&
    depth>=(rule.minDepth ?? 0) && depth<=(rule.maxDepth ?? Infinity));
  if (!active?.length) return {runs,capped:false};
  const encoder=new TextEncoder();
  const cap=Math.min(4*encoder.encode(text).byteLength+65_536,1_048_576);
  let used=0;
  for (const rule of active) {
    let finished=false;
    for (const {pieces} of runs) for (const piece of pieces) {
      let output=piece.styled ?? piece.raw;
      if (!finished) {
        const inputBytes=encoder.encode(output).byteLength;
        const result=replaceLinearRegex(output,rule.compiled,rule.replacementTemplate,
          {maxOutputBytes:Math.min(cap,rule.maxOutputBytes ?? cap)});
        const growth=Math.max(0,result.outputBytes-inputBytes);
        used+=growth;
        if (result.truncatedByCap || used>cap) return {runs,capped:true};
        output=result.output;
        finished=result.matchCount>0 && !rule.compiled.global;
      }
      for (const part of rule.trimStrings ?? []) output=output.replaceAll(part,"");
      piece.styled=output;
    }
  }
  return {runs,capped:false};
}

export type SentInput = { turnSeq: number; takeId: string; author: AuthorChannels; direct?: boolean };
interface CanvasProps {
  sent?: SentInput;
  stagedMove?: string;
  rules?: Rules;
  turns: readonly Turn[];
  target?: Anchor;
  position: { current: Anchor | undefined };
  following: { current: boolean };
  progress?: StartingTurn;
  restored: boolean;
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
type Style = Pick<CanvasProps, "reading" | "voice" | "mode" | "actors" | "rules"> & { client: PlayClient };

function Prose({ beat, style, depth=0, live=false }: { beat: Beat; style: Style; depth?:number; live?:boolean }) {
  const { reading, voice, mode, client } = style;
  const {runs,capped}=useMemo(()=>displayBeat(beat,style.rules,depth,live),
    [beat.proseLiteral,beat.speakerSpans,style.rules,depth,live]);
  function piece({raw,styled,speaker}:typeof runs[number]["pieces"][number]) {
    const text=capped ? raw : styled ?? raw;
    if (!speaker) return reading.presentation.redactions ?
      text.split(/(\[redacted\])/gi).map(t=>/^\[redacted\]$/i.test(t) ? <span class="play-redacted">{t}</span> : t) : text;
    const actor = style.actors?.get(speaker.speakerEntityId);
    const name = words(speaker.speakerName ?? actor?.canonicalName ?? "", "");
    const portrait = speaker.portraitSha256 ?? actor?.portraitSha256;
    const hex = speaker.speakerColor ?? actor?.speakerColor ?? "";
    const palette = PALETTES[voice][mode];
    const color = /^#[a-f\d]{6}$/i.test(hex) ? hex : palette["--fg-primary"];
    const ink = resolveDialogueStyle(color, palette["--bg-canvas"], reading.ink);
    return <span class="play-quote" style={ink}>
      {reading.portraits && portrait && <Illustration client={client} hash={portrait} portrait alt={name} />}
      {reading.ink === "subtle" && name && <span class="play-speaker">{name} </span>}
      {text}
    </span>;
  }
  return <>{capped && <small class="pill" data-tone="warn">Display Style too long · Showing original</small>}
    {runs.map(({start,thought,pieces})=>{
      if (!pieces.length) return null;
      const paragraph=<p class="play-prose" data-letter={reading.presentation.parchment && beat.title==="Letter"}>
        {pieces.map(piece)}
      </p>;
      return thought ? <blockquote class="play-thought" aria-label="Inner thought" key={start}>{paragraph}</blockquote> : paragraph;
    })}</>;
}

function Authorship({ author, excluded, beats }: { author?: AuthorChannels; excluded?: boolean; beats?: readonly Beat[] }) {
  if (!author) return null;
  // A diegetic action can itself be a beat. Keep its anchors and illustration
  // in place and show each word just once, including when actions are revised.
  const action = beats?.some(b => b.playerChannel === "action") ? undefined : author.action;
  const speech = beats?.some(b => b.playerChannel === "speech") ? undefined : author.speech;
  const recipient = author.targetedReplySeatId && words(author.targetedReplySeatName ?? "", "the selected character");
  if (!action && !speech && !recipient && !author.thought && !author.directorsNote && !author.ooc && !author.replyText) return null;
  return <aside class="play-author" aria-label={author.authorName ? "Player input" : "Your input"} data-muted={!!excluded}>
    <div class="eyebrow">{words(author.authorName ?? "", "You")}{recipient && " · Reply to " + recipient}</div>
    {author.replyText && <p>{author.replyText}</p>}
    {action && action !== author.replyText && <p>{action}</p>}
    {speech && speech !== author.replyText && <p>“{speech}”</p>}
    {author.thought && <p><em>{author.thought}</em></p>}
    {author.directorsNote && <details>
      <summary>Your Director's Note</summary><p>{author.directorsNote}</p>
    </details>}
    {author.ooc && <div class="play-ooc">
      <small>OOC · {author.oocMode === "pure_ruling" ? "Pure OOC Ruling · No story time" : "Turn Direction"}</small>
      <p>{author.ooc}</p>
    </div>}
  </aside>;
}

function Chapter({ turn, canvas, style }: { turn: Turn; canvas: CanvasProps; style: Style }) {
  const { host, onOpenStage } = canvas;
  const [pill, reveal] = useState<number>();
  function openBeat(index: number, row: HTMLElement, y: number) {
    if (!host.owner && !host.open) return;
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
  const local = canvas.sent?.turnSeq === seq && canvas.sent.takeId === turn.activeTakeId ? canvas.sent.author : undefined;
  return <section class="play-chapter" ref={ref} onKeyDown={e => {
    if (e.key === "Escape") reveal(undefined);
  }}>
    <div class="play-chapter-title row">
      <span class="eyebrow">Turn {seq}{host.open && turn.bookmarked && " · Bookmarked"}</span>
      {host.open && host.horizon === seq && <span class="pill">Context Horizon</span>}
    </div>
    {long && <details class="play-scrubber">
      <summary>Beat Jump Scrubber</summary>
      <nav class="stack" aria-label="Jump to beat">{turn.beats.map((beat, i) =>
        <button key={beat.beatIndex} onClick={e => {
          e.currentTarget.closest("details")!.open = false;
          const row = ref.current?.querySelector<HTMLElement>('[data-beat="' + beat.beatIndex + '"]');
          row?.scrollIntoView({ block: "start" });
          row?.focus({ preventScroll: true });
        }}>Beat {i + 1} · {words(beat.title ?? plainProse(beat.proseLiteral).trim().match(/^(?:\S+\s*){1,5}/)?.[0] ?? "", "Story")}</button>)}</nav>
    </details>}
    <Authorship author={turn.authorChannelSummary ?? local} excluded={turn.excludePlayerInput} beats={turn.beats}/>
    {turn.rulingAnswer && <aside class="play-ooc" data-muted={!!turn.excludeAiReply}>
      <small>Ruling · No story time</small><p class="play-prose">{turn.rulingAnswer}</p></aside>}
    {turn.beats.map((beat, i) => <div key={beat.beatIndex} class={beat.playerChannel ? "play-beat play-author" : "play-beat"}
      data-muted={!!(beat.playerChannel ? turn.excludePlayerInput : turn.excludeAiReply)} data-beat={beat.beatIndex} tabIndex={-1}
      onMouseEnter={e => {
        if (matchMedia("(hover: hover)").matches && e.currentTarget.matches(":hover")) openBeat(i, e.currentTarget, e.clientY);
      }}
      onMouseLeave={e => { if (!e.currentTarget.contains(document.activeElement)) reveal(undefined); }}
      onFocusIn={e => { if (e.target !== e.currentTarget && (host.owner || host.open)) reveal(i); }} onFocusOut={e => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) reveal(undefined);
      }}>
      {(host.owner || host.open) && <button class="play-tick" aria-label={"Beat " + (i + 1) + " actions"} aria-expanded={pill === i}
        onClick={() => reveal(i)} />}
      <div onClick={e => {
        if (!window.getSelection()?.toString()) openBeat(i, e.currentTarget.parentElement!, e.clientY);
      }}>
        {host.open && beat.retconContinuityBadge && turn.turnSeq < beat.retconContinuityBadge.effectiveTurnSeq &&
          <small class="play-continuity">Continuity note · Turn #{beat.retconContinuityBadge.effectiveTurnSeq}</small>}
        {beat.playerChannel && <div class="eyebrow">{words(beat.authorName ?? turn.authorName ?? turn.authorChannelSummary?.authorName ?? "", "You")}
          {beat.playerChannel === "speech" ? " · Speech" : " · Action"}</div>}
        <Prose beat={beat} style={style} depth={Math.max(0,host.latest-seq)} />
      </div>
      {pill === i && <div class="play-beat-menu row">
        {host.open && <>
          <button onClick={() => onOpenStage(seq, beat.beatIndex, "stage")}>Inspect Stage</button>
          <button onClick={() => onOpenStage(seq, beat.beatIndex, "heard")}>Who Heard</button>
        </>}
        {host.owner && <>
          <button onClick={() => { revise(i); reveal(undefined); }}>Revise From Beat #{i + 1}</button>
          {host.open && <>
            <button onClick={() => { fork(true); reveal(undefined); }}>Branch Here</button>
            <button onClick={() => host.bookmark(turn)}>{turn.bookmarked ? "Remove Bookmark" : "Bookmark"}</button>
          </>}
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

function Draft({ live, style, beats }: { live: LiveStory; style: Style; beats: readonly Beat[] }) {
  const parts = [...(live.parts ?? [])].sort((a, b) => a.orderIndex - b.orderIndex);
  return <div class="play-draft" aria-label="Reply in progress">
    {beats.map(beat => <Prose key={beat.beatIndex} style={style} live beat={beat} />)}
    {!beats.length && parts.map(part => <Prose key={part.partName} style={style} live
      beat={{ beatIndex: part.orderIndex, proseLiteral: part.prose, speakerSpans: part.speakerSpans }} />)}
    {live.thinking && <details><summary>Thinking…</summary><p>{live.thinking}</p></details>}
  </div>;
}

export function ChronicleCanvas(canvas: CanvasProps) {
  const { turns, position, target, storageKey, host, live, earlier, later } = canvas;
  const activeTurn = live?.activeTurn;
  const beats = useMemo(() => {
    const committed = turns.find(t => t.turnSeq === activeTurn?.turnSeq);
    const released = new Map(committed?.beats.map(beat => [beat.beatIndex, beat.proseLiteral]));
    return activeTurn?.completedBeats.filter(beat => released.get(beat.beatIndex) !== beat.proseLiteral)
      .sort((a,b) => a.beatIndex - b.beatIndex) ?? [];
  }, [activeTurn?.completedBeats, activeTurn?.turnSeq, turns]);
  const container = useRef<HTMLDivElement>(null);
  const style = { rules:canvas.reading.displayStyles ? canvas.rules : undefined, reading: canvas.reading, mode: canvas.mode, voice: canvas.voice, client: host.client, actors: canvas.actors };
  const heights = useMemo(() => new Heights(turns.length), [turns]);
  const pending = useRef<Anchor | undefined>(undefined);
  const lastClientHeight = useRef(0);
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
      const height = el.clientHeight;
      const shrink = lastClientHeight.current - height;
      lastClientHeight.current = height;
      if (!height) return;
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
      const following = canvas.following.current && !later;
      if (restore) {
        // A latest-page refresh replaces the streaming draft with measured chapters.
        // Explicit jumps and saved reading positions always keep their own offset.
        el.scrollTop = following && !target ? el.scrollHeight : heights.top(anchor) + offset;
        pending.current = undefined;
      } else {
        const top = changed ? heights.top(anchor) + offset : el.scrollTop;
        if (following && shrink > 0) el.scrollTop = Math.min(el.scrollHeight - height, top + shrink);
        else if (changed) el.scrollTop = top;
      }
      remember();
    };
    measure();
    const observer = new ResizeObserver(measure);
    rows.forEach(row => observer.observe(row));
    observer.observe(el);
    return () => observer.disconnect();
  }, [heights, start, end, target, later]);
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
    if (!later && canvas.following.current && (canvas.stagedMove || canvas.sent && canvas.sent.turnSeq > host.latest || canvas.progress || beats.length || live?.parts?.length)) {
      root().scrollTop = root().scrollHeight;
    }
  }, [canvas.stagedMove, canvas.sent, canvas.progress?.turnSeq, live?.parts, beats.length, later, end]);

  return <div class="play-canvas" style={{ "--play-family": canvas.reading.font === "serif" ? "serif" : "var(--font-" + canvas.reading.font + ")",
    "--play-size": canvas.reading.size + "px", "--play-leading": canvas.reading.leading,
    "--play-measure": canvas.reading.measure + "ch" }}>
    <div class="play-scroll" ref={container} role="feed" aria-label="Chronicle" onScroll={() => {
      remember();
      const el = root();
      canvas.following.current = !later && el.scrollHeight - el.clientHeight - el.scrollTop < 100;
      if (earlier && el.scrollTop < 100) canvas.load("older");
      else if (later && el.scrollHeight - el.scrollTop - el.clientHeight < 100) canvas.load("newer");
    }}>
      <div class="play-before" style={{ height: heights.top(start) + "px" }} />
      {turns.slice(start, end).map((turn, i) => <article tabIndex={0} key={turn.turnSeq}
        data-turn={turn.turnSeq} data-index={start + i} aria-label={"Turn " + turn.turnSeq}>
        <Chapter turn={turn} canvas={canvas} style={style} />
      </article>)}
      <div class="play-after" style={{ height: heights.top(turns.length) - heights.top(end) + "px" }} />
      {end === turns.length && !later && canvas.sent && canvas.sent.turnSeq > host.latest &&
        <div class="play-draft"><Authorship author={canvas.sent.author}/></div>}
      {end === turns.length && !later && canvas.stagedMove && <div class="play-draft">
        <aside class="play-author"><div class="eyebrow">You · Ready for this round</div><p>{canvas.stagedMove}</p></aside>
      </div>}
      {!turns.length && !canvas.stagedMove && !canvas.sent && !canvas.progress && !live?.parts?.length && <div class="empty stack">
        {host.readOnly ? <p>No turns to show at this point in the story.</p> : <>
          <h2>Your story begins here</h2><p>Write an action or speak in character to begin the first scene.</p>
          <button onClick={() => root().closest(".play")?.querySelector("textarea")?.focus()}>Write the first turn</button>
        </>}
      </div>}
      {end === turns.length && !later && live && (beats.length || live.parts?.length || live.thinking) ?
        <Draft live={live} style={style} beats={beats} /> : null}
    </div>
    <BeatAnnouncer live={live} progress={canvas.progress} restored={canvas.restored} latest={host.latest} />
  </div>;
}

// A clock tick or a seat changing tools must never speak over the story.
function BeatAnnouncer({ live, progress, restored, latest }: Pick<CanvasProps,"live" | "progress" | "restored"> & {latest:number}) {
  const seen = useRef({ turn: 0, cast: false, beats: new Set<number>(), fault: "", complete: latest });
  const [notice, say] = useState("");
  useEffect(() => {
    if (!live) return;
    const state = seen.current, active = live.activeTurn, fault = live.recovery;
    const messages: string[] = [];
    if (progress && !progress.reattaching) {
      const seq = progress.turnSeq;
      if (seq !== state.turn) {
        state.turn = seq;
        state.beats.clear();
        state.cast = false;
        state.fault = "";
        messages.push("Turn #" + seq + " started.");
      }
      if (active?.phase === "cast" && !state.cast) {
        state.cast = true;
        messages.push("Turn #" + seq + ": Characters reacting.");
      }
      for (const beat of active?.completedBeats ?? []) {
        if (state.beats.has(beat.beatIndex)) continue;
        state.beats.add(beat.beatIndex);
        messages.push("Turn #" + seq + ": Beat " + (beat.beatIndex + 1) + " ready.");
      }
    } else if (fault) {
      // The abort reply and its subsequent Chronicle projection describe one stop.
      const key = JSON.stringify([fault.turnSeq, fault.faultKind]);
      if (state.fault !== key) {
        state.fault = key;
        messages.push("Turn #" + fault.turnSeq + (fault.faultKind === "stopped" ?
          " stopped." + (restored ? " Your draft is restored." : "") : " needs attention."));
      }
      state.turn = 0;
    } else if (!progress && !live.error && (state.turn || latest > state.complete)) {
      messages.push("Turn #" + (state.turn || latest) + " complete.");
      state.complete = Math.max(latest, live.asOfTurnSeq);
      state.turn = 0;
    }
    if (messages.length) say(messages.join(" "));
  }, [progress, live?.recovery, live?.error, live?.asOfTurnSeq, latest, restored]);
  return <span class="play-announcer" aria-live="polite" aria-atomic="true">{notice}</span>;
}
