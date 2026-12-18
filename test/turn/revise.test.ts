// A revision of a past turn (plan 3.2.2 build 4 §2.1.10, task 4.7), played through the stand-in Lumiverse on the scripted model: the
// Author runs on a copy of the turn, handed the workflow `revise` by its situation, the turn's kept prompt and his words with the turn as
// it was; nothing goes to Lumiverse while it runs; its reply is added as a new swipe of the reply it revises, and the turns after it
// stand applied again on it. A swipe Lumiverse refuses is kept to paste with the refusal whole, and tried again; an applied revision is
// undone by flipping the swipe back, which a discard says; a failed one's attempt is dropped. Through all of it the revised attempt and
// the message's earlier swipe stand as they were. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { AgentRef, ToolCtx } from "../../src/shared/host-contracts";
import type { Answer } from "./bed";
import { loadGuidance } from "../../src/app/guidance";
import { reviseTools, type RevisionShown } from "../../src/turn/revise";
import { endRevision, revisionFor, revisionOf } from "../../src/turn/revisions";
import { textHash } from "../../src/adapter/lumiverse/wire";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, type TurnBedOptions, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

/** A model call that fails at once: a revision's run made to end with no reply, in one call. */
const DOWN: Answer = { error: "The provider is down." };

/**
 * A bed whose failed model calls are not tried again: a revision made to fail here fails its one call (`DOWN`), and RPH's retries of
 * it, with their waits, would spend the test's limit on a machine under load.
 */
async function bed(options: TurnBedOptions): Promise<TurnBed> {
  const b = await openTurnBed({ global: "calls:\n  retries: 0\n", ...options });
  beds.push(b);
  return b;
}

async function play(b: TurnBed, said: string): Promise<string> {
  b.host.send(CHAT, said);
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  return out.generationId!;
}

/** The revision as the route reads it, once its run and its landing are over. */
async function ended(b: TurnBed, id: string): Promise<RevisionShown> {
  let first = true;
  return await b.until(`the revision ${id} to end`, async () => {
    // Read the route at once, then only when the chat can be settled. Check again after the request.
    if (!first && b.turns.runs.ofChat(USER, CHAT).length > 0) return null;
    first = false;
    const read = await b.page<RevisionShown>("GET", `/api/v1/chats/${CHAT}/revisions/${id}`);
    return read.status === 200 && read.body.status !== "running" && b.turns.runs.ofChat(USER, CHAT).length === 0 ? read.body : null;
  });
}

/** A message's swipes as Lumiverse holds them, and the one it shows. */
function swipesOf(b: TurnBed, message: string): { swipes: string[]; shown: number } {
  const row = b.db.rows("SELECT swipes, swipe_id FROM messages WHERE id = ?", message)[0]!;
  return { swipes: JSON.parse(String(row.swipes)) as string[], shown: Number(row.swipe_id) };
}

/** What the store holds of a turn: its row and its changes, as they are compared before and after. */
function held(b: TurnBed, turn: string) {
  const store = b.turns.store.user(USER);
  return { row: store.turn(turn), changes: store.changes(turn) };
}

test("a swipe Lumiverse refuses keeps the text to paste with the refusal whole, and is added when tried again; a revision that released nothing fails, its attempt open until it is discarded; nothing of the revised attempt or the message's swipes is changed", async () => {
  const b = await bed({
    answers: [
      replying("The lamp turns."),
      // The first revision's run.
      replying("The lamp gutters.", "The lamp gutters."),
      // The second's: its provider fails, and it ends with no reply.
      DOWN,
    ],
  });
  const turn = await settledTurn(b, await play(b, "I climb the stairs."));
  const before = held(b, turn.id);
  b.server.refuseSwipes = "a content processor would not take it";

  const begun = await b.turns.lane.revise(USER, CHAT, { turn: turn.id, asked: "Let the lamp gutter." });
  if ("refused" in begun) throw new Error(begun.refused);
  const refused = await ended(b, begun.revision);
  expect(refused).toMatchObject({ status: "paste", text: "The lamp gutters.", swipe: null, error: expect.stringContaining("a content processor would not take it") });
  // Lumiverse's message is as it was; the attempt is tied by its text alone, off the path, and the revised turn stays on it.
  expect(swipesOf(b, turn.message!)).toEqual({ swipes: ["The lamp turns."], shown: 0 });
  const store = b.turns.store.user(USER);
  expect(store.line(CHAT).map((l) => l.turn)).toContain(turn.id);
  expect(store.turn(refused.turn)).toMatchObject({ message: turn.message, date: null });
  expect(held(b, turn.id)).toEqual(before);

  // Tried again once Lumiverse takes it: added as a new swipe, shown, the earlier one kept.
  b.server.refuseSwipes = null;
  const applied = await b.turns.lane.reviseApply(USER, CHAT, begun.revision);
  expect(applied).toMatchObject({ status: "applied", report: { swipe: { message: turn.message }, error: null } });
  expect(swipesOf(b, turn.message!)).toEqual({ swipes: ["The lamp turns.", "The lamp gutters."], shown: 1 });
  expect(store.line(CHAT).map((l) => l.turn)).toContain(refused.turn);
  expect(held(b, turn.id)).toEqual(before);
  expect(await b.turns.lane.reviseApply(USER, CHAT, begun.revision)).toEqual({ refused: expect.stringContaining("already stands as a swipe") });

  // A revision whose run released nothing fails with why, its attempt left open; the reviser's tool answers in no other run.
  const second = await b.turns.lane.revise(USER, CHAT, { turn: refused.turn, asked: "Darker still." });
  if ("refused" in second) throw new Error(second.refused);
  const failed = await ended(b, second.revision);
  expect(failed).toMatchObject({ status: "failed", text: null, swipe: null, error: expect.any(String) });
  expect(store.turn(failed.turn)?.status).toBe("open");
  const [drop] = await dropTool(b);
  expect((await drop.run({ changes: [1], why: "not a revision" }, dropCtx(turn.id, { id: "a1", definition: "author" }))).error).toBe(true);
  expect(await b.turns.lane.reviseApply(USER, CHAT, second.revision)).toEqual({ refused: expect.stringContaining("ended with no reply") });

  // Discarded: its attempt is dropped, its row kept; the message's swipes and the attempts it revised stand as they were.
  const discarded = await b.turns.lane.reviseDiscard(USER, CHAT, second.revision);
  expect(discarded).toMatchObject({ status: "discarded" });
  expect(store.turn(failed.turn)?.status).toBe("dropped");
  expect(swipesOf(b, turn.message!)).toEqual({ swipes: ["The lamp turns.", "The lamp gutters."], shown: 1 });
  expect(held(b, turn.id)).toEqual(before);
  expect(store.turn(refused.turn)?.status).toBe("done");
}, 60_000);

test("a revision is refused in the turn-errors part's words for a turn the chat does not hold, and a revision the chat has none of is refused and not found", async () => {
  const b = await bed({ answers: [replying("The lamp turns.")] });
  expect(await b.turns.lane.revise(USER, CHAT, { turn: "no-such-turn", asked: "Anything." })).toEqual({ refused: "This chat has no turn no-such-turn that RPE holds." });
  await settledTurn(b, await play(b, "I climb the stairs."));
  expect(await b.turns.lane.reviseApply(USER, CHAT, "rev-none")).toEqual({ refused: "This chat has no revision rev-none." });
  expect((await b.page("GET", `/api/v1/chats/${CHAT}/revisions/rev-none`)).status).toBe(404);
}, 60_000);

/** A revision begun, its id; a refusal fails the test with its words. */
async function revising(b: TurnBed, turn: string, asked: string): Promise<string> {
  const begun = await b.turns.lane.revise(USER, CHAT, { turn, asked });
  if ("refused" in begun) throw new Error(begun.refused);
  return begun.revision;
}

test("one revision adds one swipe at most: a tie that fails after Lumiverse added it leaves the swipe on the revision, and the apply after only finishes it", async () => {
  const b = await bed({ answers: [replying("The lamp turns."), replying("The lamp gutters.", "The lamp gutters.")] });
  const turn = await settledTurn(b, await play(b, "I climb the stairs."));
  const store = b.turns.store.user(USER);
  const proto = Object.getPrototypeOf(store) as { tieTurn: (this: typeof store, id: string, input: Parameters<typeof store.tieTurn>[1]) => ReturnType<typeof store.tieTurn> };
  const tie = proto.tieTurn;
  let thrown = false;
  proto.tieTurn = function (id, input) {
    if (!thrown && this.turn(id)?.kind === "revise") {
      thrown = true;
      throw new Error("the disk is full");
    }
    return tie.call(this, id, input);
  };
  try {
    const id = await revising(b, turn.id, "Let the lamp gutter.");
    const failed = await ended(b, id);
    expect(failed).toMatchObject({ status: "failed", error: "the disk is full", swipe: { message: turn.message, index: 1, hash: textHash("The lamp gutters.") } });
    expect(swipesOf(b, turn.message!).swipes).toEqual(["The lamp turns.", "The lamp gutters."]);
    expect(await b.turns.lane.reviseApply(USER, CHAT, id)).toMatchObject({ status: "applied", report: { swipe: { index: 1 } } });
    expect(swipesOf(b, turn.message!)).toEqual({ swipes: ["The lamp turns.", "The lamp gutters."], shown: 1 });
    expect(store.turn(failed.turn)).toMatchObject({ status: "done", hash: textHash("The lamp gutters.") });
  } finally {
    proto.tieTurn = tie;
  }
}, 60_000);

test("two applies of one revision at once add one swipe: the second finds it applied", async () => {
  const b = await bed({ answers: [replying("The lamp turns."), replying("The lamp gutters.", "The lamp gutters.")] });
  const turn = await settledTurn(b, await play(b, "I climb the stairs."));
  b.server.refuseSwipes = "not now";
  const id = await revising(b, turn.id, "Let the lamp gutter.");
  expect(await ended(b, id)).toMatchObject({ status: "paste" });
  b.server.refuseSwipes = null;
  const both = await Promise.all([b.turns.lane.reviseApply(USER, CHAT, id), b.turns.lane.reviseApply(USER, CHAT, id)]);
  expect(both.filter((a) => "status" in a && a.status === "applied")).toHaveLength(1);
  expect(both.filter((a) => "refused" in a)).toEqual([{ refused: expect.stringContaining("already stands as a swipe") }]);
  expect(swipesOf(b, turn.message!).swipes).toEqual(["The lamp turns.", "The lamp gutters."]);
}, 60_000);

test("a discard that lands while the run's end is being worked adds no swipe, and the revision stays discarded", async () => {
  const b = await bed({ answers: [replying("The lamp turns."), replying("The lamp gutters.", "The lamp gutters.")] });
  const turn = await settledTurn(b, await play(b, "I climb the stairs."));
  // The run's end reads the run's records first: the discard lands there, after the run is over and before the reply lands.
  const kept = b.turns.trace.kept.bind(b.turns.trace);
  let discarded: unknown = null;
  let discarding: Promise<unknown> | null = null;
  b.turns.trace.kept = async (scope) => {
    const row = scope.turn === undefined ? null : b.turns.store.user(USER).turn(scope.turn);
    if (discarding === null && row?.kind === "revise" && b.turns.runs.record(USER, row.id)?.ended !== null) {
      discarding = b.turns.lane.reviseDiscard(USER, CHAT, revisionFor(b.app.db, USER, row.id)?.id ?? "");
      discarded = await discarding;
    }
    return await kept(scope);
  };
  const id = await revising(b, turn.id, "Let the lamp gutter.");
  const done = await ended(b, id);
  await discarding;
  expect(discarded).toMatchObject({ status: "discarded" });
  expect(done).toMatchObject({ status: "discarded", swipe: null });
  expect(swipesOf(b, turn.message!).swipes).toEqual(["The lamp turns."]);
  expect(b.turns.store.user(USER).turn(done.turn)?.status).toBe("dropped");
}, 60_000);

test("a start that finds a revision holding the swipe Lumiverse added and its attempt open ties and compares it, and asks no second swipe", async () => {
  const b = await bed({ answers: [replying("The lamp turns."), DOWN] });
  const turn = await settledTurn(b, await play(b, "I climb the stairs."));
  const id = await revising(b, turn.id, "Let the lamp gutter.");
  const failed = await ended(b, id);
  expect(failed).toMatchObject({ status: "failed", swipe: null });
  // As RPE leaves it when it stops between Lumiverse's answer and the tie: the swipe in the chat and on the row, the attempt open.
  b.host.addSwipe(CHAT, turn.message!, "The lamp gutters.");
  const date = (JSON.parse(String(b.db.rows("SELECT swipe_dates FROM messages WHERE id = ?", turn.message!)[0]?.swipe_dates)) as number[])[1] ?? null;
  const swipe = { message: turn.message!, index: 1, date, hash: textHash("The lamp gutters.") };
  await b.app.writes.run((db) => endRevision(db, USER, id, { status: "running", text: "The lamp gutters.", report: { notApplied: [], rebased: null, told: [], swipe, error: null } }, 0));
  expect(b.turns.store.user(USER).turn(failed.turn)?.status).toBe("open");
  await b.restart();
  const finished = await b.until("the revision to be finished", () => {
    const row = revisionOf(b.app.db, USER, id);
    return row?.status === "applied" ? row : null;
  });
  expect(finished.report?.swipe).toEqual(swipe);
  expect(swipesOf(b, turn.message!).swipes).toEqual(["The lamp turns.", "The lamp gutters."]);
  const store = b.turns.store.user(USER);
  expect(store.turn(failed.turn)).toMatchObject({ status: "done", hash: swipe.hash, date });
  expect(store.line(CHAT).map((l) => l.turn)).toContain(failed.turn);
}, 60_000);

/** `revision_drop` as the chat's tools give it, and a call's context for an agent of a turn. */
async function dropTool(b: TurnBed) {
  const tools = await reviseTools({ store: b.turns.store, writes: b.app.writes, guidance: loadGuidance(b.turns.files, { user: USER, chat: CHAT, session: "s" }), lead: "author" });
  if (tools[0] === undefined) throw new Error("revision_drop is not offered");
  return tools as [NonNullable<(typeof tools)[0]>];
}
const dropCtx = (turn: string, agent: AgentRef) => ({ scope: { user: USER, chat: CHAT, session: "s", turn }, agent, run: "r1", callId: "c1" }) as unknown as ToolCtx;

/** A played turn and a revision of it whose run released nothing: its attempt open, its row failed. */
async function failedRevision(b: TurnBed) {
  const turn = await settledTurn(b, await play(b, "I climb the stairs."));
  const id = await revising(b, turn.id, "Let the lamp gutter.");
  const failed = await ended(b, id);
  expect(failed).toMatchObject({ status: "failed", swipe: null });
  return { turn, id, failed };
}

/** The row as a try whose answer never reached RPE leaves it: its text, and the message's swipes as they were, kept before the call. */
async function triedRow(b: TurnBed, id: string, message: string, status: "paste" | "failed"): Promise<void> {
  const swipes = swipesOf(b, message).swipes;
  const tried = { message, count: swipes.length, at: Date.now(), hashes: swipes.map(textHash) };
  await b.app.writes.run((db) => endRevision(db, USER, id, { status, text: "The lamp gutters.", report: { notApplied: [], rebased: null, told: [], swipe: null, tried, error: "Lumiverse answered 502" } }, Date.now()));
}

test("a lost try's swipe dated a minute before the try by Lumiverse's clock is still the revision's: the apply takes it and adds no second", async () => {
  const b = await bed({ answers: failing() });
  const { turn, id } = await failedRevision(b);
  await triedRow(b, id, turn.message!, "paste");
  b.host.addSwipe(CHAT, turn.message!, "The lamp gutters, low.");
  const dates = JSON.parse(String(b.db.rows("SELECT swipe_dates FROM messages WHERE id = ?", turn.message!)[0]?.swipe_dates)) as number[];
  b.db.run("UPDATE messages SET swipe_dates = ? WHERE id = ?", JSON.stringify(dates.map((d, i) => (i === dates.length - 1 ? d - 60 : d))), turn.message!);
  expect(await b.turns.lane.reviseApply(USER, CHAT, id)).toMatchObject({ status: "applied", report: { swipe: { index: 1, hash: textHash("The lamp gutters, low.") } } });
  expect(swipesOf(b, turn.message!).swipes).toEqual(["The lamp turns.", "The lamp gutters, low."]);
}, 60_000);

test("a swipe of his deleted between a lost try and the look moves nothing: the revision's swipe is taken and no second is added", async () => {
  const b = await bed({ answers: failing() });
  const { turn, id } = await failedRevision(b);
  b.host.addSwipe(CHAT, turn.message!, "His other telling.");
  await triedRow(b, id, turn.message!, "paste");
  b.host.addSwipe(CHAT, turn.message!, "The lamp gutters, low.");
  expect(b.host.deleteSwipe(CHAT, turn.message!, 1)).toBe(true);
  expect(await b.turns.lane.reviseApply(USER, CHAT, id)).toMatchObject({ status: "applied", report: { swipe: { index: 1, hash: textHash("The lamp gutters, low.") } } });
  expect(swipesOf(b, turn.message!).swipes).toEqual(["The lamp turns.", "The lamp gutters, low."]);
}, 60_000);

const failing = (): Answer[] => [replying("The lamp turns."), DOWN];

test("a swipe whose answer never came back, its text changed by Lumiverse, is found by its place and time: the apply after adds no second swipe and ends applied", async () => {
  const b = await bed({ answers: [replying("The lamp turns."), replying("The lamp gutters.", "The lamp gutters.")] });
  const turn = await settledTurn(b, await play(b, "I climb the stairs."));
  b.server.loseSwipeAnswers = (sent) => `${sent} *`;
  const id = await revising(b, turn.id, "Let the lamp gutter.");
  const lost = await ended(b, id);
  expect(lost).toMatchObject({ status: "paste", swipe: null });
  expect(swipesOf(b, turn.message!).swipes).toEqual(["The lamp turns.", "The lamp gutters. *"]);
  b.server.loseSwipeAnswers = null;
  const applied = await b.turns.lane.reviseApply(USER, CHAT, id);
  expect(applied).toMatchObject({ status: "applied", text: "The lamp gutters. *", report: { swipe: { message: turn.message, index: 1, hash: textHash("The lamp gutters. *") }, tried: null } });
  expect(swipesOf(b, turn.message!)).toEqual({ swipes: ["The lamp turns.", "The lamp gutters. *"], shown: 1 });
  expect(b.turns.store.user(USER).turn(lost.turn)).toMatchObject({ status: "done", hash: textHash("The lamp gutters. *") });
}, 60_000);

test("a start that finds a revision whose try's answer was lost, its swipe standing, takes that swipe by its place and time, ties and compares it", async () => {
  const b = await bed({ answers: failing() });
  const { turn, id, failed } = await failedRevision(b);
  await triedRow(b, id, turn.message!, "failed");
  b.host.addSwipe(CHAT, turn.message!, "The lamp gutters, low.");
  await b.restart();
  const finished = await b.until("the revision to be finished", () => {
    const row = revisionOf(b.app.db, USER, id);
    return row?.status === "applied" ? row : null;
  });
  expect(finished.report?.swipe).toMatchObject({ message: turn.message, index: 1, hash: textHash("The lamp gutters, low.") });
  expect(swipesOf(b, turn.message!).swipes).toEqual(["The lamp turns.", "The lamp gutters, low."]);
  const store = b.turns.store.user(USER);
  expect(store.turn(failed.turn)).toMatchObject({ status: "done", hash: textHash("The lamp gutters, low.") });
  expect(store.line(CHAT).map((l) => l.turn)).toContain(failed.turn);
}, 60_000);

test("a discard of a revision whose try's swipe stands is refused as one that holds a swipe, with the words for flipping it back", async () => {
  const b = await bed({ answers: failing() });
  const { turn, id, failed } = await failedRevision(b);
  await triedRow(b, id, turn.message!, "paste");
  b.host.addSwipe(CHAT, turn.message!, "The lamp gutters, low.");
  expect(await b.turns.lane.reviseDiscard(USER, CHAT, id)).toEqual({ refused: expect.stringContaining("flip that message back to its earlier swipe") });
  expect(revisionOf(b.app.db, USER, id)).toMatchObject({ status: "paste", report: { swipe: { index: 1 }, tried: null } });
  expect(b.turns.store.user(USER).turn(failed.turn)?.status).not.toBe("dropped");
}, 60_000);

test("where more than one swipe may be a lost try's, none is taken by guess: the apply adds nothing and leaves the text to paste, saying why", async () => {
  const b = await bed({ answers: failing() });
  const { turn, id } = await failedRevision(b);
  await triedRow(b, id, turn.message!, "paste");
  b.host.addSwipe(CHAT, turn.message!, "The lamp gutters.");
  b.host.addSwipe(CHAT, turn.message!, "A swipe of his own.");
  const applied = await b.turns.lane.reviseApply(USER, CHAT, id);
  expect(applied).toMatchObject({ status: "paste", text: "The lamp gutters.", report: { swipe: null, error: expect.stringContaining("cannot tell which") } });
  expect(swipesOf(b, turn.message!).swipes).toEqual(["The lamp turns.", "The lamp gutters.", "A swipe of his own."]);
}, 60_000);
