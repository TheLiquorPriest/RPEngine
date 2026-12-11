// The words of the shipped guidance (`4.01-tasks.md` §4.76 (d), plan §10.3, §17.2): `TURN.md` reads
// intent first, then what the Author begins from, then decides how the turn is run, in that order;
// each shipped behaviour is asked for once, in the one home `homes.ts` gives it. Each row's marker
// phrase stands on one line of its home and in no other shipped file (except lines that name the
// home), and is shown to fail on a scratch copy that repeats the ask elsewhere or loses it.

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
  "PRESET.md": ["preset.md"],
  ".agents/author/system-prompt.md": ["author's definition", "author/system-prompt.md"],
  ".agents/co-writer/system-prompt.md": ["co-writer's definition", "co-writer/system-prompt.md"],
  ".agents/gm/system-prompt.md": ["gm's definition", "gm/system-prompt.md"],
  ".agents/co-gm/system-prompt.md": ["co-gm's definition", "co-gm/system-prompt.md"],
  ".agents/director/system-prompt.md": ["director's definition", "director/system-prompt.md"],
  ".agents/clerk/system-prompt.md": ["clerk's definition", "clerk/system-prompt.md"],
  ".agents/keeper/system-prompt.md": ["keeper's definition", "keeper/system-prompt.md"],
  ".agents/narrator/system-prompt.md": ["narrator's definition", "narrator/system-prompt.md"],
  ".agents/editor/system-prompt.md": ["editor's definition", "editor/system-prompt.md"],
  ".agents/character/system-prompt.md": ["character's definition", "character/system-prompt.md"],
  ".agents/ensemble/system-prompt.md": ["ensemble's definition", "ensemble/system-prompt.md"],
  ".agents/historian/system-prompt.md": ["historian's definition", "historian/system-prompt.md"],
  ".agents/indexer/system-prompt.md": ["indexer's definition", "indexer's instructions", "indexer/system-prompt.md"],
  ".agents/assistant/system-prompt.md": ["assistant's definition", "assistant/system-prompt.md"],
  ".prompts/skills.md": ["skills.md"],
  ".rules/improvising.md": ["improvising rule", "improvising.md"],
  ".rules/perceptions.md": ["perceptions rule", "perceptions.md"],
  "workflows/line.md": ["line.md", "workflow `line`"],
  "workflows/scene.md": ["scene.md", "workflow `scene`"],
  "workflows/production.md": ["production.md", "workflow `production`"],
  "workflows/skip.md": ["skip.md", "workflow `skip`"],
  "workflows/ruling.md": ["ruling.md", "workflow `ruling`"],
  ".skills/outline/SKILL.md": ["skill `outline`"],
  ".skills/table/SKILL.md": ["skill `table`"],
  "workflows/edited.md": ["edited.md", "workflow `edited`"],
  "workflows/earlier.md": ["earlier.md", "workflow `earlier`"],
  "workflows/unplayed.md": ["unplayed.md", "workflow `unplayed`"],
  "workflows/no-premise.md": ["no-premise.md", "workflow `no-premise`"],
  "workflows/base-older.md": ["base-older.md", "workflow `base-older`"],
  "workflows/swipe.md": ["swipe.md", "workflow `swipe`"],
  "workflows/delete.md": ["delete.md", "workflow `delete`"],
};

/**
 * Each worded row of `homes.ts` by the start of its behaviour, with a marker phrase unique to one
 * line of its home file in the shipped set.
 */
const WORDED: { row: string; markers: string[] }[] = [
  { row: "The intent record, first", markers: ["write it down as your intent record, marked the way the reply contract says"] },
  { row: "Saying how the turn is run in one line", markers: ["say how the turn is run, in one line after your intent record"] },
  { row: "Choosing how a turn is run by what its reply carries", markers: ["choose by what the reply carries for the story, not by habit"] },
  { row: "A turn the story turns on is planned", markers: ["the story turns on this reply - a choice that will be carried"] },
  { row: "A reply that is dialogue alone", markers: ["from someone on stage whose words may go out as the reply"] },
  { row: "Before the reply, the GM and referees", markers: ["before the reply, the gm and the referees write what decides the story"] },
  { row: "Reading the reply as it went out and bringing the story's record", markers: ["your work comes after a reply: the turn owes you its record, and nobody waits on you"] },
  { row: "Adding to the player model", markers: ["what you learned of what the player enjoys or will not accept, in the player model"] },
  { row: "Keeping where the story is going in the Author's notebook", markers: ["where the story is going, in your notebook's part `course`"] },
  { row: "When a scene ends, and when a chapter turns", markers: ["a scene ends when the place, the time or the company changes", "a chapter turns when the story would turn a page"] },
  { row: "Starting the mapping, indexing and summarizing jobs", markers: ["mapping the prompt, with the agent `mapper`", "indexing lore, with the agent `indexer`"] },
  { row: "Writing a turn's steps down with `todo`", markers: ["write the steps down with `todo` and tick them as you go"] },
  { row: "Composing what others are sent", markers: ["what others are sent** is yours to compose"] },
  { row: "Settling a turn once the reply is out", markers: ["when the reply is out, say what the turn owes and to whom (`say` with `for: owed`)"] },
  { row: "The Author's record of the turn", markers: ["your record of the turn: the intent you read, the workflow you chose"] },
  { row: "When the player goes on before the last turn is recorded", markers: ["the player has written again, and the last turn's record is not finished"] },
  { row: "Who writes a reply", markers: ["who writes a reply is yours to decide, reply by reply", "the narrator writes it where this chat's notes on writing, above, ask for a separate voice"] },
  { row: "Handing a part to the narrator with `write_reply`", markers: ["hand a part over with `write_reply`, naming the beats it tells (`beats`)"] },
  { row: "One voice, a part at a time", markers: ["a reply of more than one movement is written in parts, by the one narrator"] },
  { row: "Reading what goes out once", markers: ["read it once as the person it is for will read it. are these people living this moment"] },
  { row: "What leads when story, lore and rules disagree", markers: ["when the story as told and the recorded game state disagree", "apply it anyway and let the report stand"] },
  { row: "When whoever rules rolls", markers: ["whoever rules rolls when an outcome is uncertain and it matters, so that chance decides it"] },
  { row: "Improvising: look first every time", markers: ["improvising is what you do after you have looked, never in place of looking"] },
  { row: "Perceptions: for every principal", markers: ["a person's whole inner life is built from what they perceive"] },
  { row: "Saying where a recorded thing comes from", markers: ["when you record something, say in one word where it comes from"] },
  { row: "The player's character: the player plays", markers: ["the player plays their own character. how far anyone else may play that character is the player's setting, and your start names it"] },
  { row: "What a window is and how it is kept", markers: ["`let_go` takes a thing out of your later calls and leaves one line"] },
  { row: "Handing on what an agent holds by its name", markers: ["a retelling loses the words, and is one more copy for you to carry"] },
  { row: "Asking for one thing out of a long text", markers: ["a reading tool that takes `question` has a reader read the whole and answer you"] },
  { row: "Splitting work that falls into pieces", markers: ["work that falls into pieces that do not wait on each other is started together"] },
  { row: "Notes are notes", markers: ["your notes are notes. if something should last"] },
  { row: "The narrator across turns", markers: ["they are the contract for the reply and the voice of the chat: keep them whole"] },
  { row: "The GM as the head of Simulation", markers: ["what you ruled, built, set in motion and kept before is before you"] },
  { row: "The Co-GM as the GM's second", markers: ["your brief says which piece of the world's work is yours, and whom you answer"] },
  { row: "The Clerk as keeper of the world's record", markers: ["your window `clerk/desk` is yours across turns"] },
  { row: "The Co-writer leading Story", markers: ["your window `plot` is yours across turns"] },
  { row: "The director leading Roleplay", markers: ["your window `director/tables` is yours across turns"] },
  { row: "How a character plays in a scene", markers: ["you are the same person each time you are called on, and you go on from where you left off"] },
  { row: "An ensemble plays each member as themselves", markers: ["let go of one member's things while you play another"] },
  { row: "How a table is played", markers: ["a table is where people of the story are played together, each by their own session"] },
  { row: "The outline: worked back from the end", markers: ["start from where the reply ends, as the part `end`"] },
  { row: "What an index line holds", markers: ["one of character, place, item, faction, rule, event, concept, style"] },
  { row: "How a prompt is mapped, with the kinds", markers: ["one slice for each thing a reader would call one thing"] },
  { row: "Settling both lanes against an edited reply", markers: ["saved differently from what you released"] },
  { row: "After the player edits an earlier message", markers: ["an earlier reply now shows another swipe"] },
  { row: "A stretch played without the Author", markers: ["a stretch was played without you"] },
  { row: "A past nobody has read closely", markers: ["a past nobody has read closely.** when a turn touches it"] },
  { row: "On a chat with no premise yet", markers: ["a chat with no premise yet.** the story's brief shows none"] },
  { row: "Redrawing the part of a principal's base", markers: ["a principal's base is older than its source"] },
  { row: "What is tracked closely and what loosely", markers: ["a level never decides whether a change is applied"] },
  { row: "Where things are for the Author", markers: ["keep where the story is going in its part `course`, in a line or two"] },
  { row: "Reading a range for a stated purpose", markers: ["you read the past so that the story can stand on it"] },
  { row: "Reading and changing the record on the user's word", markers: ["before you say how rpe works, look it up: `docs_search`"] },
  { row: "Reading a draft as a reader first", markers: ["a draft has been written, and before it goes to the player you read it"] },
  { row: "On a swipe or regenerate", markers: ["the player wants this reply again. first read what they asked with it"] },
  { row: "After a deletion", markers: ["do not refer to what was deleted. it did not happen"] },
  { row: "A skill set out whole before an agent", markers: ["these skills are how this table does each kind of work"] },
  { row: "Someone who was away comes back", markers: ["someone who was away comes back,** or a long time has passed for them"] },
  { row: "The company, for the Author", markers: ["you do not do the turn; you run it"] },
  { row: "What a person may know when spoken to by the Author", markers: ["whatever you say to a person's session is what that person perceived, or could"] },
  { row: "A moment in which something must be right", markers: ["with no choice at stake that the story will carry"] },
  { row: "Time passing", markers: ["how far time goes and who spends it with whom; the span tried by the gm"] },
  { row: "A question out of character", markers: ["answer them plainly, out of character, and leave the story where it is"] },
  { row: "Lines from a played table", markers: ["do not put a meaning in someone's mouth that they did not have"] },
  { row: "At a table: whoever referees rules", markers: ["a person says what they attempt, never whether it succeeds"] },
  { row: "The company, for every agent", markers: ["each concern has one keeper, and yours is you"] },
  { row: "A session that lasts", markers: ["do it at the end of your work and not between two calls of it"] },
  { row: "What waits for a session without waking it", markers: ["it is what changed while you were away, so read it before the work you were woken for"] },
];

const THIS_WAVE = Object.keys(NAMES);

const rowOf = (start: string): Row => {
  const found = HOMES.filter((row) => row.behaviour.startsWith(start));
  if (found.length !== 1 || found[0] === undefined) throw new Error(`homes.ts has ${found.length} rows that start "${start}"`);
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

/** Every worded row against the set. */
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

describe("TURN.md reads intent, what you begin from, and how the turn is run, in order", () => {
  const turn = SHIPPED.get("TURN.md") ?? "";
  const part = (n: number): string => {
    const at = turn.indexOf(`## ${n}. `);
    const next = turn.indexOf(`\n## ${n + 1}. `, at);
    return turn.slice(at, next < 0 ? undefined : next);
  };

  test("holds patch 4.01's eleven parts in order", () => {
    const heads = [...turn.matchAll(/^## (\d+)\. (.+)$/gm)].map((m) => [Number(m[1]), m[2]]);
    expect(heads).toEqual([
      [1, "Understand what the player wants"],
      [2, "What you begin from"],
      [3, "Decide how the turn is run"],
      [4, "The company"],
      [5, "The plan"],
      [6, "The reply"],
      [7, "The close"],
      [8, "When the player goes on before the last turn is recorded"],
      [9, "Scenes and chapters"],
      [10, "What can wait"],
      [11, "When the turn is not an ordinary one"],
    ]);
  });

  test("the intent record's lines are patch 4.01's six (Wants, Leaves, Scope, Story lane, Engine lane, Needs)", () => {
    const block = /```\n([\s\S]*?)```/.exec(part(1))?.[1] ?? "";
    expect(block.split("\n").filter((line) => line !== "").map((line) => line.split(":")[0])).toEqual(["Wants", "Leaves", "Scope", "Story lane", "Engine lane", "Needs"]);
  });

  test("the workflow is said in one line after the record, and the parts stand in order", () => {
    expect(flat(part(3))).toContain("say how the turn is run, in one line after your intent record");
    expect(turn.indexOf("## 3. ")).toBeGreaterThan(turn.indexOf("## 2. "));
    expect(turn.indexOf("## 2. ")).toBeGreaterThan(turn.indexOf("## 1. "));
  });

  test("a stretch played without the Author is read and recorded, in passing or as a job, and rules on neither consent nor sources", () => {
    const stretch = linesOf(SHIPPED.get("workflows/unplayed.md") ?? "").find((line) => line.startsWith("**a stretch was played without you.**")) ?? "";
    expect(stretch).toContain("in passing or as a job");
    for (const word of ["gap check", "consent", "source", "invent"]) expect(stretch).not.toContain(word);
  });

  test("closing a scene and summarizing a stretch are each asked once", () => {
    expect(linesOf(turn).filter((line) => line.includes("say to the keeper and to the co-writer that the scene has closed"))).toHaveLength(1);
    expect(linesOf(turn).filter((line) => line.includes("summarizing a stretch of the past that has beats and no summary"))).toHaveLength(1);
  });

  test("the chapter's turn gives its reason", () => {
    const lines = linesOf(turn);
    expect(lines.find((line) => line.includes("a chapter turns when"))).toContain("so that no chapter outgrows");
  });
});

describe("the Author's and company's files are true to patch 4.01", () => {
  test("the Author's writer is the narrator, whose folder reads ALL-AGENTS, rules, AGENTS and WRITING", async () => {
    expect((await set.guidance().definition("author"))?.writer).toBe("narrator");
    const narrator = await set.guidance().definition("narrator");
    expect(narrator?.reads).toEqual(expect.arrayContaining(["ALL-AGENTS", "rules", "AGENTS", "WRITING"]));
  });

  test("ALL-AGENTS.md points to the improvising rule and explains every workspace folder", () => {
    const all = flat(SHIPPED.get("ALL-AGENTS.md") ?? "");
    expect(all).not.toContain("already in front of you");
    expect(all).toContain("the improvising rule");
    const lines = linesOf(SHIPPED.get("ALL-AGENTS.md") ?? "");
    const line = (start: string): string => lines.find((l) => l.startsWith(start)) ?? "";
    expect(line("- **this turn's folder**")).toContain("these last as long as their turn or session and no longer");
    expect(line("- **`persistent-workspace/`**")).toContain("they follow the turn: a swipe or a deleted turn takes back what that turn wrote there");
    expect(line("- **`workspace/`**")).toContain("they outlast swipes, deleted turns and sessions");
  });

  test("SIMULATION.md gives the dice their reason", () => {
    expect(linesOf(SHIPPED.get("SIMULATION.md") ?? "").find((line) => line.startsWith("whoever rules rolls"))).toContain(", so that");
  });

  test("the GM is called the GM in every shipped file", () => {
    expect([...SHIPPED].filter(([path, text]) => path.endsWith(".md") && /game master/i.test(text)).map(([path]) => path)).toEqual([]);
  });
});

describe("one home for each behaviour", () => {
  test("every row of homes.ts whose home this wave words has its markers covered", () => {
    const mine = HOMES.filter((row) => THIS_WAVE.includes(row.home));
    const covered = new Set(WORDED.map((w) => rowOf(w.row).behaviour));
    expect(mine.filter((row) => !covered.has(row.behaviour)).map((row) => row.behaviour)).toEqual([]);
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
