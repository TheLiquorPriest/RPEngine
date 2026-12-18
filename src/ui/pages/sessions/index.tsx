// PLAN §§2A, 4. Actor Studio reads one scoped catalog page. RPE's scene
// edits, measurements and housekeeping are separate, user-opened operations.
import { useState } from "preact/hooks";
import type { CatalogClient, SessionSummary } from "rp-harness/client";
import type { HousekeepingReply, SessionShown } from "../../../shared/api";
import { sessionDisplayName, standingRoleOf } from "../../../shared/session-name";
import { Button, PageHeader } from "../../../frontend/components";
import { useApp } from "../../app";
import { replyOf } from "../../client";
import type { PageEntry } from "../../page-entry";
import { usePaged, useRead } from "../../reading";
import { RphChatDesk } from "../../rph/desk";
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

/** A catalog row links directly to its Pi session. No holding or actor read. */
export function StandingSessionCard({ row, open }: { row: SessionSummary; open(id: string): void }) {
  return <li class="lre-listrow">
    <button class="lre-listrow-hit" onClick={() => open(row.id)}>
      <span class="lre-listrow-content"><span class="lre-listrow-text"><strong class="lre-listrow-title">
        {sessionDisplayName({ ...row.scope, displayName: row.scope.key ? undefined : row.title })}</strong>
        <span class="lre-listrow-sub">{when(row.updatedAt)}</span></span></span>
    </button>
  </li>;
}

function Library({ chat, catalog, open }: { chat: string; catalog: CatalogClient; open(id: string): void }) {
  const [kind, choose] = useState<Kind>("standing");
  const [before, older] = useState<Before>();
  const limit = useUiSetting("rowsAtOnce");
  const revision = useCatalogRevision(catalog, kind, chat);
  const page = useRead(() => studioPage(catalog, chat, kind, limit, before), [catalog, chat, kind, limit, before, revision]);
  const rows = page.value?.filter(row => row.kind === kind && row.scope.chat === chat);
  const last = rows?.at(-1);
  return <>
    <div class="lre-inline rpe-wrap" role="group" aria-label="Session kind">
      {(Object.keys(titles) as Kind[]).map(k => <Button key={k} current={kind === k}
        onClick={() => { choose(k); older(undefined); }}>{titles[k]}</Button>)}
    </div>
    {page.problem && <p role="alert">{page.problem}</p>}
    {page.loading ? <p role="status">Reading sessions…</p> : <ul class="rpe-plain lre-list">
      {rows?.map(row => row.kind === "standing" ? <StandingSessionCard key={row.id} row={row} open={open} /> :
        <li key={row.id} class="lre-listrow">
        <button class="lre-listrow-hit" onClick={() => open(row.id)}>
          <span class="lre-listrow-content"><span class="lre-listrow-text"><strong class="lre-listrow-title">
            {row.title || sessionDisplayName(row.scope)}</strong>
            <span class="lre-listrow-sub">{when(row.updatedAt)}</span></span></span>
        </button>
      </li>)}
      {!page.problem && !rows?.length && <li>No {titles[kind].toLowerCase()} sessions here.</li>}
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

function Management({ chat, actor }: { chat: string; actor: string }) {
  const app = useApp();
  const read = useRead(() => app.client.call("GET /api/v1/chats/:chat/sessions/standing", { chat }).then(replyOf), [chat, actor]);
  const current = read.value?.sessions.find(s => s.key === actor);
  return current ? <ul class="rpe-plain"><StandingActions chat={chat} session={current} onChanged={read.again}
    onOpenCharacter={id => app.go({ page: "cast", chat, at: [id] })} /></ul>
    : <p>{read.problem ?? (read.loading ? "Reading controls…" : "No standing controls for this actor.")}</p>;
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
    <PageHeader title="Actor Studio" {...(at?.length ? { onBack: () => go(), backLabel: "all sessions" } : {})} />
    {problem && <p role="alert">{problem} <button onClick={retry}>Retry</button></p>}
    {actor || id ? <Selected key={JSON.stringify(at)} {...{ catalog, chat, actor, id, definition: at?.[2], go }} />
      : catalog ? <Library {...{ chat, catalog }} open={go} /> : !problem && <p>Opening Studio…</p>}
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
  const [manage, toggle] = useState(false);
  const limit = useUiSetting("rowsAtOnce");
  const read = useRead<SessionSummary | undefined>(!catalog ? null : async () => {
    if (actor) return (await catalog.listSessions({ kind: "standing", scope: { chat, keyPrefix: actor }, archived: false, limit }))
      .find(row => row.scope.key === actor && row.scope.chat === chat);
    return id ? await catalog.getSession({ id }) ?? undefined : undefined;
  }, [catalog, id, actor, chat, limit]);
  if (read.problem) return <p role="alert">{read.problem}</p>;
  if (!catalog || read.loading) return <p>Opening session…</p>;
  const row = read.value;
  if (!row && (!actor || !definition) || row && row.scope.chat !== chat) return <p>This session is unavailable in this chat.</p>;
  const key = row?.scope.key ?? actor;
  const target = key && definition ? { key, definition, name: sessionDisplayName({ key, definition }) } : undefined;
  return <>
    <RphChatDesk chat={chat} kindFilter={row?.kind === "chat" ? "all" : row?.kind ?? "standing"} scopeFilter="chat"
      initialSessionId={row?.id} initialRow={row ?? undefined} actor={target} onSelect={go} />
    {key && <Button onClick={() => toggle(!manage)}>Standing controls</Button>}
    {key && manage && <Management chat={chat} actor={key} />}
  </>;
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
