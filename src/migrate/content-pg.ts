// Native async PostgreSQL helpers for the migration's reads and writes of cast, story, and
// snapshot-base tables (`"character"`, `character_pin`, `character_doc`, `store_proj_cast`,
// `snapshot`, `snapshot_part`, `change`). Used inside `src/migrate/` so migration compiles cleanly
// against PostgreSQL `src/store/` while `src/cast/` and `src/story/` complete their parallel cutover.

import type { PgQueryable } from "../app";
import { CAST_WRITE, type RowPart, sliceOf, type WriteValue } from "../cast/fold";
import { type CastWrite, type CastWriter, type Casting, type Character, nameKey } from "../cast/record";
import { IMPORTED_KIND } from "../cast/carried";
import type { ReadContext } from "../engine/registry";
import { isRecord, type JsonObject, type JsonValue } from "../shared/json";
import type { ChangeInput, Source, Store, UserStore } from "../store";
import { applyStory, emptySlice, STORY_AREA_ID, STORY_OPS, type StorySlice } from "../story/fold";
import { clockOfState, type StoryClock } from "../story/kit";
import type { StoryWrite, StoryWriter } from "../story/record";
import { hasPgTable } from "./tables";

const PREFIX: Readonly<Record<string, string>> = {
  growth: "g",
  mind: "m",
  knowledge: "k",
  history: "h",
  perception: "p",
  memory: "mem",
  edit: "ed",
  note: "n",
};

const SEEN_CTE = `line(id, src, cut, depth) AS (
  SELECT $2::text, (SELECT source_chat FROM chat WHERE "user" = $1 AND id = $2), ${Number.MAX_SAFE_INTEGER}::bigint, 0
  UNION ALL
  SELECT c.id, c.source_chat, LEAST(l.cut, (SELECT created FROM chat WHERE "user" = $1 AND id = l.id)), l.depth + 1
  FROM line l JOIN chat c ON c."user" = $1 AND c.id = l.src
  WHERE l.depth < 64
)`;

/** The chats whose characters `chat` knows: itself, then each chat it was branched from, nearest first. */
export async function chatLinePg(user: UserStore, chat: string): Promise<string[]> {
  const out: string[] = [];
  let at: string | null = chat;
  while (at !== null && !out.includes(at)) {
    out.push(at);
    at = (await user.chat(at))?.sourceChat ?? null;
  }
  return out;
}

/** The world as played at `turn` (or the chat's head), loaded asynchronously from the store. */
export async function worldAtPg(store: Store, user: string, turn: string | null, job: string | null = null, chat = ""): Promise<ReadContext | null> {
  const u = store.user(user);
  const folded = turn === null ? await u.headFor(chat, job) : await u.stateFor(turn, job);
  const state = folded.state.world;
  const doc = store.env.worlds(state.revision);
  return doc === undefined ? null : store.env.registry.context(doc, state);
}

/** Safe PostgreSQL text[] array literal formatter. */
function pgTextArray(values: readonly string[]): string {
  return `{${values.map((v) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`;
}

/** Finds a character by id or case-folded name across the given chat line (nearest chat first). */
export async function findCharacterPg(db: PgQueryable, user: string, chats: readonly string[], said: string): Promise<Character | null> {
  if (chats.length === 0) return null;
  const rows = await db.all<{
    id: string;
    chat: string;
    name: string;
    person: string | null;
    created: number;
    pinned: string | null;
  }>(
    `WITH RECURSIVE ${SEEN_CTE}
     SELECT c.id, c.chat, c.name, c.person, c.created,
       (SELECT p.casting FROM character_pin p
        WHERE p."user" = c."user" AND p."character" = c.id
          AND EXISTS (SELECT 1 FROM line l WHERE l.id = p.chat AND p.created <= l.cut)
        ORDER BY p.n DESC LIMIT 1) AS pinned
     FROM "character" c
     WHERE c."user" = $1 AND c.chat = ANY($3::text[])
     ORDER BY c.n`,
    [user, chats[0] ?? "", pgTextArray(chats)],
  );
  const all: Character[] = rows.map((r) => ({
    id: r.id,
    chat: r.chat,
    name: r.name,
    pinned: r.pinned as Casting | null,
    person: r.person,
    created: r.created,
  }));
  const byId = all.find((c) => c.id === said.trim());
  if (byId !== undefined) return byId;
  const key = nameKey(said);
  const named = all.filter((c) => nameKey(c.name) === key);
  named.sort((a, b) => chats.indexOf(a.chat) - chats.indexOf(b.chat));
  return named[0] ?? null;
}

async function changedMemberPg(db: PgQueryable, user: string, id: string): Promise<void> {
  if (!(await hasPgTable(db, "store_proj_mark"))) return;
  const rows = await db.all<{
    chat: string;
    node: string;
    reality: string;
    name: string;
    person: string | null;
    place: string | null;
    standing: string | null;
  }>(
    `WITH RECURSIVE line(chat) AS (
       SELECT chat FROM "character" WHERE "user" = $1 AND id = $2
       UNION
       SELECT c.id FROM chat c JOIN line l ON c.source_chat = l.chat WHERE c."user" = $1
     )
     SELECT m.chat, m.node, m.reality, c.name, c.person, e.place, (e.doc_json::jsonb)->'fields'->>'standing' AS standing
     FROM "character" c
     JOIN store_proj_mark m ON m."user" = c."user" AND m.chat IN (SELECT chat FROM line)
     LEFT JOIN store_proj_entity e ON e."user" = m."user" AND e.chat = m.chat AND e.node = m.node AND e.reality = m.reality AND e.id = 'entity:' || c.person
     WHERE c."user" = $1 AND c.id = $2`,
    [user, id],
  );
  for (const r of rows) {
    const updated = await db.run(
      'UPDATE store_proj_cast SET name = $1, person_id = $2, standing = $3, location = $4 WHERE "user" = $5 AND chat = $6 AND node = $7 AND reality = $8 AND character_id = $9',
      [r.name, r.person, r.standing, r.place, user, r.chat, r.node, r.reality, id],
    );
    if (updated.changes > 0) continue;
    await db.run(
      'INSERT INTO store_proj_cast ("user", chat, node, reality, character_id, name, person_id, standing, location, doc_json) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, \'{}\') ON CONFLICT DO NOTHING',
      [user, r.chat, r.node, r.reality, id, r.name, r.person, r.standing, r.place],
    );
    await db.run(
      'UPDATE store_proj_mark SET cast_count = cast_count + 1 WHERE "user" = $1 AND chat = $2 AND node = $3 AND reality = $4',
      [user, r.chat, r.node, r.reality],
    );
  }
}

/** Creates a new character row in `"character"` and assigns `c-<n>`. */
export async function addCharacterPg(db: PgQueryable, user: string, chat: string, name: string, now: number, person: string | null = null): Promise<Character> {
  const inserted = await db.get<{ n: number }>(
    'INSERT INTO "character" ("user", id, chat, name, name_key, created, person) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING n',
    [user, `new:${crypto.randomUUID()}`, chat, name.trim(), nameKey(name), now, person],
  );
  const n = inserted?.n ?? 0;
  const id = `c-${n}`;
  await db.run('UPDATE "character" SET id = $1 WHERE n = $2', [id, n]);
  await changedMemberPg(db, user, id);
  return { id, chat, name: name.trim(), pinned: null, person, created: now };
}

/** Sets which world entity a character corresponds to. */
export async function setPersonPg(db: PgQueryable, user: string, character: string, person: string | null): Promise<void> {
  await db.run('UPDATE "character" SET person = $1 WHERE "user" = $2 AND id = $3', [person, user, character]);
  await changedMemberPg(db, user, character);
}

/** Renames a character row in `"character"`. */
export async function renameCharacterPg(db: PgQueryable, user: string, character: string, name: string): Promise<void> {
  await db.run(
    'UPDATE "character" SET name = $1, name_key = $2 WHERE "user" = $3 AND id = $4',
    [name.trim(), nameKey(name), user, character],
  );
  await changedMemberPg(db, user, character);
}

/** Pins (or clears) a character's casting in `character_pin`. */
export async function pinCastingPg(db: PgQueryable, user: string, character: string, casting: Casting | null, where: { chat: string; now: number } | null = null): Promise<void> {
  const chat =
    where?.chat ??
    (await db.get<{ chat: string }>('SELECT chat FROM "character" WHERE "user" = $1 AND id = $2', [user, character]))?.chat;
  if (chat === undefined) return;
  if (casting === null) {
    const exists = await db.get<{ ok: number }>(
      'SELECT 1 AS ok FROM character_pin WHERE "user" = $1 AND "character" = $2 LIMIT 1',
      [user, character],
    );
    if (exists === null) return;
  }
  await db.run(
    'INSERT INTO character_pin ("user", "character", chat, casting, created) VALUES ($1, $2, $3, $4, $5)',
    [user, character, chat, casting, where?.now ?? 0],
  );
}

/** Attaches a migrated mind file version to `character_doc` (`kind = 'file'`). */
export async function attachFilePg(
  db: PgQueryable,
  writer: { user: string; turn: string | null; by: string | null; agent: string | null; now: number },
  character: string,
  file: string,
  text: string,
): Promise<number> {
  const row = await db.get<{ n: number | null }>(
    'SELECT max(version)::bigint AS n FROM character_doc WHERE "user" = $1 AND "character" = $2 AND part = $3 AND kind = \'file\'',
    [writer.user, character, file],
  );
  const version = (row?.n ?? 0) + 1;
  await db.run(
    'INSERT INTO character_doc ("user", "character", kind, part, version, text, seen, turn, by, agent, created) VALUES ($1, $2, \'file\', $3, $4, $5, \'{}\', $6, $7, $8, $9)',
    [writer.user, character, file, version, text, writer.turn, writer.by, writer.agent, writer.now],
  );
  return version;
}

/** Records cast writes onto the store asynchronously using PostgreSQL sequence numbering for new item ids. */
export async function writeCastPg(store: Store, writer: CastWriter, writes: readonly CastWrite[]): Promise<{ item: string }[]> {
  if (writes.length === 0) return [];
  const seqRow = await store.db.get<{ seq: number }>(
    "SELECT COALESCE((SELECT CASE WHEN is_called THEN last_value ELSE 0 END FROM change_id_seq), 0)::bigint AS seq",
  );
  const first = (seqRow?.seq ?? 0) + 1;
  const made = writes.map((w, i) => {
    if (w.item === null && !(w.part in PREFIX)) throw new Error(`a ${w.part} item is named by its key, never made new`);
    return { ...w, item: w.item ?? `${PREFIX[w.part]!}-${first + i}` };
  });
  const inputs = made.map((w): ChangeInput => {
    const value: WriteValue = {
      character: w.character,
      part: w.part,
      item: w.item,
      value: w.value,
      ...(w.unset !== undefined && w.unset.length > 0 ? { unset: w.unset } : {}),
      at: w.at === undefined ? writer.at : w.at,
      agent: writer.agent,
      when: writer.now,
    };
    const source = writer.source ?? (writer.by === "player" ? "player" : undefined);
    return {
      lane: "story",
      op: CAST_WRITE,
      value: value as unknown as JsonObject,
      by: writer.by,
      handle: writer.agent,
      job: writer.job,
      ...(source !== undefined ? { source } : {}),
      ...(w.stamp ?? {}),
    };
  });
  const u = store.user(writer.user);
  await u.record(u.writeTarget({ chat: writer.chat ?? "", turn: writer.turn, job: writer.job }), inputs);
  return made.map((w) => ({ item: w.item }));
}

/** Records story writes onto the store asynchronously. */
export async function writeStoryPg(store: Store, writer: StoryWriter, writes: readonly StoryWrite[]): Promise<void> {
  if (writes.length === 0) return;
  const inputs = writes.map((w): ChangeInput => ({
    lane: "story",
    op: STORY_OPS.write,
    value: { part: w.part, item: w.item, value: w.value } as unknown as JsonObject,
    by: writer.by,
    handle: writer.agent,
    job: writer.job,
    ...(writer.source !== undefined ? { source: writer.source } : {}),
  }));
  const u = store.user(writer.user);
  await u.record(u.writeTarget({ chat: writer.chat, turn: writer.turn, job: writer.job }), inputs);
}

/** The carried files `by` attached on the turns named, by character. */
export async function filesAttachedOnPg(s: UserStore, turns: readonly string[], by: string): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  for (const turn of turns) {
    for (const c of await s.changes(turn)) {
      if (c.op !== CAST_WRITE || c.by !== by || !isRecord(c.value) || !isRecord(c.value.value)) continue;
      const file = c.value.value.file;
      if (c.value.part !== "mind" || c.value.value.kind !== IMPORTED_KIND || typeof file !== "string" || typeof c.value.character !== "string") continue;
      out.set(c.value.character, (out.get(c.value.character) ?? new Set<string>()).add(file));
    }
  }
  return out;
}

/** Whether a chat still has any unfiled imported mind item at its head state. */
export async function hasUnfiledImportedMindPg(store: Store, user: string, chat: string): Promise<boolean> {
  const u = store.user(user);
  if ((await u.chat(chat)) === null) return false;
  const folded = await u.headState(chat);
  const cast = sliceOf(folded.state.areas);
  for (const items of Object.values(cast.items)) {
    for (const item of Object.values(items)) {
      if (item.part !== "mind") continue;
      const fields: JsonObject = {};
      let dropped = false;
      for (const row of item.rows) {
        if (row.value.drop === true) dropped = true;
        else if (row.value.drop === false) dropped = false;
        Object.assign(fields, row.value);
      }
      if (fields.kind === IMPORTED_KIND && !dropped && fields.filed !== true) return true;
    }
  }
  return false;
}

/** The chat's story clock at a turn (or head), read asynchronously. */
export async function storyClockPg(store: Store, user: string, chat: string, turn: string | null): Promise<StoryClock | null> {
  const u = store.user(user);
  if ((await u.chat(chat)) === null) return null;
  const folded = turn === null ? await u.projectedHead(chat) : await u.stateAt(turn);
  return clockOfState(store.env, folded.state);
}

const partHashOf = (body: string): string => `${Bun.hash(body).toString(36)}.${body.length}`;

async function storySliceBeforePg(db: PgQueryable, user: string, node: string): Promise<StorySlice> {
  const chain = (
    await db.all<{ turn: string; depth: number }>(
      `WITH RECURSIVE up(key, prev, turn, depth) AS (
         SELECT key, prev, turn, depth FROM path_node WHERE "user" = $1 AND key = $2
         UNION ALL
         SELECT n.key, n.prev, n.turn, n.depth FROM path_node n JOIN up ON n."user" = $1 AND n.key = up.prev
       )
       SELECT turn, depth FROM up ORDER BY depth`,
      [user, node],
    )
  ).slice(0, -1);
  if (chain.length === 0) return emptySlice();
  const rows = await db.all<{ turn: string; op: string; value: string; by: string | null; source: string | null }>(
    'SELECT turn, op, value, by, source FROM change WHERE "user" = $1 AND turn = ANY($2::text[]) AND op LIKE \'story.%\' AND applied = 1 AND job IS NULL ORDER BY ord',
    [user, pgTextArray(chain.map((c) => c.turn))],
  );
  const byTurn = new Map<string, typeof rows>();
  for (const r of rows) {
    const list = byTurn.get(r.turn) ?? [];
    list.push(r);
    byTurn.set(r.turn, list);
  }
  return applyStory(
    emptySlice(),
    chain.flatMap(({ turn, depth }) =>
      (byTurn.get(turn) ?? []).map((r) => ({
        op: r.op,
        value: JSON.parse(r.value) as JsonValue,
        turn,
        n: depth + 1,
        by: r.by,
        source: r.source as Source | null,
      })),
    ),
  );
}

/** Refreshes `base` snapshots with story slices written after the bases were recorded. */
export async function refreshStoryBasesPg(db: PgQueryable, user?: string): Promise<void> {
  const bases = await db.all<{ user: string; node: string; state: string }>(
    'SELECT "user", node, state FROM snapshot WHERE kind = \'base\' AND ($1::text IS NULL OR "user" = $1)',
    [user ?? null],
  );
  for (const b of bases) {
    const slice = await storySliceBeforePg(db, b.user, b.node);
    const doc = JSON.parse(b.state) as { parts?: Record<string, string>; state?: { areas?: Record<string, unknown> } };
    if (doc.parts === undefined) {
      if (doc.state === undefined) continue;
      doc.state.areas = { ...doc.state.areas, [STORY_AREA_ID]: slice };
      await db.run(
        'UPDATE snapshot SET state = $1 WHERE "user" = $2 AND node = $3 AND kind = \'base\'',
        [JSON.stringify(doc), b.user, b.node],
      );
      continue;
    }
    const beside = await db.get<{ body: string }>(
      'SELECT body FROM snapshot_part WHERE "user" = $1 AND hash = $2',
      [b.user, doc.parts.s ?? ""],
    );
    if (beside === null) continue;
    const rest = JSON.parse(beside.body) as { areas?: string[] } & Record<string, unknown>;
    const parts = { ...doc.parts };
    const sliceBody = JSON.stringify(slice);
    const sliceHash = partHashOf(sliceBody);
    parts[`a:${STORY_AREA_ID}`] = sliceHash;
    await db.run(
      'INSERT INTO snapshot_part ("user", hash, body, refs) VALUES ($1, $2, $3, 0) ON CONFLICT ("user", hash) DO NOTHING',
      [b.user, sliceHash, sliceBody],
    );
    const besideBody = JSON.stringify({ ...rest, areas: [...new Set([...(rest.areas ?? []), STORY_AREA_ID])] });
    const besideHash = partHashOf(besideBody);
    parts.s = besideHash;
    await db.run(
      'INSERT INTO snapshot_part ("user", hash, body, refs) VALUES ($1, $2, $3, 0) ON CONFLICT ("user", hash) DO NOTHING',
      [b.user, besideHash, besideBody],
    );
    await db.run(
      'UPDATE snapshot SET state = $1 WHERE "user" = $2 AND node = $3 AND kind = \'base\'',
      [JSON.stringify({ ...doc, parts }), b.user, b.node],
    );
  }
}

export type { RowPart };
