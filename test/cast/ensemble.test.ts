// Ensembles (plan 3.2.2 §2.1.6): one standing session plays the supporting characters of one group, each member keeping their own
// mind, memories and knowledge. Its own tools act for the one member a call names (`who`); a call that names none, or anyone outside the
// group, writes nothing and is answered with the members' names; a group named as a person is named never acts for that person; a
// character's session goes on as before. Then a whole turn: the Author casts two of one household into a group, both perceive, and one
// `ensemble` session plays them both, given each one's views apart and writing each one's memories under their own name. Every name,
// word and definition here is invented; the definition `ensemble` is this test's own.

import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRef, LoreEntry, LoreHit } from "../../src/shared/host-contracts";
import type { JsonObject } from "rp-harness/contracts";
import { guidanceFiles } from "../tree/fixtures";
import { membersInPlay, membersNamed, membersOfBrief, nearAt, playedAt } from "../../src/cast/ensemble";
import { addCharacter, bindSource, charactersOf, type Member } from "../../src/cast/record";
import { lorePort } from "../../src/lore/port";
import type { Lore } from "../../src/lore/lore";
import { SHIPPED_GUIDANCE } from "../../src/iface/texts";
import { placesOf } from "../../src/tree/view";
import { type EventsDeps, givenViews } from "../../src/turn/events";
import { inventedWorld } from "../store/fixtures";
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

const idOf = async (b: Bench, name: string): Promise<string> => (await charactersOf(b.t.db, USER, [CHAT])).find((c) => c.name === name)?.id ?? "";

describe("an ensemble's own tools", () => {
  test("act for the one member who names, each write under that member alone; without who, or naming someone outside the group, nothing is written and the members are named", async () => {
    const b = await household();
    const turn = await b.t.begin();
    const memory = { memories: [{ text: "Bram came in soaked to the knee.", gist: "Bram came in soaked.", weight: 1, who: ["Bram"] }] };
    const before = (await b.t.record(turn)).items.size;
    for (const who of [undefined, "Odile", "Nobody"]) {
      const r = await b.play("remember", { ...memory, ...(who !== undefined ? { who } : {}) }, turn.id, ENSEMBLE);
      expect(r.error).toBe(true);
      expect(texts(r).join(" ")).toContain("The members: Ada, Bram.");
    }
    expect((await b.t.record(turn)).items.size).toBe(before);

    expect((await b.play("remember", { who: "Ada", ...memory }, turn.id, ENSEMBLE)).error).toBeUndefined();
    expect((await b.play("mind_set", { who: await idOf(b, "Bram"), entries: [{ kind: "hiding", text: "Where I was tonight." }] }, turn.id, ENSEMBLE)).error).toBeUndefined();
    await b.t.tie(turn);
    const record = await b.t.record();
    expect(record.of(await idOf(b, "Ada"), "memory").map((m) => m.fields.text)).toEqual(["Bram came in soaked to the knee."]);
    expect(record.of(await idOf(b, "Bram"), "memory")).toEqual([]);
    expect(record.of(await idOf(b, "Bram"), "mind").map((m) => m.fields.text)).toEqual(["Where I was tonight."]);
    expect(record.of(await idOf(b, "Odile"), "memory")).toEqual([]);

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
});

describe("what plays names", () => {
  test("a group by its prefixed name or key; a bare word as a character first, then as a group; told the definition, an ensemble's words name a group alone and a character's a character alone", async () => {
    const b = await openBench();
    const turn = await b.t.begin();
    expect((await b.play("cast_update", { operations: [{ op: "cast", who: "Harlow", as: "principal" }, { op: "cast", who: "Ada", as: "supporting", group: "Harlow" }, { op: "cast", who: "Bram", as: "supporting", group: HOUSEHOLD }] }, turn.id)).error).toBeUndefined();
    await b.t.tie(turn);
    const scope = { user: USER, chat: CHAT };
    const harlow = { id: await idOf(b, "Harlow"), name: "Harlow" };
    expect(await playedAt(b.t.store, scope, `ensemble:${HOUSEHOLD}`)).toMatchObject({ id: KEY, name: HOUSEHOLD });
    expect(await playedAt(b.t.store, scope, `ensemble:${KEY}`)).toMatchObject({ id: KEY, name: HOUSEHOLD });
    expect(await playedAt(b.t.store, scope, KEY)).toMatchObject({ id: KEY, name: HOUSEHOLD });
    expect(await playedAt(b.t.store, scope, "Harlow")).toMatchObject(harlow);
    expect(await playedAt(b.t.store, scope, "ensemble:Harlow")).toMatchObject({ id: "harlow", name: "Harlow" });
    expect(await playedAt(b.t.store, scope, "Harlow", "ensemble")).toMatchObject({ id: "harlow", name: "Harlow" });
    expect(await playedAt(b.t.store, scope, "Harlow", "character")).toMatchObject(harlow);
    expect(await playedAt(b.t.store, scope, KEY, "character")).toBeUndefined();
    expect(await playedAt(b.t.store, scope, "Odile", "ensemble")).toBeUndefined();

    // Grouped supporting cast routes through castingInForce/sessionOf to their ensemble (and never spawns a rogue character session).
    expect(await playedAt(b.t.store, scope, "Bram")).toMatchObject({ id: KEY, name: HOUSEHOLD });
    expect(await playedAt(b.t.store, scope, "Bram", "ensemble")).toMatchObject({ id: KEY, name: HOUSEHOLD });
    expect(await playedAt(b.t.store, scope, "Bram", "character")).toBeUndefined();
    const previous = await playedAt(b.t.store, scope, harlow.id);
    expect(previous?.playedBy).toEqual({ definition: "character", key: `character:${harlow.id}` });
    const group = await playedAt(b.t.store, scope, "Bram");
    expect(group?.playedBy).toEqual({ definition: "ensemble", key: `ensemble:${KEY}` });
    expect(group?.membershipRev).toBeTruthy();
    expect(await playedAt(b.t.store, scope, `ensemble:${KEY}`)).toEqual(group);
    expect(await playedAt(b.t.store, scope, "Bram", "lead")).toBeUndefined();
    expect(await playedAt(b.t.store, scope, "Harlow", "lead")).toEqual(harlow);
    expect(await playedAt(b.t.store, scope, "character:Harlow", "ensemble")).toBeUndefined();
    expect(await playedAt(b.t.store, { ...scope, turn: "missing" }, harlow.id)).toBeUndefined();

    // Extras have no session at all, while ungrouped supporting cast keep their own character session.
    const t2 = await b.t.begin();
    expect((await b.play("cast_update", { operations: [{ op: "cast", who: "Pip", as: "extra" }, { op: "cast", who: "Rowan", as: "supporting" }] }, t2.id)).error).toBeUndefined();
    await b.t.tie(t2);
    expect(await playedAt(b.t.store, scope, "Bram")).toEqual(group);
    const regroup = await b.t.begin();
    await b.play("cast_update", { operations: [{ op: "cast", who: "Harlow", as: "supporting", group: HOUSEHOLD }] }, regroup.id);
    await b.t.tie(regroup);
    const after = await playedAt(b.t.store, scope, "Harlow");
    expect(after?.playedBy).toEqual(group?.playedBy);
    expect(after?.membershipRev).not.toBe(group?.membershipRev);
    expect(await playedAt(b.t.store, scope, previous!.playedBy!.key)).toEqual(after);
    expect(await playedAt(b.t.store, scope, `@character:${harlow.id}`)).toEqual(after);
    expect(await playedAt(b.t.store, scope, harlow.id, "character")).toBeUndefined();
    expect((await playedAt(b.t.store, scope, "Harlow", "ensemble"))?.playedBy?.key).toBe("ensemble:harlow");
    expect((await playedAt(b.t.store, { ...scope, turn: turn.id }, harlow.id))?.playedBy).toEqual(previous?.playedBy);
    const uncast = await b.t.writes.run((db) => addCharacter(db, USER, CHAT, "Dale", 2));
    expect(await playedAt(b.t.store, scope, uncast.id, "character")).toBeUndefined();
    await b.t.writes.run((db) => bindSource(db, USER, harlow.id, { kind: "persona", ref: "persona-2", defines: null }, 3));
    const protectedGroup = await playedAt(b.t.store, scope, "Bram");
    expect(protectedGroup?.user).toBe(true);
    expect(protectedGroup?.membershipRev).not.toBe(after?.membershipRev);
    expect(await playedAt(b.t.store, scope, KEY, "ensemble")).toEqual(protectedGroup);
    expect(await playedAt(b.t.store, scope, "Pip")).toBeUndefined();
    expect(await playedAt(b.t.store, scope, "Pip", "character")).toBeUndefined();
    expect(await playedAt(b.t.store, scope, "Rowan", "character")).toMatchObject({ id: await idOf(b, "Rowan"), name: "Rowan" });
  });

  test("where `played` finds nobody, the names nearest to what was said: the groups' names and keys for an ensemble, the characters' for another definition, as many as the chat's near matches say", async () => {
    const b = await household();
    const scope = { user: USER, chat: CHAT };
    const near = { nearMatches: 3, nearDistance: 0.25 };
    // A group named one letter off: its name and its key, the prefix that marks a group changing nothing.
    expect((await nearAt(b.t.store, scope, "ensemble", "The Harlow Househod", near)).sort()).toEqual([HOUSEHOLD, KEY].sort());
    expect((await nearAt(b.t.store, scope, "ensemble", "ensemble:The Harlow Househod", near)).sort()).toEqual([HOUSEHOLD, KEY].sort());
    // A character named one letter off: the cast's names, nearest first, no more than the settings list.
    expect(await nearAt(b.t.store, scope, "character", "Adaa", near)).toHaveLength(3);
    expect((await nearAt(b.t.store, scope, "character", "Adaa", near))[0]).toBe("Ada");
    expect(await nearAt(b.t.store, scope, "character", "Adaa", { ...near, nearMatches: 1 })).toEqual(["Ada"]);
    expect(await nearAt(b.t.store, scope, "character", "Adaa", { ...near, nearMatches: 0 })).toEqual([]);
    // No chat, no names.
    expect(await nearAt(b.t.store, { user: USER }, "character", "Adaa", near)).toEqual([]);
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
  async function given(b: Bench, refs: string[], task: string, agent: AgentRef = ENSEMBLE): Promise<Map<string, string | null>> {
    const dir = mkdtempSync(join(tmpdir(), "rpe-ensemble-views-"));
    dirs.push(dir);
    cpSync(SHIPPED_GUIDANCE, join(dir, "files", "defaults"), { recursive: true });
    mkdirSync(join(dir, "files", "chats", "hero", CHAT), { recursive: true });
    mkdirSync(join(dir, "host", "chats", CHAT), { recursive: true });
    writeFileSync(join(dir, "host", "chats", CHAT, "chat.json"), JSON.stringify({ character: "hero" }));
    const files = guidanceFiles(dir, USER);
    const quiet = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined };
    const deps = { store: b.t.store, files, sources: b.t.shelf.reader, tools: async () => ["self_read"], log: quiet } as unknown as EventsDeps;
    const out = await givenViews(deps, { user: USER, chat: CHAT, session: "s-1" }, agent, refs, { task });
    return new Map(out.map(({ ref, text }) => [ref, text]));
  }

  test("cast:self(stakes) gives the latest two active intentions, active conditions and coin, and only ties on stage", async () => {
    const world = inventedWorld();
    world.realism.levels.sheets = 4;
    world.entities.wren!.fields.conditions = [{ id: "cold", label: "Old chill", until: 0 }, { id: "hurt", label: "Sprained ankle" }];
    const b = await openBench({}, world);
    const wren = { id: "wren-1", definition: "character", plays: "Wren" };
    const turn = await b.t.begin();
    expect((await b.play("cast_update", { operations: [{ op: "cast", who: "Wren", as: "principal" }] }, turn.id)).error).toBeUndefined();
    const added = await b.play("mind_set", { entries: [
      { kind: "want", text: "Keep the job" }, { kind: "plan", text: "Read the ledger" },
      { kind: "plan", text: "Leave before dusk" }, { kind: "want", text: "Close the door" },
    ] }, turn.id, wren);
    const entries = dataOf(added).entries as JsonObject[];
    expect((await b.play("mind_set", { entries: [
      { id: entries[0]!.id, text: "Keep\n  the wages" }, { id: entries[3]!.id, drop: true },
      { kind: "hiding", text: "False seal" },
    ] }, turn.id, wren)).error).toBeUndefined();
    expect((await b.play("relate", { relationships: [
      { with: "Odile", text: "She knows the route" }, { with: "Bram", text: "He owes me the toll" },
    ] }, turn.id, wren)).error).toBeUndefined();
    await b.t.tie(turn);
    const ref = "cast:self(stakes)";
    const views = await given(b, [ref], "Odile sent a note.", wren);
    expect(views.get(ref)?.split("\n")).toEqual([
      "### What is on the line for you right now",
      "- Your stakes: Keep the wages · Leave before dusk",
      "- Material pressure: Sprained ankle · $12.00",
      "- Friction in this room: Bram: He owes me the toll",
    ]);
  });

  test("empty stakes cost no heading for a character, a group, or an empty member beside one with stakes", async () => {
    const b = await household();
    const self = "cast:self(stakes)";
    const members = "cast:members(stakes)";
    const odile = { id: "odile-1", definition: "character", plays: "Odile" };
    expect((await given(b, [self], "", odile)).get(self)).toBe("");
    expect((await given(b, [members], "Ada and Bram")).get(members)).toBe("");
    const turn = await b.t.begin();
    expect((await b.play("mind_set", { who: "Ada", entries: [{ kind: "plan", text: "Hide the will" }] }, turn.id, ENSEMBLE)).error).toBeUndefined();
    await b.t.tie(turn);
    const text = (await given(b, [members], "Ada and Bram")).get(members);
    expect(text).toContain("### What is on the line for Ada right now\n- Stakes: Hide the will");
    expect(text).not.toContain("Bram");
    const outside = "cast:Ada(stakes)";
    expect((await given(b, [outside], "", odile)).get(outside)).toBeNull();
  });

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
