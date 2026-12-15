// The Assistant's threads through their routes (DESIGN-agents item 3), played on the turn bed with the scripted model: a thread of a
// chat and one of no chat, each opened, answered and listed; a message given while the agent works; Stop; Close and the message
// that opens it again; a thread read a page at a time; a tool of the Assistant's `chats` family called in a thread; a change a tool of
// a thread made undone through the thread; the view `talk:gate` telling it is a thread; another user's thread not there. Every
// name is invented.

import { afterEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import type { Answer, Reply } from "rp-harness/testing/rig";
import type { ApiRoutes } from "../../src/shared/api";
import { FIRST_REALITY, STORE_OPS, type ChangeInput } from "../../src/store/types";
import { replyProblems } from "../app/call";
import { STARTER_WORLDS } from "../../src/packs/index";
import { asUnit, posting } from "../../src/packs/economy/core/pay";
import { ownerJobOps } from "../../src/turn/owner-jobs";
import { engine, inventedWorld, make, play, shown } from "../store/fixtures";
import { CHAT, openTurnBed, playsWorld, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

type Talk = ApiRoutes["POST /api/v1/talks"]["reply"];
type Read = ApiRoutes["GET /api/v1/talks/:talk"]["reply"];
type Listed = ApiRoutes["GET /api/v1/talks"]["reply"];

/** A bed whose threads talk with the shipped Assistant (`guidance/.agents/assistant.md`), the agent the setting `assistant.agent` names as shipped. */
async function bed(global = ""): Promise<TurnBed> {
  const b = await openTurnBed({ answers: [], off: ["rules/unsourced"], global });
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
    // Both storage receipts have arrived, but the first call still holds the thread.
    expect(await b.app.builds.busy()).toBeGreaterThan(0);
    held.open();
    const read = await answered(b, id, "And the second.");
    await b.until("the accepted messages to settle", async () => (await b.app.builds.busy()) === 0);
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

  test("an immediate Stop keeps the first accepted message; failed storage and a closed harness never acknowledge a send", async () => {
    const b = await bed();
    b.model.add({ pieces: [{ hold: b.model.gate() }, { text: "Not given." }] });
    const opened = await b.page<Talk>("POST", "/api/v1/talks", { chat: CHAT, message: "Read the lamp log." });
    const id = opened.body.talk.id;
    const path = `/api/v1/talks/${id}`;
    expect((await b.page("POST", `${path}/stop`)).body).toMatchObject({ stopped: true });
    expect((await b.page<Read>("GET", path)).body.entries).toMatchObject([{ kind: "user", text: "Read the lamp log.", unanswered: true }]);

    // A real write failure on a thread with a readable record must not return that old record as a receipt.
    await b.app.writes.run((db) => db.run("CREATE TEMP TRIGGER refuse_message BEFORE INSERT ON kv WHEN NEW.key LIKE 'talks/%' BEGIN SELECT RAISE(ABORT, 'no room for this message'); END"));
    expect((await b.page("POST", `${path}/messages`, { message: "Lost in storage." })).status).toBe(500);
    await b.app.writes.run((db) => db.run("DROP TRIGGER refuse_message"));
    await b.turns.harness.close();
    expect((await b.page("POST", `${path}/messages`, { message: "Sent too late." })).status).toBe(500);
  }, 60_000);

  test("concurrent identical messages each get their own receipt, in admission order, without blocking another thread", async () => {
    const b = await bed();
    b.model.add({ pieces: [{ hold: b.model.gate() }, { text: "Not given." }] }, { pieces: [{ text: "Other thread." }] });
    const talks = b.turns.talks;
    const { id } = await talks.open(USER, CHAT, "Study the map.");
    await b.until("the map request", () => b.model.requests.length === 1);
    const scope = talks.scopeOf(USER, id)!;
    const lookup = talks.agent.bind(talks);
    const held = b.model.gate();
    let first = true;
    talks.agent = async (at) => {
      if (at.session === id && first) {
        first = false;
        await held.opened;
      }
      return lookup(at);
    };
    const receipts: number[] = [];
    const sends = [1, 2].map((n) => talks.send(scope, "Check the inlet.").then(() => receipts.push(n)));
    const other = await talks.open(USER, null, "A different chart.");
    await answered(b, other.id, "Other thread.");
    expect(receipts).toEqual([]);
    held.open();
    await Promise.all(sends);
    expect(receipts).toEqual([1, 2]);
    expect(await b.turns.harness.talks!.stop(scope)).toBe(true);
    const read = (await b.page<Read>("GET", `/api/v1/talks/${id}`)).body;
    expect(read.entries).toMatchObject(["Study the map.", "Check the inlet.", "Check the inlet."].map((text) => ({ kind: "user", text, unanswered: true })));
  }, 60_000);

  for (const mode of ["steer", "follow-up"]) {
    test(`a restart just after two ${mode} receipts keeps both instructions in order and continues past a committed change once`, async () => {
      const b = await bed(`talk:\n  whileBusy: ${mode}\n`);
      const clock = () => b.turns.store.user(USER).headState(CHAT).state.world.clock;
      const before = clock();
      b.model.add(
        { pieces: [{ call: "tool_use", args: { name: "world_apply", args: { operations: [{ op: "pass_time", minutes: 90, source: { from: "player" } }] } } }] },
        { pieces: [{ hold: b.model.gate() }, { text: "Cut off." }] },
      );
      const opening = "Advance to the night watch.";
      const queued = ["Check the wick first.", "Then count the lamps."];
      const next = "Continue the watch.";
      const { id } = (await b.page<Talk>("POST", "/api/v1/talks", { chat: CHAT, message: opening })).body.talk;
      const path = `/api/v1/talks/${id}`;
      await b.until("the request after the change", () => b.model.requests.length === 2);
      const tools = (read: Read) => read.entries.filter((e) => e.kind === "tool").map(({ call, answer, changes }) => ({ call, answer, changes }));
      const kept = tools((await b.page<Read>("GET", path)).body);
      expect(kept).toMatchObject([{ answer: expect.stringMatching(/\S/), changes: [expect.any(Number)] }]);
      expect(clock()).toBe(before + 90);
      for (const message of queued) expect((await b.page("POST", `${path}/messages`, { message })).status).toBe(202);
      await b.restart();

      const idle = (await b.page<Read>("GET", path)).body;
      expect(idle.talk.run).toBeNull();
      expect(idle.entries.slice(-2)).toMatchObject(queued.map((text) => ({ kind: "user", text, unanswered: true })));
      expect(tools(idle)).toEqual(kept);
      b.model.add({ pieces: [{ text: "Watch complete." }] });
      expect((await b.page("POST", `${path}/messages`, { message: next })).status).toBe(202);
      const read = await answered(b, id, "Watch complete.");
      const ordered = [opening, ...queued, next];
      expect(read.entries.filter((e) => e.kind === "user").map((e) => e.text)).toEqual(ordered);
      const request = b.model.requests.at(-1)!.messages;
      const words = request.filter((m) => m.role === "user").map((m) => typeof m.content === "string" ? m.content : m.content.map((p) => p.type === "text" ? p.text : "").join(""));
      expect(words.filter((text) => ordered.includes(text))).toEqual(ordered);
      expect(request.filter((m) => m.role === "toolResult").map((m) => m.toolCallId)).toEqual([kept[0]!.call]);
      expect(tools(read)).toEqual(kept);
      expect(clock()).toBe(before + 90);
    }, 60_000);
  }

  test("three Assistant helpers finish while a fourth reads a live job beside two other reads; listing does not wait either", async () => {
    const b = await bed();
    const held = b.model.gate();
    b.model.add({ pieces: [{ hold: held }, { text: "Still counting." }] });
    const started = await b.page<ApiRoutes["POST /api/v1/chats/:chat/jobs"]["reply"]>("POST", `/api/v1/chats/${CHAT}/jobs`, { definition: "historian", brief: "Count the storm nights." });
    const job = started.body.job.id;
    await b.until("the historian to start counting", () => b.model.requests.length === 1);
    const fourth = b.model.gate();
    const reports = ["Copper bell.", "Brass lamp.", "Iron latch.", "Watch ongoing."];
    const pieces = ["bell", "lamp", "latch", "watch"].map((name) => ({ name, brief: `Inspect the ${name} at dusk.` }));
    const inspect: Answer = (request): Reply => {
      const sent = JSON.stringify(request.messages);
      const at = pieces.findIndex(({ brief }) => sent.includes(brief));
      if (at < 0) throw new Error("A helper was not given its piece.");
      if (at !== 3) return { pieces: [{ text: reports[at]! }] };
      return { pieces: [
        { hold: fourth },
        { call: "world_query", args: { at: "world" } },
        { call: "tool_use", args: { name: "job_read", args: { job } } },
        { call: "cast_query", args: {} },
      ] };
    };
    b.model.add({ pieces: [{ call: "task", args: { pieces } }] }, inspect, inspect, inspect, inspect, { pieces: [{ text: reports[3]! }] }, { pieces: [{ text: "Inspection complete." }] });
    let done = 0;
    const off = b.turns.harness.live.subscribe({ user: USER, chat: CHAT }, (item) => {
      if (item.type === "event" && item.record.event.kind === "agent_ended" && item.record.event.status === "done") done++;
    });
    const { id } = (await b.page<Talk>("POST", "/api/v1/talks", { chat: CHAT, message: "Inspect the station." })).body.talk;
    await b.until("three pieces to finish before the fourth reads", () => done === 3 && b.model.requests.length === 6);
    off();
    fourth.open();
    const read = await answered(b, id, "Inspection complete.");
    const results = b.model.requests[6]!.messages.filter((m) => m.role === "toolResult");
    expect(results.map((m) => [m.toolName, m.isError])).toEqual([["world_query", false], ["tool_use", false], ["cast_query", false]]);
    expect(JSON.stringify(results[1]!.content)).toContain(job);
    expect(JSON.stringify(results[1]!.content)).toContain("running");
    const task = read.entries.find((e) => e.kind === "tool" && e.tool === "task");
    const answer = task?.kind === "tool" ? task.answer : "";
    for (const report of reports) expect(answer).toContain(report);

    // job_list and the Jobs page take the list path, not the single-job lookup.
    b.model.add({ pieces: [{ call: "tool_use", args: { name: "job_list", args: {} } }] }, { pieces: [{ text: "Listed the watch." }] });
    await b.page("POST", `/api/v1/talks/${id}/messages`, { message: "List the jobs." });
    const listed = await answered(b, id, "Listed the watch.");
    const list = listed.entries.filter((e) => e.kind === "tool").at(-1)!;
    expect(list.answer).toContain(job);
    expect(list.answer).toContain("running");
    const page = await b.page<ApiRoutes["GET /api/v1/jobs"]["reply"]>("GET", `/api/v1/jobs?chat=${CHAT}&state=running`);
    expect(page.body.items).toMatchObject([{ id: job, state: "running" }]);
    expect(held.isOpen).toBe(false);
    await b.page("POST", `/api/v1/jobs/${job}/cancel`);
  }, 60_000);

  test("after restart the Assistant reads a resumed job, a failure, a cancellation and a missing job distinctly", async () => {
    const b = await bed();
    const start = async (brief: string) => {
      const started = await b.page<ApiRoutes["POST /api/v1/chats/:chat/jobs"]["reply"]>("POST", `/api/v1/chats/${CHAT}/jobs`, { definition: "historian", brief });
      expect(started.status).toBe(200);
      return started.body.job.id;
    };
    b.model.add(
      { pieces: [], end: { error: "400: The provider refused the call." } },
      { pieces: [{ hold: b.model.gate() }, { text: "Cancelled." }] },
      { pieces: [{ hold: b.model.gate() }, { text: "Interrupted." }] },
      { pieces: [{ hold: b.model.gate() }, { text: "Counting." }] },
    );
    const failed = await start("Check the ledger.");
    await b.until("the ledger job to fail", async () => (await b.turns.harness.jobs.get(USER, failed))?.state === "failed");
    const cancelled = await start("Check the kitchen.");
    await b.until("the kitchen job to start", () => b.model.requests.length === 2);
    await b.page("POST", `/api/v1/jobs/${cancelled}/cancel`);
    const running = await start("Count the lamps.");
    await b.until("the lamp job to start", () => b.model.requests.length === 3);
    await b.restart();
    await b.until("the same lamp job to resume", () => b.model.requests.length === 4);
    const ids = [running, failed, cancelled, "job-missing"];
    b.model.add({ pieces: ids.map((job) => ({ call: "tool_use", args: { name: "job_read", args: { job } } })) }, { pieces: [{ text: "Checked the four jobs." }] });
    const { id } = (await b.page<Talk>("POST", "/api/v1/talks", { chat: CHAT, message: "Check these four jobs." })).body.talk;
    const read = await answered(b, id, "Checked the four jobs.");
    const results = read.entries.filter((e) => e.kind === "tool");
    expect(results.map((e) => e.error === true)).toEqual([false, false, false, true]);
    for (const [i, state] of ["running", "failed", "cancelled"].entries()) {
      expect(results[i]!.answer).toContain(ids[i]!);
      expect(results[i]!.answer).toContain(state);
    }
    expect(results[3]!.answer).toContain("job-missing");
    expect((await b.page("GET", "/api/v1/jobs/job-missing/record")).status).toBe(404);
    await b.page("POST", `/api/v1/jobs/${running}/cancel`);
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
      { change: changes[0] as number, op: "store.marker", words: "Paused the clock", unitSize: 2, with: changes },
      { change: changes[1] as number, op: "engine.pause", words: null, unitSize: 2, with: [changes[1] as number, changes[0] as number] },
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

test("Assistant edit pages seek a single invocation, preserving the whole unit across calls, branches and repeated Undo", async () => {
  const b = await bed();
  const { talks, store } = b.turns;
  const scope = { user: USER, chat: CHAT, session: "talk-docks" };
  const s = store.user(USER);
  const edit = (key: string, tap: string): ChangeInput => ({ lane: "engine", op: STORE_OPS.value, value: { at: "world", key, value: "east" }, cite: { tap } });
  const call = { id: "shown", call: "same", tool: "write", invocation: "one" };
  const ids = await b.app.writes.run((db) => {
    db.run("INSERT INTO talk (user, id, chat, opened) VALUES (?, ?, ?, 0)", [USER, scope.session, CHAT]);
    s.branchChat({ id: "bay", from: CHAT, map: {} });
    s.addOwnerChanges("bay", [edit("dock", "pier")]);
    const made = s.addOwnerChanges(CHAT, Array.from({ length: 52 }, (_, i) => edit("place" + i, "pier"))).changes.map((c) => c.id);
    talks.keepChanges(db, scope, call.tool, call.call, "one", made.slice(0, 51));
    talks.keepChanges(db, scope, call.tool, call.call, "two", made.slice(51));
    return made;
  });
  const page = talks.changePage(scope, [call], 50);
  expect(page.pages.get(call.id)).toEqual({ ids: ids.slice(0, 50), changeNext: ids[49] });
  expect(page.units.get(ids[0]!)?.members).toEqual(ids);
  expect(talks.changePage(scope, [call], 50, ids[49]).pages.get(call.id)).toEqual({ ids: [ids[50]] });
  expect(talks.changePage(scope, [call], 50, ids[51]).pages.get(call.id)?.changeState).toBe("uncertain");
  expect(talks.changePage(scope, [{ ...call, invocation: undefined, unique: true }], 50).pages.get(call.id)?.changeState).toBe("uncertain");
  expect(talks.changePage(scope, [{ ...call, invocation: undefined, anchor: ids[51] }], 50).pages.get(call.id)?.ids).toEqual([ids[51]!]);
  for (const other of [{ ...scope, session: "talk-fields" }, { ...scope, user: "reader" }, { ...scope, chat: "bay" }]) {
    expect((await talks.undoThread(other, ids[0]!)).changes).toEqual([]);
  }
  await expect(b.app.writes.run((db) => talks.keepChanges(db, scope, call.tool, call.call, "two", [ids[0]!]))).rejects.toThrow();
  // Commit a real write after the worker snapshot, before the writer receives its plan.
  const read = store.readChanges.bind(store);
  store.readChanges = async (user, request) => {
    const plan = await read(user, request);
    await b.app.writes.run(() => s.addOwnerChanges(CHAT, [edit("boat", "race")]));
    return plan;
  };
  try {
    expect(await talks.undoThread(scope, ids[51]!)).toMatchObject({ changes: [], left: [{ code: "changed_since" }] });
    expect(talks.undone(USER, ids).size).toBe(0);
  } finally {
    store.readChanges = read;
  }
  const taken = await talks.undoThread(scope, ids[51]!);
  expect(taken.left).toEqual([]);
  expect(taken.changes).toHaveLength(ids.length);
  expect(s.change(taken.changes[0]!.id)?.value).toMatchObject({ key: "place51" });
  expect((await talks.undoThread(scope, ids[0]!)).changes).toEqual([]);
  expect(talks.changePage(scope, [call], 50).units.get(ids[0]!)?.undone).toBe(true);
  expect(s.ownerChanges("bay")).toHaveLength(1);

  const conflicting = await b.app.writes.run((db) => {
    const made = s.addOwnerChanges(CHAT, [edit("quay", "shore"), edit("inlet", "shore")]).changes.map((c) => c.id);
    talks.keepChanges(db, scope, call.tool, call.call, "three", made);
    s.addOwnerChanges(CHAT, [edit("quay", "later")]);
    return made;
  });
  expect(await talks.undoThread(scope, conflicting[1]!)).toMatchObject({ changes: [], left: [{ code: "changed_since" }] });
  const before = s.ownerChanges(CHAT).length;
  let rolled = 0;
  await expect(b.app.writes.run((db) => {
    rolled = s.addOwnerChanges(CHAT, [edit("jetty", "lost")]).changes[0]!.id;
    talks.keepChanges(db, scope, call.tool, call.call, "four", [rolled], () => { throw new Error("rollback"); });
  })).rejects.toThrow();
  expect(s.ownerChanges(CHAT)).toHaveLength(before);
  expect(talks.madeIn(USER, scope.session, rolled)).toBe(false);
  const large = await b.app.writes.run((db) => {
    const made = s.addOwnerChanges(CHAT, Array.from({ length: 501 }, (_, i) => edit("dock" + i, "large"))).changes;
    talks.keepChanges(db, scope, call.tool, call.call, "large", [made[0]!.id]);
    return made[0]!.id;
  });
  expect(talks.changePage(scope, [{ ...call, invocation: "large" }], 50).pages.get(call.id)).toEqual({ ids: [], changeState: "oversize" });
  expect((await talks.undoThread(scope, large)).changes).toEqual([]);
  await b.app.writes.run((db) => db.run("UPDATE talk_change SET invocation = NULL WHERE change = ?", [ids[0]!]));
  expect(talks.changePage(scope, [{ ...call, invocation: undefined, anchor: ids[0] }], 50).pages.get(call.id)?.changeState).toBe("uncertain");
  await b.app.writes.run((db) => db.run("UPDATE change SET cite = '{' WHERE id = ?", [conflicting[0]!]));
  expect(talks.changePage(scope, [{ ...call, invocation: "three" }], 50).pages.get(call.id)).toEqual({ ids: [], changeState: "malformed" });
  for (const id of conflicting) expect(await talks.undoThread(scope, id)).toMatchObject({ changes: [], left: [{ code: "not_reversible" }] });
});

test("Assistant change metadata rejects a large aggregate or a damaged sibling across calls, including a request for just the healthy id", async () => {
  const b = await bed();
  const { talks, store } = b.turns;
  const scope = { user: USER, chat: CHAT, session: "talk-marsh" };
  const call = { id: "shown", call: "same", tool: "write", invocation: "start" };
  const changes = await b.app.writes.run((db) => {
    db.run("INSERT INTO talk (user, id, chat, opened) VALUES (?, ?, ?, 0)", [USER, scope.session, CHAT]);
    const values = Array.from({ length: 52 }, (_, i): ChangeInput => ({
      lane: "engine", op: STORE_OPS.value, value: { at: "world", key: "bay" + i, value: "x".repeat(900) }, cite: { tap: "marsh" },
    }));
    const ids = store.user(USER).addOwnerChanges(CHAT, values).changes.map((c) => c.id);
    talks.keepChanges(db, scope, call.tool, call.call, call.invocation, ids.slice(0, 51));
    talks.keepChanges(db, scope, call.tool, call.call, "end", ids.slice(51));
    return ids;
  });
  // The first fifty are also in the unit seek. Count the bytes of each record once.
  expect(talks.changePage(scope, [call], 50).pages.get(call.id)?.ids).toHaveLength(50);
  const first = changes[0]!;
  const last = changes.at(-1)!;
  const count = () => store.db.query("SELECT count(*) AS n FROM change").get();
  const before = count();
  await b.app.writes.run((db) => db.run("UPDATE change SET cite = ? WHERE id = ?", [JSON.stringify({ tap: "marsh", padding: "x".repeat(32 * 1024) }), last]));
  expect(talks.changePage(scope, [call], 1).pages.get(call.id)).toEqual({ ids: [], changeNext: first, changeState: "oversize" });
  expect(await talks.undoThread(scope, first)).toMatchObject({ changes: [], left: [{ code: "not_reversible" }] });
  // The two displayed calls together are over budget even before resolving a unit.
  const both = talks.changePage(scope, [call, { ...call, id: "last", invocation: "end" }], 52);
  expect(both.rows.size).toBe(0);
  expect([...both.pages.values()].every((p) => !p.ids.length && p.changeState === "oversize")).toBe(true);
  await b.app.writes.run((db) => db.run("UPDATE change SET cite = '{' WHERE id = ?", [last]));
  expect(talks.changePage(scope, [call], 1).pages.get(call.id)).toEqual({ ids: [], changeNext: first, changeState: "malformed" });
  expect(await talks.undoThread(scope, first)).toMatchObject({ changes: [], left: [{ code: "not_reversible" }] });
  expect(count()).toEqual(before);
});

test("Assistant Undo checks later writes within the same turn and leaves an unrelated group reversible", async () => {
  const b = await bed();
  const { talks, store } = b.turns;
  const s = store.user(USER);
  const scope = { user: USER, chat: CHAT, session: "talk-inlet" };
  const set = (key: string, group: string): ChangeInput => ({
    lane: "engine", op: STORE_OPS.value, value: { at: "world", key, value: "east", group },
  });
  const ids = await b.app.writes.run((db) => {
    db.run("INSERT INTO talk (user, id, chat, opened) VALUES (?, ?, ?, 0)", [USER, scope.session, CHAT]);
    const turn = play(s, CHAT, "inlet", "Inlet", 1, [
      set("quay", "piers"), set("dock", "piers"), set("creek", "water"), set("brook", "water"), set("quay", "later"),
    ]);
    const made = s.changes(turn.id).map((r) => r.id);
    talks.keepChanges(db, scope, "write", "places", "start", made.slice(0, 4));
    return made;
  });
  const result = await talks.undoThread(scope, ids[1]!);
  expect(result).toMatchObject({ changes: [], left: [{ code: "changed_since" }] });
  expect(s.ownerChanges(CHAT)).toHaveLength(0);
  expect((await talks.undoThread(scope, ids[2]!)).changes).toHaveLength(2);
  expect(s.ownerChanges(CHAT)).toHaveLength(2);
  expect(talks.undone(USER, ids)).toEqual(new Set(ids.slice(2, 4)));
});

test("a synchronous Assistant admission failure releases the temporary live reader", async () => {
  const b = await bed();
  const { harness, talks } = b.turns;
  const { live } = b.app;
  const follow = live.follow.bind(live);
  const talk = harness.talk!;
  let active = 0;
  live.follow = (chat, reader) => {
    const subscription = follow(chat, reader);
    const stop = subscription.stop.bind(subscription);
    active++;
    subscription.stop = () => { active--; stop(); };
    return subscription;
  };
  harness.talk = () => { throw new Error("admission"); };
  try {
    await expect(talks.send({ user: USER, chat: CHAT, session: "talk-marsh" }, "test")).rejects.toThrow("admission");
    expect(active).toBe(0);
  } finally {
    live.follow = follow;
    harness.talk = talk;
  }
});

async function reviewBed(global = "") {
  const b = await bed(global);
  const { talks, store } = b.turns;
  const s = store.user(USER);
  const scope = { user: USER, chat: CHAT, session: "talk-wharf" };
  const call = { id: "display", call: "same", tool: "write", invocation: "one" };
  await b.app.writes.run((db) => db.run("INSERT INTO talk (user,id,chat,opened) VALUES (?,?,?,1)", [USER, scope.session, CHAT]));
  const write = (changes: ChangeInput[], invocation = call.invocation) => b.app.writes.run((db) => {
    const ids = s.addOwnerChanges(CHAT, changes).changes.map((c) => c.id);
    talks.keepChanges(db, scope, call.tool, call.call, invocation, ids);
    return ids;
  });
  return { b, talks, store, s, scope, call, write };
}

const field = (value: string, key = "dock"): ChangeInput => ({ lane: "engine", op: STORE_OPS.value, value: { at: "world", key, value } });
const payment = (amount: number) => engine(...asUnit(posting([{ account: "acct_wren", amount: -amount }, { account: "economy.external:market", amount }], { memo: "Ferry", kind: "payment" })));

for (const prune of [false, true]) test("storage review distinct payment invocations, pruned = " + prune, async () => {
  const { b, talks, s, scope, call, write } = await reviewBed();
  const first = await write(payment(10));
  const second = await write(payment(10), "two");
  if (prune) await b.app.writes.run((db) => db.run("DELETE FROM talk_change WHERE change = ?", [second[0]!]));
  const page = talks.changePage(scope, [call], 50);
  const result = await talks.undoThread(scope, first[0]!);
  expect(result.changes.length).toBe(prune ? 0 : 2);
  expect(s.ownerChanges(CHAT)).toHaveLength(prune ? 4 : 6);
  if (!prune) {
    expect(page.units.get(first[0]!)?.members).toEqual(first);
    expect(talks.changePage(scope, [{ ...call, invocation: "two" }], 50).units.get(second[0]!)?.undone).toBe(false);
  }
});

test("storage review journal follows each posting inside a deliberate tap", async () => {
  const { talks, s, scope, write } = await reviewBed();
  const ids = await write([...payment(10), ...payment(20)].map((c) => ({ ...c, cite: { tap: "ride" } })));
  const done = await talks.undoThread(scope, ids[0]!);
  expect(done.changes).toHaveLength(4);
  const journal = done.changes.map(({ id }) => s.change(id)!).filter((c) => c.op === "economy.txn");
  expect(journal.map((c) => c.value)).toMatchObject([{ data: { lines: [{ amount: 20 }] } }, { data: { lines: [{ amount: 10 }] } }]);
});

test("storage review never restores a hidden swipe", async () => {
  const { b, talks, s, scope } = await reviewBed();
  const id = await b.app.writes.run((db) => {
    play(s, CHAT, "m1", "First", 1, [field("A")]);
    const end = play(s, CHAT, "m2", "Second", 2, [field("C")]);
    const id = s.changes(end.id)[0]!.id;
    talks.keepChanges(db, scope, "write", "call", "one", [id]);
    play(s, CHAT, "m1", "Other", 3, [field("B")], { target: "m1" });
    s.sync(CHAT, shown(["m1", "Other", 3], ["m2", "Second", 2]));
    return id;
  });
  expect(s.headState(CHAT).state.values?.dock).toBe("C");
  const undo = await talks.undoThread(scope, id);
  expect(undo.changes).toHaveLength(0);
  expect(s.headState(CHAT).state.values?.dock).toBe("C");
});

for (const placement of ["same", "later", "owner", "marker"]) test("storage review later equal writes " + placement, async () => {
  const { b, talks, s, scope } = await reviewBed();
  const note = (text: string): ChangeInput => ({ lane: "story", op: STORE_OPS.note, value: { at: "world", text } });
  const marker = (to: boolean): ChangeInput => ({ lane: "engine", op: STORE_OPS.marker, value: { kind: "time", control: "pause", scope: { all: true }, to } });
  const first = placement === "marker" ? marker(true) : note("B");
  const later = placement === "marker" ? [marker(false), marker(true)] : [note("C"), note("B")];
  const id = await b.app.writes.run((db) => {
    const original = play(s, CHAT, "m1", "First", 1, [first, ...(placement === "same" ? later : [])]);
    const id = s.changes(original.id)[0]!.id;
    talks.keepChanges(db, scope, "write", "call", "one", [id]);
    if (placement === "owner") s.addOwnerChanges(CHAT, later);
    else if (placement !== "same") play(s, CHAT, "m2", "Next", 2, later);
    return id;
  });
  expect(await talks.undoThread(scope, id)).toMatchObject({ changes: [], left: [{ code: "changed_since" }] });
});

test("storage review private writes in another reality do not conflict", async () => {
  const { b, talks, s, scope, write } = await reviewBed();
  await b.app.writes.run(() => {
    const root = play(s, CHAT, "m1", "First", 1, []);
    play(s, CHAT, "m2", "Fork", 2, [{ lane: "engine", op: STORE_OPS.realityOpen, value: { name: "Other", from: { reality: FIRST_REALITY, turn: root.id } } }]);
  });
  const ids = await write([field("A")]);
  await write([{ ...field("B"), reality: "r2" }], "two");
  expect((await talks.undoThread(scope, ids[0]!)).changes).toHaveLength(1);
});

for (const broken of ["reports", "told", "undoes"]) test("storage review invalid " + broken + " cannot authorize Undo", async () => {
  const { b, talks, scope, write } = await reviewBed();
  const [id] = await write([field("C")]);
  await b.app.writes.run((db) => {
    if (broken === "undoes") db.run("UPDATE change SET cite = ? WHERE id = ?", [JSON.stringify({ undoes: String(id) }), id!]);
    else db.run(`UPDATE change SET ${broken} = ? WHERE id = ?`, [broken === "reports" ? "{" : "{}", id!]);
  });
  expect((await talks.undoThread(scope, id!)).changes).toHaveLength(0);
});

test("storage review a malformed reversal cannot be bypassed from its original", async () => {
  const { b, talks, scope, write, s } = await reviewBed();
  const [id] = await write([field("C")]);
  await b.app.writes.run(() => s.addOwnerChanges(CHAT, [{ ...field("D", "other"), cite: { undoes: String(id) } }]));
  expect((await talks.undoThread(scope, id!)).changes).toHaveLength(0);
  expect(s.ownerChanges(CHAT)).toHaveLength(2);
});

test("storage review late link cannot recreate forgotten origins or receipts", async () => {
  const { b, s, talks, scope } = await reviewBed();
  const id = await b.app.writes.run((db) => {
    db.run("DELETE FROM talk WHERE user = ? AND id = ?", [USER, scope.session]);
    return s.addOwnerChanges(CHAT, [field("x")]).changes[0]!.id;
  });
  let kept = false;
  await expect(b.app.writes.run((db) => talks.keepChanges(db, scope, "write", "same", "late", [id], () => { kept = true; }))).rejects.toThrow();
  expect(kept).toBe(false);
  expect(talks.madeIn(USER, scope.session, id)).toBe(false);
});

test("storage review abort after preparation prevents Undo", async () => {
  const { talks, store, scope, write, s } = await reviewBed();
  const [id] = await write([field("C")]);
  const controller = new AbortController();
  const read = store.readChanges.bind(store);
  store.readChanges = async (user, request) => {
    const plan = await read(user, request);
    controller.abort();
    return plan;
  };
  try {
    await expect(talks.undoThread(scope, id!, controller.signal)).rejects.toThrow();
    expect(s.ownerChanges(CHAT)).toHaveLength(1);
  } finally {
    store.readChanges = read;
  }
});

test("storage review only the live scope can link its target, including explicit chatless writes", async () => {
  const { b, talks, s, scope } = await reviewBed();
  const free = { user: USER, session: "free" };
  const id = await b.app.writes.run((db) => {
    s.branchChat({ id: "bay", from: CHAT, map: {} });
    db.run("INSERT INTO talk (user,id,opened) VALUES (?,?,1)", [USER, free.session]);
    return s.addOwnerChanges("bay", [field("D")]).changes[0]!.id;
  });
  for (const bad of [scope, { ...free, chat: "bay" }, { ...scope, turn: "stale" }]) {
    await expect(b.app.writes.run((db) => talks.keepChanges(db, bad, "write", "same", "one", [id]))).rejects.toThrow();
  }
  const controller = new AbortController();
  await expect(b.app.writes.run((db) => talks.keepChanges(db, free, "write", "same", "one", [id], () => {
    controller.abort();
  }, controller.signal))).rejects.toThrow();
  expect(talks.madeIn(USER, free.session, id)).toBe(false);
  await b.app.writes.run((db) => talks.keepChanges(db, free, "write", "same", "one", [id]));
  expect((await talks.undoThread(free, id)).changes).toHaveLength(1);
});

test("storage review cancellation before handoff or in the queue refuses, cancellation after commit keeps its result", async () => {
  const { b, talks, scope, write, s, store } = await reviewBed();
  const [id] = await write([field("C")]);
  const queue = b.app.writes;
  const run = queue.run.bind(queue);
  const read = store.readChanges.bind(store);
  let reads = 0;
  store.readChanges = async (user, request) => {
    reads++;
    return read(user, request);
  };
  try {
    await expect(talks.undoThread(scope, id!, AbortSignal.abort())).rejects.toThrow();
    expect(reads).toBe(0);
    for (const after of [false, true]) {
      const controller = new AbortController();
      queue.run = async <T>(work: (db: Database) => T, label?: string) => {
        const result = await run((db) => {
          if (!after) controller.abort();
          return work(db);
        }, label);
        if (after) controller.abort();
        return result;
      };
      const answer = talks.undoThread(scope, id!, controller.signal);
      if (after) expect((await answer).changes).toHaveLength(1);
      else await expect(answer).rejects.toThrow();
      expect(s.ownerChanges(CHAT)).toHaveLength(after ? 2 : 1);
    }
  } finally {
    queue.run = run;
    store.readChanges = read;
  }
});

test("storage review an ended job and a colliding thread cannot claim a receipt", async () => {
  const { b, talks, scope, s } = await reviewBed();
  const id = await b.app.writes.run((db) => {
    db.run("INSERT INTO own_job (user, session, job, gate, started) VALUES (?, ?, 'ferry', 1, 1)", [USER, scope.session]);
    db.run("INSERT INTO job (user,id,chat,state,value) VALUES (?, 'ferry', ?, 'running', '{}')", [USER, CHAT]);
    return s.addOwnerChanges(CHAT, [field("C")]).changes[0]!.id;
  });
  let kept = false;
  const attach = () => b.app.writes.run((db) => talks.keepChanges(db, scope, "write", "same", "one", [id], () => { kept = true; }));
  await expect(attach()).rejects.toThrow();
  await b.app.writes.run((db) => {
    db.run("DELETE FROM talk WHERE user = ? AND id = ?", [USER, scope.session]);
    db.run("UPDATE job SET ended = 3 WHERE user = ? AND id = 'ferry'", [USER]);
  });
  await expect(attach()).rejects.toThrow();
  expect(kept).toBe(false);
  expect(talks.madeIn(USER, scope.session, id)).toBe(false);
});

test("storage review bounds the generated inversion in the worker", async () => {
  const { b, talks, s, scope, write, store } = await reviewBed();
  await b.app.writes.run(() => s.addOwnerChanges(CHAT, [field("x".repeat(80000))]));
  const ids = await write([field("y")]);
  const plan = await store.readChanges(USER, { kind: "undo", chat: CHAT, members: ids, limits: await talks.limits(scope) });
  expect(plan).toMatchObject({ kind: "undo", plan: { inputs: [], outcomes: [], left: [{ values: { reason: "oversize" } }] } });
  expect((await talks.undoThread(scope, ids[0]!)).changes.length).toBe(0);
  expect(s.ownerChanges(CHAT)).toHaveLength(2);
});

test("storage review effective Assistant and harness limits control projection", async () => {
  const b = await bed("assistant:\n  changePage: 2\n  changeMembers: 3\n  changeBytes: 1024\ntalk:\n  entriesPage: 4\n");
  const { talks, store } = b.turns;
  const scope = { user: USER, chat: CHAT, session: "talk-shore" };
  expect(await talks.limits(scope)).toEqual({ page: 2, members: 3, bytes: 1024, entries: 4 });
  const id = await b.app.writes.run((db) => {
    db.run("INSERT INTO talk (user,id,chat,opened) VALUES (?,?,?,1)", [USER, scope.session, CHAT]);
    const change = store.user(USER).addOwnerChanges(CHAT, [field("x".repeat(1500))]).changes[0]!.id;
    talks.keepChanges(db, scope, "write", "same", "one", [change]);
    return change;
  });
  expect((await talks.undoThread(scope, id)).changes).toHaveLength(0);
});

test("storage review independent large records continue between units", async () => {
  const { talks, scope, call, write } = await reviewBed();
  const ids = await write([field("x".repeat(40000)), field("y".repeat(40000), "other")]);
  expect(talks.changePage(scope, [call], 50).pages.get(call.id)).toMatchObject({ ids: [ids[0]], changeNext: ids[0] });
  expect(talks.changePage(scope, [call], 50, ids[0]).pages.get(call.id)?.ids).toEqual([ids[1]!]);
});

test("storage review link metadata cannot fan out beyond the byte allowance", async () => {
  const { b, talks, s, scope, call, write } = await reviewBed();
  const ids = await write(Array.from({ length: 52 }, (_, i) => ({ ...field("C", "dock" + i), cite: { tap: "pier" } })));
  await b.app.writes.run((db) => db.run("UPDATE talk_change SET tool = ? WHERE talk = ? AND change <> ?", ["x".repeat(1800), scope.session, ids[0]!]));
  expect(talks.changePage(scope, [call], 1).pages.get(call.id)).toMatchObject({ ids: [], changeState: "oversize" });
  expect((await talks.undoThread(scope, ids[0]!)).changes).toHaveLength(0);
  expect(s.ownerChanges(CHAT)).toHaveLength(52);
});

test("storage review the page counts unlinked calls and receipt bytes, then continues a proven unit by display bytes", async () => {
  const { b, scope, call, write } = await reviewBed("assistant:\n  changeBytes: 6500\ntalk:\n  entriesPage: 3\n");
  const ids = await write(Array.from({ length: 50 }, (_, i) => ({ ...field("C", "k" + i), cite: { tap: "pier" } })));
  const api = b.turns.harness.talks!;
  const get = api.get;
  const read = api.read;
  let limit: number | undefined;
  const entry = { kind: "tool" as const, at: 1, agent: { id: "assistant", definition: "assistant" }, arguments: {}, tool: call.tool };
  api.get = async () => ({ session: scope.session, chat: CHAT, agent: "assistant", opened: 1, last: 1, first: "", state: "open" });
  api.read = async (_, page) => {
    limit = page?.limit;
    return { entries: [
      { ...entry, id: "long", call: "none", answer: "海".repeat(6500) },
      { ...entry, id: call.id, call: call.call, answer: JSON.stringify({ receipt: { changes: ids } }) },
      { ...entry, id: "oversized", call: "海".repeat(3000), answer: "" },
    ] };
  };
  const page = async (query: string) => {
    const { body } = await b.page<Read>("GET", "/api/v1/talks/" + scope.session + "?limit=99999" + query);
    const shown = body.entries[1]!;
    if (shown.kind !== "tool") throw new Error("tool");
    return shown;
  };
  try {
    expect((await page("")).changeState).toBe("pending");
    expect(limit).toBe(3);
    const first = await page("&changeEntry=" + call.id);
    expect(first.worded[0]?.unitSize).toBe(50);
    expect(first.changes.length).toBeLessThan(50);
    expect(first.changeNext).toBe(first.changes.at(-1));
    expect(Buffer.byteLength(JSON.stringify(first.worded))).toBeLessThan(6500);
    const next = await page("&changeEntry=" + call.id + "&changeAfter=" + first.changeNext);
    expect([...first.changes, ...next.changes]).toEqual(ids);
    expect(next.worded[0]?.unitSize).toBe(50);
    const isolated = await b.page<Read>("GET", "/api/v1/talks/" + scope.session + "?changeEntry=oversized");
    expect(isolated.body.entries[2]).toMatchObject({ changeState: "oversize", changes: [] });
    const continued = await b.page<Read>("GET", "/api/v1/talks/" + scope.session + "?changeEntry=oversized&changeAfter=" + ids[0]);
    expect(continued.body.entries[2]).toMatchObject({ changeState: "oversize", changes: [] });
  } finally {
    api.get = get;
    api.read = read;
  }
});

test("storage review a single invocation with conflicting call evidence is unavailable", async () => {
  const { b, talks, s, scope, call, write } = await reviewBed();
  const ids = await write(payment(10));
  await b.app.writes.run((db) => db.run("UPDATE talk_change SET call = 'other' WHERE change = ?", [ids[1]!]));
  expect(talks.changePage(scope, [call], 50).pages.get(call.id)).toEqual({ ids: [], changeState: "uncertain" });
  for (const id of ids) expect((await talks.undoThread(scope, id)).changes).toHaveLength(0);
  expect(s.ownerChanges(CHAT)).toHaveLength(2);
});

test("storage review repeated writes to shared story fields conflict across realities", async () => {
  const { b, talks, s, scope, write } = await reviewBed();
  await b.app.writes.run(() => {
    const root = play(s, CHAT, "m1", "First", 1, []);
    play(s, CHAT, "m2", "Fork", 2, [{ lane: "engine", op: STORE_OPS.realityOpen, value: { name: "Other", from: { reality: FIRST_REALITY, turn: root.id } } }]);
  });
  const horizon: ChangeInput = { lane: "story", op: "story.horizon", value: { list: ["loft"] } };
  const ids = await write([horizon]);
  await write([{ ...horizon, reality: "r2" }], "two");
  expect(await talks.undoThread(scope, ids[0]!)).toMatchObject({ changes: [], left: [{ code: "changed_since" }] });
  expect(s.ownerChanges(CHAT)).toHaveLength(2);
});

test("storage review on an unchanged swipe the inverse includes the applied turn prefix", async () => {
  const { b, talks, s, scope } = await reviewBed();
  const id = await b.app.writes.run((db) => {
    play(s, CHAT, "m1", "First", 1, [field("A")]);
    const end = play(s, CHAT, "m2", "Second", 2, [field("B"), field("C")]);
    const id = s.changes(end.id)[1]!.id;
    talks.keepChanges(db, scope, "write", "call", "one", [id]);
    return id;
  });
  expect((await talks.undoThread(scope, id)).changes).toHaveLength(1);
  expect(s.headState(CHAT).state.values?.dock).toBe("B");
});

for (const move of ["stage", "scale", "incoming", "outgoing"]) test("destination protection " + move, async () => {
  const { b, s, talks, scope, write } = await reviewBed();
  const stage = (to: string, since: number) => engine({ type: "stage", track: "errand", to, since })[0]!;
  const scale = (to: number, scene = false): ChangeInput => ({ lane: "engine", op: STORE_OPS.marker,
    value: { kind: "time", control: "scale", scope: scene ? { sceneType: "town" } : { all: true }, to } });
  const first = move === "stage" ? stage("done", 2) : move === "scale" ? scale(2) : engine(make("lantern", "Lantern", "wren"))[0]!;
  if (move === "stage") await b.app.writes.run(() => s.addOwnerChanges(CHAT, [stage("asked", 1)]));
  const [id] = await write([first]);
  const later = move === "stage" ? [stage("asked", 3), stage("done", 4)] : move === "scale" ? [scale(3, true), scale(2, true)] :
    engine({ type: "link", rel: "knows", from: move === "incoming" ? "wren" : "lantern", to: move === "incoming" ? "lantern" : "wren" });
  await b.app.writes.run(() => s.addOwnerChanges(CHAT, later));
  const before = s.ownerChanges(CHAT);
  expect(before.every((c) => c.applied)).toBe(true);
  expect(await talks.undoThread(scope, id!)).toMatchObject({ changes: [], left: [{ code: "changed_since" }] });
  expect(s.ownerChanges(CHAT)).toEqual(before);
  expect(s.undoPreview(id!)).toMatchObject({ ops: [], left: [{ code: "changed_since" }] });
});

for (const damage of ["value", "reports", "told"]) test("invalid stored member blocks both siblings " + damage, async () => {
  const { b, s, talks, scope, write, call } = await reviewBed();
  const ids = await write([field("one"), field("two", "other")].map((c) => ({ ...c, cite: { tap: "quay" } })));
  await b.app.writes.run((db) => db.run(`UPDATE change SET ${damage} = ? WHERE id = ?`,
    [damage === "value" ? JSON.stringify({ key: "other", value: "two" }) : "[null]", ids[1]!]));
  const before = s.ownerChanges(CHAT);
  const page = talks.changePage(scope, [call], 1).pages.get(call.id);
  const result = await talks.undoThread(scope, ids[0]!);
  expect(result.changes).toHaveLength(0);
  expect(page).toMatchObject({ changeState: "malformed", ids: [] });
  expect((await talks.undoThread(scope, ids[1]!)).changes).toHaveLength(0);
  expect(s.undoPreview(ids[0]!).ops).toEqual([]);
  expect(s.ownerChanges(CHAT)).toEqual(before);
});

for (const route of ["job", "all", "gm", "mixed", "forgotten"]) test("owner payment origin " + route, async () => {
  const { b, s, talks, scope, write } = await reviewBed();
  const job = { id: "ferry", scope: { ...scope, session: "pier" }, state: "running", started: 1, startedBy: "user", agent: "assistant", brief: "", usage: {} };
  const ids = await b.app.writes.run((db) => {
    db.run("INSERT INTO own_job (user, session, job, gate, started) VALUES (?, ?, ?, 1, 1)", [USER, job.scope.session, job.id]);
    db.run("INSERT INTO job (user,id,chat,state,value) VALUES (?, ?, ?, 'running', ?)", [USER, job.id, CHAT, JSON.stringify(job)]);
    const inputs = payment(10).map((c) => route === "gm" || route === "mixed" ? { ...c, cite: { tap: "crossing" } } : c);
    const made = s.addOwnerChanges(CHAT, inputs).changes.map((c) => c.id);
    talks.keepChanges(db, job.scope, "write", "same", "two", made);
    db.run("UPDATE job SET state='done',ended=2,value=? WHERE user=? AND id=?", [JSON.stringify({ ...job, state: "done", ended: 2 }), USER, job.id]);
    return made;
  });
  const other = await write(payment(10).map((c) => route === "mixed" ? { ...c, cite: { tap: "crossing" } } : c));
  const ops = ownerJobOps(b.turns);
  const preview = await ops.changes(USER, job.id);
  const expected = s.undoPreview(ids[0]!);
  if (route === "forgotten") {
    const queue = b.app.writes;
    const run = queue.run.bind(queue);
    queue.run = async <T>(work: (db: Database) => T, label?: string) => run((db) => {
      db.run("DELETE FROM own_job WHERE user = ? AND job = ?", [USER, job.id]);
      return work(db);
    }, label);
    try {
      expect((await ops.undoChange(USER, job.id, String(ids[0]))).recorded).toEqual([]);
      expect(s.ownerChanges(CHAT)).toHaveLength(4);
    } finally {
      queue.run = run;
    }
    return;
  }
  if (route === "mixed") {
    expect(preview.changes[0]?.together).toEqual([]);
    expect(preview.changes[0]?.undo.ops).toEqual([]);
    expect(expected.ops).toEqual([]);
    expect((await ops.undoAll(USER, job.id)).recorded).toEqual([]);
    expect((await b.app.writes.run(() => s.undo(ids[0]!))).changes).toEqual([]);
    expect((await talks.undoThread(scope, other[0]!)).changes).toEqual([]);
    expect(s.ownerChanges(CHAT)).toHaveLength(4);
    return;
  }
  const count = route === "gm" ? (await b.app.writes.run(() => s.undo(ids[0]!))).changes.length :
    (await (route === "all" ? ops.undoAll(USER, job.id) : ops.undoChange(USER, job.id, String(ids[0])))).recorded.length;
  expect(count).toBe(2);
  expect(expected.ops).toHaveLength(2);
  expect(preview.changes[0]?.together).toEqual([String(ids[1])]);
  expect(preview.changes[0]?.undo.ops).toHaveLength(2);
  expect(s.ownerChanges(CHAT)).toHaveLength(6);
  expect(talks.undone(USER, other).size).toBe(0);
  expect((await talks.undoThread(scope, other[0]!)).changes).toHaveLength(2);
});

test("normalized stored inputs keep valid changes and independent destinations actionable", async () => {
  const { b, talks, scope, s, write } = await reviewBed();
  const reality = await b.app.writes.run(() => {
    const root = play(s, CHAT, "m1", "Pier", 1, []);
    const fork = play(s, CHAT, "m2", "Wharf", 2, [{ lane: "engine", op: STORE_OPS.realityOpen,
      value: { name: "Inlet", from: { reality: FIRST_REALITY, turn: root.id } } }]);
    return s.changes(fork.id)[0]!.id;
  });
  expect(s.checkedMembers([reality])).toHaveLength(1);
  const [id] = await write([field("east")]);
  await b.app.writes.run((db) => db.run("UPDATE change SET source='invented' WHERE id=?", [id!]));
  expect(s.checkedMembers([id!])?.[0]?.source).toBe("improvised");
  expect((await talks.undoThread(scope, id!)).changes).toHaveLength(1);

  const tick = (sceneType: string, to: number): ChangeInput => ({ lane: "engine", op: STORE_OPS.marker,
    value: { kind: "time", control: "tick", scope: { sceneType }, to } });
  await b.app.writes.run(() => s.addOwnerChanges(CHAT, [tick("town", 1)]));
  const [clock] = await write([tick("town", 3)], "two");
  await b.app.writes.run(() => s.addOwnerChanges(CHAT, [tick("road", 3)]));
  expect((await talks.undoThread(scope, clock!)).changes).toHaveLength(1);
});

test("owner controls with separate taps preserve their precise transfer groups", async () => {
  const { b, s } = await reviewBed();
  const pay = (tap: string) => b.app.writes.run(() => s.addOwnerChanges(CHAT, payment(10).map((c) => ({ ...c, cite: { tap } }))).changes);
  const first = await pay("pier");
  const second = await pay("quay");
  expect(s.undoPreview(first[0]!.id).ops).toHaveLength(2);
  expect((await b.app.writes.run(() => s.undo(first[0]!.id))).changes).toHaveLength(2);
  expect(s.undoPreview(second[0]!.id).ops).toHaveLength(2);
});

test("destination protection keeps independent relation endpoints actionable", async () => {
  const { b, s, talks, scope, write } = await reviewBed();
  const [id] = await write(engine({ type: "link", from: "wren", rel: "knows", to: "cellar" }));
  await b.app.writes.run(() => play(s, CHAT, "m1", "Market", 1, engine({ type: "link", from: "wren", rel: "knows", to: "market_square" })));
  expect((await talks.undoThread(scope, id!)).changes).toHaveLength(1);
  const links = s.headState(CHAT).state.world.entities.wren!.relations;
  expect(links.some((r) => r.type === "knows" && r.to === "market_square")).toBe(true);
  expect(links.some((r) => r.type === "knows" && r.to === "cellar")).toBe(false);
});

test("mounted native item Undo checks links inside the writer and keeps a linked tap whole", async () => {
  const b = await openTurnBed({ answers: [], off: ["rules/unsourced"] });
  beds.push(b);
  await playsWorld(b, STARTER_WORLDS.modern_slice_of_life("harbour", "Harbour"));
  const s = b.turns.store.user(USER);
  const scope = { user: USER, chat: CHAT, session: "talk-dock" };
  await b.app.writes.run((db) => db.run("INSERT INTO talk (user,id,chat,opened) VALUES (?,?,?,1)", [USER, scope.session, CHAT]));
  const path = `/api/v1/chats/${CHAT}`;
  const fix = async (fix: object) => {
    const reply = await b.page<{ applied: boolean; undo: string }>("POST", path + "/taps", { kind: "fix", fix });
    expect(reply.body.applied).toBe(true);
    return reply.body.undo;
  };
  const label = (item: string, name: string) => ({ do: "label", item, name });
  const take = (id: string) => b.page<{ applied: boolean }>("POST", path + "/edits/" + id + "/undo");
  const first = await fix({ things: [label("pov_keys", "Spare"), label("pov_phone", "Handset")], label: "First" });
  await fix({ thing: label("pov_keys", "Ring") });
  expect((await take(first)).body.applied).toBe(true);
  expect((await take(first)).body.applied).toBe(false);
  const entities = () => s.headState(CHAT).state.world.entities;
  expect([entities().pov_keys?.name, entities().pov_phone?.name]).toEqual(["Ring", "Phone"]);
  const linked = await fix({ things: [label("pov_keys", "Spare"), label("pov_phone", "Handset")], label: "Second" });
  const ids = s.ownerChanges(CHAT).slice(-2).map((c) => c.id);
  const rows = s.ownerChanges(CHAT);
  const queue = b.app.writes;
  const run = queue.run.bind(queue);
  queue.run = async <T>(work: (db: Database) => T, name?: string) => run((db) => {
    if (name === "undoing an edit of yours") b.turns.talks.keepChanges(db, scope, "edit", "one", "unit", ids);
    return work(db);
  }, name);
  try {
    expect((await take(linked)).body.applied).toBe(false);
  } finally {
    queue.run = run;
  }
  expect(s.ownerChanges(CHAT)).toEqual(rows);
  expect((await b.turns.talks.undoThread(scope, ids[1]!)).changes).toHaveLength(2);
  expect([entities().pov_keys?.name, entities().pov_phone?.name]).toEqual(["Ring", "Phone"]);
  expect((await take(linked)).body.applied).toBe(false);
});
