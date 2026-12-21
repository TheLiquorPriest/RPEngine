// UX §§5.2, 10–12, CORE §6.2 and API ch. 3. Edit only the selected take and retain the
// original revision through preview and confirmation. Use one-based labels over wire beat indexes.
import { useEffect, useRef, useState } from "preact/hooks";
import { plainProse, thoughtRuns } from "./thought";
import type { SwipeMode } from "../../kernel/types";
import { Dialog, type Receipt } from "../components";
import { explain, words } from "../workshop/http";
import type { Connection, ModelList } from "../system/ConnectionsSection";
import { PageButtons, ReadStatus, useAction, usePages, useRead } from "../workshop/state";
import { download, encode, type PlayClient, type Recovery, type Take, type Turn } from "./client";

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
  showReceipt?(receipt:Receipt):void;
  undoable(summary: string, result: { receiptId: string; headSeq: number; realityId?: string }): void;
  fork(label: string, seq: number): Promise<void>;
  prefill(text: string): void;
  insert(text: string): void;
  notice(text: string): void;
  fault(error: unknown): void;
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
type Panel = "compare" | "prune" | "delete" | "edit" | "revise" | "branch" | "prefill" | "impersonate" | "export";
export function TurnActions({ turn, host, revision, branch, close }: Props) {
  const { client, head, latest } = host;
  const seq = turn.turnSeq;
  const path = "/turns/" + seq;
  const key = host.key + ":feedback:" + seq;
  const [feedback, setFeedback] = useState(() => preference(key, turn.feedback));
  const action = useAction();
  const [panel, show] = useState<Panel>();
  const [value, set] = useState("");
  const [preview, review] = useState<{ expectedHeadSeq: number; downstreamTurns: number; takeId: string }>();
  const [index, select] = useState(0);
  const [format, choose] = useState("markdown");
  const [whole, all] = useState(false);
  const [expanded, expand] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = seq === latest;
  const busy = action.busy;
  const view = revision !== undefined ? "revise" : branch ? "branch" : panel;
  const beat = turn.beats[revision ?? index];
  const takes = turn.takes;
  const active = takes?.findIndex(t => t.takeId === turn.activeTakeId) ?? -1;
  const prune = takes?.filter(t => !t.starred && t.takeId !== turn.activeTakeId).length;
  type Flight={conflicts:{beatIndex:number;source:string;slug?:string}[];feedback?:string;expectedHeadSeq:number};
  const [flight,confirm]=useState<Flight>();
  function dismiss() {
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
          const result=await client.write<{compatible:boolean;conflicts?:Flight["conflicts"]}>(path+"/swipe/preflight",{mode,...input});
          if (!result.compatible || (result.conflicts?.length ?? 0)>0) {
            confirm({...input,conflicts:result.conflicts ?? []});
            return;
          }
        }
        const saved=await client.write<Turn & {headSeq:number}>(path+"/swipe",{mode,feedback:preview ? preview.feedback : input.feedback,
          expectedHeadSeq:preview?.expectedHeadSeq ?? head,forceProseOnly:preview && mode==="another_telling" || undefined});
        const original=turn.activeTakeId;
        if (saved.takes?.some(t=>t.takeId===original) && saved.activeTakeId!==original) {
          host.showReceipt?.({summary:"New take for Turn "+seq,async undo() {
            await client.write(path+"/takes/"+encode(original)+"/select",{expectedHeadSeq:saved.headSeq});
            host.changed(seq);
          }});
        }
      } catch(error) {host.fault(error);throw error;}
      dismiss();
      host.changed(seq);
    });
  }
  function cycle(delta: number) {
    if (!takes || active < 0 || takes.length < 2) return;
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
  const total = latest - seq + 1;
  return <div class="play-actions" ref={ref}>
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
      {turn.takeCount > 1 && active < 0 && <p>Take details are unavailable.</p>}
      {current && <div class="stack">
        <label class="stack">What to Change<input value={feedback} onInput={e => {
          const text = e.currentTarget.value;
          setFeedback(text);
          try { sessionStorage.setItem(key, text); } catch { /* Submitted feedback also persists on the take. */ }
        }} /></label>
        <div class="play-regenerate row">
          <button disabled={busy} onClick={() => swipe("another_telling")}>Another Telling<span>Keep settled outcomes</span></button>
          <button disabled={busy} onClick={() => swipe("afresh")}>Replay Afresh<span>Roll outcomes again</span></button>
        </div>
      </div>}
      <div class="row">
        {host.open && active >= 0 && turn.takeCount > 1 && <>
          <button onClick={() => show("compare")}>Compare Takes</button>
          {prune && takes?.length === turn.takeCount ? <button class="danger" onClick={() => show("prune")}>Prune Unstarred</button> : null}
        </>}
        {turn.beats.length > 0 && <>
          <button onClick={() => show("revise")}>Revise</button>
          <button onClick={() => { set(turn.beats[0].proseLiteral); show("edit"); }}>Edit Prose</button>
        </>}
        {current && <>
          <button disabled={busy} onClick={() => change(() => client.write(path + "/continue", { expectedHeadSeq: head }))}>Continue</button>
          <button onClick={() => show("prefill")}>Prefill Opening</button>
          {host.seatId && <button onClick={() => show("impersonate")}>Impersonate Seat</button>}
        </>}
        <button onClick={() => show("branch")}>Branch From Here</button>
        <button onClick={() => host.bookmark(turn)}>{turn.bookmarked ? "Remove Bookmark" : "Bookmark"}</button>
        <button disabled={busy} onClick={() => change(() => client.write("/chronicle/context-horizon",
          { contextHorizonTurnSeq: seq }, undefined, "PUT"))}>Context Horizon</button>
        <button onClick={() => show("export")}>Export</button>
        <button class="danger" onClick={() => show("delete")}>Delete Turn</button>
      </div>
    </div>}
    {!view && !flight && error}
    {flight && <Dialog title="Another Telling" busy={busy} close={dismiss}>
      <p>Which outcomes should the new take carry forward?</p>
      {flight.conflicts.map(c=><p data-tone="warn">Beat {c.beatIndex+1} · {c.slug ? "Continuity change in "+c.slug : "Your direction conflicts with a settled outcome."}</p>)}
      <div class="stack">
        <button disabled={busy} onClick={()=>swipe("another_telling",flight)}>Keep Outcomes — Rewrite Prose Only</button>
        <button disabled={busy} onClick={()=>swipe("afresh",flight)}>Run Afresh From Turn {seq-1} — Allow New Outcomes</button>
      </div>{error}
    </Dialog>}
    {view === "compare" && takes && <Compare {...{ turn, client, takes, active }} close={dismiss} />}
    {view && view !== "compare" && <Dialog busy={busy} title={({
      prune: "Prune Unstarred", revise: revision === undefined ? "Revise Turn " + seq : "Revise From Beat #" + (from + 1),
      edit: "Edit Prose", branch: "Branch Here", delete: "Delete Turn " + seq + "?", export: "Export Chapter or Branch",
      prefill: "Prefill Opening", impersonate: "Impersonate Seat",
    })[view]} close={dismiss}>
      {view === "prune" && <>
        <p>Remove {prune} unstarred takes from Turn {seq}? The active take and starred takes stay.</p>
        <button class="danger" disabled={busy} onClick={() => change(() => client.write(path + "/takes/prune-unstarred",
          { confirmed: true }))}>Confirm Prune</button>
      </>}
      {view === "delete" && <>
        <p>Remove {total} {total === 1 ? "turn" : "turns"} from this branch, starting at Turn {seq}? You can undo this change.</p>
        <button class="danger" disabled={busy} onClick={() => change(async () => {
          const saved = await client.write<{ receiptId: string; headSeq: number }>(path, { expectedHeadSeq: head }, undefined, "DELETE");
          host.undoable("Removed " + total + (total === 1 ? " turn." : " turns."), saved);
        })}>Confirm Delete</button>
      </>}
      {view === "revise" && <>
        {from > 0 && <div class="play-kept">
          <strong>{from === 1 ? "Beat 1" : "Beats 1–" + from} kept untouched</strong>
          {turn.beats.slice(0, from).map(b => <p key={b.beatIndex}>{plainProse(b.proseLiteral)}</p>)}
        </div>}
        {input("Revision instructions")}
        {preview && <p>Turn {seq} will change. {preview.downstreamTurns} later {preview.downstreamTurns === 1 ? "turn" : "turns"} will be rebased. Their prose stays intact.</p>}
        {!preview ? <button disabled={busy} onClick={() => void action.run(async () => {
          const result = await client.write<{ downstreamTurns: number; takeId: string }>(path + "/revise", {
            previewOnly: true, expectedHeadSeq: head, instructions: value, fromBeatIndex: beat.beatIndex });
          review({ ...result, expectedHeadSeq: head });
        })}>Preview Revision</button> :
          <button class="primary" disabled={busy || preview.takeId !== turn.activeTakeId || preview.expectedHeadSeq !== head}
            onClick={() => change(() => client.write(path + "/revise", { fromBeatIndex: beat.beatIndex, previewOnly: false,
              expectedHeadSeq: preview.expectedHeadSeq, instructions: value }))}>Commit Revision</button>}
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
        <button disabled={busy || !value.trim()} onClick={() => void action.run(async () => {
          const reply = await client.write<{ parked: boolean; prose: string }>(path + "/impersonate", { actorId: host.seatId, intent: value });
          if (reply.parked) host.notice("This character’s settings keep their actions in your hands.");
          else host.insert(reply.prose);
          dismiss();
        })}>Draft as Character</button></>}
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

export function RecoveryCard({ fault, client, recovered }: { fault: Recovery; client: PlayClient; recovered(): void }) {
  const [model, update] = useState("");
  const [fallback, choose] = useState(fault.fallbackConnectionId ?? "");
  const [switching, switchModel] = useState(false);
  const [request, inspect] = useState<string>();
  const { run, busy, error } = useAction();
  const pages=usePages();
  const connections=useRead(signal=>client.settings.get<Connection[]>("/connections",signal),[client]);
  const selected=connections.data?.find(c=>c.id===fallback) ?? connections.data?.[0];
  const models=useRead(async signal=>{
    if (!switching || !selected) return;
    return client.settings.get<ModelList>("/connections/"+encode(selected.id)+"/models"+
      (pages.cursor ? "?cursor="+encode(pages.cursor) : ""),signal);
  },[client,selected,switching,pages.cursor]);
  const choices=new Map(models.data?.models.map(m=>[m.modelId,m.name || m.modelId]));
  if (selected?.modelId && !choices.has(selected.modelId)) choices.set(selected.modelId,selected.modelId);
  const base = "/turns/" + fault.turnSeq;
  function retry(action: string) {
    void run(async () => {
      await client.write(base + "/recover", { action, artifactId: fault.artifactId,
        replacementConnectionId: action === "fallback_connection_retry" || action === "switch_model_retry" ? selected?.id : undefined,
        modelId: action === "switch_model_retry" ? model.trim() : undefined });
      recovered();
    });
  }
  return <aside class="callout stack" data-tone="warn">
    <h3>{fault.refused ? "Provider Declined This Call" : "Paused / Interrupted Turn"}</h3>
    <p>{fault.refused ? "The provider declined under its own policy." : words(fault.cause, "The reply was interrupted.")} Your draft and completed beats are preserved.</p>
    {(switching || fault.refused && fault.fallbackAvailable!==false) && (!connections.data ?
      <ReadStatus {...connections} label="Connections"/> : selected ?
      <label>{switching ? "Browse models from" : "Fallback connection"} <select disabled={busy} value={selected.id}
        onChange={e=>{choose(e.currentTarget.value);update("");pages.reset();}}>
        {connections.data.map(c=><option key={c.id} value={c.id}>{words(c.label,"Saved connection")}</option>)}
      </select></label> : <p>Save a connection in System to choose a model.</p>)}
    <div class="row">
      {fault.refused ? <>
        {fault.fallbackAvailable !== false && <>
          <button disabled={busy || !selected} onClick={() => retry("fallback_connection_retry")}>Retry With Fallback Connection</button>
        </>}
        {fault.preservedRequestId && <button disabled={busy} onClick={() => void run(async () => {
          const saved = await client.get<{ text: string }>("/requests/" + encode(fault.preservedRequestId!));
          inspect(words(saved.text, "No readable request text is available."));
        })}>Inspect Preserved Request</button>}
      </> : <>
        <button disabled={busy} onClick={() => retry("retry_beat")}>Retry Beat</button>
        <button disabled={busy} onClick={() => retry("continue_from_here")}>Continue From Here</button>
      </>}
      {!switching && <button onClick={() => switchModel(true)}>{fault.refused ? "Switch Model" : "Switch Model & Retry"}</button>}
      {switching && selected && <>
        <label>Model <select disabled={busy} value={model} onChange={e=>update(e.currentTarget.value)}>
          <option value="">Choose a model</option>
          {[...choices].map(([id,name])=><option key={id} value={id}>{name}</option>)}
        </select></label>
        {!models.data ? <ReadStatus {...models} label="Models"/> : !choices.size && <p>No models found.</p>}
        {models.data?.liveUnavailable && <small>Showing known models. The provider is unavailable.</small>}
        <PageButtons {...pages} move={cursor=>{update("");pages.move(cursor);}} next={models.data?.nextCursor ?? null}/>
        <small>Retry uses the selected connection and model.</small>
        <button disabled={busy || !choices.has(model)} onClick={() => retry("switch_model_retry")}>Switch Model &amp; Retry</button></>}
    </div>
    {request && <Dialog title="Preserved Request" close={() => inspect(undefined)}><p>{request}</p></Dialog>}
    {error && <p role="alert">{explain(error)}</p>}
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
