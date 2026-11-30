// Going on with a turn that stopped before it finished (patch 3.2.1.3.06): the attempt stays open with its changes while RPH keeps its
// work, the line under its reply offers Resume, and Resume asks Lumiverse for the reply again so that the request it sends goes on with
// the same turn. Any other turn of the chat, a deletion or Discard this attempt lets it go. RPH's resume is reached through RPE's seam
// (`src/turn/resume.ts`); the build's own seam knows no turn to go on with until the pin moves, so the tests give one: it answers the
// session's last turn as resumable until a resume of it ends well, and plays a resume as a fresh answer of the same turn. Played
// through the stand-in Lumiverse on the scripted model. Every name is invented.

import { afterEach, expect, test } from "bun:test";
import type { Harness } from "rp-harness/contract";
import type { HaltedReply, GoOnReply, LetGoReply } from "../../src/shared/api";
import type { ResumableTurn, ResumeOptions, ResumeSeam } from "../../src/turn/resume";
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
    turns: true,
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
  const b = await openTurnBed({ ...options, resumes: made });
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

test("the build's own seam keeps no turn: a failed turn is let go as before, its line offers nothing", async () => {
  const b = await openTurnBed({ answers: [FAILS], global: NO_RETRIES });
  beds.push(b);
  b.host.send(CHAT, "I climb the stairs.");
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
  expect(out.error).not.toContain(KEPT);
  await b.until("the run to be over", () => b.turns.runs.ofChat(USER, CHAT).length === 0);
  expect(b.turns.halted.ofChat(USER, CHAT)).toEqual([]);
  const run = b.turns.runs.byGeneration(USER, out.generationId!);
  await b.until("RPH to be told the turn left", () => b.left.some((s) => s.turn === run?.turn));
});
