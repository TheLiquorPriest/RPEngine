import { describe, expect, test } from "bun:test";
import { DRAFT_PREFIX, draftKey, draftsOver, type EnterMode, enterAction, type EnterPress, touchFirst } from "../../src/ui/pages/assistant/composer";

const press = (over: Partial<EnterPress> = {}): EnterPress => ({ key: "Enter", shiftKey: false, ctrlKey: false, metaKey: false, isComposing: false, ...over });

describe("the Assistant's message box", () => {
  test("what Enter does by the setting, the device, the keys held with it and an input method's composition", () => {
    const cases: [EnterMode, boolean, Partial<EnterPress>, string][] = [
      ["device", true, {}, "newline"],
      ["device", false, {}, "send"],
      ["device", false, { shiftKey: true }, "newline"],
      ["device", true, { metaKey: true }, "send"],
      ["device", true, { ctrlKey: true }, "send"],
      ["send", true, {}, "send"],
      ["send", true, { shiftKey: true }, "newline"],
      ["newline", false, {}, "newline"],
      ["newline", false, { ctrlKey: true }, "send"],
      ["send", false, { isComposing: true }, "none"],
      ["device", false, { keyCode: 229 }, "none"],
      ["send", false, { isComposing: true, ctrlKey: true }, "none"],
      ["send", false, { key: "a" }, "none"],
    ];
    for (const [mode, touch, over, does] of cases) expect([mode, touch, over, enterAction(press(over), mode, touch) as string]).toEqual([mode, touch, over, does]);
    // Typed on by touch: a coarse pointer and no fine one. A tablet with a trackpad, a touch laptop and a desktop have a fine pointer.
    const device = (coarse: boolean, fine: boolean) => touchFirst((query) => (query === "(pointer: coarse)" ? coarse : fine));
    expect([device(true, false), device(true, true), device(false, true), touchFirst(null)]).toEqual([true, false, false, false]);
  });

  test("a draft is kept for its thread and a new thread's place through a reload, until it is sent; a refusing storage keeps it for the page", () => {
    const stored = new Map<string, string>();
    const storage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k) };
    let due: (() => void) | null = null;
    const timers = {
      set: (fn: () => void) => {
        due = fn;
        return 1;
      },
      clear: () => {
        due = null;
      },
    };
    const drafts = draftsOver(storage, 250, timers);
    const thread = draftKey("t-1", "c-1", true);
    const fresh = draftKey(null, "c-1", true);
    expect([fresh, draftKey(null, "c-1", false), draftKey(null, null, true)]).toEqual(["new:c-1", "new:none", "new:none"]);
    drafts.put(thread, "A long");
    drafts.put(thread, "A long message");
    drafts.put(fresh, "First words");
    expect([drafts.get(thread), stored.size]).toEqual(["A long message", 0]);
    (due as (() => void) | null)?.();
    expect(stored.get(DRAFT_PREFIX + thread)).toBe("A long message");
    // The page reloaded: the drafts are read back from the storage.
    const again = draftsOver(storage, 250, timers);
    expect([again.get(thread), again.get(fresh)]).toEqual(["A long message", "First words"]);
    again.clear(thread);
    expect([again.get(thread), stored.has(DRAFT_PREFIX + thread), stored.has(DRAFT_PREFIX + fresh)]).toEqual(["", false, true]);
    // A draft emptied by hand is let go from storage too.
    again.put(fresh, "");
    again.flush();
    expect(stored.has(DRAFT_PREFIX + fresh)).toBe(false);
    const refusing = draftsOver({ getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("full"); }, removeItem: () => undefined }, 250, timers);
    refusing.put(thread, "Still here");
    refusing.flush();
    expect(refusing.get(thread)).toBe("Still here");
    expect(draftsOver(null).get(thread)).toBe("");
  });
});
