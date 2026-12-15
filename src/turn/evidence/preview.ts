// §5.continuity. Read-only adjacency pages. A child cursor walks one more hop
// at the original cut. Neither omitted rows nor global sequence numbers go on the wire.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { EvidenceEdge, Ref } from "rp-harness/contract";
import type { EvidenceService } from "../evidence";
import { digest, encode, EvidenceError, requireEvidence } from "./scope";

const key = randomBytes(32);
type Position = { scope: string; source: string; direction: "from" | "to"; high: number; through: number };

function cursor(position: Position): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = cipher.update(encode(position));
  return Buffer.concat([iv, data, cipher.final(), cipher.getAuthTag()]).toString("base64url");
}

function open(token: string): Position {
  try {
    const data = Buffer.from(token, "base64url");
    const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    cipher.setAuthTag(data.subarray(-16));
    return JSON.parse(Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]).toString());
  } catch {
    throw new EvidenceError("stale");
  }
}

export type PreviewQuery = { source: Ref; direction: "from" | "to"; cursor?: string; signal?: AbortSignal };
type Item = Pick<EvidenceEdge, "id" | "from" | "to" | "relation" | "strength" | "reasonRef">
  & { related: ReturnType<EvidenceService["describe"]>; descendants: string; supports: string };

export function preview(service: EvidenceService, query: PreviewQuery): { items: Item[]; next?: string } {
  const { db, user, path, host } = service;
  const { source, direction, signal } = query;
  service.check("read", service.scope, signal);
  service.bounded(query.cursor ?? "");
  requireEvidence(service.readable(source), "unavailable");
  const scope = digest([service.scope, host.recipient]);
  const pos = query.cursor ? open(query.cursor) : {
    scope, source: digest(source), direction, through: 0,
    high: db.query<{ high: number }, []>("SELECT coalesce(max(seq),0) AS high FROM evidence_edge").get()!.high,
  };
  requireEvidence(pos.scope === scope && pos.source === digest(source) && pos.direction === direction, "stale");
  const column = direction === "from" ? "source" : "derived";
  const seek = db.query<{ seq: number; body: string }, [string, string, string, string, number, number]>(
    `SELECT e.seq,e.body FROM evidence_audience a CROSS JOIN evidence_edge e ON e.seq=a.edge AND e.user=a.user
      WHERE a.user=? AND a.path=? AND a.reader=? AND a.${column}=? AND a.edge>? AND a.edge<=? ORDER BY a.edge LIMIT 1`);
  const items: Item[] = [];
  let bytes = host.bytes - cursor(pos).length - 64;
  for (let i = 0; i < host.rows; i++) {
    signal?.throwIfAborted();
    const row = seek.get(user, path, host.recipient, pos.source, pos.through, pos.high);
    if (!row) return { items };
    const edge: EvidenceEdge = JSON.parse(row.body);
    const { id, from, to, relation, strength, reasonRef } = edge;
    if (edge.audience.includes(host.recipient) && service.readable(from) && service.readable(to)
      && (!reasonRef || service.readable(reasonRef))) {
      const node = digest(direction === "from" ? to : from);
      const related = service.describe(direction === "from" ? to : from);
      const item = { id, from, to, relation, strength, reasonRef, related,
        descendants: cursor({ ...pos, source: node, through: 0, direction: "from" }),
        supports: cursor({ ...pos, source: node, through: 0, direction: "to" }) };
      bytes -= Buffer.byteLength(encode(item)) + 1;
      if (bytes < 0) {
        requireEvidence(items.length, "unavailable");
        break;
      }
      items.push(item);
    }
    pos.through = row.seq;
  }
  return { items, next: cursor(pos) };
}
