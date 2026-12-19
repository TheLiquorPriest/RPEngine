// The Assistant's `definitions` family and split/apply-all tools (`4.01-tasks.md` §4.64 (e)):
// - `agents_list`, `agent_read`, `agent_save`, `agent_tools`, `agents_given`, `agent_stack`,
//   `definition_split`, and `file_updates_apply_all` are offered to talks of a chat and of none.
// - `agent_save` writes one YAML key into an agent's folder (leaving other lines and comments
//   byte-for-byte intact) or one markdown part (`own` -> `<agent>.md`, `identity`, `system-prompt`),
//   and CANNOT write a whole-file copy.
// - Scenario arguments (`as`, `for`) resolve differently across two scenarios of one agent.
// - `definition_split` and `file_updates_apply_all` call `YourFiles.splitDefinition` and
//   `YourFiles.applyAllUpdates`. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import { CHAT, openTurnBed, type TurnBed, USER } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const LIMIT_MS = Number(process.env.RPE_TEST_LIMIT_MS ?? 30_000);

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

async function bed(): Promise<TurnBed> {
  const b = await openTurnBed({ global: "", answers: [] });
  beds.push(b);
  return b;
}

const AGENT = "keeper";

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function held(answer: ToolResult | undefined): JsonObject {
  const first = dataOf(answer)[0];
  if (!isObject(first)) throw new Error("the answer carried no data");
  return first;
}

function receiptOf(answer: ToolResult | undefined): unknown {
  const details = answer?.details;
  return typeof details === "object" && details !== null && "receipt" in details ? details.receipt : undefined;
}

interface AgentRow {
  name: string;
  path: string;
  level: string;
  model?: string;
  effort?: string;
  tools: string[];
  reads: string[];
  given: string[];
  replaces: { level: string; path: string }[];
}

async function pageAgents(b: TurnBed, chat: string | null): Promise<AgentRow[]> {
  const page = await b.page<{ agents: AgentRow[] }>("GET", `/api/v1/agents${chat === null ? "" : `?chat=${chat}`}`);
  expect(page.status).toBe(200);
  return page.body.agents;
}

async function pageFile(b: TurnBed, path: string, chat: string | null = null): Promise<string> {
  const page = await b.page<{ text: string }>("GET", `/api/v1/files/${path}${chat === null ? "" : `?chat=${chat}`}`);
  expect(page.status).toBe(200);
  return page.body.text;
}

test("a talk of a chat and a talk of no chat find the definitions and file-update tools", async () => {
  const b = await bed();
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    for (const name of ["agents_list", "agent_read", "agent_save", "agent_tools", "agents_given"]) {
      expect({ name, family: offer.family(name) }).toEqual({ name, family: "definitions" });
    }
    for (const name of ["agent_stack", "definition_split", "file_updates_apply_all"]) {
      expect({ name, family: offer.family(name) }).toEqual({ name, family: "yourfiles" });
    }
  }
  expect((await talkOffer(b, { user: USER, chat: CHAT, session: "turn-session" })).names).not.toContain("agent_save");
});

test("agents_list gives what the Agents page's route gives: the chat's stack at its levels, the shipped and global levels at the global one", async () => {
  const b = await bed();
  const ofChat = await pageAgents(b, CHAT);
  const shared = await pageAgents(b, null);
  expect(shared.length).toBeGreaterThan(0);

  const chat = await (await talkOffer(b, TALK_OF_CHAT)).call("agents_list");
  expect(chat?.error).toBeUndefined();
  expect(linesOf(chat)).toEqual([`${ofChat.length} definitions in force, each with its file and level, its tools, what it reads and is given, and what it runs on.`]);
  expect(held(chat)).toMatchObject({ chat: CHAT, agents: ofChat as never });

  for (const answer of [await (await talkOffer(b, TALK_OF_CHAT)).call("agents_list", { level: "global" }), await (await talkOffer(b, TALK_OF_NONE)).call("agents_list")]) {
    expect(answer?.error).toBeUndefined();
    expect(held(answer)).toMatchObject({ chat: null, agents: shared as never });
  }
});

test("agent_read, agent_tools, agent_stack, and agents_given answer by scenario and show files and levels", async () => {
  const b = await bed();
  // Create a folder-based agent with two distinct scenarios (`as.job` vs `for.table`).
  const agentDir = join(b.app.paths.files, ".agents", "harbor-watch");
  await mkdir(agentDir, { recursive: true });
  await writeFile(join(agentDir, "agent.yml"), 'description: "Watches the harbor."\nstanding: true\n');
  await writeFile(
    join(agentDir, "config.yml"),
    ["connection: Harbour", "model: watch", 'effort: "medium"', "as:", "  job:", '    effort: "low"', "for:", "  table:", '    effort: "high"', ""].join("\n"),
  );
  await writeFile(
    join(agentDir, "tools.yml"),
    ["tools:", '  world_query: "held"', "for:", "  table:", "    tools:", '      world_search: "held"', ""].join("\n"),
  );
  await writeFile(join(agentDir, "identity.md"), "You watch the harbor.\n");

  const offer = await talkOffer(b, TALK_OF_CHAT);

  // Two scenarios of one agent resolve to two different efforts & tools with their files and levels.
  const asJob = await offer.call("agent_read", { agent: "harbor-watch", as: "job", level: "global" });
  expect(asJob?.error).toBeUndefined();
  const jobAgent = held(asJob).agent as JsonObject;
  expect(jobAgent.effort).toBe("low");
  const userKey = { by: "key", ours: false, source: { level: "global" } };
  expect(jobAgent.runsOn).toMatchObject({ from: { connection: userKey, model: userKey, effort: userKey } });

  const forTable = await offer.call("agent_read", { agent: "harbor-watch", for: "table", level: "global" });
  expect(forTable?.error).toBeUndefined();
  const tableAgent = held(forTable).agent as JsonObject;
  expect(tableAgent.effort).toBe("high");
  expect((tableAgent.tools as string[]).includes("world_search")).toBe(true);
  expect((jobAgent.tools as string[]).includes("world_search")).toBe(false);
  expect(held(forTable).shadowed).toEqual(expect.arrayContaining([expect.objectContaining({ file: "config", key: "effort", scenarios: ["as.job", "for.table"] })]));

  // `agent_read` with `file` reads that file alone.
  const cfgOnly = await offer.call("agent_read", { agent: "harbor-watch", file: "config", level: "global" });
  expect(cfgOnly?.error).toBeUndefined();
  expect((held(cfgOnly).file as JsonObject).kind).toBe("yaml");

  // `agent_tools` supports scenario arguments.
  const tools = await offer.call("agent_tools", { agent: "harbor-watch", for: "table" });
  expect(tools?.error).toBeUndefined();
  expect(held(tools).scenario).toEqual({ purpose: "table" });
  expect((held(tools).declared as { name: string }[]).some((t) => t.name === "world_search")).toBe(true);
  const jobTools = await offer.call("agent_tools", { agent: "harbor-watch", as: "job" });
  expect(jobTools?.error).toBeUndefined();
  expect((held(jobTools).declared as { name: string }[]).some((t) => t.name === "world_search")).toBe(false);

  // `agent_stack` supports scenario arguments.
  const stack = await offer.call("agent_stack", { agent: "harbor-watch", as: "job" });
  expect(stack?.error).toBeUndefined();
  expect(held(stack).scenario).toEqual({ ways: ["job"] });

  // `agents_given` supports scenario arguments.
  const given = await offer.call("agents_given", { for: "table" });
  expect(given?.error).toBeUndefined();

  // Unknown agent and needs-chat checks.
  const noneOffer = await talkOffer(b, TALK_OF_NONE);
  const needs = await noneOffer.call("agent_tools", { agent: AGENT });
  expect(needs?.error).toBe(true);
  expect(linesOf(needs)[0]).toStartWith("agent_tools works on a chat");

  for (const [who, name] of [
    [noneOffer, "agent_read"],
    [offer, "agent_tools"],
  ] as const) {
    const unknown = await who.call(name, { agent: "no-such-agent" });
    expect({ name, error: unknown?.error, lines: linesOf(unknown) }).toEqual({
      name,
      error: true,
      lines: ["No agent named no-such-agent is in force here. agents_list gives the agents."],
    });
  }
}, LIMIT_MS);

test("agent_save writes one key leaving comments byte-for-byte intact, writes own/part markdown, and CANNOT write a whole-file copy", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);

  // Seed a config.yml with comments for keeper at global level.
  const keeperDir = join(b.app.paths.files, ".agents", AGENT);
  await mkdir(keeperDir, { recursive: true });
  const initialConfig = ["# Keep this comment intact.", 'connection: "default" # inline comment', 'effort: "medium"', ""].join("\n");
  await writeFile(join(keeperDir, "config.yml"), initialConfig);

  // 1. Single-key YAML write: updates only `effort`, keeping comments and untouched lines byte-for-byte!
  const saved = await offer.call("agent_save", { agent: AGENT, file: "config", key: "effort", value: "high", level: "global" });
  expect(saved?.error).toBeUndefined();
  expect(held(saved)).toMatchObject({ agent: AGENT, file: "config", key: "effort", value: "high", path: "@global/.agents/keeper/config.yml", level: "global" });
  expect(receiptOf(saved)).toEqual({ changed: ["@global/.agents/keeper/config.yml"], changes: [] });

  const afterConfig = await readFile(join(keeperDir, "config.yml"), "utf8");
  expect(afterConfig).toBe(["# Keep this comment intact.", 'connection: "default" # inline comment', 'effort: "high"', ""].join("\n"));
  // Never creates a whole-file copy `@global/.agents/keeper.md`.
  expect(await Bun.file(join(b.app.paths.files, ".agents", `${AGENT}.md`)).exists()).toBe(false);

  // 2. Writing `value: null` removes that key at that level, leaving the rest intact.
  const cleared = await offer.call("agent_save", { agent: AGENT, file: "config", key: "effort", value: null, level: "global" });
  expect(cleared?.error).toBeUndefined();
  expect(await readFile(join(keeperDir, "config.yml"), "utf8")).toBe(["# Keep this comment intact.", 'connection: "default" # inline comment', ""].join("\n"));

  // 3. Writing `file: "tools"` checks unregistered tools.
  const unregistered = await offer.call("agent_save", { agent: AGENT, file: "tools", key: "tools.no_such_tool", value: "held", level: "chat" });
  expect(unregistered?.error).toBeUndefined();
  expect(linesOf(unregistered)).toContain("Nobody registers no_such_tool, so no_such_tool is not offered to the agent.");

  // 4. Writing `file: "own"` writes `<agent>/<agent>.md` (laid after shipped words), and `text: ""` removes it.
  const ownSaved = await offer.call("agent_save", { agent: AGENT, file: "own", text: "Always note the tide.\n", level: "global" });
  expect(ownSaved?.error).toBeUndefined();
  expect(held(ownSaved)).toMatchObject({ path: "@global/.agents/keeper/keeper.md", part: "own", removed: false });
  expect(await pageFile(b, "@global/.agents/keeper/keeper.md")).toBe("Always note the tide.\n");
  const ownRemoved = await offer.call("agent_save", { agent: AGENT, file: "own", text: "", level: "global" });
  expect(ownRemoved?.error).toBeUndefined();
  expect(held(ownRemoved)).toMatchObject({ removed: true });
  expect(await Bun.file(join(keeperDir, "keeper.md")).exists()).toBe(false);

  // 5. Done when: `agent_save` CANNOT write a whole-file copy!
  const badCalls: Array<Record<string, string>> = [
    { agent: AGENT, file: `${AGENT}.md`, text: "---\nname: keeper\n---\nWhole copy.\n", level: "global" },
    { agent: AGENT, file: "../keeper.md", text: "Nope", level: "global" },
    { agent: AGENT, file: "config", text: 'effort: "high"\n', level: "global" },
    { agent: AGENT, file: "system-prompt", text: "---\nname: keeper\n---\nWhole copy with header.\n", level: "global" },
    { agent: AGENT, file: "config", level: "global" },
    { agent: AGENT, file: "config", key: "effort", value: "high", level: "shipped" },
  ];
  for (const badArgs of badCalls) {
    const refused = await offer.call("agent_save", badArgs);
    expect({ badArgs, error: refused?.error }).toEqual({ badArgs, error: true });
    expect(receiptOf(refused)).toBeUndefined();
  }
  expect(await Bun.file(join(b.app.paths.files, ".agents", `${AGENT}.md`)).exists()).toBe(false);
});

test("definition_split and file_updates_apply_all wire onto YourFiles.splitDefinition and applyAllUpdates", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);

  // Seed an own whole-file definition at global level.
  const wholePath = join(b.app.paths.files, ".agents", "harbor-scribe.md");
  await mkdir(join(b.app.paths.files, ".agents"), { recursive: true });
  await writeFile(wholePath, "---\nname: harbor-scribe\ndescription: Keeps the pier log.\neffort: high\ntools: [world_query]\n---\nRecord every arrival.\n");

  // Preview split does not modify disk.
  const preview = await offer.call("definition_split", { path: "@global/.agents/harbor-scribe.md", preview: true });
  expect(preview?.error).toBeUndefined();
  expect(held(preview).result).toBeNull();
  expect((held(preview).preview as JsonObject).targetName).toBe("harbor-scribe");
  expect(await Bun.file(wholePath).exists()).toBe(true);

  // Preview `file_updates_apply_all` lists the clean split without applying.
  const allPreview = await offer.call("file_updates_apply_all", { preview: true });
  expect(allPreview?.error).toBeUndefined();
  expect(held(allPreview).preview).toBe(true);
  expect((held(allPreview).applied as JsonObject[]).some((a) => a.kind === "split" && a.path === "@global/.agents/harbor-scribe.md")).toBe(true);
  expect(await Bun.file(wholePath).exists()).toBe(true);

  // Apply `file_updates_apply_all` splits the whole-file copy into its folder and removes the `.md` copy.
  const applied = await offer.call("file_updates_apply_all", { preview: false });
  expect(applied?.error).toBeUndefined();
  expect(held(applied).preview).toBe(false);
  expect((held(applied).applied as JsonObject[]).some((a) => a.kind === "split" && a.path === "@global/.agents/harbor-scribe.md")).toBe(true);
  expect(await Bun.file(wholePath).exists()).toBe(false);
  expect(await Bun.file(join(b.app.paths.files, ".agents", "harbor-scribe", "config.yml")).exists()).toBe(true);
  expect(await Bun.file(join(b.app.paths.files, ".agents", "harbor-scribe", "system-prompt.md")).exists()).toBe(true);
});
