import { type CallAuth, route, RouteError, shape } from "../../app";
import { isRecord } from "../../shared/json";
import type { PaneCatalog } from "../../shared/panes";
import type { ScenePage } from "../../shared/scene-events";
import { ownerPage, ownerScope } from "../authority/owner";
import { digest, requireEvidence, sequence } from "../evidence/scope";
import type { Turns } from "../lane";
import type { SceneReader } from "../scene-routes";
import { turnSettings } from "../settings";
import { scenesOfOffThread } from "../stage";
import { eventAt, tableFeed } from "./owner-ledger";
import { ceiling, ordinal } from "./record";

const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

async function select(turns: Turns, auth: CallAuth, signal: AbortSignal, chat: string, turn: string) {
  const { user } = auth;
  const { app, store } = turns;
  ownerPage(app, auth, user, signal);
  if (turns.authority) throw new RouteError(404, "missing");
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
      if (turns.authority) {
        const chosen = await turns.panes?.locate?.(auth, chat, signal);
        if (chosen?.location.turn !== turn) throw new RouteError(404, "missing");
        return { location: chosen.location, windows: [chosen.name] };
      }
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
