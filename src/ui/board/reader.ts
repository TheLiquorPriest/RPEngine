// §5.3. The authenticated point read owns the reader lifetime. Board
// observations can invalidate that lifetime but never create one.
import { useLayoutEffect, useMemo, useState } from "preact/hooks";
import { RpeError, type RpeClient } from "../client";
import { useApp } from "../app";
import { useUiSettings } from "../ui-settings";
import { commandWords } from "./command-words";
import type { CommandGrant, CommandSource } from "./command-types";
import { useBoardView, useBoardWatch } from "./data";
import { check, deadline, samePath, where } from "./read";
import { type BoardWatch, type Selection, selectionId } from "./watch";

// Remove this declaration when the board routes are generated.
interface ReaderRoute {
  "GET /api/v1/live/board-reader": {
    params: Record<string, never>;
    query: { chat?: string; turn?: string; session?: string; run?: string; generation?: string };
    reply: Omit<CommandGrant, "signal" | "talk"> & { target?: { session: string; run: string; generation: string } };
    joined: false; body: undefined; long: false; paged: false;
  };
}
declare module "../../shared/api" {
  interface ApiRoutes extends ReaderRoute {}
}

/** A point read for an already selected page. No follow or board walk. */
export async function readBoardReader(client: RpeClient, selection: Selection, signal: AbortSignal) {
  const { chat, turn, target, talk } = selection;
  const id = selectionId(selection);
  check((chat === null || chat.trim()) && (turn === undefined || chat !== null && turn.trim())
    && (!talk || chat === null && !target && !turn && talk.session.trim() && talk.run.trim() && talk.generation.trim())
    && (!target || (target.scope.chat ?? null) === chat && (!turn || target.scope.turn === turn)
      && target.scope.session.trim() && target.run.trim() && target.generation.trim()));
  const query = target ? { ...where(target), run: target.run } : talk
    ? { session: talk.session, run: talk.run, generation: talk.generation } : { chat: chat ?? undefined, turn };
  const reply = await client.call("GET /api/v1/live/board-reader", {}, { query, signal, singleAttempt: true });
  signal.throwIfAborted();
  const { user, access, scope, expires, target: exact } = reply;
  check(id === selectionId(selection) && reply.chat === chat && user.trim() && /^[a-f0-9]{64}$/.test(access)
    && scope.space.trim() && scope.branch.trim() && scope.epoch.trim()
    && (expires === undefined || Number.isSafeInteger(expires))
    && (target ? target.scope.user === user && target.scope.turn === scope.turn && exact?.run === target.run
      && exact.generation === target.generation && exact.session === target.scope.session
      : talk ? scope.turn === undefined && exact?.session === talk.session && exact.run === talk.run && exact.generation === talk.generation
      : !exact && (!turn || scope.turn === turn) && (chat !== null || scope.turn === undefined)));
  return { user, chat, access, scope, expires, ...(talk && { talk: exact }) };
}

interface Held {
  client: RpeClient;
  id: string;
  grant: CommandGrant;
  verified(): boolean;
}

/** Mount once above either layout. The original hook remains the sole
 * consumer of the board, its follow, and unresolved command receipts. */
export function useReaderBoard(selection: Selection, attachment?: CommandSource["attachment"]) {
  const { client, timers } = useApp();
  const settings = useUiSettings();
  const [version, restart] = useState(0);
  const id = JSON.stringify([selectionId(selection), version]);
  const [held, set] = useState<Held>();
  const grant = held?.client === client && held.id === id && !held.grant.signal.aborted ? held.grant : null;
  const watch = useBoardWatch(selection, version);
  const owner = useMemo<{ read?(): void; observe?(watch: BoardWatch): void }>(() => ({}), [client, timers, settings, id]);

  useLayoutEffect(() => {
    let request: AbortController | undefined;
    let current: { grant: CommandGrant; stop: AbortController } | undefined;
    let expiry: unknown;
    let verified = false;
    let mismatch: Pick<CommandGrant, "access" | "scope"> | undefined;
    let view: BoardWatch | undefined;
    let retryOnPage = false;

    // Suspend use synchronously, including presses between two redraws.
    // Only an unchanged point observation may resume this same lifetime.
    function publish(ready: boolean) {
      verified = ready;
      if (current) set({ client, id, grant: current.grant, verified: () => verified });
    }
    function retire() {
      if (expiry !== undefined) timers.clearTimeout(expiry);
      expiry = undefined;
      verified = false;
      current?.stop.abort();
      current = undefined;
    }
    function clear() {
      request?.abort();
      request = undefined;
      retryOnPage = false;
      retire();
    }
    function revoke() {
      clear();
      set(undefined);
    }
    // Either side can arrive first. A current page can retire a grant,
    // never supply one. Keep an independent read already in flight and
    // allow at most one correction for a persistently mismatching scope.
    function invalidateMismatch() {
      const page = view?.model.board;
      if (!current || !view || !page || view.loading || view.stale || view.problem !== null
        || !view.current(selection)) return false;
      const { grant } = current;
      if (page.access === grant.access && samePath(page.scope, grant.scope)) {
        mismatch = undefined;
        return false;
      }
      retire();
      set(undefined);
      if (!request && page.access && view.access === page.access
        && (mismatch?.access !== page.access || !samePath(mismatch.scope, page.scope))) {
        mismatch = { access: page.access, scope: page.scope };
        void read();
      }
      return true;
    }
    function expire() {
      const until = current?.grant.expires;
      if (until === undefined) return;
      const left = until - timers.now();
      if (left <= 0) return revoke();
      expiry = timers.setTimeout(expire, Math.min(left, 2147483647));
    }
    async function read() {
      const { phase } = client.state.get();
      if (client.visible?.get() === false || client.missing.get()?.length || phase !== "direct" && phase !== "relay") return;
      request?.abort();
      publish(false);
      const attempt = request = new AbortController();
      const release = deadline(timers, settings.values.get().startMs, attempt);
      try {
        const next = await readBoardReader(client, selection, attempt.signal);
        if (request !== attempt) return;
        attempt.signal.throwIfAborted();
        if (next.expires !== undefined && next.expires <= timers.now()) return revoke();
        request = undefined;
        const prior = current?.grant;
        if (prior && next.user === prior.user && next.access === prior.access
          && next.expires === prior.expires && samePath(next.scope, prior.scope)) return publish(true);
        retire();
        const stop = new AbortController();
        const grant = { ...next, signal: stop.signal };
        current = { grant, stop };
        if (invalidateMismatch()) return;
        publish(true);
        expire();
      } catch (error) {
        if (request !== attempt) return;
        if (error instanceof RpeError && [0, 408, 503].includes(error.status)) return;
        revoke();
      } finally {
        release();
        if (request === attempt) request = undefined;
      }
    }
    owner.read = () => {
      // With no retained access the watch may have been refused outright.
      // An explicit refresh must first produce a new page in that case.
      if (view && view.problem !== null && !view.access) retryOnPage = true;
      else void read();
    };
    owner.observe = watch => {
      view = watch;
      if (watch.problem !== null) {
        // A refusal drops access. A failed read retains the correlation
        // but cannot settle a pending press, even if a new page arrives.
        if (!watch.access) revoke();
        else verified = false;
        return;
      }
      if (retryOnPage && !watch.loading && !watch.stale && watch.model.board && watch.current(selection)) {
        retryOnPage = false;
        void read();
      } else invalidateMismatch();
    };
    const off = client.state.subscribe(({ phase }) => {
      retryOnPage = false;
      if (phase === "signed-out") revoke();
      else if (phase === "direct" || phase === "relay") void read();
      else {
        verified = false;
        request?.abort();
        request = undefined;
      }
    });
    const shown = client.visible?.subscribe(visible => {
      if (visible) void read();
      else {
        request?.abort();
        request = undefined;
        publish(false);
      }
    });
    const permissions = client.missing.subscribe(missing => {
      if (missing?.length) revoke();
      else if (!current && !request) void read();
    });
    void read();
    return () => {
      permissions();
      shown?.();
      off();
      delete owner.read;
      delete owner.observe;
      clear();
    };
  }, [owner]);

  useLayoutEffect(() => { owner.observe?.(watch); }, [owner, watch]);
  const data = useBoardView({ ...watch, current: s => !!held?.verified() && watch.current(s) },
    selection, grant, attachment);
  function refresh() {
    if (!owner.read) return;
    watch.refresh();
    owner.read();
  }
  // Refresh never restarts a refused follow. Only an explicit page
  // reopening can release it and start a new authenticated lifetime.
  const reopen = watch.refused && !watch.access || data.steer.problem === commandWords.access
    ? () => { if (owner.read) restart(n => n + 1); } : undefined;
  return { ...data, model: watch.model, expires: grant?.expires, stale: watch.stale || !watch.current(selection), refresh, reopen };
}
