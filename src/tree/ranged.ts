// A file read a part at a time (plan §5, §14: a session file or a transcript opened on a phone): lines
// from one on, or bytes from an offset, read as a stream so that no more of the file than the part is
// held. The file's size and its count of lines come with it, for the page to say where it is in the file.
// The same pass can hash the file, and, where the file's hash and lines are known already, stops once the
// part is read.

import { createHash, type Hash } from "node:crypto";
import { type ExecutionEnv, FileError, hostDisk, type HostDisk, machineEnv } from "rp-harness/helpers";

type EnvContext = Parameters<ExecutionEnv["openBinaryReader"]>[2];

const NOOP_SPAN = {
  startSpan: async <T>(_options: unknown, callback: (span: unknown) => T | Promise<T>) => await callback(NOOP_SPAN),
  addLink() {},
  addEvent() {},
  setAttributes() {},
  setStatus() {},
};

/** Background context for `ExecutionEnv` binary reader calls without importing Pi's context package directly. */
export const BG_CONTEXT = {
  abortSignal: undefined,
  telemetry: NOOP_SPAN,
  value: () => undefined,
  toString: () => "[Context BACKGROUND_CONTEXT]",
} as unknown as EnvContext;

let fallbackDisk: HostDisk | undefined;

/** Shared default `HostDisk` over this machine's environment for callers outside `treeFiles`. */
export function defaultDisk(): HostDisk {
  return (fallbackDisk ??= hostDisk(machineEnv(), { flushFolders: false }));
}

/** A part of a file, as whole lines. */
export interface LinesRead {
  text: string;
  /** The first line it holds (from 1) and the last (`from - 1` when it holds none). */
  from: number;
  to: number;
  /** The file's lines in all: a last line without its break counts. */
  lines: number;
  /** The file's size in bytes. */
  bytes: number;
  /** The SHA-256 of the whole file, lower-case hex: of the bytes that this very pass read, whatever part of them the text holds. */
  hash: string;
}

/** A part of a file, as bytes (a part that cuts a character shows the break as the replacement character). */
export interface BytesRead {
  text: string;
  offset: number;
  length: number;
  lines: number;
  bytes: number;
  /** The SHA-256 of the whole file, lower-case hex. */
  hash: string;
}

/** What one pass over a file found: the lines asked for, and the file's lines in all (null where the pass stopped once it had them). */
export interface Scanned {
  text: string;
  lines: number | null;
}

const NEWLINE = 10;
const CHUNK_BYTES = 1 << 20;

/**
 * Reads the lines `from` to `from + count - 1` of a file as a stream. With `hash`, every byte of the file goes into it; with `early`,
 * the pass stops once the lines are read (the file's lines in all are then not known, and a hash is not whole).
 */
export async function scan(disk: string, from: number, count: number, options: { hash?: Hash; early?: boolean; host?: HostDisk } = {}): Promise<Scanned> {
  const d = options.host ?? defaultDisk();
  const opened = await d.env.openBinaryReader(disk, undefined, BG_CONTEXT);
  if (!opened.ok) throw opened.error;
  const reader = opened.value;
  const parts: Buffer[] = [];
  const last = from + count - 1;
  let line = 1;
  let lastByte = -1;
  let any = false;
  try {
    for (let offset = 0; ; ) {
      const read = await reader.read(offset, CHUNK_BYTES, BG_CONTEXT);
      if (!read.ok) throw read.error;
      if (read.value.byteLength === 0) break;
      const chunk = Buffer.from(read.value.buffer, read.value.byteOffset, read.value.byteLength);
      offset += chunk.length;
      options.hash?.update(chunk);
      any = true;
      let at = 0;
      while (at < chunk.length) {
        const found = chunk.indexOf(NEWLINE, at);
        const end = found === -1 ? chunk.length : found + 1;
        if (line >= from && line <= last) parts.push(chunk.subarray(at, end));
        if (found !== -1) line++;
        at = end;
      }
      lastByte = chunk.at(-1) ?? lastByte;
      if (options.early === true && line > last) return { text: Buffer.concat(parts).toString("utf8"), lines: null };
    }
  } finally {
    await reader.close(BG_CONTEXT);
  }
  return { text: Buffer.concat(parts).toString("utf8"), lines: !any ? 0 : lastByte === NEWLINE ? line - 1 : line };
}

/** The lines `from` to `from + count - 1` of a file (count 0 reads none, and counts the lines), how many lines it has, and the whole file's hash. */
export async function readLines(disk: string, from: number, count: number, host: HostDisk = defaultDisk()): Promise<LinesRead> {
  const info = await host.info(disk);
  if (info === undefined) throw new FileError("not_found", `No such file: ${disk}`, disk);
  const bytes = info.size;
  const hash = createHash("sha256");
  const read = await scan(disk, from, count, { hash, host });
  const lines = read.lines ?? 0;
  return { text: read.text, from, to: Math.min(from + count - 1, lines), lines, bytes, hash: hash.digest("hex") };
}

/** A file's SHA-256, lower-case hex, read as a stream; null when there is no such file. What a write that names the hash it read is held to. */
export async function hashOf(disk: string, host: HostDisk = defaultDisk()): Promise<string | null> {
  const opened = await host.env.openBinaryReader(disk, undefined, BG_CONTEXT);
  if (!opened.ok) {
    if (opened.error.code === "not_found" || opened.error.code === "not_directory" || opened.error.code === "is_directory") return null;
    throw opened.error;
  }
  const reader = opened.value;
  const hash = createHash("sha256");
  try {
    for (let offset = 0; ; ) {
      const read = await reader.read(offset, CHUNK_BYTES, BG_CONTEXT);
      if (!read.ok) throw read.error;
      if (read.value.byteLength === 0) break;
      hash.update(read.value);
      offset += read.value.byteLength;
    }
  } finally {
    await reader.close(BG_CONTEXT);
  }
  return hash.digest("hex");
}

/** `length` bytes of a file from `offset`, and how many lines the file has. */
export async function readBytes(disk: string, offset: number, length: number, host: HostDisk = defaultDisk()): Promise<BytesRead> {
  const opened = await host.env.openBinaryReader(disk, undefined, BG_CONTEXT);
  if (!opened.ok) throw opened.error;
  const reader = opened.value;
  let bytes: number;
  let chunk: Uint8Array;
  try {
    const info = await reader.info(BG_CONTEXT);
    if (!info.ok) throw info.error;
    bytes = info.value.size;
    const want = Math.max(0, Math.min(length, bytes - offset));
    if (want === 0) {
      chunk = new Uint8Array(0);
    } else {
      const read = await reader.read(offset, want, BG_CONTEXT);
      if (!read.ok) throw read.error;
      chunk = read.value;
    }
  } finally {
    await reader.close(BG_CONTEXT);
  }
  const counted = await readLines(disk, 1, 0, host);
  return { text: Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString("utf8"), offset, length: chunk.byteLength, lines: counted.lines, bytes, hash: counted.hash };
}
