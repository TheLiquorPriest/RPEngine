// RPE 4.75 (RPEngine#22): `play_carry` swipe keeping pre-reply outcomes (§9.1 walk), life off stage
// as the director's (`offscreen.atOnce`, `jobBound`, `offscreen:due`, path-leave stop), list given
// as text (`4.114`, including `dream`), and the fact `raised.waiting` (`guidance/.rules/raised.md`).
// Every name, place and word here is invented.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Answer, RecordedRequest, Reply } from "rp-harness/testing/rig";
import type { JsonObject } from "rp-harness/contract";
import { CastRecord, findCharacter } from "../../src/cast";
import { castAt } from "../../src/cast/path";
import { perceivedTurn } from "../../src/cast/perceive";
import { COMPANY_SETTING_DEFS } from "../../src/company/settings";
import { OFFSCREEN_VIEW, offscreenView } from "../../src/company/offscreen";
import { loadGuidance } from "../../src/app/guidance";
import { allPromises } from "../../src/places/fold";
import { wholeFilesKvKey } from "../../src/shared/state-view";
import { detectWholeFiles, wholeFileSignature } from "../../src/turn/whole-files";
import { generationStart, seenOf } from "../../src/turn/start";
import { inventedWorld } from "../store/fixtures";
import { AUTHOR_WINDOW, CHAT, CONNECTION, openTurnBed, playsWorld, PRESET, replying, settledTurn, type TurnBed, USER } from "./bed";

const beds: TurnBed[] = [];
afterEach(async () => {
  for (const b of beds.splice(0)) await b.close();
});

const LEAD = "storyteller";
const NARRATOR = "test-narrator";

const OFF_NOISY_RULES = [
  "rules/unsourced",
  "rules/turn-unrecorded",
  "rules/perceptions-owed",
  "rules/perceptions-missing",
  "rules/memory-owed",
  "rules/memory-late",
  "rules/memory-scene-end",
  "rules/without-intent",
  "rules/last-without-intent",
  "rules/engine-quiet",
  "rules/owed-untold",
] as const;

const hasFact = (state: { facts: Record<string, readonly { key: string }[]> }, key: string): boolean =>
  Object.values(state.facts).flat().some((f) => f.key === key);

function calls(...made: [string, JsonObject][]): Reply {
  return { pieces: made.map(([call, args]) => ({ call, args })) };
}

function replyOf(text: string, intent = "One exchange."): Reply {
  return { pieces: [{ text: `<intent>${intent}</intent>` }, { text: `<reply>${text}</reply>` }] };
}

function many(fn: Answer, n = 60): Answer[] {
  return Array.from({ length: n }, () => fn);
}

function toolResultsOf(request: RecordedRequest | undefined): { tool: string; error: boolean; text: string }[] {
  const messages = request?.messages ?? [];
  const from = messages.findLastIndex((m) => m.role === "assistant");
  return messages.slice(from + 1).flatMap((m) =>
    m.role === "toolResult"
      ? [{ tool: m.toolName, error: m.isError, text: m.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n") }]
      : [],
  );
}

async function writeFolderDef(base: string, name: string, files: Record<string, string>): Promise<void> {
  const dir = join(base, ".agents", name);
  await mkdir(dir, { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    await writeFile(join(dir, file), text, "utf8");
  }
}

async function installTestCompany(b: TurnBed): Promise<void> {
  const base = b.app.paths.files;
  await writeFolderDef(base, LEAD, {
    "agent.yml": `description: "Test Author."\ntier: "lead"\nlane: "author"\nstanding: false\nenabled: true\nwriter: "${NARRATOR}"\n`,
    "config.yml": 'effort: "low"\n',
    "context.yml": 'reads:\n  "*": "off"\ngiven:\n  "*": "off"\n',
    "tools.yml": [
      "tools:",
      '  window: "held"',
      '  window_write: "held"',
      '  say: "held"',
      '  listen: "held"',
      '  delegate: "held"',
      '  job_start: "held"',
      '  tool_search: "held"',
      '  tool_use: "held"',
      '  write_reply: "held"',
      '  reply_edit: "held"',
      '  reply_release: "held"',
      '  world_apply: "held"',
      '  world_query: "held"',
      '  roll: "held"',
      '  promises: "held"',
      '  cast_update: "held"',
      '  perceive: "held"',
      '  play_carry: "held"',
    ].join("\n"),
    "permissions.yml": [
      "speak:",
      '  "*": "yes"',
      "start:",
      '  "*": "yes"',
      "windows:",
      '  outline: "write"',
      '  reply: "write"',
      '  "*": "write"',
      "reply:",
      '  mend: "yes"',
      '  release: "yes"',
      "records:",
      '  world: "yes"',
      '  story: "yes"',
      '  cast: "yes"',
    ].join("\n"),
    "system-prompt.md": "You lead the turn in test mode.\n",
  });
  await writeFolderDef(base, NARRATOR, {
    "agent.yml": 'description: "Test narrator."\ntier: "writer"\nlane: "author"\nstanding: false\nenabled: true\n',
    "config.yml": 'effort: "low"\n',
    "context.yml": 'reads:\n  "*": "off"\ngiven:\n  "*": "off"\n  "reply:part": "on"\n',
    "tools.yml": 'tools:\n  window: "held"\n',
    "permissions.yml": 'windows:\n  reply: "write"\n  "*": "read"\n',
    "system-prompt.md": "You narrate the reply part.\n",
  });
  await writeFolderDef(base, "clerk", {
    "agent.yml": 'description: "Test Clerk."\ntier: "head"\nlane: "world"\nstanding: true\nenabled: true\n',
    "config.yml": 'effort: "low"\n',
    "context.yml": 'reads:\n  "*": "off"\ngiven:\n  "*": "off"\n',
    "tools.yml": 'tools:\n  world_apply: "held"\n  world_query: "held"\n  promises: "held"\n',
    "permissions.yml": 'records:\n  world: "yes"\n',
    "system-prompt.md": "You deliver promises and record world changes.\n",
  });
  await mkdir(join(base, ".agents"), { recursive: true });
  await writeFile(
    join(base, ".agents", "character.md"),
    [
      "---",
      'description: "Test standing character."',
      "tier: cast",
      "lane: cast",
      "standing: true",
      "tools: [window, window_write, say, remember, dream]",
      "given: []",
      "---",
      "You play a test character session.",
    ].join("\n") + "\n",
    "utf8",
  );
  await writeFile(
    join(base, ".agents", "director.md"),
    [
      "---",
      'description: "Test off-stage table referee (director)."',
      "tier: head",
      "lane: roleplay",
      "tools: [say, job_start, world_apply, window, window_write]",
      "given: []",
      "---",
      "You direct tables on and off stage.",
    ].join("\n") + "\n",
    "utf8",
  );
  // Accept global whole-file overrides so 4.62's first-message whole-file gate does not pause tests.
  const defs = await b.turns.harness.definitions.list({ user: USER, chat: CHAT, session: "s-gate" });
  const items = detectWholeFiles(defs);
  if (items.length > 0) {
    await b.app.writes.run((db) => {
      db.run("INSERT OR REPLACE INTO kv (user, key, value) VALUES (?, ?, ?)", [
        USER,
        wholeFilesKvKey("accepted", CHAT),
        JSON.stringify({ signature: wholeFileSignature(items), choice: "play_as_is", at: Date.now() }),
      ]);
    }, "accept test whole-file overrides");
  }
}

describe("4.75 (a)-(b): play_carry §9.1 swipe walk and guard cases", () => {
  test("§9.1 full walk: swipe + play_carry carries pre-reply staged writes/draws/perceptions/windows/standing pieces, re-owes post-reply delivered Promises, excludes attempt 1 telling, and leaves attempt 1 intact", async () => {
    let bramKey = "";
    let attempt1Id = "";
    const narratorPrompts: RecordedRequest[] = [];
    const bramPrompts: RecordedRequest[] = [];
    let clerkCalls = 0;
    let clerkWorldApplyResult = "";
    let attempt2PlayCarryResult = "";
    let attempt2SecondCarryResult = "";

    const queue: ((req: RecordedRequest) => Reply)[] = [];
    const answerFn: Answer = (req) => {
      const sys = (req as { systemPrompt?: string }).systemPrompt ?? JSON.stringify(req);
      if (sys.includes("You play a test character session.")) {
        bramPrompts.push(req);
        if (bramPrompts.length === 1) {
          // Attempt 1 pre-reply table play by Bram.
          return { pieces: [{ text: "Bram steadies the lantern: 'The oarlock snapped right off the pin.'" }] };
        }
        if (bramPrompts.length === 2) {
          // Attempt 1 post-reply take-in stretch by Bram (MUST NOT leak onto attempt 2!).
          return { pieces: [{ text: "Bram takes in the foggy pier telling." }] };
        }
        // Attempt 2 follow-up after play_carry: Bram remembers pre-reply table play and NOT attempt 1 post-reply telling!
        return { pieces: [{ text: "Bram nods again by the lantern." }] };
      }
      if (sys.includes("You narrate the reply part.")) {
        narratorPrompts.push(req);
        if (narratorPrompts.length === 1) {
          return { pieces: [{ text: "Attempt one telling: the fog swallowed the pier whole." }] };
        }
        return { pieces: [{ text: "Attempt two telling: clear morning light hit the harbour stones." }] };
      }
      if (sys.includes("You deliver promises and record world changes.")) {
        clerkCalls++;
        if (clerkCalls === 1) {
          // Post-reply Clerk on attempt 1: delivers The Boat Shed and writes a post-reply fact.
          return calls([
            "world_apply",
            {
              operations: [
                {
                  op: "deliver",
                  name: "The Boat Shed",
                  in: "thornbury",
                  size: [8, 6],
                  ways: [{ to: "thornbury", minutes: 1 }],
                  features: [{ name: "workbench", square: [2, 2] }],
                  source: { from: "prose" },
                },
                {
                  op: "fact",
                  about: "thornbury",
                  key: "post_reply_clerk_note",
                  value: "Recorded only from attempt one's fog telling.",
                  source: { from: "prose" },
                },
              ],
            },
          ]);
        }
        if (clerkCalls === 2) {
          clerkWorldApplyResult = toolResultsOf(req).find((r) => r.tool === "world_apply")?.text ?? "";
        }
        return { pieces: [{ text: "Clerk delivered The Boat Shed and recorded the post-reply note." }] };
      }
      const next = queue.shift();
      if (next !== undefined) return next(req);
      return { pieces: [{ text: "Done." }] };
    };

    const b = await openTurnBed({
      contextWindow: AUTHOR_WINDOW,
      global: `turn:\n  lead: ${LEAD}\n`,
      off: OFF_NOISY_RULES,
      answers: many(answerFn, 80),
    });
    beds.push(b);
    await installTestCompany(b);
    await playsWorld(b, inventedWorld());

    // Cast Bram as principal before Turn 1 so Bram has a standing session `character:<id>`.
    const setupTurn = await b.app.writes.run(() => b.turns.store.user(USER).beginTurn({ chat: CHAT, kind: "new" }), "setup cast");
    const castTool = (await b.turns.env.tools.all({ user: USER, chat: CHAT, session: "s-setup", turn: setupTurn.id })).find((t) => t.name === "cast_update")!;
    await castTool.run(
      { operations: [{ op: "cast", who: "Bram", as: "principal", person: "bram", line: "Harbourman." }] },
      { scope: { user: USER, chat: CHAT, session: "s-setup", turn: setupTurn.id }, agent: { id: "a-setup", definition: LEAD }, run: "r-setup", callId: "c-setup", signal: new AbortController().signal, onUpdate: () => undefined },
    );
    await b.app.writes.run(() => b.turns.store.user(USER).tieTurn(setupTurn.id, { message: "m-setup", hash: "h-setup" }), "tie setup");
    const bramChar = findCharacter(b.turns.store.db, USER, [CHAT], "Bram")!;
    bramKey = `character:${bramChar.id}`;

    // Script Attempt 1 Author steps:
    // Step 1: make outline, sandbox, told, play/harbour (+ nested play/harbour/aside-1), and stage pre-reply world + roll + promise.
    queue.push(() =>
      calls(
        ["window", { make: { name: "outline", life: "turn", parts: [{ name: "beat-1", text: "campfire: play/harbour\nBram checks the snapped oarlock." }] } }],
        ["window", { make: { name: "sandbox", life: "turn", parts: [{ name: "beat-1", text: "09:00 — crisp salt breeze." }] } }],
        ["window", { make: { name: "told", life: "turn", parts: [{ name: "beat-2", text: "Odile waited by the customs gate." }] } }],
        ["window", { make: { name: "play/harbour", life: "turn", members: [{ who: `@${bramKey}`, as: "writer" }], parts: [{ name: "open", text: "Table open at the harbour." }] } }],
        ["window", { make: { name: "play/harbour/aside-1", life: "turn", members: [{ who: `@${bramKey}`, as: "writer" }], parts: [{ name: "note", text: "Quiet aside about the cracked oarlock pin." }] } }],
        [
          "world_apply",
          {
            operations: [
              { op: "pass_time", minutes: 30, source: { from: "author" } },
              {
                op: "promise",
                name: "The Boat Shed",
                kind: "place",
                in: "thornbury",
                for: "beat-1",
                settled: "tarred pine roof",
                source: { from: "author" },
              },
            ],
          },
        ],
        ["roll", { who: "bram", for: "checking the oarlock pin", dice: "1d20" }],
      ),
    );
    // Step 2: wake Bram at the table + record table perception + write reply via narrator.
    queue.push(() =>
      calls(
        ["say", { to: `@${bramKey}`, text: "At play/harbour: you inspect the boat's oarlock at the pier. What do you do?", wait: true }],
        ["perceive", { table: "play/harbour" }],
        ["write_reply", { part: "part-1", beats: ["beat-1"], brief: "Tell beat-1 from the harbour table." }],
      ),
    );
    // Step 3: release Attempt 1 reply!
    queue.push(() => calls(["reply_release", {}]));
    // Step 4 (Author post-reply close on Attempt 1): trigger post-reply Clerk delivery + post-reply Bram take-in + post-reply outline write (none of which should carry!).
    queue.push(() =>
      calls(
        ["say", { to: "@clerk", text: "Deliver The Boat Shed from attempt 1 telling.", wait: true }],
        ["say", { to: `@${bramKey}`, text: "Post-reply attempt 1 telling: the fog swallowed the pier whole.", wait: true }],
        ["window_write", { window: "outline", part: "post-reply-note", text: "Added AFTER attempt 1 release — must NOT carry." }],
      ),
    );
    // Step 5: Author finishes Attempt 1 close.
    queue.push(() => ({ pieces: [{ text: "Attempt 1 closed." }] }));

    // Run Attempt 1!
    b.host.send(CHAT, "Bram checks the boat at the harbour.");
    const gen1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen1.error).toBeNull();
    const turn1 = await settledTurn(b, gen1.generationId!);
    attempt1Id = turn1.id;
    await b.turns.ledger.settled();

    // Verify Attempt 1 post-reply work actually landed on Attempt 1 before swiping!
    const u = b.turns.store.user(USER);
    const state1Full = u.stateAt(turn1.id).state;
    const turn1ClockAfterPreReply = state1Full.world.clock;
    expect(turn1ClockAfterPreReply).toBeGreaterThan(u.startOf(turn1.id).state.world.clock);
    expect({ clerkCalls, clerkWorldApplyResult, hasFact: hasFact(state1Full, "post_reply_clerk_note") }).toMatchObject({ clerkCalls: 2, hasFact: true });
    expect(allPromises(state1Full).some((p) => p.name === "The Boat Shed")).toBe(false);
    expect(bramPrompts.length).toBe(2); // 1 pre-reply table play + 1 post-reply take-in

    // Capture Attempt 1's exact pre-reply roll value from its changes.
    const turn1RollChange = u.changes(turn1.id).find((c) => JSON.stringify(c.value).includes("checking the oarlock pin"));
    expect(turn1RollChange).toBeDefined();

    // Script Attempt 2 (swipe!) Author steps:
    // Step 1: call `play_carry`!
    queue.push(() => calls(["play_carry", {}]));
    // Step 2: capture first `play_carry` answer, call `play_carry` a second time (must emit `play_carried_already`), wake Bram on Attempt 2, and write Attempt 2 reply via narrator!
    queue.push((req) => {
      const res = toolResultsOf(req).find((r) => r.tool === "play_carry");
      attempt2PlayCarryResult = res?.text ?? "";
      return calls(
        ["play_carry", {}],
        ["say", { to: `@${bramKey}`, text: "Before we tell it again, confirm your hold on the oarlock.", wait: true }],
        ["write_reply", { part: "part-1", beats: ["beat-1"], brief: "Tell beat-1 again under clear morning light." }],
      );
    });
    // Step 3: capture second `play_carry` answer and release Attempt 2 reply!
    queue.push((req) => {
      const res = toolResultsOf(req).find((r) => r.tool === "play_carry");
      attempt2SecondCarryResult = res?.text ?? "";
      return calls(["reply_release", {}]);
    });
    // Step 4: Attempt 2 close.
    queue.push(() => ({ pieces: [{ text: "Attempt 2 closed." }] }));

    // Trigger swipe!
    const gen2 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET, type: "swipe" });
    expect(gen2.error).toBeNull();
    const turn2 = await settledTurn(b, gen2.generationId!);
    await b.turns.ledger.settled();

    // --- Assertions on `play_carry` answers ---
    expect(attempt2PlayCarryResult).toContain("What the attempt this one replaces played is carried onto this attempt:");
    expect(attempt2PlayCarryResult).toContain("1 table with what reached each person");
    expect(attempt2PlayCarryResult).toContain("Bram");
    expect(attempt2PlayCarryResult).toContain("Delivered from the earlier telling, and owed again: The Boat Shed.");
    expect(attempt2SecondCarryResult).toBe("Nothing more was carried: the earlier attempt's play is already on this attempt.");

    // --- Assertions on Attempt 2 staged state ---
    const state2 = u.stateAt(turn2.id).state;
    // Same pre-reply clock move!
    expect(state2.world.clock).toBe(turn1ClockAfterPreReply);
    // Exact same roll draw carried!
    const turn2RollChange = u.changes(turn2.id).find((c) => JSON.stringify(c.value).includes("checking the oarlock pin"));
    expect(turn2RollChange?.value).toEqual(turn1RollChange!.value);
    // Post-reply Clerk fact from Attempt 1 is NOT on Attempt 2!
    expect(hasFact(state2, "post_reply_clerk_note")).toBe(false);
    // Promise delivered after Attempt 1's reply is OWED AGAIN on Attempt 2 with ONLY pre-reply settled!
    const live2 = allPromises(state2);
    const shed2 = live2.find((p) => p.name === "The Boat Shed");
    expect(shed2).toBeDefined();
    expect(shed2!.settled).toEqual(["tarred pine roof"]);
    // Pre-reply table perception (from `perceive({ table: "play/harbour" })`) was carried and belongs to Attempt 2's turn tag!
    const cast2 = CastRecord.read(b.turns.store, USER, castAt(u, CHAT, turn2.id));
    const bramPerceptions2 = [...cast2.items.values()].filter((i) => i.part === "perception" && i.character === bramChar.id && !i.dropped);
    expect(
      bramPerceptions2.some(
        (p) =>
          typeof p.fields.content === "string" &&
          p.fields.content.includes("Table open at the harbour.") &&
          perceivedTurn(p) === turn2.id,
      ),
    ).toBe(true);

    // --- Assertions on Attempt 2 carried windows (and ZERO lines of Attempt 1 reply) ---
    const turn2Session = b.turns.runs.ofTurn(USER, turn2.id).at(-1)!.session;
    const scope2 = { user: USER, chat: CHAT, session: turn2Session, turn: turn2.id };
    const outline2 = await b.turns.harness.windows.read(scope2, "outline");
    expect(outline2?.parts.map((p) => p.name)).toContain("beat-1");
    // Post-reply outline note from Attempt 1 was NOT carried!
    expect(outline2?.parts.map((p) => p.name)).not.toContain("post-reply-note");
    const table2 = await b.turns.harness.windows.read(scope2, "play/harbour");
    expect(table2?.parts.some((p) => p.name === "open")).toBe(true);
    const aside2 = await b.turns.harness.windows.read(scope2, "play/harbour/aside-1");
    expect(aside2?.parts.some((p) => p.name === "note")).toBe(true);
    const sandbox2 = await b.turns.harness.windows.read(scope2, "sandbox");
    expect(sandbox2?.parts.some((p) => p.name === "beat-1")).toBe(true);
    const told2 = await b.turns.harness.windows.read(scope2, "told");
    expect(told2?.parts.some((p) => p.name === "beat-2")).toBe(true);

    // Narrator on Attempt 2 saw the same outline, table, sandbox, told — and ZERO lines of Attempt 1's telling!
    expect(narratorPrompts.length).toBe(2);
    const narrator2Text = JSON.stringify(narratorPrompts[1]!.messages);
    expect(narrator2Text).toContain("Bram checks the snapped oarlock.");
    expect(narrator2Text).toContain("play/harbour");
    expect(narrator2Text).toContain("09:00");
    expect(narrator2Text).not.toContain("fog swallowed the pier");

    // Bram's standing session on Attempt 2 holds pre-reply table play and NOTHING from Attempt 1's post-reply take-in!
    expect(bramPrompts.length).toBe(3);
    const bram2Text = JSON.stringify(bramPrompts[2]!.messages);
    expect(bram2Text).toContain("snapped right off the pin");
    expect(bram2Text).not.toContain("Post-reply attempt 1 telling");
    expect(bram2Text).not.toContain("takes in the foggy pier telling");

    // --- Flip back to Attempt 1: Attempt 1 is 100% intact and unchanged! ---
    b.host.cycleSwipe(CHAT, turn1.message!, "left");
    const flippedSteps = await b.composition.door.lumiverse()!.reads.path(CHAT);
    const flippedStart = generationStart(u, CHAT, seenOf(flippedSteps!), { kind: "new", target: { message: null } });
    expect(flippedStart.at?.turn).toBe(attempt1Id);
    expect(hasFact(flippedStart.state, "post_reply_clerk_note")).toBe(true);
    expect(allPromises(flippedStart.state).some((p) => p.name === "The Boat Shed")).toBe(false);
    const turn1Session = b.turns.runs.ofTurn(USER, turn1.id).at(-1)!.session;
    const outline1Back = await b.turns.harness.windows.read({ user: USER, chat: CHAT, session: turn1Session, turn: turn1.id }, "outline");
    expect(outline1Back?.parts.map((p) => p.name)).toContain("post-reply-note");
    const reply1Back = await b.turns.harness.windows.read({ user: USER, chat: CHAT, session: turn1Session, turn: turn1.id }, "reply");
    expect(reply1Back?.parts.some((p) => (p.versions.at(-1)?.text ?? "").includes("fog swallowed the pier whole"))).toBe(true);
  }, 30_000);

  test("guard cases: no-attempt, invalid from, already-staged writes (play_carry_played), empty earlier attempt (play_carried_none), and swipe without play_carry starts afresh", async () => {
    const seen: Record<string, { error: boolean; text: string }> = {};
    const queue: ((req: RecordedRequest) => Reply)[] = [];
    const b = await openTurnBed({
      contextWindow: AUTHOR_WINDOW,
      global: `turn:\n  lead: ${LEAD}\n`,
      off: OFF_NOISY_RULES,
      answers: many((req) => {
        const next = queue.shift();
        return next !== undefined ? next(req) : replyOf("Fallback.");
      }),
    });
    beds.push(b);
    await installTestCompany(b);
    await playsWorld(b, inventedWorld());

    // Turn 1 (`new`): calling `play_carry` emits `play_carry_no_attempt`; stages nothing before reply.
    queue.push(() => calls(["play_carry", {}]));
    queue.push((req) => {
      seen.newTurn = toolResultsOf(req).find((r) => r.tool === "play_carry")!;
      return replyOf("Empty first attempt.");
    });
    b.host.send(CHAT, "Nothing happens yet.");
    const g1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    await settledTurn(b, g1.generationId!);

    // Turn 2 (swipe of empty attempt 1): bogus `from` -> `play_carry_no_attempt`, valid carry -> `play_carried_none`, then stages a clock move before reply.
    queue.push(() => calls(["play_carry", { from: "turn-nonexistent" }], ["play_carry", {}]));
    queue.push((req) => {
      const res = toolResultsOf(req).filter((r) => r.tool === "play_carry");
      seen.badFrom = res[0]!;
      seen.noneCarried = res[1]!;
      return calls(["world_apply", { operations: [{ op: "pass_time", minutes: 45, source: { from: "author" } }] }]);
    });
    queue.push(() => replyOf("Second attempt passed 45 minutes."));
    const g2 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET, type: "swipe" });
    const t2 = await settledTurn(b, g2.generationId!);

    // Turn 3 (swipe of attempt 2 WITHOUT calling play_carry): stages nothing -> starts afresh at clock 0!
    queue.push(() => replyOf("Fresh swipe without carry."));
    const g3 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET, type: "swipe" });
    const t3 = await settledTurn(b, g3.generationId!);

    // Turn 4 (swipe of attempt 2 where Author stages a write FIRST, then calls `play_carry`): emits `play_carry_played`!
    queue.push(() => calls(["world_apply", { operations: [{ op: "pass_time", minutes: 5, source: { from: "author" } }] }]));
    queue.push(() => calls(["play_carry", { from: t2.id }]));
    queue.push((req) => {
      seen.played = toolResultsOf(req).find((r) => r.tool === "play_carry")!;
      return replyOf("Fourth attempt kept its own 5 minutes.");
    });
    const g4 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET, type: "swipe" });
    const t4 = await settledTurn(b, g4.generationId!);

    expect(seen.newTurn).toMatchObject({ error: true, text: "Nothing was carried: this turn replaces no earlier attempt." });
    expect(seen.badFrom).toMatchObject({ error: true, text: "Nothing was carried: turn-nonexistent is no attempt that this turn replaces." });
    expect(seen.noneCarried).toMatchObject({ error: false, text: "Nothing was carried: the attempt this one replaces played nothing before its reply." });
    expect(seen.played!.error).toBe(true);
    expect(seen.played!.text).toContain("this attempt has already staged 1 write of its own");

    const u = b.turns.store.user(USER);
    const startClock = u.startOf(t2.id).state.world.clock;
    expect(u.stateAt(t2.id).state.world.clock).toBe(startClock + 45);
    // Swipe without `play_carry` did NOT carry attempt 2's +45 minutes!
    expect(u.stateAt(t3.id).state.world.clock).toBe(startClock);
    // Swipe that called `play_carry` after staging +5 minutes kept ONLY its own +5 minutes!
    expect(u.stateAt(t4.id).state.world.clock).toBe(startClock + 5);
  }, 30_000);
});

describe("4.75 (d): list given as text (4.114), including dream through RPH", () => {
  test("dream called through the real harness with keep, fade, and connect as JSON-encoded and newline/bulleted text keeps, fades, and connects memories", async () => {
    let memIds: string[] = [];
    let dreamStep = 0;
    const dreamOutputs: string[] = [];

    // Seed Bram before Turn 0, then record 4 memories on a real Turn 0 on the chat's path before Turn 1's dream.
    let seededTurn0 = false;
    let bramCharId = "";
    const b = await openTurnBed({
      contextWindow: AUTHOR_WINDOW,
      global: `turn:\n  lead: ${LEAD}\n`,
      off: OFF_NOISY_RULES,
      answers: many((req) => {
        const sys = (req as { systemPrompt?: string }).systemPrompt ?? JSON.stringify(req);
        if (sys.includes("You play a test character session.")) {
          dreamStep++;
          if (dreamStep === 1) {
            // Turn 0: Bram records 4 memories on the chat's real path!
            return calls([
              "remember",
              {
                memories: [
                  { text: "Storm lantern on the pier.", gist: "Storm lantern.", weight: 1 },
                  { text: "Damp rope coil.", gist: "Damp rope.", weight: 1 },
                  { text: "Brass bell at dusk.", gist: "Brass bell.", weight: 1 },
                  { text: "Cold broth in the galley.", gist: "Cold broth.", weight: 1 },
                ],
              },
            ]);
          }
          if (dreamStep === 2) return { pieces: [{ text: "Bram remembers the evening." }] };
          if (dreamStep === 3) {
            // Turn 1 Step 1: call `dream` with JSON-encoded string arrays for keep, fade, and connect!
            return calls([
              "dream",
              {
                keep: JSON.stringify([memIds[0]]),
                fade: JSON.stringify([memIds[1]]),
                connect: JSON.stringify([{ memories: [memIds[0], memIds[1]], text: "Both tied to the pier storm.", gist: "Storm memory link." }]),
              },
            ]);
          }
          if (dreamStep === 4) {
            dreamOutputs.push(toolResultsOf(req).find((r) => r.tool === "dream")?.text ?? "");
            // Turn 1 Step 2: call `dream` with newline/bulleted text strings for keep and fade!
            return calls([
              "dream",
              {
                keep: `- ${memIds[2]}\n- ${memIds[0]}`,
                fade: `${memIds[3]}\n${memIds[1]}`,
              },
            ]);
          }
          dreamOutputs.push(toolResultsOf(req).find((r) => r.tool === "dream")?.text ?? "");
          return { pieces: [{ text: "Bram wakes rested." }] };
        }
        if (!seededTurn0) {
          seededTurn0 = true;
          return calls(["say", { to: `@character:${bramCharId}`, text: "Remember the four things from this evening.", wait: true }]);
        }
        if (dreamStep === 2 && memIds.length === 0) {
          return replyOf("Evening closed on the pier.");
        }
        if (memIds.length > 0 && dreamStep < 3) {
          return calls(["say", { to: `@character:${bramCharId}`, text: "Rest and dream now.", wait: true }]);
        }
        return replyOf("Morning came quietly.");
      }),
    });
    beds.push(b);
    await installTestCompany(b);
    await playsWorld(b, inventedWorld());

    // Pre-cast Bram so `@character:<id>` exists before Turn 0.
    const setupTurn = await b.app.writes.run(() => b.turns.store.user(USER).beginTurn({ chat: CHAT, kind: "new" }), "setup dream cast");
    const castTool = (await b.turns.env.tools.all({ user: USER, chat: CHAT, session: "s-setup", turn: setupTurn.id })).find((t) => t.name === "cast_update")!;
    await castTool.run(
      { operations: [{ op: "cast", who: "Bram", as: "principal", person: "bram", line: "Harbourman." }] },
      { scope: { user: USER, chat: CHAT, session: "s-setup", turn: setupTurn.id }, agent: { id: "a-setup", definition: LEAD }, run: "r-setup", callId: "c-setup", signal: new AbortController().signal, onUpdate: () => undefined },
    );
    await b.app.writes.run(() => b.turns.store.user(USER).tieTurn(setupTurn.id, { message: "m-setup-dream", hash: "h-setup-dream" }), "tie dream setup");
    const bram = findCharacter(b.turns.store.db, USER, [CHAT], "Bram")!;
    bramCharId = bram.id;

    // Turn 0: Bram records 4 memories on the real path.
    b.host.send(CHAT, "Bram finishes his evening watch.");
    const gen0 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen0.error).toBeNull();
    const turn0 = await settledTurn(b, gen0.generationId!);
    const recBefore = CastRecord.read(b.turns.store, USER, castAt(b.turns.store.user(USER), CHAT, turn0.id));
    memIds = [...recBefore.items.values()].filter((i) => i.part === "memory" && i.character === bram.id).map((i) => i.id);
    expect(memIds.length).toBe(4);

    // Also verify `world_query({ spot: JSON.stringify([...]) })` reads a JSON list passed as text.
    const tools = await b.turns.env.tools.all({ user: USER, chat: CHAT, session: "s-wq", turn: turn0.id });
    const wq = await tools.find((t) => t.name === "world_query")!.run(
      { spot: JSON.stringify(["thornbury"]) },
      { scope: { user: USER, chat: CHAT, session: "s-wq", turn: turn0.id }, agent: { id: "a-wq", definition: LEAD }, run: "r-wq", callId: "c-wq", signal: new AbortController().signal, onUpdate: () => undefined },
    );
    expect(wq.error).toBeUndefined();

    // Run Turn 1 through the real RPH runner so `prepareArguments` + `readList` handle both `dream` calls!
    b.host.send(CHAT, "Bram sleeps until dawn.");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen.error).toBeNull();
    const turn = await settledTurn(b, gen.generationId!);

    const recAfter = CastRecord.read(b.turns.store, USER, castAt(b.turns.store.user(USER), CHAT, turn.id));
    const mem0 = recAfter.items.get(memIds[0]!)!;
    const mem1 = recAfter.items.get(memIds[1]!)!;
    const mem2 = recAfter.items.get(memIds[2]!)!;
    const mem3 = recAfter.items.get(memIds[3]!)!;
    // Kept memories gained weight (+1 each time kept: mem0 kept twice -> weight 3, mem2 kept once -> weight 2).
    expect(Number(mem0.fields.weight)).toBeGreaterThanOrEqual(3);
    expect(Number(mem2.fields.weight)).toBeGreaterThanOrEqual(2);
    // Faded memories were dimmed!
    expect(typeof mem1.fields.dimmed).toBe("number");
    expect(Number(mem1.fields.dimmed)).toBeLessThan(1);
    expect(typeof mem3.fields.dimmed).toBe("number");
    expect(Number(mem3.fields.dimmed)).toBeLessThan(1);
    // Connection memory from JSON-encoded `connect` string was created!
    const connections = [...recAfter.items.values()].filter((i) => i.part === "memory" && i.fields.kind === "connection");
    expect(connections.length).toBe(1);
    expect(connections[0]!.fields.gist).toBe("Storm memory link.");
    expect(dreamOutputs.length).toBe(2);
  }, 30_000);
});

describe("4.75 (c): life off stage as the director's (offscreen.atOnce, jobBound, offscreen:due, path-leave stop)", () => {
  test("offscreen.atOnce and §4.2 reworded dial descriptions match the spec verbatim", () => {
    expect(COMPANY_SETTING_DEFS.atOnce).toMatchObject({
      key: "offscreen.atOnce",
      default: 1,
      takes: { type: "whole", least: 1 },
      name: "Tables off stage at once",
      about: "How many tables off stage play at the same time; one more waits for a place. Each counts among the jobs as well (jobs.atOnce).",
    });
    expect(COMPANY_SETTING_DEFS.on.about).toBe(
      "Whether the people of the story who are out of the scene go on living while it goes on: after each reply the director looks at who is due, and their time is played at a table off stage, told, or left to the world's own step, as the dials below say. Off: nobody is played off stage, and the director is told so.",
    );
    expect(COMPANY_SETTING_DEFS.together.about).toContain(
      "played (their own sessions play the span with them, at a table off stage that the director starts as a job), told (the Co-writer settles it in a few lines and the keeper records what each perceived), engine (the world's own step alone: routines move them) or off (nothing)",
    );
    expect(COMPANY_SETTING_DEFS.world.about).toBe(
      "Whether the GM, as it moves the clock, passes the time with the engine's world step, which moves everyone with a routine and runs the world's processes and rules for the span (engine), or not (off).",
    );
  });

  test("second off-stage director table waits queued at offscreen.atOnce: 1 (even with jobs.atOnce: 4), renders in offscreen:due, and stops + removes writes when its turn is swiped away", async () => {
    const firstJobEntered = Promise.withResolvers<void>();
    const releaseFirstJob = Promise.withResolvers<void>();
    const secondJobEntered = Promise.withResolvers<void>();
    const releaseSecondJob = Promise.withResolvers<void>();
    let directorJobsStarted = 0;
    let directorWorldApplyResult = "";
    let startedOffscreen = false;

    const b = await openTurnBed({
      contextWindow: AUTHOR_WINDOW,
      global: `turn:\n  lead: ${LEAD}\njobs:\n  atOnce: 4\noffscreen:\n  atOnce: 1\n`,
      off: OFF_NOISY_RULES,
      answers: many(async (req) => {
        const sys = (req as { systemPrompt?: string }).systemPrompt ?? JSON.stringify(req);
        if (sys.includes("You direct tables on and off stage.")) {
          const idx = ++directorJobsStarted;
          if (idx === 1) {
            firstJobEntered.resolve();
            await releaseFirstJob.promise;
            return calls([
              "world_apply",
              {
                operations: [{ op: "fact", about: "thornbury", key: "offstage_table_one", value: "Played at market square.", source: { from: "gm" } }],
              },
            ]);
          }
          if (idx === 2) {
            directorWorldApplyResult = toolResultsOf(req).find((r) => r.tool === "world_apply")?.text ?? "";
            // Follow-up after world_apply in job 1 completes.
            return { pieces: [{ text: "Table one off stage finished." }] };
          }
          // Second offscreen table job enters here once job 1 finishes!
          secondJobEntered.resolve();
          await releaseSecondJob.promise;
          return { pieces: [{ text: "Table two off stage finished." }] };
        }
        if (!startedOffscreen) {
          startedOffscreen = true;
          return calls(
            ["job_start", { agent: "director", for: "offscreen", brief: "Table one off stage at the market." }],
            ["job_start", { agent: "director", for: "offscreen", brief: "Table two off stage at the cellar." }],
          );
        }
        return replyOf("Scene reply released.");
      }),
    });
    beds.push(b);
    await installTestCompany(b);
    await playsWorld(b, inventedWorld());

    // Turn 1 starts two director offscreen jobs!
    b.host.send(CHAT, "Meanwhile across town.");
    const g1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(g1.error).toBeNull();
    const t1 = await settledTurn(b, g1.generationId!);

    // Wait for job 1 to be running!
    await firstJobEntered.promise;
    const jobsWhileOneRuns = (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs.filter((j) => j.for === "offscreen");
    expect(jobsWhileOneRuns.length).toBe(2);
    const statesWhileOneRuns = jobsWhileOneRuns.map((j) => j.state).sort();
    // With `offscreen.atOnce: 1` (even though `jobs.atOnce: 4`), one is running and the second waits queued!
    expect(statesWhileOneRuns).toEqual(["queued", "running"]);

    // Verify `offscreen:due` lists the director off-stage tables under way!
    const offscreenDeps = {
      store: b.turns.store,
      parts: (scope: { user: string; chat: string; session: string; turn?: string }) => loadGuidance(b.turns.files, scope),
      settings: async () => ({ on: true, together: "played" as const, alone: "told" as const, supporting: "told" as const, extras: "off" as const, world: "engine" as const, realities: "rest" as const, shortestMinutes: 60, longestMinutes: 480, atOnce: 1, whileAway: true }),
      jobs: async (u: string, c: string) => (await b.turns.harness.jobs.list({ user: u, chat: c })).jobs,
      log: b.app.log,
    };
    const offscreenScope = { user: USER, chat: CHAT, session: "s-1", turn: t1.id };
    const dueText = await offscreenView(offscreenDeps, offscreenScope, { id: "dir-1", definition: "director" }, OFFSCREEN_VIEW);
    expect(dueText).toContain("#### Tables off stage under way");
    expect(dueText).toContain("director");
    expect(dueText).toContain("Table one off stage at the market.");

    // Director off-stage jobs started with `plays` MUST still receive `offscreen:due`, while played-person definitions (`character`, `ensemble`) receive `null`.
    const dirWithPlays = await offscreenView(offscreenDeps, offscreenScope, { id: "director-1", definition: "director", plays: "c-1", job: "j-1" }, OFFSCREEN_VIEW);
    expect(dirWithPlays).not.toBeNull();
    expect(dirWithPlays).toContain("#### Tables off stage under way");
    expect(await offscreenView(offscreenDeps, offscreenScope, { id: "char-1", definition: "character", plays: "c-1" }, OFFSCREEN_VIEW)).toBeNull();
    expect(await offscreenView(offscreenDeps, offscreenScope, { id: "ens-1", definition: "ensemble", plays: "crew" }, OFFSCREEN_VIEW)).toBeNull();

    // Release job 1 so it finishes and writes its fact; job 2 should now enter running!
    releaseFirstJob.resolve();
    await secondJobEntered.promise;
    await b.until("first offscreen job finished", async () => {
      const list = (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs.filter((j) => j.for === "offscreen");
      return list.some((j) => j.state === "done") && list.some((j) => j.state === "running");
    });

    // Confirm job 1's fact is on the chat's path for the next turn once `endJob` commits while Turn 1 is on the path.
    const u = b.turns.store.user(USER);
    const nextStartState = async () => {
      const steps = await b.composition.door.lumiverse()!.reads.path(CHAT);
      return generationStart(u, CHAT, seenOf(steps!), { kind: "new", target: { message: null } }).state;
    };
    await b.until("first offscreen job writes committed to next-turn path", async () => hasFact(await nextStartState(), "offstage_table_one"));
    expect(hasFact(await nextStartState(), "offstage_table_one")).toBe(true);

    // Swipe Turn 1 away while job 2 is still running!
    const g2 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET, type: "swipe" });
    releaseSecondJob.resolve();
    expect(g2.error).toBeNull();
    const t2 = await settledTurn(b, g2.generationId!);

    // Job 2 (still running on Turn 1 when Turn 1 left the path) was stopped as `off-path`!
    await b.until("second offscreen job marked off-path", async () => {
      const list = (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs.filter((j) => j.for === "offscreen");
      return list.some((j) => j.state === "off-path");
    });
    const finalJobs = (await b.turns.harness.jobs.list({ user: USER, chat: CHAT })).jobs.filter((j) => j.for === "offscreen");
    const cutJob = finalJobs.find((j) => j.state === "off-path");
    expect(cutJob?.stoppedBy).toEqual({ by: "engine", reason: "off-path" });

    // Job 1's writes under Turn 1 left the chat's path when Turn 1 was swiped away!
    expect(u.line(CHAT).at(-1)?.turn).toBe(t2.id);
    expect(hasFact(await nextStartState(), "offstage_table_one")).toBe(false);
  }, 30_000);
});

describe("4.75 (e): fact raised.waiting and guidance/.rules/raised.md", () => {
  test("raised.waiting populates .unweighed and .yours from direct turn speech, clears each on Co-writer piece end and Author reply, and renders raised.md cleanly", async () => {
    const b = await openTurnBed({
      contextWindow: AUTHOR_WINDOW,
      off: OFF_NOISY_RULES,
      answers: [replying("Done.")],
    });
    beds.push(b);
    await playsWorld(b, inventedWorld());

    const turn = await b.app.writes.run(() => b.turns.store.user(USER).beginTurn({ chat: CHAT, kind: "new" }), "begin raised turn");
    const scope = { user: USER, chat: CHAT, session: "s-raised", turn: turn.id };

    // Confirm fact definition declares the exact fields `raised.md` reads.
    const def = b.turns.facts.defs().find((d) => d.name === "raised.waiting");
    expect(def).toBeDefined();
    expect(def?.fields).toEqual(["unweighed", "unweighed.by", "unweighed.what", "yours", "yours.what"]);

    // Initially empty.
    const f0 = await b.turns.facts.read(scope, ["raised.waiting"]);
    expect(f0["raised.waiting"]).toEqual({ count: 0, names: [], fields: { unweighed: [], yours: [] } });

    // 1. Director raises a commitment to `co-writer` -> shows in `.unweighed` (first line only).
    b.turns.ledger.record({
      seq: 1,
      run: "r-dir",
      scope,
      at: 1000,
      agent: { id: "dir-1", definition: "director", key: "director" },
      event: { kind: "spoke", to: "co-writer", text: "Bram promised to meet the ferryman at midnight.\nSecond detail line.", wait: false, wake: true, urgent: false },
    });
    const f1 = await b.turns.facts.read(scope, ["raised.waiting"]);
    expect(f1["raised.waiting"]?.count).toBe(1);
    expect(f1["raised.waiting"]?.fields).toEqual({
      unweighed: [{ by: "director", what: "Bram promised to meet the ferryman at midnight." }],
      yours: [],
    });

    // 2. Co-writer starts a piece, puts a question to `author`, and ends cleanly -> `.unweighed` clears, `.yours` populates!
    b.turns.ledger.record({
      seq: 1,
      run: "r-cw",
      scope,
      at: 1000,
      agent: { id: "cw-1", definition: "co-writer", key: "co-writer" },
      event: { kind: "agent_started", definition: "co-writer", connection: "c", model: "m", session: "s-cw", given: [] },
    });
    b.turns.ledger.record({
      seq: 2,
      run: "r-cw",
      scope,
      at: 1000,
      agent: { id: "cw-1", definition: "co-writer", key: "co-writer" },
      event: { kind: "spoke", to: "author", text: "Should Bram's midnight meeting stand for the story's course?\nExtra context.", wait: false, wake: true, urgent: false },
    });
    b.turns.ledger.record({
      seq: 3,
      run: "r-cw",
      scope,
      at: 1000,
      agent: { id: "cw-1", definition: "co-writer", key: "co-writer" },
      event: { kind: "agent_ended", status: "done", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 1 } },
    });

    const f2 = await b.turns.facts.read(scope, ["raised.waiting"]);
    expect(f2["raised.waiting"]?.count).toBe(1);
    expect(f2["raised.waiting"]?.fields).toEqual({
      unweighed: [],
      yours: [{ what: "Should Bram's midnight meeting stand for the story's course?" }],
    });

    // Verify the shipped `guidance/.rules/raised.md` template renders cleanly against these exact fields!
    const raisedRuleRaw = await readFile(join(import.meta.dir, "../../guidance/.rules/raised.md"), "utf8");
    expect(raisedRuleRaw).toContain("fact: raised.waiting > 0");
    expect(raisedRuleRaw).toContain("{{#raised.waiting.unweighed}}");
    expect(raisedRuleRaw).toContain("{{#raised.waiting.yours}}");

    // 3. Author replies to `co-writer` -> `.yours` clears, `raised.waiting` drops to 0!
    b.turns.ledger.record({
      seq: 2,
      run: "r-auth",
      scope,
      at: 1000,
      agent: { id: "auth-1", definition: "author", key: "author" },
      event: { kind: "spoke", to: "co-writer", text: "Yes, let it stand.", wait: false, wake: false, urgent: false },
    });
    const f3 = await b.turns.facts.read(scope, ["raised.waiting"]);
    expect(f3["raised.waiting"]).toEqual({ count: 0, names: [], fields: { unweighed: [], yours: [] } });
  }, 15_000);
});

describe("Patch 3.2.2.4.03 regressions: pre-patch play_carry guard & scene-life window carry", () => {
  test("swiping a pre-patch turn with no releasePoint and no reply_release watermark refuses cleanly instead of leaking post-reply writes; valid carry includes life:scene campfire windows", async () => {
    const queue: ((req: RecordedRequest) => Reply)[] = [];
    const seen: { prePatch?: { error: boolean; text: string }; withScene?: { error: boolean; text: string } } = {};
    const b = await openTurnBed({
      contextWindow: AUTHOR_WINDOW,
      global: `turn:\n  lead: ${LEAD}\n`,
      off: OFF_NOISY_RULES,
      answers: many((req) => {
        const next = queue.shift();
        return next !== undefined ? next(req) : replyOf("Fallback.");
      }),
    });
    beds.push(b);
    await installTestCompany(b);
    await playsWorld(b, inventedWorld());

    // 1. Seed a pre-patch turn directly on the path (no RPH releasePoint, no `reply_release` watermark) with a post-reply write.
    const msg1 = b.host.send(CHAT, "We inspect the pier.");
    const reply1 = b.host.reply(CHAT, "The old build answered here.");
    const u = b.turns.store.user(USER);
    const prePatchTurn = await b.app.writes.run(() => {
      const t = u.beginTurn({ chat: CHAT, kind: "new" });
      u.record({ kind: "turn", turn: t.id }, [{ lane: "engine", op: "clock", value: { type: "clock", minutes: 90 }, by: "gm" }]);
      u.tieTurn(t.id, { message: reply1, hash: "h-prepatch", date: 1000, status: "done" });
      return t;
    });
    expect(msg1).toBeTruthy();

    // Swipe the pre-patch turn and call `play_carry` -> MUST refuse cleanly with factual notice and carry 0 writes!
    queue.push(() => calls(["play_carry", { from: prePatchTurn.id }]));
    queue.push((req) => {
      seen.prePatch = toolResultsOf(req).find((r) => r.tool === "play_carry")!;
      // Now make a `life: "scene"` (`campfire`) window and stage +20m on this valid post-patch attempt!
      return calls(
        ["window", { make: { name: "campfire", life: "scene", parts: [{ name: "hearth", text: "Wren warms her hands by the brazier." }] } }],
        ["world_apply", { operations: [{ op: "pass_time", minutes: 20, source: { from: "author" } }] }],
      );
    });
    queue.push(() => replyOf("Fresh attempt after pre-patch refusal."));
    const gPre = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET, type: "swipe" });
    expect(gPre.error).toBeNull();
    const validTurn = await settledTurn(b, gPre.generationId!);

    expect(seen.prePatch?.error).toBe(true);
    expect(seen.prePatch?.text).toContain("predates a pre-reply release mark");
    expect(seen.prePatch?.text).toContain("cannot be separated from what was written after it");
    // Pre-patch +90m was NOT leaked onto validTurn (only its own +20m stands)!
    const baseClock = u.startOf(validTurn.id).state.world.clock;
    expect(u.stateAt(validTurn.id).state.world.clock).toBe(baseClock + 20);

    // 2. Now swipe `validTurn` and call `play_carry` -> carries both +20m AND the `life: "scene"` `campfire` window!
    queue.push(() => calls(["play_carry", { from: validTurn.id }]));
    queue.push((req) => {
      seen.withScene = toolResultsOf(req).find((r) => r.tool === "play_carry")!;
      return replyOf("Carried swipe keeping campfire scene window.");
    });
    const gValid = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET, type: "swipe" });
    expect(gValid.error).toBeNull();
    const carriedTurn = await settledTurn(b, gValid.generationId!);

    expect(seen.withScene?.error).toBe(false);
    expect(u.stateAt(carriedTurn.id).state.world.clock).toBe(baseClock + 20);
    const carriedCampfire = await b.turns.harness.windows.read(
      { user: USER, chat: CHAT, session: b.turns.runs.ofTurn(USER, carriedTurn.id)[0]!.session, turn: carriedTurn.id },
      "campfire",
    );
    expect(carriedCampfire?.parts.find((p) => p.name === "hearth")?.versions.at(-1)?.text).toContain("Wren warms her hands by the brazier.");
  }, 30_000);
});
