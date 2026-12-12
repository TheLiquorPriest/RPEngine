// The engine's standard for a whole record (`4.01.md` §8.2, `4.01-means.md` §4.10, task 4.69 (a), (d)):
// computes what of the standard a place, person, thing, or vehicle still owes based on the chat's active
// realism/domain levels (`world.realism.levels`), checks whether a promised record is still live (not
// struck/despawned), and lists who stands in or on a promised record right now.

import { MAP_DEFAULTS, type MapConfig } from "../shared/map-config";
import { VOID_TERRAIN } from "../shared/maps";
import { ownersIn } from "../shared/finance";
import { gridOf as worldGridOf } from "../shared/grid";
import { isMaterialized } from "../engine/materialize";
import { heldPositions } from "../engine/org";
import { own } from "../engine/pack-kit";
import type { ReadContext } from "../engine/registry";
import { isGone, kindIs, placeOfEntity } from "../engine/scope";
import { contentsOf, spotOf } from "../engine/things";
import { accountsOf } from "../packs/economy/core/model";
import { drawnOf, movingOf } from "../packs/space/core/grid-model";
import { whereOf } from "../packs/space/core/grid-play";
import { standing, type Store, type StoreState } from "../store";
import { allPromises, promiseOf, type PromiseMark } from "./fold";
import { fixturesOf } from "./record";

/** Whether a Promise mark's target record still exists in the world and has not been struck/removed. */
export function isPromiseLive(state: StoreState, ctx: ReadContext, mark: PromiseMark): boolean {
  if (mark.ref.startsWith("place:")) {
    const id = mark.ref.slice("place:".length);
    return own(ctx.world.places, id) !== undefined;
  }
  if (mark.ref.startsWith("entity:")) {
    const id = mark.ref.slice("entity:".length);
    return own(state.world.entities, id) !== undefined && !isGone(state.world, id);
  }
  return false;
}

/** All live outstanding Promises in `state`, sorted oldest first (struck records filtered out). */
export function livePromises(state: StoreState, ctx: ReadContext): PromiseMark[] {
  return allPromises(state).filter((m) => isPromiseLive(state, ctx, m));
}

/**
 * Reads all live outstanding Promises for `chat` (at `turn`, or at the chat's head when null) inside `store.offThread`,
 * so heavy historical chats never fold synchronously on RPE's main thread.
 */
export function promisesRead(
  store: Store,
  user: string,
  chat: string,
  turn: string | null = null,
  job: string | null = null,
): Promise<{ state: StoreState; ctx: ReadContext; promises: PromiseMark[] } | null> {
  return store.offThread(() => {
    const u = store.user(user);
    if (u.chat(chat) === null) return null;
    const state = (turn === null ? u.headFor(chat, job) : u.stateFor(turn, job)).state;
    const doc = store.env.worlds(state.world.revision);
    if (doc === undefined) return null;
    const ctx = store.env.registry.context(doc, state.world);
    return { state, ctx, promises: livePromises(state, ctx) };
  });
}

/** The live outstanding Promise on `ref`, or null when unpromised or struck. */
export function livePromiseOf(state: StoreState, ctx: ReadContext, ref: string): PromiseMark | null {
  const mark = promiseOf(state, ref);
  return mark !== null && isPromiseLive(state, ctx, mark) ? mark : null;
}

/** Display names of live entities currently standing in or on `ref`. */
export function standsInOrOn(state: StoreState, ctx: ReadContext, ref: string): string[] {
  const names: string[] = [];
  if (ref.startsWith("place:")) {
    const placeId = ref.slice("place:".length);
    for (const [eid, e] of Object.entries(state.world.entities)) {
      if (isGone(state.world, eid)) continue;
      if (placeOfEntity(state.world, eid) !== placeId) continue;
      const heldInSame = e.relations.some(
        (r) => (r.type === "in" || r.type === "on") && placeOfEntity(state.world, r.to) === placeId,
      );
      if (heldInSame) continue;
      names.push(e.name);
    }
    return names;
  }
  if (ref.startsWith("entity:")) {
    const entityId = ref.slice("entity:".length);
    for (const [eid, e] of Object.entries(state.world.entities)) {
      if (isGone(state.world, eid)) continue;
      if (e.relations.some((r) => (r.type === "in" || r.type === "on") && r.to === entityId)) {
        names.push(e.name);
      }
    }
  }
  return names;
}

/** Options when evaluating what of the engine's standard is owed for a record. */
export interface StandardOptions {
  /** Map configuration for reading grids (`MAP_DEFAULTS` when absent). */
  config?: MapConfig;
  /**
   * When true (e.g., `stage` called with no `present` or with `present` skipped for a later beat),
   * marks `"where each person and thing in it stands"` owed on a place if nobody is placed on its grid yet.
   */
  expectPresent?: boolean;
  /** Settled text lines, used to detect whether a person's place in a named business or group was settled. */
  settled?: readonly string[];
}

/** Direct occupants of `placeId` (entities at `placeId` not held in/on another entity in the same place). */
export function directOccupantsOf(state: StoreState, placeId: string): string[] {
  const out: string[] = [];
  for (const [eid, e] of Object.entries(state.world.entities)) {
    if (isGone(state.world, eid)) continue;
    if (placeOfEntity(state.world, eid) !== placeId) continue;
    const heldInSame = e.relations.some(
      (r) => (r.type === "in" || r.type === "on") && placeOfEntity(state.world, r.to) === placeId,
    );
    if (!heldInSame) out.push(eid);
  }
  return out;
}

const ORG_REL_TYPES: ReadonlySet<string> = new Set([
  "member_of",
  "employed_by",
  "acts_for",
  "leads",
  "owns",
  "belongs_to",
  "partner_of",
]);

/** Org entities whose name appears in `settled`. */
function settledOrgIds(ctx: ReadContext, settled: readonly string[]): string[] {
  if (settled.length === 0) return [];
  const blob = settled.join(" ").toLowerCase();
  const ids: string[] = [];
  for (const [eid, e] of Object.entries(ctx.state.entities)) {
    if (isGone(ctx.state, eid)) continue;
    const isOrg =
      kindIs(ctx.registry, ctx.world, e.kind, "organization") ||
      kindIs(ctx.registry, ctx.world, e.kind, "group") ||
      kindIs(ctx.registry, ctx.world, e.kind, "business");
    if (!isOrg) continue;
    const folded = e.name.trim().toLowerCase();
    if (folded.length >= 3 && blob.includes(folded)) ids.push(eid);
  }
  return ids;
}

/**
 * Computes what of the engine's standard (`4.01-means.md` §4.10) is still owed for `ref`,
 * dynamically governed by the chat's active domain realism levels (`ctx.state.realism.levels`).
 */
export function evaluateStandard(
  state: StoreState,
  ctx: ReadContext,
  ref: string,
  options: StandardOptions = {},
): string[] {
  const levels = ctx.state.realism.levels;
  const config = options.config ?? MAP_DEFAULTS;
  const owed: string[] = [];

  if (ref.startsWith("place:")) {
    const placeId = ref.slice("place:".length);
    const def = own(ctx.world.places, placeId);
    if (def === undefined) return ["its place record"];
    if (levels.space > 0) {
      const hasWay = Object.values(ctx.world.routes).some((r) => r.from === placeId || r.to === placeId);
      if (!hasWay) owed.push("a way to it");

      const drawn = drawnOf(ctx.world, placeId, config, ctx.state);
      if (drawn === null) {
        owed.push("its grid and fixtures");
      } else {
        const hasFeatures =
          Object.keys(drawn.zones).length > 0 ||
          Object.keys(drawn.legend).some((sym) => sym !== "#" && sym !== "." && sym !== "+" && sym !== " ") ||
          fixturesOf(drawn).some((f) => f.name !== VOID_TERRAIN) ||
          standing(state, ref).some((f) => f.part === "feature");
        if (!hasFeatures) owed.push("its fixtures");
      }

      const occupants = directOccupantsOf(state, placeId);
      if (drawn === null) {
        if (occupants.length > 0 || options.expectPresent === true) {
          owed.push("where each person and thing in it stands");
        }
      } else {
        const moving = movingOf(ctx.registry, ctx.world, ctx.state, drawn).moving;
        const anyUnplaced = occupants.some((eid) => {
          const onSq = moving.pieces[eid]?.at !== undefined;
          const inZone = whereOf(ctx.state, eid)?.zone !== undefined;
          return !onSq && !inZone;
        });
        const nonePlaced = Object.keys(moving.pieces).length === 0;
        if (anyUnplaced || (options.expectPresent === true && nonePlaced)) {
          owed.push("where each person and thing in it stands");
        }
      }
    }
    return owed;
  }

  if (ref.startsWith("entity:")) {
    const entityId = ref.slice("entity:".length);
    const entity = own(ctx.state.entities, entityId);
    if (entity === undefined || isGone(ctx.state, entityId)) return ["its record"];

    const isPerson = kindIs(ctx.registry, ctx.world, entity.kind, "person");
    const isVehicle = kindIs(ctx.registry, ctx.world, entity.kind, "vehicle");

    if (isPerson) {
      const hasWhere =
        placeOfEntity(ctx.state, entityId) !== null ||
        entity.relations.some((r) => r.type === "in" || r.type === "on");
      if (!hasWhere) owed.push("where they stand");

      if (levels.money > 0) {
        const hasMoney =
          isMaterialized(ctx.state, entityId, "money") ||
          accountsOf(ctx, entityId, "sees").length > 0 ||
          (typeof entity.fields.wealth === "string" && entity.fields.wealth.trim() !== "") ||
          typeof entity.fields.cash === "number" ||
          typeof entity.fields.money === "number";
        if (!hasMoney) owed.push("their money");
      }

      if (levels.gear > 0) {
        const hasGear =
          isMaterialized(ctx.state, entityId, "gear") ||
          contentsOf(ctx.state, entityId).length > 0 ||
          entity.relations.some((r) => r.type === "wears" || r.type === "carries");
        if (!hasGear) owed.push("what they carry");
      }

      if (options.settled !== undefined) {
        const orgIds = settledOrgIds(ctx, options.settled);
        if (orgIds.length > 0) {
          const hasOrg =
            orgIds.some((orgId) => heldPositions(ctx, entityId, orgId).length > 0) ||
            entity.relations.some((r) => ORG_REL_TYPES.has(r.type) || orgIds.includes(r.to));
          if (!hasOrg) owed.push("their place in a business or group");
        }
      }
      return owed;
    }

    // Thing or vehicle
    const hasWhere =
      placeOfEntity(ctx.state, entityId) !== null ||
      spotOf(ctx.state, entityId) !== null ||
      entity.relations.some((r) => r.type === "in" || r.type === "on");
    if (!hasWhere) owed.push("where it is");

    const hasOwner =
      ownersIn(entity.fields).length > 0 ||
      (typeof entity.fields.owner === "string" && entity.fields.owner.trim() !== "") ||
      entity.relations.some((r) => r.type === "owned_by");
    if (!hasOwner) owed.push("who owns it");

    if (isVehicle && levels.vehicles > 0) {
      const hasVehicleDetails =
        isMaterialized(ctx.state, entityId, "vehicles") ||
        (typeof entity.fields.class === "string" && entity.fields.class.trim() !== "") ||
        (typeof entity.fields.status === "string" && entity.fields.status.trim() !== "") ||
        typeof entity.fields.fuel_pct === "number" ||
        worldGridOf(ctx.world, entityId) !== undefined;
      if (!hasVehicleDetails) owed.push("its vehicle details");
    }

    // If a vehicle is staged as a spot with `expectPresent` and space is on, check its interior grid too.
    if (isVehicle && levels.space > 0 && options.expectPresent === true) {
      const drawn = drawnOf(ctx.world, entityId, config, ctx.state);
      if (drawn === null) {
        owed.push("its grid and fixtures");
      } else {
        const hasFeatures =
          Object.keys(drawn.zones).length > 0 ||
          Object.keys(drawn.legend).some((sym) => sym !== "#" && sym !== "." && sym !== "+" && sym !== " ") ||
          fixturesOf(drawn).some((f) => f.name !== VOID_TERRAIN);
        if (!hasFeatures) owed.push("its fixtures");
        const moving = movingOf(ctx.registry, ctx.world, ctx.state, drawn).moving;
        if (Object.keys(moving.pieces).length === 0) owed.push("where each person and thing in it stands");
      }
    }

    return owed;
  }

  return owed;
}
