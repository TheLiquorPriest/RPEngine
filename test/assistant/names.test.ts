// Every tool a shipped definition lists, and every tool the Assistant's own definition and its skills (`rpe-*`) name, is a tool
// RPE registers: in a talk, in a turn of a chat, or in a job of no chat (Build's). The other words the skills set in code are the
// kinds of Build's jobs and the fields of a character's base, named here. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunScope } from "rp-harness/contracts";
import { JOB_KIND_NAMES } from "../../src/build/jobs/routes";
import { inventedWorld } from "../store/fixtures";
import { CHAT, openTurnBed, playsWorld, type TurnBed, USER } from "../turn/bed";
import { TALK_OF_CHAT } from "./talk";

const GUIDANCE = join(import.meta.dir, "../../guidance");
/** The words in code of the Assistant's skills that name no tool: Build's job kinds, and a field of a character's base. */
const NOT_TOOLS = new Set<string>([...JOB_KIND_NAMES, "inner_voice"]);

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

/** Every tool name RPE registers in a talk and in a chat's turn (RPH's own with RPE's), and RPE's in a job of no chat (Build's). */
async function registered(b: TurnBed): Promise<Set<string>> {
  const names = new Set<string>();
  for (const scope of [TALK_OF_CHAT, { user: USER, chat: CHAT, session: "scene-1" }]) for (const tool of await b.turns.harness.definitions.tools(scope)) names.add(tool.name);
  for (const tool of await b.turns.env.tools.all({ user: USER, session: "job-1" })) names.add(tool.name);
  return names;
}

/** The names set in code (`like_this`) in a text. */
function coded(text: string): string[] {
  return [...new Set([...text.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1] ?? ""))];
}

test("every tool a shipped definition lists, and every tool the Assistant's definition and its skills name, is registered", async () => {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  await playsWorld(b, inventedWorld());
  const names = await registered(b);
  const unknown: string[] = [];
  for (const file of (await readdir(join(GUIDANCE, ".agents"))).filter((f) => f.endsWith(".md"))) {
    const text = await readFile(join(GUIDANCE, ".agents", file), "utf8");
    const listed = /^tools: \[(.*)\]$/m.exec(text)?.[1]?.split(",").map((t) => t.trim()).filter((t) => t !== "") ?? [];
    for (const tool of listed) if (!names.has(tool)) unknown.push(`${file} tools: ${tool}`);
    if (file === "assistant.md") for (const tool of coded(text)) if (!names.has(tool) && !NOT_TOOLS.has(tool)) unknown.push(`${file}: ${tool}`);
  }
  for (const skill of (await readdir(join(GUIDANCE, ".skills"))).filter((d) => d.startsWith("rpe-"))) {
    const text = await readFile(join(GUIDANCE, ".skills", skill, "SKILL.md"), "utf8");
    for (const tool of coded(text)) if (!names.has(tool) && !NOT_TOOLS.has(tool)) unknown.push(`${skill}: ${tool}`);
  }
  expect(unknown).toEqual([]);
}, 60_000);
