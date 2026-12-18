// Fights on an invented world with a combat ruleset of its own: each tool is found by its own words,
// is called, applies (or reads, changing nothing) and answers in full; a fight started while one is
// on changes nothing and is reported.

import { afterEach, describe, expect, test } from "bun:test";
import type { JsonObject } from "rp-harness/contracts";
import type { WorldDoc } from "../../../src/shared/world";
import { FIGHT_TOOLS } from "../../../src/iface/families/fights";
import { dataOf, type Rig, saidNotReported } from "../rig";
import { appliedInFull, descriptions, eachFoundByItsWords, familyRig, opOf, searchByWords, SRC, wordsFromFiles } from "./kit";

const NAMES = FIGHT_TOOLS.map((t) => t.name);
const rigs: Rig[] = [];
afterEach(async () => {
  for (const t of rigs.splice(0)) await t.close?.();
});
async function openRig(edit?: (w: WorldDoc) => void): Promise<Rig> {
  const t = await familyRig(edit);
  rigs.push(t);
  return t;
}

/** Wren against a grey wolf in the common room: hit points, a d20 initiative and an action a turn. */
function fightWorld(w: WorldDoc): void {
  const kind = w.kinds.character;
  if (kind === undefined) throw new Error("no character kind");
  Object.assign(kind.fields, { max_hp: { type: "number", default: 12 }, hp: { type: "number", label: "HP", pool: { max: "max_hp" } }, dex: { type: "number", default: 0 } });
  w.checks.initiative = { id: "initiative", dice: "d20", modifier: "self.dex" };
  w.ruleset = { ...w.ruleset, combat: { initiative: "initiative", economy: { action: { label: "Action" } }, hp: "hp" } } as WorldDoc["ruleset"];
  w.entities.wolf = { id: "wolf", kind: "character", name: "Grey wolf", tier: "background", fields: { place: "common_room", max_hp: 7 }, relations: [] };
}

describe("fights", () => {
  test("every tool is found by a search on its own words, and a fight and initiative by the word", async () => {
    expect(NAMES).toEqual(["fight_start", "fight_read", "fight_end"]);
    await eachFoundByItsWords(NAMES);
    const docs = await descriptions();
    expect(searchByWords("fight", docs)).toContain("fight_start");
    expect(searchByWords("initiative", docs)).toContain("fight_start");
  });

  test("each tool is called, applies, and answers with what changed and how it stands", async () => {
    const t = await openRig(fightWorld);
    const started = await t.call("fight_start", { with: ["Wren"], foes: ["Grey wolf"], ...SRC });
    appliedInFull(started, "engine", false);
    expect(opOf(started).fights).toHaveLength(1);
    expect((await t.s.changes(t.turn.id)).length).toBeGreaterThan(0);

    const changes = (await t.s.changes(t.turn.id)).length;
    const read = await t.call("fight_read", {});
    expect(read.error).toBeUndefined();
    expect(dataOf(read).fights).toHaveLength(1);
    expect((await t.s.changes(t.turn.id)).length).toBe(changes);
    wordsFromFiles(read);

    const ended = await t.call("fight_end", { winner: "party", ...SRC });
    appliedInFull(ended, "engine", false);
    expect(opOf(ended).fights).toHaveLength(0);
    expect((await t.s.changes(t.turn.id)).length).toBeGreaterThan(changes);
  });

  // Several fights run at once and a start naming a fight under way joins it, refusing anyone already in it (f130377fe).
  test("a start naming someone already in the fight is refused in words, and nothing is recorded", async () => {
    const t = await openRig(fightWorld);
    await t.call("fight_start", { with: ["Wren"], foes: ["wolf"], ...SRC });
    const changes = (await t.s.changes(t.turn.id)).length;
    const again = await t.call("fight_start", { with: ["Wren"], foes: ["wolf"], ...SRC });
    expect(again.error).toBe(true);
    expect(JSON.stringify(again.content)).toContain("Wren is in that fight already");
    expect((await t.s.changes(t.turn.id)).length).toBe(changes);
  });

  test("a fight takes its fighters in as recorded: no money or things are made up for them", async () => {
    const t = await openRig(fightWorld);
    const before = Object.keys((await t.s.stateAt(t.turn.id)).state.world.entities).sort();
    appliedInFull(await t.call("fight_start", { with: ["Wren"], foes: ["Grey wolf"], ...SRC }), "engine", false);
    const rows = await t.s.changes(t.turn.id);
    expect(rows.some((r) => r.op === "materialize")).toBe(false);
    expect(Object.keys((await t.s.stateAt(t.turn.id)).state.world.entities).sort()).toEqual(before);
    expect(rows.every((r) => r.source === "prose")).toBe(true);
  });
});
