// The Files page with its editor: files open as tabs, each with a mark where its text is not saved, and closing one that holds unsaved text asks;
// a save sends the hash the file was read with, and a file that changed since (HTTP 409 with its hash now) is shown as it now is beside his text, to
// keep his or to take the file's; a file's problems stand on their lines; a file is compared with the shipped file, with each update's change and
// with each earlier version, and an earlier version is restored as a new save. The editor's mount is stood in for by a fake that records what it is
// given: the test bed's page cannot run CodeMirror's view.

import { describe, expect, test } from "bun:test";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { AppContext, type UiApp } from "../../../src/ui/app";
import { createGuard } from "../../../src/ui/guard";
import { RpeError, type RpeClient } from "../../../src/ui/client";
import { FilesPage, filesCalls, filesControl, NO_FILES } from "../../../src/ui/pages/files";
import type { FilesShown } from "../../../src/ui/pages/files/model";
import { type Asked, askingClient, settle } from "../asking";
import { openPage, PageEvent, type PageElement } from "../kept/dom";
import { elements, press } from "../vnodes";
import { fakeKept, listed, openFile, row, view } from "./bed";

const LIMITS = () => ({ entries: 50, bytes: 1000 });

/** The file's first read, as RPE answers it. */
const read = (path: string, text: string, over: Record<string, unknown> = {}) => ({ path, level: "global", kind: "yours", bytes: text.length, hash: "h1", editable: true, text, ...over });

describe("files open as tabs", () => {
  test("each open file is a tab with a mark where its text is not saved; a clean one closes at once, one with unsaved text asks first", async () => {
    const { client, asked } = askingClient();
    let last: FilesShown = NO_FILES;
    const control = filesControl(filesCalls(client, "chat-calder"), LIMITS, (s) => (last = s));
    control.open("@global/a.md");
    control.open("@global/b.md");
    for (const a of asked.filter((q) => q.key === "GET /api/v1/files/*")) a.answer(read(String(a.params["*"]), `text of ${a.params["*"]}`));
    await settle();
    expect(last.tabs.map((t) => t.path)).toEqual(["@global/a.md", "@global/b.md"]);
    expect(last.active).toBe("@global/b.md");
    // Opening a file already open shows it as it stands, and reads nothing.
    const reads = asked.length;
    control.open("@global/a.md");
    expect(last.active).toBe("@global/a.md");
    expect(asked.length).toBe(reads);
    control.draft({ text: "changed", level: "global" });
    expect(last.tabs.map((t) => t.draft.text)).toEqual(["changed", "text of @global/b.md"]);
    const shown = view({ ...last });
    expect(elements(shown.tree).filter((e) => e.props["data-tab"] !== undefined).map((e) => [e.props["data-tab"], e.props["data-unsaved"]])).toEqual([["@global/a.md", "yes"], ["@global/b.md", "no"]]);
    expect(shown.text).toContain("a.md ●");
    control.closeTab("@global/b.md");
    expect(last.tabs.map((t) => t.path)).toEqual(["@global/a.md"]);
    // Closing the one with unsaved text asks; keeping it leaves it, closing it takes it away with its text.
    control.closeTab("@global/a.md");
    expect(last.closing).toBe("@global/a.md");
    expect(last.tabs).toHaveLength(1);
    const asking = view({ ...last });
    expect(asking.text).toContain("a.md has changes you have not saved");
    press(asking.tree, "Keep it open");
    press(asking.tree, "Close it and lose them");
    expect(asking.calls).toEqual(["keep-open", "discard"]);
    control.keepOpen();
    expect(last.closing).toBeNull();
    control.closeTab("@global/a.md");
    control.discard();
    expect(last.tabs).toEqual([]);
    expect(last.active).toBeNull();
    control.stop();
  });

  test("going back to the folder keeps the tabs open with their text, and a tab is the file's own however many times it is opened", async () => {
    const { client, asked } = askingClient();
    let last: FilesShown = NO_FILES;
    const control = filesControl(filesCalls(client, null), LIMITS, (s) => (last = s));
    control.open("@global/a.md");
    asked.filter((q) => q.key === "GET /api/v1/files/*")[0]?.answer(read("@global/a.md", "abc"));
    await settle();
    control.draft({ text: "abcd", level: "global" });
    control.close();
    expect(last.open).toBeNull();
    expect(last.tabs[0]?.draft.text).toBe("abcd");
    control.select("@global/a.md");
    expect(last.open?.draft.text).toBe("abcd");
    control.stop();
  });
});

describe("saving with the hash the file was read with", () => {
  async function opened() {
    const { client, asked } = askingClient();
    let last: FilesShown = NO_FILES;
    const control = filesControl(filesCalls(client, "chat-calder"), LIMITS, (s) => (last = s));
    control.open("@global/rules/a.md");
    asked.find((q) => q.key === "GET /api/v1/files/*")?.answer(read("@global/rules/a.md", "the rule", { hash: "h1" }));
    await settle();
    return { control, asked, state: () => last };
  }
  const puts = (asked: Asked[]) => asked.filter((q) => q.key === "PUT /api/v1/files/*");

  test("a save sends the hash of the read as `expect`, and once it is written the file is read again for the hash to send next", async () => {
    const { control, asked, state } = await opened();
    control.draft({ text: "the rule, changed", level: "global" });
    expect(state().tabs[0]).toMatchObject({ saved: "the rule" });
    control.save();
    expect(puts(asked)[0]).toMatchObject({ params: { "*": "@global/rules/a.md" }, body: { level: "global", text: "the rule, changed", expect: "h1", chat: "chat-calder" } });
    puts(asked)[0]?.answer({ file: row("@global/rules/a.md") });
    await settle();
    // The file as it now stands is read for its hash.
    const again = asked.filter((q) => q.key === "GET /api/v1/files/*").at(-1);
    again?.answer(read("@global/rules/a.md", "the rule, changed", { hash: "h2" }));
    await settle();
    expect(state().tabs[0]).toMatchObject({ saved: "the rule, changed", hash: "h2", conflict: null });
    control.draft({ text: "the rule, changed again", level: "global" });
    control.save();
    expect(puts(asked)[1]).toMatchObject({ body: { expect: "h2" } });
    control.stop();
  });

  test("a save refused because the file changed shows the file as it now is beside his text, and he can keep his text and save over the new hash", async () => {
    const { control, asked, state } = await opened();
    control.draft({ text: "mine", level: "global" });
    control.save();
    puts(asked)[0]?.fail(new RpeError(409, "@global/rules/a.md changed since you read it: nothing was written.", { hash: "h9" }));
    await settle();
    expect(state().tabs[0]?.conflict).toEqual({ hash: "h9", text: null, problem: null });
    expect(state().refusal).toBeNull();
    // The file as it is now is read whole, and stands beside his text.
    asked.filter((q) => q.key === "GET /api/v1/files/*").at(-1)?.answer(read("@global/rules/a.md", "theirs", { hash: "h9" }));
    await settle();
    expect(state().tabs[0]).toMatchObject({ conflict: { hash: "h9", text: "theirs" }, compare: { kind: "conflict", label: "The file as it is now", text: "theirs" } });
    expect(state().tabs[0]?.draft.text).toBe("mine");
    const page = view({ ...state() });
    expect(page.text).toContain("changed since you opened it");
    press(page.tree, "Keep my text and save over it");
    press(page.tree, "Take the file's text");
    expect(page.calls).toEqual(["keep-mine", "take-theirs"]);
    control.keepMine();
    expect(puts(asked)[1]).toMatchObject({ body: { text: "mine", expect: "h9" } });
    puts(asked)[1]?.answer({ file: row("@global/rules/a.md") });
    await settle();
    expect(state().tabs[0]).toMatchObject({ saved: "mine", conflict: null, compare: null });
    control.stop();
  });

  test("or take the file's text in place of his: the editor shows it afresh, the hash is the file's now, and nothing is unsaved", async () => {
    const { control, asked, state } = await opened();
    control.draft({ text: "mine", level: "global" });
    const before = state().tabs[0]?.revision ?? 0;
    control.save();
    puts(asked)[0]?.fail(new RpeError(409, "changed", { hash: "h9" }));
    await settle();
    asked.filter((q) => q.key === "GET /api/v1/files/*").at(-1)?.answer(read("@global/rules/a.md", "theirs", { hash: "h9" }));
    await settle();
    control.takeTheirs();
    expect(state().tabs[0]).toMatchObject({ saved: "theirs", hash: "h9", conflict: null, compare: null });
    expect(state().tabs[0]?.draft.text).toBe("theirs");
    expect(state().tabs[0]?.revision).toBeGreaterThan(before);
    expect(puts(asked)).toHaveLength(1);
    control.stop();
  });

  test("a file deleted since it was read answers 409 with no hash: it is saved again as a new file, with nothing sent to expect; a 409 with no hash field at all is only a refusal", async () => {
    const { control, asked, state } = await opened();
    control.draft({ text: "mine", level: "global" });
    control.save();
    puts(asked)[0]?.fail(new RpeError(409, "@global/rules/a.md is gone: nothing was written.", { hash: null }));
    await settle();
    expect(state().tabs[0]?.conflict).toEqual({ hash: null, text: null, problem: null });
    expect(view({ ...state() }).text).toContain("was deleted since you opened it");
    control.keepMine();
    expect(puts(asked)[1]?.body).toEqual({ level: "global", text: "mine", chat: "chat-calder" });
    puts(asked)[1]?.fail(new RpeError(409, "That name is taken."));
    await settle();
    expect(state().refusal).toEqual({ at: "file", words: "That name is taken." });
    control.stop();
  });
});

describe("earlier versions and the comparisons", () => {
  test("a file's earlier versions are listed, one is shown beside the text, and one is restored as a new save over the hash read", async () => {
    const { client, asked } = askingClient();
    let last: FilesShown = NO_FILES;
    const control = filesControl(filesCalls(client, "chat-calder"), LIMITS, (s) => (last = s));
    control.open("@global/rules/a.md");
    asked.find((q) => q.key === "GET /api/v1/files/*")?.answer(read("@global/rules/a.md", "now", { hash: "h5" }));
    await settle();
    control.versions();
    const listing = asked.find((q) => q.key === "GET /api/v1/files-versions/*");
    expect(listing).toMatchObject({ params: { "*": "@global/rules/a.md" }, query: { chat: "chat-calder" } });
    listing?.answer({ path: "@global/rules/a.md", gone: false, versions: [{ at: 2000, bytes: 3, hash: "h4" }, { at: 1000, bytes: 4, hash: "h3" }], version: null });
    await settle();
    const page = view({ ...last, browse: { ...NO_FILES.browse, loading: false, items: [listed(row("@global/rules/a.md"))] } });
    expect(elements(page.tree).filter((e) => e.props["data-version"] !== undefined).map((e) => e.props["data-version"])).toEqual([2000, 1000]);
    press(page.tree, "Earlier versions");
    expect(page.calls).toEqual(["versions"]);
    control.compareVersion(1000);
    const one = asked.filter((q) => q.key === "GET /api/v1/files-versions/*").at(-1);
    expect(one).toMatchObject({ query: { chat: "chat-calder", at: 1000 } });
    one?.answer({ path: "@global/rules/a.md", gone: false, versions: [], version: { at: 1000, bytes: 4, hash: "h3", text: "then" } });
    await settle();
    expect(last.tabs[0]?.compare).toMatchObject({ kind: "version", text: "then" });
    expect(last.tabs[0]?.compare?.label).toStartWith("Saved on ");
    control.restore(1000);
    asked.filter((q) => q.key === "GET /api/v1/files-versions/*").at(-1)?.answer({ path: "@global/rules/a.md", gone: false, versions: [], version: { at: 1000, bytes: 4, hash: "h3", text: "then" } });
    await settle();
    // The version is the editor's text and is saved as a new save, over the hash of the file as it stands.
    expect(last.tabs[0]?.draft.text).toBe("then");
    expect(asked.filter((q) => q.key === "PUT /api/v1/files/*")[0]).toMatchObject({ body: { text: "then", expect: "h5", level: "global" } });
    control.stop();
  });

  test("the shipped file is read whole to be compared with, and the shipped file as an update left it is the lines the update changed", async () => {
    const { client, asked } = askingClient();
    let last: FilesShown = NO_FILES;
    const control = filesControl(filesCalls(client, null), LIMITS, (s) => (last = s));
    control.open("@global/rules/a.md");
    asked.filter((q) => q.key === "GET /api/v1/files/*").at(-1)?.answer(read("@global/rules/a.md", "mine"));
    // Opening the file lists its folder, whose row names the shipped file of its name.
    asked.filter((q) => q.key === "GET /api/v1/files-list").at(-1)?.answer({ folder: "@global/rules", items: [listed(row("@global/rules/a.md", { shipped: "@shipped/rules/a.md" }))], next: null, levels: ["global"], stopped: null });
    await settle();
    control.compareShipped();
    const shipped = asked.filter((q) => q.key === "GET /api/v1/files/*").at(-1);
    expect(shipped).toMatchObject({ params: { "*": "@shipped/rules/a.md" } });
    shipped?.answer(read("@shipped/rules/a.md", "the default", { level: "shipped", editable: false }));
    await settle();
    expect(last.tabs[0]?.compare).toMatchObject({ kind: "shipped", label: "The shipped file", text: "the default" });
    control.compareUpdate(5000);
    const diff = asked.filter((q) => q.key === "GET /api/v1/files-diff/*").at(-1);
    diff?.answer({ path: "@global/rules/a.md", shipped: "@shipped/rules/a.md", lines: [], update: null, updates: [{ at: 5000, lines: [{ op: "same", text: "keep" }, { op: "removed", text: "old" }, { op: "added", text: "new" }] }] });
    await settle();
    expect(last.tabs[0]?.compare).toMatchObject({ kind: "update", text: "keep\nnew" });
    control.compareOff();
    expect(last.tabs[0]?.compare).toBeNull();
    control.stop();
  });
});

describe("the page with the editor", () => {
  /** A client that answers the page's reads for one chat: the folder, a markdown file with problems on lines, a generated file, and the saves. */
  function bed() {
    const asked: { key: string; params: Readonly<Record<string, string>>; query: unknown; body: unknown }[] = [];
    const files: Record<string, { text: string; hash: string; editable: boolean; kind: string }> = {
      "@global/rules/a.md": { text: "# Rule\n\nThe first.", hash: "h1", editable: true, kind: "yours" },
      "@global/rules/b.yml": { text: "name: b\n", hash: "g1", editable: true, kind: "yours" },
      "turn-ledger.md": { text: "generated", hash: "t1", editable: false, kind: "generated" },
    };
    const client = {
      call: ((key: string, params: Readonly<Record<string, string>>, options?: { query?: unknown; body?: unknown }) => {
        asked.push({ key, params, query: options?.query, body: options?.body });
        if (key === "GET /api/v1/files-list") {
          return Promise.resolve({
            folder: "",
            items: [
              listed(row("@global/rules/a.md", { problems: [{ line: 3, message: "Unknown field" }, { message: "No agents named" }] })),
              listed(row("@global/rules/b.yml")),
              listed(row("turn-ledger.md", { level: "chat", kind: "generated", editable: false })),
            ],
            next: null,
            levels: ["global", "chat"],
            stopped: null,
          });
        }
        if (key === "GET /api/v1/suggestions") return Promise.resolve({ suggestions: [] });
        if (key === "GET /api/v1/files/*") {
          const file = files[params["*"] ?? ""];
          return file === undefined ? Promise.reject(new RpeError(404, "No such file.")) : Promise.resolve({ path: params["*"], level: file.kind === "generated" ? "chat" : "global", bytes: file.text.length, ...file });
        }
        if (key === "PUT /api/v1/files/*") {
          const path = params["*"] ?? "";
          const body = options?.body as { text: string; expect?: string };
          const file = files[path];
          if (file !== undefined) {
            file.text = body.text;
            file.hash = `${file.hash}+`;
          }
          return Promise.resolve({ file: row(path) });
        }
        return Promise.reject(new Error(`not read here: ${key}`));
      }) as RpeClient["call"],
    };
    return { client, asked };
  }

  test("the editor is given the file, its language and its problems on their lines; typing marks the tab unsaved, Mod-S saves with the hash read, and another tab is shown afresh", async () => {
    const page = openPage();
    try {
      const { client, asked } = bed();
      const { kept, editors } = fakeKept();
      const guard = createGuard(() => false);
      const root = page.document.createElement("div") as PageElement;
      const go: string[] = [];
      await act(() => {
        render(h(AppContext.Provider, { value: { client, kept, guard, go: (r: { page: string }) => go.push(r.page) } as unknown as UiApp }, h(FilesPage, { chat: "chat-calder", at: ["@global/rules/a.md"] })), root as unknown as HTMLElement);
      });
      await act(() => settle());
      await act(() => settle());
      const editor = editors.at(-1);
      expect(editors).toHaveLength(1);
      expect(editor).toMatchObject({ text: "# Rule\n\nThe first.", language: "markdown", readOnly: false, wrap: true });
      expect(editor?.problems).toEqual([{ line: 3, message: "Unknown field" }, { message: "No agents named" }]);
      const tab = () => root.querySelectorAll("[data-tab]").map((e) => [e.getAttribute("data-tab"), e.getAttribute("data-unsaved")]);
      expect(tab()).toEqual([["@global/rules/a.md", "no"]]);
      // Typing marks the tab; leaving the page now would lose it, and the shell asks.
      await act(() => editor?.type("# Rule\n\nThe first, changed."));
      expect(tab()).toEqual([["@global/rules/a.md", "yes"]]);
      expect(guard.allows({ page: "live", chat: "chat-calder" }, { page: "files", chat: "chat-calder" })).toBe(false);
      expect(guard.allows({ page: "files", chat: "chat-calder", at: ["x"] }, { page: "files", chat: "chat-calder" })).toBe(true);
      await act(() => editor?.save());
      await act(() => settle());
      expect(asked.filter((a) => a.key === "PUT /api/v1/files/*")[0]).toMatchObject({ params: { "*": "@global/rules/a.md" }, body: { level: "global", text: "# Rule\n\nThe first, changed.", expect: "h1", chat: "chat-calder" } });
      await act(() => settle());
      expect(tab()).toEqual([["@global/rules/a.md", "no"]]);
      expect(guard.allows({ page: "live", chat: "chat-calder" }, { page: "files", chat: "chat-calder" })).toBe(true);
      // Another file opens beside it as a tab, shown to the editor afresh; the first stays open.
      const next = root.querySelectorAll("button").find((b) => b.textContent === "b.yml");
      await act(() => next?.click());
      await act(() => settle());
      expect(tab().map((t) => t[0])).toEqual(["@global/rules/a.md", "@global/rules/b.yml"]);
      expect(editors).toHaveLength(1);
      expect(editor?.shown.at(-1)).toBe("name: b\n");
      expect(editor?.language).toBe("yaml");
      // A file RPE generates is read only, with the reason.
      await act(() => root.querySelectorAll("button").find((b) => b.textContent === "turn-ledger.md")?.click());
      await act(() => settle());
      expect(editor?.readOnly).toBe(true);
      expect(root.textContent).toContain("Read only: RPE generates this file, so it cannot be changed here.");
      const wrapBox = root.querySelectorAll("input").find((i) => i.getAttribute("type") === "checkbox" && i.parentNode?.textContent?.includes("Wrap"));
      if (wrapBox === undefined) throw new Error("no wrap choice");
      wrapBox.checked = false;
      await act(() => {
        wrapBox.dispatchEvent(new PageEvent("change"));
      });
      expect(editor?.wrap).toBe(false);
      await act(() => render(null, root as unknown as HTMLElement));
      expect(editor?.destroyed).toBe(true);
      // The page only keeps its own address; it never moves to another page.
      expect(go.every((page) => page === "files")).toBe(true);
    } finally {
      page.close();
    }
  });
});
