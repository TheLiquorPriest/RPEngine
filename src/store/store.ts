// RPE's store of chats, turns and changes on native async PostgreSQL (plan §6.3, Appendix B, 4.1.1.3 W2).
// A turn is one reply attempt, tied to its message by the saved text's hash and the swipe's date; swipes are
// siblings; a chat's path is the chain of its showing swipes. Changes are only ever added (an open turn's
// staged ones aside), each with its lane, and state at any point is folded from the nearest snapshot along
// the exact path to it using pure synchronous `foldSteps()` over asynchronously loaded PostgreSQL batches.
//
// What is stored of a state (a snapshot, and what `KEPT_BY_NODE` keeps of a node) is a fact: it is kept under the store's own identity
// (`storeIdentity`: what a fold computes, and the shape a state is stored in), never a build's, so a snapshot one build stored serves
// every later build, and an update replays nothing. `FOLD_VERSION`, or a pack's own version, is bumped when, and only when, a stored
// state of an earlier build must not be used: its stored shape changed with no migration of the rows, or what a fold computes changed
// and the past must follow. The store's areas (`STORE_AREAS`, each folding its own slice of the state) have no version of their own: a
// change to what an area's fold computes is the same duty, met by bumping `FOLD_VERSION`. A snapshot of kind `base` (a chat's starting
// state, as the import gives it) is read under any identity, so no bump covers it: a change of the shape it is stored in needs a
// migration of those rows. A bump costs him one pass at his next start (`Preparer`: each chat's path folded again in stretches, a read
// of a chat waiting for it). A rule fixed without a bump applies from the next turn; the world as it was played stays as it was stored.

import { AsyncLocalStorage } from "node:async_hooks";
import { hashParts } from "../shared/hash";
import type { JsonObject, JsonValue } from "../shared/json";
import { deepFreeze, isRecord } from "../shared/json";
import type { RevisionId, WorldId } from "../shared/ids";
import type { WorldDoc } from "../shared/world";
import { shownChange } from "../shared/cast-projection";
import { normalizeSourceKind } from "../shared/moves";
import type { Registry } from "../engine/registry-impl";
import { setWalkLimits, WALK_DEFAULTS, WALK_SETTINGS, walkLimits } from "../engine/scope";
import type { WorldState } from "../engine/state";
import { definitionsLag } from "../engine/upgrade";
import { validMarkerBody } from "../engine/events";
import { Areas, type Away, type StoreArea } from "./areas";
import type { ChangeRead, ChangeResult, OffloadFoldFn, PreparedUndo } from "./away";
import { BLANK_REVISION, blankWorld } from "./blank";
import { changeUnits, type ChangeLimits, type ChangeUnit } from "./change-units";
import { changeLines } from "./change-words";
import { aboutOf, applyChecked, applyOwner, applyUnchecked, bindHoldingChange, correctionTarget, foldSteps, initialStoreState, laterWrite, type FoldEnv, type FoldStep, type Item, type JobChange, type Outcome, type OwnerChange, type StoredChange } from "./fold";
import { checkChange, validStoredChange } from "./input";
import { chainOf, comparePaths, keptOf, matchTurn, mergeKept, nodeKey, toldWith, turnByHash, turnsShown, type ShowingTurn } from "./path";
import { pgBigintArray, pgBool, pgTextArray } from "./pg-sql";
import type { PgQueryable, PgTx, PgTxOptions } from "./postgres/client";
import { Projections, UserProjections } from "./projections";
import { maintain } from "./projections/maintain";
import { firstMeta, inReality, sceneOf, sliceOf } from "./realities";
import { KEPT_BY_NODE, missingStoreTables } from "./schema";
import { readSnapshot, snapshotRows, type SnapshotDoc, type SnapshotRows } from "./snapshot";
import { TrialStore } from "./trials";
import { reversal, turnReversals, type ItemProof, type UndoPlan } from "./undo";
import { TreeView } from "./view";
import { baseOf, draft } from "./working";
import { UserWorlds, type WorldChange, type WorldRevisionRow } from "./worlds";
import {
  bySomeone,
  FIRST_REALITY,
  JoinedTurnError,
  LANES,
  REVISE_TURN,
  STORE_OPS,
  StoreInputError,
  StoreSchemaError,
  type ChangeInput,
  type ChangeRow,
  type ChatRow,
  type EarlierLanded,
  type Folded,
  type KeptOwn,
  type KeptReport,
  type Lane,
  type PathEntry,
  type PathReport,
  type Precision,
  type RealityId,
  type RealityState,
  type Report,
  type SeenMessage,
  type ShownMessage,
  type Source,
  type Standing,
  type StoreState,
  type StretchWhy,
  type TurnPoint,
  type TurnRow,
  type TurnStart,
  type TurnStatus,
  type UnsettledChange,
  type UnsettledWhy,
  type WriteTarget,
} from "./types";

/** Defaults for the store's settings. */
export const STORE_DEFAULTS = Object.freeze({
  snapshotEvery: 25,
  turnStatesKept: 4,
  chatsHeld: null as number | null,
  statesPerChat: 6,
  snapshotsHeld: 32,
  branchHops: 32,
  placeDepth: 64,
  ownOnly: Object.freeze(["description", "tags"]) as readonly string[],
  notable: 3,
  kindChain: WALK_DEFAULTS.kindChain,
  holderDepth: WALK_DEFAULTS.holderDepth,
  visitDepth: WALK_DEFAULTS.visitDepth,
  workerFoldAt: 500,
});

/** Bumped when a stored state of an earlier build must not be used (what a fold computes, or the shape a state is stored in, changed): see the header. */
const FOLD_VERSION = 8;

/** The store's own identity, which a state is stored and read under. */
export function storeIdentity(registry: Registry): string {
  return hashParts("rpe.store", String(FOLD_VERSION), ...registry.packs.map((p) => `${p.id}@${p.version}`));
}

const LONG_FOLD_MS = 1000;
const COSTLY_FOLD_STEPS = 6;
const MARK_STEPS = 16;
const NODE_MARK = "node:";
const NODES_NAMED_MOST = 8192;

type MarkStep =
  | { mark: string; was: string; named: [node: string, had: string | undefined][] }
  | { mark: string; whole: MarksSince | undefined };

interface MarksSince {
  newest: string;
  base: string;
  named: Map<string, string>;
  seq: number;
  markSeq: Map<string, number>;
  steps: MarkStep[];
}

export type WorldDocLookup = ((revision: RevisionId) => WorldDoc | undefined) & {
  load?: (revision: RevisionId) => Promise<WorldDoc | undefined>;
};

export interface StoreOptions {
  /** Pooled PostgreSQL handle (`PgDb`) or transaction handle (`PgTx`) with the store's tables installed. */
  db: PgQueryable;
  registry: Registry;
  /** World documents by revision (sync cache lookup, optional async `.load(revision)` for PostgreSQL). */
  worlds: WorldDocLookup;
  worldChanged?: (change: WorldChange) => void;
  snapshotEvery?: number;
  turnStatesKept?: number;
  fingerprint?: string;
  chatsHeld?: number | null;
  statesPerChat?: number;
  snapshotsHeld?: number;
  branchHops?: number;
  placeDepth?: number;
  ownOnly?: readonly string[];
  notable?: number;
  now?: () => number;
  handlerFailed?: (failure: StoreFailure) => void;
  kindChain?: number;
  holderDepth?: number;
  visitDepth?: number;
  log?: (message: string, data: Record<string, unknown>) => void;
  areas?: readonly StoreArea[];
  workerFoldAt?: number;
  /** Optional callback to run pure-CPU `foldSteps()` passes off the event loop when changes > `workerFoldAt`. */
  offloadFold?: OffloadFoldFn;
  heldWaiting?: (user: string) => void;
}

export interface StoreFailure {
  op: string;
  error: unknown;
  user: string;
  chat?: string;
  turn: string;
  change: number | null;
}

export interface LineTurn {
  turn: string;
  at: number;
}

export interface HeadRead {
  turn: string | null;
  state: Folded;
  since?: { clock: number; missed: number[]; clocks: Record<string, number> };
  view: TreeView;
  placed: { change: ChangeRow; about: string[]; applied: boolean; reports: Report[] }[];
}

export interface SessionRow {
  id: string;
  chat: string;
  scene: string;
  openedBy: string;
  closedBy: string | null;
}

interface TurnDb {
  id: string;
  chat: string;
  parent: string | null;
  node: string;
  depth: number;
  kind: string;
  imported: number;
  generation: string | null;
  message: string | null;
  hash: string | null;
  swipe_date: number | null;
  status: string;
  edited: string | null;
  text: string | null;
  joined: string | null;
  intent: string | null;
  story_time: number | null;
  timings: string | null;
  tokens_in: number | null;
  tokens_out: number | null;
  created: number;
  [key: string]: unknown;
}

interface ChangeDb {
  id: number;
  turn: string;
  chat: string | null;
  ord: number;
  lane: string;
  op: string;
  value: string;
  by: string | null;
  handle: string | null;
  standing: string | null;
  precision: string | null;
  source: string | null;
  cite: string | null;
  job: string | null;
  applied: number;
  reports: string | null;
  told: string | null;
  created: number;
  placed: string | null;
  moment: number | null;
  reality: string | null;
  [key: string]: unknown;
}

interface ChatDb {
  id: string;
  world: string | null;
  revision: string | null;
  source_chat: string | null;
  source_message: string | null;
  head: string | null;
  path: string;
  heard: string;
  heard_count: number;
  created: number;
  compared: number | null;
  deleted: number | null;
  seed: string | null;
  started: number | null;
  was_on: number | null;
  engine: string | null;
  kept: string | null;
  [key: string]: unknown;
}

interface Cached {
  chat: string | null;
  mark: string | null;
  folded: Folded;
  upto: number;
}

interface HeldRow {
  upto: number;
  rows: SnapshotRows | (() => SnapshotRows);
  chat: string;
  mark: string;
}

function rowsOf(row: HeldRow): SnapshotRows {
  if (typeof row.rows === "function") row.rows = row.rows();
  return row.rows;
}

interface ChainRow {
  key: string;
  turn: string;
  depth: number;
  chat: string;
  created: number;
  [key: string]: unknown;
}

interface ComparedPath {
  text: string;
  stamp: number;
  entries: readonly PathEntry[];
  byMessage: ReadonlyMap<string, PathEntry>;
}

function partsOfManifest(manifest: string): string[] {
  try {
    const raw: unknown = JSON.parse(manifest);
    if (!isRecord(raw) || raw.parts === undefined || raw.parts === null) return [];
    if (Array.isArray(raw.parts)) return raw.parts.filter((p): p is string => typeof p === "string");
    if (isRecord(raw.parts)) return Object.values(raw.parts).filter((p): p is string => typeof p === "string");
    return [];
  } catch {
    return [];
  }
}

function turnOf(r: TurnDb): TurnRow {
  return {
    id: r.id,
    chat: r.chat,
    parent: r.parent,
    node: r.node,
    depth: r.depth,
    kind: r.kind,
    imported: r.imported === 1,
    generation: r.generation,
    message: r.message,
    hash: r.hash,
    date: r.swipe_date,
    status: r.status as TurnStatus,
    edited: r.edited,
    text: r.text,
    joined: r.joined,
    intent: r.intent,
    storyTime: r.story_time,
    timings: r.timings === null ? null : (JSON.parse(r.timings) as JsonValue),
    tokensIn: r.tokens_in,
    tokensOut: r.tokens_out,
    created: r.created,
  };
}

function realityColumn(c: { reality?: RealityId | null }): RealityId | null {
  return c.reality === undefined || c.reality === null || c.reality === FIRST_REALITY ? null : c.reality;
}

function toldOf(c: ChangeInput): string | null {
  return c.reports === undefined || c.reports.length === 0
    ? null
    : JSON.stringify(c.reports.map((r) => (r.values === undefined ? { code: r.code } : { code: r.code, values: r.values })));
}

function normSource(s: string | null | undefined): Source | null {
  return typeof s === "string" ? (normalizeSourceKind(s) as Source) : null;
}

function changeOf(r: ChangeDb): ChangeRow {
  return {
    id: r.id,
    turn: r.turn,
    chat: r.chat,
    ord: r.ord,
    lane: r.lane as Lane,
    op: r.op,
    value: JSON.parse(r.value) as JsonValue,
    by: r.by,
    handle: r.handle,
    standing: r.standing as Standing | null,
    precision: r.precision as Precision | null,
    source: normSource(r.source),
    cite: r.cite === null ? null : (JSON.parse(r.cite) as JsonValue),
    job: r.job,
    applied: r.applied === 1,
    reports: [
      ...(r.told === null ? [] : (JSON.parse(r.told) as Report[])),
      ...(r.reports === null ? [] : (JSON.parse(r.reports) as Report[])),
    ],
    created: r.created,
    reality: r.reality ?? FIRST_REALITY,
  };
}

type ChatSummary = Pick<ChatDb, "id" | "world" | "revision" | "source_chat" | "source_message" | "head" | "created" | "deleted" | "seed" | "started" | "was_on" | "engine">;

function chatOf(r: ChatSummary): ChatRow {
  return {
    id: r.id,
    world: r.world as WorldId | null,
    revision: r.revision as RevisionId | null,
    sourceChat: r.source_chat,
    sourceMessage: r.source_message,
    head: r.head,
    created: r.created,
    deleted: r.deleted,
    seed: r.seed ?? r.id,
    started: r.started ?? r.created,
    wasOn: r.was_on === null ? null : r.was_on === 1,
    engine: r.engine,
  };
}

function pathOf(json: string): PathEntry[] {
  const path = JSON.parse(json) as (Omit<PathEntry, "hidden"> & { hidden?: boolean })[];
  for (const e of path) e.hidden ??= false;
  return path as PathEntry[];
}

type Heard = Record<string, { hidden?: boolean; edits?: Record<string, string>; at?: number }>;

function hear(heard: Heard, message: string, hidden: boolean | undefined, edits: Record<string, string> | undefined, at: number): void {
  const entry: Heard[string] = { at };
  if (hidden !== undefined) entry.hidden = hidden;
  if (edits !== undefined && Object.keys(edits).length > 0) entry.edits = edits;
  if (entry.hidden === undefined && entry.edits === undefined) delete heard[message];
  else heard[message] = entry;
}

/** Refuses a write or read targeting a joined turn, naming the turn it joined. */
export async function refuseJoined(db: PgQueryable, user: string, turn: string, chat?: string): Promise<void> {
  const row = await db.get<{ joined: string | null; chat: string }>('SELECT joined, chat FROM turn WHERE "user" = $1 AND id = $2', [user, turn]);
  if (row?.joined != null && (chat === undefined || row.chat === chat)) throw new JoinedTurnError(turn, row.joined);
}

/** Checks that `held` (open continue turn) can join `into` (done/cut turn of the same chat). */
export async function joinable(db: PgQueryable, user: string, held: string, into: string): Promise<{ from: TurnRow; to: TurnRow }> {
  const load = async (id: string): Promise<TurnRow> => {
    const r = await db.get<TurnDb>('SELECT * FROM turn WHERE "user" = ? AND id = ?', [user, id]);
    if (!r) throw new StoreInputError(`no turn ${id}`);
    await refuseJoined(db, user, id);
    return turnOf(r);
  };
  const from = await load(held);
  const to = await load(into);
  if (from.status !== "open") throw new StoreInputError(`turn ${held} is ${from.status}: only a continue's open turn joins another`);
  if (to.status !== "done" && to.status !== "cut") throw new StoreInputError(`turn ${into} is ${to.status}: a continue joins the turn tied to the message it extended`);
  if (from.chat !== to.chat) throw new StoreInputError(`turn ${held} is chat ${from.chat}'s and turn ${into} is chat ${to.chat}'s: a continue extends a turn of its own chat`);
  return { from, to };
}

/** Opens a store over a PostgreSQL handle (`PgDb` or `PgTx`). */
export function openStore(options: StoreOptions): Store {
  return new Store(options);
}

function stateRevisions(state: StoreState) {
  return [state, ...Object.values(state.others ?? {})].flatMap(({ world }) => [world.revision, definitionsLag(world)]);
}

/** Collects revision ids referenced by `state` (scene + others) and any `store.marker` `migrate` changes. */
function migrateRevisionsOf(changes: Iterable<{ op: string; value: JsonValue }>): string[] {
  const revs: string[] = [];
  for (const c of changes) {
    if (c.op === STORE_OPS.marker) {
      const body = validMarkerBody(c.value);
      if (body?.kind === "migrate") revs.push(body.to);
    } else if ((c.op === STORE_OPS.realityOpen || c.op === STORE_OPS.realityLink) && isRecord(c.value) && isRecord(c.value.world) && typeof c.value.world.revision === "string") {
      revs.push(c.value.world.revision);
    }
  }
  return revs;
}

export class Store {
  /** Installed by the owner of invocation evidence. Re-resolve inside every write. */
  ownerUnit?: (user: string, change: number, limits?: ChangeLimits) => Promise<ChangeUnit | undefined> | ChangeUnit | undefined;

  private readonly pool: PgQueryable;
  private readonly txStorage = new AsyncLocalStorage<{ tx: PgQueryable; depth: number; done: boolean }>();
  private readonly blank: WorldDoc;
  private readonly worldLoader: ((revision: RevisionId) => Promise<WorldDoc | undefined>) | undefined;
  private readonly offloadFold: OffloadFoldFn | undefined;
  readonly env: FoldEnv;
  readonly snapshotEvery: number;
  readonly turnStatesKept: number;
  readonly projections: Projections;
  readonly fingerprint: string;
  private readonly chatsHeld: number | null;
  private readonly statesPerChat: number;
  private readonly snapshotsHeld: number;
  readonly branchHops: number;
  readonly viewOptions: { ownOnly: readonly string[]; notable: number; placeDepth: number };
  readonly now: () => number;
  private readonly worldTold: ((change: WorldChange) => void) | undefined;
  private readonly heldWaiting: ((user: string) => void) | undefined;
  readonly log: ((message: string, data: Record<string, unknown>) => void) | null;
  private readonly folds = new Map<string, Cached>();
  private readonly byChat = new Map<string, Set<string>>();
  private readonly held = new Map<string, Map<string, HeldRow>>();
  private readonly marksSince = new Map<string, MarksSince>();
  private readonly flushed = new Map<string, Map<string, HeldRow>>();
  private readonly compared = new Map<string, ComparedPath>();
  private readonly asked = new Map<string, Set<string>>();
  private readonly chains = new Map<string, readonly ChainRow[]>();
  private readonly views = new WeakMap<StoreState, TreeView>();
  private readonly envs = new Map<string, FoldEnv>();
  private readonly handlerFailed: (failure: StoreFailure) => void;
  readonly workerFoldAt: number;
  private cacheEpochCount = 0;
  private pathStampSeq = 0;
  private projecting: Map<string, Cached> | null = null;
  private readonly pendingHandlerFailures: StoreFailure[] = [];

  constructor(options: StoreOptions) {
    this.pool = options.db;
    this.blank = blankWorld(options.registry);
    this.worldLoader = options.worlds.load;
    this.offloadFold = options.offloadFold;
    this.handlerFailed = options.handlerFailed ?? ((f: StoreFailure) => console.error(`RPE's store: the handler for ${f.op} failed on turn ${f.turn}:`, f.error));
    this.env = {
      registry: options.registry,
      worlds: (revision) => (revision === BLANK_REVISION ? this.blank : options.worlds(revision)),
      areas: new Areas(options.areas ?? [], (type) => options.registry.get(type) !== undefined),
    };
    this.snapshotEvery = Math.max(1, Math.floor(options.snapshotEvery ?? STORE_DEFAULTS.snapshotEvery));
    this.turnStatesKept = Math.max(0, Math.floor(options.turnStatesKept ?? STORE_DEFAULTS.turnStatesKept));
    const whole = (n: number | undefined, d: number, least: number): number => Math.max(least, Math.floor(n ?? d));
    this.chatsHeld = options.chatsHeld === undefined ? STORE_DEFAULTS.chatsHeld : options.chatsHeld === null ? null : Math.max(1, Math.floor(options.chatsHeld));
    this.statesPerChat = whole(options.statesPerChat, STORE_DEFAULTS.statesPerChat, 1);
    this.snapshotsHeld = whole(options.snapshotsHeld, STORE_DEFAULTS.snapshotsHeld, 0);
    this.branchHops = whole(options.branchHops, STORE_DEFAULTS.branchHops, 1);
    this.log = options.log ?? null;
    this.workerFoldAt = whole(options.workerFoldAt, STORE_DEFAULTS.workerFoldAt, 1);
    const log = options.log;
    setWalkLimits(
      { kindChain: options.kindChain, holderDepth: options.holderDepth, visitDepth: options.visitDepth },
      log && ((cut) => log("An engine walk stopped at its setting; what lies past it is not counted.", { walk: cut.walk, setting: WALK_SETTINGS[cut.walk], from: cut.from, at: cut.at, limit: cut.limit })),
    );
    const walks = walkLimits();
    const given = options.fingerprint ?? storeIdentity(options.registry);
    const usual = walks.kindChain === WALK_DEFAULTS.kindChain && walks.holderDepth === WALK_DEFAULTS.holderDepth && walks.visitDepth === WALK_DEFAULTS.visitDepth;
    this.fingerprint = usual ? given : hashParts(given, "walks", String(walks.kindChain), String(walks.holderDepth), String(walks.visitDepth));
    this.viewOptions = { ownOnly: options.ownOnly ?? STORE_DEFAULTS.ownOnly, notable: Math.max(0, Math.floor(options.notable ?? STORE_DEFAULTS.notable)), placeDepth: whole(options.placeDepth, STORE_DEFAULTS.placeDepth, 1) };
    this.now = options.now ?? Date.now;
    this.projections = new Projections(this);
    this.worldTold = options.worldChanged;
    this.heldWaiting = options.heldWaiting;
  }

  /** Active PostgreSQL handle: the current open transaction/savepoint inside `withTx()`, else the top-level pool. */
  get db(): PgQueryable {
    const frame = this.txStorage.getStore();
    return frame && !frame.done ? frame.tx : this.pool;
  }

  /** Runs `work` inside a PostgreSQL transaction (or nested savepoint when already in one). */
  async withTx<T>(work: (tx: PgTx) => Promise<T>, options?: PgTxOptions): Promise<T> {
    const parent = this.txStorage.getStore();
    const activeParent = parent && !parent.done ? parent : undefined;
    const depth = (activeParent?.depth ?? 0) + 1;
    const handle = activeParent?.tx ?? this.pool;
    return await handle.tx(async (tx) => {
      const frame = { tx, depth, done: false };
      try {
        return await this.txStorage.run(frame, () => work(tx));
      } finally {
        frame.done = true;
      }
    }, options);
  }

  /** Verifies that all required store tables exist in PostgreSQL. */
  async assertSchema(): Promise<void> {
    const missing = await missingStoreTables(this.db);
    if (missing.length > 0) {
      throw new StoreSchemaError(
        `This database does not hold the store's tables (${missing.join(", ")} missing). Call ensureRpePostgresSchema(db) or migrateStore(db) before opening the store.`,
      );
    }
  }

  /** Loads a world revision asynchronously into the synchronous cache when needed. */
  async loadWorld(revision: string | null): Promise<WorldDoc | undefined> {
    if (!revision || revision === BLANK_REVISION) return this.blank;
    const cached = this.env.worlds(revision);
    if (cached) return cached;
    if (this.worldLoader) return await this.worldLoader(revision);
    return undefined;
  }

  /** Retain this batch independently of the LRU, including hits that a later load could evict. */
  async ensureWorlds(revisions: Iterable<string | null | undefined>) {
    const docs = new Map<string, WorldDoc>([[BLANK_REVISION, this.blank]]);
    const missing: string[] = [];
    for (const id of new Set(revisions)) {
      if (!id) continue;
      const doc = this.env.worlds(id);
      if (doc) docs.set(id, doc);
      else missing.push(id);
    }
    for (let i = 0; i < missing.length; i += 8) await Promise.all(missing.slice(i, i + 8).map(async id => {
      const doc = await this.loadWorld(id);
      if (doc) docs.set(id, doc);
    }));
    return docs;
  }

  async prepareFoldContext(user: string, state: StoreState,
    changes: readonly { id?: number; op: string; value: JsonValue; reality?: string | null }[], head?: StoreState) {
    const { realities, took } = await this.preloadRealitiesForFold(user, changes);
    const docs = await this.ensureWorlds([...stateRevisions(state), ...migrateRevisionsOf(changes),
      ...(head ? stateRevisions(head) : []), ...[...realities.values()].flatMap(r => [r.world.revision, definitionsLag(r.world)])]);
    const env: FoldEnv = { ...this.envOf(user), worlds: id => docs.get(id) };
    return { env, docs, realities, took };
  }

  private readonly loadedRealities = new Map<string, RealityState>();
  private readonly loadedTook = new Map<string, ReadonlySet<string>>();

  /**
   * @internal The fold's environment for one user. Handler failures are recorded in memory during
   * synchronous `foldSteps()` and flushed with real chat lookups via `flushFailures(user)`.
   */
  envOf(user: string): FoldEnv {
    let env = this.envs.get(user);
    if (!env) {
      env = {
        ...this.env,
        failed: (f) => {
          this.pendingHandlerFailures.push({ op: f.op, error: f.error, user, turn: f.turn, change: f.change });
        },
        reality: (change) => this.loadedRealities.get(`${user}\0${change}`),
        took: (reality) => this.loadedTook.get(`${user}\0${reality}`),
      };
      this.envs.set(user, env);
    }
    return env;
  }

  /** @internal Resolves chat ids for any handler failures queued during a pure sync `foldSteps()` pass. */
  async flushFailures(user: string): Promise<void> {
    if (this.pendingHandlerFailures.length === 0) return;
    const queued = this.pendingHandlerFailures.splice(0);
    const turnIds = [...new Set(queued.filter((f) => f.user === user).map((f) => f.turn))];
    const chatByTurn = new Map<string, string>();
    if (turnIds.length > 0) {
      const rows = await this.db.all<{ id: string; chat: string }>(
        `SELECT id, chat FROM turn WHERE "user" = $1 AND id = ANY(${pgTextArray("$2")})`,
        [user, JSON.stringify(turnIds)],
      );
      for (const r of rows) chatByTurn.set(r.id, r.chat);
    }
    for (const f of queued) {
      const chat = f.user === user ? chatByTurn.get(f.turn) : undefined;
      this.handlerFailed({ ...f, ...(chat === undefined ? {} : { chat }) });
    }
  }

  /** Caches `tookAt` entity-id set for a reality in `envOf(user)`'s sync cache. */
  setLoadedTook(user: string, reality: string, ids: ReadonlySet<string>): void {
    this.loadedTook.set(`${user}\0${reality}`, ids);
  }

  /** Ensures `loadedTook` is warm for every non-first reality present in `state`. */
  async ensureTookForState(user: string, state: StoreState): Promise<void> {
    const missing: string[] = [];
    const seen = new Set<string>();
    const check = (id: string | undefined) => {
      if (!id || id === FIRST_REALITY || seen.has(id)) return;
      seen.add(id);
      if (!this.loadedTook.has(`${user}\0${id}`)) missing.push(id);
    };
    check(state.reality?.id);
    for (const id of Object.keys(state.others ?? {})) check(id);
    if (missing.length === 0) return;
    await Promise.all(
      missing.map(async (name) => {
        const set = await this.tookAt(user, name);
        if (set) this.loadedTook.set(`${user}\0${name}`, set);
      }),
    );
  }

  /** Preloads `realityOf` and `tookAt` entries referenced by a fold batch into `envOf(user)`'s sync cache. */
  async preloadRealitiesForFold(
    user: string,
    changes: readonly { id?: number; op: string; value: JsonValue; reality?: string | null }[],
  ) {
    const realityIds: number[] = [];
    const tookNames = new Set<string>();
    for (const c of changes) {
      if (typeof c.id === "number" && c.op === STORE_OPS.realityOpen && isRecord(c.value) && isRecord(c.value.from)) {
        realityIds.push(c.id);
      }
      if (c.reality && c.reality !== FIRST_REALITY) {
        tookNames.add(c.reality);
      }
      if (c.op === STORE_OPS.realityOpen && isRecord(c.value) && typeof c.value.id === "string") {
        tookNames.add(c.value.id);
      }
      if (c.op === STORE_OPS.travel && isRecord(c.value)) {
        for (const field of ["from", "to"] as const) {
          const val = c.value[field];
          if (typeof val === "string" && val !== FIRST_REALITY) {
            tookNames.add(val);
          }
        }
      }
    }
    const realities = new Map<number, RealityState>(), took = new Map<string, ReadonlySet<string>>();
    await Promise.all([
      ...realityIds.map(async (id) => {
        const slice = this.loadedRealities.get(`${user}\0${id}`) ?? await this.realityOf(user, id);
        if (slice) { this.loadedRealities.set(`${user}\0${id}`, slice); realities.set(id, slice); }
      }),
      ...[...tookNames].map(async (name) => {
        const set = this.loadedTook.get(`${user}\0${name}`) ?? await this.tookAt(user, name);
        if (set) { this.loadedTook.set(`${user}\0${name}`, set); took.set(name, set); }
      }),
    ]);
    return { realities, took };
  }

  /** The store for one user: every call reads and writes that user's rows only. */
  user(id: string): UserStore {
    if (id === "") throw new StoreInputError("a user is needed");
    return new UserStore(this, id);
  }

  /** Runs a change projection (`words` or `undo`) inside a consistent PostgreSQL read snapshot. */
  async readChanges(user: string, changes: ChangeRead): Promise<ChangeResult> {
    if (changes.kind === "words" && changes.ids.length > 0) {
      const chats = await this.db.all<{ chat: string }>(
        `SELECT DISTINCT chat FROM change WHERE "user" = $1 AND id = ANY(${pgBigintArray("$2")}) AND chat IS NOT NULL`,
        [user, JSON.stringify(changes.ids)],
      );
      await Promise.all(chats.map(({ chat }) => this.projections.ensureReady(user, chat)));
    }
    return await this.withTx(async () => await this.user(user).projectChanges(changes), { readOnly: true, repeatableRead: true });
  }

  private readonly writeListeners = new Set<(user: string, chats: readonly string[] | null) => void>();

  onWrite(listener: (user: string, chats: readonly string[] | null) => void): () => void {
    this.writeListeners.add(listener);
    return () => void this.writeListeners.delete(listener);
  }

  wrote(user: string, chats: readonly string[] | null): void {
    const dispatch = () => {
      this.txStorage.exit(() => {
        for (const listener of this.writeListeners) {
          try {
            listener(user, chats);
          } catch (error) {
            this.log?.("A listener of the store's writes failed.", { error: error instanceof Error ? error.message : String(error) });
          }
        }
      });
    };
    if ("exitTx" in this.pool && typeof this.pool.exitTx === "function") {
      (this.pool as { exitTx(fn: () => void): void }).exitTx(dispatch);
    } else {
      dispatch();
    }
  }

  private readonly worldListeners = new Set<(change: WorldChange) => void>();

  onWorld(listener: (change: WorldChange) => void): () => void {
    this.worldListeners.add(listener);
    return () => void this.worldListeners.delete(listener);
  }

  worldChanged(change: WorldChange): void {
    for (const told of [this.worldTold, ...this.worldListeners]) {
      try {
        told?.(change);
      } catch (error) {
        this.log?.("A listener of the store's world changes failed.", { error: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  get cacheEpoch(): number {
    return this.cacheEpochCount;
  }

  dropCaches(): void {
    this.cacheEpochCount++;
    this.folds.clear();
    this.byChat.clear();
    this.held.clear();
    if (!this.db.inTransaction) this.flushed.clear();
    this.compared.clear();
    this.asked.clear();
    this.chains.clear();
    this.loadedRealities.clear();
    this.loadedTook.clear();
  }

  askedThrough(user: string, turns: Iterable<string>, chats: readonly string[]): void {
    for (const turn of turns) {
      const key = `${user}\u0000${turn}`;
      const had = this.asked.get(key);
      if (had === undefined) this.asked.set(key, new Set(chats));
      else for (const chat of chats) had.add(chat);
    }
  }

  askedOf(user: string, turn: string): readonly string[] {
    return [...(this.asked.get(`${user}\u0000${turn}`) ?? [])];
  }

  chainHeld(user: string, node: string): readonly ChainRow[] | undefined {
    return this.chains.get(`${user}\u0000${node}`);
  }

  holdChain(user: string, node: string, rows: readonly ChainRow[]): void {
    const key = `${user}\u0000${node}`;
    this.chains.delete(key);
    this.chains.set(key, rows);
    for (const oldest of this.chains.keys()) {
      if (this.chains.size <= this.folds.size + this.statesPerChat) break;
      this.chains.delete(oldest);
    }
  }

  dropChains(): void {
    this.chains.clear();
  }

  /** Prewarms folded states for `turns` into the in-memory cache. */
  async prewarmStates(user: string, turns: readonly string[]): Promise<void> {
    if (turns.length === 0) return;
    const u = this.user(user);
    const done = new Set<string>();
    for (const turn of turns) {
      if (done.has(turn)) continue;
      await u.stateAt(turn);
      done.add(turn);
    }
  }

  /** Runs a pure-CPU `foldSteps()` pass inline or via `offloadFold` when `changeCount > workerFoldAt`. */
  async runFoldSteps(
    user: string,
    chat: string,
    node: string,
    start: { state: StoreState; upto: number; notApplied: Folded["notApplied"]; rebased: string[] },
    steps: FoldStep[],
    context: Awaited<ReturnType<Store["prepareFoldContext"]>>,
    changeCount: number,
    onSnapshot: (step: FoldStep, state: StoreState, upto: number, notApplied: readonly Folded["notApplied"][number][], rebased: readonly string[]) => void,
  ): Promise<{ state: StoreState; upto: number; notApplied: Folded["notApplied"]; rebased: string[]; offloadedSnapshots?: [string, number, SnapshotRows][] }> {
    if (this.offloadFold && changeCount > this.workerFoldAt) {
      const out = await this.offloadFold({
        user,
        chat,
        node,
        start,
        steps,
        snapshotEvery: this.snapshotEvery, worlds: context.docs, realities: context.realities, took: context.took, walks: walkLimits(),
      });
      for (const failure of out.failures ?? []) context.env.failed?.(failure);
      return { state: out.state, upto: out.upto, notApplied: out.notApplied, rebased: out.rebased, offloadedSnapshots: out.snapshots };
    }
    return foldSteps(context.env, start, steps, onSnapshot);
  }

  /** No-op close hook; the caller owns the PostgreSQL pool (`PgDb.close()`). */
  close(): void {
    this.flushed.clear();
    this.dropCaches();
  }

  async markOf(user: string, chat: string): Promise<string> {
    const row = await this.db.get<{ mark: string }>('SELECT mark FROM fold_mark WHERE "user" = ? AND chat = ?', [user, chat]);
    return row?.mark ?? "";
  }

  async newMarks(user: string, chats: readonly string[], nodes?: ReadonlySet<string>): Promise<void> {
    for (const chat of chats) {
      const group = `${user}\u0000${chat}`;
      const before = await this.markOf(user, chat);
      const mark = crypto.randomUUID();
      await this.db.run(
        'INSERT INTO fold_mark ("user", chat, mark) VALUES (?, ?, ?) ON CONFLICT ("user", chat) DO UPDATE SET mark = excluded.mark',
        [user, chat, mark],
      );
      const was = this.sinceOf(group, before);
      if (nodes === undefined || was === null || (was?.named.size ?? 0) + nodes.size > NODES_NAMED_MOST) {
        this.marksSince.set(group, {
          newest: mark,
          base: mark,
          named: new Map(),
          seq: 0,
          markSeq: new Map([[mark, 0]]),
          steps: [{ mark, whole: was === null || was === undefined ? undefined : { ...was, steps: [] } }],
        });
        continue;
      }
      const since = was ?? { newest: before, base: before, named: new Map<string, string>(), seq: 0, markSeq: new Map([[before, 0]]), steps: [] };
      since.steps.push({ mark, was: since.newest, named: [...nodes].map((node) => [node, since.named.get(node)]) });
      if (since.steps.length > MARK_STEPS) since.steps.shift();
      since.newest = mark;
      since.seq++;
      since.markSeq.set(mark, since.seq);
      for (const node of nodes) since.named.set(node, mark);
      if (since.markSeq.size > NODES_NAMED_MOST) {
        const keep = new Set<string>([since.base, since.newest, ...since.named.values()]);
        for (const old of since.markSeq.keys()) {
          if (since.markSeq.size <= NODES_NAMED_MOST / 2) break;
          if (!keep.has(old)) since.markSeq.delete(old);
        }
      }
      this.marksSince.set(group, since);
    }
  }

  private sinceOf(group: string, current: string): MarksSince | undefined | null {
    let since = this.marksSince.get(group);
    while (since !== undefined && since.newest !== current) {
      const step = since.steps.pop();
      if (step === undefined || step.mark !== since.newest) {
        this.marksSince.delete(group);
        return null;
      }
      if ("whole" in step) {
        since = step.whole;
        if (since === undefined) this.marksSince.delete(group);
        else this.marksSince.set(group, since);
        continue;
      }
      since.newest = step.was;
      since.markSeq.delete(step.mark);
      for (const [node, had] of step.named.reverse()) {
        if (had === undefined) since.named.delete(node);
        else since.named.set(node, had);
      }
    }
    return since;
  }

  async nodeMark(user: string, chat: string, node: string, current?: string): Promise<string> {
    const cur = current ?? (await this.markOf(user, chat));
    const since = this.sinceOf(`${user}\u0000${chat}`, cur);
    return `${NODE_MARK}${since === undefined || since === null ? cur : (since.named.get(node) ?? since.base)}`;
  }

  async forProjection<T>(fn: () => Promise<T>): Promise<T> {
    const was = this.projecting;
    this.projecting = new Map();
    try {
      return await fn();
    } finally {
      this.projecting = was;
    }
  }

  cached(key: string, ...marks: string[]): Cached | null {
    const local = this.projecting?.get(key);
    if (local && (local.mark === null || marks.includes(local.mark))) return local;
    const hit = this.folds.get(key);
    if (hit && (hit.mark === null || marks.includes(hit.mark))) {
      const group = key.slice(0, key.indexOf("\u0000") + 1) + (hit.chat ?? "~");
      const keys = this.byChat.get(group);
      if (keys) {
        keys.delete(key);
        keys.add(key);
        this.byChat.delete(group);
        this.byChat.set(group, keys);
      }
      return hit;
    }
    return null;
  }

  keep(key: string, folded: Folded, upto: number, user: string, chat: string | null, mark: string | null): void {
    deepFreeze(folded);
    if (this.projecting) {
      this.projecting.set(key, { chat, mark, folded, upto });
      return;
    }
    const group = `${user}\u0000${chat ?? "~"}`;
    let keys = this.byChat.get(group);
    if (!keys) keys = new Set();
    else this.byChat.delete(group);
    this.byChat.set(group, keys);
    keys.delete(key);
    keys.add(key);
    this.folds.set(key, { chat, mark, folded, upto });
    for (const oldest of keys) {
      if (keys.size <= this.statesPerChat) break;
      keys.delete(oldest);
      this.folds.delete(oldest);
    }
    if (this.chatsHeld === null) return;
    let chats = 0;
    for (const g of this.byChat.keys()) if (!g.endsWith("\u0000~")) chats++;
    for (const [g, gone] of this.byChat) {
      if (chats <= this.chatsHeld) break;
      if (g.endsWith("\u0000~") || g === group) continue;
      for (const k of gone) this.folds.delete(k);
      this.byChat.delete(g);
      chats--;
    }
  }

  hold(user: string, rows: readonly [string, number, SnapshotRows | (() => SnapshotRows), string, string][]): void {
    if (this.projecting || rows.length === 0 || this.snapshotsHeld === 0) return;
    let held = this.held.get(user);
    if (!held) {
      held = new Map();
      this.held.set(user, held);
    }
    for (const [node, upto, snapshot, chat, mark] of rows) {
      held.delete(node);
      held.set(node, { upto, rows: snapshot, chat, mark });
    }
    for (const oldest of held.keys()) {
      if (held.size <= this.snapshotsHeld) break;
      held.delete(oldest);
    }
    if (held.size === 0) {
      this.held.delete(user);
      return;
    }
    this.heldWaiting?.(user);
  }

  private async reconcileFlushed(user: string): Promise<void> {
    const last = this.flushed.get(user);
    if (last === undefined) return;
    this.flushed.delete(user);
    if (last.size === 0) return;
    const keys = [...last.keys()];
    const rows = await this.db.all<{ node: string }>(
      `SELECT node FROM snapshot WHERE "user" = $1 AND kind = 'cache' AND node = ANY(${pgTextArray("$2")})`,
      [user, JSON.stringify(keys)],
    );
    const there = new Set(rows.map((r) => r.node));
    const back = [...last].filter(([node]) => !there.has(node));
    if (back.length === 0 || this.snapshotsHeld === 0) return;
    const existing = this.held.get(user);
    const merged = new Map<string, HeldRow>();
    for (const [node, row] of back) if (!existing?.has(node)) merged.set(node, row);
    if (existing !== undefined) {
      for (const [node, row] of existing) merged.set(node, row);
    }
    for (const oldest of merged.keys()) {
      if (merged.size <= this.snapshotsHeld) break;
      merged.delete(oldest);
    }
    if (merged.size > 0) this.held.set(user, merged);
  }

  /** Stores held snapshots whose marks still hold; inside a write transaction. */
  async flush(user: string): Promise<void> {
    await this.reconcileFlushed(user);
    const held = this.held.get(user);
    if (!held) return;
    this.held.delete(user);
    const marks = new Map<string, string>();
    const rows: [string, HeldRow][] = [];
    for (const [node, row] of held) {
      let mark = marks.get(row.chat);
      if (mark === undefined) {
        mark = await this.markOf(user, row.chat);
        marks.set(row.chat, mark);
      }
      if (row.mark === mark || row.mark === (await this.nodeMark(user, row.chat, node, mark))) {
        rows.push([node, row]);
      }
    }
    for (const [, row] of rows) await this.putParts(user, rowsOf(row).parts);
    const waiting = new Map<string, HeldRow>();
    const put = new Map<string, HeldRow>();
    for (const [node, row] of rows) {
      if (await this.putSnapshot(user, node, "cache", row.upto, rowsOf(row).manifest)) put.set(node, row);
      else waiting.set(node, row);
    }
    for (const [, row] of rows) await this.dropUnheld(user, rowsOf(row).parts);
    for (const chat of new Set([...put.values()].map((row) => row.chat))) {
      for (const node of await this.pruneTurnStates(user, chat)) put.delete(node);
    }
    if (waiting.size > 0) this.held.set(user, waiting);
    if (put.size > 0) this.flushed.set(user, put);
  }

  /** Decrements `snapshot_part.refs` for deleted snapshot manifests and removes unreferenced parts. */
  async releaseSnapshotParts(user: string, manifests: readonly string[]): Promise<void> {
    if (manifests.length === 0) return;
    const counts = new Map<string, number>();
    for (const manifest of manifests) {
      for (const hash of new Set(partsOfManifest(manifest))) {
        counts.set(hash, (counts.get(hash) ?? 0) + 1);
      }
    }
    if (counts.size === 0) return;
    for (const [hash, dec] of counts) {
      await this.db.run(
        'UPDATE snapshot_part SET refs = refs - ? WHERE "user" = ? AND hash = ?',
        [dec, user, hash],
      );
    }
    await this.db.run(
      `DELETE FROM snapshot_part WHERE "user" = $1 AND refs <= 0 AND hash = ANY(${pgTextArray("$2")})`,
      [user, JSON.stringify([...counts.keys()])],
    );
  }

  /** Increments `snapshot_part.refs` for distinct part hashes referenced by `manifest`. */
  private async addSnapshotParts(user: string, manifest: string): Promise<void> {
    const hashes = [...new Set(partsOfManifest(manifest))];
    if (hashes.length === 0) return;
    await this.db.run(
      `UPDATE snapshot_part SET refs = refs + 1 WHERE "user" = $1 AND hash = ANY(${pgTextArray("$2")})`,
      [user, JSON.stringify(hashes)],
    );
  }

  private async pruneTurnStates(user: string, chat: string): Promise<string[]> {
    const rows = await this.db.all<{ node: string; state: string }>(
      `DELETE FROM snapshot WHERE "user" = ?1 AND kind = 'cache' AND node IN (
         SELECT s.node FROM snapshot s
         JOIN path_node n ON n."user" = s."user" AND n.key = s.node
         JOIN turn t ON t."user" = n."user" AND t.id = n.turn
         WHERE s."user" = ?1 AND s.kind = 'cache' AND t.chat = ?2 AND (n.depth + 1) % ?3 != 0
         ORDER BY s.created DESC, n.depth DESC OFFSET ?4
       )
       RETURNING node, state`,
      [user, chat, this.snapshotEvery, this.turnStatesKept],
    );
    await this.releaseSnapshotParts(user, rows.map((r) => r.state));
    return rows.map((r) => r.node);
  }

  dropped(user: string, nodes: readonly string[]): void {
    const last = this.flushed.get(user);
    if (last !== undefined) for (const node of nodes) last.delete(node);
  }

  async storeSnapshot(user: string, node: string, kind: "cache" | "base", upto: number, rows: SnapshotRows): Promise<void> {
    await this.putParts(user, rows.parts);
    await this.putSnapshot(user, node, kind, upto, rows.manifest);
    await this.dropUnheld(user, rows.parts);
  }

  private async putParts(user: string, parts: readonly [string, string][]): Promise<void> {
    for (const [hash, body] of parts) {
      await this.db.run(
        'INSERT INTO snapshot_part ("user", hash, body, refs) VALUES (?, ?, ?, 0) ON CONFLICT ("user", hash) DO NOTHING',
        [user, hash, body],
      );
    }
  }

  private async putSnapshot(user: string, node: string, kind: "cache" | "base", upto: number, manifest: string): Promise<boolean> {
    const nodeExists = await this.db.get('SELECT 1 FROM path_node WHERE "user" = ? AND key = ?', [user, node]);
    if (!nodeExists) return false;
    const hashes = [...new Set(partsOfManifest(manifest))];
    if (hashes.length > 0) {
      const held = await this.db.get<{ n: number }>(
        `SELECT count(*) AS n FROM snapshot_part WHERE "user" = $1 AND hash = ANY(${pgTextArray("$2")})`,
        [user, JSON.stringify(hashes)],
      );
      if ((held?.n ?? 0) !== hashes.length) return false;
    }
    const prev = await this.db.get<{ state: string }>(
      'SELECT state FROM snapshot WHERE "user" = ? AND node = ? AND kind = ?',
      [user, node, kind],
    );
    await this.db.run(
      `INSERT INTO snapshot ("user", node, kind, fingerprint, upto, state, created) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       ON CONFLICT ("user", node, kind) DO UPDATE SET fingerprint = excluded.fingerprint, upto = excluded.upto, state = excluded.state, created = excluded.created`,
      [user, node, kind, this.fingerprint, upto, manifest, this.now()],
    );
    await this.addSnapshotParts(user, manifest);
    if (prev) await this.releaseSnapshotParts(user, [prev.state]);
    return true;
  }

  private async dropUnheld(user: string, parts: readonly [string, string][]): Promise<void> {
    if (parts.length === 0) return;
    await this.db.run(
      `DELETE FROM snapshot_part WHERE "user" = $1 AND refs <= 0 AND hash = ANY(${pgTextArray("$2")})`,
      [user, JSON.stringify(parts.map(([hash]) => hash))],
    );
  }

  async readSnapshot(user: string, text: string): Promise<SnapshotDoc> {
    const hashes = [...new Set(partsOfManifest(text))];
    const rows = hashes.length === 0
      ? []
      : await this.db.all<{ hash: string; body: string }>(
          `SELECT hash, body FROM snapshot_part WHERE "user" = $1 AND hash = ANY(${pgTextArray("$2")})`,
          [user, JSON.stringify(hashes)],
        );
    const byHash = new Map(rows.map((r) => [r.hash, r.body]));
    return readSnapshot(text, () => byHash);
  }

  async storeReality(user: string, change: number, slice: RealityState): Promise<void> {
    const rows = snapshotRows({ state: { ...slice }, notApplied: [], rebased: [] });
    await this.putParts(user, rows.parts);
    const node = `change:${change}`;
    const prev = await this.db.get<{ state: string }>(
      'SELECT state FROM snapshot WHERE "user" = ? AND node = ? AND kind = \'reality\'',
      [user, node],
    );
    await this.db.run(
      `INSERT INTO snapshot ("user", node, kind, fingerprint, upto, state, created) VALUES (?, ?, 'reality', ?, ?, ?, ?)
       ON CONFLICT ("user", node, kind) DO UPDATE SET state = excluded.state`,
      [user, node, this.fingerprint, change, rows.manifest, this.now()],
    );
    await this.addSnapshotParts(user, rows.manifest);
    if (prev) await this.releaseSnapshotParts(user, [prev.state]);
    await this.dropUnheld(user, rows.parts);
    this.loadedRealities.set(`${user}\0${change}`, slice);
  }

  async realityOf(user: string, change: number): Promise<RealityState | undefined> {
    const row = await this.db.get<{ state: string }>(
      'SELECT state FROM snapshot WHERE "user" = ? AND node = ? AND kind = \'reality\'',
      [user, `change:${change}`],
    );
    return row === null ? undefined : sliceOf((await this.readSnapshot(user, row.state)).state);
  }

  async tookAt(user: string, reality: string): Promise<ReadonlySet<string> | undefined> {
    const row = await this.db.get<{ id: number }>(
      `SELECT c.id FROM snapshot s
       JOIN change c ON s.node ~ '^change:[0-9]+$' AND c.id = CAST(substr(s.node, 8) AS BIGINT) AND c."user" = s."user"
       WHERE s."user" = ? AND s.kind = 'reality' AND c.op = ? AND rpe_json_text(c.value, 'id') = ?
       ORDER BY c.id LIMIT 1`,
      [user, STORE_OPS.realityOpen, reality],
    );
    const slice = row === null ? undefined : await this.realityOf(user, row.id);
    return slice === undefined ? undefined : new Set(Object.keys(slice.world.entities));
  }

  async dropRealities(user: string): Promise<void> {
    const rows = await this.db.all<{ state: string }>(
      `DELETE FROM snapshot WHERE "user" = ?1 AND kind = 'reality'
       AND NOT EXISTS (
         SELECT 1 FROM change c
         WHERE snapshot.node ~ '^change:[0-9]+$'
           AND c.id = CAST(substr(snapshot.node, 8) AS BIGINT)
           AND c."user" = ?1
       )
       RETURNING state`,
      [user],
    );
    await this.releaseSnapshotParts(user, rows.map((r) => r.state));
  }

  async copyRealitySnapshot(user: string, fromChangeId: number, toChangeId: number, now: number): Promise<void> {
    const prev = await this.db.get<{ fingerprint: string; state: string }>(
      'SELECT fingerprint, state FROM snapshot WHERE "user" = ? AND node = ? AND kind = \'reality\'',
      [user, `change:${fromChangeId}`],
    );
    if (!prev) return;
    await this.db.run(
      `INSERT INTO snapshot ("user", node, kind, fingerprint, upto, state, created) VALUES (?, ?, 'reality', ?, ?, ?, ?)
       ON CONFLICT ("user", node, kind) DO UPDATE SET state = excluded.state`,
      [user, `change:${toChangeId}`, prev.fingerprint, toChangeId, prev.state, now],
    );
    await this.addSnapshotParts(user, prev.state);
  }

  comparedPath(user: string, chat: string, text: string): ComparedPath {
    const key = `${user}\u0000${chat}`;
    const hit = this.compared.get(key);
    if (hit !== undefined && hit.text === text) return hit;
    const entries = pathOf(text);
    const read: ComparedPath = { text, stamp: ++this.pathStampSeq, entries, byMessage: new Map(entries.map((e) => [e.message, e])) };
    this.compared.delete(key);
    this.compared.set(key, read);
    for (const oldest of this.compared.keys()) {
      if (this.chatsHeld === null || this.compared.size <= this.chatsHeld) break;
      this.compared.delete(oldest);
    }
    return read;
  }

  readArea(state: StoreState, area: string, read: string, args: JsonObject = {}): JsonValue {
    const a = this.env.areas?.get(area);
    const fn = a?.reads && Object.hasOwn(a.reads, read) ? a.reads[read] : undefined;
    if (!a || !fn) throw new StoreInputError(`no read ${read} of the area ${area}`);
    return fn(state.areas?.[area] ?? a.initial?.() ?? {}, args);
  }

  viewOf(state: StoreState): TreeView {
    let view = this.views.get(state);
    if (!view) {
      let prev: TreeView | undefined;
      for (let at = baseOf(state); at !== undefined && prev === undefined; at = baseOf(at)) {
        if (sceneOf(at) === sceneOf(state)) prev = this.views.get(at);
      }
      view = new TreeView(this.env, state, this.viewOptions, prev);
      this.views.set(state, view);
    }
    return view;
  }
}

/** One user's chats, turns, changes and state. */
export class UserStore {
  constructor(
    private readonly store: Store,
    readonly id: string,
  ) {}

  private get db(): PgQueryable {
    return this.store.db;
  }

  get projections(): UserProjections {
    return new UserProjections(this.store.projections, this.id);
  }

  get trials(): TrialStore {
    return new TrialStore(() => this.store.db, this.id);
  }

  /** Loads a world revision into the store's synchronous cache when needed. */
  async loadWorld(revision: string | null): Promise<WorldDoc | undefined> {
    return await this.store.loadWorld(revision);
  }

  /** Preloads every world revision referenced by `revisions` before synchronous folding/reading. */
  async ensureWorlds(revisions: Iterable<string | null | undefined>): Promise<void> {
    await this.store.ensureWorlds(revisions);
  }

  /** Ensures `envOf(user).took` is warm for every non-first reality present in `state`. */
  async ensureTookForState(state: StoreState): Promise<void> {
    await this.store.ensureTookForState(this.id, state);
  }

  async jobPurpose(jobId: string): Promise<string | null> {
    const row = await this.db.get<{ purpose: string | null }>(
      'SELECT rpe_json_text(value, \'for\') AS purpose FROM job WHERE "user" = ? AND id = ?',
      [this.id, jobId],
    );
    return typeof row?.purpose === "string" ? row.purpose : null;
  }

  private async write<T>(chats: readonly string[] | false, fn: () => Promise<T>, nodes?: ReadonlySet<string>): Promise<T> {
    const out = await this.store.withTx(async () => {
      this.store.dropChains();
      try {
        await this.store.flush(this.id);
        const before: (import("./projections/types").ProjectionMark | null)[] = [];
        if (chats && nodes?.size) {
          for (const c of chats) before.push(await this.store.projections.mark(this.id, c));
        }
        if (chats !== false) await this.store.newMarks(this.id, chats, nodes);
        const result = await fn();
        if (chats !== false) await this.store.newMarks(this.id, chats, nodes);
        else await this.store.flush(this.id);
        if (chats) {
          for (let i = 0; i < chats.length; i++) {
            await maintain(this.store, this.id, chats[i]!, before[i], nodes);
          }
        }
        this.store.wrote(this.id, chats === false ? null : chats);
        return result;
      } finally {
        this.store.dropChains();
      }
    }, { lockKey: `rpe:user:${this.id}` });
    return out;
  }

  private async throughTurn(turn: TurnRow): Promise<string[]> {
    const rows = await this.db.all<{ chat: string }>(
      `WITH RECURSIVE kin(chat) AS (
         SELECT ?2
         UNION
         SELECT l.chat FROM message_link l JOIN kin k ON l."user" = ?1 AND l.source_chat = k.chat
       )
       SELECT k.chat FROM kin k JOIN chat c ON c."user" = ?1 AND c.id = k.chat
       WHERE k.chat = ?2 OR EXISTS (
         SELECT 1 FROM jsonb_array_elements(public.rpe_try_jsonb(c.path)) AS j
         WHERE j ->> 'turn' = ?3
       )`,
      [this.id, turn.chat, turn.id],
    );
    return rows.map((r) => r.chat);
  }

  private async foldsThrough(turn: TurnRow): Promise<string[]> {
    const stored = await this.db.all<{ chat: string }>(
      `WITH RECURSIVE down(key) AS (
         SELECT key FROM path_node WHERE "user" = ?1 AND turn = ?2
         UNION
         SELECT n.key FROM path_node n JOIN down d ON n."user" = ?1 AND n.prev = d.key
       ),
       after(turn) AS (
         SELECT DISTINCT n.turn FROM down d JOIN path_node n ON n."user" = ?1 AND n.key = d.key
       ),
       played(chat) AS (
         SELECT ?3
         UNION
         SELECT t.chat FROM after a JOIN turn t ON t."user" = ?1 AND t.id = a.turn
       ),
       kin(chat) AS (
         SELECT chat FROM played
         UNION
         SELECT l.chat FROM message_link l JOIN kin k ON l."user" = ?1 AND l.source_chat = k.chat
       )
       SELECT k.chat FROM kin k JOIN chat c ON c."user" = ?1 AND c.id = k.chat
       WHERE k.chat IN (SELECT chat FROM played)
         OR EXISTS (
           SELECT 1 FROM jsonb_array_elements(public.rpe_try_jsonb(c.path)) AS j
           WHERE (j ->> 'turn') IN (SELECT turn FROM after)
         )`,
      [this.id, turn.id, turn.chat],
    );
    return [...new Set([...stored.map((r) => r.chat), ...this.store.askedOf(this.id, turn.id)])];
  }

  private async withBranches(chat: string): Promise<string[]> {
    const rows = await this.db.all<{ chat: string }>(
      `WITH RECURSIVE kin(chat) AS (
         SELECT ?2
         UNION
         SELECT l.chat FROM message_link l JOIN kin k ON l."user" = ?1 AND l.source_chat = k.chat
       )
       SELECT chat FROM kin`,
      [this.id, chat],
    );
    return rows.map((r) => r.chat);
  }

  // ------------------------------------------------------------ chats

  async createChat(input: { id: string; world?: WorldId | null; revision?: RevisionId | null; seed?: string; started?: number; wasOn?: boolean | null; engine?: string | null }): Promise<ChatRow> {
    if (await this.chat(input.id)) throw new StoreInputError(`chat ${input.id} exists`);
    const now = this.store.now();
    await this.write(false, async () => {
      await this.db.run(
        'INSERT INTO chat ("user", id, world, revision, created, seed, started, was_on, engine) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
          this.id,
          input.id,
          input.world ?? null,
          input.revision ?? null,
          now,
          input.seed ?? crypto.randomUUID(),
          input.started ?? now,
          input.wasOn === undefined || input.wasOn === null ? null : input.wasOn ? 1 : 0,
          input.engine ?? null,
        ],
      );
      if (!input.revision || (await this.store.loadWorld(input.revision))) {
        await maintain(this.store, this.id, input.id);
      }
    });
    return (await this.chat(input.id)) as ChatRow;
  }

  async chat(id: string): Promise<ChatRow | null> {
    const r = await this.db.get<ChatSummary>(
      'SELECT id, world, revision, source_chat, source_message, head, created, deleted, seed, started, was_on, engine FROM chat WHERE "user" = ? AND id = ?',
      [this.id, id],
    );
    return r ? chatOf(r) : null;
  }

  async chatOrUntouched(id: string): Promise<ChatRow> {
    return (await this.chat(id)) ?? chatOf(await this.chatRead(id));
  }

  private async chatDb(id: string): Promise<ChatDb | null> {
    return await this.db.get<ChatDb>('SELECT * FROM chat WHERE "user" = ? AND id = ?', [this.id, id]);
  }

  async worldChats(of: { chat?: string; world?: string }): Promise<{ id: string; world: string }[]> {
    const params: (string | number)[] = [this.id];
    let where = 'WHERE "user" = ? AND deleted IS NULL AND world IS NOT NULL';
    if (of.world !== undefined) {
      where += " AND world = ?";
      params.push(of.world);
    }
    if (of.chat !== undefined) {
      where += " AND id = ?";
      params.push(of.chat);
    }
    return await this.db.all<{ id: string; world: string }>(`SELECT id, world FROM chat ${where} ORDER BY created, id`, params);
  }

  async chats(): Promise<ChatRow[]> {
    const rows = await this.db.all<ChatSummary>(
      'SELECT id, world, revision, source_chat, source_message, head, created, deleted, seed, started, was_on, engine FROM chat WHERE "user" = ? AND deleted IS NULL ORDER BY created, id',
      [this.id],
    );
    return rows.map(chatOf);
  }

  async attachWorld(input: { id: string; world: WorldId; revision: RevisionId }): Promise<RevisionId> {
    if (input.revision === BLANK_REVISION || (await this.store.loadWorld(input.revision)) === undefined) {
      throw new StoreInputError(`the world revision ${input.revision} is not available`);
    }
    const row = await this.chat(input.id);
    if (row === null) {
      await this.createChat(input);
      return input.revision;
    }
    if (row.revision !== null) return row.revision;
    await this.write(await this.withBranches(input.id), async () => {
      await this.db.run(
        'UPDATE chat SET world = ?, revision = ? WHERE "user" = ? AND id = ?',
        [input.world, input.revision, this.id, input.id],
      );
      await this.dropKept(await this.nodesDown('SELECT id FROM turn WHERE "user" = ?1 AND chat = ?2', input.id), "cache");
    });
    return input.revision;
  }

  private async chatOrThrow(id: string): Promise<ChatDb> {
    const r = await this.chatDb(id);
    if (!r) throw new StoreInputError(`no chat ${id}`);
    return r;
  }

  private async chatRead(id: string): Promise<ChatDb> {
    return (await this.chatDb(id)) ?? {
      id,
      world: null,
      revision: null,
      source_chat: null,
      source_message: null,
      head: null,
      path: "[]",
      heard: "{}",
      heard_count: 0,
      created: 0,
      compared: null,
      deleted: null,
      seed: null,
      started: null,
      was_on: null,
      engine: null,
      kept: null,
    };
  }

  async branchChat(input: { id: string; from: string; map: Readonly<Record<string, string>>; at?: string | null; seed?: string; started?: number; wasOn?: boolean | null; engine?: string | null }): Promise<ChatRow> {
    const source = await this.chatOrThrow(input.from);
    if (await this.chat(input.id)) throw new StoreInputError(`chat ${input.id} exists`);
    const was = pathOf(source.path);
    const at = input.at ?? was.findLast((e) => Object.hasOwn(input.map, e.message))?.message ?? null;
    const upto = at === null ? -1 : was.findIndex((e) => e.message === at);
    const path = was.slice(0, upto + 1).flatMap((e) => (Object.hasOwn(input.map, e.message) ? [{ ...e, message: input.map[e.message] as string }] : []));
    const head = path.findLast((e) => e.node !== null)?.node ?? null;
    const heardThere = JSON.parse(source.heard) as Heard;
    const heard: Heard = {};
    for (const [old, now] of Object.entries(input.map)) {
      const h = heardThere[old];
      if (h !== undefined) heard[now] = h;
    }
    await this.write(false, async () => {
      const made = this.store.now();
      await this.db.run(
        'INSERT INTO chat ("user", id, world, revision, source_chat, source_message, head, path, heard, heard_count, created, seed, started, was_on, engine) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
          this.id,
          input.id,
          source.world,
          source.revision,
          input.from,
          at,
          head,
          JSON.stringify(path),
          JSON.stringify(heard),
          source.heard_count,
          made,
          input.seed ?? crypto.randomUUID(),
          input.started ?? made,
          input.wasOn === undefined || input.wasOn === null ? null : input.wasOn ? 1 : 0,
          input.engine ?? null,
        ],
      );
      for (const [old, now] of Object.entries(input.map)) {
        await this.db.run(
          `INSERT INTO message_link ("user", chat, message, source_chat, source_message) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT ("user", chat, message) DO UPDATE SET source_chat = excluded.source_chat, source_message = excluded.source_message`,
          [this.id, input.id, now, input.from, old],
        );
      }
      if (!source.revision || (await this.store.loadWorld(source.revision))) {
        await maintain(this.store, this.id, input.id);
      }
    });
    return (await this.chat(input.id)) as ChatRow;
  }

  async deleteChat(id: string): Promise<{ kept: boolean }> {
    const row = await this.chatOrThrow(id);
    const shared = await this.db.get<{ n: number }>(
      'SELECT count(*) AS n FROM message_link WHERE "user" = ? AND source_chat = ?',
      [this.id, id],
    );
    if ((shared?.n ?? 0) > 0) {
      await this.write(false, async () => {
        await this.db.run(
          'UPDATE chat SET deleted = ?, path = \'[]\', heard = \'{}\', head = NULL WHERE "user" = ? AND id = ?',
          [this.store.now(), this.id, id],
        );
        await this.db.run('DELETE FROM session WHERE "user" = ? AND chat = ?', [this.id, id]);
        await maintain(this.store, this.id, id);
      });
      return { kept: true };
    }
    const gone = [id];
    for (let source = row.source_chat; source !== null; ) {
      const up = await this.db.get<{ deleted: number | null; source_chat: string | null }>(
        'SELECT deleted, source_chat FROM chat WHERE "user" = ? AND id = ?',
        [this.id, source],
      );
      if (!up || up.deleted === null) break;
      gone.push(source);
      source = up.source_chat;
    }
    await this.write(gone, async () => {
      await this.removeChat(id);
      for (let source = row.source_chat; source !== null; ) {
        const up = await this.db.get<{ deleted: number | null; source_chat: string | null; links: number }>(
          'SELECT deleted, source_chat, (SELECT count(*) FROM message_link l WHERE l."user" = c."user" AND l.source_chat = c.id) AS links FROM chat c WHERE c."user" = ? AND c.id = ?',
          [this.id, source],
        );
        if (!up || up.deleted === null || up.links > 0) break;
        await this.removeChat(source);
        source = up.source_chat;
      }
    });
    return { kept: false };
  }

  private async removeChat(id: string): Promise<void> {
    const turns = 'SELECT id FROM turn WHERE "user" = ?1 AND chat = ?2';
    await this.dropKept(await this.nodesDown(turns, id), "every");
    await this.db.run(`DELETE FROM change WHERE "user" = ?1 AND (turn IN (${turns}) OR chat = ?2)`, [this.id, id]);
    await this.store.dropRealities(this.id);
    await this.db.run(`DELETE FROM path_node WHERE "user" = ?1 AND turn IN (${turns})`, [this.id, id]);
    for (const table of ["turn", "session", "message_link", "reply_reason"]) {
      await this.db.run(`DELETE FROM ${table} WHERE "user" = ? AND chat = ?`, [this.id, id]);
    }
    await this.db.run('DELETE FROM chat WHERE "user" = ? AND id = ?', [this.id, id]);
  }

  async isPlayed(chat: string): Promise<boolean> {
    await this.chatOrThrow(chat);
    if (await this.playedOnTurns(chat)) return true;
    const owner = await this.db.get<{ id: number }>('SELECT id FROM change WHERE "user" = ? AND chat = ? LIMIT 1', [this.id, chat]);
    return owner !== null;
  }

  private async playedOnTurns(chat: string): Promise<boolean> {
    if (await this.playedIn(chat)) return true;
    const r = await this.db.get<{ played: boolean }>(
      `SELECT EXISTS(
         SELECT 1 FROM change c JOIN turn t ON t."user" = c."user" AND t.id = c.turn
         WHERE c."user" = ?1 AND t.chat = ?2 AND (c.source IS NULL OR c.source <> 'import')
       ) AS played`,
      [this.id, chat],
    );
    return pgBool(r?.played);
  }

  async playedOf(turns: readonly string[]): Promise<Set<string>> {
    if (turns.length === 0) return new Set();
    const rows = await this.db.all<{ id: string }>(
      `SELECT id FROM turn WHERE "user" = $1 AND id = ANY(${pgTextArray("$2")})
         AND (imported = 0 OR id IN (SELECT joined FROM turn WHERE "user" = $1 AND joined IS NOT NULL))`,
      [this.id, JSON.stringify(turns)],
    );
    return new Set(rows.map((r) => r.id));
  }

  async playedIn(chat: string): Promise<boolean> {
    const r = await this.db.get<{ played: boolean }>(
      'SELECT EXISTS(SELECT 1 FROM turn WHERE "user" = ? AND chat = ? AND imported = 0) AS played',
      [this.id, chat],
    );
    return pgBool(r?.played);
  }

  async forgetImport(chat: string): Promise<{ removed: string[]; played: string[]; kept: KeptOwn[] }> {
    if (!(await this.chat(chat))) return { removed: [], played: [], kept: [] };
    const chats = [chat];
    for (let i = 0; i < chats.length; i++) {
      const branches = await this.db.all<{ chat: string }>(
        'SELECT DISTINCT chat FROM message_link WHERE "user" = ? AND source_chat = ?',
        [this.id, chats[i] ?? ""],
      );
      for (const b of branches) if (!chats.includes(b.chat)) chats.push(b.chat);
    }
    const played: string[] = [];
    for (const c of chats) {
      if (await this.playedOnTurns(c)) played.push(c);
    }
    if (played.length > 0) return { removed: [], played, kept: [] };
    const kept: KeptOwn[] = [];
    for (const c of chats) kept.push(...(await this.keptOwn(c)));
    await this.write(chats, async () => {
      for (const c of chats) await this.removeChat(c);
    });
    return { removed: chats, played: [], kept };
  }

  private async keptOwn(chat: string): Promise<KeptOwn[]> {
    const head = (await this.chatOrThrow(chat)).head;
    const run = head === null ? [] : await this.chainRows(head);
    const rows = await this.db.all<ChangeDb & { ended: number | null; depth: number | null }>(
      `SELECT c.*, e.ended, pn.depth
       FROM change c
       LEFT JOIN job e ON e."user" = c."user" AND e.id = c.job
       LEFT JOIN turn pt ON c.placed IS NOT NULL AND pt."user" = c."user" AND pt.id = c.placed
       LEFT JOIN path_node pn ON pn."user" = c."user" AND pn.key = pt.node
       WHERE c."user" = ?1 AND c.chat = ?2
       ORDER BY c.ord`,
      [this.id, chat],
    );
    const out: KeptOwn[] = [];
    for (const r of rows) {
      const at = Math.max(r.moment ?? 0, r.ended ?? r.created);
      const pending = r.job !== null && r.ended === null;
      const i = pending
        ? -1
        : r.depth !== null
          ? run.findIndex((s) => s.chat === chat && s.depth >= (r.depth ?? 0))
          : run.findIndex((s) => s.chat === chat && s.created > at);
      const t = i < 0 ? null : await this.turn(run[i]?.turn ?? "");
      const c = changeOf({ ...r, told: null });
      const opened = c.op === STORE_OPS.realityOpen ? await this.store.realityOf(this.id, r.id) : undefined;
      out.push({
        chat,
        lane: c.lane,
        op: c.op,
        value: c.value,
        by: c.by,
        handle: c.handle,
        standing: c.standing,
        precision: c.precision,
        source: c.source,
        cite: c.cite,
        job: c.job,
        applied: c.applied,
        reports: c.reports,
        told: r.told === null ? [] : (JSON.parse(r.told) as Report[]),
        created: r.created,
        at,
        ended: r.ended,
        before: t?.message ? { message: t.message, hash: t.hash, date: t.date } : null,
        reality: c.reality,
        ...(opened === undefined ? {} : { opened }),
      });
    }
    return out;
  }

  async restoreOwn(kept: readonly KeptOwn[]): Promise<{ placed: number; lost: KeptOwn[] }> {
    const lost: KeptOwn[] = [];
    const put: { k: KeptOwn; turn: string | null }[] = [];
    for (const k of kept) {
      const chatExists = (await this.chat(k.chat)) !== null;
      const turn = k.before === null
        ? null
        : (matchTurn(chatExists ? await this.swipes(k.chat, k.before.message) : [], { hash: k.before.hash ?? "", date: k.before.date }).turn?.id ?? undefined);
      if (!chatExists || turn === undefined) lost.push(k);
      else put.push({ k, turn });
    }
    if (put.length === 0) return { placed: 0, lost };
    const chatsSet = new Set<string>();
    for (const p of put) {
      for (const c of await this.withBranches(p.k.chat)) chatsSet.add(c);
    }
    const chats = [...chatsSet];
    const now = this.store.now();
    await this.write(chats, async () => {
      const ords = new Map<string, number>();
      for (const { k, turn } of put) {
        let ord = ords.get(k.chat);
        if (ord === undefined) {
          ord = ((await this.db.get<{ ord: number | null }>('SELECT max(ord) AS ord FROM change WHERE "user" = ? AND chat = ?', [this.id, k.chat]))?.ord ?? -1) + 1;
        }
        ords.set(k.chat, ord + 1);
        const pending = k.job !== null && k.ended === null;
        const cite = k.cite === null ? null : JSON.stringify(k.cite);
        const reports = k.reports.length === 0 ? null : JSON.stringify(k.reports);
        const told = k.told.length === 0 ? null : JSON.stringify(k.told);
        const inserted = await this.db.get<{ id: number }>(
          `INSERT INTO change ("user", turn, chat, ord, lane, op, value, by, handle, standing, precision, source, cite, job, applied, reports, told, created, placed, moment, reality)
           VALUES (?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           RETURNING id`,
          [this.id, k.chat, ord, k.lane, k.op, JSON.stringify(k.value), k.by, k.handle, k.standing, k.precision, normSource(k.source), cite, k.job, k.applied ? 1 : 0, reports, told, k.created, turn, pending ? null : now, realityColumn(k)],
        );
        const made = inserted!.id;
        if (k.opened !== undefined) await this.store.storeReality(this.id, made, k.opened);
        if (k.job !== null && k.ended !== null) {
          await this.db.run(
            'INSERT INTO job ("user", id, ended) VALUES (?, ?, ?) ON CONFLICT ("user", id) DO UPDATE SET ended = COALESCE(job.ended, excluded.ended)',
            [this.id, k.job, k.ended],
          );
        }
      }
    });
    for (const chat of chats) await this.dropSnapshots(chat);
    return { placed: put.length, lost };
  }

  // ------------------------------------------------------------ turns

  async turn(id: string): Promise<TurnRow | null> {
    const r = await this.db.get<TurnDb>('SELECT * FROM turn WHERE "user" = ? AND id = ?', [this.id, id]);
    return r ? turnOf(r) : null;
  }

  private async turnOrThrow(id: string): Promise<TurnRow> {
    const t = await this.turn(id);
    if (!t) throw new StoreInputError(`no turn ${id}`);
    return t;
  }

  private async turnToWrite(id: string): Promise<TurnRow> {
    await refuseJoined(this.db, this.id, id);
    return await this.turnOrThrow(id);
  }

  async extendPath(on: string | null, turn: string): Promise<string> {
    await this.turnToWrite(turn);
    let depth = 0;
    if (on !== null) {
      const before = await this.db.get<{ depth: number }>('SELECT depth FROM path_node WHERE "user" = ? AND key = ?', [this.id, on]);
      if (!before) throw new StoreInputError(`no path node ${on}`);
      depth = before.depth + 1;
    }
    const key = nodeKey(on, turn);
    await this.write(false, async () => {
      await this.db.run(
        'INSERT INTO path_node ("user", key, prev, turn, depth) VALUES (?, ?, ?, ?, ?) ON CONFLICT ("user", key) DO NOTHING',
        [this.id, key, on, turn, depth],
      );
    });
    return key;
  }

  async beginTurn(input: { chat: string; kind: string; id?: string; imported?: boolean; generation?: string | null; target?: string | null; on?: string | null; intent?: string | null }): Promise<TurnRow> {
    const chat = await this.chatOrThrow(input.chat);
    let on: string | null = chat.head;
    if (input.on !== undefined) on = input.on;
    else if (input.target) {
      const path = pathOf(chat.path);
      const at = path.findIndex((e) => e.message === input.target);
      if (at >= 0) on = path.slice(0, at).findLast((e) => e.node !== null)?.node ?? null;
    }
    const id = input.id ?? crypto.randomUUID();
    const base = on === null ? null : await this.db.get<{ turn: string; depth: number }>('SELECT turn, depth FROM path_node WHERE "user" = ? AND key = ?', [this.id, on]);
    if (on !== null && !base) throw new StoreInputError(`no path node ${on}`);
    const node = nodeKey(on, id);
    await this.write(false, async () => {
      await this.db.run(
        'INSERT INTO path_node ("user", key, prev, turn, depth) VALUES (?, ?, ?, ?, ?)',
        [this.id, node, on, id, base ? base.depth + 1 : 0],
      );
      await this.db.run(
        'INSERT INTO turn ("user", id, chat, parent, node, depth, kind, imported, generation, status, intent, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, \'open\', ?, ?)',
        [this.id, id, input.chat, base?.turn ?? null, node, base ? base.depth + 1 : 0, input.kind, input.imported === true ? 1 : 0, input.generation ?? null, input.intent ?? null, this.store.now()],
      );
    });
    return await this.turnOrThrow(id);
  }

  async tieTurn(id: string, input: { message: string; hash: string; date?: number | null; status?: "done" | "cut"; text?: string | null }): Promise<TurnRow> {
    const t = await this.turnToWrite(id);
    if (t.status === "dropped") throw new StoreInputError(`turn ${id} was dropped`);
    const keep = (t.depth + 1) % this.store.snapshotEvery === 0 ? await this.heldAt(t.node) : null;
    await this.write(false, async () => {
      await this.db.run(
        'UPDATE turn SET message = ?, hash = ?, swipe_date = ?, status = ?, edited = NULL WHERE "user" = ? AND id = ?',
        [input.message, input.hash, input.date ?? null, input.status ?? "done", this.id, id],
      );
      if (input.text !== undefined) {
        await this.db.run('UPDATE turn SET text = ? WHERE "user" = ? AND id = ?', [input.text, this.id, id]);
      }
      await this.joinPath(t, { message: input.message, user: false, turn: id, node: t.node, own: true, hash: input.hash, date: input.date ?? null });
    });
    if (keep) {
      const doc: SnapshotDoc = { state: keep.folded.state, notApplied: keep.folded.notApplied, rebased: keep.folded.rebased };
      this.store.hold(this.id, [[t.node, keep.upto, () => snapshotRows(doc), t.chat, await this.store.nodeMark(this.id, t.chat, t.node)]]);
    }
    return await this.turnOrThrow(id);
  }

  private async joinPath(t: TurnRow, entry: Omit<PathEntry, "hidden">): Promise<void> {
    const chat = await this.chatOrThrow(t.chat);
    const path = pathOf(chat.path);
    const prev = (await this.db.get<{ prev: string | null }>('SELECT prev FROM path_node WHERE "user" = ? AND key = ?', [this.id, t.node]))?.prev ?? null;
    const at = path.findIndex((e) => e.message === entry.message);
    if (at < 0) {
      if (prev !== chat.head) return;
      path.push({ ...entry, hidden: false });
    } else {
      const before = path.slice(0, at).findLast((e) => e.node !== null)?.node ?? null;
      const goesOn = path[at]?.turn === t.parent && path[at]?.node === prev;
      if ((before !== prev && !goesOn) || path.slice(at + 1).some((e) => e.turn !== null)) return;
      path[at] = { ...entry, hidden: path[at]?.hidden ?? false };
    }
    await this.db.run('UPDATE chat SET path = ?, head = ? WHERE "user" = ? AND id = ?', [JSON.stringify(path), t.node, this.id, t.chat]);
    await maintain(this.store, this.id, t.chat);
  }

  async dropTurn(id: string): Promise<TurnRow> {
    const t = await this.turnToWrite(id);
    if (t.status !== "open") throw new StoreInputError(`turn ${id} is ${t.status}, not open`);
    await this.write(false, async () => {
      await this.db.run('UPDATE turn SET status = \'dropped\' WHERE "user" = ? AND id = ?', [this.id, id]);
    });
    return await this.turnOrThrow(id);
  }

  async updateTurn(id: string, input: { intent?: string | null; storyTime?: number | null; timings?: JsonValue | null; tokensIn?: number | null; tokensOut?: number | null }): Promise<TurnRow> {
    await this.turnToWrite(id);
    const sets: string[] = [];
    const values: (string | number | null)[] = [];
    const put = (column: string, value: string | number | null): void => {
      sets.push(`${column} = ?`);
      values.push(value);
    };
    if (input.intent !== undefined) put("intent", input.intent);
    if (input.storyTime !== undefined) put("story_time", input.storyTime);
    if (input.timings !== undefined) put("timings", input.timings === null ? null : JSON.stringify(input.timings));
    if (input.tokensIn !== undefined) put("tokens_in", input.tokensIn);
    if (input.tokensOut !== undefined) put("tokens_out", input.tokensOut);
    if (sets.length > 0) {
      await this.write(false, async () => {
        await this.db.run(`UPDATE turn SET ${sets.join(", ")} WHERE "user" = ? AND id = ?`, [...values, this.id, id]);
      });
    }
    return await this.turnOrThrow(id);
  }

  private async sources(
    chat: string,
    messages: readonly string[],
    stopped?: { chat: string; message: string; hops: number }[],
  ): Promise<Map<string, { chat: string; message: string }[]>> {
    const out = new Map<string, { chat: string; message: string }[]>(messages.map((m) => [m, [{ chat, message: m }]]));
    let frontier: [string, string, string][] = messages.map((m) => [m, chat, m]);
    const linked = async (from: readonly [string, string, string][]) => {
      if (from.length === 0) return [];
      return await this.db.all<{ shown: string; source_chat: string; source_message: string }>(
        `SELECT j.val ->> 0 AS shown, l.source_chat, l.source_message
         FROM jsonb_array_elements(($2::text)::jsonb) AS j(val)
         JOIN message_link l ON l."user" = $1 AND l.chat = (j.val ->> 1) AND l.message = (j.val ->> 2)`,
        [this.id, JSON.stringify(from)],
      );
    };
    const hops = this.store.branchHops;
    for (let hop = 0; frontier.length > 0 && hop < hops; hop++) {
      const links = await linked(frontier);
      frontier = links.map((l) => [l.shown, l.source_chat, l.source_message]);
      for (const l of links) out.get(l.shown)?.push({ chat: l.source_chat, message: l.source_message });
    }
    if (frontier.length === 0) return out;
    const beyond = new Set((await linked(frontier)).map((l) => l.shown));
    const seen = new Set<string>();
    for (const [shown, at, message] of frontier) {
      if (!beyond.has(shown) || seen.has(`${at}\u0000${message}`)) continue;
      seen.add(`${at}\u0000${message}`);
      stopped?.push({ chat: at, message, hops });
      this.store.log?.("A chat's branch links were followed as far as store.maxBranchHops says; the turns beyond are not found.", { user: this.id, chat, stoppedAtChat: at, stoppedAtMessage: message, hops });
    }
    return out;
  }

  async tiedTo(
    chat: string,
    messages: readonly string[],
    stopped?: { chat: string; message: string; hops: number }[],
  ): Promise<Map<string, TurnRow[]>> {
    if (messages.length === 0) return new Map();
    const pairs = await this.sources(chat, messages, stopped);
    const flat = [...pairs.entries()].flatMap(([shown, list]) => list.map((p) => [shown, p.chat, p.message] as const));
    if (flat.length === 0) return new Map();
    const rows = await this.db.all<TurnDb & { shown: string }>(
      `SELECT j.val ->> 0 AS shown, t.*
       FROM jsonb_array_elements(($2::text)::jsonb) AS j(val)
       JOIN turn t ON t."user" = $1 AND t.chat = (j.val ->> 1) AND t.message = (j.val ->> 2)`,
      [this.id, JSON.stringify(flat)],
    );
    const out = new Map<string, TurnRow[]>();
    for (const r of rows) out.set(r.shown, [...(out.get(r.shown) ?? []), turnOf(r)]);
    return out;
  }

  async swipes(chat: string, message: string): Promise<TurnRow[]> {
    const map = await this.tiedTo(chat, [message]);
    return (map.get(message) ?? []).filter((t) => t.status === "done" || t.status === "cut").sort((a, b) => a.created - b.created);
  }

  // ------------------------------------------------------------ the path

  async path(chat: string): Promise<PathEntry[]> {
    return pathOf((await this.chatRead(chat)).path);
  }

  async pathStamp(chat: string): Promise<number> {
    return this.store.comparedPath(this.id, chat, (await this.chatRead(chat)).path).stamp;
  }

  async line(chat: string): Promise<LineTurn[]> {
    const path = await this.path(chat);
    const keys = path.flatMap((e) => (e.node === null ? [] : [e.node]));
    const rows = keys.length === 0
      ? []
      : await this.db.all<{ key: string; prev: string | null; turn: string }>(
          `SELECT key, prev, turn FROM path_node WHERE "user" = $1 AND key = ANY(${pgTextArray("$2")})`,
          [this.id, JSON.stringify(keys)],
        );
    const nodes = new Map(rows.map((row) => [row.key, row]));
    const out: LineTurn[] = [];
    let before: string | null = null;
    for (let at = 0; at < path.length; at++) {
      const e = path[at]!;
      if (e.turn === null || e.node === null) continue;
      const between: string[] = [];
      let key = nodes.get(e.node)?.prev ?? null;
      while (key !== null && key !== before && between.length < path.length) {
        let row = nodes.get(key);
        if (!row) {
          const fetched = await this.db.get<{ prev: string | null; turn: string }>(
            'SELECT prev, turn FROM path_node WHERE "user" = ? AND key = ?',
            [this.id, key],
          );
          if (!fetched) break;
          row = { key, ...fetched };
          nodes.set(key, row);
        }
        between.push(row.turn);
        key = row.prev;
      }
      if (key === before) for (const turn of between.reverse()) out.push({ turn, at });
      out.push({ turn: e.turn, at });
      before = e.node;
    }
    return out;
  }

  async sync(
    chat: string,
    shown: readonly ShownMessage[],
    heardUpTo?: number,
    swipesOf?: (message: string) => readonly { hash: string; date?: number | null }[] | null,
    options: { keep?: boolean } = {},
  ): Promise<PathReport> {
    const row = await this.chatOrThrow(chat);
    const before = pathOf(row.path);
    const was = new Map(before.map((e) => [e.message, e]));
    const date = (m: ShownMessage): number | null => m.date ?? null;
    const again = new Set(
      shown
        .filter((m) => {
          const old = was.get(m.id);
          return !m.user && (!old || old.turn === null || old.hash !== m.hash || old.date !== date(m));
        })
        .map((m) => m.id),
    );
    const branchStopped: NonNullable<PathReport["branchStopped"]> = [];
    const tied = await this.tiedTo(chat, [...again], branchStopped);
    const edited: PathReport["edited"] = [];
    const flags: [string, string | null][] = [];
    const after: PathEntry[] = [];
    for (const m of shown) {
      if (m.user) {
        after.push({ message: m.id, user: true, turn: null, node: null, own: null, hash: m.hash, date: date(m), hidden: m.hidden === true });
        continue;
      }
      let turn: string | null = was.get(m.id)?.turn ?? null;
      if (again.has(m.id)) {
        const match = matchTurn(tied.get(m.id) ?? [], m, turn, swipesOf === undefined ? undefined : () => swipesOf(m.id));
        turn = match.turn?.id ?? null;
        if (match.turn && match.edited && match.turn.edited !== m.hash) {
          edited.push({ turn: match.turn.id, message: m.id, saved: match.turn.hash ?? "", now: m.hash, ...(typeof match.turn.text === "string" ? { text: match.turn.text } : {}) });
          flags.push([match.turn.id, m.hash]);
        } else if (match.turn && !match.edited && match.turn.edited !== null) flags.push([match.turn.id, null]);
      }
      after.push({ message: m.id, user: false, turn, node: null, own: null, hash: m.hash, date: date(m), hidden: m.hidden === true });
    }
    const oldTurns = before.filter((e) => e.turn !== null);
    const showing = after.filter((e) => e.turn !== null);
    const held = showing.map((e): ShowingTurn => ({ turn: e.turn as string, message: e.message }));
    let kept = 0;
    while (kept < held.length && oldTurns[kept]?.turn === held[kept]?.turn && oldTurns[kept]?.node != null) kept++;
    const keptNodes = oldTurns.slice(0, kept).map((e) => e.node as string);
    const depthRows = keptNodes.length === 0
      ? []
      : await this.db.all<{ key: string; depth: number }>(
          `SELECT key, depth FROM path_node WHERE "user" = $1 AND key = ANY(${pgTextArray("$2")})`,
          [this.id, JSON.stringify(keptNodes)],
        );
    const depths = new Map(depthRows.map((r) => [r.key, r.depth]));
    let depth = 0;
    showing.slice(0, kept).forEach((e, i) => {
      const old = oldTurns[i] as PathEntry;
      e.node = old.node;
      e.own = old.own;
      depth = (depths.get(old.node as string) ?? depth) + 1;
    });
    const fresh = showing.slice(kept);
    const { keys, nodes } = chainOf(held.slice(kept), showing[kept - 1]?.node ?? null, depth, await this.goesOn(chat, held, kept));
    fresh.forEach((e, i) => {
      e.node = keys[i] ?? null;
    });
    const freshTurns = fresh.map((e) => e.turn as string);
    const ownRows = freshTurns.length === 0
      ? []
      : await this.db.all<{ id: string; node: string }>(
          `SELECT id, node FROM turn WHERE "user" = $1 AND id = ANY(${pgTextArray("$2")})`,
          [this.id, JSON.stringify(freshTurns)],
        );
    const ownNodes = new Map(ownRows.map((r) => [r.id, r.node]));
    for (const e of fresh) e.own = e.turn !== null && ownNodes.get(e.turn) === e.node;
    const head = showing.at(-1)?.node ?? null;
    const found = comparePaths(before, after);
    const branched = row.source_chat !== null && row.compared === null && after.length > 0 ? { from: row.source_chat, at: row.source_message } : null;
    const inserted: NonNullable<PathReport["inserted"]> = [];
    const hadTurn = new Set(oldTurns.map((e) => e.turn));
    let next: string | null = null;
    for (let i = after.length - 1; row.compared !== null && i >= 0; i--) {
      const e = after[i] as PathEntry;
      if (!was.has(e.message)) {
        if (next !== null) inserted.unshift({ message: e.message, before: next });
      } else if (e.turn !== null && hadTurn.has(e.turn)) next = e.turn;
    }
    return await this.write(false, async () => {
      for (const [turn, hash] of flags) {
        await this.db.run('UPDATE turn SET edited = ? WHERE "user" = ? AND id = ?', [hash, this.id, turn]);
      }
      for (const [key, p, turn, d] of nodes) {
        await this.db.run(
          'INSERT INTO path_node ("user", key, prev, turn, depth) VALUES (?, ?, ?, ?, ?) ON CONFLICT ("user", key) DO NOTHING',
          [this.id, key, p, turn, d],
        );
      }
      await this.db.run(
        'UPDATE chat SET path = ?, head = ?, heard = ?, compared = COALESCE(compared, ?) WHERE "user" = ? AND id = ?',
        [
          JSON.stringify(after),
          head,
          JSON.stringify(this.untaken(row, shown, after, heardUpTo ?? row.heard_count)),
          after.length > 0 ? this.store.now() : null,
          this.id,
          chat,
        ],
      );
      if (row.head === head && row.path !== JSON.stringify(after)) {
        await this.db.run('UPDATE store_proj_mark SET fingerprint = \'\' WHERE "user" = ? AND chat = ?', [this.id, chat]);
      }
      await maintain(this.store, this.id, chat);
      const notApplied = found.rebased ? (await this.headState(chat)).notApplied : [];
      const now: PathReport = {
        ...found,
        unplayed: await this.withReasons(chat, found.unplayed, after),
        edited,
        branched,
        notApplied,
        ...(branchStopped.length > 0 ? { branchStopped } : {}),
        ...(inserted.length > 0 ? { inserted } : {}),
      };
      const keptReport: KeptReport = row.kept === null ? {} : (JSON.parse(row.kept) as KeptReport);
      if (options.keep === true) {
        await this.db.run('UPDATE chat SET kept = ? WHERE "user" = ? AND id = ?', [JSON.stringify(mergeKept(keptReport, keptOf(now))), this.id, chat]);
        return now;
      }
      if (row.kept === null) return now;
      await this.db.run('UPDATE chat SET kept = NULL WHERE "user" = ? AND id = ?', [this.id, chat]);
      return toldWith(now, keptReport);
    });
  }

  async setReason(chat: string, message: string, why: StretchWhy | null): Promise<void> {
    await this.chatOrThrow(chat);
    await this.write(false, async () => {
      if (why === null) {
        await this.db.run('DELETE FROM reply_reason WHERE "user" = ? AND chat = ? AND message = ?', [this.id, chat, message]);
      } else {
        await this.db.run(
          'INSERT INTO reply_reason ("user", chat, message, why) VALUES (?, ?, ?, ?) ON CONFLICT ("user", chat, message) DO UPDATE SET why = excluded.why',
          [this.id, chat, message, why],
        );
      }
    });
  }

  private async withReasons(chat: string, stretches: PathReport["unplayed"], after: readonly PathEntry[]): Promise<PathReport["unplayed"]> {
    if (stretches.length === 0) return stretches;
    const rows = await this.db.all<{ message: string; why: string }>('SELECT message, why FROM reply_reason WHERE "user" = ? AND chat = ?', [this.id, chat]);
    const kept = new Map(rows.map((r) => [r.message, r.why as StretchWhy]));
    if (kept.size === 0) return stretches;
    const replies = after.filter((e) => !e.user).map((e) => e.message);
    return stretches.map((s) => {
      const why = replies.slice(replies.indexOf(s.from), replies.indexOf(s.to) + 1).flatMap((message) => (kept.has(message) ? [{ message, why: kept.get(message) as StretchWhy }] : []));
      return why.length === 0 ? s : { ...s, why };
    });
  }

  async forgetEdits(chat: string): Promise<number> {
    const row = await this.chatOrThrow(chat);
    const rows = await this.db.all<{ id: string; hash: string | null }>(
      'SELECT id, hash FROM turn WHERE "user" = ? AND chat = ? AND edited IS NOT NULL',
      [this.id, chat],
    );
    const marked = new Map(rows.map((t) => [t.id, t.hash ?? ""]));
    if (marked.size === 0) return 0;
    const path = pathOf(row.path).map((e) => (e.turn !== null && marked.has(e.turn) ? { ...e, hash: marked.get(e.turn) as string } : e));
    await this.write(false, async () => {
      await this.db.run('UPDATE turn SET edited = NULL WHERE "user" = ? AND chat = ? AND edited IS NOT NULL', [this.id, chat]);
      await this.db.run('UPDATE chat SET path = ? WHERE "user" = ? AND id = ?', [JSON.stringify(path), this.id, chat]);
    });
    return marked.size;
  }

  private untaken(row: ChatDb, shown: readonly ShownMessage[], after: readonly PathEntry[], upto: number): Heard {
    const heard = JSON.parse(row.heard) as Heard;
    const marks = new Map(shown.map((m) => [m.id, m.hidden]));
    const showing = new Map(after.map((e) => [e.message, e]));
    const out: Heard = {};
    for (const [message, entry] of Object.entries(heard)) {
      const at = entry.at ?? 0;
      const now = showing.get(message);
      if (at > upto) out[message] = entry;
      else if (now !== undefined) {
        const hidden = entry.hidden === true && marks.get(message) === undefined ? true : undefined;
        hear(out, message, hidden, Object.fromEntries(Object.entries(entry.edits ?? {}).filter(([turn, hash]) => !(now.turn === turn && now.hash === hash))), at);
      }
    }
    return out;
  }

  async heardCount(chat: string): Promise<number> {
    return (await this.chatDb(chat))?.heard_count ?? 0;
  }

  async editsHeard(chat: string): Promise<boolean> {
    const row = await this.chatDb(chat);
    if (row === null) return false;
    return Object.values(JSON.parse(row.heard) as Heard).some((entry) => entry.edits !== undefined && Object.keys(entry.edits).length > 0);
  }

  async markHidden(chat: string, message: string, hidden: boolean): Promise<boolean> {
    return await this.write(false, async () => {
      const row = await this.chatDb(chat);
      if (row === null) return false;
      const heard = JSON.parse(row.heard) as Heard;
      const count = row.heard_count + 1;
      const compared = this.store.comparedPath(this.id, chat, row.path).byMessage.get(message)?.hidden ?? false;
      hear(heard, message, hidden === compared ? undefined : hidden, heard[message]?.edits, count);
      await this.db.run('UPDATE chat SET heard = ?, heard_count = ? WHERE "user" = ? AND id = ?', [JSON.stringify(heard), count, this.id, chat]);
      return true;
    });
  }

  async heardEdit(chat: string, message: string, date: number | null, hash: string): Promise<string | null> {
    return await this.write(false, async () => {
      const row = await this.chatDb(chat);
      if (row === null) return null;
      const last = this.store.comparedPath(this.id, chat, row.path).byMessage.get(message)?.turn ?? null;
      const match = matchTurn((await this.tiedTo(chat, [message])).get(message) ?? [], { hash, date }, last);
      if (match.turn === null) return null;
      const heard = JSON.parse(row.heard) as Heard;
      const edits = { ...heard[message]?.edits };
      if (match.edited) edits[match.turn.id] = hash;
      else if (edits[match.turn.id] !== undefined) delete edits[match.turn.id];
      else return null;
      const count = row.heard_count + 1;
      hear(heard, message, heard[message]?.hidden, edits, count);
      await this.db.run('UPDATE chat SET heard = ?, heard_count = ? WHERE "user" = ? AND id = ?', [JSON.stringify(heard), count, this.id, chat]);
      return match.edited ? match.turn.id : null;
    });
  }

  async heardDeleted(chat: string, message: string): Promise<void> {
    await this.write(false, async () => {
      const row = await this.chatDb(chat);
      if (row === null) return;
      const heard = JSON.parse(row.heard) as Heard;
      if (heard[message] === undefined) return;
      delete heard[message];
      await this.db.run('UPDATE chat SET heard = ? WHERE "user" = ? AND id = ?', [JSON.stringify(heard), this.id, chat]);
    });
  }

  private async goesOn(chat: string, held: readonly ShowingTurn[], from: number): Promise<Map<string, string>> {
    const run = held.slice(from);
    if (run.length === 0) return new Map();
    const rows = await this.db.all<{ id: string; parent: string | null }>(
      `SELECT id, parent FROM turn WHERE "user" = $1 AND id = ANY(${pgTextArray("$2")})`,
      [this.id, JSON.stringify(run.map((h) => h.turn))],
    );
    const parents = new Map(rows.map((r) => [r.id, r.parent]));
    const asked = run.flatMap((h, i) => {
      const parent = parents.get(h.turn) ?? null;
      return parent !== null && parent !== (held[from + i - 1]?.turn ?? null) ? [{ ...h, parent }] : [];
    });
    if (asked.length === 0) return new Map();
    const atMessage = await this.tiedTo(chat, asked.map((a) => a.message));
    return new Map(asked.flatMap((a) => ((atMessage.get(a.message) ?? []).some((t) => t.id === a.parent) ? [[a.turn, a.parent] as const] : [])));
  }

  // ------------------------------------------------------------ changes

  async changes(turn: string): Promise<ChangeRow[]> {
    const rows = await this.db.all<ChangeDb>('SELECT * FROM change WHERE "user" = ? AND turn = ? ORDER BY ord', [this.id, turn]);
    return rows.map(changeOf);
  }

  async ownChanges(turns: readonly string[], naming: readonly string[] | null = null): Promise<Map<string, ChangeRow[]>> {
    const words = naming?.map((w) => JSON.stringify(w).slice(1, -1));
    const out = new Map<string, ChangeRow[]>();
    if (turns.length === 0 || words?.length === 0) return out;
    const rows = await this.db.all<ChangeDb>(
      `SELECT c.* FROM change c
       WHERE c."user" = $1 AND c.turn = ANY(${pgTextArray("$2")}) AND c.job IS NULL
         AND ($3::text = 'null' OR EXISTS (
           SELECT 1 FROM jsonb_array_elements_text(CASE WHEN $3::text = 'null' THEN '[]'::jsonb ELSE ($3::text)::jsonb END) AS w(val)
           WHERE strpos(c.value, w.val) > 0
         ))
       ORDER BY c.turn, c.ord`,
      [this.id, JSON.stringify(turns), JSON.stringify(words ?? null)],
    );
    for (const row of rows) {
      const c = changeOf(row);
      const list = out.get(row.turn);
      if (list === undefined) out.set(row.turn, [c]);
      else list.push(c);
    }
    return out;
  }

  async anyPlaced(chat: string): Promise<boolean> {
    if (await this.ownerIn(chat)) return true;
    const r = await this.db.get<{ any: boolean }>(
      'SELECT EXISTS(SELECT 1 FROM change c JOIN job e ON e."user" = c."user" AND e.id = c.job AND e.ended IS NOT NULL WHERE c."user" = ?1 AND c.job IS NOT NULL) AS any',
      [this.id],
    );
    return pgBool(r?.any);
  }

  async newestWith(turns: readonly string[], lane: Lane): Promise<string | null> {
    if (turns.length === 0) return null;
    const row = await this.db.get<{ turn: string }>(
      `SELECT j.val AS turn
       FROM jsonb_array_elements_text(($2::text)::jsonb) WITH ORDINALITY AS j(val, ord)
       WHERE EXISTS (SELECT 1 FROM change c WHERE c."user" = $1 AND c.turn = j.val AND c.lane = $3 AND c.applied = 1)
       ORDER BY j.ord DESC LIMIT 1`,
      [this.id, JSON.stringify(turns), lane],
    );
    return row?.turn ?? null;
  }

  async addChanges(turnId: string, given: readonly ChangeInput[], refused?: ReadonlyMap<number, Report>): Promise<{ changes: ChangeRow[]; state: StoreState }> {
    return await this.addTo(turnId, given, refused, null);
  }

  private async addTo(
    turnId: string,
    given: readonly ChangeInput[],
    refused: ReadonlyMap<number, Report> | undefined,
    folded: { folded: Folded; upto: number } | null,
  ): Promise<{ changes: ChangeRow[]; state: StoreState }> {
    const turn = await this.turnToWrite(turnId);
    if (turn.status === "dropped") throw new StoreInputError(`turn ${turnId} was dropped`);
    given.forEach((c, i) => checkChange(c, i, this.store.env.areas));
    const jobs = [...new Set(given.flatMap((c) => (c.job ? [c.job] : [])))];
    for (const j of jobs) {
      const done = await this.db.get<{ id: string }>('SELECT id FROM job WHERE "user" = ? AND id = ? AND ended IS NOT NULL', [this.id, j]);
      if (done) throw new StoreInputError(`job ${j} has ended: it records nothing more`);
    }
    const inside = folded ?? (await this.foldNode(turn.node));
    const own = jobs.length === 1 && given.every((c) => c.job === jobs[0]) ? (jobs[0] ?? null) : null;
    const baseState = own === null ? inside.folded.state : (await this.stateFor(turnId, own)).state;
    const state = draft(baseState);
    const { inputs, slices } = await this.inRealities(given, state, turn.node);
    const context = await this.store.prepareFoldContext(this.id, state, inputs);
    const existing = await this.changes(turnId);
    const fell = new Set(existing.filter((c) => !c.applied).flatMap((c) => (isRecord(c.value) && typeof c.value.group === "string" ? [c.value.group] : [])));
    const stand = inputs.flatMap((_, i) => (refused?.has(i) === true ? [] : [i]));
    const items: Item[] = stand.map((i) => {
      const c = inputs[i] as ChangeInput;
      return { op: c.op, value: structuredClone(c.value), turn: turnId, n: turn.depth + 1, by: c.by ?? null, cite: c.cite ?? null, precision: c.precision ?? null, standing: c.standing ?? null, source: normSource(c.source), reality: c.reality ?? null, ...(slices.has(i) ? { slice: slices.get(i) ?? null } : {}) };
    });
    const done = applyChecked(context.env, state, items, fell);
    await this.store.flushFailures(this.id);
    const landed = new Map(stand.map((i, k) => [i, done[k]] as const));
    const outcomes: Outcome[] = inputs.map((_, i) => (refused?.has(i) === true ? { applied: false, reports: [refused.get(i) as Report] } : (landed.get(i) ?? { applied: false, reports: [] })));
    const now = this.store.now();
    let ord = (existing.at(-1)?.ord ?? -1) + 1;
    const allJob = given.length > 0 && given.every((c) => Boolean(c.job));
    const through = await this.foldsThrough(turn);
    const nodes = await this.nodesThrough(turnId);
    const ids = await this.write(through, async () => {
      const made: number[] = [];
      for (let i = 0; i < inputs.length; i++) {
        const c = inputs[i]!;
        const o = outcomes[i] ?? { applied: false, reports: [] };
        const cite = c.cite === undefined || c.cite === null ? null : JSON.stringify(c.cite);
        const inserted = await this.db.get<{ id: number }>(
          `INSERT INTO change ("user", turn, ord, lane, op, value, by, handle, standing, precision, source, cite, job, applied, reports, told, created, reality)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           RETURNING id`,
          [this.id, turnId, ord++, c.lane, c.op, JSON.stringify(c.value), c.by ?? null, c.handle ?? null, c.standing ?? null, c.precision ?? null, normSource(c.source), cite, c.job ?? null, o.applied ? 1 : 0, o.reports.length > 0 ? JSON.stringify(o.reports) : null, toldOf(c), now, realityColumn(c)],
        );
        made.push(inserted!.id);
      }
      await this.keepRealities(slices, outcomes, made, inputs);
      await this.dropSnapshotsThrough(turnId);
      return made;
    }, nodes);
    items.forEach((item, k) => bindHoldingChange(item, ids[stand[k]!]!));
    if (jobs.length === 0) {
      this.store.keep(this.cacheKey(turn.node), { ...inside.folded, state }, Math.max(inside.upto, ...ids), this.id, turn.chat, await this.store.nodeMark(this.id, turn.chat, turn.node));
    } else if (allJob) {
      this.store.keep(this.cacheKey(turn.node), inside.folded, inside.upto, this.id, turn.chat, await this.store.nodeMark(this.id, turn.chat, turn.node));
    }
    const rows = ids.length === 0
      ? []
      : (await this.db.all<ChangeDb>(
          `SELECT * FROM change WHERE "user" = $1 AND id = ANY(${pgBigintArray("$2")}) ORDER BY ord`,
          [this.id, JSON.stringify(ids)],
        )).map(changeOf);
    return { changes: rows, state };
  }

  async addEarlier(turnId: string, inputs: readonly ChangeInput[]): Promise<{ changes: ChangeRow[]; landed: EarlierLanded[] }> {
    const turn = await this.turnToWrite(turnId);
    const stretches = new Map<string, PathEntry[]>();
    for (const chat of await this.throughTurn(turn)) {
      const path = pathOf((await this.chatOrThrow(chat)).path);
      const at = path.findIndex((e) => e.turn === turnId);
      const after = at < 0 ? [] : path.slice(at + 1).filter((e) => e.turn !== null);
      if (after.length > 0) stretches.set(chat, after);
    }
    const heads = new Map<string, Folded>();
    const had = new Map<string, Set<number>>();
    for (const chat of stretches.keys()) {
      const head = await this.headState(chat);
      heads.set(chat, head);
      had.set(chat, new Set(head.notApplied.map((n) => n.change)));
    }
    const env = this.store.envOf(this.id);
    const unit = (c: ChangeInput, i: number): string => (isRecord(c.value) && typeof c.value.group === "string" ? `g:${c.value.group}` : `c:${i}`);
    const later = new Map<string, number | Report>();
    const inside = await this.foldNode(turn.node);
    const scene = sceneOf(inside.folded.state);
    inputs.forEach((c, i) => {
      for (const head of heads.values()) {
        const at = laterWrite(env, head.state, { id: i, op: c.op, lane: c.lane, value: c.value, by: c.by ?? null, applied: true, turn: turnId, from: turn.depth + 1, reality: c.reality ?? scene });
        const prior = later.get(unit(c, i));
        if (at !== null && (typeof prior !== "number" || (typeof at === "number" && at > prior))) later.set(unit(c, i), at);
      }
    });
    const refused = new Map<number, Report>();
    inputs.forEach((c, i) => {
      const at = later.get(unit(c, i));
      if (at !== undefined) refused.set(i, typeof at === "number" ? { code: "later_value", values: { turn: at } } : at);
    });
    const added = await this.addTo(turnId, inputs, refused, inside);
    const landed: EarlierLanded[] = [];
    for (const [chat, after] of stretches) {
      const notApplied = (await this.headState(chat)).notApplied.filter((n) => !(had.get(chat)?.has(n.change) ?? false));
      const rebased = { from: (after[0] as PathEntry).message, to: (after.at(-1) as PathEntry).message, turns: after.map((e) => e.turn as string) };
      const kept = (await this.chatDb(chat))?.kept;
      await this.write(false, async () => {
        await this.db.run(
          'UPDATE chat SET kept = ? WHERE "user" = ? AND id = ?',
          [JSON.stringify(mergeKept(kept === null || kept === undefined ? {} : (JSON.parse(kept) as KeptReport), { rebased, notApplied })), this.id, chat],
        );
      });
      landed.push({ chat, rebased, notApplied });
    }
    return { changes: added.changes, landed };
  }

  writeTarget(at: { chat: string; turn?: string | null; job?: string | null }): WriteTarget {
    const job = at.job ?? undefined;
    if (at.turn !== undefined && at.turn !== null && at.turn !== "") return job === undefined ? { kind: "turn", turn: at.turn } : { kind: "turn", turn: at.turn, job };
    return job === undefined ? { kind: "owner", chat: at.chat } : { kind: "owner", chat: at.chat, job };
  }

  async record(target: WriteTarget, inputs: readonly ChangeInput[]): Promise<{ changes: ChangeRow[]; state: StoreState }> {
    if (target.kind === "turn") {
      return await this.addChanges(target.turn, target.job === undefined ? inputs : inputs.map((c) => ({ ...c, job: target.job })));
    }
    return await this.addOwnerChanges(target.chat, inputs, target.job ?? null);
  }

  async addOwnerChanges(chat: string, given: readonly ChangeInput[], job: string | null = null): Promise<{ changes: ChangeRow[]; state: StoreState }> {
    const { inputs, items, outcomes, slices, state } = await this.checkOwner(chat, given, job);
    const ids = await this.appendOwner(chat, inputs, outcomes, job, slices);
    items.forEach((item, i) => bindHoldingChange(item, ids[i]!));
    const rows = ids.length === 0
      ? []
      : (await this.db.all<ChangeDb>(
          `SELECT * FROM change WHERE "user" = $1 AND id = ANY(${pgBigintArray("$2")}) ORDER BY ord`,
          [this.id, JSON.stringify(ids)],
        )).map(changeOf);
    return { changes: rows, state };
  }

  private async checkOwner(chat: string, given: readonly ChangeInput[], job: string | null) {
    const row = await this.chatOrThrow(chat);
    given.forEach((c, i) => checkChange(c, i, this.store.env.areas));
    if (job !== null && (await this.db.get<{ id: string }>('SELECT id FROM job WHERE "user" = ? AND id = ? AND ended IS NOT NULL', [this.id, job])) !== null) {
      throw new StoreInputError(`job ${job} has ended: it records nothing more`);
    }
    const base = await this.headState(chat);
    const n = row.head === null ? 1 : ((await this.db.get<{ depth: number }>('SELECT depth FROM path_node WHERE "user" = ? AND key = ?', [this.id, row.head]))?.depth ?? -1) + 2;
    const state = draft(base.state);
    if (job !== null) {
      const mine = (await this.db.all<ChangeDb>(
        'SELECT * FROM change WHERE "user" = ? AND chat = ? AND job = ? AND applied = 1 ORDER BY ord',
        [this.id, chat, job],
      )).map(changeOf);
      const context = await this.store.prepareFoldContext(this.id, state, mine);
      applyChecked(context.env, state, mine.map((c): Item => ({ op: c.op, value: c.value, turn: "", n, by: c.by, cite: c.cite, change: c.id, precision: c.precision, standing: c.standing, source: c.source, reality: c.reality })), new Set());
    }
    const { inputs, slices } = await this.inRealities(given, state, row.head);
    const context = await this.store.prepareFoldContext(this.id, state, inputs);
    const items: Item[] = inputs.map((c, i) => ({ op: c.op, value: structuredClone(c.value), turn: "", n, by: c.by ?? null, cite: c.cite ?? null, precision: c.precision ?? null, standing: c.standing ?? null, source: normSource(c.source), reality: c.reality ?? null, ...(slices.has(i) ? { slice: slices.get(i) ?? null } : {}) }));
    const outcomes = applyChecked(context.env, state, items, new Set());
    await this.store.flushFailures(this.id);
    return { inputs, items, outcomes, slices, state };
  }

  private async appendOwner(chat: string, inputs: readonly ChangeInput[], outcomes: readonly Outcome[], job: string | null, slices: Map<number, RealityState | null>): Promise<number[]> {
    const now = this.store.now();
    const later = await this.begunOrMadeFrom(now);
    const chats = later ? await this.withBranches(chat) : [chat];
    return await this.write(chats, async () => {
      let ord = ((await this.db.get<{ ord: number | null }>('SELECT max(ord) AS ord FROM change WHERE "user" = ? AND chat = ?', [this.id, chat]))?.ord ?? -1) + 1;
      const made: number[] = [];
      for (let i = 0; i < inputs.length; i++) {
        const c = inputs[i]!;
        const o = outcomes[i] ?? { applied: false, reports: [] };
        const cite = c.cite === undefined || c.cite === null ? null : JSON.stringify(c.cite);
        const inserted = await this.db.get<{ id: number }>(
          `INSERT INTO change ("user", turn, chat, ord, lane, op, value, by, handle, standing, precision, source, cite, job, applied, reports, told, created, reality)
           VALUES (?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           RETURNING id`,
          [this.id, chat, ord++, c.lane, c.op, JSON.stringify(c.value), c.by ?? null, c.handle ?? null, c.standing ?? null, c.precision ?? null, normSource(c.source), cite, job, o.applied ? 1 : 0, o.reports.length > 0 ? JSON.stringify(o.reports) : null, toldOf(c), now, realityColumn(c)],
        );
        made.push(inserted!.id);
      }
      await this.keepRealities(slices, outcomes, made, inputs);
      if (later) await this.dropKept(await this.nodesDown('SELECT id FROM turn WHERE "user" = ?1 AND created >= ?2', now), "cache");
      return made;
    }, later ? undefined : new Set<string>());
  }

  private async inRealities(given: readonly ChangeInput[], state: StoreState, node: string | null): Promise<{ inputs: ChangeInput[]; slices: Map<number, RealityState | null> }> {
    const scene = sceneOf(state);
    const slices = new Map<number, RealityState | null>();
    let next: number | null = null;
    const inputs: ChangeInput[] = [];
    for (let i = 0; i < given.length; i++) {
      const c = given[i]!;
      const stamped: ChangeInput = { ...c, reality: c.reality ?? scene };
      if (c.op !== STORE_OPS.realityOpen || !isRecord(c.value)) {
        inputs.push(stamped);
        continue;
      }
      next ??= (await this.lastRealityNumber()) + 1;
      const id = `r${next++}`;
      const from = c.value.from;
      if (isRecord(from)) {
        const turn = String(from.turn);
        const at = node === null ? undefined : (await this.chainRows(node)).find((r) => r.turn === turn);
        if (at === undefined) throw new StoreInputError(`change ${i}: turn ${turn} is not on the line this change is recorded on`);
        const there = inReality((await this.foldNode(at.key)).folded.state, String(from.reality));
        slices.set(i, there === undefined ? null : { ...sliceOf(there), reality: there.reality ?? firstMeta(there, this.store.env.worlds) });
      }
      inputs.push({ ...stamped, value: { ...c.value, id } });
    }
    return { inputs, slices };
  }

  private async lastRealityNumber(): Promise<number> {
    const rows = await this.db.all<{ id: string | null }>(
      'SELECT rpe_json_text(value, \'id\') AS id FROM change WHERE "user" = ? AND op = ?',
      [this.id, STORE_OPS.realityOpen],
    );
    return rows.reduce((most, r) => Math.max(most, Number(/^r(\d+)$/.exec(r.id ?? "")?.[1] ?? 0)), 1);
  }

  private async keepRealities(slices: ReadonlyMap<number, RealityState | null>, outcomes: readonly Outcome[], ids: readonly number[], inputs: readonly ChangeInput[]): Promise<void> {
    for (const [i, slice] of slices) {
      const id = ids[i];
      if (slice !== null && id !== undefined && outcomes[i]?.applied === true) {
        await this.store.storeReality(this.id, id, slice);
        const input = inputs[i];
        if (input && isRecord(input.value) && typeof input.value.id === "string") {
          this.store.setLoadedTook(this.id, input.value.id, new Set(Object.keys(slice.world.entities)));
        }
      }
    }
  }

  async dropSnapshots(chat: string): Promise<number> {
    await this.chatOrThrow(chat);
    return await this.write(false, async () => await this.dropKept(await this.nodesDown('SELECT id FROM turn WHERE "user" = ?1 AND chat = ?2', chat), "cache"));
  }

  async dropStaged(turnId: string, handle?: string): Promise<number> {
    const turn = await this.turnToWrite(turnId);
    if (turn.status !== "open") throw new StoreInputError(`turn ${turnId} is ${turn.status}: only an open turn's staged changes can be taken back`);
    const through = await this.foldsThrough(turn);
    const nodes = await this.nodesThrough(turnId);
    return await this.write(through, async () => {
      const r = handle === undefined
        ? await this.db.run('DELETE FROM change WHERE "user" = ? AND turn = ?', [this.id, turnId])
        : await this.db.run('DELETE FROM change WHERE "user" = ? AND turn = ? AND handle = ?', [this.id, turnId, handle]);
      await this.store.dropRealities(this.id);
      await this.dropSnapshotsThrough(turnId);
      await this.reland(turn);
      return r.changes;
    }, nodes);
  }

  async reviseTurn(turnId: string): Promise<TurnRow> {
    const t = await this.turnToWrite(turnId);
    const message = t.message;
    if (t.status === "open" || t.status === "dropped" || message === null) {
      throw new StoreInputError(`turn ${turnId} is ${t.status}: only a turn tied to a reply is revised`);
    }
    const running = await this.db.get<{ id: string }>(
      `SELECT e.id FROM job e
       WHERE e."user" = ?1 AND e.ended IS NULL AND e.state IN ('queued', 'held', 'running', 'asking')
         AND (e.turn = ?2 OR e.turn IN (SELECT id FROM turn WHERE "user" = ?1 AND joined = ?2) OR e.id IN (SELECT job FROM change WHERE "user" = ?1 AND turn = ?2 AND job IS NOT NULL))
       ORDER BY e.id LIMIT 1`,
      [this.id, turnId],
    );
    if (running !== null) throw new StoreInputError(`turn ${turnId} has a job that has not ended, ${running.id}: it is revised once the job ends or is cancelled`);
    const copied = await this.changes(turnId);
    return await this.store.withTx(async () => {
      const rev = await this.beginTurn({ chat: t.chat, kind: REVISE_TURN, target: message });
      const outcomes = await this.landing(rev, [], copied);
      const through = await this.foldsThrough(rev);
      const nodes = await this.nodesThrough(rev.id);
      await this.write(through, async () => {
        const now = this.store.now();
        for (let i = 0; i < copied.length; i++) {
          const c = copied[i]!;
          const o = outcomes[i] ?? { applied: false, reports: [] };
          const inserted = await this.db.get<{ id: number }>(
            `INSERT INTO change ("user", turn, chat, ord, lane, op, value, by, handle, standing, precision, source, cite, job, applied, reports, told, created, reality)
             SELECT "user", ?1, chat, ?2, lane, op, value, by, handle, standing, precision, source, cite, job, ?3, ?4, told, ?5, reality
             FROM change WHERE "user" = ?6 AND id = ?7
             RETURNING id`,
            [rev.id, i, o.applied ? 1 : 0, o.reports.length > 0 ? JSON.stringify(o.reports) : null, now, this.id, c.id],
          );
          const made = inserted!.id;
          if (c.op === STORE_OPS.realityOpen) await this.store.copyRealitySnapshot(this.id, c.id, made, now);
        }
        await this.dropSnapshotsThrough(rev.id);
      }, nodes);
      return await this.turnOrThrow(rev.id);
    }, { lockKey: `rpe:user:${this.id}` });
  }

  async carryPlayChanges(fromTurnId: string, toTurnId: string, maxOrd: number): Promise<ChangeRow[]> {
    await this.turnOrThrow(fromTurnId);
    const to = await this.turnToWrite(toTurnId);
    if (to.status !== "open") throw new StoreInputError(`turn ${toTurnId} is ${to.status}, not open`);
    const existing = await this.changes(toTurnId);
    const source = (await this.changes(fromTurnId)).filter((c) => c.job === null && c.ord <= maxOrd);
    if (source.length === 0) return [];
    const rewrite = (c: ChangeRow): ChangeRow => {
      if (c.op === "cast.write" && isRecord(c.value) && c.value.part === "perception" && isRecord(c.value.value) && c.value.value.of === fromTurnId) {
        return { ...c, value: { ...c.value, value: { ...c.value.value, of: toTurnId } } };
      }
      return c;
    };
    const copied = source.map(rewrite);
    const outcomes = await this.landing(to, existing, copied);
    const baseOrd = (existing.at(-1)?.ord ?? -1) + 1;
    const through = await this.foldsThrough(to);
    const nodes = await this.nodesThrough(to.id);
    const madeIds = await this.write(through, async () => {
      const now = this.store.now();
      const ids: number[] = [];
      for (let i = 0; i < copied.length; i++) {
        const c = copied[i]!;
        const o = outcomes[i] ?? { applied: false, reports: [] };
        const inserted = await this.db.get<{ id: number }>(
          `INSERT INTO change ("user", turn, chat, ord, lane, op, value, by, handle, standing, precision, source, cite, job, applied, reports, told, created, reality)
           SELECT "user", ?1, chat, ?2, lane, op, ?3, by, handle, standing, precision, source, cite, NULL, ?4, ?5, told, ?6, reality
           FROM change WHERE "user" = ?7 AND id = ?8
           RETURNING id`,
          [to.id, baseOrd + i, JSON.stringify(c.value), o.applied ? 1 : 0, o.reports.length > 0 ? JSON.stringify(o.reports) : null, now, this.id, c.id],
        );
        const made = inserted!.id;
        if (c.op === STORE_OPS.realityOpen) await this.store.copyRealitySnapshot(this.id, c.id, made, now);
        ids.push(made);
      }
      await this.dropSnapshotsThrough(to.id);
      return ids;
    }, nodes);
    const idSet = new Set(madeIds);
    return (await this.changes(to.id)).filter((c) => idSet.has(c.id));
  }

  async dropCopied(turnId: string, changes: readonly number[]): Promise<number> {
    const turn = await this.turnToWrite(turnId);
    if (turn.kind !== REVISE_TURN || turn.status !== "open") {
      throw new StoreInputError(`turn ${turnId} is not an open revision's attempt: only its copied changes are taken out`);
    }
    const ids = JSON.stringify([...new Set(changes)]);
    if (changes.length > 0) {
      const stray = await this.db.get<{ id: number }>(
        `SELECT (j.val)::bigint AS id FROM jsonb_array_elements_text(($3::text)::jsonb) AS j(val)
         WHERE NOT EXISTS (SELECT 1 FROM change c WHERE c."user" = $1 AND c.turn = $2 AND c.id = (j.val)::bigint)
         LIMIT 1`,
        [this.id, turnId, ids],
      );
      if (stray !== null) throw new StoreInputError(`change ${stray.id} is not one of turn ${turnId}'s`);
    }
    const through = await this.foldsThrough(turn);
    const nodes = await this.nodesThrough(turnId);
    return await this.write(through, async () => {
      const r = changes.length === 0
        ? { changes: 0 }
        : await this.db.run(
            `DELETE FROM change WHERE "user" = $1 AND turn = $2 AND id = ANY(${pgBigintArray("$3")})`,
            [this.id, turnId, ids],
          );
      await this.store.dropRealities(this.id);
      await this.dropSnapshotsThrough(turnId);
      await this.reland(turn);
      return r.changes;
    }, nodes);
  }

  private async reland(turn: TurnRow): Promise<void> {
    const left = await this.changes(turn.id);
    if (left.length === 0) return;
    await this.db.run('UPDATE change SET applied = 0 WHERE "user" = ? AND turn = ?', [this.id, turn.id]);
    const outcomes = await this.landing(turn, [], left);
    for (let i = 0; i < left.length; i++) {
      const c = left[i]!;
      const o = outcomes[i] ?? { applied: false, reports: [] };
      await this.db.run(
        'UPDATE change SET applied = ?, reports = ? WHERE "user" = ? AND id = ?',
        [o.applied ? 1 : 0, o.reports.length > 0 ? JSON.stringify(o.reports) : null, this.id, c.id],
      );
    }
  }

  async takeBack(turnId: string, after: number): Promise<number> {
    const turn = await this.turnToWrite(turnId);
    if (turn.status === "dropped") throw new StoreInputError(`turn ${turnId} was dropped`);
    const through = await this.foldsThrough(turn);
    const nodes = await this.nodesThrough(turnId);
    return await this.write(through, async () => {
      const r = await this.db.run(
        'DELETE FROM change WHERE "user" = ? AND turn = ? AND ord > ? AND job IS NULL',
        [this.id, turnId, after],
      );
      await this.store.dropRealities(this.id);
      await this.dropSnapshotsThrough(turnId);
      return r.changes;
    }, nodes);
  }

  /**
   * Updates the `source` column of stored changes (e.g. clearing an `improvised` mark to `player` on
   * Accept/Mend/Strike, task 4.67) and drops cached snapshots from every affected turn forward so
   * folded marks and facts reflect the new source immediately without changing `FOLD_VERSION`.
   */
  async setChangesSource(chat: string, ids: readonly number[], source: Source): Promise<number> {
    if (ids.length === 0) return 0;
    const list = JSON.stringify(ids);
    const turns = (await this.db.all<{ turn: string }>(
      `SELECT DISTINCT turn FROM change WHERE "user" = $1 AND id = ANY(${pgBigintArray("$2")})`,
      [this.id, list],
    )).map((r) => r.turn);
    const chats = new Set<string>([chat]);
    const nodes = new Set<string>();
    for (const turnId of turns) {
      if (turnId === "") continue;
      const t = await this.turn(turnId);
      if (t !== null) {
        for (const c of await this.foldsThrough(t)) chats.add(c);
        for (const n of await this.nodesThrough(turnId)) nodes.add(n);
      }
    }
    return await this.write(
      [...chats],
      async () => {
        const r = await this.db.run(
          `UPDATE change SET source = $1 WHERE "user" = $2 AND id = ANY(${pgBigintArray("$3")})`,
          [source, this.id, list],
        );
        if (r.changes > 0) {
          for (const turnId of turns) {
            if (turnId !== "") await this.dropSnapshotsThrough(turnId);
          }
        }
        return r.changes;
      },
      nodes.size > 0 ? nodes : undefined,
    );
  }

  async joinTurn(held: string, into: string): Promise<ChangeRow[]> {
    const { from, to } = await joinable(this.db, this.id, held, into);
    const moved = await this.changes(held);
    const own = await this.changes(into);
    const outcomes = await this.landing(to, own, moved);
    const next = (own.at(-1)?.ord ?? -1) + 1;
    const chats = [...new Set([...(await this.foldsThrough(from)), ...(await this.foldsThrough(to))])];
    const nodes = new Set([...(await this.nodesThrough(from.id)), ...(await this.nodesThrough(to.id))]);
    await this.write(chats, async () => {
      for (let i = 0; i < moved.length; i++) {
        const c = moved[i]!;
        const o = outcomes[i] ?? { applied: false, reports: [] };
        await this.db.run(
          'UPDATE change SET turn = ?, ord = ?, applied = ?, reports = ? WHERE "user" = ? AND id = ?',
          [into, next + i, o.applied ? 1 : 0, o.reports.length > 0 ? JSON.stringify(o.reports) : null, this.id, c.id],
        );
      }
      await this.db.run('UPDATE session SET opened_by = ? WHERE "user" = ? AND opened_by = ?', [into, this.id, held]);
      await this.db.run('UPDATE session SET closed_by = ? WHERE "user" = ? AND closed_by = ?', [into, this.id, held]);
      await this.db.run('UPDATE trial SET turn = ? WHERE "user" = ? AND turn = ?', [into, this.id, held]);
      const heldNodes = (await this.db.all<{ key: string }>('SELECT key FROM path_node WHERE "user" = ? AND turn = ?', [this.id, held])).map((r) => r.key);
      await this.dropKept(heldNodes, "every");
      await this.db.run('UPDATE turn SET status = \'joined\', joined = ? WHERE "user" = ? AND id = ?', [into, this.id, held]);
      await this.dropSnapshotsThrough(into);
    }, nodes);
    const ids = new Set(moved.map((c) => c.id));
    return (await this.changes(into)).filter((c) => ids.has(c.id));
  }

  private async landing(into: TurnRow, own: readonly ChangeRow[], moved: readonly ChangeRow[]): Promise<Outcome[]> {
    const folded = await this.foldNode(into.node);
    const state = draft(folded.folded.state);
    const context = await this.store.prepareFoldContext(this.id, state, [...own, ...moved]);
    const fell = new Set(own.filter((c) => !c.applied).flatMap((c) => (isRecord(c.value) && typeof c.value.group === "string" ? [c.value.group] : [])));
    const item = (c: ChangeRow): Item => ({ op: c.op, value: structuredClone(c.value), turn: into.id, n: into.depth + 1, by: c.by, cite: c.cite, change: c.id, precision: c.precision, standing: c.standing, source: c.source, reality: c.reality });
    const { env } = context;
    const out: Outcome[] = [];
    for (let i = 0; i < moved.length; ) {
      const job = moved[i]?.job ?? null;
      let end = i + 1;
      while (end < moved.length && (moved[end]?.job ?? null) === job) end++;
      const run = moved.slice(i, end).map(item);
      if (job === null) out.push(...applyChecked(env, state, run, fell));
      else {
        const mine = draft(state);
        const before = [...own.filter((c) => c.job === job && c.applied), ...moved.slice(0, i).filter((c, k) => c.job === job && out[k]?.applied === true)];
        applyChecked(env, mine, before.map(item), new Set());
        out.push(...applyChecked(env, mine, run, fell));
      }
      i = end;
    }
    await this.store.flushFailures(this.id);
    return out;
  }

  async joinedTo(turn: string): Promise<string | null> {
    return (await this.turnOrThrow(turn)).joined;
  }

  private async dropSnapshotsThrough(turn: string): Promise<void> {
    await this.dropKept(await this.nodesDown("SELECT ?2", turn), "cache");
  }

  private async dropKept(nodes: readonly string[], kinds: "cache" | "every"): Promise<number> {
    if (nodes.length === 0) return 0;
    const list = JSON.stringify(nodes);
    const deleted = await this.db.all<{ state: string }>(
      `DELETE FROM snapshot WHERE "user" = $1 ${kinds === "cache" ? "AND kind = 'cache' " : ""}AND node = ANY(${pgTextArray("$2")}) RETURNING state`,
      [this.id, list],
    );
    await this.store.releaseSnapshotParts(this.id, deleted.map((r) => r.state));
    for (const table of KEPT_BY_NODE) {
      await this.db.run(`DELETE FROM ${table} WHERE "user" = $1 AND node = ANY(${pgTextArray("$2")})`, [this.id, list]);
    }
    this.store.dropped(this.id, nodes);
    return deleted.length;
  }

  private async nodesThrough(turn: string): Promise<Set<string>> {
    return new Set(await this.nodesDown("SELECT ?2", turn));
  }

  private async nodesDown(turns: string, arg: string | number): Promise<string[]> {
    const rows = await this.db.all<{ key: string }>(
      `WITH RECURSIVE down(key) AS (
         SELECT key FROM path_node WHERE "user" = ?1 AND turn IN (${turns})
         UNION
         SELECT n.key FROM path_node n JOIN down d ON n."user" = ?1 AND n.prev = d.key
       )
       SELECT key FROM down`,
      [this.id, arg],
    );
    return rows.map((r) => r.key);
  }

  private async begunOrMadeFrom(at: number): Promise<boolean> {
    const r = await this.db.get<{ any: boolean }>(
      'SELECT (EXISTS(SELECT 1 FROM turn WHERE "user" = ?1 AND created >= ?2) OR EXISTS(SELECT 1 FROM chat WHERE "user" = ?1 AND created >= ?2)) AS any',
      [this.id, at],
    );
    return pgBool(r?.any);
  }

  // ------------------------------------------------------------ state

  private async turnAtNode(turnId: string, atNode?: string): Promise<Pick<TurnRow, "id" | "chat" | "node" | "depth">> {
    const turn = await this.turnToWrite(turnId);
    if (atNode === undefined || atNode === turn.node) return turn;
    const position = await this.db.get<{ depth: number }>(
      'SELECT depth FROM path_node WHERE "user" = ? AND key = ? AND turn = ?',
      [this.id, atNode, turnId],
    );
    if (!position) throw new StoreInputError(`${atNode} is not a path node of turn ${turnId}`);
    return { id: turn.id, chat: turn.chat, node: atNode, depth: position.depth };
  }

  async stateAt(turnId: string, atNode?: string): Promise<Folded> {
    const t = await this.turnAtNode(turnId, atNode);
    return (await this.foldNode(t.node)).folded;
  }

  async foldKey(turnId: string): Promise<string> {
    const t = await this.turnToWrite(turnId);
    return `${this.id}\u0000${t.node}\u0000${await this.store.nodeMark(this.id, t.chat, t.node)}`;
  }

  async stateKey(chat: string, turnId: string | null): Promise<string> {
    const mark = await this.store.markOf(this.id, chat);
    if (turnId !== null) return `${await this.foldKey(turnId)}\u0000${chat}\u0000turn\u0000${mark}`;
    const row = (await this.chat(chat)) ?? { head: null, revision: null };
    if (row.head === null) return `${this.id}\u0000${chat}\u0000~${row.revision ?? ""}\u0000${mark}`;
    return `${this.id}\u0000${row.head}\u0000${chat}\u0000head\u0000${mark}`;
  }

  async stateFor(turnId: string, job: string | null): Promise<Folded> {
    const at = await this.stateAt(turnId);
    if (job === null) return at;
    const turn = await this.turnOrThrow(turnId);
    const own = (await this.db.all<ChangeDb>(
      'SELECT * FROM change WHERE "user" = ? AND turn = ? AND job = ? AND applied = 1 ORDER BY ord',
      [this.id, turnId, job],
    )).map(changeOf);
    if (own.length === 0) return at;
    const context = await this.store.prepareFoldContext(this.id, at.state, own);
    const state = draft(at.state);
    applyChecked(context.env, state, own.map((c): Item => ({ op: c.op, value: c.value, turn: turnId, n: turn.depth + 1, by: c.by, cite: c.cite, change: c.id, precision: c.precision, standing: c.standing, source: c.source, reality: c.reality })), new Set());
    await this.store.flushFailures(this.id);
    return { ...at, state };
  }

  async startOf(turnId: string, atNode?: string): Promise<Folded> {
    const t = await this.turnAtNode(turnId, atNode);
    const current = await this.store.markOf(this.id, t.chat);
    const mark = await this.store.nodeMark(this.id, t.chat, t.node, current);
    const startKey = `${this.cacheKey(t.node)}\u0000^`;
    const cachedStart = this.store.cached(startKey, mark, current);
    if (cachedStart) return cachedStart.folded;
    const prev = (await this.db.get<{ prev: string | null }>('SELECT prev FROM path_node WHERE "user" = ? AND key = ?', [this.id, t.node]))?.prev ?? null;
    const before = prev === null ? await this.initial((await this.chatOrThrow(t.chat)).revision) : (await this.foldNode(prev)).folded;
    const { jobs, owner } = (await this.placedAt([t])).get(t.id) ?? { jobs: [], owner: [] };
    if (jobs.length === 0 && owner.length === 0) return before;
    const context = await this.store.prepareFoldContext(this.id, before.state, [...jobs, ...owner]);
    const state = draft(before.state);
    const done = await this.store.runFoldSteps(
      this.id,
      t.chat,
      t.node,
      { state, upto: 0, notApplied: [], rebased: [] },
      [{ node: t.node, turn: t.id, n: t.depth + 1, own: true, changes: [], jobs, owner }],
      context, jobs.length + owner.length,
      () => {},
    );
    await this.store.flushFailures(this.id);
    const folded: Folded = { ...before, state: done.state, notApplied: [...before.notApplied, ...done.notApplied] };
    this.store.keep(startKey, folded, 0, this.id, t.chat, mark);
    return folded;
  }

  async turnStart(chat: string, path: readonly SeenMessage[], point: TurnPoint): Promise<TurnStart> {
    const row = await this.chatDb(chat);
    const heard: Heard = row === null ? {} : (JSON.parse(row.heard) as Heard);
    const compared = row === null ? null : this.store.comparedPath(this.id, chat, row.path);
    const was = (m: SeenMessage): PathEntry | undefined => compared?.byMessage.get(m.id);
    const asThen = (m: SeenMessage): string | null => {
      const then = was(m);
      return !m.user && then !== undefined && then.turn !== null && then.hash === m.hash ? then.turn : null;
    };
    const changed = path.flatMap((m) => (m.user || asThen(m) !== null ? [] : [m.id]));
    const tiedMap = changed.length === 0 ? new Map<string, TurnRow[]>() : await this.tiedTo(chat, changed);
    const tied = new Map(
      [...tiedMap].map(([message, turns]) => [
        message,
        turns.flatMap((t) => {
          const edit = heard[message]?.edits?.[t.id];
          return edit === undefined ? [t] : [t, { ...t, edited: edit }];
        }),
      ]),
    );
    const shown = turnsShown(path, point, (m) => asThen(m) ?? turnByHash(tied.get(m.id) ?? [], m.hash)?.id ?? null);
    const messages = shown.map(({ message, turn }) => ({ ...message, hidden: heard[message.id]?.hidden ?? was(message)?.hidden ?? false, turn }));
    const held = shown.flatMap(({ message, turn }): ShowingTurn[] => (turn === null ? [] : [{ turn, message: message.id }]));
    const stood = compared?.entries.filter((e) => e.turn !== null) ?? [];
    let same = 0;
    while (same < held.length && stood[same]?.turn === held[same]?.turn && stood[same]?.node != null) same++;
    const prev = stood[same - 1]?.node ?? null;
    const depth = prev === null ? 0 : ((await this.db.get<{ depth: number }>('SELECT depth FROM path_node WHERE "user" = ? AND key = ?', [this.id, prev]))?.depth ?? -1) + 1;
    const fresh = chainOf(held.slice(same), prev, depth, await this.goesOn(chat, held, same));
    const end = fresh.nodes.at(-1)?.[0] ?? prev;
    const last = held.at(-1);
    const at = last === undefined ? null : { message: last.message, turn: last.turn };
    const endTurn = fresh.nodes.at(-1)?.[2] ?? "";
    let folded: Folded;
    if (end === null) {
      folded = await this.withOwner(chat, null, row?.revision ?? null, true);
    } else if (fresh.nodes.length === 0) {
      folded = await this.withOwner(chat, end, row?.revision ?? null, true);
    } else {
      let whole: readonly (readonly [key: string, prev: string | null, turn: string, depth: number])[] | undefined;
      const chain = async () => (whole ??= chainOf(held, null, 0, await this.goesOn(chat, held, 0)).nodes);
      const turnIds = held.map((h) => h.turn);
      const turnRows = turnIds.length === 0
        ? []
        : await this.db.all<{ id: string; chat: string; created: number }>(
            `SELECT id, chat, created FROM turn WHERE "user" = $1 AND id = ANY(${pgTextArray("$2")})`,
            [this.id, JSON.stringify(turnIds)],
          );
      const turns = new Map(turnRows.map((t) => [t.id, t]));
      this.store.askedThrough(this.id, turns.keys(), [chat, ...[...turns.values()].map((t) => t.chat)]);
      const run = async () =>
        (await chain()).flatMap(([key, , turn, depth]) => {
          const t = turns.get(turn);
          return t === undefined ? [] : [{ key, turn, depth, chat: t.chat, created: t.created }];
        });
      folded = await this.laidOn(chat, end, endTurn, await this.foldPath(end, endTurn, chain), true, run);
    }
    return { ...folded, messages, at, known: row !== null };
  }

  async projectedHead(chat: string, character?: string | readonly string[]): Promise<Folded> {
    if (this.db.inTransaction) return await this.headState(chat);
    return (await this.store.projections.folded(this.id, chat, character)) ?? (await this.initial(null));
  }

  async projectedAfterHead(chat: string): Promise<HeadRead> {
    const read = await this.store.projections.after(this.id, chat);
    if (read) return read;
    const state = await this.initial(null);
    return { turn: null, state, view: this.viewIn(state.state), placed: [] };
  }

  async headState(chat: string): Promise<Folded> {
    const row = await this.chatRead(chat);
    const folded = await this.withOwner(chat, row.head, row.revision);
    if (await this.store.projections.isCurrent(this.id, chat)) {
      await this.store.projections.attachDueFromDb(folded.state, [this.id, chat, row.head ?? "~", sceneOf(folded.state)]);
    }
    return folded;
  }

  private async withOwner(chat: string, node: string | null, revision: string | null, jobs = false): Promise<Folded> {
    const mark = await this.store.markOf(this.id, chat);
    const hit = this.store.cached(`${this.cacheKey(node ?? "~")}\u0000@${chat}${jobs ? "+jobs" : ""}`, mark);
    if (hit) return hit.folded;
    const base = node === null ? await this.initial(revision) : (await this.foldNode(node)).folded;
    const turn = jobs && node !== null
      ? ((await this.db.get<{ turn: string }>('SELECT turn FROM path_node WHERE "user" = ? AND key = ?', [this.id, node]))?.turn ?? null)
      : null;
    return await this.laidOn(chat, node, turn, base, jobs, async () => (node === null ? [] : await this.chainRows(node)));
  }

  private async laidOn(
    chat: string,
    end: string | null,
    turn: string | null,
    base: Folded,
    jobs: boolean,
    path: () => Promise<readonly { key: string; turn: string; depth: number; chat: string; created: number }[]>,
  ): Promise<Folded> {
    const owner = await this.ownerIn(chat);
    const due = jobs && turn !== null && (await this.jobEndedSince(turn));
    if (!owner && !due) return base;
    const mark = await this.store.markOf(this.id, chat);
    const key = `${this.cacheKey(end ?? "~")}\u0000@${chat}${jobs ? "+jobs" : ""}`;
    const hit = this.store.cached(key, mark);
    if (hit) return hit.folded;
    const rows = await path();
    const after = owner ? (await this.placeOwner(rows, false, chat)).after : [];
    const pending = due ? await this.jobsPending(rows) : [];
    if (after.length === 0 && pending.length === 0) {
      this.store.keep(key, base, 0, this.id, chat, mark);
      return base;
    }
    const context = await this.store.prepareFoldContext(this.id, base.state, [...after, ...pending]);
    const state = draft(base.state);
    const n = (rows.at(-1)?.depth ?? -1) + 2;
    const notApplied = [...base.notApplied];
    if (pending.length > 0) {
      const done = await this.store.runFoldSteps(
        this.id,
        chat,
        end ?? "~",
        { state, upto: 0, notApplied: [], rebased: [] },
        [{ node: end ?? "", turn: "", n, own: true, changes: [], jobs: pending }],
        context, pending.length,
        () => {},
      );
      notApplied.push(...done.notApplied);
      Object.assign(state, done.state);
    }
    notApplied.push(...applyOwner(context.env, state, after, n));
    await this.store.flushFailures(this.id);
    const folded: Folded = { ...base, state, notApplied };
    this.store.keep(key, folded, 0, this.id, chat, mark);
    return folded;
  }

  private async jobEndedSince(turn: string): Promise<boolean> {
    const r = await this.db.get<{ any: boolean }>(
      'SELECT EXISTS(SELECT 1 FROM job e WHERE e."user" = ?1 AND e.ended >= (SELECT created FROM turn WHERE "user" = ?1 AND id = ?2)) AS any',
      [this.id, turn],
    );
    return pgBool(r?.any);
  }

  private async ownerIn(chat: string): Promise<boolean> {
    const r = await this.db.get<{ any: boolean }>(
      `WITH RECURSIVE up(chat) AS (
         SELECT ?2
         UNION
         SELECT c.source_chat FROM chat c JOIN up ON c."user" = ?1 AND c.id = up.chat WHERE c.source_chat IS NOT NULL
       )
       SELECT EXISTS(SELECT 1 FROM change WHERE "user" = ?1 AND chat IN (SELECT chat FROM up)) AS any`,
      [this.id, chat],
    );
    return pgBool(r?.any);
  }

  private async chainRows(node: string): Promise<readonly ChainRow[]> {
    const held = this.store.chainHeld(this.id, node);
    if (held !== undefined) return held;
    const own = await this.db.get<{ prev: string | null; turn: string; depth: number; chat: string | null; created: number | null }>(
      `SELECT n.prev, n.turn, n.depth, t.chat, t.created
       FROM path_node n LEFT JOIN turn t ON t."user" = n."user" AND t.id = n.turn
       WHERE n."user" = ?1 AND n.key = ?2`,
      [this.id, node],
    );
    if (own === null) return [];
    const before = own.prev === null ? [] : this.store.chainHeld(this.id, own.prev);
    let chain: readonly ChainRow[];
    if (before !== undefined) {
      chain = Object.freeze([
        ...before,
        ...(own.chat === null || own.created === null
          ? []
          : [Object.freeze({ key: node, turn: own.turn, depth: own.depth, chat: own.chat, created: own.created })]),
      ]);
    } else {
      const rows = await this.db.all<ChainRow>(
        `WITH RECURSIVE up(key, prev, turn, depth) AS (
           SELECT key, prev, turn, depth FROM path_node WHERE "user" = ?1 AND key = ?2
           UNION ALL
           SELECT n.key, n.prev, n.turn, n.depth FROM path_node n JOIN up ON n."user" = ?1 AND n.key = up.prev
         )
         SELECT up.key, up.turn, up.depth, t.chat, t.created
         FROM up JOIN turn t ON t."user" = ?1 AND t.id = up.turn
         ORDER BY up.depth`,
        [this.id, node],
      );
      chain = Object.freeze(rows.map((r) => Object.freeze(r)));
    }
    this.store.holdChain(this.id, node, chain);
    return chain;
  }

  private async ownerOf(chats: readonly string[]): Promise<OwnerChange[]> {
    if (chats.length === 0) return [];
    const rows = await this.db.all<{
      id: number;
      chat: string;
      op: string;
      lane: string;
      value: string;
      by: string | null;
      cite: string | null;
      precision: string | null;
      standing: string | null;
      source: string | null;
      reality: string | null;
      at: number;
      placed: number | null;
    }>(
      `SELECT c.id, c.chat, c.op, c.lane, c.value, c.by, c.cite, c.precision, c.standing, c.source, c.reality,
              GREATEST(COALESCE(c.moment, 0), COALESCE(e.ended, c.created)) AS at, pn.depth AS placed
       FROM change c
       LEFT JOIN job e ON e."user" = c."user" AND e.id = c.job
       LEFT JOIN turn pt ON c.placed IS NOT NULL AND pt."user" = c."user" AND pt.id = c.placed
       LEFT JOIN path_node pn ON pn."user" = c."user" AND pn.key = pt.node
       WHERE c."user" = $1 AND c.chat = ANY(${pgTextArray("$2")}) AND c.applied = 1 AND (c.job IS NULL OR e.ended IS NOT NULL)
       ORDER BY at, c.id`,
      [this.id, JSON.stringify(chats)],
    );
    return rows.map((c) => ({
      id: c.id,
      chat: c.chat,
      at: c.at,
      placed: c.placed,
      op: c.op,
      lane: c.lane as Lane,
      value: JSON.parse(c.value) as JsonValue,
      by: c.by,
      cite: c.cite === null ? null : (JSON.parse(c.cite) as JsonValue),
      applied: true,
      precision: c.precision as Precision | null,
      standing: c.standing as Standing | null,
      source: normSource(c.source),
      reality: c.reality,
    }));
  }

  private async placeOwner(
    run: readonly { key: string; chat: string; created: number; depth: number }[],
    skipFirst: boolean,
    reader: string | null,
  ): Promise<{ before: Map<string, OwnerChange[]>; after: OwnerChange[] }> {
    const placer = await this.ownerPlacer([...run.map((s) => s.chat), ...(reader === null ? [] : [reader])]);
    return placer(run, skipFirst, reader);
  }

  private async ownerPlacer(
    chats: Iterable<string>,
  ): Promise<(run: readonly { key: string; chat: string; created: number; depth: number }[], skipFirst: boolean, reader: string | null) => { before: Map<string, OwnerChange[]>; after: OwnerChange[] }> {
    const line = new Map<string, { created: number; sources: Set<string> }>();
    for (const chat of chats) {
      if (line.has(chat)) continue;
      const sources = new Set<string>();
      const first = await this.chatDb(chat);
      const made = first?.created ?? 0;
      for (let up = first?.source_chat ?? null; up !== null && !sources.has(up); ) {
        sources.add(up);
        up = (await this.chatDb(up))?.source_chat ?? null;
      }
      line.set(chat, { created: made, sources });
    }
    const mine = await this.ownerOf([...new Set([...line.keys(), ...[...line.values()].flatMap((l) => [...l.sources])])]);
    return (run, skipFirst, reader) => {
      const before = new Map<string, OwnerChange[]>();
      const after: OwnerChange[] = [];
      const chatSet = new Set(run.map((s) => s.chat));
      if (reader !== null) chatSet.add(reader);
      const all = new Set([...chatSet, ...[...chatSet].flatMap((c) => [...(line.get(c)?.sources ?? [])])]);
      const fits = (c: OwnerChange, chat: string): boolean =>
        c.chat === chat || ((line.get(chat)?.sources.has(c.chat) ?? false) && c.at <= (line.get(chat)?.created ?? 0));
      for (const c of mine) {
        if (!all.has(c.chat)) continue;
        const i = c.placed !== null
          ? run.findIndex((s) => s.chat === c.chat && s.depth >= (c.placed ?? 0))
          : run.findIndex((s) => s.created > c.at && fits(c, s.chat));
        if (i < 0) {
          if (reader !== null && fits(c, reader)) after.push(c);
          continue;
        }
        if (skipFirst && i === 0) continue;
        const key = run[i]?.key ?? "";
        const group = before.get(key) ?? [];
        group.push(c);
        before.set(key, group);
      }
      return { before, after };
    };
  }

  async holdAhead(chat: string): Promise<void> {
    await this.view(chat);
  }

  async storeHeld(): Promise<void> {
    await this.store.withTx(async () => {
      await this.store.flush(this.id);
    }, { lockKey: `rpe:user:${this.id}` });
  }

  async storeHead(chat: string, write: (store: () => Promise<void>) => Promise<unknown>): Promise<void> {
    if (await this.holdHead(chat)) await write(() => this.storeHeld());
  }

  async holdHead(chat: string): Promise<boolean> {
    const head = (await this.chatRead(chat)).head;
    if (head === null) return false;
    const at = await this.db.get<{ chat: string; status: string; depth: number; mark: string | null; stored: boolean; writing: boolean }>(
      `SELECT t.chat, t.status, n.depth, m.mark,
              EXISTS(SELECT 1 FROM snapshot s WHERE s."user" = n."user" AND s.node = n.key AND (s.kind = 'base' OR s.fingerprint = ?3)) AS stored,
              EXISTS(SELECT 1 FROM job e WHERE e."user" = n."user" AND e.chat = t.chat AND e.state = 'running' AND e.ended IS NULL AND EXISTS(SELECT 1 FROM change c WHERE c."user" = e."user" AND c.job = e.id)) AS writing
       FROM path_node n
       JOIN turn t ON t."user" = n."user" AND t.id = n.turn
       LEFT JOIN fold_mark m ON m."user" = t."user" AND m.chat = t.chat
       WHERE n."user" = ?1 AND n.key = ?2`,
      [this.id, head, this.store.fingerprint],
    );
    if (!at || pgBool(at.stored) || at.status === "open" || pgBool(at.writing)) return false;
    if (this.store.turnStatesKept === 0 && (at.depth + 1) % this.store.snapshotEvery !== 0) return false;
    const { folded, upto } = await this.foldNode(head);
    const doc: SnapshotDoc = { state: folded.state, notApplied: folded.notApplied, rebased: folded.rebased };
    this.store.hold(this.id, [[head, upto, () => snapshotRows(doc), at.chat, await this.store.nodeMark(this.id, at.chat, head, at.mark ?? "")]]);
    return true;
  }

  async unprepared(): Promise<string[]> {
    const rows = await this.db.all<{ id: string }>(
      `SELECT c.id FROM chat c
       WHERE c."user" = ?1 AND c.deleted IS NULL AND c.head IS NOT NULL
       ORDER BY (SELECT max(t.created) FROM turn t WHERE t."user" = c."user" AND t.chat = c.id) DESC NULLS LAST, c.created DESC`,
      [this.id],
    );
    const out: string[] = [];
    for (const c of rows) {
      if ((await this.wanting(c.id)).missing > 0) out.push(c.id);
    }
    return out;
  }

  private async wanting(chat: string): Promise<{ rows: { key: string; depth: number; changes: number; due: boolean; usable: boolean }[]; missing: number }> {
    const head = (await this.chatDb(chat))?.head ?? null;
    if (head === null) return { rows: [], missing: 0 };
    const every = this.store.snapshotEvery;
    const raw = await this.db.all<{ key: string; depth: number; open: boolean; changes: number; usable: boolean }>(
      `WITH RECURSIVE up(key, prev, turn, depth) AS (
         SELECT key, prev, turn, depth FROM path_node WHERE "user" = ?1 AND key = ?2
         UNION ALL
         SELECT n.key, n.prev, n.turn, n.depth FROM path_node n JOIN up ON n."user" = ?1 AND n.key = up.prev
       )
       SELECT up.key, up.depth, (t.status = 'open') AS open,
              (SELECT count(*) FROM change c WHERE c."user" = ?1 AND c.turn = up.turn AND c.job IS NULL) AS changes,
              EXISTS(SELECT 1 FROM snapshot s WHERE s."user" = ?1 AND s.node = up.key AND (s.kind = 'base' OR s.fingerprint = ?3)) AS usable
       FROM up JOIN turn t ON t."user" = ?1 AND t.id = up.turn
       ORDER BY up.depth`,
      [this.id, head, this.store.fingerprint],
    );
    const rows = raw.map((r) => ({
      key: r.key,
      depth: r.depth,
      changes: r.changes,
      due: (r.depth + 1) % every === 0 && !pgBool(r.open),
      usable: pgBool(r.usable),
    }));
    return { rows, missing: rows.filter((r) => r.due && !r.usable).length };
  }

  async prepareNext(chat: string, after: string | null, forMs: number): Promise<{ at: string | null; changes: number; left: number; wanted: number }> {
    const began = performance.now();
    const { rows, missing } = await this.wanting(chat);
    const end = rows.findIndex((r) => r.due && !r.usable);
    if (end < 0) return { at: null, changes: 0, left: 0, wanted: missing };
    let to = end;
    while (to > 0 && !rows[to - 1]?.usable && rows[to - 1]?.key !== after) to--;
    let changes = 0;
    let at: string | null = null;
    for (; to <= end && (at === null || performance.now() - began < forMs); to++) {
      const row = rows[to];
      if (row === undefined) break;
      await this.foldNode(row.key);
      at = row.key;
      changes += row.changes;
    }
    return { at, changes, left: at === rows[end]?.key ? missing - 1 : missing, wanted: missing };
  }

  async setBase(turnId: string, world: WorldState, at?: string): Promise<void> {
    const turn = await this.turnToWrite(turnId);
    const node = at ?? turn.node;
    if (at !== undefined) {
      const check = await this.db.get<{ turn: string }>('SELECT turn FROM path_node WHERE "user" = ? AND key = ?', [this.id, at]);
      if (check?.turn !== turnId) throw new StoreInputError(`${at} is not a path node of turn ${turnId}`);
    }
    const own = (await this.foldNode(node)).folded.state;
    const doc: SnapshotDoc = { state: { ...own, world }, notApplied: [], rebased: [] };
    const through = await this.foldsThrough(turn);
    const nodes = await this.nodesThrough(turnId);
    await this.write(through, async () => {
      const upto = (await this.db.get<{ n: number | null }>('SELECT max(id) AS n FROM change WHERE "user" = ?', [this.id]))?.n ?? 0;
      await this.store.storeSnapshot(this.id, node, "base", upto, snapshotRows(doc));
      await this.dropSnapshotsThrough(turnId);
    }, nodes);
  }

  private async initial(revision: string | null): Promise<Folded> {
    const from = revision ?? BLANK_REVISION;
    const key = `${this.id}\u0000~${from}`;
    const hit = this.store.cached(key);
    if (hit) return hit.folded;
    const doc = await this.store.loadWorld(from);
    const state = doc && initialStoreState({ ...this.store.env, worlds: id => id === from ? doc : undefined }, from);
    if (!state) throw new StoreInputError(`the world revision ${from} is not available`);
    const folded: Folded = { node: null, state, notApplied: [], rebased: [] };
    this.store.keep(key, folded, 0, this.id, null, null);
    return folded;
  }

  private cacheKey(node: string): string {
    return `${this.id}\u0000${node}`;
  }

  private async turnsTo(key: string): Promise<Set<string>> {
    const rows = await this.db.all<{ turn: string }>(
      `WITH RECURSIVE up(key, prev, turn) AS (
         SELECT key, prev, turn FROM path_node WHERE "user" = ?1 AND key = ?2
         UNION ALL
         SELECT n.key, n.prev, n.turn FROM path_node n JOIN up ON n."user" = ?1 AND n.key = up.prev
       )
       SELECT turn FROM up`,
      [this.id, key],
    );
    return new Set(rows.map((r) => r.turn));
  }

  private async awayOf(turn: string, made: string | undefined, before: ReadonlySet<string>): Promise<Away | undefined> {
    if (made === undefined) return undefined;
    const turns = [...(await this.turnsTo(made))].filter((t) => t !== turn && !before.has(t));
    if (turns.length === 0) return { turns, messages: [] };
    const rows = await this.db.all<{ message: string }>(
      `SELECT DISTINCT message FROM turn WHERE "user" = $1 AND id = ANY(${pgTextArray("$2")}) AND message IS NOT NULL`,
      [this.id, JSON.stringify(turns)],
    );
    return { turns, messages: rows.map((r) => r.message) };
  }

  private async foldNode(node: string): Promise<{ folded: Folded; upto: number }> {
    const own = await this.db.get<{ chat: string; mark: string | null; prev: string | null; turn: string; depth: number; created: number; baseSnap: boolean; cacheSnap: boolean }>(
      `SELECT t.chat, m.mark, n.prev, n.turn, n.depth, t.created,
              EXISTS(SELECT 1 FROM snapshot s WHERE s."user" = n."user" AND s.node = n.key AND s.kind = 'base') AS "baseSnap",
              EXISTS(SELECT 1 FROM snapshot s WHERE s."user" = n."user" AND s.node = n.key AND s.kind = 'cache' AND s.fingerprint = ?3) AS "cacheSnap"
       FROM path_node n
       JOIN turn t ON t."user" = n."user" AND t.id = n.turn
       LEFT JOIN fold_mark m ON m."user" = t."user" AND m.chat = t.chat
       WHERE n."user" = ?1 AND n.key = ?2`,
      [this.id, node, this.store.fingerprint],
    );
    if (!own) throw new StoreInputError(`no path node ${node}`);
    const mark = await this.store.nodeMark(this.id, own.chat, node, own.mark ?? "");
    const hit = this.store.cached(this.cacheKey(node), mark, own.mark ?? "");
    if (hit) return { folded: hit.folded, upto: hit.upto };

    type FoldChainRow = { key: string; prev: string | null; turn: string; depth: number; snap: boolean; chat: string; created: number; mark: string | null; [key: string]: unknown };
    let chain: FoldChainRow[];
    let from = -1;
    let start: { state: StoreState; upto: number; notApplied: Folded["notApplied"]; rebased: string[] } | null = null;
    let base: StoreState | null = null;

    const prevHeld = !pgBool(own.baseSnap) && own.prev !== null ? await this.heldAt(own.prev) : null;
    const prevRow = prevHeld === null || own.prev === null
      ? null
      : await this.db.get<FoldChainRow>(
          `SELECT n.key, n.prev, n.turn, n.depth, false AS snap, t.chat, t.created, m.mark
           FROM path_node n
           JOIN turn t ON t."user" = n."user" AND t.id = n.turn
           LEFT JOIN fold_mark m ON m."user" = t."user" AND m.chat = t.chat
           WHERE n."user" = ?1 AND n.key = ?2`,
          [this.id, own.prev],
        );

    if (prevHeld !== null && prevRow !== null) {
      chain = [
        prevRow,
        { key: node, prev: own.prev, turn: own.turn, depth: own.depth, snap: pgBool(own.cacheSnap), chat: own.chat, created: own.created, mark: own.mark },
      ];
      from = 0;
      start = { state: draft(prevHeld.folded.state), upto: prevHeld.upto, notApplied: [...prevHeld.folded.notApplied], rebased: [...prevHeld.folded.rebased] };
      base = prevHeld.folded.state;
    } else {
      chain = await this.db.all<FoldChainRow>(
        `WITH RECURSIVE up(key, prev, turn, depth, snap) AS (
           SELECT n.key, n.prev, n.turn, n.depth, EXISTS(SELECT 1 FROM snapshot s WHERE s."user" = n."user" AND s.node = n.key AND (s.kind = 'base' OR s.fingerprint = ?2))
           FROM path_node n WHERE n."user" = ?1 AND n.key = ?3
           UNION ALL
           SELECT n.key, n.prev, n.turn, n.depth, EXISTS(SELECT 1 FROM snapshot s WHERE s."user" = n."user" AND s.node = n.key AND (s.kind = 'base' OR s.fingerprint = ?2))
           FROM path_node n JOIN up ON n."user" = ?1 AND n.key = up.prev WHERE NOT up.snap
         )
         SELECT up.key, up.prev, up.turn, up.depth, up.snap, t.chat, t.created, m.mark
         FROM up
         JOIN turn t ON t."user" = ?1 AND t.id = up.turn
         LEFT JOIN fold_mark m ON m."user" = ?1 AND m.chat = t.chat
         ORDER BY up.depth`,
        [this.id, this.store.fingerprint, node],
      );
    }

    if (chain.length === 0) throw new StoreInputError(`no path node ${node}`);
    const at = new Map<string, { chat: string; mark: string; now: string }>();
    for (const c of chain) {
      at.set(c.key, { chat: c.chat, mark: await this.store.nodeMark(this.id, c.chat, c.key, c.mark ?? ""), now: c.mark ?? "" });
    }
    if (!start) {
      for (let i = chain.length - 2; i >= 0; i--) {
        const c = chain[i];
        const of = c === undefined ? undefined : at.get(c.key);
        const held = c === undefined || of === undefined ? null : this.store.cached(this.cacheKey(c.key), of.mark, of.now);
        if (!held) continue;
        from = i;
        start = { state: draft(held.folded.state), upto: held.upto, notApplied: [...held.folded.notApplied], rebased: [...held.folded.rebased] };
        base = held.folded.state;
        break;
      }
    }

    const first = chain[0]!;
    const startsAt = start ? from : pgBool(first.snap) ? 0 : -1;
    const placed = await this.jobsPlaced(node);
    const owner = (await this.ownerIn(own.chat))
      ? (await this.placeOwner(startsAt >= 0 ? chain.slice(startsAt) : chain, startsAt >= 0, null)).before
      : new Map<string, OwnerChange[]>();

    let stored: number | null = null;
    if (!start && pgBool(first.snap)) {
      const snap = await this.db.get<{ upto: number; state: string }>(
        'SELECT upto, state FROM snapshot WHERE "user" = ?1 AND node = ?2 AND (kind = \'base\' OR fingerprint = ?3) ORDER BY (kind = \'base\') DESC LIMIT 1',
        [this.id, first.key, this.store.fingerprint],
      );
      if (snap) {
        const doc = await this.store.readSnapshot(this.id, snap.state);
        from = 0;
        stored = snap.upto;
        start = { state: draft(deepFreeze(doc.state)), upto: snap.upto, notApplied: doc.notApplied, rebased: doc.rebased };
      }
    }
    if (!start) {
      const init = await this.chatStartOf(first.turn);
      start = { state: draft(init.state), upto: 0, notApplied: [], rebased: [] };
    }

    const rest = chain.slice(from + 1);
    const ids = (stored === null ? rest : [first, ...rest]).map((c) => c.turn);
    const turnRows = ids.length === 0
      ? []
      : await this.db.all<{ id: string; node: string; status: string }>(
          `SELECT id, node, status FROM turn WHERE "user" = $1 AND id = ANY(${pgTextArray("$2")})`,
          [this.id, JSON.stringify(ids)],
        );
    const turns = new Map(turnRows.map((t) => [t.id, t]));
    const byTurn = await this.changesOf(ids);

    const stepOf = async (c: { key: string; prev: string | null; turn: string; depth: number }, changes: StoredChange[]): Promise<FoldStep> => {
      const made = turns.get(c.turn)?.node;
      const isOwn = made === c.key;
      const away = isOwn ? undefined : await this.awayOf(c.turn, made, c.prev === null ? new Set() : await this.turnsTo(c.prev));
      return { node: c.key, turn: c.turn, n: c.depth + 1, own: isOwn, changes, ...(away === undefined ? {} : { away }) };
    };

    const steps: FoldStep[] = [];
    for (const c of rest) {
      steps.push({ ...(await stepOf(c, byTurn.get(c.turn) ?? [])), jobs: placed.get(c.key) ?? [], owner: owner.get(c.key) ?? [] });
    }
    const late = (byTurn.get(first.turn) ?? []).filter((c) => c.id > (stored ?? Number.POSITIVE_INFINITY));
    if (late.length > 0) steps.unshift(await stepOf(first, late));

    const allChanges = steps.flatMap((s) => [...s.changes, ...(s.jobs ?? []), ...(s.owner ?? [])]);
    const context = await this.store.prepareFoldContext(this.id, start.state, allChanges);

    const every = this.store.snapshotEvery;
    const snaps: [string, number, SnapshotRows, string, string][] = [];
    if (steps.some(step => step.n % every === 0)) await new Promise<void>(resolve => setImmediate(resolve));
    const began = performance.now();
    const lastStep = steps.at(-1);
    const cacheSnap = pgBool(own.cacheSnap);
    const result = await this.store.runFoldSteps(
      this.id,
      own.chat,
      node,
      start,
      steps,
      context, allChanges.length,
      (step, state, upto, notApplied, rebased) => {
        const periodic = step.n % every === 0;
        const costly = !periodic && step === lastStep && steps.length >= COSTLY_FOLD_STEPS && performance.now() - began >= LONG_FOLD_MS;
        if ((!periodic && !costly) || turns.get(step.turn)?.status === "open" || (stored !== null && step.node === first.key) || (cacheSnap && step.node === node)) return;
        const doc: SnapshotDoc = { state, notApplied: [...(start?.notApplied ?? []), ...notApplied], rebased: [...(start?.rebased ?? []), ...rebased] };
        const of = at.get(step.node) ?? { chat: own.chat, mark };
        snaps.push([step.node, upto, snapshotRows(doc), of.chat, of.mark]);
      },
    );
    if (result.offloadedSnapshots) {
      for (const [sn, upto, rows] of result.offloadedSnapshots) {
        if (turns.get(steps.find((s) => s.node === sn)?.turn ?? "")?.status === "open") continue;
        if ((stored !== null && sn === first.key) || (cacheSnap && sn === node)) continue;
        const of = at.get(sn) ?? { chat: own.chat, mark };
        snaps.push([sn, upto, rows, of.chat, of.mark]);
      }
    }
    if (!result.offloadedSnapshots) this.saidLong(began, own.chat, node, steps.length);
    await this.store.flushFailures(this.id);
    this.store.hold(this.id, snaps);
    const same = base !== null && steps.every((s) => s.changes.length === 0 && (s.jobs?.length ?? 0) === 0 && (s.owner?.length ?? 0) === 0);
    const folded: Folded = { node, state: same && base !== null ? base : result.state, notApplied: [...start.notApplied, ...result.notApplied], rebased: [...start.rebased, ...result.rebased] };
    this.store.keep(this.cacheKey(node), folded, result.upto, this.id, own.chat, mark);
    return { folded, upto: result.upto };
  }

  private async foldPath(
    end: string,
    turn: string,
    chain: () => Promise<readonly (readonly [key: string, prev: string | null, turn: string, depth: number])[]>,
  ): Promise<Folded> {
    const chat = (await this.turnOrThrow(turn)).chat;
    const mark = await this.store.markOf(this.id, chat);
    const hit = this.store.cached(this.cacheKey(end), mark);
    if (hit) return hit.folded;
    const nodes = await chain();
    const last = nodes.at(-1)?.[0];
    if (last !== end) throw new Error(`the chain of a question's path ends at ${last ?? "no node"}, not at ${end}`);
    const nodeKeys = nodes.map(([key]) => key);
    const storedRows = nodeKeys.length === 0
      ? []
      : await this.db.all<{ key: string }>(
          `SELECT key FROM path_node WHERE "user" = $1 AND key = ANY(${pgTextArray("$2")})`,
          [this.id, JSON.stringify(nodeKeys)],
        );
    const stored = new Set(storedRows.map((r) => r.key));
    const deepest = nodes.findLastIndex(([key]) => stored.has(key));
    if (deepest === nodes.length - 1) return (await this.foldNode(end)).folded;
    const turnIds = nodes.map(([, , t]) => t);
    const turnRows = turnIds.length === 0
      ? []
      : await this.db.all<{ id: string; node: string; status: string; created: number; chat: string }>(
          `SELECT id, node, status, created, chat FROM turn WHERE "user" = $1 AND id = ANY(${pgTextArray("$2")})`,
          [this.id, JSON.stringify(turnIds)],
        );
    const turns = new Map(turnRows.map((t) => [t.id, t]));
    const rest = nodes.slice(deepest + 1);
    const placed = (await this.jobsAlong(nodes.map(([key, , t, depth]) => ({ key, turn: t, depth, created: turns.get(t)?.created ?? 0 })))).placed;
    const run = nodes.map(([key, , t, depth]) => ({ key, chat: turns.get(t)?.chat ?? chat, created: turns.get(t)?.created ?? 0, depth }));
    const owner = (await this.ownerIn(chat))
      ? (await this.placeOwner(deepest >= 0 ? run.slice(deepest) : run, deepest >= 0, null)).before
      : new Map<string, OwnerChange[]>();
    const marks = new Map<string, string>();
    const markFor = async (c: string): Promise<string> => {
      let m = marks.get(c);
      if (m === undefined) {
        m = await this.store.markOf(this.id, c);
        marks.set(c, m);
      }
      return m;
    };
    const base = deepest >= 0 ? await this.foldNode(nodes[deepest]?.[0] ?? "") : { folded: await this.chatStartOf(nodes[0]?.[2] ?? ""), upto: 0 };
    const byTurn = await this.changesOf(rest.map(([, , t]) => t));
    const before = new Set(nodes.slice(0, deepest + 1).map(([, , t]) => t));
    const steps: FoldStep[] = [];
    for (const [key, , t, depth] of rest) {
      const made = turns.get(t)?.node;
      const isOwn = made === key;
      const away = isOwn ? undefined : await this.awayOf(t, made, before);
      before.add(t);
      steps.push({ node: key, turn: t, n: depth + 1, own: isOwn, changes: byTurn.get(t) ?? [], jobs: placed.get(key) ?? [], owner: owner.get(key) ?? [], ...(away === undefined ? {} : { away }) });
    }
    const allChanges = steps.flatMap((s) => [...s.changes, ...(s.jobs ?? []), ...(s.owner ?? [])]);
    const context = await this.store.prepareFoldContext(this.id, base.folded.state, allChanges);
    const every = this.store.snapshotEvery;
    const snaps: [string, number, SnapshotRows, string, string][] = [];
    if (steps.some(step => step.n % every === 0)) await new Promise<void>(resolve => setImmediate(resolve));
    const began = performance.now();
    const lastStep = steps.at(-1);
    const result = await this.store.runFoldSteps(
      this.id,
      chat,
      end,
      { state: draft(base.folded.state), upto: base.upto, notApplied: base.folded.notApplied, rebased: base.folded.rebased },
      steps,
      context, allChanges.length,
      (step, state, upto, notApplied, rebased) => {
        const periodic = step.n % every === 0;
        const costly = !periodic && step === lastStep && steps.length >= COSTLY_FOLD_STEPS && performance.now() - began >= LONG_FOLD_MS;
        if ((!periodic && !costly) || turns.get(step.turn)?.status === "open") return;
        const doc: SnapshotDoc = { state, notApplied: [...base.folded.notApplied, ...notApplied], rebased: [...base.folded.rebased, ...rebased] };
        const of = turns.get(step.turn)?.chat ?? chat;
        snaps.push([step.node, upto, snapshotRows(doc), of, marks.get(of) ?? mark]);
      },
    );
    if (!result.offloadedSnapshots) this.saidLong(began, chat, end, steps.length);
    await this.store.flushFailures(this.id);
    // Resolve accurate marks for snapshot chats.
    for (const s of snaps) {
      const step = steps.find((st) => st.node === s[0]);
      if (step) s[4] = await markFor(turns.get(step.turn)?.chat ?? chat);
    }
    if (result.offloadedSnapshots) {
      for (const [sn, upto, rows] of result.offloadedSnapshots) {
        const step = steps.find((s) => s.node === sn);
        if (!step || turns.get(step.turn)?.status === "open") continue;
        const of = turns.get(step.turn)?.chat ?? chat;
        snaps.push([sn, upto, rows, of, await markFor(of)]);
      }
    }
    this.store.hold(this.id, snaps);
    const folded: Folded = { node: end, state: result.state, notApplied: [...base.folded.notApplied, ...result.notApplied], rebased: [...base.folded.rebased, ...result.rebased] };
    this.store.keep(this.cacheKey(end), folded, result.upto, this.id, chat, mark);
    return folded;
  }

  private saidLong(began: number, chat: string, node: string, turns: number): void {
    const ms = Math.round(performance.now() - began);
    if (ms < LONG_FOLD_MS) return;
    this.store.log?.("A fold ran long.", { chat, node, turns, ms });
  }

  private async heldAt(node: string): Promise<{ folded: Folded; upto: number } | null> {
    const own = await this.db.get<{ chat: string; mark: string | null }>(
      `SELECT t.chat, m.mark FROM path_node n
       JOIN turn t ON t."user" = n."user" AND t.id = n.turn
       LEFT JOIN fold_mark m ON m."user" = t."user" AND m.chat = t.chat
       WHERE n."user" = ?1 AND n.key = ?2`,
      [this.id, node],
    );
    if (!own) return null;
    const hit = this.store.cached(this.cacheKey(node), await this.store.nodeMark(this.id, own.chat, node, own.mark ?? ""), own.mark ?? "");
    return hit ? { folded: hit.folded, upto: hit.upto } : null;
  }

  private async chatStartOf(turn: string): Promise<Folded> {
    const opener = await this.db.get<{ revision: string | null }>(
      'SELECT c.revision FROM turn t JOIN chat c ON c."user" = t."user" AND c.id = t.chat WHERE t."user" = ? AND t.id = ?',
      [this.id, turn],
    );
    return await this.initial(opener?.revision ?? null);
  }

  private async changesOf(turns: readonly string[]): Promise<Map<string, StoredChange[]>> {
    const byTurn = new Map<string, StoredChange[]>();
    if (turns.length === 0) return byTurn;
    const rows = await this.db.all<{ id: number; turn: string; op: string; lane: string; value: string; by: string | null; cite: string | null; applied: number; precision: string | null; standing: string | null; source: string | null; reality: string | null }>(
      `SELECT c.id, c.turn, c.op, c.lane, c.value, c.by, c.cite, c.applied, c.precision, c.standing, c.source, c.reality
       FROM change c
       WHERE c."user" = $1 AND c.turn = ANY(${pgTextArray("$2")}) AND c.job IS NULL
       ORDER BY c.turn, c.ord`,
      [this.id, JSON.stringify(turns)],
    );
    for (const c of rows) {
      const list = byTurn.get(c.turn) ?? [];
      list.push({ id: c.id, op: c.op, lane: c.lane as Lane, value: JSON.parse(c.value) as JsonValue, by: c.by, cite: c.cite === null ? null : (JSON.parse(c.cite) as JsonValue), applied: c.applied === 1, precision: c.precision as Precision | null, standing: c.standing as Standing | null, source: c.source as Source | null, reality: c.reality });
      byTurn.set(c.turn, list);
    }
    return byTurn;
  }

  private async jobsPlaced(node: string): Promise<Map<string, JobChange[]>> {
    return (await this.jobsAlong(await this.chainRows(node))).placed;
  }

  private async jobsAlong(path: readonly { key: string; turn: string; depth: number; created: number }[]): Promise<{ placed: Map<string, JobChange[]>; pending: JobChange[] }> {
    const placed = new Map<string, JobChange[]>();
    const pending: JobChange[] = [];
    if (path.length === 0) return { placed, pending };
    const jobs = await this.db.all<{ id: number; turn: string; op: string; lane: string; value: string; by: string | null; cite: string | null; applied: number; precision: string | null; standing: string | null; source: string | null; reality: string | null; ended: number }>(
      `SELECT c.id, c.turn, c.op, c.lane, c.value, c.by, c.cite, c.applied, c.precision, c.standing, c.source, c.reality, e.ended
       FROM change c
       JOIN job e ON e."user" = c."user" AND e.id = c.job AND e.ended IS NOT NULL
       WHERE c."user" = $1 AND c.job IS NOT NULL AND c.turn = ANY(${pgTextArray("$2")})
       ORDER BY c.id`,
      [this.id, JSON.stringify(path.map((p) => p.turn))],
    );
    const index = new Map(path.map((p, i) => [p.turn, i]));
    for (const c of jobs) {
      const i = index.get(c.turn);
      const started = i === undefined ? undefined : path[i];
      if (!started || i === undefined) continue;
      const before = path.slice(i + 1).find((p) => p.created > c.ended);
      const change: JobChange = { id: c.id, turn: c.turn, from: started.depth + 1, op: c.op, lane: c.lane as Lane, value: JSON.parse(c.value) as JsonValue, by: c.by, cite: c.cite === null ? null : (JSON.parse(c.cite) as JsonValue), applied: c.applied === 1, precision: c.precision as Precision | null, standing: c.standing as Standing | null, source: c.source as Source | null, reality: c.reality };
      const target = correctionTarget(change.cite);
      if (target !== undefined && !index.has(target)) change.away = { turns: [target], messages: [] };
      if (before) placed.set(before.key, [...(placed.get(before.key) ?? []), change]);
      else pending.push(change);
    }
    return { placed, pending };
  }

  private async jobsPending(path: readonly { key: string; turn: string; depth: number; created: number }[]): Promise<JobChange[]> {
    return path.length === 0 ? [] : (await this.jobsAlong(path)).pending;
  }

  async endJob(job: string): Promise<void> {
    const rows = await this.db.all<{ chat: string | null; turn: string }>(
      'SELECT DISTINCT chat, turn FROM change WHERE "user" = ?1 AND job = ?2',
      [this.id, job],
    );
    const chats = new Set<string>();
    for (const r of rows) {
      if (r.chat !== null) {
        for (const c of await this.withBranches(r.chat)) chats.add(c);
      } else {
        const turn = await this.turn(r.turn);
        if (turn !== null) {
          for (const c of await this.foldsThrough(turn)) chats.add(c);
        }
      }
    }
    const now = this.store.now();
    const later = await this.begunOrMadeFrom(now);
    await this.write([...chats], async () => {
      await this.db.run(
        'INSERT INTO job ("user", id, ended) VALUES (?, ?, ?) ON CONFLICT ("user", id) DO UPDATE SET ended = COALESCE(job.ended, excluded.ended)',
        [this.id, job, now],
      );
      if (later) await this.dropKept(await this.nodesDown('SELECT id FROM turn WHERE "user" = ?1 AND created >= ?2', now), "cache");
    }, later ? undefined : new Set<string>());
  }

  async jobsBefore(turnId: string): Promise<{ change: ChangeRow; applied: boolean; reports: Report[] }[]> {
    return (await this.changesBefore(turnId)).filter((c) => c.change.chat === null);
  }

  private async placedAt(turns: readonly Pick<TurnRow, "id" | "chat" | "node">[]): Promise<Map<string, { jobs: JobChange[]; owner: OwnerChange[] }>> {
    const out = new Map<string, { jobs: JobChange[]; owner: OwnerChange[] }>();
    if (turns.length === 0) return out;
    const ends = [...new Set(turns.map((t) => t.node))];
    const nodeRows = await this.db.all<{ key: string; prev: string | null; depth: number; turn: string; chat: string | null; created: number | null }>(
      `WITH RECURSIVE up(key, prev, depth, turn) AS (
         SELECT n.key, n.prev, n.depth, n.turn FROM path_node n
         WHERE n."user" = $1 AND n.key = ANY(${pgTextArray("$2")})
         UNION
         SELECT n.key, n.prev, n.depth, n.turn FROM up
         JOIN path_node n ON n."user" = $1 AND n.key = up.prev
       )
       SELECT up.key, up.prev, up.depth, up.turn, t.chat, t.created
       FROM up LEFT JOIN turn t ON t."user" = $1 AND t.id = up.turn`,
      [this.id, JSON.stringify(ends)],
    );
    const nodes = new Map(nodeRows.map((n) => [n.key, n]));
    type Kept = { key: string; turn: string; depth: number; chat: string; created: number };
    const kept = (key: string | null | undefined): Kept[] => {
      const n = key == null ? undefined : nodes.get(key);
      return n === undefined || n.chat === null || n.created === null ? [] : [{ key: n.key, turn: n.turn, depth: n.depth, chat: n.chat, created: n.created }];
    };
    const jobs = new Map<string, JobChange[]>();
    for (const end of ends.sort((a, b) => (nodes.get(b)?.depth ?? -1) - (nodes.get(a)?.depth ?? -1))) {
      if (jobs.has(end)) continue;
      const chain: Kept[] = [];
      const seen = new Set<string>();
      for (let at = nodes.get(end); at !== undefined && !seen.has(at.key); at = at.prev === null ? undefined : nodes.get(at.prev)) {
        seen.add(at.key);
        chain.push(...kept(at.key));
      }
      chain.sort((a, b) => a.depth - b.depth);
      const placed = (await this.jobsAlong(chain)).placed;
      jobs.set(end, placed.get(end) ?? []);
      for (const c of chain) if (!jobs.has(c.key)) jobs.set(c.key, placed.get(c.key) ?? []);
    }
    const owns = new Map<string, boolean>();
    const runs: { t: Pick<TurnRow, "id" | "chat" | "node">; run: Kept[] }[] = [];
    for (const t of turns) {
      let own = owns.get(t.chat);
      if (own === undefined) {
        own = await this.ownerIn(t.chat);
        owns.set(t.chat, own);
      }
      if (own) runs.push({ t, run: [...kept(nodes.get(t.node)?.prev), ...kept(t.node)].sort((a, b) => a.depth - b.depth) });
    }
    const place = runs.length === 0 ? null : await this.ownerPlacer(runs.flatMap(({ run }) => run.map((s) => s.chat)));
    for (const t of turns) out.set(t.id, { jobs: jobs.get(t.node) ?? [], owner: [] });
    for (const { t, run } of runs) out.set(t.id, { jobs: jobs.get(t.node) ?? [], owner: place?.(run, run.length > 1, null).before.get(t.node) ?? [] });
    return out;
  }

  async placedAlong(turns: readonly string[]): Promise<Map<string, ChangeRow[]>> {
    const rows: TurnRow[] = [];
    for (const id of new Set(turns)) rows.push(await this.turnToWrite(id));
    const placed = await this.placedAt(rows);
    const ids = [...placed.values()].flatMap((p) => [...p.jobs, ...p.owner].map((c) => c.id));
    const fetched = ids.length === 0
      ? []
      : await this.db.all<ChangeDb>(
          `SELECT * FROM change WHERE "user" = $1 AND id = ANY(${pgBigintArray("$2")})`,
          [this.id, JSON.stringify(ids)],
        );
    const byId = new Map(fetched.map((r) => [r.id, changeOf(r)] as const));
    const out = new Map<string, ChangeRow[]>();
    for (const t of rows) {
      const list: ChangeRow[] = [];
      for (const c of [...(placed.get(t.id)?.jobs ?? []), ...(placed.get(t.id)?.owner ?? [])]) {
        list.push(byId.get(c.id) ?? (await this.changeOrThrow(c.id)));
      }
      out.set(t.id, list);
    }
    return out;
  }

  async changesBefore(turnId: string): Promise<{ change: ChangeRow; about: string[]; applied: boolean; reports: Report[] }[]> {
    const t = await this.turnToWrite(turnId);
    const { jobs, owner } = (await this.placedAt([t])).get(t.id) ?? { jobs: [], owner: [] };
    const placed = [...jobs, ...owner];
    if (placed.length === 0) return [];
    const missed = new Map((await this.stateAt(t.id)).notApplied.map((n) => [n.change, n.reports]));
    const out: { change: ChangeRow; about: string[]; applied: boolean; reports: Report[] }[] = [];
    for (const c of placed) {
      const change = await this.changeOrThrow(c.id);
      out.push({ change, about: aboutOf(this.store.env, change.op, change.value), applied: !missed.has(c.id), reports: missed.get(c.id) ?? [] });
    }
    return out;
  }

  async unsettledOf(chat: string, turnId: string | null, next?: string, trailing?: HeadRead["placed"]): Promise<UnsettledChange[]> {
    const t = turnId === null ? null : await this.turnToWrite(turnId);
    const row = await this.chatOrThrow(chat);
    let upto = next;
    if (upto === undefined && t !== null) {
      const onPath = pathOf(row.path).flatMap((e) => (e.turn === null ? [] : [e.turn]));
      const at = onPath.indexOf(t.id);
      upto =
        (at >= 0 ? onPath[at + 1] : undefined) ??
        (await this.db.get<{ id: string }>(
          'SELECT id FROM turn WHERE "user" = ? AND chat = ? AND parent = ? AND status <> \'joined\' ORDER BY created DESC LIMIT 1',
          [this.id, chat, t.id],
        ))?.id;
    }
    const placed: { change: ChangeRow; applied: boolean; reports: Report[] }[] = upto !== undefined
      ? await this.changesBefore(upto)
      : t !== null && row.head === t.node
        ? trailing ?? (await this.trailingAfter(row, t))
        : [];
    const env = this.store.env;
    const out: UnsettledChange[] = [];
    const consider = (change: ChangeRow, turn: string | null, applied: boolean, reports: readonly Report[]): void => {
      if (!bySomeone(change) || change.op === "cast.observe") return;
      const why: UnsettledWhy[] = [];
      if (change.reports.length > 0 || reports.length > 0) why.push("reported");
      if (!applied) why.push("not_applied");
      if (why.length === 0) return;
      out.push({ change: shownChange(reports.length === 0 ? change : { ...change, reports: [...change.reports, ...reports] }), turn, about: aboutOf(env, change.op, change.value), why });
    };
    if (t !== null) for (const c of await this.changes(t.id)) if (c.job === null) consider(c, t.id, c.applied, []);
    for (const p of placed) consider(p.change, null, p.applied, p.reports);
    return out;
  }

  async ownerChanges(chat: string): Promise<ChangeRow[]> {
    const rows = await this.db.all<ChangeDb>('SELECT * FROM change WHERE "user" = ? AND chat = ? ORDER BY ord', [this.id, chat]);
    return rows.map(changeOf);
  }

  private async trailingAfter(row: ChatDb, t: TurnRow): Promise<{ change: ChangeRow; applied: boolean; reports: Report[] }[]> {
    if (row.head === null || row.head !== t.node) return [];
    const path = await this.chainRows(row.head);
    const ids = [...(await this.jobsPending(path)), ...((await this.ownerIn(row.id)) ? (await this.placeOwner(path, false, row.id)).after : [])].map((c) => c.id);
    if (ids.length === 0) return [];
    const missed = new Map((await this.withOwner(row.id, row.head, row.revision, true)).notApplied.map((n) => [n.change, n.reports]));
    const out: { change: ChangeRow; applied: boolean; reports: Report[] }[] = [];
    for (const id of ids) {
      out.push({ change: await this.changeOrThrow(id), applied: !missed.has(id), reports: missed.get(id) ?? [] });
    }
    return out;
  }

  async afterHead(chat: string): Promise<HeadRead> {
    const row = await this.chatRead(chat);
    const state = await this.withOwner(chat, row.head, row.revision, true);
    await this.loadWorld(state.state.world.revision);
    const view = this.store.viewOf(state.state);
    if (row.head === null) return { turn: null, state, view, placed: [] };
    const turn = (await this.db.get<{ turn: string }>('SELECT turn FROM path_node WHERE "user" = ? AND key = ?', [this.id, row.head]))?.turn ?? null;
    const hasOwner = await this.ownerIn(chat);
    if (!hasOwner && (!turn || !(await this.jobEndedSince(turn)))) return { turn, state, view, placed: [] };
    const path = await this.chainRows(row.head);
    const ids = [...(await this.jobsPending(path)), ...(hasOwner ? (await this.placeOwner(path, false, chat)).after : [])].map((c) => c.id);
    const missed = new Map(state.notApplied.map((n) => [n.change, n.reports]));
    const placed: HeadRead["placed"] = [];
    for (const id of ids) {
      const change = await this.changeOrThrow(id);
      placed.push({ change, about: aboutOf(this.store.env, change.op, change.value), applied: !missed.has(id), reports: missed.get(id) ?? [] });
    }
    return { turn, state, view, placed };
  }

  // ------------------------------------------------------------ sessions

  async openSession(input: { chat: string; scene: string; turn: string }): Promise<SessionRow> {
    await this.chatOrThrow(input.chat);
    await this.turnToWrite(input.turn);
    const id = crypto.randomUUID();
    await this.write(false, async () => {
      await this.db.run(
        'INSERT INTO session ("user", id, chat, scene, opened_by) VALUES (?, ?, ?, ?, ?)',
        [this.id, id, input.chat, input.scene, input.turn],
      );
    });
    return (await this.session(id)) as SessionRow;
  }

  async closeSession(id: string, turn: string): Promise<SessionRow> {
    if (!(await this.session(id))) throw new StoreInputError(`no session ${id}`);
    await this.turnToWrite(turn);
    await this.write(false, async () => {
      await this.db.run('UPDATE session SET closed_by = ? WHERE "user" = ? AND id = ?', [turn, this.id, id]);
    });
    return (await this.session(id)) as SessionRow;
  }

  async session(id: string): Promise<SessionRow | null> {
    const r = await this.db.get<{ id: string; chat: string; scene: string; opened_by: string; closed_by: string | null }>(
      'SELECT id, chat, scene, opened_by, closed_by FROM session WHERE "user" = ? AND id = ?',
      [this.id, id],
    );
    return r ? { id: r.id, chat: r.chat, scene: r.scene, openedBy: r.opened_by, closedBy: r.closed_by } : null;
  }

  async sessions(chat: string): Promise<SessionRow[]> {
    const rows = await this.db.all<{ id: string; chat: string; scene: string; opened_by: string; closed_by: string | null }>(
      `SELECT s.id, s.chat, s.scene, s.opened_by, s.closed_by
       FROM session s
       LEFT JOIN turn t ON t."user" = s."user" AND t.id = s.opened_by
       WHERE s."user" = ? AND s.chat = ?
       ORDER BY COALESCE(t.created, 0) ASC, s.id ASC`,
      [this.id, chat],
    );
    return rows.map((r) => ({ id: r.id, chat: r.chat, scene: r.scene, openedBy: r.opened_by, closedBy: r.closed_by }));
  }

  // ------------------------------------------------------------ worlds

  get worlds(): UserWorlds {
    return new UserWorlds(() => this.store.db, this.id, (fn) => this.write(false, fn), this.store.now, (change) => this.store.worldChanged(change));
  }

  async putWorld(revision: RevisionId, doc: WorldDoc): Promise<boolean> {
    return (await this.worlds.putRevision(doc.id, JSON.stringify(doc), revision)).added;
  }

  async worldDoc(revision: RevisionId): Promise<WorldDoc | null> {
    return await this.worlds.doc(revision);
  }

  async worldRevisions(world?: WorldId): Promise<WorldRevisionRow[]> {
    return await this.worlds.revisions(world);
  }

  async copyMigratedWorlds(): Promise<{ added: number; held: number; unreadable: { world: WorldId; revision: RevisionId }[] }> {
    return await this.worlds.copyCarried();
  }

  // ------------------------------------------------------------ undo and the review card

  async undoStamp(chat: string): Promise<string> {
    const row = await this.db.get<{ head: string | null; revision: string | null; last: number | null }>(
      'SELECT head, revision, (SELECT max(id) FROM change WHERE "user" = ?1 AND chat = ?2) AS last FROM chat WHERE "user" = ?1 AND id = ?2 AND deleted IS NULL',
      [this.id, chat],
    );
    return row ? JSON.stringify([row.head, row.revision, row.last, await this.store.markOf(this.id, chat)]) : "";
  }

  async checkedMembers(ids: readonly number[]): Promise<ChangeRow[] | null> {
    if (ids.length === 0) return [];
    const rows = await this.db.all<ChangeDb>(
      `SELECT * FROM change WHERE "user" = $1 AND id = ANY(${pgBigintArray("$2")})`,
      [this.id, JSON.stringify(ids)],
    );
    if (rows.length !== ids.length) return null;
    try {
      const members = rows.map(changeOf);
      return members.every((c) => validStoredChange(c, this.store.env.areas)) ? members : null;
    } catch {
      return null;
    }
  }

  async projectChanges(read: ChangeRead): Promise<ChangeResult> {
    if (read.kind === "words") return { kind: "words", ...(await changeLines(this.store, this.id, read.ids, read.bytes)) };
    const { chat, members, limits } = read;
    const stamp = await this.undoStamp(chat);
    const refuse = (left: Report[]): ChangeResult => ({ kind: "undo", plan: { chat, stamp, left, inputs: [], outcomes: [] } });
    const oversized = () => refuse([{ code: "not_reversible", values: { reason: "oversize" } }]);
    if (!members.length || members.length > limits.members) return oversized();
    const unit = (await this.checkedMembers(members))?.sort((a, b) => a.ord - b.ord);
    if (!unit) return refuse([{ code: "not_reversible", values: { reason: "malformed" } }]);
    const first = unit[0]!;
    const problem = (code: string) => refuse([{ code, values: { change: first.id, op: first.op } }]);
    if (!stamp || unit.some((c) => !c.applied || c.reality !== first.reality || c.chat !== first.chat || c.turn !== first.turn || c.job !== null)) return problem("not_on_path");
    const head = await this.headState(chat);
    const missed = new Set(head.notApplied.map((m) => m.change));
    if (unit.some((c) => missed.has(c.id))) return problem("not_on_path");
    const placement = await this.undoPlacement(chat, unit, missed);
    if (!placement) return problem("not_on_path");
    const was = inReality(placement.before, first.reality);
    const now = inReality(head.state, first.reality);
    if (!was || !now) return problem("unknown_reality");
    const { env } = await this.store.prepareFoldContext(this.id, was, unit, now);
    const plan = reversal(unit, was, now, env, placement.later, true);
    if (plan.left.length) return plan.left.length > limits.members || Buffer.byteLength(JSON.stringify(plan.left)) > limits.bytes ? oversized() : refuse(plan.left);
    if (plan.inputs.length > limits.members) return oversized();
    if (!plan.inputs.length) return problem("not_reversible");
    const given: ChangeInput[] = plan.inputs.map((i) => ({
      ...i,
      by: "player",
      source: "player",
      reality: first.reality,
      cite: { ...(isRecord(i.cite) ? i.cite : {}), undoes: first.id },
    }));
    if (Buffer.byteLength(JSON.stringify(given)) > limits.bytes) return oversized();
    const { inputs, outcomes, slices } = await this.checkOwner(chat, given, null);
    if (inputs.length > limits.members || Buffer.byteLength(JSON.stringify({ inputs, outcomes })) > limits.bytes) return oversized();
    if (slices.size || outcomes.length !== inputs.length || outcomes.some((o) => !o.applied)) return problem("not_reversible");
    return { kind: "undo", plan: { chat, stamp, inputs, outcomes, left: [] } };
  }

  private async undoPlacement(chat: string, unit: ChangeRow[], missed: ReadonlySet<number>) {
    const first = unit[0]!;
    const row = await this.chatOrThrow(chat);
    const path = row.head === null ? [] : await this.chainRows(row.head);
    const owners = await this.placeOwner(path, false, chat);
    const jobs = (await this.jobsAlong(path)).placed;
    const source = first.chat === null ? await this.turnOrThrow(first.turn) : null;
    if (source && (source.chat !== chat || source.status === "open" || source.status === "joined" || !pathOf(row.path).some((e) => e.turn === source.id && e.own && e.node === source.node))) return null;
    if (!source && first.chat !== chat) return null;

    let before: StoreState | undefined;
    const later: StoredChange[] = [];
    const after = (list: readonly StoredChange[], start = 0) => {
      for (let i = start; i < list.length; i++) {
        const change = list[i]!;
        if (!change.applied || missed.has(change.id)) continue;
        if ((change.reality ?? FIRST_REALITY) === first.reality || this.store.env.areas?.of(change.op)) later.push(change);
      }
    };
    for (let i = 0; i <= path.length; i++) {
      const step = path[i];
      const placed = step ? owners.before.get(step.key) ?? [] : owners.after;
      const work = step ? jobs.get(step.key) ?? [] : [];
      if (before) {
        after(work);
        after(placed);
        if (step) after((await this.changesOf([step.turn])).get(step.turn) ?? []);
        continue;
      }
      if (source && step?.key !== source.node) continue;
      const list = source ? (await this.changesOf([source.id])).get(source.id) ?? [] : placed;
      const at = list.findIndex((c) => c.id === first.id);
      if (at < 0) continue;
      if (unit.some((c, j) => list[at + j]?.id !== c.id)) return null;
      const prev = path[i - 1];
      const base = prev ? await this.foldNode(prev.key) : null;
      const startState = base?.folded ?? (await this.initial(row.revision));
      before = draft(startState.state);
      if (step) {
        const changes = (await this.changesOf([step.turn])).get(step.turn) ?? [];
        const prefix = source ? changes.slice(0, at) : [];
        if (prefix.some((c) => missed.has(c.id))) return null;
        const context = await this.store.prepareFoldContext(this.id, before, [...prefix, ...work, ...placed]);
        const folded = foldSteps(context.env, { state: before, upto: base?.upto ?? 0 }, [{
          node: step.key,
          turn: step.turn,
          n: step.depth + 1,
          own: true,
          changes: prefix,
          jobs: work,
          owner: source ? placed : placed.slice(0, at),
        }]);
        await this.store.flushFailures(this.id);
        if (folded.notApplied.length) return null;
        after(list, at + unit.length);
        if (!source) after(changes);
      } else {
        const context = await this.store.prepareFoldContext(this.id, before, placed);
        if (applyOwner(context.env, before, placed.slice(0, at), (prev?.depth ?? -1) + 2).length) return null;
        await this.store.flushFailures(this.id);
        after(list, at + unit.length);
      }
    }
    return before ? { before, later } : null;
  }

  async commitUndo(plan: PreparedUndo): Promise<{ changes: { id: number }[]; left: Report[] }> {
    if (!this.db.inTransaction || !plan.stamp || (await this.undoStamp(plan.chat)) !== plan.stamp) {
      return { changes: [], left: [{ code: "changed_since" }] };
    }
    if (plan.left.length || !plan.inputs.length) return { changes: [], left: plan.left };
    const ids = await this.appendOwner(plan.chat, plan.inputs, plan.outcomes, null, new Map());
    return { changes: ids.map((id) => ({ id })), left: [] };
  }

  async change(id: number): Promise<ChangeRow | null> {
    const r = await this.db.get<ChangeDb>('SELECT * FROM change WHERE "user" = ? AND id = ?', [this.id, id]);
    return r ? changeOf(r) : null;
  }

  private async changeOrThrow(id: number): Promise<ChangeRow> {
    const c = await this.change(id);
    if (c === null) throw new StoreInputError(`no change ${id}`);
    return c;
  }

  private async undoPlan(c: ChangeRow, turn: TurnRow | null, own: readonly ChangeRow[], limits?: ChangeLimits, items?: ItemProof): Promise<{ plan: UndoPlan; chat: string | null }> {
    const offPath = { plan: { inputs: [], left: [{ code: "not_on_path", values: { change: c.id, op: c.op } }] }, chat: null };
    const group = isRecord(c.value) && typeof c.value.group === "string" ? c.value.group : null;
    const refused = { plan: { inputs: [], left: [{ code: "not_reversible", values: { change: c.id, op: c.op } }] }, chat: null };
    const tapped = turn === null && isRecord(c.cite) && typeof c.cite.tap === "string";
    let proof: ChangeUnit | undefined;
    if (turn === null && (this.store.ownerUnit || tapped)) {
      proof = this.store.ownerUnit
        ? await this.store.ownerUnit(this.id, c.id, limits)
        : (await changeUnits(this.db, this.id, [c.id], limits)).units.get(c.id);
      if (!proof || proof.issue) return refused;
      if (proof.undone) return { plan: { inputs: [], left: [] }, chat: null };
    }
    const selected = proof ? new Set(proof.members) : null;
    const unit = selected
      ? own.filter((x) => selected.has(x.id))
      : group === null
        ? [c]
        : own.filter((x) => isRecord(x.value) && x.value.group === group);
    if ((!selected && turn === null && unit.length > 1) || (selected && (!selected.has(c.id) || unit.length !== selected.size)) || unit.some((x) => x.reality !== c.reality || x.job !== c.job || !validStoredChange(x, this.store.env.areas))) return refused;
    const first = unit[0] ?? c;
    const reverse = async (before: StoreState, now: StoreState, later: readonly ChangeRow[] = []): Promise<UndoPlan> => {
      const was = inReality(before, first.reality);
      const is = inReality(now, first.reality);
      if (was === undefined || is === undefined) return { inputs: [], left: [{ code: "unknown_reality", values: { change: c.id, op: c.op, reality: first.reality } }] };
      const { env } = await this.store.prepareFoldContext(this.id, was, unit, is);
      if (!items) return reversal(unit, was, is, env, later);
      const owners = tapped && selected ? items(unit, was.world) : null;
      if (!owners || unit.some((x) => !owners.has(x.id))) return refused.plan;
      return reversal(unit, was, is, env, later, false, owners);
    };
    if (turn === null) {
      const chat = c.chat ?? "";
      const before = await this.ownerBefore(chat, first.id);
      const members = selected ?? new Set(unit.map((x) => x.id));
      const later = own.filter((x) => x.ord > first.ord && !members.has(x.id) && (x.reality === first.reality || this.store.env.areas?.of(x.op)));
      return before === null ? offPath : { plan: await reverse(before, (await this.headState(chat)).state, later), chat };
    }
    const chat = await this.chatOrThrow(turn.chat);
    if (!pathOf(chat.path).some((e) => e.turn === turn.id && e.own && e.node === turn.node)) return offPath;
    const before = draft((await this.startOf(turn.id)).state);
    const earlier = own.filter((x) => x.applied && x.job === null && x.ord < first.ord);
    const context = await this.store.prepareFoldContext(this.id, before, earlier);
    applyUnchecked(context.env, before, earlier.map((x): Item => ({ op: x.op, value: x.value, turn: turn.id, n: turn.depth + 1, by: x.by, cite: x.cite, change: x.id, precision: x.precision, standing: x.standing, source: x.source, reality: x.reality })));
    await this.store.flushFailures(this.id);
    const members = new Set(unit.map((x) => x.id));
    const later = own.filter((x) => x.ord > first.ord && x.job === null && (x.reality === first.reality || this.store.env.areas?.of(x.op)) && !members.has(x.id));
    return { plan: await reverse(before, (await this.headState(chat.id)).state, later), chat: chat.id };
  }

  private async ownerBefore(chat: string, first: number): Promise<StoreState | null> {
    const row = await this.chatOrThrow(chat);
    const run = row.head === null ? [] : await this.chainRows(row.head);
    const { before, after } = await this.placeOwner(run, false, chat);
    for (const [i, s] of run.entries()) {
      const list = before.get(s.key) ?? [];
      const k = list.findIndex((x) => x.id === first);
      if (k < 0) continue;
      const prev = run[i - 1];
      const base = prev === undefined ? await this.initial(row.revision) : (await this.foldNode(prev.key)).folded;
      const state = draft(base.state);
      const jobsHere = (await this.jobsPlaced(s.key)).get(s.key) ?? [];
      const ownerSlice = list.slice(0, k);
      const context = await this.store.prepareFoldContext(this.id, state, [...jobsHere, ...ownerSlice]);
      foldSteps(context.env, { state, upto: 0 }, [{ node: s.key, turn: s.turn, n: s.depth + 1, own: true, changes: [], jobs: jobsHere, owner: ownerSlice }]);
      await this.store.flushFailures(this.id);
      return state;
    }
    const k = after.findIndex((x) => x.id === first);
    if (k < 0) return null;
    const base = row.head === null ? await this.initial(row.revision) : (await this.foldNode(row.head)).folded;
    const state = draft(base.state);
    const ownerSlice = after.slice(0, k);
    const context = await this.store.prepareFoldContext(this.id, state, ownerSlice);
    applyOwner(context.env, state, ownerSlice, (run.at(-1)?.depth ?? -1) + 2);
    await this.store.flushFailures(this.id);
    return state;
  }

  async undo(changeIds: number | readonly number[], by: string | null = "player", limits?: ChangeLimits, items?: ItemProof): Promise<{ changes: ChangeRow[]; left: Report[] }> {
    const changes: ChangeRow[] = [];
    const left: Report[] = [];
    for (const id of typeof changeIds === "number" ? [changeIds] : changeIds) {
      const c = await this.changeOrThrow(id);
      const turn = c.chat === null ? await this.turnOrThrow(c.turn) : null;
      if (turn?.status === "open") throw new StoreInputError(`change ${id} is staged in an open turn: dropStaged takes it back`);
      const own = turn === null ? await this.ownerChanges(c.chat ?? "") : await this.changes(turn.id);
      const { plan, chat } = await this.undoPlan(c, turn, own, limits, items);
      left.push(...plan.left);
      if (chat === null || plan.inputs.length === 0) continue;
      const added = await this.addOwnerChanges(
        chat,
        plan.inputs.map((i, index): ChangeInput => ({
          ...i,
          by,
          source: "player",
          cite: { ...(isRecord(i.cite) ? i.cite : {}), undoes: plan.origins?.[index] ?? id },
          reality: c.reality,
        })),
      );
      changes.push(...added.changes);
    }
    return { changes: changes.map(shownChange), left };
  }

  async undoPreview(changeId: number, limits?: ChangeLimits): Promise<{ ops: string[]; left: Report[] }> {
    const c = await this.changeOrThrow(changeId);
    const turn = c.chat === null ? await this.turnOrThrow(c.turn) : null;
    if (turn?.status === "open") return { ops: [], left: [{ code: "staged", values: { change: c.id, op: c.op } }] };
    const { plan } = await this.undoPlan(c, turn, turn === null ? await this.ownerChanges(c.chat ?? "") : await this.changes(turn.id), limits);
    return { ops: plan.inputs.map((i) => i.op), left: plan.left };
  }

  async reviewCard(turnId: string | TurnRow): Promise<{ lane: Lane; changes: { change: ChangeRow; undo: { ops: string[]; left: Report[] }; undoneBy: number[] }[] }[]> {
    const turn = typeof turnId === "string" ? await this.turnToWrite(turnId) : turnId;
    const own = await this.changes(turn.id);
    if (!own.some(row => row.op !== "cast.observe")) return [];
    const plans = new Map<number, UndoPlan>();
    const planChanges = async () => {
      if (turn.status === "open" || turn.status === "dropped") return;
      const path = await this.path(turn.chat);
      if (!path.some(e => e.turn === turn.id && e.own && e.node === turn.node)) return;
      const [start, head] = await Promise.all([this.startOf(turn.id), this.headState(turn.chat)]);
      const before = draft(start.state);
      const { env } = await this.store.prepareFoldContext(this.id, before, own, head.state);
      const reverse = turnReversals(own, env);
      for (const c of own) {
        const unit = reverse.unit(c);
        if (unit[0] === c) {
          const invalid = unit.some(x => x.reality !== c.reality || x.job !== c.job || !validStoredChange(x, env.areas));
          const was = inReality(before, c.reality), now = inReality(head.state, c.reality);
          const plan = !invalid && was && now ? reverse.plan(unit, was, now) : undefined;
          for (const row of unit) plans.set(row.id, plan ?? { inputs: [], left: [{
            code: invalid ? "not_reversible" : "unknown_reality",
            values: { change: row.id, op: row.op, ...(invalid ? {} : { reality: c.reality }) },
          }] });
        }
        if (c.applied && c.job === null) applyUnchecked(env, before, [{ ...c, turn: turn.id, n: turn.depth + 1, change: c.id }]);
      }
      await this.store.flushFailures(this.id);
    };
    const [undoneRows] = await Promise.all([this.db.all<{ id: number; undoes: number }>(
      `SELECT c.id, rpe_change_undoes(c.cite) AS undoes FROM change c
       WHERE c."user" = $1 AND rpe_change_undoes(c.cite) IS NOT NULL
         AND rpe_change_undoes(c.cite) = ANY(${pgBigintArray("$3")})
         AND (c.chat = $2 OR (c.chat IS NULL AND EXISTS (
           SELECT 1 FROM turn t WHERE t."user" = c."user" AND t.id = c.turn AND t.chat = $2)))
       ORDER BY c.id`,
      [this.id, turn.chat, JSON.stringify(own.map(row => row.id))],
    ), planChanges()]);
    const undone = new Map<number, number[]>();
    for (const r of undoneRows) undone.set(r.undoes, [...(undone.get(r.undoes) ?? []), r.id]);
    const out: { lane: Lane; changes: { change: ChangeRow; undo: { ops: string[]; left: Report[] }; undoneBy: number[] }[] }[] = [];
    for (const lane of LANES) {
      const entries: { change: ChangeRow; undo: { ops: string[]; left: Report[] }; undoneBy: number[] }[] = [];
      for (const change of own) {
        if (change.lane !== lane || change.op === "cast.observe") continue;
        const plan = plans.get(change.id) ?? { inputs: [], left: [{
          code: turn.status === "open" ? "staged" : "not_on_path", values: { change: change.id, op: change.op },
        }] };
        entries.push({ change: shownChange(change), undo: { ops: plan.inputs.map((i) => i.op), left: plan.left }, undoneBy: undone.get(change.id) ?? [] });
      }
      if (entries.length > 0) out.push({ lane, changes: entries });
    }
    return out;
  }

  // ------------------------------------------------------------ the tree view

  async view(chat: string): Promise<TreeView> {
    const { state } = await this.projectedHead(chat);
    await this.loadWorld(state.world.revision);
    return this.store.viewOf(state);
  }

  async viewAt(turn: string): Promise<TreeView> {
    const { state } = await this.stateAt(turn);
    await this.loadWorld(state.world.revision);
    return this.store.viewOf(state);
  }

  async viewFor(turn: string, job: string | null): Promise<TreeView> {
    const { state } = await this.stateFor(turn, job);
    await this.loadWorld(state.world.revision);
    return this.store.viewOf(state);
  }

  viewIn(state: StoreState): TreeView {
    return this.store.viewOf(state);
  }

  async headFor(chat: string, job: string | null): Promise<Folded> {
    if (job === null) return await this.projectedHead(chat);
    const base = await this.headState(chat);
    const mine = (await this.db.all<ChangeDb>(
      'SELECT * FROM change WHERE "user" = ? AND chat = ? AND job = ? AND applied = 1 ORDER BY ord',
      [this.id, chat, job],
    )).map(changeOf);
    if (mine.length === 0) return base;
    const head = (await this.chatOrThrow(chat)).head;
    const n = head === null ? 1 : ((await this.db.get<{ depth: number }>('SELECT depth FROM path_node WHERE "user" = ? AND key = ?', [this.id, head]))?.depth ?? -1) + 2;
    const context = await this.store.prepareFoldContext(this.id, base.state, mine);
    const state = draft(base.state);
    applyChecked(context.env, state, mine.map((c): Item => ({ op: c.op, value: c.value, turn: "", n, by: c.by, cite: c.cite, change: c.id, precision: c.precision, standing: c.standing, source: c.source, reality: c.reality })), new Set());
    await this.store.flushFailures(this.id);
    return { ...base, state };
  }

  async viewHeadFor(chat: string, job: string | null): Promise<TreeView> {
    const { state } = await this.headFor(chat, job);
    await this.loadWorld(state.world.revision);
    return this.store.viewOf(state);
  }

  async playsWorld(chat: string, world: WorldId): Promise<boolean> {
    await this.chatOrThrow(chat);
    return await this.write(false, async () => {
      const res = await this.db.run('UPDATE chat SET world = ? WHERE "user" = ? AND id = ? AND world IS NULL', [world, this.id, chat]);
      return res.changes > 0;
    });
  }

  async forgetWorld(world: WorldId): Promise<string[]> {
    return await this.write(false, async () => {
      const rows = await this.db.all<{ id: string }>(
        'UPDATE chat SET world = NULL WHERE "user" = ? AND world = ? AND deleted IS NULL RETURNING id',
        [this.id, world],
      );
      return rows.map((row) => row.id);
    });
  }
}
