// The builds line on Runtime (plan §4.6): which build RPE runs, which its app file on disk is, and which
// the extension in Lumiverse said it is, in the status's own words; the newest update stage by stage, from
// its arrival through its check and its start to the restart onto it, read again while one goes on, and a
// refused one shown with the build that goes on running; and "Update now", always there: it takes a new
// build that has passed its checks, or says there is none, or why the last one was refused.
//
// And, in the web shell, what this browser signs in with (the session route): the session it holds and when it ends, which the page renews
// while it is open, and the web key, which has no end unless a setting gives it one. The drawer's page token is renewed by the extension as it
// runs out, so its end is nothing the player acts on, and the drawer does not show it.

import { wallTime as when } from "../usage/presentation";
import type { ComponentChildren } from "preact";
import type { BuildsReply, BuildsStatus, RestartState, SessionReply, UpdateStage } from "../../../shared/api";
import { Badge, Banner, Button, Row, Section, type Tone } from "../../../frontend/components";
import type { RpeClient } from "../../client";
import type { Timers } from "../../roads";
import { errorWords } from "../../words";
import { sameIdentity, compareVersions } from "../../../shared/build-identity";
import { buildWords as words } from "./build-words";
import { History, type HistoryReader } from "./history";
import { Identity, pageHeader, pagesDiffer, serverHeader, slots, Waiting } from "./identity";
import { recoveryWords } from "../../recovery-words";
import { SettingName } from "../settings/names";

export interface BuildsShown {
  reply: BuildsReply | null;
  loading: boolean;
  problem: string | null;
  updating: boolean;
  /** What "Update now" answered: where the builds stand after it. */
  updated: BuildsStatus | null;
  updateProblem: string | null;
}

export const NO_BUILDS: BuildsShown = { reply: null, loading: true, problem: null, updating: false, updated: null, updateProblem: null };

export interface BuildsReader extends HistoryReader {
  refresh(): void;
  update(): void;
  stop(): void;
}

/** How the builds are read again while an update goes through its stages: every `every` milliseconds (`pages.jobPollMs`). */
export interface BuildsPoll {
  every: number;
  timers: Pick<Timers, "setTimeout" | "clearTimeout">;
}

/** Whether an update is on its way: a stage under way, or a restart onto it waiting or going. */
export function updating(builds: BuildsStatus): boolean {
  return builds.restart === "waiting" || builds.restart === "restarting" || builds.update?.stages.some((s) => s.state === "going" && s.stage !== "restart") === true;
}

/**
 * Reads the builds, and again every `poll.every` while an update is on its way, so each stage shows as it comes (a read that fails while RPE
 * restarts is tried again until the new build answers); "Update now" posts and shows its answer as the builds now stand.
 */
export function readBuilds(client: Pick<RpeClient, "call"> & Partial<Pick<RpeClient, "onReset">>, onChange: (shown: BuildsShown) => void, poll?: BuildsPoll): BuildsReader {
  let shown = NO_BUILDS;
  let revision = 0;
  let generation = 0;
  let refreshed = false;
  let following: BuildsStatus | undefined;
  let request: AbortController | undefined;
  let alive = true;
  let timer: unknown = null;
  const show = (next: Partial<BuildsShown>): void => {
    if (!alive) return;
    shown = { ...shown, ...next };
    onChange(shown);
  };
  const again = (builds: BuildsStatus | undefined): void => {
    if (!alive || poll === undefined || timer !== null || builds === undefined || !updating(builds)) return;
    timer = poll.timers.setTimeout(() => {
      timer = null;
      read();
    }, poll.every);
  };
  const read = (): void => {
    if (!alive) return;
    if (timer !== null) {
      poll?.timers.clearTimeout(timer);
      timer = null;
    }
    const at = ++revision;
    request?.abort();
    request = new AbortController();
    client.call("GET /api/v1/status/builds", {}, { signal: request.signal }).then(
      (reply) => {
        if (at !== revision) return;
        const answer = shown.updated;
        const latest = reply.builds;
        const unchanged = answer && answer.running === latest.running && answer.disk === latest.disk &&
          answer.broken === latest.broken && answer.restart === latest.restart && answer.words === latest.words;
        show({ reply, loading: false, problem: null, updated: answer && (unchanged || updating(latest)) ? latest : null });
        following = latest;
        again(latest);
      },
      (error: unknown) => {
        if (at !== revision) return;
        show({ loading: false, problem: errorWords(error) });
        again(following);
      },
    );
  };
  // Discard old notes immediately, even if the next read fails. Keep following
  // an active restart until we reach the replacement process.
  const refresh = (): void => {
    refreshed = false;
    show({ reply: null, loading: true, updated: null, problem: null });
    read();
  };
  // Never repeat a command when the client asks for a fresh snapshot.
  const forget = client.onReset?.(() => {
    generation++;
    if (shown.updating) show({ updating: false, updateProblem: words.interrupted });
    refresh();
  });
  read();
  return {
    client,
    refresh,
    stale() {
      if (!alive || refreshed) return;
      refresh();
      refreshed = true;
    },
    update() {
      if (!alive || shown.updating) return;
      const sent = generation;
      revision++;
      request?.abort();
      show({ updating: true, updateProblem: null, updated: null });
      client.call("POST /api/v1/update", {}, { singleAttempt: true }).then(
        (builds) => {
          if (!alive || generation !== sent) return;
          const reread = !shown.reply || shown.reply.builds.identities !== undefined;
          revision++;
          request?.abort();
          show({ updating: false, loading: reread, updated: builds, reply: shown.reply === null ? null : { ...shown.reply, builds } });
          following = builds;
          again(builds);
          if (reread) read();
        },
        (error: unknown) => {
          if (!alive || generation !== sent) return;
          show({ updating: false, updateProblem: errorWords(error) });
          read();
        },
      );
    },
    stop() {
      alive = false;
      revision++;
      request?.abort();
      forget?.();
      if (timer !== null) poll?.timers.clearTimeout(timer);
    },
  };
}

/** Each stage of an update as the page names it. */
const STAGE_WORDS: Readonly<Record<UpdateStage["stage"], string>> = {
  arrived: "Arrived",
  checked: "Its files checked against what was stated for them",
  started: "Started for real on a scratch copy of RPE's data",
  restart: "Restart onto it",
};

/** Where an update stopped, as "Update now" says it. */
const STOPPED_AT: Readonly<Record<UpdateStage["stage"], string>> = { arrived: "its arrival", checked: "its check", started: "its start", restart: "its restart" };

const STATE_WORDS: Readonly<Record<UpdateStage["state"], string>> = { going: "under way", done: "passed", refused: "refused" };
const STATE_TONE: Readonly<Record<UpdateStage["state"], Tone>> = { going: "accent", done: "pos", refused: "neg" };

/** What the restart onto a build that has passed its checks waits for, while it waits. */
const RESTART_WORDS: Readonly<Record<RestartState, ComponentChildren>> = {
  none: null,
  waiting: "waits for the turns and jobs running to end",
  restarting: "restarting now",
  off: (
    <>
      waits for Update now: <SettingName settingKey="update.restart" /> is off
    </>
  ),
  "by hand": "RPE was started by hand, so nothing starts it again: stop it and start it again",
};

/** What "Update now" did, in a sentence: the restart onto a new build that has passed its checks, or that it waits for the build still being checked, or that there is none, or why the last one was refused. */
export function updateAnswer(builds: BuildsStatus): string {
  if (builds.broken !== null) {
    const at = builds.update?.stages.find((s) => s.state === "refused")?.stage;
    return `There is no new build to take: the last one was refused${at === undefined ? "" : ` at ${STOPPED_AT[at]}`} (${builds.broken}). RPE runs build ${builds.running}, as it did.`;
  }
  // A press made while a new build is still arriving is remembered: RPE's own words say it will restart when the build is ready.
  if (builds.restart === "waiting" || (builds.disk !== null && builds.disk !== builds.running)) return builds.words;
  return `There is no new build that has passed its checks: RPE runs build ${builds.running}.`;
}

/** The newest update, stage by stage, and, where it was refused, that the running build stays as it was. */
export function UpdateStages(props: { builds: BuildsStatus }) {
  const { update, running, restart } = props.builds;
  if (update === null) return null;
  const refused = update.stages.some((s) => s.state === "refused");
  return (
    <div class="lre-stack" data-update="stages">
      <p class="rpe-line">{update.build === null ? "The newest update" : <>The update to build <code>{update.build}</code></>}</p>
      {update.stages.map((s) => {
        const waits = s.stage === "restart" && s.state === "going" ? RESTART_WORDS[restart] : null;
        return (
          <div key={s.stage} data-stage={s.stage} data-state={s.state}>
            <Row k={STAGE_WORDS[s.stage]} v={<Badge tone={STATE_TONE[s.state]}>{waits ?? STATE_WORDS[s.state]}</Badge>} sub={s.why === null ? `since ${when(s.at)}` : `${when(s.at)}: ${s.why}`} />
          </div>
        );
      })}
      {refused ? (
        <p class="rpe-line" data-update="kept">
          The refused file changed nothing: RPE goes on running build <code>{running}</code>.
        </p>
      ) : null}
    </div>
  );
}

export function SkewLine(props: { shown: BuildsShown; build: string | undefined }) {
  const builds = props.shown.reply?.builds;
  const pages = pageHeader(props.build);
  if (!builds || !pagesDiffer(pages, serverHeader(builds))) return null;
  return (
    <Banner tone="warn" icon="alert" title={words.skew}>
      <div data-skew={`${builds.running} ${pages.id}`}>
        <Identity title={words.pages} header={pages} />
        <p class="rpe-line">{words.skewHint}</p>
      </div>
    </Banner>
  );
}

function Releases(props: { builds: BuildsStatus; reader?: HistoryReader; build?: string }) {
  const { builds, reader } = props;
  const { running, disk, extension, waiting } = slots(builds);
  const pages = pageHeader(props.build);
  const matches = (header: typeof disk) => sameIdentity(header, running) ? words.same :
    sameIdentity(header, waiting) ? words.ready : undefined;
  return (
    <>
      {builds.identities !== undefined && <Identity title={words.server} header={running} />}
      {!pagesDiffer(pages, running) && <Identity title={words.pages} header={pages} matches={sameIdentity(pages, running) ? words.same : undefined} />}
      {builds.identities === undefined ? <p class="rpe-meta">{words.legacy}</p> : (
        <div class="rpe-build-copies">
          <Identity title={words.disk} header={disk} matches={matches(disk)} />
          <Identity title={words.extension} header={extension} matches={matches(extension)} />
        </div>
      )}
      {reader && running.state === "verified" ? <History key={running.key} {...reader} slot={running} /> :
        builds.identities !== undefined && <p class="rpe-meta">{words.unavailable}</p>}
      <UpdateStages builds={builds} />
      <Waiting running={running} waiting={waiting} />
      {reader && waiting.state === "verified" && running.state === "verified" && compareVersions(waiting.identity, running.identity) === 1 &&
        <History key={running.key + waiting.key} {...reader} slot={waiting} after={running.identity} />}
    </>
  );
}

export function BuildsView(props: { shown: BuildsShown; onUpdate(): void; reader?: BuildsReader | null; build?: string }) {
  const { shown, reader } = props;
  const builds = shown.reply?.builds ?? null;
  return (
    <Section id="builds" title="Builds" aside={reader && <Button icon="refresh" onClick={reader.refresh} busy={shown.loading}>{words.refresh}</Button>}>
      {shown.problem === null ? null : (
        <Banner tone="neg" icon="alert" title="The builds could not be read">
          <span>{shown.problem}</span>
          {shown.reply && <p class="rpe-line">{words.stale}</p>}
          <p class="rpe-line">{recoveryWords.web}</p>
        </Banner>
      )}
      {shown.updateProblem === null ? null : (
        <Banner tone="neg" icon="alert" title="Update unconfirmed">
          <span>{shown.updateProblem}</span>
          {reader && <p class="rpe-line">{recoveryWords.web}</p>}
        </Banner>
      )}
      {shown.updated === null ? null : (
        <Banner tone="info" icon="refresh" title="Update now">
          <span>{updateAnswer(shown.updated)}</span>
        </Banner>
      )}
      {shown.reply === null || builds === null ? (
        shown.loading ? (
          <p class="lre-muted rpe-line">Reading the builds…</p>
        ) : null
      ) : (
        <>
          {shown.updated === null ? <p class="rpe-line">{builds.words}</p> : null}
          <Row k="RPE runs" v={<code>{builds.running}</code>} sub={`since ${when(shown.reply.started)}`} />
          {(shown.problem || !builds.identities || builds.disk === null) &&
            <Row k="Its app file on disk" v={builds.disk === null ? (builds.broken ?? "gives no build") : <code>{builds.disk}</code>} />}
          {(shown.problem || !builds.identities || builds.extension === null) &&
            <Row k="The extension in Lumiverse" v={builds.extension === null ? "has not said yet" : <code>{builds.extension}</code>} />}
          {shown.problem || shown.loading ? <UpdateStages builds={builds} /> :
            <Releases key={shown.reply.started} builds={builds} reader={reader ?? undefined} build={props.build} />}
        </>
      )}
      <p class="rpe-line">{words.impact}</p>
      <Button variant="primary" busy={shown.updating} onClick={props.onUpdate}>Update now</Button>
    </Section>
  );
}

/** Reads what the page holds to sign in with, once: `onSession` hears it. A refused read leaves the lines out: a key RPE no longer takes signs the web shell out on its own. The returned function lets the answer go. */
export function readSession(client: Pick<RpeClient, "call">, onSession: (session: SessionReply) => void): () => void {
  let alive = true;
  client.call("GET /api/v1/status/session", {}).then(
    (session) => {
      if (alive) onSession(session);
    },
    () => undefined,
  );
  return () => {
    alive = false;
  };
}

/**
 * What this browser signs in with, each said as what it is: the session it holds (it ends, and is renewed while the page is open; when it has
 * ended you sign in again), and the web key (which has no end unless a setting gives it one). Nothing before the route has answered.
 */
export function SessionLine(props: { session: SessionReply | null; names: { session: string; webKey: string } }) {
  const { session, names } = props;
  if (session === null) return null;
  return (
    <>
      <p class="rpe-line" data-session="session">
        {session.holds === "web key" ? "This browser holds the web key itself." : null}
        {session.holds === "session" && session.ends !== null ? <>This browser holds a session, which ends on {when(session.ends)}. It is renewed while this page is open; once it has ended you sign in again with the web key or your Lumiverse account. </> : null}
        {session.holds === "session" ? (
          <>
            How long a session holds is "{names.session}" on the Settings page.
          </>
        ) : null}
      </p>
      {session.webKey === null ? null : session.webKey.ends === null ? (
        <p class="rpe-line" data-session="key">
          The web key has no end: it holds until you make a new one with <code>rpe key web</code> on the machine RPE runs on. How long it holds is "{names.webKey}" on the Settings page.
        </p>
      ) : (
        <p class="rpe-line" data-session="key">
          The web key ends on {when(session.webKey.ends)}. Make a new one with <code>rpe key web</code> on the machine RPE runs on before then.
        </p>
      )}
    </>
  );
}
