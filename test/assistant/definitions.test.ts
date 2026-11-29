// The Assistant's `definitions` family: a talk of a chat and a talk of no chat are each offered agents_list, agent_read, agent_save and
// agent_tools; they read what the Agents page's routes read, and agent_save saves a definition as the user's own file at a level as
// the page's change form does, its header's other lines, its comments and the fields it did not name left as they were. Every name
// is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject, JsonValue, ToolResult } from "rp-harness/contract";
import { CHAT, openTurnBed, type TurnBed, USER } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

async function bed(): Promise<TurnBed> {
  const b = await openTurnBed({ global: "", answers: [] });
  beds.push(b);
  return b;
}

/** A shipped agent whose `given:` is written over several lines and whose `tools:` and `reads:` are one line each. */
const AGENT = "keeper";

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The first data part of an answer, which is an object. */
function held(answer: ToolResult | undefined): JsonObject {
  const first = dataOf(answer)[0];
  if (!isObject(first)) throw new Error("the answer carried no data");
  return first;
}

/** What an answer's receipt says it changed: where the call's details have one. */
function receiptOf(answer: ToolResult | undefined): unknown {
  const details = answer?.details;
  return typeof details === "object" && details !== null && "receipt" in details ? details.receipt : undefined;
}

interface AgentRow {
  name: string;
  path: string;
  level: string;
  model?: string;
  tools: string[];
  reads: string[];
  given: string[];
  replaces: { level: string; path: string }[];
}

/** What the Agents page's route lists, for a chat's stack or (none) the shipped and global levels. */
async function pageAgents(b: TurnBed, chat: string | null): Promise<AgentRow[]> {
  const page = await b.page<{ agents: AgentRow[] }>("GET", `/api/v1/agents${chat === null ? "" : `?chat=${chat}`}`);
  expect(page.status).toBe(200);
  return page.body.agents;
}

/** A file of the tree as the Files page reads it. */
async function pageFile(b: TurnBed, path: string, chat: string | null = null): Promise<string> {
  const page = await b.page<{ text: string }>("GET", `/api/v1/files/${path}${chat === null ? "" : `?chat=${chat}`}`);
  expect(page.status).toBe(200);
  return page.body.text;
}

test("a talk of a chat and a talk of no chat each find the four tools in the definitions family", async () => {
  const b = await bed();
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    for (const name of ["agents_list", "agent_read", "agent_save", "agent_tools"]) expect({ name, family: offer.family(name) }).toEqual({ name, family: "definitions" });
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
  expect(held(chat)).toEqual({ chat: CHAT, agents: ofChat as never });

  for (const answer of [await (await talkOffer(b, TALK_OF_CHAT)).call("agents_list", { level: "global" }), await (await talkOffer(b, TALK_OF_NONE)).call("agents_list")]) {
    expect(answer?.error).toBeUndefined();
    expect(held(answer)).toEqual({ chat: null, agents: shared as never });
  }
});

test("agent_read and agent_tools give one definition with its file whole and the tools its requests carry, as the page's routes do", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_NONE);
  const row = (await pageAgents(b, null)).find((a) => a.name === AGENT);
  expect(row?.level).toBe("shipped");

  const read = await offer.call("agent_read", { agent: AGENT });
  expect(read?.error).toBeUndefined();
  expect(linesOf(read)).toEqual([`${AGENT} is defined in ${row?.path}, a file of the shipped level, given whole with its row.`]);
  const data = held(read);
  expect(data.agent).toEqual(row as never);
  const file = data.file;
  if (!isObject(file)) throw new Error("no file");
  expect(file).toMatchObject({ path: row?.path, level: "shipped", editable: false });
  expect(file.text).toStartWith(`---\nname: ${AGENT}\n`);
  expect(typeof file.text === "string" && file.text.startsWith(await pageFile(b, row?.path ?? ""))).toBe(true);

  const ofChat = await talkOffer(b, TALK_OF_CHAT);
  const tools = await ofChat.call("agent_tools", { agent: AGENT });
  expect(tools?.error).toBeUndefined();
  const page = await b.page<{ agent: string; declared: unknown[]; tokens: number; most: number; registered: unknown[] }>("GET", `/api/v1/agents/${AGENT}/tools?chat=${CHAT}`);
  expect(held(tools)).toEqual({ chat: CHAT, ...page.body } as never);
  expect(linesOf(tools)).toEqual([`${AGENT}'s requests carry ${page.body.declared.length} tools, ${page.body.tokens} tokens of the ${page.body.most} the user allows; the registry holds ${page.body.registered.length}.`]);
  // The registry is a chat's: a talk of no chat must name the chat for it.
  const needs = await offer.call("agent_tools", { agent: AGENT });
  expect(needs?.error).toBe(true);
  expect(linesOf(needs)[0]).toStartWith("agent_tools works on a chat");

  for (const [who, name] of [[offer, "agent_read"], [ofChat, "agent_tools"]] as const) {
    const unknown = await who.call(name, { agent: "no-such-agent" });
    expect({ name, error: unknown?.error, lines: linesOf(unknown) }).toEqual({ name, error: true, lines: ["No agent named no-such-agent is in force here. agents_list gives the agents."] });
  }
});

test("agent_save saves the user's own file at a level as the page's change form does: what is given changes, the rest of the file stays, and the shipped file is untouched", async () => {
  const b = await bed();
  const shared = await talkOffer(b, TALK_OF_CHAT);
  const row = (await pageAgents(b, null)).find((a) => a.name === AGENT);
  const shippedText = await pageFile(b, row?.path ?? "");
  const registered = (await b.page<{ registered: { name: string }[] }>("GET", `/api/v1/agents/${AGENT}/tools?chat=${CHAT}`)).body.registered.map((t) => t.name);
  const asked = ["world_query", "no_such_tool"];

  const saved = await shared.call("agent_save", { agent: AGENT, model: "Harbour", tools: asked, given: ["turn:result"], body: "You keep the books.\n", level: "global" });
  expect(saved?.error).toBeUndefined();
  const own = "@global/.agents/keeper.md";
  const lines = linesOf(saved);
  expect(lines[0]).toBe(`${AGENT} is saved as the user's own file ${own} at the global level.`);
  // `given:` is a block of lines in the shipped file: the form leaves it as it is, and the answer says so.
  expect(lines).toContain("given is written over several lines in its file and was left as it was.");
  const missing = asked.filter((t) => !registered.includes(t));
  expect(missing).toContain("no_such_tool");
  expect(lines).toContain(`Nobody registers ${missing.join(", ")}, so ${missing.join(", ")} is not offered to the agent.`);
  expect(held(saved)).toMatchObject({ agent: AGENT, path: own, level: "global", kept: ["given"], unregistered: missing, before: { model: row?.model ?? null, tools: row?.tools, reads: row?.reads, given: row?.given } });
  expect(receiptOf(saved)).toEqual({ changed: [own], changes: [] });

  // The user's own file: the header made again line by line, its comments and the other fields as they were, the text replaced.
  const text = await pageFile(b, own);
  expect(text).toContain("model: Harbour\n");
  expect(text).toContain(`tools: [${asked.join(", ")}]\n`);
  expect(text).toContain("# The agents it may start with task: instances of itself, each for a part of what it was asked.\n");
  expect(text).toContain("out_of_reach: [reply, agents, chats, settings, connections, definitions, rulefiles, sessions, yourfiles, owner_jobs, turns, runs, prompt_map, worlds, player, gm_desk, lore_owner, service, storage, docs]\n");
  expect(text).toContain("given:\n  - turn:reply(saved)\n");
  expect(text).toEndWith("---\nYou keep the books.\n");
  expect(await pageFile(b, row?.path ?? "")).toBe(shippedText);
  const after = (await pageAgents(b, null)).find((a) => a.name === AGENT);
  expect(after).toMatchObject({ level: "global", model: "Harbour", tools: asked, replaces: [{ level: "shipped", path: row?.path }] });

  // At the chat's level, in a talk of the chat (the thread's chat and level are the defaults): the text the stack gives, with what is given set over it.
  const ofChat = await talkOffer(b, TALK_OF_CHAT);
  const chatSaved = await ofChat.call("agent_save", { agent: AGENT, reads: ["rules"] });
  expect(chatSaved?.error).toBeUndefined();
  expect(held(chatSaved)).toMatchObject({ level: "chat", before: { reads: row?.reads } });
  const chatText = await pageFile(b, held(chatSaved).path as string, CHAT);
  expect(chatText).toContain("model: Harbour\n");
  expect(chatText).toContain("reads: [rules]\n");
  expect(chatText).toEndWith("---\nYou keep the books.\n");
  expect((await pageAgents(b, CHAT)).find((a) => a.name === AGENT)).toMatchObject({ level: "chat", model: "Harbour", reads: ["rules"] });
  // The global file is as it was, and the chat's own file does not reach the shared levels.
  expect(await pageFile(b, own)).toBe(text);
  expect((await pageAgents(b, null)).find((a) => a.name === AGENT)).toMatchObject({ level: "global", reads: row?.reads });
});

test("agent_save refuses in RPE's words what the page's write refuses, says what it was not given, and a talk of no chat must name the chat for a chat's level", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_NONE);
  const row = (await pageAgents(b, null)).find((a) => a.name === AGENT);
  const before = await pageFile(b, row?.path ?? "");

  const shipped = await offer.call("agent_save", { agent: AGENT, model: "Harbour", level: "shipped" });
  expect(shipped?.error).toBe(true);
  expect(linesOf(shipped)).toHaveLength(1);
  expect(linesOf(shipped)[0]).toStartWith("RPE did not do it, and nothing was changed: ");
  expect(receiptOf(shipped)).toBeUndefined();

  const nothing = await offer.call("agent_save", { agent: AGENT });
  expect(nothing?.error).toBe(true);
  expect(linesOf(nothing)).toEqual([`Nothing was saved for ${AGENT}: name a \`model\`, \`tools\`, \`reads\`, \`given\` or \`body\` to change.`]);
  const unknown = await offer.call("agent_save", { agent: "no-such-agent", model: "Harbour" });
  expect(unknown?.error).toBe(true);
  expect(linesOf(unknown)).toEqual(["No agent named no-such-agent is in force here. agents_list gives the agents."]);

  const needs = await offer.call("agent_save", { agent: AGENT, model: "Harbour", level: "chat" });
  expect(needs?.error).toBe(true);
  expect(linesOf(needs)[0]).toStartWith("agent_save works on a chat");

  // Nothing was written by any of them: the shipped file and the listing are as they were, and the user has no copy.
  expect(await pageFile(b, row?.path ?? "")).toBe(before);
  expect((await pageAgents(b, null)).find((a) => a.name === AGENT)).toMatchObject({ level: "shipped" });
  // Naming the chat is enough for a chat's level.
  const named = await offer.call("agent_save", { agent: AGENT, model: "Harbour", level: "chat", chat: CHAT });
  expect(named?.error).toBeUndefined();
  expect((await pageAgents(b, CHAT)).find((a) => a.name === AGENT)).toMatchObject({ level: "chat", model: "Harbour" });
});
