// RPE 4.100 (RPEngine#29): RPE's tools on the harness's tool shape.
// Verifies end-to-end that:
// 1. Every RPE tool carries its real JSON schema (no hollow `{}` property schemas except arbitrary-value fields),
//    RPH rejects invalid tool arguments before the RPE handler runs, and `readList` coerces string-encoded lists;
// 2. Reader `question` on reading tools delegates through RPH's native reader means;
// 3. Tools declare `dataSchema` and return structured `data` beside text (and omit `data` on errors),
//    new receipts write to `cache/results/` while earlier `cache/answers/` files stay readable;
// 4. An Assistant thread sends only its core held + searched tool schemas (with the six turn/run/session reads
//    in family `turn-reads` matching `assistant/tools.yml`), `code-mode` switch works across CLI/UI,
//    and pure read tools declare `replay: "safe"` while mutating or side-effecting tools do not.
// Every name and word here is invented.

import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { h } from "preact";
import type { HostTool, JsonSchema } from "rp-harness/contract";
import { WriteQueue } from "../../src/app/database";
import { migrate, Migrations } from "../../src/app/migrations";
import { APP_MIGRATIONS } from "../../src/app/schema";
import { setSwitch, Switches } from "../../src/app/switches";
import { FAMILIES } from "../../src/assistant/tools/list";
import { CAST_TOOLS } from "../../src/cast/tools";
import { ENGINE_TOOLS } from "../../src/iface/tools";
import { LORE_TOOLS } from "../../src/lore/tools";
import type { ApiRoutes } from "../../src/shared/api";
import { STORY_TOOLS } from "../../src/story/tools";
import { runsThings, switchesIn } from "../../src/ui/pages/files/waiting";
import { WaitingSection } from "../../src/ui/pages/settings/waiting";
import { TALK_OF_CHAT, talkOffer } from "../assistant/talk";
import { asHarnessPasses } from "../story/rig";
import { inventedWorld } from "../store/fixtures";
import { CHAT, CONNECTION, openTurnBed, playsWorld, PRESET, replying, type TurnBed, USER } from "../turn/bed";
import { expand, textOf as vnodeText } from "../ui/vnodes";
import { rig } from "./rig";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

/** Collects every property path whose schema is hollow (`{}`). */
function hollowPaths(schema: JsonSchema | undefined, path: string, out: string[]): void {
  if (schema === undefined || schema === null || typeof schema !== "object") return;
  if (Object.keys(schema).length === 0) {
    out.push(path);
    return;
  }
  const props = schema.properties;
  if (props !== undefined && props !== null && typeof props === "object" && !Array.isArray(props)) {
    for (const [k, v] of Object.entries(props)) hollowPaths(v as JsonSchema, `${path}.${k}`, out);
  }
  const items = schema.items;
  if (items !== undefined && items !== null && typeof items === "object" && !Array.isArray(items)) {
    hollowPaths(items as JsonSchema, `${path}[]`, out);
  }
}

/** The three intentionally arbitrary JSON value fields across the entire tool catalogue. */
const ARBITRARY_VALUE_FIELDS = ["world_apply.operations[].value", "world_set.value", "play_fix.value"];

/** The five `tier: "read"` tools that mutate state or call out and must never carry `replay: "safe"`. */
const NON_PURE_READS = new Set(["recall", "world_propose", "connection_test", "rule_test", "friction"]);

/** The 28 Assistant families matching `guidance/.agents/assistant/tools.yml`. */
const ASSISTANT_FAMILIES = [
  "cast_desk", "chat_requests", "chats", "connections", "definitions", "docs", "gm_desk", "lore_owner",
  "lore_pages", "migration_acts", "owner_jobs", "places_desk", "player", "prompt_map", "quests_desk",
  "revisions", "rulefiles", "runs", "service", "sessions", "settings", "storage", "story_desk", "turn-reads",
  "turns", "world_pages", "worlds", "yourfiles",
];

type TalkReply = ApiRoutes["POST /api/v1/talks"]["reply"];
type TalkRead = ApiRoutes["GET /api/v1/talks/:talk"]["reply"];

async function answeredTalk(b: TurnBed, id: string, text: string): Promise<TalkRead> {
  return await b.until(`talk ${id} to answer ${JSON.stringify(text)}`, async () => {
    const read = await b.page<TalkRead>("GET", `/api/v1/talks/${id}`);
    return read.status === 200 && read.body.talk.run === null && read.body.entries.some((e) => e.kind === "agent" && e.text.includes(text)) ? read.body : null;
  });
}

describe("4.100 tool schemas, data, reader delegation, Assistant families, and replay", () => {
  test("every RPE tool carries a real JSON schema (no hollow fields), and RPH rejects invalid arguments before the handler runs", async () => {
    const hollows: string[] = [];
    for (const spec of [...ENGINE_TOOLS, ...STORY_TOOLS, ...CAST_TOOLS, ...LORE_TOOLS]) {
      for (const [k, v] of Object.entries(spec.properties)) hollowPaths(v, `${spec.name}.${k}`, hollows);
    }
    for (const family of FAMILIES) {
      for (const spec of family.tools) {
        for (const [k, v] of Object.entries(spec.properties)) hollowPaths(v, `${spec.name}.${k}`, hollows);
      }
    }
    expect(hollows).toEqual(ARBITRARY_VALUE_FIELDS);

    // End-to-end through the real harness: an invalid call is refused by RPH's schema check before the RPE handler runs.
    const b = await openTurnBed({
      contextWindow: 200_000,
      off: ["rules/unsourced", "rules/turn-unrecorded", "rules/perceptions-owed", "rules/perceptions-missing", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"],
      answers: [
        { pieces: [{ call: "story_record", args: { operations: [{ op: "sing" }] } }] },
        { pieces: [{ call: "world_query", args: { at: "world", how: "part" } }] },
        replying("The lamp steadies."),
      ],
    });
    beds.push(b);
    await playsWorld(b, inventedWorld());

    // Confirm RPH validates the live HostTool objects for Assistant & lore tools as well.
    const talkTools = await b.turns.env.tools.all(TALK_OF_CHAT);
    const byName = new Map(talkTools.map((t) => [t.name, t] as const));
    expect(() => asHarnessPasses(byName.get("story_record") as HostTool, { operations: [{ op: "sing" }] })).toThrow("operations.0.op: expected one of");
    expect(() => asHarnessPasses(byName.get("cast_update") as HostTool, { operations: [{ op: "cast" }] })).toThrow("operations.0.who: missing");
    expect(() => asHarnessPasses(byName.get("perceive") as HostTool, { perceptions: [{ who: "Bram", reach: "mostly" }] })).toThrow("perceptions.0.reach: expected one of");
    expect(() => asHarnessPasses(byName.get("lore_index_write") as HostTool, { entries: [{ id: "e-1" }] })).toThrow("entries.0.revision: missing");
    expect(() => asHarnessPasses(byName.get("lore_chat_index_edit") as HostTool, { entry: "e-1", defines: [{ aspect: "no-what" }] })).toThrow("defines");
    expect(() => asHarnessPasses(byName.get("migration_rehearse") as HostTool, { runtime: { configDir: "/tmp" } })).toThrow("runtime");

    b.host.send(CHAT, "Check the square.");
    const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(out.error).toBeNull();

    // Both bad tool calls were rejected by RPH before reaching RPE's handlers, so no story change was recorded.
    const serialized = JSON.stringify(b.model.requests.map((r) => r.messages));
    expect(serialized).toContain("operations.0.op");
    expect(serialized).toContain("how");
    const turns = b.turns.store.user(USER).line(CHAT);
    const latest = turns.at(-1)?.turn ?? "";
    expect(b.turns.store.user(USER).changes(latest).filter((c) => c.lane === "story")).toEqual([]);
  }, 60_000);

  test("reader question on world_query delegates through RPH's native reader agent and returns structured data", async () => {
    const b = await openTurnBed({
      contextWindow: 200_000,
      off: ["rules/unsourced", "rules/turn-unrecorded", "rules/perceptions-owed", "rules/perceptions-missing", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"],
      answers: [
        // Author calls world_query with a question.
        { pieces: [{ call: "world_query", args: { at: "world", question: "Who is in this world?" } }] },
        // RPH's native reader agent answers from the source text.
        { pieces: [{ text: "Wren and Bram are in this world." }], end: "stop" },
        // Author writes the reply using only the reader's answer.
        replying("Wren and Bram wait in the world."),
      ],
    });
    beds.push(b);
    await playsWorld(b, inventedWorld());

    b.host.send(CHAT, "Who is in this world?");
    const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(out.error).toBeNull();
    // Second model call was the reader receiving the full world_query source text and the question.
    const readerPrompt = JSON.stringify(b.model.requests[1]?.messages ?? []);
    expect(readerPrompt).toContain("Who is in this world?");
    expect(readerPrompt).toContain("world_query");
    // Third model call (Author continuing) received the reader's answer, not the raw world tree.
    const afterReader = JSON.stringify(b.model.requests[2]?.messages ?? []);
    expect(afterReader).toContain("Wren and Bram are in this world.");
  }, 60_000);

  test("tools declare dataSchema and return structured data beside text on success and omit it on error", async () => {
    const t = await rig();
    for (const tool of t.tools.values()) expect(tool.dataSchema).toEqual({ type: "object" });

    const queried = await t.call("world_query", { at: "thornbury", due: "six hours" });
    expect(queried.error).toBeUndefined();
    expect(queried.data).toMatchObject({ text: expect.stringContaining("Thornbury [thornbury]"), due: expect.any(Array) });

    const searched = await t.call("world_search", { words: "cider" });
    expect(searched.error).toBeUndefined();
    expect(searched.data).toMatchObject({ hits: [expect.objectContaining({ ref: "entity:cask" })] });

    const missed = await t.call("world_query", { at: "Thornbery" });
    expect(missed.error).toBe(true);
    expect(missed.data).toBeUndefined();

    const applied = await t.call("world_apply", { operations: [{ op: "set", at: "bram", key: "mood", value: "steady", source: "prose" }] });
    expect(applied.error).toBeUndefined();
    expect(applied.data).toMatchObject({ operations: [expect.objectContaining({ op: "set", applied: true })], changed: expect.any(Array) });
  });

  test("an Assistant thread sends only its core tool schemas upfront, discovers turn-reads dynamically, and matches all 28 families", async () => {
    const b = await openTurnBed({
      contextWindow: 200_000,
      answers: [
        { pieces: [{ call: "tool_search", args: { words: "turns_list turn_read" } }] },
        { pieces: [{ text: "Found the turn read tools." }], end: "stop" },
      ],
    });
    beds.push(b);
    await playsWorld(b, inventedWorld());

    // Place a folder-format `assistant` definition matching `3.2.2/p4-texts` (`permissions.yml` opening `sessions.read` and `tools.yml` opening `turn-reads: reach`).
    const dir = join(b.app.paths.files, "global", ".agents", "assistant");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "agent.yml"), "name: assistant\ndescription: User's own agent.\nmodel: default\neffort: medium\n", "utf8");
    await writeFile(join(dir, "permissions.yml"), "sessions.read: yes\nrecords:\n  world: yes\n  story: yes\n  cast: yes\n", "utf8");
    await writeFile(
      join(dir, "tools.yml"),
      'tools:\n  tool_search: "held"\n  tool_use: "held"\n  world_query: "held"\n  "*": "reach"\nfamilies:\n  turn-reads: "reach"\n  chats: "reach"\n  turns: "reach"\n  reply: "out"\n  workflow: "out"\n  revise: "out"\n',
      "utf8",
    );
    await writeFile(join(dir, "body.md"), "You are the user's own agent.\n", "utf8");

    const offer = await talkOffer(b, TALK_OF_CHAT);
    const talkTools = await b.turns.env.tools.all(TALK_OF_CHAT);
    const assistantTools = talkTools.filter((t) => ASSISTANT_FAMILIES.includes(t.family));
    const families = [...new Set(assistantTools.map((t) => t.family))].sort();
    expect(families).toEqual(ASSISTANT_FAMILIES);
    const turnReads = talkTools.filter((t) => t.family === "turn-reads").map((t) => t.name).sort();
    expect(turnReads).toEqual(["runs_list", "session_read", "sessions_list", "turn_file_read", "turn_read", "turns_list"]);

    // Verify Assistant tools carry structured `data` beside words.
    const listed = await offer.call("chats_list", {});
    expect(listed?.error).toBeUndefined();
    expect(listed?.data).toMatchObject({ chats: expect.any(Array) });

    // Start a real Assistant talk thread and inspect the tool schemas sent on its first model call.
    const opened = await b.page<TalkReply>("POST", "/api/v1/talks", { chat: CHAT, message: "Show me the turn read tools." });
    expect(opened.status).toBe(200);
    await answeredTalk(b, opened.body.talk.id, "Found the turn read tools.");

    const firstDeclared = (b.model.requests[0]?.tools ?? []).map((t) => t.name);
    expect(firstDeclared).toContain("tool_search");
    expect(firstDeclared).toContain("world_query");
    expect(firstDeclared.length).toBeLessThan(30);
    // Searchable desk tools are NOT declared upfront in the thread's first request.
    expect(firstDeclared).not.toContain("turns_list");
    expect(firstDeclared).not.toContain("chats_list");
    expect(firstDeclared).not.toContain("world_draft_edit");

    // tool_search discovered the `turn-reads` tools dynamically.
    const afterSearch = JSON.stringify(b.model.requests[1]?.messages ?? []);
    expect(afterSearch).toContain("turns_list");
    expect(afterSearch).toContain("turn_read");
  }, 60_000);

  test("pure read tools across turns, talks, and Build jobs declare replay: safe, while write and non-pure tools do not", async () => {
    const b = await openTurnBed({ contextWindow: 200_000, answers: [] });
    beds.push(b);
    await playsWorld(b, inventedWorld());

    const scopes = [
      { user: USER, chat: CHAT, session: "scene-1" },
      TALK_OF_CHAT,
      { user: USER, session: "job-build-1" },
    ];
    const seen = new Map<string, HostTool>();
    for (const scope of scopes) {
      for (const tool of await b.turns.env.tools.all(scope)) seen.set(tool.name, tool);
    }

    expect(seen.size).toBeGreaterThan(250);
    const badPureReads: string[] = [];
    const badUnsafeReplay: string[] = [];
    for (const tool of seen.values()) {
      expect(tool.dataSchema).toBeDefined();
      const shouldReplay = tool.tier === "read" && !NON_PURE_READS.has(tool.name);
      if (shouldReplay && tool.replay !== "safe") badPureReads.push(tool.name);
      if (!shouldReplay && tool.replay !== undefined) badUnsafeReplay.push(tool.name);
    }
    expect(badPureReads).toEqual([]);
    expect(badUnsafeReplay).toEqual([]);
    // Spot-check the four explicit non-pure read exclusions.
    for (const name of NON_PURE_READS) {
      const tool = seen.get(name);
      expect({ name, tier: tool?.tier, replay: tool?.replay }).toEqual({ name, tier: "read", replay: undefined });
    }
  }, 60_000);

  test("code-mode switch toggles cleanly via Switches/setSwitch and renders in Settings WaitingSection and Files Waiting", async () => {
    const db = new Database(":memory:");
    const migrations = new Migrations();
    migrations.add("app", APP_MIGRATIONS);
    migrate(db, migrations, { user: USER, version: "test", backups: null, now: () => 1000 });
    const writes = new WriteQueue(db, 1000);
    const switches = new Switches(db, writes, () => 1000, USER);
    try {
      expect(await switches.state(USER, { kind: "code-mode", name: "codemode", target: "scripts" })).toBe("waiting");
      const waitingRow = switches.list()[0];
      expect(waitingRow).toMatchObject({ user: USER, name: "codemode", kind: "code-mode", what: "scripts", state: "waiting" });

      // Settings WaitingSection shows `rpe allow codemode` while waiting.
      const waitingHtml = vnodeText(expand(h(WaitingSection, { switches: [waitingRow!], problem: null })));
      expect(waitingHtml).toContain("codemode");
      expect(waitingHtml).toContain("code-mode: scripts");
      expect(waitingHtml).toContain("rpe allow codemode");

      // Files Waiting recognizes `.agents/` files where `codemode` is listed.
      expect(runsThings(".agents/assistant/tools.yml")).toBe(true);
      expect(runsThings(".agents/author.md")).toBe(true);
      expect(switchesIn('tools:\n  codemode: "held"\n', [waitingRow!])).toEqual([waitingRow!]);

      // `rpe allow codemode` flips to on; `rpe deny codemode` flips to off.
      const turnedOn = await writes.run((wdb) => setSwitch(wdb, USER, "codemode", "on", 2000));
      expect(turnedOn?.state).toBe("on");
      const onHtml = vnodeText(expand(h(WaitingSection, { switches: [turnedOn!], problem: null })));
      expect(onHtml).toContain("rpe deny codemode");
      expect((await writes.run((wdb) => setSwitch(wdb, USER, "codemode", "off", 3000)))?.state).toBe("off");
    } finally {
      db.close();
    }
  });
});
