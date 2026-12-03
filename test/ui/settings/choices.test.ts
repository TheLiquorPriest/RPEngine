// A setting that takes a mapping of names, each to one of a few values (RPH's `choices`, as `agents.<definition>.skills` takes the
// skills' modes): the Settings page shows a row for each name with its choice, adds a row, and saves the mapping whole; a row with no
// name or no choice is not saved. What it takes is said in RPE's words, and a mapping with a value it does not take is refused by
// RPH's own check. Every name is invented.

import { describe, expect, test } from "bun:test";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { harnessSettings, takenValue, takesWords } from "../../../src/app/setting-list";
import { backWrites, cellWrite, SET_MODES } from "../../../src/ui/pages/agents/skills";
import type { JsonValue, SettingView } from "../../../src/shared/api";
import { SettingControl } from "../../../src/ui/pages/settings/controls";
import { openPage, PageEvent, type PageElement } from "../kept/dom";

const MODES = ["off", "listed", "brief", "always", "when"];

const SKILLS: SettingView = {
  key: "agents.tidewatch.skills",
  pattern: "agents.<definition>.skills",
  name: "Skills",
  about: "How each skill stands before this agent.",
  section: "Agents",
  group: "Skills, for each agent",
  unit: null,
  effect: "turn",
  effectWords: "from the next turn",
  row: null,
  value: { "*": "listed", tides: "always" },
  default: null,
  from: "global",
  file: "RPE-global.yml",
  set: [{ level: "global", file: "RPE-global.yml", value: { "*": "listed", tides: "always" } }],
  joined: false,
  takes: { type: "choices", values: MODES },
  takesWords: "a mapping of names, each to one of off, listed, always, when",
  none: "as its definition says",
  unset: null,
  orNone: true,
  levels: ["global", "character", "chat"],
  advice: [],
  passed: null,
};

describe("a setting of choices", () => {
  test("shows each name with its choice, adds a row and saves the mapping whole; a row left without a choice keeps Save off", async () => {
    const page = openPage();
    try {
      const written: JsonValue[] = [];
      const root = page.document.createElement("div") as PageElement;
      await act(() => {
        render(h(SettingControl, { setting: SKILLS, start: SKILLS.value, busy: false, onWrite: (v) => void written.push(v), onNone: () => undefined, onDraft: () => undefined, choices: null, books: null }), root as unknown as HTMLElement);
      });
      const names = () => root.querySelectorAll("input").map((i) => i.value);
      const chosen = () => root.querySelectorAll("select").map((s) => s.querySelectorAll("option").find((o) => o.getAttribute("selected") === "true")?.value ?? null);
      expect(names()).toEqual(["*", "tides"]);
      expect(chosen()).toEqual(["listed", "always"]);
      const button = (words: string) => root.querySelectorAll("button").find((b) => b.textContent.trim() === words);
      await act(() => button("Add a row")?.click());
      const name = root.querySelectorAll("input")[2];
      if (name === undefined) throw new Error("no new row");
      name.value = "harbour-lore";
      await act(() => void name.dispatchEvent(new PageEvent("input")));
      // A name with no choice yet: Save stays off.
      expect(button("Save")?.disabled).toBe(true);
      const pick = root.querySelectorAll("select")[2];
      if (pick === undefined) throw new Error("no choice for the new row");
      pick.value = "when";
      await act(() => void pick.dispatchEvent(new PageEvent("change")));
      await act(() => button("Save")?.click());
      expect(written).toEqual([{ "*": "listed", tides: "always", "harbour-lore": "when" }]);
      await act(() => render(null, root as unknown as HTMLElement));
    } finally {
      page.close();
    }
  });

  test("what it takes is said in RPE's words, and a mapping with a value it does not take is refused by RPH's check", () => {
    const def = { key: "agents.tidewatch.skills", takes: { type: "choices" as const, values: MODES }, default: null, orNone: true as const, none: "as its definition says", levels: ["global" as const], perConnection: false, name: "Skills", about: "", effect: "turn" as const };
    expect(takesWords(def)).toBe("a mapping of names, each to one of off, listed, brief, always, when, or ~ for as its definition says");
    expect(takenValue(def, { tides: "always" }, def.key, true)).toEqual({ ok: true, value: { tides: "always" } });
    const refused = takenValue(def, { tides: "sometimes" }, def.key, true);
    expect(refused.ok).toBe(false);
    expect(refused.ok ? "" : refused.why).toContain("tides");
  });

  test("the Agents page's skills grid writes the same shape the control writes, and every value it writes is taken by the registry's own setting", () => {
    const def = harnessSettings().find((s) => s.key === "agents.<definition>.skills");
    if (def === undefined) throw new Error("RPH gives no agents.<definition>.skills");
    expect(def.takes).toEqual({ type: "choices", values: MODES });
    for (const mode of SET_MODES) {
      const { value } = cellWrite(SKILLS, "global", "harbour-lore", mode);
      expect(value).toEqual({ "*": "listed", tides: "always", "harbour-lore": mode });
      expect(takenValue(def, value, SKILLS.key, true)).toEqual({ ok: true, value });
    }
    for (const back of backWrites(SKILLS, "tides")) expect(back.value === null || takenValue(def, back.value, SKILLS.key, true).ok).toBe(true);
  });
});
