// The engine's read workers (§4.1, §6.8). Release preparation admission before the
// worker's read-only transaction or a nested read. Neither a world nor a live database crosses the message port.
import { deserialize, serialize } from "bun:jsc";
import type { FilesPort } from "rp-harness/contracts";
import type { Scope } from "../host-contracts";
import { SETTINGS } from "rp-harness/helpers";
import type { Store, StoreOptions, STORE_DEFAULTS } from "../../store/store";
import { CONFIG_DEFAULTS } from "../config";
import { portTexts, readConfig } from "../config-read";
import { WorkersBusy, WorkersClosed, type Workers } from "./pool";

/** Identity of a read-only book file already checked by the mounted owner. */
export interface BookFile {
  path: string;
  dev: number;
  ino: number;
  user: string;
}

export interface ReadLimits {
  perCall: number;
  readBytes: number;
  readSources: number;
  charsPerToken: number;
}

const controls = ["tools.perCall", "tokens.charsPerToken"].map((key) => {
  const setting = SETTINGS.find((s) => s.key === key);
  if (!setting) throw new Error(key);
  return setting;
});

export function readLimits(value: (setting: typeof controls[number]) => unknown = (s) => s.default): ReadLimits {
  const [perCall, charsPerToken] = controls.map((s) => Number(value(s)));
  const { readBytes, readSources } = CONFIG_DEFAULTS.workers;
  return { perCall: perCall!, readBytes, readSources, charsPerToken: charsPerToken! };
}

type StoreSettings = Pick<StoreOptions, keyof typeof STORE_DEFAULTS>;

export interface ToolReads {
  workers: Workers;
  store: Store;
  settings?: StoreSettings;
  files?: Pick<FilesPort, "layers" | "read">;
  stopping?: AbortSignal;
  /** Hard ceiling on one disposable read, including queue waits and host lookups. */
  timeoutMs?: number | null;
  readBytes?: number;
  readSources?: number;
  owner?: () => string | null;
  scope?: () => Promise<Scope> | Scope;
}

export interface ReadBrief {
  path: string;
  settings: StoreSettings;
  mark: string;
  trial?: string;
  job?: string;
  remaining: number;
  limits: ReadLimits;
}

// Keep live connection guards on their owner, including through a later world projection.
const guards = new WeakMap<ReadBrief, (() => boolean)[]>();
const verification = new WeakMap<ReadBrief, (() => Promise<void>)[]>();
export function guardRead(brief: ReadBrief, current: () => boolean): void {
  const list = guards.get(brief) ?? [];
  list.push(current);
  guards.set(brief, list);
}

/** Remote sources must still agree after the last dependent projection. */
export function beforeDisclosure(brief: ReadBrief, verify: () => Promise<void>): void {
  const list = verification.get(brief) ?? [];
  list.push(verify);
  verification.set(brief, list);
}

export async function verifyRead(brief: ReadBrief, signal: AbortSignal): Promise<void> {
  for (const verify of verification.get(brief) ?? []) {
    signal.throwIfAborted();
    await verify();
    signal.throwIfAborted();
  }
}

export async function checkRead(brief: ReadBrief, store: Store, scope: Scope): Promise<void> {
  if (guards.get(brief)?.some((current) => !current()) || (await readMark(store, scope, brief)) !== brief.mark) throw new ReadRefused("stale");
}

export class ReadRefused extends Error {
  override name = "ReadRefused";
  constructor(readonly reason: "oversized" | "stale" | "overload" | "unavailable" | "timeout", readonly busy?: WorkersBusy) {
    super(reason);
  }
}

// Send a private, measured snapshot of the payload. Queueing cannot leave a mutable
// row, map or agent in the caller's hands to grow between measurement and dispatch.
export interface Packet<T> {
  bytes: SharedArrayBuffer;
  readonly type?: T;
}

export type ReadResult<T> = { ok: true; packet: Packet<T> } | { ok: false; reason: ReadRefused["reason"] };

/** Bound the walk before encoding. Charge repeated strings and collection slots even
 * when the encoder could intern them. Never stringify or expand a whole map to count it. */
export function checkBytes(value: unknown, limits: Pick<ReadLimits, "readBytes">): number {
  let left = limits.readBytes;
  const seen = new Set<object>();
  const visit = (item: unknown): void => {
    if (--left < 0) throw new ReadRefused("oversized");
    if (typeof item === "string") {
      if (item.length > left || (left -= Buffer.byteLength(item)) < 0) throw new ReadRefused("oversized");
    } else if (typeof item === "object" && item !== null && !seen.has(item)) {
      seen.add(item);
      if (item instanceof Map) {
        if (item.size > left) throw new ReadRefused("oversized");
        for (const [key, v] of item) { visit(key); visit(v); }
      } else if (Array.isArray(item) || item instanceof Set) {
        if ((Array.isArray(item) ? item.length : item.size) > left) throw new ReadRefused("oversized");
        for (const v of item) visit(v);
      } else {
        const proto = Object.getPrototypeOf(item);
        if (proto !== Object.prototype && proto !== null) throw new ReadRefused("unavailable");
        for (const key in item) if (Object.hasOwn(item, key)) {
          visit(key);
          visit((item as Record<string, unknown>)[key]);
        }
      }
    }
  };
  visit(value);
  return limits.readBytes - left;
}

export function pack<T>(brief: Pick<ReadBrief, "remaining">, value: T): Packet<T> {
  checkBytes(value, { readBytes: brief.remaining });
  const bytes = serialize(value);
  if (bytes.byteLength > brief.remaining) throw new ReadRefused("oversized");
  brief.remaining -= bytes.byteLength;
  return { bytes };
}

/** The input encoded the balance before it left the caller. Debit that same packet
 * here, then charge the reply before it leaves the worker. */
export function unpack<T extends { brief: ReadBrief }>(packet: Packet<T>): T {
  const input = deserialize(packet.bytes) as T;
  input.brief.remaining -= packet.bytes.byteLength;
  return input;
}

export function checked<T>(brief: ReadBrief, result: ReadResult<T>, active?: AbortSignal): T {
  active?.throwIfAborted();
  if (!result.ok) throw new ReadRefused(result.reason);
  if (result.packet.bytes.byteLength > brief.remaining) throw new ReadRefused("oversized");
  brief.remaining -= result.packet.bytes.byteLength;
  return deserialize(result.packet.bytes) as T;
}

/** A same-tail rebase can change the head without changing the fold mark.
 * Project just the small columns, never the chat's whole serialized path. */
export async function readMark(store: Store, scope: Scope, version: Pick<ReadBrief, "trial" | "job">): Promise<string> {
  const { user, chat, turn } = scope;
  const row = await store.db.get('SELECT head, revision, deleted FROM chat WHERE "user" = $1 AND id = $2', [user, chat]);
  const at = turn === undefined ? null : await store.db.get('SELECT node, status, message, hash, generation, joined FROM turn WHERE "user" = $1 AND chat = $2 AND id = $3', [user, chat, turn]);
  if (turn !== undefined && !at) throw new ReadRefused("stale");
  const trial = version.trial && turn ? await store.db.get(
    'SELECT id, updated, base_upto, is_table FROM trial WHERE "user" = $1 AND turn = $2 AND name = $3 AND status = \'open\' ORDER BY id DESC LIMIT 1',
    [user, turn, version.trial],
  ) : null;
  const job = version.job ? await store.db.get<{ chat: string | null }>(
    'SELECT chat, turn, state, ended FROM job WHERE "user" = $1 AND id = $2',
    [user, version.job],
  ) : null;
  if (job?.chat && job.chat !== chat) throw new ReadRefused("stale");
  return JSON.stringify([await store.markOf(user, chat), row, at, trial, job]);
}

export async function admitted<T>(reads: ToolReads, scope: Scope, signal: AbortSignal | undefined,
  work: (brief: ReadBrief, signal: AbortSignal) => Promise<T>, version: Pick<ReadBrief, "trial" | "job"> = {}): Promise<T> {
  const { workers, store, files, stopping } = reads;
  const authorized = async () => {
    const at = await reads.scope?.();
    if ((reads.owner && reads.owner() !== scope.user) ||
        (at && (at.user !== scope.user || at.chat !== scope.chat || at.session !== scope.session || at.turn !== scope.turn))) throw new ReadRefused("stale");
  };
  // The pool ends an isolated reader on abort. Host operations already issued must
  // finish under their own owner, with every subsequent step fenced.
  const { readTimeoutSeconds } = CONFIG_DEFAULTS.workers;
  const timeout = reads.timeoutMs === undefined ? (readTimeoutSeconds === null ? null : readTimeoutSeconds * 1000) : reads.timeoutMs;
  const clock = new AbortController();
  const deadline = clock.signal;
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (timeout !== null) {
    const end = performance.now() + timeout;
    const tick = () => {
      const left = end - performance.now();
      if (left <= 0) clock.abort();
      else timer = setTimeout(tick, Math.min(Math.ceil(left), 0x7fff_ffff));
    };
    tick();
  }
  const active = AbortSignal.any([workers.closed, deadline, ...(stopping ? [stopping] : []), ...(signal ? [signal] : [])]);
  const unavailable = () => new ReadRefused(deadline.aborted ? "timeout" : "unavailable");
  const stopped = Promise.withResolvers<never>();
  const cancel = () => stopped.reject(signal?.aborted ? signal.reason : unavailable());
  active.addEventListener("abort", cancel, { once: true });
  // A host read already in flight may have no cancellation API. Stop waiting immediately,
  // but keep its capacity charged until it actually returns and observes the fence.
  const run = async () => {
    let release: (() => void) | undefined;
    try {
      active.throwIfAborted();
      await authorized();
      release = await workers.waitRead(scope.user, active);
      active.throwIfAborted();
      await authorized();
      const mark = await readMark(store, scope, version);
      const levels = files && await portTexts({
        layers: (at) => files.layers(at),
        read: (at, file) => { active.throwIfAborted(); return files.read(at, file); },
      }, scope);
      active.throwIfAborted();
      const config = levels && readConfig(levels, null, controls);
      const limits = config ? readLimits((s) => config.value(s)) : readLimits();
      limits.readBytes = reads.readBytes ?? limits.readBytes;
      limits.readSources = reads.readSources ?? limits.readSources;
      const brief = { path: store.db.connectionUrl ?? "", settings: reads.settings ?? {}, mark, limits, remaining: limits.readBytes, ...version };
      // Preparation and worker admission are independent. Nested lore
      // lookups must be able to prepare even on a single-thread host.
      release();
      release = undefined;
      const result = await work(brief, active);
      active.throwIfAborted();
      await authorized();
      await checkRead(brief, store, scope);
      if (verification.has(brief)) {
        await verifyRead(brief, active);
        active.throwIfAborted();
        await authorized();
        await checkRead(brief, store, scope);
      }
      return result;
    } catch (error) {
      signal?.throwIfAborted();
      if (active.aborted || error instanceof WorkersClosed) throw unavailable();
      if (error instanceof WorkersBusy) throw new ReadRefused("overload", error);
      if (error instanceof ReadRefused) throw error;
      throw new ReadRefused("unavailable");
    } finally {
      release?.();
    }
  };
  try {
    return await Promise.race([stopped.promise, run()]);
  } finally {
    clearTimeout(timer);
    active.removeEventListener("abort", cancel);
  }
}
