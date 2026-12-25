// API §§3, 12.1 and UX §5.1. Keep the exact operation through a lost reply.
// Only an explicit retry after a fresh Chronicle read may resubmit it.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { GatewayError, StudioError, explain } from "../workshop/http";
import type { StartingTurn } from "./LiveTurnStage";
import { encode, running, type ActiveTurnSnapshot, type ChroniclePage, type LiveStory, type PlayClient,
  type Turn, type TurnRecoverySnapshot } from "./client";
import { getLiveTurnStore, type WaitingDecisionItem, type ObservableLiveTurnStore } from "../live-store";
import type { StudioTransport } from "../shell/transport";
import type { Receipt } from "../components";

// A transport identity change retires the old store, including on late POV resolution.
export function usePlayStore(worldId: string, branchId: string, open: boolean, connection?: StudioTransport) {
  const veil = open ? "showrunner" : "down";
  const [binding, bind] = useState<{ connection: StudioTransport; store: ObservableLiveTurnStore }>();
  const [, redraw] = useState(0);
  useLayoutEffect(() => {
    if (!connection) { bind(undefined); return; }
    let detach: (() => void) | undefined;
    function attach(transport: StudioTransport) {
      detach?.();
      if (transport.identity().down === open) { bind(undefined); return; }
      const store = getLiveTurnStore({ worldId, branchId, veil }, transport);
      detach = store.subscribe(() => redraw(n => n + 1));
      bind({ connection: transport, store });
    }
    attach(connection);
    let closed = false;
    const unobserve = connection.observe(state => {
      if (state === "close") { closed = true; bind(undefined); }
      if (state === "identity") {
        bind(undefined);
        queueMicrotask(() => { if (!closed) attach(connection); });
      }
    });
    return () => { closed = true; unobserve(); detach?.(); };
  }, [worldId, branchId, veil, connection]);
  const scope = binding?.store.scope;
  if (binding && binding.connection === connection && scope?.worldId === worldId &&
      scope.branchId === branchId && scope.veil === veil) return binding.store;
}

// A delegated seat may read only /needs-you-now. Keep the current exact call
// mounted while the shell refreshes, so the answer field survives catch-up.
export function useSeatDecision(client: PlayClient, active: boolean, revision?: number) {
  const [request, retry] = useState(0);
  const [queue, update] = useState<{client: PlayClient; item?: WaitingDecisionItem; error?: unknown}>();
  useEffect(() => {
    if (!active) { update(undefined); return; }
    const controller = new AbortController();
    const {signal} = controller;
    void client.get<{items: WaitingDecisionItem[]}>("/needs-you-now?limit=1",signal).then(page => {
      if (!signal.aborted) update({client,item:page.items[0]});
    }, error => {
      if (!signal.aborted) update({client,error});
    });
    return () => controller.abort();
  }, [client,active,revision,request]);
  return {...(active && queue?.client === client ? queue : undefined), refresh: () => retry(n => n+1)};
}

export type Submission = {
  path: string; body: object; turnSeq: number; workflowLabel: string;
  previous?: Turn; rawInput?: string; accepted?(receipt: Accepted): void;
};
export type RecoveryAction = "retry" | "dismiss" | "retry_beat" | "continue_from_here" |
  "switch_model_retry" | "fallback_connection_retry" | "retry_seat" | "swap_seat_connection";
export type RecoveryRequest = {
  action: RecoveryAction; replacementConnectionId?: string; modelId?: string; seatId?: string; artifactId?: string;
};
type Accepted = { accepted: true; status: "running"; turnSeq: number; takeId: string; headSeq: number };
type Pending = StartingTurn & { revision?: number; snapshot?: ActiveTurnSnapshot };
type Fault = TurnRecoverySnapshot;
const stoppedDetail = "Nothing was saved to the story. Your draft is ready below.";
const gatewayDetail = "The network gateway closed the connection before the reply finished. Your draft is safe — check below or retry.";
export const faultKey = (fault?: Fault | null) => fault &&
  JSON.stringify([fault.turnSeq, fault.faultKind, fault.artifactId, fault.atMs]);
const turnKey = (turn: ActiveTurnSnapshot) => JSON.stringify([turn.turnSeq, turn.takeId, turn.startedAtMs]);

export function useLiveTurn({ client, store, live, latest, page, load, draft, edit, offer, owner, follow }: {
  client: PlayClient; store?: ObservableLiveTurnStore; live?: LiveStory; latest: number; page?: ChroniclePage;
  load(seek: "latest" | "refresh", followOnly?: boolean): Promise<void>; draft: string; edit(value: string): void;
  offer(receipt: Receipt): void; owner: boolean; follow(): void;
}) {
  const [pending, start] = useState<Pending>();
  const [submitting, dispatch] = useState<Submission>();
  const [local, pause] = useState<Fault>();
  const [dismissed, dismiss] = useState<string | null>();
  const [lastSubmittedDraft, save] = useState<{ turnSeq: number; text: string }>();
  const [stopping, stopPending] = useState(false);
  const [stopError, failStop] = useState<unknown>();
  const [stopped, aborted] = useState<{ seq: number; key?: string; revision?: number }>();
  const previous = useRef<StartingTurn | undefined>(undefined);
  const attempt = useRef<Submission | undefined>(undefined);
  const checking = useRef<AbortController | undefined>(undefined);
  const generation = useRef(0);
  useLayoutEffect(() => () => {
    generation.current++;
    checking.current?.abort();
  }, []);
  const awaiting = useRef(false);
  const stopInFlight = useRef(false);
  const undo = useRef<{ seq: number; original: string; take: string } | undefined>(undefined);
  const editor = useRef(draft);
  editor.current = draft;
  const remote = live ? live.activeTurn : page?.scene?.activeTurn;
  const released = remote && (remote.phase === "b1" || remote.phase === "b2") && remote.turnSeq <= latest;
  const updated = pending?.revision != null && live && live.revision >= pending.revision;
  const starting = updated && !live.error ? undefined : pending;
  const stale = stopped && remote && stopped.seq === remote.turnSeq && (stopped.key === turnKey(remote) ||
    stopped.revision != null && live && live.revision < stopped.revision);
  const turn = running(remote) && !released && !stale ? remote : starting?.snapshot;
  const current = turn && live?.error ? { ...turn, reattaching: true } : turn ?? starting ?? (stopping ? previous.current : undefined);
  const reported = live ? live.recovery : page?.scene?.recovery ?? page?.recovery;
  // A failed background update has its own retry in row two. It must
  // never replay prose or restore the submitted input over the next draft.
  const releasedFault = reported && reported.turnSeq === latest &&
    (live?.phaseB1Status === "faulted" || live?.phaseB2Status === "faulted");
  const remoteFault = !releasedFault && reported && faultKey(reported) !== dismissed ? reported : undefined;
  const problem = remoteFault && (!current || remoteFault.atMs >= current.startedAtMs) ? remoteFault :
    current ? undefined : local;
  const localGateway = problem === local && local?.faultKind === "gateway";
  const restorableDraft = problem && (problem.restorableDraft ??
    (lastSubmittedDraft?.turnSeq === problem.turnSeq ? lastSubmittedDraft.text : undefined));
  const recovery = problem && { ...problem, restorableDraft };
  const restored = useRef<number | undefined>(undefined);
  const isStopping = stopping || turn?.status === "stopping" || turn?.phase === "stopping";

  // A pre-acceptance read can still report the previous turn. Require a read
  // started after acceptance before retiring the optimistic stage.
  useLayoutEffect(() => {
    if (updated && live.error && !turn && pending) {
      gateway(pending.turnSeq, live.error);
      return;
    }
    if (updated || turn && pending && !pending.snapshot) start(undefined);
    if (turn) pause(undefined);
    if (local?.faultKind === "gateway" && !live?.error && live && live.asOfTurnSeq >= local.turnSeq) {
      pause(undefined);
      attempt.current = undefined;
      void load("latest", true);
    }
    if (remoteFault && local && remoteFault.turnSeq === local.turnSeq) pause(undefined);
    if (turn || remoteFault) attempt.current = undefined;
    if (!current && previous.current && !live?.error && !stopping) {
      if (!problem) {
        void load("latest", true);
        save(undefined);
      }
      else undo.current = undefined;
      previous.current = undefined;
    }
    if (current && !("reattaching" in current && current.reattaching)) previous.current = current;
  }, [current, updated, live?.error, live?.asOfTurnSeq, local, remoteFault, stopping]);
  useLayoutEffect(() => {
    if (turn) restored.current = undefined;
    if (!owner || !recovery || (recovery.artifactId && recovery.faultKind !== "stopped") || !restorableDraft || restored.current === recovery.turnSeq) return;
    restored.current = recovery.turnSeq;
    if (!editor.current) edit(restorableDraft);
  }, [owner, turn, recovery?.faultKind, recovery?.artifactId, recovery?.turnSeq, restorableDraft]);
  useEffect(() => {
    const match = undo.current;
    if (!match || !page) return;
    const selected = page.items.find(item => item.turnSeq === match.seq);
    if (!selected || selected.activeTakeId !== match.take || !selected.takes?.some(t => t.takeId === match.original)) return;
    undo.current = undefined;
    offer({ summary: "New take for Turn " + match.seq, async undo() {
      await client.write("/turns/" + match.seq + "/takes/" + encode(match.original) + "/select", { expectedHeadSeq: page.headSeq });
      await load("refresh");
    } });
  }, [page]);

  // An observed turn number alone cannot prove which tab won admission.
  function accepted(op: Submission, receipt: Accepted) {
    if (op.path.endsWith("/send") || op.path.endsWith("/continue") || op.path.endsWith("/recover") ||
      (op.path.endsWith("/swipe") && op.turnSeq === latest)) follow();
    op.accepted?.(receipt);
    void store?.refresh();
  }
  function attach(snapshot: ActiveTurnSnapshot) {
    attempt.current = undefined;
    start({ ...snapshot, snapshot, revision: live?.refresh() });
    pause(undefined);
  }
  function gateway(seq: number, error: unknown, rawInput?: string) {
    start(undefined);
    pause({ turnSeq: seq, faultKind: "gateway", headline: "The server connection timed out",
      detail: gatewayDetail, restorableDraft: rawInput, atMs: Date.now(),
      technicalDetail: error instanceof StudioError && error.error.details?.status ?
        "HTTP " + error.error.details.status : explain(error) });
  }
  async function checkStatus(issue: Fault | Submission, retry = false, cause?: StudioError) {
    const seq = issue.turnSeq;
    const fault = "faultKind" in issue ? issue : undefined;
    const op = "path" in issue ? issue : attempt.current?.turnSeq === seq ? attempt.current : undefined;
    checking.current?.abort();
    const probe = checking.current = new AbortController();
    if ("path" in issue) start({ turnSeq: seq, workflowLabel: issue.workflowLabel, startedAtMs: Date.now(), reattaching: true });
    void store?.refresh();
    let result: ChroniclePage;
    let row: Turn | undefined;
    try {
      result = await client.get<ChroniclePage>("/chronicle?limit=1", probe.signal);
      row = result.items.find(t => t.turnSeq === seq);
      if (op?.previous && !row && !running(result.scene?.activeTurn) && !result.scene?.recovery && !result.recovery &&
        seq < result.asOfTurnSeq && result.asOfTurnSeq <= latest) {
        const target = await client.get<ChroniclePage>("/chronicle?limit=1&beforeTurnSeq=" + (seq + 1), probe.signal);
        row = target.items.find(t => t.turnSeq === seq);
      }
    } catch (error) {
      if (probe.signal.aborted) return false;
      if (fault) throw error;
      gateway(seq, cause ?? error, op?.rawInput);
      return false;
    }
    if (probe.signal.aborted) return false;
    const active = result.scene?.activeTurn;
    if (running(active)) {
      attach(active);
      return true;
    }
    const failed = result.scene?.recovery ?? result.recovery;
    if (failed && faultKey(failed) !== dismissed) {
      start(undefined);
      attempt.current = undefined;
      pause(failed);
      live?.refresh();
      if (owner && retry && failed.turnSeq === seq && failed.faultKind === "gateway") {
        return submit({ path: "/turns/" + seq + "/recover", turnSeq: seq, workflowLabel: "Resuming turn",
          body: { action: "retry", artifactId: failed.artifactId } });
      }
      return false;
    }
    if (result.asOfTurnSeq > latest || !op?.previous && result.asOfTurnSeq >= seq ||
      op?.previous && row && (row.activeTakeId !== op.previous.activeTakeId || row.beats.length > op.previous.beats.length)) {
      start(undefined);
      pause(undefined);
      attempt.current = undefined;
      dismiss(faultKey(fault));
      live?.refresh();
      void load("latest", true);
      return true;
    }
    if (owner && cause instanceof GatewayError && cause.upstream && recordFault(cause.upstream)) {
      start(undefined);
      attempt.current = undefined;
      return false;
    }
    if (retry && op) {
      start(undefined);
      return submit(op);
    }
    if (retry && owner && !op) {
      return submit({ path: "/turns/" + seq + "/recover", turnSeq: seq, workflowLabel: "Resuming turn",
        body: { action: "retry", artifactId: fault?.artifactId } });
    }
    if (!fault) gateway(seq, cause, op?.rawInput);
    else live?.refresh();
    return false;
  }

  function recordFault(error: unknown) {
    if (!(error instanceof StudioError)) return false;
    const { code, details } = error.error;
    if (typeof details?.artifactId !== "string" || typeof details.turnSeq !== "number") return false;
    const text = (key: string) => typeof details[key] === "string" ? details[key] : undefined;
    pause({ artifactId: details.artifactId, turnSeq: details.turnSeq, headline: error.message, detail: error.message,
      faultKind: code === "provider_policy_refusal" ? "refusal" : code === "seat_fault" ? "acp" : "stall",
      atMs: Date.now(), seatId: text("seatId"), seatDisplayName: text("displayName"),
      preservedRequestId: text("preservedRequestId"), fallbackConnectionId: text("fallbackConnectionId"),
      fallbackAvailable: details.fallbackAvailable === true });
    live?.refresh();
    return true;
  }
  async function submit(op: Submission): Promise<boolean> {
    if (awaiting.current || turn) throw new StudioError({ code: "head_seq_conflict", message: "A turn is already running." });
    awaiting.current = true;
    dispatch(op);
    const issued = ++generation.current;
    checking.current?.abort();
    if (op.rawInput != null) save({ turnSeq: op.turnSeq, text: op.rawInput });
    else if (!op.path.endsWith("/recover")) save(undefined);
    const startedAtMs = Date.now();
    failStop(undefined);
    restored.current = undefined;
    try {
      const result = await client.write<Accepted>(op.path, { ...op.body, async: true });
      if (issued !== generation.current) return false;
      if (!result.accepted) throw new StudioError({ code: "internal_fault", message: "Check turn status before trying again." });
      attempt.current = undefined;
      if (op.rawInput != null && op.turnSeq !== result.turnSeq) save({ turnSeq: result.turnSeq, text: op.rawInput });
      if (op.previous && op.path.endsWith("/swipe"))
        undo.current = { seq: result.turnSeq, original: op.previous.activeTakeId, take: result.takeId };
      accepted(op, result);
      dismiss(faultKey(reported));
      pause(undefined);
      if (live) start({ turnSeq: result.turnSeq, workflowLabel: op.workflowLabel, startedAtMs, revision: live.refresh() });
      else await load("latest", true);
      return true;
    } catch (error) {
      if (issued !== generation.current) return false;
      if (error instanceof StudioError && error.error.code === "gateway_timeout") {
        attempt.current = op;
        return await checkStatus(op, false, error);
      }
      if (owner && recordFault(error)) return false;
      throw error;
    } finally {
      dispatch(undefined);
      awaiting.current = false;
    }
  }

  async function recover(fault: Fault, body: RecoveryRequest) {
    const path = "/turns/" + fault.turnSeq + "/recover";
    if (body.action === "dismiss") {
      if (owner) {
        try {
          await client.write(path, { action: "dismiss" });
        } catch (error) {
          // A proxy may reject the write before the server has any turn to dismiss.
          if (!localGateway || !(error instanceof StudioError) || error.error.code !== "not_found") throw error;
        }
      }
      pause(undefined);
      dismiss(faultKey(reported ?? fault));
      attempt.current = undefined;
      live?.refresh();
    } else if (body.action === "retry" && localGateway) {
      await checkStatus(fault, true);
    } else {
      await submit({ path, body, turnSeq: fault.turnSeq, workflowLabel: "Resuming turn",
        rawInput: fault.restorableDraft,
        accepted: () => { if (fault.restorableDraft && editor.current === fault.restorableDraft) edit(""); } });
    }
  }
  async function stop() {
    if (!current || isStopping || stopInFlight.current) return;
    stopInFlight.current = true;
    const seq = current.turnSeq;
    stopPending(true);
    failStop(undefined);
    try {
      // Play's turn-scoped abort returns the authoritative post-race commit and restored text.
      const result = await client.write<{ aborted: boolean; committed?: boolean; turnSeq: number; restorableDraft?: string }>("/turns/" + seq + "/abort", {});
      if ((!result.aborted && !result.committed) || result.turnSeq !== seq) throw Error("Stop was not confirmed");
      generation.current++;
      checking.current?.abort();
      aborted({ seq, key: turn && turnKey(turn), revision: live?.refresh() });
      start(undefined);
      void store?.refresh();
      if (result.committed) {
        pause(undefined);
        await load("latest", true);
        return true;
      }
      const text = result.restorableDraft ?? (lastSubmittedDraft?.turnSeq === seq ? lastSubmittedDraft.text : undefined);
      if (text) save({ turnSeq: seq, text });
      if (text && !editor.current) edit(text);
      restored.current = seq;
      pause({ turnSeq: seq, atMs: Date.now(), faultKind: "stopped", restorableDraft: text,
        headline: "Turn stopped", detail: stoppedDetail });
      return true;
    } catch (error) {
      failStop(error);
      void store?.refresh();
      live?.refresh();
    } finally {
      stopInFlight.current = false;
      stopPending(false);
    }
  }
  return { current, turn, stopping: isStopping, stop, stopError, recovery, submitting, submit,
    fault: recordFault, checkStatus, recover, localGateway };
}
