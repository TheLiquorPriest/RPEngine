// Single-flight, trailing-throttled route read for the Live page: loads immediately on mount,
// when its primary key (`resetDeps`, e.g. `chat`) changes, or on explicit `again()`, while
// coalescing bursts of live-event signal updates (`signalDeps`, e.g. `watched.model.touched`)
// so at most one request is in flight and refetches run at most once per `throttleMs` (750 ms).

import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { NoSuchRoute } from "../../client";
import type { Reading } from "../../reading";
import type { Timers } from "../../roads";
import { errorWords } from "../../words";

/** Minimum interval between signal-driven refetches on the Live page. */
export const LIVE_REFETCH_THROTTLE_MS = 750;

const DEFAULT_TIMERS: Timers = {
  now: () => Date.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

function sameDeps(a: readonly unknown[] | null, b: readonly unknown[]): boolean {
  return a !== null && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
}

interface FlightState {
  alive: boolean;
  gen: number;
  inFlight: boolean;
  pending: boolean;
  pendingImmediate: boolean;
  lastStartedAt: number;
  hasStarted: boolean;
  timer: unknown;
  timerGen: number;
}

/**
 * Reads `ask` immediately on mount and whenever `resetDeps` change, and coalesces updates to
 * `signalDeps` with single-flight + `throttleMs` trailing throttling. Cleans up any pending
 * timer on unmount or reset.
 */
export function useThrottledRead<T>(
  ask: () => Promise<T>,
  resetDeps: readonly unknown[],
  signalDeps: readonly unknown[],
  timers?: Timers,
  throttleMs: number = LIVE_REFETCH_THROTTLE_MS,
): Reading<T> {
  const [shown, setShown] = useState<{ value: T | null; problem: string | null; loading: boolean }>({
    value: null,
    problem: null,
    loading: true,
  });
  const [tooOld, setTooOld] = useState<NoSuchRoute | null>(null);
  const latestAsk = useRef(ask);
  latestAsk.current = ask;
  const latestTimers = useRef<Timers>(timers ?? DEFAULT_TIMERS);
  latestTimers.current = timers ?? DEFAULT_TIMERS;
  const throttleRef = useRef(throttleMs);
  throttleRef.current = throttleMs;

  const flight = useRef<FlightState>({
    alive: true,
    gen: 0,
    inFlight: false,
    pending: false,
    pendingImmediate: false,
    lastStartedAt: 0,
    hasStarted: false,
    timer: null,
    timerGen: 0,
  });

  const clearTimer = useCallback((): void => {
    const f = flight.current;
    f.timerGen += 1;
    if (f.timer !== null) {
      latestTimers.current.clearTimeout(f.timer);
      f.timer = null;
    }
  }, []);

  const runNow = useCallback((): void => {
    const f = flight.current;
    if (!f.alive) return;
    clearTimer();
    if (f.inFlight) {
      f.pending = true;
      return;
    }
    const clock = latestTimers.current;
    const myGen = f.gen;
    f.inFlight = true;
    f.pending = false;
    f.pendingImmediate = false;
    f.hasStarted = true;
    f.lastStartedAt = clock.now();
    setShown((held) => ({ ...held, loading: true }));
    const scheduleNext = (): void => {
      if (!f.alive || f.gen !== myGen) return;
      if (f.pendingImmediate) {
        f.pendingImmediate = false;
        f.pending = false;
        runNow();
        return;
      }
      if (!f.pending) return;
      f.pending = false;
      const wait = Math.max(0, throttleRef.current - (latestTimers.current.now() - f.lastStartedAt));
      if (wait === 0) {
        runNow();
        return;
      }
      const myTimerGen = ++f.timerGen;
      f.timer = latestTimers.current.setTimeout(() => {
        if (!f.alive || f.gen !== myGen || f.timerGen !== myTimerGen) return;
        f.timer = null;
        runNow();
      }, wait);
    };
    latestAsk.current().then(
      (value) => {
        if (!f.alive || f.gen !== myGen) return;
        f.inFlight = false;
        setShown({ value, problem: null, loading: false });
        scheduleNext();
      },
      (error: unknown) => {
        if (!f.alive || f.gen !== myGen) return;
        f.inFlight = false;
        setShown((held) => ({ value: held.value, problem: errorWords(error), loading: false }));
        if (error instanceof NoSuchRoute) setTooOld(error);
        scheduleNext();
      },
    );
  }, [clearTimer]);

  const requestThrottled = useCallback((): void => {
    const f = flight.current;
    if (!f.alive) return;
    if (f.inFlight) {
      f.pending = true;
      return;
    }
    if (f.timer !== null) return;
    const elapsed = f.hasStarted ? latestTimers.current.now() - f.lastStartedAt : Number.POSITIVE_INFINITY;
    const wait = Math.max(0, throttleRef.current - elapsed);
    if (wait === 0) {
      runNow();
      return;
    }
    const myGen = f.gen;
    const myTimerGen = ++f.timerGen;
    f.timer = latestTimers.current.setTimeout(() => {
      if (!f.alive || f.gen !== myGen || f.timerGen !== myTimerGen) return;
      f.timer = null;
      runNow();
    }, wait);
  }, [runNow]);

  const startFresh = useCallback((): void => {
    const f = flight.current;
    f.gen += 1;
    clearTimer();
    f.inFlight = false;
    f.pending = false;
    f.pendingImmediate = false;
    f.hasStarted = false;
    runNow();
  }, [clearTimer, runNow]);

  const prevReset = useRef<readonly unknown[] | null>(null);
  const prevSignal = useRef<readonly unknown[] | null>(null);

  useEffect(() => {
    flight.current.alive = true;
    return () => {
      flight.current.alive = false;
      flight.current.gen += 1;
      clearTimer();
    };
  }, [clearTimer]);

  useEffect(() => {
    const resetChanged = !sameDeps(prevReset.current, resetDeps);
    const signalChanged = !sameDeps(prevSignal.current, signalDeps);
    prevReset.current = resetDeps;
    prevSignal.current = signalDeps;
    if (resetChanged) startFresh();
    else if (signalChanged) requestThrottled();
  }, [...resetDeps, ...signalDeps, startFresh, requestThrottled]);

  const again = useCallback((): void => {
    const f = flight.current;
    if (!f.alive) return;
    clearTimer();
    if (f.inFlight) {
      f.pendingImmediate = true;
      return;
    }
    runNow();
  }, [clearTimer, runNow]);

  if (tooOld !== null) throw tooOld;
  return { ...shown, again };
}
