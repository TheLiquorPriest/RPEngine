// CORE §§2.1, 5.2, 7.1 and API ch. 5. Resolve desk authority before any path,
// listing or content query. A bound player grant always outranks a seat hint.
import {
  canInspect, checkTurn, isOwnSeat, lineage, MembraneForbiddenError, onBranch, pageSize, recordChanges, versions,
  type MindKey, type MindSql, type SeatCaller, type Viewer,
} from "../tiers/access";

export type DeskAccess = MindKey & SeatCaller & Partial<Viewer> & {
  who?: string; briefed?: boolean; scene?: boolean; inScene?: boolean;
};

function writable(key: DeskAccess) {
  const { actorId, callerRole, callerSeatId, callerPrincipal, veilState } = key;
  if (callerPrincipal) {
    return isOwnSeat(callerPrincipal, key) || (!callerPrincipal.seatId && veilState === "open"
      && canInspect({ callerPrincipal, veilState }));
  }
  if (callerRole === "Author" || callerRole === "Keeper") return true;
  if (!actorId) return false;
  if (callerRole === "Ensemble") return key.who === actorId;
  return (callerRole === undefined || callerRole === "Principal Character" || callerRole === "Understudy")
    && (callerSeatId === actorId || callerSeatId === `character:${actorId}`);
}

export function authorizeWrite(key: DeskAccess) {
  if (!writable(key)) throw new MembraneForbiddenError();
}

export function authorizeRead(key: DeskAccess) {
  if (writable(key)) return;
  if (!key.callerPrincipal) {
    switch (key.callerRole) {
      case "Co-Writer": case "GM": case "Co-GM": case "Clerk": case "Director": case "Workshop Architect": return;
      case "Narrator": case "Editor": if (key.briefed === true) return; break;
      case "Referee": if (key.scene === true || key.inScene === true) return; break;
      case "Assistant": if (key.veilState === "open") return; break;
    }
  }
  throw new MembraneForbiddenError();
}

function checkPath(path: string) {
  if (path.includes("\\") || path.includes("\0") || path.split("/").some(part => !part || part === "." || part === "..")) {
    throw new TypeError("Invalid desk path");
  }
}

function documents(sql: MindSql, input: MindKey, path?: string, after = "", limit = 1) {
  return versions(sql, "desk", sql`${input.actorId}::text`, {
    source: sql`rpe_v5.rpe_cast_private_desk`, item: sql`p.doc_path`,
    value: path == null
      ? sql`jsonb_build_object('bytes',octet_length(p.content_md),'updatedAtTurnSeq',p.updated_at_turn_seq)`
      : sql`jsonb_build_object('contentMd',p.content_md,'updatedAtTurnSeq',p.updated_at_turn_seq)`,
  }, limit, path == null ? sql`item>${after}` : sql`item=${path}`);
}

export async function listPrivateDeskDocs(sql: MindSql, input: DeskAccess & { afterPath?: string; limit?: number }) {
  authorizeRead(input);
  const limit = pageSize(input.limit);
  const rows = await sql`WITH ${lineage(sql, input)}
    SELECT item, value->>'updatedAtTurnSeq' AS seq,
      coalesce((value->>'bytes')::int,octet_length(value->>'contentMd')) AS bytes
    FROM (${documents(sql, input, undefined, input.afterPath, limit)}) docs ORDER BY item LIMIT ${limit}`;
  return rows.map(r => ({ docPath: String(r.item), updatedAtTurnSeq: Number(r.seq), bytes: Number(r.bytes) }));
}

export async function readPrivateDeskDoc(sql: MindSql, input: DeskAccess & { docPath: string }) {
  authorizeRead(input);
  checkPath(input.docPath);
  const [row] = await sql`WITH ${lineage(sql, input)} ${documents(sql, input, input.docPath)}`;
  if (row) return { docPath: input.docPath, contentMd: String(row.value.contentMd), updatedAtTurnSeq: Number(row.value.updatedAtTurnSeq) };
}

async function deskValue(sql: MindSql, input: DeskAccess & { docPath: string }) {
  const doc = await readPrivateDeskDoc(sql, input);
  return doc ? { contentMd: doc.contentMd, updatedAtTurnSeq: doc.updatedAtTurnSeq } : null;
}

export async function writePrivateDeskDoc(sql: MindSql, input: DeskAccess & {
  docPath: string; contentMd: string; turnSeq: number;
}) {
  authorizeWrite(input);
  checkPath(input.docPath);
  checkTurn(input.turnSeq);
  const { branchId, actorId, docPath, contentMd, turnSeq } = input;
  return await onBranch(sql, input, async tx => {
    const previous = await deskValue(tx, input);
    const next = { contentMd, updatedAtTurnSeq: turnSeq };
    await tx`INSERT INTO rpe_v5.rpe_cast_private_desk (branch_id, actor_id, doc_path, content_md, updated_at_turn_seq)
      VALUES (${branchId}, ${actorId}, ${docPath}, ${contentMd}, ${turnSeq})
      ON CONFLICT (branch_id, actor_id, doc_path) DO UPDATE SET content_md = excluded.content_md,
        updated_at_turn_seq = excluded.updated_at_turn_seq`;
    await recordChanges(tx, input, "desk", turnSeq, [{ actorId, docPath, previous, next }]);
    return { docPath, ...next };
  });
}

export async function deletePrivateDeskDoc(sql: MindSql, input: DeskAccess & { docPath: string; turnSeq?: number }) {
  authorizeWrite(input);
  checkPath(input.docPath);
  return await onBranch(sql, input, async (tx, head) => {
    const previous = await deskValue(tx, input);
    if (!previous) return false;
    const { actorId, docPath } = input;
    await tx`DELETE FROM rpe_v5.rpe_cast_private_desk
      WHERE branch_id = ${input.branchId} AND actor_id = ${actorId} AND doc_path = ${docPath}`;
    await recordChanges(tx, input, "desk", input.turnSeq ?? head, [{ actorId, docPath, previous, next: null }]);
    return true;
  });
}
