// UX §§1.2, 6.6, 10, 12 and API §§3, 5, 11. Reads never open a session.
// Recovery carries the journal artifact and exact seat, never a new turn input.
import { useState } from "preact/hooks";
import { PageButtons, usePages } from "../workshop/state";
import { enc, query, type Actor, type Chronicle, type ContextEntry, type Interruption, type Mutation, type Page, type Turn } from "./client";
import { date, Empty, human, ids, Status, title, useList, useStage, useStageRead } from "./state";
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
type Connection = { id: string; label: string };
const format = (value: number) => value.toLocaleString("en-US");
const turnName = (turn: Turn) => "Turn #" + turn.turnSeq + " · " + title(turn.workflowKind) + " · " + date(turn.createdAt);
const zones = ["Static · Role & tools", "Session-Stable · Identity & canon", "Scene-Stable · Working set", "Volatile · Current beat"];

function Provenance({ call, actors }: { call: Call; actors: readonly Actor[] }) {
  const { busy, undo } = useStage();
  const actor = actors.find(a => a.seatId === call.seatId);
  const role = ["author", "director", "gm", "narrator", "editor", "clerk", "keeper", "referee"].includes(call.seatId) ?
    title(call.seatId) : "Character";
  return <article class="st-panel stack">
    <strong>{human(call.displayName ?? actor?.displayName, role)}</strong>
    <small>{human(call.connection, "Connection unavailable")} · {human(call.modelId,"Model unavailable")} · {title(call.effort)} · {date(call.createdAt)}</small>
    <div class="row"><span class="pill">{format(call.weightedTokens)} weighted tokens</span>
      {call.source === "providerBilled" ? "provider-billed" : "estimated"}</div>
    {call.thinking && <details><summary>{call.thoughtSeconds != null ? "Thought for " + call.thoughtSeconds + " s" : "Thinking…"}</summary>
      <p class="st-prose">{human(call.thinking,"Thinking details unavailable")}</p></details>}
    {call.text && <p class="st-prose">{human(call.text, "Response unavailable")}</p>}
    {call.steps?.map(step => <details><summary>{human(step.summary,"Tool activity")}</summary>
      {step.receiptId && <button disabled={busy} onClick={() => void undo(step.receiptId!).catch(() => undefined)}>Undo</button>}
      <details><summary>Request &amp; raw output</summary>{ids([JSON.stringify(step.request), JSON.stringify(step.output)])}</details>
    </details>)}
  </article>;
}
function AutoMend() {
  const { worldId, branchId, save, busy } = useStage();
  const key = "turn.autoMendOnFault";
  const scope = { scope: "branch", worldId, branchId };
  const read = useStageRead<{ values: Record<string,boolean> }>(query("/settings/values", { ...scope, keys: key }));
  return <section class="st-panel stack">
    <h3>Hands-Off Auto-Mend (D60)</h3>
    {!read.data ? <Status label="Automatic recovery" read={read} /> :
      <label class="row"><input type="checkbox" disabled={busy || read.pending} checked={read.data.values[key] === true}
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
  const request = useStageRead<{ text?: string; messages?: { role: string; content: string }[] }>(
    inspect && preservedRequestId ? "requests/" + enc(preservedRequestId) : undefined);
  const recover = (action: string, args: object = {}) =>
    save(root + "/recover", { artifactId, action, ...args }, "Turn recovery submitted");
  return <section class="callout stack" data-tone="warn">
    <h3>Paused / Interrupted Turn</h3>
    {fault.reason && <p>{human(fault.reason,"The previous call was interrupted.")}</p>}
    {completedParts?.map(part => <p class="st-prose"><strong>{title(part.partName)}</strong> · {human(part.prose, "Completed beat")}</p>)}
    {preservedRequestId && <>
      <h3>Provider Declined This Call (D61)</h3>
      <p>The model provider declined this request under its own policy. Your draft is preserved.</p>
      <button aria-expanded={inspect} onClick={() => show(!inspect)}>Inspect Preserved Request</button>
      {inspect && (!request.data ? <Status read={request} label="Preserved request" /> :
        <div class="st-panel stack">
          {request.data.messages?.map(m => <p>{title(m.role)} · {human(m.content,"See request details")}</p>)}
          {request.data.text && <p>{human(request.data.text,"See request details")}</p>}
          {ids([JSON.stringify(request.data)])}
        </div>)}
    </>}
    {seatFault && <p>Antigravity disconnected or needs sign-in — {human(seatFault.displayName, "the character")} paused cleanly.</p>}
    {(preservedRequestId || seatFault) && <>
      {connections.data ? <label>Replacement connection<select value={replacement} onChange={e => select(e.currentTarget.value)}>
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
    </>}
    <div class="row">
      <button disabled={busy} onClick={() => void recover("retry_beat")}>Retry Beat</button>
      <button disabled={busy} onClick={() => void recover("continue_from_here")}>Continue From Here</button>
      <input aria-label="Switch Model" placeholder="Model" value={modelId} onInput={e => set(e.currentTarget.value)} />
      <button disabled={busy || !modelId.trim()} onClick={() => void recover("switch_model_retry", { modelId })}>Switch Model &amp; Retry</button>
    </div>
  </section>;
}

function ForensicReport({ seq, turn }: { seq: number; turn?: Turn }) {
  const { save, busy, go, interruption } = useStage();
  const [ledger, reveal] = useState(false);
  const local = interruption?.turnSeq === seq ? interruption : undefined;
  const root = "turns/" + seq;
  const pages = usePages();
  const report = useStageRead<Report>(query(root + "/forensics", { beforeReceiptId: pages.cursor, limit: 50 }));
  const actors = useStageRead<Page<Actor>>("actors");
  if (!report.data) return <section class="stack">
    {local && <><h3>Turn #{seq}</h3><Recovery root={root} fault={local} /></>}
    {(!local || report.error != null) && <Status read={report} label="Turn details" />}
  </section>;
  const data = report.data;
  const fault = data.interruption ?? local;
  const created = turn?.createdAt ?? data.takes?.find(t => t.takeId === data.takeId)?.createdAt;
  return <section class="stack">
    <h3>{turn ? turnName({ ...turn, createdAt: created }) : "Turn #" + seq + " · " + date(created)}</h3>
    {ids([data.turnId ?? turn?.turnId, data.messageId ?? turn?.messageId, data.takeId])}
    {fault && <Recovery key={fault.artifactId} root={root} fault={fault} />}
    <div class="row"><button disabled={busy} onClick={() => void save(root + "/run-pending-updates", {}, "Pending updates processed")}>
      Run Pending Updates</button></div>
    <details open><summary>Agent Call &amp; Token Waterfall</summary>
      <div class="stack">{data.calls.map(call => <Provenance call={call} actors={actors.data?.items ?? []} />)}
        {!data.calls.length && <p>No model calls recorded.</p>}</div>
    </details>
    <details><summary>4-Zone Prompt Snapshot</summary>
      {data.calls.map((call,i) => <div class="st-panel stack"><strong>Call {i+1}</strong>
        {call.breakdown.map(row => <div>
          <p>Zone {row.zone} · {zones[row.zone]} · {format(row.estimatedTokens)} estimated tokens
            {row.cacheBreakpointApplied && " · Cache breakpoint"}</p>
          {row.text && <p class="st-prose">{human(row.text, "Prompt contains technical details")}</p>}
        </div>)}
      </div>)}
      {!data.calls.length && <p>No snapshot recorded.</p>}
    </details>
    <details onToggle={e => reveal(e.currentTarget.open)}><summary>Causal Changes &amp; Hook Firings</summary>
      <div class="stack">
        {data.receipts.map(r => <button onClick={() => go("epistemics", r.receipt_id)}>
          {human(r.worded_summary, title(r.op_kind))}{r.blueprint_id && " · " + title(r.blueprint_id)}
          {r.superseded_by_receipt_id && " · Replaced"}</button>)}
        {data.hookFirings?.map(h => <p>{human(h.summary,"Rule fired")}</p>)}
        {data.friction.map(f => <p>{human(f.summary, "Review in Blueprint Forge")}</p>)}
        {data.turnFaults.map(f => <p data-tone="warn">{human(f.blueprintId,"This rule")} · {human(f.plainRemediation)}
          {f.rollbackConfirmed && " No world state was changed."}</p>)}
        <PageButtons {...pages} next={data.receipts.length === 50 ? data.receipts.at(-1)!.receipt_id : null} />
        {ledger && <StagePanels slot="timeline.receipt.card" />}
      </div>
    </details>
    {turn?.beats.map(b => <button class="st-speech st-prose" onClick={() => go("epistemics", seq + ":" + b.beatIndex)}>
      {human(b.proseLiteral,"Inspect beat")}</button>)}
  </section>;
}
export function Turns() {
  const { focusId, go } = useStage();
  const pages = usePages();
  const read = useStageRead<Chronicle>(query("chronicle", { limit: 15, cursor: pages.cursor }));
  const selected = focusId && /^\d+$/.test(focusId) ? Number(focusId) : read.data?.items[0]?.turnSeq;
  return <section class="stack">
    <h2>Turn Forensic Inspector</h2>
    <div class="st-split st-turns">
      <aside class="stack">
        {!read.data ? <Status read={read} label="Turn history" /> : <>
          <nav class="stack st-turn-index" aria-label="Turn history">
            {read.data.items.map(t => <button aria-current={selected === t.turnSeq ? "page" : undefined}
              onClick={() => go("turns",String(t.turnSeq))}>{turnName(t)}
              <span>{human(t.beats[0]?.proseLiteral ?? t.rulingAnswer,"No spoken beat").slice(0,100)}</span>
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

function ActorDetails({ actor }: { actor: Actor }) {
  const { busy, save, go } = useStage();
  const [text, set] = useState("");
  const [speaking, show] = useState(false);
  const [reply, receive] = useState<Call>();
  const [window, display] = useState<Page<ContextEntry>>();
  const root = "actors/" + enc(actor.seatId) + "/";
  async function context(action: "read" | "drop" | "restore", entryId?: string, cursor?: string) {
    const result = await save<Page<ContextEntry> & Mutation>(root + "window", { action, entryId, cursor, limit: 50 },
      "Context updated", "POST", { readOnly: action === "read" });
    if (result) display(result);
  }
  return <section class="st-panel stack">
    <div class="row"><h3>{human(actor.displayName,"Character")}</h3><span class="pill">{title(actor.role)}</span>
      <small>{actor.paused ? "Paused" : actor.working ? "Working…" : "Idle"}</small></div>
    <small>{human(actor.connection, "Connection unavailable")} · {human(actor.model, "Model unavailable")}</small>
    <label>{format(actor.used)} / {format(actor.capacity)} tokens
      <progress value={actor.used} max={actor.capacity} /></label>
    <div class="row">
      <button aria-expanded={speaking} onClick={() => show(!speaking)}>Speak to character</button>
      <button disabled={busy} onClick={() => void save(root + "tidy", {}, "Memory tidied")}>Tidy memory</button>
      <button disabled={busy} onClick={() => void save(root + (actor.paused ? "resume" : "pause"), {},
        actor.paused ? "Resumed" : "Paused")}>{actor.paused ? "Resume" : "Pause"}</button>
      <button aria-expanded={!!window} disabled={busy} onClick={() => window ? display(undefined) : void context("read")}>Context Window</button>
      {actor.actorId && <button onClick={() => go("cast",actor.actorId)}>Open Living Mind Sheet</button>}
    </div>
    {speaking && <form class="stack" onSubmit={async e => {
      e.preventDefault();
      const result = await save<Mutation & { reply?: Call }>(root + "speak", { text, requestId: crypto.randomUUID() }, "Message submitted");
      if (result) { set(""); receive(result.reply); }
    }}>
      {reply && <Provenance call={reply} actors={[actor]} />}
      <label>Message for {human(actor.displayName)}<textarea rows={4} disabled={busy} value={text} onInput={e => set(e.currentTarget.value)} /></label>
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
  const { focusId, go } = useStage();
  const list = useList<Actor>("actors");
  const selected = focusId ? list.data?.items.find(a => a.seatId === focusId || a.actorId === focusId) : list.data?.items[0];
  return <section class="stack"><h2>Actor Studio</h2>
    {!list.data ? <Status read={list} label="Actors" /> : <div class="st-split st-turns">
      <nav class="stack st-turn-index" aria-label="Standing actors">
        {list.data.items.map(a => <button aria-current={selected === a ? "page" : undefined}
          onClick={() => go("actors",a.seatId)}>{human(a.displayName)} · {title(a.role)}
          <span>{human(a.connection)} · {human(a.model)}</span><span>{format(a.used)} / {format(a.capacity)} tokens</span></button>)}
        {list.pagination}
      </nav>
      {selected ? <ActorDetails key={selected.seatId} actor={selected} /> :
        <Empty action={<button onClick={() => go("cast")}>Open Living Mind Sheet</button>}>
          {list.data.items.length ? "Choose a standing actor on this page." : "No actors are standing yet."}</Empty>}
    </div>}
  </section>;
}
