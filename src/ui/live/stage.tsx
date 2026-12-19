// 4.1.1 PLAN §2B. Only the selected actor's rooms can acquire a reader.
// Chord owns the watches. Refresh the bounded tail on count changes.
import { useEffect, useRef, useState } from "preact/hooks";
import type { ActorSummary, CatalogClient, ReadPlaneSessionClient, RoomClient, RoomMessage, RoomSummary, RphSessionClient, SessionClient } from "rp-harness/client";
import { useSessionSnapshot } from "rp-harness/ui";
import type { StagePerson } from "../../shared/api";
import { actorLabel, castKey } from "../rph/actors";
import { trial, TrialCard } from "./trial";
import { useUiSetting } from "../ui-settings";
import { errorWords } from "../words";
import { Outline } from "./outline";
import { Tabletop } from "./tabletop";

export function pretty(value: string) {
  return value === "gm" ? "GM" : value.replace(/[-_]+/g, " ").replace(/^./, letter => letter.toUpperCase());
}

export function actorName(actor?: ActorSummary, names?: ReadonlyMap<string, string>) {
  return actor ? actorLabel(actor.id, names, actor.name) : "Company";
}

export function perspectives(actors: ActorSummary[], room: RoomSummary | undefined, people?: StagePerson[]) {
  const cast = actors.filter(a => /^(character|ensemble):/.test(castKey(a.id)));
  const members = new Set(room?.members);
  const listed = new Set(people?.flatMap(p => p.character ? ["character:" + p.character] : [p.name]));
  const seated = cast.filter(a => people?.length ? listed.has(castKey(a.id)) || listed.has(a.name) : members.has(a.id));
  const referee = actors.find(a => a.id === "referee");
  const primary = seated.filter(a => !a.name.startsWith("Unnamed ")).slice(0, 5);
  const more = actors.filter(a => a !== referee && !primary.includes(a));
  return { referee, primary, more, onStage: seated.length, inWorld: cast.length };
}

export function Perspectives({ actors, room, people, chosen, select }: {
  actors: ActorSummary[]; room?: RoomSummary; people?: StagePerson[]; chosen?: string; select(id: string): void;
}) {
  const [query, search] = useState("");
  const { referee, primary, more, onStage, inWorld } = perspectives(actors, room, people);
  const current = more.find(a => a.id === chosen);
  const matches = more.filter(a => a.name.toLowerCase().includes(query.toLowerCase().trim()));
  const pick = (a: ActorSummary, label = a.name) => <button key={a.id} aria-pressed={chosen === a.id} onClick={event => {
    const panel = event.currentTarget.closest("details");
    if (panel) panel.open = false;
    search("");
    select(a.id);
  }}>{label}</button>;
  return <div class="g-roster" role="group" aria-label="View as">
    <small>View as</small>
    {referee && pick(referee, "Referee (All)")}
    {primary.map(a => pick(a))}
    {!!more.length && <details class="g-perspectives">
      <summary>{current && current.name + " · "}More perspectives ({more.length}) ▾</summary>
      <div><input type="search" aria-label="Search perspectives" placeholder="Find a name or role" value={query}
        onInput={e => search(e.currentTarget.value)} />
        {matches.map(a => pick(a))}
        {!matches.length && <p>No matching perspectives.</p>}
      </div>
    </details>}
    <span>{onStage} on stage · {inWorld} in world</span>
  </div>;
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

export function ruling(message: RoomMessage) {
  if (!["gm", "director", "referee"].includes(message.actorId)) return;
  const result = trial(message);
  if (result) return result;
  if (!message.text.trimStart().startsWith("{")) return;
  try { return trial(JSON.parse(message.text)); } catch { return; }
}

type Action = "steer" | "followUp" | "abort" | "continueRun";
export function direct(session: RphSessionClient, director: ActorSummary, action: Action, text: string) {
  const { conversationId } = director;
  const snapshot = session.getSnapshot();
  if (snapshot.status !== "live" || !snapshot.actors.some(a => a.id === "director" && a.conversationId === conversationId))
    throw Error("The Director changed. Open the current conversation.");
  if (action === "abort") return session.abort({ conversationId });
  if (action === "continueRun") return session.continueRun({ conversationId });
  return session.submit({ conversationId, text, whenBusy: action });
}

function Direction({ session, director }: { session: RphSessionClient; director: ActorSummary }) {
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
    <label>Director steering · Out of character<textarea rows={2} placeholder="Give a direction…" value={draft} disabled={busy}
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

type SceneClient = SessionClient | ReadPlaneSessionClient;

async function roomClient(session: SceneClient, id: string) {
  const live = "ensureLive" in session ? await session.ensureLive() : session;
  if (!("openRoom" in live) || typeof live.openRoom !== "function") throw Error("Room unavailable.");
  return (live as SessionClient).openRoom(id);
}

interface RoomProps {
  session: SceneClient; catalog?: CatalogClient; names?: ReadonlyMap<string, string>; actor: ActorSummary; room: RoomSummary; refresh(): void;
}

function Speech({ session, catalog, names, actor, room, refresh }: RoomProps) {
  const limit = useUiSetting("rowsAtOnce");
  const [rows, setRows] = useState<RoomMessage[]>([]);
  const [problem, fail] = useState("");
  const [draft, edit] = useState("");
  const [busy, pending] = useState(false);
  const [source, bind] = useState<RoomClient>();
  const [before, page] = useState<number>();
  const feed = useRef<HTMLDivElement>(null);
  const whisper = audience(room, actor.id) === "private";
  const name = (id: string) => actorLabel(id, names, session.getSnapshot().actors.find(a => a.id === id)?.name);
  const passive = "isReadOnly" in session && session.isReadOnly;
  const [ready, allow] = useState(false);
  useEffect(() => {
    bind(undefined);
    let ended = false, release: (() => void) | undefined;
    allow(false);
    if (passive && catalog) {
      void catalog.readRooms({ id: session.getSnapshot().id, actorId: actor.id, roomId: room.id, limit, before })
        .then(({ rooms, messages }) => {
          if (ended) return;
          const current = rooms.find(item => item.id === room.id);
          if (!current || !audience(current, actor.id)) { setRows([]); return; }
          setRows((messages ?? []).filter(item => item.roomId === room.id));
          allow(true);
          fail("");
        }, error => { if (!ended) { setRows([]); fail(errorWords(error)); } });
      return () => { ended = true; };
    }
    void roomClient(session, room.id).then(client => {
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
  }, [session, room.id, actor.id, limit, before, passive, catalog, whisper || passive ? room.messageCount : undefined]);

  useEffect(() => {
    const log = feed.current;
    if (log) log.scrollTop = before ? 0 : log.scrollHeight;
  }, [rows, before]);

  async function post() {
    if ((!source && !ready) || busy || !draft.trim() || !audience(room, actor.id)) return;
    pending(true);
    try {
      const target = source ?? await roomClient(session, room.id);
      try {
        await target.postMessage({ actorId: actor.id, text: draft, wake: false });
      } finally { if (!source) await target.close(); }
      edit("");
      page(undefined);
      if (whisper) refresh();
    } catch (error) { fail(errorWords(error)); }
    finally { pending(false); }
  }
  return <section class={whisper ? "g-whisper" : "g-speech"}>
    <small>{whisper ? "Private whisper · Members only" : "In character · Table speech"}</small>
    <h2>{whisper ? room.members.map(name).join(" & ") : pretty(room.id.slice(5))}</h2>
    {rows[0]?.id > 1 && <button onClick={() => page(rows[0].id)}>Earlier</button>}
    {before && <button onClick={() => page(undefined)}>Latest</button>}
    <div ref={feed} class="g-log" role="log">
      {rows.map(row => {
        const result = ruling(row);
        return result ? <TrialCard key={row.id} result={result} /> :
          <article key={row.id}><strong>{name(row.actorId)}</strong><p>{row.text}</p></article>;
      })}
      {(source || ready) && !rows.length && <p>No one has spoken yet.</p>}
    </div>
    {problem && <p role="alert">{problem}</p>}
    <form onSubmit={e => { e.preventDefault(); void post(); }}>
      <input disabled={(!source && !ready) || busy} value={draft} aria-label={whisper ? "Private message" : "Stage message"}
        placeholder={(whisper ? "Whisper" : "Speak") + " as " + actorName(actor)} onInput={e => edit(e.currentTarget.value)} />
      <button disabled={(!source && !ready) || busy || !draft.trim()}>{whisper ? "Whisper" : "Say"}</button>
    </form>
  </section>;
}

interface StageProps {
  session: SceneClient; catalog?: CatalogClient; names?: ReadonlyMap<string, string>; people?: StagePerson[];
  stage?: string; choose?(room: string): void; turn?: string; actor: ActorSummary; author?: ActorSummary; director?: ActorSummary;
  chat: string; revision: number; table: boolean;
}

export function Stage({ session, catalog, names, people, actor, director, author, chat, revision, table, stage, choose, turn }: StageProps) {
  const snapshot = useSessionSnapshot(session);
  const [knot, focus] = useState("");
  const [version, bump] = useState(0);
  const [access, update] = useState<{ rooms: typeof snapshot.rooms; actor: string; knots: RoomSummary[] }>();
  const knots = access?.actor === actor.id && access.rooms === snapshot.rooms ? access.knots : [];
  const [problem, fail] = useState("");
  const passive = "isReadOnly" in session && session.isReadOnly;
  const refresh = () => bump(n => n + 1);
  useEffect(() => {
    if (table) { update(undefined); return; }
    let ended = false;
    void session.listRoomsForActor({ actorId: actor.id }).then(rooms => {
      if (ended) return;
      update({ rooms: snapshot.rooms, actor: actor.id, knots: rooms.filter(room => audience(room, actor.id) === "private") });
      fail("");
    }, error => { if (!ended) { update(undefined); fail(errorWords(error)); } });
    return () => { ended = true; };
  }, [session, actor.id, snapshot.rooms, version, table, passive]);
  const stages = snapshot.rooms.filter(room => audience(room, actor.id) === "public");
  const selected = stages.find(r => r.id === stage) ?? stages[0];
  const whisper = knots.find(r => r.id === knot) ?? knots[0];
  const speech = (room: RoomSummary) => <Speech key={JSON.stringify([room.id,actor.id])} {...{ session, catalog, names, actor, room, refresh }} />;
  const publicStage = <>
    {stages.length > 1 && <div class="g-actions">{stages.map(room => <button aria-pressed={room === selected}
      onClick={() => choose?.(room.id)}>{pretty(room.id.slice(5))}</button>)}</div>}
    {selected ? speech(selected) : <p>No public stage for {actorName(actor)}.</p>}
  </>;
  if (table) return <Tabletop {...{ chat, revision, people }} stage={publicStage} />;
  return <div class="g-columns">
    <div class="g-stack">{publicStage}
      {director && <Direction key={director.conversationId} {...{ session, director }} />}
    </div>
    <div class="g-stack">
      {problem && <p role="alert">{problem}</p>}
      {knots.length > 1 && <select aria-label="Whisper with" value={whisper?.id}
        onChange={e => focus(e.currentTarget.value)}>{knots.map(room =>
          <option value={room.id}>{room.members.filter(id => id !== actor.id).map(id =>
            actorLabel(id, names, snapshot.actors.find(a => a.id === id)?.name)).join(" & ")}</option>)}</select>}
      {whisper && speech(whisper)}
      <Outline compact {...{ session, snapshot, author, turn, chat, revision }} />
    </div>
  </div>;
}
