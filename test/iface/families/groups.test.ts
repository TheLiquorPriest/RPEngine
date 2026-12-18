// Groups on an invented world: each tool is found by its own words, is called, applies (or reads,
// changing nothing) and answers in full; a member admitted twice changes nothing and is reported.

import { afterEach, describe, expect, test } from "bun:test";
import type { JsonObject } from "rp-harness/contracts";
import { GROUP_TOOLS } from "../../../src/iface/families/groups";
import { dataOf, type Rig, saidNotReported } from "../rig";
import { appliedInFull, descriptions, eachFoundByItsWords, familyRig, searchByWords, SRC, wordsFromFiles } from "./kit";

const NAMES = GROUP_TOOLS.map((t) => t.name);
const rigs: Rig[] = [];
afterEach(async () => {
  for (const t of rigs.splice(0)) await t.close?.();
});
async function openRig(): Promise<Rig> {
  const t = await familyRig();
  rigs.push(t);
  return t;
}

describe("groups", () => {
  test("every tool is found by a search on its own words, and a member, a position and who may by the words", async () => {
    expect(NAMES).toEqual(["gm_org", "orgs_who_may"]);
    await eachFoundByItsWords(NAMES);
    const docs = await descriptions();
    expect(searchByWords("member", docs)).toContain("gm_org");
    expect(searchByWords("position", docs)).toContain("gm_org");
    expect(searchByWords("who may", docs)).toContain("orgs_who_may");
  });

  test("each tool is called, applies, and answers with what changed and how it stands", async () => {
    const t = await openRig();
    const world = async () => (await t.s.stateAt(t.turn.id)).state.world;
    const joined = appliedInFull(await t.call("gm_org", { change: { do: "admit", org: "The Lamplighters", who: "Tam", title: "Apprentice", why: "sworn in" }, ...SRC }), "engine");
    expect((joined.changed as JsonObject[]).some((c) => c.at === "entity:tam")).toBe(true);
    expect((await world()).entities.tam?.relations.some((r) => r.type === "member_of" && r.to === "lamplighters")).toBe(true);

    appliedInFull(await t.call("gm_org", { change: { do: "remove", org: "lamplighters", who: "odile", why: "left the watch" }, ...SRC }), "engine");
    expect((await world()).entities.odile?.relations.some((r) => r.type === "member_of" && r.to === "lamplighters")).toBe(false);

    const changes = (await t.s.changes(t.turn.id)).length;
    const asked = await t.call("orgs_who_may", { org: "The Lamplighters", power: "org.govern", who: "Tam" });
    expect(asked.error).toBeUndefined();
    expect(typeof dataOf(asked).may).toBe("boolean");
    expect(Array.isArray(dataOf(asked).holders)).toBe(true);
    expect((await t.s.changes(t.turn.id)).length).toBe(changes);
    wordsFromFiles(asked);
  });

  test("a member admitted twice is applied as nothing and said, with no report", async () => {
    const t = await openRig();
    const r = await t.call("gm_org", { change: { do: "admit", org: "lamplighters", who: "bram", why: "again" }, ...SRC });
    appliedInFull(r, "engine", false);
    saidNotReported(r, "was already so");
  });
});
