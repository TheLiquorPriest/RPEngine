// What marking a character's `minds` notes filed carries, in the same write as the mark (plan §7.5; `4.md` §10.1): each holding the
// older minds pack has for the person the character is, of a fact that is no lore secret's (`CARRIED_KINDS`), becomes a knowledge row of
// the character, `carried:<character>:<fact>`, with the fact's own words (`factText`), how it was learned, who told it, whether it is
// believed and how surely, whom it is kept from, what it is about and when it was learned; and each plan the pack holds open for that
// person is closed, by the pack's own event (`minds.plan`, dropped, the reason the line `reason_carried` gives). A holding with a row
// already, struck or not, is not carried again, so a second filing writes nothing twice; who holds a lore secret stays in the pack's
// shape, untouched. Only where the person is certain (`mindsCarried`) is anything carried or closed. Nothing of the pack is deleted.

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

/**
 * What marking `character`'s `minds` notes filed carries at the reading `record` is, read against the world `ctx` the call reads (none:
 * the chat plays no world the store can read, and nothing is carried). A row's story time is its holding's, when it was learned; the
 * plans close at the reading's story time.
 */
export function mindsCarry(ctx: ReadContext | null, record: CastRecord, character: Pick<Character, "id">): MindsCarry {
  const pending = record.pending(character.id);
  const entity = pending.entity;
  if (ctx === null || entity === null) return NONE;
  const slice = readSlice(ctx.state);
  const held = holdingsOf(slice, entity);
  const facts = factsOf(slice);
  const nameOf = (id: string): string => ctx.state.entities[id]?.name ?? id;
  const writes = pending.facts.flatMap((fact): CastWrite[] => {
    const h = held[fact];
    if (h === undefined) return [];
    const about = facts[fact]?.about ?? [];
    const refs = about.filter((id) => ctx.state.entities[id] !== undefined).map((id) => `entity:${id}`);
    const value = {
      text: factText(ctx.world, facts[fact], fact),
      learned: h.how,
      ...(h.by !== null ? { told_by: nameOf(h.by) } : {}),
      belief: h.belief,
      sure: h.confidence,
      ...(h.keptFrom === undefined ? {} : { kept_from: h.keptFrom === "everyone" ? "everyone" : h.keptFrom.map(nameOf) }),
      ...(about.length > 0 ? { about: about.map(nameOf) } : {}),
      ...(refs.length > 0 ? { about_refs: refs } : {}),
    };
    return [{ character: character.id, part: "knowledge", item: carriedItemId(character.id, fact), value, ...(Number.isFinite(h.since.at) ? { at: h.since.at } : {}), stamp: IMPORT_STAMP }];
  });
  const reason = say("reason_carried");
  const events = pending.plans.map((plan): LedgerEvent => ({ type: MINDS_EVENTS.plan, data: { entity, plan, status: "dropped", at: ctx.state.clock, reason } }));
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
