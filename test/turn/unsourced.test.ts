// `turn.recorded` counts only what an agent's own call wrote: RPE's own record of the knowledge switch, which
// names no source and no agent, is not a thing the turn's agents recorded. As of 4.66, sourceless and unchecked
// marks (`unsourced.writes` fact and `"unsourced"` / `"unchecked"` unsettled flags) are removed: writes without
// a source are not flagged unsettled, while reported and unapplied writes remain unsettled.

import { describe, expect, test } from "bun:test";
import type { AgentRef } from "../../src/shared/host-contracts";
import { KNOWLEDGE_BY, KNOWLEDGE_LANE } from "../../src/lore";
import { MINDS_EVENTS } from "../../src/shared/minds";
import { turnFacts } from "../../src/turn/facts";
import { CHAT, openBench, USER } from "../cast/rig";

const AUTHOR: AgentRef = { id: "author-1", definition: "author" };
const GM: AgentRef = { id: "gm-1", definition: "gm", parent: "author-1" };

describe("turn.recorded and removal of unsourced marks (4.66)", () => {
  test("unsourced.writes is no longer declared, and turn.recorded counts only agents' own writes", async () => {
    const b = await openBench();
    const turn = await b.t.begin();
    // RPE records the knowledge switch and threshold at the turn's start, by itself and with no source.
    const value = { type: MINDS_EVENTS.knowledge, data: { on: true, threshold: 0.8 } };
    await b.t.writes.run(() => b.t.store.user(USER).record(b.t.store.user(USER).writeTarget({ chat: CHAT, turn: turn.id }), [{ lane: KNOWLEDGE_LANE, op: MINDS_EVENTS.knowledge, value, by: KNOWLEDGE_BY }]));
    // The Author casts Bram, the GM casts Odile, neither naming a source.
    await b.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }] }, turn.id, AUTHOR);
    await b.call("cast_update", { operations: [{ op: "cast", who: "Odile", as: "supporting" }] }, turn.id, GM);
    const changes = await b.t.store.user(USER).changes(turn.id);

    const facts = turnFacts(b.t.store, { runs: () => [], stopped: () => 0, story: async () => ({ from: "lumiverse", newest: "directive" }), told: () => new Set(), unanswered: () => [] });
    expect(facts.defs.some((d) => d.name === "unsourced.writes")).toBe(false);
    const scope = { user: USER, chat: CHAT, session: "s-1", turn: turn.id };
    const whole = await facts.read(scope, ["unsourced.writes", "turn.recorded"]);
    expect(whole["unsourced.writes"]).toBeUndefined();
    expect(whole["turn.recorded"]).toEqual({ count: changes.filter((c) => c.handle !== null).length });
    expect(changes.length).toBeGreaterThan(changes.filter((c) => c.handle !== null).length);
  });

  test("unsettledOf no longer flags sourceless changes as unsettled", async () => {
    const b = await openBench();
    const u = b.t.store.user(USER);
    const turn = await b.t.begin();
    const value = { type: MINDS_EVENTS.knowledge, data: { on: true, threshold: 0.8 } };
    await b.t.writes.run(() => u.record(u.writeTarget({ chat: CHAT, turn: turn.id }), [{ lane: KNOWLEDGE_LANE, op: MINDS_EVENTS.knowledge, value, by: KNOWLEDGE_BY }]));
    await b.t.writes.run(() => u.record(u.writeTarget({ chat: CHAT, turn: turn.id }), [{ lane: KNOWLEDGE_LANE, op: MINDS_EVENTS.knowledge, value, by: "migration" }]));
    await b.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }] }, turn.id, AUTHOR);
    await b.call("cast_update", { operations: [{ op: "cast", who: "Odile", as: "supporting" }] }, turn.id, GM);
    const tied = await b.t.tie(turn);
    await b.t.writes.run(() => u.record(u.writeTarget({ chat: CHAT, turn: null, job: null }), [{ lane: KNOWLEDGE_LANE, op: MINDS_EVENTS.knowledge, value, by: "player" }]));

    const listed = await u.unsettledOf(CHAT, tied.id);
    expect(listed).toEqual([]);
  });
});
