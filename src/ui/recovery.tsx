import { createContext } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Button, Row } from "../frontend/components";
import { permitted } from "../shared/recovery";
import { RECOVERY_LIFE_MS, type RecoveryIntent, type RecoveryLink, type RecoveryResult } from "../shared/recovery-wire";
import { useApp } from "./app";
import { recoveryWords as words } from "./recovery-words";
import { useSelect } from "./store";
import { useUiSetting } from "./ui-settings";
import { duration } from "./words";

export const RecoveryOpen = createContext<(() => void) | null>(null);
export const RECOVERY_CSS = `
.rpe-recovery-strip{display:flex;align-items:center;justify-content:space-between;gap:var(--lre-s2);flex-wrap:wrap;font-size:var(--lre-fs-sm)}
.rpe-recovery-sheet{background:var(--lre-surface);color:var(--lre-fg);border:1px solid var(--lre-border);border-radius:var(--lre-radius);width:min(92vw,28rem);max-height:85dvh;padding:var(--lre-s4);box-sizing:border-box;overflow:auto}
.rpe-recovery-sheet::backdrop{background:rgba(0,0,0,.5)}
.rpe-recovery-actions{display:flex;flex-wrap:wrap;gap:var(--lre-s2);justify-content:flex-end}
.rpe-recovery-sheet [role=alert]{color:var(--lre-warn)}
@media(max-width:640px){
 .rpe-recovery-sheet{margin:auto 0 0;width:100%;max-width:100%;padding-bottom:calc(var(--lre-s4) + env(safe-area-inset-bottom));border-radius:var(--lre-radius) var(--lre-radius) 0 0}
 .rpe-recovery-actions .lre-btn,.rpe-recovery-strip .lre-btn{min-height:var(--lre-tap-lg)}
 .rpe-recovery-actions .lre-btn{flex:1 1 auto}
}
`;

export function RecoveryStrip({ link, trigger }: { link: RecoveryLink; trigger: { current: (() => void) | null } }) {
  const { client, timers } = useApp();
  const connection = useSelect(client.state, (s) => s.phase);
  const connected = connection === "direct" || connection === "relay";
  const timeout = useUiSetting("startMs");
  const poll = useUiSetting("probeMs");
  const tick = useUiSetting("tickMs");
  const [shown, setShown] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [result, setResult] = useState<RecoveryResult | null>(null);
  const [intent, setIntent] = useState<RecoveryIntent | null>(null);
  const [now, setNow] = useState(timers.now());
  const dialog = useRef<HTMLDialogElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const active = useRef<AbortController | null>(null);
  const check = () => ask(link.pending() ? "outcome" : "status");
  const ask = (op: RecoveryIntent) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setIntent(op);
    void link.ask(op, timeout, controller.signal).then((answer) => {
      if (controller.signal.aborted) return;
      active.current = null;
      setNow(timers.now());
      setIntent(null);
      setResult(answer);
      if (answer.kind !== "status" || answer.observed.work !== "busy" || answer.observed.maintenance !== "none") setWaiting(false);
      if (answer.kind === "outcome" && (answer.outcome === "recovered" || answer.outcome === "fallback")) client.reconnect();
    });
  };
  const stop = () => {
    active.current?.abort();
    active.current = null;
    link.cancel();
  };
  const dismiss = () => {
    stop();
    setWaiting(false);
    setShown(false);
    setIntent(null);
    if (result?.kind === "prepared") setResult(null);
    dialog.current?.close?.();
    origin.current?.focus();
  };
  useEffect(() => {
    trigger.current = () => {
      origin.current = document.activeElement as HTMLElement;
      setShown(true);
    };
    check();
    return () => { trigger.current = null; stop(); };
  }, []);
  useEffect(() => {
    if (!shown) return;
    const sheet = dialog.current;
    sheet?.showModal?.();
    if (result?.kind !== "outcome" || link.pending()) check();
    return () => sheet?.close?.();
  }, [shown]);
  useEffect(() => {
    if (intent) return;
    if (!shown) {
      if (result?.kind !== "status") return;
      const timer = timers.setTimeout(() => setResult(null), RECOVERY_LIFE_MS);
      return () => timers.clearTimeout(timer);
    }
    const polling = waiting || (result?.kind === "outcome" && result.outcome === "pending");
    const timer = timers.setTimeout(() => {
      setNow(timers.now());
      if (polling) check();
    }, polling ? poll : tick);
    return () => timers.clearTimeout(timer);
  }, [shown, waiting, intent, result, now, poll, tick]);

  const challenge = result?.kind === "prepared" ? result.challenge : null;
  const state = result?.kind === "status" ? result.observed : challenge?.observed;
  const remaining = challenge ? challenge.expires - now : 0;
  const ready = result?.kind === "status" && result.verified && now - result.observed.checkedAt < RECOVERY_LIFE_MS;
  const action = state && (ready || remaining > 0) ? permitted(state) : null;
  const reconnect = !connected && state?.readiness === "ready" && state.heartbeat === "advancing";
  const phase = intent ? words.intent[intent] : waiting ? words.waiting : !result ? words.unknown :
    result.kind === "error" ? words.fault[result.reason] : result.kind === "outcome" ? words.outcome[result.outcome] :
    challenge ? remaining > 0 ? words.reviewing : words.fault.stale :
    state && state.maintenance !== "none" ? words.blocked + " " + words.state[state.maintenance] :
    reconnect ? words.reconnectFirst : action ? words.action[action] : words.unconfirmed;

  return (
    <>
      <div class="rpe-recovery-strip" data-recovery-strip>
        <span>{words.link} · {words.connection[connection]} · {words.runtime} · {state ? words.state[state.service] : words.unknown}{result?.kind === "outcome" ? " · " + phase : ""}</span>
        <Button size="sm" onClick={() => trigger.current?.()}>{words.open}</Button>
      </div>
      {shown && (
        <dialog ref={dialog} class="rpe-recovery-sheet" aria-label={words.title} onCancel={(e) => { e.preventDefault(); dismiss(); }}>
          <div class="lre-stack">
            <strong>{words.title}</strong>
            <Row k={words.link} v={words.connection[connection]} />
            {state && <>
              <Row k={words.runtime} v={words.state[state.service]} />
              <Row k={words.heartbeat} v={words.state[state.heartbeat]} />
              <Row k={words.readiness} v={words.state[state.readiness]} />
              <Row k={words.work} v={words.state[state.work]} />
              <Row k={words.boot} v={<code class="lre-id">{state.boot ?? words.unknown}</code>} />
              <Row k={words.age} v={duration(Math.max(0, now - state.checkedAt)) + " " + words.ago} />
            </>}
            <div role="status" aria-live="polite">{words.phase} · {phase}</div>
            {challenge && action && <>
              <p class="rpe-line" role={action === "interrupt" ? "alert" : undefined}>{action === "interrupt" ? words.risk : words.normal}</p>
              <Row k={words.expires} v={duration(remaining)} />
            </>}
            <p class="rpe-meta">{words.setup}</p>
            <div class="rpe-recovery-actions">
              <Button onClick={dismiss}>{challenge ? words.cancel : words.close}</Button>
              {waiting ? <Button onClick={() => setWaiting(false)}>{words.stop}</Button> : <>
                {!connected && <Button disabled={!!intent} onClick={() => client.reconnect()}>{words.reconnect}</Button>}
                {!challenge || !action || reconnect ? <Button disabled={!!intent} onClick={check}>{words.check}</Button> : null}
                {state?.work === "busy" && state.maintenance === "none" && !action && <Button disabled={!!intent} onClick={() => setWaiting(true)}>{words.wait}</Button>}
                {action && !reconnect && <Button key={challenge ? "confirm" : "review"} variant={challenge && action === "interrupt" ? "danger" : "primary"} disabled={!!intent} onClick={() => ask(challenge ? "confirm" : "prepare")}>{challenge ? words.confirm[action] : words.action[action]}</Button>}
              </>}
            </div>
          </div>
        </dialog>
      )}
    </>
  );
}
