// `fight.open` and `scene.aboard`, the facts a rule names to put a skill before an agent when a fight is on or someone rides in a vehicle
// (item 5, C7): counted from the world's state at the chat's head, or as a turn left it, on a starter world with its people. Each is
// listed with its words where the Rules page lists facts (`turnFacts`' own list, which RPE gives the harness), and each reads 0 for a chat
// the store does not know. Every name is invented or the starter's.

import { describe, expect, test } from "bun:test";
import type { AgentRef } from "../../src/shared/host-contracts";
import type { LedgerEvent } from "../../src/shared/ledger";
import { turnFacts } from "../../src/turn/facts";
import { CHAT, USER } from "../play/bed";
import { event, type Rig, rig } from "../play/undo-rig";

/** Port Alder's pickup, standing at its own place, and the person the starter makes the player character. */
const TRUCK = "pov_truck";
const POV = "pov";
const DANNY = "danny_okafor";

const facts = (r: Rig) => turnFacts(r.store, { runs: () => [], stopped: () => 0, story: async () => ({ from: "lumiverse", newest: "directive" }), told: () => new Set(), unanswered: () => [] });
const readOf = async (r: Rig, chat = CHAT) => (await facts(r).read({ user: USER, chat, session: "s-1" }, ["fight.open", "scene.aboard"])) as Record<string, { count: number }>;
const link = (from: string): LedgerEvent => ({ type: "link", rel: "in", from, to: TRUCK }) as unknown as LedgerEvent;

describe("the two facts are listed with their words", () => {
  test("fight.open and scene.aboard are among the turn lane's facts, each saying what it counts", async () => {
    const r = await rig(POV);
    const listed = facts(r).defs.filter((d) => d.name === "fight.open" || d.name === "scene.aboard");
    expect(listed.map((d) => d.name)).toEqual(["fight.open", "scene.aboard"]);
    for (const d of listed) expect(d.counts.length).toBeGreaterThan(20);
  });
});

describe("fight.open", () => {
  test("is 0 where no fight is on, 1 while one is under way", async () => {
    const r = await rig(POV);
    expect((await readOf(r))["fight.open"]).toEqual({ count: 0 });
    const fighters = [
      { id: POV, side: "party", init: 10, left: {} },
      { id: DANNY, side: "foes", init: 5, left: {} },
    ];
    await r.record([event("combat.start", { encounter: "e1", place: null, order: fighters })]);
    expect((await readOf(r))["fight.open"]).toEqual({ count: 1 });
  });

  test("is 0 for a chat the store does not know", async () => {
    const r = await rig(POV);
    expect((await readOf(r, "chat-unmet"))["fight.open"]).toEqual({ count: 0 });
  });

  test("read for an agent in a job, counts the world of that job's own run; read for the turn's agent, or for none, the turn's", async () => {
    const r = await rig(POV);
    const turn = await r.writes.run(() => r.s.beginTurn({ chat: CHAT, kind: "normal" }), "a turn");
    const fighters = [
      { id: POV, side: "party", init: 10, left: {} },
      { id: DANNY, side: "foes", init: 5, left: {} },
    ];
    const start = event("combat.start", { encounter: "e1", place: null, order: fighters });
    await r.writes.run(() => r.s.record(r.s.writeTarget({ chat: CHAT, turn: turn.id, job: "j-1" }), [{ lane: "engine", op: start.type, value: start as never, by: "gm", source: "prose" }]), "the job's change");
    const read = async (agent?: AgentRef) => ((await facts(r).read({ user: USER, chat: CHAT, session: "s-1", turn: turn.id }, ["fight.open"], agent)) as Record<string, { count: number }>)["fight.open"];
    expect(await read({ id: "gm-1", definition: "gm", job: "j-1" })).toEqual({ count: 1 });
    expect(await read({ id: "gm-1", definition: "gm" })).toEqual({ count: 0 });
    expect(await read()).toEqual({ count: 0 });
  });
});

describe("scene.aboard", () => {
  test("counts the people of the scene who are in a vehicle, the player's character among them, and not one standing beside it", async () => {
    const r = await rig(POV);
    expect((await readOf(r))["scene.aboard"]).toEqual({ count: 0 });
    // The player character rides in the pickup: the scene is where it stands.
    await r.record([link(POV)]);
    expect((await readOf(r))["scene.aboard"]).toEqual({ count: 1 });
    // Danny comes to the pickup's place on foot: in the scene, aboard nothing.
    const place = r.world().entities[TRUCK]?.fields.place;
    await r.record([{ type: "set", entity: DANNY, field: "place", value: place } as unknown as LedgerEvent]);
    expect((await readOf(r))["scene.aboard"]).toEqual({ count: 1 });
    // He climbs in.
    await r.record([link(DANNY)]);
    expect((await readOf(r))["scene.aboard"]).toEqual({ count: 2 });
  });

  test("is 0 for a chat the store does not know", async () => {
    const r = await rig(POV);
    expect((await readOf(r, "chat-unmet"))["scene.aboard"]).toEqual({ count: 0 });
  });
});
