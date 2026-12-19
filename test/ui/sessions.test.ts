// PLAN §2A. Actor Studio scopes the first and every earlier page in the catalog.
import { describe, expect, test } from "bun:test";
import { h } from "preact";
import type { CatalogClient } from "rp-harness/client";
import { castNames } from "../../src/ui/rph/actors";
import { standingLabel, studioPage } from "../../src/ui/pages/sessions";
import { CallsLine } from "../../src/ui/pages/run-usage";
import { expand, textOf } from "./vnodes";

describe("Sessions", () => {
  test("standing, assistant and story pages all bind the selected chat and cursor", async () => {
    const queries: unknown[] = [];
    const client = { async listSessions(query: unknown) { queries.push(query); return []; } } as unknown as CatalogClient;
    const before = { updatedAt: 7, id: "prior" };
    for (const kind of ["standing", "assistant", "story"] as const) {
      await studioPage(client, "harbor", kind, 12, before);
      expect(queries.at(-1)).toEqual({ kind, scope: { chat: "harbor" }, before, limit: 12, archived: false });
    }
  });

  test("a run says its calls against the limit", () => {
    expect(textOf(expand(h(CallsLine, { calls: 7, limit: 40 })))).toBe("7 of 40 calls");
    expect(textOf(expand(h(CallsLine, { calls: 40, limit: 40 })))).toBe("40 of 40 calls (the limit)");
    expect(textOf(expand(h(CallsLine, { calls: 1, limit: null })))).toBe("1 call");
  });
});

test("standing rows resolve carried keys to the cast member or their ensemble", () => {
  const names = castNames([{ id: "c-25", name: "Pilot of the West Pier", casting: { as: "supporting", group: "Bay Crew", line: null, pinned: false } }]);
  const row = { id: "st-character-c-25", title: "character-c-25", scope: {}, createdAt: 1,
    updatedAt: 2, archived: false, kind: "standing" as const };
  expect(standingLabel(row, names)).toEqual({ label: "Pilot of the West Pier", key: "character:c-25", role: "Character" });
  expect(standingLabel({ ...row, scope: { key: "ensemble:bay-crew" } }, names))
    .toEqual({ label: "Bay Crew", key: "ensemble:bay-crew", role: "Ensemble" });
  expect(standingLabel(row).label).not.toContain("c-25");
});
