// Undo of one change and the review card (plan §6.8, §6.3): an undo is a change of its own that
// reverses an earlier one, by the player, after the newest reply; nothing recorded is taken away.
// What cannot be reversed cleanly is said, and a part a later change wrote since is left alone.

import { describe, expect, test } from "bun:test";
import { EXTERNAL_ACCOUNT_PREFIX } from "../../src/engine/events";
import { BANK_PREFIX } from "../../src/packs/economy/core/model";
import { asUnit, posting, txn } from "../../src/packs/economy/core/pay";
import type { JsonValue } from "../../src/shared/json";
import { factStore, standing } from "../../src/store/facts";
import type { UserStore } from "../../src/store/store";
import { engine, goTo, hand, make, pay, play, POV, testStore, tick } from "./fixtures";

async function chat() {
  const ts = await testStore();
  await ts.s.createChat({ id: "c", revision: ts.revision });
  return ts;
}

/** An account's journal at the chat's head, as the money panel lists it: each line's memo, amount, kind and category. */
async function journal(s: UserStore, account: string): Promise<{ memo: JsonValue; cents: JsonValue; kind: JsonValue; category: JsonValue }[]> {
  const economy = (await s.headState("c")).state.world.packs.economy;
  const lines: JsonValue | undefined = typeof economy === "object" && economy !== null && !Array.isArray(economy) && typeof economy.journal === "object" && economy.journal !== null && !Array.isArray(economy.journal) ? economy.journal[account] : undefined;
  if (!Array.isArray(lines)) return [];
  return lines.flatMap((l) => (typeof l === "object" && l !== null && !Array.isArray(l) ? [{ memo: l.memo ?? null, cents: l.cents ?? null, kind: l.kind ?? null, category: l.category ?? null }] : []));
}

describe("undo of one change", () => {
  test("undoing a payment restores both balances, shows as a change of his own after the newest reply, and the card says so", async () => {
    const { s } = await chat();
    const t1 = await play(s, "c", "m1", "Wren pays for two nights.", 1, engine(pay("acct_wren", 250, "Two nights")));
    const t2 = await play(s, "c", "m2", "She settles in.", 2, engine(tick(30)));
    const paid = (await s.changes(t1.id))[0];
    if (!paid) throw new Error("no payment");
    const start = (await s.startOf(t1.id)).state.world.accounts;
    const market = `${EXTERNAL_ACCOUNT_PREFIX}market`;
    expect([(await s.headState("c")).state.world.accounts.acct_wren, (await s.headState("c")).state.world.accounts[market]]).toEqual([(start.acct_wren ?? 0) - 250, (start[market] ?? 0) + 250]);

    const done = await s.undo(paid.id);
    expect(done.left).toEqual([]);
    expect(done.changes.map((c) => [c.turn, c.chat, c.op, c.lane, c.source, c.by, c.cite, c.applied])).toEqual([["", "c", "post", "engine", "player", "player", { undoes: paid.id }, true]]);
    // It is his own: the next turn starts with it, and the turn it was undone after keeps its state.
    expect((await s.stateAt(t2.id)).state.world.accounts.acct_wren).toBe((start.acct_wren ?? 0) - 250);
    const head = (await s.headState("c")).state.world.accounts;
    expect([head.acct_wren ?? 0, head[market] ?? 0]).toEqual([start.acct_wren ?? 0, start[market] ?? 0]);
    // Nothing recorded was taken away: the payment is still its turn's change.
    expect(await s.changes(t1.id)).toEqual([paid]);
    // The card of the first turn shows the payment by lane, with the change that undid it.
    const card = await s.reviewCard(t1.id);
    expect(card.map((l) => [l.lane, l.changes.map((c) => [c.change.id, c.undoneBy])])).toEqual([["engine", [[paid.id, [done.changes[0]?.id]]]]]);
  });

  test("a unit is undone whole, a fact's undo brings back what it replaced, and the card gives each change its undo", async () => {
    const { s } = await chat();
    const t1 = await play(s, "c", "m1", "Wren takes out her knife.", 1, [...engine(...hand("knife", "satchel", POV)), { lane: "engine", ...factStore.change({ about: `entity:${POV}`, key: "mood", value: "on edge" }), by: "gm", source: "prose" }]);
    const t2 = await play(s, "c", "m2", "She calms.", 2, [{ lane: "engine", ...factStore.change({ about: `entity:${POV}`, key: "mood", value: "calm" }), by: "gm", source: "prose", precision: "vague" }]);
    const holder = async (): Promise<string[]> => (await s.headState("c")).state.world.entities.knife?.relations.filter((r) => r.type === "in").map((r) => r.to) ?? [];
    expect(await holder()).toEqual([POV]);
    const card = await s.reviewCard(t1.id);
    expect(card[0]?.changes.map((c) => [c.change.op, c.undo.ops])).toEqual([
      ["unlink", ["unlink", "link"]],
      ["link", ["unlink", "link"]],
      ["store.fact", []],
    ]);
    expect(card[0]?.changes[2]?.undo.left).toEqual([{ code: "changed_since", values: { change: (await s.changes(t1.id))[2]?.id ?? 0, op: "store.fact" } }]);
    // Undoing the move's second half takes back the whole move.
    const link = (await s.changes(t1.id))[1];
    const moved = await s.undo(link?.id ?? 0);
    expect(moved.changes.map((c) => c.op)).toEqual(["unlink", "link"]);
    expect(await holder()).toEqual(["satchel"]);
    // Undoing the calm brings back what it replaced.
    const calm = (await s.changes(t2.id))[0];
    await s.undo(calm?.id ?? 0);
    expect(standing((await s.headState("c")).state, `entity:${POV}`).map((f) => f.value)).toEqual(["on edge"]);
  });

  test("a part a later change wrote since is left alone and said; a thing made is taken out by the engine's despawn", async () => {
    const { s } = await chat();
    const t1 = await play(s, "c", "m1", "Wren goes down to the cellar and finds a lantern.", 1, engine(goTo(POV, "cellar"), make("lantern", "Lantern", POV)));
    const t2 = await play(s, "c", "m2", "She goes out to the market.", 2, engine(goTo(POV, "market_square")));
    const [moved, made] = await s.changes(t1.id);
    if (!moved || !made) throw new Error("missing changes");
    expect(await s.undo(moved.id)).toEqual({ changes: [], left: [{ code: "changed_since", values: { change: moved.id, op: "set" } }] });
    expect((await s.undo(made.id)).left).toEqual([]);
    expect((await s.headState("c")).state.world.entities.lantern?.fields.gone).toBe(true);
    expect(await s.changes(t2.id)).toHaveLength(1);
    expect((await s.headState("c")).state.world.entities[POV]?.fields.place).toBe("market_square");
  });

  test("a later change of his own to the same part is changed since, though it wrote the same value; one to another part is not", async () => {
    const { s } = await chat();
    await play(s, "c", "m1", "Wren goes down to the cellar.", 1, engine(goTo(POV, "cellar")));
    const owner = async (events: ReturnType<typeof goTo>[]) => (await s.record(s.writeTarget({ chat: "c" }), events.map((e) => ({ lane: "engine" as const, op: e.type, value: e as unknown as JsonValue, by: "player", source: "player" as const })))).changes;
    const [first] = await owner([goTo(POV, "market_square")]);
    const [again] = await owner([goTo(POV, "market_square")]);
    if (!first || !again) throw new Error("missing changes");
    expect(await s.undo(first.id)).toEqual({ changes: [], left: [{ code: "changed_since", values: { change: first.id, op: "set" } }] });
    expect((await s.undo(again.id)).left).toEqual([]);
  });

  test("a journal line is taken back as the economy takes one back: its posting's lines the other way, named reversed, or refunded where the bank was paid", async () => {
    const { s } = await chat();
    const market = `${EXTERNAL_ACCOUNT_PREFIX}market`;
    const lodging = asUnit(posting([{ account: "acct_wren", amount: -250 }, { account: market, amount: 250 }], { memo: "Two nights", kind: "payment", category: "lodging" }));
    const fee = asUnit(posting([{ account: "acct_wren", amount: -35 }, { account: `${BANK_PREFIX}fees`, amount: 35 }], { memo: "Overdraft fee", kind: "fee", category: "fees" }));
    // A journal line recorded without its posting: its own lines are taken back.
    const alone = txn([{ account: "acct_wren", amount: -10 }], { memo: "Tip", kind: "payment" });
    const t1 = await play(s, "c", "m1", "Wren pays for two nights, and the bank charges her.", 1, engine(...lodging, ...fee, alone));
    await play(s, "c", "m2", "She settles in.", 2, engine(tick(30)));
    const start = (await s.startOf(t1.id)).state.world.accounts.acct_wren ?? 0;
    const [, lodgingLine, , feeLine, aloneLine] = await s.changes(t1.id);
    if (!lodgingLine || !feeLine || !aloneLine) throw new Error("missing changes");

    const undone = await s.undo(lodgingLine.id);
    expect(undone.left).toEqual([]);
    expect(undone.changes.map((c) => c.op)).toEqual(["economy.txn", "post"]);
    const refunded = await s.undo(feeLine.id);
    expect(refunded.left).toEqual([]);
    expect((await s.headState("c")).state.world.accounts.acct_wren ?? 0).toBe(start);
    expect((await journal(s, "acct_wren")).slice(-2)).toEqual([
      { memo: "Two nights reversed", cents: 250, kind: "transfer", category: "lodging" },
      { memo: "Overdraft fee refunded", cents: 35, kind: "refund", category: "fees" },
    ]);
    expect((await s.undo(aloneLine.id)).left).toEqual([]);
    expect((await journal(s, "acct_wren")).at(-1)).toEqual({ memo: "Tip reversed", cents: 10, kind: "transfer", category: null });
  });
});
