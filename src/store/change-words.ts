// GM and Assistant descriptions (plan §6.8, 4.1.1.3 W2). Reads only the requested changes from PostgreSQL.

import { markerLines, authorLines } from "../engine/player-events";
import { playedWorld } from "../engine/places-in-play";
import { readPass } from "../engine/read-pass";
import { isRecord, type JsonValue } from "../shared/json";
import type { MarkerBody } from "../shared/ledger";
import { eventOf } from "./fold";
import { pgBigintArray } from "./pg-sql";
import type { Store } from "./store";
import { STORE_OPS } from "./types";

export async function changeLines(store: Store, user: string, ids: readonly number[], bytes = Infinity) {
  if (ids.length === 0) return { lines: [] as [number, string][], oversized: [] as number[] };
  type Row = { id: number; op: string; chat: string; value: string; [key: string]: unknown };
  const rows = await store.db.all<Row>(
    `SELECT id, op, chat, value FROM change
     WHERE "user" = $1 AND id = ANY(${pgBigintArray("$2")}) AND chat IS NOT NULL AND public.rpe_try_jsonb(value) IS NOT NULL`,
    [user, JSON.stringify(ids)],
  );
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
    const row = await s.chat(chat);
    if (row?.world == null) continue;
    const state = (await s.projectedHead(chat)).state.world;
    const doc = (await store.loadWorld(state.revision)) ?? (row.revision === null ? undefined : await store.loadWorld(row.revision));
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
