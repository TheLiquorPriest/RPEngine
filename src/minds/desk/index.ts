// CORE §5.2 and API ch. 5. Desk paths are relative to desk/cast/<actorId>/.
// Authorize before touching even the directory index. Session grants outrank supplied seat hints.
import {
  canInspect, checkTurn, isOwnSeat, MembraneForbiddenError, pageSize,
  type MindKey, type MindSql, type SeatCaller, type Viewer,
} from "../tiers/access";

export type DeskAccess = MindKey & SeatCaller & Partial<Viewer>;

function authorize(key: DeskAccess) {
  if (key.callerPrincipal) {
    const { callerPrincipal, veilState } = key;
    if (isOwnSeat(callerPrincipal, key) || (veilState && canInspect({ callerPrincipal, veilState }))) return;
  } else if ((key.actorId && key.callerSeatId === key.actorId)
    || key.callerRole === "Author" || key.callerRole === "Keeper") return;
  throw new MembraneForbiddenError();
}

function authorizeDoc(input: DeskAccess & { docPath: string }) {
  authorize(input);
  if (input.docPath.includes("\\") || input.docPath.includes("\0")
    || input.docPath.split("/").some(part => !part || part === "." || part === "..")) {
    throw new TypeError("Invalid desk path");
  }
}

export async function listPrivateDeskDocs(sql: MindSql, input: DeskAccess & { afterPath?: string; limit?: number }) {
  authorize(input);
  const rows = await sql`SELECT doc_path, updated_at_turn_seq, octet_length(content_md) AS bytes
    FROM rpe_v5.rpe_cast_private_desk WHERE branch_id = ${input.branchId} AND actor_id = ${input.actorId}
      AND doc_path > ${input.afterPath ?? ""} ORDER BY doc_path LIMIT ${pageSize(input.limit)}`;
  return rows.map(r => ({ docPath: String(r.doc_path), updatedAtTurnSeq: Number(r.updated_at_turn_seq), bytes: Number(r.bytes) }));
}

export async function readPrivateDeskDoc(sql: MindSql, input: DeskAccess & { docPath: string }) {
  authorizeDoc(input);
  const [row] = await sql`SELECT content_md, updated_at_turn_seq FROM rpe_v5.rpe_cast_private_desk
    WHERE branch_id = ${input.branchId} AND actor_id = ${input.actorId} AND doc_path = ${input.docPath}`;
  if (row) return { docPath: input.docPath, contentMd: String(row.content_md), updatedAtTurnSeq: Number(row.updated_at_turn_seq) };
}

export async function writePrivateDeskDoc(sql: MindSql, input: DeskAccess & {
  docPath: string; contentMd: string; turnSeq: number;
}) {
  authorizeDoc(input);
  checkTurn(input.turnSeq);
  const { branchId, actorId, docPath, contentMd, turnSeq } = input;
  await sql`INSERT INTO rpe_v5.rpe_cast_private_desk (branch_id, actor_id, doc_path, content_md, updated_at_turn_seq)
    VALUES (${branchId}, ${actorId}, ${docPath}, ${contentMd}, ${turnSeq})
    ON CONFLICT (branch_id, actor_id, doc_path) DO UPDATE SET content_md = excluded.content_md,
      updated_at_turn_seq = excluded.updated_at_turn_seq`;
  return { docPath, contentMd, updatedAtTurnSeq: turnSeq };
}

export async function deletePrivateDeskDoc(sql: MindSql, input: DeskAccess & { docPath: string }) {
  authorizeDoc(input);
  const deleted = await sql`DELETE FROM rpe_v5.rpe_cast_private_desk
    WHERE branch_id = ${input.branchId} AND actor_id = ${input.actorId} AND doc_path = ${input.docPath}`;
  return deleted.count === 1;
}
