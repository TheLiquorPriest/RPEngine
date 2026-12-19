// 4.1.1 PLAN §2A, W3–W4. Borrow RPH's responsive studio, library, virtual
// transcript, task graph and writer. RPE selects the domain and scope.
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { RphChat, useCatalogSnapshot, useConversationRead, useSessionSnapshot } from "rp-harness/ui";
import { formatShortDate, isRawMachineTitle, type CatalogClient, type EntryProvenance, type HostModelInfo, type RphChatMode, type RphSessionClient, type SessionSummary } from "rp-harness/client";
import { useUiSetting } from "../ui-settings";
import { useApp } from "../app";
import { errorWords } from "../words";
import { useCatalogRevision, useDeskTheme, useRpeDaemon } from "./use-rpe-daemon";
import { EvidencePicker, withEvidence, type Pins } from "./evidence-picker";
import { humanName } from "./actors";
import { rpeSlots } from "./slots";

type Scope = "chat" | "none" | "all";
type Kind = "assistant" | "standing" | "story" | "job" | "bootstrap" | "all";
export interface DeskProps {
  chat: string | null;
  kindFilter: Kind;
  mode?: RphChatMode;
  speakerName?: string;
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

export function threadTitle(row: SessionSummary) {
  return isRawMachineTitle(row.title) ? `Assistant Thread · ${formatShortDate(row.createdAt || row.updatedAt)}` : row.title.trim();
}

export function sharedModelList(read: () => Promise<HostModelInfo[]>) {
  let request: Promise<HostModelInfo[]> | undefined;
  return () => request ??= read().catch(error => {
    request = undefined;
    throw error;
  });
}

// Both the transcript and composer need the same session-scoped model list.
// Share the lookup, including while the native composer mounts.
function useModels(session?: RphSessionClient, speaker?: string) {
  const [resolved, set] = useState<{ session: RphSessionClient; models: HostModelInfo[] }>();
  const client = useMemo(() => {
    if (!session) return;
    const client = { ...session };
    if (session.listModels) client.listModels = sharedModelList(() => session.listModels!());
    if (!speaker) return client;
    // A standing conversation is one actor's desk. Company rooms and the
    // other participants belong on the actor-filtered stage in Live.
    let previous: ReturnType<typeof session.getSnapshot> | undefined;
    let scoped: ReturnType<typeof session.getSnapshot>;
    client.getSnapshot = () => {
      const snapshot = session.getSnapshot();
      if (previous !== snapshot) {
        previous = snapshot;
        const id = snapshot.view.conversation.id;
        const actors = snapshot.actors.filter(a => a.conversationId === id).map(a => ({ ...a, name: speaker }));
        scoped = { ...snapshot, actors, rooms: [],
          pendingApprovals: snapshot.pendingApprovals.filter(p => p.conversationId === undefined || p.conversationId === id),
          pendingQuestions: snapshot.pendingQuestions.filter(p => p.conversationId === undefined || p.conversationId === id) };
      }
      return scoped;
    };
    if ("provenance" in session) {
      const entries = session.provenance as Record<string, EntryProvenance>;
      return { ...client, provenance: new Proxy(entries, {
        get(target, key: string) {
          const entry = target[key];
          return entry && !humanName(entry.actorName) ? { ...entry, actorName: speaker } : entry;
        },
      }) };
    }
    return client;
  }, [session, speaker]);
  useEffect(() => {
    if (!client?.listModels) return;
    let active = true;
    void client.listModels().then(models => {
      if (active) set({ session: client, models });
    }).catch(() => undefined);
    return () => { active = false; };
  }, [client]);
  return { client, models: resolved && resolved.session === client ? resolved.models : undefined };
}

function ActorContext({ client, models }: { client: RphSessionClient; models?: HostModelInfo[] }) {
  const { view, contextInventory: { tokens, capacity } } = useSessionSnapshot(client);
  const model = (view.docs["pi.agent"] as { model?: { modelId?: string; provider?: string } } | undefined)?.model;
  const provider = model?.provider?.replace(/^connection:/, "");
  const selected = models?.find(m => m.modelId === model?.modelId && (m.provider.replace(/^connection:/, "") === provider || m.targetProvider === provider));
  const source = [selected?.connectionName, selected?.name, provider].find(name => name && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(name));
  const words = [source, model?.modelId].filter(word => word && word !== "seat");
  if (tokens != null && capacity != null) words.push(`${tokens.toLocaleString("en-US")} / ${capacity.toLocaleString("en-US")} tokens`);
  return words.length ? <small class="rpe-context">{words.join(" · ")}</small> : null;
}

type Borrowed = { conversation: RphSessionClient; title: string };

export function RphChatDesk(props: DeskProps | Borrowed) {
  return "conversation" in props ? <SidecarDesk {...props} /> : <CatalogDesk {...props} />;
}

function SidecarDesk({ conversation, title }: Borrowed) {
  const root = useDeskTheme();
  const { client } = useApp();
  const drafts = useRef(new Drafts());
  const view = useModels(conversation, title);
  return <div ref={root} class="rpe-rph-desk">
    <ActorContext client={view.client!} models={view.models} />
    <RphChat client={view.client!} mode="actor" speakerName={title} models={view.models}
      title={title} drafts={drafts.current} slots={rpeSlots(client)} />
  </div>;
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
  const [attempt, retryRead] = useState(0);
  const source = useMemo(() => catalog && { ...catalog }, [catalog, attempt]);
  const opened = useConversationRead(source, active?.id);
  // A run can start elsewhere while the reader is idle. A running worker
  // alone does not imply active work, so confirm via the bounded Read Plane.
  useEffect(() => {
    const reader = opened.client;
    if (!catalog || !active || !reader?.isReadOnly) return;
    const stamp = () => {
      const { sessions, workers } = catalog.getSnapshot();
      return [workers[active.id]?.status, sessions.find(row => row.id === active.id)?.updatedAt].join("/");
    };
    let last = stamp(), busy = false, closed = false;
    const changed = async () => {
      if (busy || closed || client.visible?.get() === false || !reader.isReadOnly || stamp() === last) return;
      busy = true;
      try {
        do {
          last = stamp();
          const read = await reader.refreshRead();
          if (!closed && read?.activeRun) await reader.ensureLive();
        } while (!closed && client.visible?.get() !== false && reader.isReadOnly && last !== stamp());
      } catch { if (!closed) fail("This conversation could not be refreshed."); }
      finally { busy = false; }
    };
    const off = catalog.subscribe(changed);
    const wake = client.visible?.subscribe(visible => { if (visible) void changed(); });
    return () => { closed = true; off(); wake?.(); };
  }, [catalog, client, active?.id, opened.client]);
  const problem = daemon.problem || error || (opened.error && "This conversation could not be opened.");
  const locked = !!initial && !assistant;
  const query = sessionQuery(kind, chat, scope, pageSize);
  const request = JSON.stringify(query);
  const rows = page?.request === request && page.catalog === catalog ? page.rows : [];
  useEffect(() => {
    choose(initial);
    if (scopeFilter !== scope || !initial) {
      earlier(undefined);
      show(undefined);
    }
    setScope(scopeFilter);
  }, [initial, chat, scopeFilter]);

  useEffect(() => {
    if (!catalog || !daemon.active) return;
    const controller = new AbortController();
    const { signal } = controller;
    load(true);
    fail("");
    const valid = (row: SessionSummary) => inScope(row, chat, scope, kind)
      && (!actor || row.scope.key === actor.key);
    async function read() {
      // An explicit selection is a point lookup even beyond the visible page.
      // List older catalog slices on demand only. A sparse slice may be empty.
      const cached = page && page.catalog === catalog && page.revision === revision && page.request === request && page.before === before;
      if (cached && active && (!id || active.id === id)) { load(false); return; }
      const batch = cached || locked ? [] : await catalog!.listSessions({ ...query, before });
      signal.throwIfAborted();
      const visible = cached ? rows : batch.filter(valid);
      // A newer thread arriving while hidden must not replace the open one.
      const target = id ?? (page && (page.catalog !== catalog || page.revision !== revision) ? active?.id : undefined);
      const known = props.initialRow?.id === target ? props.initialRow : undefined;
      if (!cached) {
        setPage({ catalog: catalog!, revision, request, before, rows: visible });
        more(batch.length === pageSize ? batch.at(-1) : undefined);
      }
      const row = target ? visible.find(s => s.id === target) ?? known ?? await catalog!.getSession({ id: target }) : visible[0];
      signal.throwIfAborted();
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
  }, [catalog, client, daemon.active, request, id, locked, actor?.key, before, props.initialRow, revision, attempt]);

  function select(target: string, filter = scope) {
    if (filter === scope && !target && !problem) return;
    fail("");
    choose(target || undefined);
    if (target && filter === scope) show(rows.find(row => row.id === target));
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
      setPage(page => page && !page.before ? { ...page, rows: [row, ...page.rows.filter(r => r.id !== row.id)].slice(0, pageSize) } : undefined);
      name("");
      return row;
    } finally { pending(false); }
  }

  const start = () => void create(title).then(row => select(row.id), e => {
    if (e?.name !== "AbortError") fail(errorWords(e));
  });
  const retry = () => { fail(""); if (catalog) retryRead(n => n + 1); else daemon.retry(); };
  const speakerName = props.speakerName || actor?.name;
  const { client: session, models } = useModels(opened.client, props.mode === "actor" ? speakerName : undefined);
  const [, redraw] = useState(0);
  const pins = useMemo<Pins>(() => new Map(), [active?.id, chat]);
  const refresh = () => redraw(value => value + 1);
  const writer = useMemo(() => session && props.evidence && active?.scope.chat
    ? withEvidence(session, pins, refresh) : session, [session, pins, props.evidence, active?.scope.chat]);
  const scopeHeader = () => <div class="rpe-scope">
    <div role="group" aria-label="Thread scope">
      {chat && <button aria-pressed={scope === "chat"} onClick={() => select("", "chat")}>This Chat</button>}
      <button aria-pressed={scope === "none"} onClick={() => select("", "none")}>General</button>
    </div>
    {before && <button onClick={() => earlier(undefined)}>Newest</button>}
    {next && <button onClick={() => earlier({ id: next.id, updatedAt: next.updatedAt })}>Earlier threads</button>}
  </div>;
  const problemLine = problem && <div role="alert">{problem} <button onClick={retry}>Retry</button>
    {id && assistant && <button onClick={() => select("")}>All threads</button>}</div>;
  const studio = (library?: Parameters<typeof RphChat>[0]["library"]) => {
    if (!session || !active || !writer) return <div class="rpe-opening">
      {library && <nav aria-label="Library" class="rpe-desk-empty">
        {scopeHeader()}
        <form onSubmit={e => { e.preventDefault(); start(); }}>
          <input aria-label="Thread title" placeholder="Thread title" value={title} onInput={e => name(e.currentTarget.value)} />
          <button disabled={busy}>+ New</button>
        </form>
        {rows.map(row => <button key={row.id} aria-current={row.id === id ? "page" : undefined}
          onClick={() => select(row.id)}>{threadTitle(row)}</button>)}
      </nav>}
      <section class="rpe-desk-empty">
        {problemLine || (loading || !catalog || active ? <p role="status">Opening conversation…</p> :
          actor ? <button onClick={start} disabled={busy}>Start standing session</button> :
          <p>{assistant ? "Start a new thread or select one from the library." : "No session here."}</p>)}
      </section>
    </div>;
    if (assistant) drafts.current.carry(active, session.getSnapshot().view.conversation.id);
    const slots = rpeSlots(client);
    if (assistant) slots.renderSidebarHeader = scopeHeader;
    slots.renderHeaderBadges = snapshot => {
      const writing = snapshot.view.conversation.id;
      return <>{props.badges}
        {props.evidence && active.scope.chat && <EvidencePicker key={JSON.stringify([active.id, writing])}
          client={client} chat={active.scope.chat} pins={pins.get(writing) ?? []}
          update={items => { pins.set(writing, items); refresh(); }} />}
        {props.sideSlot && <button aria-expanded={details} onClick={() => expand(!details)}>{details ? "Hide details" : "Details"}</button>}
      </>;
    };
    const heading = assistant ? threadTitle(active) : speakerName || (isRawMachineTitle(active.title) ? "Conversation" : active.title);
    return <>
      {problemLine}
      {props.mode === "actor" && <ActorContext client={writer} models={models} />}
      <RphChat key={active.id} client={writer} title={heading} mode={props.mode ?? (assistant ? "assistant" : "studio")}
        speakerName={speakerName} models={models} drafts={drafts.current} slots={slots} library={library} />
    </>;
  };
  return <div ref={root} class="rpe-rph-desk" data-kind={kind}>
    {props.topSlot}
    {details && props.sideSlot && <div class="rpe-inline-details">{props.sideSlot}</div>}
    {assistant && catalog
      ? <Library chat={chat} scope={scope} catalog={catalog} rows={rows} current={active?.id} select={select} create={create}>{studio}</Library>
      : studio()}
  </div>;
}
