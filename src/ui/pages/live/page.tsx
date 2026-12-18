// 4.1.1 PLAN §§2B, 4. One story session and one actor selection across
// the gathering. A saved-turn link opens review, never today's controls.
import { useEffect, useState } from "preact/hooks";
import { useCatalogSnapshot, useSessionSnapshot } from "rp-harness/ui";
import type { ActorSummary, CatalogClient, SessionClient, SessionSummary } from "rp-harness/client";
import { useApp } from "../../app";
import { useConversation, useRpeDaemon } from "../../rph/use-rpe-daemon";
import { RphChatDesk } from "../../rph/desk";
import { errorWords } from "../../words";
import { Stage, actorName } from "../../live/stage";
import { Outline, Sidecar } from "../../live/outline";
import { Review } from "../../live/review";
import { onChatChange } from "../../live/chat-refresh";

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
  catalog: CatalogClient; chat: string; direct: boolean; mode: Mode; revision: number;
}) {
  const { client } = useApp();
  const { sessions, status } = useCatalogSnapshot(catalog);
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
      const row = sessions.find(valid) ?? (await client.rawJson<{ sessions: SessionSummary[] }>("GET",
        "/api/v1/rph/sessions?" + new URLSearchParams({ kind: "story", chat, archived: "false", limit: "1" }), undefined, signal)).sessions.find(valid);
      if (!signal.aborted) set({ catalog, user, id: row?.id });
    }
    void find().catch(error => { if (!signal.aborted) set({ catalog, error: errorWords(error) }); });
    return () => request.abort();
  }, [catalog, client, chat, sessions, status]);
  const error = current?.error || opened?.error;
  if (error) return <p role="alert">{error}</p>;
  if (status !== "live") return <p role="status">Company connection · {status}</p>;
  if (current && !current.id) return <p>The stage opens when this chat starts a story turn.</p>;
  if (!opened?.client) return <p role="status">Opening the company…</p>;
  return <Company key={current?.id} {...{ session: opened.client, chat, direct, revision, mode, chosen, select }} />;
}

function Live({ chat, turn }: { chat: string; turn?: string }) {
  const { client, go } = useApp();
  const daemon = useRpeDaemon(client);
  const [chosen, select] = useState<string>();
  const [mode, choose] = useState<Mode>(turn ? "Turn Review" : modes[0]);
  const [revision, refresh] = useState(0);
  useEffect(() => onChatChange(client, chat, () => refresh(n => n + 1)), [client, chat]);
  return <>
    <header class="g-head">
      <h1>Live</h1>
      <nav aria-label="Gathering">{modes.map(label => <button key={label} aria-pressed={mode === label}
        onClick={() => choose(label)}>{label}</button>)}</nav>
      <small>{daemon.catalog ? daemon.direct ? "Direct" : "Relay" : "Connecting"}</small>
    </header>
    {daemon.problem && <p role="alert">{daemon.problem} <button onClick={daemon.retry}>Retry</button></p>}
    {mode === "Turn Review" ? <Review chat={chat} turn={turn} revision={revision} /> :
      daemon.catalog && <Gathering {...{ chat, mode, revision, chosen, select }} direct={daemon.direct} catalog={daemon.catalog} />}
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
