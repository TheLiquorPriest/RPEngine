// Standing Author and `turn:start` (patch 4.01 task 4.57; `4.01-workflows.md` section 1,
// `4.01-context.md` section 2.1, `4.01-means.md` sections 5.2 and 5.11):
//   - A standing folder `author` definition plays consecutive turns on its standing session, receiving
//     `turn:start` and its own earlier pieces with no legacy briefing, full prompt, or carried text;
//   - A swipe's `turn:start` names the situation `swipe` and the workflow `swipe`;
//   - New/changed lore in play is laid whole while unchanged lore is a single line with its index gist
//     and the Author's own note;
//   - In a chat played on an earlier build, the first standing piece shows carried text as one line by
//     name in `at_hand.carried` (`author/carried`, openable via `window`) and nothing of it whole;
//   - `turn:start`'s tokens stay well under the door (6,000 tokens);
//   - Legacy-only settings (`sessions.carry`, `story.soFar.tokens`, `lore.choiceStands`) carry their
//     reworded `about` texts and apply only to whole-file definitions kept from an earlier build.
// Every name is invented.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Answer } from "rp-harness/testing/rig";
import type { TurnRow } from "../../src/store";
import { STORY_SETTINGS } from "../../src/story";
import { renderTurnStart, TURN_SETTINGS, TurnStartStore, type TurnStartSnapshot } from "../../src/turn";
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

const STANDING_LEAD = "storyteller";

/** Writes a standing folder lead definition of its own into the global `.agents/<name>/` directory. */
async function installStandingLead(b: TurnBed, name = STANDING_LEAD, extraTools: readonly string[] = []): Promise<void> {
  const dir = join(b.app.paths.files, ".agents", name);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "agent.yml"),
    [
      'description: "Standing Author for 4.57 rig tests."',
      'tier: "top"',
      'lane: "none"',
      "standing: true",
      "hearsAtWork: true",
      "enabled: true",
    ].join("\n") + "\n",
    "utf8",
  );
  await writeFile(
    join(dir, "context.yml"),
    [
      "reads:",
      '  "*": "off"',
      "given:",
      '  "*": "off"',
      '  "turn:start": "on"',
      "as:",
      "  session:",
      "    prompt:",
      '      system-prompt: "on"',
    ].join("\n") + "\n",
    "utf8",
  );
  const tools = ["window", "story_record", "lore_read", ...extraTools];
  await writeFile(
    join(dir, "tools.yml"),
    ["tools:", ...tools.map((t) => `  ${t}: "held"`)].join("\n") + "\n",
    "utf8",
  );
  await writeFile(
    join(dir, "permissions.yml"),
    [
      "windows:",
      '  "*": "write"',
      "records:",
      '  story: "yes"',
      '  world: "yes"',
      '  cast: "yes"',
    ].join("\n") + "\n",
    "utf8",
  );
  await writeFile(
    join(dir, "system-prompt.md"),
    "You are the standing Author. Reply inside <reply>...</reply> tags.\n",
    "utf8",
  );
}

async function play(b: TurnBed, type: "normal" | "swipe", said?: string): Promise<TurnRow> {
  if (said !== undefined) b.host.send(CHAT, said);
  const out = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET, type });
  expect(out.error).toBeNull();
  return await settledTurn(b, out.generationId!);
}

/** Flattens a recorded model request into readable text with real newlines for assertions. */
const reqText = (request: unknown): string => JSON.stringify(request).replaceAll("\\n", "\n");

/** Extracts the `turn:start` text block from a model request's messages. */
function extractTurnStart(request: { messages?: readonly { content?: unknown }[] }): string {
  for (const msg of request.messages ?? []) {
    const text =
      typeof msg.content === "string"
        ? msg.content
        : Array.isArray(msg.content)
          ? msg.content.map((p: { text?: string }) => p.text ?? "").join("\n")
          : "";
    const idx = text.indexOf("# This turn");
    if (idx !== -1) return text.slice(idx);
  }
  return "";
}

const LANTERN_TEXT = "The brass lantern atop the headland tower burns seal oil and rotates every twelve seconds.";
const LANTERN_CHANGED = "The brass lantern atop the headland tower now holds a crimson Fresnel lens bolted after the gale.";
const HARBOR_TEXT = "Gannet Harbor closes its outer chain at dusk whenever a northwest squall rolls in.";

function attachHarborBook(b: TurnBed): void {
  b.db.run("INSERT INTO world_books (id, name, user_id) VALUES (?, ?, ?)", "wb-harbor", "Harbor Almanac", USER);
  b.db.run(
    "INSERT INTO world_book_entries (id, world_book_id, uid, key, content, comment) VALUES (?, ?, ?, ?, ?, ?)",
    "wbe-lantern",
    "wb-harbor",
    "1",
    JSON.stringify(["lantern"]),
    LANTERN_TEXT,
    "Headland lantern",
  );
  b.db.run(
    "INSERT INTO world_book_entries (id, world_book_id, uid, key, content, comment) VALUES (?, ?, ?, ?, ?, ?)",
    "wbe-harbor",
    "wb-harbor",
    "2",
    JSON.stringify(["harbor"]),
    HARBOR_TEXT,
    "Gannet Harbor chain",
  );
  b.db.run("UPDATE chats SET metadata = ? WHERE id = ?", JSON.stringify({ chat_world_book_ids: ["wb-harbor"] }), CHAT);
}

describe("standing Author and turn:start (4.57)", () => {
  test("three consecutive turns on a standing folder lead hold turn:start and earlier pieces, with no briefing, prompt, or carry, and stay under the door", async () => {
    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      global: `turn: { lead: ${STANDING_LEAD} }\nsessions: { carry: continuing }\nlore: { choiceStands: true }\n`,
      answers: [
        replying("Wren steadies the compass on the rail.", "First standing turn."),
        replying("Fog rolls past the breakwater.", "Second standing turn."),
        replying("A bell rings twice out on the bar.", "Third standing turn."),
      ],
    });
    await playsWorld(b, world());
    await installStandingLead(b);

    await play(b, "normal", "I check the compass at the rail.");
    await play(b, "normal", "I watch the fog roll past the breakwater.");
    await play(b, "normal", "I listen for the channel bell.");

    // Every TurnRequest for a standing folder lead skips legacy briefing, carry, and choiceStands.
    expect(b.requests.length).toBe(3);
    for (const req of b.requests) {
      expect(req.briefing).toEqual([]);
      expect(req.carry).toBe("nothing");
      expect(req.letGo).toBeUndefined();
    }

    // Three turns -> three model calls (one per turn).
    expect(b.model.requests.length).toBe(3);

    for (let i = 0; i < 3; i++) {
      const start = extractTurnStart(b.model.requests[i] as { messages?: { content?: unknown }[] });
      expect(start).toContain("# This turn");
      expect(start).toContain("## The player's message");
      expect(start).toContain("## A call away");
      // Measure turn:start's tokens and hold it well under the 6,000-token door.
      const tokens = Math.ceil(start.length / 3.2);
      expect(tokens).toBeGreaterThan(20);
      expect(tokens).toBeLessThan(6_000);
    }

    // Turn 2's first request holds turn:start AND Turn 1's own earlier piece, with NO briefing, full prompt, or carry.
    const req2 = reqText(b.model.requests[1]);
    expect(req2).toContain("I watch the fog roll past the breakwater.");
    expect(req2).toContain("Wren steadies the compass on the rail.");
    expect(req2).not.toContain("## World state");
    expect(req2).not.toContain("The lamp turns above you; the sea is loud tonight."); // greeting from full prompt is NOT laid!
    expect(req2).not.toContain("## The last reply, as it went out"); // standing session already holds Turn 1's reply

    // Turn 3's first request holds turn:start AND Turn 1 & Turn 2's earlier pieces, with NO briefing, full prompt, or carry.
    const req3 = reqText(b.model.requests[2]);
    expect(req3).toContain("I listen for the channel bell.");
    expect(req3).toContain("Wren steadies the compass on the rail.");
    expect(req3).toContain("Fog rolls past the breakwater.");
    expect(req3).not.toContain("## World state");
    expect(req3).not.toContain("The lamp turns above you; the sea is loud tonight.");
    expect(req3).not.toContain("## The last reply, as it went out");
  });

  test("the start of a swipe names the situation swipe and the workflow swipe", async () => {
    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      global: `turn: { lead: ${STANDING_LEAD} }\n`,
      answers: [
        replying("Wren trims the wick.", "Turn one."),
        replying("The lantern flickers.", "Turn two attempt one."),
        replying("The lantern burns steady and bright.", "Turn two swipe."),
      ],
    });
    await playsWorld(b, world());
    await installStandingLead(b);

    await play(b, "normal", "I step onto the gallery.");
    await play(b, "normal", "I shield the flame from the wind.");
    await play(b, "swipe");

    expect(b.model.requests.length).toBe(3);
    const swipeStart = extractTurnStart(b.model.requests[2] as { messages?: { content?: unknown }[] });
    expect(swipeStart).toContain("- This turn: swipe");
    expect(swipeStart).toContain("This turn is not an ordinary one:");
    expect(swipeStart).toContain("`swipe`: the workflow `swipe` says how such a turn is taken");
  });

  test("new or changed lore is laid whole in turn:start while unchanged lore is a single line with its index gist and the Author's note", async () => {
    let lanternId = "";
    const writeNoteAndReply: Answer = (request) => {
      const text = reqText(request);
      const match = /#### \[(e-\d+)\] Headland lantern/.exec(text);
      expect(match?.[1]).toBeDefined();
      lanternId = match![1]!;
      return {
        pieces: [
          { text: "<intent>Record overlay note on the lantern.</intent>" },
          {
            call: "story_record",
            args: {
              operations: [
                {
                  op: "overlay",
                  entry: lanternId,
                  text: "The lantern glass cracked in the gale.",
                  source: { from: "prose" },
                },
              ],
            },
          },
        ],
      };
    };

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      global: `turn: { lead: ${STANDING_LEAD} }\n`,
      answers: [
        writeNoteAndReply,
        { pieces: [{ text: "<reply>The lantern glass fractures with a sharp ping.</reply>" }] },
        replying("Wren peers down toward the harbor chain."),
        replying("The crimson lens casts a red beam over the swell."),
      ],
    });
    await playsWorld(b, world());
    attachHarborBook(b);
    await installStandingLead(b);

    // Pre-index the Headland lantern entry so `loreIndex` holds a real gist line for it.
    const catalog = await b.turns.loreIndex.entries({ user: USER, chat: CHAT });
    const lanternEntry = catalog.find((e) => e.title === "Headland lantern");
    expect(lanternEntry).toBeDefined();
    await b.turns.loreIndex.write(
      { user: USER, chat: CHAT },
      [{ id: lanternEntry!.id, revision: lanternEntry!.revision, kind: "place", line: "Headland beacon tower with a twelve-second seal-oil lamp.", defines: [], related: [] }],
      "indexer",
    );

    // Turn 1: Headland lantern activates for the first time -> laid WHOLE under New or changed.
    await play(b, "normal", "I inspect the lantern on the headland.");
    const start1 = extractTurnStart(b.model.requests[0] as { messages?: { content?: unknown }[] });
    expect(start1).toContain("## Lore in play");
    expect(start1).toContain("### New or changed this turn, whole");
    expect(start1).toContain(`#### [${lanternId}] Headland lantern`);
    expect(start1).toContain(LANTERN_TEXT);
    expect(start1).not.toContain("### Every other entry in play, a line each");

    // Turn 2: Headland lantern unchanged + Gannet Harbor chain NEW.
    // Harbor is laid WHOLE; lantern is a SINGLE LINE carrying its index gist and Author's note!
    await play(b, "normal", "I look from the lantern down toward the harbor.");
    const start2 = extractTurnStart(b.model.requests[2] as { messages?: { content?: unknown }[] });
    expect(start2).toContain("### New or changed this turn, whole");
    expect(start2).toContain("Gannet Harbor chain");
    expect(start2).toContain(HARBOR_TEXT);
    expect(start2).toContain("### Every other entry in play, a line each");
    expect(start2).not.toContain(LANTERN_TEXT); // NOT laid whole!
    expect(start2).toContain(`- [${lanternId}] Headland lantern`);
    expect(start2).toContain("Headland beacon tower with a twelve-second seal-oil lamp.");
    expect(start2).toContain("Your note on turn 1: The lantern glass cracked in the gale.");

    // Turn 3: Headland lantern text changes -> laid WHOLE again marked (changed)!
    b.db.run("UPDATE world_book_entries SET content = ?, revision = revision + 1 WHERE id = ?", LANTERN_CHANGED, "wbe-lantern");
    await play(b, "normal", "I climb back up to the lantern.");
    const start3 = extractTurnStart(b.model.requests[3] as { messages?: { content?: unknown }[] });
    expect(start3).toContain(`#### [${lanternId}] Headland lantern (changed)`);
    expect(start3).toContain(LANTERN_CHANGED);
  });

  test("in a chat played on an earlier build, the first standing piece names carried text in at_hand.carried (openable via window) and lays nothing of it whole", async () => {
    const EARLY_INTENT = "EARLY_BUILD_CARRY_MARKER_991: Wren counted six storm barrels.";
    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      global: "turn: { lead: legacy-lead }\nsessions: { carry: continuing }\n",
      answers: [
        // Turn 1 runs on a legacy whole-file `.agents/legacy-lead.md` (earlier build behavior).
        replying("Wren checks the storm barrels below.", EARLY_INTENT),
        // Turn 2 runs on the newly installed standing folder `storyteller/` (first standing piece) and opens `storyteller/carried` via `window`.
        {
          pieces: [
            { text: "<intent>Check carried window.</intent>" },
            { call: "window", args: { open: [`${STANDING_LEAD}/carried`] } },
          ],
        },
        { pieces: [{ text: "<reply>Wren recalls the count from earlier.</reply>" }] },
        // Turn 3 runs on the standing folder `storyteller/` (second standing piece) — `carried` is no longer listed.
        replying("The squall breaks toward morning."),
      ],
    });
    await playsWorld(b, world());
    await mkdir(join(b.app.paths.files, ".agents"), { recursive: true });
    await writeFile(join(b.app.paths.files, ".agents", "legacy-lead.md"), "---\nname: legacy-lead\ndescription: Earlier build whole-file lead.\ntools: [window, story_query, world_query]\n---\nYou lead the story as on an earlier build.\n", "utf8");
    const accepted = await b.turns.wholeFiles.answer(USER, CHAT, "play_as_is");
    expect(accepted.answered).toBe(true);
    expect(accepted.remaining.map((r) => r.name)).toContain("legacy-lead");

    // Turn 1: played on whole-file `legacy-lead.md` (legacy build).
    const t1 = await play(b, "normal", "I count the storm barrels in the cellar.");
    expect(b.requests[0]!.lead).toBe("legacy-lead");
    expect(b.requests[0]!.carry).toBe("continuing");
    expect(b.requests[0]!.briefing.length).toBeGreaterThan(0);

    // Upgrade to standing folder `storyteller/` and restart onto the upgraded build before Turn 2:
    // `b.restart()` copies `b.app.paths.root` into the restarted app's home before starting it, so
    // installing `storyteller/` and updating `RPE-global.yml` first boots the new app on the upgraded files.
    await installStandingLead(b);
    await writeFile(b.app.paths.globalConfig, `turn: { lead: ${STANDING_LEAD} }\nsessions: { carry: continuing }\n`, "utf8");
    await b.restart();
    const t2 = await play(b, "normal", "Did we check all the barrels?");
    expect(b.requests).toHaveLength(2);
    expect(b.requests[1]!.lead).toBe(STANDING_LEAD);
    expect(b.requests[1]!.carry).toBe("nothing");
    expect(b.requests[1]!.briefing).toEqual([]);
    expect(b.requests[1]!.letGo).toBeUndefined();

    // Turn 2's first request (index 1) has `at_hand.carried` naming `storyteller/carried`, and NOTHING of the carried text whole!
    const req2First = b.model.requests[1] as { messages?: { content?: unknown }[] };
    const start2 = extractTurnStart(req2First);
    expect(start2).toContain("## A call away");
    expect(start2).toMatch(new RegExp(`What your session carried on an earlier build, \\d+ tokens: \`window\` brings it back by the name ${STANDING_LEAD}/carried\\.`));
    expect(reqText(req2First)).not.toContain("EARLY_BUILD_CARRY_MARKER_991");

    // And the Author's `window({ open: ["storyteller/carried"] })` call succeeded, and `harness.windows.read` holds it whole!
    const session = b.turns.runs.record(USER, t2.id)?.session ?? b.turns.runs.record(USER, t1.id)?.session ?? "";
    const carriedWin = await b.turns.harness.windows.read({ user: USER, chat: CHAT, session, turn: t2.id }, `${STANDING_LEAD}/carried`);
    expect(carriedWin).toBeDefined();
    const carriedPart = carriedWin!.parts.find((p) => p.name === "carried");
    expect(carriedPart?.versions.at(-1)?.text).toContain("EARLY_BUILD_CARRY_MARKER_991");
    // Turn 2's second model call (after `window` open) received the opened carried text!
    expect(reqText(b.model.requests[2])).toContain("EARLY_BUILD_CARRY_MARKER_991");

    // Turn 3 (second standing piece): `at_hand.carried` is NOT shown again.
    await play(b, "normal", "Wait out the squall until dawn.");
    expect(b.requests).toHaveLength(3);
    expect(b.requests[2]!.lead).toBe(STANDING_LEAD);
    expect(b.requests[2]!.carry).toBe("nothing");
    expect(b.requests[2]!.briefing).toEqual([]);
    expect(b.requests[2]!.letGo).toBeUndefined();
    const start3 = extractTurnStart(b.model.requests[3] as { messages?: { content?: unknown }[] });
    expect(start3).toContain("# This turn");
    expect(start3).not.toContain("What your session carried on an earlier build");
  });

  test("legacy-only settings carry exact 4.01 §4.2 reworded about texts", () => {
    const carry = TURN_SETTINGS.find((s) => s.key === "sessions.carry");
    const choiceStands = TURN_SETTINGS.find((s) => s.key === "lore.choiceStands");
    const soFar = STORY_SETTINGS.find((s) => s.key === "story.soFar.tokens");

    expect(carry?.about).toBe(
      "What an agent's session carries between turns: continuing, records or nothing. It is read only for an agent whose definition you keep whole from an earlier build. Every other agent that stands goes on from its own earlier work.",
    );
    expect(soFar?.about).toBe(
      "The most tokens the briefing's story so far may fill, on every model. What does not fit is counted in the block, and the Author opens it with story_query. The briefing is laid only before an agent whose definition you keep whole from an earlier build.",
    );
    expect(choiceStands?.about).toBe(
      "Read only where the Author's definition is kept whole from an earlier build. On: an entry it let go last turn, whose text has not changed since, starts the next turn let go, so it is not sent whole again. Off: every turn starts with every activated entry whole. An Author of this build is always laid the lore in play so: an entry new or changed this turn whole, and every other entry as a line with its own note.",
    );
  });

  test("turn:start renders once per turn run, returns null on mid-turn and post-release/post-settle @author wakes, and re-arms on starts.set for an open resumed turn", async () => {
    const storytellerRequests: { messages?: { content?: unknown }[] }[] = [];
    let storytellerCalls = 0;
    let clerkCalls = 0;
    const answerByAgent: Answer = (request) => {
      const text = reqText(request);
      if (text.includes("You are the standing Clerk.")) {
        clerkCalls += 1;
        if (clerkCalls === 1) {
          return {
            pieces: [
              { call: "say", args: { to: `@${STANDING_LEAD}`, text: "CLERK_PING_POST_RELEASE: Glass fell six points.", wait: false } },
            ],
          };
        }
        return { pieces: [{ text: "Clerk done." }] };
      }
      storytellerRequests.push(request as { messages?: { content?: unknown }[] });
      storytellerCalls += 1;
      if (storytellerCalls === 1) {
        return {
          pieces: [
            { text: "<reply>Wren steadies the gimbal lamp against the roll.</reply>" },
            { call: "say", args: { to: "@clerk", text: "Confirm the barometric drop.", wait: false } },
          ],
        };
      }
      if (storytellerCalls === 2) {
        // Finishes the opening stretch after the `say` tool result returns.
        return { pieces: [{ text: "Opening stretch complete." }] };
      }
      // Post-release wake from @clerk!
      return { pieces: [{ text: "Noted, keeping the log." }] };
    };

    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      global: `turn: { lead: ${STANDING_LEAD} }\n`,
      answers: [answerByAgent, answerByAgent, answerByAgent, answerByAgent, answerByAgent],
    });
    await playsWorld(b, world());
    await installStandingLead(b, STANDING_LEAD, ["say"]);

    // Install a standing clerk that can speak back to @storyteller.
    const clerkDir = join(b.app.paths.files, ".agents", "clerk");
    await mkdir(clerkDir, { recursive: true });
    await writeFile(
      join(clerkDir, "agent.yml"),
      ['description: "Standing Clerk for wake test."', 'tier: "head"', 'lane: "engine"', "standing: true", "enabled: true"].join("\n") + "\n",
      "utf8",
    );
    await writeFile(join(clerkDir, "tools.yml"), 'tools:\n  say: "held"\n', "utf8");
    await writeFile(join(clerkDir, "system-prompt.md"), "You are the standing Clerk.\n", "utf8");

    const t1 = await play(b, "normal", "I check the barometer glass.");
    // Wait until @clerk finishes its stretch; under RPH 1.2.2.4.10 its post-release `say(wait: false)` lands passively in @storyteller's inbox with 0 ghost stretches.
    await b.until("clerk finished post-release ping", () => (clerkCalls >= 2 ? true : undefined));
    expect(storytellerRequests.length).toBe(2);

    // Waking @storyteller under the same turn (`t1.id`) delivers the passive @clerk note + owner words and MUST NOT lay `# This turn` a second time.
    expect(await b.turns.harness.live.tell(USER, CHAT, `@${STANDING_LEAD}`, "OWNER_PING_SAME_TURN", { turn: t1.id })).toBe("woken");
    await b.until("storyteller post-release wake ran", () => (storytellerRequests.length >= 3 ? true : undefined));

    // Request 0: standing Author opening stretch MUST contain `# This turn` exactly once.
    const openingMsgs = ((storytellerRequests[0]?.messages ?? []) as { content?: unknown }[]).map((m) =>
      typeof m.content === "string"
        ? m.content
        : Array.isArray(m.content)
          ? m.content.map((p: { text?: string }) => p.text ?? "").join("\n")
          : "",
    );
    const openingText = openingMsgs.join("\n");
    expect(openingText).toContain("# This turn");
    expect(openingText).toContain("I check the barometer glass.");

    // Request 2: standing Author post-release wake MUST contain Clerk's words and MUST NOT lay `# This turn` again.
    const postReleaseWake = storytellerRequests[2]!;
    const wakeMessages = (postReleaseWake.messages ?? []).map((m) =>
      typeof m.content === "string"
        ? m.content
        : Array.isArray(m.content)
          ? m.content.map((p: { text?: string }) => p.text ?? "").join("\n")
          : "",
    );
    const addedInWake = wakeMessages.slice(openingMsgs.length).join("\n");
    expect(addedInWake).toContain("CLERK_PING_POST_RELEASE: Glass fell six points.");
    expect(addedInWake).not.toContain("# This turn");
    // Total occurrences of `# This turn` across the whole standing conversation must still be 1 (from the opening stretch only).
    const allTurnStarts = wakeMessages.filter((m) => m.includes("# This turn"));
    expect(allTurnStarts.length).toBe(1);

    // Direct post-settle wake check via `events.attachments` on the settled turn (after `settledTurn` deleted its snapshot):
    const run1 = b.turns.runs.ofTurn(USER, t1.id)[0]!;
    const settledScope = { user: USER, chat: CHAT, session: run1.session, turn: t1.id };
    const standingRef = { id: `${STANDING_LEAD}-2`, definition: STANDING_LEAD, key: STANDING_LEAD };
    const postSettleAtts = await b.turns.env.events.attachments(
      settledScope,
      standingRef,
      [{ ref: "turn:start", from: "definition", own: false }],
      { task: "", stretch: { key: STANDING_LEAD, first: false, since: t1.id } },
    );
    expect(postSettleAtts.find((a) => a.name === "turn:start")).toBeUndefined();

    // Direct unit check on `renderTurnStart` + `TurnStartStore`:
    //   1) Preview on an open turn does NOT consume `delivered`;
    //   2) Opening stretch delivers `# This turn` once and marks `delivered = true`;
    //   3) Mid-turn wake on the same open turn returns `null`;
    //   4) Re-arming via `starts.set(...)` (e.g. Go on / Resume on an open turn) delivers `# This turn` again;
    //   5) Once the turn has released its reply, even a fresh non-settle snapshot returns `null`.
    const storeUser = b.turns.store.user(USER);
    const openTurn = await b.app.writes.run(
      () => storeUser.beginTurn({ chat: CHAT, kind: "normal", generation: "gen-open-start-guard", on: t1.node }),
      "open turn for turn:start delivery guard test",
    );
    const openScope = { user: USER, chat: CHAT, session: run1.session, turn: openTurn.id };
    const starts = new TurnStartStore();
    const makeSnap = (): TurnStartSnapshot => ({
      kind: "new",
      speaker: "Player",
      messageRef: null,
      storyTime: null,
      parent: t1.id,
      workflowAsked: null,
      press: null,
      regenerateWords: null,
      asked: [],
      message: "I hold the lantern up.",
      lastReply: null,
      since: [],
      ended: [],
      situations: [],
      promptTokens: 0,
      chatBeforeMessages: 0,
      loreMap: null,
      scene: null,
      heldLoreTexts: [],
    });
    const deps = {
      store: b.turns.store,
      runs: b.turns.runs,
      files: b.turns.files,
      facts: b.turns.env.facts,
      ledger: b.turns.ledger,
      starts,
      harness: () => b.turns.harness,
      kept: async () => [],
      now: () => Date.now(),
      log: b.app.log,
    };

    starts.set(USER, openTurn.id, makeSnap());

    // Preview must resolve `# This turn` WITHOUT setting `delivered = true`.
    const previewOpen = await renderTurnStart(deps, openScope, { id: "preview", definition: STANDING_LEAD }, { task: "", preview: true });
    expect(previewOpen).toContain("# This turn");
    expect(starts.get(USER, openTurn.id)?.delivered).toBe(false);

    // Genuine first delivery on the standing lead's opening stretch delivers and marks `delivered = true`.
    const firstDelivery = await renderTurnStart(deps, openScope, standingRef, { task: "", stretch: { key: STANDING_LEAD, first: false, since: t1.id } });
    expect(firstDelivery).toContain("# This turn");
    expect(starts.get(USER, openTurn.id)?.delivered).toBe(true);

    // Mid-turn wake under the same open turn MUST return `null`.
    const midTurnWake = await renderTurnStart(deps, openScope, standingRef, { task: "", stretch: { key: STANDING_LEAD, first: false, since: t1.id } });
    expect(midTurnWake).toBeNull();

    // Restart + Go on / Resume re-arms `starts.set(...)` on the still-open turn -> delivers `# This turn` again cleanly.
    starts.set(USER, openTurn.id, makeSnap());
    expect(starts.get(USER, openTurn.id)?.delivered).toBe(false);
    const resumedDelivery = await renderTurnStart(deps, openScope, standingRef, { task: "", stretch: { key: STANDING_LEAD, first: false, since: t1.id } });
    expect(resumedDelivery).toContain("# This turn");
    expect(starts.get(USER, openTurn.id)?.delivered).toBe(true);

    // Once a turn has released its reply (like `t1`), even a fresh non-settle snapshot returns `null`.
    starts.set(USER, t1.id, makeSnap());
    const afterRelease = await renderTurnStart(deps, settledScope, standingRef, { task: "", stretch: { key: STANDING_LEAD, first: false, since: t1.id } });
    expect(afterRelease).toBeNull();
  });

  test("Agents-page preview resolves turn:start for the standing author both before and after turns settle", async () => {
    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      answers: [replying("Wren lights the signal flare.")],
    });
    await playsWorld(b, world());

    // Before any turn is played (`scope.turn` undefined): Agents page `given` resolves `turn:start` cleanly.
    const beforeGiven = await b.page<{
      turn: string | null;
      definitions: { name: string; given: { name: string; found: boolean | null; tokens: number | null }[]; missing: string[] }[];
    }>("GET", `/api/v1/chats/${CHAT}/given`);
    expect(beforeGiven.status).toBe(200);
    const authorBefore = beforeGiven.body.definitions.find((d) => d.name === "author");
    expect(authorBefore).toBeDefined();
    const startBefore = authorBefore!.given.find((g) => g.name === "turn:start");
    expect(startBefore?.found).toBe(true);
    expect((startBefore?.tokens ?? 0)).toBeGreaterThan(0);
    expect(authorBefore!.missing).not.toContain("turn:start");

    // Play and settle Turn 1, then inspect Agents page `given` AND `harness.definitions.stack` again.
    const t1 = await play(b, "normal", "I watch the flare arch over the cove.");
    const run1 = b.turns.runs.ofTurn(USER, t1.id)[0]!;

    const afterGiven = await b.page<{
      turn: string | null;
      definitions: { name: string; given: { name: string; found: boolean | null; tokens: number | null }[]; missing: string[] }[];
    }>("GET", `/api/v1/chats/${CHAT}/given`);
    expect(afterGiven.status).toBe(200);
    expect(afterGiven.body.turn).toBe(t1.id);
    const authorAfter = afterGiven.body.definitions.find((d) => d.name === "author");
    expect(authorAfter).toBeDefined();
    const startAfter = authorAfter!.given.find((g) => g.name === "turn:start");
    expect(startAfter?.found).toBe(true);
    expect((startAfter?.tokens ?? 0)).toBeGreaterThan(0);
    expect(authorAfter!.missing).not.toContain("turn:start");

    const stack = await b.turns.harness.definitions.stack({ user: USER, chat: CHAT, session: run1.session, turn: t1.id }, "author");
    expect(stack.length).toBeGreaterThan(0);
  });

  test("Patch 3.2.2.4.03 regressions: real player message vs post-history critical_guidance, 103 KB ended report cap, at_hand.chat, cast.line marks, ruling growth suppression, briefing:lore-map, texts.ts single-read, and near.ts stopword precision", async () => {
    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      global: `turn: { lead: ${STANDING_LEAD} }\ncast:\n  line: true\n`,
      answers: [
        replying("Wren checks the compass glass."),
        replying("A foghorn echoes past the pier."),
      ],
    });
    await playsWorld(b, world());
    await installStandingLead(b);
    attachHarborBook(b);

    // Seed an on-stage principal trusted for `line` replies and an open scene placing them on stage.
    const { addCharacter, castingItemId, setSheetSetting } = await import("../../src/cast/record");
    const wren = await b.app.writes.run((db) => addCharacter(db, USER, CHAT, "Wren Hale", Date.now()), "seeding Wren");
    await b.app.writes.run((db) => setSheetSetting(db, USER, CHAT, wren.id, "line", true, Date.now()), "trusting Wren for line");

    // 1. Real player message vs post-history `<critical_guidance>` preset user block + `briefing:lore-map` on standing-lead turn!
    b.host.presets.set(PRESET, {
      id: PRESET,
      name: "Lamp",
      blocks: [
        { id: "sys", name: "Main", role: "system", content: "You narrate a lighthouse on Gannet Rock." },
        { id: "hist", name: "Chat History", role: "system", content: "", marker: "chat_history" },
        { id: "post", name: "Critical Guidance", role: "user", content: `<critical_guidance>${"Rule text. ".repeat(400)}</critical_guidance>` },
      ],
    });
    const t1 = await play(b, "normal", "I ask Wren about the lantern oil.");
    const req1Full = extractTurnStart(b.model.requests[0] as { messages?: { content?: unknown }[] });
    const saidIdx = req1Full.indexOf("## Said to you since you last worked");
    const req1Start = saidIdx >= 0 ? req1Full.slice(0, saidIdx) : req1Full;
    expect(req1Start).toContain("## The player's message");
    expect(req1Start).toContain("I ask Wren about the lantern oil.");
    expect(req1Start).not.toContain("<critical_guidance>");
    // `at_hand.chat` is ALWAYS emitted when chat has messages, even when `leftOut` is empty!
    expect(req1Start).toContain("`chat_read` reads messages in full, and `chat_search` searches all of it.");

    // 2. `briefing:lore-map` resolves cleanly for `co-writer` (`for: lore`) on a standing-lead turn!
    const run1 = b.turns.runs.ofTurn(USER, t1.id)[0]!;
    const cwGiven = await b.turns.given(
      { user: USER, chat: CHAT, session: run1.session, turn: t1.id },
      { id: "cw-lore-1", definition: "co-writer" },
      ["briefing:lore-map"],
      { task: "Check what the lore says about the headland lantern." },
    );
    const loreMapBlock = cwGiven.find((g) => g.ref === "briefing:lore-map");
    expect(loreMapBlock?.text).toBeTruthy();
    expect(loreMapBlock?.text).toContain("Headland lantern");

    // 3. `since.ended` 103 KB report cap, `cast.line` `line_allowed`, and `ruling` suppressing `cast.growth.proposed`!
    const u = b.turns.store.user(USER);
    const t2Open = await b.app.writes.run(() => {
      const begun = u.beginTurn({ chat: CHAT, kind: "new" });
      u.record({ kind: "turn", turn: begun.id }, [
        { lane: "story", op: "story.write", value: { part: "scene", item: "sc-line-1", value: { title: "Pier", who: ["Wren Hale"], place: "quay" } }, by: "author" },
        { lane: "story", op: "cast.write", value: { character: wren.id, part: "casting", item: castingItemId(wren.id), value: { as: "principal", group: null, parked: false } }, by: "author" },
      ]);
      return begun;
    });
    const hugeReport = "Detailed findings from background indexing pass. ".repeat(2_200); // > 103 KB
    expect(hugeReport.length).toBeGreaterThan(100_000);
    const starts = new TurnStartStore();
    const baseSnap: TurnStartSnapshot = {
      kind: "new",
      speaker: null,
      messageRef: null,
      storyTime: null,
      parent: t1.id,
      workflowAsked: null,
      press: null,
      regenerateWords: null,
      asked: [],
      message: "Check the harbor log.",
      lastReply: null,
      since: [],
      ended: [{ what: "indexer", by: "job-103k", state: "done", report: hugeReport, read: "`job_read` with job-103k" }],
      situations: [],
      promptTokens: 300,
      chatBeforeMessages: 0,
      chatMessages: 4,
      loreMap: null,
      scene: null,
      heldLoreTexts: [],
    };
    starts.set(USER, t2Open.id, baseSnap);
    const startScope = { user: USER, chat: CHAT, session: run1.session, turn: t2Open.id };
    const startDeps = {
      store: b.turns.store,
      runs: b.turns.runs,
      files: b.turns.files,
      facts: {
        defs: () => b.turns.facts.defs(),
        read: async () => ({ "cast.growth.proposed": { count: 1, names: ["Wren Hale"] } }),
      },
      ledger: b.turns.ledger,
      starts,
      harness: () => b.turns.harness,
      kept: () => Promise.resolve([]),
      now: () => Date.now(),
      log: b.app.log,
    };
    const renderedNormal = await renderTurnStart(startDeps, startScope, { id: "a-cap", definition: STANDING_LEAD, key: STANDING_LEAD }, { task: "", preview: true });
    expect(renderedNormal).not.toBeNull();
    expect(renderedNormal!.length).toBeLessThan(6_000);
    expect(renderedNormal).toContain("…");
    expect(renderedNormal).toContain("`job_read` with job-103k");
    expect(renderedNormal).toContain("People on stage whose own words may go out as a `line` reply (cast.line): Wren Hale.");
    expect(renderedNormal).toContain("Growth that a person's own reflection proposed waits for your decision, for Wren Hale.");

    // With `workflowAsked: "ruling"`, `cast.growth.proposed` is suppressed!
    starts.set(USER, t2Open.id, { ...baseSnap, workflowAsked: "ruling" });
    const renderedRuling = await renderTurnStart(startDeps, startScope, { id: "a-rul", definition: STANDING_LEAD, key: STANDING_LEAD }, { task: "", preview: true });
    expect(renderedRuling).not.toContain("Growth that a person's own reflection proposed");

    // 4. `texts.ts` single-read per file (no redundant second `files.read` per path).
    const { guidanceTexts } = await import("../../src/turn/texts");
    const readsByPath = new Map<string, number>();
    const countedFiles = {
      ...b.turns.files,
      read: async (s: Parameters<typeof b.turns.files.read>[0], p: string, opts?: Parameters<typeof b.turns.files.read>[2]) => {
        readsByPath.set(p, (readsByPath.get(p) ?? 0) + 1);
        return await b.turns.files.read(s, p, opts);
      },
    };
    const texts = guidanceTexts(countedFiles, startScope, b.app.log);
    const loadedPrompt = await texts.read("prompts", "engine-answers");
    expect(loadedPrompt).toBeDefined();
    for (const [, count] of readsByPath) expect(count).toBe(1);

    // 5. `near.ts` stopword filtering + top-K cap (<= 12) prevents common words from flooding historical beats.
    const { createNearLook } = await import("../../src/turn/near");
    const beatOps = Array.from({ length: 40 }, (_, i) => ({
      lane: "story" as const,
      op: "story.write",
      value: { part: "beat", item: `bt-noise-${i}`, value: { text: `The sailor and the fisher was in for the wind from the cove number ${i}.` } },
      by: "keeper",
    }));
    await b.app.writes.run(() => {
      u.record({ kind: "turn", turn: t2Open.id }, [
        ...beatOps,
        { lane: "story", op: "story.write", value: { part: "beat", item: "bt-signal", value: { text: "Bram hid the brass astrolabe inside the dry cistern." } }, by: "keeper" },
      ]);
    });
    const nearLook = createNearLook({
      store: b.turns.store,
      loreIndex: { entries: async () => [] },
      lorePorts: { read: async () => [], search: async () => [] },
    });
    const nearRes = await nearLook({
      scope: startScope,
      agent: { id: "keeper-1", definition: "keeper" },
      kind: "thread",
      name: "astrolabe",
      words: "the and with was in for the astrolabe from the pier",
    });
    expect(nearRes.bears.length).toBeLessThanOrEqual(12);
    expect(nearRes.bears[0]?.kind === "story" && nearRes.bears[0].line.includes("astrolabe")).toBe(true);
    expect(nearRes.bears.filter((x) => x.kind === "story" && x.line.includes("number")).length).toBe(0);
  }, 20_000);

  test("Patch 3.2.2.4.04 regression: renderTurnStart bounds 400 player-edit bullets, 65 ended jobs, and 5x3,000-token new lore entries under inline size while writing player-edits.md and preserving failed jobs", async () => {
    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      global: `turn: { lead: ${STANDING_LEAD} }\n`,
      answers: [replying("Wren notes the harbor tide.")],
    });
    await playsWorld(b, world());
    await installStandingLead(b);

    const t1 = await play(b, "normal", "I log the harbor tide.");
    const run1 = b.turns.runs.ofTurn(USER, t1.id)[0]!;
    const u = b.turns.store.user(USER);
    const t2Open = await b.app.writes.run(() => u.beginTurn({ chat: CHAT, kind: "new", on: t1.node }));

    // 400 player-edit items + 2 non-player-edit since items.
    const playerEdits = Array.from({ length: 400 }, (_, i) => ({
      kind: "player-edit" as const,
      text: `Player adjusted lantern marker #${i + 1} along the breakwater ledger.`,
    }));
    const otherSince = [
      { kind: "request" as const, text: "Keep the harbor watch note brief." },
      { kind: "awaiting" as const, text: "Waiting on confirmation for engine staging." },
    ];

    // 65 ended jobs: 2 failed (must be preserved individually) + 63 done across character (plays ...) and indexer with huge reports.
    const hugeJobReport = "Completed full background sweep with detailed observations. ".repeat(15);
    const ended = [
      ...Array.from({ length: 40 }, (_, i) => ({
        what: `character (Harbor Guard ${i + 1})`,
        by: `job-char-${i + 1}`,
        state: "done",
        report: hugeJobReport,
        read: `\`job_read\` with job-char-${i + 1}`,
      })),
      {
        what: "keeper",
        by: "job-fail-1",
        state: "failed",
        report: "Upstream rate limit during keeper pass.",
        read: "`job_read` with job-fail-1",
      },
      ...Array.from({ length: 23 }, (_, i) => ({
        what: "indexer",
        by: `job-idx-${i + 1}`,
        state: "done",
        report: hugeJobReport,
        read: `\`job_read\` with job-idx-${i + 1}`,
      })),
      {
        what: "character (Wren Hale)",
        by: "job-fail-2",
        state: "stopped",
        report: "Stopped before reflection completed.",
        read: "`job_read` with job-fail-2",
      },
    ];
    expect(ended).toHaveLength(65);

    // 5 oversized 3,000-token new lore entries (must overflow to lore.lines) + 1 small 120-token new lore entry (stays whole in lore.new).
    const bigLoreBody = (n: number) =>
      `Gannet Reef Chart ${n} covers the submerged shoals past the outer buoy. ` +
      "Detailed hydrographic sounding notes and seasonal currents along the reef shelf. ".repeat(140);
    const smallLoreBody = "The fog bell tolls every thirty seconds whenever visibility drops below two cables.";
    const loreMap = {
      activated: [
        ...Array.from({ length: 5 }, (_, i) => ({
          id: `e-big-${i + 1}`,
          title: `Reef Chart ${i + 1}`,
          tokens: 3_000,
          whole: bigLoreBody(i + 1),
          text: bigLoreBody(i + 1),
        })),
        {
          id: "e-small-1",
          title: "Fog Bell Protocol",
          tokens: 120,
          whole: smallLoreBody,
          text: smallLoreBody,
        },
      ],
      inPrompt: [
        ...Array.from({ length: 5 }, (_, i) => ({
          id: `e-big-${i + 1}`,
          title: `Reef Chart ${i + 1}`,
          status: "new" as const,
          tokens: 3_000,
          // First entry has an index gist; entries 2-5 are unindexed so they get a collapsed <=180-char preview.
          ...(i === 0 ? { line: "Indexed gist for Reef Chart 1." } : {}),
          ...(i === 1 ? { secrets: [{ id: "sec-reef", holders: ["Wren Hale"] }], notes: [{ turn: 1, note: "Check depth at low tide." }] } : {}),
        })),
        {
          id: "e-small-1",
          title: "Fog Bell Protocol",
          status: "new" as const,
          tokens: 120,
        },
      ],
      notInPrompt: [],
      unindexed: 4,
    };

    const starts = new TurnStartStore();
    starts.set(USER, t2Open.id, {
      kind: "new",
      speaker: null,
      messageRef: null,
      storyTime: null,
      parent: t1.id,
      workflowAsked: null,
      press: null,
      regenerateWords: null,
      asked: [],
      message: "Check the harbor charts and recent edits.",
      lastReply: null,
      since: [...otherSince, ...playerEdits],
      ended,
      situations: [],
      promptTokens: 400,
      chatBeforeMessages: 0,
      chatMessages: 4,
      loreMap: loreMap as unknown as TurnStartSnapshot["loreMap"],
      scene: null,
      heldLoreTexts: [],
    });

    const scope = { user: USER, chat: CHAT, session: run1.session, turn: t2Open.id };
    const places = await b.turns.files.places(scope);
    expect(places.turn).toBeDefined();

    const rendered = await renderTurnStart(
      {
        store: b.turns.store,
        runs: b.turns.runs,
        files: b.turns.files,
        facts: b.turns.env.facts,
        ledger: b.turns.ledger,
        starts,
        harness: () => b.turns.harness,
        kept: async () => [],
        now: () => Date.now(),
        log: b.app.log,
      },
      scope,
      { id: "author-cap-test", definition: STANDING_LEAD, key: STANDING_LEAD },
      { task: "" },
    );

    expect(rendered).not.toBeNull();
    // Stays compact and well under inline size (< 25,000 chars / < 6,500 tokens).
    expect(rendered!.length).toBeLessThan(25_000);
    expect(Math.ceil(rendered!.length / 3.2)).toBeLessThan(6_500);

    // 1. Player edits: summary line + newest 10 inline + non-player-edit items preserved + full 400 written to player-edits.md.
    const editsPath = `${places.turn!}player-edits.md`;
    expect(rendered).toContain(`390 earlier player edits before this turn (400 in all): \`${editsPath}\`.`);
    expect(rendered).toContain("Keep the harbor watch note brief.");
    expect(rendered).toContain("Waiting on confirmation for engine staging.");
    expect(rendered).toContain("Player adjusted lantern marker #400 along the breakwater ledger.");
    expect(rendered).toContain("Player adjusted lantern marker #391 along the breakwater ledger.");
    expect(rendered).not.toContain("Player adjusted lantern marker #390 along the breakwater ledger.");
    const editsFile = await b.turns.files.read(scope, editsPath);
    expect(editsFile.status).toBe("read");
    if (editsFile.status === "read") {
      expect(editsFile.text).toContain("- Player adjusted lantern marker #1 along the breakwater ledger.");
      expect(editsFile.text).toContain("- Player adjusted lantern marker #400 along the breakwater ledger.");
      expect(editsFile.text.trim().split("\n")).toHaveLength(400);
    }

    // 2. Ended jobs: both non-done jobs preserved individually + older done jobs grouped by base agent name without inline reports.
    expect(rendered).toContain("keeper (job-fail-1): failed");
    expect(rendered).toContain("character (Wren Hale) (job-fail-2): stopped");
    expect(rendered).toContain("40 earlier character jobs: done");
    expect(rendered).toContain("15 earlier indexer jobs: done");
    expect(rendered).not.toContain("job-char-1");
    expect(rendered).toContain("job-idx-23");

    // 3. New lore token budget: small entry stays whole in lore.new; 5x3,000-token entries move to lore.lines with gist/preview/secrets/notes.
    expect(rendered).toContain("### New or changed this turn, whole");
    expect(rendered).toContain("#### [e-small-1] Fog Bell Protocol");
    expect(rendered).toContain(smallLoreBody);
    expect(rendered).toContain("### Every other entry in play, a line each");
    expect(rendered).not.toContain("#### [e-big-1] Reef Chart 1");
    expect(rendered).toContain("- [e-big-1] Reef Chart 1, 3000 tokens: Indexed gist for Reef Chart 1.");
    expect(rendered).toContain("- [e-big-2] Reef Chart 2, 3000 tokens: Gannet Reef Chart 2 covers the submerged shoals past the outer buoy.");
    expect(rendered).toContain("Secret sec-reef, held by Wren Hale.");
    expect(rendered).toContain("Your note on turn 1: Check depth at low tide.");
  }, 20_000);
});
