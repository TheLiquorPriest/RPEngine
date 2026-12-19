// 4.1.1 PLAN §§2B, 4. One story session and one actor selection across
// the gathering. A saved-turn link opens review, never today's controls.
import { useEffect, useRef, useState } from "preact/hooks";
import { useCatalogSnapshot, useConversationRead, useSessionSnapshot } from "rp-harness/ui";
import type { CatalogClient, ReadPlaneSessionClient, SessionSummary } from "rp-harness/client";
import { useApp } from "../../app";
import { useRead } from "../../reading";
import { useCastNames } from "../../rph/actors";
import { replyOf, type RpeClient } from "../../client";
import { useCatalogRevision, useRpeDaemon } from "../../rph/use-rpe-daemon";
import { RphChatDesk } from "../../rph/desk";
import { errorWords } from "../../words";
import { Stage, actorName, Perspectives, audience } from "../../live/stage";
import { Decisions, Outline, Sidecar } from "../../live/outline";
import { CompanyReview, Review } from "../../live/review";

const modes = ["Campfire Stage", "Tabletop", "Outline & Draft", "Sidecar", "Turn Review"] as const;
type Mode = typeof modes[number];

type Selection = { chosen?: string; select(id: string): void };

function Company({ session, catalog, chat, mode, revision, chosen, select }: Selection & {
  session: ReadPlaneSessionClient; catalog: CatalogClient; chat: string; mode: Mode; revision: number;
}) {
  const snapshot = useSessionSnapshot(session);
  const [stage, choose] = useState("");
  const { client } = useApp();
  const names = useCastNames(chat, true);
  const scene = useRead(() => client.call("GET /api/v1/chats/:chat/perceptions", { chat }, { query: { count: 1 } }).then(replyOf),
    [chat, revision]);
  const activity = useRead(() => client.call("GET /api/v1/chats/:chat/activity", { chat }, { query: { limit: 1 } }).then(replyOf),
    [chat, revision]);
  const running = activity.value?.active.find(a => a.what === "turn");
  const recorded = scene.value?.turns.at(-1);
  const turn = running?.turn ?? recorded?.turn;
  const actors = snapshot.actors.filter(a => a.id !== "lead").map(a => ({ ...a, name: actorName(a, names) }));
  const actor = actors.find(a => a.id === (chosen ?? "referee")) ?? (!chosen ? actors[0] : undefined);
  const author = actors.find(a => a.id === "author");
  const director = actors.find(a => a.id === "director");
  const stages = snapshot.rooms.filter(r => r.members.some(id => audience(r, id) === "public"));
  const room = stages.find(r => r.id === stage) ?? stages[0];
  const people = recorded?.people;
  const previous = useRef(revision);
  useEffect(() => {
    const changed = previous.current !== revision;
    previous.current = revision;
    if (!session.isReadOnly) return;
    if (running?.sessionId === snapshot.id) void session.ensureLive().catch(() => undefined);
    else if (changed) void session.refreshRead().then(read => {
      if (read?.activeRun) return session.ensureLive();
    }).catch(() => undefined);
  }, [session, revision, running?.sessionId]);

  if (mode === "Turn Review") return <CompanyReview session={session} names={names} />;
  return <>
    <div class="g-status">{running ? running.state === "working" ? "Running" : running.state === "paused" ? "Paused" : "Waiting"
      : activity.problem ? "Status unavailable" : !activity.value ? "Checking status…" : activity.value.runs[0]?.state === "ended" ? "Settled" : "Idle"}</div>
    {mode !== "Outline & Draft" && <Perspectives actors={actors} room={room} people={people} chosen={actor?.id} select={select} />}
    {(mode === "Tabletop" || mode === "Campfire Stage") && <Decisions {...{ session, snapshot }} />}
    {mode === "Outline & Draft" ? <Outline {...{ session, snapshot, author, chat, turn, revision }} /> :
      !actor ? <p role="status">Waiting for the company.</p> :
      mode === "Sidecar" ? <Sidecar key={actor.id} {...{ actor, session }} /> :
      <Stage key={JSON.stringify([actor.id, actor.conversationId])} {...{ actor, session, catalog, names, chat, revision, director, author,
        stage, choose, turn, people }} table={mode === "Tabletop"} />}
  </>;
}

function Gathering({ catalog, chat, active, mode, revision, chosen, select }: Selection & {
  catalog: CatalogClient; chat: string; active: boolean; mode: Mode; revision?: number;
}) {
  const { client } = useApp();
  const { status } = useCatalogSnapshot(catalog);
  const stories = useCatalogRevision(catalog, "story", chat);
  const [result, set] = useState<{ catalog: CatalogClient; id?: string; user?: string; error?: string; stories?: string }>();
  const current = result?.catalog === catalog ? result : undefined;
  const opened = useConversationRead(catalog, current?.id);
  useEffect(() => {
    if (!active || status !== "live" || current && current.stories === stories && !current.error) return;
    const request = new AbortController();
    const { signal } = request;
    async function find() {
      const user = current?.user ?? (await client.call("GET /api/v1/status/session", {}, { signal })).user;
      const valid = (row: SessionSummary) => row.kind === "story" && !row.archived &&
        row.scope.user === user && row.scope.chat === chat;
      const row = (await catalog!.listSessions({ kind: "story", scope: { user, chat }, archived: false, limit: 1 })).find(valid);
      if (!signal.aborted) set({ catalog, user, id: row?.id, stories });
    }
    void find().catch(error => { if (!signal.aborted) set({ catalog, error: errorWords(error) }); });
    return () => request.abort();
  }, [catalog, client, chat, stories, status, active]);
  const error = current?.error || opened?.error;
  if (error) return <p role="alert">{error}</p>;
  if (!current && status !== "live") return null;
  if (current && !current.id) return <p>The stage opens when this chat starts a story turn.</p>;
  if (!opened?.client || revision === undefined) return <p role="status">Opening the company…</p>;
  return <Company key={current?.id} {...{ session: opened.client, chat, catalog, revision, mode, chosen, select }} />;
}

// Subscribe before reading the projected scene. A gap needs one new slice,
// even if it arrives with a burst of changes to that same scene.
export function useSceneRevision(client: RpeClient, chat: string, active: boolean) {
  const [observed, observe] = useState<string>();
  const [revision, refresh] = useState(0);
  const follow = !!client.visible || active;
  useEffect(() => {
    if (!follow) return;
    let attached = false;
    let interrupted = false;
    let seq = -1;
    let pending: ReturnType<typeof setTimeout> | undefined;
    const changed = () => {
      if (attached && !pending) pending = setTimeout(() => { pending = undefined; refresh(n => n + 1); }, 80);
    };
    const start = (gap: boolean) => {
      const catchUp = interrupted || gap && attached;
      if (gap || interrupted) seq = -1;
      attached = true;
      interrupted = false;
      observe(chat);
      if (catchUp) changed();
    };
    const off = client.follow(chat, {
      retain: true,
      events(events, missed) {
        if (missed) changed();
        for (const event of events) {
          if (event.chat !== chat || event.seq <= seq) continue;
          seq = event.seq;
          if (event.kind === "state" || event.kind === "trace" &&
            ["run_started", "run_ended", "turn_settled"].includes(event.data.event.kind)) changed();
        }
      },
      attached: () => start(false), reset: () => start(true), refused: () => start(true),
      suspended() {
        clearTimeout(pending);
        pending = undefined;
        interrupted = attached || interrupted;
        attached = false;
      },
    });
    return () => { clearTimeout(pending); off(); };
  }, [client, chat, follow]);
  return observed === chat ? revision : undefined;
}

function Live({ chat, turn }: { chat: string; turn?: string }) {
  const { client, go } = useApp();
  const daemon = useRpeDaemon(client);
  const [chosen, select] = useState<string>();
  const [mode, choose] = useState<Mode>(turn ? "Turn Review" : modes[0]);
  const revision = useSceneRevision(client, chat, daemon.active);
  return <>
    <header class="g-head">
      <h1>Live</h1>
      <nav aria-label="Gathering">{modes.map(label => <button key={label} aria-pressed={mode === label}
        onClick={() => choose(label)}>{label}</button>)}</nav>
    </header>
    {daemon.problem && <p role="alert">{daemon.problem} <button onClick={daemon.retry}>Retry</button></p>}
    {daemon.catalog && revision !== undefined && <Gathering active={daemon.active} {...{ chat, mode, revision, chosen, select }} catalog={daemon.catalog} />}
    {mode === "Turn Review" && revision !== undefined && <Review chat={chat} turn={turn} revision={revision} />}
    <footer>{(["turns", "sessions", "jobs"] as const).map(page =>
      <button onClick={() => go({ page, chat })}>{page[0].toUpperCase() + page.slice(1)}</button>)}</footer>
  </>;
}

export function LivePage({ chat, at = [] }: { chat: string | null; at?: readonly string[] }) {
  const { go } = useApp();
  const turn = at[0] === "turn" ? at[1] : undefined;
  return <div class="rpe-page gathering" data-page="live">
    {at[0] === "talk" && at[1] ? <RphChatDesk chat={chat} kindFilter="assistant" mode="assistant" scopeFilter={chat ? "chat" : "none"}
      initialSessionId={at[1]} evidence /> : chat ? <Live key={JSON.stringify([chat, turn])} {...{ chat, turn }} /> :
      <><h1>Live</h1><p>Open a chat to join its company.</p>
        <button onClick={() => go({ page: "jobs", chat: null })}>Global jobs</button></>}
  </div>;
}
