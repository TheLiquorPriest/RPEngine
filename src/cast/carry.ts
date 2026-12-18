// What marking a character's `minds` notes filed carries, in the same write as the mark (plan §7.5; `4.md` §10.1): each holding the
// older minds pack has for the person the character is, of a fact that is no lore secret's (`CARRIED_KINDS`), becomes a knowledge row of
// the character, `carried:<character>:<fact>`, with the fact's own words (`factText`), how it was learned, who told it, whether it is
// believed and how surely, whom it is kept from, what it is about and when it was learned; and each plan the pack holds open for that
// person is closed, by the pack's own event (`minds.plan`, dropped, the reason the line `reason_carried` gives). A holding with a row
// already, struck or not, is not carried again, so a second filing writes nothing twice; who holds a lore secret stays in the pack's
// shape, untouched. Only where the person is certain (`mindsCarried`) is anything carried or closed. Nothing of the pack is deleted.

import type { JsonObject } from "rp-harness/contracts";
import type { ReadContext } from "../engine/registry";
import type { Reply } from "../iface/kit";
import type { Stamp } from "../iface/source";
import { factsOf, factText, holdingsOf } from "../packs/minds/core/knowledge";
import { readSlice } from "../packs/minds/core/state";
import type { LedgerEvent } from "../shared/ledger";
import { say } from "../shared/lines";
import { MINDS_EVENTS } from "../shared/minds";
import type { Store } from "../store";
import { carriedItemId } from "./carried";
import type { CastRecord, CastWrite, CastWriter, Character } from "./record";
import { holdingChanges } from "./secrets";
import { CAST_LANE } from "./update";

/** What carried knowledge and the closing of carried plans are recorded with: they come from what the earlier build kept, as the migration's own writes do. */
export const IMPORT_STAMP: Stamp = { source: "import", precision: null, standing: null, cite: null };

/** What filing a character's `minds` notes writes beside its mark: a knowledge row for each holding carried, and the pack's event that closes each open plan. */
export interface MindsCarry {
  writes: CastWrite[];
  events: LedgerEvent[];
}

/** Nothing to carry. */
const NONE: MindsCarry = { writes: [], events: [] };

/** A statement the pack holds that a character knows, as filing carries it into a row: its fields, and the story time it was learned (null: none kept). */
export interface CarriedStatement {
  fact: string;
  value: JsonObject;
  at: number | null;
}

/**
 * What filing `character`'s `minds` notes would carry at the reading `record`, read against the world `ctx` the call reads (none: the
 * chat plays no world the store can read, and nothing is carried), each as its row will hold it: the fact's own words, how it was
 * learned, who told it, whether it is believed and how surely, whom it is kept from and what it is about (by the world's names, and by
 * reference), as `cast_update`'s `knowledge` writes them. What every reading of knowledge shows marked `carried` until the row is
 * written, and what the row then holds, are one.
 */
export function carriedStatements(ctx: ReadContext | null, record: CastRecord, character: Pick<Character, "id">): { entity: string | null; statements: CarriedStatement[] } {
  const pending = record.pending(character.id);
  const entity = pending.entity;
  if (ctx === null || entity === null) return { entity: null, statements: [] };
  const slice = readSlice(ctx.state);
  const held = holdingsOf(slice, entity);
  const facts = factsOf(slice);
  const nameOf = (id: string): string => ctx.state.entities[id]?.name ?? id;
  const statements = pending.facts.flatMap((fact): CarriedStatement[] => {
    const h = held[fact];
    if (h === undefined) return [];
    const about = facts[fact]?.about ?? [];
    const refs = about.filter((id) => ctx.state.entities[id] !== undefined).map((id) => `entity:${id}`);
    const value: JsonObject = {
      text: factText(ctx.world, facts[fact], fact),
      learned: h.how,
      ...(h.by !== null ? { told_by: nameOf(h.by) } : {}),
      belief: h.belief,
      sure: h.confidence,
      ...(h.keptFrom === undefined ? {} : { kept_from: h.keptFrom === "everyone" ? "everyone" : h.keptFrom.map(nameOf) }),
      ...(about.length > 0 ? { about: about.map(nameOf) } : {}),
      ...(refs.length > 0 ? { about_refs: refs } : {}),
    };
    return [{ fact, value, at: Number.isFinite(h.since.at) ? h.since.at : null }];
  });
  return { entity, statements };
}

/**
 * What marking `character`'s `minds` notes filed writes beside the mark (`MindsCarry`): a row of each carried statement, at the story
 * time it was learned (where none was kept, the filing's), and the pack's event that closes each plan it holds open for them, at the
 * reading's story time.
 */
export function mindsCarry(ctx: ReadContext | null, record: CastRecord, character: Pick<Character, "id">): MindsCarry {
  const { entity, statements } = carriedStatements(ctx, record, character);
  if (ctx === null || entity === null) return NONE;
  const writes = statements.map((s): CastWrite => ({ character: character.id, part: "knowledge", item: carriedItemId(character.id, s.fact), value: s.value, ...(s.at !== null ? { at: s.at } : {}), stamp: IMPORT_STAMP }));
  const reason = say("reason_carried");
  const events = record.pending(character.id).plans.map((plan): LedgerEvent => ({ type: MINDS_EVENTS.plan, data: { entity, plan, status: "dropped", at: ctx.state.clock, reason } }));
  return { writes, events };
}

/** Records the pack's events of a carry where `writer` writes, as changes of the cast's lane: on its turn, or of its job, or as the player's own. */
export function recordCarried(store: Store, writer: CastWriter, events: readonly LedgerEvent[]): void {
  if (events.length === 0) return;
  const u = store.user(writer.user);
  u.record(u.writeTarget({ chat: writer.chat ?? "", turn: writer.turn, job: writer.job }), holdingChanges(events, CAST_LANE, writer.agent ?? writer.by ?? "", writer.job).map((c) => ({ ...c, ...IMPORT_STAMP })));
}

/** Says, in a filing's answer, how many statements it carried into `who`'s knowledge and how many of their plans it closed; nothing where it did neither. */
export function carriedLines(reply: Reply, who: string, carry: MindsCarry): void {
  const counted = (count: number): { count: number; one?: true } => ({ count, ...(count === 1 ? { one: true } : {}) });
  if (carry.writes.length > 0) reply.line("carried_knowledge", { who, ...counted(carry.writes.length) });
  if (carry.events.length > 0) reply.line("carried_plans", { who, ...counted(carry.events.length) });
}
