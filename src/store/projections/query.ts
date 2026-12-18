// Indexed head projection queries on PostgreSQL (plan 4.1.1 §4, 4.1.1.3 W2).

import { pgTextArray } from "../pg-sql";
import { ordered, scoreThing, wordsOf, type Found, type Thing } from "../search";
import { Backfill } from "./backfill";
import { scoped, scopeOf } from "./maintain";
import type {
  BoardWorldSummary,
  Browse,
  CastFilter,
  CastRow,
  DueFilter,
  DueRow,
  EntityFilter,
  EntityRow,
  Page,
  ProjectionOptions,
  RelationFilter,
  RelationRow,
  Scope,
  SearchFilter,
  StoryFilter,
  StoryMeta,
  StoryPosition,
  StoryRow,
} from "./types";

type Bind = number | string;
type Filter = [string, Bind | undefined];

const size = (n?: number): number => (n === Infinity ? Number.MAX_SAFE_INTEGER : Math.max(0, Math.floor(n ?? 50)));
const bare = (ref: string): string => ref.slice(ref.indexOf(":") + 1);
const refs = (id: string): string[] => (/^(entity|quest|place):/.test(id) ? [id] : ["entity:" + id, "place:" + id, "quest:" + id]);

type Raw = {
  id: string;
  kind: string;
  name: string;
  holder: string | null;
  place: string | null;
  standing: string | null;
  summary: string;
  doc_json: string;
  [key: string]: unknown;
};

const entity = (r: Raw): EntityRow => ({
  id: bare(r.id),
  ref: r.id,
  kind: r.kind,
  name: r.name,
  holder: r.holder,
  place: r.place,
  standing: r.standing,
  summary: r.summary,
  doc: JSON.parse(r.doc_json),
});

function where(filters: Filter[]): { sql: string; values: Bind[] } {
  const values: Bind[] = [];
  let sql = "";
  for (const [test, arg] of filters) {
    if (arg !== undefined) {
      sql += " AND " + test;
      values.push(arg);
    }
  }
  return { sql, values };
}

function entityFilters(o: EntityFilter, prefix = ""): Filter[] {
  const kind = ["thing", "person", "group"].includes(o.kind ?? "") ? "category" : "kind";
  return [
    [prefix + "id LIKE ?", o.entitiesOnly ? "entity:%" : undefined],
    [prefix + kind + " = ?", o.kind],
    [prefix + "place = ?", o.place],
    [prefix + "holder = ?", o.holder],
    [prefix + "standing = ?", o.standing],
    [prefix + `id = ANY(${pgTextArray("?")})`, o.ids && JSON.stringify(o.ids.flatMap(refs))],
  ];
}

export class Queries extends Backfill {
  protected async scope(user: string, chat: string, o: ProjectionOptions): Promise<Scope> {
    return scopeOf(await this.ensureProjected(user, chat, o.node, o.reality));
  }

  private async rows<T extends Record<string, unknown>>(
    table: string,
    scope: Scope,
    o: Page,
    tests: Filter[],
    order = "",
    columns = "*",
  ): Promise<T[]> {
    const { sql, values } = where(tests);
    return await this.store.db.all<T>(
      `SELECT ${columns} FROM store_proj_${table} WHERE ${scoped}${sql} ${order ? "ORDER BY " + order : ""} LIMIT ? OFFSET ?`,
      [...scope, ...values, size(o.limit), size(o.offset ?? 0)],
    );
  }

  private async position(scope: Scope, ref: string): Promise<{ walk: number; end: number; placeOrder?: number } | null> {
    const row = await this.store.db.get<{ level: string | null }>(
      `SELECT level FROM store_proj_entity WHERE ${scoped} AND id = ?`,
      [...scope, ref],
    );
    return row?.level ? (JSON.parse(row.level) as { walk: number; end: number; placeOrder?: number }) : null;
  }

  async places(user: string, chat: string, o: Page & { after?: string | undefined }): Promise<string[] | undefined> {
    const scope = await this.scope(user, chat, o);
    const start = o.after === undefined ? -1 : (await this.position(scope, "place:" + o.after))?.placeOrder;
    if (start === undefined) return;
    const pos = "(rpe_json_text(level, 'placeOrder'))::bigint";
    const rows = await this.rows<{ id: string }>(
      "entity",
      scope,
      o,
      [[`rpe_json_text(level, 'placeOrder') IS NOT NULL AND ${pos} > ?`, start]],
      pos,
      "id",
    );
    return rows.map((row) => bare(row.id));
  }

  async levels(user: string, chat: string, sort: string, o: Browse) {
    const scope = await this.scope(user, chat, o);
    const pos = "(rpe_json_text(level, 'walk'))::bigint";
    const tests: Filter[] = [
      ["rpe_json_text(level, 'sort') = ?", sort],
      ["rpe_json_text(level, 'gone') = ?", o.gone === "also" ? undefined : o.gone === "only" ? "true" : "false"],
      ["rpe_json_text(level, 'parent') = ?", o.holder ?? undefined],
      ["rpe_json_text(level, 'tier') = ?", o.tier],
    ];
    if (o.here === null) return { items: [], total: 0, more: false };
    for (const ref of [o.at, o.here]) {
      if (!ref || ref === "world") continue;
      if (ref === "elsewhere" || ref === "groups") {
        const tree = await this.store.db.get<{ tree: string }>(`SELECT tree FROM store_proj_mark WHERE ${scoped}`, scope);
        if (!tree) return { items: [], total: 0, more: false };
        const branch = JSON.parse(tree.tree).roots.find((n: { ref: string }) => n.ref === ref);
        const first = branch?.children[0];
        const last = branch?.children.at(-1);
        if (!first || !last) return { items: [], total: 0, more: false };
        const firstPos = await this.position(scope, first);
        const lastPos = await this.position(scope, last);
        if (!firstPos || !lastPos) return { items: [], total: 0, more: false };
        tests.push([pos + " >= ?", firstPos.walk], [pos + " < ?", lastPos.end]);
      } else {
        const parent = await this.position(scope, ref);
        if (!parent) return { items: [], total: 0, more: false };
        tests.push([pos + " > ?", parent.walk], [pos + " < ?", parent.end]);
      }
    }
    const { sql, values } = where(tests);
    const from = ` FROM store_proj_entity WHERE ${scoped}${sql}`;
    const total = (await this.store.db.get<{ n: number }>("SELECT count(*) AS n" + from, [...scope, ...values]))?.n ?? 0;
    if (o.after !== undefined) {
      const cursor = await this.store.db.get<{ n: number }>("SELECT " + pos + " AS n" + from + " AND id = ?", [...scope, ...values, o.after]);
      if (cursor) tests.push([pos + " > ?", cursor.n]);
    }
    const limit = o.limit ?? Infinity;
    const rawItems = await this.rows<{ level: string }>("entity", scope, { limit: limit + 1 }, tests, pos, "level");
    const items = rawItems.map(
      (r) =>
        JSON.parse(r.level) as import("../view").LevelListed & {
          browse: { place: string | null; placeName: string | null; whereName: string | null; away: string | null; tier: string | null };
        },
    );
    return { items: items.slice(0, limit), more: items.length > limit, total };
  }

  async queryEntities(user: string, chat: string, o: EntityFilter = {}): Promise<EntityRow[]> {
    const scope = await this.scope(user, chat, o);
    const rows = await this.rows<Raw>(
      "entity",
      scope,
      o,
      entityFilters(o),
      o.entitiesOnly ? "ord" : "",
      "id,kind,name,holder,place,standing,summary,doc_json",
    );
    return rows.map(entity);
  }

  async getEntity(user: string, chat: string, id: string, o: ProjectionOptions = {}): Promise<EntityRow | null> {
    if (/^(entity|quest|place):/.test(id)) {
      const scope = await this.scope(user, chat, o);
      const row = await this.store.db.get<Raw>(
        `SELECT id,kind,name,holder,place,standing,summary,doc_json FROM store_proj_entity WHERE ${scoped} AND id = ?`,
        [...scope, id],
      );
      return row ? entity(row) : null;
    }
    const matches = await this.queryEntities(user, chat, { ...o, ids: [id] });
    return matches.find((e) => e.ref === "entity:" + id) ?? matches[0] ?? null;
  }

  async searchEntities(user: string, chat: string, o: SearchFilter, count?: (n: number) => void): Promise<Found[]> {
    const scope = await this.scope(user, chat, o);
    const terms = wordsOf(o.query);
    if (!terms.length) return [];
    const { sql, values } = where(entityFilters(o, "e."));
    const from = ` FROM store_search_word w
      JOIN store_proj_entity e ON e."user" = w."user" AND e.chat = w.chat AND e.reality = w.reality AND e.id = w.entity
      WHERE w."user" = ? AND w.chat = ? AND w.reality = ? AND w.word = ? AND e.node = ?${o.omitQuests ? " AND e.category <> 'quest'" : ""}${sql}`;
    const args = (term: string): Bind[] => [user, chat, scope[3], term, scope[2], ...values];
    const limit = size(o.limit);
    const offset = size(o.offset ?? 0);
    if (terms.length === 1) {
      const bind = args(terms[0]!);
      if (count) count((await this.store.db.get<{ n: number }>("SELECT count(*) AS n" + from, bind))?.n ?? 0);
      const rows = await this.store.db.all<{ search_text: string; score: number; matched: string }>(
        "SELECT e.search_text, w.score, w.matched" + from + " ORDER BY w.score DESC, w.name_rank LIMIT ? OFFSET ?",
        [...bind, limit, offset],
      );
      return ordered(
        rows.map(({ search_text, score, matched }) => {
          const { ref, name, what, where: whereText } = JSON.parse(search_text) as Thing;
          return { ref, name, what, ...(whereText && { where: whereText }), score, matched };
        }),
        limit,
      );
    }
    const all = new Map<string, Found>();
    for (const word of new Set(terms)) {
      const rows = await this.store.db.all<{ id: string; search_text: string }>("SELECT e.id, e.search_text" + from, args(word));
      for (const r of rows) {
        if (all.has(r.id)) continue;
        const hit = scoreThing(JSON.parse(r.search_text), terms, terms.join(" "));
        if (hit) all.set(r.id, hit);
      }
    }
    count?.(all.size);
    return ordered([...all.values()], offset + limit).slice(offset);
  }

  async listRelations(user: string, chat: string, o: RelationFilter = {}): Promise<RelationRow[]> {
    const scope = await this.scope(user, chat, o);
    const id = o.entityId?.replace(/^entity:/, "");
    const { sql, values } = where([["kind = ?", o.kind]]);
    const base = `SELECT id, kind, from_id, to_id, label, doc_json FROM store_proj_relation WHERE ${scoped}${sql}`;
    const args: Bind[] = [...scope, ...values];
    const query = id === undefined ? base : `${base} AND from_id = ? UNION ALL ${base} AND to_id = ? AND from_id <> ?`;
    const bind: Bind[] = id === undefined ? args : [...args, id, ...args, id, id];
    const rows = await this.store.db.all<{ id: string; kind: string; from_id: string; to_id: string; label: string; doc_json: string }>(
      `${query} LIMIT ? OFFSET ?`,
      [...bind, size(o.limit), size(o.offset ?? 0)],
    );
    return rows.map((r): RelationRow => ({ id: r.id, kind: r.kind, from: r.from_id, to: r.to_id, label: r.label, doc: JSON.parse(r.doc_json) }));
  }

  async displayedFrom(user: string, chat: string, from: string): Promise<{ turn: string; n: number }[] | undefined> {
    if (!(await this.isCurrent(user, chat))) return;
    return await this.store.db.all<{ turn: string; n: number }>(
      `SELECT turn, n FROM store_proj_turn
       WHERE "user" = ?1 AND chat = ?2
         AND n >= (SELECT n FROM store_proj_turn WHERE "user" = ?1 AND chat = ?2 AND turn = ?3 AND n IS NOT NULL)
       ORDER BY n`,
      [user, chat, from],
    );
  }

  async placements(
    user: string,
    chat: string,
    rebased: string[],
    missed: string[],
  ): Promise<{ reply: { turn: string; n: number } | null; number: (turn: string) => number } | undefined> {
    if (!(await this.isCurrent(user, chat))) return;
    const db = this.store.db;
    const first = rebased.length === 0
      ? null
      : await db.get<{ turn: string; n: number }>(
          `SELECT turn, n FROM store_proj_turn
           WHERE "user" = $1 AND chat = $2 AND n = (
             SELECT min(n) - 1 FROM store_proj_turn
             WHERE "user" = $1 AND chat = $2 AND turn = ANY(${pgTextArray("$3")})
           )`,
          [user, chat, JSON.stringify(rebased)],
        );
    const rows = missed.length === 0
      ? []
      : await db.all<{ turn: string; n: number }>(
          `SELECT turn, n FROM store_proj_turn
           WHERE "user" = $1 AND chat = $2 AND turn = ANY(${pgTextArray("$3")}) AND n IS NOT NULL`,
          [user, chat, JSON.stringify(missed)],
        );
    const numbers = new Map(rows.map((row) => [row.turn, row.n]));
    const next = (await db.get<{ n: number }>(
      'SELECT coalesce(max(n), 0) + 1 AS n FROM store_proj_turn WHERE "user" = ? AND chat = ? AND n IS NOT NULL',
      [user, chat],
    ))?.n ?? 1;
    return { reply: first, number: (turn: string) => numbers.get(turn) ?? next };
  }

  async clocks(user: string, chat: string, count: number): Promise<{ message: string; minutes: number | null }[] | undefined> {
    if (!(await this.isCurrent(user, chat))) return;
    const rows = await this.store.db.all<{ message: string; minutes: number | null }>(
      `SELECT p.message, t.story_time AS minutes
       FROM store_proj_turn p
       LEFT JOIN turn t ON t."user" = p."user" AND t.id = p.turn
       WHERE p."user" = ? AND p.chat = ? AND p.n IS NOT NULL AND p.message IS NOT NULL
       ORDER BY p.n DESC LIMIT ?`,
      [user, chat, size(count)],
    );
    return rows.reverse();
  }

  async recent(user: string, chat: string, count: number): Promise<{ turn: string; at: number }[]> {
    await this.ensureProjected(user, chat);
    const rows = await this.store.db.all<{ turn: string; at: number }>(
      'SELECT turn, reply AS at FROM store_proj_turn WHERE "user" = ? AND chat = ? ORDER BY ord DESC LIMIT ?',
      [user, chat, count],
    );
    return rows.reverse();
  }

  async listCast(user: string, chat: string, o: CastFilter & { characterId?: string } = {}): Promise<CastRow[]> {
    const scope = await this.scope(user, chat, o);
    const rows = await this.rows<{
      character_id: string;
      name: string;
      person_id: string | null;
      standing: string | null;
      location: string | null;
      doc_json: string;
    }>(
      "cast",
      scope,
      o,
      [
        ["LOWER(name) = LOWER(?)", o.name],
        ["character_id = ?", o.characterId],
        [`character_id = ANY(${pgTextArray("?")})`, o.ids && JSON.stringify(o.ids)],
      ],
      "LOWER(name)",
    );
    return rows.map((r): CastRow => ({
      characterId: r.character_id,
      name: r.name,
      personId: r.person_id,
      standing: r.standing,
      location: r.location,
      doc: JSON.parse(r.doc_json),
    }));
  }

  async getCastMember(user: string, chat: string, characterId: string, o: ProjectionOptions = {}): Promise<CastRow | null> {
    const list = await this.listCast(user, chat, { ...o, characterId, limit: 1 });
    return list[0] ?? null;
  }

  async storyDesk(user: string, chat: string) {
    const mark = await this.mark(user, chat);
    if (!mark || !mark.story_count) return;
    const scope = scopeOf(mark);
    const raw = (await this.store.db.get<{ story_meta: string | null }>(`SELECT story_meta FROM store_proj_mark WHERE ${scoped}`, scope))?.story_meta;
    if (!raw) return;
    const meta: StoryMeta = JSON.parse(raw);
    const page = async (kind: string, limit: number, offset: number) => {
      const rows = await this.rows<{ doc_json: string; desk: string }>(
        "story",
        scope,
        { limit, offset },
        [["kind = ?", kind]],
        kind === "premise" ? "desk_ord" : "desk_ord DESC",
        "doc_json, desk",
      );
      return rows.reverse().map((row) => ({
        doc: JSON.parse(row.doc_json) as StoryRow["doc"],
        at: JSON.parse(row.desk) as StoryPosition,
      }));
    };
    const timeline = async (after: string | undefined, limit: number) => {
      const kinds = "kind IN ('chapter','scene','beat')";
      const start = after === undefined
        ? -1
        : (await this.store.db.get<{ n: number }>(
            `SELECT desk_ord AS n FROM store_proj_story WHERE ${scoped} AND ${kinds} AND item_id = ?`,
            [...scope, after],
          ))?.n;
      if (start === undefined) return;
      const rows = await this.rows<{ doc_json: string; desk: string }>(
        "story",
        scope,
        { limit: limit + 1 },
        [[`${kinds} AND desk_ord > ?`, start]],
        "desk_ord",
        "doc_json, desk",
      );
      return rows.map((r) => ({ doc: JSON.parse(r.doc_json) as StoryRow["doc"], at: JSON.parse(r.desk) as StoryPosition }));
    };
    return { ...meta, page, timeline };
  }

  async listStory(user: string, chat: string, o: StoryFilter = {}): Promise<StoryRow[]> {
    const scope = await this.scope(user, chat, o);
    const rows = await this.rows<{ item_id: string; kind: string; scene_id: string | null; status: string; ord: number; doc_json: string }>(
      "story",
      scope,
      o,
      [
        ["kind = ?", o.kind],
        ["status = ?", o.status],
        ["scene_id = ?", o.sceneId],
      ],
      "ord",
    );
    return rows.map((r): StoryRow => ({ itemId: r.item_id, kind: r.kind, sceneId: r.scene_id, status: r.status, ord: r.ord, doc: JSON.parse(r.doc_json) }));
  }

  async listDue(user: string, chat: string, o: DueFilter = {}): Promise<(DueRow & { timed?: import("./types").Timed })[]> {
    const scope = await this.scope(user, chat, o);
    const rows = await this.rows<{ due_id: string; doc_json: string }>(
      "due",
      scope,
      o,
      [
        [o.phase ? "phase = ?" : "phase <> ?", o.phase ?? "elapsed"],
        ["at_time > ?", o.after],
        ["at_time <= ?", o.before],
      ],
      o.phase ? "CAST(substr(due_id, 5) AS BIGINT)" : "at_time",
    );
    return rows.map((r): DueRow & { timed?: import("./types").Timed } => {
      const d = JSON.parse(r.doc_json);
      return { dueId: r.due_id, ...(o.phase ? { timed: d.entry ? d : { entry: d, refs: [] } } : {}), ...(d.entry ?? d) };
    });
  }

  async boardSummary(user: string, chat: string, o: Page = {}): Promise<BoardWorldSummary> {
    return await this.store.withTx(async () => {
      const mark = await this.ensureProjected(user, chat, o.node, o.reality);
      if (o.limit === 0) return { ...mark, entities: [], cast: [], story: [], due: [] };
      const page = { ...o, limit: o.limit ?? 5 };
      const [entities, cast, story, due] = await Promise.all([
        this.queryEntities(user, chat, page),
        this.listCast(user, chat, page),
        this.listStory(user, chat, page),
        this.listDue(user, chat, page),
      ]);
      return { ...mark, entities, cast, story, due };
    });
  }
}
