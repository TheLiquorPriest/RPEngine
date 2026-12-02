// What an update left waiting for the user's own files, as the pages show it (D58): the notice above every page with its count and the
// way to the list; the list on the Files page, each file with where it is, what the update changed and what his copy is; and a press of
// each kind, with the call it makes and what its row says after: the update applied, the shipped file taken, his kept, every clean one at
// once, and a merge with places to settle opened in the editor and saved as settled. Every reply, name and text is invented.

import { describe, expect, test } from "bun:test";
import { h } from "preact";
import type { FileUpdate, FileUpdateApplied } from "../../../src/shared/api";
import { UpdatesNotice } from "../../../src/ui/frame";
import { filesCalls, filesControl, type FilesShown, NO_FILES } from "../../../src/ui/pages/files";
import { startOf, addressOf } from "../../../src/ui/pages/files";
import { updateKey, UPDATES_VIEW } from "../../../src/ui/updates";
import { askingClient, settle } from "../asking";
import { elements, expand, press, textOf } from "../vnodes";
import { view } from "./bed";

const CHAT = "chat-calder";
const UPDATED = Date.UTC(2026, 10, 22, 17, 55);
const MADE = Date.UTC(2026, 10, 14, 9, 0);

function waits(path: string, over: Partial<FileUpdate> = {}): FileUpdate {
  return { chat: null, chats: [], path, level: "global", character: null, folder: null, shipped: path.replace("@global/", "@shipped/"), hash: `hash-of-${path}`, at: UPDATED, since: MADE, updates: 1, gone: false, arrived: false, untouched: false, base: true, added: 12, removed: 3, merge: { clean: true, conflicts: 0, same: false }, settled: null, ...over };
}

const SCRIBE = waits("@global/.agents/scribe.md");
const TIDES = waits("rules/tides.md", { chat: CHAT, chats: [CHAT], level: "chat", character: "wren-alder-charwren", folder: "the-drowned-bell-chatcald", shipped: "@shipped/.rules/tides.md", merge: { clean: false, conflicts: 2, same: false } });
const LEDGER = waits("@global/LEDGER.md", { untouched: true, merge: { clean: true, conflicts: 0, same: true } });
const OWN = waits("@global/.rules/quiet.md", { base: false, merge: null });
const PILOT = waits("agents/pilot.md", { chat: "chat-other", chats: ["chat-other"], level: "chat", character: "marsh-hen-charmars", folder: "the-quiet-lamp-chatothe", shipped: null, gone: true, merge: null });
const KEPT = waits("@global/.agents/keeper.md", { settled: UPDATED + 60_000 });
const ALL = [SCRIBE, LEDGER, OWN, KEPT, TIDES, PILOT];

const applied = (file: FileUpdate, did: FileUpdateApplied["did"]): FileUpdateApplied => ({ path: file.path, level: file.level, chat: file.chat, did, hash: did === "shipped" ? null : "hash-after", gone: file.gone, version: did === "kept" || did === "none" ? null : 4242, file: null, merged: null });

/** The row of one file in a drawn page, to press within. */
function rowOf(tree: unknown, mark: "data-update" | "data-update-done", path: string): unknown {
  const found = elements(tree).find((e) => e.props[mark] === path);
  if (found === undefined) throw new Error(`no row of ${path}`);
  return found;
}

/** A field of what a call sent in its query or its body; nothing where it sent none of that name. */
function sent(value: unknown, field: string): unknown {
  return typeof value === "object" && value !== null ? Object.entries(value).find(([name]) => name === field)?.[1] : undefined;
}

describe("what an update left waiting, on the pages", () => {
  test("the notice above every page says how many copies stand behind and opens the list; it says nothing while none waits", () => {
    let opened = 0;
    const many = expand(h(UpdatesNotice, { waiting: 3, onList: () => opened++ }));
    expect(textOf(many)).toContain("An update changed 3 shipped files you keep your own copy of");
    expect(textOf(many)).toContain("Your copies stand as you left them, so what the update brought does not reach your agents until you take it.");
    press(many, "See them");
    expect(opened).toBe(1);
    const one = textOf(expand(h(UpdatesNotice, { waiting: 1, onList: () => undefined })));
    expect(one).toContain("An update changed a shipped file you keep your own copy of");
    expect(one).toContain("Your copy stands as you left it");
    expect(textOf(expand(h(UpdatesNotice, { waiting: 0, onList: () => undefined })))).toBe("");
    // On the list itself the notice offers no way to it.
    expect(elements(expand(h(UpdatesNotice, { waiting: 2, onList: null }))).some((e) => e.type === "button")).toBe(false);
    expect(startOf([UPDATES_VIEW])).toEqual({ folder: "", file: null, updates: true });
    expect(addressOf("@global/rules", null, "", true)).toEqual([UPDATES_VIEW]);
  });

  test("the list names each file with what the update changed and what his copy is, and each press makes its call and says what was done", async () => {
    const { client, asked } = askingClient();
    let last: FilesShown = NO_FILES;
    const control = filesControl(filesCalls(client, CHAT), () => ({ entries: 5, bytes: 1000 }), (s) => (last = s), { folder: "", file: null, updates: true });
    const lists = () => asked.filter((a) => a.key === "GET /api/v1/files-updates" && sent(a.query, "path") === undefined);
    const applies = () => asked.filter((a) => a.key === "POST /api/v1/files-updates/apply");
    // The list is asked for every chat's levels, whatever chat the page is on.
    expect(lists()).toHaveLength(1);
    expect(lists()[0]?.query).toBeUndefined();
    lists()[0]?.answer({ waiting: 5, files: ALL, done: [] });
    await settle();
    expect(last.updates.viewing).toBe(true);

    let page = view(last, CHAT);
    expect(page.text).toContain("An update lays the shipped files again and never changes a file of your own.");
    expect(elements(page.tree).filter((e) => e.props["data-update"] !== undefined).map((e) => e.props["data-update"])).toEqual(["@global/.agents/scribe.md", "@global/LEDGER.md", "@global/.rules/quiet.md", "rules/tides.md", "agents/pilot.md", "@global/.agents/keeper.md"]);
    const scribe = textOf(rowOf(page.tree, "data-update", SCRIBE.path));
    expect(scribe).toContain("Yours, for every chat");
    expect(scribe).toContain("12 lines added, 3 lines taken out");
    expect(scribe).toContain("merges cleanly");
    expect(textOf(rowOf(page.tree, "data-update", TIDES.path))).toContain("This chat's");
    expect(textOf(rowOf(page.tree, "data-update", TIDES.path))).toContain("2 places to settle");
    expect(textOf(rowOf(page.tree, "data-update", LEDGER.path))).toContain("You changed nothing in this copy: it is the shipped file as it was before the update of");
    expect(textOf(rowOf(page.tree, "data-update", OWN.path))).toContain("not made from any shipped file RPE has a record of");
    // A copy he never changed and one no merge is offered for have no press to apply; one whose shipped file is gone is taken away or kept.
    for (const file of [LEDGER, OWN, PILOT]) expect(textOf(rowOf(page.tree, "data-update", file.path))).not.toContain("Apply the update to my file");
    expect(textOf(rowOf(page.tree, "data-update", PILOT.path))).toContain("The chat the-quiet-lamp-chatothe");
    expect(textOf(rowOf(page.tree, "data-update", PILOT.path))).toContain("An update took the shipped file away");
    press(rowOf(page.tree, "data-update", PILOT.path), "Take mine away too");
    // One he settled is listed apart, with no press to keep it again.
    expect(textOf(rowOf(page.tree, "data-update", KEPT.path))).toContain("You settled this on");
    expect(textOf(rowOf(page.tree, "data-update", KEPT.path))).not.toContain("Keep mine as it is");
    press(rowOf(page.tree, "data-update", SCRIBE.path), "Apply the update to my file");
    press(rowOf(page.tree, "data-update", LEDGER.path), "Take the shipped file");
    press(rowOf(page.tree, "data-update", OWN.path), "Keep mine as it is");
    press(page.tree, "Apply to all that merge cleanly (2)");
    press(rowOf(page.tree, "data-update", SCRIBE.path), "What the update changed");
    expect(page.calls).toEqual(["update:shipped:chat-other|agents/pilot.md", "update:merge:|@global/.agents/scribe.md", "update:shipped:|@global/LEDGER.md", "update:keep:|@global/.rules/quiet.md", "updates-clean", "update-lines:|@global/.agents/scribe.md"]);

    // Apply: the call names the file and the hash the list gave; the row then says what was done and offers the way back, and the list is read again.
    control.applyUpdate(updateKey(SCRIBE), "merge");
    expect(applies().at(-1)?.body).toEqual({ path: SCRIBE.path, level: "global", how: "merge", expect: SCRIBE.hash });
    applies().at(-1)?.answer(applied(SCRIBE, "merged"));
    await settle();
    expect(lists()).toHaveLength(2);
    lists()[1]?.answer({ waiting: 4, files: ALL.filter((f) => f !== SCRIBE), done: [] });
    await settle();
    page = view(last, CHAT);
    expect(textOf(rowOf(page.tree, "data-update-done", SCRIBE.path))).toContain("Applied: your file now holds the update's changes with your own. Its text as it was is kept as an earlier version.");
    press(rowOf(page.tree, "data-update-done", SCRIBE.path), "Put my file back as it was");
    expect(page.calls).toEqual(["update-back:|@global/.agents/scribe.md"]);

    // Take the shipped file, and keep mine.
    control.applyUpdate(updateKey(LEDGER), "shipped");
    expect(applies().at(-1)?.body).toMatchObject({ path: LEDGER.path, how: "shipped", expect: LEDGER.hash });
    applies().at(-1)?.answer(applied(LEDGER, "shipped"));
    await settle();
    control.applyUpdate(updateKey(OWN), "keep");
    expect(applies().at(-1)?.body).toMatchObject({ path: OWN.path, how: "keep" });
    applies().at(-1)?.answer(applied(OWN, "kept"));
    await settle();
    page = view(last, CHAT);
    expect(textOf(rowOf(page.tree, "data-update-done", LEDGER.path))).toContain("Your copy is taken away. What it held is kept as an earlier version. The shipped file is in force.");
    expect(textOf(rowOf(page.tree, "data-update-done", LEDGER.path))).toContain("Bring my copy back");
    expect(textOf(rowOf(page.tree, "data-update-done", OWN.path))).toContain("Yours stands as it is. This update is not offered for it again");

    // The way back: the earlier version is read and written as the file again, and the update is settled for it.
    control.putBack(updateKey(SCRIBE));
    asked.filter((a) => a.key === "GET /api/v1/files-versions/*").at(-1)?.answer({ path: SCRIBE.path, gone: false, versions: [], version: { at: 4242, bytes: 4, hash: "h0", text: "Mine" } });
    await settle();
    expect(asked.filter((a) => a.key === "PUT /api/v1/files/*").at(-1)).toMatchObject({ params: { "*": SCRIBE.path }, body: { level: "global", text: "Mine" } });
    asked.filter((a) => a.key === "PUT /api/v1/files/*").at(-1)?.answer({ file: null });
    await settle();
    expect(applies().at(-1)?.body).toMatchObject({ path: SCRIBE.path, how: "keep" });
    applies().at(-1)?.answer(applied(SCRIBE, "kept"));
    await settle();
    expect(last.updates.done[updateKey(SCRIBE)]).toMatchObject({ did: "back", version: null });

    // A merge with places to settle is settled in the editor: the merged text with each place marked, his file as it is beside it.
    const merged = "Tide rule.\n<<<<<<< yours\nMine at ebb.\n=======\nTheirs at ebb.\n>>>>>>> the update\nMore.\n<<<<<<< yours\nMine at flood.\n=======\nTheirs at flood.\n>>>>>>> the update\n";
    const mine = "Tide rule.\nMine at ebb.\nMore.\nMine at flood.\n";
    control.applyUpdate(updateKey(TIDES), "merge");
    const detail = asked.filter((a) => a.key === "GET /api/v1/files-updates" && sent(a.query, "path") === TIDES.path).at(-1);
    expect(detail?.query).toEqual({ chat: CHAT, path: TIDES.path, level: "chat" });
    detail?.answer({ waiting: 1, files: [{ ...TIDES, lines: [], merged: { text: merged, conflicts: [{ line: 2, part: "body", mine: ["Mine at ebb."], theirs: ["Theirs at ebb."] }, { line: 8, part: "body", mine: ["Mine at flood."], theirs: ["Theirs at flood."] }] } }] });
    asked.filter((a) => a.key === "GET /api/v1/files/*" && a.params["*"] === TIDES.path).at(-1)?.answer({ path: TIDES.path, level: "chat", kind: "yours", bytes: mine.length, hash: TIDES.hash, editable: true, text: mine, more: false });
    await settle();
    expect(last.updates.viewing).toBe(false);
    expect(last.open).toMatchObject({ path: TIDES.path, saved: mine, draft: { text: merged, level: "chat" }, settling: { places: 2 }, compare: { kind: "settle", text: mine } });
    page = view(last, CHAT);
    expect(page.text).toContain("Settle the update for this file");
    expect(page.text).toContain("2 places still marked.");
    expect(elements(page.tree).find((e) => e.props["data-editor"] !== undefined)?.props.children).toBe(merged);
    press(page.tree, "Leave my file as it is");
    const settled = "Tide rule.\nTheirs at ebb.\nMore.\nMine at flood.\n";
    control.draft({ text: settled, level: "chat" });
    expect(view(last, CHAT).text).toContain("No place is marked any more");
    press(view(last, CHAT).tree, "Save it as settled");
    control.save();
    expect(applies().at(-1)?.body).toEqual({ chat: CHAT, path: TIDES.path, level: "chat", how: "text", expect: TIDES.hash, text: settled });
    applies().at(-1)?.answer(applied(TIDES, "written"));
    await settle();
    expect(last.open).toMatchObject({ saved: settled, settling: null, compare: null });
    expect(last.updates.done[updateKey(TIDES)]).toMatchObject({ did: "written", version: 4242 });
    control.stop();
  });

  test("every file that merges cleanly is applied at one press, a copy he never changed among them, and a refusal is said under its file", async () => {
    const { client, asked } = askingClient();
    let last: FilesShown = NO_FILES;
    const elsewhere: string[] = [];
    const control = filesControl(filesCalls(client, null), () => ({ entries: 5, bytes: 1000 }), (s) => (last = s), { folder: "", file: null, updates: true }, () => undefined, (file) => elsewhere.push(file.path));
    asked.find((a) => a.key === "GET /api/v1/files-updates")?.answer({ waiting: 5, files: ALL, done: [] });
    await settle();
    control.applyClean();
    const applies = () => asked.filter((a) => a.key === "POST /api/v1/files-updates/apply");
    // One after another: the next is asked once the one before has answered. Neither the one with places to settle, the one with no base, the one whose shipped file is gone, nor the one he settled.
    expect(applies().map((a) => sent(a.body, "path"))).toEqual([SCRIBE.path]);
    applies()[0]?.answer(applied(SCRIBE, "merged"));
    await settle();
    expect(applies().map((a) => [sent(a.body, "path"), sent(a.body, "how")])).toEqual([[SCRIBE.path, "merge"], [LEDGER.path, "merge"]]);
    applies()[1]?.fail(new Error("@global/LEDGER.md has changed since it was read: nothing was removed."));
    await settle();
    expect(last.updates.done[updateKey(SCRIBE)]?.did).toBe("merged");
    expect(last.updates.refused[updateKey(LEDGER)]).toContain("has changed since it was read");
    expect(textOf(rowOf(view(last, null).tree, "data-update", LEDGER.path))).toContain("RPE did not do that");
    // With no chat open, a chat's own file is named by its folder, and its merge is settled on that chat's page: the page is sent there.
    expect(textOf(rowOf(view(last, null).tree, "data-update", TIDES.path))).toContain("The chat the-drowned-bell-chatcald");
    control.applyUpdate(updateKey(TIDES), "merge");
    expect(elsewhere).toEqual([TIDES.path]);
    // What the update changed is read for one file when it is opened, and shown line by line.
    control.updateLines(updateKey(OWN));
    asked.filter((a) => a.key === "GET /api/v1/files-updates" && sent(a.query, "path") === OWN.path).at(-1)?.answer({ waiting: 1, files: [{ ...OWN, lines: [{ op: "removed", text: "No bells after dusk." }, { op: "added", text: "No bells after the evening gun." }], merged: null }] });
    await settle();
    expect(textOf(rowOf(view(last, null).tree, "data-update", OWN.path))).toContain("+ No bells after the evening gun.");
    control.stop();
  });
});
