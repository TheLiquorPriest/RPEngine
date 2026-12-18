// §5.continuity. Read-only adjacency pages. A child cursor walks one more hop
// at the original cut. Neither omitted rows nor global sequence numbers go on the wire.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { EvidenceEdge, Ref } from "../../app/host-contracts";
import type { EvidenceService } from "../evidence";
import { digest, encode, EvidenceError, ReadBudget, requireEvidence } from "./scope";

const key = randomBytes(32);
type Position = { scope: string; source: string; direction: "from" | "to"; high: number; through: number };

function cursor(position: Position): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = cipher.update(encode(position).padEnd(256));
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
type Described = Awaited<ReturnType<EvidenceService["describe"]>>;
type Item = Pick<EvidenceEdge, "id" | "from" | "to" | "relation" | "strength" | "reasonRef">
  & { related: Described; descendants: string; supports: string };

export async function preview(
  service: EvidenceService,
  query: PreviewQuery,
  budget: ReadBudget,
  describe: (ref: Ref) => Promise<Item["related"] | undefined> | Item["related"] | undefined,
): Promise<{ items: Item[]; next?: string }> {
  const { db, user, path, host } = service;
  const { source, direction, signal } = query;
  await service.check("read", service.scope, signal);
  service.bounded([query.cursor ?? "", source]);
  requireEvidence(await describe(source), "unavailable");
  const scope = digest([service.scope, host.recipient]);
  const pos = query.cursor
    ? open(query.cursor)
    : {
        scope,
        source: digest(source),
        direction,
        through: 0,
        high: (await db.get<{ high: number }>("SELECT coalesce(max(seq), 0)::bigint AS high FROM evidence_edge"))!.high,
      };
  requireEvidence(pos.scope === scope && pos.source === digest(source) && pos.direction === direction, "stale");
  const column = direction === "from" ? "source" : "derived";
  const seekSql = `SELECT e.seq, CASE WHEN octet_length(e.body) <= $1 THEN e.body END AS body
    FROM evidence_audience a JOIN evidence_edge e ON e.seq = a.edge AND e."user" = a."user" AND e.path = a.path
    WHERE a."user" = $2 AND a.path = $3 AND a.reader = $4 AND a.${column} = $5 AND a.edge > $6 AND a.edge <= $7
    ORDER BY a.edge LIMIT 1`;
  const items: Item[] = [];
  let bytes = host.bytes - cursor(pos).length - 64;
  const start = pos.through;
  while (budget.rows) {
    signal?.throwIfAborted();
    const row = await db.get<{ seq: number; body: string | null }>(seekSql, [budget.bytes, user, path, host.recipient, pos.source, pos.through, pos.high]);
    if (!row) return { items };
    if (row.body === null && pos.through !== start) break;
    const edge: EvidenceEdge = JSON.parse(budget.take(row.body));
    const { id, from, to, relation, strength, reasonRef } = edge;
    const other = direction === "from" ? to : from;
    let related: Item["related"] | undefined;
    try {
      if (edge.audience.includes(host.recipient) && digest(direction === "from" ? from : to) === pos.source
        && (!reasonRef || (await describe(reasonRef)))) related = await describe(other);
    } catch (error) {
      if (pos.through !== start && error instanceof EvidenceError && error.code === "unavailable") break;
      throw error;
    }
    if (related) {
      const node = digest(other);
      const item = {
        id, from, to, relation, strength, reasonRef, related,
        descendants: cursor({ ...pos, source: node, through: 0, direction: "from" }),
        supports: cursor({ ...pos, source: node, through: 0, direction: "to" }),
      };
      bytes -= Buffer.byteLength(encode(item)) + 1;
      if (bytes < 0) {
        requireEvidence(items.length, "unavailable");
        break;
      }
      items.push(item);
    }
    pos.through = row.seq;
  }
  requireEvidence(pos.through > start, "unavailable");
  return { items, next: cursor(pos) };
}
