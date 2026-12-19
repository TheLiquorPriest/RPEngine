// Paged job inventory for Jobs, Chats and Turns.
import type { JobRow } from "../../../shared/api";
import { Badge, Banner, Button, Section } from "../../../frontend/components";
import { useApp } from "../../app";
import type { JobsShown } from "./inventory";
export { type JobsReader, type JobsShown, NO_JOBS, readJobs } from "./inventory";
import type { PageEntry } from "../../page-entry";
import { useUiSetting } from "../../ui-settings";
import { limitCount, limitName, tokenWords, usageCostWords } from "../../words";
import { wallTime as when } from "../usage/presentation";
import { BootstrapMark, briefLine, isBootstrapJob } from "./bootstrap-mark";
import { chatOfJob, JobsPage } from "./page";
import { jobScope, cancellable, JOB_STATE_WORDS, stoppedByWords } from "./words";

export { cancellable, JOB_STATE_WORDS } from "./words";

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
        {props.withChat ? <span class="rpe-meta">{jobScope(job.scope.chat)}</span> : null}
        <OpenOnJobs job={job} />
        {cancellable(job) ? (
          <Button size="sm" variant="ghost" busy={shown.cancelling === job.id} onClick={() => props.onCancel(job.id)}>
            Cancel
          </Button>
        ) : null}
      </div>
      <JobBrief job={job} />
      <span class="rpe-meta">
        {`Started by ${job.startedBy === "user" ? "you" : `the ${job.startedBy.definition}`} ${when(job.started)}${job.ended === undefined ? "" : `, ended ${when(job.ended)}`} · ${tokenWords(job.usage)}${job.usage.calls > 0 || job.usage.cost !== undefined ? ` · ${usageCostWords(job.usage)}` : ""}`}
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
      {shown.first ? <Button onClick={shown.first}>All jobs</Button> : null}
      {shown.next ? <Button onClick={shown.next}>More jobs</Button> : null}
    </Section>
  );
}

export const entry: PageEntry = { id: "jobs", title: "Jobs", icon: "briefcase", shells: ["web", "drawer"], needsChat: false, withChat: true, often: false, order: 40, render: (route) => <JobsPage chat={route.chat ?? null} at={route.at} /> };
