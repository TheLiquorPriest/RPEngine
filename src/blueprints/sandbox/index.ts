// API ch. 7 and CORE §9.1. A scenario sees its own provisional receipts and
// ledger entries, then discards the entire chain including mounts and pauses.
import { atomic, realityAt, type Database } from "../../kernel/cow/read";
import { deriveDeterministicSeed } from "../../kernel/sovereignty/prng";
import { invokeBlueprintVerb, runBlueprintHooks, sandboxTrial, type BlueprintInvocation,
  type BlueprintSuccess } from "../sdk/cascade";
import type { BlueprintBundle, BlueprintEvent, BlueprintBudgetFault } from "../sdk/schema";
import type { BlueprintExecutor } from "../sdk/runtime";
import { commitBlueprintEvolution } from "../evolve";
import { lockedCut, mountBlueprint, mountsAt, type BlueprintWrite } from "../sdk/store";

export type SandboxVerb = Pick<BlueprintInvocation,"blueprintId"|"verb"|"args"|"audience"|"entityIds">;
export interface Scenario extends BlueprintWrite {
  seed?: bigint;
  bundle?: BlueprintBundle;
  entityIds?: string[];
  ticks: { clockAdvanceMs?: number; verbs?: SandboxVerb[]; events?: BlueprintEvent[] }[];
}
interface TickLog {
  clockMs: number;
  outcomes: BlueprintSuccess[];
  rolls: BlueprintSuccess["rolls"];
  hookCalls: number;
  entityDiffs: BlueprintSuccess["beforeAfterDiff"][];
  fault?: BlueprintBudgetFault;
}
export function runBlueprintSandbox(sql: Database,q: Scenario,executor: BlueprintExecutor) {
  return atomic(sql,async outer=>outer.savepoint(async tx=>{
    const c = await lockedCut(tx,q);
    const reality = await realityAt(tx,c);
    if (!reality) throw new Error("Unknown reality");
    let clockMs = reality.clockEpochMs;
    const logs: TickLog[] = [];
    const scope = {worldId:c.worldId,branchId:c.branchId,realityId:c.realityId,actorSeat:q.actorSeat,
      entityIds:q.entityIds,signal:q.signal};
    if (q.bundle) {
      const [old] = await mountsAt(tx,c,q.bundle.id);
      if (old?.bundle && old.semver!==q.bundle.semver) {
        await commitBlueprintEvolution(tx,{...scope,bundle:q.bundle,expectedHeadSeq:c.seq,seed:q.seed},executor);
      } else await mountBlueprint(tx,{ ...scope,bundle:q.bundle },executor);
    }
    let callSeq = 0;
    function options() {
      return {...scope,clockMs,seed:deriveDeterministicSeed(String(q.seed ?? 0n),c.seq,"sandbox",callSeq++)};
    }
    for (const tick of q.ticks) {
      q.signal?.throwIfAborted();
      const advance = tick.clockAdvanceMs ?? 0;
      if (advance<0 || !Number.isFinite(clockMs+advance)) throw new RangeError("Invalid clock advance");
      clockMs += advance;
      const log: TickLog = {clockMs,outcomes:[],rolls:[],hookCalls:0,entityDiffs:[]};
      logs.push(log);
      function record(result: Awaited<ReturnType<typeof invokeBlueprintVerb>>) {
        if (!result.ok) {
          if (!result.fault) throw new Error("Unexpected pending sandbox action");
          log.fault = result.fault;
          return;
        }
        log.outcomes.push(result);
        log.hookCalls += result.hookCalls;
        log.entityDiffs.push(result.beforeAfterDiff);
        for (const roll of result.rolls) log.rolls.push(roll);
      }
      for (const verb of tick.verbs ?? []) {
        record(await invokeBlueprintVerb(tx,{...options(),...verb,approved:true,[sandboxTrial]:true},executor));
        if (log.fault) break;
      }
      if (!log.fault && tick.events?.length) record(await runBlueprintHooks(tx,{...options(),events:tick.events},executor));
      if (log.fault) break;
    }
    await tx.rollback();
    return {canonUntouched:true as const,ticks:logs,fault:logs.at(-1)?.fault};
  }));
}
