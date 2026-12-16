// What a job of his waits on his word for (the owner's ruling for patch 3.2.1.3.01): in a job he started himself, nobody is at the page
// to be asked in words, so each of the Assistant's tools that destroys or stops holds its call for his word, here. Each question names the
// tool and what it was called with; Go ahead lets the call run, Don't refuses it with the reason he gives, which the agent is told. The
// questions answered or taken down stay listed below, with his answer.

import { useEffect, useState } from "preact/hooks";
import type { JobView } from "../../../shared/api";
import { jobTarget } from "../../job-watch";
import { isRecord } from "../../../shared/json";
import { type JobControls, type Pending, outcome } from "./actions";
import { commandWords } from "../../board/command-words";
import { useApp } from "../../app";
import { Badge, Banner, Button, Pre, Section } from "../../../frontend/components";
import { useJobRead, useJobRequest } from "./requests";
import { json, when } from "../../words";

export function JobQuestions(props: { controls: JobControls; job: JobView; stamp: number; lifetime: AbortSignal;
  unresolved: { current: (Pending & { id: string }) | undefined } }) {
  const app = useApp();
  const [nth, setNth] = useState(0);
  const [reason, setReason] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const request = useJobRequest(props.lifetime);
  const [problem, setProblem] = useState<string | null>(null);
  const read = useJobRead(signal => app.client.call("GET /api/v1/jobs/:job/questions", { job: props.job.id }, { signal, singleAttempt: true }), [props.job.id, props.stamp, props.job.state, nth]);
  const { unresolved, controls, job } = props;
  const [checked, setChecked] = useState(false);
  function check() {
    const prior = unresolved.current;
    if (!prior || busy || controls.signal?.aborted || prior.press.generation !== jobTarget(job)?.generation) return;
    setBusy(prior.id);
    void request(signal => controls.receipt(prior.press.op, signal), reply => {
      setBusy(null);
      const state = outcome(prior, "approval", prior.id, reply);
      if (state === "refused" || !state) unresolved.current = undefined;
      setProblem(state);
      if (!state) {
        setChecked(true);
        setNth(n => n + 1);
      }
    }, words => {
      setBusy(null);
      setProblem(words);
    });
  }
  useEffect(check, []);
  const questions = read.value?.questions ?? [];
  if (read.problem) return <p class="rpe-line" data-problem>{read.problem}</p>;
  if (questions.length === 0 && !unresolved.current && !checked) return null;
  function approved(id: string) {
    const choices = questions.filter(q => q.id === id);
    const question = choices.length === 1 && choices[0].state === "waiting" ? choices[0] : undefined;
    const chosen = question && controls.approval?.(job, question);
    const observed = chosen?.id === id && chosen.call.trim() ? chosen.press : undefined;
    const target = jobTarget(job);
    if (observed && observed.rev.trim() && observed.epoch.trim() && observed.attempt?.trim() && target?.run === job.id
      && observed.generation === target.generation && observed.chat === (job.scope.chat ?? null)
      && observed.turn === job.scope.turn && observed.run === job.id) {
      return chosen;
    }
  }
  const answer = (id: string, go: boolean): void => {
    if (busy !== null) return;
    if (unresolved.current) return check();
    const selected = approved(id);
    if (!selected) return setProblem("unavailable");
    const pending = { id, press: { ...selected.press, op: crypto.randomUUID() } };
    unresolved.current = pending;
    setBusy(id);
    setChecked(false);
    setProblem(null);
    const why = (reason[id] ?? "").trim();
    const body = { press: pending.press, go, ...(!go && why && { reason: why }) };
    void request<unknown>(signal => app.client.call("POST /api/v1/jobs/:job/questions/:question/answer", { job: job.id, question: id }, { signal, singleAttempt: true, body }),
      said => {
        setBusy(null);
        const state = outcome(pending, "approval", id, said);
        if (state === "refused") unresolved.current = undefined;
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
  const waiting = questions.filter((q) => q.state === "waiting");
  return (
    <Section id="questions" title={waiting.length === 0 ? "What it asked you" : `It waits for your word (${waiting.length})`}>
      {checked && <p class="rpe-line" data-receipt>{commandWords.effective}</p>}
      {unresolved.current && <Button size="sm" busy={busy !== null} onClick={check}>{commandWords.receipt}</Button>}
      <ul class="rpe-plain lre-stack">
        {questions.map((q) => (
          <li key={q.id} class="lre-stack" data-question={q.id} data-question-state={q.state}>
            <span class="rpe-line">
              <code>{q.tool}</code> <span class="rpe-meta">{`asked ${when(q.asked)}`}</span>{" "}
              {q.state === "waiting" ? <Badge tone="warn">waiting</Badge> : q.state === "taken_down" ? <Badge>taken down</Badge> : <Badge tone={q.answer?.go === true ? "pos" : "neg"}>{q.answer?.go === true ? "you said go ahead" : `you said no${q.answer?.reason === undefined ? "" : `: ${q.answer.reason}`}`}</Badge>}
            </span>
            <Pre text={json(q.args)} />
            {q.state !== "waiting" ? null : !approved(q.id) ? <span class="rpe-meta">{commandWords.unavailable}</span> : (
              <div class="lre-inline rpe-wrap">
                <Button size="sm" busy={busy === q.id} onClick={() => answer(q.id, true)}>
                  Go ahead
                </Button>
                <input class="lre-input" placeholder="why not, for the agent (optional)" value={reason[q.id] ?? ""} onInput={(e) => setReason((held) => ({ ...held, [q.id]: (e.currentTarget as HTMLInputElement).value }))} />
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
