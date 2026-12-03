// The words of the Author's own files (plan §10.3, E.2, E.7): `TURN.md` asks for intent first, then a
// look, then a decision on how deep to go, in that order; each behaviour is asked for once, in the one
// home D.2 gives it, a workflow among them (`workflows/`). How much the Author is handed is held live,
// in tokens, by `rig.test.ts`. The one-home check reads
// D.2's rows (`homes.ts`) and, for each row whose home a texts package has worded, finds the marker
// phrases of its ask in its home on one line and in no other shipped file, but on a line that names the
// home. Each later texts package adds the rows of the files it words (`WORDED`, `LATER`); each row's check
// is shown to fail on a scratch copy of the set that repeats the ask elsewhere.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { changed, openSet, type OpenSet, shippedTexts } from "./set";
import { HOMES, type Row } from "./homes";

const SHIPPED = shippedTexts();

/** A text as the checks compare it: lower case, every run of white space one space. */
const flat = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();

/** The lines of a text, flattened, none empty. */
const linesOf = (text: string): string[] => text.split("\n").map(flat).filter((line) => line !== "");

/** What a home is called in a line that names it, so that the line may repeat what the home asks. */
const NAMES: Record<string, string[]> = {
  "TURN.md": ["turn.md"],
  "WRITING.md": ["writing.md"],
  "SIMULATION.md": ["simulation.md"],
  "ALL-AGENTS.md": ["all-agents.md", "file for every agent"],
  ".agents/author.md": ["author.md", "author's definition"],
  ".agents/narrator.md": ["narrator.md"],
  ".agents/gm.md": ["gm.md", "gm's definition"],
  ".agents/indexer.md": ["indexer.md", "indexer's instructions", "indexer's file"],
  "PRESET.md": ["preset.md"],
  ".agents/editor.md": ["editor.md", "editor's definition"],
  ".agents/character.md": ["character.md", "character's definition"],
  ".agents/ensemble.md": ["ensemble.md", "ensemble's definition"],
  ".agents/director.md": ["director.md", "director's definition"],
  ".agents/gm-assistant.md": ["gm-assistant.md"],
  ".prompts/skills.md": ["skills.md"],
  ".rules/perceptions.md": ["perceptions rule", "perceptions.md"],
  "workflows/line.md": ["line.md", "workflow `line`"],
  "workflows/scene.md": ["scene.md", "workflow `scene`"],
  "workflows/production.md": ["production.md", "workflow `production`"],
  "workflows/skip.md": ["skip.md", "workflow `skip`"],
  "workflows/ruling.md": ["ruling.md", "workflow `ruling`"],
  ".skills/outline/SKILL.md": ["skill `outline`"],
  ".skills/campfire/SKILL.md": ["skill `campfire`"],
  "workflows/edited.md": ["edited.md", "workflow `edited`"],
  "workflows/earlier.md": ["earlier.md", "workflow `earlier`"],
  "workflows/unplayed.md": ["unplayed.md", "workflow `unplayed`"],
  "workflows/no-premise.md": ["no-premise.md", "workflow `no-premise`"],
  "workflows/base-older.md": ["base-older.md", "workflow `base-older`"],
  "workflows/swipe.md": ["swipe.md", "workflow `swipe`"],
  "workflows/delete.md": ["delete.md", "workflow `delete`"],
};

/**
 * The rows this wave words: each by the start of its D.2 behaviour, with the phrases of its ask, as the
 * home says them. A row that has more than one ask has a phrase for each.
 */
const WORDED: { row: string; markers: string[] }[] = [
  { row: "The intent record, first", markers: ["write your intent record"] },
  { row: "Looking where the message points, then", markers: ["look there with the tool your definition names for it", "say so in one line after your intent record"] },
  { row: "Settling the engine lane each turn", markers: ["every turn the engine lane is settled against the reply as it went out"] },
  { row: "Asking the GM to set the map", markers: ["set the map when a scene opens on a mapped place"] },
  { row: "Adding to the player model", markers: ["add it to the player model"] },
  { row: "The horizon for the next turn", markers: ["set the horizon for the next turn"] },
  { row: "When a scene ends, and when a chapter turns", markers: ["a scene ends when", "a chapter turns when"] },
  { row: "Starting the mapping, indexing and summarizing jobs", markers: ["mapping the prompt, with the agent `mapper`", "indexing lore, with the agent `indexer`", "summarizing a stretch of the past that has beats"] },
  { row: "Writing a turn's steps down with `todo`", markers: ["write the steps down with `todo`"] },
  { row: "Choosing how a turn is run by what its reply carries", markers: ["choose by what the reply carries for the story, not by habit"] },
  { row: "A turn the story turns on is planned", markers: ["nobody writes a word of the reply until the turn is planned with the heads"] },
  { row: "A reply that is dialogue alone", markers: ["speaks them straight to the player", "do not mend the part"] },
  { row: "Keeping what the turn needs in its window", markers: ["let go, in one call, of everything this turn is not worked or written from", "what stays: the player's newest message", "what the reply is made from stays until the reply is made"] },
  { row: "Turning the window over between the stages", markers: ["turn the window over between stages", "go on from a fresh window: `window` with `handoff`, a note that says what you decided and what is left to do"] },
  { row: "Composing what an agent it starts is sent", markers: ["is yours to compose", "hand on what you hold by its name; do not retell it in the brief"] },
  { row: "Giving heavy reading", markers: ["is better given away than carried in your window", "`task` starts every piece at once", "where you want one thing out of a long read and not the read itself, ask it as a question"] },
  { row: "Saying which activated lore entries it keeps", markers: ["say which entries you keep"] },
  { row: "Settling a turn once the reply is out", markers: ["now the turn is settled, and the heads settle it", "you wait for neither"] },
  { row: "Before the reply, only what the reply depends on", markers: ["what the reply depends on comes before it"] },
  { row: "The Author's record of the turn", markers: ["write your record of the turn"] },
  { row: "Settling both lanes against an edited reply", markers: ["saved differently from what you released"] },
  { row: "After the player edits an earlier message", markers: ["an earlier reply now shows another swipe"] },
  { row: "A stretch played without the Author", markers: ["a stretch was played without you"] },
  { row: "A past nobody has read closely", markers: ["a past nobody has read closely"] },
  { row: "Who writes a reply", markers: ["who writes a reply is yours to decide, reply by reply", "the narrator writes it where this chat's notes on writing"] },
  { row: "Handing the prose to the narrator", markers: ["attach them by name (`attach`, the window or the answer of the call that brought them or the file you set them down in)", "the brief and what you attach to it are all the narrator has of the turn"] },
  { row: "A reply written a part at a time", markers: ["a reply of more than one movement is written in parts", "each part is kept in the turn's reply draft under the name you give it"] },
  { row: "Reading a draft before release", markers: ["read each draft against its brief and against the moment as it was decided", "cut what was added, or send the part back with what to change"] },
  { row: "A reply the story turns on is read by others", markers: ["for a reply the story turns on, have it read by others before it goes"] },
  { row: "The narrator's brief", markers: ["the point of view, the beats in order with each outcome decided, what must and must not be said, where it stops"] },
  { row: "The narrator writing live only", markers: ["only when the brief leaves nothing to add"] },
  { row: "What leads when story, lore and rules disagree", markers: ["when the story as told and the recorded game state disagree", "apply it anyway and let the report stand", "put what a report said in your answer"] },
  { row: "When the GM rolls", markers: ["the gm rolls when an outcome is uncertain"] },
  { row: "What is tracked closely and what loosely", markers: ["what is tracked closely", "a level never decides whether a change is applied"] },
  { row: "Saying where a recorded thing comes from", markers: ["say where it comes from"] },
  { row: "What a window is and how it is kept", markers: ["keeping your window to what the work needs is part of doing the work well", "`let_go` takes a thing out of your later calls", "`handoff` goes on in a fresh window"] },
  { row: "Handing on what an agent holds by its name", markers: ["what you hold, you hand on by its name", "a retelling loses the words, and is one more copy for you to carry"] },
  { row: "Asking for one thing out of a long text", markers: ["a reading tool that takes `question` has a reader read the whole and answer you"] },
  { row: "Splitting work that falls into pieces", markers: ["work that falls into pieces that do not wait on each other is started together", "what must be decided as one thing, decide yourself"] },
  { row: "Never deciding for the player's character", markers: ["never decide what the player's character does"] },
  { row: "Notes are notes", markers: ["your notes are notes"] },
  { row: "What the narrator may add", markers: ["add texture freely"] },
  { row: "What comes with the narrator's brief", markers: ["write from those words themselves"] },
  { row: "A part at a time, as the narrator writes it", markers: ["write that stretch and stop there", "asked for the next part, you still hold what you wrote"] },
  { row: "What the narrator does with its window", markers: ["the prompt is the contract and the voice of the reply: keep it whole"] },
  { row: "Reading the list of skills against the turn", markers: ["load every skill whose moment this is before you go on", "they are set out whole in front of you"] },
  { row: "A skill set out whole before an agent", markers: ["a skill set out whole below is already before you"] },
  { row: "Reading a draft before it goes, as the editor", markers: ["you do not rewrite the draft: what to do with what you found is the author's"] },
  { row: "That the Author decides", markers: ["they are not yours to set aside"] },
  { row: "How the GM rules, stages changes", markers: ["stage those changes with `world_apply`", "with the chat's tidy-up switch on"] },
  { row: "What an index line holds", markers: ["one of character, place, item, faction, rule, event, concept, style"] },
  { row: "How a prompt is mapped, with the kinds", markers: ["one slice for each thing a reader would call one thing", "a fixed slice by its text"] },
  { row: "Perceptions: for every principal", markers: ["name the secret by its id", "whichever comes first", "write each before that character acts"] },
  { row: "On a chat with no premise yet", markers: ["a chat with no premise yet"] },
  { row: "On a swipe or regenerate", markers: ["assume the player wants a different telling, not a different world", "the earlier attempt's opening, structure or key images"] },
  { row: "After a deletion", markers: ["do not refer to what was deleted"] },
  { row: "Someone who was away comes back", markers: ["their life off stage is settled before they act"] },
  { row: "The company, for the Author", markers: ["say to each what this turn asks of its area", "read them first: they tell you the record stands", "reach it as an agent of the turn instead"] },
  { row: "What reaches a character's session", markers: ["nothing you, the gm or another character holds reaches it by your words"] },
  { row: "A moment in which something must be right", markers: ["a choice of theirs is theirs to make, played and not planned"] },
  { row: "Time passing", markers: ["nobody in it should come out of it having lived nothing"] },
  { row: "A question out of character", markers: ["the story does not move"] },
  { row: "Lines from `scene`", markers: ["set them down as spoken, word for word"] },
  { row: "The referee at a campfire", markers: ["a character says what its person attempts, never whether it succeeds"] },
  { row: "The company, for every agent", markers: ["what is another lane's is asked of its head, never done for it"] },
  { row: "A session's window tidied", markers: ["tidy it at the end of every stretch", "nobody waits on a reader's answer"] },
  { row: "What waited for a session", markers: ["take it in first, before the work you were woken for"] },
  { row: "How a campfire is played", markers: ["the wait brings their answers back to you alone", "never say it to the session directly"] },
  { row: "The outline:", markers: ["the end first", "a principal's choice is never `settled`"] },
  { row: "The GM as the head of the world", markers: ["your window `gm/table` is yours across turns", "what you applied, what you started, and anything you left for it"] },
  { row: "The narrator across turns", markers: ["so that the story reads as one telling", "ask the author with `ask_author` in place of the part"] },
  { row: "Where the Author writes", markers: ["the heads write their own areas"] },
  { row: "How the Author's definition says it works with the company", markers: ["`say` speaks to one by its key"] },
  { row: "How a character answers in a scene", markers: ["answer with what you do, what you say and what you feel, in that order", "take in each of them, in your own words and your own voice"] },
  { row: "What a character starts with of its own record", markers: ["ask for a part by its gists first"] },
  { row: "How a character keeps what it went back over", markers: ["`window` lets you put it down again, with a note of what you took"] },
  { row: "A character at a campfire", markers: ["answer with what you say, what you attempt, and what shows of what you feel"] },
  { row: "A character as the reply", markers: ["write your words alone, as its part `reply`"] },
  { row: "An ensemble plays each member as themselves", markers: ["as one member, you know only what that one lived", "let go of one member's things while you play another"] },
  { row: "A member made a principal", markers: ["give that session what they lived as themselves"] },
  { row: "The director tells the Author what the story needs", markers: ["the outline is the author's: you advise, and it decides", "write your notes for the telling into its part `telling`"] },
  { row: "The GM's assistant does one piece", markers: ["started for an off-screen scene, you are a job of your own"] },
];

/** Rows whose home a later texts package words, with the package that does (their behaviour needs code that comes with it). */
const LATER: { row: string; by: string }[] = [
  { row: "A workflow the player asked for on the composer", by: "PlanTexts-11" },
  { row: "Redrawing the part of a principal's base", by: "PlanTexts-11" },
  { row: "What the story is, by the chat's own choice", by: "PlanTexts-11" },
];

/** The files this wave words: their rows are held to the check. */
const THIS_WAVE = Object.keys(NAMES);

const rowOf = (start: string): Row => {
  const found = HOMES.filter((row) => row.behaviour.startsWith(start));
  if (found.length !== 1 || found[0] === undefined) throw new Error(`D.2 has ${found.length} rows that start "${start}"`);
  return found[0];
};

/** Where a marker stands wrongly: not once in its home, or on a line of another file that does not name the home. */
function misplaced(texts: ReadonlyMap<string, string>, home: string, marker: string): string[] {
  const out: string[] = [];
  const inHome = linesOf(texts.get(home) ?? "").filter((line) => line.includes(marker)).length;
  if (inHome !== 1) out.push(`${home}: "${marker}" is on ${inHome} lines, not one`);
  for (const [path, text] of texts) {
    if (path === home || !path.endsWith(".md")) continue;
    for (const line of linesOf(text)) if (line.includes(marker) && !(NAMES[home] ?? []).some((name) => line.includes(name))) out.push(`${path}: repeats "${marker}"`);
  }
  return out;
}

/** Every row of this wave's homes against the set. */
function repeats(texts: ReadonlyMap<string, string>): string[] {
  return WORDED.flatMap((worded) => {
    const row = rowOf(worded.row);
    return worded.markers.flatMap((marker) => misplaced(texts, row.home, marker));
  });
}

let set: OpenSet;
beforeAll(async () => {
  set = await openSet(SHIPPED);
});
afterAll(() => set.close());

describe("TURN.md reads intent, then a look, then a decision on how deep to go", () => {
  const turn = SHIPPED.get("TURN.md") ?? "";
  const part = (n: number): string => {
    const at = turn.indexOf(`## ${n}. `);
    const next = turn.indexOf(`\n## ${n + 1}. `, at);
    return turn.slice(at, next < 0 ? undefined : next);
  };

  test("holds E.2's eleven parts, the one plan 3.2 added (what the Author carries) and the company's, in order", () => {
    const heads = [...turn.matchAll(/^## (\d+)\. (.+)$/gm)].map((m) => [Number(m[1]), m[2]]);
    expect(heads).toEqual([
      [1, "Intent first"],
      [2, "Look where the message points"],
      [3, "Decide how to run it"],
      [4, "The company"],
      [5, "What you carry, and what you hand on"],
      [6, "Both lanes, every turn"],
      [7, "Before the reply"],
      [8, "The reply"],
      [9, "Once the reply is out"],
      [10, "What can wait"],
      [11, "Scenes and chapters"],
      [12, "When the turn is not an ordinary one"],
    ]);
  });

  test("the record's lines are §10.3's five, and no more", () => {
    const block = /```\n([\s\S]*?)```/.exec(part(1))?.[1] ?? "";
    expect(block.split("\n").filter((line) => line !== "").map((line) => line.split(":")[0])).toEqual(["Wants", "Scope", "Story lane", "Engine lane", "Needs"]);
  });

  test("the workflow is said in one line after the record, and the parts stand in order", () => {
    expect(flat(part(3))).toContain("say so in one line after your intent record");
    expect(flat(turn)).not.toContain("same call as your intent record");
    expect(turn.indexOf("## 3. ")).toBeGreaterThan(turn.indexOf("## 2. "));
    expect(turn.indexOf("## 2. ")).toBeGreaterThan(turn.indexOf("## 1. "));
  });

  test("a stretch played without the Author is read and recorded, in passing or as a job, and rules on neither consent nor sources", () => {
    const stretch = linesOf(SHIPPED.get("workflows/unplayed.md") ?? "").find((line) => line.startsWith("**a stretch was played without you.**")) ?? "";
    expect(stretch).toContain("record what matters of the stretch, in passing or as a job");
    for (const word of ["gap check", "consent", "source", "invent"]) expect(stretch).not.toContain(word);
  });

  test("closing a scene and summarizing a stretch are each asked once", () => {
    expect(linesOf(turn).filter((line) => line.includes("say to the keeper and to the director that the scene has closed"))).toHaveLength(1);
    expect(linesOf(turn).filter((line) => line.includes("a stretch of the past that has beats and no summary"))).toHaveLength(1);
  });

  test("the map line stands in the part on both lanes, once, with its reason", () => {
    expect(flat(part(6))).toContain("nobody is placed until someone asks");
    expect(flat(turn).split("set the map").length - 1).toBe(1);
  });

  test("`todo`, the record of the turn and the chapter's turn each have a reason", () => {
    const lines = linesOf(turn);
    expect(lines.find((line) => line.includes("write the steps down with `todo`"))).toContain(", so that");
    expect(lines.find((line) => line.includes("write your record of the turn"))).toContain(", so that");
    expect(lines.find((line) => line.includes("a chapter turns when"))).toContain("so that no chapter outgrows");
  });
});

describe("the Author's own files ask for no step and are true", () => {
  const author = SHIPPED.get(".agents/author.md") ?? "";

  test("the Author's definition decides nothing of the turn: no record, no contract, no step", () => {
    const body = flat(author.slice(author.indexOf("\n---\n", 4)));
    expect(body).not.toContain("record of the turn");
    expect(body).not.toContain("say why");
    expect(body).not.toContain("contract");
    expect(flat(SHIPPED.get(".prompts/prompt-frame.md") ?? "")).toContain("contract");
  });

  test("its header names its writer, and the writer is the narrator, whose definition holds only skill_load, window and ask_author and reads only WRITING", async () => {
    expect((await set.guidance().definition("author"))?.writer).toBe("narrator");
    const narrator = await set.guidance().definition("narrator");
    expect(narrator).toMatchObject({ tools: ["skill_load", "window", "ask_author"], reads: ["WRITING"] });
  });

  test("the narrator adds texture and no facts, and never decides for the player's character (E.4)", () => {
    const body = flat(SHIPPED.get(".agents/narrator.md") ?? "");
    expect(body).toContain("add texture freely");
    expect(body).toContain("do not decide what the player's character does, says or feels");
    expect(body).toContain("do not add a name, a place, an object of note, a past event or a fact");
  });

  test("ALL-AGENTS.md says nothing that is false of a sub-agent or of a skill", () => {
    const all = flat(SHIPPED.get("ALL-AGENTS.md") ?? "");
    expect(all).not.toContain("already in front of you");
    expect(all).toContain("the consent rule");
  });

  test("ALL-AGENTS.md says, in its part on the agents' files, what each place is for and how long it lasts", () => {
    const lines = linesOf(SHIPPED.get("ALL-AGENTS.md") ?? "");
    const line = (start: string): string => lines.find((l) => l.startsWith(start)) ?? "";
    expect(line("- **this turn's folder**")).toContain("these last as long as their turn or session and no longer");
    expect(line("- **`persistent-workspace/`**")).toContain("they follow the turn: a swipe or a deleted turn takes back what that turn wrote there");
    expect(line("- **`workspace/`**")).toContain("they outlast swipes, deleted turns and sessions");
  });

  test("SIMULATION.md gives the dice their reason", () => {
    expect(linesOf(SHIPPED.get("SIMULATION.md") ?? "").find((line) => line.startsWith("the gm rolls"))).toContain(", so that");
  });

  test("the GM is called the GM in every shipped file", () => {
    expect([...SHIPPED].filter(([path, text]) => path.endsWith(".md") && /game master/i.test(text)).map(([path]) => path)).toEqual([]);
  });
});

describe("one home for each behaviour", () => {
  test("every row of D.2 whose home this wave words has the phrases of its ask, or is a row a later package words", () => {
    const mine = HOMES.filter((row) => THIS_WAVE.includes(row.home));
    const covered = new Set([...WORDED.map((w) => rowOf(w.row).behaviour), ...LATER.map((l) => rowOf(l.row).behaviour)]);
    expect(mine.filter((row) => !covered.has(row.behaviour)).map((row) => row.behaviour)).toEqual([]);
    expect(WORDED.filter((w) => LATER.some((l) => rowOf(l.row).behaviour === rowOf(w.row).behaviour))).toEqual([]);
    expect(WORDED.filter((w) => !THIS_WAVE.includes(rowOf(w.row).home)).map((w) => w.row)).toEqual([]);
  });

  test("each ask is on one line of its home and in no other shipped file but on a line that names the home", () => {
    expect(repeats(SHIPPED)).toEqual([]);
  });

  for (const worded of WORDED) {
    test(`${rowOf(worded.row).home}: "${worded.row}" is found on a scratch copy that repeats it in another file, and when the home loses it`, () => {
      const row = rowOf(worded.row);
      const elsewhere = ".skills/economy/SKILL.md";
      for (const marker of worded.markers) {
        const repeated = changed(SHIPPED, { [elsewhere]: `${SHIPPED.get(elsewhere)}\n${marker}\n` });
        expect(misplaced(repeated, row.home, marker)).toEqual([`${elsewhere}: repeats "${marker}"`]);
        const lost = changed(SHIPPED, { [row.home]: (SHIPPED.get(row.home) ?? "").replace(new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), "xxxx") });
        expect(misplaced(lost, row.home, marker)).toEqual([`${row.home}: "${marker}" is on 0 lines, not one`]);
      }
    });
  }
});
