// Live (plan §14): watch what runs in a chat as it runs. Every run of the chat that is going on is on the
// page at once, each by its own id (a turn, and a job that began beside it): its head (what it is, how it
// stands, what it has spent) and Stop, what went to the chat as it streams, and
// its intent record and the tree of its agents by lane and standing session, each with its model calls,
// tool calls and results, its `todo` list and the rules that fired. Nothing an agent did is left out of
// the tree. Under the runs' heads: the chat's standing sessions, how each stands and the words that wait
// for it, with his presses on each; the shared windows the records changed; and the host's word outside
// any agent's work. With nothing running it shows the last runs, as they ended; the runs it keeps are a
// setting, and one let go is named with a link to its Turn page. A turn whose limit on wall time was held
// for want of a keep-alive line says so in the notices file's words. A job is read whole when the page
// opens, so all it did since it began is there however late the page comes. With no chat open, the page
// watches his jobs of no chat the same way.

import type { ComponentChildren, RefObject } from "preact";
import type { LiveRunsReply, LiveWatchSummary, RunWait, WaitView } from "../../../shared/api";
import { WaitStatusList } from "../../wait-view";
import { JOB_STATE_WORDS } from "../jobs/words";
import { Banner, Button, Empty, PageHeader, Section } from "../../../frontend/components";
import { type Follow } from "../../live-follow";
import { type RunNode, stopOf, type ToldRun } from "../../live-model";
import { type FailureShown, type LetGo } from "../../live-watch";
import { FailureLines } from "./failures";
import { ChatLivePage, NoChatJobsLivePage } from "./ledger-live";
import { OutsideRuns } from "./sessions";
import { type NoticeLines, NO_NOTICES } from "../../notice-words";
import { AgentTree, ReplyBox, RunHead, runTitle, STATUS_WORDS } from "../../trace-view";
import type { PageEntry } from "../../page-entry";
import { Written } from "../../markdown";
import { counted } from "../../words";

/** A Stop pressed on the Live page: the chat and the run (by RPH's own id for it) it was pressed for, and why it did not go through, in RPE's words, once that is known. */
export interface StopPress {
  chat: string | null;
  run: string;
  problem: string | null;
}

export interface LiveViewProps {
  /** The chat watched; null: the jobs of no chat. */
  chat: string | null;
  /** The runs to show, in order: those going on first (`shownRuns`). */
  runs: readonly RunNode[];
  /** The runs the page let go, the one let go first first. */
  letGo: readonly LetGo[];
  /** The handler failures told to this chat that have not been dismissed, oldest first. */
  failures?: readonly FailureShown[];
  /** How many events the hub dropped for this page because it fell behind; 0 when it did not. */
  behind: number;
  loading: boolean;
  problem: string | null;
  now: number;
  /** The Stops pressed on the page: each counts only for its run, in its chat, while that run goes on. */
  stops: readonly StopPress[];
  onStop(run: RunNode): void;
  onDismiss?(seq: number): void;
  onOpenTurn(turn: string): void;
  /** What stands under a running run's head: its controls, its files and sessions. The page's own; a plain draw has none. */
  extras?: (run: RunNode) => ComponentChildren;
  /** The notices file's words, for the records of the tree that are notices (a turn held to under ten minutes for want of a keep-alive line). */
  notices?: NoticeLines;
  /** Keeping a long tree in reach (`useFollowNewest`), and the view's root it moves the page by; a plain draw has neither. */
  follow?: Follow;
  root?: RefObject<HTMLDivElement | null>;
  /** The records of the host's word outside any agent's work: his words between turns, a session opened or closed. */
  outside?: readonly ToldRun[];
  /** What stands under the runs' heads: the chat's standing sessions with his presses on them, and the shared windows. The page's own; a plain draw has none. */
  panels?: ComponentChildren;
  /** Live run waiting, waits, active `watchLive`, and `watchTaskGraph` state read from `GET /api/v1/live/runs`. */
  liveRuns?: LiveRunsReply | null;
}

/** One run: its head and Stop, and what it sent to the chat. */
function RunBlock(props: { chat: string | null; run: RunNode; now: number; stops: readonly StopPress[]; onStop(run: RunNode): void; onOpenTurn(turn: string): void; extras?: (run: RunNode) => ComponentChildren; waiting?: RunWait; waits?: readonly WaitView[]; live?: LiveWatchSummary | null }) {
  const { run } = props;
  const running = run.outcome === null;
  const pressed = props.stops.find((s) => s.chat === props.chat && s.run === run.run);
  const stop = running && pressed !== undefined ? pressed : null;
  const stopping = stop !== null && stop.problem === null;
  const turn = run.turn;
  return (
    <div class="lre-stack" data-run-block={run.run}>
      <Section
        id={`run-${run.run}`}
        title={running ? "Running now" : "Ended"}
        aside={
          <span class="lre-inline">
            {running && stopOf(run) !== null ? (
              <Button variant="danger" size="sm" busy={stopping} onClick={() => props.onStop(run)}>
                {stopping ? "Stopping…" : "Stop"}
              </Button>
            ) : null}
            {turn === null ? null : (
              <Button size="sm" variant="ghost" onClick={() => props.onOpenTurn(turn)}>
                Its page
              </Button>
            )}
          </span>
        }
      >
        {stop?.problem == null ? null : (
          <Banner tone="neg" icon="alert" title="Stop did not go through">
            <span>{stop.problem}</span>
          </Banner>
        )}
        <RunHead run={run} now={props.now} />
        <WaitStatusList waiting={props.waiting ?? null} waits={props.waits} live={props.live == null ? undefined : [props.live]} />
        {props.extras?.(run)}
      </Section>
      <Section id={`reply-${run.run}`} title="What went to the chat">
        <ReplyBox run={run} />
      </Section>
    </div>
  );
}

/** The runs the page let go, each named, with the link to its Turn page where it has one. */
function LetGoList(props: { letGo: readonly LetGo[]; onOpenTurn(turn: string): void }) {
  return (
    <Banner tone="info" icon="info" title="Earlier runs let go from this page">
      <ul class="rpe-reports">
        {[...props.letGo].reverse().map((gone) => {
          const turn = gone.turn;
          return (
            <li key={gone.run} data-let-go={gone.run}>
              {runTitle(gone)}
              {gone.job !== null ? `: ${JOB_STATE_WORDS[gone.job].words}` : gone.status === null ? "" : `: ${STATUS_WORDS[gone.status].words.toLowerCase()}`}{" "}
              {turn === null ? null : (
                <Button size="sm" variant="ghost" onClick={() => props.onOpenTurn(turn)}>
                  Its page
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </Banner>
  );
}

export function LiveView(props: LiveViewProps) {
  const { runs } = props;
  const going = runs.some((run) => run.outcome === null);
  const turns = [...new Set(runs.flatMap((run) => (run.turn === null ? [] : [run.turn])))];
  const follow = props.follow;
  const ofChat = props.chat !== null;
  return (
    <div class="lre-stack rpe-page" data-page="live" ref={props.root} tabIndex={-1}>
      <PageHeader title="Live" subtitle={ofChat ? "Watch what runs in this chat as it runs." : "Watch your jobs of no chat as they run."} />
      {props.problem === null ? null : (
        <Banner tone="neg" icon="alert" title={ofChat ? "Part of this chat could not be read" : "Part of your jobs could not be read"}>
          <span>{props.problem}</span>
        </Banner>
      )}
      <FailureLines failures={props.failures ?? []} onOpenTurn={props.onOpenTurn} onDismiss={(seq) => props.onDismiss?.(seq)} />
      {props.behind === 0 ? null : (
        <Banner
          tone="warn"
          icon="alert"
          title="This view fell behind and was cut off"
          actions={turns.map((turn) => (
            <Button key={turn} onClick={() => props.onOpenTurn(turn)}>
              {turns.length === 1 ? "Open its Turn page" : `Turn page of ${turn}`}
            </Button>
          ))}
        >
          <span>{counted(props.behind, "event")} were not sent to it because it could not keep up. It read what it needed again; {ofChat ? "the Turn page holds" : "each job's page holds"} all of it.</span>
        </Banner>
      )}
      {runs.length === 0 ? (
        <>
          {props.loading ? (
            <p class="lre-muted rpe-line">{ofChat ? "Reading this chat's turns and jobs…" : "Reading your jobs of no chat…"}</p>
          ) : (props.liveRuns?.runs.length ?? 0) === 0 && (props.liveRuns?.waits.length ?? 0) === 0 && (props.liveRuns?.tasks.length ?? 0) === 0 && props.problem === null ? (
            <Empty icon="pulse" title={ofChat ? "No turn has run on RPE in this chat yet" : "None of your jobs of no chat runs now"}>
              <span>When one starts, it shows here as it runs.</span>
            </Empty>
          ) : null}
          {props.liveRuns == null ? null : (
            <WaitStatusList
              waiting={props.liveRuns.runs.find((r) => r.waiting !== undefined)?.waiting ?? null}
              waits={props.liveRuns.waits}
              live={props.liveRuns.live}
              tasks={props.liveRuns.tasks}
            />
          )}
          {props.panels}
          <OutsideRuns outside={props.outside ?? []} notices={props.notices ?? NO_NOTICES} />
        </>
      ) : (
        <>
          {runs.map((run) => {
            const view = props.liveRuns?.runs.find((r) => r.run === run.run);
            const runWaits = props.liveRuns?.waits.filter((w) => w.run === run.run);
            const runLive = props.liveRuns?.live.find((l) => l.run === run.run) ?? null;
            return (
              <RunBlock
                key={run.run}
                chat={props.chat}
                run={run}
                now={props.now}
                stops={props.stops}
                onStop={props.onStop}
                onOpenTurn={props.onOpenTurn}
                extras={props.extras}
                waiting={view?.waiting}
                waits={runWaits}
                live={runLive}
              />
            );
          })}
          {(props.liveRuns?.tasks.length ?? 0) === 0 ? null : <WaitStatusList tasks={props.liveRuns?.tasks} />}
          {props.letGo.length === 0 ? null : <LetGoList letGo={props.letGo} onOpenTurn={props.onOpenTurn} />}
          {props.panels}
          <OutsideRuns outside={props.outside ?? []} notices={props.notices ?? NO_NOTICES} />
          {follow === undefined || !going || !follow.scrollable || follow.atBottom ? null : (
            <div class="lre-spread">
              <span class="rpe-meta">New records are below.</span>
              <Button size="sm" onClick={follow.toNewest}>
                Follow the newest
              </Button>
            </div>
          )}
          {runs.map((run) => (
            <div key={run.run} class="lre-stack" data-run-tree={run.run}>
              {runs.length < 2 ? null : <p class="rpe-caption">{runTitle(run)}</p>}
              {run.intent === null ? null : (
                <Section id={`intent-${run.run}`} title="Intent record">
                  <Written text={run.intent} />
                </Section>
              )}
              <Section id={`agents-${run.run}`} title="The agents">
                <AgentTree run={run} now={props.now} notices={props.notices} />
              </Section>
            </div>
          ))}
          {follow === undefined || !follow.scrollable ? null : (
            <div>
              <Button size="sm" variant="ghost" onClick={() => follow.toFirst("details.rpe-agent")}>
                Back to top
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function LivePage(props: { chat: string | null }) {
  return props.chat === null ? <NoChatJobsLivePage /> : <ChatLivePage chat={props.chat} />;
}

export const entry: PageEntry = { id: "live", title: "Live", icon: "pulse", shells: ["web", "drawer"], needsChat: false, withChat: true, often: true, order: 20, render: (route) => <LivePage chat={route.chat ?? null} /> };
