// Runtime (plan §4.4, §4.6, §14): how RPE runs. How it runs and a Restart that waits for what is running; the room an update
// needs on the data folder's disk, read again as an update goes on; its builds, the newest update stage by stage (read again
// while one goes on) and "Update now", and, in the web shell, what this browser signs in with (the session it holds and when
// it ends, and the web key); RPE's own log, a page at a time, narrowed by level, area, chat, turn and job (the
// narrowing is in the address: `runtime/log/job/<id>`); and where the time goes across the latest turns.

import type { ComponentChildren } from "preact";
import { useContext, useEffect, useRef, useState } from "preact/hooks";
import type { BuildsStatus, SessionReply, UpdateRoom } from "../../../shared/api";
import { type Route, useApp } from "../../app";
import { DatabasePanel } from "../storage/database";
import { Banner, PageHeader } from "../../../frontend/components";
import type { PageEntry } from "../../page-entry";
import { useRead } from "../../reading";
import { useUiSetting } from "../../ui-settings";
import { useSettingView } from "../settings/names";
import { bytesWords, errorWords } from "../../words";
import { type BuildsReader, type BuildsShown, BuildsView, NO_BUILDS, readBuilds, readSession, SessionLine, SkewLine } from "./builds";
import { type LogFilter, logAt, logFilterOf, LogView } from "./logs";
import { type FreedShown, NO_RESTART, NOT_FREED, type RestartShown, ServiceView, watchRestart } from "./service";
import { RecoveryOpen } from "../../recovery";
import { TimingsView } from "./timings";

export { NO_BUILDS, readBuilds, readSession } from "./builds";
export { logAt, logFilterOf } from "./logs";

export interface RuntimeViewProps {
  builds: BuildsShown;
  onUpdate(): void;
  reader?: BuildsReader | null;
  /** What this browser signs in with, as the session route says it; null where it is not known (or the page is not the web shell's). */
  session: SessionReply | null;
  /** The Settings page's names for how long a session holds and how long the web key holds, which the lines on what the browser signs in with point to. */
  names: { session: string; webKey: string };
  /** How RPE runs. */
  service?: ComponentChildren;
  database?: ComponentChildren;
  /** The sections the service's routes give after the builds: the log and the timings. */
  children?: ComponentChildren;
  /** The drawer's known build ID, even where a stamp is unavailable. */
  build?: string;
}

export function RuntimeView(props: RuntimeViewProps) {
  return (
    <div class="lre-stack rpe-page" data-page="runtime">
      <PageHeader title="Runtime" subtitle="How RPE runs, and which build." />
      {props.database}
      <SkewLine shown={props.builds} build={props.build} />
      <BuildsView shown={props.builds} build={props.build} onUpdate={props.onUpdate} reader={props.reader} />
      {props.service}
      <SessionLine session={props.session} names={props.names} />
      {props.children}
    </div>
  );
}

/** The room an update needs (one copy of the database with its log) beside what the data folder's disk has free: a warning where it has too little, for its check is refused until there is room. */
export function RoomLine(props: { room: UpdateRoom }) {
  const { needed, free } = props.room;
  const words = `An update needs ${bytesWords(needed)} on the data folder's disk, for one copy of the database with its log; the disk has ${bytesWords(free)} free.`;
  if (free >= needed)
    return (
      <p class="lre-muted rpe-line" data-update-room>
        {words}
      </p>
    );
  return (
    <Banner tone="neg" icon="alert" title="No room for an update">
      <span data-update-room>{words} An update's check is refused until the disk has room for that copy.</span>
    </Banner>
  );
}

function ServicePart(props: { onBack(): void; update: string }) {
  const app = useApp();
  const recovery = useContext(RecoveryOpen);
  // Read again as an update goes on, so the room it needs is said when one waits as well as before.
  const service = useRead(() => app.client.call("GET /api/v1/service", {}), [props.update]);
  const [restart, setRestart] = useState<RestartShown>(NO_RESTART);
  const pollMs = useUiSetting("jobPollMs");
  const watching = useRef<(() => void) | null>(null);
  const timeout = useUiSetting("startMs");
  const mounted = useRef(true);
  useEffect(() => () => {
    mounted.current = false;
    watching.current?.();
  }, []);
  const restartNow = async (): Promise<void> => {
    if (restart.busy || service.value === null) return;
    const { since, unit } = service.value;
    const pressed = app.timers.now();
    setRestart({ busy: true, answer: null, problem: null });
    if (recovery) {
      const allowed = await recovery.ordinary?.(timeout);
      if (!mounted.current) return;
      const { phase } = app.client.state.get();
      if (!allowed || (phase !== "direct" && phase !== "relay")) {
        setRestart(NO_RESTART);
        recovery.open();
        return;
      }
    }
    app.client.call("POST /api/v1/service/restart", {}).then(
      (answer: BuildsStatus) => {
        if (!mounted.current) return;
        const coming = answer.restart === "waiting" || answer.restart === "restarting";
        setRestart({ busy: false, answer, problem: null, ...(coming ? { waiting: true as const } : {}) });
        if (!coming) {
          service.again();
          return;
        }
        // RPE goes down and comes back: the page waits for the process that started after this one, then says which build it runs and how long it took, and reads again what it shows.
        watching.current = watchRestart(app.client, since, pressed, {
          every: pollMs, timers: app.timers, unit,
          stopped() {
            setRestart({ ...NO_RESTART, problem: "The service did not confirm a restart. Check its current state." });
            service.again();
          },
        }, (back) => {
          setRestart((now) => ({ ...now, back }));
          service.again();
          props.onBack();
        });
      },
      (error: unknown) => {
        if (!mounted.current) return;
        setRestart({ busy: false, answer: null, problem: errorWords(error) });
        service.again();
      },
    );
  };
  const [freed, setFreed] = useState<FreedShown>(NOT_FREED);
  const freeNow = (): void => {
    if (freed.busy) return;
    setFreed({ busy: true, answer: null, problem: null });
    app.client.call("POST /api/v1/service/memory/free", {}).then(
      (answer) => {
        setFreed({ busy: false, answer, problem: null });
        service.again();
      },
      (error: unknown) => setFreed({ busy: false, answer: null, problem: errorWords(error) }),
    );
  };
  return (
    <>
      <ServiceView onRecovery={recovery?.open} recoveryOnly={!!recovery && !recovery.ordinary} standalone={app.shell === "web"} how={service.value} problem={service.problem} restart={restart} onRestart={restartNow} freed={freed} onFree={freeNow} />
      {/* An RPE before 3.2.2 says nothing of the room an update needs: the line is left out, and Update works as it did there. */}
      {service.value?.room === undefined ? null : <RoomLine room={service.value.room} />}
    </>
  );
}

function LogPart(props: { route: Route; reload: number }) {
  const app = useApp();
  const { route } = props;
  const perPage = useUiSetting("logLines");
  const filter = logFilterOf(route.at) ?? {};
  const filterKey = JSON.stringify(filter);
  const [asked, setAsked] = useState(perPage);
  useEffect(() => setAsked(perPage), [filterKey, perPage]);
  const log = useRead(() => app.client.call("GET /api/v1/service/log", {}, { query: { ...filter, limit: asked } }), [filterKey, asked, props.reload]);
  const go = (next: LogFilter): void => app.go({ page: "runtime", chat: route.chat ?? null, at: Object.keys(next).length === 0 ? [] : logAt(next) });
  return (
    <LogView
      filter={filter}
      log={log.value}
      asked={asked}
      loading={log.loading}
      problem={log.problem}
      onFilter={go}
      onMore={() => setAsked((n) => n + perPage)}
      onTurn={(logChat, turn) => app.go({ page: "turns", chat: logChat, at: [turn] })}
    />
  );
}

function TimingsPart(props: { chat: string | null }) {
  const app = useApp();
  const [ofChat, setOfChat] = useState(false);
  const { chat } = props;
  const timings = useRead(() => app.client.call("GET /api/v1/service/timings", {}, { query: ofChat && chat !== null ? { chat } : {} }), [ofChat, chat]);
  return <TimingsView timings={timings.value} loading={timings.loading} problem={timings.problem} chat={chat} ofChat={ofChat} onScope={setOfChat} />;
}

export function RuntimePage(props: { route?: Route }) {
  const app = useApp();
  const route = props.route ?? { page: "runtime" };
  const [builds, setBuilds] = useState<BuildsShown>(NO_BUILDS);
  const [reader, setReader] = useState<BuildsReader | null>(null);
  const [session, setSession] = useState<SessionReply | null>(null);
  /** How many times RPE restarted while the page was open and came back: what the page reads again then. */
  const [restarted, setRestarted] = useState(0);
  const names = { session: useSettingView("auth.webSessionMinutes")?.name ?? "the setting", webKey: useSettingView("auth.webKeyDays")?.name ?? "the setting" };
  const pollMs = useUiSetting("jobPollMs");
  useEffect(() => {
    const reading = readBuilds(app.client, setBuilds, { every: pollMs, timers: app.timers });
    setReader(reading);
    const forget = app.shell === "web" ? readSession(app.client, setSession) : () => undefined;
    return () => {
      reading.stop();
      forget();
    };
  }, [restarted]);
  // Where the newest update stands, stage by stage: the service (and the room an update needs) is read again each time it moves.
  const update = JSON.stringify([builds.reply?.started, (builds.updated ?? builds.reply?.builds ?? null)?.update?.stages.map((s) => `${s.stage} ${s.state}`) ?? []]);
  // Keep the upgrade path on the routes the running build can answer.
  const database = builds.reply?.builds.agree === true
    ? <DatabasePanel key={restarted} onBackup={() => app.go({ page: "storage", chat: route.chat ?? null, at: ["backup"] })} />
    : null;
  return (
    <RuntimeView database={database} builds={builds} reader={reader} onUpdate={() => reader?.update()} session={session} names={names} {...(app.build === undefined ? {} : { build: app.build })} service={<ServicePart update={update} onBack={() => setRestarted((n) => n + 1)} />}>
      <LogPart route={route} reload={restarted} />
      <TimingsPart chat={route.chat ?? null} />
    </RuntimeView>
  );
}

export const entry: PageEntry = { id: "runtime", title: "Runtime", icon: "hammer", shells: ["web", "drawer"], needsChat: false, withChat: true, often: false, order: 115, render: (route) => <RuntimePage route={route} /> };
