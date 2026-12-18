// The world state (§6.6, §6.9) distinguishes the copy left by travel from someone
// present or removed. All the people, places and realities here are invented.

import { expect, test } from "bun:test";
import { AWAY_FIELD } from "../../src/engine/scope";
import { hashJson } from "../../src/shared/hash";
import { FIRST_REALITY, STORE_OPS, type ChangeInput } from "../../src/store/types";
import { worldState } from "../../src/store/world-state";
import { engine, inventedWorld, play, SHIPPED_LAYOUT, testStore } from "./fixtures";

const gm = (op: string, value: ChangeInput["value"]): ChangeInput => ({ lane: "engine", by: "gm", source: "gm", op, value });

test("travel separates the person from occupants without disclosing the destination or changing historical views", async () => {
  const other = inventedWorld();
  other.id = "world-beyond";
  other.places.vault = { id: "vault", name: "Ivory Vault", visibility: "secret", fields: {} };
  const world = inventedWorld();
  world.entities.tam.visibility = "secret";
  const { store, s, revision } = await testStore({ world, more: [other] });
  try {
    await s.createChat({ id: "c", revision });
    const before = await play(s, "c", "m1", "A door opens.", 1, [
      gm(STORE_OPS.realityOpen, { name: "Beyond", world: { id: other.id, revision: hashJson(other) } }),
    ]);
    const left = await play(s, "c", "m2", "Bram leaves.", 2, [
      gm(STORE_OPS.travel, { who: ["bram", "tam"], as: { bram: "guest", tam: "traveller" }, from: FIRST_REALITY, to: "r2", at: "vault" }),
    ]);
    const read = async (turn: string) => await worldState(s, { chat: "c", turn, layout: SHIPPED_LAYOUT, charsPerToken: 4 });
    const bram = async (turn: string) => (await read(turn)).sections.horizon?.find((l) => l.fields.ref === "entity:bram");
    expect((await bram(before.id))?.depth).toBe(1);
    const away = await read(left.id);
    expect(await bram(left.id)).toMatchObject({ depth: 0, fields: { gone: true, away: true, lastPlace: "The Common Room" } });
    expect(away.text).not.toContain("Keeps the inn.");
    expect(JSON.stringify(away)).not.toMatch(/reality_away|guest|vault|Ivory Vault|\br2\b/);
    expect((await s.viewAt(left.id)).parentOf("entity:bram")).toBe("place:common_room");
    expect((await s.viewAt(left.id)).values("entity:bram").find((v) => v.key === AWAY_FIELD)?.value).toBe("r2");
    const back = await play(s, "c", "m3", "Bram returns.", 3, [
      gm(STORE_OPS.travel, { who: "guest", as: "bram", from: "r2", to: FIRST_REALITY, at: "common_room" }),
    ]);
    expect((await bram(back.id))?.depth).toBe(1);
    expect((await bram(back.id))?.fields.gone).toBeUndefined();
    expect((await bram(back.id))?.fields.away).toBeUndefined();
    expect((await read(back.id)).text).toContain("Keeps the inn.");
    expect(await read(left.id)).toEqual(away);
    const removed = await play(s, "c", "m4", "The inn closes.", 4, engine({ type: "set", entity: "bram", field: "gone", value: true }));
    expect((await bram(removed.id))?.fields.gone).toBe(true);
    expect((await bram(removed.id))?.fields.away).toBeUndefined();
    expect(await read(left.id)).toEqual(away);
    const sibling = await play(s, "c", "m3", "Nobody returns.", 5, [], { kind: "swipe", on: left.node });
    expect(await bram(sibling.id)).toEqual(await bram(left.id));
    const changed = (await read(sibling.id)).sections.changed?.find((l) => l.fields.lane === "engine");
    expect(changed?.fields.touched).toEqual({ names: ["Bram"], refs: ["entity:bram"] });
    expect(changed?.fields.n).toBe(1);
    expect(JSON.stringify(await read(sibling.id))).not.toMatch(/\b[Tt]am\b|guest|traveller|vault/);
    expect((await bram(back.id))?.fields.away).toBeUndefined();
  } finally {
    store.close();
  }
});

test("the outline keeps an away mark without a readable destination and hides an unknown traveller", async () => {
  const world = inventedWorld();
  world.entities.tam.fields[AWAY_FIELD] = "unlisted";
  world.entities.odile.fields[AWAY_FIELD] = "unlisted";
  world.entities.odile.visibility = "secret";
  world.places.market_square.visibility = "secret";
  const { store, s, revision } = await testStore({ world });
  try {
    await s.createChat({ id: "c", revision });
    const turn = await s.beginTurn({ chat: "c", kind: "normal" });
    const block = await worldState(s, { chat: "c", turn: turn.id, layout: SHIPPED_LAYOUT, charsPerToken: 4 });
    const tam = block.sections.outline?.find((l) => l.fields.ref === "entity:tam");
    expect(tam).toMatchObject({ depth: 0, fields: { gone: true, away: true } });
    expect(tam?.fields.lastPlace).toBeUndefined();
    expect(block.text).not.toMatch(/Odile|unlisted|Market Square|market_square/);
  } finally {
    store.close();
  }
});
