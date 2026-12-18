// Whole-file definition splits (`4.01-definitions.md` §8.2 & §8.3, `4.01-tasks.md` §4.62 (a)-(c) & (e)):
//   1. Split press carries ONLY header lines differing from shipped baseline AND in force (lines overridden
//      by user folder keys at copy level or farther user level never come into force; nearer level does not block).
//   2. Profile and connection-effort overrides in chats are listed with warnings, left out by default, and
//      carried only when explicitly chosen (`carry` / `carryOverridden: true`).
//   3. Lists that differ (`tools`, `out_of_reach`, `reads`, `opening`, `given` with `first:`/`at-hand:`,
//      `purposes`, `speaks`, `starts`) are carried entry by entry; order-only changes are reported, not carried.
//   4. Unchanged body writes NO markdown file; changed body is kept whole as `system-prompt.md` with
//      `prompt.identity: "off"` and lists shipped parts beside it; the `.md` copy is removed and preserved
//      as a file version EVEN WHEN `files.versionsKept` is `0`.
//   5. A whole file not made from any shipped text (own agent) splits whole into YAML files + `system-prompt.md`.
//   6. "Bring all up to date" (`applyAllUpdates` / `POST /api/v1/files-updates/apply-all`) applies clean
//      updates + clean splits and lists remaining non-clean ones.
//   7. First-message whole-file gate & Play chips (`src/turn/whole-files.ts`, `src/play/panel-reads.ts`):
//      names `character` / `ensemble` FIRST, waits until answered, records on turn ledger, builds Author
//      `whole_files` start lines, and surfaces carry-report chip when unseen diffs exist.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { YAML } from "bun";
import type { ListedDefinition } from "../../src/shared/host-contracts";
import { openDatabase, WriteQueue } from "../../src/app/database";
import { migrate, Migrations } from "../../src/app/migrations";
import { createRegistry } from "../../src/engine/registry-impl";
import { ALL_PACKS } from "../../src/packs/index";
import { chipsOf } from "../../src/play/panel-reads";
import { CARRY_REPORT_CHIP, WHOLE_FILES_CHIP } from "../../src/shared/state-view";
import { openStore, STORE_MIGRATIONS } from "../../src/store";
import {
  FileVersions,
  layDefaults,
  OwnFiles,
  previewWholeFileSplit,
  saveCarryReport,
  splitWholeFile,
  TREE_MIGRATIONS,
  TreeChats,
  TreeSuggestions,
} from "../../src/tree/index";
import { routeKit } from "../../src/tree/route-kit";
import { yourFiles } from "../../src/tree/service";
import { detectWholeFiles, recordTurnWholeFiles, turnRunnableWholeFiles, turnWholeFiles, WholeFileGate, wholeFilesStartData } from "../../src/turn/whole-files";

const USER = "user-mariner";
const CHAT = "chat-bell";

async function put(root: string, rel: string, text: string): Promise<void> {
  const full = join(root, rel);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, text);
}

async function exists(path: string): Promise<boolean> {
  return await stat(path).then(
    () => true,
    () => false,
  );
}

const SHIPPED_GM_V1 = [
  "---",
  "name: gm",
  "description: Runs the world.",
  "model: default",
  "effort: medium",
  "tools: [world_query, cast_query, dice_roll]",
  "out_of_reach: [meta]",
  "reads: [ALL-AGENTS, WORLD]",
  "opening: [brief, map]",
  "given: [world:brief, first:cast:stage]",
  "speaks: [author, keeper]",
  "starts: [gm-assistant]",
  "---",
  "You are the GM.",
  "",
  "Keep the world steady.",
  "",
].join("\n");

const SHIPPED_RULE_V1 = "---\nname: tides\ndescription: Tide rule.\n---\nLine one.\nLine two.\n";
const SHIPPED_RULE_V2 = "---\nname: tides\ndescription: Tide rule.\n---\nLine one.\nLine two, updated.\n";

describe("whole-file definition split press, Bring all up to date, and first-message gate (4.62)", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
  });

  async function makeEnv() {
    const root = await mkdtemp(join(tmpdir(), "rpe-split-"));
    dirs.push(root);
    const files = join(root, "files");
    const rph = join(root, "rph");
    const rpe = join(root, "rpe");
    await mkdir(rph, { recursive: true });
    await mkdir(rpe, { recursive: true });

    await put(
      rpe,
      "moves/rpe.yml",
      ["names:", "  definitions:", "    author-assistant: co-writer", "    gm-assistant: co-gm", ""].join("\n"),
    );

    // Lay build 1 shipped whole-file gm.md + rule so `tree_default` records v1 history!
    await put(rpe, ".agents/gm.md", SHIPPED_GM_V1);
    await put(rpe, ".rules/tides.md", SHIPPED_RULE_V1);

    const db = openDatabase(join(root, "rpe.db"), 2_000);
    let clock = 1_700_000_000_000;
    const now = () => (clock += 100);
    const migrations = new Migrations();
    migrations.add("files", TREE_MIGRATIONS);
    migrations.add("store", STORE_MIGRATIONS);
    migrate(db, migrations, { user: USER, version: "test", backups: join(root, "backups"), now });
    // Ensure `kv`, `turn_ledger_meta`, `approval`, and `chip` tables exist for WholeFileGate & chipsOf tests.
    db.run("CREATE TABLE IF NOT EXISTS kv (user TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (user, key))");
    db.run("CREATE TABLE IF NOT EXISTS turn_ledger_meta (user TEXT NOT NULL, turn TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, extra TEXT, PRIMARY KEY (user, turn, kind, key))");
    db.run("CREATE TABLE IF NOT EXISTS approval (user TEXT NOT NULL, id TEXT NOT NULL, chat TEXT NOT NULL, turn TEXT, tool TEXT NOT NULL, lane TEXT NOT NULL, state TEXT NOT NULL, asked INTEGER NOT NULL, PRIMARY KEY (user, id))");
    db.run("CREATE TABLE IF NOT EXISTS chip (user TEXT NOT NULL, id TEXT NOT NULL, chat TEXT NOT NULL, turn TEXT, source TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (user, id))");

    const writes = new WriteQueue(db, 50);
    const chats = new TreeChats(db, writes, files);
    const versions = new FileVersions({ db, writes, now });
    const scratch = join(root, "scratch");
    const own = new OwnFiles({ files, chats, writes, now, versions });

    await layDefaults({ files, scratch, sources: { rph, rpe }, writes, user: USER, now });

    // Now simulate upgrade to build 2: shipped gm becomes a folder with parts, and tides rule updates!
    await rm(join(rpe, ".agents/gm.md"));
    await put(rpe, ".agents/gm/agent.yml", "description: Runs the world.\ntier: head\nlane: world\n");
    await put(rpe, ".agents/gm/config.yml", "effort: medium\n");
    await put(rpe, ".agents/gm/identity.md", "You are the GM.\n");
    await put(rpe, ".agents/gm/rules.md", "Keep the world steady.\n");
    await put(rpe, ".agents/co-writer/agent.yml", "description: Co-writes.\ntier: staff\nlane: story\n");
    await put(rpe, ".agents/co-writer/identity.md", "You are the Co-writer.\n");
    await put(rpe, ".rules/tides.md", SHIPPED_RULE_V2);

    await layDefaults({ files, scratch, sources: { rph, rpe }, writes, user: USER, now });
    const folders = await chats.place(USER, CHAT, { character: { id: "char-wren", name: "Wren" }, chat: { name: "Drowned Bell" } });

    const suggestions = new TreeSuggestions({ db, writes, now, limits: async () => ({ openMost: 20, decidedKept: 20 }) });
    const kit = routeKit({
      files,
      backups: join(root, "backups"),
      copiesKept: 0,
      db,
      writes,
      now,
      chats,
      suggestions,
      turning: () => false,
      stack: async () => [],
      preview: async () => ({ part: { fields: [], missing: [], problems: [] }, values: null }),
      apply: async () => ({ session: null }),
      place: async (u, c) => chats.folders(u, c) ?? (await chats.place(u, c, { character: { id: "char-wren", name: "Wren" }, chat: { name: "Drowned Bell" } })),
      sessions: async () => [],
      standing: async () => [],
      jobsOfNoChat: async () => [],
      measurer: { read: () => null, refresh: () => undefined, measure: async () => ({ bytes: 0, areas: { notes: 0, workspace: 0, turns: 0, sessions: 0, standing: 0, windows: 0, files: 0 }, measured: now() }), stop: () => undefined } as unknown as Parameters<typeof routeKit>[0]["measurer"],
      derived: [],
      dropStored: async () => ({ kept: false }),
      guidance: () => ({ rules: async () => [], definitions: async () => [], stack: async () => [], external: async () => [], problems: async () => [] }),
    });
    const service = yourFiles(kit);

    return { root, files, db, writes, chats, versions, own, service, splitDeps: { files, db, chats, own }, now, folders };
  }

  test("1. carries ONLY differing header lines that are in force; overridden lines never come into force", async () => {
    const { files, splitDeps, db } = await makeEnv();

    // Global whole-file copy of gm changing BOTH `model: Strong` and `effort: high`, with unchanged body.
    const userGm = SHIPPED_GM_V1.replace("model: default", "model: Strong").replace("effort: medium", "effort: high");
    await put(files, ".agents/gm.md", userGm);
    // User already has `effort: low` in `@global/.agents/gm/config.yml` (overriding the whole file's `effort: high`!).
    await put(files, ".agents/gm/config.yml", "effort: low\n");

    const preview = await previewWholeFileSplit(splitDeps, USER, { chat: CHAT, path: "@global/.agents/gm.md" });
    expect(preview.known).toBe(true);
    expect(preview.clean).toBe(true);
    expect(preview.bodyDiffers).toBe(false);
    expect(preview.carry).toContain("connection");
    expect(preview.carry).not.toContain("effort");
    expect(preview.leave.some((l) => l.includes("effort") && l.includes("overridden"))).toBe(true);
    expect(preview.summary).toContain("Split into its own files would carry:");
    expect(preview.summary).toContain("It would leave:");
    expect(preview.speaks).toEqual(["author", "keeper"]);
    expect(preview.starts).toEqual(["co-gm"]);

    const res = await splitWholeFile(splitDeps, USER, { chat: CHAT, path: "@global/.agents/gm.md", expect: preview.hash });
    expect(res.bodyKept).toBe(false);
    expect(await exists(join(files, ".agents/gm.md"))).toBe(false);
    expect(await exists(join(files, ".agents/gm/system-prompt.md"))).toBe(false);

    const cfg = YAML.parse(await readFile(join(files, ".agents/gm/config.yml"), "utf8")) as Record<string, unknown>;
    expect(cfg.connection).toBe("Strong");
    // `effort` MUST remain `low` — the overridden `high` never came into force!
    expect(cfg.effort).toBe("low");

    db.close();
  });

  test("2. profile and connection-effort overrides are listed with warnings and carried only on explicit choice", async () => {
    const { files, splitDeps, folders, db } = await makeEnv();

    // User sets a profile in force for the chat that sets `gm` connection and effort.
    await put(files, `chats/${folders.character}/${folders.chat}/RPE.yml`, "profile: fast\n");
    await put(files, ".profiles/fast/gm/config.yml", "connection: Fast\neffort: minimal\n");

    const userGm = SHIPPED_GM_V1.replace("model: default", "model: Strong").replace("effort: medium", "effort: high");
    await put(files, ".agents/gm.md", userGm);

    const preview = await previewWholeFileSplit(splitDeps, USER, { chat: CHAT, path: "@global/.agents/gm.md" });
    expect(preview.clean).toBe(false);
    expect(preview.overridden.map((o) => o.key).sort()).toEqual(["connection", "effort"]);
    expect(preview.overridden.find((o) => o.key === "connection")?.chats).toContain(CHAT);
    expect(preview.overridden.find((o) => o.key === "connection")?.warning).toContain("stand over");
    // Default carry omits overridden keys!
    expect(preview.carry).not.toContain("connection");
    expect(preview.carry).not.toContain("effort");

    // Split with explicit `carry: ["connection"]` carries ONLY connection, leaving effort!
    const res = await splitWholeFile(splitDeps, USER, { chat: CHAT, path: "@global/.agents/gm.md", carry: ["connection"] });
    expect(res.carried).toContain("connection");
    expect(res.carried).not.toContain("effort");
    const cfg = YAML.parse(await readFile(join(files, ".agents/gm/config.yml"), "utf8")) as Record<string, unknown>;
    expect(cfg.connection).toBe("Strong");
    expect(cfg.effort).toBeUndefined();

    db.close();
  });

  test("3. lists that differ are carried entry by entry; order-only changes are reported and not carried", async () => {
    const { files, splitDeps, db } = await makeEnv();

    const userGm = [
      "---",
      "name: gm",
      "description: Runs the world.",
      "model: default",
      "effort: medium",
      // Added `story_query`, removed `dice_roll`
      "tools: [world_query, cast_query, story_query]",
      // Added `secrets`, removed `meta`
      "out_of_reach: [secrets]",
      // Order-only change on `reads`!
      "reads: [WORLD, ALL-AGENTS]",
      // Added `at-hand:lore:map`, removed `world:brief`
      "given: [first:cast:stage, at-hand:lore:map]",
      // Added `director`, removed `keeper`
      "speaks: [author, director]",
      "starts: [gm-assistant]",
      "---",
      "You are the GM.",
      "",
      "Keep the world steady.",
      "",
    ].join("\n");
    await put(files, ".agents/gm.md", userGm);

    const preview = await previewWholeFileSplit(splitDeps, USER, { chat: CHAT, path: "@global/.agents/gm.md" });
    expect(preview.orderChanges).toContain("reads");
    expect(preview.leave.some((l) => l.includes("reads") && l.includes("order"))).toBe(true);
    expect(preview.carry).toContain("tools.story_query");
    expect(preview.carry).toContain("tools.dice_roll");
    expect(preview.carry).toContain("families.secrets");
    expect(preview.carry).toContain("families.meta");
    expect(preview.carry).toContain("given.lore:map");
    expect(preview.carry).toContain("given.world:brief");
    expect(preview.carry).toContain("speak.director");
    expect(preview.carry).toContain("speak.keeper");

    await splitWholeFile(splitDeps, USER, { chat: CHAT, path: "@global/.agents/gm.md" });

    const toolsYml = YAML.parse(await readFile(join(files, ".agents/gm/tools.yml"), "utf8")) as {
      tools: Record<string, unknown>;
      families: Record<string, unknown>;
    };
    expect(toolsYml.tools.story_query).toBe("held");
    expect(toolsYml.tools.dice_roll).toBe("off");
    expect(toolsYml.families.secrets).toBe("out");
    expect(toolsYml.families.meta).toBe("reach");

    const ctxYml = YAML.parse(await readFile(join(files, ".agents/gm/context.yml"), "utf8")) as {
      reads?: Record<string, unknown>;
      given: Record<string, unknown>;
    };
    // Order-only change on `reads` was NOT written!
    expect(ctxYml.reads).toBeUndefined();
    expect(ctxYml.given["lore:map"]).toBe("at-hand");
    expect(ctxYml.given["world:brief"]).toBe("off");

    const permsYml = YAML.parse(await readFile(join(files, ".agents/gm/permissions.yml"), "utf8")) as {
      speak: Record<string, unknown>;
    };
    expect(permsYml.speak.director).toBe("yes");
    expect(permsYml.speak.keeper).toBe("no");

    db.close();
  });

  test("4. changed body keeps system-prompt.md with prompt.identity: off, lists shipped parts, and preserves removed .md as version EVEN WHEN files.versionsKept is 0", async () => {
    const { files, splitDeps, versions, db } = await makeEnv();

    // Set `files.versionsKept: 0` globally!
    await put(files, "RPE-global.yml", "files:\n  versionsKept: 0\n");

    const customBodyGm = SHIPPED_GM_V1.replace("Keep the world steady.", "Keep the harbor weather fierce.");
    await put(files, ".agents/gm.md", customBodyGm);

    const preview = await previewWholeFileSplit(splitDeps, USER, { chat: CHAT, path: "@global/.agents/gm.md" });
    expect(preview.known).toBe(true);
    expect(preview.bodyDiffers).toBe(true);
    expect(preview.clean).toBe(false);
    expect(preview.shippedParts).toContain("@shipped/.agents/gm/identity.md");
    expect(preview.shippedParts).toContain("@shipped/.agents/gm/rules.md");

    const res = await splitWholeFile(splitDeps, USER, { chat: CHAT, path: "@global/.agents/gm.md" });
    expect(res.bodyKept).toBe(true);
    expect(res.version).not.toBeNull();
    expect(await exists(join(files, ".agents/gm.md"))).toBe(false);

    // Body kept whole as `system-prompt.md` + `prompt.identity: "off"` in `context.yml`.
    const promptBody = await readFile(join(files, ".agents/gm/system-prompt.md"), "utf8");
    expect(promptBody).toContain("Keep the harbor weather fierce.");
    const ctxYml = YAML.parse(await readFile(join(files, ".agents/gm/context.yml"), "utf8")) as {
      prompt: { identity: string };
    };
    expect(ctxYml.prompt.identity).toBe("off");

    // Removed `.md` file was STILL preserved as a file version even though `files.versionsKept` is `0`!
    const keptVersions = versions.list(USER, ".agents/gm.md");
    expect(keptVersions.length).toBeGreaterThanOrEqual(1);
    const savedVersion = versions.read(USER, ".agents/gm.md", res.version!);
    expect(savedVersion?.text).toBe(customBodyGm);

    db.close();
  });

  test("5. whole file not made from any shipped text (own agent) splits whole into YAML files + system-prompt.md", async () => {
    const { files, splitDeps, versions, db } = await makeEnv();

    const ownAgent = [
      "---",
      "name: lantern-keeper",
      "description: Watches the lighthouse.",
      "model: Strong",
      "effort: high",
      "tools: [world_query]",
      "reads: [ALL-AGENTS]",
      "---",
      "You watch the beacon on the cliff.",
      "",
    ].join("\n");
    await put(files, ".agents/lantern-keeper.md", ownAgent);

    const preview = await previewWholeFileSplit(splitDeps, USER, { chat: CHAT, path: "@global/.agents/lantern-keeper.md" });
    expect(preview.known).toBe(false);
    expect(preview.shippedExists).toBe(false);
    expect(preview.clean).toBe(true);

    const res = await splitWholeFile(splitDeps, USER, { chat: CHAT, path: "@global/.agents/lantern-keeper.md" });
    expect(res.bodyKept).toBe(true);
    expect(await exists(join(files, ".agents/lantern-keeper.md"))).toBe(false);
    expect(await readFile(join(files, ".agents/lantern-keeper/system-prompt.md"), "utf8")).toContain("You watch the beacon on the cliff.");

    const agentYml = YAML.parse(await readFile(join(files, ".agents/lantern-keeper/agent.yml"), "utf8")) as Record<string, unknown>;
    expect(agentYml.description).toBe("Watches the lighthouse.");
    const cfgYml = YAML.parse(await readFile(join(files, ".agents/lantern-keeper/config.yml"), "utf8")) as Record<string, unknown>;
    expect(cfgYml.connection).toBe("Strong");
    expect(cfgYml.effort).toBe("high");
    const toolsYml = YAML.parse(await readFile(join(files, ".agents/lantern-keeper/tools.yml"), "utf8")) as { tools: Record<string, unknown> };
    expect(toolsYml.tools.world_query).toBe("held");
    // Own agent does NOT disable shipped identity (`prompt.identity: off`).
    const ctxYml = YAML.parse(await readFile(join(files, ".agents/lantern-keeper/context.yml"), "utf8")) as {
      reads: Record<string, unknown>;
      prompt?: { identity?: string };
    };
    expect(ctxYml.reads["ALL-AGENTS"]).toBe("on");
    expect(ctxYml.prompt?.identity).toBeUndefined();
    expect(versions.list(USER, ".agents/lantern-keeper.md").length).toBeGreaterThanOrEqual(1);

    db.close();
  });

  test("6. Bring all up to date applies clean file updates and clean whole-file splits, listing remaining ones", async () => {
    const { files, service, folders, db } = await makeEnv();

    // Clean update: user copy of tides rule that changed a different line from v2.
    await put(files, ".rules/tides.md", "---\nname: tides\ndescription: Tide rule.\n---\nLine one, custom.\nLine two.\n");
    // Clean split: gm whole file with only model change and unchanged body.
    await put(files, ".agents/gm.md", SHIPPED_GM_V1.replace("model: default", "model: Strong"));
    // Non-clean split: chat-level gm whole file with body diff.
    await put(files, `chats/${folders.character}/${folders.chat}/agents/gm.md`, SHIPPED_GM_V1.replace("Keep the world steady.", "Custom harbor rule."));

    const preview = await service.applyAllUpdates(USER, { chat: CHAT, preview: true });
    expect(preview.preview).toBe(true);
    expect(preview.applied.some((i) => i.kind === "update" && i.path === "@global/.rules/tides.md")).toBe(true);
    expect(preview.applied.some((i) => i.kind === "split" && i.path === "@global/.agents/gm.md")).toBe(true);
    expect(preview.remaining.some((i) => i.kind === "split" && i.path === "agents/gm.md")).toBe(true);
    // Preview wrote nothing!
    expect(await exists(join(files, ".agents/gm.md"))).toBe(true);

    const applied = await service.applyAllUpdates(USER, { chat: CHAT, preview: false });
    expect(applied.preview).toBe(false);
    expect(applied.applied.some((i) => i.kind === "update" && i.path === "@global/.rules/tides.md")).toBe(true);
    expect(applied.applied.some((i) => i.kind === "split" && i.path === "@global/.agents/gm.md")).toBe(true);
    expect(applied.remaining.some((i) => i.kind === "split" && i.path === "agents/gm.md")).toBe(true);

    // Clean items were applied; non-clean item stays on disk for manual choice!
    expect(await exists(join(files, ".agents/gm.md"))).toBe(false);
    expect(await exists(join(files, ".agents/gm/config.yml"))).toBe(true);
    expect(await readFile(join(files, ".rules/tides.md"), "utf8")).toContain("Line two, updated.");
    expect(await exists(join(files, `chats/${folders.character}/${folders.chat}/agents/gm.md`))).toBe(true);

    db.close();
  });

  test("7. first-message whole-file gate & chips name character/ensemble first, record on turn ledger, and show carry report chip", async () => {
    const { db, writes, now } = await makeEnv();

    // Build a minimal store chat so `chipsOf` resolves the chat path.
    const store = openStore({
      db,
      registry: createRegistry(ALL_PACKS),
      areas: [],
      worlds: () => undefined,
      now,
    });
    const userStore = store.user(USER);
    const turn = await writes.run(() => {
      userStore.createChat({ id: CHAT });
      return userStore.beginTurn({ chat: CHAT, kind: "new", generation: "g-1", on: null });
    }, "create test chat and turn");

    const defs: ListedDefinition[] = [
      { name: "gm", description: "GM", path: "@global/.agents/gm.md", level: "global", replaces: [], off: false, tools: [], outOfReach: [], reads: [], given: [], runsOn: { connection: null, model: null, effort: null, sent: null, from: { connection: { by: "default" }, model: { by: "connection" }, effort: { by: "provider" } }, profile: null } },
      { name: "ensemble", description: "Ensemble", path: "@global/.agents/ensemble.md", level: "global", replaces: [], off: false, tools: [], outOfReach: [], reads: [], given: [], runsOn: { connection: null, model: null, effort: null, sent: null, from: { connection: { by: "default" }, model: { by: "connection" }, effort: { by: "provider" } }, profile: null } },
      {
        name: "character",
        description: "Character",
        path: "@global/.agents/character/agent.yml",
        level: "global",
        replaces: [],
        off: false,
        tools: [],
        outOfReach: [],
        reads: [],
        given: [],
        sources: [{ key: "prompt.identity", path: "@global/.agents/character/context.yml", level: "global", value: "off" }],
        parts: [{ part: "system-prompt", path: "@global/.agents/character/system-prompt.md", level: "global", hash: "abc" }],
        runsOn: { connection: null, model: null, effort: null, sent: null, from: { connection: { by: "default" }, model: { by: "connection" }, effort: { by: "provider" } }, profile: null },
      },
    ];

    const detected = detectWholeFiles(defs);
    // People's definitions (`character`, `ensemble`) MUST come FIRST!
    expect(detected.map((d) => d.name)).toEqual(["character", "ensemble", "gm"]);
    expect(detected[0]?.kind).toBe("kept-body");
    expect(detected[1]?.kind).toBe("whole-file");

    // Author's `start.md` `whole_files` shape.
    const startData = wholeFilesStartData(detected);
    expect(startData?.lines.map((l) => l.name)).toEqual(["character", "ensemble", "gm"]);
    expect(startData?.lines[0]?.holds_back).toBeTruthy();

    // WholeFileGate pauses turn, surfaces §5.1 line 597 chip, and resumes on "play_as_is".
    let currentDefs = defs;
    const gate = new WholeFileGate({
      db,
      writes,
      now,
      definitionsOf: async () => currentDefs,
      splitClean: async () => {
        currentDefs = [];
        return ["@global/.agents/gm.md"];
      },
    });

    const ac = new AbortController();
    const waitPromise = gate.check(USER, CHAT, defs, ac.signal);
    // Allow microtasks to persist waiting row into `kv`.
    await new Promise((r) => setTimeout(r, 20));

    // Also add an unseen carry report diff so §5.1 line 598 chip shows too!
    await saveCarryReport(writes, USER, CHAT, now(), 1, [
      {
        agent: "author",
        run: {},
        same: false,
        differ: [{ key: "effort", today: "medium", now: "high" }],
      } as unknown as Parameters<typeof saveCarryReport>[5][number],
    ]);

    const chips = chipsOf(db, userStore, USER, CHAT);
    const wfChip = chips.find((c) => c.id === `${WHOLE_FILES_CHIP}${CHAT}`);
    expect(wfChip).toBeDefined();
    expect(chips[0]?.id).toBe(`${WHOLE_FILES_CHIP}${CHAT}`);
    expect(wfChip?.label).toBe("Some agents still run on files from an earlier build: character, ensemble, gm.");
    expect(wfChip?.detail).toContain("Played as they are, this turn is not this build's.");
    expect(wfChip?.actions.map((a) => a.label)).toEqual(["Bring the files up to date", "Play as they are"]);

    const carryChip = chips.find((c) => c.id === `${CARRY_REPORT_CHIP}${CHAT}`);
    expect(carryChip).toBeDefined();
    expect(carryChip?.label).toBe("The update moved your settings for each agent into that agent's own files. 1 did not come out the same.");
    expect(carryChip?.detail).toContain("author, general: effort was medium and is now high.");
    expect(carryChip?.actions.map((a) => a.label)).toEqual(["Open the Agents page"]);

    // Answer "play_as_is": turn unblocks, chip clears, and turn ledger records the whole-file names.
    const answer = await gate.answer(USER, CHAT, "play_as_is");
    expect(answer.answered).toBe(true);
    const gateOutcome = await waitPromise;
    expect(gateOutcome.action).toBe("proceed");
    expect(gateOutcome.items.map((i) => i.name)).toEqual(["character", "ensemble", "gm"]);

    await recordTurnWholeFiles(writes, USER, turn.id, gateOutcome.items);
    expect(turnWholeFiles(db, USER, turn.id)).toEqual(["character", "ensemble", "gm"]);

    // Next message in the same chat with the same whole files proceeds immediately without asking again!
    const second = await gate.check(USER, CHAT, defs, ac.signal);
    expect(second.action).toBe("proceed");
    expect(second.items.map((i) => i.name)).toEqual(["character", "ensemble", "gm"]);

    // Unrelated custom or non-turn whole-file definitions appear in `detectWholeFiles` (Files/Agents)
    // but do NOT block `WholeFileGate` on a chat turn unless configured as `turn.lead` or `tools.reader`.
    const emptyRunsOn = { connection: null, model: null, effort: null, sent: null, from: { connection: { by: "default" as const }, model: { by: "connection" as const }, effort: { by: "provider" as const } }, profile: null };
    const mkDef = (name: string, path: string, level: "global" | "chat"): ListedDefinition => ({
      name,
      description: name,
      path,
      level,
      replaces: [],
      off: false,
      tools: [],
      outOfReach: [],
      reads: [],
      given: [],
      runsOn: emptyRunsOn,
    });
    const nonTurnDefs: ListedDefinition[] = [
      mkDef("gm-rehearsal", "@global/.agents/gm-rehearsal.md", "global"),
      mkDef("tide_reader", "@global/.agents/tide_reader.md", "global"),
      mkDef("assistant", "@global/.agents/assistant.md", "global"),
      mkDef("build-refine", "@global/.agents/build-refine.md", "global"),
    ];
    expect(detectWholeFiles(nonTurnDefs).map((d) => d.name).sort()).toEqual(["assistant", "build-refine", "gm-rehearsal", "tide_reader"]);
    expect(turnRunnableWholeFiles(nonTurnDefs)).toEqual([]);

    const chat2 = "chat-scoped-wf";
    let waitedCount = 0;
    const gate2 = new WholeFileGate({
      db,
      writes,
      now,
      definitionsOf: async () => currentDefs2,
      splitClean: async () => {
        currentDefs2 = nonTurnDefs;
        return ["agents/gm.md"];
      },
    });
    let currentDefs2: ListedDefinition[] = nonTurnDefs;

    // 1. Only unrelated custom / non-turn files: proceeds immediately with zero wait!
    const nonBlocking = await gate2.check(USER, chat2, nonTurnDefs, ac.signal, {
      onWait: () => {
        waitedCount++;
      },
    });
    expect(nonBlocking).toEqual({ action: "proceed", items: [] });
    expect(waitedCount).toBe(0);

    // 2. When `turn.lead` or `tools.reader` explicitly names one of those custom definitions, it DOES block!
    expect(turnRunnableWholeFiles(nonTurnDefs, { lead: "gm-rehearsal", reader: "tide_reader" }).map((d) => d.name).sort()).toEqual(["gm-rehearsal", "tide_reader"]);

    // 3. Adding `@chat/agents/gm.md` alongside `@global/.agents/gm-rehearsal.md` triggers `WholeFileGate`,
    // calls `onWait`, and names ONLY `gm`; splitting `gm` cleanly unblocks even though `gm-rehearsal` remains!
    currentDefs2 = [...nonTurnDefs, mkDef("gm", "agents/gm.md", "chat")];
    const wait2 = gate2.check(USER, chat2, currentDefs2, ac.signal, {
      onWait: () => {
        waitedCount++;
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(waitedCount).toBe(1);
    expect(gate2.waiting(USER, chat2)?.names).toEqual(["gm"]);
    const brought = await gate2.answer(USER, chat2, "bring_up_to_date");
    expect(brought.openFiles).toBe(false);
    expect(brought.remaining).toEqual([]);
    expect(await wait2).toEqual({ action: "proceed", items: [] });

    db.close();
  });
});
