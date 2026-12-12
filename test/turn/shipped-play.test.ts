// End-to-end rig play across all 7 multi-lane surfaces on the 21 shipped folder definitions
// (zero custom `.agents/` overrides, zero `generalRuns` fallbacks):
//   1. `scene`: Author -> GM -> Narrator -> release -> owed keeper & clerk.
//   2. `production`: Author -> outline -> Director -> referee -> `play/quay` -> `@character` -> `perceive` -> Narrator -> release -> owed keeper & clerk.
//   3. `ruling`: pure 0-write OOC ruling opens zero owed items (`led.owed === []`, `led.state === "settled"`, zero keeper/clerk wakes).
//   4. `line` + multi-span `window` `let_go` across `toolResult` boundaries: standing Author inspects window on turn 2, lets go of multi-entry items from turn 1, and continues with zero record/work mismatch.
//   5. `swipe` fork: `play_carry` + post-fork `say(wait: true)` to `@gm` + async helper `delegate(wait: false)` + `listen({ until })` resolving cleanly without deadlock.
//   6. `turn.onNextMessage: "ask"` -> Go on interrupt keeping partial keeper write, passing turn 1 owed state into turn 2 `turn:start`, oldest-first `turn:owed` closing both turns, plus `POST /stop` on an active owed piece with zero post-stop `@author` wakes.
//   7a. Mid-turn standing-lead graceful restart + `/halted` (`cause: "restart"`) + `/go-on` resume with zero `Session is closed` errors.
//   7b. `402: Insufficient Balance` credit error during `@clerk` owed stretch handled passively with `owed_failed` notice and zero `@author` failure-notice wake ping-pong.
// Every name is invented.

import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CreateHarnessOptions } from "rp-harness";
import type { JsonObject } from "rp-harness/contract";
import { type Answer, gate, type RecordedRequest, rigModels, scriptedModel } from "rp-harness/testing/rig";
import { EXTENSION_IDENTIFIER, readRegistration, REGISTRATION_FILE } from "../../src/adapter/lumiverse/pipe-wire";
import { LumiverseSession } from "../../src/adapter/lumiverse/session";
import { dataPaths, openApp, SecretsFile } from "../../src/app";
import { compose } from "../../src/app/compose";
import { configOf, prepareDataFolder } from "../../src/app/config";
import { addCharacter, CastRecord, pinCasting } from "../../src/cast";
import { castAt } from "../../src/cast/path";
import { startExtension } from "../../src/ext/start";
import type { ApiRoutes } from "../../src/shared/api";
import { hashJson } from "../../src/shared/hash";
import { storySliceOf } from "../../src/story/fold";
import { StoryRecord } from "../../src/story/record";
import { storyAt } from "../../src/story/path";
import { REAL_CLOCK } from "../ext/rig";
import { world } from "../iface/rig";
import { StandInDb } from "../standin/db";
import { LumiverseServer } from "../standin/http";
import { ADMIN, installRpe } from "../standin/install";
import { StandIn } from "../standin/lumiverse";
import { AUTHOR_WINDOW, CHARACTER, CHAT, CONNECTION, GREETING, type Logged, openTurnBed, playsWorld, PRESET, settledTurn, type TurnBed, type TurnBedOptions, USER } from "./bed";

async function runWithBed(run: (bed: (options: TurnBedOptions) => Promise<TurnBed>) => Promise<void>): Promise<void> {
  const owned: TurnBed[] = [];
  const bed = async (options: TurnBedOptions): Promise<TurnBed> => {
    const b = await openTurnBed(options);
    owned.push(b);
    return b;
  };
  try {
    await run(bed);
  } finally {
    for (const b of owned.splice(0).reverse()) await b.close();
  }
}

type ReplyValue = Exclude<Answer, Function>;
const call = (name: string, args: JsonObject, id: string): ReplyValue => ({ pieces: [{ call: name, args, id }] });
const words = (text: string): ReplyValue => ({ pieces: [{ text }] });
const reqText = (request: unknown): string => JSON.stringify(request).replaceAll("\\n", "\n");
const routeAnswers = (fn: (req: Parameters<Extract<Answer, Function>>[0]) => Answer, count = 48): Answer[] =>
  Array.from({ length: count }, (): Answer => (req, callInfo) => {
    const out = fn(req);
    return typeof out === "function" ? out(req, callInfo) : out;
  });

function toolResultsOf(request: RecordedRequest | undefined): { tool: string; error: boolean; text: string }[] {
  const messages = request?.messages ?? [];
  const from = messages.findLastIndex((m) => m.role === "assistant");
  return messages.slice(from + 1).flatMap((m) =>
    m.role === "toolResult"
      ? [{ tool: m.toolName, error: m.isError, text: m.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n") }]
      : [],
  );
}

async function waitOwedLanded(b: TurnBed, agents: readonly string[], turnId?: string): Promise<void> {
  await b.until(`owed jobs (${agents.join(", ")}) to finish and land`, async () => {
    const list = await b.turns.harness.jobs.list({ user: USER, chat: CHAT });
    for (const agent of agents) {
      const job = list.jobs.find((j) => j.agent === agent && j.owed === true && j.state === "done" && (turnId === undefined || j.scope.turn === turnId));
      if (job === undefined) return false;
      const row = b.app.db.query<{ ended: number | null }, [string, string]>("SELECT ended FROM job WHERE user = ? AND id = ?").get(USER, job.id);
      if (row === null || row.ended === null) return false;
    }
    return true;
  });
  await b.turns.ledger.settled();
}

/**
 * Opens an RPE bed on the 21 shipped folder definitions (zero custom `.agents/` files) whose
 * `restart()` performs a graceful shutdown (`app.close()`) and reopens directly on the exact same
 * data directory and SQLite/seat state on disk.
 */
async function openGracefulShippedBed(options: { answers: Answer[]; global?: string }) {
  const PASSWORD = "brass and lamp oil";
  const root = await mkdtemp(join(tmpdir(), "rpe-shipped-restart-"));
  const paths = dataPaths(join(root, "rpe"));
  await prepareDataFolder(paths);
  await writeFile(paths.globalConfig, `stack: { off: [] }\n${options.global ?? ""}`, "utf8");

  const db = new StandInDb();
  db.write({ user: [{ id: USER, name: "Marlow", email: "marlow@example.invalid", username: "marlow" }], characters: [], chats: [], messages: [], world_books: [], world_book_entries: [], personas: [], presets: [], settings: [], message_breakdowns: [] });
  db.run("INSERT INTO settings (key, value, user_id) VALUES (?, ?, ?)", "activeLoomPresetId", JSON.stringify(PRESET), USER);
  const host = new StandIn();
  host.db = db;
  host.presets.set(PRESET, {
    id: PRESET,
    name: "Lamp",
    blocks: [
      { id: "b-main", name: "Main", role: "system", content: "You narrate a lighthouse on Gannet Rock, one scene at a time." },
      { id: "b-history", name: "Chat History", role: "system", content: "", marker: "chat_history" },
    ],
  });
  host.addChat({ id: CHAT, user: USER, name: "The lighthouse", character: CHARACTER, messages: [{ id: "m-greeting", role: "assistant", content: GREETING }] });

  const server = new LumiverseServer({ clock: REAL_CLOCK, db, host, accounts: [{ id: USER, username: "marlow", password: PASSWORD }] });
  const { id: extId } = await installRpe(host, { code: (api) => startExtension(api) });
  const signIn = await new LumiverseSession({ base: server.base, fetch: server.fetch, signIn: null, save: async () => undefined, owner: () => USER, clock: REAL_CLOCK, log: () => undefined }).signIn("marlow", PASSWORD);
  await new SecretsFile(paths.secrets).write("lumiverse", { ...signIn });

  const logged: Logged[] = [];
  const log = {
    debug: (message: string, fields?: Record<string, unknown>) => logged.push({ level: "debug", message, ...(fields !== undefined ? { fields: fields as Logged["fields"] } : {}) }),
    info: (message: string, fields?: Record<string, unknown>) => logged.push({ level: "info", message, ...(fields !== undefined ? { fields: fields as Logged["fields"] } : {}) }),
    warn: (message: string, fields?: Record<string, unknown>) => logged.push({ level: "warn", message, ...(fields !== undefined ? { fields: fields as Logged["fields"] } : {}) }),
    error: (message: string, fields?: Record<string, unknown>) => logged.push({ level: "error", message, ...(fields !== undefined ? { fields: fields as Logged["fields"] } : {}) }),
  };

  const model = scriptedModel(options.answers, { contextWindow: AUTHOR_WINDOW, maxTokens: 4_000 });
  const config = configOf({ port: 0, lumiverse: { url: server.base, user: USER, database: db.path, connection: CONNECTION } }, {}, "shipped graceful restart test");
  let providerKey: string | null = null;
  const limitMs = Number(process.env.RPE_TEST_LIMIT_MS) || 5_000;
  const until = async <T>(what: string, check: () => T | null | undefined | false | Promise<T | null | undefined | false>): Promise<T> => {
    const end = Date.now() + limitMs;
    for (;;) {
      const v = await check();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await Bun.sleep(5);
    }
  };

  const startApp = async () => {
    const listed = rigModels([model]);
    const scripted: Pick<CreateHarnessOptions, "models"> = {
      models: {
        models: () => listed,
        agentModel: async (choice) => model.agentModel(choice.effort === undefined || choice.effort === "inherit" || choice.effort === "auto" ? "off" : choice.effort),
      },
    };
    const composition = compose({ fetch: server.fetch, open: server.open, harness: scripted });
    const app = await openApp({ paths, config, version: "shipped-restart", areas: [...composition.areas], ui: null, log });
    const turns = composition.turns();
    if (turns === null) throw new Error("turn lane missing");
    providerKey ??= (await app.auth.makeKey("provider")).key;
    const token = (await app.auth.mintPageToken(USER, "extension")).token;
    const listening = await app.start();
    const origins = new Set([new URL(listening.url).origin, new URL(listening.loopback).origin]);
    for (const origin of origins) host.servers.set(origin, (request) => fetch(request));
    await until("extension registration", () => {
      const registered = readRegistration(JSON.parse(host.readFile(`users/${USER}/extensions/${EXTENSION_IDENTIFIER}/${REGISTRATION_FILE}`) ?? "null"));
      return registered !== null && origins.has(new URL(registered.base).origin) ? registered : null;
    });
    await until("event socket open", () => composition.door.lumiverse()?.events.open);
    host.connections.set(CONNECTION, { id: CONNECTION, base: `${listening.url}/v1`, key: providerKey, model: "rpe" });

    const page = async <T>(method: "GET" | "POST", path: string, body?: unknown) => {
      const res = await fetch(`${listening.url}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      return { status: res.status, body: (await res.json()) as T };
    };
    return { app, composition, turns, page, close: () => app.close() };
  };

  let current = await startApp();
  const close = async () => {
    await Promise.resolve().then(() => current.close()).catch(() => undefined);
    await Promise.resolve().then(() => host.spindle.disable(ADMIN, extId)).catch(() => undefined);
    await Promise.resolve().then(() => server.stop()).catch(() => undefined);
    await Promise.resolve().then(() => db.close()).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  };

  try {
    const doc = world();
    const rev = hashJson(doc);
    await current.app.writes.run(() => {
      const store = current.turns.store.user(USER);
      store.putWorld(rev, doc);
      store.createChat({ id: CHAT, world: doc.id, revision: rev });
    });
  } catch (error) {
    await close();
    throw error;
  }

  return {
    get current() {
      return current;
    },
    host,
    model,
    logged,
    until,
    restart: async () => {
      await current.close();
      current = await startApp();
    },
    close,
  };
}

describe("shipped folder definitions rig play (4.76 Done when)", () => {
  test("plays a `scene` turn on the shipped folder definitions: reply released by Author, owed work begun and closed for keeper and clerk, zero generalRuns", () => runWithBed(async (bed) => {
    let authorStep = 0;
    let gmStep = 0;
    let narratorStep = 0;
    let keeperStep = 0;
    let clerkStep = 0;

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
  }), 30_000);

  test("plays a `production` turn of one table on the shipped folder definitions: play/quay table, perceive, narrator part, reply released, owed work begun for keeper and clerk, zero generalRuns", () => runWithBed(async (bed) => {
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
  }), 30_000);

  test("Surface 3 (`ruling`): pure 0-write OOC ruling opens zero owed items and wakes neither keeper nor clerk", () => runWithBed(async (bed) => {
    let authorStep = 0;
    let gmStep = 0;
    let narratorStep = 0;
    let keeperStep = 0;
    let clerkStep = 0;

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      allRules: true,
      global: "offscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You are the GM of this story:")) {
          gmStep += 1;
          return words("OOC odds: swimming the harbor channel at low tide is a routine check (DC 10), taking 8 minutes. No world state changed.");
        }
        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          return words("Out of character: at low tide, crossing the harbor channel is a routine swim check (DC 10) taking about 8 minutes. The story remains where it stood.");
        }
        if (text.includes("You are the keeper:")) {
          keeperStep += 1;
          return words("Keeper should not have woken.");
        }
        if (text.includes("You are the Clerk:")) {
          clerkStep += 1;
          return words("Clerk should not have woken.");
        }
        authorStep += 1;
        if (authorStep === 1) {
          return {
            pieces: [
              { text: "<intent>Wants: OOC odds for swimming the channel.\nLeaves: the story paused.\nScope: ruling only.\nStory lane: none.\nEngine lane: odds query only.\nNeeds: GM odds.</intent>\nWorkflow: ruling, because this is an out-of-character question with zero state changes." },
              { call: "workflow", args: { name: "ruling" }, id: "wf-ruling" },
              { call: "say", args: { to: "@gm", text: "What are the OOC odds and time to swim the harbor channel at low tide?", wait: true }, id: "say-gm-ruling" },
            ],
          };
        }
        if (authorStep === 2) {
          return call("write_reply", { part: "p1", brief: "Write a plain OOC ruling: low-tide channel swim is DC 10 and takes 8 minutes; nothing in the story changed." }, "wr-ruling-1");
        }
        if (authorStep === 3) {
          return call("reply_release", {}, "rel-ruling-1");
        }
        return words("Ruling turn closed.");
      }),
    });
    await playsWorld(b, world());

    b.host.send(CHAT, "((OOC: What are the odds of swimming across the harbor channel at low tide?))");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen.error).toBeNull();
    expect(gen.reply?.content).toContain("DC 10");
    const turn = await settledTurn(b, gen.generationId!);
    await b.turns.ledger.settled();

    const led = await b.turns.ledger.read(USER, CHAT, turn.id);
    expect(led.owed).toEqual([]);
    expect(led.state).toBe("settled");
    expect(gmStep).toBe(1);
    expect(narratorStep).toBe(1);
    expect(keeperStep).toBe(0);
    expect(clerkStep).toBe(0);
    expect(await b.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
  }), 30_000);

  test("Surface 4 (`line` + multi-span `window` `let_go`): letting go across toolResult boundaries succeeds with zero record/work mismatch", () => runWithBed(async (bed) => {
    let authorStep = 0;
    let narratorStep = 0;
    let keeperStep = 0;
    let clerkStep = 0;
    let turn1Id = "";
    let windowListText = "";
    let letGoNames: string[] = [];
    let letGoResult: { tool: string; error: boolean; text: string } | undefined;

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      allRules: true,
      global: "offscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          if (narratorStep === 1) return words('"The lantern oil will hold until dawn," Wren says quietly.');
          return words('"Shut the leeward latch before the mist comes in," Wren adds.');
        }
        if (text.includes("You are the keeper:")) {
          keeperStep += 1;
          return words(`Keeper recorded line turn ${keeperStep}.`);
        }
        if (text.includes("You are the Clerk:")) {
          clerkStep += 1;
          return words(`Clerk reconciled line turn ${clerkStep}.`);
        }
        authorStep += 1;
        // Turn 1: workflow("line") + write_reply + reply_release + owed keeper/clerk across multiple tool calls.
        if (authorStep === 1) {
          return {
            pieces: [
              { text: "<intent>Wants: one short spoken line on the quay.\nLeaves: the rest.\nScope: one line.\nStory lane: brief exchange.\nEngine lane: none.\nNeeds: reply.</intent>\nWorkflow: line." },
              { call: "workflow", args: { name: "line" }, id: "wf-line-1" },
              { call: "write_reply", args: { part: "p1", brief: "Write Wren's single spoken line about the lantern oil." }, id: "wr-line-1" },
            ],
          };
        }
        if (authorStep === 2) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "rel-line-1" },
              { call: "say", args: { to: "@keeper", text: "Record Turn 1 line.", for: "owed", wait: false }, id: "owe-keeper-line-1" },
              { call: "say", args: { to: "@clerk", text: "Bring the world record to Turn 1 line.", for: "owed", wait: false }, id: "owe-clerk-line-1" },
            ],
          };
        }
        if (authorStep === 3) {
          return words("Turn 1 line closed.");
        }
        // Turn 2: workflow("line") + window({}) inspect -> multi-entry window({ let_go }) spanning tool calls/results -> write_reply + release.
        if (authorStep === 4) {
          return {
            pieces: [
              { text: "<intent>Wants: second spoken line while trimming Turn 1 from the standing window.\nLeaves: the mood.\nScope: one line.\nStory lane: brief exchange.\nEngine lane: none.\nNeeds: window tidy + reply.</intent>\nWorkflow: line." },
              { call: "workflow", args: { name: "line" }, id: "wf-line-2" },
              { call: "window", args: {}, id: "win-list-2" },
            ],
          };
        }
        if (authorStep === 5) {
          const listRes = toolResultsOf(req).find((r) => r.tool === "window");
          windowListText = listRes?.text ?? "";
          // Gather multiple carried items from Turn 1 / earlier calls spanning toolResult boundaries.
          const found = new Set<string>();
          if (turn1Id !== "") found.add(`piece:${turn1Id}`);
          for (const match of windowListText.matchAll(/\b((?:piece|call|briefing|given|reply):[^\s,;()]+)/g)) {
            if (match[1] !== undefined) found.add(match[1]);
          }
          letGoNames = [...found].slice(0, 4);
          return call(
            "window",
            { let_go: letGoNames.map((name) => ({ name, note: "Turn 1 line already settled." })) },
            "win-letgo-2",
          );
        }
        if (authorStep === 6) {
          letGoResult = toolResultsOf(req).find((r) => r.tool === "window");
          return call("write_reply", { part: "p1", brief: "Write Wren's second spoken line about shutting the leeward latch." }, "wr-line-2");
        }
        if (authorStep === 7) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "rel-line-2" },
              { call: "say", args: { to: "@keeper", text: "Record Turn 2 line.", for: "owed", wait: false }, id: "owe-keeper-line-2" },
              { call: "say", args: { to: "@clerk", text: "Bring the world record to Turn 2 line.", for: "owed", wait: false }, id: "owe-clerk-line-2" },
            ],
          };
        }
        return words("Turn 2 line closed.");
      }),
    });
    await playsWorld(b, world());

    b.host.send(CHAT, "I ask Wren whether the lantern oil will hold.");
    const gen1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen1.error).toBeNull();
    const turn1 = await settledTurn(b, gen1.generationId!);
    turn1Id = turn1.id;
    await waitOwedLanded(b, ["keeper", "clerk"], turn1.id);

    b.host.send(CHAT, "I glance toward the leeward shutter.");
    const gen2 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen2.error).toBeNull();
    expect(gen2.reply?.content).toContain("leeward latch");
    const turn2 = await settledTurn(b, gen2.generationId!);
    await waitOwedLanded(b, ["keeper", "clerk"], turn2.id);

    expect(windowListText).toContain(`piece:${turn1.id}`);
    expect(letGoNames.length).toBeGreaterThanOrEqual(2);
    expect(letGoResult?.error).toBe(false);
    expect(b.logged.some((l) => `${l.message} ${JSON.stringify(l.fields ?? {})}`.includes("differs from the agent's work"))).toBe(false);

    for (const tid of [turn1.id, turn2.id]) {
      const led = await b.turns.ledger.read(USER, CHAT, tid);
      expect(led.owed.find((o) => o.item === "story")?.status).toBe("closed");
      expect(led.owed.find((o) => o.item === "cast")?.status).toBe("closed");
      expect(led.owed.find((o) => o.item === "engine")?.status).toBe("closed");
    }
    expect(await b.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
  }), 30_000);

  test("Surface 5 (`swipe` fork): `play_carry`, post-fork `say(wait: true)` to `@gm`, and async helper `delegate(wait: false)` + `listen` resolve cleanly without deadlock", () => runWithBed(async (bed) => {
    const loreHelperHold = gate();
    let authorStep = 0;
    let gmStep = 0;
    let loreHelperStep = 0;
    let narratorStep = 0;
    let keeperStep = 0;
    let clerkStep = 0;

    let playCarryRes: { tool: string; error: boolean; text: string } | undefined;
    let gmSwipeSayRes: { tool: string; error: boolean; text: string } | undefined;
    let delegateRes: { tool: string; error: boolean; text: string } | undefined;
    let listenRes: { tool: string; error: boolean; text: string } | undefined;

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      allRules: true,
      global: "offscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You were started to look into the lore for someone of the company.")) {
          loreHelperStep += 1;
          return {
            pieces: [
              { hold: loreHelperHold },
              { text: "Harbor lore check: the lower quay steps are carved slate above the tideline." },
            ],
          };
        }
        if (text.includes("You are the GM of this story:")) {
          gmStep += 1;
          if (gmStep === 1) {
            return call("world_apply", { operations: [{ op: "pass_time", minutes: 20, source: { from: "gm" } }] }, "wa-swipe-gm-1");
          }
          if (gmStep === 2) {
            return words("Twenty minutes passed; the lower harbor steps are now above the waterline.");
          }
          // Post-fork call on Attempt 1 (swipe):
          return words("Confirmed on swipe: the carried twenty minutes stand and the lower slate steps remain clear.");
        }
        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          if (narratorStep === 1) return words("Attempt one: twenty minutes ebb away while fog hides the harbor steps.");
          return words("Attempt two: clear dusk reveals the carried twenty minutes and the carved slate steps.");
        }
        if (text.includes("You are the keeper:")) {
          keeperStep += 1;
          return words(`Keeper recorded swipe attempt ${keeperStep}.`);
        }
        if (text.includes("You are the Clerk:")) {
          clerkStep += 1;
          return words(`Clerk reconciled swipe attempt ${clerkStep}.`);
        }
        authorStep += 1;
        // Attempt 0 (initial turn): stage +20 min via @gm, write & release reply #1, wake owed work.
        if (authorStep === 1) {
          return {
            pieces: [
              { text: "<intent>Wants: wait twenty minutes for the tide.\nLeaves: the weather.\nScope: one scene.\nStory lane: harbor wait.\nEngine lane: pass 20 minutes.\nNeeds: GM clock move.</intent>\nWorkflow: scene." },
              { call: "workflow", args: { name: "scene" }, id: "wf-sw-1" },
              { call: "say", args: { to: "@gm", text: "Pass twenty minutes and check the tide at the harbor steps.", wait: true }, id: "say-gm-sw-1" },
            ],
          };
        }
        if (authorStep === 2) {
          return call("write_reply", { part: "p1", brief: "Write attempt one: twenty minutes pass while fog hides the harbor steps." }, "wr-sw-1");
        }
        if (authorStep === 3) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "rel-sw-1" },
              { call: "say", args: { to: "@keeper", text: "Record attempt one.", for: "owed", wait: false }, id: "owe-k-sw-1" },
              { call: "say", args: { to: "@clerk", text: "Reconcile attempt one.", for: "owed", wait: false }, id: "owe-c-sw-1" },
            ],
          };
        }
        if (authorStep === 4) {
          return words("Attempt one closed.");
        }
        // Attempt 1 (swipe on forked standing sessions!): play_carry -> post-fork say(@gm, wait: true) + async delegate + listen -> write & release reply #2.
        if (authorStep === 5) {
          return {
            pieces: [
              { text: "<intent>Wants: another telling of the carried tide wait.\nLeaves: framing.\nScope: swipe.\nStory lane: carry play.\nEngine lane: confirm carried clock.\nNeeds: play_carry, GM confirmation, async lore check.</intent>\nWorkflow: scene." },
              { call: "tool_use", args: { name: "play_carry", args: {} }, id: "carry-sw-2" },
            ],
          };
        }
        if (authorStep === 6) {
          playCarryRes = toolResultsOf(req).find((r) => r.tool === "tool_use");
          return {
            pieces: [
              { call: "say", args: { to: "@gm", text: "Confirm the carried state on the swipe.", wait: true }, id: "say-gm-sw-2" },
              { call: "delegate", args: { agent: "co-writer", for: "lore", brief: "Check the harbor steps lore for the swipe.", wait: false }, id: "del-lore-sw-2" },
            ],
          };
        }
        if (authorStep === 7) {
          const results = toolResultsOf(req);
          gmSwipeSayRes = results.find((r) => r.tool === "say");
          delegateRes = results.find((r) => r.tool === "delegate");
          const handleMatch = /\b(co-writer-\d+)\b/.exec(delegateRes?.text ?? "");
          const helperHandle = handleMatch?.[1] ?? "co-writer-1";
          // Release the held async lore helper right after listen parks on it.
          setTimeout(() => loreHelperHold.open(), 25);
          return call("listen", { until: [helperHandle] }, "listen-sw-2");
        }
        if (authorStep === 8) {
          listenRes = toolResultsOf(req).find((r) => r.tool === "listen");
          return call("write_reply", { part: "p1", brief: "Write attempt two: clear dusk over the carried tide and carved slate steps." }, "wr-sw-2");
        }
        if (authorStep === 9) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "rel-sw-2" },
              { call: "say", args: { to: "@keeper", text: "Record attempt two.", for: "owed", wait: false }, id: "owe-k-sw-2" },
              { call: "say", args: { to: "@clerk", text: "Reconcile attempt two.", for: "owed", wait: false }, id: "owe-c-sw-2" },
            ],
          };
        }
        return words("Attempt two closed.");
      }),
    });
    await playsWorld(b, world());

    // Attempt 0:
    b.host.send(CHAT, "I wait twenty minutes on the quay for the tide to ebb.");
    const gen1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen1.error).toBeNull();
    const turn1 = await settledTurn(b, gen1.generationId!);
    await waitOwedLanded(b, ["keeper", "clerk"], turn1.id);

    const u = b.turns.store.user(USER);
    const clockAfterAttempt0 = u.stateAt(turn1.id).state.world.clock;
    expect(clockAfterAttempt0).toBeGreaterThan(u.startOf(turn1.id).state.world.clock);

    // Attempt 1 (swipe on the same chat step!):
    const gen2 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET, type: "swipe", message: turn1.message! });
    expect(gen2.error).toBeNull();
    expect(gen2.reply?.content).toContain("carved slate steps");
    const turn2 = await settledTurn(b, gen2.generationId!);
    expect(turn2.id).not.toBe(turn1.id);
    await waitOwedLanded(b, ["keeper", "clerk"], turn2.id);

    expect(playCarryRes?.error).toBe(false);
    expect(playCarryRes?.text).toContain("What the attempt this one replaces played is carried onto this attempt:");
    expect(u.stateAt(turn2.id).state.world.clock).toBe(clockAfterAttempt0);

    // Post-fork `say({ to: "@gm", wait: true })` returned `@gm`'s real non-empty reply text!
    expect(gmSwipeSayRes?.error).toBe(false);
    expect(gmSwipeSayRes?.text).toContain("Confirmed on swipe: the carried twenty minutes stand");

    // Async `delegate(wait: false)` + `listen({ until })` parked and resolved cleanly without deadlocking!
    expect(loreHelperStep).toBe(1);
    expect(delegateRes?.error).toBe(false);
    expect(listenRes?.error).toBe(false);
    expect(listenRes?.text).toContain("carved slate");

    expect(await b.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
  }), 30_000);

  test("Surface 6 (`turn.onNextMessage: ask` -> Go on interrupt + `POST /stop` zero re-wake) on shipped folder definitions", () => runWithBed(async (bed) => {
    const keeperFirstCallHold = gate();
    const keeperStopHold = gate();
    let authorStep = 0;
    let narratorStep = 0;
    let keeperStep = 0;
    let clerkStep = 0;
    let authorTurn3Closed = false;
    let keeperHitStopHold = false;

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      allRules: true,
      global: "turn:\n  onNextMessage: ask\noffscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          if (narratorStep === 1) return words("Lantern light sweeps Turn 1's harbor jetty.");
          if (narratorStep === 2) return words("Sea mist rolls over Turn 2's stone pier.");
          return words("A gulls' cry echoes across Turn 3's mooring.");
        }
        if (text.includes("You are the keeper:")) {
          keeperStep += 1;
          if (keeperStep === 1) {
            // Turn 1 keeper call 1: holds at gate, then writes ONE partial beat before Go on stops it at next request!
            return {
              pieces: [
                { hold: keeperFirstCallHold },
                { call: "story_record", args: { operations: [{ op: "beat", text: "Turn 1 partial beat kept before Go on." }] }, id: "sr-s6-t1" },
              ],
            };
          }
          if (keeperStep === 2) {
            // Turn 2 keeper owed piece: receives BOTH unrecorded replies oldest-first and closes both turns!
            return words("Keeper recorded both Turn 1 and Turn 2 cleanly.");
          }
          // Turn 3 keeper owed piece: holds on `keeperStopHold` so POST /stop interrupts it mid-flight!
          keeperHitStopHold = true;
          return {
            pieces: [
              { hold: keeperStopHold },
              { text: "Turn 3 keeper stopped before finishing." },
            ],
          };
        }
        if (text.includes("You are the Clerk:")) {
          clerkStep += 1;
          return words(`Clerk reconciled turn ${clerkStep}.`);
        }
        authorStep += 1;
        // Turn 1:
        if (authorStep === 1) {
          return {
            pieces: [
              { text: "<intent>Play Turn 1 on the jetty.</intent>\nWorkflow: line." },
              { call: "workflow", args: { name: "line" }, id: "wf-s6-1" },
              { call: "write_reply", args: { part: "p1", brief: "Write Turn 1 on the jetty." }, id: "wr-s6-1" },
            ],
          };
        }
        if (authorStep === 2) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "rel-s6-1" },
              { call: "say", args: { to: "@keeper", text: "Record Turn 1.", for: "owed", wait: false }, id: "owe-k-s6-1" },
              { call: "say", args: { to: "@clerk", text: "Reconcile Turn 1.", for: "owed", wait: false }, id: "owe-c-s6-1" },
            ],
          };
        }
        if (authorStep === 3) return words("Turn 1 closed.");
        // Turn 2:
        if (authorStep === 4) {
          return {
            pieces: [
              { text: "<intent>Play Turn 2 after Go on.</intent>\nWorkflow: line." },
              { call: "workflow", args: { name: "line" }, id: "wf-s6-2" },
              { call: "write_reply", args: { part: "p1", brief: "Write Turn 2 on the pier." }, id: "wr-s6-2" },
            ],
          };
        }
        if (authorStep === 5) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "rel-s6-2" },
              { call: "say", args: { to: "@keeper", text: "Record Turn 1 and Turn 2.", for: "owed", wait: false }, id: "owe-k-s6-2" },
              { call: "say", args: { to: "@clerk", text: "Reconcile Turn 2.", for: "owed", wait: false }, id: "owe-c-s6-2" },
            ],
          };
        }
        if (authorStep === 6) return words("Turn 2 closed.");
        // Turn 3 (for POST /stop zero re-wake check):
        if (authorStep === 7) {
          return {
            pieces: [
              { text: "<intent>Play Turn 3 on the mooring.</intent>\nWorkflow: line." },
              { call: "workflow", args: { name: "line" }, id: "wf-s6-3" },
              { call: "write_reply", args: { part: "p1", brief: "Write Turn 3 on the mooring." }, id: "wr-s6-3" },
            ],
          };
        }
        if (authorStep === 8) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "rel-s6-3" },
              { call: "say", args: { to: "@keeper", text: "Record Turn 3.", for: "owed", wait: false }, id: "owe-k-s6-3" },
              { call: "say", args: { to: "@clerk", text: "Reconcile Turn 3.", for: "owed", wait: false }, id: "owe-c-s6-3" },
            ],
          };
        }
        authorTurn3Closed = true;
        return words("Turn 3 closed.");
      }),
    });
    await playsWorld(b, world());

    // --- Part A: Turn 1 releases reply, clerk finishes, keeper parks mid-call 1 on `keeperFirstCallHold`. ---
    b.host.send(CHAT, "I walk out onto the jetty.");
    const gen1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen1.error).toBeNull();
    const turn1 = await settledTurn(b, gen1.generationId!);
    await waitOwedLanded(b, ["clerk"], turn1.id);
    await b.until("keeper owed job to enter call 1", () => keeperStep === 1);
    const turn1KeeperJob = (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs.find((j) => j.agent === "keeper" && j.owed === true && j.scope.turn === turn1.id)!;
    expect(turn1KeeperJob).toBeDefined();

    // Send Turn 2 while keeper's Turn 1 owed stretch is parked -> next-message ask gate triggers!
    b.host.send(CHAT, "I peer out through the sea mist.");
    const gen2Promise = b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    await b.until("next-message gate asking", () => b.turns.nextMessage.pending(USER, CHAT)?.state === "asking");

    type NextMessageAnswerReply = ApiRoutes["POST /api/v1/chats/:chat/next-message/answer"]["reply"];
    const goOnRes = await b.page<NextMessageAnswerReply>("POST", `/api/v1/chats/${CHAT}/next-message/answer`, { choice: "go on" });
    expect(goOnRes).toEqual({ status: 200, body: { answered: true, state: "answered" } });

    // Brief tick so `stopTurn(..., { only: "owed", atNextRequest: true })` is armed, then release keeper call 1!
    await Bun.sleep(40);
    keeperFirstCallHold.open();

    const gen2 = await gen2Promise;
    expect(gen2.error).toBeNull();
    const turn2 = await settledTurn(b, gen2.generationId!);
    await waitOwedLanded(b, ["keeper", "clerk"], turn2.id);

    // Keeper's Turn 1 job stopped at its next request (`cancelled`), yet its partial `story_record` beat stood before Turn 2!
    expect((await b.turns.harness.jobs.get(USER, turn1KeeperJob.id))?.state).toBe("cancelled");
    const u = b.turns.store.user(USER);
    const storyAtT2 = StoryRecord.read(b.turns.store, USER, storyAt(u, CHAT, turn2.id));
    expect(storyAtT2.of("beat").some((bt) => bt.fields.text === "Turn 1 partial beat kept before Go on.")).toBe(true);

    // Turn 2's Author `turn:start` mentions Turn 1's still-owed keeper record and `went_on`!
    const turn2AuthorReq = b.model.requests.find((r) => reqText(r).includes("I peer out through the sea mist."));
    expect(turn2AuthorReq).toBeDefined();
    const turn2StartText = reqText(turn2AuthorReq);
    expect(turn2StartText).toContain("Still owed by earlier turns:");
    expect(turn2StartText).toContain(`Turn ${turn1.id}, keeper:`);
    expect(turn2StartText).toContain("The player went on before the last turn was recorded.");

    // Keeper's Turn 2 `turn:owed` view listed BOTH Turn 1 and Turn 2 oldest-first, and closed both!
    const keeperReqs = b.model.requests.filter((r) => reqText(r).includes("You are the keeper:"));
    expect(keeperReqs.length).toBe(2);
    const secondKeeperText = reqText(keeperReqs[1]);
    expect(secondKeeperText).toContain("2 replies are not recorded yet, the oldest first.");
    const idxT1 = secondKeeperText.indexOf("Lantern light sweeps Turn 1's harbor jetty.");
    const idxT2 = secondKeeperText.indexOf("Sea mist rolls over Turn 2's stone pier.");
    expect(idxT1).toBeGreaterThan(-1);
    expect(idxT2).toBeGreaterThan(idxT1);

    const t1Led = await b.turns.ledger.read(USER, CHAT, turn1.id);
    const t2Led = await b.turns.ledger.read(USER, CHAT, turn2.id);
    expect(t1Led.owed.find((o) => o.item === "story")).toMatchObject({ status: "closed", closedBy: { turn: turn2.id } });
    expect(t1Led.owed.find((o) => o.item === "cast")).toMatchObject({ status: "closed", closedBy: { turn: turn2.id } });
    expect(t2Led.owed.find((o) => o.item === "story")?.status).toBe("closed");
    expect(t2Led.owed.find((o) => o.item === "cast")?.status).toBe("closed");
    expect(t2Led.owed.find((o) => o.item === "engine")?.status).toBe("closed");

    // --- Part B: Explicit `POST /stop` on an active owed piece produces ZERO post-stop wakes of `@author`! ---
    b.host.send(CHAT, "I check the harbor mooring line.");
    const gen3 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen3.error).toBeNull();
    const turn3 = await settledTurn(b, gen3.generationId!);
    await waitOwedLanded(b, ["clerk"], turn3.id);
    await b.until("Turn 3 author piece closed", () => authorTurn3Closed);
    await b.until("keeper Turn 3 owed piece holding before POST /stop", () => keeperHitStopHold);
    const turn3KeeperJob = (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs.find((j) => j.agent === "keeper" && j.owed === true && j.scope.turn === turn3.id)!;
    expect(turn3KeeperJob).toBeDefined();

    const authorStepBeforeStop = authorStep;
    const stopRes = await b.page<{ stopped: boolean }>("POST", `/api/v1/chats/${CHAT}/turns/${turn3.id}/stop`);
    expect(stopRes).toEqual({ status: 200, body: { stopped: true } });
    keeperStopHold.open();

    await b.until("Turn 3 keeper owed job stopped", async () => {
      const state = (await b.turns.harness.jobs.get(USER, turn3KeeperJob.id))?.state;
      return state === "cancelled" || state === "failed" || state === "done";
    });
    await Bun.sleep(150);
    await b.turns.ledger.settled();

    expect((await b.turns.harness.jobs.get(USER, turn3KeeperJob.id))?.state).toBe("cancelled");
    expect(authorStep).toBe(authorStepBeforeStop);
    expect(await b.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
  }), 30_000);

  test("Surface 7a: mid-turn standing-lead graceful restart reports `/halted` (`cause: restart`) and `/go-on` resumes cleanly with zero `Session is closed` errors", async () => {
    const midTurnHold = gate();
    let authorStep = 0;
    let narratorStep = 0;
    let keeperStep = 0;
    let clerkStep = 0;

    const gbed = await openGracefulShippedBed({
      global: "offscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          return words("Wren lifts the brass shutter after the brief silence and smiles across the quay.");
        }
        if (text.includes("You are the keeper:")) {
          keeperStep += 1;
          return words("Keeper recorded the resumed turn.");
        }
        if (text.includes("You are the Clerk:")) {
          clerkStep += 1;
          return words("Clerk reconciled the resumed turn.");
        }
        authorStep += 1;
        if (authorStep === 1) {
          return {
            pieces: [
              { text: "<intent>Play a single line on the quay.</intent>\nWorkflow: line." },
              { call: "workflow", args: { name: "line" }, id: "wf-r7a-1" },
            ],
          };
        }
        if (authorStep === 2) {
          // Hold mid-turn before `write_reply` / `reply_release` so graceful restart interrupts this open turn!
          return {
            pieces: [
              { hold: midTurnHold },
              { text: "Should be interrupted before sending." },
            ],
          };
        }
        // Resumed call after `/go-on`:
        if (authorStep === 3) {
          return call("write_reply", { part: "p1", brief: "Write Wren lifting the brass shutter on the quay." }, "wr-r7a-1");
        }
        if (authorStep === 4) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "rel-r7a-1" },
              { call: "say", args: { to: "@keeper", text: "Record the resumed turn.", for: "owed", wait: false }, id: "owe-k-r7a-1" },
              { call: "say", args: { to: "@clerk", text: "Reconcile the resumed turn.", for: "owed", wait: false }, id: "owe-c-r7a-1" },
            ],
          };
        }
        return words("Resumed turn closed.");
      }),
    });

    try {
      gbed.host.send(CHAT, "I wait for Wren to lift the shutter.");
      const firstGen = gbed.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });

      await gbed.until("standing Author parked on mid-turn call 2 before restart", () => authorStep === 2);
      const activeRun = await gbed.until("open turn run registered", () => gbed.current.turns.runs.ofChat(USER, CHAT)[0]);
      const turnId = activeRun.turn;

      // Graceful shutdown and reopen on the exact same data folder!
      await gbed.restart();
      await firstGen.catch(() => undefined);

      const haltedRes = await gbed.current.page<{ halted: { turn: string; cause: string }[] }>("GET", `/api/v1/chats/${CHAT}/halted`);
      expect(haltedRes.status).toBe(200);
      expect(haltedRes.body.halted).toEqual([expect.objectContaining({ turn: turnId, cause: "restart" })]);

      const goRes = await gbed.current.page<ApiRoutes["POST /api/v1/chats/:chat/turns/:turn/go-on"]["reply"]>(
        "POST",
        `/api/v1/chats/${CHAT}/turns/${turnId}/go-on`,
        {},
      );
      expect(goRes.status).toBe(200);
      expect("started" in goRes.body).toBe(true);

      // Wait for the resumed turn to finish releasing the reply and settling cleanly, plus owed work!
      await gbed.until(
        "resumed turn to settle with reply",
        () => gbed.current.turns.store.user(USER).turn(turnId)?.status === "done" && gbed.current.turns.runs.ofChat(USER, CHAT).length === 0,
      );
      await gbed.until("resumed turn owed jobs to finish", async () => {
        const list = await gbed.current.turns.harness.jobs.list({ user: USER, chat: CHAT });
        const k = list.jobs.find((j) => j.agent === "keeper" && j.owed === true && j.state === "done");
        const c = list.jobs.find((j) => j.agent === "clerk" && j.owed === true && j.state === "done");
        return k !== undefined && c !== undefined;
      });
      await gbed.current.turns.ledger.settled();

      expect(narratorStep).toBe(1);
      expect(keeperStep).toBe(1);
      expect(clerkStep).toBe(1);
      expect(gbed.host.chats.get(CHAT)?.messages.at(-1)?.content).toContain("lifts the brass shutter");
      expect(gbed.logged.filter((l) => `${l.message} ${JSON.stringify(l.fields ?? {})}`.includes("Session is closed"))).toEqual([]);
      expect(await gbed.current.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
    } finally {
      await gbed.close();
    }
  }, 30_000);

  test("Surface 7b: `402: Insufficient Balance` credit error during `@clerk` owed stretch records `owed_failed` passively with zero `@author` wake ping-pong", () => runWithBed(async (bed) => {
    const clerkFailHold = gate();
    let authorStep = 0;
    let authorClosed = false;
    let narratorStep = 0;
    let keeperStep = 0;
    let clerkStep = 0;

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      allRules: true,
      global: "offscreen:\n  on: false\n",
      answers: routeAnswers((req): Answer => {
        const text = reqText(req);
        if (text.includes("You are the narrator of this chat:")) {
          narratorStep += 1;
          return words("The harbor lantern flickers once against the rising tide.");
        }
        if (text.includes("You are the keeper:")) {
          keeperStep += 1;
          return words("Keeper recorded the harbor lantern turn.");
        }
        if (text.includes("You are the Clerk:")) {
          clerkStep += 1;
          return { pieces: [{ hold: clerkFailHold }], end: { error: "402: Insufficient Balance" } };
        }
        authorStep += 1;
        if (authorStep === 1) {
          return {
            pieces: [
              { text: "<intent>Play a brief lantern exchange.</intent>\nWorkflow: line." },
              { call: "workflow", args: { name: "line" }, id: "wf-402-1" },
              { call: "write_reply", args: { part: "p1", brief: "Write the harbor lantern flickering." }, id: "wr-402-1" },
            ],
          };
        }
        if (authorStep === 2) {
          return {
            pieces: [
              { call: "reply_release", args: {}, id: "rel-402-1" },
              { call: "say", args: { to: "@keeper", text: "Record the lantern flicker.", for: "owed", wait: false }, id: "owe-k-402-1" },
              { call: "say", args: { to: "@clerk", text: "Bring the world record to the reply.", for: "owed", wait: false }, id: "owe-c-402-1" },
            ],
          };
        }
        authorClosed = true;
        return words("Turn closed cleanly.");
      }),
    });
    await playsWorld(b, world());

    b.host.send(CHAT, "I watch the harbor lantern flicker.");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen.error).toBeNull();
    const turn = await settledTurn(b, gen.generationId!);
    await b.until("author turn piece closed", () => authorClosed);
    await waitOwedLanded(b, ["keeper"], turn.id);
    const authorStepAtClose = authorStep;

    // Release `@clerk`'s `402: Insufficient Balance` failure AFTER `@author` has closed and gone idle.
    clerkFailHold.open();
    await b.until("clerk owed job to fail on 402 Insufficient Balance", async () => {
      const list = await b.turns.harness.jobs.list({ user: USER, chat: CHAT });
      return list.jobs.some((j) => j.agent === "clerk" && j.owed === true && j.state === "failed");
    });
    await Bun.sleep(150);
    await b.turns.ledger.settled();

    // Credit failure was NOT retried and did NOT wake `@author` in a failure-notice ping-pong loop!
    expect(narratorStep).toBe(1);
    expect(keeperStep).toBe(1);
    expect(clerkStep).toBe(1);
    expect(authorStep).toBe(authorStepAtClose);

    const told = b.app.db.query<{ body: string }, [string, string]>("SELECT body FROM turn_told WHERE user = ? AND turn = ? AND kind = 'owed_failed'").all(USER, turn.id);
    expect(told.length).toBeGreaterThan(0);
    expect(told[0]!.body).toContain("What it had recorded stands, and the rest stays owed.");
    expect(b.logged.some((l) => `${l.message} ${JSON.stringify(l.fields ?? {})}`.includes("Insufficient Balance"))).toBe(true);

    const led = await b.turns.ledger.read(USER, CHAT, turn.id);
    expect(led.owed.find((o) => o.item === "story")?.status).toBe("closed");
    expect(led.owed.find((o) => o.item === "cast")?.status).toBe("closed");
    expect(led.owed.find((o) => o.item === "engine")?.status).toBe("open");
    expect(await b.turns.harness.definitions.generalRuns({ user: USER, chat: CHAT })).toEqual([]);
  }), 30_000);
});
