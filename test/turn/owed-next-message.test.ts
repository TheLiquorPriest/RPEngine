// Work owed, the next message and Record now (patch 4.01 §§4.5–4.6, 4.01-means §§5.3, 5.5, 5.11,
// 4.01-workflows §§8 and 11, task 4.58):
//   - `turn.onNextMessage` setting (`ask`, `wait`, `go on`) declared with exact 4.01 §4.2 words and
//     grouped under "The next message" in "Turns and replies".
//   - `turn.owed.untold` (with `.names`): head lanes holding open owed items of a released turn for
//     which no owed piece has been begun since release.
//   - Views `turn:owed(<lane>)` (`.prompts/turn-owed.md`) and `turn:staged` (`.prompts/turn-staged.md`):
//     every unrecorded reply oldest first, outline/tables by name with token counts, asked, told,
//     commitments, writer words, staged writes, promises, and `begun` unfinished work.
//   - Full walk of `4.01-workflows.md` §11 (`Done when` of 4.58):
//     * message sent while keeper's owed piece runs -> asked via next-message chip (exact §5.1 words);
//     * on Go on -> keeper stops at next request, recorded changes stand before turn N+1 opens, turn
//       N's unfinished items stay owed, turn N+1's `turn:start` lists what turn N owes + `went_on`;
//     * after turn N+1's reply -> one keeper piece is laid both replies, oldest first, closing both;
//     * swipe of turn N+1 -> reopens the items of turn N that turn N+1's piece had closed;
//     * off-stage tables (`for: "offscreen"`) are never paused or waited on.
//   - `turn.onNextMessage: "wait"` holds the next message until active owed work empties and passes
//     `waited_on`; `"Do this every time"` persists `turn.onNextMessage` at chat level.
//   - Record now (`POST /api/v1/chats/:chat/settle`) begins owed pieces with `company-jobs.md` briefs
//     on standing folder company definitions.
//   - Owed piece failure surfaces `owed_failed` while keeping already-recorded changes and leaving
//     unfinished items owed.
// Every name is invented.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JsonObject } from "rp-harness/contract";
import { type Answer, gate } from "rp-harness/testing/rig";
import { groupOf } from "../../src/app/setting-list";
import type { ApiRoutes } from "../../src/shared/api";
import { storySliceOf } from "../../src/story/fold";
import { StoryRecord } from "../../src/story/record";
import { storyAt } from "../../src/story/path";
import { NO_SESSION, ON_NEXT_MESSAGE, TURN_DEFAULTS, TURN_SETTINGS } from "../../src/turn";
import { detectWholeFiles, wholeFileSignature } from "../../src/turn/whole-files";
import { wholeFilesKvKey } from "../../src/shared/state-view";
import { chipsOf } from "../../src/play/panel-reads";
import { world } from "../iface/rig";
import { AUTHOR_WINDOW, CHAT, CONNECTION, openTurnBed, playsWorld, PRESET, replying, settledTurn, type TurnBed, type TurnBedOptions, USER } from "./bed";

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
const routeAnswers = (fn: (req: Parameters<Extract<Answer, Function>>[0]) => Answer, count = 24): Answer[] =>
  Array.from({ length: count }, (): Answer => (req, callInfo) => {
    const out = fn(req);
    return typeof out === "function" ? out(req, callInfo) : out;
  });
const sessionOf = (b: TurnBed, turnId: string): string => b.turns.runs.ofTurn(USER, turnId)[0]!.session;

type NextMessageReply = ApiRoutes["GET /api/v1/chats/:chat/next-message"]["reply"];
type NextMessageAnswerReply = ApiRoutes["POST /api/v1/chats/:chat/next-message/answer"]["reply"];

const STANDING_LEAD = "storyteller";

/**
 * Installs a standing folder lead (`storyteller`) plus standing head definitions (`keeper`, `clerk`,
 * `director`) into the test global `.agents/` directory. Because shipped whole-file `.agents/keeper.md`
 * and `.agents/director.md` still exist on `3.2.2/p4-int` and hold their own `given:` lists, we write
 * global whole-file overrides for `keeper` and `director` (and folder definitions for `clerk` and
 * `storyteller`), then mark `wholeFilesKvKey("accepted", CHAT)` so `4.62`'s first-message whole-file
 * gate does not hold up the 4.58 next-message tests.
 */
async function installStandingCompany(b: TurnBed): Promise<void> {
  const writeFolderAgent = async (
    name: string,
    agentYml: string[],
    contextYml: string[],
    toolsYml: string[],
    permsYml: string[],
    prompt: string,
  ): Promise<void> => {
    const dir = join(b.app.paths.files, ".agents", name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "agent.yml"), `${agentYml.join("\n")}\n`, "utf8");
    await writeFile(join(dir, "context.yml"), `${contextYml.join("\n")}\n`, "utf8");
    await writeFile(join(dir, "tools.yml"), `${toolsYml.join("\n")}\n`, "utf8");
    await writeFile(join(dir, "permissions.yml"), `${permsYml.join("\n")}\n`, "utf8");
    await writeFile(join(dir, "system-prompt.md"), `${prompt}\n`, "utf8");
  };

  await writeFolderAgent(
    STANDING_LEAD,
    ['description: "Standing Author for 4.58 tests."', 'tier: "top"', 'lane: "none"', "standing: true", "hearsAtWork: true", "enabled: true"],
    ["reads:", '  "*": "off"', "given:", '  "*": "off"', '  "turn:start": "on"', "as:", "  session:", "    prompt:", '      system-prompt: "on"'],
    ["tools:", '  say: "held"', '  window: "held"', '  world_apply: "held"', '  story_record: "held"', '  job_start: "held"'],
    ["speak:", '  "*": "yes"', "start:", '  "*": "yes"', "windows:", '  "*": "write"', "records:", '  story: "yes"', '  world: "yes"', '  cast: "yes"'],
    "You are the standing Author. Reply inside <reply>...</reply> tags.",
  );

  await writeFile(
    join(b.app.paths.files, ".agents", "keeper.md"),
    [
      "---",
      'description: "Standing Keeper for 4.58 tests."',
      "tier: head",
      "lane: record",
      "standing: true",
      "tools: [story_record, window]",
      'given: ["turn:owed(story)"]',
      "purposes:",
      '  owed: ["turn:owed(story)"]',
      "---",
      "You are the standing Keeper. Record beats and cast updates.",
    ].join("\n") + "\n",
    "utf8",
  );

  await writeFolderAgent(
    "clerk",
    ['description: "Standing Clerk for 4.58 tests."', 'tier: "head"', 'lane: "gm"', "standing: true", "hearsAtWork: true", "enabled: true"],
    [
      "reads:",
      '  "*": "off"',
      "given:",
      '  "*": "off"',
      '  "turn:owed(engine)": "on"',
      '  "turn:staged": "on"',
      "as:",
      "  session:",
      "    prompt:",
      '      system-prompt: "on"',
      "for:",
      "  owed:",
      "    given:",
      '      "*": "off"',
      '      "turn:owed(engine)": "on"',
      '      "turn:staged": "on"',
    ],
    ["tools:", '  world_apply: "held"', '  window: "held"'],
    ["windows:", '  "*": "write"', "records:", '  world: "yes"'],
    "You are the standing Clerk. Reconcile staged changes.",
  );

  await writeFile(
    join(b.app.paths.files, ".agents", "director.md"),
    [
      "---",
      'description: "Standing Director for 4.58 tests."',
      "tier: head",
      "lane: roleplay",
      "standing: true",
      "tools: [window, job_start]",
      "given: []",
      "---",
      "You are the standing Director.",
    ].join("\n") + "\n",
    "utf8",
  );

  // Pre-accept the global whole-file overrides for this chat so 4.62's first-message gate stays silent here.
  const defs = await b.turns.harness.definitions.list({ user: USER, chat: CHAT, session: NO_SESSION });
  const items = detectWholeFiles(defs);
  if (items.length > 0) {
    await b.app.writes.run((db) => {
      db.run("INSERT OR REPLACE INTO kv (user, key, value) VALUES (?, ?, ?)", [
        USER,
        wholeFilesKvKey("accepted", CHAT),
        JSON.stringify({ signature: wholeFileSignature(items), choice: "play_as_is", at: Date.now() }),
      ]);
    }, "accepting test whole-file overrides for 4.58");
  }
}

describe("turn.onNextMessage setting and grouping (4.58 (d))", () => {
  test("turn.onNextMessage is declared with exact 4.01 §4.2 words and grouped under The next message in Turns and replies", () => {
    const def = TURN_SETTINGS.find((s) => s.key === "turn.onNextMessage");
    expect(def).toBeDefined();
    expect(def!.default).toBe("ask");
    expect(TURN_DEFAULTS.onNextMessage).toBe("ask");
    expect(ON_NEXT_MESSAGE).toEqual(["ask", "wait", "go on"]);
    expect(def!.name).toBe("When you write before the last turn is recorded");
    expect(def!.about).toBe(
      "What happens to a message you send while the last turn's record is still being written. ask: you are asked each time, under the last reply, with what is still owed. wait: the message is held until nothing is owed. go on: the work still owed stops where it stands, what it recorded is kept, your message is played at once, and the rest is recorded after the new reply. Nothing owed is dropped either way.",
    );
    expect(groupOf(def!)).toMatchObject({ group: "The next message", section: "Turns and replies" });
  });
});

describe("turn.owed.untold fact and turn:owed / turn:staged views (4.58 (b), (c))", () => {
  test(
    "turn.owed.untold lists untold head lanes after release and clears each as its owed piece begins; turn:owed(story), turn:owed(engine) and turn:staged lay out all fields",
    async () => {
      const b = await bed({
        contextWindow: AUTHOR_WINDOW,
        global: "offscreen:\n  on: true\n",
        answers: [
          // Turn 1: Author writes outline (`told`, `asked`, `campfire`), told window, play/lantern table, stages a clock move (via `tool_use`), records a commitment thread with `by`, and releases reply.
          call(
            "window",
            {
              make: {
                name: "outline",
                life: "turn",
                parts: [
                  { name: "b01", text: "told\n@character:c-bram locks the chart chest." },
                  { name: "b02", text: "asked\n@character:c-wren checks the lantern oil." },
                  { name: "b03", text: "campfire\n@character:c-odile argues at the pier." },
                ],
              },
            },
            "w-outline",
          ),
          call("window", { make: { name: "told", life: "turn", parts: [{ name: "b01", text: "Bram turned the brass key twice." }] } }, "w-told"),
          call(
            "window",
            { make: { name: "play/lantern", life: "turn", members: [{ who: "@character:c-odile", as: "writer" }], parts: [{ name: "scene", text: "Lantern table." }] } },
            "w-table",
          ),
          call("tool_use", { name: "world_apply", args: { operations: [{ op: "pass_time", minutes: 30, source: "prose" }] } }, "wa-clock"),
          replying("Bram locks the chart chest while Wren checks the lantern oil and Odile argues on the pier.", "First reply."),
          // Keeper owed piece ends cleanly when invoked later.
          words("Keeper recorded Turn 1."),
        ],
      });
      await playsWorld(b, world());
      await installStandingCompany(b);

      b.host.send(CHAT, "I check on Bram, Wren and Odile.");
      const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
      expect(gen.error).toBeNull();
      const turn1 = await settledTurn(b, gen.generationId!);
      await b.turns.ledger.setSpot(USER, turn1.id, "table", "play/lantern", "quay", "b03");
      // Record a story thread carrying `by` (commitment taken on by a person) on turn1.
      await b.app.writes.run(() => {
        b.turns.store.user(USER).record({ kind: "turn", turn: turn1.id }, [
          {
            lane: "story",
            op: "story.write",
            value: {
              part: "thread",
              item: "th-commit-1",
              value: { title: "Meet Bram at the jetty", by: "Wren", outcome: "stands", told_at_table: true },
            },
            by: "author",
            source: "prose",
          },
        ]);
      });
      await b.turns.ledger.settled();

      const session = b.turns.runs.ofTurn(USER, turn1.id)[0]!.session;
      const scope = { user: USER, chat: CHAT, session, turn: turn1.id };

      // 1. `turn.owed.untold` before any owed piece begins lists keeper, clerk, director (clock moved + offscreen.on = true).
      const before = await b.turns.facts.read(scope, ["turn.owed.untold"]);
      expect(before["turn.owed.untold"]).toEqual({ count: 3, names: ["keeper", "clerk", "director"] });

      // 2. Render `turn:owed(story)`, `turn:owed(engine)`, and `turn:staged` directly via `given`.
      const [storyView, engineView, stagedView] = await b.turns.given(
        scope,
        { id: "keeper-preview", definition: "keeper", key: "keeper" },
        ["turn:owed(story)", "turn:owed(engine)", "turn:staged"],
        { task: "", preview: true },
      );

      expect(storyView?.text).toContain("1 reply is not recorded yet, the oldest first.");
      expect(storyView?.text).toContain("Bram locks the chart chest while Wren checks the lantern oil");
      expect(storyView?.text).toContain("Its outline: window:outline");
      expect(storyView?.text).toContain("Table lantern: window:play/lantern");
      expect(storyView?.text).toContain("Asked alone: character:c-wren, for b02");
      expect(storyView?.text).toContain("window:told/b01");
      expect(storyView?.text).toContain("Wren: Meet Bram at the jetty. It stands; they were told at their table.");

      expect(engineView?.text).toContain("What the turn staged before its reply:");
      expect(engineView?.text).toContain("The clock:");
      expect(stagedView?.text).toContain("The clock:");

      // 3. Begin keeper's owed piece via `jobs.owe` -> `turn.owed.untold` immediately drops `keeper`!
      const started = await b.turns.harness.jobs.owe(scope, { agent: "keeper", brief: "Record turn 1 story.", for: "owed" });
      expect("id" in started).toBe(true);
      await b.turns.ledger.settled();
      const afterKeeper = await b.turns.facts.read(scope, ["turn.owed.untold"]);
      expect(afterKeeper["turn.owed.untold"]).toEqual({ count: 2, names: ["clerk", "director"] });

      // Wait for keeper owed job to finish cleanly and verify it closed keeper's owed items.
      await b.until("keeper owed job to finish", async () => {
        const view = await b.turns.harness.jobs.get(USER, (started as { id: string }).id);
        return view?.state === "done";
      });
      await b.turns.ledger.settled();
      const ledAfter = await b.turns.ledger.read(USER, CHAT, turn1.id);
      expect(ledAfter.owed.find((o) => o.item === "story")?.status).toBe("closed");
      expect(ledAfter.owed.find((o) => o.item === "engine")?.status).toBe("open");
    },
    { timeout: 20_000 },
  );
});

describe("next-message gate walk (4.01-workflows §11, 4.58 Done when)", () => {
  test(
    "message while keeper runs asks via chip; Go on stops keeper at next request keeping its write, turn N+1 lists what N owes, after N+1 one keeper piece gets both replies oldest first, and swiping N+1 reopens turn N's items",
    async () => {
      const keeperFirstCallHold = gate();
      const keeperSecondCallStarted = { count: 0 };

      let turn1AuthorCalls = 0;
      let keeperCalls = 0;

      const b = await bed({
        contextWindow: AUTHOR_WINDOW,
        global: `turn:\n  lead: ${STANDING_LEAD}\n  onNextMessage: ask\noffscreen:\n  on: false\n`,
        answers: routeAnswers((req) => {
          const text = reqText(req);
          // Identify which agent is calling from its system prompt.
          if (text.includes("You are the standing Keeper.")) {
            keeperCalls += 1;
            if (keeperCalls === 1) {
              // Turn N's keeper piece, call 1: holds at gate, then records one beat via `story_record`!
              // Because Go on stops at next request (`atNextRequest: true`), this in-flight call finishes
              // and records its beat, then keeper MUST stop BEFORE call 2!
              return {
                pieces: [
                  { hold: keeperFirstCallHold },
                  {
                    call: "story_record",
                    args: { operations: [{ op: "beat", text: "Turn N partial beat kept before Go on." }] },
                    id: "sr-keeper-t1",
                  },
                ],
              };
            }
            // Turn N+1's owed piece: receives BOTH unrecorded replies oldest first!
            keeperSecondCallStarted.count += 1;
            return words("Keeper recorded both Turn N and Turn N+1 cleanly.");
          }

          if (text.includes("You are the standing Director.")) {
            return words("Off-stage life goes on.");
          }

          // Standing Author calls:
          turn1AuthorCalls += 1;
          if (turn1AuthorCalls === 1) return replying("Lantern light sweeps Turn N's jetty.");
          if (turn1AuthorCalls === 2) return replying("Fog settles over Turn N+1's pier.");
          // Turn N+1 swipe (Turn N+1b): releases alternate reply.
          return replying("Rain lashes the swiped pier instead.");
        }),
      });
      await playsWorld(b, world());
      await installStandingCompany(b);

      // --- STEP 1: Play Turn N, then begin keeper's owed piece (`jobs.owe`, which holds on `keeperFirstCallHold`). ---
      b.host.send(CHAT, "I walk out onto the jetty.");
      const gen1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
      expect(gen1.error).toBeNull();
      const turn1 = await settledTurn(b, gen1.generationId!);

      const owed1 = await b.turns.harness.jobs.owe(
        { user: USER, chat: CHAT, session: sessionOf(b, turn1.id), turn: turn1.id },
        { agent: "keeper", brief: "Record Turn N's story.", for: "owed" },
      );
      if (!("id" in owed1)) throw new Error(JSON.stringify(owed1));
      await b.until("keeper owed job to enter call 1", () => keeperCalls === 1);

      // --- STEP 2: Send Turn N+1 while keeper's piece is running -> asked via next-message chip! ---
      b.host.send(CHAT, "I peer into the fog.");
      const gen2Promise = b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });

      await b.until("next-message gate to ask the player", () => b.turns.nextMessage.pending(USER, CHAT)?.state === "asking");

      const pendingRes = await b.page<NextMessageReply>("GET", `/api/v1/chats/${CHAT}/next-message`);
      expect(pendingRes.status).toBe(200);
      expect(pendingRes.body.pending).toMatchObject({
        state: "asking",
        behind: 1,
      });
      expect(pendingRes.body.pending!.owed).toContain("the keeper");
      expect(pendingRes.body.pending!.owed).not.toContain("the Author's close");

      // Verify exact §5.1 chat chip words from `chipsOf`.
      const chips = chipsOf(b.app.db, b.turns.store.user(USER), USER, CHAT, b.turns.nextMessage.pending(USER, CHAT));
      const nmChip = chips.find((c) => c.kind === "next_message");
      expect(nmChip).toBeDefined();
      expect(nmChip!.label).toBe("The last turn is still being recorded.");
      expect(nmChip!.detail).toContain("Still owed: ");
      expect(nmChip!.detail).toContain("The record is 1 reply behind.");
      expect(nmChip!.actions.map((a) => a.label)).toEqual(["Wait", "Go on"]);

      // --- STEP 3: Press Go on -> keeper finishes its in-flight call (recording its partial beat) and stops BEFORE its next request! ---
      const answerRes = await b.page<NextMessageAnswerReply>("POST", `/api/v1/chats/${CHAT}/next-message/answer`, { choice: "go on" });
      expect(answerRes.status).toBe(200);
      expect(answerRes.body).toEqual({ answered: true, state: "answered" });

      // Give the gate a brief tick to call `stopTurn(..., { only: "owed", atNextRequest: true })`, then release call 1!
      await new Promise((resolve) => setTimeout(resolve, 40));
      keeperFirstCallHold.open();

      const gen2 = await gen2Promise;
      expect(gen2.error).toBeNull();
      const turn2 = await settledTurn(b, gen2.generationId!);
      expect((await b.turns.harness.jobs.get(USER, owed1.id))?.state).toBe("cancelled");
      expect(keeperCalls).toBe(1);

      // Verify what keeper recorded in its first call is IN FORCE in the story record before Turn N+1!
      const u = b.turns.store.user(USER);
      const storyAtT2 = StoryRecord.read(b.turns.store, USER, storyAt(u, CHAT, turn2.id));
      const beat = storyAtT2.of("beat").find((bt) => bt.fields.text === "Turn N partial beat kept before Go on.");
      expect(beat).toBeDefined();

      // Verify Turn N+1's Author request (`turn:start`) listed what Turn N still owes AND `went_on`!
      const turn2AuthorReq = b.model.requests.find((r) => reqText(r).includes("I peer into the fog."));
      expect(turn2AuthorReq).toBeDefined();
      const turn2StartText = reqText(turn2AuthorReq);
      expect(turn2StartText).toContain("Still owed by earlier turns:");
      expect(turn2StartText).toContain(`Turn ${turn1.id}, keeper:`);
      expect(turn2StartText).toContain("1 reply behind");
      expect(turn2StartText).toContain("The player went on before the last turn was recorded.");

      // --- STEP 4: After Turn N+1's reply went out, ONE keeper piece is laid BOTH replies, oldest first! ---
      const owed2 = await b.turns.harness.jobs.owe(
        { user: USER, chat: CHAT, session: sessionOf(b, turn2.id), turn: turn2.id },
        { agent: "keeper", brief: "Record all unrecorded replies.", for: "owed" },
      );
      expect("id" in owed2).toBe(true);
      await b.until("Turn N+1 keeper owed job to finish cleanly", async () => (await b.turns.harness.jobs.get(USER, (owed2 as { id: string }).id))?.state === "done");
      await b.turns.ledger.settled();

      // Find the keeper request for Turn N+1's owed piece and check BOTH replies in oldest-first order!
      const keeperRequests = b.model.requests.filter((r) => reqText(r).includes("You are the standing Keeper."));
      expect(keeperRequests.length).toBe(2); // Call 1 (Turn N, stopped before call 2!) + Call 2 (Turn N+1, covering both replies!)
      const secondKeeperText = reqText(keeperRequests[1]);
      expect(secondKeeperText).toContain("2 replies are not recorded yet, the oldest first.");
      const idxN = secondKeeperText.indexOf("Lantern light sweeps Turn N's jetty.");
      const idxN1 = secondKeeperText.indexOf("Fog settles over Turn N+1's pier.");
      expect(idxN).toBeGreaterThan(-1);
      expect(idxN1).toBeGreaterThan(idxN); // Oldest first!
      const unfinished = secondKeeperText.replaceAll('\\"', '"');
      expect(unfinished).toContain(`"job":"${owed1.id}"`);
      expect(unfinished).toContain(`"part":"beat","item":"${beat!.id}"`);

      // Both Turn N and Turn N+1's keeper items are now CLOSED by Turn N+1's keeper piece!
      const t1AfterClose = await b.turns.ledger.read(USER, CHAT, turn1.id);
      expect(t1AfterClose.owed.find((o) => o.item === "story")).toMatchObject({ status: "closed", closedBy: { turn: turn2.id } });
      expect(t1AfterClose.owed.find((o) => o.item === "cast")).toMatchObject({ status: "closed", closedBy: { turn: turn2.id } });

      // --- STEP 5: Swipe Turn N+1 -> Turn N's items closed by Turn N+1 REOPEN immediately! ---
      const swipeGen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET, type: "swipe", message: turn2.message! });
      expect(swipeGen.error).toBeNull();
      const turn2b = await settledTurn(b, swipeGen.generationId!);
      expect(turn2b.id).not.toBe(turn2.id);

      const t1AfterSwipe = await b.turns.ledger.read(USER, CHAT, turn1.id);
      expect(t1AfterSwipe.state).toBe("replied");
      expect(t1AfterSwipe.owed.find((o) => o.item === "story")).toMatchObject({ status: "open", closedBy: null });
      expect(t1AfterSwipe.owed.find((o) => o.item === "cast")).toMatchObject({ status: "open", closedBy: null });
    },
    { timeout: 20_000 },
  );

  test(
    "turn.onNextMessage: wait holds the next message until active owed work finishes and passes waited_on; off-stage tables are never paused or waited on",
    async () => {
      const keeperHold = gate();
      const offstageHold = gate();
      let authorStep = 0;

      const b = await bed({
        contextWindow: AUTHOR_WINDOW,
        global: `turn:\n  lead: ${STANDING_LEAD}\n  onNextMessage: wait\noffscreen:\n  on: false\n`,
        answers: routeAnswers((req) => {
          const text = reqText(req);
          if (text.includes("You are the standing Keeper.")) {
            return { pieces: [{ hold: keeperHold }, { text: "Keeper finished Turn 1." }] };
          }
          if (text.includes("You are the standing Director.")) {
            return { pieces: [{ hold: offstageHold }, { text: "Off-stage table finished." }] };
          }
          authorStep += 1;
          if (authorStep === 1) return replying("The harbor bell tolls once.");
          return replying("The harbor bell tolls twice.");
        }),
      });
      await playsWorld(b, world());
      await installStandingCompany(b);

      // Play Turn 1, then begin keeper's owed piece (held at `keeperHold`).
      b.host.send(CHAT, "I listen to the bell.");
      const gen1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
      expect(gen1.error).toBeNull();
      const turn1 = await settledTurn(b, gen1.generationId!);

      const session1 = sessionOf(b, turn1.id);
      const owed1 = await b.turns.harness.jobs.owe(
        { user: USER, chat: CHAT, session: session1, turn: turn1.id },
        { agent: "keeper", brief: "Record Turn 1.", for: "owed" },
      );
      expect("id" in owed1).toBe(true);
      await b.until("keeper owed job running", async () => (await b.turns.harness.jobs.get(USER, (owed1 as { id: string }).id))?.state === "running");

      // Also start an off-stage table job (`for: "offscreen"`): it must NEVER hold up or be stopped by the next message!
      const offstageJob = await b.turns.harness.jobs.start({ user: USER, chat: CHAT, session: session1 }, { agent: "director", brief: "Off-stage table.", for: "offscreen" });
      expect("id" in offstageJob).toBe(true);
      await b.until("off-stage job running", async () => (await b.turns.harness.jobs.get(USER, (offstageJob as { id: string }).id))?.state === "running");

      // Send Turn 2 under `turn.onNextMessage: wait` -> message is held with waiting chip!
      b.host.send(CHAT, "I step down the quay.");
      const gen2Promise = b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });

      await b.until("next-message gate waiting", () => b.turns.nextMessage.pending(USER, CHAT)?.state === "waiting");
      const waitingChips = chipsOf(b.app.db, b.turns.store.user(USER), USER, CHAT, b.turns.nextMessage.pending(USER, CHAT));
      const nmChip = waitingChips.find((c) => c.kind === "next_message");
      expect(nmChip).toBeDefined();
      expect(nmChip!.label).toContain("Holding your message until the last turn is recorded. Still owed: ");
      expect(nmChip!.label).toContain("the keeper");
      expect(nmChip!.label).not.toContain("director");
      expect(nmChip!.actions.map((a) => a.label)).toEqual(["Go on"]);

      // Release ONLY keeper (leave off-stage table STILL running!) -> Turn 2 MUST open immediately!
      keeperHold.open();
      const gen2 = await gen2Promise;
      expect(gen2.error).toBeNull();
      await settledTurn(b, gen2.generationId!);

      // Off-stage table is STILL running (never paused or stopped)!
      expect((await b.turns.harness.jobs.get(USER, (offstageJob as { id: string }).id))?.state).toBe("running");

      // Turn 2's start includes `waited_on`!
      const turn2Req = b.model.requests.find((r) => reqText(r).includes("I step down the quay."));
      expect(reqText(turn2Req)).toContain("The player waited for the last turn's record before this message: nothing is owed by an earlier turn.");

      // Release off-stage table so cleanup ends cleanly.
      offstageHold.open();
      await b.until("off-stage job done", async () => (await b.turns.harness.jobs.get(USER, (offstageJob as { id: string }).id))?.state === "done");
    },
    { timeout: 20_000 },
  );

  test(
    "Record now begins owed pieces with company-jobs.md briefs on standing definitions, and Do this every time saves turn.onNextMessage",
    async () => {
      let authorStep = 0;
      const b = await bed({
        contextWindow: AUTHOR_WINDOW,
        global: `turn:\n  lead: ${STANDING_LEAD}\noffscreen:\n  on: false\n`,
        answers: routeAnswers((req) => {
          const text = reqText(req);
          if (text.includes("You are the standing Keeper.")) return words("Keeper recorded via Record now.");
          if (text.includes("You are the standing Clerk.")) return words("Clerk recorded via Record now.");
          authorStep += 1;
          if (authorStep === 1) {
            return call("world_apply", { operations: [{ op: "pass_time", minutes: 15, source: "prose" }] }, "wa-rn-clock");
          }
          return replying("Quiet water beneath the arches.");
        }),
      });
      await playsWorld(b, world());
      await installStandingCompany(b);

      // Play Turn 1 without Author waking keeper or clerk -> both remain owed on Turn 1's ledger.
      b.host.send(CHAT, "I look under the arches.");
      const gen1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
      expect(gen1.error).toBeNull();
      const turn1 = await settledTurn(b, gen1.generationId!);

      // Press Record now (`POST /api/v1/chats/:chat/settle`).
      const settleRes = await b.page<{ turn: string; run: string }>("POST", `/api/v1/chats/${CHAT}/settle`);
      expect(settleRes.status).toBe(200);
      expect(settleRes.body.turn).toBe(turn1.id);

      // Both keeper (`owed_story`) and clerk (`owed_engine`) owed jobs start and finish cleanly!
      await b.until("Record now owed jobs to finish", async () => {
        const list = await b.turns.harness.jobs.list({ user: USER, chat: CHAT });
        const keeperDone = list.jobs.some((j) => j.agent === "keeper" && j.owed === true && j.state === "done");
        const clerkDone = list.jobs.some((j) => j.agent === "clerk" && j.owed === true && j.state === "done");
        return keeperDone && clerkDone;
      });
      await b.turns.ledger.settled();

      const jobs = (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs;
      const keeperJob = jobs.find((j) => j.agent === "keeper" && j.owed === true)!;
      const clerkJob = jobs.find((j) => j.agent === "clerk" && j.owed === true)!;
      expect(keeperJob.brief).toContain("your lane owes its record: the story's and the cast's");
      expect(clerkJob.brief).toContain("your lane owes its record: the world's");

      const led = await b.turns.ledger.read(USER, CHAT, turn1.id);
      expect(led.owed.find((o) => o.item === "story")?.status).toBe("closed");
      expect(led.owed.find((o) => o.item === "engine")?.status).toBe("closed");

      // Answering with `remember: true` persists `turn.onNextMessage` at chat level.
      await b.turns.nextMessage.answer(USER, CHAT, "go on", true);
      const settingsAfter = await b.page<{ settings: { key: string; value: unknown }[] }>("GET", `/api/v1/settings?chat=${CHAT}`);
      expect(settingsAfter.body.settings.find((s) => s.key === "turn.onNextMessage")?.value).toBe("go on");
    },
    { timeout: 20_000 },
  );

  test(
    "an owed piece that fails records owed_failed while keeping what it already recorded and leaving unfinished items owed",
    async () => {
      let keeperCalls = 0;
      const b = await bed({
        contextWindow: AUTHOR_WINDOW,
        global: `turn:\n  lead: ${STANDING_LEAD}\noffscreen:\n  on: false\n`,
        answers: routeAnswers((req) => {
          const text = reqText(req);
          if (text.includes("You are the standing Keeper.")) {
            keeperCalls += 1;
            if (keeperCalls === 1) {
              return call("story_record", { operations: [{ op: "beat", text: "Beat kept before keeper failed." }] }, "sr-fail-1");
            }
            return { pieces: [], end: { error: "provider blew up" } };
          }
          return replying("A squall strikes the headland.");
        }),
      });
      await playsWorld(b, world());
      await installStandingCompany(b);

      b.host.send(CHAT, "I brace against the squall.");
      const gen1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
      expect(gen1.error).toBeNull();
      const turn1 = await settledTurn(b, gen1.generationId!);

      const session = b.turns.runs.ofTurn(USER, turn1.id)[0]!.session;
      const started = await b.turns.harness.jobs.owe({ user: USER, chat: CHAT, session, turn: turn1.id }, { agent: "keeper", brief: "Record turn 1.", for: "owed" });
      expect("id" in started).toBe(true);

      await b.until("keeper owed job to fail", async () => (await b.turns.harness.jobs.get(USER, (started as { id: string }).id))?.state === "failed");
      await b.turns.ledger.settled();

      // 1. Unfinished items stay open on Turn 1's ledger.
      const led = await b.turns.ledger.read(USER, CHAT, turn1.id);
      expect(led.owed.find((o) => o.item === "story")?.status).toBe("open");

      const change = b.turns.store.user(USER).changes(turn1.id).find((c) => c.op === "story.write")!;
      const evidence = b.turns.ledger.begunSummaryFor(USER, turn1.id, "keeper");
      expect(evidence).toContain(`"change":${change.id}`);
      expect(evidence).toContain(`"item":"${(change.value as JsonObject).item}"`);
      expect(evidence).not.toContain("Beat kept before keeper failed.");
      expect(b.turns.ledger.begunSummaryFor(USER, turn1.id, "clerk")).toBeNull();

      // 2. `owed_failed` notice recorded in `turn_told`.
      const told = b.app.db.query<{ body: string }, [string, string]>("SELECT body FROM turn_told WHERE user = ? AND turn = ? AND kind = 'owed_failed'").all(USER, turn1.id);
      expect(told.length).toBeGreaterThan(0);
      expect(told[0]!.body).toContain("What it had recorded stands, and the rest stays owed.");

      // 3. Turn 2 sees BOTH the beat kept before failure AND the `owed_failed` notice in `turn:start`!
      b.host.send(CHAT, "I check the lighthouse door.");
      const gen2 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
      expect(gen2.error).toBeNull();
      const turn2 = await settledTurn(b, gen2.generationId!);

      const u = b.turns.store.user(USER);
      const storyAtT2 = StoryRecord.read(b.turns.store, USER, storyAt(u, CHAT, turn2.id));
      expect(storyAtT2.of("beat").some((bt) => bt.fields.text === "Beat kept before keeper failed.")).toBe(true);

      const turn2Req = b.model.requests.find((r) => reqText(r).includes("I check the lighthouse door."));
      expect(reqText(turn2Req)).toContain("keeper's work on turn");
      expect(reqText(turn2Req)).toContain("What it had recorded stands, and the rest stays owed.");
    },
    { timeout: 20_000 },
  );

  test(
    "shipped standing author calling say({ to: '@keeper', for: 'owed', wait: false }) while @keeper is idle runs @keeper's owed piece cleanly",
    async () => {
      let authorStep = 0;
      let keeperStep = 0;
      const b = await bed({
        contextWindow: AUTHOR_WINDOW,
        allRules: true,
        global: "offscreen:\n  on: false\n",
        answers: routeAnswers((req) => {
          const text = reqText(req);
          if (text.includes("You are the keeper:")) {
            keeperStep += 1;
            if (keeperStep === 1) {
              return call("story_record", { operations: [{ op: "beat", text: "Wren lit the harbor lamp." }] }, "sr-shipped-owed-1");
            }
            return words("Recorded Turn 1 story and cast.");
          }
          authorStep += 1;
          if (authorStep === 1) {
            return {
              pieces: [
                { text: "<intent>Play the harbor beat and close with owed work.</intent>" },
                { text: "<reply>Wren lifts the match to the harbor lamp and watches the glass catch.</reply>" },
                { call: "say", args: { to: "@keeper", text: "Record the harbor lamp beat.", for: "owed", wait: false }, id: "say-owed-keeper" },
              ],
            };
          }
          return words("Closed.");
        }),
      });
      await playsWorld(b, world());

      b.host.send(CHAT, "I wait while Wren lights the lamp.");
      const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
      expect(gen.error).toBeNull();
      expect(gen.reply?.content).toContain("Wren lifts the match to the harbor lamp");
      const turn1 = await settledTurn(b, gen.generationId!);

      await b.until("shipped keeper owed job to finish and land in store", async () => {
        const list = await b.turns.harness.jobs.list({ user: USER, chat: CHAT });
        const job = list.jobs.find((j) => j.agent === "keeper" && j.owed === true && j.state === "done");
        if (job === undefined) return false;
        const row = b.app.db.query<{ ended: number | null }, [string, string]>("SELECT ended FROM job WHERE user = ? AND id = ?").get(USER, job.id);
        return row !== null && row.ended !== null;
      });
      await b.turns.ledger.settled();

      expect(keeperStep).toBeGreaterThanOrEqual(2);
      const u = b.turns.store.user(USER);
      const nextStory = new StoryRecord(storyAt(u, CHAT, null), storySliceOf(u.afterHead(CHAT).state.state));
      expect(nextStory.of("beat").some((bt) => bt.fields.text === "Wren lit the harbor lamp.")).toBe(true);
      const led = await b.turns.ledger.read(USER, CHAT, turn1.id);
      expect(led.owed.find((o) => o.item === "story")?.status).toBe("closed");
      expect(led.owed.find((o) => o.item === "cast")?.status).toBe("closed");
    },
    { timeout: 20_000 },
  );

  test.each(["swipe", "uncited", "cited"] as const)("a failed Clerk catch-up keeps payment evidence separate from what each reply owes (%s)", async (scenario) => {
    const toll = { op: "pay", who: "wren", to: "bram", amount: 3, for: "toll", source: { from: "player" } } satisfies JsonObject;
    let source: JsonObject = toll.source;
    let authorCalls = 0;
    let clerkCalls = 0;
    let reconciling: "failed" | "done" | undefined;
    let resumed = "";
    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      global: `turn:\n  lead: ${STANDING_LEAD}\noffscreen:\n  on: false\n`,
      answers: routeAnswers((req) => {
        const text = reqText(req);
        if (reconciling) {
          clerkCalls++;
          if (clerkCalls === 1) return call("world_apply", { operations: [{ ...toll, source }] }, "clerk-toll");
          resumed = text.replaceAll('\\"', '"');
          if (reconciling === "failed") return { pieces: [], end: { error: "402: Insufficient Balance" } };
          return words("Checked the posting.");
        }
        authorCalls++;
        if (authorCalls === 1 || (scenario !== "swipe" && authorCalls === 3)) {
          return call("world_apply", { operations: [{ op: "pass_time", minutes: 5, source: "prose" }] }, `time-${authorCalls}`);
        }
        if (scenario === "swipe") return replying(authorCalls === 2 ? "Wren pays Bram the toll." : "Bram opens the gate.");
        if (authorCalls === 5) return call("world_apply", { operations: [toll] }, "third-toll");
        if (authorCalls === 6) return replying("Wren pays the third toll.");
        return replying(authorCalls === 2 ? "Wren still owes Bram the first toll." : "Wren pays Bram for the second crossing only.");
      }),
    });
    await playsWorld(b, world());
    await installStandingCompany(b);
    const play = async (message: string) => {
      b.host.send(CHAT, message);
      const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
      expect(gen.error).toBeNull();
      return settledTurn(b, gen.generationId!);
    };
    const first = await play(scenario === "swipe" ? "I pay." : "I owe a toll.");
    const later = await play(scenario === "swipe" ? "I wait." : "I pay for the second crossing.");
    if (scenario === "cited") source = { from: "prose", message: later.message! };
    const owed = () => b.turns.ledger.owedTurnsForLane(USER, CHAT, "clerk").map((o) => o.turn);
    const listed = [first.id, later.id];
    expect(owed()).toEqual(scenario === "swipe" ? [first.id] : listed);
    const scope = { user: USER, chat: CHAT, session: sessionOf(b, later.id), turn: later.id };
    const clerk = async (state: "failed" | "done") => {
      reconciling = state;
      const started = await b.turns.harness.jobs.owe(scope, { agent: "clerk", brief: "Reconcile the toll.", for: "owed" });
      if (!("id" in started)) throw new Error(JSON.stringify(started));
      const ended = await b.until(state, async () => {
        const job = await b.turns.harness.jobs.get(USER, started.id);
        return job?.ended === undefined ? null : job;
      });
      expect(ended.state).toBe(state);
      await b.turns.ledger.settled();
      return started.id;
    };
    const job = await clerk("failed");
    const u = b.turns.store.user(USER);
    const changes = u.changes(later.id).filter((c) => c.job === job);
    const post = changes.find((c) => c.op === "post")!;
    const journal = changes.find((c) => c.op === "economy.txn")!;
    if (!post.value || typeof post.value !== "object" || Array.isArray(post.value)) throw new Error("Missing posting");
    const { group, lines } = post.value;
    expect(group).toBeString();
    expect(journal.value).toMatchObject({ group });
    expect(owed()).toEqual(listed);
    const summaries = listed.map((id) => b.turns.ledger.begunSummaryFor(USER, id, "clerk"));
    const evidence = summaries.at(-1)!;
    const entries = evidence.split("; ").map((s) => JSON.parse(s));
    const paid = [
      { change: post.id, op: "post", group, lines: [{ account: "acct_wren", amount: -300 }, { account: "economy.external:bram", amount: 300 }] },
      { change: journal.id, op: "economy.txn", group, payer: "wren", counterparty: "bram" },
    ];
    if (scenario === "cited") {
      expect(summaries[0]).not.toContain(`"change":${post.id}`);
      expect(summaries[0]).not.toContain(`"change":${journal.id}`);
      expect(entries.filter((e) => e.reply)).toMatchObject(paid.map((e) => ({
        ...e, job, writerTurn: later.id, reply: later.id, message: later.message,
      })));
    } else {
      expect(entries).toMatchObject([{ job, writerTurn: later.id, listedTurns: listed }]);
      expect(entries[0].unallocated.filter((e: JsonObject) => e.group === group)).toMatchObject(paid);
      expect(summaries[0]).toBe(evidence);
    }
    expect(b.turns.ledger.begunSummaryFor(USER, first.id, "keeper")).toBeNull();
    const [staged, account] = await b.turns.given(scope, { id: "preview", definition: "clerk", key: "clerk" }, ["turn:staged", "turn:owed(engine)"], { task: "", preview: true });
    expect(staged?.text).not.toContain("acct_wren");
    const rendered = account?.text ?? "";
    expect(rendered.split(evidence)).toHaveLength(scenario === "cited" ? 2 : 3);
    if (scenario !== "swipe") {
      const second = rendered.indexOf("Wren pays Bram for the second crossing only.");
      expect(second).toBeGreaterThan(0);
      expect(rendered.slice(second)).toContain(evidence);
      expect(rendered.slice(0, second).includes(`"change":${post.id}`)).toBe(scenario === "uncited");
    }
    // No second posting on the retry. An unresolved job leaves both items open.
    await clerk(scenario === "swipe" ? "done" : "failed");
    expect(resumed).toContain(evidence);
    expect(u.changes(later.id).filter((c) => c.op === "post").map((c) => c.id)).toEqual([post.id]);
    expect(u.afterHead(CHAT).state.state.world.accounts.acct_wren).toBe(900);
    reconciling = undefined;
    if (scenario !== "swipe") {
      expect(owed()).toEqual(listed);
      const third = await play("Pay an identical toll for the third crossing.");
      expect(owed()).toEqual([...listed, third.id]);
      expect(listed.map((id) => b.turns.ledger.begunSummaryFor(USER, id, "clerk"))).toEqual(summaries);
      expect(b.turns.ledger.begunSummaryFor(USER, third.id, "clerk")).toBeNull();
      const another = u.changes(third.id).filter((c) => c.op === "post");
      expect(another).toHaveLength(1);
      expect(another[0]!.id).not.toBe(post.id);
      expect(another[0]!.value).toMatchObject({ lines, memo: "toll" });
      expect(u.afterHead(CHAT).state.state.world.accounts.acct_wren).toBe(600);
      return;
    }
    expect((await b.turns.ledger.read(USER, CHAT, first.id)).owed.find((o) => o.item === "engine")?.status).toBe("closed");
    const swipe = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET, type: "swipe", message: later.message! });
    expect(swipe.error).toBeNull();
    await settledTurn(b, swipe.generationId!);
    expect((await b.turns.ledger.read(USER, CHAT, first.id)).owed.find((o) => o.item === "engine")?.status).toBe("open");
    expect(b.turns.ledger.begunSummaryFor(USER, first.id, "clerk")).toBeNull();
  }, 20_000);

  test("a stopped Clerk leaves an unpaid journal and an unmatched bare posting distinct", async () => {
    const b = await bed({ answers: [] });
    await playsWorld(b, world());
    const u = b.turns.store.user(USER);
    const agent = { id: "clerk", definition: "clerk", key: "clerk", job: "crossings" };
    const { turn, changes } = await b.app.writes.run(() => {
      const turn = u.beginTurn({ chat: CHAT, kind: "new" });
      const { changes } = u.record({ kind: "turn", turn: turn.id }, [
        {
          by: "clerk", job: agent.job, lane: "engine", op: "economy.txn", cite: { message: "first" },
          value: { type: "economy.txn", group: "due", data: { kind: "payment", payer: "wren", counterparty: "bram", memo: "toll", lines: [], unpaid: 300 } },
        },
        {
          by: "clerk", job: agent.job, lane: "engine", op: "post", cite: { message: "unknown" },
          value: { type: "post", group: "other", memo: "toll", lines: [{ account: "acct_wren", amount: -300 }, { account: "economy.external:bram", amount: 300 }] },
        },
      ]);
      u.tieTurn(turn.id, { message: "first", hash: "h", date: 1000, status: "done" });
      return { turn, changes };
    });
    const scope = { user: USER, chat: CHAT, session: "session", turn: turn.id };
    const ledger = b.turns.ledger;
    await ledger.onReleased(scope, { length: 10, form: "tags", by: { id: "author", definition: "author", key: "author" } }, 1050);
    const trace = { run: "catch-up", agent, scope };
    ledger.record({ ...trace, seq: 1, at: 1100, event: { kind: "agent_started", definition: "clerk", connection: "c", model: "m", session: "s", given: [], for: "owed" } });
    await ledger.settled();
    await ledger.recordOwedStart(USER, { run: trace.run, agent: agent.id, turns: [turn.id] });
    ledger.record({ ...trace, seq: 2, at: 1200, event: { kind: "agent_ended", status: "stopped", usage: { calls: 1, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 } } });
    await ledger.settled();
    const summary = ledger.begunSummaryFor(USER, turn.id, "clerk")!;
    expect(summary.split("; ").map((s) => JSON.parse(s))).toMatchObject([
      { reply: turn.id, message: "first", change: changes[0]!.id, op: "economy.txn", group: "due", unpaid: 300 },
      { job: agent.job, unallocated: [{ change: changes[1]!.id, message: "unknown", op: "post", group: "other", lines: [{ amount: -300 }, { amount: 300 }] }] },
    ]);
  });

  test("turn:staged keeps a posting without a journal annotation and excludes a later one by release ordinal", async () => {
    const b = await bed({ answers: [] });
    await playsWorld(b, world());
    const u = b.turns.store.user(USER);
    const post = (amount: number) => ({
      lane: "engine" as const, op: "post", by: "gm",
      value: { type: "post", memo: "toll", lines: [{ account: "acct_wren", amount: -amount }, { account: "economy.external:bram", amount }] },
    });
    const { turn, early, late } = await b.app.writes.run(() => {
      const turn = u.beginTurn({ chat: CHAT, kind: "new" });
      const target = { kind: "turn" as const, turn: turn.id };
      const early = u.record(target, [post(300)]).changes[0]!;
      b.turns.ledger.captureReleaseWatermark(USER, turn.id, early.created);
      const late = u.record(target, [post(200)]).changes[0]!;
      u.tieTurn(turn.id, { message: "m-toll", hash: "toll", date: 1000, status: "done" });
      return { turn, early, late };
    });
    const [staged] = await b.turns.given(
      { user: USER, chat: CHAT, session: "sess-toll", turn: turn.id },
      { id: "preview", definition: "clerk", key: "clerk" },
      ["turn:staged"], { task: "", preview: true },
    );
    expect(staged?.text).toContain(`"change":${early.id}`);
    expect(staged?.text).toContain('"amount":-300');
    expect(staged?.text).toContain('"account":"economy.external:bram"');
    expect(staged?.text).not.toContain(`"change":${late.id}`);
    expect(staged?.text).not.toContain('"amount":-200');
  });

  test("turn:staged computes per-move clock deltas relative to each preceding move rather than turn start", async () => {
    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      global: "offscreen:\n  on: false\n",
      answers: [replying("Two hours pass on the pier.")],
    });
    await playsWorld(b, world());
    const u = b.turns.store.user(USER);
    const turn = await b.app.writes.run(() => {
      const t = u.beginTurn({ chat: CHAT, kind: "new" });
      u.record({ kind: "turn", turn: t.id }, [
        { lane: "engine", op: "clock", value: { type: "clock", minutes: 30 }, by: "gm" },
        { lane: "engine", op: "clock", value: { type: "clock", minutes: 45 }, by: "gm" },
      ]);
      u.tieTurn(t.id, { message: "m-staged-delta", hash: "h-sd", date: 1000, status: "done" });
      return t;
    });
    const [stagedView] = await b.turns.given(
      { user: USER, chat: CHAT, session: "sess-delta", turn: turn.id },
      { id: "clerk-preview", definition: "clerk", key: "clerk" },
      ["turn:staged"],
      { task: "", preview: true },
    );
    const txt = stagedView?.text ?? "";
    expect(txt).toContain("8:00 AM to Sat 1 Mar 2031, 8:30 AM");
    expect(txt).toContain("8:30 AM to Sat 1 Mar 2031, 9:15 AM");
    expect(txt).not.toContain("8:00 AM to Sat 1 Mar 2031, 9:15 AM");
  });
});
