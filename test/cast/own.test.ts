// A character's own writes besides its memory: what is on its mind (`mind_set`) and how it feels about
// people (`relate`), each for the character its agent plays, on the call's turn, read in whatever shape
// a model sends them, played as the harness plays a call. Every name and word here is made up.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { TemplatePart } from "../../src/app/guidance";
import type { AgentRef, JsonObject, JsonValue, ToolResult } from "rp-harness/contract";
import { charactersOf } from "../../src/cast/record";
import { type CastViewInput, type CastViewName, castViews } from "../../src/cast/views";
import { type Bench, CHAT, dataOf, openBench, shippedLayouts, texts, tokensOf, USER, wordsFromFiles } from "./rig";

let layouts: Partial<Record<CastViewName, TemplatePart>> = {};
let dispose = (): void => undefined;

beforeAll(async () => {
  ({ layouts, dispose } = await shippedLayouts());
});

afterAll(() => dispose());

const BRAM: AgentRef = { id: "bram-1", definition: "character", plays: "Bram" };

/** Bram cast as a principal, in a played turn. */
async function bench(): Promise<Bench> {
  const b = await openBench();
  const turn = await b.t.begin();
  expect((await b.play("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }] }, turn.id)).error).toBeUndefined();
  await b.t.tie(turn);
  return b;
}

async function view(b: Bench, name: CastViewName, present: string[] = []): Promise<string> {
  const input: CastViewInput = { store: b.t.store, user: USER, chat: CHAT, turn: null, character: "Bram", present, sources: b.t.shelf.reader, layouts, tokens: tokensOf };
  return (await castViews([name], input))[0]?.text ?? "";
}

describe("mind_set", () => {
  test("writes what is on the character's own mind, by kind, with what it read and what it left out said once; an entry is changed or let go by its id", async () => {
    const b = await bench();
    const turn = await b.t.begin();
    const r = await b.play("mind_set", { entries: [{ kind: "feeling", text: "Cornered.", about: "the reeve" }, { kind: "plan", text: "Read the next letter before passing it on.", mood: "grim" }] }, turn.id, BRAM);
    expect(r.error).toBeUndefined();
    expect(wordsFromFiles(r)).toBe(true);
    expect(r.reports).toEqual(["Operation 2 (mind) was written without mood. It reads id, kind, text, about, from, drop, why."]);
    const [feeling, plan] = dataOf(r).entries as JsonObject[];
    expect(feeling).toMatchObject({ kind: "feeling", text: "Cornered.", about: ["the reeve"] });
    expect(plan).toMatchObject({ kind: "plan", text: "Read the next letter before passing it on." });
    await b.t.tie(turn);
    const shown = await view(b, "mind");
    const size = /^2 things, (\d+) tokens in all\.$/m.exec(shown)?.[1];
    expect(shown).toBe(["### On Bram's mind", "", `2 things, ${size} tokens in all.`, "", "Feeling:", `- [${feeling?.id}] Cornered. (about the reeve)`, "", "Plans:", `- [${plan?.id}] Read the next letter before passing it on.`].join("\n"));

    const later = await b.t.begin();
    const changed = await b.play("mind_set", { entries: [{ id: String(feeling?.id), drop: "true", why: "The reeve left town." }] }, later.id, BRAM);
    expect(changed.error).toBeUndefined();
    expect((dataOf(changed).entries as JsonObject[])[0]).toMatchObject({ id: feeling?.id, dropped: true, why: "The reeve left town." });
    await b.t.tie(later);
    const left = await view(b, "mind");
    expect(left).toBe(["### On Bram's mind", "", `1 thing, ${/^1 thing, (\d+) tokens in all\.$/m.exec(left)?.[1]} tokens in all.`, "", "Plans:", `- [${plan?.id}] Read the next letter before passing it on.`].join("\n"));

    // A swipe of the turn that let it go brings it back.
    await b.t.tie(await b.t.swipe(), "another reply");
    expect(await view(b, "mind")).toContain(`- [${feeling?.id}] Cornered. (about the reeve)`);
  });

  test("an entry that cannot be read at all answers the call in the file's words, and nothing is written; another's entry, or a carried file, is not theirs to set", async () => {
    const b = await bench();
    const turn = await b.t.begin();
    const odile = await b.play("cast_update", { operations: [{ op: "cast", who: "Odile", as: "principal" }] }, turn.id);
    expect(odile.error).toBeUndefined();
    const hers = await b.play("mind_set", { entries: [{ kind: "want", text: "The key back." }] }, turn.id, { id: "odile-1", definition: "character", plays: "Odile" });
    const hersId = String((dataOf(hers).entries as JsonObject[])[0]?.id);
    const bram = charactersOf(b.t.db, USER, [CHAT]).find((c) => c.name === "Bram")?.id ?? "";
    await b.t.write(turn, [{ character: bram, part: "mind", item: `imported:${bram}:core.md`, value: { kind: "imported", file: "core.md", text: "Keeps the inn.", entity: "e-bram", filed: false } }], "migration");

    const r = await b.play(
      "mind_set",
      { entries: [{ kind: "dread", text: "The cellar." }, { id: hersId, text: "Mine now." }, { id: `imported:${bram}:core.md`, text: "Rewritten." }, { text: "No kind." }] },
      turn.id,
      BRAM,
    );
    expect(r.error).toBe(true);
    expect(wordsFromFiles(r)).toBe(true);
    expect(texts(r)).toEqual([
      'Operation 1 (mind): kind "dread" is not one of what a kind can hold: plan, want, belief, feeling, hiding, attention. Whatever you meant by it, write it in text, which keeps your words as given.',
      "mind reads id, kind, text, about, from, drop, why, and a new one needs kind, text.",
      `Operation 2 (mind): Bram has no mind "${hersId}" on this path.`,
      "mind reads id, kind, text, about, from, drop, why, and a new one needs kind, text.",
      `Operation 3 (mind): Bram has no mind "imported:${bram}:core.md" on this path.`,
      "mind reads id, kind, text, about, from, drop, why, and a new one needs kind, text.",
      "Operation 4 (mind) needs kind.",
      "mind reads id, kind, text, about, from, drop, why, and a new one needs kind, text.",
      "Nothing was written. Send the call again with that put right.",
    ]);
    expect(b.t.record(turn).of(bram, "mind").map((m) => m.fields.kind)).toEqual(["imported"]);
    expect(texts(await b.play("mind_set", { entries: [{ kind: "want", text: "Quiet." }] }, turn.id, { id: "author-1", definition: "author" }))).toEqual(["mind_set is a character's own, and this agent plays no one."]);
    // A call with no turn is recorded as the owner's own change of no turn.
    expect((await b.play("mind_set", { entries: [{ kind: "want", text: "Quiet." }] }, null, BRAM)).error).toBeUndefined();
  });
});

describe("relate", () => {
  test("writes how the character feels about each person, a number sent as text read as the number, one off its scale left out and said; a later word stands over the earlier one", async () => {
    const b = await bench();
    const turn = await b.t.begin();
    const r = await b.play(
      "relate",
      {
        relationships: [
          { with: "Wren", text: "She lied about the causeway, and I still want her safe.", trust: "-10", warmth: 30, mood: "torn" },
          { with: "Hale", text: "A cheat with a badge.", fear: 140 },
        ],
      },
      turn.id,
      BRAM,
    );
    expect(r.error).toBeUndefined();
    expect(wordsFromFiles(r)).toBe(true);
    expect(r.reports).toEqual([
      "Operation 1 (relationship) was written without mood. It reads with, text, trust, warmth, respect, fear, from, drop, why.",
      "Operation 2 (relationship): fear runs from -100 to 100, and you sent 140. It was kept as sent.",
    ]);
    const [wren, hale] = dataOf(r).relationships as JsonObject[];
    expect(wren).toMatchObject({ with: "Wren", trust: -10, warmth: 30 });
    expect(hale).toMatchObject({ with: "Hale", text: "A cheat with a badge." });
    // Past the scale, a value is kept as sent and said to be past it.
    expect(hale?.fear).toBe(140);
    await b.t.tie(turn);

    const later = await b.t.begin();
    expect((await b.play("relate", { relationships: { with: "Wren", warmth: 0 } }, later.id, BRAM)).error).toBeUndefined();
    await b.t.tie(later);
    expect(await view(b, "relationships:present", ["Wren", "Bram"])).toBe("### How Bram feels about those here\n\n- Wren: She lied about the causeway, and I still want her safe. Trust -10. Warmth 0.");
  });

  test("a relationship toward no one, or with nothing said, answers the call, and nothing is written", async () => {
    const b = await bench();
    const turn = await b.t.begin();
    const r = await b.play("relate", { relationships: [{ text: "Someone." }, { with: "Wren", why: "No reason." }] }, turn.id, BRAM);
    expect(r.error).toBe(true);
    expect(wordsFromFiles(r)).toBe(true);
    expect(texts(r)).toEqual([
      "Operation 1 (relationship) needs with.",
      "relationship reads with, text, trust, warmth, respect, fear, from, drop, why, and needs with.",
      "Operation 2 (relationship) needs at least one of text, trust, warmth, respect, fear, from, drop.",
      "relationship reads with, text, trust, warmth, respect, fear, from, drop, why, and needs with.",
      "Nothing was written. Send the call again with that put right.",
    ]);
    expect(b.t.record(turn).items.size).toBe(1);
    expect(texts(await b.play("relate", {}, turn.id, BRAM))).toEqual(["relationships cannot be read: send a list of the people you feel something about."]);
  });
});

/** Bram cast as a principal, with the chat's count of tokens, and four things set down on his mind over four turns; the door changed last, so it is the newest touched. */
async function minded(): Promise<{ b: Bench; door: string; till: string; cornered: string; letter: string }> {
  const b = await openBench({ tokens: tokensOf });
  const cast = await b.t.begin();
  expect((await b.play("cast_update", { operations: [{ op: "cast", who: "Bram", as: "principal" }] }, cast.id)).error).toBeUndefined();
  await b.t.tie(cast);
  const set = async (entry: JsonObject): Promise<string> => {
    const turn = await b.t.begin();
    const r = await b.play("mind_set", { entries: [entry] }, turn.id, BRAM);
    expect(r.error).toBeUndefined();
    await b.t.tie(turn);
    return String((dataOf(r).entries as JsonObject[])[0]?.id);
  };
  const door = await set({ kind: "attention", text: "The door, every time it opens.", about: ["Wren"] });
  const till = await set({ kind: "plan", text: "Count the till twice.\nThen lock it and take the key upstairs." });
  const cornered = await set({ kind: "feeling", text: "Cornered.", about: ["the reeve"] });
  const letter = await set({ kind: "hiding", text: "He read the letter before he sealed it again.", about: ["Wren", "the letter"] });
  await set({ id: door, text: "The door, and whether Wren comes through it." });
  return { b, door, till, cornered, letter };
}

describe("self_read, part mind", () => {
  test("reads what is on the mind newest touched first, each thing whole with its id: all of it, by id, a run of ids, name, subject, skip, by gist and with a question; its sizes are those its view lists", async () => {
    const { b, door, till, cornered, letter } = await minded();
    const read = (args: JsonObject): Promise<ToolResult> => b.call("self_read", args, null, BRAM);
    const all = await read({ part: "mind" });
    expect(all.error).toBeUndefined();
    expect(wordsFromFiles(all)).toBe(true);
    const wholes = dataOf(all).mind as JsonObject[];
    expect(wholes.map((m) => m.id)).toEqual([door, letter, cornered, till]);
    expect(wholes[0]).toMatchObject({ id: door, kind: "attention", text: "The door, and whether Wren comes through it.", about: ["Wren"] });
    const sizes = wholes.map((whole) => tokensOf(JSON.stringify(whole)));
    const total = sizes.reduce((sum, n) => sum + n, 0);

    // With no part, the mind is among the parts, counted and sized.
    const parts = dataOf(await read({})).parts as JsonObject[];
    expect(parts.map((p) => p.part)).toEqual(["perceptions", "imported", "mind", "memories", "relationships", "knowledge", "history", "game-side"]);
    expect(parts.find((p) => p.part === "mind")).toEqual({ part: "mind", count: 4, tokens: total });

    // Its own agent's view with no room lists every thing in the same order, each with the size self_read brings, and all of it with their sum.
    const own: CastViewInput["own"] = { plays: "Bram", newlyPerceivedTokens: null, mindTokens: 0, importedTokens: null, foldTokens: null };
    const listed = (await castViews(["mind"], { store: b.t.store, user: USER, chat: CHAT, turn: null, character: "Bram", present: [], sources: b.t.shelf.reader, layouts, tokens: tokensOf, own }))[0]?.text ?? "";
    expect(listed).toContain(`4 things, ${total} tokens in all.`);
    expect([...listed.matchAll(/^- \[([^\]]+)\] \w+, (\d+) tokens: /gm)].map((m) => [m[1], Number(m[2])])).toEqual(wholes.map((whole, i) => [String(whole.id), sizes[i] ?? 0]));

    const ids = async (args: JsonObject): Promise<JsonValue[]> => (dataOf(await read({ part: "mind", ...args })).mind as JsonObject[]).map((m) => m.id as JsonValue);
    expect(await ids({ id: letter })).toEqual([letter]);
    expect(await ids({ id: cornered, to: till })).toEqual([cornered, till]);
    expect(await ids({ to: letter })).toEqual([door, letter]);
    expect(await ids({ name: "wren" })).toEqual([door, letter]);
    expect(await ids({ subject: "till KEY" })).toEqual([till]);
    expect(await ids({ skip: 3 })).toEqual([till]);

    // By gist: a one-line thing is its text; a longer one its first line, which the answer says is no gist; each with its size whole.
    const gist = await read({ part: "mind", how: "gist" });
    expect(wordsFromFiles(gist)).toBe(true);
    expect(dataOf(gist).mind).toEqual([
      { id: door, kind: "attention", text: "The door, and whether Wren comes through it.", tokens: sizes[0] },
      { id: letter, kind: "hiding", text: "He read the letter before he sealed it again.", tokens: sizes[1] },
      { id: cornered, kind: "feeling", text: "Cornered.", tokens: sizes[2] },
      { id: till, kind: "plan", first: "Count the till twice.", tokens: sizes[3] },
    ]);
    expect(texts(gist).join("\n")).toContain("where one has none, first is the first line of its text, which is no gist");

    // What it is not read by, and an id it does not have, are said.
    const byDay = await read({ part: "mind", day: "Mon 3 Mar" });
    expect(byDay.error).toBe(true);
    expect(wordsFromFiles(byDay)).toBe(true);
    expect(texts(byDay)[0]).toStartWith("mind is not read by day.");
    const unknown = await read({ part: "mind", id: "m-999" });
    expect(unknown.error).toBe(true);
    expect(texts(unknown)[0]).toStartWith('You have no "m-999" in mind.');

    // Asked with a question, the reader is handed the things whole, and the caller its answer alone.
    const handed: { name: string; text: string }[] = [];
    const answer = await b.tools.get("self_read")?.run(
      { part: "mind", name: "the reeve", question: "What corners him?" },
      {
        scope: { user: USER, chat: CHAT, session: "s-1" },
        agent: BRAM,
        run: "run-1",
        callId: "call-q",
        signal: new AbortController().signal,
        onUpdate: () => undefined,
        reader: async (_question, sources) => {
          handed.push(...sources);
          return { content: [{ type: "text", text: "READER-ANSWER the reeve." }] };
        },
      },
    );
    expect(answer?.content).toEqual([{ type: "text", text: "READER-ANSWER the reeve." }]);
    expect(handed).toHaveLength(1);
    expect(handed[0]?.text).toContain(cornered);
    expect(handed[0]?.text).not.toContain("The door");
  });
});

describe("mind_set's answer", () => {
  test("ends with how much the mind holds now, sized as self_read sizes it, and what the call added, changed and took off; a call refused holds nothing of it", async () => {
    const { b, door, till } = await minded();
    const turn = await b.t.begin();
    const r = await b.play("mind_set", { entries: [{ id: door, text: "Wren at the door." }, { id: till, drop: true, why: "Counted." }, { kind: "want", text: "A quiet night." }] }, turn.id, BRAM);
    expect(r.error).toBeUndefined();
    expect(wordsFromFiles(r)).toBe(true);
    await b.t.tie(turn);
    const sized = async (): Promise<number> => (dataOf(await b.call("self_read", { part: "mind" }, null, BRAM)).mind as JsonObject[]).reduce((sum, whole) => sum + tokensOf(JSON.stringify(whole)), 0);
    expect(texts(r).at(-1)).toBe(`Bram's mind now holds 4 things, ${await sized()} tokens; this call added 1, changed 1, took off 1.`);

    const one = await b.t.begin();
    const added = await b.play("mind_set", { entries: [{ kind: "belief", text: "The reeve is bluffing." }] }, one.id, BRAM);
    await b.t.tie(one);
    expect(texts(added).at(-1)).toBe(`Bram's mind now holds 5 things, ${await sized()} tokens; this call added 1.`);

    const refused = await b.play("mind_set", { entries: [{ id: "m-999", text: "Nothing." }] }, null, BRAM);
    expect(refused.error).toBe(true);
    expect(texts(refused).join("\n")).not.toContain("mind now holds");
  });
});
