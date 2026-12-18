// 4.1.1 PLAN §§2B, 4. One story session and one actor selection across
// the gathering. A saved-turn link opens review, never today's controls.
import { useEffect, useState } from "preact/hooks";
import { useCatalogSnapshot, useSessionSnapshot } from "rp-harness/ui";
import type { ActorSummary, CatalogClient, SessionClient, SessionSummary } from "rp-harness/client";
import { useApp } from "../../app";
import type { RpeClient } from "../../client";
import { useCatalogRevision, useConversation, useRpeDaemon } from "../../rph/use-rpe-daemon";
import { RphChatDesk } from "../../rph/desk";
import { errorWords } from "../../words";
import { Stage, actorName } from "../../live/stage";
import { Decisions, Outline, Sidecar } from "../../live/outline";
import { CompanyReview, Review } from "../../live/review";

const modes = ["Campfire Stage", "Tabletop", "Outline & Draft", "Sidecar", "Turn Review"] as const;
type Mode = typeof modes[number];

type Selection = { chosen?: string; select(id: string): void };

function Company({ session, chat, mode, direct, revision, chosen, select }: Selection & {
  session: SessionClient; chat: string; mode: Mode; direct: boolean; revision: number;
}) {
  const snapshot = useSessionSnapshot(session);
  const actors = snapshot.actors.filter(actor => actor.id !== "lead");
  const actor = actors.find(a => a.id === (chosen ?? "director")) ?? (!chosen ? actors[0] : undefined);
  const author = actors.find(a => a.id === "author");
  const director = actors.find(a => a.id === "director");
  if (snapshot.status !== "live") return <p role="status">The company is {snapshot.status}.</p>;
  return <>
    {(mode === "Tabletop" || mode === "Campfire Stage") && <Decisions {...{ session, snapshot }} />}
    {mode !== "Outline & Draft" && <div class="g-roster" role="group" aria-label="View as">
      <small>View as</small>
      {actors.map(a => <button key={a.id} aria-pressed={actor === a} onClick={() => select(a.id)}>{actorName(a)}</button>)}
    </div>}
    {mode === "Outline & Draft" ? <Outline session={session} snapshot={snapshot} author={author} /> :
      !actor ? <p role="status">Waiting for the company.</p> :
      <Scene key={JSON.stringify([actor.id, actor.conversationId])} {...{ actor, session, chat, direct, mode, revision }}
        director={director} author={author} />}
  </>;
}

function Scene({ actor, session, chat, direct, mode, revision, director, author }: {
  actor: ActorSummary; session: SessionClient; chat: string; direct: boolean; mode: Mode;
  revision: number; director?: ActorSummary; author?: ActorSummary;
}) {
  if (mode === "Sidecar") return <Sidecar {...{ actor, session, chat, direct }} />;
  return <Stage {...{ actor, session, chat, revision, director, author }} table={mode === "Tabletop"} />;
}

function Gathering({ catalog, chat, direct, mode, revision, chosen, select }: Selection & {
  catalog: CatalogClient; chat: string; direct: boolean; mode: Mode; revision?: number;
}) {
  const { client } = useApp();
  const { status } = useCatalogSnapshot(catalog);
  const stories = useCatalogRevision(catalog, "story", chat);
  const [result, set] = useState<{ catalog: CatalogClient; id?: string; user?: string; error?: string }>();
  const current = result?.catalog === catalog ? result : undefined;
  const opened = useConversation(catalog, current?.id);
  useEffect(() => {
    if (status !== "live") return;
    const request = new AbortController();
    const { signal } = request;
    async function find() {
      const user = current?.user ?? (await client.call("GET /api/v1/status/session", {}, { signal })).user;
      const valid = (row: SessionSummary) => row.kind === "story" && !row.archived &&
        row.scope.user === user && row.scope.chat === chat;
      const row = (await catalog!.listSessions({ kind: "story", scope: { user, chat }, archived: false, limit: 1 })).find(valid);
      if (!signal.aborted) set({ catalog, user, id: row?.id });
    }
    void find().catch(error => { if (!signal.aborted) set({ catalog, error: errorWords(error) }); });
    return () => request.abort();
  }, [catalog, client, chat, stories, status]);
  if (mode === "Turn Review") return opened?.client ? <CompanyReview session={opened.client} /> : null;
  const error = current?.error || opened?.error;
  if (error) return <p role="alert">{error}</p>;
  if (status !== "live") return <p role="status">Company connection · {status}</p>;
  if (current && !current.id) return <p>The stage opens when this chat starts a story turn.</p>;
  if (!opened?.client || revision === undefined) return <p role="status">Opening the company…</p>;
  return <Company key={current?.id} {...{ session: opened.client, chat, direct, revision, mode, chosen, select }} />;
}

// Subscribe before reading the projected scene. A gap needs one new slice,
// even if it arrives with a burst of changes to that same scene.
export function useSceneRevision(client: RpeClient, chat: string, mode: Mode, active: boolean) {
  const [observed, observe] = useState<Mode>();
  const [revision, refresh] = useState(0);
  const projected = mode === "Tabletop" || mode === "Turn Review";
  useEffect(() => {
    if (!projected || !active) { observe(undefined); return; }
    let attached = false;
    let seq = -1;
    let pending: ReturnType<typeof setTimeout> | undefined;
    const changed = () => {
      if (attached && !pending) pending = setTimeout(() => { pending = undefined; refresh(n => n + 1); }, 80);
    };
    const start = () => {
      seq = -1;
      if (attached) changed();
      attached = true;
      observe(mode);
    };
    const off = client.follow(chat, {
      events(events, missed) {
        if (missed) changed();
        for (const event of events) {
          if (event.chat !== chat || event.seq <= seq) continue;
          seq = event.seq;
          if (event.kind === "state" || mode === "Turn Review" && event.kind === "trace" &&
            ["run_started", "run_ended", "turn_settled"].includes(event.data.event.kind)) changed();
        }
      },
      attached: start, reset: start, refused: start,
      suspended() {
        clearTimeout(pending);
        pending = undefined;
        attached = false;
        observe(undefined);
      },
    });
    return () => { clearTimeout(pending); off(); };
  }, [client, chat, mode, active]);
  return !projected || (active && observed === mode) ? revision : undefined;
}

function Live({ chat, turn }: { chat: string; turn?: string }) {
  const { client, go } = useApp();
  const daemon = useRpeDaemon(client);
  const [chosen, select] = useState<string>();
  const [mode, choose] = useState<Mode>(turn ? "Turn Review" : modes[0]);
  const revision = useSceneRevision(client, chat, mode, daemon.active);
  return <>
    <header class="g-head">
      <h1>Live</h1>
      <nav aria-label="Gathering">{modes.map(label => <button key={label} aria-pressed={mode === label}
        onClick={() => choose(label)}>{label}</button>)}</nav>
      <small>{daemon.catalog ? daemon.direct ? "Direct" : "Relay" : "Connecting"}</small>
    </header>
    {daemon.problem && <p role="alert">{daemon.problem} <button onClick={daemon.retry}>Retry</button></p>}
    {daemon.catalog && <Gathering {...{ chat, mode, revision, chosen, select }} direct={daemon.direct} catalog={daemon.catalog} />}
    {mode === "Turn Review" && revision !== undefined && <Review chat={chat} turn={turn} revision={revision} />}
    <footer>{(["turns", "sessions", "jobs"] as const).map(page =>
      <button onClick={() => go({ page, chat })}>{page[0].toUpperCase() + page.slice(1)}</button>)}</footer>
  </>;
}

export function LivePage({ chat, at = [] }: { chat: string | null; at?: readonly string[] }) {
  const { go } = useApp();
  const turn = at[0] === "turn" ? at[1] : undefined;
  return <div class="rpe-page gathering" data-page="live">
    {at[0] === "talk" && at[1] ? <RphChatDesk chat={chat} kindFilter="assistant" scopeFilter={chat ? "chat" : "none"}
      initialSessionId={at[1]} evidence /> : chat ? <Live key={JSON.stringify([chat, turn])} {...{ chat, turn }} /> :
      <><h1>Live</h1><p>Open a chat to join its company.</p>
        <button onClick={() => go({ page: "jobs", chat: null })}>Global jobs</button></>}
  </div>;
}
