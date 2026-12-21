// CORE §9.1, RPH ch. 5. Pi journals the script and its nested task identities.
// An indexed receipt closes the gap between a PostgreSQL commit and Pi's ack.
import { createHash } from "node:crypto";
import type { JsonObject, ToolRegistration } from "@earendil-works/pi-durable";
import type { CodemodeToolInput } from "@earendil-works/pi-durable/codemode";
import { atomic, type Database } from "../../kernel/cow/read";
import { lockBranch } from "../../kernel/cow/write";
import type { BlueprintExecutor } from "./runtime";
import { atReadCut, mountsAt } from "./store";
import { invokeBlueprintVerb, type BlueprintInvocation, type BlueprintSuccess } from "./cascade";

export type BatchContext = Omit<BlueprintInvocation,"blueprintId"|"verb"|"args"|"approvalRequestId">;
export type BlueprintBatchCall = Pick<BlueprintInvocation,"blueprintId"|"verb"|"args"|"approvalRequestId"> & { callSeq?:number };
export type BlueprintBatch = BatchContext & { runId:string;calls:BlueprintBatchCall[] };

function digest(value: unknown) {
  const text = JSON.stringify(value,(_,v)=>v && typeof v==="object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);
  if (text===undefined) throw new TypeError("A journal entry requires JSON arguments");
  return createHash("sha256").update(text).digest("hex");
}

async function step(sql: Database,q: BlueprintInvocation,executor: BlueprintExecutor,runId:string,callSeq:number) {
  if (!Number.isSafeInteger(callSeq) || callSeq<0 || !runId) throw new RangeError("Invalid batch position");
  const toolName = "bp."+q.blueprintId+"."+q.verb;
  const argsDigest = digest(q.viewerMembrane ? {args:q.args,viewer:q.viewerMembrane} : q.args);
  const key = digest([q.worldId,q.branchId,q.actorSeat,runId,callSeq]).slice(0,32);
  const receiptId = [key.slice(0,8),key.slice(8,12),key.slice(12,16),key.slice(16,20),key.slice(20)].join("-");
  return atomic(sql,async tx=>{
    await lockBranch(tx,q);
    const [prior] = await tx`SELECT after_slice->'journal' AS entry,world_id,branch_id,reality_id,actor_seat
      FROM rpe_v5.rpe_kernel_receipt WHERE receipt_id=${receiptId} LIMIT 1`;
    if (prior) {
      const j = prior.entry;
      if (!j || j.runId!==runId || j.callSeq!==callSeq || j.toolName!==toolName || j.argsDigest!==argsDigest ||
        j.audience!==q.audience || prior.actor_seat!==q.actorSeat || prior.world_id!==q.worldId ||
        prior.branch_id!==q.branchId || (q.realityId && prior.reality_id!==q.realityId))
        throw new Error("Blueprint journal divergence");
      return { replayed:true,result:j.result as BlueprintSuccess };
    }
    const result = await invokeBlueprintVerb(tx,q,executor,{runId,callSeq,toolName,argsDigest,receiptId,audience:q.audience});
    return {replayed:false,result};
  });
}

export async function runBlueprintCodemodeBatch(sql: Database,q: BlueprintBatch,executor: BlueprintExecutor) {
  const results: Awaited<ReturnType<typeof step>>[] = [];
  let expectedHeadSeq = q.expectedHeadSeq;
  for (const [i,call] of q.calls.entries()) {
    q.signal?.throwIfAborted();
    const item = await step(sql,{...q,...call,expectedHeadSeq},executor,q.runId,call.callSeq ?? i);
    results.push(item);
    if (!item.result.ok || item.result.dryRun) break;
    expectedHeadSeq = item.result.headSeq;
  }
  return results;
}

export async function createBlueprintCodemodeNamespace(sql: Database,q: BatchContext,executor: BlueprintExecutor) {
  const mounts = await atReadCut(sql,q,mountsAt);
  const tools: ToolRegistration[] = [], members: string[] = [];
  for (const m of mounts) {
    if (!m.enabled || !m.bundle || m.granularity==="off") continue;
    const functions: string[] = [];
    for (const v of m.bundle.verbs) {
      if (v.audience!==q.audience) continue;
      const name = "bp."+m.blueprintId+"."+v.name;
      tools.push({
        name,description:v.description,namespace:{name:"bp."+m.blueprintId,description:m.bundle.description},
        parameters:v.inputSchema,structuredOutputSchema:v.outputSchema,callers:["tools"],executionMode:"sequential",replay:"safe",
        async execute(args,api,context) {
          const {result} = await step(sql,{...q,blueprintId:m.blueprintId,verb:v.name,args,
            signal:context.abortSignal && q.signal ? AbortSignal.any([context.abortSignal,q.signal]) : context.abortSignal ?? q.signal},executor,JSON.stringify([api.taskId,api.callId]),0);
          if (!result.ok) return {isError:true,details:JSON.parse(JSON.stringify(result))};
          return {structuredOutput:result.output as JsonObject[string],details:{
            receiptId:result.receiptId ?? null,wordedStep:result.wordedStep,dryRun:result.dryRun,
          }};
        },
      });
      functions.push(JSON.stringify(v.name)+":tools["+JSON.stringify(name)+"]");
    }
    if (functions.length) members.push(JSON.stringify(m.blueprintId)+":Object.freeze({"+functions.join(",")+"})");
  }
  // Pi exposes the original tool name as well as its normalized identifier.
  // Bind the exact name to avoid collisions between punctuation variants.
  const prelude = "const bp = Object.freeze({"+members.join(",")+"});\n";
  return { tools,program:(code:string): CodemodeToolInput=>({code:prelude+code}) };
}
