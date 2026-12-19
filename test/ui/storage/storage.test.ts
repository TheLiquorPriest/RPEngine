// The Storage page: each kind with how long it is kept and the setting that decides it, chats read a page at a
// time, and a prune told first: the dry run says what would go, and the prune takes exactly that plan.

import { describe, expect, test } from "bun:test";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { AppContext, type UiApp } from "../../../src/ui/app";
import { openPage } from "../kept/dom";
import { DatabasePanel, DatabaseView } from "../../../src/ui/pages/storage/database";
import type { StorageStatus, ChatKeepingReply, SettingView, StorageKindsReply, StoragePruneReply, StorageReply } from "../../../src/shared/api";
import { NO_STORAGE, StorageView, type StorageViewProps, storageCalls, storageControl, type StorageShown } from "../../../src/ui/pages/storage";
import { askingClient, settle } from "../asking";
import { elements, expand, press, textOf } from "../vnodes";

const KINDS: StorageKindsReply = { kinds: [{ kind: "turn-folders", name: "Turn folders kept whole", count: 50, bytes: 4_000_000, oldest: Date.UTC(2026, 9, 1), kept: { by: "setting", setting: "retention.turnFolders", value: 50 } }, { kind: "notes", name: "Agents' notes", count: 3, bytes: 900, oldest: null, kept: { by: "chat" } }], lastPrune: null, lastTidy: null };
const CHATS = (names: string[], next: string | null): StorageReply => ({ chats: names.map((n) => ({ chat: n, folder: `${n}-f`, bytes: 1000, areas: { notes: 1, workspace: 0, turns: 2, sessions: 3, standing: 0, windows: 0, files: 4 }, rows: 500, measured: 1 })), next, global: 10, globalNotes: 1, shipped: 20, database: 30, rest: 5 });
const PLAN: StoragePruneReply = { plan: "plan-1", removed: false, files: 12, bytes: 3_000_000, items: [{ kind: "turn-folder", path: "turns/0001", files: 12, bytes: 3_000_000 }], sessionsKept: null };

/** The two settings the kinds name, as the Settings page's route gives them: a name, and what no value means. */
const SETTINGS = new Map<string, SettingView>([
  ["retention.turnFolders", { key: "retention.turnFolders", name: "Turn folders kept whole", unit: null, none: null, unset: null } as unknown as SettingView],
  ["notes.versionsKept", { key: "notes.versionsKept", name: "Turns back note versions are kept", unit: null, none: "all of them", unset: null } as unknown as SettingView],
]);

function view(shown: Partial<StorageShown>) {
  const calls: string[] = [];
  const props: StorageViewProps = { shown: { ...NO_STORAGE, ...shown }, settings: SETTINGS, onSetting: (k) => void calls.push(`setting:${k}`), onMore: () => void calls.push("more"), onNotes: (c) => void calls.push(`notes:${c}`), onKeeping: (c) => void calls.push(`keeping:${c}`), onCompact: (c) => void calls.push(`compact:${c}`), onOpenFile: (c, p) => void calls.push(`file:${c}:${p}`), onPrune: (a) => void calls.push(`prune:${a.what}`), onConfirm: () => void calls.push("confirm"), onDismiss: () => void calls.push("dismiss"), onAskBackup: () => void calls.push("backup"), onMakeBackup: () => void calls.push("make"), onDismissBackup: () => void calls.push("no-backup") };
  const tree = expand(h(StorageView, props));
  return { tree, text: textOf(tree), calls };
}

describe("the Storage page", () => {
  test("a kind a setting decides names the setting and says its value as it reads now: the turn folders' 50, and the note versions' none as the setting words it", () => {
    const page = view({ kinds: KINDS });
    expect(page.text).toContain("Turn folders kept whole");
    expect(page.text).toContain("50 items");
    expect(page.text).toContain("kept as Turn folders kept whole says: 50");
    press(page.tree, "Turn folders kept whole");
    expect(page.calls).toEqual(["setting:retention.turnFolders"]);
    const versions = view({ kinds: { kinds: [{ kind: "note-versions", name: "Versions of notes", count: 4, bytes: 90, oldest: null, kept: { by: "setting", setting: "notes.versionsKept", value: null } }], lastPrune: null, lastTidy: null } });
    expect(versions.text).toContain("kept as Turns back note versions are kept says: all of them");
    expect(view({ kinds: { kinds: [{ kind: "note-versions", name: "Versions of notes", count: 4, bytes: 90, oldest: null, kept: { by: "setting", setting: "notes.versionsKept", value: 2 } }], lastPrune: null, lastTidy: null } }).text).toContain("says: 2");
  });

  test("chats are read a page at a time, each with what it takes in the database", async () => {
    const { client, asked } = askingClient();
    let last: StorageShown = NO_STORAGE;
    const control = storageControl(storageCalls(client), () => 2, (s) => (last = s));
    const first = asked.find((a) => a.key === "GET /api/v1/storage");
    expect(first).toMatchObject({ query: { limit: 2 } });
    first?.answer(CHATS(["a", "b"], "b"));
    await settle();
    expect(last.more).toBe(true);
    control.more();
    const second = asked.filter((a) => a.key === "GET /api/v1/storage").at(-1);
    expect(second).toMatchObject({ query: { limit: 2, after: "b" } });
    second?.answer(CHATS(["c"], null));
    await settle();
    expect(last.chats?.chats.map((c) => c.chat)).toEqual(["a", "b", "c"]);
    expect(last.more).toBe(false);
    expect(view({ chats: last.chats }).text).toContain("500 bytes of the database");
    control.stop();
  });

  test("a prune says first what goes, then takes exactly that plan", async () => {
    const { client, asked } = askingClient();
    let last: StorageShown = NO_STORAGE;
    const control = storageControl(storageCalls(client), () => 50, (s) => (last = s));
    control.ask({ what: "turns", chat: "a" }, "Old turn folders of a-f");
    const dry = asked.filter((a) => a.key === "POST /api/v1/storage-prune").at(-1);
    expect(dry?.body).toEqual({ what: "turns", chat: "a" });
    dry?.answer(PLAN);
    await settle();
    const question = view({ prune: last.prune });
    expect(question.text).toContain("This would take 12 files");
    expect(question.text).toContain("turns/0001");
    control.confirm();
    const real = asked.filter((a) => a.key === "POST /api/v1/storage-prune").at(-1);
    expect(real?.body).toEqual({ what: "turns", chat: "a", plan: "plan-1" });
    real?.answer({ ...PLAN, removed: true });
    await settle();
    expect(view({ prune: last.prune }).text).toContain("It took 12 files");
    control.stop();
  });

  test("a chat's closed sessions are pruned past Closed sessions kept, and the question says how many the setting keeps", async () => {
    const page = view({ chats: CHATS(["a"], null) });
    press(page.tree, "Prune closed sessions past what is kept");
    expect(page.calls).toEqual(["prune:closed-sessions"]);
    const { client, asked } = askingClient();
    let last: StorageShown = NO_STORAGE;
    const control = storageControl(storageCalls(client), () => 50, (s) => (last = s));
    control.ask({ what: "closed-sessions", chat: "a" }, "Closed sessions of a-f past the number kept");
    const dry = asked.filter((a) => a.key === "POST /api/v1/storage-prune").at(-1);
    expect(dry?.body).toEqual({ what: "closed-sessions", chat: "a" });
    dry?.answer({ plan: "p-5", removed: false, files: 3, bytes: 900, items: [{ kind: "session", path: "chats/w/a-f/sessions/s-old", files: 3, bytes: 900 }], sessionsKept: 2 });
    await settle();
    const question = view({ prune: last.prune }).text;
    expect(question).toContain("This would take 3 files, 900 bytes");
    expect(question).toContain("Closed sessions kept keeps 2 closed sessions, which stay, as does any session open, at work, or holding the newest scene.");
    control.stop();
  });

  test("the three things the page describes each have a press, and each says first what it would take or make, with a count and a size", async () => {
    const chat = CHATS(["a"], null).chats;
    const buttons = textOf(view({ chats: { ...CHATS(["a"], null), chats: chat } }).tree);
    expect(buttons).toContain("Prune note versions past what is kept");
    expect(buttons).toContain("Prune decided suggestions past what is kept");
    expect(buttons).toContain("Make a backup now");
    const { client, asked } = askingClient();
    let last: StorageShown = NO_STORAGE;
    const control = storageControl(storageCalls(client), () => 50, (s) => (last = s));
    control.ask({ what: "versions", chat: "a" }, "Note versions of a-f past how far back they are kept");
    asked.filter((a) => a.key === "POST /api/v1/storage-prune").at(-1)?.answer({ plan: "p-2", removed: false, files: 7, bytes: 2_048, items: [{ kind: "note-versions", path: "note versions of a", files: 7, bytes: 2_048 }], sessionsKept: null });
    await settle();
    const question = view({ prune: last.prune }).text;
    expect(question).toContain("This would take 7 note versions, 2.0 KB");
    expect(question).toContain("Note versions past how far back they are kept · 7 note versions");
    control.askBackup();
    asked.find((a) => a.key === "GET /api/v1/backups/next")?.answer({ name: "rpe-backup-20261117T120000Z.tar", database: 5_000_000, files: 40, bytes: 120_000, skipped: [] });
    await settle();
    expect(view({ making: last.making }).text).toContain("This would make one archive, rpe-backup-20261117T120000Z.tar, in the backups folder: the database and");
    expect(view({ making: last.making }).text).toContain("40 files of the tree");
    control.makeBackup();
    asked.find((a) => a.key === "POST /api/v1/backups")?.answer({ name: "rpe-backup-20261117T120000Z.tar", path: "/data/backups/rpe-backup-20261117T120000Z.tar", bytes: 4_000_000, files: 40, sha256: "ab", skipped: [] });
    await settle();
    expect(view({ making: last.making }).text).toContain("Made rpe-backup-20261117T120000Z.tar in the backups folder");
    control.stop();
  });

  test("each kind its setting prunes has a press that asks for that prune over every chat, and Tidy now asks for every kind; the chat line shows its workspace", () => {
    const kinds: StorageKindsReply = {
      kinds: [
        { kind: "sessions-closed", name: "Closed sessions", count: 4, bytes: 9_000, oldest: Date.UTC(2026, 9, 2), kept: { by: "setting", setting: "retention.closedSessions", value: null }, prune: "closed-sessions" },
        { kind: "empty-folders", name: "Empty folders RPE drew", count: 2, bytes: 0, oldest: null, kept: { by: "setting", setting: "storage.tidy.emptyFolders", value: true }, note: "Only inside sessions' folders.", prune: "empty-folders" },
        { kind: "notes", name: "Agents' notes", count: 3, bytes: 900, oldest: null, kept: { by: "chat" } },
      ],
      lastPrune: null,
      lastTidy: null,
    };
    const page = view({ kinds, chats: CHATS(["a"], null) });
    expect(page.text).toContain("Only inside sessions' folders.");
    expect(page.text).toContain("The tidy by itself has never run.");
    expect(page.text).toContain("workspace 0 bytes");
    press(page.tree, "Tidy now");
    const prunes = elements(page.tree).filter((e) => e.type === "button" && textOf(e.props.children) === "Prune by its setting");
    expect(prunes).toHaveLength(2);
    for (const b of prunes) (b.props.onClick as () => void)();
    expect(page.calls).toEqual(["prune:tidy", "prune:closed-sessions", "prune:empty-folders"]);
  });

  test("the tidy by itself's last run says when and what it took, kind by kind; a plan of empty folders counts the folders", async () => {
    const page = view({ kinds: { ...KINDS, lastTidy: { at: Date.UTC(2026, 10, 3, 9), files: 14, bytes: 3_145_728, took: [{ kind: "session", places: 2, files: 12, bytes: 3_000_000 }, { kind: "empty-folder", places: 3, files: 0, bytes: 0 }, { kind: "workspace-file", places: 2, files: 2, bytes: 145_728 }] } } });
    expect(page.text).toContain("took 14 files, 3.0 MB: 2 closed sessions, 3 empty folders, 2 workspace files.");
    const { client, asked } = askingClient();
    let last: StorageShown = NO_STORAGE;
    const control = storageControl(storageCalls(client), () => 50, (s) => (last = s));
    control.ask({ what: "empty-folders" }, "Empty folders RPE drew past what is kept");
    const dry = asked.filter((a) => a.key === "POST /api/v1/storage-prune").at(-1);
    expect(dry?.body).toEqual({ what: "empty-folders" });
    dry?.answer({ plan: "p-3", removed: false, files: 0, bytes: 0, items: [{ kind: "empty-folder", path: "chats/w/c/sessions/s-1/scratch", files: 0, bytes: 0 }], sessionsKept: null });
    await settle();
    const question = view({ prune: last.prune }).text;
    expect(question).toContain("This would take 1 empty folder, 0 bytes");
    expect(question).toContain("chats/w/c/sessions/s-1/scratch · empty");
    control.ask({ what: "tidy" }, "Every kind, as its setting keeps it");
    asked.filter((a) => a.key === "POST /api/v1/storage-prune").at(-1)?.answer({ plan: "p-4", removed: false, files: 0, bytes: 0, items: [], sessionsKept: null });
    await settle();
    expect(view({ prune: last.prune }).text).toContain("Nothing would go: every kind is within what its setting keeps.");
    control.stop();
  });

  test("a backup that would leave out a session another running RPE holds alone says so first, before what it would make, and again once made", async () => {
    const { client, asked } = askingClient();
    let last: StorageShown = NO_STORAGE;
    const control = storageControl(storageCalls(client), () => 50, (s) => (last = s));
    control.askBackup();
    const skipped = [{ path: "files/chats/w/c/sessions/s-9/rph.sqlite", cause: "held" as const, session: "s-9" }];
    asked.find((a) => a.key === "GET /api/v1/backups/next")?.answer({ name: "rpe-backup-20261117T120000Z.tar", database: 5_000_000, files: 40, bytes: 120_000, skipped });
    await settle();
    const words = "This backup does NOT hold the session s-9: its store is open in another running RPE, which holds it alone.";
    const plan = view({ making: last.making }).text;
    expect(plan.indexOf(words)).toBeGreaterThan(-1);
    expect(plan.indexOf(words)).toBeLessThan(plan.indexOf("This would make one archive"));
    control.makeBackup();
    asked.find((a) => a.key === "POST /api/v1/backups")?.answer({ name: "rpe-backup-20261117T120000Z.tar", path: "/data/backups/rpe-backup-20261117T120000Z.tar", bytes: 4_000_000, files: 39, sha256: "ab", skipped });
    await settle();
    const made = view({ making: last.making }).text;
    expect(made.indexOf(words)).toBeGreaterThan(-1);
    expect(made.indexOf(words)).toBeLessThan(made.indexOf("Made rpe-backup"));
    control.stop();
  });

  test("a chat's standing sessions are listed by key with what waits for them and said plainly to live as long as the chat, with no press of their own; a window has its press, and its prune says it cannot come back", () => {
    const keeping: ChatKeepingReply = {
      database: { path: "rph.sqlite", bytes: 120_000, wal: 8_000, shm: 0 },
      earlierStores: [],
      standing: [{ session: "st-character-c-12", path: "sessions/st-character-c-12/", files: 3, bytes: 90_000, database: 80_000, key: "character:c-12", definition: "character", plays: "c-12", state: "idle" as const, stretches: 4, last: { turn: "t-4", status: "done", began: Date.UTC(2026, 10, 1), ended: Date.UTC(2026, 10, 1) }, waiting: { words: 0, payloads: 2 } }],
      windows: [{ name: "gm/table", life: "scene" as const, path: "sessions/s-1/windows/gm/table/", session: "s-1", closed: true, files: 3, bytes: 1_200, written: Date.UTC(2026, 10, 1), inside: [] }],
      turnWindows: { count: 5, bytes: 4_000 },
    };
    const page = view({ chats: CHATS(["c1"], null), kept: "c1", keeping });
    expect(page.text).toContain("character:c-12");
    expect(page.text).toContain("2 things wait for its next stretch");
    expect(page.text).toContain("cannot be removed on its own yet");
    expect(page.text).toContain("which is closed");
    expect(elements(page.tree).filter((e) => e.type === "button" && textOf(e.props.children) === "Remove this window")).toHaveLength(1);
    press(page.tree, "Remove this window");
    expect(page.calls).toEqual(["prune:window"]);
    const asked = view({ prune: { ask: { what: "window", chat: "c1", name: "sessions/s-1/windows/gm/table/" }, title: "The window gm/table of c1-f", plan: { plan: "p", removed: false, files: 3, bytes: 1_200, items: [{ kind: "window", path: "chats/a/c1-f/sessions/s-1/windows/gm/table", files: 3, bytes: 1_200 }], sessionsKept: null }, busy: false, done: null, problem: null } });
    expect(asked.text).toContain("A window removed cannot come back");
    expect(asked.text).toContain("A shared window: chats/a/c1-f/sessions/s-1/windows/gm/table");
  });

  test("the chat's database with its compact press, and earlier stores carried and uncarried with their cause, are shown in keeping view", async () => {
    const keeping: ChatKeepingReply = {
      database: { path: "rph.sqlite", bytes: 64_000, wal: 4_000, shm: 0 },
      earlierStores: [
        { session: "s-carried", sessions: ["s-carried"], keys: [], path: "sessions/s-carried/rph.sqlite", bytes: 24_000, state: { carried: Date.UTC(2026, 10, 2) } },
        { session: "s-uncarried", sessions: [], keys: [], path: "sessions/s-uncarried/rph.sqlite", bytes: 16_000, state: { uncarried: { code: "seat_uncarried", cause: "corrupt header" } } },
      ],
      standing: [],
      windows: [],
      turnWindows: { count: 0, bytes: 0 },
    };
    const page = view({
      chats: CHATS(["c1"], null),
      kept: "c1",
      keeping,
      compacting: { chat: "c1", busy: false, result: { bytes: { before: 64_000, after: 40_000 } }, problem: null },
    });
    expect(page.text).toContain("rph.sqlite");
    expect(page.text).toContain("Compact database");
    expect(page.text).toContain("Compacted:");
    expect(page.text).toContain("s-carried");
    expect(page.text).toContain("Carried");
    expect(page.text).toContain("s-uncarried");
    expect(page.text).toContain("Uncarried");
    expect(page.text).toContain("seat_uncarried: corrupt header");
    expect(page.text).toContain("Prune carried earlier databases");
    press(page.tree, "Compact database");
    press(page.tree, "Prune carried earlier databases");
    expect(page.calls).toEqual(["compact:c1", "prune:earlier-stores"]);
  });
});

test("Storage and Runtime show database health, size and import counts without diagnostics", () => {
  const receipt = { sourceKind: "rpe", sourcePath: "old-private-path", sourceSha256: "hash", sourceBytes: 888, elapsedMs: 9, importedAt: 1765502400000, status: "imported", counts: { chat: 3, turn: 8750, job: 8 }, warnings: ["pg_stat"] };
  let backups = 0;
  const panel = (mode: StorageStatus["mode"], status: StorageStatus["status"], imports = [receipt]) =>
    expand(h(DatabaseView, { status: { mode, status, imports, message: "initdb SELECT", database: "pg_internal", transport: "tcp" },
      failed: false, bytes: 1048576, sizeFailed: false, onRefresh() {}, onBackup() { backups++; } }));
  const local = panel("local", "healthy");
  const text = textOf(local);
  expect(text).toContain("Database: Local PostgreSQL (Healthy)");
  expect(text).toContain("Database size: 1.0 MB");
  expect(text).toContain("Imported from previous SQLite database");
  expect(text).toContain("3 chats · 8,750 turns · 8 jobs");
  expect(text).not.toMatch(/pg_|initdb|SELECT|old-private-path/);
  press(local, "Make a backup");
  expect(backups).toBe(1);
  expect(textOf(panel("external", "healthy", []))).toContain("External PostgreSQL (Connected)");
  expect(textOf(panel("external", "degraded"))).toContain("Needs attention");
  expect(textOf(panel("local", "starting", []))).not.toContain("No previous");
  expect(textOf(panel("local", "closed"))).toContain("Disconnected");
});

test("Runtime reads health on mount and reconnect, and measures the database only on request", async () => {
  const page = openPage();
  const root = page.document.body;
  const mount = root as unknown as HTMLElement;
  const { client, asked } = askingClient();
  const resets = new Set<() => void>();
  const app = { client: { ...client, onReset(fn: () => void) { resets.add(fn); return () => resets.delete(fn); } } } as unknown as UiApp;
  try {
    await act(() => render(h(AppContext.Provider, { value: app }, h(DatabasePanel, { onBackup() {} })), mount));
    expect(asked.map(a => a.key)).toEqual(["GET /api/v1/status/storage"]);
    asked[0]?.answer({ mode: "external", status: "healthy", imports: [] });
    await act(settle);
    expect(root.textContent).toContain("External PostgreSQL (Connected)");
    await act(() => resets.forEach(reset => reset()));
    expect(asked[1]?.key).toBe("GET /api/v1/status/storage");
    asked[1]?.fail(new Error("pg_stat"));
    await act(settle);
    expect(root.textContent).toContain("Database status is unavailable");
    expect(root.textContent).not.toContain("pg_stat");
    await act(() => root.querySelectorAll("button").find(b => b.textContent === "Show database size")!.click());
    expect(asked[2]).toMatchObject({ key: "GET /api/v1/storage", query: { limit: 1 } });
    asked[2]?.answer({ ...CHATS([], null), database: 1048576 });
    await act(settle);
    expect(root.textContent).toContain("Database size: 1.0 MB");
  } finally {
    await act(() => render(null, mount));
    page.close();
  }
  expect(resets.size).toBe(0);
});
