// Pure data types for offloaded CPU-only folds and change projections (plan 4.1.1.3 W2).
// Under native async PostgreSQL, I/O is awaited asynchronously before calling pure synchronous
// `foldSteps()`. Exception-replay bailouts (`FoldAway` / `barred` / `awayAgain`) are retired;
// callers that want to move heavy pure-CPU folds (> `workerFoldAt` changes) off the event loop
// supply `StoreOptions.offloadFold`, which receives plain data and ZERO database handles.

import type { ChangeLimits } from "./change-units";
import type { WorldDoc } from "../shared/world";
import type { WalkLimits } from "../engine/scope";
import type { FoldStep, Outcome, FoldFailure } from "./fold";
import type { SnapshotRows } from "./snapshot";
import type { ChangeInput, Folded, Report, StoreState, RealityState } from "./types";

export type ChangeRead =
  | { kind: "words"; ids: readonly number[]; bytes?: number }
  | { kind: "undo"; chat: string; members: readonly number[]; limits: ChangeLimits };

export interface PreparedUndo {
  chat: string;
  stamp: string;
  inputs: ChangeInput[];
  outcomes: Outcome[];
  left: Report[];
}

export type ChangeResult =
  | { kind: "words"; lines: [number, string][]; oversized: number[] }
  | { kind: "undo"; plan: PreparedUndo };

/** Pure-CPU fold input handed to an optional `offloadFold` worker callback (zero DB handles). */
export interface OffloadFoldInput {
  user: string;
  chat: string;
  node: string;
  start: {
    state: StoreState;
    upto: number;
    notApplied: Folded["notApplied"];
    rebased: string[];
  };
  steps: FoldStep[];
  snapshotEvery: number;
  worlds: Map<string, WorldDoc>;
  realities: Map<number, RealityState>;
  took: Map<string, ReadonlySet<string>>;
  walks: WalkLimits;
}

/** Result returned by `offloadFold`, containing the final folded state and any derived snapshot rows to buffer. */
export interface OffloadFoldOutput {
  state: StoreState;
  upto: number;
  notApplied: Folded["notApplied"];
  rebased: string[];
  failures?: FoldFailure[];
  snapshots: [node: string, upto: number, rows: SnapshotRows][];
}

/** Optional callback to run a heavy pure-CPU `foldSteps()` pass off the main event loop. */
export type OffloadFoldFn = (input: OffloadFoldInput) => Promise<OffloadFoldOutput>;
