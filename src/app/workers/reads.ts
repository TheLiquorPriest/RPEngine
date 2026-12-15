// The engine's read workers (§4.1, §6.8). Hold one admission across host lookups and the
// worker's read-only transaction. Neither a world nor a live database crosses the message port.
import type { FilesPort, Scope } from "rp-harness/contract";
import { SETTINGS } from "rp-harness/helpers";
import type { Store, StoreOptions, STORE_DEFAULTS } from "../../store/store";
import { portTexts, readConfig } from "../config-read";
import { WorkersBusy, WorkersClosed, type Workers } from "./pool";

export interface ReadLimits {
  perCall: number;
  maxAnswerBytes: number;
  charsPerToken: number;
}

const controls = ["tools.perCall", "tools.maxAnswerBytes", "tokens.charsPerToken"].map((key) => {
  const setting = SETTINGS.find((s) => s.key === key);
  if (!setting) throw new Error(key);
  return setting;
});

export function readLimits(value: (setting: typeof controls[number]) => unknown = (s) => s.default): ReadLimits {
  const [perCall, maxAnswerBytes, charsPerToken] = controls.map((s) => Number(value(s)));
  return { perCall: perCall!, maxAnswerBytes: maxAnswerBytes!, charsPerToken: charsPerToken! };
}

type StoreSettings = Pick<StoreOptions, keyof typeof STORE_DEFAULTS>;

export interface ToolReads {
  workers: Workers;
  store: Store;
  settings?: StoreSettings;
  files?: Pick<FilesPort, "layers" | "read">;
  stopping?: AbortSignal;
  /** Hard ceiling on one disposable read, including queue waits and host lookups. */
  timeoutMs?: number;
}

export interface ReadBrief {
  path: string;
  settings: StoreSettings;
  mark: string;
  limits: ReadLimits;
}

export class ReadRefused extends Error {
  override name = "ReadRefused";
  constructor(readonly reason: "oversized" | "stale" | "overload" | "unavailable" | "timeout") {
    super(reason);
  }
}

export type ReadResult<T> = { ok: true; value: T } | { ok: false; reason: ReadRefused["reason"] };

export function checked<T>(result: ReadResult<T>): T {
  if (!result.ok) throw new ReadRefused(result.reason);
  return result.value;
}

export function checkBytes(value: unknown, limits: ReadLimits): void {
  if (Buffer.byteLength(JSON.stringify(value)) > limits.maxAnswerBytes) throw new ReadRefused("oversized");
}

/** A same-tail rebase can change the head without changing the fold mark.
 * Project just the small columns, never the chat's whole serialized path. */
export function readMark(store: Store, scope: Scope): string {
  const { user, chat, turn } = scope;
  const row = store.db.query("SELECT head, revision, deleted FROM chat WHERE user = ? AND id = ?").get(user, chat);
  const at = turn === undefined ? null : store.db.query("SELECT node, status, message, hash FROM turn WHERE user = ? AND chat = ? AND id = ?").get(user, chat, turn);
  if (turn !== undefined && !at) throw new ReadRefused("stale");
  return JSON.stringify([store.markOf(user, chat), row, at]);
}

export async function admitted<T>(reads: ToolReads, scope: Scope, signal: AbortSignal | undefined,
  work: (brief: ReadBrief, signal: AbortSignal) => Promise<T>): Promise<T> {
  const { workers, store, files, stopping } = reads;
  // The pool ends an isolated reader on abort. Host operations already issued must
  // finish under their own owner, with every subsequent step fenced.
  const deadline = AbortSignal.timeout(reads.timeoutMs ?? 30_000);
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
      release = workers.admitRead(scope.user);
      const config = files && readConfig(await portTexts(files, scope), null, controls);
      active.throwIfAborted();
      const limits = config ? readLimits((s) => config.value(s)) : readLimits();
      const mark = readMark(store, scope);
      const result = await work({ path: store.db.filename, settings: reads.settings ?? {}, mark, limits }, active);
      active.throwIfAborted();
      if (readMark(store, scope) !== mark) throw new ReadRefused("stale");
      return result;
    } catch (error) {
      signal?.throwIfAborted();
      if (active.aborted || error instanceof WorkersClosed) throw unavailable();
      if (error instanceof WorkersBusy) throw new ReadRefused("overload");
      if (error instanceof ReadRefused) throw error;
      throw new ReadRefused("unavailable");
    } finally {
      release?.();
    }
  };
  try {
    return await Promise.race([stopped.promise, run()]);
  } finally {
    active.removeEventListener("abort", cancel);
  }
}
