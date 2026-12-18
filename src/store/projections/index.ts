// 4.1.1 §4. Projected views supply the existing domain renderers with their own
// document shapes. They never enter the fold cache or a write draft.
import type { EntityState } from "../../engine/state";
import { projectedDue } from "../due";
import { projectedLevels, type Node } from "../view";
import { WORLD_STATE_DEFAULTS } from "../world-state";
import type { RealityState, StoreState } from "../types";
import { Queries } from "./query";
import { scoped, scopeOf, headOf } from "./maintain";
import type { CastFilter, DueFilter, EntityFilter, Page, ProjectionOptions, RelationFilter, Scope, SearchFilter, StoryFilter, Timed, TurnSpan } from "./types";
export type * from "./types";
export { extract } from "./extract";

export const projected = new WeakMap<StoreState, Scope>();

export class Projections extends Queries {
  // Exact lookups fetch one row. Enumeration (GM's full picker) takes one ordered read.
  private entities(scope: Scope) {
    const { db } = this.store;
    const target: Record<string, EntityState> = Object.create(null);
    let keys: string[] | undefined;
    function read(key: PropertyKey) {
      if (typeof key !== "string" || keys || Object.hasOwn(target, key)) return;
      const row = db.query<{ doc_json: string }, string[]>("SELECT doc_json FROM store_proj_entity WHERE " + scoped + " AND id=?").get(...scope, "entity:" + key);
      if (row) target[key] = JSON.parse(row.doc_json);
    }
    return new Proxy(target, {
      get(t, k) { read(k); return Reflect.get(t, k); },
      has(t, k) { read(k); return Reflect.has(t, k); },
      getOwnPropertyDescriptor(t, k) { read(k); return Reflect.getOwnPropertyDescriptor(t, k); },
      ownKeys(t) {
        if (!keys) {
          const rows = db.query<{ id: string; doc_json: string }, Scope>(
            "SELECT id,doc_json FROM store_proj_entity WHERE " + scoped + " AND id LIKE 'entity:%' ORDER BY ord").all(...scope);
          keys = rows.map(row => {
            const id = row.id.slice(7);
            t[id] ??= JSON.parse(row.doc_json);
            return id;
          });
        }
        return keys;
      },
    });
  }

  // Most provenance belongs to story or cast writes. A point read needs
  // only its own level, even after thousands of unrelated changes.
  private provenance(scope: Scope, state: StoreState) {
    const { db } = this.store;
    const fields = ["marks", "facts", "touched"] as const;
    const objects = { marks: state.marks, facts: state.facts, touched: state.touched };
    const loaded = new Set<string>();
    let all = false, residual = false;
    function fill(id: string, raw?: string | null) {
      if (all || loaded.has(id)) return;
      loaded.add(id);
      const doc = raw ?? db.query<{ provenance: string }, string[]>(
        "SELECT provenance FROM store_proj_entity WHERE " + scoped + " AND id=?").get(...scope, id)?.provenance;
      if (!doc) return;
      const values = JSON.parse(doc);
      for (const key of fields) if (values[key] !== undefined) objects[key][id] = values[key];
    }
    function rest() {
      if (residual) return;
      const row = db.query<{ other_refs: string }, Scope>("SELECT other_refs FROM store_proj_mark WHERE " + scoped).get(...scope)!;
      const other = JSON.parse(row.other_refs);
      for (const key of fields) Object.assign(objects[key], other[key]);
      residual = true;
    }
    function load(k: PropertyKey) {
      if (typeof k !== "string" || k === "world" || k === "groups" || k === "elsewhere") return;
      if (k.startsWith("entity:") || k.startsWith("place:")) fill(k);
      else rest();
    }
    for (const key of fields) Object.defineProperty(state, key, {
      enumerable: true, value: new Proxy(objects[key], {
        get(t, k) { load(k); return Reflect.get(t, k); },
        has(t, k) { load(k); return Reflect.has(t, k); },
        getOwnPropertyDescriptor(t, k) { load(k); return Reflect.getOwnPropertyDescriptor(t, k); },
        ownKeys(t) {
          if (!all) {
            rest();
            for (const row of db.query<{ id: string; provenance: string }, Scope>(
              "SELECT id,provenance FROM store_proj_entity WHERE " + scoped + " AND provenance IS NOT NULL").all(...scope)) fill(row.id, row.provenance);
            all = true;
          }
          return Reflect.ownKeys(t);
        },
      })
    });
  }

  turnDue(user: string, chat: string, turn: string, most: number) {
    const mark = this.mark(user, chat);
    if (!mark) return;
    const scope = scopeOf(mark);
    const raw = this.store.db.query<{ span: string | null }, Scope>("SELECT span FROM store_proj_mark WHERE " + scoped).get(...scope)?.span;
    if (!raw) return;
    const span: TurnSpan = JSON.parse(raw);
    if (span.turn !== turn || (span.limit !== most && span.more !== 0)) return;
    const items = this.store.db.query<{ doc_json: string }, Scope>(
      "SELECT doc_json FROM store_proj_due WHERE " + scoped + " AND phase='elapsed' ORDER BY CAST(substr(due_id,8) AS INTEGER)")
      .all(...scope).map(r => JSON.parse(r.doc_json) as import("../world-state").DueEntry);
    if (most < items.length) return;
    return { span, listing: { items, more: span.more } };
  }

  // The turn and displayed head can diverge on a rebase or an owner overlay.
  native(user: string, chat: string, turn: string) {
    const mark = this.mark(user, chat);
    return !!mark && !!this.store.db.query("SELECT 1 FROM store_proj_mark WHERE " + scoped + " AND native_turn=?")
      .get(...scopeOf(mark), turn);
  }

  missed(user: string, chat: string) {
    const mark = this.mark(user, chat);
    if (!mark) return;
    const row = this.store.db.query<{ missed: string }, Scope>("SELECT missed FROM store_proj_mark WHERE " + scoped).get(...scopeOf(mark));
    return row && new Set<number>(JSON.parse(row.missed));
  }

  /** A held fold may outlive its head. Stop consulting SQLite as soon as the
   * node or write generation differs from the one producing this state. */
  bindDue(state: StoreState, scope: Scope, generation: string) {
    const [user, chat, node, reality] = scope;
    projectedDue.set(state, (from, to, slots) => {
      if (from !== state.world.clock || to > from + WORLD_STATE_DEFAULTS.dueAhead) return;
      if (this.mark(user, chat, node, reality)?.source_mark !== generation) return;
      const rows = this.store.db.query<{ doc_json: string }, (string | number)[]>(
        "SELECT doc_json FROM store_proj_due WHERE " + scoped +
        " AND phase=? AND at_time>? AND at_time<=? ORDER BY CAST(substr(due_id,5) AS INTEGER)")
        .all(...scope, slots ? "slot" : "next", from, to);
      return rows.map((r): Timed => slots ? { entry: JSON.parse(r.doc_json), refs: [] } : JSON.parse(r.doc_json));
    });
  }

  state(user: string, chat: string, character?: string): StoreState | undefined {
    const { db } = this.store;
    if (!headOf(db, user, chat)) return;
    const mark = this.mark(user, chat) ?? (this.readOnly() ? null : this.ensureProjected(user, chat));
    if (!mark) return;
    const scopes = db.query<{ reality: string }, string[]>("SELECT reality FROM store_proj_mark WHERE user=? AND chat=? AND node=?").all(user, chat, mark.node);
    const read = (scope: Scope) => {
      const row = db.query<{ context: string; tree: string }, Scope>("SELECT context,tree FROM store_proj_mark WHERE " + scoped).get(...scope)!;
      const state: StoreState = JSON.parse(row.context);
      this.provenance(scope, state);
      state.world.entities = this.entities(scope);
      const tree: { notable: number; roots: Node[] } = JSON.parse(row.tree);
      if (tree.notable === this.store.viewOptions.notable) projectedLevels.set(state, ref => {
        const root = tree.roots.find(r => r.ref === ref);
        if (root) return root;
        const level = db.query<{ level: string | null }, string[]>("SELECT level FROM store_proj_entity WHERE " + scoped + " AND id=?").get(...scope, ref)?.level;
        return level ? JSON.parse(level) : undefined;
      });
      projected.set(state, scope);
      this.bindDue(state, scope, mark.source_mark);
      return state;
    };
    const state = read(scopeOf(mark));
    for (const { reality } of scopes) if (reality !== mark.reality) {
      const other = read([user, chat, mark.node, reality]);
      delete other.areas;
      (state.others ??= {})[reality] = other as RealityState;
    }
    const scope = scopeOf(mark);
    for (const area of ["story", "cast"]) {
      const slice = state.areas?.[area];
      if (!slice?.items) continue;
      const which = area === "story" ? "item_id" : "character_id";
      const single = area === "cast" && character !== undefined;
      Object.defineProperty(slice, "items", {
        configurable: true, enumerable: true, get() {
          const rows = db.query<{ id: string; doc_json: string }, string[]>(`SELECT ${which} id,doc_json FROM store_proj_${area} WHERE ${scoped}` +
            (single ? " AND character_id=?" : area === "story" ? " ORDER BY ord" : "")).all(...scope, ...(single ? [character] : []));
          const items = Object.fromEntries(rows.filter(r => r.doc_json !== "{}").map(r => [r.id, JSON.parse(r.doc_json)]));
          Object.defineProperty(slice, "items", { value: items, enumerable: true });
          return items;
        }
      });
    }
    return state;
  }
}

export class UserProjections {
  constructor(private readonly queries: Projections, private readonly user: string) { }
  isCurrent(chat: string, node?: string | null, reality?: string | null) { return this.queries.isCurrent(this.user, chat, node, reality); }
  ensureProjected(chat: string, node?: string | null, reality?: string | null) { return this.queries.ensureProjected(this.user, chat, node, reality); }
  backfillChat(chat: string) { return this.queries.backfillChat(this.user, chat); }
  backfillUser() { return this.queries.backfillUser(this.user); }
  native(chat: string, turn: string) { return this.queries.native(this.user, chat, turn); }
  missed(chat: string) { return this.queries.missed(this.user, chat); }
  state(chat: string, character?: string) { return this.queries.state(this.user, chat, character); }
  queryEntities(chat: string, o?: EntityFilter) { return this.queries.queryEntities(this.user, chat, o); }
  searchEntities(chat: string, o: SearchFilter, count?: (n: number) => void) { return this.queries.searchEntities(this.user, chat, o, count); }
  getEntity(chat: string, id: string, o?: ProjectionOptions) { return this.queries.getEntity(this.user, chat, id, o); }
  listRelations(chat: string, o?: RelationFilter) { return this.queries.listRelations(this.user, chat, o); }
  listCast(chat: string, o?: CastFilter) { return this.queries.listCast(this.user, chat, o); }
  getCastMember(chat: string, id: string, o?: ProjectionOptions) { return this.queries.getCastMember(this.user, chat, id, o); }
  listStory(chat: string, o?: StoryFilter) { return this.queries.listStory(this.user, chat, o); }
  listDue(chat: string, o?: DueFilter) { return this.queries.listDue(this.user, chat, o); }
  boardSummary(chat: string, o?: Page) { return this.queries.boardSummary(this.user, chat, o); }
}
