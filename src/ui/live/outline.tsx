// 4.1.1 PLAN §2B. Author obligations are conversation-specific. W5
// prefixes reply parts with the turn so earlier drafts stay out of today's.
import { useEffect, useState } from "preact/hooks";
import { GateCards, useChildSession } from "rp-harness/ui";
import type { ActorSummary, ArtifactReadView, ArtifactListView, RoomSummary, RphSessionClient, SessionSnapshot } from "rp-harness/client";
import { useApp } from "../app";
import { useRead } from "../reading";
import { replyOf } from "../client";
import { useUiSetting } from "../ui-settings";
import { useDeskTheme } from "../rph/use-rpe-daemon";
import { RphChatDesk } from "../rph/desk";
import { errorWords } from "../words";
import { actorName, pretty } from "./stage";

export function partsOf(room?: RoomSummary, turn?: string | null) {
  if (!room) return [];
  return Object.entries(room.parts).filter(([key]) =>
    !key.includes("/") || (turn && key.startsWith(turn + "/")));
}

export function Draft({ room, title, turn }: { room?: RoomSummary; title: string; turn?: string | null }) {
  const parts = partsOf(room, turn);
  return <section>
    <small>{title}{room && " · Rev " + room.revision}</small>
    {!parts.length && <p>No parts yet.</p>}
    {parts.map(([key, text], i) => <article key={key}>
      <strong>{room?.id === "outline" ? "Beat " : "Part "}{i + 1}</strong><p>{text}</p>
    </article>)}
  </section>;
}

export function Decisions({ session, snapshot }: { session: RphSessionClient; snapshot: SessionSnapshot }) {
  const root = useDeskTheme();
  return <div ref={root}>
    <div class="rph" style={{ height: "auto" }}><GateCards client={session} session={snapshot} /></div>
  </div>;
}

function Recorded({ chat, turn, revision, room }: { chat: string; turn: string; revision?: number; room?: RoomSummary }) {
  const { client } = useApp();
  const { value, problem } = useRead(() => client.call("GET /api/v1/chats/:chat/turns/:turn/ledger",
    { chat, turn }).then(replyOf), [chat, turn, revision]);
  if (!value || value.turn !== turn) return <><Draft room={room} title="Author outline" turn={turn} /><p>{problem || "Reading the outline…"}</p></>;
  const { outline, owed, message } = value;
  return <section>
    {!outline.beats.length && partsOf(room, turn).length > 0 && <Draft {...{ room, turn }} title="Working beats" />}
    <small>Author outline · {outline.present ? outline.locked ? "Locked" : "Draft" : "Not recorded"}</small>
    {outline.beats.map(beat => <article key={beat.part}><strong>Beat {beat.order} · {beat.locked ? "Locked" : "Draft"}</strong>
      <p>{beat.firstLine}</p>{beat.version > 1 && <small>Amended · revision {beat.version}</small>}</article>)}
    <small>{message.workflow || "Turn"} · Workflow obligations</small>
    {owed.map(item => <div class="g-check"><strong>{item.item}</strong><span>{pretty(item.status)}</span></div>)}
    {!owed.length && <p>No pending updates recorded.</p>}
  </section>;
}

export function Outline({ session, snapshot, author, compact, turn, chat, revision }: {
  session: RphSessionClient; snapshot: SessionSnapshot; author?: ActorSummary; compact?: boolean; turn?: string; chat?: string; revision?: number;
}) {
  const outline = snapshot.rooms.find(r => r.id === "outline");
  const reply = snapshot.rooms.find(r => r.id === "reply");
  const [list, set] = useState<ArtifactListView>();
  const [problem, fail] = useState("");
  const id = author?.conversationId;
  const passive = "isReadOnly" in session && session.isReadOnly;
  const [artifact, show] = useState<ArtifactReadView>();
  const limit = useUiSetting("rowsAtOnce");
  useEffect(() => {
    if (!id || passive) { set(undefined); show(undefined); return; }
    let closed = false;
    void session.listArtifacts({ conversationId: id, limit }).then(async result => {
      if (closed) return;
      set(result);
      fail("");
      const found = result.items.find(item => item.kind === "outline");
      if (!found) { show(undefined); return; }
      show(previous => previous?.id === found.id && previous.revision === found.revision ? previous : undefined);
      const read = await session.readArtifact({ conversationId: id, id: found.id, revision: found.revision,
        includeHistory: !compact, historyLimit: limit });
      if (!closed) show(read ?? undefined);
    }).catch(error => { if (!closed) fail(errorWords(error)); });
    return () => { closed = true; };
  }, [session, id, passive, limit, compact, outline?.revision, reply?.revision, snapshot.taskGraph, revision]);
  const obligations = list?.obligations.filter(o => o.active);
  const current = list?.turnId ?? turn;
  const beats = <>
    {!passive && artifact && <section><small>Author outline · {artifact.locked ? "Locked" : "Draft"} · Rev {artifact.revision}</small>
      {partsOf(outline, current).length ? <Draft room={outline} title="Beats" turn={current} /> : <p>{artifact.text}</p>}
      {!!artifact.history?.length && <details><summary>Amendments</summary>
        {artifact.history.map(item => <article key={item.revision}><strong>Rev {item.revision}</strong><p>{item.text}</p></article>)}
      </details>}
    </section>}
    {passive && turn && chat ? <Recorded room={outline} {...{ chat, turn, revision }} />
      : !artifact && <Draft room={outline} title="Author outline" turn={current} />}
  </>;
  const workflow = <section>
    <small>{list?.workflow ? pretty(list.workflow) + " · " : ""}Workflow</small>
    {problem && <p role="alert">{problem}</p>}
    {obligations?.map(item => <div class="g-check" key={item.id}>
      <strong>{pretty(item.kind)}</strong>
      <span>{item.satisfied ? item.locked ? "Complete · Locked" : "Complete" : item.mustLock ? "Needs lock" : "Pending"}</span>
    </div>)}
    {!problem && !obligations?.length && <p>No active requirements.</p>}
  </section>;
  if (compact) return <>{beats}{(problem || !!obligations?.length) && workflow}</>;
  return <><Decisions {...{ session, snapshot }} /><div class="g-columns">
    <Draft room={reply} title="Reply draft" turn={current} />
    <div class="g-stack">{beats}{!passive && workflow}</div>
  </div></>;
}

export function Sidecar({ session, actor }: {
  session: RphSessionClient; actor: ActorSummary;
}) {
  const opened = useChildSession(session, actor.conversationId);
  const conversation = opened?.value;
  if (opened?.error) return <p role="alert">{opened.error}</p>;
  if (!conversation) return <p role="status">Opening the conversation…</p>;
  return <RphChatDesk conversation={conversation} title={actorName(actor)} />;
}
