// What today's build recorded beside each turn of a chat, carried onto the records it belongs to: each
// character's mind files onto its record in the cast, word for word, as each turn left them, marked
// imported and not yet filed; the story record's beats, strikes, castings and drafts into RPE's story
// record and cast, each on its turn; the Author's notes into the chat's own notes folder, version by
// version. On the migration fixture's harness chat, whose last reply has two swipes that each changed
// its area its own way, the one the chat doesn't show written last. A second run duplicates none of it.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { castAt } from "../../src/cast/path";
import { CastRecord, castingInForce, chatLine, findCharacter } from "../../src/cast/record";
import { MIGRATED_NOTICE, MIGRATED_PART, migratedChat } from "../../src/migrate/briefing";
import { migrate } from "../../src/migrate/migrate";
import { reportText, type MigrationReport } from "../../src/migrate/report";
import { storyBrief, storyRecordParts } from "../../src/story/index";
import { storyAt } from "../../src/story/path";
import { StoryRecord } from "../../src/story/record";
import { AREAS, buildFixture, CHAT, PEOPLE, STRAY, USER, type Fixture } from "./fixture";
import { accounted, look, mindAt, notesOf, turnOf, versionsOf } from "./look";
import { type ShippedParts, shippedParts } from "./parts";
import { TREE as tree } from "./tree";

describe("what today's build recorded beside each turn", () => {
  let fixture: Fixture;
  let data: string;
  let report: MigrationReport;
  let parts: ShippedParts;

  /** The harness chat's notes the run wrote, as its own agents read them. */
  async function notes(): Promise<Map<string, string>> {
    const own = await notesOf(data, CHAT.harness);
    if (own === null) throw new Error("the harness chat has no folders");
    return own;
  }

  beforeAll(async () => {
    fixture = await buildFixture("operator");
    await rm(join(fixture.userFolder, STRAY));
    data = join(fixture.root, "rpe-data");
    const first = await migrate(fixture.sources, { data, env: fixture.named, tree, now: () => new Date("2026-11-14T09:00:00.000Z") });
    expect(first.ran).toBe(true);
    report = first.report;
    parts = await shippedParts(["story-brief", "story-so-far"]);
  });

  afterAll(async () => {
    parts.remove();
    await fixture.remove();
  });

  test("each character's mind files are on its record in the cast, word for word, as each turn left them, marked imported and not yet filed", async () => {
    await look(data, async (db, s) => {
      const first = await turnOf(db, CHAT.harness, "m-h2", 0);
      const lit = await turnOf(db, CHAT.harness, "m-h6", 0);
      const ada = PEOPLE.ada.name;
      const bo = PEOPLE.bo.name;
      // The first reply's turn: every file its area held, each on the character the world names.
      expect(await mindAt(db, s, CHAT.harness, ada, first)).toEqual({
        "core.md": { kind: "imported", file: "core.md", text: AREAS["gen-1"]["minds/e-ada/core.md"], entity: "e-ada", filed: false },
        "memory.md": { kind: "imported", file: "memory.md", text: AREAS["gen-1"]["minds/e-ada/memory.md"], entity: "e-ada", filed: false },
      });
      expect(await mindAt(db, s, CHAT.harness, bo, first)).toEqual({ "profile.md": { kind: "imported", file: "profile.md", text: AREAS["gen-1"]["minds/e-bo/profile.md"], entity: "e-bo", filed: false } });
      // Each swipe of the last reply as it left them: the one not shown changed Ada's core; the one shown changed it its own way and removed Bo's profile.
      expect((await mindAt(db, s, CHAT.harness, ada, lit))["core.md"]?.text).toBe(AREAS["gen-2"]["minds/e-ada/core.md"]);
      expect(Object.keys(await mindAt(db, s, CHAT.harness, bo, lit))).toEqual(["profile.md"]);
      const head = await mindAt(db, s, CHAT.harness, ada, null);
      expect(new TextEncoder().encode(String(head["core.md"]?.text))).toEqual(new TextEncoder().encode(AREAS["gen-3"]["minds/e-ada/core.md"]));
      expect(head["memory.md"]?.text).toBe(AREAS["gen-1"]["minds/e-ada/memory.md"]);
      expect(await mindAt(db, s, CHAT.harness, bo, null)).toEqual({});
    });
  });

  test("the report counts the mind files where they landed, against what it found: every version found is on a record, none kept in the backup only", () => {
    accounted(report);
    const minds = report.carried?.minds;
    expect(minds?.versions).toBe(report.rows.find((r) => r.row === "mind-files")?.inside?.count);
    expect(minds).toMatchObject({ unlisted: 0, untied: 0, shared: 0, gone: 0, apart: [] });
    expect(minds?.characters.map((c) => [c.entity, c.files])).toEqual([
      ["e-ada", ["core.md", "memory.md"]],
      ["e-bo", ["profile.md"]],
    ]);
    const text = reportText(report);
    const what = report.rows.find((r) => r.row === "mind-files")?.what ?? "";
    expect(text).toContain(`  ${what}: On each character's record in the cast, word for word, per turn, marked imported and not yet filed (the cast's mind part): 5 version(s) of 3 file(s) of 2 character(s), 5 of the 5 found in the previous build's areas\n`);
    const kept = text.slice(text.indexOf("Kept in the backup only"));
    expect(kept).not.toContain(what);
  });

  test("the story record's beats, strikes and drafts are in RPE's story record, each on its turn, so the story so far and the story brief are not empty", async () => {
    await look(data, async (db, s, store) => {
      const at = (turn: string | null) => ({ store, user: USER, chat: CHAT.harness, turn });
      const lit = await turnOf(db, CHAT.harness, "m-h6", 0);
      // At the chat's head: the first reply's beat and the shown swipe's; the draft, open and due, in the brief.
      expect((await storyRecordParts(at(null))).beats.map((b) => b.text)).toEqual(["Fog came.", "The lamp stayed dark."]);
      const brief = await storyBrief({ ...at(null), layout: parts.template("story-brief") });
      expect(brief.fields.futures?.items.map((f) => f.text)).toEqual(["A ship comes in at dawn."]);
      expect(brief.text).toContain("A ship comes in at dawn.");
      // On the swipe not shown: the beat it struck dropped, its own beat with who and where by name, every field written, the draft it settled closed.
      const record = await StoryRecord.read(store, USER, await storyAt(s, CHAT.harness, lit));
      expect(record.of("beat").map((b) => b.fields.text)).toEqual(["Ada lit the lamp."]);
      expect(record.items.get("b:b1")).toMatchObject({ dropped: true, fields: { text: "Fog came.", why: "The fog came after the lamp was lit." } });
      expect(record.items.get("b:b2")?.fields).toEqual({ text: "Ada lit the lamp.", who: [PEOPLE.ada.name, PEOPLE.bo.name], place: "Home", kind: "do", surface: "The lamp glows.", quotes: [], time: "Thu 1 Jan 2026, 12:30 AM", decided_by: "author", settles: null });
      expect(record.items.get("fu:d1")).toMatchObject({ closedBy: lit, fields: { text: "A ship comes in at dawn.", tier: 2, due: 0, who: [PEOPLE.bo.name], place: "Home", notes: null, state: "settled" } });
      expect((await storyBrief({ ...at(lit), layout: parts.template("story-brief") })).fields.futures).toBeUndefined();
      // Each row says the migration wrote it.
      expect(record.items.get("b:b2")?.rows.map((r) => r.by)).toEqual(["migration"]);
    });
  });

  test("each casting is in the cast on its turn, and the casting the player pinned is pinned", async () => {
    await look(data, async (db, s, store) => {
      const line = await chatLine(s, CHAT.harness);
      const ada = await findCharacter(db, USER, line, PEOPLE.ada.name);
      const bo = await findCharacter(db, USER, line, PEOPLE.bo.name);
      if (ada === null || bo === null) throw new Error("a person of the chat has no character");
      const head = await CastRecord.read(store, USER, await castAt(s, CHAT.harness, null));
      expect(castingInForce(head, ada)).toEqual({ as: "principal", pinned: true, line: null, group: null, parked: false });
      // Bo was cast on the swipe that doesn't show: there, and only there.
      expect(castingInForce(head, bo)).toBeNull();
      const lit = await CastRecord.read(store, USER, await castAt(s, CHAT.harness, await turnOf(db, CHAT.harness, "m-h6", 0)));
      expect(castingInForce(lit, bo)).toEqual({ as: "supporting", pinned: false, line: null, group: null, parked: false });
      expect(lit.castingOf(bo.id)).toEqual({ as: "supporting", line: null });
    });
    expect(report.carried?.story).toMatchObject({ beats: 3, struck: 1, futures: 2, castings: 2, pinned: 1, leftOut: 0, shared: 0, unheld: 0, apart: [] });
    expect(report.carried?.story.byChat.find((c) => c.chat === CHAT.harness)).toEqual({ chat: CHAT.harness, beats: 3, struck: 1, futures: 2, castings: 2, perceptions: 1, takenIn: 0, exposureLeft: 0, digestedUnknown: 0 });
    const found = report.rows.find((r) => r.row === "story-record")?.inside?.count;
    expect(found).toBe(3 + 1 + 2 + 2);
    expect(reportText(report)).toContain("RPE's story record and cast, each on the turn whose record held it; each swipe's record also kept word for word beside its turn in the migration's imported_record, read-only: 3 beat(s), 1 struck, 2 draft(s) as proposed futures, 2 casting(s) in the cast, 1 pinned as you pinned them, 8 of the 8 entr(ies) found in the previous build's records; 1 perception(s) in the cast for whom each beat reached, as its exposure says, and 0 of them marked taken in, for the principals whose mind had taken the beats in (so only later beats reach them as not yet taken in)\n");
  });

  test("the Author's notes are in the chat's own notes folder as they stand at the reply the chat shows, and each change a turn made to them is a version on that turn in RPE's own history of notes", async () => {
    const files = await notes();
    // The shown swipe's area, though the swipe the chat doesn't show was written after it.
    expect(files.get("notebook.md")).toBe(AREAS["gen-3"]["notebook.md"]);
    const versions = await versionsOf(data, CHAT.harness);
    const notebook = versions.filter((v) => v.path === "notebook.md");
    expect(notebook.map((v) => v.after)).toEqual(expect.arrayContaining([AREAS["gen-1"]["notebook.md"], AREAS["gen-2"]["notebook.md"], AREAS["gen-3"]["notebook.md"]]));
    // Only the versions of turns that stand on the chat's path stand, and the newest of them is what the folder holds.
    expect(notebook.filter((v) => v.stands).at(-1)?.after).toBe(AREAS["gen-3"]["notebook.md"]);
    expect(versions.find((v) => v.path === "author/prepare.md")).toMatchObject({ before: null, after: AREAS["gen-1"]["author/prepare.md"] });
    // No mind file among the notes: they are the characters'.
    expect([...files.keys()].filter((p) => p.includes("minds/"))).toEqual([]);
    // Every version found is counted where it is: those a turn wrote are recorded; the chat's area before any turn, which no turn ended with, is in the backup only.
    const all = new Set(Object.values(AREAS).flatMap((a) => Object.entries(a).flatMap(([p, t]) => (p.startsWith("minds/") ? [] : [`${p}\u0000${t}`]))));
    expect(report.carried?.ownFiles?.versions).toBe(versions.length);
    expect(report.carried?.ownFiles?.untied).toBe(1);
    expect(report.rows.find((r) => r.row === "author-notes")?.inside?.count).toBe(all.size);
    expect(report.rows.find((r) => r.row === "author-notes")?.count).toMatchObject({ found: 12, carried: 12, backup: 0 });
  });

  test("a second run over the same data duplicates nothing: each character once, the same rows read the same, the same notes, the migration's own tables the same", async () => {
    const snapshot = async (): Promise<unknown> => ({
      ...(await look(data, async (db, s, store) => ({
        characters: (await db.all<{ name: string }>('SELECT name FROM "character" WHERE "user" = ? ORDER BY n', [USER])).map((c) => c.name),
        counts: Object.fromEntries(await Promise.all(["character", "change", "migration_person", "migration_file"].map(async (t) => [t, (await db.get<{ n: number }>(`SELECT count(*) AS n FROM "${t}" WHERE "user" = ?`, [USER]))?.n]))),
        ada: await mindAt(db, s, CHAT.harness, PEOPLE.ada.name, null),
        bo: await mindAt(db, s, CHAT.harness, PEOPLE.bo.name, await turnOf(db, CHAT.harness, "m-h6", 0)),
        beats: (await storyRecordParts({ store, user: USER, chat: CHAT.harness, turn: null })).beats,
      }))),
      notes: await notes(),
    });
    const before = await snapshot();
    const second = await migrate(fixture.sources, { data, env: fixture.named, tree, now: () => new Date("2026-11-14T10:00:00.000Z") });
    expect(second.ran).toBe(true);
    expect(second.report.imports?.find((c) => c.chatId === CHAT.harness)?.outcome).toBe("replaced");
    expect(second.report.carried?.ownFiles).toMatchObject({ removed: 0, changed: 0 });
    expect(await snapshot()).toEqual(before);
  });

  test("a migrated chat's first briefing says it was migrated and what was carried, laid out by the shipped part; a chat no run imported has none", async () => {
    const shipped = await shippedParts([MIGRATED_PART, "notices"]);
    try {
      const fields = await look(data, (db, _s, store) => migratedChat({ db, store, user: USER, chat: CHAT.harness }));
      if (fields === null) throw new Error("the harness chat was migrated");
      const carried = shipped.template(MIGRATED_PART).render(fields).text.trimEnd();
      expect(shipped.lines("notices").line(MIGRATED_NOTICE, { carried })).toBe(`This chat was carried over from the earlier build. Its state, cast and story record are as that build left them. ${carried}`);
      expect(carried.split("\n")).toEqual([
        "It was played by the earlier build's harness engine, and its 3 turn(s) were carried, each with what it changed.",
        "Mind files from the earlier build, on each character's record word for word, not yet filed:",
        `- ${PEOPLE.ada.name}: core.md, memory.md`,
        `- ${PEOPLE.bo.name}: profile.md`,
        "Where the earlier build's minds pack kept notes of a character (its summary, notes, commitments, what it witnessed, its last mind), they are on the character's record too, as `minds`, not yet filed. Each character files what it carried when its record is put in order, which the player starts (the Cast page's Put in order, or the bootstrap job).",
        "From the earlier build's story record: 3 beat(s) and 1 strike(s) on the timeline, 2 draft(s) as proposed futures, 2 casting(s) in the cast.",
        "The Author's notes from the earlier build are in `persistent-workspace`, as the reply now shown left them; each earlier version is in the notes' own history, on the turn that wrote it, so showing an earlier reply puts its notes back; what it had learned is in `persistent-workspace/learned`.",
      ]);
      expect(await look(data, (db, _s, store) => migratedChat({ db, store, user: USER, chat: CHAT.plain }))).toBeNull();
      // A chat whose replies were written with no turn played: the engine alone, no count of turns, nothing of the minds pack's notes.
      expect(shipped.template(MIGRATED_PART).render({ played: { engine: "harness" } }).text.trimEnd()).toBe("It was played by the earlier build's harness engine.");
    } finally {
      shipped.remove();
    }
  });
});
