import { describe, expect, test } from "bun:test";
import { firstHeld, historyWindow, historyWindowWithTokens, promptStart, WINDOW_DEFAULTS, type WindowMessage, type WindowSettings } from "../../../src/story/window/index";

/** An invented chat's path: `count` messages, ids `m0`, `m1`, … at their own places. */
function chat(count: number): WindowMessage[] {
  return Array.from({ length: count }, (_, i) => ({ id: `m${i}`, index: i }));
}

function ids(from: number, to: number): Set<string> {
  const out = new Set<string>();
  for (let i = from; i <= to; i++) out.add(`m${i}`);
  return out;
}

const NOTHING = new Set<string>();
const settings = (over: Partial<WindowSettings>): WindowSettings => ({ ...WINDOW_DEFAULTS, ...over });
const kept = (messages: readonly WindowMessage[], s: WindowSettings, covered: ReadonlySet<string>): number => {
  const cut = historyWindow(messages, s, covered);
  return cut.first === null ? messages.length : messages.length - cut.first.index;
};

describe("the history window", () => {
  test("keeps exactly the latest X, whatever the record covers", () => {
    const messages = chat(100);
    const coverings = [NOTHING, ids(0, 99), ids(0, 49), ids(50, 99), new Set(messages.filter((_, i) => i % 3 === 0).map((m) => m.id))];
    for (const covered of coverings) {
      const cut = historyWindow(messages, settings({ size: 40 }), covered);
      expect(cut.first).toEqual({ id: "m60", index: 60 });
      expect(cut.left.reduce((n, r) => n + r.count, 0)).toBe(60);
    }
    for (let count = 1; count <= 300; count++) expect(kept(chat(count), settings({ size: 40 }), NOTHING)).toBe(Math.min(count, 40));
  });

  test("keeps everything when the chat is no longer than X, or when the setting is off", () => {
    expect(historyWindow(chat(40), settings({ size: 40 }), NOTHING)).toEqual({ first: null, left: [] });
    expect(historyWindow(chat(300), settings({ size: null }), NOTHING)).toEqual({ first: null, left: [] });
    expect(historyWindow([], settings({ size: 40 }), NOTHING)).toEqual({ first: null, left: [] });
  });

  test("names the first kept message by its id and its place in the chat, even where the path skips places", () => {
    const messages = chat(10).map((m) => ({ ...m, index: m.index * 2, swipe: 0 }));
    expect(historyWindow(messages, settings({ size: 3 }), NOTHING).first).toEqual({ id: "m7", index: 14 });
  });

  test("with a window of 40 and a step of 20, 60 messages are kept whole, and the 61st cuts back to exactly 40", () => {
    // READINGS R-95: the window holds 40 to 60, both ends; it changed from 40 to 59, the 60th cutting it back (rule 5: the test asserted that).
    const s = settings({ size: 40, step: 20 });
    expect(kept(chat(60), s, NOTHING)).toBe(60);
    expect(kept(chat(61), s, NOTHING)).toBe(40);
    expect(kept(chat(62), s, NOTHING)).toBe(41);
    expect(kept(chat(81), s, NOTHING)).toBe(60);
    expect(kept(chat(82), s, NOTHING)).toBe(40);
    let front: string | null = null;
    for (let count = 40; count <= 300; count++) {
      const cut = historyWindow(chat(count), s, ids(0, count - 1));
      const size = kept(chat(count), s, NOTHING);
      expect(size).toBeGreaterThanOrEqual(40);
      expect(size).toBeLessThanOrEqual(60);
      const first = cut.first?.id ?? null;
      // The front moves only when the window is cut back to exactly X.
      if (first !== front) expect(size).toBe(40);
      front = first;
    }
  });

  test("a cut inside a message Lumiverse joins keeps it whole and names its first row, a hidden message between them skipped", () => {
    // m7, m8 and m9 are the player's three lines sent in a row: Lumiverse joins them into one message under m7 (READINGS R-202).
    const queued = chat(10).map((m) => (m.index >= 7 ? { ...m, user: true } : m));
    expect(historyWindow(queued, settings({ size: 2 }), NOTHING).first).toEqual({ id: "m7", index: 7 });
    expect(historyWindow(queued, settings({ size: 1 }), NOTHING).first).toEqual({ id: "m7", index: 7 });
    // The cut at the joined message's own first row moves nothing; a message of the narrator's before it is never joined.
    expect(historyWindow(queued, settings({ size: 3 }), NOTHING).first).toEqual({ id: "m7", index: 7 });
    expect(historyWindow(queued, settings({ size: 4 }), NOTHING).first).toEqual({ id: "m6", index: 6 });
    // m8 hidden: m7 and m9 still reach the prompt as one.
    const hidden = queued.map((m) => (m.id === "m8" ? { ...m, hidden: true } : m));
    expect(historyWindow(hidden, settings({ size: 1 }), NOTHING).first).toEqual({ id: "m7", index: 7 });
    // What is left out stops where the joined message begins.
    expect(historyWindow(queued, settings({ size: 1 }), NOTHING).left).toEqual([{ from: { id: "m0", index: 0 }, to: { id: "m6", index: 6 }, count: 7, covered: false }]);
  });

  test("with the hold on, keeps uncovered messages up to its cap, and lets go of what is covered", () => {
    const messages = chat(300);
    const hold = { on: true, cap: 40 };
    // Covered to message 249: the six uncovered messages before the cut keep the window open back to them.
    const covered = new Set([...ids(0, 249), ...ids(256, 299)]);
    expect(historyWindow(messages, settings({ size: 40, hold }), covered).first).toEqual({ id: "m250", index: 250 });
    // The same chat with the hold off keeps exactly 40.
    expect(historyWindow(messages, settings({ size: 40 }), covered).first).toEqual({ id: "m260", index: 260 });
    // Everything covered: nothing more is kept.
    expect(historyWindow(messages, settings({ size: 40, hold }), ids(0, 299)).first).toEqual({ id: "m260", index: 260 });
    // Nothing covered: the cap is the limit, and what lies beyond it leaves uncovered.
    const capped = historyWindow(messages, settings({ size: 40, hold }), NOTHING);
    expect(capped.first).toEqual({ id: "m220", index: 220 });
    expect(capped.left).toEqual([{ from: { id: "m0", index: 0 }, to: { id: "m219", index: 219 }, count: 220, covered: false }]);
    // A cap of 0 holds nothing.
    expect(historyWindow(messages, settings({ size: 40, hold: { on: true, cap: 0 } }), NOTHING).first).toEqual({ id: "m260", index: 260 });
  });

  test("the hold works on top of a step", () => {
    // 300 messages, X 40, step 20: the step alone keeps from 252. Uncovered 230–235 hold it back to 230.
    const covered = new Set([...ids(0, 229), ...ids(236, 299)]);
    const s = settings({ size: 40, step: 20, hold: { on: true, cap: 40 } });
    expect(historyWindow(chat(300), s, covered).first).toEqual({ id: "m230", index: 230 });
  });

  test("says which stretches it leaves out and whether the record covers each", () => {
    const covered = new Set([...ids(0, 9), ...ids(20, 29)]);
    const cut = historyWindow(chat(80), settings({ size: 40 }), covered);
    expect(cut.left).toEqual([
      { from: { id: "m0", index: 0 }, to: { id: "m9", index: 9 }, count: 10, covered: true },
      { from: { id: "m10", index: 10 }, to: { id: "m19", index: 19 }, count: 10, covered: false },
      { from: { id: "m20", index: 20 }, to: { id: "m29", index: 29 }, count: 10, covered: true },
      { from: { id: "m30", index: 30 }, to: { id: "m39", index: 39 }, count: 10, covered: false },
    ]);
  });

  test("hidden messages do not count toward the window", () => {
    // m3 and m7 hidden: of the ten, eight count, and the window of five keeps the latest five of them (READINGS R-21).
    const messages = chat(10).map((m) => (m.id === "m3" || m.id === "m7" ? { ...m, hidden: true } : m));
    const cut = historyWindow(messages, settings({ size: 5 }), NOTHING);
    expect(cut.first).toEqual({ id: "m4", index: 4 });
    // What the window leaves out is what it counted: the hidden m3 is neither kept nor left out by it.
    expect(cut.left).toEqual([{ from: { id: "m0", index: 0 }, to: { id: "m2", index: 2 }, count: 3, covered: false }]);
    // Hiding the message the window began at lets one older message in: the five it keeps are m2, m5, m6, m8 and m9.
    const later = historyWindow(messages.map((m) => (m.id === "m4" ? { ...m, hidden: true } : m)), settings({ size: 5 }), NOTHING);
    expect(later.first).toEqual({ id: "m2", index: 2 });
    // With the step and the hold, the same: they count only what is not hidden (five of eight with a step of two: m4 on).
    expect(historyWindow(messages, settings({ size: 4, step: 2 }), NOTHING).first).toEqual({ id: "m4", index: 4 });
    expect(historyWindow(messages, settings({ size: 5, hold: { on: true, cap: 2 } }), new Set(["m4", "m5", "m6", "m8", "m9"])).first).toEqual({ id: "m1", index: 1 });
  });

  test("where agents may read hidden messages, the first message the prompt holds is the first not hidden at or after the window's cut", () => {
    // m0 to m6 hidden, as another extension may hide a long past: the window of 5 counts four and cuts nothing.
    const messages = chat(11).map((m, i) => (i <= 6 || i === 8 ? { ...m, hidden: true } : m));
    expect(historyWindow(messages, settings({ size: 5 }), NOTHING).first).toBeNull();
    // Readable: the prompt holds m7 first, and everything before it is out of the prompt; not readable, the window's own cut.
    expect(firstHeld(messages, 0, true)).toBe(7);
    expect(firstHeld(messages, 0, false)).toBe(0);
    // From a cut that falls on a hidden message, the next one not hidden; a cut on a shown one stays where it is.
    expect(firstHeld(messages, 8, true)).toBe(9);
    expect(firstHeld(messages, 9, true)).toBe(9);
    // Every message from the cut on hidden: the cut as it is.
    expect(firstHeld(chat(3).map((m) => ({ ...m, hidden: true })), 1, true)).toBe(1);
  });

  test("a message RPE hid is not counted either, and lies before the edge whatever the chat lets agents read of what the player hid", () => {
    // m0-m5 hidden by RPE past his threshold, m6-m9 shown: a window of 6 keeps all four shown, and the edge passes the ones RPE hid.
    const messages: WindowMessage[] = chat(10).map((m, i) => (i < 6 ? { ...m, hidden: "rpe" as const } : m));
    expect(historyWindow(messages, settings({ size: 6 }), NOTHING).first).toBeNull();
    expect(firstHeld(messages, 0, false)).toBe(6);
    expect(firstHeld(messages, 0, true)).toBe(6);
    // A run mixing his hidden messages with RPE's: the run is out of the prompt, so the edge passes it while any of it is readable.
    const mixed: WindowMessage[] = chat(6).map((m, i) => (i < 2 ? { ...m, hidden: true } : i < 4 ? { ...m, hidden: "rpe" as const } : m));
    expect(firstHeld(mixed, 0, false)).toBe(4);
    // Only his, none readable: the edge stays at the cut.
    expect(firstHeld(chat(4).map((m, i) => (i < 2 ? { ...m, hidden: true } : m)), 0, false)).toBe(0);
    // With the window's cut past them, RPE's hidden messages change nothing of where it cuts: 40 shown kept of 50, 30 hidden before them.
    const long: WindowMessage[] = chat(80).map((m, i) => (i < 30 ? { ...m, hidden: "rpe" as const } : m));
    expect(historyWindow(long, settings({ size: 40 }), NOTHING).first).toEqual({ id: "m40", index: 40 });
  });

  test("refuses a setting it cannot carry out", () => {
    expect(() => historyWindow(chat(10), settings({ size: 0 }), NOTHING)).toThrow(RangeError);
    expect(() => historyWindow(chat(10), settings({ size: 4, step: 2.5 }), NOTHING)).toThrow(RangeError);
    expect(() => historyWindow(chat(10), settings({ hold: { on: true, cap: -1 } }), NOTHING)).toThrow(RangeError);
    expect(() => historyWindow(chat(10), settings({ tokens: 0 }), NOTHING)).toThrow(RangeError);
    expect(() => historyWindow(chat(10), settings({ tokens: 12.5 }), NOTHING)).toThrow(RangeError);
  });
});

describe("the token bound on the history window", () => {
  const sumCounter = (perMessage: readonly number[]) => async (counted: readonly WindowMessage[]) => {
    const byId = new Map(counted.map((m) => [m.id, perMessage[m.index] ?? 0]));
    return async (from: number) => counted.slice(from).reduce((total, m) => total + (byId.get(m.id) ?? 0), 0);
  };

  test("with the default (null), nothing changes and the token counter is not called", async () => {
    let calls = 0;
    const messages = chat(20);
    const cut = await historyWindowWithTokens(messages, settings({ size: 10, tokens: null }), ids(0, 19), async () => {
      calls++;
      return async () => 999_999;
    });
    expect(cut).toEqual(historyWindow(messages, settings({ size: 10 }), ids(0, 19)));
    expect(calls).toBe(0);
  });

  test("a chat of long covered messages is cut to fit the token bound, while a chat of short messages with the same count is not cut", async () => {
    const messages = chat(10);
    const covered = ids(0, 9);
    const s = settings({ size: 40, tokens: 500 });

    const longCut = await historyWindowWithTokens(messages, s, covered, sumCounter(Array(10).fill(100)));
    expect(longCut.first).toEqual({ id: "m5", index: 5 });
    expect(longCut.left).toEqual([{ from: { id: "m0", index: 0 }, to: { id: "m4", index: 4 }, count: 5, covered: true }]);

    const shortCut = await historyWindowWithTokens(messages, s, covered, sumCounter(Array(10).fill(40)));
    expect(shortCut).toEqual({ first: null, left: [] });

    // Also works when message-count window is off (size: null).
    const unboundedCountCut = await historyWindowWithTokens(messages, settings({ size: null, tokens: 350 }), covered, sumCounter(Array(10).fill(100)));
    expect(unboundedCountCut.first).toEqual({ id: "m7", index: 7 });
  });

  test("uncovered messages are never cut, even when exceeding the token bound", async () => {
    const messages = chat(10);
    const s = settings({ size: 40, tokens: 250 });

    // m0..m5 covered (cut to fit), m6..m9 uncovered (600 tokens * 4 = 2400 > 250): stops at m6 and never cuts m6..m9.
    const partial = await historyWindowWithTokens(messages, s, ids(0, 5), sumCounter(Array(10).fill(600)));
    expect(partial.first).toEqual({ id: "m6", index: 6 });

    // Nothing covered at all: nothing is cut even when hold.on is false.
    let counted = 0;
    const none = await historyWindowWithTokens(messages, s, NOTHING, async () => {
      counted++;
      return async () => 10_000;
    });
    expect(none).toEqual({ first: null, left: [] });
    expect(counted).toBe(0);

    // Even when message-count window cuts earlier messages, token bound never cuts uncovered messages past baseFirst.
    const countCut = await historyWindowWithTokens(messages, settings({ size: 6, tokens: 250 }), ids(0, 3), sumCounter(Array(10).fill(600)));
    expect(countCut.first).toEqual({ id: "m4", index: 4 });
    // Covered m4..m5 are cut while uncovered m6..m9 remain kept.
    const partialAfterBase = await historyWindowWithTokens(messages, settings({ size: 6, tokens: 250 }), ids(0, 5), sumCounter(Array(10).fill(600)));
    expect(partialAfterBase.first).toEqual({ id: "m6", index: 6 });
  });

  test("with a step set, keeps the front of the prompt stable across consecutive turns between cuts", async () => {
    // 100 tokens per message, bound 600 tokens, step 3 (stride 4).
    const s = settings({ size: 40, step: 3, tokens: 600 });
    const fronts: (string | null)[] = [];
    for (let count = 6; count <= 20; count++) {
      const messages = chat(count);
      const cut = await historyWindowWithTokens(messages, s, ids(0, count - 1), sumCounter(Array(count).fill(100)));
      fronts.push(cut.first?.id ?? null);
      const start = cut.first?.index ?? 0;
      const keptCount = count - start;
      // Never exceeds the token bound (600 tokens = 6 messages).
      expect(keptCount * 100).toBeLessThanOrEqual(600);
      // Moves only on stride boundaries (multiples of step + 1 = 4).
      expect(start % 4).toBe(0);
    }
    // 6 messages: m0; 7..10: anchored at m4 (stride 4); 11..14: anchored at m8; 15..18: anchored at m12; 19..20: anchored at m16.
    expect(fronts).toEqual([null, "m4", "m4", "m4", "m4", "m8", "m8", "m8", "m8", "m12", "m12", "m12", "m12", "m16", "m16"]);
  });

  test("joined user messages and hidden messages are respected under the token bound", async () => {
    const messages: WindowMessage[] = chat(8).map((m, i) => ({
      ...m,
      ...(i === 2 ? { hidden: true } : {}),
      ...(i === 4 || i === 5 ? { user: true } : {}),
    }));
    // Visible: m0, m1, m3, m4, m5, m6, m7 (7 messages); m4+m5 joined.
    // 100 tokens each, bound 350 -> token bound picks m5 (index 5 in visible = m6? No: m5,m6,m7 = 300 <= 350),
    // and m5 is joined with m4 so the cut backs up to m4.
    const cut = await historyWindowWithTokens(messages, settings({ size: 40, tokens: 350 }), ids(0, 7), sumCounter(Array(8).fill(100)));
    expect(cut.first).toEqual({ id: "m4", index: 4 });
  });
});

describe("the edge and what RPE hid, as the review found it", () => {
  test("where the window keeps every shown message, the edge passes the last message RPE hid, so no hidden span is left between it and the prompt", () => {
    // RPE hid 0-4 and 6-995; he showed 5 again; the window keeps all: the edge is 996, not 5.
    const long: WindowMessage[] = chat(1000).map((m, i) => (i < 5 || (i > 5 && i < 996) ? { ...m, hidden: "rpe" as const } : m));
    expect(firstHeld(long, 0, false)).toBe(996);
    expect(promptStart(long, settings({ size: null }), NOTHING, false)).toEqual({ kept: 0, held: 996 });
    // The story does not cover message 0, so it stays shown: the 99 RPE hid after it are before the edge.
    const uncovered: WindowMessage[] = chat(300).map((m, i) => (i > 0 && i < 100 ? { ...m, hidden: "rpe" as const } : m));
    expect(promptStart(uncovered, settings({ size: null }), NOTHING, false)).toEqual({ kept: 0, held: 100 });
    // With no message RPE hid, nothing changes.
    expect(firstHeld(chat(5).map((m, i) => (i < 2 ? { ...m, hidden: true } : m)), 0, false)).toBe(0);
  });
});
