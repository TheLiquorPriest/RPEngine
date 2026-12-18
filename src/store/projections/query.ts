// 4.1.1 §4. Narrow the head and page in SQLite before decoding domain records.
import { scoreThing, ordered, wordsOf, type Found, type Thing } from "../search";
import { Backfill } from "./backfill";
import { scoped, scopeOf } from "./maintain";
import type {
  BoardWorldSummary, CastFilter, CastRow, DueFilter, DueRow, EntityFilter, EntityRow,
  Page, ProjectionOptions, RelationFilter, RelationRow, Scope, SearchFilter, StoryFilter, StoryRow, StoryMeta, StoryPosition
} from "./types";

type Bind = number | string;
type Filter = [string, Bind | undefined];
const size = (n?: number) => n === Infinity ? Number.MAX_SAFE_INTEGER : Math.max(0, Math.floor(n ?? 50));
const bare = (ref: string) => ref.slice(ref.indexOf(":") + 1);
const refs = (id: string) => /^(entity|quest|place):/.test(id) ? [id] : ["entity:" + id, "place:" + id, "quest:" + id];
type Raw = { id: string; kind: string; name: string; holder: string | null; place: string | null; standing: string | null; summary: string; doc_json: string };
const entity = (r: Raw): EntityRow => ({
  id: bare(r.id), ref: r.id, kind: r.kind, name: r.name, holder: r.holder, place: r.place,
  standing: r.standing, summary: r.summary, doc: JSON.parse(r.doc_json)
});

function where(filters: Filter[]) {
  const values: Bind[] = [];
  let sql = "";
  for (const [test, arg] of filters) if (arg !== undefined) {
    sql += " AND " + test;
    values.push(arg);
  }
  return { sql, values };
}

function filters(o: EntityFilter, prefix = ""): Filter[] {
  const kind = ["thing", "person", "group"].includes(o.kind ?? "") ? "category" : "kind";
  return [[prefix + "id GLOB ?", o.entitiesOnly ? "entity:*" : undefined], [prefix + kind + "=?", o.kind], [prefix + "place=?", o.place], [prefix + "holder=?", o.holder], [prefix + "standing=?", o.standing],
  [prefix + "id IN (SELECT value FROM json_each(?))", o.ids && JSON.stringify(o.ids.flatMap(refs))]];
}

export class Queries extends Backfill {
  protected scope(user: string, chat: string, o: ProjectionOptions) {
    return scopeOf(this.ensureProjected(user, chat, o.node, o.reality));
  }

  private rows<T>(table: string, scope: Scope, o: Page, tests: Filter[], order = "", columns = "*") {
    const { sql, values } = where(tests);
    return this.store.db.query<T, Bind[]>(`SELECT ${columns} FROM store_proj_${table} WHERE ${scoped}${sql}
      ${order ? "ORDER BY " + order : ""} LIMIT ? OFFSET ?`).all(...scope, ...values, size(o.limit), size(o.offset ?? 0));
  }

  private position(scope: Scope, ref: string) {
    const raw = this.store.db.query<{ level: string | null }, string[]>(
      "SELECT level FROM store_proj_entity WHERE " + scoped + " AND id=?").get(...scope, ref)?.level;
    return raw ? JSON.parse(raw) as { walk: number; end: number; placeOrder?: number } : null;
  }

  places(user: string, chat: string, o: Page & { after?: string | undefined }) {
    const scope = this.scope(user, chat, o);
    const start = o.after === undefined ? -1 : this.position(scope, "place:" + o.after)?.placeOrder;
    if (start === undefined) return;
    const pos = "json_extract(level,'$.placeOrder')";
    return this.rows<{ id: string }>("entity", scope, o, [[pos + " IS NOT NULL AND " + pos + ">?", start]], pos, "id")
      .map(row => bare(row.id));
  }

  levels(user: string, chat: string, sort: string, o: import("./types").Browse) {
    const scope = this.scope(user, chat, o);
    const pos = "json_extract(level,'$.walk')";
    const tests: Filter[] = [["json_extract(level,'$.sort')=?", sort],
      ["json_extract(level,'$.gone')=?", o.gone === "also" ? undefined : +(o.gone === "only")],
      ["json_extract(level,'$.parent')=?", o.holder ?? undefined], ["json_extract(level,'$.tier')=?", o.tier]];
    if (o.here === null) return { items: [], total: 0, more: false };
    for (const ref of [o.at, o.here]) {
      if (!ref || ref === "world") continue;
      if (ref === "elsewhere" || ref === "groups") {
        // The two synthetic branches are stored with the root.
        const tree = this.store.db.query<{ tree: string }, Scope>("SELECT tree FROM store_proj_mark WHERE " + scoped).get(...scope)!;
        const branch = JSON.parse(tree.tree).roots.find((n: { ref: string }) => n.ref === ref);
        const first = branch?.children[0], last = branch?.children.at(-1);
        if (!first || !last) return { items: [], total: 0, more: false };
        tests.push([pos + ">=?", this.position(scope, first)!.walk], [pos + "<?", this.position(scope, last)!.end]);
      } else {
        const parent = this.position(scope, ref);
        if (!parent) return { items: [], total: 0, more: false };
        tests.push([pos + ">?", parent.walk], [pos + "<?", parent.end]);
      }
    }
    const { sql, values } = where(tests);
    const from = " FROM store_proj_entity WHERE " + scoped + sql;
    const total = this.store.db.query<{ n: number }, Bind[]>("SELECT count(*) n" + from).get(...scope, ...values)!.n;
    if (o.after !== undefined) {
      const cursor = this.store.db.query<{ n: number }, Bind[]>("SELECT " + pos + " n" + from + " AND id=?")
        .get(...scope, ...values, o.after);
      if (cursor) tests.push([pos + ">?", cursor.n]);
    }
    const limit = o.limit ?? Infinity;
    const items = this.rows<{ level: string }>("entity", scope, { limit: limit + 1 }, tests, pos, "level")
      .map(r => JSON.parse(r.level) as import("../view").LevelListed & {
        browse: { place: string | null; placeName: string | null; whereName: string | null; away: string | null; tier: string | null };
      });
    return { items: items.slice(0, limit), more: items.length > limit, total };
  }

  queryEntities(user: string, chat: string, o: EntityFilter = {}) {
    return this.rows<Raw>("entity", this.scope(user, chat, o), o, filters(o), o.entitiesOnly ? "ord" : "", "id,kind,name,holder,place,standing,summary,doc_json").map(entity);
  }

  getEntity(user: string, chat: string, id: string, o: ProjectionOptions = {}) {
    if (/^(entity|quest|place):/.test(id)) {
      const row = this.store.db.query<Raw, string[]>("SELECT id,kind,name,holder,place,standing,summary,doc_json FROM store_proj_entity WHERE " + scoped + " AND id=?")
        .get(...this.scope(user, chat, o), id);
      return row ? entity(row) : null;
    }
    const matches = this.queryEntities(user, chat, { ...o, ids: [id] });
    return matches.find(e => e.ref === "entity:" + id) ?? matches[0] ?? null;
  }

  // One posting per word and ref. A single term is already ranked in the index.
  // Several words use the same whole-name/alias scoring as an unindexed fold.
  searchEntities(user: string, chat: string, o: SearchFilter, count?: (n: number) => void): Found[] {
    const scope = this.scope(user, chat, o);
    const terms = wordsOf(o.query);
    if (!terms.length) return [];
    const { sql, values } = where(filters(o, "e."));
    const from = ` FROM store_search_word w CROSS JOIN store_proj_entity e ON e.user=w.user AND e.chat=w.chat AND e.reality=w.reality AND e.id=w.entity
      WHERE w.user=? AND w.chat=? AND w.reality=? AND w.word=? AND e.node=?${o.omitQuests ? " AND e.category<>'quest'" : ""}${sql}`;
    const args = (term: string) => [user, chat, scope[3], term, scope[2], ...values];
    const limit = size(o.limit), offset = size(o.offset ?? 0);
    if (terms.length === 1) {
      const bind = args(terms[0]!);
      if (count) count(this.store.db.query<{ n: number }, Bind[]>("SELECT count(*) n" + from).get(...bind)!.n);
      const rows = this.store.db.query<{ search_text: string; score: number; matched: string }, Bind[]>(
        "SELECT e.search_text,w.score,w.matched" + from + " ORDER BY w.score DESC,w.name_rank LIMIT ? OFFSET ?").all(...bind, limit, offset);
      return ordered(rows.map(({ search_text, score, matched }) => {
        const { ref, name, what, where } = JSON.parse(search_text) as Thing;
        return { ref, name, what, ...(where && { where }), score, matched };
      }), limit);
    }
    const all = new Map<string, Found>();
    const query = this.store.db.query<{ id: string; search_text: string }, Bind[]>("SELECT e.id,e.search_text" + from);
    for (const word of new Set(terms)) for (const r of query.iterate(...args(word))) {
      if (all.has(r.id)) continue;
      const hit = scoreThing(JSON.parse(r.search_text), terms, terms.join(" "));
      if (hit) all.set(r.id, hit);
    }
    count?.(all.size);
    return ordered([...all.values()], offset + limit).slice(offset);
  }

  listRelations(user: string, chat: string, o: RelationFilter = {}) {
    const scope = this.scope(user, chat, o);
    const id = o.entityId?.replace(/^entity:/, "");
    const { sql, values } = where([["kind=?", o.kind]]);
    const base = "SELECT rowid,id,kind,from_id,to_id,label,doc_json FROM store_proj_relation WHERE " + scoped + sql;
    const args = [...scope, ...values];
    const query = id === undefined ? base : base + " AND from_id=? UNION ALL " + base + " AND to_id=? AND from_id<>?";
    const bind = id === undefined ? args : [...args, id, ...args, id, id];
    return this.store.db.query<{ id: string; kind: string; from_id: string; to_id: string; label: string; doc_json: string }, Bind[]>(
      query + " LIMIT ? OFFSET ?").all(...bind, size(o.limit), size(o.offset ?? 0)).map((r): RelationRow =>
        ({ id: r.id, kind: r.kind, from: r.from_id, to: r.to_id, label: r.label, doc: JSON.parse(r.doc_json) }));
  }

  displayedFrom(user: string, chat: string, from: string) {
    if (!this.isCurrent(user, chat)) return;
    return this.store.db.query<{ turn: string; n: number }, [string, string, string]>(
      `SELECT turn,n FROM store_proj_turn WHERE user=?1 AND chat=?2
       AND n>=(SELECT n FROM store_proj_turn WHERE user=?1 AND chat=?2 AND turn=?3 AND n IS NOT NULL)
       ORDER BY n`).all(user, chat, from);
  }

  placements(user: string, chat: string, rebased: string[], missed: string[]) {
    if (!this.isCurrent(user, chat)) return;
    const db = this.store.db;
    const first = db.query<{ turn: string; n: number }, [string, string, string]>(
      `SELECT turn,n FROM store_proj_turn WHERE user=?1 AND chat=?2 AND n=(
         SELECT min(n)-1 FROM store_proj_turn WHERE user=?1 AND chat=?2 AND turn IN (SELECT value FROM json_each(?3)))`)
      .get(user, chat, JSON.stringify(rebased));
    const rows = db.query<{ turn: string; n: number }, [string, string, string]>(
      `SELECT turn,n FROM store_proj_turn WHERE user=? AND chat=? AND turn IN (SELECT value FROM json_each(?)) AND n IS NOT NULL`)
      .all(user, chat, JSON.stringify(missed));
    const numbers = new Map(rows.map(row => [row.turn, row.n]));
    const next = db.query<{ n: number }, [string, string]>(
      "SELECT coalesce(max(n),0)+1 n FROM store_proj_turn WHERE user=? AND chat=? AND n IS NOT NULL").get(user, chat)!.n;
    return { reply: first, number: (turn: string) => numbers.get(turn) ?? next };
  }

  clocks(user: string, chat: string, count: number) {
    if (!this.isCurrent(user, chat)) return;
    return this.store.db.query<{ message: string; minutes: number | null }, [string, string, number]>(
      `SELECT p.message, t.story_time minutes FROM store_proj_turn p
       LEFT JOIN turn t ON t.user=p.user AND t.id=p.turn
       WHERE p.user=? AND p.chat=? AND p.n IS NOT NULL AND p.message IS NOT NULL ORDER BY p.n DESC LIMIT ?`)
      .all(user, chat, size(count)).reverse();
  }

  recent(user: string, chat: string, count: number) {
    this.ensureProjected(user, chat);
    return this.store.db.query<{ turn: string; at: number }, [string, string, number]>(
      "SELECT turn,reply AS at FROM store_proj_turn WHERE user=? AND chat=? ORDER BY ord DESC LIMIT ?")
      .all(user, chat, count).reverse();
  }

  listCast(user: string, chat: string, o: CastFilter & { characterId?: string } = {}) {
    return this.rows<{ character_id: string; name: string; person_id: string | null; standing: string | null; location: string | null; doc_json: string }>(
      "cast", this.scope(user, chat, o), o, [["name=? COLLATE NOCASE", o.name], ["character_id=?", o.characterId],
        ["character_id IN (SELECT value FROM json_each(?))", o.ids && JSON.stringify(o.ids)]], "name COLLATE NOCASE")
      .map((r): CastRow => ({ characterId: r.character_id, name: r.name, personId: r.person_id, standing: r.standing, location: r.location, doc: JSON.parse(r.doc_json) }));
  }

  getCastMember(user: string, chat: string, characterId: string, o: ProjectionOptions = {}) {
    return this.listCast(user, chat, { ...o, characterId, limit: 1 })[0] ?? null;
  }

  storyDesk(user: string, chat: string) {
    const mark = this.mark(user, chat);
    if (!mark || !mark.story_count) return;
    const scope = scopeOf(mark);
    const raw = this.store.db.query<{ story_meta: string | null }, Scope>(
      "SELECT story_meta FROM store_proj_mark WHERE " + scoped).get(...scope)?.story_meta;
    if (!raw) return;
    const meta: StoryMeta = JSON.parse(raw);
    const page = (kind: string, limit: number, offset: number) => {
      const rows = this.rows<{ doc_json: string; desk: string }>("story", scope, { limit, offset },
        [["kind=?", kind]], kind === "premise" ? "desk_ord" : "desk_ord DESC", "doc_json,desk");
      return rows.reverse().map(row => ({ doc: JSON.parse(row.doc_json) as StoryRow["doc"], at: JSON.parse(row.desk) as StoryPosition }));
    };
    const timeline = (after: string | undefined, limit: number) => {
      const kinds = "kind IN ('chapter','scene','beat')";
      const start = after === undefined ? -1 : this.store.db.query<{ n: number }, string[]>(
        "SELECT desk_ord n FROM store_proj_story WHERE " + scoped + " AND " + kinds + " AND item_id=?").get(...scope, after)?.n;
      if (start === undefined) return;
      return this.rows<{ doc_json: string; desk: string }>("story", scope, { limit: limit + 1 },
        [[kinds + " AND desk_ord>?", start]], "desk_ord", "doc_json,desk")
        .map(r => ({ doc: JSON.parse(r.doc_json) as StoryRow["doc"], at: JSON.parse(r.desk) as StoryPosition }));
    };
    return { ...meta, page, timeline };
  }

  listStory(user: string, chat: string, o: StoryFilter = {}) {
    return this.rows<{ item_id: string; kind: string; scene_id: string | null; status: string; ord: number; doc_json: string }>(
      "story", this.scope(user, chat, o), o, [["kind=?", o.kind], ["status=?", o.status], ["scene_id=?", o.sceneId]], "ord")
      .map((r): StoryRow => ({ itemId: r.item_id, kind: r.kind, sceneId: r.scene_id, status: r.status, ord: r.ord, doc: JSON.parse(r.doc_json) }));
  }

  listDue(user: string, chat: string, o: DueFilter = {}) {
    return this.rows<{ due_id: string; doc_json: string }>("due", this.scope(user, chat, o), o,
      [[o.phase ? "phase=?" : "phase<>?", o.phase ?? "elapsed"], ["at_time>?", o.after], ["at_time<=?", o.before]], o.phase ? "CAST(substr(due_id,5) AS INTEGER)" : "at_time")
      .map((r): DueRow & { timed?: import("./types").Timed } => {
        const d = JSON.parse(r.doc_json);
        return { dueId: r.due_id, ...(o.phase ? { timed: d.entry ? d : { entry: d, refs: [] } } : {}), ...(d.entry ?? d) };
      });
  }

  boardSummary(user: string, chat: string, o: Page = {}): BoardWorldSummary {
    return this.store.db.transaction(() => {
      const mark = this.ensureProjected(user, chat, o.node, o.reality);
      if (o.limit === 0) return { ...mark, entities: [], cast: [], story: [], due: [] };
      const page = { ...o, limit: o.limit ?? 5 };
      return {
        ...mark, entities: this.queryEntities(user, chat, page), cast: this.listCast(user, chat, page),
        story: this.listStory(user, chat, page), due: this.listDue(user, chat, page)
      };
    })();
  }
}
