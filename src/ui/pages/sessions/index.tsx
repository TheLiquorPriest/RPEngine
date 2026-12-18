// Sessions (plan §11, §14): a chat's sessions as the Author's working memory between turns. Each scene of the story is a session, newest first,
// open or closed, with the turn that closed it and whether the close was his; the chat's standing sessions (an agent that lives across turns,
// each by its key) sit apart, said plainly to live as long as the chat; the sessions of the sub-agents, jobs and talks it ran sit beneath the
// turn that started them. The list sits beside the session open at desktop width and gives way to it, with Back, on a phone; the open
// session is in the address (`sessions/<id>`). What each carries, its compactions, Close and Compact now are in `open.tsx`.

import type { ComponentChildren } from "preact";
import { RphChatDesk } from "../../rph/desk";
import { useState } from "preact/hooks";
import type { HousekeepingPreviewReply, HousekeepingReply, SessionShown, StandingSessionSummary, StoryItemRow } from "../../../shared/api";
import { sessionDisplayName, standingRoleOf } from "../../../shared/session-name";
import { useApp } from "../../app";
import { Badge, Button, Disclosure, Empty, PageHeader } from "../../../frontend/components";
import type { PageEntry } from "../../page-entry";
import { usePaged, useRead } from "../../reading";
import { useUiSetting } from "../../ui-settings";
import { counted, cut, errorWords, when } from "../../words";
import { MeasurementSection } from "./measurement";
import { closingWords, parentWords, SessionOpen } from "./open";
import { HousekeepingView, StandingSessionCard } from "./standing";
import { replyOf } from "../../client";

export { parentWords } from "./open";
export { HANDOFF_PROMPT, HOUSEKEEPING_AFTER_UPDATE_WORDS, HOUSEKEEPING_BY_HAND_WORDS, HousekeepingView, sessionDoingWords, sessionLargestWords, sessionLastTidyWords, sessionSizeWords, StandingSessionCard } from "./standing";

/** The scenes' own names by their id, from the story record's timeline. */
export type SceneNames = ReadonlyMap<string, string>;

function words(item: StoryItemRow, most: number): string | null {
  for (const key of ["name", "title", "summary"]) {
    const value = item.fields[key];
    if (typeof value === "string" && value.trim() !== "") return cut(value, most);
  }
  return null;
}

/** A session's name: a scene's by the record's own word, standing sessions by played person or lane, the rest by their agent and kind. */
export function sessionName(session: SessionShown, scenes: SceneNames, ordinal: number): string {
  if (session.kind === "scene") return (session.scene === undefined ? undefined : scenes.get(session.scene)) ?? `Scene ${ordinal}`;
  if (session.kind === "standing") return sessionDisplayName({ displayName: session.displayName, key: session.key, agent: session.agent, isUnderstudy: session.isUnderstudy });
  return `${sessionDisplayName({ agent: session.agent ?? session.kind })}, ${session.kind === "agent" ? "a sub-agent's run" : session.kind === "job" ? "a job's run" : "a talk"}`;
}

function SessionLine(props: { session: SessionShown; name: string; open: boolean; onOpen(): void }) {
  const { session } = props;
  return (
    <li class="lre-listrow">
      <button type="button" class="lre-listrow-hit" onClick={props.onOpen} data-session-line={session.id} aria-current={props.open ? "page" : undefined}>
        <span class="lre-listrow-content">
          <span class="lre-listrow-text">
            <span class="lre-listrow-title">{props.name}</span>
            <span class="lre-listrow-sub lre-num">
              {counted(session.turns, "turn")} · opened {when(session.opened)}
              {session.state === "closed" ? ` · ${closingWords(session)}` : ""}
              {session.from === undefined ? "" : " · forked"}
              {parentWords(session) === "" ? "" : ` · ${parentWords(session)}`}
            </span>
          </span>
          <span class="lre-inline">
            {session.offPath === true ? <Badge>off the path</Badge> : null}
            {session.compactAsked === true ? <Badge tone="warn">compaction asked</Badge> : null}
            {session.kind === "standing" ? <Badge tone="pos">lives with the chat</Badge> : <Badge tone={session.state === "open" ? "pos" : undefined}>{session.state}</Badge>}
          </span>
        </span>
      </button>
    </li>
  );
}

export interface SessionsViewProps {
  chat?: string;
  sessions: readonly SessionShown[];
  standing?: readonly StandingSessionSummary[];
  housekeeping?: {
    preview: HousekeepingPreviewReply;
    busy: "hand" | "ask" | null;
    result: HousekeepingReply | null;
    problem: string | null;
    onRun(how: "hand" | "ask"): void;
  };
  scenes: SceneNames;
  openId: string | null;
  loading: boolean;
  problem: string | null;
  onOpen(id: string | null): void;
  onOpenCharacter?(characterId: string): void;
  onStandingChanged?(): void;
  /** The selected conversation above the session controls. */
  studio?: ComponentChildren;
  onMore?(): void;
  children?: ComponentChildren;
  /** Below the sessions: the session measurement (`measurement.tsx`), whichever session is open. */
  measurement?: ComponentChildren;
}

/** Scenes newest first; the standing sessions by their keys; then the other sessions grouped under the turn that started them. */
export function groupSessions(sessions: readonly SessionShown[]): { scenes: SessionShown[]; standing: SessionShown[]; others: { turn: string | null; sessions: SessionShown[] }[] } {
  const scenes = sessions.filter((s) => s.kind === "scene").sort((a, b) => b.opened - a.opened);
  const standing = sessions.filter((s) => s.kind === "standing").sort((a, b) => ((a.key ?? a.id) < (b.key ?? b.id) ? -1 : 1));
  const by = new Map<string | null, SessionShown[]>();
  for (const s of sessions.filter((x) => x.kind !== "scene" && x.kind !== "standing").sort((a, b) => b.opened - a.opened)) {
    const turn = s.parent === undefined || "owner" in s.parent ? null : (s.parent.turn ?? null);
    by.set(turn, [...(by.get(turn) ?? []), s]);
  }
  return { scenes, standing, others: [...by].map(([turn, list]) => ({ turn, sessions: list })) };
}

export function SessionsView(props: SessionsViewProps) {
  const groups = groupSessions(props.sessions);
  const ordinals = new Map(props.sessions.filter((s) => s.kind === "scene").sort((a, b) => a.opened - b.opened).map((s, i) => [s.id, i + 1]));
  return (
    <div class="lre-stack rpe-page" data-page="sessions">
      <PageHeader
        title="Sessions"
        subtitle="What the Author remembers between turns, scene by scene."
        {...(props.openId === null ? {} : { onBack: () => props.onOpen(null), backLabel: "all sessions" })}
      />
      {props.studio}
      {props.problem === null ? null : <p class="rpe-line" data-sessions-problem>{props.problem}</p>}
      {props.housekeeping === undefined ? null : <HousekeepingView {...props.housekeeping} />}
      {props.standing === undefined || props.standing.length === 0 || props.chat === undefined ? null : (
        <div class="lre-stack" data-standing-cards>
          <h3 class="lre-section-title">Standing sessions</h3>
          <ul class="rpe-plain lre-stack">
            {props.standing.map((s) => (
              <StandingSessionCard
                key={s.key}
                chat={props.chat!}
                session={s}
                onOpenCharacter={props.onOpenCharacter}
                onChanged={() => props.onStandingChanged?.()}
              />
            ))}
          </ul>
        </div>
      )}
      <div class="rpe-files-split" data-open={props.openId === null ? "no" : "yes"}>
        <div class="rpe-files-browser lre-stack">
          {props.sessions.length === 0 && !props.loading ? (
            <Empty icon="layers" title="No session yet">
              <span>A session opens with the first turn of a scene.</span>
            </Empty>
          ) : (
            <>
              <ul class="lre-list" data-scenes>
                {groups.scenes.map((s) => (
                  <SessionLine key={s.id} session={s} name={sessionName(s, props.scenes, ordinals.get(s.id) ?? 0)} open={props.openId === s.id} onOpen={() => props.onOpen(s.id)} />
                ))}
              </ul>
              {groups.standing.length === 0 ? null : (
                <div class="lre-stack" data-standing-sessions>
                  <h3 class="lre-section-title">Standing sessions</h3>
                  <p class="rpe-meta">Each is an agent that lives across turns: it goes on from its own work and keeps the words said to it until it takes them. It lives as long as the chat, and cannot be removed on its own yet; Storage shows what each keeps.</p>
                  <ul class="lre-list">
                    {groups.standing.map((s) => (
                      <SessionLine key={s.id} session={s} name={sessionName(s, props.scenes, 0)} open={props.openId === s.id} onOpen={() => props.onOpen(s.id)} />
                    ))}
                  </ul>
                </div>
              )}
              {groups.others.map((g) => (
                // The app's one disclosure: its label a line of its own above the group's rows, which sit in its body below it.
                <Disclosure key={g.turn ?? "none"} summary={`${g.turn === null ? "Started by you, or by no turn" : "Started in a turn"} · ${counted(g.sessions.length, "session")}`}>
                  <ul class="lre-list" data-under={g.turn ?? "none"}>
                    {g.sessions.map((s) => (
                      <SessionLine key={s.id} session={s} name={sessionName(s, props.scenes, 0)} open={props.openId === s.id} onOpen={() => props.onOpen(s.id)} />
                    ))}
                  </ul>
                </Disclosure>
              ))}
            </>
          )}
          {props.onMore && <Button busy={props.loading} onClick={props.onMore}>More sessions</Button>}
          {props.loading ? <p class="lre-muted rpe-line">Reading the sessions…</p> : null}
        </div>
        {props.openId === null ? null : <div class="lre-stack rpe-open-session">{props.children}</div>}
      </div>
      {props.measurement}
    </div>
  );
}

function ChatSessions(props: { chat: string; at: readonly string[] | undefined }) {
  const app = useApp();
  const { chat } = props;
  const [changed, setChanged] = useState<ReadonlyMap<string, SessionShown>>(new Map());
  const [standingTick, setStandingTick] = useState(0);
  const [hkBusy, setHkBusy] = useState<"hand" | "ask" | null>(null);
  const [hkResult, setHkResult] = useState<HousekeepingReply | null>(null);
  const [hkProblem, setHkProblem] = useState<string | null>(null);
  const perPage = useUiSetting("rowsAtOnce");
  const titleChars = useUiSetting("titleChars");
  const list = usePaged((cursor) => app.client.call("GET /api/v1/chats/:chat/sessions", { chat }, { query: { limit: perPage, ...(cursor === undefined ? {} : { cursor }) } }), [chat]);
  const standingRead = useRead(() => app.client.call("GET /api/v1/chats/:chat/sessions/standing", { chat }).then(replyOf), [chat, standingTick]);
  const definitions = useRead(() => app.client.call("GET /api/v1/agents", {}, { query: { chat } }), [chat]);
  const hkPreviewRead = useRead(() => app.client.call("GET /api/v1/chats/:chat/sessions/housekeeping", { chat }).then(replyOf), [chat, standingTick]);
  const story = useRead(() => app.client.call("GET /api/v1/chats/:chat/story", { chat }).then((answer) => replyOf(answer)), [chat]);
  const scenes: SceneNames = new Map((story.value?.timeline.scene.items ?? []).flatMap((item) => {
    const name = words(item, titleChars);
    return name === null ? [] : [[item.id, name] as const];
  }));
  const runHousekeeping = (how: "hand" | "ask"): void => {
    if (hkBusy !== null) return;
    setHkBusy(how);
    setHkProblem(null);
    app.client
      .call("POST /api/v1/chats/:chat/sessions/housekeeping", { chat }, { body: { how, preview: false } })
      .then(replyOf)
      .then(
        (res) => {
          setHkBusy(null);
          setHkResult(res);
          setStandingTick((n) => n + 1);
        },
        (error: unknown) => {
          setHkBusy(null);
          setHkProblem(errorWords(error));
        },
      );
  };
  const key = props.at?.[0] === "actor" ? props.at[1] : undefined;
  const standing = standingRead.value?.sessions.find(row => row.key === key);
  const lanes = definitions.value?.agents.filter(agent => agent.standing && !agent.off
    && standingRoleOf({ definition: agent.name }) !== "person"
    && !standingRead.value?.sessions.some(row => row.definition === agent.name));
  const openId = key ? standing?.session || null : props.at?.[0] ?? null;
  const actor = standing ? { key: standing.key, definition: standing.definition, name: sessionDisplayName(standing) }
    : key && props.at?.[2] && standingRead.value ? { key, definition: props.at[2], name: sessionDisplayName({ key }) } : undefined;
  const items = list.items.map((s) => changed.get(s.id) ?? s);
  const open = openId === null ? null : (items.find((s) => s.id === openId) ?? null);
  const go = (id: string | null): void => app.go({ page: "sessions", chat, at: id === null ? [] : [id] });
  return (
    <SessionsView
      chat={chat}
      sessions={items}
      onMore={list.more ? list.older : undefined}
      studio={openId || actor ? <RphChatDesk key={openId ?? key} chat={chat} scopeFilter="chat"
        kindFilter={actor ? "standing" : "all"} actor={actor} initialSessionId={openId ?? undefined}
        badges={actor?.name} onSelect={id => { if (id) { setStandingTick(n => n + 1); go(id); } }} />
        : standingRead.value && lanes?.length ? <div class="lre-inline rpe-wrap">
          {lanes.map(lane => <Button key={lane.name} onClick={() =>
            app.go({ page: "sessions", chat, at: ["actor", lane.name, lane.name] })}>
            Open {sessionDisplayName({ definition: lane.name })} in Studio
          </Button>)}
        </div> : null}
      standing={standingRead.value?.sessions}
      housekeeping={hkPreviewRead.value == null ? undefined : { preview: hkPreviewRead.value, busy: hkBusy, result: hkResult, problem: hkProblem, onRun: runHousekeeping }}
      scenes={scenes}
      openId={openId}
      loading={list.loading}
      problem={list.problem ?? standingRead.problem}
      onOpen={go}
      onOpenCharacter={(characterId) => app.go({ page: "cast", chat, at: [characterId] })}
      onStandingChanged={() => setStandingTick((n) => n + 1)}
      measurement={<MeasurementSection chat={chat} />}
    >
      {open === null ? (
        <p class="lre-muted rpe-line">{list.loading ? "Reading the sessions…" : "Session details are outside this page."}</p>
      ) : (
        <SessionOpen
          key={open.id}
          chat={chat}
          session={open}
          onChanged={(next) => setChanged((held) => new Map(held).set(next.id, next))}
          onTurn={(turn) => app.go({ page: "turns", chat, at: [turn] })}
        />
      )}
    </SessionsView>
  );
}

/** The page: a chat's sessions with the measurement below them, or with no chat open the measurement alone (its reports are the user's, not a chat's). */
export function SessionsPage(props: { chat: string | null; at: readonly string[] | undefined }) {
  if (props.chat !== null) return <ChatSessions chat={props.chat} at={props.at} />;
  return (
    <div class="lre-stack rpe-page" data-page="sessions">
      <PageHeader title="Sessions" subtitle="Open a chat to see its sessions. The session measurement needs none." />
      <MeasurementSection chat={null} />
    </div>
  );
}

export const entry: PageEntry = { id: "sessions", title: "Sessions", icon: "layers", shells: ["web", "drawer"], needsChat: false, withChat: true, often: false, order: 35, render: (route) => <SessionsPage chat={route.chat ?? null} at={route.at} /> };
