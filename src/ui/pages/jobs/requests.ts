import { useEffect, useRef, useState } from "preact/hooks";
import { useApp } from "../../app";
import type { Timers } from "../../roads";
import { RpeError } from "../../client";
import { useUiSetting } from "../../ui-settings";
import { errorWords } from "../../words";

/** Each bounded read has its own deadline and releases its timer on navigation. */
export function deadline(timers: Timers, ms: number, request: AbortController) {
  const timer = timers.setTimeout(() => request.abort(new RpeError(408, "unavailable")), ms);
  function release() {
    timers.clearTimeout(timer);
    request.signal.removeEventListener("abort", release);
  }
  request.signal.addEventListener("abort", release);
  return release;
}

/** One bounded request per mounted reader or control. */
export function useJobRequest(lifetime?: AbortSignal) {
  const { timers, client } = useApp();
  const ms = useUiSetting("startMs");
  const current = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    const abort = () => current.current?.abort();
    lifetime?.addEventListener("abort", abort, { once: true });
    return () => {
      lifetime?.removeEventListener("abort", abort);
      abort();
    };
  }, [client, lifetime]);
  return async function request<T>(send: (signal: AbortSignal) => Promise<T>, show: (value: T) => void, fail: (words: string) => void) {
    if (current.current || lifetime?.aborted) return;
    const controller = new AbortController();
    current.current = controller;
    const release = deadline(timers, ms, controller);
    try {
      const result = await send(controller.signal);
      controller.signal.throwIfAborted();
      show(result);
    } catch (error) {
      if (!controller.signal.aborted || controller.signal.reason?.status === 408) fail(errorWords(error));
    } finally {
      release();
      current.current = undefined;
    }
  };
}

export function useJobRead<T>(ask: ((signal: AbortSignal) => Promise<T>) | null, deps: readonly unknown[]) {
  const { timers, client } = useApp();
  const ms = useUiSetting("startMs");
  const [revision, update] = useState(0);
  const [result, set] = useState<{ value: T | null; problem: string | null; loading: boolean }>({ value: null, problem: null, loading: !!ask });
  useEffect(() => {
    set({ value: null, problem: null, loading: !!ask });
    if (!ask) return;
    const request = new AbortController();
    const release = deadline(timers, ms, request);
    let alive = true;
    ask(request.signal).then(value => {
      request.signal.throwIfAborted();
      if (alive) set({ value, problem: null, loading: false });
    }).catch(error => {
      if (alive) set({ value: null, problem: errorWords(error), loading: false });
    }).finally(release);
    return () => {
      alive = false;
      request.abort();
    };
  }, [client, timers, ms, !!ask, revision, ...deps]);
  return { ...result, again: () => update(n => n + 1) };
}
