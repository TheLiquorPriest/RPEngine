// UX §§1.2, 3.2, 9.2, 10–12, API §11 and CONTRACT §9.3. One library, one selected Read Plane session.
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { RphCatalogClient, RphUiSlots, ReadPlaneSessionClient } from "rp-harness/client";
import { RphChat, RPH_UI_CSS, useConversationRead } from "rp-harness/ui";
import { Action, date, Dialog, id, PageButtons, Problem, query, ReadStatus, StoryPicker, StorySearch, useAction,
  useClient, useGet, usePages, words, type Page, type Story, type StudioClient } from "../system/controls";
import { Activity } from "./Activity";

type Pin = string | { label?: string; snippet?: string; chunkId?: string; [field: string]: unknown };
interface Thread {
  scope: "story" | "general";
  worldId?: string;
  branchId?: string;
  threadId: string;
  sessionId: string;
  title: string;
  createdAt: number;
  pinnedContext: Pin[];
}

export interface AssistantProps {
  catalog: RphCatalogClient;
  client?: StudioClient;
  baseUrl?: string;
  worldId?: string;
  branchId?: string;
  veilOpen?: boolean;
  seatId?: string;
  scope?: "story" | "general";
  threadId?: string;
  drafts?: Map<string, string>;
  onNavigate?(path: string): void;
}
const threads = "/assistant/threads";
const nameOf = (thread: Thread) => words(thread.title, "Assistant Thread · " + date(thread.createdAt));
const pathFor = (story?: Story, threadId?: string) =>
  (story ? "#/w/" + id(story.worldId) + "/b/" + id(story.branchId) : "#") + "/assistant" +
    (threadId ? "/" + id(threadId) : "");

function Pins({ client, thread, story, update }: {
  client: StudioClient; story?: Story; thread: Thread; update(thread: Thread): void;
}) {
  const [pins, choose] = useState<Pin[]>();
  const [text, edit] = useState("");
  const save = useAction();
  const add = (value: string) => {
    if (value.trim()) choose([...new Set([...pins ?? [], value.trim()])]);
    edit("");
  };
  return <>
    <button onClick={() => choose(thread.pinnedContext)}>Pin Context{thread.pinnedContext.length ? " (" + thread.pinnedContext.length + ")" : ""}</button>
    {pins && <Dialog title="Pin Context" close={() => choose(undefined)} busy={save.busy}>
      <fieldset disabled={save.busy} class="stack">
        <p>Keep these notes with this thread.</p>
        <div class="row">{pins.map((pin, i) => <button key={i} type="button"
          onClick={() => choose(pins.filter((_, index) => index !== i))}>
          {words(typeof pin === "string" ? pin : pin.label ?? pin.snippet ?? "", "Note " + (i + 1))} ×</button>)}</div>
        <label class="stack">Note<textarea rows={3} maxLength={512} value={text} onInput={e => edit(e.currentTarget.value)} /></label>
        <button disabled={!text.trim()} onClick={() => add(text)}>Add note</button>
        {story && <StorySearch client={client} story={story} add={(snippet, chunkId) => {
          if (!pins.some(p => typeof p !== "string" && p.chunkId === chunkId)) choose([...pins, { snippet, chunkId }]);
        }} />}
        <button class="primary" disabled={!!text.trim()} onClick={() => save.run(async () => {
          const result = await client.write<Thread>(threads + "/" + id(thread.threadId), { pinnedContext: pins }, undefined, "PATCH");
          update(result);
          choose(undefined);
        })}>Save pins</button>
        <Problem error={save.error} />
      </fieldset>
    </Dialog>}
  </>;
}

// RPH owns the virtual transcript and disclosure state. Its generic summaries have no host slot.
// Label only mounted disclosures using recorded timing, never a duration guessed from render time.
export function useAssistantLabels(client: ReadPlaneSessionClient | undefined) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const area = root.current;
    if (!area || !client) return;
    function describe() {
      const meter = area!.querySelector<HTMLElement>("[data-rph=context-meter]");
      if (meter) meter.dataset.tokens = meter.ariaLabel?.replace(/^Context window, /, "") ?? "";
      for (const label of area!.querySelectorAll(".tool-raw > summary")) {
        if (label.textContent === "Arguments") label.textContent = "Arguments · Technical IDs";
      }
      const docs = client!.getSnapshot().view.docs["rph.provenance"] as { byEntryId?: ReadPlaneSessionClient["provenance"] } | undefined;
      for (const el of area!.querySelectorAll<HTMLElement>("[data-rph=thinking] summary, [data-rph=live-thinking] summary")) {
        const entryId = el.closest<HTMLElement>("[data-rph-entry]")?.dataset.rphEntry;
        const time = entryId && (client!.provenance?.[entryId] ?? docs?.byEntryId?.[entryId])?.durationMs;
        const label = entryId ? typeof time === "number" ? "Thought for " + Math.round(time / 100) / 10 + " s" : "Thought process" : "Thinking…";
        if (el.textContent !== label) el.textContent = label;
      }
    }
    const changes = new MutationObserver(describe);
    changes.observe(area, { subtree: true, childList: true, attributeFilter: ["aria-label"] });
    describe();
    return () => changes.disconnect();
  }, [client]);
  return root;
}

function Conversation({ catalog, thread, library, client, story, drafts, update, undone }: {
  catalog: RphCatalogClient; thread: Thread; library: ComponentChildren; client: StudioClient; story?: Story;
  drafts: Map<string, string>; update(thread: Thread): void; undone: Set<string>;
}) {
  const [attempt, retry] = useState(0);
  return <Selected key={attempt} {...{ catalog, thread, library, client, story, drafts, update, undone }}
    retry={() => retry(n => n + 1)} />;
}

function Selected({ catalog, thread, library, client, story, drafts, update, undone, retry }:
  Parameters<typeof Conversation>[0] & { retry(): void }) {
  const result = useConversationRead(catalog, thread.sessionId);
  const ref = useAssistantLabels(result.client);
  const slots: RphUiSlots<ComponentChildren> = {
    renderSidebarHeader: () => library,
    renderComposerAccessory: () => <Pins {...{ thread, client, story, update }} />,
    renderToolCard: (entry, session, paired) => <Activity {...{ client, story, entry, session, paired, undone }} />,
    renderApprovalPreview: item => <p>{words(String(item.preview?.wordedPreview ?? ""), "Review this request before allowing the change.")}</p>,
  };
  if (!result.client) return <Fallback library={library}>
    {result.error ? <article class="callout" data-tone="warn">
      <h3>Couldn’t open this thread</h3><p>Choose another thread or try again.</p>
      <button onClick={retry}>Retry</button>
      <details><summary>Technical Details</summary>{words(result.error, "The thread is unavailable.")}</details>
    </article> : <ReadStatus label="Conversation" refresh={retry} />}
  </Fallback>;
  return <div ref={ref} class="assistant-chat" onKeyDownCapture={e => {
    if (e.key === "Enter" && e.target instanceof HTMLTextAreaElement && e.target.closest(".compose-wrap")
      && matchMedia("(max-width: 1023px), (pointer: coarse)").matches) e.stopPropagation();
  }}>
    <RphChat mode="assistant" speakerName="Assistant" client={result.client} title={nameOf(thread)}
      drafts={drafts} slots={slots} />
  </div>;
}

function Fallback({ library, children }: { library: ComponentChildren; children?: ComponentChildren }) {
  return <div class="assistant-fallback">
    <nav aria-label="Library">{library}</nav>
    <section class="stack">{children}</section>
  </div>;
}

function ThreadRead({ client, threadId, library, render }: {
  client: StudioClient; threadId: string; library: ComponentChildren; render(thread: Thread): ComponentChildren;
}) {
  const read = useGet<Thread>(client, threads + "/" + id(threadId));
  return read.data ? <>{render(read.data)}</> :
    <Fallback library={library}><ReadStatus {...read} label="Thread" /></Fallback>;
}

function Scoped({ catalog, story, client, initial, drafts, move, available, undone }: {
  catalog: RphCatalogClient; client: StudioClient; story?: Story; initial?: string; drafts: Map<string, string>;
  available?: Story; move(story?: Story, threadId?: string): void; undone: Set<string>;
}) {
  const pages = usePages();
  const scope = story ? "story" : "general";
  const list = useGet<Page<Thread>>(client, threads + query({ ...story, scope, cursor: pages.cursor }));
  const [selected, select] = useState(initial);
  const [revision, replace] = useState<Thread>();
  const [creating, show] = useState(false);
  const [choosing, pick] = useState(false);
  const [target, choose] = useState<Story>();
  const [name, set] = useState("");
  const action = useAction();
  const items = list.data?.items;
  const current = selected ?? items?.[0]?.threadId;
  const thread = revision && revision.threadId === current ? revision : items?.find(row => row.threadId === current);
  useEffect(() => select(initial), [initial]);
  function open(next?: string) {
    select(next);
    move(story, next);
  }
  const library = <div class="assistant-library stack">
    <small class="eyebrow">Assistant</small>
    <div class="row">
      <button aria-pressed={!!story} onClick={() => available ? move(available) : pick(true)}>This Story</button>
      <button aria-pressed={!story} onClick={() => move()}>General</button>
    </div>
    <button class="primary" onClick={() => show(true)}>+ New Thread</button>
    {!items ? <ReadStatus {...list} label="Threads" /> : <>
      {!items.length && <p>Start a thread to keep your notes and replies together.</p>}
      {items.map(row => <button class="assistant-link" key={row.threadId}
        aria-current={current === row.threadId ? "page" : undefined}
        onClick={() => open(row.threadId)}>{nameOf(row)}</button>)}
      <PageButtons {...pages} next={list.data!.nextCursor} move={cursor => {
        if (current) select(current);
        pages.move(cursor);
      }} />
    </>}
    {thread && <Action confirm={'Delete thread “' + nameOf(thread) + '” and its messages?'} perform={async () => {
      await client.write(threads + "/" + id(thread.threadId), {}, undefined, "DELETE");
      list.refresh();
      replace(undefined);
      open();
    }}>Delete thread</Action>}
  </div>;
  const render = (item: Thread) => {
    if (item.scope !== scope || story && (item.worldId !== story.worldId || item.branchId !== story.branchId)) {
      return <Fallback library={library}><p role="alert">Choose a thread from this library.</p></Fallback>;
    }
    return <Conversation key={item.threadId}
      {...{ catalog, story, library, client, drafts, undone }} thread={item} update={replace} />;
  };
  return <>
    {thread ? render(thread) : current ? <ThreadRead {...{ library, client, render }} threadId={current} />
      : <Fallback library={library} />}
    {choosing && <Dialog title="Choose a story" close={() => pick(false)}>
      <StoryPicker client={client} story={target} choose={choose} />
      <button disabled={!target} onClick={() => move(target)}>Open story threads</button>
    </Dialog>}
    {creating && <Dialog title="New thread" close={() => show(false)} busy={action.busy}>
      <form class="stack" onSubmit={e => {
        e.preventDefault();
        void action.run(async () => {
          const created = await client.write<Thread>(threads, { ...story, scope, title: name.trim(), pinnedContext: [] });
          show(false);
          set("");
          pages.reset();
          list.refresh();
          replace(created);
          open(created.threadId);
        });
      }}>
        <label>Thread title<input required maxLength={512} value={name} onInput={e => set(e.currentTarget.value)} /></label>
        <button class="primary" disabled={!name.trim() || action.busy}>Create</button>
        <Problem error={action.error} />
      </form>
    </Dialog>}
  </>;
}

export function AssistantDesk(props: AssistantProps) {
  const client = useClient(props);
  const { worldId, branchId, scope, threadId, catalog } = props;
  const origin = worldId && branchId ? { worldId, branchId } : undefined;
  const [available, remember] = useState(origin);
  const [story, select] = useState(scope === "general" ? undefined : origin);
  const [initial, set] = useState(threadId);
  const drafts = useRef(new Map<string, string>());
  const undone = useRef(new Set<string>());
  useEffect(() => {
    if (origin) remember(origin);
    select(scope === "general" ? undefined : origin);
    set(threadId);
  }, [worldId, branchId, scope, threadId]);
  function move(next?: Story, thread?: string) {
    if (next) remember(next);
    select(next);
    set(thread);
    const path = !next && origin ? pathFor(origin, thread) + "?scope=general" : pathFor(next, thread);
    if (props.onNavigate) props.onNavigate(path);
    else location.hash = path;
  }
  return <section class="assistant-desk" aria-label="Assistant desk">
    <style>{RPH_UI_CSS}</style>
    <Scoped key={JSON.stringify([pathFor(story),props.veilOpen,props.seatId])} {...{ catalog, story, client, initial, move, available }}
      drafts={props.drafts ?? drafts.current} undone={undone.current} />
  </section>;
}
