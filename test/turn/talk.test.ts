// The Assistant's threads through their routes (DESIGN-agents item 3), played on the turn bed with the scripted model: a thread of a
// chat and one of no chat, each opened, answered and listed; a message given while the agent works; Stop; Close and the message
// that opens it again; a thread read a page at a time; a tool of the Assistant's `chats` family called in a thread; a change a tool of
// a thread made undone through the thread; the view `talk:gate` telling it is a thread; another user's thread not there. Every
// name is invented.

import { afterEach, describe, expect, test } from "bun:test";
import type { ApiRoutes } from "../../src/shared/api";
import { replyProblems } from "../app/call";
import { inventedWorld } from "../store/fixtures";
import { CHAT, openTurnBed, playsWorld, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

type Talk = ApiRoutes["POST /api/v1/talks"]["reply"];
type Read = ApiRoutes["GET /api/v1/talks/:talk"]["reply"];
type Listed = ApiRoutes["GET /api/v1/talks"]["reply"];

/** A bed whose threads talk with the shipped Assistant (`guidance/.agents/assistant.md`), the agent the setting `assistant.agent` names as shipped. */
async function bed(): Promise<TurnBed> {
  const b = await openTurnBed({ answers: [], off: ["rules/unsourced"] });
  beds.push(b);
  await playsWorld(b, inventedWorld());
  return b;
}

/** The thread once its agent has answered with `text`, and is idle. */
async function answered(b: TurnBed, id: string, text: string): Promise<Read> {
  return await b.until(`thread ${id} to answer ${JSON.stringify(text)}`, async () => {
    const read = await b.page<Read>("GET", `/api/v1/talks/${id}`);
    return read.status === 200 && read.body.talk.run === null && read.body.entries.some((e) => e.kind === "agent" && e.text.includes(text)) ? read.body : null;
  });
}

/** Everything the model was sent in its requests from the `from`th on, as one text. */
const sent = (b: TurnBed, from: number): string => JSON.stringify(b.model.requests.slice(from).map((r) => r.messages));

describe("the Assistant's threads", () => {
  test("a thread of a chat and one of no chat are each opened, answered, listed and told it is a thread; a tool of the chats family is called in one", async () => {
    const b = await bed();
    b.model.add({ pieces: [{ call: "tool_use", args: { name: "chats_list", args: {} } }] }, { pieces: [{ text: "You have one chat." }], end: "stop" });
    const opened = await b.page<Talk>("POST", "/api/v1/talks", { chat: CHAT, message: "Which chats do I have?" });
    expect(opened.status).toBe(200);
    expect(replyProblems(b.app, "POST /api/v1/talks", opened.body)).toEqual([]);
    expect(opened.body.talk).toMatchObject({ chat: CHAT, agent: "assistant", state: "open", first: "Which chats do I have?" });
    expect(opened.body.talk.id).toStartWith("talk-");
    const ofChat = await answered(b, opened.body.talk.id, "You have one chat.");
    expect(replyProblems(b.app, "GET /api/v1/talks/:talk", ofChat)).toEqual([]);
    expect(ofChat.entries.map((e) => e.kind)).toEqual(["user", "tool", "agent"]);
    const call = ofChat.entries[1];
    expect(call?.kind === "tool" && call.answer).toContain("1 chat, the most recently played first");
    // Told it is a thread, the scene of the chat given in full.
    expect(sent(b, 0)).toContain("This is a thread on the Assistant page");
    expect(sent(b, 0)).not.toContain("There is no chat here");

    const before = b.model.requests.length;
    b.model.add({ pieces: [{ text: "Nothing of a chat here." }], end: "stop" });
    const none = await b.page<Talk>("POST", "/api/v1/talks", { chat: null, message: "Build me a world." });
    expect(none.body.talk).toMatchObject({ chat: null, agent: "assistant", state: "open" });
    await answered(b, none.body.talk.id, "Nothing of a chat here.");
    expect(sent(b, before)).toContain("This is a thread on the Assistant page");
    expect(sent(b, before)).toContain("There is no chat here, so there is no world:spot to give.");

    const ofThisChat = await b.page<Listed>("GET", `/api/v1/talks?chat=${CHAT}`);
    expect(replyProblems(b.app, "GET /api/v1/talks", ofThisChat.body)).toEqual([]);
    expect(ofThisChat.body.items.map((t) => t.id)).toEqual([opened.body.talk.id]);
    expect((await b.page<Listed>("GET", "/api/v1/talks?chat=none")).body.items.map((t) => t.id)).toEqual([none.body.talk.id]);
  }, 60_000);

  test("a message given while the agent works is taken at once and joins its work; Stop stops a run; a closed thread opens again with its next message; a thread reads a page at a time", async () => {
    const b = await bed();
    const held = b.model.gate();
    b.model.add({ pieces: [{ hold: held }, { text: "First answer." }], end: "stop" }, { pieces: [{ text: "And the second." }], end: "stop" });
    const opened = await b.page<Talk>("POST", "/api/v1/talks", { chat: CHAT, message: "One." });
    const id = opened.body.talk.id;
    // Once its agent's first call is made, and held there.
    await b.until("the thread's first call", () => (b.model.requests.length > 0 ? true : null));
    const more = await b.page<Talk>("POST", `/api/v1/talks/${id}/messages`, { message: "Two." });
    expect(more.status).toBe(202);
    expect(replyProblems(b.app, "POST /api/v1/talks/:talk/messages", more.body)).toEqual([]);
    held.open();
    const read = await answered(b, id, "And the second.");
    const second = read.entries.find((e) => e.kind === "user" && e.text === "Two.");
    expect(second?.kind).toBe("user");
    expect(read.entries.filter((e) => e.kind === "agent").map((e) => e.text)).toEqual(["First answer.", "And the second."]);

    // A run that holds in its model call is stopped.
    const never = b.model.gate();
    b.model.add({ pieces: [{ hold: never }, { text: "Never said." }], end: "stop" });
    const calls = b.model.requests.length;
    await b.page<Talk>("POST", `/api/v1/talks/${id}/messages`, { message: "Three." });
    await b.until("the third run's call", () => (b.model.requests.length > calls ? true : null));
    const stop = await b.page<ApiRoutes["POST /api/v1/talks/:talk/stop"]["reply"]>("POST", `/api/v1/talks/${id}/stop`);
    expect(replyProblems(b.app, "POST /api/v1/talks/:talk/stop", stop.body)).toEqual([]);
    expect(stop.body).toMatchObject({ stopped: true, talk: { run: null } });
    // The message its run was stopped before answering stays, marked unanswered: the thread's next run takes it up.
    const afterStop = (await b.page<Read>("GET", `/api/v1/talks/${id}`)).body.entries;
    expect(replyProblems(b.app, "GET /api/v1/talks/:talk", { talk: stop.body.talk, entries: afterStop, before: null })).toEqual([]);
    expect(afterStop.find((e) => e.kind === "user" && e.text === "Three.")).toMatchObject({ unanswered: true });

    // Closed, then opened again by the next message.
    const closed = await b.page<Talk>("POST", `/api/v1/talks/${id}/close`);
    expect(closed.body.talk.state).toBe("closed");
    b.model.add({ pieces: [{ text: "Back again." }], end: "stop" });
    const again = await b.page<Talk>("POST", `/api/v1/talks/${id}/messages`, { message: "Four." });
    expect(again.body.talk.state).toBe("open");
    const whole = await answered(b, id, "Back again.");

    // A page at a time, the newest first: the pages put together are the thread.
    const last = await b.page<Read>("GET", `/api/v1/talks/${id}?limit=2`);
    expect(last.body.entries).toHaveLength(2);
    expect(last.body.before).not.toBeNull();
    const earlier = await b.page<Read>("GET", `/api/v1/talks/${id}?limit=100&before=${encodeURIComponent(last.body.before ?? "")}`);
    expect([...earlier.body.entries, ...last.body.entries].map((e) => e.id)).toEqual(whole.entries.map((e) => e.id));
    expect(earlier.body.before).toBeNull();
  }, 60_000);

  test("a change a tool of a thread made is undone through the thread, and another user's thread is not there", async () => {
    const b = await bed();
    // The Assistant reaches world_apply with tool_use.
    b.model.add({ pieces: [{ call: "tool_use", args: { name: "world_apply", args: { operations: [{ op: "pass_time", minutes: 90, source: { from: "player" } }] } } }] }, { pieces: [{ text: "An hour and a half went by." }], end: "stop" });
    const opened = await b.page<Talk>("POST", "/api/v1/talks", { chat: CHAT, message: "Let an hour and a half go by." });
    const id = opened.body.talk.id;
    const read = await answered(b, id, "An hour and a half went by.");
    const call = read.entries.find((e) => e.kind === "tool");
    const changes = call?.kind === "tool" ? call.changes : [];
    expect(changes.length).toBeGreaterThan(0);
    const store = b.turns.store.user(USER);
    const clock = (): number => store.headState(CHAT).state.world.clock;
    const moved = clock();
    const undone = await b.page<ApiRoutes["POST /api/v1/talks/:talk/changes/:change/undo"]["reply"]>("POST", `/api/v1/talks/${id}/changes/${changes[0]}/undo`);
    expect(undone.status).toBe(200);
    expect(replyProblems(b.app, "POST /api/v1/talks/:talk/changes/:change/undo", undone.body)).toEqual([]);
    expect(undone.body.recorded.length).toBeGreaterThan(0);
    expect(clock()).toBe(moved - 90);
    // A change no tool of the thread made is not the thread's to undo.
    expect((await b.page("POST", `/api/v1/talks/${id}/changes/999999/undo`)).status).toBe(404);

    // Another user's thread is none of his: not found by its id, and nothing is answered without a page's token.
    await b.app.writes.run((db) => db.run("INSERT INTO talk (user, id, chat, opened) VALUES (?, ?, ?, ?)", ["user-other", "talk-elsewhere", CHAT, 0]));
    expect((await b.page("GET", "/api/v1/talks/talk-elsewhere")).status).toBe(404);
    expect(b.turns.talks.scopeOf("user-other", id)).toBeNull();
    expect((await fetch(`${b.listening.url}/api/v1/talks/${id}`)).status).toBe(401);
  }, 60_000);

  test("an edit of two changes is one Undo: the first row's Undo takes the whole edit back, and the second says it is undone already", async () => {
    const b = await bed();
    b.model.add({ pieces: [{ call: "tool_use", args: { name: "gm_time", args: { control: "pause", scope: { all: true }, to: true } } }] }, { pieces: [{ text: "The clock is paused." }], end: "stop" });
    const opened = await b.page<Talk>("POST", "/api/v1/talks", { chat: CHAT, message: "Pause the clock." });
    const id = opened.body.talk.id;
    const read = await answered(b, id, "The clock is paused.");
    const call = read.entries.find((e) => e.kind === "tool");
    const changes = call?.kind === "tool" ? call.changes : [];
    // A pause is the time control and the pin that holds the clock in its scene: two changes of one edit.
    expect(changes.length).toBe(2);
    // Each change in its own words, as GM → Edits words it, with the other of its edit that one Undo takes with it: the time control is
    // his marker, worded; the pin has no line of its own.
    expect(call?.kind === "tool" ? call.worded : []).toEqual([
      { change: changes[0] as number, op: "store.marker", words: "Paused the clock", with: changes },
      { change: changes[1] as number, op: "engine.pause", words: null, with: [changes[1] as number, changes[0] as number] },
    ]);
    const store = b.turns.store.user(USER);
    expect(store.headState(CHAT).state.world.time.paused).toBe(true);

    const first = await b.page<ApiRoutes["POST /api/v1/talks/:talk/changes/:change/undo"]["reply"]>("POST", `/api/v1/talks/${id}/changes/${changes[0]}/undo`);
    expect(first.body.recorded.length).toBe(2);
    expect(store.headState(CHAT).state.world.time.paused).toBe(false);
    const after = (await b.page<Read>("GET", `/api/v1/talks/${id}`)).body.entries.find((e) => e.kind === "tool");
    expect(after?.kind === "tool" ? after.undone : []).toEqual(changes);
    const second = await b.page<ApiRoutes["POST /api/v1/talks/:talk/changes/:change/undo"]["reply"]>("POST", `/api/v1/talks/${id}/changes/${changes[1]}/undo`);
    expect(second.body.recorded).toEqual([]);
  }, 60_000);
});
