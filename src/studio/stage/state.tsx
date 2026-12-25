// UX §§1.2, 3.5, 6, 10–12 and API §§1.3, 3. Bound the lifetime of reads,
// drafts, submitted changes and undo receipts to the selected branch.
import { createContext, type ComponentChildren } from "preact";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { getLiveTurnStore } from "../live-store";
import { Dialog } from "../components";
import { ReadStatus, usePages, PageButtons } from "../workshop/state";
import { budgetFault, explain, StudioError, words } from "../workshop/http";
import { createHttpStageClient, enc, query, type Edit, type Interruption, type Mutation, type Page, type StageClient, type StagePostureProps } from "./client";
import type { EntityHead } from "../../kernel/cow/read";

export const human = (value?: string | null, fallback = "Name unavailable") =>
  words(value?.replace(/\b(?:character|ensemble|actor|session):\S+/gi, fallback) ?? "", fallback);
export function title(value?: string) {
  const label = human(value, "Unspecified").replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("-", " ");
  return label[0].toUpperCase() + label.slice(1);
}
export const actorName = (e: Pick<EntityHead, "canonicalName"> | undefined) => human(e?.canonicalName);
export function date(at?: number) {
  if (at == null || !Number.isFinite(new Date(at).getTime())) return "Time unavailable";
  return new Date(at).toLocaleString("en-US", { month: "2-digit", day: "2-digit", year: "numeric",
    hour: "numeric", minute: "2-digit", hour12: true }).replaceAll("\u202f", " ");
}
export const technical = (value: unknown) => JSON.stringify(value, null, 2);
export function ids(values: (string | undefined | null)[]) {
  const present = values.filter(Boolean);
  return !!present.length && <details class="st-ids"><summary>Technical IDs</summary>
    {present.map(v => <code>{v}</code>)}</details>;
}

// A failed turn can have a journal before it has a released chronicle row.
// Only use identifiers supplied by the failed request's own response.
function interruptedTurn(error: unknown): (Interruption & { turnSeq: number }) | undefined {
  if (!(error instanceof StudioError)) return;
  const { details, code } = error.error;
  if (!details || typeof details.artifactId !== "string" || typeof details.turnSeq !== "number") return;
  const { artifactId, turnSeq, seatId, preservedRequestId } = details;
  return {
    artifactId, turnSeq,
    reason: code === "provider_policy_refusal" ? "The provider declined the call. Your draft is preserved." : error.message,
    preservedRequestId: typeof preservedRequestId === "string" ? preservedRequestId : undefined,
    seatFault: typeof seatId === "string" ? { seatId, displayName: human(String(details.displayName ?? ""), "the character") } : undefined,
  };
}

// Reuse the same paged projection while the entity selector and the transfer
// chooser overlap. Never share data across a viewer or invalidation boundary.
function sharedReads(client: StageClient) {
  const requests = new Map<string,{ controller: AbortController; count: number; data: Promise<unknown> }>();
  return async function get<T>(url: string, viewer: string | undefined, epoch: number, signal: AbortSignal) {
    const key = JSON.stringify([url,viewer,epoch]);
    let current = requests.get(key);
    if (!current) {
      const controller = new AbortController();
      current = { controller, count: 0, data: client.get(url,controller.signal,viewer) };
      requests.set(key, current);
    }
    const entry = current;
    entry.count++;
    const release = () => {
      if (!--entry.count) {
        if (requests.get(key) === entry) requests.delete(key);
        if (signal.aborted) entry.controller.abort();
      }
    };
    signal.addEventListener("abort", release, { once: true });
    try { return await entry.data as T; }
    finally {
      signal.removeEventListener("abort", release);
      if (!signal.aborted) release();
    }
  };
}

function useBranch(props: StagePostureProps) {
  const { worldId, branchId } = props;
  const root = "/worlds/" + enc(worldId) + "/branches/" + enc(branchId);
  const client = useMemo(() => props.client ?? createHttpStageClient(props), [props.client,props.seatId,props.veilOpen,worldId,branchId,props.principalKind]);
  const get = useMemo(() => sharedReads(client), [client]);
  const observing = ["live","actors"].includes(props.subRoute ?? "");
  const live = useMemo(() => observing && props.connection ? getLiveTurnStore({
    worldId, branchId, veil: props.veilOpen ? "showrunner" : "down",
  }, props.connection) : undefined, [observing, props.connection, worldId, branchId, props.veilOpen, props.seatId]);
  const [epoch, invalidate] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState<unknown>();
  const [interruption, record] = useState<ReturnType<typeof interruptedTurn>>();
  const [notice, show] = useState<{ summary: string; undoLabel?: string; undo?: () => Promise<void> }>();
  const [edits, history] = useState<Edit[]>([]);
  const running = useRef(false);
  const refresh = () => invalidate(n => n + 1);
  const path = (suffix: string) => suffix.startsWith("/") ? suffix : root + "/" + suffix;
  const media = (sha: string) => "/api/v1" + root + "/media/" + enc(sha) + "?thumbnail=true";
  const watchingLive = !!live;
  const [, publish] = useState(0);
  useLayoutEffect(() => {
    if (!watchingLive || !live) return;
    function boundary() {
      const view=live?.snapshot;
      const run=view?.veil==="showrunner" ? view.runEnvelope : undefined;
      return JSON.stringify([live?.headStateSeq,run?.takeId,run?.pathEpoch,run?.beatIndex,run?.workflowId,
        view?.veil==="showrunner" && view.obligations?.lockedRevision]);
    }
    let current=boundary();
    const release = live.subscribe(() => {
      const next=boundary();
      if (current!==next) {
        current=next;
        refresh();
      }
      publish(live.revision);
    });
    return release;
  }, [live, watchingLive]);
  useLayoutEffect(() => {
    if (watchingLive) return;
    let dirty = false, frame = 0;
    const notify = () => {
      dirty = true;
      if (!document.hidden && !frame) frame = requestAnimationFrame(() => {
        frame = 0;
        if (dirty && !document.hidden) { dirty = false; refresh(); }
      });
    };
    const visible = () => { if (dirty) notify(); };
    const off = client.watch?.(worldId, branchId, notify);
    document.addEventListener("visibilitychange", visible);
    return () => {
      off?.();
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [client, worldId, branchId, watchingLive]);

  // The owner sees a receipt only after the server acknowledges the write.
  async function save<T extends Mutation = Mutation>(suffix: string, body: object, summary: string, method = "POST",
    options: { undo?: string; quiet?: boolean; readOnly?: boolean; afterUndo?(result: Mutation): Promise<void> } = {}): Promise<T | undefined> {
    if (props.readOnly && !options.readOnly) {
      fail(new StudioError({code:"seat_forbidden", message:"Return to the live story to make changes."}));
      return;
    }
    if (running.current) return;
    running.current = true;
    setBusy(true);
    fail(undefined);
    try {
      const result = await client.write<T>(path(suffix), body, undefined, method);
      if (result?.ok === false ||
          (suffix.endsWith("/abort") && result?.aborted === false) || result?.status === "faulted") {
        fail(new StudioError({ code: "internal_fault", message: "The change wasn’t applied. Check the current state before trying again." }));
        return;
      }
      if (suffix.endsWith("/recover")) record(prior => prior?.artifactId === (body as Interruption).artifactId ? undefined : prior);
      if (!options.readOnly && !result?.dryRun) {
        const display = human(result?.wordedSummary, summary);
        const receiptId = !options.undo && result?.receiptId;
        const realityId = result?.realityId;
        if (!options.quiet) show({ summary: display, undo: receiptId ? async () => {
          const restored = await undo(receiptId, false, realityId, options.afterUndo && result.headSeq);
          if (options.afterUndo) await options.afterUndo(restored);
        } : undefined });
        if (receiptId) history(list => [{ summary: display, receiptId, realityId }, ...list]);
        if (options.undo) history(list => list.filter(e => e.receiptId !== options.undo));
        refresh();
      }
      return result;
    } catch (cause) {
      const details = interruptedTurn(cause);
      if (details) record(details);
      fail(cause);
    } finally {
      setBusy(false);
      running.current = false;
    }
  }
  async function undo(receiptId: string, gm = false, realityId?: string, expectedHeadSeq?: number) {
    const result = await save(gm ? "gm/undo" : "receipts/" + enc(receiptId) + "/undo",
      { receiptId: gm ? receiptId : undefined, realityId, expectedHeadSeq }, "Change undone", "POST", { undo: receiptId });
    if (!result) throw Error("Couldn’t undo the change.");
    return result;
  }
  return { ...props, live, client, get, path, epoch, busy: busy || !!props.readOnly, error, interruption, edits, media, refresh, save, undo, notice, show, fail, go: props.onNavigate };
}
const Context = createContext<ReturnType<typeof useBranch> | undefined>(undefined);
export function useStage() {
  const context = useContext(Context);
  if (!context) throw Error("Mount inside Stage.");
  return context;
}
export function StageScope({ props, children }: { props: StagePostureProps; children: ComponentChildren }) {
  const s = useBranch(props);
  const fault = budgetFault(s.error);
  return <Context.Provider value={s}>
    {s.error != null && <div role="alert" class="callout stack" data-tone="warn">
      <p>{fault ? human(fault.blueprintId, "This rule") + " stopped at its safety limit. No world state was changed." : explain(s.error)}</p>
      <div class="row"><button onClick={() => { s.fail(undefined); s.refresh(); }}>Refresh</button>
        <button onClick={() => s.fail(undefined)}>Dismiss</button></div>
    </div>}
    {s.interruption && !((s.subRoute === "forensics" || s.subRoute === "turns") && s.focusId === String(s.interruption.turnSeq)) &&
      <div class="row callout" data-tone="warn">
        <span>Turn #{s.interruption.turnSeq} paused</span>
        <button onClick={() => { s.fail(undefined); s.go("forensics",String(s.interruption!.turnSeq)); }}>Review interrupted turn</button>
      </div>}
    {s.notice && <div class="st-notice row" role="status"><strong>{s.notice.summary}</strong>
      {s.notice.undo && <button disabled={s.busy} onClick={() => void s.notice!.undo!().catch(error => s.fail((cause: unknown) => cause ?? error))}>{s.notice.undoLabel ?? "Undo"}</button>}
      <button class="ghost" aria-label="Dismiss receipt" onClick={() => s.show(undefined)}>×</button></div>}
    {children}
  </Context.Provider>;
}

export function useNarrowScreen(query: string) {
  const [matched, set] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const changed = () => set(mq.matches);
    changed();
    mq.addEventListener("change", changed);
    return () => mq.removeEventListener("change", changed);
  }, [query]);
  return matched;
}

export type Read<T> = { data?: T; error?: unknown; refresh(): void; pending: boolean };
export function useStageRead<T>(suffix?: string, viewer?: string, delay = 0, pinned = false): Read<T> {
  const { get, path, epoch: branchEpoch, fail, veilOpen, seatId } = useStage();
  const epoch = pinned ? 0 : branchEpoch;
  if (veilOpen===false) viewer=seatId;
  const url = suffix && path(suffix);
  // StageScope is keyed by branch, lens and principal. The shell can replace
  // its client at each new head without invalidating a pinned revision.
  const identity = useMemo(() => ({}), [url, viewer]);
  const [attempt, retry] = useState(0);
  const [result, set] = useState<{ identity: object; data?: T; error?: unknown; epoch: number; attempt: number }>();
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const signal = controller.signal;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function read() {
      try {
        const data = await get<T>(url!, viewer, epoch, signal);
        if (!signal.aborted) set({ identity, data, epoch, attempt });
      } catch (error) {
        if (signal.aborted) return;
        // A failed refresh must not unmount an in-progress edit. A changed
        // viewer, an auth failure or a deleted resource must drop the old view.
        if (result?.identity === identity && result.data &&
            (error instanceof TypeError || error instanceof StudioError && error.error.code === "internal_fault")) {
          fail(error);
          set({ identity, data: result.data, epoch, attempt });
        } else set({ identity, error, epoch, attempt });
      }
    }
    function start() {
      if (document.hidden) return;
      document.removeEventListener("visibilitychange", start);
      if (delay) timer = setTimeout(() => void read(), delay);
      else void read();
    }
    document.addEventListener("visibilitychange", start);
    start();
    return () => { document.removeEventListener("visibilitychange", start); clearTimeout(timer); controller.abort(); };
  }, [identity, epoch, attempt, delay, pinned ? undefined : get]);
  const current = result?.identity === identity ? result : undefined;
  return { ...current, pending: current?.epoch !== epoch || current?.attempt !== attempt, refresh: () => retry(n => n + 1) };
}
export function Status({ read, label }: { read: Read<unknown>; label: string }) {
  return <><ReadStatus label={label} error={read.error} refresh={read.refresh} />
    {read.error instanceof StudioError && ids([read.error.error.code])}</>;
}
export function Empty({ children, action }: { children: ComponentChildren; action?: ComponentChildren }) {
  const { refresh } = useStage();
  return <div class="empty stack"><p>{children}</p><div>{action ?? <button onClick={refresh}>Refresh</button>}</div></div>;
}
export function Confirm({ label, target, accept }: { label: string; target: string; accept(): void }) {
  const [opened, open] = useState(false);
  const { busy } = useStage();
  return <><button class="danger" disabled={busy} onClick={() => open(true)}>{label}</button>
    {opened && <Dialog title={label + " “" + human(target, "this entry") + "”?"} close={() => open(false)}>
      <div class="row"><button onClick={() => open(false)}>Cancel</button>
        <button class="danger" disabled={busy} onClick={() => { open(false); accept(); }}>Confirm {label}</button></div>
    </Dialog>}</>;
}
export function Segments<T extends string>({ items, current, change }: {
  items: readonly T[]; current: T; change(value: T): void;
}) {
  return <div class="row st-segments">{items.map(item =>
    <button aria-pressed={current === item} onClick={() => change(item)}>{item}</button>)}</div>;
}
export function useList<T>(route: string, params: Record<string, string | number | undefined> = {}, delay = 0) {
  const pages = usePages();
  const read = useStageRead<Page<T>>(query(route, { ...params, cursor: pages.cursor }), undefined, delay);
  return { ...read, reset: pages.reset, pagination: <PageButtons {...pages} next={read.data?.nextCursor ?? null} /> };
}
export function Selection({ label, list, value, select, filter }: {
  label: string; list: "cast" | "entities" | "places"; value?: string; select(id: string, item: EntityHead): void;
  filter?(item: EntityHead): boolean;
}) {
  const [search, set] = useState("");
  const read = useList<EntityHead>(list, { q: search.trim(), limit: 50 }, search ? 180 : 0);
  const items = read.data?.items.filter(e => !filter || filter(e));
  return <div class="row">
    <input type="search" aria-label={"Find " + label} placeholder={"Find " + label} value={search}
      onInput={e => { set(e.currentTarget.value); read.reset(); }} />
    {items ? <select aria-label={label} value={value ?? ""} onChange={e => {
      const match = items.find(item => item.entityId === e.currentTarget.value);
      if (match) select(match.entityId, match);
    }}>
      <option value="" disabled>{items.length ? "Choose " + label : "No matches on this page"}</option>
      {items.map(e => <option value={e.entityId}>{actorName(e)}</option>)}
    </select> : <Status label={label} read={read} />}{read.pagination}
  </div>;
}
