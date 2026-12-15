// §5.3. A pre-index folder proves neither generation nor traffic. Read only
// explicitly attributed files and report a torn, missing or over-budget prefix.
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { TraceRecord } from "rp-harness/contract";
import { problemsOf, traceRecord } from "../../app";
import type { BoardKey, BoardRead } from "../../shared/board";
import { TURN_TRACE } from "../../tree";
import { same } from "../evidence/scope";
import type { Cursor } from "./inventory";

const known = (value: unknown): value is TraceRecord => problemsOf(traceRecord, value).length === 0;

export async function legacyPage(
  folder: string | null, key: BoardKey, revision: string, page: BoardRead, prior: Cursor["file"],
  bytes: number, scan: number, from: number, agent: string | undefined, seqs: number[] | undefined, signal: AbortSignal,
): Promise<Cursor["file"]> {
  const gap = (reason: BoardRead["gaps"][number]["reason"]) => { page.gaps.push({ ...key, reason }); };
  if (!folder) { gap("absent"); return; }
  signal.throwIfAborted();
  const file = await open(join(folder, TURN_TRACE), "r").catch((e: NodeJS.ErrnoException) => {
    gap(e.code === "ENOENT" ? "absent" : "unreadable");
  });
  if (!file) return;
  try {
    const stat = await file.stat();
    const stamp = JSON.stringify([revision, stat.ino, stat.size, stat.mtimeMs]);
    const start = prior?.offset ?? 0;
    if (prior && prior.stamp !== stamp) { gap("stale"); return; }
    if (!stat.isFile() || !stat.size) { gap("unreadable"); return; }
    const buffer = Buffer.alloc(Math.min(bytes, stat.size - start));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    signal.throwIfAborted();
    const after = await file.stat();
    if (stat.size !== after.size || stat.mtimeMs !== after.mtimeMs) { gap("stale"); return; }
    if (bytesRead !== buffer.length) { gap("unreadable"); return; }
    let through = prior?.through ?? null;
    let offset = 0;
    for (let i = 0; i < scan && offset < bytesRead; i++) {
      signal.throwIfAborted();
      const end = buffer.indexOf(10, offset);
      if (end < 0) {
        if (!offset || start + bytesRead === stat.size) {
          gap(start + bytesRead < stat.size ? "oversize" : "unreadable");
          return;
        }
        break;
      }
      const line = buffer.toString("utf8", offset, end);
      offset = end + 1;
      let record: unknown;
      try { record = JSON.parse(line); } catch { gap("unreadable"); continue; }
      if (!known(record) || !Number.isSafeInteger(record.seq) || record.seq < 1) { gap("unreadable"); continue; }
      if (record.run !== key.run || !same(record.scope, key.scope)) continue;
      if ("generation" in record || "path" in record) { gap("unavailable"); continue; }
      if (through !== null && record.seq <= through) { gap("unreadable"); continue; }
      const expected = (through ?? 0) + 1;
      if (record.seq > expected) page.gaps.push({ ...key, reason: "unknown", from: expected, to: record.seq });
      through = record.seq;
      if (through < from || (agent !== undefined && record.agent?.id !== agent) || (seqs && !seqs.includes(through))) continue;
      const { event, at } = record;
      if (seqs) page.gaps.push({ ...key, reason: "unavailable", from: through, to: through + 1 });
      page.rows.push({ ...key, at, seq: through, agent: record.agent, kind: event.kind,
        ...("call" in event && typeof event.call === "number" ? { call: event.call } : {}),
        ...(event.kind === "call_ended" ? { usage: event.usage } : {}) });
    }
    const more = start + offset < stat.size;
    page.watermarks.push({ ...key, epoch: page.epoch, asOf: revision, through, oldest: null, high: more ? null : through });
    if (!more && through === null) gap("absent");
    if (!more && through !== null && seqs) {
      for (const seq of seqs) if (seq > through) page.gaps.push({ ...key, reason: "absent", from: seq, to: seq + 1 });
    }
    if (more) return { stamp, through, offset: start + offset };
  } finally {
    await file.close();
  }
}
