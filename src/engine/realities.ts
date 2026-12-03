// Travel between realities, the engine's side (plan §6.6). One act, whole or not at all: each traveller, and what it carries, is marked
// away in the reality it leaves (`AWAY_FIELD`, with the id it goes by there in `AWAY_AS_FIELD` where `as` gives another), where it stays
// known, owning what it owned; and is present in the reality it goes to,
// the travellers at the place named, the things held as they were held. Where the reality it goes to holds no entity of its id, it is
// made there from its state in the reality it leaves; where it holds its own (one left there on an earlier travel, or, in a reality of
// the same world, the one there by its id that was that same person or thing when the two parted), that one is brought back as the
// traveller is now, no longer away: every field its kind there defines taken from the reality it leaves (`broughtBack`). A return never
// makes a second person; one made in play since the two parted is someone else, even under the same id.
// Nothing here changes a state it is given: it answers the two worlds as they stand after the act, or why the act does not apply.

import type { JsonObject } from "../shared/json";
import type { EntityId } from "../shared/ids";
import type { RelationInstance, WorldDoc } from "../shared/world";
import { own } from "./pack-kit";
import type { Registry } from "./registry-impl";
import { AWAY_AS_FIELD, AWAY_FIELD, awayAs, awayTo, isGone, kindDef, kindFields } from "./scope";
import type { EntityState, WorldState } from "./state";

/** One side of an act of travel: the reality's id, its world state and its world document. */
export interface TravelSide {
  id: string;
  world: WorldState;
  doc: WorldDoc;
}

/**
 * Who travels, to which place, with what (absent: all each one wears and holds), and the id each takes where another holds its own.
 * `selves`: the id in `to` of an entity's own self left there away, followed along the marks travel leaves to where it is now; undefined
 * where none is, null where that cannot be told. The one found is its own self there, under whatever ids it went by between. With
 * `toSelves`, an entity `as` does not name takes that id, and the act names it in `moved`, so that what is recorded names each id in `as`
 * and is read as it was recorded; one whose self cannot be told is refused (`self_unclear`), never made a second time.
 * `common`: whether an id was one and the same in both realities when they parted; absent, none was.
 */
export interface TravelAct {
  who: readonly EntityId[];
  at: string;
  carry?: readonly EntityId[];
  as?: Readonly<Record<EntityId, EntityId>>;
  selves?: (id: EntityId) => EntityId | null | undefined;
  toSelves?: boolean;
  common?: (id: EntityId) => boolean;
}

/** Why an act does not apply: a code and its values, never words. */
export interface TravelRefused {
  code: string;
  values?: JsonObject;
}

/** What an act came to: the two worlds after it, and each entity that went, the id it has where it went, and whether it was made there. */
export interface Travelled {
  from: WorldState;
  to: WorldState;
  moved: { id: EntityId; as: EntityId; made: boolean }[];
}

/** Relations that say where a thing is held or worn: a traveller stands at the place it goes to, so it keeps none of its own. */
const HOLDING: Readonly<Record<string, true>> = { in: true, on: true, worn_by: true, equipped: true };

const holderIn = (e: EntityState | undefined): EntityId | undefined => e?.relations.find((r) => r.type === "in")?.to;

/** What travels with the travellers: the things named (absent, all each one holds), with what is inside each, in id order; or why not. */
function carried(world: WorldState, who: ReadonlySet<EntityId>, carry: readonly EntityId[] | undefined): EntityId[] | TravelRefused {
  const contents = new Map<EntityId, EntityId[]>();
  for (const id of Object.keys(world.entities).sort()) {
    const h = holderIn(world.entities[id]);
    if (h !== undefined) contents.set(h, [...(contents.get(h) ?? []), id]);
  }
  const inside = (root: EntityId): EntityId[] => {
    const out: EntityId[] = [];
    const walk = (h: EntityId, depth: number): void => {
      if (depth > 32) return;
      for (const id of contents.get(h) ?? []) {
        out.push(id);
        walk(id, depth + 1);
      }
    };
    walk(root, 0);
    return out;
  };
  const held = [...who].flatMap(inside);
  let things: EntityId[];
  if (carry === undefined) things = held;
  else {
    const holding = new Set(held);
    const missing = carry.find((id) => !holding.has(id));
    if (missing !== undefined) return { code: "not_carried", values: { thing: missing } };
    things = carry.flatMap((id) => [id, ...inside(id)]);
  }
  return [...new Set(things)].filter((id) => !who.has(id) && !isGone(world, id));
}

/**
 * Travel from one reality to another (plan §6.6), as one act. Refused, with nothing changed, where a traveller is not in `from` (or is
 * away from it), a thing named to carry is not carried, the world of `to` does not define the kind of a traveller or of a thing it
 * carries (`missing_kinds`, naming each), or `to` holds another entity under an id one of them would take (`id_taken`): one that is not
 * its own self there (`ownSelf`).
 */
export function travel(registry: Registry, from: TravelSide, to: TravelSide, act: TravelAct): Travelled | TravelRefused {
  const fe = from.world.entities;
  const te = to.world.entities;
  const who = new Set(act.who);
  for (const id of act.who) if (own(fe, id) === undefined || isGone(from.world, id)) return { code: "missing_traveller", values: { who: id, reality: from.id } };
  const things = carried(from.world, who, act.carry);
  if (!Array.isArray(things)) return things;
  const moving = [...act.who, ...things];
  const lacking = [...new Set(moving.map((id) => (fe[id] as EntityState).kind).filter((kind) => kindDef(registry, to.doc, kind) === undefined))].sort();
  if (lacking.length > 0) return { code: "missing_kinds", values: { kinds: lacking, reality: to.id } };
  // The id each takes where it goes: the one `as` names, its own self's there (with `toSelves`), or its own; one held there by another than its own self is taken.
  const idOf = new Map<EntityId, EntityId>();
  for (const id of moving) {
    const self = act.as?.[id] === undefined && act.toSelves === true ? act.selves?.(id) : undefined;
    if (self === null) return { code: "self_unclear", values: { id, reality: to.id } };
    idOf.set(id, act.as?.[id] ?? self ?? id);
  }
  const common = from.doc.id === to.doc.id ? act.common : undefined;
  const back = new Set<EntityId>();
  for (const [id, target] of idOf) {
    const there = own(te, target);
    if (there === undefined) continue;
    if (!ownSelf(there, target, id, from.id, common) && act.selves?.(id) !== target) return { code: "id_taken", values: { id: target, reality: to.id } };
    back.add(id);
  }
  if (new Set(idOf.values()).size !== idOf.size) return { code: "id_taken", values: { id: [...idOf.values()].find((t, i, all) => all.indexOf(t) !== i) ?? "", reality: to.id } };
  // A thing whose holder stays is held by the traveller that carried it.
  const bearer = (id: EntityId): EntityId => {
    let cur: EntityId | undefined = id;
    for (let guard = 0; cur !== undefined && guard < 64; guard++) {
      if (who.has(cur)) return cur;
      cur = holderIn(fe[cur]);
    }
    return act.who[0] as EntityId;
  };
  const toEntities: Record<EntityId, EntityState> = { ...te };
  const fromEntities: Record<EntityId, EntityState> = { ...fe };
  for (const id of moving) {
    const src = fe[id] as EntityState;
    const target = idOf.get(id) as EntityId;
    const traveller = who.has(id);
    const holding: RelationInstance[] = traveller
      ? []
      : src.relations.flatMap((r): RelationInstance[] => {
          if (!Object.hasOwn(HOLDING, r.type)) return [];
          const mapped = idOf.get(r.to);
          if (mapped !== undefined) return [{ ...r, to: mapped }];
          return r.type === "in" ? [{ type: "in", to: idOf.get(bearer(id)) as EntityId }] : [];
        });
    const base = back.has(id) ? (te[target] as EntityState) : src;
    // Its other relations: its own where it is brought back; a copy's, to what is there or goes with it.
    const kept = base.relations.flatMap((r): RelationInstance[] => {
      if (Object.hasOwn(HOLDING, r.type)) return [];
      if (back.has(id)) return [r];
      const mapped = idOf.get(r.to);
      if (mapped !== undefined) return [{ ...r, to: mapped }];
      return own(te, r.to) !== undefined ? [r] : [];
    });
    const { [AWAY_FIELD]: _away, [AWAY_AS_FIELD]: _as, place: _place, ...fields } = back.has(id) ? broughtBack(registry, from.doc, to.doc, base, src) : base.fields;
    toEntities[target] = { ...base, fields: traveller ? { ...fields, place: act.at } : fields, relations: [...kept, ...holding] };
    // The copy left knows where it went, and the id it goes by there where that is not its own.
    const { [AWAY_AS_FIELD]: _was, ...left } = src.fields;
    fromEntities[id] = { ...src, fields: { ...left, [AWAY_FIELD]: to.id, ...(target !== id ? { [AWAY_AS_FIELD]: target } : {}) } };
  }
  return {
    from: { ...from.world, entities: fromEntities },
    to: { ...to.world, entities: toEntities },
    moved: moving.map((id) => ({ id, as: idOf.get(id) as EntityId, made: !back.has(id) })),
  };
}

/**
 * Whether `there`, the entity under `target` in the reality one travels to, is the traveller's own self (the lead's ruling: one who comes
 * back is the same person, by the same id). Left there away: where it went to the reality the traveller comes from, or where it goes by
 * the traveller's id now, wherever it went. Present there: where it holds the traveller's own id and that id was one and the same in both
 * realities when they parted (`common`, given only for two realities of one world). Otherwise it is another.
 */
function ownSelf(there: EntityState, target: EntityId, id: EntityId, fromId: string, common: ((id: EntityId) => boolean) | undefined): boolean {
  const went = awayTo(there);
  if (went === null) return target === id && common?.(id) === true;
  return went === fromId || awayAs(target, there) === id;
}

/**
 * The fields of an entity brought back to a reality that holds it (the lead's ruling: one who comes back is as they are now): its own
 * there, with every field its kind there defines taken from it as it is in the reality it leaves, and one that kind defines where it
 * leaves but it holds no value of, taken off. A field its kind there does not define does not cross (it stays on the entity left away);
 * one only its kind there defines keeps the value it had there.
 */
function broughtBack(registry: Registry, leaves: WorldDoc, returns: WorldDoc, here: EntityState, now: EntityState): JsonObject {
  const defined = kindFields(registry, returns, here.kind);
  const left = kindFields(registry, leaves, now.kind);
  const out: JsonObject = { ...here.fields };
  for (const field of Object.keys(defined)) {
    const value = own(now.fields, field);
    if (value !== undefined) out[field] = value;
    else if (Object.hasOwn(left, field)) delete out[field];
  }
  return out;
}

/** What of a world state a world does not define the kind of: those kinds, and the things of them, each in id order. */
export interface KindsNotDefined {
  kinds: string[];
  things: EntityId[];
}

/**
 * The things of `world` whose kind `doc` does not define (a reality linked to another world, plan 3.2.2.4 §2.1.9): they stay in the state
 * as they are, and are listed as not applying while the reality is read against that world. Every one is listed, away or not.
 */
export function kindsNotDefined(registry: Registry, world: WorldState, doc: WorldDoc): KindsNotDefined {
  const kinds = new Set<string>();
  const things: EntityId[] = [];
  const known = new Map<string, boolean>();
  for (const id of Object.keys(world.entities).sort()) {
    const kind = (world.entities[id] as EntityState).kind;
    let defined = known.get(kind);
    if (defined === undefined) known.set(kind, (defined = kindDef(registry, doc, kind) !== undefined));
    if (defined) continue;
    kinds.add(kind);
    things.push(id);
  }
  return { kinds: [...kinds].sort(), things };
}
