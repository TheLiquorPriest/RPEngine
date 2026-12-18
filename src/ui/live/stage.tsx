// 4.1.1 PLAN §2B. Only the selected actor's rooms can acquire a reader.
// Chord owns the watches. Refresh the bounded tail on count changes.
import { useEffect, useRef, useState } from "preact/hooks";
import type { ActorSummary, RoomClient, RoomMessage, RoomSummary, SessionClient } from "rp-harness/client";
import { useSessionSnapshot } from "rp-harness/ui";
import { trial, TrialCard } from "./trial";
import { useUiSetting } from "../ui-settings";
import { errorWords } from "../words";
import { Outline } from "./outline";
import { Tabletop } from "./tabletop";

export function pretty(value: string) {
  return value === "gm" ? "GM" : value.replace(/[-_]+/g, " ").replace(/^./, letter => letter.toUpperCase());
}

export function actorName(actor?: ActorSummary) {
  if (!actor) return "Company";
  if (actor.name && actor.name !== actor.id) return actor.name;
  if (actor.id.startsWith("character:")) return "Character";
  if (actor.id.startsWith("ensemble:")) return "Ensemble";
  return pretty(actor.id);
}

export function audience(room: RoomSummary, actor: string) {
  if (!room.members.includes(actor)) return;
  const path = room.id.split("/");
  if (path[0] !== "play" || path.some(p => !p.trim())) return;
  if (path.length === 2) return "public";
  if (path.length !== 3) return;
  const named = path[2].includes("+") ? path[2].split("+") : path.slice(1);
  if (named.includes(actor) && named.every(Boolean) && room.members.every(m => named.includes(m))) return "private";
}

function fromMessage(message: RoomMessage) {
  const result = trial(message);
  if (result) return result;
  if (!message.text.trimStart().startsWith("{")) return;
  try { return trial(JSON.parse(message.text)); } catch { return; }
}

type Action = "steer" | "followUp" | "abort" | "continueRun";
export function direct(session: SessionClient, director: ActorSummary, action: Action, text: string) {
  const { conversationId } = director;
  const snapshot = session.getSnapshot();
  if (snapshot.status !== "live" || !snapshot.actors.some(a => a.id === "director" && a.conversationId === conversationId))
    throw Error("The Director changed. Open the current conversation.");
  if (action === "abort") return session.abort({ conversationId });
  if (action === "continueRun") return session.continueRun({ conversationId });
  return session.submit({ conversationId, text, whenBusy: action });
}

function Direction({ session, director }: { session: SessionClient; director: ActorSummary }) {
  const [draft, edit] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, show] = useState("");
  async function send(action: Action) {
    if (busy) return;
    const writing = action === "steer" || action === "followUp";
    if (writing && !draft.trim()) return;
    setBusy(true);
    show("");
    try {
      const result = await direct(session, director, action, draft);
      if (result === false) throw Error("No active run to stop.");
      if (writing) edit("");
      show(action === "abort" ? "Stop accepted." : action === "continueRun" ? "Continuation accepted." : "Sent to the Director.");
    } catch (error) { show(errorWords(error)); }
    finally { setBusy(false); }
  }
  return <section class="g-direction">
    <label>Director<textarea rows={2} placeholder="Give a direction…" value={draft} disabled={busy}
      onInput={e => edit(e.currentTarget.value)} /></label>
    <div class="g-actions">
      <button disabled={busy || !draft.trim()} onClick={() => send("steer")}>Steer</button>
      <button disabled={busy || !draft.trim()} onClick={() => send("followUp")}>Follow-up</button>
      <button disabled={busy} onClick={() => send("abort")}>Stop</button>
      <button disabled={busy} onClick={() => send("continueRun")}>Continue</button>
    </div>
    {notice && <p role="status">{notice}</p>}
  </section>;
}

interface RoomProps {
  session: SessionClient; actor: ActorSummary; room: RoomSummary; refresh(): void;
}

function Speech({ session, actor, room, refresh }: RoomProps) {
  const limit = useUiSetting("rowsAtOnce");
  const [rows, setRows] = useState<RoomMessage[]>([]);
  const [problem, fail] = useState("");
  const [draft, edit] = useState("");
  const [busy, pending] = useState(false);
  const [source, bind] = useState<RoomClient>();
  const [before, page] = useState<number>();
  const feed = useRef<HTMLDivElement>(null);
  const whisper = audience(room, actor.id) === "private";
  const name = (id: string) => actorName(session.getSnapshot().actors.find(a => a.id === id));
  useEffect(() => {
    bind(undefined);
    let ended = false, release: (() => void) | undefined;
    void session.openRoom(room.id).then(client => {
      if (ended) return client.close();
      let reading = false, again = false;
      async function read() {
        if (ended) return;
        const { room: current, status } = client.getSnapshot();
        // The generic RoomContract redacts knots for non-lead readers.
        // Only listMessages(actorId) and listRoomsForActor can authorize those.
        if (status !== "live" || (!whisper && !audience(current, actor.id))) {
          setRows([]); bind(undefined);
          return;
        }
        if (reading) { again = true; return; }
        reading = true;
        try {
          const rows = await client.listMessages({ actorId: actor.id, limit, before });
          if (ended || client.getSnapshot().status !== "live") return;
          if (!whisper && !audience(client.getSnapshot().room, actor.id)) return;
          setRows(rows.filter(row => row.roomId === room.id));
          bind(client);
          fail("");
        } catch (error) {
          if (!ended) { setRows([]); bind(undefined); fail(errorWords(error)); }
        } finally {
          reading = false;
          if (again) { again = false; void read(); }
        }
      }
      const off = client.subscribe(read);
      release = () => { off(); void client.close(); };
      void read();
    }, error => { if (!ended) fail(errorWords(error)); });
    return () => { ended = true; release?.(); };
  }, [session, room.id, actor.id, limit, before, whisper ? room.messageCount : undefined]);

  useEffect(() => {
    const log = feed.current;
    if (log) log.scrollTop = before ? 0 : log.scrollHeight;
  }, [rows, before]);

  async function post() {
    if (!source || busy || !draft.trim() || !audience(room, actor.id)) return;
    pending(true);
    try {
      await source.postMessage({ actorId: actor.id, text: draft, wake: false });
      edit("");
      page(undefined);
      if (whisper) refresh();
    } catch (error) { fail(errorWords(error)); }
    finally { pending(false); }
  }
  return <section class={whisper ? "g-whisper" : "g-speech"}>
    <small>{whisper ? "Private whisper" : "Public stage"}</small>
    <h2>{whisper ? room.members.map(name).join(" & ") : pretty(room.id.slice(5))}</h2>
    {rows[0]?.id > 1 && <button onClick={() => page(rows[0].id)}>Earlier</button>}
    {before && <button onClick={() => page(undefined)}>Latest</button>}
    <div ref={feed} class="g-log" role="log">
      {rows.map(row => {
        const result = row.actorId === "gm" && fromMessage(row);
        return result ? <TrialCard key={row.id} result={result} /> :
          <article key={row.id}><strong>{name(row.actorId)}</strong><p>{row.text}</p></article>;
      })}
      {source && !rows.length && <p>No one has spoken yet.</p>}
    </div>
    {problem && <p role="alert">{problem}</p>}
    <form onSubmit={e => { e.preventDefault(); void post(); }}>
      <input disabled={!source || busy} value={draft} aria-label={whisper ? "Private message" : "Stage message"}
        placeholder={(whisper ? "Whisper" : "Speak") + " as " + actorName(actor)} onInput={e => edit(e.currentTarget.value)} />
      <button disabled={!source || busy || !draft.trim()}>{whisper ? "Whisper" : "Say"}</button>
    </form>
  </section>;
}

interface StageProps {
  session: SessionClient; actor: ActorSummary; author?: ActorSummary; director?: ActorSummary;
  chat: string; revision: number; table: boolean;
}

export function Stage({ session, actor, director, author, chat, revision, table }: StageProps) {
  const snapshot = useSessionSnapshot(session);
  const [stage, choose] = useState("");
  const [knot, focus] = useState("");
  const [version, bump] = useState(0);
  const [knots, update] = useState<RoomSummary[]>([]);
  const [problem, fail] = useState("");
  const refresh = () => bump(n => n + 1);
  useEffect(() => {
    if (table) { update([]); return; }
    let ended = false;
    void session.listRoomsForActor({ actorId: actor.id }).then(rooms => {
      if (ended) return;
      update(rooms.filter(room => audience(room, actor.id) === "private"));
      fail("");
    }, error => { if (!ended) { update([]); fail(errorWords(error)); } });
    return () => { ended = true; };
  }, [session, actor.id, snapshot.rooms, version, table]);
  const stages = snapshot.rooms.filter(room => audience(room, actor.id) === "public");
  const selected = stages.find(r => r.id === stage) ?? stages[0];
  const whisper = knots.find(r => r.id === knot) ?? knots[0];
  const speech = (room: RoomSummary) => <Speech key={room.id} {...{ session, actor, room, refresh }} />;
  const publicStage = <>
    {stages.length > 1 && <div class="g-actions">{stages.map(room => <button aria-pressed={room === selected}
      onClick={() => choose(room.id)}>{pretty(room.id.slice(5))}</button>)}</div>}
    {selected ? speech(selected) : <p>No public stage for {actorName(actor)}.</p>}
  </>;
  if (table) return <Tabletop {...{ chat, revision }} stage={publicStage} />;
  return <div class="g-columns">
    <div class="g-stack">{publicStage}
      {director && <Direction key={director.conversationId} {...{ session, director }} />}
    </div>
    <div class="g-stack">
      {problem && <p role="alert">{problem}</p>}
      {knots.length > 1 && <select aria-label="Whisper with" value={whisper?.id}
        onChange={e => focus(e.currentTarget.value)}>{knots.map(room =>
          <option value={room.id}>{room.members.filter(id => id !== actor.id).map(id =>
            actorName(snapshot.actors.find(a => a.id === id))).join(" & ")}</option>)}</select>}
      {whisper && speech(whisper)}
      <Outline compact {...{ session, snapshot, author }} />
    </div>
  </div>;
}
