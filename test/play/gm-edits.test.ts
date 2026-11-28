// GM → Edits, "Your edits in force" (`lre.gm.part` edits), on a chat that plays a starter world: an edit undone is no longer listed,
// whichever road its Undo came by, even when the store took it back as one unit of several changes; and a time control is listed,
// worded as what it did, with the Undo of that very control. Every chat, person and place here is invented.

import { expect, test } from "bun:test";
import { withHistoryLines } from "../../src/iface";
import { shippedTexts } from "../../src/iface/index";
import { gmPart } from "../../src/play/gm-read";
import { isRecord } from "../../src/shared/json";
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
