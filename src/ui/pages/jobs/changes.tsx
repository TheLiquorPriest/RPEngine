// A job open, what it changed and what it was told (plan §13.5, §14 Jobs): each change it recorded in the order recorded, with who decided it, where
// it came from, whether it applied and what undid it, and Undo for it or Undo all; then the gap checks, consents and rules it was told as it went. A
// press says what it undid, in RPE's own words for what was left. Each change shows by its number, its kind, the tool that made it and what it
// set, as a thread's rows do.

import { useState } from "preact/hooks";
import type { JobChange, UndoReply } from "../../../shared/api";
import { Badge, Banner, Button } from "../../../frontend/components";
import { useApp } from "../../app";
import { useJobRead, useJobRequest } from "./requests";
import { valueWords } from "../turns/changes";
import { TurnTold } from "../turns/told";

/** What a press of Undo did, in words: how many changes were recorded to reverse what it took, and what was left, as RPE says it. */
export function undoWords(answer: UndoReply, what: "one" | "all"): string {
  const n = answer.recorded.length;
  const did = n === 0 ? "Nothing was recorded to undo it." : `Undone: ${n} ${n === 1 ? "change was" : "changes were"} recorded to reverse ${what === "one" ? "it" : "what the job recorded"}.`;
  return answer.leftWords.length === 0 ? did : `${did} ${answer.leftWords.join(" ")}`;
}

/** A change as a line: its operation and its value. */
export function changeWords(change: JobChange): string {
  return `${change.op}: ${valueWords(change.value)}`;
}

/** Whether Undo is offered for a change: it applied, it is not taken back yet (by its own Undo or with its edit), and an Undo would take something back now. */
export function undoable(change: JobChange): boolean {
  return change.applied && !change.undone && change.undoneBy.length === 0 && change.undo.ops.length > 0;
}

/** Why a change that applied and stands can no longer be undone, in RPE's own words; null for one that can, or that did not apply or was taken back. */
export function stays(change: JobChange): string | null {
  if (!change.applied || change.undone || change.undoneBy.length > 0 || change.undo.ops.length > 0) return null;
  return change.undo.leftWords.length > 0 ? change.undo.leftWords.join(" ") : "An Undo of it would take nothing back.";
}

/** What a change says that an Undo of another change of its edit took back with it: the words a thread's row says it in. */
export const UNDONE_WITH_IT = "Undone already: it was taken back with the rest of its edit.";

/** One change as its row: its words, where it came from, whether it is taken back, and its Undo or why it has none. */
export function ChangeLine(props: { change: JobChange; busy: string | null; onUndo(change: string): void }) {
  const { change } = props;
  const undone = change.undoneBy.length > 0 || change.undone;
  const made = [`Change ${change.id}`, change.tool === null ? "" : `by its call of ${change.tool}`, change.lane, change.by === null ? "" : `decided by ${change.by}`, change.source === null ? "" : `from ${change.source}`, change.standing === null ? "" : change.standing, change.precision === null ? "" : change.precision].filter((part) => part !== "");
  return (
    <li class="rpe-entry lre-stack" data-job-change={change.id} data-applied={change.applied ? "yes" : "no"}>
      <p class="rpe-line">
        <span class="rpe-strong">{changeWords(change)}</span> {change.applied ? <Badge tone="pos">applied</Badge> : <Badge tone="warn">held</Badge>}
        {undone ? <Badge>undone</Badge> : null}
      </p>
      <p class="rpe-meta">
        {made.join(" · ")}
        {!undone ? "" : change.together.length > 0 ? ` · ${UNDONE_WITH_IT}` : " · It has been undone since."}
      </p>
      {change.reports.length === 0 ? null : (
        <ul class="rpe-reports">
          {change.reports.map((r, i) => (
            <li key={i}>{r.code}</li>
          ))}
        </ul>
      )}
      {undoable(change) ? (
        <div class="lre-inline rpe-wrap">
          <Button size="sm" variant="ghost" busy={props.busy === change.id} onClick={() => props.onUndo(change.id)}>
            Undo this
          </Button>
        </div>
      ) : stays(change) === null ? null : (
        <p class="rpe-meta" data-stays>{`It can no longer be undone. ${stays(change)}`}</p>
      )}
    </li>
  );
}

/** What a job changed, with Undo: each change by its number, its kind, the tool that made it and what it set. */
export function JobChanges(props: { job: string; stamp: number }) {
  const app = useApp();
  const [nth, setNth] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<{ done: boolean; words: string } | null>(null);
  const request = useJobRequest();
  const [problem, setProblem] = useState<string | null>(null);
  const changes = useJobRead(async signal => {
    const reply = await app.client.call("GET /api/v1/jobs/:job/changes", { job: props.job }, { signal, singleAttempt: true });
    if (reply.job !== props.job) throw Error("stale");
    return reply;
  }, [props.job, props.stamp, nth]);
  const press = (what: string, go: (signal: AbortSignal) => Promise<UndoReply>, kind: "one" | "all"): void => {
    if (busy !== null) return;
    setBusy(what);
    setProblem(null);
    void request(go,
      (answer) => {
        setBusy(null);
        setSaid({ done: answer.recorded.length > 0, words: undoWords(answer, kind) });
        setNth((n) => n + 1);
      },
      words => {
        setBusy(null);
        setProblem(words);
      },
    );
  };
  const list = changes.value?.changes ?? [];
  const left = list.filter(undoable).length;
  return (
    <div class="lre-stack" data-job-changes>
      {said === null ? null : (
        <Banner tone={said.done ? "info" : "warn"} icon={said.done ? "check" : "alert"} title={said.done ? "Done" : "Nothing was undone"}>
          <span data-said>{said.words}</span>
        </Banner>
      )}
      {problem === null ? null : (
        <Banner tone="neg" icon="alert" title="Not done">
          <span data-problem>{problem}</span>
        </Banner>
      )}
      {changes.problem === null ? null : <p class="rpe-line">{changes.problem}</p>}
      {changes.value === null ? (
        changes.problem === null ? <p class="lre-muted rpe-line">Reading what it changed…</p> : null
      ) : list.length === 0 ? (
        <p class="lre-muted rpe-line">It recorded no changes.</p>
      ) : (
        <>
          <p class="rpe-meta">{`${list.length} ${list.length === 1 ? "change" : "changes"} recorded, ${left} that you can still undo.`}</p>
          <ul class="rpe-entries">
            {list.map((change) => (
              <ChangeLine key={change.id} change={change} busy={busy} onUndo={(id) => press(id, signal => app.client.call("POST /api/v1/jobs/:job/changes/:change/undo", { job: props.job, change: id }, { signal, singleAttempt: true }), "one")} />
            ))}
          </ul>
          {left === 0 ? null : (
            <div class="lre-inline rpe-wrap">
              <Button size="sm" variant="danger" busy={busy === "all"} onClick={() => press("all", signal => app.client.call("POST /api/v1/jobs/:job/undo", { job: props.job }, { signal, singleAttempt: true }), "all")}>
                Undo all
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** The gap checks, consents and rules a job was told as it went: its working. */
export function JobTold(props: { job: string; stamp: number }) {
  const app = useApp();
  const told = useJobRead(async signal => {
    const reply = await app.client.call("GET /api/v1/jobs/:job/told", { job: props.job }, { signal, singleAttempt: true });
    if (reply.job !== props.job) throw Error("stale");
    return reply;
  }, [props.job, props.stamp]);
  const nothingTold = told.value !== null && told.value.told.gapChecks.length + told.value.told.consents.length + told.value.told.rules.length + told.value.told.attachments.length + told.value.told.dropped.length === 0;
  return (
    <div class="lre-stack" data-job-told>
      {told.problem === null ? null : <p class="rpe-line">{told.problem}</p>}
      {told.value === null ? (
        told.problem === null ? <p class="lre-muted rpe-line">Reading what it was told…</p> : null
      ) : nothingTold ? (
        <p class="lre-muted rpe-line">It was told nothing as it went.</p>
      ) : (
        <TurnTold told={told.value.told} />
      )}
    </div>
  );
}
