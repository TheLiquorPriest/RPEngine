// The merge of an update into a file of the user's own (`src/tree/merge.ts`): a definition he changed a few lines of takes an update's new
// header key and new lines whole and keeps his; a line both changed is a place to settle, marked in the text; lists of a header merge item
// by item; what he appended after a paragraph the update reworded stays at the end of the new text. Every name and text is invented.

import { describe, expect, test } from "bun:test";
import { merge, MERGE_MARKS } from "../../src/tree/merge";

const BASE = `---
name: scribe
description: Keeps the ledger of the harbour.
model: default
effort: high
tools: [ledger_read, ledger_write, tide_table]
reads: [ALL-AGENTS, WORLD]
given:
  - harbour:berths
  - tide:today
---
You keep the ledger.

Write each ship in as it docks.
Close the day's page at dusk.

Never guess a cargo: ask the harbourmaster.
`;

/** His copy: a model of his own, a tool added, a key the shipped header never had, and a block of his own at the end. */
const MINE = `---
name: scribe
description: Keeps the ledger of the harbour.
model: brine-large
effort: high
tools: [ledger_read, ledger_write, tide_table, lamp_signal]
reads: [ALL-AGENTS, WORLD]
given:
  - harbour:berths
  - tide:today
notes: []
---
You keep the ledger.

Write each ship in as it docks.
Close the day's page at dusk.

Never guess a cargo: ask the harbourmaster.

In my harbour the lamps are lit before the ledger is opened.
`;

/** The update: a skills key with its comment, two tools added (one of them his too), an item added to a list, the last paragraph reworded and a step added. */
const THEIRS = `---
name: scribe
description: Keeps the ledger of the harbour.
model: default
effort: high
tools: [ledger_read, ledger_write, tide_table, lamp_signal, skill_load]
# How each skill stands before it.
skills:
  "*": listed
  seamanship: always
reads: [ALL-AGENTS, WORLD]
given:
  - harbour:berths
  - tide:today
  - harbour:pilots
---
You keep the ledger.

Write each ship in as it docks.
Note the pilot who brought her in.
Close the day's page at dusk.

Never guess a cargo: ask the harbourmaster, and write down who answered.
`;

describe("the merge of an update into a file of the user's", () => {
  test("an update that adds a skills key and lines to a definition he changed merges cleanly, with his lines kept and no tool twice", () => {
    const merged = merge(BASE, MINE, THEIRS);
    expect(merged.clean).toBe(true);
    expect(merged.conflicts).toEqual([]);
    expect(merged.text).toBe(`---
name: scribe
description: Keeps the ledger of the harbour.
model: brine-large
effort: high
tools: [ledger_read, ledger_write, tide_table, lamp_signal, skill_load]
# How each skill stands before it.
skills:
  "*": listed
  seamanship: always
reads: [ALL-AGENTS, WORLD]
given:
  - harbour:berths
  - tide:today
  - harbour:pilots
notes: []
---
You keep the ledger.

Write each ship in as it docks.
Note the pilot who brought her in.
Close the day's page at dusk.

Never guess a cargo: ask the harbourmaster, and write down who answered.

In my harbour the lamps are lit before the ledger is opened.
`);
  });

  test("a copy he never changed comes out the shipped file to the byte, and a shipped file no update changed leaves his as it is", () => {
    expect(merge(BASE, BASE, THEIRS)).toEqual({ text: THEIRS, clean: true, conflicts: [] });
    expect(merge(BASE, MINE, BASE)).toEqual({ text: MINE, clean: true, conflicts: [] });
  });

  test("a line of the text both changed is a place to settle, marked with his lines and the update's, and the rest still merges", () => {
    const mine = BASE.replace("Close the day's page at dusk.", "Close the day's page at the evening gun.");
    const theirs = BASE.replace("Close the day's page at dusk.", "Close the day's page at dusk, and sign it.").replace("You keep the ledger.", "You keep the harbour's ledger.");
    const merged = merge(BASE, mine, theirs, { marks: { mine: "yours", theirs: "the update" } });
    expect(merged.clean).toBe(false);
    expect(merged.conflicts).toEqual([{ line: 15, part: "body", mine: ["Close the day's page at the evening gun."], theirs: ["Close the day's page at dusk, and sign it."] }]);
    const lines = merged.text.split("\n");
    expect(lines.slice(14, 19)).toEqual([`${MERGE_MARKS.open} yours`, "Close the day's page at the evening gun.", MERGE_MARKS.middle, "Close the day's page at dusk, and sign it.", `${MERGE_MARKS.close} the update`]);
    expect(merged.text).toContain("You keep the harbour's ledger.");
  });

  test("a key of the header both gave another value is a place to settle, named by its key; a key only he changed and one only the update changed both stand", () => {
    const mine = BASE.replace("effort: high", "effort: low").replace("model: default", "model: brine-large");
    const theirs = BASE.replace("effort: high", "effort: max").replace("description: Keeps the ledger of the harbour.", "description: Keeps the harbour's ledger.");
    const merged = merge(BASE, mine, theirs);
    expect(merged.conflicts).toEqual([{ line: 5, part: "header", key: "effort", mine: ["effort: low"], theirs: ["effort: max"] }]);
    expect(merged.text).toContain("model: brine-large\n");
    expect(merged.text).toContain("description: Keeps the harbour's ledger.\n");
    expect(merged.text.split("\n").slice(4, 9)).toEqual([MERGE_MARKS.open, "effort: low", MERGE_MARKS.middle, "effort: max", MERGE_MARKS.close]);
  });

  test("lists of a header merge by item, between brackets or one to a line: what either added is in, what either took out is out, nothing twice", () => {
    const mine = BASE.replace("tools: [ledger_read, ledger_write, tide_table]", "tools: [ledger_read, tide_table, lamp_signal, bell]").replace("  - tide:today\n", "  - tide:today\n  - my:notes\n");
    const theirs = BASE.replace("tools: [ledger_read, ledger_write, tide_table]", "tools: [ledger_read, ledger_write, tide_table, bell, skill_load]").replace("  - harbour:berths\n", "  - harbour:berths(full)\n");
    const merged = merge(BASE, mine, theirs);
    expect(merged.clean).toBe(true);
    expect(merged.text).toContain("tools: [ledger_read, tide_table, lamp_signal, bell, skill_load]\n");
    expect(merged.text).toContain("given:\n  - harbour:berths(full)\n  - tide:today\n  - my:notes\n---\n");
    // A list he wrote one item to a line takes the update's items in his layout, and a key's own keys merge one level down.
    const skills = (rows: string): string => BASE.replace("reads:", `skills:\n${rows}reads:`);
    const nested = merge(skills('  "*": listed\n  knots: off\n'), skills('  "*": listed\n  knots: always\n'), skills('  "*": listed\n  knots: off\n  charts: listed\n'));
    expect(nested.clean).toBe(true);
    expect(nested.text).toContain('skills:\n  "*": listed\n  knots: always\n  charts: listed\nreads:');
    const both = merge(skills("  knots: off\n"), skills("  knots: always\n"), skills("  knots: listed\n"));
    expect(both.conflicts.map((c) => c.key)).toEqual(["skills.knots"]);
  });

  test("where both added lines at the file's end the update's come first and his after; at one place inside it, it is a place to settle", () => {
    const end = merge("One.\nTwo.\n", "One.\nTwo.\n\nMine at the end.\n", "One.\nTwo.\n\nTheirs at the end.\n");
    expect(end).toEqual({ text: "One.\nTwo.\n\nTheirs at the end.\n\nMine at the end.\n", clean: true, conflicts: [] });
    const inside = merge("One.\nTwo.\n", "One.\nMine between.\nTwo.\n", "One.\nTheirs between.\nTwo.\n");
    expect(inside.conflicts).toEqual([{ line: 2, part: "body", mine: ["Mine between."], theirs: ["Theirs between."] }]);
    // Lines he took out that the update changed are a place to settle too: his side of it holds nothing.
    const gone = merge("One.\nTwo.\nThree.\n", "One.\nThree.\n", "One.\nTwo, reworded.\nThree.\n");
    expect(gone.conflicts).toEqual([{ line: 2, part: "body", mine: [], theirs: ["Two, reworded."] }]);
  });

  test("his line breaks and his file's end are kept, and a header that is no list of keys is merged by lines", () => {
    const crlf = merge("a\nb\n", "a\r\nb\r\nmine\r\n", "A\nb\n");
    expect(crlf.text).toBe("A\r\nb\r\nmine\r\n");
    expect(merge("a\nb\n", "a\nb", "A\nb\n").text).toBe("A\nb");
    const odd = (line: string): string => `---\nname: x\nname: ${line}\n---\nText.\n`;
    expect(merge(odd("one"), odd("mine"), odd("theirs")).conflicts).toEqual([{ line: 3, part: "header", mine: ["name: mine"], theirs: ["name: theirs"] }]);
  });
});
