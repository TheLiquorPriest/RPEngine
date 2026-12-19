// The Files page: a folder read a page at a time with a search across levels, a file read in pieces, what RPH
// does with each file in its words, a new file at a level, and a file of his under imported/ moved to where its
// kind is read from.

import { describe, expect, test } from "bun:test";
import type { TreeFileRow, TreeListed } from "../../../src/shared/api";
import { NO_FILES, startOf, addressOf } from "../../../src/ui/pages/files";
import { listed, openFile, row, view } from "./bed";
import { importedTarget, KINDS, ownWordingOf, viewPathAt } from "../../../src/ui/pages/files/kinds";
import { fileKindOf } from "../../../src/ui/pages/files/open";
import { filesControl, readWhole, type FilesShown } from "../../../src/ui/pages/files/model";
import { standingOf, unreadIn } from "../../../src/ui/pages/files/standing";
import { askingClient, settle } from "../asking";
import { RpeError } from "../../../src/ui/client";
import { elements, press, textOf } from "../vnodes";
import { filesCalls } from "../../../src/ui/pages/files";

describe("the Files page", () => {
  test("a folder opens a page at a time and the search goes across the levels; the address names a folder or a file", async () => {
    const { client, asked } = askingClient();
    const seen: FilesShown[] = [];
    const control = filesControl(filesCalls(client, "chat-calder"), () => ({ entries: 2, bytes: 100 }), (s) => seen.push(s));
    // The first page of the chat's top, two entries, and the next after "b".
    expect(asked[0]).toMatchObject({ key: "GET /api/v1/files-list", query: { chat: "chat-calder", folder: "", limit: 2 } });
    asked[0]?.answer({ folder: "", items: [listed(row("@global/a.md")), listed(row("@global/b.md"))], next: "b", levels: ["global", "chat"], stopped: null });
    await settle();
    control.more();
    expect(asked.at(-1)).toMatchObject({ query: { folder: "", after: "b", limit: 2 } });
    control.search("lamp");
    expect(asked.at(-1)).toMatchObject({ key: "GET /api/v1/files-list", query: { search: "lamp", limit: 2 } });
    control.stop();
    expect(seen.at(-1)?.browse.search).toBe("lamp");
    expect(startOf(["@global/rules/"])).toEqual({ folder: "@global/rules", file: null });
    expect(startOf(["@global/rules/x.md"])).toEqual({ folder: "@global/rules", file: "@global/rules/x.md" });
    expect(addressOf("@global/rules", null)).toEqual(["@global/rules/"]);
  });

  test("a file opens its first piece, and the next piece goes behind it", async () => {
    const { client, asked } = askingClient();
    let last: FilesShown = NO_FILES;
    const control = filesControl(filesCalls(client, null), () => ({ entries: 5, bytes: 10 }), (s) => (last = s));
    control.open("@global/TURN.md");
    const read = asked.find((a) => a.key === "GET /api/v1/files/*");
    expect(read).toMatchObject({ query: { offset: 0, length: 10 } });
    read?.answer({ path: "@global/TURN.md", level: "global", kind: "yours", bytes: 25, hash: "h1", editable: true, text: "0123456789", from: 0, to: 10, more: true });
    await settle();
    expect(asked.filter(a => a.key === "GET /api/v1/files/*")).toHaveLength(1);
    expect(asked.filter(a => a.key === "GET /api/v1/agents")).toHaveLength(1);
    control.save();
    expect(asked.some(a => a.key === "PUT /api/v1/files/*")).toBe(false);
    control.piece();
    const next = asked.filter((a) => a.key === "GET /api/v1/files/*").at(-1);
    expect(next).toMatchObject({ query: { offset: 10, length: 10 } });
    next?.answer({ path: "@global/TURN.md", level: "global", kind: "yours", bytes: 25, hash: "h1", editable: true, text: "abcdefghij", from: 10, to: 20, more: true });
    await settle();
    expect(last.open?.file?.text).toBe("0123456789");
    expect(last.open?.piece).toBe(true);
    const end = asked.filter(a => a.key === "GET /api/v1/files/*").at(-1);
    expect(end?.query).toMatchObject({ offset: 20 });
    end?.answer({ path: "@global/TURN.md", bytes: 25, hash: "h1", text: "12345", from: 20, to: 25, more: false });
    await settle();
    expect(last.open?.file).toMatchObject({ text: "0123456789abcdefghij12345", more: false });
    control.stop();
  });

  test("each file says in RPH's words what it does with it: held out, an example, read by no agent, a config", () => {
    expect(standingOf(row("@global/rules/a.md", { item: "rules/a", applies: false, held: "needs" }), false).words).toContain("held out: a file its needs: names is not in force");
    expect(standingOf(row("@global/rules/b.md", { item: "rules/b", applies: false, held: "broken", problems: [{ message: "no agents" }] }), false).words).toContain("its header does not parse");
    expect(standingOf(row("@shipped/rules/examples/c.md", { level: "shipped", item: "rules/c", applies: false }), false).words).toBe("an example, never in force");
    expect(standingOf(row("@global/imported/GUIDANCE.md"), true).words).toBe("kept, read by no agent");
    expect(standingOf(row("@global/RPE-global.yml", { isConfig: true }), false).words).toBe("a level's config file");
    expect(unreadIn([listed(row("@global/imported/GUIDANCE.md")), listed(row("@global/TURN.md", { item: "TURN" }))]).has("@global/imported/GUIDANCE.md")).toBe(true);
  });

  test("a file of his under imported/ offers to be moved to where its kind is read from, and a new file is made at a level that holds its kind", () => {
    expect(importedTarget("@global/imported/agents/x.md")).toBe("@global/.agents/x.md");
    expect(importedTarget("imported/skills/s1/SKILL.md")).toBe(".skills/s1/SKILL.md");
    expect(importedTarget("imported/GUIDANCE.md")).toBe("AGENTS.md");
    expect(importedTarget("@global/imported/.prompts/p.md")).toBe("@global/.prompts/p.md");
    expect(importedTarget("@global/rules/x.md")).toBeNull();
    const opened = openFile("@global/imported/agents/x.md");
    const entry = row("@global/imported/agents/x.md");
    const page = view({ open: opened, browse: { ...NO_FILES.browse, loading: false, items: [listed(entry)] } });
    press(page.tree, "Move it to where its kind is read from");
    expect(page.calls).toContain("move:@global/imported/agents/x.md>@global/.agents/x.md");
    // A rule is made at the chat's own level at its top, at yours under its own folder; AGENTS.md has a place only in a chat's levels.
    const rule = KINDS.find((k) => k.id === "rule");
    expect(viewPathAt("chat", rule?.at("engine-silent", "chat") ?? "")).toBe("rules/engine-silent.md");
    expect(viewPathAt("global", rule?.at("engine-silent", "global") ?? "")).toBe("@global/.rules/engine-silent.md");
    expect(KINDS.find((k) => k.id === "agents-md")?.levels(null)).toEqual([]);
    expect(elements(page.tree).some((e) => e.props["data-open"] === "@global/imported/agents/x.md")).toBe(true);
  });

  test("a definition's own file says whose it is, in the folder and open; any other file says nothing of it", () => {
    expect(ownWordingOf("@global/.prompts/character/cast-answers.md")).toBe("character");
    expect(ownWordingOf("@shipped/.tools/character/task.md")).toBe("character");
    expect(ownWordingOf("rules/gm/consent.md")).toBe("gm");
    for (const other of ["@global/.prompts/cast-answers.md", "@global/.rules/examples/rule-fields.md", "@global/.skills/tides/SKILL.md", "persistent-workspace/story/threads.md", "@global/.prompts/character/deeper/cast.md"]) expect(ownWordingOf(other)).toBeNull();
    const path = "@global/.prompts/character/cast-answers.md";
    const opened = openFile(path, { level: "global" });
    const page = view({ open: opened, browse: { ...NO_FILES.browse, loading: false, items: [listed(row(path, { item: "prompts/character/cast-answers" }))] } });
    expect(page.text).toContain("for character: its agents read it in place of the general file of its name");
    expect(page.text).toContain("for character");
  });

  test("a file says which agents it is pinned for, unpinning takes one away, and one press pins it for every agent ticked, one pin after another", async () => {
    const opened = openFile("persistent-workspace/tide-table.md", { level: "chat" });
    const entry = row("persistent-workspace/tide-table.md", { pinnedFor: [{ agent: "gm", level: "chat" }] });
    const page = view({ open: opened, agents: ["gm", "keeper", "narrator"], pinning: { agents: ["keeper", "narrator"], typed: "", level: "global" }, browse: { ...NO_FILES.browse, loading: false, items: [listed(entry)] } });
    expect(page.text).toContain("Pinned for gm, in the config of this chat's");
    press(page.tree, "Unpin");
    press(page.tree, "Pin it for keeper and narrator");
    expect(page.calls).toEqual(["pin:persistent-workspace/tide-table.md:chat:gm:false", "pin:persistent-workspace/tide-table.md:global:keeper,narrator:true"]);

    const { client, asked } = askingClient();
    let last: FilesShown = NO_FILES;
    const control = filesControl(filesCalls(client, "chat-calder"), () => ({ entries: 5, bytes: 10 }), (s) => (last = s));
    control.pinning({ agents: ["keeper", "narrator"], typed: "", level: "global" });
    control.pin("WORLD.md", "global", ["keeper", "narrator"], true);
    const pins = (): typeof asked => asked.filter((a) => a.key === "PUT /api/v1/files-pin/*");
    expect(pins().map((a) => a.body)).toEqual([{ level: "global", agent: "keeper", pinned: true, chat: "chat-calder" }]);
    pins()[0]?.answer({ path: "WORLD.md", file: null });
    await settle();
    expect(pins().map((a) => a.body)).toMatchObject([{ agent: "keeper" }, { agent: "narrator" }]);
    pins()[1]?.answer({ path: "WORLD.md", file: null });
    await settle();
    expect(last.pinning.agents).toEqual([]);
    expect(last.busy).toBe(false);
  });

  test("a row names the kind of file in words, and an open file says what it is for from its own header and whose stacks it is in", () => {
    const kind = (path: string, over: Partial<TreeFileRow> = {}): string => fileKindOf(path, { kind: "yours", ...over }).words;
    expect([kind("@shipped/.rules/aboard.md"), kind("rules/examples/quiet.md"), kind("@global/.skills/combat/SKILL.md"), kind("@shipped/.agents/gm.md"), kind("workflows/swipe.md"), kind("@shipped/TURN.md"), kind("@global/RPE-global.yml", { isConfig: true })]).toEqual(["rule", "example rule", "skill", "agent's definition", "workflow", "instruction file", "config of its level"]);
    const path = "workflows/lantern.md";
    const opened = openFile(path, { level: "chat", text: "---\ndescription: How a lantern-lit turn goes.\nwhen: the player lights a lantern\nsituations:\n  - dusk\n  - cellar\n---\nSteps." });
    const page = view({ open: opened, browse: { ...NO_FILES.browse, loading: false, items: [listed(row(path, { level: "chat", joins: ["author", "gm"] }))] } });
    expect(page.text).toContain("A workflow: the steps of one kind of turn");
    expect(page.text).toContain("How a lantern-lit turn goes.");
    expect(page.text).toContain("When it fits: the player lights a lantern");
    expect(page.text).toContain("Handed whole in these situations: dusk, cellar.");
    expect(page.text).toContain("It is in the stack of author and gm.");
  });

  test("a folder of his is deleted from its row: at once where it is empty; where it holds anything the page asks, in what RPE says it holds, and sends it again with contents", async () => {
    const folder: TreeListed = { name: "walk", path: "skills/walk", folder: true, level: "chat", entry: null };
    // A file is open, so the page does not show the form for a new file, which this test does not render.
    const opened = openFile("WORLD.md", { level: "chat" });
    const page = view({ open: opened, browse: { ...NO_FILES.browse, loading: false, items: [folder, { ...folder, name: "x", path: "@shipped/.skills/x", level: "shipped" }, { ...folder, name: "@global", path: "@global", level: "global" }] } });
    press(page.tree, "Delete");
    expect(page.calls).toEqual(["remove-folder:skills/walk:false"]);

    const { client, asked } = askingClient();
    let last: FilesShown = NO_FILES;
    const control = filesControl(filesCalls(client, "chat-calder"), () => ({ entries: 5, bytes: 10 }), (s) => (last = s));
    control.removeFolder("skills/walk", false);
    const first = asked.filter((a) => a.key === "DELETE /api/v1/files/*").at(-1);
    expect(first).toMatchObject({ params: { "*": "skills/walk" }, query: { chat: "chat-calder" } });
    first?.fail(new RpeError(409, "skills/walk holds 2 files, which would be deleted with it: nothing was deleted."));
    await settle();
    expect(last.deleting).toEqual({ path: "skills/walk", words: "skills/walk holds 2 files, which would be deleted with it: nothing was deleted." });
    expect(last.refusal).toBeNull();
    const asking = view({ open: opened, deleting: last.deleting });
    expect(asking.text).toContain("holds 2 files");
    press(asking.tree, "Delete it with all it holds");
    expect(asking.calls).toEqual(["remove-folder:skills/walk:true"]);
    control.removeFolder("skills/walk", true);
    const again = asked.filter((a) => a.key === "DELETE /api/v1/files/*").at(-1);
    expect(again).toMatchObject({ query: { chat: "chat-calder", contents: true } });
    again?.answer({ removed: "skills/walk" });
    await settle();
    expect(last.deleting).toBeNull();
    // Any other refusal is kept in its words, and nothing is asked.
    control.removeFolder("sessions", false);
    asked.filter((a) => a.key === "DELETE /api/v1/files/*").at(-1)?.fail(new RpeError(403, "sessions is not yours to change: RPE makes it again."));
    await settle();
    expect(last.deleting).toBeNull();
    expect(last.refusal).toEqual({ at: "make", words: "sessions is not yours to change: RPE makes it again." });
    control.stop();
  });
});

test("an empty or loading agent list never claims universal pins, and a preview is labelled and read-only", () => {
  const path = "@global/rules/example.md";
  const open = openFile(path);
  open.file = { ...open.file!, bytes: 131072, to: 65536, more: true };
  const folder: TreeListed = { path: "@global", level: "global", name: "@global", folder: true, entry: null };
  for (const agents of [null, [], ["guide"]]) {
    const page = view({ agents, open, browse: { ...NO_FILES.browse, loading: false, items: [folder, listed(row(path))] } });
    expect(page.text).not.toContain("pinned for every agent");
    expect(page.text).toContain(agents === null ? "Loading agents" : agents.length ? "Pinned for no agent." : "No agent list available");
    expect(page.text).toContain("Showing first 64 KB of 128 KB ·");
    expect(page.text).toContain("Load full file");
    const nodes = elements(page.tree);
    expect(nodes.find(n => n.props["data-editor"] !== undefined)?.props["data-readonly"]).toBe("true");
    const root = nodes.find(n => n.props["data-folder"] === "@global");
    expect(textOf(root?.props.children).match(/Yours/g)).toHaveLength(1);
    expect(nodes.find(n => n.props["data-row-actions"])?.props.style).toMatchObject({ whiteSpace: "nowrap", flexWrap: "nowrap" });
  }
});

test("full text preserves split characters and rejects changes between byte ranges", async () => {
  const original = "abc🌙 café";
  const bytes = new TextEncoder().encode(original);
  const file = openFile("notes.md").file!;
  const read = async (_path: string, from: number, length: number) => {
    const to = Math.min(bytes.length, from + length);
    return { ...file, from, to, bytes: bytes.length, more: to < bytes.length, text: new TextDecoder().decode(bytes.slice(from, to)) };
  };
  for (const length of [1, 4, 5, 6]) expect(await readWhole({ read }, file.path, length)).toBe(original);
  const preview = await read(file.path, 0, 4);
  await expect(readWhole({ read }, file.path, 4, { ...preview, hash: "older" })).rejects.toThrow("file changed");
});
