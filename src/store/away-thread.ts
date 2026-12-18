// The thread's half of a long fold (`away.ts`): it opens the database file to read, builds a store as the sending one was built (the
// shipped packs, the areas it was given, the same fingerprint, snapshot spacing and walk limits), folds the job as the store folds,
// and answers with what that fold held and found worth storing. It writes nothing: its connection reads alone, and each job is one
// read transaction, so a fold sees the rows as they stood when it began however the writer goes on.

import { prepare } from "./projections/maintain";
import { Database } from "bun:sqlite";
import { createRegistry } from "../engine/registry-impl";
import { ALL_PACKS } from "../packs/index";
import type { AwayFailure, FoldDone, FoldJob, StoreBrief } from "./away";
import type { StoreArea } from "./areas";
import { openStore, type Store } from "./store";
import { type StoreState, JoinedTurnError, StoreInputError } from "./types";
import { storedWorlds } from "./worlds";

interface Open {
  key: string;
  db: Database;
  store: Store;
  failures: AwayFailure[];
  logs: FoldDone["logs"];
  head?: { key: string; state: StoreState };
}

/** Close the thread's read-only database connection and drop its `storedWorlds` cache once idle this long. */
const IDLE_CLOSE_MS = 30_000;

/** The store this thread folds with: one for the file and brief it was last asked for. */
let open: Open | null = null;
let idleTimer: Timer | null = null;

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function scheduleIdleClose(ms: number): void {
  clearIdleTimer();
  idleTimer = setTimeout(() => {
    idleTimer = null;
    open?.db.close();
    open = null;
  }, ms);
  idleTimer.unref?.();
}

function storeFor(brief: StoreBrief, areas: readonly StoreArea[]): Open {
  const key = JSON.stringify(brief);
  if (open !== null && open.key === key) return open;
  clearIdleTimer();
  open?.db.close();
  open = null;
  const db = new Database(brief.path, { readonly: true });
  db.run("PRAGMA query_only = ON");
  const failures: AwayFailure[] = [];
  const logs: FoldDone["logs"] = [];
  const store = openStore({
    db,
    registry: createRegistry(ALL_PACKS),
    worlds: storedWorlds(db),
    areas,
    snapshotEvery: brief.snapshotEvery,
    statesPerChat: brief.statesPerChat,
    snapshotsHeld: brief.snapshotsHeld,
    onWorker: true,
    ...(brief.fingerprint === undefined ? {} : { fingerprint: brief.fingerprint }),
    ...(brief.kindChain === undefined ? {} : { kindChain: brief.kindChain }),
    ...(brief.holderDepth === undefined ? {} : { holderDepth: brief.holderDepth }),
    ...(brief.visitDepth === undefined ? {} : { visitDepth: brief.visitDepth }),
    handlerFailed: (f) => failures.push({ op: f.op, message: f.error instanceof Error ? f.error.message : String(f.error), user: f.user, ...(f.chat === undefined ? {} : { chat: f.chat }), turn: f.turn, change: f.change }),
    log: (message, data) => logs.push({ message, data }),
  });
  open = { key, db, store, failures, logs };
  return open;
}

/**
 * Runs one long fold on this thread: the states it asked for (never the chat's start or another made on the way), the snapshots it found
 * worth storing, and what it said. After it, this thread's store holds nothing but its world documents (`storedWorlds`, `store.worldsKept`),
 * and its read-only database connection closes automatically after `idleCloseMs` (30 s by default) without another fold.
 */
export function foldAway(input: { brief: StoreBrief; job: FoldJob }, areas: readonly StoreArea[], idleCloseMs = IDLE_CLOSE_MS): FoldDone {
  return snapshot(input.brief, areas, idleCloseMs, ({ store, failures, logs }) => {
    try {
      if ("project" in input.job && input.job.project) {
        const rows = prepare(store, input.job.user, input.job.head);
        return { rows, folds: [], held: [], failures: [...failures], logs: [...logs] };
      }
      if ("changes" in input.job) {
        const projection = store.user(input.job.user).projectChanges(input.job.changes);
        return { projection, folds: [], held: [], failures: [...failures], logs: [...logs] };
      }
      const taken = store.user(input.job.user).foldJob(input.job);
      return { folds: store.takeFolds(input.job.user, taken), held: store.takeHeld(input.job.user), failures: [...failures], logs: [...logs] };
    } catch (error) {
      if (error instanceof JoinedTurnError) {
        return { folds: [], held: [], failures: [...failures], logs: [...logs], refused: { kind: "joined", turn: error.turn, joined: error.joined } };
      }
      if (error instanceof StoreInputError) {
        return { folds: [], held: [], failures: [...failures], logs: [...logs], refused: { kind: "input", message: error.message } };
      }
      throw error;
    }
  });
}

/** Project a page in the fold worker's transaction. Keep just the last immutable head
 * until idle close. A path move, revision, owner edit or fold mark invalidates it. */
export function projectAway<T>(input: { brief: StoreBrief; user: string; chat: string }, areas: readonly StoreArea[],
  read: (store: Store, head: () => StoreState) => T): T {
  return snapshot(input.brief, areas, IDLE_CLOSE_MS, (opened) => {
    const { store, failures } = opened;
    const s = store.user(input.user);
    const value = read(store, () => {
      const stamp = s.undoStamp(input.chat);
      const key = JSON.stringify([input.user, input.chat, stamp]);
      if (stamp && opened.head?.key === key) return opened.head.state;
      const state = s.headState(input.chat).state;
      if (stamp && !failures.length) opened.head = { key, state };
      return state;
    });
    if (failures.length) throw new StoreInputError("The page's state could not be read.");
    return value;
  });
}

function snapshot<T>(brief: StoreBrief, areas: readonly StoreArea[], idleCloseMs: number, read: (opened: Open) => T): T {
  clearIdleTimer();
  const opened = storeFor(brief, areas);
  const { db, store, failures, logs } = opened;
  failures.length = 0;
  logs.length = 0;
  db.run("BEGIN");
  try {
    return read(opened);
  } finally {
    failures.length = 0;
    logs.length = 0;
    try {
      if (db.inTransaction) db.run("ROLLBACK");
    } catch {
      try {
        db.close();
      } catch {
        // Ignore close errors on a broken connection; the next job opens a fresh one.
      }
      if (open?.db === db) open = null;
    }
    // What this thread held is the sender's now; a state kept here would outlive the rows it was folded from.
    store.dropCaches();
    if (open !== null) scheduleIdleClose(idleCloseMs);
  }
}
