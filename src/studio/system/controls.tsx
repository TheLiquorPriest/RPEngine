// UX §§1, 9–12 and API §§1–2. Shared owner controls, bounded reads and story selection.
import type { RphCatalogClient } from "rp-harness/client";
import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { Dialog } from "../components/interactive-primitives";
import { collectionPage, type CollectionPage, explain, studioRequests, words } from "../workshop/http";
import { PageButtons, ReadStatus, useAction, usePages, useRead } from "../workshop/state";

export { Dialog, PageButtons, ReadStatus, explain, useAction, usePages, useRead, words };
export type StudioClient = ReturnType<typeof studioRequests> & {
  importWorld?(file: File): Promise<World>;
  worldExportUrl?(worldId: string, includeHistory: boolean): string;
};
export type Story = { worldId: string; branchId: string };
export type SectionProps = { client: StudioClient; story?: Story; catalog?: RphCatalogClient; baseUrl?: string };
export type Page<T> = { items: T[]; nextCursor: string | null };
export const id = encodeURIComponent;
export const branch = ({ worldId, branchId }: Story) => "/worlds/" + id(worldId) + "/branches/" + id(branchId);
export const storyHome = (story?: Story) => story ? "#/w/" + id(story.worldId) + "/b/" + id(story.branchId) : "#";
export const count = (value: number) => value.toLocaleString("en-US");
export const date = (at: number) => new Date(at).toLocaleDateString("en-US", {
  year: "numeric", month: "2-digit", day: "2-digit",
});
export const stamp = (at: number) => date(at) + ", " + new Date(at).toLocaleTimeString("en-US", {
  hour: "numeric", minute: "2-digit", hour12: true,
});
export const effort = (value: string) => value === "xhigh" ? "XHigh" : value.charAt(0).toUpperCase() + value.slice(1);
export const title = (label: string, fallback = "Untitled") => effort(words(label, fallback));
export function query(params: Record<string, string | boolean | number | undefined>) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  return search.size ? "?" + search : "";
}

export function createSystemClient(baseUrl = ""): StudioClient {
  const http = studioRequests(baseUrl);
  const base = baseUrl.replace(/\/+$/, "") + "/api/v1/worlds/";
  return {
    ...http,
    worldExportUrl: (worldId, include) => base + id(worldId) + "/export" +
      query({ includeChronicle: include, includeBranches: include }),
    async importWorld(file) {
      const { csrfToken } = await http.get<{ csrfToken: string }>("/auth/session");
      const response = await fetch(base + "import", { method: "POST", credentials: "same-origin",
        headers: { "content-type": "application/octet-stream", "x-rpe-csrf": csrfToken }, body: file });
      if (!response.ok) throw Error("Import failed");
      return await response.json() as World;
    },
  };
}

export function useClient({ client, baseUrl = "" }: { client?: StudioClient; baseUrl?: string }) {
  return useMemo(() => client ?? createSystemClient(baseUrl), [client, baseUrl]);
}

export function useGet<T>(client: StudioClient, path: string, delay = 0) {
  return useRead(signal => client.get<T>(path, signal), [client, path], delay);
}

// Only watch while this surface is visible. Keep the last successful sample on a slow or failed refresh.
export function useWatch<T>(client: StudioClient, path: string, period: number | false, delay = 0) {
  const [attempt, retry] = useState(0);
  const [hidden, hide] = useState(document.hidden);
  const [sample, set] = useState<{ client: StudioClient; path: string; data?: T; error?: unknown }>();
  const previous = useRef<{ client: StudioClient; path: string; attempt: number; period: number | false } | undefined>(undefined);
  const visible = sample?.client === client && sample.path === path ? sample : undefined;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let interval: ReturnType<typeof setInterval> | undefined;
    const controller = new AbortController();
    let running = false;
    const prior = previous.current;
    previous.current = { client, path, attempt, period };
    const same = prior?.client === client && prior.path === path;
    let started = !!(same && prior.period && !period && visible && prior.attempt === attempt);
    async function read() {
      if (running || document.hidden || controller.signal.aborted) return;
      running = true;
      started = true;
      try {
        const data = await client.get<T>(path, controller.signal);
        if (!controller.signal.aborted) set({ client, path, data });
      } catch (error) {
        if (!controller.signal.aborted) set(old => ({ client, path, error,
          data: old?.client === client && old.path === path ? old.data : undefined }));
      } finally {
        running = false;
      }
    }
    const resume = () => {
      hide(document.hidden);
      clearTimeout(timer);
      clearInterval(interval);
      if (document.hidden) return;
      if (period || !started) void read();
      if (period) interval = setInterval(read, period);
    };
    if (delay && !same) timer = setTimeout(resume, delay);
    else resume();
    document.addEventListener("visibilitychange", resume);
    return () => {
      controller.abort();
      clearTimeout(timer);
      clearInterval(interval);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [client, path, period, attempt, delay]);
  return { ...visible, hidden, refresh: () => retry(n => n + 1) };
}

export function Problem({ error }: { error?: unknown }) {
  return error ? <p role="alert">{explain(error)}</p> : null;
}

export function Action({ children, perform, confirm, primary, disabled, done }: {
  children: ComponentChildren; perform(): Promise<unknown>; confirm?: string; primary?: boolean; disabled?: boolean;
  done?: string;
}) {
  const [ask, show] = useState(false);
  const [message, set] = useState("");
  const action = useAction();
  const run = () => action.run(async () => {
    set("");
    await perform();
    show(false);
    if (done) set(done);
  });
  return <>
    <button type="button" class={confirm ? "danger" : primary ? "primary" : undefined} disabled={disabled || action.busy}
      onClick={() => confirm ? show(true) : void run()}>{action.busy ? "Working…" : children}</button>
    {message && <small role="status">{message}</small>}
    {ask ? <Dialog title={confirm!} busy={action.busy} close={() => show(false)}>
      <div class="row"><button type="button" disabled={action.busy} onClick={() => show(false)}>Cancel</button>
        <button type="button" class="danger" disabled={action.busy} onClick={run}>Confirm</button></div>
      <Problem error={action.error} />
    </Dialog> : <Problem error={action.error} />}
  </>;
}

export function Choice<T extends string>({ label, value, options, onChange, required = false }: {
  label: string; value: T; options: readonly (readonly [T, string])[]; onChange(value: T): void; required?: boolean;
}) {
  return <label>{label}<select value={value} required={required} onChange={e => onChange(e.currentTarget.value as T)}>
    {options.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
  </select></label>;
}

export function Checks({ label, selected, change }: { label: string; selected: boolean; change(value: boolean): void }) {
  return <label class="row"><input type="checkbox" checked={selected} onChange={e => change(e.currentTarget.checked)} />{label}</label>;
}

export function Search({ label, value, change }: { label: string; value: string; change(value: string): void }) {
  return <label>{label}<input type="search" value={value} onInput={e => change(e.currentTarget.value)} /></label>;
}

export type World = { worldId: string; title: string };
export function WorldPicker({ client, choose, value }: { client: StudioClient; value: string; choose(id: string): void }) {
  const pages = usePages();
  const worlds = useGet<CollectionPage<World>>(client, "/worlds" + query({ cursor: pages.cursor }));
  if (!worlds.data) return <ReadStatus {...worlds} label="Worlds" />;
  const {items,nextCursor}=collectionPage(worlds.data);
  return <>
    <Choice label="World" required value={value} onChange={choose}
      options={[["", "Choose a world"], ...items.map(w => [w.worldId, words(w.title, "Untitled world")] as const)]} />
    {!items.length && <a href="#/worlds">Open the World Library</a>}
    <PageButtons {...pages} next={nextCursor}
      move={cursor => { choose(""); pages.move(cursor); }} />
  </>;
}

function BranchPicker({ client, worldId, choose, value }: {
  client: StudioClient; worldId: string; value: string; choose(id: string): void;
}) {
  const pages = usePages();
  const branches = useGet<CollectionPage<{ branchId: string; label: string; disposition: string }>>(client,
    "/worlds/" + id(worldId) + "/branches" + query({ cursor: pages.cursor }));
  if (!branches.data) return <ReadStatus {...branches} label="Story branches" />;
  const {items,nextCursor}=collectionPage(branches.data);
  return <>
    <Choice label="Story branch" required value={value} onChange={choose}
      options={[["", "Choose a story"], ...items.filter(b => b.disposition === "live")
        .map(b => [b.branchId, words(b.label, "Story branch")] as const)]} />
    <PageButtons {...pages} next={nextCursor}
      move={cursor => { choose(""); pages.move(cursor); }} />
  </>;
}

export function StoryPicker({ client, story, choose }: SectionProps & { choose(story?: Story): void }) {
  const [worldId, select] = useState(story?.worldId ?? "");
  return <div class="sys-grid">
    <WorldPicker client={client} value={worldId} choose={value => { select(value); choose(); }} />
    {worldId && <BranchPicker key={worldId} client={client} worldId={worldId} value={story?.branchId ?? ""}
      choose={branchId => choose(branchId ? { worldId, branchId } : undefined)} />}
  </div>;
}

export type EntityChoice = { entityId: string; canonicalName: string; kind: string };
export function EntityPicker({ client, story, kind, label, choose }: SectionProps & {
  story: Story; kind?: string; label: string; choose(value: EntityChoice): void;
}) {
  const [text, set] = useState("");
  const [open, show] = useState(false);
  const pages = usePages();
  const path = branch(story) + "/entities" + query({ kind, q: text.trim(), cursor: pages.cursor, limit: 12 });
  const results = useRead(signal => open ? client.get<Page<EntityChoice>>(path,signal) : Promise.resolve(undefined),
    [open,client,path], text ? 180 : 0);
  return <details onToggle={e => show(e.currentTarget.open)} open={open}>
    <summary>{label}</summary>
    {open && <div class="stack">
      <Search label="Search by name" value={text} change={t => { set(t); pages.reset(); }} />
      {!results.data ? <ReadStatus {...results} label={label} /> : <>
        {!results.data.items.length && <small>No matching names.</small>}
        <div class="row">{results.data.items.map(item => <button type="button" key={item.entityId}
          onClick={() => { choose(item); show(false); }}>{words(item.canonicalName,"Unnamed")} · {title(item.kind)}</button>)}</div>
        <PageButtons {...pages} next={results.data.nextCursor} />
      </>}
    </div>}
  </details>;
}

export function StorySearch({ client, story, add }: SectionProps & { story: Story; add(label: string, chunkId: string): void }) {
  const [text, set] = useState("");
  const pages = usePages();
  const hits = useRead(signal => text.trim() ? client.write<Page<{ snippet: string; chunkId: string }>>(
    branch(story) + "/search", { query: text.trim(), cursor: pages.cursor, limit: 10 }, signal) : Promise.resolve(undefined),
    [client, story.worldId, story.branchId, text, pages.cursor], 250);
  return <>
    <Search label="Search this story" value={text} change={v => { set(v); pages.reset(); }} />
    {!!text.trim() && (hits.data ? <>
      {hits.data.items.map(hit => <button type="button" key={hit.chunkId} onClick={() => add(hit.snippet, hit.chunkId)}>
        {words(hit.snippet, "Story passage")}</button>)}
      {!hits.data.items.length && <p>No matching passages. Try a different phrase.</p>}
      <PageButtons {...pages} next={hits.data.nextCursor} />
    </> : <ReadStatus {...hits} label="Story passages" />)}
  </>;
}
