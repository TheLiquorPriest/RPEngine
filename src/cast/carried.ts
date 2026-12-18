// What a carried character brings besides its mind files (plan §7.5, §15.2; READINGS R-146): the older minds pack's own memory of it
// (its notes with their salience, its witness log, its commitments, its summary and its last mind), which the migration carries as pack
// state. It is read where it was carried, from the minds slice of the folded state at the reading's point, so each swipe shows its own,
// and is attached to the character's record as one more carried file, `minds`, which is given whole to its agent until it is filed, as
// the character's old mind files are. Nothing here judges what the notes say.

import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { isRecord } from "../shared/json";
import { type FactKind, knowledgeTracked, parseFactId } from "../shared/minds";

/** The kind a carried mind file's item is marked with (the migration's), and the minds notes' marker. */
export const IMPORTED_KIND = "imported";

/** The name the minds pack's notes go by among a character's carried files: what `cast_update` `filed` names to mark them filed. */
export const MINDS_FILE = "minds";

/** The older minds pack's own memory of one character, each part left out when the pack holds none. */
export type MindsNotes = JsonObject;

/**
 * What the minds slice (`state.world.packs.minds`) keeps of the entity: its summary, notes, commitments, witness log and latest mind.
 * Null when it keeps none of them.
 */
export function mindsNotesOf(slice: unknown, entity: string): MindsNotes | null {
  const chars = isRecord(slice) && isRecord(slice.chars) ? slice.chars : null;
  const held = chars !== null && Object.hasOwn(chars, entity) ? chars[entity] : null;
  if (!isRecord(held)) return null;
  const out: JsonObject = {};
  if (typeof held.summary === "string" && held.summary.trim() !== "") out.summary = held.summary;
  for (const part of ["notes", "commitments", "witness"] as const) if (Array.isArray(held[part]) && held[part].length > 0) out[part] = held[part] as JsonValue;
  if (isRecord(held.mind)) out.mind = held.mind as JsonObject;
  return Object.keys(out).length > 0 ? out : null;
}

/** The ids of the entities the minds slice keeps something of. */
export function mindsEntities(slice: unknown): string[] {
  return isRecord(slice) && isRecord(slice.chars) ? Object.keys(slice.chars) : [];
}

/**
 * The kinds of fact that marking a character's `minds` notes filed carries into its knowledge (plan §7.5): a claim, a track's stage,
 * someone's field. A lore secret's (`lore`, `wi`) is none of them: who holds one stays in the pack's shape, which the reader that keeps a
 * secret out of a prompt reads (`heldSecrets`).
 */
export const CARRIED_KINDS: readonly FactKind[] = ["claim", "track", "field"];

/** The id of the knowledge row a character's holding of a fact is carried into: one a character, so that a second filing finds it. */
export const carriedItemId = (character: string, fact: string): string => `carried:${character}:${fact}`;

/**
 * What the older minds pack holds of one character of the cast. `notes`: its own memory of them, found as the character's carried
 * notes always were: by the person the character is where the pack keeps that person, else by the first it keeps who goes by the
 * character's name. `entity`: the person the pack holds facts and plans for that the character is, only where that is certain, since
 * filing writes from it: a character with a person of its own is that person and no other, where the pack holds them (else none, as the
 * secrets read it, `personOfCharacter`); one with none is the one person the pack holds who goes by its name (none where it holds none or
 * several so named). `facts`: that person's holdings filing carries, by fact; `plans`: their plans the pack holds open, by id.
 */
export interface MindsCarried {
  notes: MindsNotes | null;
  entity: string | null;
  facts: string[];
  plans: string[];
}

/** Whom the pack holds anything of: those it keeps a memory of, and those who hold a fact. */
function heldPeople(slice: unknown): string[] {
  const knowledge = isRecord(slice) && isRecord(slice.knowledge) && isRecord(slice.knowledge.holdings) ? Object.keys(slice.knowledge.holdings) : [];
  return [...new Set([...mindsEntities(slice), ...knowledge])];
}

/** What the older minds pack holds of a character (`MindsCarried`); null when it holds nothing of them. `isNamed`: whether the world calls an entity by the character's name. */
export function mindsCarried(slice: unknown, person: string | null, isNamed: (entity: string) => boolean): MindsCarried | null {
  const kept = mindsEntities(slice);
  const held = heldPeople(slice);
  if (held.length === 0) return null;
  const named = (among: readonly string[]): string[] => among.filter(isNamed);
  const notesOf = person !== null && kept.includes(person) ? person : named(kept)[0];
  const notes = notesOf === undefined ? null : mindsNotesOf(slice, notesOf);
  const sameName = named(held);
  const entity = person !== null ? (held.includes(person) ? person : null) : sameName.length === 1 ? (sameName[0] ?? null) : null;
  let facts: string[] = [];
  let plans: string[] = [];
  if (entity !== null && isRecord(slice)) {
    const holdings = isRecord(slice.knowledge) && isRecord(slice.knowledge.holdings) && Object.hasOwn(slice.knowledge.holdings, entity) ? slice.knowledge.holdings[entity] : null;
    if (knowledgeTracked(slice) && isRecord(holdings)) facts = Object.keys(holdings).filter((fact) => (CARRIED_KINDS as readonly string[]).includes(parseFactId(fact)?.kind ?? "")).sort();
    const own = isRecord(slice.chars) && Object.hasOwn(slice.chars, entity) ? slice.chars[entity] : null;
    if (isRecord(own) && Array.isArray(own.plans)) plans = own.plans.flatMap((p) => (isRecord(p) && p.status === "open" && typeof p.id === "string" ? [p.id] : []));
  }
  return notes === null && facts.length === 0 && plans.length === 0 ? null : { notes, entity, facts, plans };
}
