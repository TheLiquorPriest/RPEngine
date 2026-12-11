// End-to-end rig play on the shipped folder definitions (`4.01-tasks.md` §4.76 Done when):
//   1. Plays a `scene` turn on the shipped folder definitions (zero custom `.agents/` files):
//      Author loads workflow `scene`, asks `@gm`, hands prose to `@narrator` via `write_reply`,
//      releases via `reply_release`, and begins owed work for `@keeper` and `@clerk` via
//      `say(..., { for: "owed", wait: false })`.
//   2. Plays a `production` turn of one table on the shipped folder definitions:
//      Author loads workflow `production`, writes `outline` (`tabletop` beat naming `@character:c-wren`),
//      delegates table play through `@director` -> referee (`for: "referee"`) -> `play/quay` window ->
//      `@character:c-wren` -> `perceive({ table: "play/quay", ... })`, hands beat `b01` to `@narrator`
//      via `write_reply({ part: "p1", beats: ["b01"], ... })`, releases via `reply_release`, and begins
//      owed work for `@keeper` and `@clerk`.
//   Verifies every run resolves cleanly through the shipped folder definitions with zero `generalRuns`
//   fallbacks. Every name is invented.

import { afterEach, describe, expect, test } from "bun:test";
import type { JsonObject } from "rp-harness/contract";
import type { Answer } from "rp-harness/testing/rig";
import { addCharacter, CastRecord, pinCasting } from "../../src/cast";
import { castAt } from "../../src/cast/path";
import { storySliceOf } from "../../src/story/fold";
import { StoryRecord } from "../../src/story/record";
import { storyAt } from "../../src/story/path";
import { world } from "../iface/rig";
import { AUTHOR_WINDOW, CHAT, CONNECTION, openTurnBed, playsWorld, PRESET, settledTurn, type TurnBed, type TurnBedOptions, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

async function bed(options: TurnBedOptions): Promise<TurnBed> {
  const b = await openTurnBed(options);
  beds.push(b);
  return b;
}

type ReplyValue = Exclude<Answer, Function>;
const call = (name: string, args: JsonObject, id: string): ReplyValue => ({ pieces: [{ call: name, args, id }] });
const words = (text: string): ReplyValue => ({ pieces: [{ text }] });
const reqText = (request: unknown): string => JSON.stringify(request).replaceAll("\\n", "\n");
const routeAnswers = (fn: (req: Parameters<Extract<Answer, Function>>[0]) => Answer, count = 40): Answer[] =>
  Array.from({ length: count }, (): Answer => (req, callInfo) => {
    const out = fn(req);
    return typeof out === "function" ? out(req, callInfo) : out;
  });

describe("shipped folder definitions rig play (4.76 Done when)", () => {
  test("plays a `scene` turn on the shipped folder definitions: reply released by Author, owed work begun and closed for keeper and clerk, zero generalRuns", async () => {
    let authorStep = 0;
    let gmStep = 0;
    let narratorStep = 0;
    let keeperStep = 0;
    let clerkStep = 0;
    let wrenId = "";

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      allRules: true,
      global: "offscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You are the GM of this story:")) {
          gmStep += 1;
          return words("The quay gate is unlocked and the tide is still low.");
        }
        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          return words("Cold salt spray drifts across the low-tide stones as Wren unlatches the iron gate.");
        }
        if (text.includes("You are the keeper:")) {
          keeperStep += 1;
          if (keeperStep === 1) {
            return call("story_record", { operations: [{ op: "beat", text: "Wren unlatched the quay gate at low tide." }] }, "sr-scene-1");
          }
          return words("Keeper recorded the scene turn.");
        }
        if (text.includes("You are the Clerk:")) {
          clerkStep += 1;
          return words("Clerk reconciled the scene turn's world record.");
        }
        // Standing Author on shipped folder definition:
        authorStep += 1;
        if (authorStep === 1) {
          return {
            pieces: [
              { text: "<intent>Wants: step onto the quay.\nLeaves: the mood.\nScope: one moment.\nStory lane: scene continues.\nEngine lane: check the gate.\nNeeds: GM word on the gate.</intent>\nWorkflow: scene, because the gate and tide must be right; narrator writes." },
              { call: "workflow", args: { name: "scene" }, id: "wf-scene" },
              { call: "say", args: { to: "@gm", text: "Is the quay gate unlocked and how is the tide?", wait: true }, id: "say-gm-scene" },
            ],
          };
        }
        if (authorStep === 2) {
          return call("write_reply", { part: "p1", brief: "Write Wren unlatching the unlocked quay gate at low tide." }, "wr-scene-1");
        }
        if (authorStep === 3) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "rel-scene-1" },
              { call: "say", args: { to: "@keeper", text: "Record the quay gate beat.", for: "owed", wait: false }, id: "owe-keeper-scene" },
              { call: "say", args: { to: "@clerk", text: "Bring the world record to the reply.", for: "owed", wait: false }, id: "owe-clerk-scene" },
            ],
          };
        }
        return words("Scene turn closed.");
      }),
    });
    await playsWorld(b, world());

    b.host.send(CHAT, "I check whether the quay gate is unlocked.");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen.error).toBeNull();
    expect(gen.reply?.content).toContain("Cold salt spray drifts across the low-tide stones");
    const turn = await settledTurn(b, gen.generationId!);

    // Wait for both keeper and clerk owed jobs to complete and land in the store cleanly.
    await b.until("keeper and clerk owed jobs to finish and land", async () => {
      const list = await b.turns.harness.jobs.list({ user: USER, chat: CHAT });
      const keeper = list.jobs.find((j) => j.agent === "keeper" && j.owed === true && j.state === "done");
      const clerk = list.jobs.find((j) => j.agent === "clerk" && j.owed === true && j.state === "done");
      if (keeper === undefined || clerk === undefined) return false;
      const landed = (id: string): boolean => {
        const row = b.app.db.query<{ ended: number | null }, [string, string]>("SELECT ended FROM job WHERE user = ? AND id = ?").get(USER, id);
        return row !== null && row.ended !== null;
      };
      return landed(keeper.id) && landed(clerk.id);
    });
    await b.turns.ledger.settled();

    expect(gmStep).toBe(1);
    expect(narratorStep).toBe(1);
    expect(keeperStep).toBeGreaterThanOrEqual(2);
    expect(clerkStep).toBe(1);

    const u = b.turns.store.user(USER);
    const nextStory = new StoryRecord(storyAt(u, CHAT, null), storySliceOf(u.afterHead(CHAT).state.state));
    expect(nextStory.of("beat").some((bt) => bt.fields.text === "Wren unlatched the quay gate at low tide.")).toBe(true);

    const led = await b.turns.ledger.read(USER, CHAT, turn.id);
    expect(led.owed.find((o) => o.item === "story")?.status).toBe("closed");
    expect(led.owed.find((o) => o.item === "cast")?.status).toBe("closed");
    expect(led.owed.find((o) => o.item === "engine")?.status).toBe("closed");

    // Zero runs fell back to unsectioned general keys!
    expect(await b.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
  }, 30_000);

  test("plays a `production` turn of one table on the shipped folder definitions: play/quay table, perceive, narrator part, reply released, owed work begun for keeper and clerk, zero generalRuns", async () => {
    let authorStep = 0;
    let directorStep = 0;
    let refereeStep = 0;
    let wrenStep = 0;
    let narratorStep = 0;
    let keeperStep = 0;
    let clerkStep = 0;
    let wrenId = "";

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      allRules: true,
      global: "offscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You are one person of the story:")) {
          wrenStep += 1;
          return words("I keep the brass key in my coat pocket and ask who sent the ferryman.");
        }
        // Referee uses `director/referee.md` (distinct from standing director's `director/system-prompt.md`).
        if (text.includes("You lead a table the way someone leads a game for friends.")) {
          refereeStep += 1;
          if (refereeStep === 1) {
            return call(
              "window",
              {
                make: {
                  name: "play/quay",
                  life: "turn",
                  members: [
                    { who: `@character:${wrenId}`, as: "writer" },
                    { who: "@author", as: "reader" },
                  ],
                  parts: [{ name: "scene", text: "Rain falls on the stone quay beside the harbor ferry." }],
                },
              },
              "w-make-quay",
            );
          }
          if (refereeStep === 2) {
            return call("say", { to: "play/quay", text: "The ferryman holds out a wet hand and asks for the harbor key.", hear: [`@character:${wrenId}`], wait: true }, "say-quay-wren");
          }
          if (refereeStep === 3) {
            return call("perceive", { table: "play/quay" }, "perc-quay-1");
          }
          return words("Table play/quay closed: Wren kept the brass key and questioned who sent the ferryman.");
        }
        if (text.includes("You are the director of this story:")) {
          directorStep += 1;
          if (directorStep === 1) {
            return call("delegate", { agent: "director", for: "referee", brief: "Referee table play/quay for beat b01 with Wren Hale." }, "del-referee-1");
          }
          return words("Beat b01 played at play/quay: Wren kept the key and asked who sent the ferryman.");
        }
        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          return words('Rain beads on the ferryman\'s sleeve. Wren keeps her fingers closed around the brass key inside her coat. "Who sent you?" she asks.');
        }
        if (text.includes("You are the keeper:")) {
          keeperStep += 1;
          if (keeperStep === 1) {
            return call("story_record", { operations: [{ op: "beat", text: "Wren kept the harbor key and questioned the ferryman on the quay." }] }, "sr-prod-1");
          }
          return words("Keeper recorded the production turn.");
        }
        if (text.includes("You are the Clerk:")) {
          clerkStep += 1;
          return words("Clerk reconciled the production turn's world record.");
        }
        // Standing Author on shipped folder definition:
        authorStep += 1;
        if (authorStep === 1) {
          return {
            pieces: [
              { text: "<intent>Wants: test whether Wren hands over the key.\nLeaves: Wren's choice.\nScope: one table.\nStory lane: key choice.\nEngine lane: quay.\nNeeds: table play.</intent>\nWorkflow: production, because Wren's choice turns the scene; narrator writes." },
              { call: "workflow", args: { name: "production" }, id: "wf-prod" },
              {
                call: "window",
                args: {
                  make: {
                    name: "outline",
                    life: "turn",
                    parts: [
                      { name: "end", text: "Wren has decided whether to trust the ferryman with the harbor key." },
                      { name: "b01", text: `tabletop\n@character:${wrenId} faces the ferryman on the quay over the harbor key.` },
                    ],
                  },
                },
                id: "w-outline-prod",
              },
            ],
          };
        }
        if (authorStep === 2) {
          return call("say", { to: "@director", text: "Play beat b01 (Wren and the ferryman on the quay).", wait: true }, "say-dir-prod");
        }
        if (authorStep === 3) {
          return call("write_reply", { part: "p1", beats: ["b01"], brief: "Tell beat b01 from play/quay in third person past tense." }, "wr-prod-1");
        }
        if (authorStep === 4) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "rel-prod-1" },
              { call: "say", args: { to: "@keeper", text: "Record beat b01 and what Wren lived at play/quay.", for: "owed", wait: false }, id: "owe-keeper-prod" },
              { call: "say", args: { to: "@clerk", text: "Bring the world record to the reply.", for: "owed", wait: false }, id: "owe-clerk-prod" },
            ],
          };
        }
        return words("Production turn closed.");
      }),
    });
    await playsWorld(b, world());
    // Seed principal character Wren Hale in the cast record so `@character:<id>` resolves cleanly.
    const wren = await b.app.writes.run(() => {
      const c = addCharacter(b.app.db, USER, CHAT, "Wren Hale", Date.now());
      pinCasting(b.app.db, USER, c.id, "principal", { chat: CHAT, now: Date.now() });
      return c;
    });
    wrenId = wren.id;

    b.host.send(CHAT, "The ferryman steps up through the rain and asks Wren for the harbor key.");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen.error).toBeNull();
    expect(gen.reply?.content).toContain("Who sent you?");
    const turn = await settledTurn(b, gen.generationId!);

    // Wait for both keeper and clerk owed jobs to complete and land in the store cleanly.
    await b.until("keeper and clerk owed jobs to finish and land", async () => {
      const list = await b.turns.harness.jobs.list({ user: USER, chat: CHAT });
      const keeper = list.jobs.find((j) => j.agent === "keeper" && j.owed === true && j.state === "done");
      const clerk = list.jobs.find((j) => j.agent === "clerk" && j.owed === true && j.state === "done");
      if (keeper === undefined || clerk === undefined) return false;
      const landed = (id: string): boolean => {
        const row = b.app.db.query<{ ended: number | null }, [string, string]>("SELECT ended FROM job WHERE user = ? AND id = ?").get(USER, id);
        return row !== null && row.ended !== null;
      };
      return landed(keeper.id) && landed(clerk.id);
    });
    await b.turns.ledger.settled();

    expect(directorStep).toBeGreaterThanOrEqual(2);
    expect(refereeStep).toBeGreaterThanOrEqual(4);
    expect(wrenStep).toBe(1);
    expect(narratorStep).toBe(1);
    expect(keeperStep).toBeGreaterThanOrEqual(2);
    expect(clerkStep).toBe(1);

    // Wren's perception from `perceive({ table: "play/quay" })` was recorded in the cast record!
    const u = b.turns.store.user(USER);
    const cast = CastRecord.read(b.turns.store, USER, castAt(u, CHAT, null));
    const perceptions = cast.of(wrenId, "perception");
    expect(perceptions.some((p) => String(p.fields.content ?? "").includes("asks for the harbor key"))).toBe(true);

    // Beat was recorded by keeper's owed piece, and both keeper + clerk owed items closed on the ledger!
    const nextStory = new StoryRecord(storyAt(u, CHAT, null), storySliceOf(u.afterHead(CHAT).state.state));
    expect(nextStory.of("beat").some((bt) => bt.fields.text === "Wren kept the harbor key and questioned the ferryman on the quay.")).toBe(true);

    const led = await b.turns.ledger.read(USER, CHAT, turn.id);
    expect(led.owed.find((o) => o.item === "story")?.status).toBe("closed");
    expect(led.owed.find((o) => o.item === "cast")?.status).toBe("closed");
    expect(led.owed.find((o) => o.item === "engine")?.status).toBe("closed");

    // Zero runs fell back to unsectioned general keys!
    expect(await b.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
  }, 30_000);
});
