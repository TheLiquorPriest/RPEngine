// The state route group (plan §4.4 l.309, §14 l.1551): value history, what stopped applying, and a chat's export,
// plus shared HTTP + Assistant parity, cold/long off-thread reads with placed writes past `statesPerChat`, repeated
// reads, and concurrent `/api/v1/status` responsiveness in the invented in-process rig. Every name is invented.

import { afterEach, describe, expect, test } from "bun:test";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import type { ApiRoutes } from "../../src/shared/api";
import { ENGINE_VERSION } from "../../src/shared/world";
import { STORE_OPS } from "../../src/store/types";
import { stateOps } from "../../src/turn/state-routes";
import { dataOf, TALK_OF_CHAT, talkOffer } from "../assistant/talk";
import { replyProblems } from "../app/call";
import { engine, goTo, hashOf, inventedWorld, play, POV, shown, tick } from "../store/fixtures";
import { CHAT, CONNECTION, openTurnBed, playsWorld, PRESET, replying, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

type Export = ApiRoutes["GET /api/v1/chats/:chat/state/export"]["reply"];
type History = ApiRoutes["GET /api/v1/chats/:chat/state/history"]["reply"];
type NotApplied = ApiRoutes["GET /api/v1/chats/:chat/state/not-applied"]["reply"];
type Journal = ApiRoutes["GET /api/v1/chats/:chat/journal"]["reply"];
type QuestOne = ApiRoutes["GET /api/v1/chats/:chat/quests/:quest"]["reply"];

const guardWarnings = (b: TurnBed): string[] =>
  b.logged
    .map((entry) => entry.message)
    .filter((m) => m.includes("A fold over the bar ran on RPE's thread") || m.includes("A long fold could not run on a worker thread"));

function dataObject(answer: ToolResult | undefined): JsonObject {
  const first = dataOf(answer)[0];
  if (typeof first !== "object" || first === null || Array.isArray(first)) throw new Error("the answer carried no data object");
  return first;
}

/** Invented world with a multi-stage courier track so placed stage writes span > statesPerChat turns. */
function longTrackWorld() {
  const base = inventedWorld();
  const stages: Record<string, { label: string; next: { to: string; when: string }[] }> = {};
  for (let i = 0; i <= 10; i++) {
    stages[`s${i}`] = { label: `Stage ${i}`, next: i < 10 ? [{ to: `s${i + 1}`, when: "false" }] : [] };
  }
  return {
    ...base,
    tracks: {
      ...base.tracks,
      dispatch: { id: "dispatch", kind: "quest" as const, label: "The harbor courier run", owner: POV, start: "s0", visibility: "public" as const, stages },
    },
  };
}

describe("the state routes", () => {
  test("a chat's export gives its head's world, state, revision, engine, seed and clock, and is refused outside the GM gate", async () => {
    const b = await openTurnBed({ answers: [replying("The lamp turns.")] });
    beds.push(b);
    b.host.send(CHAT, "I climb the stairs.");
    const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    await settledTurn(b, out.generationId!);

    const exported = await b.page<Export>("GET", `/api/v1/chats/${CHAT}/state/export`);
    expect(exported.status).toBe(200);
    expect(replyProblems(b.app, "GET /api/v1/chats/:chat/state/export", exported.body)).toEqual([]);
    const store = b.turns.store.user(USER);
    const head = (await store.headState(CHAT)).state.world;
    const row = await store.chat(CHAT);
    expect(exported.body).toMatchObject({ chat: CHAT, revision: head.revision, engine: ENGINE_VERSION, seed: row?.seed, clock: head.clock });
    expect(exported.body.state).toEqual(JSON.parse(JSON.stringify(head)));
    const doc = exported.body.worldDoc;
    expect(typeof doc === "object" && doc !== null && "id" in doc ? doc.id : undefined).toBe(row?.world ?? "blank");
    // A chat RPE does not hold reads as an untouched one, and nothing of it is made; a caller that is not the owner's page reads nothing.
    const untouched = await b.page<Export>("GET", "/api/v1/chats/chat-elsewhere/state/export");
    expect(untouched).toMatchObject({ status: 200, body: { chat: "chat-elsewhere", world: null } });
    expect(await b.turns.store.user(USER).chat("chat-elsewhere")).toBeNull();
    expect((await fetch(`${b.listening.url}/api/v1/chats/${CHAT}/state/export`)).status).toBe(401);
  });

  test("cold and long state history, not-applied, export, quest trails, and Assistant reads offload cleanly past statesPerChat while concurrent /api/v1/status stays responsive", async () => {
    const b = await openTurnBed({
      answers: [],
      global: "store:\n  workerFoldAt: 5\n  statesPerChat: 4\n  snapshotEvery: 1000\n  turnStatesKept: 0\n",
    });
    beds.push(b);
    await playsWorld(b, longTrackWorld());

    const s = b.turns.store.user(USER);
    const turns: string[] = [];
    // Seed 12 turns (> 2x statesPerChat = 4), each with 6+ changes (> workerFoldAt = 5), placed owner writes on `world/tide_mark`,
    // placed job moves on track `dispatch`, and a settled fact on `world/tide_mark`. Space timestamps by 2 ms so each placed owner
    // edit and ended job lands strictly before its target turn.
    for (let i = 0; i < 12; i++) {
      if (i > 0) {
        await b.app.writes.run(async () => {
          await s.addOwnerChanges(CHAT, [
            {
              lane: "engine",
              op: STORE_OPS.value,
              value: { at: "world", key: "tide_mark", value: `owner-placed-${i}` },
              ...(i <= 2 ? { precision: "approximate" as const } : {}),
              by: "player",
              source: "player",
            },
          ]);
          if (i <= 10) await s.endJob(`courier-job-${i}`);
        });
        await Bun.sleep(2);
      }
      await b.app.writes.run(async () => {
        const extra =
          i === 0
            ? [{ lane: "story" as const, op: STORE_OPS.fact, value: { id: "fact-tide-0", about: "world", key: "tide_mark", value: "low at dawn" }, by: "keeper", source: "prose" as const }]
            : i === 2
              ? [{ lane: "engine" as const, op: STORE_OPS.value, value: { at: "world", key: "tide_mark", value: "exact-high" }, precision: "exact" as const, by: "gm", source: "gm" as const }]
              : [];
        const t = await play(s, CHAT, `m-${i}`, `Pier turn ${i}.`, i + 1, [
          ...engine(tick(5), tick(5), tick(5), tick(5), tick(5), goTo(POV, i % 2 === 0 ? "common_room" : "cellar")),
          ...extra,
          // Record the link on the original swipe, then remove it on turn two.
          // Replacing the swipe below leaves the unlink without its predecessor.
          ...(i < 2 ? [{lane:"engine" as const,op:i ? "unlink" : "link",
            value:{type:i ? "unlink" : "link",from:"cloak",rel:"worn_by",to:"bram"}}] : []),
        ]);
        turns.push(t.id);
        if (i < 10) {
          await s.addChanges(t.id, [
            {
              lane: "engine",
              op: "stage",
              value: { type: "stage", track: "dispatch", from: `s${i}`, to: `s${i + 1}`, why: `Leg ${i} done.` },
              job: `courier-job-${i + 1}`,
            },
          ]);
        }
      });
      await Bun.sleep(2);
    }
    // Trailing owner write at head (after turn 12).
    await b.app.writes.run(async () => {
      await s.addOwnerChanges(CHAT, [
        { lane: "engine", op: STORE_OPS.value, value: { at: "world", key: "tide_mark", value: "owner-trailing-head" }, by: "player", source: "player" },
      ]);
    });

    // Build a joined turn to verify 409 joined-turn refusal on `/state/history` and `/journal`.
    const joinedId = await b.app.writes.run(async () => {
      const head = turns.at(-1)!;
      const cont = await s.beginTurn({ chat: CHAT, kind: "continue", on: (await s.turn(head))!.node });
      await s.joinTurn(cont.id, head);
      return cont.id;
    });

    // 1. Cold HTTP `/state/history`, `/state/not-applied`, `/state/export`, and `/quests/dispatch` alongside concurrent `/api/v1/status`!
    b.turns.store.dropCaches();
    b.logged.length = 0;
    const statusChecks: Promise<{ status: number; ms: number }>[] = [];
    const probeStatus = async () => {
      const start = performance.now();
      const res = await fetch(`${b.listening.url}/api/v1/status`);
      return { status: res.status, ms: performance.now() - start };
    };

    const historyPromise = b.page<History>("GET", `/api/v1/chats/${CHAT}/state/history?at=world&part=tide_mark&limit=5`);
    const questPromise = b.page<QuestOne>("GET", `/api/v1/chats/${CHAT}/quests/dispatch`);
    const notAppliedPromise = b.page<NotApplied>("GET", `/api/v1/chats/${CHAT}/state/not-applied`);
    const exportPromise = b.page<Export>("GET", `/api/v1/chats/${CHAT}/state/export`);
    for (let k = 0; k < 4; k++) statusChecks.push(probeStatus());

    const [histPage1, questRes, notAppliedRes, exportRes, statuses] = await Promise.all([
      historyPromise,
      questPromise,
      notAppliedPromise,
      exportPromise,
      Promise.all(statusChecks),
    ]);

    expect(statuses.every((st) => st.status === 200)).toBe(true);
    expect(Math.max(...statuses.map((st) => st.ms))).toBeLessThan(3_000);
    expect(histPage1.status).toBe(200);
    expect(replyProblems(b.app, "GET /api/v1/chats/:chat/state/history", histPage1.body)).toEqual([]);
    expect(histPage1.body.items).toHaveLength(5);
    expect(histPage1.body.items[0]).toMatchObject({ turn: "", n: 13, value: "owner-trailing-head", kind: "value" });
    expect(histPage1.body.next).not.toBeNull();

    // Full HTTP history (newest-first order + fact settlement on the oldest item).
    const httpAll = await b.page<History>("GET", `/api/v1/chats/${CHAT}/state/history?at=world&part=tide_mark`);
    expect(httpAll.status).toBe(200);
    // 1 trailing + 11 placed owner writes + 1 exact write (turn 3) + 1 fact (turn 1) = 14 entries, newest first!
    expect(httpAll.body.items).toHaveLength(14);
    expect(httpAll.body.items.slice(0, 5)).toEqual(histPage1.body.items);
    expect(httpAll.body.next).toBeNull();
    expect(httpAll.body.items[0]!.value).toBe("owner-trailing-head");
    expect(httpAll.body.items.at(-1)).toMatchObject({ turn: turns[0], n: 1, kind: "fact", value: "low at dawn", settledBy: turns[2] });

    // Cursor paging via shared `stateOps.history`: walks all 14 entries across 3 pages on a cold cache.
    b.turns.store.dropCaches();
    const ops = stateOps(b.turns);
    const pagedItems: History["items"] = [];
    let opsCursor: string | undefined;
    for (;;) {
      const page = await ops.history(USER, CHAT, { at: "world", part: "tide_mark", limit: 5, ...(opsCursor === undefined ? {} : { cursor: opsCursor }) });
      pagedItems.push(...page.items);
      if (page.next === null) break;
      opsCursor = page.next;
    }
    expect(pagedItems).toEqual(httpAll.body.items);

    // Querying up to turns[11] omits the trailing head edit.
    const atHeadTurn = await b.page<History>("GET", `/api/v1/chats/${CHAT}/state/history?at=world&part=tide_mark&turn=${turns[11]}`);
    expect(atHeadTurn.status).toBe(200);
    expect(atHeadTurn.body.items).toHaveLength(13);
    expect(atHeadTurn.body.items.some((i) => i.value === "owner-trailing-head")).toBe(false);

    // Errors preserved: 404 unknown turn, 409 joined turn.
    expect((await b.page("GET", `/api/v1/chats/${CHAT}/state/history?at=world&part=tide_mark&turn=turn-missing`)).status).toBe(404);
    expect((await b.page("GET", `/api/v1/chats/${CHAT}/state/history?at=world&part=tide_mark&turn=${joinedId}`)).status).toBe(409);

    // `/state/not-applied`, `/state/export`, `/quests/dispatch`, and `/journal` all answered 200 cleanly.
    expect(notAppliedRes.status).toBe(200);
    expect(replyProblems(b.app, "GET /api/v1/chats/:chat/state/not-applied", notAppliedRes.body)).toEqual([]);
    expect(exportRes.status).toBe(200);
    expect(questRes.status).toBe(200);
    expect(questRes.body.history).toHaveLength(10);
    expect(questRes.body.quest).toMatchObject({ id: "dispatch", open: false, closed: { outcome: "met", why: "Leg 9 done." } });

    const journalRes = await b.page<Journal>("GET", `/api/v1/chats/${CHAT}/journal`);
    expect(journalRes.status).toBe(200);
    expect(journalRes.body.quests.find((q) => q.id === "dispatch")?.stages.filter((st) => st.state === "met")).toHaveLength(10);

    // 2. Repeated reads after cold run return identical answers with 0 guard warnings.
    const histAgain = await b.page<History>("GET", `/api/v1/chats/${CHAT}/state/history?at=world&part=tide_mark`);
    expect(histAgain.status).toBe(200);
    expect(histAgain.body.items).toEqual(httpAll.body.items);

    // 3. Assistant tools (`value_history` including cursor paging, `not_applied_read`, `journal_read`, `quests_list`, `quest_read`) on a cold cache match HTTP with 0 guard warnings!
    const offer = await talkOffer(b, TALK_OF_CHAT);
    b.turns.store.dropCaches();
    const toolPage1 = await offer.call("value_history", { ref: "world", part: "tide_mark", limit: 5, at: "/items" });
    expect(toolPage1?.error).toBeUndefined();
    expect(dataObject(toolPage1).value).toEqual(histPage1.body.items as unknown as JsonValue);
    const toolNext = await offer.call("value_history", { ref: "world", part: "tide_mark", limit: 5, at: "/next" });
    const cursor = dataObject(toolNext).value;
    expect(cursor).toBe(histPage1.body.items.at(-1)!.id);
    const toolPage2 = await offer.call("value_history", { ref: "world", part: "tide_mark", limit: 5, cursor: cursor!, at: "/items" });
    expect(toolPage2?.error).toBeUndefined();
    expect(dataObject(toolPage2).value).toEqual(httpAll.body.items.slice(5, 10) as unknown as JsonValue);

    b.turns.store.dropCaches();
    const toolNotApplied = await offer.call("not_applied_read", {});
    expect(toolNotApplied?.error).toBeUndefined();

    b.turns.store.dropCaches();
    const toolQuest = await offer.call("quest_read", { quest: "dispatch", at: "/quest/closed/why" });
    expect(toolQuest?.error).toBeUndefined();
    expect(dataObject(toolQuest).value).toBe("Leg 9 done.");

    b.turns.store.dropCaches();
    const toolJournal = await offer.call("journal_read", { at: "/open" });
    expect(toolJournal?.error).toBeUndefined();

    b.turns.store.dropCaches();
    const toolQuestsList = await offer.call("quests_list", { limit: 5 });
    expect(toolQuestsList?.error).toBeUndefined();

    // Assert 0 guard warnings across ALL cold/long HTTP + Assistant history/not-applied/export/quest reads!
    expect(guardWarnings(b)).toEqual([]);

    // 4. Verify `/state/not-applied` surfaces rebased non-applied changes accurately after a swipe flip!
    const alt0 = await b.app.writes.run(() => s.beginTurn({chat:CHAT,kind:"swipe",target:"m-0",on:null}));
    await b.app.writes.run(() => s.addChanges(alt0.id,engine(tick(5),tick(5),tick(5),tick(5),tick(5),tick(5))));
    await b.app.writes.run(() => s.tieTurn(alt0.id,{message:"m-0",hash:hashOf("Swiped pier turn 0."),date:100}));
    expect(alt0.id).not.toBe(turns[0]);
    await b.app.writes.run(async () => {
      const msgs = shown(
        ["m-0", "Swiped pier turn 0.", 100],
        ...Array.from({ length: 11 }, (_, idx): [string, string, number] => [`m-${idx + 1}`, `Pier turn ${idx + 1}.`, idx + 2]),
      );
      await s.sync(CHAT, msgs);
    });
    b.turns.store.dropCaches();
    b.logged.length = 0;
    const afterSwipe = await b.page<NotApplied>("GET", `/api/v1/chats/${CHAT}/state/not-applied`);
    expect(afterSwipe.status).toBe(200);
    expect(afterSwipe.body.reply).not.toBeNull();
    expect(afterSwipe.body.items.some((item) => item.turn === turns[1] && item.op === "unlink")).toBe(true);
    // Assistant `not_applied_read` on a cold cache matches HTTP `/state/not-applied`!
    b.turns.store.dropCaches();
    const toolNotAppliedAfter = await offer.call("not_applied_read", { at: "/items" });
    expect(toolNotAppliedAfter?.error).toBeUndefined();
    expect(dataObject(toolNotAppliedAfter).value).toEqual(afterSwipe.body.items as unknown as JsonValue);

    expect(guardWarnings(b)).toEqual([]);
  }, 30_000);
});
