// Agent folders in the tree at every level (`4.61` item (a)), update tracking (replaced markdown waits,
// YAML and `<name>.md` never wait), `Places.own` (only for agents playing nobody, with moved-name fallback),
// and binary/non-note turn write recording with own `cache/` exclusion (`4.42` & `4.50`).

import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { AgentRef } from "../../src/shared/host-contracts";
import type { Scope } from "rp-harness/contracts";
import { WriteQueue } from "../../src/app";
import { migrate, Migrations } from "../../src/app/migrations";
import { defaultStanding, FileVersions, layDefaults, OwnFiles, TREE_MIGRATIONS, TreeChats, treeFiles, treeListing, TreeNotes, turnFolderName } from "../../src/tree/index";
import { routeKit } from "../../src/tree/route-kit";
import { yourFiles } from "../../src/tree/service";
import { openTestPgDb } from "../helpers/pg-test";

const USER = "user-harbor";
const CHAT = "chat-bell";

async function put(root: string, rel: string, text: string): Promise<void> {
  const full = join(root, rel);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, text);
}

describe("agent folders in the tree, update tracking, Places.own and binary turn writes", () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
  });

  async function setup() {
    const root = await mkdtemp(join(tmpdir(), "rpe-agent-folders-"));
    dirs.push(root);
    const files = join(root, "files");
    const scratch = join(root, "scratch");
    const rph = join(root, "rph");
    const rpe = join(root, "rpe");
    await mkdir(rph, { recursive: true });
    await mkdir(rpe, { recursive: true });

    await put(rpe, "moves/rpe.yml", "names:\n  definitions:\n    gm-assistant: co-gm\n");
    await put(rpe, ".agents/_all/config.yml", "cacheRetention: short\n");
    await put(rpe, ".agents/_tier.support/config.yml", "effort: low\n");
    await put(rpe, ".agents/_lane.story/tools.yml", "tools:\n  story_read: held\n");
    await put(rpe, ".agents/co-gm/agent.yml", "description: Assists the GM.\ntier: support\nlane: story\n");
    await put(rpe, ".agents/co-gm/config.yml", "effort: medium\nlimits:\n  calls: 8\n");
    await put(rpe, ".agents/co-gm/tools.yml", "tools:\n  note_read: held\n");
    await put(rpe, ".agents/co-gm/skills.yml", "skills:\n  \"*\": listed\n");
    await put(rpe, ".agents/co-gm/permissions.yml", "records:\n  story: no\n");
    await put(rpe, ".agents/co-gm/context.yml", "reads:\n  WORLD.md: on\n");
    await put(rpe, ".agents/co-gm/identity.md", "You are the Co-GM v1.\n");
    await put(rpe, ".agents/co-gm/system-prompt.md", "Keep the ledger tidy v1.\n");
    await put(rpe, ".agents/co-gm/scene.md", "Scene guidance v1.\n");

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
    const folders = await chats.place(USER, CHAT, { character: { id: "char-wren", name: "Wren" }, chat: { name: "Bell" } });
    const versions = new FileVersions({ db, writes, now });
    const own = new OwnFiles({ files, chats, writes, now, versions });
    const loc = await own.locationOf(USER, CHAT);
    const close = async () => {
      await writes.close();
      await pg.close();
    };
    return { root, files, scratch, rph, rpe, db, writes, now, chats, folders, versions, own, loc, close };
  }

  test("agent folder files, shared folders and profiles are writable and versioned at every level; replaced markdown waits while YAML and <name>.md never wait", async () => {
    const s = await setup();
    try {
      // Write agent folder files at global, character and chat levels, plus shared folders and profiles.
      await s.own.writeAsUser(USER, s.loc, "@global/.agents/co-gm/config.yml", "global", "effort: high\n");
      await s.own.writeAsUser(USER, s.loc, "@global/.agents/co-gm/config.yml", "global", "effort: max\n");
      await s.own.writeAsUser(USER, s.loc, "@global/.agents/co-gm/system-prompt.md", "global", "My custom Co-GM prompt.\n");
      await s.own.writeAsUser(USER, s.loc, "@global/.agents/co-gm/co-gm.md", "global", "Extra notes appended for Co-GM.\n");
      await s.own.writeAsUser(USER, s.loc, "@global/.agents/_all/config.yml", "global", "cacheRetention: long\n");
      await s.own.writeAsUser(USER, s.loc, "@global/.profiles/night/profile.yml", "global", "name: night\n");
      await s.own.writeAsUser(USER, s.loc, "@global/.profiles/night/_all/config.yml", "global", "effort: low\n");
      await s.own.writeAsUser(USER, s.loc, "@character/agents/co-gm/skills.yml", "character", "skills:\n  tides: always\n");
      await s.own.writeAsUser(USER, s.loc, "agents/co-gm/context.yml", "chat", "pins:\n  WORLD.md: on\n");

      // Overwriting config.yml kept its previous text as a version.
      const configVersions = await s.versions.list(USER, ".agents/co-gm/config.yml");
      expect(configVersions).toHaveLength(1);
      expect((await s.versions.read(USER, ".agents/co-gm/config.yml", configVersions[0]!.at))?.text).toBe("effort: high\n");

      // Listing recognizes every part, shared folder and profile across levels.
      const listed = new Map((await treeListing(s.loc, await defaultStanding(s.db, USER))).map((e) => [e.path, e]));
      expect(listed.get("@global/.agents/co-gm/config.yml")).toMatchObject({ level: "global", applies: true, editable: true });
      expect(listed.get("@shipped/.agents/co-gm/config.yml")).toMatchObject({ level: "shipped", applies: true, replacedBy: null });
      expect(listed.get("@global/.agents/co-gm/system-prompt.md")).toMatchObject({ level: "global", applies: true });
      expect(listed.get("@shipped/.agents/co-gm/system-prompt.md")).toMatchObject({ level: "shipped", applies: false, replacedBy: "@global/.agents/co-gm/system-prompt.md" });
      expect(listed.get("@global/.agents/co-gm/co-gm.md")).toMatchObject({ level: "global", applies: true });
      expect(listed.get("@global/.profiles/night/profile.yml")).toMatchObject({ level: "global", applies: true, item: "profiles/night/profile.yml" });
      expect(listed.get("@character/agents/co-gm/skills.yml")).toMatchObject({ level: "character", applies: true });
      expect(listed.get("agents/co-gm/context.yml")).toMatchObject({ level: "chat", applies: true });

      // Now ship an update changing shipped config.yml, system-prompt.md, and _all/config.yml.
      await put(s.rpe, ".agents/co-gm/config.yml", "effort: low\nlimits:\n  calls: 12\n");
      await put(s.rpe, ".agents/co-gm/system-prompt.md", "Keep the ledger tidy v2.\n");
      await put(s.rpe, ".agents/_all/config.yml", "cacheRetention: auto\n");
      await layDefaults({ files: s.files, scratch: s.scratch, sources: { rph: s.rph, rpe: s.rpe }, writes: s.writes, user: USER, now: s.now });

      const after = new Map((await treeListing(s.loc, await defaultStanding(s.db, USER))).map((e) => [e.path, e]));
      // Replaced markdown part waits!
      expect(after.get("@global/.agents/co-gm/system-prompt.md")?.defaultChanged).not.toBeNull();
      // YAML files NEVER wait!
      expect(after.get("@global/.agents/co-gm/config.yml")?.defaultChanged).toBeNull();
      expect(after.get("@global/.agents/_all/config.yml")?.defaultChanged).toBeNull();
      // <name>.md NEVER waits!
      expect(after.get("@global/.agents/co-gm/co-gm.md")?.defaultChanged).toBeNull();

      // `yourFiles.updates` reports ONLY the replaced markdown part, never YAML or <name>.md.
      const kit = routeKit({
        files: s.files,
        db: s.db,
        writes: s.writes,
        now: s.now,
        chats: s.chats,
        suggestions: {} as never,
        turning: () => false,
        stack: async () => [],
        preview: async () => ({ part: { fields: [], missing: [], problems: [] }, values: null }),
        apply: async () => ({ session: null }),
        sessions: async () => [],
        jobsOfNoChat: async () => [],
        guidance: () => ({ rules: async () => [], definitions: async () => [], stack: async () => [], external: async () => [], problems: async () => [] }),
        backups: join(s.root, "backups"),
        copiesKept: 2,
        derived: [],
        dropStored: async () => ({ kept: false }),
        measurer: { measure: async () => undefined, invalidate: () => undefined, requestStale: async () => undefined } as never,
      });
      const updates = await yourFiles(kit).updatesWaiting(USER, { chat: CHAT });
      expect(updates.files.map((w) => w.path)).toEqual(["@global/.agents/co-gm/system-prompt.md"]);
    } finally {
      await s.close();
    }
  });

  test("Places.own gives workspace/agents/<def>/ (with moved-name fallback) only when playing nobody; characters and groups use cast folders", async () => {
    const s = await setup();
    try {
      const port = treeFiles({
        files: s.files,
        user: USER,
        chats: s.chats,
        turnFolder: async (scope: Scope) => (scope.turn === undefined ? null : turnFolderName(1, scope.turn)),
        castCharacter: async (_scope, plays) => (plays === "Ada" ? "c-ada" : null),
        writes: s.writes,
        now: s.now,
      });
      const scope: Scope = { user: USER, chat: CHAT, session: "s-1", turn: "t-1" };

      // Plays nobody: gets workspace/agents/<def>/.
      expect((await port.places(scope, { id: "a1", definition: "co-gm" })).own).toBe("workspace/agents/co-gm/");

      // Moved-name fallback: if old folder workspace/agents/gm-assistant/ exists and co-gm/ does not, uses gm-assistant/.
      const chatDir = join(s.files, "chats", s.folders.character, s.folders.chat);
      await mkdir(join(chatDir, "workspace", "agents", "gm-assistant"), { recursive: true });
      expect((await port.places(scope, { id: "a1", definition: "co-gm" })).own).toBe("workspace/agents/gm-assistant/");
      // Once new folder exists, uses new name.
      await mkdir(join(chatDir, "workspace", "agents", "co-gm"), { recursive: true });
      expect((await port.places(scope, { id: "a1", definition: "co-gm" })).own).toBe("workspace/agents/co-gm/");

      // Character playing Ada: gets cast folder, NOT workspace/agents/.
      expect((await port.places(scope, { id: "c1", definition: "character", plays: "Ada" })).own).toBe("workspace/cast/cada/");
      // Unresolved character (plays set, castCharacter returns null): NEVER falls back to workspace/agents/character/.
      expect((await port.places(scope, { id: "c2", definition: "character", plays: "Stranger" })).own).toBeUndefined();
      // Group (ensemble): gets ensemble folder, NOT workspace/agents/ensemble/.
      expect((await port.places(scope, { id: "g1", definition: "ensemble", plays: "Harbor Watch" })).own).toBe("workspace/ensembles/harbor-watch/");
    } finally {
      await s.close();
    }
  });

  test("binary and turn-folder agent writes are undone on drop and swipe, while own cache/ writes survive", async () => {
    const s = await setup();
    try {
      const port = treeFiles({
        files: s.files,
        user: USER,
        chats: s.chats,
        turnFolder: async (scope: Scope) => (scope.turn === undefined ? null : turnFolderName(1, scope.turn)),
        castCharacter: async (_scope, plays) => (plays === "Ada" ? "c-ada" : null),
        writes: s.writes,
        now: s.now,
      });
      const notes = new TreeNotes({ files: s.files, db: s.db, writes: s.writes, chats: s.chats });
      const gm: AgentRef = { id: "ag-gm", definition: "co-gm" };
      const ada: AgentRef = { id: "ag-ada", definition: "character", plays: "Ada" };
      const t1: Scope = { user: USER, chat: CHAT, session: "s-1", turn: "t-1" };
      const t2: Scope = { user: USER, chat: CHAT, session: "s-1", turn: "t-2" };

      const follow = (turns: string[]) => notes.follow(USER, CHAT, { turns, branchOf: null });
      await follow(["t-1"]);
      const bytes1 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02]);
      const bytes2 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0xee]);
      expect(await port.write(t1, "workspace/shared/map.png", { op: "bytes", data: bytes1 }, gm)).toMatchObject({ status: "written" });

      await follow(["t-1", "t-2"]);
      // Overwrite binary file in t-2, write to turn folder scratch, and write to both agents' own cache/.
      expect(await port.write(t2, "workspace/shared/map.png", { op: "bytes", data: bytes2 }, gm)).toMatchObject({ status: "written" });
      expect(await port.write(t2, "sessions/s-1/turns/turn-1-t2/scratch/draft.md", { op: "write", text: "Turn scratch.\n" }, gm)).toMatchObject({ status: "written" });
      expect(await port.write(t2, "workspace/agents/co-gm/cache/memo.bin", { op: "bytes", data: new Uint8Array([1, 2, 3]) }, gm)).toMatchObject({ status: "written" });
      expect(await port.write(t2, "workspace/cast/cada/cache/note.txt", { op: "write", text: "Ada cache.\n" }, ada)).toMatchObject({ status: "written" });

      const chatDir = join(s.files, "chats", s.folders.character, s.folders.chat);
      expect(new Uint8Array(await readFile(join(chatDir, "workspace/shared/map.png")))).toEqual(bytes2);

      // Swipe t-2 away -> binary reverts to bytes1, turn scratch removed, both agents' cache/ files survive!
      await follow(["t-1", "t-2b"]);
      expect(new Uint8Array(await readFile(join(chatDir, "workspace/shared/map.png")))).toEqual(bytes1);
      expect(await readFile(join(chatDir, "sessions/s-1/turns/turn-1-t2/scratch/draft.md"), "utf8").catch(() => null)).toBeNull();
      expect(new Uint8Array(await readFile(join(chatDir, "workspace/agents/co-gm/cache/memo.bin")))).toEqual(new Uint8Array([1, 2, 3]));
      expect(await readFile(join(chatDir, "workspace/cast/cada/cache/note.txt"), "utf8")).toBe("Ada cache.\n");

      // Swipe back to t-2 -> bytes2 and turn scratch restored!
      await follow(["t-1", "t-2"]);
      expect(new Uint8Array(await readFile(join(chatDir, "workspace/shared/map.png")))).toEqual(bytes2);
      expect(await readFile(join(chatDir, "sessions/s-1/turns/turn-1-t2/scratch/draft.md"), "utf8")).toBe("Turn scratch.\n");

      // Drop gm's writes on t-2 -> bytes1 restored, turn scratch removed, own cache/ still intact!
      await notes.drop(USER, CHAT, "t-2", gm.id);
      expect(new Uint8Array(await readFile(join(chatDir, "workspace/shared/map.png")))).toEqual(bytes1);
      expect(await readFile(join(chatDir, "sessions/s-1/turns/turn-1-t2/scratch/draft.md"), "utf8").catch(() => null)).toBeNull();
      expect(new Uint8Array(await readFile(join(chatDir, "workspace/agents/co-gm/cache/memo.bin")))).toEqual(new Uint8Array([1, 2, 3]));
    } finally {
      await s.close();
    }
  });
});
