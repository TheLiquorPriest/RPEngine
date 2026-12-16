// Ensembles (plan 3.2.2 §2.1.6): one standing session plays the supporting characters of one group, each member keeping their own
// mind, memories and knowledge. Its own tools act for the one member a call names (`who`); a call that names none, or anyone outside the
// group, writes nothing and is answered with the members' names; a group named as a person is named never acts for that person; a
// character's session goes on as before. Then a whole turn: the Author casts two of one household into a group, both perceive, and one
// `ensemble` session plays them both, given each one's views apart and writing each one's memories under their own name. Every name,
// word and definition here is invented; the definition `ensemble` is this test's own.

import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRef, JsonObject, LoreEntry, LoreHit } from "rp-harness/contract";
import { createFolderHost } from "rp-harness/hosts/folder";
import type { Answer, RecordedRequest, Reply } from "rp-harness/testing/rig";
import { CastRecord, chatLine, findCharacter } from "../../src/cast";
import { membersInPlay, membersNamed, membersOfBrief, nearAt, playedAt } from "../../src/cast/ensemble";
import { castAt } from "../../src/cast/path";
import { addCharacter, bindSource, charactersOf, type Member } from "../../src/cast/record";
import { lorePort } from "../../src/lore/port";
import type { Lore } from "../../src/lore/lore";
import { reachable } from "../../src/iface/reality";
import { SHIPPED_GUIDANCE } from "../../src/iface/texts";
import { placesOf } from "../../src/tree/view";
import { type EventsDeps, givenViews } from "../../src/turn/events";
import { stateSearcher, storySearcher } from "../../src/turn/searchers";
import { CHAT as TURN_CHAT, CONNECTION, openTurnBed, PRESET, settledTurn, type TurnBed, USER as TURN_USER } from "../turn/bed";
import { type Bench, CHAT, dataOf, openBench, texts, USER } from "./rig";

const HOUSEHOLD = "The Harlow Household";
const KEY = "the-harlow-household";
/** An ensemble's agent, as RPH starts one for the household: its `plays` is the group's key. */
const ENSEMBLE: AgentRef = { id: "ensemble-1", definition: "ensemble", plays: KEY };

/** Ada and Bram cast as supporting characters of the household, Odile a principal of none, in a played turn. */
async function household(): Promise<Bench> {
  const b = await openBench();
  const turn = await b.t.begin();
  const cast = await b.play("cast_update", { operations: [{ op: "cast", who: "Ada", as: "supporting", group: HOUSEHOLD }, { op: "cast", who: "Bram", as: "supporting", group: HOUSEHOLD }, { op: "cast", who: "Odile", as: "principal" }] }, turn.id);
  expect(cast.error).toBeUndefined();
  await b.t.tie(turn);
  return b;
}

const idOf = (b: Bench, name: string): string => charactersOf(b.t.db, USER, [CHAT]).find((c) => c.name === name)?.id ?? "";

describe("an ensemble's own tools", () => {
  test("act for the one member who names, each write under that member alone; without who, or naming someone outside the group, nothing is written and the members are named", async () => {
    const b = await household();
    const turn = await b.t.begin();
    const memory = { memories: [{ text: "Bram came in soaked to the knee.", gist: "Bram came in soaked.", weight: 1, who: ["Bram"] }] };
    const before = b.t.record(turn).items.size;
    for (const who of [undefined, "Odile", "Nobody"]) {
      const r = await b.play("remember", { ...memory, ...(who !== undefined ? { who } : {}) }, turn.id, ENSEMBLE);
      expect(r.error).toBe(true);
      expect(texts(r).join(" ")).toContain("The members: Ada, Bram.");
    }
    expect(b.t.record(turn).items.size).toBe(before);

    expect((await b.play("remember", { who: "Ada", ...memory }, turn.id, ENSEMBLE)).error).toBeUndefined();
    expect((await b.play("mind_set", { who: idOf(b, "Bram"), entries: [{ kind: "hiding", text: "Where I was tonight." }] }, turn.id, ENSEMBLE)).error).toBeUndefined();
    await b.t.tie(turn);
    const record = b.t.record();
    expect(record.of(idOf(b, "Ada"), "memory").map((m) => m.fields.text)).toEqual(["Bram came in soaked to the knee."]);
    expect(record.of(idOf(b, "Bram"), "memory")).toEqual([]);
    expect(record.of(idOf(b, "Bram"), "mind").map((m) => m.fields.text)).toEqual(["Where I was tonight."]);
    expect(record.of(idOf(b, "Odile"), "memory")).toEqual([]);

    // Reading and reflecting are one member's too: Ada recalls her own memory, and comes to see what it meant; Bram has nothing of it.
    const later = await b.t.begin();
    const recalled = await b.play("recall", { who: "Ada", cue: "soaked" }, later.id, ENSEMBLE);
    const [mem] = dataOf(recalled).memories as JsonObject[];
    expect(mem).toMatchObject({ text: "Bram came in soaked to the knee." });
    expect(texts(await b.play("recall", { who: "Bram", cue: "soaked" }, later.id, ENSEMBLE))).toEqual(["Nothing comes back for soaked."]);
    const reflected = await b.play("reflect", { who: "Ada", from: [String(mem?.id)], text: "He was at the river again.", gist: "Bram at the river.", about: ["Bram", "the river"] }, later.id, ENSEMBLE);
    expect(reflected.error).toBeUndefined();
    expect(dataOf(reflected).realization).toMatchObject({ text: "He was at the river again.", about: ["Bram", "the river"] });
    // Bram may not reflect on Ada's memory: it is none of his.
    expect((await b.play("reflect", { who: "Bram", from: [String(mem?.id)], text: "Mine.", gist: "Mine." }, later.id, ENSEMBLE)).error).toBe(true);
    expect((await b.play("self_read", { who: "Bram", part: "memories" }, later.id, ENSEMBLE)).error).toBeUndefined();
    expect((await b.play("self_read", { part: "memories" }, later.id, ENSEMBLE)).error).toBe(true);
  });

  test("a group named as a person is named never acts for that person, and a character's own session goes on as before, for itself alone", async () => {
    const b = await openBench();
    const turn = await b.t.begin();
    // Harlow is a principal; the household's group is named Harlow too.
    expect((await b.play("cast_update", { operations: [{ op: "cast", who: "Harlow", as: "principal" }, { op: "cast", who: "Ada", as: "supporting", group: "Harlow" }] }, turn.id)).error).toBeUndefined();
    const group: AgentRef = { id: "ensemble-1", definition: "ensemble", plays: "harlow" };
    for (const args of [{}, { who: "Harlow" }] as JsonObject[]) expect((await b.play("mind_set", { ...args, entries: [{ kind: "want", text: "The farm." }] }, turn.id, group)).error).toBe(true);
    expect(b.t.record(turn).of(idOf(b, "Harlow"), "mind")).toEqual([]);

    // Harlow's own session sends no who, as ever; naming itself is the same; naming anyone else writes nothing.
    const harlow: AgentRef = { id: "harlow-1", definition: "character", plays: "Harlow" };
    expect((await b.play("mind_set", { entries: [{ kind: "want", text: "The farm." }] }, turn.id, harlow)).error).toBeUndefined();
    expect((await b.play("mind_set", { who: "Harlow", entries: [{ kind: "plan", text: "Sell it." }] }, turn.id, harlow)).error).toBeUndefined();
    const other = await b.play("mind_set", { who: "Ada", entries: [{ kind: "plan", text: "Hers." }] }, turn.id, harlow);
    expect(other.error).toBe(true);
    expect(texts(other)[0]).toStartWith("mind_set reads your own record and nobody else's: you are Harlow, and you asked for Ada.");
    // A character's reflect keeps who as the people it is about.
    const recalled = await b.play("remember", { memories: [{ text: "Ada left the gate open.", gist: "Gate open." }] }, turn.id, harlow);
    const id = String(((dataOf(recalled).memories as JsonObject[])[0] as JsonObject).id);
    const reflected = await b.play("reflect", { from: [id], text: "She wants me to see it.", gist: "She wants me to see.", who: ["Ada"] }, turn.id, harlow);
    expect(dataOf(reflected).realization).toMatchObject({ who: ["Ada"] });
    expect(b.t.record(turn).of(idOf(b, "Ada"), "mind")).toEqual([]);
  });
});

describe("what plays names", () => {
  test("a group by its prefixed name or key; a bare word as a character first, then as a group; told the definition, an ensemble's words name a group alone and a character's a character alone", async () => {
    const b = await openBench();
    const turn = await b.t.begin();
    expect((await b.play("cast_update", { operations: [{ op: "cast", who: "Harlow", as: "principal" }, { op: "cast", who: "Ada", as: "supporting", group: "Harlow" }, { op: "cast", who: "Bram", as: "supporting", group: HOUSEHOLD }] }, turn.id)).error).toBeUndefined();
    await b.t.tie(turn);
    const scope = { user: USER, chat: CHAT };
    const harlow = { id: idOf(b, "Harlow"), name: "Harlow" };
    expect(playedAt(b.t.store, scope, `ensemble:${HOUSEHOLD}`)).toMatchObject({ id: KEY, name: HOUSEHOLD });
    expect(playedAt(b.t.store, scope, `ensemble:${KEY}`)).toMatchObject({ id: KEY, name: HOUSEHOLD });
    expect(playedAt(b.t.store, scope, KEY)).toMatchObject({ id: KEY, name: HOUSEHOLD });
    expect(playedAt(b.t.store, scope, "Harlow")).toMatchObject(harlow);
    expect(playedAt(b.t.store, scope, "ensemble:Harlow")).toMatchObject({ id: "harlow", name: "Harlow" });
    expect(playedAt(b.t.store, scope, "Harlow", "ensemble")).toMatchObject({ id: "harlow", name: "Harlow" });
    expect(playedAt(b.t.store, scope, "Harlow", "character")).toMatchObject(harlow);
    expect(playedAt(b.t.store, scope, KEY, "character")).toBeUndefined();
    expect(playedAt(b.t.store, scope, "Odile", "ensemble")).toBeUndefined();

    // Grouped supporting cast routes through castingInForce/sessionOf to their ensemble (and never spawns a rogue character session).
    expect(playedAt(b.t.store, scope, "Bram")).toMatchObject({ id: KEY, name: HOUSEHOLD });
    expect(playedAt(b.t.store, scope, "Bram", "ensemble")).toMatchObject({ id: KEY, name: HOUSEHOLD });
    expect(playedAt(b.t.store, scope, "Bram", "character")).toBeUndefined();
    const previous = playedAt(b.t.store, scope, harlow.id);
    expect(previous?.playedBy).toEqual({ definition: "character", key: `character:${harlow.id}` });
    const group = playedAt(b.t.store, scope, "Bram");
    expect(group?.playedBy).toEqual({ definition: "ensemble", key: `ensemble:${KEY}` });
    expect(group?.membershipRev).toBeTruthy();
    expect(playedAt(b.t.store, scope, `ensemble:${KEY}`)).toEqual(group);
    expect(playedAt(b.t.store, scope, "Bram", "lead")).toBeUndefined();
    expect(playedAt(b.t.store, scope, "Harlow", "lead")).toEqual(harlow);
    expect(playedAt(b.t.store, scope, "character:Harlow", "ensemble")).toBeUndefined();
    expect(playedAt(b.t.store, { ...scope, turn: "missing" }, harlow.id)).toBeUndefined();

    // Extras have no session at all, while ungrouped supporting cast keep their own character session.
    const t2 = await b.t.begin();
    expect((await b.play("cast_update", { operations: [{ op: "cast", who: "Pip", as: "extra" }, { op: "cast", who: "Rowan", as: "supporting" }] }, t2.id)).error).toBeUndefined();
    await b.t.tie(t2);
    expect(playedAt(b.t.store, scope, "Bram")).toEqual(group);
    const regroup = await b.t.begin();
    await b.play("cast_update", { operations: [{ op: "cast", who: "Harlow", as: "supporting", group: HOUSEHOLD }] }, regroup.id);
    await b.t.tie(regroup);
    const after = playedAt(b.t.store, scope, "Harlow");
    expect(after?.playedBy).toEqual(group?.playedBy);
    expect(after?.membershipRev).not.toBe(group?.membershipRev);
    expect(playedAt(b.t.store, scope, previous!.playedBy!.key)).toEqual(after);
    expect(playedAt(b.t.store, scope, `@character:${harlow.id}`)).toEqual(after);
    expect(playedAt(b.t.store, scope, harlow.id, "character")).toBeUndefined();
    expect(playedAt(b.t.store, scope, "Harlow", "ensemble")?.playedBy?.key).toBe("ensemble:harlow");
    expect(playedAt(b.t.store, { ...scope, turn: turn.id }, harlow.id)?.playedBy).toEqual(previous?.playedBy);
    const uncast = await b.t.writes.run((db) => addCharacter(db, USER, CHAT, "Dale", 2));
    expect(playedAt(b.t.store, scope, uncast.id, "character")).toBeUndefined();
    await b.t.writes.run((db) => bindSource(db, USER, harlow.id, { kind: "persona", ref: "persona-2", defines: null }, 3));
    const protectedGroup = playedAt(b.t.store, scope, "Bram");
    expect(protectedGroup?.user).toBe(true);
    expect(protectedGroup?.membershipRev).not.toBe(after?.membershipRev);
    expect(playedAt(b.t.store, scope, KEY, "ensemble")).toEqual(protectedGroup);
    expect(playedAt(b.t.store, scope, "Pip")).toBeUndefined();
    expect(playedAt(b.t.store, scope, "Pip", "character")).toBeUndefined();
    expect(playedAt(b.t.store, scope, "Rowan", "character")).toMatchObject({ id: idOf(b, "Rowan"), name: "Rowan" });
  });

  test("where `played` finds nobody, the names nearest to what was said: the groups' names and keys for an ensemble, the characters' for another definition, as many as the chat's near matches say", async () => {
    const b = await household();
    const scope = { user: USER, chat: CHAT };
    const near = { nearMatches: 3, nearDistance: 0.25 };
    // A group named one letter off: its name and its key, the prefix that marks a group changing nothing.
    expect(nearAt(b.t.store, scope, "ensemble", "The Harlow Househod", near).sort()).toEqual([HOUSEHOLD, KEY].sort());
    expect(nearAt(b.t.store, scope, "ensemble", "ensemble:The Harlow Househod", near).sort()).toEqual([HOUSEHOLD, KEY].sort());
    // A character named one letter off: the cast's names, nearest first, no more than the settings list.
    expect(nearAt(b.t.store, scope, "character", "Adaa", near)).toHaveLength(3);
    expect(nearAt(b.t.store, scope, "character", "Adaa", near)[0]).toBe("Ada");
    expect(nearAt(b.t.store, scope, "character", "Adaa", { ...near, nearMatches: 1 })).toEqual(["Ada"]);
    expect(nearAt(b.t.store, scope, "character", "Adaa", { ...near, nearMatches: 0 })).toEqual([]);
    // No chat, no names.
    expect(nearAt(b.t.store, { user: USER }, "character", "Adaa", near)).toEqual([]);
  });
});

describe("the lore and the folder of an ensemble", () => {
  test("its reader reads what at least one member may know, each entry marked with the members who may, and searches as them all", async () => {
    const entry = (id: string, text: string): LoreEntry => ({ id, source: "Harbour book", title: id, keys: [], text });
    const known: Record<string, LoreEntry[]> = { ada: [entry("e-1", "The well is dry."), entry("e-2", "The key is under the stone.")], bram: [entry("e-1", "The well is dry."), entry("e-2", "The key is [secret].")] };
    const hits: Record<string, LoreHit[]> = { ada: [{ id: "e-2", source: "Harbour book", title: "e-2", snippet: "key", how: "words" }], bram: [{ id: "e-3", source: "Harbour book", title: "e-3", snippet: "boat", how: "words" }, { id: "e-2", source: "Harbour book", title: "e-2", snippet: "key", how: "words" }] };
    const lore = { readAs: async (_at: unknown, plays: string, ids: readonly string[]) => (known[plays] ?? []).filter((e) => ids.includes(e.id)), searchAs: async (_at: unknown, plays: string) => hits[plays] ?? [], read: async () => [], search: async () => [], activated: async () => [] } as unknown as Lore;
    const port = lorePort(lore, undefined, (_scope, reader) => (reader.definition === "ensemble" ? [{ id: "ada", name: "Ada" }, { id: "bram", name: "Bram" }] : null));
    const scope = { user: USER, chat: CHAT, session: "s-1" };
    const read = await port.read(scope, ["e-1", "e-2", "e-9"], ENSEMBLE);
    expect(read.map((e) => [e.id, e.text, e.knowing])).toEqual([
      ["e-1", "The well is dry.", { by: "characters", names: ["Ada", "Bram"] }],
      ["e-2", "The key is under the stone.", { by: "characters", names: ["Ada"] }],
      ["e-2", "The key is [secret].", { by: "characters", names: ["Bram"] }],
    ]);
    expect((await port.search(scope, { text: "key boat" }, ENSEMBLE)).map((h) => h.id)).toEqual(["e-2", "e-3"]);
    // A character's reader reads as that character, as ever.
    expect((await port.read(scope, ["e-2"], { id: "ada-1", definition: "character", plays: "ada" }))[0]?.text).toBe("The key is under the stone.");
  });

  test("its agent writes in its group's own folder alone, which every agent that plays no one reaches too", () => {
    const scope = { user: USER, chat: CHAT, session: "s-1", turn: "t-1" };
    const own = placesOf(scope, "001-t-1", { definition: "ensemble", ensemble: KEY });
    expect(own.writable).toEqual([`workspace/ensembles/${KEY}/`]);
    expect(own.reads).toEqual([`workspace/ensembles/${KEY}/`]);
    expect(placesOf(scope, "001-t-1", { definition: "ensemble", ensemble: null }).writable).toEqual([]);
    expect(placesOf(scope, "001-t-1", { definition: "character", character: "ada" }).writable).toEqual(["workspace/cast/ada/"]);
    expect(placesOf(scope, "001-t-1", { definition: "keeper" }).writable).toContain("workspace/ensembles/");
  });
});

// ---------------------------------------------------------------- the members' views, as the shipped ensemble is given them

describe("the members' views", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** What RPE gives the household's session by each name, read through the shipped guidance as the shipped level of a folder host, its definition holding self_read. */
  async function given(b: Bench, refs: string[], task: string): Promise<Map<string, string | null>> {
    const dir = mkdtempSync(join(tmpdir(), "rpe-ensemble-views-"));
    dirs.push(dir);
    cpSync(SHIPPED_GUIDANCE, join(dir, "files", "defaults"), { recursive: true });
    mkdirSync(join(dir, "files", "chats", "hero", CHAT), { recursive: true });
    mkdirSync(join(dir, "host", "chats", CHAT), { recursive: true });
    writeFileSync(join(dir, "host", "chats", CHAT, "chat.json"), JSON.stringify({ character: "hero" }));
    const host = await createFolderHost({ dir, user: USER });
    const quiet = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
    const deps = { store: b.t.store, files: host.files, sources: b.t.shelf.reader, tools: async () => ["self_read"], log: quiet } as unknown as EventsDeps;
    const out = await givenViews(deps, { user: USER, chat: CHAT, session: "s-1" }, ENSEMBLE, refs, { task });
    return new Map(out.map(({ ref, text }) => [ref, text]));
  }

  test("the rest of the group is a line each only beside what reached a member or waits; a member's mind past its size names the member in the call that reads the rest", async () => {
    const b = await household();
    const turn = await b.t.begin();
    // More on Ada's mind than the shipped size hands whole.
    const long = "The back stairs creak on the fourth step, and she has counted every night who climbs them after the lamps are out. ".repeat(6);
    const set = await b.play("mind_set", { who: "Ada", entries: Array.from({ length: 10 }, (_, i) => ({ kind: "attention", text: `THING-${i} ${long}` })) }, turn.id, ENSEMBLE);
    expect(set.error).toBeUndefined();
    expect(texts(set).at(-1)).toMatch(/^Ada's mind now holds 10 things, \d+ tokens; this call added 10\.$/);
    // Cole, of the household too, is not here, and what reached him waits.
    expect((await b.play("cast_update", { operations: [{ op: "cast", who: "Cole", as: "supporting", group: HOUSEHOLD }] }, turn.id)).error).toBeUndefined();
    expect((await b.play("perceive", { perceptions: [{ who: "Cole", reach: "whole", content: "A lantern by the river." }] }, turn.id)).error).toBeUndefined();
    await b.t.tie(turn);

    const views = await given(b, ["cast:members(mind)", "cast:members(relationships:present)", "cast:members(perceived-since)"], "Ada answers the door.");
    const mind = views.get("cast:members(mind)") ?? "";
    expect(mind).toContain("## Ada");
    expect(mind).toMatch(/^Set down earlier, and not shown whole here: \d+ things?, \d+ tokens\. self_read reads them: who Ada, part mind; with an id, that one whole\.$/m);
    expect(mind).toContain("THING-9");
    expect(mind).not.toContain("The rest of");
    expect(views.get("cast:members(relationships:present)") ?? "").not.toContain("The rest of");
    // Beside what reached Ada, every other member is a line, with what of theirs waits.
    const since = views.get("cast:members(perceived-since)") ?? "";
    expect(since).toContain(`## The rest of ${HOUSEHOLD}`);
    expect(since).toContain("- Cole (1 perception waits to be taken in)");
  });
});

// ---------------------------------------------------------------- one session plays the household

/** This test's own ensemble: a standing session of the cast, its members' views each stretch, its own tools taking who. */
const ENSEMBLE_DEFINITION = `---
name: ensemble
description: The supporting characters of one group, each in their own mind.
model: default
tier: cast
lane: cast
standing: true
tools: [recall, remember, reflect, dream, mind_set, relate, self_read]
opening:
  - cast:members(base)
given:
  - cast:members(perceived-since, present, relationships:present)
  - index:known-to-self
  - "first:cast:members(mind, outline)"
---
You play each member of your group as themselves, knowing only what that one has lived.
`;

const ADA = "Ada Harlow";
const BRAM = "Bram Harlow";

const calling = (call: string, args: JsonObject, intent?: string): Reply => ({ pieces: [...(intent !== undefined ? [{ text: `<intent>${intent}</intent>` }] : []), { call, args }] });

const AUTHOR: Reply[] = [
  calling("cast_update", { operations: [{ op: "cast", who: ADA, as: "supporting", group: HOUSEHOLD }, { op: "cast", who: BRAM, as: "supporting", group: HOUSEHOLD }] }, "Ask the household what they make of the knock."),
  calling("story_record", { operations: [{ op: "scene", new: true, title: "Supper", place: "the kitchen", who: [ADA, BRAM] }] }),
  calling("perceive", {
    perceptions: [
      { who: ADA, moment: "At the stove", reach: "whole", content: "PERCEIVED-ADA A knock at the back door, three slow raps.", knows: ["Someone knocked at the back door."] },
      { who: BRAM, moment: "In the yard", reach: "whole", content: "PERCEIVED-BRAM A lantern moving by the river.", knows: ["Someone is by the river."] },
    ],
  }),
  calling("delegate", { agent: "ensemble", plays: `ensemble:${HOUSEHOLD}`, brief: "BRIEF-E1 The player knocks again. What do Ada and Bram do?" }),
  { pieces: [{ text: "<reply>Ada wipes her hands; Bram keeps his eyes on the yard.</reply>" }] },
];

/** The ensemble's calls, in order: one with no who, then one memory each, under each one's own name. */
const PLAYED: Reply[] = [
  calling("remember", { memories: [{ text: "Nobody's.", gist: "Nobody's." }] }),
  calling("remember", { who: ADA, memories: [{ text: "Three slow raps at the back door, like Father used to.", gist: "Father's knock at the door." }] }),
  calling("remember", { who: BRAM, memories: [{ text: "A lantern by the river, where no one should be.", gist: "A lantern by the river." }] }),
  { pieces: [{ text: "ENSEMBLE-ANSWER Ada goes to the door; Bram says nothing of the river." }] },
];

describe("one session plays the household", () => {
  let bed: TurnBed | undefined;
  afterEach(async () => {
    await bed?.close();
    bed = undefined;
  });

  test("two of one household in one group: one ensemble session keyed by the group plays both, given each one's views apart, and each one's memory is written under their own name", async () => {
    const asked: string[] = [];
    let handed: RecordedRequest | undefined;
    const keys: (string | undefined)[] = [];
    const route: Answer = (request: RecordedRequest) => {
      if (request.tools.some((t) => t.name === "remember")) {
        handed ??= request;
        asked.push(JSON.stringify(request.messages));
        return PLAYED.shift() ?? { pieces: [{ text: "Done." }] };
      }
      return AUTHOR.shift() ?? { pieces: [{ text: "Done." }] };
    };
    const b = (bed = await openTurnBed({
      contextWindow: 200_000,
      off: ["rules/unsourced", "rules/turn-unrecorded", "rules/perceptions-owed", "rules/perceptions-missing", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"],
      answers: Array.from({ length: 30 }, () => route),
      areas: () => [{ name: "keys", fills: { views: async (_scope, agent) => (agent.definition === "ensemble" && keys.push(agent.key), null) } }],
    }));
    await mkdir(join(b.app.paths.files, ".agents", "author"), { recursive: true });
    await writeFile(join(b.app.paths.files, ".agents", "author", "tools.yml"), 'tools:\n  cast_update: "held"\n  perceive: "held"\n', "utf8");
    await writeFile(join(b.app.paths.files, ".agents", "author", "permissions.yml"), 'records:\n  cast: "yes"\n', "utf8");

    b.host.send(TURN_CHAT, "I knock at the back door.");
    const out = await b.host.generate({ chat: TURN_CHAT, connection: CONNECTION, preset: PRESET });
    expect(out.error).toBeNull();
    await settledTurn(b, out.generationId ?? "");

    // One session, keyed by the group, played both.
    expect([...new Set(keys)]).toEqual([`ensemble:${KEY}`]);
    const [first, second] = asked;
    // Its stretch is given each member's views apart, under each one's name, each from what that one perceived.
    expect(first).toContain(`## ${ADA}`);
    expect(first).toContain(`## ${BRAM}`);
    expect(first).toContain(`What has reached ${ADA} that they have not taken in`);
    expect(first).toContain("PERCEIVED-ADA");
    expect(first).toContain("PERCEIVED-BRAM");
    // Its own tools that a character is handed without who are handed to it with who, in the words of its own files.
    for (const name of ["recall", "remember", "dream", "mind_set", "relate"]) {
      const tool = handed?.tools.find((t) => t.name === name);
      const schema: object | undefined = tool?.parameters;
      expect(schema !== undefined && "properties" in schema && typeof schema.properties === "object" && schema.properties !== null ? Object.keys(schema.properties) : []).toContain("who");
      expect(JSON.stringify(tool?.parameters)).toContain("The member this is for, by name: every call names one.");
    }
    // A call that names no member is answered with the members' names, and writes nothing.
    expect(second).toContain(`The members: ${ADA}, ${BRAM}.`);
    // Each memory is under its own member's name, and none under the other's.
    const u = b.turns.store.user(TURN_USER);
    const chats = chatLine(u, TURN_CHAT);
    const ada = findCharacter(b.turns.store.db, TURN_USER, chats, ADA)?.id ?? "";
    const bram = findCharacter(b.turns.store.db, TURN_USER, chats, BRAM)?.id ?? "";
    const record = CastRecord.read(b.turns.store, TURN_USER, castAt(u, TURN_CHAT, null));
    expect(record.of(ada, "memory").map((m) => m.fields.gist)).toEqual(["Father's knock at the door."]);
    expect(record.of(bram, "memory").map((m) => m.fields.gist)).toEqual(["A lantern by the river."]);
    expect(JSON.stringify(b.model.requests.at(-1)?.messages)).toContain("ENSEMBLE-ANSWER");
  }, 120_000);
});

// ---------------------------------------------------------------- a group named as a person is named

/** The group's name, and a principal whose name is the group's key, as the cast finds a name: the two are one word to the lookups. */
const VANE_GROUP = "Harlow Vane";
const VANE_KEY = "harlow-vane";
const VANE = "Harlow-Vane";
const ADA_VANE = "Ada Vane";

describe("a group whose key is a character's name", () => {
  let bed: TurnBed | undefined;
  afterEach(async () => {
    await bed?.close();
    bed = undefined;
  });

  test("reaches nothing of that character: not its realities, not what the gap check finds of it, not its name on the thinking, not its jobs", async () => {
    const author: Reply[] = [
      calling("cast_update", { operations: [{ op: "cast", who: VANE, as: "principal" }, { op: "cast", who: ADA_VANE, as: "supporting", group: VANE_GROUP }] }, "Ask the household."),
      calling("story_record", { operations: [{ op: "scene", new: true, title: "NETLOFT mending", place: "the net loft", who: [VANE] }] }),
      calling("delegate", { agent: "ensemble", plays: `ensemble:${VANE_GROUP}`, brief: "BRIEF-V1 What does Ada do?" }),
      { pieces: [{ text: "<reply>Ada folds the net.</reply>" }] },
    ];
    const route: Answer = (request: RecordedRequest) => (request.tools.some((t) => t.name === "remember") ? { pieces: [{ thinking: "ENSEMBLE-THINKS about the net." }, { text: "Ada folds the net." }] } : (author.shift() ?? { pieces: [{ text: "Done." }] }));
    const b = (bed = await openTurnBed({ contextWindow: 200_000, off: ["rules/unsourced", "rules/turn-unrecorded", "rules/perceptions-owed", "rules/perceptions-missing", "rules/memory-owed", "rules/memory-late", "rules/memory-scene-end"], answers: Array.from({ length: 30 }, () => route) }));
    await mkdir(join(b.app.paths.files, ".agents", "author"), { recursive: true });
    await writeFile(join(b.app.paths.files, ".agents", "author", "tools.yml"), 'tools:\n  cast_update: "held"\n  perceive: "held"\n', "utf8");
    await writeFile(join(b.app.paths.files, ".agents", "author", "permissions.yml"), 'records:\n  cast: "yes"\n', "utf8");
    b.host.send(TURN_CHAT, "I watch them mend the nets.");
    const out = await b.host.generate({ chat: TURN_CHAT, connection: CONNECTION, preset: PRESET });
    expect(out.error).toBeNull();
    const turn = await settledTurn(b, out.generationId ?? "");

    const store = b.turns.store;
    const u = store.user(TURN_USER);
    const vane = findCharacter(store.db, TURN_USER, chatLine(u, TURN_CHAT), VANE);
    expect(vane).not.toBeNull();
    const group: AgentRef = { id: "ensemble-1", definition: "ensemble", plays: VANE_KEY };
    const character: AgentRef = { id: "vane-1", definition: "character", plays: VANE };
    const scope = { user: TURN_USER, chat: TURN_CHAT, session: "s-1", turn: turn.id };

    // The realities: the person its key would name is never asked after, and the group reaches the scene's reality alone.
    const asked: string[] = [];
    const state = u.headState(TURN_CHAT).state;
    const reacher = (agent: AgentRef) => ({ scope, agent, deps: { person: (_at: unknown, plays: string) => (asked.push(plays), null), env: { worlds: store.env.worlds } } });
    expect(reachable(state, reacher(group)).every((r) => r.scene)).toBe(true);
    expect(asked).toEqual([]);

    // The gap check: the scene that names the principal is found for the principal, and nothing of it for the group.
    const deps = { store, personPlayed: () => ({ id: vane?.person ?? "", name: VANE }), snippet: async () => 200 };
    const found = async (reader: AgentRef): Promise<number> => (await storySearcher(deps).search(scope, { topic: "the loft", terms: ["NETLOFT"], limit: 10, reader })).length + (await stateSearcher(deps).search(scope, { topic: "the loft", terms: [VANE], limit: 10, reader })).length;
    expect(await found(character)).toBeGreaterThan(0);
    expect(await found(group)).toBe(0);

    // The thinking: its heading names the group, never the principal.
    const kept = b.db.rows("SELECT extra FROM messages").map((r) => String(r.extra)).join("\n");
    expect(kept).toContain(`The ${VANE_GROUP} thinks:`);
    expect(kept).not.toContain(`The ${VANE} thinks:`);

    // Its jobs: one the group's session runs is no job of the principal's.
    const job = await b.turns.harness.jobs.start(scope, { agent: "ensemble", brief: "BRIEF-V2 Ada sleeps on it.", plays: VANE_KEY });
    expect("refused" in job).toBe(false);
    const id = "refused" in job ? "" : job.id;
    await b.until("the group's job to end", async () => (await b.turns.harness.jobs.list({ user: TURN_USER, chat: TURN_CHAT })).jobs.find((j) => j.id === id && j.ended !== undefined));
    const jobs = await b.turns.castJobs({ user: TURN_USER, chat: TURN_CHAT }, 0);
    expect(jobs.find((j) => j.id === id)?.plays).toBeNull();
  }, 120_000);
});

describe("the members words name", () => {
  const member = (id: string, name: string): Member => ({ character: { id, name } as Member["character"], as: "supporting", pinned: false, line: null, group: "The Lamp", parked: false });
  const ASH = member("c-ash", "Ash Corran");
  const CORRAN = member("c-corran", "Corran");
  const MARK = member("c-mark", "Mark");
  const lamp = { members: [ASH, CORRAN, MARK] };
  const names = (ms: readonly Member[]): string[] => ms.map((m) => m.character.name);
  /** The group's brief as `in_order_members` lays it out, by its shape: words of its own around the names. */
  const line = (list: string): string => `Put the records of these members of your group in order: ${list}. Then mark each filed, and settle their mind.`;

  test("the longest name first, each stretch of words taken once: a name inside another's is named only where it stands alone", () => {
    expect(names(membersNamed(lamp.members, ["Ash Corran"]))).toEqual(["Ash Corran"]);
    expect(names(membersNamed(lamp.members, ["Ash Corran, Corran"]))).toEqual(["Ash Corran", "Corran"]);
    expect(names(membersNamed(lamp.members, ["Ash Corran waits; Ash Corran Ash Corran again."]))).toEqual(["Ash Corran"]);
    expect(names(membersNamed(lamp.members, ["Ash Corran and Corran"]))).toEqual(["Ash Corran", "Corran"]);
    expect(names(membersNamed(lamp.members, ["c-corran"]))).toEqual(["Corran"]);
    // A turn's stretch: those on stage, and those its words name, the same way.
    expect(names(membersInPlay(lamp, ["Mark"], ["Ash Corran waits by the lamp."]))).toEqual(["Ash Corran", "Mark"]);
  });

  test("a group's job is for the members in the stretch of its brief that is the names, and none its other words name; where the line no longer fits, the whole brief", () => {
    expect(names(membersOfBrief(lamp, line("Ash Corran"), line))).toEqual(["Ash Corran"]);
    expect(names(membersOfBrief(lamp, line("Ash Corran, Mark"), line))).toEqual(["Ash Corran", "Mark"]);
    // Read by the whole brief, "mark each filed" would name Mark: the stretch of the names does not.
    expect(names(membersOfBrief(lamp, line("Corran"), line))).toEqual(["Corran"]);
    // Words that are not the line: the whole brief, longest name first.
    expect(names(membersOfBrief(lamp, "Look after Ash Corran today.", line))).toEqual(["Ash Corran"]);
    expect(names(membersOfBrief(lamp, "Look after Ash Corran today.", null))).toEqual(["Ash Corran"]);
    expect(membersOfBrief(lamp, line("Nobody Here"), line)).toEqual([]);
  });
});
