// PLAN §§1–3. Script the installed worker through the tagged Lumiverse connection.
import { expect, test } from "bun:test";
import { CHAT, CONNECTION, openTurnBed, PRESET, settledTurn, USER } from "./bed";
import { textHash } from "../../src/adapter/lumiverse/wire";

test("tagged ruling releases one reply and ties the saved swipe by hash", async () => {
  const b = await openTurnBed({ answers: [
    { calls: [{ name: "workflow", args: { name: "ruling" } }] },
    { calls: [{ name: "reply_edit", args: { text: "Two tides." } }] },
    { calls: [{ name: "reply_release", args: {} }] },
    "Closed.",
  ] });
  try {
    b.host.send(CHAT, "How many tides?");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen.error).toBeNull();
    expect(gen.reply?.content).toEqual("Two tides.");
    const turn = await settledTurn(b, gen.generationId!);
    expect(turn.hash).toBe(textHash("Two tides."));
    const ledger = await b.turns.ledger.read(USER, CHAT, turn.id);
    expect(ledger.message.workflow).toBe("ruling");
    expect(ledger.owed).toEqual([]);
    expect(ledger.pieces.map(p => p.agent)).toEqual(["author"]);
    expect(ledger.state).toBe("settled");
    expect(ledger.usage.calls).toBeGreaterThanOrEqual(4);
    expect((await b.turns.runs.record(USER, turn.id))?.usage?.calls).toBeGreaterThanOrEqual(4);
  } catch (error) {
    console.error(b.logged.filter(l => l.level === "error" || l.level === "warn").slice(-5));
    throw error;
  } finally { await b.close(); }
}, 60000);

test("scene tells the GM, writes through the narrator, then wakes keeper and clerk", async () => {
  const call = (name: string, args: Record<string, string | boolean>) => ({ actor: "author", calls: [{ name, args }] });
  const say = (to: string) => call("say", { to, text: "High water.", room: "play/stage" });
  const b = await openTurnBed({ answers: [
    call("workflow", { name: "scene" }), { actor: "author", calls: [...say("gm").calls, ...call("listen", { from: "gm" }).calls] },
    { ...call("say", { to: "author", room: "play/stage", text: "Rising.", wake: false }), actor: "gm" },
    call("write_reply", { brief: "The quay." }), { actor: "gm", text: "Done." }, { actor: "narrator", text: "Salt spray." }, call("reply_release", {}),
    { actor: "author", calls: [...say("keeper").calls, ...say("clerk").calls] }, { actor: "keeper", text: "Kept." }, { actor: "clerk", text: "Recorded." }, { actor: "author", text: "Closed." },
  ] });
  try {
    b.host.send(CHAT, "I look out.");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen.error).toBeNull();
    expect(gen.reply?.content).toEqual("Salt spray.");
    const turn = await settledTurn(b, gen.generationId!);
    const ledger = await b.turns.ledger.read(USER, CHAT, turn.id);
    expect(ledger.message.workflow).toBe("scene");
    expect(ledger.pieces.map(p => p.agent).sort()).toEqual(["author", "clerk", "gm", "keeper", "narrator"]);
    expect(ledger.owed.map(o => [o.lane, o.status]).sort()).toEqual([["clerk", "closed"], ["keeper", "closed"]]);
  } catch (error) {
    console.error(b.logged.slice(-4), (await b.turns.runs.ofChatKept(USER, CHAT, 1)).map(r => [r.status, r.error]));
    throw error;
  } finally { await b.close(); }
}, 60000);

import type { TurnBed, TurnBedOptions } from "./bed";
const path = "/api/v1/chats/" + CHAT;
const generate = (b: TurnBed) => b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
const use = (name: string, args: Record<string, string | boolean | number>, actor = "author") => ({ actor, calls: [{ name, args }] });
const draft = (text: string) => [use("workflow", { name: "line" }), use("reply_edit", { text }), use("reply_release", {})];
const post = (to: string) => use("say", { room: "play/stage", to, text: "Water level." });
const park = (actor: string) => use("listen", { from: "director" }, actor);
const working = (b: TurnBed, agent: string) => b.until("an active " + agent, () =>
  b.app.db.get<{ turn: string }>("SELECT turn FROM turn_ledger_piece WHERE state='working' AND agent=$1", [agent]));

test("a provider credit error on owed work stays passive", async () => {
  const b = await openTurnBed({ answers: [
    ...draft("A bell."), post("clerk"), { actor: "clerk", error: "402: Insufficient Balance" },
    { actor: "author", text: "Closed." }, use("reply_edit", { text: "Unexpected wake." }),
  ] });
  try {
    b.host.send(CHAT, "I listen.");
    const gen = await generate(b);
    expect(gen.reply?.content).toBe("A bell.");
    const turn = await settledTurn(b, gen.generationId!);
    const failure = await b.app.db.get<{ value: string }>(
      "SELECT value FROM turn_ledger_meta WHERE turn=$1 AND kind='owed_failed' AND key='clerk'", [turn.id]);
    expect(failure?.value).toContain("Insufficient Balance");
    expect(await b.turns.runs.ofTurn(USER, turn.id)).toHaveLength(1);
  } finally { await b.close(); }
}, 60000);

test("asking on the next message interrupts the owed stretch, and Stop ends its successor", async () => {
  const scene = (text: string) => [...draft(text), post("keeper"), use("window_write",{window:"play/stage",part:text,text},"keeper"), park("keeper"), { actor: "author", text: "Closed." }];
  const b = await openTurnBed({ answers: [...scene("First."), ...scene("Second.")] });
  try {
    b.host.send(CHAT, "The rope swings.");
    expect((await generate(b)).reply?.content).toBe("First.");
    const first = await working(b, "keeper");
    const room = async (turn: string) => b.turns.harness.windows.read({user:USER, chat:CHAT, turn,
      session:(await b.turns.runs.record(USER,turn))!.session},"play/stage");
    await b.until("a committed partial write", async () => (await room(first.turn))?.parts.some(p=>p.text==="First."));
    b.host.send(CHAT, "I catch it.");
    const next = generate(b);
    await b.until("a decision on the next message", () => b.turns.nextMessage.pending(USER, CHAT)?.state === "asking");
    expect((await b.page("POST", path + "/next-message/answer", { choice: "go on" })).status).toBe(200);
    expect((await next).reply?.content).toBe("Second.");
    const second = await working(b, "keeper");
    expect(second.turn).not.toBe(first.turn);
    expect((await room(first.turn))?.parts.some(p=>p.text==="First.")).toBe(true);
    expect((await b.page("POST", path + "/turns/" + second.turn + "/stop")).body).toMatchObject({ stopped: true });
    expect(await b.turns.runs.ofChat(USER, CHAT)).toHaveLength(0);
    expect(await b.turns.runs.ofTurn(USER,second.turn)).toHaveLength(1);
    expect((await b.turns.ledger.read(USER, CHAT, first.turn)).owed[0]?.status).not.toBe("closed");
  } finally { await b.close(); }
}, 60000);

for (const fork of [false,true]) test("Go on after restart " + (fork ? "forks at the selected Pi entry" : "continues the interrupted conversation"), async () => {
  const answers: TurnBedOptions["answers"] = [park("author")];
  const b = await openTurnBed({ answers });
  try {
    b.db.run("INSERT INTO settings (key,value,user_id) VALUES(?,?,?)", "activeLoomPresetId", JSON.stringify(PRESET), USER);
    b.host.send(CHAT, "I wait.");
    const before = generate(b).catch(() => null);
    const { turn } = await working(b, "author");
    await b.until("a durable lead entry", async () => b.turns.harness.visit({user:USER,chat:CHAT,session:(await b.turns.runs.record(USER,turn))!.session},
      async c => {
        const actor = c.getSnapshot().actors.find(a => a.id === "author")!;
        const entries = await c.entries({conversationId:actor.conversationId,limit:10});
        return entries.items.some(e => e.model?.some(m => m.role === "assistant"));
      }));
    answers.splice(0, answers.length, ...draft("The fog lifts."), { actor: "author", text: "Closed." });
    await b.restart();
    await before;
    const halted = await b.page("GET", path + "/halted");
    expect(halted.body).toMatchObject({ halted: [{ turn, cause: "restart" }] });
    const [saved] = await b.turns.lane.halted(USER,CHAT,turn);
    expect(saved.resumable.lead.definition).toBe("author");
    expect(saved.resumable.points.some(p => p.tools.includes("listen"))).toBe(true);
    const actor = () => b.turns.harness.visit(saved.resumable.scope, async c => c.getSnapshot().actors.find(a => a.id === "author")!.conversationId);
    const prior = await actor();
    const go = await b.page<{ started?: { generation: string } }>("POST", path + "/turns/" + turn + "/go-on",
      fork ? {from:saved.resumable.points[0].call} : {});
    expect(go.body.started).toBeDefined();
    const resumed = await settledTurn(b, go.body.started!.generation);
    expect(resumed.id).toBe(turn);
    expect((await actor()) !== prior).toBe(fork);
    expect(resumed.hash).toBe(textHash("The fog lifts."));
    expect(JSON.stringify(b.logged)).not.toContain("Session is closed");
  } finally { await b.close(); }
}, 60000);

import { playsWorld } from "./bed";
import { world } from "../iface/rig";
import { addCharacter, pinCasting } from "../../src/cast";

test("production plays a table with a referee and a standing character before release", async () => {
  const answers: TurnBedOptions["answers"] = [];
  const b = await openTurnBed({ answers });
  try {
    await playsWorld(b, world());
    const actor = await b.app.writes.run(async (db) => {
      const c = await addCharacter(db, USER, CHAT, "Quin", Date.now());
      await pinCasting(db, USER, c.id, "principal", { chat: CHAT, now: Date.now() });
      return "character:" + c.id;
    });
    const send = (from: string, to: string, room = "play/stage"): TurnBedOptions["answers"][number] => ({ actor: from, calls: [
      { name: "say", args: { room, to, text: "The signal?" } }, { name: "listen", args: { from: to } },
    ] });
    const respond = (from: string, to: string, room = "play/stage") =>
      [use("say", { room, to, text: "Three bells.", wake: false }, from), { actor: from, text: "Done." }];
    answers.push(use("workflow", { name: "production" }), use("window_write", { window: "outline", part: "beat", text: "tabletop" }),
      use("artifact_create", { id: "anchor", kind: "plan@1", text: "The signal" }),
      use("artifact_lock", { id: "anchor", revision: 1 }), send("author", "director"), send("director","referee"),
      { actor: "referee", calls: [{ name: "window", args: { make: { name: "play/quay", members: [{ who: actor }, { who: "author" }] } } }] },
      send("referee",actor,"play/quay"), ...respond(actor,"referee","play/quay"), use("perceive", { table: "play/quay" },"referee"),
      ...respond("referee","director"), ...respond("director","author"),
      use("write_reply", { brief: "Three bells." }), { actor: "narrator", text: "A third bell rang." },
      use("reply_release", {}), post("keeper"), post("clerk"), { actor: "keeper", text: "Kept." },
      { actor: "clerk", text: "Recorded." }, { actor: "author", text: "Closed." });
    b.host.send(CHAT, "I turn toward the quay.");
    const gen = await generate(b);
    expect(gen.error).toBeNull();
    expect(gen.reply?.content).toBe("A third bell rang.");
    const turn = await settledTurn(b, gen.generationId!);
    const ledger = await b.turns.ledger.read(USER, CHAT, turn.id);
    expect(ledger.pieces.map(p => p.agent).sort()).toEqual(["author",actor,"clerk","director","keeper","narrator","referee"].sort());
    expect(ledger.owed.map(o => o.status)).toEqual(["closed","closed"]);
    expect(ledger.outline.beats[0]?.part).toBe("beat");
    const writes = await b.turns.store.user(USER).changes(turn.id);
    expect(JSON.stringify(writes)).toContain("Three bells.");
  } finally { await b.close(); }
}, 60000);

test("a line survives an edit and the next swipe rebinds all standing conversations as of the prior turn", async () => {
  const line = (text: string) => [...draft(text), { actor: "author", text: "Closed." }];
  const b = await openTurnBed({ answers: [...line("Dawn."), ...line("Noon."), ...line("Night.")] });
  try {
    const point = async (turn: string) => JSON.parse((await b.app.db.get<{value:string}>(
      "SELECT value FROM turn_ledger_meta WHERE turn=$1 AND kind='company' AND key='author'", [turn]))!.value);
    b.host.send(CHAT, "First watch.");
    const first = await settledTurn(b, (await generate(b)).generationId!);
    b.host.editMessage(CHAT, first.message!, "Sunrise.");
    b.host.send(CHAT, "Next watch.");
    const next = await generate(b);
    expect(next.error).toBeNull();
    const second = await settledTurn(b, next.generationId!);
    expect(second.hash).toBe(textHash("Noon."));
    const swipe = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET, type: "swipe", message: second.message! });
    expect(swipe.error).toBeNull();
    const third = await settledTurn(b, swipe.generationId!);
    expect(third.parent).toBe(first.id);
    expect(third.hash).toBe(textHash("Night."));
    expect((await point(third.id)).conversationId).not.toBe((await point(second.id)).conversationId);
  } finally { await b.close(); }
}, 60000);

test("a queued depth request is claimed and activates the requested workflow on turn admission", async () => {
  const b = await openTurnBed({ answers: [
    { calls: [{ name: "reply_edit", args: { text: "The harbor lantern burns steady." } }] },
    { calls: [{ name: "reply_release", args: {} }] },
    "Closed.",
  ] });
  try {
    await b.turns.requests.hold(USER, CHAT, { kind: "depth", asked: { choice: "ruling", words: null } }, Date.now());
    expect(await b.turns.requests.waiting(USER, CHAT)).toHaveLength(1);
    b.host.send(CHAT, "Check the harbor lantern.");
    const gen = await generate(b);
    expect(gen.error).toBeNull();
    expect(gen.reply?.content).toBe("The harbor lantern burns steady.");
    const turn = await settledTurn(b, gen.generationId!);
    expect(await b.turns.requests.waiting(USER, CHAT)).toHaveLength(0);
    const ledger = await b.turns.ledger.read(USER, CHAT, turn.id);
    expect(ledger.message.workflow).toBe("ruling");
    expect(ledger.state).toBe("settled");
    expect(ledger.usage.calls).toBeGreaterThanOrEqual(3);
  } finally { await b.close(); }
}, 60000);
