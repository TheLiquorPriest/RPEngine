// GM → Edits, "Your edits in force" (`lre.gm.part` edits), on a chat that plays a starter world: an edit undone is no longer listed,
// whichever road its Undo came by, even when the store took it back as one unit of several changes; and a time control is listed,
// worded as what it did, with the Undo of that very control. Every chat, person and place here is invented.

import { expect, spyOn, test } from "bun:test";
import { parseEditOps } from "../../src/engine/edits";
import { withHistoryLines } from "../../src/iface";
import { shippedTexts } from "../../src/iface/index";
import { gmPart } from "../../src/play/gm-read";
import { isRecord, type JsonObject, type JsonValue } from "../../src/shared/json";
import type { GmView } from "../../src/shared/state-view";
import { CHAT, registry, USER } from "./bed";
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
  const own = (await r.s.ownerChanges(CHAT)).filter((c) => JSON.stringify(c.cite).includes(added.undo ?? "~"));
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
  const outline = await withHistoryLines(shippedTexts(), () => gmPart(r.store, USER, CHAT, { part: "outline", bytes: true }, null));
  if ("same" in outline || outline.part !== "outline") throw Error("Expected an outline");
  for (const { part, count, bytes } of outline.value) {
    const full = await withHistoryLines(shippedTexts(), () => gmPart(r.store, USER, CHAT, { part }, null));
    if ("same" in full) throw Error("Expected a full part");
    const { value } = full;
    expect({ part, count, bytes }).toEqual({
      part,
      count: part === "classifications" ? Object.keys(value as object).length : Array.isArray(value) ? value.length : value === null ? 0 : 1,
      bytes: Buffer.byteLength(JSON.stringify(value)),
    });
  }
  expect(listed.map((e) => [e.undo, e.lines])).toEqual([
    [scaled.undo, ["Set time's scale to 2×"]],
    [resumed.undo, ["Resumed the clock"]],
    [paused.undo, ["Paused the clock"]],
  ]);

  // The newest listed is the time scale, and its Undo is the one its own notice offers.
  expect(await r.undo(listed[0]?.undo ?? null)).toMatchObject({ applied: true });
  expect([r.world().time.paused, r.world().time.scale]).toEqual([false, 1]);
  expect((await edits(r)).map((e) => e.undo)).toEqual([resumed.undo, paused.undo]);
  const after = await gmPart(r.store, USER, CHAT, { part: "outline" }, outline.key);
  expect(after).toMatchObject({ part: "outline", value: expect.arrayContaining([{ part: "edits", count: 2 }]) });
});

test("the whole public batch is checked by position before queuing a write or opening cash", async () => {
  const r = await rig("marcus_delgado");
  const before = JSON.stringify(r.world());
  const changes = await r.s.ownerChanges(CHAT);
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
    { op: "effect", effect: "orgs.succession", args: { on: {} } },
    { op: "effect", effect: "economy.cash_rule", args: { atm: "false" } },
    { op: "effect", effect: "orgs.plan_order", args: { org: "shop", to: ["clerk", {}] } },
    { op: "effect", effect: "orgs.propose", args: { by: "clerk", change: { do: "rename", name: "Market" } } },
    { op: "effect", effect: "orgs.found", args: { type: "company", name: "Hall", classes: [{ id: "a", votes: "one" }] } },
    { op: "effect", effect: "orgs.position", args: { org: "shop", seats: "1" } },
    { op: "effect", effect: "economy.hire", args: { business: "shop", worker: "clerk", hours_per_week: {} } },
    { op: "effect", effect: "economy.project_start", args: { steps: [{ id: "start", crew: { who: ["clerk", 0] } }] } },
    { op: "effect", effect: "economy.project_start", args: { steps: [{ id: "start", unlocks: [{ set: { field: "status" } }] }] } },
    { op: "schedule_override", entity: "clerk", schedule: "shift", value: { slots: [{ start: "08:00", end: "12:00" }] } },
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
  expect(await r.s.ownerChanges(CHAT)).toEqual(changes);
  expect(JSON.stringify(r.world())).toBe(before);
});

test("the owner change cites the parsed edit and retains its tell choice", async () => {
  const r = await rig("marcus_delgado");
  const op = { op: "adjust", account: "acct_marcus_shop", cents: 50 };
  const done = await r.tap({ kind: "ops", ops: [{ ...op, unused: "extra" }], tell: false });
  expect(done.applied).toBe(true);
  const cited = (await r.s.ownerChanges(CHAT)).find((c) => isRecord(c.cite) && c.cite.tap === done.undo && c.cite.request !== undefined);
  expect(cited?.cite).toEqual({ tap: done.undo, request: { ops: [op] }, tell: false });
});

test("shipped GM effects check their own literals and retain clears and structured forms", () => {
  const reg = registry();
  for (const def of reg.effects.values()) if (def.gm) expect(def.gmArg).toBeFunction();
  const allowed: [string, JsonObject][] = [
    ["orgs.succession", {}], ["orgs.succession", { on: null }], ["orgs.succession", { on: false }],
    ["economy.cash_rule", { atm: null }], ["economy.cash_rule", { atm: true }],
    ["orgs.plan_order", { org: "shop", to: ["clerk", "baker"], lead: "", goal: null, when: 30 }],
    ["orgs.plan_order", { org: "shop", to: "clerk,baker", where: "", when: "" }],
    ["orgs.propose", { by: "clerk", change: { do: "rename", org: "shop", name: "Market" } }],
    ["orgs.found", { type: "company", name: "Hall", classes: [{ id: "a", votes: 1 }] }],
    ["orgs.position", { org: "shop", powers: ["org.govern"], seats: 1, default: false }],
    ["orgs.decisions", { org: "shop", quorum: null, days: "default" }],
    ["economy.route", { holding: "bond", to: "" }], ["economy.tax_status", { org: "shop", status: "" }],
    ["economy.project_start", { org: "shop", steps: [{ id: "start", crew: { who: ["clerk"] }, unlocks: [{ set: { entity: "shop", field: "status", value: null } }] }] }],
  ];
  const ops = allowed.map(([effect, args]) => ({ op: "effect" as const, effect, args }));
  expect(parseEditOps(ops, 64, { registry: reg, routineOnly: false, unread: (n) => { throw new Error(ops[n - 1]?.effect); } })).toEqual(ops);
});

test("a malformed switch cannot reset an explicit succession choice", async () => {
  const r = await rig();
  const change = (args: JsonObject) => r.tap({ kind: "ops", ops: [{ op: "effect", effect: "orgs.succession", args }] });
  expect((await change({ on: false })).applied).toBe(true);
  expect(r.world().packs.orgs).toMatchObject({ config: { succession: false } });
  const refused = await change({ on: {} });
  expect(refused.applied).toBe(false);
  expect(refused.words).toStartWith("Operation 1 of this edit cannot be read");
  expect(r.world().packs.orgs).toMatchObject({ config: { succession: false } });
  expect((await change({})).applied).toBe(true);
  expect(r.world().packs.orgs).not.toHaveProperty("config.succession");
});
