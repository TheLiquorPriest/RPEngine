// Private bridge from the host's held writer inventory to startup, evidence
// and backup. No authority is minted here from a session name or a file.
import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { relative } from "node:path";
import type { AuthorityPort, DurablePort, HostUserScope, InventoryState } from "rp-harness/contract";
import type { App } from "../app/app";
import { removing, unplaced } from "../app/retained";
import { databaseIdentity, storeStamp, type BackupAdmission, type BackupPeer } from "../app/retained-backup";
import { sessionDatabases, storeOwner } from "../tree/session-database";
import type { FirstTalk } from "./authority/types";
import { requireEvidence, same, type EvidenceHost } from "./evidence/scope";

type Installation = Pick<App, "db" | "writes" | "config" | "paths" | "auth" | "builds" | "now">;
type Owner = { user: string; chat: string | undefined; session: string };
export type RetentionWriter = Omit<NonNullable<ReturnType<NonNullable<AuthorityPort["seat"]>>>, "current"> & {
  reporter?: import("./authority/types").Writer["reporter"];
  current(): (Owner & { store: string; generation: string; writer: string; attempt?: string }) | undefined;
};
type Recovery = { store: string; op: string; index: number };
type Provenance = EvidenceHost["provenance"];
type CopyOwner = ReturnType<typeof storeOwner>;

export function workObserver(writer: RetentionWriter, current: () => boolean) {
  const { work, reporter } = writer;
  const result: Pick<RetentionWriter, "work" | "reporter"> = {};
  if (work) result.work = query => {
    if (!current() || work !== writer.work) return "unknown";
    const state = work.call(writer, query);
    return current() && work === writer.work ? state : "unknown";
  };
  if (reporter) result.reporter = locator => {
    if (!current() || reporter !== writer.reporter) return;
    const key = reporter.call(writer, locator);
    if (current() && reporter === writer.reporter) return key;
  };
  return result;
}

export type TalkAlias = { session: string; origin: { kind: "talk"; opened: number } };
export type StageTalk = (item: TalkAlias, place: () => void) => {
  writer: RetentionWriter;
  commit(): void;
  close(): void;
};

export type RetentionRoot = Omit<BackupPeer, "path"> & {
  owner: Owner;
  writer: RetentionWriter;
  comparison?(session: string): RetentionWriter | undefined;
  member?(session: string): boolean;
  job?(session: string): string | undefined;
  stageTalk?: StageTalk;
  aliases: readonly string[];
  earlier?: boolean;
  catalog?: boolean;
};

export interface RetentionIssuer {
  // One aggregate revision, invalidated synchronously when ANY enrolled
  // writer, alias, generation, file binding or grant changes, even if barred.
  current(): { scope: HostUserScope; revision: string; state: InventoryState } | undefined;
  roots(scope: HostUserScope, scan: number, bytes: number, signal: AbortSignal):
    AsyncIterable<RetentionRoot>;
  pending(root: RetentionRoot, scan: number, signal: AbortSignal):
    AsyncIterable<{ keys: readonly Recovery[]; done: boolean }>;
  opened?(): void;
  refresh?(): void;
  refreshed?(): void;
  close(): Promise<void>;
}

type JobMember = { session: string; job: string };
type Inventory = {
  store(owner: Owner): string | undefined;
  seat(owner: Owner): RetentionWriter | undefined;
  catalog(user: string, chat: string | undefined): string | undefined;
};

const mounts = new WeakMap<Database, {
  inventory: Inventory;
  pristine(account: string): boolean;
  jobsOnly(owner: Owner, prior?: readonly JobMember[]): readonly JobMember[] | undefined;
  address(owner: Owner): { store: string; writer: NonNullable<ReturnType<RetentionWriter["current"]>> } | undefined;
  durable?: DurablePort;
  admit(): Promise<BackupAdmission>;
  owner(path: string): CopyOwner | undefined;
  opening(): boolean;
}>();
const starting = new WeakSet<Database>();
const key = (chat: string | undefined, session: string) => JSON.stringify([chat ?? null, session]);
const valid = (id: string) => typeof id === "string" && !!id.trim() && id.isWellFormed() && !id.includes("\0");
const complete = (ok: unknown) => requireEvidence(ok, "unavailable");

// Only the installed issuer's synchronous opened hook may finish physical
// startup. Observing a return gate or an unbarred database is insufficient.
export function openingRetention(db: Database) {
  return mounts.get(db)?.opening() === true;
}

export async function admitBackup(app: Installation) {
  const mount = mounts.get(app.db);
  requireEvidence(mount, "unavailable");
  return mount.admit();
}

// undefined means no retained copy is in progress. null is a refusal.
export function backupOwner(app: Installation, path: string) {
  return mounts.get(app.db)?.owner(path);
}

// Harness observes the same port identity it uses for guarded seat opens.
export function retainedDurable(db: Database) {
  return mounts.get(db)?.durable;
}

// Only the original mounted ports can join a store and its physical
// writer in one lookup. Long-lived observers still use seat().current().
export function retainedAddress(db: Database, ports: Inventory) {
  const mount = mounts.get(db);
  if (!mount) return;
  const installed = () => mounts.get(db) === mount && ports.seat === mount.inventory.seat
    && ports.store === mount.inventory.store && ports.catalog === mount.inventory.catalog;
  if (!installed()) return;
  return {
    address(owner: Owner) {
      const sample = installed() && mount.address(owner);
      if (sample && installed()) return sample;
    },
    pristine(account: string) {
      return installed() && mount.pristine(account);
    },
    jobsOnly(owner: Owner, prior?: readonly JobMember[]) {
      if (installed()) return mount.jobsOnly(owner, prior);
    },
  };
}

export async function mountRetention(app: Installation, issuer: RetentionIssuer, signal: AbortSignal, durable?: DurablePort) {
  const { db, builds, writes, paths } = app;
  const { readSources: rows, readBytes: bytes } = app.config.workers;
  const abort = new AbortController();
  const stopped = AbortSignal.any([signal, builds.withdrawing, abort.signal]);
  requireEvidence(!starting.has(db) && !mounts.has(db), "conflict");
  starting.add(db);
  let closing: Promise<void> | undefined;
  let admitted: BackupAdmission | undefined;
  function close() {
    if (!closing) {
      abort.abort();
      admitted?.release();
      closing = Promise.resolve().then(() => issuer.close()).finally(() => {
        mounts.delete(db);
        starting.delete(db);
      });
    }
    return closing;
  }
  try {
    const initial = issuer.current();
    requireEvidence(initial && initial.state === "ready" && valid(initial.revision), "unavailable");
    const scope = structuredClone(initial.scope);
    let revision = initial.revision;
    const { user, grant, generation } = scope;
    complete(scope.host === "rpe" && [user, generation, scope.principal, grant.space, grant.kind, grant.id, grant.rev, grant.digest].every(valid));
    let opened = false, scanned = false, walking = false, preparing = false, refreshing = false, failed = false;
    function live() {
      if (failed || stopped.aborted) return false;
      if (user !== app.config.lumiverse.user || user !== app.auth.owner) {
        failed = true;
        return false;
      }
      const now = issuer.current();
      return now?.state === "ready" && now.revision === revision && Bun.deepEquals(now.scope, scope, true);
    }
    function inventory(account: string) {
      requireEvidence(user === account && live(), "forbidden");
      const state: InventoryState = scanned && !refreshing && !removing(db, user) && !unplaced(db, user) ? "ready" : "unresolved";
      return { scope: { ...scope, grant: { ...grant } }, state, barred: !opened || preparing || refreshing || builds.writerBarred };
    }
    complete(live());
    const database = await databaseIdentity(paths.database);
    const placement = db.query<{ character: string; folder: string }, [string, string]>(
      "SELECT character,folder FROM tree_chat WHERE user=? AND chat=?");
    const disk = sessionDatabases({ files: paths.files, folders(account, chat) {
      const p = placement.get(account, chat);
      return p ? { character: p.character, chat: p.folder } : null;
    } });
    async function load(epoch: string) {
      const seats = new Map<string, { root: RetentionRoot; writer: RetentionWriter }>();
      const catalogs = new Map<string | undefined, string>();
      // Classify the complete membership during the existing inventory walk.
      // A chatless catalog has separate physical roots for its members.
      const jobs = new Map<string | undefined, JobMember[] | null>();
      const owners = new Map<string, CopyOwner>();
      const peers: BackupPeer[] = [];
      const roots = new Map<string, RetentionRoot>();
      const earlier = new Map<string, RetentionRoot>();
      const generations = new Map<string, Set<string>>();
      let remaining = bytes, count = 0, visited = 0;
      for await (const record of issuer.roots(structuredClone(scope), rows, bytes, stopped)) {
        const { writer, member, comparison, job, stageTalk, ...metadata } = record;
        complete(Array.isArray(record.aliases) && record.aliases.length + (record.history?.length ?? 0) < remaining);
        const root = { ...structuredClone(metadata), writer, member, comparison, stageTalk };
        const { owner, store, aliases, file, history } = root;
        const { chat, session } = owner;
        complete(live() && Object.hasOwn(owner, "chat") && owner.user === user && root.generation === generation);
        for (const group of [[store, session], aliases, history ?? [], chat === undefined ? [] : [chat]]) {
          for (const id of group) {
            complete(id.length <= remaining && valid(id) && (remaining -= Buffer.byteLength(id)) >= 0);
            if (++visited % rows === 0) await new Promise<void>(resolve => setImmediate(resolve));
          }
        }
        const held = writer.current();
        requireEvidence(held && Object.hasOwn(held, "chat") && held.chat === chat && held.user === user && held.session === session &&
          held.generation === generation && held.store === store && valid(held.writer) &&
          (held.attempt === undefined || valid(held.attempt)), "unavailable");
        const pinned = structuredClone(held);
        const placed = chat === undefined ? null : placement.get(user, chat);
        complete(chat === undefined || placed);
        const address = root.earlier ? await disk.earlier(owner) :
          await disk.file(chat === undefined ? { user, session } : { user, chat });
        const path = relative(paths.files, address);
        const copy = storeOwner(path, user, chat !== undefined && placed ? [{ chat, ...placed }] : []);
        complete(copy && ("chat" in copy ? copy.chat : undefined) === chat &&
          ("session" in copy ? copy.session === session : !root.earlier) && !owners.has(path));
        complete(!path.includes("\\") && !path.split("/").some(part => !part || part === "." || part === ".."));
        const peer = { path, store, generation, file, history };
        await storeStamp(paths.files, peer);
        owners.set(path, copy);
        peers.push(peer);
        const known = new Set([generation, ...(history ?? [])]);
        complete(!roots.has(store) && known.size === 1 + (history?.length ?? 0));
        generations.set(store, known);
        roots.set(store, root);
        count += 1 + (history?.length ?? 0);
        complete((remaining -= Buffer.byteLength(path) + Buffer.byteLength(generation) + Buffer.byteLength(held.writer) +
          Buffer.byteLength(held.attempt ?? "") + 64) >= 0);
        if (root.earlier) {
          complete(!root.catalog);
          earlier.set(store, root);
        }
        if (root.catalog) {
          complete(!catalogs.has(chat));
          catalogs.set(chat, session);
        }
        function current(name: string, observer: RetentionWriter, expected: typeof pinned) {
          if (!live() || revision !== epoch || (member && !member(name))) return false;
          const now = observer.current();
          if (chat !== undefined && !Bun.deepEquals(placement.get(user, chat), placed, true)) failed = true;
          return !failed && !!now && Object.hasOwn(now, "chat") && Bun.deepEquals(now, expected, true);
        }
        complete(current(session, writer, pinned));
        if (root.earlier || history?.length || !job) jobs.set(chat, null);
        if (root.earlier) continue;
        function register(name: string, observer: RetentionWriter) {
          const address = key(chat, name);
          const identity = { ...pinned, session: name };
          const held = () => current(name, observer, root.comparison ? identity : pinned);
          seats.set(address, { root, writer: {
            current: () => held() ? { ...identity } : undefined,
            check(task) {
              if (!held()) return "unknown";
              const state = observer.check(task);
              return held() ? state : "unknown";
            },
            ...workObserver(observer, held),
            until: task => held() ? observer.until?.(task) : undefined,
            interrupted: run => held() && observer.interrupted(run) === true && held(),
          } });
        }
        for (const name of [session, ...aliases]) {
          if (++visited % rows === 0) await new Promise<void>(resolve => setImmediate(resolve));
          complete(live() && (remaining -= 32) >= 0);
          const address = key(chat, name);
          complete(!seats.has(address));
          if (jobs.get(chat) !== null && !(root.catalog && name === session)) {
            const id = job?.(name);
            const group = jobs.get(chat) ?? [];
            if (!id || group.length >= rows) jobs.set(chat, null);
            else {
              group.push({ session: name, job: id });
              jobs.set(chat, group);
            }
          }
          // The same signed member must witness a history opening and
          // answer the physical comparison. Never mix observer identities.
          const observer = name !== session && root.comparison ? root.comparison(name) : writer;
          requireEvidence(observer, "unavailable");
          register(name, observer);
        }
        if (stageTalk && chat && root.catalog && jobs.get(chat)?.length) {
          root.stageTalk = (item, place) => {
            const { session: name } = item;
            const cost = Buffer.byteLength(name) + 32;
            complete(cost <= remaining && valid(name) && !seats.has(key(chat, name)));
            const pending = stageTalk(item, place);
            return {
              ...pending,
              commit() {
                pending.commit();
                remaining -= cost;
                root.aliases = [...root.aliases, name];
                register(name, pending.writer);
                jobs.set(chat, null);
              },
            };
          };
        }
      }
      return { seats, owners, roots, peers, count, catalogs, earlier, generations, jobs };
    }
    type View = Awaited<ReturnType<typeof load>>;
    let view = await load(revision);
    let lease = Symbol();

    // Harness holds the task observer for as long as the physical seat
    // stays open. Only an authenticated append with every old binding
    // verified below may advance that observer to the new inventory.
    function seat(owner: Owner): RetentionWriter | undefined {
      const found = lookup(owner);
      if (!found) return;
      const at = lease, address = key(owner.chat, owner.session);
      const store = found.root.store;
      let active = true;
      function bound() {
        if (!active) return;
        // A missing sample, including one during replacement, retires
        // this observer even if the same name appears again.
        active = false;
        if (at !== lease || refreshing) return;
        const next = view.seats.get(address);
        if (next?.root.store !== store) return;
        const identity = next.writer.current();
        if (!identity) return;
        active = true;
        return { identity, writer: next.writer };
      }
      return {
        ...workObserver(found.writer, () => bound()?.writer === found.writer),
        current: () => bound()?.identity,
        check: task => bound()?.writer.check(task) ?? "unknown",
        until: task => bound()?.writer.until?.(task),
        interrupted: run => bound()?.writer.interrupted(run) === true,
      };
    }

    function lookup(owner: Owner) {
      if (owner.user !== user || !Object.hasOwn(owner, "chat") || !valid(owner.session) ||
          (owner.chat !== undefined && !valid(owner.chat))) return;
      const found = view.seats.get(key(owner.chat, owner.session));
      const identity = found?.writer.current();
      if (found && identity) return { ...found, identity };
    }
    function heldRoot(root: RetentionRoot) {
      const now = root.writer.current();
      return live() && now && now.store === root.store && now.generation === generation &&
        now.user === user && now.chat === root.owner.chat && now.session === root.owner.session &&
        (!root.member || root.member(now.session));
    }
    // Bound every slice of verification. The issuer revision guards the
    // complete set between slices and at synchronous publication.
    async function verify(candidate: View) {
      complete(live() && !unplaced(db, user) && !removing(db, user));
      let visited = 0;
      for (const { writer } of candidate.seats.values()) {
        complete(writer.current());
        if (++visited % rows === 0) await new Promise<void>(resolve => setImmediate(resolve));
      }
      for (const root of candidate.earlier.values()) {
        complete(heldRoot(root));
        if (++visited % rows === 0) await new Promise<void>(resolve => setImmediate(resolve));
      }
      type Peer = { store: string; generation: string };
      const next = db.query<Peer, [number, number, string, string, string]>(
        `SELECT CASE WHEN octet_length(store)<=? THEN store END AS store,
          CASE WHEN octet_length(generation)<=? THEN generation END AS generation
          FROM evidence_peer WHERE user=? AND (store,generation)>(?,?)
          ORDER BY evidence_peer.store,evidence_peer.generation LIMIT 1`);
      complete(!db.query("SELECT 1 FROM evidence_peer WHERE user=? AND store=''").get(user));
      let last: Peer = { store: "", generation: "" };
      for (;;) {
        const peer = next.get(bytes, bytes, user, last.store, last.generation);
        if (!peer) break;
        complete(candidate.generations.get(peer.store)?.has(peer.generation));
        last = peer;
        if (++visited % rows === 0) await new Promise<void>(resolve => setImmediate(resolve));
      }
      complete(live());
    }
    await verify(view);

    async function* walk(candidate: View, size: number, cancel: AbortSignal) {
      for (const root of candidate.roots.values()) {
        complete(!cancel.aborted && heldRoot(root));
        let done = false;
        for await (const page of issuer.pending(root, size, cancel)) {
          complete(!done && !cancel.aborted && heldRoot(root) && Array.isArray(page.keys) &&
            page.keys.length <= size && typeof page.done === "boolean");
          let budget = bytes;
          const batch: Recovery[] = [];
          for (const { store, op, index } of page.keys) {
            complete(store === root.store && op.length <= budget && valid(op) && Number.isSafeInteger(index) && index >= 0 &&
              (budget -= Buffer.byteLength(store) + Buffer.byteLength(op) + 8) >= 0);
            batch.push({ store, op, index });
          }
          done = page.done;
          yield batch;
          complete(!cancel.aborted && heldRoot(root));
        }
        complete(done);
      }
      for (const peer of candidate.peers) {
        complete(!cancel.aborted);
        await storeStamp(paths.files, peer);
      }
      await database();
      complete(!cancel.aborted);
      await verify(candidate);
    }

    async function* pending(account: string, scan: number, stop: AbortSignal) {
      complete(!opened && !walking && !scanned && account === user && Number.isSafeInteger(scan) && scan > 0);
      walking = true;
      try {
        yield* walk(view, Math.min(scan, rows), AbortSignal.any([stop, stopped]));
        scanned = true;
      } finally { walking = false; }
    }

    // Place through the original writer while admission is barred. Only an
    // append is safe in place. A loss or a new pending operation needs startup.
    async function refresh(place: (held: () => boolean, publish: () => void) => Promise<void>, authorized?: () => boolean,
      inspect?: () => Promise<void>) {
      complete(opened && !admitted && !preparing && !refreshing && !builds.barred && live());
      const deadline = performance.now() + app.config.service.drainWaitMs;
      const hold = { id: randomUUID(), until: app.now() + app.config.service.drainWaitMs };
      let placing = false;
      const held = () => placing && builds.barred && !builds.maintenance && !stopped.aborted &&
        performance.now() < deadline && app.now() < hold.until && (refreshing ? builds.reserved(hold.id) : preparing && builds.held(hold.id));
      // The existing inventory stays barred and intact during exclusive
      // reservation. Resample its exact activity lease before queueing the
      // transaction. Once the write begins only the new cut can certify idle.
      function publish() {
        complete(preparing && authorized?.() && held() && live());
        preparing = false;
        refreshing = true;
      }
      try {
        const work = authorized ? builds.refreshWork(hold, authorized) : builds.recoveryWork(hold);
        complete(await work === "idle" && builds.held(hold.id) && live());
        if (authorized) {
          await verify(view);
          complete(authorized() && live() && builds.held(hold.id));
          // Take the original HTTP press synchronously. An unavailable
          // read before placement has not changed the current inventory.
          if (inspect) {
            await inspect();
            complete(authorized() && live() && builds.held(hold.id));
          }
        }
        placing = true;
        if (authorized) preparing = true;
        else refreshing = true;
        await place(held, publish);
        await writes.settled();
        complete(refreshing && held() && (!authorized || authorized()));
        issuer.refresh?.();
        const next = issuer.current();
        requireEvidence(next && next.revision !== revision && valid(next.revision) && same(next.scope, scope), "unresolved");
        revision = next.revision;
        const changed = await load(revision);
        let visited = 0;
        for (const [id, old] of view.roots) {
          const added = changed.roots.get(id);
          requireEvidence(added && same(added.owner, old.owner) && added.catalog === old.catalog &&
            added.earlier === old.earlier && added.file.dev === old.file.dev && added.file.ino === old.file.ino &&
            same(added.history, old.history) && heldRoot(old) && same(added.writer.current(), old.writer.current()), "unresolved");
          const past = old.earlier ? new Set(added.aliases) : undefined;
          for (const alias of old.aliases) {
            complete(past ? past.has(alias) : changed.seats.get(key(old.owner.chat, alias))?.root === added);
            if (++visited % rows === 0) await new Promise<void>(resolve => setImmediate(resolve));
          }
        }
        for await (const batch of walk(changed, rows, stopped)) complete(batch.length === 0);
        // The pending walk can outlive an old observer even when its
        // replacement still proves the same physical identity.
        for (const [id, old] of view.roots) {
          if (++visited % rows === 0) await new Promise<void>(resolve => setImmediate(resolve));
          complete(heldRoot(old) && same(old.writer.current(), changed.roots.get(id)?.writer.current()));
        }
        complete(held() && live() && (!authorized || authorized()));
        if (!authorized) lease = Symbol();
        issuer.refreshed?.();
        view = changed;
        refreshing = false;
        complete(live() && builds.held(hold.id) && !db.inTransaction && !writes.waiting && (!authorized || authorized()));
      } catch (error) {
        if (placing || !live()) {
          failed = true;
          await close();
        }
        throw error;
      } finally {
        preparing = refreshing = false;
        builds.release(hold.id);
      }
    }

    // The only live addition is the first Talk on a complete Jobs-only
    // catalog. Pin the exact membership and lease across the queued write.
    async function firstTalk(chat: string, store: string, item: TalkAlias, { page, members }: FirstTalk,
      place: () => void, signal: AbortSignal) {
      const root = view.roots.get(store);
      const group = view.jobs.get(chat);
      const stage = root?.stageTalk;
      requireEvidence(root?.catalog && root.owner.chat === chat && stage && group?.length &&
        group.length === root.aliases.length && root.owner.session === view.catalogs.get(chat), "unavailable");
      const pinned = lease;
      const ready = () => opened && !preparing && !refreshing && !admitted && !builds.barred && !builds.writerBarred &&
        pinned === lease && view.roots.get(store) === root && view.jobs.get(chat) === group &&
        inventory(user).state === "ready" && heldRoot(root) &&
        group.every(({ session }) => lookup({ user, chat, session })?.root === root);
      let pending: ReturnType<StageTalk> | undefined;
      try {
        complete(ready() && page() && members());
        await writes.run(() => {
          complete(ready() && page() && members());
          pending = stage(item, place);
          complete(ready() && pending.writer.current() && members(item.session) && page());
        }, undefined, signal);
        // Another queued write can end the page after COMMIT. Retain the
        // signed member on its own proof. The caller rechecks the page before posting.
        requireEvidence(pending && !db.inTransaction && ready() && pending.writer.current() && members(item.session), "stale");
        pending.commit();
      } catch (error) {
        pending?.close();
        throw error;
      }
    }

    function provenance(held: Provenance): Provenance {
      return (into, operation, origin) => {
        if (preparing || refreshing || into !== db || !db.inTransaction || !live() || operation.host !== scope.host || operation.user !== user ||
            !Object.hasOwn(operation, "chat") || removing(db, user)) return;
        // The operation owner rechecks its own (possibly historical) grant,
        // visible closure and approval. Account identity alone cannot do so.
        const proof = held(db, operation, origin);
        if (proof?.complete !== true || !Array.isArray(proof.sources) || !Array.isArray(proof.peers) ||
            proof.sources.length + proof.peers.length > rows || !live()) return;
        let available = bytes;
        const take = (id: string) => typeof id === "string" && id.length <= available && valid(id) &&
          (available -= Buffer.byteLength(id)) >= 0;
        const sources = [...proof.sources];
        const bound = new Set<RetentionRoot>();
        for (const peer of proof.peers) {
          if (![peer.session, peer.generation, peer.store].every(take) || (peer.chat !== undefined && !take(peer.chat))) return;
          const root = view.earlier.get(peer.store) ?? lookup({ user, chat: peer.chat, session: peer.session })?.root;
          if (!Object.hasOwn(peer, "chat") || !root || root.store !== peer.store || !heldRoot(root) ||
              root.owner.chat !== peer.chat || (root.earlier && root.owner.session !== peer.session) ||
              !view.generations.get(peer.store)?.has(peer.generation)) return;
          bound.add(root);
          if (root.owner.session !== peer.session)
            sources.push({ chat: peer.chat, kind: "session", item: root.owner.session });
        }
        if ("session" in operation) {
          if (typeof operation.session !== "string") return;
          const seat = lookup({ user, chat: operation.chat, session: operation.session });
          if (!seat || !bound.has(seat.root) || !view.generations.get(seat.root.store)?.has(operation.generation)) return;
          sources.push({ chat: operation.chat, kind: "session", item: operation.session });
        }
        for (const source of proof.sources) {
          const { chat } = source;
          if (!Object.hasOwn(source, "chat") || (chat !== undefined && !take(chat)) || ("item" in source && !take(source.item))) return;
          if (source.kind === "session") {
            const seat = lookup({ user, chat, session: source.item });
            if (!seat || !bound.has(seat.root)) return;
          } else if ("item" in source) {
            const table = source.kind === "run" ? "turn_run" : source.kind === "job" ? "job" : "turn";
            const location = table === "job" ? "coalesce(chat,'')" : "chat";
            if (!db.query(`SELECT 1 FROM ${table} WHERE user=? AND id=? AND ${location} IS ?`)
              .get(user, source.item, chat ?? (table === "job" ? "" : null))) return;
          } else if (chat !== undefined && !placement.get(user, chat)) return;
        }
        if (operation.path.turn && !db.query("SELECT 1 FROM turn WHERE user=? AND id=? AND chat=?")
          .get(user, operation.path.turn, operation.chat ?? "")) return;
        if (origin.table === "work_claim") {
          const { binding } = origin.value;
          const seat = lookup({ user, chat: operation.chat, session: binding.session });
          if (!seat || !bound.has(seat.root) || seat.root.store !== binding.store) return;
          if (binding.seat.kind === "turn" && !db.query("SELECT 1 FROM turn_run WHERE user=? AND id=? AND chat=? AND session=?")
            .get(user, binding.seat.run, operation.chat ?? "", binding.session)) return;
          if (binding.seat.kind === "job" && !db.query("SELECT 1 FROM job WHERE user=? AND id=? AND coalesce(chat,'')=?")
            .get(user, binding.seat.job, operation.chat ?? "")) return;
        }
        if (!live() || sources.length + proof.peers.length > rows) return;
        return { complete: true, peers: proof.peers, sources };
      };
    }

    async function admit(): Promise<BackupAdmission> {
      complete(opened && !admitted && !preparing && !refreshing && live() && !builds.barred);
      const hold = { id: randomUUID(), until: app.now() + app.config.service.drainWaitMs };
      const valid = () => builds.held(hold.id) && !builds.maintenance && !writes.waiting && !db.inTransaction &&
        live() && !removing(db, user) && inventory(user).state === "ready";
      try {
        complete(await builds.recoveryWork(hold) === "idle");
        await writes.settled();
        complete(valid());
        const stamp = await database();
        await verify(view);
        complete(valid());
        const gate: BackupAdmission = {
          user, complete: true, rows: Math.max(rows, view.count), bytes, peers: structuredClone(view.peers), valid,
          async confirm() {
            if (!valid() || await database() !== stamp || !valid() || await builds.recoveryWork(hold) !== "idle") return false;
            await verify(view);
            return valid();
          },
          release() {
            if (admitted === gate) admitted = undefined;
            builds.release(hold.id);
          },
        };
        admitted = gate;
        return gate;
      } catch (error) {
        builds.release(hold.id);
        throw error;
      }
    }
    let opening: "open" | "return" | undefined;
    const ports = {
      store: (owner: Owner) => lookup(owner)?.root.store,
      seat,
      catalog(account: string, chat: string | undefined) {
        const session = view.catalogs.get(chat);
        if (session && lookup({ user: account, chat, session })) return session;
      },
    };
    mounts.set(db, {
      inventory: ports,
      // A completed zero-store walk agrees with the signed count. A missing
      // catalog alone cannot distinguish a first visit from lost history.
      pristine(account) {
        if (user !== account || !opened || !scanned || preparing || refreshing || admitted || builds.barred ||
          builds.writerBarred || db.inTransaction || view.roots.size || view.seats.size || view.earlier.size) return false;
        return live() && !!db.query(`SELECT 1 FROM retention_owner
          WHERE user=? AND generation=? AND stores=0
            AND NOT EXISTS(SELECT 1 FROM retention_store) AND NOT EXISTS(SELECT 1 FROM retention_alias)
            AND NOT EXISTS(SELECT 1 FROM retention_original) AND NOT EXISTS(SELECT 1 FROM talk_authorization)
            AND NOT EXISTS(SELECT 1 FROM evidence_peer) AND NOT EXISTS(SELECT 1 FROM evidence_retention)
            AND NOT EXISTS(SELECT 1 FROM talk) AND NOT EXISTS(SELECT 1 FROM session) AND NOT EXISTS(SELECT 1 FROM job)
            AND NOT EXISTS(SELECT 1 FROM turn) AND NOT EXISTS(SELECT 1 FROM turn_run)
            AND NOT EXISTS(SELECT 1 FROM chat) AND NOT EXISTS(SELECT 1 FROM tree_chat)`).get(user, generation);
      },
      jobsOnly(owner, prior) {
        if (!opened || preparing || refreshing || builds.barred ||
          db.inTransaction && (!prior || prior !== view.jobs.get(owner.chat)) ||
          owner.session !== view.catalogs.get(owner.chat) || !lookup(owner)?.root.catalog) return;
        return view.jobs.get(owner.chat) ?? undefined;
      },
      address(owner) {
        const at = view;
        const found = !refreshing && lookup(owner);
        if (found && !refreshing && view === at && !stopped.aborted && !failed)
          return { store: found.root.store, writer: found.identity };
      },
      durable,
      admit, owner: path => !admitted ? undefined : admitted.valid() ? view.owners.get(path) ?? null : null,
      opening: () => opening !== undefined && !stopped.aborted && builds.inventoryStartup === opening,
    });
    return {
      inventory, pending, provenance, close, refresh, firstTalk, ...ports,
      open() {
        complete(scanned && !opened && !opening);
        complete(live() && inventory(user).state === "ready");
        const gate = builds.inventoryStartup;
        requireEvidence(gate === "open" || gate === "return" && builds.confirmReturningInventory(), "unavailable");
        opening = gate;
        try {
          issuer.opened?.();
          opened = true;
        } finally { opening = undefined; }
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
