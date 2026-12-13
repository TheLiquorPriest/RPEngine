// Reply parts, streaming, whole-reply hold, restart open vs owed, stop/pause by turn tag, and
// narrator secret rules across every writer of the telling (patch 4.01 task 4.59, `RPEngine#6`):
//   - `reply.wholeHoldSeconds` setting (default 540, advice > 590, exact §4.2 words) and the
//     Settings page note beside stream / hold settings (§5.1 line 602).
//   - Two-part reply (`write_reply` + `reply_release` part 1 + part 2):
//     * `reply:part(p1)` lays p1's beats, mark, Author amendment, hour from `turn.hoursWindow`,
//       table by name with tokens, told settled text from `turn.toldWindow`, promised place lines,
//       and each speaking/acting person's speech voice once, plus `played_for`;
//     * `reply:part(p2)` lays ONLY p2's beats (excluding p1's beats automatically);
//     * folder-definition narrator is not laid Lumiverse's whole prompt at every part;
//     * streaming delivers released parts in order.
//   - Non-streaming (`whole: true`) hold (`reply.wholeHoldSeconds`):
//     * finishes whole when completed in time (no `reply_held` line);
//     * when hold expires AFTER part 1 released while part 2 is still at work, sends part 1 +
//       `notices.md` `reply_held`, leaves the background turn running to finish, and Go on brings
//       the remaining parts.
//   - Restart with an open turn marks it `interrupted` + `turn_halted` and Go on resumes it,
//     whereas post-release owed work continues automatically across restart without marking the
//     replied turn interrupted or halted.
//   - Pause/resume and stop by turn tag (`POST /turns/:turn/stop?only=owed` vs whole turn), and
//     swiping a turn stops all running pieces of the displaced turn including post-reply owed work.
//   - `secrets.narrator.knowledge` (`"pov"` / `"scene"`) and `secrets.narrator.secrets` (`"omit"` /
//     `"marked"`) block hidden world & book lore and secret marks across every writer of the
//     telling: narrator, direct-reply Author, and a played character writing a reply part (while
//     leaving GM/keeper omniscient and allowing a character to read their own secret in normal play).
// Every name is invented.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { VNode } from "preact";
import type { JsonObject } from "rp-harness/contract";
import { type Answer, gate } from "rp-harness/testing/rig";
import { groupOf } from "../../src/app/setting-list";
import { addCharacter, setSheetSetting } from "../../src/cast/record";
import type { ApiRoutes, SettingView, SettingsReply } from "../../src/shared/api";
import type { WorldDoc } from "../../src/shared/world";
import { wholeFilesKvKey } from "../../src/shared/state-view";
import { NO_SESSION, TURN_DEFAULTS, TURN_SETTINGS } from "../../src/turn";
import { detectWholeFiles, wholeFileSignature } from "../../src/turn/whole-files";
import { SettingsView } from "../../src/ui/pages/settings";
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
const calls = (...items: { call: string; args: JsonObject; id: string }[]): ReplyValue => ({ pieces: items });
const words = (text: string): ReplyValue => ({ pieces: [{ text }] });
const reqText = (request: unknown): string => JSON.stringify(request).replaceAll("\\n", "\n");
const routeAnswers = (fn: (req: Parameters<Extract<Answer, Function>>[0]) => Answer, count = 24): Answer[] =>
  Array.from({ length: count }, (): Answer => (req, callInfo) => {
    const out = fn(req);
    return typeof out === "function" ? out(req, callInfo) : out;
  });
const sessionOf = (b: TurnBed, turnId: string): string => b.turns.runs.ofTurn(USER, turnId)[0]!.session;

/** Installs folder definitions for a standing `storyteller` lead and a folder `narrator` using `reply:part`. */
async function installPartWriterCompany(b: TurnBed): Promise<void> {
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
    "storyteller",
    ['description: "Standing Author for 4.59 tests."', 'tier: "top"', 'lane: "none"', "standing: true", "hearsAtWork: true", "enabled: true", 'writer: "prose"'],
    ["reads:", '  "*": "off"', "given:", '  "*": "off"', '  "turn:start": "on"', "as:", "  session:", "    prompt:", '      system-prompt: "on"'],
    ["tools:", '  window: "held"', '  window_write: "held"', '  write_reply: "held"', '  reply_release: "held"', '  cast_update: "held"', '  say: "held"'],
    ["speak:", '  "*": "yes"', "start:", '  "*": "yes"', "windows:", '  outline: "write"', '  reply: "write"', '  "*": "write"', "reply:", '  mend: "yes"', '  release: "yes"', "records:", '  story: "yes"', '  world: "yes"', '  cast: "yes"'],
    "You are the standing Storyteller.",
  );

  await writeFolderAgent(
    "prose",
    ['description: "Folder Narrator for 4.59 tests."', 'tier: "staff"', 'lane: "prose"', "standing: false", "enabled: true"],
    [
      "reads:",
      '  "*": "off"',
      "given:",
      '  "*": "off"',
      '  "prompt:kind(instructions)": "on"',
      '  "prompt:kind(style)": "on"',
      '  "reply:part": "on"',
    ],
    ["tools:", '  lore_read: "held"', '  lore_search: "held"', '  window: "held"'],
    ["windows:", '  "*": "read"'],
    "You are the folder Narrator. Write crisp prose for the given part.",
  );
}

/** Installs standing `keeper` override and pre-accepts whole-file gate for owed-work tests. */
async function installOwedCompany(b: TurnBed): Promise<void> {
  const dir = join(b.app.paths.files, ".agents", "storyteller");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "agent.yml"), 'description: "Standing Author."\ntier: "top"\nlane: "none"\nstanding: true\nhearsAtWork: true\nenabled: true\n', "utf8");
  await writeFile(join(dir, "context.yml"), 'reads:\n  "*": "off"\ngiven:\n  "*": "off"\n  "turn:start": "on"\nas:\n  session:\n    prompt:\n      system-prompt: "on"\n', "utf8");
  await writeFile(join(dir, "tools.yml"), 'tools:\n  story_record: "held"\n  window: "held"\n', "utf8");
  await writeFile(join(dir, "permissions.yml"), 'speak:\n  "*": "yes"\nstart:\n  "*": "yes"\nwindows:\n  "*": "write"\nrecords:\n  story: "yes"\n  world: "yes"\n  cast: "yes"\n', "utf8");
  await writeFile(join(dir, "system-prompt.md"), "You are the standing Author. Reply inside <reply>...</reply> tags.\n", "utf8");

  await writeFile(
    join(b.app.paths.files, ".agents", "keeper.md"),
    '---\ndescription: "Standing Keeper."\ntier: head\nlane: record\nstanding: true\ntools: [story_record, window]\ngiven: ["turn:owed(story)"]\npurposes:\n  owed: ["turn:owed(story)"]\n---\nYou are the standing Keeper.\n',
    "utf8",
  );
  const defs = await b.turns.harness.definitions.list({ user: USER, chat: CHAT, session: NO_SESSION });
  const items = detectWholeFiles(defs);
  if (items.length > 0) {
    await b.app.writes.run((db) => {
      db.run("INSERT OR REPLACE INTO kv (user, key, value) VALUES (?, ?, ?)", [
        USER,
        wholeFilesKvKey("accepted", CHAT),
        JSON.stringify({ signature: wholeFileSignature(items), choice: "play_as_is", at: Date.now() }),
      ]);
    }, "accepting test whole-file overrides for 4.59");
  }
}

describe("reply.wholeHoldSeconds setting and Settings page note (4.59 (b), §4.2, §5.1)", () => {
  test("reply.wholeHoldSeconds defaults to 540, carries advice above 590, and SettingsView renders the exact §5.1 note beside stream/hold settings", () => {
    const def = TURN_SETTINGS.find((s) => s.key === "reply.wholeHoldSeconds");
    expect(def).toBeDefined();
    expect(def!.default).toBe(540);
    expect(TURN_DEFAULTS.wholeHoldSeconds).toBe(540);
    expect(def!.name).toBe("A reply asked for whole: how long the chat is held");
    expect(def!.about).toBe(
      "For a chat set to receive its reply whole and not as a stream: the seconds after which RPE ends the generation with one line saying the turn is still at work. The turn goes on, and Go on, on the turn's page, brings the reply. Lumiverse ends a generation that has shown nothing for ten minutes, so a value past 600 means nothing.",
    );
    expect(def!.advice).toEqual([
      {
        above: 590,
        says: "Lumiverse ends a generation that has shown nothing for ten minutes. At this value its own limit comes first, and the reply is lost to it.",
      },
    ]);
    expect(groupOf(def!)).toMatchObject({ group: "The reply", section: "Turns and replies" });

    const makeSetting = (key: string, name: string, value: number | boolean): SettingView => ({
      key,
      pattern: key,
      name,
      about: def!.about,
      section: "Turns and replies",
      group: "The reply",
      effect: "turn",
      effectWords: "from the next turn",
      takes: typeof value === "number" ? { type: "number", least: 1 } : { type: "yesNo" },
      takesWords: typeof value === "number" ? "a number" : "yes or no",
      orNone: false,
      none: null,
      unset: null,
      unit: typeof value === "number" ? "seconds" : null,
      default: value,
      value,
      from: "shipped",
      file: null,
      joined: false,
      levels: ["shipped", "global", "chat"],
      set: [],
      passed: null,
      advice: [],
      row: null,
    });
    const reply: SettingsReply = {
      chat: CHAT,
      sections: [{ title: "Turns and replies", about: "Turns and replies." }],
      settings: [
        makeSetting("reply.releaseParts", "Release a reply part by part", false),
        makeSetting("reply.wholeHoldSeconds", def!.name, 540),
      ],
      files: [],
      facts: [],
      unread: [],
    };
    const collectText = (node: unknown): string => {
      if (node === null || node === undefined || typeof node === "boolean") return "";
      if (typeof node === "string" || typeof node === "number") return String(node);
      if (Array.isArray(node)) return node.map(collectText).join(" ");
      if (typeof node === "object" && "type" in node && "props" in node) {
        const vn = node as VNode<Record<string, unknown>>;
        if (typeof vn.type === "function") {
          const fn = vn.type as (props: Record<string, unknown>) => unknown;
          try {
            return collectText(fn(vn.props));
          } catch {
            // Stateful child components (like SettingRow with useState) carry `aside` directly on their props!
            return collectText(vn.props.aside) + " " + collectText(vn.props.children);
          }
        }
        return collectText(vn.props.children);
      }
      return "";
    };
    const rendered = collectText(
      SettingsView({
        chat: CHAT,
        shown: { reply, loading: false, problem: null, busy: null, refusal: null },
        level: "chat",
        onLevel: () => undefined,
        query: "",
        onQuery: () => undefined,
        changedOnly: false,
        onChangedOnly: () => undefined,
        section: "Turns and replies",
        onSection: () => undefined,
        openKey: null,
        connections: [],
        definitions: [],
        books: null,
        switches: null,
        switchesProblem: null,
        onWrite: () => undefined,
        onTakeAway: () => undefined,
        onGo: () => undefined,
      }),
    );
    expect(rendered).toContain("With streaming off, a reply that takes longer than the hold arrives by Go on, on the turn's page.");
  });
});

describe("Two-part reply, reply:part(<part>) view, and streaming in order (4.59 (a), (b))", () => {
  test(
    "reply:part(p1) lays beats, amendment, hour, table window + tokens, told settled text, person voice once, and played_for; reply:part(p2) excludes p1's beats; folder narrator is not laid the whole chat history; parts stream in order",
    async () => {
      let authorStep = 0;
      let narratorStep = 0;
      const b = await bed({
        contextWindow: AUTHOR_WINDOW,
        global: "turn:\n  lead: storyteller\nreply:\n  releaseParts: true\n",
        answers: routeAnswers((req) => {
          const text = reqText(req);
          if (text.includes("You are the folder Narrator.")) {
            narratorStep += 1;
            if (narratorStep === 1) return words("Part one: Bram bars the storm shutter while the lamp groans.");
            return words("Part two: Wren answers from the stone landing.");
          }
          authorStep += 1;
          if (authorStep === 1) {
            return calls(
              {
                call: "cast_update",
                args: {
                  operations: [
                    { op: "cast", who: "Bram", as: "principal", person: "p-bram" },
                    { op: "base", who: "Bram", lines: "Short clipped sentences, sea salt in every phrase." },
                    { op: "cast", who: "Wren", as: "principal", person: "p-wren" },
                    { op: "base", who: "Wren", lines: "Quiet and measured, never wastes a syllable." },
                  ],
                },
                id: "cu-1",
              },
              {
                call: "window",
                args: {
                  make: {
                    name: "outline",
                    life: "turn",
                    parts: [
                      { name: "b01", text: "told\n@character:Bram checks the brass bar." },
                      { name: "b02", text: "campfire\n@character:Bram argues at play/pier." },
                      { name: "b03", text: "asked\n@character:Wren answers from the landing." },
                    ],
                  },
                },
                id: "w-out",
              },
              {
                call: "window",
                args: { make: { name: "sandbox", life: "turn", parts: [{ name: "b01", text: "19:40, squall line off the headland, lamp lit." }] } },
                id: "w-hours",
              },
              {
                call: "window",
                args: { make: { name: "told", life: "turn", parts: [{ name: "b01", text: "Bram drove the brass bar home and latched the lower shutter." }] } },
                id: "w-told",
              },
              {
                call: "window",
                args: { make: { name: "play/pier", life: "turn", parts: [{ name: "exchange", text: "Bram: Tie the skiff twice before the tide turns." }] } },
                id: "w-table",
              },
            );
          }
          if (authorStep === 2) {
            // Amend b01 so versions.length > 1 with reason, then call write_reply for p1 (`beats: ["b01", "b02"]`).
            return calls(
              { call: "window", args: { lock: { name: "outline", part: "b01" } }, id: "w-lock" },
              {
                call: "window_write",
                args: { window: "outline", part: "b01", text: "told\n@character:Bram checks the brass bar and bolts the storm shutter.", reason: "The gale already reached the sill." },
                id: "w-amend",
              },
              { call: "write_reply", args: { part: "p1", beats: ["b01", "b02"], brief: "Tell part one." }, id: "wr-1" },
            );
          }
          if (authorStep === 3) {
            // Stream part 1 via reply_release(through: "p1"), then start part 2 omitting `beats`!
            return calls(
              { call: "reply_release", args: { through: "p1" }, id: "rr-1" },
              { call: "write_reply", args: { part: "p2", brief: "Tell part two." }, id: "wr-2" },
            );
          }
          if (authorStep === 4) {
            return call("reply_release", {}, "rr-2");
          }
          return words("Done.");
        }),
      });
      await playsWorld(b, world());
      await installPartWriterCompany(b);

      b.host.send(CHAT, "I brace against the railing.");
      const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
      expect(gen.error).toBeNull();
      const turn = await settledTurn(b, gen.generationId!);

      // Streamed joined reply contains part 1 then part 2 in order!
      const savedReply = gen.reply?.content ?? "";
      const idx1 = savedReply.indexOf("Part one: Bram bars the storm shutter while the lamp groans.");
      const idx2 = savedReply.indexOf("Part two: Wren answers from the stone landing.");
      expect(idx1).toBeGreaterThan(-1);
      expect(idx2).toBeGreaterThan(idx1);

      const narratorReqs = b.model.requests.filter((r) => reqText(r).includes("You are the folder Narrator."));
      expect(narratorReqs.length).toBe(2);

      // Part 1 request checks:
      const p1Text = reqText(narratorReqs[0]);
      expect(p1Text).toContain("## What the part p1 stands on");
      expect(p1Text).toContain("### b01 (told)");
      expect(p1Text).toContain("Amended by the Author: The gale already reached the sill.");
      expect(p1Text).toContain("Its hour, as the GM wrote it down: 19:40, squall line off the headland, lamp lit.");
      expect(p1Text).toContain("Told and not played. What was settled for each (window:told):");
      expect(p1Text).toContain("Bram drove the brass bar home and latched the lower shutter.");
      expect(p1Text).toContain("### b02 (campfire)");
      expect(p1Text).toContain("No hour was written down for it.");
      expect(p1Text).toContain("Played at the table window:play/pier");
      expect(p1Text).toContain("### How Bram speaks");
      expect(p1Text).toContain("Short clipped sentences, sea salt in every phrase.");
      // Bram's voice appears ONCE even though Bram is in both b01 and b02!
      expect(p1Text.split("### How Bram speaks").length - 1).toBe(1);
      // Folder narrator does NOT receive the whole chat history prompt in its messages at every part!
      const p1MessagesText = JSON.stringify(narratorReqs[0]!.messages).replaceAll("\\n", "\n");
      expect(p1MessagesText).not.toContain("I brace against the railing.");

      // Part 2's own `reply:part(p2)` section: ONLY b03, NEVER b01 or b02 again!
      const p2Text = reqText(narratorReqs[1]);
      const p2Start = p2Text.indexOf("## What the part p2 stands on");
      expect(p2Start).toBeGreaterThan(-1);
      const p2Section = p2Text.slice(p2Start);
      expect(p2Section).toContain("### b03 (asked)");
      expect(p2Section).toContain("Asked alone: Wren, whose answer is attached to the brief by name.");
      expect(p2Section).toContain("### How Wren speaks");
      expect(p2Section).not.toContain("### b01");
      expect(p2Section).not.toContain("### b02");

      // Also verify `played_for` (4.73 seam) renders cleanly on `reply:part(p2)` once recorded!
      await b.turns.ledger.setUserCharacterPlay(USER, turn.id, "p2", "Wren");
      const { renderReplyPart } = await import("../../src/turn/part-view");
      const renderedP2 = await renderReplyPart(
        { store: b.turns.store, files: b.turns.files, ledger: b.turns.ledger, windows: () => b.turns.harness.windows, log: b.app.log },
        { user: USER, chat: CHAT, session: sessionOf(b, turn.id), turn: turn.id },
        { id: "prose", definition: "prose" },
        "p2",
        { task: "Check played_for", preview: true },
      );
      expect(renderedP2).toContain("Played for the player's character by their understudy in this part: what Wren says and does at the table beyond the player's own words.");
    },
    20_000,
  );
});

describe("Non-streaming whole-reply hold with reply_held and Go on (4.59 (b))", () => {
  test(
    "when streaming is off and reply.wholeHoldSeconds expires after part 1 released while part 2 is still at work, ends generation with part 1 + reply_held while turn finishes in background, and Go on brings part 2",
    async () => {
      const part2Gate = gate();
      let authorStep = 0;
      let narratorStep = 0;
      const b = await bed({
        contextWindow: AUTHOR_WINDOW,
        global: "turn:\n  lead: storyteller\nreply:\n  releaseParts: true\n  wholeHoldSeconds: 3\n",
        answers: routeAnswers((req) => {
          const text = reqText(req);
          if (text.includes("You are the folder Narrator.")) {
            narratorStep += 1;
            if (narratorStep === 1) return words("First half at the sea wall.");
            return { pieces: [{ hold: part2Gate }, { text: "Second half under the beacon." }] };
          }
          authorStep += 1;
          if (authorStep === 1) {
            return call("write_reply", { part: "p1", brief: "Write part 1." }, "wr-h1");
          }
          if (authorStep === 2) {
            return calls(
              { call: "reply_release", args: { through: "p1" }, id: "rr-h1" },
              { call: "write_reply", args: { part: "p2", brief: "Write part 2." }, id: "wr-h2" },
            );
          }
          if (authorStep === 3) {
            return call("reply_release", {}, "rr-h2");
          }
          return words("Done.");
        }),
      });
      await playsWorld(b, world());
      await installPartWriterCompany(b);
      b.db.run("INSERT INTO settings (key, value, user_id) VALUES (?, ?, ?)", "activeLoomPresetId", JSON.stringify(PRESET), USER);

      // Force whole (non-streaming) request as Lumiverse sends with streaming off.
      const play = b.turns.lane.play.bind(b.turns.lane);
      b.turns.lane.play = (turn, out, signal) => play({ ...turn, whole: true }, out, signal);

      b.host.send(CHAT, "I walk along the sea wall.");
      const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
      expect(gen.error).toBeNull();
      const firstShown = gen.reply?.content ?? "";
      expect(firstShown).toContain("First half at the sea wall.");
      expect(firstShown).toContain("(The turn is still at work on the rest of this reply. Go on brings it.)");

      // Background turn is STILL running (not aborted!) waiting on part2Gate!
      const run = b.turns.runs.byGeneration(USER, gen.generationId!);
      expect(run).not.toBeNull();
      expect(b.turns.runs.ofChat(USER, CHAT).length).toBeGreaterThan(0);

      // Release part 2 -> background turn finishes cleanly and keeps the rest for Go on!
      part2Gate.open();
      await b.until("background turn to finish after reply_held", () => b.turns.runs.ofChat(USER, CHAT).length === 0);

      const halted = await b.turns.lane.halted(USER, CHAT, run!.turn);
      expect(halted.length).toBe(1);

      // Go on brings the rest!
      const goRes = await b.page<ApiRoutes["POST /api/v1/chats/:chat/turns/:turn/go-on"]["reply"]>(
        "POST",
        `/api/v1/chats/${CHAT}/turns/${run!.turn}/go-on`,
        {},
      );
      expect(goRes.status).toBe(200);
      if (!("started" in goRes.body)) throw new Error(`go-on refused: ${JSON.stringify(goRes.body)}`);
      await b.until("Go on message to carry second half", () => {
        const msg = b.host.chats.get(CHAT)?.messages.at(-1);
        return msg?.content.includes("Second half under the beacon.") ? msg : null;
      });
    },
    20_000,
  );

  test(
    "when streaming is off and all parts finish before reply.wholeHoldSeconds, sends the full reply whole without reply_held",
    async () => {
      let authorStep = 0;
      let narratorStep = 0;
      const b = await bed({
        contextWindow: AUTHOR_WINDOW,
        global: "turn:\n  lead: storyteller\nreply:\n  releaseParts: true\n  wholeHoldSeconds: 30\n",
        answers: routeAnswers((req) => {
          const text = reqText(req);
          if (text.includes("You are the folder Narrator.")) {
            narratorStep += 1;
            if (narratorStep === 1) return words("Whole part one on the pier.");
            return words("Whole part two at the lantern.");
          }
          authorStep += 1;
          if (authorStep === 1) return call("write_reply", { part: "p1", brief: "Write part 1." }, "wr-w1");
          if (authorStep === 2) {
            return calls(
              { call: "reply_release", args: { through: "p1" }, id: "rr-w1" },
              { call: "write_reply", args: { part: "p2", brief: "Write part 2." }, id: "wr-w2" },
            );
          }
          if (authorStep === 3) return call("reply_release", {}, "rr-w2");
          return words("Done.");
        }),
      });
      await playsWorld(b, world());
      await installPartWriterCompany(b);

      const play = b.turns.lane.play.bind(b.turns.lane);
      b.turns.lane.play = (turn, out, signal) => play({ ...turn, whole: true }, out, signal);

      b.host.send(CHAT, "I wait for the whole letter.");
      const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
      expect(gen.error).toBeNull();
      const shown = gen.reply?.content ?? "";
      expect(shown).toContain("Whole part one on the pier.");
      expect(shown).toContain("Whole part two at the lantern.");
      expect(shown).not.toContain("still at work on the rest of this reply");
    },
    20_000,
  );
});

describe("Restart open turn vs post-release owed work (4.59 (c))", () => {
  test(
    "owed work on an already-released turn continues automatically across restart without marking the turn interrupted or halted",
    async () => {
      const keeperHold = gate();
      let keeperCalls = 0;
      const b = await bed({
        contextWindow: AUTHOR_WINDOW,
        global: "turn:\n  lead: storyteller\noffscreen:\n  on: false\n",
        answers: routeAnswers((req) => {
          const text = reqText(req);
          if (text.includes("You are the standing Keeper.")) {
            keeperCalls += 1;
            if (keeperCalls === 1) return { pieces: [{ hold: keeperHold }, { text: "Recorded after restart." }] };
            return words("Recorded cleanly after restart.");
          }
          return replying("The foghorn sounds across the harbor.");
        }),
      });
      await playsWorld(b, world());
      await installOwedCompany(b);

      b.host.send(CHAT, "I listen to the foghorn.");
      const gen1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
      expect(gen1.error).toBeNull();
      const turn1 = await settledTurn(b, gen1.generationId!);

      // Start a post-release owed job on turn1, wait until it enters its call, then restart RPE!
      const owed = await b.turns.harness.jobs.owe(
        { user: USER, chat: CHAT, session: sessionOf(b, turn1.id), turn: turn1.id },
        { agent: "keeper", brief: "Record turn 1.", for: "owed" },
      );
      expect("id" in owed).toBe(true);
      const jobId = (owed as { id: string }).id;
      await b.until("keeper owed job entered call", () => keeperCalls === 1);

      await b.restart();
      // Open gate in case anything waits; the restarted durable job runs its fresh call and finishes `done` automatically!
      keeperHold.open();

      await b.until("owed job resumes automatically and finishes done", async () => (await b.turns.harness.jobs.get(USER, jobId))?.state === "done");
      // The already-replied turn MUST NOT be marked interrupted or placed in turn_halted!
      expect(b.turns.marks.ofTurn(USER, turn1.id).some((m) => m.kind === "interrupted")).toBe(false);
      expect(await b.turns.lane.halted(USER, CHAT, turn1.id)).toEqual([]);
    },
    20_000,
  );
});

describe("Stop/pause by turn tag (only=owed vs whole) and swipe full stop (4.59 (d))", () => {
  test(
    "POST /turns/:turn/stop?only=owed stops only post-reply owed work, pause/resume route by turn tag, and swiping a turn stops its running owed job immediately",
    async () => {
      const owedHold1 = gate();
      const owedHold2 = gate();
      let keeperCalls = 0;
      let authorCalls = 0;
      const b = await bed({
        contextWindow: AUTHOR_WINDOW,
        global: "turn:\n  lead: storyteller\n  onNextMessage: go on\noffscreen:\n  on: false\n",
        answers: routeAnswers((req) => {
          const text = reqText(req);
          if (text.includes("You are the standing Keeper.")) {
            keeperCalls += 1;
            if (keeperCalls === 1) return { pieces: [{ hold: owedHold1 }, { text: "Owed 1 done." }] };
            return { pieces: [{ hold: owedHold2 }, { text: "Owed 2 done." }] };
          }
          authorCalls += 1;
          if (authorCalls === 1) return replying("Turn one reply at the pier.");
          return replying("Swiped reply at the pier.");
        }),
      });
      await playsWorld(b, world());
      await installOwedCompany(b);

      b.host.send(CHAT, "I walk to the pier.");
      const gen1 = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
      expect(gen1.error).toBeNull();
      const turn1 = await settledTurn(b, gen1.generationId!);

      // 1. Start owed job 1 on turn1 -> test pause/resume by turn tag + stop?only=owed!
      const owed1 = await b.turns.harness.jobs.owe(
        { user: USER, chat: CHAT, session: sessionOf(b, turn1.id), turn: turn1.id },
        { agent: "keeper", brief: "Record turn 1 (first).", for: "owed" },
      );
      expect("id" in owed1).toBe(true);
      const job1Id = (owed1 as { id: string }).id;
      await b.until("owed job 1 running", async () => (await b.turns.harness.jobs.get(USER, job1Id))?.state === "running");

      const pauseRes = await b.page<{ done: boolean }>("POST", `/api/v1/chats/${CHAT}/turns/${turn1.id}/pause`);
      expect(pauseRes).toEqual({ status: 200, body: { done: true } });
      const statePaused = await b.page<{ running: boolean; paused: boolean }>("GET", `/api/v1/chats/${CHAT}/turns/${turn1.id}/live`);
      expect(statePaused.status).toBe(200);
      expect(statePaused.body.running).toBe(true);
      expect(statePaused.body.paused).toBe(true);

      const resumeRes = await b.page<{ done: boolean }>("POST", `/api/v1/chats/${CHAT}/turns/${turn1.id}/resume`);
      expect(resumeRes).toEqual({ status: 200, body: { done: true } });

      const stopOwedRes = await b.page<{ stopped: boolean }>("POST", `/api/v1/chats/${CHAT}/turns/${turn1.id}/stop?only=owed`);
      expect(stopOwedRes).toEqual({ status: 200, body: { stopped: true } });
      owedHold1.open();
      await b.until("owed job 1 cancelled", async () => (await b.turns.harness.jobs.get(USER, job1Id))?.state === "cancelled");

      // 2. Start owed job 2 on turn1, then SWIPE turn1's message -> `#cancel` MUST stop owed job 2 immediately!
      const owed2 = await b.turns.harness.jobs.owe(
        { user: USER, chat: CHAT, session: sessionOf(b, turn1.id), turn: turn1.id },
        { agent: "keeper", brief: "Record turn 1 (second).", for: "owed" },
      );
      expect("id" in owed2).toBe(true);
      const job2Id = (owed2 as { id: string }).id;
      await b.until("owed job 2 running", async () => (await b.turns.harness.jobs.get(USER, job2Id))?.state === "running");

      const swipeGen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET, type: "swipe", message: turn1.message! });
      expect(swipeGen.error).toBeNull();
      owedHold2.open();
      await b.until("owed job 2 stopped by swipe", async () => {
        const st = (await b.turns.harness.jobs.get(USER, job2Id))?.state;
        return st === "cancelled" || st === "off-path";
      });
    },
    20_000,
  );
});

describe("Narrator secret rules across every writer of the telling (4.59 (e)/(f))", () => {
  function secretWorld(): WorldDoc {
    const base = world();
    const lore = {
      ...base.lore,
      "pub-beacon": {
        id: "pub-beacon",
        title: "The Beacon Lens",
        content: "The Fresnel lens turns every twenty seconds over Gannet Rock.",
        keys: ["beacon", "lens"],
        links: [],
        visibility: "public" as const,
      },
      "sec-smuggler": {
        id: "sec-smuggler",
        title: "Smuggler Cove Ledger",
        content: "Bram hid the contraband manifest inside the third cistern under the jetty.",
        keys: ["smuggler", "cistern", "manifest"],
        links: [],
        secret: true,
        holders: ["bram"],
      },
    };
    return { ...base, pov: "wren", lore };
  }

  test(
    "secrets.narrator.secrets: omit and secrets.narrator.knowledge: pov block hidden world & book secrets for narrator, direct-reply author, and a played character writing a reply part, while GM still sees them and the character still sees their own secret in normal play",
    async () => {
      const b = await bed({
        contextWindow: AUTHOR_WINDOW,
        global: "turn:\n  lead: storyteller\nsecrets:\n  narrator:\n    knowledge: pov\n    secrets: omit\ncast:\n  line: true\n",
        answers: [replying("The lamp turns quietly.")],
      });
      await installOwedCompany(b);
      // Add a Lumiverse lore book with both an inline secret mark and a whole-entry secret kept from Wren (known to Bram).
      const bookId = "book-gannet";
      b.db.run("INSERT INTO world_books (id, name, user_id) VALUES (?, ?, ?)", bookId, "Gannet Lore", USER);
      b.db.run(
        "INSERT INTO world_book_entries (id, world_book_id, uid, key, keysecondary, content, comment, disabled, constant) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0)",
        "entry-mixed",
        bookId,
        "1",
        JSON.stringify(["watchtower", "clapper", "bell"]),
        JSON.stringify([]),
        "The watchtower bell rings at dusk.\n{{// Secret (known to Bram): Bram sabotaged the bell clapper last winter.}}",
        "Harbor Watch",
      );
      b.db.run(
        "INSERT INTO world_book_entries (id, world_book_id, uid, key, keysecondary, content, comment, disabled, constant) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0)",
        "entry-whole-secret",
        bookId,
        "2",
        JSON.stringify(["vault", "7741"]),
        JSON.stringify([]),
        "{{// Secret (known to Bram): Only Bram knows the vault code 7741 behind the cistern.}}",
        "Cistern Vault",
      );
      b.db.run("UPDATE chats SET metadata = ? WHERE id = ?", JSON.stringify({ chat_world_book_ids: [bookId] }), CHAT);
      await playsWorld(b, secretWorld());

      // Seed cast record for Bram so Bram can be resolved by plays = bram.id.
      const bram = await b.app.writes.run((db) => addCharacter(db, USER, CHAT, "Bram", Date.now(), "bram"), "seeding cast Bram");

      b.host.send(CHAT, "I look out at the harbor.");
      const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
      expect(gen.error).toBeNull();
      const turn = await settledTurn(b, gen.generationId!);
      const scope = { user: USER, chat: CHAT, session: sessionOf(b, turn.id), turn: turn.id };

      // Discover entry ids from catalog.
      const cat = await b.turns.lore.catalog({ user: USER, chat: CHAT, turn: turn.id });
      const pubId = cat.find((e) => e.title === "The Beacon Lens")!.id;
      const worldSecretId = cat.find((e) => e.title === "Smuggler Cove Ledger")!.id;
      const mixedBookId = cat.find((e) => e.title === "Harbor Watch")!.id;
      const wholeSecretBookId = cat.find((e) => e.title === "Cistern Vault")!.id;
      const allIds = [pubId, worldSecretId, mixedBookId, wholeSecretBookId];

      const lorePort = b.turns.env.lore;

      // 1. GM (NOT writing the telling!) still reads EVERY secret and finds it via search!
      const gmRead = await lorePort.read(scope, allIds, { id: "gm-1", definition: "gm" });
      expect(gmRead.map((e) => e.id)).toEqual(allIds);
      expect(gmRead.find((e) => e.id === mixedBookId)!.text).toContain("sabotaged the bell clapper");
      const gmSearch = await lorePort.search(scope, { text: "cistern manifest" }, { id: "gm-1", definition: "gm" });
      expect(gmSearch.some((h) => h.id === worldSecretId)).toBe(true);

      // 2. Narrator ALWAYS obeys `secrets.narrator.knowledge: pov` + `secrets.narrator.secrets: omit`!
      const narRead = await lorePort.read(scope, allIds, { id: "nar-1", definition: "narrator" });
      expect(narRead.map((e) => e.id)).toEqual([pubId, mixedBookId]);
      expect(narRead.find((e) => e.id === mixedBookId)!.text).toContain("The watchtower bell rings at dusk.");
      expect(narRead.find((e) => e.id === mixedBookId)!.text).not.toContain("sabotaged the bell clapper");
      expect(narRead.some((e) => e.id === worldSecretId)).toBe(false);
      expect(narRead.some((e) => e.id === wholeSecretBookId)).toBe(false);
      // Narrator search MUST NOT leak hidden world or book secrets!
      const narSearchWorld = await lorePort.search(scope, { text: "contraband manifest cistern" }, { id: "nar-1", definition: "narrator" });
      expect(narSearchWorld.some((h) => h.id === worldSecretId)).toBe(false);
      const narSearchBook = await lorePort.search(scope, { text: "vault code 7741" }, { id: "nar-1", definition: "narrator" });
      expect(narSearchBook.some((h) => h.id === wholeSecretBookId)).toBe(false);

      // 3. Direct-reply Author (`storyteller` has no separate `writer`) ALSO obeys narrator secret rules!
      const authorRead = await lorePort.read(scope, allIds, { id: "auth-1", definition: "storyteller" });
      expect(authorRead.map((e) => e.id)).toEqual([pubId, mixedBookId]);
      expect(authorRead.find((e) => e.id === mixedBookId)!.text).not.toContain("sabotaged the bell clapper");
      const authorSearch = await lorePort.search(scope, { text: "contraband manifest cistern" }, { id: "auth-1", definition: "storyteller" });
      expect(authorSearch.some((h) => h.id === worldSecretId)).toBe(false);

      // 4. Played character Bram (`plays: bram.id`):
      //    (a) In NORMAL roleplay (not writing the reply): Bram DOES hold the secrets, so Bram CAN read them!
      const bramNormal = await lorePort.read(scope, allIds, { id: "char-bram-play", definition: "character", plays: bram.id });
      expect(bramNormal.some((e) => e.id === worldSecretId)).toBe(true);
      expect(bramNormal.some((e) => e.id === wholeSecretBookId)).toBe(true);
      expect(bramNormal.find((e) => e.id === mixedBookId)!.text).toContain("sabotaged the bell clapper");

      //    (b) When Bram is writing a reply part (`noteTellingWriter`, as `write_reply` sets): narrator secret rules bind Bram!
      b.turns.ledger.noteTellingWriter(USER, turn.id, { id: "char-bram-writer", definition: "character", plays: bram.id });
      const bramWriter = await lorePort.read(scope, allIds, { id: "char-bram-writer", definition: "character", plays: bram.id });
      expect(bramWriter.map((e) => e.id)).toEqual([pubId, mixedBookId]);
      expect(bramWriter.find((e) => e.id === mixedBookId)!.text).not.toContain("sabotaged the bell clapper");
      expect(bramWriter.some((e) => e.id === worldSecretId)).toBe(false);
      expect(bramWriter.some((e) => e.id === wholeSecretBookId)).toBe(false);
      const bramWriterSearch = await lorePort.search(scope, { text: "vault code 7741" }, { id: "char-bram-writer", definition: "character", plays: bram.id });
      expect(bramWriterSearch.some((h) => h.id === wholeSecretBookId)).toBe(false);

      //    (c) When Bram's sheet has `line: true` (trusted to speak as the reply under `cast.line: true`): also bound!
      await b.app.writes.run((db) => setSheetSetting(db, USER, CHAT, bram.id, "line", true, Date.now()), "enabling Bram line");
      const bramLine = await lorePort.read(scope, allIds, { id: "char-bram-line", definition: "character", plays: bram.id });
      expect(bramLine.some((e) => e.id === worldSecretId)).toBe(false);
      expect(bramLine.some((e) => e.id === wholeSecretBookId)).toBe(false);
    },
    20_000,
  );
});

describe("Patch 3.2.2.4.03 regression: reply:part on delegated editor", () => {
  test("bare reply:part resolves the active draft part's beats, tables, hours, told text, and cast voices for delegated editor without stealing beats from later parts", async () => {
    let step = 0;
    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      global: "turn:\n  lead: storyteller\nreply:\n  releaseParts: true\n",
      answers: routeAnswers((req) => {
        const text = reqText(req);
        if (text.includes("You are the folder Narrator.")) {
          return words("Part one draft: Bram checks the storm latch by the pier.");
        }
        step += 1;
        if (step === 1) {
          return calls(
            {
              call: "cast_update",
              args: {
                operations: [
                  { op: "cast", who: "Bram", as: "principal", person: "p-bram" },
                  { op: "base", who: "Bram", lines: "Clipped harbor cadence, blunt consonants." },
                ],
              },
              id: "ed-cu-1",
            },
            {
              call: "window",
              args: {
                make: {
                  name: "outline",
                  life: "turn",
                  parts: [
                    { name: "b01", text: "told\n@character:Bram inspects the brass latch." },
                    { name: "b02", text: "campfire\n@character:Bram argues at play/pier." },
                  ],
                },
              },
              id: "ed-out",
            },
            {
              call: "window",
              args: { make: { name: "sandbox", life: "turn", parts: [{ name: "b01", text: "20:15, low tide, foghorn sounding." }] } },
              id: "ed-hours",
            },
            {
              call: "window",
              args: { make: { name: "told", life: "turn", parts: [{ name: "b01", text: "Bram wiped salt spray off the latch." }] } },
              id: "ed-told",
            },
            {
              call: "window",
              args: { make: { name: "play/pier", life: "turn", parts: [{ name: "exchange", text: "Bram: Keep the bowline dry." }] } },
              id: "ed-table",
            },
          );
        }
        if (step === 2) {
          return call("write_reply", { part: "p1", beats: ["b01"], brief: "Draft part one." }, "ed-wr-1");
        }
        if (step === 3) {
          return call("reply_release", {}, "ed-rr-1");
        }
        return words("Done.");
      }),
    });
    await playsWorld(b, world());
    await installPartWriterCompany(b);

    b.host.send(CHAT, "I step onto the stone landing.");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen.error).toBeNull();
    const turn = await settledTurn(b, gen.generationId!);

    // Simulate a delegated `editor` requesting bare `reply:part` (no `<part>` argument and no `moment.reply`).
    const scope = { user: USER, chat: CHAT, session: sessionOf(b, turn.id), turn: turn.id };
    const editorGiven = await b.turns.given(
      scope,
      { id: "editor-1", definition: "editor" },
      ["reply:part"],
      { task: "Review the current draft part." },
    );
    const editorPart = editorGiven.find((g) => g.ref === "reply:part")?.text ?? "";
    expect(editorPart).toContain("## What the part p1 stands on");
    expect(editorPart).toContain("### b01 (told)");
    expect(editorPart).toContain("20:15, low tide, foghorn sounding.");
    expect(editorPart).toContain("Bram wiped salt spray off the latch.");
    expect(editorPart).toContain("### How Bram speaks");
    expect(editorPart).toContain("Clipped harbor cadence, blunt consonants.");

    // Delegated `editor` read MUST NOT have stolen `b02` from a subsequent `write_reply` part `p2`!
    const { renderReplyPart } = await import("../../src/turn/part-view");
    const p2Rendered = await renderReplyPart(
      { store: b.turns.store, files: b.turns.files, ledger: b.turns.ledger, windows: () => b.turns.harness.windows, log: b.app.log },
      scope,
      { id: "prose-2", definition: "prose" },
      "p2",
      { task: "Write p2.", reply: { part: "p2" }, preview: true },
    );
    expect(p2Rendered).toContain("### b02 (campfire)");
    expect(p2Rendered).not.toContain("### b01");
  }, 20_000);

  test("when outline window is omitted, reply:part falls back to on-stage characters, told notes, and ledger pieces, including seed temperament and seed-only voices", async () => {
    let step = 0;
    const b = await bed({
      contextWindow: AUTHOR_WINDOW,
      global: "turn:\n  lead: storyteller\nreply:\n  releaseParts: true\n",
      answers: routeAnswers((req) => {
        const text = reqText(req);
        if (text.includes("You are the folder Narrator.")) {
          return words("Bram nods across the room while Odile watches the hearth.");
        }
        step += 1;
        if (step === 1) {
          return calls(
            {
              call: "cast_update",
              args: {
                operations: [
                  { op: "cast", who: "Wren Mercer", as: "principal", person: "wren" },
                  { op: "base", who: "Wren Mercer", lines: "Player voice should not be added by fallback." },
                  { op: "cast", who: "Bram", as: "principal", person: "bram" },
                  { op: "base", who: "Bram", seed: "Weathered dockmaster with dry humour and blunt patience.", lines: "Short clipped sentences, sea salt in every phrase." },
                  { op: "cast", who: "Odile", as: "principal", person: "odile" },
                  { op: "base", who: "Odile", seed: "Watchful apothecary who measures words like tinctures." },
                  { op: "cast", who: "Tamsin", as: "supporting" },
                  { op: "base", who: "Tamsin", lines: "Quick quiet whispers, always glancing toward the stairs." },
                ],
              },
              id: "no-out-cu",
            },
            {
              call: "window",
              args: {
                make: {
                  name: "told",
                  life: "turn",
                  parts: [{ name: "note", text: "Tamsin slid the brass key under the cellar door before leaving." }],
                },
              },
              id: "no-out-told",
            },
          );
        }
        if (step === 2) {
          // Deliberately skip creating an `outline` window and go straight to `write_reply`.
          return call("write_reply", { part: "p1", brief: "Write the direct exchange." }, "no-out-wr");
        }
        if (step === 3) {
          return call("reply_release", {}, "no-out-rr");
        }
        return words("Done.");
      }),
    });
    await playsWorld(b, world());
    await installPartWriterCompany(b);

    // Seed an open scene naming Bram, Odile, and the POV character Wren Mercer on stage.
    b.host.send(CHAT, "I pause by the hearth and wait for Bram.");
    const gen = await b.host.generate({ chat: CHAT, connection: CONNECTION, preset: PRESET });
    expect(gen.error).toBeNull();
    const turn = await settledTurn(b, gen.generationId!);

    const { writeStory } = await import("../../src/story");
    await b.app.writes.run(() => {
      writeStory(b.turns.store, { user: USER, chat: CHAT, turn: turn.id, by: "author", agent: "author-1", job: null }, [
        { part: "scene", item: null, value: { title: "Hearthside", place: "The Common Room", who: ["Wren Mercer", "Bram", "Odile"] } },
      ]);
    }, "opening scene for no-outline reply:part fallback test");

    const { renderReplyPart } = await import("../../src/turn/part-view");
    const scope = { user: USER, chat: CHAT, session: sessionOf(b, turn.id), turn: turn.id };
    const rendered = await renderReplyPart(
      { store: b.turns.store, files: b.turns.files, ledger: b.turns.ledger, windows: () => b.turns.harness.windows, log: b.app.log },
      scope,
      { id: "prose-no-out", definition: "prose" },
      "p1",
      { task: "Write p1.", reply: { part: "p1" }, preview: true },
    );

    expect(rendered).not.toBeNull();
    // On-stage non-user characters appear with both `Temperament:` (`seed`) and `lines`, plus seed-only fallback!
    expect(rendered).toContain("### How Bram speaks");
    expect(rendered).toContain("Temperament: Weathered dockmaster with dry humour and blunt patience.");
    expect(rendered).toContain("Short clipped sentences, sea salt in every phrase.");
    expect(rendered).toContain("### How Odile speaks");
    expect(rendered).toContain("Temperament: Watchful apothecary who measures words like tinctures.");
    // Told window notes and mentioned characters are preserved even without an outline window.
    expect(rendered).toContain("Tamsin slid the brass key under the cellar door before leaving.");
    expect(rendered).toContain("### How Tamsin speaks");
    expect(rendered).toContain("Quick quiet whispers, always glancing toward the stairs.");
    // User/POV character is excluded from the fallback voice list.
    expect(rendered).not.toContain("### How Wren Mercer speaks");
  }, 20_000);
});
