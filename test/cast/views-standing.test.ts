// A standing character's views of what is new (plan 3.2 §6.2): what reached the character since the stretch its session goes on from,
// and who is with it as the world lets it see them. Each is the character's alone: nothing another character perceived, nothing said
// out of its hearing, nothing of the omniscient side's account, and nobody the world hides from it. Played on the cast's invented chat;
// every name and word here is made up.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { TemplatePart } from "../../src/app/guidance";
import type { AgentRef } from "../../src/shared/host-contracts";
import type { JsonObject } from "rp-harness/contracts";
import { CAST_START_DEFAULTS } from "../../src/cast/kit";
import { type CastViewInput, type CastViewName, castViews } from "../../src/cast/views";
import type { WorldDoc } from "../../src/shared/world";
import { WORLD_STATE_DEFAULTS } from "../../src/store/world-state";
import { inventedWorld } from "../store/fixtures";
import { type Bench, CHAT, dataOf, openBench, shippedLayouts, tokensOf, USER } from "./rig";

let layouts: Partial<Record<CastViewName, TemplatePart>> = {};
let dispose = (): void => undefined;

beforeAll(async () => {
  ({ layouts, dispose } = await shippedLayouts());
});

afterAll(() => dispose());

const BRAM: AgentRef = { id: "bram-1", definition: "character", plays: "Bram" };
const MISSED = "MISSED-SENTINEL the courier palmed the second seal";
const VERDICT = "VERDICT-SENTINEL Wren tells it straight";

interface Played {
  b: Bench;
  /** The three turns, oldest first. */
  turns: string[];
  /** Bram's perceptions by name: one on the first turn, one on the second before its stretch began and one after, one on the third. */
  p: { first: string; before: string; after: string; third: string };
}

/**
 * Three turns, Bram and Wren cast. On the first, Wren alone hears something said at the door; on the second, Bram's stretch begins at
 * 250, the keeper writing one of his perceptions before it and one after; on the third, Bram perceives what Wren told him and Odile,
 * in the cellar, what Bram never heard.
 */
async function played(): Promise<Played> {
  let now = 100;
  const b = await openBench({ tokens: tokensOf, now: () => now });
  const turns: string[] = [];
  const perceive = async (turn: string, who: string, content: string, more: JsonObject = {}): Promise<string> => {
    const r = await b.call("perceive", { perceptions: [{ who, reach: "whole", content, ...more }] }, turn);
    expect(r.error).toBeUndefined();
    return String(((dataOf(r).perceptions as JsonObject[])[0] as JsonObject).id);
  };
  const one = await b.t.begin();
  expect((await b.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }, { op: "cast", who: "Wren", as: "principal" }] }, one.id)).error).toBeUndefined();
  const first = await perceive(one.id, "Bram", "FIRST the rain came in under the door.");
  await perceive(one.id, "Wren", "WREN-ONLY a voice at the back door asked for the courier by name.");
  await b.t.tie(one);
  turns.push(one.id);

  const two = await b.t.begin();
  now = 200;
  const before = await perceive(two.id, "Bram", "BEFORE Wren set her satchel on the bar.");
  now = 300;
  const after = await perceive(two.id, "Bram", "AFTER Wren asked for a room facing the road.", { moment: "Asking for a room", knows: ["Wren means to stay the night."] });
  await b.t.tie(two);
  turns.push(two.id);

  const three = await b.t.begin();
  now = 400;
  const third = await perceive(three.id, "Bram", "THIRD Wren said the letter was for the reeve.", { told_by: "Wren", missed: MISSED, reliability: VERDICT });
  await perceive(three.id, "Odile", "ODILE-ONLY the cellar key turned twice in the lock.");
  await b.t.tie(three);
  turns.push(three.id);
  return { b, turns, p: { first, before, after, third } };
}

function input(b: Bench, more: Partial<CastViewInput> = {}): CastViewInput {
  return { store: b.t.store, user: USER, chat: CHAT, turn: null, character: "Bram", present: ["Bram", "Wren"], sources: b.t.shelf.reader, layouts, tokens: tokensOf, ...more };
}

const own = (sizes: Partial<NonNullable<CastViewInput["own"]>> = {}): NonNullable<CastViewInput["own"]> => ({ plays: "Bram", ...CAST_START_DEFAULTS, foldTokens: WORLD_STATE_DEFAULTS.foldTokens, ...sizes });

async function since(b: Bench, more: Partial<CastViewInput>): Promise<string> {
  return (await castViews(["perceived-since"], input(b, { own: own(), ...more })))[0]?.text ?? "";
}

/** Whatever no view of Bram's may hold: what others alone perceived, and the omniscient side's account. */
const NEVER = ["WREN-ONLY", "ODILE-ONLY", MISSED, VERDICT];

describe("perceived-since", () => {
  test("from a stretch: what was written under a later turn, and under the stretch's own turn after it began; never what reached others", async () => {
    const { b, turns, p } = await played();
    const text = await since(b, { since: turns[1] ?? "", sinceAt: 250 });
    expect(text).toStartWith("### What has reached you since you last worked");
    for (const id of [p.after, p.third]) expect(text).toContain(`[${id}]`);
    for (const id of [p.first, p.before]) expect(text).not.toContain(`[${id}]`);
    expect(text).toContain("- What reached you: THIRD Wren said the letter was for the reeve.");
    expect(text).toContain("- Told by Wren");
    expect(text.indexOf(`[${p.after}]`)).toBeLessThan(text.indexOf(`[${p.third}]`));
    for (const never of NEVER) expect(text).not.toContain(never);
  });

  test("a first stretch, a stretch with no time, and one the line no longer holds", async () => {
    const { b, turns, p } = await played();
    const all = [p.first, p.before, p.after, p.third];
    const first = await since(b, {});
    expect(first).toStartWith("### What has reached you that you have not taken in");
    for (const id of all) expect(first).toContain(`[${id}]`);
    // No time said: everything under the stretch's own turn is new, since nothing says the stretch saw it.
    const untimed = await since(b, { since: turns[1] ?? "", sinceAt: null });
    for (const id of [p.before, p.after, p.third]) expect(untimed).toContain(`[${id}]`);
    expect(untimed).not.toContain(`[${p.first}]`);
    const gone = await since(b, { since: "a-turn-no-line-holds", sinceAt: 250 });
    for (const id of all) expect(gone).toContain(`[${id}]`);
    for (const text of [first, untimed, gone]) for (const never of NEVER) expect(text).not.toContain(never);
  });

  test("its own session: the newest whole within its size, a line each for the rest with the call that opens it, and those not listed counted", async () => {
    const { b, p } = await played();
    const text = await since(b, { own: own({ newlyPerceivedTokens: 60 }) });
    expect(text).toContain(`[${p.third}] `);
    expect(text).toContain("THIRD Wren said");
    expect(text).not.toContain("AFTER Wren asked");
    expect(text).toMatch(/^Not shown here: 3 earlier perceptions, \d+ tokens\. self_read reads one whole: part perceptions, id and its id\.$/m);
    expect(text).toMatch(new RegExp(`^- \\[${p.after}\\] \\d+ tokens, Asking for a room: Wren means to stay the night\\.$`, "m"));
    expect(text).toMatch(new RegExp(`^- \\[${p.first}\\] \\d+ tokens$`, "m"));
    const brought = dataOf(await b.call("self_read", { part: "perceptions", id: p.after }, null, BRAM)).perceptions as JsonObject[];
    expect(brought.map((x) => x.id)).toEqual([p.after]);

    // An outline's size that holds no line: all of the rest counted, with the call that reads them.
    const tight = await since(b, { own: own({ newlyPerceivedTokens: 60 }), settings: { outlineTokens: 0 } });
    expect(tight).toContain(`- Before those listed here: 3 perceptions, `);
    expect(tight).toContain(`self_read reads them: part perceptions, id ${p.first}, to ${p.after}.`);
    expect(tight).not.toContain(`- [${p.after}]`);
    for (const given of [text, tight]) for (const never of NEVER) expect(given).not.toContain(never);
  });
});

/** The invented world with what one person may see of another: a description anyone sees, a vow nobody but the GM does; Shade, whom the world hides, in the common room; a letter on Wren nobody sees; and Corvin, a stranger to Bram, shown only to those who know him, with a lantern anyone sees and a home that would say who he is. */
function seenWorld(): WorldDoc {
  const world = inventedWorld();
  world.kinds.character = { ...world.kinds.character, id: "character", label: "Character", extends: "person", fields: { description: { type: "text", label: "Looks", visibility: "public" }, vow: { type: "text", label: "Vow", visibility: "secret" } } } as WorldDoc["kinds"][string];
  const wren = world.entities.wren;
  if (wren !== undefined) wren.fields = { ...wren.fields, vow: "VOW-SENTINEL to burn the letter unread" };
  world.entities.shade = { id: "shade", kind: "character", name: "Shade", tier: "background", visibility: "secret", fields: { place: "common_room", description: "SHADE-SENTINEL a figure in the rafters" }, relations: [] } as WorldDoc["entities"][string];
  world.entities.letter = { id: "letter", kind: "item", name: "LETTER-SENTINEL Sealed letter", tier: "background", visibility: "secret", fields: {}, relations: [{ type: "in", to: "wren" }] } as WorldDoc["entities"][string];
  world.entities.corvin = { id: "corvin", kind: "character", name: "CORVIN-SENTINEL", tier: "background", visibility: "known_by", fields: { place: "common_room", home: "lamp_ladle", description: "A tall man in a tar-black coat.", vow: "VOW-SENTINEL to find the courier" }, relations: [] } as WorldDoc["entities"][string];
  world.entities.lantern = { id: "lantern", kind: "item", name: "Hooded lantern", tier: "background", fields: {}, relations: [{ type: "in", to: "corvin" }] } as WorldDoc["entities"][string];
  return world;
}

test("stakes omit hidden game fields, unseen and absent ties, and anyone else's record", async () => {
  const world = seenWorld();
  world.realism.levels.sheets = 4;
  world.kinds.character!.fields.conditions = { type: "list", label: "Conditions", visibility: "secret" };
  world.entities.wren!.fields.conditions = [{ id: "curse", label: "Hidden curse" }];
  world.entities.acct_wren!.visibility = "secret";
  const b = await openBench({}, world);
  const wren = { id: "wren-1", definition: "character", plays: "Wren" };
  const read = input(b, { character: "Wren", own: own({ plays: "Wren" }), present: ["Wren", "Shade", "CORVIN-SENTINEL", "Bram"] });
  const turn = await b.t.begin();
  expect((await b.call("cast_update", { operations: [{ op: "cast", who: "Wren", as: "principal" }, { op: "cast", who: "Bram", as: "principal" }] }, turn.id)).error).toBeUndefined();
  expect((await b.call("mind_set", { entries: [{ kind: "want", text: "Bram alone knows this" }] }, turn.id, BRAM)).error).toBeUndefined();
  const relationships = ["Shade", "CORVIN-SENTINEL", "Odile"].map((withWho) => ({ with: withWho, text: "I want the key back" }));
  expect((await b.call("relate", { relationships }, turn.id, wren)).error).toBeUndefined();
  await b.t.tie(turn);
  expect(await castViews(["stakes"], read)).toEqual([]);
  expect(await castViews(["stakes"], { ...read, character: "Bram" })).toEqual([]);

  const next = await b.t.begin();
  const text = "Press for the toll " + "again ".repeat(80);
  expect((await b.call("mind_set", { entries: [
    { kind: "want", text: "Meet at the quay", about: ["Bram North"] }, { kind: "plan", text, about: ["Bram"] },
  ] }, next.id, wren)).error).toBeUndefined();
  await b.t.tie(next);
  const [view] = await castViews(["stakes"], read);
  expect(view?.text.split("\n")).toEqual([
    "### Personal stakes and material pressure (Wren)",
    `- Stakes: ${text.slice(0, 79).trimEnd()}… · Meet at the quay`,
    `- Friction here: ${("Bram: " + text).slice(0, 79).trimEnd()}…`,
  ]);
});

describe("present", () => {
  test("who is here, by name and casting, with what Bram can see of them; a stranger unnamed; nobody absent, hidden or of Bram's own", async () => {
    const b = await openBench({ tokens: tokensOf }, seenWorld());
    const turn = await b.t.begin();
    expect((await b.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }, { op: "cast", who: "Wren", as: "principal" }, { op: "cast", who: "Odile", as: "supporting" }, { op: "cast", who: "CORVIN-SENTINEL", as: "extra" }] }, turn.id)).error).toBeUndefined();
    // What is in Wren's own record and mind: none of it is Bram's to see.
    expect((await b.call("perceive", { perceptions: [{ who: "Wren", reach: "whole", content: "WREN-ONLY Odile's lantern went out in the cellar." }] }, turn.id)).error).toBeUndefined();
    await b.t.tie(turn);
    const [view] = await castViews(["present"], input(b, { present: ["Bram", "Wren", "CORVIN-SENTINEL", "Shade", "Pell"], own: own() }));
    const text = view?.text ?? "";
    expect(text).toStartWith("### Who is here with you");
    // What the world shows anyone of Wren: her public fields, each by its label, a reference by the name of what it names.
    expect(text).toContain("\n\nWren (principal)\n");
    expect(text).toMatch(/^- Looks: A courier with mud on her boots\.$/m);
    expect(text).toMatch(/^- Home: The Lamp and Ladle$/m);
    expect(text).toMatch(/^- On them: Grey cloak, Coin purse, Satchel$/m);
    // Corvin, whom the world does not hide and Bram does not know: someone there, by his description and what can be seen on him, and nothing that says who he is.
    expect(text).toContain("\n\nSomeone you do not know\n- Looks: A tall man in a tar-black coat.\n- On them: Hooded lantern\n\nPell");
    // A name the world holds nobody for: the stage named them, so they are given by name alone.
    expect(text).toMatch(/\n\nPell$/);
    // Bram himself, Odile who is not here, Shade whom the world hides, the letter nobody sees, Wren's vow and her mind: none of them.
    for (const never of ["Keeps the inn.", "Odile", "Shade", "SHADE-SENTINEL", "LETTER-SENTINEL", "VOW-SENTINEL", "WREN-ONLY", "CORVIN-SENTINEL", "extra"]) expect(text).not.toContain(never);
  });
});
