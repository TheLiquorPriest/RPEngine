// UX §§1.2, 6.1 and API §§1.4, 3, 5, 7. Show only server-projected speech
// for the current perspective. The referee's draft and objections never follow it.
import { useState } from "preact/hooks";
import { resolveDialogueStyle } from "../tokens";
import { EpistemicInspector } from "./EpistemicInspector";
import { plainProse } from "../play/thought";
import type { Round } from "../play/SceneTools";
import { PageButtons, usePages } from "../workshop/state";
import { Dialog } from "../components";
import { enc, query, type Chronicle, type Person, type Perspective, type SceneLine, type CampfireScene, type Turn } from "./client";
import { actorName, Confirm, Empty, human, Segments, Status, title, useList, useNarrowScreen, useStage, useStageRead } from "./state";
import { StagePanels } from "./StagePanels";

function perspective(person: Person): Perspective {
  return { seatId: person.seatId ?? person.entityId, displayName: actorName(person), actorId: person.entityId };
}
function Perspectives({ more, primary, total, choose, close }: {
  primary: Perspective[];
  more: Perspective[]; total: number; choose(item: Perspective): void; close(): void;
}) {
  const [search, set] = useState("");
  const list = useList<Person>("cast", { q: search.trim(), limit: 50 }, search ? 180 : 0);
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

function Director({ turnSeq, headSeq }: { turnSeq: number; headSeq: number }) {
  const { busy, save } = useStage();
  const [text, edit] = useState("");
  const root = "turns/" + turnSeq + "/";
  async function send(whenBusy: "steer" | "followUp") {
    if (await save(root + "steer", { text, whenBusy, requestId: crypto.randomUUID() }, "Direction submitted")) edit("");
  }
  return <aside class="st-panel st-director stack">
    <h3>Director</h3>
    <textarea aria-label="Direction" rows={3} value={text} maxLength={512} disabled={busy}
      placeholder="Direct this turn or queue a follow-up…" onInput={e => edit(e.currentTarget.value)} />
    <div class="row">
      <button class="primary" disabled={busy || !text.trim()} onClick={() => void send("steer")}>Steer</button>
      <button disabled={busy || !text.trim()} onClick={() => void send("followUp")}>Follow Up</button>
      <button disabled={busy} onClick={() => void save(root + "pause", {}, "Turn paused")}>Pause</button>
      <button disabled={busy} onClick={() => void save(root + "resume", {}, "Turn resumed")}>Resume</button>
      <button disabled={busy} onClick={() => void save(root + "continue", { expectedHeadSeq: headSeq }, "Turn continued")}>Continue</button>
      <Confirm label="Abort" target={"Turn #" + turnSeq} accept={() => void save(root + "abort", {}, "Turn stopped")} />
    </div>
  </aside>;
}

function Outline({ draft }: { draft?: CampfireScene["draft"] }) {
  if (!draft) return <Empty>The Author hasn’t shared an outline or draft for this turn.</Empty>;
  return <article class="st-panel stack">
    <div class="row"><h3>Beat outline</h3><span class="pill">{draft.locked ? "Locked v" + draft.revision : "Unlocked"}</span></div>
    <ol>{draft.outline.map(line => <li>{human(line, "Beat")}</li>)}</ol>
    {draft.amendments.map(note => <p><strong>Amendment · </strong>{human(note)}</p>)}
    {draft.obligations.map(note => <p><strong>Required · </strong>{human(note)}</p>)}
    {draft.parts.toSorted((a,b) => a.orderIndex - b.orderIndex).map(part => <section key={part.partName} class="stack">
      <h3>{title(part.partName)} · {title(part.status)}</h3><p class="st-prose">{human(plainProse(part.prose), "Awaiting text")}</p>
    </section>)}
  </article>;
}

function TrialCard({ trial }: { trial: NonNullable<SceneLine["trial"]> }) {
  return <div class="st-trial row"><strong>Trial · {human(trial.notation)}</strong>
    {trial.optionOdds?.map(o=><span class="pill">{o.label} · {(o.probability*100).toFixed(1)}%</span>)}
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
    return { displayName: speaker ? actorName(speaker) : "Narrator", text: beat.proseLiteral,
      turnSeq: turn.turnSeq, beatIndex: beat.beatIndex };
  });
  if (turn.rulingAnswer) lines.push({ displayName: "Referee", text: turn.rulingAnswer });
  return lines;
}

export function CampfireStage() {
  const stage = useStage();
  const [viewer, view] = useState<Perspective>();
  const [picking, pick] = useState(false);
  const [tab, change] = useState("Public room");
  const compact = useNarrowScreen("(max-width: 1023px)");
  const cast = useStageRead<ChronicleCast>("cast?limit=100");
  const read = useStageRead<Chronicle>("chronicle?limit=1", viewer?.seatId);
  function choose(item?: Perspective) { view(item); pick(false); change("Public room"); }
  const people = cast.data?.items ?? [];
  const scene = read.data?.scene;
  const turn = read.data?.items[0];
  const here = turn?.beats.findLast(b => b.placeId)?.placeId;
  const onStage = scene?.onStage ?? people.filter(p => here && p.placeId === here && p.presence !== "away").map(perspective);
  const primary = onStage.filter(p => human(p.displayName, "")).slice(0, 5);
  const others = [...onStage.filter(p => !primary.includes(p)), ...scene?.company ?? []];
  const count = scene?.castCount ?? people.length;
  const partial = !scene && !!cast.data?.nextCursor;
  const more = Math.max(0, count - primary.length) + (scene?.company.length ?? 0);
  const speakers = [...onStage, ...people.map(perspective)];
  const lines = scene?.lines ?? (turn ? released(turn, people) : []);
  const seq = scene?.turnSeq ?? turn?.turnSeq;
  const selected = viewer?.seatId;
  const canvas = typeof document === "undefined" ? "" : getComputedStyle(document.querySelector("[data-voice]") ?? document.body).getPropertyValue("--bg-canvas").trim();
  const colors = new Map(people.map(p => [p.canonicalName, p.speakerColor]));
  return <section class="stack">
    <div class="row st-heading"><h2>Campfire &amp; Ensemble</h2>
      {read.data && <small>{scene ? scene.working ? "Working…" : "Idle" : "Activity unavailable"}
        {cast.data && <> · {onStage.length}{partial ? "+" : ""} on stage · {count}{partial ? "+" : ""} in world</>}</small>}
    </div>
    {!viewer && read.data && <Seats people={people} next={cast.data?.nextCursor} head={read.data.headSeq}/>}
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
      {!viewer && !scene?.objections && people.some(p => p.pendingObjectionCount) &&
        <Empty>Cast Objections are waiting. Details are unavailable.</Empty>}
      {compact && !viewer && seq != null && <details><summary>Director controls</summary>
        <Director key={seq} turnSeq={seq} headSeq={read.data.headSeq} />
      </details>}
      <div class="st-split"><div class="stack">
        {!viewer && <Segments items={["Public room", "Outline & Draft"]} current={tab} change={change} />}
        {tab === "Outline & Draft" ? <Outline draft={scene?.draft} /> : <>
          {!lines.length && <Empty>No dialogue is visible here yet. Start a turn in Play.</Empty>}
          {lines.map(line => <Dialogue line={line} viewer={viewer}
            canvas={canvas} color={colors.get(line.displayName)} />)}
          {!viewer && turn && <StagePanels slot="timeline.receipt.card" realityId={read.data.realityId} />}
        </>}
      </div>{!compact && !viewer && seq != null && <Director key={seq} turnSeq={seq} headSeq={read.data.headSeq} />}</div>
    </>}
  </section>;
}
type ChronicleCast = import("./client").Page<Person>;

function Seats({people,head,next}:{people:readonly Person[];head:number;next?:string|null}) {
  const {save,busy,onStepIntoSeat}=useStage(),round=useStageRead<Round>("table-turn");
  const [person,pick]=useState<Person>(),[url,set]=useState(""),[q,find]=useState("");
  const pages=usePages(),searching=!!q.trim() || pages.previous;
  const seats=useStageRead<ChronicleCast>(searching ? query("cast",{q:q.trim(),limit:25,cursor:pages.cursor}) : undefined,undefined,q ? 180 : 0);
  const seatId=person?.seatId ?? person?.entityId;
  const viewed=searching ? seats.data?.items ?? [] : people;
  const candidates=person && !viewed.some(p=>p.entityId===person.entityId) ? [person,...viewed] : viewed;
  const ids=[...new Set([...(round.data?.turnOrderSeatIds ?? []),...(round.data?.staged ?? []).map(p=>p.seatId)])];
  return <details class="st-panel"><summary>Table &amp; Seats</summary>
    <div class="row">
      <input type="search" placeholder="Find a player seat" aria-label="Find a player seat" value={q}
        onInput={e=>{find(e.currentTarget.value);pages.reset();}}/>
      <select aria-label="Player seat" value={seatId ?? ""} onChange={e=>{
        pick(candidates.find(p=>(p.seatId ?? p.entityId)===e.currentTarget.value));set("");
      }}>
        <option value="">Choose a seat</option>{candidates.map(p=><option value={p.seatId ?? p.entityId}>{actorName(p)}</option>)}
      </select><PageButtons {...pages} next={(searching ? seats.data?.nextCursor : next) ?? null}/>
      {seats.error && <Status label="Seats" read={seats}/>}
    <button disabled={busy || !person} onClick={async()=>{
      const result=await save<{joinUrl:string;ok?:boolean}>("invites",{seatId,label:actorName(person)},"Invitation created","POST",{quiet:true,readOnly:true});
      if (result) set(new URL(result.joinUrl,location.href).href);
    }}>Create Invite</button>
    {person && seatId && <button onClick={()=>onStepIntoSeat(seatId,actorName(person))}>Step Into Seat</button>}</div>
    {url && <label>Private invitation<input readOnly value={url} onFocus={e=>e.currentTarget.select()}/></label>}
    {!round.data ? <Status read={round} label="Round"/> : <>
      <div class="row"><h4>Round {round.data.roundSeq}</h4><button onClick={round.refresh}>Refresh seats</button></div>
      {ids.map((id,i)=><p>{human(people.find(p=>(p.seatId ?? p.entityId)===id)?.canonicalName,"Seat "+(i+1))} ·
        {round.data!.staged.some(p=>p.seatId===id && p.ready) ? " Ready ✓" : " Waiting"}</p>)}
      <button disabled={busy || !round.data.staged.some(p=>p.ready)} onClick={()=>void save("table-turn/resolve",
        {roundSeq:round.data!.roundSeq,expectedHeadSeq:head},"Round resolved")}>Resolve Round</button>
    </>}
  </details>;
}
