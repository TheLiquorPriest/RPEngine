// The story record moved onto the store's changes (plan Appendix B "Story", §9.3 "overlays are changes"): a database that holds the
// story's own table `story_entry` and the lore's `lore_overlay` has each row made a change of the story's area, on the turn it was
// tied to and in the place it had there, each item keeping its id, and both tables go. The starting states a migration set
// (`UserStore.setBase`) stand for everything before their turn, so they are given the story as it stood there too: a fold that starts
// from one reads the whole record. The same refresh serves a migration's story import, which writes its changes after the bases are set.

import type { PgQueryable } from "../app";
import type { JsonObject, JsonValue } from "../shared/json";
import type { Source } from "../store";
import { applyStory, emptySlice, STORY_AREA_ID, STORY_OPS, type StorySlice } from "./fold";

interface StoryEntryRow {
  id: number;
  user: string;
  turn: string;
  ord: number;
  part: string;
  item: string;
  value: string;
  by: string | null;
  agent: string | null;
  created: number;
}

interface OverlayRow {
  id: number;
  user: string;
  turn: string;
  ord: number;
  entry: string;
  note: string;
  by: string | null;
  agent: string | null;
  created: number;
}

async function hasTable(db: PgQueryable, name: string): Promise<boolean> {
  const row = await db.get<{ ok: string | null }>("SELECT to_regclass($1) AS ok", [name]);
  return Boolean(row?.ok);
}

/** The writer a migration's import gave its rows: its changes are the import's, so a chat holding only them is not a played one. */
const IMPORT_WRITER = "migration";

/**
 * Makes every row of `story_entry` and `lore_overlay` a change of the story's area, then drops both tables and refreshes the
 * starting states. Rows come after the turn's other changes, in the order they had (an overlay without a place first), and a row of a
 * turn the store no longer holds goes with it. A job's rows were read at once on the turn that started it: they are the turn's own
 * now, which is how every reading saw them. Nothing happens on a database that holds neither table.
 */
export async function moveStoryRows(db: PgQueryable): Promise<void> {
  const hasEntries = await hasTable(db, "story_entry");
  const hasOverlays = await hasTable(db, "lore_overlay");
  const entries = hasEntries ? await db.all<StoryEntryRow>('SELECT id, "user", turn, ord, part, item, value, by, agent, created FROM story_entry') : [];
  const overlays = hasOverlays ? await db.all<OverlayRow>('SELECT id, "user", turn, ord, entry, note, by, agent, created FROM lore_overlay') : [];
  if (entries.length + overlays.length > 0) {
    const turns = new Set((await db.all<{ user: string; id: string }>('SELECT "user", id FROM turn')).map((t) => `${t.user}\u0000${t.id}`));
    type Moved = { user: string; turn: string; ord: number; created: number; table: 0 | 1; id: number; op: string; value: JsonValue; by: string | null; agent: string | null };
    const moved: Moved[] = [
      ...entries.map((r): Moved => ({ user: r.user, turn: r.turn, ord: r.ord, created: r.created, table: 0, id: r.id, op: STORY_OPS.write, value: { part: r.part, item: r.item, value: JSON.parse(r.value) as JsonObject }, by: r.by, agent: r.agent })),
      ...overlays.map((r): Moved => ({ user: r.user, turn: r.turn, ord: r.ord, created: r.created, table: 1, id: r.id, op: STORY_OPS.overlay, value: { entry: r.entry, note: r.note }, by: r.by, agent: r.agent })),
    ]
      .filter((m) => turns.has(`${m.user}\u0000${m.turn}`))
      .sort((a, b) => a.user.localeCompare(b.user) || a.turn.localeCompare(b.turn) || a.ord - b.ord || a.created - b.created || a.table - b.table || a.id - b.id);
    let next = 0;
    let at = "";
    for (const m of moved) {
      const key = `${m.user}\u0000${m.turn}`;
      if (key !== at) {
        at = key;
        const last = await db.get<{ ord: number | null }>('SELECT max(ord) AS ord FROM change WHERE "user" = $1 AND turn = $2', [m.user, m.turn]);
        next = (last?.ord ?? -1) + 1;
      }
      await db.run(
        'INSERT INTO change ("user", turn, ord, lane, op, value, by, standing, precision, source, cite, job, applied, reports, created, handle) VALUES ($1, $2, $3, \'story\', $4, $5, $6, NULL, NULL, $7, NULL, NULL, 1, NULL, $8, $9)',
        [m.user, m.turn, next++, m.op, JSON.stringify(m.value), m.by, m.by === IMPORT_WRITER ? "import" : null, m.created, m.agent],
      );
    }
    // A new item is given its id from its first change: no change is ever given a number an item carried over already holds.
    const held = Math.max(0, ...entries.map((r) => r.id));
    if (held > 0) {
      await db.get("SELECT setval('change_id_seq', GREATEST((SELECT COALESCE(max(id), 1) FROM change), $1), true)", [held]);
    }
  }
  if (hasEntries) await db.exec("DROP TABLE story_entry");
  if (hasOverlays) await db.exec("DROP TABLE lore_overlay");
  // The states held before knew no story: they are made again when next wanted. The starting states a migration set are refreshed.
  if (!(await hasTable(db, "snapshot"))) return;
  await db.run("DELETE FROM snapshot WHERE kind = 'cache'");
  if (await hasTable(db, "store_proj_mark")) {
    await db.run("UPDATE store_proj_mark SET fingerprint = ''");
  }
  await refreshStoryBases(db);
}

/** An area's slice as a snapshot part is named: the text's hash and length, as the store names its own parts. */
const hashOf = (body: string): string => `${Bun.hash(body).toString(36)}.${body.length}`;

/** The story's slice along the path ending at `node`, before the turn standing there: the story changes of the turns before it, in their order. */
async function sliceBefore(db: PgQueryable, user: string, node: string): Promise<StorySlice> {
  const chain = (
    await db.all<{ turn: string; depth: number }>(
      `WITH RECURSIVE up(key, prev, turn, depth) AS (
         SELECT key, prev, turn, depth FROM path_node WHERE "user" = $1 AND key = $2
         UNION ALL SELECT n.key, n.prev, n.turn, n.depth FROM path_node n JOIN up ON n."user" = $1 AND n.key = up.prev)
       SELECT turn, depth FROM up ORDER BY depth`,
      [user, node],
    )
  ).slice(0, -1);
  const rows = await db.all<{ turn: string; op: string; value: string; by: string | null; source: string | null }>(
    'SELECT turn, op, value, by, source FROM change WHERE "user" = $1 AND turn IN (SELECT jsonb_array_elements_text(($2::text)::jsonb)) AND op LIKE \'story.%\' AND applied = 1 AND job IS NULL ORDER BY ord',
    [user, JSON.stringify(chain.map((c) => c.turn))],
  );
  const byTurn = new Map<string, typeof rows>();
  for (const r of rows) byTurn.set(r.turn, [...(byTurn.get(r.turn) ?? []), r]);
  return applyStory(
    emptySlice(),
    chain.flatMap(({ turn, depth }) => (byTurn.get(turn) ?? []).map((r) => ({ op: r.op, value: JSON.parse(r.value) as JsonValue, turn, n: depth + 1, by: r.by, source: r.source as Source | null }))),
  );
}

/**
 * Gives every starting state a migration set (a `base` snapshot) the story as it stood before its turn, which its own turn's changes
 * (those after the state was stored: `UserStore.setBase`) then fold on top of. A fold that starts from such a state then holds the
 * whole record, whenever its changes were written. Run again, it says the same. The user's, or everyone's.
 */
export async function refreshStoryBases(db: PgQueryable, user?: string): Promise<void> {
  const bases = await db.all<{ user: string; node: string; state: string }>(
    'SELECT "user", node, state FROM snapshot WHERE kind = \'base\' AND ($1::text IS NULL OR "user" = $1)',
    [user ?? null],
  );
  for (const b of bases) {
    const slice = await sliceBefore(db, b.user, b.node);
    const doc = JSON.parse(b.state) as { parts?: Record<string, string>; state?: { areas?: Record<string, unknown> } };
    if (doc.parts === undefined) {
      // A state stored whole, before the store kept parts.
      if (doc.state === undefined) continue;
      doc.state.areas = { ...doc.state.areas, [STORY_AREA_ID]: slice };
      await db.run('UPDATE snapshot SET state = $1 WHERE "user" = $2 AND node = $3 AND kind = \'base\'', [JSON.stringify(doc), b.user, b.node]);
      continue;
    }
    const beside = await db.get<{ body: string }>('SELECT body FROM snapshot_part WHERE "user" = $1 AND hash = $2', [b.user, doc.parts.s ?? ""]);
    if (beside === null) continue;
    const rest = JSON.parse(beside.body) as { areas?: string[] } & Record<string, unknown>;
    const parts = { ...doc.parts };
    const sliceBody = JSON.stringify(slice);
    const sliceHash = hashOf(sliceBody);
    parts[`a:${STORY_AREA_ID}`] = sliceHash;
    await db.run('INSERT INTO snapshot_part ("user", hash, body, refs) VALUES ($1, $2, $3, 0) ON CONFLICT ("user", hash) DO NOTHING', [b.user, sliceHash, sliceBody]);
    const besideBody = JSON.stringify({ ...rest, areas: [...new Set([...(rest.areas ?? []), STORY_AREA_ID])] });
    const besideHash = hashOf(besideBody);
    parts.s = besideHash;
    await db.run('INSERT INTO snapshot_part ("user", hash, body, refs) VALUES ($1, $2, $3, 0) ON CONFLICT ("user", hash) DO NOTHING', [b.user, besideHash, besideBody]);
    await db.run('UPDATE snapshot SET state = $1 WHERE "user" = $2 AND node = $3 AND kind = \'base\'', [JSON.stringify({ ...doc, parts }), b.user, b.node]);
  }
}
