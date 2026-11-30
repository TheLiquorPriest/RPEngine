// The Agents page's skills grid route (`GET /api/v1/agents/skills`), over RPH's read of how each skill stands before each definition:
// the mode in force and what says so (the user's setting at its level over the definition's header), each skill's size in tokens, a
// skill of the user's own beside the shipped ones, and whether each definition can load skills. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentSkillsReply, SettingsReply } from "../../src/shared/api";
import { CHAT, openTurnBed, type TurnBed } from "../turn/bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

test("the grid reads every definition by every skill, the user's setting over the header, his own skill among the shipped, each sized, and who can load", async () => {
  const b = await openTurnBed({ answers: [], global: "agents:\n  keeper:\n    skills:\n      harbour-tides: always\n" });
  beds.push(b);
  const own = join(b.app.paths.files, ".skills", "harbour-tides");
  await mkdir(own, { recursive: true });
  await writeFile(join(own, "SKILL.md"), "---\nname: harbour-tides\ndescription: When the tide turns at the harbour mouth.\n---\nThe tide turns twice a day; boats wait for it at the bar.\n");

  const read = await b.page<AgentSkillsReply>("GET", `/api/v1/agents/skills?chat=${CHAT}`);
  expect(read.status).toBe(200);
  const { skills, definitions, cells } = read.body;
  expect(read.body.chat).toBe(CHAT);

  const tides = skills.find((s) => s.name === "harbour-tides");
  expect(tides).toMatchObject({ description: "When the tide turns at the harbour mouth.", level: "global" });
  expect(tides?.tokens).toBeGreaterThan(0);
  expect(skills.some((s) => s.level === "shipped")).toBe(true);

  // A cell for each definition and skill, his setting deciding where it names the skill.
  expect(cells.length).toBe(definitions.length * skills.length);
  expect(cells.find((c) => c.definition === "keeper" && c.skill === "harbour-tides")).toMatchObject({ mode: "always", from: { by: "setting", entry: "harbour-tides", level: "global" } });
  expect(cells.find((c) => c.definition === "author" && c.skill === "harbour-tides")?.from.by).not.toBe("setting");

  // The narrator holds skill_load, so that it can load a skill of the telling; the Author does too.
  expect(definitions.find((d) => d.name === "narrator")?.loads).toBe(true);
  expect(definitions.find((d) => d.name === "author")?.loads).toBe(true);

  // With no chat, the levels a new chat takes.
  const none = await b.page<AgentSkillsReply>("GET", "/api/v1/agents/skills");
  expect(none.body.chat).toBeNull();
  expect(none.body.cells.find((c) => c.definition === "keeper" && c.skill === "harbour-tides")?.mode).toBe("always");

  // What a cell writes is a setting the Settings read holds for each agent, with his choices at each level that makes them.
  const settings = await b.page<SettingsReply>("GET", `/api/v1/settings?chat=${CHAT}`);
  const keeper = settings.body.settings.find((s) => s.key === "agents.keeper.skills");
  expect(keeper).toMatchObject({ takes: { type: "choices" }, set: [{ level: "global", value: { "harbour-tides": "always" } }] });
  expect(keeper?.levels).toContain("global");
  expect(definitions.every((d) => settings.body.settings.some((s) => s.key === `agents.${d.name}.skills`))).toBe(true);
});
