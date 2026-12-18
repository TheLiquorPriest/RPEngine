import { describe, expect, test } from "bun:test";
import type { JsonObject } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import { shippedTexts } from "../../src/iface/texts";
import { StoreInputError } from "../../src/store";
import { storyTools } from "../../src/story/index";
import { storyAt } from "../../src/story/path";
import { keyedItemId, STORY_PARTS, StoryRecord, type StoryWrite, writeStory } from "../../src/story/record";
import { CHAT, openTable, USER } from "./rig";

/** One write of every part, as an invented story's first turn might hold them. */
function everyPart(turn: string): StoryWrite[] {
  return [
    { part: "premise", item: keyedItemId("premise", ""), value: { text: "A courier's last season on the Hollow Vale road.", tone: "Quiet and wry.", rules: "No magic; letters take days.", role: "The player is Wren, the courier." } },
    { part: "chapter", item: null, value: { title: "The thaw" } },
    { part: "scene", item: null, value: { title: "The common room", place: "The inn's common room", time: "A wet morning", who: ["Wren", "Bram"], purpose: "Hand over the sealed letter.", tension: "Bram will not say who sealed it.", wants: "Wren wants her fee; Bram wants the letter gone.", ends: "The letter changes hands." } },
    { part: "beat", item: null, value: { text: "Bram slides a sealed letter across the bar and will not meet Wren's eye.", who: ["Bram", "Wren"], place: "The common room" } },
    { part: "thread", item: null, value: { text: "Who sealed the letter?", kind: "question", stakes: "Wren's licence, if it is forged.", who: ["Bram"], payoff: "The seal is the reeve's own.", hot: true } },
    { part: "arc", item: keyedItemId("arc", "Bram"), value: { who: "Bram", began: "A careful innkeeper.", stands: "Frightened of someone.", next: "Confides in Wren, or runs." } },
    { part: "player", item: null, value: { text: "Enjoys slow haggling scenes.", kind: "enjoys" } },
    { part: "future", item: null, value: { text: "The reeve's man calls at the inn.", tier: 2, due: 1_500, who: ["the reeve's man"], place: "The inn" } },
    { part: "canon", item: null, value: { text: "The inn has twelve rooms.", who: ["Bram"] } },
    { part: "record", item: keyedItemId("record", turn), value: { intent: "An action: Wren asks for the letter.", decided: "Bram gives it, uneasy.", why: "His arc says he is frightened.", rulings: "None.", consents: "None.", next: "Let the seal matter next turn." } },
  ];
}

describe("the story record", () => {
  test("holds every part as written, and reads each back as it stands", async () => {
    const t = await openTable();
    const turn = await t.begin();
    const writes = everyPart(turn.id);
    const rows = await t.write(turn, writes);
    const canon = rows.find((r) => r.part === "canon")?.item ?? "";
    await t.write(turn, [{ part: "retcon", item: null, value: { text: "The inn has ten rooms, not twelve.", why: "The player's own map shows ten.", of: canon } }]);
    await t.tie(turn);

    const record = await t.record();
    for (const part of STORY_PARTS) expect({ part, count: record.of(part).length }).toEqual({ part, count: 1 });
    for (const w of writes) {
      const [item] = record.of(w.part);
      expect(item?.fields).toEqual(w.value);
      expect(item?.opened).toBe(turn.id);
    }
    expect(record.of("retcon")[0]?.fields.of).toBe(canon);
    expect(record.items.get("arc:bram")?.fields.stands).toBe("Frightened of someone.");
    // The beat lies at its turn's reply; the scene runs from the player's message to the chat's end.
    const [beat] = record.of("beat");
    expect(beat && record.beatAt(beat)).toBe(1);
    const [scene] = record.of("scene");
    expect(record.spans("scene").get(scene?.id ?? "")).toEqual({ from: 0, to: 1 });
  });

  test("keeps each item's history: its writes in order, merged; read at an earlier turn, as it stood then", async () => {
    const t = await openTable();
    const first = await t.play([{ part: "thread", item: null, value: { text: "Who sealed the letter?", hot: true, stakes: "Wren's licence." } }]);
    const id = (await t.record()).of("thread")[0]?.id ?? "";
    const second = await t.play([{ part: "thread", item: id, value: { state: "The wax smells of the reeve's office.", hot: false } }]);
    const third = await t.play([{ part: "thread", item: id, value: {} }]);

    const item = (await t.record()).items.get(id);
    expect(item?.fields).toEqual({ text: "Who sealed the letter?", hot: false, stakes: "Wren's licence.", state: "The wax smells of the reeve's office." });
    expect(item?.rows.map((r) => r.turn)).toEqual([first.id, second.id, third.id]);
    expect(item?.touched).toBe(third.id);
    expect((await t.record(first)).items.get(id)?.fields).toEqual({ text: "Who sealed the letter?", hot: true, stakes: "Wren's licence." });
  });

  test("a swipe takes a turn's beat, thread touch and scene summary with it, and showing that swipe again brings them back", async () => {
    const t = await openTable();
    await t.play([
      { part: "scene", item: null, value: { title: "The ferry" } },
      { part: "thread", item: null, value: { text: "Will the ferryman take coin?" } },
    ]);
    const scene = (await t.record()).of("scene")[0]?.id ?? "";
    const thread = (await t.record()).of("thread")[0]?.id ?? "";
    const played = await t.play([
      { part: "beat", item: null, value: { text: "The ferryman bites the coin and pockets it." } },
      { part: "thread", item: thread, value: { state: "He took the coin.", close: true } },
      { part: "scene", item: scene, value: { summary: "Wren crosses on the ferry for one silver.", close: true } },
    ]);
    expect((await t.record()).of("beat")).toHaveLength(1);

    const again = await t.swipe();
    await t.tie(again, "another reply");
    const after = await t.record();
    expect(after.of("beat")).toEqual([]);
    expect(after.items.get(thread)?.fields).toEqual({ text: "Will the ferryman take coin?" });
    expect(after.items.get(thread)?.closedBy).toBeNull();
    expect(after.items.get(scene)?.fields).toEqual({ title: "The ferry" });
    expect(after.items.get(scene)?.closedBy).toBeNull();

    await t.showSwipe(played);
    const back = await t.record();
    expect(back.of("beat")).toHaveLength(1);
    expect(back.items.get(scene)?.fields.summary).toBe("Wren crosses on the ferry for one silver.");
    expect(back.items.get(thread)?.closedBy).toBe(played.id);
  });

  test("deleting a turn's messages takes its writes off the path", async () => {
    const t = await openTable();
    await t.play([{ part: "beat", item: null, value: { text: "Wren pays the toll." } }]);
    await t.play([{ part: "beat", item: null, value: { text: "Wren is robbed on the far bank." } }]);
    expect((await t.record()).of("beat")).toHaveLength(2);
    await t.remove(2);
    expect((await t.record()).of("beat").map((b) => b.fields.text)).toEqual(["Wren pays the toll."]);
  });

  test("an open turn sees its own writes; the chat's head sees them once the reply is tied", async () => {
    const t = await openTable();
    await t.play();
    const open = await t.begin();
    await t.write(open, [{ part: "beat", item: null, value: { text: "The lamp gutters." } }]);
    const inside = await t.record(open);
    const [beat] = inside.of("beat");
    expect(beat?.fields.text).toBe("The lamp gutters.");
    expect(beat && inside.beatAt(beat)).toBeNull();
    expect((await t.record()).of("beat")).toEqual([]);
    await t.tie(open);
    const [tied] = (await t.record()).of("beat");
    expect(tied && (await t.record()).beatAt(tied)).toBe(3);
  });

  test("places scenes and chapters from the turns that opened and closed them, each ending before the next begins", async () => {
    const t = await openTable();
    await t.play([
      { part: "chapter", item: null, value: { title: "One" } },
      { part: "scene", item: null, value: { title: "Inn" } },
    ]);
    await t.play();
    const inn = (await t.record()).of("scene")[0]?.id ?? "";
    // The third turn closes the inn and opens the road: the road starts at the player's message it answered.
    await t.play([
      { part: "scene", item: inn, value: { close: true } },
      { part: "scene", item: null, value: { title: "Road" } },
    ]);
    // A past scene placed by the messages it names, closed when written.
    await t.play([{ part: "scene", item: null, value: { title: "Recalled", first: "m0", last: "m1", close: true } }]);
    const record = await t.record();
    const spans = record.spans("scene");
    const road = record.of("scene").find((s) => s.fields.title === "Road")?.id ?? "";
    const recalled = record.of("scene").find((s) => s.fields.title === "Recalled")?.id ?? "";
    expect(spans.get(inn)).toEqual({ from: 0, to: 3 });
    expect(spans.get(road)).toEqual({ from: 4, to: 7 });
    expect(spans.get(recalled)).toEqual({ from: 0, to: 1 });
    expect(record.current("scene")?.id).toBe(road);
    expect([...record.spans("chapter").values()]).toEqual([{ from: 0, to: 7 }]);
  });

  test("when the lead drops a sub-agent's writes, that agent's story writes go with them, and the lead's stay", async () => {
    const t = await openTable();
    await t.play([{ part: "thread", item: null, value: { text: "Who sealed the letter?" } }]);
    const thread = (await t.record()).of("thread")[0]?.id ?? "";
    const open = await t.begin();
    await t.write(open, [{ part: "beat", item: null, value: { text: "Wren breaks the seal." } }], "author");
    await t.write(open, [{ part: "beat", item: null, value: { text: "The keeper's beat." } }, { part: "thread", item: thread, value: { state: "Settled by the keeper.", close: true } }], "keeper");
    expect(await t.writes.run(() => t.s.dropStaged(open.id, "keeper-1"))).toBe(2);
    await t.tie(open);

    const head = await t.record();
    expect(head.of("beat").map((b) => b.fields.text)).toEqual(["Wren breaks the seal."]);
    expect(head.items.get(thread)?.fields).toEqual({ text: "Who sealed the letter?" });
    expect(head.items.get(thread)?.closedBy).toBeNull();
    // A tied turn has nothing staged: it is refused as the store refuses it.
    await expect(t.writes.run(() => t.s.dropStaged(open.id, "author-1"))).rejects.toBeInstanceOf(StoreInputError);
    expect((await t.record()).of("beat")).toHaveLength(1);
  });

  test("a continue that saved nothing takes back what it recorded after the mark it began at; a job's writes stay", async () => {
    const t = await openTable();
    const turn = await t.play([{ part: "beat", item: null, value: { text: "Wren pays the toll." } }]);
    const mark = (await t.s.changes(turn.id)).at(-1)?.ord ?? -1;
    // The continue goes on the same turn; a job the turn started writes on it meanwhile.
    await t.write(turn, [{ part: "beat", item: null, value: { text: "The continue's beat." } }]);
    await t.writes.run(() => writeStory(t.store, { user: USER, chat: CHAT, turn: turn.id, by: "historian", agent: "historian-1", job: "job-1" }, [{ part: "beat", item: null, value: { text: "The job's beat.", message: "m0" } }]));
    await t.write(turn, [{ part: "beat", item: null, value: { text: "Another of the continue's." } }]);

    expect(await t.writes.run(() => t.s.takeBack(turn.id, mark))).toBe(2);
    expect((await t.record()).of("beat").map((b) => b.fields.text)).toEqual(["Wren pays the toll."]);
    // The job's stay, and take effect before the first turn that begins after the job ended.
    await t.writes.run(() => t.s.endJob("job-1"));
    const next = await t.begin();
    expect((await t.record(next)).of("beat").map((b) => b.fields.text)).toEqual(["Wren pays the toll.", "The job's beat."]);
  });

  test("a job of his own writes with no turn: only that job reads its writes until it ends, and the assistant's own call is read at once", async () => {
    const t = await openTable();
    await t.play([{ part: "beat", item: null, value: { text: "Wren pays the toll." } }]);
    const owner = { user: USER, chat: CHAT, turn: null, by: "historian", agent: "historian-1" };
    const at = await storyAt(t.s, CHAT, null);
    await t.writes.run(() => writeStory(t.store, { ...owner, job: "job-2" }, [{ part: "thread", item: null, value: { text: "Who sealed the letter?", kind: "question" } }]));
    expect((await StoryRecord.read(t.store, USER, at)).of("thread")).toEqual([]);
    expect((await StoryRecord.read(t.store, USER, at, "job-2")).of("thread").map((x) => x.fields.text)).toEqual(["Who sealed the letter?"]);
    await t.writes.run(() => t.s.endJob("job-2"));
    expect((await StoryRecord.read(t.store, USER, at)).of("thread").map((x) => x.fields.text)).toEqual(["Who sealed the letter?"]);
    await t.writes.run(() => writeStory(t.store, { ...owner, job: null }, [{ part: "canon", item: null, value: { text: "The inn has twelve rooms." } }]));
    expect((await StoryRecord.read(t.store, USER, at)).of("canon").map((x) => x.fields.text)).toEqual(["The inn has twelve rooms."]);
  });

  test("story changes of a chat that was deleted, or of an import that was forgotten, are removed with it; a chat a branch still shares keeps them", async () => {
    const t = await openTable();
    await t.play([{ part: "beat", item: null, value: { text: "Wren pays the toll." } }]);
    const rowsOf = async (chat: string): Promise<number> => (await t.db.get<{ n: number }>("SELECT count(*) AS n FROM change WHERE op LIKE 'story.%' AND turn IN (SELECT id FROM turn WHERE chat = $1)", [chat]))?.n ?? 0;
    const all = async (): Promise<number> => (await t.db.get<{ n: number }>("SELECT count(*) AS n FROM change WHERE op LIKE 'story.%'"))?.n ?? 0;
    const elsewhere = async (chat: string, imported: boolean): Promise<void> => {
      await t.writes.run(async () => {
        await t.s.createChat({ id: chat });
        const turn = await t.s.beginTurn({ chat, kind: "new", imported });
        await writeStory(t.store, { user: USER, chat: CHAT, turn: turn.id, by: "author", agent: "author-1", job: null, source: imported ? "import" : null }, [
          { part: "beat", item: null, value: { text: `A beat in ${chat}.` } },
          { part: "thread", item: null, value: { text: `A thread in ${chat}.` } },
        ]);
      });
      expect(await rowsOf(chat)).toBe(2);
    };

    await elsewhere("chat-deleted", false);
    expect(await t.writes.run(() => t.s.deleteChat("chat-deleted"))).toEqual({ kept: false });

    await elsewhere("chat-imported", true);
    expect(await t.writes.run(() => t.s.forgetImport("chat-imported"))).toEqual({ removed: ["chat-imported"], played: [], kept: [] });
    expect(await all()).toBe(1);

    // Deleted while a branch still shares its turns: kept, and so are its story changes, which the branch reads.
    await t.writes.run(() => t.s.branchChat({ id: "chat-branch", from: CHAT, map: Object.fromEntries(t.shown.map((m) => [m.id, `b-${m.id}`])) }));
    expect(await t.writes.run(() => t.s.deleteChat(CHAT))).toEqual({ kept: true });
    expect(await rowsOf(CHAT)).toBe(1);
  });
});

describe("story_record on a turn gone on with", () => {
  test("a new item the turn already holds word for word is answered with that item: no second item, and the rest of the call is written", async () => {
    const t = await openTable();
    const tools = new Map((await storyTools({ store: t.store, writes: t.writes, files: shippedTexts(), overlay: () => ({ unknown: "no lore here" }), now: () => 7 })).map((x) => [x.name, x]));
    const record = async (turn: string, operations: JsonObject[]): Promise<{ result: ToolResult; ops: JsonObject[] }> => {
      const tool = tools.get("story_record");
      if (tool === undefined) throw new Error("no story_record");
      const result = await tool.run({ operations }, { scope: { user: USER, chat: CHAT, session: "s-1", turn }, agent: { id: "author-1", definition: "author" }, run: "run-1", callId: "call-1", signal: new AbortController().signal, onUpdate: () => undefined });
      const data = result.content.flatMap((p) => (p.type === "text" && p.text.startsWith("{") ? [JSON.parse(p.text) as JsonObject] : []))[0];
      return { result, ops: (data?.operations ?? []) as JsonObject[] };
    };
    const scene = { op: "scene", new: true, title: "The toll bridge", who: ["Wren", "Hale"] };
    const beat = { op: "beat", text: "Hale names his price: two silver.", who: ["Hale"] };
    const turn = await t.begin();
    const first = await record(turn.id, [scene, beat]);
    const [sceneId, beatId] = first.ops.map((o) => o.id);

    // The turn goes on from an earlier point and writes the same scene and beat again, and one beat more.
    const again = await record(turn.id, [scene, beat, { op: "beat", text: "Wren pays one and keeps one back." }]);
    expect(again.result.error).toBeUndefined();
    expect(again.ops[0]).toMatchObject({ n: 1, op: "scene", id: sceneId, stands: true });
    expect(again.ops[1]).toMatchObject({ n: 2, op: "beat", id: beatId, stands: true, now: { text: "Hale names his price: two silver." } });
    expect(again.ops[2]?.stands).toBeUndefined();
    expect((again.result.reports ?? []).filter((r) => r.includes("this turn already holds this item"))).toHaveLength(2);
    const held = await t.record(turn);
    expect(held.of("scene")).toHaveLength(1);
    expect(held.of("beat").map((b) => b.fields.text)).toEqual(["Hale names his price: two silver.", "Wren pays one and keeps one back."]);
    expect(held.items.get(String(beatId))?.rows).toHaveLength(1);

    // Words that differ, or a later turn's write of the same words, make a new item.
    expect((await record(turn.id, [{ ...beat, who: ["Hale", "Wren"] }])).ops[0]?.stands).toBeUndefined();
    await t.tie(turn);
    const next = await t.begin();
    const later = await record(next.id, [beat]);
    expect(later.ops[0]?.stands).toBeUndefined();
    expect((await t.record(next)).of("beat")).toHaveLength(4);
  });
});
