// Live §5.3–5.5. One visible reader, driven by the board's existing follow.
// Remove this local route declaration when the shared routes are generated.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ScopeRef } from "../../../shared/api";
import type { SceneEvent, ScenePage, SceneQuery } from "../../../shared/scene-events";
import { useApp } from "../../app";
import { isJoined, RpeError } from "../../client";
import { useUiSetting } from "../../ui-settings";
import type { SceneAnchor, SceneProps } from "./scene";

declare module "../../../shared/api" {
  interface ApiRoutes {
    "GET /api/v1/chats/:chat/scenes/:scene/events": {
      params: { chat: string; scene: string };
      query: Pick<SceneQuery, keyof SceneQuery>;
      body: undefined;
      reply: ScenePage;
      paged: false;
      long: false;
      joined: true;
    };
  }
}

export function pathKey(p: ScopeRef) {
  return JSON.stringify([p.space, p.branch, p.epoch, p.reality, p.scene, p.input, p.turn, p.attempt, p.take]);
}

type Cut = ScenePage & { query: SceneQuery; after?: string };
type Request = { query: SceneQuery; previous?: Cut; replace?: boolean; restarted?: boolean; seeking?: boolean };
type Issue = "denied" | "changed" | "joined" | "unavailable" | "gap";

function check(ok: unknown): asserts ok {
  if (!ok) throw new RpeError(409, "stale");
}

function ordinal(s: string) {
  check(typeof s === "string" && /^(0|[1-9][0-9]*)$/.test(s) && Number.isSafeInteger(Number(s)));
  return Number(s);
}

function verified(page: ScenePage, scope: ScopeRef, request: Request, anchor?: SceneAnchor) {
  const { previous, query } = request;
  const high = ordinal(page.high);
  const through = ordinal(page.through);
  const from = ordinal((query.cursor ? previous?.through : query.after) ?? "0");
  check(page.scope && pathKey(scope) === pathKey(page.scope) && page.asOf && page.generation);
  check(through >= from && through <= high && page.more === (through < high)
    && (!page.more || (page.next && page.next !== query.cursor && through > from)));
  check(!query.at || page.high === query.at);
  const pinned = previous ?? anchor;
  check((!pinned?.asOf || pinned.asOf === page.asOf) && (!pinned?.generation || pinned.generation === page.generation));
  if (previous) check(query.cursor ? page.high === previous.high : high >= ordinal(previous.high));
  check(Array.isArray(page.items) && Array.isArray(page.gaps));
  let last = from;
  const seen = new Map((request.replace ? [] : previous?.items ?? []).map(item => [item.id, item]));
  const fresh: SceneEvent[] = [];
  for (const item of page.items) {
    check(item.id && item.generation && item.scene === scope.scene && (!query.beat || item.beat === query.beat)
      && (!query.take || item.take === query.take) && item.sourceRef && Array.isArray(item.basis));
    check(item.kind !== "aside" || (Array.isArray(item.audience) && item.audience.length));
    const prior = seen.get(item.id);
    if (prior) {
      check(JSON.stringify(prior) === JSON.stringify(item));
      continue;
    }
    const position = ordinal(item.seq);
    check(position > last && position <= through);
    last = position;
    fresh.push(item);
    seen.set(item.id, item);
  }
  return fresh;
}

export function useSceneRead(props: SceneProps, initial: SceneAnchor | undefined) {
  const { chat, path, revision } = props;
  const { client, timers } = useApp();
  const capacity = useRef(0);
  capacity.current = useUiSetting("boardRows");
  const redraw = useUiSetting("redrawMs");
  const timeout = useUiSetting("startMs");
  const [filters] = useState(() => ({ turn: path.turn!, beat: initial?.beat, take: initial?.take }));
  const [cut, show] = useState<Cut>();
  const [issue, fail] = useState<Issue>();
  const [gaps, missing] = useState<ScenePage["gaps"]>([]);
  const [pending, setPending] = useState("");
  const [frozen, setFrozen] = useState(!!initial?.at);
  const held = useRef(frozen);
  const dirty = useRef(false);
  const observed = useRef(revision);
  const last = useRef(0);
  const [request, read] = useState<Request | null>(() => ({
    query: { ...filters, after: initial?.after, at: initial?.at },
  }));

  function freeze(value: boolean) {
    held.current = value;
    setFrozen(value);
  }

  useLayoutEffect(() => {
    if (!request) return;
    const current = request;
    const { query, previous, replace } = current;
    const controller = new AbortController();
    const { signal } = controller;
    if (!query.cursor && !query.at) dirty.current = false;
    last.current = timers.now();
    function discard(reason: Issue) {
      show(undefined);
      fail(reason);
      freeze(false);
      setPending("");
      read((reason === "changed" || reason === "gap") && !current.restarted ? { query: filters, restarted: true } : null);
    }
    const deadline = timers.setTimeout(() => {
      controller.abort();
      discard("unavailable");
    }, timeout);

    async function load() {
      try {
        const page = await client.call("GET /api/v1/chats/:chat/scenes/:scene/events",
          { chat, scene: path.scene! }, { query, signal });
        if (signal.aborted) return;
        if (isJoined(page)) return discard("joined");
        const added = verified(page, path, current, current.restarted ? undefined : initial);
        const limit = capacity.current;
        if (page.gaps.length) {
          missing(page.gaps.slice(0, limit));
          return discard("gap");
        }
        // A frozen exchange can be beyond the first byte-bounded page.
        // Seek its recorded ordinal once and verify its identity again.
        const anchor = !previous && !current.restarted && initial?.at ? initial : undefined;
        const index = anchor?.event ? added.findIndex(e => e.id === anchor.event) : -1;
        if (anchor?.event && index < 0) {
          check(!current.seeking && page.more && anchor.seq && ordinal(anchor.seq) > ordinal(page.through));
          read({ query: { ...query, after: String(ordinal(anchor.seq) - 1) }, seeking: true });
          return;
        }
        if (previous && held.current && !query.cursor && !replace) {
          // A press can freeze a read already in flight. Retain no new bodies.
          const count = filters.beat || filters.take ? added.length : Number(page.high) - Number(previous.high);
          setPending(count || page.more ? String(count) + (page.more && (filters.beat || filters.take) ? "+" : "") : "");
        } else {
          // A small board can hold fewer rows than one server page. On
          // rewind or manual paging, resume at the last displayed ordinal.
          const clip = (query.at || query.cursor) && added.length > limit;
          const end = clip ? Math.max(limit, index + 1) : added.length;
          const batch = added.slice(0, end);
          const all = previous && !replace ? previous.items.concat(batch) : batch;
          const items = all.slice(-limit);
          const after = all.length > limit ? all[all.length - limit - 1].seq : previous && !replace ? previous.after : query.after;
          const partial = end < added.length ? { through: batch[end - 1].seq, more: true, next: undefined } : {};
          show({ ...page, ...partial, query, items, after });
          fail(undefined);
          missing([]);
          setPending("");
        }
        read(null);
      } catch (error) {
        if (signal.aborted) return;
        const status = error instanceof RpeError ? error.status : 0;
        discard(status === 401 || status === 403 ? "denied" : status === 409 ? "changed" : "unavailable");
      } finally {
        timers.clearTimeout(deadline);
      }
    }
    void load();
    return () => {
      controller.abort();
      timers.clearTimeout(deadline);
    };
  }, [request, client, timers]);

  useEffect(() => {
    if (revision !== observed.current) {
      observed.current = revision;
      dirty.current = true;
    }
    if (!dirty.current || !cut || request || cut.more) return;
    const id = timers.setTimeout(() => read({ query: { ...filters, after: cut.through }, previous: cut }),
      Math.max(0, last.current + redraw - timers.now()));
    return () => timers.clearTimeout(id);
  }, [revision, cut, request, redraw, timers]);

  function follow() {
    freeze(false);
    if (!cut) return;
    // A user opening a long scene can go straight to its newest ordinal.
    const after = cut.more && !filters.beat && !filters.take ? String(Math.max(0, Number(cut.high) - 1)) : cut.through;
    read({ query: { ...filters, after }, previous: cut, replace: cut.more });
  }

  function first() {
    freeze(true);
    if (cut) read({ previous: cut, replace: true, query: { ...filters, at: cut.high } });
  }

  function next() {
    if (!cut?.more) return;
    if (cut.next) read({ previous: cut, query: { ...cut.query, cursor: cut.next } });
    else read({ previous: cut, replace: true, query: { ...filters, after: cut.through, at: cut.high } });
  }

  return { cut, frozen, freeze, follow, next, first, pending, issue, gaps, loading: !!request,
    retry: () => read({ query: filters, restarted: true }) };
}
