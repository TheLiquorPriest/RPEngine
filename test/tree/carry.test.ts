// The carry of per-agent settings from config files into agent folders and profile folders (`4.61` items
// (c), (d), (e); `4.01-definitions.md` §8.1): synthetic levels holding every per-agent setting, every
// source and every meaning of `~`, verified against the real harness's `DefinitionsApi.unread`,
// `DefinitionsApi.compareAll` and `problems`, plus the persisted comparison report, post-carry config key
// detection on the Settings routes, file versioning and idempotency.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { YAML } from "bun";
import { createHarness } from "rp-harness";
import type { Scope } from "rp-harness/contract";
import { SHIPPED_GUIDANCE } from "rp-harness/helpers";
import { createFolderHost } from "rp-harness/hosts/folder";
import { openDatabase, WriteQueue } from "../../src/app/database";
import { migrate, Migrations } from "../../src/app/migrations";
import { settingsRoutes } from "../../src/app/settings-routes";
import {
  carriedKeysFor,
  carryReportOf,
  carryScope,
  FileVersions,
  layDefaults,
  levelFiles,
  markCarryReportSeen,
  OwnFiles,
  RPE_GUIDANCE,
  runInstallCarry,
  TREE_MIGRATIONS,
  TreeChats,
  treeFiles,
  unreadSettingsFor,
} from "../../src/tree/index";

const USER = "user-mariner";
const CHAT = "chat-harbor";

async function put(root: string, rel: string, text: string): Promise<void> {
  const full = join(root, rel);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, text);
}

const CONNECTIONS = [
  { id: "primary", name: "Primary", provider: "anthropic", model: "claude-sonnet-4", effort: "low", apiKeyEnv: "FAKE_KEY" },
  { id: "strong", name: "Strong", provider: "anthropic", model: "claude-opus-4", effort: "high", apiKeyEnv: "FAKE_KEY" },
  { id: "fast", name: "Fast", provider: "anthropic", model: "claude-haiku-4", effort: "minimal", apiKeyEnv: "FAKE_KEY" },
];

describe("per-agent settings carry, comparison report and post-carry detection", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
  });

  async function makeEnv() {
    const root = await mkdtemp(join(tmpdir(), "rpe-carry-"));
    dirs.push(root);
    const files = join(root, "files");
    const scratch = join(root, "scratch");
    const rph = join(root, "rph");
    const rpe = join(root, "rpe");
    await mkdir(rph, { recursive: true });
    await mkdir(rpe, { recursive: true });

    // Shipped agent folders, skills and moves table.
    await put(rpe, "moves/rpe.yml", "names:\n  definitions:\n    gm-assistant: co-gm\n    author-assistant: co-writer\n");
    await put(rpe, ".skills/tides/SKILL.md", "---\nname: tides\ndescription: Tide tables.\nbrief: Short tides.\n---\nFull tides.\n");
    await put(rpe, ".agents/author/agent.yml", "description: Writes the story.\ntier: lead\nlane: story\n");
    await put(rpe, ".agents/author/config.yml", "effort: medium\nlimits:\n  calls: 10\n  seconds: 120\n");
    await put(rpe, ".agents/author/skills.yml", 'skills:\n  tides: listed\n');
    await put(rpe, ".agents/author/context.yml", "reads:\n  ALL-AGENTS: on\n");
    await put(rpe, ".agents/author/system-prompt.md", "You are the Author.\n");

    await put(rpe, ".agents/gm/agent.yml", "description: Runs the world.\ntier: lead\nlane: world\nstanding: true\n");
    await put(rpe, ".agents/gm/config.yml", "effort: medium\nlimits:\n  calls: 8\n  seconds: 90\n");
    await put(rpe, ".agents/gm/context.yml", "reads:\n  ALL-AGENTS: on\n");
    await put(rpe, ".agents/gm/system-prompt.md", "You are the GM.\n");

    await put(rpe, ".agents/co-gm/agent.yml", "description: Assists the GM.\ntier: support\nlane: world\n");
    await put(rpe, ".agents/co-gm/config.yml", "effort: low\n");
    await put(rpe, ".agents/co-gm/context.yml", "reads:\n  ALL-AGENTS: on\n");
    await put(rpe, ".agents/co-gm/system-prompt.md", "You are the Co-GM.\n");

    await put(rpe, ".agents/co-writer/agent.yml", "description: Assists the Author.\ntier: support\nlane: story\n");
    await put(rpe, ".agents/co-writer/config.yml", "effort: low\n");
    await put(rpe, ".agents/co-writer/context.yml", "reads:\n  ALL-AGENTS: on\n");
    await put(rpe, ".agents/co-writer/system-prompt.md", "You are the Co-Writer.\n");

    await put(rpe, ".agents/director/agent.yml", "description: Directs off-screen scenes.\ntier: support\nlane: world\n");
    await put(rpe, ".agents/director/config.yml", "effort: low\n");
    await put(rpe, ".agents/director/context.yml", "reads:\n  ALL-AGENTS: on\n");
    await put(rpe, ".agents/director/system-prompt.md", "You are the Director.\n");

    await put(rpe, ".agents/scout/agent.yml", "description: Scouts ahead.\ntier: support\nlane: world\n");
    await put(rpe, ".agents/scout/config.yml", "effort: low\n");
    await put(rpe, ".agents/scout/context.yml", "reads:\n  ALL-AGENTS: on\n");
    await put(rpe, ".agents/scout/system-prompt.md", "You are the Scout.\n");

    const db = openDatabase(join(root, "rpe.db"), 2_000);
    const migrations = new Migrations();
    migrations.add("files", TREE_MIGRATIONS);
    migrate(db, migrations, { user: USER, version: "test", backups: join(root, "backups"), now: () => 1 });
    const writes = new WriteQueue(db, 50);
    let clock = Date.now();
    const now = () => ++clock;

    await layDefaults({ files, scratch, sources: { rph, rpe }, writes, user: USER, now });
    const chats = new TreeChats(db, writes, files);
    const folders = await chats.place(USER, CHAT, { character: { id: "char-wren", name: "Wren" }, chat: { name: "Harbor" } });
    const versions = new FileVersions({ db, writes, now });
    const own = new OwnFiles({ files, chats, writes, now, versions });
    const port = treeFiles({
      files,
      user: USER,
      chats,
      carried: (user, loc) => carriedKeysFor(db, user, loc),
      turnFolder: async () => null,
      writes,
      now,
    });

    const hostDir = join(root, "rph-host");
    await mkdir(join(hostDir, "host"), { recursive: true });
    await writeFile(join(hostDir, "host", "facts.json"), JSON.stringify({ defs: [], values: {} }));
    const host = await createFolderHost({ dir: hostDir, user: USER });
    const models = {
      ...host.models,
      loadConnections: async () => ({ v: 1 as const, default: "primary", connections: CONNECTIONS }),
    };
    const harness = createHarness({ ...host, files: port, models, tools: { ...host.tools, all: async () => [] } });
    const scope: Scope = { user: USER, chat: CHAT, session: "s-1" };
    const charDir = join(files, "chats", folders.character);
    const chatDir = join(charDir, folders.chat);
    const close = async () => {
      await writes.close();
      db.close();
    };
    return { root, files, db, writes, now, chats, folders, charDir, chatDir, versions, own, port, harness, scope, close };
  }

  test("carries every per-agent setting, every source and every meaning of ~ across levels with zero unexpected comparison diffs, leaves old keys and whole files untouched", async () => {
    const e = await makeEnv();
    try {
      const globalConfig = [
        "# Global tuning comment",
        "profile: Evening",
        "profiles:",
        "  Evening:",
        '    "*":',
        "      connection: primary",
        "      effort: low",
        "    tier:lead:",
        "      connection: strong",
        "      model: claude-opus-4",
        "    lane:story:",
        "      effort: medium",
        "    author-assistant:",
        "      connection: fast",
        "      model: claude-haiku-4",
        "      effort: minimal",
        "  Quiet:",
        '    "*":',
        "      connection: fast",
        "      effort: off",
        "agents:",
        "  author:",
        "    connection: strong",
        "    model: claude-sonnet-4",
        "    effort: high",
        "    cacheRetention: long",
        "    deferred: on",
        "    sampling:",
        "      temperature: 0.7",
        "      topP: 0.9",
        "      topK: 40",
        "      frequencyPenalty: 0.1",
        "      presencePenalty: 0.2",
        "      repetitionPenalty: 1.05",
        "    limits:",
        "      calls: 15",
        "      tokensIn: 50000",
        "      tokensOut: 4000",
        "      seconds: 180",
        "      callTokensIn: 20000",
        "      callTokensOut: 2000",
        "      callSeconds: 60",
        "      toolRounds: 12",
        "      toolsPerAnswer: 4",
        "      toolsAtOnce: 2",
        "      messages: 5",
        "    skills:",
        "      tides: always",
        '      "*": listed',
        "    jobs:",
        "      atOnce: 2",
        "      profile: Quiet",
        "  gm:",
        "    connection: strong",
        "    model: claude-sonnet-4",
        "    effort: medium",
        "    cacheRetention: short",
        "    limits:",
        "      calls: 12",
        "      seconds: 150",
        "    sampling:",
        "      temperature: 0.4",
        "  author-assistant:",
        "    effort: low",
        "    limits:",
        "      calls: 6",
        "  gm-assistant:",
        "    jobs:",
        "      atOnce: 3",
        "      profile: Quiet",
        "  scout:",
        "    connection: fast",
        "    skills:",
        "      tides: brief",
        "standing:",
        "  gm:",
        "    profile: Evening",
        "  character:ada:",
        "    profile: Quiet",
        "stack:",
        "  off:",
        "    - agents/scout",
        "  instructions:",
        "    - WORLD.md",
        "  pins:",
        '    - file: "@global/notes/house.md"',
        "      agent: author",
        "",
      ].join("\n");

      const charConfig = [
        "# Character level overrides and ~ meanings",
        "agents:",
        "  gm:",
        "    connection: ~",
        "    model: ~",
        "    effort: ~",
        "    limits:",
        "      calls: ~",
        "    sampling: ~",
        "  author:",
        "    limits: ~",
        "stack:",
        "  instructions:",
        "    gm:",
        "      - TONE.md",
        "",
      ].join("\n");

      const chatConfig = [
        "# Chat level overrides and ~ meanings",
        "agents:",
        "  gm:",
        "    cacheRetention: ~",
        "    skills: ~",
        "  author:",
        "    jobs:",
        "      profile: ~",
        "      atOnce: ~",
        "stack:",
        "  pins:",
        "    - file: notes/clue.md",
        "      agent: gm-assistant",
        "",
      ].join("\n");

      // A user's whole-file definition: must stay completely untouched by carry.
      const wholeFile = "---\nname: keeper\ndescription: Whole file agent.\nreads: [ALL-AGENTS]\n---\nKeep watch.\n";
      await put(e.files, "RPE-global.yml", globalConfig);
      await put(e.files, ".agents/keeper.md", wholeFile);
      await put(e.charDir, "RPE.yml", charConfig);
      await put(e.chatDir, "RPE.yml", chatConfig);

      const carried = await runInstallCarry({ files: e.files, db: e.db, writes: e.writes, now: e.now, own: e.own, harness: e.harness, chats: e.chats }, USER);
      expect(carried.carried).toBeGreaterThan(20);

      // 1. Old keys in all three config files and the user's whole-file definition are untouched!
      const globalAfter = await readFile(join(e.files, "RPE-global.yml"), "utf8");
      expect(globalAfter).toContain("# Global tuning comment\n");
      expect(globalAfter).toContain("connection: strong\n");
      expect(globalAfter).toContain("atOnce: 3\n");
      expect(YAML.parse(globalAfter)).toMatchObject({ offscreen: { atOnce: 3 } });
      expect(await readFile(join(e.charDir, "RPE.yml"), "utf8")).toBe(charConfig);
      expect(await readFile(join(e.chatDir, "RPE.yml"), "utf8")).toBe(chatConfig);
      expect(await readFile(join(e.files, ".agents/keeper.md"), "utf8")).toBe(wholeFile);

      // 2. Verify §8.1 files written at each level.
      // Profiles under `.profiles/<slug>/`:
      expect(YAML.parse(await readFile(join(e.files, ".profiles/evening/profile.yml"), "utf8"))).toEqual({ name: "Evening" });
      expect(YAML.parse(await readFile(join(e.files, ".profiles/evening/_all/config.yml"), "utf8"))).toEqual({ connection: "primary", effort: "low" });
      expect(YAML.parse(await readFile(join(e.files, ".profiles/evening/_tier.lead/config.yml"), "utf8"))).toEqual({ connection: "strong", model: "claude-opus-4" });
      expect(YAML.parse(await readFile(join(e.files, ".profiles/evening/_lane.story/config.yml"), "utf8"))).toEqual({ effort: "medium" });
      // Renamed agent selector in profile (`author-assistant` -> `co-writer`):
      expect(YAML.parse(await readFile(join(e.files, ".profiles/evening/co-writer/config.yml"), "utf8"))).toEqual({ connection: "fast", model: "claude-haiku-4", effort: "minimal" });
      expect(YAML.parse(await readFile(join(e.files, ".profiles/quiet/profile.yml"), "utf8"))).toEqual({ name: "Quiet" });
      expect(YAML.parse(await readFile(join(e.files, ".profiles/quiet/_all/config.yml"), "utf8"))).toEqual({ connection: "fast", effort: "off" });

      // Agent configs, renamed agent, skills, standing sessions, stack.*:
      expect(YAML.parse(await readFile(join(e.files, ".agents/author/config.yml"), "utf8"))).toMatchObject({
        connection: "strong",
        model: "claude-sonnet-4",
        effort: "high",
        cacheRetention: "long",
        deferred: "on",
        sampling: { temperature: 0.7, topP: 0.9, topK: 40, frequencyPenalty: 0.1, presencePenalty: 0.2, repetitionPenalty: 1.05 },
        limits: { calls: 15, tokensIn: 50000, tokensOut: 4000, seconds: 180, callTokensIn: 20000, callTokensOut: 2000, callSeconds: 60, toolRounds: 12, toolsPerAnswer: 4, toolsAtOnce: 2, messages: 5 },
        jobs: { atOnce: 2 },
        as: { job: { profile: "Quiet" } },
      });
      expect(YAML.parse(await readFile(join(e.files, ".agents/author/skills.yml"), "utf8"))).toEqual({ skills: { tides: "always", "*": "listed" } });
      expect(YAML.parse(await readFile(join(e.files, ".agents/co-writer/config.yml"), "utf8"))).toEqual({ effort: "low", limits: { calls: 6 } });
      // Off-screen dial `agents.gm-assistant.jobs.profile` -> `director/config.yml` `for.offscreen.profile`:
      expect(YAML.parse(await readFile(join(e.files, ".agents/director/config.yml"), "utf8"))).toEqual({ for: { offscreen: { profile: "Quiet" } } });
      // Standing sessions -> `_all/config.yml`:
      expect(YAML.parse(await readFile(join(e.files, ".agents/_all/config.yml"), "utf8"))).toEqual({
        session: { gm: { profile: "Evening" }, "character:ada": { profile: "Quiet" } },
      });
      // `stack.off` naming an agent -> `agent.yml` `enabled: false`:
      expect(YAML.parse(await readFile(join(e.files, ".agents/scout/agent.yml"), "utf8"))).toEqual({ enabled: false });
      // `stack.instructions` list -> `_all/context.yml` `reads` (stem names without `.md`):
      expect(YAML.parse(await readFile(join(e.files, ".agents/_all/context.yml"), "utf8"))).toEqual({ reads: { WORLD: "on" } });
      // `stack.pins` -> `author/context.yml`:
      expect(YAML.parse(await readFile(join(e.files, ".agents/author/context.yml"), "utf8"))).toEqual({ pins: { "@global/notes/house.md": "on" } });
      // Character level `~` values & `stack.instructions` map:
      expect(YAML.parse(await readFile(join(e.charDir, "agents/gm/config.yml"), "utf8"))).toEqual({
        connection: null,
        model: null,
        effort: null,
        limits: { calls: null },
        sampling: null,
      });
      expect(YAML.parse(await readFile(join(e.charDir, "agents/author/config.yml"), "utf8"))).toEqual({ limits: null });
      expect(YAML.parse(await readFile(join(e.charDir, "agents/gm/context.yml"), "utf8"))).toEqual({ reads: { TONE: "on" } });
      // Chat level `~` values & renamed pin (`gm-assistant` -> `co-gm`):
      expect(YAML.parse(await readFile(join(e.chatDir, "agents/gm/config.yml"), "utf8"))).toEqual({ cacheRetention: null });
      expect(YAML.parse(await readFile(join(e.chatDir, "agents/gm/skills.yml"), "utf8"))).toEqual({ skills: null });
      expect(YAML.parse(await readFile(join(e.chatDir, "agents/author/config.yml"), "utf8"))).toEqual({ as: { job: { profile: null } }, jobs: { atOnce: null } });
      expect(YAML.parse(await readFile(join(e.chatDir, "agents/co-gm/context.yml"), "utf8"))).toEqual({ pins: { "notes/clue.md": "on" } });

      // 3. Harness comparison finds ZERO unexpected differences across all agents and scenarios!
      // The ONLY differences are the two intentional off-screen scene dial relocations from §8.1:
      // `agents.gm-assistant.jobs.atOnce` -> `offscreen.atOnce` and `agents.gm-assistant.jobs.profile` -> `director/config.yml` `for.offscreen.profile`.
      const compared = await e.harness.definitions.compareAll(e.scope);
      expect(compared.compared).toBeGreaterThan(0);
      const isOffscreenRelocation = (d: (typeof compared.differing)[number]): boolean =>
        (d.agent === "co-gm" && (d.differ.every((x) => x.key === "jobs.atOnce") || d.run.ways?.includes("job") === true)) ||
        (d.agent === "director" && d.run.purpose === "offscreen");
      const unexpected = compared.differing.filter((d) => !isOffscreenRelocation(d));
      expect(unexpected).toEqual([]);
      // Confirm director's `for.offscreen.profile: Quiet` is actually resolved by RPH!
      expect(compared.differing.some((d) => d.agent === "director" && d.run.purpose === "offscreen" && d.now.connection.named === "fast" && d.now.effort.value === "off")).toBe(true);

      // 4. Every carried key is silenced in `unreadSettingsFor` and `harness.problems`.
      expect(await unreadSettingsFor(e.harness, e.scope)).toEqual([]);

      // 5. Idempotent: a second `runInstallCarry` runs on 0 scopes.
      const second = await runInstallCarry({ files: e.files, db: e.db, writes: e.writes, now: e.now, own: e.own, harness: e.harness, chats: e.chats }, USER);
      expect(second).toEqual({ scopes: 0, carried: 0, diffs: 0 });
    } finally {
      await e.close();
    }
  });

  test("leaves keys with no place untouched with the harness's sentence, and persists §8.1 comparison report differences", async () => {
    const e = await makeEnv();
    try {
      await put(
        e.files,
        "RPE-global.yml",
        [
          "turn:",
          "  lead: author",
          "agents:",
          "  author:",
          "    hearsAtWork: true",
          "    effort: bogus-effort",
          "  scout:",
          "    connection: fast",
          "    model: claude-haiku-4",
          "    effort: low",
          "standing:",
          "  author:",
          "    profile: Evening",
          "",
        ].join("\n"),
      );
      await put(
        e.chatDir,
        "RPE.yml",
        [
          "profiles:",
          "  ChatOnly:",
          "    author:",
          "      effort: low",
          "agents:",
          "  scout: ~",
          "",
        ].join("\n"),
      );

      await runInstallCarry({ files: e.files, db: e.db, writes: e.writes, now: e.now, own: e.own, harness: e.harness, chats: e.chats }, USER);

      // Keys with no place remain unread with `carriable: false` and the harness's exact sentences.
      const unread = await unreadSettingsFor(e.harness, e.scope);
      const byKey = new Map(unread.map((u) => [u.key, u]));
      expect(byKey.get("agents.author.hearsAtWork")).toMatchObject({ carriable: false });
      expect(byKey.get("agents.author.hearsAtWork")?.message).toContain("agents.author.hearsAtWork");
      expect(byKey.get("agents.author.effort")).toMatchObject({ carriable: false });
      expect(byKey.get("agents.author.effort")?.message).toContain("carried nowhere");
      expect(byKey.get("standing.author")).toMatchObject({ carriable: false });
      expect(byKey.get("standing.author")?.message).toContain("no standing agent");
      expect(byKey.get("profiles")).toMatchObject({ carriable: false });
      expect(byKey.get("profiles")?.message).toContain("your own level's file");

      // §8.1 exception #1 (`agents.scout: ~` at chat over global `model` & `effort`): persisted in `tree_carry_report`!
      const report = carryReportOf(e.db, USER, CHAT);
      expect(report.some((d) => d.agent === "scout" && (d.key === "model" || d.key === "effort") && !d.seen)).toBe(true);
      await markCarryReportSeen(e.writes, USER, CHAT);
      expect(carryReportOf(e.db, USER, CHAT).every((d) => d.seen)).toBe(true);
    } finally {
      await e.close();
    }
  });

  test("post-carry edits to config files are flagged on GET /api/v1/settings and carried by POST /api/v1/settings/carry with file versioning", async () => {
    const e = await makeEnv();
    try {
      await put(e.files, "RPE-global.yml", "agents:\n  author:\n    effort: high\n");
      await runInstallCarry({ files: e.files, db: e.db, writes: e.writes, now: e.now, own: e.own, harness: e.harness, chats: e.chats }, USER);
      expect(YAML.parse(await readFile(join(e.files, ".agents/author/config.yml"), "utf8"))).toEqual({ effort: "high" });
      expect(await unreadSettingsFor(e.harness, { user: USER })).toEqual([]);

      // User changes `agents.author.effort` and adds `agents.director.effort` AFTER carry.
      await put(e.files, "RPE-global.yml", "agents:\n  author:\n    effort: max\n  director:\n    effort: low\n");

      const routes = settingsRoutes({
        settings: [],
        levels: async () => levelFiles({ files: e.files, character: null, chat: null }),
        everyLevel: async () => [],
        connections: async () => CONNECTIONS.map((c) => ({ id: c.id, name: c.name })),
        definitions: async () => ["author", "director"],
        facts: () => [],
        unread: (user, chat) => unreadSettingsFor(e.harness, chat === null ? { user } : { user, chat, session: "s-1" }),
        carry: (user, chat, only) => carryScope({ files: e.files, db: e.db, writes: e.writes, now: e.now, own: e.own, harness: e.harness }, user, chat === null ? { user } : { user, chat, session: "s-1" }, e.own.locationOf(user, chat), only),
      });
      const getRoute = routes.find((r) => r.method === "GET" && r.path === "/api/v1/settings")!;
      const carryRoute = routes.find((r) => r.method === "POST" && r.path === "/api/v1/settings/carry")!;

      const beforeReply = (await getRoute.handle({ user: USER, params: {}, query: {}, body: undefined } as never)) as { unread: { key: string; carriable: boolean; message: string }[] };
      expect(beforeReply.unread.map((u) => u.key).sort()).toEqual(["agents.author.effort", "agents.director.effort"]);
      expect(beforeReply.unread.every((u) => u.carriable)).toBe(true);

      // Carry ONLY `agents.author.effort`.
      const midReply = (await carryRoute.handle({ user: USER, params: {}, query: {}, body: { level: "global", key: "agents.author.effort" } } as never)) as { unread: { key: string }[] };
      expect(midReply.unread.map((u) => u.key)).toEqual(["agents.director.effort"]);
      expect(YAML.parse(await readFile(join(e.files, ".agents/author/config.yml"), "utf8"))).toEqual({ effort: "max" });
      // File version of previous `.agents/author/config.yml` (`effort: high`) was kept!
      const versions = e.versions.list(USER, ".agents/author/config.yml");
      expect(versions).toHaveLength(1);
      expect(YAML.parse(e.versions.read(USER, ".agents/author/config.yml", versions[0]!.at)!.text)).toEqual({ effort: "high" });

      // Carry all remaining unread keys.
      const afterReply = (await carryRoute.handle({ user: USER, params: {}, query: {}, body: {} } as never)) as { unread: { key: string }[] };
      expect(afterReply.unread).toEqual([]);
      expect(YAML.parse(await readFile(join(e.files, ".agents/director/config.yml"), "utf8"))).toEqual({ effort: "low" });
    } finally {
      await e.close();
    }
  });

  test("filters pure shipped-vs-shipped scenario noise on the real 21 shipped definitions while keeping genuine user-setting discrepancies", async () => {
    const root = await mkdtemp(join(tmpdir(), "rpe-carry-shipped-"));
    dirs.push(root);
    const files = join(root, "files");
    const scratch = join(root, "scratch");
    const db = openDatabase(join(root, "rpe.db"), 2_000);
    const migrations = new Migrations();
    migrations.add("files", TREE_MIGRATIONS);
    migrate(db, migrations, { user: USER, version: "test", backups: join(root, "backups"), now: () => 1 });
    const writes = new WriteQueue(db, 50);
    let clock = Date.now();
    const now = () => ++clock;

    try {
      await layDefaults({ files, scratch, sources: { rph: SHIPPED_GUIDANCE, rpe: RPE_GUIDANCE }, writes, user: USER, now });
      const chats = new TreeChats(db, writes, files);
      const cleanFolders = await chats.place(USER, "chat-clean", { character: { id: "char-clean", name: "Clean" }, chat: { name: "CleanChat" } });
      const cleanDir = join(files, "chats", cleanFolders.character, cleanFolders.chat);
      const diffFolders = await chats.place(USER, "chat-diff", { character: { id: "char-diff", name: "Diff" }, chat: { name: "DiffChat" } });
      const diffDir = join(files, "chats", diffFolders.character, diffFolders.chat);
      const versions = new FileVersions({ db, writes, now });
      const own = new OwnFiles({ files, chats, writes, now, versions });
      const port = treeFiles({
        files,
        user: USER,
        chats,
        carried: (user, loc) => carriedKeysFor(db, user, loc),
        turnFolder: async () => null,
        writes,
        now,
      });

      const hostDir = join(root, "rph-host");
      await mkdir(join(hostDir, "host"), { recursive: true });
      await writeFile(join(hostDir, "host", "facts.json"), JSON.stringify({ defs: [], values: {} }));
      const host = await createFolderHost({ dir: hostDir, user: USER });
      const models = {
        ...host.models,
        loadConnections: async () => ({ v: 1 as const, default: "primary", connections: CONNECTIONS }),
      };
      const harness = createHarness({ ...host, files: port, models, tools: { ...host.tools, all: async () => [] } });

      // Chat 1: reproduces live rehearsal `c-heavychat-0001` — only per-agent skill overrides that carry cleanly.
      await put(
        cleanDir,
        "RPE.yml",
        [
          "agents:",
          "  gm:",
          "    skills:",
          "      continuity: listed",
          "  historian:",
          "    skills:",
          "      continuity: listed",
          "  keeper:",
          "    skills:",
          "      continuity: listed",
          "  narrator:",
          "    skills:",
          "      scene-craft: brief",
          "",
        ].join("\n"),
      );

      // Chat 2: genuine user discrepancies — invalid nearer effort uncovering farther user effort,
      // and a user general skill shadowed by a shipped scenario section (`clerk` `for.books` `skills.economy`).
      await put(
        join(files, "chats", diffFolders.character),
        "RPE.yml",
        [
          "agents:",
          "  keeper:",
          "    effort: high",
          "",
        ].join("\n"),
      );
      await put(
        diffDir,
        "RPE.yml",
        [
          "agents:",
          "  keeper:",
          "    effort: bogus-level",
          "  clerk:",
          "    skills:",
          "      economy: brief",
          "",
        ].join("\n"),
      );

      await runInstallCarry({ files, db, writes, now, own, harness, chats }, USER);

      // Raw `compareAll` on the real 21 shipped definitions emits many shipped-vs-shipped scenario diffs,
      // yet `tree_carry_report` for `chat-clean` MUST have 0 rows!
      const rawClean = await harness.definitions.compareAll({ user: USER, chat: "chat-clean", session: "no-session" });
      expect(rawClean.differing.length).toBeGreaterThan(0);
      expect(carryReportOf(db, USER, "chat-clean")).toEqual([]);

      // Genuine user discrepancies in `chat-diff` MUST still be reported cleanly without shipped noise!
      const diffReport = carryReportOf(db, USER, "chat-diff");
      expect(diffReport.some((r) => r.agent === "keeper" && r.key === "effort")).toBe(true);
      expect(diffReport.some((r) => r.agent === "clerk" && r.scenario === "for books" && r.key === "skills.economy" && r.before === "brief" && r.now === "always")).toBe(true);
      expect(diffReport.every((r) => r.key !== "given" && r.key !== "opening" && r.key !== "reads")).toBe(true);
      expect(diffReport.every((r) => r.agent === "keeper" || r.agent === "clerk")).toBe(true);
    } finally {
      await writes.close();
      db.close();
    }
  });
});
