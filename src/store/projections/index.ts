// 4.1.1 §4. Projected views supply the existing domain renderers with their own
// document shapes. They never enter the fold cache or a write draft.
import type { EntityState } from "../../engine/state";
import { projectedDue } from "../due";
import { projectedLevels, projectedScene, type Node, type TreeView } from "../view";
import { WORLD_STATE_DEFAULTS } from "../world-state";
import type { HeadRead } from "../store";
import type { Folded, RealityState, StoreState } from "../types";
import { Queries } from "./query";
import { scoped, scopeOf, headOf } from "./maintain";
import type { ProjectionMark, CastFilter, DueFilter, EntityFilter, Page, ProjectionOptions, RelationFilter, Scope, SearchFilter, StoryFilter, TurnSpan } from "./types";
export type * from "./types";
export { extract } from "./extract";

export const projected = new WeakMap<StoreState, Scope>();

export class Projections extends Queries {
  // Exact lookups fetch one row. Enumeration (GM's full picker) takes one ordered read.
  private entities(scope: Scope) {
    const [user, chat, node, reality] = scope;
    const queries = this;
    const target: Record<string, EntityState> = Object.create(null);
    let keys: string[] | undefined;
    function read(key: PropertyKey) {
      if (typeof key !== "string" || keys || Object.hasOwn(target, key)) return;
      const row = queries.getEntity(user, chat, "entity:" + key, { node, reality });
      if (row) target[key] = row.doc as EntityState;
    }
    return new Proxy(target, {
      get(t, k) { read(k); return Reflect.get(t, k); },
      has(t, k) { read(k); return Reflect.has(t, k); },
      getOwnPropertyDescriptor(t, k) { read(k); return Reflect.getOwnPropertyDescriptor(t, k); },
      ownKeys(t) {
        if (!keys) {
          const rows = queries.queryEntities(user, chat, { node, reality, entitiesOnly: true, limit: Infinity });
          keys = rows.map(({ id, doc }) => {
            t[id] ??= doc as EntityState;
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
    return new Set(this.metadata(mark).notApplied.map(n => n.change));
  }

  private metadata(mark: ProjectionMark): Pick<Folded, "notApplied" | "rebased"> &
    Pick<HeadRead, "turn" | "placed" | "since"> & { pending: boolean } {
    return JSON.parse(this.store.db.query<{ missed: string }, Scope>(
      "SELECT missed FROM store_proj_mark WHERE " + scoped).get(...scopeOf(mark))!.missed);
  }

  since(user: string, chat: string) {
    const mark = this.mark(user, chat);
    return mark && this.metadata(mark).since;
  }

  folded(user: string, chat: string, character?: string | readonly string[]): Folded | undefined {
    const state = this.state(user, chat, character);
    if (!state) return;
    const mark = this.ensureProjected(user, chat);
    const { notApplied, rebased } = this.metadata(mark);
    return { state, node: mark.node === "~" ? null : mark.node, notApplied, rebased };
  }

  after(user: string, chat: string): HeadRead | undefined {
    const folded = this.folded(user, chat);
    if (!folded) return;
    const mark = this.ensureProjected(user, chat);
    const { turn, placed, pending, since } = this.metadata(mark);
    const state: Folded = pending ? JSON.parse(this.store.db.query<{ other_refs: string }, Scope>(
      "SELECT other_refs FROM store_proj_mark WHERE " + scoped).get(...scopeOf(mark))!.other_refs).pending : folded;
    return { turn, placed, state, view: this.store.viewOf(state.state), ...(since && { since }) };
  }

  async readyState(user: string, chat: string, character?: string) {
    if (!await this.ensureReady(user, chat)) return;
    return this.state(user, chat, character);
  }

  async revision(user: string, chat: string) {
    if (!await this.ensureReady(user, chat)) return;
    return this.boardSummary(user, chat, { limit: 0 }).revision;
  }

  /** A held fold may outlive its head. Stop consulting SQLite as soon as the
   * node or write generation differs from the one producing this state. */
  bindDue(state: StoreState, scope: Scope, generation: string) {
    const [user, chat, node, reality] = scope;
    const held = new Map<boolean, { to: number; rows: import("./types").Timed[] }>();
    projectedDue.set(state, (from, to, slots) => {
      if (from !== state.world.clock || to > from + WORLD_STATE_DEFAULTS.dueAhead) return;
      if (this.mark(user, chat, node, reality)?.source_mark !== generation) return;
      const prior = held.get(slots);
      if (prior?.to === to) return prior.rows;
      const rows = this.listDue(user, chat, { node, reality, phase: slots ? "slot" : "next",
        after: from, before: to, limit: Infinity }).map(r => r.timed!);
      held.set(slots, { to, rows });
      return rows;
    });
  }

  state(user: string, chat: string, character?: string | readonly string[]): StoreState | undefined {
    const { db } = this.store;
    if (!headOf(db, user, chat)) return;
    const mark = this.ensureProjected(user, chat);
    const scopes = db.query<{ reality: string }, string[]>("SELECT reality FROM store_proj_mark WHERE user=? AND chat=? AND node=?").all(user, chat, mark.node);
    const read = (scope: Scope) => {
      const row = db.query<{ context: string; tree: string }, Scope>("SELECT context,tree FROM store_proj_mark WHERE " + scoped).get(...scope)!;
      const state: StoreState = JSON.parse(row.context);
      this.provenance(scope, state);
      state.world.entities = this.entities(scope);
      const tree: { notable: number; roots: Node[]; scene: string | null; threads: ReturnType<TreeView["threads"]> } = JSON.parse(row.tree);
      projectedScene.set(state, tree);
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
    const options = { node: mark.node, reality: mark.reality, limit: Infinity };
    const queries = this;
    for (const area of ["story", "cast"]) {
      const slice = state.areas?.[area];
      if (!slice?.items) continue;
      Object.defineProperty(slice, "items", {
        configurable: true, enumerable: true, get() {
          const items = area === "story"
            ? Object.fromEntries(queries.listStory(user, chat, options).map(r => [r.itemId, r.doc]))
            : Object.fromEntries((typeof character === "string" ? [queries.getCastMember(user, chat, character, options)]
              : queries.listCast(user, chat, character ? { ...options, ids: character } : options))
              .flatMap(r => r && Object.keys(r.doc).length ? [[r.characterId, r.doc]] : []));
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
  since(chat: string) { return this.queries.since(this.user, chat); }
  ensureReady(chat: string) { return this.queries.ensureReady(this.user, chat); }
  readyState(chat: string, character?: string) { return this.queries.readyState(this.user, chat, character); }
  currentRevision(chat: string) { return this.queries.mark(this.user, chat)?.revision; }
  revision(chat: string) { return this.queries.revision(this.user, chat); }
  backfillChat(chat: string) { return this.queries.backfillChat(this.user, chat); }
  backfillUser() { return this.queries.backfillUser(this.user); }
  native(chat: string, turn: string) { return this.queries.native(this.user, chat, turn); }
  missed(chat: string) { return this.queries.missed(this.user, chat); }
  state(chat: string, character?: string) { return this.queries.state(this.user, chat, character); }
  levels(chat: string, sort: string, o: import("./types").Browse) { return this.queries.levels(this.user, chat, sort, o); }
  places(chat: string, o: Page & { after?: string | undefined }) { return this.queries.places(this.user, chat, o); }
  queryEntities(chat: string, o?: EntityFilter) { return this.queries.queryEntities(this.user, chat, o); }
  searchEntities(chat: string, o: SearchFilter, count?: (n: number) => void) { return this.queries.searchEntities(this.user, chat, o, count); }
  getEntity(chat: string, id: string, o?: ProjectionOptions) { return this.queries.getEntity(this.user, chat, id, o); }
  listRelations(chat: string, o?: RelationFilter) { return this.queries.listRelations(this.user, chat, o); }
  displayedFrom(chat: string, from: string) { return this.queries.displayedFrom(this.user, chat, from); }
  placements(chat: string, folded: Folded) { return this.queries.placements(this.user, chat, [...folded.rebased], folded.notApplied.map(x => x.turn)); }
  clocks(chat: string, count: number) { return this.queries.clocks(this.user, chat, count); }
  recent(chat: string, count: number) { return this.queries.recent(this.user, chat, count); }
  listCast(chat: string, o?: CastFilter) { return this.queries.listCast(this.user, chat, o); }
  getCastMember(chat: string, id: string, o?: ProjectionOptions) { return this.queries.getCastMember(this.user, chat, id, o); }
  listStory(chat: string, o?: StoryFilter) { return this.queries.listStory(this.user, chat, o); }
  listDue(chat: string, o?: DueFilter) { return this.queries.listDue(this.user, chat, o); }
  boardSummary(chat: string, o?: Page) { return this.queries.boardSummary(this.user, chat, o); }
}
