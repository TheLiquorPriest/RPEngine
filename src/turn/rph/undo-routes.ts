// PLAN §3. The Chord receipt and the page share the store's reversible unit.
import { route, RouteError, shape } from "../../app";
import { changeDescriptions } from "../../play/gm-read";
import type { Turns } from "../lane";
import type { RphService } from "./service";

export const lanes = new WeakMap<RphService, Turns>();

export async function describeChanges(turns: Turns, user: string, ids: number[]) {
  const store = turns.store.user(user);
  const rows = [];
  for (const id of ids) {
    const row = await store.change(id);
    if (!row) throw new RouteError(404, "No such change.");
    const chat = row.chat ?? (await store.turn(row.turn))?.chat ?? null;
    rows.push({ change: id, chat, op: row.op });
  }
  const chat = rows[0]?.chat;
  const limits = await turns.receipts.limits({ user, session: "none", ...(chat ? { chat } : {}) });
  const { words } = await changeDescriptions(turns.store, user, ids, limits.bytes);
  const { units } = await turns.receipts.jobUnits(user, ids, limits);
  return { limits, rows: rows.map(row => {
    const unit = units.get(row.change);
    return { ...row, words: words.get(row.change) ?? null, undone: unit?.undone ?? false,
      with: unit?.members.filter(id => id !== row.change) ?? [] };
  }) };
}

const num = shape.whole({ least: 1 });
const words = shape.nullable(shape.text());

export function undoRoutes(current: () => RphService | null) {
  async function read(user: string, raw: string) {
    const service = current(), turns = service && lanes.get(service);
    const id = Number(raw);
    if (!turns || !/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(id)) throw new RouteError(404, "No such change.");
    const { rows, limits } = await describeChanges(turns, user, [id]);
    return { turns, row: rows[0]!, limits };
  }
  return [
    route({
      method: "GET", access: "page", group: "sessions", path: "/api/v1/rph/changes/:change",
      does: "Show a change, its description and the other changes undone with it.",
      reply: shape.object({ change: num, op: shape.text(), chat: words, words, with: shape.list(num), undone: shape.yesNo() }),
      handle: async ({ user, params }) => (await read(user, params.change)).row,
    }),
    route({
      method: "POST", access: "page", group: "sessions", path: "/api/v1/rph/changes/:change/undo",
      does: "Undo a change and its atomic unit once.",
      reply: shape.object({ undone: shape.list(num), alreadyUndone: shape.yesNo(), words }),
      async handle({ user, params, signal }) {
        const { turns, row, limits } = await read(user, params.change);
        const already = { undone: [] as number[], alreadyUndone: true, words: row.words };
        if (row.undone) return already;
        const ids = [row.change, ...row.with];
        const done = await turns.receipts.undoAll(user, [row.change], id => ids.includes(id), limits, signal);
        if (!done.changes.length) {
          if ((await turns.receipts.jobUnits(user, [row.change], limits)).units.get(row.change)?.undone) return already;
          throw new RouteError(409, "This change cannot be undone.");
        }
        if (row.chat) turns.app.live.publish(row.chat, { kind: "state", data: {} });
        return { undone: ids, alreadyUndone: false, words: row.words };
      },
    }),
  ];
}
