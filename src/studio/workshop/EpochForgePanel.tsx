// UX §7.5, API §§2, 9 and CORE §10.2. A quote belongs to one immutable
// duration, dial, scope and branch head. Live-domain edits have a separate
// explicit save. Reopening an existing run never starts it a second time.
import { useMemo, useState } from "preact/hooks";
import type { KeysetPageReply, SovereigntyProfile } from "../../kernel/types";
import { branchPath, enc, home, query, worldPath, type StudioScope } from "../wiki/reader";
import { explain, studioRequests, words } from "./http";
import { usePages, PageButtons, ReadStatus, useAction, useRead } from "./state";
import { useLive } from "./IngestionDraftingTable";

type Profile = SovereigntyProfile & { forgedSovereignty?: SovereigntyProfile };
type Http = ReturnType<typeof studioRequests>;
type Setting = "epoch_only" | "set_live_default";
interface Quote {
  steps: number; baseSeq: number; estimatedCostUsdBand: [number, number]; estimatedTokens: number;
  detectedPrincipals: number; activePlay: Profile; forgedSovereignty: Profile;
}
interface Run {
  runId: string; status: "running" | "interrupted" | "paused" | "completed"; step: number; totalSteps: number;
  forgedSovereignty: Profile; activePlay: Profile; updatedAt: number; rehearsalId?: string;
  state: { reserves: number; trust: number }; interrupt?: { kind: string; summary: string; step: number };
}
interface Job { jobId: string; branchId: string; preflight: { epoch?: boolean }; status: string; updatedAt: number }
const domains = {
  epistemicsAndMemory: "Knowledge & memory", physicalAndEconomicConsequence: "Physical & economic consequences",
  coincidenceAndTiming: "Coincidence & timing", logisticalPacing: "Travel & logistics",
};
const stops = ["Cold World", "Plausible Drama", "Story First"];
const zooms = ["Heartbeat", "Scene", "Passage", "Epoch"];
const summaries = ["Follow one immediate choice.", "Follow a single encounter.",
  "Move through a stretch of downtime.", "Forge history until the world reaches a turning point."];
const label = (v: number) => stops[v < .25 ? 0 : v > .75 ? 2 : 1] + " · " + v.toFixed(2);
export function Badges({ forged, active }: { forged?: Profile; active: Profile }) {
  return <div class="row">
    <span class="pill">Forged Under · {forged ? label(forged.master) : "No epoch yet"}</span>
    <span class="pill" data-tone="info">Active Play · {label(active.master)}</span>
  </div>;
}
export function Domains({ profile, http, base, saved }: { profile: Profile; http: Http; base: string; saved(): void }) {
  const [values, set] = useState(profile.domainOverrides ?? {});
  const save = useAction();
  return <details>
    <summary>Customize by domain (4)</summary>
    <div class="workshop-sheet stack">
      <p>These settings change live play. The Epoch dial applies to the whole run.</p>
      {(Object.keys(domains) as (keyof typeof domains)[]).map(key => {
        const value = values[key] ?? profile.master;
        return <label>{domains[key]} · {value.toFixed(2)}
          <input class="epoch-dial" type="range" min="0" max="1" step=".01" value={value}
            onInput={e => set({ ...values, [key]: Number(e.currentTarget.value) })} /></label>;
      })}
      <div class="row">
        <button disabled={save.busy} onClick={() => set({})}>Use the live dial for all</button>
        <button disabled={save.busy} onClick={() => void save.run(async () => {
          await http.write(base + "/sovereignty", { master: profile.master,
            temporaryScope: profile.temporaryScope, domainOverrides: values }, undefined, "PUT");
          saved();
        })}>Save Live Domain Settings</button>
      </div>
      {save.error && <p role="alert">{explain(save.error)}</p>}
    </div>
  </details>;
}

function History({ scope, http, path, id, done }: {
  scope: StudioScope; http: Http; path: string; id: string; done(): void;
}) {
  const action = useAction(), pause = useAction();
  const [steering, steer] = useState("");
  const read = useLive(signal => http.get<Run>(path + "/" + enc(id), signal), path + id, r => r.status === "running" || action.busy);
  const run = read.data;
  if (!run) return <ReadStatus {...read} label="Epoch" />;
  const interrupt = run.interrupt;
  function submit(decision?: string) {
    void action.run(async () => {
      const change = decision ? "/" + enc(id) + "/interrupt" : "/resume";
      try {
        const result = await http.write<Run>(path + change, decision ? {
          action: decision, step: interrupt?.step, steering: decision === "steer_continue" ? steering.trim() : undefined,
        } : { runId: id });
        steer("");
        if (result.rehearsalId) scope.onNavigate(home(scope) + "/workshop/rehearsal/" + enc(result.rehearsalId));
      } finally { read.refresh(); }
    });
    read.refresh();
  }
  const busy = action.busy || pause.busy || read.refreshing || !!read.error;
  return <section class="stack workshop-sheet">
    <Badges active={run.activePlay} forged={run.forgedSovereignty} />
    <h3>History · {run.step} of {run.totalSteps}</h3>
    <progress class="epoch-dial" max={run.totalSteps} value={run.step} />
    <p role="status">{words(run.status, "Epoch").replace(/^./, c => c.toUpperCase())} · Reserves {run.state.reserves} · Trust {run.state.trust}</p>
    {read.error && <ReadStatus {...read} label="Live progress" />}
    {(action.error || pause.error) && <p role="alert">{explain(action.error ?? pause.error)}</p>}
    {run.status === "interrupted" && interrupt && <article class="workshop-sheet stack inflection">
      <strong data-tone="warn">Inflection Interrupt · {interrupt.kind === "physical_economic_threshold" ?
        "Physical & Economic Threshold" : "Cultural & Human Turning Point"}</strong>
      <p>{words(interrupt.summary, "The world has reached a turning point.")}</p>
      <div class="row">
        <button disabled={busy} onClick={() => submit("zoom_in_rehearse")}>Zoom In & Rehearse</button>
        <button disabled={busy} onClick={() => submit("let_world_decide")}>Let the World Decide</button>
      </div>
      <label class="stack">Steer the next interval<textarea rows={2} maxLength={512} value={steering}
        onInput={e => steer(e.currentTarget.value)} /></label>
      <button disabled={busy || !steering.trim()} onClick={() => submit("steer_continue")}>Steer & Keep Rolling</button>
    </article>}
    <div class="row">
      {["running", "interrupted"].includes(run.status) && <button disabled={pause.busy} onClick={() =>
        void pause.run(async () => {
          try { await http.write(path + "/pause", { runId: id }); } finally { read.refresh(); }
        })}>Pause</button>}
      {(run.status === "paused" || run.status === "running" && Date.now() - run.updatedAt > 30000) &&
        <button disabled={busy} onClick={() => submit()}>Resume</button>}
      {run.status === "completed" && <button onClick={done}>Plan Another Epoch</button>}
      <button onClick={read.refresh}>Refresh</button>
    </div>
  </section>;
}

// Below Epoch, inspect the same world clock without advancing a turn.
function ClockPreview({ scope, http, zoom }: { scope: StudioScope; http: Http; zoom: number }) {
  const [amount, set] = useState("1");
  const [seconds, show] = useState<number>();
  const check = useAction();
  return <form class="workshop-sheet stack" onSubmit={e => {
    e.preventDefault();
    void check.run(async () => {
      const elapsedMs = Number(amount) * [1000, 60000, 86400000][zoom];
      const r = await http.write<{ clockEpochMs: number; previousClockMs: number }>(
        branchPath(scope) + "/gm/advance-clock", { elapsedMs, dryRun: true });
      show((r.clockEpochMs - r.previousClockMs) / 1000);
    });
  }}>
    <div class="row">
      <label>{zooms[zoom]} · {["Seconds", "Minutes", "Days"][zoom]} <input type="number" min="1" required
        disabled={check.busy} value={amount} onInput={e => { set(e.currentTarget.value); show(undefined); }} /></label>
      <button disabled={check.busy}>Preview World Clock</button>
    </div>
    {seconds != null && <p role="status">Elapsed in the world · {seconds.toLocaleString()} seconds. The clock is unchanged.</p>}
    {check.error && <p role="alert">{explain(check.error)}</p>}
    <button type="button" onClick={() => scope.onNavigate(home(scope) + "/play")}>Return to Play</button>
  </form>;
}

export function EpochForgePanel(scope: StudioScope & { focusId?: string }) {
  const base = branchPath(scope), path = base + "/epoch";
  const http = useMemo(() => studioRequests(""), [base]);
  const [zoom, setZoom] = useState(3);
  const [gravity, dial] = useState(.5);
  const [setting, apply] = useState<Setting>("epoch_only");
  const [amount, duration] = useState("4");
  const [unit, period] = useState("years");
  const [cap, budget] = useState("");
  const [quote, review] = useState<Quote>();
  const [id, track] = useState(scope.focusId);
  const check = useAction(), start = useAction();
  const profile = useRead(signal => http.get<Profile>(base + "/sovereignty", signal), [base, id]);
  const pages = usePages();
  const discover = useLive(signal => http.get<KeysetPageReply<Job>>(worldPath(scope) + "/import/jobs"+query({limit:25,cursor:pages.cursor}), signal),
    path + String(start.busy) + (pages.cursor ?? ""), jobs => start.busy && !jobs.items.some(j => j.branchId === scope.branchId &&
      j.preflight.epoch && j.status === "running"), !id);
  const current = id ?? discover.data?.items.find(j => j.branchId === scope.branchId && j.preflight.epoch && j.status === "running")?.jobId;
  const config = { durationSpec: { amount: Number(amount), unit }, sovereigntyGravity: gravity,
    sovereigntyScope: setting, spendCapUsd: cap ? Number(cap) : undefined };
  const busy = check.busy || start.busy;
  return <section class="stack workshop-page">
    <div class="row segments" role="group" aria-label="Camera Zoom">
      {zooms.map((label, i) => <button aria-pressed={zoom === i} disabled={!!current || busy} onClick={() => setZoom(i)}>{label}</button>)}
    </div>
    <p>{summaries[zoom]}</p>
    {zoom !== 3 ? <ClockPreview key={zoom} scope={scope} http={http} zoom={zoom} /> :
    current ? <History scope={scope} http={http} path={path} id={current}
      done={() => { track(undefined); review(undefined); discover.refresh(); scope.onNavigate(home(scope) + "/workshop/epoch"); }} /> :
    !profile.data ? <ReadStatus {...profile} label="Live sovereignty" /> :
    <div class="stack">
      <Badges active={profile.data} forged={profile.data.forgedSovereignty} />
      {discover.data?.items.filter(j=>j.branchId===scope.branchId && j.preflight.epoch).map(j=>
        <button onClick={()=>track(j.jobId)}>Epoch · {words(j.status,"View history")}</button>)}
      <PageButtons {...pages} next={discover.data?.nextCursor ?? null}/>
      {discover.error && <ReadStatus {...discover} label="Existing epochs" />}
      <form class="stack" onSubmit={e => {
        e.preventDefault();
        void check.run(async () => review(await http.write<Quote>(path + "/preflight", config)));
      }}>
        <fieldset class="stack workshop-sheet" disabled={busy} onInput={() => review(undefined)}>
          <h3>Sovereignty · {label(gravity)}</h3>
          <div class="row segments">{stops.map((s, i) => <button type="button" aria-pressed={gravity === i / 2}
            onClick={() => { dial(i / 2); review(undefined); }}>{s} · {i === 1 ? "0.50" : (i / 2).toFixed(1)}</button>)}</div>
          <input type="range" aria-label="Sovereignty" class="epoch-dial" min="0" max="1" step=".01" value={gravity}
            onInput={e => dial(Number(e.currentTarget.value))} />
          <p>{gravity < .25 ? "Hardship can drain reserves without relief." : gravity > .75 ?
            "The world gives characters more chances to recover." : "Consequences and dramatic opportunities share the stage."}</p>
          <div class="stack epoch-scope">
            {(["epoch_only", "set_live_default"] as const).map((s, i) => <label>
              <input type="radio" name="scope" checked={setting === s} onChange={() => { apply(s); review(undefined); }} />
              {i ? " Also Set as Live Play Default" : " This Epoch Run Only"}</label>)}
          </div>
          <div class="row">
            <label>Duration <input type="number" required min={1} value={amount} onInput={e => duration(e.currentTarget.value)} /></label>
            <select aria-label="Duration unit" value={unit} onChange={e => { period(e.currentTarget.value); review(undefined); }}>
              <option value="days">Days</option><option value="months">Months</option><option value="years">Years</option>
            </select>
            <label>Spend cap in USD · optional <input type="number" min={0} step="any" value={cap}
              onInput={e => budget(e.currentTarget.value)} /></label>
          </div>
          <button disabled={busy}>Review Epoch Budget</button>
        </fieldset>
      </form>
      <Domains profile={profile.data} base={base} http={http} saved={() => { profile.refresh(); review(undefined); }} />
      {(check.error || start.error) && <p role="alert">{explain(check.error ?? start.error)}</p>}
      {quote && <section class="stack workshop-sheet">
        <h3>Pre-Flight Budget</h3>
        <p>{quote.steps} intervals · {quote.detectedPrincipals} principals · {quote.estimatedTokens} estimated tokens
          {" · "}{quote.estimatedCostUsdBand.map(n => "$" + n).join(" – ")}</p>
        <p>{setting === "epoch_only" ? "The live story keeps its current dial." : "The live story will use this dial too."}</p>
        <button class="primary" disabled={busy || !discover.data} onClick={() => void start.run(async () => {
          const run = await http.write<Run>(path + "/start", { ...config, expectedHeadSeq: quote.baseSeq });
          track(run.runId);
          scope.onNavigate(home(scope) + "/workshop/epoch/" + enc(run.runId));
        })}>Start Epoch</button>
      </section>}
    </div>}
  </section>;
}
