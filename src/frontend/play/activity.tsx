// The chat's running line links to Live. A separate press confirms a Stop of that exact turn.
// A failed run links to its turn and keeps the existing Resume and More ways controls.

import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { HALTED_CHIP } from "../../shared/state-view";
import type { Activity } from "../../shared/turn-activity";
import { Icon } from "../../ui/icons";
import { useSelect } from "../../ui/store";
import { useUiSetting } from "../../ui/ui-settings";
import { type App, useApp } from "../app";

/** How long a turn has run, including clocks ahead of the page's. */
export function elapsedText(ms: number): string {
  const s = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} m ${String(s % 60).padStart(2, "0")} s`;
}

const capital = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1);

/** Keep concurrent work visible even while a question takes priority. */
export function runningWords(activity: Activity): { text: string; warn: boolean } {
  const waiting = activity.waiting;
  const lanes = activity.lanes?.map(({ lane, count }) => {
    const name = lane === null ? "Unassigned" : lane === "gm" ? "GM" : capital(lane);
    return count > 1 ? `${name} ×${count}` : name;
  });
  const work = [activity.phase && capital(activity.phase), lanes?.join(", ")].filter(Boolean).join(" · ") || activity.label;
  const first = waiting ? `Waiting on you (${waiting.count}) · ${waiting.first}` : work;
  return { text: activity.beside ? `${first} · +${activity.beside} beside` : first, warn: !!waiting };
}

/** The chat's activity line, redrawn at the page's tick while it runs. */
export function useActivity(): { activity: Activity | null; now: number } {
  const app = useApp();
  const tickMs = useUiSetting("tickMs");
  const activity = useSelect(app.sync, (state) => state.activity);
  const [now, setNow] = useState(() => Date.now());
  const running = activity?.state === "running";
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), tickMs);
    return () => clearInterval(timer);
  }, [running, tickMs]);
  return { activity, now };
}

/** Where a failed run is read: its turn's page, or the Live page where the turn is not known. */
function failureRoute(activity: Activity) {
  return activity.turn === null ? { page: "live", chat: activity.chatId } : { page: "turns", chat: activity.chatId, at: [activity.turn] };
}

function current(app: App, observed: Activity): boolean {
  const { chatId, activity } = app.sync.get();
  return !!observed.target && activity?.target === observed.target && chatId === observed.chatId &&
    activity.chatId === chatId && activity.state === "running" && activity.cancellable === true &&
    !!observed.turn && activity.turn === observed.turn && !!observed.run && activity.run === observed.run;
}

/**
 * What the engine is doing now ("Fill · GM, Cast 1 m 12 s"), what waits on the player, or that the last turn failed, with a way to its
 * page. Nothing while idle. `compact` (the HUD pill on a phone, the phone's status line) keeps the waiting mark, how many wait, and the time.
 */
export function ActivityLine(props: { compact?: boolean }) {
  const app = useApp();
  const { activity, now } = useActivity();
  const pending = useRef(false);
  const mounted = useRef(true);
  const [busy, setBusy] = useState(false);
  const [received, setReceived] = useState<Activity["target"]>();
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, [app]);
  if (!activity) return null;
  const open = app.open;
  if (activity.state === "failed") {
    const halted = activity.halted;
    return (
      <span class="lre-inline">
        <button type="button" class="lre-activity failed" data-lre-activity="failed" onClick={() => open?.(failureRoute(activity))} disabled={open === undefined} aria-label={`${activity.label}. Open the turn's page`} title="Open the turn's page">
          <Icon name="alert" size={16} />
          {props.compact ? null : <span class="lre-activity-label">{activity.label}</span>}
        </button>
        {halted === undefined ? null : (
          <>
            <button
              type="button"
              class="lre-activity"
              data-lre-activity="resume"
              title="Go on with this turn where it stopped, as it stood"
              onClick={() => {
                void app.request({ type: "lre.chip", chatId: activity.chatId, chip: `${HALTED_CHIP}${halted.turn}`, choice: "resume" }).then((answer) => {
                  if (answer?.said !== undefined) app.toast(answer.said, answer.applied ? "info" : "error");
                });
              }}
            >
              Resume as it stood
            </button>
            <button type="button" class="lre-activity" data-lre-activity="more" title="Resume on another connection, model or effort, from an earlier point, or let the turn go: the turn's page" onClick={() => open?.({ page: "turns", chat: activity.chatId, at: [halted.turn] })} disabled={open === undefined}>
              More ways…
            </button>
          </>
        )}
      </span>
    );
  }
  const elapsed = elapsedText(now - activity.since);
  const { text, warn } = runningWords(activity);
  const stop = async (): Promise<void> => {
    const { chatId, turn } = activity;
    if (!turn || !activity.target || received === activity.target || pending.current || !current(app, activity)) return;
    pending.current = true;
    setBusy(true);
    try {
      if (!(await app.host.confirm("Stop this turn?", activity.label, "warning", "Stop"))) return;
      if (!mounted.current || !current(app, activity)) return;
      const result = await app.request({ type: "lre.cancel", chatId, turn, target: activity.target, confirmTurn: turn });
      // The end event can remove the line before the receipt arrives. The chat App owns its toasts.
      const now = app.sync.get();
      if (result && now.chatId === chatId && (!now.activity ||
          (now.activity.state === "failed" ? now.activity.turn === turn : now.activity.target === activity.target))) {
        if (mounted.current) setReceived(activity.target);
        const { state } = result.receipt;
        if (state === "uncertain") app.toast(state, "error");
        else if (state === "refused" || state === "effective" && !result.cancelled) app.toast("No turn was stopped.", "error");
        else app.toast("Stop requested.", "info");
      }
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  return (
    <span class="lre-inline lre-activity-run">
      <button
        type="button"
        class="lre-activity"
        data-lre-activity="running"
        data-tone={warn ? "warn" : undefined}
        onClick={() => app.sync.get().chatId === activity.chatId && open?.({ page: "live", chat: activity.chatId })}
        disabled={open === undefined}
        aria-label={`${text} ${elapsed}. Open Live`}
        title={`${text}. Open Live`}
      >
        {warn ? <Icon name="alert" size={16} /> : <span class="lre-chat-pulse" aria-hidden="true" />}
        {props.compact ? warn && activity.waiting !== undefined ? <span class="lre-num">{activity.waiting.count}</span> : null : <span class="lre-activity-label" aria-live="polite">{text}</span>}
        <span class="lre-num lre-activity-time">{elapsed}</span>
      </button>
      {activity.turn === null ? null : (
        <button type="button" class="lre-activity" data-lre-activity="stop" aria-label="Stop this turn" title="Stop this turn" disabled={busy || received === activity.target || !current(app, activity)} onClick={() => void stop()}>
          <Icon name="close" size={16} />
          {props.compact ? null : <span>Stop</span>}
        </button>
      )}
    </span>
  );
}
