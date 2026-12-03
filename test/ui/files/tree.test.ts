// The Files page as a tree of the levels: folders that open in place, a row's own changes (move, copy, delete, download), a folder of his deleted
// with its contents asked about, an upload that is refused past what a request may carry, the versions of deleted files, the pins of every level
// with whether each stands, a turn's folder and a session's files opened from links, and the lasting workspace shown as what it is.

import { describe, expect, test } from "bun:test";
import { h } from "preact";
import type { TreeListed } from "../../../src/shared/api";
import { filesCalls, filesControl, NO_FILES, startOf, addressOf } from "../../../src/ui/pages/files";
import { explainPath, rowCan, sessionDatabaseOf } from "../../../src/ui/pages/files/browse";
import { turnFolderWords } from "../../../src/ui/pages/files/kinds";
import { uploadPath, uploadProblem } from "../../../src/ui/pages/files/make";
import { bodySize, type FilesShown } from "../../../src/ui/pages/files/model";
import { PinsSection, pinStanding } from "../../../src/ui/pages/files/pins";
import { VersionedSection } from "../../../src/ui/pages/files/versions";
import { Folder } from "../../../src/ui/pages/turns/folder";
import { askingClient, settle } from "../asking";
import { elements, expand, press, textOf } from "../vnodes";
import { listed, openFile, row, view } from "./bed";

const LIMITS = () => ({ entries: 50, bytes: 1000 });
const folder = (path: string, level: TreeListed["level"] = "global"): TreeListed => ({ name: path.split("/").at(-1) ?? path, path, folder: true, level, entry: null });
const browse = (items: TreeListed[]) => ({ ...NO_FILES.browse, loading: false, items });
/** An event of the kind a button in a form, or the form itself, gives its handler: the form holds what was typed. */
const inForm = (values: Record<string, string | boolean>) => {
  const querySelector = (selector: string) => {
    const name = selector.match(/name="(\w+)"/)?.[1] ?? "";
    const value = values[name];
    return value === undefined ? null : typeof value === "boolean" ? { checked: value } : { value };
  };
  return { currentTarget: { form: { querySelector }, querySelector }, preventDefault: () => undefined };
};
const clickOf = (tree: unknown, text: string, event: unknown) => {
  const found = elements(tree).filter((e) => (e.type === "button") && textOf(e.props.children) === text);
  if (found.length !== 1) throw new Error(`${found.length} buttons “${text}”`);
  (found[0]?.props.onClick as (event: unknown) => void)(event);
};

describe("the levels as a tree", () => {
  test("a folder opens in place with what it holds, more of it on request, and shuts again; the levels are named as the page names them", async () => {
    const level = folder("@global");
    const page = view({ browse: browse([level, folder("workspace", "chat")]), tree: { "@global": { items: [folder("@global/rules"), listed(row("@global/TURN.md"))], next: "@global/TURN.md", loading: false, problem: null } } }, "chat-calder");
    expect(page.text).toContain("Yours/");
    expect(page.text).toContain("rules/");
    expect(page.text).toContain("TURN.md");
    press(page.tree, "More");
    clickOf(page.tree, "▾", undefined);
    expect(page.calls).toEqual(["expand-more:@global", "expand:@global"]);
    const shut = view({ browse: browse([level]) });
    expect(elements(shut.tree).some((e) => e.props["data-children"] === "@global")).toBe(false);

    // The control reads a folder when it is opened and takes it away when it is shut; a change reads the opened folders again.
    const { client, asked } = askingClient();
    let last: FilesShown = NO_FILES;
    const control = filesControl(filesCalls(client, "chat-calder"), LIMITS, (s) => (last = s));
    control.expand("@global");
    const opened = asked.filter((a) => a.key === "GET /api/v1/files-list").at(-1);
    expect(opened).toMatchObject({ query: { chat: "chat-calder", folder: "@global", limit: 50 } });
    opened?.answer({ folder: "@global", items: [folder("@global/rules")], next: null, levels: ["global", "chat"], stopped: null });
    await settle();
    expect(last.tree["@global"]?.items.map((i) => i.path)).toEqual(["@global/rules"]);
    control.refresh();
    expect(asked.filter((a) => a.key === "GET /api/v1/files-list" && (a.query as { folder?: string }).folder === "@global")).toHaveLength(2);
    control.expand("@global");
    expect(last.tree["@global"]).toBeUndefined();
    control.stop();
  });

  test("a row of his can be moved, copied, downloaded and deleted (asking, with the choice to keep its versions); a folder of his moved or copied; a shipped file only copied", () => {
    const file = listed(row("@global/rules/a.md"));
    const open = view({ browse: browse([file]), acting: { path: file.path, deleting: false } });
    // Moving is the form's own submit.
    (elements(open.tree).find((e) => e.props["data-row-panel"] === file.path)?.props.onSubmit as (event: unknown) => void)(inForm({ to: "@global/rules/b.md" }));
    clickOf(open.tree, "Copy it there", inForm({ to: "@global/rules/d.md" }));
    clickOf(open.tree, "Copy it there", inForm({ to: "@global/rules/a.md" }));
    press(open.tree, "Download");
    press(open.tree, "Delete…");
    expect(open.calls).toEqual(["move:@global/rules/a.md>@global/rules/b.md", "copy", "download:@global/rules/a.md", "act:@global/rules/a.md:true"]);
    // Deleting asks; the versions are kept unless he says they go too.
    const asking = view({ browse: browse([file]), acting: { path: file.path, deleting: true } });
    expect(asking.text).toContain("Delete @global/rules/a.md? Its earlier versions are kept.");
    clickOf(asking.tree, "Delete it", inForm({ versions: false }));
    clickOf(asking.tree, "Delete it", inForm({ versions: true }));
    press(asking.tree, "Keep it");
    expect(asking.calls).toEqual(["remove-file:@global/rules/a.md:false", "remove-file:@global/rules/a.md:true", "act:@global/rules/a.md:false"]);
    expect(rowCan(folder("skills/walk", "chat"))).toEqual({ move: true, copy: true, del: false, download: false });
    expect(rowCan(folder("@shipped/rules", "shipped"))).toEqual({ move: false, copy: false, del: false, download: false });
    expect(rowCan(listed(row("@shipped/rules/a.md", { level: "shipped", editable: false })))).toEqual({ move: false, copy: true, del: false, download: true });
    expect(rowCan(listed(row("turn-ledger.md", { level: "chat", kind: "generated", editable: false })))).toEqual({ move: false, copy: false, del: false, download: true });
  });

  test("a file deleted from its row keeps its versions unless asked to drop them, and a download is the file's bytes under its name", async () => {
    const { client, asked } = askingClient();
    const delivered: [string, string][] = [];
    const paths: string[] = [];
    const withRaw = { call: client.call, raw: (path: string) => (paths.push(path), Promise.resolve("the bytes")) };
    const control = filesControl(filesCalls(withRaw, "chat-calder"), LIMITS, () => undefined, undefined, (name, text) => delivered.push([name, text]));
    control.removeFile("@global/rules/a.md", false);
    expect(asked.filter((a) => a.key === "DELETE /api/v1/files/*").at(-1)).toMatchObject({ query: { chat: "chat-calder" } });
    expect((asked.filter((a) => a.key === "DELETE /api/v1/files/*").at(-1)?.query as Record<string, unknown>).dropVersions).toBeUndefined();
    control.removeFile("@global/rules/b.md", true);
    expect(asked.filter((a) => a.key === "DELETE /api/v1/files/*").at(-1)).toMatchObject({ query: { chat: "chat-calder", dropVersions: true } });
    control.download("@global/rules/a.md");
    await settle();
    expect(paths).toEqual(["/api/v1/files-raw/%40global/rules/a.md?chat=chat-calder"]);
    expect(delivered).toEqual([["a.md", "the bytes"]]);
    control.stop();
  });
});

describe("upload", () => {
  test("a file is saved at a level in the folder shown, or at the level's top; past what one request may carry the page says so and sends nothing", async () => {
    expect(uploadPath("@global/rules", "global", "x.md")).toBe("@global/rules/x.md");
    expect(uploadPath("@global/rules", "chat", "x.md")).toBe("x.md");
    expect(uploadPath("skills/walk", "chat", "x.md")).toBe("skills/walk/x.md");
    expect(uploadPath("skills/walk", "global", "x.md")).toBe("@global/x.md");
    expect(uploadPath("", "character", "x.md")).toBe("@character/x.md");
    expect(uploadProblem("x.bin", "a\u0000b", 10, 100)).toBe("x.bin is not a text file: only text can be uploaded.");
    expect(uploadProblem("x.md", "fine", 5000, 2048)).toBe("x.md is 4.9 KB as RPE is sent it, more than the 2.0 KB a request may carry (the setting server.maxBodyBytes). Nothing is uploaded.");
    expect(uploadProblem("x.md", "fine", 100, 2048)).toBeNull();

    const { client, asked } = askingClient();
    let last: FilesShown = NO_FILES;
    const control = filesControl(filesCalls(client, "chat-calder"), LIMITS, (s) => (last = s));
    // RPE says what a request may carry.
    const limit = asked.find((a) => a.key === "GET /api/v1/settings/values");
    expect(limit).toMatchObject({ query: { under: "server.maxBodyBytes" } });
    limit?.answer({ values: { "server.maxBodyBytes": 300 }, facts: [] });
    await settle();
    expect(last.uploadLimit).toBe(300);
    const big = "x".repeat(400);
    expect(bodySize("global", big, "chat-calder")).toBeGreaterThan(300);
    control.upload("@global/big.md", "global", big);
    expect(asked.some((a) => a.key === "PUT /api/v1/files/*")).toBe(false);
    expect(last.refusal?.at).toBe("make");
    expect(last.refusal?.words).toContain("a request may carry (the setting server.maxBodyBytes). Nothing was uploaded.");
    control.upload("@global/small.md", "global", "short");
    const put = asked.find((a) => a.key === "PUT /api/v1/files/*");
    expect(put).toMatchObject({ params: { "*": "@global/small.md" }, body: { level: "global", text: "short", chat: "chat-calder" } });
    put?.answer({ file: row("@global/small.md") });
    await settle();
    // What was uploaded is opened.
    expect(last.active).toBe("@global/small.md");
    control.stop();
  });
});

describe("the earlier versions of deleted files, and the pins of every level", () => {
  const FILES = [{ path: "@global/rules/gone.md", versions: 2, last: 4000, gone: true }, { path: "@global/rules/here.md", versions: 1, last: 3000, gone: false }];

  test("a deleted file is listed by the name it had with its versions, one is read, and the file is brought back as it was at one", async () => {
    const calls: string[] = [];
    const props = { busy: false, onReadVersioned: () => calls.push("again"), onOpenVersions: (p: string | null) => calls.push(`open:${p}`), onReadVersion: (at: number) => calls.push(`read:${at}`), onRestoreVersion: (at: number) => calls.push(`restore:${at}`), onOpen: (p: string) => calls.push(`file:${p}`) };
    const listing = expand(h(VersionedSection, { ...props, versioned: { files: FILES, problem: null, open: null } }));
    expect(elements(listing).filter((e) => e.props["data-versioned-file"] !== undefined).map((e) => [e.props["data-versioned-file"], e.props["data-gone"]])).toEqual([["@global/rules/gone.md", "yes"], ["@global/rules/here.md", "no"]]);
    expect(textOf(listing)).toContain("deleted");
    expect(textOf(listing)).toContain("2 earlier versions");
    const opened = expand(h(VersionedSection, { ...props, versioned: { files: FILES, problem: null, open: { path: "@global/rules/gone.md", list: [{ at: 4000, bytes: 3, hash: "h2" }, { at: 3500, bytes: 4, hash: "h1" }], gone: true, problem: null, read: { at: 4000, text: "what it said" } } } }));
    expect(elements(opened).filter((e) => e.props["data-version"] !== undefined).map((e) => e.props["data-version"])).toEqual([4000, 3500]);
    expect(textOf(opened)).toContain("what it said");
    const first = elements(elements(opened).find((e) => e.props["data-version"] === 4000)?.props.children).filter((e) => e.type === "button");
    (first[0]?.props.onClick as () => void)();
    (first[1]?.props.onClick as () => void)();
    // A file that is there is opened, not brought back.
    const here = expand(h(VersionedSection, { ...props, versioned: { files: FILES, problem: null, open: { path: "@global/rules/here.md", list: [{ at: 3000, bytes: 3, hash: "h1" }], gone: false, problem: null, read: null } } }));
    expect(textOf(here)).not.toContain("Bring it back as it was");
    expect(calls).toEqual(["read:4000", "restore:4000"]);

    const { client, asked } = askingClient();
    let last: FilesShown = NO_FILES;
    const control = filesControl(filesCalls(client, "chat-calder"), LIMITS, (s) => (last = s));
    control.readVersioned();
    const all = asked.find((a) => a.key === "GET /api/v1/files-versions");
    expect(all).toMatchObject({ query: { chat: "chat-calder" } });
    all?.answer({ files: FILES });
    await settle();
    expect(last.versioned?.files).toEqual(FILES);
    control.openVersions("@global/rules/gone.md");
    asked.filter((a) => a.key === "GET /api/v1/files-versions/*").at(-1)?.answer({ path: "@global/rules/gone.md", gone: true, versions: [{ at: 4000, bytes: 3, hash: "h2" }], version: null });
    await settle();
    expect(last.versioned?.open).toMatchObject({ path: "@global/rules/gone.md", gone: true, list: [{ at: 4000, bytes: 3, hash: "h2" }] });
    control.restoreVersion(4000);
    asked.filter((a) => a.key === "GET /api/v1/files-versions/*").at(-1)?.answer({ path: "@global/rules/gone.md", gone: true, versions: [], version: { at: 4000, bytes: 3, hash: "h2", text: "what it said" } });
    await settle();
    expect(asked.find((a) => a.key === "PUT /api/v1/files/*")).toMatchObject({ params: { "*": "@global/rules/gone.md" }, body: { level: "global", text: "what it said" } });
    control.stop();
  });

  test("every pin of every level is listed with whether it stands: its file gone, its agent named by no definition, or both there", async () => {
    const pins = [
      { file: "@global/rules/a.md", agent: "gm", level: "global" as const, fileFound: true, agentNamed: true },
      { file: "@global/rules/old.md", agent: "gm", level: "chat" as const, fileFound: false, agentNamed: true },
      { file: "@global/rules/b.md", agent: "ghost", level: "chat" as const, fileFound: true, agentNamed: false },
      { file: "@shipped/rules/c.md", agent: "keeper", level: "character" as const, fileFound: true, agentNamed: null },
    ];
    expect(pins.map((p) => pinStanding(p).words)).toEqual(["stands", "its file is gone", "no agent definition names it", "stands; its agent is not checked here"]);
    const calls: string[] = [];
    const tree = expand(h(PinsSection, { pins: { list: pins, problem: null }, busy: false, onReadPins: () => calls.push("read"), onOpen: (p: string) => calls.push(`open:${p}`), onPin: (p: string, l: string, a: readonly string[], on: boolean) => calls.push(`pin:${p}:${l}:${a.join(",")}:${on}`) }));
    expect(elements(tree).filter((e) => e.props["data-pin"] !== undefined).map((e) => e.props["data-pin"])).toEqual(pins.map((p) => `${p.level}:${p.agent}:${p.file}`));
    expect(textOf(tree)).toContain("Pinned for keeper, in the config of this character's");
    // A pin of a file that is gone is listed, not dropped, and has no way to open it; a character's pin is not unpinned here.
    expect(elements(tree).filter((e) => e.type === "button" && textOf(e.props.children) === "Open it")).toHaveLength(3);
    expect(elements(tree).filter((e) => e.type === "button" && textOf(e.props.children) === "Unpin")).toHaveLength(3);
    press(tree, "Read them again");
    expect(calls).toEqual(["read"]);

    const { client, asked } = askingClient();
    let last: FilesShown = NO_FILES;
    const control = filesControl(filesCalls(client, "chat-calder"), LIMITS, (s) => (last = s));
    control.readPins();
    const read = asked.find((a) => a.key === "GET /api/v1/files-pins");
    expect(read).toMatchObject({ query: { chat: "chat-calder" } });
    read?.answer({ pins });
    await settle();
    expect(last.pins?.list).toEqual(pins);
    control.stop();
  });
});

describe("a turn's folder, a session's files and the lasting workspace", () => {
  test("a turn's folder is found by the id in its name, from a link; a session's folder by its address; both are generated and read only", () => {
    expect(turnFolderWords("a1B2c3D4-e5f6")).toBe("-a1b2c3d4/");
    expect(startOf(["?-a1b2c3d4/"])).toEqual({ folder: "", file: null, search: "-a1b2c3d4/" });
    expect(addressOf(null, null, "-a1b2c3d4/")).toEqual(["?-a1b2c3d4/"]);
    expect(startOf(["sessions/s-1/"])).toEqual({ folder: "sessions/s-1", file: null });
    const { client, asked } = askingClient();
    filesControl(filesCalls(client, "chat-calder"), LIMITS, () => undefined, startOf(["?-a1b2c3d4/"]));
    expect(asked[0]).toMatchObject({ key: "GET /api/v1/files-list", query: { chat: "chat-calder", search: "-a1b2c3d4/" } });
    const generated = listed(row("sessions/s-1/turns/turn-3-a1b2c3d4/world-state.md", { level: "chat", kind: "generated", editable: false }));
    expect(rowCan(generated).move).toBe(false);
    // The Turn page's folder offers the way to the Files page.
    const calls: string[] = [];
    const folderView = expand(h(Folder, { folder: { files: [], problem: null, open: null }, onOpenFile: () => undefined, onCloseFile: () => undefined, onOpenFolder: () => calls.push("files") }));
    press(folderView, "Open it on the Files page");
    expect(calls).toEqual(["files"]);
  });

  test("a session's database is listed with its size and read on the Sessions page, never opened as text; the lasting workspace and the notes say what they are", () => {
    const db = listed(row("sessions/s-1/rph.sqlite", { level: "chat", kind: "generated", editable: false, bytes: 262_144 }));
    const page = view({ browse: browse([db, folder("workspace", "chat"), listed(row("workspace/shared/plan.md", { level: "chat", kind: "notes" }))]) });
    expect(sessionDatabaseOf("sessions/s-1/rph.sqlite")).toBe("s-1");
    expect(sessionDatabaseOf("sessions/s-1/rph.sqlite-wal")).toBe("s-1");
    expect(sessionDatabaseOf("sessions/s-1/other.sqlite")).toBeNull();
    expect(page.text).toContain("rph.sqlite");
    expect(page.text).toContain("256.0 KB");
    expect(page.text).toContain("read on the Sessions page");
    const row1 = elements(page.tree).find((e) => e.props["data-file"] === "sessions/s-1/rph.sqlite");
    expect(elements(row1?.props.children).filter((e) => e.type === "button").map((e) => textOf(e.props.children))).toEqual(["The session"]);
    press(page.tree, "The session");
    expect(page.calls).toEqual(["sessions:s-1"]);
    expect(page.text).toContain("lasting workspace");
    expect(page.text).toContain("The lasting workspace: working files its agents keep across swipes, turns and sessions.");
    expect(explainPath({ path: "workspace", folder: true, level: "chat" })).toContain("A swipe or a deleted turn never takes them back");
    expect(explainPath({ path: "notes", folder: true, level: "chat" })).toContain("takes back what a turn wrote");
    expect(explainPath({ path: "rules", folder: true, level: "chat" })).toBeNull();
  });
});
