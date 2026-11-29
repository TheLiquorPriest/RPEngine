// What a job of his waits on his word for (the owner's ruling for patch 3.2.1.3.01): in a job he started himself, nobody is at the page
// to be asked in words, so each of the Assistant's tools that destroys or stops holds its call for his word, here. Each question names the
// tool and what it was called with; Go ahead lets the call run, Don't refuses it with the reason he gives, which the agent is told. The
// questions answered or taken down stay listed below, with his answer.

import { useState } from "preact/hooks";
import type { JobView } from "../../../shared/api";
import { useApp } from "../../app";
import { Badge, Banner, Button, Pre, Section } from "../../../frontend/components";
import { useRead } from "../../reading";
import { errorWords, json, when } from "../../words";

export function JobQuestions(props: { job: JobView; stamp: number }) {
  const app = useApp();
  const [nth, setNth] = useState(0);
  const [reason, setReason] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const read = useRead(() => app.client.call("GET /api/v1/jobs/:job/questions", { job: props.job.id }), [props.job.id, props.stamp, props.job.state, nth]);
  const questions = read.value?.questions ?? [];
  if (questions.length === 0) return null;
  const answer = (id: string, go: boolean): void => {
    if (busy !== null) return;
    setBusy(id);
    setProblem(null);
    const why = (reason[id] ?? "").trim();
    app.client.call("POST /api/v1/jobs/:job/questions/:question/answer", { job: props.job.id, question: id }, { body: go ? { go: true } : { go: false, ...(why === "" ? {} : { reason: why }) } }).then(
      (said) => {
        setBusy(null);
        if (!said.answered) setProblem(said.state === "settled" ? "That question was settled already." : "That question is not there any more.");
        setNth((n) => n + 1);
      },
      (error: unknown) => {
        setBusy(null);
        setProblem(errorWords(error));
      },
    );
  };
  const waiting = questions.filter((q) => q.state === "waiting");
  return (
    <Section id="questions" title={waiting.length === 0 ? "What it asked you" : `It waits for your word (${waiting.length})`}>
      <ul class="rpe-plain lre-stack">
        {questions.map((q) => (
          <li key={q.id} class="lre-stack" data-question={q.id} data-question-state={q.state}>
            <span class="rpe-line">
              <code>{q.tool}</code> <span class="rpe-meta">{`asked ${when(q.asked)}`}</span>{" "}
              {q.state === "waiting" ? <Badge tone="warn">waiting</Badge> : q.state === "taken_down" ? <Badge>taken down</Badge> : <Badge tone={q.answer?.go === true ? "pos" : "neg"}>{q.answer?.go === true ? "you said go ahead" : `you said no${q.answer?.reason === undefined ? "" : `: ${q.answer.reason}`}`}</Badge>}
            </span>
            <Pre text={json(q.args)} />
            {q.state !== "waiting" ? null : (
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
