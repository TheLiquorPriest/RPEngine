// Build 4.13, visibility: a real Assistant task on a scripted model. Open while the parent still works and replay after
// the thread goes idle. No helper thinking, task brief or other thread's records belong in the activity read.

import { expect, test } from "bun:test";
import type { TalkReply, TalkWork } from "../../src/shared/api";
import { replyProblems } from "../app/call";
import { inventedWorld } from "../store/fixtures";
import { CHAT, openTurnBed, playsWorld, USER } from "./bed";

test("Assistant work keeps a failed helper beside an available result, live and after the parent answers", async () => {
  const bed = await openTurnBed({ answers: [], off: ["rules/unsourced"], global: "calls:\n  retries: 0\n" });
  const held = bed.model.gate();
  try {
    await playsWorld(bed, inventedWorld());
    bed.model.add(
      { pieces: [{ call: "task", args: { pieces: [{ brief: "Private east brief" }, { brief: "Private west brief" }] } }] },
      { pieces: [{ thinking: "Private deliberation" }, { text: "East pier intact." }], end: "stop" },
      { pieces: [], end: { error: "400: Chart unavailable." } },
      { pieces: [{ hold: held }, { text: "Only one report arrived." }], end: "stop" },
    );
    const opened = await bed.page<TalkReply>("POST", "/api/v1/talks", { chat: CHAT, message: "Check both piers." });
    const path = `/api/v1/talks/${opened.body.talk.id}/work`;
    await bed.until("parent's final call", () => bed.model.requests.length >= 4);
    const live = await bed.page<TalkWork>("GET", path);
    expect(live.status).toBe(200);
    expect(replyProblems(bed.app, "GET /api/v1/talks/:talk/work", live.body)).toEqual([]);
    expect(live.body.ended).toBe(false);
    expect(live.body.agents.find((a) => a.parent === null)?.model?.name).toBeTruthy();
    const helpers = live.body.agents.filter((a) => a.parent !== null);
    expect(helpers.map((a) => a.status).sort()).toEqual(["done", "failed"]);
    expect(helpers.find((a) => a.status === "done")?.result).toBe("East pier intact.");
    expect(JSON.stringify(live.body)).not.toContain("Private");
    held.open();
    await bed.until("thread idle", async () => (await bed.page<TalkReply>("GET", `/api/v1/talks/${opened.body.talk.id}`)).body.talk.run === null);
    const late = await bed.page<TalkWork>("GET", path);
    expect(late.body.ended).toBe(true);
    expect(late.body.agents.filter((a) => a.parent !== null)).toEqual(helpers);
    expect((await bed.page("GET", "/api/v1/talks/talk-elsewhere/work")).status).toBe(404);
  } finally {
    held.open();
    await bed.close();
  }
}, 30_000);

test("the Assistant's waiting question has the stored approval id, including when opened late", async () => {
  const bed = await openTurnBed({ answers: [], off: ["rules/unsourced"], global: "permissions:\n  engine: confirm\n" });
  try {
    await playsWorld(bed, inventedWorld());
    bed.model.add(
      { pieces: [{ call: "tool_use", args: { name: "world_apply", args: { operations: [{ op: "pass_time", minutes: 15, source: { from: "player" } }] } } }] },
      { pieces: [{ text: "No time passed." }], end: "stop" },
    );
    const opened = await bed.page<TalkReply>("POST", "/api/v1/talks", { chat: CHAT, message: "Advance a quarter of an hour." });
    const path = `/api/v1/talks/${opened.body.talk.id}/work`;
    const row = await bed.until("the engine question", () => bed.turns.approvals.waitingIn(USER, CHAT)[0]);
    const live = await bed.page<TalkWork>("GET", path);
    expect(live.body.asks).toMatchObject([{ approval: row.id, callId: row.call, tool: row.tool, lane: "engine", answer: null }]);
    const answer = await bed.page("POST", `/api/v1/chats/${CHAT}/approvals/${encodeURIComponent(row.id)}/answer`, { go: false });
    expect(answer.body).toMatchObject({ state: "answered" });
    const late = await bed.until("the decision", async () => (await bed.page<TalkWork>("GET", path)).body.asks[0]?.answer);
    expect(late).toEqual({ go: false });
  } finally {
    await bed.close();
  }
}, 30_000);
