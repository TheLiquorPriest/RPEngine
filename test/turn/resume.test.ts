// Going on with a turn that stopped before it finished (patch 3.2.1.3.06): the attempt stays open with its changes while RPH keeps its
// work, the line under its reply offers Resume, and Resume asks Lumiverse for the reply again so that the request it sends goes on with
// the same turn. Any other turn of the chat, a deletion or Discard this attempt lets it go. RPH's resume is reached through RPE's seam
// (`src/turn/resume.ts`). The lane's own ways are played through a seam of the tests' own, which answers the session's last turn as
// resumable until a resume of it ends well and plays a resume as a fresh answer of the same turn; the end to end through RPH itself,
// a refusal and a stop each gone on with on the same turn, with nothing done twice. Played through the stand-in Lumiverse on the
// scripted model. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { Harness, ResumableTurn, ResumeOptions } from "rp-harness/contract";
import { gate } from "rp-harness/testing/rig";
import type { HaltedReply, GoOnReply, LetGoReply } from "../../src/shared/api";
import type { TurnRow } from "../../src/store";
import type { ResumeSeam } from "../../src/turn/resume";
import { CHAT, CONNECTION, openTurnBed, PRESET, replying, settledTurn, type TurnBed, type TurnBedOptions, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const FAILS = { pieces: [], end: { error: "UPSTREAM-WORDS The gateway at relay-7 answered 502." } };
const NO_RETRIES = "calls:\n  retries: 0\n";
const KEPT = "The turn's work is kept: go on with it from the line under this reply.";

interface Seam {
  /** Each resume's options, as the lane asked. */
  asked: ResumeOptions[];
  /** The turns whose resume ended well, which the seam no longer answers. */
  finished: Set<string>;
}

/** A bed whose seam goes on with turns, as RPH 1.2.1.3.05 does in the ways the lane can see. */
async function resumingBed(options: Omit<TurnBedOptions, "resumes">): Promise<{ b: TurnBed; seam: Seam }> {
  const seam: Seam = { asked: [], finished: new Set() };
  let bed: TurnBed | null = null;
  const made = (harness: () => Harness): ResumeSeam => ({
    resumable: async (scope) => {
      const last = bed?.requests.findLast((r) => r.scope.user === scope.user && r.scope.chat === scope.chat && r.scope.session === scope.session);
      if (last === undefined || seam.finished.has(last.scope.turn)) return undefined;
      const turn: ResumableTurn = {
        scope: last.scope,
        cause: "failed",
        error: { code: "provider", detail: "UPSTREAM-WORDS", broke: { failure: "server", tries: 1 } },
        at: Date.now(),
        calls: 1,
        usage: { calls: 1, input: 120, cacheRead: 0, cacheWrite: 0, output: 0 },
        ms: 900,
        shown: "",
        lead: { definition: "author", connection: CONNECTION, model: "rpe" },
        points: [{ call: 1, at: Date.now(), tools: ["world_query"] }],
        whole: true,
        parked: false,
      };
      return turn;
    },
    answer: async (request, resume, sink, signal) => {
      seam.asked.push(resume);
      const outcome = await harness().answer(request, sink, signal);
      if (outcome.status === "released") seam.finished.add(request.scope.turn);
      return outcome;
    },
    jobResume: async (user, id) => await harness().jobs.resume(user, id),
    jobResumable: async () => ({ points: [], whole: true }),
  });
  const b = await openTurnBed({ legacyAuthor: true,  ...options, resumes: made });
  // The preset he chose, which a generation RPE asks for plays with, as the chat's own do.
  b.host.db?.run("INSERT INTO settings (key, value, user_id) VALUES (?, ?, ?)", "activeLoomPresetId", JSON.stringify(PRESET), USER);
  bed = b;
  beds.push(b);
  return { b, seam };
}

/** The first turn of the chat, failed: its generation's end, and the turn RPE keeps to go on with. */
async function failed(b: TurnBed): Promise<{ generation: string; message: string; turn: string; error: string | null }> {
  b.host.send(CHAT, "I climb the stairs.");
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  const kept = await b.until("the stopped turn to be kept", () => b.turns.halted.ofChat(USER, CHAT)[0]);
  return { generation: out.generationId!, message: out.messageId!, turn: kept.turn, error: out.error };
}

test("a turn that fails is kept open to go on with: its line says so, it is not let go, and the chat lists it with its cause and points", async () => {
  const { b } = await resumingBed({ answers: [FAILS], global: NO_RETRIES });
  const { message, turn, error } = await failed(b);

  expect(error).toContain("The model's provider failed before a reply was written");
  expect(error).toContain(KEPT);
  await b.until("the run to be over", () => b.turns.runs.ofChat(USER, CHAT).length === 0);
  expect(b.turns.store.user(USER).turn(turn)?.status).toBe("open");
  expect(b.left.some((s) => s.turn === turn)).toBe(false);
  expect(b.turns.halted.ofChat(USER, CHAT)).toMatchObject([{ turn, message, cause: "failed", tried: null }]);

  const listed = await b.page<HaltedReply>("GET", `/api/v1/chats/${CHAT}/halted`);
  expect(listed.status).toBe(200);
  expect(listed.body.halted).toHaveLength(1);
  expect(listed.body.halted[0]).toMatchObject({ turn, message, cause: "failed", points: [{ call: 1, tools: ["world_query"] }], whole: true });
  const one = await b.page<HaltedReply>("GET", `/api/v1/chats/${CHAT}/turns/${turn}/halted`);
  expect(one.body.halted.map((h) => h.turn)).toEqual([turn]);
});

test("Resume asks Lumiverse for the reply again, and the request it sends goes on with the same turn as a resume, which ends it well", async () => {
  const { b, seam } = await resumingBed({ answers: [FAILS, replying("The lamp turns over the rocks.")], global: NO_RETRIES });
  const { turn } = await failed(b);
  await b.until("the run to be over", () => b.turns.runs.ofChat(USER, CHAT).length === 0);

  const pressed = await b.page<GoOnReply>("POST", `/api/v1/chats/${CHAT}/turns/${turn}/go-on`, { effort: "high" });
  expect(pressed.status).toBe(200);
  if (!("started" in pressed.body)) throw new Error(`the press began nothing: ${JSON.stringify(pressed.body)}`);
  expect(pressed.body.started).toMatchObject({ as: "regenerate", shown: "drop" });

  const settled = await settledTurn(b, pressed.body.started.generation);
  expect(settled.id).toBe(turn);
  expect(settled.status).toBe("done");
  const run = b.turns.runs.byGeneration(USER, pressed.body.started.generation);
  expect(run).toMatchObject({ kind: "resume", turn, status: "released" });
  expect(seam.asked).toEqual([{ effort: "high", shown: "drop" }]);
  expect(b.turns.halted.ofChat(USER, CHAT)).toEqual([]);
  expect(b.left.some((s) => s.turn === turn)).toBe(false);
});

test("a second press while the first one's reply is on its way is refused as asked, and a turn RPE does not keep is refused by why", async () => {
  const { b } = await resumingBed({ answers: [FAILS, replying("The lamp turns over the rocks.")], global: NO_RETRIES });
  const { turn } = await failed(b);
  await b.until("the run to be over", () => b.turns.runs.ofChat(USER, CHAT).length === 0);

  const [first, second] = await Promise.all([
    b.page<GoOnReply>("POST", `/api/v1/chats/${CHAT}/turns/${turn}/go-on`, {}),
    b.page<GoOnReply>("POST", `/api/v1/chats/${CHAT}/turns/${turn}/go-on`, {}),
  ]);
  const answers = [first.body, second.body];
  expect(answers.filter((a) => "started" in a)).toHaveLength(1);
  expect(answers.filter((a) => "refused" in a && a.refused === "asked")).toHaveLength(1);
  const started = answers.find((a): a is Extract<GoOnReply, { started: unknown }> => "started" in a)!;
  await settledTurn(b, started.started.generation);

  const after = await b.page<GoOnReply>("POST", `/api/v1/chats/${CHAT}/turns/${turn}/go-on`, {});
  expect(after.body).toEqual({ refused: "none" });
  const point = await failedAgainPoint(b);
  expect(point).toEqual({ refused: "point", call: 9 });
});

/** A turn that fails after the last resumed well, asked to go back to a point its work does not hold. */
async function failedAgainPoint(b: TurnBed): Promise<GoOnReply> {
  b.host.send(CHAT, "I light the lamp.");
  await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  const kept = await b.until("the stopped turn to be kept", () => b.turns.halted.ofChat(USER, CHAT)[0]);
  await b.until("the run to be over", () => b.turns.runs.ofChat(USER, CHAT).length === 0);
  return (await b.page<GoOnReply>("POST", `/api/v1/chats/${CHAT}/turns/${kept.turn}/go-on`, { from: 9 })).body;
}

test("Discard this attempt lets the turn go: an attempt that saved nothing is dropped and RPH is told it left", async () => {
  const { b } = await resumingBed({ answers: [FAILS], global: NO_RETRIES });
  const { turn } = await failed(b);
  await b.until("the run to be over", () => b.turns.runs.ofChat(USER, CHAT).length === 0);

  const let_ = await b.page<LetGoReply>("POST", `/api/v1/chats/${CHAT}/turns/${turn}/let-go`);
  expect(let_.body).toEqual({ let: true });
  expect(b.turns.halted.ofChat(USER, CHAT)).toEqual([]);
  expect(b.turns.store.user(USER).turn(turn)?.status).toBe("dropped");
  await b.until("RPH to be told the turn left", () => b.left.some((s) => s.turn === turn));
  expect((await b.page<LetGoReply>("POST", `/api/v1/chats/${CHAT}/turns/${turn}/let-go`)).body).toEqual({ let: false });
});

test("any other turn beginning in the chat lets the stopped one go", async () => {
  const { b } = await resumingBed({ answers: [FAILS, replying("The stairs creak.")], global: NO_RETRIES });
  const { turn, message } = await failed(b);
  await b.until("the run to be over", () => b.turns.runs.ofChat(USER, CHAT).length === 0);

  b.host.send(CHAT, "I climb on.");
  const next = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(next.error).toBeNull();
  expect(next.messageId).not.toBe(message);
  await settledTurn(b, next.generationId!);
  expect(b.turns.halted.ofChat(USER, CHAT)).toEqual([]);
  expect(b.turns.store.user(USER).turn(turn)?.status).toBe("dropped");
  expect(b.left.some((s) => s.turn === turn)).toBe(true);
});

test("with the Assistant set to try first, a failed turn starts one job of his with the mend brief and the turn by name, and never a second", async () => {
  const { b } = await resumingBed({ answers: [FAILS, { pieces: [{ text: "The provider's gateway failed once; nothing to change." }] }], global: `${NO_RETRIES}assistant:\n  tryFirst: true\n` });
  const { turn } = await failed(b);
  const tried = await b.until("the Assistant's job to be started", () => b.turns.halted.of(USER, turn)?.tried ?? null);
  const job = await b.turns.harness.jobs.get(USER, tried);
  expect(job?.agent).toBe("assistant");
  expect(job?.brief).toContain(`Turn ${turn} of this chat stopped on a failure before it finished`);
  expect(job?.brief).toContain("turn_go_on");
  // Kept again (a later stop of the same turn), it is not tried again.
  const listed = await b.turns.harness.jobs.list({ user: USER });
  expect(listed.jobs.filter((j) => j.agent === "assistant")).toHaveLength(1);
});

test("with trying first off, as shipped, a failed turn starts no job", async () => {
  const { b } = await resumingBed({ answers: [FAILS], global: NO_RETRIES });
  const { turn } = await failed(b);
  await b.until("the run to be over", () => b.turns.runs.ofChat(USER, CHAT).length === 0);
  expect(b.turns.halted.of(USER, turn)?.tried).toBeNull();
  expect((await b.turns.harness.jobs.list({ user: USER })).jobs).toEqual([]);
});

// ---------------------------------------------------------------- through RPH itself

/** A bed on the seam RPE ships, over RPH: the preset he chose, which a generation RPE asks for plays with. */
async function shippedBed(options: Omit<TurnBedOptions, "resumes">): Promise<TurnBed> {
  const b = await openTurnBed({ legacyAuthor: true, ...options });
  b.host.db?.run("INSERT INTO settings (key, value, user_id) VALUES (?, ?, ?)", "activeLoomPresetId", JSON.stringify(PRESET), USER);
  beds.push(b);
  return b;
}

/** The Author's first answer: its intent record and a look at the world, a point its work can go back to. */
const LOOKS = { pieces: [{ text: "<intent>Look first.</intent>" }, { call: "world_query", args: { at: "world" } }] };
const REFUSED = { pieces: [], end: { error: "Your request was blocked under the provider's usage policy.", stop: "refusal" } };

/** Resume pressed on the line under the turn's reply, as it stood: the generation it began, and its turn once settled. */
async function resumed(b: TurnBed, turn: string): Promise<{ generation: string; settled: TurnRow }> {
  await b.until("the run to be over", () => b.turns.runs.ofChat(USER, CHAT).length === 0);
  const pressed = await b.page<GoOnReply>("POST", `/api/v1/chats/${CHAT}/turns/${turn}/go-on`, {});
  if (!("started" in pressed.body)) throw new Error(`the press began nothing: ${JSON.stringify(pressed.body)}`);
  return { generation: pressed.body.started.generation, settled: await settledTurn(b, pressed.body.started.generation) };
}

test("end to end through RPH: a turn whose call the provider refused is gone on with on the same turn, from where it stood, and its reply is written", async () => {
  const b = await shippedBed({ answers: [LOOKS, REFUSED, replying("The lamp turns over the rocks.")], global: "calls:\n  refusalRetries: 0\n" });
  b.host.send(CHAT, "I climb the stairs.");
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).toContain("The model's provider refused this turn's request under its own policy");
  expect(out.error).toContain("go on with it from the line under this reply, on another connection if you like");
  const kept = await b.until("the stopped turn to be kept", () => b.turns.halted.ofChat(USER, CHAT)[0]);
  expect(kept).toMatchObject({ cause: "failed", message: out.messageId });
  const listed = (await b.page<HaltedReply>("GET", `/api/v1/chats/${CHAT}/turns/${kept.turn}/halted`)).body.halted;
  expect(listed[0]).toMatchObject({ turn: kept.turn, cause: "failed", error: { code: "provider", broke: { failure: "refused" } }, points: [{ call: 1, tools: ["world_query"] }] });

  const { generation, settled } = await resumed(b, kept.turn);
  expect(settled).toMatchObject({ id: kept.turn, status: "done" });
  expect(b.turns.runs.byGeneration(USER, generation)).toMatchObject({ kind: "resume", turn: kept.turn, status: "released", reply: "The lamp turns over the rocks." });
  // Nothing played again: three calls in all, and the call that goes on carries the look the first one made.
  expect(b.model.requests).toHaveLength(3);
  expect(JSON.stringify(b.model.requests[2]!.messages)).toContain("world_query");
  expect(b.requests.at(-1)?.resume).toEqual({ shown: "drop" });
  expect(b.turns.halted.ofChat(USER, CHAT)).toEqual([]);
  expect(b.left.some((s) => s.turn === kept.turn)).toBe(false);
});

test("end to end through RPH: a turn stopped at its model call is gone on with on the same turn, and its reply is written", async () => {
  const hold = gate();
  const b = await shippedBed({ answers: [LOOKS, { pieces: [{ hold }, { text: "<reply>Too late.</reply>" }] }, replying("Wren looks up from the lamp.")] });
  b.host.send(CHAT, "I climb the stairs.");
  const generating = b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  await b.until("the Author's second call to be held", () => b.model.requests.length === 2);
  b.host.stop(USER, { chat: CHAT });
  const out = await generating;
  expect(out.stopped).toBe(true);
  const kept = await b.until("the stopped turn to be kept", () => b.turns.halted.ofChat(USER, CHAT)[0]);
  expect(kept.cause).toBe("stopped");

  const { generation, settled } = await resumed(b, kept.turn);
  expect(settled).toMatchObject({ id: kept.turn, status: "done" });
  expect(b.turns.runs.byGeneration(USER, generation)).toMatchObject({ kind: "resume", turn: kept.turn, status: "released", reply: "Wren looks up from the lamp." });
  expect(b.model.requests).toHaveLength(3);
  expect(b.turns.halted.ofChat(USER, CHAT)).toEqual([]);
});

test("with resume.turns off, a failed turn is let go as before and its line offers nothing", async () => {
  const b = await shippedBed({ answers: [FAILS], global: `${NO_RETRIES}resume:\n  turns: false\n` });
  b.host.send(CHAT, "I climb the stairs.");
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).not.toContain(KEPT);
  await b.until("the run to be over", () => b.turns.runs.ofChat(USER, CHAT).length === 0);
  expect(b.turns.halted.ofChat(USER, CHAT)).toEqual([]);
  const run = b.turns.runs.byGeneration(USER, out.generationId!);
  await b.until("RPH to be told the turn left", () => b.left.some((s) => s.turn === run?.turn));
});

/** A press to go on with `turn` whose request never comes: Lumiverse's start answers, and sends nothing. */
async function pressWaiting(b: TurnBed, turn: string): Promise<void> {
  b.composition.door.lumiverse()!.writes.startGeneration = async () => "generation-pressed";
  const pressed = await b.page<GoOnReply>("POST", `/api/v1/chats/${CHAT}/turns/${turn}/go-on`, {});
  expect("started" in pressed.body).toBe(true);
}

/** The press still waits: a second one is refused as asked. */
async function stillWaiting(b: TurnBed, turn: string): Promise<void> {
  expect((await b.page<GoOnReply>("POST", `/api/v1/chats/${CHAT}/turns/${turn}/go-on`, {})).body).toMatchObject({ refused: "asked" });
}

const STOPPING = "RPE is stopping. This request did not start. Try again when RPE is running.";
const INTERRUPTED = "RPE stopped while preparing this request. Check the chat and any unfinished turn before trying again.";

test("a request that comes as RPE stops is refused before it takes anything: the stopped turn stays to go on with, the press stays waiting, nothing is written", async () => {
  const { b } = await resumingBed({ answers: [FAILS, replying("The stairs creak.")], global: NO_RETRIES });
  const { turn } = await failed(b);
  await b.until("the run to be over", () => b.turns.runs.ofChat(USER, CHAT).length === 0);
  await pressWaiting(b, turn);
  b.host.send(CHAT, "I climb on.");
  await b.turns.lane.settled();
  const changes = (): number => b.app.db.query<{ n: number }, []>("SELECT total_changes() AS n").get()?.n ?? -1;
  const before = changes();
  // What an intake reads of the chat: a request refused before it is taken reads nothing.
  const reads = b.composition.door.lumiverse()!.reads;
  const path = reads.path.bind(reads);
  let read = 0;
  reads.path = async (chat) => {
    if (b.turns.lane.intakesGoing() > 0) read += 1;
    return await path(chat);
  };

  b.turns.lane.stopping();
  const next = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });

  expect(next.error).toContain(STOPPING);
  expect(read).toBe(0);
  expect(changes()).toBe(before);
  expect(b.turns.halted.ofChat(USER, CHAT).map((h) => h.turn)).toEqual([turn]);
  expect(b.turns.store.user(USER).turn(turn)?.status).toBe("open");
  await stillWaiting(b, turn);
});

test("a stop that begins while a request's intake reads the chat ends it refused before it takes the press or lets the stopped turn go", async () => {
  const { b } = await resumingBed({ answers: [FAILS, replying("The stairs creak.")], global: NO_RETRIES });
  const { turn } = await failed(b);
  await b.until("the run to be over", () => b.turns.runs.ofChat(USER, CHAT).length === 0);
  await pressWaiting(b, turn);
  b.host.send(CHAT, "I climb on.");
  await b.turns.lane.settled();
  // The intake's read of the chat's path is held until the stop has begun.
  const reads = b.composition.door.lumiverse()!.reads;
  const path = reads.path.bind(reads);
  const reading = Promise.withResolvers<void>();
  const go = Promise.withResolvers<void>();
  reads.path = async (chat) => {
    if (b.turns.lane.intakesGoing() > 0) {
      reading.resolve();
      await go.promise;
    }
    return await path(chat);
  };

  const next = b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  await reading.promise;
  b.turns.lane.stopping();
  go.resolve();

  expect((await next).error).toContain(STOPPING);
  expect(b.turns.halted.ofChat(USER, CHAT).map((h) => h.turn)).toEqual([turn]);
  expect(b.turns.store.user(USER).turn(turn)?.status).toBe("open");
  expect(b.left.some((s) => s.turn === turn)).toBe(false);
  await stillWaiting(b, turn);
});

test("a stop during the release of a previous attempt retains it and reports interrupted preparation", async () => {
  const { b } = await resumingBed({ answers: [FAILS], global: NO_RETRIES });
  const { turn } = await failed(b);
  await b.until("the run to be over", () => b.turns.runs.going === 0);
  b.host.send(CHAT, "I climb on.");
  await b.turns.lane.settled();
  const stopping = Promise.withResolvers<void>();
  const go = Promise.withResolvers<boolean>();
  b.turns.harness.live.stopTurn = async () => {
    stopping.resolve();
    return await go.promise;
  };
  const next = b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  await stopping.promise;
  b.turns.lane.stopping();
  go.resolve(false);
  const result = await next;
  expect(result.error).toContain(INTERRUPTED);
  expect(result.error).not.toContain(STOPPING);
  expect(b.logged.filter((entry) => entry.fields?.generation === result.generationId && entry.message.includes("nothing of it"))).toEqual([]);
  expect(b.turns.halted.ofChat(USER, CHAT).map((h) => h.turn)).toEqual([turn]);
  expect(b.app.db.query("SELECT id, status FROM turn WHERE chat = ?").all(CHAT)).toEqual([{ id: turn, status: "open" }]);
  expect(b.left.some((s) => s.turn === turn)).toBe(false);
  expect(b.requests).toHaveLength(1);
});

test("a discard already committed finishes turnLeft before harness close and never starts the next attempt", async () => {
  const { b } = await resumingBed({ answers: [FAILS], global: NO_RETRIES });
  const { turn } = await failed(b);
  await b.until("the run to be over", () => b.turns.runs.going === 0);
  b.host.send(CHAT, "I climb on.");
  await b.turns.lane.settled();
  const { harness, lane } = b.turns;
  const leaving = Promise.withResolvers<void>();
  const draining = Promise.withResolvers<void>();
  const order: string[] = [];
  const left = harness.turnLeft.bind(harness);
  const close = harness.close.bind(harness);
  const prepared = lane.prepared.bind(lane);
  lane.prepared = async () => {
    draining.resolve();
    await prepared();
  };
  harness.turnLeft = async (scope) => {
    leaving.resolve();
    await draining.promise;
    await left(scope);
    order.push("left");
  };
  harness.close = async () => {
    order.push("close");
    await close();
  };
  const next = b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  await leaving.promise;
  expect(b.turns.halted.ofChat(USER, CHAT)).toEqual([]);
  expect(b.app.db.query("SELECT id, status FROM turn WHERE chat = ?").all(CHAT)).toEqual([{ id: turn, status: "dropped" }]);
  const closing = b.app.close();
  const result = await next;
  await closing;
  expect(order).toEqual(["left", "close"]);
  expect(result.error).toContain(INTERRUPTED);
  expect(b.left.filter((s) => s.turn === turn)).toHaveLength(1);
  expect(b.requests).toHaveLength(1);
});
