// The Assistant's `gm_desk` family, what the user does on the GM page: a talk of a chat and a talk of no chat each find the tools in
// their family; the reads give the GM view at once, everything as it stands; each write is one
// edit of his with an Undo that a receipt names and `gm_edit_undo` takes. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { Command } from "../../src/turn/effects";
import { inventedWorld } from "../store/fixtures";
import { CHAT, USER, openTurnBed, playsWorld, type TurnBed } from "../turn/bed";
import { bindDesk, dataOf, linesOf, TALK_OF_CHAT, TALK_OF_NONE, talkOffer } from "./talk";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const TOOLS = ["gm_read", "gm_edits_list", "gm_edit", "gm_edit_undo", "gm_time", "gm_routine_change", "gm_marker"];

async function bed(): Promise<TurnBed & { desk: Awaited<ReturnType<typeof bindDesk>> }> {
  const b = await openTurnBed({ answers: [] });
  beds.push(b);
  await playsWorld(b, inventedWorld());
  return Object.assign(b, { desk: await bindDesk(b) });
}

/** The receipt a write's answer kept for the page. */
function receiptOf(result: { details?: unknown } | undefined): { changed: string[]; changes: number[] } {
  return (result?.details as { receipt: { changed: string[]; changes: number[] } }).receipt;
}

test("a talk of a chat and a talk of no chat each find every tool of the GM page in the gm_desk family; a thread of no chat is told to name a chat", async () => {
  const b = await bed();
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    for (const name of TOOLS) expect(offer.family(name)).toBe("gm_desk");
  }
  const lost = await (await talkOffer(b, TALK_OF_NONE)).call("gm_edits_list");
  expect(lost?.error).toBeDefined();
  expect(linesOf(lost)[0]).toContain("works on a chat");
});

test("the GM view is read at once, as is what the chat plays by", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const own = await offer.call("gm_read", { part: "own_values" });
  expect(own?.error).toBeUndefined();
  expect(dataOf(own)[0]).toMatchObject({ part: "own_values", value: { world: true, realism: { levels: { gear: 1 } } } });

  const outline = await offer.call("gm_read");
  expect(outline?.error).toBeUndefined();
  expect((dataOf(outline)[0] as { value: { part: string }[] }).value.map((p) => p.part)).toEqual(expect.arrayContaining(["roster", "entities", "money", "tracks", "orgs", "edits"]));
  const page = await b.page<{ value: unknown }>("GET", `/api/v1/chats/${CHAT}/gm/parts/entities?id=bram`);
  const person = await offer.call("gm_read", { part: "entities", id: "bram" });
  expect(dataOf(person)[0]).toMatchObject({ part: "entities", id: "bram", value: page.body.value });
  const name = await offer.call("gm_read", { part: "entities", id: "bram", path: "/0/name" });
  expect(dataOf(name)[0]).toMatchObject({ at: "/0/name", value: "Bram" });
  const roster = await offer.call("gm_read", { part: "roster", from: 1, limit: 2 });
  expect(dataOf(roster)[0]).toMatchObject({ from: 1, to: 3 });
  expect(linesOf(roster)[0]).toContain("read on with `from` 3");
  const nothing = await offer.call("gm_read", { part: "entities", id: "bram", path: "/0/nowhere" });
  expect(nothing?.error).toBeDefined();
  expect(linesOf(nothing)[0]).toContain("Nothing is at /0/nowhere");
  // The minds are the cast record's in this build: the service says so, in its words.
  const minds = await offer.call("gm_read", { part: "minds" });
  expect(minds?.error).toBeDefined();
  expect(linesOf(minds)[0]).toContain("Cast page");
});

test("an edit of the GM page is one edit with an Undo: set, spawn and a money correction applied, listed, read back and taken back", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const edit = await offer.call("gm_edit", { ops: [{ op: "set", entity: "bram", field: "description", value: "Keeps the inn, and the peace." }, { op: "spawn", kind: "character", name: "Pip", id: "pip" }, { op: "adjust", account: "acct_wren", cents: 500 }] });
  expect(edit?.error).toBeUndefined();
  const { undo } = dataOf(edit)[0] as { undo: string };
  expect(linesOf(edit)[0]).toContain(`its Undo is ${undo}`);
  const receipt = receiptOf(edit);
  expect(receipt.changed).toEqual([`edit ${undo}`]);
  expect(receipt.changes.length).toBeGreaterThan(0);

  const read = async (id: string) => (dataOf(await offer.call("gm_read", { part: "entities", id }))[0] as { value: unknown[] }).value;
  expect(JSON.stringify(await read("bram"))).toContain("Keeps the inn, and the peace.");
  expect(await read("pip")).toMatchObject([{ id: "pip", name: "Pip", gone: false }]);
  const listed = await offer.call("gm_edits_list");
  const edits = (dataOf(listed)[0] as { edits: { undo: string; lines: string[] }[] }).edits;
  expect(edits).toHaveLength(1);
  expect(edits[0]?.undo).toBe(undo);

  const undone = await offer.call("gm_edit_undo", { edit: undo });
  expect(undone?.error).toBeUndefined();
  expect(linesOf(undone)[0]).toContain(`The edit ${undo} was taken back.`);
  expect(JSON.stringify(await read("bram"))).not.toContain("and the peace");
  // An Undo of a spawn leaves the person gone, as the engine takes a spawn back.
  expect(await read("pip")).toMatchObject([{ id: "pip", gone: true }]);
  // Taken back as one unit of several changes, the edit is left out of the list, as is an edit of a single operation once taken back.
  expect(((dataOf(await offer.call("gm_edits_list"))[0]) as { edits: { undo: string }[] }).edits.map((e) => e.undo)).not.toContain(undo);
  const one = await offer.call("gm_edit", { ops: [{ op: "set", entity: "tam", field: "description", value: "Sells apples." }] });
  const oneUndo = (dataOf(one)[0] as { undo: string }).undo;
  expect(((dataOf(await offer.call("gm_edits_list"))[0]) as { edits: { undo: string }[] }).edits.map((e) => e.undo)).toContain(oneUndo);
  expect((await offer.call("gm_edit_undo", { edit: oneUndo }))?.error).toBeUndefined();
  expect(((dataOf(await offer.call("gm_edits_list"))[0]) as { edits: { undo: string }[] }).edits.map((e) => e.undo)).not.toContain(oneUndo);
  // Taken back once: a second Undo says nothing was taken back.
  const again = await offer.call("gm_edit_undo", { edit: undo });
  expect(again?.error).toBeDefined();
  expect(linesOf(again)[0]).toContain("Nothing was taken back.");

  // An edit the world refuses is said in its words and changes nothing; no operations is asked for.
  const refused = await offer.call("gm_edit", { ops: [{ op: "set", entity: "nobody", field: "description", value: "x" }] });
  expect(refused?.error).toBeDefined();
  expect(linesOf(refused)[0]).toContain("The edit was not made");
  expect(linesOf(await offer.call("gm_edit", { ops: [] }))[0]).toContain("takes `ops`");
});

test("a time control and a change to how the chat plays are edits of his, each with an Undo that takes it back", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const paused = await offer.call("gm_time", { control: "pause", to: true });
  expect(paused?.error).toBeUndefined();
  const pausedUndo = (dataOf(paused)[0] as { undo: string }).undo;
  expect(receiptOf(paused).changed).toEqual([`edit ${pausedUndo}`]);
  expect(linesOf(await offer.call("gm_time", { control: "pause", to: "yes" }))[0]).toContain("was not set");
  expect(linesOf(await offer.call("gm_time", { control: "tick" }))[0]).toContain("takes `control` and `to`");
  // A time control is listed among his edits, worded as what it did.
  const listedPause = ((dataOf(await offer.call("gm_edits_list"))[0]) as { edits: { undo: string; lines: string[] }[] }).edits.find((e) => e.undo === pausedUndo);
  expect(listedPause?.lines).toContain("Paused the clock");
  expect((await offer.call("gm_edit_undo", { edit: pausedUndo }))?.error).toBeUndefined();

  const level = await offer.call("gm_marker", { kind: "level", domain: "gear", to: 3 });
  expect(level?.error).toBeUndefined();
  const levelUndo = (dataOf(level)[0] as { undo: string }).undo;
  const own = async () => (dataOf(await offer.call("gm_read", { part: "own_values" }))[0] as { value: { realism: { levels: Record<string, number> }; checks: { when: string } } }).value;
  expect((await own()).realism.levels.gear).toBe(3);
  const checks = await offer.call("gm_marker", { kind: "checks", when: "never" });
  expect(checks?.error).toBeUndefined();
  expect((await own()).checks.when).toBe("never");
  // A change to how the chat plays is listed too, worded as what it did.
  const marked = ((dataOf(await offer.call("gm_edits_list"))[0]) as { edits: { undo: string; lines: string[] }[] }).edits;
  expect(marked.find((e) => e.undo === levelUndo)?.lines.join(" ")).toContain("Realism of");
  expect(marked.find((e) => e.undo === (dataOf(checks)[0] as { undo: string }).undo)?.lines).toContain("Changed when checks roll and when a failed try may be tried again");
  const wrong = await offer.call("gm_marker", { kind: "level", domain: "gear" });
  expect(wrong?.error).toBeDefined();
  expect(linesOf(wrong)[0]).toContain("needs domain, to");
  expect((await offer.call("gm_edit_undo", { edit: levelUndo }))?.error).toBeUndefined();
  expect((await own()).realism.levels.gear).toBe(1);
});

test("the edit of a routine goes through the same one edit with its Undo, and a person's day is read", async () => {
  const b = await bed();
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const routine = await offer.call("gm_routine_change", { ops: [{ op: "routine_follow", entity: "bram", mode: "no_invitations" }] });
  expect(routine?.error).toBeUndefined();
  expect(receiptOf(routine).changed).toEqual([`edit ${(dataOf(routine)[0] as { undo: string }).undo}`]);

  const day = await offer.call("gm_read", { part: "day", id: "bram" });
  expect(day?.error).toBeUndefined();
  expect(Object.keys((dataOf(day)[0] as { value: object }).value)).toEqual(["gm"]);
  expect(linesOf(await offer.call("gm_read", { part: "day" }))[0]).toContain("give `id`");
  const changed = async () => ((dataOf(await offer.call("gm_read", { part: "routines_changed" }))[0] as { value: { changed: { entity?: string }[] } }).value.changed);
  expect(JSON.stringify(await changed())).toContain("bram");
  expect((await offer.call("gm_edit_undo", { edit: (dataOf(routine)[0] as { undo: string }).undo }))?.error).toBeUndefined();
  expect(JSON.stringify(await changed())).not.toContain("bram");
  expect(((dataOf(await offer.call("gm_edits_list"))[0]) as { edits: unknown[] }).edits).toHaveLength(0);
});

test("the GM tools refuse a malformed tail through a chat or an explicitly named chat without a receipt", async () => {
  const b = await bed();
  const route = await b.page<{ applied: boolean; words: string; undo: string | null }>("POST", `/api/v1/chats/${CHAT}/taps`, {
    kind: "ops", ops: [{ op: "set", entity: "bram", field: "description", value: "Innkeeper" }, { op: "set", field: "description", value: "Cook" }],
  });
  expect(route.status).toBe(200);
  expect(route.body).toMatchObject({ applied: false, undo: null });
  expect(route.body.words).toStartWith("Operation 2 of this edit cannot be read");
  for (const scope of [TALK_OF_CHAT, TALK_OF_NONE]) {
    const offer = await talkOffer(b, scope);
    const named: Record<string, string> = scope === TALK_OF_NONE ? { chat: CHAT } : {};
    const follow = { op: "routine_follow", entity: "bram", mode: "off" };
    for (const tool of ["gm_edit", "gm_routine_change"]) {
      const reply = await offer.call(tool, { ...named, ops: [follow, { op: "routine_block", entity: "bram", block: "day", value: { minutes: 1 } }] });
      expect(reply?.error).toBeDefined();
      expect(linesOf(reply)[0]).toContain("Operation 2 of this edit cannot be read");
      expect(reply?.details).not.toHaveProperty("fault");
      expect(reply?.details).not.toHaveProperty("receipt");
    }
    const other = await offer.call("gm_routine_change", { ...named, ops: [{ op: "despawn", entity: "bram" }] });
    expect(linesOf(other)[0]).toContain("Operation 1 of this edit cannot be read");
    expect(dataOf(await offer.call("gm_edits_list", named))[0]).toEqual({ edits: [] });
    expect(b.desk.state.bindings).toBe(0);
  }
});

test("desk checkpoints survive lost acknowledgement, retry and grouped Undo without redispatch", async () => {
  const b = await bed();
  const { effects, state, last } = b.desk;
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const pause = { control: "pause", to: true };
  const s = b.turns.store.user(USER);
  state.issue = false;
  expect((await offer.call("gm_time", { ...pause, admission: {} }))?.error).toBeDefined();
  state.issue = true;
  for (const cut of ["before", "revoke"]) {
    state.interrupt = cut;
    if (cut === "before") await expect(offer.call("gm_time", pause)).rejects.toThrow();
    else expect((await offer.call("gm_time", pause))?.error).toBeDefined();
    expect(effects.receipt(last().admission.op, 0)?.receipt.state).toBe("refused");
    expect(s.ownerChanges(CHAT)).toHaveLength(0);
    state.controller = new AbortController();
  }
  const commit = effects.commitEffect.bind(effects);
  effects.commitEffect = (command, write, signal) => commit(command, (...args) => {
    const result = write(...args);
    state.controller.abort();
    return result;
  }, signal);
  state.interrupt = "";
  await expect(offer.call("gm_time", pause)).rejects.toThrow();
  expect(s.ownerChanges(CHAT)).toHaveLength(0);
  expect(b.turns.talks.changes(USER, TALK_OF_CHAT.session).size).toBe(0);
  effects.commitEffect = commit;
  state.controller = new AbortController();
  state.interrupt = "after";
  state.lose = true;
  const done = await offer.call("gm_time", pause);
  const { admission, callId } = last();
  const ids = receiptOf(done).changes;
  expect(ids).toHaveLength(2);
  expect(state.controller.signal.aborted).toBe(true);
  expect(effects.receipt(admission.op, 0)?.receipt.changes.map(r => Number(r.id))).toEqual(ids);
  expect(b.turns.talks.changes(USER, TALK_OF_CHAT.session).get(callId)).toEqual(ids);
  state.controller = new AbortController();
  state.replay = true;
  state.interrupt = "";
  state.lose = false;
  expect(receiptOf(await offer.call("gm_time", pause)).changes).toEqual(ids);
  expect((await offer.call("gm_time", { ...pause, to: false }))?.error).toBeDefined();
  expect(s.ownerChanges(CHAT)).toHaveLength(2);
  await effects.recover(admission.op, 0);
  const command: Command = { mode: "paired", action: "gm_time", intent: admission.intents[0]!,
    args: { chat: CHAT, tool: "gm_time", args: pause, invocation: admission.invocation, parent: null } };
  const prior = effects.receipt(admission.op, 0)!.receipt;
  const placed = await effects.reconcileEffect(command, prior, { state: "placed" });
  expect(placed.receipt.seq).not.toBe(prior.seq);
  expect(receiptOf(await offer.call("gm_time", pause)).changes).toEqual(ids);
  expect((await b.turns.talks.undoThread(TALK_OF_CHAT, ids[0]!)).changes).toHaveLength(2);
  expect((await offer.call("gm_time", pause))?.error).toBeDefined();
  expect(effects.receipt(admission.op, 0)?.receipt.state).toBe("reversed");
  expect(s.ownerChanges(CHAT)).toHaveLength(4);
  expect(s.headState(CHAT).state.world.time.paused).toBe(false);
});

test("only a known destination and the exact persisted invocation expose a cross-chat edit", async () => {
  const b = await bed();
  const { store, talks } = b.turns;
  const s = store.user(USER);
  const scope = { user: USER, chat: "bay", session: "talk-water" };
  await b.app.writes.run(db => {
    s.branchChat({ id: scope.chat, from: CHAT, map: {} });
    db.run("INSERT INTO talk(user,id,chat,opened) VALUES(?,?,?,0)", [USER, scope.session, scope.chat]);
  });
  const offer = await talkOffer(b, scope);
  const args = { chat: CHAT, control: "pause", to: true };
  b.desk.state.known.clear();
  expect((await offer.call("gm_time", args))?.error).toBeDefined();
  b.desk.state.known.add(CHAT);
  b.desk.state.known.add(scope.chat);
  expect((await offer.call("gm_time", { ...args, chat: scope.chat }))?.error).toBeDefined();
  expect(s.ownerChanges(scope.chat)).toHaveLength(0);
  expect(s.ownerChanges(CHAT)).toHaveLength(0);
  expect(b.desk.state.bindings).toBe(1);
  b.desk.state.interrupt = "provenance";
  expect((await offer.call("gm_time", args))?.error).toBeDefined();
  expect(store.db.query("SELECT 1 FROM effect_intent WHERE user=?").get(USER)).toBeNull();
  b.desk.state.interrupt = "";
  const ids = receiptOf(await offer.call("gm_time", args)).changes;
  const { admission, callId } = b.desk.last();
  const destination = b.desk.effects.evidence.path;
  const origins = store.db.query("SELECT origin,kind,item FROM evidence_retention WHERE user=? AND destination=? ORDER BY kind").all(USER, destination);
  expect(origins).toEqual([
    { origin: CHAT, kind: "placement", item: "" },
    { origin: scope.chat, kind: "run", item: admission.work.run },
    { origin: scope.chat, kind: "session", item: scope.session },
  ]);
  expect(store.db.query("SELECT 1 FROM evidence_unplaced WHERE user=?").get(USER)).toBeNull();
  const entry = { id: "page", tool: "gm_time", call: callId, anchor: ids[0], unique: true };
  const page = (invocation?: string) => talks.changePage(scope, [{ ...entry, invocation }], 10).pages.get(entry.id);
  expect(page()?.changeState).toBe("uncertain");
  expect(page("other")).toMatchObject({ ids: [], changeState: "uncertain" });
  expect(page(admission.invocation)?.ids).toEqual(ids);
  const mixed = talks.changePage(scope, [
    { ...entry, id: "wrong", tool: "gm_edit", invocation: admission.invocation },
    { ...entry, invocation: admission.invocation },
  ], 10);
  expect(mixed.pages.get("wrong")).toEqual({ ids: [], changeState: "uncertain" });
  expect(mixed.pages.get(entry.id)?.ids).toEqual(ids);
  await b.app.writes.run(db => db.run("UPDATE talk_change SET invocation='other' WHERE change=?", [ids[1]!]));
  expect(page(admission.invocation)?.ids).toEqual([]);
  b.desk.state.replay = true;
  expect((await offer.call("gm_time", args))?.error).toBeDefined();
  b.desk.state.replay = false;
  expect((await talks.undoThread(scope, ids[0]!)).changes).toEqual([]);
  await b.app.writes.run(db => db.run("UPDATE talk_change SET invocation=? WHERE change=?", [admission.invocation, ids[1]!]));
  expect((await talks.undoThread(scope, ids[0]!)).changes).toHaveLength(2);
  const free = await talkOffer(b, TALK_OF_NONE);
  const edit = await free.call("gm_time", args);
  const group = receiptOf(edit).changed[0]!.slice(5);
  b.desk.state.interrupt = "before";
  await expect(free.call("gm_edit_undo", { edit: group, chat: CHAT })).rejects.toThrow();
  expect(s.headState(CHAT).state.world.time.paused).toBe(true);
  b.desk.state.controller = new AbortController();
  b.desk.state.interrupt = "after";
  const undo = await free.call("gm_edit_undo", { edit: group, chat: CHAT });
  expect(undo?.error).toBeUndefined();
  expect(b.desk.state.controller.signal.aborted).toBe(true);
  const inverse = b.desk.last();
  expect(receiptOf(undo).changes).toHaveLength(2);
  expect(talks.changes(USER, TALK_OF_NONE.session).get(inverse.callId)).toEqual(receiptOf(undo).changes);
  b.desk.state.controller = new AbortController();
  b.desk.state.interrupt = "";
  b.desk.state.replay = true;
  const count = s.ownerChanges(CHAT).length;
  expect((await free.call("gm_edit_undo", { edit: group, chat: CHAT }))?.error).toBeUndefined();
  expect(s.ownerChanges(CHAT)).toHaveLength(count);
});

test("desk job identity survives completion and rejects a remapped session in the same chat", async () => {
  const b = await bed();
  const { talks } = b.turns;
  const one = { user: USER, chat: CHAT, session: "talk-pier" };
  const two = { ...one, session: "talk-inlet" };
  await b.app.writes.run(db => {
    for (const scope of [one, two]) {
      const id = "job-" + scope.session;
      db.run("INSERT INTO own_job(user,session,job,gate,started) VALUES(?,?,?,1,1)", [USER, scope.session, id]);
      db.run("INSERT INTO job(user,id,chat,state,value) VALUES(?,?,?,'running',?)", [USER, id, CHAT, JSON.stringify({ id, scope, state: "running", startedBy: "user" })]);
    }
  });
  const args = { control: "pause", to: true };
  const first = await talkOffer(b, one);
  const a = receiptOf(await first.call("gm_time", args)).changes;
  const second = await talkOffer(b, two);
  const c = receiptOf(await second.call("gm_time", { ...args, to: false })).changes;
  const units = () => talks.unitsFor(USER, [...a, ...c]);
  expect(units().get(a[0]!)?.members).toEqual(a);
  expect(units().get(c[0]!)?.members).toEqual(c);
  await b.app.writes.run(db => db.run("UPDATE own_job SET job=? WHERE session=?", ["job-" + two.session, one.session]));
  expect(units().get(a[0]!)?.issue).toBeDefined();
  expect((await first.call("gm_time", args))?.error).toBeDefined();
  expect((await talks.undo(USER, a[0]!)).changes).toHaveLength(0);
  expect(units().get(c[0]!)?.members).toEqual(c);
  await b.app.writes.run(db => db.run("UPDATE job SET state='done',ended=2,value=json_set(value,'$.state','done','$.ended',2) WHERE id=?", ["job-" + two.session]));
  expect((await second.call("gm_time", args))?.error).toBeDefined();
  expect((await talks.undo(USER, c[0]!)).changes).toHaveLength(2);
});

test("desk groups require the journal on direct GM Undo and cannot consume a native edit", async () => {
  const b = await bed();
  const { talks, store } = b.turns;
  const offer = await talkOffer(b, TALK_OF_CHAT);
  const s = store.user(USER);
  const path = `/api/v1/chats/${CHAT}`;
  const native = await b.page<{ applied: boolean; undo: string }>("POST", path + "/taps", {
    kind: "ops", ops: [{ op: "set", entity: "bram", field: "description", value: "Cook" }],
  });
  expect(native.body.applied).toBe(true);
  expect((await offer.call("gm_edit_undo", { edit: native.body.undo }))?.error).toBeDefined();
  const result = receiptOf(await offer.call("gm_time", { control: "pause", to: true }));
  const group = result.changed[0]!.slice(5);
  const take = (id: string) => b.page<{ applied: boolean; words: string }>("POST", path + "/edits/" + id + "/undo");
  const unbound = await take(group);
  expect(unbound.body.applied).toBe(false);
  expect(unbound.body.words.length).toBeGreaterThan(0);
  expect((await b.app.writes.run(() => s.undo(result.changes[0]!))).changes).toEqual([]);
  expect(await talks.desk.undo(USER, CHAT, group)).toBe(true);
  expect(s.headState(CHAT).state.world.time.paused).toBe(false);
  expect((await take(native.body.undo)).body.applied).toBe(true);
});

test("desk job Undo all refuses incomplete, corrupted and oversized selections before touching a sibling", async () => {
  const b = await bed();
  const { talks, store } = b.turns;
  const scope = { user: USER, chat: CHAT, session: "talk-dune" };
  const job = { id: "job-dune", scope, state: "running", started: 1, startedBy: "user", agent: "assistant", brief: "", usage: {} };
  await b.app.writes.run(db => {
    db.run("INSERT INTO own_job(user,session,job,gate,started) VALUES(?,?,?,1,1)", [USER, scope.session, job.id]);
    db.run("INSERT INTO job(user,id,chat,state,value) VALUES(?,?,?,'running',?)", [USER, job.id, CHAT, JSON.stringify(job)]);
  });
  const offer = await talkOffer(b, scope);
  const first = receiptOf(await offer.call("gm_time", { control: "pause", to: true })).changes;
  const second = receiptOf(await offer.call("gm_edit", {
    ops: [{ op: "set", entity: "bram", field: "description", value: "x".repeat(4096) }],
  })).changes;
  const s = store.user(USER);
  const path = `/api/v1/jobs/${job.id}`;
  const limits = talks.limits.bind(talks);
  const normal = await limits(scope);
  const unchanged = async () => {
    expect((await b.page("GET", path + "/changes")).status).toBe(503);
    const outcome = await b.page<{ recorded: string[]; left: unknown[] }>("POST", path + "/undo");
    expect(outcome.body.recorded).toEqual([]);
    expect(outcome.body.left.length).toBeGreaterThan(0);
    expect(s.ownerChanges(CHAT)).toHaveLength(first.length + second.length);
    expect(s.headState(CHAT).state.world.time.paused).toBe(true);
  };
  expect((await b.page("GET", path + "/changes")).status).toBe(200);
  try {
    talks.limits = async () => ({ ...normal, members: first.length });
    await unchanged();
    talks.limits = async () => ({ ...normal, bytes: 3000 });
    await unchanged();
  } finally {
    talks.limits = limits;
  }
  await b.app.writes.run(db => db.run("DELETE FROM talk_change WHERE user=? AND change=?", [USER, first[1]!]));
  await unchanged();
});
