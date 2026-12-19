// PLAN §§2A, 4. Actor Studio reads one scoped catalog page. RPE's scene
// edits, measurements and housekeeping are separate, user-opened operations.
import { useState } from "preact/hooks";
import { useChildSession, useConversationRead } from "rp-harness/ui";
import type { ActorSummary, CatalogClient, RphSessionClient, SessionSummary } from "rp-harness/client";
import type { HousekeepingReply, SessionShown } from "../../../shared/api";
import { sessionDisplayName, standingRoleOf } from "../../../shared/session-name";
import { Badge, Button, PageHeader } from "../../../frontend/components";
import { useApp } from "../../app";
import { replyOf } from "../../client";
import type { PageEntry } from "../../page-entry";
import { usePaged, useRead } from "../../reading";
import { actorLabel, castKey, humanName, useCastNames } from "../../rph/actors";
import { RphChatDesk, threadTitle } from "../../rph/desk";
import { useCatalogRevision, useRpeDaemon } from "../../rph/use-rpe-daemon";
import { useUiSetting } from "../../ui-settings";
import { errorWords, when } from "../../words";
import { MeasurementSection } from "./measurement";
import { closingWords, SessionOpen } from "./open";
import { HousekeepingView, StandingActions } from "./standing";

export { HANDOFF_PROMPT, HOUSEKEEPING_AFTER_UPDATE_WORDS, HOUSEKEEPING_BY_HAND_WORDS, HousekeepingView,
  sessionDoingWords, sessionLargestWords, sessionLastTidyWords, sessionSizeWords } from "./standing";

const titles = { standing: "Standing", story: "Story", assistant: "Assistant" };
type Kind = keyof typeof titles;
type Before = { updatedAt: number; id: string };

export function studioPage(catalog: CatalogClient, chat: string, kind: Kind, limit: number, before?: Before) {
  return catalog.listSessions({ kind, scope: { chat }, archived: false, limit, before });
}

export function standingLabel(row: SessionSummary, names?: ReadonlyMap<string, string>) {
  const key = castKey(row.scope.key || row.id);
  const role = key.startsWith("character:") ? "Character" : key.startsWith("ensemble:") ? "Ensemble" : "Company";
  const label = actorLabel(key, names, role === "Company" && row.scope.key ? undefined : row.title);
  return { label, role, key };
}

export function StandingSessionCard({ row, open, names }: {
  row: SessionSummary; open(id: string): void; names?: ReadonlyMap<string, string>;
}) {
  const { label, role } = standingLabel(row, names);
  return <li class="lre-listrow">
    <button class="lre-listrow-hit" onClick={() => open(row.id)}>
      <span class="lre-listrow-content"><span class="lre-listrow-text"><strong class="lre-listrow-title">{label}</strong>
        <span class="lre-listrow-sub">{when(row.updatedAt)}</span></span><Badge>{role}</Badge></span>
    </button>
  </li>;
}

// A story owns its cast as child conversations. Do not create a second
// standing session when the selected identity already has a seat there.
async function company(catalog: CatalogClient, chat: string) {
  const [story] = await studioPage(catalog, chat, "story", 1);
  if (story?.scope.chat !== chat || story.kind !== "story") return;
  const actors = await catalog.readActors({ id: story.id });
  return { story, actors: actors.filter(a => a.id !== "lead" && a.standing !== false) };
}

function Library({ chat, catalog, open }: { chat: string; catalog: CatalogClient; open(id: string): void }) {
  const [kind, choose] = useState<Kind>("standing");
  const [before, older] = useState<Before>();
  const [extra, showMore] = useState(0);
  const limit = useUiSetting("rowsAtOnce");
  const revision = useCatalogRevision(catalog, kind, chat);
  const { go } = useApp();
  const names = useCastNames(chat, kind === "standing");
  const actors = useRead(kind === "standing" && !before ? () => company(catalog, chat) : null, [catalog, chat, revision]);
  const seats = kind === "standing" && !before ? actors.value?.actors : undefined;
  const page = useRead(() => studioPage(catalog, chat, kind, limit, before), [catalog, chat, kind, limit, before, revision]);
  const rows = page.value?.filter(row => row.kind === kind && row.scope.chat === chat);
  const last = rows?.at(-1);
  const current = new Set(seats?.map(a => castKey(a.id)));
  const hasSeat = (row: SessionSummary) => current.has(castKey(row.scope.key || row.id));
  const earlier = rows?.filter(hasSeat);
  return <>
    <div class="lre-inline rpe-wrap" role="group" aria-label="Session kind">
      {(Object.keys(titles) as Kind[]).map(k => <Button key={k} current={kind === k}
        onClick={() => { choose(k); older(undefined); }}>{titles[k]}</Button>)}
    </div>
    {page.problem && <p role="alert">{page.problem}</p>}
    {page.loading ? <p role="status">Reading sessions…</p> : <ul class="rpe-plain lre-list">
      {rows?.filter(row => !hasSeat(row)).map(row => row.kind === "standing" ? <StandingSessionCard key={row.id} row={row} open={open} names={names} /> :
        <li key={row.id} class="lre-listrow">
        <button class="lre-listrow-hit" onClick={() => open(row.id)}>
          <span class="lre-listrow-content"><span class="lre-listrow-text"><strong class="lre-listrow-title">
            {row.kind === "assistant" ? threadTitle(row) : row.title || sessionDisplayName(row.scope)}</strong>
            <span class="lre-listrow-sub">{when(row.updatedAt)}</span></span></span>
        </button>
      </li>)}
      {seats?.slice(0, limit + extra).map(a => <li key={a.id} class="lre-listrow">
        <button class="lre-listrow-hit" onClick={() => go({ page: "sessions", chat, at: ["actor", a.id, a.id.split(":")[0]] })}>
          <span class="lre-listrow-content"><strong class="lre-listrow-title">{actorLabel(a.id, names, a.name)}</strong>
          <Badge>{a.id.startsWith("character:") ? "Character" : a.id.startsWith("ensemble:") ? "Ensemble" : "Company"}</Badge></span>
        </button>
      </li>)}
      {seats && seats.length > limit + extra && <li><Button onClick={() => showMore(n => n + limit)}>More actors</Button></li>}
      {!!earlier?.length && <li><details><summary>Earlier standing sessions ({earlier.length})</summary>
        <ul class="rpe-plain">{earlier.map(row => <StandingSessionCard key={row.id} row={row} open={open} names={names} />)}</ul>
      </details></li>}
      {actors.problem && <li role="alert">{actors.problem}</li>}
      {!page.problem && !rows?.length && !seats?.length && <li>No {titles[kind].toLowerCase()} sessions here.</li>}
    </ul>}
    <div class="lre-inline">
      {before && <Button onClick={() => older(undefined)}>Newest</Button>}
      {last && rows?.length === limit && <Button onClick={() => older({ id: last.id, updatedAt: last.updatedAt })}>Earlier sessions</Button>}
    </div>
  </>;
}

function SceneRecords({ chat }: { chat: string }) {
  const app = useApp();
  const limit = useUiSetting("rowsAtOnce");
  const [selected, pick] = useState<SessionShown>();
  const list = usePaged(cursor => app.client.call("GET /api/v1/chats/:chat/sessions", { chat },
    { query: { cursor, limit } }), [chat, limit]);
  return <>
    {list.problem && <p role="alert">{list.problem}</p>}
    {list.items.map(item => {
      const s = item.id === selected?.id ? selected : item;
      return <Button key={s.id} variant="ghost" onClick={() => pick(s)}>
        {s.scene || sessionDisplayName(s)} · {when(s.opened)} · {s.state === "closed" ? closingWords(s) : s.state}
      </Button>;
    })}
    {list.more && <Button onClick={list.older}>More records</Button>}
    {selected && <SessionOpen key={selected.id} session={selected} chat={chat} onChanged={pick}
      onTurn={turn => app.go({ page: "turns", chat, at: [turn] })} />}
  </>;
}

function Housekeeping({ chat }: { chat: string }) {
  const { client } = useApp();
  const preview = useRead(() => client.call("GET /api/v1/chats/:chat/sessions/housekeeping", { chat }).then(replyOf), [chat]);
  const [busy, wait] = useState<"hand" | "ask" | null>(null);
  const [result, set] = useState<HousekeepingReply | null>(null);
  const [problem, fail] = useState<string | null>(null);
  const run = (how: "hand" | "ask") => {
    if (busy) return;
    wait(how);
    fail(null);
    void client.call("POST /api/v1/chats/:chat/sessions/housekeeping", { chat }, { body: { how, preview: false } })
      .then(replyOf).then(reply => { set(reply); preview.again(); }, err => fail(errorWords(err))).finally(() => wait(null));
  };
  return preview.value ? <HousekeepingView {...{ preview: preview.value, busy, result, problem }} onRun={run} />
    : <p>{preview.problem ?? "Reading housekeeping…"}</p>;
}

function Actors({ chat }: { chat: string }) {
  const app = useApp();
  const read = useRead(() => app.client.call("GET /api/v1/agents", {}, { query: { chat } }), [chat]);
  return <div class="lre-inline rpe-wrap">
    {read.problem && <p role="alert">{read.problem}</p>}
    {read.value?.agents.filter(a => a.standing && !a.off && standingRoleOf({ definition: a.name }) !== "person")
      .map(a => <Button key={a.name} onClick={() => app.go({ page: "sessions", chat, at: ["actor", a.name, a.name] })}>
        {sessionDisplayName({ definition: a.name })}
      </Button>)}
  </div>;
}

function Management({ chat, actor, session, name }: { chat: string; actor: string; session: string; name: string }) {
  const app = useApp();
  const [open, show] = useState(false);
  const read = useRead(!open ? null : () => app.client.call("GET /api/v1/chats/:chat/sessions/standing", { chat }).then(replyOf), [chat, actor]);
  const current = read.value?.sessions.find(s => s.key === actor && s.session === session);
  return <details onToggle={e => show(e.currentTarget.open)}><summary>Standing actions · {name}</summary>
    {current ? <ul class="rpe-plain"><StandingActions chat={chat} session={{ ...current, displayName: name }} onChanged={read.again}
    onOpenCharacter={id => app.go({ page: "cast", chat, at: [id] })} /></ul>
    : <p>{read.problem ?? (read.loading ? "Reading controls…" : "No standing controls for this actor.")}</p>}
  </details>;
}

function ChatSessions({ chat, at }: { chat: string; at?: readonly string[] }) {
  const app = useApp();
  const { catalog, problem, retry } = useRpeDaemon(app.client);
  const [tool, select] = useState<string>();
  const actor = at?.[0] === "actor" ? at[1] : undefined;
  const id = actor ? undefined : at?.[0];
  const go = (id?: string) => app.go({ page: "sessions", chat, at: id ? [id] : [] });
  const tools = ["Open actor", "Scene records", "Housekeeping", "Measurements"];
  return <div class="lre-stack rpe-page" data-page="sessions">
    <PageHeader title="Sessions" {...(at?.length ? { onBack: () => go(), backLabel: "all sessions" } : {})} />
    {problem && <p role="alert">{problem} <button onClick={retry}>Retry</button></p>}
    {actor || id ? <Selected key={JSON.stringify(at)} {...{ catalog, chat, actor, id, definition: at?.[2], go }} />
      : catalog ? <Library {...{ chat, catalog }} open={go} /> : !problem && <p>Opening sessions…</p>}
    <div class="lre-inline rpe-wrap">{tools.map(name => <Button key={name} size="sm" variant="ghost"
      current={tool === name} onClick={() => select(tool === name ? undefined : name)}>{name}</Button>)}</div>
    {tool === "Open actor" && <Actors chat={chat} />}
    {tool === "Scene records" && <SceneRecords chat={chat} />}
    {tool === "Housekeeping" && <Housekeeping chat={chat} />}
    {tool === "Measurements" && <MeasurementSection chat={chat} />}
  </div>;
}

function Selected({ chat, catalog, actor, definition, id, go }: {
  chat: string; catalog?: CatalogClient; actor?: string; definition?: string; id?: string; go(id: string): void;
}) {
  const limit = useUiSetting("rowsAtOnce");
  const names = useCastNames(chat, !!catalog);
  const read = useRead<{ row?: SessionSummary; seat?: ActorSummary }>(!catalog ? null : async () => {
    if (actor) {
      const current = await company(catalog, chat);
      const seat = current?.actors.find(a => a.id === actor);
      if (seat) return { row: current!.story, seat };
      const rows = await catalog.listSessions({ kind: "standing", scope: { chat, keyPrefix: actor }, archived: false, limit });
      return { row: rows.find(row => row.scope.key === actor && row.scope.chat === chat) };
    }
    return { row: id ? await catalog.getSession({ id }) ?? undefined : undefined };
  }, [catalog, id, actor, chat, limit]);
  if (read.problem) return <p role="alert">{read.problem}</p>;
  if (!catalog || read.loading) return <p>Opening session…</p>;
  const { row, seat } = read.value ?? {};
  if (!row && (!actor || !definition) || row && row.scope.chat !== chat) return <p>This session is unavailable in this chat.</p>;
  const key = actor ?? (row?.kind === "standing" ? row.scope.key ?? row.id : undefined);
  const name = seat ? actorLabel(seat.id, names, seat.name) : row?.kind === "standing" ? standingLabel(row, names).label
    : key ? actorLabel(key, names) : undefined;
  const target = key && definition && name ? { key, definition, name } : undefined;
  return <>
    {key && row && name && <Management chat={chat} actor={key} session={row.id} name={name} />}
    {seat && row && name ? <InnerVoice catalog={catalog} session={row.id} seat={seat} title={name} /> :
      <RphChatDesk chat={chat} kindFilter={row?.kind === "chat" ? "all" : row?.kind ?? "standing"} scopeFilter="chat"
        mode={row?.kind === "assistant" ? "assistant" : "actor"} speakerName={row?.kind === "assistant" ? undefined : name || humanName(row?.title) || "Story"}
        initialSessionId={row?.id} initialRow={row} actor={target} onSelect={go} />}
  </>;
}

function InnerVoice({ catalog, session, seat, title }: { catalog: CatalogClient; session: string; seat: ActorSummary; title: string }) {
  const opened = useConversationRead(catalog, session);
  if (opened.error) return <p role="alert">{opened.error}</p>;
  if (!opened.client) return <p>Opening Inner Voice…</p>;
  return <Voice parent={opened.client} seat={seat} title={title} />;
}

function Voice({ parent, seat, title }: { parent: RphSessionClient; seat: ActorSummary; title: string }) {
  const child = useChildSession(parent, seat.conversationId);
  if (child?.error) return <p role="alert">{child.error}</p>;
  return child?.value ? <RphChatDesk conversation={child.value} title={title} /> : <p>Opening Inner Voice…</p>;
}

/** The page: a chat's sessions with the measurement below them, or with no chat open the measurement alone (its reports are the user's, not a chat's). */
export function SessionsPage(props: { chat: string | null; at: readonly string[] | undefined }) {
  if (props.chat !== null) return <ChatSessions key={props.chat} chat={props.chat} at={props.at} />;
  return (
    <div class="lre-stack rpe-page" data-page="sessions">
      <PageHeader title="Sessions" subtitle="Open a chat to see its sessions. The session measurement needs none." />
      <MeasurementSection chat={null} />
    </div>
  );
}

export const entry: PageEntry = { id: "sessions", title: "Sessions", icon: "layers", shells: ["web", "drawer"], needsChat: false, withChat: true, often: false, order: 35, render: (route) => <SessionsPage chat={route.chat ?? null} at={route.at} /> };
