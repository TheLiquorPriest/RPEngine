import type { Database } from "bun:sqlite";
import type { PaneCatalog } from "../shared/panes";
import { ownerPage, ownerScope } from "./rooms/board-compat";
import type { Turns } from "./lane";
import { turnSettings } from "./settings";
import { scenesOfOffThread } from "./stage";
// §5.5. Only a page grant with a pinned served path can read a spectator feed.
import { createHmac, randomBytes } from "node:crypto";
import { type CallAuth, route, RouteError, shape } from "../app";

import { ReadRefused } from "../app/workers/reads";
import { isRecord } from "../shared/json";
import type { SceneEvent, ScenePage, SceneQuery } from "../shared/scene-events";
import { JoinedTurnError } from "../store";
import { digest, encode, EvidenceError, requireEvidence, sequence, validSequence } from "./evidence/scope";
const key = randomBytes(32);
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
function cursorFor(asOf: string, query: SceneQuery, through: number, high: number) {
  const { cursor, ...filters } = query;
  const tag = createHmac("sha256", key).update(encode([asOf, filters, through, high])).digest("base64url");
  return [through, high, tag].join(".");
}

const optional = shape.optional(shape.text({ blank: false }));
const reply = shape.carried<ScenePage>("ScenePage", "../scene-events", "Recorded events at one scene revision.",
  "a scene page", (v): v is ScenePage => isRecord(v) && isRecord(v.scope) && typeof v.generation === "string"
    && typeof v.asOf === "string" && typeof v.through === "string" && typeof v.high === "string" && Array.isArray(v.items)
    && Array.isArray(v.gaps) && typeof v.more === "boolean" && v.more === (typeof v.next === "string"));

export type SceneReader = (auth: CallAuth, signal: AbortSignal, chat: string, scene: string, query: SceneQuery,
  sign: typeof cursorFor) => Promise<ScenePage>;

export function sceneRoutes(binding: SceneReader) {
  return [route({
    method: "GET", path: "/api/v1/chats/:chat/scenes/:scene/events", access: "page", group: "live", joined: true,
    does: "Read recorded events in a scene.",
    query: { turn: shape.turnId(), beat: optional, take: optional, after: optional, at: optional, cursor: optional }, reply,
    handle: async ({ auth, signal, params, query }) => {
      try {
        return await binding(auth, signal, params.chat, params.scene, query, cursorFor);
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

async function select(turns: Turns, auth: CallAuth, signal: AbortSignal, chat: string, turn: string) {
  const { user } = auth;
  const { app, store } = turns;
  ownerPage(app, auth, user, signal);
  const owner = store.user(user);
  const row = owner.turn(turn);
  const node = owner.path(chat).find(p => p.turn === turn)?.node;
  if (!row || row.chat !== chat || row.joined || row.status === "dropped" || owner.chat(chat)?.deleted !== null ||
    (!node && row.status !== "open")) throw new RouteError(404, "missing");
  const session = app.db.query<{ session: string }, [string, string, string]>(
    "SELECT session FROM turn_run WHERE user=? AND chat=? AND turn=? ORDER BY received DESC,rowid DESC LIMIT 1"
  ).get(user, chat, turn)?.session;
  if (!session) throw new RouteError(404, "missing");
  const stamp = owner.pathStamp(chat);
  const check = () => {
    ownerPage(app, auth, user, signal);
    if (owner.pathStamp(chat) !== stamp || owner.turn(turn)?.status !== row.status) throw new RouteError(409, "stale");
  };
  const scope = ownerScope({ user, chat, turn, session });
  const scene = (await scenesOfOffThread(store, user, chat, [turn])).get(turn);
  check();
  return { scope, scene, node: node ?? row.node, check };
}

export function paneCatalog(turns: Turns) {
  return route({
    method: "GET", path: "/api/v1/chats/:chat/panes", access: "page", group: "live", joined: true,
    does: "Locate the work, windows and scene of the selected turn.",
    query: { turn: shape.turnId() },
    reply: shape.carried<PaneCatalog>("PaneCatalog", "../panes", "The addresses a reader may inspect.", "a turn's panes",
      (v): v is PaneCatalog => isRecord(v) && isRecord(v.location) && Array.isArray(v.windows)),
    async handle({ auth, signal, params: { chat }, query: { turn } }): Promise<PaneCatalog> {
      const { scope, scene, check } = await select(turns, auth, signal, chat, turn);
      const { path, generation, session } = scope;
      const { outlineWindow } = await turnSettings(turns.env.files, { user: auth.user, chat, session, turn }, turns.app.log);
      check();
      return { location: { ...path, chat, session, generation }, windows: [outlineWindow, "reply"],
        scene: scene ? { ...path, scene: scene.id } : undefined, work: { assignment: turn, attempt: generation } };
    },
  });
}

export function readOwnerScene(turns: Turns): SceneReader {
  return async (auth, signal, chat, scene, query, cursorFor) => {
    const { turn, after, at, cursor, beat, take } = query;
    const { db, config: { live: { boardReadRows: rows, boardReadBytes: bytes } } } = turns.app;
    if (size([chat, scene, query]) > bytes) throw new RouteError(413, "oversize");
    const pin = await select(turns, auth, signal, chat, turn);
    if (pin.scene?.id !== scene) throw new RouteError(404, "missing");
    const { user, path, generation } = pin.scope;
    const scope = { ...path, scene };
    const asOf = digest([scope, pin.node, generation, auth.credential?.hash]);
    const max = ceiling(db, user, turn, tableFeed) ?? 0;
    let through = ordinal(after ?? "0");
    let high = at === undefined ? max : ordinal(at);
    if (cursor) {
      const [a, b] = cursor.split(".");
      through = ordinal(a);
      high = ordinal(b);
      requireEvidence(cursor === cursorFor(asOf, query, through, high), "stale");
    }
    requireEvidence(through <= high && high <= max, "stale");
    const page: ScenePage = { scope, generation, asOf, through: sequence(through), high: sequence(high), items: [], gaps: [], more: false };
    const budget = bytes - size({ ...page, through: page.high, next: cursorFor(asOf, query, high, high) });
    let left = budget;
    for (let n = through + 1; n <= Math.min(high, through + rows); n++) {
      signal.throwIfAborted();
      const seq = sequence(n);
      const event = eventAt(db, user, turn, scene, pin.node, path.space, generation, seq, budget);
      if (typeof event === "string" || size(event) + 1 > budget) {
        const gap = { seq, reason: typeof event === "string" ? event : "oversize" as const };
        if ((left -= size(gap) + 1) < 0) break;
        page.gaps.push(gap);
      } else if ((!beat || event.beat === beat) && (!take || event.take === take)) {
        if ((left -= size(event) + 1) < 0) break;
        page.items.push(event);
      }
      page.through = seq;
    }
    if (page.through !== page.high) {
      if (page.through === sequence(through)) throw new RouteError(413, "oversize");
      page.more = true;
      page.next = cursorFor(asOf, query, ordinal(page.through), high);
    }
    pin.check();
    if (size(page) > bytes) throw new RouteError(413, "oversize");
    return page;
  };
}

export function ordinal(value: string): number {
  requireEvidence(validSequence(value) && Number.isSafeInteger(Number(value)));
  return Number(value);
}

export function ceiling(db: Database, user: string, turn: string, feed: string): number | undefined {
  const high = db.query<{ value: string }, string[]>(
    "SELECT value FROM turn_ledger_meta WHERE user=? AND turn=? AND kind=? AND key='high'"
  ).get(user, turn, feed);
  return high ? ordinal(high.value) : undefined;
}

export const tableFeed = "scene:table";
type Mark = { speech: number; actor: string } | {
  part: string; order: number; stage: "draft" | "release" | "correction" | "replacement"; actor: string | null; beat: string | null;
};

export function eventAt(db: Database, user: string, turn: string, scene: string, node: string,
  space: string, generation: string, seq: string, bytes: number): SceneEvent | "missing" | "unreadable" | "oversize" {
  const row = db.query<{ value: string | null; extra: string }, [number, string, string, string, string]>(
    `SELECT CASE WHEN octet_length(value)<=? THEN value END AS value, extra
     FROM turn_ledger_meta WHERE user=? AND turn=? AND kind=? AND key=?`).get(bytes, user, turn, tableFeed, "seq:" + seq);
  if (!row) return "missing";
  if (row.value === null) return "oversize";
  try {
    const { id, hash, mark }: { id: string; hash: string; mark: Mark } = JSON.parse(row.value);
    if (row.extra !== digest([id, seq, hash, mark])) return "unreadable";
    const common = {
      id: digest([node, scene, id]), seq, scene, generation, take: null, trial: null, clock: null, actor: mark.actor,
      playedBy: null, voice: null, understudy: null, audience: null, respondsTo: null, parallelGroup: null,
      basis: [], sourceRef: { space, kind: "trace", id, rev: hash, digest: hash },
      changeRef: null, supersedes: null, roomRev: null,
    };
    if ("speech" in mark) {
      const line = db.query<{ name: string; text: string | null }, [number, string, string, number]>(
        `SELECT "to" AS name, CASE WHEN octet_length(text)<=? THEN text END AS text
         FROM turn_ledger_speech WHERE user=? AND turn=? AND seq=? AND is_window=1`).get(bytes, user, turn, mark.speech);
      if (!line || !/^play\/[^/]+$/.test(line.name)) return "missing";
      if (line.text === null) return "oversize";
      return { ...common, kind: "speech", window: line.name, text: line.text, stage: "actual", beat: null,
        to: null, returnBeat: null, line: id };
    }
    return { ...common, kind: "part", part: mark.part, order: mark.order, stage: mark.stage, beat: mark.beat };
  } catch { return "unreadable"; }
}
