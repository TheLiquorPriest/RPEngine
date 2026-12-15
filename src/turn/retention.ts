// Private bridge from the host's held writer inventory to startup, evidence
// and backup. No authority is minted here from a session name or a file.
import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { relative } from "node:path";
import type { AuthorityPort, HostUserScope, InventoryState } from "rp-harness/contract";
import type { App } from "../app/app";
import { removing, unplaced } from "../app/retained";
import { databaseIdentity, requirePeers, storeStamp, type BackupAdmission, type BackupPeer } from "../app/retained-backup";
import { sessionDatabases, storeOwner } from "../tree/session-database";
import { requireEvidence, same, type EvidenceHost } from "./evidence/scope";

type Installation = Pick<App, "db" | "writes" | "config" | "paths" | "auth" | "builds" | "now">;
type Owner = { user: string; chat: string | undefined; session: string };
type Writer = NonNullable<ReturnType<NonNullable<AuthorityPort["seat"]>>> & {
  current(): (Owner & { store: string; generation: string; writer: string }) | undefined;
};
type Recovery = { store: string; op: string; index: number };
type Provenance = EvidenceHost["provenance"];
type CopyOwner = ReturnType<typeof storeOwner>;

export type RetentionRoot = Omit<BackupPeer, "path"> & {
  owner: Owner;
  writer: Writer;
  aliases: readonly string[];
  earlier?: boolean;
  catalog?: boolean;
};

export interface RetentionIssuer {
  // One aggregate revision, invalidated synchronously when ANY enrolled
  // writer, alias, generation, file binding or grant changes, even if barred.
  current(): { scope: HostUserScope; revision: string; state: InventoryState } | undefined;
  roots(scope: HostUserScope, scan: number, bytes: number, signal: AbortSignal):
    Promise<{ complete: true; roots: readonly RetentionRoot[] }>;
  pending(root: RetentionRoot, scan: number, signal: AbortSignal):
    AsyncIterable<{ keys: readonly Recovery[]; done: boolean }>;
  close(): Promise<void>;
}

const mounts = new WeakMap<Database, { admit(): Promise<BackupAdmission>; owner(path: string): CopyOwner | undefined }>();
const starting = new WeakSet<Database>();
const key = (chat: string | undefined, session: string) => JSON.stringify([chat ?? null, session]);
const valid = (id: string) => typeof id === "string" && !!id.trim() && id.isWellFormed() && !id.includes("\0");
const complete = (ok: unknown) => requireEvidence(ok, "unavailable");

export async function admitBackup(app: Installation) {
  const mount = mounts.get(app.db);
  requireEvidence(mount, "unavailable");
  return mount.admit();
}

// undefined means no retained copy is in progress. null is a refusal.
export function backupOwner(app: Installation, path: string) {
  return mounts.get(app.db)?.owner(path);
}

export async function mountRetention(app: Installation, issuer: RetentionIssuer, signal: AbortSignal) {
  const { db, builds, writes, paths } = app;
  const { readSources: rows, readBytes: bytes } = app.config.workers;
  const abort = new AbortController();
  const stopped = AbortSignal.any([signal, builds.stopping, abort.signal]);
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
    const { scope, revision } = structuredClone(initial);
    const { user, grant, generation } = scope;
    complete(scope.host === "rpe" && [user, generation, scope.principal, grant.space, grant.kind, grant.id, grant.rev, grant.digest].every(valid));
    let opened = false, scanned = false, walking = false;
    function live() {
      if (stopped.aborted || user !== app.config.lumiverse.user || user !== app.auth.owner) return false;
      const now = issuer.current();
      return now?.state === "ready" && now.revision === revision && same(now.scope, scope);
    }
    function inventory(account: string) {
      requireEvidence(user === account && live(), "forbidden");
      const state: InventoryState = scanned && !unplaced(db, user) ? "ready" : "unresolved";
      return { scope: structuredClone(scope), state, barred: !opened || builds.barred };
    }
    complete(live());
    const database = await databaseIdentity(paths.database);
    const list = await issuer.roots(structuredClone(scope), rows, bytes, stopped);
    complete(live() && list.complete === true && Array.isArray(list.roots) && list.roots.length <= rows);
    const placement = db.query<{ character: string; folder: string }, [string, string]>(
      "SELECT character,folder FROM tree_chat WHERE user=? AND chat=?");
    const disk = sessionDatabases({ files: paths.files, folders(account, chat) {
      const p = placement.get(account, chat);
      return p ? { character: p.character, chat: p.folder } : null;
    } });
    const seats = new Map<string, { root: RetentionRoot; writer: Writer }>();
    const catalogs = new Map<string | undefined, string>();
    const owners = new Map<string, CopyOwner>();
    const peers: BackupPeer[] = [];
    const roots: RetentionRoot[] = [];
    let left = rows, remaining = bytes;
    for (const record of list.roots) {
      const { writer, ...metadata } = record;
      complete(Array.isArray(record.aliases) && (left -= 1 + record.aliases.length + (record.history?.length ?? 0)) >= 0);
      const root = { ...structuredClone(metadata), writer };
      const { owner, store, aliases, file, history } = root;
      const { chat, session } = owner;
      complete(live() && Object.hasOwn(owner, "chat") && owner.user === user && root.generation === generation);
      for (const id of [store, session, ...aliases, ...(history ?? []), ...(chat === undefined ? [] : [chat])])
        complete(id.length <= remaining && valid(id) && (remaining -= Buffer.byteLength(id)) >= 0);
      const held = writer.current();
      requireEvidence(held && Object.hasOwn(held, "chat") && held.chat === chat && held.user === user && held.session === session &&
        held.generation === generation && held.store === store && valid(held.writer), "unavailable");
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
      roots.push(root);
      if (root.catalog) {
        complete(!catalogs.has(chat));
        catalogs.set(chat, session);
      }
      function current() {
        if (!live()) return false;
        const now = writer.current();
        return !!now && Object.hasOwn(now, "chat") && same(now, pinned) &&
          (chat === undefined || same(placement.get(user, chat), placed));
      }
      complete(current());
      for (const name of [session, ...aliases]) {
        const address = key(chat, name);
        complete(!seats.has(address));
        seats.set(address, { root, writer: {
          current: () => current() ? { ...pinned, session: name } : undefined,
          check(task) {
            if (!current()) return "unknown";
            const state = writer.check(task);
            return current() ? state : "unknown";
          },
          until: task => current() ? writer.until?.(task) : undefined,
          interrupted: run => current() && writer.interrupted(run) === true && current(),
        } });
      }
    }
    function lookup(owner: Owner) {
      if (owner.user !== user || !Object.hasOwn(owner, "chat") || !valid(owner.session) ||
          (owner.chat !== undefined && !valid(owner.chat))) return;
      const found = seats.get(key(owner.chat, owner.session));
      if (found?.writer.current()) return found;
    }
    function verify() {
      complete(live() && !unplaced(db, user) && !removing(db, user));
      for (const root of roots) complete(lookup(root.owner)?.root === root);
      requirePeers(db, user, peers, rows, bytes);
    }
    verify();

    async function* pending(account: string, scan: number, stop: AbortSignal) {
      complete(!opened && !walking && !scanned && account === user && Number.isSafeInteger(scan) && scan > 0);
      const cancel = AbortSignal.any([stop, stopped]);
      const size = Math.min(scan, rows);
      walking = true;
      try {
        for (const root of roots) {
          complete(!cancel.aborted && lookup(root.owner)?.root === root);
          let done = false;
          for await (const page of issuer.pending(root, size, cancel)) {
            complete(!done && !cancel.aborted && lookup(root.owner)?.root === root && Array.isArray(page.keys) &&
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
            complete(!cancel.aborted && lookup(root.owner)?.root === root);
          }
          complete(done);
        }
        for (const peer of peers) {
          complete(!cancel.aborted);
          await storeStamp(paths.files, peer);
        }
        await database();
        complete(!cancel.aborted);
        verify();
        scanned = true;
      } finally { walking = false; }
    }

    function provenance(held: Provenance): Provenance {
      return (into, operation, origin) => {
        if (into !== db || !db.inTransaction || !live() || operation.host !== scope.host || operation.user !== user ||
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
          const found = lookup({ user, chat: peer.chat, session: peer.session });
          if (!Object.hasOwn(peer, "chat") || !found || found.root.store !== peer.store ||
              (peer.generation !== generation && !found.root.history?.includes(peer.generation))) return;
          bound.add(found.root);
          if (found.root.owner.session !== peer.session)
            sources.push({ chat: peer.chat, kind: "session", item: found.root.owner.session });
        }
        if ("session" in operation) {
          if (typeof operation.session !== "string") return;
          const seat = lookup({ user, chat: operation.chat, session: operation.session });
          if (!seat || !bound.has(seat.root) || (operation.generation !== generation &&
              !seat.root.history?.includes(operation.generation))) return;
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
            if (!db.query(`SELECT 1 FROM ${table} WHERE user=? AND id=? AND chat IS ?`).get(user, source.item, chat ?? null)) return;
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
          if (binding.seat.kind === "job" && !db.query("SELECT 1 FROM job WHERE user=? AND id=? AND chat IS ?")
            .get(user, binding.seat.job, operation.chat ?? null)) return;
        }
        if (!live() || sources.length + proof.peers.length > rows) return;
        return { complete: true, peers: proof.peers, sources };
      };
    }

    async function admit(): Promise<BackupAdmission> {
      complete(opened && !admitted && live() && !builds.barred);
      const hold = { id: randomUUID(), until: app.now() + app.config.service.drainWaitMs };
      const valid = () => builds.held(hold.id) && !builds.maintenance && !writes.waiting && !db.inTransaction &&
        live() && !removing(db, user) && inventory(user).state === "ready";
      try {
        complete(await builds.recoveryWork(hold) === "idle");
        await writes.settled();
        complete(valid());
        const stamp = await database();
        verify();
        complete(valid());
        const gate: BackupAdmission = {
          user, complete: true, rows, bytes, peers: structuredClone(peers), valid,
          async confirm() {
            if (!valid() || await database() !== stamp || !valid() || await builds.recoveryWork(hold) !== "idle") return false;
            verify();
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
    mounts.set(db, { admit, owner: path => !admitted ? undefined : admitted.valid() ? owners.get(path) ?? null : null });
    return {
      inventory, pending, provenance, close,
      store: (owner: Owner) => lookup(owner)?.root.store,
      seat: (owner: Owner) => lookup(owner)?.writer,
      catalog(account: string, chat: string | undefined) {
        const session = catalogs.get(chat);
        if (session && lookup({ user: account, chat, session })) return session;
      },
      open() {
        complete(scanned && !opened && !builds.barred);
        verify();
        opened = true;
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
