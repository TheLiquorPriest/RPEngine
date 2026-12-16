// §5.5. Only a page grant with a pinned served path can read a spectator feed.
import { createHmac, randomBytes } from "node:crypto";
import { type CallAuth, route, RouteError, shape } from "../app";
import type { AppConfig } from "../app/config";
import { admitted, checked, pack, type Packet, ReadRefused, type ReadResult, type ToolReads } from "../app/workers/reads";
import { isRecord } from "../shared/json";
import type { SceneEvent, ScenePage, SceneQuery } from "../shared/scene-events";
import { JoinedTurnError } from "../store";
import { digest, encode, EvidenceError, requireEvidence, sequence } from "./evidence/scope";
import { ceiling, links, location, ordinal, type SceneCut, sceneFeed } from "./scene-events/record";
import type { Scan, SceneInput } from "./scene-events/read";

export interface ScenePin extends SceneCut {
  session: string;
  membershipRev: string;
  memoryRev: string;
  revoked: AbortSignal;
  // Match the actual credential to this principal and recipient. Revalidate
  // membership, corrections and private window access at delivery as well.
  permits(auth: CallAuth): boolean;
  disclose(event: SceneEvent): boolean;
}

export interface SceneBinding {
  limits: Pick<AppConfig["live"], "boardReadBytes" | "boardReadRows">;
  reads: ToolReads;
  snapshot(auth: CallAuth, selection: { chat: string; turn: string; scene: string }, signal: AbortSignal): ScenePin;
  run(packet: Packet<SceneInput>, signal: AbortSignal): Promise<ReadResult<Scan>>;
}

const key = randomBytes(32);
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
function cursorFor(asOf: string, query: SceneQuery, through: number, high: number) {
  const { cursor, ...filters } = query;
  const tag = createHmac("sha256", key).update(encode([asOf, filters, through, high])).digest("base64url");
  return [through, high, tag].join(".");
}

async function page(binding: SceneBinding, auth: CallAuth, signal: AbortSignal, chat: string, scene: string, query: SceneQuery): Promise<ScenePage> {
  const { reads, limits: { boardReadBytes, boardReadRows } } = binding;
  const { user, credential } = auth;
  const { turn, beat, take, after, at, cursor } = query;
  requireEvidence(auth.access === "page" && credential && (credential.kind === "page" || credential.kind === "web"), "forbidden");
  requireEvidence([boardReadBytes, boardReadRows].every(n => Number.isSafeInteger(n) && n > 0), "unavailable");
  if (size([chat, scene, query]) > boardReadBytes) throw new RouteError(413, "oversize");
  signal.throwIfAborted();
  const pin = binding.snapshot(auth, { chat, scene, turn }, signal);
  const { evidence: e, session, membershipRev, memoryRev } = pin;
  const { path, generation } = e.scope;
  requireEvidence(reads.timeoutMs === undefined || (reads.timeoutMs !== null && Number.isSafeInteger(reads.timeoutMs) && reads.timeoutMs > 0), "unavailable");
  const { recipient } = e.host;
  function check() {
    e.check("read", e.scope, signal);
    requireEvidence(!pin.revoked.aborted && credential && (credential.until === null || credential.until > e.host.now()) && pin.permits(auth) === true, "forbidden");
    requireEvidence(e.db === reads.store.db && e.user === user && e.scope.chat === chat && path.scene === scene
      && path.turn === turn && session && membershipRev && memoryRev && generation, "stale");
    return location(pin);
  }
  const where = check();
  const feed = sceneFeed(where, recipient);
  const asOf = digest([feed, session, membershipRev, memoryRev, e.scope, credential.hash]);
  const max = ceiling(e.db, user, turn, feed);
  requireEvidence(max !== undefined, "unavailable");
  let through = ordinal(after ?? "0");
  let high = at === undefined ? max : ordinal(at);
  if (cursor !== undefined) {
    const [position, cut] = cursor.split(".");
    through = ordinal(position);
    high = ordinal(cut);
    requireEvidence(cursor === cursorFor(asOf, query, through, high), "stale");
  }
  requireEvidence(through <= high && high <= max, "stale");
  const result: ScenePage = { scope: path, generation, asOf, high: sequence(high), through: sequence(through), items: [], gaps: [], more: false };
  const bytes = Math.min(boardReadBytes, e.host.bytes) - size({ ...result, through: result.high, next: cursorFor(asOf, query, high, high) });
  requireEvidence(bytes > 0, "unavailable");
  const scope = { user, chat, turn, session };
  const expiry = new AbortController();
  const remaining = credential.until === null ? null : credential.until - e.host.now();
  const timer = remaining !== null && remaining <= 0x7fffffff ? setTimeout(() => expiry.abort(), remaining) : undefined;
  const watching = AbortSignal.any([signal, pin.revoked, expiry.signal]);
  let scan: Scan;
  try {
    scan = await admitted(reads, scope, watching, async (brief, active) => {
      const rows = Math.min(boardReadRows, e.host.rows, brief.limits.readSources);
      if (!(Number.isSafeInteger(rows) && rows > 0)) throw new ReadRefused("unavailable");
      const packet = pack<SceneInput>(brief, { brief, scope, node: where.node, path: where.path, scene, recipient, feed,
        beat, take, through, high, rows, bytes });
      return checked(brief, await binding.run(packet, active), active);
    });
  } catch (error) {
    requireEvidence(!pin.revoked.aborted && !expiry.signal.aborted, "forbidden");
    throw error;
  } finally {
    clearTimeout(timer);
  }
  requireEvidence(sceneFeed(check(), recipient) === feed && pin.membershipRev === membershipRev && pin.memoryRev === memoryRev, "stale");
  const position = ordinal(scan.through);
  requireEvidence(position <= high && (position > through || through === high), "unavailable");
  for (const event of scan.items) {
    signal.throwIfAborted();
    requireEvidence(event.scene === scene && links(event).every(ref => e.visible(ref)) && pin.disclose(event) === true, "forbidden");
  }
  Object.assign(result, scan);
  if (position < high) {
    result.more = true;
    result.next = cursorFor(asOf, query, position, high);
  }
  if (size(result) > boardReadBytes) throw new RouteError(413, "oversize");
  check();
  return result;
}

const optional = shape.optional(shape.text({ blank: false }));
const reply = shape.carried<ScenePage>("ScenePage", "../scene-events", "Recorded events at one scene revision.",
  "a scene page", (v): v is ScenePage => isRecord(v) && isRecord(v.scope) && typeof v.generation === "string"
    && typeof v.asOf === "string" && typeof v.through === "string" && typeof v.high === "string" && Array.isArray(v.items)
    && Array.isArray(v.gaps) && typeof v.more === "boolean" && v.more === (typeof v.next === "string"));

export type SceneReader = (auth: CallAuth, signal: AbortSignal, chat: string, scene: string, query: SceneQuery,
  sign: typeof cursorFor) => Promise<ScenePage>;

export function sceneRoutes(binding: SceneBinding | SceneReader) {
  return [route({
    method: "GET", path: "/api/v1/chats/:chat/scenes/:scene/events", access: "page", group: "live", joined: true,
    does: "Read recorded events in a scene.",
    query: { turn: shape.turnId(), beat: optional, take: optional, after: optional, at: optional, cursor: optional }, reply,
    handle: async ({ auth, signal, params, query }) => {
      try {
        return typeof binding === "function"
          ? await binding(auth, signal, params.chat, params.scene, query, cursorFor)
          : await page(binding, auth, signal, params.chat, params.scene, query);
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof JoinedTurnError || error instanceof RouteError) throw error;
        if (error instanceof ReadRefused) throw new RouteError(error.reason === "stale" ? 409 : error.reason === "oversized" ? 413 : 503, error.reason);
        if (error instanceof EvidenceError) {
          const code = error.code;
          throw new RouteError(code === "invalid" ? 400 : code === "forbidden" ? 403 : code === "stale" ? 409 : 503, code);
        }
        throw new RouteError(503, "unavailable");
      }
    },
  })];
}
