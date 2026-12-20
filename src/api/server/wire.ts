// API §§1.3–1.4. Match before authorizing, validate before dispatch and keep errors on the wire plain.
import { compile, int, obj, opt, str, type Schema } from "@earendil-works/pi-schema";
import { makeApiError, type ApiErrorCode, type AuthPrincipal } from "../../kernel/types";
import type { Sql, TransactionSql } from "postgres";

export const world = "/worlds/:worldId";
export const branch = world + "/branches/:branchId";
export const id = str({ minLength: 1, maxLength: 128, pattern: "^[a-zA-Z0-9_@.:-]+$" });
export const label = str({ minLength: 1, maxLength: 512, pattern: "\\S" });
export const seq = int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
export const revision = { expectedHeadSeq: opt(seq), realityId: opt(id) };
export const page = { limit: opt(int({ minimum: 1, maximum: 200 })), cursor: opt(str({ maxLength: 512 })),
  asOfTurnSeq: opt(seq), realityId: opt(id) };
export const checkId = compile(id).check;
export const checkPath = compile(str({ minLength: 1, maxLength: 512, pattern: "^[^/\\\\\\x00-\\x1f]+$" })).check;
export const empty = obj({});
export const bytes = 256 * 1024;
export type Params = Record<string, string>;
export type Viewer = AuthPrincipal & { sessionId?: string; grantId?: string; expiresAt?: number };
export interface Context {
  sql: Sql;
  embedQuery?: (context: Context, query: string) => Promise<import("../../wiki").Embedding | undefined>;
  macroBatch?: (input: import("../../macros").MacroEvaluateRequest) => Promise<unknown>;
  runSync?: import("../../supervisor").KernelSupervisor["runSync"];
  params: Params;
  viewer: Viewer;
  signal: AbortSignal;
  w: string;
  b: string;
  session?: string;
}
export type Access = "simulate" | "open" | "play" | "mind" | "desk" | "owner" | "session" | "hud";
export type Route = {
  path: string;
  method: string;
  access: Access;
  plane: "actor" | "terminal" | "main";
  parse: (input: unknown) => unknown;
  run: (c: Context, input: unknown) => Promise<unknown>;
};
export function route<I>(method: string, path: string, access: Access, schema: Schema<I>,
  run: (c: Context, input: I) => Promise<unknown>, plane: Route["plane"] = method === "GET" ? "main" : "actor"): Route {
  const validator = compile(schema);
  return { method, path, access, plane, parse(input) {
    if (!validator.check(input)) invalid();
    return input;
  }, run: (c, input) => run(c, input as I) };
}

export class ApiFault extends Error {
  override name = "ApiFault";
  constructor(readonly code: ApiErrorCode, message: string, readonly details?: Record<string, unknown>) {
    super(message);
  }
}
export function invalid(message = "Check the names and values in this request."): never {
  throw new ApiFault("schema_invalid", message);
}
export function missing(): never { throw new ApiFault("not_found", "We couldn’t find that record."); }
export function conflict(): never {
  throw new ApiFault("head_seq_conflict", "This record changed. Refresh it and try again.");
}
export function denied(): never { throw new ApiFault("seat_forbidden", "This seat can’t use that view or action."); }
export function locked(): never { throw new ApiFault("veil_locked", "Lift the curtain to use this view."); }
export function required(): never { throw new ApiFault("auth_required", "Sign in to continue."); }
export function one<T>(rows: readonly T[]): T { return rows[0] ?? missing(); }

export function json(value: unknown, headers?: HeadersInit) {
  const body = JSON.stringify(value);
  if (Buffer.byteLength(body) > bytes) invalid("Choose a smaller page or a narrower selection.");
  return new Response(body, { headers: { "content-type": "application/json; charset=utf-8", ...headers } });
}
export function failure(error: unknown, log: (e: unknown) => void) {
  const fault = error as ApiFault;
  const status = { auth_required: 401, seat_forbidden: 403, veil_locked: 403, membrane_forbidden: 403,
    owner_consent_required: 403, not_found: 404, head_seq_conflict: 409, protected_unknown_locked: 409,
    conflicts_unresolved: 409, blueprint_budget_fault: 422, schema_invalid: 422, provider_policy_refusal: 502,
    seat_fault: 502, internal_fault: 500 };
  // The supervisor serializes errors across worker boundaries. Keep only named domain faults.
  if (["ApiFault", "WikiError", "SeatForbiddenError", "HeadSeqConflictError", "VeilLockedError",
    "MembraneForbiddenError", "MacroAudienceError"].includes(fault?.name) && Object.hasOwn(status, fault.code)) {
    return Response.json(makeApiError(fault.code, fault.message, fault.details), { status: status[fault.code] });
  }
  if (fault?.name === "RangeError" && ["No matching pending proposal", "No matching pending objection",
    "Missing growth target", "Missing geological self"].includes(fault.message)) {
    return failure(new ApiFault("not_found", "We couldn’t find that record."), log);
  }
  if (String(fault?.code) === "23505") return failure(new ApiFault("head_seq_conflict", "That record already exists."), log);
  if (/^(22|23)/.test(fault?.code)) return failure(new ApiFault("schema_invalid", "Check the values in this request."), log);
  log(error);
  return Response.json(makeApiError("internal_fault", "The server couldn’t finish this request."), { status: 500 });
}

export function pathParts(path: string) {
  return path.split("/").slice(1).map(raw => {
    let s: string;
    try { s = decodeURIComponent(raw); } catch { invalid(); }
    if (!checkPath(s) || s === "." || s === "..") invalid();
    return s;
  });
}
export function match(path: string, parts: string[]): Params | undefined {
  const pattern = path.slice(1).split("/");
  const params: Params = {};
  for (const [n, field] of pattern.entries()) {
    if (!parts[n]) return;
    if (field === "*") return { ...params, docPath: parts.slice(n).join("/") };
    if (field.startsWith(":")) params[field.slice(1)] = parts[n];
    else if (field !== parts[n]) return;
  }
  if (pattern.length === parts.length) return params;
}
export async function readInput(request: Request, url: URL, relay = false) {
  const input: Record<string, unknown> = Object.create(null);
  for (const [key, value] of url.searchParams) {
    if (key in input || request.method !== "GET") invalid();
    input[key] = /^(limit|asOfTurnSeq|beforeTurnSeq|afterTurnSeq|turnSeq|beatIndex|focusTurnSeq|focusBeatIndex|compareTurnSeq)$/.test(key)
      && /^\d+$/.test(value) ? Number(value) : value;
  }
  if (request.method === "GET" || !request.body) return input;
  const data = await request.bytes();
  if (!data.length) return input;
  if (data.length > (relay ? bytes : 65536) || request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") invalid();
  try {
    const body = await new Response(data).json();
    if (!body || typeof body !== "object" || Array.isArray(body)) invalid();
    return body as Record<string, unknown>;
  } catch { invalid("Send a valid JSON object."); }
}

// A short branch label is local to its world. Several projections (including private desks)
// use only branch_id, so their durable keys must be globally unique.
export const branchKey = (w: string, short: string) => w + ":" + short;
export const shortId = (b: string) => b.slice(b.indexOf(":") + 1);
export const key = () => crypto.randomUUID();
export const wire = (row: Record<string, any>) => Object.fromEntries(Object.entries(row).map(([k, v]) => {
  const field = k.replace(/_([a-z])/g, (_, a) => a.toUpperCase());
  if (v != null && /^(branch_id|parent_branch_id)$/.test(k)) v = shortId(v);
  if (v != null && /(_seq|_at|_rev|_count)$/.test(k)) v = Number(v);
  return [field, v];
}));
export function slice<T>(items: T[], limit: number, cursor: (item: T) => string, asOfTurnSeq: number, realityId: string) {
  let total = 1024, size = 0;
  for (const item of items.slice(0, limit)) {
    total += Buffer.byteLength(JSON.stringify(item)) + 1;
    if (total > bytes) break;
    size++;
  }
  if (!size && items.length) invalid("This record is too large for a single page.");
  return { items: items.slice(0, size), nextCursor: items.length > size ? cursor(items[size - 1]) : null, asOfTurnSeq, realityId };
}

type Db = Sql | TransactionSql;
export async function head({ sql, w, b, viewer }: Context, input: { realityId?: string; asOfTurnSeq?: number }, db: Db = sql) {
  const [row] = await db`select b.head_seq,b.ancestry,b.sovereignty_profile,b.context_horizon_turn_seq,b.active_reality_id,
    r.reality_id,r.clock_epoch_ms,r.clock_rate_ratio from rpe_v5.rpe_branch b join rpe_v5.rpe_reality r using(world_id,branch_id)
    where b.world_id=${w} and b.branch_id=${b} and b.disposition not in ('discarded','promoted')
      and r.reality_id=coalesce(${input.realityId ?? null},b.active_reality_id)
      and (${viewer.veilPolicy === "open"} or r.reality_id=b.active_reality_id or exists
        (select 1 from rpe_v5.rpe_cast_sensory_inbox i where i.branch_id=b.branch_id and i.actor_id=${viewer.seatId ?? null}
          and i.reality_id=r.reality_id and i.turn_seq<=coalesce(${input.asOfTurnSeq ?? null},b.head_seq))) limit 1`;
  if (!row) missing();
  const n = Number(row.head_seq), at = input.asOfTurnSeq ?? n;
  if (at > n) invalid("Choose a turn on this branch.");
  const lineage: { branchId: string; maxSeq: number }[] = [...row.ancestry, { branchId: b, maxSeq: at }];
  return { n, at, lineage, r: String(row.reality_id), clock: Number(row.clock_epoch_ms), rate: Number(row.clock_rate_ratio),
    sovereignty: row.sovereignty_profile, horizon: Number(row.context_horizon_turn_seq) };
}
export type Head = Awaited<ReturnType<typeof head>>;
export function ancestry(db: Db, h: Head) {
  return db`select elem->>'branchId' as bid,least((elem->>'maxSeq')::bigint,${h.at}) as cap,ord
    from jsonb_array_elements(${db.json(h.lineage)}) with ordinality l(elem,ord)`;
}
export interface Change extends Head { tx: TransactionSql; receiptId: string }
export async function commit(c: Context, input: { expectedHeadSeq?: number; realityId?: string }, op: string,
  apply: (change: Change) => Promise<{ before?: unknown; after: Record<string, any>; targets?: string[];
    place?: string; takeId?: string; clock?: number; summary: string }>) {
  const { sql, w, b, viewer } = c;
  return sql.begin(async tx => {
    await tx`select pg_advisory_xact_lock(hashtext(${w + ":" + b}))`;
    const h = await head(c, input, tx);
    if (input.expectedHeadSeq !== undefined && input.expectedHeadSeq !== h.n) conflict();
    const n = h.n + 1, receiptId = key();
    const rows = await tx`update rpe_v5.rpe_branch set head_seq=${n},updated_at=${Date.now()}
      where world_id=${w} and branch_id=${b} and head_seq=${h.n} and disposition in ('live','rehearsal') returning head_seq`;
    if (!rows.length) conflict();
    const result = await apply({ ...h, n, tx, receiptId });
    await tx`insert into rpe_v5.rpe_kernel_receipt
      (receipt_id,world_id,branch_id,reality_id,turn_seq,take_id,world_clock_ms,actor_seat,op_kind,
       target_entity_ids,target_place_id,before_slice,after_slice,worded_summary,sovereignty_snapshot,created_at)
      values (${receiptId},${w},${b},${h.r},${n},${result.takeId ?? receiptId},${result.clock ?? h.clock},
        ${viewer.seatId ?? "owner"},${op},${result.targets ?? []},${result.place ?? null},
        ${tx.json((result.before ?? {}) as never)},${tx.json(result.after)},${result.summary},${tx.json(h.sovereignty)},${Date.now()})`;
    c.signal.throwIfAborted();
    return { ...result.after, receiptId, headSeq: n };
  });
}
