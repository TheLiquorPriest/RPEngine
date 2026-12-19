// The Assistant's `runs` family: a talk of a chat and a talk of no chat are each offered runs_list, run_stop, run_pause, run_say and
// approval_answer, and each calls what the Live page and a turn's card call: the runs at work with the questions waiting for the user's
// word, a turn's run held, let go, spoken to and stopped, and the user's yes or no to a question a lane set to Confirm is waiting on. A
// turn that is not running, a question already answered and one that was never asked are told as they are. Played through the stand-in
// Lumiverse on the scripted model, a run waiting on a player question. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { JsonObject, JsonValue } from "rp-harness/contracts";
import type { ToolResult } from "../../src/shared/host-contracts";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, USER } from "../turn/bed";
import { dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The first data part of an answer, which is an object. */
function held(answer: ToolResult | undefined): JsonObject {
  const first = dataOf(answer)[0];
  if (!isObject(first)) throw new Error("the answer carried no data");
  return first;
}

/** What an answer's receipt says it changed: where the call's details have one. */
function receiptOf(answer: ToolResult | undefined): unknown {
  const details = answer?.details;
  return typeof details === "object" && details !== null && "receipt" in details ? details.receipt : undefined;
}

/** Park the admitted Pi submission on its own question. A definition read can happen before the lead has a submission to control. */
async function atWork() {
  const b = await openTurnBed({ answers: [
    { actor: "author", calls: [{ name: "ask_user", args: { question: "Shall I go on?" } }] },
    replying("The light holds."),
  ] });
  beds.push(b);
  b.host.send(CHAT, "I light the lamp.");
  const generating = b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  const active = await b.until("the lead to ask", () => b.turns.harness.live.running(USER).find(r => r.scope.chat === CHAT && r.asking?.length));
  const ask = active.asking![0]!;
  return {
    b,
    turn: active.scope.turn!,
    release: async () => {
      if (b.turns.harness.live.running(USER).some(r => r.asking?.some(q => q.id === ask.id))) {
        const answered = await (await talkOffer(b, TALK_OF_CHAT)).call("ask_answer", { run: ask.run, agent: ask.agent.id, call: ask.call, text: "" });
        expect(answered?.error).toBeUndefined();
      }
      return await generating;
    },
  };
}

test("a talk of a chat and a talk of no chat each find the controls in the runs family", async () => {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    expect({ name: "runs_list", family: offer.family("runs_list") }).toEqual({ name: "runs_list", family: "turn-reads" });
    for (const name of ["run_stop", "run_pause", "run_say", "ask_answer", "approval_answer"]) expect({ name, family: offer.family(name) }).toEqual({ name, family: "runs" });
  }
  const none = await talkOffer(b, TALK_OF_NONE);
  expect(linesOf(await none.call("runs_list"))).toEqual(["Nothing is going on, and no question waits for the user's word."]);
  expect(linesOf(await none.call("run_stop", { turn: "a-turn" }))[0]).toStartWith("run_stop works on a chat");
});

test("runs_list gives the runs at work, and run_pause (to hold, and with resume to let go) and run_say hold a turn's run and speak to it, as its controls do", async () => {
  const { b, turn, release } = await atWork();
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const listed = await offer.call("runs_list");
  expect(listed?.error).toBeUndefined();
  expect(linesOf(listed)).toEqual(["1 run at work; 1 question waits for the user's word."]);
  expect(held(listed)).toMatchObject({ asks: [expect.objectContaining({ kind: "player" })], items: [expect.objectContaining({ kind: "player" })], sessions: expect.any(Array) });
  expect((await offer.call("run_pause", { turn, lane: "story" }))?.error).toBeTrue();
  expect((await offer.call("ask_answer", { run: "absent", agent: "author-1", call: "absent", text: "" }))?.error).toBeTrue();
  const runs = held(listed).runs;
  expect(runs).toEqual(JSON.parse(JSON.stringify(b.turns.harness.live.running(USER))));
  expect(Array.isArray(runs) && isObject(runs[0]) && isObject(runs[0].scope) ? runs[0].scope.turn : null).toBe(turn);
  // One chat's, and another's.
  expect(held(await offer.call("runs_list", { chat: CHAT })).runs).toEqual(runs);
  expect(linesOf(await offer.call("runs_list", { chat: "chat-elsewhere" }))).toEqual(["Nothing is going on, and no question waits for the user's word."]);

  // Pause: the page's live state says it is held; resume lets it go; a second resume finds it not held.
  const paused = await offer.call("run_pause", { turn });
  expect(paused?.error, linesOf(paused).join(" ")).toBeUndefined();
  expect(linesOf(paused)).toEqual([`Turn ${turn}'s run is held before its next model call; the call in flight finishes.`]);
  expect(held(paused)).toEqual({ chat: CHAT, turn, done: true });
  expect(receiptOf(paused)).toEqual({ changed: [`turn:${turn}`], changes: [] });
  expect((await b.page("GET", `/api/v1/chats/${CHAT}/turns/${turn}/live`)).body).toMatchObject({ running: true, paused: true });
  expect(linesOf(await offer.call("runs_list"))[0]).toContain("1 held by the user's pause");

  const said = await offer.call("run_say", { turn, text: "Keep the scene in the lamp room." });
  expect(said?.error, linesOf(said).join(" ")).toBeUndefined();
  expect(linesOf(said)).toEqual([`What was said reaches the lead of turn ${turn}'s run at its next model call.`]);
  const empty = await offer.call("run_say", { turn, text: "" });
  expect(empty?.error).toBe(true);

  const resumed = await offer.call("run_pause", { turn, resume: true });
  expect(resumed?.error, linesOf(resumed).join(" ")).toBeUndefined();
  expect(linesOf(resumed)).toEqual([`Turn ${turn}'s run goes on.`]);
  expect((await b.page("GET", `/api/v1/chats/${CHAT}/turns/${turn}/live`)).body).toMatchObject({ running: true, paused: false });
  const again = await offer.call("run_pause", { turn, resume: true });
  expect(again?.error).toBe(true);
  expect(linesOf(again)).toEqual([`The run of turn ${turn} is not held by the user's pause, so nothing was done.`]);

  // A turn the chat does not have is refused as the route refuses it.
  const unknown = await offer.call("run_pause", { turn: "no-such-turn" });
  expect(unknown?.error).toBe(true);
  expect(linesOf(unknown)).toEqual([`RPE did not do it, and nothing was changed: Chat ${CHAT} has no turn no-such-turn.`]);

  await release();
  await b.until("the run to end", () => b.turns.runs.ofChat(USER, CHAT).length === 0 && b.turns.harness.live.running(USER).length === 0);
  const over = await offer.call("run_pause", { turn });
  expect(over?.error).toBe(true);
  expect(linesOf(over)).toEqual([`Turn ${turn} has no run going on now, so nothing was done.`]);
}, 30_000);

test("the Assistant answers only the selected open player call, including an explicit Go on", async () => {
  const b = await openTurnBed({ answers: [
    { actor: "author", calls: [{ name: "ask_user", id: "question", args: { question: "Shall I go on?" } }] },
    replying("The light holds."),
  ] });
  beds.push(b);
  b.host.send(CHAT, "I raise the lamp.");
  const done = b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const ask = await b.until("an open player question", () =>
    b.turns.harness.live.running(USER).flatMap(r => r.asking ?? [])[0] ?? null);
  const target = { run: ask.run, agent: ask.agent.id, call: ask.call };
  const listed = held(await offer.call("runs_list", { chat: CHAT }));
  expect(listed.asks).toMatchObject([{ ...target, kind: "player" }]);
  expect((await offer.call("ask_answer", { ...target, call: "another", text: "" }))?.error).toBeTrue();
  expect((await offer.call("ask_answer", { ...target, text: "" }))?.error).toBeUndefined();
  expect((await offer.call("ask_answer", { ...target, text: "Another answer" }))?.error).toBeTrue();
  expect((await done).error).toBeNull();
}, 30_000);

test("run_stop stops a turn's run where it stands, as Stop does, and a turn that is not running is told so", async () => {
  const { b, turn, release } = await atWork();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const stopped = await offer.call("run_stop", { turn });
  expect(stopped?.error, linesOf(stopped).join(" ")).toBeUndefined();
  expect(linesOf(stopped)).toEqual([`Turn ${turn}'s run is told to stop; it ends where it stands, and what it recorded stays.`]);
  expect(held(stopped)).toEqual({ chat: CHAT, turn, stopped: true });
  expect(receiptOf(stopped)).toEqual({ changed: [`turn:${turn}`], changes: [] });
  expect((await release()).stopped).toBe(true);
  await b.until("the stopped run to end", () => b.turns.runs.ofChat(USER, CHAT).length === 0);
  const over = await offer.call("run_stop", { turn });
  expect(over?.error).toBe(true);
  expect(linesOf(over)).toEqual([`Turn ${turn} has no run going on now, so nothing was done.`]);
  expect(held(over)).toEqual({ chat: CHAT, turn, stopped: false });
  expect(receiptOf(over)).toBeUndefined();
}, 30_000);

test("approval_answer gives the user's yes or no to a question that waits, runs_list shows it waiting, and one answered or never asked is told as it is", async () => {
  const b = await openTurnBed({ answers: [replying("The lamp turns.")] });
  beds.push(b);
  b.host.send(CHAT, "I light the lamp.");
  const turn = (await settledTurn(b, (await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET })).generationId!)).id;
  const offer = await talkOffer(b, TALK_OF_CHAT);

  const scope = { user: USER, chat: CHAT, session: "a-session", turn };
  const ask = { agent: { id: "author-1", definition: "author" }, tool: "world_apply", lane: "engine", args: {}, at: 1000 };
  const delivered = new Map<string, { go: boolean; reason?: string }>();
  b.turns.approvals.bind({
    answer: async (_user, id, answer) => {
      if (delivered.has(id)) return { answered: false, why: "settled" };
      if (!(await b.turns.approvals.waitingIn(USER, CHAT)).some((q) => q.id === id)) return { answered: false, why: "unknown" };
      delivered.set(id, answer);
      return { answered: true };
    },
  });
  await b.turns.approvals.asked(scope, { ...ask, id: "rph-run-1", callId: "call-1" });
  await b.turns.approvals.asked(scope, { ...ask, id: "rph-run-2", callId: "call-2" });
  await b.until("both questions to wait", async () => ((await b.turns.approvals.waitingIn(USER, CHAT)).length === 2 ? true : null));

  const listed = await offer.call("runs_list");
  expect(linesOf(listed)).toEqual(["0 runs at work; 2 questions wait for the user's word."]);
  const questions = held(listed).questions;
  const card = await b.page<{ questions: JsonObject[] }>("GET", `/api/v1/chats/${CHAT}/turns/${turn}/card`);
  expect(card.body.questions.map((q) => q.state)).toEqual(["waiting", "waiting"]);
  expect(Array.isArray(questions) ? questions.map((q) => (isObject(q) ? q.id : null)) : null).toEqual(card.body.questions.map((q) => q.id));
  expect(Array.isArray(questions) && isObject(questions[0]) ? [questions[0].chat, questions[0].turn] : null).toEqual([CHAT, turn]);
  const [first, second] = card.body.questions.map((q) => String(q.id));

  const gone = await offer.call("approval_answer", { approval: first, go: true });
  expect(gone?.error).toBeUndefined();
  expect(linesOf(gone)).toEqual([`The user's yes reaches the question ${first}; the write goes ahead.`]);
  expect(held(gone)).toEqual({ approval: first!, answered: true, go: true });
  expect(receiptOf(gone)).toEqual({ changed: [`approval:${first}`], changes: [] });
  expect(delivered.get(first!)).toEqual({ go: true });

  const refused = await offer.call("approval_answer", { approval: second, go: false, reason: "Not that one." });
  expect(refused?.error).toBeUndefined();
  expect(linesOf(refused)).toEqual([`The user's no reaches the question ${second}; the agent is told it was refused.`]);
  expect(delivered.get(second!)).toEqual({ go: false, reason: "Not that one." });
  expect(linesOf(await offer.call("runs_list"))).toEqual(["Nothing is going on, and no question waits for the user's word."]);

  const settled = await offer.call("approval_answer", { approval: first, go: false });
  expect(settled?.error).toBe(true);
  expect(linesOf(settled)).toEqual([`The question ${first} was answered already, so nothing was done.`]);
  expect(held(settled)).toEqual({ approval: first!, answered: false, state: "settled" });
  expect(receiptOf(settled)).toBeUndefined();
  const unknown = await offer.call("approval_answer", { approval: "ap-none", go: true });
  expect(unknown?.error).toBe(true);
  expect(linesOf(unknown)).toEqual(["No question ap-none waits, so nothing was done."]);
  // The page's own answer reaches the same place.
  expect((await b.page("POST", `/api/v1/chats/${CHAT}/approvals/ap-none/answer`, { go: true })).body).toEqual({ answered: false, state: "unknown" });
}, 30_000);

test("chat_settle begins Settle now on the chat's newest turn as the Turns page does, and is refused in the turn-errors words while a turn goes on or where no turn is on the path", async () => {
  const { b, turn, release } = await atWork();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  expect({ family: offer.family("chat_settle") }).toEqual({ family: "runs" });

  // A turn is going on: Settle now waits for it, in the page's words, and nothing is started.
  const running = await offer.call("chat_settle", {});
  expect(running?.error).toBe(true);
  expect(linesOf(running)).toEqual(["RPE did not do it, and nothing was changed: A turn of this chat is going on. Settle it once that turn is over."]);
  expect((await b.page<{ error: string }>("POST", `/api/v1/chats/${CHAT}/settle`)).body.error).toBe("A turn of this chat is going on. Settle it once that turn is over.");
  expect(receiptOf(running)).toBeUndefined();

  const completed = await release();
  expect(completed.error).toBeNull();
  await settledTurn(b, completed.generationId!);
  const settled = await offer.call("chat_settle", {});
  expect(settled?.error, linesOf(settled).join(" ")).toBeUndefined();
  expect(held(settled)).toEqual({ chat: CHAT, turn, run: expect.any(String) });
  expect(linesOf(settled)).toEqual([`Settle now is begun on the chat's newest turn ${turn}: the run ${held(settled).run} writes nothing into the chat.`]);
  expect(receiptOf(settled)).toEqual({ changed: [`turn:${turn}`], changes: [] });
  await b.until("the Settle now run to end", () => b.turns.runs.ofChat(USER, CHAT).length === 0);
}, 30_000);

test("chat_settle says where no turn of RPE's is on the chat's path", async () => {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const none = await offer.call("chat_settle", {});
  expect(none?.error).toBe(true);
  expect(linesOf(none)).toEqual(["RPE did not do it, and nothing was changed: No turn of RPE's is on this chat's path, so there is nothing to settle."]);
});

test("turn_halted and turn_go_on are a talk of a chat's: they say where no turn of the chat can be gone on with, and a turn RPE does not keep is refused by why", async () => {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  const offer = await talkOffer(b, TALK_OF_CHAT);
  for (const name of ["turn_halted", "turn_go_on"]) expect({ name, family: offer.family(name) }).toEqual({ name, family: "runs" });
  const none = await offer.call("turn_halted", {});
  expect(none?.error).toBeUndefined();
  expect(linesOf(none)).toEqual(["No turn of this chat stopped before it finished with its work kept."]);
  expect(linesOf(await offer.call("turn_halted", { turn: "turn-gone" }))).toEqual(["Turn turn-gone cannot be gone on with: it did not stop before it finished, or its work is no longer kept."]);
  const refused = await offer.call("turn_go_on", { turn: "turn-gone" });
  expect(refused?.error).toBe(true);
  expect(linesOf(refused)).toEqual(["Turn turn-gone did not go on: it left the chat's path, or a later run took its place."]);
});
