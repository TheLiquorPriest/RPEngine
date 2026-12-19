// Indexed head projections on PostgreSQL (plan 4.1.1 §4, 4.1.1.3 W2).
// Publishes inside the store's active transaction/savepoint and maintains `store_search_word`
// directly whenever entity rows change or are removed (no SQLite triggers required).

import { pgTextArray } from "../pg-sql";
import type { PgQueryable } from "../postgres/client";
import { inReality, sceneOf } from "../realities";
import type { Store } from "../store";
import { StoreInputError } from "../types";
import { elapsed, extract, type Member } from "./extract";
import type { ProjectionData, ProjectionMark, Scope, StoryMeta, StoryPosition } from "./types";

export const scoped = '"user"=? AND chat=? AND node=? AND reality=?';
const tables = ["entity", "relation", "cast", "story", "due", "mark"] as const;

export interface Head {
  node: string;
  mark: string;
  revision: string | null;
  turn: string | null;
  [key: string]: unknown;
}

export async function headOf(db: PgQueryable, user: string, chat: string): Promise<Head | null> {
  return await db.get<Head>(
    `SELECT coalesce(c.head, '~') AS node, coalesce(m.mark, '') AS mark, c.revision, n.turn
     FROM chat c
     LEFT JOIN fold_mark m ON m."user" = c."user" AND m.chat = c.id
     LEFT JOIN path_node n ON n."user" = c."user" AND n.key = c.head
     WHERE c."user" = ? AND c.id = ? AND c.deleted IS NULL`,
    [user, chat],
  );
}

// The source is a UUID. Keep it verbatim as well as the safely representable integer stamp.
const stamp = (mark: string): number => Number(BigInt(Bun.hash("head-metadata-1:" + mark)) & 0x1fffffffffffffn);

export const scopeOf = (m: ProjectionMark): Scope => [m.user, m.chat, m.node, m.reality];

export async function current(
  store: Store,
  user: string,
  chat: string,
  head: Head,
  reality?: string | null,
): Promise<ProjectionMark | null> {
  const scene = reality == null;
  return await store.db.get<ProjectionMark & Record<string, unknown>>(
    `SELECT "user", chat, node, reality, scene, revision, clock,
            fingerprint, fold_mark, source_mark, updated_at,
            entity_count, relation_count, cast_count, story_count, due_count
     FROM store_proj_mark
     WHERE "user" = ? AND chat = ? AND node = ? AND ${scene ? "scene" : "reality"} = ?
       AND fingerprint = ? AND source_mark = ? AND fold_mark = ?`,
    [user, chat, head.node, reality ?? 1, store.fingerprint, head.mark, stamp(head.mark)],
  );
}

export async function clear(db: PgQueryable, user: string, chat: string): Promise<void> {
  await db.run('DELETE FROM store_search_word WHERE "user" = ? AND chat = ?', [user, chat]);
  for (const table of [...tables, "turn"]) {
    await db.run(`DELETE FROM store_proj_${table} WHERE "user" = ? AND chat = ?`, [user, chat]);
  }
}

async function members(db: PgQueryable, user: string, chat: string): Promise<Member[]> {
  const exists = await db.get<{ n: number }>(
    "SELECT count(*) AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name = 'character'",
  );
  if (!exists || exists.n === 0) return [];
  return await db.all<Member & Record<string, unknown>>(
    `WITH RECURSIVE line(id) AS (
       SELECT ?2
       UNION
       SELECT c.source_chat FROM chat c JOIN line l ON c.id = l.id WHERE c."user" = ?1 AND c.source_chat IS NOT NULL
     )
     SELECT id, name, person FROM "character" WHERE "user" = ?1 AND chat IN (SELECT id FROM line) ORDER BY n`,
    [user, chat],
  );
}

export interface PreparedProjection {
  head: Head;
  data: ProjectionData[];
  line: { turn: string; at: number; n: number | null; message: string | null }[];
  fingerprint: string;
}

export async function prepare(store: Store, user: string, chat: string): Promise<PreparedProjection> {
  const head = await headOf(store.db, user, chat);
  if (!head) throw new StoreInputError(`no chat ${chat}`);
  const reader = store.user(user);
  const folded = await reader.headState(chat);
  const [cast] = await Promise.all([members(store.db, user, chat),
    store.ensureWorlds([folded.state.world.revision, ...Object.values(folded.state.others ?? {}).map(s => s.world.revision)])]);
  const data = extract(store, folded, cast);
  const messages = await reader.path(chat);
  let visible = 0;
  const line = (await reader.line(chat)).map((item) => {
    const entry = messages[item.at];
    const shown = entry?.turn === item.turn;
    return { ...item, n: shown ? ++visible : null, message: shown && !entry.user ? entry.message : null };
  });
  const story = folded.state.areas?.story;
  const desk = store.env.areas?.get("story")?.reads?.desk;
  if (story && desk && data[0]?.story.length) {
    const { rows, scene, chapter, coverage } = desk(
      story,
      { chat, messages, line } as unknown as import("../../shared/json").JsonObject,
    ) as unknown as Omit<StoryMeta, "counts"> & { rows: Record<string, StoryPosition> };
    const counts: Record<string, number> = Object.create(null);
    for (const item of data[0].story) counts[item.kind] = (counts[item.kind] ?? 0) + 1;
    for (const d of data) d.layout = { rows, meta: { scene, chapter, counts, coverage } };
  }
  const after = await reader.afterHead(chat);
  const scene = data.find((d) => d.scene)!;
  const pending = after.placed.some((p) => p.change.job !== null);
  if (pending) scene.otherRefs = JSON.stringify({ ...JSON.parse(scene.otherRefs), pending: after.state });
  const start = head.turn ? await reader.startOf(head.turn) : undefined;
  const since = start && {
    clock: start.state.world.clock,
    missed: start.notApplied.map((x) => x.change),
    clocks: Object.fromEntries(
      [sceneOf(start.state), ...Object.keys(start.state.others ?? {})].map((id) => [id, inReality(start.state, id)!.world.clock]),
    ),
  };
  scene.missed = JSON.stringify({
    notApplied: folded.notApplied,
    rebased: folded.rebased,
    turn: after.turn,
    placed: after.placed,
    pending,
    since,
  });
  if (start && head.turn && (await reader.turn(head.turn))?.node === head.node && (await reader.stateAt(head.turn)).state === folded.state) {
    for (const d of data) d.nativeTurn = head.turn;
    await store.loadWorld(start.state.world.revision);
    elapsed(store, head.turn, start.state, folded.state, scene);
  }
  return { head, data, line, fingerprint: store.fingerprint };
}

type Values = (string | number | null)[];

/** Compares exact payload by primary key so unchanged records keep their rows and indexes. */
async function sync(
  db: PgQueryable,
  scope: Scope,
  table: string,
  columns: string,
  rows: Values[],
  options?: { onDrop?: (id: string) => Promise<void>; onInsert?: (i: number) => Promise<void> },
): Promise<void> {
  const names = columns.split(",");
  const key = names[0]!;
  const allCols = `"user", chat, node, reality, ${columns}`;
  const placeholders = new Array(4 + names.length).fill("?").join(", ");
  const insertSql = `INSERT INTO store_proj_${table} (${allCols}) VALUES (${placeholders})`;
  const sameSql = `SELECT 1 FROM store_proj_${table} WHERE ${scoped} AND ${key} = ? AND ${names.map((c) => `${c} IS NOT DISTINCT FROM ?`).join(" AND ")}`;
  const dropSql = `DELETE FROM store_proj_${table} WHERE ${scoped} AND ${key} = ?`;

  const old = await db.all<{ id: string }>(`SELECT ${key} AS id FROM store_proj_${table} WHERE ${scoped}`, scope);
  const held = new Set(old.map((r) => r.id));

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const id = row[0] as string;
    if (held.has(id)) {
      held.delete(id);
      const unchanged = await db.get(sameSql, [...scope, id, ...row]);
      if (unchanged) continue;
      await db.run(dropSql, [...scope, id]);
      await options?.onDrop?.(id);
    }
    await db.run(insertSql, [...scope, ...row]);
    await options?.onInsert?.(i);
  }
  for (const id of held) {
    await db.run(dropSql, [...scope, id]);
    await options?.onDrop?.(id);
  }
}

async function publish(store: Store, head: Head, scope: Scope, d: ProjectionData): Promise<void> {
  const { db } = store;
  const [user, chat, , reality] = scope;
  const byName = [...d.entities].sort((a, b) => a.name.localeCompare(b.name) || a.ref.localeCompare(b.ref));
  const rank = new Map(byName.map((e, i) => [e.ref, i]));

  await sync(
    db,
    scope,
    "entity",
    "id,kind,name,holder,place,standing,summary,search_text,category,name_rank,ord,level,provenance,doc_json",
    d.entities.map((e) => [
      e.ref,
      e.kind,
      e.name,
      e.holder,
      e.place,
      e.standing,
      e.summary,
      JSON.stringify(e.search),
      e.category,
      rank.get(e.ref)!,
      e.ord,
      e.level,
      e.provenance ?? null,
      JSON.stringify(e.doc),
    ]),
    {
      onDrop: async (id) => {
        await db.run(
          'DELETE FROM store_search_word WHERE "user" = ? AND chat = ? AND reality = ? AND entity = ?',
          [user, chat, reality, id],
        );
      },
      onInsert: async (i) => {
        const e = d.entities[i]!;
        for (const [w, score, matched] of e.words) {
          await db.run(
            'INSERT INTO store_search_word ("user", chat, reality, word, entity, score, name_rank, matched) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [user, chat, reality, w, e.ref, score, rank.get(e.ref)!, matched],
          );
        }
      },
    },
  );

  await sync(
    db,
    scope,
    "relation",
    "id,kind,from_id,to_id,label,doc_json",
    d.relations.map((r) => [r.id, r.kind, r.from, r.to, r.label, JSON.stringify(r.doc)]),
  );

  await sync(
    db,
    scope,
    "cast",
    "character_id,name,person_id,standing,location,doc_json",
    d.cast.map((c) => [c.characterId, c.name, c.personId, c.standing, c.location, JSON.stringify(c.doc)]),
  );

  const byStart = (id: string) => d.layout?.rows[id]?.span?.from ?? Infinity;
  const rankOf = (kind: string) => (kind === "chapter" ? 0 : kind === "scene" ? 1 : 2);
  const ordered = [...d.story].sort((a, b) => byStart(a.itemId) - byStart(b.itemId) || rankOf(a.kind) - rankOf(b.kind) || a.ord - b.ord);
  await sync(
    db,
    scope,
    "story",
    "item_id,kind,scene_id,status,ord,desk_ord,desk,doc_json",
    ordered.map((s, i) => [s.itemId, s.kind, s.sceneId, s.status, s.ord, i, d.layout ? JSON.stringify(d.layout.rows[s.itemId]) : null, JSON.stringify(s.doc)]),
  );

  const timed: Values[] = [];
  for (const [phase, entries] of [["slot", d.slots], ["next", d.due], ["elapsed", d.elapsed]] as const) {
    entries.forEach((v, i) => {
      const e = "entry" in v ? v.entry : v;
      timed.push([phase + i, e.kind, e.at, typeof e.what === "string" ? e.what : e.kind, e.who?.[0] ?? null, phase, JSON.stringify(v)]);
    });
  }
  await sync(db, scope, "due", "due_id,kind,at_time,label,entity_id,phase,doc_json", timed);

  await db.run(
    `INSERT INTO store_proj_mark (
       "user", chat, node, reality, fingerprint, fold_mark, source_mark, scene, clock, revision,
       context, tree, missed, span, story_meta, native_turn, other_refs,
       entity_count, relation_count, cast_count, story_count, due_count, updated_at
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT ("user", chat, node, reality) DO UPDATE SET
       fingerprint = excluded.fingerprint,
       fold_mark = excluded.fold_mark,
       source_mark = excluded.source_mark,
       scene = excluded.scene,
       clock = excluded.clock,
       revision = excluded.revision,
       context = excluded.context,
       tree = excluded.tree,
       missed = excluded.missed,
       span = excluded.span,
       story_meta = excluded.story_meta,
       native_turn = excluded.native_turn,
       other_refs = excluded.other_refs,
       entity_count = excluded.entity_count,
       relation_count = excluded.relation_count,
       cast_count = excluded.cast_count,
       story_count = excluded.story_count,
       due_count = excluded.due_count,
       updated_at = excluded.updated_at`,
    [
      ...scope,
      store.fingerprint,
      stamp(head.mark),
      head.mark,
      +d.scene,
      d.clock,
      d.revision,
      d.context,
      d.tree,
      d.missed,
      d.span,
      d.layout ? JSON.stringify(d.layout.meta) : null,
      d.nativeTurn ?? null,
      d.otherRefs,
      d.entities.length,
      d.relations.length,
      d.cast.length,
      d.story.length,
      d.due.length + d.slots.length,
      Date.now(),
    ],
  );
}

export async function install(store: Store, user: string, chat: string, result: PreparedProjection): Promise<boolean> {
  const { db } = store;
  const { head, data, fingerprint } = result;
  const now = await headOf(db, user, chat);
  if (!now || head.node !== now.node || head.mark !== now.mark || head.revision !== now.revision || fingerprint !== store.fingerprint) {
    return false;
  }

  await db.run('DELETE FROM store_proj_turn WHERE "user" = ? AND chat = ? AND ord >= ?', [user, chat, result.line.length]);
  if (result.line.length > 0) {
    await db.run(
      `INSERT INTO store_proj_turn ("user", chat, ord, turn, reply, message, n)
       SELECT $1, $2, (j.ord - 1)::bigint, j.val ->> 'turn', (j.val ->> 'at')::bigint, j.val ->> 'message', (j.val ->> 'n')::bigint
       FROM jsonb_array_elements(($3::text)::jsonb) WITH ORDINALITY AS j(val, ord)
       ON CONFLICT ("user", chat, ord) DO UPDATE SET
         turn = excluded.turn,
         reply = excluded.reply,
         message = excluded.message,
         n = excluded.n
       WHERE store_proj_turn.turn <> excluded.turn
         OR store_proj_turn.reply <> excluded.reply
         OR store_proj_turn.message IS DISTINCT FROM excluded.message
         OR store_proj_turn.n IS DISTINCT FROM excluded.n`,
      [user, chat, JSON.stringify(result.line)],
    );
  }

  const ids = JSON.stringify(data.map((d) => d.reality));
  await db.run(
    `DELETE FROM store_search_word WHERE "user" = $1 AND chat = $2 AND NOT (reality = ANY(${pgTextArray("$3")}))`,
    [user, chat, ids],
  );
  for (const table of tables) {
    await db.run(
      `DELETE FROM store_proj_${table} WHERE "user" = $1 AND chat = $2 AND NOT (reality = ANY(${pgTextArray("$3")}))`,
      [user, chat, ids],
    );
    await db.run(
      `UPDATE store_proj_${table} SET node = ? WHERE "user" = ? AND chat = ? AND node <> ?`,
      [head.node, user, chat, head.node],
    );
  }

  for (const d of data) await publish(store, head, [user, chat, head.node, d.reality], d);
  return true;
}

export async function maintain(
  store: Store,
  user: string,
  chat: string,
  before?: ProjectionMark | null,
  nodes?: ReadonlySet<string>,
): Promise<void> {
  const head = await headOf(store.db, user, chat);
  if (!head) {
    await clear(store.db, user, chat);
    return;
  }
  // Staging a turn elsewhere doesn't change this head. An empty set denotes an owner overlay.
  if (before && before.node === head.node && nodes?.size && !nodes.has(head.node)) {
    await store.db.run(
      'UPDATE store_proj_mark SET source_mark = ?, fold_mark = ?, updated_at = ? WHERE "user" = ? AND chat = ?',
      [head.mark, stamp(head.mark), Date.now(), user, chat],
    );
    return;
  }
  if (await current(store, user, chat, head)) return;
  const rows = await store.forProjection(() => prepare(store, user, chat));
  await install(store, user, chat, rows);
}
