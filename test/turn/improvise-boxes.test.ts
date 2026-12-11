// Task 4.67 (`4.01.md` §7.1, `4.01-means.md` §3.9, `4.01-tasks.md` §4.2, §4.67, §5.1, §5.2):
// verifies:
//   1. All six `improvise.<kind>` settings with exact §4.2 defaults, choices, names, descriptions,
//      grouping, and chat-over-global precedence.
//   2. Operation classification (`things`, `past`, `lore`, `commitments`, null) and answer flags:
//      `raised` -> "The player has what is improvised of this kind raised: say it to the Co-writer in a line."
//      `asked`  -> "The player is asked whether it stands; it stands meanwhile."
//   3. Non-blocking `asked` chat chip with exact §5.1 wording ("{who} made this up: {what}.",
//      "Near it: {near}.", Accept / Mend / Strike, "Play goes on meanwhile. It stands as improvised until you answer.")
//      while play goes on immediately and `unanswered(user, chat)` tracks open items.
//   4. Fact `improvise.set` with `.boxes`, returning 0 at defaults and 1 row for 1 changed box,
//      rendering cleanly against the exact `p4-texts` `improvising-bounds.md` template.
//   5. Turn page "Improvised" section (§5.2) and Accept / Mend / Strike HTTP routes + state mutations
//      across world entities, places, facts, story items, and cast items (with Strike taking them away!).

import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { h } from "preact";
import type { AgentRef, FilesPort, HostTool, JsonObject, Scope, ToolCtx } from "rp-harness/contract";
import { WriteQueue } from "../../src/app/database";
import { groupOf } from "../../src/app/setting-list";
import { CAST_STORE_AREA } from "../../src/cast/fold";
import { castAt } from "../../src/cast/path";
import { CastRecord } from "../../src/cast/record";
import { CAST_MIGRATIONS } from "../../src/cast/schema";
import { castTools } from "../../src/cast/index";
import { playedWorld } from "../../src/engine/places-in-play";
import { isGone } from "../../src/engine/scope";
import {
  classifyCastOp,
  classifyStoryOp,
  classifyWorldOp,
  engineTools,
  shippedTexts,
  stateScan,
  Template,
} from "../../src/iface/index";
import { PLACE_STORE_AREA } from "../../src/places/fold";
import { chipsOf } from "../../src/play/panel-reads";
import { QUEST_STORE_AREA } from "../../src/quests";
import { hashJson } from "../../src/shared/hash";
import { IMPROVISE_DEFAULTS, improviseSetRows, type ImproviseBoxes } from "../../src/shared/improvise";
import { IMPROVISED_CHIP } from "../../src/shared/state-view";
import { standing } from "../../src/store/facts";
import { migrateStore } from "../../src/store/schema";
import { openStore } from "../../src/store/store";
import { STORY_STORE_AREA, storyTools } from "../../src/story/index";
import { storyAt } from "../../src/story/path";
import { StoryRecord } from "../../src/story/record";
import { FactsRegistry, HARNESS_MIGRATIONS, ImprovisedStore, turnFacts, TURN_SETTINGS, turnSettings } from "../../src/turn";
import { LedgerTurnView } from "../../src/ui/pages/turns";
import { expand, textOf } from "../ui/vnodes";
import { CHAT as BED_CHAT, CONNECTION, openTurnBed, PRESET, settledTurn, type TurnBed, USER as BED_USER } from "./bed";
import { CHAT, PORTS, registry, USER, world } from "../iface/rig";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const NO_LOG = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

function memoryFiles(levels: { level: string; yaml: string }[]): FilesPort {
  const byPath = new Map(levels.map((l) => [`/${l.level}/RPE.yml`, l.yaml]));
  return {
    layers: async () => levels.map((l) => ({ level: l.level, mount: `/${l.level}/`, config: "RPE.yml" })),
    read: async (_scope: Scope, path: string) => {
      const text = byPath.get(path);
      return text === undefined ? { status: "missing" } : { status: "read", text };
    },
  } as unknown as FilesPort;
}

describe("1. The six improvise.<kind> settings (§4.2)", () => {
  const EXPECTED = [
    {
      key: "improvise.detail",
      default: "free",
      choices: ["free", "marked", "asked"],
      name: "Improvising: passing detail",
      about:
        "What has no name and nobody comes back to: the light, a gesture, a stranger passing. free: it is told, and nothing is recorded. marked: it is recorded as improvised, with who made it, and listed on the turn's page. asked: it is put to you before it stands. A place is never passing detail.",
    },
    {
      key: "improvise.things",
      default: "marked",
      choices: ["marked", "raised", "asked"],
      name: "Improvising: people, places and things",
      about:
        "A person, a place or a way, a thing or a price that the lore, the story's record and the world do not hold. The look at all three comes first, whatever this is set to. marked: it is made, recorded as improvised with who made it, in force until you strike it, and listed on the turn's page. raised: marked, and said to the Co-writer, which weighs it before the reply goes out. asked: it is put to you under the reply; play goes on, and it stands as improvised and awaiting your word until you answer.",
    },
    {
      key: "improvise.past",
      default: "marked",
      choices: ["marked", "raised", "asked"],
      name: "Improvising: a person's own past",
      about:
        "What a person says of their own past that their record does not hold. marked: it is kept as theirs and recorded as improvised, and whoever leads the table raises it to the Co-writer where it is not small. raised: every such thing is raised. asked: it is put to you before it stands.",
    },
    {
      key: "improvise.lore",
      default: "raised",
      choices: ["marked", "raised", "asked"],
      name: "Improvising: what bears on the lore or the story's course",
      about:
        "Something made up that bears on the lore or on where the story is going. raised: it is recorded as improvised and said to the Co-writer, which weighs it before the reply goes out and brings to the Author what bears on the story's course. marked: it is recorded and listed, and nobody weighs it. asked: it is put to you before it stands.",
    },
    {
      key: "improvise.commitments",
      default: "raised",
      choices: ["marked", "raised", "asked"],
      name: "Improvising: what a person takes on for later",
      about:
        "A promise, a plan made with someone, a debt, an errand or a talk put off that reaches past the scene. raised: it is said to the Co-writer, which weighs it as a contract before the reply goes out: it stands, it is put back to the person to say now what they have to say, or it is let go. marked: it is kept as the person's plan and listed, and nobody weighs it. asked: it is put to you before it stands.",
    },
    {
      key: "improvise.facts",
      default: "plausible",
      choices: ["plausible", "looked up", "asked"],
      name: "Improvising: facts of the real world",
      about:
        "A fact of the real world, in a story set in it, that nothing has established. plausible: what is plausible is told, and recorded as a guess. looked up: it is looked up first, where a web search is set up and allowed, and recorded with where it was found. asked: it is put to you before it stands.",
    },
  ] as const;

  test("all six settings are declared with exact §4.2 keys, defaults, choices, names, descriptions, and grouping", () => {
    for (const exp of EXPECTED) {
      const def = TURN_SETTINGS.find((s) => s.key === exp.key);
      expect(def).toBeDefined();
      expect(def?.default).toBe(exp.default);
      expect(def?.takes).toEqual({ type: "oneOf", values: exp.choices });
      expect(def?.name).toBe(exp.name);
      expect(def?.about).toBe(exp.about);
      expect(groupOf(def!)).toMatchObject({ section: "Story and characters", group: "Improvising" });
    }
  });

  test("chat level value stands over user global value over shipped default", async () => {
    const files = memoryFiles([
      { level: "shipped", yaml: "" },
      { level: "global", yaml: "improvise:\n  things: raised\n  past: raised\n  facts: looked up\n" },
      { level: "chat", yaml: "improvise:\n  things: asked\n" },
    ]);
    const s = await turnSettings(files, { user: USER, chat: CHAT, session: "s-1" }, NO_LOG);
    expect(s.improvise).toEqual({
      detail: "free",
      things: "asked",
      past: "raised",
      lore: "raised",
      commitments: "raised",
      facts: "looked up",
    });
  });
});

describe("2. Operation classification, answer flags (raised / asked), non-blocking chip, and Accept / Mend / Strike", () => {
  test("classifies world, story, and cast write operations into the exact improvise kinds", () => {
    expect(classifyWorldOp("spawn", { name: "Guard" })).toBe("things");
    expect(classifyWorldOp("place", { name: "Back Alley", kind: "room" })).toBe("things");
    expect(classifyWorldOp("place", { what: "lantern", on: "table" })).toBeNull();
    expect(classifyWorldOp("stage", { name: "Dock", kind: "room" })).toBe("things");
    expect(classifyWorldOp("promise", { name: "Dock" })).toBe("things");
    expect(classifyWorldOp("world_path", { from: "a", to: "b" })).toBe("things");
    expect(classifyWorldOp("world_path", { from: "a", to: "b", remove: true })).toBeNull();
    expect(classifyWorldOp("set_price", { asset: "ale", price: 5 })).toBe("things");
    expect(classifyWorldOp("fact", { about: "world", key: "law", value: "no bells" })).toBe("lore");
    expect(classifyWorldOp("move", { who: "wren", to: "market_square" })).toBeNull();

    expect(classifyStoryOp("canon", { text: "The bridge fell." })).toBe("lore");
    expect(classifyStoryOp("overlay", { entry: "e-1", text: "Now ruined." })).toBe("lore");
    expect(classifyStoryOp("future", { text: "Storm comes." })).toBe("lore");
    expect(classifyStoryOp("arc", { who: "Wren", stands: "torn" })).toBe("lore");
    expect(classifyStoryOp("thread", { text: "Meet at dawn.", by: "Wren" })).toBe("commitments");
    expect(classifyStoryOp("thread", { text: "Open mystery." })).toBeNull();
    expect(classifyStoryOp("beat", { text: "She opened the door." })).toBeNull();

    expect(classifyCastOp("cast", { who: "Sera" }, { isNewCharacter: true })).toBe("things");
    expect(classifyCastOp("cast", { who: "Wren" }, { isNewCharacter: false })).toBeNull();
    expect(classifyCastOp("history", { who: "Wren", text: "Grew up on the coast." })).toBe("past");
    expect(classifyCastOp("memory", { text: "My father's forge." })).toBe("past");
    expect(classifyCastOp("mind", { kind: "plan", text: "Pay back Bram." })).toBe("commitments");
    expect(classifyCastOp("mind", { kind: "feeling", text: "Uneasy." })).toBeNull();
  });

  async function makeRig(boxes: Partial<ImproviseBoxes> = {}) {
    const doc = world();
    const rev = hashJson(doc);
    const db = new Database(":memory:");
    migrateStore(db);
    for (const step of HARNESS_MIGRATIONS) db.exec(step.sql);
    for (const m of CAST_MIGRATIONS) {
      if ("sql" in m) db.run(m.sql);
      else m.up(db, USER);
    }
    const store = openStore({
      db,
      registry: registry(),
      worlds: (r) => (r === rev ? doc : undefined),
      areas: [STORY_STORE_AREA, QUEST_STORE_AREA, PLACE_STORE_AREA, CAST_STORE_AREA],
    });
    const writes = new WriteQueue(db, 10);
    const s = store.user(USER);
    await writes.run(() => s.createChat({ id: CHAT, world: doc.id, revision: rev }));
    const turn = await writes.run(() => s.beginTurn({ chat: CHAT, kind: "new" }));

    const liveNotifications: string[] = [];
    let tick = 1_700_000_000_000;
    const improvised = new ImprovisedStore({
      db,
      store,
      writes,
      clock: {
        now: () => ++tick,
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
      },
      changed: (chat) => liveNotifications.push(chat),
    });

    const activeBoxes: ImproviseBoxes = { ...IMPROVISE_DEFAULTS, ...boxes };
    const improvisePort = {
      boxes: activeBoxes,
      record: (item: Parameters<ImprovisedStore["record"]>[0]) => improvised.record(item),
    };

    const files = shippedTexts();
    const eng = await engineTools({ store: s, env: store.env, writes, files, search: stateScan, improvise: improvisePort, ...PORTS });
    const sty = await storyTools({ store, writes, files, overlay: () => null, improvise: improvisePort });
    const cst = await castTools({ store, writes, files, sources: async () => null, improvise: improvisePort });
    const tools = new Map<string, HostTool>([...eng, ...sty, ...cst].map((t) => [t.name, t]));

    const callTool = async (name: string, args: JsonObject, agent: AgentRef = { id: "gm-1", definition: "gm" }) => {
      const tool = tools.get(name);
      if (tool === undefined) throw new Error(`missing tool ${name}`);
      const ctx: ToolCtx = {
        scope: { user: USER, chat: CHAT, session: "s-1", turn: turn.id },
        agent,
        run: "run-1",
        callId: `call-${Math.random()}`,
        signal: new AbortController().signal,
        onUpdate: () => undefined,
      };
      return await tool.run(args, ctx);
    };

    return { db, store, s, writes, turnId: turn.id, improvised, liveNotifications, callTool };
  }

  test("with improvise.things at raised, improvised spawn answer tells agent to say it to the Co-writer", async () => {
    const r = await makeRig({ things: "raised" });
    const res = await r.callTool("world_apply", {
      operations: [{ op: "spawn", name: "Bell Peddler", kind: "person", at: "market_square", source: "improvised" }],
    });
    const text = res.content.map((c) => ("text" in c ? c.text : "")).join("\n");
    expect(text).toContain("The player has what is improvised of this kind raised: say it to the Co-writer in a line.");
    expect(text).not.toContain("The player is asked whether it stands; it stands meanwhile.");
    expect(r.improvised.unanswered(USER, CHAT)).toEqual([]);
  });

  test("with improvise.things at asked, improvised spawn answers immediately, puts non-blocking §5.1 chip, and lets play go on", async () => {
    const r = await makeRig({ things: "asked" });
    const res = await r.callTool("world_apply", {
      operations: [{ op: "spawn", name: "Tam", kind: "person", at: "market_square", source: "improvised" }],
    });
    // Non-blocking: tool returns immediately with the asked sentence and entity already stands in state.
    const text = res.content.map((c) => ("text" in c ? c.text : "")).join("\n");
    expect(text).toContain("The player is asked whether it stands; it stands meanwhile.");
    expect(r.liveNotifications).toContain(CHAT);

    const open = r.improvised.unanswered(USER, CHAT);
    expect(open).toHaveLength(1);
    expect(open[0]?.box).toBe("asked");
    expect(open[0]?.who).toBe("The GM");
    expect(open[0]?.what).toBe("Tam");
    expect(open[0]?.near).toContain("Tam");

    // Chat chip projection via `chipsOf` matches §5.1 verbatim.
    const chips = chipsOf(r.db, r.s, USER, CHAT);
    const impChip = chips.find((c) => c.kind === "improvised_ask");
    expect(impChip).toBeDefined();
    expect(impChip?.id).toBe(`${IMPROVISED_CHIP}${r.turnId}:${open[0]!.id}`);
    expect(impChip?.label).toBe("The GM made this up: Tam.");
    expect(impChip?.detail).toContain("Near it:");
    expect(impChip?.actions.map((a) => a.label)).toEqual(["Accept", "Mend", "Strike"]);
    expect(impChip?.expires).toBe("never");
  });

  test("Accept clears improvised mark, Mend updates fields, and Strike takes improvised entity, place, fact, story item, and cast item away", async () => {
    const r = await makeRig({ things: "asked", lore: "asked", commitments: "asked", past: "asked" });

    // 1. Spawn an improvised person -> Accept
    await r.callTool("world_apply", {
      operations: [{ op: "spawn", name: "Harbor Watchman", kind: "person", at: "market_square", source: "improvised" }],
    });
    // 2. Spawn an improvised thing -> Mend
    await r.callTool("world_apply", {
      operations: [{ op: "spawn", name: "Cracked Spyglass", at: "market_square", source: "improvised" }],
    });
    // 3. Spawn an improvised person -> Strike
    await r.callTool("world_apply", {
      operations: [{ op: "spawn", name: "Phantom Peddler", kind: "person", at: "market_square", source: "improvised" }],
    });
    // 4. Make an improvised place -> Strike
    await r.callTool("world_apply", {
      operations: [{ op: "place", name: "Smuggler Alcove", kind: "room", at: "market_square", source: "improvised" }],
    });
    // 5. Write an improvised world fact -> Strike
    await r.callTool("world_apply", {
      operations: [{ op: "fact", about: "world", key: "harbor_toll", value: "Two copper per skiff", source: "improvised" }],
    });
    // 6. Write an improvised story canon & commitment thread -> Mend & Strike
    await r.callTool(
      "story_record",
      {
        operations: [
          { op: "canon", text: "The lighthouse burned in winter.", source: "improvised" },
          { op: "thread", text: "Meet Wren by the pier.", by: "Bram", source: "improvised" },
        ],
      },
      { id: "cw-1", definition: "co-writer" },
    );
    // 7. Write an improvised cast history -> Strike
    await r.callTool(
      "cast_update",
      {
        operations: [{ op: "history", who: "Wren", text: "Once sailed to Osthaven.", source: "improvised" }],
      },
      { id: "keeper-1", definition: "keeper" },
    );

    const items = r.improvised.ofTurns(USER, [r.turnId]);
    expect(items).toHaveLength(8);
    expect(r.improvised.unanswered(USER, CHAT)).toHaveLength(8);

    // Save the turn so headState folds it cleanly (as after a reply).
    await r.writes.run(() => r.s.tieTurn(r.turnId, { message: "msg-1", hash: "h-1", date: 1000 }));

    // --- ACCEPT: Harbor Watchman ---
    const watchman = items.find((i) => i.what === "Harbor Watchman")!;
    expect(watchman.target.kind).toBe("entity");
    const watchmanId = watchman.target.kind === "entity" ? watchman.target.entity : "";
    const beforeAccept = r.s.headState(CHAT).state;
    expect(Object.values(beforeAccept.marks[`entity:${watchmanId}`] ?? {}).some((m) => m.source === "improvised")).toBe(true);

    const acceptRes = await r.improvised.act(USER, CHAT, r.turnId, watchman.id, { action: "accept" });
    expect(acceptRes).toMatchObject({ id: watchman.id, action: "accept", status: "accepted" });
    const afterAccept = r.s.headState(CHAT).state;
    expect(isGone(afterAccept.world, watchmanId)).toBe(false);
    expect(Object.values(afterAccept.marks[`entity:${watchmanId}`] ?? {}).some((m) => m.source === "improvised")).toBe(false);

    // --- MEND: Cracked Spyglass ---
    const spyglass = items.find((i) => i.what === "Cracked Spyglass")!;
    const spyglassId = spyglass.target.kind === "entity" ? spyglass.target.entity : "";
    const mendRes = await r.improvised.act(USER, CHAT, r.turnId, spyglass.id, {
      action: "mend",
      name: "Brass Spyglass",
      description: "Scratched lens, solid brass housing.",
    });
    expect(mendRes).toMatchObject({ id: spyglass.id, action: "mend", status: "mended", what: "Brass Spyglass" });
    const afterMend = r.s.headState(CHAT).state;
    expect(afterMend.world.entities[spyglassId]?.name).toBe("Brass Spyglass");
    expect(afterMend.world.entities[spyglassId]?.fields.description).toBe("Scratched lens, solid brass housing.");

    // --- STRIKE: Phantom Peddler ---
    const peddler = items.find((i) => i.what === "Phantom Peddler")!;
    const peddlerId = peddler.target.kind === "entity" ? peddler.target.entity : "";
    expect(isGone(r.s.headState(CHAT).state.world, peddlerId)).toBe(false);
    const strikePeddler = await r.improvised.act(USER, CHAT, r.turnId, peddler.id, { action: "strike" });
    expect(strikePeddler).toMatchObject({ id: peddler.id, action: "strike", status: "struck" });
    expect(isGone(r.s.headState(CHAT).state.world, peddlerId)).toBe(true);

    // --- STRIKE: Smuggler Alcove (place) ---
    const alcove = items.find((i) => i.what === "Smuggler Alcove")!;
    const alcoveId = alcove.target.kind === "place" ? alcove.target.place : "";
    const headBeforePlace = r.s.headState(CHAT).state.world;
    expect(playedWorld(r.store.env.worlds(headBeforePlace.revision)!, headBeforePlace).places[alcoveId]).toBeDefined();
    await r.improvised.act(USER, CHAT, r.turnId, alcove.id, { action: "strike" });
    const headAfterPlace = r.s.headState(CHAT).state.world;
    expect(playedWorld(r.store.env.worlds(headAfterPlace.revision)!, headAfterPlace).places[alcoveId]).toBeUndefined();

    // --- STRIKE: harbor_toll (fact) ---
    const factItem = items.find((i) => i.op === "fact")!;
    expect(standing(r.s.headState(CHAT).state, "world").some((f) => f.key === "harbor_toll")).toBe(true);
    await r.improvised.act(USER, CHAT, r.turnId, factItem.id, { action: "strike" });
    expect(standing(r.s.headState(CHAT).state, "world").some((f) => f.key === "harbor_toll")).toBe(false);

    // --- MEND & STRIKE: story canon & thread ---
    const canonItem = items.find((i) => i.op === "canon")!;
    await r.improvised.act(USER, CHAT, r.turnId, canonItem.id, { action: "mend", text: "The lighthouse burned in autumn." });
    const storyAfterMend = StoryRecord.read(r.store, USER, storyAt(r.s, CHAT, null));
    const canonId = canonItem.target.kind === "story" ? canonItem.target.item : "";
    expect(storyAfterMend.items.get(canonId)?.fields.text).toBe("The lighthouse burned in autumn.");

    const threadItem = items.find((i) => i.op === "thread")!;
    await r.improvised.act(USER, CHAT, r.turnId, threadItem.id, { action: "strike" });
    const storyAfterStrike = StoryRecord.read(r.store, USER, storyAt(r.s, CHAT, null));
    const threadId = threadItem.target.kind === "story" ? threadItem.target.item : "";
    expect(storyAfterStrike.items.get(threadId)?.dropped).toBe(true);

    // --- STRIKE: cast history ---
    const historyItem = items.find((i) => i.op === "history")!;
    await r.improvised.act(USER, CHAT, r.turnId, historyItem.id, { action: "strike" });
    const castAfterStrike = CastRecord.read(r.store, USER, castAt(r.s, CHAT, null));
    const histId = historyItem.target.kind === "cast" ? historyItem.target.item : "";
    expect(castAfterStrike.items.get(histId)?.dropped).toBe(true);

    // All 8 answered -> 0 unanswered chips remain!
    expect(r.improvised.unanswered(USER, CHAT)).toEqual([]);
    expect(chipsOf(r.db, r.s, USER, CHAT).filter((c) => c.kind === "improvised_ask")).toEqual([]);
  });
});

describe("3. Fact improvise.set (with .boxes) and p4-texts template rendering", () => {
  test("returns count 0 at defaults, count 1 with one row when a chat sets one box away from default, and renders improvising-bounds.md cleanly", async () => {
    const db = new Database(":memory:");
    migrateStore(db);
    const store = openStore({ db, registry: registry(), worlds: () => undefined });
    let currentBoxes: ImproviseBoxes = { ...IMPROVISE_DEFAULTS };

    const facts = new FactsRegistry();
    facts.add(
      turnFacts(store, {
        runs: () => [],
        stopped: () => 0,
        story: async () => ({ from: "lumiverse", newest: "directive" }),
        told: () => new Set(),
        unanswered: () => [],
        improvise: async () => currentBoxes,
      }),
    );

    const def = facts.defs().find((d) => d.name === "improvise.set");
    expect(def).toBeDefined();
    expect(def?.fields).toContain("boxes");
    expect(def?.fields).toContain("boxes.things");
    expect(def?.fields).toContain("boxes.box");

    const scope: Scope = { user: USER, chat: CHAT, session: "s-1" };
    const atDefault = await facts.read(scope, ["improvise.set"]);
    expect(atDefault["improvise.set"]?.count).toBe(0);
    expect(atDefault["improvise.set"]?.fields?.boxes).toEqual([]);

    currentBoxes = { ...IMPROVISE_DEFAULTS, things: "raised" };
    const oneSet = await facts.read(scope, ["improvise.set"]);
    expect(oneSet["improvise.set"]?.count).toBe(1);
    expect(oneSet["improvise.set"]?.fields?.boxes).toEqual([{ things: true, kind: "things", box: "raised" }]);

    // Verify rendering against the actual `p4-texts` `guidance/.rules/improvising-bounds.md` template if present on disk.
    const boundsPath = join(import.meta.dir, "../../guidance/.rules/improvising-bounds.md");
    const templateBody = existsSync(boundsPath)
      ? readFileSync(boundsPath, "utf8").replace(/^---[\s\S]*?---\n/, "")
      : "{{#improvise.set.boxes}}\n- {{#detail}}Passing detail{{/detail}}{{#things}}People, places and ways, things and prices{{/things}}{{#past}}Past{{/past}}{{#lore}}Lore{{/lore}}{{#commitments}}Commitments{{/commitments}}{{#facts}}Facts{{/facts}}: {{box}}.\n{{/improvise.set.boxes}}";
    const tpl = Template.parse(templateBody, "improvising-bounds.md");
    const rendered = tpl.render({
      improvise: { set: { count: 1, boxes: improviseSetRows(currentBoxes) } },
    });
    expect(rendered).toContain("- People, places and ways, things and prices: raised.");
  });
});

describe("4. Turn page Improvised section UI (§5.2) and HTTP route end-to-end", () => {
  test("LedgerTurnView renders §5.2 improvised wording with Accept, Mend, and Strike presses", () => {
    const ledger = {
      turn: "t-1",
      chat: BED_CHAT,
      state: "settled" as const,
      releasedAt: 1_700_000_010_000,
      wholeFiles: [],
      engineOff: false,
      message: { text: "Hello", id: "m-1", kind: "new" as const, whole: false, speaker: null, target: null, swipe: null, workflow: null, feedback: null, received: 1_700_000_000_000 },
      outline: { window: "outline", present: false, locked: false, beats: [] },
      pieces: [],
      usage: { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
      said: [],
      saidToPeople: [],
      parts: [],
      hours: [],
      spots: [],
      owed: [],
      objections: [],
      promises: [],
      trials: [],
      improvised: [
        { id: 12, op: "spawn", lane: "engine", what: "Rusty Lantern", who: "The GM", near: "Gull Jetty", box: "asked", kind: "things" as const, status: "open" as const },
      ],
      landedOtherwise: [],
      overwrittenLater: [],
      faults: [],
      names: {},
    };
    const rendered = textOf(expand(h(LedgerTurnView, { ledger, now: 1_700_000_020_000, onBack: () => undefined })));
    expect(rendered).toContain("Improvised");
    expect(rendered).toContain("Rusty Lantern, by The GM");
    expect(rendered).toContain("Near it: Gull Jetty");
    expect(rendered).toContain("Box: asked");
    expect(rendered).toContain("Accept");
    expect(rendered).toContain("Mend");
    expect(rendered).toContain("Strike");
  });

  test("POST /api/v1/chats/:chat/turns/:turn/improvised/:id lists an improvised write on the turn ledger and strikes it over HTTP", async () => {
    const bed = await openTurnBed({
      global: "turn:\n  figuresToAgents: false\n",
      off: ["rules/unsourced", "rules/turn-unrecorded", "rules/perceptions-owed", "rules/perceptions-missing", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"],
      answers: [
        { pieces: [{ text: "<reply>The fog lifts over the stone jetty.</reply>" }] },
        { pieces: [{ text: "<reply>The fog lifts over the stone jetty.</reply>" }] },
        { pieces: [{ text: "<reply>The fog lifts over the stone jetty.</reply>" }] },
      ],
    });
    beds.push(bed);

    bed.host.send(BED_CHAT, "I look out toward the bridge.");
    const out = await bed.host.generate({ chat: BED_CHAT, connection: CONNECTION, preset: PRESET });
    expect(out.error).toBeNull();
    const settled = await settledTurn(bed, out.generationId!);

    // Record an improvised story canon item via the real store + ImprovisedStore on this settled turn.
    const store = bed.turns.store.user(BED_USER);
    const written = await bed.app.writes.run(() =>
      bed.turns.store.user(BED_USER).record(bed.turns.store.user(BED_USER).writeTarget({ chat: BED_CHAT, turn: settled.id }), [
        {
          lane: "story",
          op: "story.write",
          value: { part: "canon", item: "ca-test-1", value: { text: "The bridge collapsed last winter." } },
          by: "co-writer",
          source: "improvised",
        },
      ]),
    );
    const changeId = written.changes[0]!.id;
    await bed.turns.improvised.record({
      user: BED_USER,
      chat: BED_CHAT,
      turn: settled.id,
      id: changeId,
      changeIds: [changeId],
      op: "canon",
      lane: "story",
      kind: "lore",
      box: "asked",
      what: "The bridge collapsed last winter.",
      who: "The Co-writer",
      byKey: "co-writer",
      near: "Old Stone Bridge",
      target: { kind: "story", part: "canon", item: "ca-test-1" },
    });

    // 1. GET ledger shows the improvised item with who, near, box, and status "open".
    const beforeRes = await bed.page<{ improvised: { id: number; what: string; who: string; near: string | null; box: string | null; status?: string }[] }>(
      "GET",
      `/api/v1/chats/${encodeURIComponent(BED_CHAT)}/turns/${encodeURIComponent(settled.id)}/ledger`,
    );
    expect(beforeRes.status).toBe(200);
    expect(beforeRes.body.improvised).toHaveLength(1);
    expect(beforeRes.body.improvised[0]).toMatchObject({
      id: changeId,
      what: "The bridge collapsed last winter.",
      who: "The Co-writer",
      near: "Old Stone Bridge",
      box: "asked",
      status: "open",
    });

    // 2. POST Strike via the HTTP route drops the story item and updates status to "struck".
    const struckRes = await bed.page<{ id: number; action: string; status: string }>(
      "POST",
      `/api/v1/chats/${encodeURIComponent(BED_CHAT)}/turns/${encodeURIComponent(settled.id)}/improvised/${changeId}`,
      { action: "strike" },
    );
    expect(struckRes.status).toBe(200);
    expect(struckRes.body).toMatchObject({ id: changeId, action: "strike", status: "struck" });

    const story = StoryRecord.read(bed.turns.store, BED_USER, storyAt(store, BED_CHAT, null));
    expect(story.items.get("ca-test-1")?.dropped).toBe(true);

    const afterRes = await bed.page<{ improvised: { id: number; status?: string }[] }>(
      "GET",
      `/api/v1/chats/${encodeURIComponent(BED_CHAT)}/turns/${encodeURIComponent(settled.id)}/ledger`,
    );
    expect(afterRes.status).toBe(200);
    expect(afterRes.body.improvised[0]?.status).toBe("struck");
  });
});
