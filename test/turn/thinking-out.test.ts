// The agents' thinking on its way to the chat's thinking block: gathered, in order and whole, and only so much of it, the turn kept
// alive past that by the harness's own line. Every name and word is invented.

import { expect, test } from "bun:test";
import { thinkingHeadings } from "../../src/turn/turns";
import { openSet, shippedTexts } from "../guidance/set";
import { ThinkingOut } from "../../src/turn/thinking-out";

/** A clock the test moves by hand. */
function handClock() {
  let now = 0;
  let next = 0;
  const due = new Map<number, { at: number; run: () => void }>();
  return {
    now: () => now,
    setTimeout: (run: () => void, ms: number) => {
      due.set(++next, { at: now + ms, run });
      return next;
    },
    clearTimeout: (handle: unknown) => void due.delete(handle as number),
    pass(ms: number): void {
      const until = now + ms;
      for (;;) {
        const first = [...due.entries()].filter(([, d]) => d.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (first === undefined) break;
        due.delete(first[0]);
        now = first[1].at;
        first[1].run();
      }
      now = until;
    },
  };
}

test("thinking goes to the chat gathered, in order and whole, and past its share only the line that says so and the line that keeps the turn alive", () => {
  const clock = handClock();
  const sent: string[] = [];
  const out = new ThinkingOut(
    { reasoning: (text) => sent.push(`~${text}`), progress: (line) => sent.push(`> ${line}`) },
    { clock, everyMs: 250, chars: 40, held: "The rest is on the Turn page.", still: ({ elapsed }) => `Still at it (${elapsed}).`, silenceMs: 60_000 },
  );
  out.thinking("The ferry ", "The Author thinks:");
  out.thinking("runs at ", undefined);
  out.thinking("eight.", undefined);
  expect(sent).toEqual(["> The Author thinks:"]);
  clock.pass(250);
  expect(sent).toEqual(["> The Author thinks:", "~The ferry runs at eight."]);
  out.thinking("Ask the ", undefined);
  out.progress("The Author is reading the lore.");
  out.thinking("harbourmaster about the tide.", undefined);
  expect(sent.slice(2)).toEqual(["~Ask the ", "> The Author is reading the lore.", "~harbourm", "> The rest is on the Turn page."]);
  expect(sent.flatMap((s) => (s.startsWith("~") ? [s.slice(1)] : [])).join("").length).toBe(40);
  // Thinking goes on, held back: the harness thinks the chat saw it, so the turn is kept alive here.
  for (let s = 0; s < 70; s++) {
    out.thinking("more thinking ", undefined);
    clock.pass(1000);
  }
  expect(sent.slice(6)).toEqual(["> Still at it (1:00)."]);
  out.end();
  clock.pass(120_000);
  expect(sent).toHaveLength(7);
});

test("each lane change heads one counted stretch, including unassigned and custom lanes, with no heading or timer beyond cutoff", () => {
  const clock = handClock();
  const sent: string[] = [];
  const out = new ThinkingOut({ reasoning: (text) => sent.push(text), progress: (line) => sent.push(line) }, { clock, everyMs: 25, chars: 5, held: "held", still: () => "still", silenceMs: 1000 });
  const heading = thinkingHeadings({ line: (key, fields) => key === "lane" ? JSON.stringify(fields) : String(fields?.name) }, () => null);
  const one = { id: "a", definition: "one", agentLane: "gm" };
  const two = { id: "b", definition: "two", agentLane: "gm" };
  const three = { id: "c", definition: "three" };
  out.thinking("a", heading(one));
  out.thinking("b", undefined);
  out.thinking("c", heading(two));
  out.thinking("d", heading(three));
  out.thinking("e", heading({ ...two, agentLane: "tide" }));
  out.thinking("f", heading(three));
  expect(sent).toEqual(['{"is":{"gm":true},"lane":"gm"}', "one", "ab", "two", "c", '{"is":{"other":true}}', "three", "d", '{"is":{"other":true},"lane":"tide"}', "two", "e", "held"]);
  clock.pass(1000);
  expect(sent.at(-1)).toBe("still");
  out.end();
  out.thinking("g", heading(one));
  clock.pass(2000);
  expect(sent).toHaveLength(13);
  expect(thinkingHeadings({ line: (key) => key === "thinking" ? "a" : undefined }, () => null)(one)).toEqual(["a"]);
});

test("as shipped, with no bound, every piece of thinking reaches the chat, gathered, and nothing says it was held back", () => {
  const clock = handClock();
  const sent: string[] = [];
  const out = new ThinkingOut({ reasoning: (text) => sent.push(text), progress: (line) => sent.push(`> ${line}`) }, { clock, everyMs: 250, chars: null, held: "The rest is on the Turn page.", still: () => "Still.", silenceMs: 60_000 });
  const pieces = Array.from({ length: 4000 }, (_, i) => `piece ${i} of the tide tables; `);
  for (const piece of pieces) {
    out.thinking(piece, undefined);
    clock.pass(5);
  }
  out.end();
  expect(sent.join("")).toBe(pieces.join(""));
  expect(sent.length).toBeLessThanOrEqual(Math.ceil((4000 * 5) / 250) + 1);
});

test("shipped lane rows precede each agent and piece, and a reopened sink starts fresh", async () => {
  const set = await openSet(shippedTexts());
  try {
    const progress = await set.guidance().part("progress");
    if (progress?.format !== "lines") throw new Error("progress");
    const lanes = ["gm", "story", "record", "reply", "cast", "world", "Tide", undefined];
    const headings = ["GM", "Story", "Record", "Reply", "Cast", "World", "Tide", "Unassigned"];
    const clock = handClock();
    const sent: string[] = [];
    const expected: string[] = [];
    for (let cycle = 0; cycle < 3; cycle++) {
      const heading = thinkingHeadings(progress, () => null);
      const out = new ThinkingOut({ reasoning: piece => sent.push(piece), progress: row => sent.push(row) },
        { clock, chars: null, held: progress.line("thinking_held"), everyMs: 25, silenceMs: 1000, still: () => "still" });
      for (const [index, agentLane] of lanes.entries()) {
        const agent = { id: String(index), definition: "gm", agentLane };
        out.thinking(String(index), heading(agent));
        expected.push(headings[index]!, "The GM thinks:", String(index));
      }
      out.end();
      out.thinking("late", heading({ id: "late", definition: "gm", agentLane: "gm" }));
      clock.pass(2000);
      expect(sent).toEqual(expected);
    }
  } finally {
    await set.close();
  }
});
