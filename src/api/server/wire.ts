// API §§1.3–1.4, CORE §3.2. Match before authorizing, validate before dispatch and keep errors on the wire plain.
import { compile, int, obj, opt, str, type Schema } from "@earendil-works/pi-schema";
import { makeApiError, type ApiErrorCode, type AuthPrincipal } from "../../kernel/types";
import { readCut, realityAt, type Database } from "../../kernel/cow/read";
import { advance, type WriteRequest } from "../../kernel/cow/write";
import { listRealitiesForSeat } from "../../kernel/realities";
import type { Sql, TransactionSql } from "postgres";

export const world = "/worlds/:worldId";
export const branch = world + "/branches/:branchId";
export const id = str({ minLength: 1, maxLength: 128, pattern: "^[a-zA-Z0-9_@.:-]+$" });
export const label = str({ minLength: 1, maxLength: 512, pattern: "\\S" });
export const seq = int({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
export const revision = { expectedHeadSeq: opt(seq), realityId: opt(id) };
export const page = { limit: opt(int({ minimum: 1, maximum: 200 })), cursor: opt(str({ maxLength: 512 })),
  asOfTurnSeq: opt(seq), asOfStateSeq: opt(seq), realityId: opt(id) };
export const checkId = compile(id).check;
export const checkPath = compile(str({ minLength: 1, maxLength: 512, pattern: "^[^/\\\\\\x00-\\x1f]+$" })).check;
export const empty = obj({});
export const bytes = 256 * 1024;
export type Params = Record<string, string>;
export type Viewer = AuthPrincipal & { sessionId?: string; grantId?: string; expiresAt?: number };
export interface Context {
  sql: Sql;
  /** Internal only. This connection will be rolled back even on success. */
  rollbackOnly?: true;
  connectionUrl: string;
  readonly dataDir?: string;
  workspace?: string;
  supervisor: Pick<import("../../supervisor").KernelSupervisor,"dispatch">;
  owner?: { dataDir:string; daemon: import("rp-harness").RphDaemonHandle; kernel: import("../../supervisor").KernelSupervisor;
    providers: import("./providers").Providers;
    mcp?: { changed(branch: string): void };
    lifetimeSignal?: AbortSignal;
    notifyBranch?: (branchKey: string) => void;
    flightLog?: import("./active-turns").FlightLogger };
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
export type Access = "simulate" | "open" | "play" | "mind" | "desk" | "owner" | "owner_any_veil" | "session" | "hud";
export type Route = {
  path: string;
  method: string;
  access: Access;
  plane: "actor" | "terminal" | "main" | "blueprint";
  schema: Schema<unknown>;
  parse: (input: unknown) => unknown;
  run: (c: Context, input: unknown) => Promise<unknown>;
};
export function route<I>(method: string, path: string, access: Access, schema: Schema<I>,
  run: (c: Context, input: I) => Promise<unknown>, plane: Route["plane"] = method === "GET" ? "main" : "actor"): Route {
  const validator = compile(schema);
  return { method, path, access, plane, schema, parse(input) {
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
export function locked(): never { throw new ApiFault("veil_locked", "Switch to Showrunner to use this view."); }
export function required(): never { throw new ApiFault("auth_required", "Sign in to continue."); }
export function one<T>(rows: readonly T[]): T { return rows[0] ?? missing(); }

export function json(value: unknown, headers?: HeadersInit) {
  const body = JSON.stringify(value);
  if (Buffer.byteLength(body) > bytes) invalid("Choose a smaller page or a narrower selection.");
  return new Response(body, { headers: { "content-type": "application/json; charset=utf-8", ...headers } });
}
export function failure(error: unknown, log: (e: unknown) => void) {
  const fault = error as ApiFault;
  if (fault?.code==="schema_invalid" && fault.details?.badRequest===true)
    return Response.json(makeApiError(fault.code,fault.message,fault.details),{status:400});
  if (fault?.code==="player_agency_violation" && (fault.details?.merge || (error as {status?:number}).status===403))
    return Response.json(makeApiError(fault.code,fault.message),{status:403});
  const status = { effort_locked:403, auth_required: 401, seat_forbidden: 403, veil_locked: 403, membrane_forbidden: 403,
    owner_consent_required: 403, not_found: 404, head_seq_conflict: 409, protected_unknown_locked: 409,
    blueprint_unique_key_conflict: 409, branch_job_active: 409,
    player_agency_violation: 409, ref_restrict_conflict: 409, swipe_causal_conflict: 409,
    schema_rollback_requires_backup: 409, conservation_undo_conflict: 409, referential_closure_conflict: 409,
    target_changed: 409, already_answered: 409, already_delivered: 409,
    turn_lead_stop_confirm_required: 409, workflow_obligation_pending: 409, movement_not_ready: 409,
    promise_epoch_conflict: 409, promise_state_conflict: 409, line_review_required: 409,
    promise_dependency_conflict: 409, promise_canon_conflict: 409, promise_posting_conflict: 409,
    missing_promise_delivery: 409, line_scene_required: 409, draft_unapproved: 409, invalid_artifact: 409,
    auto_mend_unavailable: 409, confirmation_required: 409, missing_revision: 422, page_too_large: 413,
    missing_outline: 409, missing_outcomes: 409, missing_turn_checkpoint: 409,
    conflicts_unresolved: 409, outline_free_workflow: 422, missing_reconciliation_unit: 422,
    invalid_workflow: 422, invalid_skip_span: 422, invalid_promise: 422, empty_reply: 422,
    blueprint_budget_fault: 422, schema_invalid: 422, provider_policy_refusal: 502,
    seat_fault: 502, claim_schema_unavailable: 503, internal_fault: 500 };
  // The supervisor serializes errors across worker boundaries. Keep only named domain faults.
  if (fault?.code === "blueprint_unique_key_conflict" || fault?.code === "branch_job_active") {
    const message = fault.code === "branch_job_active" ? "This branch has an active job." : "Another live record already uses this value.";
    return Response.json(makeApiError(fault.code,message,fault.details), { status: status[fault.code] });
  }
  if (fault?.name === "Error" && Object.hasOwn(status,fault.code)) {
    const interrupted = error as { artifactId?: string; turnSeq?: number; status?: number };
    const codeStatus = status[fault.code] ?? interrupted.status;
    const details = interrupted.artifactId
      ? { ...fault.details, artifactId: interrupted.artifactId, turnSeq: interrupted.turnSeq }
      : fault.details;
    return Response.json(makeApiError(fault.code, fault.code === "head_seq_conflict" ? "This branch changed. Refresh it and try again."
      : fault.message || "The operation could not be completed.", details), { status: codeStatus });
  }
  if (["ApiFault", "ProtectedUnknownLockedError", "WikiError", "SeatForbiddenError", "HeadSeqConflictError", "VeilLockedError",
    "MembraneForbiddenError", "MacroAudienceError"].includes(fault?.name) && Object.hasOwn(status, fault.code)) {
    const interrupted = error as {artifactId?:string;turnSeq?:number};
    return Response.json(makeApiError(fault.code, fault.message, interrupted.artifactId ?
      {...fault.details,artifactId:interrupted.artifactId,turnSeq:interrupted.turnSeq} : fault.details), { status: status[fault.code] });
  }
  if (fault?.name === "RangeError" && ["No matching pending proposal", "No matching pending objection",
    "Missing active episode", "Missing growth target", "Missing geological self"].includes(fault.message)) {
    return failure(new ApiFault("not_found", "We couldn’t find that record."), log);
  }
  if (/not found$|^Missing (branch|causal anchor|geological self)/i.test(fault?.message)) return failure(new ApiFault("not_found","We couldn’t find that record."),log);
  if (/^Invalid |^Cannot |^Ambiguous |^Not a |^Missing |cycle|capacity|exceeds|^No reversible|^Wrong |^Insufficient |^Place |^Physical |^Unknown reality|^Unknown review item|^Select a discovery|^Establish first/i.test(fault?.message))
    return failure(new ApiFault("schema_invalid","Check the values in this request."),log);
  if (/^Branch id already|^Identity already|^Receipt has downstream|^Strike choices no longer match/.test(fault?.message))
    return failure(new ApiFault("head_seq_conflict","That change conflicts with an existing record."),log);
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
export async function readInput(request: Request, url: URL, relay = false, limit = relay ? bytes : 65536, routePath = "") {
  const input: Record<string, unknown> = Object.create(null);
  const peek=request.method==="POST" && ["/epistemics/who-knows","/cast/:actorId/waking-context-preview",
    "/company/:seatRole/context-preview","/live/steers","/live/hand-back","/live/offscreen/:promiseId/stop"]
    .some(suffix=>routePath===branch+suffix);
  for (const [key, value] of url.searchParams) {
    if (key in input || request.method !== "GET" && !(peek && key==="peek" && ["true","false"].includes(value))) invalid();
    if (key==="afterEventSeq" && (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))) invalid();
    if (routePath===branch+"/cast/:actorId/waking-context-preview" && key==="presentEntityIds") {
      input[key]=value ? value.split(",") : [];
      continue;
    }
    if (routePath===branch+"/cast/:actorId/waking-context-preview" && key==="worldClockMs") {
      if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(Number(value))) invalid();
      input[key]=Number(value);
      continue;
    }
    input[key] = /^(limit|asOfStateSeq|asOfTurnSeq|beforeTurnSeq|afterTurnSeq|afterEventSeq|turnSeq|beatIndex|focusTurnSeq|focusBeatIndex|compareTurnSeq)$/.test(key)
      && /^\d+$/.test(value) ? Number(value) : value;
  }
  if (request.method === "GET" || !request.body) return input;
  if (Number(request.headers.get("content-length")) > limit) invalid();
  const reader = request.body.getReader(), chunks:Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); invalid(); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const data = Buffer.concat(chunks,size);
  if (!data.length) return input;
  if (data.length > limit || request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") invalid();
  try {
    const body = await new Response(data).json();
    if (!body || typeof body !== "object" || Array.isArray(body)) invalid();
    if ("peek" in input && "peek" in body) invalid();
    return {...body,...input} as Record<string, unknown>;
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
export function slice<T>(items: T[], limit: number, cursor: (item: T) => string, asOfStateSeq: number, realityId: string, asOfTurnSeq = asOfStateSeq) {
  let total = 1024, size = 0;
  for (const item of items.slice(0, limit)) {
    total += Buffer.byteLength(JSON.stringify(item)) + 1;
    if (total > bytes) break;
    size++;
  }
  if (!size && items.length) invalid("This record is too large for a single page.");
  return { items: items.slice(0, size), nextCursor: items.length > size ? cursor(items[size - 1]) : null, asOfStateSeq, asOfTurnSeq, realityId };
}

export const ref = (c: Context) => ({ worldId:c.w,branchId:c.b });
export async function head(c: Context, input: { realityId?: string; asOfTurnSeq?: number; asOfStateSeq?: number }, db: Database = c.sql) {
  const cut = await readCut(db, { ...ref(c), realityId:input.realityId, asOfTurnSeq:input.asOfTurnSeq, asOfStateSeq:input.asOfStateSeq });
  if (cut.disposition === "promoted") missing();
  const down = c.viewer.veilPolicy !== "open";
  const seen = down && c.viewer.seatId ? await listRealitiesForSeat(db,{
    ...ref(c),asOfStateSeq:cut.seq,viewerSeatId:c.viewer.seatId,limit:200,
  }) : [];
  // A placed seat can default to the focal scene only if it has seen it.
  const target = seen.find(r => r.realityId === (input.realityId ?? cut.activeRealityId));
  if (seen.length && input.realityId != null && !target) missing();
  if (down && !seen.length && cut.realityId !== cut.activeRealityId) missing();
  const reality = target ?? seen[0] ?? await realityAt(db,cut) ?? missing();
  cut.realityId = reality.realityId;
  return { cut, reality, seen, n:cut.headSeq, at:cut.seq, r:cut.realityId, clock:reality.clockEpochMs, rate:reality.clockRateRatio };
}
export type Head = Awaited<ReturnType<typeof head>>;
export async function write(c: Context, q: { expectedHeadSeq?: number; realityId?: string; confirmProtectedUnlock?: boolean }): Promise<WriteRequest> {
  const h = await head(c,q);
  if (q.expectedHeadSeq != null && h.n !== q.expectedHeadSeq) conflict();
  const owner = c.viewer.authenticated && c.viewer.principalKind === "owner" && c.viewer.veilPolicy === "open" && !c.viewer.seatId;
  if (q.confirmProtectedUnlock && !owner) denied();
  return { ...ref(c),callerRole:owner ? "owner" : "seat",confirmProtectedUnlock:q.confirmProtectedUnlock,
    realityId:h.r,expectedHeadSeq:h.n,actorSeat:c.viewer.seatId ?? "owner",signal:c.signal,
    supervisor:c.supervisor,connectionUrl:c.connectionUrl };
}

// Minds own versioned receipts. Advance the branch once, in their transaction.
export async function change<T>(c: Context, q: { expectedHeadSeq?: number; realityId?: string },
  apply: (tx: TransactionSql, turnSeq: number, realityId: string) => Promise<T>) {
  const request = await write(c,q);
  return await c.sql.begin(async tx => {
    const cut = await advance(tx,request);
    const result = await apply(tx,cut.headSeq,cut.realityId);
    c.signal.throwIfAborted();
    return { ...result, headSeq:cut.headSeq };
  });
}
