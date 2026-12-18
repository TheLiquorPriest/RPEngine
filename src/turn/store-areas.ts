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
import { foldSteps } from "../store/fold";
import { snapshotRows } from "../store/snapshot";
import { STORY_STORE_AREA } from "../story";

export const STORE_AREAS: readonly StoreArea[] = [CAST_STORE_AREA, STORY_STORE_AREA, QUEST_STORE_AREA, PLACE_STORE_AREA];

/** Pure-CPU fold pass executed on a worker thread (`StoreOptions.offloadFold`) with zero DB handles. */
export function runOffloadFold(input: OffloadFoldInput): OffloadFoldOutput {
  const env = { registry: createRegistry(ALL_PACKS), worlds: () => undefined, areas: new Areas(STORE_AREAS) };
  const snapshots: OffloadFoldOutput["snapshots"] = [];
  let count = 0;
  const { state, upto, notApplied, rebased } = foldSteps(env, input.start, input.steps, (step, st, u, na, rb) => {
    count++;
    if (input.snapshotEvery > 0 && count % input.snapshotEvery === 0) {
      snapshots.push([step.node, u, snapshotRows({ state: st, notApplied: [...na], rebased: [...rb] })]);
    }
  });
  return { state, upto, notApplied, rebased, snapshots };
}
