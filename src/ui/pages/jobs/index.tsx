// The jobs (plan §13.5) as the pages list them: a chat's on its Turns page, and the user's of every chat
// on Chats. Each job by its row: its agent and the start of what it was asked, how it stands, who started it,
// when, what it spent and the limit it ended at; the way to its page on Jobs, where it is read whole with its
// report; and Cancel while it has not ended. What RPE refuses (no such job) is shown in its words. A chat's
// list reads when the page opens, when the live view says a run of the chat began or ended, and after a
// Cancel; nothing polls.

import type { JobRow } from "../../../shared/api";
import { Badge, Banner, Button, Section } from "../../../frontend/components";
import { useApp } from "../../app";
import { type RpeClient, walk } from "../../client";
import type { PageEntry } from "../../page-entry";
import { useUiSetting } from "../../ui-settings";
import { errorWords, limitCount, limitName, tokenWords, usageCostWords, when } from "../../words";
import { BootstrapMark, briefLine, isBootstrapJob } from "./bootstrap-mark";
import { chatOfJob, JobsPage } from "./page";
import { cancellable, JOB_STATE_WORDS, stoppedByWords } from "./words";

export { cancellable, JOB_STATE_WORDS } from "./words";

/** The jobs as a page holds them: the list read last, what could not be read, the Cancel out, and what RPE answered to the last one. */
export interface JobsShown {
  jobs: JobRow[] | null;
  loading: boolean;
  problem: string | null;
  cancelling: string | null;
  /** The job a Cancel was for, and RPE's refusal in its words (null: it was taken). */
  cancelled: { job: string; refused: string | null } | null;
}

export const NO_JOBS: JobsShown = { jobs: null, loading: true, problem: null, cancelling: null, cancelled: null };

export interface JobsReader {
  refresh(): void;
  cancel(job: string): void;
  stop(): void;
}

/** Reads the jobs of `chat` (null: the user's of every chat); a Cancel posts, shows the job as RPE answers it, and reads again. What comes back once `stop()` is called is let go. */
export function readJobs(client: Pick<RpeClient, "call">, chat: string | null, onChange: (shown: JobsShown) => void): JobsReader {
  let shown = NO_JOBS;
  let alive = true;
  const show = (next: Partial<JobsShown>): void => {
    if (!alive) return;
    shown = { ...shown, ...next };
    onChange(shown);
  };
  const read = (): void => {
    walk(client, "GET /api/v1/jobs", {}, { query: chat === null ? {} : { chat } }).then(
      (jobs) => show({ jobs, loading: false, problem: null }),
      (error: unknown) => show({ loading: false, problem: errorWords(error) }),
    );
  };
  read();
  return {
    refresh: read,
    cancel(job) {
      if (shown.cancelling !== null) return;
      show({ cancelling: job, cancelled: null });
      client.call("POST /api/v1/jobs/:job/cancel", { job }).then(
        (answer) => {
          show({ cancelling: null, cancelled: { job, refused: null }, jobs: shown.jobs?.map((j) => (j.id === answer.job.id ? answer.job : j)) ?? null });
          read();
        },
        (error: unknown) => show({ cancelling: null, cancelled: { job, refused: errorWords(error) } }),
      );
    },
    stop() {
      alive = false;
    },
  };
}

/** A job's brief in a list: its start, cut at the characters the Jobs list shows (`pages.briefChars`). */
export function JobBrief(props: { job: Pick<JobRow, "attach" | "brief"> }) {
  return <p class="rpe-line">{briefLine(props.job, useUiSetting("briefChars"))}</p>;
}

/** The way to a job's page on Jobs, where it is read whole, with its report and what it wrote. */
export function OpenOnJobs(props: { job: Pick<JobRow, "id" | "scope"> }) {
  const app = useApp();
  return (
    <Button size="sm" variant="ghost" onClick={() => app.go({ page: "jobs", chat: chatOfJob(props.job), at: [props.job.id] })}>
      Its page on Jobs
    </Button>
  );
}

function JobItem(props: { job: JobRow; shown: JobsShown; withChat: boolean; onCancel(job: string): void }) {
  const { job, shown } = props;
  const state = JOB_STATE_WORDS[job.state];
  const stopped = stoppedByWords(job);
  const answered = shown.cancelled?.job === job.id ? shown.cancelled : null;
  return (
    <li class="rpe-entry lre-stack" data-job={job.id}>
      <div class="lre-inline rpe-wrap">
        <span class="rpe-strong">{job.agent}</span>
        <Badge tone={state.tone}>{state.words}</Badge>
        {isBootstrapJob(job) ? <BootstrapMark job={job} /> : null}
        {props.withChat ? <span class="rpe-meta">{typeof job.scope.chat === "string" ? `chat ${job.scope.chat}` : "no chat"}</span> : null}
        <OpenOnJobs job={job} />
        {cancellable(job) ? (
          <Button size="sm" variant="ghost" busy={shown.cancelling === job.id} onClick={() => props.onCancel(job.id)}>
            Cancel
          </Button>
        ) : null}
      </div>
      <JobBrief job={job} />
      <span class="rpe-meta">
        {`${job.id} · started by ${job.startedBy === "user" ? "you" : `the ${job.startedBy.definition}`} ${when(job.started)}${job.ended === undefined ? "" : `, ended ${when(job.ended)}`} · ${tokenWords(job.usage)}${job.usage.calls > 0 || job.usage.cost !== undefined ? ` · ${usageCostWords(job.usage)}` : ""}`}
      </span>
      {job.limit === undefined ? null : <span class="rpe-meta">{`Ended at its limit on ${limitName(job.limit)}: ${limitCount(job.limit)}.`}</span>}
      {stopped === null ? null : <span class="rpe-meta">{stopped}</span>}
      {answered === null || answered.refused === null ? null : (
        <Banner tone="neg" icon="alert" title="Not cancelled">
          <span>{answered.refused}</span>
        </Banner>
      )}
    </li>
  );
}

/** The jobs listed, newest started first, each with Cancel while it has not ended; the user's of every chat each say their chat. */
export function JobsView(props: { shown: JobsShown; everyChat: boolean; onCancel(job: string): void }) {
  const { shown } = props;
  return (
    <Section id="jobs" title={props.everyChat ? "Your jobs" : "This chat's jobs"}>
      {shown.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="The jobs could not be read">
          <span>{shown.problem}</span>
        </Banner>
      )}
      {shown.jobs === null ? (
        shown.loading ? (
          <p class="lre-muted rpe-line">Reading the jobs…</p>
        ) : null
      ) : shown.jobs.length === 0 ? (
        <p class="lre-muted rpe-line">{props.everyChat ? "No job of yours." : "No job of this chat."}</p>
      ) : (
        <ul class="rpe-plain lre-stack">
          {shown.jobs.map((job) => (
            <JobItem key={job.id} job={job} shown={shown} withChat={props.everyChat} onCancel={props.onCancel} />
          ))}
        </ul>
      )}
    </Section>
  );
}

export const entry: PageEntry = { id: "jobs", title: "Jobs", icon: "briefcase", shells: ["web", "drawer"], needsChat: false, withChat: true, often: false, order: 40, render: (route) => <JobsPage chat={route.chat ?? null} at={route.at} /> };
