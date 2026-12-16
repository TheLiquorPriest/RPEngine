// Private placement attestations. The signed placement identifies a store.
// A selector, a matching path or an unsigned database never confers ownership.
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { initializeWriter, observeWriter, type WriterHold } from "rp-harness";
import type { DurablePort, HostUserScope } from "rp-harness/contract";
import type { App } from "../app/app";
import { removing, retainedBackup } from "../app/retained";
import type { CallAuth } from "../app/routes";
import { TALK_SESSION } from "../assistant/kit";
import { CHATS_FOLDER, JOBS_FOLDER, SESSIONS_FOLDER } from "../tree/layout";
import { SESSION_DATABASE } from "../tree/session-database";
import { originalAuthority } from "./authority/original";
import { authenticated } from "./authority/owner";
import type { FirstTalk } from "./authority/types";
import { digest, encode, requireEvidence, same } from "./evidence/scope";
import type { Turns } from "./lane";
import { placed, provision } from "./retention-create";
import { piRetention, type CheckInstallation, type Installation, type RetentionAuthority, type RetentionConnect, type RetentionControl } from "./retention-install";
import { retainedJobs, reservedSeat } from "./retention-job";
import { retainedDurable } from "./retention";
import { locations, type Location, type RetentionOwner } from "./retention-issuer";
import { approvals, type OriginalLookup } from "./retention-original";
import type { FileEnrollment } from "./retention-physical";
import { exclusive, stamp } from "./retention-placement";

type Account = { generation: string; stamp: string; stores: number };
export type Birth = {
  store: string; session: string; chat: string | null; catalog: boolean;
  attempt: string; placement: FileEnrollment["placement"]; members: number;
  first?: { session: string; scene: string; openedBy: string };
  device: string; inode: string; created: string; opened?: number;
};
type StoreRow = { store: string; device: string; inode: string; catalog: string | null; body: string; seal: string };
type Sign = (value: unknown) => string;
export type Creator = Awaited<ReturnType<typeof creator>>;

function fileOf(app: App, item: Birth) {
  return item.placement ? join(app.paths.files, CHATS_FOLDER, item.placement.character, item.placement.folder, SESSION_DATABASE)
    : join(app.paths.files, JOBS_FOLDER, SESSIONS_FOLDER, item.session, SESSION_DATABASE);
}

function principal(user: string, generation: string, sign: Sign): HostUserScope {
  const id = sign(["retention", user]);
  return { user, host: "rpe", principal: id, generation, grant: {
    space: sign(["account", user]), kind: "owner", id, rev: generation, digest: sign(["grant", user, id, generation]),
  } };
}

async function creator(app: App, signal: AbortSignal, setup?: CallAuth | CheckInstallation) {
  const { db, auth, secrets, config, builds } = app;
  const { readBytes: bytes, readSources: rows } = config.workers;
  const user = auth.owner;
  const locked = await exclusive(app.paths.root);
  let account: Awaited<ReturnType<CheckInstallation>> | undefined;
  const installing = typeof setup === "function";
  // Only observation of an already mounted inventory survives admission
  // closing. Setup and publication still stop at the first barrier.
  const live = (observing = false) => locked() && !signal.aborted &&
    (!builds.stopping.aborted || observing && !setup && !builds.writerBarred) &&
    app.db === db && app.auth === auth && app.secrets === secrets && app.builds === builds &&
    !!user && auth.owner === user && app.config.lumiverse.user === user &&
    (!setup || !removing(db, user) && app.listening() === null && builds.inventoryStartup === "open" &&
      (installing ? !account || account.current() : authenticated(app, setup)));
  requireEvidence(live(), "forbidden");
  const retained = retainedBackup(db, user);
  const read = db.query<Account & { seal: string }, [string]>(
    "SELECT generation,stamp,stores,seal FROM retention_owner WHERE user=? AND octet_length(generation)=36 AND octet_length(stamp)=36 AND octet_length(seal)=64");
  const existing = read.get(user);
  if (!existing) {
    requireEvidence(setup && !retained, "unavailable");
    for await (const _ of locations(app, user, rows, bytes, signal)) requireEvidence(false, "unavailable");
  }
  const part = "turn.authority";
  const before = stamp(secrets.path);
  let secret = await secrets.read(part);
  if (installing) {
    requireEvidence(!existing && secret === null && live(), "unavailable");
    empty(app, true);
    account = await setup();
    requireEvidence(account && live() && before === stamp(secrets.path), "stale");
  }
  if (secret === null && !existing) {
    requireEvidence(live(), "forbidden");
    secret = randomBytes(32).toString("hex");
    await secrets.write(part, secret);
  }
  const identity = stamp(secrets.path);
  requireEvidence(identity && live() && typeof secret === "string" && /^[a-f0-9]{64}$/.test(secret) &&
    await secrets.read(part) === secret && (!account || await account.unchanged()) &&
    identity === stamp(secrets.path) && live(), "unavailable");
  const observation = setup ? undefined : secrets.observe(part, identity);
  const key = Buffer.from(secret, "hex");
  const sign: Sign = value => createHmac("sha256", key).update(encode(value)).digest("hex");
  const generation = existing?.generation ?? randomUUID();
  const scope = Object.freeze(principal(user, generation, sign));
  Object.freeze(scope.grant);
  // The account and generation are fixed for this creator. Pin only the
  // expected signature, never the result of observing the live owner.
  function inventorySeal(stamp: string, stores: number) {
    return { stamp, stores, seal: sign(["inventory", scope, stamp, stores]) };
  }
  let expected = existing && inventorySeal(existing.stamp, existing.stores);
  let closed = false;
  const close = async () => { closed = true; observation?.close(); key.fill(0); };
  const valid = (observing = false) => !closed && live(observing) &&
    (observation ? observation.current() : stamp(secrets.path) === identity);
  function current() {
    if (!valid(true)) { void close(); return; }
    const row = read.get(user);
    if (row && row.generation === generation && Number.isSafeInteger(row.stores) && row.stores >= 0 &&
      row.seal === (expected && row.stamp === expected.stamp && row.stores === expected.stores
        ? expected.seal : inventorySeal(row.stamp, row.stores).seal)) {
      return { scope, stamp: row.stamp, stores: row.stores };
    }
    void close();
  }

  const fields = `store,device,inode,catalog,body,seal FROM retention_store
    WHERE user=? AND octet_length(body)+octet_length(store)+octet_length(device)+octet_length(inode)
      +coalesce(octet_length(catalog),0)+octet_length(seal)<=?`;
  function verify(row: StoreRow | null): Birth | undefined {
    if (!row) return;
    requireEvidence(valid(true) && row.seal === sign(["birth", scope, row.body]), "forbidden");
    const item: Birth = JSON.parse(row.body);
    requireEvidence(item.store === row.store && item.device === row.device && item.inode === row.inode &&
      row.catalog === (item.catalog ? digest(item.chat) : null), "conflict");
    const path = fileOf(app, item);
    const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    requireEvidence(stat?.isFile() && stat.nlink === 1n &&
      realpathSync(path) === join(realpathSync(app.paths.files), relative(app.paths.files, path)), "stale");
    return item;
  }
  const byStore = (store: string) => verify(db.query<StoreRow, [string, number, string]>(
    "SELECT " + fields + " AND store=?").get(user, bytes, store));
  const catalog = (chat: string | null) => verify(db.query<StoreRow, [string, number, string]>(
    "SELECT " + fields + " AND catalog=?").get(user, bytes, digest(chat)));
  // A catalog's exact signed body pins every birth field. The physical
  // observer checks the file and live account on the same stack.
  function signedRoot(birth: Birth) {
    const { store } = birth;
    const path = fileOf(app, birth);
    const body = encode(birth);
    const seal = sign(["birth", scope, body]);
    const catalog = digest(birth.chat);
    const root = db.query(`SELECT 1 FROM retention_store WHERE user=? AND store=? AND catalog=?
      AND body=? AND seal=?`);
    return () => !!current() && fileOf(app, birth) === path
      && !!root.get(user, store, catalog, body, seal);
  }
  function enrolled(file: FileEnrollment["file"], location: Location): FileEnrollment | undefined {
    if (!current()) return;
    // A restored database has a new file identity. Resolve its signed
    // placement first, then hold the current file for this writer only.
    const item = location.chat !== undefined ? catalog(location.chat) : verify(db.query<StoreRow, [string, number, string]>(
      "SELECT " + fields + " AND store IN (SELECT destination FROM evidence_retention WHERE user=?1 AND origin='' AND kind='session' AND item=?)"
    ).get(user, bytes, location.session));
    if (!item) return;
    const { session, store, attempt, placement, members } = item;
    return { scope: structuredClone(scope), chat: item.chat ?? undefined, file, session, store,
      attempt, placement, members, earlier: false, history: [],
      root: item.catalog && item.first ? signedRoot(item) : undefined,
      origin: item.catalog ? { kind: "catalog" } : reservedSeat(app, scope, sign, item, session) ?? { kind: "talk", opened: item.opened! },
      async aliases(after, size, budget, stop) {
        const items = [];
        type Row = { session: string; opened: number; seal: string };
        const next = db.query<Row, [string, string, string]>(
          `SELECT CASE WHEN octet_length(session)<=128 THEN session END AS session,opened,
            CASE WHEN octet_length(seal)=64 THEN seal END AS seal FROM retention_alias
            WHERE user=? AND store=? AND session>? ORDER BY retention_alias.session LIMIT 1`);
        while (items.length < size) {
          stop.throwIfAborted();
          const row = next.get(user, store, after ?? "");
          if (!row) return { items, done: true };
          requireEvidence(row.session && row.seal === sign(["alias", scope, store, row.session, row.opened]) &&
            (budget -= Buffer.byteLength(row.session) + 64) >= 0, "unavailable");
          items.push({ session: row.session, origin: item.first?.session === row.session
            ? { kind: "session" as const, scene: item.first.scene, openedBy: item.first.openedBy, first: true as const }
            : reservedSeat(app, scope, sign, item, row.session) ?? { kind: "talk" as const, opened: row.opened } });
          after = row.session;
        }
        return { items, done: false };
      },
    };
  }

  function publish(at: ReturnType<typeof current>, added: Birth[], alias?: { catalog: Birth; session: string; opened: number; first?: boolean }) {
    requireEvidence(db.inTransaction && !removing(db, user) && valid() && (at ? same(at, current()) : !existing && !read.get(user)), "stale");
    const save = (item: Birth, update: boolean) => {
      const body = encode(item);
      requireEvidence(Buffer.byteLength(body) + 256 <= bytes, "unavailable");
      const seal = sign(["birth", scope, body]);
      if (update) db.run("UPDATE retention_store SET body=?,seal=? WHERE user=? AND store=?", [body, seal, user, item.store]);
      else db.run("INSERT INTO retention_store VALUES(?,?,?,?,?,?,?)",
        [user, item.store, item.device, item.inode, item.catalog ? digest(item.chat) : null, body, seal]);
      requireEvidence(same(byStore(item.store), item), "conflict");
    };
    const pin = (item: Birth, session: string) => db.run("INSERT INTO evidence_retention VALUES(?,?,?,?,?)",
      [user, item.store, item.chat ?? "", "session", session]);
    for (const item of added) {
      save(item, false);
      pin(item, item.session);
      db.run("INSERT INTO evidence_peer VALUES(?,?,?)", [user, item.store, generation]);
    }
    if (alias) {
      const { catalog: root, session, opened } = alias;
      requireEvidence(same(byStore(root.store), root), "conflict");
      db.run("INSERT INTO retention_alias VALUES(?,?,?,?,?)",
        [user, root.store, session, opened, sign(["alias", scope, root.store, session, opened])]);
      save({ ...root, members: root.members + 1 }, true);
      pin(root, session);
      // A first Talk extends only the signed membership of this already
      // mounted chat. Rotating the account stamp would break peer receipts.
      if (alias.first) {
        requireEvidence(at && !added.length && root.catalog && root.chat && same(current(), at), "stale");
        return;
      }
    }
    const revision = randomUUID(), stores = (at?.stores ?? 0) + added.length;
    expected = inventorySeal(revision, stores);
    db.run(`INSERT INTO retention_owner VALUES(?,?,?,?,?) ON CONFLICT(user) DO UPDATE SET
      stamp=excluded.stamp,stores=excluded.stores,seal=excluded.seal`,
      [user, generation, revision, stores, expected.seal]);
    requireEvidence(current(), "unavailable");
  }
  const initial = existing ? current() : undefined;
  requireEvidence(!existing || initial, "forbidden");
  return { initial, current, enrolled, catalog, publish, sign, scope, byStore, close, valid, signedRoot };
}

// Owner-only placement on the original lane before listening. This lane
// can watch a new empty store. A protected lane needs a held initializer.
const creating = new WeakSet<App>();
async function setup<T>(app: App, turns: Turns, credential: CallAuth,
  install: (owner: Creator, auth: CallAuth, allowed: () => boolean) => Promise<T>) {
  const auth = structuredClone(credential);
  const allowed = () => !turns.authority && !turns.env.authority && turns.writes === app.writes &&
    app.listening() === null && app.builds.inventoryStartup === "open" && authenticated(app, auth);
  requireEvidence(allowed(), "forbidden");
  requireEvidence(!creating.has(app), "conflict");
  creating.add(app);
  try {
    const owner = await creator(app, app.builds.stopping, auth);
    try { return await install(owner, auth, allowed); }
    finally { await owner.close(); }
  } finally { creating.delete(app); }
}

function empty(app: App, installing: boolean) {
  requireEvidence(!retainedBackup(app.db, app.auth.owner), "conflict");
  const tables = ["talk", "session", "job"];
  // A fresh installation must not take over a previously played lane.
  if (installing) tables.push("turn", "turn_run", "chat", "tree_chat");
  for (const table of tables) {
    requireEvidence(!app.db.query(`SELECT 1 FROM ${table} LIMIT 1`).get(), "unavailable");
  }
}

// Opt in before the first thread without adopting any prior membership.
export function prepareRetainedOwner(app: App, turns: Turns, credential: CallAuth) {
  return setup(app, turns, credential, (owner, _, allowed) => app.writes.run(() => {
    requireEvidence(allowed() && !owner.initial, "conflict");
    empty(app, false);
    owner.publish(undefined, []);
  }));
}

// A new install has no page yet. Check the configured owner under
// the serving lock, before creating any proof key or opening a Pi writer.
async function firstOwner(app: App, stop: AbortSignal, check: CheckInstallation) {
  requireEvidence(!creating.has(app), "conflict");
  creating.add(app);
  try {
    const owner = await creator(app, stop, check);
    try {
      await app.writes.run(() => {
        empty(app, true);
        owner.publish(undefined, []);
      });
    } finally { await owner.close(); }
  } finally { creating.delete(app); }
}

export function createRetainedThread(app: App, turns: Turns, credential: CallAuth, chat: string | null) {
  return setup(app, turns, credential, (owner, auth, allowed) => {
    const disk = turns.env.durable;
    requireEvidence(disk, "unavailable");
    return provision(app, {
      disk,
      async initialize(item) {
        const subscription = await turns.harness.watches.watchTaskGraph({
          user: owner.scope.user, chat: item.chat ?? undefined, session: item.session,
        }, () => {});
        await subscription.stop();
      },
    }, owner, auth, chat, allowed);
  });
}

// Private composition seam. The destination still owns policy, runner
// enrollment, provenance and settlement. No page can supply these inputs.
export type CreatedControl = {
  thread(auth: CallAuth, chat: string | null, signal?: AbortSignal, first?: FirstTalk): ReturnType<typeof provision>;
};
export type Publisher = (auth: CallAuth, chat: string | null, signal?: AbortSignal,
  job?: Parameters<typeof provision>[6], opening?: FirstTalk | Parameters<typeof provision>[7]) => ReturnType<typeof provision>;

// Only a public Harness initializer may populate this reserved inode. The
// callback has no authority over an existing store or an earlier generation.
export type InitializeWriter = (port: DurablePort, hold: Pick<WriterHold, "current">, signal: AbortSignal) => Promise<void>;

// Reconcile the physical cut before committing a new membership. A file
// absent from the old proof must be one of the exact new reservations.
async function verifyFiles(app: App, source: Creator, added: readonly Birth[], signal: AbortSignal, held: () => boolean) {
  const { readBytes, readSources } = app.config.workers;
  const prior = source.current();
  requireEvidence(prior && held(), "stale");
  let remaining = prior.stores;
  const pending = new Set(added);
  for await (const { file, location } of locations(app, source.scope.user, readSources, readBytes, signal)) {
    const fresh = added.find(item => item.device === String(file.dev) && item.inode === String(file.ino));
    if (fresh) {
      requireEvidence(pending.delete(fresh) && (fresh.chat ?? undefined) === location.chat &&
        (fresh.chat === null ? fresh.session === location.session : location.session === undefined), "conflict");
    } else {
      const known = source.enrolled(file, location);
      requireEvidence(known && --remaining >= 0 && known.chat === location.chat &&
        (known.chat === undefined ? known.session === location.session : location.session === undefined), "conflict");
    }
  }
  requireEvidence(!pending.size && !remaining && held() && same(source.current(), prior), "stale");
}

// A cold observer can create an empty WAL and shared memory. Pin the
// observed pair until publication. Never accept an unobserved sidecar.
function sidecars(path: string) {
  const wal = lstatSync(path + "-wal", { bigint: true, throwIfNoEntry: false });
  const shm = lstatSync(path + "-shm", { bigint: true, throwIfNoEntry: false });
  requireEvidence(!lstatSync(path + "-journal", { throwIfNoEntry: false }) &&
    (!wal && !shm || wal?.isFile() && wal.nlink === 1n && wal.size === 0n && shm?.isFile() && shm.nlink === 1n), "conflict");
  return wal && shm ? [wal.dev, wal.ino, wal.ctimeNs, shm.dev, shm.ino, shm.ctimeNs].join("/") : undefined;
}

function publisher(app: App, source: Creator, owner: RetentionOwner, control: RetentionControl,
  signal: AbortSignal, initialize?: InitializeWriter, select?: Installation["chat"]): Publisher {
  const disk = owner.durable;
  requireEvidence(disk && disk === retainedDurable(app.db), "unavailable");
  return async (credential, chat, stop = signal, job, opening) => {
    const first = opening && "members" in opening ? opening : undefined;
    const scene = opening && "scene" in opening ? opening : undefined;
    requireEvidence(!opening || !job && (!!first !== !!scene), "conflict");
    const auth = structuredClone(credential);
    const cancel = AbortSignal.any([stop, signal, app.builds.stopping]);
    let selected: Awaited<ReturnType<Installation["chat"]>> | undefined;
    const authorized = () => !cancel.aborted && (!scene || scene.current()) && (!selected || selected.current()) &&
      !removing(app.db, auth.user) && authenticated(app, auth)
      && disk === retainedDurable(app.db) && !!source.current();
    requireEvidence(authorized() && (chat === null || typeof chat === "string" && !!chat.trim()
      && chat.isWellFormed() && !chat.includes("\0") && Buffer.byteLength(chat) <= app.config.workers.readBytes), "forbidden");
    const unplaced = chat !== null && !app.db.query("SELECT 1 FROM chat WHERE user=? AND id=?").get(auth.user, chat);
    if (!unplaced) placed(app, chat);
    requireEvidence(!creating.has(app), "conflict");
    requireEvidence(initialize || chat !== null && source.catalog(chat), "unavailable");
    creating.add(app);
    try {
      if (first) {
        const page = () => authorized() && first.page();
        requireEvidence(!job && chat && !unplaced && page() && first.members(), "forbidden");
        const at = source.current(), catalog = source.catalog(chat);
        requireEvidence(at && catalog?.catalog && catalog.chat === chat && catalog.members > 1, "unavailable");
        const { store, attempt } = catalog;
        const session = TALK_SESSION + randomUUID(), opened = app.now();
        const members = (name?: string) => !signal.aborted && disk === retainedDurable(app.db) &&
          first.members(name) && same(at, source.current()) &&
          same(source.catalog(chat), name ? { ...catalog, members: catalog.members + 1 } : catalog) &&
          same(placed(app, chat), catalog.placement);
        await control.firstTalk(chat, store, { session, origin: { kind: "talk", opened } }, { page, members }, () => {
          app.db.run("INSERT INTO talk(user,id,chat,opened) VALUES(?,?,?,?)", [auth.user, session, chat, opened]);
          source.publish(at, [], { catalog, session, opened, first: true });
        }, cancel);
        requireEvidence(page(), "stale");
        return { session, store, attempt };
      }
      let result: Awaited<ReturnType<typeof provision>> | undefined;
      await control.refresh(async (barred, publish) => {
        const writer = owner.issuingWriter?.();
        requireEvidence(writer && authorized(), "stale");
        const { file, earlier, earlierSessions } = disk;
        const sealed: (() => boolean)[] = [];
        const held = () => barred() && authorized() && owner.issuingWriter?.() === writer &&
          !disk.readOnly && disk.file === file && disk.earlier === earlier && disk.earlierSessions === earlierSessions &&
          sealed.every(unchanged => unchanged());
        if (unplaced) {
          requireEvidence(selected && owner.placeChat && held(), "stale");
          await owner.placeChat(chat, selected.place);
          requireEvidence(held() && placed(app, chat), "stale");
        }
        result = await provision(app, {
          disk,
          publish,
          verify: added => verifyFiles(app, source, added, cancel, held),
          async initialize(item, current) {
            requireEvidence(initialize && held(), "unavailable");
            const { session, store, attempt, device, inode } = item;
            const reservation: WriterHold = {
              current: () => current() ? {
                scope: structuredClone(source.scope), chat: item.chat ?? undefined, session, store, writer,
                attempt, history: [], earlier: false, barred: true, file: { dev: BigInt(device), ino: BigInt(inode) },
              } : undefined,
              original: () => undefined,
            };
            await initialize(disk, { current: reservation.current }, cancel);
            const path = fileOf(app, item);
            const initialized = stamp(path);
            requireEvidence(current() && initialized && !sidecars(path), "conflict");
            // An initializer cannot attest its own work. Check the unopened
            // file with the installed observer before signing any membership.
            const observed = await observeWriter(disk, reservation, cancel);
            try {
              const page = await observed.pending(source.scope.generation, undefined, 1, app.config.workers.readBytes, cancel);
              const identity = { user: source.scope.user, chat: item.chat ?? undefined, session,
                generation: source.scope.generation, store, writer, attempt };
              const held = observed.writer.current();
              requireEvidence(page.done && !page.items.length && held && Object.hasOwn(held, "chat") && same(held, identity), "unresolved");
            } finally { observed.close(); }
            const pair = sidecars(path);
            sealed.push(() => stamp(path) === initialized && sidecars(path) === pair);
            requireEvidence(current(), "stale");
          },
        }, source, auth, chat, held, job, scene);
      }, authorized, unplaced ? async () => {
        requireEvidence(select && owner.placeChat, "unavailable");
        selected = await select(chat, cancel);
        requireEvidence(selected.current(), "forbidden");
      } : undefined);
      requireEvidence(result && authorized(), "stale");
      return result;
    } finally { creating.delete(app); }
  };
}

// Explicit installation for the signed page producer. The host still
// supplies its own registry, activity, policy and recovery ports.
type AssistantInputs = Omit<Parameters<typeof originalAuthority>[1], "owner" | "thread">;
export type WorkBirth = {
  seal(store: string, value: unknown): string | undefined;
  file(store: string): { dev: bigint; ino: bigint; path: string } | undefined;
};
type Play = (app: App, owner: RetentionOwner, inputs: RetentionAuthority,
  select: Installation["chat"], publish: Publisher) => RetentionAuthority;
export function assistantRetention(inputs: (app: App, owner: RetentionOwner, lookup: OriginalLookup, birth: WorkBirth) => AssistantInputs, jobs = false, play?: Play): RetentionConnect {
  return async (app, stop, installation) => {
    if (!app.db.query("SELECT 1 FROM retention_owner LIMIT 1").get()) {
      requireEvidence(installation, "unavailable");
      await firstOwner(app, stop, installation.check);
    }
    const connect = createdRetention((at, owner, thread, lookup, birth) =>
      originalAuthority(at, { ...inputs(at, owner, lookup, birth), owner, thread }), undefined, initializeWriter, installation?.chat, jobs, play);
    return connect(app, stop);
  };
}

export function createdRetention(authority: (app: App, owner: RetentionOwner, thread: CreatedControl["thread"], lookup: OriginalLookup, birth: WorkBirth) => RetentionAuthority,
  installed?: (control: CreatedControl) => void, initialize?: InitializeWriter, select?: Installation["chat"], jobs = false, play?: Play): RetentionConnect {
  return piRetention(async (app, signal) => {
    const source = await creator(app, signal);
    try {
      const { lookup, record } = approvals(app, source);
      let physical: RetentionOwner | undefined;
      let publish: Publisher | undefined;
      const thread: CreatedControl["thread"] = (auth, chat, stop, first) => {
        requireEvidence(publish, "unavailable");
        return publish(auth, chat, stop, undefined, first);
      };
      return {
        account: auth => app.auth === auth ? source.current()?.scope : undefined,
        inventory: {
          current: source.current, enrolled: source.enrolled, close: source.close,
          signedTalk(store, chat, session, opened) {
            const { user, generation } = source.scope;
            const birth = source.byStore(store);
            requireEvidence(birth?.catalog && birth.chat === chat && !reservedSeat(app, source.scope, source.sign, birth, session), "stale");
            const signed = source.sign(["alias", source.scope, store, session, opened]);
            const member = app.db.query(`SELECT 1 FROM retention_alias WHERE user=?1 AND store=?2 AND session=?3 AND opened=?4 AND seal=?5
              AND EXISTS(SELECT 1 FROM talk WHERE user=?1 AND id=?3 AND chat=?6 AND opened=?4)
              AND NOT EXISTS(SELECT 1 FROM session WHERE user=?1 AND id=?3)
              AND EXISTS(SELECT 1 FROM evidence_retention WHERE user=?1 AND destination=?2 AND origin=?6 AND kind='session' AND item=?3)
              AND EXISTS(SELECT 1 FROM evidence_peer WHERE user=?1 AND store=?2 AND generation=?7)`);
            return {
              member: () => !!member.get(user, store, session, opened, signed, chat, generation),
              root: source.signedRoot(birth),
            };
          },
          continuity(store) {
            const cut = source.current();
            const birth = cut && source.byStore(store);
            if (birth) return source.sign(["thread-receipt", cut, birth]);
          },
          original: (store, op, index) => lookup(store, op, index)?.approval,
        },
        record,
        authority(owner) {
          physical = owner;
          const initial = authority(app, owner, thread, lookup, {
            seal(store, value) {
              const birth = source.current() && source.byStore(store);
              if (birth) return source.sign(["work", source.scope, birth, value]);
            },
            file(store) {
              const birth = source.current() && source.byStore(store);
              if (birth) {
                const path = fileOf(app, birth);
                const { dev, ino } = lstatSync(path, { bigint: true });
                return { path, dev, ino };
              }
            },
          });
          const issue: Publisher = (...args) => {
            requireEvidence(publish, "unavailable");
            return publish(...args);
          };
          const ports = { ...initial, ...(jobs && retainedJobs(app, source, owner, initial, select, issue)) };
          const inputs = play && select ? play(app, owner, ports, select, issue) : ports;
          return {
            ...inputs,
            async hold(locator, stop) {
              if (locator.kind !== "recover") return inputs.hold(locator, stop);
              const { store, op, index } = locator.key;
              const approved = lookup(store, op, index);
              if (!approved || locator.user !== source.scope.user) return;
              const held = await inputs.hold(locator, stop);
              if (!held) return;
              const current = held.current;
              try {
                requireEvidence(same(lookup(store, op, index), approved), "unresolved");
              } catch (error) {
                held.release();
                throw error;
              }
              return {
                ...held,
                current(db) {
                  if (db !== app.db || held.current !== current) return;
                  const facts = current.call(held, db);
                  if (facts && facts.store === store && same(facts.scope, approved.approval.scope) &&
                      facts.binding?.approval.bindingRev === approved.bindingRev && facts.recipient === approved.recipient &&
                      same(facts.binding?.request, approved.request) && same(facts.origin, approved.approval.work) &&
                      same({ root: facts.root, agent: facts.agent }, approved.actor) && source.current()) return facts;
                },
              };
            },
          };
        },
        installed(control) {
          requireEvidence(physical, "unavailable");
          publish = publisher(app, source, physical, control, signal, initialize, select);
          installed?.({ thread: (auth, chat, stop) => thread(auth, chat, stop) });
        },
      };
    } catch (error) {
      await source.close();
      throw error;
    }
  });
}
