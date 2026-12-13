// One job open (plan §13.5, §10.9, §14 Jobs), read whole by its id: what it is, its report and what it wrote, its work step by step as Live draws a
// run (the trace view), with its calls against its limit and each agent's window; and what he may do with it by where it stands: Cancel while it
// waits or runs, Start again, Carry on at a limit with more, Hold and Let go, Pause and Resume, a word to its lead, and his answer when it asks.
// Every refusal is shown in RPE's words. It is read again when RPE says a job changed. Below its work, what it changed, with Undo for one change or
// all, and what it was told (`changes.tsx`).

import { useEffect, useState } from "preact/hooks";
import { type Effort, type JobLimitsAsk, type JobView, LIVE_JOBS, type LiveEvent } from "../../../shared/api";
import { useApp, useNow } from "../../app";
import { Badge, Banner, Button, Section } from "../../../frontend/components";
import { applyRecord, EMPTY_LIVE, type LiveModel, readTrace } from "../../live-model";
import { useNoticeLines } from "../../notice-words";
import { useRead } from "../../reading";
import { Written } from "../../markdown";
import { AgentTree, resumedWords } from "../../trace-view";
import { WaitStatusList } from "../../wait-view";
import { counted, errorWords, limitCount, limitName, num, tokenWords, usageCostWords, when } from "../../words";
import { type AgentWindow, CallsLine, WindowGauge } from "../run-usage";
import { BootstrapAsk } from "./bootstrap";
import { JobChanges, JobTold } from "./changes";
import { BootstrapBrief, isBootstrapJob } from "./bootstrap-mark";
import { cancellable, JOB_STATE_WORDS, stoppedByWords } from "./words";
import { LIMIT_FIELDS, limitsOf } from "./start";
import { JobQuestions } from "./questions";
import { POINT_NOTE, pointWords } from "../../halted";
import { EffortSelect, effortsForModel, ModelPicker, type ModelPickerModel } from "../../model-picker";

/**
 * What he may do with a job at the state it stands in. A job its start kept from going on after a restart (`afterRestart`: Build's model
 * jobs, whose checked proposals live only in the run that started them) is started again where it was started, so it offers no Start
 * again, Carry on or Resume here: each would run its agent with nothing to keep what it proposes.
 */
export function controlsOf(job: JobView): { cancel: boolean; restart: boolean; carryOn: boolean; hold: boolean; release: boolean; pause: boolean; resume: boolean; word: boolean; answer: boolean } {
  const takenUpHere = job.afterRestart === undefined && !(job.attach?.some((a) => a.startsWith("build:job:")) ?? false);
  return {
    cancel: cancellable(job),
    restart: takenUpHere && (job.state === "failed" || job.state === "cancelled" || job.state === "interrupted"),
    carryOn: takenUpHere && job.limit !== undefined && (job.state === "failed" || job.state === "done"),
    hold: job.state === "queued",
    release: job.state === "held",
    pause: job.state === "running",
    resume: takenUpHere && (job.state === "interrupted" || job.state === "failed" || job.state === "cancelled"),
    word: job.state === "running" || job.state === "asking",
    answer: job.state === "asking",
  };
}

export interface JobOpenProps {
  chat: string | null;
  /** The job's id: it is read whole. */
  id: string;
  /** The jobs changed (his press, or RPE's word): the job is read again. */
  stamp: number;
  onChanged(job: JobView): void;
  onAgent(definition: string): void;
  onTurn(turn: string): void;
}

/**
 * Whether a batch of the open job's channel (its chat's, or `~jobs` for a job of no chat) says the job changed or its run ended, or lost
 * events that might have: RPE's word of the job, its run's trace record of a change of the job or of the run's end, or events the hub dropped
 * before the batch while the page fell behind (a running job's streamed text can put it behind, and a word of its end among the dropped).
 */
export function jobHeard(events: readonly LiveEvent[], missed: { from: number; to: number } | null, job: string): boolean {
  if (missed !== null) return true;
  return events.some((event) => {
    if (event.kind === "job") return event.data.job.id === job;
    if (event.kind !== "trace") return false;
    const record = readTrace(event.data);
    return record !== null && record.run === job && (record.event.kind === "job" || record.event.kind === "run_ended");
  });
}

/**
 * A job opened by its id, read whole, and again as the jobs change and as its own channel says it changed or its run ended, so that one that
 * ended shows as ended with no press; after his press, shown as RPE answered it until it is read again.
 */
export function JobOpen(props: JobOpenProps) {
  const app = useApp();
  const [heard, setHeard] = useState(0);
  const record = useRead(() => app.client.call("GET /api/v1/jobs/:job/record", { job: props.id }), [props.id, props.stamp, heard]);
  const [pressed, setPressed] = useState<JobView | null>(null);
  useEffect(() => setPressed(null), [record.value]);
  const scope = record.value?.job.scope;
  const channel = scope === undefined ? null : typeof scope.chat === "string" ? scope.chat : LIVE_JOBS;
  useEffect(() => {
    if (channel === null) return;
    return app.client.follow(channel, {
      events: (events, missed) => {
        if (jobHeard(events, missed, props.id)) setHeard((n) => n + 1);
      },
      reset: () => setHeard((n) => n + 1),
      refused: () => undefined,
    });
  }, [channel, props.id]);
  const job = pressed ?? record.value?.job ?? null;
  if (job === null) return <p class="lre-muted rpe-line">{record.problem ?? "Reading the job…"}</p>;
  return <JobShown {...props} stamp={props.stamp + heard} job={job} onChanged={(next) => (setPressed(next), props.onChanged(next))} />;
}

function JobShown(props: Omit<JobOpenProps, "id"> & { job: JobView }) {
  const app = useApp();
  const { job } = props;
  // A job of a chat is worded by that chat's notices; one of no chat by the jobs' own.
  const chat = typeof job.scope.chat === "string" ? job.scope.chat : "~jobs";
  const notices = useNoticeLines(chat);
  const run = useRead(() => app.client.call("GET /api/v1/jobs/:job", { job: job.id }), [job.id, props.stamp, job.state]);
  const model: LiveModel | null = run.value === null ? null : run.value.trace.reduce<LiveModel>((held, record) => applyRecord(held, record), EMPTY_LIVE);
  const running = job.state === "running" || job.state === "asking";
  const now = useNow(running);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [word, setWord] = useState("");
  const can = controlsOf(job);
  const bootstrap = isBootstrapJob(job);
  const press = (what: string, go: () => Promise<JobView | null>, done: string): void => {
    if (busy !== null) return;
    setBusy(what);
    setProblem(null);
    go().then(
      (next) => {
        setBusy(null);
        setSaid(done);
        if (next !== null) props.onChanged(next);
      },
      (error: unknown) => {
        setBusy(null);
        setProblem(errorWords(error));
      },
    );
  };
  const post = (key: "restart" | "hold" | "release" | "pause"): Promise<JobView> => app.client.call(`POST /api/v1/jobs/:job/${key}`, { job: job.id }).then((a) => a.job);
  const resume = (ask: JobResumeAsk): Promise<JobView> => app.client.call("POST /api/v1/jobs/:job/resume", { job: job.id }, { body: ask }).then((a) => a.job);
  const state = JOB_STATE_WORDS[job.state];
  const stopped = stoppedByWords(job);
  // Each time it went on by itself after RPE started again, when, in the notices file's words.
  const resumed = (run.value?.trace ?? []).flatMap((r) => {
    const words = r.event.kind === "resumed" && "run" in r.event ? resumedWords(r.event, notices) : undefined;
    return words === undefined ? [] : [{ at: r.at, words }];
  });
  const windows: AgentWindow[] = (run.value?.windows ?? []).map((w) => ({ agent: w.agent.id, definition: w.agent.definition, connection: "", model: "", held: w.gauge.used, window: w.gauge.window, reserve: w.gauge.reserve, calls: 0, running }));
  const callLimit = job.limits?.calls ?? null;
  return (
    <div class="lre-stack" data-job-open={job.id}>
      <p class="rpe-line">
        <Badge tone={state.tone}>{state.words}</Badge>{" "}
        <Button size="sm" variant="ghost" onClick={() => props.onAgent(job.agent)}>
          {job.agent}
        </Button>{" "}
        <span class="rpe-meta">{chat === "~jobs" ? "no chat" : `chat ${chat}`}</span>
        {job.for === undefined ? null : (
          <span class="rpe-meta" data-job-for={job.for}>
            {` · started for ${job.for}`}
            {job.leave === undefined || job.leave.length === 0 ? "" : `, leaving out ${job.leave.join(", ")}`}
          </span>
        )}
      </p>
      {bootstrap ? <BootstrapBrief job={job} /> : <p class="rpe-line" data-brief>{job.brief}</p>}
      <p class="rpe-meta">
        {`${job.id} · started by ${job.startedBy === "user" ? "you" : `the ${job.startedBy.definition}`} ${when(job.started)}${job.ended === undefined ? "" : `, ended ${when(job.ended)}`} · ${tokenWords(job.usage)}${job.usage.calls > 0 || job.usage.cost !== undefined ? ` · ${usageCostWords(job.usage)}` : ""}`}
        {job.repeats === undefined ? "" : ` · it starts again job ${job.repeats}`}
      </p>
      <p class="rpe-line">
        <CallsLine calls={job.usage.calls} limit={callLimit} running={running} />
      </p>
      {job.limit === undefined ? null : (
        <p class="rpe-line" data-limit>
          {`Ended at its limit on ${limitName(job.limit)}: ${limitCount(job.limit)}.`}
        </p>
      )}
      {stopped === null ? null : (
        <p class="rpe-line" data-stopped-by>
          {stopped}
        </p>
      )}
      {run.value == null ? null : (
        <WaitStatusList
          waiting={run.value.waiting ?? null}
          waits={run.value.waits}
          live={run.value.live == null ? undefined : [run.value.live]}
          tasks={run.value.tasks}
        />
      )}
      {resumed.map((r) => (
        <p key={r.at} class="rpe-line" data-resumed>
          {`${when(r.at)}: ${r.words}`}
        </p>
      ))}
      {job.missing === undefined || job.missing.length === 0 ? null : <p class="rpe-meta">Names it was given that nothing provides: {job.missing.join(", ")}.</p>}
      {job.asks === undefined ? null : (
        <p class="rpe-line" data-asks>
          It asked whether to go on at {num(job.asks.tokens)} tokens.
        </p>
      )}
      {job.report === undefined ? null : <Written text={job.report} />}
      {job.wrote === undefined || job.wrote.length === 0 ? null : (
        <Section id="wrote" title={`What it wrote (${job.wrote.length})`}>
          <ul class="rpe-reports">
            {job.wrote.map((w, i) => (
              <li key={i}>
                {w.tool}
                {w.lane === undefined ? "" : ` (${w.lane})`}: {w.line}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {said === null ? null : (
        <Banner tone="info" icon="check" title="Done">
          <span data-said>{said}</span>
        </Banner>
      )}
      {problem === null ? null : (
        <Banner tone="neg" icon="alert" title="Not done">
          <span data-problem>{problem}</span>
        </Banner>
      )}
      <JobQuestions job={job} stamp={props.stamp} />
      {can.answer && bootstrap && typeof job.scope.chat === "string" ? <BootstrapAsk chat={job.scope.chat} job={job} stamp={props.stamp} onChanged={props.onChanged} /> : null}
      <div class="lre-inline rpe-wrap" data-controls>
        {can.cancel ? (
          <Button size="sm" variant="danger" busy={busy === "cancel"} onClick={() => press("cancel", () => app.client.call("POST /api/v1/jobs/:job/cancel", { job: job.id }).then((a) => a.job), "Cancelled.")}>
            Cancel
          </Button>
        ) : null}
        {can.restart ? (
          <Button size="sm" busy={busy === "restart"} onClick={() => press("restart", () => post("restart"), "Started again with the same task.")}>
            Start again
          </Button>
        ) : null}
        {can.resume ? (
          <Button size="sm" busy={busy === "resume"} onClick={() => press("resume", () => resume({}), "Resumed from its own session.")}>
            Resume
          </Button>
        ) : null}
        {can.hold ? (
          <Button size="sm" variant="ghost" busy={busy === "hold"} onClick={() => press("hold", () => post("hold"), "Held: it waits until you let it go.")}>
            Hold
          </Button>
        ) : null}
        {can.release ? (
          <Button size="sm" busy={busy === "release"} onClick={() => press("release", () => post("release"), "Let go.")}>
            Let it go
          </Button>
        ) : null}
        {can.pause ? (
          <Button size="sm" variant="ghost" busy={busy === "pause"} onClick={() => press("pause", () => post("pause"), "Paused at its next call.")}>
            Pause
          </Button>
        ) : null}
        {can.answer && !bootstrap ? (
          <>
            <Button size="sm" busy={busy === "on"} onClick={() => press("on", () => app.client.call("POST /api/v1/jobs/:job/answer", { job: job.id }, { body: { go: "on" } }).then((a) => a.job), "It goes on.")}>
              Go on
            </Button>
            <Button size="sm" variant="ghost" busy={busy === "end"} onClick={() => press("end", () => app.client.call("POST /api/v1/jobs/:job/answer", { job: job.id }, { body: { go: "end" } }).then((a) => a.job), "It ends with what it has.")}>
              End it
            </Button>
          </>
        ) : null}
      </div>
      {!can.carryOn ? null : (
        <div class="lre-stack" data-carry-on>
          <span class="rpe-caption">Carry it on with more</span>
          <div class="rpe-log-filters">
            {LIMIT_FIELDS.map(([key, label]) => (
              <label key={key} class="lre-field">
                <span class="label">{label}</span>
                <input class="lre-input" inputMode="numeric" value={typed[key] ?? ""} onInput={(e) => setTyped((held) => ({ ...held, [key]: (e.currentTarget as HTMLInputElement).value }))} />
              </label>
            ))}
          </div>
          <div class="lre-inline">
            <Button
              size="sm"
              busy={busy === "continue"}
              onClick={() => {
                const { limits, bad } = limitsOf(typed);
                if (bad.length > 0) return setProblem(`A limit takes a whole number of at least one: ${bad.join(", ")}.`);
                press("continue", () => app.client.call("POST /api/v1/jobs/:job/continue", { job: job.id }, { body: { limits: limits as JobLimitsAsk } }).then((a) => a.job), "It carries on with the limits you gave.");
              }}
            >
              Carry it on
            </Button>
          </div>
        </div>
      )}
      {!can.resume ? null : <JobResumeOn job={job} busy={busy !== null} onResume={(ask, done) => press("resume", () => resume(ask), done)} />}
      {!can.word ? null : (
        <div class="lre-stack" data-word>
          <label class="lre-field">
            <span class="label">A word to its lead, which it gets at its next call as yours</span>
            <textarea class="lre-input" rows={2} value={word} onInput={(e) => setWord((e.currentTarget as HTMLTextAreaElement).value)} />
          </label>
          <div class="lre-inline">
            <Button
              size="sm"
              busy={busy === "word"}
              disabled={word.trim() === ""}
              onClick={() =>
                press("word", () => app.client.call("POST /api/v1/jobs/:job/word", { job: job.id }, { body: { text: word } }).then((a) => { setWord(""); return a.job; }), "Said; it gets it at its next call.")
              }
            >
              Say it
            </Button>
          </div>
        </div>
      )}
      <Section id="work" title="Its work">
        {run.problem === null ? null : <p class="rpe-line">{run.problem}</p>}
        {model === null ? (
          run.problem === null ? <p class="lre-muted rpe-line">Reading its work…</p> : null
        ) : (
          <div class="lre-stack">
            {windows.map((w) => (
              <WindowGauge key={w.agent} w={w} />
            ))}
            {run.value?.usage == null ? null : <p class="rpe-meta">{counted(run.value.usage.total.calls, "call")} in all, {tokenWords(run.value.usage.total)}{run.value.usage.total.calls > 0 || run.value.usage.total.cost !== undefined ? ` · ${usageCostWords(run.value.usage.total)}` : ""}.</p>}
            {model.runs.map((r) => (
              <AgentTree key={r.run} run={r} now={now} notices={notices} />
            ))}
          </div>
        )}
      </Section>
      <Section id="changes" title="What it changed">
        <JobChanges job={job.id} stamp={props.stamp} />
      </Section>
      <Section id="told" title="What it was told">
        <JobTold job={job.id} stamp={props.stamp} />
      </Section>
    </div>
  );
}

/** What a press to go on with a job asks: its first agent's connection, model and effort, a point to go back to, or as it stood. */
type JobResumeAsk = { connection?: string; model?: string; effort?: Effort; from?: number };

/** Resume on another connection, model or effort, or from an earlier point of the job's work (what its tools wrote after it stands). */
function JobResumeOn(props: { job: JobView; busy: boolean; onResume(ask: JobResumeAsk, done: string): void }) {
  const app = useApp();
  const [open, setOpen] = useState<"on" | "points" | null>(null);
  const [on, setOn] = useState({ connection: "", model: "", effort: "" });
  const [loadedModels, setLoadedModels] = useState<readonly ModelPickerModel[]>([]);
  const connections = useRead(open === "on" ? async () => (await app.client.call("GET /api/v1/connections", {})).connections : null, [open]);
  const points = useRead(open === "points" ? () => app.client.call("GET /api/v1/jobs/:job/resumable", { job: props.job.id }) : null, [open, props.job.id]);
  return (
    <div class="lre-stack" data-job-resume>
      <div class="lre-inline">
        <Button size="sm" current={open === "on"} onClick={() => setOpen(open === "on" ? null : "on")}>
          Resume on…
        </Button>
        <Button size="sm" current={open === "points"} onClick={() => setOpen(open === "points" ? null : "points")}>
          From an earlier point…
        </Button>
      </div>
      {open !== "on" ? null : (
        <div class="lre-inline rpe-wrap">
          <label class="lre-field">
            <span class="label">Connection</span>
            <select class="lre-input" value={on.connection} onChange={(e) => setOn({ ...on, connection: (e.currentTarget as HTMLSelectElement).value })}>
              <option value="">as it ran</option>
              {(connections.value ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {c.model === undefined ? "" : ` · ${c.model}`}
                </option>
              ))}
            </select>
          </label>
          <div class="lre-field">
            <span class="label">Model</span>
            <ModelPicker
              client={app.client}
              connection={on.connection || "default"}
              useDefaultWhenEmpty
              value={on.model}
              placeholder="as it ran"
              ariaLabel="Model"
              onModelsLoaded={setLoadedModels}
              onInput={(next) => setOn({ ...on, model: next })}
            />
          </div>
          <label class="lre-field">
            <span class="label">Effort</span>
            <EffortSelect
              value={on.effort}
              emptyLabel="as it ran"
              supported={effortsForModel(loadedModels, on.model)}
              onChange={(next) => setOn({ ...on, effort: next })}
            />
          </label>
          <Button
            size="sm"
            variant="primary"
            busy={props.busy}
            onClick={() => props.onResume({ ...(on.connection !== "" ? { connection: on.connection } : {}), ...(on.model.trim() !== "" ? { model: on.model.trim() } : {}), ...(on.effort !== "" ? { effort: on.effort as Effort } : {}) }, "Resumed from its own session, on what you chose.")}
          >
            Resume
          </Button>
        </div>
      )}
      {open !== "points" ? null : (
        <div class="lre-stack">
          {points.problem !== null ? <p class="rpe-meta">{points.problem}</p> : null}
          {points.value === null ? null : points.value.points.length === 0 ? (
            <p class="rpe-meta">Its work holds no earlier point to go back to.</p>
          ) : (
            <>
              <p class="rpe-meta">{POINT_NOTE}{points.value.whole ? "" : " Its work is rebuilt without its thinking."}</p>
              {points.value.points.toReversed().map((p) => (
                <div key={p.call} class="lre-inline rpe-wrap">
                  <span class="rpe-line">{pointWords(p)}</span>
                  <Button size="sm" busy={props.busy} onClick={() => props.onResume({ from: p.call }, `Resumed from call ${p.call}.`)}>
                    Resume from here
                  </Button>
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
