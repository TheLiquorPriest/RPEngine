// 4.1.1 PLAN §2B. Author obligations are conversation-specific. W5
// prefixes reply parts with the turn so earlier drafts stay out of today's.
import { useEffect, useMemo, useState } from "preact/hooks";
import { useChildSession } from "rp-harness/ui";
import type { ActorSummary, ArtifactListView, RoomSummary, RphSessionClient, SessionClient, SessionSnapshot } from "rp-harness/client";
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

export function Outline({ session, snapshot, author, compact }: {
  session: SessionClient; snapshot: SessionSnapshot; author?: ActorSummary; compact?: boolean;
}) {
  const outline = snapshot.rooms.find(r => r.id === "outline");
  const reply = snapshot.rooms.find(r => r.id === "reply");
  const [list, set] = useState<ArtifactListView>();
  const [problem, fail] = useState("");
  const id = author?.conversationId;
  useEffect(() => {
    if (!id) return;
    let closed = false;
    void session.listArtifacts({ conversationId: id, limit: 1 }).then(result => {
      if (!closed) { set(result); fail(""); }
    }, error => { if (!closed) fail(errorWords(error)); });
    return () => { closed = true; };
  }, [session, id, outline?.revision, reply?.revision, snapshot.taskGraph]);
  const obligations = list?.obligations.filter(o => o.active);
  const beats = <Draft room={outline} title="Author outline" turn={list?.turnId} />;
  const workflow = <section>
    <small>{list?.workflow ? pretty(list.workflow) + " · " : ""}Workflow</small>
    {problem && <p role="alert">{problem}</p>}
    {obligations?.map(item => <div class="g-check" key={item.id}>
      <strong>{pretty(item.kind)}</strong>
      <span>{item.satisfied ? "Complete" : item.mustLock ? "Needs lock" : "Pending"}</span>
    </div>)}
    {!problem && !obligations?.length && <p>No active requirements.</p>}
  </section>;
  if (compact) return <>{beats}{(problem || !!obligations?.length) && workflow}</>;
  return <div class="g-columns">
    <Draft room={reply} title="Reply draft" turn={list?.turnId} />
    <div class="g-stack">{beats}{workflow}</div>
  </div>;
}

// The desk borrows this actor, never the lead's room list, task graph or
// pending decisions. Switches go through the roster above the desk.
export function actorDesk(client: RphSessionClient, actor: ActorSummary): RphSessionClient {
  let previous: SessionSnapshot | undefined, visible: SessionSnapshot;
  return {
    ...client,
    getSnapshot() {
      const next = client.getSnapshot();
      if (previous !== next) {
        previous = next;
        visible = { ...next, actors: [{ ...actor, name: actorName(actor) }], rooms: [], taskGraph: { tasks: {} },
          pendingApprovals: [], pendingQuestions: [] };
      }
      return visible;
    },
    async openChild() { throw Error("Choose a company member above."); },
  };
}

export function Sidecar({ session, actor, chat, direct }: {
  session: SessionClient; actor: ActorSummary; chat: string; direct: boolean;
}) {
  const opened = useChildSession(session, actor.conversationId);
  const conversation = useMemo(() => opened?.value && actorDesk(opened.value, actor), [opened?.value, actor]);
  if (opened?.error) return <p role="alert">{opened.error}</p>;
  if (!conversation) return <p role="status">Opening the conversation…</p>;
  return <RphChatDesk conversation={conversation} title={actorName(actor)} chat={chat} direct={direct} />;
}
