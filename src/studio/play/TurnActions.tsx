// UX §§5.2, 10–12, CORE §6.2 and API ch. 3. Edit only the selected take and retain the
// original revision through preview and confirmation. Use one-based labels over wire beat indexes.
import { useEffect, useId, useRef, useState } from "preact/hooks";
import { plainProse, thoughtRuns } from "./thought";
import type { SwipeMode } from "../../kernel/types";
import { Dialog } from "../components";
import { explain, StudioError, words } from "../workshop/http";
import type { Connection, ModelList } from "../system/ConnectionsSection";
import { PageButtons, ReadStatus, useAction, usePages, useRead } from "../workshop/state";
import { download, encode, type PlayClient, type TurnRecoverySnapshot, type Take, type Turn } from "./client";
import type { RecoveryAction, RecoveryRequest, Submission } from "./liveTurn";

export interface ActionHost {
  client: PlayClient;
  head: number;
  latest: number;
  horizon: number;
  seatId?: string;
  open: boolean;
  owner: boolean;
  readOnly?:boolean;
  key: string;
  bookmark(turn: Turn): void;
  seek(seq: number | "latest"): void;
  changed(turn: number): void;
  undoable(summary: string, result: { receiptId: string; headSeq: number; realityId?: string }): void;
  fork(label: string, seq: number): Promise<void>;
  prefill(text: string): void;
  insert(text: string): void;
  notice(text: string): void;
  fault(error: unknown): void;
  working: boolean;
  stopLive?(): Promise<boolean | undefined>;
  showrunner?(): void;
  submit(op: Submission): Promise<boolean>;
}

export function useDesktop() {
  const [wide, set] = useState(() => matchMedia("(min-width: 1024px)").matches);
  useEffect(() => {
    const query = matchMedia("(min-width: 1024px)");
    const change = () => set(query.matches);
    query.addEventListener("change", change);
    change();
    return () => query.removeEventListener("change", change);
  }, []);
  return wide;
}

interface Comparison {
  proseChanges: { beat_index: number; left: string | null; right: string | null }[];
  stateDeltas: { left: unknown; right: unknown };
}
function State({ value }: { value: unknown }) {
  if (value == null) return <p>No recorded change.</p>;
  if (typeof value !== "object") return <span>{words(String(value), "Private detail")}</span>;
  const entries = Object.entries(value);
  if (!entries.length) return <p>No recorded change.</p>;
  return <dl class="facts">{entries.map(([name, field], i) => <div key={i}>
    <dt>{Array.isArray(value) ? "Change " + (i + 1) : words(name.replace(/([a-z])([A-Z])/g, "$1 $2"), "Detail")}</dt>
    <dd><State value={field} /></dd>
  </div>)}</dl>;
}

function Compare({ turn, client, takes, active, close }: {
  turn: Turn; client: PlayClient; takes: readonly Take[]; active: number; close(): void;
}) {
  const desktop = useDesktop();
  const [other, select] = useState(active === 0 ? 1 : active - 1);
  const [side, pick] = useState<"left" | "right">("left");
  const [tab, show] = useState<"take" | "state" | "prose">("take");
  const panels = useRef<HTMLDivElement>(null);
  const target = takes[other]?.takeId ?? turn.activeTakeId;
  const comparison = useRead(signal => client.get<Comparison>("/turns/" + turn.turnSeq + "/takes/compare?left=" +
    encode(turn.activeTakeId) + "&right=" + encode(target), signal), [target, client, turn]);
  const label = (s: "left" | "right") => "Take " + ((s === "left" ? active : other) + 1);
  const data = comparison.data;
  function text(s: "left" | "right") {
    const beats = new Map(turn.beats.map(b => [b.beatIndex, b.proseLiteral]));
    for (const diff of data!.proseChanges) {
      const next = diff[s];
      if (next === null) beats.delete(diff.beat_index);
      else beats.set(diff.beat_index, next);
    }
    return [...beats].sort(([a], [b]) => a - b).map(([i, prose]) => <p key={i}>{plainProse(prose)}</p>);
  }
  const sides = ["left", "right"] as const;
  return <Dialog drawer title={"Compare Takes · Turn " + turn.turnSeq} close={close}>
    <div class="play-compare stack">
      <label>Compare with <select value={other} onChange={e => select(Number(e.currentTarget.value))}>
        {takes.map((t, i) => i === active ? null : <option key={t.takeId} value={i}>Take {i + 1}</option>)}
      </select></label>
      <div class="play-switch row">
        <button aria-pressed={tab === "take"} onClick={() => {
          if (tab === "take" && !desktop) pick(side === "left" ? "right" : "left");
          show("take");
        }}>{desktop ? "Takes" : "Take ▾"}</button>
        <button aria-pressed={tab === "state"} onClick={() => show("state")}>State Deltas</button>
        <button aria-pressed={tab === "prose"} onClick={() => show("prose")}>Prose Changes</button>
      </div>
      {!data ? <ReadStatus label="Take comparison" {...comparison} /> :
        <div class="play-panes" ref={panels} data-split={desktop}>
          {(desktop || tab !== "take" ? sides : [side]).map(s => <section key={s} class="stack" onScroll={e => {
            if (!desktop) return;
            const here = e.currentTarget;
            const peer = panels.current!.children[s === "left" ? 1 : 0];
            const y = here.scrollTop / Math.max(1, here.scrollHeight - here.clientHeight) * (peer.scrollHeight - peer.clientHeight);
            if (Math.abs(peer.scrollTop - y) > 1) peer.scrollTop = y;
          }}>
            <h3>{label(s)}</h3>
            {tab === "state" ? <State value={data.stateDeltas[s]} /> : tab === "prose" ?
              data.proseChanges.length ? data.proseChanges.map(d => <div key={d.beat_index}>
                <small>Beat {d.beat_index + 1}</small><p>{plainProse(d[s] ?? "No text in this take.")}</p>
              </div>) : <p>The prose is unchanged.</p> : text(s)}
          </section>)}
        </div>}
    </div>
  </Dialog>;
}

function preference(key: string, fallback = "") {
  try { return sessionStorage.getItem(key) ?? fallback; } catch { return fallback; }
}

interface Props { turn: Turn; host: ActionHost; revision?: number; branch: boolean; close(): void }
type Panel = "compare" | "prune" | "delete" | "afresh" | "edit" | "revise" | "branch" | "prefill" | "impersonate" | "export";
type StewardEdits = Pick<Turn, "hasPostTurnStewardEdits" | "postTurnStewardEditCount">;
function StewardChoice({ seq, checked, change, busy, count }: {
  seq: number; checked: boolean; change(value: boolean): void; busy: boolean; count?: number;
}) {
  const help = useId();
  return <div class="stack">
    <label class="row" style={{ minHeight: 44, alignItems: "center", flexWrap: "nowrap" }}>
      <input type="checkbox" checked={checked} disabled={busy} aria-describedby={help}
        style={{ width: 18, height: 18, minWidth: 0, minHeight: 0, padding: 0, flexShrink: 0 }}
        onChange={e=>change(e.currentTarget.checked)}/>
      <span>Keep world &amp; World Book edits made after Turn {seq}</span>
    </label>
    <div class="stack" id={help} aria-live="polite">
      {count != null && count > 0 && <small>{count} {count === 1 ? "edit" : "edits"} after this turn</small>}
      {checked ? <small>Removes this turn's story beats, memories, and transcript while keeping world, cast, and World Book edits you made afterward.</small> :
        <p data-tone="warn">World, cast, and World Book edits made after Turn {seq} will also be rolled back. You can still undo this change.</p>}
    </div>
  </div>;
}
export function TurnActions({ turn, host, revision, branch, close }: Props) {
  const { client, head, latest } = host;
  const seq = turn.turnSeq;
  const path = "/turns/" + seq;
  const key = host.key + ":feedback:" + seq;
  const [feedback, setFeedback] = useState(() => preference(key, turn.feedback));
  const action = useAction();
  const [panel, show] = useState<Panel>();
  const [agency, explainAgency] = useState(false);
  const [value, set] = useState("");
  const [preview, review] = useState<{ expectedHeadSeq: number; downstreamTurns: number; takeId: string }>();
  const [index, select] = useState(0);
  const [format, choose] = useState("markdown");
  const [whole, all] = useState(false);
  const [expanded, expand] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = seq === latest;
  const busy = action.busy || host.working;
  const requested = revision !== undefined ? "revise" : branch ? "branch" : panel;
  const view = !host.open && (requested === "branch" || requested === "export") ? undefined : requested;
  const beat = turn.beats[revision ?? index];
  const takes = turn.takes;
  const active = takes?.findIndex(t => t.takeId === turn.activeTakeId) ?? -1;
  const prune = takes?.filter(t => !t.starred && t.takeId !== turn.activeTakeId).length;
  type Flight=StewardEdits & {conflicts:{beatIndex:number;source:string;slug?:string}[];feedback?:string;expectedHeadSeq:number};
  const [flight,confirm]=useState<Flight>();
  // A choice to roll back edits applies only to the revision the reader reviewed.
  const [rollbackAt,rollBack]=useState<number>();
  const preserveStewardEdits=rollbackAt!==head;
  const stewardChoice=(turn.hasPostTurnStewardEdits || flight?.hasPostTurnStewardEdits) &&
    <StewardChoice seq={seq} busy={busy} checked={preserveStewardEdits}
      change={keep=>rollBack(keep ? undefined : head)} count={flight?.postTurnStewardEditCount ?? turn.postTurnStewardEditCount}/>;
  function openRewind(next:"delete"|"afresh") {
    rollBack(undefined);
    show(next);
  }
  function dismiss() {
    rollBack(undefined);
    explainAgency(false);
    confirm(undefined);
    show(undefined);
    set("");
    review(undefined);
    select(0);
    close();
  }
  function change(op: () => Promise<unknown>) {
    void action.run(async () => {
      try { await op(); } catch (error) { host.fault(error); throw error; }
      dismiss();
      host.changed(seq);
    });
  }
  function swipe(mode: SwipeMode, preview?: Flight) {
    const input={feedback:feedback.trim() || undefined,expectedHeadSeq:head};
    void action.run(async()=>{
      try {
        if (mode==="another_telling" && !preview) {
          const result=await client.write<StewardEdits & {compatible:boolean;conflicts?:Flight["conflicts"]}>(path+"/swipe/preflight",{mode,...input});
          if (!result.compatible || (result.conflicts?.length ?? 0)>0) {
            rollBack(undefined);
            confirm({...input,conflicts:result.conflicts ?? [],hasPostTurnStewardEdits:result.hasPostTurnStewardEdits,
              postTurnStewardEditCount:result.postTurnStewardEditCount});
            return;
          }
        }
        await host.submit({path:path+"/swipe",turnSeq:seq,previous:turn,
          workflowLabel:mode==="another_telling" ? "Another telling" : "Replaying afresh",
          body:{mode,feedback:preview ? preview.feedback : input.feedback,
            ...(mode==="afresh" && (turn.hasPostTurnStewardEdits || preview?.hasPostTurnStewardEdits) ? {preserveStewardEdits} : {}),
            expectedHeadSeq:preview?.expectedHeadSeq ?? head,forceProseOnly:preview && mode==="another_telling" || undefined}});
      } catch(error) {host.fault(error);throw error;}
      dismiss();
    });
  }
  function submit(operation: "continue" | "revise", body: object) {
    void action.run(async () => {
      await host.submit({path:path+"/"+operation,turnSeq:seq,previous:turn,body,
        workflowLabel:operation==="continue" ? "Continuing" : "Revising beat"});
      dismiss();
    });
  }
  function cycle(delta: number) {
    if (busy || !takes || active < 0 || takes.length < 2) return;
    const id = takes[(active + delta + takes.length) % takes.length].takeId;
    change(() => client.write(path + "/takes/" + encode(id) + "/select", { expectedHeadSeq: head }));
  }
  useEffect(() => {
    const row = ref.current?.closest("article");
    if (!row) return;
    const keydown = (e: KeyboardEvent) => {
      if (e.target !== row || e.altKey || e.metaKey || e.ctrlKey) return;
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        expand(true);
        cycle(e.key === "ArrowRight" ? 1 : -1);
      }
    };
    row.addEventListener("keydown", keydown);
    return () => row.removeEventListener("keydown", keydown);
  });
  const error = action.error && <p role="alert">{explain(action.error)}</p>;
  const input = (label: string) => <label class="stack">{label}
    <textarea rows={4} disabled={busy} value={value} onInput={e => { set(e.currentTarget.value); review(undefined); }} /></label>;
  const from = revision ?? 0;
  const inputHidden = !!turn.excludePlayerInput, replyHidden = !!turn.excludeAiReply;
  const excluded = inputHidden || replyHidden;
  const paired = inputHidden && replyHidden;
  function exclusion(excludePlayerInput: boolean, excludeAiReply: boolean, mode: "coupled_pair" | "single_side" = "coupled_pair") {
    void action.run(async () => {
      const result = await client.write<{turnSeq:number;danglingExchangeWarning:boolean}>(
        path + "/exclusion", { mode, excludePlayerInput, excludeAiReply }, undefined, "PATCH");
      if (result.danglingExchangeWarning) host.notice("Only one side is hidden. A future prompt may contain an unanswered question or a reply without its question.");
      host.changed(result.turnSeq);
    });
  }
  const gated = (view === "revise" || view === "delete") && host.working;
  const total = latest - seq + 1;
  return <div class="play-actions" ref={ref}>
    {excluded && <div class="row play-exclusion">
      <span>{paired ? "Hidden from future prompts · World unchanged" : inputHidden ?
        "Player input hidden · Story reply kept" : "Story reply hidden · Player input kept"}</span>
      <button disabled={action.busy} onClick={() => exclusion(false, false)}>Restore</button>
      {!!turn.beats.length && <button onClick={() => show("revise")}>Revise Turn Instead</button>}
    </div>}
    <div class="row">
      <button aria-expanded={expanded} onClick={() => expand(!expanded)}>Turn Actions</button>
      {turn.takeCount > 1 && <>
        <button aria-label="Previous take" disabled={busy || active < 0} onClick={() => cycle(-1)}>◂</button>
        <span>{active < 0 ? turn.takeCount + " takes" : "Take " + (active + 1) + " of " + turn.takeCount}</span>
        <button aria-label="Next take" disabled={busy || active < 0} onClick={() => cycle(1)}>▸</button>
      </>}
      {(expanded || turn.takeCount > 1) && <button aria-pressed={turn.starred} disabled={busy} onClick={() =>
        change(() => client.write(path + "/takes/" + encode(turn.activeTakeId) + "/star", { starred: !turn.starred }))}>
        {turn.starred ? "★ Starred" : "★ Star"}</button>}
      {host.open && turn.takeCount > 1 && active >= 0 && <button onClick={() => show("compare")}>State Changes</button>}
    </div>
    {expanded && <div class="stack">
      <div class="row">
        {!paired && <button disabled={action.busy} onClick={() => exclusion(true, true)}>Exclude from context</button>}
        <details class="play-advanced">
          <summary>Advanced</summary>
          <p>Keeping both sides together preserves the exchange. Hiding only one half can leave a dangling question or answer in future prompts.</p>
          <label><input type="checkbox" disabled={action.busy} checked={inputHidden}
            onChange={() => exclusion(!inputHidden, replyHidden, "single_side")}/>Player input only</label>
          <label><input type="checkbox" disabled={action.busy} checked={replyHidden}
            onChange={() => exclusion(inputHidden, !replyHidden, "single_side")}/>Story reply only</label>
        </details>
      </div>
      {turn.takeCount > 1 && active < 0 && <p>Take details are unavailable.</p>}
      {!host.open && host.showrunner && <button onClick={host.showrunner}>Switch to Showrunner for story changes</button>}
      {current && host.open && <div class="stack">
        <label class="stack">What to Change<input value={feedback} onInput={e => {
          const text = e.currentTarget.value;
          setFeedback(text);
          try { sessionStorage.setItem(key, text); } catch { /* Submitted feedback also persists on the take. */ }
        }} /></label>
        <div class="play-regenerate row">
          <button disabled={busy} onClick={() => swipe("another_telling")}>Another Telling<span>Keep settled outcomes</span></button>
          <button disabled={busy} onClick={() => turn.hasPostTurnStewardEdits ? openRewind("afresh") : swipe("afresh")}>Replay Afresh<span>Roll outcomes again</span></button>
        </div>
      </div>}
      <div class="row">
        {host.open && active >= 0 && turn.takeCount > 1 && <>
          <button onClick={() => show("compare")}>Compare Takes</button>
          {prune && takes?.length === turn.takeCount ? <button class="danger" onClick={() => show("prune")}>Prune Unstarred</button> : null}
        </>}
        {turn.beats.length > 0 && <>
          <button onClick={() => show("revise")}>Revise</button>
          {host.open && <button onClick={() => { set(turn.beats[0].proseLiteral); show("edit"); }}>Edit Prose</button>}
        </>}
        {current && host.open && <>
          <button disabled={busy} onClick={() => submit("continue", { expectedHeadSeq: head })}>Continue</button>
          <button onClick={() => show("prefill")}>Prefill Opening</button>
          {host.seatId && <button onClick={() => show("impersonate")}>Impersonate Seat</button>}
        </>}
        {host.open && <>
          <button onClick={() => show("branch")}>Branch From Here</button>
          <button onClick={() => host.bookmark(turn)}>{turn.bookmarked ? "Remove Bookmark" : "Bookmark"}</button>
          <button disabled={busy} onClick={() => change(() => client.write("/chronicle/context-horizon",
            { contextHorizonTurnSeq: seq }, undefined, "PUT"))}>Context Horizon</button>
          <button onClick={() => show("export")}>Export</button>
        </>}
        <button class="danger" onClick={() => openRewind("delete")}>Delete Turn</button>
      </div>
    </div>}
    {!view && !flight && error}
    {flight && host.open && <Dialog title="Another Telling" busy={action.busy} close={dismiss}>
      <p>Which outcomes should the new take carry forward?</p>
      {flight.conflicts.map(c=><p data-tone="warn">Beat {c.beatIndex+1} · {c.slug ? "Continuity change in "+words(c.slug,"a story record") : "Your direction conflicts with a settled outcome."}</p>)}
      <div class="stack">
        <button disabled={busy} onClick={()=>swipe("another_telling",flight)}>Keep Outcomes — Rewrite Prose Only</button>
        {stewardChoice}
        <button disabled={busy} onClick={()=>swipe("afresh",flight)}>Run Afresh From Turn {seq-1} — Allow New Outcomes</button>
      </div>{error}
    </Dialog>}
    {view === "compare" && takes && <Compare {...{ turn, client, takes, active }} close={dismiss} />}
    {view && view !== "compare" && <Dialog busy={action.busy} title={({
      prune: "Prune Unstarred", revise: revision === undefined ? "Revise Turn " + seq : "Revise From Beat #" + (from + 1),
      edit: "Edit Prose", branch: "Branch Here", delete: "Delete Turn " + seq + "?", export: "Export Chapter or Branch",
      prefill: "Prefill Opening", impersonate: "Impersonate Seat", afresh: "Replay Afresh",
    })[view]} close={dismiss}>
      {view === "prune" && <>
        <p>Remove {prune} unstarred takes from Turn {seq}? The active take and starred takes stay.</p>
        <button class="danger" disabled={busy} onClick={() => change(() => client.write(path + "/takes/prune-unstarred",
          { confirmed: true }))}>Confirm Prune</button>
      </>}
      {gated && <div class="stack">
        <p>A live turn is in progress. Stopping before the story is saved restores your draft.</p>
        {host.stopLive && <button disabled={action.busy} onClick={() => void action.run(async () => {
          if (await host.stopLive!()) review(undefined);
          else throw Error("Stop was not confirmed");
        })}>{view === "delete" ? "Stop Live Turn & Delete" : "Stop Live Turn & Revise"}</button>}
        <button onClick={dismiss}>Wait Until Turn Finishes</button>
      </div>}
      {!gated && !host.open && (view === "revise" || view === "delete" || view === "afresh") && <div class="stack">
        <p>Story changes require Showrunner.</p>
        {host.showrunner && <button onClick={host.showrunner}>Switch to Showrunner</button>}
      </div>}
      {host.open && view === "afresh" && <div class="stack">
        <p>Replay Turn {seq} and roll outcomes again?</p>
        {stewardChoice}
        <button class="primary" disabled={busy || !current} onClick={()=>swipe("afresh")}>Replay Afresh</button>
      </div>}
      {!gated && host.open && view === "delete" && <>
        <p>Remove {total} {total === 1 ? "turn" : "turns"} from this branch, starting at Turn {seq}? You can undo this change.</p>
        {stewardChoice}
        <button class="danger" disabled={busy} onClick={() => change(async () => {
          const saved = await client.write<{ receiptId: string; headSeq: number }>(path,
            { expectedHeadSeq: head, ...(turn.hasPostTurnStewardEdits ? { preserveStewardEdits } : {}) }, undefined, "DELETE");
          host.undoable("Removed " + total + (total === 1 ? " turn." : " turns."), saved);
        })}>Confirm Delete</button>
      </>}
      {!gated && host.open && view === "revise" && <>
        {from > 0 && <div class="play-kept">
          <strong>{from === 1 ? "Beat 1" : "Beats 1–" + from} kept untouched</strong>
          {turn.beats.filter((_,i) => i < from).map(b => <p key={b.beatIndex}>{plainProse(b.proseLiteral)}</p>)}
        </div>}
        {input("Revision instructions")}
        {preview && <p>Turn {seq} will change. {preview.downstreamTurns} later {preview.downstreamTurns === 1 ? "turn" : "turns"} will be rebased. Their prose stays intact.</p>}
        {!preview ? <button disabled={busy} onClick={() => void action.run(async () => {
          const result = await client.write<{ downstreamTurns: number; takeId: string }>(path + "/revise", {
            previewOnly: true, expectedHeadSeq: head, instructions: value, fromBeatIndex: beat.beatIndex });
          review({ ...result, expectedHeadSeq: head });
        })}>Preview Revision</button> :
          <button class="primary" disabled={busy || preview.takeId !== turn.activeTakeId || preview.expectedHeadSeq !== head}
            onClick={() => submit("revise", { fromBeatIndex: beat.beatIndex, previewOnly: false,
              expectedHeadSeq: preview.expectedHeadSeq, instructions: value })}>Commit Revision</button>}
      </>}
      {view === "edit" && <>
        <label>Choose beat <select value={index} onChange={e => {
          const i = Number(e.currentTarget.value);
          select(i); set(turn.beats[i].proseLiteral);
        }}>{turn.beats.map((b, i) => <option key={b.beatIndex} value={i}>Beat {i + 1}</option>)}</select></label>
        <ProseFields key={index} source={beat.proseLiteral} busy={busy} update={set}/>
        <button disabled={busy || !plainProse(value).trim()} onClick={() => change(() => client.write(path + "/edit",
          { fromBeatIndex: beat.beatIndex, editedProse: value, expectedHeadSeq: head }, undefined, "PATCH"))}>Save Prose</button>
      </>}
      {view === "prefill" && <>{input("Begin the next reply with")}
        <button disabled={!value.trim()} onClick={() => { host.prefill(value); dismiss(); }}>Use Opening</button></>}
      {view === "impersonate" && <>{input("What do you want your character to do?")}
        {agency && <p role="status">This character’s settings keep their actions in your hands. Write the move yourself or change their Understudy mode.</p>}
        <button disabled={busy || !value.trim()} onClick={() => void action.run(async () => {
          explainAgency(false);
          try {
            const reply = await client.write<{ parked: boolean; prose: string }>(path + "/impersonate", { actorId: host.seatId, intent: value });
            if (reply.parked) return explainAgency(true);
            host.insert(reply.prose);
            dismiss();
          } catch (error) {
            if (!(error instanceof StudioError) || !["understudy_violation","player_agency_violation"].includes(error.error.code)) throw error;
            explainAgency(true);
          }
        })}>Draft for Me</button></>}
      {view === "branch" && <>
        <label class="stack">Branch name<input maxLength={512} value={value} onInput={e => set(e.currentTarget.value)} /></label>
        <button disabled={busy || !value.trim()} onClick={() => void action.run(async () => {
          await host.fork(value, seq); dismiss();
        })}>Create Branch</button>
      </>}
      {view === "export" && <>
        <label>Format <select value={format} onChange={e => choose(e.currentTarget.value)}>
          <option value="markdown">Markdown</option><option value="epub">EPUB</option><option value="json">JSON</option>
        </select></label>
        <label class="row"><input type="checkbox" checked={whole} onChange={e => all(e.currentTarget.checked)} />Entire branch</label>
        <button disabled={busy} onClick={() => void action.run(async () => {
          const query = new URLSearchParams({ format, fromTurnSeq: String(whole ? 1 : seq), toTurnSeq: String(whole ? latest : seq) });
          download(await client.exportChapter(query), "story." + (format === "markdown" ? "md" : format));
          dismiss();
        })}>Download</button>
      </>}
      {error}
    </Dialog>}
  </div>;
}

function recoveryCopy(fault: TurnRecoverySnapshot, showrunner: boolean) {
  if (!showrunner && fault.faultKind !== "stopped") return ["Turn paused — connection issue", "Your draft is safe."];
  const seat = words(fault.seatDisplayName || fault.role || "", "A character");
  switch (fault.faultKind) {
    case "auth": {
      const actor = words(fault.seatDisplayName || fault.role || "", "A background seat");
      const connection = words(fault.connectionName || "", "the connection");
      const model = fault.modelId ? " (" + words(fault.modelId, "model") + ")" : "";
      return ["Connection couldn't sign in", fault.connectionName || fault.modelId || showrunner ?
        actor + " couldn't reach " + connection + model + " — the provider rejected sign-in. Your draft is safe and nothing was saved to the story." :
        "The provider rejected sign-in. Your draft is safe and nothing was saved to the story."];
    }
    case "refusal": return ["Provider declined this call",
      "The model provider declined this request under its own policy. Your draft and any finished beats are preserved."];
    case "gateway": return ["The server connection timed out",
      "The network gateway closed the connection before the reply finished. Your draft is safe — check below or retry."];
    case "stall": return [showrunner ? seat + " stopped responding" : "Turn paused before finishing",
      words(fault.detail, "Your draft and any finished beats are preserved.")];
    case "acp": return ["Local app disconnected", words(fault.detail, "Sign in to the local app again or choose another connection.")];
    case "stopped": return ["Turn stopped", "Nothing was saved to the story. Your draft is ready below."];
  }
}

export function RecoveryCard({ fault, client, home, showrunner, draft, restore, check, recover, requestShowrunner }: {
  fault: TurnRecoverySnapshot; client: PlayClient; home: string; showrunner: boolean; draft: string;
  requestShowrunner?(): void;
  restore(text: string): void; check(): Promise<boolean>; recover(body: RecoveryRequest): Promise<void>;
}) {
  const kind = fault.faultKind;
  const stopped = kind === "stopped", swap = kind === "acp";
  const [heading, detail] = recoveryCopy(fault, showrunner);
  const [expanded, expand] = useState(false);
  const [persist, remember] = useState(true);
  const [model, update] = useState("");
  const [chosen, choose] = useState("");
  const [switching, switchModel] = useState<"connection" | "model" | "fallback">();
  const fallback = switching === "fallback";
  const [request, inspect] = useState<string>();
  const { run, busy, error } = useAction();
  const pages = usePages();
  const connections = useRead(async signal => {
    if (switching) return client.settings.get<Connection[]>("/connections", signal);
  }, [client, !!switching]);
  const choices = connections.data?.filter(c => !(swap || fallback) || c.id !== fault.connectionId && !!c.modelId);
  const configured = connections.data?.find(c => c.id === fault.connectionId)?.fallbackConnectionId;
  const selected = choices?.find(c => c.id === chosen) ??
    (fallback ? choices?.find(c => c.id === configured) : undefined) ?? choices?.[0];
  const models = useRead(async signal => {
    if (swap || fallback || !selected) return;
    return client.settings.get<ModelList>("/connections/" + encode(selected.id) + "/models" +
      (pages.cursor ? "?cursor=" + encode(pages.cursor) : ""), signal);
  }, [client, selected?.id, swap, fallback, pages.cursor]);
  const names = new Map(models.data?.models.map(m => [m.modelId, m.name || m.modelId]));
  if (selected?.modelId && !names.has(selected.modelId)) names.set(selected.modelId, selected.modelId);

  function retry(action: RecoveryAction, replacementConnectionId?: string) {
    // switch_model_retry persists the binding. A plain retry uses the supplied model just once.
    void run(() => recover({ action: action === "switch_model_retry" && !persist ? "retry" : action, artifactId: fault.artifactId,
      seatId: action === "retry_seat" || action === "swap_seat_connection" ? fault.seatId : undefined,
      replacementConnectionId, modelId: action === "switch_model_retry" ? model : undefined }));
  }
  const switchLabel = swap ? "Swap Seat Connection for This Turn" : "Switch Model & Retry";
  function selectConnection(mode: typeof switching) {
    choose("");
    update("");
    pages.reset();
    switchModel(switching === mode ? undefined : mode);
  }
  const text = fault.restorableDraft;
  const alreadyRestored = !!text && (draft === text || draft.startsWith(text + "\n"));
  const hasNotes = !!draft && !alreadyRestored;
  const primary = switching ? undefined : "primary";
  const canFallback = fault.fallbackAvailable || !!fault.fallbackConnectionId;
  return <aside class="play-recovery" data-tone={stopped ? "info" : "neg"}>
    <div class="play-dock-line">
      <button class="play-summary" aria-expanded={expanded} onClick={() => expand(!expanded)}>
        {stopped ? "■ " : "▲ "}{heading} {expanded ? "▴" : "▾"}</button>
      {stopped ? <button disabled={busy} onClick={() => retry("dismiss")}>Dismiss</button> :
        canFallback ? <button disabled={busy} onClick={() => retry("fallback_connection_retry", fault.fallbackConnectionId)}>Retry with fallback</button> :
        <button disabled={busy} onClick={() => retry(swap ? "retry_seat" : "retry")}>Retry Turn</button>}
    </div>
    {!expanded && !error && <p class="play-one-line">{stopped && !alreadyRestored ? "Nothing was saved to the story." : detail}</p>}
    {expanded && <div class="stack">
    <strong>{heading}</strong>
    {showrunner && <small>{[fault.seatDisplayName, fault.connectionName, fault.modelId]
      .filter(Boolean).map(v => words(v!, "Unavailable")).join(" · ")}</small>}
    <p>{stopped && hasNotes ? "Nothing was saved to the story. Your current draft is unchanged." :
      stopped && !alreadyRestored ? "Nothing was saved to the story." : detail}</p>
    <div class="row">
      {!showrunner && !stopped && requestShowrunner && <button onClick={requestShowrunner}>Switch to Showrunner</button>}
      {kind === "gateway" && <button disabled={busy} onClick={() => void run(async () => {
        await check();
      })}>Check Turn Status</button>}
      {showrunner && kind === "refusal" && !canFallback && <button class={primary} disabled={busy} aria-expanded={fallback}
        onClick={() => selectConnection("fallback")}>{fallback ? "Cancel fallback" : "Retry With Fallback Connection"}</button>}
      {kind === "stall" && <>
        <button class={primary} disabled={busy} onClick={() => retry("retry_beat")}>Retry Beat</button>
        <button disabled={busy} onClick={() => retry("continue_from_here")}>Continue From Here</button>
      </>}
      {showrunner && swap && <button disabled={busy} onClick={() => retry("retry_seat")}>Re-Authenticate &amp; Retry Seat</button>}
      {showrunner && !stopped && <button class={kind === "auth" || swap ? primary : undefined}
        disabled={busy} aria-expanded={!!switching && !fallback}
        onClick={() => selectConnection(swap ? "connection" : "model")}>{switching && !fallback ? "Cancel switch" : switchLabel}</button>}
      {showrunner && kind === "refusal" && <button disabled={busy || !fault.preservedRequestId} onClick={() => void run(async () => {
        const saved = await client.get<{ preservedRequest: unknown }>("/requests/" + encode(fault.preservedRequestId!));
        if (saved.preservedRequest == null) throw Error("The preserved request is unavailable.");
        inspect(JSON.stringify(saved.preservedRequest, null, 2));
      })}>Inspect Preserved Request</button>}
      {!!text && !alreadyRestored && <button disabled={busy} onClick={() =>
        restore(text + (draft ? "\n" + draft : ""))}>Restore Draft</button>}
      {!stopped && <button disabled={busy} onClick={() => retry("dismiss")}>Dismiss</button>}
      {showrunner && (kind === "auth" || swap) && <a href={home + "system/connections"}>Connections ↗</a>}
      {kind === "auth" && showrunner && <a href={home + "workshop/guidance"}>Role Roster ↗</a>}
      {kind === "stall" && showrunner && <a href={home + "system/runtime"}>View Live Logs ↗</a>}
    </div>
    {showrunner && kind === "refusal" && fault.fallbackAvailable === false && !fault.fallbackConnectionId &&
      <p>No fallback connection is configured. <a href={home + "system/connections"}>Connections ↗</a></p>}
    {switching && (!choices ? <ReadStatus {...connections} label="Connections"/> : !selected ?
      <p>Save another connection in <a href={home + "system/connections"}>Connections ↗</a> to switch.</p> :
      <div class="row play-replacements">
        <label>Connection<select disabled={busy} value={selected.id}
          onChange={e => { choose(e.currentTarget.value); update(""); pages.reset(); }}>
          {choices.map(c => <option key={c.id} value={c.id}>{words(c.label, "Saved connection")}</option>)}
        </select></label>
        {!swap && !fallback && <>
          <label>Model<select disabled={busy} value={model} onChange={e => update(e.currentTarget.value)}>
            <option value="">Choose a model</option>
            {[...names].map(([id, name]) => <option key={id} value={id}>{words(name, "Model")}</option>)}
          </select></label>
          {!models.data ? <ReadStatus {...models} label="Models"/> : !names.size && <p>No models found.</p>}
          {models.data?.liveUnavailable && <small>Showing known models. The provider is unavailable.</small>}
          <label><input type="checkbox" checked={persist} disabled={busy} onChange={e => remember(e.currentTarget.checked)}/>
            Also set as default for future turns</label>
          <PageButtons {...pages} move={cursor => { update(""); pages.move(cursor); }} next={models.data?.nextCursor ?? null}/>
        </>}
        <button class="primary" disabled={busy || !swap && !fallback && !names.has(model)} onClick={() =>
          retry(fallback ? "fallback_connection_retry" : swap ? "swap_seat_connection" : "switch_model_retry", selected.id)}>
          {fallback ? "Retry With Fallback Connection" : switchLabel}
        </button>
      </div>)}
    {showrunner && fault.technicalDetail && <details><summary>Technical details</summary><pre>{fault.technicalDetail}</pre></details>}
    {request && <Dialog title="Preserved Request" close={() => inspect(undefined)}><pre>{request}</pre></Dialog>}
    </div>}
    {error && <p role="alert">{showrunner ? explain(error) : "Couldn’t confirm the result. Check turn status."}</p>}
  </aside>;
}

// Keep POV delimiters outside the editable ranges, including when a field is cleared.
function ProseFields({source,busy,update}:{source:string;busy:boolean;update(text:string):void}) {
  const [original]=useState(source);
  const runs=thoughtRuns(original);
  if (!runs.length) runs.push({start:0,end:original.length,thought:false});
  const [values,edit]=useState(()=>runs.map(r=>original.slice(r.start,r.end)));
  return <>{runs.map((r,i)=><label key={i} class="stack">{r.thought ? "Inner thought" : "Prose"}
    <textarea rows={4} disabled={busy} value={values[i]} onInput={e=>{
      const next=values.slice();
      next[i]=e.currentTarget.value;
      edit(next);
      update(runs.map((part,j)=>original.slice(runs[j-1]?.end ?? 0,part.start)+next[j]).join("")+original.slice(runs.at(-1)!.end));
    }}/></label>)}</>;
}
