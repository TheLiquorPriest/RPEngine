// The situations RPE names for a turn beside its kind and what happened since (`TurnRequest.situations`),
// each once: facts RPE reads of the chat and the turn, never a judgment of the story. The harness matches
// them as it matches the turn's kind, against the config's `stack.added`, an always-on rule's `turns:` and
// a workflow's `situations:`, and hands the lead's briefing each workflow one of them holds; what the lead
// does with it is the guidance's.
//
//   group       the chat is a group's (Lumiverse's chat row says so, as its lore books are read)
//   request     one of the turn's `asked` lines is a panel's press (a Settle now run tells its ask as a
//               `request` item since, which the harness names itself)
//   prefill     the turn's request carries a prefill
//   no-premise  the story record at the turn holds no premise (one struck is none)
//   base-older  the fact `cast.base.older` counts any at the turn
//   growth      the fact `cast.growth.proposed` counts any at the turn

import type { FactValue, Scope } from "../app/host-contracts";
import { groupChat } from "../adapter/lumiverse/books";
import type { LumiverseReads } from "../adapter/lumiverse/reads";
import type { LvChat } from "../adapter/lumiverse/rows";
import type { Store } from "../store";
import { storyAt } from "../story/path";
import { StoryRecord } from "../story/record";

/** The cast's facts a situation is named from. */
export const SITUATION_FACTS = { baseOlder: "cast.base.older", growth: "cast.growth.proposed" } as const;

/** What the situations are read from at a turn's start, before the turn's asks are known. */
export interface SituationReads {
  /** The chat's row as Lumiverse reads it; null where it has none. */
  chat: Pick<LvChat, "metadata"> | null;
  /** The story record at the turn. */
  record: Pick<StoryRecord, "of">;
  /** The values of `SITUATION_FACTS` at the turn, as the facts give them; one the host cannot give now is absent. */
  facts: Readonly<Record<string, FactValue>>;
}

/** What else the turn's request carries that a situation is named from. */
export interface SituationAsks {
  /** One of the turn's `asked` lines is a panel's press. */
  pressed: boolean;
  /** The prefill the request carries, where it carries one. */
  prefill?: string | undefined;
}

/** Reads what the situations are named from, at `scope`'s turn: the chat's row, the story record, and the cast's facts. */
export async function readSituations(deps: { store: Store; reads: Pick<LumiverseReads, "chat">; facts: (scope: Scope, names: string[]) => Promise<Record<string, FactValue>> }, scope: Scope & { turn: string }): Promise<SituationReads> {
  const [chat, facts] = await Promise.all([deps.reads.chat(scope.chat), deps.facts(scope, Object.values(SITUATION_FACTS))]);
  const record = await StoryRecord.read(deps.store, scope.user, await storyAt(deps.store.user(scope.user), scope.chat, scope.turn));
  return { chat, record, facts };
}

/** The situations that hold, each once, in the order the list above names them. */
export function situationsOf(read: SituationReads, asks: SituationAsks): string[] {
  return [
    ...(read.chat !== null && groupChat(read.chat) ? ["group"] : []),
    ...(asks.pressed ? ["request"] : []),
    ...(asks.prefill !== undefined ? ["prefill"] : []),
    ...(read.record.of("premise").length === 0 ? ["no-premise"] : []),
    ...((read.facts[SITUATION_FACTS.baseOlder]?.count ?? 0) > 0 ? ["base-older"] : []),
    ...((read.facts[SITUATION_FACTS.growth]?.count ?? 0) > 0 ? ["growth"] : []),
  ];
}
