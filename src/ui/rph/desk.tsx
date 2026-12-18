// 4.1.1 PLAN §2A, W3–W4. Borrow RPH's responsive studio, library, virtual
// transcript, task graph and writer. RPE selects the domain and scope.
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { RphChat, useCatalogSnapshot } from "rp-harness/ui";
import type { CatalogClient, RphSessionClient, SessionSummary } from "rp-harness/client";
import { useUiSetting } from "../ui-settings";
import { useApp } from "../app";
import { errorWords } from "../words";
import { useCatalogRevision, useConversation, useDeskTheme, useRpeDaemon } from "./use-rpe-daemon";
import { EvidencePicker, withEvidence, type Pins } from "./evidence-picker";
import { rpeSlots } from "./slots";

type Scope = "chat" | "none" | "all";
type Kind = "assistant" | "standing" | "story" | "job" | "bootstrap" | "all";
export interface DeskProps {
  chat: string | null;
  kindFilter: Kind;
  scopeFilter: Scope;
  initialSessionId?: string;
  initialRow?: SessionSummary;
  actor?: { key: string; definition: string; name: string };
  evidence?: boolean;
  badges?: ComponentChildren;
  topSlot?: ComponentChildren;
  sideSlot?: ComponentChildren;
  onSelect?(id: string, scope: Scope): void;
}

export function inScope(row: SessionSummary, chat: string | null, scope: Scope, kind: Kind) {
  return (kind === "all" || row.kind === (kind === "bootstrap" ? "job" : kind))
    && (scope === "all" || (scope === "none" ? !row.scope.chat : !!chat && chat === row.scope.chat));
}

export function sessionQuery(kind: Kind, chat: string | null, scope: Scope, limit: number) {
  return { archived: false, limit, kind: kind === "all" ? undefined : kind === "bootstrap" ? "job" as const : kind,
    scope: scope === "all" ? undefined : scope === "none" || !chat ? { chatNone: true } : { chat } };
}

// Preserve composer drafts when the drawer sleeps or the page is reloaded.
// The kit keys them by [session, conversation] and deletes on acknowledgment.
class Drafts extends Map<string, string> {
  // Read an earlier Assistant draft only for the original root and scope.
  // Acknowledgment or an explicit clear leaves the old storage untouched.
  carry(row: SessionSummary, root: number) {
    const key = JSON.stringify([row.id, root]);
    try {
      if (this.has(key) || localStorage.getItem("rpe:rph:" + key) !== null) return;
      const raw = localStorage.getItem("rpe:assistant-draft:" + (row.scope.legacyId || row.id));
      if (!raw) return;
      const draft = JSON.parse(raw);
      if (typeof draft?.text === "string" && (!draft.of || draft.of === (row.scope.chat || "none")))
        super.set(key, draft.text);
    } catch { /* Storage unavailable. */ }
  }
  override get(key: string) {
    if (!super.has(key)) {
      try {
        const draft = localStorage.getItem("rpe:rph:" + key);
        if (draft) super.set(key, draft);
      } catch { /* Storage unavailable. */ }
    }
    return super.get(key);
  }
  override set(key: string, text: string) {
    try { localStorage.setItem("rpe:rph:" + key, text); } catch { /* Keep in memory. */ }
    return super.set(key, text);
  }
  override delete(key: string) {
    try { localStorage.setItem("rpe:rph:" + key, ""); } catch { /* Storage unavailable. */ }
    return super.delete(key);
  }
}

function Library({ catalog, rows, select, current, create, children, chat, scope }: {
  chat: string | null; scope: Scope;
  catalog: CatalogClient; rows: SessionSummary[]; current?: string;
  select(id: string): void; create(title: string): Promise<SessionSummary>;
  children(library: { catalog: CatalogClient; current?: string; select(id: string): void }): ComponentChildren;
}) {
  const snapshot = useCatalogSnapshot(catalog);
  const filtered = useMemo(() => ({ ...snapshot, sessions: rows }), [snapshot, rows]);
  const scoped = {
    ...catalog,
    getSnapshot: () => filtered,
    async listSessions(query: Parameters<CatalogClient["listSessions"]>[0]) {
      const page = await catalog.listSessions({ ...query, ...sessionQuery("assistant", chat, scope, query.limit ?? (rows.length || 1)) });
      return page.filter(row => inScope(row, chat, scope, "assistant"));
    },
    createSession: ({ title = "" }: { title?: string }) => create(title),
  };
  return <>{children({ catalog: scoped, current, select })}</>;
}

type Borrowed = { conversation: RphSessionClient; title: string; chat: string; direct: boolean };

export function RphChatDesk(props: DeskProps | Borrowed) {
  return "conversation" in props ? <SidecarDesk {...props} /> : <CatalogDesk {...props} />;
}

function SidecarDesk({ conversation, title, chat, direct }: Borrowed) {
  const root = useDeskTheme();
  const { client } = useApp();
  const drafts = useRef(new Drafts());
  return <div ref={root} class="rpe-rph-desk">
    <RphChat client={conversation} title={title} drafts={drafts.current} slots={rpeSlots(client, chat, direct)} />
  </div>;
}

function ActiveWriter({ id, select }: { id: number; select(id: number): void }) {
  useLayoutEffect(() => select(id), [id]);
  return null;
}

function CatalogDesk(props: DeskProps) {
  const { client } = useApp();
  const { chat, actor, kindFilter: kind, initialSessionId: initial, scopeFilter } = props;
  const assistant = kind === "assistant";
  const pageSize = useUiSetting("rowsAtOnce");
  const [scope, setScope] = useState(scopeFilter);
  const [id, choose] = useState(initial);
  const [selected, show] = useState<SessionSummary>();
  const [loading, load] = useState(true);
  const [error, fail] = useState("");
  const [busy, pending] = useState(false);
  const [title, name] = useState("");
  const [before, earlier] = useState<{ id: string; updatedAt: number }>();
  const [next, more] = useState<SessionSummary>();
  const [page, setPage] = useState<{ catalog: CatalogClient; revision?: string; request: string; before: typeof before; rows: SessionSummary[] }>();
  const [details, expand] = useState(false);
  const root = useDeskTheme();
  const daemon = useRpeDaemon(client);
  const { catalog } = daemon;
  const revision = useCatalogRevision(assistant && !before ? catalog : undefined, "assistant", scope === "chat" ? chat : null);
  const drafts = useRef(new Drafts());
  const lifetime = useRef<AbortSignal | undefined>(undefined);
  // A catalog notification can be the echo of our own creation. It must
  // not cancel the result before the new thread can be selected.
  useLayoutEffect(() => {
    const owner = new AbortController();
    lifetime.current = owner.signal;
    return () => owner.abort();
  }, [catalog, chat, scope, id, actor?.key]);
  const active = selected && inScope(selected, chat, scope, kind) && (!id || selected.id === id) ? selected : undefined;
  const opened = useConversation(catalog, active?.id);
  const problem = daemon.problem || error || opened?.error;
  const locked = !!initial && !assistant;
  const query = sessionQuery(kind, chat, scope, pageSize);
  const request = JSON.stringify(query);
  const rows = page?.request === request ? page.rows : [];
  useEffect(() => {
    choose(initial);
    if (scopeFilter !== scope || !initial) {
      earlier(undefined);
      show(undefined);
    }
    setScope(scopeFilter);
  }, [initial, chat, scopeFilter]);

  useEffect(() => {
    if (!catalog) return;
    const controller = new AbortController();
    const { signal } = controller;
    load(true);
    fail("");
    const valid = (row: SessionSummary) => inScope(row, chat, scope, kind)
      && (!actor || row.scope.key === actor.key || row.id === initial);
    async function read() {
      // An explicit selection is a point lookup even beyond the visible page.
      // List older catalog slices on demand only. A sparse slice may be empty.
      const cached = page && page.catalog === catalog && page.revision === revision && page.request === request && page.before === before;
      const batch = cached || locked ? [] : await catalog!.listSessions({ ...query, before });
      signal.throwIfAborted();
      const visible = cached ? rows : batch.filter(valid);
      // A newer thread arriving while hidden must not replace the open one.
      const target = id ?? (page && (page.catalog !== catalog || page.revision !== revision) ? active?.id : undefined);
      const known = props.initialRow?.id === target ? props.initialRow : undefined;
      const row = target ? visible.find(s => s.id === target) ?? known ?? await catalog!.getSession({ id: target }) : visible[0];
      signal.throwIfAborted();
      if (!cached) {
        setPage({ catalog: catalog!, revision, request, before, rows: visible });
        more(batch.length === pageSize ? batch.at(-1) : undefined);
      }
      if (target && (!row || !valid(row))) {
        show(undefined);
        throw Error("This session is unavailable in the selected scope.");
      }
      if (!before || target || !selected) show(row ?? undefined);
      load(false);
    }
    void read().catch(e => {
      if (!signal.aborted) { fail(errorWords(e)); load(false); }
    });
    return () => controller.abort();
  }, [catalog, client, request, id, locked, actor?.key, before, props.initialRow, revision]);

  function select(target: string, filter = scope) {
    if (filter === scope && !target && !problem) return;
    choose(target || undefined);
    if (!target || filter !== scope) {
      setScope(filter);
      show(undefined);
      setPage(undefined);
      earlier(undefined);
    }
    props.onSelect?.(target, filter);
  }

  async function create(title: string) {
    if (!catalog || busy) throw Error("Wait for the connection.");
    const owner = lifetime.current;
    pending(true);
    try {
      const { user } = await client.call("GET /api/v1/status/session", {}, { signal: owner });
      owner?.throwIfAborted();
      const context: Record<string, string> = { user };
      if (chat && scope !== "none") context.chat = chat;
      if (actor) Object.assign(context, { key: actor.key, definition: actor.definition });
      const row = await catalog.createSession({ title: title.trim() || actor?.name || "New thread",
        kind: actor ? "standing" : "assistant", scope: context });
      owner?.throwIfAborted();
      earlier(undefined);
      setPage(undefined);
      name("");
      return row;
    } finally { pending(false); }
  }

  const start = () => void create(title).then(row => select(row.id), e => {
    if (e?.name !== "AbortError") fail(errorWords(e));
  });
  const retry = () => { fail(""); daemon.retry(); };
  const session = opened?.client;
  const [writing, setWriting] = useState<number>();
  const [, redraw] = useState(0);
  const pins = useMemo<Pins>(() => new Map(), [active?.id, chat]);
  const refresh = () => redraw(value => value + 1);
  const writer = useMemo(() => session && props.evidence && active?.scope.chat
    ? withEvidence(session, pins, refresh) : session, [session, pins, props.evidence, active?.scope.chat]);
  const studio = (library?: Parameters<typeof RphChat>[0]["library"]) => {
    if (!session || !active || !writer) return null;
    if (assistant) drafts.current.carry(active, session.getSnapshot().view.conversation.id);
    const slots = rpeSlots(client, active.scope.chat || null, daemon.direct, props.badges);
    const badges = slots.renderHeaderBadges;
    if (props.evidence) slots.renderHeaderBadges = snapshot => <>
      {badges?.(snapshot)}<ActiveWriter id={snapshot.view.conversation.id} select={setWriting} />
    </>;
    return <RphChat key={active.id} client={writer} title={active.title || actor?.name || "Conversation"}
      drafts={drafts.current} slots={slots} library={library} />;
  };
  return <div ref={root} class="rpe-rph-desk" data-kind={kind}>
    {props.topSlot}
    {(assistant || props.sideSlot || props.evidence) && <div class="rpe-desk-bar">
      {assistant && <>
        <strong>Assistant</strong>
        {chat && <div role="group" aria-label="Thread scope">
          <button aria-pressed={scope === "chat"} onClick={() => select("", "chat")}>Chat</button>
          <button aria-pressed={scope === "none"} onClick={() => select("", "none")}>No chat</button>
        </div>}
        {before && <button onClick={() => earlier(undefined)}>Newest</button>}
        {next && <button onClick={() => earlier({ id: next.id, updatedAt: next.updatedAt })}>Earlier threads</button>}
      </>}
      {props.evidence && active?.scope.chat && session && writing !== undefined &&
        <EvidencePicker key={JSON.stringify([active.id, writing])} client={client} chat={active.scope.chat}
          pins={pins.get(writing) ?? []} update={items => { pins.set(writing, items); refresh(); }} />}
      {props.sideSlot && <details class="rpe-desk-side" onToggle={e => expand(e.currentTarget.open)}>
        <summary>{details ? "Hide details" : "Details"}</summary>
      </details>}
    </div>}
    {details && props.sideSlot && <div class="rpe-inline-details">{props.sideSlot}</div>}
    {problem && <div role="alert">{problem} <button onClick={retry}>Retry</button>
      {id && assistant && <button onClick={() => select("")}>All threads</button>}</div>}
    {session && active && catalog ? assistant
      ? <Library chat={chat} scope={scope} catalog={catalog} rows={rows} current={active.id} select={select} create={create}>{studio}</Library>
      : studio() : (!problem && (loading || !catalog || active ? <p role="status">Opening conversation…</p> :
      <div class="rpe-desk-empty">
        <h2>{actor?.name || (scope === "none" ? "No chat" : "This chat")}</h2>
        {rows.map(row => <button key={row.id} onClick={() => select(row.id)}>{row.title}</button>)}
        {(assistant || actor) && <form onSubmit={e => { e.preventDefault(); start(); }}>
          {assistant && <input aria-label="Thread title" placeholder="Thread title" value={title} onInput={e => name(e.currentTarget.value)} />}
          <button disabled={busy}>{actor ? "Start standing session" : "New thread"}</button>
        </form>}
      </div>))}
  </div>;
}
