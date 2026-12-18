// 4.1.1 §4. Publish under the store's own savepoint. Keep one active node per
// chat. A head change moves the index keys, never copies a world's rows per turn.
import type { Database } from "bun:sqlite";
import { barred, FoldAway } from "../away";
import type { Store } from "../store";
import { StoreInputError } from "../types";
import { elapsed, extract, type Member } from "./extract";
import type { ProjectionData, ProjectionMark, Scope, StoryPosition, StoryMeta } from "./types";

export const scoped = "user=? AND chat=? AND node=? AND reality=?";
const tables = ["entity", "relation", "cast", "story", "due", "mark"];
export interface Head { node: string; mark: string; revision: string | null; turn: string | null }
export function headOf(db: Database, user: string, chat: string) {
  return db.query<Head, [string, string]>(`SELECT coalesce(c.head,'~') node, coalesce(m.mark,'') mark, c.revision, n.turn
    FROM chat c LEFT JOIN fold_mark m ON m.user=c.user AND m.chat=c.id
    LEFT JOIN path_node n ON n.user=c.user AND n.key=c.head
    WHERE c.user=? AND c.id=? AND c.deleted IS NULL`).get(user, chat);
}

// The source is a UUID. Keep it verbatim as well as the safely representable integer stamp.
const stamp = (mark: string) => Number(BigInt(Bun.hash(mark)) & 0x1fffffffffffffn);
export const scopeOf = (m: ProjectionMark): Scope => [m.user, m.chat, m.node, m.reality];
export function current(store: Store, user: string, chat: string, head: Head, reality?: string | null) {
  const scene = reality == null;
  return store.db.query<ProjectionMark, (string | number)[]>(`SELECT user,chat,node,reality,scene,revision,clock,
    fingerprint,fold_mark,source_mark,updated_at,entity_count,relation_count,cast_count,story_count,due_count
    FROM store_proj_mark WHERE user=? AND chat=? AND node=? AND ${scene ? "scene" : "reality"}=?
    AND fingerprint=? AND source_mark=? AND fold_mark=?`).get(user, chat, head.node, reality ?? 1, store.fingerprint, head.mark, stamp(head.mark));
}

export function clear(db: Database, user: string, chat: string) {
  for (const table of tables) db.query(`DELETE FROM store_proj_${table} WHERE user=? AND chat=?`).run(user, chat);
}

function members(db: Database, user: string, chat: string) {
  if (!db.query("SELECT 1 FROM sqlite_master WHERE type='table' AND name='character'").get()) return [];
  return db.query<Member, [string, string]>(`WITH RECURSIVE line(id) AS (
    SELECT ?2 UNION SELECT c.source_chat FROM chat c JOIN line l ON c.id=l.id WHERE c.user=?1 AND c.source_chat IS NOT NULL)
    SELECT id,name,person FROM character WHERE user=?1 AND chat IN line ORDER BY n`).all(user, chat);
}

export function prepare(store: Store, user: string, chat: string) {
  const head = headOf(store.db, user, chat);
  if (!head) throw new StoreInputError(`no chat ${chat}`);
  const reader = store.user(user);
  const folded = reader.headState(chat);
  const data = extract(store, folded, members(store.db, user, chat));
  const story = folded.state.areas?.story;
  const desk = store.env.areas?.get("story")?.reads?.desk;
  if (story && desk && data[0]?.story.length) {
    const { rows, scene, chapter } = desk(story, {
      chat, messages: reader.path(chat), line: reader.line(chat),
    } as unknown as import("../../shared/json").JsonObject) as unknown as Omit<StoryMeta, "counts"> & { rows: Record<string, StoryPosition> };
    const counts: Record<string, number> = Object.create(null);
    for (const item of data[0].story) counts[item.kind] = (counts[item.kind] ?? 0) + 1;
    for (const d of data) d.layout = { rows, meta: { scene, chapter, counts } };
  }
  if (head.turn && reader.turn(head.turn)?.node === head.node && reader.stateAt(head.turn).state === folded.state) {
    for (const d of data) d.nativeTurn = head.turn;
    try {
      elapsed(store, head.turn, reader.startOf(head.turn).state, folded.state, data.find(d => d.scene)!);
    } catch (error) {
      if (!(error instanceof FoldAway)) throw error;
    }
  }
  return { head, data, fingerprint: store.fingerprint };
}

type Values = (string | number | null)[];
// Compare the exact indexed payload. Unchanged records keep their rowids, postings and indexes.
// A replacement is explicit so the search delete trigger also runs with recursive_triggers off.
function sync(db: Database, scope: Scope, table: string, columns: string, rows: Values[], changed?: (i: number) => void) {
  const names = columns.split(",");
  const key = names[0]!;
  const insert = db.query(`INSERT INTO store_proj_${table} VALUES (?,?,?,?,${names.map(() => "?")})`);
  const old = db.query<{ rowid: number; id: string }, Scope>(`SELECT rowid,${key} id FROM store_proj_${table} WHERE ${scoped}`).all(...scope);
  const held = new Map(old.map(r => [r.id, r.rowid]));
  const same = db.query(`SELECT 1 FROM store_proj_${table} WHERE rowid=? AND ${names.map(c => c + " IS ?").join(" AND ")}`);
  const drop = db.query(`DELETE FROM store_proj_${table} WHERE rowid=?`);
  rows.forEach((row, i) => {
    const id = row[0] as string;
    const prior = held.get(id);
    if (prior !== undefined) {
      held.delete(id);
      if (same.get(prior, ...row)) return;
      drop.run(prior);
    }
    insert.run(...scope, ...row);
    changed?.(i);
  });
  for (const row of held.values()) drop.run(row);
}

function publish(store: Store, head: Head, scope: Scope, d: ProjectionData) {
  const { db } = store;
  const [user, chat, , reality] = scope;
  // SQLite NOCASE and the engine's locale ordering differ at page boundaries.
  const byName = [...d.entities].sort((a, b) => a.name.localeCompare(b.name) || a.ref.localeCompare(b.ref));
  const rank = new Map(byName.map((e, i) => [e.ref, i]));
  const word = db.query("INSERT INTO store_search_word VALUES (?,?,?,?,?,?,?,?)");
  sync(db, scope, "entity", "id,kind,name,holder,place,standing,summary,search_text,category,name_rank,ord,level,provenance,doc_json",
    d.entities.map(e => [e.ref, e.kind, e.name, e.holder, e.place, e.standing, e.summary, JSON.stringify(e.search), e.category, rank.get(e.ref)!, e.ord, e.level, e.provenance ?? null, JSON.stringify(e.doc)]),
    i => {
      const e = d.entities[i]!;
      for (const [w, score, matched] of e.words) word.run(user, chat, reality, w, e.ref, score, rank.get(e.ref)!, matched);
    });
  sync(db, scope, "relation", "id,kind,from_id,to_id,label,doc_json",
    d.relations.map(r => [r.id, r.kind, r.from, r.to, r.label, JSON.stringify(r.doc)]));
  sync(db, scope, "cast", "character_id,name,person_id,standing,location,doc_json",
    d.cast.map(c => [c.characterId, c.name, c.personId, c.standing, c.location, JSON.stringify(c.doc)]));
  const byStart = (id: string) => d.layout?.rows[id]?.span?.from ?? Infinity;
  const ordered = [...d.story].sort((a, b) => byStart(a.itemId) - byStart(b.itemId) || a.ord - b.ord);
  sync(db, scope, "story", "item_id,kind,scene_id,status,ord,desk_ord,desk,doc_json",
    ordered.map((s, i) => [s.itemId, s.kind, s.sceneId, s.status, s.ord, i, d.layout ? JSON.stringify(d.layout.rows[s.itemId]) : null, JSON.stringify(s.doc)]));
  const timed: Values[] = [];
  for (const [phase, entries] of [["slot", d.slots], ["next", d.due], ["elapsed", d.elapsed]] as const) {
    entries.forEach((v, i) => {
      const e = "entry" in v ? v.entry : v;
      timed.push([phase + i, e.kind, e.at, typeof e.what === "string" ? e.what : e.kind, e.who?.[0] ?? null, phase, JSON.stringify(v)]);
    });
  }
  sync(db, scope, "due", "due_id,kind,at_time,label,entity_id,phase,doc_json", timed);
  db.query("INSERT OR REPLACE INTO store_proj_mark VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(...scope, store.fingerprint, stamp(head.mark), head.mark, +d.scene, d.clock, d.revision, d.context, d.tree, d.missed, d.span, d.layout ? JSON.stringify(d.layout.meta) : null, d.nativeTurn ?? null, d.otherRefs,
      d.entities.length, d.relations.length, d.cast.length, d.story.length, d.due.length + d.slots.length, Date.now());
}

export function install(store: Store, user: string, chat: string, result: ReturnType<typeof prepare>) {
  const { db } = store;
  const { head, data, fingerprint } = result;
  const now = headOf(db, user, chat);
  if (!now || head.node !== now.node || head.mark !== now.mark || head.revision !== now.revision || fingerprint !== store.fingerprint) return false;
  const ids = JSON.stringify(data.map(d => d.reality));
  for (const table of tables) {
    db.query(`DELETE FROM store_proj_${table} WHERE user=? AND chat=? AND reality NOT IN (SELECT value FROM json_each(?))`).run(user, chat, ids);
    db.query(`UPDATE store_proj_${table} SET node=? WHERE user=? AND chat=? AND node<>?`).run(head.node, user, chat, head.node);
  }
  for (const d of data) publish(store, head, [user, chat, head.node, d.reality], d);
  return true;
}

export function maintain(store: Store, user: string, chat: string, before?: ProjectionMark | null, nodes?: ReadonlySet<string>) {
  const head = headOf(store.db, user, chat);
  if (!head) return clear(store.db, user, chat);
  // Staging a turn elsewhere doesn't change this head. An empty set denotes an owner overlay.
  if (before && before.node === head.node && nodes?.size && !nodes.has(head.node)) {
    store.db.query("UPDATE store_proj_mark SET source_mark=?,fold_mark=?,updated_at=? WHERE user=? AND chat=?")
      .run(head.mark, stamp(head.mark), Date.now(), user, chat);
    return;
  }
  if (current(store, user, chat, head)) return;
  try {
    const rows = store.forProjection(() => barred(() => prepare(store, user, chat)));
    install(store, user, chat, rows);
  } catch (error) {
    // A worker cannot see an uncommitted write. Invalidate atomically and let
    // the worker prepare the committed state instead of replaying a long fold here.
    if (!(error instanceof FoldAway)) throw error;
    clear(store.db, user, chat);
    store.projections.schedule(user, chat);
  }
}
