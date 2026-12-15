// GM → Edits, "Your edits in force" (`lre.gm.part` edits), on a chat that plays a starter world: an edit undone is no longer listed,
// whichever road its Undo came by, even when the store took it back as one unit of several changes; and a time control is listed,
// worded as what it did, with the Undo of that very control. Every chat, person and place here is invented.

import { expect, spyOn, test } from "bun:test";
import { withHistoryLines } from "../../src/iface";
import { shippedTexts } from "../../src/iface/index";
import { gmPart } from "../../src/play/gm-read";
import { isRecord, type JsonValue } from "../../src/shared/json";
import type { GmView } from "../../src/shared/state-view";
import { CHAT, USER } from "./bed";
import { type Rig, rig } from "./undo-rig";

/** The list as the route reads it: in the lines of the chat's guidance. */
async function edits(r: Rig): Promise<GmView["edits"]> {
  const read = await withHistoryLines(shippedTexts(), () => gmPart(r.store, USER, CHAT, { part: "edits" }, null));
  if ("same" in read) throw new Error("the read answered with nothing built");
  return read.value as GmView["edits"];
}

/** An account's balance, in cents, as the economy keeps it. */
const balance = (r: Rig, account: string): unknown => r.world().entities[account]?.fields.balance;

test("a money correction, one unit of several changes, leaves the list once undone from its own notice, and its Undo from the list takes nothing back", async () => {
  const r = await rig("marcus_delgado");
  const before = balance(r, "acct_marcus_shop");
  const added = await r.tap({ kind: "ops", ops: [{ op: "adjust", account: "acct_marcus_shop", cents: 2500 }] });
  expect(added.applied).toBe(true);
  // The correction is the posting and the transaction beside it, one unit the store takes back whole.
  const own = r.s.ownerChanges(CHAT).filter((c) => JSON.stringify(c.cite).includes(added.undo ?? "~"));
  expect(own.length).toBeGreaterThan(1);
  expect(new Set(own.map((c) => (isRecord(c.value) ? c.value.group : undefined))).size).toBe(1);
  expect((await edits(r)).map((e) => e.undo)).toEqual([added.undo]);

  expect(await r.undo(added.undo)).toMatchObject({ applied: true });
  expect(balance(r, "acct_marcus_shop")).toEqual(before);
  expect(await edits(r)).toEqual([]);
  expect((await r.undo(added.undo)).applied).toBe(false);
});

test("each time control is listed, newest first, worded as what it did, and Undo of the newest from the list takes back that control alone", async () => {
  const r = await rig();
  const all = { all: true };
  const paused = await r.time({ control: "pause", scope: all, to: true });
  const resumed = await r.time({ control: "pause", scope: all, to: false });
  const scaled = await r.time({ control: "scale", scope: all, to: 2 });
  expect([paused.applied, resumed.applied, scaled.applied]).toEqual([true, true, true]);
  expect([r.world().time.paused, r.world().time.scale]).toEqual([false, 2]);

  const listed = await edits(r);
  expect(listed.map((e) => [e.undo, e.lines])).toEqual([
    [scaled.undo, ["Set time's scale to 2×"]],
    [resumed.undo, ["Resumed the clock"]],
    [paused.undo, ["Paused the clock"]],
  ]);

  // The newest listed is the time scale, and its Undo is the one its own notice offers.
  expect(await r.undo(listed[0]?.undo ?? null)).toMatchObject({ applied: true });
  expect([r.world().time.paused, r.world().time.scale]).toEqual([false, 1]);
  expect((await edits(r)).map((e) => e.undo)).toEqual([resumed.undo, paused.undo]);
});

test("the whole public batch is checked by position before queuing a write or opening cash", async () => {
  const r = await rig("marcus_delgado");
  const before = JSON.stringify(r.world());
  const changes = r.s.ownerChanges(CHAT);
  const first = { op: "set", entity: "marcus_delgado", field: "cash", value: 500 };
  const tails: JsonValue[] = [
    null, {}, { op: "stale" }, { op: "set", field: "mood", value: "calm" },
    { op: "add", entity: " ", field: "cash", delta: 2 }, { op: "link", from: "a", rel: "in" },
    { op: "unlink", from: "a", rel: "in", to: " " }, { op: "despawn" }, { op: "adjust", account: 1, cents: 5 },
    { op: "spawn", id: " ", name: "Finn", kind: "person" }, { op: "put", entity: "a" },
    { op: "life", entity: "a", tell: [" "] }, { op: "item", change: { do: "move", item: "book", to: { in: " " }, why: "" } },
    { op: "item", change: { do: "set_save", who: "a", name: "Set", kind: "outfit", pieces: [{ slot: "neck" }] } },
    { op: "place", change: { do: "remove" } }, { op: "org", change: { do: "found", type: ["group"], name: "A", founder: "a" } },
    { op: "routine_block", entity: "a", block: "b", value: {} }, { op: "schedule_override", entity: "a", schedule: "s", value: { slots: [null] } },
    { op: "effect", effect: "set", args: {} }, { op: "effect", effect: "economy.set_price", args: { asset: "a" } },
    { op: "effect", effect: "economy.close_account", args: { account: " " } },
    { op: "effect", effect: "economy.property_make", args: { place: "a", owner: {} } },
    { op: "effect", effect: "economy.set_price", args: { asset: "a", price: 1, stale: true } },
    { op: "clock", time: "12:00" }, { op: "ws_delete", path: "notes/book.md" }, { op: "mind_refresh", entity: "a" },
    { op: "fix_set", entity: "a", field: "mood", value: "calm" },
  ];
  const writes = spyOn(r.writes, "run");
  try {
    for (const tail of tails) {
      const answer = await r.tap({ kind: "ops", ops: [first, tail] });
      expect(answer).toMatchObject({ applied: false, undo: null, reports: [] });
      expect(answer.words).toStartWith("Operation 2 of this edit cannot be read");
    }
    for (const ops of [[], Array(65).fill(first)]) expect((await r.tap({ kind: "ops", ops })).words).toContain("1 to 64");
    expect(writes).not.toHaveBeenCalled();
  } finally {
    writes.mockRestore();
  }
  expect(r.s.ownerChanges(CHAT)).toEqual(changes);
  expect(JSON.stringify(r.world())).toBe(before);
});

test("the owner change cites the parsed edit and retains its tell choice", async () => {
  const r = await rig("marcus_delgado");
  const op = { op: "adjust", account: "acct_marcus_shop", cents: 50 };
  const done = await r.tap({ kind: "ops", ops: [{ ...op, unused: "extra" }], tell: false });
  expect(done.applied).toBe(true);
  const cited = r.s.ownerChanges(CHAT).find((c) => isRecord(c.cite) && c.cite.tap === done.undo && c.cite.request !== undefined);
  expect(cited?.cite).toEqual({ tap: done.undo, request: { ops: [op] }, tell: false });
});
