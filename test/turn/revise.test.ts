// A revision of a past turn (plan 3.2.2 build 4 §2.1.10, task 4.7), played through the stand-in Lumiverse on the scripted model: the
// Author runs on a copy of the turn, handed the workflow `revise` by its situation, the turn's kept prompt and his words with the turn as
// it was; nothing goes to Lumiverse while it runs; its reply is added as a new swipe of the reply it revises, and the turns after it
// stand applied again on it. A swipe Lumiverse refuses is kept to paste with the refusal whole, and tried again; an applied revision is
// undone by flipping the swipe back, which a discard says; a failed one's attempt is dropped. Through all of it the revised attempt and
// the message's earlier swipe stand as they were. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { Answer } from "rp-harness/testing/rig";
import { loadGuidance } from "../../src/app/guidance";
import { reviseTools, type RevisionShown } from "../../src/turn/revise";
import { revisionOf } from "../../src/turn/revisions";
import { world } from "../iface/rig";
import { CHAT, CONNECTION, openTurnBed, playsWorld, PRESET, replying, settledTurn, type TurnBed, type TurnBedOptions, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

async function bed(options: TurnBedOptions): Promise<TurnBed> {
  const b = await openTurnBed(options);
  beds.push(b);
  return b;
}

async function play(b: TurnBed, said: string): Promise<string> {
  b.host.send(CHAT, said);
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toBeNull();
  return out.generationId!;
}

/** The Author's call that lets `minutes` pass in the world, with its intent record first. */
function passing(minutes: number, intent: string): Answer {
  return { pieces: [{ text: `<intent>${intent}</intent>` }, { call: "world_apply", args: { operations: [{ op: "pass_time", minutes, source: { from: "prose" } }] } }] };
}

/** The revision as the route reads it, once its run and its landing are over. */
async function ended(b: TurnBed, id: string): Promise<RevisionShown> {
  return await b.until(`the revision ${id} to end`, async () => {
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

test("a revision runs the Author on a copy of the turn and adds its reply as a new swipe; the turns after it stand applied again, and the revised attempt and the earlier swipe stand untouched", async () => {
  const b = await bed({
    answers: [
      passing(30, "Half an hour at the lamp."),
      replying("The lamp turns."),
      passing(10, "Ten minutes more."),
      replying("Wren trims the wick."),
      // The revision's run.
      replying("The lamp turns, and Wren waits on the stair below.", "Wren is there."),
    ],
  });
  await playsWorld(b, world());
  const first = await settledTurn(b, await play(b, "I climb the stairs."));
  const second = await settledTurn(b, await play(b, "I watch the sea."));
  const before = held(b, first.id);
  const chatBefore = b.db.rows("SELECT id, content FROM messages WHERE chat_id = ? AND id <> ? ORDER BY rowid", CHAT, first.message!);

  const begun = await b.turns.lane.revise(USER, CHAT, { turn: first.id, asked: "Wren should be on the stair." });
  if ("refused" in begun) throw new Error(begun.refused);
  // Nothing reaches Lumiverse while it runs.
  expect(swipesOf(b, first.message!).swipes).toEqual(["The lamp turns."]);
  const done = await ended(b, begun.revision);

  // What the run was asked: a new turn beside the revised one, the turn's kept prompt, his words with the turn as it was, the situation revise.
  const asked = b.requests.at(-1)!;
  expect(asked).toMatchObject({ kind: "new", owesReply: true, parent: first.parent, situations: ["revise"], scope: { turn: done.turn } });
  expect(asked.prompt).toEqual(b.requests[0]!.prompt);
  expect(asked.since).toHaveLength(1);
  expect(asked.since[0]!.kind).toBe("request");
  expect(asked.since[0]!.text).toContain("Wren should be on the stair.");
  expect(asked.since[0]!.text).toContain(`## The turn revised (${first.id}`);
  expect(asked.since[0]!.text).toContain("The lamp turns.");

  // Its reply stands as a new swipe of the reply, shown; the earlier swipe and every other message are as they were.
  expect(done).toMatchObject({ status: "applied", revises: first.id, text: "The lamp turns, and Wren waits on the stair below.", swipe: { message: first.message, date: expect.any(Number) }, error: null });
  expect(swipesOf(b, first.message!)).toEqual({ swipes: ["The lamp turns.", "The lamp turns, and Wren waits on the stair below."], shown: 1 });
  expect(b.db.rows("SELECT id, content FROM messages WHERE chat_id = ? AND id <> ? ORDER BY rowid", CHAT, first.message!)).toEqual(chatBefore);

  // The attempt stands on the path in the revised turn's place, the turn after it applied again on it.
  const store = b.turns.store.user(USER);
  expect(store.line(CHAT).map((l) => l.turn)).toEqual(expect.arrayContaining([done.turn, second.id]));
  expect(store.line(CHAT).map((l) => l.turn)).not.toContain(first.id);
  expect(done.rebased?.turns).toContain(second.id);
  expect(store.turn(done.turn)).toMatchObject({ kind: "revise", status: "done", message: first.message });
  // The attempt holds a copy of each change the revised turn recorded.
  expect(store.changes(done.turn).filter((c) => c.lane === "engine").map((c) => c.op)).toEqual(before.changes.filter((c) => c.lane === "engine").map((c) => c.op));
  // The revised attempt and everything recorded with it stand whole.
  expect(held(b, first.id)).toEqual(before);

  // The chat's list names it.
  const listed = await b.page<{ revisions: RevisionShown[] }>("GET", `/api/v1/chats/${CHAT}/revisions`);
  expect(listed.body.revisions.map((r) => r.id)).toEqual([begun.revision]);

  // An applied revision is undone by flipping the swipe back: a discard says so and changes nothing.
  const discard = await b.turns.lane.reviseDiscard(USER, CHAT, begun.revision);
  expect(discard).toEqual({ refused: expect.stringContaining("flip that message back to its earlier swipe") });
  expect(revisionOf(b.app.db, USER, begun.revision)?.status).toBe("applied");
  expect(swipesOf(b, first.message!).swipes).toHaveLength(2);
  expect(held(b, first.id)).toEqual(before);
});

test("a swipe Lumiverse refuses keeps the text to paste with the refusal whole, and is added when tried again; a revision that released nothing fails, its attempt open until it is discarded; nothing of the revised attempt or the message's swipes is changed", async () => {
  const b = await bed({
    answers: [
      replying("The lamp turns."),
      // The first revision's run.
      replying("The lamp gutters.", "The lamp gutters."),
      // The second's: it ends with no reply, each time it is asked for one.
      ...Array.from({ length: 4 }, (): Answer => ({ pieces: [{ text: "Nothing to write." }] })),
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
  const [drop] = await reviseTools({ store: b.turns.store, writes: b.app.writes, guidance: loadGuidance(b.turns.files, { user: USER, chat: CHAT, session: "s" }) });
  const ctx = (turnId: string) => ({ scope: { user: USER, chat: CHAT, session: "s", turn: turnId }, callId: "c1" }) as unknown as Parameters<NonNullable<typeof drop>["run"]>[1];
  expect((await drop!.run({ changes: [1], why: "not a revision" }, ctx(turn.id))).error).toBe(true);
  expect(await b.turns.lane.reviseApply(USER, CHAT, second.revision)).toEqual({ refused: expect.stringContaining("ended with no reply") });

  // Discarded: its attempt is dropped, its row kept; the message's swipes and the attempts it revised stand as they were.
  const discarded = await b.turns.lane.reviseDiscard(USER, CHAT, second.revision);
  expect(discarded).toMatchObject({ status: "discarded" });
  expect(store.turn(failed.turn)?.status).toBe("dropped");
  expect(swipesOf(b, turn.message!)).toEqual({ swipes: ["The lamp turns.", "The lamp gutters."], shown: 1 });
  expect(held(b, turn.id)).toEqual(before);
  expect(store.turn(refused.turn)?.status).toBe("done");
});

test("a revision is refused in the turn-errors part's words for a turn the chat does not hold and while a turn of the chat goes on", async () => {
  const b = await bed({ answers: [replying("The lamp turns.")] });
  expect(await b.turns.lane.revise(USER, CHAT, { turn: "no-such-turn", asked: "Anything." })).toEqual({ refused: "This chat has no turn no-such-turn that RPE holds." });
  await settledTurn(b, await play(b, "I climb the stairs."));
  expect(await b.turns.lane.reviseApply(USER, CHAT, "rev-none")).toEqual({ refused: "This chat has no revision rev-none." });
  expect((await b.page("GET", `/api/v1/chats/${CHAT}/revisions/rev-none`)).status).toBe(404);
});
