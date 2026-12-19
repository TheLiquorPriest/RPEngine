// CORE §§2.1, 5, 7.1 and API §§1, 5. Caller facts come from the bound seat or session,
// never a character tool argument. SQL primitives also run inside the kernel commit transaction.
import type { Sql, TransactionSql } from "postgres";
import type { AuthPrincipal, SeatRole } from "../../kernel/types";

export type MindSql = Sql | TransactionSql;
export interface ActorKey {
  branchId: string;
  actorId: string;
}
export interface MindKey extends ActorKey {
  worldId: string;
}
export interface SeatCaller {
  callerSeatId?: string;
  callerRole?: SeatRole;
  explicitShowrunnerEdit?: boolean;
}
export type MindWrite = MindKey & SeatCaller;

export class MembraneForbiddenError extends Error {
  readonly status = 403;
  readonly code = "membrane_forbidden";
  constructor() {
    super("This seat cannot access that record.");
    this.name = "MembraneForbiddenError";
  }
}

export class SeatForbiddenError extends Error {
  readonly status = 403;
  readonly code = "seat_forbidden";
  constructor() {
    super("This view is outside your seat.");
    this.name = "SeatForbiddenError";
  }
}

export function requireWriter(key: ActorKey & SeatCaller) {
  if (!(key.actorId && key.callerSeatId === key.actorId) && key.callerRole !== "Keeper"
    && !(key.callerRole === "Author" && key.explicitShowrunnerEdit === true)) {
    throw new MembraneForbiddenError();
  }
}

export function requireAuthor(key: SeatCaller) {
  if (key.callerRole !== "Author") throw new MembraneForbiddenError();
}

export interface Viewer {
  callerPrincipal: AuthPrincipal;
  veilState: "open" | "down";
}

export function canInspect({ callerPrincipal: p, veilState }: Viewer) {
  return p.authenticated && p.principalKind === "owner" && p.veilPolicy === "open" && veilState === "open";
}

export function isOwnSeat(p: AuthPrincipal, key: MindKey) {
  return p.authenticated && p.principalKind !== "hud_companion"
    && (p.principalKind === "owner" || (p.worldId === key.worldId && p.branchId === key.branchId))
    && (p.seatId === key.actorId || p.seatId === `character:${key.actorId}`);
}

export function pageSize(n = 50) {
  if (!Number.isInteger(n) || n < 1 || n > 200) throw new RangeError("Invalid page size");
  return n;
}

export function checkTurn(turnSeq: number) {
  if (!Number.isSafeInteger(turnSeq) || turnSeq < 0) throw new RangeError("Invalid turn");
}

export function atomic<T>(sql: MindSql, fn: (tx: TransactionSql) => Promise<T>) {
  return "savepoint" in sql ? sql.savepoint(fn) : sql.begin(fn);
}

export function onBranch<T>(sql: MindSql, key: Pick<MindKey, "worldId" | "branchId">,
  fn: (tx: TransactionSql) => Promise<T>) {
  return atomic(sql, async tx => {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${key.worldId + ":" + key.branchId}))`;
    return fn(tx);
  });
}
