// UX §§2.2, 3.5, 5.1–5.2 and CORE §6.2. A variable-height window over ordered story turns.
// Each reflow preserves the viewed turn and pixel offset, including when older pages arrive.
import { plainProse, thoughtRuns } from "./thought";
import { compileLinearRegex, initLinearRegexWasm, replaceLinearRegex } from "rp-harness/helpers";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { PinToCaseboard } from "../graphs/PinToCaseboard";
import { artifactRanges, DiegeticCard, type PinArtifact } from "../components/DiegeticCards";
import type { DiegeticArtifact } from "../../blueprints/artifacts";
import { castInk, fallbackCastInk, allocateCastColorsOklch, PALETTES, resolveDialogueStyle, type Voice, type Mode } from "../tokens";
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
type IllustratedBeat=Beat & {artifacts?:readonly DiegeticArtifact[]};
function displayBeat(beat:IllustratedBeat,rules:Rules|undefined,depth:number,live:boolean,source:string,open:boolean,viewer?:string) {
  const text=beat.proseLiteral,speakers=beat.speakerSpans ?? [];
  let index=0;
  const cards=artifactRanges(text,source,live,beat.artifacts,open,viewer);
  const parts:{start:number;end:number;thought:boolean;card?:DiegeticArtifact}[]=[];
  let next=0,skip=0;
  for (const run of thoughtRuns(text)) {
    let left=Math.max(skip,run.start);
    while (next<cards.length && cards[next].start<=run.end) {
      const {start,end,artifact}=cards[next++];
      if (left<start) parts.push({...run,start:left,end:start});
      parts.push({start,end:start,thought:false,card:artifact});
      skip=Math.max(skip,end);
      left=Math.max(left,skip);
    }
    if (left<run.end) parts.push({...run,start:left});
  }
  while (next<cards.length) {
    const {start,artifact}=cards[next++];
    parts.push({start,end:start,thought:false,card:artifact});
  }
  const runs=parts.map(({start,end,thought,card})=>{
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
    return {start,thought,pieces,card};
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
export type CastColorTarget = { actorId:string; name:string; color:string };
export interface CanvasProps {
  povEntityId?:string;
  onPinToCaseboard?:PinArtifact;
  onOpenMind?(actorId:string):void;
  onSwitchPov?(actorId:string):void;
  onChangeCastColor?(target:CastColorTarget):void;
  portraits?:ReadonlyMap<string,string>;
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
  actors?: ReadonlyMap<string, { canonicalName: string; knownName?:string; known_name?:string; demeanor?:string; role?:string; speakerColor?: string; portraitSha256?: string }>;
}
type Style = Pick<CanvasProps, "reading" | "voice" | "mode" | "actors" | "portraits" | "rules" |
  "onOpenMind" | "onPinToCaseboard" | "onSwitchPov" | "onChangeCastColor"> &
  { client: PlayClient; open:boolean; viewer?:string; colors:ReadonlyMap<string,string> };

function Dialogue({speaker,text,style}:{speaker:Speaker;text:string;style:Style}) {
  const {reading,client,voice,mode}=style;
  const id=speaker.speakerEntityId,actor=style.actors?.get(id);
  const name=words(actor?.known_name ?? actor?.knownName ?? speaker.speakerName ?? (style.open?actor?.canonicalName:undefined) ?? "","Speaker");
  const portrait=reading.portraits ? speaker.portraitSha256 ?? style.portraits?.get(id) ?? actor?.portraitSha256 : undefined;
  const color=castInk(actor?.speakerColor) ?? castInk(speaker.speakerColor) ?? style.colors.get(id) ?? fallbackCastInk(id);
  const ink=resolveDialogueStyle(color,PALETTES[voice][mode]["--bg-canvas"],reading.ink);
  const ref=useRef<HTMLSpanElement>(null),card=useRef<HTMLSpanElement>(null);
  const timer=useRef<number|undefined>(undefined);
  const [show,set]=useState(false);
  const hide=()=>{window.clearTimeout(timer.current);set(false);};
  useEffect(()=>()=>window.clearTimeout(timer.current),[]);
  useLayoutEffect(()=>{
    if (!show || !card.current || !ref.current) return;
    const el=card.current;
    el.showPopover?.();
    const position=()=>{
      const r=ref.current!.getBoundingClientRect();
      el.style.left=Math.max(8,Math.min(innerWidth-el.offsetWidth-8,r.left))+"px";
      el.style.top=Math.max(8,Math.min(innerHeight-el.offsetHeight-8,r.bottom+el.offsetHeight+10<innerHeight?r.bottom+4:r.top-el.offsetHeight-4))+"px";
    };
    const outside=(e:Event)=>{if (!ref.current?.contains(e.target as Node)) hide();};
    position();
    document.addEventListener("pointerdown",outside,true);
    window.addEventListener("resize",position);
    document.addEventListener("scroll",position,true);
    return ()=>{
      document.removeEventListener("pointerdown",outside,true);
      window.removeEventListener("resize",position);
      document.removeEventListener("scroll",position,true);
    };
  },[show]);
  return <span ref={ref} onMouseEnter={()=>{window.clearTimeout(timer.current);timer.current=window.setTimeout(()=>set(true),180);}}
    onMouseLeave={()=>{window.clearTimeout(timer.current);if (!ref.current?.contains(document.activeElement)) timer.current=window.setTimeout(hide,220);}}
    onClick={e=>e.stopPropagation()} onKeyDown={e=>{if(e.key==="Escape")hide();}}
    onFocusOut={e=>{if (!e.currentTarget.contains(e.relatedTarget as Node|null)) hide();}}>
    <span role="button" tabIndex={0} aria-expanded={show} class="play-quote" data-ink={reading.ink}
      data-dialogue-voice={reading.dialogueVoice ?? "optical"} style={ink} onClick={()=>{
        window.clearTimeout(timer.current);if (!window.getSelection()?.toString()) set(true);
      }} onKeyDown={e=>{if(e.key==="Enter" || e.key===" "){e.preventDefault();set(!show);}}}>
      {portrait && <Illustration client={client} hash={portrait} portrait alt={name}/>}
      {reading.ink==="subtle" && <span class="play-speaker">{name} </span>}
      {reading.ink==="vivid" && text.startsWith('"') && text.endsWith('"') && text.length>1?"“"+text.slice(1,-1)+"”":text}
    </span>
    {show && <span ref={card} class="speaker-glance" popover="manual" role="dialog" aria-label={name}>
      <span class="speaker-avatar">{portrait?<Illustration client={client} hash={portrait} portrait alt={name}/>:Array.from(name)[0]}</span>
      <span><strong><i style={{background:ink["--speaker"]}}/> {name}</strong>
        <small>{words(actor?.demeanor ?? actor?.role ?? "","Speaking here")}</small></span>
      <button onClick={()=>{
        hide();
        if (style.onOpenMind) style.onOpenMind(id);
        else location.hash=location.hash.split("/play")[0]+"/world/cast/"+encodeURIComponent(id);
      }}>Open Mind →</button>
      {style.onSwitchPov && <button onClick={()=>{hide();style.onSwitchPov?.(id);}}>Switch Active POV</button>}
      {style.onChangeCastColor && <button onClick={()=>{hide();style.onChangeCastColor?.({actorId:id,name,color});}}>Change Cast Color</button>}
    </span>}
  </span>;
}

function Prose({ beat, style, depth=0, live=false, source }: { beat: IllustratedBeat; style: Style; depth?:number; live?:boolean;source:string }) {
  const { reading } = style;
  const {runs,capped}=useMemo(()=>displayBeat(beat,style.rules,depth,live,source,style.open,style.viewer),
    [source,style.open,style.viewer,beat.artifacts,beat.proseLiteral,beat.speakerSpans,style.rules,depth,live]);
  function piece({raw,styled,speaker}:typeof runs[number]["pieces"][number]) {
    const text=capped ? raw : styled ?? raw;
    if (!speaker) return reading.presentation.redactions ?
      text.split(/(\[redacted\])/gi).map(t=>/^\[redacted\]$/i.test(t) ? <span class="play-redacted">{t}</span> : t) : text;
    return <Dialogue speaker={speaker} style={style} text={text}/>;
  }
  return <>{capped && <small class="pill" data-tone="warn">Display Style too long · Showing original</small>}
    {runs.map(({start,thought,pieces,card})=>{
      if (card) return <DiegeticCard key={card.artifactId} card={card} pin={style.onPinToCaseboard} plain={reading.diegeticCards==="plain"}/>;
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
        <Prose source={[seq,turn.activeTakeId,beat.beatIndex].join(":")} beat={beat} style={style} depth={Math.max(0,host.latest-seq)} />
      </div>
      {pill === i && <div class="play-beat-menu row">
        {host.open && <>
          <button onClick={() => onOpenStage(seq, beat.beatIndex, "stage")}>Inspect Stage</button>
          <button onClick={() => onOpenStage(seq, beat.beatIndex, "heard")}>Who Heard</button>
        </>}
        {style.onPinToCaseboard && <PinToCaseboard onPinToCaseboard={style.onPinToCaseboard} source={{
          sourceKind:"chronicle_beat",sourceRef:[seq,turn.activeTakeId,beat.beatIndex].join(":"),
          title:beat.title || "Turn #"+seq+" · Beat "+(i+1),excerptMd:plainProse(beat.proseLiteral),
        }}/>}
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
    {beats.map(beat => <Prose source={[live.activeTurn?.turnSeq,beat.beatIndex].join(":")} key={beat.beatIndex} style={style} live beat={beat} />)}
    {!beats.length && parts.map(part => <Prose source={[live.activeTurn?.turnSeq,part.partName].join(":")} key={part.partName} style={style} live
      beat={{ ...part, beatIndex: part.orderIndex, proseLiteral: part.prose, speakerSpans: part.speakerSpans }} />)}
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
  const colors=useMemo(()=>allocateCastColorsOklch([...(canvas.actors?.keys() ?? [])],
    new Map([...(canvas.actors ?? [])].map(([id,a])=>[id,a.speakerColor ?? ""]))),[canvas.actors]);
  const pin:PinArtifact=canvas.onPinToCaseboard ?? (body=>host.client.write("/caseboard/pins",body));
  const editable=host.owner && !host.readOnly;
  const style:Style = { colors,open:host.open,viewer:canvas.povEntityId ?? host.seatId?.replace(/^(?:character|ensemble|understudy|player):/,""),
    onOpenMind:canvas.onOpenMind,onPinToCaseboard:host.readOnly?undefined:pin,
    onSwitchPov:editable ? canvas.onSwitchPov : undefined,onChangeCastColor:editable ? canvas.onChangeCastColor : undefined,
    rules:canvas.reading.displayStyles ? canvas.rules : undefined,reading:canvas.reading,mode:canvas.mode,
    voice:canvas.voice,client:host.client,actors:canvas.actors,portraits:canvas.portraits };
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
