// CORE §§1.3, 9.1. Meter the pinned QuickJS interpreter in memory. The bundled file stays immutable.
import { QuickJS, Intrinsics, JSException, EvalFlags, type QuickJSOptions } from "quickjs-wasi";
import type { LeaseRpc } from "./terminal-pool";
import { Deadline, workerAssetUrl } from "../ipc";
import { Xoshiro128StarStar } from "../../kernel/sovereignty/prng";
import type { BlueprintBudgetFault } from "../../kernel/types";

export interface BlueprintCall {
  blueprintId: string;
  hookOrVerb: string;
  source: string;
  seed: bigint;
  worldClockMs: number;
  fuel?: number;
  timeoutMs?: number;
  metered?: boolean;
  /** Only the active lease sees the host endpoint. It never crosses IPC as data. */
  rpc?: LeaseRpc;
}

type Limit = BlueprintBudgetFault["limitKind"] | "host_query_budget" | "host_write_budget" | "verb_depth_budget" | "reentrancy_cycle";
export class BlueprintFault extends Error implements BlueprintBudgetFault {
  override readonly name = "BlueprintBudgetFault";
  readonly rollbackConfirmed = true;
  readonly plainRemediation: string;
  readonly blueprintId: string;
  readonly hookOrVerb: string;

  readonly limitKind: BlueprintBudgetFault["limitKind"];
  constructor(call: Pick<BlueprintCall,"blueprintId"|"hookOrVerb">, readonly reason: Limit) {
    super(`Blueprint guard exceeded ${reason}`);
    // Keep the canonical ch. 9.2 wire categories on legacy fault cards.
    this.limitKind=reason==="host_query_budget" ? "host_query_cap" : reason==="host_write_budget" ? "host_write_cap" :
      reason==="verb_depth_budget" ? "cascade_budget" : reason==="reentrancy_cycle" ? "cyclic_reentrancy" : reason;
    this.blueprintId = call.blueprintId;
    this.hookOrVerb = call.hookOrVerb;
    this.plainRemediation = "Reduce the work in this hook and try it again.";
  }
}

const MiB = 1024 * 1024;

function leb(n: number): number[] {
  return n < 128 ? [n] : [(n & 127) | 128, ...leb(n >>> 7)];
}

// quickjs-wasi 3.6.2 polls host_interrupt on branches, not every opcode. Insert a non-catchable
// decrement/trap before the interpreter's dispatch br_table. A digest change requires reviewing
// the section boundaries and dispatch site again. A trap always discards the entire WASM instance.
async function meteredModule(heapMiB: number) {
  const wasm = import.meta.url.endsWith(".ts")
    ? new URL("./dist/workers/quickjs.wasm", import.meta.resolve("rp-harness/package.json"))
    : workerAssetUrl("quickjs.wasm");
  const bytes = new Uint8Array(await Bun.file(wasm).arrayBuffer());
  const hash = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  if (hash !== "d4c9375f2b1ca4dc95f72c8aa2982a7a9951ac8011490d79c6582df732b4bbd9") {
    throw new Error("Unrecognized QuickJS interpreter. Recheck metering before use.");
  }
  const charge = [
    0x23, 1, 0x41, 1, 0x6b, 0x24, 1, // global.set 1 (global.get 1 - 1)
    0x23, 1, 0x45, 0x04, 0x40, 0x00, 0x0b, // if zero: unreachable
  ];
  const memory = [1, 1, 18, ...leb(heapMiB * 16)]; // limit actual memory.grow (64 KiB pages)
  const fuelExport = [4, 102, 117, 101, 108, 3, 1]; // export "fuel" global 1
  const code = Buffer.concat([
    bytes.subarray(0, 2970), Buffer.from([5, memory.length, ...memory]),
    Buffer.from([6, 14, 2]), bytes.subarray(2978, 2986), Buffer.from([0x7f, 1, 0x41, 0, 0x0b]),
    Buffer.from([7, ...leb(8320 + fuelExport.length), ...leb(451)]),
    bytes.subarray(2991, 11309), Buffer.from(fuelExport),
    bytes.subarray(11309, 12382), Buffer.from([10, ...leb(509052 + charge.length)]),
    bytes.subarray(12386, 30334), Buffer.from(leb(37404 + charge.length)),
    bytes.subarray(30337, 31890), Buffer.from(charge), bytes.subarray(31890),
  ]);
  return WebAssembly.compile(code);
}

// No module loader or extensions. Freeze the reachable intrinsics, including constructor paths.
// Host cursors transfer JSON only. No host object is reachable from the VM.
const prelude = `(() => {
  const seen = new Set();
  function harden(x) {
    if (!x || (typeof x !== "object" && typeof x !== "function") || seen.has(x)) return;
    seen.add(x);
    for (const k of Reflect.ownKeys(x)) {
      const desc = Object.getOwnPropertyDescriptor(x, k);
      harden(desc.value); harden(desc.get); harden(desc.set);
    }
    harden(Object.getPrototypeOf(x));
    Object.freeze(x);
  }
  for (const fn of [Function, (function*(){}).constructor, (async function(){}).constructor,
                    (async function*(){}).constructor]) {
    Object.defineProperty(fn.prototype, "constructor", {value: undefined});
    harden(fn);
  }
  delete globalThis.eval;
  delete globalThis.Function;
  harden([][Symbol.iterator]());
  harden(globalThis);
})()`;

export class InlineCodemodeSandbox implements Disposable {
  private warm?: QuickJS;
  private queue = Promise.resolve();
  private closed = false;
  private clock = 0;
  private prng = new Xoshiro128StarStar(0n);
  private end = Infinity;
  private readonly options: QuickJSOptions;

  private constructor(wasm: WebAssembly.Module, readonly heapMiB: number, readonly maxFuel: number,
    readonly maxMs: number, private snapshot: ReturnType<QuickJS["snapshot"]>) {
    this.options = {
      wasm, timezoneOffset: 0,
      memoryLimit: heapMiB * MiB, maxStackSize: 256 * 1024,
      wasi: memory => ({
        clock_time_get: (_id: number, _precision: bigint, ptr: number) => {
          new DataView(memory.buffer).setBigInt64(ptr, BigInt(Math.trunc(this.clock)) * 1000000n, true);
          return 0;
        },
        random_get: () => 76, fd_write: () => 76,
      }),
      interruptHandler: () => performance.now() >= this.end,
    };
  }

  static async create(mode: "inline" | "blueprint" = "inline") {
    if (Bun.isMainThread) throw new Error("QuickJS requires a kernel worker");
    const inline = mode === "inline";
    const heap = inline ? 8 : 32;
    const wasm = await meteredModule(heap);
    using vm = await QuickJS.create({
      wasm, timezoneOffset: 0, memoryLimit: heap * MiB, maxStackSize: 256 * 1024,
      intrinsics: Intrinsics.ALL & ~Intrinsics.PERFORMANCE & ~Intrinsics.WEAK_REF,
    });
    using math = vm.global.getProp("Math");
    using date = vm.global.getProp("Date");
    using random = vm.newFunction("kernelDraw", () => vm.newNumber(arena.prng.nextFloat()));
    using now = vm.newFunction("kernelNow", () => vm.newNumber(arena.clock));
    using cursor=vm.newFunction("kernelRpc",()=>{throw new Error("No active lease");});
    vm.global.setProp("kernelRpc",cursor);
    math.setProp("random", random);
    date.setProp("now", now);
    using initialized = vm.evalCode(prelude);
    const arena = new InlineCodemodeSandbox(wasm, heap, inline ? 100_000 : 5_000_000, inline ? 50 : 2500, vm.snapshot());
    await arena.prepare();
    return arena;
  }

  private async prepare() {
    const vm = await QuickJS.restore(this.snapshot, this.options);
    if (this.closed) {
      vm.dispose();
      throw new Error("Guard arena closed");
    }
    vm.registerHostCallback("kernelDraw", () => vm.newNumber(this.prng.nextFloat()));
    vm.registerHostCallback("kernelNow", () => vm.newNumber(this.clock));
    this.warm = vm;
  }

  // Multiple leases may share an actor. Each invocation owns an independent VM and draw stream.
  async execute(call: BlueprintCall, signal?: AbortSignal) {
    const previous = this.queue;
    const done = Promise.withResolvers<void>();
    this.queue = done.promise;
    try {
      await previous;
      signal?.throwIfAborted();
      return await this.invoke(call,signal);
    } finally {
      done.resolve();
    }
  }

  private async invoke(call: BlueprintCall,signal?:AbortSignal):Promise<unknown> {
    if (this.closed || !this.warm) throw new Error("Guard arena unavailable");
    const fuel = Math.min(this.maxFuel, call.fuel ?? this.maxFuel);
    const ms = Math.min(this.maxMs, call.timeoutMs ?? this.maxMs);
    if (!Number.isInteger(fuel) || fuel <= 0) throw new BlueprintFault(call, "cpu_fuel");
    if (!(ms > 0)) throw new BlueprintFault(call, "timeout");
    if (!Number.isFinite(call.worldClockMs) || typeof call.seed !== "bigint" || typeof call.source !== "string") {
      throw new TypeError("Invalid blueprint input");
    }
    try {
      using vm = this.warm;
      this.warm = undefined;
      this.clock = call.worldClockMs;
      this.prng = new Xoshiro128StarStar(call.seed);
      const counter = Reflect.get(vm._getExports(), "fuel") as WebAssembly.Global;
      counter.value = fuel + 1;
      if (Buffer.byteLength(call.source) > this.heapMiB * MiB - vm._getMemory().buffer.byteLength) {
        throw new BlueprintFault(call, "wasm_memory");
      }
      this.end = performance.now() + ms;
      using deadline=new Deadline({signal,timeoutMs:ms});
      const requests:{input:unknown;deferred:ReturnType<QuickJS["newPromise"]>}[]=[];
      let fault:Error|undefined;
      vm.registerHostCallback("kernelRpc",arg=>{
        if (!call.rpc || !arg?.isString) throw fault=new TypeError("Host cursor unavailable");
        const input:unknown=JSON.parse(arg.toString());
        if (requests.length>=192) throw fault=new BlueprintFault(call,"cascade_budget");
        const deferred=vm.newPromise();
        requests.push({input,deferred});
        return deferred.handle;
      });
      const nested:Parameters<LeaseRpc>[2]=async(input,rpc)=>{
        deadline.signal.throwIfAborted();
        using child=new InlineCodemodeSandbox(this.options.wasm as WebAssembly.Module,this.heapMiB,
          Math.min(this.maxFuel,counter.value-1),Math.max(0,this.end-performance.now()),this.snapshot);
        await child.prepare();
        return await child.invoke({...input as BlueprintCall,rpc},deadline.signal);
      };
      try {
        using initial = vm.evalCode(call.source, "blueprint", EvalFlags.STRICT);
        for (;;) {
          vm.executePendingJobs();
          deadline.signal.throwIfAborted();
          if (fault) throw fault;
          const request=requests.shift();
          if (!request) break;
          const value=await deadline.wait(call.rpc!(request.input,deadline.signal,nested));
          const reply=JSON.stringify(value ?? null);
          if (Buffer.byteLength(reply)>262144) throw new RangeError("Host cursor response is too large");
          using data=vm.newString(reply);
          request.deferred.resolve(data);
        }
        if (initial.isPromise && initial.promiseState===0) throw new BlueprintFault(call,"timeout");
        const settled=await vm.resolvePromise(initial);
        if ("error" in settled) {
          using error=settled.error;
          throw new Error(error.toString());
        }
        using result=settled.value;
        if (result.isFunction) throw new TypeError("A guard must return data");
        // Materialize object results within the metered guest. Host-side iteration of a sparse
        // array or a getter would otherwise allocate outside the WASM budget.
        let value: unknown;
        if (result.isObject && !result.isArrayBuffer) {
          using json = vm.global.getProp("JSON");
          using stringify = json.getProp("stringify");
          using encoded = vm.callFunction(stringify, json, result);
          if (!encoded.isString) throw new TypeError("A guard must return data");
          value = JSON.parse(encoded.toString());
        } else {
          value = vm.dump(result);
        }
        if (performance.now() >= this.end) throw new BlueprintFault(call, "timeout");
        return call.metered ? {result:value,usedFuel:fuel+1-counter.value} : value;
      } catch (error) {
        if (fault) throw fault;
        if (signal?.aborted) throw signal.reason;
        if (error instanceof Error && error.name==="TimeoutError") throw new BlueprintFault(call,"timeout");
        if (counter.value === 0) throw new BlueprintFault(call, "cpu_fuel");
        using guest = error instanceof JSException ? error : undefined;
        const message = error instanceof Error ? error.message : String(error);
        if (/out of memory|allocation failed|memory access out of bounds/i.test(message)) {
          throw new BlueprintFault(call, "wasm_memory");
        }
        if (performance.now() >= this.end || /interrupted/.test(message)) throw new BlueprintFault(call, "timeout");
        throw guest ? new Error(message) : error;
      }
    } finally {
      this.end = Infinity;
      if (!this.closed) await this.prepare();
    }
  }

  [Symbol.dispose]() {
    this.closed = true;
    this.warm?.dispose();
    this.warm = undefined;
  }
}
