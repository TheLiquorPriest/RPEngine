// GM and Assistant descriptions (plan §6.8). On the application store this runs inside
// the fold worker's read transaction. Only lines for the requested changes leave it.

import { markerLines, authorLines } from "../engine/player-events";
import { playedWorld } from "../engine/places-in-play";
import { readPass } from "../engine/read-pass";
import { isRecord, type JsonValue } from "../shared/json";
import type { MarkerBody } from "../shared/ledger";
import { eventOf } from "./fold";
import type { Store } from "./store";
import { STORE_OPS } from "./types";

export function changeLines(store: Store, user: string, ids: readonly number[], bytes = Infinity) {
  type Row = { id: number; op: string; chat: string; value: string };
  const rows = store.db.query<Row, [string, string]>(`SELECT id, op, chat, value FROM change NOT INDEXED
    WHERE user = ? AND id IN (SELECT value FROM json_each(?)) AND chat IS NOT NULL AND json_valid(value)`).all(user, JSON.stringify(ids));
  const candidates = rows.flatMap((row) => {
    const value = JSON.parse(row.value) as JsonValue;
    const event = eventOf(row.op, value);
    return row.op === STORE_OPS.marker || event !== null ? [{ ...row, value, event }] : [];
  });
  const byChat = Map.groupBy(candidates, (row) => row.chat);
  const oversized: number[] = [];
  const out: [number, string][] = [];
  const s = store.user(user);
  for (const [chat, changes] of byChat) {
    const row = s.chat(chat);
    if (row?.world == null) continue;
    const state = s.projectedHead(chat).state.world;
    const doc = store.env.worlds(state.revision) ?? (row.revision === null ? undefined : store.env.worlds(row.revision));
    if (!doc) continue;
    const ctx = store.env.registry.context(playedWorld(doc, state), state);
    readPass(() => {
      for (const c of changes) {
        const { value, event } = c;
        const line = c.op === STORE_OPS.marker && isRecord(value)
          ? markerLines(ctx.state, [value as unknown as MarkerBody])[0]
          : event === null ? undefined : authorLines(ctx.registry, ctx.world, ctx.state, [event], 1)[0];
        if (line === undefined) continue;
        const size = Buffer.byteLength(line);
        if (size > bytes) oversized.push(c.id);
        else {
          out.push([c.id, line]);
          bytes -= size;
        }
      }
    });
  }
  return { lines: out, oversized };
}
