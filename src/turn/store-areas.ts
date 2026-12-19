// The areas whose changes the store folds beside the engine's (plan §6.2): the one list, read by the store the application opens
// (`openAppStore`) and by the worker threads that fold a long history on their own connection to the file (`app/workers/tasks.ts`),
// so a thread folds a change of an area exactly as the store does. An area added to the store is added here and nowhere else.

import { CAST_STORE_AREA } from "../cast";
import { createRegistry } from "../engine/registry-impl";
import { ALL_PACKS } from "../packs/index";
import { PLACE_STORE_AREA } from "../places";
import { QUEST_STORE_AREA } from "../quests";
import type { StoreArea } from "../store";
import { Areas } from "../store/areas";
import type { OffloadFoldInput, OffloadFoldOutput } from "../store/away";
import { setWalkLimits } from "../engine/scope";
import { foldSteps, type FoldEnv, type FoldFailure } from "../store/fold";
import { snapshotRows } from "../store/snapshot";
import { STORY_STORE_AREA } from "../story";

export const STORE_AREAS: readonly StoreArea[] = [CAST_STORE_AREA, STORY_STORE_AREA, QUEST_STORE_AREA, PLACE_STORE_AREA];

/** Pure-CPU fold pass executed on a worker thread (`StoreOptions.offloadFold`) with zero DB handles. */
export function runOffloadFold(input: OffloadFoldInput): OffloadFoldOutput {
  const registry = createRegistry(ALL_PACKS), failures: FoldFailure[] = [];
  setWalkLimits(input.walks);
  const env: FoldEnv = {
    registry, areas: new Areas(STORE_AREAS, type => registry.get(type) !== undefined),
    worlds: id => input.worlds.get(id), took: id => input.took.get(id), reality: id => input.realities.get(id),
    failed: f => failures.push({ ...f, error: f.error instanceof Error ? f.error.message : String(f.error) }),
  };
  const snapshots: OffloadFoldOutput["snapshots"] = [];
  const { state, upto, notApplied, rebased } = foldSteps(env, input.start, input.steps, (step, st, u, na, rb) => {
    if (input.snapshotEvery > 0 && step.n % input.snapshotEvery === 0) {
      snapshots.push([step.node, u, snapshotRows({ state: st, notApplied: [...input.start.notApplied, ...na], rebased: [...input.start.rebased, ...rb] })]);
    }
  });
  return { state, upto, notApplied, rebased, snapshots, failures };
}
