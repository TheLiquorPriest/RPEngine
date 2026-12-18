// The situations RPE names for a turn (src/turn/situations.ts): each is named exactly where the fact it is
// read from holds, and only there. Every name is invented.

import { describe, expect, test } from "bun:test";
import type { FactValue } from "../../src/shared/host-contracts";
import type { StoryAt } from "../../src/story/path";
import { type StoryItem, StoryRecord } from "../../src/story/record";
import { SITUATION_FACTS, type SituationReads, situationsOf } from "../../src/turn/situations";

const AT = { chat: "chat-gannet", turn: "t-2", turns: ["t-1"], order: new Map([["t-1", 0]]), messages: [], number: () => null } as unknown as StoryAt;

function premise(dropped: boolean): StoryItem {
  return { part: "premise", id: "premise", fields: { text: "A lamp keeper on a sea of fog." }, opened: "t-1", touched: "t-1", closedBy: null, dropped, rows: [] };
}

/** A chat with a premise, not a group's, with no fact counting: no situation of RPE's holds. */
function quiet(also: Partial<SituationReads> = {}): SituationReads {
  return { chat: { metadata: {} }, record: new StoryRecord(AT, { items: { premise: premise(false) } }), facts: {}, ...also };
}

const counted = (count: number): FactValue => ({ count, names: count === 0 ? [] : ["Wren Hale"] });

describe("the situations a turn names", () => {
  test("none where no fact holds", () => {
    expect(situationsOf(quiet(), { pressed: false })).toEqual([]);
    expect(situationsOf(quiet({ chat: null, facts: { [SITUATION_FACTS.baseOlder]: counted(0), [SITUATION_FACTS.growth]: counted(0) } }), { pressed: false })).toEqual([]);
  });

  test("group: the chat's row marks it a group's, as true or as 1", () => {
    expect(situationsOf(quiet({ chat: { metadata: { group: true, character_ids: ["char-wren", "char-oss"] } } }), { pressed: false })).toEqual(["group"]);
    expect(situationsOf(quiet({ chat: { metadata: { group: 1 } } }), { pressed: false })).toEqual(["group"]);
    expect(situationsOf(quiet({ chat: { metadata: { group: false, character_ids: ["char-wren"] } } }), { pressed: false })).toEqual([]);
  });

  test("request and prefill: a panel's press among the asked lines; a prefill the request carries, even an empty one", () => {
    expect(situationsOf(quiet(), { pressed: true })).toEqual(["request"]);
    expect(situationsOf(quiet(), { pressed: false, prefill: "Wren lifts the lamp" })).toEqual(["prefill"]);
    expect(situationsOf(quiet(), { pressed: false, prefill: "" })).toEqual(["prefill"]);
    expect(situationsOf(quiet(), { pressed: false, prefill: undefined })).toEqual([]);
  });

  test("no-premise: the story record holds none, or only one struck", () => {
    expect(situationsOf(quiet({ record: new StoryRecord(AT) }), { pressed: false })).toEqual(["no-premise"]);
    expect(situationsOf(quiet({ record: new StoryRecord(AT, { items: { premise: premise(true) } }) }), { pressed: false })).toEqual(["no-premise"]);
  });

  test("base-older and growth: their facts count any at the turn", () => {
    expect(situationsOf(quiet({ facts: { [SITUATION_FACTS.baseOlder]: counted(1) } }), { pressed: false })).toEqual(["base-older"]);
    expect(situationsOf(quiet({ facts: { [SITUATION_FACTS.growth]: counted(2) } }), { pressed: false })).toEqual(["growth"]);
  });

  test("every one that holds, each once", () => {
    const all = quiet({ chat: { metadata: { group: true } }, record: new StoryRecord(AT), facts: { [SITUATION_FACTS.baseOlder]: counted(1), [SITUATION_FACTS.growth]: counted(1) } });
    expect(situationsOf(all, { pressed: true, prefill: "Wren" })).toEqual(["group", "request", "prefill", "no-premise", "base-older", "growth"]);
  });
});
