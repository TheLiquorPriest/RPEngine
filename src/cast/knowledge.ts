// What a character knows, in one reading for every reader of it (plan §7.1 Knowledge, §7.5, §9.6): the cast's knowledge rows (what
// perceptions, the GM and the Author gave it, and what filing its carried notes carried); what the older minds pack holds that filing
// those notes will carry, marked carried; and the lore secrets it holds, as the pack keeps who holds them. Asked for a character, it
// answers "does she know?" by words or by a secret's id; asked across the cast, who knows a thing. Reads only; it judges nothing.

import type { JsonObject } from "rp-harness/contracts";
import type { ReadContext } from "../engine/registry";
import { factText, trackedHoldings } from "../packs/minds/core/knowledge";
import { readSlice } from "../packs/minds/core/state";
import { type FactId, parseFactId } from "../shared/minds";
import { carriedStatements } from "./carry";
import { datedAt, type CastReading, type CastCall } from "./kit";
import type { CastItem, Character } from "./record";
import { personOfCharacter, secretResolver, worldAt } from "./secrets";

/** What a question about knowledge asks for: words every one of which a statement holds, and/or one secret, by the id the lore shows it by. */
export interface KnowledgeAsk {
  words: readonly string[];
  /** The fact of the secret asked for; null: none asked. */
  fact: FactId | null;
}

/** The world as the call reads it, for the minds' record; null when the chat plays none the store can read. */
export function minds(call: CastCall): Promise<ReadContext | null> {
  return worldAt(call.deps.store, call.scope.user, call.scope.turn ?? null, call.agent.job ?? null, call.scope.chat);
}

/** The question as the call put it: its words, and the fact its secret id names (an id that names none is no question and reads as no fact). */
export async function askOf(call: CastCall, words: readonly string[], secret: string | undefined): Promise<KnowledgeAsk | { none: string }> {
  if (secret === undefined || secret.trim() === "") return { words, fact: null };
  const fact = await secretResolver(call.deps.secretFact, call.scope.user)(secret);
  return fact === null ? { none: secret.trim() } : { words, fact };
}

/** Whether every word is in a text, case ignored. */
const holds = (text: string, words: readonly string[]): boolean => {
  const lower = text.toLowerCase();
  return words.every((w) => lower.includes(w));
};

/** Every text a statement's fields hold, for its words to be looked for in. */
const textsOf = (fields: JsonObject): string =>
  Object.values(fields)
    .flatMap((v) => (typeof v === "string" ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []))
    .join("\n");

/** The kinds of fact a lore secret is: who holds one stays in the pack's shape (plan §7.5). */
const SECRET_KINDS: readonly string[] = ["lore", "wi"];

/**
 * What a character knows, in one reading (plan §7.1, §7.5), for every reader of it alike: the record's own rows of its knowledge (struck
 * ones too, with `struck`), each with its id; then what the older minds pack holds that filing its `minds` notes will carry into rows
 * (`carriedStatements`), each marked `carried` and with no id, until that row exists; then, with `secrets`, the lore secrets it holds as
 * the pack keeps who holds them, each marked `held` with its fact (`secret`, the id the lore shows it by, is the caller's to give). Each
 * that holds every one of `ask.words` (or, asked by a secret, gives that secret). A row is shown as `of.row` shows it, else by its id,
 * its fields, its date and whether it is struck. A holding the pack keeps is read here or as a row,
 * never both: one counts as carried only while no row of it exists, struck or not.
 */
export function knownOf(reading: Pick<CastReading, "record" | "clock">, ctx: ReadContext | null, character: Character, ask: KnowledgeAsk, of: { struck: boolean; secrets: boolean; row?: (row: CastItem) => JsonObject }): JsonObject[] {
  const shown = of.row ?? ((row: CastItem): JsonObject => ({ id: row.id, ...row.fields, ...datedAt(reading.clock, row.at), ...(row.dropped ? { dropped: true } : {}) }));
  const rows = reading.record
    .of(character.id, "knowledge", of.struck)
    .filter((row) => (ask.fact === null || row.fields.secret === ask.fact) && holds(textsOf(row.fields), ask.words))
    .map(shown);
  const carried =
    ask.fact !== null
      ? []
      : carriedStatements(ctx, reading.record, character)
          .statements.filter((s) => holds(textsOf(s.value), ask.words))
          .map((s): JsonObject => ({ ...s.value, ...datedAt(reading.clock, s.at), carried: true }));
  return [...rows, ...carried, ...(of.secrets ? secretsHeld(ctx, character, ask) : [])];
}

/** The lore secrets a character holds, as the pack keeps who holds them (by the world's person it is, `personOfCharacter`): each with its fact, its words, how it was learned, who told it, what they take it to be and how surely, and whom they keep it from. */
function secretsHeld(ctx: ReadContext | null, character: Character, ask: KnowledgeAsk): JsonObject[] {
  if (ctx === null) return [];
  const person = personOfCharacter(ctx, character);
  if (!("id" in person)) return [];
  const slice = readSlice(ctx.state);
  const facts = slice.knowledge?.facts ?? {};
  const nameOf = (id: string): string => ctx.state.entities[id]?.name ?? id;
  return Object.entries(trackedHoldings(slice, person.id))
    .filter(([id]) => SECRET_KINDS.includes(parseFactId(id)?.kind ?? "") && (ask.fact === null || id === ask.fact))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .flatMap(([id, h]): JsonObject[] => {
      const text = factText(ctx.world, facts[id], id);
      if (!holds(`${text}\n${id}`, ask.words)) return [];
      return [{ fact: id, text, learned: h.how, ...(h.by === null ? {} : { told_by: nameOf(h.by) }), belief: h.belief, sure: h.confidence, ...(h.keptFrom === undefined ? {} : { kept_from: h.keptFrom === "everyone" ? "everyone" : h.keptFrom.map(nameOf) }), held: true }];
    });
}

/** Gives each held secret of `known` the id the lore shows it by (`secret`), where the host can say it; the rest as they are. */
export async function secretsShown(call: CastCall, ctx: ReadContext | null, known: readonly JsonObject[]): Promise<JsonObject[]> {
  const shown = call.deps.secretShown;
  return await Promise.all(
    known.map(async (k) => {
      if (k.held !== true || typeof k.fact !== "string" || shown === undefined) return k;
      const id = await shown(call.scope.user, k.fact, ctx?.world.id);
      return id === null ? k : { ...k, secret: id };
    }),
  );
}

/** Who knows a thing: each character the cast holds with what it knows that matches (`knownOf`), each held secret by the id the lore shows it by; those that match nothing are left out. */
export async function whoKnows(call: CastCall, reading: CastReading, characters: readonly Character[], ask: KnowledgeAsk): Promise<JsonObject[]> {
  const ctx = await minds(call);
  const out: JsonObject[] = [];
  for (const character of characters) {
    const known = knownOf(reading, ctx, character, ask, { struck: false, secrets: true });
    if (known.length > 0) out.push({ who: character.name, id: character.id, knows: await secretsShown(call, ctx, known) });
  }
  return out;
}
