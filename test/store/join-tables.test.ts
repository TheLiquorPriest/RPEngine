// What a continue's join does with every column of the store's tables that names a turn, or a turn's node (R-203): nothing the
// store keeps is left under the held turn, which every reader is refused. The columns are read from the database itself, so a table
// or a column the store gains fails here until this test says what the join does with it. The cast's and the story's tables are
// joined by `joinCast` and `joinStory` in the caller's same write, and their own tests hold them.

import { expect, test } from "bun:test";
import { STORE_TABLES } from "../../src/store/schema";
import { engine, goTo, make, play, POV, testStore, tick, USER } from "./fixtures";

/**
 * What the join does with a column that names the held turn (`turn`) or its node (`node`): `moved`, it names the extended turn after;
 * `kept`, the held turn's own record, which stays; `dropped`, with its row; `never`, a column a held open turn never appears in. A
 * column that names no turn is `none`.
 */
type Fate = { names: "turn" | "node"; does: "moved" | "kept" | "dropped" | "never" } | "none";

const turnIs = (does: "moved" | "kept" | "dropped" | "never"): Fate => ({ names: "turn", does });
const nodeIs = (does: "moved" | "kept" | "dropped" | "never"): Fate => ({ names: "node", does });

const FATES: Readonly<Record<string, Readonly<Record<string, Fate>>>> = {
  // A chat's path and head hold the turns its comparison or a tie placed there: never a held open turn.
  chat: { user: "none", id: "none", world: "none", revision: "none", source_chat: "none", source_message: "none", head: nodeIs("never"), path: turnIs("never"), created: "none", deleted: "none", heard: "none", heard_count: "none", compared: "none", seed: "none", started: "none", was_on: "none", engine: "none", kept: turnIs("never") },
  message_link: { user: "none", chat: "none", message: "none", source_chat: "none", source_message: "none" },
  session: { user: "none", id: "none", chat: "none", scene: "none", opened_by: turnIs("moved"), closed_by: turnIs("moved") },
  // The held turn's row stays as the record of a joined turn; no turn stands after it, and it joins none of its own.
  turn: {
    user: "none",
    id: turnIs("kept"),
    chat: "none",
    parent: turnIs("never"),
    node: nodeIs("kept"),
    depth: "none",
    kind: "none",
    imported: "none",
    generation: "none",
    message: "none",
    hash: "none",
    swipe_date: "none",
    status: "none",
    edited: "none",
    text: "none",
    intent: "none",
    story_time: "none",
    timings: "none",
    tokens_in: "none",
    tokens_out: "none",
    created: "none",
    joined: turnIs("never"),
  },
  path_node: { user: "none", key: nodeIs("kept"), prev: nodeIs("never"), turn: turnIs("kept"), depth: "none" },
  // A change written again after an import is placed before a tied turn (`placed`): never a held open one.
  change: { id: "none", user: "none", turn: turnIs("moved"), chat: "none", ord: "none", lane: "none", op: "none", value: "none", by: "none", standing: "none", precision: "none", source: "none", cite: "none", job: "none", applied: "none", reports: "none", told: "none", created: "none", handle: "none", placed: turnIs("never"), moment: "none", reality: "none" },
  snapshot: { user: "none", node: nodeIs("dropped"), kind: "none", fingerprint: "none", upto: "none", state: "none", created: "none" },
  // A snapshot's parts go with the last snapshot that names them; none names a turn.
  snapshot_part: { user: "none", hash: "none", body: "none", refs: "none" },
  fold_mark: { user: "none", chat: "none", mark: "none" },
  world_part: { user: "none", world: "none", file: "none", bytes: "none", sha256: "none", version: "none", created: "none", edited: "none", summary: "none" },
  // A job's record keeps the turn that started it as RPH's record names it (`value`'s scope): the join leaves the record as it was.
  job: { user: "none", id: "none", started: "none", chat: "none", turn: "none", state: "none", value: "none", ended: "none" },
  reply_reason: { user: "none", chat: "none", message: "none", why: "none" },
  // A node's stored reads (the Journal's notes, a reply's line) go in the write that makes its state another, as its snapshots do.
  turn_read: { user: "none", node: nodeIs("dropped"), kind: "none", fingerprint: "none", key: "none", value: "none" },
  // A held open turn is never a projected head. Its changes join the extended head's rows.
  store_proj_mark: { user: "none", chat: "none", node: nodeIs("never"), reality: "none", fingerprint: "none", fold_mark: "none", source_mark: "none", scene: "none", clock: "none", revision: "none", context: "none", tree: "none", missed: "none", span: "none", story_meta: "none", native_turn: "none", other_refs: "none", entity_count: "none", relation_count: "none", cast_count: "none", story_count: "none", due_count: "none", updated_at: "none" },
  store_proj_entity: { user: "none", chat: "none", node: nodeIs("never"), reality: "none", id: "none", kind: "none", name: "none", holder: "none", place: "none", standing: "none", summary: "none", search_text: "none", category: "none", name_rank: "none", ord: "none", level: "none", provenance: "none", doc_json: "none" },
  store_proj_relation: { user: "none", chat: "none", node: nodeIs("never"), reality: "none", id: "none", kind: "none", from_id: "none", to_id: "none", label: "none", doc_json: "none" },
  store_proj_cast: { user: "none", chat: "none", node: nodeIs("never"), reality: "none", character_id: "none", name: "none", person_id: "none", standing: "none", location: "none", doc_json: "none" },
  store_proj_story: { user: "none", chat: "none", node: nodeIs("never"), reality: "none", item_id: "none", kind: "none", scene_id: "none", status: "none", ord: "none", desk_ord: "none", desk: "none", doc_json: "none" },
  store_proj_due: { user: "none", chat: "none", node: nodeIs("never"), reality: "none", due_id: "none", kind: "none", at_time: "none", label: "none", entity_id: "none", phase: "none", doc_json: "none" },
  store_proj_turn: { user: "none", chat: "none", ord: "none", turn: turnIs("never"), reply: "none", message: "none", n: "none" },
  store_search_word: { user: "none", chat: "none", reality: "none", word: "none", entity: "none", score: "none", name_rank: "none", matched: "none" },
  // Named trials opened on the held turn move with it onto the extended turn.
  trial: { id: "none", user: "none", turn: turnIs("moved"), chat: "none", name: "none", owner: "none", who: "none", status: "none", seed: "none", base_upto: "none", open_state: "none", base_state: "none", at_clock: "none", at_label: "none", beat: "none", purpose: "none", is_table: "none", calls: "none", changes: "none", draws: "none", kept_until: "none", created: "none", updated: "none" },
};

type Row = Record<string, unknown> & { _row: number };

test("every store column that names a turn is one the join handles", async () => {
  let clock = 0;
  const { store, s, revision } = await testStore({ now: () => ++clock });
  const db = store.db;
  await s.createChat({ id: "c", revision });
  await play(s, "c", "m1", "Wren comes in from the rain.", 1, engine(tick(10)));
  const into = await play(s, "c", "m2", "Bram lends her a lantern.", 2, engine(make("lantern", "Lantern", POV)));
  const held = await s.beginTurn({ chat: "c", kind: "continue", on: into.node });
  // Everything the store keeps by a held turn: its changes and a job's, a session it opened, one it closed, a state stored on it.
  await s.addChanges(held.id, engine(goTo(POV, "cellar")));
  await s.addChanges(held.id, engine(tick(5)).map((c) => ({ ...c, job: "j-cellar" })));
  await s.openSession({ chat: "c", scene: "the cellar", turn: held.id });
  await s.closeSession((await s.openSession({ chat: "c", scene: "the inn", turn: into.id })).id, held.id);
  await s.setBase(held.id, (await s.stateAt(held.id)).state.world);
  // A read kept of the held turn's node, as a reader stores one (`turn_read`), after the writes above, each of which lets it go.
  await db.run('INSERT INTO turn_read ("user", node, kind, fingerprint, key, value) VALUES (?, ?, \'notes\', ?, \'k\', \'[]\')', [USER, held.node, store.fingerprint]);
  // A trial opened on the held turn moves to the extended turn on join.
  const heldState = (await s.stateAt(held.id)).state;
  await s.trials.open({ turn: held.id, chat: "c", name: "span", owner: "gm", who: "gm", seed: "seed-1", baseUpto: 0, openState: heldState, baseState: heldState, atClock: null, atLabel: null, beat: null, purpose: "span", isTable: false, now: 1 });

  // The store's tables, as the database holds them, are the ones this test knows, column for column.
  const tables = (await db.all<{ name: string }>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name = ANY(ARRAY(SELECT jsonb_array_elements_text(($1::text)::jsonb))) ORDER BY table_name",
    [JSON.stringify(STORE_TABLES)],
  )).map((r) => r.name);
  expect(tables).toEqual([...STORE_TABLES].sort());
  expect(Object.keys(FATES).sort()).toEqual(tables);
  for (const table of tables) {
    const columns = (await db.all<{ name: string }>(
      "SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ?",
      [table],
    )).map((c) => c.name);
    expect([table, columns.sort()]).toEqual([table, Object.keys(FATES[table] ?? {}).sort()]);
  }

  const pkCols = new Map<string, string[]>();
  for (const t of tables) {
    const pks = (await db.all<{ name: string }>(
      `SELECT a.attname AS name
       FROM pg_index i
       JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
       WHERE i.indrelid = $1::regclass AND i.indisprimary
       ORDER BY array_position(i.indkey, a.attnum)`,
      [t],
    )).map((r) => r.name);
    pkCols.set(t, pks);
  }
  const read = async (): Promise<Record<string, Row[]>> => {
    const out: Record<string, Row[]> = {};
    for (const t of tables) {
      const pks = pkCols.get(t) ?? [];
      const orderBy = pks.length > 0 ? ` ORDER BY ${pks.map((c) => `"${c}"`).join(", ")}` : "";
      const rows = await db.all<Record<string, unknown>>(`SELECT * FROM ${t} WHERE "user" = ?${orderBy}`, [USER]);
      out[t] = rows.map((r, i) => ({
        ...r,
        _row: typeof r.id === "number" ? r.id : i,
      }));
    }
    return out;
  };
  const before = await read();
  await s.joinTurn(held.id, into.id);
  const after = await read();

  /** The rows whose column names `id`: a chat's path holds it among the entries it keeps as text. */
  const naming = (rows: readonly Row[], column: string, id: string): number[] => rows.filter((r) => (column === "path" ? String(r.path).includes(id) : r[column] === id)).map((r) => r._row);
  for (const table of tables) {
    for (const [column, fate] of Object.entries(FATES[table] ?? {})) {
      if (fate === "none") continue;
      const id = fate.names === "turn" ? held.id : held.node;
      const was = naming(before[table] ?? [], column, id);
      const now = naming(after[table] ?? [], column, id);
      const where = `${table}.${column}`;
      if (fate.does === "never") expect([where, was, now]).toEqual([where, [], []]);
      else if (fate.does === "kept") {
        expect([where, was.length > 0]).toEqual([where, true]);
        expect([where, now]).toEqual([where, was]);
      } else if (fate.does === "dropped") {
        expect([where, was.length > 0, now]).toEqual([where, true, []]);
      } else {
        // Moved: each row that named the held turn names the extended turn now.
        expect([where, was.length > 0, now]).toEqual([where, true, []]);
        const to = fate.names === "turn" ? into.id : into.node;
        expect([where, (after[table] ?? []).filter((r) => was.includes(r._row)).map((r) => r[column])]).toEqual([where, was.map(() => to)]);
      }
    }
  }
});
