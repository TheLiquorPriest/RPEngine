// Notes follow the turn (plan §5.1), on a real tree in a temporary folder, the notes written through the
// file port as agents write them: a swipe takes a turn's notes away and flipping back puts them back; the
// user's edits, their own notes and the notes a migration carried survive; a branch starts with the
// notes of its branch point; and a sub-agent's dropped writes go while the lead's stay. Which turns stand
// at each turn's start is given as the turn lane gives it. Every name and text is invented.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import type { AgentRef } from "../../src/shared/host-contracts";
import type { FileOp } from "rp-harness/contracts";
import { KIT_SEED } from "./fixtures";
import { CHATS_FOLDER, NOTES_FOLDER, TreeNotes } from "../../src/tree/index";
import { KIT_NAMES, type LaidTree, layTree } from "./fixtures";

const USER = KIT_SEED.scope.user;
const CHAT = KIT_SEED.scope.chat;
const LEAD: AgentRef = { id: "lead-1", definition: "author" };
const SUB: AgentRef = { id: "gm-1", definition: "gm", parent: "lead-1" };
/** The folder of the notes these tests write, below the notes folder: one the kit's seed does not have. */
const STORY = "harbour";

describe("notes that follow the turn", () => {
  let place: string;
  let tree: LaidTree;
  let notes: TreeNotes;

  beforeEach(async () => {
    place = await mkdtemp(join(tmpdir(), "rpe-notes-"));
    tree = await layTree(KIT_SEED, place);
    notes = new TreeNotes({ files: tree.files, db: tree.db, writes: tree.writes, chats: tree.chats });
  });

  afterEach(async () => {
    await tree.close();
    await rm(place, { recursive: true, force: true });
  });

  /** A chat's notes folder on disk. */
  const folderOf = async (chat: string): Promise<string> => {
    const at = await tree.chats.folders(USER, chat);
    if (at === null) throw new Error(`chat ${chat} is not placed`);
    return join(tree.files, CHATS_FOLDER, at.character, at.chat, NOTES_FOLDER);
  };

  /** An agent's change to a note of `STORY`, in a turn, through the port. */
  const agentWrites = async (turn: string, name: string, op: FileOp, by: AgentRef = LEAD, chat = CHAT): Promise<void> => {
    const done = await tree.port.write({ user: USER, chat, session: "s-1", turn }, `${NOTES_FOLDER}/${STORY}/${name}`, op, by);
    expect(done.status).toBe("written");
  };
  const write = (text: string): FileOp => ({ op: "write", text });

  /** The notes of `STORY` on disk, by name. */
  const story = async (chat = CHAT): Promise<Record<string, string>> => {
    const folder = join(await folderOf(chat), STORY);
    const found = await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => []);
    const out: Record<string, string> = {};
    for (const d of found.filter((d) => d.isFile()).sort((a, b) => (a.name < b.name ? -1 : 1))) out[relative(folder, join(d.parentPath, d.name))] = await readFile(join(d.parentPath, d.name), "utf8");
    return out;
  };

  /** The chat's notes put at the start of the turn that `turns` ends with. */
  const at = (turns: string[], chat = CHAT, branchOf: string | null = null) => notes.follow(USER, chat, { turns, branchOf });

  test("a note written in turn 3 is gone once turn 3 is swiped, and back when the swipe is flipped back; the swipe's own notes go then", async () => {
    await at(["t1"]);
    await agentWrites("t1", "ada.md", write("Ada distrusts the guard.\n"));
    await at(["t1", "t2"]);
    await at(["t1", "t2", "t3"]);
    await agentWrites("t3", "fog.md", write("The fog came.\n"));
    await agentWrites("t3", "ada.md", { op: "edit", old: "distrusts", new: "trusts" });
    expect(await story()).toEqual({ "ada.md": "Ada trusts the guard.\n", "fog.md": "The fog came.\n" });

    // Turn 3 swiped: its swipe starts where turn 2 left the notes.
    expect(await at(["t1", "t2", "t3b"])).toEqual({ undone: 2, redone: 0, kept: [], started: 0 });
    expect(await story()).toEqual({ "ada.md": "Ada distrusts the guard.\n" });
    await agentWrites("t3b", "rain.md", write("Rain on the sea.\n"));

    // The swipe flipped back to turn 3, and the next turn played on it.
    expect(await at(["t1", "t2", "t3", "t4"])).toEqual({ undone: 1, redone: 2, kept: [], started: 0 });
    expect(await story()).toEqual({ "ada.md": "Ada trusts the guard.\n", "fog.md": "The fog came.\n" });

    // A continue of turn 4 keeps what turn 4 wrote; putting the notes at the same place again changes nothing.
    await agentWrites("t4", "ada.md", { op: "append", text: "She says so twice.\n" });
    expect(await at(["t1", "t2", "t3", "t4"])).toEqual({ undone: 0, redone: 0, kept: [], started: 0 });
    expect((await story())["ada.md"]).toBe("Ada trusts the guard.\nShe says so twice.\n");
  });

  test("the user's edits between turns, their own notes and the notes a migration carried survive a swipe", async () => {
    const imported = join(await folderOf(CHAT), "imported", "notebook.md");
    await mkdir(join(await folderOf(CHAT), "imported"), { recursive: true });
    await writeFile(imported, "The old notebook: the bell rang at dusk.\n");
    await at(["t1"]);
    await agentWrites("t1", "ada.md", write("Ada distrusts the guard.\n"));
    await at(["t1", "t2"]);
    // Between turns 2 and 3 the user changes a note, and starts one of their own.
    await writeFile(join(await folderOf(CHAT), STORY, "ada.md"), "Ada distrusts the guard, and the user says why.\n");
    await writeFile(join(await folderOf(CHAT), STORY, "mine.md"), "My own note.\n");
    await at(["t1", "t2", "t3"]);
    await agentWrites("t3", "ada.md", { op: "append", text: "Turn 3 adds a line.\n" });
    await agentWrites("t3", "fog.md", write("The fog came.\n"));
    const done = await tree.port.write({ user: USER, chat: CHAT, session: "s-1", turn: "t3" }, `${NOTES_FOLDER}/imported/notebook.md`, { op: "edit", old: "dusk", new: "dawn" }, LEAD);
    expect(done.status).toBe("written");
    // Between turns 3 and 4 the user changes a note turn 3 wrote.
    await writeFile(join(await folderOf(CHAT), STORY, "fog.md"), "The fog came, and the user kept it.\n");

    const swiped = await at(["t1", "t2", "t3b"]);
    expect(swiped).toEqual({ undone: 2, redone: 0, kept: [`${NOTES_FOLDER}/${STORY}/fog.md`], started: 0 });
    expect(await story()).toEqual({ "ada.md": "Ada distrusts the guard, and the user says why.\n", "fog.md": "The fog came, and the user kept it.\n", "mine.md": "My own note.\n" });
    expect(await readFile(imported, "utf8")).toBe("The old notebook: the bell rang at dusk.\n");
  });

  test("a branch starts with the notes of its branch point, and the chat it came from keeps its own", async () => {
    await at(["t1"]);
    await agentWrites("t1", "a.md", write("One.\n"));
    await at(["t1", "t2"]);
    await agentWrites("t2", "a.md", write("Two.\n"));
    await agentWrites("t2", "b.md", write("Bee.\n"));
    await at(["t1", "t2", "t3"]);
    await agentWrites("t3", "c.md", write("Sea.\n"));
    const source = { "a.md": "Two.\n", "b.md": "Bee.\n", "c.md": "Sea.\n" };

    await tree.chats.place(USER, "chat-at-2", { character: KIT_NAMES.character, chat: { name: "The Bell, at turn two" } });
    const moved = await at(["t1", "t2", "b1"], "chat-at-2", CHAT);
    expect(moved).toMatchObject({ undone: 1, redone: 0, kept: [] });
    expect(moved.started).toBeGreaterThanOrEqual(3);
    expect(await story("chat-at-2")).toEqual({ "a.md": "Two.\n", "b.md": "Bee.\n" });

    await tree.chats.place(USER, "chat-at-1", { character: KIT_NAMES.character, chat: { name: "The Bell, at turn one" } });
    await at(["t1", "c1"], "chat-at-1", CHAT);
    expect(await story("chat-at-1")).toEqual({ "a.md": "One.\n" });

    // The branch's own turn writes in the branch alone; started once, it is not started again.
    await agentWrites("b1", "d.md", write("Dee.\n"), LEAD, "chat-at-2");
    expect(await at(["t1", "t2", "b1", "b2"], "chat-at-2", CHAT)).toEqual({ undone: 0, redone: 0, kept: [], started: 0 });
    expect(await story("chat-at-2")).toEqual({ "a.md": "Two.\n", "b.md": "Bee.\n", "d.md": "Dee.\n" });
    expect(await at(["t1", "t2", "t3", "t4"])).toEqual({ undone: 0, redone: 0, kept: [], started: 0 });
    expect(await story()).toEqual(source);
  });

  test("a sub-agent's dropped writes are gone and the lead's stay, and no later turn puts them back", async () => {
    await at(["t1"]);
    await agentWrites("t1", "ada.md", write("Ada distrusts the guard.\n"));
    await at(["t1", "t2"]);
    await agentWrites("t2", "plan.md", write("The lead's plan.\n"));
    await agentWrites("t2", "clue.md", write("The GM's clue.\n"), SUB);
    await agentWrites("t2", "ada.md", write("Ada, as the GM had her.\n"), SUB);

    expect(await notes.drop(USER, CHAT, "t2", SUB.id)).toEqual({ undone: 2, redone: 0, kept: [], started: 0 });
    expect(await story()).toEqual({ "ada.md": "Ada distrusts the guard.\n", "plan.md": "The lead's plan.\n" });
    expect(await at(["t1", "t2", "t3"])).toEqual({ undone: 0, redone: 0, kept: [], started: 0 });
    expect(await story()).toEqual({ "ada.md": "Ada distrusts the guard.\n", "plan.md": "The lead's plan.\n" });
  });

  test("non-note agent writes in the workspace are undone on swipe or drop, while writes under an agent's own cache/ stay", async () => {
    const chatFolder = join(await folderOf(CHAT), "..");
    const scope = (turn: string) => ({ user: USER, chat: CHAT, session: "s-1", turn });
    const wrote = (turn: string, path: string, op: FileOp, by: AgentRef = LEAD) => tree.port.write(scope(turn), path, op, by);
    /** The workspace on disk, by path below it. */
    const workspace = async (): Promise<Record<string, string>> => {
      const folder = join(chatFolder, "workspace");
      const found = await readdir(folder, { recursive: true, withFileTypes: true });
      const out: Record<string, string> = {};
      for (const d of found.filter((d) => d.isFile()).sort((a, b) => (a.name < b.name ? -1 : 1))) out[relative(folder, join(d.parentPath, d.name))] = await readFile(join(d.parentPath, d.name), "utf8");
      return out;
    };

    // Made with the chat's level, and given to agents as writable: the shared folder to every agent, its definition's own to each; the
    // story's other agents (not a character's) write the characters' folders (`workspace/cast/`) too, and a job of no chat has no workspace.
    expect((await readdir(join(chatFolder, "workspace"))).sort()).toEqual(["agents", "shared"]);
    expect((await tree.port.places(scope("t1"))).writable).toContain("workspace/shared/");
    expect(await tree.port.places(scope("t1"), SUB)).toMatchObject({ own: "workspace/agents/gm/" });
    // No agent's file tools reach a folder of shared windows: the chat's own, its session's, its turn's.
    expect((await tree.port.places(scope("t1"), SUB)).unreached).toEqual(["windows/", "sessions/s-1/windows/", "sessions/s-1/turns/turn-1-t1/windows/"]);
    expect((await tree.port.places(scope("t1"), SUB)).writable).toEqual(expect.arrayContaining(["workspace/shared/", "workspace/agents/gm/", "workspace/cast/"]));
    expect(await wrote("t1", "workspace/agents/author/plan.md", write("Not the GM's.\n"), SUB)).toMatchObject({ status: "refused" });
    expect(await wrote("t1", "workspace/cast/c1/diary.md", write("Left for c1.\n"), SUB)).toMatchObject({ status: "written" });
    expect(await tree.port.write({ user: USER, session: "s-1" }, "workspace/shared/map.md", write("Nowhere.\n"), LEAD)).toMatchObject({ status: "refused" });

    await at(["t1"]);
    await at(["t1", "t2"]);
    await agentWrites("t2", "fog.md", write("The fog came.\n"));
    expect(await wrote("t2", "workspace/shared/map.md", write("The harbour, drawn.\n"))).toMatchObject({ status: "written", path: "workspace/shared/map.md", kind: "notes" });
    expect(await wrote("t2", "workspace/shared/map.md", { op: "append", text: "A pier.\n" })).toMatchObject({ status: "written" });
    expect(await wrote("t2", "workspace/agents/gm/plan.md", write("The GM's plan.\n"), SUB)).toMatchObject({ status: "written" });
    // Writes under an agent's own cache/ are NOT recorded against the turn and stay across swipe and drop.
    expect(await wrote("t2", "workspace/agents/gm/cache/scratch.txt", write("Cached scratch.\n"), SUB)).toMatchObject({ status: "written" });
    expect(await workspace()).toEqual({
      "agents/gm/cache/scratch.txt": "Cached scratch.\n",
      "agents/gm/plan.md": "The GM's plan.\n",
      "cast/c1/diary.md": "Left for c1.\n",
      "shared/map.md": "The harbour, drawn.\nA pier.\n",
    });

    // Turn 2 swiped: its note AND its workspace writes outside own cache/ are undone; t1's write and own cache/ stay.
    expect(await at(["t1", "t2b"])).toEqual({ undone: 4, redone: 0, kept: [], started: 0 });
    expect(await story()).toEqual({});
    expect(await workspace()).toEqual({
      "agents/gm/cache/scratch.txt": "Cached scratch.\n",
      "cast/c1/diary.md": "Left for c1.\n",
    });

    // Switching back to t2 puts t2's workspace writes back too.
    expect(await at(["t1", "t2"])).toEqual({ undone: 0, redone: 4, kept: [], started: 0 });
    expect(await workspace()).toEqual({
      "agents/gm/cache/scratch.txt": "Cached scratch.\n",
      "agents/gm/plan.md": "The GM's plan.\n",
      "cast/c1/diary.md": "Left for c1.\n",
      "shared/map.md": "The harbour, drawn.\nA pier.\n",
    });

    // Dropping the sub-agent's writes on t2 undoes its workspace write (plan.md) while keeping its own cache/ and the lead's writes.
    expect(await notes.drop(USER, CHAT, "t2", SUB.id)).toEqual({ undone: 1, redone: 0, kept: [], started: 0 });
    expect(await workspace()).toEqual({
      "agents/gm/cache/scratch.txt": "Cached scratch.\n",
      "cast/c1/diary.md": "Left for c1.\n",
      "shared/map.md": "The harbour, drawn.\nA pier.\n",
    });

    // A swipe's own turn writes both, then is replaced: both its note and its workspace write are undone.
    await at(["t1", "t2b"]);
    await agentWrites("t2b", "rain.md", write("Rain on the sea.\n"));
    expect(await wrote("t2b", "workspace/shared/rain.md", write("Rain, as the Author saw it.\n"))).toMatchObject({ status: "written" });
    expect(await at(["t1", "t3"])).toEqual({ undone: 2, redone: 0, kept: [], started: 0 });
    expect(await story()).toEqual({});
    expect(await workspace()).toEqual({
      "agents/gm/cache/scratch.txt": "Cached scratch.\n",
      "cast/c1/diary.md": "Left for c1.\n",
    });
  });
});
