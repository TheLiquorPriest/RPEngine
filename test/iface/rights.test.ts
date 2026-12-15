// Each tool RPE declares names the right in `permissions.yml` that gates it (`4.01-definitions.md` §5,
// `4.01.md` §2.5, task `4.63`): every record-writing tool declares `records.world`, `records.story`, or
// `records.cast`; the six reads of a turn's work declare `sessions.read`; every other read, `ask_author`,
// and the Assistant's desk/owner-word tools declare none; `records.cast: own` restricts `remember`,
// `mind_set`, `relate`, `cast_update`, and `perceive` strictly to the caller's own played person; and a
// legacy whole-file definition from an earlier build still holds and calls its writing tools unchanged.
// Every name and text is invented.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JsonObject, ToolCtx } from "rp-harness/contract";
import type { Answer, RecordedRequest, Reply } from "rp-harness/testing/rig";
import { TALK_SESSION } from "../../src/assistant";
import { addCharacter, CastRecord, chatLine, findCharacter, pinCasting } from "../../src/cast";
import { castAt } from "../../src/cast/path";
import { CAST_TOOLS } from "../../src/cast/tools";
import { hostTool } from "../../src/iface/kit";
import { Lines } from "../../src/iface/texts";
import { ENGINE_TOOLS } from "../../src/iface/tools";
import { LORE_TOOLS } from "../../src/lore/tools";
import { STORY_TOOLS } from "../../src/story/tools";
import { storyAt } from "../../src/story/path";
import { StoryRecord } from "../../src/story/record";
import { REVISE_TOOLS } from "../../src/turn/revise";
import { turnSettings } from "../../src/turn/settings";
import { inventedWorld } from "../store/fixtures";
import { acceptWholeFiles, CHAT, CONNECTION, openTurnBed, playsWorld, PRESET, replying, settledTurn, type TurnBed, USER } from "../turn/bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const TURN_READS = new Set(["turns_list", "turn_read", "turn_file_read", "runs_list", "sessions_list", "session_read"]);
const CAST_WRITES = new Set(["cast_update", "perceive", "remember", "reflect", "dream", "mind_set", "relate"]);

/** Writes a folder definition's files under `base/.agents/<name>/`. */
async function writeFolderDef(base: string, name: string, files: Record<string, string>): Promise<void> {
  const dir = join(base, ".agents", name);
  await mkdir(dir, { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    await writeFile(join(dir, file), text, "utf8");
  }
}

/** One scripted model answer calling one or more tools. */
function calls(...made: [string, JsonObject][]): Reply {
  return { pieces: made.map(([call, args]) => ({ call, args })) };
}

/** Tool results returned just before `request`, paired with each tool's name and error flag. */
function results(request: RecordedRequest | undefined): { tool: string; error: boolean; text: string }[] {
  const messages = request?.messages ?? [];
  const from = messages.findLastIndex((m) => m.role === "assistant");
  return messages.slice(from + 1).flatMap((m) => (m.role === "toolResult" ? [{ tool: m.toolName, error: m.isError, text: m.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n") }] : []));
}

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
    const before = store.changes(turn.id);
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
    expect(store.changes(turn.id)).toEqual(before);
    const result = await write.run(review, approved);
    expect(result.error).toBeUndefined();
    expect(store.changes(turn.id).slice(before.length)).toContainEqual(expect.objectContaining({ handle: keeper.agent.id, source: "prose", cite: { message: source.message } }));
    expect((await write.run(review, approved)).error).toBe(true);
    expect(await query(keeper)).not.toHaveProperty("tidy");
  });

  test("with records.world: no on a folder definition, world_apply and other records.world tools are neither declared to the model nor returned by tool_search", async () => {
    const b = await openTurnBed({
      contextWindow: 200_000,
      global: "turn:\n  lead: scribe\n",
      off: ["rules/unsourced", "rules/turn-unrecorded"],
      answers: [
        calls(["tool_search", { words: "world_apply roll gm_set_life note_set" }], ["tool_use", { name: "world_apply", args: { operations: [{ op: "pass_time", minutes: 10, source: { from: "author" } }] } }]),
        replying("The scribe kept only the story."),
      ],
    });
    beds.push(b);
    await playsWorld(b, inventedWorld());

    await writeFolderDef(b.app.paths.files, "scribe", {
      "agent.yml": 'description: "Story scribe."\ntier: "head"\nlane: "story"\nstanding: false\nenabled: true\n',
      "config.yml": 'model: "default"\n',
      "tools.yml": 'tools:\n  world_query: "held"\n  world_apply: "held"\n  roll: "held"\n  story_record: "held"\n  tool_search: "held"\n  tool_use: "held"\n  "*": "reach"\n',
      "permissions.yml":
        'speak:\n  "*": "yes"\nstart:\n  "*": "yes"\nwindows:\n  "*": "write"\nreply:\n  mend: "yes"\n  release: "yes"\nsessions:\n  read: "yes"\n  pause: "yes"\n  stop: "yes"\n  tidy: "yes"\nrecords:\n  world: "no"\n  story: "yes"\n  cast: "no"\ndraw: "no"\n',
      "system-prompt.md": "You record the story alone.\n",
    });

    b.host.send(CHAT, "The scribe checks the harbor.");
    const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(out.error).toBeNull();
    await settledTurn(b, out.generationId!);

    const firstReq = b.model.requests[0];
    const declared = firstReq?.tools.map((t) => t.name) ?? [];
    expect(declared).toContain("world_query");
    expect(declared).toContain("story_record");
    expect(declared).not.toContain("world_apply");
    expect(declared).not.toContain("roll");

    const toolAnswers = results(b.model.requests[1]);
    const searchOut = toolAnswers.find((r) => r.tool === "tool_search");
    expect(searchOut).toBeDefined();
    const returnedTools = [...(searchOut?.text ?? "").matchAll(/^([a-z0-9_]+) \([^)]+\):/gm)].map((m) => m[1]);
    expect(returnedTools).not.toContain("world_apply");
    expect(returnedTools).not.toContain("roll");
    expect(returnedTools).not.toContain("gm_set_life");
    expect(returnedTools).not.toContain("note_set");

    const useOut = toolAnswers.find((r) => r.tool === "tool_use");
    expect(useOut?.error).toBe(true);
  }, 60_000);

  test("with records.cast: own on a played character's folder definition, cast writes succeed for that character alone and refuse targets for another character", async () => {
    let stage = 0;
    const castCalls = (_request: RecordedRequest): Reply => {
      stage += 1;
      if (stage === 1) {
        // Call 1: succeed for Wren Hale across remember, mind_set, relate, cast_update, perceive.
        return calls(
          ["remember", { memories: [{ text: "The harbor bell rang twice.", gist: "Bell rang twice.", source: { from: "prose", message: "m-1" } }] }],
          ["mind_set", { entries: [{ kind: "feeling", text: "Watchful at the lantern.", source: { from: "prose", message: "m-1" } }] }],
          ["relate", { relationships: [{ with: "Bram Coyle", text: "Trusts him on the night watch.", trust: 40, source: { from: "prose", message: "m-1" } }] }],
          ["cast_update", { operations: [{ op: "note", who: "Wren Hale", text: "Keeps a spare flint.", source: { from: "prose", message: "m-1" } }] }],
          ["perceive", { perceptions: [{ who: "Wren Hale", moment: "At the pier", reach: "part", content: "PERCEIVED-OWN The lantern flickered.", knows: ["The lantern flickered."], source: { from: "prose", message: "m-1" } }] }],
        );
      }
      if (stage === 2) {
        // Call 2: refuse writes targeting another character (Bram Coyle) or an unknown person.
        return calls(
          ["cast_update", { operations: [{ op: "note", who: "Bram Coyle", text: "Intruder note." }] }],
          ["perceive", { perceptions: [{ who: "Bram Coyle", moment: "At the pier", reach: "whole", content: "Bram saw nothing." }] }],
          ["perceive", { perceptions: [{ who: "Someone Unknown", moment: "At the pier", reach: "whole", content: "Ghost saw nothing." }] }],
        );
      }
      return { pieces: [{ text: "I watched the lantern." }] };
    };

    let authorStep = 0;
    const route: Answer = (request: RecordedRequest) => {
      if (request.tools.some((t) => t.name === "mind_set")) return castCalls(request);
      if (authorStep++ === 0) {
        return calls(
          ["delegate", { agent: "cast-player", plays: "Wren Hale", brief: "Check your mind and perceptions." }],
        );
      }
      return { pieces: [{ text: "<intent>One exchange.</intent>" }, { text: "<reply>Wren checked the lantern.</reply>" }] };
    };

    const b = await openTurnBed({
      contextWindow: 200_000,
      off: ["rules/unsourced", "rules/turn-unrecorded", "rules/perceptions-owed", "rules/perceptions-missing", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"],
      answers: Array.from({ length: 12 }, () => route),
    });
    beds.push(b);
    await b.app.writes.run((db) => {
      const wren = addCharacter(db, USER, CHAT, "Wren Hale", 1);
      pinCasting(db, USER, wren.id, "principal", { chat: CHAT, now: 1 });
      const bram = addCharacter(db, USER, CHAT, "Bram Coyle", 2);
      pinCasting(db, USER, bram.id, "principal", { chat: CHAT, now: 2 });
    });

    await writeFolderDef(b.app.paths.files, "cast-player", {
      "agent.yml": 'description: "Played person."\ntier: "cast"\nlane: "roleplay"\nstanding: true\nenabled: true\n',
      "config.yml": 'model: "default"\n',
      "tools.yml": 'tools:\n  remember: "held"\n  mind_set: "held"\n  relate: "held"\n  cast_update: "held"\n  perceive: "held"\n  self_read: "held"\n  recall: "held"\n  "*": "off"\n',
      "permissions.yml":
        'speak:\n  "*": "yes"\nstart:\n  "*": "yes"\nwindows:\n  outline: "read"\n  reply: "lent"\n  "*": "write"\nreply:\n  mend: "no"\n  release: "no"\nsessions:\n  read: "no"\n  pause: "no"\n  stop: "no"\n  tidy: "no"\nrecords:\n  world: "no"\n  story: "no"\n  cast: "own"\ndraw: "no"\n',
      "system-prompt.md": "You play your own character.\n",
    });

    b.host.send(CHAT, "I look toward the pier.");
    const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(out.error).toBeNull();
    await settledTurn(b, out.generationId!);

    const castRequests = b.model.requests.filter((r) => r.tools.some((t) => t.name === "mind_set"));
    expect(castRequests.length).toBeGreaterThanOrEqual(3);

    const ownResults = results(castRequests[1]);
    expect(ownResults.map((r) => [r.tool, r.error])).toEqual([
      ["remember", false],
      ["mind_set", false],
      ["relate", false],
      ["cast_update", false],
      ["perceive", false],
    ]);

    const otherResults = results(castRequests[2]);
    expect(otherResults.map((r) => [r.tool, r.error])).toEqual([
      ["cast_update", true],
      ["perceive", true],
      ["perceive", true],
    ]);

    // Verify stored cast record: Wren has all 5 own writes, Bram has none, no fresh character was made.
    const store = b.turns.store.user(USER);
    const chats = chatLine(store, CHAT);
    const record = CastRecord.read(b.turns.store, USER, castAt(store, CHAT, null));
    const wren = findCharacter(b.turns.store.db, USER, chats, "Wren Hale")!;
    const bram = findCharacter(b.turns.store.db, USER, chats, "Bram Coyle")!;
    expect(findCharacter(b.turns.store.db, USER, chats, "Someone Unknown")).toBeNull();

    expect(record.of(wren.id, "memory")).toHaveLength(1);
    expect(record.of(wren.id, "mind")).toHaveLength(1);
    expect(record.of(wren.id, "relationship")).toHaveLength(1);
    expect(record.of(wren.id, "note")).toHaveLength(1);
    expect(record.of(wren.id, "perception").map((p) => p.fields.content)).toEqual(["PERCEIVED-OWN The lantern flickered."]);

    for (const part of ["memory", "mind", "relationship", "note", "perception", "knowledge"] as const) {
      expect(record.of(bram.id, part)).toHaveLength(0);
    }

    // Also verify all 5 cast write tools directly with `right: "own"` refuse targeting another character (`Bram Coyle`).
    const hostCastTools = await b.turns.env.tools.all({ user: USER, chat: CHAT, session: "turn-session" });
    const ownCtx = (toolName: string) => ({
      scope: { user: USER, chat: CHAT, session: "turn-session" },
      agent: { id: "cast-player-1", definition: "cast-player", plays: wren.id },
      run: "run-own",
      callId: `call-${toolName}`,
      signal: new AbortController().signal,
      right: "own",
      onUpdate: () => undefined,
    });
    const callOwn = (name: string, args: JsonObject) => hostCastTools.find((t) => t.name === name)!.run(args, ownCtx(name));
    expect((await callOwn("remember", { who: "Bram Coyle", memories: [{ text: "Intruder.", gist: "Intruder." }] })).error).toBe(true);
    expect((await callOwn("mind_set", { who: "Bram Coyle", entries: [{ kind: "plan", text: "Intruder." }] })).error).toBe(true);
    expect((await callOwn("relate", { who: "Bram Coyle", relationships: [{ with: "Wren Hale", text: "Intruder." }] })).error).toBe(true);
    expect((await callOwn("cast_update", { operations: [{ op: "note", who: "Bram Coyle", text: "Intruder." }] })).error).toBe(true);
    expect((await callOwn("perceive", { perceptions: [{ who: "Bram Coyle", moment: "At the pier", reach: "whole", content: "Intruder." }] })).error).toBe(true);
    // Bram's record remains untouched after direct calls.
    const afterRecord = CastRecord.read(b.turns.store, USER, castAt(store, CHAT, null));
    for (const part of ["memory", "mind", "relationship", "note", "perception", "knowledge"] as const) {
      expect(afterRecord.of(bram.id, part)).toHaveLength(0);
    }
  }, 60_000);

  test("with records.cast: perceive on a folder definition, perceive succeeds while cast_update is refused", async () => {
    const b = await openTurnBed({
      contextWindow: 200_000,
      global: "turn:\n  lead: referee\n",
      off: ["rules/unsourced", "rules/turn-unrecorded"],
      answers: [
        calls(
          ["perceive", { perceptions: [{ who: "Wren Hale", moment: "At the bell", reach: "whole", content: "The bell rang.", source: { from: "author" } }] }],
          ["cast_update", { operations: [{ op: "note", who: "Wren Hale", text: "Should be refused.", source: { from: "author" } }] }],
        ),
        replying("The bell rang once."),
      ],
    });
    beds.push(b);

    await writeFolderDef(b.app.paths.files, "referee", {
      "agent.yml": 'description: "Table referee."\ntier: "head"\nlane: "roleplay"\nstanding: false\nenabled: true\n',
      "config.yml": 'model: "default"\n',
      "tools.yml": 'tools:\n  perceive: "held"\n  cast_update: "held"\n  "*": "off"\n',
      "permissions.yml":
        'speak:\n  "*": "yes"\nstart:\n  "*": "yes"\nwindows:\n  "*": "write"\nreply:\n  mend: "yes"\n  release: "yes"\nsessions:\n  read: "no"\n  pause: "no"\n  stop: "no"\n  tidy: "no"\nrecords:\n  world: "yes"\n  story: "no"\n  cast: "perceive"\ndraw: "no"\n',
      "system-prompt.md": "You referee the table.\n",
    });

    b.host.send(CHAT, "The bell rings.");
    const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(out.error).toBeNull();
    await settledTurn(b, out.generationId!);

    const callOut = results(b.model.requests[1]);
    expect(callOut.map((r) => [r.tool, r.error])).toEqual([
      ["perceive", false],
      ["cast_update", true],
    ]);

    // Every non-perceive cast write tool refuses when `ToolCtx.right === "perceive"`.
    const hostCastTools = await b.turns.env.tools.all({ user: USER, chat: CHAT, session: "turn-session" });
    const perceiveCtx = (name: string) => ({
      scope: { user: USER, chat: CHAT, session: "turn-session" },
      agent: { id: "referee-1", definition: "referee" },
      run: "run-referee",
      callId: `call-${name}`,
      signal: new AbortController().signal,
      right: "perceive",
      onUpdate: () => undefined,
    });
    const perceiveCases: readonly [string, JsonObject][] = [
      ["cast_update", { operations: [{ op: "note", who: "Wren Hale", text: "Blocked." }] }],
      ["remember", { memories: [{ text: "Blocked.", gist: "Blocked." }] }],
      ["reflect", { from: ["m-1"], text: "Blocked.", gist: "Blocked." }],
      ["dream", {}],
      ["mind_set", { entries: [{ kind: "feeling", text: "Blocked." }] }],
      ["relate", { relationships: [{ with: "Bram Coyle", text: "Blocked." }] }],
    ];
    for (const [name, args] of perceiveCases) {
      const res = await hostCastTools.find((t) => t.name === name)!.run(args, perceiveCtx(name));
      expect({ name, error: res.error }).toEqual({ name, error: true });
    }
  }, 60_000);

  test("a legacy whole-file definition from an earlier build still holds and calls its writing tools unchanged", async () => {
    const LEGACY_GM = `---
name: legacy-gm
description: Legacy whole-file GM.
model: default
tools: [world_query, world_apply, roll, story_record, cast_update, tool_search, tool_use]
---
You run the world as before.
`;
    const b = await openTurnBed({
      contextWindow: 200_000,
      global: "turn:\n  lead: legacy-gm\n",
      off: ["rules/unsourced", "rules/turn-unrecorded"],
      answers: [
        calls(
          ["world_apply", { operations: [{ op: "place", kind: "place", name: "Gull Pier", source: { from: "author" } }] }],
          ["story_record", { operations: [{ op: "beat", text: "The boat arrives at Gull Pier.", who: [] }] }],
          ["cast_update", { operations: [{ op: "cast", who: "Wren Hale", as: "principal", line: "Lightkeeper.", source: { from: "author" } }] }],
          ["tool_use", { name: "note_set", args: { at: "Gull Pier", text: "Low tide at the pilings." } }],
        ),
        replying("The boat ties up at Gull Pier."),
      ],
    });
    beds.push(b);
    await playsWorld(b, inventedWorld());

    await mkdir(join(b.app.paths.files, ".agents"), { recursive: true });
    await writeFile(join(b.app.paths.files, ".agents", "legacy-gm.md"), LEGACY_GM, "utf8");
    await acceptWholeFiles(b);

    b.host.send(CHAT, "The boat nears the pier.");
    const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(out.error).toBeNull();
    await settledTurn(b, out.generationId!);

    const declared = b.model.requests[0]?.tools.map((t) => t.name) ?? [];
    for (const name of ["world_query", "world_apply", "roll", "story_record", "cast_update"]) {
      expect(declared).toContain(name);
    }

    const callOut = results(b.model.requests[1]);
    expect(callOut.map((r) => [r.tool, r.error])).toEqual([
      ["world_apply", false],
      ["story_record", false],
      ["cast_update", false],
      ["tool_use", false],
    ]);

    const store = b.turns.store.user(USER);
    const state = store.headState(CHAT).state;
    expect(state.notes["place:gull_pier"]?.text).toBe("Low tide at the pilings.");
    const story = StoryRecord.read(b.turns.store, USER, storyAt(store, CHAT, null));
    expect(story.of("beat").some((beat) => beat.fields.text === "The boat arrives at Gull Pier.")).toBe(true);
    const cast = CastRecord.read(b.turns.store, USER, castAt(store, CHAT, null));
    expect(findCharacter(b.turns.store.db, USER, chatLine(store, CHAT), "Wren Hale")).not.toBeNull();
    expect(cast.of(findCharacter(b.turns.store.db, USER, chatLine(store, CHAT), "Wren Hale")!.id, "casting")).toHaveLength(1);
  }, 60_000);
});
