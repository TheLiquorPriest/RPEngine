// Live §5.4–5.5. The board owns the subscription and reader identity.
// Both presentations observe one cut. None of these controls steers play.
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { Ref, ScopeRef } from "../../../shared/api";
import type { SceneEvent } from "../../../shared/scene-events";
import { useApp } from "../../app";
import { Icon } from "../../icons";
import { useSelect } from "../../store";
import { useUiSetting } from "../../ui-settings";
import { Campfire, Exchange, Pages } from "./campfire";
import { issues, labels, shortcut, speaker } from "./scene-facts";
import { pathKey, useSceneRead } from "./scene-read";
import { Tabletop } from "./tabletop";

export interface SceneProps {
  chat: string;
  path: ScopeRef;
  access: string | null;
  until?: number | null;
  layout: "wide" | "split" | "mobile";
  stale: boolean;
  revision: string | number;
  reset?: string | number;
  initial?: SceneAnchor;
  onAnchor?(anchor: SceneAnchor | null): void;
  onSpeakers?(speakers: readonly Speaker[]): void;
  operator?(speaker: Speaker): (() => void) | undefined;
  onReference?(ref: Ref): void;
}

export type Speaker = Pick<SceneEvent, "id" | "generation" | "actor" | "voice" | "understudy" | "playedBy" | "beat" | "take" | "parallelGroup">;

export interface SceneAnchor {
  view: "campfire" | "tabletop";
  at?: string;
  after?: string;
  event?: string;
  seq?: string;
  inspect?: boolean;
  beat?: string;
  take?: string;
  asOf?: string;
  generation?: string;
}

export function Scene(props: SceneProps) {
  const { access, chat, path, reset, until } = props;
  const { client, timers } = useApp();
  const signedOut = useSelect(client.state, state => state.phase === "signed-out");
  const initial = useRef(props.initial);
  const [expired, expire] = useState<number>();
  const denied = !access || signedOut || (until != null && (expired === until || !(until > timers.now())));
  const valid = !!(chat && path.space && path.epoch && path.branch && path.scene && path.turn);
  const scope = JSON.stringify([chat, access, pathKey(path), reset]);
  useLayoutEffect(() => {
    initial.current = undefined;
    if (denied || !valid) {
      props.onAnchor?.(null);
      props.onSpeakers?.([]);
      return;
    }
    if (until == null) return;
    let handle: unknown;
    function check() {
      const left = until! - timers.now();
      if (left <= 0) expire(until!);
      else handle = timers.setTimeout(check, Math.min(left, 2147483647));
    }
    check();
    return () => timers.clearTimeout(handle);
  }, [scope, denied, valid, until, timers]);

  // Treat replacement of the client itself as a new reader, even in the same chat.
  const [reader, replace] = useState(client);
  useLayoutEffect(() => replace(client), [client]);
  if (denied || !valid || reader !== client) return <p role="status" class="rpe-line">
    {denied ? issues.denied : "Select a recorded turn and scene."}
  </p>;
  return <Observer key={scope} {...props} initial={initial.current} />;
}

function Observer(props: SceneProps) {
  const saved = useRef(props.initial);
  const [denied, refuse] = useState(false);
  const [hidden, hide] = useState(() => document.visibilityState === "hidden");
  useLayoutEffect(() => {
    const change = () => hide(document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, []);
  if (denied) return <p role="status" class="rpe-line">{issues.denied}</p>;
  if (hidden || props.stale) return <p role="status" class="rpe-line">Scene paused until the board reconnects.</p>;
  return <Spectator {...props} onDenied={() => refuse(true)} initial={saved.current} onAnchor={anchor => {
    saved.current = anchor ?? undefined;
    props.onAnchor?.(anchor);
  }} />;
}

function Spectator(props: SceneProps & { onDenied(): void }) {
  const [initial] = useState(props.initial);
  const [view, switchTo] = useState(initial?.view ?? "campfire");
  const [picked, pick] = useState(initial?.event);
  const [back, remember] = useState<string>();
  const [open, inspect] = useState(!!(initial?.inspect && initial.event && initial.at));
  const [step, by] = useState<"beat" | "take">("beat");
  const root = useRef<HTMLElement>(null);
  const sheet = useRef<HTMLElement>(null);
  const returnTo = useRef<Element | null>(null);
  const focus = useRef<"sheet" | "row" | "back" | null>(null);
  const callbacks = useRef(props);
  callbacks.current = props;
  const { cut, frozen, freeze, loading, issue, gaps, pending, next, follow, first, retry } = useSceneRead(props, initial);
  const limit = useUiSetting("boardRows");
  const items = useMemo(() => cut?.items.slice(-limit) ?? [], [cut, limit]);
  const selected = (frozen && picked ? items.find(e => e.id === picked) : undefined) ?? items.at(-1);
  const previous = back && items.find(e => e.id === back);
  const mobile = props.layout === "mobile";
  const map = view === "tabletop";

  useLayoutEffect(() => {
    if (!issue) return;
    pick(undefined);
    remember(undefined);
    inspect(false);
    callbacks.current.onAnchor?.(null);
    if (issue === "denied") callbacks.current.onDenied();
  }, [issue]);

  useLayoutEffect(() => {
    if (!cut) return;
    callbacks.current.onAnchor?.({
      view, event: selected?.id, seq: selected?.seq, inspect: open, at: frozen ? cut.high : undefined, after: cut.after,
      beat: cut.query.beat, take: cut.query.take, asOf: cut.asOf, generation: cut.generation,
    });
  }, [cut, view, selected, frozen, open]);
  useLayoutEffect(() => {
    const speakers = items.filter(e => (e.kind === "speech" || e.kind === "aside")
      && (selected === e || selected?.parallelGroup && selected.parallelGroup === e.parallelGroup));
    callbacks.current.onSpeakers?.(speakers.map(speaker));
  }, [items, selected]);
  useLayoutEffect(() => () => callbacks.current.onSpeakers?.([]), []);

  useLayoutEffect(() => {
    const target = focus.current;
    focus.current = null;
    if (target === "sheet" && sheet.current) {
      sheet.current.scrollTop = 0;
      sheet.current.focus();
    }
    else if (target === "back" && returnTo.current instanceof HTMLElement && root.current?.contains(returnTo.current)) returnTo.current.focus();
    else if (target) (root.current?.querySelector<HTMLButtonElement>('[aria-current="true"]') ?? root.current)?.focus();
  });

  function pause() {
    if (!frozen) {
      freeze(true);
      pick(selected?.id);
    }
  }
  function select(event: SceneEvent, details: boolean) {
    freeze(true);
    if (details && !open) returnTo.current = mobile ? null : document.activeElement;
    if (open && details && selected && selected !== event) remember(selected.id);
    pick(event.id);
    inspect(details);
    if (details) focus.current = "sheet";
  }
  function readPage(load: () => void) {
    remember(undefined);
    pick(undefined);
    inspect(false);
    load();
  }
  function close() {
    focus.current = "back";
    inspect(false);
    remember(undefined);
  }
  function change(target: SceneAnchor["view"]) {
    if (open) focus.current = "row";
    remember(undefined);
    inspect(false);
    switchTo(target);
  }
  function stepTo(direction: number) {
    if (!selected) return;
    for (let i = items.indexOf(selected) + direction; items[i]; i += direction) {
      if (items[i][step] && items[i][step] !== selected[step]) return items[i];
    }
  }
  function move(event: SceneEvent) {
    select(event, open);
    if (!open) focus.current = "row";
  }
  const earlier = stepTo(-1);
  const later = stepTo(1);
  const events = selected && { selected, items, select, pause };

  return <section class="rpe-scene" data-layout={props.layout} aria-label="Scene" ref={root} tabIndex={-1}
    onKeyDown={e => {
      if (!shortcut(e)) return;
      if (open && e.key === "Escape") close();
      else if (e.key === "ArrowLeft" && earlier) move(earlier);
      else if (e.key === "ArrowRight" && later) move(later);
      else return;
      e.stopPropagation();
      e.preventDefault();
    }}>
    <div class="sc-bar sc-switch" role="group" aria-label="Scene view">
      <button aria-pressed={!map} onClick={() => change("campfire")}><Icon name="message" /> Campfire</button>
      <button aria-pressed={map} onClick={() => change("tabletop")}><Icon name="map" /> Spatial Tabletop</button>
    </div>
    <div class="sc-status" role="status" aria-atomic="true">
      {issue && issues[issue]}
      {loading && !cut ? " Reading scene…" : cut && <>
        {frozen ? "Frozen" : cut.more ? "Earlier records" : "Following"} · {cut.through} / {cut.high}
        {pending && <> · {pending} new</>}
      </>}
    </div>
    {issue === "gap" && <Pages items={gaps} name="gaps" render={gap => <span>#{gap.seq} · {gap.reason}</span>} />}
    {issue && !loading && issue !== "denied" && issue !== "joined" && <button onClick={retry}>Read again</button>}
    {cut && <>
      <div class="sc-bar sc-observe" role="group" aria-label="Observation" aria-busy={loading}>
        <button aria-pressed={frozen} disabled={frozen} onClick={pause}><Icon name="pause" /> Freeze</button>
        <button disabled={loading || (!frozen && !cut.more)} onClick={() => readPage(follow)}>
          <Icon name="fast-forward" /> {cut.more ? cut.query.beat || cut.query.take ? "Resume" : "Follow latest" : "Catch up"}
        </button>
        {cut.more && <button disabled={loading} onClick={() => readPage(next)}>Next page</button>}
        {cut.after && cut.after !== "0" && <button disabled={loading} onClick={() => readPage(first)}>From start</button>}
      </div>
      {!events && !loading && <p>No witnessed exchanges on this page.</p>}
    </>}
    {events && <>
      <div class="sc-bar" role="group" aria-label="Step through exchanges">
        <button disabled={!earlier} aria-label={"Previous " + step} onClick={() => earlier && move(earlier)}><Icon name="chevron-left" /></button>
        <button aria-pressed={step === "beat"} onClick={() => by("beat")}>Beat</button>
        <button aria-pressed={step === "take"} onClick={() => by("take")}>Take</button>
        <button disabled={!later} aria-label={"Next " + step} onClick={() => later && move(later)}><Icon name="chevron-right" /></button>
      </div>
      <div class="sc-main">
        <div class="sc-stack" hidden={mobile && open}>
          {map && <Tabletop {...events} />}
          {(!mobile || !open) && <>
            <Campfire {...events} compact={map} following={!frozen} />
            <button class="sc-inspect" onClick={() => select(events.selected, true)}>
              Inspect #{events.selected.seq} · {labels[events.selected.kind]}
            </button>
          </>}
        </div>
        {open && <section class="sc-sheet" aria-label="Selected exchange" tabIndex={-1} ref={sheet}>
          <div class="sc-bar">
            <button onClick={close}><Icon name="close" /> Close</button>
            {previous && <button onClick={() => select(previous, true)}>Back to #{previous.seq}</button>}
          </div>
          <Exchange key={events.selected.id} {...events} operator={props.operator} onReference={props.onReference}
            view={view} switchView={() => change(map ? "campfire" : "tabletop")} />
        </section>}
      </div>
    </>}
  </section>;
}
