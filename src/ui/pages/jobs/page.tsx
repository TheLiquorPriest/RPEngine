// 4.1.1 W4. Page the domain inventory and join the visible catalog slice by
// session id. A catalog selection also opens independently of the job record.
import { useEffect, useRef, useState } from "preact/hooks";
import type { JobRow, JobState } from "../../../shared/api";
import { useApp } from "../../app";
import { Badge, Banner, Button, Empty, PageHeader } from "../../../frontend/components";
import { readJobs, NO_JOBS, type JobsReader, type JobsShown } from "./inventory";
import type { JobControls } from "./actions";
import { useUiSetting } from "../../ui-settings";
import { counted, tokenWords, usageCostWords } from "../../words";
import { Skeleton, wallTime } from "../usage/presentation";
import { BootstrapPart } from "./bootstrap";
import { BootstrapMark, jobLabel, jobTitle, isBootstrapJob } from "./bootstrap-mark";
import type { SessionSummary } from "rp-harness/client";
import { RphChatDesk, sessionQuery } from "../../rph/desk";
import { useCatalogRevision, useRpeDaemon } from "../../rph/use-rpe-daemon";
import { useJobRead } from "./requests";
import { JobOpen } from "./open";
import { StartSection } from "./start";
import { SwitchesSection } from "./switches";
import { jobScope, JOB_STATE_WORDS } from "./words";

const STATES = Object.keys(JOB_STATE_WORDS) as JobState[];

/** The chat a job belongs to; null for one of no chat. */
export function chatOfJob(job: Pick<JobRow, "scope">): string | null {
  return typeof job.scope.chat === "string" ? job.scope.chat : null;
}

/** The jobs the page lists: those of the chat when it is asked for (`chat` not null), those in the state when one is chosen. */
export function listedJobs(jobs: readonly JobRow[], chat: string | null, state: JobState | null): JobRow[] {
  return jobs.filter((j) => (chat === null || chatOfJob(j) === chat) && (state === null || j.state === state));
}

function JobLine(props: { job: JobRow; session?: SessionSummary; withChat: boolean; onOpen(): void; onSession(row: SessionSummary): void }) {
  const { job } = props;
  const briefChars = useUiSetting("briefChars");
  const state = JOB_STATE_WORDS[job.state];
  return (
    <li class="lre-listrow">
      <button type="button" class="lre-listrow-hit" onClick={props.onOpen} data-job-line={job.id}>
        <span class="lre-listrow-content">
          <span class="lre-listrow-text">
            <span class="lre-listrow-title" style={{ whiteSpace: "normal", overflowWrap: "anywhere" }}>{jobTitle(job, briefChars)}</span>
            <span class="lre-listrow-sub">
              {counted(job.usage.calls, "call")} · {tokenWords(job.usage)}
              {job.usage.calls > 0 || job.usage.cost !== undefined ? ` · ${usageCostWords(job.usage)}` : ""}
              {props.withChat ? " · " + jobScope(chatOfJob(job)) : ""}
            </span>
          </span>
          <span class="lre-inline">
            {isBootstrapJob(job) ? <BootstrapMark job={job} /> : null}
            <Badge tone={state.tone}>{state.words}</Badge>
          </span>
        </span>
      </button>
      {props.session && <Button size="sm" variant="ghost" onClick={() => props.onSession(props.session!)}>Open in Studio</Button>}
    </li>
  );
}

export function JobsPage(props: { controls?: JobControls; chat: string | null; at: readonly string[] | undefined }) {
  const app = useApp();
  const { chat } = props;
  const perPage = useUiSetting("rowsAtOnce");
  const [stamp, setStamp] = useState(0);
  const [everyChat, setEveryChat] = useState(chat === null);
  const [state, setState] = useState<JobState | null>(null);
  const [jobs, setJobs] = useState<JobsShown>(NO_JOBS);
  const reader = useRef<JobsReader | undefined>(undefined);
  const id = props.at?.[0] ?? null;
  const [starting, setStarting] = useState(false);
  const chats = useJobRead(id ? null : signal => app.client.call("GET /api/v1/chats", {}, { signal, singleAttempt: true }), [id]);
  const selected = everyChat ? null : chat;
  const daemon = useRpeDaemon(app.client);
  const source = id ? undefined : daemon.catalog;
  const revision = useCatalogRevision(source, "job", selected);
  const previous = useRef(revision);
  useEffect(() => {
    setJobs(NO_JOBS);
    if (id) return;
    reader.current = readJobs(app.client, selected, setJobs, { limit: perPage, state: state ?? undefined, controls: props.controls });
    previous.current = revision;
    return () => { reader.current?.stop(); reader.current = undefined; };
  }, [app.client, id, selected, perPage, state, props.controls]);
  useEffect(() => {
    if (previous.current !== revision) reader.current?.refresh();
    previous.current = revision;
  }, [revision]);
  const listed = listedJobs(jobs.jobs ?? [], selected, state);
  const catalog = useJobRead(state || !source ? null : () =>
    source.listSessions(sessionQuery("job", selected, selected ? "chat" : "all", perPage)),
    [source, selected, perPage, stamp, revision, state]);
  const openSession = (row: SessionSummary) => app.go({ page: "jobs", chat: row.scope.chat ?? null, at: [row.id, "session"] });
  const sessions = new Map(catalog.value?.filter(row => !selected || row.scope.chat === selected).map(row => [row.scope.job || row.scope.legacyId || row.id, row]));
  const known = new Set(listed.flatMap(row => [row.id, row.scope.session]));
  const other = [...sessions.values()].filter(row => !known.has(row.scope.job || row.scope.legacyId || row.id));
  const go = (to: string | null): void => app.go({ page: "jobs", chat, at: to === null ? [] : [to] });
  const pressed = () => {
    reader.current?.refresh();
    setStamp(n => n + 1);
  };
  return (
    <div class="lre-stack rpe-page" data-page="jobs">
      {daemon.problem && <p role="alert">{daemon.problem} <button onClick={daemon.retry}>Retry</button></p>}
      <PageHeader title={id ? "Job details" : "Active & Recent Jobs"}
        {...(id ? { onBack: () => go(null), backLabel: "all jobs" } : { actions: <Button size="sm" onClick={() => setStarting(true)}>+ Start a Job</Button> })} />
      {id && props.at?.[1] === "session" ? <RphChatDesk key={id} initialSessionId={id} kindFilter="job" chat={chat}
        scopeFilter={chat ? "chat" : "all"} /> : id ? (
          <div class="lre-stack rpe-open-session">
            <JobOpen
              key={JSON.stringify([chat, id])}
              chat={chat}
              id={id}
              stamp={0}
              controls={props.controls}
              onChanged={pressed}
              onAgent={(definition) => app.go({ page: "agents", chat, at: [definition] })}
              onTurn={(turn) => (chat === null ? undefined : app.go({ page: "turns", chat, at: [turn] }))}
            />
          </div>
      ) : (
        <div class="rpe-files-browser lre-stack">
          <div class="lre-inline rpe-wrap">
            {chat === null ? null : (
              <>
                <Button size="sm" variant="ghost" current={!everyChat} onClick={() => setEveryChat(false)}>
                  This chat
                </Button>
                <Button size="sm" variant="ghost" current={everyChat} onClick={() => setEveryChat(true)}>
                  All chats
                </Button>
              </>
            )}
            <label class="lre-field">
              <span class="label">Status</span>
              <select class="lre-input" value={state ?? ""} onChange={(e) => setState(((e.currentTarget as HTMLSelectElement).value || null) as JobState | null)}>
                <option value="">any</option>
                {STATES.map((s) => (
                  <option key={s} value={s}>
                    {JOB_STATE_WORDS[s].words}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {jobs.problem === null ? null : (
            <Banner tone="neg" icon="alert" title="The jobs could not be read">
              <span>{jobs.problem}</span>
            </Banner>
          )}
          {catalog.problem && <p role="alert">{catalog.problem}</p>}
          {jobs.loading && jobs.jobs === null ? <Skeleton label="Loading jobs" /> : null}
          {!other.length && !catalog.loading && !catalog.problem && listed.length === 0 && !jobs.loading && jobs.problem === null ? (
            <Empty icon="briefcase" title="No jobs here yet">
              <span>Start a job or change the filters to see other work.</span>
            </Empty>
          ) : (
            <ul class="lre-list rpe-plain" data-jobs>
              {listed.map((job) => (
                <JobLine key={job.id} job={job} withChat={everyChat} onOpen={() => go(job.id)}
                  session={sessions.get(job.scope.session) ?? sessions.get(job.id)} onSession={openSession} />
              ))}
            </ul>
          )}
          {other.map(row => (
            <Button key={row.id} onClick={() => openSession(row)}>
              {`Job · ${row.title && row.title !== row.id && row.title !== row.scope.job && row.title !== row.scope.legacyId ? jobLabel(row.title) || "Saved work" : "Saved work"} · ${wallTime(row.updatedAt)}`}
            </Button>
          ))}
          {jobs.first ? <Button onClick={jobs.first}>all jobs</Button> : null}
          {jobs.next ? <Button onClick={jobs.next}>More jobs</Button> : null}
          <SwitchesSection key={chat} chat={chat} reload={stamp} onChanged={pressed} />
          <BootstrapPart chat={chat} chats={chats.value} problem={chats.problem} />
          {starting && <StartSection key={chat} chat={chat} chats={chats.value} problem={chats.problem} onClose={() => setStarting(false)}
            onStarted={job => {
              setStarting(false);
              app.go({ page: "jobs", chat: chatOfJob(job), at: [job.id] });
            }} />}
        </div>
      )}
    </div>
  );
}
