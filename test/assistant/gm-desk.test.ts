// The Assistant's `gm_desk` family, what the user does on the GM page: a talk of a chat and a talk of no chat each find the tools in
// their family; the reads give the GM view only while the thread's spoiler gate is open and say so when it is shut; each write is one
// edit of his with an Undo that a receipt names and `gm_edit_undo` takes. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import { inventedWorld } from "../store/fixtures";
import { CHAT, openTurnBed, playsWorld, type TurnBed } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const TOOLS = ["gm_read", "gm_edits_list", "gm_edit", "gm_edit_undo", "gm_time", "gm_mind_edit", "gm_routine_change", "gm_marker"];

async function bed(): Promise<TurnBed> {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  await playsWorld(b, inventedWorld());
  return b;
}

/** Opens the spoiler gate of the thread of a chat as the page does, with a message given with the gate open, and waits for its run to end. */
async function openGate(b: TurnBed): Promise<void> {
  b.model.add({ pieces: [{ text: "The gate is open." }], end: "stop" });
  await b.turns.talks.send(TALK_OF_CHAT, "Open the gate.", true);
  await b.until("the thread's run to end", async () => ((await b.turns.harness.talks?.get(TALK_OF_CHAT))?.run === undefined ? true : null));
}

/** The receipt a write's answer kept for the page. */
function receiptOf(result: { details?: unknown } | undefined): { changed: string[]; changes: number[] } {
  return (result?.details as { receipt: { changed: string[]; changes: number[] } }).receipt;
}

test("a talk of a chat and a talk of no chat each find every tool of the GM page in the gm_desk family; a thread of no chat is told to name a chat", async () => {
  const b = await bed();
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    for (const name of TOOLS) expect(offer.family(name)).toBe("gm_desk");
  }
  const lost = await (await talkOffer(b, TALK_OF_NONE)).call("gm_edits_list");
  expect(lost?.error).toBeDefined();
  expect(linesOf(lost)[0]).toContain("works on a chat");
});

test("the GM view is read only while the gate is open, and the thread's gate shut says so; what the chat plays by is read either way", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  for (const tool of ["gm_read", "gm_edits_list"]) {
    const shut = await offer.call(tool, tool === "gm_read" ? { part: "entities", id: "bram" } : {});
    expect(shut?.error).toBeDefined();
    expect(linesOf(shut)[0]).toContain("the spoiler gate is shut in this thread: nothing was read");
    expect(dataOf(shut)).toEqual([]);
  }
  const own = await offer.call("gm_read", { part: "own_values" });
  expect(own?.error).toBeUndefined();
  expect(dataOf(own)[0]).toMatchObject({ part: "own_values", value: { world: true, realism: { levels: { gear: 1 } } } });

  await openGate(b);
  const outline = await offer.call("gm_read");
  expect(outline?.error).toBeUndefined();
  expect((dataOf(outline)[0] as { value: { part: string }[] }).value.map((p) => p.part)).toEqual(expect.arrayContaining(["roster", "entities", "money", "tracks", "orgs", "edits"]));
  const page = await b.page<{ value: unknown }>("GET", `/api/v1/chats/${CHAT}/gm/parts/entities?id=bram`);
  const person = await offer.call("gm_read", { part: "entities", id: "bram" });
  expect(dataOf(person)[0]).toMatchObject({ part: "entities", id: "bram", value: page.body.value });
  const name = await offer.call("gm_read", { part: "entities", id: "bram", path: "/0/name" });
  expect(dataOf(name)[0]).toMatchObject({ at: "/0/name", value: "Bram" });
  const roster = await offer.call("gm_read", { part: "roster", from: 1, limit: 2 });
  expect(dataOf(roster)[0]).toMatchObject({ from: 1, to: 3 });
  expect(linesOf(roster)[0]).toContain("read on with `from` 3");
  const nothing = await offer.call("gm_read", { part: "entities", id: "bram", path: "/0/nowhere" });
  expect(nothing?.error).toBeDefined();
  expect(linesOf(nothing)[0]).toContain("Nothing is at /0/nowhere");
  // The minds are the cast record's in this build: the service says so, in its words.
  const minds = await offer.call("gm_read", { part: "minds" });
  expect(minds?.error).toBeDefined();
  expect(linesOf(minds)[0]).toContain("Cast page");
});

test("an edit of the GM page is one edit with an Undo: set, spawn and a money correction applied, listed, read back and taken back", async () => {
  const b = await bed();
  await openGate(b);
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const edit = await offer.call("gm_edit", { ops: [{ op: "set", entity: "bram", field: "description", value: "Keeps the inn, and the peace." }, { op: "spawn", kind: "character", name: "Pip", id: "pip" }, { op: "adjust", account: "acct_wren", cents: 500 }] });
  expect(edit?.error).toBeUndefined();
  const { undo } = dataOf(edit)[0] as { undo: string };
  expect(linesOf(edit)[0]).toContain(`its Undo is ${undo}`);
  const receipt = receiptOf(edit);
  expect(receipt.changed).toEqual([`edit ${undo}`]);
  expect(receipt.changes.length).toBeGreaterThan(0);

  const read = async (id: string) => (dataOf(await offer.call("gm_read", { part: "entities", id }))[0] as { value: unknown[] }).value;
  expect(JSON.stringify(await read("bram"))).toContain("Keeps the inn, and the peace.");
  expect(await read("pip")).toMatchObject([{ id: "pip", name: "Pip", gone: false }]);
  const listed = await offer.call("gm_edits_list");
  const edits = (dataOf(listed)[0] as { edits: { undo: string; lines: string[] }[] }).edits;
  expect(edits).toHaveLength(1);
  expect(edits[0]?.undo).toBe(undo);

  const undone = await offer.call("gm_edit_undo", { edit: undo });
  expect(undone?.error).toBeUndefined();
  expect(linesOf(undone)[0]).toContain(`The edit ${undo} was taken back.`);
  expect(JSON.stringify(await read("bram"))).not.toContain("and the peace");
  // An Undo of a spawn leaves the person gone, as the engine takes a spawn back.
  expect(await read("pip")).toMatchObject([{ id: "pip", gone: true }]);
  // Taken back as one unit of several changes, the edit is left out of the list, as is an edit of a single operation once taken back.
  expect(((dataOf(await offer.call("gm_edits_list"))[0]) as { edits: { undo: string }[] }).edits.map((e) => e.undo)).not.toContain(undo);
  const one = await offer.call("gm_edit", { ops: [{ op: "set", entity: "tam", field: "description", value: "Sells apples." }] });
  const oneUndo = (dataOf(one)[0] as { undo: string }).undo;
  expect(((dataOf(await offer.call("gm_edits_list"))[0]) as { edits: { undo: string }[] }).edits.map((e) => e.undo)).toContain(oneUndo);
  expect((await offer.call("gm_edit_undo", { edit: oneUndo }))?.error).toBeUndefined();
  expect(((dataOf(await offer.call("gm_edits_list"))[0]) as { edits: { undo: string }[] }).edits.map((e) => e.undo)).not.toContain(oneUndo);
  // Taken back once: a second Undo says nothing was taken back.
  const again = await offer.call("gm_edit_undo", { edit: undo });
  expect(again?.error).toBeDefined();
  expect(linesOf(again)[0]).toContain("Nothing was taken back.");

  // An edit the world refuses is said in its words and changes nothing; no operations is asked for.
  const refused = await offer.call("gm_edit", { ops: [{ op: "set", entity: "nobody", field: "description", value: "x" }] });
  expect(refused?.error).toBeDefined();
  expect(linesOf(refused)[0]).toContain("The edit was not made");
  expect(linesOf(await offer.call("gm_edit", { ops: [] }))[0]).toContain("takes `ops`");
});

test("a time control and a change to how the chat plays are edits of his, each with an Undo that takes it back", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const paused = await offer.call("gm_time", { control: "pause", to: true });
  expect(paused?.error).toBeUndefined();
  const pausedUndo = (dataOf(paused)[0] as { undo: string }).undo;
  expect(receiptOf(paused).changed).toEqual([`edit ${pausedUndo}`]);
  expect(linesOf(await offer.call("gm_time", { control: "pause", to: "yes" }))[0]).toContain("was not set");
  expect(linesOf(await offer.call("gm_time", { control: "tick" }))[0]).toContain("takes `control` and `to`");
  await openGate(b);
  // A time control is listed among his edits, worded as what it did.
  const listedPause = ((dataOf(await offer.call("gm_edits_list"))[0]) as { edits: { undo: string; lines: string[] }[] }).edits.find((e) => e.undo === pausedUndo);
  expect(listedPause?.lines).toContain("Paused the clock");
  expect((await offer.call("gm_edit_undo", { edit: pausedUndo }))?.error).toBeUndefined();

  const level = await offer.call("gm_marker", { kind: "level", domain: "gear", to: 3 });
  expect(level?.error).toBeUndefined();
  const levelUndo = (dataOf(level)[0] as { undo: string }).undo;
  const own = async () => (dataOf(await offer.call("gm_read", { part: "own_values" }))[0] as { value: { realism: { levels: Record<string, number> }; checks: { when: string } } }).value;
  expect((await own()).realism.levels.gear).toBe(3);
  const checks = await offer.call("gm_marker", { kind: "checks", when: "never" });
  expect(checks?.error).toBeUndefined();
  expect((await own()).checks.when).toBe("never");
  // A change to how the chat plays is listed too, worded as what it did.
  const marked = ((dataOf(await offer.call("gm_edits_list"))[0]) as { edits: { undo: string; lines: string[] }[] }).edits;
  expect(marked.find((e) => e.undo === levelUndo)?.lines.join(" ")).toContain("Realism of");
  expect(marked.find((e) => e.undo === (dataOf(checks)[0] as { undo: string }).undo)?.lines).toContain("Changed when checks roll and when a failed try may be tried again");
  const wrong = await offer.call("gm_marker", { kind: "level", domain: "gear" });
  expect(wrong?.error).toBeDefined();
  expect(linesOf(wrong)[0]).toContain("needs domain, to");
  expect((await offer.call("gm_edit_undo", { edit: levelUndo }))?.error).toBeUndefined();
  expect((await own()).realism.levels.gear).toBe(1);
});

test("the edits of a character's mind and of a routine go through the same one edit with its Undo, and a person's day is read behind the gate", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const mind = await offer.call("gm_mind_edit", { ops: [{ op: "mind_pin", entity: "bram", level: "live" }] });
  expect(mind?.error).toBeUndefined();
  expect(receiptOf(mind).changes.length).toBeGreaterThan(0);
  const routine = await offer.call("gm_routine_change", { ops: [{ op: "routine_follow", entity: "bram", mode: "no_invitations" }] });
  expect(routine?.error).toBeUndefined();
  expect(receiptOf(routine).changed).toEqual([`edit ${(dataOf(routine)[0] as { undo: string }).undo}`]);

  expect(linesOf(await offer.call("gm_read", { part: "day", id: "bram" }))[0]).toContain("spoiler gate is shut");
  await openGate(b);
  const day = await offer.call("gm_read", { part: "day", id: "bram" });
  expect(day?.error).toBeUndefined();
  expect(Object.keys((dataOf(day)[0] as { value: object }).value)).toEqual(["gm"]);
  expect(linesOf(await offer.call("gm_read", { part: "day" }))[0]).toContain("give `id`");
  const changed = async () => ((dataOf(await offer.call("gm_read", { part: "routines_changed" }))[0] as { value: { changed: { entity?: string }[] } }).value.changed);
  expect(JSON.stringify(await changed())).toContain("bram");
  expect((await offer.call("gm_edit_undo", { edit: (dataOf(routine)[0] as { undo: string }).undo }))?.error).toBeUndefined();
  expect(JSON.stringify(await changed())).not.toContain("bram");
  expect(((dataOf(await offer.call("gm_edits_list"))[0]) as { edits: unknown[] }).edits).toHaveLength(1);
});
