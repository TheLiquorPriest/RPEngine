// Startup reads Engine placement indexes and directory entries only. Each
// candidate must independently resolve through the installed writer lease.
import { lstat, opendir } from "node:fs/promises";
import { join } from "node:path";
import type { DurablePort, HostUserScope, WorkRef } from "rp-harness/contract";
import type { App } from "../app/app";
import { CHATS_FOLDER, JOBS_FOLDER, SESSIONS_FOLDER } from "../tree/layout";
import { SESSION_DATABASE } from "../tree/session-database";
import { requireEvidence, same } from "./evidence/scope";
import { workObserver, type RetentionIssuer, type RetentionRoot, type RetentionWriter } from "./retention";

export type Location = { chat: string; session?: string } | { chat: undefined; session: string };
type Memo = { op: string; index: number };
type Page<T> = { items: readonly T[]; done: boolean };
export type Membership =
  | { kind: "catalog" }
  | { kind: "talk"; opened: number }
  | { kind: "session"; scene: string; openedBy: string; first?: true }
  | { kind: "job-seat"; job: string }
  | { kind: "job"; job: string; started: number; turn?: string };
type Member = { session: string; origin: Membership };

export interface PhysicalWriter {
  writer: RetentionWriter;
  comparison?(session: string): RetentionWriter | undefined;
  stageTalk?: RetentionRoot["stageTalk"];
  file: RetentionRoot["file"];
  history: readonly string[];
  catalog: boolean;
  origin: Membership;
  // Strictly increasing keys, from the same held writer. Include every
  // alias except the physical owner. No synthesized task ownership.
  aliases(after: string | undefined, rows: number, bytes: number, signal: AbortSignal): Promise<Page<Member>>;
  pending(generation: string, after: Memo | undefined, rows: number, bytes: number, signal: AbortSignal): Promise<Page<Memo>>;
}

export interface RetentionOwner {
  readonly durable?: DurablePort;
  /** Only the held physical writer can attest a new file before publication. */
  issuingWriter?(): string | undefined;
  placedJob?(user: string, job: string, session: string): void;
  placeChat?(chat: string, place: () => Promise<void>): Promise<void>;
  // Original birth and signed inventory under the currently held writer.
  continuity?(writer: string, store: string): string | undefined;
  current(): { scope: HostUserScope; revision: string; stores: number } | undefined;
  resolve(location: Location, signal: AbortSignal, file: RetentionRoot["file"],
    member: (session: string, work: WorkRef) => boolean): Promise<PhysicalWriter | undefined>;
  opened(): void;
  refresh(): void;
  refreshed(): void;
  close(): Promise<void>;
}

const part = (name: string) => !!name && name !== "." && name !== ".." && !/[\\/\0]/.test(name) && name.isWellFormed();
const pause = () => new Promise<void>(resolve => setImmediate(resolve));

async function entry(path: string) {
  try { return await lstat(path, { bigint: true }); }
  catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
}

export async function* locations(app: App, user: string, size: number, bytes: number, signal: AbortSignal) {
  const { files } = app.paths;
  async function directory(path: string) {
    const found = await entry(path);
    if (found) requireEvidence(found.isDirectory(), "unavailable");
    return !!found;
  }
  async function* candidate(folder: string, location: Location) {
    signal.throwIfAborted();
    const file = join(folder, SESSION_DATABASE);
    const found = await entry(file);
    requireEvidence(!await entry(file + "-journal"), "unavailable");
    for (const suffix of ["-wal", "-shm"]) {
      const sidecar = await entry(file + suffix);
      requireEvidence(!sidecar || found && sidecar.isFile() && sidecar.nlink === 1n, "unavailable");
    }
    if (!found) return;
    requireEvidence(found.isFile() && found.nlink === 1n, "unavailable");
    yield { location, file: { dev: found.dev, ino: found.ino } };
  }
  async function* sessions(parent: string, chat: string | undefined) {
    const folder = join(parent, SESSIONS_FOLDER);
    const dir = await entry(folder);
    if (!dir) return;
    requireEvidence(dir.isDirectory(), "unavailable");
    for await (const item of await opendir(folder, { bufferSize: size })) {
      signal.throwIfAborted();
      requireEvidence(!item.isSymbolicLink(), "unavailable");
      if (!item.isDirectory()) continue;
      requireEvidence(part(item.name), "unavailable");
      yield* candidate(join(folder, item.name), { chat, session: item.name });
    }
  }
  if (!await directory(files)) return;
  const chats = join(files, CHATS_FOLDER);
  const placed = await directory(chats);
  type Place = { chat: string; character: string; folder: string };
  const next = app.db.query<Place, [number, number, number, string, string]>(
    `SELECT CASE WHEN octet_length(chat)<=? THEN chat END AS chat,
      CASE WHEN octet_length(character)<=? THEN character END AS character,
      CASE WHEN octet_length(folder)<=? THEN folder END AS folder
      FROM tree_chat WHERE user=? AND chat>? ORDER BY tree_chat.chat LIMIT 1`);
  requireEvidence(!app.db.query("SELECT 1 FROM tree_chat WHERE user=? AND chat=''").get(user), "unavailable");
  let after = "", used = 0;
  for (;;) {
    signal.throwIfAborted();
    const row = next.get(bytes, bytes, bytes, user, after);
    if (!row) break;
    const { chat, character, folder } = row;
    requireEvidence(!!chat && part(character) && part(folder) && Buffer.byteLength(chat + character + folder) <= bytes, "unavailable");
    const parent = join(chats, character), base = join(parent, folder);
    if (placed && await directory(parent) && await directory(base)) {
      yield* candidate(base, { chat });
      yield* sessions(base, chat);
    }
    after = chat;
    if (++used === size) {
      used = 0;
      await pause();
    }
  }
  const jobs = join(files, JOBS_FOLDER);
  if (await directory(jobs)) yield* sessions(jobs, undefined);
}

// A catalog is a separately authenticated aggregate, never a renamed
// thread. Jobs have an indexed id, not an index on their serialized session.
export function placedMember(app: App, user: string, chat: string | undefined, { session, origin }: Member, catalog: boolean): boolean {
  const { db } = app;
  const { readBytes } = app.config.workers;
  if (chat !== undefined && !db.query("SELECT 1 FROM chat WHERE user=? AND id=? AND deleted IS NULL").get(user, chat)) return false;
  const talk = db.query("SELECT 1 FROM talk WHERE user=? AND id=?").get(user, session);
  const scene = db.query("SELECT 1 FROM session WHERE user=? AND id=?").get(user, session);
  if (catalog) return origin.kind === "catalog" && !talk && !scene;
  if (origin.kind === "talk") return !scene && Number.isSafeInteger(origin.opened) &&
    !!db.query("SELECT 1 FROM talk WHERE user=? AND id=? AND chat IS ? AND opened=?")
      .get(user, session, chat ?? null, origin.opened);
  if (origin.kind === "session") return !talk && chat !== undefined && !!origin.openedBy &&
    (!!origin.scene || origin.first === true && origin.scene === "" &&
      !!db.query("SELECT 1 FROM turn WHERE user=? AND chat=? AND id=? AND kind='new' AND parent IS NULL")
        .get(user, chat, origin.openedBy)) &&
    !!db.query("SELECT 1 FROM session WHERE user=? AND id=? AND chat=? AND scene=? AND opened_by=?")
      .get(user, session, chat, origin.scene, origin.openedBy);
  if (origin.kind === "job-seat") {
    if (talk || scene || !origin.job) return false;
    const row = db.query<{ started: number }, [string, string]>("SELECT started FROM job WHERE user=? AND id=?").get(user, origin.job);
    return !row || placedMember(app, user, chat, { session, origin: { kind: "job", job: origin.job, started: row.started } }, false);
  }
  if (origin.kind !== "job" || !origin.job || !Number.isSafeInteger(origin.started) || talk || scene) return false;
  return !!db.query(`SELECT 1 FROM job WHERE user=? AND id=? AND chat=? AND started=? AND turn IS ?
    AND CASE WHEN octet_length(value)<=? THEN CASE WHEN json_valid(value) THEN
      json_extract(value,'$.id')=id AND json_extract(value,'$.scope.user')=user
      AND json_extract(value,'$.started')=started AND json_extract(value,'$.scope.turn') IS turn
      AND json_type(value,'$.scope.session')='text' AND json_extract(value,'$.scope.chat') IS ?
      AND json_extract(value,'$.scope.session')=? END END`)
    .get(user, origin.job, chat ?? "", origin.started, origin.turn ?? null, readBytes, chat ?? null, session);
}

export function retentionIssuer(app: App, owner: RetentionOwner): RetentionIssuer {
  const { db, config, auth } = app;
  const { readBytes } = config.workers;
  const records = new WeakMap<RetentionWriter, PhysicalWriter>();
  let closed = false, lost = false;
  let account: HostUserScope | undefined;
  const current = () => {
    if (closed || lost || app.builds.withdrawing.aborted || auth !== app.auth || db !== app.db) return;
    const now = owner.current();
    if (now && now.scope.user === auth.owner && now.scope.user === config.lumiverse.user &&
        now.revision.trim() && Number.isSafeInteger(now.stores) && now.stores >= 0 &&
        (!account || Bun.deepEquals(now.scope, account, true))) {
      account ??= structuredClone(now.scope);
      return now;
    }
    lost = true;
  };
  return {
    opened: () => owner.opened(),
    refresh: () => owner.refresh(),
    refreshed: () => owner.refreshed(),
    current() {
      const held = current();
      if (held) return { scope: held.scope, revision: JSON.stringify([held.revision, held.stores]), state: "ready" };
    },
    async *roots(scope, rows, bytes, signal) {
      const initial = structuredClone(current());
      requireEvidence(initial && same(initial.scope, scope), "forbidden");
      const check = () => {
        signal.throwIfAborted();
        const now = current();
        requireEvidence(now && same(now, initial), "unresolved");
      };
      let count = 0, left = bytes;
      for await (const { location, file } of locations(app, scope.user, rows, bytes, signal)) {
        check();
        const { chat, session } = location;
        const membership = new Map<string, Member>();
        // The observer consults this same map only after every alias page
        // has passed placement checks. Never infer membership from a scope.
        const member = (name: string, work?: WorkRef) => {
          const item = membership.get(name);
          if (item && (work?.job === undefined || (item.origin.kind === "job" || item.origin.kind === "job-seat") && item.origin.job === work.job) &&
              (work?.talk === undefined || item.origin.kind === "talk" && work.talk === name) &&
              placedMember(app, scope.user, chat, item, item.origin.kind === "catalog")) return true;
          lost = true;
          return false;
        };
        const proof = await owner.resolve({ ...location }, signal, { ...file }, member);
        const first = structuredClone(proof?.writer.current());
        requireEvidence(proof && first && Object.hasOwn(first, "chat") && first.user === scope.user && first.chat === chat &&
          first.generation === scope.generation && (!session || session === first.session) &&
          file.dev === proof.file.dev && file.ino === proof.file.ino && typeof proof.catalog === "boolean" &&
          Array.isArray(proof.history) && proof.history.length <= bytes && ++count <= initial.stores, "unavailable");
        const earlier = chat !== undefined && session !== undefined;
        requireEvidence(!earlier || !proof.catalog, "unavailable");
        for (const id of proof.history) {
          requireEvidence(typeof id === "string" && (left -= Buffer.byteLength(id) + 16) >= 0, "unavailable");
        }
        const root = { user: scope.user, chat, session: first.session };
        const cost = (item: Member) => Buffer.byteLength(item.session) + Buffer.byteLength(JSON.stringify(item.origin)) + 32;
        const add = (item: Member, catalog: boolean) => {
          requireEvidence(part(item.session) && !membership.has(item.session) &&
            (left -= cost(item)) >= 0 &&
            placedMember(app, scope.user, chat, item, catalog), "unavailable");
          membership.set(item.session, { session: item.session, origin: structuredClone(item.origin) });
        };
        add({ session: first.session, origin: proof.origin }, proof.catalog);
        let after: string | undefined;
        for (;;) {
          check();
          const page = await proof.aliases(after, rows, bytes, signal);
          requireEvidence(typeof page.done === "boolean" && Array.isArray(page.items) && page.items.length <= rows &&
            (page.done || page.items.length > 0), "unavailable");
          for (const item of page.items) {
            requireEvidence(after === undefined || item.session > after, "unavailable");
            add(item, false);
            after = item.session;
          }
          if (page.done) break;
          await pause();
        }
        check();
        const currentWriter = () => {
          const now = proof.writer.current();
          if (now && Object.hasOwn(now, "chat") && Bun.deepEquals(first, now, true)) return now;
          lost = true;
        };
        requireEvidence(currentWriter(), "unresolved");
        const writer: RetentionWriter = {
          ...workObserver(proof.writer, () => !!currentWriter()),
          current: currentWriter,
          check: task => proof.writer.check(task),
          interrupted: run => proof.writer.interrupted(run),
          until: task => proof.writer.until?.(task),
        };
        records.set(writer, proof);
        const job = (name: string) => {
          const origin = membership.get(name)?.origin;
          if (origin?.kind === "job-seat") return origin.job;
        };
        const stage = proof.stageTalk;
        const stageTalk: RetentionRoot["stageTalk"] = stage && ((item, place) => {
          requireEvidence(cost(item) <= left && part(item.session) && !membership.has(item.session) &&
            currentWriter() && same(initial, current()), "stale");
          const pending = stage(item, place);
          return {
            ...pending,
            commit() {
              requireEvidence(currentWriter() && same(initial, current()), "stale");
              pending.commit();
              add(item, false);
            },
          };
        });
        yield { owner: root, writer, comparison: proof.comparison, stageTalk, store: first.store, generation: first.generation, history: proof.history, file,
          aliases: [...membership.keys()].slice(1), earlier, catalog: proof.catalog, member, job };
      }
      check();
      requireEvidence(count === initial.stores, "unresolved");
    },
    async *pending(root, scan, signal) {
      const proof = records.get(root.writer);
      requireEvidence(proof, "unavailable");
      const generations = [...(root.history ?? []), root.generation];
      for (const generation of generations) {
        let after: Memo | undefined;
        for (;;) {
          signal.throwIfAborted();
          const page = await proof.pending(generation, after && { ...after }, scan, readBytes, signal);
          requireEvidence(typeof page.done === "boolean" && Array.isArray(page.items) && page.items.length <= scan &&
            (page.done || page.items.length > 0), "unavailable");
          const keys = [];
          let left = readBytes;
          for (const { op, index } of page.items) {
            requireEvidence(typeof op === "string" && op.length <= left && (left -= Buffer.byteLength(op) + 8) >= 0 && (!after || op > after.op ||
              op === after.op && index > after.index), "unavailable");
            after = { op, index };
            keys.push({ store: root.store, op, index });
          }
          yield { keys, done: generation === root.generation && page.done };
          if (page.done) break;
          await pause();
        }
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      await owner.close();
    },
  };
}
