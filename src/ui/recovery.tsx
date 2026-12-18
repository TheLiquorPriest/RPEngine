import { createContext } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Button, Row } from "../frontend/components";
import { permitted } from "../shared/recovery";
import { RECOVERY_LIFE_MS, type RecoveryIntent, type RecoveryLink, type RecoveryResult } from "../shared/recovery-wire";
import { useApp } from "./app";
import { recoveryWords as words } from "./recovery-words";
import { createStore, type Store, useSelect } from "./store";
import { useUiSetting } from "./ui-settings";
import { duration } from "./words";

const noSubscriptions = createStore("attached" as const);

export const RecoveryOpen = createContext<{ open(): void; ordinary?(timeout: number): Promise<boolean> } | null>(null);
export const RECOVERY_CSS = `
.rpe-recovery-strip{display:flex;align-items:center;justify-content:space-between;gap:var(--lre-s2);flex-wrap:wrap;font-size:var(--lre-fs-sm)}
.rpe-recovery-compact{display:none}
@container drawer (width < 680px){
 .rpe-recovery-strip{flex-wrap:nowrap}
 .rpe-recovery-strip>span:first-child{display:none}
 .rpe-recovery-strip>.rpe-recovery-compact{display:block;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
 .rpe-recovery-compact[data-warning]{color:var(--lre-warn)}
 .rpe-recovery-strip>.lre-btn{flex:none}
 .rpe-drawer-bar:has([data-recovery-strip])~.rpe-notices>[data-road],
 .rpe-drawer-bar:has([data-recovery-strip])~.rpe-notices:has(>[data-road]:only-child){display:none}
}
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

export function RecoveryStrip({ link, trigger, requested, onOrdinary }: {
  link: RecoveryLink;
  trigger: { current: (() => void) | null };
  requested?: Store<HTMLElement | null>;
  onOrdinary?(available: boolean): void;
}) {
  const { client, timers } = useApp();
  const phaseOfRoad = useSelect(client.state, (s) => s.phase);
  const follows = useSelect(client.subscriptions ?? noSubscriptions, (s) => s);
  const connection = phaseOfRoad !== "direct" && phaseOfRoad !== "relay" ? phaseOfRoad :
    follows === "attached" ? phaseOfRoad : follows === "failed" ? "failed" : "connecting";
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
  const refreshAt = useRef(0);
  const statusRead = useRef({ reconnects: 0, failed: false, delay: 0 });
  const attempt = useRef<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const ask = (op: RecoveryIntent, rejoin = false) => {
    if (active.current) return;
    const read = statusRead.current;
    const before = read.reconnects;
    read.failed = false;
    const controller = new AbortController();
    active.current = controller;
    setIntent(op);
    // The document channel can still be opening. Keep the independent
    // status check available during an outage, but bound a lost first read.
    const wait = op === "status" && !shown && !link.pending()
      ? Math.min(timeout, poll, 500) : timeout;
    void link.ask(op, wait, controller.signal).then((answer) => {
      if (controller.signal.aborted) return;
      active.current = null;
      const at = timers.now();
      setNow(at);
      if (answer.kind === "status") {
        const age = at - answer.observed.checkedAt;
        // An already stale answer or clock skew must not start a rapid retry loop.
        refreshAt.current = at + RECOVERY_LIFE_MS - (answer.verified && age > 0 && age < RECOVERY_LIFE_MS ? age : 0);
      }
      setIntent(null);
      setResult(answer);
      // A new worker can answer before the monitor has registered. Retry only
      // failed reads, never an operation, a prepared offer or a pending receipt.
      const unknown = answer.kind === "status" && (!answer.verified || answer.observed.service === "unknown");
      read.failed = op === "status" && (answer.kind === "error" || unknown) && !link.pending();
      const initializing = !read.delay && answer.kind === "error" && (answer.reason === "authentication" || answer.reason === "routing");
      read.delay = read.failed && (unknown || initializing || answer.kind === "error" && ["unpaired", "monitor", "busy", "unavailable", "stale"].includes(answer.reason))
        ? Math.min(RECOVERY_LIFE_MS, read.delay ? read.delay * 2 : Math.min(125, poll, tick)) : 0;
      if (read.failed && before !== read.reconnects) ask("status", true);
      if (rejoin && link.pending() && answer.kind === "status") ask("outcome");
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
    if (intent || result?.kind === "prepared") stop();
    setWaiting(false);
    setShown(false);
    setIntent(null);
    attempt.current = null;
    setFailed(null);
    if (result?.kind === "prepared" || intent) setResult(null);
    dialog.current?.close?.();
    origin.current?.focus();
    if (!origin.current?.isConnected && document.activeElement !== origin.current) {
      dialog.current?.closest(".rpe-drawer-bar")?.querySelector<HTMLElement>("[data-recovery-strip] button")?.focus();
    }
  };
  const open = (from: HTMLElement | null) => {
    if (!from) return;
    origin.current = from;
    requested?.set(null);
    setShown(true);
  };
  useLayoutEffect(() => {
    trigger.current = () => open(document.activeElement as HTMLElement);
    const off = requested?.subscribe(open);
    open(requested?.get() ?? null);
    const online = (phase: string) => phase === "direct" || phase === "relay";
    let previous = client.state.get().phase;
    const unsubscribe = client.state.subscribe(({ phase }) => {
      const returned = phase !== previous;
      previous = phase;
      if (online(phase)) {
        // Include the first successful handshake and a relay upgrade. A
        // failure arriving after this notification gets one trailing read.
        if (returned) statusRead.current.reconnects++;
        const retry = attempt.current;
        attempt.current = null;
        setFailed(null);
        if (retry || (returned && statusRead.current.failed && !link.pending())) ask("status", true);
      } else if ((phase === "failed" || phase === "signed-out") && attempt.current) {
        setFailed(attempt.current);
        attempt.current = null;
        ask("status");
      }
    });
    ask("status", true);
    return () => {
      trigger.current = null;
      off?.();
      unsubscribe();
      stop();
    };
  }, []);
  useEffect(() => {
    if (!shown) return;
    const sheet = dialog.current;
    sheet?.showModal?.();
    if (link.pending()) ask("outcome");
    else if (result?.kind !== "outcome" && (result?.kind !== "status" || !fresh)) ask("status", true);
    return () => sheet?.close?.();
  }, [shown]);
  useEffect(() => {
    if (intent) return;
    const read = statusRead.current;
    if (read.failed && read.delay) {
      const timer = timers.setTimeout(() => {
        if (read.failed && !link.pending()) ask("status", true);
      }, read.delay);
      return () => timers.clearTimeout(timer);
    }
    const polling = shown && (waiting || (result?.kind === "outcome" && result.outcome === "pending"));
    const status = result?.kind === "status";
    if (!polling && !status && result?.kind !== "prepared") return;
    const timer = timers.setTimeout(() => {
      const at = timers.now();
      setNow(at);
      if (polling) ask(link.pending() ? "outcome" : "status");
      else if (status && at >= refreshAt.current) ask("status");
    }, polling ? poll : Math.min(tick, status ? Math.max(1, refreshAt.current - now) : RECOVERY_LIFE_MS));
    return () => timers.clearTimeout(timer);
  }, [shown, waiting, intent, result, now, poll, tick]);

  const challenge = result?.kind === "prepared" ? result.challenge : null;
  const state = result?.kind === "status" ? result.observed : challenge?.observed;
  const pending = link.pending();
  const ordinary = connected && !pending && result?.kind === "error" && result.reason === "unenrolled";
  useEffect(() => {
    onOrdinary?.(ordinary);
    return () => onOrdinary?.(false);
  }, [ordinary]);
  const remaining = challenge ? challenge.expires - now : 0;
  const age = state ? Math.max(0, now - state.checkedAt) : 0;
  const fresh = !!state && Math.abs(now - state.checkedAt) < RECOVERY_LIFE_MS && (challenge ? remaining > 0 : result?.kind === "status" && result.verified);
  const action = state && fresh && !pending ? permitted(state) : null;
  const stamp = state ? JSON.stringify([state.boot, state.revision]) : null;
  const reconnect = !connected && fresh && state?.readiness === "ready" && state.heartbeat === "advancing" && failed !== stamp;
  const retryLink = () => {
    if (challenge) return;
    attempt.current = stamp;
    setFailed(null);
    setResult(null);
    client.reconnect();
  };
  const phase = intent ? words.intent[intent] : waiting ? words.waiting : !result ? words.unknown :
    result.kind === "error" ? words.fault[result.reason] : result.kind === "outcome" ? words.outcome[result.outcome] :
    result.kind === "absent" ? words.absent : pending ? words.pending :
    challenge ? fresh ? words.reviewing : words.fault.stale :
    state && state.maintenance !== "none" ? words.blocked + " " + words.state[state.maintenance] :
    reconnect ? words.reconnectFirst : action ? words.action[action] : words.unconfirmed;

  const road = client.state.get();
  const healthy = connected && fresh && !pending && result?.kind === "status" && state.service === "running"
    && state.heartbeat === "advancing" && state.readiness === "ready" && state.maintenance === "none";
  // Reachability can label the strip during a delayed re-enrolment.
  // Only signed observations above can enable a recovery action.
  const [reachable, mark] = useState<typeof road>();
  useEffect(() => {
    if (!connected || pending || fresh || shown || result?.kind === "outcome") return;
    const request = new AbortController();
    const timer = timers.setTimeout(() => {
      void client.call("GET /api/v1/status", {}, { signal: request.signal, singleAttempt: true })
        .then(value => { if (!request.signal.aborted && value.name === "rpe") mark(road); })
        .catch(() => undefined);
    }, Math.min(250, poll));
    return () => { timers.clearTimeout(timer); request.abort(); };
  }, [connected, pending, fresh, shown, road]);
  const running = connected && reachable === road && !state && !pending && result?.kind !== "outcome";
  const service = pending ? words.receipt : state && fresh ? words.state[state.service] : running ? words.state.running : intent ? words.intent[intent] : words.unknown;
  const compact = connected ? `${connection === "direct" ? words.direct : words.relay} · ${service}` : words.connection[connection];
  return (
    <>
      <div class="rpe-recovery-strip" data-recovery-strip>
        <span>{words.link} · {words.connection[connection]} · {words.runtime} · {state && fresh ? words.state[state.service] + " · " + duration(age) + " " + words.ago : running ? words.state.running : words.unknown}{pending ? " · " + words.receipt : result?.kind === "outcome" ? " · " + phase : ""}</span>
        <span class="rpe-recovery-compact" data-warning={healthy ? undefined : "yes"}>{compact}</span>
        <Button size="sm" onClick={(e) => open(e.currentTarget as HTMLElement)}>{words.open}</Button>
      </div>
      {shown && (
        <dialog ref={dialog} class="rpe-recovery-sheet" aria-label={words.title} onCancel={(e) => { e.preventDefault(); dismiss(); }}>
          <div class="lre-stack">
            <strong>{words.title}</strong>
            <Row k={words.link} v={words.connection[connection]} />
            {road.phase === "relay" && <span class="rpe-line">{road.why}</span>}
            {road.phase === "failed" && <span class="rpe-line">{road.error}</span>}
            {road.phase === "direct" && <code class="lre-id">{road.address}</code>}
            {state && <>
              <Row k={words.runtime} v={words.state[state.service]} />
              {state.issue === "limit" && <span class="rpe-line">{words.limited}</span>}
              <Row k={words.heartbeat} v={words.state[state.heartbeat]} />
              <Row k={words.readiness} v={words.state[state.readiness]} />
              <Row k={words.work} v={words.state[state.work]} />
              <Row k={words.boot} v={<code class="lre-id">{state.boot ?? words.unknown}</code>} />
              <Row k={words.age} v={duration(age) + " " + words.ago} />
            </>}
            <div role="status" aria-live="polite">{words.phase} · {phase}</div>
            {challenge && action && <>
              <p class="rpe-line" role={action === "interrupt" ? "alert" : undefined}>{action === "interrupt" ? words.risk : words.normal}</p>
              <Row k={words.expires} v={duration(remaining)} />
            </>}
            {(!fresh || state?.service === "unknown") && <p class="rpe-meta">{words.setup}</p>}
            <div class="rpe-recovery-actions">
              <Button onClick={dismiss}>{challenge ? words.cancel : words.close}</Button>
              {waiting ? <Button onClick={() => setWaiting(false)}>{words.stop}</Button> : <>
                {!connected && !challenge && <Button disabled={!!intent} onClick={retryLink}>{words.reconnect}</Button>}
                {pending && <Button disabled={!!intent} onClick={() => ask("outcome")}>{words.receipt}</Button>}
                {!challenge || !action || reconnect ? <Button disabled={!!intent} onClick={() => ask("status")}>{pending ? words.status : words.check}</Button> : null}
                {!pending && state?.work === "busy" && state.maintenance === "none" && !action && <Button disabled={!!intent} onClick={() => setWaiting(true)}>{words.wait}</Button>}
                {action && !reconnect && <Button key={challenge ? "confirm" : "review"} variant={challenge && action === "interrupt" ? "danger" : "primary"} disabled={!!intent} onClick={() => ask(challenge ? "confirm" : "prepare")}>{challenge ? words.confirm[action] : words.action[action]}</Button>}
              </>}
            </div>
          </div>
        </dialog>
      )}
    </>
  );
}
