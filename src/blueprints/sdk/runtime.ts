// CORE §§1.3, 9.1. Build text for the supervisor's metered VM. The host never
// evaluates a guest expression. Guests can only request typed host operations.
import { compile } from "@earendil-works/pi-schema";
import { BlueprintFault, type BlueprintCall, type RunOptions } from "../../supervisor";
import { deriveDeterministicSeed } from "../../kernel/sovereignty/prng";
import { CausalEnvelopeSchema, defineBlueprint, type BlueprintDefinition, type BlueprintBudgetFault, type BlueprintBundle } from "./schema";

export interface BlueprintExecutor {
  readonly inline?: boolean;
  execute(call: BlueprintCall, options?: RunOptions): Promise<unknown>;
}

function handler(source: string, evolve = false) {
  const s = source.trim();
  if (/^[A-Za-z_$][\w$]*$/.test(s) || /^(?:async\s*)?(?:function\b|\(?[\w$ ,{}]*\)?\s*=>|\((?:async\s+)?function\b)/.test(s)) return "(" + s + "\n)";
  return "(function(" + (evolve ? "entityComponents, vOld, vNew" : "input, bp") + "){\n" + s + "\n})";
}

function moduleBody(b: BlueprintBundle) {
  // A single script in the hardened arena. Named exports are lexical bindings,
  // never imports through an ambient module loader.
  return (b.guestModuleSource ?? b.guestSource ?? "").replace(/^(\s*)export\s+(?=(?:async\s+)?function\s|const\s|let\s|class\s)/gm, "$1");
}

export async function compileGuest(executor: BlueprintExecutor, b: BlueprintBundle, signal?: AbortSignal) {
  if (executor.inline) throw new Error("Blueprint compilation requires the batch worker");
  const handlers = [...b.verbs,...b.hooks].map(v => handler(v.handlerSource));
  if (b.evolveState) handlers.push(handler(b.evolveState,true));
  const source = "(() => {\n" + moduleBody(b) + "\nreturn [" + handlers.join(",\n") +
    "].every(h => typeof h === 'function');\n})()";
  const ok = await executor.execute({ blueprintId:b.id, hookOrVerb:"validate", source,
    seed:0n, worldClockMs:0, fuel:5_000_000, timeoutMs:2500 }, { signal });
  if (ok !== true) throw new TypeError("A guest handler must be a function");
}

const prelude = `
  const {state, entities, components, archetypes, relations, clockMs, sovereignty, granularity, args, event} = snapshot;
  const rolls = [];
  const cursor = method => async (...args) => JSON.parse(await kernelRpc(JSON.stringify({method,args})));
  const bp = Object.freeze({
    get:cursor("get"),query:cursor("query"),count:cursor("count"),aggregate:cursor("aggregate"),
    put:cursor("put"),tombstone:cursor("tombstone"),callVerb:cursor("callVerb"),
    readEntity:cursor("readEntity"),queryRelations:cursor("queryRelations"),
    authorityGrants:cursor("authorityGrants"),assignOffice:cursor("assignOffice"),arrivalPose:cursor("arrivalPose"),
    component: (entityId, componentId, blueprintId = snapshot.blueprintId) =>
      components?.find(c => c.entityId === entityId && c.componentId === componentId && c.blueprintId === blueprintId)?.data,
    relation: (entityId, relationId, blueprintId = snapshot.blueprintId) =>
      components?.find(c => c.entityId === entityId && c.componentId === relationId && c.blueprintId === blueprintId)?.data,
    entity: entityId => entities?.find(e => e.entityId === entityId),
    archetype: archetypeId => archetypes?.find(a => a.archetypeId === archetypeId && a.blueprintId === snapshot.blueprintId),
    roll: sides => {
      if (!Number.isSafeInteger(sides) || sides < 1) throw new RangeError("Invalid die");
      const value = 1 + Math.floor(Math.random() * sides);
      rolls.push({ sides, value });
      return value;
    }
  });
  const input = Object.freeze({...snapshot, bp});
`.replace(/\s+/g," ");

export type HostRpc = NonNullable<BlueprintCall["rpc"]>;
export type Nested = Parameters<HostRpc>[2];
export interface BlueprintLimits {
  maxHostQueries?:number;maxHostWrites?:number;maxVerbCallDepth?:number;maxTotalHookCalls?:number;
}
type Target = Pick<BlueprintCall,"blueprintId"|"hookOrVerb">;
const envelope = compile(CausalEnvelopeSchema);
export interface GuestRun {
  executor: BlueprintExecutor;
  signal?: AbortSignal;
  seed: bigint;
  clockMs: number;
  limits?:BlueprintLimits;
}

export class GuestBudget {
  private started?:number;
  private sequence=0;
  private queries=0;
  private writes=0;
  private hooks=0;
  private fuel:number;
  private stack=new Set<string>();
  constructor(private readonly run:GuestRun) {
    this.fuel=run.executor.inline ? 100_000 : 5_000_000;
    for (const n of Object.values(run.limits ?? {}))
      if (!Number.isSafeInteger(n) || n<0) throw new RangeError("Invalid Blueprint budget");
  }
  query(t:Target) {
    if (++this.queries>Math.min(64,this.run.limits?.maxHostQueries ?? 64)) throw new BlueprintFault(t,"host_query_budget");
  }
  write(t:Target,n=1) {
    this.writes+=n;
    if (this.writes>Math.min(128,this.run.limits?.maxHostWrites ?? 128)) throw new BlueprintFault(t,"host_write_budget");
  }
  enter(t:Target,id:string,depth:number,hook:boolean) {
    const key=JSON.stringify([t.blueprintId,t.hookOrVerb,id]);
    if (this.stack.has(key)) throw new BlueprintFault(t,"reentrancy_cycle");
    if (depth>Math.min(4,this.run.limits?.maxVerbCallDepth ?? 4)) throw new BlueprintFault(t,"verb_depth_budget");
    if (hook && ++this.hooks>Math.min(64,this.run.limits?.maxTotalHookCalls ?? 64)) throw new BlueprintFault(t,"cascade_budget");
    this.stack.add(key);
    return ()=>this.stack.delete(key);
  }
  async invoke(b:BlueprintBundle,name:string,source:string,snapshot:object,evolve=false,rpc?:HostRpc,nested?:Nested) {
    const {executor,seed,clockMs,signal}=this.run;
    signal?.throwIfAborted();
    this.started ??= performance.now();
    const ms=executor.inline ? 50 : 2500;
    const remaining=ms-(performance.now()-this.started);
    const callSeed=deriveDeterministicSeed(String(seed),0,"bp",this.sequence++);
    const guest=handler(source,evolve);
    const fields = {...snapshot,clockMs,blueprintId:b.id};
    const call:BlueprintCall={
      blueprintId:b.id,hookOrVerb:name,seed:callSeed,worldClockMs:clockMs,
      fuel:this.fuel,timeoutMs:remaining,metered:true,
      source:`(() => {
        const snapshot = JSON.parse(${JSON.stringify(JSON.stringify(fields))},(_,v)=>Object.freeze(v));
        ${prelude}
        const result = (() => {
          ${moduleBody(b)}
          return ${guest}(${evolve ? "args.entityComponents,args.vOld,args.vNew" : "input,bp"});
        })();
        return result && typeof result.then==="function" ? result.then(value=>({value,rolls})) : {value:result,rolls};
      })()`,
    };
    if (remaining<=0) throw new BlueprintFault(call,"timeout");
    if (rpc) Object.defineProperty(call,"rpc",{value:rpc});
    const measured=nested && rpc ? await nested(call,rpc) : await executor.execute(call,{signal,timeoutMs:Math.ceil(remaining)});
    signal?.throwIfAborted();
    if (!measured || typeof measured!=="object" || !("usedFuel" in measured) || typeof measured.usedFuel!=="number"
      || !("result" in measured)) throw new TypeError("Missing interpreter fuel usage");
    this.fuel-=measured.usedFuel;
    if (this.fuel<0) throw new BlueprintFault(call,"cpu_fuel");
    if (performance.now()-this.started>ms) throw new BlueprintFault(call,"timeout");
    const reply=measured.result;
    if (!reply || typeof reply !== "object" || !("value" in reply) || !("rolls" in reply) || !Array.isArray(reply.rolls)) {
      throw new TypeError("Invalid guest result");
    }
    const parsed = envelope.validate(evolve ? { output: reply.value } : reply.value);
    if (!parsed.ok) throw new TypeError("Invalid causal envelope " + parsed.errors.map(e => e.path).join(", "));
    const drift=parsed.value.centDrift;
    if (typeof drift==="number" ? drift!==0 : Object.values(drift ?? {}).some(n=>n!==0))
      throw new Error("Ledger postings do not balance");
    return { envelope: parsed.value, rolls: reply.rolls as { sides: number; value: number }[], seed: String(callSeed) };
  }
}

export function budgetFault(error: unknown): BlueprintBudgetFault | undefined {
  if (!(error instanceof Error) || error.name !== "BlueprintBudgetFault") return;
  const { blueprintId, hookOrVerb, limitKind, plainRemediation,reason } = error as BlueprintFault;
  return {blueprintId,hookOrVerb,limitKind,plainRemediation,rollbackConfirmed:true,
    ...(reason==="host_query_budget" || reason==="host_write_budget" || reason==="verb_depth_budget" ||
        reason==="reentrancy_cycle" ? {reason} : {})};
}

export function topologicalRanks(bundles: readonly BlueprintDefinition[]) {
  const byId = new Map(bundles.map(b => [b.id, b.dependencies?.some(d=>typeof d!=="string") ? defineBlueprint(b) : b as BlueprintBundle]));
  if (byId.size !== bundles.length) throw new Error("Duplicate Blueprint");
  const visiting = new Set<string>(), ranks = new Map<string,number>();
  function visit(id: string): number {
    if (visiting.has(id)) throw new Error("Circular Blueprint dependency");
    const ranked = ranks.get(id);
    if (ranked !== undefined) return ranked;
    const b = byId.get(id);
    if (!b) throw new Error("Missing Blueprint dependency " + id);
    visiting.add(id);
    const rank = (b.dependencies ?? []).reduce((r,d) => {
      const depth=visit(d),range=b.dependencyRanges?.[d];
      if (range && !Bun.semver.satisfies(byId.get(d)!.semver,range))
        throw new Error("Incompatible Blueprint dependency " + d + " for " + id + " (requires " + range + ")");
      return Math.max(r,1+depth);
    },0);
    visiting.delete(id);
    ranks.set(id,rank);
    return rank;
  }
  for (const id of byId.keys()) visit(id);
  return ranks;
}
