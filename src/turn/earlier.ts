import { lstatSync, realpathSync } from "node:fs";
import { reserveEarlierTalk } from "rp-harness";
import type { DurablePort } from "rp-harness/contract";
import type { App, CallAuth } from "../app";
import { observePageIssues } from "../app/auth";
import { takeInspection } from "../app/presses";
import { authenticated } from "./authority/owner";
import { identity, location } from "./earlier-observation";
import { exclusive, stamp } from "./retention-placement";

type Page = { user: string; auth: CallAuth; signal: AbortSignal };
type Verify = (chat: string | null, signal: AbortSignal) => Promise<() => boolean>;
const readers = new WeakMap<App, ReturnType<typeof reader>>();

export function mountEarlierReader(app: App, verify: Verify) {
  readers.set(app, reader(app, verify));
}

export function earlierReader(app: App) {
  return readers.get(app);
}

const unavailable = { kind: "unavailable" as const };

function reader(app: App, verify: Verify) {
  const { auth, db, paths, secrets, builds, workers } = app;
  const { url, user } = app.config.lumiverse;
  const { database, files } = paths;
  const issued = observePageIssues(auth, db, true);
  const original = identity(database);
  function fresh(page: CallAuth) {
    return !!original && !!url && !!user && user === auth.owner && app.auth === auth && app.db === db &&
      app.config.lumiverse.url === url && app.config.lumiverse.user === user && app.secrets === secrets &&
      !!page.credential && authenticated(app, page) && issued(page.credential, app.now());
  }
  async function inspect(call: Page, session: string, chat: string | null, cold: () => boolean, durable: DurablePort) {
    const handoff = takeInspection(call);
    if (!handoff || !original || !user || call.user !== user || !fresh(call.auth)) return unavailable;
    const { readTimeoutSeconds, readBytes, readSources } = app.config.workers;
    const signal = AbortSignal.any([call.signal, builds.stopping, builds.withdrawing, workers.closed,
      ...(readTimeoutSeconds === null ? [] : [AbortSignal.timeout(readTimeoutSeconds * 1000)])]);
    const limits = { scan: readSources, bytes: Math.min(readBytes, app.config.live.boardReadBytes) };
    let leave: (() => void) | undefined;
    let reserved: Awaited<ReturnType<typeof reserveEarlierTalk>>;
    let stopped: Promise<void> | undefined;
    let checking: Promise<void> | undefined;
    async function authorized() {
      signal.throwIfAborted();
      // The installed chat lookup has no cancellation parameter. End the
      // request on abort but keep charging its place until that lookup ends.
      const pending = verify(chat, signal);
      checking = pending.then(() => {}, () => {});
      const cancelled = Promise.withResolvers<never>();
      const cancel = () => cancelled.reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
      try { return await Promise.race([pending, cancelled.promise]); }
      finally { signal.removeEventListener("abort", cancel); }
    }
    function release() {
      const free = () => {
        reserved?.release();
        if (checking) void checking.then(leave);
        else leave?.();
      };
      if (stopped) void stopped.then(free);
      else free();
    }
    let sent = false;
    try {
      signal.throwIfAborted();
      leave = workers.admitRead(user);
      // All serving writes (including rollbacks) and commits from any other
      // connection invalidate the worker's call, kv and placement comparison.
      const version = () => db.query<{ v: string }, []>(
        "SELECT data_version || '/' || total_changes() AS v FROM pragma_data_version").get()?.v;
      const cut = version(), saved = stamp(secrets.path);
      const owner = await exclusive(paths.root);
      const active = () => !signal.aborted && !builds.barred && !db.inTransaction &&
        owner() && !!cut && version() === cut && saved && stamp(secrets.path) === saved && original === identity(database) &&
        paths.files === files && paths.database === database && cold() && fresh(call.auth);
      if (!active() || realpathSync.native(files) !== files ||
          db.query("SELECT 1 FROM session WHERE user=? AND id=?").get(user, session) ||
          db.query("SELECT 1 FROM job WHERE user=? AND id=?").get(user, session) ||
          chat !== null && !db.query(`SELECT 1 FROM chat WHERE user=? AND id=? AND deleted IS NULL
            AND source_chat IS NULL AND source_message IS NULL`).get(user, chat)) return unavailable;

      const ownerKey = chat === null ? { user, session } : { user, chat };
      const path = await location(db, files).file(ownerKey);
      const older = chat === null ? undefined : await durable.earlier({ user, session, chat });
      const placed = () => active() && (!older || !lstatSync(older, { throwIfNoEntry: false }));
      if (!placed() || path !== await durable.file(ownerKey) || !identity(path) || !placed()) return unavailable;
      const { dev, ino } = lstatSync(path, { bigint: true });
      const selected = { user, chat: chat ?? undefined, session, file: { dev, ino }, limits };
      reserved = await reserveEarlierTalk({ durable }, { current: () => placed() ? selected : undefined }, signal);
      const hold = reserved;
      if (!hold?.current()) return unavailable;
      const verified = await authorized();
      if (!verified() || !await hold.recheck()) return unavailable;
      const result = await workers.run("earlierTalk", { database, identity: original, files, selected }, [],
        { signal, dispatched: exit => { stopped = exit; } });
      if (!result || !verified() || !hold.current()) return unavailable;
      const final = await authorized();
      const current = () => {
        try { return verified() && final() && hold.current(); }
        catch { return false; }
      };
      if (!await hold.recheck() || !current()) return unavailable;
      handoff({ current, release });
      sent = true;
      return result;
    } catch {
      return unavailable;
    } finally {
      if (!sent) release();
    }
  }
  return { fresh, inspect };
}
