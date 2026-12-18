// Improvised items store and player Accept / Mend / Strike actions (`4.01.md` §7.1,
// `4.01-means.md` §3.9, `4.01-tasks.md` §4.67 (c)–(e), §5.1–§5.2):
// - Persists metadata for every improvised write in `turn_ledger_meta` (`kind = 'improvised'`,
//   `key = String(changeId)`, `extra = chat`), surviving restarts without bumping `FOLD_VERSION`.
// - Exposes `unanswered(user, chat)` for the non-blocking `asked` chat chip (§5.1) and for
//   `4.75`'s `raised.waiting` fact.
// - Applies Accept (clears the `improvised` source mark to `player`), Mend (updates the target's
//   fields as a player action and clears the improvised mark), and Strike (removes/drops the
//   improvised entity, place, route, fact, quest, story item, overlay, or cast item from state).

import type { PgDb, PgQueryable } from "../app";
import type { Clock, JsonObject, JsonValue } from "rp-harness/contracts";
import { writeCast, type RowPart } from "../cast/record";
import { resolveEdit } from "../engine/edits";
import { ENGINE_EVENTS } from "../engine/engine-pack";
import { own } from "../engine/pack-kit";
import { baseWorld, madeOf, PLACE_EVENT, placeOp, playedWorld } from "../engine/places-in-play";
import { Working } from "../engine/working";
import { chatDraftOf, DRAFT_EVENT, draftEvent } from "../engine/world-draft";
import type { ImprovisedRecordInput, ImprovisedTarget } from "../iface/improvise";
import { hashParts } from "../shared/hash";
import { type ImproviseBox, type ImprovisedAction, type ImprovisedStatus, type ImproviseKind } from "../shared/improvise";
import { isRecord } from "../shared/json";
import type { LedgerEvent } from "../shared/ledger";
import { normalizeSourceKind } from "../shared/moves";
import { sessionDisplayName } from "../shared/session-name";
import { type ChangeInput, type ChangeRow, factStore, type Lane, PERSON_BY, type Store, STORE_OPS } from "../store";
import { pgTextArray } from "../store/pg-sql";
import { sceneOf } from "../store/realities";
import { STORY_OPS, type StoryPart } from "../story/fold";
import { recordStory } from "../story/record";
import type { Writes } from "./kv";

/** Persisted metadata for one improvised write, kept in `turn_ledger_meta` (`kind = 'improvised'`). */
export interface StoredImprovised {
  id: number;
  chat: string;
  turn: string;
  changeIds: number[];
  op: string;
  lane: Lane;
  kind: ImproviseKind | null;
  box: ImproviseBox | null;
  what: string;
  who: string;
  byKey: string;
  near: string | null;
  target: ImprovisedTarget;
  status: ImprovisedStatus;
  created: number;
  resolvedAt: number | null;
}

/** Input payload for Accept / Mend / Strike on an improvised item. */
export interface ImprovisedActionInput {
  action: ImprovisedAction;
  name?: string;
  description?: string;
  text?: string;
  value?: string;
  fields?: JsonObject;
}

/** Result returned by Accept / Mend / Strike. */
export interface ImprovisedActionResult {
  id: number;
  action: ImprovisedAction;
  status: Exclude<ImprovisedStatus, "open">;
  what: string;
}

export interface ImprovisedStoreDeps {
  db: PgDb;
  store: Store;
  writes: Writes;
  clock: Clock;
  /** Called when an improvised item opens an `asked` chip or is resolved (so live chat chips and Turn page refresh). */
  changed?(chat: string): void;
}

const META_KIND = "improvised";

function parseStored(raw: string): StoredImprovised | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || typeof parsed.id !== "number" || typeof parsed.what !== "string") return null;
    return parsed as unknown as StoredImprovised;
  } catch {
    return null;
  }
}

function compact(text: string, max = 160): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}

/** Infers a `StoredImprovised` descriptor directly from a raw store `ChangeRow` when no metadata row was recorded. */
export function inferImprovisedFromChange(c: ChangeRow, chat: string, turn: string): StoredImprovised {
  const val = isRecord(c.value) ? (c.value as JsonObject) : null;
  const byKey = c.by ?? c.lane;
  const who = sessionDisplayName({ key: byKey, definition: byKey });
  let what = c.op;
  let target: ImprovisedTarget = { kind: "generic" };
  let kind: ImproviseKind | null = null;

  if (c.op === "spawn" && val !== null) {
    const ent = isRecord(val.entity) ? (val.entity as JsonObject) : val;
    const entityId = typeof ent.id === "string" ? ent.id : typeof val.entity === "string" ? val.entity : "";
    const name = typeof ent.name === "string" && ent.name.trim() !== "" ? ent.name.trim() : entityId || "spawn";
    what = name;
    kind = "things";
    if (entityId !== "") target = { kind: "entity", entity: entityId };
  } else if (c.op === PLACE_EVENT && val !== null) {
    const data = isRecord(val.data) ? (val.data as JsonObject) : val;
    const placeId = typeof data.place === "string" ? data.place : "";
    const def = isRecord(data.def) ? (data.def as JsonObject) : null;
    what = typeof def?.name === "string" && def.name.trim() !== "" ? def.name.trim() : placeId || "place";
    kind = "things";
    if (placeId !== "") target = { kind: "place", place: placeId };
  } else if (c.op === DRAFT_EVENT && val !== null) {
    const data = isRecord(val.data) ? (val.data as JsonObject) : val;
    const col = typeof data.collection === "string" ? data.collection : "";
    const id = typeof data.id === "string" ? data.id : "";
    const v = isRecord(data.value) ? (data.value as JsonObject) : null;
    what = typeof v?.name === "string" && v.name.trim() !== "" ? v.name.trim() : id || col || c.op;
    kind = "things";
    if (col === "places" && id !== "") target = { kind: "place", place: id };
    else if (col === "routes" && id !== "") target = { kind: "route", route: id };
  } else if (c.op === STORE_OPS.fact && val !== null) {
    const factId = typeof val.id === "string" ? val.id : "";
    const about = typeof val.about === "string" ? val.about : "";
    const key = typeof val.key === "string" ? val.key : "";
    const value = typeof val.value === "string" ? val.value : "";
    what = key !== "" && value !== "" ? `${key}: ${compact(value, 120)}` : compact(value || key || "fact");
    kind = "lore";
    if (factId !== "" && about !== "" && key !== "") target = { kind: "fact", factId, about, key, value };
  } else if (c.op === "quest.open" && val !== null) {
    const quest = typeof val.quest === "string" ? val.quest : "";
    what = typeof val.name === "string" && val.name.trim() !== "" ? val.name.trim() : quest || "quest";
    kind = "lore";
    if (quest !== "") target = { kind: "quest", quest };
  } else if (c.op === STORY_OPS.write && val !== null) {
    const part = typeof val.part === "string" ? val.part : "";
    const item = typeof val.item === "string" ? val.item : "";
    const inner = isRecord(val.value) ? (val.value as JsonObject) : null;
    const text = typeof inner?.text === "string" ? inner.text : typeof inner?.title === "string" ? inner.title : "";
    what = text !== "" ? compact(text) : item || part || c.op;
    if (part === "canon" || part === "future" || part === "arc") kind = "lore";
    else if (part === "thread" && typeof inner?.by === "string" && inner.by.trim() !== "") kind = "commitments";
    if (part !== "" && item !== "") target = { kind: "story", part, item };
  } else if (c.op === STORY_OPS.overlay && val !== null) {
    const entry = typeof val.entry === "string" ? val.entry : "";
    const note = typeof val.note === "string" ? val.note : "";
    what = note !== "" ? compact(note) : entry || "overlay";
    kind = "lore";
    if (entry !== "") target = { kind: "overlay", entry, note };
  } else if (c.op === "cast.write" && val !== null) {
    const character = typeof val.character === "string" ? val.character : "";
    const part = typeof val.part === "string" ? val.part : "";
    const item = typeof val.item === "string" ? val.item : "";
    const inner = isRecord(val.value) ? (val.value as JsonObject) : null;
    const text = typeof inner?.text === "string" ? inner.text : typeof inner?.line === "string" ? inner.line : "";
    what = text !== "" ? compact(text) : item || part || c.op;
    if (part === "history" || part === "memory") kind = "past";
    else if (part === "casting") kind = "things";
    else if (part === "mind" && inner?.kind === "plan") kind = "commitments";
    if (character !== "" && part !== "" && item !== "") target = { kind: "cast", character, part, item };
  } else if (val !== null) {
    what =
      typeof val.name === "string" && val.name.trim() !== ""
        ? val.name.trim()
        : typeof val.text === "string" && val.text.trim() !== ""
          ? compact(val.text)
          : typeof val.title === "string" && val.title.trim() !== ""
            ? val.title.trim()
            : c.op;
  }

  return {
    id: c.id,
    chat,
    turn,
    changeIds: [c.id],
    op: c.op,
    lane: c.lane,
    kind,
    box: typeof val?.box === "string" ? (val.box as ImproviseBox) : null,
    what,
    who,
    byKey,
    near: typeof val?.near === "string" ? val.near : null,
    target,
    status: "open",
    created: c.created,
    resolvedAt: null,
  };
}

/** Reads open `asked` improvised items for `(user, chat)` directly from PostgreSQL (for `chipsOf` and `raised.waiting`). */
export async function readOpenAskedImprovised(db: PgDb | PgQueryable, user: string, chat: string, allowedTurns: ReadonlySet<string>): Promise<StoredImprovised[]> {
  const rows = await db.all<{ turn: string; value: string }>(
    'SELECT turn, value FROM turn_ledger_meta WHERE "user" = $1 AND kind = $2 AND extra = $3 ORDER BY turn, key',
    [user, META_KIND, chat],
  );
  const out: StoredImprovised[] = [];
  for (const row of rows) {
    const parsed = parseStored(row.value);
    if (parsed === null) continue;
    if (parsed.status !== "open" || parsed.box !== "asked") continue;
    if (row.turn !== "" && !allowedTurns.has(row.turn)) continue;
    out.push(parsed);
  }
  return out;
}

export class ImprovisedStore {
  constructor(private readonly d: ImprovisedStoreDeps) {}

  /** Persists metadata for one improvised write, publishing a live change when `box === "asked"`. */
  async record(input: ImprovisedRecordInput): Promise<void> {
    const stored: StoredImprovised = {
      id: input.id,
      chat: input.chat,
      turn: input.turn,
      changeIds: input.changeIds.length > 0 ? [...new Set(input.changeIds)] : [input.id],
      op: input.op,
      lane: input.lane,
      kind: input.kind,
      box: input.box,
      what: input.what,
      who: input.who,
      byKey: input.byKey,
      near: input.near,
      target: input.target,
      status: "open",
      created: this.d.clock.now(),
      resolvedAt: null,
    };
    await this.d.writes.run(async (db) => {
      await db.run(
        `INSERT INTO turn_ledger_meta ("user", turn, kind, key, value, extra) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT ("user", turn, kind, key) DO UPDATE SET value = EXCLUDED.value, extra = EXCLUDED.extra`,
        [input.user, input.turn, META_KIND, String(input.id), JSON.stringify(stored), input.chat],
      );
    }, "recording improvised item metadata");
    if (input.box === "asked") {
      this.d.changed?.(input.chat);
    }
  }

  /** Lists all recorded improvised metadata rows for `turns` of `user`. */
  async ofTurns(user: string, turns: readonly string[]): Promise<StoredImprovised[]> {
    if (turns.length === 0) return [];
    const rows = await this.d.db.all<{ value: string }>(
      `SELECT value FROM turn_ledger_meta WHERE "user" = $1 AND kind = $2 AND turn = ANY(${pgTextArray("$3")}) ORDER BY turn, key`,
      [user, META_KIND, JSON.stringify(turns)],
    );
    return rows.map((r) => parseStored(r.value)).filter((x): x is StoredImprovised => x !== null);
  }

  /**
   * Unanswered `asked` improvised items for `(user, chat)` whose turn is on the chat's path or still open
   * (read by the non-blocking chat chip and exposed for 4.75's `raised.waiting`).
   */
  async unanswered(user: string, chat: string): Promise<StoredImprovised[]> {
    const s = this.d.store.user(user);
    if ((await s.chat(chat)) === null) return [];
    const allowed = new Set<string>((await s.path(chat)).flatMap((e) => (e.turn === null ? [] : [e.turn])));
    const openRows = await this.d.db.all<{ id: string }>(
      'SELECT id FROM turn WHERE "user" = $1 AND chat = $2 AND status = \'open\'',
      [user, chat],
    );
    for (const r of openRows) allowed.add(r.id);
    return await readOpenAskedImprovised(this.d.db, user, chat, allowed);
  }

  /** Looks up one improvised item by `(user, chat, turn, id)`, falling back to raw store changes if no meta row exists. */
  async find(user: string, chat: string, turn: string, id: number): Promise<StoredImprovised | null> {
    const row = await this.d.db.get<{ value: string }>(
      'SELECT value FROM turn_ledger_meta WHERE "user" = $1 AND turn = $2 AND kind = $3 AND key = $4',
      [user, turn, META_KIND, String(id)],
    );
    if (row !== null) {
      const parsed = parseStored(row.value);
      if (parsed !== null && parsed.chat === chat) return parsed;
    }
    // Also check across chat in case a joined turn recorded under its held turn id.
    const anyRow = await this.d.db.get<{ value: string }>(
      'SELECT value FROM turn_ledger_meta WHERE "user" = $1 AND kind = $2 AND key = $3 AND extra = $4',
      [user, META_KIND, String(id), chat],
    );
    if (anyRow !== null) {
      const parsed = parseStored(anyRow.value);
      if (parsed !== null) return parsed;
    }
    const u = this.d.store.user(user);
    if (turn !== "" && (await u.turn(turn))?.chat === chat) {
      const change = (await u.changes(turn)).find((c) => c.id === id && c.applied && c.source !== null && normalizeSourceKind(c.source) === "improvised");
      if (change !== undefined) return inferImprovisedFromChange(change, chat, turn);
    }
    return null;
  }

  /**
   * Executes the player's **Accept**, **Mend**, or **Strike** on an improvised item (`4.01-tasks.md` §4.67 (e)):
   * - `accept`: clears the `improvised` source mark (`source` -> `"player"`) so it stands as accepted canon.
   * - `mend`: updates the item's fields as the player's edit and clears the improvised mark.
   * - `strike`: removes/drops the improvised entity, place, route, fact, quest, story item, overlay, or cast item.
   * Returns `null` when no matching improvised item exists.
   */
  async act(user: string, chat: string, turn: string, id: number, input: ImprovisedActionInput): Promise<ImprovisedActionResult | null> {
    const item = await this.find(user, chat, turn, id);
    if (item === null) return null;

    const now = this.d.clock.now();
    const status: Exclude<ImprovisedStatus, "open"> =
      input.action === "accept" ? "accepted" : input.action === "mend" ? "mended" : "struck";

    let updatedWhat = item.what;

    await this.d.writes.run(async (db) => {
      const u = this.d.store.user(user);
      const { env } = this.d.store;

      if (input.action === "mend") {
        updatedWhat = await this.#applyMend(u, env, user, chat, item, input, now);
      } else if (input.action === "strike") {
        await this.#applyStrike(u, env, user, chat, item, now);
      }

      // Clear the `improvised` source mark on every change row of this improvised write (Accept, Mend, and Strike).
      if (item.changeIds.length > 0) {
        await u.setChangesSource(chat, item.changeIds, PERSON_BY);
      }

      const updated: StoredImprovised = {
        ...item,
        what: updatedWhat,
        status,
        resolvedAt: now,
      };
      await db.run(
        `INSERT INTO turn_ledger_meta ("user", turn, kind, key, value, extra) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT ("user", turn, kind, key) DO UPDATE SET value = EXCLUDED.value, extra = EXCLUDED.extra`,
        [user, item.turn, META_KIND, String(item.id), JSON.stringify(updated), chat],
      );
    }, `player ${input.action} on improvised item ${id}`);

    this.d.changed?.(chat);
    return { id: item.id, action: input.action, status, what: updatedWhat };
  }

  async #applyMend(
    u: ReturnType<Store["user"]>,
    env: Store["env"],
    user: string,
    chat: string,
    item: StoredImprovised,
    input: ImprovisedActionInput,
    now: number,
  ): Promise<string> {
    const t = item.target;
    const rawName = input.name?.trim();
    const rawDesc = input.description?.trim();
    const rawText = input.text?.trim();
    const rawValue = input.value?.trim();
    const extraFields = input.fields ?? {};
    const target = await u.writeTarget({ chat });

    const recordEngine = async (events: readonly LedgerEvent[], storeOps: readonly { op: string; value: JsonValue }[] = []): Promise<void> => {
      const head = (await u.headState(chat)).state;
      const reality = sceneOf(head);
      const cite: JsonValue = { improvised: item.id, action: "mend" };
      const changes: ChangeInput[] = [
        ...events.map((e): ChangeInput => ({ lane: "engine", op: e.type, value: e as unknown as JsonValue, by: PERSON_BY, source: PERSON_BY, cite, reality })),
        ...storeOps.map((s): ChangeInput => ({ lane: "engine", op: s.op, value: s.value, by: PERSON_BY, source: PERSON_BY, cite, reality })),
      ];
      if (changes.length > 0) await u.record(target, changes);
    };

    if (t.kind === "entity") {
      const head = (await u.headState(chat)).state;
      const doc = env.worlds(head.world.revision);
      const ent = own(head.world.entities, t.entity);
      if (doc !== undefined && ent !== undefined) {
        const events: LedgerEvent[] = [];
        const newName = rawName || (rawDesc === undefined && Object.keys(extraFields).length === 0 ? rawText : undefined);
        if (newName !== undefined && newName !== "" && newName !== ent.name) {
          events.push({ type: ENGINE_EVENTS.rename, data: { entity: t.entity, name: newName, was: ent.name } });
        }
        if (rawDesc !== undefined) {
          events.push({ type: "set", entity: t.entity, field: "description", value: rawDesc });
        }
        for (const [field, value] of Object.entries(extraFields)) {
          if (field === "name" && typeof value === "string" && value.trim() !== "") {
            if (value.trim() !== ent.name && !events.some((e) => e.type === ENGINE_EVENTS.rename)) {
              events.push({ type: ENGINE_EVENTS.rename, data: { entity: t.entity, name: value.trim(), was: ent.name } });
            }
          } else {
            events.push({ type: "set", entity: t.entity, field, value });
          }
        }
        await recordEngine(events);
        return newName || (typeof extraFields.name === "string" && extraFields.name.trim() !== "" ? extraFields.name.trim() : item.what);
      }
      return rawName || rawText || item.what;
    }

    if (t.kind === "place") {
      const head = (await u.headState(chat)).state;
      const doc = env.worlds(head.world.revision);
      if (doc !== undefined) {
        const world = playedWorld(doc, head.world);
        const def = own(world.places, t.place);
        const newName = rawName || rawText || (typeof extraFields.name === "string" ? extraFields.name.trim() : undefined);
        if (def !== undefined) {
          const w = new Working(env.registry, doc, head.world);
          if (madeOf(def) !== null) {
            const out = placeOp(
              w.ctx,
              {
                do: "label",
                place: t.place,
                ...(newName !== undefined && newName !== "" ? { name: newName } : {}),
                ...(rawDesc !== undefined ? { description: rawDesc } : {}),
              },
              { by: PERSON_BY, salt: hashParts("improvise.mend", chat, String(item.id)), advise: true },
            );
            if (!("code" in out)) await recordEngine(out.events);
          } else {
            const nextName = newName && newName !== "" ? newName : def.name;
            const fields: JsonObject = { ...def.fields, ...extraFields, ...(rawDesc !== undefined ? { description: rawDesc } : {}) };
            const ev = draftEvent(baseWorld(world), chatDraftOf(head.world), { collection: "places", id: t.place, value: { ...(def as unknown as JsonObject), name: nextName, fields } });
            await recordEngine([ev]);
          }
          return newName || item.what;
        }
      }
      return rawName || rawText || item.what;
    }

    if (t.kind === "fact") {
      const newVal = rawValue ?? rawText ?? rawName ?? (typeof extraFields.value === "string" ? extraFields.value : undefined);
      if (newVal !== undefined && newVal !== "") {
        const key = typeof extraFields.key === "string" && extraFields.key.trim() !== "" ? extraFields.key.trim() : t.key;
        const change = factStore.change({ about: t.about, key, value: newVal, replaces: t.factId });
        await recordEngine([], [change]);
        return `${key}: ${compact(newVal, 120)}`;
      }
      return item.what;
    }

    if (t.kind === "quest") {
      const updates: JsonObject = { quest: t.quest };
      const objective = rawText ?? rawDesc ?? (typeof extraFields.objective === "string" ? extraFields.objective : undefined);
      if (objective !== undefined && objective !== "") updates.objective = objective;
      if (typeof extraFields.why === "string") updates.why = extraFields.why;
      if (Object.keys(updates).length > 1) {
        await recordEngine([], [{ op: "quest.what", value: updates }]);
      }
      return rawName || objective || item.what;
    }

    if (t.kind === "story") {
      const value: JsonObject = { ...extraFields };
      if (rawText !== undefined && rawText !== "") value.text = rawText;
      if (rawName !== undefined && rawName !== "" && value.title === undefined && value.text === undefined) value.text = rawName;
      if (Object.keys(value).length > 0) {
        await recordStory(this.d.store, { user, chat, turn: null, by: PERSON_BY, agent: null, job: null }, [
          { part: t.part as StoryPart, item: t.item, value, stamp: { source: PERSON_BY, precision: null, standing: null, cite: { improvised: item.id, action: "mend" } } },
        ]);
      }
      return (typeof value.text === "string" && value.text !== "" ? compact(value.text) : rawName) || item.what;
    }

    if (t.kind === "overlay") {
      const nextNote = rawText ?? rawValue ?? (typeof extraFields.text === "string" ? extraFields.text : undefined);
      if (nextNote !== undefined && nextNote !== "") {
        const head = (await u.headState(chat)).state;
        const reality = sceneOf(head);
        await u.record(target, [
          { lane: "story", op: STORY_OPS.unoverlay, value: { entry: t.entry, note: t.note }, by: PERSON_BY, source: PERSON_BY, cite: { improvised: item.id, action: "mend" }, reality },
          { lane: "story", op: STORY_OPS.overlay, value: { entry: t.entry, note: nextNote }, by: PERSON_BY, source: PERSON_BY, cite: { improvised: item.id, action: "mend" }, reality },
        ]);
        return compact(nextNote);
      }
      return item.what;
    }

    if (t.kind === "cast") {
      const value: JsonObject = { ...extraFields };
      if (rawText !== undefined && rawText !== "") value.text = rawText;
      if (rawDesc !== undefined && rawDesc !== "" && value.text === undefined) value.text = rawDesc;
      if (Object.keys(value).length > 0) {
        await writeCast(this.d.store, { user, chat, turn: null, by: PERSON_BY, agent: null, job: null, at: null, now, source: PERSON_BY }, [
          { character: t.character, part: t.part as RowPart, item: t.item, value, stamp: { source: PERSON_BY, precision: null, standing: null, cite: { improvised: item.id, action: "mend" } } },
        ]);
      }
      return (typeof value.text === "string" && value.text !== "" ? compact(value.text) : rawName) || item.what;
    }

    return rawName || rawText || rawValue || item.what;
  }

  async #applyStrike(
    u: ReturnType<Store["user"]>,
    env: Store["env"],
    user: string,
    chat: string,
    item: StoredImprovised,
    now: number,
  ): Promise<void> {
    const t = item.target;
    const target = await u.writeTarget({ chat });

    const recordEngine = async (events: readonly LedgerEvent[], storeOps: readonly { op: string; value: JsonValue }[] = []): Promise<void> => {
      const head = (await u.headState(chat)).state;
      const reality = sceneOf(head);
      const cite: JsonValue = { improvised: item.id, action: "strike" };
      const changes: ChangeInput[] = [
        ...events.map((e): ChangeInput => ({ lane: "engine", op: e.type, value: e as unknown as JsonValue, by: PERSON_BY, source: PERSON_BY, cite, reality })),
        ...storeOps.map((s): ChangeInput => ({ lane: "engine", op: s.op, value: s.value, by: PERSON_BY, source: PERSON_BY, cite, reality })),
      ];
      if (changes.length > 0) await u.record(target, changes);
    };

    if (t.kind === "entity") {
      const head = (await u.headState(chat)).state;
      const doc = env.worlds(head.world.revision);
      if (doc !== undefined && own(head.world.entities, t.entity) !== undefined) {
        const out = resolveEdit(env.registry, playedWorld(doc, head.world), head.world, [{ op: "despawn", entity: t.entity }], {
          gm: true,
          runSeed: hashParts("improvise.strike", chat, String(item.id)),
          by: PERSON_BY,
        });
        if ("events" in out) {
          await recordEngine(out.events);
        }
      }
      return;
    }

    if (t.kind === "place") {
      const head = (await u.headState(chat)).state;
      const doc = env.worlds(head.world.revision);
      if (doc !== undefined) {
        const world = playedWorld(doc, head.world);
        const def = own(world.places, t.place);
        if (def !== undefined) {
          const w = new Working(env.registry, doc, head.world);
          if (madeOf(def) !== null) {
            const out = placeOp(w.ctx, { do: "remove", place: t.place }, { by: PERSON_BY, salt: hashParts("improvise.strike", chat, String(item.id)) });
            if (!("code" in out)) await recordEngine(out.events);
            else await recordEngine([{ type: PLACE_EVENT, data: { place: t.place, gone: true } }]);
          } else {
            const ev = draftEvent(baseWorld(world), chatDraftOf(head.world), { collection: "places", id: t.place, gone: true });
            await recordEngine([ev]);
          }
        }
      }
      return;
    }

    if (t.kind === "route") {
      const head = (await u.headState(chat)).state;
      const doc = env.worlds(head.world.revision);
      if (doc !== undefined) {
        const world = playedWorld(doc, head.world);
        if (own(world.routes, t.route) !== undefined) {
          const ev = draftEvent(baseWorld(world), chatDraftOf(head.world), { collection: "routes", id: t.route, gone: true });
          await recordEngine([ev]);
        }
      }
      return;
    }

    if (t.kind === "fact") {
      const change = factStore.change({ about: t.about, key: t.key, value: "", replaces: t.factId });
      await recordEngine([], [change]);
      return;
    }

    if (t.kind === "quest") {
      await recordEngine([], [{ op: "quest.restore", value: { quest: t.quest, fields: null } }]);
      return;
    }

    if (t.kind === "story") {
      await recordStory(this.d.store, { user, chat, turn: null, by: PERSON_BY, agent: null, job: null }, [
        { part: t.part as StoryPart, item: t.item, value: { drop: true, why: "Struck by player" }, stamp: { source: PERSON_BY, precision: null, standing: null, cite: { improvised: item.id, action: "strike" } } },
      ]);
      return;
    }

    if (t.kind === "overlay") {
      const head = (await u.headState(chat)).state;
      const reality = sceneOf(head);
      await u.record(target, [
        { lane: "story", op: STORY_OPS.unoverlay, value: { entry: t.entry, note: t.note }, by: PERSON_BY, source: PERSON_BY, cite: { improvised: item.id, action: "strike" }, reality },
      ]);
      return;
    }

    if (t.kind === "cast") {
      await writeCast(this.d.store, { user, chat, turn: null, by: PERSON_BY, agent: null, job: null, at: null, now, source: PERSON_BY }, [
        { character: t.character, part: t.part as RowPart, item: t.item, value: { drop: true, why: "Struck by player" }, stamp: { source: PERSON_BY, precision: null, standing: null, cite: { improvised: item.id, action: "strike" } } },
      ]);
    }
  }
}
