import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AgentRef, FactValue, ToolResult } from "../../src/shared/host-contracts";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import { renderTemplate } from "rp-harness/helpers";
import { CAST_FACT_DEFS, castFacts } from "../../src/cast/facts";
import type { JobRead } from "../../src/cast/waiting";
import { castAt } from "../../src/cast/path";
import { CAST_DEFAULTS } from "../../src/cast/kit";
import { turnFacts } from "../../src/turn/facts";
import { addCharacter, charactersOf, writeBase } from "../../src/cast/record";
import { split } from "../guidance/set";
import { CHAT, dataOf, openBench, USER } from "./rig";
import { type StoryWrite, writeStory } from "../../src/story/record";
import type { TurnRow } from "../../src/store";
import { scenesClosedIn } from "../../src/turn/stage";

/** A shipped rule's text filled from one fact's value, laid out as RPH lays a fact out for a rule's text: under its dotted name, its count its own value, beside its names and its fields. */
function shipped(rule: string, name: string, value: FactValue | undefined): string {
  let fields: JsonObject = { ".": value?.count ?? 0, ...(value?.names !== undefined ? { names: value.names } : {}), ...(value?.fields ?? {}) };
  for (const part of name.split(".").toReversed()) fields = { [part]: fields };
  return renderTemplate(split(readFileSync(resolve(import.meta.dir, `../../guidance/.rules/${rule}.md`), "utf8")).body, fields).text ?? "";
}

/**
 * A shipped rule's text filled from facts' values as RPH lays them out for a rule's text (`factFields`): each under its dotted name, its
 * count its own value, beside its names, its counts by group and its fields; the fact the rule's header tests by groups (`pick`) counts and
 * names only those groups, with their rows.
 */
function told(rule: string, values: Readonly<Record<string, FactValue | undefined>>, pick?: { name: string; groups: readonly string[] }): string {
  const root: JsonObject = {};
  for (const name of Object.keys(values).sort((a, b) => a.split(".").length - b.split(".").length)) {
    const v = values[name];
    if (v === undefined) continue;
    const picked = pick?.name === name ? pick.groups : undefined;
    const node: JsonObject = { ...(v.fields ?? {}) };
    if (picked !== undefined) for (const [field, rows] of Object.entries(v.rowGroups ?? {})) {
      const source = node[field];
      if (Array.isArray(source)) node[field] = source.filter((_, i) => rows[i]?.some((group) => picked.includes(group)));
    }
    node["."] = picked === undefined ? v.count : picked.reduce((n, g) => n + (v.by?.[g] ?? 0), 0);
    const named = picked !== undefined && v.namesBy !== undefined ? picked.flatMap((g) => v.namesBy?.[g] ?? []) : v.names;
    if (named !== undefined) node.names = [...named];
    let at = root;
    const parts = name.split(".");
    for (const part of parts.slice(0, -1)) {
      const next = at[part];
      if (typeof next === "object" && next !== null && !Array.isArray(next)) at = next;
      else at = at[part] = next === undefined ? {} : { ".": next as JsonValue };
    }
    const last = parts[parts.length - 1] ?? name;
    const there = at[last];
    at[last] = typeof there === "object" && there !== null && !Array.isArray(there) ? { ...there, ...node } : node;
  }
  return renderTemplate(split(readFileSync(resolve(import.meta.dir, `../../guidance/.rules/${rule}.md`), "utf8")).body, root).text ?? "";
}

/** No scene recorded for any turn, and the cast's settings as shipped. */
const UNSCENED = { scenes: async () => ({ of: new Map(), closed: new Map() }), settings: async () => CAST_DEFAULTS, jobs: async () => [] };

describe("stage.unperceived and path.unperceived", () => {
  test("count exactly the characters on stage with no perception of the turn, by casting with their names, this turn and earlier ones", async () => {
    const b = await openBench();
    const stage = new Map<string, string[]>();
    const facts = castFacts({ ...UNSCENED, store: b.t.store, sources: b.t.shelf.reader, playerMind: async () => false, onStage: async (_scope, turns) => new Map(turns.flatMap((t) => (stage.has(t) ? [[t, { who: stage.get(t) ?? [], how: "scene" as const, place: null, time: null }] as const] : []))) });
    const read = async (turn: string) => {
      const values = await facts.read({ user: USER, chat: CHAT, session: "s-1", turn }, ["stage.unperceived", "path.unperceived"]);
      expect(Object.keys(values).filter(key => !CAST_FACT_DEFS.some(def => def.name === key))).toEqual([]);
      return values;
    };

    const first = await b.t.begin();
    await b.call(
      "cast_update",
      {
        operations: [
          { op: "cast", who: "Bram", as: "principal" },
          { op: "cast", who: "Odile", as: "supporting" },
          { op: "cast", who: "Tam", as: "extra", line: "Rings the market bell." },
        ],
      },
      first.id,
    );
    // Wren, the player's character, is on stage and not cast.
    stage.set(first.id, ["Bram", "Odile", "Tam", "Wren"]);
    await b.call("perceive", { perceptions: [{ who: "Bram", reach: "whole", content: "Wren comes in from the rain." }] }, first.id);
    const now = (await read(first.id))["stage.unperceived"];
    expect(now).toEqual({
      count: 3,
      rowGroups: { missing: [["supporting"], ["extra"], ["uncast"]] },
      fields: {
        read: "scene",
        // The turn is still open: it has no reply yet.
        missing: [
          { name: "Odile", casting: "supporting", turns: [{ message: null, time: null, place: null }] },
          { name: "Tam", casting: "extra", turns: [{ message: null, time: null, place: null }] },
          { name: "Wren", casting: "uncast", turns: [{ message: null, time: null, place: null }] },
        ],
      },
      names: ["Odile", "Tam", "Wren"],
      by: { principal: 0, supporting: 1, extra: 1, uncast: 1 },
      namesBy: { principal: [], supporting: ["Odile"], extra: ["Tam"], uncast: ["Wren"] },
    });
    // The shipped rule's header picks principal and supporting: Odile alone.
    expect((now?.by?.principal ?? 0) + (now?.by?.supporting ?? 0)).toBe(1);
    await b.t.tie(first);

    const second = await b.t.begin();
    stage.set(second.id, ["Bram", "Odile"]);
    let values = await read(second.id);
    expect(values["stage.unperceived"]?.names).toEqual(["Bram", "Odile"]);
    expect(values["path.unperceived"]).toMatchObject({ count: 3, names: ["Odile", "Tam", "Wren"], namesBy: { supporting: ["Odile"], extra: ["Tam"], uncast: ["Wren"] }, fields: { messages: [1] }, rowGroups: { messages: [["supporting", "extra", "uncast"]], missing: [["supporting"], ["extra"], ["uncast"]] } });

    // Odile's perception of the earlier reply, written now, fills that gap; Bram's fills this turn's.
    await b.call(
      "perceive",
      {
        perceptions: [
          { who: "Odile", message: 1, reach: "none", content: "Nothing: she was in the cellar." },
          { who: "Bram", reach: "part", content: "Odile comes up the cellar stairs." },
        ],
      },
      second.id,
    );
    values = await read(second.id);
    expect(values["stage.unperceived"]).toMatchObject({ count: 1, names: ["Odile"] });
    expect(values["path.unperceived"]).toMatchObject({ count: 2, names: ["Tam", "Wren"], namesBy: { supporting: [] } });
  });

  test("settlement includes a departed participant once while current presence still drives base checks", async () => {
    const b = await openBench();
    const turn = await b.t.begin();
    await b.call("cast_update", { operations: [{ op: "cast", who: "Lark", as: "principal" }, { op: "cast", who: "Pell", as: "supporting" }] }, turn.id);
    await b.call("perceive", { perceptions: [{ who: "Lark", reach: "whole", content: "The boat leaves." }] }, turn.id);
    const people = await charactersOf(b.t.store.db, USER, [CHAT]);
    const facts = castFacts({
      ...UNSCENED, store: b.t.store, sources: b.t.shelf.reader, playerMind: async () => false,
      onStage: async () => new Map([[turn.id, { who: [], participants: [...people.map((c) => c.id), "Pell", "Lark"], how: "scene", place: null, time: null }]]),
    });
    const values = await facts.read({ user: USER, chat: CHAT, session: "s-1", turn: turn.id }, ["stage.unperceived", "stage.untaken", "cast.base.lacking"]);
    expect(values["stage.unperceived"]?.names).toEqual(["Pell"]);
    expect(values["stage.untaken"]?.names).toEqual(["Lark"]);
    expect(values["cast.base.lacking"]?.names).toEqual([]);
  });

  test("each missing turn is named by its message, story time and place; a perception of the same moment under another turn is one of it", async () => {
    const b = await openBench();
    const moments = new Map<string, { time: string | null; place: string | null }>();
    const facts = castFacts({ ...UNSCENED, store: b.t.store, sources: b.t.shelf.reader, playerMind: async () => false, onStage: async (_scope, turns) => new Map(turns.map((t) => [t, { who: ["Bram"], how: "scene" as const, ...(moments.get(t) ?? { time: null, place: null }) }])) });
    const first = await b.t.begin();
    await b.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }] }, first.id);
    await b.call("perceive", { perceptions: [{ who: "Bram", reach: "whole", content: "The lamp is lit." }] }, first.id);
    moments.set(first.id, { time: "Tuesday, 19:40", place: "The Lamp" });
    await b.t.tie(first);
    // No time passed and nobody moved: the same moment as the first, which Bram has.
    const same = await b.t.begin();
    moments.set(same.id, { time: "Tuesday, 19:40", place: "The lamp" });
    await b.t.tie(same);
    const later = await b.t.begin();
    moments.set(later.id, { time: "Tuesday, 20:10", place: "The Lamp" });
    await b.t.tie(later);
    const now = await b.t.begin();
    const missing = (await facts.read({ user: USER, chat: CHAT, session: "s-1", turn: now.id }, ["path.unperceived"]))["path.unperceived"];
    expect(missing).toMatchObject({ count: 1, names: ["Bram"], fields: { missing: [{ name: "Bram", casting: "principal", turns: [{ message: (await castAt(b.t.s, CHAT, null)).replyOf(later.id), time: "Tuesday, 20:10", place: "The Lamp" }] }] } });
    // The shipped reminder names him by that turn's message, story time and place.
    expect(shipped("perceptions-missing", "path.unperceived", missing)).toContain(`\n- Bram (principal): message ${(await castAt(b.t.s, CHAT, null)).replyOf(later.id)}, Tuesday, 20:10, The Lamp;\n`);
  });

  test("turns a migration carried owe no perception and their stage is not asked: the count names only the turn RPE played", async () => {
    const b = await openBench();
    const stage = new Map<string, string[]>();
    const asked: string[] = [];
    const facts = castFacts({
      ...UNSCENED,
      store: b.t.store,
      sources: b.t.shelf.reader,
      playerMind: async () => false,
      onStage: async (_scope, turns) => {
        asked.push(...turns);
        return new Map(turns.flatMap((t) => (stage.has(t) ? [[t, { who: stage.get(t) ?? [], how: "scene" as const, place: null, time: null }] as const] : [])));
      },
    });
    // Two turns the previous build played, carried with the castings it held: Bram and Odile on stage in both, no perception of RPE's.
    const carried: string[] = [];
    for (let i = 0; i < 2; i++) {
      const turn = await b.t.begin();
      if (i === 0) await b.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }, { op: "cast", who: "Odile", as: "supporting" }] }, turn.id);
      await b.t.tie(turn);
      await b.t.writes.run((db) => db.run('UPDATE turn SET imported = 1 WHERE "user" = $1 AND id = $2', [USER, turn.id]));
      stage.set(turn.id, ["Bram", "Odile"]);
      carried.push(turn.id);
    }
    // The first turn RPE plays: Odile is on stage and no perception of it is written.
    const own = await b.t.begin();
    stage.set(own.id, ["Odile"]);
    await b.t.tie(own);

    const next = await b.t.begin();
    const values = await facts.read({ user: USER, chat: CHAT, session: "s-1", turn: next.id }, ["stage.unperceived", "path.unperceived"]);
    expect(Object.keys(values).filter(key => !CAST_FACT_DEFS.some(def => def.name === key))).toEqual([]);
    expect(values["path.unperceived"]).toMatchObject({ count: 1, names: ["Odile"], namesBy: { principal: [], supporting: ["Odile"] }, fields: { messages: [5], read: { scene: 1, owner: 0, none: 0 } } });
    expect(asked.some((t) => carried.includes(t))).toBe(false);
    // Read at a carried turn, no one is owed a perception of it.
    expect((await facts.read({ user: USER, chat: CHAT, session: "s-1", turn: carried[1] }, ["stage.unperceived"]))["stage.unperceived"]?.count).toBe(0);
    // Nor is a carried turn one since the engine lane last changed: only the turn RPE played is counted.
    const turnSide = turnFacts(b.t.store, { runs: () => [], stopped: () => 0, story: async () => ({ from: "lumiverse", newest: "directive" }), told: () => new Set(), unanswered: () => [] });
    expect((await turnSide.read({ user: USER, chat: CHAT, session: "s-1", turn: next.id }, ["turns.since.engine.change"]))["turns.since.engine.change"]).toEqual({ count: 1 });
  });

  test("a chat with no record yet counts no one", async () => {
    const b = await openBench();
    const facts = castFacts({ ...UNSCENED, store: b.t.store, sources: b.t.shelf.reader, onStage: async () => new Map(), playerMind: async () => false });
    const values = await facts.read({ user: USER, chat: "no-such-chat", session: "s-1" }, ["stage.unperceived", "path.unperceived"]);
    expect(values["stage.unperceived"]?.count).toBe(0);
    expect(values["path.unperceived"]?.count).toBe(0);
  });

  test("an entry bound as her voice changes: cast.base.older names her, the entry and the aspect; a growth a reflection proposed is counted until accepted", async () => {
    const b = await openBench();
    b.t.shelf.put("entry", "e-112", "Bram's way of speaking", "r1");
    const facts = castFacts({ ...UNSCENED, store: b.t.store, sources: b.t.shelf.reader, onStage: async () => new Map(), playerMind: async () => false });
    const read = async (turn: string) => {
      const values = await facts.read({ user: USER, chat: CHAT, session: "s-1", turn }, ["cast.base.older", "cast.growth.proposed", "cast.growth.waiting"]);
      expect(Object.keys(values).filter(key => !CAST_FACT_DEFS.some(def => def.name === key))).toEqual([]);
      return values;
    };
    const turn = await b.t.begin();
    await b.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }, { op: "bind", who: "Bram", entry: "e-112", defines: "voice" }, { op: "base", who: "Bram", seed: "An innkeeper." }] }, turn.id);
    expect((await read(turn.id))["cast.base.older"]).toMatchObject({ count: 0, names: [] });
    b.t.shelf.put("entry", "e-112", "Bram's way of speaking", "r2");
    expect((await read(turn.id))["cast.base.older"]).toMatchObject({ count: 1, names: ["Bram"], rowGroups: { sources: [[]] }, fields: { sources: [{ who: "Bram", kind: "entry", id: "e-112", defines: "voice" }] } });
    const [bram] = await charactersOf(b.t.db, USER, [CHAT]);
    await b.t.write(turn, [{ character: bram?.id ?? "", part: "growth", item: null, value: { text: "Less trusting.", proposed: true } }], "character");
    expect((await read(turn.id))["cast.growth.proposed"]).toMatchObject({ count: 1, names: ["Bram"] });
    // Written in the turn read, it has waited no turn yet; a turn later it has waited one, named with what it says, until the Author decides it.
    expect((await read(turn.id))["cast.growth.waiting"]).toMatchObject({ count: 0, names: [] });
    await b.t.tie(turn);
    const next = await b.t.begin();
    const waiting = (await read(next.id))["cast.growth.waiting"];
    expect(waiting).toMatchObject({ count: 1, names: ["Bram"], by: { principal: 1 }, fields: { proposed: [{ who: "Bram", casting: "principal", text: "Less trusting.", since: (await castAt(b.t.s, CHAT, null)).replyOf(turn.id), turns: 1 }] } });
    const id = String(((waiting?.fields?.proposed as JsonObject[])[0] as JsonObject).id);
    // The shipped reminder names who, the proposal and what it says.
    expect(shipped("growth-waiting", "cast.growth.waiting", waiting)).toContain(`\n- Bram (principal), ${id}: "Less trusting."; proposed at message ${(await castAt(b.t.s, CHAT, null)).replyOf(turn.id)}, 1 turn(s) ago.\n`);
    expect((await b.call("cast_update", { operations: [{ op: "growth", who: "Bram", id, accept: true }] }, next.id)).error).toBeUndefined();
    expect((await read(next.id))["cast.growth.waiting"]).toMatchObject({ count: 0, names: [] });
  });

  test("a memory entity bound to her is read like any source, its change marks the base older, and cast.playerMind follows his setting", async () => {
    const b = await openBench();
    b.t.shelf.put("memory", "ent-7", "Bram", "100");
    let on = false;
    const facts = castFacts({ ...UNSCENED, store: b.t.store, sources: b.t.shelf.reader, onStage: async () => new Map(), playerMind: async () => on });
    const read = async (turn: string) => {
      const values = await facts.read({ user: USER, chat: CHAT, session: "s-1", turn }, ["cast.base.older", "cast.playerMind"]);
      expect(Object.keys(values).filter(key => !CAST_FACT_DEFS.some(def => def.name === key))).toEqual([]);
      return values;
    };
    const turn = await b.t.begin();
    await b.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }, { op: "bind", who: "Bram", memory: "ent-7" }, { op: "base", who: "Bram", seed: "An innkeeper." }] }, turn.id);
    expect(await read(turn.id)).toMatchObject({ "cast.base.older": { count: 0 }, "cast.playerMind": { count: 0 } });
    b.t.shelf.put("memory", "ent-7", "Bram", "101");
    on = true;
    expect(await read(turn.id)).toMatchObject({ "cast.base.older": { count: 1, names: ["Bram"], fields: { sources: [{ kind: "memory", id: "ent-7" }] } }, "cast.playerMind": { count: 1, names: ["on"] } });
  });
});

describe("cast.base.lacking", () => {
  const SIX = { seed: "An innkeeper.", soul: "Proud and tired.", inner_voice: "Counts coins.", background: "Born over the inn.", appearance: "Broad, grey at the temples.", lines: "Mind the step." };
  const ALL = "seed, soul, inner_voice, background, appearance, lines";

  test("counts who on stage, cast as principal or supporting, has a base that lacks a part, with the parts; an extra, one not cast, a name the cast holds no one for, the player's character without a mind and who is off stage are not counted", async () => {
    const b = await openBench();
    const stage = new Map<string, string[]>();
    let mind = false;
    const facts = castFacts({ ...UNSCENED, store: b.t.store, sources: b.t.shelf.reader, playerMind: async () => mind, onStage: async (_scope, turns) => new Map(turns.flatMap((t) => (stage.has(t) ? [[t, { who: stage.get(t) ?? [], how: "scene" as const, place: null, time: null }] as const] : []))) });
    const read = async (turn: string | undefined) => {
      const values = await facts.read({ user: USER, chat: CHAT, session: "s-1", ...(turn === undefined ? {} : { turn }) }, ["cast.base.lacking"]);
      expect(Object.keys(values).filter(key => !CAST_FACT_DEFS.some(def => def.name === key))).toEqual([]);
      return values["cast.base.lacking"];
    };
    const first = await b.t.begin();
    await b.call(
      "cast_update",
      {
        operations: [
          { op: "cast", who: "Bram", as: "principal" },
          { op: "base", who: "Bram", seed: SIX.seed, soul: SIX.soul, inner_voice: SIX.inner_voice, background: SIX.background },
          { op: "cast", who: "Odile", as: "supporting" },
          { op: "cast", who: "Hale", as: "principal" },
          { op: "base", who: "Hale", ...SIX },
          { op: "cast", who: "Mara", as: "principal" },
          { op: "base", who: "Mara", ...SIX },
          { op: "cast", who: "Tam", as: "extra", line: "Rings the market bell." },
          { op: "cast", who: "Brynn", as: "principal" },
          { op: "cast", who: "Wren", as: "principal", person: "Wren" },
        ],
      },
      first.id,
    );
    const ids = new Map((await charactersOf(b.t.db, USER, [CHAT])).map((c) => [c.name, c.id]));
    // Hale's appearance was drawn, then written again with no words: the latest version is the one that counts.
    await b.t.writes.run((db) => writeBase(db, { user: USER, chat: CHAT, turn: first.id, by: "author", agent: "author-1", now: 4 }, ids.get("Hale") ?? "", { appearance: "   " }, {}));
    // Pell is in the cast's records with no casting on this path.
    await b.t.writes.run((db) => addCharacter(db, USER, CHAT, "Pell", 1));
    stage.set(first.id, ["Odile", "Bram", "Hale", "Mara", "Tam", "Pell", "Wren", "Stranger"]);

    const lacking = await read(first.id);
    expect(lacking).toEqual({
      rowGroups: { lacking: [["supporting"], ["principal"], ["principal"]] },
      count: 3,
      names: ["Odile", "Bram", "Hale"],
      by: { principal: 2, supporting: 1, extra: 0, uncast: 0 },
      namesBy: { principal: ["Bram", "Hale"], supporting: ["Odile"], extra: [], uncast: [] },
      fields: {
        lacking: [
          { who: "Odile", casting: "supporting", parts: ALL },
          { who: "Bram", casting: "principal", parts: "appearance, lines" },
          { who: "Hale", casting: "principal", parts: "appearance" },
        ],
      },
    });
    // The shipped reminder names who and which parts, from the fact as RPH lays it out.
    const text = shipped("base-lacking", "cast.base.lacking", lacking);
    expect(text).toContain("These characters on stage have a base that lacks a part: Odile, Bram, Hale.");
    expect(text).toContain(`\n- Odile (supporting): ${ALL}\n- Bram (principal): appearance, lines\n- Hale (principal): appearance\n`);

    // The player's character is counted where his setting gives it a mind of its own, and is not otherwise.
    mind = true;
    expect((await read(first.id))?.names).toEqual(["Odile", "Bram", "Hale", "Wren"]);
    mind = false;
    // Who is on stage at the turn read is who is counted: a later turn with another stage, and no turn at all, count the others.
    await b.t.tie(first);
    const next = await b.t.begin();
    stage.set(next.id, ["Brynn", "Bram"]);
    expect((await read(next.id))?.names).toEqual(["Brynn", "Bram"]);
    expect((await read(undefined))?.count).toBe(0);
    // What is written since counts: Bram's missing parts drawn, and he no longer lacks any.
    await b.t.writes.run((db) => writeBase(db, { user: USER, chat: CHAT, turn: next.id, by: "author", agent: "author-1", now: 5 }, ids.get("Bram") ?? "", { appearance: SIX.appearance, lines: SIX.lines }, {}));
    expect((await read(next.id))?.names).toEqual(["Brynn"]);
  });

  test("a turn the previous build played counts no one, and a chat RPE has not met counts none", async () => {
    const b = await openBench();
    const facts = castFacts({ ...UNSCENED, store: b.t.store, sources: b.t.shelf.reader, playerMind: async () => false, onStage: async (_scope, turns) => new Map(turns.map((t) => [t, { who: ["Bram"], how: "scene" as const, place: null, time: null }])) });
    const turn = await b.t.begin();
    await b.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }] }, turn.id);
    await b.t.tie(turn);
    await b.t.writes.run((db) => db.run('UPDATE turn SET imported = 1 WHERE "user" = $1 AND id = $2', [USER, turn.id]));
    expect((await facts.read({ user: USER, chat: CHAT, session: "s-1", turn: turn.id }, ["cast.base.lacking"]))["cast.base.lacking"]).toMatchObject({ count: 0, names: [] });
    const own = await b.t.begin();
    expect((await facts.read({ user: USER, chat: CHAT, session: "s-1", turn: own.id }, ["cast.base.lacking"]))["cast.base.lacking"]).toMatchObject({ count: 1, names: ["Bram"], fields: { lacking: [{ who: "Bram", casting: "principal", parts: ALL }] } });
    expect((await facts.read({ user: USER, chat: "no-such-chat", session: "s-1" }, ["cast.base.lacking"]))["cast.base.lacking"]).toMatchObject({ count: 0, names: [], fields: { lacking: [] } });
  });
});

describe("what waits for a character's own agent", () => {
  const BRAM: AgentRef = { id: "character-1", definition: "character", plays: "Bram" };
  const ODILE: AgentRef = { id: "character-2", definition: "character", plays: "Odile" };
  const idOf = (r: ToolResult): string => String(((dataOf(r).perceptions as JsonObject[])[0] as JsonObject).id);

  test("stage.untaken, path.untaken and its turns count who holds perceptions its own agent has not taken in; what it takes in leaves the count; a closed scene's are scene.untaken's; a carried turn's count for none", async () => {
    const b = await openBench();
    const stage = new Map<string, string[]>();
    const scenes = new Map<string, { id: string; title: string | null }>();
    const closed = new Map<string, { id: string; title: string | null }>();
    const facts = castFacts({
      store: b.t.store,
      sources: b.t.shelf.reader,
      playerMind: async () => false,
      settings: async () => CAST_DEFAULTS,
      onStage: async (_scope, turns) => new Map(turns.flatMap((t) => (stage.has(t) ? [[t, { who: stage.get(t) ?? [], how: "scene" as const, place: null, time: null }] as const] : []))),
      scenes: async (_scope, turns) => ({ of: new Map(turns.map((t) => [t, scenes.get(t) ?? null])), closed }),
      jobs: async () => [],
    });
    const read = async (turn: string) => {
      const values = await facts.read({ user: USER, chat: CHAT, session: "s-1", turn }, ["stage.untaken", "path.untaken", "path.untaken.turns", "scene.untaken"]);
      expect(Object.keys(values).filter(key => !CAST_FACT_DEFS.some(def => def.name === key))).toEqual([]);
      return values;
    };

    // A turn the previous build played, carried with a perception of Bram's: it counts for none.
    const old = await b.t.begin();
    await b.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }, { op: "cast", who: "Odile", as: "supporting", group: "The Hart" }] }, old.id);
    await b.call("perceive", { perceptions: [{ who: "Bram", reach: "whole", content: "An evening the old build played." }] }, old.id);
    await b.t.tie(old);
    await b.t.writes.run((db) => db.run('UPDATE turn SET imported = 1 WHERE "user" = $1 AND id = $2', [USER, old.id]));

    const first = await b.t.begin();
    stage.set(first.id, ["Bram", "Odile"]);
    scenes.set(first.id, { id: "sc-1", title: "Supper" });
    const perceived = await b.call("perceive", { perceptions: [{ who: "Bram", reach: "whole", content: "Odile drops a plate." }] }, first.id);
    const odile = idOf(await b.call("perceive", { perceptions: [{ who: "Odile", reach: "whole", content: "The plate slips from her hand." }] }, first.id));
    let values = await read(first.id);
    expect(values["stage.untaken"]).toEqual({
      rowGroups: { held: [["principal"], ["supporting"]] },
      count: 2,
      names: ["Bram", "Odile"],
      by: { principal: 1, supporting: 1, extra: 0, uncast: 0 },
      namesBy: { principal: ["Bram"], supporting: ["Odile"], extra: [], uncast: [] },
      fields: {
        held: [
          { name: "Bram", casting: "principal", session: "@character:c-1", perceptions: 1, since: null, turns: 0 },
          { name: "Odile", casting: "supporting", session: "@ensemble:the-hart", perceptions: 1, since: null, turns: 0 },
        ],
      },
    });
    expect(values["path.untaken"]?.count).toBe(0);
    expect(values["path.untaken"]?.rowGroups).toEqual({ held: [] });
    await b.t.tie(first);

    // The next turn: Bram on stage still holds his; both hold one of an earlier turn, a turn late.
    const second = await b.t.begin();
    stage.set(second.id, ["Bram"]);
    values = await read(second.id);
    expect(values["stage.untaken"]).toMatchObject({ count: 1, names: ["Bram"], fields: { held: [{ name: "Bram", perceptions: 1, since: 3, turns: 1 }] } });
    expect(values["path.untaken"]).toMatchObject({ count: 2, names: ["Bram", "Odile"] });
    expect(values["path.untaken.turns"]).toMatchObject({ count: 1, by: { principal: 1, supporting: 1, extra: 0, uncast: 0 } });

    // Bram's own agent turns his into a memory: nothing of his waits.
    expect((await b.call("remember", { memories: [{ text: "Odile dropped a plate and would not look at me.", gist: "Odile dropped a plate.", from: [idOf(perceived)] }] }, second.id, BRAM)).error).toBeUndefined();
    values = await read(second.id);
    expect(values["stage.untaken"]?.count).toBe(0);
    expect(values["path.untaken"]).toMatchObject({ count: 1, names: ["Odile"] });
    expect(values["path.untaken.turns"]).toMatchObject({ count: 1, by: { principal: 0, supporting: 1 } });

    // The scene the first turn was played in closes: what Odile holds of it is the closed scene's, and no longer counted in turns.
    closed.set("sc-1", { id: "sc-1", title: "Supper" });
    values = await read(second.id);
    expect(values["scene.untaken"]).toMatchObject({ count: 1, names: ["Odile"], namesBy: { supporting: ["Odile"] }, fields: { held: [{ name: "Odile", casting: "supporting", session: "@ensemble:the-hart", perceptions: 1, since: 3, turns: 1, scenes: ["Supper"] }] } });
    expect(values["path.untaken.turns"]).toMatchObject({ count: 0, names: [], by: { supporting: 0 } });

    // The old personal address cannot settle a group member's perception.
    expect((await b.call("remember", { memories: [{ taken: [odile] }] }, second.id, ODILE)).error).toBe(true);
    expect((await read(second.id))["scene.untaken"]?.count).toBe(1);
    const ensemble = { id: "ensemble-1", definition: "ensemble", plays: "the-hart" };
    expect((await b.call("remember", { who: "Odile", memories: [{ taken: [odile] }] }, second.id, ensemble)).error).toBeUndefined();
    values = await read(second.id);
    expect([values["scene.untaken"]?.count, values["path.untaken"]?.count, values["stage.untaken"]?.count]).toEqual([0, 0, 0]);
  });

  test("dream.due counts who has begun a sleep, or lived the setting's story hours, since it last dreamt; a dream clears it, sleeping on does not bring it back", async () => {
    const b = await openBench();
    const facts = castFacts({ ...UNSCENED, store: b.t.store, sources: b.t.shelf.reader, onStage: async () => new Map(), playerMind: async () => false });
    const due = async (turn: string) => {
      const values = await facts.read({ user: USER, chat: CHAT, session: "s-1", turn }, ["dream.due"]);
      expect(Object.keys(values).filter(key => !CAST_FACT_DEFS.some(def => def.name === key))).toEqual([]);
      return values["dream.due"];
    };
    const engine = (turn: string, value: JsonObject) => b.t.writes.run(() => b.t.s.addChanges(turn, [{ lane: "engine", op: String(value.type), value }]));

    const first = await b.t.begin();
    await b.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }, { op: "cast", who: "Odile", as: "supporting" }] }, first.id);
    await b.call("perceive", { perceptions: [{ who: "Bram", reach: "whole", content: "The last guest goes up." }, { who: "Odile", reach: "part", content: "Bram bars the door." }] }, first.id);
    expect(await due(first.id)).toMatchObject({ count: 0 });
    await b.t.tie(first);

    // Bram goes to bed: a sleep has begun since he first perceived anything.
    const night = await b.t.begin();
    await engine(night.id, { type: "set", entity: "bram", field: "activity", value: "sleep" });
    expect(await due(night.id)).toMatchObject({ count: 1, names: ["Bram"], namesBy: { principal: ["Bram"] }, fields: { due: [{ name: "Bram", casting: "principal", slept: true, dreamt: null }] } });
    // He dreams, with nothing to settle yet: nothing is due, and sleeping on into the next turn does not make it due again.
    expect((await b.call("dream", {}, night.id, BRAM)).error).toBeUndefined();
    expect(await due(night.id)).toMatchObject({ count: 0 });
    await b.t.tie(night);
    const morning = await b.t.begin();
    expect(await due(morning.id)).toMatchObject({ count: 0 });

    // A day and an hour pass, and he gets up: both are due by the hours, Bram since his dream, Odile since she first perceived.
    await engine(morning.id, { type: "clock", minutes: 25 * 60, cause: "tick" });
    await engine(morning.id, { type: "set", entity: "bram", field: "activity", value: "idle" });
    expect(await due(morning.id)).toMatchObject({
      count: 2,
      names: ["Bram", "Odile"],
      fields: {
        due: [
          { name: "Bram", casting: "principal", hours: 25, slept: false, dreamt: 3 },
          { name: "Odile", casting: "supporting", hours: 25, slept: false, dreamt: null },
        ],
      },
    });
  });

  test("a perception waits from the turn it was written in, not the turn it is of; one a job of its own agent has in hand waits not, unless that job failed", async () => {
    const b = await openBench();
    // Every write of the bench is made at the moment 7: a job started at 7 or later has what was written before it in hand.
    const jobs: JobRead[] = [];
    const facts = castFacts({ ...UNSCENED, jobs: async () => jobs, store: b.t.store, sources: b.t.shelf.reader, playerMind: async () => false, onStage: async (_scope, turns) => new Map(turns.map((t) => [t, { who: ["Bram"], how: "scene" as const, place: null, time: null }])) });
    const read = async (turn: string) => {
      const values = await facts.read({ user: USER, chat: CHAT, session: "s-1", turn }, ["stage.untaken", "path.untaken", "path.untaken.turns"]);
      expect(Object.keys(values).filter(key => !CAST_FACT_DEFS.some(def => def.name === key))).toEqual([]);
      return values;
    };
    const first = await b.t.begin();
    await b.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }] }, first.id);
    await b.t.tie(first);
    await b.t.tie(await b.t.begin());

    // Two turns later, a perception of the first turn is written, as one owed for an earlier turn is.
    const third = await b.t.begin();
    const message = (await castAt(b.t.s, CHAT, null)).replyOf(first.id);
    expect((await b.call("perceive", { perceptions: [{ who: "Bram", reach: "whole", content: "What was said at the lamp, told late.", message }] }, third.id)).error).toBeUndefined();
    let values = await read(third.id);
    // Written this turn: it waits on stage now, and is none of an earlier turn's.
    expect(values["stage.untaken"]).toMatchObject({ count: 1, names: ["Bram"], fields: { held: [{ name: "Bram", perceptions: 1, since: null, turns: 0 }] } });
    expect([values["path.untaken"]?.count, values["path.untaken.turns"]?.count]).toEqual([0, 0]);
    await b.t.tie(third);
    const fourth = await b.t.begin();
    // A turn later it is one turn late, counted from the turn that wrote it, not the three since the turn it is of.
    values = await read(fourth.id);
    expect(values["path.untaken"]).toMatchObject({ count: 1, names: ["Bram"], fields: { held: [{ name: "Bram", perceptions: 1, since: (await castAt(b.t.s, CHAT, null)).replyOf(third.id), turns: 1 }] } });
    expect(values["path.untaken.turns"]?.count).toBe(1);

    // A job of his own agent started after it was written has it in hand while it runs, and once done until the turn after it ended.
    jobs.push({ id: "job-1", plays: "Bram", state: "running", started: 7, ended: null, turn: fourth.id });
    values = await read(fourth.id);
    expect([values["stage.untaken"]?.count, values["path.untaken"]?.count, values["path.untaken.turns"]?.count]).toEqual([0, 0, 0]);
    jobs[0] = { id: "job-1", plays: "Bram", state: "done", started: 7, ended: Number.MAX_SAFE_INTEGER, turn: fourth.id };
    expect((await read(fourth.id))["path.untaken"]?.count).toBe(0);
    // One started before it was written has it not; one that failed has nothing in hand; another character's job is not his.
    for (const job of [
      { id: "job-2", plays: "Bram", state: "running" as const, started: 6, ended: null, turn: fourth.id },
      { id: "job-3", plays: "Bram", state: "failed" as const, started: 7, ended: 8, turn: fourth.id },
      { id: "job-4", plays: "Odile", state: "running" as const, started: 7, ended: null, turn: fourth.id },
    ]) {
      jobs[0] = job;
      expect((await read(fourth.id))["path.untaken"]?.count).toBe(1);
    }
  });

  test("dream.due waits while a job of the character's own agent has what it lived in hand: one run of its agent at a time", async () => {
    const b = await openBench();
    const jobs: JobRead[] = [];
    const facts = castFacts({ ...UNSCENED, jobs: async () => jobs, store: b.t.store, sources: b.t.shelf.reader, onStage: async () => new Map(), playerMind: async () => false });
    const due = async (turn: string) => (await facts.read({ user: USER, chat: CHAT, session: "s-1", turn }, ["dream.due"]))["dream.due"];
    const first = await b.t.begin();
    await b.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }] }, first.id);
    await b.call("perceive", { perceptions: [{ who: "Bram", reach: "whole", content: "The last guest goes up." }] }, first.id);
    await b.t.tie(first);
    const night = await b.t.begin();
    await b.t.writes.run(() => b.t.s.addChanges(night.id, [{ lane: "engine", op: "set", value: { type: "set", entity: "bram", field: "activity", value: "sleep" } }]));
    expect(await due(night.id)).toMatchObject({ count: 1, names: ["Bram"] });
    // His agent's job taking in what he holds, started in this turn: the dream waits for it, while it runs and once done until the turn after.
    jobs.push({ id: "job-1", plays: "Bram", state: "queued", started: 7, ended: null, turn: night.id });
    expect(await due(night.id)).toMatchObject({ count: 0 });
    jobs[0] = { id: "job-1", plays: "Bram", state: "done", started: 7, ended: Number.MAX_SAFE_INTEGER, turn: night.id };
    expect(await due(night.id)).toMatchObject({ count: 0 });
    // One that failed has nothing in hand.
    jobs[0] = { id: "job-1", plays: "Bram", state: "failed", started: 7, ended: 9, turn: night.id };
    expect(await due(night.id)).toMatchObject({ count: 1, names: ["Bram"] });
  });
});

describe("who a session plays, and history owed at a scene's close", () => {
  const onStageOf = (stage: Map<string, string[]>) => async (_scope: unknown, turns: readonly string[]) =>
    new Map(turns.flatMap((t) => (stage.has(t) ? [[t, { who: stage.get(t) ?? [], how: "scene" as const, place: null, time: null }] as const] : [])));

  test("what waits to be taken in counts those a session plays, each row naming it: a principal and a supporting character in no group by their own, a member of a group by its group's; an extra and one not cast by none", async () => {
    const b = await openBench();
    const stage = new Map<string, string[]>();
    const scenes = new Map<string, { id: string; title: string | null }>();
    const closed = new Map<string, { id: string; title: string | null }>();
    const facts = castFacts({ ...UNSCENED, store: b.t.store, sources: b.t.shelf.reader, playerMind: async () => false, onStage: onStageOf(stage), scenes: async (_scope, turns) => ({ of: new Map(turns.map((t) => [t, scenes.get(t) ?? null])), closed }) });
    const read = async (turn: string) => {
      const values = await facts.read({ user: USER, chat: CHAT, session: "s-1", turn }, ["stage.untaken", "path.untaken", "path.untaken.turns", "scene.untaken"]);
      expect(Object.keys(values).filter(key => !CAST_FACT_DEFS.some(def => def.name === key))).toEqual([]);
      return values;
    };
    const first = await b.t.begin();
    const cast = await b.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }, { op: "cast", who: "Odile", as: "supporting", group: "The Hart's Staff" }, { op: "cast", who: "Pell", as: "supporting" }, { op: "cast", who: "Tam", as: "extra" }] }, first.id);
    expect(cast.error).toBeUndefined();
    await b.t.writes.run((db) => addCharacter(db, USER, CHAT, "Quill", 1));
    const ALL = ["Bram", "Odile", "Pell", "Tam", "Quill"];
    stage.set(first.id, ALL);
    scenes.set(first.id, { id: "sc-1", title: "Supper" });
    for (const who of ALL) expect((await b.call("perceive", { perceptions: [{ who, reach: "whole", content: `${who} hears the bell.` }] }, first.id)).error).toBeUndefined();
    const ids = new Map((await charactersOf(b.t.store.db, USER, [CHAT])).map((c) => [c.name, c.id]));
    const rows = [
      { name: "Bram", casting: "principal", session: `@character:${ids.get("Bram")}` },
      { name: "Odile", casting: "supporting", session: "@ensemble:the-hart-s-staff" },
      { name: "Pell", casting: "supporting", session: `@character:${ids.get("Pell")}` },
    ];
    const PLAYED = ["Bram", "Odile", "Pell"];
    const now = await read(first.id);
    expect(now["stage.untaken"]).toMatchObject({ count: 3, names: PLAYED, by: { principal: 1, supporting: 2, extra: 0, uncast: 0 }, namesBy: { principal: ["Bram"], supporting: ["Odile", "Pell"], extra: [], uncast: [] } });
    expect((now["stage.untaken"]?.fields?.held as JsonObject[]).map(({ name, casting, session }) => ({ name, casting, session }))).toEqual(rows);
    // The header picks Bram alone, for both the name and the row.
    const bramRow = `- Bram (principal, played by ${rows[0]?.session}):`;
    const odileRow = "- Odile (supporting, played by @ensemble:the-hart-s-staff):";
    const pellRow = `- Pell (supporting, played by ${rows[2]?.session}):`;
    const picked = told("memory-owed", now, { name: "stage.untaken", groups: ["principal"] });
    expect(picked).not.toContain(odileRow);
    expect(picked).not.toContain(pellRow);
    expect(told("memory-owed", now, { name: "stage.untaken", groups: ["extra"] })).not.toContain(bramRow);
    expect(picked.split("\n").slice(0, 2)).toEqual([
      "These characters were on stage this turn and hold perceptions the session that plays them has not taken in: Bram.",
      `${bramRow} 1 waiting, the oldest of this turn.`,
    ]);
    await b.t.tie(first);

    // The turn after, in another scene: what they hold is of an earlier turn, and once the first scene is closed, of a closed scene.
    const second = await b.t.begin();
    scenes.set(second.id, { id: "sc-2", title: "Morning" });
    const later = await read(second.id);
    expect(later["path.untaken"]).toMatchObject({ count: 3, names: PLAYED, namesBy: { supporting: ["Odile", "Pell"], extra: [], uncast: [] } });
    expect((later["path.untaken"]?.fields?.held as JsonObject[]).map(({ name, casting, session }) => ({ name, casting, session }))).toEqual(rows);
    expect(later["path.untaken.turns"]).toMatchObject({ count: 1, names: PLAYED, by: { principal: 1, supporting: 1, extra: 0, uncast: 0 } });
    expect(told("memory-late", later, { name: "path.untaken.turns", groups: ["principal"] }).split("\n").slice(0, 4)).toEqual([
      "These characters hold perceptions of earlier turns the session that plays them has not taken in, the oldest from 1 turn(s) ago: Bram.",
      `${bramRow} 1 waiting, the oldest of message 1, 1 turn(s) ago.`,
      `${odileRow} 1 waiting, the oldest of message 1, 1 turn(s) ago.`,
      `${pellRow} 1 waiting, the oldest of message 1, 1 turn(s) ago.`,
    ]);
    closed.set("sc-1", { id: "sc-1", title: "Supper" });
    const ended = await read(second.id);
    expect(ended["scene.untaken"]).toMatchObject({ count: 3, names: PLAYED, namesBy: { extra: [], uncast: [] } });
    expect((ended["scene.untaken"]?.fields?.held as JsonObject[]).map(({ name, casting, session, scenes }) => ({ name, casting, session, scenes }))).toEqual(rows.map((r) => ({ ...r, scenes: ["Supper"] })));
    expect(ended["path.untaken.turns"]).toMatchObject({ count: 0, names: [] });
    expect(told("memory-scene-end", ended, { name: "scene.untaken", groups: ["principal", "supporting"] }).split("\n").slice(0, 4)).toEqual([
      "A scene has closed, and these characters still hold perceptions of it that the session that plays them has not taken in: Bram, Odile, Pell.",
      `${bramRow} 1 waiting, of Supper.`,
      `${odileRow} 1 waiting, of Supper.`,
      `${pellRow} 1 waiting, of Supper.`,
    ]);

    // Pell given a group: his group's session plays him from then on.
    await b.call("cast_update", { operations: [{ op: "cast", who: "Pell", as: "supporting", group: "The Hart's Staff" }] }, second.id);
    expect(((await read(second.id))["scene.untaken"]?.fields?.held as JsonObject[]).find((r) => r.name === "Pell")).toMatchObject({ casting: "supporting", session: "@ensemble:the-hart-s-staff" });
  });

  test("a parked principal's session rests: what it holds is in none of the four facts of what waits, and once it plays again it is back", async () => {
    const b = await openBench();
    const stage = new Map<string, string[]>();
    const scenes = new Map<string, { id: string; title: string | null }>();
    const closed = new Map<string, { id: string; title: string | null }>();
    const facts = castFacts({ ...UNSCENED, store: b.t.store, sources: b.t.shelf.reader, playerMind: async () => false, onStage: onStageOf(stage), scenes: async (_scope, turns) => ({ of: new Map(turns.map((t) => [t, scenes.get(t) ?? null])), closed }) });
    const FACTS = ["stage.untaken", "path.untaken", "path.untaken.turns", "scene.untaken"];
    const read = async (turn: string) => {
      const values = await facts.read({ user: USER, chat: CHAT, session: "s-1", turn }, FACTS);
      expect(Object.keys(values).filter(key => !CAST_FACT_DEFS.some(def => def.name === key))).toEqual([]);
      return values;
    };
    const named = (values: Record<string, FactValue>): Record<string, string[] | undefined> => Object.fromEntries(FACTS.map((f) => [f, values[f]?.names]));
    const first = await b.t.begin();
    await b.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }, { op: "cast", who: "Wren", as: "principal" }] }, first.id);
    stage.set(first.id, ["Bram", "Wren"]);
    scenes.set(first.id, { id: "sc-1", title: "Supper" });
    for (const who of ["Bram", "Wren"]) await b.call("perceive", { perceptions: [{ who, reach: "whole", content: `${who} hears the bell.` }] }, first.id);
    expect(named(await read(first.id))["stage.untaken"]).toEqual(["Bram", "Wren"]);
    await b.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal", parked: true }] }, first.id);
    const parked = await read(first.id);
    expect(parked["stage.untaken"]).toMatchObject({ count: 1, names: ["Wren"] });
    expect((parked["stage.untaken"]?.fields?.held as JsonObject[]).map((r) => r.name)).toEqual(["Wren"]);
    await b.t.tie(first);

    const second = await b.t.begin();
    scenes.set(second.id, { id: "sc-2", title: "Morning" });
    const later = await read(second.id);
    expect(named(later)).toMatchObject({ "path.untaken": ["Wren"], "path.untaken.turns": ["Wren"] });
    expect((later["path.untaken"]?.fields?.held as JsonObject[]).map((r) => r.name)).toEqual(["Wren"]);
    closed.set("sc-1", { id: "sc-1", title: "Supper" });
    const ended = await read(second.id);
    expect(ended["scene.untaken"]).toMatchObject({ count: 1, names: ["Wren"] });
    expect((ended["scene.untaken"]?.fields?.held as JsonObject[]).map((r) => r.name)).toEqual(["Wren"]);

    // Unparked, he is counted again in each.
    await b.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal", parked: false }] }, second.id);
    expect(named(await read(second.id))["scene.untaken"]).toEqual(["Bram", "Wren"]);
    closed.clear();
    stage.set(second.id, ["Bram"]);
    expect(named(await read(second.id))).toMatchObject({ "stage.untaken": ["Bram"], "path.untaken": ["Bram", "Wren"], "path.untaken.turns": ["Bram", "Wren"] });
  });

  test("scene.history.owed: who a scene this turn closed names and holds no history entry for its beats; one with an entry, one not in it, and a scene closed in an earlier turn owe nothing", async () => {
    const b = await openBench();
    const facts = castFacts({ ...UNSCENED, store: b.t.store, sources: b.t.shelf.reader, playerMind: async () => false, onStage: async () => new Map(), closedIn: async ({ user, chat }, turn) => scenesClosedIn(b.t.store, user, chat, turn) });
    const read = async (turn: string) => {
      const values = await facts.read({ user: USER, chat: CHAT, session: "s-1", turn }, ["scene.history.owed"]);
      expect(Object.keys(values).filter(key => !CAST_FACT_DEFS.some(def => def.name === key))).toEqual([]);
      return values["scene.history.owed"];
    };
    const story = (turn: TurnRow, writes: StoryWrite[]) => b.t.writes.run(() => writeStory(b.t.store, { user: USER, chat: CHAT, turn: turn.id, by: "author", agent: "author-1", job: null }, writes));
    const first = await b.t.begin();
    await b.call("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }, { op: "cast", who: "Odile", as: "principal" }, { op: "cast", who: "Pell", as: "supporting", group: "The Hart's Staff" }, { op: "cast", who: "Mott", as: "principal" }, { op: "cast", who: "Tam", as: "extra" }] }, first.id);
    await b.t.writes.run((db) => addCharacter(db, USER, CHAT, "Quill", 1));
    const [scene] = await story(first, [{ part: "scene", item: null, value: { title: "Supper", who: ["Bram", "Odile", "Pell", "Tam", "Quill"] } }]);
    const [early] = await story(first, [{ part: "beat", item: null, value: { text: "The plate falls." } }]);
    await b.t.tie(first);
    const second = await b.t.begin();
    const [late] = await story(second, [{ part: "beat", item: null, value: { text: "Bram sweeps it up." } }]);
    expect((await b.call("cast_update", { operations: [{ op: "history", who: "Bram", text: "He swept up the plate.", beats: [late?.item ?? ""] }, { op: "history", who: "Mott", text: "He slept through it.", beats: [early?.item ?? ""] }] }, second.id)).error).toBeUndefined();
    // Before the scene closes, nothing is owed.
    expect(await read(second.id)).toMatchObject({ count: 0, names: [] });
    await story(second, [{ part: "scene", item: scene?.item ?? "", value: { close: true } }]);
    await b.t.tie(second);
    // Bram has his entry; Mott, a principal with one too, was not in it; Odile and Pell owe one, each in their casting. Tam, an extra,
    // and Quill, not cast, are counted, and keep no history: no row is theirs.
    expect(await read(second.id)).toEqual({
      count: 4,
      rowGroups: { held: [["principal"], ["supporting"]] },
      names: ["Odile", "Pell", "Tam", "Quill"],
      by: { principal: 1, supporting: 1, extra: 1, uncast: 1 },
      namesBy: { principal: ["Odile"], supporting: ["Pell"], extra: ["Tam"], uncast: ["Quill"] },
      fields: { held: [{ name: "Odile", casting: "principal", scenes: ["Supper"] }, { name: "Pell", casting: "supporting", scenes: ["Supper"] }] },
    });
    const picked = told("history-owed", { "scene.history.owed": await read(second.id) }, { name: "scene.history.owed", groups: ["principal"] });
    expect(picked).not.toContain("Pell");
    expect(picked.split("\n").slice(0, 2)).toEqual([
      "This turn closed a scene, and these principals who were in it have no entry in their history for it: Odile.",
      "- Odile (principal): Supper",
    ]);
    // An entry naming one of the scene's beats settles it.
    await b.call("cast_update", { operations: [{ op: "history", who: "Odile", text: "She dropped the plate.", beats: [early?.item ?? ""] }] }, second.id);
    expect(await read(second.id)).toMatchObject({ count: 3, names: ["Pell", "Tam", "Quill"] });
    // The turn after owes nothing for a scene the turn before closed.
    const third = await b.t.begin();
    expect(await read(third.id)).toMatchObject({ count: 0, names: [] });
  });
});
