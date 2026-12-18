// Classification, answer flags, near-summary formatting, and host recording contract for
// improvised writes (`4.01.md` §7.1, `4.01-means.md` §3.9, task 4.67 (b)–(c)). Lives in `iface`
// so `iface`, `story`, `cast`, and `turn` share one contract without violating zone boundaries.

import type { JsonObject } from "rp-harness/contracts";
import { IMPROVISE_DEFAULTS, type ImproviseBox, type ImproviseBoxes, type ImproviseKind } from "../shared/improvise";
import type { Lane } from "../store/types";
import type { NearResult } from "./near";

/** Target descriptor kept on an improvised item so Accept / Mend / Strike mutate the exact record. */
export type ImprovisedTarget =
  | { kind: "entity"; entity: string; isThing?: boolean }
  | { kind: "place"; place: string }
  | { kind: "route"; route: string }
  | { kind: "fact"; factId: string; about: string; key: string; value: string }
  | { kind: "price"; asset: string; price?: number }
  | { kind: "quest"; quest: string }
  | { kind: "story"; part: string; item: string }
  | { kind: "overlay"; entry: string; note: string }
  | { kind: "cast"; character: string; part: string; item: string }
  | { kind: "generic" };

/** One improvised write handed by a tool to the host for ledger metadata and `asked` chip publication. */
export interface ImprovisedRecordInput {
  user: string;
  chat: string;
  turn: string;
  /** Primary stored change id (used as the item's stable id on the Turn page and chat chip). */
  id: number;
  /** All stored change ids written by this improvised operation (cleared on Accept/Mend/Strike). */
  changeIds: number[];
  op: string;
  lane: Lane;
  kind: ImproviseKind | null;
  box: ImproviseBox | null;
  what: string;
  /** Display name of who improvised it (e.g. "The GM", "Wren Hale"). */
  who: string;
  /** Raw agent/session key or definition (`c.by`). */
  byKey: string;
  /** Summary of what stood near it when made (from 4.66's near look); null when nothing stood near. */
  near: string | null;
  target: ImprovisedTarget;
}

/** Host port wired into engine, story, and cast tools for improvising boxes and non-blocking recording. */
export interface ImprovisePort {
  /** The chat's six `improvise.<kind>` boxes in force. */
  boxes: ImproviseBoxes;
  /** Records metadata for an improvised write (and publishes a non-blocking chip when `box === "asked"`). */
  record(item: ImprovisedRecordInput): Promise<void> | void;
}

/**
 * Classifies a `world_apply` or searchable engine write operation into its improvise kind (`4.01-tasks.md` §4.67 (b)):
 * - `things`: making a person, a place, a way, a thing, or a price (`spawn`, making `place`, `stage`, `promise`, `world_path` without `remove`, `set_price`)
 * - `lore`: `fact`, or `quest` opening a quest
 * - `null`: any other write operation
 */
export function classifyWorldOp(op: string, args: JsonObject): ImproviseKind | null {
  switch (op) {
    case "spawn":
    case "stage":
    case "promise":
    case "set_price":
      return "things";
    case "place":
      return args.what === undefined || args.what === null || args.what === "" ? "things" : null;
    case "world_path":
      return args.remove === true ? null : "things";
    case "fact":
      return "lore";
    case "quest":
      return args.open !== undefined || args.title !== undefined || args.objective !== undefined || (args.stage === undefined && args.outcome === undefined && args.reveal === undefined) ? "lore" : null;
    default:
      return null;
  }
}

/**
 * Classifies a `story_record` operation into its improvise kind (`4.01-tasks.md` §4.67 (b)):
 * - `lore`: `canon`, `overlay`, `future`, `arc`
 * - `commitments`: `thread` with a non-empty `by`
 * - `null`: any other operation
 */
export function classifyStoryOp(op: string, args: JsonObject): ImproviseKind | null {
  if (op === "canon" || op === "overlay" || op === "future" || op === "arc") return "lore";
  if (op === "thread" && typeof args.by === "string" && args.by.trim() !== "") return "commitments";
  return null;
}

/**
 * Classifies a cast write operation (`cast_update`, `remember`, `mind_set`, `relate`, `perceive`) into its improvise kind:
 * - `things`: `cast` adding a new person
 * - `past`: `history`, `base` with `background`, or `memory` (`remember`)
 * - `commitments`: `mind` entry with `kind === "plan"`
 * - `null`: any other operation
 */
export function classifyCastOp(op: string, args: JsonObject, opts?: { isNewCharacter?: boolean }): ImproviseKind | null {
  if (op === "cast" && opts?.isNewCharacter === true) return "things";
  if (op === "history" || op === "memory") return "past";
  if (op === "base" && typeof args.background === "string" && args.background.trim() !== "") return "past";
  if (op === "mind" && args.kind === "plan") return "commitments";
  return null;
}

/** Resolves the active box and `emitImprovisedLine` flags (`raised` / `asked`) for `kind`. */
export function improviseBoxFlags(
  boxes: ImproviseBoxes | undefined,
  kind: ImproviseKind | null,
): { box: ImproviseBox | null; raised: boolean; asked: boolean } {
  if (kind === null) return { box: null, raised: false, asked: false };
  const resolved = (boxes ?? IMPROVISE_DEFAULTS)[kind];
  return {
    box: resolved,
    raised: resolved === "raised",
    asked: resolved === "asked",
  };
}

/** Formats a concise one-line summary of what stood near an improvised write (from 4.66's `NearResult`). */
export function summarizeNear(result: NearResult | undefined, maxChars = 240): string | null {
  if (result === undefined) return null;
  const parts: string[] = [];
  for (const s of result.stands) {
    parts.push(s.where ? `${s.name} (${s.what}, ${s.where})` : `${s.name} (${s.what})`);
  }
  for (const b of result.bears) {
    if (b.kind === "lore") parts.push(b.title);
    else if (b.kind === "story") parts.push(`${b.part}: ${b.line}`);
    else if (b.kind === "world") parts.push(b.name);
    else parts.push(`message ${b.message}`);
  }
  if (parts.length === 0) return null;
  const joined = parts.join("; ");
  return joined.length <= maxChars ? joined : `${joined.slice(0, maxChars - 1)}…`;
}
