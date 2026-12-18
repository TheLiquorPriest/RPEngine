// Regression tests for WS2/WS4 tree, reader reach, bounded keptAnswerFile, long-line grep,
// guidance/tree read caching, and Assistant familyTools filtering. Every name and text is invented.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentRef, Layer } from "../../src/shared/host-contracts";
import type { FileRead, FilesPort, FileWatcher, Scope } from "rp-harness/contracts";
import { hostDisk, type HostDisk, machineEnv, type NodeWatchOptions } from "rp-harness/helpers";
import { WriteQueue } from "../../src/app";
import { loadGuidance } from "../../src/app/guidance";
import { migrate, Migrations } from "../../src/app/migrations";
import type { App } from "../../src/app";
import { openTestPgDb } from "../helpers/pg-test";
import { type AssistantDeps, type AssistantFamily, familyTools } from "../../src/assistant/kit";
import { ASSISTANT_DEFAULTS } from "../../src/assistant/settings";
import type { GuidanceFiles } from "../../src/iface/texts";
import { CharacterCalls, layDefaults, SHIPPED_FOLDER, TREE_MIGRATIONS, TreeChats, treeFiles, turnFolderName } from "../../src/tree/index";
import { READ_CACHE_MAX_BYTES, READ_CACHE_MAX_ENTRY_BYTES } from "../../src/tree/files";
import { keptAnswerFile } from "../../src/tree/layout";

const USER = "user-quay";
const CHAT = "chat-lantern";

async function put(root: string, rel: string, text: string): Promise<void> {
  const full = join(root, rel);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, text);
}

describe("WS2/WS4 tree reach, keptAnswerFile, long-line grep, and caching", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
  });

  async function setup(opts: { castGroup?: (scope: Scope, plays: string) => Promise<string | null>; unreachedTurns?: (scope: Scope) => Promise<readonly string[]> | readonly string[]; wrapDisk?: (disk: HostDisk) => HostDisk; watch?: NodeWatchOptions; readCacheMaxBytes?: number; readCacheMaxEntryBytes?: number } = {}) {
    const root = await mkdtemp(join(tmpdir(), "rpe-ws2-tree-"));
    dirs.push(root);
    const files = join(root, "files");
    const scratch = join(root, "scratch");
    const rph = join(root, "rph");
    const rpe = join(root, "rpe");
    await mkdir(rph, { recursive: true });
    await mkdir(rpe, { recursive: true });
    await put(rpe, ".prompts/sample.md", "---\nformat: lines\n---\nhi: Hello {{who}}.\n");
    await put(rpe, ".tools/sample_tool.md", "---\ndescription: A sample tool.\n---\nReads the quay.\n");

    const pg = await openTestPgDb();
    const db = pg.db;
    const migrations = new Migrations();
    migrations.add("files", TREE_MIGRATIONS);
    await migrate(db, migrations, { user: USER, version: "test", backups: join(root, "backups"), now: () => 1 });
    const writes = new WriteQueue(db, 50);
    let clock = Date.now();
    const now = () => ++clock;
    await layDefaults({ files, scratch, sources: { rph, rpe }, writes, user: USER, now });
    const chats = new TreeChats(db, writes, files);
    const folders = await chats.place(USER, CHAT, { character: { id: "char-ada", name: "Ada" }, chat: { name: "Lantern" } });
    const calls = new CharacterCalls();
    const baseDisk = hostDisk(machineEnv({ cwd: files, watch: opts.watch }), { flushFolders: false });
    const disk = opts.wrapDisk !== undefined ? opts.wrapDisk(baseDisk) : baseDisk;
    const port = treeFiles({
      files,
      user: USER,
      chats,
      disk,
      turnFolder: async (scope: Scope) => (scope.turn === undefined ? null : turnFolderName(1, scope.turn)),
      castCharacter: async (_scope, plays) => (plays === "Ada" ? "c-ada" : plays === "Harlow" ? "c-harlow" : null),
      ...(opts.castGroup !== undefined ? { castGroup: opts.castGroup } : {}),
      ...(opts.unreachedTurns !== undefined ? { unreachedTurns: opts.unreachedTurns } : {}),
      ...(opts.readCacheMaxBytes !== undefined ? { readCacheMaxBytes: opts.readCacheMaxBytes } : {}),
      ...(opts.readCacheMaxEntryBytes !== undefined ? { readCacheMaxEntryBytes: opts.readCacheMaxEntryBytes } : {}),
      characterCalls: calls,
      writes,
      now,
    });
    const chatDir = join(files, "chats", folders.character, folders.chat);
    const close = async () => {
      await writes.close();
      await pg.close();
    };
    return { root, files, chatDir, port, calls, close };
  }

  test("ensemble-spawned and cast-spawned readers get their own given/queries/rescued reach without leaking other agents' files", async () => {
    const s = await setup();
    try {
      const scope: Scope = { user: USER, chat: CHAT, session: "s-1", turn: "t-1" };
      const offTurn: Scope = { user: USER, chat: CHAT, session: "s-1" };
      const turnDir = "sessions/s-1/turns/turn-1-t1/";

      const ensembleReader: AgentRef = { id: "reader-1", definition: "reader", parent: "ensemble:harbor-watch", plays: "harbor-watch" };
      const ensembleReaderNoParent: AgentRef = { id: "reader-2", definition: "reader", plays: "harbor-watch" };
      const sameNameEnsembleReader: AgentRef = { id: "reader-3", definition: "reader", parent: "ensemble:harlow", plays: "Harlow" };
      const ada: AgentRef = { id: "character:c-ada", definition: "character", plays: "Ada" };
      const stranger: AgentRef = { id: "character:stranger", definition: "character", plays: "Stranger" };

      // Record one tool call each for ensembleReader and ada.
      s.calls.heard({ seq: 1, run: "r-1", scope, at: 1, agent: ensembleReader, event: { kind: "tool_started", callId: "call-ens-1", tool: "self_read", args: {} } });
      s.calls.heard({ seq: 2, run: "r-1", scope, at: 2, agent: ada, event: { kind: "tool_started", callId: "call-ada-1", tool: "self_read", args: {} } });

      const erPlaces = await s.port.places(scope, ensembleReader);
      expect(erPlaces.own).toBe("workspace/ensembles/harbor-watch/");
      expect(erPlaces.reads).toEqual([
        "workspace/ensembles/harbor-watch/",
        `${turnDir}cache/given/reader-reader-1.`,
        `${turnDir}queries/reader-reader-1.`,
        `${turnDir}cache/results/call-ens-1.md`,
        `${turnDir}cache/answers/call-ens-1.md`,
        `${turnDir}cache/results/call-ens-1.rescued.md`,
      ]);

      // Ensemble reader without explicit parent still resolves via ensemble group key fallback.
      const erNoParent = await s.port.places(scope, ensembleReaderNoParent);
      expect(erNoParent.own).toBe("workspace/ensembles/harbor-watch/");
      expect(erNoParent.reads).toContain(`${turnDir}cache/given/reader-reader-2.`);

      // When a character and an ensemble share a name ("Harlow"), an ensemble-spawned reader resolves to the ensemble, never the character.
      const sameName = await s.port.places(scope, sameNameEnsembleReader);
      expect(sameName.own).toBe("workspace/ensembles/harlow/");
      expect(sameName.reads).not.toContain("workspace/cast/charlow/");

      // Cast character gets its own per-agent given/queries/results/rescued prefixes, and off-turn uses session cache.
      const adaPlaces = await s.port.places(scope, ada);
      expect(adaPlaces.own).toBe("workspace/cast/cada/");
      expect(adaPlaces.reads).toEqual([
        "workspace/cast/cada/",
        `${turnDir}cache/given/character-character-c-ada.`,
        `${turnDir}queries/character-character-c-ada.`,
        `${turnDir}cache/results/call-ada-1.md`,
        `${turnDir}cache/answers/call-ada-1.md`,
        `${turnDir}cache/results/call-ada-1.rescued.md`,
      ]);
      // Strict isolation: Ada's reads do not prefix another agent's or company head's files.
      const reaches = (places: { reads?: readonly string[] }, path: string) => (places.reads ?? []).some((p) => path.startsWith(p));
      expect(reaches(adaPlaces, `${turnDir}cache/given/character-character-c-ada.doc.md`)).toBe(true);
      expect(reaches(adaPlaces, `${turnDir}queries/character-character-c-ada.call-ada-1.self_read.md`)).toBe(true);
      expect(reaches(adaPlaces, `${turnDir}cache/results/call-ada-1.rescued.md`)).toBe(true);
      expect(reaches(adaPlaces, `${turnDir}cache/given/author-author-1.brief.md`)).toBe(false);
      expect(reaches(adaPlaces, `${turnDir}queries/author-author-1.call-9.lore_read.md`)).toBe(false);
      expect(reaches(adaPlaces, `${turnDir}cache/results/call-ens-1.md`)).toBe(false);
      expect(reaches(adaPlaces, `${turnDir}cache/results/call-ens-1.rescued.md`)).toBe(false);
      expect(reaches(adaPlaces, "workspace/cast/charlow/secret.md")).toBe(false);

      const adaOffTurn = await s.port.places(offTurn, ada);
      expect(adaOffTurn.reads).toContain("sessions/s-1/cache/given/character-character-c-ada.");
      expect(adaOffTurn.reads).toContain("sessions/s-1/queries/character-character-c-ada.");

      // Unresolved character still gets locked out (never falls back to workspace/agents/character/ or ensemble).
      const strangerPlaces = await s.port.places(scope, stranger);
      expect(strangerPlaces.own).toBeUndefined();
      expect(strangerPlaces.writable).toEqual([]);
      expect(strangerPlaces.reads).toEqual([]);
    } finally {
      await s.close();
    }
  });

  test("keptAnswerFile keeps short ids readable and caps+hashes long raw-JSON callIds strictly under 100 bytes", () => {
    expect(keptAnswerFile("call-42")).toBe("call-42.md");
    const longA = `cast_query ${JSON.stringify({ who: ["Mira", "Bram", "Wren"], part: "knowledge", pad: "a".repeat(300), tail: "one" })}`;
    const longB = `cast_query ${JSON.stringify({ who: ["Mira", "Bram", "Wren"], part: "knowledge", pad: "a".repeat(300), tail: "two" })}`;
    const fileA = keptAnswerFile(longA);
    const fileB = keptAnswerFile(longB);
    expect(Buffer.byteLength(fileA, "utf8")).toBeLessThan(100);
    expect(Buffer.byteLength(fileB, "utf8")).toBeLessThan(100);
    expect(fileA).toMatch(/^[A-Za-z0-9._-]+-[0-9a-f]{16}\.md$/);
    expect(fileA).not.toBe(fileB);
    expect(keptAnswerFile(longA)).toBe(fileA);
  });

  test("file_find(by: grep) finds matches far past grepLineChars and across chunk boundaries while bounding snippets to grepLineChars", async () => {
    const s = await setup();
    try {
      const scope: Scope = { user: USER, chat: CHAT, session: "s-1", turn: "t-1" };
      await writeFile(join(s.files, "RPE-global.yml"), "files:\n  grepLineChars: 200\n  grepMs: 2000\n");
      const longLine = `${"x".repeat(12_000)}lantern_beacon${"y".repeat(3_000)}`;
      const boundaryLine = `${"z".repeat(195)}cross_seam${"w".repeat(400)}`;
      await put(s.chatDir, "persistent-workspace/story/single-line.json", `intro line\n${longLine}\nmiddle normal hit_here\n${boundaryLine}\n`);

      const far = await s.port.find(scope, { by: "grep", pattern: "lantern_beacon", path: "persistent-workspace/story/single-line.json" });
      expect(far.status).toBe("found");
      if (far.status !== "found") return;
      expect(far.hits).toHaveLength(1);
      expect(far.hits[0]?.line).toBe(2);
      expect(far.hits[0]?.text).toContain("lantern_beacon");
      expect(far.hits[0]?.text?.length ?? 999).toBeLessThanOrEqual(200);
      expect(far.stopped?.cut).toEqual({ lines: 1, chars: 200 });

      // Match straddling the first chunk edge (around char 200) is still found via chunk overlap.
      const seam = await s.port.find(scope, { by: "grep", pattern: "cross_seam", path: "persistent-workspace/story/single-line.json" });
      expect(seam.status).toBe("found");
      if (seam.status !== "found") return;
      expect(seam.hits).toHaveLength(1);
      expect(seam.hits[0]?.line).toBe(4);
      expect(seam.hits[0]?.text).toContain("cross_seam");
      expect(seam.hits[0]?.text?.length ?? 999).toBeLessThanOrEqual(200);

      // Normal line after a long line keeps its exact original line number.
      const mid = await s.port.find(scope, { by: "grep", pattern: "hit_here", path: "persistent-workspace/story/single-line.json" });
      expect(mid.status).toBe("found");
      if (mid.status !== "found") return;
      expect(mid.hits.map((h) => [h.line, h.text])).toEqual([[3, "middle normal hit_here"]]);
    } finally {
      await s.close();
    }
  });

  test("loadGuidance indexes layer folders once to avoid probing missing overrides, and TreeFiles invalidates read caches on write, disk edit, and symlink", async () => {
    const s = await setup();
    try {
      const scope: Scope = { user: USER, chat: CHAT, session: "s-1", turn: "t-1" };
      const readCalls: string[] = [];
      const findCalls: string[] = [];
      const spyPort: Pick<FilesPort, "layers" | "read" | "find"> = {
        layers: (sc) => s.port.layers(sc),
        read: async (sc, path, range) => {
          readCalls.push(path);
          return s.port.read(sc, path, range);
        },
        find: async (sc, query) => {
          findCalls.push(`${query.by}:${query.path ?? ""}`);
          return s.port.find(sc, query);
        },
      };

      const g = loadGuidance(spyPort, scope);
      const part = await g.part("sample");
      expect(part?.format).toBe("lines");
      // Probing 10 nonexistent prompts should NOT issue 40 files.read calls across the 4 layers!
      readCalls.length = 0;
      for (let i = 0; i < 10; i++) {
        expect(await g.part(`missing-part-${i}`)).toBeUndefined();
      }
      expect(readCalls).toEqual([]);
      // One tool read hits only @shipped/.tools/sample_tool.md (0 reads for empty chat/character/global override folders).
      const tool = await g.tool("sample_tool");
      expect(tool?.description).toBe("A sample tool.");
      expect(readCalls).toEqual(["@shipped/.tools/sample_tool.md"]);

      // TreeFiles read cache serves repeated reads and invalidates immediately on write, external disk edit, and symlink swap.
      const notePath = "persistent-workspace/notes/tide.md";
      const miss1 = await s.port.read(scope, notePath);
      expect(miss1).toEqual({ status: "missing", path: notePath });
      const miss2 = await s.port.read(scope, notePath);
      expect(miss2).toEqual({ status: "missing", path: notePath });

      // Write via TreeFiles -> immediately visible.
      const writer: AgentRef = { id: "gm-1", definition: "gm" };
      expect((await s.port.write(scope, notePath, { op: "write", text: "v1\n" }, writer)).status).toBe("written");
      expect(await s.port.read(scope, notePath)).toMatchObject({ status: "read", text: "v1\n" });

      // External edit on disk -> immediately visible (mtime/size change invalidates cache).
      await writeFile(join(s.chatDir, notePath), "v2 updated externally\n");
      expect(await s.port.read(scope, notePath)).toMatchObject({ status: "read", text: "v2 updated externally\n" });

      // External creation of previously missing symlink -> refused as link!
      const linkPath = "persistent-workspace/notes/escaped.md";
      expect(await s.port.read(scope, linkPath)).toEqual({ status: "missing", path: linkPath });
      await symlink(join(s.files, "RPE-global.yml"), join(s.chatDir, linkPath));
      expect(await s.port.read(scope, linkPath)).toMatchObject({ status: "refused", reason: "link" });

      // `find(by: "list")` caches listings and invalidates cleanly on targeted write or external disk creation.
      const listed1 = await s.port.find(scope, { by: "list", path: "persistent-workspace/notes", depth: 1, limit: Number.POSITIVE_INFINITY });
      expect(listed1.status).toBe("found");
      if (listed1.status === "found") expect(listed1.hits.map((h) => h.path)).toEqual(["persistent-workspace/notes/tide.md"]);
      expect((await s.port.write(scope, "persistent-workspace/notes/harbor.md", { op: "write", text: "low tide\n" }, writer)).status).toBe("written");
      const listed2 = await s.port.find(scope, { by: "list", path: "persistent-workspace/notes", depth: 1, limit: Number.POSITIVE_INFINITY });
      expect(listed2.status).toBe("found");
      if (listed2.status === "found") expect(listed2.hits.map((h) => h.path)).toEqual(["persistent-workspace/notes/harbor.md", "persistent-workspace/notes/tide.md"]);
      await writeFile(join(s.chatDir, "persistent-workspace/notes/buoy.md"), "steady\n");
      const listed3 = await s.port.find(scope, { by: "list", path: "persistent-workspace/notes", depth: 1, limit: Number.POSITIVE_INFINITY });
      expect(listed3.status).toBe("found");
      if (listed3.status === "found") expect(listed3.hits.map((h) => h.path)).toEqual(["persistent-workspace/notes/buoy.md", "persistent-workspace/notes/harbor.md", "persistent-workspace/notes/tide.md"]);

      // A capped `find` port (`stopped.limit`) makes `loadGuidance` fall back to `files.read` instead of dropping files past the cap.
      const cappedReads: string[] = [];
      const cappedPort: Pick<FilesPort, "layers" | "read" | "find"> = {
        layers: (sc) => s.port.layers(sc),
        read: async (sc, path, range) => {
          cappedReads.push(path);
          return s.port.read(sc, path, range);
        },
        find: async () => ({ status: "found", hits: [], stopped: { limit: { max: 0 } } }),
      };
      const cappedTool = await loadGuidance(cappedPort, scope).tool("sample_tool");
      expect(cappedTool?.description).toBe("A sample tool.");
      expect(cappedReads).toContain("@shipped/.tools/sample_tool.md");
    } finally {
      await s.close();
    }
  });

  test("partial @shipped watches do not suppress stat validation for @shipped/moves or unwatched @shipped subfolders", async () => {
    const s = await setup({ watch: { mode: "native" } });
    let watcher: FileWatcher | null = null;
    try {
      const scope: Scope = { user: USER, chat: CHAT, session: "s-1", turn: "t-1" };
      const shippedDir = join(s.files, SHIPPED_FOLDER);
      await put(shippedDir, "moves/custom.yml", "names:\n  definitions:\n    old-scout: scout-v1\n");

      // Watch only `@shipped/` non-recursively and `@shipped/.prompts/` recursively (mirroring RPH Watches.#set, leaving `@shipped/moves/` and `@shipped/.tools/` unwatched).
      const watched = await s.port.watch({ user: USER }, [{ path: "@shipped/" }, { path: "@shipped/.prompts/", recursive: true }], () => undefined);
      expect("mode" in watched).toBe(true);
      if ("mode" in watched) {
        watcher = watched;
        expect(watched.mode).toBe("native");
      }

      // Warm moved table, unwatched `@shipped/.tools/` read, and unwatched `@shipped/.tools/` listing.
      expect((await s.port.moved?.(scope))?.definitions).toEqual({ "old-scout": "scout-v1" });
      expect(await s.port.read(scope, "@shipped/.tools/sample_tool.md")).toMatchObject({ status: "read", text: expect.stringContaining("Reads the quay.") });
      const beforeList = await s.port.find(scope, { by: "list", path: "@shipped/.tools", depth: 1, limit: Number.POSITIVE_INFINITY });
      expect(beforeList.status).toBe("found");
      if (beforeList.status === "found") expect(beforeList.hits.map((h) => h.path)).toEqual(["@shipped/.tools/sample_tool.md"]);

      // Edit `@shipped/moves/custom.yml`, edit `@shipped/.tools/sample_tool.md`, and add `@shipped/.tools/second_tool.md` directly on disk.
      await writeFile(join(shippedDir, "moves/custom.yml"), "names:\n  definitions:\n    old-scout: scout-v2-updated\n");
      await chmod(join(shippedDir, ".tools/sample_tool.md"), 0o644);
      await writeFile(join(shippedDir, ".tools/sample_tool.md"), "---\ndescription: Updated sample tool.\n---\nReads the outer harbor.\n");
      await writeFile(join(shippedDir, ".tools/second_tool.md"), "---\ndescription: Second tool.\n---\nChecks the tide.\n");

      // Every unwatched `@shipped/` cache still stat-validates and sees the disk edits immediately.
      expect((await s.port.moved?.(scope))?.definitions).toEqual({ "old-scout": "scout-v2-updated" });
      expect(await s.port.read(scope, "@shipped/.tools/sample_tool.md")).toMatchObject({ status: "read", text: expect.stringContaining("Reads the outer harbor.") });
      const afterList = await s.port.find(scope, { by: "list", path: "@shipped/.tools", depth: 1, limit: Number.POSITIVE_INFINITY });
      expect(afterList.status).toBe("found");
      if (afterList.status === "found") expect(afterList.hits.map((h) => h.path)).toEqual(["@shipped/.tools/sample_tool.md", "@shipped/.tools/second_tool.md"]);
    } finally {
      if (watcher !== null) await watcher.stop?.(BACKGROUND_CONTEXT);
      await s.close();
    }
  }, 15_000);

  test("familyTools with onlyFamily skips reading unrelated families' prompts and tool files", async () => {
    const readLog: string[] = [];
    const files: GuidanceFiles = {
      read: async (kind, name) => {
        readLog.push(`${kind}:${name}`);
        if (kind === "prompts") return "---\nformat: lines\n---\nok: Done.\n";
        return `---\ndescription: ${name}\n---\nBody.\n`;
      },
    };
    const deps = { app: { log: { error: () => undefined, warn: () => undefined, info: () => undefined, debug: () => undefined } } as unknown as App, turns: () => { throw new Error("unused"); }, services: {}, chatName: async () => null } satisfies AssistantDeps;
    const mkTool = (name: string, family?: string) => ({
      name,
      ...(family !== undefined ? { family } : {}),
      tier: "read" as const,
      properties: {},
      required: [],
      example: {},
      run: async (_args: Record<string, never>, call: { reply: () => ReturnType<AssistantFamily["tools"][number]["run"]> extends Promise<infer R> ? R : never }) => call.reply(),
    });
    const families: AssistantFamily[] = [
      { name: "alpha", tools: [mkTool("alpha_one")] },
      { name: "beta", tools: [mkTool("beta_one"), mkTool("beta_shared", "target")] },
      { name: "gamma", tools: [mkTool("gamma_one")] },
      { name: "target", tools: [mkTool("target_one")] },
    ];
    const tools = await familyTools(families, deps, files, { ...ASSISTANT_DEFAULTS }, { onlyFamily: "target" });
    expect(tools.map((t) => t.name)).toEqual(["beta_shared", "target_one"]);
    expect(readLog).not.toContain("prompts:alpha-answers");
    expect(readLog).not.toContain("prompts:gamma-answers");
    expect(readLog).not.toContain("tools:alpha_one");
    expect(readLog).not.toContain("tools:beta_one");
    expect(readLog).not.toContain("tools:gamma_one");
    expect(readLog).toEqual(["prompts:assistant-answers", "prompts:beta-answers", "tools:beta_shared", "prompts:target-answers", "tools:target_one"]);
  });

  test("TreeFiles.places marks off-path turn folders in unreached while keeping scope.turn and on-path turn folders reachable", async () => {
    const activeTurnFolder = turnFolderName(1, "t-active");
    const droppedTurnFolder = turnFolderName(1, "t-dropped");
    const s = await setup({
      unreachedTurns: async (scope) => [
        `sessions/${scope.session}/turns/${droppedTurnFolder}`,
        `sessions/st-gm/turns/${droppedTurnFolder}/`,
        // Even if the callback mistakenly included the active turn folder, TreeFiles must never hide scope.turn itself!
        `sessions/${scope.session}/turns/${activeTurnFolder}/`,
      ],
    });
    try {
      const scope: Scope = { user: USER, chat: CHAT, session: "s-1", turn: "t-active" };
      const gm: AgentRef = { id: "gm-1", definition: "gm" };

      const gmPlaces = await s.port.places(scope, gm);
      expect(gmPlaces.turn).toBe(`sessions/s-1/turns/${activeTurnFolder}/`);
      expect(gmPlaces.unreached).toContain(`sessions/s-1/turns/${droppedTurnFolder}/`);
      expect(gmPlaces.unreached).toContain(`sessions/st-gm/turns/${droppedTurnFolder}/`);
      expect(gmPlaces.unreached).not.toContain(`sessions/s-1/turns/${activeTurnFolder}/`);

      // Without an agent (forensic HTTP routes), places has no unreached narrowing.
      const hostPlaces = await s.port.places(scope);
      expect(hostPlaces.unreached).toBeUndefined();
    } finally {
      await s.close();
    }
  });

  test("TreeFiles.places caches per-chat sessions/*/turns scans across repeated calls and still picks up newly created off-path turn folders", async () => {
    const activeTurnFolder = turnFolderName(1, "t-active");
    const drop1 = turnFolderName(1, "t-drop-one");
    const drop2 = turnFolderName(1, "t-drop-two");
    const drop3 = turnFolderName(1, "t-drop-three");
    const offPath = [drop1];
    let sessionListCalls = 0;

    const s = await setup({
      unreachedTurns: () => [...offPath, activeTurnFolder],
      wrapDisk: (base) => ({
        ...base,
        list: async (dir) => {
          if (dir.includes("/sessions")) sessionListCalls += 1;
          return await base.list(dir);
        },
      }),
    });

    try {
      const scope: Scope = { user: USER, chat: CHAT, session: "s-1", turn: "t-active" };
      const gm: AgentRef = { id: "gm-1", definition: "gm" };

      // Seed an off-path turn across two sessions on disk before the first `places()` call.
      await put(s.chatDir, `sessions/s-1/turns/${drop1}/queries/probe.md`, "discarded");
      await put(s.chatDir, `sessions/st-gm/turns/${drop1}/queries/probe.md`, "discarded standing");
      await put(s.chatDir, `sessions/s-1/turns/${activeTurnFolder}/queries/live.md`, "active");

      // First `places()` performs the one-time scan and resolves both sessions' copies of `drop1` without hiding `activeTurnFolder`.
      const first = await s.port.places(scope, gm);
      expect(first.unreached).toContain(`sessions/s-1/turns/${drop1}/`);
      expect(first.unreached).toContain(`sessions/st-gm/turns/${drop1}/`);
      expect(first.unreached).not.toContain(`sessions/s-1/turns/${activeTurnFolder}/`);
      const scansAfterFirst = sessionListCalls;
      expect(scansAfterFirst).toBeGreaterThan(0);

      // Repeated `places()` calls hit the cache with ZERO additional `sessions/` directory scans!
      for (let i = 0; i < 10; i += 1) {
        const again = await s.port.places(scope, gm);
        expect(again.unreached).toContain(`sessions/s-1/turns/${drop1}/`);
        expect(again.unreached).toContain(`sessions/st-gm/turns/${drop1}/`);
      }
      expect(sessionListCalls).toBe(scansAfterFirst);

      // A newly written off-path turn folder written through `TreeFiles.write` is picked up immediately with ZERO re-scans!
      const drop2Scope: Scope = { user: USER, chat: CHAT, session: "st-gm", turn: "t-drop-two" };
      const writeRes = await s.port.write(drop2Scope, `sessions/st-gm/turns/${drop2}/queries/late.md`, { op: "write", text: "late drop" }, "harness");
      expect(writeRes.status).toBe("written");
      offPath.push(drop2);
      const afterWrite = await s.port.places(scope, gm);
      expect(afterWrite.unreached).toContain(`sessions/st-gm/turns/${drop2}/`);
      expect(sessionListCalls).toBe(scansAfterFirst);

      // An externally created off-path turn folder (bypassing `TreeFiles.write`) triggers a single refresh scan and then stays cached.
      await put(s.chatDir, `sessions/st-keeper/turns/${drop3}/queries/ext.md`, "external drop");
      offPath.push(drop3);
      const afterExt = await s.port.places(scope, gm);
      expect(afterExt.unreached).toContain(`sessions/st-keeper/turns/${drop3}/`);
      const scansAfterExt = sessionListCalls;
      expect(scansAfterExt).toBeGreaterThan(scansAfterFirst);

      for (let i = 0; i < 5; i += 1) {
        const cachedExt = await s.port.places(scope, gm);
        expect(cachedExt.unreached).toContain(`sessions/st-keeper/turns/${drop3}/`);
      }
      expect(sessionListCalls).toBe(scansAfterExt);
    } finally {
      await s.close();
    }
  });

  test("TreeFiles.readCache enforces total byte cap with LRU eviction and skips single files over the per-entry byte cap", async () => {
    expect(READ_CACHE_MAX_BYTES).toBe(32 * 1024 * 1024);
    expect(READ_CACHE_MAX_ENTRY_BYTES).toBe(4 * 1024 * 1024);

    const diskReads: string[] = [];
    const s = await setup({
      readCacheMaxBytes: 1_000,
      readCacheMaxEntryBytes: 600,
      wrapDisk: (base) => ({
        ...base,
        opened: async (path) => {
          diskReads.push(path);
          return await base.opened(path);
        },
        bytes: async (path) => {
          diskReads.push(path);
          return await base.bytes(path);
        },
      }),
    });
    try {
      const scope: Scope = { user: USER, chat: CHAT, session: "s-1", turn: "t-1" };
      await put(s.chatDir, "persistent-workspace/notes/a.md", "a".repeat(400));
      await put(s.chatDir, "persistent-workspace/notes/b.md", "b".repeat(400));
      await put(s.chatDir, "persistent-workspace/notes/c.md", "c".repeat(400));
      await put(s.chatDir, "persistent-workspace/notes/huge.md", "h".repeat(700));
      diskReads.length = 0;

      // Read a (400 B) and b (400 B) -> both cached (total 800 B <= 1000 B).
      expect(await s.port.read(scope, "persistent-workspace/notes/a.md")).toMatchObject({ status: "read", bytes: 400 });
      expect(await s.port.read(scope, "persistent-workspace/notes/b.md")).toMatchObject({ status: "read", bytes: 400 });
      expect(diskReads.filter((p) => p.endsWith("/a.md"))).toHaveLength(1);
      expect(diskReads.filter((p) => p.endsWith("/b.md"))).toHaveLength(1);

      // Re-read a -> cache hit AND refreshes LRU so b is now the oldest entry.
      expect(await s.port.read(scope, "persistent-workspace/notes/a.md")).toMatchObject({ status: "read", bytes: 400 });
      expect(diskReads.filter((p) => p.endsWith("/a.md"))).toHaveLength(1);

      // Read c (400 B) -> 800 + 400 > 1000 B, so oldest (b) is evicted; a and c remain cached.
      expect(await s.port.read(scope, "persistent-workspace/notes/c.md")).toMatchObject({ status: "read", bytes: 400 });
      expect(diskReads.filter((p) => p.endsWith("/c.md"))).toHaveLength(1);

      // a and c are still cached (0 new disk reads); b was evicted (triggers a 2nd disk read).
      expect(await s.port.read(scope, "persistent-workspace/notes/a.md")).toMatchObject({ status: "read", bytes: 400 });
      expect(await s.port.read(scope, "persistent-workspace/notes/c.md")).toMatchObject({ status: "read", bytes: 400 });
      expect(diskReads.filter((p) => p.endsWith("/a.md"))).toHaveLength(1);
      expect(diskReads.filter((p) => p.endsWith("/c.md"))).toHaveLength(1);
      expect(await s.port.read(scope, "persistent-workspace/notes/b.md")).toMatchObject({ status: "read", bytes: 400 });
      expect(diskReads.filter((p) => p.endsWith("/b.md"))).toHaveLength(2);

      // Reading huge.md (700 B > 600 B entry cap) is never cached and hits disk on every read.
      expect(await s.port.read(scope, "persistent-workspace/notes/huge.md")).toMatchObject({ status: "read", bytes: 700 });
      expect(await s.port.read(scope, "persistent-workspace/notes/huge.md")).toMatchObject({ status: "read", bytes: 700 });
      expect(diskReads.filter((p) => p.endsWith("/huge.md"))).toHaveLength(2);
    } finally {
      await s.close();
    }
  });
});
