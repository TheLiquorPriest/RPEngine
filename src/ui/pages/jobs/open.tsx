// Jobs §5.7. The record owns state and spend. Its exact run owns bounded work.
import { useEffect, useRef, useState } from "preact/hooks";
import { type Effort, type JobView } from "../../../shared/api";
import { useApp } from "../../app";
import { Badge, Banner, Button, Section } from "../../../frontend/components";
export { jobHeard } from "../../job-watch";
import { commandWords } from "../../board/command-words";
import { useBoard } from "../../board/data";
import type { BoardItem, BoardProps } from "../../board/model";
import { jobEnded, jobTarget, type JobWatched, watchJob } from "../../job-watch";
import { useWhole } from "../../whole";
import { issueJob, jobControls, type JobControls, jobObservation, jobOutcome, jobReceipt, type JobPress, jobPress, sameJob, type Pending } from "./actions";
import { useJobRead, useJobRequest } from "./requests";
import { Written } from "../../markdown";
import { WaitStatusList, waitOnWords } from "../../wait-view";
import { limitCount, limitName, num, tokenWords, usageCostWords, when } from "../../words";
import { CallsLine } from "../run-usage";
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
  controls?: JobControls;
  chat: string | null;
  /** The job's id: it is read whole. */
  id: string;
  /** The jobs changed (his press, or RPE's word): the job is read again. */
  stamp: number;
  onChanged(job: JobView): void;
  onAgent(definition: string): void;
  onTurn(turn: string): void;
}

export function JobOpen(props: JobOpenProps) {
  const { client } = useApp();
  const [shown, setShown] = useState<JobWatched>();
  const [word, setWord] = useState("");
  const unresolved = useRef<JobPress | undefined>(undefined);
  const approval = useRef<(Pending & { id: string }) | undefined>(undefined);
  const owner = props.controls?.signal;
  const watch = useRef<ReturnType<typeof watchJob> | undefined>(undefined);
  const stamp = useRef(props.stamp);
  useEffect(() => {
    function clear() {
      unresolved.current = approval.current = undefined;
      setWord("");
    }
    clear();
    setShown(undefined);
    if (owner?.aborted) return;
    const stop = watchJob(client, { id: props.id }, next => {
      if (next.lifetime.aborted || next.job && !next.observation && !jobEnded(next.job.state) && next.current()) clear();
      setShown(next);
    });
    const revoke = () => {
      stop();
      clear();
      setShown(undefined);
    };
    owner?.addEventListener("abort", revoke, { once: true });
    watch.current = stop;
    return () => {
      owner?.removeEventListener("abort", revoke);
      stop();
      watch.current = undefined;
    };
  }, [client, props.id, props.chat, owner]);
  useEffect(() => {
    if (stamp.current !== props.stamp) void watch.current?.refresh();
    stamp.current = props.stamp;
  }, [props.stamp]);
  const job = shown?.job;
  if (owner?.aborted) return <p class="rpe-line">{commandWords.unavailable}</p>;
  if (!job || job.id !== props.id) return <p class="lre-muted rpe-line">{shown?.problem ?? "Reading the job…"}</p>;
  const next = {
    ...props, word, setWord, unresolved, approval, job, record: shown, problem: shown.problem ?? shown.error,
    controls: jobControls(client, job, shown.observation, shown.current, props.controls),
    refresh: () => void watch.current?.refresh(),
    onChanged(view: JobView) {
      props.onChanged(view);
      void watch.current?.refresh();
    },
  };
  const target = jobTarget(job);
  const key = JSON.stringify([job.id, job.scope, target?.generation, shown.connection]);
  return target?.run ? <JobRun key={key} {...next} generation={target.generation} /> : <JobShown key={key} {...next} />;
}

type Shown = JobOpenProps & {
  refresh(): void;
  record: JobWatched;
  controls: JobControls;
  approval: { current: (Pending & { id: string }) | undefined };
  job: JobView;
  problem: string | null;
  word: string;
  setWord(next: string | ((word: string) => string)): void;
  unresolved: { current: JobPress | undefined };
};

function JobRun(props: Shown & { generation: string }) {
  const { job, generation } = props;
  const run = useBoard({ chat: job.scope.chat ?? null, target: { run: job.id, scope: job.scope, generation } });
  return <JobShown {...props} run={run} />;
}

function WorkRow({ row, run }: { row: BoardItem; run: BoardProps }) {
  const [open, setOpen] = useState(false);
  const detail = useWhole(run.whole, row, open);
  return <details onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{when(row.at)} · {row.agent?.definition} {row.gist ?? row.kind}</summary>
    {open ? <pre>{detail.text ?? detail.problem ?? "Reading its work…"}</pre> : null}
    {detail.more ? <Button onClick={detail.next}>More</Button> : null}
  </details>;
}

function JobShown(props: Shown & { run?: BoardProps }) {
  const app = useApp();
  const { job, run, controls } = props;
  const chat = job.scope.chat ?? "~jobs";
  const running = job.state === "running" || job.state === "asking";
  const head = run?.board.heads.find(h => h.what === "job");
  const ready = run && !run.problem && !run.stale && !run.board.gaps.length && !props.problem ? head : undefined;
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => setSaid(null), [jobTarget(job)?.generation]);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const { word, setWord, unresolved } = props;
  const can = controlsOf(job);
  const bootstrap = isBootstrapJob(job);
  const request = useJobRequest(props.record.request);
  const [checked, setChecked] = useState(false);
  const current = useRef(job);
  current.current = job;
  function press(what: string, go: (signal: AbortSignal) => Promise<JobView>, done: string) {
    if (busy !== null) return;
    setBusy(what);
    setProblem(null);
    setSaid(null);
    void request(go, next => {
      setBusy(null);
      if (!sameJob(current.current, job) || jobTarget(current.current)?.generation !== jobTarget(job)?.generation
        || (what === "restart" ? !next || next.id === job.id || next.repeats !== job.id || next.agent !== job.agent
          || next.scope.user !== job.scope.user || next.scope.chat !== job.scope.chat : !sameJob(job, next))) {
        setProblem("stale");
        return;
      }
      setSaid(done);
      props.onChanged(next);
    }, words => {
      setBusy(null);
      setProblem(words);
    });
  }
  function check(pending: JobPress) {
    if (busy || !props.record.current() || controls.signal?.aborted || unresolved.current !== pending
      || !sameJob(job, pending.job) || jobTarget(job)?.generation !== pending.press.generation) return;
    setBusy("receipt");
    void request(signal => controls.receipt(pending.press.op, signal), answer => {
      setBusy(null);
      const state = jobReceipt(pending, answer);
      if (!state || state === "refused") unresolved.current = undefined;
      setProblem(state);
      // This verifies the receipt only. Refresh the selected record and
      // leave the draft alone without the original delivery result.
      if (!state) {
        setChecked(true);
        props.refresh();
      }
    }, words => {
      setBusy(null);
      setProblem(words);
    });
  }
  const reconnect = useRef(unresolved.current);
  useEffect(() => {
    if (!reconnect.current || !props.record.current()) return;
    check(reconnect.current);
    reconnect.current = undefined;
  }, [props.record]);
  function control(action: JobPress["action"], done: string, askAt?: number) {
    if (busy !== null) return;
    if (unresolved.current) return check(unresolved.current);
    const pending = jobPress(job, action, jobObservation(job, ready, action, controls));
    setChecked(false);
    setSaid(null);
    if (!pending) return setProblem("unavailable");
    unresolved.current = pending;
    setBusy(action);
    setProblem(null);
    void request(signal => issueJob(app.client, pending, word, signal, controls, askAt), result => {
      setBusy(null);
      if (unresolved.current !== pending || !sameJob(current.current, job)
        || jobTarget(current.current)?.generation !== pending.press.generation) return setProblem("stale");
      const state = jobOutcome(pending, result);
      if (!state || state === "refused") unresolved.current = undefined;
      if (state) return setProblem(state);
      if (action === "word") setWord(draft => draft === word ? "" : draft);
      setSaid(done);
      props.onChanged(job);
    }, words => {
      setBusy(null);
      setProblem(words);
    });
  }
  const resume = (body: JobResumeAsk) => async (signal: AbortSignal) =>
    (await app.client.call("POST /api/v1/jobs/:job/resume", { job: job.id }, { signal, singleAttempt: true, body })).job;
  const state = JOB_STATE_WORDS[job.state];
  const stopped = stoppedByWords(job);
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
      {props.problem ? <p class="rpe-line" data-problem>{props.problem}</p> : null}
      <WaitStatusList waiting={head?.waiting} parked={head?.state === "parked"} />
      {head?.waits?.map(({ id, reason }) => reason.on === "held" || reason.on === "carry" || reason.on === "join" || reason.on === "player"
        ? null : <p key={id} class="rpe-line">{waitOnWords(reason)}</p>)}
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
      {checked && <p class="rpe-line" data-receipt>{commandWords.effective}</p>}
      {unresolved.current && <Button size="sm" busy={busy === "receipt"} onClick={() => {
        if (unresolved.current) check(unresolved.current);
      }}>{commandWords.receipt}</Button>}
      <JobQuestions job={job} stamp={props.stamp + job.usage.calls} controls={controls}
        lifetime={props.record.request} unresolved={props.approval} />
      {can.answer && bootstrap && typeof job.scope.chat === "string" ? <BootstrapAsk key={jobTarget(job)?.rev} chat={job.scope.chat} job={job} stamp={props.stamp} busy={busy !== null} onAnswer={(go, at) => control(go, go === "on" ? "It goes on." : "It ends with what it has.", at)} /> : null}
      <div class="lre-inline rpe-wrap" data-controls>
        {can.cancel ? (
          <Button size="sm" variant="danger" busy={busy === "cancel"} onClick={() => control("cancel", "Cancelled.")}>
            Cancel
          </Button>
        ) : null}
        {can.restart ? (
          <Button size="sm" busy={busy === "restart"} onClick={() => press("restart", async signal => (await app.client.call("POST /api/v1/jobs/:job/restart", { job: job.id }, { signal, singleAttempt: true })).job, "Started again with the same task.")}>
            Start again
          </Button>
        ) : null}
        {can.resume ? (
          <Button size="sm" busy={busy === "resume"} onClick={() => press("resume", resume({}), "Resumed from its own session.")}>
            Resume
          </Button>
        ) : null}
        {can.hold ? (
          <Button size="sm" variant="ghost" busy={busy === "hold"} onClick={() => control("hold", "Held: it waits until you let it go.")}>
            Hold
          </Button>
        ) : null}
        {can.release ? (
          <Button size="sm" busy={busy === "release"} onClick={() => control("release", "Let go.")}>
            Let it go
          </Button>
        ) : null}
        {can.pause ? (
          <Button size="sm" variant="ghost" busy={busy === "pause"} onClick={() => control("pause", "Paused at its next call.")}>
            Pause
          </Button>
        ) : null}
        {can.answer && !bootstrap ? (
          <>
            <Button size="sm" busy={busy === "on"} onClick={() => control("on", "It goes on.")}>
              Go on
            </Button>
            <Button size="sm" variant="ghost" busy={busy === "end"} onClick={() => control("end", "It ends with what it has.")}>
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
                press("continue", signal => app.client.call("POST /api/v1/jobs/:job/continue", { job: job.id }, { signal, singleAttempt: true, body: { limits } }).then((a) => a.job), "It carries on with the limits you gave.");
              }}
            >
              Carry it on
            </Button>
          </div>
        </div>
      )}
      {!can.resume ? null : <JobResumeOn key={jobTarget(job)?.generation} job={job} busy={busy !== null} onResume={(ask, done) => press("resume", resume(ask), done)} />}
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
                control("word", "Said; it gets it at its next call.")
              }
            >
              Say it
            </Button>
          </div>
        </div>
      )}
      <Section id="work" title="Its work">
        {run?.problem ? <p class="rpe-line">{run.problem}</p> : null}
        {run?.loading ? <p class="lre-muted rpe-line">Reading its work…</p> : null}
        {!run || !head && !run.loading && !run.problem ? <p class="rpe-line">unavailable</p> : null}
        {run?.board.gaps.map((gap, i) => <p key={i} class="rpe-line">{gap.reason}</p>)}
        {run?.board.rows.map(row => row.head === head ? <WorkRow key={row.id} row={row} run={run} /> : null)}
        {run?.more ? <Button disabled={run.loading} onClick={run.next}>More</Button> : null}
      </Section>
      <Section id="changes" title="What it changed">
        <JobChanges key={JSON.stringify([jobTarget(job)?.generation, job.state])} job={job.id} stamp={props.stamp} />
      </Section>
      <Section id="told" title="What it was told">
        <JobTold key={JSON.stringify([jobTarget(job)?.generation, job.state])} job={job.id} stamp={props.stamp} />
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
  const connections = useJobRead(open === "on" ? async signal => (await app.client.call("GET /api/v1/connections", {}, { signal, singleAttempt: true })).connections : null, [open]);
  const points = useJobRead(open === "points" ? signal => app.client.call("GET /api/v1/jobs/:job/resumable", { job: props.job.id }, { signal, singleAttempt: true }) : null, [open, props.job.id, jobTarget(props.job)?.generation]);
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
