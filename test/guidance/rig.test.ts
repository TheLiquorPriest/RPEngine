// Check the shipped effort and opening budgets through the mounted definitions and Agents page.

import { afterEach, expect, test } from "bun:test";
import { NO_SESSION } from "../../src/turn";
import type { AgentsHandedReply, Handed } from "../../src/shared/api";
import { harnessSettings } from "../../src/app/setting-list";
import { REPLY_TOOLS, toolMark } from "../../src/shared/tool-mark";
import { CHAT, USER, openTurnBed, type TurnBed } from "../turn/bed";

let bed: TurnBed | null = null;
afterEach(async () => {
  await bed?.close();
  bed = null;
});

test("the Author resolves the effort its shipped definition names", async () => {
  const b = (bed = await openTurnBed({ answers: [] }));
  const author = await b.turns.harness.definitions.get({ user: USER, chat: CHAT, session: NO_SESSION }, "author");
  expect(author?.runsOn.effort).toBe("max");
});

/** The mark's default as the registry lists it. */
const MARK = harnessSettings().find((s) => s.key === "tools.fixedTokens")?.default;

const HEADS = new Set(["co-writer", "gm", "director", "narrator", "keeper", "clerk"]);

test("the Author is handed under 60,000 tokens and every head under 50,000, and every definition's held count matches the Agents page's rule", async () => {
  const b = (bed = await openTurnBed({ answers: [] }));
  const all = await b.page<AgentsHandedReply>("GET", `/api/v1/agents/handed?chat=${CHAT}`);
  expect(typeof MARK).toBe("number");
  expect(all.body.most).toBeGreaterThan(0);
  for (const row of all.body.agents) {
    const one = await b.page<Handed>("GET", `/api/v1/agents/${row.agent}/handed?chat=${CHAT}`);
    const mark = toolMark(one.body.tools.list, one.body.tools.tokens);
    expect(row.held).toBe(mark.held);
    if (row.agent === "author") {
      expect(mark.left.names.sort()).toEqual([...REPLY_TOOLS].sort());
      expect(one.body.total).toBeLessThan(60_000);
    }
    if (HEADS.has(row.agent)) {
      expect(one.body.total).toBeLessThan(50_000);
    }
  }
  // Twenty-one definitions, each read whole through the page: more than the default five seconds under load.
}, 30_000);
