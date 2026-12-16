// §5.3. The authenticated point read owns the reader lifetime. Board
// observations can invalidate that lifetime but never create one.
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { RpeClient } from "../client";
import { useApp } from "../app";
import { useUiSettings } from "../ui-settings";
import type { CommandGrant, CommandSource } from "./command-types";
import { useBoard } from "./data";
import { check, deadline, samePath, where } from "./read";
import { type Selection, selectionId } from "./watch";

// Remove this declaration when the board routes are generated.
interface ReaderRoute {
  "GET /api/v1/live/board-reader": {
    params: Record<string, never>;
    query: { chat?: string; turn?: string; session?: string; run?: string; generation?: string };
    reply: Omit<CommandGrant, "signal"> & { target?: { session: string; run: string; generation: string } };
    joined: false; body: undefined; long: false; paged: false;
  };
}
declare module "../../shared/api" {
  interface ApiRoutes extends ReaderRoute {}
}

/** A point read for an already selected page. No follow or board walk. */
export async function readBoardReader(client: RpeClient, selection: Selection, signal: AbortSignal) {
  const { chat, turn, target } = selection;
  const id = selectionId(selection);
  check((chat === null || chat.trim()) && (turn === undefined || chat !== null && turn.trim())
    && (!target || (target.scope.chat ?? null) === chat && (!turn || target.scope.turn === turn)
      && target.scope.session.trim() && target.run.trim() && target.generation.trim()));
  const query = target ? { ...where(target), run: target.run } : { chat: chat ?? undefined, turn };
  const reply = await client.call("GET /api/v1/live/board-reader", {}, { query, signal, singleAttempt: true });
  signal.throwIfAborted();
  const { user, access, scope, expires, target: exact } = reply;
  check(id === selectionId(selection) && reply.chat === chat && user.trim() && /^[a-f0-9]{64}$/.test(access)
    && scope.space.trim() && scope.branch.trim() && scope.epoch.trim()
    && (expires === undefined || Number.isSafeInteger(expires))
    && (target ? target.scope.user === user && target.scope.turn === scope.turn && exact?.run === target.run
      && exact.generation === target.generation && exact.session === target.scope.session
      : !exact && (!turn || scope.turn === turn) && (chat !== null || scope.turn === undefined)));
  return { user, chat, access, scope, expires };
}

interface Held {
  client: RpeClient;
  id: string;
  grant: CommandGrant;
}

/** Mount once above either layout. The original hook remains the sole
 * consumer of the board, its follow, and unresolved command receipts. */
export function useReaderBoard(selection: Selection, attachment?: CommandSource["attachment"]) {
  const { client, timers } = useApp();
  const settings = useUiSettings();
  const id = selectionId(selection);
  const [held, set] = useState<Held>();
  const grant = held?.client === client && held.id === id && !held.grant.signal.aborted ? held.grant : null;
  const data = useBoard(selection, grant, attachment);
  const owner = useRef<{ revoke(): void; read(): void } | undefined>(undefined);

  useLayoutEffect(() => {
    let request: AbortController | undefined;
    let current: { grant: CommandGrant; stop: AbortController } | undefined;
    let expiry: unknown;
    function clear() {
      request?.abort();
      request = undefined;
      if (expiry !== undefined) timers.clearTimeout(expiry);
      expiry = undefined;
      current?.stop.abort();
      current = undefined;
    }
    function revoke() {
      clear();
      set(undefined);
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
      if (phase !== "direct" && phase !== "relay") return;
      request?.abort();
      const attempt = request = new AbortController();
      const release = deadline(timers, settings.values.get().startMs, attempt);
      try {
        const next = await readBoardReader(client, selection, attempt.signal);
        if (request !== attempt) return;
        attempt.signal.throwIfAborted();
        if (next.expires !== undefined && next.expires <= timers.now()) return revoke();
        const prior = current?.grant;
        if (prior && next.user === prior.user && next.access === prior.access
          && next.expires === prior.expires && samePath(next.scope, prior.scope)) return;
        request = undefined;
        clear();
        const stop = new AbortController();
        const grant = { ...next, signal: stop.signal };
        current = { grant, stop };
        set({ client, id, grant });
        expire();
      } catch {
        if (request === attempt) revoke();
      } finally {
        release();
        if (request === attempt) request = undefined;
      }
    }
    owner.current = { revoke, read };
    const off = client.state.subscribe(({ phase }) => {
      if (phase === "signed-out") revoke();
      else if (phase === "direct" || phase === "relay") void read();
      else {
        request?.abort();
        request = undefined;
      }
    });
    void read();
    return () => {
      off();
      owner.current = undefined;
      clear();
    };
  }, [client, timers, settings, id]);

  // A rendering update is not a reason to acquire a reader. Only loss
  // or a different catalog identity can invalidate the current selection.
  const page = data.steer.source.page;
  const identity = page && JSON.stringify([page.access, page.scope]);
  useLayoutEffect(() => {
    if (data.problem && !page) owner.current?.revoke();
    else if (page && grant && (page.access !== grant.access || !samePath(page.scope, grant.scope))) {
      owner.current?.revoke();
      owner.current?.read();
    }
  }, [identity, data.problem]);
  return data;
}
