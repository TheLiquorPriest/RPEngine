// UX-SPEC §§1.2, 10–11. Keep reads scoped to the visible selection and prevent repeated submissions.
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { explain } from "./http";

// Remount the subtree that owns local inputs and in-flight actions when its subject changes.
export function useRevision(subject: unknown) {
  const revision = useRef({ subject, key: 0 });
  if (revision.current.subject !== subject) revision.current = { subject, key: revision.current.key + 1 };
  return revision.current.key;
}

export function useRead<T>(load: (signal: AbortSignal) => Promise<T>, deps: readonly unknown[], delay = 0) {
  const [attempt, retry] = useState(0);
  const request = useMemo(() => load, [...deps, attempt]);
  const [result, set] = useState<{ request: typeof load; data?: T; error?: unknown }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const run = async () => {
      try {
        const data = await request(signal);
        if (!signal.aborted) set({ request, data });
      } catch (error) {
        if (!signal.aborted) set({ request, error });
      }
    };
    const timer = delay ? setTimeout(() => void run(), delay) : undefined;
    if (!delay) void run();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [request, delay]);
  return { ...(result?.request === request ? result : {}), refresh: () => retry(n => n + 1) };
}

export function useAction() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  async function run(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e : new Error());
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { run, busy, error };
}

export function ReadStatus({ error, refresh, label }: { error?: unknown; refresh(): void; label: string }) {
  if (error) return <aside class="callout" data-tone="warn">
    <h4>{label} unavailable</h4><p role="alert">{explain(error)}</p>
    <div class="row"><button onClick={refresh}>Retry</button></div>
  </aside>;
  return <div class="stack studio-placeholder" role="status" aria-label={"Loading " + label} aria-busy="true">
    <div /><div /><div />
  </div>;
}

export function PageButtons({ previous, next, move }: {
  previous: boolean; next: string | null; move(cursor?: string): void;
}) {
  return (previous || next) ? <div class="row">
    {previous && <button type="button" onClick={() => move()}>Previous</button>}
    {next && <button type="button" onClick={() => move(next)}>Next</button>}
  </div> : null;
}

export function usePages() {
  const [cursors, set] = useState<string[]>([]);
  return { cursor: cursors.at(-1), previous: !!cursors.length, reset: () => set([]),
    move: (cursor?: string) => set(cursor ? [...cursors, cursor] : cursors.slice(0, -1)) };
}
