// A job open, what it changed and what it was told (plan §13.5, §14 Jobs): each change it recorded in the order recorded, with who decided it, where
// it came from, whether it applied and what undid it, and Undo for it or Undo all; then the gap checks, consents and rules it was told as it went. A
// press says what it undid, in RPE's own words for what was left. What it changed and its Undo show whether the chat's spoiler gate is open or shut,
// as a thread's rows do: each change by its number, its kind and the tool that made it; what a change set (its value) can hold the story's secrets
// (a hidden fact, a memory's words), so it shows with the gate open, as what the job was told does, which is its working.

import { useState } from "preact/hooks";
import type { JobChange, UndoReply } from "../../../shared/api";
import { Badge, Banner, Button } from "../../../frontend/components";
import { useApp } from "../../app";
import { useRead } from "../../reading";
import { errorWords } from "../../words";
import { valueWords } from "../turns/changes";
import { TurnTold } from "../turns/told";

/** What a press of Undo did, in words: how many changes were recorded to reverse what it took, and what was left, as RPE says it. */
export function undoWords(answer: UndoReply, what: "one" | "all"): string {
  const n = answer.recorded.length;
  const did = n === 0 ? "Nothing was recorded to undo it." : `Undone: ${n} ${n === 1 ? "change was" : "changes were"} recorded to reverse ${what === "one" ? "it" : "what the job recorded"}.`;
  return answer.leftWords.length === 0 ? did : `${did} ${answer.leftWords.join(" ")}`;
}

/** A change as a line: its operation, and with the gate open its value, which can hold the story's secrets. */
export function changeWords(change: JobChange, gateOpen: boolean): string {
  return gateOpen ? `${change.op}: ${valueWords(change.value)}` : change.op;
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

/** One change as its row: its words, by the gate, where it came from, whether it is taken back, and its Undo or why it has none. */
export function ChangeLine(props: { change: JobChange; gateOpen: boolean; busy: string | null; onUndo(change: string): void }) {
  const { change } = props;
  const undone = change.undoneBy.length > 0 || change.undone;
  const made = [`Change ${change.id}`, change.tool === null ? "" : `by its call of ${change.tool}`, change.lane, change.by === null ? "" : `decided by ${change.by}`, change.source === null ? "" : `from ${change.source}`, change.standing === null ? "" : change.standing, change.precision === null ? "" : change.precision].filter((part) => part !== "");
  return (
    <li class="rpe-entry lre-stack" data-job-change={change.id} data-applied={change.applied ? "yes" : "no"}>
      <p class="rpe-line">
        <span class="rpe-strong">{changeWords(change, props.gateOpen)}</span> {change.applied ? <Badge tone="pos">applied</Badge> : <Badge tone="warn">held</Badge>}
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

/**
 * What a job changed, with Undo, whatever the chat's spoiler gate: each change by its number, its kind and the tool that made it, and with the
 * gate open what it set. A note says so with the gate shut.
 */
export function JobChanges(props: { job: string; stamp: number; gateOpen: boolean }) {
  const app = useApp();
  const [nth, setNth] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<{ done: boolean; words: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const changes = useRead(() => app.client.call("GET /api/v1/jobs/:job/changes", { job: props.job }), [props.job, props.stamp, nth]);
  const press = (what: string, go: () => Promise<UndoReply>, kind: "one" | "all"): void => {
    if (busy !== null) return;
    setBusy(what);
    setProblem(null);
    go().then(
      (answer) => {
        setBusy(null);
        setSaid({ done: answer.recorded.length > 0, words: undoWords(answer, kind) });
        setNth((n) => n + 1);
      },
      (error: unknown) => {
        setBusy(null);
        setProblem(errorWords(error));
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
          {props.gateOpen ? null : <p class="lre-muted rpe-line" data-values-gated>What each change set shows with spoilers open: it can hold what your character does not know. What it changed and its Undo do not wait for them.</p>}
          <ul class="rpe-entries">
            {list.map((change) => (
              <ChangeLine key={change.id} change={change} gateOpen={props.gateOpen} busy={busy} onUndo={(id) => press(id, () => app.client.call("POST /api/v1/jobs/:job/changes/:change/undo", { job: props.job, change: id }), "one")} />
            ))}
          </ul>
          {left === 0 ? null : (
            <div class="lre-inline rpe-wrap">
              <Button size="sm" variant="danger" busy={busy === "all"} onClick={() => press("all", () => app.client.call("POST /api/v1/jobs/:job/undo", { job: props.job }), "all")}>
                Undo all
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** The gap checks, consents and rules a job was told as it went: its working, read once the chat's spoiler gate is open. */
export function JobTold(props: { job: string; stamp: number }) {
  const app = useApp();
  const told = useRead(() => app.client.call("GET /api/v1/jobs/:job/told", { job: props.job }), [props.job, props.stamp]);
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
