// What changed, for each head of the company (task 4.6): the views a head's standing session is handed at each stretch. Played on the
// cast's invented chat: a scene opens on the first turn, the GM's stretch begins partway through the second, the third and fourth are
// played without it, and the fifth is the one whose stretch reads what changed. Every name and word here is invented.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRef, AttachMoment, ChatMessage, HistoryRange, Scope } from "rp-harness/contract";
import { createFolderHost } from "rp-harness/hosts/folder";
import { loadGuidance } from "../../src/app/guidance";
import { SINCE_VIEWS } from "../../src/cast/since";
import { type SinceDeps, sinceView } from "../../src/company/since";
import { SHIPPED_GUIDANCE } from "../../src/iface/texts";
import type { TurnRow } from "../../src/store";
import { writeStory } from "../../src/story/record";
import { CHAT, openTable, type Table, tokensOf, USER } from "../cast/rig";
import { engine, goTo, POV } from "../store/fixtures";

const GM: AgentRef = { id: "gm-1", definition: "gm", key: "gm" };
const DIRECTOR: AgentRef = { id: "director-1", definition: "director", key: "director" };

let dir = "";
let parts: SinceDeps["parts"] = () => {
  throw new Error("not loaded");
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "rpe-company-since-"));
  mkdirSync(join(dir, "files", "defaults", ".prompts"), { recursive: true });
  for (const part of [...Object.values(SINCE_VIEWS), "turn-result"]) copyFileSync(join(SHIPPED_GUIDANCE, ".prompts", `${part}.md`), join(dir, "files", "defaults", ".prompts", `${part}.md`));
  mkdirSync(join(dir, "files", "chats", "hero", "c1"), { recursive: true });
  mkdirSync(join(dir, "host", "chats", "c1"), { recursive: true });
  writeFileSync(join(dir, "host", "chats", "c1", "chat.json"), JSON.stringify({ character: "hero" }));
  const host = await createFolderHost({ dir, user: "u1" });
  const guidance = loadGuidance(host.files, { user: "u1", chat: "c1", session: "s1" });
  parts = () => guidance;
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Played {
  t: Table;
  turns: TurnRow[];
  /** When the GM's stretch on the second turn began. */
  stretchAt: number;
  /** Each turn's reply, by turn, with when it went out. */
  replies: Map<string, { text: string; at: number }>;
}

/**
 * Five turns. The first opens a scene and sends Wren to the cellar; on the second the GM's stretch begins after Bram goes to the market
 * and before Odile goes to the common room; the third and fourth are played without it (Tam goes to the far road; a beat is written);
 * the fifth is open, the player's message sent.
 */
async function played(): Promise<Played> {
  const t = await openTable();
  const replies = new Map<string, { text: string; at: number }>();
  const turns: TurnRow[] = [];
  const tie = async (turn: TurnRow, text: string): Promise<void> => {
    await t.tie(turn, text);
    replies.set(turn.id, { text, at: t.store.now() });
    turns.push(turn);
  };
  const one = await t.begin();
  await t.writes.run(() => writeStory(t.store, { user: USER, chat: CHAT, turn: one.id, by: "author", agent: "author-1", job: null }, [{ part: "scene", item: null, value: { title: "Night at the inn", place: "The Common Room", who: ["Wren", "Bram"] } }]));
  await t.writes.run(() => t.s.addChanges(one.id, engine(goTo(POV, "cellar"))));
  await tie(one, "REPLY-ONE Wren takes the cellar stairs.");

  const two = await t.begin();
  await t.writes.run(() => t.s.addChanges(two.id, engine(goTo("bram", "market_square"))));
  const stretchAt = t.store.now();
  await t.writes.run(() => t.s.addChanges(two.id, engine(goTo("odile", "common_room"))));
  await tie(two, "REPLY-TWO Odile comes up from the cellar.");

  const three = await t.begin();
  await t.writes.run(() => t.s.addChanges(three.id, engine(goTo("tam", "far_road"))));
  await tie(three, "REPLY-THREE Tam leaves by the far road.");

  const four = await t.begin();
  await t.beat(four, "BEAT-FOUR Bram counts the till twice.");
  await tie(four, "REPLY-FOUR Bram counts the till.");

  const five = await t.begin();
  turns.push(five);
  return { t, turns, stretchAt, replies };
}

function deps(p: Played, most: number | null = null, read: (range: HistoryRange) => ChatMessage[] = () => []): SinceDeps {
  return {
    store: p.t.store,
    parts,
    sizes: async () => ({ tokens: tokensOf, most, dueItems: 10 }),
    reply: (_user, turn) => p.replies.get(turn) ?? null,
    chat: () => ({ read: async (_scope, range) => read(range) }),
    log: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
  };
}

const scopeAt = (turn: TurnRow): Scope => ({ user: USER, chat: CHAT, session: "s-1", turn: turn.id });

const stretchFrom = (p: Played): AttachMoment => ({ task: "Rule on the scene.", stretch: { key: "gm", first: false, since: p.turns[1]?.id ?? "", sinceAt: p.stretchAt } });

describe("world:since", () => {
  test("from a stretch: what its own turn recorded after it began, and every turn after; none of what it had seen", async () => {
    const p = await played();
    const now = p.turns[4] as TurnRow;
    const text = (await sinceView(deps(p), scopeAt(now), GM, "world:since", stretchFrom(p))) ?? "";
    expect(text).toContain("since you last worked");
    // Odile's move came after the stretch began; Tam's on a later turn. Bram's came before it, and Wren's on a turn before that.
    expect(text).toContain("Odile");
    expect(text).toContain("Tam");
    expect(text).not.toContain("Bram");
    expect(text).not.toContain("Wren");
    expect(text).toContain(`#### Turn ${p.turns[1]?.id}`);
    expect(text).toContain(`#### Turn ${p.turns[2]?.id}`);
    // Nothing changed in the world on the fourth turn or the fifth so far: they are not listed.
    expect(text).not.toContain(`Turn ${p.turns[3]?.id}`);
    // Read again with nothing new, the text is the same: a session is handed nothing new to cache.
    expect(await sinceView(deps(p), scopeAt(now), GM, "world:since", stretchFrom(p))).toBe(text);
  });

  test("a session's first stretch, and a run that is no stretch, read from the open scene's first turn", async () => {
    const p = await played();
    const now = p.turns[4] as TurnRow;
    for (const moment of [{ task: "x", stretch: { key: "gm", first: true } }, { task: "x" }] satisfies AttachMoment[]) {
      const text = (await sinceView(deps(p), scopeAt(now), GM, "world:since", moment)) ?? "";
      expect(text).toContain("since this scene began");
      for (const name of ["Wren", "Bram", "Odile", "Tam"]) expect(text).toContain(name);
    }
  });

  test("past its size, each older turn is a line with the call that reads it, and nothing is left unsaid", async () => {
    const p = await played();
    const text = (await sinceView(deps(p, 1), scopeAt(p.turns[4] as TurnRow), GM, "world:since", stretchFrom(p))) ?? "";
    expect(text).not.toContain("#### Turn");
    expect(text).toContain(`- Turn ${p.turns[1]?.id}`);
    expect(text).toContain(`- Turn ${p.turns[2]?.id}`);
    expect(text).toContain("world_query");
  });

  test("an agent that plays a character is given none of a head's views", async () => {
    const p = await played();
    for (const ref of Object.keys(SINCE_VIEWS)) expect(await sinceView(deps(p), scopeAt(p.turns[4] as TurnRow), { id: "c-1", definition: "character", plays: "Bram", key: "character:bram" }, ref, stretchFrom(p))).toBeNull();
  });
});

describe("story:since and turn:since", () => {
  test("the story record's writes since, and each turn's reply as saved, the stretch's own reply among them, as it went out after", async () => {
    const p = await played();
    const now = scopeAt(p.turns[4] as TurnRow);
    const story = (await sinceView(deps(p), now, DIRECTOR, "story:since", stretchFrom(p))) ?? "";
    expect(story).toContain("BEAT-FOUR");
    expect(story).toContain("opened");
    // The scene was written on the first turn, before the stretch.
    expect(story).not.toContain("Night at the inn");
    const turns = (await sinceView(deps(p), now, GM, "turn:since", stretchFrom(p))) ?? "";
    for (const reply of ["REPLY-TWO", "REPLY-THREE", "REPLY-FOUR"]) expect(turns).toContain(reply);
    expect(turns).not.toContain("REPLY-ONE");
    expect(turns).toContain("Beat opened: BEAT-FOUR");
  });
});

describe("chat:since", () => {
  test("the messages since: the stretch's own turn's reply, then each later turn's, the open turn's player message among them", async () => {
    const p = await played();
    const asked: HistoryRange[] = [];
    const read = (range: HistoryRange): ChatMessage[] => {
      asked.push(range);
      return Array.from({ length: range.to - range.from }, (_, i) => ({ id: `m${range.from + i}`, index: range.from + i, role: (range.from + i) % 2 === 0 ? "user" : "assistant", name: (range.from + i) % 2 === 0 ? "Player" : "Narrator", text: `TEXT-${range.from + i}` }));
    };
    const text = (await sinceView(deps(p, null, read), scopeAt(p.turns[4] as TurnRow), DIRECTOR, "chat:since", stretchFrom(p))) ?? "";
    // Messages 0 and 1 are the first turn's, 2 the second's player message, which the stretch had before it; 3 its reply, then 4 to 8.
    expect(asked).toEqual([{ from: 3, to: 9 }]);
    for (const n of [3, 4, 5, 6, 7, 8]) expect(text).toContain(`TEXT-${n}`);
    expect(text).not.toContain("TEXT-2");
  });
});
