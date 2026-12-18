// PLAN §2A. Actor Studio scopes the first and every earlier page in the catalog.
import { describe, expect, test } from "bun:test";
import { h } from "preact";
import type { CatalogClient } from "rp-harness/client";
import { studioPage } from "../../src/ui/pages/sessions";
import { CallsLine } from "../../src/ui/pages/run-usage";
import { expand, textOf } from "./vnodes";

describe("Actor Studio", () => {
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
