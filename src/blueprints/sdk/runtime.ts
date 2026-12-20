// CORE §§1.3, 9.1. Build text for the supervisor's metered VM. The host never
// evaluates a guest expression or supplies callbacks, clocks or random sources.
import { compile } from "@earendil-works/pi-schema";
import { BlueprintFault, type BlueprintCall, type RunOptions } from "../../supervisor";
import { deriveDeterministicSeed } from "../../kernel/sovereignty/prng";
import type { BlueprintBudgetFault } from "../../kernel/types";
import { CausalEnvelopeSchema, type BlueprintBundle } from "./schema";

export interface BlueprintExecutor {
  readonly inline?: boolean;
  execute(call: BlueprintCall, options?: RunOptions): Promise<unknown>;
}

function handler(source: string, evolve = false) {
  const s = source.trim();
  if (/^[A-Za-z_$][\w$]*$/.test(s) || /^(?:function\b|\(?[\w$ ,{}]*\)?\s*=>|\(function\b)/.test(s)) return "(" + s + "\n)";
  return "(function(" + (evolve ? "entityComponents, vOld, vNew" : "input, bp") + "){\n" + s + "\n})";
}

function moduleBody(b: BlueprintBundle) {
  // A single script in the hardened arena. Named exports are lexical bindings,
  // never imports through an ambient module loader.
  return (b.guestModuleSource ?? b.guestSource ?? "").replace(/^(\s*)export\s+(?=function\s|const\s|let\s|class\s)/gm, "$1");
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
  const bp = Object.freeze({
    component: (entityId, componentId, blueprintId = snapshot.blueprintId) =>
      components.find(c => c.entityId === entityId && c.componentId === componentId && c.blueprintId === blueprintId)?.data,
    relation: (entityId, relationId, blueprintId = snapshot.blueprintId) =>
      components.find(c => c.entityId === entityId && c.componentId === relationId && c.blueprintId === blueprintId)?.data,
    entity: entityId => entities.find(e => e.entityId === entityId),
    archetype: archetypeId => archetypes.find(a => a.archetypeId === archetypeId && a.blueprintId === snapshot.blueprintId),
    roll: sides => {
      if (!Number.isSafeInteger(sides) || sides < 1) throw new RangeError("Invalid die");
      const value = 1 + Math.floor(Math.random() * sides);
      rolls.push({ sides, value });
      return value;
    }
  });
  const input = Object.freeze({...snapshot, bp});
`.replace(/\s+/g," ");

// Avoid a QuickJS reviver callback for each property of a tiny guard input.
// Computed keys preserve JSON semantics for arbitrary names including __proto__.
function frozenLiteral(value: unknown): string {
  if (!value || typeof value!=="object") return JSON.stringify(value) ?? "undefined";
  const literal = Array.isArray(value) ? "["+value.map(frozenLiteral).join(",")+"]" :
    "{"+Object.entries(value).map(([k,v])=>"["+JSON.stringify(k)+"]:"+frozenLiteral(v)).join(",")+"}";
  return "Object.freeze("+literal+")";
}

const envelope = compile(CausalEnvelopeSchema);
export interface GuestRun {
  executor: BlueprintExecutor;
  signal?: AbortSignal;
  seed: bigint;
  clockMs: number;
}

export class GuestBudget {
  private elapsed = 0;
  private sequence = 0;
  constructor(private readonly run: GuestRun) {}

  async invoke(b: BlueprintBundle, name: string, source: string, snapshot: object, evolve = false) {
    const { executor, seed, clockMs, signal } = this.run;
    signal?.throwIfAborted();
    const remaining = (executor.inline ? 50 : 2500) - this.elapsed;
    const callSeed = deriveDeterministicSeed(String(seed),0,"bp",this.sequence++);
    const guest = handler(source,evolve);

    // Escapes or access to the SDK / complete input always select the full ABI.
    // Plain event guards can read frozen bindings without constructing helpers.
    const simple = executor.inline && !evolve && !moduleBody(b) && guest.startsWith("(function(input, bp){\n")
      && !/\b(?:input|bp|arguments|snapshot|rolls)\b|\\/.test(source);
    const fields = {...snapshot,clockMs,blueprintId:b.id};
    const bindings = simple ? Object.keys(fields).filter(k=>k!=="blueprintId" && source.includes(k)) : undefined;
    const inlineArgs = bindings?.map(k=>frozenLiteral(Reflect.get(fields,k))).join(",");
    const call: BlueprintCall = {
      blueprintId: b.id, hookOrVerb: name, seed: callSeed, worldClockMs: clockMs,
      fuel: executor.inline ? 100_000 : 5_000_000, timeoutMs: remaining,
      source: bindings ? `((${bindings.join(",")})=>({value:${guest}(),rolls:[]}))(${inlineArgs})` : `(() => {
        const snapshot = JSON.parse(${JSON.stringify(JSON.stringify(fields))},(_,v)=>Object.freeze(v));
        ${prelude}
        const result = (() => {
          ${moduleBody(b)}
          return ${guest}(${evolve ? "args.entityComponents,args.vOld,args.vNew" : "input,bp"});
        })();
        if (!result || typeof result !== "object" || typeof result.then === "function") throw new TypeError("Invalid guest result");
        return { value: result, rolls };
      })()`,
    };
    if (remaining <= 0) throw new BlueprintFault(call,"cascade_budget");
    const started = performance.now();
    const reply = await executor.execute(call,{ signal, timeoutMs:Math.ceil(remaining) });
    this.elapsed += performance.now() - started;
    signal?.throwIfAborted();
    if (this.elapsed > (executor.inline ? 50 : 2500)) throw new BlueprintFault(call,"cascade_budget");
    if (!reply || typeof reply !== "object" || !("value" in reply) || !("rolls" in reply) || !Array.isArray(reply.rolls)) {
      throw new TypeError("Invalid guest result");
    }
    const parsed = envelope.validate(evolve ? { output: reply.value } : reply.value);
    if (!parsed.ok) throw new TypeError("Invalid causal envelope " + parsed.errors.map(e => e.path).join(", "));
    return { envelope: parsed.value, rolls: reply.rolls as { sides: number; value: number }[], seed: String(callSeed) };
  }
}

export function budgetFault(error: unknown): BlueprintBudgetFault | undefined {
  if (!(error instanceof Error) || error.name !== "BlueprintBudgetFault") return;
  const { blueprintId, hookOrVerb, limitKind, plainRemediation } = error as BlueprintFault;
  return { blueprintId, hookOrVerb, limitKind, plainRemediation, rollbackConfirmed: true };
}

export function topologicalRanks(bundles: readonly BlueprintBundle[]) {
  const byId = new Map(bundles.map(b => [b.id,b]));
  if (byId.size !== bundles.length) throw new Error("Duplicate Blueprint");
  const visiting = new Set<string>(), ranks = new Map<string,number>();
  function visit(id: string): number {
    if (visiting.has(id)) throw new Error("Circular Blueprint dependency");
    const ranked = ranks.get(id);
    if (ranked !== undefined) return ranked;
    const b = byId.get(id);
    if (!b) throw new Error("Missing Blueprint dependency " + id);
    visiting.add(id);
    const rank = (b.dependencies ?? []).reduce((r,d) => Math.max(r,1+visit(d)),0);
    visiting.delete(id);
    ranks.set(id,rank);
    return rank;
  }
  for (const id of byId.keys()) visit(id);
  return ranks;
}
