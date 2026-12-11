// Carrying renamed definition names across a user's files (`4.01-definitions.md` §7, `4.01-tasks.md`
// §4.62 (d)): user agent folders (`author-assistant` -> `co-writer`), profile folder rows, YAML keys
// in other agents (`writer`, `start`, `speak`), rule headers (`agents`, `except`), config keys
// (`turn.lead`, `tools.reader`, `assistant.agent`), and the three user wording folders (`.prompts/`,
// `.tools/`, `.rules/`), verified end-to-end with a real RPH harness, plus idempotency and shared
// move helpers (`displayDefinitionName`, `normalizeSourceKind`, `normalizePositionalArg`).

import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { YAML } from "bun";
import { createHarness } from "rp-harness";
import type { Scope } from "rp-harness/contract";
import { createFolderHost } from "rp-harness/hosts/folder";
import { openDatabase, WriteQueue } from "../../src/app/database";
import { migrate, Migrations } from "../../src/app/migrations";
import { displayDefinitionName, normalizePositionalArg, normalizeSourceKind, sortWholeFileNames } from "../../src/shared/moves";
import {
  carryMovedNames,
  FileVersions,
  layDefaults,
  OwnFiles,
  TREE_MIGRATIONS,
  TreeChats,
  treeFiles,
} from "../../src/tree/index";

const USER = "user-beacon";
const CHAT = "chat-lantern";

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

describe("name carry for renamed definitions and shared move helpers (4.62 d)", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
  });

  async function makeEnv() {
    const root = await mkdtemp(join(tmpdir(), "rpe-name-carry-"));
    dirs.push(root);
    const files = join(root, "files");
    const rph = join(root, "rph");
    const rpe = join(root, "rpe");
    await mkdir(rph, { recursive: true });
    await mkdir(rpe, { recursive: true });

    await put(
      rpe,
      "moves/rpe.yml",
      [
        "names:",
        "  definitions:",
        "    author-assistant: co-writer",
        "    gm-assistant: co-gm",
        "  sources:",
        "    invented: improvised",
        "  arguments:",
        "    near: beside",
        "",
      ].join("\n"),
    );

    await put(rpe, ".agents/co-writer/agent.yml", "description: Co-writes the story.\ntier: staff\nlane: story\n");
    await put(rpe, ".agents/co-writer/config.yml", "effort: medium\n");
    await put(rpe, ".agents/co-writer/identity.md", "You are the Co-writer.\n");

    await put(rpe, ".agents/co-gm/agent.yml", "description: Assists the GM.\ntier: staff\nlane: world\n");
    await put(rpe, ".agents/co-gm/config.yml", "effort: low\n");
    await put(rpe, ".agents/co-gm/identity.md", "You are the Co-GM.\n");

    await put(rpe, ".agents/author/agent.yml", "description: Leads the story.\ntier: top\nlane: story\n");
    await put(rpe, ".agents/author/config.yml", "effort: high\n");
    await put(rpe, ".agents/author/identity.md", "You are the Author.\n");

    const db = openDatabase(join(root, "rpe.db"), 2_000);
    const now = () => 1_700_000_000_000;
    const migrations = new Migrations();
    migrations.add("files", TREE_MIGRATIONS);
    migrate(db, migrations, { user: USER, version: "test", backups: join(root, "backups"), now });
    const writes = new WriteQueue(db, 50);
    const chats = new TreeChats(db, writes, files);
    const versions = new FileVersions({ db, writes, now });
    const own = new OwnFiles({ files, chats, writes, now, versions });

    const scratch = join(root, "scratch");
    await layDefaults({ files, scratch, sources: { rph, rpe }, writes, user: USER, now });
    const folders = await chats.place(USER, CHAT, { character: { id: "char-wren", name: "Wren" }, chat: { name: "Lantern" } });

    return { root, files, db, writes, chats, versions, own, folders, now };
  }

  test("carries user agent folder, profile row, other-agent YAML refs, rule headers, config keys, and wording folders — found as co-writer by RPH", async () => {
    const env = await makeEnv();
    const { files, own, chats, db } = env;

    // 1. User's folder for `author-assistant` at global level (including additive `<old>/<old>.md`, plus a whole-file copy left untouched until split).
    await put(files, ".agents/author-assistant/config.yml", "connection: strong\neffort: high\n");
    await put(files, ".agents/author-assistant/author-assistant.md", "Keep scenes brisk.\n");
    await put(files, ".agents/gm-assistant.md", "---\nname: gm-assistant\ndescription: Whole file left until split.\n---\nWhole body.\n");

    // 2. Profile folder row for `author-assistant`.
    await put(files, ".profiles/fast/author-assistant/config.yml", "effort: low\n");

    // 3. Another agent's YAML files naming `author-assistant` / `gm-assistant`.
    await put(files, ".agents/author/agent.yml", "writer: author-assistant\n");
    await put(
      files,
      ".agents/author/permissions.yml",
      ["start:", "  author-assistant: on", "speak:", "  gm-assistant: on", "for:", "  planning:", "    start:", "      author-assistant: on", ""].join("\n"),
    );

    // 4. User rule header naming `author-assistant` in `agents:` and `gm-assistant` in `except:`.
    await put(
      files,
      ".rules/cadence.md",
      ["---", "name: cadence", "description: Pacing check.", "agents: [author-assistant, author]", "except: [gm-assistant]", "---", "Keep dialogue crisp.", ""].join("\n"),
    );

    // 5. User config naming renamed definitions in `turn.lead`, `tools.reader`, `assistant.agent`.
    await put(
      files,
      "RPE-global.yml",
      ["turn:", "  lead: author-assistant", "tools:", "  reader: gm-assistant", "assistant:", "  agent: author-assistant", ""].join("\n"),
    );

    // 6. User wording folders named for `author-assistant`.
    await put(files, ".prompts/author-assistant/intro.md", "Custom co-writer prompt.\n");
    await put(files, ".tools/author-assistant/help.md", "Custom co-writer tool words.\n");
    await put(files, ".rules/author-assistant/tone.md", "---\nname: tone\ndescription: Tone.\n---\nSteady tone.\n");

    const first = await carryMovedNames({ files, own, chats }, USER);
    expect(first.moved).toBeGreaterThan(0);
    expect(first.updated).toBeGreaterThan(0);

    // Agent folder moved to `co-writer`, additive `author-assistant.md` renamed to `co-writer.md`, old folder removed, whole-file `.md` untouched!
    expect(await exists(join(files, ".agents/co-writer/config.yml"))).toBe(true);
    expect(await exists(join(files, ".agents/co-writer/co-writer.md"))).toBe(true);
    expect(await exists(join(files, ".agents/author-assistant/config.yml"))).toBe(false);
    expect(await exists(join(files, ".agents/gm-assistant.md"))).toBe(true);

    // Profile row moved.
    expect(await exists(join(files, ".profiles/fast/co-writer/config.yml"))).toBe(true);
    expect(await exists(join(files, ".profiles/fast/author-assistant/config.yml"))).toBe(false);

    // Other agent's YAML keys carried.
    const authorAgent = YAML.parse(await readFile(join(files, ".agents/author/agent.yml"), "utf8")) as Record<string, unknown>;
    expect(authorAgent.writer).toBe("co-writer");
    const authorPerms = YAML.parse(await readFile(join(files, ".agents/author/permissions.yml"), "utf8")) as {
      start: Record<string, unknown>;
      speak: Record<string, unknown>;
      for: { planning: { start: Record<string, unknown> } };
    };
    expect(authorPerms.start["co-writer"]).toBe("on");
    expect(authorPerms.start["author-assistant"]).toBeUndefined();
    expect(authorPerms.speak["co-gm"]).toBe("on");
    expect(authorPerms.speak["gm-assistant"]).toBeUndefined();
    expect(authorPerms.for.planning.start["co-writer"]).toBe("on");

    // Rule header carried.
    const ruleText = await readFile(join(files, ".rules/cadence.md"), "utf8");
    expect(ruleText).toContain("co-writer");
    expect(ruleText).toContain("co-gm");
    expect(ruleText).not.toContain("author-assistant");
    expect(ruleText).not.toContain("gm-assistant");

    // Config keys carried.
    const cfg = YAML.parse(await readFile(join(files, "RPE-global.yml"), "utf8")) as {
      turn: { lead: string };
      tools: { reader: string };
      assistant: { agent: string };
    };
    expect(cfg.turn.lead).toBe("co-writer");
    expect(cfg.tools.reader).toBe("co-gm");
    expect(cfg.assistant.agent).toBe("co-writer");

    // Wording folders moved.
    expect(await readFile(join(files, ".prompts/co-writer/intro.md"), "utf8")).toBe("Custom co-writer prompt.\n");
    expect(await readFile(join(files, ".tools/co-writer/help.md"), "utf8")).toBe("Custom co-writer tool words.\n");
    expect(await readFile(join(files, ".rules/co-writer/tone.md"), "utf8")).toContain("Steady tone.");
    expect(await exists(join(files, ".prompts/author-assistant/intro.md"))).toBe(false);
    expect(await exists(join(files, ".tools/author-assistant/help.md"))).toBe(false);
    expect(await exists(join(files, ".rules/author-assistant/tone.md"))).toBe(false);

    // Real RPH harness sees the carried folder as `co-writer` with the carried `effort: high`!
    const hostDir = join(env.root, "rph-host");
    await mkdir(join(hostDir, "host"), { recursive: true });
    await writeFile(join(hostDir, "host", "facts.json"), JSON.stringify({ defs: [], values: {} }));
    const host = await createFolderHost({ dir: hostDir, user: USER });
    const models = {
      ...host.models,
      loadConnections: async () => ({
        v: 1 as const,
        default: "strong",
        connections: [{ id: "strong", name: "Strong", provider: "anthropic", model: "claude-opus-4", effort: "low", apiKeyEnv: "FAKE_KEY" }],
      }),
    };
    const port = treeFiles({ files, user: USER, chats, turnFolder: async () => null, writes: env.writes, now: env.now });
    const harness = createHarness({ ...host, files: port, models, tools: { ...host.tools, all: async () => [] } });
    const scope: Scope = { user: USER, chat: CHAT, session: "s-1" };
    const defs = await harness.definitions.list(scope);
    const coWriter = defs.find((d) => d.name === "co-writer");
    expect(coWriter).toBeDefined();
    expect(coWriter?.runsOn.effort).toBe("high");
    expect(coWriter?.sources?.some((s) => s.key === "connection" && s.path === "@global/.agents/co-writer/config.yml")).toBe(true);
    expect(coWriter?.parts?.some((p) => p.path === "@global/.agents/co-writer/co-writer.md")).toBe(true);
    expect(defs.find((d) => d.name === "author-assistant")).toBeUndefined();

    // Idempotency: running a second time changes nothing.
    const second = await carryMovedNames({ files, own, chats }, USER);
    expect(second.moved).toBe(0);
    expect(second.updated).toBe(0);
    expect(second.files).toEqual([]);

    db.close();
  });

  test("shared move helpers map historical names, invented->improvised, and positional near->beside while preserving near: true", () => {
    expect(displayDefinitionName("author-assistant")).toBe("co-writer");
    expect(displayDefinitionName("gm-assistant")).toBe("co-gm");
    expect(displayDefinitionName("author")).toBe("author");

    expect(normalizeSourceKind("invented")).toBe("improvised");
    expect(normalizeSourceKind("lore")).toBe("lore");

    expect(normalizePositionalArg("world_apply", "move", { near: "mara", who: "wren" })).toEqual({ beside: "mara", who: "wren" });
    expect(normalizePositionalArg("world_apply", "move", { near: true, who: "wren" })).toEqual({ near: true, who: "wren" });
    expect(normalizePositionalArg("world_apply", "move", { near: "mara", beside: "dock" })).toEqual({ beside: "dock" });

    expect(sortWholeFileNames(["gm", "ensemble", "author", "character", "narrator"])).toEqual(["character", "ensemble", "author", "gm", "narrator"]);
  });
});
