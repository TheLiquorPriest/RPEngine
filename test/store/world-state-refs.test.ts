// The world state's "Changed last turn" lines carry, beside the names of what each lane touched, the refs of the levels so named, for
// the World page to open one by; and the block the Author is given is word for word what it was before they did: the text of a
// recorded state, held here whole (a fact's id, which is made afresh in each run, stands as f-ID).

import { describe, expect, test } from "bun:test";
import { factStore } from "../../src/store/facts";
import type { ChangeInput } from "../../src/store/types";
import { worldState } from "../../src/store/world-state";
import { engine, pay, play, POV, SHIPPED_LAYOUT, testStore } from "./fixtures";

/** The block's text for the state below, as the briefing gave it before the changed lines carried refs. */
const RECORDED: string = "### At hand\n\nThe Common Room [common_room] (place) — 2 people (Bram, Wren), 4 things, 1 record, 1 open, changed turn 1\n  · time: Sat 1 Mar 2031, 8:00 AM (calendar, from Hollow Vale)\n  · weather: rain (weather, from The vale's weather)\n  · time zone: Europe/London (from Hollow Vale)\n  · description: Smoky and loud.\n  · owner: bram (from The Lamp and Ladle)\n  · law: the watch's rules (from Thornbury)\n  · curfew: midnight (from Thornbury)\n  · region: region_vale (from Hollow Vale)\n  · currency: USD ($) (economy, from The Hollow Vale)\n  Bram [bram] (Character)\n    · tier: Leads\n    · member_of: The Lamplighters (warden)\n    · place: common_room\n    · description: Keeps the inn.\n  Wren [wren] (Character) — 4 things, 1 record, 1 open, changed turn 1\n    · tier: Leads\n    · coin: $12.00 (economy)\n    · place: common_room\n    · home: lamp_ladle\n    · description: A courier with mud on her boots.\n    · mood: \"on edge\" (vague, turn 1) [f-ID]\n    Coin purse [purse] (Container) — 1 record, changed turn 1\n      · tier: Background\n      · in: Wren\n      Wren's coin [acct_wren] (Account) — changed turn 1\n        · tier: Background\n        · posted: -$0.75 (economy)\n        · in: Coin purse\n        · owners: [{\"party\":\"wren\",\"role\":\"owner\"}]\n        · product: cash\n        · opening: 1200\n    Grey cloak [cloak] (Item, worn)\n      · tier: Background\n      · in: Wren\n      · worn_by: Wren\n    Satchel [satchel] (Container) — 1 thing\n      · tier: Background\n      · in: Wren\n      Knife [knife] (Item)\n        · tier: Background\n        · in: Satchel\nTam [tam] (Character)\n  · tier: Background\n  · place: market_square\n  · law: the watch's rules (from Thornbury)\n  · curfew: midnight (from Thornbury)\n  · region: region_vale (from Hollow Vale)\n  · currency: USD ($) (economy, from The Hollow Vale)\n\n### Above it\n\nThe Lamp and Ladle [lamp_ladle] (place) — 3 people (Bram, Wren, Odile), 5 things, 2 places, 1 record, 1 open, changed turn 1, note: busier than usual\n  · weather: rain (weather, from The vale's weather)\n  · owner: bram\n  · description: A crooked inn.\nThornbury [thornbury] (place) — 4 people (Bram, Wren, Odile), 6 things, 4 places, 1 record, 1 open, changed turn 1\n  · weather: rain (weather, from The vale's weather)\n  · law: the watch's rules\n  · curfew: midnight\n  · tags: town\nHollow Vale [vale] (place) — 4 people (Bram, Wren, Odile), 6 things, 6 places, 1 record, 1 open, changed turn 1\n  · weather: rain (weather, from The vale's weather)\n  · time zone: Europe/London\n  · region: region_vale\n  · law: the Vale charter\n  · description: A wet green valley.\nThe Hollow Vale [world] (world) — 4 people (Bram, Wren, Odile), 6 things, 7 places, 1 group, 2 records, 1 open, changed turn 1\n  · time: Sat 1 Mar 2031, 8:00 AM (calendar)\n  · time zone: Europe/London\n  · currency: USD ($)\nMarket Square [market_square] (place) — 1 person, 1 thing\n  · weather: rain (weather, from The vale's weather)\n\n### Around it\n\nThe Cellar [cellar] (place) — 1 person (Odile), 1 thing\n\n### The rest of the world, in outline\n\nRealism: custom. Levels (0 off, 1 narrative, 2 simple, 3 detailed, 4 simulation): money 1, gear 1, vehicles 1, cast life 1, relationships 1, space 2, calendar 2, weather 2, sheets 1.\nHollow Vale [vale] (place) — 4 people (Bram, Wren, Odile), 6 things, 6 places, 1 record, 1 open, changed turn 1\n  The Far Road [far_road] (place)\n  Thornbury [thornbury] (place) — 4 people (Bram, Wren, Odile), 6 things, 4 places, 1 record, 1 open, changed turn 1\n    Market Square [market_square] (place) — 1 person, 1 thing\n      Tam [tam] (Character)\n      Market bell [bell] (Item)\n    The Lamp and Ladle [lamp_ladle] (place) — 3 people (Bram, Wren, Odile), 5 things, 2 places, 1 record, 1 open, changed turn 1, note: busier than usual\n      The Cellar [cellar] (place) — 1 person (Odile), 1 thing\n        Odile [odile] (Character)\n        Cask of cider [cask] (Item)\n      The Common Room [common_room] (place) — 2 people (Bram, Wren), 4 things, 1 record, 1 open, changed turn 1\nGroups [groups] (groups) — 1 group\n  The Lamplighters [lamplighters] (Faction)\nElsewhere [elsewhere] (not in any place) — 1 record\n  The vale's weather [region_vale] (Weather region)\n\n### Open business here\n\nThe sealed letter [errand] (quest): Asked, Wren's\n\n### Changed last turn\n\nstory: 2 changes (story.horizon, store.note), to The Lamp and Ladle, by author\nengine: 2 changes (store.fact, post), to Wren, Wren's coin, by gm\n\n### Not yet sure or applied\n\nWren: mood: \"on edge\" (vague, turn 1) [f-ID]\nWren's coin: posted: -$0.75 (approximate, turn 1)";

async function played() {
  const ts = await testStore();
  const { s } = ts;
  await s.createChat({ id: "c", revision: ts.revision });
  const written: ChangeInput[] = [
    { lane: "story", op: "story.horizon", value: { list: ["common_room", "tam"] }, by: "author", source: "author" },
    { lane: "story", op: "store.note", value: { at: "lamp_ladle", text: "busier than usual" }, by: "author", source: "author" },
    { lane: "engine", ...factStore.change({ about: `entity:${POV}`, key: "mood", value: "on edge" }), by: "gm", source: "prose", precision: "vague" },
    ...engine(pay("acct_wren", 75, "A round for the room")).map((c) => ({ ...c, precision: "approximate" as const })),
  ];
  await play(s, "c", "m1", "Wren buys the room a round.", 1, written.map((c): ChangeInput => ({ ...c, handle: `${c.by}-1` })));
  const t2 = await s.beginTurn({ chat: "c", kind: "normal" });
  return await worldState(s, { chat: "c", turn: t2.id, layout: SHIPPED_LAYOUT, charsPerToken: 4 });
}

describe("what changed last turn", () => {
  test("each lane's line carries the ref of each level it names, in the names' order, and the world state's text stays word for word as recorded", async () => {
    const block = await played();
    expect(block.sections.changed?.map((line) => line.fields.touched)).toEqual([
      { names: ["The Lamp and Ladle"], refs: ["place:lamp_ladle"] },
      { names: ["Wren", "Wren's coin"], refs: ["entity:wren", "entity:acct_wren"] },
    ]);
    expect(block.text.replace(/\[f-[0-9a-f]{12}\]/g, "[f-ID]")).toBe(RECORDED);
  });
});
