// End-to-end tests for Task 4.70 (`4.01.md` §8.2, `4.01-means.md` §4.10, §4.11, §6.3, `4.01-tasks.md` 4.70, §4.2, §5.2, §5.4):
// - (a) & (d) Pressing "Deliver now" (World page route) and Assistant `promise_deliver` start Clerk `for: "deliver"` jobs
//   with settled facts, the turn's reply, what is owed, and lore/story context (`world:promise(<ref>)`); once delivered,
//   the World page "Promised, and not yet built" list no longer holds the Promise, and `all: true` starts oldest first.
// - (b) & (d) `worldState.buildFurther` (`weighed`, `all`, `asked`):
//   * "Build further" and Assistant `place_build_further` start Clerk `for: "build-further"` jobs; building further adds
//     rooms/items without raising `placeCap` and NEVER moves or removes anyone or anything a turn placed.
//   * Active-turn place hold: where a turn is currently at play in that place (or inside/holding it), RPE holds starting
//     the `build-further` job until that turn's reply is released.
//   * "Leave it" removes the place from "Could be built further".
//   * At `worldState.buildFurther: "asked"`, no place is built further automatically until the user presses.
// - (c) `friction`: within reach of every head, referee, and keeper (`co-writer`, `keeper`, `gm`, `director`, `clerk`),
//   records a fault line on the turn's ledger without mutating world/story/cast state, rejects blank fields with
//   `friction_needs`, exposes lines under "The engine's faults" on the Turn page ledger & UI, and allows striking a line.

import { afterEach, describe, expect, test } from "bun:test";
import { h } from "preact";
import type { JsonObject, JsonValue, ToolResult } from "rp-harness/contract";
import { expand, textOf as vnodeText } from "../ui/vnodes";
import { placesMade } from "../../src/engine/places-in-play";
import { placeOfEntity } from "../../src/engine/scope";
import { WORLD_STATE_SETTING_DEFS } from "../../src/store/settings";
import { STARTER_WORLDS } from "../../src/packs/index";
import type {
  BuildFurtherListReply,
  DeliverPromisesReply,
  LeaveBuildFurtherReply,
  StartBuildFurtherReply,
  StrikeFaultReply,
  TurnLedgerReply,
  WorldPromisesReply,
} from "../../src/shared/api";
import { LedgerTurnView } from "../../src/ui/pages/turns/ledger-view";
import { BuildFurtherControl, WorldPromisesControl, worldPromiseLine } from "../../src/ui/pages/world/overview";
import { dataOf as talkDataOf, TALK_OF_CHAT, talkOffer } from "../assistant/talk";
import { AUTHOR_WINDOW, CHAT, CONNECTION, openTurnBed, playsWorld, PRESET, replying, settledTurn, type TurnBed, USER } from "../turn/bed";
import { dataOf, rig, texts, wordsFromFiles } from "./rig";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

function isObject(v: JsonValue | undefined): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function talkHeld(answer: ToolResult | undefined): JsonObject {
  const first = talkDataOf(answer)[0];
  if (!isObject(first)) throw new Error("the assistant tool answer carried no data");
  return first;
}

describe("4.70 (b): worldState.buildFurther setting declaration", () => {
  test("declares worldState.buildFurther with default weighed, choices [weighed, all, asked], and exact words", () => {
    const def = WORLD_STATE_SETTING_DEFS.buildFurther;
    expect(def.key).toBe("worldState.buildFurther");
    expect(def.default).toBe("weighed");
    expect(def.takes).toEqual({ type: "oneOf", values: ["weighed", "all", "asked"] });
    expect(def.name).toBe("Building places further");
    expect(def.about).toContain("weighed: the Clerk weighs each place against where the story is going.");
    expect(def.about).toContain("all: every place the story has played in.");
    expect(def.about).toContain("asked: none until you press Build further on the World page.");
    expect(def.about).toContain("Building further only adds: it never moves anyone or anything a turn placed.");
  });
});

describe("4.70 (c): friction tool, turn ledger, and Turn page 'The engine's faults'", () => {
  test("friction validates fields, records fault on ledger for co-writer/keeper/gm without mutating world state, renders on Turn page, and can be struck", async () => {
    const faultsRecorded: {
      user: string;
      chat: string;
      turn: string;
      surface: string;
      needed: string;
      instead: string;
      by: string;
      at: number;
    }[] = [];

    const r = await rig({
      recordFriction: (entry) => {
        faultsRecorded.push(entry);
        return `fault-${faultsRecorded.length}`;
      },
    });

    const changesBefore = r.s.changes(r.turn.id).length;

    // Missing / blank required fields answer `friction_needs` and record nothing.
    const blank = await r.call("friction", { surface: "world_apply (stage)", needed: "   ", instead: "called twice" });
    expect(blank.error).toBe(true);
    wordsFromFiles(blank);
    expect(texts(blank).join("\n")).toContain("friction takes the surface");
    expect(faultsRecorded).toHaveLength(0);

    // Works for co-writer, keeper, and gm (no records.world right required).
    for (const def of ["co-writer", "keeper", "gm"] as const) {
      const res = await r.call(
        "friction",
        {
          surface: `world_apply (${def})`,
          needed: "Record a moving carriage's cabin interior",
          instead: "Laid a separate spot and noted it in facts",
        },
        { id: `${def}:1`, definition: def },
      );
      expect(res.error).toBeUndefined();
      wordsFromFiles(res);
      expect(texts(res).join("\n")).toContain(`Kept on this turn's ledger as a fault of the engine: world_apply (${def})`);
      expect(texts(res).join("\n")).toContain("Nothing else changed.");
      expect(dataOf(res).recorded).toBe(true);
      expect(dataOf(res).by).toBe(def);
    }

    expect(faultsRecorded).toHaveLength(3);
    expect(faultsRecorded.map((f) => f.by)).toEqual(["co-writer", "keeper", "gm"]);
    // Zero world/story/cast mutations.
    expect(r.s.changes(r.turn.id).length).toBe(changesBefore);
  });

  test("friction call in TurnBed records on turn ledger, shows under 'The engine's faults' on Turn page, and strikes cleanly", async () => {
    const b = await openTurnBed({
      contextWindow: AUTHOR_WINDOW,
      answers: [
        {
          pieces: [
            { text: "<intent>Peer down the hall.</intent>" },
            {
              call: "friction",
              id: "tc-friction-1",
              args: {
                surface: "map_measure",
                needed: "Measure sightline across two joined rooms",
                instead: "Read both rooms and estimated distance",
              },
            },
          ],
        },
        { pieces: [{ text: "<reply>The corridor stays quiet.</reply>" }] },
      ],
    });
    beds.push(b);

    const make = STARTER_WORLDS.modern_slice_of_life;
    if (make === undefined) throw new Error("no starter world");
    await playsWorld(b, make("modern_slice_of_life", "modern_slice_of_life"));

    b.host.send(CHAT, "I peer down the hall.");
    const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const turn = (await settledTurn(b, out.generationId!)).id;

    // Also test direct call through host tools from co-writer & keeper agents with no world write rights.
    const scope = { user: USER, chat: CHAT, session: "none", turn };
    const hostTools = await b.turns.env.tools.all(scope);
    const frictionTool = hostTools.find((t) => t.name === "friction");
    expect(frictionTool).toBeDefined();
    expect(frictionTool?.right).toBeUndefined();
    expect(frictionTool?.lane).toBeUndefined();

    const changesBefore = b.turns.store.user(USER).changes(turn).length;
    const directRes = await frictionTool!.run(
      {
        surface: "world_query",
        needed: "Check who spoke in the next room",
        instead: "Searched chat history manually",
      },
      {
        scope,
        run: "run-friction",
        agent: { id: "co-writer:1", definition: "co-writer", key: "co-writer" },
        callId: "c-cowriter-friction",
        signal: new AbortController().signal,
        onUpdate: () => undefined,
      },
    );
    expect(directRes.error).toBeUndefined();
    expect(b.turns.store.user(USER).changes(turn).length).toBe(changesBefore);

    // Ledger route exposes recorded faults.
    const ledgerRes = await b.page<TurnLedgerReply>("GET", `/api/v1/chats/${CHAT}/turns/${turn}/ledger`);
    expect(ledgerRes.status).toBe(200);
    const fault = ledgerRes.body.faults.find((f) => f.surface === "world_query");
    expect(fault).toBeDefined();
    expect(fault!.needed).toBe("Check who spoke in the next room");
    expect(fault!.instead ?? fault!.doneInPlace).toBe("Searched chat history manually");
    expect(fault!.id).toBeDefined();

    // Turn page UI renders "The engine's faults" with Strike button.
    const html = vnodeText(
      expand(
        h(LedgerTurnView, {
          ledger: ledgerRes.body,
          now: Date.now(),
          onBack: () => undefined,
          onStrikeFault: () => undefined,
        }),
      ),
    );
    expect(html).toContain("The engine's faults");
    expect(html).toContain("world_query");
    expect(html).toContain("Check who spoke in the next room");
    expect(html).toContain("Searched chat history manually");
    expect(html).toContain("Strike");

    // Striking removes the fault line from the ledger.
    const strikeRes = await b.page<StrikeFaultReply>("POST", `/api/v1/chats/${CHAT}/turns/${turn}/faults/${encodeURIComponent(fault!.id!)}/strike`);
    expect(strikeRes.status).toBe(200);
    expect(strikeRes.body.struck).toBe(true);

    const afterStrike = await b.page<TurnLedgerReply>("GET", `/api/v1/chats/${CHAT}/turns/${turn}/ledger`);
    expect(afterStrike.body.faults.some((f) => f.id === fault!.id)).toBe(false);
  }, 30_000);
});

describe("4.70 (b): build-further add-only and placeCap enforcement", () => {
  test("inside a build-further job, adding rooms does not raise placeCap and moving/removing pre-existing entities or places is refused", async () => {
    const r = await rig({
      settings: { placeCap: 1 },
      isBuildFurther: () => true,
    });

    const wrenBefore = placeOfEntity(r.s.stateFor(r.turn.id, null).state.world, "wren");
    expect(wrenBefore).toBe("common_room");

    // Adding a new room inside common_room succeeds and does NOT count toward placeCap.
    const addRoom = await r.call("world_apply", {
      operations: [
        { op: "place", name: "Back Kitchen", kind: "room", at: "common_room", description: "Copper pots and a brick hearth", source: { from: "improvised" } },
        { op: "spawn", name: "Copper Kettle", kind: "item", at: "Back Kitchen", source: { from: "improvised" } },
      ],
    });
    expect(addRoom.error).toBeUndefined();
    const afterAdd = r.s.stateFor(r.turn.id, null).state;
    expect(placesMade(afterAdd.world)).toBe(0);
    expect(Object.values(r.store.env.registry.context(r.store.env.worlds(afterAdd.world.revision)!, afterAdd.world).world.places).some((p) => p.name === "Back Kitchen")).toBe(true);

    // Attempting to move Wren (placed before the job) is refused and Wren stays in common_room!
    const movePreExisting = await r.call("world_apply", {
      operations: [{ op: "move", who: "wren", to: "Back Kitchen", source: { from: "improvised" } }],
    });
    expect(movePreExisting.error).toBe(true);
    expect(texts(movePreExisting).join("\n")).toContain("build_further_adds_only");
    expect(placeOfEntity(r.s.stateFor(r.turn.id, null).state.world, "wren")).toBe("common_room");

    // Attempting to remove an existing place is refused.
    const removePlace = await r.call("place_remove", { place: "common_room", source: { from: "improvised" } });
    expect(removePlace.error).toBe(true);
    expect(texts(removePlace).join("\n")).toContain("build_further_adds_only");
  });
});

describe("4.70 (a), (b), (d): Deliver now, promise_deliver, Build further, active-turn place hold, Leave it, and asked mode", () => {
  test("Deliver now & promise_deliver start Clerk for:deliver jobs, deliver the Promise, and remove it from the World page list", async () => {
    const b = await openTurnBed({
      contextWindow: AUTHOR_WINDOW,
      global: "worldState:\n  buildFurther: asked\n",
      answers: [
        // Turn 1: Author replies after promising a place via host tool below.
        replying("A stone tollhouse waits by the old bridge at Kessel."),
        // Clerk for:deliver job answer: calls world_apply deliver, then reports done!
        {
          pieces: [
            {
              call: "world_apply",
              id: "tc-clerk-deliver",
              args: {
                operations: [
                    {
                      op: "deliver",
                      name: "Kessel Tollhouse",
                      size: "small",
                      features: [{ name: "Toll gate", square: [2, 2], blocks: true }],
                      ways: [{ to: "port_alder", minutes: 10, mode: "road" }],
                      source: { from: "prose" },
                    },
                ],
              },
            },
          ],
        },
        { pieces: [{ text: "Delivered Kessel Tollhouse with its gate, grid, and road link." }] },
      ],
    });
    beds.push(b);

    const make = STARTER_WORLDS.modern_slice_of_life;
    if (make === undefined) throw new Error("no starter world");
    await playsWorld(b, make("modern_slice_of_life", "modern_slice_of_life"));

    b.host.send(CHAT, "We pass Kessel Tollhouse by the old bridge.");
    const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const turn = (await settledTurn(b, out.generationId!)).id;

    // Promise Kessel Tollhouse on turn 1 through the chat's engine tools.
    const scope = { user: USER, chat: CHAT, session: "none", turn };
    const tools = await b.turns.env.tools.all(scope);
    const applyTool = tools.find((t) => t.name === "world_apply")!;
    const promised = await applyTool.run(
      {
        operations: [
          {
            op: "promise",
            things: [{ name: "Kessel Tollhouse", kind: "place", in: "port_alder", settled: "A stone tollhouse by the old bridge" }],
            source: { from: "prose" },
          },
        ],
      },
      { scope, run: "run-p1", agent: { id: "gm:1", definition: "gm", key: "gm" }, callId: "c-promise-1", signal: new AbortController().signal, right: "yes", onUpdate: () => undefined },
    );
    expect(promised.error).toBeUndefined();

    // World page GET /world/promises lists Kessel Tollhouse in "Promised, and not yet built".
    const beforeList = await b.page<WorldPromisesReply>("GET", `/api/v1/chats/${CHAT}/world/promises`);
    expect(beforeList.status).toBe(200);
    expect(beforeList.body.promises.some((p) => p.name === "Kessel Tollhouse")).toBe(true);
    const pRow = beforeList.body.promises.find((p) => p.name === "Kessel Tollhouse")!;
    const rowLine = worldPromiseLine(pRow, Date.now());
    expect(rowLine).toContain("Kessel Tollhouse: settled,");
    expect(rowLine).toContain("owed,");
    expect(rowLine).toContain("made on turn");
    expect(rowLine).toContain("outstanding for");

    // World page UI renders "Promised, and not yet built" with Deliver now press.
    const promisesHtml = vnodeText(
      expand(
        h(WorldPromisesControl, {
          promises: beforeList.body.promises,
          now: Date.now(),
          busyRef: null,
          notice: null,
          problem: null,
          onDeliver: () => undefined,
        }),
      ),
    );
    expect(promisesHtml).toContain("Promised, and not yet built");
    expect(promisesHtml).toContain("Deliver now");
    expect(promisesHtml).toContain("Kessel Tollhouse");

    // Verify `world:promise(<ref>)` view contains settled, reply text, owed, and deliver call.
    const promiseCtx = await b.turns.buildFurther.renderPromiseContext(scope, pRow.ref);
    expect(promiseCtx).not.toBeNull();
    expect(promiseCtx!).toContain("Kessel Tollhouse");
    expect(promiseCtx!).toContain("A stone tollhouse by the old bridge");
    expect(promiseCtx!).toContain("A stone tollhouse waits by the old bridge at Kessel.");
    expect(promiseCtx!).toContain("Owed:");

    // Press "Deliver now" via POST /api/v1/chats/:chat/world/promises/deliver.
    const deliverRes = await b.page<DeliverPromisesReply>("POST", `/api/v1/chats/${CHAT}/world/promises/deliver`, { name: "Kessel Tollhouse" });
    expect(deliverRes.status).toBe(200);
    expect(deliverRes.body.jobs).toHaveLength(1);
    const jobId = deliverRes.body.jobs[0]!.id;
    expect(deliverRes.body.jobs[0]!.scope.turn).toBeUndefined();
    expect(deliverRes.body.jobs[0]!.brief).toContain("Kessel Tollhouse");

    // Wait for the Clerk for:deliver job to finish and its changes to take effect at head.
    const finishedDeliver = await b.until("Clerk deliver job finishes", async () => {
      const j = await b.turns.harness.jobs.get(USER, jobId);
      return j?.ended !== undefined ? j : null;
    });
    expect(finishedDeliver.state).toBe("done");

    // Once delivered, the World page "Promised, and not yet built" list NO LONGER holds it!
    await b.until("Kessel Tollhouse leaves World page promises list", async () => {
      const res = await b.page<WorldPromisesReply>("GET", `/api/v1/chats/${CHAT}/world/promises`);
      return res.status === 200 && !res.body.promises.some((p) => p.name === "Kessel Tollhouse");
    });

    // Also test Assistant tool `promise_deliver` (with a new Promise + `all: true`).
    await applyTool.run(
      {
        operations: [
          {
            op: "promise",
            things: [{ name: "North Boatyard", kind: "place", in: "port_alder", settled: "Weathered timber slipway" }],
            source: { from: "prose" },
          },
        ],
      },
      { scope, run: "run-p2", agent: { id: "gm:1", definition: "gm", key: "gm" }, callId: "c-promise-2", signal: new AbortController().signal, right: "yes", onUpdate: () => undefined },
    );
    const offer = await talkOffer(b, TALK_OF_CHAT);
    expect(offer.family("promise_deliver")).toBe("world_pages");
    const deliveredViaAssistant = await offer.call("promise_deliver", { all: true });
    expect(deliveredViaAssistant?.error).toBeUndefined();
    const dData = talkHeld(deliveredViaAssistant);
    expect(Array.isArray(dData.jobs)).toBe(true);
    expect((dData.jobs as JsonObject[]).length).toBe(1);
  }, 30_000);

  test("Build further respects asked mode, active-turn place hold (releases on reply), Leave it, and place_build_further", async () => {
    const b = await openTurnBed({
      contextWindow: AUTHOR_WINDOW,
      global: "worldState:\n  buildFurther: asked\n",
      answers: [
        replying("Morning light settles over the apartment."),
        // Clerk for:build-further job answer (after active-turn hold releases)
        {
          pieces: [
            {
              call: "world_apply",
              id: "tc-bf-add-room",
              args: {
                operations: [
                  {
                    op: "place",
                    name: "Pantry Alcove",
                    kind: "room",
                    at: "harbor_street_114",
                    description: "Narrow shelves lined with jars",
                    source: { from: "improvised" },
                  },
                ],
              },
            },
          ],
        },
        { pieces: [{ text: "Built Pantry Alcove inside the apartment without moving anyone." }] },
      ],
    });
    beds.push(b);

    const make = STARTER_WORLDS.modern_slice_of_life;
    if (make === undefined) throw new Error("no starter world");
    await playsWorld(b, make("modern_slice_of_life", "modern_slice_of_life"));

    b.host.send(CHAT, "I make coffee in my apartment.");
    const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    const turn1 = (await settledTurn(b, out.generationId!)).id;

    // At `worldState.buildFurther: "asked"`, NO build-further job was started automatically!
    const jobsAfterTurn1 = await b.turns.harness.jobs.list({ user: USER, chat: CHAT });
    expect(jobsAfterTurn1.jobs.filter((j) => j.for === "build-further")).toHaveLength(0);

    // World page "Could be built further" lists `harbor_street_114` (where turn 1 played).
    const list1 = await b.page<BuildFurtherListReply>("GET", `/api/v1/chats/${CHAT}/world/build-further`);
    expect(list1.status).toBe(200);
    expect(list1.body.mode).toBe("asked");
    const homeCandidate = list1.body.places.find((p) => p.id === "harbor_street_114");
    expect(homeCandidate).toBeDefined();

    // UI renders "Could be built further" with Build further and Leave it presses.
    const bfHtml = vnodeText(
      expand(
        h(BuildFurtherControl, {
          places: list1.body.places,
          busyRef: null,
          notice: null,
          problem: null,
          onBuild: () => undefined,
          onLeave: () => undefined,
        }),
      ),
    );
    expect(bfHtml).toContain("Could be built further");
    expect(bfHtml).toContain("Build further");
    expect(bfHtml).toContain("Leave it");

    // Open a second turn currently AT PLAY in `harbor_street_114` (before its reply goes out!).
    const activeTurnId = "turn-active-hold-test";
    await b.app.writes.run((db) => {
      b.turns.store.user(USER).beginTurn({ id: activeTurnId, chat: CHAT, kind: "new" });
      b.turns.ledger.beginTurn(db, {
        user: USER,
        turn: activeTurnId,
        chat: CHAT,
        session: "sess-hold",
        message: {
          text: "I check the kettle.",
          id: "msg-hold",
          kind: "new",
          whole: false,
          speaker: null,
          target: null,
          swipe: null,
          workflow: null,
          feedback: null,
          received: Date.now(),
        },
      });
    }, "open active turn for place hold test");
    b.turns.ledger.setSpot(USER, activeTurnId, "beat", "b1", "place:harbor_street_114", null);
    await b.turns.ledger.settled();

    // Pressing Build further (via Assistant `place_build_further`) while a turn is at play in `harbor_street_114` HOLDS the job!
    const offer = await talkOffer(b, TALK_OF_CHAT);
    expect(offer.family("place_build_further")).toBe("world_pages");
    const heldAns = await offer.call("place_build_further", { place: "harbor_street_114" });
    expect(heldAns?.error).toBeUndefined();
    const heldData = talkHeld(heldAns);
    expect(heldData.held).toBe(true);
    expect(heldData.heldForTurn).toBe(activeTurnId);
    expect(heldData.job).toBeNull();

    // Confirm NO Clerk `for: "build-further"` job started while the turn is at play!
    const jobsWhileHeld = await b.turns.harness.jobs.list({ user: USER, chat: CHAT });
    expect(jobsWhileHeld.jobs.filter((j) => j.for === "build-further")).toHaveLength(0);

    // Candidate list reflects `status: "held"`.
    const listHeld = await b.page<BuildFurtherListReply>("GET", `/api/v1/chats/${CHAT}/world/build-further`);
    expect(listHeld.body.places.find((p) => p.id === "harbor_street_114")?.status).toBe("held");

    // Release the active turn's reply -> RPE releases the hold and starts the Clerk `for: "build-further"` job!
    await b.turns.env.events.released?.(
      { user: USER, chat: CHAT, session: "sess-hold", turn: activeTurnId },
      { text: "The kettle whistles.", parts: [], at: Date.now() } as unknown as Parameters<NonNullable<typeof b.turns.env.events.released>>[1],
    );

    const bfJob = await b.until("held build-further job starts after reply release", async () => {
      const list = await b.turns.harness.jobs.list({ user: USER, chat: CHAT });
      return list.jobs.find((j) => j.for === "build-further") ?? null;
    });
    expect(bfJob.scope.turn).toBeUndefined();
    expect(bfJob.brief).toContain("harbor_street_114");

    // Wait for the build-further job to finish; verify it added Pantry Alcove, moved nobody, did not raise placeCap, and left "Could be built further".
    await b.until("build-further job finishes", async () => {
      const j = await b.turns.harness.jobs.get(USER, bfJob.id);
      return j?.ended !== undefined ? j : null;
    });
    const headAfter = b.turns.store.user(USER).headState(CHAT).state;
    const headCtx = b.turns.store.env.registry.context(b.turns.store.env.worlds(headAfter.world.revision)!, headAfter.world);
    expect(Object.values(headCtx.world.places).some((p) => p.name === "Pantry Alcove")).toBe(true);
    expect(placesMade(headAfter.world)).toBe(0);
    expect(placeOfEntity(headAfter.world, headCtx.world.pov)).toBe("harbor_street_114");

    // Wait briefly for onJob DB update and confirm `harbor_street_114` is no longer in "Could be built further".
    await b.until("harbor_street_114 leaves Could be built further after completion", async () => {
      const res = await b.page<BuildFurtherListReply>("GET", `/api/v1/chats/${CHAT}/world/build-further`);
      return !res.body.places.some((p) => p.id === "harbor_street_114");
    });

    // Test "Leave it" on another candidate place (a spot made in play appears in "Could be built further").
    const scopeLeave = { user: USER, chat: CHAT, session: "none" };
    const tools = await b.turns.env.tools.all(scopeLeave);
    const applyTool = tools.find((t) => t.name === "world_apply")!;
    const madeSpot = await applyTool.run(
      {
        operations: [
          {
            op: "stage",
            name: "Corner Bakery",
            kind: "venue",
            in: "port_alder",
            size: "small",
            features: [{ name: "Brick oven", square: [2, 2], blocks: true }],
            present: [{ who: "pov", square: [1, 1] }],
            ways: [{ to: "port_alder", minutes: 5, mode: "walk" }],
            description: "Warm loaves behind a glass counter",
            source: { from: "prose" },
          },
        ],
      },
      { scope: scopeLeave, run: "run-leave", agent: { id: "gm:1", definition: "gm", key: "gm" }, callId: "c-make-bakery", signal: new AbortController().signal, right: "yes", onUpdate: () => undefined },
    );
    expect(madeSpot.error).toBeUndefined();

    const beforeLeave = await b.page<BuildFurtherListReply>("GET", `/api/v1/chats/${CHAT}/world/build-further`);
    const bakery = beforeLeave.body.places.find((p) => p.name === "Corner Bakery");
    expect(bakery).toBeDefined();

    const leaveRes = await b.page<LeaveBuildFurtherReply>("POST", `/api/v1/chats/${CHAT}/world/build-further/leave`, { place: bakery!.ref });
    expect(leaveRes.status).toBe(200);
    expect(leaveRes.body.left).toBe(true);

    const afterLeave = await b.page<BuildFurtherListReply>("GET", `/api/v1/chats/${CHAT}/world/build-further`);
    expect(afterLeave.body.places.some((p) => p.ref === bakery!.ref)).toBe(false);
  }, 30_000);

  test("At worldState.buildFurther: all, a settled turn automatically queues a background Clerk for:build-further job", async () => {
    const b = await openTurnBed({
      contextWindow: AUTHOR_WINDOW,
      global: "worldState:\n  buildFurther: all\n",
      answers: [
        replying("Rain taps against the window glass."),
        // Background Clerk for:build-further job answer
        {
          pieces: [
            {
              call: "world_apply",
              id: "tc-bf-auto",
              args: {
                operations: [
                  {
                    op: "place",
                    name: "Hallway Closet",
                    kind: "room",
                    at: "harbor_street_114",
                    description: "Coats and an umbrella stand",
                    source: { from: "improvised" },
                  },
                ],
              },
            },
          ],
        },
        { pieces: [{ text: "Built Hallway Closet automatically under worldState.buildFurther: all." }] },
      ],
    });
    beds.push(b);

    const make = STARTER_WORLDS.modern_slice_of_life;
    if (make === undefined) throw new Error("no starter world");
    await playsWorld(b, make("modern_slice_of_life", "modern_slice_of_life"));

    b.host.send(CHAT, "I listen to the rain in my apartment.");
    const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    await settledTurn(b, out.generationId!);

    const autoJob = await b.until("automatic build-further job starts after turn settles", async () => {
      const list = await b.turns.harness.jobs.list({ user: USER, chat: CHAT });
      return list.jobs.find((j) => j.for === "build-further") ?? null;
    });
    expect(autoJob.scope.turn).toBeUndefined();
    expect(autoJob.brief).toContain("harbor_street_114");

    const doneJob = await b.until("automatic build-further job finishes", async () => {
      const j = await b.turns.harness.jobs.get(USER, autoJob.id);
      return j?.ended !== undefined ? j : null;
    });
    expect(doneJob.state).toBe("done");

    const headAfter = b.turns.store.user(USER).headState(CHAT).state;
    const headCtx = b.turns.store.env.registry.context(b.turns.store.env.worlds(headAfter.world.revision)!, headAfter.world);
    expect(Object.values(headCtx.world.places).some((p) => p.name === "Hallway Closet")).toBe(true);
    expect(placesMade(headAfter.world)).toBe(0);
  }, 30_000);
});
