// End-to-end tests for Task 4.64 (`4.01-tasks.md` §4.64 (a)-(f), §5.5):
// - Done when #1: a change on the Agents page (`PUT /api/v1/agents/:agent/key`) writes ONE key into
//   the right YAML file and leaves every other line and comment byte-for-byte intact (keeping earlier
//   versions).
// - Done when #2: `GET /api/v1/agents/:agent/detail` shows, for two scenarios of one agent, two
//   different resolved lists with the file and level each line comes from, shadowed general keys,
//   and tool/right disagreements.
// - (b) Skills view one press (`POST /api/v1/agents/skills/lay`) writes `always` into `_tier.cast`,
//   `director`, `co-writer`, `narrator`, `editor`, and `listed` into `_all`, and nothing else.
// - (c) Creating, editing, renaming, and deleting a profile writes `.profiles/<slug>/` folders,
//   never legacy `profiles.*` in `RPE-global.yml`.
// - (d) Reading/writing/clearing `agents.<name>.*` via `PUT /api/v1/settings` and `settings_set`
//   reads/writes the agent's YAML folder files, never legacy `agents.*` in `RPE.yml`/`RPE-global.yml`.
// - (f) Before the first turn after an update, `GET /api/v1/agents` marks `beforeFirstTurnAfterUpdate: true`.

import { afterEach, expect, test } from "bun:test";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentDetailReply, AgentsReply, SettingsReply } from "../../src/shared/api";
import { findToolRightDisagreements } from "../../src/agents/inspect";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, USER } from "../turn/bed";
import { TALK_OF_CHAT, talkOffer } from "../assistant/talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

test("a change on the Agents page writes one key and leaves the rest of the file (including comments) byte-for-byte intact", async () => {
  const b = await openTurnBed({ global: "", answers: [] });
  beds.push(b);

  const keeperDir = join(b.app.paths.files, ".agents", "keeper");
  await mkdir(keeperDir, { recursive: true });
  const initial = [
    "# Top comment about keeper.",
    'connection: "default" # keep inline',
    "limits:",
    "  # Calls comment",
    "  calls: 20",
    'effort: "medium"',
    "",
  ].join("\n");
  await writeFile(join(keeperDir, "config.yml"), initial);

  // Change one key via Agents page route: `effort` -> `"high"`.
  const res = await b.page<{ path: string; changed: boolean }>("PUT", "/api/v1/agents/keeper/key", {
    level: "global",
    file: "config",
    key: "effort",
    value: "high",
  });
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ path: "@global/.agents/keeper/config.yml", changed: true });

  // Every other line and comment is byte-for-byte intact!
  const after = await readFile(join(keeperDir, "config.yml"), "utf8");
  expect(after).toBe([
    "# Top comment about keeper.",
    'connection: "default" # keep inline',
    "limits:",
    "  # Calls comment",
    "  calls: 20",
    'effort: "high"',
    "",
  ].join("\n"));

  // Earlier version is kept.
  const versions = await b.page<{ versions: unknown[] }>("GET", "/api/v1/files-versions/@global/.agents/keeper/config.yml");
  expect(versions.status).toBe(200);
  expect(versions.body.versions.length).toBeGreaterThanOrEqual(1);

  // Never wrote a whole-file copy.
  expect(await Bun.file(join(b.app.paths.files, ".agents", "keeper.md")).exists()).toBe(false);

  // Taking one key away leaves every other line and comment intact.
  const removed = await b.page<{ path: string; changed: boolean }>("PUT", "/api/v1/agents/keeper/key", {
    level: "global",
    file: "config",
    key: "effort",
    remove: true,
  });
  expect(removed.status).toBe(200);
  expect(await readFile(join(keeperDir, "config.yml"), "utf8")).toBe([
    "# Top comment about keeper.",
    'connection: "default" # keep inline',
    "limits:",
    "  # Calls comment",
    "  calls: 20",
    "",
  ].join("\n"));
});

test("the shipped Keeper can reach only the opted-in world writer and the inspector preserves its restricted state", async () => {
  const b = await openTurnBed({ global: "", answers: [] });
  beds.push(b);
  const get = async (agent: string, scenario = "") => {
    const res = await b.page<AgentDetailReply>("GET", `/api/v1/agents/${agent}/detail?chat=${CHAT}${scenario}`);
    expect(res.status).toBe(200);
    return res.body;
  };
  const keeper = await get("keeper");
  const heldTools = async () => (await b.turns.harness.definitions.declared({ user: USER, chat: CHAT, session: "review" }, "keeper")).tools.map((tool) => tool.name);
  expect(await heldTools()).not.toContain("world_apply");
  const value = (d: AgentDetailReply, key: string) => d.agent.sources?.find((s) => s.key === key && !s.heldBy)?.value;
  expect(value(keeper, "records.world")).toBe("merge");
  expect(value(keeper, "tools.world_apply")).toBe("reach");
  expect(value(await get("author"), "records.world")).toBe("yes");
  for (const purpose of ["table", "scene-end", "chapter", "known"]) {
    const helper = await get("keeper", `&for=${purpose}`);
    expect(value(helper, `for.${purpose}.records.world`)).toBe("no");
    expect(value(helper, `for.${purpose}.tools.world_apply`)).toBe("off");
    expect(helper.disagreements.some((d) => d.tool === "world_apply")).toBe(false);
  }
  for (const way of ["helper", "job-helper"]) expect(value(await get("author", `&as=${way}`), `as.${way}.records.world`)).toBe("no");

  for (const tool of ["world_apply", "item_merge"]) {
    const res = await b.page("PUT", "/api/v1/agents/keeper/key", { level: "global", file: "tools", key: "tools." + tool, value: "held" });
    expect(res.status).toBe(200);
  }
  const held = await get("keeper");
  const declared = await heldTools();
  expect(declared).toContain("world_apply");
  expect(declared).not.toContain("item_merge");
  expect(held.disagreements.filter((d) => d.right === "records.world").map((d) => d.tool)).toEqual(["item_merge"]);
  for (const state of ["yes", "no", "merge"]) {
    const res = await b.page("PUT", "/api/v1/agents/keeper/key", { level: "global", file: "permissions", key: "records.world", value: state });
    expect(res.status).toBe(200);
    const d = await get("keeper");
    expect(value(d, "records.world")).toBe(state);
    expect(d.disagreements.some((x) => x.tool === "world_apply")).toBe(state === "no");
    expect(d.disagreements.some((x) => x.tool === "item_merge")).toBe(state !== "yes");
  }
});

test("two scenarios of one agent resolve to two different lists with file and level, plus shadowed keys and tool/right disagreements", async () => {
  const b = await openTurnBed({ global: "", answers: [] });
  beds.push(b);

  const dir = join(b.app.paths.files, ".agents", "harbor-warden");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "agent.yml"), 'description: "Guards the harbor."\nstanding: true\n');
  await writeFile(
    join(dir, "config.yml"),
    ['effort: "medium"', "as:", "  job:", '    effort: "low"', "for:", "  table:", '    effort: "high"', ""].join("\n"),
  );
  await writeFile(
    join(dir, "tools.yml"),
    [
      "tools:",
      '  world_apply: "held"',
      '  story_record: "off"',
      "for:",
      "  table:",
      "    tools:",
      '      say: "held"',
      "",
    ].join("\n"),
  );
  await writeFile(
    join(dir, "permissions.yml"),
    ["records:", '  world: "no"', '  story: "yes"', ""].join("\n"),
  );
  await writeFile(join(dir, "identity.md"), "You guard the harbor.\n");

  const asJob = await b.page<AgentDetailReply>("GET", "/api/v1/agents/harbor-warden/detail?as=job");
  expect(asJob.status).toBe(200);
  expect(asJob.body.agent.effort).toBe("low");
  expect(asJob.body.agent.sources?.find((s) => s.key === "as.job.effort")).toMatchObject({
    path: "@global/.agents/harbor-warden/config.yml",
    level: "global",
    value: "low",
  });
  expect(asJob.body.agent.tools).not.toContain("say");

  const forTable = await b.page<AgentDetailReply>("GET", "/api/v1/agents/harbor-warden/detail?for=table");
  expect(forTable.status).toBe(200);
  expect(forTable.body.agent.effort).toBe("high");
  expect(forTable.body.agent.sources?.find((s) => s.key === "for.table.effort")).toMatchObject({
    path: "@global/.agents/harbor-warden/config.yml",
    level: "global",
    value: "high",
  });
  expect(forTable.body.agent.tools).toContain("say");
  expect(forTable.body.scenarios.map((s) => s.id)).toEqual(expect.arrayContaining(["", "as.job", "for.table"]));
  expect(forTable.body.shadowed).toEqual(expect.arrayContaining([expect.objectContaining({ file: "config", key: "effort", scenarios: ["as.job", "for.table"] })]));
  expect(forTable.body.disagreements).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ tool: "world_apply", kind: "held-closed", message: "Held, and its right is closed" }),
      expect.objectContaining({ tool: "story_record", kind: "open-off", message: "Its right is open, and it is off" }),
    ]),
  );
});

test("Skills one-press Lay before cast writes always into _tier.cast, director, co-writer, narrator, editor, and listed into _all, and nothing else", async () => {
  const b = await openTurnBed({ global: "", answers: [] });
  beds.push(b);

  const res = await b.page<{ skill: string; level: string; files: string[] }>("POST", "/api/v1/agents/skills/lay", {
    level: "global",
    skill: "harbor-voice",
  });
  expect(res.status).toBe(200);
  expect(res.body.files).toEqual([
    "@global/.agents/_tier.cast/skills.yml",
    "@global/.agents/director/skills.yml",
    "@global/.agents/co-writer/skills.yml",
    "@global/.agents/narrator/skills.yml",
    "@global/.agents/editor/skills.yml",
    "@global/.agents/_all/skills.yml",
  ]);

  const agentsRoot = join(b.app.paths.files, ".agents");
  const writtenFolders = (await readdir(agentsRoot)).sort();
  expect(writtenFolders).toEqual(["_all", "_tier.cast", "co-writer", "director", "editor", "narrator"]);

  for (const folder of ["_tier.cast", "director", "co-writer", "narrator", "editor"]) {
    const parsed = Bun.YAML.parse(await readFile(join(agentsRoot, folder, "skills.yml"), "utf8")) as { skills: Record<string, string> };
    expect(parsed).toEqual({ skills: { "harbor-voice": "always" } });
  }
  const allParsed = Bun.YAML.parse(await readFile(join(agentsRoot, "_all", "skills.yml"), "utf8")) as { skills: Record<string, string> };
  expect(allParsed).toEqual({ skills: { "harbor-voice": "listed" } });
});

test("Settings page and settings_set read/write per-agent keys in agent YAML files, never legacy agents.* in config files", async () => {
  const b = await openTurnBed({ global: "", answers: [] });
  beds.push(b);

  // Via settings_set tool
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const setRes = await offer.call("settings_set", { key: "agents.keeper.effort", value: "high", level: "global" });
  expect(setRes?.error).toBeUndefined();

  // Verify written to @global/.agents/keeper/config.yml and NOT RPE-global.yml!
  const keeperCfg = Bun.YAML.parse(await readFile(join(b.app.paths.files, ".agents", "keeper", "config.yml"), "utf8")) as { effort: string };
  expect(keeperCfg).toEqual({ effort: "high" });
  const globalCfg = await readFile(join(b.app.paths.files, "RPE-global.yml"), "utf8");
  expect(globalCfg).not.toContain("agents:");

  // Verify GET /api/v1/settings reads it back from the folder.
  const got = await b.page<SettingsReply>("GET", "/api/v1/settings");
  const eff = got.body.settings.find((s) => s.key === "agents.keeper.effort");
  expect(eff).toMatchObject({ value: "high", from: "global", file: "@global/.agents/keeper/config.yml" });

  // Clearing it removes it from config.yml.
  const clearRes = await offer.call("settings_set", { key: "agents.keeper.effort", value: null, level: "global" });
  expect(clearRes?.error).toBeUndefined();
  const afterClear = await b.page<SettingsReply>("GET", "/api/v1/settings");
  expect(afterClear.body.settings.find((s) => s.key === "agents.keeper.effort")?.from).toBeNull();
});

test("beforeFirstTurnAfterUpdate is true after an update before a turn runs, and false after a turn runs", async () => {
  const b = await openTurnBed({ global: "", answers: [replying("The lantern burns.")] });
  beds.push(b);

  // Seed a `tree_default` update record to simulate an update having landed.
  await b.app.writes.run(async (db) => {
    await db.run('INSERT INTO tree_default ("user", path, before, removed, at) VALUES ($1, $2, $3, 0, $4)', [USER, "@shipped/.agents/keeper.md", "old", Date.now() - 1000]);
  }, "seed update");

  const before = await b.page<AgentsReply>("GET", `/api/v1/agents?chat=${CHAT}`);
  expect(before.status).toBe(200);
  expect(before.body.beforeFirstTurnAfterUpdate).toBe(true);

  // Play one turn in the chat -> now a turn has run after the update.
  b.host.send(CHAT, "I check the lantern.");
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  await settledTurn(b, out.generationId!);

  const after = await b.page<AgentsReply>("GET", `/api/v1/agents?chat=${CHAT}`);
  expect(after.status).toBe(200);
  expect(after.body.beforeFirstTurnAfterUpdate).toBe(false);
});

test("findToolRightDisagreements maps RPH's actual reply_edit and session tool names to reply.mend and sessions.*", () => {
  const heldClosed = findToolRightDisagreements(
    {
      name: "tester",
      description: "",
      sources: [
        { key: "tools.reply_edit", value: "held", path: "@shipped/.agents/tester/tools.yml", level: "shipped" },
        { key: "reply.mend", value: "no", path: "@shipped/.agents/tester/permissions.yml", level: "shipped" },
        { key: "tools.session", value: "held", path: "@shipped/.agents/tester/tools.yml", level: "shipped" },
        { key: "sessions.read", value: "no", path: "@shipped/.agents/tester/permissions.yml", level: "shipped" },
      ],
    } as never,
    new Map(),
  );
  expect(heldClosed).toEqual([
    { tool: "reply_edit", right: "reply.mend", kind: "held-closed", message: "Held, and its right is closed" },
    { tool: "session", right: "sessions", kind: "held-closed", message: "Held, and its right is closed" },
  ]);

  const openOff = findToolRightDisagreements(
    {
      name: "tester",
      description: "",
      sources: [
        { key: "tools.reply_edit", value: "off", path: "@shipped/.agents/tester/tools.yml", level: "shipped" },
        { key: "reply.mend", value: "lent", path: "@shipped/.agents/tester/permissions.yml", level: "shipped" },
        { key: "tools.session", value: "off", path: "@shipped/.agents/tester/tools.yml", level: "shipped" },
        { key: "sessions.tidy", value: "yes", path: "@shipped/.agents/tester/permissions.yml", level: "shipped" },
      ],
    } as never,
    new Map(),
  );
  expect(openOff).toEqual([
    { tool: "reply_edit", right: "reply.mend", kind: "open-off", message: "Its right is open, and it is off" },
    { tool: "session", right: "sessions", kind: "open-off", message: "Its right is open, and it is off" },
  ]);
});
