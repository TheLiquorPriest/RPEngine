// The Story page's section "Hidden in Lumiverse by RPE" (`src/ui/pages/story/coverage.tsx`) and the window marker's count
// (`src/ui/chat/window.ts`), drawn from invented replies of the status and unhide routes: the count and range, the setting in words, a
// hide going on or the last failure, what he showed again himself, and Unhide all with what it did and what it cannot tell.

import { describe, expect, test } from "bun:test";
import { h } from "preact";
import type { HistoryHidden } from "../../src/shared/api";
import { windowWords } from "../../src/ui/chat/window";
import { HiddenByRpeView, hideSettingWords } from "../../src/ui/pages/story/coverage";
import { elements, expand, press, textOf } from "./vnodes";

const STATUS: HistoryHidden = {
  count: 120,
  first: { id: "m-0", index: 0 },
  last: { id: "m-131", index: 131 },
  released: 2,
  on: true,
  by: "messages",
  keep: 200,
  keepTokens: 100_000,
  coveredOnly: true,
  running: false,
  failed: null,
};

function drawn(over: Partial<HistoryHidden> = {}, outcome: Parameters<typeof HiddenByRpeView>[0]["outcome"] = null) {
  const pressed: string[] = [];
  const tree = expand(h(HiddenByRpeView, { status: { ...STATUS, ...over }, outcome, onUnhide: () => pressed.push("unhide") }));
  return { tree, text: textOf(tree), pressed };
}

describe("Hidden in Lumiverse by RPE", () => {
  test("it tells the count and the range, what he showed again himself, and the setting in words", () => {
    const { text } = drawn();
    expect(text).toContain("120 messages hidden in Lumiverse by RPE, from message 0 to message 131.");
    expect(text).toContain("2 messages RPE hid you showed again yourself; RPE never hides them again.");
    expect(text).toContain("RPE hides in Lumiverse the shown messages before the latest 200 messages, only those the story record covers; it never hides the chat's history anchor or anything after it.");
    expect(hideSettingWords({ by: "tokens", keep: 200, keepTokens: 50_000, coveredOnly: false })).toBe("After each turn, RPE hides in Lumiverse the shown messages before the latest 50,000 tokens of text; it never hides the chat's history anchor or anything after it.");
    expect(drawn({ by: "off", on: false, count: 0, first: null, last: null, released: 0 }).text).toContain("RPE holds no message of this chat as hidden in Lumiverse. Hiding old messages in Lumiverse is off for this chat.");
  });

  test("beside the press it says what Unhide all does and what it cannot tell; the press asks it, and the section says what it did or why not", () => {
    const { tree, text, pressed } = drawn();
    expect(text).toContain("Unhide all shows again every message RPE hid in this chat. While the setting is on, the next turn hides them again.");
    expect(text).toContain("it cannot tell a message you hid yourself after RPE hid it: that one is shown again too.");
    press(tree, "Unhide all");
    expect(pressed).toEqual(["unhide"]);
    expect(drawn({ count: 0, first: null, last: null }, { done: { shown: 120, calls: 2 } }).text).toContain("Shown again: 120 messages, in 2 calls to Lumiverse.");
    expect(drawn({}, { failed: "Lumiverse answered 404 when RPE asked it to show again 100 messages of the chat: Chat not found." }).text).toContain("Unhide all did not finishLumiverse answered 404");
    // Nothing held as hidden: the press is not offered.
    const none = drawn({ count: 0, first: null, last: null });
    expect(elements(none.tree).find((e) => e.type === "button")?.props.disabled).toBe(true);
  });

  test("a hide going on, and the last one that failed with why", () => {
    expect(drawn({ running: true }).text).toContain("A hide or an unhide of this chat is going on now.");
    expect(drawn({ failed: { at: 1, words: "RPE could not hide the chat's old messages in Lumiverse: Lumiverse did not answer." } }).text).toContain("The last hide or unhide failedRPE could not hide the chat's old messages in Lumiverse: Lumiverse did not answer.");
  });

  test("the window marker adds the count of what RPE hid", () => {
    expect(windowWords({ on: true, first: "m-140", before: "m-139", above: 12, uncovered: 0, hiddenByRpe: 120 })).toBe("12 messages above the window, all covered by the story. 120 messages hidden in Lumiverse by RPE.");
    expect(windowWords({ on: true, first: "m-140", before: "m-139", above: 1, uncovered: 1, hiddenByRpe: 0 })).toBe("1 message above the window, 1 not covered by the story yet.");
    expect(windowWords({ on: true, first: null, before: null, above: 0, uncovered: 0, hiddenByRpe: 1 })).toBe("The whole chat is in the window. 1 message hidden in Lumiverse by RPE.");
  });
});
