// Projected views on PostgreSQL (plan 4.1.1 §4, 4.1.1.3 W2).
// Loads all projection slices asynchronously into plain in-memory objects (no synchronous Proxy DB traps).

import type { EntityState } from "../../engine/state";
import { projectedDue } from "../due";
import type { HeadRead } from "../store";
import type { Folded, RealityState, StoreState } from "../types";
import { projectedLevels, projectedScene, type Node, type TreeView } from "../view";
import { WORLD_STATE_DEFAULTS } from "../world-state";
import { headOf, scoped, scopeOf } from "./maintain";
import { Queries } from "./query";
import type {
  Browse,
  CastFilter,
  DueFilter,
  EntityFilter,
  Page,
  ProjectionOptions,
  RelationFilter,
  Scope,
  SearchFilter,
  StoryFilter,
  Timed,
  TurnSpan,
} from "./types";

export type * from "./types";
export { extract } from "./extract";

export const projected = new WeakMap<StoreState, Scope>();

export class Projections extends Queries {
  async turnDue(user: string, chat: string, turn: string, most: number) {
    const mark = await this.mark(user, chat);
    if (!mark) return;
    const scope = scopeOf(mark);
    const raw = (await this.store.db.get<{ span: string | null }>(`SELECT span FROM store_proj_mark WHERE ${scoped}`, scope))?.span;
    if (!raw) return;
    const span: TurnSpan = JSON.parse(raw);
    if (span.turn !== turn || (span.limit !== most && span.more !== 0)) return;
    const rows = await this.store.db.all<{ doc_json: string }>(
      `SELECT doc_json FROM store_proj_due WHERE ${scoped} AND phase = 'elapsed' ORDER BY CAST(substr(due_id, 8) AS BIGINT)`,
      scope,
    );
    const items = rows.map((r) => JSON.parse(r.doc_json) as import("../world-state").DueEntry);
    if (most < items.length) return;
    return { span, listing: { items, more: span.more } };
  }

  async native(user: string, chat: string, turn: string): Promise<boolean> {
    const mark = await this.mark(user, chat);
    if (!mark) return false;
    return (await this.store.db.get(`SELECT 1 FROM store_proj_mark WHERE ${scoped} AND native_turn = ?`, [...scopeOf(mark), turn])) !== null;
  }

  async notApplied(user: string, chat: string) {
    const mark = await this.mark(user, chat);
    return mark ? (await this.metadata(mark)).notApplied : [];
  }

  async missed(user: string, chat: string): Promise<Set<number> | undefined> {
    const mark = await this.mark(user, chat);
    if (!mark) return;
    return new Set((await this.metadata(mark)).notApplied.map((n) => n.change));
  }

  private async metadata(
    mark: import("./types").ProjectionMark,
  ): Promise<Pick<Folded, "notApplied" | "rebased"> & Pick<HeadRead, "turn" | "placed" | "since"> & { pending: boolean }> {
    const row = await this.store.db.get<{ missed: string }>(`SELECT missed FROM store_proj_mark WHERE ${scoped}`, scopeOf(mark));
    return JSON.parse(row!.missed);
  }

  async since(user: string, chat: string) {
    const mark = await this.mark(user, chat);
    return mark ? (await this.metadata(mark)).since : undefined;
  }

  async folded(user: string, chat: string, character?: string | readonly string[]): Promise<Folded | undefined> {
    const state = await this.state(user, chat, character);
    if (!state) return;
    const mark = await this.ensureProjected(user, chat);
    const { notApplied, rebased } = await this.metadata(mark);
    return { state, node: mark.node === "~" ? null : mark.node, notApplied, rebased };
  }

  async after(user: string, chat: string): Promise<HeadRead | undefined> {
    const folded = await this.folded(user, chat);
    if (!folded) return;
    const mark = await this.ensureProjected(user, chat);
    const { turn, placed, pending, since } = await this.metadata(mark);
    const state: Folded = pending
      ? JSON.parse((await this.store.db.get<{ other_refs: string }>(`SELECT other_refs FROM store_proj_mark WHERE ${scoped}`, scopeOf(mark)))!.other_refs).pending
      : folded;
    await this.store.loadWorld(state.state.world.revision);
    return { turn, placed, state, view: this.store.viewOf(state.state), ...(since && { since }) };
  }

  async readyState(user: string, chat: string, character?: string): Promise<StoreState | undefined> {
    if (!(await this.ensureReady(user, chat))) return;
    return await this.state(user, chat, character);
  }

  async revision(user: string, chat: string): Promise<string | undefined> {
    if (!(await this.ensureReady(user, chat))) return;
    return (await this.boardSummary(user, chat, { limit: 0 })).revision;
  }

  /** Attaches preloaded timed-due windows to a projected or head state so pure sync `worldState()` reads them without DB calls. */
  bindDue(state: StoreState, slots: readonly Timed[], next: readonly Timed[]): void {
    const from = state.world.clock;
    const maxTo = from + WORLD_STATE_DEFAULTS.dueAhead;
    projectedDue.set(state, (reqFrom, reqTo, isSlots) => {
      if (reqFrom !== from || reqTo > maxTo) return;
      const list = isSlots ? slots : next;
      return list.filter((item) => {
        const at = item.entry.at;
        return at > reqFrom && at <= reqTo;
      });
    });
  }

  /** Loads `store_proj_due` for `state` so `projectedDue` works purely in memory on any head fold. */
  async attachDueFromDb(state: StoreState, scope: Scope): Promise<void> {
    const from = state.world.clock;
    const to = from + WORLD_STATE_DEFAULTS.dueAhead;
    const rows = await this.store.db.all<{ phase: string; doc_json: string }>(
      `SELECT phase, doc_json FROM store_proj_due WHERE ${scoped} AND phase IN ('slot', 'next') AND at_time > ? AND at_time <= ? ORDER BY CAST(substr(due_id, 5) AS BIGINT)`,
      [...scope, from, to],
    );
    const slots: Timed[] = [];
    const next: Timed[] = [];
    for (const r of rows) {
      const d = JSON.parse(r.doc_json);
      const timed: Timed = d.entry ? d : { entry: d, refs: [] };
      if (r.phase === "slot") slots.push(timed);
      else next.push(timed);
    }
    this.bindDue(state, slots, next);
  }

  /** The current scene for world, promise and cast reads. A missing mark lets
   * historical readers use the cached fold without scheduling a backfill. */
  async scene(user: string, chat: string, characters?: readonly string[]): Promise<Pick<StoreState, "world" | "areas"> | undefined> {
    const { db } = this.store;
    if (db.inTransaction) return;
    const mark = await this.mark(user, chat);
    if (!mark) return;
    const scope = scopeOf(mark);
    const [root, entities, cast] = await Promise.all([
      db.get<{ context: string }>(`SELECT context FROM store_proj_mark WHERE ${scoped}`, scope),
      db.all<{ id: string; doc_json: string }>(
        `SELECT id, doc_json FROM store_proj_entity WHERE ${scoped} AND id LIKE 'entity:%' ORDER BY ord`, scope),
      characters ? db.all<{ character_id: string; doc_json: string }>(
        `SELECT character_id, doc_json FROM store_proj_cast WHERE ${scoped}
         AND character_id = ANY(ARRAY(SELECT jsonb_array_elements_text((?::text)::jsonb)))`, [...scope, JSON.stringify(characters)]) : [],
    ]);
    if (!root) return;
    const { world, areas }: StoreState = JSON.parse(root.context);
    world.entities = Object.fromEntries(entities.map(e => [e.id.slice(7), JSON.parse(e.doc_json)]));
    if (characters && areas?.cast) areas.cast.items = Object.fromEntries(cast.map(c => [c.character_id, JSON.parse(c.doc_json)]));
    return { world, areas };
  }

  async state(user: string, chat: string, character?: string | readonly string[]): Promise<StoreState | undefined> {
    const { db } = this.store;
    if (!(await headOf(db, user, chat))) return;
    const mark = await this.ensureProjected(user, chat);
    const scopeRows = await db.all<{ reality: string }>(
      'SELECT reality FROM store_proj_mark WHERE "user" = ? AND chat = ? AND node = ?',
      [user, chat, mark.node],
    );

    const readScope = async (scope: Scope): Promise<StoreState> => {
      const [markRow, entityRows, dueRows] = await Promise.all([
        db.get<{ context: string; tree: string; other_refs: string; clock: number }>(
          `SELECT context, tree, other_refs, clock FROM store_proj_mark WHERE ${scoped}`,
          scope,
        ),
        db.all<{ id: string; kind: string; doc_json: string; level: string | null; provenance: string | null }>(
          `SELECT id, kind, doc_json, level, provenance FROM store_proj_entity WHERE ${scoped} ORDER BY ord`,
          scope,
        ),
        db.all<{ phase: string; doc_json: string }>(
          `SELECT phase, doc_json FROM store_proj_due WHERE ${scoped} AND phase IN ('slot', 'next') AND at_time > (SELECT clock FROM store_proj_mark WHERE ${scoped}) AND at_time <= (SELECT clock FROM store_proj_mark WHERE ${scoped}) + ? ORDER BY CAST(substr(due_id, 5) AS BIGINT)`,
          [...scope, ...scope, ...scope, WORLD_STATE_DEFAULTS.dueAhead],
        ),
      ]);
      const state: StoreState = JSON.parse(markRow!.context);
      const other = JSON.parse(markRow!.other_refs) as { marks?: StoreState["marks"]; facts?: StoreState["facts"]; touched?: StoreState["touched"] };
      if (other.marks) Object.assign(state.marks, other.marks);
      if (other.facts) Object.assign(state.facts, other.facts);
      if (other.touched) Object.assign(state.touched, other.touched);

      const entities: Record<string, EntityState> = Object.create(null);
      const levelMap = new Map<string, Node>();
      for (const r of entityRows) {
        if (r.id.startsWith("entity:")) {
          entities[r.id.slice(7)] = JSON.parse(r.doc_json) as EntityState;
        }
        if (r.provenance) {
          const prov = JSON.parse(r.provenance) as { marks?: Record<string, unknown>; facts?: unknown; touched?: unknown };
          if (prov.marks !== undefined) state.marks[r.id] = prov.marks as StoreState["marks"][string];
          if (prov.facts !== undefined) state.facts[r.id] = prov.facts as StoreState["facts"][string];
          if (prov.touched !== undefined) state.touched[r.id] = prov.touched as StoreState["touched"][string];
        }
        if (r.level) {
          levelMap.set(r.id, JSON.parse(r.level) as Node);
        }
      }
      state.world.entities = entities;

      const tree: { notable: number; roots: Node[]; scene: string | null; threads: ReturnType<TreeView["threads"]> } = JSON.parse(markRow!.tree);
      projectedScene.set(state, tree);
      if (tree.notable === this.store.viewOptions.notable) {
        const rootMap = new Map(tree.roots.map((r) => [r.ref, r]));
        projectedLevels.set(state, (ref) => rootMap.get(ref) ?? levelMap.get(ref));
      }
      projected.set(state, scope);

      const slots: Timed[] = [];
      const next: Timed[] = [];
      for (const r of dueRows) {
        const d = JSON.parse(r.doc_json);
        const timed: Timed = d.entry ? d : { entry: d, refs: [] };
        if (r.phase === "slot") slots.push(timed);
        else next.push(timed);
      }
      this.bindDue(state, slots, next);
      return state;
    };

    const state = await readScope(scopeOf(mark));
    for (const { reality } of scopeRows) {
      if (reality !== mark.reality) {
        const other = await readScope([user, chat, mark.node, reality]);
        delete other.areas;
        (state.others ??= {})[reality] = other as RealityState;
      }
    }

    const options = { node: mark.node, reality: mark.reality, limit: Infinity };
    if (state.areas?.story?.items) {
      const storyRows = await this.listStory(user, chat, options);
      state.areas.story.items = Object.fromEntries(storyRows.map((r) => [r.itemId, r.doc]));
    }
    if (state.areas?.cast?.items) {
      const castRows = typeof character === "string"
        ? [await this.getCastMember(user, chat, character, options)]
        : await this.listCast(user, chat, character ? { ...options, ids: character } : options);
      state.areas.cast.items = Object.fromEntries(
        castRows.flatMap((r) => (r && Object.keys(r.doc).length ? [[r.characterId, r.doc]] : [])),
      );
    }
    await this.store.loadWorld(state.world.revision);
    return state;
  }
}

export class UserProjections {
  constructor(private readonly queries: Projections, private readonly user: string) {}
  isCurrent(chat: string, node?: string | null, reality?: string | null) { return this.queries.isCurrent(this.user, chat, node, reality); }
  ensureProjected(chat: string, node?: string | null, reality?: string | null) { return this.queries.ensureProjected(this.user, chat, node, reality); }
  since(chat: string) { return this.queries.since(this.user, chat); }
  ensureReady(chat: string) { return this.queries.ensureReady(this.user, chat); }
  readyState(chat: string, character?: string) { return this.queries.readyState(this.user, chat, character); }
  async currentRevision(chat: string) { return (await this.queries.mark(this.user, chat))?.revision; }
  revision(chat: string) { return this.queries.revision(this.user, chat); }
  backfillChat(chat: string) { return this.queries.backfillChat(this.user, chat); }
  backfillUser() { return this.queries.backfillUser(this.user); }
  native(chat: string, turn: string) { return this.queries.native(this.user, chat, turn); }
  missed(chat: string) { return this.queries.missed(this.user, chat); }
  state(chat: string, character?: string) { return this.queries.state(this.user, chat, character); }
  levels(chat: string, sort: string, o: Browse) { return this.queries.levels(this.user, chat, sort, o); }
  places(chat: string, o: Page & { after?: string | undefined }) { return this.queries.places(this.user, chat, o); }
  queryEntities(chat: string, o?: EntityFilter) { return this.queries.queryEntities(this.user, chat, o); }
  searchEntities(chat: string, o: SearchFilter, count?: (n: number) => void) { return this.queries.searchEntities(this.user, chat, o, count); }
  getEntity(chat: string, id: string, o?: ProjectionOptions) { return this.queries.getEntity(this.user, chat, id, o); }
  listRelations(chat: string, o?: RelationFilter) { return this.queries.listRelations(this.user, chat, o); }
  displayedFrom(chat: string, from: string) { return this.queries.displayedFrom(this.user, chat, from); }
  placements(chat: string, folded: Folded) { return this.queries.placements(this.user, chat, [...folded.rebased], folded.notApplied.map((x) => x.turn)); }
  clocks(chat: string, count: number) { return this.queries.clocks(this.user, chat, count); }
  recent(chat: string, count: number) { return this.queries.recent(this.user, chat, count); }
  listCast(chat: string, o?: CastFilter) { return this.queries.listCast(this.user, chat, o); }
  getCastMember(chat: string, id: string, o?: ProjectionOptions) { return this.queries.getCastMember(this.user, chat, id, o); }
  listStory(chat: string, o?: StoryFilter) { return this.queries.listStory(this.user, chat, o); }
  listDue(chat: string, o?: DueFilter) { return this.queries.listDue(this.user, chat, o); }
  boardSummary(chat: string, o?: Page) { return this.queries.boardSummary(this.user, chat, o); }
}
