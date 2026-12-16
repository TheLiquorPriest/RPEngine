// What a job of his waits on his word for (the owner's ruling for patch 3.2.1.3.01): in a job he started himself, nobody is at the page
// to be asked in words, so each of the Assistant's tools that destroys or stops holds its call for his word, here. Each question names the
// tool and what it was called with; Go ahead lets the call run, Don't refuses it with the reason he gives, which the agent is told. The
// questions answered or taken down stay listed below, with his answer.

import { useEffect, useState } from "preact/hooks";
import type { JobView } from "../../../shared/api";
import { jobTarget, type JobWatched } from "../../job-watch";
import { isRecord } from "../../../shared/json";
import { type JobControls, type Pending, outcome } from "./actions";
import { commandWords } from "../../board/command-words";
import { useApp } from "../../app";
import { Badge, Banner, Button, Pre, Section } from "../../../frontend/components";
import { useJobRead, useJobRequest } from "./requests";
import { json, when } from "../../words";
import { uuidV4 } from "../../uuid";

export function JobQuestions(props: { controls: JobControls; job: JobView; record: JobWatched;
  unresolved: { current: (Pending & { id: string }) | undefined } }) {
  const app = useApp();
  const [nth, setNth] = useState(0);
  const [reason, setReason] = useState<{ key: string; text: string }>();
  const [busy, setBusy] = useState<string | null>(null);
  const { unresolved, controls, job, record } = props;
  const request = useJobRequest(record.request);
  const [problem, setProblem] = useState<string | null>(null);
  const [recover, setRecover] = useState(!!unresolved.current);
  const current = record.current();
  // On reconnect, settle the old operation before reading the question
  // list. Never reuse a selection from a previous record or request.
  const read = useJobRead(current && !recover ? async signal => {
    const reply = await app.client.call("GET /api/v1/jobs/:job/questions", { job: job.id }, { signal, singleAttempt: true });
    return { job, nth, questions: reply.questions, omitted: "historyOmitted" in reply && reply.historyOmitted === true,
      approval: "approval" in reply ? reply.approval : undefined };
  } : null, [job, nth]);
  const page = current && read.value?.job === job && read.value.nth === nth ? read.value : undefined;
  const [checked, setChecked] = useState(false);
  function check() {
    const prior = unresolved.current;
    if (!prior || busy || !record.current() || controls.signal?.aborted || prior.press.generation !== jobTarget(job)?.generation) return;
    setBusy(prior.id);
    void request(signal => controls.receipt(prior.press.op, signal), reply => {
      setBusy(null);
      setRecover(false);
      if (unresolved.current !== prior) return;
      const state = outcome(prior, "approval", prior.id, reply);
      if (state === "refused" || !state) unresolved.current = undefined;
      setProblem(state);
      if (!state) setChecked(true);
      if (!recover && (!state || state === "refused")) setNth(n => n + 1);
    }, words => {
      setBusy(null);
      setRecover(false);
      setProblem(words);
    });
  }
  useEffect(() => {
    if (recover && current) check();
  }, [recover, current]);
  const questions = page?.questions ?? [];
  const waiting = questions.filter(q => q.state === "waiting");
  if (questions.length === 0 && !unresolved.current && !checked && !problem && !read.problem) return null;
  function approved(id: string) {
    const question = waiting[0];
    if (waiting.length !== 1 || question.id !== id || questions.filter(q => q.id === id).length !== 1) return;
    return controls.approval?.(job, question, page?.approval);
  }
  const choice = waiting.length === 1 ? approved(waiting[0].id) : undefined;
  const key = choice && JSON.stringify([choice.id, choice.call, choice.press]);
  const draft = key && reason?.key === key ? reason.text : "";
  const answer = (id: string, go: boolean): void => {
    if (busy !== null) return;
    if (unresolved.current) return check();
    const selected = approved(id);
    if (!selected) return setProblem("unavailable");
    const pending = { id, press: { ...selected.press, op: uuidV4() } };
    unresolved.current = pending;
    setBusy(id);
    setChecked(false);
    setProblem(null);
    const why = draft.trim();
    const body = { press: pending.press, go, ...(!go && why && { reason: why }) };
    void request<unknown>(signal => app.client.call("POST /api/v1/jobs/:job/questions/:question/answer", { job: job.id, question: id }, { signal, singleAttempt: true, body }),
      said => {
        setBusy(null);
        if (unresolved.current !== pending) return;
        const state = outcome(pending, "approval", id, said);
        if (state === "refused") {
          unresolved.current = undefined;
          setNth(n => n + 1);
        }
        if (state) return setProblem(state);
        if (!isRecord(said) || said.answered !== true || said.state !== "answered") return setProblem("uncertain");
        unresolved.current = undefined;
        setNth((n) => n + 1);
      },
      words => {
        setBusy(null);
        setProblem(words);
      },
    );
  };
  return (
    <Section id="questions" title={waiting.length === 0 ? "What it asked you" : `It waits for your word (${waiting.length})`}>
      {read.problem && <p class="rpe-line" data-problem>{read.problem}</p>}
      {page?.omitted && <p class="rpe-line" role="status" data-history-omitted>What it asked you · {commandWords.unavailable}</p>}
      {checked && <p class="rpe-line" data-receipt>{commandWords.effective}</p>}
      {unresolved.current && <Button size="sm" busy={busy !== null} onClick={check}>{commandWords.receipt}</Button>}
      <ul class="rpe-plain lre-stack">
        {questions.map((q) => (
          <li key={q.id} class="lre-stack" data-question={q.id} data-question-state={q.state}>
            <span class="rpe-line">
              <span class="rpe-meta">{q.agent} · {q.lane} </span><code>{q.tool}</code> <span class="rpe-meta">{`asked ${when(q.asked)}`}</span>{" "}
              {q.state === "waiting" ? <Badge tone="warn">waiting</Badge> : q.state === "taken_down" ? <Badge>taken down</Badge> : <Badge tone={q.answer?.go === true ? "pos" : "neg"}>{q.answer?.go === true ? "you said go ahead" : `you said no${q.answer?.reason === undefined ? "" : `: ${q.answer.reason}`}`}</Badge>}
            </span>
            <Pre text={json(q.args)} />
            {q.state !== "waiting" ? null : unresolved.current || !key || choice?.id !== q.id ? <span class="rpe-meta">{commandWords.unavailable}</span> : (
              <div class="lre-inline rpe-wrap">
                <Button size="sm" busy={busy === q.id} onClick={() => answer(q.id, true)}>
                  Go ahead
                </Button>
                <input class="lre-input" placeholder="why not, for the agent (optional)" value={draft} onInput={e => setReason({ key, text: e.currentTarget.value })} />
                <Button size="sm" variant="ghost" busy={busy === q.id} onClick={() => answer(q.id, false)}>
                  Don't
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {problem === null ? null : (
        <Banner tone="neg" icon="alert" title="Not answered">
          <span data-problem>{problem}</span>
        </Banner>
      )}
    </Section>
  );
}
