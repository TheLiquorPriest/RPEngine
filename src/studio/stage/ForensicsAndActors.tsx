// UX §§1.2, 6.7, 10, 12 and API §§3, 5, 11. Reads never open a session.
// Recovery carries the journal artifact and exact seat, never a new turn input.
import { mintClientOpId } from "../live-store";
import { Dialog } from "../components";
import { plainProse } from "../play/thought";
import { useState } from "preact/hooks";
import { words } from "../workshop/http";
import { PageButtons, usePages } from "../workshop/state";
import { enc, query, type Actor, type Chronicle, type ContextEntry, type Interruption, type Mutation, type Page, type Turn } from "./client";
import type { Connection, ModelList } from "../system/ConnectionsSection";
import { technical, date, Empty, human, ids, Status, title, useList, useStage, useStageRead } from "./state";
import { StagePanels } from "./StagePanels";

type Breakdown = { zone: number; estimatedTokens: number; cacheBreakpointApplied: boolean; text?: string };
type Call = {
  seatId: string; displayName?: string; connection?: string; modelId: string; effort: string; createdAt?: number;
  weightedTokens: number; source: "estimated" | "providerBilled"; breakdown: Breakdown[];
  thinking?: string; thoughtSeconds?: number; text?: string;
  steps?: { summary: string; receiptId?: string; request: unknown; output: unknown }[];
};
type Report = {
  calls: Call[]; takes: { takeId: string; createdAt: number }[]; takeId: string;
  receipts: { receipt_id: string; op_kind: string; blueprint_id?: string; worded_summary?: string; superseded_by_receipt_id?: string }[];
  friction: { summary: string }[]; hookFirings?: { summary: string }[];
  interruption?: Interruption; turnId?: string; messageId?: string;
  turnFaults: { plainRemediation: string; rollbackConfirmed: boolean; blueprintId: string }[];
};
const format = (value: number) => value.toLocaleString("en-US");
const timestamp = (at?: number) => at != null && Number.isFinite(new Date(at).getTime()) ? " · " + date(at) : "";
const turnName = (turn: Turn) => "Turn #" + turn.turnSeq + " · " + title(turn.workflowKind) + timestamp(turn.createdAt);
const zones = ["Static · Role & tools", "Session-Stable · Identity & canon", "Scene-Stable · Working set", "Volatile · Current beat"];

function Provenance({ call, actors }: { call: Call; actors: readonly Actor[] }) {
  const { busy, undo, fail } = useStage();
  const actor = actors.find(a => a.seatId === call.seatId);
  const role = ["author", "stage-director", "director", "gm", "narrator", "editor", "clerk", "keeper", "referee"].includes(call.seatId) ?
    title(call.seatId) : "Character";
  return <article class="st-panel stack">
    <strong>{human(call.displayName ?? actor?.displayName, role)}</strong>
    <small>{human(call.connection, "Connection unavailable")} · {human(call.modelId,"Model unavailable")} · {title(call.effort)}{timestamp(call.createdAt)}</small>
    <div class="row"><span class="pill">{format(call.weightedTokens)} weighted tokens</span>
      {call.source === "providerBilled" ? "provider-billed" : "estimated"}</div>
    {call.thinking && <details><summary>{call.thoughtSeconds != null ? "Thought for " + call.thoughtSeconds + " s" : "Thinking…"}</summary>
      <p class="st-prose">{human(call.thinking,"Thinking details unavailable")}</p></details>}
    {call.text && <p class="st-prose">{human(call.text, "Response unavailable")}</p>}
    {call.steps?.map(step => <details><summary>{human(step.summary,"Tool activity")}</summary>
      {step.receiptId && <button disabled={busy} onClick={() => void undo(step.receiptId!).catch(error => fail((cause: unknown) => cause ?? error))}>Undo</button>}
      <details><summary>Request &amp; raw output</summary>{ids([technical(step.request), technical(step.output)])}</details>
    </details>)}
  </article>;
}
function AutoMend() {
  const { worldId, branchId, save, busy } = useStage();
  const key = "turn.autoMendOnFault";
  const scope = { scope: "branch", worldId, branchId };
  const read = useStageRead<{ values: Record<string,boolean> }>(query("/settings/values", { ...scope, keys: key }));
  return <section class="st-panel stack">
    <h3>Hands-Off Auto-Mend</h3>
    {!read.data ? <Status label="Automatic recovery" read={read} /> :
      <label class="row st-auto-mend"><input type="checkbox" disabled={busy || read.pending} checked={read.data.values[key] === true}
        onChange={e => void save("/settings/values", { ...scope, values: { [key]: e.currentTarget.checked } },
          "Automatic recovery updated", "PUT")} />Allow Assistant to diagnose &amp; resume failed turns automatically</label>}
  </section>;
}
function Recovery({ root, fault }: { root: string; fault: Interruption }) {
  const { busy, save } = useStage();
  const [replacement, select] = useState("");
  const [modelId, set] = useState("");
  const [inspect, show] = useState(false);
  const { artifactId, preservedRequestId, seatFault, completedParts } = fault;
  const connections = useStageRead<Connection[]>("/connections");
  const pages = usePages();
  const connection = connections.data?.find(c => c.id === replacement);
  const models = useStageRead<ModelList>(connection ? query("/connections/" + enc(replacement) + "/models", { cursor: pages.cursor }) : undefined);
  const savedModel = connection?.modelId;
  const efforts = models.data?.models.find(model => model.modelId === modelId)?.efforts;
  const request = useStageRead<{ text?: string; messages?: { role: string; content: string }[] }>(
    inspect && preservedRequestId ? "requests/" + enc(preservedRequestId) : undefined);
  const recover = (action: string, args: object = {}) =>
    save(root + "/recover", { artifactId, action, ...args }, "Turn recovery submitted");
  return <section class="callout stack" data-tone="warn">
    <h3>Paused / Interrupted Turn</h3>
    {fault.reason && <p>{human(fault.reason,"The previous call was interrupted.")}</p>}
    {completedParts?.map(part => <p class="st-prose"><strong>{title(part.partName)}</strong> · {human(part.prose, "Completed beat")}</p>)}
    {preservedRequestId && <>
      <h3>Provider Declined This Call</h3>
      <p>The model provider declined this request under its own policy. Your draft is preserved.</p>
      <button aria-expanded={inspect} onClick={() => show(!inspect)}>Inspect Preserved Request</button>
      {inspect && (!request.data ? <Status read={request} label="Preserved request" /> :
        <div class="st-panel stack">
          {request.data.messages?.map(m => <p>{title(m.role)} · {human(m.content,"See request details")}</p>)}
          {request.data.text && <p>{human(request.data.text,"See request details")}</p>}
          {ids([technical(request.data)])}
        </div>)}
    </>}
    {seatFault && <p>Antigravity disconnected or needs sign-in — {human(seatFault.displayName, "the character")} paused cleanly.</p>}
    <>
      {connections.data ? <label>Replacement connection<select value={replacement} onChange={e => { select(e.currentTarget.value); set(""); pages.reset(); }}>
        <option value="">Choose a connection</option>
        {connections.data.map(c => <option value={c.id}>{human(c.label,"Saved connection")}</option>)}</select></label> :
        <Status read={connections} label="Connections" />}
      {preservedRequestId && <button class="primary" disabled={busy || !replacement}
        onClick={() => void recover("fallback_connection_retry", { replacementConnectionId: replacement })}>Retry With Fallback Connection</button>}
      {seatFault && <div class="row">
        <button disabled={busy} onClick={() => void recover("retry_seat", { seatId: seatFault.seatId })}>
          Re-Authenticate in Antigravity &amp; Retry Seat</button>
        <button disabled={busy || !replacement} onClick={() => void recover("swap_seat_connection",
          { seatId: seatFault.seatId, replacementConnectionId: replacement })}>Swap Seat Connection for This Turn</button>
      </div>}
    </>
    <div class="row">
      <button disabled={busy} onClick={() => void recover("retry_beat")}>Retry Beat</button>
      <button disabled={busy} onClick={() => void recover("continue_from_here")}>Continue From Here</button>
      <label>Switch Model<select disabled={!replacement} value={modelId} onChange={e => set(e.currentTarget.value)}>
        <option value="">Choose a model</option>
        {savedModel && <option value={savedModel}>{savedModel} · Saved</option>}
        {models.data?.models.filter(m => m.modelId !== savedModel).map(m => <option value={m.modelId}>{m.name || m.modelId}</option>)}
      </select></label>
      {connection && !models.data && <Status read={models} label="Available models" />}
      {!!efforts?.length && <small>Supported effort levels · {efforts.map(title).join(", ")}</small>}
      <PageButtons {...pages} move={cursor => { set(""); pages.move(cursor); }} next={models.data?.nextCursor ?? null} />
      <button disabled={busy || !modelId.trim()} onClick={() => void recover("switch_model_retry", { modelId, replacementConnectionId: replacement })}>Switch Model &amp; Retry</button>
    </div>
  </section>;
}

type Withheld = {slug: string; reason: string};
type TraceBucket=(string | Withheld)[] | {count:number} | number;
type Trace={seatId?:string;seatRole:string;seatDisplayName?:string;beatIndex:number;zoneTokens:Record<string,number>;
  rememberedBeliefCount?:number;enteredBeliefCount?:number;
  rememberedSlugs:TraceBucket;enteredOrUpdatedSlugs:TraceBucket;availableOpenedSlugs:TraceBucket;
  availableUnopenedSlugs:TraceBucket;withheldItems:TraceBucket;cacheBreakCause?:string};
type StateChange = string | { opKind: string; wordedSummary?: string | null };
const changeLabels = new Map([
  ["mind.memory", "Character memory recorded"], ["mind.belief", "Character belief updated"],
  ["mind.growth", "Character growth updated"], ["blueprint.record", "World system record updated"],
  ["spatial.pose", "Position updated"], ["entity.upsert", "World record updated"],
]);
function changeLabel(kind = "", summary?: string | null) {
  // A receipt without authored prose can carry the operation name as its summary.
  const text = summary?.trim() || kind.trim();
  if (changeLabels.has(text)) return changeLabels.get(text)!;
  if (/^[\w-]+(?:[._][\w-]+)+$/.test(text)) return title(text.replaceAll(/[._]+/g, " "));
  return human(text, changeLabels.get(kind) ?? "State updated");
}
function groupedChanges(changes: StateChange[]) {
  const counts = new Map<string, number>();
  for (const change of changes) {
    const label = typeof change === "string" ? changeLabel(change) : changeLabel(change.opKind, change.wordedSummary);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return Array.from(counts, ([label, count]) => <p key={label}>{label}{count > 1 && " (×" + count + ")"}</p>);
}
type Summary={summary:{totalCalls:number;weightedTokens:number;cacheHitRatio:number;cacheBreakCause?:string;keyStateChanges:StateChange[]};
  calls:{callId:string;seatId?:string;seatRole:string;seatDisplayName?:string;beatIndex:number}[];
  seatContextTrace:Trace[];slugTitles?:Record<string,string>;takeId:string};
function ZoneSheet({path,close}:{path:string;close():void}) {
  const read=useStageRead<{blocks:{text?:string;content?:string}[];canon?:unknown;toolPayloads?:unknown}>(path);
  return <Dialog title="Prompt and tools" drawer close={close}>
    {!read.data ? <Status read={read} label="Prompt layer"/> : <>
      {read.data.blocks?.map(block=><p class="st-prose">{block.text ?? block.content ?? technical(block)}</p>)}
      {read.data.canon!=null && <details><summary>Canon</summary><pre>{technical(read.data.canon)}</pre></details>}
      {read.data.toolPayloads!=null && <details><summary>Tool activity</summary><pre>{technical(read.data.toolPayloads)}</pre></details>}
    </>}
  </Dialog>;
}
function Layers({data,root}:{data:Summary;root:string}) {
  const [filter,find]=useState(""),[seat,pick]=useState(""),[zone,open]=useState("");
  const {summary,seatContextTrace:matrix,calls}=data;
  const [naming,showNames]=useState(false);
  const names = usePages();
  const actors=useStageRead<Page<Actor>>(naming && matrix.some(m=>m.seatId && !m.seatDisplayName)
    ? query("actors",{limit:25,cursor:names.cursor}) : undefined);
  const name=(m:Trace)=>m.seatDisplayName || actors.data?.items.find(a=>a.seatId===m.seatId)?.displayName || title(m.seatRole);
  const search=filter.trim().toLowerCase();
  function slugLabel(slug: string) {
    const raw=data.slugTitles?.[slug];
    const label=typeof raw==="string" ? raw.trim() : "";
    if (label && !/^(?:belief:|book-)[0-9a-f-]{20,}$/i.test(label)) return label;
    if (/^belief:/i.test(slug)) return "Personal belief";
    if (/^book-[0-9a-f-]{20,}$/i.test(slug)) return "World Book article";
    return words(slug,"Article");
  }
  function bucket(value: TraceBucket, beliefCount = 0) {
    const beliefs=beliefCount>0 && (!Array.isArray(value) || !search || "personal beliefs memories perspective".includes(search))
      ? <span class="pill">{format(beliefCount)} personal {beliefCount===1 ? "belief" : "beliefs"}</span> : null;
    if (!Array.isArray(value)) {
      const count=typeof value==="number" ? value : value?.count ?? 0;
      return <>{beliefs}{beliefs && " "}{count} entries · Open Scene for details</>;
    }
    const labels=value.flatMap(item=>{
      const slug=typeof item==="string" ? item : item.slug;
      const reason=typeof item==="string" ? "" : item.reason==="protected_mystery" ? "Protected mystery" :
        item.reason==="continuity_retcon" ? "Continuity retcon" : "Behind the curtain";
      const label=slugLabel(slug)+(reason ? " · "+reason : "");
      return !search || label.toLowerCase().includes(search) || slug.toLowerCase().includes(search)
        ? [<span class="pill">{label}</span>] : [];
    });
    return beliefs || labels.length ? <>{beliefs}{labels}</> : "None";
  }
  const cues=["Static","Session","Scene","Current Turn"];
  return <div class="stack">
    <div class="row"><strong>{summary.totalCalls} total calls</strong> · {format(summary.weightedTokens)} weighted tokens ·
      {Math.round(100*summary.cacheHitRatio)}% cache hit</div>
    {summary.cacheHitRatio<.8 && <small>Cache-Break Cause · {summary.cacheBreakCause ?? "Cause unavailable"}</small>}
    <h4>Key State Changes</h4>{groupedChanges(summary.keyStateChanges)}
    <div class="row">Why did <select aria-label="Character or role" onFocus={()=>showNames(true)} value={seat} onChange={e=>pick(e.currentTarget.value)}>
      <option value="">All characters and roles</option>
      {matrix.map((m,i)=><option value={String(i+1)}>{name(m)} · Beat {m.beatIndex+1}</option>)}
    </select> see/miss <input type="search" aria-label="Search article or subject" placeholder="Search article or subject" value={filter} onInput={e=>find(e.currentTarget.value)}/>?</div>
    <PageButtons {...names} next={actors.data?.nextCursor ?? null}/>
    {actors.error && <Status read={actors} label="Seat names"/>}
    {matrix.map((m,i)=>!seat || Number(seat)===i+1 ? <details class="st-panel" open={!!seat || !!filter ? true : undefined}>
      <summary>{name(m)} · Beat {m.beatIndex+1} · Canon Trace</summary>
      <p>↺ Remembered in Session (Cached) · {bucket(m.rememberedSlugs, m.rememberedBeliefCount ?? 0)}</p>
      <p>＋ New or Updated This Turn · {bucket(m.enteredOrUpdatedSlugs, m.enteredBeliefCount ?? 0)}</p>
      <p>◇ Available on Request · Opened · {bucket(m.availableOpenedSlugs)} · Unopened · {bucket(m.availableUnopenedSlugs)}</p>
      <p>◈ Withheld · {bucket(m.withheldItems)}</p>
      <h4>Prompt Cache Layers</h4>
      <div class="row">{cues.map((cue,j)=><label style={{flex:1}}>{cue} · {m.zoneTokens[j] ?? "Unreported"}
        {m.zoneTokens[j]!=null && <progress value={m.zoneTokens[j]} max={Math.max(1,Object.values(m.zoneTokens).reduce((a,b)=>a+b,0))}/>}</label>)}</div>
    </details> : null)}
    <details><summary>Inspect call layers</summary>
      {calls.filter(c=>!seat || c.beatIndex===matrix[Number(seat)-1]?.beatIndex &&
        (c.seatId && matrix[Number(seat)-1].seatId ? c.seatId===matrix[Number(seat)-1].seatId : c.seatRole===matrix[Number(seat)-1].seatRole)).map(c=>
        <div class="row">{c.seatDisplayName ?? title(c.seatRole)} · Beat {c.beatIndex+1}
          {cues.map((cue,i)=><button onClick={()=>open(root+"/forensics/calls/"+enc(c.callId)+"/zone/z"+i)}>{cue}</button>)}
        </div>)}
    </details>
    {zone && <ZoneSheet path={zone} close={()=>open("")}/>}
  </div>;
}
export function ForensicReport({ seq, turn }: { seq: number; turn?: Turn }) {
  const { save, busy, go, interruption } = useStage();
  const [ledger, reveal] = useState(false);
  const local = interruption?.turnSeq === seq ? interruption : undefined;
  const root = "turns/" + seq;
  const pages = usePages();
  const report=useStageRead<Summary>(root+"/forensics");
  const changes=useStageRead<Report>(ledger ? query(root+"/forensics",{
    beforeReceiptId:pages.cursor ?? "ffffffff-ffff-ffff-ffff-ffffffffffff",limit:50}) : undefined);
  if (!report.data) return <section class="stack">
    {local && <><h3>Turn #{seq}</h3><Recovery root={root} fault={local} /></>}
    {(!local || report.error != null) && <Status read={report} label="Turn details" />}
  </section>;
  const data=changes.data;
  const fault=data?.interruption ?? local;
  return <section class="stack">
    <h3>{turn ? turnName(turn) : "Turn #"+seq}</h3>
    <Layers data={report.data} root={root}/>
    {fault && <Recovery key={fault.artifactId} root={root} fault={fault} />}
    <div class="row"><button disabled={busy} onClick={() => void save(root + "/run-pending-updates", {}, "Pending updates processed")}>
      Run Pending Updates</button></div>
    <details onToggle={e=>reveal(e.currentTarget.open)}><summary>Causal Changes &amp; Hook Firings</summary>
      {ledger && (!data ? <Status label="Changes" read={changes}/> : <div class="stack">
        {data.receipts.map(r => <button onClick={() => go("epistemics", r.receipt_id)}>
          {changeLabel(r.op_kind, r.worded_summary)}{r.blueprint_id && " · " + title(r.blueprint_id)}
          {r.superseded_by_receipt_id && " · Replaced"}</button>)}
        {data.hookFirings?.map(h => <p>{human(h.summary,"Rule fired")}</p>)}
        {data.friction.map(f => <p>{human(f.summary, "Review in Blueprint Forge")}</p>)}
        {data.turnFaults.map(f => <p data-tone="warn">{human(f.blueprintId,"This rule")} · {human(f.plainRemediation)}
          {f.rollbackConfirmed && " No world state was changed."}</p>)}
        <PageButtons {...pages} next={data.receipts.length === 50 ? data.receipts.at(-1)!.receipt_id : null} />
        {ledger && <StagePanels slot="timeline.receipt.card" />}
      </div>)}
    </details>
    {turn?.beats.map(b => <button class="st-speech st-prose" onClick={() => go("epistemics", seq + ":" + b.beatIndex)}>
      {human(plainProse(b.proseLiteral),"Inspect beat")}</button>)}
  </section>;
}
export function Turns() {
  const { focusId, go } = useStage();
  const pages = usePages();
  const read = useStageRead<Chronicle>(query("chronicle", { limit: 15, cursor: pages.cursor }));
  const selected = focusId && /^\d+$/.test(focusId) ? Number(focusId) : read.data?.items[0]?.turnSeq;
  return <section class="stack">
    <div class="row st-heading"><h2>Turn Forensics</h2><button onClick={()=>go("epistemics")}>Epistemic Divergence</button></div>
    <div class="st-split st-turns">
      <aside class="stack">
        {!read.data ? <Status read={read} label="Turn history" /> : <>
          <nav class="stack st-turn-index" aria-label="Turn history">
            {read.data.items.map(t => <button aria-current={selected === t.turnSeq ? "page" : undefined}
              onClick={() => go("forensics",String(t.turnSeq))}>{turnName(t)}
              <span class="st-turn-caption">{human(plainProse(t.beats[0]?.proseLiteral ?? t.rulingAnswer ?? ""),"No spoken beat")}</span>
            </button>)}
          </nav>
          <PageButtons {...pages} next={read.data.nextCursor} />
        </>}
        <AutoMend />
      </aside>
      {selected != null ? <ForensicReport key={selected} seq={selected} turn={read.data?.items.find(t => t.turnSeq === selected)} /> :
        read.data && <Empty>No turns yet. Start a scene in Play to review its calls and changes.</Empty>}
    </div>
  </section>;
}

function actorLabels(actor: Actor) {
  const role = title(actor.role);
  const display = actor.seatId==="stage-director" ? "Stage Director" : human(actor.displayName, role).trim();
  const name = actor.actorId ? display : display.replace(/^./, c => c.toUpperCase());
  const status = actor.standingPaused ? "Standing pause" : actor.working ? "Working…" : "Idle";
  const capacity = actor.capacity ?? 0;
  const usage = capacity > 0 ? format(actor.used) + " / " + format(capacity) + " tokens" :
    actor.used > 0 ? format(actor.used) + (actor.used === 1 ? " token used" : " tokens used") : "No tokens used";
  const model = human(actor.connection, "Default connection") + " · " + human(actor.model, "Default model");
  return { name, role: name.toLowerCase() === role.toLowerCase() ? undefined : role, status, usage, model, capacity };
}
function ActorDetails({ actor }: { actor: Actor }) {
  const { busy, save, go, live, fail, refresh, show: notify } = useStage();
  const [changing, change] = useState(false);
  const view = live?.snapshot?.veil === "showrunner" ? live.snapshot : undefined;
  const seat = view?.seats.find(s => s.seatId === actor.seatId);
  const holds = view?.holds ?? actor.holds;
  const standing = view ? view.holds.standingPausedActorIds.includes(actor.seatId) : actor.standingPaused;
  async function toggleStanding() {
    const summary = standing ? "Standing session resumed" : "Standing session paused";
    if (!live) {
      await save(root + (standing ? "resume" : "pause"), {}, summary);
      return;
    }
    change(true);
    try {
      await live.changeHold({scope:"standing_seat",targetId:actor.seatId,action:standing ? "resume" : "hold"});
      notify({summary});
      refresh();
    } catch (error) { fail(error); }
    finally { change(false); }
  }
  const [text, set] = useState("");
  const [speaking, show] = useState(false);
  const [reply, receive] = useState<Call>();
  const [window, display] = useState<Page<ContextEntry>>();
  const root = "actors/" + enc(actor.seatId) + "/";
  const labels = actorLabels(actor);
  async function context(action: "read" | "drop" | "restore", entryId?: string, cursor?: string) {
    const result = await save<Page<ContextEntry> & Mutation>(root + "window", { action, entryId, cursor, limit: 50 },
      "Context updated", "POST", { readOnly: action === "read" });
    if (result) display(result);
  }
  return <section class="st-panel stack">
    <div class="row"><h3>{labels.name}</h3>{labels.role && <span class="pill">{labels.role}</span>}
      <small>{standing ? "Standing pause" : actor.working ? "Working…" : "Idle"}</small></div>
    <div class="row">
      {holds?.sessionHeld && <span class="pill">Run held</span>}
      {holds?.actorHeldIds?.includes(actor.seatId) && <span class="pill">Seat held this run</span>}
      {seat && holds?.roomHeldIds?.includes("lane-"+seat.laneId+(seat.laneId==="cast" ? "-"+view?.runEnvelope?.takeId : "")) &&
        <span class="pill">Lane held this run</span>}
    </div>
    <small>A standing pause lasts across turns. Resuming it keeps any holds on this run.</small>
    <small>{labels.model}</small>
    {labels.capacity > 0 ? <label>{labels.usage}<progress value={actor.used} max={labels.capacity} /></label> :
      <small>{labels.usage}</small>}
    <div class="row">
      <button aria-expanded={speaking} onClick={() => show(!speaking)}>Speak to character</button>
      <button disabled={busy} onClick={() => void save(root + "tidy", {}, "Memory tidied")}>Tidy memory</button>
      <button disabled={busy || changing} onClick={() => void toggleStanding()}>
        {changing ? "Updating…" : standing ? "Resume standing session" : "Pause standing session"}</button>
      <button aria-expanded={!!window} disabled={busy} onClick={() => window ? display(undefined) : void context("read")}>Context Window</button>
      {actor.actorId && <button onClick={() => go("cast",actor.actorId)}>Open Living Mind Sheet</button>}
    </div>
    {speaking && <form class="stack" onSubmit={async e => {
      e.preventDefault();
      const result = await save<Mutation & { reply?: Call }>(root + "speak", { text, requestId: mintClientOpId() }, "Message submitted");
      if (result) { set(""); receive(result.reply); }
    }}>
      {reply && <Provenance call={reply} actors={[actor]} />}
      <label>Message for {labels.name}<textarea rows={4} disabled={busy} value={text} onInput={e => set(e.currentTarget.value)} /></label>
      <button class="primary" disabled={busy || !text.trim()}>Send</button>
    </form>}
    {window && <div class="stack">
      {!window.items.length && <p>No entries in this window.</p>}
      {window.items.map(entry => <article class="st-panel stack">
        <div class="row"><span class="pill">{title(entry.kind)}</span><strong>{title(entry.role)}</strong>
          <small>{format(entry.tokens)} tokens</small></div>
        <p>{human(entry.preview,"Preview unavailable")}</p>
        <button disabled={busy} onClick={() => void context(entry.dropped ? "restore" : "drop", entry.id)}>
          {entry.dropped ? "Restore" : "Drop from memory"}</button>
      </article>)}
      {window.nextCursor && <button disabled={busy} onClick={() => void context("read",undefined,window.nextCursor!)}>Next</button>}
      <button disabled={busy} onClick={() => void context("read")}>Refresh</button>
    </div>}
  </section>;
}
export function Actors() {
  const { focusId, go, live } = useStage();
  const view=live?.snapshot?.veil==="showrunner" ? live.snapshot : undefined;
  const list = useList<Actor>("actors", {limit:25});
  const selected = focusId ? list.data?.items.find(a => a.seatId === focusId || a.actorId === focusId) : list.data?.items[0];
  return <section class="stack"><h2>Standing Sessions</h2>
    {!list.data ? <Status read={list} label="Actors" /> : <div class="st-split st-turns">
      <nav class="stack st-turn-index" aria-label="Standing actors">
        {list.data.items.map(a => {
          const { name, role, status, model, usage } = actorLabels(view ?
            {...a,standingPaused:view.holds.standingPausedActorIds.includes(a.seatId)} : a);
          return <button key={a.seatId} aria-current={selected === a ? "page" : undefined}
            onClick={() => go("actors",a.seatId)}>{name}{role && " · " + role}
            <span>{model}</span><span>{status + " · "}{usage}</span></button>;
        })}
        {list.pagination}
      </nav>
      {selected ? <ActorDetails key={selected.seatId} actor={selected} /> :
        <Empty action={<button onClick={() => go("cast")}>Open Living Mind Sheet</button>}>
          {list.data.items.length ? "Choose a standing actor on this page." : "No actors are standing yet."}</Empty>}
    </div>}
  </section>;
}
