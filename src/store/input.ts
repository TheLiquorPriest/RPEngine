// What the store refuses (plan §6.1): input that cannot be read. A change whose operation does not
// apply is never refused here; it is recorded with a report.

import { isRecord } from "../shared/json";
import { normalizeSourceKind } from "../shared/moves";
import { validMarkerBody } from "../engine/events";
import { FACT_ABOUT } from "./facts";
import { LANES, PRECISIONS, SOURCES, STANDINGS, STORE_OPS, StoreInputError, type ChangeInput, type ChangeRow } from "./types";
import type { Areas } from "./areas";

const oneOf = (list: readonly string[], v: unknown): boolean => v === undefined || v === null || (typeof v === "string" && list.includes(v));
const text = (v: unknown): boolean => v === undefined || v === null || typeof v === "string";
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v !== "";

/** Throws `StoreInputError` when `c` cannot be read as a change: an area's operation (`areas`) by its own check. */
export function checkChange(c: ChangeInput, index: number, areas?: Areas): void {
  const at = `change ${index}`;
  if (!isRecord(c)) throw new StoreInputError(`${at} is not an object`);
  if (!(LANES as readonly string[]).includes(c.lane)) throw new StoreInputError(`${at}: lane must be one of ${LANES.join(", ")}`);
  if (typeof c.op !== "string" || c.op === "") throw new StoreInputError(`${at}: op must name an operation`);
  if (!oneOf(STANDINGS, c.standing)) throw new StoreInputError(`${at}: standing must be one of ${STANDINGS.join(", ")}`);
  if (!oneOf(PRECISIONS, c.precision)) throw new StoreInputError(`${at}: precision must be one of ${PRECISIONS.join(", ")}`);
  const source = typeof c.source === "string" ? normalizeSourceKind(c.source) : c.source;
  if (!oneOf(SOURCES, source)) throw new StoreInputError(`${at}: source must be one of ${SOURCES.join(", ")}, or none`);
  if (!text(c.by) || !text(c.handle) || !text(c.job)) throw new StoreInputError(`${at}: by, handle and job are text`);
  if (JSON.stringify(c.value) === undefined) throw new StoreInputError(`${at}: value is not JSON`);
  if (c.cite !== undefined && c.cite !== null && JSON.stringify(c.cite) === undefined) throw new StoreInputError(`${at}: cite is not JSON`);
  if (c.reports !== undefined && (!Array.isArray(c.reports) || !c.reports.every((r) => isRecord(r) && typeof r.code === "string" && r.code !== "" && (r.values === undefined || isRecord(r.values))))) {
    throw new StoreInputError(`${at}: reports are [{ code, values? }]`);
  }
  if (c.reality !== undefined && c.reality !== null && (typeof c.reality !== "string" || c.reality === "")) throw new StoreInputError(`${at}: reality is a reality's id`);
  const v = c.value;
  const found = areas?.of(c.op);
  if (found) {
    const why = found.def.check(v);
    if (why !== null) throw new StoreInputError(`${at}: ${why}`);
    return;
  }
  if (!c.op.startsWith("store.")) {
    if (!isRecord(v) || v.type !== c.op) throw new StoreInputError(`${at}: an event's value is the event, with type ${c.op}`);
    return;
  }
  switch (c.op) {
    case STORE_OPS.note:
      if (!isRecord(v) || typeof v.at !== "string" || v.at === "" || typeof v.text !== "string") throw new StoreInputError(`${at}: a note is { at, text }`);
      return;
    case STORE_OPS.marker:
      if (!validMarkerBody(v)) throw new StoreInputError(`${at}: not a marker`);
      return;
    case STORE_OPS.fact:
      if (!isRecord(v) || typeof v.id !== "string" || v.id === "" || typeof v.about !== "string" || !FACT_ABOUT.test(v.about) || typeof v.key !== "string" || v.key === "" || typeof v.value !== "string" || !text(v.replaces)) {
        throw new StoreInputError(`${at}: a fact is { id, about: a tree ref (world, place:<id>, entity:<id>), key, value, replaces? }`);
      }
      return;
    case STORE_OPS.value:
      if (!isRecord(v) || v.at !== "world" || typeof v.key !== "string" || v.key === "" || !("value" in v)) throw new StoreInputError(`${at}: a world value is { at: "world", key, value }`);
      return;
    case STORE_OPS.realityOpen: {
      const from = isRecord(v) ? v.from : undefined;
      const world = isRecord(v) ? v.world : undefined;
      const fromOk = isRecord(from) && nonEmpty(from.reality) && nonEmpty(from.turn);
      const worldOk = isRecord(world) && nonEmpty(world.id) && nonEmpty(world.revision);
      if (!isRecord(v) || !nonEmpty(v.name) || fromOk === worldOk || !(v.scene === undefined || typeof v.scene === "boolean")) throw new StoreInputError(`${at}: a reality opened is { name, world: { id, revision }, scene? } or { name, from: { reality, turn }, scene? }, scene true or false`);
      if (v.id !== undefined) throw new StoreInputError(`${at}: the store makes a reality's id as it records it`);
      return;
    }
    case STORE_OPS.realityScene:
      if (!isRecord(v) || !nonEmpty(v.id)) throw new StoreInputError(`${at}: the scene moved is { id }`);
      return;
    case STORE_OPS.realityLink: {
      const world = isRecord(v) ? v.world : undefined;
      if (!isRecord(v) || !nonEmpty(v.id) || !isRecord(world) || !nonEmpty(world.id) || !nonEmpty(world.revision)) throw new StoreInputError(`${at}: a reality linked is { id, world: { id, revision } }`);
      return;
    }
    case STORE_OPS.travel: {
      const who = isRecord(v) ? v.who : undefined;
      const many = Array.isArray(who) && who.length > 0 && who.every(nonEmpty);
      const one = nonEmpty(who) || (many && (who as unknown[]).length === 1);
      const as = isRecord(v) ? v.as : undefined;
      const asOk = as === undefined || (nonEmpty(as) && one) || (isRecord(as) && Object.values(as).every(nonEmpty));
      if (!isRecord(v) || !(nonEmpty(who) || many) || !nonEmpty(v.from) || !nonEmpty(v.to) || !nonEmpty(v.at) || !(v.carry === undefined || (Array.isArray(v.carry) && v.carry.every(nonEmpty))) || !asOk || !(v.scene === undefined || typeof v.scene === "boolean")) {
        throw new StoreInputError(`${at}: a travel is { who: an id or ids, from, to, at, carry?: ids, as?: an id for one traveller or ids by traveller, scene?: true or false }`);
      }
      return;
    }
    default:
      throw new StoreInputError(`${at}: the store has no operation ${c.op}`);
  }
}

/** Reuse admission checks after reading the normalized stored representation.
 * The store assigns opening IDs after validation. A caller cannot supply one. */
export function validStoredChange(row: ChangeRow, areas?: Areas): boolean {
  try {
    let value = row.value;
    if (row.op === STORE_OPS.realityOpen && isRecord(value) && "id" in value) {
      const { id, ...input } = value;
      if (typeof id !== "string" || !/^r[1-9]\d*$/.test(id)) return false;
      value = input;
    }
    checkChange({ ...row, value }, row.id, areas);
    return true;
  } catch {
    return false;
  }
}
