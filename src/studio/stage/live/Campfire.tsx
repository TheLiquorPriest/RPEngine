// UX §§1.2, 6.1 and API §§1.4, 3, 5, 7. Show only server-projected speech
// for the current perspective. The referee's draft and objections never follow it.
import { useMemo, useState } from "preact/hooks";
import { resolveDialogueStyle } from "../../tokens";
import { EpistemicInspector } from "../EpistemicInspector";
import { plainProse } from "../../play/thought";
import { SceneBrief, type Round } from "../../play/SceneTools";
import { PageButtons, usePages } from "../../workshop/state";
import { Dialog } from "../../components";
import { enc, query, type Chronicle, type PickerPerson as Person, type Perspective, type SceneLine, type Turn } from "../client";
import { Empty, human, Status, useList, useStage, useStageRead } from "../state";
import type { Desk } from "./board";
import { nameOf } from "./board";
import { ReadStatus, useRead } from "../../workshop/state";
import { StagePanels } from "../StagePanels";

function perspective(person: Person): Perspective {
  return { seatId: person.seatId ?? person.entityId, displayName: human(person?.displayName), actorId: person.entityId };
}
function Perspectives({ more, primary, total, choose, close }: {
  primary: Perspective[];
  more: Perspective[]; total: number; choose(item: Perspective): void; close(): void;
}) {
  const [search, set] = useState("");
  const list = useList<Person>("entities/picker", { kinds:"person", q: search.trim(), limit: 50 }, search ? 180 : 0);
  const selected = new Set([...more, ...primary].map(e => e.actorId ?? e.seatId));
  const candidates = [...more.filter(e => human(e.displayName).toLowerCase().includes(search.toLowerCase())),
    ...list.data?.items.map(perspective).filter(e => !selected.has(e.actorId ?? e.seatId)) ?? []];
  return <Dialog title={"More perspectives (" + total + ")"} close={close}>
    <div class="stack fields">
      <input autoFocus type="search" aria-label="Search perspectives" placeholder="Search cast or Company" value={search}
        onInput={e => { set(e.currentTarget.value); list.reset(); }} />
      <div class="st-picks stack">
        {candidates.map(e => <button onClick={() => choose(e)}>{human(e.displayName)}</button>)}
        {!list.data ? <Status read={list} label="Cast" /> : !candidates.length && <p>No matches. Try a different name.</p>}
      </div>{list.pagination}
    </div>
  </Dialog>;
}

function TrialCard({ trial }: { trial: NonNullable<SceneLine["trial"]> }) {
  return <div class="st-trial row"><strong>Trial · {human(trial.notation)}</strong>
    {trial.optionOdds?.map(o=><span class="pill">{human(o.label)} · {(o.probability*100).toFixed(1)}%<progress value={o.probability} max={1}/></span>)}
    {trial.modifiers.map(m => <span>{human(m)}</span>)}<strong>{trial.total}</strong>
    {trial.outcome !== String(trial.total) && <span class="pill">{human(trial.outcome)}</span>}</div>;
}

function Dialogue({ line, viewer, color, canvas }: { canvas: string; line: SceneLine; viewer?: Perspective; color?: string }) {
  const [beat,inspect]=useState("");
  const members = line.participants;
  if (line.private && (!members?.length || (viewer && !members.some(p => p.seatId === viewer.seatId)))) return null;
  const hex = /^#[0-9a-f]{6}$/i;
  const style = color && hex.test(color) && hex.test(canvas) ? resolveDialogueStyle(color, canvas, "subtle") : undefined;
  return <article class={"st-line stack" + (line.private ? " st-whisper" : "")} style={style}>
    {line.private && <div class="row"><span class="pill">🔒 Private Whisper Knot</span>
      <small>{members!.map(p => human(p.displayName)).join(" · ")}</small></div>}
    <strong>{human(line.displayName, "Narrator")}</strong>
    {line.trial && <TrialCard trial={line.trial} />}
    {!viewer && line.turnSeq != null && line.beatIndex != null ?
      <button class="st-prose st-speech" title="Inspect what each character heard"
        onClick={() => inspect(line.turnSeq + ":" + line.beatIndex)}>{human(plainProse(line.text), "Inspect beat")}</button> :
      line.text !== line.trial?.notation && <p class="st-prose">{human(plainProse(line.text), "")}</p>}
    {beat && <Dialog title="Epistemic Divergence" drawer close={()=>inspect("")}><EpistemicInspector beatKey={beat}/></Dialog>}
  </article>;
}
function released(turn: Turn, cast: readonly Person[]): SceneLine[] {
  const lines: SceneLine[] = turn.beats.map(beat => {
    const speaker = cast.find(c => c.entityId === beat.speakerSpans[0]?.speakerEntityId);
    return { displayName: speaker ? human(speaker?.displayName) : "Narrator", text: beat.proseLiteral,
      turnSeq: turn.turnSeq, beatIndex: beat.beatIndex };
  });
  if (turn.rulingAnswer) lines.push({ displayName: "Referee", text: turn.rulingAnswer });
  return lines;
}

export function Campfire({desk}:{desk:Desk}) {
  const stage = useStage();
  const [viewer, view] = useState<Perspective>();
  const [picking, pick] = useState(false);

  const cast = useStageRead<ChronicleCast>("entities/picker?kinds=person&limit=25");
  const read = useStageRead<Chronicle>("chronicle?limit=1", viewer?.seatId);
  function choose(item?: Perspective) { view(item); pick(false); }
  const [brief, showBrief] = useState(false);
  const briefClient = useMemo<Pick<import("../../play/client").PlayClient,"get"|"write">>(() => ({
    get:(suffix, signal) => stage.client.get(stage.path(suffix.slice(1)),signal ?? new AbortController().signal),
    write:(suffix, body, signal, method) => stage.client.write(stage.path(suffix.slice(1)),body,signal,method),
  }), [stage.client,stage.branchId,stage.worldId]);
  const world = useStageRead<{defaultPostureMode:string}>(!viewer && !stage.defaultPostureMode &&
    read.data?.asOfTurnSeq === 0 ? "/worlds/" + enc(stage.worldId) : undefined);
  const setup = (stage.defaultPostureMode ?? world.data?.defaultPostureMode) === "vtt_table" &&
    read.data?.asOfTurnSeq === 0 && !read.data.items.length;
  const people = cast.data?.items ?? [];
  const scene = read.data?.scene;
  const turn = read.data?.items[0];
  const here = turn?.beats.findLast(b => b.placeId)?.placeId;
  const onStage = scene?.onStage ?? people.filter(p => here && p.placeId === here && p.presence !== "away").map(perspective);
  const primary = onStage.filter(p => human(p.displayName, ""));
  const others = [...onStage.filter(p => !primary.includes(p)), ...scene?.company ?? []];
  const count = scene?.castCount ?? people.length;
  const partial = !scene && !!cast.data?.nextCursor;
  const more = Math.max(0, count - primary.length) + (scene?.company.length ?? 0);
  const speakers = [...onStage, ...people.map(perspective)];
  const lines = scene?.lines ?? (turn ? released(turn, people) : []);

  const selected = viewer?.seatId;
  const canvas = typeof document === "undefined" ? "" : getComputedStyle(document.querySelector("[data-voice]") ?? document.body).getPropertyValue("--bg-canvas").trim();
  const colors = new Map(people.map(p => [p.displayName, p.speakerColor]));
  return <section class="stack">
    <div class="row st-heading"><h2>Campfire</h2>
      {read.data && <small>{scene ? scene.working ? "Working…" : "Idle" : "Activity unavailable"}
        {cast.data && <> · {onStage.length}{partial ? "+" : ""} on stage · {count}{partial ? "+" : ""} in world</>}</small>}
      {!viewer && !stage.readOnly && read.data && <button aria-haspopup="dialog" onClick={() => showBrief(true)}>Scene Brief</button>}
    </div>
    {world.error && <Status read={world} label="Table setup"/>}
    {brief && !viewer && read.data && <SceneBrief client={briefClient} scene={scene} head={read.data.headSeq}
      personas={people.map(p => ({ seatId: p.entityId, name: p.displayName }))}
      changed={stage.refresh} close={() => showBrief(false)}/>}
    {!viewer && read.data && <Seats setup={setup} people={people} next={cast.data?.nextCursor} head={read.data.headSeq}/>}
    <nav class="row st-perspectives" aria-label="View as">
      <span class="eyebrow">VIEW AS</span>
      <button aria-pressed={!viewer} onClick={() => choose()}>Referee (All)</button>
      {primary.map(p => <button aria-pressed={selected === p.seatId} onClick={() => choose(p)}>{human(p.displayName)}</button>)}
      {cast.data && <button aria-haspopup="dialog" onClick={() => pick(true)}>More perspectives ({more}{partial ? "+" : ""}) ▾</button>}
    </nav>
    {picking && <Perspectives more={others} primary={primary} total={more} choose={choose} close={() => pick(false)} />}
    {viewer && <div class="row" data-tone="info">Viewing as {human(viewer.displayName)}
      <button onClick={()=>stage.onStepIntoSeat(viewer.seatId,viewer.displayName)}>Step Into Seat</button>
      <button onClick={() => choose()}>Return to Referee</button></div>}
    {cast.error != null && <Status label="Cast" read={cast} />}
    {!read.data ? <Status read={read} label="Campfire" /> : <>
      {!viewer && scene?.objections?.map(o => {
        const name = human(speakers.find(s => s.actorId === o.actorId)?.displayName, "A character");
        return <aside class="callout stack" data-tone="warn" key={o.objectionId}><h3>Cast Objections</h3>
          <p>{name} objects · “{human(o.reason, "Review this beat")}”</p>
          <div class="row">{Object.entries({ kept: "Keep Beat", ask: "Ask Character", revise: "Revise Beat" }).map(([disposition, label]) =>
            <button disabled={stage.busy} onClick={() => void stage.save("cast/" + enc(o.actorId) + "/objections/" + enc(o.objectionId),
              { disposition, expectedHeadSeq: read.data!.headSeq }, "Objection answered")}>{label}</button>)}</div>
        </aside>;
      })}
      {!viewer && desk.view.knots.map((knot,i)=>
        <Knot key={knot.joinedAtSeq} desk={desk} knot={knot} index={i}/>)}
      {!lines.length && <Empty>No dialogue is visible here yet. Start a turn in Play.</Empty>}
      {lines.map(line => <Dialogue line={line} viewer={viewer}
        canvas={canvas} color={colors.get(line.displayName)} />)}
      {!viewer && turn && <StagePanels slot="timeline.receipt.card" realityId={read.data.realityId} />}
    </>}
  </section>;
}
type ChronicleCast = import("../client").Page<Person>;

function Seats({people,head,next,setup}:{setup:boolean;people:readonly Person[];head:number;next?:string|null}) {
  const {save,busy,onStepIntoSeat,fail,show,worldId,branchId,go}=useStage(),round=useStageRead<Round>("table-turn");
  const [person,pick]=useState<Person>(),[url,set]=useState(""),[q,find]=useState("");
  const pages=usePages(),searching=!!q.trim() || pages.previous;
  const seats=useStageRead<ChronicleCast>(searching ? query("entities/picker",{kinds:"person",q:q.trim(),limit:25,cursor:pages.cursor}) : undefined,undefined,q ? 180 : 0);
  const seatId=person?.seatId ?? person?.entityId;
  const viewed=searching ? seats.data?.items ?? [] : people;
  const candidates=person && !viewed.some(p=>p.entityId===person.entityId) ? [person,...viewed] : viewed;
  const ids=[...new Set([...(round.data?.turnOrderSeatIds ?? []),...(round.data?.staged ?? []).map(p=>p.seatId)])];
  return <details class="st-panel" open={setup}><summary>Table &amp; Seats</summary>
    {setup && <section class="callout stack"><h3>Set Up Table &amp; Invite Players</h3>
      <ol>
        <li><a href={"#/w/"+enc(worldId)+"/b/"+enc(branchId)+"/workshop/blueprints"}>Pick Starter or Blueprints</a></li>
        <li><button onClick={()=>go("desk")}>Create Character Seats</button></li>
        <li>Copy Invite Links · Choose a seat below and create its private invitation.</li>
        <li>Preview as Player · Step into the selected seat to see the table.</li>
      </ol></section>}
    <div class="row">
      <input type="search" placeholder="Find a player seat" aria-label="Find a player seat" value={q}
        onInput={e=>{find(e.currentTarget.value);pages.reset();}}/>
      <select aria-label="Player seat" value={seatId ?? ""} onChange={e=>{
        pick(candidates.find(p=>(p.seatId ?? p.entityId)===e.currentTarget.value));set("");
      }}>
        <option value="">Choose a seat</option>{candidates.map(p=><option value={p.seatId ?? p.entityId}>{human(p?.displayName)}</option>)}
      </select><PageButtons {...pages} next={(searching ? seats.data?.nextCursor : next) ?? null}/>
      {seats.error && <Status label="Seats" read={seats}/>}
    <button disabled={busy || !person} onClick={async()=>{
      const result=await save<{joinUrl:string;ok?:boolean}>("invites",{seatId,label:human(person?.displayName)},"Invitation created","POST",{quiet:true,readOnly:true});
      if (result) set(new URL(result.joinUrl,location.href).href);
    }}>Create Invite</button>
    {person && seatId && <button onClick={()=>onStepIntoSeat(seatId,human(person?.displayName))}>Step Into Seat</button>}</div>
    {url && <div class="row"><label>Private invitation<input readOnly value={url} onFocus={e=>e.currentTarget.select()}/></label>
      <button onClick={async()=>{try {await navigator.clipboard.writeText(url);show({summary:"Invitation copied"});}
        catch(error){fail(error);}}}>Copy invite link</button></div>}
    {!round.data ? <Status read={round} label="Round"/> : <>
      <div class="row"><h4>Round {round.data.roundSeq}</h4><button onClick={round.refresh}>Refresh seats</button></div>
      {ids.map((id,i)=><p>{human(people.find(p=>(p.seatId ?? p.entityId)===id)?.displayName,"Seat "+(i+1))} ·
        {round.data!.staged.some(p=>p.seatId===id && p.ready) ? " Ready ✓" : " Waiting"}</p>)}
      <button disabled={busy || !round.data.staged.some(p=>p.ready)} onClick={()=>void save("table-turn/resolve",
        {roundSeq:round.data!.roundSeq,expectedHeadSeq:head},"Round resolved")}>Resolve Round</button>
    </>}
  </details>;
}

// The server supplies the room identity and its membership interval. Read one
// partition only while expanded, using the shell's existing Chord catalog.
type KnotView = Desk["view"]["knots"][number] & {id?:string;members?:readonly string[]};
function Knot({desk,knot,index}:{desk:Desk;knot:KnotView;index:number}) {
  const [open,set]=useState(false);
  const {connection}=useStage();
  const pages=usePages();
  const read=useRead(async signal=>{
    if (!open || !desk.sessionId || !knot.id || !connection) return;
    const catalog=await connection.opened;
    signal.throwIfAborted();
    const room=await catalog.readRooms({id:desk.sessionId,roomId:knot.id,limit:25,
      before:pages.cursor ? Number(pages.cursor) : undefined});
    if (!room.rooms.some(r=>r.id===knot.id) || !room.messages) throw Error("Room unavailable");
    return room.messages;
  },[open,connection,desk.sessionId,knot.id,knot.partedAtSeq,pages.cursor]);
  return <details class="st-panel st-whisper" onToggle={e=>set(e.currentTarget.open)}>
    <summary>Private knot {index+1} · Beat {knot.beatIndex+1} · {knot.partedAtSeq==null ? "Live" : "Closed"}</summary>
    <p>{knot.members?.map(id=>nameOf(desk.view,id)).join(" · ")}</p>
    {open && <>
      {!read.data ? <ReadStatus {...read} label="Whispers"/> : <>
        {!read.data.length && <p>No whispers in this interval.</p>}
        {read.data.map(m=><p class="st-prose" key={m.id}><strong>{nameOf(desk.view,m.actorId)}</strong> · {human(plainProse(m.text),"Room update")}</p>)}
        <PageButtons {...pages} next={read.data.length===25 ? String(Math.min(...read.data.map(m=>m.id))) : null}/>
      </>}
      <button onClick={read.refresh}>Refresh whispers</button>
    </>}
  </details>;
}
