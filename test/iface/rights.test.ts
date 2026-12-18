// §4.63. Check the rights on mounted tools and the scope of duplicate-item reviews.

import { afterEach, describe, expect, test } from "bun:test";
import type { ToolCtx } from "../../src/shared/host-contracts";
import { TALK_SESSION } from "../../src/assistant";
import { CAST_TOOLS } from "../../src/cast/tools";
import { hostTool } from "../../src/iface/kit";
import { Lines } from "../../src/iface/texts";
import { ENGINE_TOOLS } from "../../src/iface/tools";
import { LORE_TOOLS } from "../../src/lore/tools";
import { STORY_TOOLS } from "../../src/story/tools";
import { REVISE_TOOLS } from "../../src/turn/revise";
import { inventedWorld } from "../store/fixtures";
import { turnSettings } from "../../src/turn/settings";
import { CHAT, playsWorld, openTurnBed, type TurnBed, USER } from "../turn/bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const TURN_READS = new Set(["turns_list", "turn_read", "turn_file_read", "runs_list", "sessions_list", "session_read"]);
const CAST_WRITES = new Set(["cast_update", "perceive", "remember", "reflect", "dream", "mind_set", "relate"]);

describe("tool rights declarations and enforcement (4.63)", () => {
  test("every writing tool across RPE's catalogue declares its expected right and no read declares one except the six turn/session/run reads", async () => {
    const b = await openTurnBed({ answers: [] });
    beds.push(b);

    const chatTools = await b.turns.env.tools.all({ user: USER, chat: CHAT, session: "turn-session" });
    const talkTools = await b.turns.env.tools.all({ user: USER, chat: CHAT, session: `${TALK_SESSION}of-chat` });
    const noChatTools = await b.turns.env.tools.all({ user: USER, session: `${TALK_SESSION}of-none` });

    const chatByName = new Map(chatTools.map((t) => [t.name, t]));
    const engineNames = new Set(ENGINE_TOOLS.map((t) => t.name));
    const storyNames = new Set(STORY_TOOLS.map((t) => t.name));
    const castNames = new Set(CAST_TOOLS.map((t) => t.name));
    const loreNames = new Set(LORE_TOOLS.map((t) => t.name));
    const reviseNames = new Set(REVISE_TOOLS.map((t) => t.name));

    for (const tool of chatTools) {
      if (engineNames.has(tool.name)) {
        expect({ name: tool.name, right: tool.right }).toEqual({
          name: tool.name,
          right: tool.tier === "write" ? "records.world" : undefined,
        });
      } else if (storyNames.has(tool.name)) {
        expect({ name: tool.name, right: tool.right }).toEqual({
          name: tool.name,
          right: tool.tier === "write" ? "records.story" : undefined,
        });
      } else if (castNames.has(tool.name)) {
        expect({ name: tool.name, right: tool.right }).toEqual({
          name: tool.name,
          right: CAST_WRITES.has(tool.name) ? "records.cast" : undefined,
        });
      } else if (loreNames.has(tool.name) || reviseNames.has(tool.name)) {
        expect({ name: tool.name, right: tool.right }).toEqual({ name: tool.name, right: undefined });
      } else if (TURN_READS.has(tool.name)) {
        expect({ name: tool.name, right: tool.right }).toEqual({ name: tool.name, right: "sessions.read" });
      }
    }

    // All expected area tools + the six `turn-reads` tools were produced for the chat.
    for (const name of [...engineNames, ...storyNames, ...castNames, ...loreNames, ...reviseNames, ...TURN_READS]) {
      expect(chatByName.has(name)).toBe(true);
    }

    // Assistant tools: only the six turn/session/run reads declare `sessions.read`; all other reads and desk tools declare none.
    const assistantOnly = talkTools.filter((t) => !chatByName.has(t.name));
    expect(assistantOnly.length).toBeGreaterThan(0);
    for (const tool of assistantOnly) {
      expect({ name: tool.name, right: tool.right }).toEqual({
        name: tool.name,
        right: undefined,
      });
    }
    for (const name of TURN_READS) {
      expect(talkTools.find((t) => t.name === name)?.right).toBe("sessions.read");
      expect(chatByName.get(name)?.right).toBe("sessions.read");
    }

    // Build no-chat job tools (world reads + world_propose) declare no right.
    const buildTools = noChatTools.filter((t) => !assistantOnly.some((a) => a.name === t.name) && !TURN_READS.has(t.name));
    for (const tool of buildTools) {
      expect({ name: tool.name, right: tool.right }).toEqual({ name: tool.name, right: undefined });
    }

    // Spec helper (`hostTool`) forwards `reply.release` right and passes `ToolCtx.right` into the call.
    let seenRight: string | undefined;
    const carriedSpec = hostTool(
      {
        name: "play_carry_probe",
        family: "state",
        tier: "write",
        right: "reply.release",
        properties: {},
        required: [],
        example: {},
        async run(_args, call) {
          seenRight = call.right;
          return call.reply();
        },
      },
      { description: "Probe.", arguments: {} },
      { part: "engine-answers", lines: Lines.none(), call: (base) => base },
    );
    expect(carriedSpec.right).toBe("reply.release");
    await carriedSpec.run({}, { scope: { user: USER, chat: CHAT, session: "turn-session" }, agent: { id: "a1", definition: "author" }, run: "r1", callId: "c1", signal: new AbortController().signal, right: "yes", onUpdate: () => undefined });
    expect(seenRight).toBe("yes");
  });

  test("the served turn gives both standing reviewers a bounded finding from another writer through the host reader", async () => {
    const b = await openTurnBed({ answers: [], global: "engine:\n  itemAdviceEntities: 700\n  itemAdviceChanges: 800\n  itemAdviceLinks: 6000\n  itemAdviceNameChars: 90000\n  itemAdviceGroup: 80\n  worldListItems: 80\n  searchHits: 80\n  nearMatches: 70\n  worldChars: 120000\n" });
    beds.push(b);
    const doc = inventedWorld();
    for (let i = 0; i < 520; i++) {
      const id = "barrel_" + i;
      doc.entities[id] = { ...doc.entities.cask!, id, name: i < 65 ? "Cask of cider" : "Barrel " + i };
    }
    doc.entities.hidden_barrel = { ...doc.entities.cask!, id: "hidden_barrel", visibility: "secret" };
    await playsWorld(b, doc);
    const store = b.turns.store.user(USER);
    const turn = await b.app.writes.run(() => store.beginTurn({ chat: CHAT, kind: "new" }));
    const scope = { user: USER, chat: CHAT, session: "turn-session", turn: turn.id };
    const { env } = b.turns;
    expect((await turnSettings(env.files, scope, env.log)).engine).toMatchObject({
      itemAdviceEntities: 700, itemAdviceChanges: 800, itemAdviceLinks: 6000, itemAdviceNameChars: 90000, itemAdviceGroup: 80,
    });
    const tools = await env.tools.all(scope);
    expect(tools.filter((t) => t.rightStates).map((t) => [t.name, t.right, t.rightStates])).toEqual([["world_apply", "records.world", ["merge"]]]);
    const write = tools.find((t) => t.name === "world_apply")!;
    const read = tools.find((t) => t.name === "world_query")!;
    const ctx = (definition: string): ToolCtx => ({
      scope, agent: { id: definition + "-1", definition, key: definition }, run: "r", callId: "item-" + definition,
      signal: new AbortController().signal, onUpdate() {},
    });
    const source = { from: "prose", message: "m-11" };
    const writer = { ...ctx("gm"), right: "yes" };
    const spawned = await write.run({ operations: [{ op: "spawn", name: "Cask of cider", at: "cellar", source }] }, writer);
    expect(spawned.error).toBeUndefined();
    expect(spawned.data).not.toHaveProperty("tidy");
    await b.app.writes.run(() => store.addChanges(turn.id, Array.from({ length: 515 }, () => ({
      lane: "engine", op: "set", value: { type: "set", entity: "bram", field: "mood", value: "busy" },
    }))));
    await b.app.writes.run(() => store.tieTurn(turn.id, { message: source.message, hash: "first" }));
    const before = await store.changes(turn.id);
    const args = { at: "world", depth: 0 };
    const keeper = ctx("keeper");
    const author = ctx("author");
    const query = async (who: ToolCtx) => {
      const result = await read.run(args, who);
      expect(result.error).toBeUndefined();
      return result.data;
    };
    const data = await query(keeper);
    expect(data).toHaveProperty("tidy");
    if (!data || typeof data !== "object" || Array.isArray(data) || !Array.isArray(data.tidy)) throw new Error("missing finding");
    const pair = data.tidy.find((f) => f && typeof f === "object" && !Array.isArray(f) && f.kind === "duplicate");
    if (!pair || typeof pair !== "object" || Array.isArray(pair) || !pair.merge || typeof pair.merge !== "object" || Array.isArray(pair.merge)) throw new Error("missing review");
    expect(data.tidy.filter((f) => f && typeof f === "object" && !Array.isArray(f) && f.kind === "duplicate")).toHaveLength(66);
    expect(pair.exact).toBe(true);
    expect(pair.merge.expected).toBeString();
    expect(JSON.stringify(data.tidy)).not.toContain("hidden_barrel");
    expect(await query(author)).toMatchObject({ tidy: data.tidy });
    for (const who of [writer, { ...keeper, agent: { ...keeper.agent, parent: "other" } }, { ...author, agent: { ...author.agent, key: "keeper" } }]) {
      expect(await query(who)).not.toHaveProperty("tidy");
    }
    const other = { ...keeper, scope: { ...scope, session: "different" } };
    expect((await read.run(args, other)).error).toBe(true);
    const review = { operations: [{ ...pair.merge, source }] };
    const approved: ToolCtx = { ...keeper, right: "merge", permissions: { engine: { lane: "engine", setting: "confirm", answer: { go: true } } } };
    expect((await write.run(review, { ...approved, scope: other.scope })).error).toBe(true);
    expect((await write.run({ ...review, operations: [...review.operations, { op: "place", what: "knife", at: "cellar", source }] }, approved)).error).toBe(true);
    expect(await store.changes(turn.id)).toEqual(before);
    const result = await write.run(review, approved);
    expect(result.error).toBeUndefined();
    expect((await store.changes(turn.id)).slice(before.length)).toContainEqual(expect.objectContaining({ handle: keeper.agent.id, source: "prose", cite: { message: source.message } }));
    expect((await write.run(review, approved)).error).toBe(true);
    expect(await query(keeper)).not.toHaveProperty("tidy");
  });
});
