// Build 4.13, visibility: a real Assistant task on a scripted model. Open while the parent still works and replay after
// the thread goes idle. No helper thinking, task brief or other thread's records belong in the activity read.

import { expect, spyOn, test } from "bun:test";
import type { TalkReply, TalkWork } from "../../src/shared/api";
import { replyProblems } from "../app/call";
import { engine, inventedWorld, play, tick } from "../store/fixtures";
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
    const lead = live.body.agents.find(a => !a.parent)!;
    for (const helper of helpers) expect(helper.parent).toMatchObject({ run: live.body.run, agent: lead.id });
    // Lose the first model detail on a cold read. Later exact helper
    // results still belong to this page, not to the lead.
    const evidence = bed.turns.harness.evidence!;
    const range = evidence.range.bind(evidence);
    const kinds: string[] = [];
    evidence.range = async (...args) => {
      const part = await range(...args);
      if (part.text) {
        const kind = JSON.parse(part.text).kind;
        kinds.push(kind);
        if (kind === "call_started" && kinds.indexOf(kind) === kinds.length - 1)
          return { ...part, text: undefined, unavailable: "unavailable" };
      }
      return part;
    };
    const partial = await bed.page<TalkWork>("GET", path);
    evidence.range = range;
    expect(kinds).toContain("call_started");
    expect(kinds).not.toContain("run_started");
    expect(partial.body).toMatchObject({ unavailable: true, run: live.body.run, ended: false });
    expect(partial.body.agents.filter(a => a.parent)).toEqual(helpers);
    expect(partial.body.agents.find(a => !a.parent)?.model).toEqual(lead.model);
    held.open();
    await bed.until("thread idle", async () => (await bed.page<TalkReply>("GET", `/api/v1/talks/${opened.body.talk.id}`)).body.talk.run === null);
    const late = await bed.page<TalkWork>("GET", path);
    expect(late.body.ended).toBe(true);
    expect(late.body.agents.filter((a) => a.parent !== null)).toEqual(helpers);
    expect((await bed.page("GET", "/api/v1/talks/talk-elsewhere/work")).status).toBe(404);
    await bed.restart();
    let reads = 0;
    bed.turns.trace.records = async () => { reads++; return []; };
    const reopened = await bed.page<TalkWork>("GET", path);
    expect(reopened.body).toMatchObject({ run: late.body.run, seq: late.body.seq, ended: true, asks: [] });
    expect(reopened.body.unavailable).toBeUndefined();
    expect(reopened.body.agents.filter(a => a.parent)).toEqual(helpers);
    expect(reads).toBe(0);
  } finally {
    held.open();
    await bed.close();
  }
}, 30_000);

test("a failed agent_message to a kept helper does not replace its first result", async () => {
  const bed = await openTurnBed({ answers: [], off: ["rules/unsourced"], global: "calls:\n  retries: 0\n" });
  const held = bed.model.gate();
  try {
    await playsWorld(bed, inventedWorld());
    bed.model.add(
      { pieces: [{ call: "task", id: "survey", args: { pieces: [{ brief: "East dock", keep: true }] } }] },
      { pieces: [{ text: "East dry." }] },
      { pieces: [{ call: "tool_use", id: "again", args: { name: "agent_message", args: { agent: "assistant-2", message: "Now west." } } }] },
      { pieces: [{ hold: held }], end: { error: "400: No chart." } },
      { pieces: [{ text: "One report." }] },
    );
    const { talk } = (await bed.page<TalkReply>("POST", "/api/v1/talks", { chat: CHAT, message: "Check both docks." })).body;
    const read = async () => (await bed.page<TalkWork>("GET", `/api/v1/talks/${talk.id}/work`)).body;
    const live = await bed.until("the second stint", async () => {
      const work = await read();
      return work.agents.some((a) => a.parent?.call === "again" && a.model !== null) ? work : null;
    });
    const first = live.agents.find((a) => a.parent?.call === "survey")!;
    expect(first).toMatchObject({ status: "done", result: "East dry." });
    expect(live.agents.find((a) => a.parent?.call === "again")).toMatchObject({ id: first.id, status: null, result: null });
    held.open();
    const late = await bed.until("the parent reply", async () => {
      const work = await read();
      return work.ended ? work : null;
    });
    const stints = late.agents.filter((a) => a.id === first.id);
    expect(stints).toHaveLength(2);
    expect(stints[0]).toEqual(first);
    expect(stints[1]).toMatchObject({ status: "failed", result: null });
    expect(stints[1]!.stint).not.toBe(first.stint);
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
    const live = await bed.until("the stored presentation", async () => {
      const read = await bed.page<TalkWork>("GET", path);
      return read.body.asks.length ? read : null;
    });
    expect(live.body.asks).toMatchObject([{ question: row.id, approval: row.id, callId: row.call, tool: row.tool, lane: "engine", answer: null }]);
    const first = live.body.asks[0]!;
    const evidence = bed.turns.harness.evidence!;
    const range = evidence.range.bind(evidence);
    evidence.range = async (...args) => {
      const part = await range(...args);
      return part.text && JSON.parse(part.text).kind === "call_started" ? { ...part, text: undefined } : part;
    };
    const pending = await bed.page<TalkWork>("GET", path);
    evidence.range = range;
    expect(pending.body).toMatchObject({ unavailable: true, asks: [{ ...first, approval: null }] });
    await bed.restart();
    await bed.page("POST", `/api/v1/talks/${opened.body.talk.id}/messages`, { message: "Continue the watch." });
    const restored = await bed.until("the restored question", async () => {
      const read = (await bed.page<TalkWork>("GET", path)).body;
      return read.run !== live.body.run && read.asks.some((a) => a.approval !== null) ? read : null;
    });
    expect(restored.asks).toEqual([first]);
    const answer = await bed.page("POST", `/api/v1/chats/${CHAT}/approvals/${encodeURIComponent(row.id)}/answer`, { go: false });
    expect(answer.body).toMatchObject({ state: "answered" });
    const late = await bed.until("the decision", async () => (await bed.page<TalkWork>("GET", path)).body.asks[0]?.answer);
    expect(late).toEqual({ go: false });
    const ended = await bed.until("the resumed tool settled", async () => {
      const work = (await bed.page<TalkWork>("GET", path)).body;
      return work.ended ? work : null;
    });
    expect(ended.unavailable).toBeUndefined();
    expect(ended.agents.flatMap(a => a.tools)).toEqual([]);
    expect(ended.asks).toEqual([{ ...first, approval: null, answer: { go: false } }]);
  } finally {
    await bed.close();
  }
}, 30_000);

test("two threads with the same call in one chat can only answer their own stored question", async () => {
  const bed = await openTurnBed({ answers: [], off: ["rules/unsourced"], global: "permissions:\n  engine: confirm\n" });
  try {
    await playsWorld(bed, inventedWorld());
    const open = async (minutes: number) => {
      bed.model.add({ pieces: [{ call: "tool_use", id: "same", args: { name: "world_apply", args: { operations: [{ op: "pass_time", minutes, source: { from: "player" } }] } } }] });
      const { talk } = (await bed.page<TalkReply>("POST", "/api/v1/talks", { chat: CHAT, message: `Advance by ${minutes} minutes.` })).body;
      const read = async () => (await bed.page<TalkWork>("GET", `/api/v1/talks/${talk.id}/work`)).body;
      const ask = await bed.until("thread's own presentation", async () => (await read()).asks[0]);
      return { read, ask };
    };
    const first = await open(10);
    const second = await open(20);
    const rows = bed.turns.approvals.waitingIn(USER, CHAT);
    expect(rows).toHaveLength(2);
    expect(first.ask.callId).toBe(second.ask.callId);
    expect(first.ask.agent).toBe(second.ask.agent);
    expect(new Set([first.ask.approval, second.ask.approval])).toEqual(new Set(rows.map((r) => r.id)));
    expect((await first.read()).asks).toEqual([first.ask]);
    bed.model.add({ pieces: [{ text: "Declined." }] });
    await bed.page("POST", `/api/v1/chats/${CHAT}/approvals/${encodeURIComponent(second.ask.approval!)}/answer`, { go: false });
    await bed.until("the second answer", async () => (await second.read()).asks[0]?.answer);
    expect((await first.read()).asks).toEqual([first.ask]);
  } finally {
    await bed.close();
  }
}, 30_000);

test("a parked task retains completed and failed siblings and the parent's wait, but a new exchange does not", async () => {
  const bed = await openTurnBed({ answers: [], off: ["rules/unsourced"], global: "calls:\n  retries: 0\n" });
  const cut = bed.model.gate();
  const wait = bed.model.gate();
  try {
    await playsWorld(bed, inventedWorld());
    bed.model.add(
      { pieces: [{ call: "task", id: "survey", args: { pieces: [{ brief: "East dock" }, { brief: "Quay" }, { brief: "West dock" }] } }] },
      { pieces: [{ text: "East dry." }] },
      { pieces: [], end: { error: "400: No chart." } },
      { pieces: [{ hold: cut }, { text: "Cut off." }] },
    );
    const { talk } = (await bed.page<TalkReply>("POST", "/api/v1/talks", { chat: CHAT, message: "Check both docks." })).body;
    const path = `/api/v1/talks/${talk.id}`;
    const read = async () => (await bed.page<TalkWork>("GET", `${path}/work`)).body;
    const live = await bed.until("one piece completed and another failed", async () => {
      const work = await read();
      return work.agents.some((a) => a.result === "East dry." && a.status === "done") && work.agents.some((a) => a.status === "failed") && bed.model.requests.length === 4 ? work : null;
    });
    const failed = live.agents.find((a) => a.status === "failed")!;
    const interrupted = live.agents.find((a) => a.parent !== null && a.model !== null)!;
    const tools = live.agents.find((a) => a.parent === null)!.tools;
    expect(tools).toMatchObject([{ call: "survey", name: "task" }]);
    await bed.restart();
    bed.model.add({ pieces: [{ hold: wait }, { text: "West wet." }] }, { pieces: [{ text: "Survey complete." }] });
    await bed.page("POST", `${path}/messages`, { message: "Finish the survey." });
    const resumed = await bed.until("resumed piece", async () => {
      const work = await read();
      return bed.model.requests.length >= 5 && work.agents.some((a) => a.stint === interrupted.stint && a.model !== null) ? work : null;
    });
    expect(resumed.agents.filter((a) => a.status === "failed")).toEqual([failed]);
    expect(resumed.agents.find((a) => a.stint === interrupted.stint)).toMatchObject({ status: null, failure: null });
    expect(resumed.run).not.toBe(live.run);
    expect(resumed.agents.filter((a) => a.result === "East dry.")).toHaveLength(1);
    expect(resumed.agents.find((a) => a.parent === null)?.tools).toEqual(tools);
    wait.open();
    const late = await bed.until("the resumed thread idle", async () => {
      const work = await read();
      return work.ended ? work : null;
    });
    expect(late.agents.filter((a) => a.status === "failed")).toEqual([failed]);
    expect(late.agents.find((a) => a.stint === interrupted.stint)).toMatchObject({ status: "done", result: "West wet.", failure: null });
    expect(late.agents.filter((a) => a.parent !== null && a.status === "done").map((a) => a.result).sort()).toEqual(["East dry.", "West wet."]);
    bed.model.add({ pieces: [{ text: "Unrelated." }] });
    await bed.page("POST", `${path}/messages`, { message: "What colour is the lantern?" });
    const fresh = await bed.until("a separate exchange", async () => {
      const work = await read();
      return work.ended && work.run !== late.run ? work : null;
    });
    expect(fresh.agents.filter((a) => a.parent !== null)).toEqual([]);
    expect(JSON.stringify(fresh)).not.toContain("East dry.");
  } finally {
    cut.open();
    wait.open();
    await bed.close();
  }
}, 30_000);

test("four parked Assistant helpers resume on a long path and read their desks without blocking status", async () => {
  const bed = await openTurnBed({ answers: [], off: ["rules/unsourced"], workers: { threads: 2, backlog: 32, workerParseBytes: 32768 } });
  const park = bed.model.gate();
  const go = bed.model.gate();
  try {
    const doc = inventedWorld();
    for (let i = 0; i < 48; i++) doc.entities["reader" + i] = { ...doc.entities.tam!, id: "reader" + i, name: "Reader " + i };
    for (let i = 0; i < 6; i++) doc.entities["mill" + i] = { id: "mill" + i, kind: "business", name: "Mill " + i, tier: "background",
      fields: { owners: [{ party: i ? "mill0" : "bram", role: "owner" }] }, relations: [] };
    await playsWorld(bed, doc);
    const u = bed.turns.store.user(USER);
    await bed.app.writes.run(() => {
      for (let i = 1; i <= 256; i++) play(u, CHAT, "reply" + i, "Watch " + i, i, engine(tick(1)));
    });
    const names = ["cast_read", "story_read", "places_list", "chat_read"];
    const pieces = names.map(name => ({ name, brief: "Inspect " + name }));
    bed.model.add({ pieces: [{ call: "task", args: { pieces } }] }, ...names.map(() => ({ pieces: [{ hold: park }, { text: "Interrupted." }] })));
    const { talk } = (await bed.page<TalkReply>("POST", "/api/v1/talks", { chat: CHAT, message: "Inspect the mills." })).body;
    const path = `/api/v1/talks/${talk.id}`;
    await bed.until("four simultaneous helpers", () => bed.model.requests.length === 5);
    await bed.restart();
    const tool = (name: string, args = {}) => ({ call: "tool_use", args: { name, args } });
    bed.model.add(...names.map(name => ({ pieces: [{ hold: go }, tool("orgs_list"), tool("orgs_who_may", { org: "mill1", power: "org.govern" }),
      name === "chat_read" ? { call: name, args: {} } : tool(name)] })), ...names.map(name => ({ pieces: [{ text: "Read " + name }] })), { pieces: [{ text: "Finished." }] });
    await bed.page("POST", path + "/messages", { message: "Finish the inspection." });
    await bed.until("all four helpers resumed", () => bed.model.requests.length >= 9);
    bed.db.run("WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<256) INSERT INTO messages(id,chat_id,index_in_chat,content,extra) SELECT 'reply'||x,?,x,'Watch '||x,? FROM n", CHAT, JSON.stringify({ archive: "a".repeat(96 * 1024) }));
    bed.turns.store.dropCaches();
    const worker = spyOn(bed.app.workers, "run");
    const ranges = spyOn(bed.turns.harness.evidence!, "range");
    const samples: number[] = [];
    go.open();
    await bed.until("parallel tools and final report", async () => {
      const start = performance.now();
      expect((await bed.page("GET", "/api/v1/status")).status).toBe(200);
      samples.push(performance.now() - start);
      return bed.model.requests.length >= 14;
    });
    const results = bed.model.requests.slice(9, 13).flatMap(request => request.messages.filter(m => m.role === "toolResult"));
    const tasks = worker.mock.calls.map(([task]) => task);
    expect(tasks).toContain("fold");
    expect(tasks).toContain("worldQuery");
    expect(tasks).toContain("chatRead");
    expect(results.filter(r => !r.isError)).toHaveLength(12);
    expect(samples.length).toBeGreaterThan(1);
    expect(Math.max(...samples)).toBeLessThan(100);
    const prior = ranges.mock.calls.length;
    const work = await bed.page<TalkWork>("GET", path + "/work");
    expect(ranges.mock.calls.length).toBeGreaterThan(prior);
    expect(tasks.filter(t => t === "worldQuery")).toHaveLength(8);
    expect(ranges.mock.calls.length - prior).toBeLessThanOrEqual(bed.app.config.live.boardReadRows);
    expect(work.status).toBe(200);
    expect(work.body.agents.filter(a => a.parent)).toHaveLength(4);
  } finally {
    park.open();
    go.open();
    await bed.close();
  }
}, 30_000);
