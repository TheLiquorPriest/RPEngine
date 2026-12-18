// 4.1.1 W4. Page the domain inventory and join the visible catalog slice by
// session id. A catalog selection also opens independently of the job record.
import { useEffect, useRef, useState } from "preact/hooks";
import type { JobRow, JobState } from "../../../shared/api";
import { useApp } from "../../app";
import { Badge, Banner, Button, Empty, PageHeader } from "../../../frontend/components";
import { readJobs, NO_JOBS, type JobsReader, type JobsShown } from "./inventory";
import type { JobControls } from "./actions";
import { useUiSetting } from "../../ui-settings";
import { counted, tokenWords, usageCostWords, when } from "../../words";
import { BootstrapPart } from "./bootstrap";
import { BootstrapMark, briefLine, isBootstrapJob } from "./bootstrap-mark";
import type { SessionSummary } from "rp-harness/client";
import { RphChatDesk, sessionPath } from "../../rph/desk";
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
            <span class="lre-listrow-title">{job.agent}</span>
            <span class="lre-listrow-sub">
              {briefLine(job, briefChars)} · {when(job.started)} · {counted(job.usage.calls, "call")} · {tokenWords(job.usage)}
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
  const selected = everyChat ? null : chat;
  useEffect(() => {
    setJobs(NO_JOBS);
    const open = () => readJobs(app.client, selected, setJobs, { limit: perPage, state: state ?? undefined, controls: props.controls });
    if (id) return;
    const off = app.client.follow("~jobs", {
      attached() { reader.current?.stop(); reader.current = open(); },
      suspended() { reader.current?.stop(); reader.current = undefined; },
      events(events, missed) {
        if (missed || events.some(e => e.kind === "job")) {
          reader.current?.refresh();
          setStamp(n => n + 1);
        }
      },
      reset() {
        reader.current?.stop();
        setJobs(NO_JOBS);
        reader.current = open();
      },
      refused(problem) {
        reader.current?.stop();
        reader.current = undefined;
        setJobs({ ...NO_JOBS, problem, loading: false });
      },
    });
    return () => {
      off();
      reader.current?.stop();
      reader.current = undefined;
    };
  }, [app.client, id, selected, perPage, state, props.controls]);
  const listed = listedJobs(jobs.jobs ?? [], selected, state);
  const catalog = useJobRead(state || id ? null : async signal => {
    const path = sessionPath("job", selected, selected ? "chat" : "all", perPage);
    return (await app.client.rawJson<{ sessions: SessionSummary[] }>("GET", path, undefined, signal)).sessions;
  }, [selected, perPage, stamp]);
  const openSession = (row: SessionSummary) => app.go({ page: "jobs", chat: row.scope.chat ?? null, at: [row.id, "session"] });
  const sessions = new Map(catalog.value?.filter(row => !selected || row.scope.chat === selected).map(row => [row.id, row]));
  const known = new Set(listed.flatMap(row => [row.id, row.scope.session]));
  const other = [...sessions.values()].filter(row => !known.has(row.id));
  const go = (to: string | null): void => app.go({ page: "jobs", chat, at: to === null ? [] : [to] });
  const pressed = () => {
    reader.current?.refresh();
    setStamp(n => n + 1);
  };
  return (
    <div class="lre-stack rpe-page" data-page="jobs">
      <PageHeader title="Jobs" subtitle="Every job, with its work and what it spent." {...(id === null ? {} : { onBack: () => go(null), backLabel: "all jobs" })} />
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
          <StartSection key={chat} chat={chat} onStarted={job => go(job.id)} />
          <SwitchesSection key={chat} chat={chat} reload={stamp} onChanged={pressed} />
          <BootstrapPart chat={chat} />
          <div class="lre-inline rpe-wrap">
            {chat === null ? null : (
              <>
                <Button size="sm" variant="ghost" current={!everyChat} onClick={() => setEveryChat(false)}>
                  This chat's
                </Button>
                <Button size="sm" variant="ghost" current={everyChat} onClick={() => setEveryChat(true)}>
                  Every chat's
                </Button>
              </>
            )}
            <label class="lre-field">
              <span class="label">Where it stands</span>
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
          {other.map(row => <Button key={row.id} onClick={() => openSession(row)}>{row.title || row.id}</Button>)}
          {!other.length && !catalog.loading && listed.length === 0 && !jobs.loading && jobs.problem === null ? (
            <Empty icon="briefcase" title="No job">
              <span>No job of yours stands here.</span>
            </Empty>
          ) : (
            <ul class="lre-list" data-jobs>
              {listed.map((job) => (
                <JobLine key={job.id} job={job} withChat={everyChat} onOpen={() => go(job.id)}
                  session={sessions.get(job.scope.session) ?? sessions.get(job.id)} onSession={openSession} />
              ))}
            </ul>
          )}
          {jobs.first ? <Button onClick={jobs.first}>all jobs</Button> : null}
          {jobs.next ? <Button onClick={jobs.next}>More jobs</Button> : null}
        </div>
      )}
    </div>
  );
}
