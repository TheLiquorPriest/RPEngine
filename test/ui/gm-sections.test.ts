// The GM page's sections: each a module of its own under `src/ui/kept/gm/`, listed by the order each declares, none reading the
// GM view's `minds` (which RPE refuses: the cast record keeps them); and the Spawn form's operation, which sends only what was chosen.

import { describe, expect, test } from "bun:test";
import { gmSectionListSource, gmSectionModules } from "../../scripts/ui/gm-sections";
import { GM_TAB_PARTS } from "../../src/frontend/gm/parts";
import { blankSpawn, spawnOp } from "../../src/frontend/gm/spawn";
import { GM_SECTIONS } from "../../src/ui/kept/gm/list";
import { sectionAt } from "../../src/ui/kept/gm/mount";
import { PAGES } from "../../src/ui/page-list";
import { gmAtOf, gmPlaceOf } from "../../src/ui/pages/gm";

describe("the GM page's sections", () => {
  test("a section file added appears in the list, and the list stands in the order the sections declare, People first", () => {
    const modules = gmSectionModules();
    expect(modules).toContain("people");
    expect(modules).not.toContain("mount");
    expect(modules).not.toContain("section");
    expect(gmSectionListSource([...modules, "fair-days"])).toContain('import { section as fairDaysSection } from "./fair-days";');
    expect(GM_SECTIONS.map((s) => s.order)).toEqual([...GM_SECTIONS.map((s) => s.order)].sort((a, b) => a - b));
    expect(new Set(GM_SECTIONS.map((s) => s.id)).size).toBe(GM_SECTIONS.length);
    expect(GM_SECTIONS[0]?.id).toBe("people");
    expect(GM_SECTIONS.map(s => s.title)).toEqual(["Entities", "Money", "Orgs", "Story", "Routines", "Edits", "Time"]);
    expect(GM_SECTIONS[0]?.parts).not.toContain("roster");
    const placed = (ids: readonly string[]) => GM_SECTIONS.filter((s) => ids.includes(s.id)).map((s) => `${s.id}:${s.order}`);
    expect(placed(["story", "routines", "edits", "time"])).toEqual(["story:40", "routines:50", "edits:60", "time:70"]);
  });

  test("an address that names no section, or one there is not, opens the first", () => {
    expect(sectionAt(GM_SECTIONS, null)?.id).toBe("people");
    expect(sectionAt(GM_SECTIONS, "nowhere")?.id).toBe("people");
    expect(sectionAt([], null)).toBeUndefined();
  });

  test("no section and no tab asks for the minds", () => {
    expect(GM_SECTIONS.flatMap((s) => s.parts)).not.toContain("minds");
    expect(Object.values(GM_TAB_PARTS).flat()).not.toContain("minds");
  });
});

describe("Spawn", () => {
  test("sends a kind and a name, and only the choices made", () => {
    const form = blankSpawn({ entities: [] });
    expect(spawnOp(form)).toBeNull();
    expect(spawnOp({ ...form, kind: "person", name: "  " })).toBeNull();
    expect(spawnOp({ ...form, kind: "person", name: " Oda Fenn " })).toEqual({ op: "spawn", kind: "person", name: "Oda Fenn" });
    expect(spawnOp({ kind: "person", name: "Oda Fenn", tier: "minor", place: "mill", agent: false })).toEqual({ op: "spawn", kind: "person", name: "Oda Fenn", tier: "minor", place: "mill", agent: false });
  });
});

describe("the GM page", () => {
  test("is in both shells and the narrow bar, about a chat", () => {
    const page = PAGES.find((p) => p.id === "gm");
    expect(page).toMatchObject({ title: "GM", shells: ["web", "drawer"], needsChat: true, often: true });
  });

  test("its address is a section and an id within it, and back", () => {
    expect(gmPlaceOf(undefined)).toEqual({ section: null, id: null });
    expect(gmPlaceOf(["people"])).toEqual({ section: "people", id: null });
    expect(gmPlaceOf(["people", "person:oda"])).toEqual({ section: "people", id: "person:oda" });
    expect(gmAtOf({ section: "people", id: "person:oda" })).toEqual(["people", "person:oda"]);
    expect(gmAtOf({ section: "people", id: null })).toEqual(["people"]);
    expect(gmAtOf({ section: null, id: null })).toEqual([]);
  });
});