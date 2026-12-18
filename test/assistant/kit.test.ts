// The kit of the Assistant's tools: a tool that acts at a chat or a level takes `chat` and `level`, the thread's chat by default; in a
// thread of no chat one that needs a chat is answered in the kit's words and never run; a throw is a fault in the kit's words; a
// receipt is data and the call's details. Every name is invented.

import { expect, test } from "bun:test";
import type { JsonObject, LayerLevel } from "rp-harness/contracts";
import type { RunScope } from "../../src/shared/host-contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import type { App } from "../../src/app";
import { type AssistantDeps, type AssistantFamily, familyTools, receipt, TALK_SESSION } from "../../src/assistant/kit";
import { ASSISTANT_DEFAULTS } from "../../src/assistant/settings";
import { shippedTexts, type GuidanceFiles } from "../../src/iface/texts";
import { linesOf } from "./talk";

const RPE = shippedTexts(new URL("../../guidance", import.meta.url).pathname);
/** The shipped files, and one invented tool's file. */
const FILES: GuidanceFiles = { read: async (kind, name) => (kind === "tools" && name.startsWith("lamp_") ? `---\ndescription: ${name}\n---\nLights the lamps.\n` : await RPE.read(kind, name)) };

const logged: string[] = [];
const DEPS = { app: { log: { error: (message: string) => void logged.push(message), warn: () => undefined, info: () => undefined, debug: () => undefined } } as unknown as App, turns: () => { throw new Error("no lane"); }, services: {}, chatName: async () => null } satisfies AssistantDeps;

const seen: { chat: string | null; level: LayerLevel | null; args: JsonObject }[] = [];
const LAMPS: AssistantFamily = {
  name: "lamps",
  tools: [
    { name: "lamp_light", tier: "write", at: "level", properties: { lamp: { type: "string" } }, required: ["lamp"], example: { lamp: "north" }, run: async (args, call) => (seen.push({ chat: call.chat, level: call.level, args }), receipt(call.reply(), { changed: [`lamp:${String(args.lamp)}`], changes: [7] })) },
    { name: "lamp_break", tier: "read", properties: {}, required: [], example: {}, run: async () => { throw new Error("the wick"); } },
  ],
};

async function call(scope: RunScope, name: string, args: JsonObject): Promise<ToolResult> {
  const tools = await familyTools([LAMPS], DEPS, FILES, { ...ASSISTANT_DEFAULTS });
  const tool = tools.find((t) => t.name === name);
  if (tool === undefined) throw new Error(`${name} is not offered`);
  return await tool.run(args, { scope, agent: { id: "a1", definition: "assistant" }, run: "r1", callId: "c1", signal: new AbortController().signal, onUpdate: () => undefined });
}

const OF_CHAT = { user: "u1", chat: "chat-harbour", session: `${TALK_SESSION}1` };
const OF_NONE = { user: "u1", session: `${TALK_SESSION}2` };

test("a tool at a level takes chat and level, worded by the kit, and the thread's chat and level are its defaults", async () => {
  const [light] = await familyTools([LAMPS], DEPS, FILES, { ...ASSISTANT_DEFAULTS });
  expect(light?.family).toBe("lamps");
  const props = (light?.parameters as { properties: Record<string, { description?: string; enum?: string[] }> }).properties;
  expect(Object.keys(props)).toEqual(["lamp", "chat", "level"]);
  expect(props.level?.enum).toEqual(["shipped", "global", "character", "chat"]);
  expect(props.chat?.description).toContain("chats_list");
  seen.length = 0;
  await call(OF_CHAT, "lamp_light", { lamp: "north" });
  await call(OF_NONE, "lamp_light", { lamp: "north" });
  await call(OF_NONE, "lamp_light", { lamp: "south", chat: "chat-quay", level: "character" });
  expect(seen).toEqual([
    { chat: "chat-harbour", level: "chat", args: { lamp: "north" } },
    { chat: null, level: "global", args: { lamp: "north" } },
    { chat: "chat-quay", level: "character", args: { lamp: "south" } },
  ]);
});

test("in a thread of no chat a tool that needs one is answered in the kit's words and not run; a receipt is data and details; a throw is a fault", async () => {
  seen.length = 0;
  const refused = await call(OF_NONE, "lamp_light", { lamp: "north", level: "chat" });
  expect(refused.error).toBe(true);
  expect(linesOf(refused)[0]).toStartWith("lamp_light works on a chat, and this thread belongs to no chat");
  expect(seen).toEqual([]);
  const lit = await call(OF_CHAT, "lamp_light", { lamp: "north" });
  expect((lit.details as { receipt?: unknown }).receipt).toEqual({ changed: ["lamp:north"], changes: [7] });
  const broke = await call(OF_CHAT, "lamp_break", {});
  expect(broke.error).toBe(true);
  expect(linesOf(broke)).toEqual(["lamp_break failed in RPE, not in your call: the fault is in RPE's log. Nothing was changed."]);
  expect(logged).toEqual(["An Assistant tool failed in RPE's own code."]);
});
