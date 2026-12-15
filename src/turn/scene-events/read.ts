// §5.5. Seek one reader's dense ordinals under one read-only WAL cut.
// Missing evidence advances the cursor. No other reader's sequence is exposed.
import type { Scope } from "rp-harness/contract";
import { type Packet, type ReadBrief, ReadRefused, unpack } from "../../app/workers/reads";
import { snapshot } from "../../iface/read-snapshot";
import type { ScenePage } from "../../shared/scene-events";
import { digest, sequence } from "../evidence/scope";
import { STORE_AREAS } from "../store-areas";
import { ceiling, type SceneRevision } from "./record";

export interface SceneInput {
  brief: ReadBrief;
  scope: Scope & { turn: string };
  node: string;
  path: string;
  scene: string;
  recipient: string;
  feed: string;
  beat?: string;
  take?: string;
  through: number;
  high: number;
  rows: number;
  bytes: number;
}

export type Scan = Pick<ScenePage, "items" | "gaps" | "through">;

export async function sceneRead(packet: Packet<SceneInput>) {
  const input = unpack(packet);
  const { brief, scope, node, path, scene, recipient, feed, beat, take, high } = input;
  const { user, turn } = scope;
  return snapshot<Scan>(STORE_AREAS, brief, scope, async store => {
    const db = store.db;
    const max = ceiling(db, user, turn, feed);
    if (max === undefined || max < high || input.through > high) throw new ReadRefused("stale");
    const scan: Scan = { items: [], gaps: [], through: sequence(input.through) };
    const read = db.query<{ size: number | null; body: string | null; extra: string | null }, [number, string, string, string, string, string]>(
      `SELECT octet_length(r.body) AS size, CASE WHEN octet_length(r.body)<=? THEN r.body END AS body,
          CASE WHEN octet_length(m.extra)=64 THEN m.extra END AS extra
         FROM turn_ledger_meta m LEFT JOIN evidence_revision r
           ON r.seq=CAST(m.value AS INTEGER) AND r.user=m.user AND r.path=?
        WHERE m.user=? AND m.turn=? AND m.kind=? AND m.key=?`
    );
    const bytes = Math.min(input.bytes, brief.remaining);
    let left = bytes;
    const last = Math.min(high, input.through + Math.min(input.rows, brief.limits.readSources));
    for (let n = input.through + 1; n <= last; n++) {
      const seq = sequence(n);
      const row = read.get(left, path, user, turn, feed, "seq:" + seq);
      if (row?.size && row.size > left && row.size <= bytes) break;
      let reason: ScenePage["gaps"][number]["reason"] = "missing";
      if (row?.body) {
        left -= row.size ?? 0;
        reason = "unreadable";
        try {
          const record: SceneRevision = JSON.parse(row.body);
          const event = record.event;
          if (row.extra === digest([feed, seq, record]) && record.node === node && event.generation
              && record.basis.scope.turn === turn && event.scene === scene && record.audience.includes(recipient)) {
            if ((!beat || event.beat === beat) && (!take || event.take === take)) scan.items.push({ ...event, seq });
            scan.through = seq;
            continue;
          }
        } catch {
          // Corrupt evidence is an explicit hole, never an invitation to reconstruct it.
        }
      } else if (row?.size && row.size > bytes) reason = "oversize";
      const gap = { seq, reason };
      const cost = Buffer.byteLength(JSON.stringify(gap)) + 1;
      if (cost > left && scan.through === sequence(input.through)) throw new ReadRefused("oversized");
      if (cost > left) break;
      left -= cost;
      scan.gaps.push(gap);
      scan.through = seq;
    }
    return scan;
  });
}
