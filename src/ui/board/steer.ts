// Live §5.1, §5.6. One page instance survives layout changes. Never keep
// credentials, commands or conversations in the browser's persistent storage.
import { commandWords as words } from "./command-words";
import { useLayoutEffect, useMemo } from "preact/hooks";
import type { SteerReply } from "../../shared/steer";
import { useApp } from "../app";
import { RpeError } from "../client";
import { createStore, useSelect } from "../store";
import { siteStorage, useUiSetting } from "../ui-settings";
import { uuidV4 } from "../uuid";
import type { Timers } from "../roads";
import { address, identity, menuOf, safeStop, type ModelTarget, type StopTarget, type Target } from "./command-menu";
import type { CommandSource, Focus, SteerCall } from "./command-types";
import { commandSource, type ControlSource } from "./command-source";
import { steerCall } from "./command-client";
import { destination, dispatch, replyFor, type Intent, type Pending } from "./command-wire";
import { ALL_EFFORTS } from "../model-picker";

export { steerCall };
export type { CommandGrant, CommandSource, Focus, SteerCall, Choice, Decision, Impact } from "./command-types";
type Panel = { kind: "stop"; target: StopTarget; draft?: string } | { kind: "model"; target: ModelTarget };
type Entry = { pin: Pending; complete?: () => void; result?: SteerReply; controller?: AbortController; problem?: string };
type Draft = { text: string; pin?: string };
const timingKey = "rpe:live-timing";

export class Steering {
  menu: ReturnType<typeof menuOf>;
  panel?: Panel;
  problem?: string;
  entries = new Map<string, Entry>();
  drafts = new Map<string, Draft>();
  history = new Map<string, string>();
  picked?: { scope: string; id: string };
  private answered = new Set<string>();
  get pendingAnswer() {
    return [...this.entries.values()].find(({ pin }) =>
      pin.request === "answer" || pin.request === "answerJob" || pin.request === "approval");
  }
  urgent = true;
  timing(urgent: boolean) {
    this.urgent = urgent;
    try { siteStorage(() => window.localStorage)?.setItem(timingKey, urgent ? "next" : "after"); }
    catch { /* Keep it for this view only. */ }
    this.redraw();
  }
  line?: (prefix: string) => void;
  waiting?: () => void;
  private origin?: HTMLElement;
  private closed = false;
  private changes = createStore(0);
  private stopReads = new AbortController();
  private last = false;
  get updates() { return this.changes; }
  get signal() { return this.stopReads.signal; }
  private disconnected?: ControlSource["page"];
  get stale() {
    return this.closed || !!this.disconnected && this.disconnected === this.source.page || !this.source.current(this.timers.now());
  }
  reset() {
    // The client also notifies us when other chats attach or reset.
    if (!this.stale || this.closed || !this.entries.size || this.disconnected === this.source.page) return;
    this.disconnected = this.source.page;
    this.last = true;
    this.cancel();
    this.redraw();
  }
  get board() { return this.source.board; }
  constructor(public source: ControlSource, public call: SteerCall, readonly timers: Timers,
    public limit: number, public timeout: number) {
    try { this.urgent = siteStorage(() => window.localStorage)?.getItem(timingKey) !== "after"; }
    catch { /* Site storage may be unavailable. */ }
    this.menu = menuOf(source, timers.now());
    this.last = this.stale;
  }

  redraw() { this.changes.update(n => n + 1); }
  private cancel() {
    this.stopReads.abort();
    for (const entry of this.entries.values()) entry.controller?.abort();
    this.panel = this.origin = undefined;
  }
  sync() {
    if (!this.stale && this.answered.size) {
      const visible = new Set(this.menu.decisions.map(identity));
      for (const key of this.answered) if (!visible.has(key)) this.answered.delete(key);
    }
    if (this.stale && !this.last) this.cancel();
    if (this.panel && (this.blocked(this.panel.target) ||
        JSON.stringify(this.menu.current(this.panel.target)) !== JSON.stringify(this.panel.target))) {
      this.dismiss();
      this.issue(words.changed);
    }
    if (!this.stale && this.last) {
      this.disconnected = undefined;
      this.stopReads = new AbortController();
      this.reconnect();
    }
    this.last = this.stale;
  }
  revoke() {
    if (this.closed) return;
    this.close();
    this.issue(words.access);
  }
  close() {
    this.closed = true;
    this.cancel();
    this.lastResult = undefined;
    this.disconnected = undefined;
    this.entries.clear();
    this.drafts.clear();
    this.history.clear();
    this.answered.clear();
    this.picked = undefined;
    this.waiting = this.line = undefined;
  }
  issue(message: string) {
    this.problem = message;
    this.redraw();
  }
  save(key: string, draft: Draft) {
    if (draft.text && !this.drafts.has(key) && this.drafts.size >= this.limit) {
      this.issue(words.full);
      return;
    }
    if (draft.text) this.drafts.set(key, draft);
    else this.drafts.delete(key);
    this.problem = undefined;
    this.redraw();
  }
  blocked(t?: Target) {
    if (this.stale || !t) return true;
    if ("id" in t && (this.answered.has(identity(t)) || !!this.pendingAnswer)) return true;
    const current = this.menu.current(t);
    return !current || ("expires" in current && current.expires !== undefined && this.timers.now() >= current.expires)
      || this.entries.has(identity(t));
  }
  dismiss() {
    const origin = this.origin;
    this.panel = this.origin = undefined;
    this.redraw();
    origin?.focus();
  }
  show(panel: Panel) {
    if (this.blocked(panel.target) || (panel.kind === "stop" ? !safeStop(panel.target) : !panel.target.change))
      return this.issue(words.unavailableControl);
    this.origin = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    this.problem = undefined;
    this.panel = panel;
    this.redraw();
  }
  confirm(panel: Panel) {
    if (panel !== this.panel || panel.kind !== "stop") return;
    this.dispatch({ kind: "stop", target: panel.target }, panel.draft);
    this.dismiss();
  }
  shortcut(key: string, focus: Focus | null): boolean {
    if (this.panel || this.stale) return false;
    if ((key === "/" || key === "@" || key === "#") && this.line) this.line(key);
    else if (key === "a" && this.waiting) this.waiting();
    else if (key === "r" || key === "m") {
      const target = this.menu.model(focus);
      if (!target) return false;
      if (key === "m") this.show({ kind: "model", target });
      else this.send({ kind: "retry", target });
    } else if (key === "p" || key === "P" || key === "s" || key === "S") {
      const target = key.toLowerCase() === key ? this.menu.session(focus) : this.menu.lane(focus);
      if (!target || (target.kind !== "session" && target.kind !== "lane")) return false;
      if (key === "s" || key === "S") this.show({ kind: "stop", target });
      else this.send({ kind: target.held ? "resume" : "pause", target });
    } else return false;
    return true;
  }

  send(i: Exclude<Intent, { kind: "stop" }>, draft?: string, resolved?: () => void) {
    this.dispatch(i, draft, resolved);
  }

  private dispatch(i: Intent, draft?: string, resolved?: () => void) {
    const t = i.target;
    // A press can land between a source update and the next board redraw.
    const fresh = menuOf(this.source, this.timers.now());
    const current = fresh.current(t);
    if (this.blocked(t) || !current || JSON.stringify(current) !== JSON.stringify(t))
      return this.issue(words.checkWork);
    if ((i.kind === "pause" && i.target.held !== false) || (i.kind === "resume" && i.target.held !== true) ||
        (i.kind === "stop" && !safeStop(i.target)) || (i.kind === "retry" && !i.target.retry) ||
        (i.kind === "tell" && !i.text.trim()) || (i.kind === "answer" && i.text !== "" && !i.text.trim()) ||
        (i.kind === "answerJob" && i.askAt !== undefined && (!Number.isSafeInteger(i.askAt) || i.askAt < 1)) ||
        (i.kind === "runOn" && (!i.target.change || !Object.values(i.on).some(v => v?.trim()) ||
          (i.on.effort !== undefined && !ALL_EFFORTS.includes(i.on.effort)))))
      return this.issue(words.unavailableAction);
    if (this.entries.size >= this.limit) return this.issue(words.checkPending);
    const key = identity(t);
    const head = fresh.head(t.press);
    const shown = this.menu.head(t.press);
    const expected = destination(i);
    if (!expected?.target.trim() || head?.scope.session !== shown?.scope.session ||
        head?.path.attempt !== shown?.path.attempt || head?.liveRev !== shown?.liveRev) return this.issue(words.checkWork);
    const pin: Pending = { key, label: address(t), ...expected, op: uuidV4(),
      generation: t.press.generation, rev: t.press.rev };
    const saved = draft ? this.drafts.get(draft) : undefined;
    const entry: Entry = { pin };
    this.entries.set(key, entry);
    this.problem = undefined;
    const remember = i.kind === "tell";
    const answering = "id" in t;
    entry.complete = () => {
      if (draft && saved && this.drafts.get(draft) === saved) {
        if (remember) {
          this.history.set(draft, saved.text);
          if (this.history.size > this.limit) this.history.delete(this.history.keys().next().value ?? "");
        }
        this.drafts.delete(draft);
      }
      if (answering) this.answered.add(key);
      resolved?.();
    };
    this.watch(entry, signal => dispatch(this.call, i, pin.op, signal), true);
  }

  private watch(entry: Entry, action: (signal: AbortSignal) => Promise<unknown>, mutation = false) {
    const { pin } = entry;
    const ctrl = entry.controller = new AbortController();
    const timeout = this.timers.setTimeout(() => ctrl.abort("timeout"), this.timeout);
    const finish = (result?: SteerReply, problem?: string) => {
      if (entry.controller !== ctrl) return;
      this.timers.clearTimeout(timeout);
      entry.controller = undefined;
      // A cut can retire and be replaced between two redraws.
      if (this.stale) {
        this.last = true;
        return;
      }
      entry.problem = problem;
      if (result) {
        entry.result = result;
        pin.digest = result.receipt.argsDigest;
      }
      if (result?.receipt.state === "effective" || result?.receipt.state === "refused") {
        this.entries.delete(pin.key);
        this.lastResult = { pin, result };
        if (result.receipt.state === "effective" && result.done !== false && result.answered !== false && result.did !== null && result.became !== null) entry.complete?.();
        // A reconnect may already have read the exact terminal page.
        // Recovering its Stop receipt cannot advance that run again.
        const { talk, page } = this.source;
        if (mutation || !talk || pin.request !== "stopTalk" || pin.target !== talk.session
          || result.receipt.state !== "effective" || page?.runs[0]?.state !== "ended") this.source.refresh();
      }
      this.redraw();
    };
    ctrl.signal.addEventListener("abort", () => finish(undefined,
      ctrl.signal.reason === "timeout" ? words.timeout : words.interrupted), { once: true });
    this.redraw();
    const fail = (error: unknown) => {
      if (entry.controller !== ctrl) return;
      if (error instanceof RpeError && (error.status === 401 || error.status === 403)) {
        this.revoke();
      } else if (mutation && error instanceof RpeError && [400, 404].includes(error.status)) {
        this.entries.delete(pin.key);
        finish(undefined, words.rejected);
        this.issue(words.rejectSelection);
        this.source.refresh();
      } else finish(undefined, words.uncertain);
    };
    try {
      action(ctrl.signal).then(raw => {
        const reply = replyFor(pin, raw);
        if (!reply) return finish(undefined, words.noReceipt);
        finish(reply);
      }, fail);
    } catch (error) { fail(error); }
  }

  lastResult?: { pin: Pending; result: SteerReply };
  check(entry: Entry) {
    if (this.stale || entry.controller || this.entries.get(entry.pin.key) !== entry) return;
    this.watch(entry, signal => this.call("GET /api/v1/live/receipts/:op", { op: entry.pin.op }, { signal, singleAttempt: true }));
  }
  reconnect() {
    // One outstanding receipt read per unresolved press. No timer polling.
    for (const entry of this.entries.values()) this.check(entry);
  }
}

export function useSteering(input: CommandSource, transport?: SteerCall): Steering {
  const { timers, client } = useApp();
  const { grant } = input;
  const source = commandSource(input, timers.now());
  const call = useMemo(() => transport ?? steerCall(client), [client, transport]);
  const limit = useUiSetting("boardRows");
  const timeout = useUiSetting("startMs");
  const steer = useMemo(() => new Steering(source, call, timers, limit, timeout), [source.id, source.signal, client]);
  useSelect(steer.updates, n => n);
  steer.call = call;
  steer.source = source;
  steer.timeout = timeout;
  steer.limit = limit;
  steer.menu = menuOf(source, timers.now(), steer.stale);
  useLayoutEffect(() => {
    // Wait for the watcher's authenticated replacement page before
    // checking pending operations on a reconnected road.
    const off = client.onReset(() => steer.reset());
    const revoke = () => {
      if (client.state.get().phase === "signed-out" || source.signal?.aborted) steer.revoke();
    };
    const watch = client.state.subscribe(revoke);
    source.signal?.addEventListener("abort", revoke, { once: true });
    revoke();
    return () => { source.signal?.removeEventListener("abort", revoke); off(); watch(); steer.close(); };
  }, [steer]);
  useLayoutEffect(() => {
    if (grant?.expires === undefined) return;
    const expires = grant.expires;
    let timer: unknown;
    const check = () => {
      const left = expires - timers.now();
      if (left <= 0 || !Number.isSafeInteger(expires)) return steer.revoke();
      timer = timers.setTimeout(check, Math.min(2 ** 31 - 1, left));
    };
    check();
    return () => timers.clearTimeout(timer);
  }, [steer, grant?.expires]);
  useLayoutEffect(() => { steer.sync(); });
  const expiry = [...steer.menu.choices, ...steer.menu.decisions].reduce(
    (next, item) => Math.min(next, item.expires ?? Infinity), Infinity);
  useLayoutEffect(() => {
    if (!Number.isFinite(expiry)) return;
    const timer = timers.setTimeout(() => steer.redraw(), Math.min(2 ** 31 - 1, Math.max(0, expiry - timers.now())));
    return () => timers.clearTimeout(timer);
  }, [steer, expiry]);
  return steer;
}
