// CORE §§2.1, 5.2, 7.1 and API ch. 5. Resolve desk authority before any path,
// listing or content query. A bound player grant always outranks a seat hint.
import type { Fragment } from "postgres";
import {
  canInspect, checkTurn, isOwnSeat, lineage, MembraneForbiddenError, onBranch, pageSize, recordChanges,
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
  if (veilState !== "down" && (callerRole === "Author" || callerRole === "Keeper")) return true;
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
  if (!key.callerPrincipal && key.veilState !== "down") {
    switch (key.callerRole) {
      case "Co-Writer": case "GM": case "Co-GM": case "Clerk": case "Stage Director": case "Workshop Architect": return;
      case "Narrator": case "Editor": if (key.briefed === true) return; break;
      case "Referee": if (key.scene === true || key.inScene === true) return; break;
      case "Assistant": if (key.veilState === "open") return; break;
    }
  }
  throw new MembraneForbiddenError();
}

export function deskOwner(role:DeskAccess["callerRole"],actorId:string) {
  return role==="Author" && actorId==="author" ? "lead" : actorId;
}

function checkPath(path: string) {
  if (path==="migration/v4.json" || path.includes("\\") || path.includes("\0") || path.split("/").some(part => !part || part === "." || part === "..")) {
    throw new TypeError("Invalid desk path");
  }
}

export function documents(sql: MindSql, input: MindKey, path?: string, after = "", actor: Fragment = sql`${input.actorId}`) {
  return sql`SELECT * FROM (
    SELECT DISTINCT ON (p.doc_path) p.doc_path,p.content_md,p.state_seq,p.deleted,p.retcon_fence_id
      FROM lineage l JOIN rpe_v5.rpe_cast_private_desk p ON p.world_id=l.wid AND p.branch_id=l.bid AND p.state_seq<=l.cap
      WHERE p.doc_path<>'migration/v4.json' AND ${"callerRole" in input && input.callerRole==="Author" && input.actorId==="lead" ? sql`p.actor_id in ('lead','author')`:sql`p.actor_id=${actor}`} AND ${path == null ? sql`p.doc_path>${after}` : sql`p.doc_path=${path}`}
      ORDER BY p.doc_path,l.hop DESC,p.state_seq DESC,p.actor_id DESC
    ) latest WHERE NOT deleted AND retcon_fence_id IS NULL`;
}

export async function listPrivateDeskDocs(sql: MindSql, input: DeskAccess & { afterPath?: string; limit?: number }) {
  input={...input,actorId:deskOwner(input.callerRole,input.actorId)};
  authorizeRead(input);
  const limit = pageSize(input.limit);
  const rows = await sql`WITH ${lineage(sql, input)}
    SELECT doc_path AS item,state_seq AS seq,octet_length(content_md) AS bytes
    FROM (${documents(sql,input,undefined,input.afterPath)}) docs ORDER BY item LIMIT ${limit}`;
  return rows.map(r => ({ docPath: String(r.item), stateSeq: Number(r.seq), updatedAtTurnSeq: Number(r.seq), bytes: Number(r.bytes) }));
}

export async function readPrivateDeskDoc(sql: MindSql, input: DeskAccess & { docPath: string }) {
  input={...input,actorId:deskOwner(input.callerRole,input.actorId)};
  authorizeRead(input);
  checkPath(input.docPath);
  if (input.callerRole==="Author" && input.actorId==="lead" && /^layer-4\/unplayed-horizon-\d+\.md$/.test(input.docPath)) {
    const [note]=await sql`WITH ${lineage(sql,input)} SELECT a.content_inline,a.state_seq FROM lineage l
      JOIN rpe_v5.rpe_workspace_artifact a ON a.world_id=l.wid AND a.branch_id=l.bid AND a.state_seq<=l.cap
      WHERE a.scope_kind='window_desk' AND a.owner_seat_id IN ('lead','author') AND a.rel_path=${input.docPath}
        AND NOT a.is_cold_archive AND NOT a.deleted AND EXISTS (SELECT FROM rpe_v5.rpe_chronicle_turn t
          WHERE t.world_id=a.world_id AND t.branch_id=a.branch_id AND t.turn_seq=(a.metadata_jsonb->>'turnSeq')::bigint
            AND t.active_take_id=a.metadata_jsonb->>'takeId')
        ORDER BY l.hop DESC,a.state_seq DESC LIMIT 1`;
    if (note) return {docPath:input.docPath,contentMd:String(note.content_inline),stateSeq:Number(note.state_seq),updatedAtTurnSeq:Number(note.state_seq)};
  }
  const [row] = await sql`WITH ${lineage(sql, input)} ${documents(sql, input, input.docPath)} LIMIT 1`;
  if (row) return { docPath: input.docPath, contentMd: String(row.content_md), stateSeq: Number(row.state_seq), updatedAtTurnSeq: Number(row.state_seq) };
}

async function deskValue(sql: MindSql, input: DeskAccess & { docPath: string }) {
  const doc = await readPrivateDeskDoc(sql, input);
  return doc ? { contentMd: doc.contentMd, updatedAtTurnSeq: doc.updatedAtTurnSeq } : null;
}

export async function writePrivateDeskDoc(sql: MindSql, input: DeskAccess & {
  docPath: string; contentMd: string; turnSeq: number;
}) {
  input={...input,actorId:deskOwner(input.callerRole,input.actorId)};
  authorizeWrite(input);
  checkPath(input.docPath);
  checkTurn(input.turnSeq);
  const { branchId, actorId, docPath, contentMd, turnSeq } = input;
  return await onBranch(sql, input, async (tx, head) => {
    const previous = await deskValue(tx, input);
    const next = { contentMd, updatedAtTurnSeq: turnSeq };
    await tx`INSERT INTO rpe_v5.rpe_cast_private_desk (world_id,branch_id,actor_id,doc_path,content_md,state_seq)
      VALUES (${input.worldId},${branchId},${actorId},${docPath},${contentMd},${head})
      ON CONFLICT (world_id,branch_id,actor_id,doc_path,state_seq) DO UPDATE SET content_md=excluded.content_md,
        deleted=false,retcon_fence_id=null`;
    await recordChanges(tx, input, "desk", turnSeq, [{ actorId, docPath, previous, next }]);
    return { docPath, ...next };
  });
}

export async function deletePrivateDeskDoc(sql: MindSql, input: DeskAccess & { docPath: string; turnSeq?: number }) {
  input={...input,actorId:deskOwner(input.callerRole,input.actorId)};
  authorizeWrite(input);
  checkPath(input.docPath);
  return await onBranch(sql, input, async (tx, head) => {
    const previous = await deskValue(tx, input);
    if (!previous) return false;
    const { actorId, docPath } = input;
    await tx`INSERT INTO rpe_v5.rpe_cast_private_desk (world_id,branch_id,actor_id,doc_path,content_md,state_seq,deleted)
      VALUES (${input.worldId},${input.branchId},${actorId},${docPath},'',${head},true)
      ON CONFLICT (world_id,branch_id,actor_id,doc_path,state_seq) DO UPDATE SET content_md='',deleted=true`;
    await recordChanges(tx, input, "desk", input.turnSeq ?? head, [{ actorId, docPath, previous, next: null }]);
    return true;
  });
}
