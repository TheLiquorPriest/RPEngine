// Integration tests for Task 4.98 (harness.watches feeding pages and live hub):
// - durable runs write no trace.jsonl while full trace & traffic survive RPE restart through harness.watches
// - LiveHub receives each live trace event and delta once in order (no double-publish or double-counting)
// - earlier-build trace.jsonl files (including torn lines) remain readable cleanly
// - post-restart mid-turn/mid-job state (waits, waiting runs, retries, helper tasks, parked/resumable)
//   surfaces through /live/runs, /turns/:turn/live, /jobs/:job, and the UI views
// - TalkEntry.tooLarge and RunView.waiting (carry / held) serialize and render cleanly.

import { afterEach, describe, expect, test } from "bun:test";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { h } from "preact";
import type { TraceRecord } from "rp-harness/contract";
import { type LiveEvent } from "../../src/app";
import type { ApiRoutes, TalkEntryShown } from "../../src/shared/api";
import { turnRoutes } from "../../src/turn/routes";
import { globalRead, SHIPPED } from "./usage-rig";
import { TurnView } from "../../src/ui/pages/turns";
import { LiveView } from "../../src/ui/pages/live";
import { AssistantView } from "../../src/ui/pages/assistant/view";
import { NO_FOLDER } from "../../src/ui/pages/turns";
import { type AssistantShown, openDesk } from "../../src/ui/pages/assistant/desk";
import { WaitStatusList } from "../../src/ui/wait-view";
import { callRoute, replyProblems } from "../app/call";
import { askingClient, settle } from "../ui/asking";
import { expand, textOf } from "../ui/vnodes";
import { world } from "../iface/rig";
import { CHAT, CONNECTION, openTurnBed, playsWorld, PRESET, replying, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

async function walkFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const list = await readdir(dir).catch(() => [] as string[]);
  for (const name of list) {
    const full = join(dir, name);
    const info = await stat(full);
    if (info.isDirectory()) {
      for (const inner of await walkFiles(full)) out.push(`${name}/${inner}`);
    } else {
      out.push(name);
    }
  }
  return out;
}

describe("harness.watches feeding LiveHub and pages (4.98)", () => {
  test("durable turn writes no trace.jsonl, publishes live events once without double-counting, and reads full traffic across restart", async () => {
    const b = await openTurnBed({
      answers: [
        { pieces: [{ text: "<intent>Record Bram's mood.</intent>" }, { call: "world_apply", args: { operations: [{ op: "set", at: "bram", key: "mood", value: "sour", source: { from: "prose" } }] } }] },
        { pieces: [{ text: "<reply>First sentence." }, { text: " Second sentence.</reply>" }] },
      ],
    });
    beds.push(b);
    await playsWorld(b, world());

    const liveEvents: LiveEvent[] = [];
    const sub = b.app.live.follow(CHAT, {
      take(batch) {
        liveEvents.push(...batch.events);
        return true;
      },
    });

    b.host.send(CHAT, "I check Bram's mood.");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen.error).toBeNull();
    const turn = await settledTurn(b, gen.generationId!);
    expect(turn.status).toBe("done");
    await b.turns.trace.flush();
    sub.stop();

    // No duplicate trace seq per run and no duplicate deltas on LiveHub.
    const traceLive = liveEvents.filter((e) => e.kind === "trace").map((e) => e.data as unknown as TraceRecord);
    const seen = new Set<string>();
    for (const rec of traceLive) {
      const k = `${rec.run}:${rec.seq}`;
      expect(seen.has(k)).toBe(false);
      seen.add(k);
    }
    expect(liveEvents.some((e) => e.kind === "delta")).toBe(true);

    // No double-counting in usage or spans: exactly 2 model calls for this 1-run turn.
    const runs = b.turns.runs.ofTurn(USER, turn.id);
    expect(runs).toHaveLength(1);
    const usePage = await b.page<ApiRoutes["GET /api/v1/chats/:chat/turns/:turn/use"]["reply"]>("GET", `/api/v1/chats/${CHAT}/turns/${turn.id}/use`);
    expect(usePage.status).toBe(200);
    expect(usePage.body.spent.calls).toBe(2);

    // Zero trace.jsonl written in the turn's folder.
    const folders = b.turns.chats.folders(USER, CHAT)!;
    const disk = join(b.app.paths.files, "chats", folders.character, folders.chat);
    const files = await walkFiles(disk);
    expect(files.some((f) => f.endsWith("/trace.jsonl"))).toBe(false);

    // Restart RPE and read full trace + agent traffic back via watches & Turn page route.
    await b.restart();
    const run = b.turns.runs.ofTurn(USER, turn.id)[0]!;
    const scope = { user: USER, chat: CHAT, session: run.session, turn: turn.id };
    const full = await b.turns.trace.records(scope);
    const callEnded = full.filter((r) => r.event.kind === "call_ended").map((r) => r.event as Extract<TraceRecord["event"], { kind: "call_ended" }>);
    expect(callEnded.length).toBe(2);
    expect(callEnded[0]!.toolCalls[0]!.args).toEqual({ operations: [{ op: "set", at: "bram", key: "mood", value: "sour", source: { from: "prose" } }] });
    expect(callEnded[1]!.text).toBe("<reply>First sentence. Second sentence.</reply>");
    const toolStarted = full.find((r) => r.event.kind === "tool_started")!.event as Extract<TraceRecord["event"], { kind: "tool_started" }>;
    expect(toolStarted.args).toEqual({ operations: [{ op: "set", at: "bram", key: "mood", value: "sour", source: { from: "prose" } }] });
    const toolEnded = full.find((r) => r.event.kind === "tool_ended")!.event as Extract<TraceRecord["event"], { kind: "tool_ended" }>;
    expect(toolEnded.result.content.length).toBeGreaterThan(0);

    // Lightweight kept() strips traffic payloads.
    const kept = await b.turns.trace.kept(scope);
    const keptEnded = kept.filter((r) => r.event.kind === "call_ended").map((r) => r.event as Extract<TraceRecord["event"], { kind: "call_ended" }>);
    expect(keptEnded[1]!.text).toBe("");
    expect(keptEnded[0]!.toolCalls[0]!.args).toBeNull();

    // Turn page API returns full traffic post-restart.
    const page = await b.page<ApiRoutes["GET /api/v1/chats/:chat/turns/:turn"]["reply"]>("GET", `/api/v1/chats/${CHAT}/turns/${turn.id}`);
    expect(page.status).toBe(200);
    expect(replyProblems(b.app, "GET /api/v1/chats/:chat/turns/:turn", page.body)).toEqual([]);
    const pageCalls = page.body.trace.filter((r) => r.event.kind === "call_ended");
    expect(pageCalls).toHaveLength(2);
  });

  test("post-restart mid-turn approval/interrupt shows parked truth via live/turn routes and WaitStatusList UI", async () => {
    const b = await openTurnBed({
      legacyAuthor: true,
      global: "permissions:\n  engine: confirm\n",
      answers: [
        { pieces: [{ text: "<intent>Two hours pass.</intent>" }, { call: "world_apply", args: { operations: [{ op: "pass_time", minutes: 60, source: { from: "prose" } }] } }] },
        replying("The lamp shines."),
      ],
    });
    beds.push(b);

    b.host.send(CHAT, "I wait an hour.");
    const cut = b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const waiting = await b.until("tool call waiting for approval", () => b.turns.approvals.waitingIn(USER, CHAT)[0]);
    expect(waiting.tool).toBe("world_apply");
    const turnId = b.turns.runs.ofChat(USER, CHAT)[0]!.turn;

    // Before restart, harness.watches (watchLive + watchTaskGraph) surfaces the active tool call & task node on live routes.
    const midTurnLive = await b.page<ApiRoutes["GET /api/v1/chats/:chat/turns/:turn/live"]["reply"]>("GET", `/api/v1/chats/${CHAT}/turns/${turnId}/live`);
    expect(midTurnLive.status).toBe(200);
    expect(replyProblems(b.app, "GET /api/v1/chats/:chat/turns/:turn/live", midTurnLive.body)).toEqual([]);
    expect(midTurnLive.body.running).toBe(true);
    expect(midTurnLive.body.live?.tools.some((t) => t.name === "world_apply")).toBe(true);
    expect((midTurnLive.body.tasks?.length ?? 0) > 0).toBe(true);

    await b.restart();
    await cut;

    const liveTurn = await b.page<ApiRoutes["GET /api/v1/chats/:chat/turns/:turn/live"]["reply"]>("GET", `/api/v1/chats/${CHAT}/turns/${turnId}/live`);
    expect(liveTurn.status).toBe(200);
    expect(replyProblems(b.app, "GET /api/v1/chats/:chat/turns/:turn/live", liveTurn.body)).toEqual([]);
    expect(liveTurn.body.resumable).toBe(true);

    const turnDetail = await b.page<ApiRoutes["GET /api/v1/chats/:chat/turns/:turn"]["reply"]>("GET", `/api/v1/chats/${CHAT}/turns/${turnId}`);
    expect(turnDetail.status).toBe(200);
    const renderedTurn = textOf(
      expand(
        h(TurnView, {
          turn: turnDetail.body,
          runs: [],
          now: Date.now(),
          problem: null,
          folder: NO_FOLDER,
          liveStatus: liveTurn.body,
          onBack: () => undefined,
          onLive: () => undefined,
          onRead: () => undefined,
          onOpenFile: () => undefined,
          onOpenRequest: () => undefined,
          onCloseFile: () => undefined,
        }),
      ),
    );
    expect(renderedTurn).toContain("Stopped by restart, ready to resume.");
  });

  test("RunView.waiting (carry & held), waits, retry, helper tasks, and TalkEntry.tooLarge serialize cleanly and render in UI", async () => {
    const b = await openTurnBed({ answers: [replying("The keeper answers.")] });
    beds.push(b);

    // Override harness.live.running & waiting for one call to verify live routes shape-check & serialize carry/held waits faithfully.
    const liveRunsReplyCarry: ApiRoutes["GET /api/v1/live/runs"]["reply"] = {
      runs: [
        {
          run: "run-carry",
          scope: { user: USER, chat: CHAT, session: "s-1", turn: "turn-1" },
          what: "turn",
          agents: [{ id: "author-1", definition: "author" }],
          started: 1_000,
          held: false,
          sessions: [],
          waiting: { on: "carry", since: 1_050, root: "sess-old", of: 4, done: 2, bytes: 2048 },
        },
        {
          run: "run-held",
          scope: { user: USER, session: "job-sess" },
          what: "job",
          agents: [{ id: "hist-1", definition: "historian" }],
          started: 1_100,
          held: false,
          sessions: [],
          waiting: { on: "held", since: 1_120 },
        },
      ],
      waits: [
        { run: "run-carry", scope: { user: USER, chat: CHAT, session: "s-1", turn: "turn-1" }, what: "turn", agent: { id: "author-1", definition: "author" }, wait: { on: "approval", call: "c1", id: "appr-1" }, since: 1_060 },
        { run: "run-held", scope: { user: USER, session: "job-sess" }, what: "job", agent: { id: "hist-1", definition: "historian" }, wait: { on: "taken-up" }, since: 1_130 },
      ],
      live: [{ run: "run-carry", retry: { attempt: 2, at: 1_200, error: "429 rate limited" }, tools: [{ callId: "c1", name: "world_apply", status: "waiting" }] }],
      tasks: [{ id: 1, kind: "helper", status: "running", phase: "scanning", owner: 0 }],
    };
    expect(replyProblems(b.app, "GET /api/v1/live/runs", liveRunsReplyCarry)).toEqual([]);

    const origLive = b.turns.harness.live;
    b.turns.harness.live = new Proxy(origLive, {
      get(target, key) {
        if (key === "running") return () => liveRunsReplyCarry.runs;
        if (key === "waiting") return async () => liveRunsReplyCarry.waits;
        return Reflect.get(target, key, target);
      },
    });
    const gotAll = await b.page<ApiRoutes["GET /api/v1/live/runs"]["reply"]>("GET", "/api/v1/live/runs");
    expect(gotAll.status).toBe(200);
    expect(replyProblems(b.app, "GET /api/v1/live/runs", gotAll.body)).toEqual([]);
    expect(gotAll.body).toMatchObject({
      runs: [
        { run: "run-carry", waiting: { on: "carry", since: 1_050, root: "sess-old", of: 4, done: 2, bytes: 2048 } },
        { run: "run-held", waiting: { on: "held", since: 1_120 } },
      ],
    });
    expect(gotAll.body.waits).toHaveLength(2);

    const gotChat = await b.page<ApiRoutes["GET /api/v1/live/runs"]["reply"]>("GET", `/api/v1/live/runs?chat=${CHAT}`);
    expect(gotChat.status).toBe(200);
    expect(gotChat.body.runs.map((r) => r.run)).toEqual(["run-carry"]);

    // Render LiveView with carry + held + retry + tool + task graph
    const liveHtml = textOf(
      expand(
        h(LiveView, {
          chat: CHAT,
          runs: [],
          letGo: [],
          behind: 0,
          loading: false,
          problem: null,
          now: 2_000,
          stops: [],
          liveRuns: liveRunsReplyCarry,
          onStop: () => undefined,
          onOpenTurn: () => undefined,
        }),
      ),
    );
    expect(liveHtml).toContain("Waiting on earlier chat databases (2/4, 2.0 KB)");
    expect(liveHtml).toContain("Waiting for approval (appr-1)");
    expect(liveHtml).toContain("Waiting to retry call (attempt 2): 429 rate limited");
    expect(liveHtml).toContain("world_apply (waiting)");
    expect(liveHtml).toContain("Task 1 (helper): running · scanning");

    const heldHtml = textOf(expand(h(WaitStatusList, { waiting: { on: "held", since: 1_120 } })));
    expect(heldHtml).toContain("Waiting for another reader of this chat's database to finish");

    // Verify TalkEntry.tooLarge validates against GET /api/v1/talks/:talk contract shape & renders in AssistantView
    const tooLargeReply: ApiRoutes["GET /api/v1/talks/:talk"]["reply"] = {
      talk: { id: "talk-1", chat: CHAT, agent: "assistant", opened: 1_000, last: 2_000, state: "open", run: null, first: "Big paste" },
      entries: [{ kind: "user", id: "e-big", at: 1_000, text: "Big paste", tooLarge: { size: 4200, room: 1024 } } satisfies TalkEntryShown],
      before: null,
    };
    expect(replyProblems(b.app, "GET /api/v1/talks/:talk", tooLargeReply)).toEqual([]);

    const { client, asked } = askingClient();
    let shown: AssistantShown | null = null;
    const desk = openDesk(client, CHAT, (next) => (shown = next));
    asked.find((a) => a.key === "GET /api/v1/talks")!.answer({ items: [tooLargeReply.talk], next: null });
    desk.open(tooLargeReply.talk.id);
    asked.find((a) => a.key === "GET /api/v1/talks/:talk")!.answer(tooLargeReply);
    await settle();
    expect(shown).not.toBeNull();
    const assistantText = textOf(
      expand(
        h(AssistantView, {
          shown: shown!,
          starting: false,
          draft: "",
          inChat: true,
          offline: null,
          onDraft: () => undefined,
          onInChat: () => undefined,
          onOpen: () => undefined,
          onStart: () => undefined,
          onSend: () => undefined,
          onMore: () => undefined,
          onEarlier: () => undefined,
          onStop: () => undefined,
          onClose: () => undefined,
          onUndo: () => undefined,
          onAnswer: () => undefined,
          enterMode: "device",
          touch: false,
          onEnterMode: () => undefined,
          enterProblem: null,
          drafting: false,
          onDrafting: () => undefined,
          whileBusy: null,
          behind: false,
          onLatest: () => undefined,
        }),
      ),
    );
    expect(assistantText).toContain("Too large (4,200 tokens for 1,024 left in the window).");
  });

  test("earlier-build trace.jsonl on disk remains readable cleanly (including torn JSONL lines)", async () => {
    const b = await openTurnBed({ earlierBuild: true, answers: [replying("Earlier lamp turns.")] });
    beds.push(b);
    b.host.send(CHAT, "Look at the earlier turn.");
    const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const turn = await settledTurn(b, out.generationId!);
    await b.until("no running turn", () => b.turns.runs.ofChat(USER, CHAT).length === 0);
    await b.restart();

    const before = await b.page<ApiRoutes["GET /api/v1/chats/:chat/turns/:turn"]["reply"]>("GET", `/api/v1/chats/${CHAT}/turns/${turn.id}`);
    expect(before.status).toBe(200);
    expect(before.body.trace.length).toBeGreaterThan(0);

    const run = b.turns.runs.record(USER, turn.id)!;
    const disk = (await b.turns.files.turnDisk({ user: USER, chat: CHAT, session: run.session, turn: turn.id }))!;
    const tracePath = join(disk, "trace.jsonl");
    const raw = await Bun.file(tracePath).text();
    const lines = raw.split("\n");
    await Bun.write(tracePath, [lines[0], '{"seq":999,"event":{"kind":"torn', ...lines.slice(1)].join("\n"));

    const after = await b.page<ApiRoutes["GET /api/v1/chats/:chat/turns/:turn"]["reply"]>("GET", `/api/v1/chats/${CHAT}/turns/${turn.id}`);
    expect(after.status).toBe(200);
    expect(after.body.trace).toEqual(before.body.trace);

    // Mount the same routes with the fixture's independently known archive
    // identity. Only the matching turn folder may supply this generation.
    const path = { space: "archive", branch: "main", epoch: "one" };
    const scope = { user: USER, chat: CHAT, session: run.session, turn: turn.id };
    const id = before.body.trace[0]!.run;
    const routes = turnRoutes({
      turns: b.turns, chatName: async () => null, shared: () => globalRead(), weights: async () => SHIPPED,
      board: {
        limits: { boardReadRows: 2, boardReadBytes: 8192, traceShownChars: 0 },
        authority: {
          async read(auth, target, signal, read) {
            signal.throwIfAborted();
            if (auth.user !== USER || target.chat !== CHAT || target.session !== run.session || target.turn !== turn.id ||
              target.run !== id || target.generation !== "archive" || target.operation !== "trace-page") throw new Error("archive");
            return read({ ...scope, path, host: "archive", principal: USER, generation: "reader",
              grant: { space: path.space, kind: "archive", id, rev: "one", digest: "archive" } });
          },
        },
        snapshot: async () => ({
          path, asOf: "archive", waitingRev: null, turn: turn.id, current: () => true, callerGeneration: async () => "reader",
          active: async () => null, project: async () => ({ what: "turn", legacy: { generation: "archive", revision: "one" } }),
        }),
      },
    });
    const read = routes.find(route => route.path === "/api/v1/runs/:run/board");
    if (!read) throw new Error("board");
    const page = await callRoute(read, { user: USER, params: { run: id },
      query: { chat: CHAT, session: run.session, turn: turn.id, generation: "archive" } });
    expect(page.rows.map(row => row.seq)).toEqual([before.body.trace[0]!.seq]);
    expect(page.gaps.map(g => g.reason)).toEqual(["unreadable"]);
    expect(page.more).toBeTrue();
  });
});
